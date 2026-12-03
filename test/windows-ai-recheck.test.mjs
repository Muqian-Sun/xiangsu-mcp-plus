import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { runAiScenario } from '../scripts/windows-ai-recheck.mjs';

const PARTS = ['rest', 'pupil', 'eyepart', 'eyelash', 'lip'];
function png() { const image = new PNG({ width: 2, height: 2 }); image.data.fill(255); return PNG.sync.write(image); }
function world(t, family, faults = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-ai-recheck-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'effect.dyehpj'), JSON.stringify({ projectID: 'fixture-project' }));
  fs.writeFileSync(path.join(project, '.xiangsu-windows-ai-fixture.json'), JSON.stringify({ purpose: 'xiangsu-windows-ai-recheck', project_id: faults.badMarker ? 'wrong' : 'fixture-project' }));
  const image = path.join(root, 'portrait.png'); fs.writeFileSync(image, png());
  const config = { family, project_path: project, instance_id: '2', report_path: path.join(root, 'report.json'), image_path: image,
    boxes: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }], repaint_prompt: 'blue', task_id: family === 'makeup' ? 'makeup-task' : undefined,
    allow_submit: family === 'vfx', prompt: 'subtle sparkle', prior_uncertain_task_id: 'old-uncertain-task' };
  const state = { calls: [], fixtureOpen: true, changed: false, imported: false, submitted: false, ledgerAtSubmit: false, originalPath: path.join(root, 'original') };
  fs.mkdirSync(state.originalPath);
  const reply = (value, isError = false) => ({ isError, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
  const client = { async callTool({ name, arguments: args }) {
    state.calls.push({ name, args });
    if (name === 'ext_status') return reply({ official: { connected: true }, windows: [
      { pid: 1, instance_id: '1', project_path: state.originalPath, unsaved_changes: true },
      ...(state.fixtureOpen ? [{ pid: 2, instance_id: '2', project_path: project, unsaved_changes: state.changed, self_check: { ok: true } }] : []),
    ] });
    if (name === 'scene_tree') return reply(state.imported ? `scene\nAI 美妆_面部 AI 美妆_美瞳 AI 美妆_眼部 AI 美妆_睫毛 AI 美妆_唇部\nVFX New` : faults.existingMakeup ? 'scene\nAI 美妆_面部' : 'scene\nOriginal');
    if (name === 'image_ai_edit') {
      const label = args.action === 'repaint' ? (args.prompt ? 'repaint' : 'remove') : args.action;
      const file = path.join(args.out_dir, `${label}.png`);
      fs.writeFileSync(file, label === 'upscale' && faults.badImage ? 'invalid bytes' : label === 'upscale' && faults.corruptPng ? png().subarray(0, 10) : png());
      return reply(label === 'matting' ? { files: { subject: file } } : { file, mode: label });
    }
    if (name === 'ai_makeup' && args.action === 'tasks') {
      const preview = path.join(root, 'makeup-preview.png'); fs.writeFileSync(preview, png());
      return reply({ task_id: args.task_id, status: faults.wrongMakeupStatus ? 'succeeded' : 'finished', preview_file: preview,
        parts: PARTS.filter((p) => !(faults.missingMakeupPart && p === 'lip')).map((part) => ({ part, ...(faults.wrongMakeupStatus ? { image_url: `https://example.invalid/${part}` } : { image_ref: `img:${PARTS.indexOf(part) + 1}` }) })) });
    }
    if (name === 'ai_makeup' && args.action === 'import') {
      state.imported = true; state.changed = true;
      const layers = PARTS.map((part) => {
        const file = path.join(project, `AI 美妆_${part}.png`); fs.writeFileSync(file, faults.badTexture && part === 'lip' ? 'invalid texture' : png());
        const name = { rest: '面部', pupil: '美瞳', eyepart: '眼部', eyelash: '睫毛', lip: '唇部' }[part];
        return { part, object_path: `面部面具/AI 美妆_${name}`, texture: path.basename(file) };
      });
      return reply({ task_id: args.task_id, layers, skipped_parts: [], added_objects: [{ name: '面部面具' }] });
    }
    if (name === 'ai_vfx' && args.action === 'submit') {
      state.ledgerAtSubmit = fs.existsSync(`${config.report_path}.ledger.json`);
      state.submitted = true;
      return reply({ task_id: faults.reuseOldTask ? 'old-uncertain-task' : 'new-vfx-task' });
    }
    if (name === 'ai_vfx' && args.action === 'tasks') {
      const preview = path.join(root, 'vfx-preview.png'); fs.writeFileSync(preview, png());
      return reply({ task_id: args.task_id, status: faults.failedVfxTask ? 'failed' : 'succeeded', preview_image_file: preview, failure: faults.failedVfxTask ? 'cloud failed' : null });
    }
    if (name === 'ai_vfx' && args.action === 'import') {
      if (faults.vfxImportError) return reply('PLUGIN_ERROR(ai_vfx_import): AI_VFX_IMPORT_FAILED', true);
      if (!faults.vfxNoChange) { state.imported = true; state.changed = true; }
      fs.writeFileSync(path.join(project, 'new-graph.json'), '{}');
      return reply({ task_id: faults.vfxWrongImportTask ? 'unrelated-task' : args.task_id, added_objects: faults.vfxNoChange ? [] : [{ name: 'VFX New', object_path: 'VFX New' }], package_folders: ['new-graph.json'] });
    }
    if (name === 'save_project') { state.changed = false; return reply({ save_status: 'succeeded' }); }
    if (name === 'project_close') { assert.equal(args.discard_changes, false); state.fixtureOpen = false; return reply({ closed: true, discarded_changes: false, project_path: project }); }
    throw Error(`UNEXPECTED_TOOL: ${name} ${JSON.stringify(args)}`);
  }, async close() {} };
  return { root, config, state, connectClient: async () => client };
}

test('image AI validates four actual PNG outputs with bytes and hashes', async (t) => {
  const w = world(t, 'image');
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(report.success, true, report.error);
  assert.equal(report.attempts.length, 4);
  assert.equal(report.stages.filter((s) => s.name.startsWith('image-') && s.status === 'passed').length, 4);
  for (const row of report.stages.filter((s) => s.name.startsWith('image-'))) assert.ok(row.value.files.every((f) => f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256)));
  assert.equal(w.state.fixtureOpen, false);
});

