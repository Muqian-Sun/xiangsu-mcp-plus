// Live Windows 10.0 project-switch regression. Run only with two marked disposable projects
// and no other editor windows. The temporary plugin hook is backed up and hash-checked.
// node scripts/windows-playthrough-switch.mjs --project-a C:\\...\\A --project-b C:\\...\\B --out C:\\...\\report --feature-sha <local sha256>
// If interrupted: node scripts/windows-playthrough-switch.mjs --restore --out C:\\...\\report
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const feature = path.join(root, 'editor-plugin', 'features', 'project.cjs');
const marker = '.xiangsu-mcp-plus-disposable-switch';
const markerValue = 'xiangsu-project-switch-test-v1\n';
const hookTag = 'XIANGSU_PROJECT_SWITCH_PROBE_V1';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();

export function inspectProjectFeature(source) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  const definitions = ast.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : [])
    .filter(node => node.id.type === 'Identifier' && node.id.name === 'methods' && node.init?.type === 'ObjectExpression');
  if (definitions.length !== 1) throw Error(`PROJECT_METHODS_AST_MISMATCH: ${definitions.length}`);
  const states = definitions[0].init.properties.filter(node => node.type === 'Property' && node.key.type === 'Identifier' && node.key.name === 'projectState');
  if (states.length !== 1 || !states[0].method) throw Error(`PROJECT_STATE_AST_MISMATCH: ${states.length}`);
  const exports = ast.body.filter(node => node.type === 'ExpressionStatement' && node.expression.type === 'AssignmentExpression'
    && node.expression.left.type === 'MemberExpression' && !node.expression.left.computed
    && node.expression.left.object.type === 'Identifier' && node.expression.left.object.name === 'module'
    && node.expression.left.property.type === 'Identifier' && node.expression.left.property.name === 'exports');
  if (exports.length !== 1 || ast.body.at(-1) !== exports[0]) throw Error(`PROJECT_EXPORT_AST_MISMATCH: ${exports.length}`);
  if (source.includes(hookTag)) throw Error('PROJECT_SWITCH_HOOK_ALREADY_PRESENT');
  return { method_at: states[0].start, export_at: exports[0].start };
}

export function assertSwitchEvidence(report, { projectA, projectB, pid }) {
  const proof = report.proof;
  if (!proof || proof.pid !== pid || !proof.active || !samePath(proof.before, projectA)
    || !samePath(proof.after, projectB) || proof.identity_changed !== true || proof.load_error) throw Error('SWITCH_INJECTION_NOT_CONFIRMED');
  if (proof.restore_calls_after_switch !== 0 || report.disarm?.restored !== true) throw Error('OLD_INPUT_RESTORATION_OBSERVED');
  const play = report.play;
  const rows = play?.value?.results;
  if (play.isError !== true || play.value?.success !== false || !Array.isArray(rows) || rows.length !== 3
    || rows[0].id !== 'baseline' || rows[0].status !== 'executed'
    || rows[1].id !== 'during-switch' || rows[1].status !== 'error' || !String(rows[1].error).includes('PROJECT_CONTEXT_CHANGED')
    || rows[2].id !== 'must-not-run' || rows[2].status !== 'not_run') throw Error('SWITCH_GUARD_NOT_CONFIRMED');
  const skipped = play.value.cleanup?.errors?.some(error => error.operation === 'restore' && String(error.message).includes('input restoration skipped'));
  if (!skipped) throw Error('SWITCH_CLEANUP_GUARD_NOT_CONFIRMED');
  const windows = report.after?.windows;
  const switched = Array.isArray(windows) ? windows.filter(window => window.pid === pid) : [];
  if (switched.length !== 1 || !samePath(switched[0].project_path, projectB)) throw Error('SWITCH_WINDOW_NOT_CONFIRMED');
}

