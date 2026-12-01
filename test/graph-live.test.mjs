import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Library, M } = require('../editor-plugin/library.cjs');

function setup(options = {}) {
  const fields = [
    { property: 'amount', type: 'Number', readonly: false, range: [0, 1], step: 0.01, value: { type: 'Number', data: 0.5 } },
    { property: 'loop', type: 'Boolean', readonly: false, value: { type: 'Boolean', data: true } },
    { property: 'caption', type: 'String', readonly: false, value: { type: 'String', data: 'hello' } },
    { property: 'locked', type: 'Number', readonly: true, value: { type: 'Number', data: 1 } },
  ];
  const calls = [], undo = [];
  class Get { executeSync() {} }
  class Set { executeSync() {} }
  const modules = {
    [M.commands]: { CommandExecutor: { executeCommand: async (name, args) => {
      calls.push([name, structuredClone(args)]);
      if (options.error && name === 'SetSurfaceGraphProperties') return { data: { error: [{ message: 'native rejected' }] } };
      if (name === 'GetSurfaceGraphProperties') return { data: { output: options.malformed ? {} : { dynamic_properties: structuredClone(fields) } } };
      const update = args.properties[0], field = fields.find(f => f.property === update.property);
      const next = options.canonical ?? update.value.data;
      if (!options.dropWrite) field.value.data = next;
      return { data: { output: { guid: args.guid, changes: [{ property: update.property, oldValue: 0.5, newValue: next }] } } };
    } } },
    [M.surfaceGraphCommands]: { GetSurfaceGraphPropertiesCommand: Get, SetSurfaceGraphPropertiesCommand: Set },
    [M.ef]: { UndoSystem: { instance: { start: label => undo.push(['start', label]), end: () => undo.push(['end']) } } },
  };
  const lib = new Library(name => { if (!modules[name]) throw Error('MODULE_NOT_FOUND: ' + name); return modules[name]; });
  return { lib, calls, undo, fields, modules };
}

test('live inspect returns the Inspector fields and constraints without file/project dependencies', async () => {
  const { lib, calls, fields, modules } = setup();
  delete modules[M.surfaceGraphCommands].SetSurfaceGraphPropertiesCommand;
  delete modules[M.ef];
  const out = await lib.graphParams({ action: 'inspect', component_guid: 'component-real' });
  assert.deepEqual(out, { source: 'live', component_guid: 'component-real', dynamic_properties: fields });
  assert.deepEqual(calls, [['GetSurfaceGraphProperties', { guid: 'component-real' }]]);
  await assert.rejects(lib.graphParams({ action: 'set', component_guid: 'component-real', param_name: 'amount', value: 0 }), /INCOMPATIBLE_EDITOR/);
});

test('live discovery returns usable raw GUIDs and only SurfaceGraphScript components', async () => {
  const { lib, modules, fields, calls } = setup();
  const project = { path: '/tmp/live-discovery' };
  modules[M.ef].ProjectManager = { getInstance: () => ({ hasActiveProject: () => true, getCurrentActiveProject: () => project }) };
  modules[M.scene] = { SceneModule: { getEditingSceneService: () => ({ sceneEditor: { getAllComponentEditors: () => [
    { extraType: 'SurfaceGraphScript', guid: 'raw-native-guid', sceneObject: { name: 'effect', parent: { name: 'post', parent: null } } },
    { extraType: 'Camera', guid: 'not-a-graph' },
  ] } }) } };
  assert.deepEqual(await lib.graphParams({ action: 'inspect', live: true }), { source: 'live', components: [{ component_guid: 'raw-native-guid', object_path: 'post/effect', dynamic_properties: fields }] });
  assert.deepEqual(calls, [['GetSurfaceGraphProperties', { guid: 'raw-native-guid' }]]);
  await assert.rejects(lib.graphParams({ action: 'set', live: true, param_name: 'loop', value: false }), /component_guid.*required/);
});

test('live writes preserve zero, false and empty strings, use native serialized types and read back independently', async () => {
  for (const [property, value, type] of [['amount', 0, 'Number'], ['loop', false, 'Boolean'], ['caption', '', 'String']]) {
    const { lib, calls, undo } = setup();
    const result = await lib.graphParams({ action: 'set', component_guid: 'component-real', param_name: property, value });
    assert.deepEqual(calls.map(c => c[0]), ['GetSurfaceGraphProperties', 'SetSurfaceGraphProperties', 'GetSurfaceGraphProperties']);
    assert.deepEqual(calls[1][1], { guid: 'component-real', properties: [{ property, value: { type, data: value } }] });
    assert.equal(result.updated, true);
    assert.equal(result.param.value.data, value);
    assert.deepEqual(undo, [['start', `graph_params: ${property}`], ['end']]);
  }
  const { lib } = setup({ canonical: 0.10000000149 });
  assert.equal((await lib.graphParams({ action: 'set', component_guid: 'c', param_name: 'amount', value: 0.1 })).param.value.data, 0.10000000149);
});

test('live writes reject unknown/readonly/unreadable fields and missing values before mutation', async () => {
  const { lib, calls, fields, undo } = setup();
  fields.push({ property: 'broken', type: 'Number', error: 'field unavailable' });
  for (const [param_name, value, error] of [['unknown', 0, /GRAPH_PARAM_NOT_FOUND/], ['locked', 0, /GRAPH_PARAM_READONLY/], ['broken', 0, /GRAPH_PARAM_UNAVAILABLE/], ['amount', undefined, /value is required/]]) {
    await assert.rejects(lib.graphParams({ action: 'set', component_guid: 'c', param_name, value }), error);
  }
  assert.equal(calls.some(c => c[0] === 'SetSurfaceGraphProperties'), false);
  assert.deepEqual(undo, []);
  await assert.rejects(lib.graphParams({ action: 'inspect', component_guid: 'c', graph_path: 'Assets/x.surfacegraph' }), /mutually exclusive/);
  await assert.rejects(lib.graphParams({ action: 'inspect', component_guid: '' }), /must be non-empty/);
});

test('ignored writes, native failures and malformed reads fail loudly with the undo scope closed', async () => {
  for (const [options, error] of [[{ dropWrite: true }, /GRAPH_PARAM_NOT_APPLIED/], [{ error: true }, /native rejected/]]) {
    const { lib, undo } = setup(options);
    await assert.rejects(lib.graphParams({ action: 'set', component_guid: 'c', param_name: 'amount', value: 0 }), error);
    assert.deepEqual(undo.at(-1), ['end']);
  }
  const { lib } = setup({ malformed: true });
  await assert.rejects(lib.graphParams({ action: 'inspect', component_guid: 'c' }), /GRAPH_LIVE_BAD_RESPONSE/);
});
