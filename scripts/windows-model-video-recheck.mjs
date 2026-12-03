// Windows 10.0.0 video-to-3D acceptance. A reviewed new video gets one cloud submit.
// First run without reviewed_video_sha256 to produce a six-frame contact sheet; use a NEW
// output directory and that digest for submit. Resume the same output directory to poll or
// explicitly confirm a visible subject. Never re-submit after an uncertain response.
// Scenario JSON: {project_path, instance_id, video_path, out_dir,
//   prior_failed_sha256?, reviewed_video_sha256?, resume?, confirm_subject?,
//   confirmed_task_id?, subject_description?, result_id?, poll_budget_ms?}.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { probeVideo, videoContactSheet } from '../src/mediainfo.mjs';
import platformPaths from '../src/platform/shared.mjs';

const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
export const MODEL_VIDEO_MARKER = '.xiangsu-windows-model-video-fixture';
export const MODEL_VIDEO_MARKER_PURPOSE = 'xiangsu-windows-model-video-fixture:v1';
// From the editor 10.0.0 AI3DGeneration skill's video-model input contract. Live native
// validation remains the authority; these checks only prevent known-invalid paid submits.
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 120;
const MAX_VIDEO_SIDE = 4000;
// Picked operational limit. The accepted cloud task remains queryable after this script exits.
const DEFAULT_POLL_BUDGET_MS = 20 * 60 * 1000;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => platformPaths.pathIdentity(a, { platform: 'win32' }) === platformPaths.pathIdentity(b, { platform: 'win32' });

function need(condition, code) { if (!condition) throw Error(code); }
function atomicJson(file, value, io = fs) {
  const tmp = `${file}.pending`;
  io.writeFileSync(tmp, JSON.stringify(value, null, 2));
  io.renameSync(tmp, file);
}
function summary(data) {
  return { task_id: data?.task_id ?? null, profile_id: data?.profile_id ?? null,
    status: data?.status ?? null, stage: data?.stage ?? null, result_ids: data?.result_ids ?? [],
    can_preview: data?.can_preview ?? false, can_import: data?.can_import ?? false,
    project_persistent_id: data?.project_persistent_id ?? null,
    error: data?.error ? { code: data.error.code ?? null, message: data.error.message ?? null, retryable: data.error.retryable ?? null } : null,
    subject_preview: data?.subject_preview ?? null, poll_after_ms: data?.poll_after_ms ?? null };
}
function projectIdentity(projectPath, io = fs) {
  need(typeof projectPath === 'string' && path.isAbsolute(projectPath), 'ABSOLUTE_PROJECT_PATH_REQUIRED');
  need(!io.lstatSync(projectPath).isSymbolicLink() && io.statSync(projectPath).isDirectory(), 'REAL_DISPOSABLE_PROJECT_REQUIRED');
  const manifest = JSON.parse(io.readFileSync(path.join(projectPath, 'effect.dyehpj'), 'utf8'));
  need(typeof manifest.projectID === 'string' && manifest.projectID.length > 0, 'PROJECT_ID_MISSING');
  const markerFile = path.join(projectPath, MODEL_VIDEO_MARKER);
  need(io.existsSync(markerFile), 'DISPOSABLE_MARKER_MISSING');
  let marker;
  try { marker = JSON.parse(io.readFileSync(markerFile, 'utf8')); }
  catch { throw Error('DISPOSABLE_MARKER_BAD_JSON'); }
  need(marker && !Array.isArray(marker) && marker.purpose === MODEL_VIDEO_MARKER_PURPOSE, 'DISPOSABLE_MARKER_PURPOSE_MISMATCH');
  need(marker.project_id === manifest.projectID, 'DISPOSABLE_MARKER_PROJECT_MISMATCH');
  return manifest.projectID;
}

