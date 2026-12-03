import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLegacyScenario } from '../scripts/e2e-windows-legacy.mjs';

function world(t, { searchError = false, badApply = false, noWork = false, noCategory = false, oversizeWork = false, saveNeedsRetry = false, saveStaysDirty = false, badDownloadReceipt = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-legacy-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = path.join(root, 'original');
  const project_root = path.join(root, 'fixtures');
  fs.mkdirSync(original); fs.mkdirSync(project_root);
  fs.writeFileSync(path.join(original, 'effect.dyehpj'), '{}');
  const config = { instance_id: '1', report_path: path.join(root, 'report.json'), project_root };
  const state = { original, fixture: null, work: null, calls: [], markers: {}, saveCalls: 0 };
  const reply = (value) => ({ isError: false, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
  const windows = () => [
    { pid: 1, instance_id: '1', project_path: original, unsaved_changes: true, self_check: { ok: true } },
    ...(state.fixture ? [{ pid: 2, instance_id: '2', project_path: state.fixture.path, unsaved_changes: state.fixture.changed, self_check: { ok: true } }] : []),
    ...(state.work ? [{ pid: 3, instance_id: '3', project_path: state.work.path, unsaved_changes: true, self_check: { ok: true } }] : []),
  ];
  const client = {
    async callTool({ name, arguments: args }) {
      state.calls.push({ name, args });
      if (name === 'ext_status') return reply({ official: { connected: true }, windows: windows() });
      if (name === 'library_list' && !args.panel_key) return reply({ panels: [{ kind: 'general', panel_key: 'general' }] });
      if (name === 'library_list') return reply({ items: [{ template_id: 'pkg-1', title: '测试素材包', kind: 'package' }] });
      if (name === 'library_search') {
        if (searchError) { state.markers.searchError = true; return { isError: true, content: [{ type: 'text', text: 'SEARCH_FAILED: statusCode=1' }] }; }
        return reply({ items: [], total: 0 });
      }
      if (name === 'works_list') { if (noCategory) state.markers.noCategory = true; if (oversizeWork) state.markers.oversizeWork = true; return reply({ categories: [{ id: 'recommend' }], category: noCategory ? {} : { id: 'recommend' }, items: noWork ? [] : [{ template_id: 'work-1', title: '公开测试作品', file_size: oversizeWork ? 2_000_000 : 100 }] }); }
      if (name === 'works_search') return reply({ items: [], total: 0 });
      if (name === 'account_status') return reply({ profile: { uid: 'test-account' } });
      if (name === 'pipeline_works') return reply({ summary: { total: 0 } });
      if (name === 'ai_makeup' && args.action === 'tasks') return reply({ items: [], has_more: false });
      if (name === 'ai_vfx' && args.action === 'tasks') return reply({ items: [], has_more: false });
      if (name === 'project_new') {
        state.fixture = { path: args.path, changed: true };
        fs.writeFileSync(path.join(args.path, 'effect.dyehpj'), '{}');
        return reply({ instance_id: '2', project_path: args.path, pid: 2 });
      }
      if (name === 'library_apply') {
        assert.equal(args.instance_id, '2', 'only fixture may import library assets');
        if (badApply) { state.markers.badApply = true; return reply({ kind: 'package', template_id: 'wrong', resources: [], package_folders: [] }); }
        return reply({ kind: 'package', template_id: 'pkg-1', resources: ['r1'], package_folders: ['Assets/Pkg'] });
      }
      if (name === 'save_project') { assert.equal(args.instance_id, '2'); state.saveCalls++; if (saveNeedsRetry) state.markers.saveNeedsRetry = true; if (saveStaysDirty) state.markers.saveStaysDirty = true; if (!saveStaysDirty && (!saveNeedsRetry || state.saveCalls > 1)) state.fixture.changed = false; return reply({ save_status: 'succeeded' }); }
      if (name === 'project_close') {
        if (args.instance_id === '2') {
          assert.equal(args.discard_changes, false, 'fixture must not be discarded');
          const project_path = state.fixture.path; state.fixture = null;
          return reply({ closed: true, discarded_changes: false, project_path });
        }
        assert.equal(args.instance_id, '3');
        assert.equal(args.discard_changes, true, 'only the downloaded work may be discarded');
        const project_path = state.work.path; state.work = null;
        return reply({ closed: true, discarded_changes: true, project_path });
      }
      if (name === 'works_download') {
        fs.mkdirSync(args.dest);
        fs.writeFileSync(path.join(args.dest, 'effect.dyehpj'), '{}');
        if (badDownloadReceipt) state.markers.badDownloadReceipt = true;
        return reply({ template_id: badDownloadReceipt ? 'wrong-work' : 'work-1', project_path: args.dest, outline: { key_files: ['effect.dyehpj'] } });
      }
      if (name === 'works_cleanup') { for (const p of args.paths) fs.rmSync(p, { recursive: true, force: true }); return reply({ deleted: args.paths, kept_open: [] }); }
      if (name === 'works_open') {
        assert.equal(args.instance_id, '1', 'open is requested from the original window');
        const dir = path.join(root, 'registered-downloaded-work');
        fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'effect.dyehpj'), '{}');
        state.work = { path: dir };
        return reply({ template_id: 'work-1', instance_id: '3', project_path: dir, pid: 3, already_open: false });
      }
      if (name === 'scene_tree') return reply('Scene\n  Camera\n  Downloaded Object');
      throw Error(`UNEXPECTED_TOOL: ${name} ${JSON.stringify(args)}`);
    },
    async close() {},
  };
  return { config, state, connectClient: async () => client };
}

test('legacy Windows read-only retest checks concrete response shapes without changing the original project', async (t) => {
  const w = world(t);
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(report.passed, true, report.error);
  assert.equal(report.stages.find((stage) => stage.name === 'verify_original').status, 'passed');
  assert.equal(w.state.fixture, null);
  assert.equal(w.state.work, null);
  assert.equal(w.state.calls.filter((call) => ['project_new', 'project_close', 'works_download', 'works_open'].includes(call.name)).length, 0);
  assert.equal(w.state.calls.find((call) => call.name === 'works_search')?.args.category_id, 'recommend', 'search stays in the listed category');
  assert.ok(!JSON.stringify(report).includes('test-account'), 'the raw account uid is not stored in the report');
});

test('library search native error remains a failed stage while other reads continue', async (t) => {
  const w = world(t, { searchError: true });
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.searchError, true, 'the native search error was injected');
  assert.equal(report.passed, false);
  assert.match(report.stages.find((stage) => stage.name === 'library_search').error, /SEARCH_FAILED/);
  assert.equal(report.stages.find((stage) => stage.name === 'works_list').status, 'passed');
  assert.equal(report.stages.find((stage) => stage.name === 'verify_original').status, 'passed');
});

