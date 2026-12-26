// SPDX-License-Identifier: GPL-3.0-only WITH STruCpp-runtime-exception
// Copyright (c) 2025 Autonomy®
// This file is part of the STruC++ Runtime Library and is covered by the
// STruC++ Runtime Library Exception. See COPYING.RUNTIME for details.
//
// ============================================================================
// WARNING: KEEP THIS HEADER C++14-CLEAN.
// ----------------------------------------------------------------------------
// strucpp targets C++17 and its EMITTED code is compiled as C++17 — but this
// header is part of the C/C++ Function Block include chain, which is NOT.
// OpenPLC Editor's Arduino flow emits `c_blocks_code.cpp`, including
// `iec_var.hpp` + `iec_string.hpp` (which transitively pull in `iec_traits.hpp`
// and `iec_types.hpp`). That translation unit is compiled under whatever
// `-std=` the Arduino core picks, and every mbed-based core — Nano RP2040
// Connect, Nano 33 BLE, Opta, GIGA, Portenta, Edge — hard-codes `-std=gnu++14`.
// So any C++17/20 construct reachable from here breaks the user's C/C++ POU
// build, even though the rest of strucpp is happily on C++17.
//
// In this header (and anything it includes) do NOT use C++17/20 features
// unguarded. In particular:
//   * `std::trait_v<T>`                -> `std::trait<T>::value`
//   * `if constexpr`                  -> SFINAE / tag dispatch
//   * inline variables / `inline constexpr`
//   * `auto` non-type template params -> typed NTTPs
//   * C++17/20 library headers (<optional>, <variant>, <string_view>,
//     <concepts>, ...) -> include ONLY behind `#if __cplusplus >= ...`
//     (see the guarded <concepts> block in iec_types.hpp for the pattern).
//
// Boundary introduced in commit be85d8a. If you change which headers
// `c_blocks_code.cpp` pulls in, update this set of warnings accordingly.
// ============================================================================
/**
 * STruC++ Runtime - IEC String Types
 *
 * This header provides the IEC 61131-3 STRING type as a fixed-length string template.
 * STRING[n] represents a string with maximum length n (default 254 per IEC standard).
 * The implementation avoids dynamic memory allocation for real-time safety.
 */

#pragma once

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <algorithm>
#include <type_traits>
#include "iec_types.hpp"
#include "iec_var.hpp"
#include "iec_traits.hpp"
#include "iec_cp1252.hpp"
#include "iec_fault.hpp"

namespace strucpp {

// Forward declaration for cross-type assignment
template<size_t MaxLen> class IECStringVar;

/**
 * STRING(MaxLen) laid out as on a PLC: MaxLen + 1 characters, NUL-terminated.
 * The length is the position of the first NUL, at most MaxLen, so characters
 * and a 0 written through a POINTER TO ARRAY OF BYTE change what LEN reports.
 * Every operation that writes the string re-terminates it.
 */
template<size_t MaxLen = 254>
class STRUCPP_MAY_ALIAS IECString {
public:
    static constexpr size_t max_length = MaxLen;
    using value_type = CHAR_t;
    using size_type = size_t;

    constexpr IECString() noexcept : data_{} {}

    // A constructed string is zero past its terminator, as a PLC variable is,
    // so a pointer reading beyond the NUL sees zeros.
    IECString(const char* str) noexcept : data_{} {
        assign(str, str ? std::strlen(str) : 0);
    }

    IECString(const char* str, size_t len) noexcept : data_{} {
        assign(str, len);
    }

    template<size_t OtherLen>
    IECString(const IECString<OtherLen>& other) noexcept : data_{} {
        assign(other.c_str(), other.length());
    }

    /** From a variable of another length (a parameter of an alias type). */
    template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int> = 0>
    IECString(const IECStringVar<OtherLen>& other) noexcept;

    IECString(const IECString&) = default;
    IECString(IECString&&) = default;
    IECString& operator=(const IECString&) = default;
    IECString& operator=(IECString&&) = default;

    IECString& operator=(const char* str) noexcept {
        assign(str, str ? std::strlen(str) : 0);
        return *this;
    }

    template<size_t OtherLen>
    IECString& operator=(const IECString<OtherLen>& other) noexcept {
        assign(other.c_str(), other.length());
        return *this;
    }

    // Cross-type assignment from IECStringVar (defined after IECStringVar class)
    template<size_t OtherLen>
    inline IECString& operator=(const IECStringVar<OtherLen>& other) noexcept;

    /**
     * Store `v` up to its terminator, for a REFERENCE TO of another length:
     * nothing past it is written, as the variable may be shorter.
     */
    void store(const IECString& v) noexcept { assign(v.c_str(), v.length()); }

    /** Characters before the first NUL, at most MaxLen. */
    size_t length() const noexcept {
        const void* nul = std::memchr(data_, 0, MaxLen);
        return nul ? static_cast<size_t>(static_cast<const char*>(nul) - data_) : MaxLen;
    }
    size_t size() const noexcept { return length(); }
    constexpr size_t capacity() const noexcept { return MaxLen; }
    bool empty() const noexcept { return data_[0] == '\0'; }

    /** NUL-terminated while only runtime operations wrote the string. */
    const char* c_str() const noexcept { return data_; }
    const char* data() const noexcept { return data_; }
    char* data() noexcept { return data_; }

    char operator[](size_t index) const noexcept {
        return index < length() ? data_[index] : '\0';
    }

    char& operator[](size_t index) noexcept {
        const size_t n = length();
        return data_[index < n ? index : n];
    }

    char at(size_t index) const noexcept {
        return index < length() ? data_[index] : '\0';
    }

    void clear() noexcept {
        data_[0] = '\0';
    }

    void resize(size_t new_len) noexcept {
        if (new_len > MaxLen) new_len = MaxLen;
        const size_t n = length();
        if (new_len > n) {
            std::memset(data_ + n, ' ', new_len - n);
        }
        data_[new_len] = '\0';
    }

    template<size_t OtherLen>
    IECString& append(const IECString<OtherLen>& other) noexcept {
        return append_chars(other.c_str(), other.length());
    }

    IECString& append(const char* str) noexcept {
        if (str) append_chars(str, std::strlen(str));
        return *this;
    }

    IECString& append(char c) noexcept {
        return append_chars(&c, 1);
    }

    template<size_t OtherLen>
    IECString operator+(const IECString<OtherLen>& other) const noexcept {
        IECString result(*this);
        result.append(other);
        return result;
    }

    IECString operator+(const char* str) const noexcept {
        IECString result(*this);
        result.append(str);
        return result;
    }

    template<size_t OtherLen>
    IECString& operator+=(const IECString<OtherLen>& other) noexcept {
        return append(other);
    }

    IECString& operator+=(const char* str) noexcept {
        return append(str);
    }

    IECString& operator+=(char c) noexcept {
        return append(c);
    }

    template<size_t OtherLen>
    bool operator==(const IECString<OtherLen>& other) const noexcept {
        const size_t n = length();
        if (n != other.length()) return false;
        return std::memcmp(data_, other.c_str(), n) == 0;
    }

