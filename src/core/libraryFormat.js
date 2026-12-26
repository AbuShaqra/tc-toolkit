'use strict';
/**
 * The `.library` archive reader: declarations, documentation and the Library Manager contents view
 * from an installed `.library` source archive.
 *
 * It reads only the `.library` ZIP (its shared string/schema tables and `<guid>.meta`/`.object` pairs),
 * the ST declaration text in each object's `Interface` field, and the archive's project tree metadata.
 * The `Implementation` body field is skipped while advancing the IR stream and never materialised.
 * Vendor documentation comments are read to write our own summaries elsewhere; they are never copied
 * by this module, and no body is read.
 */

const fs = require('fs');
const path = require('path');

const RECORD_MAGIC = Buffer.from('02200928000000000000000000000000', 'hex');
const STRING_TABLE = '__shared_data_storage_string_table__.auxiliary';
const SCHEMA_TABLE = '__shared_data_storage_schema_table__.auxiliary';

// ---------------------------------------------------------------- ZIP and record primitives

/** Every entry of a ZIP (stored and deflate), fully in memory. */
function readZipEntries(buf) {
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0; i--) {
        if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip');
    let off = buf.readUInt32LE(eocd + 16);
    const out = [];
    for (let n = 0, count = buf.readUInt16LE(eocd + 10); n < count; n++) {
        if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('bad central directory');
        const method = buf.readUInt16LE(off + 10);
        const csize = buf.readUInt32LE(off + 20);
        const nameLen = buf.readUInt16LE(off + 28);
        const extraLen = buf.readUInt16LE(off + 30);
        const commentLen = buf.readUInt16LE(off + 32);
        const localOff = buf.readUInt32LE(off + 42);
        const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
        const dataStart = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
        const raw = buf.subarray(dataStart, dataStart + csize);
        out.push({ name, data: method === 0 ? Buffer.from(raw) : require('zlib').inflateRawSync(raw) });
        off += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}

/** A LEB128 varint at `pos`: `[value, nextPos]`. */
function varint(data, pos) {
    let value = 0;
    for (let n = 0; n < 5; n++) {
        if (pos >= data.length) throw new Error('truncated varint');
        const byte = data[pos++];
        value |= (byte & 0x7f) << (7 * n);
        if (!(byte & 0x80)) return [value >>> 0, pos];
    }
    throw new Error('invalid varint');
}

/** Strips the record envelope: the magic, a uint32 payload length at offset 16, payload from byte 20. */
function envelope(data) {
    if (data.length < 20 || !data.subarray(0, 16).equals(RECORD_MAGIC)
        || data.readUInt32LE(16) !== data.length - 20) throw new Error('bad record envelope');
    return data.subarray(20);
}

/** The string table: `[count, (index, length, UTF-8 bytes)]*`, every integer a varint. */
function parseStringTable(buf) {
    const [count, p0] = varint(buf, 0);
    const table = new Map();
    let pos = p0;
    for (let n = 0; n < count; n++) {
        let index; let len;
        [index, pos] = varint(buf, pos);
        [len, pos] = varint(buf, pos);
        if (pos + len > buf.length) throw new Error('string table overrun');
        table.set(index, buf.toString('utf8', pos, pos + len));
        pos += len;
    }
    if (pos !== buf.length) throw new Error('unexpected string-table tail');
    return table;
}

/** The schema table: `sid -> {typeGuid, fields: [{name, tag, type}]}`, every reference a string-table index. */
function parseSchemaTable(buf, strings) {
    const [count, p0] = varint(buf, 0);
    const schemas = new Map();
    let pos = p0;
    for (let n = 0; n < count; n++) {
        let sid; let typeRef; let fieldCount;
        [sid, pos] = varint(buf, pos);
        [typeRef, pos] = varint(buf, pos);
        const typeGuid = strings.get(typeRef);
        if (typeGuid === undefined) throw new Error('unknown schema type ref');
        [fieldCount, pos] = varint(buf, pos);
        const fields = [];
        for (let f = 0; f < fieldCount; f++) {
            let nameRef;
            [nameRef, pos] = varint(buf, pos);
            const name = strings.get(nameRef);
            if (name === undefined) throw new Error('unknown schema field name ref');
            const tag = buf[pos++];
            let type = null;
            if (tag & 128) {
                let tref;
                [tref, pos] = varint(buf, pos);
                type = strings.get(tref);
                if (type === undefined) throw new Error('unknown schema field type ref');
            }
            fields.push({ name, tag, type });
        }
        schemas.set(sid, { typeGuid, fields });
    }
    return schemas;
}

// ---------------------------------------------------------------- the IR stream

/**
 * The model's tagged stream: varints, string-table references, schema-validated objects.
 * List elements and dictionary values decode unboxed: a null consumes its own tag byte.
 */
class IRReader {
    constructor(data, strings, schemas, opts = {}) {
        this.data = data;
        this.strings = strings;
        this.schemas = schemas;
        this.pos = 0;
        this.values = 0;
        this.stopped = false;
        this.skipFields = opts && opts.skipFields ? opts.skipFields : null;
        this.names = opts && opts.names ? opts.names : null;
    }

    /** Advance past one value without decoding it (used to leave a body field unread). */
    skipValue(tag, typeName, depth = 0, boxed = false) {
        if (depth > 64) throw new Error('nesting exceeds limit');
        if (tag === 0) {
            if (boxed) return;
            const [nextTag, nextType] = this.tag();
            this.skipValue(nextTag, nextType, depth + 1, true);
            return;
        }
        if (tag === 128) { this.vint(); return; }
        if (tag === 132 || tag === 130) {
            const count = this.count();
            for (let i = 0; i < count; i++) { const [t, ty] = this.tag(); this.skipValue(t, ty, depth + 1, true); }
            return;
        }
        if (tag === 129 || tag === 131) {
            const count = this.count();
            const [t, ty] = this.tag();
            for (let i = 0; i < count; i++) this.skipValue(t, ty, depth + 1, false);
            return;
        }
        if (tag === 133 || tag === 134) {
            const count = this.count();
            const [keyTag, keyType] = this.tag();
            let [valueTag, valueType] = tag === 133 ? this.tag() : [null, null];
            for (let i = 0; i < count; i++) {
                this.skipValue(keyTag, keyType, depth + 1, true);
                if (tag === 134) { const [t, ty] = this.tag(); valueTag = t; valueType = ty; }
                this.skipValue(valueTag, valueType, depth + 1, false);
            }
            return;
        }
        if (tag === 64 || tag === 65) {
            const count = this.count();
            if (tag === 64) {
                const [t, ty] = this.tag();
                for (let i = 0; i < count; i++) this.skipValue(t, ty, depth + 1, t !== 0);
            } else {
                for (let i = 0; i < count; i++) { const [t, ty] = this.tag(); this.skipValue(t, ty, depth + 1, true); }
            }
            return;
        }
        if (tag >= 66 && tag <= 69) {
            const count = this.count();
            const [keyTag, keyType] = (tag === 66 || tag === 67) ? this.tag() : [null, null];
            let [valueTag, valueType] = (tag === 66 || tag === 68) ? this.tag() : [null, null];
            for (let i = 0; i < count; i++) {
                if (keyTag === null) { const [t, ty] = this.tag(); this.skipValue(t, ty, depth + 1, true); }
                else this.skipValue(keyTag, keyType, depth + 1, keyTag !== 0);
                if (valueTag === null) { const [t, ty] = this.tag(); this.skipValue(t, ty, depth + 1, t !== 0); }
                else this.skipValue(valueTag, valueType, depth + 1, valueTag !== 0);
            }
            return;
        }
        if (tag === 1 || tag === 2) { this.take(1); return; }
        if (tag === 6 || tag === 10 || tag === 11) { this.take(8); return; }
        if (tag === 7 || tag === 8 || tag === 9) { this.take(4); return; }
        if (tag === 12 || tag === 13) { this.take(2); return; }
        if (tag === 14) { this.vint(); return; }
        if (tag === 15) {
            const sid = this.vint();
            const schema = this.schemas.get(sid);
            if (!schema) throw new Error(`unknown schema id ${sid}`);
            for (const field of schema.fields) this.skipValue(field.tag, field.type, depth + 1);
            return;
        }
        throw new Error('unsupported tag ' + tag);
    }

    take(count) {
        if (this.pos + count > this.data.length) throw new Error('truncated archive value');
        const result = this.data.subarray(this.pos, this.pos + count);
        this.pos += count;
        return result;
    }

    byte() { return this.take(1)[0]; }

    vint() {
        const [value, pos] = varint(this.data, this.pos);
        this.pos = pos;
        return value;
    }

    text() {
        const ref = this.vint();
        const s = this.strings.get(ref);
        if (s === undefined) throw new Error(`unknown string ref ${ref}`);
        return s;
    }

    count() {
        const count = this.vint();
        if (count > 5000000) throw new Error('collection exceeds limit');
        return count;
    }

    tag() {
        const tag = this.byte();
        return tag & 128 ? [tag, this.text()] : [tag, null];
    }

    value(tag, typeName, depth = 0, boxed = false) {
        if (++this.values > 5000000) throw new Error('decoded values exceed limit');
        if (depth > 64) throw new Error('nesting exceeds limit');
        if (tag === 0) {
            if (boxed) return null;
            const [nextTag, nextType] = this.tag();
            return this.value(nextTag, nextType, depth + 1, true);
        }
        if (tag === 128) { // a named GUID, DateTime or enum value: a shared-string reference
            if (typeName !== 'System.Guid' && typeName !== 'System.DateTime' && !/^\{[0-9a-fA-F-]{36}\}$/.test(typeName || '')) {
                throw new Error('unsupported named scalar type ' + typeName);
            }
            return this.text();
        }
        if (tag === 132) { // list: every element carries its own tag
            const out = [];
            for (let i = 0, count = this.count(); i < count; i++) {
                const [t, ty] = this.tag();
                out.push(this.value(t, ty, depth + 1, true));
            }
            return out;
        }
        if (tag === 129 || tag === 131) { // list: one element tag, then `count` unboxed elements
            const count = this.count();
            const [elementTag, elementType] = this.tag();
            const out = [];
            for (let i = 0; i < count; i++) out.push(this.value(elementTag, elementType, depth + 1, false));
            return out;
        }
        if (tag === 130) { // mixed list: every element carries its own tag
            const out = [];
            for (let i = 0, count = this.count(); i < count; i++) {
                const [t, ty] = this.tag();
                out.push(this.value(t, ty, depth + 1, true));
            }
            return out;
        }
        if (tag === 133 || tag === 134) { // dictionary; values decode unboxed
            const count = this.count();
            const [keyTag, keyType] = this.tag();
            let [valueTag, valueType] = tag === 133 ? this.tag() : [null, null];
            const out = [];
            for (let i = 0; i < count; i++) {
                const key = this.value(keyTag, keyType, depth + 1, true);
                if (tag === 134) { const [t, ty] = this.tag(); valueTag = t; valueType = ty; }
                out.push([key, this.value(valueTag, valueType, depth + 1, false)]);
            }
            return out;
        }
        if (tag === 64 || tag === 65) { // homogeneous / mixed list (the BinaryArchive IList serializers)
            const count = this.count();
            const out = [];
            if (tag === 64) {
                const [elementTag, elementType] = this.tag();
                for (let i = 0; i < count; i++) out.push(this.value(elementTag, elementType, depth + 1, elementTag !== 0));
            } else {
                for (let i = 0; i < count; i++) { const [t, ty] = this.tag(); out.push(this.value(t, ty, depth + 1, true)); }
            }
            return out;
        }
        if (tag >= 66 && tag <= 69) { // dictionary variants
            const count = this.count();
            const [keyTag, keyType] = (tag === 66 || tag === 67) ? this.tag() : [null, null];
            const [valueTag, valueType] = (tag === 66 || tag === 68) ? this.tag() : [null, null];
            const out = [];
            for (let i = 0; i < count; i++) {
                let key;
                if (keyTag === null) {
                    const [kt, kty] = this.tag();
                    key = this.value(kt, kty, depth + 1, true);
                } else {
                    key = this.value(keyTag, keyType, depth + 1, keyTag !== 0);
                }
                const [vt, vty] = valueTag === null ? this.tag() : [valueTag, valueType];
                out.push([key, this.value(vt, vty, depth + 1, vt !== 0)]);
            }
            return out;
        }
        if (tag === 1) {
            const v = this.byte();
            if (v !== 0 && v !== 1) throw new Error('invalid BOOL');
            return v === 1;
        }
        if (tag === 2) return this.byte();
        if (tag === 6) return this.take(8).readDoubleLE(0);
        if (tag === 7) return this.take(4).readFloatLE(0);
        if (tag === 8) return this.take(4).readInt32LE(0);
        if (tag === 9) return this.take(4).readUInt32LE(0);
        if (tag === 10) return this.take(8).readBigInt64LE(0);
        if (tag === 11) return this.take(8).readBigUInt64LE(0);
        if (tag === 12) return this.take(2).readInt16LE(0);
        if (tag === 13) return this.take(2).readUInt16LE(0);
        if (tag === 14) return this.text();
        if (tag === 15) return this.object(depth + 1);
        throw new Error('unsupported tag ' + tag);
    }

    object(depth = 0, opts = null) {
        const sid = this.vint();
        const schema = this.schemas.get(sid);
        if (!schema) throw new Error(`unknown schema id ${sid}`);
        const fields = {};
        for (const field of schema.fields) {
            if (opts && opts.stopBefore && field.name === opts.stopBefore && depth === 0) {
                this.stopped = true; // the bodies and later fields are of no use to a stub
                break;
            }
            if (Object.prototype.hasOwnProperty.call(fields, field.name)) throw new Error('duplicate schema field');
            if (this.skipFields && this.skipFields.has(field.name)) {
                this.skipValue(field.tag, field.type, depth + 1);
                continue; // left unread: the field is not even materialised
            }
            fields[field.name] = this.value(field.tag, field.type, depth + 1);
        }
        return { typeGuid: schema.typeGuid, typeName: this.names ? (this.names[schema.typeGuid.toLowerCase()] || schema.typeGuid) : schema.typeGuid, fields };
    }

    complete(opts = null) {
        if (this.byte() !== 15) throw new Error('missing archive object tag');
        const value = this.object(0, opts);
        if (!this.stopped && this.pos !== this.data.length) throw new Error(`unconsumed bytes: ${this.data.length - this.pos}`);
        return value;
    }
}

const ZERO_GUID = '00000000-0000-0000-0000-000000000000';
const upper = (s) => String(s || '').toUpperCase();
const IDENT = /^[A-Za-z_]\w*$/;
const LIFECYCLE = /^FB_(?:init|exit|reinit|AfterInit)$/i;
/** The two inputs the compiler passes to every `FB_init` itself. */
const INIT_FLAG = /^b(?:InitRetains|InCopyCode)$/i;
/** An `FB_init` that a declaration `fb : FB_X(nSize := 8)` passes arguments to. */
const TAKES_INIT_ARGUMENTS = (m) => /^FB_init$/i.test(m.name) && (m.inputs || []).some((r) => !INIT_FLAG.test(r.name));
const OPEN_METHOD = (m) => IDENT.test(m.name) && !m.name.startsWith('__') && (!LIFECYCLE.test(m.name) || TAKES_INIT_ARGUMENTS(m));

// ---------------------------------------------------------------- the .library archives (ST source declarations)

/**
 * A `.library` archive is a ZIP with `<guid>.meta`/`<guid>.object` pairs and shared string/schema tables; it
 * holds the library project's *source* tree: each object's declaration is stored as ST text in its
 * `Interface` field (`TextDocument.TextBlobForSerialisation` or `TextLines`). The declarations are read
 * with the small ST reader below; the `Implementation` field (the POU bodies) is never read. Object type
 * GUIDs:
 */
const LIB_POU = '6f9dac99-8de1-4efc-8465-68ac443b7d08'; // FUNCTION_BLOCK, FUNCTION or PROGRAM object
const LIB_INTERFACE = '6654496c-404d-479a-aad2-8551054e5f1e'; // interface object
const LIB_DUT = '2db5746d-d284-4425-9f7f-2663a34b0ebc'; // data type object (TYPE … END_TYPE)
const LIB_DUT_CODESYS = '40989022-e4d2-4dc7-89d2-9a412930b20e'; // the same, in the CODESYS-written archives
const LIB_GVL = 'ffbfa93a-b94d-45fc-a329-229860183b1d'; // global variable list object
const LIB_METHOD = 'f8a58466-d7f6-439f-bbb8-d4600e41d099'; // a block's method
const LIB_INTERFACE_METHOD = 'f89f7675-27f1-46b3-8abb-b7da8e774ffd'; // an interface's method
const LIB_ACTION = '8ac092e5-3128-4e26-9e7e-11016c6684f2'; // a block's action
const LIB_PROPERTY = '5a3b8626-d3e9-4f37-98b5-66420063d91e'; // a property
const LIB_ACCESSOR = new Set(['792f2eb6-721e-4e64-ba20-bc98351056db', '28747452-a93d-4b34-8d05-d2c6018edd7d']); // Get/Set accessors
const LIB_FOLDER_ALT = '55fce3f2-a3ee-4e8d-9ae0-7ce1efc6092b'; // a folder variant (CODESYS-written archives)

/**
 * One `.library` archive: its shared tables and every project-tree object decoded from its
 * `<guid>.meta`/`.object` pair, with `storage: 'library'`.
 */
function readLibrary(archive) {
    const buf = typeof archive === 'string' ? fs.readFileSync(archive) : archive;
    const entries = readZipEntries(buf);
    const byName = new Map(entries.map((e) => [e.name, e]));
    const stringEntry = byName.get(STRING_TABLE);
    if (!stringEntry) throw new Error('no string table');
    const strings = parseStringTable(stringEntry.data);
    if (entries.some((e) => e.name.endsWith('.meta')
        && !e.data.subarray(0, 4).equals(RECORD_MAGIC.subarray(0, 4)))) {
        throw new Error('encrypted .library archives are not supported');
    }
    const data = (name) => {
        const e = byName.get(name);
        return e ? e.data : undefined;
    };
    const schemas = parseSchemaTable(data(SCHEMA_TABLE), strings);
    const nodes = new Map();
    for (const e of entries) {
        if (!e.name.endsWith('.meta')) continue;
        let meta;
        try { meta = new IRReader(envelope(data(e.name)), strings, schemas).complete(); }
        catch (err) {
            const error = new Error(`${e.name}: ${err.message}`);
            /** @type {any} */ (error).cause = err;
            throw error;
        }
        if (meta.typeGuid.toLowerCase() !== '81297157-7ec9-45ce-845e-84cab2b88ade') continue;
        let object = null;
        const objectName = e.name.slice(0, -5) + '.object';
        if (byName.has(objectName)) {
            // The body field (`Implementation`) is skipped while advancing the stream — never materialised.
            try {
                object = new IRReader(envelope(data(objectName)), strings, schemas,
                    { skipFields: new Set(['Implementation']) }).complete();
            } catch (err) {
                const error = new Error(`${objectName}: ${err.message}`);
                /** @type {any} */ (error).cause = err;
                throw error;
            }
        }
        nodes.set(String(meta.fields.Guid).toLowerCase(), { guid: meta.fields.Guid, meta: meta.fields, object });
    }
    const metadata = new Map();
    for (const n of nodes.values()) metadata.set(n.meta.Guid, n.meta);
    return { storage: 'library', encrypted: false, strings, schemas, metadata, nodes, entries, data };
}

/** The ST declaration text an object's `Interface` field holds (empty for objects without one). */
function interfaceText(object) {
    if (!object || !object.fields) return '';
    const iface = object.fields.Interface;
    const td = iface && iface.fields && iface.fields.TextDocument && iface.fields.TextDocument.fields;
    if (!td) return '';
    if (typeof td.TextBlobForSerialisation === 'string') return td.TextBlobForSerialisation;
    if (Array.isArray(td.TextLines)) return td.TextLines.map((l) => (l && l.fields ? String(l.fields.Text || '') : '')).join('\n');
    return '';
}

/** The tokens of an ST declaration text: identifiers, numbers, strings, symbols, comments and pragmas, each with its line. */
function stTokens(text) {
    const tokens = [];
    const n = text.length;
    let i = 0;
    let line = 1;
    while (i < n) {
        const c = text[i];
        if (c === '\n') { line++; i++; continue; }
        if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '﻿') { i++; continue; }
        if (c === '(' && text[i + 1] === '*') {
            const startLine = line;
            let end = -1;
            if (text[i + 2] === '~') {
                const close = text.indexOf('~*)', i + 3);
                if (close >= 0) end = close + 3;
            }
            let j = i + 2;
            let depth = 1;
            while (end < 0) {
                if (j >= n) { end = n; break; }
                if (text[j] === '\n') line++;
                if (text[j] === '(' && text[j + 1] === '*') { depth++; j += 2; continue; }
                if (text[j] === '*' && text[j + 1] === ')') { depth--; j += 2; if (depth === 0) { end = j; break; } continue; }
                j++;
            }
            // count newlines skipped by the tilde shortcut path too
            if (text[i + 2] === '~' && end !== n) {
                for (let k = i; k < end; k++) if (text[k] === '\n') line++;
            }
            tokens.push({ type: 'comment', value: text.slice(i, end), line: startLine });
            i = end;
            continue;
        }
        if (c === '/' && text[i + 1] === '/') {
            let j = text.indexOf('\n', i);
            if (j < 0) j = n;
            tokens.push({ type: 'comment', value: text.slice(i, j), line });
            i = j;
            continue;
        }
        if (c === '{') {
            const startLine = line;
            let j = i + 1;
            while (j < n && text[j] !== '}') {
                if (text[j] === '\n') line++;
                if (text[j] === "'") { j++; while (j < n && text[j] !== "'") { if (text[j] === '$') j++; j++; } }
                j++;
            }
            const end = Math.min(n, j + 1);
            tokens.push({ type: 'pragma', value: text.slice(i, end), line: startLine });
            i = end;
            continue;
        }
        if (c === "'") {
            const startLine = line;
            let j = i + 1;
            let value = "'";
            while (j < n) {
                const ch = text[j];
                if (ch === '\n') line++;
                if (ch === '$' && j + 1 < n) { value += ch + text[j + 1]; j += 2; continue; }
                value += ch;
                j++;
                if (ch === "'") break;
            }
            tokens.push({ type: 'string', value, line: startLine });
            i = j;
            continue;
        }
        if (/[A-Za-z_]/.test(c)) {
            let j = i + 1;
            while (j < n && /[A-Za-z0-9_#]/.test(text[j])) j++;
            tokens.push({ type: 'ident', value: text.slice(i, j), line });
            i = j;
            continue;
        }
        if (/[0-9]/.test(c)) {
            let j = i + 1;
            while (j < n && /[A-Za-z0-9_#.]/.test(text[j]) && !(text[j] === '.' && text[j + 1] === '.')) j++;
            tokens.push({ type: 'number', value: text.slice(i, j), line });
            i = j;
            continue;
        }
        if (c === '%') {
            let j = i + 1;
            while (j < n && /[A-Za-z0-9_.*]/.test(text[j])) j++;
            tokens.push({ type: 'sym', value: text.slice(i, j), line });
            i = j;
            continue;
        }
        const two = text.slice(i, i + 2);
        if ([':=', '..', '=>', '<=', '>=', '<>', '**', '^^'].includes(two)) {
            tokens.push({ type: 'sym', value: two, line });
            i += 2;
            continue;
        }
        tokens.push({ type: 'sym', value: c, line });
        i++;
    }
    return tokens;
}

/** Render ST tokens back to canonical text (`STRING(80)`, `POINTER TO X`, `ARRAY[1..7] OF USINT`, `A.B`). */
function renderStTokens(tokens) {
    let out = '';
    const isUnaryContext = (tok) => !tok || tok.type === 'sym' && ['(', '[', ',', ':=', '=', '<', '>', '<=', '>=', '<>', '+', '-', '*', '/'].includes(tok.value)
        || tok.type === 'ident' && ['AND', 'OR', 'XOR', 'NOT', 'MOD', 'TO', 'OF'].includes(tok.value.toUpperCase());
    for (let idx = 0; idx < tokens.length; idx++) {
        const t = tokens[idx];
        const v = t.value;
        if (!out) { out = v; continue; }
        const p = tokens[idx - 1];
        let space = true;
        if (t.type === 'sym' && [',', ';', ')', ']', '.', '..', '^'].includes(v)) space = false;
        else if (t.type === 'sym' && v === '(' && (p.type === 'ident' || p.type === 'number' || p.value === ')' || p.value === ']')) space = false;
        else if (t.type === 'sym' && v === '[' && (p.type === 'ident' || p.value === ']' || p.value === ')')) space = false;
        else if (p.type === 'sym' && ['(', '[', '.', '..', '^'].includes(p.value)) space = false;
        else if (p.type === 'sym' && (p.value === '-' || p.value === '+') && isUnaryContext(tokens[idx - 2])) space = false;
        out += (space ? ' ' : '') + v;
    }
    return out.trim();
}

/** The prose of a documentation comment: entities decoded, simple HTML markup dropped, whitespace collapsed. */
function cleanStText(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/<\/?[A-Za-z][^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The documentation text of one ST comment token (CODESYS docu summary, block comment or line comment). */
function cleanStComment(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    if (s.startsWith('(*~')) {
        const body = s.slice(3, s.endsWith('~*)') ? s.length - 3 : s.length);
        const m = /<summary>([\s\S]*?)<\/summary>/i.exec(body);
        return cleanStText(m ? m[1] : body.replace(/<\/?(?:docu|summary)\b[^>]*>/gi, ' '));
    }
    if (s.startsWith('(*')) return cleanStText(s.slice(2, s.endsWith('*)') ? s.length - 2 : s.length));
    if (s.startsWith('//')) return cleanStText(s.slice(2));
    return cleanStText(s);
}

/** Join a declaration's comment tokens into its documentation text. */
const stDoc = (comments) => (comments || []).map(cleanStComment).filter(Boolean).join(' ').trim();

/** The attribute names a pragma list names (`{attribute 'hide'}` → `hide`). */
function stPragmaAttrs(pragmas) {
    const attrs = new Set();
    for (const p of pragmas || []) {
        const m = /^\{\s*attribute\s+'([^']+)'/i.exec(String(p).trim());
        if (m) attrs.add(m[1].toLowerCase());
    }
    return attrs;
}

/** The ST modifiers a declaration's header carries before its name. */
const ST_MODIFIERS = new Set(['PUBLIC', 'PRIVATE', 'PROTECTED', 'INTERNAL', 'ABSTRACT', 'FINAL']);
const ST_SECTION = /^VAR(?:_INPUT|_OUTPUT|_IN_OUT|_INST|_TEMP|_STAT|_GLOBAL|_EXTERNAL)?$/;

/**
 * A reader of one declaration text of a `.library` archive. It returns only the declarations the
 * interfaces of the archive hold: header, variable sections, enum members and struct/union fields, each
 * with its comment text (the vendor's documentation).
 */
class StDeclarationParser {
    constructor(text) {
        this.toks = stTokens(text);
        this.i = 0;
        this.lastLine = 0;
    }

    eat() {
        const t = this.toks[this.i++];
        if (t && t.type !== 'comment' && t.type !== 'pragma') this.lastLine = t.line;
        return t;
    }

    skipTrivia() {
        while (this.i < this.toks.length && (this.toks[this.i].type === 'comment' || this.toks[this.i].type === 'pragma')) this.i++;
    }

    /** Leading comments and pragmas before the next structural token. */
    collect() {
        const comments = [];
        const pragmas = [];
        while (this.i < this.toks.length) {
            const t = this.toks[this.i];
            if (t.type === 'comment') { comments.push(t.value); this.i++; }
            else if (t.type === 'pragma') { pragmas.push(t.value); this.i++; }
            else break;
        }
        return { comments, pragmas };
    }

    /** Comment tokens left on the same line as the last structural token (a trailing comment). */
    takeTrailing() {
        const out = [];
        while (this.i < this.toks.length) {
            const t = this.toks[this.i];
            if (t.type !== 'comment' || t.line !== this.lastLine) break;
            out.push(t.value);
            this.i++;
        }
        return out;
    }

    readIdent() {
        this.skipTrivia();
        const t = this.toks[this.i];
        if (!t || t.type !== 'ident') return null;
        return this.eat();
    }

    readQualified() {
        const first = this.readIdent();
        if (!first) return null;
        let name = first.value;
        for (;;) {
            this.skipTrivia();
            if (!this.toks[this.i] || this.toks[this.i].value !== '.') break;
            this.eat();
            const part = this.readIdent();
            if (!part) break;
            name += '.' + part.value;
        }
        return name;
    }

    readModifiers() {
        const mods = [];
        for (;;) {
            this.skipTrivia();
            const t = this.toks[this.i];
            const next = this.toks[this.i + 1];
            if (!t || t.type !== 'ident' || !ST_MODIFIERS.has(t.value.toUpperCase())) break;
            if (!next || next.type !== 'ident') break;
            mods.push(t.value.toUpperCase());
            this.eat();
        }
        return mods;
    }

    /** Type tokens until a top-level `stop(token)` is true (comments and pragmas inside are dropped). */
    readType(stop) {
        const toks = [];
        let depth = 0;
        while (this.i < this.toks.length) {
            const t = this.toks[this.i];
            if (t.type === 'comment' || t.type === 'pragma') { this.i++; continue; }
            if (t.type === 'sym') {
                if (t.value === '(' || t.value === '[') depth++;
                else if (t.value === ')' || t.value === ']') depth = Math.max(0, depth - 1);
            }
            if (depth === 0 && stop(t)) break;
            toks.push(t);
            this.eat();
        }
        return renderStTokens(toks);
    }

    /** The return/property type of a header (a header needs no semicolon; the type may wrap after TO/OF/…). */
    readHeaderType() {
        const toks = [];
        while (this.i < this.toks.length) {
            const t = this.toks[this.i];
            if (t.type === 'comment' || t.type === 'pragma' || t.value === ';') break;
            if (toks.length && t.line > this.lastLine) {
                const prev = String(toks[toks.length - 1].value).toUpperCase();
                const cont = ['TO', 'OF', 'POINTER', 'REFERENCE', 'ARRAY'].includes(prev);
                if (!cont) break;
            }
            toks.push(t);
            this.eat();
        }
        return renderStTokens(toks);
    }

    /** Default/initializer expression tokens until the statement's `;` (top level). */
    readExpression() {
        const toks = [];
        let depth = 0;
        while (this.i < this.toks.length) {
            const t = this.toks[this.i];
            if (t.type === 'comment' || t.type === 'pragma') { this.i++; continue; }
            if (t.type === 'sym') {
                if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
                else if (t.value === ')' || t.value === ']' || t.value === '}') depth = Math.max(0, depth - 1);
                else if (depth === 0 && t.value === ';') break;
            }
            toks.push(t);
            this.eat();
        }
        return renderStTokens(toks);
    }

    /** One variable declaration (or struct/union field) inside a section: `a, b [AT %I*] : Type [:= init];`. */
    parseVar(lead, constant) {
        this.skipTrivia();
        const names = [];
        for (;;) {
            const nt = this.toks[this.i];
            if (!nt || nt.type !== 'ident') return null;
            names.push(nt.value);
            this.eat();
            this.skipTrivia();
            if (this.toks[this.i] && this.toks[this.i].value === ',') { this.eat(); continue; }
            break;
        }
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].type === 'ident' && this.toks[this.i].value.toUpperCase() === 'AT') {
            this.eat();
            while (this.i < this.toks.length && this.toks[this.i].value !== ':') this.eat();
        }
        this.skipTrivia();
        if (!this.toks[this.i] || this.toks[this.i].value !== ':') return null;
        this.eat();
        const type = this.readType((t) => t.type === 'sym' && (t.value === ';' || t.value === ':='));
        let def = '';
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ':=') {
            this.eat();
            def = this.readExpression();
        }
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ';') this.eat();
        const trailing = this.takeTrailing();
        const doc = stDoc((lead.comments || []).length ? lead.comments : trailing);
        return names.map((name) => ({ name, type, default: def, constant: Boolean(constant), doc, pragmas: lead.pragmas || [] }));
    }

    /** The VAR…END_VAR sections that follow a POU/method header. */
    parseSections() {
        const out = { inputs: [], outputs: [], in_out: [], locals: [], constants: [] };
        let at = 0; // a parameter's place among all of them, which its section does not show
        for (;;) {
            this.collect();
            const t = this.toks[this.i];
            if (!t || t.type !== 'ident' || !ST_SECTION.test(t.value.toUpperCase())) break;
            const heading = t.value.toUpperCase();
            this.eat();
            let constant = false;
            for (;;) {
                const q = this.toks[this.i];
                if (q && q.type === 'ident' && ['CONSTANT', 'RETAIN', 'PERSISTENT', 'NON_RETAIN'].includes(q.value.toUpperCase())) {
                    if (q.value.toUpperCase() === 'CONSTANT') constant = true;
                    this.eat();
                } else break;
            }
            const rows = [];
            for (;;) {
                const lead = this.collect();
                const tok = this.toks[this.i];
                if (!tok) break;
                if (tok.type === 'ident' && tok.value.toUpperCase() === 'END_VAR') { this.eat(); break; }
                if (tok.value === ';') { this.eat(); continue; }
                const before = this.i;
                const decl = this.parseVar(lead, heading === 'VAR_GLOBAL' || heading === 'VAR_IN_OUT' ? constant : false);
                if (decl) rows.push(...decl);
                else if (this.i === before) this.i++;
            }
            if (/^VAR_(?:INPUT|OUTPUT|IN_OUT)$/.test(heading)) for (const r of rows) r.at = at++;
            if (heading === 'VAR_INPUT') out.inputs.push(...rows);
            else if (heading === 'VAR_OUTPUT') out.outputs.push(...rows);
            else if (heading === 'VAR_IN_OUT') out.in_out.push(...rows);
            else if (heading === 'VAR') (constant ? out.constants : out.locals).push(...rows);
            // VAR_TEMP, VAR_STAT, VAR_INST, VAR_EXTERNAL: a stub keeps none
        }
        return out;
    }

    parsePou(kw, lead) {
        const mods = this.readModifiers();
        const nameTok = this.readIdent();
        if (!nameTok) return null;
        const name = nameTok.value;
        let extendsType = null;
        const impl = [];
        for (;;) {
            this.skipTrivia();
            const t = this.toks[this.i];
            if (!t || t.type !== 'ident') break;
            const u = t.value.toUpperCase();
            if (u === 'EXTENDS') {
                this.eat();
                const list = [];
                for (;;) {
                    const nm = this.readQualified();
                    if (!nm) break;
                    list.push(nm);
                    this.skipTrivia();
                    if (this.toks[this.i] && this.toks[this.i].value === ',') { this.eat(); continue; }
                    break;
                }
                if (list.length) extendsType = list.join(', ');
            } else if (u === 'IMPLEMENTS') {
                this.eat();
                for (;;) {
                    const nm = this.readQualified();
                    if (!nm) break;
                    impl.push(nm);
                    this.skipTrivia();
                    if (this.toks[this.i] && this.toks[this.i].value === ',') { this.eat(); continue; }
                    break;
                }
            } else break;
        }
        let returns = '';
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ':') {
            this.eat();
            returns = this.readHeaderType();
        }
        const trailing = this.takeTrailing();
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ';') this.eat();
        const doc = stDoc((lead.comments || []).length ? lead.comments : trailing);
        const sections = kw === 'INTERFACE' ? { inputs: [], outputs: [], in_out: [] } : this.parseSections();
        return {
            kind: kw, name, mods, implements: impl, extends: extendsType, returns,
            sections, doc, pragmas: lead.pragmas,
        };
    }

    parseMethod(lead) {
        const mods = this.readModifiers();
        const nameTok = this.readIdent();
        if (!nameTok) return null;
        const name = nameTok.value;
        let returns = '';
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ':') {
            this.eat();
            returns = this.readHeaderType();
        }
        const trailing = this.takeTrailing();
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ';') this.eat();
        const doc = stDoc((lead.comments || []).length ? lead.comments : trailing);
        const sections = this.parseSections();
        return { kind: 'METHOD', name, mods, extends: null, implements: [], returns, sections, doc, pragmas: lead.pragmas };
    }

    parseProperty(lead) {
        const mods = this.readModifiers();
        const nameTok = this.readIdent();
        if (!nameTok) return null;
        const name = nameTok.value;
        let type = '';
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ':') {
            this.eat();
            type = this.readHeaderType();
        }
        const trailing = this.takeTrailing();
        const doc = stDoc((lead.comments || []).length ? lead.comments : trailing);
        return { kind: 'PROPERTY', name, type, mods, extends: null, implements: [], returns: '', sections: { inputs: [], outputs: [], in_out: [] }, doc, pragmas: lead.pragmas };
    }

    parseGlobal(lead) {
        let constant = false;
        for (;;) {
            const q = this.toks[this.i];
            if (q && q.type === 'ident' && ['CONSTANT', 'RETAIN', 'PERSISTENT', 'NON_RETAIN'].includes(q.value.toUpperCase())) {
                if (q.value.toUpperCase() === 'CONSTANT') constant = true;
                this.eat();
            } else break;
        }
        const vars = [];
        for (;;) {
            const l = this.collect();
            const tok = this.toks[this.i];
            if (!tok) break;
            if (tok.type === 'ident' && tok.value.toUpperCase() === 'END_VAR') { this.eat(); break; }
            if (tok.value === ';') { this.eat(); continue; }
            const before = this.i;
            const decl = this.parseVar(l, constant);
            if (decl) vars.push(...decl);
            else if (this.i === before) this.i++;
        }
        return {
            kind: 'GLOBAL', name: '', mods: [], extends: null, implements: [], returns: '', constant, vars,
            sections: { inputs: [], outputs: [], in_out: [] }, doc: stDoc(lead.comments), pragmas: lead.pragmas,
        };
    }

    parseEnumValue() {
        const toks = [];
        let depth = 0;
        while (this.i < this.toks.length) {
            const t = this.toks[this.i];
            if (t.type === 'comment' || t.type === 'pragma') break;
            if (t.type === 'sym') {
                if (t.value === '(' || t.value === '[') depth++;
                else if (t.value === ')' || t.value === ']') { if (depth === 0) break; depth--; }
                else if (depth === 0 && (t.value === ',' || t.value === ')')) break;
            }
            toks.push(t);
            this.eat();
        }
        return renderStTokens(toks);
    }

    parseType(lead) {
        const nameTok = this.readIdent();
        if (!nameTok) return null;
        const name = nameTok.value;
        let extendsType = null;
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].type === 'ident' && this.toks[this.i].value.toUpperCase() === 'EXTENDS') {
            this.eat();
            extendsType = this.readQualified();
        }
        this.skipTrivia();
        if (!this.toks[this.i] || this.toks[this.i].value !== ':') return null;
        this.eat();
        this.skipTrivia();
        const doc = stDoc(lead.comments);
        const baseDecl = {
            kind: 'TYPE', name, mods: [], extends: extendsType, implements: [], returns: '',
            pragmas: lead.pragmas, doc, shape: 'alias', base: '', fields: [], values: [],
            sections: { inputs: [], outputs: [], in_out: [] },
        };
        const t = this.toks[this.i];
        if (t && t.value === '(') {
            this.eat();
            const values = [];
            let next = 0n;
            for (;;) {
                const l = this.collect();
                const v = this.toks[this.i];
                if (!v) break;
                if (v.value === ')') { this.eat(); break; }
                if (v.value === ',') { this.eat(); continue; }
                if (v.type !== 'ident') { this.i++; continue; }
                const mname = v.value;
                this.eat();
                let init = null;
                const between = this.takeTrailing();
                this.skipTrivia();
                if (this.toks[this.i] && (this.toks[this.i].value === ':=' || this.toks[this.i].value === '=')) {
                    this.eat();
                    init = this.parseEnumValue();
                }
                if (this.toks[this.i] && this.toks[this.i].value === ',') this.eat();
                const trailing = this.takeTrailing();
                const value = init != null ? init : next.toString();
                next = init != null ? stEnumNext(value, next) : next + 1n;
                const docComments = (l.comments || []).length ? l.comments : (between.length ? between : trailing);
                values.push({ name: mname, value, doc: stDoc(docComments) });
            }
            this.skipTrivia();
            const base = this.readType((tok) => (tok.type === 'sym' && (tok.value === ';' || tok.value === ':='))
                || (tok.type === 'ident' && /^END_TYPE$/i.test(tok.value)));
            this.skipTrivia();
            if (this.toks[this.i] && this.toks[this.i].value === ';') this.eat();
            this.skipTrivia();
            if (this.toks[this.i] && this.toks[this.i].type === 'ident' && this.toks[this.i].value.toUpperCase() === 'END_TYPE') this.eat();
            return { ...baseDecl, shape: 'enum', base: base || 'INT', values };
        }
        if (t && t.type === 'ident' && (t.value.toUpperCase() === 'STRUCT' || t.value.toUpperCase() === 'UNION')) {
            const shape = t.value.toUpperCase() === 'UNION' ? 'union' : 'struct';
            this.eat();
            const endKw = shape === 'union' ? 'END_UNION' : 'END_STRUCT';
            const fields = [];
            for (;;) {
                const l = this.collect();
                const tok = this.toks[this.i];
                if (!tok) break;
                if (tok.type === 'ident' && tok.value.toUpperCase() === endKw) { this.eat(); break; }
                if (tok.value === ';') { this.eat(); continue; }
                const before = this.i;
                const decl = this.parseVar(l, false);
                if (decl) fields.push(...decl);
                else if (this.i === before) this.i++;
            }
            this.skipTrivia();
            if (this.toks[this.i] && this.toks[this.i].value === ';') this.eat();
            this.skipTrivia();
            if (this.toks[this.i] && this.toks[this.i].type === 'ident' && this.toks[this.i].value.toUpperCase() === 'END_TYPE') this.eat();
            return { ...baseDecl, shape, fields };
        }
        const base = this.readType((tok) => (tok.type === 'sym' && tok.value === ';')
            || (tok.type === 'ident' && /^END_TYPE$/i.test(tok.value)));
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].value === ';') this.eat();
        this.skipTrivia();
        if (this.toks[this.i] && this.toks[this.i].type === 'ident' && this.toks[this.i].value.toUpperCase() === 'END_TYPE') this.eat();
        return { ...baseDecl, shape: 'alias', base };
    }

    /** The first top-level declaration the text holds, or null when it holds none (an accessor or action text). */
    parseDeclaration() {
        for (;;) {
            const lead = this.collect();
            if (this.i >= this.toks.length) return null;
            const t = this.toks[this.i];
            if (t.type !== 'ident') { this.i++; continue; }
            const kw = t.value.toUpperCase();
            if (kw === 'TYPE') { this.eat(); return this.parseType(lead); }
            if (kw === 'VAR_GLOBAL') { this.eat(); return this.parseGlobal(lead); }
            if (kw === 'METHOD') { this.eat(); return this.parseMethod(lead); }
            if (kw === 'PROPERTY') { this.eat(); return this.parseProperty(lead); }
            if (kw === 'FUNCTION_BLOCK' || kw === 'FUNCTION' || kw === 'PROGRAM' || kw === 'INTERFACE') {
                this.eat();
                return this.parsePou(kw, lead);
            }
            this.i++;
        }
    }
}

