import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CapabilityAtlas, readAiCapabilities } from '../src/capabilities.mjs';
import { createServer } from '../src/server.mjs';
import { tmpdir } from './tmp.mjs';

const list = { profile_id: 'material_image', default_algorithm_id: 'image-a', algorithms: [{ algorithm_id: 'image-a', display_name: 'Image A' }], has_more: true, next_page_token: 'next-exact', catalog_revision: 'catalog-v1' };
const detail = { profile_id: 'material_video', algorithm: { algorithm_id: 'video-a', display_name: 'Video A' }, capability_revision: 'detail-v2', fields: [{ key: 'duration', type: 'enum', values: [5, 10] }], defaults: { duration: 5 }, input_ports: [{ port: 'source_image', min_count: 1, max_count: 1 }], output_constraints: { max_duration_seconds: 10 } };

test('offline atlas discovers both AI profiles and their official entry point', () => {
  const atlas = new CapabilityAtlas({ stateDir: tmpdir('xs-ai-map-'), editorVersion: '9.9.1' });
  const pipelines = atlas.overview().ai_pipelines;
  for (const id of ['material_image', 'material_video']) {
    const p = pipelines.find(p => p.profile_id === id);
    assert.deepEqual(p.tools, ['dyeh_ai_assets_tools']);
    assert.match(p.discover, /editor_capabilities/);
    assert.ok(atlas.search({ query: id }).ai_pipelines.some(p => p.profile_id === id));
  }
  assert.ok(atlas.search({ query: '图生视频' }).ai_pipelines.some(p => p.profile_id === 'material_video'));
  assert.ok(atlas.fromFunctions(['素材图片', '图生视频']).mappings.every(m => m.tools.includes('editor_capabilities / dyeh_ai_assets_tools')));
});

test('live catalogs forward exact paging tokens and details preserve native fields and constraints', async () => {
  const calls = [];
  const official = { callJson: async (name, args) => { calls.push([name, args]); return { ok: true, trace_id: 'trace', data: calls.length === 1 ? list : detail }; } };
  const first = await readAiCapabilities({ official, instance_id: '2', profile_id: 'material_image', page_token: 'prior-exact', limit: 7 });
  assert.deepEqual(calls[0], ['dyeh_ai_assets_tools', { instance_id: '2', operation: 'get_dyeh_effect_generation', params: { action: 'capabilities', profile_id: 'material_image', query_mode: 'algorithm_list', page_size: 7, page_token: 'prior-exact' } }]);
  assert.equal(first.source, 'official_live');
  assert.equal(first.next_page_token, 'next-exact');
  const second = await readAiCapabilities({ official, instance_id: '2', profile_id: 'material_video', algorithm_id: 'video-a' });
  assert.deepEqual(calls[1][1].params, { action: 'capabilities', profile_id: 'material_video', query_mode: 'algorithm_detail', algorithm_id: 'video-a' });
  assert.deepEqual(second.fields, detail.fields);
  assert.deepEqual(second.defaults, { duration: 5 });
  assert.deepEqual(second.input_ports, detail.input_ports);
  assert.deepEqual(second.output_constraints, { max_duration_seconds: 10 });
  assert.equal(second.capability_revision, 'detail-v2');
});

test('live queries do not reuse account catalog data and surface missing cursors and business errors', async () => {
  let count = 0;
  const official = { callJson: async () => ({ ok: true, data: { ...list, catalog_revision: `account-${++count}`, next_page_token: undefined } }) };
  const args = { official, instance_id: '1', profile_id: 'material_image' };
  assert.equal((await readAiCapabilities(args)).catalog_revision, 'account-1');
  const current = await readAiCapabilities(args);
  assert.equal(current.catalog_revision, 'account-2');
  assert.equal(current.has_more, true);
  assert.match(current.pagination_warning, /不完整/);
  await assert.rejects(readAiCapabilities({ ...args, official: { callJson: async () => ({ ok: false, error: { code: 'PROFILE_DISABLED', message: 'not enabled' } }) } }), /PROFILE_DISABLED: not enabled/);
  for (const data of [{ ...list, profile_id: 'material_video' }, { ...list, algorithms: [{}] }, { ...list, has_more: undefined }]) {
    await assert.rejects(readAiCapabilities({ ...args, official: { callJson: async () => ({ ok: true, data }) } }), /AI_CAPABILITIES_BAD_RESPONSE/);
  }
});

