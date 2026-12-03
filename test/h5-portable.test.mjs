import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from './tmp.mjs';
import { buildH5Bundle, h5PythonEnvironment, subsetH5Font } from '../src/h5.mjs';
const AdmZip = createRequire(import.meta.url)('adm-zip');

function fixture() {
  const root = tmpdir('xs-h5-portable-'), skills = path.join(root, 'skills'), source = path.join(root, '源 目录'), project = path.join(root, '工程');
  for (const name of ['ability/HyperFramesCompression', 'workflow/dyeh-h5-authoring', 'workflow/dyeh-h5-convert', 'workflow/H5ImportWorkflow/scripts']) fs.mkdirSync(path.join(skills, name), { recursive: true });
  fs.writeFileSync(path.join(skills, 'workflow/H5ImportWorkflow/scripts/publish-h5-artifact.cjs'), '');
  fs.mkdirSync(source); fs.mkdirSync(project); fs.mkdirSync(path.join(project, 'ArtifactStore'));
  const brief = path.join(root, 'brief.json'), zipFile = path.join(project, 'ArtifactStore', 'bundle.zip');
  fs.writeFileSync(brief, '{}');
  const zip = new AdmZip(); zip.addFile('index.html', Buffer.from('<html>portable</html>')); zip.writeZip(zipFile);
  const digest = crypto.createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex');
  const calls = [];
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    const name = path.basename(args[0]);
    if (name === 'audit_bundle.mjs') return { stdout: JSON.stringify({ compliance: { dimensions: true, fps: true } }) };
    if (name === 'compile_hyperframes_compatibility.py') return { stdout: JSON.stringify({ ok: true, data: { runtimeCompliance: 'passed', diagnostics: [{ code: 'HF_IMAGE_SLOT_ADAPTATION_PASSED' }] } }) };
    if (name === 'build_import_bundle.py') return { stdout: JSON.stringify({ bundleDigest: digest, bundleLocalPath: zipFile }) };
    if (name === 'publish-h5-artifact.cjs') {
      if (path.isAbsolute(args.at(-1)) || args.at(-1).includes('\\')) throw Error('publisher requires a normalized relative ZIP path');
      return { stdout: '' };
    }
    if (name === 'compress_project.mjs') return { stdout: '' };
    throw Error(`Unexpected helper: ${file} ${args}`);
  };
  return { root, skills, source, project, brief, zipFile, digest, calls, exec, args: { skills, source_dir: source, brief_path: brief, project_path: project, request_id: 'portable' } };
}

for (const explicit of [false, true]) test(`H5 pipeline uses ${explicit ? 'explicit Python' : 'native Python fallback'} and portable archive hashing`, async t => {
  const before = process.env.XIANGSU_PYTHON;
  t.after(() => { if (before === undefined) delete process.env.XIANGSU_PYTHON; else process.env.XIANGSU_PYTHON = before; });
  if (explicit) process.env.XIANGSU_PYTHON = path.join(tmpdir('xs-python-'), 'Python 中文', 'python.exe');
  else delete process.env.XIANGSU_PYTHON;
  const f = fixture(), result = await buildH5Bundle({ ...f.args, exec: f.exec });
  assert.equal(result.outcome, 'ok', JSON.stringify(result));
  assert.equal(result.expected_digest, f.digest);
  assert.equal(result.zip_relative_path, 'ArtifactStore/bundle.zip');
  assert.equal(result.slot_fit_passed, 1);
  const python = f.calls.filter(c => c.args[0].endsWith('.py'));
  assert.equal(python.length, 3);
  for (const call of python) {
    assert.equal(call.file, explicit ? process.env.XIANGSU_PYTHON : process.platform === 'win32' ? 'python' : 'python3');
    assert.ok(call.args.includes(f.source));
    if (process.platform === 'win32') {
      assert.equal(call.options.env.PYTHONUTF8, '1');
      const chrome = process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
      if (chrome && fs.existsSync(chrome)) assert.equal(call.options.env.HYPERFRAMES_BROWSER_PATH, chrome);
    }
  }
  assert.ok(f.calls.filter(c => c.args[0].endsWith('.mjs') || c.args[0].endsWith('.cjs')).every(c => c.file === process.execPath));
  const publish = f.calls.find(c => c.args[0].endsWith('publish-h5-artifact.cjs'));
  assert.equal(publish.args.at(-1), 'ArtifactStore/bundle.zip');
});

test('Windows H5 Python environment chooses an installed browser and UTF-8 without overriding a configured browser', () => {
  const root = tmpdir('xs-h5-browser-');
  const chrome = path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
  fs.mkdirSync(path.dirname(chrome), { recursive: true });
  fs.writeFileSync(chrome, 'fixture');
  const env = { ProgramFiles: root, PYTHONUTF8: '0' };
  const detected = h5PythonEnvironment(env, 'win32');
  assert.equal(detected.HYPERFRAMES_BROWSER_PATH, chrome);
  assert.equal(detected.PYTHONUTF8, '1');
  const explicit = h5PythonEnvironment({ ...env, HYPERFRAMES_BROWSER_PATH: 'D:\\custom\\chrome.exe' }, 'win32');
  assert.equal(explicit.HYPERFRAMES_BROWSER_PATH, 'D:\\custom\\chrome.exe');
  assert.equal(h5PythonEnvironment(env, 'darwin'), undefined);
});

test('H5 refuses an archive whose bytes do not match the conversion digest', async () => {
  const f = fixture(), wrong = '0'.repeat(64);
  assert.notEqual(f.digest, wrong, 'injected digest must differ from the actual archive bytes');
  const result = await buildH5Bundle({ ...f.args, exec: async (...args) => args[1][0].endsWith('build_import_bundle.py') ? { stdout: JSON.stringify({ bundleDigest: wrong, bundleLocalPath: f.zipFile }) } : f.exec(...args) });
  assert.equal(result.outcome, 'error');
  assert.equal(result.stage, 'convert');
  assert.match(result.diagnostics.message, /zip sha256/);
  assert.equal(f.calls.some(c => c.args[0].endsWith('publish-h5-artifact.cjs')), false);
});

test('H5 font subsetting passes Unicode paths and text through uv without shell quoting', async () => {
  const root = tmpdir('xs-font-portable-'), font = path.join(root, '测试 font.ttf'), license = path.join(root, 'OFL.txt');
  fs.writeFileSync(font, 'fixture'); fs.writeFileSync(license, 'license'); fs.writeFileSync(path.join(root, 'index.html'), '<p>中文</p>');
  let invocation;
  const result = await subsetH5Font({ font_path: font, license_path: license, source_dir: root, output_name: '中文 test', extra_text: '额', exec: async (...args) => { invocation = args; return { stdout: 'ignored-output-path\r\n123\r\n99\r\n\r\n' }; } });
  assert.equal(invocation[0], 'uv');
  assert.ok(invocation[1].includes('fonttools') && invocation[1].includes('brotli'));
  assert.deepEqual(invocation[1].slice(-4, -1), [font, license, path.join(root, 'fonts', '中文 test.woff2')]);
  for (const char of ['中', '文', '额', 'A', ' ']) assert.ok(invocation[1].at(-1).includes(char));
  assert.deepEqual(result, { outcome: 'ok', output: path.join(root, 'fonts', '中文 test.woff2'), bytes: 123, char_count: 99, license: path.join(root, 'fonts', 'OFL.txt') });
});
