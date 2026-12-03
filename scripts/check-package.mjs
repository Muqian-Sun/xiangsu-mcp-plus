// Exercise the actual npm tarball, not the source checkout. All installs and plugin state are
// isolated; no installed editor, user plugin configuration or live project is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const pkg = read(path.join(root, 'package.json'));
assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Node.js 24+ is required');
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run via npm run check:package');
const parent = process.argv[2] ?? os.tmpdir();
assert.ok(path.isAbsolute(parent), 'Artifact directory must be absolute');
fs.mkdirSync(parent, { recursive: true });
const work = fs.mkdtempSync(path.join(parent, 'xs-package-'));
const report = { version: pkg.version, checks: [] };
const checked = (name) => { report.checks.push(name); console.log(`PASS ${name}`); };
const npm = (args, cwd = work) => {
  try {
    return execFileSync(process.execPath, [npmCli, ...args], {
      cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, npm_config_cache: path.join(work, 'npm-cache') },
      // Operational CI budget, picked rather than measured; no editor execution uses it.
      timeout: 300000,
    });
  } catch (e) {
    throw Error(`npm ${args.join(' ')} failed: ${e.stderr || e.message}`, { cause: e });
  }
};
const load = (file) => import(pathToFileURL(file).href);
const install = (spec, prefix) => npm(['install', '--prefix', prefix, '--omit=dev', '--no-audit', '--no-fund', '--package-lock=false', '--registry=https://registry.npmjs.org', spec]);
const packageAt = (prefix) => path.join(prefix, 'node_modules', ...pkg.name.split('/'));
const pluginEntry = (pluginRoot) => {
  const { plugins } = read(path.join(pluginRoot, 'plugins.config.json'));
  const entries = plugins.filter((p) => p.name === 'XiangsuMcpPlus');
  assert.equal(entries.length, 1);
  return path.join(pluginRoot, `XiangsuMcpPlus@${entries[0].version}`, 'index.js');
};

