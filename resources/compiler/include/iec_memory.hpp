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

namespace detail {
/** The bytes one object takes in an allocation: at least 1, as an ARRAY without elements has size 0. */
template<typename T>
struct iec_heap_size {
    static constexpr std::size_t value = sizeof(T) == 0 ? 1 : sizeof(T);
};
}  // namespace detail

/**
 * Allocate and construct a single object of type T.
 * Returns nullptr on allocation failure.
 */
template<typename T>
T* iec_new() {
    void* mem = std::malloc(detail::iec_heap_size<T>::value);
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
    if (count == 0 || count > static_cast<std::uint64_t>(PTRDIFF_MAX) / detail::iec_heap_size<T>::value) return nullptr;
    void* mem = std::malloc(detail::iec_heap_size<T>::value * static_cast<std::size_t>(count));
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
    T* object = ptr;
    if (object) {
        ptr = nullptr;  // before the free: it may lie in the object
        object->~T();
        std::free(object);
    }
}

/**
 * Deallocate via IEC_Ptr. Extracts raw pointer, frees, and resets to nullptr.
 */
template<typename T>
void iec_delete(IEC_Ptr<T>& ptr) {
    T* raw = ptr.get();
    if (raw) {
        ptr = nullptr;
        raw->~T();
        std::free(raw);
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
        ptr = nullptr;
        object->~T();
        std::free(object);
    }
}

template<typename T>
void iec_delete_exit(IEC_Ptr<T>& ptr) {
    T* object = ptr.get();
    if (object) {
        iec_exit(*object);
        ptr = nullptr;
        object->~T();
        std::free(object);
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
