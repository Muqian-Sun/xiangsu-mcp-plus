import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { tmpdir } from './tmp.mjs';
import { runArMotion } from '../scripts/windows-ar-motion-recheck.mjs';

const ok = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const bad = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

function fixture() {
  const root = tmpdir('xs-win-ar-');
  const project = path.join(root, 'xs-win10-ar-fixture');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'effect.dyehpj'), JSON.stringify({ projectID: 'fixture-id' }));
  fs.writeFileSync(path.join(project, '.xiangsu-ar-motion-test.json'), JSON.stringify({ purpose: 'xiangsu-windows-ar-motion-recheck', project_id: 'fixture-id' }));
  const subject = path.join(root, 'subject.png');
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(255);
  fs.writeFileSync(subject, PNG.sync.write(png));
  return { project, subject, report: path.join(root, 'report.json'), preview: path.join(root, 'preview.jpg') };
}

function world(f, { managerClosed = false, states = ['running', 'succeeded'], submitError = null, preview = true } = {}) {
  const original = { pid: 100, instance_id: '1', project_path: '/other', unsaved_changes: true };
  const windows = [original];
  const calls = [];
  let taskReads = 0;
  if (preview) fs.writeFileSync(f.preview, 'preview image fixture');
  const call = async (name, args) => {
    calls.push({ name, args });
    if (name === 'ext_status') return ok({ windows: [...windows] });
    if (name === 'project_open') {
      assert.equal(args.path, f.project);
      windows.push({ pid: 200, instance_id: '2', project_path: f.project, unsaved_changes: false });
      return ok({ already_open: false, pid: 200, instance_id: '2', project_path: f.project });
    }
    if (name === 'project_close') {
      assert.equal(args.instance_id, '2');
      windows.splice(1, 1);
      return ok({ closed: true, pid: 200, discarded_changes: false });
    }
    if (name === 'save_project') return ok({ save_status: 'succeeded' });
    if (name !== 'ar_video') throw Error(`UNEXPECTED_TOOL: ${name}`);
    if (args.action === 'tasks' && !args.task_id) return managerClosed ? bad('PLUGIN_ERROR(ar_video_tasks): AR_VIDEO_MANAGER_CLOSED') : ok({ items: [], limits: { min_duration_s: 3, max_duration_s: 15 } });
    if (args.action === 'submit') return submitError ? bad(submitError) : ok({ task_id: 'ar-task-1', mode: 'motion' });
    if (args.action === 'tasks' && args.task_id) {
      const status = states[Math.min(taskReads++, states.length - 1)];
      return ok({ task_id: 'ar-task-1', status, ...(status === 'succeeded' ? { preview_image_file: f.preview } : {}), ...(status === 'failed' ? { failure: { code: 803180400, message: '生成失败' } } : {}) });
    }
    if (args.action === 'import') return ok({ task_id: 'ar-task-1', added_objects: [{ name: 'AR plane', object_path: 'AR plane' }] });
    throw Error(`UNEXPECTED_AR_ACTION: ${args.action}`);
  };
  return { call, calls, windows, get taskReads() { return taskReads; } };
}

const config = (f) => ({ project_path: f.project, subject: f.subject, report_path: f.report, prompt: 'Wave gently', duration_s: 4, poll_ms: 10, max_wait_ms: 100 });
const clock = () => { let ms = 0; return { now: () => Date.UTC(2026, 11, 4) + ms, wait: async (n) => { ms += n; } }; };

test('an invalid disposable marker writes a failure report without calling the editor', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.project, '.xiangsu-ar-motion-test.json'), JSON.stringify({ purpose: 'ordinary-project' }));
  let calls = 0;
  await assert.rejects(runArMotion(config(f), { call: async () => { calls++; throw Error('editor must not be called'); }, ...clock() }), /DISPOSABLE_PROJECT_MARKER_REQUIRED/);
  assert.equal(calls, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.report, 'utf8')).status, 'configuration_error');
});

