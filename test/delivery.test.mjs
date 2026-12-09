import test from 'node:test';
import { tmpdir } from './tmp.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.mjs';
import { prepareIcon, ICON_SIZE } from '../src/icons.mjs';
import { sniffImage } from '../src/images.mjs';
import { QrCodes } from '../src/qrcodes.mjs';
import { createCanvas } from '@napi-rs/canvas';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);
const { Library, M } = require('../editor-plugin/library.cjs');
const { PAGE_TIMING } = require('../editor-plugin/features/delivery.cjs');

PAGE_TIMING.closeMs = 300;

// How many tool calls that keep windows off screen (quiet.cjs) are running in this process.
const quietDepth = () => globalThis[Symbol.for('xiangsu-mcp-plus.quiet')]?.toolDepth ?? 0;

class Bus {
  constructor() {
    this.handlers = new Map();
    this.emitted = [];
  }
  on(e, f) {
    this.handlers.set(e, [...(this.handlers.get(e) || []), f]);
  }
  off(e, f) {
    this.handlers.set(e, (this.handlers.get(e) || []).filter((x) => x !== f));
  }
  emit(e, ...args) {
    this.emitted.push(e);
    for (const f of this.handlers.get(e) || []) f(...args);
  }
}

// A fake editor with one open project and the delivery and music modules.
function setup({ size = 1000, maxSize = 5000, sameAsTemplate = false, effectIdOk = true, loggedIn = true, remote = 0, perfStatus, perfWindow = true, mobileResponse, iconUploadOk = true, platform = 'darwin' } = {}) {
  const projectDir = tmpdir('xs-proj-');
  const instance = tmpdir('xs-inst-');
  const calls = { exportDirs: [], imported: [], exist: [], savedJson: 0, iconWindow: [], iconDepth: [], showPerf: 0, perfDepth: [], cookie: 0, uploaded: [], applied: [], sdkMapping: 0, exportOpts: [], iconDeleted: [], iconSteps: [] };
  const business = new Bus();
  const legacy = new Bus();
  const project = {
    path: projectDir,
    sceneManager: { mainScene: { id: 'main' } },
    isSaved: () => true,
    isProjectChanged: () => false,
    effectExporter: {
      exportEffectPackage: async (scene, dir, opts) => {
        assert.equal(scene.id, 'main');
        assert.equal(opts.zip, true);
        calls.exportDirs.push(dir);
        calls.exportOpts.push(opts);
        const packagePath = path.join(dir, 'effect.zip');
        fs.writeFileSync(packagePath, Buffer.alloc(size));
        return { packagePath };
      },
    },
  };
  const iconMap = { 0: 'Icon/femaleIcon.png', 1: 'Icon/maleIcon.png', 2: 'Icon/commonIcon.png' };
  class IconPreviewManager {
    static getInstance() {
      return icons;
    }
    importAndCreateIcon(t, p) {
      calls.imported.push([t, p]);
      this.created.add(t);
    }
    setIconExistState(t, v) {
      calls.exist.push([t, v]);
    }
    updateIcon(t, v) {
      this.state[t] = { ...this.state[t], ...v };
      calls.iconSteps.push(['update', t, v]);
    }
    saveIconJson() {
      calls.savedJson += 1;
      calls.iconSteps.push(['save', JSON.parse(JSON.stringify(this.state))]);
    }
    isIconCreated(t) {
      return this.created.has(t);
    }
    deleteIcon(t) {
      calls.iconDeleted.push(['dirty', t]);
    }
    uploadDeleteIcon(t) {
      calls.iconDeleted.push(['delete', t]);
      fs.rmSync(path.join(projectDir, iconMap[t]), { force: true });
      this.created.delete(t);
    }
  }
  const icons = new IconPreviewManager();
  icons.created = new Set();
  // A project whose icons were uploaded before: their uri names the old images.
  icons.state = { 0: { iconUri: 'old-female' }, 1: { iconUri: 'old-male' } };
  const iconUpload = {
    async uploadIcon() {
      calls.iconSteps.push(['upload', [...icons.created].sort()]);
      if (!iconUploadOk) return false;
      for (const t of icons.created) icons.state[t] = { ...icons.state[t], iconUri: `uri-${t}` };
      return true;
    },
  };
  const submissionApi = {
    maxEffectPackageSize: maxSize,
    checkEffectIdConsistency: () => effectIdOk,
    checkResourceConsistency: () => sameAsTemplate,
    uploadEffect: () => {
      throw Error('must never publish');
    },
  };
  // The editor's top-level windows; 特效检测 adds a new one on every call, as the real API does.
  globalThis.App = { _windows: [{ constructor: { name: 'MainWindow' }, isClosed: false }] };
  class DYEHPerfTestWebWindow {
    constructor() {
      this.isClosed = false;
    }
    closeWindow() {
      setTimeout(() => (this.isClosed = true), 5);
    }
  }
  const perfApi = {
    showWindow: () => {
      calls.showPerf += 1;
      calls.perfDepth.push(quietDepth());
      if (perfWindow) globalThis.App._windows.push(new DYEHPerfTestWebWindow());
      if (perfStatus !== undefined) setTimeout(() => business.emit('getPerfTestStatus', perfStatus), 5);
    },
  };
  const marked = { done: false };
  const modules = {
    [M.ef]: {
      ProjectManager: { getInstance: () => ({ getActiveProject: () => project, hasActiveProject: () => true }) },
      Resource: { EditorFoundation: { env: { getInstancePath: () => instance } } },
      EffectExport: { ExportType: { MOBILE_PREVIEW: 'MOBILE_PREVIEW' } },
      EventManager_deprecated: { TypeGuard: () => legacy },
    },
    [M.orionui]: {
      ExtensionManager: { host: { getAPI: (key) => (key === 'submitKey' ? submissionApi : key === 'perfKey' ? perfApi : null) } },
      CookieManager: class {
        async getCookie(url) {
          return `cookie-for-${url}`;
        }
      },
    },
    [M.iconPreview]: { iconTypeToProjectIconPathMap: iconMap, IconPreviewManager },
    [M.iconUpload]: { default: iconUpload },
    [M.iconWindow]: { showIconCreationWindow: (from) => (calls.iconDepth.push(quietDepth()), calls.iconWindow.push(from)) },
    [M.submission]: { EffectSubmissionAPIKey: 'submitKey' },
    [M.perfTest]: { PerfTestAPIKey: 'perfKey' },
    [M.events]: { BusinessEventManager: { TypeGuard: () => business } },
    [M.login]: { loginContribution: { getLoginStatus: async () => ({ isLoggedIn: loggedIn }) } },
    [M.remoteAssets]: {
      RemoteAssetManager: { getInstance: () => ({ getUsedRemoteAssets: () => Array(remote), getRemoveRemoteAssetsSize: () => 42 }) },
    },
    [M.mobilePreview]: {
      getCookie: async () => (calls.cookie += 1),
      requestMobilePreviewURL: async (file) => {
        assert.equal(calls.cookie, 1, 'cookie is fetched before the upload');
        calls.uploaded.push([file, fs.existsSync(file)]);
        return mobileResponse ?? { statusCode: 200, body: JSON.stringify({ code: 0, message: 'success', data: { id: 'ENC', type: 'studio', ttl: 604800 } }) };
      },
    },
    [M.bizUtils]: {
      PlatformUtils: { genSignData: () => 'sig' },
      UserAgentUtils: { userAgentGenerator: () => () => 'ua' },
      ExportEffectPackageUtils: { registerSDKVersionMapping: () => (calls.sdkMapping += 1) },
    },
    [M.musicCategory]: {
      MusicCategoryModel: class {
        constructor() {
          this.selected = null;
        }
        async updateCategoryList() {
          return [{ codeCategory: 'ugc_recommend', name: '推荐' }];
        }
        setSelectedCategory(c) {
          this.selected = c;
        }
      },
    },
    [M.musicList]: {
      // Two pages: the model keeps the cursor and whether more follow, as the editor's does.
      MusicListModel: class {
        constructor(cat) {
          this.cat = cat;
          this.pageSize = 35;
          let info = { cursor: 0, count: 35, hasMore: true };
          this.cursorInfo = { getValue: () => info, next: (v) => (info = v) };
        }
        turn() {
          const { cursor } = this.cursorInfo.getValue();
          this.cursorInfo.next({ cursor: cursor + 35, count: 35, hasMore: cursor === 0 });
          return cursor;
        }
        async getNextMusicListForDouyin() {
          const at = this.turn();
          return [{ id: 7 + at, title: `${this.cat.selected.codeCategory}曲`, author: 'A', duration: 30, cover: ['https://c'], fileUrl: ['https://f'], hasCopyright: true }];
        }
        async getNextSearchMusicListForDouyin(q) {
          const at = this.turn();
          return [{ id: 8 + at, title: `${q}歌`, duration: 12 }, null];
        }
      },
    },
    [M.musicSquare]: {
      MusicSquareManager: { instance: { setDouyinMusicInfo: async (item, code) => (calls.applied.push([item, code]), item.id !== 99) } },
    },
  };
  const mod = (name) => {
    if (!(name in modules)) throw Error(`MODULE_NOT_FOUND: ${name}`);
    return modules[name];
  };
  const lib = new Library(mod);
  lib.platform = platform;
  return { lib, calls, projectDir, instance, business, modules, marked };
}