try {
  const lock = read(path.join(root, 'package-lock.json'));
  const registry = read(path.join(root, 'server.json'));
  for (const version of [lock.version, lock.packages[''].version, registry.version, ...registry.packages.map((p) => p.version)]) assert.equal(version, pkg.version);
  assert.equal(registry.packages[0].identifier, pkg.name);
  checked('package, lockfile and MCP Registry versions agree');

  const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', work], root));
  const files = packed.files.map((f) => f.path);
  assert.equal(packed.version, pkg.version);
  for (const file of ['src/server.mjs', 'scripts/install.mjs', 'install.sh', 'editor-plugin/runtime.cjs', 'editor-plugin/features/playthrough.cjs', 'src/platform/windows.mjs', 'src/platform/windows.ps1', 'src/platform/macos.mjs', 'editor-plugin/platform.cjs', 'editor-plugin/features/archive.cjs', 'CHANGELOG.md', 'server.json', 'LICENSE', 'README.md']) assert.ok(files.includes(file), `Missing ${file}`);
  for (const file of files) assert.ok(['src/', 'editor-plugin/'].some((prefix) => file.startsWith(prefix)) || ['package.json', 'scripts/install.mjs', 'install.sh', 'CHANGELOG.md', 'server.json', 'LICENSE', 'README.md'].includes(file), `Unexpected published file ${file}`);
  report.tarball = path.join(work, packed.filename);
  report.file_count = files.length;
  checked('npm tarball contains runtime and release metadata, without local config or test files');

  const prefix = path.join(work, '_npx', 'candidate');
  install(report.tarball, prefix);
  const candidate = packageAt(prefix);
  assert.equal(read(path.join(candidate, 'package.json')).version, pkg.version);
  const req = createRequire(path.join(candidate, 'package.json'));
  const { Client } = await load(req.resolve('@modelcontextprotocol/sdk/client/index.js'));
  const { StdioClientTransport } = await load(req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
  for (const mode of ['flat', 'compact']) {
    const client = new Client({ name: 'package-check', version: '1' });
    const transport = new StdioClientTransport({
      command: process.execPath, args: [path.join(candidate, pkg.bin['xiangsu-mcp-plus'])], cwd: work,
      env: { ...process.env, XIANGSU_APP: path.join(work, 'no-editor.app'), XIANGSU_MCP_PLUS_STATE: path.join(work, 'mcp-state'), XIANGSU_MCP_URL: 'http://127.0.0.1:0/mcp', XIANGSU_MCP_FLAT_TOOLS: mode === 'flat' ? '1' : '0', XIANGSU_MCP_COMPACT_TOOLS: '0' },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr.on('data', (chunk) => { stderr += chunk; });
    const json = async (name, args) => {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(!res.isError, JSON.stringify(res));
      return JSON.parse(res.content.find((c) => c.type === 'text').text);
    };
    try {
      await client.connect(transport);
      assert.equal(client.getServerVersion().version, pkg.version);
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      if (mode === 'flat') {
        const baseline = read(path.join(root, 'test/fixtures/mac-10.0.0-contract.json'));
        const actual = tools.map(({ name, inputSchema, outputSchema, annotations }) => ({ name, inputSchema, ...(outputSchema ? { outputSchema } : {}), ...(annotations ? { annotations } : {}) })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
        const expected = process.platform === 'win32' ? structuredClone(baseline.tools.filter((tool) => tool.name !== 'project_rename')) : baseline.tools;
        if (process.platform === 'win32') {
          const vfx = expected.find((tool) => tool.name === 'ai_vfx');
          assert.ok(vfx, 'Mac baseline must contain ai_vfx');
          vfx.inputSchema.properties.action.enum = ['submit', 'tasks', 'cancel'];
          vfx.inputSchema.properties.action.description = 'Operation: submit, tasks, or cancel.';
          vfx.inputSchema.properties.task_id.description = 'tasks (optional single) / cancel (required): task_id.';
        }
        assert.deepEqual(actual, expected, 'Packed tools must preserve the supported editor-10.0.0 contracts');
      }
      for (const name of ['editor_capabilities', 'graph_params', 'managed_scene', 'compile_check', 'playthrough_test', ...(process.platform === 'win32' ? [] : ['project_rename'])]) {
        if (mode === 'flat') assert.ok(names.includes(name), `Missing ${name}`);
        else assert.equal((await json('tool_describe', { name })).name, name);
      }
      if (process.platform === 'win32' && mode === 'flat') assert.ok(!names.includes('project_rename'), 'Windows must not advertise the unusable rename transaction');
      const { contents } = await client.readResource({ uri: 'xiangsu://capabilities' });
      assert.ok(contents.length > 0 && contents[0].text.length > 0);
      const status = await json('ext_status', {});
      assert.equal(status.plugin_install.action, 'failed');
      assert.match(status.plugin_install.error, /EDITOR_NOT_FOUND/);
      const panel = { out_dir: path.join(work, 'images', mode), items: [{ file: 'smoke.png', width: 32, height: 32, radius: 0, fill: '#33aa77' }] };
      const rendered = mode === 'flat' ? await json('ui_panel', panel) : await json('tool_call', { name: 'ui_panel', arguments: panel });
      const { PNG } = req('pngjs');
      const image = PNG.sync.read(fs.readFileSync(rendered.images[0].file));
      assert.deepEqual([image.width, image.height], [32, 32]);
      assert.deepEqual([...image.data.subarray((16 * 32 + 16) * 4, (16 * 32 + 16) * 4 + 4)], [51, 170, 119, 255]);
      report[`${mode}_tools`] = names;
      checked(`fresh install: ${mode} MCP handshake, new tool discovery, capability resource and native PNG rendering`);
    } catch (e) {
      throw Error(`${mode} MCP check failed: ${e.message}\n${stderr}`, { cause: e });
    } finally { await client.close(); }
  }

  const { ensurePlugin } = await load(path.join(candidate, 'src/plugininstall.mjs'));
  const stateRoot = path.join(work, 'plugin-state');
  const freshRoot = path.join(work, 'plugins-fresh');
  fs.mkdirSync(freshRoot);
  const fresh = ensurePlugin({ pluginRoot: freshRoot, stateRoot });
  assert.equal(fresh.action, 'installed');
  assert.equal(fresh.version, pkg.version);
  const before = fs.readFileSync(pluginEntry(freshRoot));
  assert.equal(ensurePlugin({ pluginRoot: freshRoot, stateRoot }).action, 'kept');
  assert.deepEqual(fs.readFileSync(pluginEntry(freshRoot)), before);
  checked('fresh plugin installation and same-version no-op');

  const oldPrefix = path.join(work, '_npx', 'previous');
  install(`${pkg.name}@0.9.0`, oldPrefix);
  const previous = packageAt(oldPrefix);
  assert.equal(read(path.join(previous, 'package.json')).version, '0.9.0');
  const oldInstaller = await load(path.join(previous, 'src/plugininstall.mjs'));
  const upgradeRoot = path.join(work, 'plugins-upgrade');
  fs.mkdirSync(upgradeRoot);
  const other = { name: 'Other', version: '1.0.0', loadOnStartup: true };
  fs.writeFileSync(path.join(upgradeRoot, 'plugins.config.json'), JSON.stringify({ plugins: [other] }));
  assert.equal(oldInstaller.ensurePlugin({ pluginRoot: upgradeRoot, stateRoot }).version, '0.9.0');
  const upgraded = ensurePlugin({ pluginRoot: upgradeRoot, stateRoot });
  assert.equal(upgraded.action, 'installed');
  assert.equal(upgraded.version, pkg.version);
  assert.equal(fs.existsSync(path.join(upgradeRoot, 'XiangsuMcpExt@0.3.0')), false);
  assert.deepEqual(read(path.join(upgradeRoot, 'plugins.config.json')).plugins.filter((p) => p.name === 'Other'), [other]);
  assert.equal(read(path.join(path.dirname(pluginEntry(upgradeRoot)), 'install.json')).code, upgraded.code);
  // Old-name 0.9.0 cannot recognize Plus. Exercise its real reinstall, then make sure the
  // current installer cleans it up without downgrading the already-installed Plus bridge.
  assert.equal(oldInstaller.ensurePlugin({ pluginRoot: upgradeRoot, stateRoot }).action, 'installed');
  const cleaned = ensurePlugin({ pluginRoot: upgradeRoot, pkgRoot: previous, stateRoot });
  assert.equal(cleaned.action, 'installed');
  assert.equal(cleaned.version, pkg.version);
  assert.equal(cleaned.code, upgraded.code);
  assert.equal(fs.existsSync(path.join(upgradeRoot, 'XiangsuMcpExt@0.3.0')), false);
  assert.deepEqual(read(path.join(upgradeRoot, 'plugins.config.json')).plugins.map((p) => p.name), ['Other', 'XiangsuMcpPlus']);
  assert.equal(ensurePlugin({ pluginRoot: upgradeRoot, stateRoot }).action, 'kept');
  assert.equal(ensurePlugin({ pluginRoot: upgradeRoot, stateRoot, force: true }).action, 'installed');
  checked('actual npm 0.9.0 plugin upgrade, other-plugin preservation, downgrade prevention and forced reinstall');

  fs.rmSync(path.join(work, '_npx'), { recursive: true });
  const Plugin = createRequire(import.meta.url)(pluginEntry(upgradeRoot));
  assert.equal(typeof Plugin.prototype.initPlugin, 'function');
  const { METHODS } = createRequire(import.meta.url)(path.join(upgraded.code, 'library.cjs'));
  for (const name of ['graph_params', 'managed_scene', 'compile_check', 'playthrough_run']) assert.equal(typeof METHODS[name], 'string', `Missing plugin method ${name}`);
  // The editor copy needs its own pure-JS dependencies after the original npm tree is gone.
  const stableRequire = createRequire(path.join(upgraded.code, 'library.cjs'));
  for (const dependency of ['adm-zip', 'image-size']) assert.equal(path.relative(fs.realpathSync(upgraded.code), stableRequire.resolve(dependency)).split(path.sep)[0], 'node_modules', `Dependency escaped stable plugin: ${dependency}`);
  const { readArchive } = stableRequire('./features/archive.cjs');
  const zipFile = path.join(work, 'stable-archive.zip'), zip = new (stableRequire('adm-zip'))();
  zip.addFile('中文 [01].txt', Buffer.from('stable plugin')); zip.writeZip(zipFile);
  assert.equal(readArchive(zipFile).get('中文 [01].txt').toString(), 'stable plugin');
  report.plugin_code = upgraded.code;
  report.plugin_entry = pluginEntry(upgradeRoot);
  checked('generated plugin entry and new feature modules load after deleting both npx caches');
  report.passed = true;
} finally {
  fs.writeFileSync(path.join(work, 'report.json'), JSON.stringify(report, null, 2));
  if (process.argv[2]) console.log(`Artifacts: ${work}`);
  else fs.rmSync(work, { recursive: true, force: true });
}
