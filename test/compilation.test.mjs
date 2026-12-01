import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { tmpdir } from './tmp.mjs';
import { createServer } from '../src/server.mjs';
import { Spill } from '../src/outputs.mjs';
const { Library, M, METHODS } = createRequire(import.meta.url)('../editor-plugin/library.cjs');
const TS = { kind: 'typescript' }, MAT = { kind: 'material', asset_path: 'Assets/probe.omtl' }, VFX = { kind: 'vfx', asset_path: 'Assets/probe.vfxsrc' };
function setup(run) {
  const root = fs.realpathSync(tmpdir('xs-compile-'));
  fs.mkdirSync(path.join(root, 'Assets'));
  for (const file of ['tsconfig.json', 'Assets/probe.omtl', 'Assets/probe.vfxsrc']) fs.writeFileSync(path.join(root, file), '{}');
  const project = { path: root }, calls = [], hashes = new Map([[path.join(root, MAT.asset_path), 'material-current'], [path.join(root, VFX.asset_path), 'vfx-current']]);
  let current = project;
  class RunOtscCheckCommand { execute() {} }
  class WaitForResourceCompilationCommand { execute() {} }
  const modules = {
    [M.ef]: { Project: { getCurrent: () => current } },
    [M.otscCommand]: { RunOtscCheckCommand },
    [M.compilationCommands]: { WaitForResourceCompilationCommand },
    [M.compilationBridge]: { readResourceSourceHash: file => hashes.get(file) },
    [M.commands]: { CommandExecutor: { executeCommand: async (name, args) => {
      calls.push([name, args]);
      if (run) return run(name, args, { hashes, project, setProject: value => { current = value; } });
      return { name, data: { output: name === 'RunOtscCheck' ? { project_path: root, tsconfig_abs: args.tsconfig_path, success: true, exit_code: 0, timed_out: false, stdout: '', stderr: '' } : { found: true, timedOut: false, state: 'succeeded', sourceHash: args.sourceHash, diagnostics: [], warnings: [] } } };
    } } },
  };
  return { lib: new Library(name => { if (!modules[name]) throw Error('missing module'); return modules[name]; }), calls, modules, hashes, project, root, setProject: value => { current = value; } };
}

test('compilation registers RPC and isolates per-operation requirements', async () => {
  const s = setup();
  assert.equal(METHODS.compile_check, 'compilationCheck');
  delete s.modules[M.compilationBridge];
  assert.deepEqual(s.lib.selfCheck({ feature: 'compilation' }).operations.compilation, { context: true, typescript: true, material: false, vfx: false });
  const out = await s.lib.compilationCheck({ targets: [MAT, TS] });
  assert.equal(out.results[0].passed, false);
  assert.match(out.results[0].error, /INCOMPATIBLE_EDITOR/);
  assert.equal(out.results[1].passed, true);
  assert.deepEqual(s.calls.map(c => c[0]), ['RunOtscCheck']);
});

test('unified compilation routes explicit targets, exact hashes and no-emit OTSC options', async () => {
  const s = setup();
  const out = await s.lib.compilationCheck({ targets: [TS, MAT, VFX], timeout_ms: 1234 });
  assert.equal(out.success, true);
  assert.deepEqual(out.summary, { total: 3, passed: 3, failed: 0, not_run: 0 });
  assert.deepEqual(out.results.map(r => [r.target_index, r.path, r.state]), [[0, 'tsconfig.json', 'succeeded'], [1, MAT.asset_path, 'succeeded'], [2, VFX.asset_path, 'succeeded']]);
  assert.deepEqual(s.calls, [
    ['RunOtscCheck', { project_path: s.root, tsconfig_path: path.join(s.root, 'tsconfig.json'), build: true, no_emit: true, incremental: false, pretty: false, timeout_ms: 1234 }],
    ['WaitForResourceCompilation', { assetPath: path.join(s.root, MAT.asset_path), sourceHash: 'material-current', timeoutMs: 1234 }],
    ['WaitForResourceCompilation', { assetPath: path.join(s.root, VFX.asset_path), sourceHash: 'vfx-current', timeoutMs: 1234 }],
  ]);
  assert.equal(out.results[2].source_hash_after, 'vfx-current');
});

test('native compile failures are preserved and do not silently skip later targets', async () => {
  const diagnostic = { severity: 'error', message: 'bad shader', file: 'probe.omtl', line: 7 };
  const s = setup((name, args) => ({ name, data: { output: { found: true, timedOut: false, state: args.assetPath.endsWith('.omtl') ? 'failed' : 'succeeded', sourceHash: args.sourceHash, diagnostics: [diagnostic], warnings: ['keep warning'] } } }));
  const out = await s.lib.compilationCheck({ targets: [MAT, VFX] });
  assert.equal(out.success, false);
  assert.deepEqual(out.summary, { total: 2, passed: 1, failed: 1, not_run: 0 });
  assert.deepEqual(out.results[0].native.data.output.diagnostics, [diagnostic]);
  assert.deepEqual(out.results[0].native.data.output.warnings, ['keep warning']);
  assert.equal(out.results[1].passed, true);
  assert.equal(s.calls.length, 2);
});