const leftovers = (instance) => fs.readdirSync(instance);

test('icon_set writes the female and male slots by default, uploads them and reloads the editor icon state', async () => {
  const { lib, calls, projectDir } = setup();
  const png = path.join(tmpdir('xs-png-'), 'i.png');
  fs.writeFileSync(png, 'PNGDATA');
  const out = await lib.iconSet({ png_path: png });
  assert.deepEqual(out.icon_paths, [path.join(projectDir, 'Icon/femaleIcon.png'), path.join(projectDir, 'Icon/maleIcon.png')]);
  for (const f of out.icon_paths) assert.equal(fs.readFileSync(f, 'utf8'), 'PNGDATA');
  assert.deepEqual(calls.imported, [[0, projectDir], [1, projectDir]]);
  assert.deepEqual(calls.exist, [[0, true], [1, true]]);
  assert.equal(calls.savedJson, 1);
  assert.equal(out.uploaded, true);
  assert.deepEqual(out.project_icons, ['female', 'male']);
  assert.deepEqual(out.removed, []);
  assert.deepEqual(
    calls.iconSteps.map((s) => s[0]),
    ['update', 'update', 'upload', 'save'],
    'old uris are dropped before the upload, and the icon info is saved after it',
  );
  assert.deepEqual(calls.iconSteps[2][1], [0, 1]);
  assert.deepEqual(calls.iconSteps[3][1], { 0: { iconUri: 'uri-0' }, 1: { iconUri: 'uri-1' } });
  const common = await lib.iconSet({ png_path: png, types: ['common'] });
  assert.ok(fs.existsSync(path.join(projectDir, 'Icon/commonIcon.png')));
  assert.deepEqual(common.removed, ['female', 'male']);
  assert.deepEqual(common.project_icons, ['common']);
  assert.deepEqual(calls.iconDeleted, [['dirty', 0], ['delete', 0], ['dirty', 1], ['delete', 1]]);
  const back = await lib.iconSet({ png_path: png });
  assert.deepEqual(back.removed, ['common']);
  assert.deepEqual(back.project_icons, ['female', 'male']);
  await assert.rejects(lib.iconSet({ png_path: png, types: ['kid'] }), /INVALID_ICON_TYPE: kid/);
  await assert.rejects(lib.iconSet({ png_path: png, types: [] }), /INVALID_ICON_TYPE/);
  await assert.rejects(lib.iconSet({ png_path: '/nope.png' }), /ICON_FILE_NOT_FOUND/);
});

