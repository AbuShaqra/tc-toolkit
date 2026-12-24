// SPDX-License-Identifier: GPL-3.0-only WITH STruCpp-runtime-exception
// Copyright (c) 2025 Autonomy®
// This file is part of the STruC++ Runtime Library and is covered by the
// STruC++ Runtime Library Exception. See COPYING.RUNTIME for details.
/**
 * STruC++ Runtime - IEC Dynamic Memory Allocation
 *
 * Implements CODESYS-compatible __NEW/__DELETE operators for dynamic memory.
 * Uses malloc/free with placement new for allocation to match IEC semantics:
 * - Returns nullptr (0) on failure (no exceptions)
 * - __DELETE sets pointer to nullptr after freeing
 * - Array allocation constructs each element
 */

#pragma once

#include <cstdint>
#include <cstdlib>
#include <cstddef>
#include <new>
#include "iec_ptr.hpp"

namespace strucpp {

/**
 * Allocate and construct a single object of type T.
 * Returns nullptr on allocation failure.
 */
template<typename T>
T* iec_new() {
    void* mem = std::malloc(sizeof(T));
    if (!mem) return nullptr;
    return new (mem) T();  // Placement new for construction
}

/**
 * Allocate and construct an array of count elements of type T.
 * Returns nullptr on allocation failure, for no elements and for more than an
 * address range holds; a negative count arrives as such a number.
 */
template<typename T>
T* iec_new_array(std::uint64_t count) {
    if (count == 0 || count > static_cast<std::uint64_t>(PTRDIFF_MAX) / sizeof(T)) return nullptr;
    void* mem = std::malloc(sizeof(T) * static_cast<std::size_t>(count));
    if (!mem) return nullptr;
    T* arr = static_cast<T*>(mem);
    for (std::uint64_t i = 0; i < count; ++i) {
        new (&arr[i]) T();  // Construct each element
    }
    return arr;
}

/** As iec_new, then runs `init` (the start-up FB_init calls) on the object. */
template<typename T, typename Init>
T* iec_new(Init init) {
    T* object = iec_new<T>();
    if (object) init(*object);
    return object;
}

/** As iec_new_array, then runs `init` on each element. */
template<typename T, typename Init>
T* iec_new_array(std::uint64_t count, Init init) {
    T* arr = iec_new_array<T>(count);
    for (std::uint64_t i = 0; arr && i < count; ++i) init(arr[i]);
    return arr;
}

/**
 * Deallocate a single object. Sets pointer to nullptr after freeing.
 * Safe to call with nullptr (no-op).
 */
template<typename T>
void iec_delete(T*& ptr) {
    if (ptr) {
        ptr->~T();  // Call destructor
        std::free(ptr);
        ptr = nullptr;
    }
}

/**
 * Deallocate via IEC_Ptr. Extracts raw pointer, frees, and resets to nullptr.
 */
template<typename T>
void iec_delete(IEC_Ptr<T>& ptr) {
    T* raw = ptr.get();
    if (raw) {
        raw->~T();
        std::free(raw);
        ptr = nullptr;
    }
}

namespace detail {

template<typename T>
auto exit_object(T& x, int) -> decltype(x.__fb_exit_all(), void());
/** An ARRAY of the runtime: it has a rank and iterates over its elements. */
template<typename T>
auto exit_object(T& x, long) -> decltype(T::rank, *x.begin(), x.end(), void());
template<typename T>
void exit_object(T&, ...) {}

template<typename T>
auto exit_object(T& x, int) -> decltype(x.__fb_exit_all(), void()) {
    x.__fb_exit_all();
}

template<typename T>
auto exit_object(T& x, long) -> decltype(T::rank, *x.begin(), x.end(), void()) {
    for (auto& element : x) exit_object(element, 0);
}

}  // namespace detail

/** Runs the FB_exit work of `x`: of each element of an ARRAY; a type without any does nothing. */
template<typename T>
void iec_exit(T& x) {
    detail::exit_object(x, 0);
}

/** As iec_delete, after the FB_exit work of the object (feature fb_exit). */
template<typename T>
void iec_delete_exit(T*& ptr) {
    T* object = ptr;
    if (object) {
        iec_exit(*object);
        object->~T();
        std::free(object);
        ptr = nullptr;
    }
}

template<typename T>
void iec_delete_exit(IEC_Ptr<T>& ptr) {
    T* object = ptr.get();
    if (object) {
        iec_exit(*object);
        object->~T();
        std::free(object);
        ptr = nullptr;
    }
}

/**
 * Deallocate an array of objects. Sets pointer to nullptr after freeing.
 * Note: For simplicity, this uses the same iec_delete since we don't
 * track array sizes. The destructor for individual elements is trivial
 * for IEC elementary types.
 */
template<typename T>
void iec_delete_array(T*& ptr, std::size_t count) {
    if (ptr) {
        for (std::size_t i = 0; i < count; ++i) {
            ptr[i].~T();
        }
        std::free(ptr);
        ptr = nullptr;
    }
}

}  // namespace strucpp
