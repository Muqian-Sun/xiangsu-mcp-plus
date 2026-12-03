import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import shared from '../src/platform/shared.mjs';
import { isEditorApp, appKey } from '../src/platform/index.mjs';
import { startTimes, WindowsHost, activateApp } from '../src/platform/windows.mjs';
import fs from 'node:fs';
import './tmp.mjs';

const ROOT = 'D:\\应用 程序\\Douyin AR';
const RESOURCES = path.win32.join(ROOT, 'Resources');
const EXE = path.win32.join(ROOT, 'electron', 'Douyin AR.exe');
const existing = (...files) => file => files.includes(file);

test('Windows layout accepts a product folder, Electron folder or executable, but requires resources', () => {
  const exists = existing(RESOURCES, EXE);
  const expected = { root: ROOT, resources: RESOURCES, exe: EXE };
  for (const input of [ROOT, path.win32.dirname(EXE), EXE]) assert.deepEqual(shared.windowsLayout(input, { exists }), expected);
  const flat = path.win32.join(ROOT, 'Douyin AR.exe');
  assert.deepEqual(shared.windowsLayout(flat, { exists: existing(RESOURCES, flat) }), { ...expected, exe: flat });
  assert.equal(shared.windowsLayout(ROOT, { exists: existing(EXE) }), null);
  assert.equal(shared.windowsLayout(ROOT, { exists: existing(RESOURCES) }), null);
});

test('Windows discovery uses an explicit override, a running editor, then configured install locations', () => {
  const exists = existing(ROOT, RESOURCES, EXE);
  const unexpectedShell = () => { throw Error('UNEXPECTED_DISCOVERY'); };
  assert.equal(shared.appRoot({ platform: 'win32', env: { XIANGSU_APP: EXE }, exists, shell: unexpectedShell }), ROOT);
  assert.throws(() => shared.appRoot({ platform: 'win32', env: { XIANGSU_APP: 'Z:\\missing' }, exists, shell: unexpectedShell }), /EDITOR_NOT_FOUND/);
  assert.equal(shared.appRoot({ platform: 'win32', env: {}, exists, shell: () => JSON.stringify(EXE) }), ROOT);
  assert.equal(shared.appRoot({ platform: 'win32', env: {}, exists, shell: unexpectedShell }), ROOT, 'a live cached installation is reused');
  const programFiles = 'C:\\Program Files';
  const installed = path.win32.join(programFiles, 'Douyin AR');
  assert.equal(shared.appRoot({ platform: 'win32', env: { ProgramFiles: programFiles }, exists: existing(path.win32.join(installed, 'Resources'), path.win32.join(installed, 'Douyin AR.exe')), shell: () => '[]' }), installed);
  assert.throws(() => shared.appRoot({ platform: 'win32', env: {}, exists: () => false, shell: () => '[]' }), /EDITOR_NOT_FOUND/);
});

test('resource, user-data and path identity rules preserve native Windows paths and explicit overrides', () => {
  assert.equal(shared.resourcesRoot(ROOT, 'win32'), RESOURCES);
  assert.equal(shared.userDataRoot({ platform: 'win32', env: { LOCALAPPDATA: 'D:\\User Data' } }), 'D:\\User Data\\DouyinAR');
  assert.equal(shared.userDataRoot({ platform: 'win32', env: {}, home: 'D:\\Users\\tester' }), 'D:\\Users\\tester\\AppData\\Local\\DouyinAR');
  assert.equal(shared.userDataRoot({ platform: 'win32', env: { XIANGSU_USER_DATA: 'E:\\custom' } }), 'E:\\custom');
  const missing = () => { throw Error('ENOENT'); };
  assert.equal(shared.pathIdentity('D:\\Projects\\Demo\\..\\工程', { platform: 'win32', realpath: missing }), 'd:\\projects\\工程');
  assert.equal(shared.pathIdentity('alias', { platform: 'win32', realpath: () => 'D:\\Projects\\REAL' }), 'd:\\projects\\real');
  assert.equal(shared.psString("D:\\用户's files"), "'D:\\用户''s files'");
  assert.equal(isEditorApp({ editor: true, exe_path: EXE }), true);
  assert.equal(isEditorApp({ bundle_id: 'com.ies.dyeh.orionkit' }), true);
  assert.equal(isEditorApp({ bundle_id: 'com.ies.dyeh-not-editor' }), false);
  assert.equal(appKey({ exe_path: EXE, hwnd: '123' }), EXE);
  assert.equal(appKey({ hwnd: '123' }), 'hwnd:123');
});