test('icon_set fails when the upload does not go through and keeps no uri of the old icon', async () => {
  const { lib, calls } = setup({ iconUploadOk: false });
  const png = path.join(tmpdir('xs-png-'), 'i.png');
  fs.writeFileSync(png, 'PNGDATA');
  await assert.rejects(lib.iconSet({ png_path: png }), /ICON_UPLOAD_FAILED/);
  const saved = calls.iconSteps.find((s) => s[0] === 'save');
  assert.ok(saved, 'the icon info is still saved');
  assert.deepEqual(JSON.parse(JSON.stringify(saved[1])), { 0: {}, 1: {} });
});

test('icon_open opens the icon creation window minimized on macOS and in the foreground on Windows', async () => {
  const { lib, calls } = setup();
  assert.deepEqual(await lib.iconOpen(), { opened: true, minimized: true });
  assert.deepEqual(calls.iconWindow, ['tool_bar']);
  assert.deepEqual(calls.iconDepth, [1], 'opened with windows kept off screen on macOS');
  assert.equal(quietDepth(), 0);
  const win = setup({ platform: 'win32' });
  assert.deepEqual(await win.lib.iconOpen(), { opened: true, minimized: false });
  assert.deepEqual(win.calls.iconWindow, ['tool_bar']);
  assert.deepEqual(win.calls.iconDepth, [0], 'opened in the foreground on Windows');
  assert.equal(quietDepth(), 0);
});

test('submitChecks passes a clean project and removes its scratch export', async () => {
  const { lib, calls, instance, projectDir } = setup();
  fs.mkdirSync(path.join(projectDir, 'Icon'));
  fs.writeFileSync(path.join(projectDir, 'Icon/commonIcon.png'), 'x');
  const out = await lib.submitChecks();
  assert.equal(out.ok, true, JSON.stringify(out.issues));
  assert.deepEqual(out.issues, []);
  assert.equal(out.package_bytes, 1000);
  assert.equal(out.package_limit_bytes, 5000);
  assert.deepEqual(out.icons, ['common']);
  assert.ok(calls.exportDirs[0].startsWith(instance));
  assert.deepEqual(leftovers(instance), []);
});

test('submitChecks reports the whole source inventory separately from the runtime package', async () => {
  const { lib, projectDir } = setup();
  fs.mkdirSync(path.join(projectDir, '素材'));
  fs.writeFileSync(path.join(projectDir, '素材/录屏.mp4'), Buffer.alloc(6000));
  const out = await lib.submitChecks();
  assert.deepEqual([out.package_bytes, out.project_directory_bytes, out.project_file_count, out.largest_project_files, out.project_package_limit_bytes], [1000, 6000, 1, [{ path: '素材/录屏.mp4', bytes: 6000 }], 209715200]);
});

test('submitChecks reads the unsaved state before its export, which can mark the project changed by itself', async () => {
  const { lib, modules, projectDir } = setup();
  fs.mkdirSync(path.join(projectDir, 'Icon'));
  fs.writeFileSync(path.join(projectDir, 'Icon/commonIcon.png'), 'x');
  const project = modules[M.ef].ProjectManager.getInstance().getActiveProject();
  let changed = false;
  project.isProjectChanged = () => changed;
  const exportPackage = project.effectExporter.exportEffectPackage;
  project.effectExporter.exportEffectPackage = async (...args) => {
    changed = true;
    return exportPackage(...args);
  };
  assert.equal((await lib.submitChecks()).unsaved_changes, false);
});

test('submit_close closes the open submit windows and opens none', async () => {
  const { lib } = setup();
  class DYEHEffectSubmissionWindow {
    constructor() {
      this.isClosed = false;
    }
    closeWindow() {
      setTimeout(() => (this.isClosed = true), 5);
    }
  }
  globalThis.App._windows.push(new DYEHEffectSubmissionWindow(), new DYEHEffectSubmissionWindow());
  assert.deepEqual(await lib.submitClose(), { closed: 2 });
  assert.equal(globalThis.App._windows.filter((w) => w.constructor.name === 'DYEHEffectSubmissionWindow' && !w.isClosed).length, 0);
  assert.deepEqual(await lib.submitClose(), { closed: 0 });
  assert.equal(globalThis.App._windows.filter((w) => w.constructor.name === 'MainWindow' && !w.isClosed).length, 1);
});

test('submitChecks reports every reason the submit flow would refuse', async () => {
  const { lib, instance } = setup({ size: 6000, maxSize: 5000, sameAsTemplate: true, effectIdOk: false, loggedIn: false });
  const out = await lib.submitChecks();
  assert.equal(out.ok, false);
  assert.deepEqual(
    out.issues.map((i) => i.split(':')[0]),
    ['PACKAGE_TOO_LARGE', 'TEMPLATE_TAMPERED', 'SAME_AS_TEMPLATE', 'NOT_LOGGED_IN', 'NO_ICON'],
  );
  assert.deepEqual(leftovers(instance), []);
});

test('submitChecks measures packages with remote assets the way the submit flow does', async () => {
  const { lib } = setup({ size: 9000, maxSize: 5000, remote: 2 });
  const out = await lib.submitChecks();
  assert.equal(out.package_bytes, 42);
  assert.ok(!out.issues.some((i) => i.startsWith('PACKAGE_TOO_LARGE')));
});

test('submitChecks removes the scratch folder when the export fails', async () => {
  const { lib, modules, instance } = setup();
  modules[M.ef].ProjectManager.getInstance().getActiveProject().effectExporter.exportEffectPackage = async () => ({ error: 'x' });
  await assert.rejects(lib.submitChecks(), /EXPORT_FAILED/);
  assert.deepEqual(leftovers(instance), []);
});

test('effect_check opens the 特效检测 window, listening first, and maps the status code; a page it cannot read stays open', async () => {
  const done = setup({ perfStatus: 3 });
  const out = await done.lib.effectCheck({ timeout_ms: 1000 });
  assert.deepEqual([out.finished, out.status_code, out.result, out.closed_previous, out.window_closed], [true, 3, 'needs_optimization', 0, false]);
  assert.match(out.details_error, /left open to read there/);
  assert.equal(done.calls.showPerf, 1);
  assert.deepEqual(done.calls.perfDepth, [1], 'opened with windows kept off screen');
  assert.equal(quietDepth(), 0);
  assert.deepEqual(done.calls.exportDirs, [], 'no local export');
  assert.equal(globalThis.App._windows.filter((w) => w.constructor.name === 'DYEHPerfTestWebWindow' && !w.isClosed).length, 1);
});