test('image AI selected subset never calls upscale and reports the skipped action', async (t) => {
  const w = world(t, 'image');
  w.config.image_actions = ['matting', 'remove', 'repaint'];
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(report.success, true, report.error);
  assert.deepEqual(report.image_actions, { selected: ['matting', 'remove', 'repaint'], skipped: ['upscale'] });
  assert.equal(report.stages.find((stage) => stage.name === 'image-upscale')?.status, 'skipped');
  assert.deepEqual(w.state.calls.filter((call) => call.name === 'image_ai_edit').map((call) => call.args.action), ['matting', 'repaint', 'repaint']);
  assert.equal(report.attempts.length, 3);
});

test('image AI rejects empty, duplicate and unknown action subsets before any tool call', async (t) => {
  for (const image_actions of [[], ['matting', 'matting'], ['unknown']]) {
    const w = world(t, 'image');
    w.config.image_actions = image_actions;
    await assert.rejects(runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient }), /IMAGE_ACTIONS_INVALID/);
    assert.equal(w.state.calls.length, 0);
  }
});

test('image AI invalid output bytes fail after the paid call and are not retried', async (t) => {
  const w = world(t, 'image', { badImage: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'image_ai_edit').length, 1, 'bad bytes were returned by the first paid call');
  assert.equal(report.success, false);
  assert.equal(report.attempts.length, 1);
  assert.match(report.error, /AI_OUTPUT_NOT_PNG/);
  assert.equal(w.state.fixtureOpen, true);
});

test('image AI rejects a truncated PNG even when its signature matches', async (t) => {
  const w = world(t, 'image', { corruptPng: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'image_ai_edit').length, 1, 'truncated PNG was returned by the paid call');
  assert.equal(report.success, false);
  assert.match(report.error, /AI_OUTPUT_DECODE_FAILED/);
});

test('makeup task imports and reads back all five layers and texture files once', async (t) => {
  const w = world(t, 'makeup');
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(report.success, true, report.error);
  const task = report.stages.find((s) => s.name === 'makeup-terminal').value;
  assert.equal(task.status, 'finished');
  assert.equal(task.parts.every((part) => typeof part.image_ref === 'string'), true);
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'import').length, 1);
  const result = report.stages.find((s) => s.name === 'makeup-import').value;
  assert.deepEqual(new Set(result.parts), new Set(PARTS));
  assert.equal(result.textures.length, 5);
  assert.equal(w.state.fixtureOpen, false);
});