for (const markerProjectId of [undefined, 'different-project']) test(`a ${markerProjectId ? 'mismatched' : 'missing'} marker project id blocks before project_open`, async () => {
  const f = fixture();
  const manifestId = JSON.parse(fs.readFileSync(path.join(f.project, 'effect.dyehpj'), 'utf8')).projectID;
  assert.notEqual(markerProjectId, manifestId, 'the injected marker id must differ from the actual project id');
  fs.writeFileSync(path.join(f.project, '.xiangsu-ar-motion-test.json'), JSON.stringify({ purpose: 'xiangsu-windows-ar-motion-recheck', project_id: markerProjectId }));
  const calls = [];
  const call = async (name) => {
    calls.push(name);
    if (name === 'ext_status') return ok({ windows: [] });
    throw Error('project_open must not run');
  };
  const rejection = await runArMotion(config(f), { call, ...clock() }).then(() => null, (error) => error);
  assert.deepEqual(calls, [], 'the mismatched marker must stop before any editor call');
  assert.match(rejection?.message || '', /DISPOSABLE_PROJECT_MARKER_PROJECT_ID_MISMATCH/);
  assert.equal(JSON.parse(fs.readFileSync(f.report, 'utf8')).status, 'configuration_error');
});

test('a closed AR manager blocks before cloud submission and closes only the disposable fixture', async () => {
  const f = fixture(), w = world(f, { managerClosed: true });
  const report = await runArMotion(config(f), { call: w.call, ...clock() });
  assert.ok(w.calls.some((x) => x.name === 'ar_video' && x.args.action === 'tasks'), 'the closed-manager preflight was reached');
  assert.equal(report.status, 'blocked_manager');
  assert.equal(report.submit_attempted, false);
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'submit').length, 0);
  assert.deepEqual(report.cleanup, { closed: true, discarded_changes: false });
  assert.deepEqual(w.windows.map((x) => x.pid), [100]);
  assert.equal(fs.readFileSync(f.report, 'utf8').includes('blocked_manager'), true);
});

test('one accepted motion task is polled, previewed, imported, saved, and closed', async () => {
  const f = fixture(), w = world(f), time = clock();
  const report = await runArMotion(config(f), { call: w.call, ...time });
  assert.ok(w.taskReads >= 2, 'the running and succeeded states were both observed');
  assert.equal(report.success, true);
  assert.equal(report.task_id, 'ar-task-1');
  assert.equal(report.history.at(-1).status, 'succeeded');
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'submit').length, 1);
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'import').length, 1);
  assert.deepEqual(w.calls.filter((x) => x.name === 'project_close').map((x) => x.args), [{ instance_id: '2' }]);
  assert.deepEqual(w.windows.map((x) => [x.pid, x.unsaved_changes]), [[100, true]]);
});

test('a real failed terminal state stays failed and never imports', async () => {
  const f = fixture(), w = world(f, { states: ['failed'] });
  const report = await runArMotion(config(f), { call: w.call, ...clock() });
  assert.equal(w.taskReads, 1, 'the injected failed cloud state was read');
  assert.equal(report.status, 'cloud_failed');
  assert.equal(report.latest.failure.code, 803180400);
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'import').length, 0);
  assert.equal(report.cleanup.closed, true);
});

test('an uncertain submission is never sent twice and its fixture remains open', async () => {
  const f = fixture(), w = world(f, { submitError: 'transport disconnected after request' });
  const report = await runArMotion(config(f), { call: w.call, ...clock() });
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'submit').length, 1, 'one request was actually attempted');
  assert.equal(report.submit_attempted, true);
  assert.equal(report.status, 'submit_or_poll_error');
  assert.equal(report.cleanup.closed, false);
  await assert.rejects(runArMotion(config(f), { call: w.call, ...clock() }), /SUBMISSION_ALREADY_ATTEMPTED/);
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'submit').length, 1);
});

test('missing preview stops before import even after a succeeded task', async () => {
  const f = fixture(), w = world(f, { states: ['succeeded'], preview: false });
  const report = await runArMotion(config(f), { call: w.call, ...clock() });
  assert.equal(w.taskReads, 1, 'the succeeded state was reached');
  assert.match(report.error, /AR_PREVIEW_NOT_AVAILABLE/);
  assert.equal(w.calls.filter((x) => x.name === 'ar_video' && x.args.action === 'import').length, 0);
  assert.equal(report.cleanup.closed, false);
});
