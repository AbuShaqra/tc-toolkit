// SPDX-License-Identifier: GPL-3.0-only WITH STruCpp-runtime-exception
// Copyright (c) 2025 Autonomy®
// This file is part of the STruC++ Runtime Library and is covered by the
// STruC++ Runtime Library Exception. See COPYING.RUNTIME for details.
/**
 * STruC++ Test Runtime
 *
 * Header-only C++ test runtime for the STruC++ testing framework.
 * Provides TestContext (assertion methods), TestRunner (orchestration),
 * and value-to-string formatting for failure messages.
 *
 * Supports two output modes:
 * - Text (default): human-readable [PASS]/[FAIL] output for CLI
 * - JSON output (--json flag): machine-readable, for IDE integration
 */
#pragma once

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <cstdint>
#include <exception>
#include <vector>
#include <functional>
#include <memory>
#include <string>
#include <sstream>
#include <type_traits>

// The scan-cycle time slot lives in iec_std_lib.hpp. Included rather than
// forward-declared: it is no longer a plain object a declaration can restate.
#include "iec_std_lib.hpp"
#include "iec_fault.hpp"
#include "iec_mock.hpp"

namespace strucpp {

/** Frees a test's variable; std::default_delete refuses a type of size 0 (an ARRAY without elements). */
struct iec_test_free {
    template<typename T>
    void operator()(T* object) const { delete object; }
};
template<typename T>
using iec_test_owner = std::unique_ptr<T, iec_test_free>;

// ============================================================================
// Value formatting
// ============================================================================

/**
 * Convert a value to a display string for assertion failure messages.
 * Uses overloads to handle different IEC types correctly.
 */
template<typename T, typename = void>
struct is_streamable : std::false_type {};
template<typename T>
struct is_streamable<T, std::void_t<decltype(std::declval<std::ostringstream&>() << std::declval<const T&>())>>
    : std::true_type {};

// A POINTER TO or an INTERFACE: `get()` is the address it holds
template<typename T, typename = void>
struct has_address : std::false_type {};
template<typename T>
struct has_address<T, std::enable_if_t<std::is_pointer<decltype(std::declval<const T&>().get())>::value>>
    : std::true_type {};

inline std::string to_display_string(std::nullptr_t) { return "NULL"; }

template<typename T, typename std::enable_if<!std::is_enum<T>::value, int>::type = 0>
inline std::string to_display_string(const T& value) {
    std::ostringstream oss;
    if constexpr (is_streamable<T>::value) {
        oss << value;
    } else if constexpr (has_address<T>::value) {
        const auto address = reinterpret_cast<std::uintptr_t>(value.get());
        if (address == 0) return "NULL";
        oss << "16#" << std::uppercase << std::hex << address;
    } else {
        oss << "a value";
    }
    return oss.str();
}

// Enum class specialization: display underlying integer value
template<typename T, typename std::enable_if<std::is_enum<T>::value, int>::type = 0>
inline std::string to_display_string(const T& value) {
    return std::to_string(static_cast<typename std::underlying_type<T>::type>(value));
}

// TIME, DATE, TOD and DT (32-bit) as their canonical literal
inline std::string to_display_string(const TIME_t& value) {
    return iec_duration_text(iec_long_value(value), "T#").c_str();
}
inline std::string to_display_string(const DATE_t& value) {
    return iec_date_text(iec_long_value(value), "D#").c_str();
}
inline std::string to_display_string(const TOD_t& value) {
    return iec_tod_text(iec_long_value(value), "TOD#").c_str();
}
inline std::string to_display_string(const DT_t& value) {
    return iec_dt_text(iec_long_value(value), "DT#").c_str();
}
template<int K>
inline std::string to_display_string(const IECVar<IecTemporal32<K>>& value) {
    return to_display_string(value.get());
}

// Bool specialization: show TRUE/FALSE instead of 1/0
inline std::string to_display_string(const bool& value) {
    return value ? "TRUE" : "FALSE";
}
inline std::string to_display_string(const IECVar<bool>& value) {
    return to_display_string(static_cast<bool>(value.get()));
}

inline std::string float_text(double value, int digits) {
    char text[40];
    snprintf(text, sizeof(text), "%.*g", digits, value);
    return text;
}

// REAL and LREAL: the shortest text, of 6 digits or more, that reads back as the value
inline std::string to_display_string(const float& value) {
    int digits = 6;
    while (digits < 9 && std::strtof(float_text(value, digits).c_str(), nullptr) != value) ++digits;
    return float_text(value, digits);
}
inline std::string to_display_string(const double& value) {
    int digits = 6;
    while (digits < 17 && std::strtod(float_text(value, digits).c_str(), nullptr) != value) ++digits;
    return float_text(value, digits);
}
inline std::string to_display_string(const IECVar<float>& value) {
    return to_display_string(static_cast<float>(value.get()));
}
inline std::string to_display_string(const IECVar<double>& value) {
    return to_display_string(static_cast<double>(value.get()));
}

/** A REAL with the digits of an LREAL, beside an LREAL of the same shorter text. */
inline std::string exact_display_string(const float& value) {
    return to_display_string(static_cast<double>(value));
}
inline std::string exact_display_string(const IECVar<float>& value) {
    return exact_display_string(static_cast<float>(value.get()));
}
template<typename T>
inline std::string exact_display_string(const T& value) { return to_display_string(value); }

/** An LTIME, LDATE, LTOD or LDT, which C++ holds as a plain 64-bit integer. */
enum class LongTemporal { LTIME, LDATE, LTOD, LDT };
template<LongTemporal K>
struct ShownTemporal { int64_t value; };
template<LongTemporal K, typename T>
inline ShownTemporal<K> shown_temporal(const T& value) { return {static_cast<int64_t>(value)}; }
template<LongTemporal K>
inline std::string to_display_string(const ShownTemporal<K>& shown) {
    if constexpr (K == LongTemporal::LTIME) return iec_duration_text(shown.value, "LTIME#").c_str();
    else if constexpr (K == LongTemporal::LDATE) return iec_date_text(shown.value, "LDATE#").c_str();
    else if constexpr (K == LongTemporal::LTOD) return iec_tod_text(shown.value, "LTOD#").c_str();
    else return iec_dt_text(shown.value, "LDT#").c_str();
}

/** A value of an enumeration and what names it (NULL for a value without a name). */
struct ShownEnum { int64_t value; const char* (*name)(int64_t); };
template<typename T>
inline int64_t enum_number(const T& value) {
    if constexpr (std::is_enum<T>::value || std::is_arithmetic<T>::value) return static_cast<int64_t>(value);
    else return enum_number(value.get());
}
inline std::string to_display_string(const ShownEnum& shown) {
    const char* name = shown.name(shown.value);
    return name ? std::string(name) : std::to_string(shown.value);
}

/** STRING text (Windows-1252 bytes) as UTF-8, for the console and JSON. */
inline std::string cp1252_display(const char* value) {
    const size_t n = std::strlen(value);
    std::string out(n * 3, '\0');
    out.resize(cp1252::to_utf8(value, n, reinterpret_cast<uint8_t*>(&out[0]), out.size()));
    return out;
}

// const char* specialization (a STRING literal: Windows-1252 bytes)
inline std::string to_display_string(const char* value) {
    return value ? std::string("'") + cp1252_display(value) + "'" : "(null)";
}

// Overload for IECString (has .c_str() directly)
template<size_t N>
inline std::string to_display_string(const strucpp::IECString<N>& value) {
    return std::string("'") + cp1252_display(value.c_str()) + "'";
}

// Overload for IECStringVar (has .get().c_str())
template<size_t N>
inline std::string to_display_string(const strucpp::IECStringVar<N>& value) {
    return std::string("'") + cp1252_display(value.get().c_str()) + "'";
}

/** WSTRING text (UTF-16) as UTF-8, for the console and JSON; a lone surrogate shows as U+FFFD. */
inline std::string utf16_display(const char16_t* value, size_t n) {
    std::string out;
    for (size_t i = 0; i < n; ++i) {
        uint32_t cp = value[i];
        if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < n &&
            value[i + 1] >= 0xDC00 && value[i + 1] <= 0xDFFF) {
            cp = 0x10000 + ((cp - 0xD800) << 10) + (value[i + 1] - 0xDC00);
            ++i;
        } else if (cp >= 0xD800 && cp <= 0xDFFF) {
            cp = 0xFFFD;
        }
        if (cp < 0x80) {
            out += static_cast<char>(cp);
        } else if (cp < 0x800) {
            out += static_cast<char>(0xC0 | (cp >> 6));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        } else if (cp < 0x10000) {
            out += static_cast<char>(0xE0 | (cp >> 12));
            out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        } else {
            out += static_cast<char>(0xF0 | (cp >> 18));
            out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
            out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        }
    }
    return out;
}