export async function inspectVideo(videoPath, { io = fs, probe = probeVideo, contactSheet = videoContactSheet } = {}) {
  need(typeof videoPath === 'string' && path.isAbsolute(videoPath), 'ABSOLUTE_VIDEO_PATH_REQUIRED');
  need(!io.lstatSync(videoPath).isSymbolicLink() && io.statSync(videoPath).isFile(), 'REGULAR_VIDEO_REQUIRED');
  need(['.mp4', '.mov'].includes(path.extname(videoPath).toLowerCase()), 'MODEL_VIDEO_FORMAT_UNSUPPORTED');
  const bytes = io.statSync(videoPath).size;
  need(bytes > 0 && bytes <= MAX_VIDEO_BYTES, `MODEL_VIDEO_BYTES_INVALID: ${bytes}`);
  const meta = await probe(videoPath);
  need(meta && meta.duration_s > 0 && meta.duration_s <= MAX_VIDEO_SECONDS, `MODEL_VIDEO_DURATION_INVALID: ${meta?.duration_s}`);
  need(meta.width > 0 && meta.width <= MAX_VIDEO_SIDE && meta.height > 0 && meta.height <= MAX_VIDEO_SIDE, 'MODEL_VIDEO_DIMENSIONS_INVALID');
  const digest = sha256(io.readFileSync(videoPath));
  const sheet = await contactSheet(videoPath);
  need(Buffer.isBuffer(sheet?.png) && sheet.png.length > 0 && Array.isArray(sheet.times_s) && sheet.times_s.length === 6, 'VIDEO_CONTACT_SHEET_INVALID');
  return { sha256: digest, bytes, meta, contact_png: sheet.png, times_s: sheet.times_s };
}

export function assertModelTask(value, { taskId, projectId } = {}) {
  need(value?.ok === true && value.data && typeof value.data === 'object', 'MODEL_TASK_BAD_RESPONSE');
  const data = value.data;
  need(data.profile_id === 'model_3d' && data.project_persistent_id === projectId, 'MODEL_TASK_PROJECT_MISMATCH');
  if (taskId !== undefined) need(data.task_id === taskId, 'MODEL_TASK_ID_MISMATCH');
  need(typeof data.task_id === 'string' && data.task_id.length > 0 && typeof data.status === 'string', 'MODEL_TASK_ID_OR_STATUS_MISSING');
  return data;
}

export function assertImport(value, { projectId, resultId }) {
  need(value?.ok === true && value.data?.status === 'succeeded' && value.data.project_persistent_id === projectId, 'MODEL_IMPORT_NOT_CONFIRMED');
  need(Array.isArray(value.data.result_ids) && value.data.result_ids.length === 1 && value.data.result_ids[0] === resultId, 'MODEL_IMPORT_RESULT_MISMATCH');
  need(typeof value.data.import_id === 'string' && value.data.import_id, 'MODEL_IMPORT_ID_MISSING');
  const artifacts = value.data.import_result?.artifacts;
  need(Array.isArray(artifacts) && artifacts.length > 0 && artifacts.every((item) => item.result_id === resultId && typeof item.guid === 'string' && item.guid), 'MODEL_IMPORT_ARTIFACTS_MISSING');
  return { import_id: value.data.import_id, artifacts: artifacts.map(({ kind, guid, role }) => ({ kind, guid, role })) };
}

async function connect() {
  const client = new Client({ name: 'windows-model-video-recheck', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } }));
  return client;
}
function readTool(response, name) {
  const text = response?.content?.filter((part) => part.type === 'text');
  need(text?.length === 1, `${name.toUpperCase()}_TEXT_RESPONSE_REQUIRED`);
  let value;
  try { value = JSON.parse(text[0].text); } catch { throw Error(`${name.toUpperCase()}_BAD_JSON`); }
  need(!response.isError && value?.ok !== false, `${name.toUpperCase()}_FAILED: ${text[0].text.slice(0, 900)}`);
  return value;
}