test('custom TypeScript config paths stay bound to the explicitly requested file', async () => {
  const s = setup();
  fs.mkdirSync(path.join(s.root, 'Config'));
  const config = path.join(s.root, 'Config', 'check.json');
  fs.writeFileSync(config, '{}');
  const report = await s.lib.compilationCheck({ targets: [{ kind: 'typescript', tsconfig_path: 'Config/check.json' }] });
  assert.equal(report.success, true);
  assert.equal(s.calls[0][1].tsconfig_path, config);
  assert.equal(report.results[0].path, 'Config/check.json');
});

test('resources require found, completed, successful tickets of the expected hash', async () => {
  for (const patch of [{ found: false }, { timedOut: true }, { state: 'pending' }, { state: 'superseded' }, { state: 'interrupted' }, { sourceHash: 'older' }, { sourceHash: undefined }, { found: undefined }]) {
    const s = setup((_n, args) => ({ data: { output: { found: true, timedOut: false, state: 'succeeded', sourceHash: args.sourceHash, ...patch } } }));
    const out = await s.lib.compilationCheck({ targets: [MAT] });
    assert.equal(out.success, false, JSON.stringify(patch));
    assert.equal(out.results[0].passed, false);
  }
});

test('a changed resource after a successful native ticket cannot pass', async () => {
  const s = setup((_n, args, ctx) => {
    ctx.hashes.set(args.assetPath, 'changed-while-waiting');
    return { data: { output: { found: true, timedOut: false, state: 'succeeded', sourceHash: args.sourceHash } } };
  });
  const out = await s.lib.compilationCheck({ targets: [MAT] });
  assert.equal(out.success, false);
  assert.equal(out.results[0].source_hash_after, 'changed-while-waiting');
  assert.match(out.results[0].error, /COMPILE_SOURCE_CHANGED_OR_MISMATCHED/);
  assert.equal(out.results[0].native.data.output.state, 'succeeded');
});

test('OTSC needs matching project/config, zero exit, no error and no timeout', async () => {
  for (const patch of [{ success: false }, { exit_code: 1 }, { timed_out: true }, { error: { kind: 'NativeError' } }, { exit_code: undefined }, { project_path: '/other-project' }, { tsconfig_abs: '/other.json' }]) {
    const s = setup((_n, args) => ({ data: { output: { project_path: args.project_path, tsconfig_abs: args.tsconfig_path, success: true, exit_code: 0, timed_out: false, ...patch } } }));
    assert.equal((await s.lib.compilationCheck({ targets: [TS] })).success, false, JSON.stringify(patch));
  }
  const truncated = setup((_n, args) => ({ data: { output: { project_path: args.project_path, tsconfig_abs: args.tsconfig_path, success: true, exit_code: 0, timed_out: false, truncated: true } } }));
  const report = await truncated.lib.compilationCheck({ targets: [TS] });
  assert.equal(report.success, true);
  assert.match(report.results[0].note, /truncated/);
});

test('native command errors, malformed data and thrown errors remain failures', async () => {
  for (const reply of [undefined, {}, { data: {} }, { data: { error: [{ code: 'FAILED' }], output: { state: 'succeeded' } } }, { data: { error: { code: 'FAILED', message: 'native rejected' } } }]) {
    const s = setup(() => reply);
    const out = await s.lib.compilationCheck({ targets: [MAT] });
    assert.equal(out.success, false);
    assert.match(out.results[0].error, /INVALID_COMPILE_RESPONSE|NATIVE_COMMAND_FAILED/);
    assert.deepEqual(out.results[0].native, reply);
  }
  const s = setup(() => { throw Error('native disconnected'); });
  assert.match((await s.lib.compilationCheck({ targets: [MAT] })).results[0].error, /native disconnected/);
});

test('invalid paths, outside symlinks and unavailable hashes fail before native execution', async () => {
  const s = setup();
  const outside = path.join(tmpdir('xs-outside-'), 'outside.omtl');
  fs.writeFileSync(outside, '{}');
  fs.symlinkSync(outside, path.join(s.root, 'Assets', 'link.omtl'));
  const targets = [{ ...MAT, asset_path: 'Assets/missing.omtl' }, { ...MAT, asset_path: outside }, { ...MAT, asset_path: 'Assets/link.omtl' }, { ...MAT, asset_path: VFX.asset_path }, { kind: 'material' }];
  s.hashes.delete(path.join(s.root, VFX.asset_path));
  targets.push(VFX);
  const out = await s.lib.compilationCheck({ targets });
  assert.equal(out.success, false);
  assert.match(out.results[0].error, /ENOENT/);
  assert.match(out.results[1].error, /TARGET_OUTSIDE_PROJECT/);
  assert.match(out.results[2].error, /TARGET_OUTSIDE_PROJECT/);
  assert.match(out.results[3].error, /TARGET_KIND_MISMATCH/);
  assert.match(out.results[4].error, /TARGET_PATH_REQUIRED/);
  assert.match(out.results[5].error, /SOURCE_HASH_UNAVAILABLE/);
  assert.deepEqual(s.calls, []);
});