// const char16_t* (a WSTRING literal)
inline std::string to_display_string(const char16_t* value) {
    if (!value) return "(null)";
    size_t n = 0;
    while (value[n] != 0) ++n;
    return std::string("\"") + utf16_display(value, n) + "\"";
}

template<size_t N>
inline std::string to_display_string(const strucpp::IECWString<N>& value) {
    return std::string("\"") + utf16_display(value.c_str(), value.length()) + "\"";
}

template<size_t N>
inline std::string to_display_string(const strucpp::IECWStringVar<N>& value) {
    return std::string("\"") + utf16_display(value.c_str(), value.length()) + "\"";
}

// CHAR and WCHAR as their character literal
inline std::string to_display_string(const char& value) {
    return std::string("'") + cp1252_display(std::string(1, value).c_str()) + "'";
}
inline std::string to_display_string(const char16_t& value) {
    return std::string("\"") + utf16_display(&value, 1) + "\"";
}
inline std::string to_display_string(const IECVar<char>& value) {
    return to_display_string(value.get());
}
inline std::string to_display_string(const IECVar<char16_t>& value) {
    return to_display_string(value.get());
}

// SINT, USINT and BYTE as numbers, not as the character of that code
inline std::string to_display_string(const int8_t& value) {
    return std::to_string(static_cast<int>(value));
}
inline std::string to_display_string(const uint8_t& value) {
    return std::to_string(static_cast<unsigned>(value));
}
inline std::string to_display_string(const IECVar<int8_t>& value) {
    return to_display_string(value.get());
}
inline std::string to_display_string(const IECVar<uint8_t>& value) {
    return to_display_string(value.get());
}