/** The next implicit enum value after `text`. */
function stEnumNext(text, next) {
    const t = String(text || '').trim().replace(/_/g, '');
    const based = /^(-?)(2|8|16)#([0-9a-f]+)$/i.exec(t);
    if (based) {
        const radix = BigInt(based[2]);
        let value = 0n;
        for (const ch of based[3].toLowerCase()) {
            const digit = parseInt(ch, Number(radix));
            if (Number.isNaN(digit) || digit >= Number(radix)) return next + 1n;
            value = value * radix + BigInt(digit);
        }
        return (based[1] ? -value : value) + 1n;
    }
    if (/^-?\d+$/.test(t)) return BigInt(t) + 1n;
    return next + 1n;
}

/**
 * The records of a `.library` archive: `{entries, globals, lists}` in the archive record shape. Declarations come from each object's ST `Interface` text; the implementation bodies are never
 * read. A method or property that is private, protected, internal or `hide` is not public and stays out;
 * `conditionalshow` and `Internal` top-level symbols are kept with their flag (the contents view leaves
 * them out; `internal.json` stays the pipeline's authority). An `FB_init` that takes init arguments is kept,
 * marked `hide` or not, with all its inputs, the two compiler flags and `hide` ones included. With `options.docs` every record, method, row
 * and enum member carries its `doc` text and every global row its list's `listDoc`. With
 * `options.derivable` a block also keeps what a project can use of it beyond the public signature: an
 * `FB_init` with only the compiler flags, its protected methods and properties (`visibility`), its `VAR` rows
 * (`locals`, which a block that extends it reads), its `VAR CONSTANT` rows (`constants`, which its array bounds
 * name), its actions' names and what `hide` keeps out of completion lists only. With `options.access` too, a block has its PRIVATE
 * and INTERNAL members as well, and each block, member and accessor its modifiers (`visibility`, `getVisibility`, `setVisibility`,
 * `abstract`, `final`). A list's record has its `qualified_only` mark.
 */
