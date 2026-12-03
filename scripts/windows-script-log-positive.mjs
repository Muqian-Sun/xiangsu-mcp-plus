// Live Windows 10.0.0 check for a user script's actual log output.
// Operates only on an already-open disposable project with an explicit marker file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import platform from '../src/platform/shared.mjs';

export const FIXTURE_MARKER = '.xiangsu-windows-script-log-fixture';
export const FIXTURE_CONTENT = 'xiangsu-windows-script-log-fixture:v1\n';
const SCRIPT_NAME = 'XSLogRuntimeProbe';
const HOST_NAME = 'XSLogRuntimeHost';
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => platform.pathIdentity(a, { platform: 'win32' }) === platform.pathIdentity(b, { platform: 'win32' });

export function assertDisposableFixture(projectPath, io = fs) {
  if (!path.isAbsolute(projectPath) || !io.statSync(projectPath).isDirectory()) throw Error('DISPOSABLE_PROJECT_REQUIRED');
  const marker = path.join(projectPath, FIXTURE_MARKER);
  if (io.readFileSync(marker, 'utf8') !== FIXTURE_CONTENT) throw Error('DISPOSABLE_MARKER_MISMATCH');
  const manifest = JSON.parse(io.readFileSync(path.join(projectPath, 'effect.dyehpj'), 'utf8'));
  if (typeof manifest.projectID !== 'string' || !manifest.projectID) throw Error('FIXTURE_PROJECT_ID_MISSING');
  return manifest.projectID;
}

export function assertAttachedScript(receipt) {
  if (receipt.isError || receipt.value?.success !== true || receipt.value?.executed !== 1) throw Error('SCRIPT_CREATE_NOT_APPLIED');
  const row = receipt.value.results?.[0];
  const result = row?.result;
  if (row?.command_type !== 'add_script' || row.status !== 'success' || result?.compiled !== true || result.class_name !== SCRIPT_NAME) throw Error('SCRIPT_CREATE_NOT_COMPILED');
  if (result.attach_error || typeof result.script_component_guid !== 'string' || !result.script_component_guid) throw Error(`SCRIPT_NOT_ATTACHED: ${result.attach_error || 'no script_component_guid'}`);
  if (typeof result.guid !== 'string' || !result.guid || typeof result.asset_path !== 'string' || !result.asset_path) throw Error('SCRIPT_RESOURCE_NOT_IDENTIFIED');
  return { guid: result.guid, asset_path: result.asset_path, component_guid: result.script_component_guid };
}

function evidenceLogs(file, outDir, io = fs) {
  const resolved = path.resolve(file);
  if (!path.isAbsolute(file) || !resolved.startsWith(path.resolve(outDir) + path.sep)) throw Error('PLAYTHROUGH_EVIDENCE_OUTSIDE_OUTPUT');
  const evidence = JSON.parse(io.readFileSync(resolved, 'utf8'));
  if (!Array.isArray(evidence.logs) || !Array.isArray(evidence.results) || !Array.isArray(evidence.results[0]?.logs)) throw Error('PLAYTHROUGH_EVIDENCE_INVALID');
  return evidence.results[0].logs.filter((row) => typeof row.content === 'string');
}

export function assertLogResult(receipt, { marker, badMarker, expectPass, outDir, io = fs }) {
  const value = receipt.value;
  if (!value || typeof value !== 'object' || typeof value.evidence_file !== 'string') throw Error('PLAYTHROUGH_REPORT_MISSING');
  const logs = evidenceLogs(value.evidence_file, outDir, io);
  if (!logs.some((row) => row.content.includes(expectPass ? marker : badMarker))) throw Error(expectPass ? 'SCRIPT_DID_NOT_LOG' : 'NEGATIVE_FAULT_NOT_EXECUTED');
  const step = value.results?.[0];
  if (step?.status !== 'executed' || value.summary?.executed !== 1 || value.summary?.checks !== 1) throw Error('PLAYTHROUGH_STEP_NOT_EXECUTED');
  const check = step.checks?.[0];
  if (check?.kind !== 'log') throw Error('LOG_ASSERTION_NOT_EXECUTED');
  if (expectPass) {
    if (receipt.isError || value.success !== true || check.passed !== true || !(check.actual >= 1)) throw Error('LOG_POSITIVE_NOT_PASSED');
  } else if (!receipt.isError || value.success !== false || check.passed !== false || check.actual !== 0) throw Error('LOG_NEGATIVE_NOT_RED');
  return { actual: check.actual, observed_logs: logs.length, report_file: value.report_file };
}

function scriptCode(marker) {
  return `@component()\nexport class ${SCRIPT_NAME} extends APJS.BasicScriptComponent {\n  private elapsed:number=0;\n  onUpdate(dt:number):void { this.elapsed+=dt; if(this.elapsed>=0.25){ this.elapsed=0; console.log('${marker}'); } }\n}\n`;
}

