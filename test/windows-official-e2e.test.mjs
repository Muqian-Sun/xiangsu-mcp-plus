import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isWithinRoot, runOfficialScenario } from '../scripts/e2e-windows-official.mjs';

test('package containment rejects Windows cross-drive and prefix-sibling paths', () => {
  const root = 'C:\\author';
  const crossDrive = 'D:\\package\\game.gamebundle';
  const prefixSibling = 'C:\\author-old\\game.gamebundle';
  assert.equal(path.win32.isAbsolute(path.win32.relative(root, crossDrive)), true, 'cross-drive input reaches the absolute-relative case');
  assert.equal(path.win32.relative(root, prefixSibling).startsWith(`..${path.win32.sep}`), true, 'prefix sibling reaches the parent case');
  assert.equal(isWithinRoot(root, crossDrive, path.win32), false);
  assert.equal(isWithinRoot(root, prefixSibling, path.win32), false);
  assert.equal(isWithinRoot(root, 'C:\\author\\dist\\game.gamebundle', path.win32), true);
});

function world(t, faults = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-official-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = path.join(root, 'original');
  const project_root = path.join(root, 'fixtures');
  fs.mkdirSync(original); fs.mkdirSync(project_root);
  const config = {
    project_root,
    report_path: path.join(root, 'report.json'),
    user_message: '还没测的卡住失败的想方案，先本地开发完，然后真机测试',
    import_package: faults.import_package ?? false,
  };
  const state = { calls: [], fixture: null, plan: null, workspace: null, imported: false, markers: {}, original };
  const text = (value) => ({ isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] });
  const windows = () => [
    { pid: 1, instance_id: '1', project_path: original, unsaved_changes: true, self_check: { ok: true } },
    ...(state.fixture ? [{ pid: 2, instance_id: '2', project_path: state.fixture.path, unsaved_changes: state.fixture.changed, self_check: { ok: true } }] : []),
  ];
  const client = {
    async callTool({ name, arguments: args }) {
      state.calls.push({ name, args });
      if (name === 'ext_status') return text({ official: { connected: true }, windows: windows() });
      if (name === 'project_new') {
        state.fixture = { path: args.path, changed: true };
        fs.writeFileSync(path.join(args.path, 'effect.dyehpj'), JSON.stringify({ projectID: 'project-test' }));
        return text({ pid: 2, instance_id: '2', project_path: args.path });
      }
      if (name === 'project_plan' && args.action === 'create') {
        state.plan = { plan_id: 'plan-test', title: args.plan.title };
        state.markers.nestedPlanReceipt = true;
        return text({ success: true, project_id: 'project-test', plan: { ...state.plan } });
      }
      if (name === 'project_plan' && args.action === 'read') {
        if (faults.planTitleMismatch) state.markers.planTitleMismatch = true;
        return text({ success: true, project_id: 'project-test', has_plan: true, plan_id: state.plan.plan_id,
          plan: { ...state.plan, title: faults.planTitleMismatch ? 'another title' : state.plan.title } });
      }
      if (name === 'agame_production' && args.action === 'get_workspace') {
        return text(state.workspace ? { hasWorkspace: true, ...state.workspace } : { hasWorkspace: false });
      }
      if (name === 'agame_production' && args.action === 'init') {
        const authorRoot = path.join(state.fixture.path, 'author');
        fs.mkdirSync(path.join(authorRoot, 'src'), { recursive: true });
        for (const file of ['src/game.ts', 'src/models.ts', 'game.config.json', 'managed-files.json']) fs.writeFileSync(path.join(authorRoot, file), 'fixture');
        state.workspace = { taskId: 'task-test', authorRoot, planId: args.planId };
        return text(state.workspace);
      }
      if (name === 'agame_production' && args.action === 'build') {
        const file = faults.outsidePackage ? path.join(root, 'outside.gamebundle') : path.join(state.workspace.authorRoot, 'dist', 'game.gamebundle');
        if (faults.outsidePackage) state.markers.outsidePackage = true;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'real package bytes');
        const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (faults.badDigest) {
          assert.notEqual(actual, '0'.repeat(64), 'digest injection must differ from package bytes');
          state.markers.badDigest = true;
        }
        state.digest = actual;
        return text({ packagePath: file, digest: faults.badDigest ? '0'.repeat(64) : actual, compilerVersion: 'fixture-compiler' });
      }
      if (name === 'agame_production' && args.action === 'get_delivery') return text({
        taskId: state.workspace.taskId, digest: state.digest,
        importState: state.imported ? 'imported' : 'not_submitted',
        hostAcceptance: state.imported ? 'incomplete' : 'not_run',
        ...(state.imported ? { binding: state.importBinding } : {}),
      });
      if (name === 'agame_production' && args.action === 'import_package') {
        state.imported = true;
        state.markers.nestedAgameImport = true;
        const assetPath = 'Assets/game.gamebundle';
        const imported = path.join(state.fixture.path, assetPath);
        fs.mkdirSync(path.dirname(imported), { recursive: true });
        fs.copyFileSync(path.join(state.workspace.authorRoot, 'dist', 'game.gamebundle'), imported);
        if (faults.importedDigestMismatch) { fs.writeFileSync(imported, 'corrupted imported package'); state.markers.importedDigestMismatch = true; }
        state.importBinding = { assetGuid: 'asset-test', sceneObjectGuid: 'scene-test', assetPath };
        return text({ taskId: state.workspace.taskId, digest: args.expectedDigest, importState: 'imported', hostAcceptance: 'incomplete',
          binding: state.importBinding,
          result: { imported: true, digest: args.expectedDigest, previewReload: { status: 'passed' } } });
      }
      if (name === 'save_project') {
        assert.equal(args.instance_id, '2', 'only the fixture may be saved');
        if (faults.saveLeavesDirty) state.markers.saveLeavesDirty = true;
        else state.fixture.changed = false;
        return text({ save_status: 'succeeded' });
      }
      if (name === 'project_close') {
        assert.equal(args.instance_id, '2', 'only the fixture may be closed');
        assert.equal(args.discard_changes, false, 'unsaved changes may never be discarded');
        const project_path = state.fixture.path;
        state.fixture = null;
        return text({ closed: true, project_path, discarded_changes: false });
      }
      throw Error(`UNEXPECTED_TOOL: ${name} ${JSON.stringify(args)}`);
    },
    async close() {},
  };
  return { config, state, connectClient: async () => client };
}