function recordsLibrary(lib, options = {}) {
    const docs = Boolean(options && options.docs);
    const derivable = Boolean(options && options.derivable);
    const access = derivable && Boolean(options.access);
    const entries = new Map();
    const lists = new Map();
    const globals = [];
    const nodes = lib.nodes ? [...lib.nodes.values()] : [];
    const parsed = new Map();
    for (const n of nodes) {
        const type = String(n.meta && n.meta.TypeGuid || '').toLowerCase();
        const text = interfaceText(n.object);
        let decl = null;
        if (text) {
            try {
                const parser = new StDeclarationParser(text);
                decl = parser.parseDeclaration();
                // A list may have several VAR_GLOBAL blocks
                for (let more = decl; more && more.kind === 'GLOBAL';) {
                    more = parser.parseDeclaration();
                    if (more && more.kind === 'GLOBAL') decl.vars.push(...more.vars);
                }
            } catch { decl = null; }
        }
        parsed.set(n, { type, decl });
    }
    const byOwner = new Map();
    for (const n of nodes) {
        const parent = String(n.meta.ParentGuid || '').toLowerCase();
        if (parent === ZERO_GUID) continue;
        if (!byOwner.has(parent)) byOwner.set(parent, []);
        byOwner.get(parent).push(n);
    }
    const keyOf = (n) => String(n.meta.Guid || '').toLowerCase();
    const restricted = (decl, inBlock) => !(access && inBlock) && (decl.mods || []).some((m) => m === 'PRIVATE' || m === 'INTERNAL' || (m === 'PROTECTED' && !derivable));
    const closing = (word) => ['PRIVATE', 'PROTECTED', 'INTERNAL'].find((w) => w === word);
    const visibilityOf = (decl, inBlock) => {
        const mods = decl.mods || [];
        const own = access && inBlock ? mods.find(closing) : mods.includes('PROTECTED') && 'PROTECTED';
        return { ...(own ? { visibility: own } : {}), ...(access && inBlock && mods.includes('ABSTRACT') ? { abstract: true } : {}), ...(access && inBlock && mods.includes('FINAL') ? { final: true } : {}) };
    };
    /** An accessor's own access: its text starts with it. */
    const accessorAccess = (node) => closing(((/^\s*(\w+)/.exec(interfaceText(node.object) || '') || [])[1] || '').toUpperCase());
    const kept = (m) => OPEN_METHOD(m) || (derivable && /^FB_init$/i.test(m.name));
    const flagOf = (decl) => {
        const attrs = stPragmaAttrs(decl.pragmas);
        return {
            hidden: attrs.has('hide'),
            internal: (decl.mods || []).includes('INTERNAL') || attrs.has('internal'),
            conditional: attrs.has('conditionalshow'),
        };
    };
    const rowOut = (r) => {
        /** @type {any} */
        const row = { name: r.name, type: r.type, default: r.default || '', constant: Boolean(r.constant), ...(r.at === undefined ? {} : { at: r.at }) };
        if (docs) row.doc = r.doc || '';
        return row;
    };
    // A field, parameter or global marked {attribute 'hide'} is not in XAE's public signature: leave it out.
    // It can still be used by name, so a derivable record keeps it.
    const hides = (r) => !derivable && stPragmaAttrs(r.pragmas || []).has('hide');
    const visible = (r) => !hides(r);
    const rowsOut = (rows) => (rows || []).filter(visible).map(rowOut);
    const memberOf = (node, inBlock) => {
        const p = parsed.get(node);
        if (!p || !p.decl) return null;
        const d = p.decl;
        const nodeType = String(node.meta && node.meta.TypeGuid || '').toLowerCase();
        if (d.kind === 'METHOD') {
            if (nodeType !== LIB_METHOD && nodeType !== LIB_INTERFACE_METHOD) return null;
            const declared = { name: d.name, inputs: d.sections.inputs };
            // `hide` keeps an FB_init out of lists only: a declaration still passes its arguments
            if (restricted(d, inBlock) || (hides(d) && !TAKES_INIT_ARGUMENTS(declared))) return null;
            if (!IDENT.test(d.name) || !kept(declared)) return null;
            /** @type {any} */
            const m = {
                name: d.name,
                // A declaration can pass a hidden init argument by name, so FB_init keeps every input
                inputs: TAKES_INIT_ARGUMENTS(declared) ? declared.inputs.map(rowOut) : rowsOut(d.sections.inputs),
                outputs: rowsOut(d.sections.outputs),
                in_out: rowsOut(d.sections.in_out),
                returns: d.returns || '',
                ...visibilityOf(d, inBlock),
            };
            if (docs) m.doc = d.doc || '';
            return { method: m };
        }
        if (d.kind === 'PROPERTY') {
            if (nodeType !== LIB_PROPERTY) return null;
            if (restricted(d, inBlock) || hides(d)) return null;
            if (!IDENT.test(d.name)) return null;
            let get = false;
            let set = false;
            const own = {};
            for (const ch of byOwner.get(keyOf(node)) || []) {
                const ct = String(ch.meta.TypeGuid || '').toLowerCase();
                if (!LIB_ACCESSOR.has(ct) || !ch.object || !ch.object.fields) continue;
                if (ch.object.fields.IsGet === true) get = true;
                else if (ch.object.fields.IsGet === false) set = true;
                const word = access && inBlock && accessorAccess(ch);
                if (word) own[ch.object.fields.IsGet === true ? 'getVisibility' : 'setVisibility'] = word;
            }
            /** @type {any} */
            const pr = { name: d.name, type: d.type || '', get, set, ...own, ...visibilityOf(d, inBlock) };
            if (docs) pr.doc = d.doc || '';
            return { property: pr };
        }
        return null;
    };
    const membersOfNode = (node, inBlock) => {
        const methods = [];
        const properties = [];
        for (const ch of byOwner.get(keyOf(node)) || []) {
            const m = memberOf(ch, inBlock);
            if (!m) continue;
            if (m.method) methods.push(m.method);
            else if (m.property) properties.push(m.property);
        }
        return { methods, properties };
    };
    for (const n of nodes) {
        const p = parsed.get(n);
        if (!p || !p.decl) continue;
        const { type, decl } = p;
        const meta = n.meta;
        if (type === LIB_POU || type === LIB_INTERFACE) {
            const expected = type === LIB_INTERFACE ? ['INTERFACE'] : ['FUNCTION_BLOCK', 'FUNCTION', 'PROGRAM'];
            if (!expected.includes(decl.kind) || !IDENT.test(decl.name)) continue;
            const flags = flagOf(decl);
            const members = membersOfNode(n, decl.kind === 'FUNCTION_BLOCK');
            const record = {
                name: decl.name,
                kind: decl.kind,
                extends: decl.extends || null,
                implements: decl.implements || [],
                inputs: rowsOut(decl.sections.inputs),
                outputs: rowsOut(decl.sections.outputs),
                in_out: rowsOut(decl.sections.in_out),
                returns: decl.kind === 'FUNCTION' ? (decl.returns || '') : '',
                methods: members.methods.filter(kept),
                properties: members.properties.filter((pr) => IDENT.test(pr.name)),
            };
            if (derivable && decl.kind === 'FUNCTION_BLOCK') {
                if (access) for (const mod of ['ABSTRACT', 'FINAL']) if ((decl.mods || []).includes(mod)) record[mod.toLowerCase()] = true;
                record.locals = rowsOut(decl.sections.locals);
                record.constants = rowsOut(decl.sections.constants);
                record.actions = (byOwner.get(keyOf(n)) || []).filter((a) => String(a.meta.TypeGuid || '').toLowerCase() === LIB_ACTION && IDENT.test(a.meta.Name)).map((a) => a.meta.Name);
            }
            if (docs) record.doc = decl.doc || '';
            entries.set(upper(decl.name), { name: decl.name, category: 'pou', ...flags, record });
        } else if (type === LIB_DUT || type === LIB_DUT_CODESYS) {
            if (decl.kind !== 'TYPE' || !IDENT.test(decl.name)) continue;
            const flags = flagOf(decl);
            let record;
            if (decl.shape === 'enum') {
                record = {
                    name: decl.name, kind: 'enum', base: decl.base || 'INT', extends: null, fields: [],
                    values: decl.values.map((v) => (docs ? { name: v.name, value: v.value, doc: v.doc || '' } : { name: v.name, value: v.value })),
                };
            } else if (decl.shape === 'struct' || decl.shape === 'union') {
                record = {
                    name: decl.name, kind: decl.shape, base: '', extends: decl.extends || null,
                    fields: rowsOut(decl.fields), values: [],
                };
            } else {
                record = { name: decl.name, kind: 'alias', base: decl.base, extends: null, fields: [], values: [] };
            }
            if (docs) record.doc = decl.doc || '';
            const marked = decl.shape === 'enum' && stPragmaAttrs(decl.pragmas).has('qualified_only');
            entries.set(upper(decl.name), { name: decl.name, category: 'type', ...flags, ...(marked ? { qualified_only: true } : {}), record });
        } else if (type === LIB_GVL) {
            if (decl.kind !== 'GLOBAL') continue;
            const name = meta.Name;
            if (!IDENT.test(name)) continue;
            const flags = flagOf(decl);
            lists.set(upper(name), { name, ...flags, qualified_only: stPragmaAttrs(decl.pragmas).has('qualified_only') });
            if (flags.hidden) continue;
            const listDoc = docs ? decl.doc || '' : '';
            for (const v of decl.vars) {
                if (!IDENT.test(v.name) || !visible(v)) continue;
                const row = { name: v.name, type: v.type, value: v.default || '', constant: Boolean(v.constant), list: name, list_is_page_title: false };
                if (docs) { row.doc = v.doc || ''; row.listDoc = listDoc; }
                globals.push(row);
            }
        }
    }
    return { entries, globals, lists };
}
// ---------------------------------------------------------------- the installed library