test('project changes after an await fail the current target and explicitly abort the rest', async () => {
  for (const movePath of [false, true]) {
    const s = setup((_n, args, ctx) => {
      if (movePath) ctx.project.path = '/moved-project'; else ctx.setProject({ path: ctx.project.path });
      return { data: { output: { found: true, timedOut: false, state: 'succeeded', sourceHash: args.sourceHash } } };
    });
    const out = await s.lib.compilationCheck({ targets: [MAT, VFX, TS] });
    assert.equal(out.success, false);
    assert.match(out.results[0].error, /PROJECT_CONTEXT_CHANGED/);
    assert.deepEqual(out.results.slice(1).map(r => [r.state, r.error]), [['not_run', 'PROJECT_CONTEXT_CHANGED'], ['not_run', 'PROJECT_CONTEXT_CHANGED']]);
    assert.deepEqual(out.summary, { total: 3, passed: 0, failed: 1, not_run: 2 });
    assert.equal(s.calls.length, 1);
  }
});

test('empty or invalid requests never report vacuous success, and default budget matches native OTSC', async () => {
  const s = setup();
  for (const targets of [[], undefined, [{ kind: 'unknown' }]]) await assert.rejects(s.lib.compilationCheck({ targets }), /INVALID_COMPILE_TARGETS/);
  for (const timeout_ms of [0, -1, 1.5]) await assert.rejects(s.lib.compilationCheck({ targets: [TS], timeout_ms }), /INVALID_TIMEOUT_MS/);
  const out = await s.lib.compilationCheck({ targets: [MAT] });
  assert.equal(out.timeout_ms, 60000);
  assert.equal(s.calls[0][1].timeoutMs, 60000);
  s.setProject(null);
  await assert.rejects(s.lib.compilationCheck({ targets: [TS] }), /NO_ACTIVE_PROJECT/);
});

async function connect(plugin, official = {}) {
  const calls = [];
  const server = createServer({ official: { status: () => ({ connected: true }), listTools: async () => [], callJson: async () => ({ instances: [{ instance_id: '2', project_path: '/project' }] }), ...official }, callPlugin: async (...args) => { calls.push(args); return plugin(...args); }, spill: new Spill({ stateDir: tmpdir('xs-compile-spill-') }) });
  const [a,b] = InMemoryTransport.createLinkedPair();const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { calls, client, call: (name, args) => client.callTool({ name, arguments: args }) };
}

test('compile_check MCP forwards explicit scope/budget, preserves errors and rejects invalid targets', async () => {
  const reply = { success: false, results: [{ target_index: 0, native: { data: { output: { diagnostics: [{ message: 'broken' }] } } } }] };
  const s = await connect(() => reply);
  const out = await s.call('compile_check', { instance_id: '2', targets: [TS, MAT], timeout_ms: 42 });
  assert.equal(out.isError, true);
  assert.deepEqual(JSON.parse(out.content[0].text), reply);
  assert.deepEqual(s.calls[0], ['compile_check', { targets: [TS, MAT], timeout_ms: 42 }, { projectPath: '/project', timeoutMs: 5084 }]);
  await s.call('compile_check', { project_path: '/named', targets: [TS] });
  assert.deepEqual(s.calls[1], ['compile_check', { targets: [TS], timeout_ms: 60000 }, { projectPath: '/named', timeoutMs: 65000 }]);
  for (const targets of [[], [{ kind: 'material', guid: 'r1' }], [{ kind: 'vfx' }], [{ kind: 'typescript', extra: true }]]) assert.equal((await s.call('compile_check', { targets })).isError, true);
  assert.equal(s.calls.length, 2);
  await s.client.close();
});

test('real MCP forwarding archives full DSL body before compacting large source echoes', async () => {
  const result = { command_type: 'get_vfx_compile_status', status: 'success', command_index: 0, internal: false, result: { found: true, state: 'succeeded', source_hash: 'current', expected_source_hash: 'current', attempt_id: 0, diagnostics: [], source_text: 'shader'.repeat(2000) } };
  const body = { success: true, results: [result], fields: [{ internal: false }] };
  const s = await connect(() => {}, { listTools: async () => [{ name: 'edit_by_dsl', description: 'native', inputSchema: { type: 'object' } }], callTool: async () => ({ content: [{ type: 'text', text: JSON.stringify(body) }] }) });
  const out = await s.call('edit_by_dsl', { instance_id: '2', commands: [] });
  const data = JSON.parse(out.content[0].text);
  assert.equal(data.results[0].result.source_text.omitted, true);
  assert.equal(data.results[0].result.state, 'succeeded');
  assert.equal(data.results[0].result.attempt_id, 0);
  assert.equal(data.results[0].command_index, 0);
  assert.equal(data.results[0].internal, false);
  assert.deepEqual(data.fields, body.fields);
  assert.deepEqual(JSON.parse(fs.readFileSync(data.full_result_file)), body);
  await s.client.close();
});
