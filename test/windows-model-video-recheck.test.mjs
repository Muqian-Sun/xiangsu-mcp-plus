import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tmpdir } from './tmp.mjs';
import { MODEL_VIDEO_MARKER, MODEL_VIDEO_MARKER_PURPOSE, inspectVideo, runModelVideo } from '../scripts/windows-model-video-recheck.mjs';

function fixture() {
  const root = tmpdir('xs-model-video-');
  const project = path.join(root, 'project');
  const video = path.join(root, 'new-angle-video.mp4');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, MODEL_VIDEO_MARKER), JSON.stringify({ purpose: MODEL_VIDEO_MARKER_PURPOSE, project_id: 'project-test' }));
  fs.writeFileSync(path.join(project, 'effect.dyehpj'), JSON.stringify({ projectID: 'project-test' }));
  fs.writeFileSync(video, 'new moving subject frames');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(video)).digest('hex');
  return { root, project, video, digest, out: path.join(root, 'report'),
    config: { project_path: project, instance_id: '2', video_path: video, out_dir: path.join(root, 'report'), reviewed_video_sha256: digest } };
}
const media = {
  probe: async () => ({ duration_s: 8, width: 960, height: 1706, fps: 24 }),
  contactSheet: async () => ({ png: Buffer.from('PNG_CONTACT_SHEET'), times_s: [0.5, 1.5, 2.5, 3.5, 4.5, 5.5] }),
};

function world(f, { tasks = [], generateThrows = false, badImportProject = false, badInspect = false, noImportId = false } = {}) {
  const state = { calls: [], generated: 0, confirmed: 0, imported: 0, taskReads: 0, closed: false };
  const accepted = { task_id: 'task-1', profile_id: 'model_3d', project_persistent_id: 'project-test', status: 'running', stage: 'preparing', result_ids: [], import_policy: 'manual' };
  const response = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const taskValues = tasks.length ? tasks : [{ ...accepted, status: 'failed', stage: 'recognizing_subject', error: { code: 'GENERATION_FAILED', message: 'no subject' } }];
  const client = {
    async callTool({ name, arguments: args }) {
      state.calls.push({ name, args });
      if (name === 'ext_status') return response({ official: { connected: true }, windows: [{ pid: 7, instance_id: '2', project_path: f.project, unsaved_changes: false, self_check: { ok: true } }] });
      if (name === 'editor_capabilities') return response({ profile_id: 'model_3d', parameters: { reference_mode: ['image', 'video'] }, video_requires_subject_confirmation: true });
      if (name === 'dyeh_ai_assets_tools') {
        if (args.params.action === 'generate') {
          state.generated++;
          assert.equal(fs.existsSync(path.join(f.out, 'attempt.json')), true, 'attempt ledger exists before cloud submit');
          if (generateThrows) throw Error('connection lost after submit');
          return response({ ok: true, data: accepted });
        }
        if (args.params.action === 'task') {
          const data = taskValues[Math.min(state.taskReads++, taskValues.length - 1)];
          return response({ ok: true, data });
        }
        if (args.params.action === 'confirm_subject') { state.confirmed++; return response({ ok: true, data: { task_id: 'task-1', status: 'running' } }); }
        if (args.params.action === 'open_preview') return response({ ok: true, data: { opened: true, result_id: 'result-1' } });
        if (args.params.action === 'import_results') {
          state.imported++;
          return response({ ok: true, data: { status: 'succeeded', project_persistent_id: badImportProject ? 'other' : 'project-test',
            result_ids: ['result-1'], ...(noImportId ? {} : { import_id: 'import-1' }), import_result: { artifacts: [
              { result_id: 'result-1', kind: 'resource', guid: 'r1', role: 'model_3d' },
              { result_id: 'result-1', kind: 'sceneObject', guid: 's1', role: 'model_3d' },
            ] } } });
        }
      }
      if (name === 'inspect') return response({ guid: badInspect ? 'wrong' : args.guid, found: true });
      if (name === 'save_project') return response({ save_status: 'succeeded' });
      throw Error(`UNEXPECTED_TOOL: ${name} ${JSON.stringify(args)}`);
    },
    async close() { state.closed = true; },
  };
  let counter = 0;
  const run = (config = f.config) => runModelVideo(config, { platform: 'win32', ...media, connectClient: async () => client, newId: () => String(++counter), sleep: async () => {} });
  return { state, run };
}

