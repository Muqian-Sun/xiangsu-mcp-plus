// Windows 10.0.0 official plan/AGame acceptance on a fresh, owned project.
// node scripts/e2e-windows-official.mjs C:\\path\\to\\scenario.json
// The scenario supplies an existing project_root, an absolute report_path and the user's exact message.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const names = [
  'preflight', 'project_new', 'plan_create', 'plan_read', 'agame_workspace_before',
  'agame_init', 'agame_workspace_after', 'agame_build', 'agame_delivery',
  'agame_import', 'agame_delivery_after_import', 'save_fixture', 'close_fixture', 'verify_original',
];

function requireValue(condition, code) {
  if (!condition) throw Error(code);
}

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const canonical = (p) => {
    try { return fs.realpathSync.native(p).toLowerCase(); }
    catch { return path.resolve(p).toLowerCase(); }
  };
  return canonical(a) === canonical(b);
}

function readToolJson(response, name) {
  requireValue(response && !response.isError, `${name.toUpperCase()}_FAILED: ${response?.content?.[0]?.text || 'no response'}`);
  const content = response.content?.filter((item) => item.type === 'text');
  requireValue(content?.length === 1, `${name.toUpperCase()}_TEXT_RESPONSE_REQUIRED`);
  let value;
  try { value = JSON.parse(content[0].text); }
  catch { throw Error(`${name.toUpperCase()}_BAD_JSON`); }
  requireValue(value && typeof value === 'object' && !Array.isArray(value), `${name.toUpperCase()}_OBJECT_RESPONSE_REQUIRED`);
  return value;
}

function positiveString(value, code) {
  requireValue(typeof value === 'string' && value.trim().length > 0, code);
  return value;
}

export function isWithinRoot(root, file, pathApi = path) {
  const relative = pathApi.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(relative);
}

export function verifyPackage(file, digest, authorRoot) {
  positiveString(file, 'AGAME_PACKAGE_PATH_MISSING');
  requireValue(path.isAbsolute(file) && fs.statSync(file).isFile(), 'AGAME_PACKAGE_FILE_MISSING');
  requireValue(isWithinRoot(fs.realpathSync.native(authorRoot), fs.realpathSync.native(file)), 'AGAME_PACKAGE_OUTSIDE_AUTHOR_ROOT');
  requireValue(typeof digest === 'string' && /^[0-9a-f]{64}$/i.test(digest), 'AGAME_DIGEST_INVALID');
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  requireValue(actual.toLowerCase() === digest.toLowerCase(), `AGAME_DIGEST_MISMATCH: ${actual}`);
  return { file, bytes: fs.statSync(file).size, digest: actual };
}

function validateConfig(config, platform) {
  requireValue(platform === 'win32', 'WINDOWS_REQUIRED');
  requireValue(config && typeof config === 'object' && !Array.isArray(config), 'SCENARIO_OBJECT_REQUIRED');
  requireValue(typeof config.project_root === 'string' && path.isAbsolute(config.project_root) && fs.statSync(config.project_root).isDirectory(), 'PROJECT_ROOT_DIRECTORY_REQUIRED');
  requireValue(typeof config.report_path === 'string' && path.isAbsolute(config.report_path), 'ABSOLUTE_REPORT_PATH_REQUIRED');
  positiveString(config.user_message, 'EXACT_USER_MESSAGE_REQUIRED');
  requireValue(config.import_package === undefined || typeof config.import_package === 'boolean', 'IMPORT_PACKAGE_BOOLEAN_REQUIRED');
}

async function connect() {
  const client = new Client({ name: 'windows-official-gap-acceptance', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [server],
    env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' },
  }));
  return client;
}

