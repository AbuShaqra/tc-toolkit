// SPDX-License-Identifier: GPL-3.0-only WITH STruCpp-runtime-exception
// Copyright (c) 2025 Autonomy®
// This file is part of the STruC++ Runtime Library and is covered by the
// STruC++ Runtime Library Exception. See COPYING.RUNTIME for details.
/**
 * STruC++ Runtime — retain-variable marshalling.
 *
 * One implementation of the blob format and the pack/unpack walk, shared by
 * every host. Both the Arduino firmware and the OpenPLC v4 daemon already
 * vendor this directory, so neither writes packing code of its own and the two
 * cannot drift: a blob written by a firmware is readable by a daemon built from
 * the same compiler.
 *
 * WHAT THIS IS NOT
 * ----------------
 * It is not storage, and it decides nothing about persistence. It turns the
 * retained leaves into a byte array and back. Where those bytes live — EEPROM,
 * NVS, FRAM, battery-backed SRAM, a file — and how often they are written is
 * entirely the platform driver's business.
 *
 * WHY (arr, elem) AND NOT AN OFFSET
 * ---------------------------------
 * An earlier design described each retained variable as
 * `{ name, offsetof(Class, member), sizeof(IECVar<T>) }`. Three things were
 * wrong with it, and all three go away here:
 *
 *   - `sizeof(IECVar<T>)` is the whole wrapper. A DINT measures 12 bytes, not
 *     4, and the extra bytes are `forced_` and `forced_value_` — so persisting
 *     that region carried the debugger's forcing state across a power cycle.
 *     Here every value moves through `handle_read` / `handle_write`, which
 *     touch the value and nothing else.
 *   - `offsetof` on a program class is `offsetof` on a non-standard-layout type
 *     (it derives from ProgramBase and has virtuals) — conditionally supported,
 *     and it warns.
 *   - It could only describe members of a PROGRAM. A retained variable inside a
 *     nested function block, or a retained CONFIGURATION global, had no
 *     representation at all. Leaf indices already cover both.
 *
 * ORDER IS THE CONTRACT. `retain_vars[]` is emitted in the codegen's leaf-walk
 * order and the payload packs values in exactly that order, so the blob needs
 * no per-entry addressing. `retain_layout_hash` is what makes that safe: it
 * changes when the ordered set of retained leaves changes, and a blob whose
 * hash disagrees is refused rather than unpacked into the wrong variables.
 *
 * WIDTHS COME FROM THE RUNTIME, NEVER FROM A MANIFEST. `size_of(arr, elem)`
 * reports what the debug transport moves for a scalar leaf. A STRING or WSTRING
 * does not go through that transport, whose window holds 126 characters only:
 * it is packed here from its own storage, every character it can hold
 * (`debug_retain_string`, generated beside the tables).
 */

#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "debug_table.hpp"
#include "iec_force.hpp"

#ifdef __AVR__
// retain_vars[] is in flash there (STRUCPP_DEBUG_FLASH)
#include <avr/pgmspace.h>
#endif

