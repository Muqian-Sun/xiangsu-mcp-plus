// Controlled Windows 10.0.0 AR motion check on a saved, marked disposable project.
// node scripts/windows-ar-motion-recheck.mjs C:\absolute\scenario.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { sniffImage } from '../src/images.mjs';
import platform from '../src/platform/shared.mjs';

const MARKER = '.xiangsu-ar-motion-test.json';
const PURPOSE = 'xiangsu-windows-ar-motion-recheck';
// Picked from the earlier Windows AR live runner's 15-minute cloud budget; revise from measured tasks.
const DEFAULT_WAIT_MS = 15 * 60_000;
const DEFAULT_POLL_MS = 3_000;
const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && platform.pathIdentity(a, { platform: 'win32' }) === platform.pathIdentity(b, { platform: 'win32' });

const contentText = (result) => (result?.content || []).filter((item) => item.type === 'text').map((item) => item.text).join('\n');
function jsonResult(result, name) {
  if (result?.isError) throw Error(`${name}: ${contentText(result) || 'tool error'}`);
  try {
    const value = JSON.parse(contentText(result));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('expected object');
    return value;
  } catch (error) {
    throw Error(`${name}: INVALID_JSON_RESPONSE: ${error.message}`);
  }
}

function persist(file, report) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2));
  fs.renameSync(tmp, file);
}

export function validateScenario(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('SCENARIO_OBJECT_REQUIRED');
  const { project_path, subject, prompt, report_path } = config;
  for (const [name, value] of Object.entries({ project_path, subject, report_path })) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error(`${name.toUpperCase()}_ABSOLUTE_PATH_REQUIRED`);
  }
  if (path.extname(report_path).toLowerCase() !== '.json' || path.resolve(report_path) === path.resolve(subject)) throw Error('REPORT_JSON_PATH_REQUIRED');
  const reportRelativeToProject = path.relative(project_path, report_path);
  if (!reportRelativeToProject.startsWith('..') && !path.isAbsolute(reportRelativeToProject)) throw Error('REPORT_MUST_BE_OUTSIDE_PROJECT');
  if (typeof prompt !== 'string' || !prompt.trim()) throw Error('MOTION_PROMPT_REQUIRED');
  if (!Number.isInteger(config.duration_s ?? 4) || (config.duration_s ?? 4) <= 0) throw Error('INVALID_DURATION');
  if (config.shadow !== undefined && typeof config.shadow !== 'boolean') throw Error('INVALID_SHADOW');
  for (const [name, value] of [['max_wait_ms', config.max_wait_ms ?? DEFAULT_WAIT_MS], ['poll_ms', config.poll_ms ?? DEFAULT_POLL_MS]]) {
    if (!Number.isInteger(value) || value <= 0) throw Error(`INVALID_${name.toUpperCase()}`);
  }
  if ((config.poll_ms ?? DEFAULT_POLL_MS) >= (config.max_wait_ms ?? DEFAULT_WAIT_MS)) throw Error('POLL_BUDGET_TOO_SMALL');
  if (!fs.statSync(project_path).isDirectory() || !fs.existsSync(path.join(project_path, 'effect.dyehpj'))) throw Error('NOT_A_SAVED_PROJECT');
  const project = JSON.parse(fs.readFileSync(path.join(project_path, 'effect.dyehpj'), 'utf8'));
  if (typeof project.projectID !== 'string' || !project.projectID) throw Error('PROJECT_ID_MISSING');
  const marker = JSON.parse(fs.readFileSync(path.join(project_path, MARKER), 'utf8'));
  if (marker.purpose !== PURPOSE) throw Error('DISPOSABLE_PROJECT_MARKER_REQUIRED');
  if (marker.project_id !== project.projectID) throw Error('DISPOSABLE_PROJECT_MARKER_PROJECT_ID_MISMATCH');
  if (!fs.statSync(subject).isFile() || fs.statSync(subject).size === 0 || !['.jpg', '.jpeg', '.png', '.mp4', '.mov'].includes(path.extname(subject).toLowerCase())) throw Error('INVALID_SUBJECT_FILE');
  const subjectBytes = fs.readFileSync(subject);
  if (['.jpg', '.jpeg', '.png'].includes(path.extname(subject).toLowerCase()) && !['image/jpeg', 'image/png'].includes(sniffImage(subjectBytes))) throw Error('SUBJECT_IMAGE_BYTES_INVALID');
  if (fs.existsSync(report_path)) {
    const previous = JSON.parse(fs.readFileSync(report_path, 'utf8'));
    if (previous.submit_attempted) throw Error(`SUBMISSION_ALREADY_ATTEMPTED: ${report_path}; inspect the recorded task before considering another request`);
  }
  return {
    ...config,
    duration_s: config.duration_s ?? 4,
    max_wait_ms: config.max_wait_ms ?? DEFAULT_WAIT_MS,
    poll_ms: config.poll_ms ?? DEFAULT_POLL_MS,
    subject_sha256: crypto.createHash('sha256').update(subjectBytes).digest('hex'),
    subject_bytes: fs.statSync(subject).size,
  };
}

