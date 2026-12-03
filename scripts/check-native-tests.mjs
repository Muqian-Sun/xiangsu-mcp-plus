// Run the repository's Node tests with a fixed reporter and keep a verifiable native log.
// On Windows, invoke this script with Windows Node.js rather than WSL Node.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const keys = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms'];
// Picked: just under three times the measured 105 s Windows 10.0.0 full run.
const testTimeoutMs = 300_000;

function decodeLog(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString('utf8');
  return bytes.toString('utf8');
}

export function parseNodeTestSummary(bytes, { reporter = 'tap' } = {}) {
  if (!['tap', 'spec'].includes(reporter)) throw Error(`UNKNOWN_REPORTER: ${reporter}`);
  const lines = decodeLog(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const tail = lines.slice(-keys.length);
  if (tail.length !== keys.length) throw Error('TEST_COUNTS_MISSING: incomplete summary');
  const summary = {};
  for (const [index, key] of keys.entries()) {
    const line = tail[index];
    const prefix = reporter === 'tap' ? '# ' : line.startsWith('ℹ ') ? 'ℹ ' : line.startsWith('鈩?') ? '鈩?' : null;
    if (!prefix || !line.startsWith(prefix + key + ' ')) throw Error(`TEST_COUNTS_MISSING: expected ${key} at summary line ${index + 1}`);
    const value = line.slice((prefix + key + ' ').length);
    if (!(key === 'duration_ms' ? /^\d+(?:\.\d+)?$/u : /^\d+$/u).test(value)) throw Error(`TEST_COUNT_INVALID: ${key}=${value}`);
    const hits = lines.filter((candidate) => candidate.startsWith(prefix + key + ' '));
    if (hits.length !== 1) throw Error(`TEST_COUNT_DUPLICATED: ${key}=${hits.length}`);
    summary[key] = Number(value);
  }
  if (summary.tests !== summary.pass + summary.fail + summary.cancelled + summary.skipped + summary.todo) throw Error('TEST_COUNTS_INCONSISTENT');
  return summary;
}

export function validateNodeTestOutcome(summary, { status, signal, error } = {}) {
  if (error) throw Error(`TEST_PROCESS_ERROR: ${error.message || error}`);
  if (status !== 0 || signal) throw Error(`TEST_PROCESS_FAILED: exit=${status} signal=${signal || 'none'}`);
  if (summary.tests <= 0) throw Error('NO_TESTS_EXECUTED');
  if (summary.fail !== 0 || summary.cancelled !== 0) throw Error(`TESTS_FAILED: fail=${summary.fail} cancelled=${summary.cancelled}`);
  return true;
}

export function runNativeTests(outputDir) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('NODE_24_REQUIRED');
  if (typeof outputDir !== 'string' || !path.isAbsolute(outputDir)) throw Error('ABSOLUTE_OUTPUT_DIRECTORY_REQUIRED');
  fs.mkdirSync(outputDir, { recursive: true });
  const artifactDir = fs.mkdtempSync(path.join(outputDir, 'xs-native-tests-'));
  const reportFile = path.join(artifactDir, 'report.json');
  const logFile = path.join(artifactDir, 'node-test.tap');
  const files = fs.readdirSync(path.join(root, 'test')).filter((file) => file.endsWith('.test.mjs')).sort().map((file) => path.join(root, 'test', file));
  if (!files.length) throw Error('NO_TEST_FILES_FOUND');
  const report = { platform: process.platform, arch: process.arch, node: process.version, files: files.length, started: new Date().toISOString(), log_file: logFile, reporter: 'tap' };
  const fd = fs.openSync(logFile, 'wx');
  let result;
  try {
    result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
      cwd: root, stdio: ['ignore', fd, fd], windowsHide: true, timeout: testTimeoutMs,
    });
  } finally { fs.closeSync(fd); }
  report.exit_code = result.status;
  report.signal = result.signal;
  try {
    Object.assign(report, parseNodeTestSummary(fs.readFileSync(logFile), { reporter: 'tap' }));
    validateNodeTestOutcome(report, result);
    report.passed = true;
  } catch (e) {
    report.passed = false;
    report.error = e.message;
  } finally {
    report.finished = new Date().toISOString();
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ report_file: reportFile, passed: report.passed, tests: report.tests ?? null, pass: report.pass ?? null, fail: report.fail ?? null, skipped: report.skipped ?? null, error: report.error ?? null }));
  if (!report.passed) process.exitCode = 1;
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runNativeTests(process.argv[2] || path.join(os.tmpdir(), 'xiangsu-native-tests'));
}
