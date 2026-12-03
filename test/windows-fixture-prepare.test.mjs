import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareFixture, ROOT_MARKER, ROOT_MARKER_CONTENT } from '../scripts/windows-fixture-prepare.mjs';

function world(t, purpose, { dirtySaves = 0, changeOriginal = false } = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-fixture-prepare-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const originalPath = path.join(parent, 'original');
  const root = path.join(parent, 'fixtures');
  fs.mkdirSync(originalPath); fs.mkdirSync(root);
  fs.writeFileSync(path.join(originalPath, 'effect.dyehpj'), JSON.stringify({ projectID: 'original-project' }));
  fs.writeFileSync(path.join(root, ROOT_MARKER), ROOT_MARKER_CONTENT);
  const config = { purpose, project_root: root, report_path: path.join(root, `prepare-${purpose}.json`), leave_open: ['script_log', 'ai'].includes(purpose) };
  const state = { original: { pid: 1, instance_id: '1', project_path: originalPath, unsaved_changes: true, self_check: { ok: true } }, fixture: null, saves: 0, closes: 0, calls: [] };
  const text = (value) => ({ isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] });
  const client = {
    async callTool({ name, arguments: args }) {
      state.calls.push({ name, args });
      if (name === 'ext_status') return text({ official: { connected: true }, windows: [state.original, ...(state.fixture ? [state.fixture] : [])] });
      if (name === 'project_new') {
        assert.equal(fs.readdirSync(args.path).length, 0, 'the fixture directory starts empty');
        fs.writeFileSync(path.join(args.path, 'effect.dyehpj'), JSON.stringify({ projectID: 'fixture-project-id' }));
        state.fixture = { pid: 2, instance_id: '2', project_path: args.path, unsaved_changes: true, self_check: { ok: true } };
        if (changeOriginal) state.original.unsaved_changes = false;
        return text({ pid: 2, instance_id: '2', project_path: args.path });
      }
      if (name === 'save_project') {
        assert.equal(args.instance_id, '2'); assert.equal(args.path, state.fixture.project_path);
        state.saves++;
        if (state.saves > dirtySaves) state.fixture.unsaved_changes = false;
        return text({ save_status: 'succeeded' });
      }
      if (name === 'project_close') {
        assert.equal(args.instance_id, '2', 'only the fixture is closed');
        assert.equal(args.discard_changes, false, 'dirty data is never discarded');
        assert.equal(state.fixture.unsaved_changes, false, 'only a saved fixture closes');
        state.closes++;
        const project_path = state.fixture.project_path;
        state.fixture = null;
        return text({ closed: true, project_path, discarded_changes: false });
      }
      throw Error(`UNEXPECTED_TOOL: ${name}`);
    },
    async close() { state.clientClosed = true; },
  };
  return { parent, root, config, state, connectClient: async () => client };
}

for (const purpose of ['script_log', 'ar_motion', 'model_video', 'ai', 'switch']) test(`prepares a bound ${purpose} fixture and preserves the original unsaved window`, async (t) => {
  const w = world(t, purpose);
  const report = await prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient });
  assert.equal(report.passed, true, report.error);
  assert.equal(w.state.original.unsaved_changes, true);
  assert.equal(w.state.fixture !== null, ['script_log', 'ai'].includes(purpose));
  assert.equal(w.state.closes, ['script_log', 'ai'].includes(purpose) ? 0 : 1);
  assert.equal(w.state.clientClosed, true);
  const folder = report.fixture_path;
  assert.equal(fs.existsSync(path.join(folder, 'effect.dyehpj')), true);
  if (purpose === 'script_log') assert.equal(fs.readFileSync(path.join(folder, '.xiangsu-windows-script-log-fixture'), 'utf8'), 'xiangsu-windows-script-log-fixture:v1\n');
  if (purpose === 'switch') assert.equal(fs.readFileSync(path.join(folder, '.xiangsu-mcp-plus-disposable-switch'), 'utf8'), 'xiangsu-project-switch-test-v1\n');
  if (purpose === 'ar_motion') assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, '.xiangsu-ar-motion-test.json'), 'utf8')), { purpose: 'xiangsu-windows-ar-motion-recheck', project_id: 'fixture-project-id' });
  if (purpose === 'model_video') assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, '.xiangsu-windows-model-video-fixture'), 'utf8')), { purpose: 'xiangsu-windows-model-video-fixture:v1', project_id: 'fixture-project-id' });
  if (purpose === 'ai') assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, '.xiangsu-windows-ai-fixture.json'), 'utf8')), { purpose: 'xiangsu-windows-ai-recheck', project_id: 'fixture-project-id' });
  assert.equal(JSON.parse(fs.readFileSync(w.config.report_path, 'utf8')).passed, true, 'final report was written');
});