test('library import runs only in a new fixture and saves before closing it', async (t) => {
  const w = world(t); w.config.run_library_apply = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(report.passed, true, report.error);
  assert.equal(report.stages.find((stage) => stage.name === 'library_apply').status, 'passed');
  assert.equal(w.state.calls.filter((call) => call.name === 'project_close').length, 1);
  assert.equal(w.state.fixture, null);
  assert.equal(report.stages.find((stage) => stage.name === 'verify_original').status, 'passed');
});

test('a mismatched library import receipt is red and still saves the owned fixture', async (t) => {
  const w = world(t, { badApply: true }); w.config.run_library_apply = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.badApply, true, 'the bad native receipt was injected');
  assert.equal(report.passed, false);
  assert.equal(report.stages.find((stage) => stage.name === 'library_apply').status, 'failed');
  assert.equal(report.stages.find((stage) => stage.name === 'fixture_close').status, 'passed');
  assert.equal(w.state.fixture, null);
});

test('registered public work is downloaded, inspected, closed and cleaned without closing the original window', async (t) => {
  const w = world(t); w.config.run_works_flow = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(report.passed, true, report.error);
  for (const name of ['works_download', 'works_download_cleanup', 'works_open', 'works_scene', 'works_close', 'works_open_cleanup'])
    assert.equal(report.stages.find((stage) => stage.name === name).status, 'passed', name);
  assert.equal(w.state.calls.filter((call) => call.name === 'works_open').length, 1, 'the work was actually opened');
  assert.equal(report.stages.find((stage) => stage.name === 'works_open').detail.instance_id, '3', 'the report keeps the opened instance identity after cleanup');
  assert.equal(w.state.work, null);
  assert.equal(report.stages.find((stage) => stage.name === 'verify_original').status, 'passed');
});