/** Longest text of a value in a failure message, in bytes of UTF-8. */
constexpr size_t MAX_SHOWN_VALUE = 1000;

/** A value's text for a failure message: the start of a very long one, and its length. */
inline std::string shown_value(std::string text) {
    if (text.size() <= MAX_SHOWN_VALUE) return text;
    size_t end = MAX_SHOWN_VALUE;
    while (end > 0 && (static_cast<unsigned char>(text[end]) & 0xC0) == 0x80) --end;
    const std::string total = std::to_string(text.size());
    text.resize(end);
    return text + "... (" + total + " bytes)";
}

// ============================================================================
// ADVANCE_TIME
// ============================================================================

/** Advances the test clock, which only goes forward, and stays in the range of an LTIME. */
template<typename T>
inline void advance_time(const T& duration, iec_site site) {
    const auto value = iec_unwrap(duration);
    constexpr int64_t most = INT64_MAX;
    bool negative = false;
    bool large = false;
    if constexpr (std::is_floating_point<std::decay_t<decltype(value)>>::value) {
        negative = !(value >= 0);
        large = value >= 9223372036854775808.0;
    } else if constexpr (std::is_unsigned<std::decay_t<decltype(value)>>::value) {
        large = static_cast<uint64_t>(value) > static_cast<uint64_t>(most);
    }
    int64_t ns = 0;
    if (!negative && !large) {
        ns = iec_duration_ns(value);
        negative = ns < 0;
        large = !negative && ns > most - __CURRENT_TIME_NS;
    }
    if (negative || large) {
        iec_site_fault(IecFault::Subrange,
                       negative ? "ADVANCE_TIME takes no negative duration"
                                : "ADVANCE_TIME goes past the end of the clock's range",
                       site);
    }
    __CURRENT_TIME_NS += ns;
}

// ============================================================================
// ASSERT_NEAR
// ============================================================================