test('effect_check runs in the foreground on Windows without entering quiet mode', async () => {
  const done = setup({ perfStatus: 3, platform: 'win32' });
  const out = await done.lib.effectCheck({ timeout_ms: 1000 });
  assert.equal(out.finished, true);
  assert.deepEqual(done.calls.perfDepth, [0]);
  assert.equal(quietDepth(), 0);
});

test('effect_check leaves a window still checking at its timeout, and the next call closes it first', async () => {
  const slow = setup();
  const out = await slow.lib.effectCheck({ timeout_ms: 20 });
  assert.equal(out.finished, false);
  assert.equal(out.result, 'timeout');
  const left = globalThis.App._windows.filter((w) => w.constructor.name === 'DYEHPerfTestWebWindow' && !w.isClosed);
  assert.equal(left.length, 1);
  const again = await slow.lib.effectCheck({ timeout_ms: 20 });
  assert.equal(again.closed_previous, 1);
  assert.equal(left[0].isClosed, true);
  assert.equal(globalThis.App._windows.filter((w) => w.constructor.name === 'DYEHPerfTestWebWindow' && !w.isClosed).length, 1, 'never more than one');
});

test('effect_check fails when no 特效检测 window shows up, or an old one will not close', async () => {
  await assert.rejects(setup({ perfWindow: false, perfStatus: 1 }).lib.effectCheck({ timeout_ms: 1000 }), /PERF_WINDOW_NOT_FOUND/);
  const stuck = setup({ perfStatus: 1 });
  globalThis.App._windows.push({ constructor: { name: 'DYEHPerfTestWebWindow' }, isClosed: false, closeWindow() {} });
  await assert.rejects(stuck.lib.effectCheck({ timeout_ms: 1000 }), /WINDOW_NOT_CLOSED: 1 DYEHPerfTestWebWindow/);
  assert.equal(stuck.calls.showPerf, 0, 'no new window while the old one is open');
  const { lib } = setup();
  globalThis.App = {};
  await assert.rejects(lib.effectCheck({ timeout_ms: 10 }), /INCOMPATIBLE_EDITOR: App._windows/);
});

test('submit_prepare checks its arguments and does not open the submit window when the local checks fail', async () => {
  const bad = setup({ loggedIn: false });
  const refused = await bad.lib.submitPrepare({ name: '名字' });
  assert.equal(refused.opened, false);
  assert.ok(refused.check.issues.some((i) => i.startsWith('NOT_LOGGED_IN')));
  assert.ok(!bad.business.emitted.includes('SubmitEffect'));
  await assert.rejects(bad.lib.submitPrepare({}), /INVALID_NAME/);
  await assert.rejects(bad.lib.submitPrepare({ name: 'a', camera: 'side' }), /INVALID_CAMERA: side/);
  await assert.rejects(bad.lib.submitPrepare({ name: 'a', task_track: '赛道' }), /INVALID_TASK/);
});

test('submit_prepare rejects invalid nomination types before checking or opening the project', async () => {
  const { lib } = setup();
  lib.submitChecks = async () => { throw Error('checks must not run for invalid arguments'); };
  for (const pick_types of [[], '玩法创新', [''], [' '], [1]]) {
    await assert.rejects(lib.submitPrepare({ name: '类型参数', pick_types }), /INVALID_PICK_TYPES/);
  }
  await assert.rejects(lib.submitPrepare({ name: '类型参数', pick_nomination: false, pick_types: ['玩法创新'] }), /INVALID_PICK_TYPES:.*pick_nomination=false/);
});

test('submit_prepare rejects invalid nomination highlights before checking or opening the project', async () => {
  const { lib } = setup();
  lib.submitChecks = async () => { throw Error('checks must not run for invalid arguments'); };
  await assert.rejects(lib.submitPrepare({ name: '亮点参数', pick_highlight: 1 }), /INVALID_PICK_HIGHLIGHT: pass/);
  await assert.rejects(lib.submitPrepare({ name: '亮点参数', pick_nomination: false, pick_highlight: '亮点' }), /INVALID_PICK_HIGHLIGHT:.*pick_nomination=false/);
});

test('mobile_preview exports like the toolbar popup and returns the QR text it would show', async () => {
  const { lib, calls, instance, projectDir } = setup();
  const out = await lib.mobilePreview();
  assert.deepEqual(out, { project_path: projectDir, qr_text: JSON.stringify({ id: 'ENC', type: 'studio', ttl: 604800 }), expires_in_sec: 604800, package_bytes: 1000 });
  assert.equal(calls.sdkMapping, 1);
  assert.deepEqual(calls.exportOpts[0], { exportName: 'effect', zip: true });
  assert.equal(calls.uploaded.length, 1);
  assert.equal(calls.uploaded[0][1], true, 'package exists while uploading');
  assert.deepEqual(leftovers(instance), []);
  const moderated = setup({ mobileResponse: { statusCode: 200, body: '{"code":2706,"message":"审核未通过"}' } });
  await assert.rejects(moderated.lib.mobilePreview(), /MOBILE_PREVIEW_MODERATION_FAILED: 审核未通过/);
  assert.deepEqual(leftovers(moderated.instance), []);
  const http = setup({ mobileResponse: { statusCode: 500, body: '' } });
  await assert.rejects(http.lib.mobilePreview(), /MOBILE_PREVIEW_HTTP_500/);
});

test('submitChecks exports with the submit flow options', async () => {
  const { lib, calls } = setup();
  await lib.submitChecks();
  assert.deepEqual(calls.exportOpts[0], { exportName: 'effect', zip: true, extra: { treeShakeIEJs: true, exportRemoteAssetJson: true } });
});

