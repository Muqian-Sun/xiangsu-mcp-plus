import { tmpdir } from './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseNodeTestSummary, validateNodeTestOutcome } from '../scripts/check-native-tests.mjs';

const historicalWindowsSpec = [
  '鈩?tests 703',
  '鈩?suites 0',
  '鈩?pass 687',
  '鈩?fail 0',
  '鈩?cancelled 0',
  '鈩?skipped 16',
  '鈩?todo 0',
  '鈩?duration_ms 105401.9433',
].join('\r\n');

function tapWith(changes = {}) {
  const values = { tests: 1, suites: 0, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0, duration_ms: 9.25, ...changes };
  return Buffer.from(['TAP version 13', ...Object.entries(values).map(([key, value]) => `# ${key} ${value}`)].join('\n'));
}

test('native report parser reads real Node TAP output and the recorded Windows spec summary', () => {
  const dir = tmpdir('xs-tap-parser-');
  const file = path.join(dir, 'one.test.mjs');
  fs.writeFileSync(file, "import test from 'node:test'; test('one', () => {});\n");
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8', env: childEnv });
  assert.equal(child.status, 0, child.stderr);
  assert.ok(child.stdout.includes('# tests 1'), JSON.stringify({ stdout: child.stdout, stderr: child.stderr }));
  const actual = parseNodeTestSummary(Buffer.from(child.stdout), { reporter: 'tap' });
  assert.deepEqual({ tests: actual.tests, pass: actual.pass, fail: actual.fail, skipped: actual.skipped }, { tests: 1, pass: 1, fail: 0, skipped: 0 });
  assert.equal(validateNodeTestOutcome(actual, child), true);

  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(historicalWindowsSpec, 'utf16le')]);
  const windows = parseNodeTestSummary(bytes, { reporter: 'spec' });
  assert.deepEqual({ tests: windows.tests, pass: windows.pass, fail: windows.fail, skipped: windows.skipped }, { tests: 703, pass: 687, fail: 0, skipped: 16 });
});

test('native report parser fails closed on missing, duplicated, corrupt and inconsistent counts', () => {
  const valid = tapWith().toString('utf8');
  const missing = valid.split('\n').filter((line) => !line.startsWith('# pass ')).join('\n');
  assert.ok(!missing.includes('# pass '), 'the pass field was removed');
  assert.throws(() => parseNodeTestSummary(Buffer.from(missing)), /TEST_COUNTS_MISSING/);

  const duplicated = valid.replace('# fail 0', '# fail 0\n# fail 0');
  assert.equal(duplicated.split('# fail 0').length - 1, 2, 'the fail field was duplicated');
  assert.throws(() => parseNodeTestSummary(Buffer.from(duplicated)), /TEST_COUNT_DUPLICATED|TEST_COUNTS_MISSING/);

  const corrupt = valid.replace('# pass 1', '# pass one');
  assert.ok(corrupt.includes('# pass one'), 'the numeric pass field was corrupted');
  assert.throws(() => parseNodeTestSummary(Buffer.from(corrupt)), /TEST_COUNT_INVALID/);

  const inconsistent = tapWith({ tests: 2 });
  assert.ok(inconsistent.toString('utf8').includes('# tests 2'), 'the total was changed');
  assert.throws(() => parseNodeTestSummary(inconsistent), /TEST_COUNTS_INCONSISTENT/);
});

test('a process error or failed test prevents a passing native report', () => {
  const one = parseNodeTestSummary(tapWith());
  assert.throws(() => validateNodeTestOutcome(one, { status: 1 }), /TEST_PROCESS_FAILED/);
  assert.throws(() => validateNodeTestOutcome(one, { status: null, error: Error('spawn failed') }), /TEST_PROCESS_ERROR/);
  const failed = parseNodeTestSummary(tapWith({ pass: 0, fail: 1 }));
  assert.throws(() => validateNodeTestOutcome(failed, { status: 0 }), /TESTS_FAILED/);
  const empty = parseNodeTestSummary(tapWith({ tests: 0, pass: 0 }));
  assert.throws(() => validateNodeTestOutcome(empty, { status: 0 }), /NO_TESTS_EXECUTED/);
});