export async function runArMotion(config, { call, now = Date.now, wait = sleep, save = persist } = {}) {
  let setup;
  try { setup = validateScenario(config); }
  catch (error) {
    const file = config?.report_path;
    if (typeof file === 'string' && path.isAbsolute(file) && !fs.existsSync(file)) {
      save(file, { name: 'windows-ar-motion-recheck', status: 'configuration_error', error: String(error?.message || error), submit_attempted: false, finished: new Date(now()).toISOString() });
    }
    throw error;
  }
  if (typeof call !== 'function') throw Error('TOOL_CALL_REQUIRED');
  const report = {
    name: 'windows-ar-motion-recheck',
    started: new Date(now()).toISOString(),
    status: 'preflight',
    project_path: setup.project_path,
    subject: setup.subject,
    subject_bytes: setup.subject_bytes,
    subject_sha256: setup.subject_sha256,
    submit_attempted: false,
    import_attempted: false,
    history: [],
  };
  const write = () => save(setup.report_path, report);
  let instanceId;
  let otherWindows;
  write();
  try {
    const before = jsonResult(await call('ext_status', {}), 'ext_status');
    if (!Array.isArray(before.windows) || before.windows.length > 1) throw Error('WINDOW_SLOT_NOT_FREE: close only disposable extra windows first');
    if (before.windows.some((window) => samePath(window.project_path, setup.project_path))) throw Error('FIXTURE_ALREADY_OPEN: use a fresh project window');
    otherWindows = before.windows.map((window) => ({ pid: window.pid, project_path: window.project_path, unsaved_changes: window.unsaved_changes }));
    const opened = jsonResult(await call('project_open', { path: setup.project_path }), 'project_open');
    if (opened.already_open || !opened.instance_id || !samePath(opened.project_path, setup.project_path)) throw Error('FRESH_FIXTURE_WINDOW_NOT_CONFIRMED');
    instanceId = String(opened.instance_id);
    report.instance_id = instanceId;
    write();

    const preflight = await call('ar_video', { action: 'tasks', instance_id: instanceId, offset: 0, count: 1 });
    if (preflight?.isError && contentText(preflight).includes('AR_VIDEO_MANAGER_CLOSED')) {
      report.status = 'blocked_manager';
      report.manager_error = contentText(preflight);
      return report;
    }
    const available = jsonResult(preflight, 'ar_video tasks');
    report.limits = available.limits;
    if (!available.limits || setup.duration_s < available.limits.min_duration_s || setup.duration_s > available.limits.max_duration_s) throw Error('DURATION_OUTSIDE_LIVE_LIMITS');
    report.status = 'manager_ready';
    write();

    // The tool has no request_id. Persist this claim before sending POST; after an uncertain response,
    // a rerun must inspect the editor's task history instead of submitting again.
    report.submit_attempted = true;
    report.status = 'submitting';
    write();
    const submitted = jsonResult(await call('ar_video', {
      action: 'submit', instance_id: instanceId, subject: setup.subject, mode: 'motion', prompt: setup.prompt.trim(),
      duration_s: setup.duration_s, shadow: setup.shadow ?? false,
    }), 'ar_video submit');
    if (typeof submitted.task_id !== 'string' || !submitted.task_id) throw Error('AR_SUBMIT_WITHOUT_TASK_ID');
    report.task_id = submitted.task_id;
    report.submit_receipt = submitted;
    report.status = 'polling';
    write();

    const deadline = now() + setup.max_wait_ms;
    for (;;) {
      const state = jsonResult(await call('ar_video', { action: 'tasks', instance_id: instanceId, task_id: report.task_id, wait_s: 0 }), 'ar_video task');
      if (state.task_id !== report.task_id || typeof state.status !== 'string') throw Error('AR_TASK_IDENTITY_MISMATCH');
      report.history.push({ at: new Date(now()).toISOString(), status: state.status, stage: state.stage ?? null, failure: state.failure ?? null });
      report.latest = state;
      write();
      if (state.status === 'failed' || state.status === 'cancelled') {
        report.status = 'cloud_failed';
        return report;
      }
      if (state.status === 'succeeded') {
        if (typeof state.preview_image_file !== 'string' || !fs.existsSync(state.preview_image_file) || fs.statSync(state.preview_image_file).size === 0) throw Error('AR_PREVIEW_NOT_AVAILABLE');
        report.preview_image_file = state.preview_image_file;
        break;
      }
      if (now() >= deadline) {
        report.status = 'poll_timeout';
        return report;
      }
      await wait(setup.poll_ms);
    }

    report.import_attempted = true;
    report.status = 'importing';
    write();
    const imported = jsonResult(await call('ar_video', { action: 'import', instance_id: instanceId, task_id: report.task_id }), 'ar_video import');
    if (!Array.isArray(imported.added_objects) || !imported.added_objects.length) throw Error('AR_IMPORT_WITHOUT_OBJECT');
    report.import_receipt = imported;
    const saved = jsonResult(await call('save_project', { instance_id: instanceId, path: setup.project_path, intention: '保存 AR motion 一次性测试工程' }), 'save_project');
    if (saved.save_status !== 'succeeded') throw Error(`AR_FIXTURE_SAVE_FAILED: ${JSON.stringify(saved)}`);
    report.status = 'imported';
    return report;
  } catch (error) {
    report.error = String(error?.message || error);
    report.status = report.import_attempted ? 'import_unknown' : report.submit_attempted ? 'submit_or_poll_error' : 'preflight_error';
    return report;
  } finally {
    if (instanceId && ['blocked_manager', 'cloud_failed', 'imported'].includes(report.status)) {
      try {
        const current = jsonResult(await call('ext_status', {}), 'ext_status cleanup');
        const fixture = current.windows?.find((window) => String(window.instance_id) === instanceId);
        if (!fixture || !samePath(fixture.project_path, setup.project_path) || fixture.unsaved_changes !== false) throw Error('FIXTURE_NOT_SAFE_TO_CLOSE');
        const closed = jsonResult(await call('project_close', { instance_id: instanceId }), 'project_close');
        if (closed.closed !== true || closed.discarded_changes !== false) throw Error('FIXTURE_CLOSE_NOT_CONFIRMED');
        report.cleanup = { closed: true, discarded_changes: false };
      } catch (error) {
        report.cleanup = { closed: false, error: String(error?.message || error) };
      }
    } else if (instanceId) report.cleanup = { closed: false, reason: 'task or import outcome uncertain; fixture kept open' };
    if (otherWindows) {
      try {
        const after = jsonResult(await call('ext_status', {}), 'ext_status final');
        for (const before of otherWindows) {
          const current = after.windows?.find((window) => window.pid === before.pid);
          if (!current || !samePath(current.project_path, before.project_path) || current.unsaved_changes !== before.unsaved_changes) throw Error(`OTHER_WINDOW_CHANGED: ${before.pid}`);
        }
      } catch (error) {
        report.other_windows_error = String(error?.message || error);
      }
    }
    report.success = report.status === 'imported' && report.cleanup?.closed === true && !report.other_windows_error;
    report.finished = new Date(now()).toISOString();
    write();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (process.platform !== 'win32') throw Error('WINDOWS_REQUIRED');
  if (!file || !path.isAbsolute(file)) throw Error('ABSOLUTE_SCENARIO_JSON_REQUIRED');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const client = new Client({ name: 'windows-ar-motion-recheck', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } }));
    const report = await runArMotion(config, { call: (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: name === 'ar_video' && args.action === 'submit' ? 600_000 : 180_000 }) });
    console.log(JSON.stringify({ report_path: config.report_path, status: report.status, task_id: report.task_id ?? null, success: report.success }));
    if (!report.success) process.exitCode = 1;
  } finally {
    await client.close().catch(() => {});
  }
}
