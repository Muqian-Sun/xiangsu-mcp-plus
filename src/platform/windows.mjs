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

// Launch 像塑 directly in the foreground on Windows. UseShellExecute with Normal avoids inheriting
// a hidden SW_HIDE startup flag when the MCP server itself is spawned hidden by a desktop client.
export async function openWithApp(_file, shell = shared.powershell) {
  const layout = shared.windowsLayout(shared.appRoot());
  if (!layout) throw Error('EDITOR_NOT_FOUND: Windows editor executable missing');
  const script = [
    '$info = [System.Diagnostics.ProcessStartInfo]::new()',
    `$info.FileName = ${shared.psString(layout.exe)}`,
    '$info.UseShellExecute = $true',
    '$info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Normal',
    '$started = [System.Diagnostics.Process]::Start($info)',
    '$startedPid = $null',
    'if ($started) { $startedPid = $started.Id }',
    '@{ started = $true; pid = $startedPid } | ConvertTo-Json -Compress',
  ].join('; ');
  const raw = shell(script);
  let reply;
  try {
    reply = JSON.parse(raw || '{}');
  } catch {
    throw Error(`WINDOWS_LAUNCH_UNPARSED: ${String(raw).slice(0, 300)}`);
  }
  if (!reply || reply.started !== true || (reply.pid !== null && (!Number.isSafeInteger(reply.pid) || reply.pid <= 0))) {
    throw Error(`WINDOWS_LAUNCH_FAILED: ${String(raw).slice(0, 300)}`);
  }
  return reply;
}

export async function frontApp() {
  throw Error('WINDOWS_FOREGROUND_MODE: focus watching is disabled on Windows');
}

export async function activateApp() {
  throw Error('WINDOWS_FOREGROUND_MODE: focus restoration is disabled on Windows');
}
