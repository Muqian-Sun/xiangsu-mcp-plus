// Preview frames saved to disk so they can be shown to the user or compared later, with optional cropping.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as macos from './platform/macos-media.mjs';

// Picked, not measured: frames are for the current task; a day covers it without piling up.
export const FRAMES_TTL_MS = 24 * 60 * 60 * 1000;

// A fresh folder per call under <tmp>/xs-preview-frames; folders older than the TTL are removed first.
export function framesDir({ root = path.join(os.tmpdir(), 'xs-preview-frames'), now = Date.now() } = {}) {
  fs.mkdirSync(root, { recursive: true });
  for (const name of fs.readdirSync(root)) {
    const p = path.join(root, name);
    if (now - fs.statSync(p).mtimeMs > FRAMES_TTL_MS) fs.rmSync(p, { recursive: true, force: true });
  }
  return fs.mkdtempSync(path.join(root, `${new Date(now).toISOString().replace(/[:.]/g, '-')}-`));
}

// `box` is { x, y, width, height } as fractions of the frame (0–1), so it does not depend on the
// screenshot resolution.
export async function cropImage(file, box, options = {}) {
  if (process.platform === 'darwin') return macos.cropImage(file, box, options);
  const image = await loadImage(file);
  const { width: w, height: h } = image;
  const x = Math.round(box.x * w);
  const y = Math.round(box.y * h);
  const cw = Math.max(1, Math.min(w - x, Math.round(box.width * w)));
  const ch = Math.max(1, Math.min(h - y, Math.round(box.height * h)));
  const canvas = createCanvas(cw, ch);
  canvas.getContext('2d').drawImage(image, x, y, cw, ch, 0, 0, cw, ch);
  fs.writeFileSync(file, canvas.toBuffer(imageType(file)));
  return { width: cw, height: ch };
}

// The pixels of a preview frame (the editor's JPEG) as PNG bytes, for decoding with pngjs.
export async function jpegToPng(jpeg, options = {}) {
  if (process.platform === 'darwin') return macos.jpegToPng(jpeg, options);
  const image = await loadImage(jpeg);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas.toBuffer('image/png');
}

// Scales the image in place so its longer side is `maxSide`, keeping the aspect ratio.
const imageType = (file) => path.extname(file).toLowerCase() === '.png' ? 'image/png' : path.extname(file).toLowerCase() === '.webp' ? 'image/webp' : 'image/jpeg';

export async function resizeImage(file, maxSide, options = {}) {
  if (process.platform === 'darwin') return macos.resizeImage(file, maxSide, options);
  const image = await loadImage(file);
  const scale = maxSide / Math.max(image.width, image.height);
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  fs.writeFileSync(file, canvas.toBuffer(imageType(file)));
}
