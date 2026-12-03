import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { tmpdir } from './tmp.mjs';
import { cropImage, resizeImage, jpegToPng } from '../src/frames.mjs';
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');
const archive = require('../editor-plugin/features/archive.cjs');

for (const [extension, type] of [['png', 'image/png'], ['jpg', 'image/jpeg'], ['webp', 'image/webp']]) {
  test(`portable ${extension} crop, resize and PNG decoding preserve the selected pixels`, async t => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    t.after(() => Object.defineProperty(process, 'platform', originalPlatform));
    const file = path.join(tmpdir('xs-frame-'), `中文 frame.${extension}`);
    const original = createCanvas(24, 12), context = original.getContext('2d');
    context.fillStyle = '#ff0000'; context.fillRect(0, 0, 12, 12);
    context.fillStyle = '#00ff00'; context.fillRect(12, 0, 12, 12);
    fs.writeFileSync(file, original.toBuffer(type));
    assert.deepEqual(await cropImage(file, { x: 0.5, y: 0, width: 0.5, height: 1 }), { width: 12, height: 12 });
    await resizeImage(file, 6);
    const png = await jpegToPng(fs.readFileSync(file));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const image = await loadImage(png);
    assert.deepEqual([image.width, image.height], [6, 6]);
    const decoded = createCanvas(6, 6), ctx = decoded.getContext('2d'); ctx.drawImage(image, 0, 0);
    const [r, g, b, a] = ctx.getImageData(3, 3, 1, 1).data;
    // Lossy JPEG/WebP may perturb a uniform pixel. Picked 10/245 tolerance, not a visual score.
    assert.ok(r < 10 && g > 245 && b < 10 && a === 255, `expected green, got ${[r,g,b,a]}`);
  });
}

test('portable archives retain Unicode, spaces, brackets and nested file bytes without shell tools', () => {
  const root = tmpdir('xs-zip-'), source = path.join(root, 'source'), output = path.join(root, 'expanded');
  const name = '纹理 [01]/作者\'s 图像.bin', payload = Buffer.from([0, 255, 42, 1]);
  fs.mkdirSync(path.join(source, '纹理 [01]'), { recursive: true });
  fs.writeFileSync(path.join(source, ...name.split('/')), payload);
  const zipFile = path.join(root, 'model.zip');
  archive.writeArchive(source, zipFile);
  assert.deepEqual(new AdmZip(zipFile).getEntry(name).getData(), payload);
  assert.deepEqual(archive.readArchive(zipFile).get(name), payload);
  archive.extractArchive(zipFile, output);
  assert.deepEqual(fs.readFileSync(path.join(output, ...name.split('/'))), payload);
});

test('Windows archive entries reject device names, trailing aliases and case collisions before extraction', t => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', original));
  for (const names of [['NUL.txt'], ['dir./image.png'], ['aux/image.png'], ['texture.png', 'TEXTURE.png']]) {
    const zip = new AdmZip(), file = path.join(tmpdir('xs-zip-invalid-'), 'bad.zip');
    for (const name of names) zip.addFile(name, Buffer.from('payload'));
    zip.writeZip(file);
    assert.deepEqual(new AdmZip(file).getEntries().map(e => e.entryName).sort(), [...names].sort(), 'unsafe entry injection must be present');
    assert.throws(() => archive.readArchive(file), /ZIP_UNSAFE_OR_DUPLICATE_ENTRY/);
  }
});

test('Windows icon renderer isolates the center crop before scaling', async t => {
  const { prepareIcon, ICON_SIZE } = await import('../src/icons.mjs');
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', descriptor));
  const file = path.join(tmpdir('xs-win-icon-'), '中文 icon.png');
  const canvas = createCanvas(30, 10), ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 30, 10); ctx.fillStyle = '#00ff00'; ctx.fillRect(10, 0, 10, 10);
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  const result = await prepareIcon(file); t.after(() => fs.rmSync(result.dir, { recursive: true, force: true }));
  const image = await loadImage(result.png);
  assert.deepEqual([image.width, image.height], [ICON_SIZE, ICON_SIZE]);
  const rendered = createCanvas(ICON_SIZE, ICON_SIZE), pixels = rendered.getContext('2d'); pixels.drawImage(image, 0, 0);
  for (const [x,y] of [[0,0], [359,359], [180,180]]) assert.deepEqual([...pixels.getImageData(x,y,1,1).data], [0,255,0,255]);
});

test('native Mac image transforms keep the original sips behavior', { skip: process.platform !== 'darwin' && 'requires macOS sips' }, async () => {
  const file = path.join(tmpdir('xs-mac-frame-'), 'frame.png');
  const canvas = createCanvas(24,12), ctx = canvas.getContext('2d'); ctx.fillStyle='#00ff00'; ctx.fillRect(0,0,24,12);
  fs.writeFileSync(file, canvas.toBuffer('image/png'));
  assert.deepEqual(await cropImage(file, { x: 0.5, y: 0, width: 0.5, height: 1 }), { width: 12, height: 12 });
  await resizeImage(file, 6);
  const image = await loadImage(await jpegToPng(fs.readFileSync(file)));
  assert.deepEqual([image.width, image.height], [6,6]);
});