test('algorithm details fail closed when identity, revision or fields are missing', async () => {
  for (const data of [{ ...detail, algorithm: { algorithm_id: 'wrong' } }, { ...detail, capability_revision: undefined }, { ...detail, fields: undefined }]) {
    await assert.rejects(readAiCapabilities({ official: { callJson: async () => ({ ok: true, data }) }, instance_id: '1', profile_id: 'material_video', algorithm_id: 'video-a' }), /AI_CAPABILITIES_BAD_RESPONSE/);
  }
});

test('MCP routes AI catalog targets independently of menu refresh and rejects mixed query modes', async (t) => {
  const requests = [];
  const server = createServer({ atlas: new CapabilityAtlas({ stateDir: tmpdir('xs-ai-mcp-'), editorVersion: '9.9.1' }), listInstances: () => [],
    official: { listTools: async () => [], status: () => ({}), callJson: async (name, args) => {
      if (name === 'list_instances') return { instances: [{ instance_id: 'target', generation: '42-1', project_path: '/tmp/ai-project' }] };
      requests.push(args); return { ok: true, data: list };
    } }, callPlugin: async () => { throw Error('menu refresh must not run for a live AI query'); } });
  const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 'ai-test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]); t.after(() => client.close());
  const result = await client.callTool({ name: 'editor_capabilities', arguments: { project_path: '/tmp/ai-project', ai_profile: 'material_image', limit: 7 } });
  assert.equal(result.isError, undefined);
  assert.equal(requests[0].instance_id, 'target');
  assert.equal(requests[0].params.page_size, 7);
  assert.equal(JSON.parse(result.content[0].text).algorithms[0].algorithm_id, 'image-a');
  for (const args of [{ ai_profile: 'material_image', query: 'face' }, { algorithm_id: 'image-a' }, { ai_profile: 'material_video', algorithm_id: 'video-a', page_token: 'bad' }]) {
    const bad = await client.callTool({ name: 'editor_capabilities', arguments: args });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /INVALID_ARGUMENTS/);
  }
  assert.equal(requests.length, 1);
  const mismatch = await client.callTool({ name: 'editor_capabilities', arguments: { project_path: '/tmp/other-project', instance_id: 'target', ai_profile: 'material_image' } });
  assert.equal(mismatch.isError, true);
  assert.match(mismatch.content[0].text, /INSTANCE_PROJECT_MISMATCH/);
  assert.equal(requests.length, 1);
});

test('MCP graph_params forwards the live component and false value through its public schema', async (t) => {
  const calls = [];
  const server = createServer({ official: { listTools: async () => [], status: () => ({}), callJson: async () => ({ instances: [] }) },
    listInstances: () => [], callPlugin: async (method, params, target) => { calls.push({ method, params, projectPath: target.projectPath }); return { source: 'live', updated: true }; } });
  const [a,b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 'graph-test', version: '1' });
  await Promise.all([server.connect(a),client.connect(b)]); t.after(() => client.close());
  const r = await client.callTool({ name: 'graph_params', arguments: { project_path: '/tmp/graph-project', action: 'set', component_guid: 'raw-component', param_name: 'loop', value: false } });
  assert.equal(r.isError, undefined);
  assert.deepEqual(calls, [{ method: 'graph_params', params: { action: 'set', component_guid: 'raw-component', param_name: 'loop', value: false }, projectPath: '/tmp/graph-project' }]);
  const list = await client.callTool({ name: 'graph_params', arguments: { project_path: '/tmp/graph-project', action: 'inspect', live: true } });
  assert.equal(list.isError, undefined);
  assert.deepEqual(calls[1], { method: 'graph_params', params: { action: 'inspect', live: true }, projectPath: '/tmp/graph-project' });
});
