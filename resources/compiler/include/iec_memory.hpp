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

/** What precedes each allocation, padded so that the object keeps the alignment of malloc. */
union iec_heap_header {
    struct {
        std::size_t size;
        void (*exit)(void*);  // runs the FB_exit work of the type it was allocated as
    } info;
    std::max_align_t align;
};

inline void* iec_heap_alloc(std::size_t size) {
    if (size > static_cast<std::size_t>(PTRDIFF_MAX) - sizeof(iec_heap_header)) return nullptr;
    void* mem = std::malloc(sizeof(iec_heap_header) + size);
    if (!mem) return nullptr;
    iec_heap_header* header = static_cast<iec_heap_header*>(mem);
    header->info.size = size;
    header->info.exit = nullptr;
    return header + 1;
}

inline void iec_heap_free(void* object) {
    std::free(static_cast<iec_heap_header*>(object) - 1);
}

/** The bytes `object`, which iec_heap_alloc returned, was allocated with. */
inline std::size_t iec_heap_bytes(const void* object) {
    return (static_cast<const iec_heap_header*>(object) - 1)->info.size;
}

template<typename T>
void iec_exit_as(void* object);

/** Runs the FB_exit work of `object` as the type iec_new made it, whatever the pointer to it names. */
inline void iec_heap_exit(void* object) {
    void (*const exit)(void*) = (static_cast<iec_heap_header*>(object) - 1)->info.exit;
    if (exit) exit(object);
}

/** Destroys and frees an object of iec_new. */
template<typename T>
void iec_destroy(void* object) {
    static_cast<T*>(object)->~T();
    iec_heap_free(object);
}

/** A running call of an instance that the caller still uses after the body. */
struct iec_held_call {
    const void* instance;
    iec_held_call* outer;
    void* object;            // freed meanwhile, destroyed when the call ends
    void (*destroy)(void*);
};

#ifdef STRUCPP_THREADED
inline iec_held_call*& iec_held_calls() noexcept {
    static thread_local iec_held_call* innermost = nullptr;
    return innermost;
}
#else
inline iec_held_call*& iec_held_calls() noexcept {
    static iec_held_call* innermost = nullptr;
    return innermost;
}
#endif

/** Whether a running call already keeps the freed `object`. */
inline bool iec_is_released(const void* object) noexcept {
    for (iec_held_call* c = iec_held_calls(); c; c = c->outer) {
        if (c->object == object) return true;
    }
    return false;
}

/** Destroys `object` now, or at the end of the outermost call of an instance that lies in it. */
template<typename T>
void iec_release(T* object) {
    const std::uintptr_t begin = reinterpret_cast<std::uintptr_t>(object);
    iec_held_call* keeper = nullptr;
    for (iec_held_call* c = iec_held_calls(); c; c = c->outer) {
        const std::uintptr_t at = reinterpret_cast<std::uintptr_t>(c->instance);
        if (at >= begin && at - begin < iec_heap_bytes(object)) keeper = c;
    }
    if (keeper) {
        keeper->object = object;
        keeper->destroy = &iec_destroy<T>;
    } else {
        iec_destroy<T>(object);
    }
}
}  // namespace detail

/**
 * Held by the caller of an instance behind a pointer or a reference while it
 * runs the body and reads the outputs: a __DELETE of the instance, or of the
 * object it lies in, destroys it when the call ends.
 */
class iec_call_guard {
public:
    template<typename T>
    explicit iec_call_guard(const T& instance) noexcept
        : call_{static_cast<const void*>(&instance), detail::iec_held_calls(), nullptr, nullptr} {
        detail::iec_held_calls() = &call_;
    }
    ~iec_call_guard() {
        detail::iec_held_calls() = call_.outer;
        if (call_.object) call_.destroy(call_.object);
    }
    iec_call_guard(const iec_call_guard&) = delete;
    iec_call_guard& operator=(const iec_call_guard&) = delete;

private:
    detail::iec_held_call call_;
};

/**
 * Allocate and construct a single object of type T.
 * Returns nullptr on allocation failure.
 */
template<typename T>
T* iec_new() {
    void* mem = detail::iec_heap_alloc(detail::iec_heap_size<T>::value);
    if (!mem) return nullptr;
    T* object = new (mem) T();  // Placement new for construction
    (static_cast<detail::iec_heap_header*>(mem) - 1)->info.exit = &detail::iec_exit_as<T>;
    return object;
}

/**
 * Allocate and construct an array of count elements of type T.
 * Returns nullptr on allocation failure, for no elements and for more than an
 * address range holds; a negative count arrives as such a number.
 */
template<typename T>
T* iec_new_array(std::uint64_t count) {
    if (count == 0 || count > static_cast<std::uint64_t>(PTRDIFF_MAX) / detail::iec_heap_size<T>::value) return nullptr;
    void* mem = detail::iec_heap_alloc(detail::iec_heap_size<T>::value * static_cast<std::size_t>(count));
    if (!mem) return nullptr;
    T* arr = static_cast<T*>(mem);
    for (std::uint64_t i = 0; i < count; ++i) {
        new (&arr[i]) T();  // Construct each element
    }
    (static_cast<detail::iec_heap_header*>(mem) - 1)->info.exit = &detail::iec_exit_as<T>;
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
        if (!detail::iec_is_released(object)) detail::iec_release(object);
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
        if (!detail::iec_is_released(raw)) detail::iec_release(raw);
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

template<typename T>
void detail::iec_exit_as(void* object) {
    iec_exit(*static_cast<T*>(object));
}

/** As iec_delete, after the FB_exit work of the object (feature fb_exit). */
template<typename T>
void iec_delete_exit(T*& ptr) {
    T* object = ptr;
    if (object) {
        const bool released = detail::iec_is_released(object);
        if (!released) detail::iec_heap_exit(object);
        ptr = nullptr;
        if (!released) detail::iec_release(object);
    }
}

template<typename T>
void iec_delete_exit(IEC_Ptr<T>& ptr) {
    T* object = ptr.get();
    if (object) {
        const bool released = detail::iec_is_released(object);
        if (!released) detail::iec_heap_exit(object);
        ptr = nullptr;
        if (!released) detail::iec_release(object);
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
        detail::iec_heap_free(ptr);
        ptr = nullptr;
    }
}

}  // namespace strucpp
