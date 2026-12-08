import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const openWithApp = (file, exec = run) => exec('open', ['-g', '-b', 'com.ies.dyeh', file]);
export const activateApp = (app, exec = run) => exec('open', ['-b', app.bundle_id]);

export async function frontApp(exec = run) {
  const asn = (await exec('lsappinfo', ['front'])).stdout.trim();
  if (!asn.startsWith('ASN:')) return null;
  const { stdout } = await exec('lsappinfo', ['info', '-only', 'pid', '-only', 'bundleid', asn]);
  if (stdout.includes('"pid"=[ NULL ]')) return null;
  // lsappinfo can print display labels even with -only (observed on macOS 27.2.1).
  const pid = /^[\t ]*(?:"pid"|pid)[\t ]*=[\t ]*(\d+)(?=\s|$)/m.exec(stdout);
  const bundle = /^[\t ]*(?:"CFBundleIdentifier"|bundleID)[\t ]*=[\t ]*"([^"\r\n]+)"/m.exec(stdout);
  if (!pid || !bundle) throw Error(`FRONT_APP_UNREADABLE: lsappinfo said ${JSON.stringify(stdout)} for ${asn}`);
  return { pid: Number(pid[1]), bundle_id: bundle[1] };
}

export function startTimes(pids, exec = execFileSync) {
  let out;
  try {
    out = exec('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  } catch (e) {
    if (e.status === 1 && !String(e.stdout).trim()) return new Map();
    throw e;
  }
  const times = new Map();
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.+?)\s*$/);
    if (!m) { if (line.trim()) throw Error(`PS_LSTART_UNPARSED: ${line}`); else continue; }
    const t = Date.parse(m[2]);
    if (Number.isNaN(t)) throw Error(`PS_LSTART_UNPARSED: ${line}`);
    times.set(Number(m[1]), t);
  }
  return times;
}