function compareVersions(a, b) {
    const parts = (v) => String(v || '').split(/[^0-9]+/).filter(Boolean).map(Number);
    const x = parts(a);
    const y = parts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d) return d;
    }
    return 0;
}

// ---------------------------------------------------------------- the Library Manager contents view

const FOLDER_TYPE = '738bea1e-99bb-4f04-90bb-a7a567e74e3a'; // a folder node of the archive's project tree
const PARENT_OBJECTS_PROP = '829a18f2-c514-4f6e-9634-1df173429203'; // the property: [[relation, parent folder guid]]

/**
 * The "External Types" list the Library Manager shows first in its contents view: the `DataType` entries
 * of the archive's `ExternalTypes.auxiliary` (a `TcModuleClass` XML — the types the library exposes to the
 * runtime), with the comment each one carries. Ordered as the view lists them — non-interfaces first,
 * then interfaces, each by name.
 * @param {object} lib A `.library` archive from {@link readLibrary}.
 * @returns {Array<{name: string, namespace: string, kind: string, doc: string}>}
 */
function externalTypes(lib) {
    // An archive may spell the entry lower-case (`externaltypes.auxiliary`); the lookup is by name, so find it first.
    const entry = (/** @type {any} */ (lib).entries || []).find((e) => String(e.name).toLowerCase() === 'externaltypes.auxiliary');
    let xml;
    try { xml = /** @type {any} */ (lib).data(entry ? entry.name : 'ExternalTypes.auxiliary'); } catch { xml = undefined; }
    if (!xml || !xml.length) return [];
    const text = xml.toString('utf8').replace(/^\uFEFF/, '');
    const out = [];
    for (const m of text.matchAll(/<DataType>([\s\S]*?)<\/DataType>/g)) {
        const body = m[1];
        const nameTag = /<Name([^>]*)>([^<]*)<\/Name>/.exec(body);
        if (!nameTag) continue;
        const name = nameTag[2].trim();
        const ns = /Namespace="([^"]*)"/.exec(nameTag[1]);
        const comment = /<Comment>\s*(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))\s*<\/Comment>/.exec(body);
        const doc = comment ? (comment[1] ?? comment[2] ?? '').trim() : '';
        const base = /<BaseType[^>]*>([^<]*)<\/BaseType>/.exec(body);
        const baseType = base ? base[1].trim() : '';
        const kind = /<EnumInfo>/.test(body) ? 'enum'
            : /^ITc[A-Z]/.test(baseType) || /^ITc[A-Z]/.test(name) ? 'interface'
                : 'type';
        out.push({ name, namespace: ns ? ns[1] : '', kind, doc });
    }
    out.sort((a, b) => (Number(a.kind === 'interface') - Number(b.kind === 'interface'))
        || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return out;
}