/** Whether |actual - expected| <= tolerance; exact for integers and bit strings. */
template<typename T, typename U, typename V>
inline bool values_near(T actual, U expected, V tolerance) {
    if constexpr (std::is_integral<T>::value && std::is_integral<U>::value) {
        const auto negative = [](auto v) {
            if constexpr (std::is_signed<decltype(v)>::value) return v < 0;
            else return false;
        };
        const auto bits = [](auto v) { return static_cast<uint64_t>(v); };
        const bool apart = negative(actual) != negative(expected);
        const bool less = apart
            ? negative(actual)
            : bits(actual) < bits(expected);
        const uint64_t distance = less ? bits(expected) - bits(actual)
                                       : bits(actual) - bits(expected);
        // Across zero the distance can need a 65th bit: no integer tolerance reaches it
        const bool carried = apart && distance < bits(less ? expected : actual);
        if constexpr (std::is_integral<V>::value) {
            return !carried && !negative(tolerance) && distance <= bits(tolerance);
        } else {
            return static_cast<double>(distance) + (carried ? 18446744073709551616.0 : 0.0)
                <= static_cast<double>(tolerance);
        }
    } else {
        return std::abs(static_cast<double>(actual) - static_cast<double>(expected))
            <= static_cast<double>(tolerance);
    }
}

// ============================================================================
// JSON helpers (no external library — simple char-by-char escaping)
// ============================================================================

/**
 * Escape a string for safe inclusion in a JSON string value.
 */
inline std::string json_escape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (static_cast<unsigned char>(c) < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned char>(c));
                    out += buf;
                } else {
                    out += c;
                }
                break;
        }
    }
    return out;
}

// ============================================================================
// FailureRecord — stores assertion failure details for JSON output
// ============================================================================

struct FailureRecord {
    std::string assert_type;   // "ASSERT_EQ", "ASSERT_TRUE", etc.
    std::string detail;        // Human-readable description
    std::string file;          // Source file
    int line = 0;              // Line number
    std::string message;       // Optional user message
    std::string expected;      // For ASSERT_EQ/NEQ: expected value
    std::string actual;        // For ASSERT_EQ/NEQ: actual value
};

// ============================================================================
// TestContext
// ============================================================================

/**
 * Per-test context that tracks assertion results and provides assert methods.
 * All assert methods support an optional custom message (nullptr if not provided).
 *
 * In JSON mode, failures are collected into failure_records instead of printed.
 */
struct TestContext {
    const char* test_file = "";
    int failures = 0;
    bool json_mode = false;
    std::vector<FailureRecord> failure_records;

    /**
     * Print optional custom message if provided (text mode only).
     */
    void print_message(const char* msg) {
        if (msg && msg[0] != '\0') {
            printf("         Message: %s\n", cp1252_display(msg).c_str());
        }
    }

    /**
     * Record a failure. In text mode, prints to stdout. In JSON mode, appends to failure_records.
     */
    void record_failure(const char* assert_type, const std::string& detail,
                        int line, const char* msg,
                        const std::string& expected = "", const std::string& actual = "") {
        if (json_mode) {
            FailureRecord rec;
            rec.assert_type = assert_type;
            rec.detail = detail;
            rec.file = test_file;
            rec.line = line;
            if (msg && msg[0] != '\0') rec.message = cp1252_display(msg);
            rec.expected = expected;
            rec.actual = actual;
            failure_records.push_back(std::move(rec));
        } else {
            printf("         %s failed: %s\n", assert_type, detail.c_str());
            printf("         at %s:%d\n", test_file, line);
            print_message(msg);
        }
        failures++;
    }

    /**
     * Record a run-time fault beside the one the test is reported for (a
     * TEARDOWN that faults after the body faulted).
     */
    void record_fault(const std::string& what) {
        if (json_mode) {
            FailureRecord rec;
            rec.assert_type = "EXCEPTION";
            rec.detail = what;
            rec.file = test_file;
            failure_records.push_back(std::move(rec));
        } else {
            printf("         Fault: %s\n", what.c_str());
        }
        failures++;
    }

    /**
     * ASSERT_EQ, ASSERT_GT, ASSERT_LT, ASSERT_GE and ASSERT_LE: `holds` is the
     * comparison as the operator in a POU computes it.
     */
    template<typename T, typename U>
    bool assert_compared(bool holds, T actual, U other,
                         const char* kind, const char* relation,
                         const char* actual_expr, int line, const char* msg = "") {
        if (holds) return true;
        std::string actual_str = to_display_string(actual);
        std::string other_str = to_display_string(other);
        if (actual_str == other_str) {
            actual_str = exact_display_string(actual);
            other_str = exact_display_string(other);
        }
        actual_str = shown_value(actual_str);
        other_str = shown_value(other_str);
        std::string detail = std::string(actual_expr) + relation + other_str + ", got " + actual_str;
        record_failure(kind, detail, line, msg, other_str, actual_str);
        return false;
    }

