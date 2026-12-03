'use strict';
// Shared by the stdio server and the editor plugin, including copies outside the npx cache.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function powershell(script, { exec = execFileSync, env = process.env } = {}) {
  const exe = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return exec(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); " + script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
}

const psString = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// The editor's Windows launcher resolves <root>/Resources and accepts its exe either at
// <root>/Douyin AR.exe or <root>/electron/Douyin AR.exe (packaged McpTool path resolver).
function windowsLayout(root, { exists = fs.existsSync, api = path.win32 } = {}) {
  if (api.extname(root).toLowerCase() === '.exe') root = api.dirname(root);
  if (api.basename(root).toLowerCase() === 'electron') root = api.dirname(root);
  const resources = api.join(root, 'Resources');
  const exes = [api.join(root, 'electron', 'Douyin AR.exe'), api.join(root, 'Douyin AR.exe')];
  const exe = exes.find(exists);
  return exe && exists(resources) ? { root, resources, exe } : null;
}

let discovered;
function appRoot({ platform = process.platform, env = process.env, exists = fs.existsSync, shell = powershell } = {}) {
  if (env.XIANGSU_APP) {
    if (platform !== 'win32') return env.XIANGSU_APP;
    const layout = windowsLayout(env.XIANGSU_APP, { exists });
    if (!layout) throw Error(`EDITOR_NOT_FOUND: ${env.XIANGSU_APP} (expected Douyin AR.exe and Resources)`);
    return layout.root;
  }
  if (platform !== 'win32') return '/Applications/Douyin AR.app';
  if (discovered && exists(discovered)) return discovered;
  // A running editor is authoritative for non-default installation drives.
  const running = JSON.parse(shell("@(Get-CimInstance Win32_Process -Filter \"Name='Douyin AR.exe'\" | Where-Object { $_.ExecutablePath } | Select-Object -ExpandProperty ExecutablePath -Unique) | ConvertTo-Json -Compress", { env }) || '[]');
  const candidates = [...(Array.isArray(running) ? running : [running]),
    ...[env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((p) => path.win32.join(p, 'Douyin AR'))];
  const found = candidates.map((p) => windowsLayout(p, { exists })).find(Boolean);
  if (!found) throw Error(`EDITOR_NOT_FOUND: ${candidates.join('; ')}; set XIANGSU_APP to the product folder containing Resources`);
  discovered = found.root;
  return found.root;
}

function resourcesRoot(root = appRoot(), platform = process.platform) {
  const api = platform === 'win32' ? path.win32 : path;
  return api.join(root, ...(platform === 'win32' ? ['Resources'] : ['Contents', 'Resources']));
}

function userDataRoot({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (env.XIANGSU_USER_DATA) return env.XIANGSU_USER_DATA;
  return platform === 'win32' ? path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'DouyinAR') : path.join(home, 'Library', 'Application Support', 'DouyinAR');
}

function editorVersion(root = appRoot(), { platform = process.platform, shell = powershell } = {}) {
  const versionFile = path.join(resourcesRoot(root, platform), 'dyeh-version.json');
  let version;
  if (fs.existsSync(versionFile)) version = JSON.parse(fs.readFileSync(versionFile, 'utf8')).version;
  else if (platform === 'win32') {
    const layout = windowsLayout(root);
    if (!layout) throw Error(`EDITOR_NOT_FOUND: ${root}`);
    version = String(shell(`[System.Diagnostics.FileVersionInfo]::GetVersionInfo(${psString(layout.exe)}).FileVersion`)).trim();
  } else {
    const plist = path.join(root, 'Contents', 'Info.plist');
    if (!fs.existsSync(plist)) throw Error(`EDITOR_NOT_FOUND: ${root}`);
    version = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist], { encoding: 'utf8' }).trim();
  }
  const match = /^(\d+\.\d+\.\d+)(?:\.\d+)?$/.exec(String(version));
  if (!match) throw Error(`EDITOR_VERSION_UNKNOWN: ${version}`);
  return match[1];
}

function pathIdentity(input, { platform = process.platform, realpath = fs.realpathSync } = {}) {
  let p;
  try { p = realpath(input); } catch { p = input; }
  return platform === 'win32' ? path.win32.resolve(p).toLowerCase() : path.resolve(p);
}

module.exports = { appRoot, resourcesRoot, userDataRoot, editorVersion, windowsLayout, powershell, psString, pathIdentity };