test('music lists a category, searches, and applies a track with a clip range', async () => {
  const { lib, calls } = setup();
  assert.deepEqual(await lib.musicCategories(), { categories: [{ code: 'ugc_recommend', name: '推荐' }] });
  const cat = await lib.musicList({ category_code: 'ugc_recommend' });
  assert.deepEqual(cat.items[0], { music_id: '7', title: 'ugc_recommend曲', author: 'A', duration_sec: 30, cover_url: 'https://c', preview_url: 'https://f', has_copyright: true });
  assert.deepEqual([cat.next_cursor, cat.has_more], [35, true]);
  const second = await lib.musicList({ category_code: 'ugc_recommend', cursor: 35 });
  assert.deepEqual([second.items[0].music_id, second.next_cursor, second.has_more], ['42', 70, false]);
  const found = await lib.musicSearch({ query: ' 晴天 ' });
  assert.equal(found.query, '晴天');
  assert.deepEqual(found.items.map((m) => m.music_id), ['8']);
  assert.deepEqual((await lib.musicSearch({ query: '晴天', cursor: 35 })).items.map((m) => m.music_id), ['43']);
  await assert.rejects(lib.musicList({}), /INVALID_CATEGORY/);
  await assert.rejects(lib.musicList({ query: '晴天' }), /INVALID_CATEGORY/);
  await assert.rejects(lib.musicSearch({ query: '  ' }), /INVALID_QUERY/);
  await assert.rejects(lib.musicSearch({}), /INVALID_QUERY/);
  const out = await lib.musicApply({ item: cat.raw[0], category_code: 'ugc_recommend' });
  assert.deepEqual(out, { music_id: '7', title: 'ugc_recommend曲', start_sec: 0, end_sec: 30 });
  assert.deepEqual([calls.applied[0][0].startTime, calls.applied[0][0].endTime, calls.applied[0][1]], [0, 30, 'ugc_recommend']);
  await lib.musicApply({ item: cat.raw[0], start_sec: 5, end_sec: 15 });
  assert.deepEqual([calls.applied[1][0].startTime, calls.applied[1][0].endTime], [5, 15]);
  await assert.rejects(lib.musicApply({ item: cat.raw[0], start_sec: 20, end_sec: 10 }), /INVALID_RANGE/);
  await assert.rejects(lib.musicApply({ item: { id: 99, duration: 3 } }), /MUSIC_APPLY_FAILED/);
});

test('prepareIcon centre-crops and scales real pixels on every platform', async (t) => {
  const src = path.join(tmpdir('xs-src-'), 'a.png');
  const input = createCanvas(400, 200), ctx = input.getContext('2d');
  ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 400, 200);
  ctx.fillStyle = '#00ff00'; ctx.fillRect(100, 0, 200, 200);
  fs.writeFileSync(src, input.toBuffer('image/png'));
  const { png, dir } = await prepareIcon(src);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bytes = fs.readFileSync(png), result = PNG.sync.read(bytes);
  assert.deepEqual([ICON_SIZE, result.width, result.height, sniffImage(bytes), [...result.data.subarray(0,4)], [...result.data.subarray(-4)]], [360, 360, 360, 'image/png', [0,255,0,255], [0,255,0,255]]);
  await assert.rejects(prepareIcon('relative.png'), /IMAGE_NOT_FOUND/);
  fs.writeFileSync(src, 'not an image');
  await assert.rejects(prepareIcon(src), /NOT_AN_IMAGE/);
});