/**
 * The Library Manager's "Contents of selected library" tree, read from the archive itself: the project
 * folders as the vendor keeps them (DUTs, GVLs, POUs, Interfaces, Version, Internal, EventLogger …) with
 * the public symbols each holds, and "External Types" first. Hidden (`hide`), Internal-flagged and
 * `conditionalshow` symbols stay out, as the Library Manager leaves them out, and so does every folder
 * they leave empty. Within a folder the kinds come in the view's order — enums, structs, unions, aliases,
 * folders, interfaces, function blocks, functions, programs — and by name inside a kind.
 * @param {object} lib A `.library` archive from {@link readLibrary}.
 * @returns {Array<{name: string, items: Array}>} Folders in display order. An item is a subfolder
 *   `{name, folder: true, items}`, a symbol `{name, kind}`, or in External Types `{name, kind, namespace, doc}`.
 */
function contentsTree(lib, records) {
    const folders = new Map(); // lower-case guid -> { name, items: [] }
    const parents = new Map(); // lower-case guid -> [parent guid, …] from the ParentObjects property
    for (const [guid, m] of /** @type {any} */ (lib).metadata) {
        const key = String(guid).toLowerCase();
        const nodeType = String(m.TypeGuid || '').toLowerCase();
        if (nodeType === FOLDER_TYPE || nodeType === LIB_FOLDER_ALT) folders.set(key, { name: m.Name, folder: true, items: [] });
        const list = [];
        for (const [pid, pv] of m.Properties || []) {
            if (String(pid).toLowerCase() !== PARENT_OBJECTS_PROP) continue;
            const pairs = pv && pv.fields && pv.fields.ParentObjects;
            if (!Array.isArray(pairs)) continue;
            for (const pair of pairs) if (pair && pair[1]) list.push(String(pair[1]).toLowerCase());
        }
        if (list.length) parents.set(key, list);
    }
    /** The symbol a metadata name stands for, when the view shows it; null for hidden, internal,
     * conditional, or unknown ones. */
    const publicSymbol = (name) => {
        const key = upper(name);
        const entry = records.entries.get(key);
        if (entry) return !entry.hidden && !entry.internal && !entry.conditional ? { name: entry.name, kind: entry.record.kind } : null;
        const list = records.lists.get(key);
        if (list) return !list.hidden && !list.internal && !list.conditional ? { name: list.name, kind: 'GVL' } : null;
        return null;
    };
    // Folder children: a subfolder is a folder whose ParentObjects names another folder; a top-level folder
    // has no ParentObjects at all. A folder inside a symbol (a method's Public/Get/Set folders) is neither,
    // and stays out of the view. Symbols sit in the folder their ParentObjects name.
    const childrenOf = new Map(); // folder guid -> folder guids
    const symbolsOf = new Map(); // folder guid -> symbol items
    const top = [];
    for (const [guid] of folders) {
        const ps = parents.get(guid) || [];
        const parentFolders = ps.filter((p) => folders.has(p) && p !== guid);
        for (const p of parentFolders) {
            if (!childrenOf.has(p)) childrenOf.set(p, []);
            if (!childrenOf.get(p).includes(guid)) childrenOf.get(p).push(guid);
        }
        if (ps.length === 0) top.push(guid);
    }
    for (const [guid, m] of /** @type {any} */ (lib).metadata) {
        const key = String(guid).toLowerCase();
        if (folders.has(key)) continue;
        for (const p of parents.get(key) || []) {
            if (!folders.has(p)) continue;
            const symbol = publicSymbol(m.Name);
            if (!symbol) continue;
            if (!symbolsOf.has(p)) symbolsOf.set(p, []);
            const list = symbolsOf.get(p);
            if (!list.some((x) => x.name === symbol.name)) list.push(symbol);
        }
    }
    const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    // The order the view gives siblings: data types first (enum, struct, union, alias), then folders, then
    // the callables (interface, function block, function, program); by name inside a kind.
    const KIND_RANK = { enum: 0, struct: 1, union: 2, alias: 3, interface: 5, function_block: 6, function: 7, program: 8 };
    const rank = (item) => (item.folder ? 4 : (KIND_RANK[String(item.kind || '').toLowerCase()] ?? 9));
    const build = (guid) => {
        const node = folders.get(guid);
        const subfolders = (childrenOf.get(guid) || []).map(build).filter((f) => f.items.length > 0);
        const symbols = (symbolsOf.get(guid) || []).slice();
        const items = [...subfolders, ...symbols].sort((a, b) => rank(a) - rank(b) || byName(a, b));
        return { name: node.name, folder: true, items };
    };
    const out = top.map(build).filter((f) => f.items.length > 0).sort(byName);
    const external = externalTypes(lib);
    if (external.length > 0) out.unshift({ name: 'External Types', folder: true, items: external });
    return out;
}

