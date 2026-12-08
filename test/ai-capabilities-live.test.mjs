import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CapabilityAtlas, readAiCapabilities } from '../src/capabilities.mjs';
import { createServer } from '../src/server.mjs';
import { tmpdir } from './tmp.mjs';
import pluginLibrary from '../editor-plugin/library.cjs';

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

test('3D capabilities preserve live availability and native motion preset schemas', async () => {
  const calls = [];
  const motion = { profile_id: 'skeletal_animation', text_enabled: false, parameters: { motion_source: ['preset', 'video'] } };
  const preset = { algorithm_id: 'walk', name: '走路', motion_source: 'preset', parameters: { motion_source: 'preset', preset_motion_id: 'walk' } };
  const replies = [[motion], { items: [preset], next_page_token: 'next-exact' }, preset, { items: [preset] }];
  const official = { callJson: async (name, args) => { calls.push([name, args]); return { ok: true, trace_id: 'trace-3d', data: replies.shift() }; } };
  const base = { official, instance_id: '1', profile_id: 'skeletal_animation' };
  assert.deepEqual(await readAiCapabilities(base), { source: 'official_live', ...motion, trace_id: 'trace-3d' });
  const catalog = await readAiCapabilities({ ...base, query_mode: 'algorithm_list', page_token: 'prior-exact', limit: 2 });
  assert.deepEqual(catalog.items, [preset]);
  assert.equal(catalog.next_page_token, 'next-exact');
  assert.deepEqual(calls[0], ['dyeh_ai_assets_tools', { instance_id: '1', operation: 'get_dyeh_effect_generation', params: { action: 'capabilities', profile_id: 'skeletal_animation', query_mode: 'profiles' } }]);
  assert.deepEqual(calls[1][1].params, { action: 'capabilities', profile_id: 'skeletal_animation', query_mode: 'algorithm_list', page_size: 2, page_token: 'prior-exact' });
  assert.deepEqual(await readAiCapabilities({ ...base, algorithm_id: 'walk' }), { source: 'official_live', profile_id: 'skeletal_animation', ...preset, trace_id: 'trace-3d' });
  assert.match((await readAiCapabilities({ ...base, query_mode: 'algorithm_list' })).pagination_warning, /不能.*确认/);
});

test('3D queries reject incomplete identities, availability, duplicate presets and invalid modes', async () => {
  for (const data of [[], [{ profile_id: 'wrong', text_enabled: false, parameters: { motion_source: ['preset'] } }], [{ profile_id: 'skeletal_animation' }], [{ profile_id: 'skeletal_animation', text_enabled: false }]]) {
    await assert.rejects(readAiCapabilities({ official: { callJson: async () => ({ ok: true, data }) }, instance_id: '1', profile_id: 'skeletal_animation' }), /AI_CAPABILITIES_BAD_RESPONSE/);
  }
  const model = { profile_id: 'model_3d', parameters: { reference_mode: ['image', 'video'] }, video_requires_subject_confirmation: true };
  const official = { callJson: async () => ({ ok: true, data: [model] }) };
  assert.deepEqual(await readAiCapabilities({ official, instance_id: '1', profile_id: 'model_3d' }), { source: 'official_live', ...model });
  await assert.rejects(readAiCapabilities({ official: { callJson: async () => ({ ok: true, data: [{ profile_id: 'model_3d' }] }) }, instance_id: '1', profile_id: 'model_3d' }), /AI_CAPABILITIES_BAD_RESPONSE/);
  const noCall = { callJson: () => assert.fail('invalid modes must not reach the editor') };
  for (const args of [{ profile_id: 'model_3d', query_mode: 'algorithm_list' }, { profile_id: 'model_3d', limit: 2 }, { profile_id: 'skeletal_animation', query_mode: 'algorithm_detail' }, { profile_id: 'skeletal_animation', query_mode: 'algorithm_list', algorithm_id: 'walk' }]) {
    await assert.rejects(readAiCapabilities({ official: noCall, instance_id: '1', ...args }), /INVALID_ARGUMENTS/);
  }
  const preset = { algorithm_id: 'walk', name: '走路', motion_source: 'preset' };
  for (const data of [{ items: [{}] }, { items: [preset, preset] }, { items: [{ ...preset, motion_source: 'text' }] }]) {
    await assert.rejects(readAiCapabilities({ official: { callJson: async () => ({ ok: true, data }) }, instance_id: '1', profile_id: 'skeletal_animation', query_mode: 'algorithm_list' }), /AI_CAPABILITIES_BAD_RESPONSE/);
  }
  for (const data of [{ ...preset, algorithm_id: 'wrong' }, { ...preset, parameters: { preset_motion_id: 'wrong', motion_source: 'preset' } }]) {
    await assert.rejects(readAiCapabilities({ official: { callJson: async () => ({ ok: true, data }) }, instance_id: '1', profile_id: 'skeletal_animation', algorithm_id: 'walk' }), /AI_CAPABILITIES_BAD_RESPONSE/);
  }
  for (const has_more of [true, false]) {
    const out = await readAiCapabilities({ official: { callJson: async () => ({ ok: true, data: { items: [preset], has_more } }) }, instance_id: '1', profile_id: 'skeletal_animation', query_mode: 'algorithm_list' });
    assert.equal(typeof out.pagination_warning === 'string', has_more);
  }
});

