// Preserve the Mac sips path; Windows centre-crops and scales with the bundled Skia renderer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as macos from './platform/macos-media.mjs';

// Size of the icons the editor's icon creation window saved in existing projects (360×360 PNG);
// measured on those files, not a documented requirement.
export const ICON_SIZE = 360;

export async function prepareIcon(src, options = {}) {
  if (process.platform === 'darwin') return macos.prepareIcon(src, ICON_SIZE, options);
  if (!path.isAbsolute(src) || !fs.existsSync(src)) throw Error(`IMAGE_NOT_FOUND: ${src}`);
  let image;
  try { image = await loadImage(src); } catch { throw Error(`NOT_AN_IMAGE: ${src}`); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-icon-'));
  const out = path.join(dir, 'icon.png');
  try {
    const side = Math.min(image.width, image.height);
    // Isolate the crop before scaling: Skia otherwise samples outside the source rectangle
    // at its edges and bleeds discarded pixels into the finished icon.
    const crop = createCanvas(side, side);
    crop.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, side, side);
    const canvas = createCanvas(ICON_SIZE, ICON_SIZE);
    canvas.getContext('2d').drawImage(crop, 0, 0, ICON_SIZE, ICON_SIZE);
    fs.writeFileSync(out, canvas.toBuffer('image/png'));
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { png: out, dir };
}
