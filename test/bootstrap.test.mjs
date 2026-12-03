import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from './tmp.mjs';

const macTest = (name, fn) => test(name, { skip: process.platform !== 'darwin' && 'requires macOS bash and utilities' }, fn);
const INSTALLER = fileURLToPath(new URL('../install.sh', import.meta.url));
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const executable = (file, source) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source, { mode: 0o755 });
};

// Real shell, tar extraction and checksum verification, with only network/npm/OS
// detection replaced. The isolated PATH deliberately contains no Node by default.
function fixture({ arch = 'arm64', systemVersion, cached = false, failure = '', platform = 'Darwin', stateOverride = true } = {}) {
  const root = fs.realpathSync(tmpdir('xs-bootstrap-'));
  const home = path.join(root, "home with spaces ' and $cash");
  const state = stateOverride ? path.join(root, "state with spaces ' and $cash") : path.join(home, '.xiangsu-mcp-plus');
  const bin = path.join(root, 'tools');
  fs.mkdirSync(bin);
  const helper = path.join(root, 'fake-tools.mjs');
  fs.writeFileSync(helper, `
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const [mode, ...args] = process.argv.slice(2);
const root = process.env.XS_FIXTURE;
fs.appendFileSync(path.join(root, 'events.jsonl'), JSON.stringify({ mode, args }) + '\\n');
if (mode === 'uname') {
  console.log(args[0] === '-s' ? process.env.XS_PLATFORM : process.env.XS_ARCH);
} else if (mode === 'probe') {
  Object.defineProperty(process.versions, 'node', { value: args[0] });
  vm.runInThisContext(args[1]);
} else if (mode === 'curl') {
  if (process.env.XS_FAILURE === 'download') { console.error('fixture: download failed'); process.exit(22); }
  const url = args.find((arg) => arg.startsWith('https://'));
  const dest = args[args.indexOf('-o') + 1];
  const name = path.basename(url);
  fs.copyFileSync(path.join(root, name), dest);
  if (process.env.XS_FAILURE === 'checksum' && name.endsWith('.tar.gz')) fs.appendFileSync(dest, 'corrupt');
} else if (mode === 'npm') {
  if (args[0] === '--version') { console.log('11.0.0'); process.exit(0); }
  if (process.env.XS_FAILURE === 'npm') { console.error('fixture: npm failed'); process.exit(42); }
  if (process.env.XS_FAILURE !== 'missing-entry') {
    const app = args[args.indexOf('--prefix') + 1];
    const server = path.join(app, 'node_modules/@muqian/xiangsu-mcp-plus/src/server.mjs');
    fs.mkdirSync(path.dirname(server), { recursive: true });
    fs.writeFileSync(server, 'console.log(JSON.stringify({ args: process.argv.slice(2), state: process.env.XIANGSU_MCP_PLUS_STATE, path: process.env.PATH }));');
  }
} else { throw Error('Unknown fixture tool ' + mode); }
`);
  const tool = (mode) => `#!/bin/bash\nexec ${quote(process.execPath)} ${quote(helper)} ${mode} "$@"\n`;
  for (const name of ['uname', 'curl']) executable(path.join(bin, name), tool(name));
  for (const name of ['mkdir', 'dirname', 'mktemp', 'awk', 'shasum', 'tar', 'gzip', 'rm', 'mv', 'chmod']) {
    const actual = execFileSync('/bin/bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
    fs.symlinkSync(actual, path.join(bin, name));
  }
  const makeRuntime = (runtimeBin, version) => {
    executable(path.join(runtimeBin, 'node'), `#!/bin/bash\nif [ "$1" = -e ]; then\n  exec ${quote(process.execPath)} ${quote(helper)} probe ${quote(version)} "$2"\nfi\nexec ${quote(process.execPath)} "$@"\n`);
    executable(path.join(runtimeBin, 'npm'), tool('npm'));
  };
  if (systemVersion) makeRuntime(bin, systemVersion);
  if (cached) makeRuntime(path.join(state, 'node/bin'), '24.0.0');
  const target = arch === 'x86_64' ? 'x64' : 'arm64';
  const archive = `node-v24.0.0-darwin-${target}.tar.gz`;
  const archiveRoot = path.join(root, archive.slice(0, -7));
  makeRuntime(path.join(archiveRoot, 'bin'), '24.0.0');
  execFileSync('tar', ['-czf', path.join(root, archive), '-C', root, path.basename(archiveRoot)]);
  const hash = createHash('sha256').update(fs.readFileSync(path.join(root, archive))).digest('hex');
  const checksum = `${hash}  ${archive}\n`;
  fs.writeFileSync(path.join(root, 'SHASUMS256.txt'), failure === 'manifest' ? '' : failure === 'duplicate' ? checksum.repeat(2) : checksum);
  const env = { ...process.env, HOME: home, PATH: bin, XS_FIXTURE: root, XS_ARCH: arch, XS_PLATFORM: platform, XS_FAILURE: failure };
  delete env.XIANGSU_MCP_PLUS_STATE;
  if (stateOverride) env.XIANGSU_MCP_PLUS_STATE = state;
  return {
    root, state, bin, env, archive,
    run: (...args) => spawnSync('/bin/bash', [INSTALLER, ...args], { env, encoding: 'utf8', timeout: 30000 }),
    events: () => fs.existsSync(path.join(root, 'events.jsonl')) ? fs.readFileSync(path.join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : [],
    launch: (...args) => spawnSync(path.join(state, 'bin/xiangsu-mcp-plus'), args, { env: { ...env, PATH: '/usr/bin:/bin', XIANGSU_MCP_PLUS_STATE: '/wrong-state' }, encoding: 'utf8', timeout: 10000 }),
  };
}

function succeeded(result) {
  assert.equal(result.status, 0, `${result.error || ''}\n${result.stdout}\n${result.stderr}`);
}

function installed(result) {
  succeeded(result);
  assert.match(result.stdout, /安装完成，MCP 启动路径/);
}

for (const arch of ['arm64', 'x86_64']) {
  macTest(`no Node: downloads and verifies the ${arch} runtime, launches with a desktop PATH, reuses it on reinstall`, () => {
    const f = fixture({ arch, stateOverride: false });
    assert.equal(fs.existsSync(path.join(f.bin, 'node')), false);
    installed(f.run());
    assert.ok(fs.existsSync(path.join(f.state, 'node/bin/node')));
    const downloads = f.events().filter((e) => e.mode === 'curl');
    assert.deepEqual(downloads.map((e) => e.args.find((arg) => arg.startsWith('https://'))), [
      'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt',
      `https://nodejs.org/dist/v24.0.0/${f.archive}`,
    ]);
    const launched = f.launch('argument with spaces', '$literal');
    succeeded(launched);
    const value = JSON.parse(launched.stdout);
    assert.deepEqual(value.args, ['argument with spaces', '$literal']);
    assert.equal(value.state, f.state);
    assert.equal(value.path.split(':')[0], path.join(f.state, 'node/bin'));
    installed(f.run('@muqian/xiangsu-mcp-plus@0.10.0'));
    assert.equal(f.events().filter((e) => e.mode === 'curl').length, 2);
    assert.equal(f.events().filter((e) => e.mode === 'npm' && e.args[0] === 'install').at(-1).args.at(-1), '@muqian/xiangsu-mcp-plus@0.10.0');
    assert.deepEqual(fs.readdirSync(f.state).filter((name) => name.startsWith('.install.')), []);
  });
}

macTest('old Node is left intact and replaced by a private runtime for the MCP', () => {
  const f = fixture({ systemVersion: '22.0.0' });
  const before = fs.readFileSync(path.join(f.bin, 'node'));
  installed(f.run());
  assert.ok(fs.existsSync(path.join(f.state, 'node/bin/node')));
  assert.deepEqual(fs.readFileSync(path.join(f.bin, 'node')), before);
  succeeded(f.launch());
});

macTest('compatible system Node/npm are reused without downloading; override paths and fixed package specs work', () => {
  const f = fixture({ systemVersion: '26.0.0' });
  installed(f.run('@muqian/xiangsu-mcp-plus@0.10.0'));
  assert.equal(f.events().some((e) => e.mode === 'curl'), false);
  assert.equal(fs.existsSync(path.join(f.state, 'node')), false);
  const launched = f.launch();
  succeeded(launched);
  assert.equal(JSON.parse(launched.stdout).path.split(':')[0], f.bin);
  assert.equal(JSON.parse(launched.stdout).state, f.state);
});

macTest('a cached private runtime takes priority over system Node', () => {
  const f = fixture({ cached: true, systemVersion: '26.0.0' });
  installed(f.run());
  assert.equal(f.events().some((e) => e.mode === 'curl'), false);
  const launched = f.launch();
  succeeded(launched);
  assert.equal(JSON.parse(launched.stdout).path.split(':')[0], path.join(f.state, 'node/bin'));
});

macTest('Node without npm gets a complete private runtime', () => {
  const f = fixture({ systemVersion: '24.0.0' });
  fs.rmSync(path.join(f.bin, 'npm'));
  installed(f.run());
  assert.ok(fs.existsSync(path.join(f.state, 'node/bin/npm')));
  succeeded(f.launch());
});

macTest('a failed npm upgrade reports failure even when an older server and launcher exist', () => {
  const f = fixture({ cached: true });
  installed(f.run());
  const launcher = path.join(f.state, 'bin/xiangsu-mcp-plus');
  const before = fs.readFileSync(launcher);
  f.env.XS_FAILURE = 'npm';
  const result = f.run();
  assert.equal(result.status, 42, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /安装完成/);
  assert.deepEqual(fs.readFileSync(launcher), before);
  succeeded(f.launch());
  assert.deepEqual(fs.readdirSync(f.state).filter((name) => name.startsWith('.install.')), []);
});

for (const [failure, error] of [
  ['download', /fixture: download failed/],
  ['manifest', /未找到唯一匹配/],
  ['duplicate', /未找到唯一匹配/],
  ['checksum', /FAILED/],
  ['npm', /fixture: npm failed/],
  ['missing-entry', /未找到 MCP 服务入口/],
]) {
  macTest(`${failure} failure exits nonzero, cleans temporary files and does not report success`, () => {
    const f = fixture({ failure });
    const result = f.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stdout + result.stderr, error);
    assert.doesNotMatch(result.stdout, /安装完成/);
    assert.equal(fs.existsSync(path.join(f.state, 'bin/xiangsu-mcp-plus')), false);
    assert.deepEqual(fs.readdirSync(f.state).filter((name) => name.startsWith('.install.')), []);
    if (['download', 'manifest', 'duplicate', 'checksum'].includes(failure)) {
      assert.equal(f.events().some((e) => e.mode === 'npm' && e.args[0] === 'install'), false);
      assert.equal(fs.existsSync(path.join(f.state, 'node')), false);
    }
  });
}

for (const options of [{ platform: 'Linux' }, { arch: 'aarch64' }]) {
  macTest(`unsupported platform/architecture is rejected before installing: ${JSON.stringify(options)}`, () => {
    const f = fixture(options);
    assert.notEqual(f.run().status, 0);
    assert.equal(fs.existsSync(f.state), false);
    assert.equal(f.events().some((e) => ['curl', 'npm'].includes(e.mode)), false);
  });
}