    bool operator==(const char* str) const noexcept {
        if (!str) return empty();
        const size_t n = length();
        return std::strlen(str) == n && std::memcmp(data_, str, n) == 0;
    }

    template<size_t OtherLen>
    bool operator!=(const IECString<OtherLen>& other) const noexcept {
        return !(*this == other);
    }

    bool operator!=(const char* str) const noexcept {
        return !(*this == str);
    }

    template<size_t OtherLen>
    bool operator<(const IECString<OtherLen>& other) const noexcept {
        return compare(other) < 0;
    }

    template<size_t OtherLen>
    bool operator<=(const IECString<OtherLen>& other) const noexcept {
        return compare(other) <= 0;
    }

    template<size_t OtherLen>
    bool operator>(const IECString<OtherLen>& other) const noexcept {
        return compare(other) > 0;
    }

    template<size_t OtherLen>
    bool operator>=(const IECString<OtherLen>& other) const noexcept {
        return compare(other) >= 0;
    }

    /** strcmp order, bounded by both lengths. */
    template<size_t OtherLen>
    int compare(const IECString<OtherLen>& other) const noexcept {
        return compare_chars(other.c_str(), other.length());
    }

    int compare(const char* str) const noexcept {
        return compare_chars(str ? str : "", str ? std::strlen(str) : 0);
    }

    template<size_t OtherLen>
    size_t find(const IECString<OtherLen>& substr, size_t pos = 0) const noexcept {
        return find_chars(substr.c_str(), substr.length(), pos);
    }

    size_t find(const char* substr, size_t pos = 0) const noexcept {
        if (!substr) return npos;
        return find_chars(substr, std::strlen(substr), pos);
    }

    size_t find(char c, size_t pos = 0) const noexcept {
        const size_t n = length();
        for (size_t i = pos; i < n; ++i) {
            if (data_[i] == c) return i;
        }
        return npos;
    }

    IECString substr(size_t pos, size_t len = npos) const noexcept {
        const size_t n = length();
        if (pos >= n) return IECString();
        if (len == npos || pos + len > n) {
            len = n - pos;
        }
        return IECString(data_ + pos, len);
    }

    /** `len` characters from `pos` become `str`; what no longer fits is cut at the end. */
    void replace(size_t pos, size_t len, const char* str) noexcept {
        const size_t n = length();
        if (pos >= n) return;
        splice(n, pos, len > n - pos ? n - pos : len, str);
    }

    /** `str` after the first `pos` characters; what no longer fits is cut at the end. */
    void insert(size_t pos, const char* str) noexcept {
        const size_t n = length();
        splice(n, pos > n ? n : pos, 0, str);
    }

    void erase(size_t pos, size_t len = npos) noexcept {
        const size_t n = length();
        if (pos >= n) return;
        if (len == npos || pos + len > n) {
            len = n - pos;
        }
        std::memmove(data_ + pos, data_ + pos + len, n - pos - len);
        data_[n - len] = '\0';
    }

    static constexpr size_t npos = static_cast<size_t>(-1);

private:
    /** Put `str` in place of `len` characters at `pos` (pos + len <= n, the length) and cut the end past MaxLen. */
    void splice(size_t n, size_t pos, size_t len, const char* str) noexcept {
        size_t count = str ? std::strlen(str) : 0;
        if (count > MaxLen - pos) count = MaxLen - pos;
        size_t tail = n - pos - len;
        if (tail > MaxLen - pos - count) tail = MaxLen - pos - count;
        std::memmove(data_ + pos + count, data_ + pos + len, tail);
        if (count > 0) std::memcpy(data_ + pos, str, count);
        data_[pos + count + tail] = '\0';
    }

    /** Store `len` characters of `str` (at most MaxLen, stopping at a NUL). */
    void assign(const char* str, size_t len) noexcept {
        if (len > MaxLen) len = MaxLen;
        if (len > 0) std::memmove(data_, str, len);
        data_[len] = '\0';
    }

    IECString& append_chars(const char* str, size_t count) noexcept {
        const size_t n = length();
        if (n + count > MaxLen) count = MaxLen - n;
        std::memcpy(data_ + n, str, count);
        data_[n + count] = '\0';
        return *this;
    }

    int compare_chars(const char* other, size_t other_len) const noexcept {
        const size_t n = length();
        const int c = std::memcmp(data_, other, n < other_len ? n : other_len);
        if (c != 0) return c;
        return n < other_len ? -1 : (n > other_len ? 1 : 0);
    }

    size_t find_chars(const char* sub, size_t sub_len, size_t pos) const noexcept {
        const size_t n = length();
        if (pos >= n || sub_len == 0 || sub_len > n) return npos;
        for (size_t i = pos; i + sub_len <= n; ++i) {
            if (std::memcmp(data_ + i, sub, sub_len) == 0) return i;
        }
        return npos;
    }

    char data_[MaxLen + 1];
};

using STRING = IECString<254>;

/**
 * A STRING(MaxLen) variable: exactly its IECString, so it is laid out as the
 * NUL-terminated characters. Forcing is held in the force table
 * (iec_force.hpp). Kept apart from IECString because REF(), the reference
 * traits and the comparison overloads tell a variable from a value.
 */
template<size_t MaxLen>
class STRUCPP_MAY_ALIAS IECStringVar {
public:
    using value_type = IECString<MaxLen>;

    IECStringVar() noexcept : value_{} {}
    IECStringVar(const value_type& v) noexcept : value_{v} {}
    IECStringVar(const char* str) noexcept : value_{str} {}

    IECStringVar(const IECStringVar&) = default;
    IECStringVar(IECStringVar&&) = default;
    IECStringVar& operator=(const IECStringVar&) = default;
    IECStringVar& operator=(IECStringVar&&) = default;

    // Cross-size converting constructor (IEC 61131-3: STRING types are interoperable)
    template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int> = 0>
    IECStringVar(const IECStringVar<OtherLen>& other) noexcept
        : value_(other.get()) {}

    // Converting constructor from IECString of any size
    template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int> = 0>
    IECStringVar(const IECString<OtherLen>& other) noexcept
        : value_(other) {}

    // Converting constructor from IECVar<IECString<N>> (struct field access returns this type)
    template<size_t OtherLen>
    IECStringVar(const IECVar<IECString<OtherLen>>& other) noexcept
        : value_(static_cast<IECString<OtherLen>>(other)) {}

    // Cross-size assignment (IEC 61131-3: STRING types are interoperable, truncation on overflow)
    template<size_t OtherLen>
    IECStringVar& operator=(const IECStringVar<OtherLen>& other) noexcept {
        value_ = other.get();
        return *this;
    }

    // Assignment from IECVar<IECString<N>> (struct field access)
    template<size_t OtherLen>
    IECStringVar& operator=(const IECVar<IECString<OtherLen>>& other) noexcept {
        value_ = static_cast<IECString<OtherLen>>(other);
        return *this;
    }