export async function runOfficialScenario(config, { platform = process.platform, connectClient = connect } = {}) {
  validateConfig(config, platform);
  let fixturePath;
  const report = {
    started: new Date().toISOString(), fixture_path: null,
    scope: config.import_package ? 'build_and_import' : 'build_only', tool_calls: [],
    steps: names.map((name) => ({ name, status: 'not_run' })),
  };
  const row = (name) => report.steps.find((entry) => entry.name === name);
  const save = () => {
    fs.mkdirSync(path.dirname(config.report_path), { recursive: true });
    const pending = `${config.report_path}.pending`;
    fs.writeFileSync(pending, JSON.stringify(report, null, 2));
    fs.renameSync(pending, config.report_path);
  };
  const step = async (name, fn) => {
    const entry = row(name);
    requireValue(entry?.status === 'not_run', `DUPLICATE_STAGE: ${name}`);
    entry.status = 'running'; save();
    try {
      const detail = await fn();
      entry.status = 'passed'; entry.detail = detail; save();
      return detail;
    } catch (error) {
      entry.status = 'failed'; entry.error = error.message; save();
      throw error;
    }
  };
  const call = async (client, name, args, timeout = 180000) => {
    const response = await client.callTool({ name, arguments: args }, undefined, { timeout });
    report.tool_calls.push({ name, args, isError: !!response?.isError, content: response?.content });
    save();
    return readToolJson(response, name);
  };
  let client, original, fixtureId, planId, taskId, authorRoot, built, importBinding;
  save();
  try {
    client = await connectClient();
    original = await step('preflight', async () => {
      const status = await call(client, 'ext_status', {});
      requireValue(status.official?.connected === true, 'OFFICIAL_MCP_UNAVAILABLE');
      requireValue(Array.isArray(status.windows) && status.windows.length === 1, 'ONE_EXISTING_WINDOW_REQUIRED');
      const win = status.windows[0];
      positiveString(win.instance_id, 'ORIGINAL_INSTANCE_MISSING');
      positiveString(win.project_path, 'ORIGINAL_PROJECT_MISSING');
      requireValue(Number.isSafeInteger(win.pid) && win.pid > 0, 'ORIGINAL_PID_MISSING');
      requireValue(typeof win.unsaved_changes === 'boolean', 'ORIGINAL_UNSAVED_STATE_UNREADABLE');
      requireValue(win.self_check?.ok === true, 'ORIGINAL_PLUGIN_UNHEALTHY');
      const relative = path.relative(fs.realpathSync.native(win.project_path), fs.realpathSync.native(config.project_root));
      requireValue(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative), 'PROJECT_ROOT_INSIDE_OPEN_PROJECT');
      return { pid: win.pid, instance_id: win.instance_id, project_path: win.project_path, unsaved_changes: win.unsaved_changes };
    });
    fixturePath = fs.mkdtempSync(path.join(config.project_root, 'xs-win10-official-gap-'));
    report.fixture_path = fixturePath; save();

    await step('project_new', async () => {
      const created = await call(client, 'project_new', { path: fixturePath }, 180000);
      fixtureId = positiveString(created.instance_id, 'FIXTURE_INSTANCE_MISSING');
      requireValue(Number.isSafeInteger(created.pid) && created.pid > 0, 'FIXTURE_PID_MISSING');
      requireValue(fixtureId !== original.instance_id && samePath(created.project_path, fixturePath), 'FIXTURE_IDENTITY_MISMATCH');
      const info = JSON.parse(fs.readFileSync(path.join(fixturePath, 'effect.dyehpj'), 'utf8'));
      report.project_id = positiveString(info.projectID, 'FIXTURE_PROJECT_ID_MISSING');
      return { instance_id: fixtureId, project_path: created.project_path, project_id: report.project_id };
    });

    const title = config.plan_title || 'Windows 10.0.0 AGame isolated validation';
    const createdPlan = await step('plan_create', async () => {
      const result = await call(client, 'project_plan', {
        instance_id: fixtureId, action: 'create', intention: '在一次性测试工程验证计划写入与回读',
        plan: { title, objective: '验证 AGame 作者工作区与编译交接', implementation_route: 'agame' },
        input_messages: [{ text: config.user_message }],
      });
      requireValue(result.success === true && result.project_id === report.project_id, 'PLAN_CREATE_PROJECT_MISMATCH');
      planId = positiveString(result.plan?.plan_id ?? result.plan_id, 'PLAN_ID_MISSING');
      return result;
    });
    await step('plan_read', async () => {
      const result = await call(client, 'project_plan', { instance_id: fixtureId, action: 'read', plan_id: planId, intention: '核对一次性工程计划' });
      const selected = result.plan ?? result.current_plan ?? result.plans?.[planId];
      requireValue(result.success === true && result.has_plan === true && result.project_id === report.project_id, 'PLAN_READ_PROJECT_MISMATCH');
      requireValue((result.plan_id ?? selected?.plan_id) === planId && selected?.title === title, 'PLAN_READBACK_MISMATCH');
      return { plan_id: planId, title: selected.title, project_id: result.project_id };
    });
    requireValue((createdPlan.plan?.plan_id ?? createdPlan.plan_id) === planId, 'PLAN_CREATE_ID_CHANGED');

    await step('agame_workspace_before', async () => {
      const result = await call(client, 'agame_production', { instance_id: fixtureId, action: 'get_workspace', intention: '确认一次性工程尚无 AGame 作者工作区' });
      requireValue(result.hasWorkspace === false, 'AGAME_WORKSPACE_ALREADY_EXISTS');
      return result;
    });
    await step('agame_init', async () => {
      const result = await call(client, 'agame_production', {
        instance_id: fixtureId, action: 'init', planId,
        gameName: config.game_name || 'Windows 验收样例', requirements: [config.user_message],
        intention: '在一次性工程初始化 AGame 作者工作区',
      }, 180000);
      taskId = positiveString(result.taskId, 'AGAME_TASK_ID_MISSING');
      authorRoot = positiveString(result.authorRoot, 'AGAME_AUTHOR_ROOT_MISSING');
      requireValue(path.isAbsolute(authorRoot) && fs.statSync(authorRoot).isDirectory(), 'AGAME_AUTHOR_ROOT_NOT_FOUND');
      for (const file of ['src/game.ts', 'src/models.ts', 'game.config.json', 'managed-files.json']) {
        requireValue(fs.statSync(path.join(authorRoot, file)).isFile(), `AGAME_AUTHOR_FILE_MISSING: ${file}`);
      }
      requireValue(result.planId === undefined || result.planId === planId, 'AGAME_PLAN_BINDING_MISMATCH');
      return result;
    });
    await step('agame_workspace_after', async () => {
      const result = await call(client, 'agame_production', { instance_id: fixtureId, action: 'get_workspace', intention: '读回 AGame 作者工作区身份' });
      requireValue(result.hasWorkspace === true && result.taskId === taskId && samePath(result.authorRoot, authorRoot), 'AGAME_WORKSPACE_READBACK_MISMATCH');
      requireValue(result.planId === undefined || result.planId === planId, 'AGAME_WORKSPACE_PLAN_MISMATCH');
      return { taskId: result.taskId, authorRoot: result.authorRoot, planId: result.planId ?? null };
    });
    built = await step('agame_build', async () => {
      const result = await call(client, 'agame_production', { instance_id: fixtureId, action: 'build', taskId, intention: '编译一次性 AGame 作者工程' }, 300000);
      const checked = verifyPackage(result.packagePath, result.digest, authorRoot);
      positiveString(result.compilerVersion, 'AGAME_COMPILER_VERSION_MISSING');
      return { taskId, compilerVersion: result.compilerVersion, ...checked };
    });
    await step('agame_delivery', async () => {
      const result = await call(client, 'agame_production', { instance_id: fixtureId, action: 'get_delivery', taskId, intention: '核对 AGame 编译交接身份' });
      requireValue(result.taskId === taskId, 'AGAME_DELIVERY_TASK_MISMATCH');
      if (result.digest !== undefined) requireValue(result.digest === built.digest, 'AGAME_DELIVERY_DIGEST_MISMATCH');
      return result;
    });

    if (config.import_package === true) {
      await step('agame_import', async () => {
        const result = await call(client, 'agame_production', {
          instance_id: fixtureId, action: 'import_package', taskId, expectedDigest: built.digest,
          importMode: 'new', intention: '仅向一次性工程导入已核摘要的 AGame 包',
        }, 300000);
        requireValue(result.taskId === taskId && result.importState === 'imported' && result.result?.imported === true
          && result.digest === built.digest && result.result.digest === built.digest, 'AGAME_IMPORT_NOT_CONFIRMED');
        importBinding = result.binding ?? result.result.binding;
        positiveString(importBinding?.assetGuid, 'AGAME_IMPORT_ASSET_GUID_MISSING');
        positiveString(importBinding?.sceneObjectGuid, 'AGAME_IMPORT_SCENE_GUID_MISSING');
        const relative = positiveString(importBinding.assetPath ?? result.result.assetPath, 'AGAME_IMPORT_ASSET_PATH_MISSING');
        const importedPath = path.resolve(fixturePath, relative);
        requireValue(fs.statSync(importedPath).isFile() && isWithinRoot(fs.realpathSync.native(fixturePath), fs.realpathSync.native(importedPath)), 'AGAME_IMPORTED_PACKAGE_MISSING');
        const actual = crypto.createHash('sha256').update(fs.readFileSync(importedPath)).digest('hex');
        requireValue(actual === built.digest, 'AGAME_IMPORTED_PACKAGE_DIGEST_MISMATCH');
        requireValue(result.result.previewReload?.status === 'passed', 'AGAME_IMPORT_PREVIEW_RELOAD_FAILED');
        return result;
      });
      await step('agame_delivery_after_import', async () => {
        const result = await call(client, 'agame_production', { instance_id: fixtureId, action: 'get_delivery', taskId, intention: '核对一次性 AGame 包导入与场景绑定' });
        requireValue(result.taskId === taskId && result.digest === built.digest && result.importState === 'imported', 'AGAME_DELIVERY_IMPORT_MISMATCH');
        requireValue(result.binding?.assetGuid === importBinding.assetGuid && result.binding?.sceneObjectGuid === importBinding.sceneObjectGuid, 'AGAME_DELIVERY_BINDING_MISMATCH');
        return result;
      });
    } else {
      row('agame_import').status = 'skipped'; row('agame_import').reason = 'import_package=false'; save();
      row('agame_delivery_after_import').status = 'skipped'; row('agame_delivery_after_import').reason = 'import_package=false'; save();
    }
  } catch (error) {
    report.error = error.message;
  } finally {
    if (client && fixtureId) {
      try {
        await step('save_fixture', async () => {
          const status = await call(client, 'ext_status', {});
          const matches = status.windows?.filter((win) => win.instance_id === fixtureId && samePath(win.project_path, fixturePath));
          requireValue(matches?.length === 1, 'FIXTURE_NOT_UNIQUELY_OPEN');
          const saved = await call(client, 'save_project', { instance_id: fixtureId, path: fixturePath, intention: '保存一次性验收工程以安全关闭窗口' });
          requireValue(saved.save_status === 'succeeded', 'FIXTURE_SAVE_FAILED');
          const after = await call(client, 'ext_status', {});
          const win = after.windows?.find((item) => item.instance_id === fixtureId && samePath(item.project_path, fixturePath));
          requireValue(win && win.unsaved_changes === false, 'FIXTURE_STILL_UNSAVED');
          return { project_path: fixturePath, unsaved_changes: false };
        });
        await step('close_fixture', async () => {
          const closed = await call(client, 'project_close', { instance_id: fixtureId, discard_changes: false });
          requireValue(closed.closed === true && closed.discarded_changes === false && samePath(closed.project_path, fixturePath), 'FIXTURE_CLOSE_NOT_CONFIRMED');
          return closed;
        });
      } catch (error) {
        report.cleanup_error = error.message;
        if (row('close_fixture').status === 'not_run') {
          row('close_fixture').status = 'skipped'; row('close_fixture').reason = 'save_fixture_failed'; save();
        }
      }
    } else {
      row('save_fixture').status = 'skipped'; row('save_fixture').reason = fixtureId ? 'client_unavailable' : 'fixture_not_created';
      row('close_fixture').status = 'skipped'; row('close_fixture').reason = fixtureId ? 'client_unavailable' : 'fixture_not_created';
    }
    if (client && original) {
      try {
        await step('verify_original', async () => {
          const status = await call(client, 'ext_status', {});
          const win = status.windows?.find((item) => item.instance_id === original.instance_id && samePath(item.project_path, original.project_path));
          requireValue(win && win.pid === original.pid && win.unsaved_changes === original.unsaved_changes, 'ORIGINAL_PROJECT_STATE_CHANGED');
          return { instance_id: win.instance_id, project_path: win.project_path, unsaved_changes: win.unsaved_changes };
        });
      } catch (error) { report.original_check_error = error.message; }
    } else {
      row('verify_original').status = 'skipped'; row('verify_original').reason = original ? 'client_unavailable' : 'preflight_not_completed';
    }
    if (client) await client.close().catch((error) => { report.client_close_error = error.message; });
    report.finished = new Date().toISOString();
    report.passed = !report.error && !report.cleanup_error && !report.original_check_error && !report.client_close_error &&
      report.steps.every((entry) => entry.status === 'passed' ||
        (['agame_import', 'agame_delivery_after_import'].includes(entry.name) && entry.status === 'skipped'));
    save();
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let report;
  try {
    const scenario = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    report = await runOfficialScenario(scenario);
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
  if (report) {
    console.log(JSON.stringify({ passed: report.passed, report_path: JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).report_path }));
    if (!report.passed) process.exitCode = 1;
  }
}
