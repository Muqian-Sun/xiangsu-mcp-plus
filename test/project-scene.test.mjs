import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.mjs';
import { tmpdir } from './tmp.mjs';
const { Library, M, METHODS } = createRequire(import.meta.url)('../editor-plugin/library.cjs');
const ID = '60172491-b3bd-41db-89b2-d0abc12931be';
const GUID = 'e4fe97dc-6983-ce74-e98a-3f35cb2beed8'; // Native GUIDs do not follow RFC UUID version/variant bits.
function setup(overrides = {}) {
  const calls = [];
  const project = { path: tmpdir('xs-managed-') };
  class EHCommandManager {}
  for (const name of ['queryManagedScene', 'applySceneMutations', 'adoptSceneObjects', 'prepareProjectRename', 'commitProjectRename', 'rollbackProjectRename', 'getProjectRenameStatus']) {
    EHCommandManager.prototype[name] = async (...args) => {
      calls.push([name, ...structuredClone(args)]);
      return overrides[name] ? overrides[name](...args) : { success: true };
    };
  }
  const modules = {
    [M.ehCommandManager]: { EHCommandManager },
    [M.ef]: { Project: { getCurrent: () => project } },
    [M.hostTypeRegistry]: { createHostTypeRegistry: () => ({ inputs: { objectCatalog: { objects: [{ object_type: '2D Text' }] } }, data: { components: { Text2D: { properties: { input: { wireType: 'String' } } } } } }) },
  };
  return { lib: new Library(n => { if (!modules[n]) throw Error('missing module'); return modules[n]; }), calls, modules, project, EHCommandManager };
}
function renameSetup(overrides = {}) {
  const oldPath = path.join(fs.realpathSync(tmpdir('xs-rename-')), 'old');
  const newPath = path.join(path.dirname(oldPath), 'new');
  fs.mkdirSync(oldPath);
  fs.writeFileSync(path.join(oldPath, 'effect.dyehpj'), JSON.stringify({ projectID: 'project-id', name: 'old' }));
  const states = new Map();
  const s = setup({
    prepareProjectRename: (id, folder, name, expected) => {
      if (states.has(id)) return states.get(id);
      assert.equal(expected, 'project-id');
      fs.renameSync(folder, newPath);
      fs.writeFileSync(path.join(newPath, 'effect.dyehpj'), JSON.stringify({ projectID: 'project-id', name }));
      const reply = { success: true, operationId: id, state: 'prepared', oldPath: folder, newPath };
      states.set(id, reply);
      return reply;
    },
    commitProjectRename: id => { const reply = { ...states.get(id), state: 'committed', recentFileSynced: true }; states.set(id, reply); return reply; },
    ...overrides,
  });
  return { ...s, oldPath, newPath, args: { action: 'rename', operation_id: ID, path: oldPath, new_name: 'new', expected_project_id: 'project-id' } };
}

test('registered RPC methods and per-operation checks isolate unrelated native APIs', async () => {
  const { lib, EHCommandManager } = setup();
  assert.equal(METHODS.project_rename, 'projectRename');
  assert.equal(METHODS.managed_scene, 'managedScene');
  delete EHCommandManager.prototype.applySceneMutations;
  delete EHCommandManager.prototype.prepareProjectRename;
  const scene = lib.selfCheck({ feature: 'managedScene' }).operations.managedScene;
  assert.deepEqual(scene, { layout: false, types: true, query: true, apply: false, adopt: true });
  assert.deepEqual(lib.selfCheck({ feature: 'projectRename' }).operations.projectRename, { inspect: true, rename: false, status: true, commit: true, rollback: true });
  await lib.managedScene({ action: 'query' });
  await assert.rejects(lib.managedScene({ action: 'apply', commands: [{}] }), /INCOMPATIBLE_EDITOR.*applySceneMutations/);
});

test('managed operations route current project, preserve native DTOs, references and targeted query', async () => {
  const failure = { success: false, executed: 1, failed: 1, skipped: 1, results: [{ command_index: 1, error: 'ownership conflict' }], recovery_file: 'keep me' };
  const { lib, calls, project } = setup({ applySceneMutations: () => failure });
  const commands = [{ command_type: 'set_component', params: { guid: { $ref: 'label', component_type: 'Text2D' }, properties: { input: 'hi' } } }];
  assert.deepEqual(await lib.managedScene({ action: 'apply', commands, project_path: '/forged' }), failure);
  const targets = [{ object_id: 'label', component_types: ['Text2D'] }];
  await lib.managedScene({ action: 'query', targets });
  const objects = [{ object_id: 'existing', guid: GUID }];
  await lib.managedScene({ action: 'adopt', objects });
  assert.deepEqual(calls, [
    ['applySceneMutations', { project_path: project.path, commands }],
    ['queryManagedScene', { project_path: project.path, targets }],
    ['adoptSceneObjects', { project_path: project.path, objects }],
  ]);
});

