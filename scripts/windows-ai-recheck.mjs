// Windows 10.0.0 image AI, makeup and visual-effect acceptance on one marked test project.
// Run one family per fresh report path. Cloud and import attempts are journaled before each call.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PNG } from 'pngjs';
import { sniffImage } from '../src/images.mjs';
import platform from '../src/platform/shared.mjs';

const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const PURPOSE = 'xiangsu-windows-ai-recheck';
const PARTS = ['rest', 'pupil', 'eyepart', 'eyelash', 'lip'];
const IMAGE_ACTIONS = ['upscale', 'matting', 'remove', 'repaint'];
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && platform.pathIdentity(a, { platform: 'win32' }) === platform.pathIdentity(b, { platform: 'win32' });
const need = (condition, code) => { if (!condition) throw Error(code); };

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.pending`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function within(root, file) {
  const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(file));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function checkOutputFile(file, outDir) {
  need(typeof file === 'string' && path.isAbsolute(file) && fs.statSync(file).isFile(), 'AI_OUTPUT_FILE_MISSING');
  need(within(outDir, file), 'AI_OUTPUT_OUTSIDE_DIRECTORY');
  const bytes = fs.readFileSync(file);
  need(bytes.length > 0 && sniffImage(bytes) === 'image/png', 'AI_OUTPUT_NOT_PNG');
  let decoded;
  try { decoded = PNG.sync.read(bytes); } catch { throw Error('AI_OUTPUT_DECODE_FAILED'); }
  need(decoded.width > 0 && decoded.height > 0, 'AI_OUTPUT_EMPTY_PIXELS');
  return { file, bytes: bytes.length, sha256: sha256(bytes) };
}

export function assertMakeupImport(value, before, after, projectPath) {
  need(value?.task_id && Array.isArray(value.layers) && value.layers.length === PARTS.length, 'MAKEUP_FIVE_LAYERS_MISSING');
  need(!value.skipped_parts?.length && Array.isArray(value.added_objects) && value.added_objects.length > 0, 'MAKEUP_IMPORT_INCOMPLETE');
  need(typeof before === 'string' && typeof after === 'string' && after !== before, 'MAKEUP_SCENE_UNCHANGED');
  const found = new Set(value.layers.map((layer) => layer.part));
  need(PARTS.every((part) => found.has(part)), 'MAKEUP_PARTS_MISMATCH');
  const textures = value.layers.map((layer) => {
    need(typeof layer.object_path === 'string' && after.includes(layer.object_path.split('/').at(-1)), 'MAKEUP_LAYER_NOT_READ_BACK');
    need(typeof layer.texture === 'string', 'MAKEUP_TEXTURE_MISSING');
    const file = path.resolve(projectPath, layer.texture);
    need(within(projectPath, file) && fs.statSync(file).isFile() && fs.statSync(file).size > 0, 'MAKEUP_TEXTURE_NOT_READ_BACK');
    const bytes = fs.readFileSync(file);
    let decoded;
    try { decoded = PNG.sync.read(bytes); } catch { throw Error('MAKEUP_TEXTURE_NOT_PNG'); }
    need(decoded.width > 0 && decoded.height > 0, 'MAKEUP_TEXTURE_EMPTY_PIXELS');
    return { part: layer.part, file, bytes: bytes.length, sha256: sha256(bytes) };
  });
  return { task_id: value.task_id, parts: [...found], textures };
}

export function assertVfxImport(value, before, after, projectPath) {
  need(value?.task_id && Array.isArray(value.added_objects) && Array.isArray(value.package_folders), 'VFX_IMPORT_BAD_RECEIPT');
  need(value.added_objects.length + value.package_folders.length > 0 && typeof before === 'string' && typeof after === 'string' && after !== before, 'VFX_IMPORT_NO_CHANGE');
  for (const item of value.added_objects) need(typeof item.name === 'string' && after.includes(item.name), 'VFX_OBJECT_NOT_READ_BACK');
  const folders = value.package_folders.map((relative) => {
    const file = path.resolve(projectPath, relative);
    need(within(projectPath, file) && fs.existsSync(file), 'VFX_RESOURCE_NOT_READ_BACK');
    return relative;
  });
  return { task_id: value.task_id, objects: value.added_objects, folders };
}

function validate(config) {
  need(config && typeof config === 'object' && !Array.isArray(config), 'SCENARIO_REQUIRED');
  need(['image', 'makeup', 'vfx'].includes(config.family), 'AI_FAMILY_REQUIRED');
  for (const key of ['project_path', 'report_path']) need(typeof config[key] === 'string' && path.isAbsolute(config[key]), `ABSOLUTE_${key.toUpperCase()}_REQUIRED`);
  need(typeof config.instance_id === 'string' && config.instance_id, 'INSTANCE_ID_REQUIRED');
  need(!fs.lstatSync(config.project_path).isSymbolicLink() && fs.statSync(config.project_path).isDirectory(), 'REAL_DISPOSABLE_PROJECT_REQUIRED');
  const project = JSON.parse(fs.readFileSync(path.join(config.project_path, 'effect.dyehpj'), 'utf8'));
  need(typeof project.projectID === 'string' && project.projectID, 'PROJECT_ID_MISSING');
  const marker = JSON.parse(fs.readFileSync(path.join(config.project_path, '.xiangsu-windows-ai-fixture.json'), 'utf8'));
  need(marker.purpose === PURPOSE && marker.project_id === project.projectID, 'AI_DISPOSABLE_MARKER_MISMATCH');
  const reportDir = path.dirname(config.report_path);
  need(!samePath(reportDir, config.project_path) && !path.resolve(reportDir).startsWith(path.resolve(config.project_path) + path.sep), 'REPORT_INSIDE_PROJECT');
  need(!fs.existsSync(config.report_path) && !fs.existsSync(`${config.report_path}.ledger.json`), 'AI_REPORT_ALREADY_USED');
  if (config.family === 'image' || config.family === 'makeup') {
    need(typeof config.image_path === 'string' && path.isAbsolute(config.image_path), 'IMAGE_PATH_REQUIRED');
    const bytes = fs.readFileSync(config.image_path);
    need(bytes.length > 0 && ['image/png', 'image/jpeg'].includes(sniffImage(bytes)), 'AI_INPUT_IMAGE_INVALID');
  }
  if (config.family === 'image') {
    need(Array.isArray(config.boxes) && config.boxes.length > 0 && typeof config.repaint_prompt === 'string' && config.repaint_prompt.trim(), 'IMAGE_EDIT_REGION_AND_PROMPT_REQUIRED');
    if (config.image_actions !== undefined) {
      need(Array.isArray(config.image_actions) && config.image_actions.length > 0
        && config.image_actions.every((action) => IMAGE_ACTIONS.includes(action))
        && new Set(config.image_actions).size === config.image_actions.length, 'IMAGE_ACTIONS_INVALID');
    }
  }
  if (config.family === 'makeup') need((typeof config.task_id === 'string' && config.task_id) || config.allow_submit === true, 'MAKEUP_TASK_OR_OPT_IN_REQUIRED');
  if (config.family === 'vfx') need(config.allow_submit === true && typeof config.prompt === 'string' && config.prompt.trim() && !config.task_id && typeof config.prior_uncertain_task_id === 'string' && config.prior_uncertain_task_id, 'NEW_VFX_SUBMIT_REQUIRED');
  return project.projectID;
}

function textResult(response, name) {
  const texts = response?.content?.filter((item) => item.type === 'text') || [];
  need(texts.length === 1, `AI_TEXT_RESPONSE_REQUIRED(${name})`);
  if (response.isError) throw Error(`${name}: ${texts[0].text.slice(0, 1500)}`);
  if (name === 'scene_tree') return texts[0].text;
  let value;
  try { value = JSON.parse(texts[0].text); } catch { throw Error(`AI_JSON_RESPONSE_REQUIRED(${name})`); }
  need(value && typeof value === 'object' && !Array.isArray(value), `AI_OBJECT_RESPONSE_REQUIRED(${name})`);
  return value;
}

export async function runAiScenario(config, { platformName = process.platform, connectClient } = {}) {
  need(platformName === 'win32', 'WINDOWS_REQUIRED');
  let projectId;
  try { projectId = validate(config); }
  catch (error) {
    const file = config?.report_path;
    const projectPath = config?.project_path;
    if (typeof file === 'string' && path.isAbsolute(file) && !fs.existsSync(file)
      && !(typeof projectPath === 'string' && path.isAbsolute(projectPath) && path.resolve(file).startsWith(path.resolve(projectPath) + path.sep))) {
      writeJson(file, { family: config.family ?? null, status: 'configuration_error', success: false, error: error.message, finished: new Date().toISOString() });
    }
    throw error;
  }
  const ledgerFile = `${config.report_path}.ledger.json`;
  const report = { family: config.family, started: new Date().toISOString(), project_path: config.project_path, project_id: projectId, instance_id: config.instance_id, stages: [], success: false, attempts: [] };
  const selectedImageActions = config.family === 'image' ? config.image_actions ?? IMAGE_ACTIONS : null;
  if (selectedImageActions) {
    report.image_actions = { selected: [...selectedImageActions], skipped: IMAGE_ACTIONS.filter((action) => !selectedImageActions.includes(action)) };
    for (const action of report.image_actions.skipped) report.stages.push({ name: `image-${action}`, status: 'skipped', reason: 'not_selected' });
  }
  const save = () => writeJson(config.report_path, report);
  const claim = (name) => { need(!report.attempts.some((a) => a.name === name), `AI_ATTEMPT_ALREADY_CLAIMED(${name})`); report.attempts.push({ name, at: new Date().toISOString(), state: 'claimed' }); writeJson(ledgerFile, report.attempts); save(); };
  const stage = async (name, fn) => {
    const row = { name, status: 'running' }; report.stages.push(row); save();
    try { row.value = await fn(); row.status = 'passed'; return row.value; }
    catch (error) { row.status = 'failed'; row.error = error.message; throw error; }
    finally { save(); }
  };
  let client, original, fixture;
  save();
  try {
    client = await (connectClient ? connectClient() : (async () => { const c = new Client({ name: 'windows-ai-recheck', version: '1' }); await c.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } })); return c; })());
    const call = async (name, args, timeout = 300000) => textResult(await client.callTool({ name, arguments: args }, undefined, { timeout }), name);
    original = await stage('preflight', async () => {
      const status = await call('ext_status', {});
      need(status.official?.connected === true && Array.isArray(status.windows), 'AI_EDITOR_UNAVAILABLE');
      const matches = status.windows.filter((w) => String(w.instance_id) === config.instance_id && samePath(w.project_path, config.project_path));
      need(matches.length === 1 && matches[0].unsaved_changes === false && matches[0].self_check?.ok === true, 'AI_FIXTURE_NOT_CLEAN_AND_UNIQUE');
      fixture = matches[0];
      const other = status.windows.filter((w) => w !== fixture).map((w) => ({ pid: w.pid, project_path: w.project_path, unsaved_changes: w.unsaved_changes }));
      need(other.every((w) => typeof w.unsaved_changes === 'boolean'), 'AI_OTHER_WINDOW_STATE_UNREADABLE');
      return { pid: fixture.pid, other_windows: other };
    });
    const target = { instance_id: config.instance_id };
    const tree = () => call('scene_tree', target);
    if (config.family === 'image') {
      const operations = [
        ['upscale', { action: 'upscale' }],
        ['matting', { action: 'matting' }],
        ['remove', { action: 'repaint', boxes: config.boxes }],
        ['repaint', { action: 'repaint', boxes: config.boxes, prompt: config.repaint_prompt }],
      ];
      for (const [label, params] of operations.filter(([label]) => selectedImageActions.includes(label))) await stage(`image-${label}`, async () => {
        claim(label);
        const outDir = path.join(path.dirname(config.report_path), `image-${label}`);
        fs.mkdirSync(outDir, { recursive: true });
        const value = await call('image_ai_edit', { ...target, image_path: config.image_path, out_dir: outDir, ...params }, 600000);
        const paths = value.file ? [value.file] : Object.values(value.files || {});
        need(paths.length > 0, `AI_OUTPUT_MISSING(${label})`);
        return { ...value, files: paths.map((file) => checkOutputFile(file, outDir)) };
      });
    } else if (config.family === 'makeup') {
      let taskId = config.task_id;
      if (!taskId) taskId = await stage('makeup-submit', async () => {
        claim('makeup-submit');
        const value = await call('ai_makeup', { ...target, action: 'submit', image_path: config.image_path, wait_s: 0 }, 600000);
        need(typeof value.task_id === 'string' && value.task_id, 'MAKEUP_SUBMIT_NO_TASK');
        return value.task_id;
      });
      const task = await stage('makeup-terminal', async () => {
        const deadline = Date.now() + 15 * 60_000;
        for (;;) {
          const value = await call('ai_makeup', { ...target, action: 'tasks', task_id: taskId, wait_s: 30 }, 180000);
          need(value.task_id === taskId, 'MAKEUP_TASK_IDENTITY_MISMATCH');
          need(['running', 'finished', 'failed', 'discarded'].includes(value.status), 'MAKEUP_UNKNOWN_STATUS');
          if (value.status !== 'running') return value;
          if (Date.now() >= deadline) throw Error('MAKEUP_POLL_TIMEOUT');
        }
      });
      need(task.status === 'finished' && Array.isArray(task.parts) && PARTS.every((part) => task.parts.some((p) => p.part === part && p.image_ref)), 'MAKEUP_FIVE_PART_TASK_NOT_READY');
      if (task.preview_file) need(fs.statSync(task.preview_file).size > 0, 'MAKEUP_PREVIEW_EMPTY');
      const before = await stage('makeup-scene-before', tree);
      need(!before.includes('AI 美妆_'), 'MAKEUP_ALREADY_IN_FIXTURE');
      await stage('makeup-import', async () => {
        claim('makeup-import');
        const value = await call('ai_makeup', { ...target, action: 'import', task_id: taskId, parts: PARTS }, 600000);
        need(value.task_id === taskId, 'MAKEUP_IMPORT_TASK_MISMATCH');
        const after = await tree();
        return assertMakeupImport(value, before, after, config.project_path);
      });
    } else {
      const before = await stage('vfx-scene-before', tree);
      const taskId = await stage('vfx-submit', async () => {
        claim('vfx-submit');
        const value = await call('ai_vfx', { ...target, action: 'submit', prompt: config.prompt, duration_s: config.duration_s ?? 5 }, 600000);
        need(typeof value.task_id === 'string' && value.task_id && value.task_id !== config.prior_uncertain_task_id, 'NEW_VFX_TASK_ID_REQUIRED');
        return value.task_id;
      });
      const task = await stage('vfx-terminal', async () => {
        const deadline = Date.now() + 15 * 60_000;
        for (;;) {
          const value = await call('ai_vfx', { ...target, action: 'tasks', task_id: taskId, wait_s: 30 }, 180000);
          need(value.task_id === taskId, 'VFX_TASK_IDENTITY_MISMATCH');
          if (['succeeded', 'failed', 'audit_failed'].includes(value.status)) return value;
          if (Date.now() >= deadline) throw Error('VFX_POLL_TIMEOUT');
        }
      });
      need(task.status === 'succeeded' && typeof task.preview_image_file === 'string' && fs.statSync(task.preview_image_file).size > 0, 'VFX_RESULT_NOT_PREVIEWABLE');
      await stage('vfx-import', async () => {
        claim('vfx-import');
        const value = await call('ai_vfx', { ...target, action: 'import', task_id: taskId }, 600000);
        need(value.task_id === taskId, 'VFX_IMPORT_TASK_MISMATCH');
        const after = await tree();
        return assertVfxImport(value, before, after, config.project_path);
      });
    }
    await stage('save-fixture', async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const saved = await call('save_project', { ...target, path: config.project_path, intention: '保存一次性 AI 验收工程' });
        need(saved.save_status === 'succeeded', 'AI_FIXTURE_SAVE_FAILED');
        const status = await call('ext_status', {});
        const win = status.windows?.find((w) => String(w.instance_id) === config.instance_id && samePath(w.project_path, config.project_path));
        if (win?.unsaved_changes === false) return { unsaved_changes: false };
      }
      throw Error('AI_FIXTURE_STILL_UNSAVED');
    });
    await stage('close-fixture', async () => {
      const closed = await call('project_close', { ...target, discard_changes: false });
      need(closed.closed === true && closed.discarded_changes === false && samePath(closed.project_path, config.project_path), 'AI_FIXTURE_CLOSE_UNCONFIRMED');
      return { closed: true };
    });
    await stage('verify-original', async () => {
      const status = await call('ext_status', {});
      for (const before of original.other_windows) {
        const after = status.windows?.find((w) => w.pid === before.pid);
        need(after && samePath(after.project_path, before.project_path) && after.unsaved_changes === before.unsaved_changes, 'AI_OTHER_WINDOW_CHANGED');
      }
      return { other_windows: original.other_windows.length };
    });
    report.success = true;
  } catch (error) { report.error = error.message; }
  finally {
    if (client) await client.close().catch((error) => { report.client_close_error = error.message; report.success = false; });
    report.finished = new Date().toISOString();
    save();
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const scenario = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const report = await runAiScenario(scenario);
  console.log(JSON.stringify({ report_path: scenario.report_path, family: scenario.family, success: report.success, error: report.error ?? null }));
  if (!report.success) process.exitCode = 1;
}
