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
 * again and counts from zero. The outputs a test set on a mocked instance get
 * the values they had before, unless the instance is gone by then.
 */
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <utility>
#include <vector>

namespace strucpp {

/** The number of the test running now; the test runner counts it up. */
inline uint64_t& mock_test_number() noexcept {
    static uint64_t number = 1;
    return number;
}

/** The outputs the test running now has set, each with what puts its former value back. */
class MockOutputs {
    struct Entry {
        const void* owner;
        const void* output;
        std::function<void()> restore;
    };
    std::vector<Entry> entries_;
public:
    /** Never destroyed: instances with static storage end after it would. */
    static MockOutputs& instance() {
        static MockOutputs& outputs = *new MockOutputs();
        return outputs;
    }

    /** Keep the value of `output`, a member of the instance `owner` is in, unless this test did before. */
    template<typename T>
    void keep(const void* owner, T& output) {
        const void* const at = static_cast<const void*>(&output);
        for (const Entry& e : entries_) {
            if (e.output == at && e.owner == owner) return;
        }
        T* const target = &output;
        const T former(output);
        entries_.push_back({owner, at, [target, former]() { *target = former; }});
    }

    /** The instance ends: nothing is left to put back. */
    void forget(const void* owner) noexcept {
        for (std::size_t i = entries_.size(); i-- > 0;) {
            if (entries_[i].owner == owner) {
                entries_.erase(entries_.begin() + static_cast<std::ptrdiff_t>(i));
            }
        }
    }

    /** Put every value back, the last one kept first. */
    void restore() {
        std::vector<Entry> entries;
        entries.swap(entries_);
        while (!entries.empty()) {
            entries.back().restore();
            entries.pop_back();
        }
    }
};

/** Whether an instance is mocked in the test running now. */
class MockFlag {
    uint64_t test_ = 0;
public:
    MockFlag() = default;
    MockFlag(const MockFlag&) = default;
    MockFlag& operator=(const MockFlag&) = default;
    ~MockFlag() { MockOutputs::instance().forget(this); }
    MockFlag& operator=(bool mocked) noexcept {
        test_ = mocked ? mock_test_number() : 0;
        return *this;
    }
    operator bool() const noexcept { return test_ == mock_test_number(); }
};

/** Before a test sets `output` of the mocked instance `flag` belongs to. */
template<typename T>
inline void mock_keep_output(const MockFlag& flag, T& output) {
    MockOutputs::instance().keep(&flag, output);
}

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