test('managed adoption requires explicit raw object GUIDs and never scans the scene', async () => {
  const { lib, calls } = setup();
  for (const objects of [undefined, [], [{ object_id: 'x', guid: 'o1' }], [{ object_id: '', guid: GUID }]]) {
    await assert.rejects(lib.managedScene({ action: 'adopt', objects }), /EXPLICIT_OBJECT_GUIDS_REQUIRED/);
  }
  await assert.rejects(lib.managedScene({ action: 'apply', commands: [] }), /COMMANDS_REQUIRED/);
  assert.deepEqual(calls, []);
});

test('managed types read installed registry, schema detail and reject unknown types', async () => {
  const { lib } = setup();
  assert.deepEqual(await lib.managedScene({ action: 'types', component_type: 'Text2D' }), {
    objects: [{ object_type: '2D Text' }], component_types: ['Text2D'], component: { properties: { input: { wireType: 'String' } } },
  });
  await assert.rejects(lib.managedScene({ action: 'types', component_type: 'unknown' }), /UNKNOWN_COMPONENT_TYPE/);
});

test('managed missing project and malformed native receipts fail visibly', async () => {
  const s = setup({ queryManagedScene: () => ({ objects: [] }) });
  await assert.rejects(s.lib.managedScene({ action: 'query' }), /INVALID_NATIVE_RESPONSE/);
  s.modules[M.ef].Project.getCurrent = () => null;
  await assert.rejects(s.lib.managedScene({ action: 'query' }), /NO_ACTIVE_PROJECT/);
});

test('rename inspects offline, commits native transaction and replays with the same identity', async () => {
  const { lib, args, oldPath, newPath, calls } = renameSetup();
  assert.deepEqual(await lib.projectRename({ action: 'inspect', path: oldPath }), { path: oldPath, name: 'old', project_id: 'project-id' });
  const out = await lib.projectRename(args);
  assert.equal(out.state, 'committed');
  assert.equal(fs.existsSync(oldPath), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(newPath, 'effect.dyehpj'))).name, 'new');
  assert.deepEqual(await lib.projectRename(args), out);
  assert.deepEqual(calls.map(c => c[0]), ['prepareProjectRename', 'commitProjectRename', 'prepareProjectRename', 'commitProjectRename']);
});

test('rename rejects replay with a different project identity before committing', async () => {
  const s = renameSetup();
  await s.lib.projectRename(s.args);
  s.calls.length = 0;
  const result = await s.lib.projectRename({ ...s.args, expected_project_id: 'wrong' });
  assert.equal(result.success, false);
  assert.match(result.error, /PROJECT_ID_MISMATCH/);
  assert.deepEqual(s.calls.map(c => c[0]), ['prepareProjectRename']);
});

test('rename normalizes parent aliases and still replays after the old folder moved', async () => {
  const s = renameSetup();
  const alias = path.join(tmpdir('xs-rename-alias-'), 'link');
  fs.symlinkSync(path.dirname(s.oldPath), alias, 'dir');
  const aliasedPath = path.join(alias, 'old');
  assert.equal((await s.lib.projectRename({ action: 'inspect', path: aliasedPath })).path, s.oldPath);
  const result = await s.lib.projectRename({ ...s.args, path: aliasedPath });
  assert.equal(result.state, 'committed');
  assert.equal(result.oldPath, s.oldPath);
  assert.deepEqual(await s.lib.projectRename({ ...s.args, path: aliasedPath }), result);
});

test('rename failure retains operation ID and prepare receipt without an automatic rollback', async () => {
  const s = renameSetup({ commitProjectRename: () => { throw Error('lost response'); } });
  const out = await s.lib.projectRename(s.args);
  assert.equal(out.success, false);
  assert.equal(out.operationId, ID);
  assert.equal(out.state, 'unknown');
  assert.equal(out.prepare_receipt.state, 'prepared');
  assert.match(out.error, /lost response/);
  assert.match(out.recovery, /not_found/);
  assert.equal(fs.existsSync(s.newPath), true);
  assert.deepEqual(s.calls.map(c => c[0]), ['prepareProjectRename', 'commitProjectRename']);
});

