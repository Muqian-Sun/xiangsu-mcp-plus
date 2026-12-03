// Existing macOS media implementation, kept intact so Windows support does not narrow sips formats.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sniffImage } from '../images.mjs';
const run = promisify(execFile);

export async function prepareIcon(src, size, { exec = run } = {}) {
  if (!path.isAbsolute(src) || !fs.existsSync(src)) throw Error(`IMAGE_NOT_FOUND: ${src}`);
  const { stdout } = await exec('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', src]);
  const w = Number((/pixelWidth:\s*(\d+)/.exec(stdout) || [])[1]);
  const h = Number((/pixelHeight:\s*(\d+)/.exec(stdout) || [])[1]);
  if (!(w > 0 && h > 0)) throw Error(`NOT_AN_IMAGE: ${src}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-icon-'));
  const out = path.join(dir, 'icon.png');
  try {
    const side = Math.min(w, h);
    await exec('sips', ['-s', 'format', 'png', '--cropToHeightWidth', String(side), String(side), src, '--out', out]);
    await exec('sips', ['-z', String(size), String(size), out, '--out', out]);
    if (sniffImage(fs.readFileSync(out)) !== 'image/png') throw Error(`ICON_CONVERT_FAILED: ${src}`);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { png: out, dir };
}

export async function cropImage(file, box, { exec = run } = {}) {
  const { stdout } = await exec('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]);
  const w = Number((/pixelWidth:\s*(\d+)/.exec(stdout) || [])[1]);
  const h = Number((/pixelHeight:\s*(\d+)/.exec(stdout) || [])[1]);
  if (!(w > 0 && h > 0)) throw Error(`NOT_AN_IMAGE: ${file}`);
  const x = Math.round(box.x * w);
  const y = Math.round(box.y * h);
  const cw = Math.max(1, Math.min(w - x, Math.round(box.width * w)));
  const ch = Math.max(1, Math.min(h - y, Math.round(box.height * h)));
  await exec('sips', ['-c', String(ch), String(cw), '--cropOffset', String(y), String(x), file, '--out', file]);
  return { width: cw, height: ch };
}

export async function jpegToPng(jpeg, { exec = run } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-jpeg-'));
  try {
    const src = path.join(dir, 'frame.jpg');
    const out = path.join(dir, 'frame.png');
    fs.writeFileSync(src, jpeg);
    await exec('sips', ['-s', 'format', 'png', src, '--out', out]);
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function resizeImage(file, maxSide, { exec = run } = {}) {
  await exec('sips', ['-Z', String(maxSide), file, '--out', file]);
}