/** The Library Manager contents tree of a `.library` archive. */
function contents(lib) {
    return contentsTree(lib, recordsLibrary(lib));
}

/**
 * The newest installed `.library` file of a library title: `<root>/<Company>/<Title>/<Version>/*.library`.
 * @param {string} root The managed-libraries root (`.../Managed Libraries`).
 * @param {string} title The library's title.
 * @returns {{file: string, version: string}|null} `null` when no `.library` archive is installed.
 */
function findLibraryArchive(root, title) {
    let found = null;
    let foundVersion = '';
    let foundCompany = '';
    const companies = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())
        .map((d) => d.name).sort();
    for (const company of companies) {
        const titleDir = path.join(root, company, title);
        let dirents;
        try { dirents = fs.readdirSync(titleDir, { withFileTypes: true }); } catch { continue; }
        for (const v of dirents.filter((d) => d.isDirectory())) {
            const files = fs.readdirSync(path.join(titleDir, v.name)).filter((x) => /\.library$/i.test(x)).sort();
            for (const f of files) {
                const order = compareVersions(v.name, foundVersion);
                if (!found || order > 0 || (order === 0 && company < foundCompany)) {
                    foundVersion = v.name;
                    foundCompany = company;
                    found = path.join(titleDir, v.name, f);
                }
            }
        }
    }
    return found ? { file: found, version: foundVersion } : null;
}

module.exports = {
    readLibrary, interfaceText, stTokens, renderStTokens, StDeclarationParser, cleanStComment, stDoc, stPragmaAttrs,
    recordsLibrary, contents, contentsTree, externalTypes, findLibraryArchive, compareVersions,
    readZipEntries, varint, envelope, parseStringTable, parseSchemaTable, IRReader,
    RECORD_MAGIC, STRING_TABLE, SCHEMA_TABLE,
};