test('video preflight produces a contact sheet without connecting or spending quota', async () => {
  const f = fixture();
  const report = await runModelVideo({ ...f.config, reviewed_video_sha256: undefined }, {
    platform: 'win32', ...media, connectClient: async () => { throw Error('MUST_NOT_CONNECT'); },
  });
  assert.equal(report.status, 'awaiting_video_review');
  assert.equal(report.phase_complete, true);
  assert.equal(report.success, false);
  assert.equal(report.video.sha256, f.digest);
  assert.ok(fs.statSync(path.join(f.out, 'video-contact.png')).size > 0);
  const invalid = fixture();
  const blocked = await runModelVideo({ ...invalid.config, prior_failed_sha256: invalid.digest }, {
    platform: 'win32', ...media, connectClient: async () => { throw Error('MUST_NOT_CONNECT'); },
  });
  assert.equal(blocked.status, 'error');
  assert.equal(blocked.error, 'PREVIOUSLY_FAILED_VIDEO_REUSED');
});

test('missing or mismatched disposable marker blocks every MCP call', async () => {
  const f = fixture();
  let connected = 0;
  const deps = { platform: 'win32', ...media, connectClient: async () => { connected++; throw Error('MUST_NOT_CONNECT'); } };
  const marker = path.join(f.project, MODEL_VIDEO_MARKER);
  fs.rmSync(marker);
  await assert.rejects(runModelVideo(f.config, deps), /DISPOSABLE_MARKER_MISSING/);
  fs.writeFileSync(marker, JSON.stringify({ purpose: MODEL_VIDEO_MARKER_PURPOSE, project_id: 'another-project' }));
  await assert.rejects(runModelVideo(f.config, deps), /DISPOSABLE_MARKER_PROJECT_MISMATCH/);
  fs.writeFileSync(marker, JSON.stringify({ purpose: 'another-purpose', project_id: 'project-test' }));
  await assert.rejects(runModelVideo(f.config, deps), /DISPOSABLE_MARKER_PURPOSE_MISMATCH/);
  assert.equal(connected, 0, 'all fixture identity failures happened before MCP connection');
  assert.equal(fs.existsSync(f.out), false, 'no report or attempt directory was created for a wrong project');
});

test('video preflight rejects invalid native limits before a cloud call', async () => {
  const f = fixture();
  await assert.rejects(inspectVideo(f.video, { ...media, probe: async () => ({ duration_s: 121, width: 960, height: 1706 }) }), /MODEL_VIDEO_DURATION_INVALID/);
  await assert.rejects(inspectVideo(f.video, { ...media, probe: async () => ({ duration_s: 8, width: 4001, height: 1706 }) }), /MODEL_VIDEO_DIMENSIONS_INVALID/);
  const wrong = path.join(f.root, 'wrong.webm'); fs.writeFileSync(wrong, 'webm');
  await assert.rejects(inspectVideo(wrong, media), /MODEL_VIDEO_FORMAT_UNSUPPORTED/);
});

test('one accepted video task keeps its cloud failure and resume never re-submits', async () => {
  const f = fixture(), w = world(f);
  const first = await w.run();
  assert.equal(first.status, 'cloud_failed');
  assert.equal(first.task.stage, 'recognizing_subject');
  assert.equal(first.task.error.code, 'GENERATION_FAILED');
  assert.equal(w.state.generated, 1);
  assert.equal(w.state.imported, 0);
  const ledger = JSON.parse(fs.readFileSync(path.join(f.out, 'attempt.json')));
  assert.equal(ledger.task_id, 'task-1');
  const resumed = await w.run({ ...f.config, resume: true });
  assert.equal(resumed.status, 'cloud_failed');
  assert.equal(resumed.previous.status, 'cloud_failed');
  assert.equal(w.state.generated, 1, 'resume only queries the accepted task');
});

test('an uncertain submit remains locked and cannot be submitted again', async () => {
  const f = fixture(), w = world(f, { generateThrows: true });
  const first = await w.run();
  assert.equal(first.status, 'error');
  assert.match(first.error, /connection lost after submit/);
  const ledger = JSON.parse(fs.readFileSync(path.join(f.out, 'attempt.json')));
  assert.equal(ledger.state, 'prepared');
  assert.equal(ledger.task_id, null);
  const resumed = await w.run({ ...f.config, resume: true });
  assert.equal(resumed.status, 'error');
  assert.equal(resumed.error, 'SUBMISSION_OUTCOME_UNCERTAIN');
  assert.equal(w.state.generated, 1, 'lost response does not trigger another submit');
});