    // Assignment from IECString of different size
    template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int> = 0>
    IECStringVar& operator=(const IECString<OtherLen>& other) noexcept {
        value_ = other;
        return *this;
    }

    const value_type& get() const noexcept {
        return value_;
    }

    /** The stored string itself, for a reference to the value (see iec_value_ref). */
    value_type* raw_ptr() noexcept { return &value_; }

    void set(const value_type& v) noexcept {
        value_ = v;
    }

    void set(const char* str) noexcept {
        value_ = str;
    }

    // Cross-size store (a STRING(10) written to a STRING global), truncating as operator= does
    template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int> = 0>
    void set(const IECStringVar<OtherLen>& other) noexcept {
        value_ = other.get();
    }

    template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int> = 0>
    void set(const IECString<OtherLen>& other) noexcept {
        value_ = other;
    }

    operator value_type() const noexcept {
        return value_;
    }

    IECStringVar& operator=(const value_type& v) noexcept {
        set(v);
        return *this;
    }

    IECStringVar& operator=(const char* str) noexcept {
        set(str);
        return *this;
    }

    // Read-through proxies into the inner IECString, so C/C++ POU bodies can
    // write `name.c_str()` / `name.length()`. Comparison is NOT proxied: the
    // free-function overloads at the bottom of this file handle every
    // cross-class compare, and member operators would make them ambiguous.
    size_t length() const noexcept {
        return value_.length();
    }
    const char* c_str() const noexcept {
        return value_.c_str();
    }
    char operator[](size_t index) const noexcept {
        return value_[index];
    }