test('Windows process lookup keeps zero, one and multiple results as arrays and rejects invalid records', () => {
  assert.deepEqual(startTimes([], () => { throw Error('NO_PIDS'); }), new Map());
  let script;
  assert.deepEqual(startTimes([7, 7, 8], command => { script = command; return '[{"pid":7,"started_at":123}]'; }), new Map([[7, 123]]));
  assert.match(script, /ConvertTo-Json -Compress -InputObject @\(/, 'pipeline conversion would unwrap a singleton in Windows PowerShell');
  assert.match(script, /-Filter 'ProcessId=7 OR ProcessId=8'/);
  assert.deepEqual(startTimes([7], () => '[]'), new Map());
  assert.deepEqual(startTimes([7, 8], () => '[{"pid":7,"started_at":123},{"pid":8,"started_at":456}]'), new Map([[7, 123], [8, 456]]));
  for (const pid of [0, -1, 1.5, '7', NaN]) assert.throws(() => startTimes([pid], () => { throw Error('SHOULD_NOT_EXECUTE'); }), /INVALID_PROCESS_ID/);
  for (const output of ['{}', '[{"pid":99,"started_at":1}]', '[{"pid":7,"started_at":"1"}]', '[{"pid":7,"started_at":1},{"pid":7,"started_at":2}]']) assert.throws(() => startTimes([7], () => output), /PROCESS_START_UNPARSED/);
});

function helper(t) {
  const children = [];
  const host = new WindowsHost({ spawnImpl(exe, args, options) {
    const child = new EventEmitter();
    Object.assign(child, { exe, args, options, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), requests: [], killed: false });
    child.kill = () => { child.killed = true; };
    child.stdin.on('data', bytes => child.requests.push(JSON.parse(bytes.toString())));
    children.push(child);
    return child;
  } });
  t.after(() => {
    host.close();
    for (const child of children) { child.stdout.end(); child.stdin.end(); child.stderr.end(); }
  });
  const reply = (child, request, value) => child.stdout.write(JSON.stringify({ id: request.id, value }) + '\n');
  return { host, children, reply };
}

test('Windows helper multiplexes JSON over one hidden process and reports OS errors', async t => {
  const { host, children, reply } = helper(t);
  const first = host.request('front');
  const app = { pid: 4, hwnd: '123', exe_path: "D:\\用户's files\\editor.exe" };
  const second = activateApp(app, host.request.bind(host));
  const child = children[0];
  assert.equal(children.length, 1);
  assert.equal(child.options.windowsHide, true);
  assert.equal(child.args.at(-1), fileURLToPath(new URL('../src/platform/windows.ps1', import.meta.url)));
  assert.deepEqual(child.requests.map(({ operation }) => operation), ['front', 'activate']);
  assert.deepEqual(child.requests[1].app, app);
  reply(child, child.requests[1], { activated: true });
  reply(child, child.requests[0], null);
  assert.deepEqual(await Promise.all([first, second]), [null, { activated: true }]);
  const failed = host.request('activate');
  const rejected = assert.rejects(failed, /WINDOWS_FOREGROUND_DENIED/);
  child.stdout.write(JSON.stringify({ id: child.requests.at(-1).id, error: 'WINDOWS_FOREGROUND_DENIED' }) + '\n');
  await rejected;
});

test('closing the helper rejects unfinished calls immediately and a delayed old exit cannot cancel its replacement', async t => {
  const before = process.listenerCount('exit');
  const { host, children, reply } = helper(t);
  const oldCall = host.request('front');
  const oldRejected = assert.rejects(oldCall, /WINDOWS_HOST_CLOSED/);
  const old = children[0];
  host.close();
  assert.equal(old.killed, true);
  await oldRejected;
  assert.equal(process.listenerCount('exit'), before);
  const freshCall = host.request('front');
  const fresh = children[1];
  old.emit('exit', 1);
  reply(fresh, fresh.requests[0], { pid: 8, hwnd: '88' });
  assert.deepEqual(await freshCall, { pid: 8, hwnd: '88' });
});

test('helper crashes reject callers with stderr and remove the process exit listener before a restart', async t => {
  const before = process.listenerCount('exit');
  const { host, children, reply } = helper(t);
  const crashed = host.request('front');
  const rejected = assert.rejects(crashed, /WINDOWS_HOST_EXITED: 1: fixture crash/);
  children[0].stderr.write('fixture crash');
  children[0].emit('exit', 1);
  await rejected;
  assert.equal(process.listenerCount('exit'), before);
  const fresh = host.request('front');
  reply(children[1], children[1].requests[0], null);
  assert.equal(await fresh, null);
});