test('rename validates arguments, receipt identity, paths and final state', async () => {
  const s = renameSetup();
  for (const bad of [{ operation_id: 'bad' }, { path: 'relative' }, { new_name: '../bad' }, { expected_project_id: undefined }]) {
    await assert.rejects(s.lib.projectRename({ ...s.args, ...bad }), /INVALID_|EXPECTED_PROJECT_ID/);
  }
  assert.deepEqual(s.calls, []);
  for (const [receipt, error] of [[null, /INVALID_NATIVE_RESPONSE/], [{ success: true, state: 'prepared', operationId: 'different' }, /INVALID_RENAME_RESPONSE/], [{ success: true, state: 'prepared', operationId: ID, oldPath: '/other', newPath: s.newPath }, /RENAME_BINDING_MISMATCH/]]) {
    const broken = renameSetup({ prepareProjectRename: () => receipt });
    const out = await broken.lib.projectRename(broken.args);
    assert.equal(out.success, false);
    assert.match(out.error, error);
    assert.deepEqual(broken.calls.map(c => c[0]), ['prepareProjectRename']);
  }
  const broken = renameSetup({ commitProjectRename: () => ({ success: true, operationId: ID, state: 'prepared' }) });
  assert.match((await broken.lib.projectRename(broken.args)).error, /RENAME_COMMIT_MISMATCH/);
});

test('rename malformed native receipts identify the stage and raw type without continuing', async () => {
  const observed = [];
  for (const [value, type] of [[undefined, 'undefined'], [{ state: 'prepared' }, 'object'], [[], 'array']]) {
    const s = renameSetup({ prepareProjectRename: () => value });
    const result = await s.lib.projectRename(s.args);
    observed.push({ stage: `prepare ${type}`, success: result.success, state: result.state, error: result.error, prepare_receipt: result.prepare_receipt ?? null, calls: s.calls.map(call => call[0]), old_exists: fs.existsSync(s.oldPath), new_exists: fs.existsSync(s.newPath) });
  }
  const identity = renameSetup({ prepareProjectRename: () => ({ success: true, operationId: 'wrong', state: 'prepared' }) });
  const invalid = await identity.lib.projectRename(identity.args);
  observed.push({ stage: 'prepare identity', success: invalid.success, state: invalid.state, error: invalid.error, prepare_receipt: invalid.prepare_receipt ?? null, calls: identity.calls.map(call => call[0]), old_exists: fs.existsSync(identity.oldPath), new_exists: fs.existsSync(identity.newPath) });
  const commit = renameSetup({ commitProjectRename: () => undefined });
  const committed = await commit.lib.projectRename(commit.args);
  observed.push({ stage: 'commit', success: committed.success, state: committed.state, error: committed.error, prepare_receipt: committed.prepare_receipt?.state ?? null, calls: commit.calls.map(call => call[0]), old_exists: fs.existsSync(commit.oldPath), new_exists: fs.existsSync(commit.newPath) });
  for (const [action, method] of [['status', 'getProjectRenameStatus'], ['commit', 'commitProjectRename'], ['rollback', 'rollbackProjectRename']]) {
    const s = setup({ [method]: () => undefined });
    const error = await s.lib.projectRename({ action, operation_id: ID }).then(() => 'NO_ERROR', e => e.message);
    observed.push({ stage: action, error, calls: s.calls.map(call => call[0]) });
  }
  assert.deepEqual(observed, [
    { stage: 'prepare undefined', success: false, state: 'unknown', error: 'INVALID_NATIVE_RESPONSE(prepare): missing success boolean; received undefined', prepare_receipt: null, calls: ['prepareProjectRename'], old_exists: true, new_exists: false },
    { stage: 'prepare object', success: false, state: 'unknown', error: 'INVALID_NATIVE_RESPONSE(prepare): missing success boolean; received object', prepare_receipt: null, calls: ['prepareProjectRename'], old_exists: true, new_exists: false },
    { stage: 'prepare array', success: false, state: 'unknown', error: 'INVALID_NATIVE_RESPONSE(prepare): missing success boolean; received array', prepare_receipt: null, calls: ['prepareProjectRename'], old_exists: true, new_exists: false },
    { stage: 'prepare identity', success: false, state: 'unknown', error: 'INVALID_RENAME_RESPONSE(prepare): operation identity or state mismatch', prepare_receipt: null, calls: ['prepareProjectRename'], old_exists: true, new_exists: false },
    { stage: 'commit', success: false, state: 'unknown', error: 'INVALID_NATIVE_RESPONSE(commit): missing success boolean; received undefined', prepare_receipt: 'prepared', calls: ['prepareProjectRename', 'commitProjectRename'], old_exists: false, new_exists: true },
    { stage: 'status', error: 'INVALID_NATIVE_RESPONSE(status): missing success boolean; received undefined', calls: ['getProjectRenameStatus'] },
    { stage: 'commit', error: 'INVALID_NATIVE_RESPONSE(commit): missing success boolean; received undefined', calls: ['commitProjectRename'] },
    { stage: 'rollback', error: 'INVALID_NATIVE_RESPONSE(rollback): missing success boolean; received undefined', calls: ['rollbackProjectRename'] },
  ]);
});

