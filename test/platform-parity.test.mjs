// Captured by executing the Mac editor-10.0.1 implementation, not generated from this branch.
import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.mjs';
const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/mac-10.0.1-contract.json', import.meta.url), 'utf8'));

test('all Mac editor-10.0.1 extension tools retain their names, schemas and annotations on either OS', async t => {
  const server = createServer({ flatTools: true, platform: 'darwin', frontApp: async () => null, official: { listTools: async () => [], status: () => ({ connected: false }) } });
  const client = new Client({ name: 'platform-parity', version: '1' });
  t.after(async () => { await client.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const actual = tools.map(({ name, inputSchema, outputSchema, annotations }) => ({ name, inputSchema, ...(outputSchema ? { outputSchema } : {}), ...(annotations ? { annotations } : {}) })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  assert.deepEqual(actual, baseline.tools);
});

test('Windows omits the unusable rename transaction from discovery and calls', async t => {
  const forwarded = [], pluginCalls = [];
  const server = createServer({
    flatTools: false,
    platform: 'win32',
    listInstances: () => [],
    callPlugin: async (method) => { pluginCalls.push(method); throw Error('VFX_IMPORT_FORWARDED'); },
    official: {
      listTools: async () => [
        { name: 'project_rename', description: 'unexpected official collision', inputSchema: { type: 'object' } },
        { name: 'get_scene_view', description: 'Scene view', inputSchema: { type: 'object' } },
      ],
      status: () => ({ connected: true }),
      callTool: async (name) => { forwarded.push(name); throw Error('RENAME_FORWARDED'); },
    },
  });
  const client = new Client({ name: 'windows-rename', version: '1' });
  t.after(async () => { await client.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(!names.includes('project_rename'));
  const found = [];
  for (let offset = 0; offset !== null;) {
    const page = JSON.parse((await client.callTool({ name: 'tool_search', arguments: { query: 'project_rename', offset } })).content[0].text);
    found.push(...page.tools.map((tool) => tool.name));
    offset = page.next_offset;
  }
  assert.ok(!found.includes('project_rename'));
  for (const [name, args] of [
    ['tool_describe', { name: 'project_rename' }],
    ['tool_call', { name: 'project_rename', arguments: { action: 'inspect', path: '/unused' } }],
    ['project_rename', { action: 'inspect', path: '/unused' }],
  ]) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /UNKNOWN_TOOL\(project_rename\)/);
  }
  const status = JSON.parse((await client.callTool({ name: 'ext_status', arguments: {} })).content[0].text);
  assert.deepEqual(status.unsupported_tools, ['project_rename']);
  const open = JSON.parse((await client.callTool({ name: 'tool_describe', arguments: { name: 'project_open' } })).content[0].text);
  assert.match(open.description, /opens in the foreground \(not minimized/);
  assert.doesNotMatch(open.description, /focus_kept_on|Windows may briefly activate|minimized in the Dock/);
  const iconOpen = JSON.parse((await client.callTool({ name: 'tool_describe', arguments: { name: 'icon_open' } })).content[0].text);
  assert.match(iconOpen.description, /in the foreground/);
  assert.doesNotMatch(iconOpen.description, /Dock|Minimized/);
  const effectCheck = JSON.parse((await client.callTool({ name: 'tool_describe', arguments: { name: 'effect_check' } })).content[0].text);
  assert.match(effectCheck.description, /detection window in the foreground/);
  assert.doesNotMatch(effectCheck.description, /minimized, no focus/);
  const sceneView = JSON.parse((await client.callTool({ name: 'tool_describe', arguments: { name: 'get_scene_view' } })).content[0].text);
  assert.match(sceneView.description, /Refused while the project window is minimized or hidden/);
  assert.doesNotMatch(sceneView.description, /always minimized to the Dock/);
  const vfx = JSON.parse((await client.callTool({ name: 'tool_describe', arguments: { name: 'ai_vfx' } })).content[0].text);
  assert.deepEqual(vfx.inputSchema.properties.action.enum, ['submit', 'tasks', 'cancel']);
  assert.doesNotMatch(vfx.description, /action=import/);
  const blockedImport = await client.callTool({ name: 'tool_call', arguments: { name: 'ai_vfx', arguments: { action: 'import', task_id: 'wf1' } } });
  assert.equal(blockedImport.isError, true);
  assert.match(blockedImport.content[0].text, /INVALID_ARGUMENTS\(ai_vfx\)/);
  assert.deepEqual(pluginCalls, []);
  assert.deepEqual(forwarded, []);
});

test('all Mac editor-10.0.1 plugin RPC methods remain registered and executable on either OS', () => {
  const { METHODS, Library } = createRequire(import.meta.url)('../editor-plugin/library.cjs');
  assert.deepEqual(METHODS, baseline.plugin_methods);
  for (const [rpc, method] of Object.entries(baseline.plugin_methods)) assert.equal(typeof Library.prototype[method], 'function', `${rpc} -> ${method}`);
});

test('Windows path casing and separators resolve official targets and protect open projects', async t => {
  const { default: platform } = await import('../src/platform/shared.mjs');
  const identity = platform.pathIdentity;
  t.mock.method(platform, 'pathIdentity', p => identity(p, { platform: 'win32' }));
  const forwarded = [], windowPath = "\\\\SERVER\\Share\\中文工程", alias = '//server/share/中文工程';
  const server = createServer({ flatTools: true, frontApp: async () => null, listInstances: () => [{ pid: 42 }],
    callPlugin: async method => { if (method === 'status') return { projectPath: windowPath }; throw Error(`UNEXPECTED_PLUGIN_CALL: ${method}`); },
    official: {
      status: () => ({ connected: true }),
      listTools: async () => [{ name: 'parity_official', description: 'parity probe', inputSchema: { type: 'object', properties: { instance_id: { type: 'string' } }, required: ['instance_id'], additionalProperties: false } }],
      callJson: async () => ({ instances: [{ instance_id: 'win-editor', generation: '42-1', project_path: windowPath }] }),
      callTool: async (name, args) => { forwarded.push({ name, args }); return { content: [{ type: 'text', text: '{}' }] }; },
    },
  });
  const client = new Client({ name: 'windows-identity', version: '1' });
  t.after(async () => { await client.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const result = await client.callTool({ name: 'parity_official', arguments: { project_path: alias } });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.deepEqual(forwarded, [{ name: 'parity_official', args: { instance_id: 'win-editor' } }]);
  const blocked = await client.callTool({ name: 'scene_set_layer', arguments: { project_dir: alias, objects: [{ object: 'never-write', layer: 1 }] } });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /PROJECT_OPEN/);
});