test('a succeeded Save As that remains dirty is saved in place once more', async (t) => {
  const w = world(t, 'switch', { dirtySaves: 1 });
  const report = await prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient });
  assert.equal(report.passed, true, report.error);
  assert.equal(w.state.saves, 2, 'the second save reached the fixture');
  assert.equal(report.steps.find((step) => step.name === 'save-fixture').detail.saves, 2);
  assert.equal(w.state.closes, 1);
});

test('two succeeded saves that leave the fixture dirty refuse close and retain a failure report', async (t) => {
  const w = world(t, 'ar_motion', { dirtySaves: 2 });
  const report = await prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.saves, 2, 'both saves actually returned succeeded');
  assert.equal(w.state.fixture?.unsaved_changes, true, 'the fixture is still dirty');
  assert.equal(report.passed, false);
  assert.equal(report.error, 'FIXTURE_STILL_UNSAVED_AFTER_TWO_SAVES');
  assert.equal(w.state.closes, 0);
  assert.equal(JSON.parse(fs.readFileSync(w.config.report_path, 'utf8')).passed, false);
});

test('a changed original window stops fixture cleanup', async (t) => {
  const w = world(t, 'switch', { changeOriginal: true });
  const report = await prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.original.unsaved_changes, false, 'the original state was deliberately changed');
  assert.equal(report.passed, false);
  assert.equal(report.error, 'ORIGINAL_WINDOW_CHANGED');
  assert.equal(w.state.closes, 0);
  assert.ok(w.state.fixture, 'the fixture stays open for inspection');
});

test('purpose and leave_open mismatches fail before touching the editor', async (t) => {
  const w = world(t, 'ar_motion');
  w.config.leave_open = true;
  await assert.rejects(prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient }), /PURPOSE_LEAVE_OPEN_MISMATCH/);
  assert.equal(w.state.calls.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(w.config.report_path, 'utf8')).phase, 'configuration');
});

test('a project root nested under an existing project is rejected before writing a report', async (t) => {
  const w = world(t, 'switch');
  const nested = path.join(w.parent, 'original', 'nested');
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, ROOT_MARKER), ROOT_MARKER_CONTENT);
  w.config.project_root = nested;
  w.config.report_path = path.join(nested, 'report.json');
  await assert.rejects(prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient }), /PROJECT_ROOT_INSIDE_PROJECT/);
  assert.equal(w.state.calls.length, 0);
  assert.equal(fs.existsSync(w.config.report_path), false, 'no report is written inside the original project');
});

test('an output report outside the marked fixture root is rejected before any MCP call', async (t) => {
  const w = world(t, 'switch');
  w.config.report_path = path.join(w.parent, 'outside.json');
  assert.equal(path.dirname(w.config.report_path), w.parent, 'the report path was moved outside the fixture root');
  await assert.rejects(prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient }), /REPORT_OUTSIDE_DISPOSABLE_ROOT/);
  assert.equal(w.state.calls.length, 0);
  assert.equal(fs.existsSync(w.config.report_path), false);
});

test('a missing fixture-root marker rejects creation before any MCP call', async (t) => {
  const w = world(t, 'ar_motion');
  fs.writeFileSync(path.join(w.root, ROOT_MARKER), 'wrong-root-marker');
  assert.equal(fs.readFileSync(path.join(w.root, ROOT_MARKER), 'utf8'), 'wrong-root-marker', 'the root marker fault was installed');
  await assert.rejects(prepareFixture(w.config, { hostPlatform: 'win32', connectClient: w.connectClient }), /PROJECT_ROOT_MARKER_MISMATCH/);
  assert.equal(w.state.calls.length, 0);
  assert.equal(fs.existsSync(w.config.report_path), false);
});
