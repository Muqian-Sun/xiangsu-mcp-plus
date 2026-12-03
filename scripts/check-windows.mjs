// Read-only native preflight. Does not install plugins, open projects, change focus or publish work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';
import platform from '../src/platform/shared.mjs';
import { startTimes, WindowsHost } from '../src/platform/windows.mjs';
import { builtin, editorFfmpeg, editorFfprobe } from '../src/editorres.mjs';
import { editorPluginRoot } from '../src/plugininstall.mjs';

if (process.platform !== 'win32') throw Error('WINDOWS_REQUIRED: run this preflight on the Windows editor machine');
const directory = process.argv[2] ?? path.join(os.tmpdir(), 'xiangsu-windows-preflight');
if (!path.isAbsolute(directory)) throw Error('ABSOLUTE_OUTPUT_DIRECTORY_REQUIRED');
fs.mkdirSync(directory, { recursive: true });
const report = { platform: process.platform, arch: process.arch, node: process.version, checks: [] };
const check = async (name, fn) => {
  try { const detail = await fn(); report.checks.push({ name, ok: true, detail }); console.log(`PASS ${name}`); }
  catch (e) { report.checks.push({ name, ok: false, error: e.message }); console.error(`FAIL ${name}: ${e.message}`); }
};
// Picked diagnostic budget, matching the platform PowerShell invocation; not an editor timeout.
const run = (exe, args) => execFileSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
try {
  await check('editor installation and version', () => ({ root: platform.appRoot(), version: platform.editorVersion(), resources: platform.resourcesRoot(), user_data: platform.userDataRoot() }));
  await check('editor plugin directory', () => editorPluginRoot());
  await check('bundled H5 scripts', () => {
    const root = builtin('McpTool', 'resources', 'skills');
    const files = ['ability/HyperFramesCompression/scripts/compress_project.mjs', 'workflow/dyeh-h5-authoring/scripts/compile_hyperframes_compatibility.py', 'workflow/dyeh-h5-convert/scripts/build_import_bundle.py', 'workflow/H5ImportWorkflow/scripts/publish-h5-artifact.cjs'];
    for (const file of files) if (!fs.existsSync(path.join(root, file))) throw Error(`H5_SKILLS_MISSING: ${file}`);
    return { root, files };
  });
  await check('bundled FFmpeg', () => run(editorFfmpeg(), ['-version']).split('\n')[0]);
  await check('bundled FFprobe', () => run(editorFfprobe(), ['-version']).split('\n')[0]);
  await check('Python for H5', () => run(process.env.XIANGSU_PYTHON || 'python', ['--version']));
  await check('uv for H5 font subsetting', () => run('uv', ['--version']));
  await check('native canvas image encoding', () => {
    const canvas = createCanvas(32, 32), ctx = canvas.getContext('2d'); ctx.fillStyle = '#33aa77'; ctx.fillRect(0, 0, 32, 32);
    const file = path.join(directory, 'canvas.png'); fs.writeFileSync(file, canvas.toBuffer('image/png')); return file;
  });
  await check('PowerShell process creation time', () => {
    const started = startTimes([process.pid]).get(process.pid);
    if (!Number.isFinite(started) || started <= 0 || started > Date.now()) throw Error('PROCESS_START_UNPARSED');
    return { pid: process.pid, started_at: started };
  });
  await check('user32 foreground helper (read only)', async () => {
    const host = new WindowsHost();
    try { return await host.request('front'); } finally { host.close(); }
  });
} finally {
  report.passed = report.checks.every(c => c.ok);
  const file = path.join(directory, 'report.json'); fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`Report: ${file}`); if (!report.passed) process.exitCode = 1;
}