test('official Windows scenario uses an owned project and preserves the original unsaved window', async (t) => {
  const w = world(t);
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.nestedPlanReceipt, true, 'the native-like nested plan receipt was returned');
  assert.equal(report.passed, true, report.error || report.cleanup_error);
  assert.equal(report.scope, 'build_only');
  assert.equal(report.steps.find((s) => s.name === 'agame_import').status, 'skipped');
  assert.equal(w.state.fixture, null, 'the disposable project window was closed');
  assert.equal(w.state.calls.filter((c) => c.name === 'project_close').length, 1);
  assert.equal(JSON.parse(fs.readFileSync(w.config.report_path)).passed, true, 'finished report was written');
});

test('official Windows scenario verifies a package before importing it', async (t) => {
  const w = world(t, { import_package: true });
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.nestedAgameImport, true, 'the real nested import receipt shape was returned');
  assert.equal(report.passed, true, report.error || report.cleanup_error);
  assert.equal(report.scope, 'build_and_import');
  assert.equal(w.state.imported, true);
  assert.equal(report.steps.find((s) => s.name === 'agame_delivery_after_import').status, 'passed');
  assert.equal(w.state.fixture, null);
});

test('a native imported package with changed bytes cannot pass delivery verification', async (t) => {
  const w = world(t, { import_package: true, importedDigestMismatch: true });
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.importedDigestMismatch, true, 'the imported asset bytes were changed');
  assert.equal(report.passed, false);
  assert.equal(report.error, 'AGAME_IMPORTED_PACKAGE_DIGEST_MISMATCH');
  assert.equal(report.steps.find((s) => s.name === 'close_fixture').status, 'passed');
});

test('a wrong plan readback fails and still safely closes the disposable project', async (t) => {
  const w = world(t, { planTitleMismatch: true });
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.planTitleMismatch, true, 'wrong title was actually returned');
  assert.equal(report.passed, false);
  assert.equal(report.error, 'PLAN_READBACK_MISMATCH');
  assert.equal(report.steps.find((s) => s.name === 'agame_init').status, 'not_run');
  assert.equal(report.steps.find((s) => s.name === 'close_fixture').status, 'passed');
  assert.equal(w.state.fixture, null);
});

test('a wrong build digest fails before any package import', async (t) => {
  const w = world(t, { badDigest: true, import_package: true });
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.badDigest, true, 'wrong digest was actually returned');
  assert.equal(report.passed, false);
  assert.match(report.error, /^AGAME_DIGEST_MISMATCH/);
  assert.equal(w.state.calls.filter((c) => c.name === 'agame_production' && c.args.action === 'import_package').length, 0);
  assert.equal(report.steps.find((s) => s.name === 'close_fixture').status, 'passed');
});

test('a package outside the owned author directory is never imported', async (t) => {
  const w = world(t, { outsidePackage: true, import_package: true });
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.outsidePackage, true, 'the package was written outside the author directory');
  assert.equal(report.passed, false);
  assert.equal(report.error, 'AGAME_PACKAGE_OUTSIDE_AUTHOR_ROOT');
  assert.equal(w.state.calls.filter((c) => c.name === 'agame_production' && c.args.action === 'import_package').length, 0);
  assert.equal(report.steps.find((s) => s.name === 'close_fixture').status, 'passed');
});

test('an unsaved disposable project stays open when save did not clear its changed state', async (t) => {
  const w = world(t, { saveLeavesDirty: true });
  const report = await runOfficialScenario(w.config, { platform: 'win32', connectClient: w.connectClient });
  assert.equal(w.state.markers.saveLeavesDirty, true, 'save kept the fixture dirty');
  assert.equal(report.passed, false);
  assert.equal(report.cleanup_error, 'FIXTURE_STILL_UNSAVED');
  assert.equal(report.steps.find((s) => s.name === 'close_fixture').status, 'skipped');
  assert.equal(w.state.calls.filter((c) => c.name === 'project_close').length, 0);
  assert.ok(w.state.fixture, 'the fixture window was left for inspection');
});
