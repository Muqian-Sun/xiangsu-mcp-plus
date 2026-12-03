// Create one marked, saved Windows test project without touching the existing editor window.
// node scripts/windows-fixture-prepare.mjs C:\\absolute\\scenario.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import platform from '../src/platform/shared.mjs';

export const ROOT_MARKER = '.xiangsu-windows-fixture-root';
export const ROOT_MARKER_CONTENT = 'xiangsu-windows-fixture-root:v1\n';
const purposes = {
  script_log: { marker: '.xiangsu-windows-script-log-fixture', leave_open: true, content: () => 'xiangsu-windows-script-log-fixture:v1\n' },
  ar_motion: { marker: '.xiangsu-ar-motion-test.json', leave_open: false, content: (id) => JSON.stringify({ purpose: 'xiangsu-windows-ar-motion-recheck', project_id: id }) },
  model_video: { marker: '.xiangsu-windows-model-video-fixture', leave_open: false, content: (id) => JSON.stringify({ purpose: 'xiangsu-windows-model-video-fixture:v1', project_id: id }) },
  ai: { marker: '.xiangsu-windows-ai-fixture.json', leave_open: true, content: (id) => JSON.stringify({ purpose: 'xiangsu-windows-ai-recheck', project_id: id }) },
  switch: { marker: '.xiangsu-mcp-plus-disposable-switch', leave_open: false, content: () => 'xiangsu-project-switch-test-v1\n' },
};
const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && platform.pathIdentity(a, { platform: 'win32' }) === platform.pathIdentity(b, { platform: 'win32' });
const under = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
const canonicalFile = (file, io) => path.join(io.realpathSync.native(path.dirname(file)), path.basename(file));

function requireCondition(value, code) { if (!value) throw Error(code); }
function writeReport(file, report, io = fs) {
  io.mkdirSync(path.dirname(file), { recursive: true });
  const pending = `${file}.pending`;
  io.writeFileSync(pending, JSON.stringify(report, null, 2));
  io.renameSync(pending, file);
}

export function validateFixtureConfig(config, { hostPlatform = process.platform, io = fs } = {}) {
  requireCondition(hostPlatform === 'win32', 'WINDOWS_REQUIRED');
  requireCondition(config && typeof config === 'object' && !Array.isArray(config), 'SCENARIO_OBJECT_REQUIRED');
  requireCondition(Object.hasOwn(purposes, config.purpose), 'UNKNOWN_FIXTURE_PURPOSE');
  const purpose = purposes[config.purpose];
  requireCondition(config.leave_open === purpose.leave_open, 'PURPOSE_LEAVE_OPEN_MISMATCH');
  requireCondition(typeof config.project_root === 'string' && path.isAbsolute(config.project_root), 'ABSOLUTE_PROJECT_ROOT_REQUIRED');
  const rootInfo = io.lstatSync(config.project_root);
  requireCondition(rootInfo.isDirectory() && !rootInfo.isSymbolicLink(), 'PROJECT_ROOT_DIRECTORY_REQUIRED');
  requireCondition(io.readFileSync(path.join(config.project_root, ROOT_MARKER), 'utf8') === ROOT_MARKER_CONTENT, 'PROJECT_ROOT_MARKER_MISMATCH');
  requireCondition(typeof config.report_path === 'string' && path.isAbsolute(config.report_path) && path.extname(config.report_path).toLowerCase() === '.json', 'ABSOLUTE_REPORT_JSON_REQUIRED');
  const root = io.realpathSync.native(config.project_root);
  for (let folder = root;; folder = path.dirname(folder)) {
    requireCondition(!io.existsSync(path.join(folder, 'effect.dyehpj')), 'PROJECT_ROOT_INSIDE_PROJECT');
    if (path.dirname(folder) === folder) break;
  }
  requireCondition(under(root, canonicalFile(config.report_path, io)), 'REPORT_OUTSIDE_DISPOSABLE_ROOT');
  requireCondition(!io.existsSync(config.report_path), 'REPORT_ALREADY_EXISTS');
  return purpose;
}

