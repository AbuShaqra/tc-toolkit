/**
 * @file test_test_run_output.js
 * @description R21: the Test Results panel shows only what a run records through
 * `TestRun.appendOutput`, which needs CRLF line endings. Pins the text src/core/testRunOutput.js
 * builds: CRLF conversion, one line per result, and the closing summary.
 */

'use strict';

const { runOutputText, resultLine, summaryLine } = require('../src/core/testRunOutput');

let errors = 0;
function assert(cond, msg) {
    if (cond) console.log(`[PASS] ${msg}`);
    else { console.error(`[FAIL] ${msg}`); errors++; }
}

assert(runOutputText('a\nb\r\nc') === 'a\r\nb\r\nc\r\n', 'LF and CRLF become CRLF, with a final CRLF');
assert(!/[^\r]\n/.test(runOutputText('x\ny\nz')), 'no bare LF reaches the run');

const item = { label: 'maps the middle of a range' };
assert(resultLine('passed', item, 12) === 'PASSED  maps the middle of a range (12 ms)', 'a pass shows its duration');
assert(
    resultLine('failed', item, { message: 'expected 1\ngot 2' }, 3) === 'FAILED  maps the middle of a range (3 ms) — expected 1',
    'a failure shows its duration and the first line of its message'
);
assert(
    resultLine('errored', item, [{ message: { value: 'g++ failed' } }]) === 'ERRORED maps the middle of a range — g++ failed',
    'an error reads a MarkdownString message from an array'
);
assert(resultLine('skipped', item) === 'SKIPPED maps the middle of a range', 'a skip has no detail');
assert(resultLine('passed', undefined, undefined) === 'PASSED  ?', 'a missing item or duration does not throw');

assert(summaryLine({ passed: 17, failed: 1, errored: 0, skipped: 0 }) === '17 passed, 1 failed, 0 skipped',
    'the summary omits errored when none');
assert(summaryLine({ passed: 0, failed: 0, errored: 2, skipped: 0 }) === '0 passed, 0 failed, 2 errored, 0 skipped',
    'the summary lists errored when any');

// Since fork d8cbb67c the compiler's report lists its warnings with the errors, also of a run that passes
const { reportMessages } = require('../src/core/testRunner');
const said = reportMessages({ diagnostics: [
    { file: 'A.st', line: 3, severity: 'error', message: 'Undeclared x' },
    { file: 'A.st', line: 1, severity: 'warning', message: "Pragma ignored: {attribute 'x'}" },
    { file: 'B.st', line: 9, severity: 'warning', message: 'BOOL stored in an integer' },
    { message: 'no severity' }, null
] });
assert(said.errors.length === 2 && said.errorLines.join('|') === 'A.st:3: Undeclared x|:0: no severity', 'an error, also one without a severity, is a reason why tests did not run');
assert(said.warnings.length === 1 && said.warningLines.join('|') === 'B.st:9: warning: BOOL stored in an integer', 'a warning says that it is one, and an ignored pragma is not shown');
assert(reportMessages({ diagnostics: [{ severity: 'warning', message: 'Pragma ignored: {x}' }, { severity: 'warning', message: 'w' }] }, { ignoredPragmas: true }).warnings.map((d) => d.message).join('|') === 'w|Pragma ignored: {x}', 'unless they are asked for, and then after the others');
const many = reportMessages({ diagnostics: Array.from({ length: 25 }, (_, i) => ({ file: 'A.st', line: i, severity: 'warning', message: 'w' })) });
assert(many.warningLines.length === 21 && /5 more/.test(many.warningLines[20]) && many.errorLines.length === 0, 'only the first 20 warnings are shown');
assert([undefined, null, {}, { diagnostics: 'x' }].every((r) => reportMessages(r).errors.length === 0), 'a report without diagnostics has none');

if (errors > 0) {
    console.error(`\n${errors} test-run output assertion(s) failed.`);
    process.exit(1);
}
console.log('\nAll test-run output assertions passed.');
