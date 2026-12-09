import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import shared from '../src/platform/shared.mjs';
import { isEditorApp, appKey } from '../src/platform/index.mjs';
import { startTimes, openWithApp, frontApp, activateApp } from '../src/platform/windows.mjs';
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
  assert.equal(isEditorApp({ bundle_id: 'com.ies.dyeh.orionkit' }), true);
  assert.equal(isEditorApp({ bundle_id: 'com.ies.dyeh-not-editor' }), false);
  assert.equal(appKey({ bundle_id: 'com.todesktop.cursor' }), 'com.todesktop.cursor');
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

test('native Windows PowerShell reads one live process creation time', { skip: process.platform !== 'win32' && 'requires Windows PowerShell' }, () => {
  const now = Date.now();
  const started = startTimes([process.pid]);
  assert.equal(started.size, 1);
  assert.ok(started.get(process.pid) > 0 && started.get(process.pid) <= now);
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

test('Windows launch starts the detected executable in the foreground and disables focus helpers', async t => {
  const quotedRoot = "D:\\用户's 应用\\Douyin AR";
  const quotedResources = path.win32.join(quotedRoot, 'Resources');
  const quotedExe = path.win32.join(quotedRoot, 'electron', 'Douyin AR.exe');
  t.mock.method(shared, 'appRoot', () => quotedRoot);
  t.mock.method(fs, 'existsSync', existing(quotedResources, quotedExe));
  let script;
  const started = await openWithApp('D:\\工程\\effect.dyehpj', (cmd) => {
    script = cmd;
    return '{"started":true,"pid":4321}';
  });
  assert.deepEqual(started, { started: true, pid: 4321 });
  assert.ok(script.includes(`$info.FileName = ${shared.psString(quotedExe)}`));
  assert.ok(script.includes('$info.UseShellExecute = $true'));
  assert.ok(script.includes('$info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Normal'));
  assert.doesNotMatch(script, /Minimized/);
  assert.deepEqual(await openWithApp('D:\\工程\\effect.dyehpj', () => '{"started":true,"pid":null}'), { started: true, pid: null });
  await assert.rejects(openWithApp('D:\\工程\\effect.dyehpj', () => 'not-json'), /WINDOWS_LAUNCH_UNPARSED/);
  for (const bad of ['{}', '{"started":false,"pid":1}', '{"started":true,"pid":0}', '{"started":true,"pid":"7"}']) {
    await assert.rejects(openWithApp('D:\\工程\\effect.dyehpj', () => bad), /WINDOWS_LAUNCH_FAILED/);
  }
  await assert.rejects(frontApp(), /WINDOWS_FOREGROUND_MODE/);
  await assert.rejects(activateApp({ pid: 1 }), /WINDOWS_FOREGROUND_MODE/);
});