test('subject preview stops polling and requires an explicit task-matched confirmation', async () => {
  const f = fixture();
  const awaiting = { task_id: 'task-1', profile_id: 'model_3d', project_persistent_id: 'project-test',
    status: 'running', stage: 'awaiting_subject_confirmation', result_ids: [], subject_preview: { id: 'preview-1' } };
  const w = world(f, { tasks: [awaiting] });
  const first = await w.run();
  assert.equal(first.status, 'awaiting_subject_review');
  assert.equal(w.state.confirmed, 0);
  const noReview = await w.run({ ...f.config, resume: true, confirm_subject: true, confirmed_task_id: 'wrong', subject_description: 'clear vase' });
  assert.equal(noReview.status, 'error');
  assert.equal(noReview.error, 'SUBJECT_REVIEW_REQUIRED');
  assert.equal(w.state.confirmed, 0);
  const confirmed = await w.run({ ...f.config, resume: true, confirm_subject: true, confirmed_task_id: 'task-1', subject_description: 'clear vase' });
  assert.equal(confirmed.status, 'subject_confirmed_poll_again');
  assert.equal(w.state.confirmed, 1);
  const pending = await w.run({ ...f.config, resume: true, confirm_subject: true, confirmed_task_id: 'task-1', subject_description: 'clear vase' });
  assert.equal(pending.status, 'subject_confirmation_pending');
  assert.equal(w.state.confirmed, 1, 'confirmation is not repeated while the task has not advanced');
});

test('a successful task previews, imports once, reads back artifacts and saves the fixture', async () => {
  const f = fixture();
  const success = { task_id: 'task-1', profile_id: 'model_3d', project_persistent_id: 'project-test',
    status: 'succeeded', stage: 'done', result_ids: ['result-1'], can_preview: true, can_import: true };
  const w = world(f, { tasks: [success] });
  const report = await w.run();
  assert.equal(report.status, 'succeeded_imported');
  assert.equal(report.success, true);
  assert.equal(w.state.generated, 1);
  assert.equal(w.state.imported, 1);
  assert.deepEqual(w.state.calls.filter((call) => call.name === 'inspect').map((call) => call.args.guid), ['r1', 's1']);
  assert.equal(w.state.calls.filter((call) => call.name === 'save_project').length, 1);
  const ledger = JSON.parse(fs.readFileSync(path.join(f.out, 'attempt.json')));
  assert.equal(ledger.state, 'imported');
  assert.equal(ledger.import_id, 'import-1');
});

test('a wrong-project import receipt never becomes a passing result', async () => {
  const f = fixture();
  const success = { task_id: 'task-1', profile_id: 'model_3d', project_persistent_id: 'project-test',
    status: 'succeeded', stage: 'done', result_ids: ['result-1'], can_preview: true, can_import: true };
  const w = world(f, { tasks: [success], badImportProject: true });
  const report = await w.run();
  assert.equal(w.state.imported, 1, 'wrong-project response was injected');
  assert.equal(report.status, 'error');
  assert.equal(report.error, 'MODEL_IMPORT_NOT_CONFIRMED');
  assert.equal(w.state.calls.filter((call) => call.name === 'inspect').length, 0);
  assert.equal(w.state.calls.filter((call) => call.name === 'save_project').length, 0);
});

test('missing import identity or wrong resource readback cannot pass', async () => {
  const success = { task_id: 'task-1', profile_id: 'model_3d', project_persistent_id: 'project-test',
    status: 'succeeded', stage: 'done', result_ids: ['result-1'], can_preview: true, can_import: true };
  const missingId = fixture(), a = world(missingId, { tasks: [success], noImportId: true });
  const first = await a.run();
  assert.equal(a.state.imported, 1, 'import was called before its incomplete receipt was injected');
  assert.equal(first.error, 'MODEL_IMPORT_ID_MISSING');
  assert.equal(first.success, false);
  const wrongRead = fixture(), b = world(wrongRead, { tasks: [success], badInspect: true });
  const second = await b.run();
  assert.equal(b.state.calls.filter((call) => call.name === 'inspect').length, 1, 'wrong readback was injected');
  assert.match(second.error, /^MODEL_IMPORT_READBACK_MISMATCH/);
  assert.equal(b.state.calls.filter((call) => call.name === 'save_project').length, 0);
});