function parseTool(res, name) {
  const body = res.content?.find((item) => item.type === 'text')?.text;
  if (typeof body !== 'string') throw Error(`${name}: TEXT_RESPONSE_REQUIRED`);
  let value;
  try { value = JSON.parse(body); } catch { throw Error(`${name}: JSON_RESPONSE_REQUIRED: ${body.slice(0, 300)}`); }
  return { isError: !!res.isError, value };
}

export async function runScriptLogCheck({ client, projectPath, instanceId, outDir, io = fs, now = Date.now }) {
  if (!path.isAbsolute(outDir)) throw Error('ABSOLUTE_OUTPUT_DIRECTORY_REQUIRED');
  io.mkdirSync(outDir, { recursive: true });
  const report = { started: new Date(now()).toISOString(), project_path: projectPath, instance_id: instanceId, stages: [], success: false };
  const reportFile = path.join(outDir, 'report.json');
  const save = () => io.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  const stage = async (name, fn) => {
    const row = { name, ok: false }; report.stages.push(row); save();
    try { row.detail = await fn(); row.ok = true; return row.detail; }
    catch (error) { row.error = error.message; throw error; }
    finally { save(); }
  };
  const call = async (name, args, { timeout = 180000, allowError = false } = {}) => {
    const receipt = parseTool(await client.callTool({ name, arguments: args }, undefined, { timeout }), name);
    if (receipt.isError && !allowError) throw Error(`${name}: ${JSON.stringify(receipt.value).slice(0, 1200)}`);
    return receipt;
  };
  let script;
  let scriptFile;
  let original;
  let sourceWasEdited = false;
  let otherWindows;
  const marker = `XS_LOG_OK_${crypto.randomUUID().replaceAll('-', '')}`;
  const badMarker = `XS_LOG_BAD_${crypto.randomUUID().replaceAll('-', '')}`;
  try {
    await stage('disposable-preflight', async () => {
      if (typeof instanceId !== 'string' || !instanceId) throw Error('INSTANCE_ID_REQUIRED');
      const projectId = assertDisposableFixture(projectPath, io);
      const status = (await call('ext_status', {})).value;
      const matches = status.windows?.filter((window) => String(window.instance_id) === instanceId && samePath(window.project_path, projectPath));
      if (matches?.length !== 1 || matches[0].unsaved_changes !== false) throw Error('DISPOSABLE_WINDOW_NOT_CLEAN_AND_UNIQUE');
      otherWindows = status.windows.filter((window) => String(window.instance_id) !== instanceId).map((window) => ({ instance_id: window.instance_id, project_path: window.project_path, unsaved_changes: window.unsaved_changes }));
      if (otherWindows.some((window) => window.unsaved_changes === null)) throw Error('OTHER_WINDOW_STATE_UNREADABLE');
      return { project_id: projectId, other_windows: otherWindows.length };
    });
    const host = await stage('create-host', async () => {
      const created = (await call('managed_scene', { instance_id: instanceId, action: 'apply', commands: [{ command_type: 'add_builtin_object', params: { object_type: '2D Text', name: HOST_NAME, group_id: 'UI界面' } }] })).value;
      if (created.success !== true || created.executed !== 1) throw Error('SCRIPT_HOST_NOT_CREATED');
      const found = (await call('managed_scene', { instance_id: instanceId, action: 'query' })).value.objects?.filter((object) => object.name === HOST_NAME);
      if (found?.length !== 1 || typeof found[0].guid !== 'string') throw Error('SCRIPT_HOST_NOT_UNIQUE');
      return { guid: found[0].guid };
    });
    script = await stage('create-compile-attach-script', async () => {
      const receipt = await call('edit_by_dsl', { instance_id: instanceId, commands: [{ command_type: 'add_script', params: { script_name: SCRIPT_NAME, code: scriptCode(marker), target_guid: host.guid } }], intention: '在一次性工程中挂载验收日志脚本' }, { timeout: 240000 });
      const info = assertAttachedScript(receipt);
      const file = path.resolve(projectPath, info.asset_path);
      if (!file.startsWith(path.resolve(projectPath) + path.sep) || !io.readFileSync(file, 'utf8').includes(marker)) throw Error('SCRIPT_SOURCE_NOT_WRITTEN');
      scriptFile = file;
      original = io.readFileSync(file);
      return info;
    });
    const play = async (label) => call('playthrough_test', { instance_id: instanceId, steps: [{ id: label, action: { kind: 'wait', duration_ms: 1600 }, checks: [{ kind: 'log', match: 'contains', text: marker, min: 1 }] }], timeout_ms: 30000, save_to: path.join(outDir, label) }, { timeout: 180000, allowError: true });
    await stage('positive-log', async () => assertLogResult(await play('positive'), { marker, badMarker, expectPass: true, outDir, io }));
    await stage('negative-log', async () => {
      const changed = (await call('edit_by_dsl', { instance_id: instanceId, commands: [{ command_type: 'edit_script', params: { guid: script.guid, code: scriptCode(badMarker) } }], intention: '注入脚本日志负向样例' }, { timeout: 240000 })).value;
      if (changed.success !== true || changed.executed !== 1) throw Error('SCRIPT_EDIT_NOT_APPLIED');
      sourceWasEdited = true;
      const bytes = io.readFileSync(scriptFile);
      if (bytes.equals(original) || !bytes.toString('utf8').includes(badMarker) || bytes.toString('utf8').includes(marker)) throw Error('SCRIPT_FAULT_NOT_WRITTEN');
      const negative = assertLogResult(await play('negative'), { marker, badMarker, expectPass: false, outDir, io });
      return { ...negative, changed_sha256: digest(bytes) };
    });
    await stage('restore-script', async () => {
      const restored = (await call('edit_by_dsl', { instance_id: instanceId, commands: [{ command_type: 'edit_script', params: { guid: script.guid, code: scriptCode(marker) } }], intention: '恢复验收脚本' }, { timeout: 240000 })).value;
      if (restored.success !== true || restored.executed !== 1) throw Error('SCRIPT_RESTORE_NOT_APPLIED');
      const after = io.readFileSync(scriptFile);
      if (!after.equals(original)) throw Error('SCRIPT_RESTORE_HASH_MISMATCH');
      sourceWasEdited = false;
      return { sha256: digest(after) };
    });
    await stage('restored-positive-log', async () => assertLogResult(await play('restored'), { marker, badMarker, expectPass: true, outDir, io }));
    await stage('save-and-close-disposable', async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const saved = (await call('save_project', { instance_id: instanceId, path: projectPath, intention: '保存一次性日志验收工程' })).value;
        if (saved.save_status !== 'succeeded') throw Error('DISPOSABLE_SAVE_FAILED');
        const status = (await call('ext_status', {})).value;
        const target = status.windows?.find((window) => String(window.instance_id) === instanceId);
        if (target?.unsaved_changes === false) break;
        if (attempt === 1) throw Error('DISPOSABLE_STILL_UNSAVED');
      }
      const closed = (await call('project_close', { instance_id: instanceId })).value;
      if (closed.closed !== true || closed.discarded_changes !== false) throw Error('DISPOSABLE_CLOSE_NOT_CONFIRMED');
      const after = (await call('ext_status', {})).value.windows;
      if (!Array.isArray(after) || after.some((window) => String(window.instance_id) === instanceId)) throw Error('DISPOSABLE_WINDOW_STILL_OPEN');
      for (const before of otherWindows) {
        const current = after.find((window) => String(window.instance_id) === String(before.instance_id));
        if (!current || !samePath(current.project_path, before.project_path) || current.unsaved_changes !== before.unsaved_changes) throw Error('OTHER_WINDOW_CHANGED');
      }
      return { closed: true, discarded_changes: false };
    });
    report.success = true;
  } catch (error) {
    report.error = error.message;
  } finally {
    if (script?.guid && scriptFile && original) {
      try {
        // A lost edit reply may leave changed bytes even though the call never confirmed success.
        if (sourceWasEdited || !io.readFileSync(scriptFile).equals(original)) {
          const restored = (await call('edit_by_dsl', { instance_id: instanceId, commands: [{ command_type: 'edit_script', params: { guid: script.guid, code: scriptCode(marker) } }], intention: '失败后恢复验收脚本' }, { timeout: 240000 })).value;
          if (restored.success !== true || !io.readFileSync(scriptFile).equals(original)) throw Error('SCRIPT_RESTORE_AFTER_FAILURE_UNCONFIRMED');
          report.recovery = { script_restored: true, sha256: digest(original) };
        }
      } catch (error) { report.recovery = { script_restored: false, error: error.message }; report.success = false; }
    }
    report.finished = new Date(now()).toISOString();
    save();
  }
  return report;
}

function readArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith('--') || !argv[i + 1] || Object.hasOwn(args, argv[i].slice(2))) throw Error('USAGE: --project <absolute disposable project> --instance <id> --out <absolute directory>');
    args[argv[i].slice(2)] = argv[i + 1];
  }
  if (!args.project || !args.instance || !args.out || Object.keys(args).length !== 3) throw Error('USAGE: --project <absolute disposable project> --instance <id> --out <absolute directory>');
  return args;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = readArgs(process.argv.slice(2));
  const client = new Client({ name: 'windows-script-log-positive', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } }));
    const report = await runScriptLogCheck({ client, projectPath: args.project, instanceId: args.instance, outDir: args.out });
    console.log(JSON.stringify({ success: report.success, report: path.join(args.out, 'report.json'), error: report.error, recovery: report.recovery }));
    if (!report.success) process.exitCode = 1;
  } finally { await client.close().catch(() => {}); }
}