export function buildHook({ projectA, projectB, proofFile }) {
  const hook = `\n;/* ${hookTag} */ (() => {
  const fs = require('fs');
  const tag = Symbol.for('xiangsu-mcp-plus.project-switch-probe');
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && require('path').win32.normalize(a).toLowerCase() === require('path').win32.normalize(b).toLowerCase();
  const base = module.exports.methods.projectState;
  module.exports.methods.projectState = async function(params = {}) {
    if (params.action === 'disarm-owned-switch') {
      const probe = globalThis[tag];
      if (!probe) throw Error('SWITCH_PROBE_NOT_ARMED');
      return probe.disarm();
    }
    if (params.action !== 'arm-owned-switch') return base.call(this, params);
    if (globalThis[tag]) throw Error('SWITCH_PROBE_BUSY');
    const EF = this.mod(M.ef), before = EF.Project.getCurrent();
    if (!before || !same(before.path, ${JSON.stringify(projectA)})) throw Error('SWITCH_NOT_TEST_PROJECT');
    const Controller = this.mod(M.playthroughController).AgentPlaythroughSessionController;
    const originalRestore = Controller.prototype.restoreSession;
    if (typeof originalRestore !== 'function') throw Error('RESTORE_SESSION_MISSING');
    const owner = this, originalFrame = this.previewFrame;
    const proof = { pid: process.pid, before: before.path, active: false, after: null, identity_changed: false, restore_calls_after_switch: 0 };
    const write = () => fs.writeFileSync(${JSON.stringify(proofFile)}, JSON.stringify(proof, null, 2));
    const probe = { switched: false, timer: null, frame: null, disarm: () => {
      if (probe.timer) clearTimeout(probe.timer);
      if (Controller.prototype.restoreSession !== wrappedRestore) throw Error('RESTORE_PROBE_CHANGED');
      Controller.prototype.restoreSession = originalRestore;
      if (owner.previewFrame === probe.frame) owner.previewFrame = originalFrame;
      delete globalThis[tag]; write();
      return { restored: true, restore_calls_after_switch: proof.restore_calls_after_switch };
    } };
    const wrappedRestore = function(...args) {
      if (probe.switched) { proof.restore_calls_after_switch++; write(); }
      return originalRestore.apply(this, args);
    };
    Controller.prototype.restoreSession = wrappedRestore;
    probe.frame = async function(...args) {
      const frame = await originalFrame.apply(this, args);
      owner.previewFrame = originalFrame;
      probe.timer = setTimeout(async () => {
        proof.active = !!globalThis[Symbol.for('xiangsu-mcp-plus.playthrough-test')];
        try {
          await EF.Project.load(${JSON.stringify(projectB)});
          const after = EF.Project.getCurrent();
          proof.after = after?.path || null;
          proof.identity_changed = after !== before;
          probe.switched = true;
        } catch (error) { proof.load_error = error.message; }
        write();
      }, 500);
      return frame;
    };
    owner.previewFrame = probe.frame;
    globalThis[tag] = probe;
    return { armed: true, pid: process.pid };
  };
})();\n`;
  parse(hook, { ecmaVersion: 'latest', sourceType: 'script' });
  return hook;
}

function argumentsFrom(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (key === '--restore') { if (args.restore) throw Error('DUPLICATE_ARGUMENT: --restore'); args.restore = true; continue; }
    if (!['--project-a', '--project-b', '--out', '--feature-sha'].includes(key) || index + 1 >= argv.length || Object.hasOwn(args, key)) throw Error(`INVALID_ARGUMENT: ${key}`);
    args[key] = argv[++index];
  }
  if (typeof args['--out'] !== 'string' || !path.isAbsolute(args['--out'])) throw Error('ABSOLUTE_OUT_REQUIRED');
  if (args.restore) { if (args['--project-a'] || args['--project-b'] || args['--feature-sha']) throw Error('RESTORE_ONLY_TAKES_OUT'); return args; }
  if (!args['--project-a'] || !args['--project-b']) throw Error('TWO_PROJECTS_REQUIRED');
  if (!/^[0-9a-f]{64}$/i.test(args['--feature-sha'] || '')) throw Error('EXPECTED_FEATURE_SHA256_REQUIRED');
  return args;
}

function disposableProject(folder) {
  if (!path.isAbsolute(folder) || fs.lstatSync(folder).isSymbolicLink()) throw Error(`DISPOSABLE_PROJECT_PATH_REQUIRED: ${folder}`);
  const canonical = fs.realpathSync(folder);
  if (fs.readFileSync(path.join(canonical, marker), 'utf8') !== markerValue) throw Error(`DISPOSABLE_PROJECT_MARKER_MISSING: ${folder}`);
  const info = JSON.parse(fs.readFileSync(path.join(canonical, 'effect.dyehpj'), 'utf8'));
  if (typeof info.projectID !== 'string' || !info.projectID) throw Error(`DISPOSABLE_PROJECT_ID_MISSING: ${folder}`);
  return { path: canonical, id: info.projectID };
}

