import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from './tmp.mjs';
import shared from '../src/platform/shared.mjs';
import { builtin, editorFfmpeg, editorFfprobe, builtinFonts, fontFile, streamTypes, ffmpeg } from '../src/editorres.mjs';

const binary = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const probe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
function resources(t) {
  const root = tmpdir('xs-resources-');
  t.mock.method(shared, 'resourcesRoot', () => root);
  const previous = process.env.XIANGSU_FFMPEG;
  delete process.env.XIANGSU_FFMPEG;
  t.after(() => { if (previous === undefined) delete process.env.XIANGSU_FFMPEG; else process.env.XIANGSU_FFMPEG = previous; });
  return (...parts) => path.join(root, 'BuiltinResource', ...parts);
}
function file(name) {
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, 'fixture');
  return name;
}

test('bundled media binaries support flat and architecture layouts without requiring an override', t => {
  const resource = resources(t);
  assert.equal(builtin('fonts'), resource('fonts'));
  assert.throws(editorFfmpeg, /EDITOR_FFMPEG_NOT_FOUND/);
  const native = process.arch === 'arm64' ? 'arm64' : 'x64';
  const other = native === 'arm64' ? 'x64' : 'arm64';
  const fallback = file(resource('ffmpeg', other, binary));
  assert.equal(editorFfmpeg(), fallback, 'one installed architecture remains usable');
  const preferred = file(resource('ffmpeg', native, binary));
  assert.equal(editorFfmpeg(), preferred);
  const flat = file(resource('ffmpeg', binary));
  assert.equal(editorFfmpeg(), flat);
  assert.equal(editorFfprobe(), resource('ffmpeg', probe));
  fs.rmSync(resource('ffmpeg'), { recursive: true });
  file(resource('ffmpeg', 'unknown-a', binary));
  file(resource('ffmpeg', 'unknown-b', binary));
  assert.throws(editorFfmpeg, /no ffmpeg for/);
});

test('explicit FFmpeg overrides are validated and both media wrappers execute the selected binary', async t => {
  const resource = resources(t);
  const custom = file(path.join(tmpdir('xs-custom-'), binary));
  process.env.XIANGSU_FFMPEG = custom;
  assert.equal(editorFfmpeg(), custom);
  assert.equal(editorFfprobe(), path.join(path.dirname(custom), probe));
  const calls = [];
  const exec = async (...args) => { calls.push(args); return { stdout: 'video\r\naudio\r\n' }; };
  assert.deepEqual(await streamTypes('video.mp4', { exec }), ['video', 'audio']);
  await ffmpeg(['-i', 'video.mp4', 'output.mp4'], { exec });
  assert.equal(calls[0][0], path.join(path.dirname(custom), probe));
  assert.deepEqual(calls[1].slice(0, 2), [custom, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', 'video.mp4', 'output.mp4']]);
  process.env.XIANGSU_FFMPEG = 'relative-ffmpeg';
  assert.throws(editorFfmpeg, /EDITOR_FFMPEG_NOT_FOUND: relative-ffmpeg/);
  process.env.XIANGSU_FFMPEG = resource('missing', binary);
  assert.throws(editorFfmpeg, /EDITOR_FFMPEG_NOT_FOUND/);
});

test('font discovery uses the resource root and accepts explicit local font files', t => {
  const resource = resources(t);
  assert.deepEqual(builtinFonts(), {});
  const font = file(resource('fonts', 'douyinti', 'font.ttf'));
  file(resource('fonts', 'not-a-font', 'config.json'));
  assert.deepEqual(builtinFonts(), { douyinti: font });
  assert.equal(fontFile(), font);
  assert.equal(fontFile(font), font);
  assert.throws(() => fontFile('not-a-font'), /FONT_NOT_FOUND/);
  assert.throws(() => fontFile(resource('fonts', 'douyinti', 'missing.ttf')), /FONT_NOT_FOUND/);
});