test('missing public works cannot silently pass a requested download flow', async (t) => {
  const w = world(t, { noWork: true }); w.config.run_works_flow = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(report.passed, false);
  assert.equal(report.stages.find((stage) => stage.name === 'works_download').status, 'blocked');
  assert.equal(w.state.calls.filter((call) => call.name === 'works_download').length, 0);
});

test('missing category identity blocks the search instead of scanning every category', async (t) => {
  const w = world(t, { noCategory: true });
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.noCategory, true, 'the listed category id was removed');
  assert.equal(report.passed, false);
  assert.equal(report.stages.find((stage) => stage.name === 'works_list').status, 'failed');
  assert.equal(report.stages.find((stage) => stage.name === 'works_search').status, 'blocked');
  assert.equal(w.state.calls.filter((call) => call.name === 'works_search').length, 0);
});

test('a work above the picked byte cap is not downloaded', async (t) => {
  const w = world(t, { oversizeWork: true }); w.config.run_works_flow = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.oversizeWork, true, 'oversized file_size was actually returned');
  assert.equal(report.passed, false);
  assert.match(report.stages.find((stage) => stage.name === 'works_download').detail, /NO_WORK_CANDIDATE_UNDER_1048576_BYTES/);
  assert.equal(w.state.calls.filter((call) => call.name === 'works_download').length, 0);
});

test('an owned fixture is saved again when the first Save As succeeds but remains dirty', async (t) => {
  const w = world(t, { saveNeedsRetry: true }); w.config.run_library_apply = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.saveNeedsRetry, true, 'the first Save As left unsaved changes');
  assert.equal(report.passed, true, report.error);
  assert.equal(w.state.saveCalls, 2);
  assert.equal(report.stages.find((stage) => stage.name === 'fixture_save').detail.attempts, 2);
  assert.equal(report.stages.find((stage) => stage.name === 'fixture_close').status, 'passed');
});

test('a fixture still dirty after two saves is left open for inspection', async (t) => {
  const w = world(t, { saveStaysDirty: true }); w.config.run_library_apply = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.saveStaysDirty, true, 'both saves left unsaved changes');
  assert.equal(w.state.saveCalls, 2);
  assert.equal(report.passed, false);
  assert.equal(report.stages.find((stage) => stage.name === 'fixture_close').status, 'blocked');
  assert.equal(w.state.calls.filter((call) => call.name === 'project_close').length, 0);
  assert.ok(w.state.fixture);
});

test('a download with a wrong receipt still asks the registry to clean its owned destination', async (t) => {
  const w = world(t, { badDownloadReceipt: true }); w.config.run_works_flow = true;
  const report = await runLegacyScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.badDownloadReceipt, true, 'download wrote bytes and returned a wrong id');
  assert.equal(report.passed, false);
  assert.equal(report.stages.find((stage) => stage.name === 'works_download').status, 'failed');
  assert.equal(report.stages.find((stage) => stage.name === 'works_download_cleanup').status, 'passed');
  assert.equal(w.state.calls.filter((call) => call.name === 'works_cleanup').length, 1);
  assert.equal(w.state.calls.filter((call) => call.name === 'works_open').length, 0);
});