    /** Ed. 3 `s[i]`: the i-th character, from 1 to the current length. */
    char& at(int64_t index) {
        if (index < 1 || static_cast<size_t>(index) > value_.length()) {
            iec_string_index_fault();
        }
        return value_.data()[index - 1];
    }
    char at(int64_t index) const {
        if (index < 1 || static_cast<size_t>(index) > value_.length()) {
            iec_string_index_fault();
        }
        return value_.data()[index - 1];
    }

private:
    value_type value_;
};


/**
 * A STRING variable as the shorter STRING variable Var, for a VAR_IN_OUT that
 * refers to it: its first characters. See iec_same_storage in iec_enum.hpp.
 */
template<typename Var, size_t N>
inline Var& iec_same_storage(IECString<N>& v) noexcept {
    static_assert(sizeof(Var) <= sizeof(v), "a VAR_IN_OUT STRING cannot refer to a shorter one");
    return reinterpret_cast<Var&>(v);
}
template<typename Var, size_t N>
inline Var& iec_same_storage(IECStringVar<N>& v) noexcept {
    return iec_same_storage<Var>(*v.raw_ptr());
}
template<typename Var, size_t N>
inline Var& iec_same_storage(IECVar<IECString<N>>& v) noexcept {
    return iec_same_storage<Var>(*v.raw_ptr());
}

/** The first characters of a STRING or WSTRING variable as the shorter Part, for a VAR_IN_OUT that cannot refer to it. */
template<typename Part, typename S>
inline Part iec_string_start(const S& text) noexcept {
    static_assert(sizeof(Part) <= sizeof(S), "the part is not longer than the string");
    Part part;
    std::memcpy(static_cast<void*>(&part), static_cast<const void*>(&text), sizeof(Part));
    return part;
}

/** `text` with its first characters replaced by `part`, a copy iec_string_start gave. */
template<typename S, typename Part>
inline S iec_with_start(S text, const Part& part) noexcept {
    static_assert(sizeof(Part) <= sizeof(S), "the part is not longer than the string");
    std::memcpy(static_cast<void*>(&text), static_cast<const void*>(&part), sizeof(Part));
    return text;
}

/** A pointer's IECString target as the IECStringVar a VAR_IN_OUT binds (see iec_var_at in iec_var.hpp). */
template<size_t MaxLen>
inline IECStringVar<MaxLen>& iec_var_at(IECString<MaxLen>& target) noexcept {
    static_assert(sizeof(IECStringVar<MaxLen>) == sizeof(IECString<MaxLen>) && alignof(IECStringVar<MaxLen>) == alignof(IECString<MaxLen>),
                  "IECStringVar must have the layout of IECString");
    static_assert(std::is_standard_layout<IECStringVar<MaxLen>>::value, "IECStringVar must be standard layout");
    return reinterpret_cast<IECStringVar<MaxLen>&>(target);
}
template<size_t MaxLen>
inline IECStringVar<MaxLen>& iec_var_at(IECStringVar<MaxLen>& target) noexcept {
    return target;
}
/** The same of a constant or a value (a PROPERTY read), to read a character of it. */
template<size_t MaxLen>
inline const IECStringVar<MaxLen>& iec_var_at(const IECString<MaxLen>& target) noexcept {
    return iec_var_at(const_cast<IECString<MaxLen>&>(target));
}
template<size_t MaxLen>
inline const IECStringVar<MaxLen>& iec_var_at(const IECStringVar<MaxLen>& target) noexcept {
    return target;
}

/** A character of a STRING held as its value, counted from 1 as of a variable. */
template<size_t MaxLen, typename I>
inline decltype(auto) iec_at(IECString<MaxLen>& text, iec_site site, I index) {
    return iec_at(iec_var_at(text), site, index);
}
template<size_t MaxLen, typename I>
inline decltype(auto) iec_at(const IECString<MaxLen>& text, iec_site site, I index) {
    return iec_at(iec_var_at(text), site, index);
}
template<size_t MaxLen, typename I>
inline decltype(auto) iec_at(IECString<MaxLen>&& text, iec_site site, I index) {
    return iec_at(iec_var_at(static_cast<const IECString<MaxLen>&>(text)), site, index);
}

/** The BYTEs of a string, counted from 0 up to its declared length, its end mark included. */
template<size_t MaxLen, bool Const>
class IECStringUnits {
    using string_type = std::conditional_t<Const, const IECString<MaxLen>, IECString<MaxLen>>;
    using unit_type = std::conditional_t<Const, const IECVar<BYTE_t>, IECVar<BYTE_t>>;
    string_type* text_;

public:
    explicit IECStringUnits(string_type& text) noexcept : text_(&text) {}
    unit_type& at(int64_t index) const {
        static_assert(sizeof(IECVar<BYTE_t>) == sizeof(char) && alignof(IECVar<BYTE_t>) == alignof(char),
                      "a BYTE must have the layout of a character");
        if (index < 0 || static_cast<uint64_t>(index) > MaxLen) {
            iec_string_index_fault();
        }
        return reinterpret_cast<unit_type&>(text_->data()[index]);
    }
};
template<size_t MaxLen>
inline IECStringUnits<MaxLen, false> iec_string_units(IECString<MaxLen>& text) noexcept {
    return IECStringUnits<MaxLen, false>(text);
}
template<size_t MaxLen>
inline IECStringUnits<MaxLen, true> iec_string_units(const IECString<MaxLen>& text) noexcept {
    return IECStringUnits<MaxLen, true>(text);
}
template<size_t MaxLen>
inline IECStringUnits<MaxLen, false> iec_string_units(IECStringVar<MaxLen>& text) noexcept {
    return IECStringUnits<MaxLen, false>(reinterpret_cast<IECString<MaxLen>&>(text));
}
template<size_t MaxLen>
inline IECStringUnits<MaxLen, true> iec_string_units(const IECStringVar<MaxLen>& text) noexcept {
    return IECStringUnits<MaxLen, true>(reinterpret_cast<const IECString<MaxLen>&>(text));
}
/** The same of a string value (a shared string read, a PROPERTY), which it keeps. */
template<size_t MaxLen>
class IECStringUnitsOf {
    IECString<MaxLen> text_;

public:
    explicit IECStringUnitsOf(const IECString<MaxLen>& text) noexcept : text_(text) {}
    IECVar<BYTE_t> at(int64_t index) const { return IECStringUnits<MaxLen, true>(text_).at(index); }
};
template<size_t MaxLen>
inline IECStringUnitsOf<MaxLen> iec_string_units(IECString<MaxLen>&& text) noexcept {
    return IECStringUnitsOf<MaxLen>(text);
}
template<size_t MaxLen>
inline IECStringUnitsOf<MaxLen> iec_string_units(const IECString<MaxLen>&& text) noexcept {
    return IECStringUnitsOf<MaxLen>(text);
}
template<size_t MaxLen>
inline IECStringUnitsOf<MaxLen> iec_string_units(IECStringVar<MaxLen>&& text) noexcept {
    return IECStringUnitsOf<MaxLen>(reinterpret_cast<const IECString<MaxLen>&>(text));
}
template<size_t MaxLen>
inline IECStringUnitsOf<MaxLen> iec_string_units(const IECStringVar<MaxLen>&& text) noexcept {
    return IECStringUnitsOf<MaxLen>(reinterpret_cast<const IECString<MaxLen>&>(text));
}

/** What is no string is indexed as it is. */
template<typename T>
inline T&& iec_string_units(T&& value) noexcept {
    return static_cast<T&&>(value);
}

using STRING_VAR = IECStringVar<254>;

template<size_t MaxLen>
template<size_t OtherLen, std::enable_if_t<OtherLen != MaxLen, int>>
inline IECString<MaxLen>::IECString(const IECStringVar<OtherLen>& other) noexcept
    : IECString(other.get()) {}

// Deferred definition: IECString::operator=(const IECStringVar<OtherLen>&)
// Template deduction doesn't consider user-defined conversions, so we need
// this explicit assignment to handle: rawStringField = stringVar
template<size_t MaxLen>
template<size_t OtherLen>
inline IECString<MaxLen>& IECString<MaxLen>::operator=(const IECStringVar<OtherLen>& other) noexcept {
    assign(other.c_str(), other.length());
    return *this;
}

// Comparison operators between IECString and IECStringVar
// (template deduction doesn't use implicit conversions)
template<size_t Len1, size_t Len2>
inline bool operator==(const IECString<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return a == b.get();
}

template<size_t Len1, size_t Len2>
inline bool operator==(const IECStringVar<Len1>& a, const IECString<Len2>& b) noexcept {
    return a.get() == b;
}

template<size_t Len1, size_t Len2>
inline bool operator==(const IECStringVar<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return a.get() == b.get();
}

template<size_t Len1, size_t Len2>
inline bool operator!=(const IECString<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return !(a == b);
}

template<size_t Len1, size_t Len2>
inline bool operator!=(const IECStringVar<Len1>& a, const IECString<Len2>& b) noexcept {
    return !(a == b);
}

template<size_t Len1, size_t Len2>
inline bool operator!=(const IECStringVar<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return !(a == b);
}

// Comparison operators for IECVar<IECString<N>> (struct field access returns this type)
// Template deduction won't chain through IECVar::operator T() + IECString comparison
template<size_t Len1, size_t Len2>
inline bool operator==(const IECVar<IECString<Len1>>& a, const IECStringVar<Len2>& b) noexcept {
    return static_cast<IECString<Len1>>(a) == b.get();
}
template<size_t Len1, size_t Len2>
inline bool operator==(const IECStringVar<Len1>& a, const IECVar<IECString<Len2>>& b) noexcept {
    return a.get() == static_cast<IECString<Len2>>(b);
}
template<size_t Len1, size_t Len2>
inline bool operator!=(const IECVar<IECString<Len1>>& a, const IECStringVar<Len2>& b) noexcept {
    return !(a == b);
}
template<size_t Len1, size_t Len2>
inline bool operator!=(const IECStringVar<Len1>& a, const IECVar<IECString<Len2>>& b) noexcept {
    return !(a == b);
}

// Comparison with const char*
template<size_t MaxLen>
inline bool operator==(const IECStringVar<MaxLen>& a, const char* b) noexcept {
    return a.get() == b;
}

template<size_t MaxLen>
inline bool operator==(const char* a, const IECStringVar<MaxLen>& b) noexcept {
    return b.get() == a;
}

template<size_t MaxLen>
inline bool operator!=(const IECStringVar<MaxLen>& a, const char* b) noexcept {
    return !(a == b);
}

template<size_t MaxLen>
inline bool operator!=(const char* a, const IECStringVar<MaxLen>& b) noexcept {
    return !(a == b);
}

// Ordering operators for IECStringVar
template<size_t Len1, size_t Len2>
inline bool operator<(const IECStringVar<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return a.get() < b.get();
}

template<size_t Len1, size_t Len2>
inline bool operator<(const IECString<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return a < b.get();
}

template<size_t Len1, size_t Len2>
inline bool operator<(const IECStringVar<Len1>& a, const IECString<Len2>& b) noexcept {
    return a.get() < b;
}

template<size_t Len1, size_t Len2>
inline bool operator>(const IECStringVar<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return b < a;
}

template<size_t Len1, size_t Len2>
inline bool operator>(const IECString<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return b < a;
}

template<size_t Len1, size_t Len2>
inline bool operator>(const IECStringVar<Len1>& a, const IECString<Len2>& b) noexcept {
    return b < a;
}

template<size_t Len1, size_t Len2>
inline bool operator<=(const IECStringVar<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return !(b < a);
}

template<size_t Len1, size_t Len2>
inline bool operator<=(const IECString<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return !(b < a);
}

template<size_t Len1, size_t Len2>
inline bool operator<=(const IECStringVar<Len1>& a, const IECString<Len2>& b) noexcept {
    return !(b < a);
}

template<size_t Len1, size_t Len2>
inline bool operator>=(const IECStringVar<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return !(a < b);
}

template<size_t Len1, size_t Len2>
inline bool operator>=(const IECString<Len1>& a, const IECStringVar<Len2>& b) noexcept {
    return !(a < b);
}

template<size_t Len1, size_t Len2>
inline bool operator>=(const IECStringVar<Len1>& a, const IECString<Len2>& b) noexcept {
    return !(a < b);
}

/** `p^ := v` or `r := v`: up to its terminator only, as the variable behind the address may be a shorter one. */
template<size_t N, typename V>
inline void iec_store_string(IECStringVar<N>& target, const V& v) noexcept {
    IECStringVar<N> value;
    value = v;
    target.raw_ptr()->store(value.get());
}
template<size_t N, typename V>
inline void iec_store_string(IECString<N>& target, const V& v) noexcept {
    IECString<N> value;
    value = v;
    target.store(value);
}

// Non-template alias for codegen: IEC_STRING = IECStringVar<254>
// For parameterized STRING(N), codegen emits IECStringVar<N> directly
using IEC_STRING = IECStringVar<254>;

namespace detail {
/** A length or position given to a string function: a negative one counts as 0. */
class char_count {
    size_t value_;