    /**
     * ASSERT_NEQ: `differs` is `<>` as a POU computes it
     */
    template<typename T>
    bool assert_differs(bool differs, T actual,
                        const char* actual_expr, int line, const char* msg = "") {
        if (differs) return true;
        std::string actual_str = shown_value(to_display_string(actual));
        std::string detail = std::string(actual_expr) + " should not equal " + actual_str;
        record_failure("ASSERT_NEQ", detail, line, msg, actual_str, actual_str);
        return false;
    }

    /**
     * MOCK_VERIFY_CALL_COUNT: check how often a mocked instance was called
     */
    template<typename T>
    bool assert_call_count(int64_t actual, T expected, const char* instance, int line) {
        const std::string expr = std::string(instance) + " call count";
        return assert_compared(values_near(actual, iec_unwrap(expected), 0), actual, expected,
                               "ASSERT_EQ", " expected ", expr.c_str(), line);
    }

    /**
     * ASSERT_TRUE: check condition is true
     */
    bool assert_true(bool condition, const char* expr, int line,
                     const char* msg = "") {
        if (condition) return true;
        std::string detail = std::string(expr) + " expected TRUE, got FALSE";
        record_failure("ASSERT_TRUE", detail, line, msg);
        return false;
    }

    /**
     * ASSERT_FALSE: check condition is false
     */
    bool assert_false(bool condition, const char* expr, int line,
                      const char* msg = "") {
        if (!condition) return true;
        std::string detail = std::string(expr) + " expected FALSE, got TRUE";
        record_failure("ASSERT_FALSE", detail, line, msg);
        return false;
    }

    /**
     * ASSERT_NEAR: check |actual - expected| <= tolerance
     */
    template<typename T, typename U = T, typename V = T>
    bool assert_near(T actual, U expected, V tolerance,
                     const char* actual_expr, const char* expected_expr,
                     const char* tolerance_expr,
                     int line, const char* msg = "") {
        if (values_near(iec_unwrap(actual), iec_unwrap(expected), iec_unwrap(tolerance))) return true;
        std::string actual_str = to_display_string(actual);
        std::string expected_str = to_display_string(expected);
        if (actual_str == expected_str) {
            actual_str = exact_display_string(actual);
            expected_str = exact_display_string(expected);
        }
        std::string tolerance_str = to_display_string(tolerance);
        std::string detail = std::string(actual_expr) + " expected " + expected_str +
                             " +/- " + tolerance_str + ", got " + actual_str;
        record_failure("ASSERT_NEAR", detail, line, msg, expected_str, actual_str);
        return false;
    }
};

// ============================================================================
// TestRunner
// ============================================================================

/**
 * Run TEARDOWN after a fault in SETUP or the body: a fault of its own is
 * recorded, and the caller rethrows the first one, which the test reports.
 */
template<typename F>
void teardown_after_fault(TestContext& ctx, F&& teardown) {
    try {
        teardown();
    } catch (const std::exception& e) {
        ctx.record_fault(e.what());
    } catch (...) {
        ctx.record_fault("unknown exception");
    }
}

using TestFunc = std::function<bool(TestContext&)>;

struct TestCaseEntry {
    const char* name;
    TestFunc func;
    int line = 0;
};

/**
 * Per-test result used by JSON output mode.
 */
struct TestCaseResult {
    const char* name;
    int line = 0;
    bool passed;
    std::string exception_msg;           // Non-empty if test threw an exception
    std::vector<FailureRecord> failures; // Assertion failures (from TestContext)
};

/**
 * Test runner that orchestrates test execution and reports results.
 * Supports text output (default) and JSON output (--json).
 */
class TestRunner {
    const char* test_file_;
    std::vector<TestCaseEntry> tests_;
    int passed_ = 0;
    int failed_ = 0;
    bool json_mode_ = false;
    bool progress_ = false;

    /** What every test starts from: the clock at zero, no instance mocked, no output a test set. */
    static void start_test() {
        __CURRENT_TIME_NS = 0;
        MockOutputs::instance().restore();
        ++mock_test_number();
    }

public:
    explicit TestRunner(const char* test_file) : test_file_(test_file) {}

    void set_json_mode(bool enabled) { json_mode_ = enabled; }

    /** Print a line `0x1E <number of the test in the file>` before each test (text output). */
    void set_progress(bool enabled) { progress_ = enabled; }