function parseTool(response, name) {
  requireCondition(response && !response.isError, `${name.toUpperCase()}_FAILED: ${response?.content?.[0]?.text || 'no response'}`);
  const text = response.content?.filter((item) => item.type === 'text');
  requireCondition(text?.length === 1, `${name.toUpperCase()}_TEXT_RESPONSE_REQUIRED`);
  let value;
  try { value = JSON.parse(text[0].text); }
  catch { throw Error(`${name.toUpperCase()}_BAD_JSON`); }
  requireCondition(value && typeof value === 'object' && !Array.isArray(value), `${name.toUpperCase()}_OBJECT_RESPONSE_REQUIRED`);
  return value;
}

async function connect() {
  const client = new Client({ name: 'windows-fixture-prepare', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } }));
  return client;
}

export async function prepareFixture(config, { hostPlatform = process.platform, connectClient = connect, io = fs, now = Date.now } = {}) {
  let purpose;
  try { purpose = validateFixtureConfig(config, { hostPlatform, io }); }
  catch (error) {
    let safeReport = false;
    try {
      const root = io.realpathSync.native(config.project_root);
      safeReport = io.readFileSync(path.join(root, ROOT_MARKER), 'utf8') === ROOT_MARKER_CONTENT &&
        under(root, canonicalFile(config.report_path, io)) && !io.existsSync(config.report_path);
      for (let folder = root; safeReport; folder = path.dirname(folder)) {
        if (io.existsSync(path.join(folder, 'effect.dyehpj'))) safeReport = false;
        if (path.dirname(folder) === folder) break;
      }
    } catch { safeReport = false; }
    if (safeReport) {
      writeReport(config.report_path, { passed: false, error: error.message, phase: 'configuration', finished: new Date(now()).toISOString() }, io);
    }
    throw error;
  }
  const report = { purpose: config.purpose, leave_open: config.leave_open, started: new Date(now()).toISOString(), passed: false, steps: [], calls: [] };
  const save = () => writeReport(config.report_path, report, io);
  const step = async (name, fn) => {
    const row = { name, status: 'running' }; report.steps.push(row); save();
    try { row.detail = await fn(); row.status = 'passed'; return row.detail; }
    catch (error) { row.status = 'failed'; row.error = error.message; throw error; }
    finally { save(); }
  };
  let client, original, fixturePath, fixtureId;
  save();
  try {
    client = await connectClient();
    // Picked 180 s client budget for opening/saving an editor window; this is not a native editor timeout.
    const call = async (name, args, timeout = 180000) => {
      const response = await client.callTool({ name, arguments: args }, undefined, { timeout });
      report.calls.push({ name, args, isError: !!response?.isError, content: response?.content }); save();
      return parseTool(response, name);
    };
    const status = () => call('ext_status', {});
    const originalMatches = (value) => value.windows?.filter((w) => w.pid === original.pid && String(w.instance_id) === original.instance_id && samePath(w.project_path, original.project_path));
    const checkOriginal = (value) => requireCondition(originalMatches(value)?.length === 1 && originalMatches(value)[0].unsaved_changes === original.unsaved_changes, 'ORIGINAL_WINDOW_CHANGED');

    original = await step('original-preflight', async () => {
      const value = await status();
      requireCondition(value.official?.connected === true && Array.isArray(value.windows) && value.windows.length === 1, 'ONE_EXISTING_WINDOW_REQUIRED');
      const win = value.windows[0];
      requireCondition(Number.isSafeInteger(win.pid) && win.pid > 0 && typeof win.instance_id === 'string' && win.instance_id && typeof win.project_path === 'string' && win.project_path && typeof win.unsaved_changes === 'boolean', 'ORIGINAL_WINDOW_STATE_INVALID');
      requireCondition(win.self_check?.ok === true, 'ORIGINAL_PLUGIN_UNHEALTHY');
      requireCondition(!samePath(win.project_path, config.project_root), 'PROJECT_ROOT_IS_OPEN_PROJECT');
      return { pid: win.pid, instance_id: win.instance_id, project_path: win.project_path, unsaved_changes: win.unsaved_changes };
    });
    fixturePath = io.mkdtempSync(path.join(config.project_root, `xs-${config.purpose}-`));
    report.fixture_path = fixturePath; save();
    await step('create-project', async () => {
      const value = await call('project_new', { path: fixturePath });
      requireCondition(value.already_open !== true && Number.isSafeInteger(value.pid) && value.pid > 0 && typeof value.instance_id === 'string' && value.instance_id && value.instance_id !== original.instance_id && samePath(value.project_path, fixturePath), 'FIXTURE_CREATE_IDENTITY_MISMATCH');
      fixtureId = value.instance_id;
      report.fixture_instance_id = fixtureId; save();
      const info = JSON.parse(io.readFileSync(path.join(fixturePath, 'effect.dyehpj'), 'utf8'));
      requireCondition(typeof info.projectID === 'string' && info.projectID, 'FIXTURE_PROJECT_ID_MISSING');
      report.fixture_project_id = info.projectID; save();
      return { pid: value.pid, instance_id: fixtureId, project_path: value.project_path, project_id: info.projectID };
    });
    await step('write-marker', async () => {
      const marker = path.join(fixturePath, purpose.marker);
      requireCondition(!io.existsSync(marker), 'FIXTURE_MARKER_ALREADY_PRESENT');
      const content = purpose.content(report.fixture_project_id);
      io.writeFileSync(marker, content, { flag: 'wx' });
      requireCondition(io.readFileSync(marker, 'utf8') === content, 'FIXTURE_MARKER_WRITE_FAILED');
      return { marker, bytes: Buffer.byteLength(content) };
    });
    await step('save-fixture', async () => {
      // Windows 10.0.0 live Save As once answered succeeded while the window stayed dirty;
      // the second in-place save cleared it. Stop after that observed recovery path.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const saved = await call('save_project', { instance_id: fixtureId, path: fixturePath, intention: '保存一次性 Windows 验收工程' });
        requireCondition(saved.save_status === 'succeeded', 'FIXTURE_SAVE_FAILED');
        const value = await status();
        checkOriginal(value);
        const hits = value.windows?.filter((w) => String(w.instance_id) === fixtureId && samePath(w.project_path, fixturePath));
        requireCondition(hits?.length === 1, 'FIXTURE_WINDOW_NOT_UNIQUE');
        if (hits[0].unsaved_changes === false) return { saves: attempt, unsaved_changes: false };
      }
      throw Error('FIXTURE_STILL_UNSAVED_AFTER_TWO_SAVES');
    });
    if (!config.leave_open) await step('close-fixture', async () => {
      const before = await status(); checkOriginal(before);
      const hits = before.windows?.filter((w) => String(w.instance_id) === fixtureId && samePath(w.project_path, fixturePath));
      requireCondition(hits?.length === 1 && hits[0].unsaved_changes === false, 'FIXTURE_NOT_SAFE_TO_CLOSE');
      const closed = await call('project_close', { instance_id: fixtureId, discard_changes: false });
      requireCondition(closed.closed === true && closed.discarded_changes === false && samePath(closed.project_path, fixturePath), 'FIXTURE_CLOSE_NOT_CONFIRMED');
      return closed;
    });
    const final = await step('verify-final-state', async () => {
      const value = await status(); checkOriginal(value);
      const hits = value.windows?.filter((w) => String(w.instance_id) === fixtureId && samePath(w.project_path, fixturePath));
      requireCondition(config.leave_open ? hits?.length === 1 && hits[0].unsaved_changes === false : hits?.length === 0, 'FIXTURE_FINAL_WINDOW_STATE_MISMATCH');
      return { original_unchanged: true, fixture_open: config.leave_open };
    });
    report.passed = final.original_unchanged;
  } catch (error) { report.error = error.message; }
  finally {
    if (client) {
      try { await client.close(); }
      catch (error) { report.client_close_error = error.message; report.passed = false; }
    }
    report.finished = new Date(now()).toISOString(); save();
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file || !path.isAbsolute(file)) throw Error('ABSOLUTE_SCENARIO_JSON_REQUIRED');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const report = await prepareFixture(config);
  console.log(JSON.stringify({ passed: report.passed, fixture_path: report.fixture_path ?? null, instance_id: report.fixture_instance_id ?? null, report_path: config.report_path, error: report.error ?? null }));
  if (!report.passed) process.exitCode = 1;
}
