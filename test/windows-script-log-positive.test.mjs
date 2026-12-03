import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from './tmp.mjs';
import { FIXTURE_CONTENT, FIXTURE_MARKER, assertAttachedScript, assertDisposableFixture, assertLogResult, runScriptLogCheck } from '../scripts/windows-script-log-positive.mjs';

const scriptName = 'XSLogRuntimeProbe';
function fixture() {
  const root = tmpdir('xs-script-log-');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, 'Assets', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(project, FIXTURE_MARKER), FIXTURE_CONTENT);
  fs.writeFileSync(path.join(project, 'effect.dyehpj'), JSON.stringify({ name: 'disposable', projectID: 'fixture-id' }));
  return { root, project, out: path.join(root, 'report') };
}

function attached() {
  return { isError: false, value: { success: true, executed: 1, results: [{ command_type: 'add_script', status: 'success', result: { compiled: true, class_name: scriptName, script_component_guid: 'c9', guid: 'r7', asset_path: `Assets/Scripts/${scriptName}.ts` } }] } };
}

test('script log fixture requires an explicit disposable marker and a project identity', () => {
  const f = fixture();
  assert.equal(assertDisposableFixture(f.project), 'fixture-id');
  fs.writeFileSync(path.join(f.project, FIXTURE_MARKER), 'wrong');
  assert.throws(() => assertDisposableFixture(f.project), /DISPOSABLE_MARKER_MISMATCH/);
  fs.writeFileSync(path.join(f.project, FIXTURE_MARKER), FIXTURE_CONTENT);
  fs.writeFileSync(path.join(f.project, 'effect.dyehpj'), '{}');
  assert.throws(() => assertDisposableFixture(f.project), /FIXTURE_PROJECT_ID_MISSING/);
});

test('a compiled script is not called attached without a native component receipt', () => {
  const good = attached();
  assert.deepEqual(assertAttachedScript(good), { guid: 'r7', asset_path: `Assets/Scripts/${scriptName}.ts`, component_guid: 'c9' });
  const missing = structuredClone(good); delete missing.value.results[0].result.script_component_guid;
  assert.throws(() => assertAttachedScript(missing), /SCRIPT_NOT_ATTACHED/);
  const failed = structuredClone(good); failed.value.results[0].result.attach_error = 'SCRIPT_RESOURCE_NOT_FOUND';
  assert.throws(() => assertAttachedScript(failed), /SCRIPT_NOT_ATTACHED.*SCRIPT_RESOURCE_NOT_FOUND/);
  const uncompiled = structuredClone(good); uncompiled.value.results[0].result.compiled = false;
  assert.throws(() => assertAttachedScript(uncompiled), /SCRIPT_CREATE_NOT_COMPILED/);
});

function playReceipt(out, label, { good, bad, success, actual, logs }) {
  const dir = path.join(out, label); fs.mkdirSync(dir, { recursive: true });
  const evidence = path.join(dir, 'evidence.json');
  fs.writeFileSync(evidence, JSON.stringify({ logs: [{ content: 'startup only' }], results: [{ logs: logs.map((content) => ({ content })) }] }));
  return { isError: !success, value: { success, evidence_file: evidence, report_file: path.join(dir, 'report.json'), summary: { executed: 1, checks: 1 }, results: [{ status: 'executed', checks: [{ kind: 'log', passed: success, actual }] }] } };
}

test('step-local logs prove positive and negative playthrough outcomes', () => {
  const f = fixture();
  const positive = playReceipt(f.out, 'positive', { good: 'GOOD', success: true, actual: 1, logs: ['GOOD'] });
  assert.equal(assertLogResult(positive, { marker: 'GOOD', badMarker: 'BAD', expectPass: true, outDir: f.out }).actual, 1);
  const negative = playReceipt(f.out, 'negative', { bad: 'BAD', success: false, actual: 0, logs: ['BAD'] });
  assert.equal(assertLogResult(negative, { marker: 'GOOD', badMarker: 'BAD', expectPass: false, outDir: f.out }).actual, 0);
  const noExecution = playReceipt(f.out, 'no-execution', { bad: 'BAD', success: false, actual: 0, logs: [] });
  assert.throws(() => assertLogResult(noExecution, { marker: 'GOOD', badMarker: 'BAD', expectPass: false, outDir: f.out }), /NEGATIVE_FAULT_NOT_EXECUTED/);
  const startupOnly = playReceipt(f.out, 'startup-only', { good: 'GOOD', success: true, actual: 1, logs: [] });
  fs.writeFileSync(startupOnly.value.evidence_file, JSON.stringify({ logs: [{ content: 'GOOD' }], results: [{ logs: [] }] }));
  assert.throws(() => assertLogResult(startupOnly, { marker: 'GOOD', badMarker: 'BAD', expectPass: true, outDir: f.out }), /SCRIPT_DID_NOT_LOG/);
  const skipped = playReceipt(f.out, 'skipped', { good: 'GOOD', success: true, actual: 1, logs: ['GOOD'] });
  skipped.value.results[0].status = 'not_run';
  assert.throws(() => assertLogResult(skipped, { marker: 'GOOD', badMarker: 'BAD', expectPass: true, outDir: f.out }), /PLAYTHROUGH_STEP_NOT_EXECUTED/);
});