async function connect(deps) {
  const official = {
    url: 'x',
    listTools: async () => [],
    status: () => ({}),
    callJson: async (name) => (name === 'list_instances' ? { instances: [] } : {}),
  };
  const server = createServer({ frontApp: async () => null, activateApp: async () => { throw Error('activateApp called in a test'); }, official, listInstances: () => [{ pid: 1 }], sleep: async () => {}, openTimeoutMs: 50, closeTimeoutMs: 50, instanceTimeoutMs: 0, ...deps });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const json = (res) => JSON.parse(res.content[0].text);

test('icon_set prepares the image, hands the PNG to the plugin and always removes it', async () => {
  const seen = [];
  let dir;
  const client = await connect({
    listInstances: () => [{ pid: 7 }],
    prepareIcon: async () => {
      dir = tmpdir('xs-prep-');
      fs.writeFileSync(path.join(dir, 'icon.png'), 'p');
      return { png: path.join(dir, 'icon.png'), dir };
    },
    callPlugin: async (method, params, opts) => {
      seen.push({ method, params, opts });
      if (params.types[0] === 'male') throw Error('boom');
      return { ok: true };
    },
  });
  await client.callTool({ name: 'icon_set', arguments: { project_path: '/p', image_path: '/img.jpg' } });
  assert.deepEqual(seen[0], { method: 'icon_set', params: { png_path: path.join(dir, 'icon.png'), types: ['female', 'male'] }, opts: { projectPath: '/p' } });
  assert.equal(fs.existsSync(dir), false);
  const failed = await client.callTool({ name: 'icon_set', arguments: { project_path: '/p', image_path: '/img.jpg', type: 'male' } });
  assert.equal(failed.isError, true);
  assert.equal(fs.existsSync(dir), false);
});

test('submit_prepare needs a name, sets icon_image first and passes the rest to the plugin', async () => {
  const seen = [];
  const client = await connect({
    listInstances: () => [{ pid: 7 }],
    prepareIcon: async () => {
      const dir = tmpdir('xs-prep-');
      fs.writeFileSync(path.join(dir, 'icon.png'), 'p');
      return { png: path.join(dir, 'icon.png'), dir };
    },
    callPlugin: async (method, params, opts) => (seen.push([method, params, opts]), { method }),
  });
  const missing = await client.callTool({ name: 'submit_prepare', arguments: { project_path: '/p' } });
  assert.equal(missing.isError, true);
  assert.deepEqual(seen, []);
  const fill = { name: '名字', trigger_hint: '张嘴', camera: 'back', inspiration: '灵感', task: '任务', task_track: '赛道', pick_nomination: true, pick_types: ['玩法创新'], pick_highlight: '点屏挑战手速' };
  const filled = await client.callTool({ name: 'submit_prepare', arguments: { project_path: '/p', ...fill } });
  assert.equal(filled.isError, undefined, filled.content[0].text);
  assert.deepEqual(json(filled), { method: 'submit_prepare' });
  assert.deepEqual(seen, [['submit_prepare', fill, { projectPath: '/p', timeoutMs: 360000 }]]);
  seen.length = 0;
  await client.callTool({ name: 'submit_prepare', arguments: { project_path: '/p', name: '名字', icon_image: '/img.jpg' } });
  assert.deepEqual(
    seen.map(([m, p]) => [m, m === 'icon_set' ? p.types : p]),
    [
      ['icon_set', ['female', 'male']],
      ['submit_prepare', { name: '名字' }],
    ],
  );
});

test('submit_confirm needs the name, waits longer than the plugin and finds the submitted effect in my_effects', async () => {
  const seen = [];
  let effects = { items: [{ effect_id: '6990', name: '旧特效' }, { effect_id: '7001', name: '名字', status: 100, status_text: '审核中' }] };
  const client = await connect({
    callPlugin: async (method, params, opts) => {
      seen.push([method, params, opts]);
      if (method === 'my_effects') {
        if (effects instanceof Error) throw effects;
        return effects;
      }
      return { submitted: true, effect_id: '7001', name: '名字' };
    },
  });
  const missing = await client.callTool({ name: 'submit_confirm', arguments: { project_path: '/p' } });
  assert.equal(missing.isError, true);
  assert.deepEqual(seen, []);
  const out = json(await client.callTool({ name: 'submit_confirm', arguments: { project_path: '/p', name: '名字' } }));
  assert.deepEqual(out, { submitted: true, effect_id: '7001', name: '名字', listed: { effect_id: '7001', name: '名字', status: 100, status_text: '审核中' } });
  assert.deepEqual(seen, [
    ['submit_confirm', { name: '名字' }, { projectPath: '/p', timeoutMs: 540000 }],
    ['my_effects', { count: 10 }, { projectPath: '/p' }],
  ]);
  effects = { items: [{ effect_id: '6990', name: '名字' }] };
  const absent = json(await client.callTool({ name: 'submit_confirm', arguments: { project_path: '/p', name: '名字' } }));
  assert.equal(absent.listed, null, 'an older effect of the same name is not taken for it');
  assert.match(absent.listed_note, /not among the newest 10 effects of my_effects by effect_id 7001/);
  effects = Error('GET_MY_EFFECTS_FAILED');
  const broken = json(await client.callTool({ name: 'submit_confirm', arguments: { project_path: '/p', name: '名字' } }));
  assert.equal(broken.submitted, true, 'a failed lookup does not undo the submission');
  assert.equal(broken.listed_error, 'GET_MY_EFFECTS_FAILED');
});

test('submit_confirm does not substitute an old same-name work when a success page has no id', async () => {
  const seen = [];
  const client = await connect({
    callPlugin: async (method) => {
      seen.push(method);
      return method === 'my_effects' ? { items: [{ effect_id: '6990', name: '名字' }] } : { submitted: true, effect_id: null, name: '名字' };
    },
  });
  const out = json(await client.callTool({ name: 'submit_confirm', arguments: { project_path: '/p', name: '名字' } }));
  assert.deepEqual([out.submitted, out.effect_id, out.listed, seen], [true, null, null, ['submit_confirm']]);
});

test('effect_check makes the single cloud check call, with an RPC timeout longer than the wait', async () => {
  const seen = [];
  const client = await connect({ callPlugin: async (method, params, opts) => (seen.push([method, params, opts.timeoutMs]), { finished: true, method }) });
  assert.deepEqual(json(await client.callTool({ name: 'effect_check', arguments: {} })), { finished: true, method: 'effect_check' });
  assert.deepEqual(seen, [['effect_check', { timeout_ms: 300000 }, 330000]]);
  await client.callTool({ name: 'effect_check', arguments: { timeout_ms: 60000 } });
  assert.deepEqual(seen[1], ['effect_check', { timeout_ms: 60000 }, 90000]);
  const old = await client.callTool({ name: 'effect_check', arguments: { cloud: true } });
  assert.equal(old.isError, true);
});

test('mobile_preview returns the QR image of the text the editor would encode and keeps it as a file until it expires', async () => {
  const qr = [];
  const timers = [];
  const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');
  const T = Date.UTC(2026, 10, 7, 6, 0, 0);
  let now = T;
  const qrCodes = new QrCodes({ stateDir: tmpdir('xs-qr-'), now: () => now });
  const client = await connect({
    callPlugin: async () => ({ project_path: '/proj/韩系心动', qr_text: '{"id":"ENC"}', expires_in_sec: 60, package_bytes: 5 }),
    qrPng: async (t) => (qr.push(t), PNG),
    qrCodes,
    schedule: (fn, ms) => timers.push({ fn, ms }),
  });
  fs.mkdirSync(qrCodes.dir, { recursive: true });
  fs.writeFileSync(path.join(qrCodes.dir, `${T - 1}-旧工程.png`), 'old');
  const res = await client.callTool({ name: 'mobile_preview', arguments: {} });
  const out = json(res);
  assert.equal(out.expires_in_sec, 60);
  assert.equal(out.expires_at, new Date(T + 60000).toISOString());
  assert.equal(out.qr_file, path.join(qrCodes.dir, `${T + 60000}-韩系心动.png`));
  assert.deepEqual(fs.readFileSync(out.qr_file), PNG);
  assert.deepEqual(fs.readdirSync(qrCodes.dir), [path.basename(out.qr_file)], 'an expired code goes when a new one is made');
  assert.equal(res.content[1].type, 'image');
  assert.equal(res.content[1].mimeType, 'image/png');
  assert.deepEqual(qr, ['{"id":"ENC"}']);
  assert.deepEqual(timers.map((t) => t.ms), [61000]);
  now = T + 59999;
  timers[0].fn();
  assert.equal(fs.existsSync(out.qr_file), true, 'kept until it expires');
  now = T + 60000;
  timers[0].fn();
  assert.equal(fs.existsSync(out.qr_file), false);
});

test('mobile_preview falls back to a week when the answer carries no ttl', async () => {
  const T = Date.UTC(2026, 10, 7, 6, 0, 0);
  const qrCodes = new QrCodes({ stateDir: tmpdir('xs-qr-'), now: () => T });
  const timers = [];
  const client = await connect({
    callPlugin: async () => ({ project_path: '/proj/A', qr_text: '{"id":"ENC"}', expires_in_sec: null, package_bytes: 5 }),
    qrPng: async () => Buffer.from('89504e470d0a1a0a00', 'hex'),
    qrCodes,
    schedule: (fn, ms) => timers.push(ms),
  });
  const out = json(await client.callTool({ name: 'mobile_preview', arguments: {} }));
  assert.equal(out.expires_at, new Date(T + 604800000).toISOString());
  assert.equal(path.basename(out.qr_file), `${T + 604800000}-A.png`);
  assert.deepEqual(timers, [604801000]);
});

test('the server deletes expired QR codes when it starts and leaves other files alone', async () => {
  const T = Date.UTC(2026, 10, 7, 6, 0, 0);
  const qrCodes = new QrCodes({ stateDir: tmpdir('xs-qr-'), now: () => T });
  fs.mkdirSync(qrCodes.dir, { recursive: true });
  for (const name of [`${T}-过期.png`, `${T - 5}-更早.png`, `${T + 1}-有效.png`, 'notes.txt', 'abc-x.png']) fs.writeFileSync(path.join(qrCodes.dir, name), 'x');
  await connect({ callPlugin: async () => ({}), qrCodes });
  assert.deepEqual(fs.readdirSync(qrCodes.dir).sort(), [`${T + 1}-有效.png`, 'abc-x.png', 'notes.txt'].sort());
  assert.deepEqual(new QrCodes({ stateDir: tmpdir('xs-qr-none-') }).prune(), []);
});

test('the real QR helper renders a PNG', async () => {
  const client = await connect({
    callPlugin: async () => ({ project_path: '/proj/A', qr_text: '{"id":"ENC","type":"studio","ttl":604800}', expires_in_sec: 604800, package_bytes: 5 }),
    qrCodes: new QrCodes({ stateDir: tmpdir('xs-qr-') }),
    schedule: () => {},
  });
  const res = await client.callTool({ name: 'mobile_preview', arguments: {} });
  assert.equal(sniffImage(Buffer.from(res.content[1].data, 'base64')), 'image/png');
});

test('task_bind needs a received task from tasks_list and reopens the project with its activity', async () => {
  const proj = tmpdir('xs-bind-');
  fs.writeFileSync(path.join(proj, 'effect.dyehpj'), '{}');
  const windows = new Map([[7, proj]]);
  const seen = [];
  const client = await connect({
    listInstances: () => [...windows.keys()].map((pid) => ({ pid })),
    callPlugin: async (method, params, opts) => {
      seen.push([method, params, opts]);
      if (method === 'status') return { projectPath: windows.get(opts.pid) };
      if (method === 'project_state') return { scene_ready: true };
      if (method === 'preview_window') return { visible: false, minimized: true, window: true };
      if (method === 'tasks_list') {
        return {
          items: [
            { task_id: '11', bindable: false },
            { task_id: '22', bindable: true, title: '已领任务' },
          ],
          raw: [
            { kind: 'task', item_id: '1', extra: null },
            { kind: 'task', item_id: '2', extra: { activity_id: 'D2', activity_name: '已领任务', activity_enter_from: 'homepage', activity_type: 'normal', task_type: 'Normal' } },
          ],
        };
      }
      if (method === 'project_close') {
        windows.delete(opts.pid);
        return { closing: true, project_path: proj, discarded_changes: false };
      }
      if (method === 'project_launch') {
        windows.set(8, params.path);
        return {};
      }
      throw Error(`unexpected ${method}`);
    },
  });
  const unknown = await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '22' } });
  assert.match(unknown.content[0].text, /UNKNOWN_TASK: 22/);
  const list = json(await client.callTool({ name: 'tasks_list', arguments: {} }));
  assert.equal(list.raw, undefined);
  const notReceived = await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '11' } });
  assert.match(notReceived.content[0].text, /TASK_NOT_RECEIVED: 11/);
  windows.set(9, '/other');
  const res = json(await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '22' } }));
  assert.equal(res.pid, 8);
  const order = seen.map((s) => s[0]).filter((m) => m === 'project_close' || m === 'project_launch');
  assert.deepEqual(order, ['project_close', 'project_launch']);
  const launch = seen.find((s) => s[0] === 'project_launch');
  assert.deepEqual(launch[1], { operation: 'openLocal', path: proj, activity: { activity_id: 'D2', activity_name: '已领任务', activity_enter_from: 'homepage', activity_type: 'normal', task_type: 'Normal' } });
});

