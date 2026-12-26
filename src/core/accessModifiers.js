'use strict';

/**
 * @file core/accessModifiers.js
 * @description The access modifiers, ABSTRACT and FINAL of library blocks and members, as a stub pack's manifest gives them.
 */

/**
 * The modifiers a manifest gives a block, a method or a property; an open one has none. `setAccess` and `getAccess`
 * are an accessor's own.
 * @param {any} m
 * @returns {{access?: string, getAccess?: string, setAccess?: string, abstract?: boolean, final?: boolean}}
 */
function modifiersOf(m) {
    const access = (/** @type {any} */ visibility, /** @type {any} */ internal) => (internal === true ? 'INTERNAL' : /^(?:PRIVATE|PROTECTED)$/.test(String(visibility || '')) ? visibility : '');
    const all = { access: access(m.visibility, m.internal), getAccess: access(m.getVisibility, m.getInternal), setAccess: access(m.setVisibility, m.setInternal), abstract: m.isAbstract === true, final: m.isFinal === true };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v));
}

/** The modifiers as text: `PROTECTED ABSTRACT`, `SET PRIVATE`; '' for an open member. */
function modifierText(m) {
    return [[m.access, m.abstract && 'ABSTRACT', m.final && 'FINAL'].filter(Boolean).join(' '),
        m.getAccess && `GET ${m.getAccess}`, m.setAccess && `SET ${m.setAccess}`].filter(Boolean).join(' · ');
}

/** The modifiers of a view's or registry's member, to copy it with them. */
function copyModifiers(m) {
    return Object.fromEntries(['access', 'getAccess', 'setAccess', 'abstract', 'final'].filter((k) => m[k]).map((k) => [k, m[k]]));
}

module.exports = { modifiersOf, modifierText, copyModifiers };