export async function runModelVideo(config, { platform = process.platform, io = fs, probe = probeVideo,
  contactSheet = videoContactSheet, connectClient = connect, sleep = delay, now = Date.now,
  newId = crypto.randomUUID } = {}) {
  need(platform === 'win32', 'WINDOWS_REQUIRED');
  need(config && typeof config === 'object', 'SCENARIO_REQUIRED');
  need(typeof config.out_dir === 'string' && path.isAbsolute(config.out_dir), 'ABSOLUTE_OUTPUT_DIRECTORY_REQUIRED');
  need(typeof config.instance_id === 'string' && config.instance_id, 'INSTANCE_ID_REQUIRED');
  const projectId = projectIdentity(config.project_path, io);
  const outDir = config.out_dir;
  const relative = path.relative(config.project_path, outDir);
  need(relative !== '' && (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)), 'OUTPUT_INSIDE_PROJECT');
  io.mkdirSync(outDir, { recursive: true });
  const reportFile = path.join(outDir, 'report.json');
  const ledgerFile = path.join(outDir, 'attempt.json');
  need(config.resume === true || !io.existsSync(reportFile), 'OUTPUT_ALREADY_USED');
  if (config.resume === true) need(io.existsSync(reportFile) && io.existsSync(ledgerFile), 'RESUME_EVIDENCE_MISSING');
  const previous = config.resume === true ? JSON.parse(io.readFileSync(reportFile, 'utf8')) : null;
  const report = { started: new Date(now()).toISOString(), status: 'running', success: false,
    project_path: config.project_path, instance_id: config.instance_id, project_id: projectId,
    video_path: config.video_path, stages: [], task: null,
    ...(previous ? { previous: { status: previous.status, task: previous.task, finished: previous.finished } } : {}) };
  const save = () => atomicJson(reportFile, report, io);
  const stage = async (name, fn) => {
    const row = { name, status: 'running' }; report.stages.push(row); save();
    try { row.detail = await fn(); row.status = 'passed'; save(); return row.detail; }
    catch (error) { row.status = 'failed'; row.error = error.message; save(); throw error; }
  };
  let client;
  let ledger;
  save();
  try {
    const video = await stage('video-preflight', async () => {
      const checked = await inspectVideo(config.video_path, { io, probe, contactSheet });
      if (config.prior_failed_sha256) need(checked.sha256 !== config.prior_failed_sha256, 'PREVIOUSLY_FAILED_VIDEO_REUSED');
      io.writeFileSync(path.join(outDir, 'video-contact.png'), checked.contact_png);
      report.video = { sha256: checked.sha256, bytes: checked.bytes, meta: checked.meta, contact_file: path.join(outDir, 'video-contact.png'), times_s: checked.times_s };
      return report.video;
    });
    if (!config.reviewed_video_sha256) {
      report.status = 'awaiting_video_review'; report.phase_complete = true;
      return report;
    }
    need(config.reviewed_video_sha256 === video.sha256, 'REVIEWED_VIDEO_SHA_MISMATCH');
    client = await connectClient();
    const call = async (name, args, timeout = 300000) => {
      const response = await client.callTool({ name, arguments: args }, undefined, { timeout });
      return readTool(response, name);
    };
    await stage('editor-preflight', async () => {
      const status = await call('ext_status', {});
      need(status.official?.connected === true, 'OFFICIAL_MCP_UNAVAILABLE');
      const matches = status.windows?.filter((w) => String(w.instance_id) === config.instance_id && samePath(w.project_path, config.project_path));
      need(matches?.length === 1 && matches[0].unsaved_changes === false && matches[0].self_check?.ok === true, 'DISPOSABLE_WINDOW_NOT_CLEAN_AND_UNIQUE');
      return { pid: matches[0].pid, other_windows: status.windows.length - 1 };
    });
    await stage('live-model-capabilities', async () => {
      const capabilities = await call('editor_capabilities', { instance_id: config.instance_id, ai_profile: 'model_3d', ai_query: 'profiles' });
      need(capabilities.profile_id === 'model_3d' && capabilities.parameters?.reference_mode?.includes('video'), 'MODEL_VIDEO_NOT_AVAILABLE');
      return { reference_mode: capabilities.parameters.reference_mode, video_requires_subject_confirmation: capabilities.video_requires_subject_confirmation ?? null };
    });
    if (config.resume === true) {
      ledger = JSON.parse(io.readFileSync(ledgerFile, 'utf8'));
      need(ledger.video_sha256 === video.sha256 && ledger.project_id === projectId && ledger.instance_id === config.instance_id, 'ATTEMPT_IDENTITY_MISMATCH');
      need(typeof ledger.task_id === 'string' && ledger.task_id, 'SUBMISSION_OUTCOME_UNCERTAIN');
    } else {
      need(!io.existsSync(ledgerFile), 'ATTEMPT_ALREADY_EXISTS');
      ledger = { instance_id: config.instance_id, project_id: projectId, video_sha256: video.sha256,
        request_id: `xs-video-model-${newId()}`, task_id: null, state: 'prepared', created: new Date(now()).toISOString() };
      io.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2), { flag: 'wx' });
      await stage('submit-once', async () => {
        const accepted = assertModelTask(await call('dyeh_ai_assets_tools', {
          instance_id: config.instance_id, operation: 'dyeh_effect_generation',
          params: { action: 'generate', request_id: ledger.request_id, profile_id: 'model_3d',
            project_persistent_id: projectId, import_policy: 'manual',
            inputs: { reference_path: config.video_path }, parameters: { reference_mode: 'video' } },
          intention: '只向一次性工程提交一份已审阅的新视频进行 3D 建模',
        }), { projectId });
        ledger.task_id = accepted.task_id; ledger.state = 'accepted'; atomicJson(ledgerFile, ledger, io);
        report.task = summary(accepted);
        return { task_id: ledger.task_id, request_id: ledger.request_id };
      });
    }
    const budget = Number.isSafeInteger(config.poll_budget_ms) && config.poll_budget_ms > 0 ? config.poll_budget_ms : DEFAULT_POLL_BUDGET_MS;
    const deadline = now() + budget;
    let task;
    for (;;) {
      task = await stage('poll-task', async () => assertModelTask(await call('dyeh_ai_assets_tools', {
        instance_id: config.instance_id, operation: 'get_dyeh_effect_generation',
        params: { action: 'task', task_id: ledger.task_id }, intention: '只读查询原视频建模任务状态',
      }), { taskId: ledger.task_id, projectId }));
      report.task = summary(task); save();
      if (['failed', 'succeeded', 'awaiting_subject_confirmation', 'cancelled'].includes(task.status)
        || task.stage === 'awaiting_subject_confirmation') break;
      if (now() >= deadline) { report.status = 'poll_timeout'; ledger.state = 'running'; atomicJson(ledgerFile, ledger, io); return report; }
      // poll_after_ms is an official per-task hint. The 3 s fallback and 60 s per-wait
      // ceiling are picked operational limits; neither extends the caller's total budget.
      const hint = Number.isFinite(task.poll_after_ms) && task.poll_after_ms > 0 ? task.poll_after_ms : 3000;
      await sleep(Math.min(hint, 60000, Math.max(0, deadline - now())));
    }
    if (task.status === 'failed' || task.status === 'cancelled') {
      ledger.state = task.status; atomicJson(ledgerFile, ledger, io);
      report.status = task.status === 'failed' ? 'cloud_failed' : 'cancelled';
      return report;
    }
    if (task.status === 'awaiting_subject_confirmation' || task.stage === 'awaiting_subject_confirmation') {
      need(task.subject_preview, 'SUBJECT_PREVIEW_MISSING');
      ledger.state = ledger.confirm_request_id ? 'subject_confirmation_pending' : 'awaiting_subject_review';
      atomicJson(ledgerFile, ledger, io);
      if (ledger.confirm_request_id) { report.status = 'subject_confirmation_pending'; return report; }
      if (config.confirm_subject !== true) { report.status = 'awaiting_subject_review'; return report; }
      need(config.confirmed_task_id === ledger.task_id && typeof config.subject_description === 'string' && config.subject_description.trim(), 'SUBJECT_REVIEW_REQUIRED');
      ledger.confirm_request_id = `xs-video-subject-${newId()}`; ledger.state = 'confirm_started'; atomicJson(ledgerFile, ledger, io);
      await stage('confirm-reviewed-subject-once', async () => {
        const confirmed = await call('dyeh_ai_assets_tools', { instance_id: config.instance_id,
          operation: 'dyeh_effect_generation', params: { action: 'confirm_subject', task_id: ledger.task_id, request_id: ledger.confirm_request_id },
          intention: `确认已人工核对的视频主体：${config.subject_description.trim()}` });
        need(confirmed.ok === true, 'SUBJECT_CONFIRM_NOT_ACKNOWLEDGED');
        ledger.state = 'subject_confirmed'; atomicJson(ledgerFile, ledger, io);
        return { task_id: ledger.task_id, request_id: ledger.confirm_request_id };
      });
      report.status = 'subject_confirmed_poll_again';
      return report;
    }
    need(task.status === 'succeeded' && task.can_import === true, 'MODEL_RESULT_NOT_IMPORTABLE');
    const candidates = task.result_ids;
    need(Array.isArray(candidates) && candidates.length > 0, 'MODEL_RESULT_IDS_MISSING');
    const resultId = config.result_id ?? (candidates.length === 1 ? candidates[0] : null);
    need(typeof resultId === 'string' && candidates.includes(resultId), 'MODEL_RESULT_SELECTION_REQUIRED');
    if (task.can_preview === true) {
      await stage('preview-result', async () => {
        const response = await call('dyeh_ai_assets_tools', { instance_id: config.instance_id,
          operation: 'dyeh_effect_generation', params: { action: 'open_preview', request_id: `xs-video-preview-${newId()}`, result_id: resultId },
          intention: '在测试工程预览已完成的视频建模结果' });
        need(response.ok === true && response.data?.opened === true, 'MODEL_PREVIEW_NOT_OPENED');
        return { opened: true, result_id: resultId };
      });
    }
    need(!ledger.import_request_id, 'MODEL_IMPORT_ALREADY_ATTEMPTED');
    ledger.import_request_id = `xs-video-import-${newId()}`; ledger.state = 'import_started'; atomicJson(ledgerFile, ledger, io);
    const imported = await stage('import-once', async () => assertImport(await call('dyeh_ai_assets_tools', {
      instance_id: config.instance_id, operation: 'dyeh_effect_generation',
      params: { action: 'import_results', request_id: ledger.import_request_id, result_ids: [resultId], project_persistent_id: projectId },
      intention: '仅向一次性工程导入已预览的视频建模结果',
    }), { projectId, resultId }));
    ledger.import_id = imported.import_id; ledger.state = 'imported'; atomicJson(ledgerFile, ledger, io);
    await stage('inspect-imported-artifacts', async () => {
      for (const item of imported.artifacts) {
        const found = await call('inspect', { instance_id: config.instance_id, guid: item.guid, intention: '只读核对本轮导入的资源或场景对象' });
        need(found.guid === item.guid, `MODEL_IMPORT_READBACK_MISMATCH: ${item.guid}`);
      }
      return imported;
    });
    await stage('save-disposable-project', async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const saved = await call('save_project', { instance_id: config.instance_id, path: config.project_path, intention: '保存一次性视频建模验收工程' });
        need(saved.save_status === 'succeeded', 'MODEL_FIXTURE_SAVE_FAILED');
        const status = await call('ext_status', {});
        const win = status.windows?.find((w) => String(w.instance_id) === config.instance_id && samePath(w.project_path, config.project_path));
        if (win?.unsaved_changes === false) return { unsaved_changes: false };
      }
      throw Error('MODEL_FIXTURE_STILL_UNSAVED');
    });
    report.status = 'succeeded_imported'; report.success = true;
    return report;
  } catch (error) { report.error = error.message; report.status = 'error'; return report; }
  finally {
    if (client) try { await client.close(); } catch (error) { report.client_close_error = error.message; report.success = false; }
    report.finished = new Date(now()).toISOString(); save();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const report = await runModelVideo(config);
  console.log(JSON.stringify({ status: report.status, success: report.success, report_file: path.join(config.out_dir, 'report.json'), task_id: report.task?.task_id ?? null }));
  if (!report.success && report.status !== 'awaiting_video_review') process.exitCode = 1;
}