test('task_bind re-reads the task list once when its copy says not received, and says so when the project does not reopen', async () => {
  const proj = tmpdir('xs-bind-');
  fs.writeFileSync(path.join(proj, 'effect.dyehpj'), '{}');
  const windows = new Map([
    [7, proj],
    [9, '/other'],
  ]);
  const extra = { activity_id: 'D2', activity_name: '已领任务', activity_enter_from: 'homepage', activity_type: 'normal', task_type: 'Normal' };
  let received = false;
  const seen = [];
  const client = await connect({
    launchRetryMs: 0,
    listInstances: () => [...windows.keys()].map((pid) => ({ pid })),
    callPlugin: async (method, params, opts) => {
      seen.push(method);
      if (method === 'status') return { projectPath: windows.get(opts.pid) };
      if (method === 'project_state') return { scene_ready: true };
      if (method === 'preview_window') return { visible: false, minimized: true, window: true };
      if (method === 'tasks_list') return { items: [{ task_id: '22', bindable: received }], raw: [{ kind: 'task', item_id: '2', extra: received ? extra : null }] };
      if (method === 'project_close') {
        windows.delete(opts.pid);
        return { closing: true, project_path: proj, discarded_changes: false };
      }
      if (method === 'project_launch') throw Error('WINDOW_LIMIT: all 2 project windows 像塑 allows are in use; close one with project_close first');
      throw Error(`unexpected ${method}`);
    },
  });
  await client.callTool({ name: 'tasks_list', arguments: {} });
  const stale = await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '22' } });
  assert.match(stale.content[0].text, /TASK_NOT_RECEIVED: 22/);
  assert.equal(seen.filter((m) => m === 'tasks_list').length, 2);
  assert.ok(!seen.includes('project_close'));
  // Received in the app after the list was read.
  received = true;
  const res = await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '22' } });
  assert.equal(seen.filter((m) => m === 'tasks_list').length, 3);
  assert.match(res.content[0].text, /BIND_REOPEN_FAILED: .* was closed to bind the task but did not reopen \(WINDOW_LIMIT: .*; open windows: 9 \/other\); the task is not bound/);
});