    template<typename T>
    static size_t clamped(T v) noexcept {
        constexpr size_t most = static_cast<size_t>(-1) / 2;
        if (!(v > T(0))) return 0;
        return static_cast<unsigned long long>(v) > most ? most : static_cast<size_t>(v);
    }

public:
    template<typename T, std::enable_if_t<std::is_arithmetic<T>::value, int> = 0>
    char_count(T v) noexcept : value_(clamped(v)) {}
    template<typename T>
    char_count(const IECVar<T>& v) noexcept : value_(char_count(v.get())) {}
    template<typename T, std::enable_if_t<!std::is_arithmetic<T>::value && std::is_convertible<T, long long>::value, int> = 0>
    char_count(const T& v) noexcept : value_(clamped(static_cast<long long>(v))) {}
    operator size_t() const noexcept { return value_; }
};

/** A length or position as the INT that LEN and FIND give: 32767 when it is larger. */
inline INT_t int_count(size_t n) noexcept { return static_cast<INT_t>(n < 32767u ? n : 32767u); }
}  // namespace detail

/** LEN(IN): an INT, as every length and position ST reads, so that it compares and divides signed. */
template<size_t MaxLen>
inline INT_t LEN(const IECString<MaxLen>& s) noexcept {
    return detail::int_count(s.length());
}

// IECStringVar overload: template deduction doesn't go through implicit conversions
template<size_t MaxLen>
inline INT_t LEN(const IECStringVar<MaxLen>& s) noexcept {
    return LEN(s.get());
}

template<size_t MaxLen>
inline IECString<MaxLen> LEFT(const IECString<MaxLen>& s, detail::char_count len) noexcept {
    return s.substr(0, len);
}

template<size_t MaxLen>
inline IECString<MaxLen> RIGHT(const IECString<MaxLen>& s, detail::char_count len) noexcept {
    if (len >= s.length()) return s;
    return s.substr(s.length() - len, len);
}

template<size_t MaxLen>
inline IECString<MaxLen> MID(const IECString<MaxLen>& s, detail::char_count len, detail::char_count pos) noexcept {
    if (pos == 0) return IECString<MaxLen>();
    return s.substr(pos - 1, len);
}

template<size_t MaxLen>
inline IECString<MaxLen> DELETE_STR(const IECString<MaxLen>& s, detail::char_count len, detail::char_count pos) noexcept {
    IECString<MaxLen> result(s);
    result.erase(pos == 0 ? 0 : pos - 1, len);
    return result;
}

// =============================================================================
// IECStringVar overloads — template deduction doesn't use implicit conversions,
// so we need explicit overloads that forward to the IECString versions via .get()
// =============================================================================

template<size_t MaxLen>
inline IECString<MaxLen> LEFT(const IECStringVar<MaxLen>& s, detail::char_count len) noexcept {
    return LEFT(s.get(), len);
}

template<size_t MaxLen>
inline IECString<MaxLen> RIGHT(const IECStringVar<MaxLen>& s, detail::char_count len) noexcept {
    return RIGHT(s.get(), len);
}

template<size_t MaxLen>
inline IECString<MaxLen> MID(const IECStringVar<MaxLen>& s, detail::char_count len, detail::char_count pos) noexcept {
    return MID(s.get(), len, pos);
}

template<size_t MaxLen>
inline IECString<MaxLen> DELETE_STR(const IECStringVar<MaxLen>& s, detail::char_count len, detail::char_count pos) noexcept {
    return DELETE_STR(s.get(), len, pos);
}

// =============================================================================
// IECVar<IECString<N>> overloads — struct field access returns this type.
// Template deduction won't chain through operator T().
// =============================================================================

template<size_t MaxLen>
inline INT_t LEN(const IECVar<IECString<MaxLen>>& s) noexcept {
    return LEN(static_cast<IECString<MaxLen>>(s));
}

template<size_t MaxLen>
inline IECString<MaxLen> LEFT(const IECVar<IECString<MaxLen>>& s, detail::char_count len) noexcept {
    return LEFT(static_cast<IECString<MaxLen>>(s), len);
}

template<size_t MaxLen>
inline IECString<MaxLen> RIGHT(const IECVar<IECString<MaxLen>>& s, detail::char_count len) noexcept {
    return RIGHT(static_cast<IECString<MaxLen>>(s), len);
}

template<size_t MaxLen>
inline IECString<MaxLen> MID(const IECVar<IECString<MaxLen>>& s, detail::char_count len, detail::char_count pos) noexcept {
    return MID(static_cast<IECString<MaxLen>>(s), len, pos);
}

template<size_t MaxLen>
inline IECString<MaxLen> DELETE_STR(const IECVar<IECString<MaxLen>>& s, detail::char_count len, detail::char_count pos) noexcept {
    return DELETE_STR(static_cast<IECString<MaxLen>>(s), len, pos);
}

// =============================================================================
// STRING functions taking a string literal (codegen emits a bare literal as a
// C string), and the functions of two or more STRING arguments, each a value,
// a variable or a literal of any length.
// =============================================================================

namespace detail {
template<typename T> struct is_string_arg : std::false_type {};
template<size_t N> struct is_string_arg<IECString<N>> : std::true_type {};
template<size_t N> struct is_string_arg<IECStringVar<N>> : std::true_type {};
template<size_t N> struct is_string_arg<IECVar<IECString<N>>> : std::true_type {};
template<size_t N> struct is_string_arg<char[N]> : std::true_type {};


/** A STRING argument as a value; a literal is a STRING of the default length. */
template<size_t N> inline const IECString<N>& svalue(const IECString<N>& s) noexcept { return s; }
template<size_t N> inline IECString<N> svalue(const IECStringVar<N>& s) noexcept { return s.get(); }
template<size_t N> inline IECString<N> svalue(const IECVar<IECString<N>>& s) noexcept {
    return static_cast<IECString<N>>(s);
}
template<size_t N> inline STRING svalue(const char (&s)[N]) noexcept { return STRING(s); }
inline STRING svalue(const char* const& s) noexcept { return STRING(s); }

template<> struct is_string_arg<const char*> : std::true_type {};

/** Characters a STRING argument can hold; a literal is a default STRING. */
template<typename T> struct string_capacity;
template<size_t N> struct string_capacity<IECString<N>> : std::integral_constant<size_t, N> {};
template<size_t N> struct string_capacity<IECStringVar<N>> : std::integral_constant<size_t, N> {};
template<size_t N> struct string_capacity<IECVar<IECString<N>>> : std::integral_constant<size_t, N> {};
template<size_t N> struct string_capacity<char[N]> : std::integral_constant<size_t, STRING::max_length> {};
template<> struct string_capacity<const char*> : std::integral_constant<size_t, STRING::max_length> {};

/** The largest capacity among STRING arguments. */
template<typename A, typename... Rest> struct max_string_capacity
    : std::integral_constant<size_t,
          (string_capacity<A>::value > max_string_capacity<Rest...>::value
               ? string_capacity<A>::value : max_string_capacity<Rest...>::value)> {};
template<typename A> struct max_string_capacity<A> : string_capacity<A> {};

/**
 * The result of a function of several STRINGs: a full-length STRING, or the
 * longest argument type when that is longer. It is cut only when assigned.
 */
template<typename... Args>
using joined_string = IECString<
    (max_string_capacity<Args...>::value > STRING::max_length
         ? max_string_capacity<Args...>::value : STRING::max_length)>;

template<typename A>
using if_string_arg = typename std::enable_if<is_string_arg<A>::value, int>::type;
template<typename A, typename B>
using if_string_pair = typename std::enable_if<
    is_string_arg<A>::value && is_string_arg<B>::value, int>::type;
}  // namespace detail

/** CONCAT(IN1, IN2): IN1 followed by IN2. */
template<typename A, typename B, detail::if_string_pair<A, B> = 0>
inline detail::joined_string<A, B> CONCAT(const A& s1, const B& s2) noexcept {
    detail::joined_string<A, B> result(detail::svalue(s1));
    result.append(detail::svalue(s2));
    return result;
}

/** CONCAT of 3+ STRING arguments (IEC 61131-3 extensible function). */
template<typename A, typename B, typename C, typename... Rest,
         detail::if_string_pair<A, B> = 0, detail::if_string_arg<C> = 0>
inline detail::joined_string<A, B, C, Rest...>
CONCAT(const A& s1, const B& s2, const C& s3, const Rest&... rest) noexcept {
    // Widen first, so no partial result is cut to its own arguments' length.
    const detail::joined_string<A, B, C, Rest...> first(detail::svalue(s1));
    return CONCAT(CONCAT(first, s2), s3, rest...);
}

/** INSERT(IN1, IN2, P): IN2 after the first P characters of IN1. */
template<typename A, typename B, detail::if_string_pair<A, B> = 0>
inline detail::joined_string<A, B> INSERT(const A& s1, const B& s2, detail::char_count pos) noexcept {
    detail::joined_string<A, B> result(detail::svalue(s1));
    result.insert(pos, detail::svalue(s2).c_str());
    return result;
}

/** REPLACE(IN1, IN2, L, P): L characters of IN1 from position P replaced by IN2. */
template<typename A, typename B, detail::if_string_pair<A, B> = 0>
inline detail::joined_string<A, B> REPLACE(const A& s1, const B& s2, detail::char_count len, detail::char_count pos) noexcept {
    detail::joined_string<A, B> result(detail::svalue(s1));
    result.replace(pos == 0 ? 0 : pos - 1, len, detail::svalue(s2).c_str());
    return result;
}

/** FIND(IN1, IN2): the position of IN2 in IN1, from 1; 0 when absent. */
template<typename A, typename B, detail::if_string_pair<A, B> = 0>
inline INT_t FIND(const A& s1, const B& s2) noexcept {
    const auto& haystack = detail::svalue(s1);
    const size_t pos = haystack.find(detail::svalue(s2));
    return pos == std::remove_reference<decltype(haystack)>::type::npos ? INT_t(0) : detail::int_count(pos + 1);
}

template<size_t N>
inline INT_t LEN(const char (&s)[N]) noexcept {
    return LEN(STRING(s));
}

template<size_t N>
inline STRING LEFT(const char (&s)[N], detail::char_count len) noexcept {
    return LEFT(STRING(s), len);
}

template<size_t N>
inline STRING RIGHT(const char (&s)[N], detail::char_count len) noexcept {
    return RIGHT(STRING(s), len);
}

template<size_t N>
inline STRING MID(const char (&s)[N], detail::char_count len, detail::char_count pos) noexcept {
    return MID(STRING(s), len, pos);
}

template<size_t N>
inline STRING DELETE_STR(const char (&s)[N], detail::char_count len, detail::char_count pos) noexcept {
    return DELETE_STR(STRING(s), len, pos);
}

template<size_t MaxLen1, size_t MaxLen2>
inline bool GT_STRING(const IECString<MaxLen1>& s1, const IECString<MaxLen2>& s2) noexcept {
    return s1 > s2;
}

template<size_t MaxLen1, size_t MaxLen2>
inline bool GE_STRING(const IECString<MaxLen1>& s1, const IECString<MaxLen2>& s2) noexcept {
    return s1 >= s2;
}

template<size_t MaxLen1, size_t MaxLen2>
inline bool EQ_STRING(const IECString<MaxLen1>& s1, const IECString<MaxLen2>& s2) noexcept {
    return s1 == s2;
}

template<size_t MaxLen1, size_t MaxLen2>
inline bool LE_STRING(const IECString<MaxLen1>& s1, const IECString<MaxLen2>& s2) noexcept {
    return s1 <= s2;
}

template<size_t MaxLen1, size_t MaxLen2>
inline bool LT_STRING(const IECString<MaxLen1>& s1, const IECString<MaxLen2>& s2) noexcept {
    return s1 < s2;
}

template<size_t MaxLen1, size_t MaxLen2>
inline bool NE_STRING(const IECString<MaxLen1>& s1, const IECString<MaxLen2>& s2) noexcept {
    return s1 != s2;
}

// =============================================================================
// TO_STRING Conversions
// =============================================================================

// Numeric → STRING (uses snprintf for real-time safety, no std::to_string)
//
// Split into two SFINAE'd overloads (signed vs unsigned) rather than a single
// function with `if constexpr`, because user C/C++ POU code in
// `c_blocks_code.cpp` compiles under whatever -std= the platform's Arduino
// core picked (gnu++14 on mbed cores).  `if constexpr` is C++17-only and
// would make this header unusable from those compilation units.  Tag
// dispatch via `enable_if_t` works back to C++11.
template<typename T,
    std::enable_if_t<std::is_integral<decltype(iec_unwrap(std::declval<T>()))>::value
                  && std::is_unsigned<decltype(iec_unwrap(std::declval<T>()))>::value, int> = 0>
inline IECString<254> TO_STRING(T v) noexcept {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%llu", static_cast<unsigned long long>(iec_unwrap(v)));
    return IECString<254>(buf);
}

template<typename T,
    std::enable_if_t<std::is_integral<decltype(iec_unwrap(std::declval<T>()))>::value
                  && !std::is_unsigned<decltype(iec_unwrap(std::declval<T>()))>::value, int> = 0>
inline IECString<254> TO_STRING(T v) noexcept {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%lld", static_cast<long long>(iec_unwrap(v)));
    return IECString<254>(buf);
}

namespace detail {
inline bool reads_back(const char* text, float v) noexcept { return std::strtof(text, nullptr) == v; }
inline bool reads_back(const char* text, double v) noexcept { return std::strtod(text, nullptr) == v; }

/** The text of `v` with the fewest digits, from `least` to `most`, that reads back as `v`. */
template<typename T>
inline IECString<254> real_text(T v, int least, int most) noexcept {
    char buf[64];
    for (int digits = least; digits <= most; ++digits) {
        std::snprintf(buf, sizeof(buf), "%.*g", digits, static_cast<double>(v));
        if (v != v || reads_back(buf, v)) break;
    }
    return IECString<254>(buf);
}
inline IECString<254> real_text(float v) noexcept { return real_text(v, 6, 9); }
inline IECString<254> real_text(double v) noexcept { return real_text(v, 15, 17); }
}  // namespace detail

template<typename T,
    std::enable_if_t<std::is_floating_point<decltype(iec_unwrap(std::declval<T>()))>::value, int> = 0>
inline IECString<254> TO_STRING(T v) noexcept {
    return detail::real_text(iec_unwrap(v));
}

// BOOL → STRING; a plain bool (the literal TRUE) too, ahead of the integral template
inline IECString<254> TO_STRING(IECVar<bool> v) noexcept {
    return IECString<254>(iec_unwrap(v) ? "TRUE" : "FALSE");
}
inline IECString<254> TO_STRING(bool v) noexcept {
    return IECString<254>(v ? "TRUE" : "FALSE");
}

// IECString → STRING, as long as the argument when that is longer than a STRING
template<size_t N>
inline IECString<(N > 254 ? N : 254)> TO_STRING(const IECString<N>& v) noexcept {
    return IECString<(N > 254 ? N : 254)>(v);
}

template<size_t N>
inline IECString<(N > 254 ? N : 254)> TO_STRING(const IECStringVar<N>& v) noexcept {
    return TO_STRING(v.get());
}

// =============================================================================
// OSCAT-Compatible String Functions
// =============================================================================

// CODE - Return ASCII code of first character
template<size_t N>
inline int32_t CODE(const IECString<N>& s) noexcept {
    return s.length() > 0 ? static_cast<int32_t>(static_cast<unsigned char>(s[0])) : 0;
}

template<size_t N>
inline int32_t CODE(const IECStringVar<N>& s) noexcept {
    return CODE(s.get());
}

// CHR - Return string from ASCII code
inline IECString<254> CHR(int32_t code) noexcept {
    char buf[2] = { static_cast<char>(code), '\0' };
    return IECString<254>(buf);
}

// TRIM - Remove leading and trailing whitespace
template<size_t N>
inline IECString<N> TRIM(const IECString<N>& s) noexcept {
    const char* start = s.c_str();
    const char* end = start + s.length();
    while (start < end && (*start == ' ' || *start == '\t' || *start == '\r' || *start == '\n')) ++start;
    while (end > start && (*(end-1) == ' ' || *(end-1) == '\t' || *(end-1) == '\r' || *(end-1) == '\n')) --end;
    return IECString<N>(start, static_cast<size_t>(end - start));
}

template<size_t N>
inline IECString<N> TRIM(const IECStringVar<N>& s) noexcept {
    return TRIM(s.get());
}

// LOWERCASE / TOUPPER - Case conversion (OSCAT uses these names)
template<size_t N>
inline IECString<N> LOWERCASE(const IECString<N>& s) noexcept {
    IECString<N> result(s);
    for (size_t i = 0; i < result.length(); ++i) {
        char c = result[i];
        if (c >= 'A' && c <= 'Z') result[i] = c + ('a' - 'A');
    }
    return result;
}

template<size_t N>
inline IECString<N> LOWERCASE(const IECStringVar<N>& s) noexcept {
    return LOWERCASE(s.get());
}

template<size_t N>
inline IECString<N> UPPERCASE(const IECString<N>& s) noexcept {
    IECString<N> result(s);
    for (size_t i = 0; i < result.length(); ++i) {
        char c = result[i];
        if (c >= 'a' && c <= 'z') result[i] = c - ('a' - 'A');
    }
    return result;
}

template<size_t N>
inline IECString<N> UPPERCASE(const IECStringVar<N>& s) noexcept {
    return UPPERCASE(s.get());
}

// =============================================================================
// String-to-Numeric Conversions
// IEC 61131-3: STRING_TO_INT, STRING_TO_REAL, etc.
// Placed here because they need both IECString and IEC_INT/IEC_REAL types.
// =============================================================================

/** Readers of the text of a literal: each takes the longest part in front that is one, and 0 when none is. */
namespace iec_strparse {

/** Past the blanks and a sign in front; whether it is a minus. */
inline bool skip_sign(const char*& s) noexcept {
    while (*s == ' ' || (*s >= '\t' && *s <= '\r')) ++s;
    if (*s != '-' && *s != '+') return false;
    return *s++ == '-';
}

/** The value of a digit of `base`, or `base` when `c` is none. */
inline unsigned digit_value(char c, unsigned base) noexcept {
    const unsigned v = c >= '0' && c <= '9' ? static_cast<unsigned>(c - '0')
                     : c >= 'A' && c <= 'F' ? static_cast<unsigned>(c - 'A') + 10u
                     : c >= 'a' && c <= 'f' ? static_cast<unsigned>(c - 'a') + 10u : base;
    return v < base ? v : base;
}
inline bool is_digit(char c) noexcept { return c >= '0' && c <= '9'; }

/** To the next character, over a single `_` before another digit. */
inline void next_digit(const char*& s, unsigned base = 10) noexcept {
    ++s;
    if (*s == '_' && digit_value(s[1], base) < base) ++s;
}

struct integer_text {
    uint64_t value;  // the magnitude, UINT64_MAX when it is larger
    bool negative;
    bool based;      // written with 2#, 8# or 16#
};

inline integer_text read_integer(const char* s) noexcept {
    integer_text r = {0, skip_sign(s), false};
    unsigned base = 10;
    const unsigned written = s[0] == '2' && s[1] == '#' ? 2u : s[0] == '8' && s[1] == '#' ? 8u
                           : s[0] == '1' && s[1] == '6' && s[2] == '#' ? 16u : 0u;
    const char* digits = s + (written == 16u ? 3 : 2);
    if (written != 0u && digit_value(*digits, written) < written) {
        base = written;
        s = digits;
        r.based = true;
    }
    constexpr uint64_t most = static_cast<uint64_t>(-1);
    bool over = false;
    for (unsigned d; (d = digit_value(*s, base)) < base; next_digit(s, base)) {
        if (r.value > (most - d) / base) over = true;
        else r.value = r.value * base + d;
    }
    if (over) r.value = most;
    return r;
}

/** As a bit string or an unsigned integer: a negative number wraps modulo 2^64. */
inline uint64_t read_unsigned(const char* s) noexcept {
    const integer_text t = read_integer(s);
    return t.negative && t.value != static_cast<uint64_t>(-1) ? 0u - t.value : t.value;
}

/** As a signed integer, held at the limits of 64 bits; `16#` and the like give the bits. */
inline int64_t read_signed(const char* s) noexcept {
    const integer_text t = read_integer(s);
    if (t.based) return static_cast<int64_t>(t.negative ? 0u - t.value : t.value);
    const uint64_t most = (static_cast<uint64_t>(-1) >> 1) + (t.negative ? 1u : 0u);
    const uint64_t held = t.value > most ? most : t.value;
    return static_cast<int64_t>(t.negative ? 0u - held : held);
}

/** A decimal number with an optional fraction and exponent; strtod alone also takes hexadecimal, inf and nan. */
template<size_t N>
inline double read_real(const IECString<N>& text) noexcept {
    char plain[N + 1];
    size_t n = 0;
    const char* s = text.c_str();
    const auto digits = [&]() noexcept {
        const size_t before = n;
        for (; is_digit(*s); next_digit(s)) plain[n++] = *s;
        return n != before;
    };
    if (skip_sign(s)) plain[n++] = '-';
    bool number = digits();
    if (*s == '.') {
        plain[n++] = *s++;
        number = digits() || number;
    }
    if (!number) return 0.0;
    if ((*s == 'E' || *s == 'e') && is_digit(s[s[1] == '+' || s[1] == '-' ? 2 : 1])) {
        plain[n++] = *s++;
        if (!is_digit(*s)) plain[n++] = *s++;
        digits();
    }
    plain[n] = '\0';
    return std::strtod(plain, nullptr);
}

/** Whether the whole text is `TRUE`, in any case, or `1`. */
inline bool read_bool(const char* s) noexcept {
    if (s[0] == '1' && s[1] == '\0') return true;
    const char* word = "TRUE";
    for (; *word != '\0'; ++s, ++word) {
        if (*s != *word && *s != static_cast<char>(*word - 'A' + 'a')) return false;
    }
    return *s == '\0';
}

}  // namespace iec_strparse

template<size_t N>
inline IEC_INT TO_INT(const IECString<N>& s) noexcept {
    return IEC_INT(static_cast<INT_t>(iec_strparse::read_signed(s.c_str())));
}
template<size_t N>
inline IEC_INT TO_INT(const IECStringVar<N>& s) noexcept {
    return TO_INT(s.get());
}
template<size_t N>
inline IEC_REAL TO_REAL(const IECString<N>& s) noexcept {
    return IEC_REAL(static_cast<REAL_t>(iec_strparse::read_real(s)));
}
template<size_t N>
inline IEC_REAL TO_REAL(const IECStringVar<N>& s) noexcept {
    return TO_REAL(s.get());
}
template<size_t N>
inline IEC_LREAL TO_LREAL(const IECString<N>& s) noexcept {
    return IEC_LREAL(static_cast<LREAL_t>(iec_strparse::read_real(s)));
}
template<size_t N>
inline IEC_LREAL TO_LREAL(const IECStringVar<N>& s) noexcept {
    return TO_LREAL(s.get());
}
template<size_t N>
inline IEC_DINT TO_DINT(const IECString<N>& s) noexcept {
    return IEC_DINT(static_cast<DINT_t>(iec_strparse::read_signed(s.c_str())));
}
template<size_t N>
inline IEC_DINT TO_DINT(const IECStringVar<N>& s) noexcept {
    return TO_DINT(s.get());
}

template<size_t N>
inline IEC_SINT TO_SINT(const IECString<N>& s) noexcept {
    return IEC_SINT(static_cast<SINT_t>(iec_strparse::read_signed(s.c_str())));
}
template<size_t N>
inline IEC_SINT TO_SINT(const IECStringVar<N>& s) noexcept {
    return TO_SINT(s.get());
}

template<size_t N>
inline IEC_LINT TO_LINT(const IECString<N>& s) noexcept {
    return IEC_LINT(static_cast<LINT_t>(iec_strparse::read_signed(s.c_str())));
}
template<size_t N>
inline IEC_LINT TO_LINT(const IECStringVar<N>& s) noexcept {
    return TO_LINT(s.get());
}

template<size_t N>
inline IEC_USINT TO_USINT(const IECString<N>& s) noexcept {
    return IEC_USINT(static_cast<USINT_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_USINT TO_USINT(const IECStringVar<N>& s) noexcept {
    return TO_USINT(s.get());
}

template<size_t N>
inline IEC_UINT TO_UINT(const IECString<N>& s) noexcept {
    return IEC_UINT(static_cast<UINT_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_UINT TO_UINT(const IECStringVar<N>& s) noexcept {
    return TO_UINT(s.get());
}

template<size_t N>
inline IEC_UDINT TO_UDINT(const IECString<N>& s) noexcept {
    return IEC_UDINT(static_cast<UDINT_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_UDINT TO_UDINT(const IECStringVar<N>& s) noexcept {
    return TO_UDINT(s.get());
}

template<size_t N>
inline IEC_ULINT TO_ULINT(const IECString<N>& s) noexcept {
    return IEC_ULINT(static_cast<ULINT_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_ULINT TO_ULINT(const IECStringVar<N>& s) noexcept {
    return TO_ULINT(s.get());
}

template<size_t N>
inline IEC_BYTE TO_BYTE(const IECString<N>& s) noexcept {
    return IEC_BYTE(static_cast<BYTE_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_BYTE TO_BYTE(const IECStringVar<N>& s) noexcept {
    return TO_BYTE(s.get());
}

template<size_t N>
inline IEC_WORD TO_WORD(const IECString<N>& s) noexcept {
    return IEC_WORD(static_cast<WORD_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_WORD TO_WORD(const IECStringVar<N>& s) noexcept {
    return TO_WORD(s.get());
}

template<size_t N>
inline IEC_DWORD TO_DWORD(const IECString<N>& s) noexcept {
    return IEC_DWORD(static_cast<DWORD_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_DWORD TO_DWORD(const IECStringVar<N>& s) noexcept {
    return TO_DWORD(s.get());
}

template<size_t N>
inline IEC_LWORD TO_LWORD(const IECString<N>& s) noexcept {
    return IEC_LWORD(static_cast<LWORD_t>(iec_strparse::read_unsigned(s.c_str())));
}
template<size_t N>
inline IEC_LWORD TO_LWORD(const IECStringVar<N>& s) noexcept {
    return TO_LWORD(s.get());
}

template<size_t N>
inline IEC_BOOL TO_BOOL(const IECString<N>& s) noexcept {
    return IEC_BOOL(iec_strparse::read_bool(s.c_str()));
}
template<size_t N>
inline IEC_BOOL TO_BOOL(const IECStringVar<N>& s) noexcept {
    return TO_BOOL(s.get());
}

} // namespace strucpp