test('invalid helper output is rejected rather than crashing the MCP server', async t => {
  const { host, children } = helper(t);
  for (const line of ['not JSON', 'null', '{"id":1}']) {
    const pending = host.request('front');
    const rejected = assert.rejects(pending, /WINDOWS_HOST_BAD_REPLY/);
    const child = children.at(-1);
    child.stdout.write(line + '\n');
    await rejected;
    assert.equal(child.killed, true);
  }
});

test('a helper that stops replying times out every caller and is killed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, children } = helper(t);
  const first = assert.rejects(host.request('front'), /WINDOWS_HOST_TIMEOUT: front/);
  const second = assert.rejects(host.request('activate'), /WINDOWS_HOST_TIMEOUT: front/);
  t.mock.timers.tick(15000);
  await Promise.all([first, second]);
  assert.equal(children[0].killed, true);
});

test('native Windows PowerShell reads one live process and runs the foreground helper', { skip: process.platform !== 'win32' && 'requires Windows PowerShell and user32.dll' }, async t => {
  const now = Date.now();
  const started = startTimes([process.pid]);
  assert.equal(started.size, 1);
  assert.ok(started.get(process.pid) > 0 && started.get(process.pid) <= now);
  const host = new WindowsHost();
  t.after(() => host.close());
  const front = await host.request('front');
  assert.ok(front === null || (Number.isSafeInteger(front.pid) && typeof front.hwnd === 'string'));
});


test('version discovery reads shipped metadata before consulting Windows executable metadata', t => {
  const versionFile = path.join(RESOURCES, 'dyeh-version.json');
  let version;
  t.mock.method(fs, 'existsSync', file => file === versionFile);
  t.mock.method(fs, 'readFileSync', (file, encoding) => {
    assert.equal(file, versionFile);
    assert.equal(encoding, 'utf8');
    return JSON.stringify({ version });
  });
  for (version of ['9.8.3', '9.8.3.42']) {
    assert.equal(shared.editorVersion(ROOT, { platform: 'win32', shell: () => { throw Error('UNEXPECTED_POWERSHELL'); } }), '9.8.3');
  }
  version = 'invalid';
  assert.throws(() => shared.editorVersion(ROOT, { platform: 'win32' }), /EDITOR_VERSION_UNKNOWN/);
});

test('missing version metadata uses the Windows executable rather than macOS plutil', t => {
  t.mock.method(fs, 'existsSync', existing(RESOURCES, EXE));
  let command;
  assert.equal(shared.editorVersion(ROOT, { platform: 'win32', shell: script => { command = script; return '9.8.3.42\r\n'; } }), '9.8.3');
  assert.ok(command.includes(EXE));
});

test('PowerShell invocation uses an absolute system executable and preserves Unicode scripts and output', () => {
  for (const [env, root] of [[{}, 'C:\\Windows'], [{ SystemRoot: 'E:\\System' }, 'E:\\System']]) {
    const script = 'Write-Output "测试路径"';
    let received;
    const output = shared.powershell(script, { env, exec: (...args) => { received = args; return '中文输出'; } });
    assert.equal(output, '中文输出');
    assert.equal(received[0], path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
    assert.equal(received[1].at(-2), '-EncodedCommand');
    assert.ok(Buffer.from(received[1].at(-1), 'base64').toString('utf16le').endsWith(script));
    assert.equal(received[2].windowsHide, true);
    assert.equal(received[2].encoding, 'utf8');
  }
});

test('Windows launch and foreground adapters use the detected executable and exact product boundary', async t => {
  const { openWithApp, frontApp } = await import('../src/platform/windows.mjs');
  t.mock.method(shared, 'appRoot', () => ROOT);
  t.mock.method(fs, 'existsSync', existing(RESOURCES, EXE));
  let launch;
  assert.deepEqual(await openWithApp('D:\\工程\\effect.dyehpj', async (operation, args) => { launch = { operation, args }; return { started: true }; }), { started: true });
  assert.deepEqual(launch, { operation: 'start', args: { exe: EXE } });
  const app = { pid: 12, hwnd: '44', exe_path: EXE.toUpperCase() };
  assert.deepEqual(await frontApp(async () => app), { ...app, editor: true });
  const outside = { ...app, exe_path: ROOT + '-other\\Douyin AR.exe' };
  assert.equal((await frontApp(async () => outside)).editor, false);
  assert.equal(await frontApp(async () => null), null);
});