namespace strucpp {
namespace retain {

// =============================================================================
// Blob format
// =============================================================================
//
//   off  size  field
//   ---  ----  -----------------------------------------------------------
//     0     2  magic         0x4F52 ('O','R'), little-endian
//     2     1  format        FORMAT_VERSION
//     3     1  flags         reserved, must be 0
//     4     4  layout_hash   strucpp::debug::retain_layout_hash
//     8     4  payload_len   packed value bytes that follow
//    12     4  crc32         over bytes [0,12) + payload
//   ---  ----  -----------------------------------------------------------
//    16     N  payload       values in retain_vars[] order, natural width,
//                            no padding and no per-entry addressing; a
//                            STRING(n) is its n characters, a WSTRING(n) its n
//                            little-endian code units, zero past the value
//
// The first four bytes are the same in every format, so a blob of another
// format is told by its version (LoadResult::BadFormat) whatever its length.
//
// Sixteen bytes of overhead, once. Everything after it is payload — no paths,
// no indices, no type tags. The mapping from byte range to variable lives in
// the compiled program, where storage is free, and not in the retain region,
// where it is scarce: a 4 KB EEPROM holds around a thousand retained DINTs.

constexpr uint16_t MAGIC          = 0x4F52;
// 2: TIME, DATE, TOD and DT are 4 bytes (they were 8 in format 1).
// 3: a 32-bit payload length, strings in full, and a layout hash that covers
//    string lengths, subrange bounds and enumeration values.
constexpr uint8_t  FORMAT_VERSION = 3;
constexpr uint16_t HEADER_SIZE    = 16;
/** Header bytes the crc covers: all before the crc field. */
constexpr uint16_t CRC_OFFSET     = 12;
/** Bytes that name the format: magic, version, flags. */
constexpr uint16_t FORMAT_PREFIX  = 4;

/** Outcome of a load. Anything other than `Ok` leaves every variable at its
 *  declared initial value, which is the correct cold-start behaviour. */
enum class LoadResult : uint8_t {
    Ok = 0,
    /** Nothing stored yet, or the store was cleared. First boot looks like this. */
    Empty,
    /** Not a retain blob (or a torn write that lost the header). */
    BadMagic,
    /** Written by a different format version, such as an older runtime. */
    BadFormat,
    /** Header and payload disagree — a torn or corrupted write. */
    BadCrc,
    /** Written by a program whose retained variables differ. Refused, not
     *  unpacked: the bytes would land in the wrong variables. */
    StaleLayout,
    /** Payload shorter than this program's retained leaves need. */
    Truncated,
};

// -----------------------------------------------------------------------------
// Host-supplied leaf accessors.
//
// Function pointers, so one implementation serves both hosts. The Arduino glue
// passes `strucpp::debug::handle_*` directly. The v4 daemon passes its dlsym'd
// thunks — and for the write it passes the path that routes a LOCATED leaf
// through the image journal, because poking such a leaf's IECVar directly is
// undone by the next copy-in from the process image.
// -----------------------------------------------------------------------------

/** Read one leaf's value. Returns bytes written, 0 on failure. */
using ReadLeaf = uint16_t (*)(uint8_t arr, uint16_t elem, uint8_t* dest);

/** Write one leaf's value. Must be a plain write — NEVER a force. Restoring a
 *  retained value must not pin it: the program has to be able to move it on the
 *  very next scan, and an operator's force must stay authoritative. */
using WriteLeaf = uint8_t (*)(uint8_t arr, uint16_t elem, const uint8_t* bytes, uint16_t len);

/** Bytes this leaf occupies on the debug transport. */
using SizeLeaf = uint16_t (*)(uint8_t arr, uint16_t elem);

// =============================================================================
// crc32
// =============================================================================

/**
 * Bitwise CRC-32 (IEEE 802.3, reflected). No lookup table on purpose: a 1 KB
 * table is real money on a 2 KB-SRAM part, and this runs once per save over a
 * blob measured in tens or hundreds of bytes.
 */
inline uint32_t crc32(const uint8_t* data, size_t len, uint32_t seed = 0xFFFFFFFFu) noexcept {
    uint32_t crc = seed;
    for (size_t i = 0; i < len; ++i) {
        crc ^= data[i];
        for (uint8_t bit = 0; bit < 8; ++bit) {
            crc = (crc & 1u) ? ((crc >> 1) ^ 0xEDB88320u) : (crc >> 1);
        }
    }
    return crc;
}

// =============================================================================
// Little-endian field access
// =============================================================================
//
// Explicit byte-at-a-time, not a struct cast: the blob may be handed over
// unaligned (a driver's read buffer, an offset into a flash page), and AVR and
// ARM disagree about what that costs. Little-endian is fixed by the format so a
// blob stays portable between a target and a host-side tool.

inline void put_u16(uint8_t* p, uint16_t v) noexcept {
    p[0] = static_cast<uint8_t>(v & 0xFFu);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFFu);
}

inline void put_u32(uint8_t* p, uint32_t v) noexcept {
    p[0] = static_cast<uint8_t>(v & 0xFFu);
    p[1] = static_cast<uint8_t>((v >> 8) & 0xFFu);
    p[2] = static_cast<uint8_t>((v >> 16) & 0xFFu);
    p[3] = static_cast<uint8_t>((v >> 24) & 0xFFu);
}

inline uint16_t get_u16(const uint8_t* p) noexcept {
    return static_cast<uint16_t>(static_cast<uint16_t>(p[0]) |
                                 static_cast<uint16_t>(static_cast<uint16_t>(p[1]) << 8));
}

inline uint32_t get_u32(const uint8_t* p) noexcept {
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}

// =============================================================================
// Sizing
// =============================================================================

/** retain_vars[i], read as read_entry() (debug_dispatch.hpp) reads its tables; `i` must be in range. */
inline debug::RetainVar read_retain_var(uint32_t i) noexcept {
#ifdef __AVR__
    debug::RetainVar v{0, 0};
#ifdef RAMPZ
    const uint32_t at = pgm_get_far_address(debug::retain_vars) + i * sizeof(debug::RetainVar);
    v.arr  = pgm_read_byte_far(at + offsetof(debug::RetainVar, arr));
    v.elem = pgm_read_word_far(at + offsetof(debug::RetainVar, elem));
#else
    const debug::RetainVar* at = &debug::retain_vars[i];
    v.arr  = pgm_read_byte(&at->arr);
    v.elem = pgm_read_word(&at->elem);
#endif
    return v;
#else
    return debug::retain_vars[i];
#endif
}

/** Packed bytes of retained leaf `i`: a string's whole capacity, else its transport width. */
inline size_t leaf_width(uint32_t i, SizeLeaf size_of) noexcept {
    const debug::RetainString s = debug::debug_retain_string(i);
    if (s.ptr != nullptr) return static_cast<size_t>(s.capacity) * s.unit;
    const debug::RetainVar v = read_retain_var(i);
    return size_of(v.arr, v.elem);
}

/** Packed payload size for this program's retained leaves. */
inline size_t payload_size(SizeLeaf size_of) noexcept {
    size_t total = 0;
    for (uint32_t i = 0; i < debug::retain_var_count; ++i) {
        total += leaf_width(i, size_of);
    }
    return total;
}

/**
 * Total blob size, header included. Zero when nothing is retained — a host can
 * use that to skip the whole path, and a driver to skip provisioning storage.
 */
inline size_t blob_size(SizeLeaf size_of) noexcept {
    if (debug::retain_var_count == 0) return 0;
    return HEADER_SIZE + payload_size(size_of);
}

// =============================================================================
// Strings
// =============================================================================

/** Holds the lock of the shared global leaf `i` lives in; a no-op for any other leaf. */
class StringGuard {
public:
#ifdef STRUCPP_THREADED
    explicit StringGuard(uint32_t i) noexcept {
        const debug::RetainVar v = read_retain_var(i);
        lock_ = static_cast<std::recursive_mutex*>(debug::debug_leaf_lock(v.arr, v.elem));
        if (lock_ != nullptr) lock_->lock();
    }
    ~StringGuard() {
        if (lock_ != nullptr) lock_->unlock();
    }
    StringGuard(const StringGuard&) = delete;
    StringGuard& operator=(const StringGuard&) = delete;

private:
    std::recursive_mutex* lock_;
#else
    explicit StringGuard(uint32_t) noexcept {}
#endif
};

/** Pack string `s`: its characters up to the NUL (a forced string's forced ones), then zeros. */
inline void pack_string(const debug::RetainString& s, uint8_t* out) noexcept {
    memset(out, 0, static_cast<size_t>(s.capacity) * s.unit);
    uint16_t bytes = 0;
    const void* forced = force::value_ptr(s.ptr, &bytes);
    const uint8_t* src = static_cast<const uint8_t*>(forced != nullptr ? forced : s.ptr);
    for (uint16_t i = 0; i < s.capacity; ++i) {
        if (s.unit == 1) {
            if (src[i] == 0) return;
            out[i] = src[i];
        } else {
            char16_t c;
            memcpy(&c, src + static_cast<size_t>(i) * 2u, sizeof c);
            if (c == 0) return;
            put_u16(out + static_cast<size_t>(i) * 2u, static_cast<uint16_t>(c));
        }
    }
}

/** Restore string `s`, NUL-terminated and zero past its value; a forced one is left alone. */
inline void unpack_string(const debug::RetainString& s, const uint8_t* in) noexcept {
    if (force::is_forced(s.ptr)) return;
    memset(s.ptr, 0, (static_cast<size_t>(s.capacity) + 1u) * s.unit);
    uint8_t* dst = static_cast<uint8_t*>(s.ptr);
    for (uint16_t i = 0; i < s.capacity; ++i) {
        if (s.unit == 1) {
            if (in[i] == 0) return;
            dst[i] = in[i];
        } else {
            const char16_t c = static_cast<char16_t>(get_u16(in + static_cast<size_t>(i) * 2u));
            if (c == 0) return;
            memcpy(dst + static_cast<size_t>(i) * 2u, &c, sizeof c);
        }
    }
}

// =============================================================================
// Pack
// =============================================================================

/**
 * Serialise every retained leaf into `out`.
 *
 * Returns bytes written, or 0 if `cap` is too small or nothing is retained.
 * Allocation-free and safe to call from a scan-cycle context: a bounded walk
 * plus one crc pass.
 */
inline size_t pack(uint8_t* out, size_t cap, ReadLeaf read_leaf, SizeLeaf size_of) noexcept {
    if (debug::retain_var_count == 0) return 0;

    const size_t payload = payload_size(size_of);
    const size_t total   = static_cast<size_t>(HEADER_SIZE) + payload;
    if (out == nullptr || cap < total) return 0;

    size_t at = HEADER_SIZE;
    for (uint32_t i = 0; i < debug::retain_var_count; ++i) {
        const debug::RetainString s = debug::debug_retain_string(i);
        if (s.ptr != nullptr) {
            StringGuard guard(i);
            pack_string(s, out + at);
            at += static_cast<size_t>(s.capacity) * s.unit;
            continue;
        }
        const debug::RetainVar v = read_retain_var(i);
        const uint16_t width = size_of(v.arr, v.elem);
        if (width == 0) continue;
        // A short read leaves that leaf's bytes zeroed rather than aborting the
        // whole save: one unreadable leaf must not cost every other retained
        // value in the blob.
        if (read_leaf(v.arr, v.elem, out + at) != width) {
            memset(out + at, 0, width);
        }
        at += width;
    }

    put_u16(out + 0, MAGIC);
    out[2] = FORMAT_VERSION;
    out[3] = 0;  // flags, reserved
    put_u32(out + 4, debug::retain_layout_hash);
    put_u32(out + 8, static_cast<uint32_t>(payload));
    // crc covers the header so far plus the payload; the crc field itself
    // is excluded, which is why it sits last in the header.
    uint32_t crc = crc32(out, CRC_OFFSET);
    crc          = crc32(out + HEADER_SIZE, payload, crc);
    put_u32(out + CRC_OFFSET, crc ^ 0xFFFFFFFFu);

    return total;
}

// =============================================================================
// Unpack
// =============================================================================

/**
 * Restore every retained leaf from `blob`.
 *
 * Validates before writing anything, so a corrupt or stale store degrades to a
 * cold start rather than to plausible-looking garbage in a running machine.
 *
 * `write_leaf` must be a plain write. See {@link WriteLeaf}.
 */
inline LoadResult unpack(const uint8_t* blob,
                         size_t          len,
                         WriteLeaf       write_leaf,
                         SizeLeaf        size_of) noexcept {
    if (debug::retain_var_count == 0) return LoadResult::Ok;  // nothing to do
    if (blob == nullptr || len == 0) return LoadResult::Empty;
    if (len < FORMAT_PREFIX) return LoadResult::Truncated;

    if (get_u16(blob) != MAGIC) return LoadResult::BadMagic;
    // Before the header's length, which differs between formats
    if (blob[2] != FORMAT_VERSION) return LoadResult::BadFormat;
    if (len < HEADER_SIZE) return LoadResult::Truncated;

    const uint32_t stored = get_u32(blob + 8);
    // `len - HEADER_SIZE`, not `HEADER_SIZE + stored`: the subtraction cannot
    // underflow after the check above, while the addition could wrap on a
    // corrupted length and let the crc32 call below read past `blob`.
    if (len - HEADER_SIZE < stored) return LoadResult::Truncated;
    const size_t payload = static_cast<size_t>(stored);

    uint32_t crc = crc32(blob, CRC_OFFSET);
    crc          = crc32(blob + HEADER_SIZE, payload, crc);
    if ((crc ^ 0xFFFFFFFFu) != get_u32(blob + CRC_OFFSET)) return LoadResult::BadCrc;

    // Checked AFTER the crc: a stale-layout answer only means something once
    // the bytes are known to be intact, and reporting StaleLayout for a torn
    // write would send someone looking for a program change that never
    // happened.
    if (get_u32(blob + 4) != debug::retain_layout_hash) return LoadResult::StaleLayout;

    if (payload != payload_size(size_of)) return LoadResult::Truncated;

    size_t at = HEADER_SIZE;
    for (uint32_t i = 0; i < debug::retain_var_count; ++i) {
        const debug::RetainString s = debug::debug_retain_string(i);
        if (s.ptr != nullptr) {
            StringGuard guard(i);
            unpack_string(s, blob + at);
            at += static_cast<size_t>(s.capacity) * s.unit;
            continue;
        }
        const debug::RetainVar v = read_retain_var(i);
        const uint16_t width = size_of(v.arr, v.elem);
        if (width == 0) continue;
        // A refused write is tolerated, not fatal: one leaf must not stop the
        // remaining values from being restored.
        write_leaf(v.arr, v.elem, blob + at, width);
        at += width;
    }
    return LoadResult::Ok;
}

}  // namespace retain
}  // namespace strucpp