export function restoreSource(out, featureFile = feature) {
  const journal = JSON.parse(fs.readFileSync(path.join(out, 'project-hook-journal.json'), 'utf8'));
  const backup = fs.readFileSync(path.join(out, 'project.cjs.before'));
  if (digest(backup) !== journal.original_hash || journal.feature !== featureFile) throw Error('HOOK_BACKUP_MISMATCH');
  const current = digest(fs.readFileSync(featureFile));
  if (current === journal.patched_hash) fs.writeFileSync(featureFile, backup);
  else if (current !== journal.original_hash) throw Error(`HOOK_SOURCE_CHANGED: ${current}`);
  if (digest(fs.readFileSync(featureFile)) !== journal.original_hash) throw Error('HOOK_RESTORE_NOT_CONFIRMED');
  return { restored: true, original_hash: journal.original_hash };
}

async function run(args) {
  if (process.platform !== 'win32') throw Error('WINDOWS_REQUIRED');
  const a = disposableProject(args['--project-a']), b = disposableProject(args['--project-b']);
  if (samePath(a.path, b.path) || a.id === b.id) throw Error('DISTINCT_DISPOSABLE_PROJECTS_REQUIRED');
  const out = args['--out'];
  for (const project of [a.path, b.path]) {
    const relative = path.relative(project, out);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) throw Error('REPORT_INSIDE_TEST_PROJECT');
  }
  fs.mkdirSync(out, { recursive: true });
  if (fs.existsSync(path.join(out, 'report.json')) || fs.existsSync(path.join(out, 'project-hook-journal.json'))) throw Error('REPORT_DIRECTORY_ALREADY_USED');
  const report = { started: new Date().toISOString(), project_a: a.path, project_b: b.path, source_file: feature, stages: [] };
  const save = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  const stage = async (name, fn) => {
    const row = { name, started: new Date().toISOString() }; report.stages.push(row); save();
    try { row.value = await fn(); row.ok = true; return row.value; }
    catch (error) { row.ok = false; row.error = error.stack || error.message; throw error; }
    finally { row.finished = new Date().toISOString(); save(); }
  };
  let client, patchedHash, original, pid, armed = false;
  try {
    original = fs.readFileSync(feature);
    report.source_hash_before = digest(original);
    if (report.source_hash_before !== args['--feature-sha'].toLowerCase()) throw Error('PROJECT_FEATURE_SOURCE_HASH_CHANGED');
    report.source_ast = inspectProjectFeature(original.toString('utf8'));
    if (fs.lstatSync(feature).isSymbolicLink()) throw Error('PLUGIN_SOURCE_SYMLINK_REFUSED');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    client = new Client({ name: 'windows-project-switch-regression', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'src', 'server.mjs')], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } }));
    const call = async (name, arguments_ = {}, timeout = 180000) => {
      const response = await client.callTool({ name, arguments: arguments_ }, undefined, { timeout });
      const texts = response.content.filter(item => item.type === 'text');
      if (texts.length !== 1) throw Error(`MCP_TEXT_RESPONSE_COUNT(${name}): ${texts.length}`);
      let value = JSON.parse(texts[0].text);
      if (value?.spilled_to) value = JSON.parse(fs.readFileSync(value.spilled_to, 'utf8'));
      return { isError: !!response.isError, value };
    };
    const ok = async (name, arguments_, timeout) => {
      const result = await call(name, arguments_, timeout);
      if (result.isError || result.value?.success === false) throw Error(`${name}: ${JSON.stringify(result.value)}`);
      return result.value;
    };
    const status = await stage('exclusive-window-preflight', () => ok('ext_status', {}));
    const code = status.plugin_install?.code;
    if (!code || fs.realpathSync(code) !== fs.realpathSync(path.join(root, 'editor-plugin'))) throw Error('ACTIVE_PLUGIN_SOURCE_MISMATCH');
    if (!Array.isArray(status.windows) || status.windows.some(window => !samePath(window.project_path, a.path) || window.unsaved_changes !== false)) throw Error('OTHER_OR_DIRTY_EDITOR_WINDOW');
    if (status.windows.length > 1) throw Error('MULTIPLE_EDITOR_WINDOWS');
    if (status.windows.length === 0) await stage('open-test-project', () => ok('project_open', { path: a.path }, 240000));
    const ready = await stage('test-window-ready', () => ok('ext_status', {}));
    if (ready.windows?.length !== 1 || !samePath(ready.windows[0].project_path, a.path) || ready.windows[0].unsaved_changes !== false
      || !Number.isSafeInteger(ready.windows[0].pid) || !ready.windows[0].instance_id) throw Error('TEST_WINDOW_NOT_EXCLUSIVE_AND_SAVED');
    pid = ready.windows[0].pid;
    const { listInstances, callPlugin } = await import('../src/bridge.mjs');
    const pluginInstances = listInstances();
    if (pluginInstances.length !== 1 || pluginInstances[0].pid !== pid) throw Error('PLUGIN_WINDOWS_NOT_EXCLUSIVE');
    report.pid = pid; report.instance_id = String(ready.windows[0].instance_id);
    const proofFile = path.join(out, 'switch-proof.json');
    const hook = buildHook({ projectA: a.path, projectB: b.path, proofFile });
    const patched = Buffer.concat([original, Buffer.from(hook)]);
    patchedHash = digest(patched);
    fs.writeFileSync(path.join(out, 'project.cjs.before'), original, { flag: 'wx' });
    fs.writeFileSync(path.join(out, 'project-hook-journal.json'), JSON.stringify({ feature, original_hash: report.source_hash_before, patched_hash: patchedHash }, null, 2), { flag: 'wx' });
    await stage('patch-plugin-source', async () => {
      fs.writeFileSync(feature, patched);
      if (digest(fs.readFileSync(feature)) !== patchedHash) throw Error('HOOK_WRITE_NOT_CONFIRMED');
      return { original_hash: report.source_hash_before, patched_hash: patchedHash };
    });
    const arm = await stage('arm-same-process-switch', () => callPlugin('project_state', { action: 'arm-owned-switch' }, { pid, timeoutMs: 30000 }));
    if (arm?.armed !== true || arm.pid !== pid) throw Error('SWITCH_PROBE_NOT_ARMED_IN_TARGET_PID');
    armed = true;
    report.play = await stage('playthrough-with-switch', () => call('playthrough_test', {
      instance_id: report.instance_id,
      steps: [
        { id: 'baseline', action: { kind: 'wait', duration_ms: 0 } },
        { id: 'during-switch', action: { kind: 'wait', duration_ms: 20000 } },
        { id: 'must-not-run', action: { kind: 'wait', duration_ms: 0 }, checks: [{ kind: 'log', match: 'exact', text: 'XS_SHOULD_NOT_RUN', min: 1 }] },
      ],
      timeout_ms: 60000,
      save_to: path.join(out, 'playthrough'),
    }, 180000));
    report.after = await stage('switched-window-status', () => ok('ext_status', {}));
    report.disarm = await stage('disarm-switch-probe', () => callPlugin('project_state', { action: 'disarm-owned-switch' }, { pid, timeoutMs: 30000 }));
    armed = false;
    if (!fs.existsSync(proofFile)) throw Error('SWITCH_PROOF_MISSING');
    report.proof = JSON.parse(fs.readFileSync(proofFile, 'utf8'));
    assertSwitchEvidence(report, { projectA: a.path, projectB: b.path, pid });
    report.passed = true;
  } catch (error) { report.error = error.stack || error.message; report.passed = false; }
  finally {
    if (armed) {
      try {
        const { callPlugin } = await import('../src/bridge.mjs');
        report.disarm = await callPlugin('project_state', { action: 'disarm-owned-switch' }, { pid, timeoutMs: 30000 });
        armed = false;
      } catch (error) { report.disarm_error = error.message; report.passed = false; }
    }
    if (patchedHash) {
      try { report.source_restore = restoreSource(out); }
      catch (error) { report.source_restore_error = error.message; report.passed = false; }
    }
    if (client) {
      try { report.final_status = (await client.callTool({ name: 'ext_status', arguments: {} })).content.find(item => item.type === 'text')?.text; }
      catch (error) { report.final_status_error = error.message; }
      try { await client.close(); } catch (error) { report.client_close_error = error.message; }
    }
    report.finished = new Date().toISOString(); save();
  }
  if (!report.passed) throw Error(`WINDOWS_SWITCH_REGRESSION_FAILED: ${report.error || report.source_restore_error || report.disarm_error || 'report failed'}; ${path.join(out, 'report.json')}`);
  console.log(`WINDOWS_SWITCH_REGRESSION_PASSED: ${path.join(out, 'report.json')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argumentsFrom(process.argv.slice(2));
  if (args.restore) console.log(JSON.stringify(restoreSource(args['--out'])));
  else await run(args);
}