    void add(const char* name, TestFunc func, int line = 0) {
        tests_.push_back({name, std::move(func), line});
    }

    int run() {
        if (json_mode_) {
            return run_json();
        }
        return run_text();
    }

private:
    int run_text() {
        printf("STruC++ Test Runner v1.0\n\n");
        printf("%s\n", test_file_);

        int number = 0;
        for (auto& tc : tests_) {
            TestContext ctx;
            ctx.test_file = test_file_;
            start_test();
            if (progress_) printf("\x1e%d\n", ++number);
            fflush(stdout);  // What ends the process in this test loses no result
            try {
                bool result = tc.func(ctx);
                if (result && ctx.failures == 0) {
                    printf("  [PASS] %s\n", tc.name);
                    passed_++;
                } else {
                    printf("  [FAIL] %s\n", tc.name);
                    failed_++;
                }
            } catch (const std::exception& e) {
                printf("  [FAIL] %s (exception: %s)\n", tc.name, e.what());
                failed_++;
            } catch (...) {
                printf("  [FAIL] %s (unknown exception)\n", tc.name);
                failed_++;
            }
        }

        printf("\n-----------------------------------------\n");
        int total = passed_ + failed_;
        printf("%d %s, %d passed, %d failed\n",
               total, total == 1 ? "test" : "tests", passed_, failed_);
        fflush(stdout);

        return failed_ > 0 ? 1 : 0;
    }

    int run_json() {
        printf("{\"version\":1,\"file\":\"%s\",\"results\":[",
               json_escape(test_file_).c_str());

        bool first = true;
        for (auto& tc : tests_) {
            fflush(stdout);  // What ends the process in this test loses no result
            TestContext ctx;
            ctx.test_file = test_file_;
            ctx.json_mode = true;
            start_test();

            TestCaseResult result;
            result.name = tc.name;
            result.line = tc.line;
            result.passed = false;

            try {
                bool ok = tc.func(ctx);
                result.passed = ok && ctx.failures == 0;
                result.failures = std::move(ctx.failure_records);
            } catch (const std::exception& e) {
                result.exception_msg = e.what();
                result.failures = std::move(ctx.failure_records);
            } catch (...) {
                result.exception_msg = "unknown exception";
                result.failures = std::move(ctx.failure_records);
            }

            if (result.passed) passed_++;
            else failed_++;
            if (!first) printf(",");
            first = false;
            print_json_result(result);
        }

        printf("],\"summary\":{\"total\":%d,\"passed\":%d,\"failed\":%d}}\n",
               passed_ + failed_, passed_, failed_);
        fflush(stdout);

        return failed_ > 0 ? 1 : 0;
    }

    void print_json_result(const TestCaseResult& r) {
        const char* status = r.passed ? "passed"
            : (r.exception_msg.empty() ? "failed" : "faulted");
        printf("{\"name\":\"%s\",\"line\":%d,\"status\":\"%s\"",
               json_escape(r.name).c_str(), r.line, status);

        if (!r.passed) {
            printf(",\"failures\":[");
            if (!r.exception_msg.empty()) {
                printf("{\"assertType\":\"EXCEPTION\","
                       "\"detail\":\"%s\","
                       "\"file\":\"%s\",\"line\":0}",
                       json_escape(r.exception_msg).c_str(),
                       json_escape(test_file_).c_str());
            }
            for (size_t j = 0; j < r.failures.size(); j++) {
                if (j > 0 || !r.exception_msg.empty()) printf(",");
                const auto& f = r.failures[j];
                printf("{\"assertType\":\"%s\","
                       "\"detail\":\"%s\","
                       "\"file\":\"%s\",\"line\":%d",
                       json_escape(f.assert_type).c_str(),
                       json_escape(f.detail).c_str(),
                       json_escape(f.file).c_str(),
                       f.line);
                if (!f.message.empty()) {
                    printf(",\"message\":\"%s\"",
                           json_escape(f.message).c_str());
                }
                if (!f.expected.empty() || !f.actual.empty()) {
                    printf(",\"expected\":\"%s\",\"actual\":\"%s\"",
                           json_escape(f.expected).c_str(),
                           json_escape(f.actual).c_str());
                }
                printf("}");
            }
            printf("]");
        }
        printf("}");
    }
};

} // namespace strucpp
