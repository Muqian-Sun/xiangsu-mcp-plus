// Captured by executing the Mac editor-10.0.0 implementation, not generated from this branch.
import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.mjs';
const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/mac-10.0.0-contract.json', import.meta.url), 'utf8'));

test('all Mac editor-10.0.0 extension tools retain their names, schemas and annotations on either OS', async t => {
  const server = createServer({ flatTools: true, frontApp: async () => null, official: { listTools: async () => [], status: () => ({ connected: false }) } });
  const client = new Client({ name: 'platform-parity', version: '1' });
  t.after(async () => { await client.close(); await server.close(); });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const actual = tools.map(({ name, inputSchema, outputSchema, annotations }) => ({ name, inputSchema, ...(outputSchema ? { outputSchema } : {}), ...(annotations ? { annotations } : {}) })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  assert.deepEqual(actual, baseline.tools);
});

test('all Mac editor-10.0.0 plugin RPC methods remain registered and executable on either OS', () => {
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
