// Windows 10.0.0 retest of the editor-9.9.1 library, works, account and AI-history paths.
// Read-only by default. Optional imports use only projects created/downloaded by this run.
// node scripts/e2e-windows-legacy.mjs C:\\absolute\\scenario.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const stageNames = [
  'preflight', 'library_nav', 'library_search', 'library_package_list', 'works_list', 'works_search',
  'account_status', 'pipeline_works', 'ai_makeup_history', 'ai_vfx_history',
  'fixture_new', 'library_apply', 'fixture_save', 'fixture_close',
  'works_download', 'works_download_cleanup', 'works_open', 'works_scene', 'works_close', 'works_open_cleanup',
  'verify_original',
];
// Picked from a 17,281 B 9.9.1 successful sample: keep this retest under 1 MiB;
// recalibrate from the actual 10.0.0 works list if no candidate qualifies.
const maxWorkBytes = 1_048_576;
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function required(ok, code) { if (!ok) throw Error(code); }
function within(root, target) {
  const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(target));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  try { return fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase(); }
  catch { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); }
}
function validateConfig(config, platform) {
  required(platform === 'win32', 'WINDOWS_REQUIRED');
  required(config && typeof config === 'object' && !Array.isArray(config), 'SCENARIO_OBJECT_REQUIRED');
  required(typeof config.report_path === 'string' && path.isAbsolute(config.report_path), 'ABSOLUTE_REPORT_PATH_REQUIRED');
  const reportRelative = path.relative(os.tmpdir(), config.report_path);
  required(reportRelative && reportRelative !== '..' && !reportRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(reportRelative), 'REPORT_MUST_BE_UNDER_TEMP');
  required(!fs.existsSync(config.report_path) && !fs.existsSync(`${config.report_path}.pending`), 'REPORT_PATH_ALREADY_USED');
  required(typeof config.instance_id === 'string' && config.instance_id.trim(), 'EXPLICIT_INSTANCE_ID_REQUIRED');
  for (const key of ['run_library_apply', 'run_works_flow', 'run_ops', 'run_ai_history'])
    required(config[key] === undefined || typeof config[key] === 'boolean', `BOOLEAN_REQUIRED: ${key}`);
  required(!(config.run_library_apply && config.run_works_flow), 'SELECT_ONE_WRITE_FLOW');
  if (config.run_library_apply) required(typeof config.project_root === 'string' && path.isAbsolute(config.project_root) && fs.statSync(config.project_root).isDirectory(), 'PROJECT_ROOT_DIRECTORY_REQUIRED');
}
function parseTool(response, name) {
  const texts = response?.content?.filter((item) => item.type === 'text') || [];
  required(texts.length === 1, `TEXT_RESPONSE_REQUIRED(${name}): ${texts.length}`);
  if (response.isError) throw Error(`${name}: ${texts[0].text}`);
  if (name === 'scene_tree') return texts[0].text;
  try { return JSON.parse(texts[0].text); }
  catch { throw Error(`JSON_RESPONSE_REQUIRED(${name})`); }
}
async function connect() {
  const client = new Client({ name: 'windows-legacy-retest', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, XIANGSU_MCP_FLAT_TOOLS: '1' } }));
  return client;
}

