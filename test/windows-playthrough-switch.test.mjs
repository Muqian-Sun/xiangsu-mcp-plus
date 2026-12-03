import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { buildHook, inspectProjectFeature, assertSwitchEvidence, restoreSource } from '../scripts/windows-playthrough-switch.mjs';

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const projectA = 'C:\\switch-test\\A';
const projectB = 'C:\\switch-test\\B';
const pid = 107;
const nativeEvidence = () => ({
  proof: { pid, before: projectA, after: projectB, active: true, identity_changed: true, restore_calls_after_switch: 0 },
  disarm: { restored: true, restore_calls_after_switch: 0 },
  play: {
    isError: true,
    value: {
      success: false,
      results: [
        { id: 'baseline', status: 'executed' },
        { id: 'during-switch', status: 'error', error: 'PROJECT_CONTEXT_CHANGED' },
        { id: 'must-not-run', status: 'not_run' },
      ],
      cleanup: { success: false, errors: [{ operation: 'restore', message: 'PROJECT_CONTEXT_CHANGED: input restoration skipped for the new project' }] },
    },
  },
  after: { windows: [{ pid, project_path: projectB }] },
});

test('project hook locates the one executed export and projectState method by AST', () => {
  const source = fs.readFileSync(new URL('../editor-plugin/features/project.cjs', import.meta.url), 'utf8');
  const located = inspectProjectFeature(source);
  assert.equal(source.slice(located.method_at, located.method_at + 'projectState'.length), 'projectState');
  assert.equal(source.slice(located.export_at, located.export_at + 'module.exports'.length), 'module.exports');
  const damaged = source.slice(0, located.method_at) + 'wrongState' + source.slice(located.method_at + 'projectState'.length);
  assert.equal(damaged.slice(located.method_at, located.method_at + 'wrongState'.length), 'wrongState', 'the AST-targeted fault was injected');
  assert.throws(() => inspectProjectFeature(damaged), /PROJECT_STATE_AST_MISMATCH/);
  assert.throws(() => inspectProjectFeature(source + '\nmodule.exports = {};'), /PROJECT_EXPORT_AST_MISMATCH/);
});

test('temporary hook observes a real same-process switch and a forbidden restore call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-switch-hook-'));
  const proofFile = path.join(dir, 'proof.json');
  let current = { path: projectA };
  class Controller { async restoreSession() { return { restored: true }; } }
  const modules = {
    ef: { Project: { getCurrent: () => current, load: async target => { assert.equal(target, projectB); current = { path: target }; return current; } } },
    controller: { AgentPlaythroughSessionController: Controller },
  };
  const owner = { mod: key => modules[key], previewFrame: async () => ({ frame: 1 }) };
  const sandbox = {
    module: { exports: { methods: { projectState() { return { native: true }; } } } },
    M: { ef: 'ef', playthroughController: 'controller' },
    require: name => ({ fs, path })[name],
    process: { pid },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(buildHook({ projectA, projectB, proofFile }), sandbox);
  try {
    assert.equal((await sandbox.module.exports.methods.projectState.call(owner)).native, true);
    const armed = await sandbox.module.exports.methods.projectState.call(owner, { action: 'arm-owned-switch' });
    assert.deepEqual({ armed: armed.armed, pid: armed.pid }, { armed: true, pid });
    sandbox[Symbol.for('xiangsu-mcp-plus.playthrough-test')] = 'active-run';
    await owner.previewFrame();
    await new Promise(resolve => setTimeout(resolve, 550));
    const observed = JSON.parse(fs.readFileSync(proofFile, 'utf8'));
    assert.deepEqual({ pid: observed.pid, active: observed.active, before: observed.before, after: observed.after, identity_changed: observed.identity_changed },
      { pid, active: true, before: projectA, after: projectB, identity_changed: true });
    await new Controller().restoreSession();
    const injected = JSON.parse(fs.readFileSync(proofFile, 'utf8'));
    assert.equal(injected.restore_calls_after_switch, 1, 'the forbidden restore was observed by the probe');
    const disarmed = await sandbox.module.exports.methods.projectState.call(owner, { action: 'disarm-owned-switch' });
    assert.equal(disarmed.restored, true);
    assert.equal(disarmed.restore_calls_after_switch, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('switch result requires executed injection, stopped steps and no old input restoration', () => {
  const original = nativeEvidence();
  assert.doesNotThrow(() => assertSwitchEvidence(original, { projectA, projectB, pid }));
  const cases = [
    ['inactive', evidence => { evidence.proof.active = false; }, /SWITCH_INJECTION_NOT_CONFIRMED/],
    ['wrong project', evidence => { evidence.proof.after = projectA; }, /SWITCH_INJECTION_NOT_CONFIRMED/],
    ['old input restored', evidence => { evidence.proof.restore_calls_after_switch = 1; }, /OLD_INPUT_RESTORATION_OBSERVED/],
    ['later step ran', evidence => { evidence.play.value.results[2].status = 'executed'; }, /SWITCH_GUARD_NOT_CONFIRMED/],
    ['cleanup restored', evidence => { evidence.play.value.cleanup.errors = []; }, /SWITCH_CLEANUP_GUARD_NOT_CONFIRMED/],
    ['window did not switch', evidence => { evidence.after.windows[0].project_path = projectA; }, /SWITCH_WINDOW_NOT_CONFIRMED/],
  ];
  for (const [name, mutate, expected] of cases) {
    const evidence = structuredClone(original);
    mutate(evidence);
    assert.notDeepEqual(evidence, original, `${name} fault must be injected`);
    assert.throws(() => assertSwitchEvidence(evidence, { projectA, projectB, pid }), expected, name);
  }
});

test('interrupted hook restore uses exact journal hashes and refuses outside edits', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-switch-restore-'));
  const feature = path.join(dir, 'project.cjs');
  const original = Buffer.from('original plugin source\n');
  const patched = Buffer.from('original plugin source\n/* temporary hook */\n');
  fs.writeFileSync(feature, patched);
  fs.writeFileSync(path.join(dir, 'project.cjs.before'), original);
  fs.writeFileSync(path.join(dir, 'project-hook-journal.json'), JSON.stringify({ feature, original_hash: sha(original), patched_hash: sha(patched) }));
  try {
    assert.deepEqual(restoreSource(dir, feature), { restored: true, original_hash: sha(original) });
    assert.deepEqual(fs.readFileSync(feature), original);
    fs.writeFileSync(feature, Buffer.from('external edit'));
    assert.notEqual(sha(fs.readFileSync(feature)), sha(patched), 'the outside edit was injected');
    assert.throws(() => restoreSource(dir, feature), /HOOK_SOURCE_CHANGED/);
    assert.equal(fs.readFileSync(feature, 'utf8'), 'external edit');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