function fakeEditor(f, { suppressBadLog = false, failAfterBadEdit = false } = {}) {
  const source = path.join(f.project, 'Assets', 'Scripts', `${scriptName}.ts`);
  const state = { targetOpen: true, unsaved: false, badEditSeen: false, badSourceObserved: false, calls: [] };
  const reply = (value, isError = false) => ({ isError, content: [{ type: 'text', text: JSON.stringify(value) }] });
  const client = { callTool: async ({ name, arguments: args }) => {
    state.calls.push(name);
    if (name === 'ext_status') return reply({ windows: [
      { instance_id: '1', project_path: '/original-project', unsaved_changes: true },
      ...(state.targetOpen ? [{ instance_id: '2', project_path: f.project, unsaved_changes: state.unsaved }] : []),
    ] });
    if (name === 'managed_scene' && args.action === 'apply') { state.unsaved = true; return reply({ success: true, executed: 1 }); }
    if (name === 'managed_scene' && args.action === 'query') return reply({ objects: [{ name: 'XSLogRuntimeHost', guid: '11111111-1111-1111-1111-111111111111' }] });
    if (name === 'edit_by_dsl') {
      const command = args.commands[0];
      if (command.command_type === 'add_script') { fs.writeFileSync(source, command.params.code); state.unsaved = true; return reply(attached().value); }
      if (command.command_type === 'edit_script') {
        fs.writeFileSync(source, command.params.code); state.unsaved = true;
        if (command.params.code.includes('XS_LOG_BAD_')) {
          state.badEditSeen = true;
          if (failAfterBadEdit) throw Error('LOST_EDIT_REPLY');
        }
        return reply({ success: true, executed: 1 });
      }
    }
    if (name === 'playthrough_test') {
      const code = fs.readFileSync(source, 'utf8');
      const marker = code.match(/console\.log\('([^']+)'\)/)?.[1];
      if (!marker) throw Error('FAKE_SCRIPT_HAS_NO_MARKER');
      const bad = marker.startsWith('XS_LOG_BAD_');
      if (bad) state.badSourceObserved = true;
      const label = args.steps[0].id;
      const receipt = playReceipt(f.out, label, { success: !bad, actual: bad ? 0 : 1, logs: bad && suppressBadLog ? [] : [marker] });
      return reply(receipt.value, receipt.isError);
    }
    if (name === 'save_project') { state.unsaved = false; return reply({ save_status: 'succeeded' }); }
    if (name === 'project_close') { state.targetOpen = false; return reply({ closed: true, discarded_changes: false }); }
    throw Error(`UNEXPECTED_TOOL: ${name}`);
  } };
  return { client, state, source };
}

test('a disposable log run verifies attach, executed fault, restoration and safe close', async () => {
  const f = fixture(), fake = fakeEditor(f);
  const report = await runScriptLogCheck({ client: fake.client, projectPath: f.project, instanceId: '2', outDir: f.out, now: () => 1 });
  assert.equal(report.success, true, report.error);
  assert.equal(fake.state.badEditSeen, true, 'bad edit reached the editor');
  assert.equal(fake.state.badSourceObserved, true, 'bad source was active during the negative run');
  assert.equal(fake.state.targetOpen, false);
  assert.equal(report.stages.length, 8);
  assert.equal(fs.existsSync(path.join(f.out, 'report.json')), true);
});

test('a missing bad-marker log cannot pass the negative control and restores the script', async () => {
  const f = fixture(), fake = fakeEditor(f, { suppressBadLog: true });
  const report = await runScriptLogCheck({ client: fake.client, projectPath: f.project, instanceId: '2', outDir: f.out });
  assert.equal(fake.state.badEditSeen, true, 'fault injection reached edit_script');
  assert.equal(fake.state.badSourceObserved, true, 'faulty source ran during the negative step');
  assert.equal(report.success, false);
  assert.equal(report.stages.find((row) => row.name === 'negative-log')?.error, 'NEGATIVE_FAULT_NOT_EXECUTED');
  assert.equal(report.recovery?.script_restored, true);
  assert.match(fs.readFileSync(fake.source, 'utf8'), /XS_LOG_OK_/);
  assert.equal(fake.state.targetOpen, true, 'failed checks leave the disposable window open for inspection');
});

test('a lost edit reply still restores source bytes changed before the error', async () => {
  const f = fixture(), fake = fakeEditor(f, { failAfterBadEdit: true });
  const report = await runScriptLogCheck({ client: fake.client, projectPath: f.project, instanceId: '2', outDir: f.out });
  assert.equal(fake.state.badEditSeen, true, 'the failed call wrote the bad source before losing its reply');
  assert.equal(report.success, false);
  assert.match(report.error, /LOST_EDIT_REPLY/);
  assert.equal(report.recovery?.script_restored, true);
  assert.match(fs.readFileSync(fake.source, 'utf8'), /XS_LOG_OK_/);
  assert.equal(fake.state.targetOpen, true);
});