export async function runLegacyScenario(config, { platform = process.platform, connectClient = connect } = {}) {
  validateConfig(config, platform);
  const report = {
    started: new Date().toISOString(), platform, original_instance_id: config.instance_id,
    scope: { library_apply: !!config.run_library_apply, works_flow: !!config.run_works_flow, ops: config.run_ops !== false, ai_history: config.run_ai_history !== false },
    stages: stageNames.map((name) => ({ name, status: 'not_run' })), calls: [],
    untested: ['image_ai_edit generation (cloud request)', 'AI makeup import (requires an explicit existing result)', 'AI VFX import (prior receipt uncertain)', 'icon_set/effect_check (requires a prepared effect fixture)'],
  };
  const row = (name) => report.stages.find((item) => item.name === name);
  const save = () => {
    fs.mkdirSync(path.dirname(config.report_path), { recursive: true });
    const pending = `${config.report_path}.pending`;
    fs.writeFileSync(pending, JSON.stringify(report, null, 2));
    fs.renameSync(pending, config.report_path);
  };
  const mark = (name, status, detail) => { const entry = row(name); required(entry?.status === 'not_run', `DUPLICATE_STAGE: ${name}`); entry.status = status; if (detail !== undefined) entry.detail = detail; save(); };
  const stage = async (name, fn) => {
    const entry = row(name); required(entry?.status === 'not_run', `DUPLICATE_STAGE: ${name}`);
    entry.status = 'running'; save();
    try { const value = await fn(); entry.status = 'passed'; entry.detail = value; return value; }
    catch (error) { entry.status = 'failed'; entry.error = error.message; return null; }
    finally { save(); }
  };
  const call = async (client, name, args = {}, timeout = 180000) => {
    const response = await client.callTool({ name, arguments: args }, undefined, { timeout });
    const text = response?.content?.find((item) => item.type === 'text')?.text || '';
    report.calls.push({ name, args, isError: !!response?.isError, excerpt: ['account_status', 'pipeline_works'].includes(name) ? '[account response omitted]' : text.slice(0, 1200) });
    save();
    return parseTool(response, name);
  };
  let client, original, fixture, work, workCandidate, packageCandidate, downloaded, attemptedDownload;
  save();
  try {
    client = await connectClient();
    original = await stage('preflight', async () => {
      const status = await call(client, 'ext_status');
      required(status.official?.connected === true && Array.isArray(status.windows), 'EDITOR_OR_OFFICIAL_UNAVAILABLE');
      const selected = status.windows.filter((win) => win.instance_id === config.instance_id);
      required(selected.length === 1 && typeof selected[0].project_path === 'string' && typeof selected[0].unsaved_changes === 'boolean' && selected[0].self_check?.ok === true, 'ORIGINAL_WINDOW_NOT_UNIQUE_OR_UNHEALTHY');
      if (config.run_library_apply || config.run_works_flow) required(status.windows.length === 1, 'ONE_EDITOR_WINDOW_REQUIRED_FOR_OPTIONAL_WRITES');
      if (config.run_library_apply) required(!within(selected[0].project_path, config.project_root), 'PROJECT_ROOT_INSIDE_ORIGINAL');
      return { pid: selected[0].pid, instance_id: selected[0].instance_id, project_path: selected[0].project_path, unsaved_changes: selected[0].unsaved_changes };
    });
    if (original) {
      await stage('library_nav', async () => { const value = await call(client, 'library_list', { instance_id: config.instance_id }); required(Array.isArray(value.panels), 'LIBRARY_PANELS_MISSING'); return { panels: value.panels.map((p) => ({ panel_key: p.panel_key, kind: p.kind })) }; });
      await stage('library_search', async () => { const value = await call(client, 'library_search', { instance_id: config.instance_id, query: '腮红', count: 12 }); required(Array.isArray(value.items), 'LIBRARY_SEARCH_ITEMS_MISSING'); return { count: value.items.length, total: value.total ?? null }; });
      const nav = row('library_nav').detail;
      const general = nav?.panels.find((p) => p.kind === 'general' && p.panel_key);
      if (general) await stage('library_package_list', async () => {
        const value = await call(client, 'library_list', { instance_id: config.instance_id, panel_key: general.panel_key, count: 12 });
        required(Array.isArray(value.items), 'LIBRARY_PAGE_ITEMS_MISSING');
        packageCandidate = value.items.find((item) => item.kind === 'package' && typeof item.template_id === 'string');
        return { panel_key: general.panel_key, count: value.items.length, candidate: packageCandidate ? { template_id: packageCandidate.template_id, title: packageCandidate.title } : null };
      });
      else mark('library_package_list', 'blocked', 'GENERAL_ASSET_PANEL_MISSING');

      const listedWorks = await stage('works_list', async () => {
        const value = await call(client, 'works_list', { instance_id: config.instance_id, count: 12 });
        required(Array.isArray(value.items) && Array.isArray(value.categories), 'WORKS_LIST_SHAPE_INVALID');
        required(typeof value.category?.id === 'string' && value.category.id, 'WORKS_CATEGORY_ID_MISSING');
        workCandidate = value.items.filter((item) => typeof item.template_id === 'string' && Number.isFinite(Number(item.file_size)) && Number(item.file_size) > 0 && Number(item.file_size) <= maxWorkBytes)
          .sort((a, b) => Number(a.file_size) - Number(b.file_size))[0];
        return { count: value.items.length, categories: value.categories.length, category_id: value.category?.id, max_candidate_bytes: maxWorkBytes, candidate: workCandidate ? { template_id: workCandidate.template_id, title: workCandidate.title, file_size: workCandidate.file_size } : null };
      });
      if (listedWorks) await stage('works_search', async () => { const value = await call(client, 'works_search', { instance_id: config.instance_id, category_id: listedWorks.category_id, query: '合掌', count: 12 }); required(Array.isArray(value.items), 'WORKS_SEARCH_ITEMS_MISSING'); return { count: value.items.length, total: value.total ?? null, incomplete: value.incomplete ?? null }; });
      else mark('works_search', 'blocked', 'WORKS_LIST_FAILED');

      if (config.run_ops !== false) {
        await stage('account_status', async () => { const value = await call(client, 'account_status'); const uid = value.profile?.uid; required(typeof uid === 'string' && uid.length > 0, 'ACCOUNT_UID_MISSING'); return { uid_sha256: sha256(uid), keys: Object.keys(value) }; });
        await stage('pipeline_works', async () => { const value = await call(client, 'pipeline_works'); required(Number.isSafeInteger(value.summary?.total), 'PIPELINE_TOTAL_MISSING'); return { total: value.summary.total, keys: Object.keys(value) }; });
      } else { mark('account_status', 'excluded', 'run_ops=false'); mark('pipeline_works', 'excluded', 'run_ops=false'); }
      if (config.run_ai_history !== false) {
        await stage('ai_makeup_history', async () => { const value = await call(client, 'ai_makeup', { instance_id: config.instance_id, action: 'tasks', count: 5 }); required(Array.isArray(value.items), 'AI_MAKEUP_HISTORY_MISSING'); return { count: value.items.length, has_more: value.has_more ?? null }; });
        await stage('ai_vfx_history', async () => { const value = await call(client, 'ai_vfx', { instance_id: config.instance_id, action: 'tasks', count: 5 }); required(Array.isArray(value.items), 'AI_VFX_HISTORY_MISSING'); return { count: value.items.length, has_more: value.has_more ?? null }; });
      } else { mark('ai_makeup_history', 'excluded', 'run_ai_history=false'); mark('ai_vfx_history', 'excluded', 'run_ai_history=false'); }

      if (config.run_library_apply && packageCandidate) {
        fixture = { path: fs.mkdtempSync(path.join(config.project_root, 'xs-win10-library-')), instance_id: null, saved: false };
        await stage('fixture_new', async () => {
          const created = await call(client, 'project_new', { path: fixture.path }, 240000);
          required(created.already_open !== true && typeof created.instance_id === 'string' && created.instance_id !== original.instance_id && samePath(created.project_path, fixture.path), 'LIBRARY_FIXTURE_IDENTITY_MISMATCH');
          fixture.instance_id = created.instance_id;
          fs.writeFileSync(path.join(fixture.path, '.xiangsu-mcp-plus-disposable-library'), 'owned-by-e2e-windows-legacy\n');
          return { instance_id: fixture.instance_id, project_path: fixture.path };
        });
        if (fixture.instance_id) await stage('library_apply', async () => {
          const value = await call(client, 'library_apply', { instance_id: fixture.instance_id, template_id: packageCandidate.template_id, auto_instantiate: false }, 240000);
          required(value.kind === 'package' && value.template_id === packageCandidate.template_id && (value.resources?.length > 0 || value.package_folders?.length > 0), 'LIBRARY_APPLY_NOT_CONFIRMED');
          return { template_id: value.template_id, resources: value.resources?.length ?? 0, package_folders: value.package_folders?.length ?? 0 };
        });
      } else { mark('fixture_new', config.run_library_apply ? 'blocked' : 'excluded', config.run_library_apply ? 'NO_PACKAGE_CANDIDATE' : 'run_library_apply=false'); mark('library_apply', config.run_library_apply ? 'blocked' : 'excluded', config.run_library_apply ? 'NO_PACKAGE_CANDIDATE' : 'run_library_apply=false'); }

      if (config.run_works_flow && !fixture?.instance_id) await runWorksFlow();
      else if (!config.run_works_flow) for (const name of ['works_download', 'works_open', 'works_scene']) mark(name, 'excluded', 'run_works_flow=false');
      else for (const name of ['works_download', 'works_open', 'works_scene']) mark(name, 'blocked', 'LIBRARY_FIXTURE_STILL_OPEN');
    }
  } catch (error) { report.error = error.message; }
  finally {
    if (client && fixture?.instance_id) {
      await stage('fixture_save', async () => {
        let saved = await call(client, 'save_project', { instance_id: fixture.instance_id, path: fixture.path, intention: '保存一次性素材库验收工程' });
        required(saved.save_status === 'succeeded', 'FIXTURE_SAVE_FAILED');
        let status = await call(client, 'ext_status');
        let win = status.windows?.find((item) => item.instance_id === fixture.instance_id && samePath(item.project_path, fixture.path));
        let attempts = 1;
        if (win?.unsaved_changes === true) {
          saved = await call(client, 'save_project', { instance_id: fixture.instance_id, path: fixture.path, intention: '首次保存回执成功但仍有修改，再原位保存一次性工程' });
          required(saved.save_status === 'succeeded', 'FIXTURE_RESAVE_FAILED');
          status = await call(client, 'ext_status');
          win = status.windows?.find((item) => item.instance_id === fixture.instance_id && samePath(item.project_path, fixture.path));
          attempts = 2;
        }
        required(win?.unsaved_changes === false, 'FIXTURE_STILL_UNSAVED');
        fixture.saved = true; return { project_path: fixture.path, attempts };
      });
      if (fixture.saved) await stage('fixture_close', async () => { const closed = await call(client, 'project_close', { instance_id: fixture.instance_id, discard_changes: false }); required(closed.closed === true && closed.discarded_changes === false && samePath(closed.project_path, fixture.path), 'FIXTURE_CLOSE_NOT_CONFIRMED'); fixture.instance_id = null; return { closed: true }; });
      else mark('fixture_close', 'blocked', 'FIXTURE_STILL_UNSAVED');
    } else for (const name of ['fixture_save', 'fixture_close']) mark(name, 'excluded', 'no_fixture_window');
    if (client && work?.instance_id) await stage('works_close', async () => {
      const status = await call(client, 'ext_status');
      const win = status.windows?.find((item) => item.instance_id === work.instance_id && samePath(item.project_path, work.project_path));
      required(win && work.template_id === workCandidate?.template_id, 'WORK_WINDOW_NOT_OWNED');
      const closed = await call(client, 'project_close', { instance_id: work.instance_id, discard_changes: true });
      required(closed.closed === true && samePath(closed.project_path, work.project_path), 'WORK_CLOSE_NOT_CONFIRMED');
      work.instance_id = null; return { closed: true, discarded_changes: closed.discarded_changes };
    });
    else mark('works_close', 'excluded', 'no_downloaded_work_window');
    if (client && work) await stage('works_open_cleanup', async () => { const value = await call(client, 'works_cleanup', { paths: [work.project_path] }); required(!fs.existsSync(work.project_path) && Array.isArray(value.deleted), 'WORK_CLEANUP_NOT_CONFIRMED'); return { deleted: value.deleted.length }; });
    else mark('works_open_cleanup', 'excluded', 'no_downloaded_work');
    if (row('works_download_cleanup').status === 'not_run') {
      if (client && (downloaded || (attemptedDownload && fs.existsSync(attemptedDownload)))) await stage('works_download_cleanup', async () => { const pathToClean = downloaded || attemptedDownload; const value = await call(client, 'works_cleanup', { paths: [pathToClean] }); required(!fs.existsSync(pathToClean) && Array.isArray(value.deleted), 'DOWNLOAD_CLEANUP_NOT_CONFIRMED'); return { deleted: value.deleted.length }; });
      else mark('works_download_cleanup', 'excluded', 'no_downloaded_work');
    }
    if (client && original) await stage('verify_original', async () => { const status = await call(client, 'ext_status'); const selected = status.windows?.filter((win) => win.instance_id === original.instance_id); required(selected?.length === 1 && selected[0].pid === original.pid && samePath(selected[0].project_path, original.project_path) && selected[0].unsaved_changes === original.unsaved_changes, 'ORIGINAL_PROJECT_CHANGED'); return { instance_id: original.instance_id, unsaved_changes: original.unsaved_changes }; });
    else mark('verify_original', 'blocked', 'client_or_preflight_missing');
    if (client) await client.close().catch((error) => { report.client_close_error = error.message; });
    for (const name of stageNames) if (row(name).status === 'not_run') mark(name, 'blocked', 'dependency_failed');
    report.finished = new Date().toISOString();
    const selected = new Set(['preflight', 'library_nav', 'library_search', 'library_package_list', 'works_list', 'works_search', 'verify_original',
      ...(config.run_ops === false ? [] : ['account_status', 'pipeline_works']),
      ...(config.run_ai_history === false ? [] : ['ai_makeup_history', 'ai_vfx_history']),
      ...(config.run_library_apply ? ['fixture_new', 'library_apply', 'fixture_save', 'fixture_close'] : []),
      ...(config.run_works_flow ? ['works_download', 'works_download_cleanup', 'works_open', 'works_scene', 'works_close', 'works_open_cleanup'] : []),
    ]);
    report.passed = !report.error && !report.client_close_error && [...selected].every((name) => row(name).status === 'passed');
    save();
  }
  return report;

  async function runWorksFlow() {
    if (!workCandidate) { for (const name of ['works_download', 'works_open', 'works_scene']) mark(name, 'blocked', `NO_WORK_CANDIDATE_UNDER_${maxWorkBytes}_BYTES`); return; }
    const dest = path.join(path.dirname(config.report_path), 'xs-public-work-reference');
    downloaded = await stage('works_download', async () => {
      required(!fs.existsSync(dest), 'DOWNLOAD_DEST_EXISTS');
      attemptedDownload = dest;
      const value = await call(client, 'works_download', { instance_id: original.instance_id, template_id: workCandidate.template_id, dest }, 300000);
      required(value.template_id === workCandidate.template_id && samePath(value.project_path, dest) && fs.statSync(path.join(dest, 'effect.dyehpj')).isFile(), 'WORK_DOWNLOAD_NOT_CONFIRMED');
      return dest;
    });
    if (downloaded) {
      await stage('works_download_cleanup', async () => { const value = await call(client, 'works_cleanup', { paths: [downloaded] }); required(!fs.existsSync(downloaded) && Array.isArray(value.deleted), 'DOWNLOAD_CLEANUP_NOT_CONFIRMED'); const old = downloaded; downloaded = null; return { path: old, deleted: value.deleted.length }; });
      if (row('works_download_cleanup').status !== 'passed') { mark('works_open', 'blocked', 'WORK_DOWNLOAD_CLEANUP_FAILED'); mark('works_scene', 'blocked', 'WORK_DOWNLOAD_CLEANUP_FAILED'); return; }
      const opened = await stage('works_open', async () => {
        const value = await call(client, 'works_open', { instance_id: original.instance_id, template_id: workCandidate.template_id }, 300000);
        required(value.template_id === workCandidate.template_id && value.already_open !== true && typeof value.instance_id === 'string' && value.instance_id !== original.instance_id && typeof value.project_path === 'string', 'WORK_OPEN_IDENTITY_MISMATCH');
        return { instance_id: value.instance_id, project_path: value.project_path, template_id: value.template_id };
      });
      work = opened ? { ...opened } : null;
      if (work) await stage('works_scene', async () => { const value = await call(client, 'scene_tree', { instance_id: work.instance_id }); required(typeof value === 'string' && value.length > 10, 'WORK_SCENE_EMPTY'); return { chars: value.length }; });
      else mark('works_scene', 'blocked', 'WORK_OPEN_FAILED');
    } else { mark('works_open', 'blocked', 'WORK_DOWNLOAD_FAILED'); mark('works_scene', 'blocked', 'WORK_DOWNLOAD_FAILED'); }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const report = await runLegacyScenario(config);
  console.log(JSON.stringify({ passed: report.passed, report_path: config.report_path, failed: report.stages.filter((stage) => stage.status === 'failed' || stage.status === 'blocked').map((stage) => stage.name) }));
  if (!report.passed) process.exitCode = 1;
}
