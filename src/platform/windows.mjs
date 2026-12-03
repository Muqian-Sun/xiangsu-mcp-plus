import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import shared from './shared.mjs';

export function startTimes(pids, shell = shared.powershell) {
  const ids = [...new Set(pids)];
  if (ids.some((p) => !Number.isSafeInteger(p) || p <= 0)) throw Error('INVALID_PROCESS_ID');
  if (!ids.length) return new Map();
  const filter = ids.map((p) => `ProcessId=${p}`).join(' OR ');
  const rows = JSON.parse(shell(`ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { @{ pid=[int]$_.ProcessId; started_at=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } })`) || '[]');
  if (!Array.isArray(rows)) throw Error('PROCESS_START_UNPARSED: expected array');
  const times = new Map();
  for (const r of rows) {
    if (!ids.includes(r.pid) || !Number.isFinite(r.started_at) || times.has(r.pid)) throw Error(`PROCESS_START_UNPARSED: ${JSON.stringify(r)}`);
    times.set(r.pid, r.started_at);
  }
  return times;
}

// One PowerShell process per MCP server: compiling user32 bindings for every 100 ms poll
// would make focus restoration too slow. JSON travels over stdin, never through a shell.
export class WindowsHost {
  constructor({ spawnImpl = spawn } = {}) {
    this.spawn = spawnImpl;
    this.pending = new Map();
    this.serial = 0;
  }

  start() {
    if (this.child) return;
    const exe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = this.spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./windows.ps1', import.meta.url))], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    let stderr = '';
    child.stderr.on('data', (b) => { stderr = (stderr + b).slice(-2000); });
    const onExit = () => child.kill();
    const rejectAll = (e) => {
      process.removeListener('exit', onExit);
      if (this.child === child) { this.child = null; this.rejectAll = null; }
      for (const [id, waiter] of this.pending) {
        if (waiter.child !== child) continue;
        clearTimeout(waiter.timer);
        waiter.reject(e);
        this.pending.delete(id);
      }
    };
    this.rejectAll = rejectAll;
    child.on('error', rejectAll);
    child.on('exit', (code) => rejectAll(Error(`WINDOWS_HOST_EXITED: ${code}: ${stderr}`)));
    createInterface({ input: child.stdout }).on('line', (line) => {
      let reply;
      try {
        reply = JSON.parse(line);
        if (!reply || !Number.isSafeInteger(reply.id) || (!Object.hasOwn(reply, 'value') && typeof reply.error !== 'string')) throw Error('invalid reply');
      } catch {
        rejectAll(Error(`WINDOWS_HOST_BAD_REPLY: ${line.slice(0, 300)}`));
        child.kill();
        return;
      }
      const waiter = this.pending.get(reply.id);
      if (!waiter || waiter.child !== child) return;
      clearTimeout(waiter.timer);
      this.pending.delete(reply.id);
      if (reply.error) waiter.reject(Error(reply.error)); else waiter.resolve(reply.value);
    });
    child.stdin.on('error', (e) => { rejectAll(e); child.kill(); });
    // EOF on the MCP server's pipes terminates the helper; it never leaves a detached watcher.
    process.once('exit', onExit);
  }

  request(operation, args = {}) {
    this.start();
    const child = this.child;
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      // Picked: allow 15 s for a local OS operation, including the first Add-Type.
      const timer = setTimeout(() => this.close(Error(`WINDOWS_HOST_TIMEOUT: ${operation}`)), 15000);
      this.pending.set(id, { resolve, reject, timer, child });
      try { child.stdin.write(JSON.stringify({ id, operation, ...args }) + '\n'); }
      catch (e) { this.close(e); }
    });
  }

  close(error = Error('WINDOWS_HOST_CLOSED')) {
    const child = this.child;
    if (!child) return;
    this.rejectAll(error);
    child.kill();
  }
}

const host = new WindowsHost();
export const openWithApp = (_file, request = host.request.bind(host)) => {
  const layout = shared.windowsLayout(shared.appRoot());
  return request('start', { exe: layout.exe });
};
export async function frontApp(request = host.request.bind(host)) {
  const app = await request('front');
  if (!app) return null;
  const root = shared.pathIdentity(shared.appRoot(), { platform: 'win32' });
  return { ...app, editor: !!app.exe_path && shared.pathIdentity(app.exe_path, { platform: 'win32' }).startsWith(root + '\\') };
}
export const activateApp = (app, request = host.request.bind(host)) => request('activate', { app });
