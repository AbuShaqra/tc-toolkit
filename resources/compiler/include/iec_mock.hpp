// SPDX-License-Identifier: GPL-3.0-only WITH STruCpp-runtime-exception
// Copyright (c) 2026 Autonomy®
// This file is part of the STruC++ Runtime Library and is covered by the
// STruC++ Runtime Library Exception. See COPYING.RUNTIME for details.
/**
 * STruC++ Mock State
 *
 * The state MOCK gives an instance of a function block in a test build. It
 * belongs to the test that set it: once the next test starts, an instance that
 * outlives the test (a global, a member of a shared PROGRAM) runs its body
 * again and counts from zero.
 */
#pragma once

#include <cstdint>

namespace strucpp {

/** The number of the test running now; the test runner counts it up. */
inline uint64_t& mock_test_number() noexcept {
    static uint64_t number = 1;
    return number;
}

/** Whether an instance is mocked in the test running now. */
class MockFlag {
    uint64_t test_ = 0;
public:
    MockFlag& operator=(bool mocked) noexcept {
        test_ = mocked ? mock_test_number() : 0;
        return *this;
    }
    operator bool() const noexcept { return test_ == mock_test_number(); }
};

/** The calls of a mocked instance in the test running now. */
class MockCount {
    uint64_t test_ = 0;
    int64_t calls_ = 0;
public:
    void operator++(int) noexcept {
        if (test_ != mock_test_number()) calls_ = 0;
        test_ = mock_test_number();
        ++calls_;
    }
    operator int64_t() const noexcept {
        return test_ == mock_test_number() ? calls_ : 0;
    }
};

}  // namespace strucpp