test('task_bind on the only open window launches through an unsaved stand-in project and closes it', async () => {
  const proj = tmpdir('xs-bind-');
  fs.writeFileSync(path.join(proj, 'effect.dyehpj'), '{}');
  const tmp = '/x/Instances/Instance2/ProjectCreatedTmp/未命名';
  const windows = new Map([[7, proj]]);
  const extra = { activity_id: 'D2', activity_name: '已领任务', activity_enter_from: 'homepage', activity_type: 'normal', task_type: 'Normal' };
  let changed = true;
  const seen = [];
  const client = await connect({
    launchRetryMs: 0,
    listInstances: () => [...windows.keys()].map((pid) => ({ pid })),
    callPlugin: async (method, params, opts) => {
      seen.push([method, params, opts]);
      if (method === 'status') return { projectPath: windows.get(opts.pid) };
      if (method === 'project_state') return { scene_ready: true, changed: opts.pid === 7 && changed };
      if (method === 'preview_window') return { visible: false, minimized: true, window: true };
      if (method === 'tasks_list') return { items: [{ task_id: '22', bindable: true }], raw: [{ kind: 'task', item_id: '2', extra }] };
      if (method === 'project_close') {
        windows.delete(opts.pid);
        return { closing: true, project_path: null, discarded_changes: !!params.discard_changes };
      }
      if (method === 'project_launch') {
        windows.set(params.operation === 'createNew' ? 20 : 21, params.operation === 'createNew' ? tmp : params.path);
        return {};
      }
      throw Error(`unexpected ${method}`);
    },
  });
  await client.callTool({ name: 'tasks_list', arguments: {} });
  const dirty = await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '22' } });
  assert.match(dirty.content[0].text, /PROJECT_HAS_UNSAVED_CHANGES/);
  assert.ok(!seen.some(([m]) => m === 'project_launch' || m === 'project_close'));
  changed = false;
  const res = JSON.parse((await client.callTool({ name: 'task_bind', arguments: { path: proj, task_id: '22' } })).content[0].text);
  assert.deepEqual([res.pid, res.stand_in_window], [21, 'closed']);
  const steps = seen.filter(([m]) => m === 'project_launch' || m === 'project_close').map(([m, p, o]) => [m, p.operation ?? (p.discard_changes ? 'discard' : 'keep'), o.pid]);
  assert.deepEqual(steps, [
    ['project_launch', 'createNew', 7],
    ['project_close', 'keep', 7],
    ['project_launch', 'openLocal', 20],
    ['project_close', 'discard', 20],
  ]);
  assert.deepEqual(seen.find(([m, p]) => m === 'project_launch' && p.operation === 'openLocal')[1].activity, extra);
  assert.deepEqual([...windows.values()], [proj]);
});

test('music_categories, music_list and music_search each do one thing, and music_apply sends the raw track with its category', async () => {
  const seen = [];
  const client = await connect({
    callPlugin: async (method, params) => {
      seen.push([method, params]);
      if (method === 'music_list') return { category_code: params.category_code, items: [{ music_id: '7', title: 't' }], raw: [{ id: 7, duration: 30 }] };
      if (method === 'music_search') return { query: params.query, items: [{ music_id: '8', title: 's' }], raw: [{ id: 8, duration: 20 }] };
      if (method === 'music_categories') return { categories: [{ code: 'ugc_recommend', name: '推荐' }] };
      return { ok: true };
    },
  });
  for (const [name, args] of [
    ['music_list', {}],
    ['music_list', { query: 'a', category_code: 'b' }],
    ['music_search', {}],
    ['music_search', { query: 'a', category_code: 'b' }],
    ['music_categories', { query: 'a' }],
  ]) {
    assert.equal((await client.callTool({ name, arguments: args })).isError, true, `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(seen.length, 0);
  const none = await client.callTool({ name: 'music_categories', arguments: {} });
  assert.deepEqual(json(none), { categories: [{ code: 'ugc_recommend', name: '推荐' }] });
  assert.deepEqual(seen.at(-1), ['music_categories', {}]);
  const unseen = await client.callTool({ name: 'music_apply', arguments: { music_id: '7' } });
  assert.match(unseen.content[0].text, /UNKNOWN_MUSIC: 7/);
  const list = json(await client.callTool({ name: 'music_list', arguments: { category_code: 'ugc_recommend' } }));
  assert.equal(list.raw, undefined);
  assert.deepEqual(seen.at(-1), ['music_list', { category_code: 'ugc_recommend' }]);
  await client.callTool({ name: 'music_apply', arguments: { music_id: '7', start_sec: 2 } });
  assert.deepEqual(seen.at(-1), ['music_apply', { item: { id: 7, duration: 30 }, category_code: 'ugc_recommend', start_sec: 2 }]);
  await client.callTool({ name: 'music_search', arguments: { query: '晴天' } });
  assert.deepEqual(seen.at(-1), ['music_search', { query: '晴天' }]);
  await client.callTool({ name: 'music_apply', arguments: { music_id: '8' } });
  assert.deepEqual(seen.at(-1), ['music_apply', { item: { id: 8, duration: 20 } }]);
});