test('rename recovery routes native status commit rollback and preserves not_found', async () => {
  const missing = { success: false, operationId: ID, state: 'not_found' };
  const s = setup({
    getProjectRenameStatus: () => missing,
    commitProjectRename: () => ({ success: true, operationId: ID, state: 'committed' }),
    rollbackProjectRename: () => ({ success: true, operationId: ID, state: 'rolled_back' }),
  });
  assert.deepEqual(await s.lib.projectRename({ action: 'status', operation_id: ID }), missing);
  assert.equal((await s.lib.projectRename({ action: 'commit', operation_id: ID })).state, 'committed');
  assert.equal((await s.lib.projectRename({ action: 'rollback', operation_id: ID })).state, 'rolled_back');
  assert.deepEqual(s.calls, [['getProjectRenameStatus', ID], ['commitProjectRename', ID], ['rollbackProjectRename', ID]]);
});

async function connect(plugin, deps = {}) {
  const calls = [];
  const server = createServer({ platform: 'darwin', official: { status: () => ({ connected: true }), listTools: async () => [], callJson: async () => ({ instances: [{ instance_id: '2', project_path: '/active' }] }) }, listInstances: () => [{ pid: 7 }], callPlugin: async (...args) => { calls.push(args); return plugin(...args); }, ...deps });
  const client = new Client({ name: 'test', version: '0' });
  const [a,b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, calls, call: (name, args) => client.callTool({ name, arguments: args }) };
}

test('MCP preserves partial failure as isError, routes instance and rejects simplified adoption IDs', async () => {
  const failure = { success: false, executed: 1, results: [{ command_index: 1, error: 'native failure', internal: false }] };
  const { call, calls, client } = await connect(() => failure);
  const out = await call('managed_scene', { action: 'apply', instance_id: '2', commands: [{ command_type: 'unknown', params: {} }] });
  assert.equal(out.isError, true);
  assert.deepEqual(JSON.parse(out.content[0].text), failure);
  assert.deepEqual(calls[0], ['managed_scene', { action: 'apply', commands: [{ command_type: 'unknown', params: {} }] }, { projectPath: '/active' }]);
  assert.equal((await call('managed_scene', { action: 'adopt', objects: [{ object_id: 'x', guid: 'o1' }] })).isError, true);
  assert.equal((await call('managed_scene', { action: 'apply', commands: [{ command_type: 'x', params: {}, unexpected: 1 }] })).isError, true);
  assert.equal(calls.length, 1);
  const found = await call('tool_search', { query: '受管 场景 批量 接管' });
  assert.match(found.content[0].text, /managed_scene/);
  await client.close();
});

test('MCP rename inspects without windows and returns native missing status as error', async () => {
  const s = renameSetup();
  const c = await connect(() => ({ success: false, operationId: ID, state: 'not_found' }));
  const result = await c.call('project_rename', { action: 'status', operation_id: ID });
  assert.equal(result.isError, true);
  assert.deepEqual(c.calls[0], ['project_rename', { action: 'status', operation_id: ID }, { pid: 7 }]);
  await c.client.close();
  const offline = await connect(() => { throw Error('must not call plugin'); }, { listInstances: () => [] });
  const info = await offline.call('project_rename', { action: 'inspect', path: s.oldPath });
  assert.equal(JSON.parse(info.content[0].text).project_id, 'project-id');
  assert.equal(offline.calls.length, 0);
  await offline.client.close();
});

test('MCP rename refuses open source or destination before a native write', async () => {
  for (const projectPath of ['/closed/old', '/closed/new']) {
    const c = await connect(method => { assert.equal(method, 'status'); return { projectPath }; });
    const result = await c.call('project_rename', { action: 'rename', path: '/closed/old', new_name: 'new', expected_project_id: 'project-id', operation_id: ID });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /PROJECT_OPEN/);
    assert.deepEqual(c.calls.map(c => c[0]), ['status']);
    await c.client.close();
  }
});