test('makeup rejects a raw pre-MCP status and URL shape before import', async (t) => {
  const w = world(t, 'makeup', { wrongMakeupStatus: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'tasks').length, 1, 'a task view was returned');
  assert.equal(report.success, false);
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'import').length, 0);
});

test('makeup missing fifth source texture stops before import', async (t) => {
  const w = world(t, 'makeup', { missingMakeupPart: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'tasks').length, 1, 'real task view was returned');
  assert.equal(report.success, false);
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'import').length, 0);
  assert.equal(report.attempts.length, 0);
});

test('makeup already present in fixture blocks duplicate import', async (t) => {
  const w = world(t, 'makeup', { existingMakeup: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'scene_tree').length, 1, 'existing layer was read from scene');
  assert.equal(report.success, false);
  assert.equal(report.error, 'MAKEUP_ALREADY_IN_FIXTURE');
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'import').length, 0);
});

test('makeup import with a corrupt texture cannot pass readback', async (t) => {
  const w = world(t, 'makeup', { badTexture: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_makeup' && c.args.action === 'import').length, 1, 'native import actually returned');
  assert.equal(report.success, false);
  assert.equal(report.attempts.at(-1).name, 'makeup-import');
  assert.match(report.error, /MAKEUP_TEXTURE_NOT_PNG/);
  assert.equal(w.state.fixtureOpen, true);
});

test('new VFX task is claimed before submit, then imports once and reads back scene change', async (t) => {
  const w = world(t, 'vfx');
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.ledgerAtSubmit, true, 'the attempt ledger existed before the cloud call');
  assert.equal(report.success, true, report.error);
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_vfx' && c.args.action === 'submit').length, 1);
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_vfx' && c.args.action === 'import').length, 1);
  assert.equal(report.attempts.length, 2);
  assert.equal(w.state.fixtureOpen, false);
});

test('old uncertain VFX result or failed cloud task never imports', async (t) => {
  for (const fault of [{ reuseOldTask: true }, { failedVfxTask: true }]) {
    const w = world(t, 'vfx', fault);
    const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
    assert.equal(w.state.submitted, true, 'one new submit was actually attempted');
    assert.equal(report.success, false);
    assert.equal(w.state.calls.filter((c) => c.name === 'ai_vfx' && c.args.action === 'import').length, 0);
    assert.equal(w.state.fixtureOpen, true);
  }
});

test('ambiguous VFX import result stays failed and cannot be retried at the same report path', async (t) => {
  const w = world(t, 'vfx', { vfxImportError: true });
  const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_vfx' && c.args.action === 'import').length, 1);
  assert.equal(report.success, false);
  assert.equal(report.attempts.at(-1).name, 'vfx-import');
  assert.equal(w.state.fixtureOpen, true);
  await assert.rejects(runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient }), /AI_REPORT_ALREADY_USED/);
  assert.equal(w.state.calls.filter((c) => c.name === 'ai_vfx' && c.args.action === 'import').length, 1);
});

test('VFX import must match the new task and change the scene or resources', async (t) => {
  for (const fault of [{ vfxWrongImportTask: true }, { vfxNoChange: true }]) {
    const w = world(t, 'vfx', fault);
    const report = await runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient });
    assert.equal(w.state.calls.filter((c) => c.name === 'ai_vfx' && c.args.action === 'import').length, 1, 'native import returned a receipt');
    assert.equal(report.success, false);
    assert.match(report.error, fault.vfxWrongImportTask ? /VFX_IMPORT_TASK_MISMATCH/ : /VFX_IMPORT_NO_CHANGE/);
    assert.equal(w.state.fixtureOpen, true);
  }
});

test('wrong marker project ID refuses before any MCP call', async (t) => {
  const w = world(t, 'image', { badMarker: true });
  await assert.rejects(runAiScenario(w.config, { platformName: 'win32', connectClient: w.connectClient }), /AI_DISPOSABLE_MARKER_MISMATCH/);
  assert.equal(w.state.calls.length, 0);
  const saved = JSON.parse(fs.readFileSync(w.config.report_path, 'utf8'));
  assert.equal(saved.status, 'configuration_error');
  assert.equal(saved.success, false);
});