test('3D atlas routes exclusively to official tools and MCP exposes capability queries', async (t) => {
  assert.equal(Object.keys(pluginLibrary.METHODS).some(name => name.startsWith('ai3d_')), false);
  assert.equal(Object.hasOwn(pluginLibrary.REQUIRED, 'ai3d'), false);
  const atlas = new CapabilityAtlas({ stateDir: tmpdir('xs-3d-map-'), editorVersion: '10.0.0' });
  for (const id of ['model_3d', 'skeletal_animation']) assert.deepEqual(atlas.overview().ai_pipelines.find(p => p.profile_id === id).tools, ['dyeh_ai_assets_tools']);
  const calls = [];
  const server = createServer({ atlas, flatTools: true, listInstances: () => [], official: { listTools: async () => [], status: () => ({}), callJson: async (name, args) => {
    if (name === 'list_instances') return { instances: [{ instance_id: '3d', generation: '42-1', project_path: '/tmp/3d-project' }] };
    calls.push(args); return { ok: true, data: args.params.profile_id === 'skeletal_animation' ? { items: [{ algorithm_id: 'walk', name: '走路', motion_source: 'preset' }] } : [{ profile_id: 'model_3d', parameters: { reference_mode: ['image', 'video'] } }] };
  } }, callPlugin: async () => assert.fail('3D uses official MCP only') });
  const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: '3d-test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]); t.after(() => client.close());
  assert.equal((await client.listTools()).tools.some(t => t.name === 'ai3d'), false);
  const result = await client.callTool({ name: 'editor_capabilities', arguments: { project_path: '/tmp/3d-project', ai_profile: 'model_3d', ai_query: 'profiles' } });
  assert.equal(result.isError, undefined);
  assert.equal(JSON.parse(result.content[0].text).profile_id, 'model_3d');
  assert.equal(calls[0].instance_id, '3d');
  assert.deepEqual(calls[0].params, { action: 'capabilities', profile_id: 'model_3d', query_mode: 'profiles' });
  const motions = await client.callTool({ name: 'editor_capabilities', arguments: { project_path: '/tmp/3d-project', ai_profile: 'skeletal_animation', ai_query: 'algorithm_list', limit: 2 } });
  assert.equal(motions.isError, undefined);
  assert.equal(JSON.parse(motions.content[0].text).items[0].algorithm_id, 'walk');
  assert.deepEqual(calls[1].params, { action: 'capabilities', profile_id: 'skeletal_animation', query_mode: 'algorithm_list', page_size: 2 });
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

test('10.0.1 profile-only AI capabilities (makeup_extract, ar_video_overlay, visual_effect) validate live profiles and fail closed', async (t) => {
  const profiles = {
    makeup_extract: { profile_id: 'makeup_extract', parts: ['rest', 'pupil', 'eyepart', 'eyelash', 'lip'], import_policies: ['manual'] },
    ar_video_overlay: { profile_id: 'ar_video_overlay', parameters: { duration_seconds: { default: 10, min: 4, max: 30 }, with_shadow: { default: false } } },
    visual_effect: { profile_id: 'visual_effect', parameters: { duration_seconds: { min: 1, max: 10, default: 5 } }, limits: { image: { max_count: 10 }, video: { max_count: 1 } } },
  };
  const calls = [];
  const official = {
    listTools: async () => [],
    status: () => ({ connected: true }),
    callJson: async (name, args) => {
      if (name === 'list_instances') return { instances: [{ instance_id: '101', generation: '88-1', project_path: '/tmp/p101' }] };
      calls.push(args);
      return { ok: true, trace_id: 'tr-101', data: [profiles[args.params.profile_id]] };
    },
  };
  const atlas = new CapabilityAtlas({ stateDir: tmpdir('xs-101-map-'), editorVersion: '10.0.1' });
  const server = createServer({ atlas, flatTools: true, listInstances: () => [], official, callPlugin: async () => assert.fail('official only') });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'p101-test', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(() => client.close());

  for (const id of ['makeup_extract', 'ar_video_overlay', 'visual_effect']) {
    const res = await client.callTool({ name: 'editor_capabilities', arguments: { project_path: '/tmp/p101', ai_profile: id } });
    assert.equal(res.isError, undefined, id);
    const body = JSON.parse(res.content[0].text);
    assert.equal(body.source, 'official_live');
    assert.equal(body.profile_id, id);
    assert.equal(body.trace_id, 'tr-101');
  }
  assert.deepEqual(calls.map((c) => c.params), [
    { action: 'capabilities', profile_id: 'makeup_extract', query_mode: 'profiles' },
    { action: 'capabilities', profile_id: 'ar_video_overlay', query_mode: 'profiles' },
    { action: 'capabilities', profile_id: 'visual_effect', query_mode: 'profiles' },
  ]);

  // Catalog queries must be rejected before hitting the editor for profile-only profiles
  const noCall = { callJson: () => assert.fail('must not reach official MCP') };
  for (const id of ['makeup_extract', 'ar_video_overlay', 'visual_effect']) {
    await assert.rejects(readAiCapabilities({ official: noCall, instance_id: '1', profile_id: id, query_mode: 'algorithm_list' }), /INVALID_ARGUMENTS/);
    await assert.rejects(readAiCapabilities({ official: noCall, instance_id: '1', profile_id: id, algorithm_id: 'x' }), /INVALID_ARGUMENTS/);
  }
  await assert.rejects(readAiCapabilities({ official: noCall, instance_id: '1', profile_id: 'nonexistent_profile' }), /INVALID_ARGUMENTS/);

  // Fail-closed on incomplete responses for each new profile
  for (const [id, bad] of [
    ['makeup_extract', { profile_id: 'makeup_extract', parts: [] }],
    ['ar_video_overlay', { profile_id: 'ar_video_overlay' }],
    ['visual_effect', { profile_id: 'visual_effect', parameters: {} }],
  ]) {
    await assert.rejects(
      readAiCapabilities({ official: { callJson: async () => ({ ok: true, data: [bad] }) }, instance_id: '1', profile_id: id }),
      /AI_CAPABILITIES_BAD_RESPONSE/,
      id,
    );
  }

  // Offline atlas covers official profiles, video_effect_preset, and vote/social_inheritance mappings
  const pipelines = atlas.overview().ai_pipelines;
  for (const id of ['makeup_extract', 'ar_video_overlay', 'visual_effect']) {
    const p = pipelines.find((x) => x.profile_id === id);
    assert.ok(p?.tools.includes('dyeh_ai_assets_tools'), id);
  }
  assert.ok(pipelines.some((x) => /video_effect_preset/.test(x.note)));
  const mapped = atlas.fromFunctions(['画面特效预设', '投票']);
  assert.match(mapped.mappings[0].notes[0], /video_effect_preset/);
  assert.match(mapped.mappings[1].notes[0], /setup_ability_runtime/);
});
