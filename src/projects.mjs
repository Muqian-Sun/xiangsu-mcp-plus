// Opening, creating and closing project windows. The plugin asks the home process to open windows;
// this module waits for the resulting window and finishes the job (e.g. first save of a new project).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isEditorApp, appKey } from './platform/index.mjs';
import shared from './platform/shared.mjs';

export { openWithApp, frontApp, activateApp } from './platform/index.mjs';

const { quietMarkFile, QUIET_NEW_PROJECT } = createRequire(import.meta.url)('../editor-plugin/library.cjs');

const isTempProject = (p) => p.replace(/\\/g, '/').includes('/ProjectCreatedTmp/');
// Picked: how often the focus is checked while a window opens; with it the focus a window process took
// came back within 70–190 ms (9.8.1, 9.8.3).
const FOCUS_POLL_MS = 100;
// Measured on 9.8.1: the last activation came about 0.1 s before the window turned minimized, and the
// window state is polled once a second, so the focus is watched for one second more.
const FOCUS_TAIL_MS = 1000;

const real = (p) => {
  try {
    return shared.pathIdentity(fs.realpathSync(p));
  } catch (_) {
    return shared.pathIdentity(p);
  }
};
const samePath = (a, b) => !!a && !!b && real(a) === real(b);
// The editor's CHILD_PROCESS_LIMIT: two project windows at a time. Its own WINDOW_LIMIT answer stays
// the authority; this only refuses early.
export const MAX_WINDOWS = 2;
const listWindows = (windows) => windows.map((w) => `${w.pid} ${w.project_path ?? '(no project)'}`).join(' | ') || 'none with the plugin loaded';

export async function waitFor(fn, { timeoutMs, intervalMs = 1000, sleep }) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(intervalMs);
  }
}

export class Projects {
  constructor(d) {
    this.d = d;
  }

  // Live plugin windows with the project each one shows.
  async windows({ onError } = {}) {
    const rows = [];
    for (const s of this.d.listInstances()) {
      try {
        const st = await this.d.callPlugin('status', {}, { pid: s.pid, timeoutMs: 5000 });
        rows.push({ pid: s.pid, project_path: st.projectPath || null });
      } catch (e) { onError?.(s.pid, e); }
    }
    return rows;
  }

  async officialInstances() {
    const { instances = [] } = await this.d.official.callJson('list_instances', {});
    return instances.map((i) => ({ ...i, pid: Number(String(i.generation || '').split('-')[0]) }));
  }

  // Refuses up front when every window is taken, before slow work such as a download.
  async ensureFreeWindow() {
    const windows = await this.windows();
    if (windows.length >= MAX_WINDOWS) throw Error(`WINDOW_LIMIT: all ${MAX_WINDOWS} project windows 像塑 allows are in use (${listWindows(windows)}); save and project_close one first`);
  }

  // A window closed just before is gone from the plugin's list a moment before the editor frees its
  // slot, so a launch right after a close can still be refused; it is retried for launchRetryMs.
  async launch(pid, params) {
    const end = Date.now() + this.d.launchRetryMs;
    for (;;) {
      try {
        return await this.d.callPlugin('project_launch', params, { pid });
      } catch (e) {
        if (!/^WINDOW_LIMIT/.test(e.message)) throw e;
        if (Date.now() >= end) throw Error(`${e.message}; open windows: ${listWindows(await this.windows())}`);
        await this.d.sleep(1000);
      }
    }
  }

  async instanceIdForPid(pid, timeoutMs = 0) {
    const hit = await waitFor(async () => (await this.officialInstances().catch(() => [])).find((i) => i.pid === pid), { timeoutMs, sleep: this.d.sleep });
    return hit ? hit.instance_id : null;
  }

  // Our tools accept either the official instance_id or a project path; both end up as a project path.
  async resolveProjectPath({ project_path, instance_id }) {
    if (instance_id === undefined) return project_path;
    const hit = (await this.officialInstances()).find((i) => String(i.instance_id) === String(instance_id));
    if (!hit) throw Error(`UNKNOWN_INSTANCE: ${instance_id}`);
    if (project_path && !samePath(project_path, hit.project_path)) throw Error(`INSTANCE_PROJECT_MISMATCH: instance ${instance_id} has ${hit.project_path}`);
    return hit.project_path;
  }

  // A window reports its project path before the scene is editable; tools need the scene.
  async waitReady(pid) {
    const ok = await waitFor(
      async () => {
        try {
          return (await this.d.callPlugin('project_state', {}, { pid, timeoutMs: 5000 })).scene_ready;
        } catch (_) {
          return false;
        }
      },
      { timeoutMs: this.d.openTimeoutMs, sleep: this.d.sleep },
    );
    if (!ok) throw Error(`SCENE_NOT_READY: window ${pid} did not finish loading its scene`);
  }

  usesBackground() {
    return (this.d.platform ?? process.platform) !== 'win32';
  }

  async waitShown(pid) {
    const win = await waitFor(
      async () => {
        const w = await this.d.callPlugin('preview_window', {}, { pid, timeoutMs: 5000 });
        return w.minimized || w.visible ? w : null;
      },
      { timeoutMs: this.d.openTimeoutMs, sleep: this.d.sleep },
    );
    if (!win) throw Error(`WINDOW_SHOW_TIMEOUT: window ${pid} loaded the project but never showed its window`);
    return win;
  }

  // A window the MCP server opened on macOS is shown minimized once its project has loaded (see the plugin's
  // quiet.cjs).
  async waitMinimized(pid) {
    const win = await this.waitShown(pid);
    if (!win.minimized) throw Error(`WINDOW_IN_FRONT: window ${pid} has the project open in front; its plugin does not keep windows off screen (close the idle 像塑 windows started before the plugin update, or restart 像塑)`);
  }

  // Marks a project, or the next new one (QUIET_NEW_PROJECT), for the plugin of whichever window takes
  // it; the mark outlives every wait of a launch, so only a server that exits mid-open leaves one
  // behind, and it expires.
  markQuiet(key) {
    const file = quietMarkFile(key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ key, expires_at: Date.now() + 3 * this.d.openTimeoutMs + this.d.launchRetryMs }));
    return () => fs.rmSync(file, { force: true });
  }

  // Whenever a 像塑 process takes the focus on macOS it goes back to the last other app in front,
  // which is not the one in front at the start when the user switched apps meanwhile.
  keepFocus(owner) {
    let stopped = false;
    const state = { owner, error: null };
    const loop = (async () => {
      while (!stopped) {
        const front = await this.d.frontApp();
        if (front && isEditorApp(front)) {
          await this.d.activateApp(state.owner);
        } else if (front) {
          state.owner = front;
        }
        await this.d.sleep(FOCUS_POLL_MS);
      }
    })().catch((e) => {
      state.error = e;
    });
    return async () => {
      stopped = true;
      await loop;
      return state;
    };
  }

  // Runs fn with the focus kept off 像塑 on macOS: taking over a project and showing a window activate
  // the window process even when the plugin keeps the window off screen. Nothing is watched on Windows
  // (foreground mode) or when 像塑 itself is in front on macOS.
  async keepingFocus(fn) {
    if (!this.usesBackground()) return { value: await fn(), kept_on: null, error: null };
    const owner = await this.d.frontApp();
    const stop = owner && !isEditorApp(owner) ? this.keepFocus(owner) : null;
    let value;
    let focus = null;
    try {
      value = await fn();
      if (stop) await this.d.sleep(FOCUS_TAIL_MS);
    } finally {
      if (stop) focus = await stop();
    }
    return { value, kept_on: focus ? appKey(focus.owner) : null, error: focus && focus.error ? `FOCUS_NOT_RETURNED: ${focus.error.message}` : null };
  }

  // Opens a project window: in the foreground on Windows, or minimized with focus kept off 像塑 on macOS.
  async openWindow(key, launchIt, find) {
    if (!this.usesBackground()) {
      await launchIt();
      const w = await waitFor(find, { timeoutMs: this.d.openTimeoutMs, sleep: this.d.sleep });
      if (!w) return null;
      await this.waitReady(w.pid);
      await this.waitShown(w.pid);
      return { window: w };
    }
    const unmark = this.markQuiet(key);
    let got;
    try {
      got = await this.keepingFocus(async () => {
        await launchIt();
        const w = await waitFor(find, { timeoutMs: this.d.openTimeoutMs, sleep: this.d.sleep });
        if (!w) return null;
        await this.waitReady(w.pid);
        await this.waitMinimized(w.pid);
        return w;
      });
    } finally {
      unmark();
    }
    return got.value && { window: got.value, background: { minimized: true, focus_kept_on: got.kept_on, ...(got.error ? { focus_error: got.error } : {}) } };
  }

  // template_id opens the folder the way the homepage opens a work (openTemplate): no version-upgrade
  // prompt, and the project starts unsaved. That launch goes through a window, so one must be open.
  // `activity` binds the project to a creator task the way the task detail window does (see the
  // plugin's project_launch).
  async open({ path: target, template_id, activity }) {
    const abs = path.resolve(target);
    const file = path.join(abs, 'effect.dyehpj');
    if (!fs.existsSync(file)) throw Error(`NOT_A_PROJECT: ${abs} has no effect.dyehpj`);
    const windows = await this.windows();
    const already = windows.find((w) => samePath(w.project_path, abs));
    if (already) return { already_open: true, pid: already.pid, project_path: already.project_path, instance_id: await this.instanceIdForPid(already.pid, this.d.instanceTimeoutMs) };
    if (!windows.length && (template_id !== undefined || activity !== undefined)) throw Error('NO_EDITOR_WINDOW: open any project window first; template and task launches go through an open editor window');
    const launch = template_id === undefined ? { operation: 'openLocal', path: abs } : { operation: 'openTemplate', path: abs, template_id };
    if (activity !== undefined) launch.activity = activity;
    const opened = await this.openWindow(
      abs,
      async () => {
        if (windows.length) return this.launch(windows[0].pid, launch);
        await this.d.openWithApp(file);
        if ((this.d.platform ?? process.platform) === 'win32') {
          // Start the Windows launcher, then use its idle plugin process. File associations
          // and guessed executable arguments are not used to open a project.
          const idle = await waitFor(async () => (await this.windows()).find((w) => !w.project_path), { timeoutMs: this.d.openTimeoutMs, sleep: this.d.sleep });
          if (!idle) throw Error('EDITOR_BOOTSTRAP_TIMEOUT: no idle plugin window appeared after starting 像塑');
          return this.launch(idle.pid, launch);
        }
      },
      async () => (await this.windows()).find((x) => samePath(x.project_path, abs)),
    );
    if (!opened) throw Error(`OPEN_TIMEOUT: ${abs} did not finish opening; 像塑 may be showing a dialog (e.g. version upgrade) that needs a click`);
    const w = opened.window;
    return { already_open: false, pid: w.pid, project_path: w.project_path, instance_id: await this.instanceIdForPid(w.pid, this.d.instanceTimeoutMs), ...(opened.background ? { background: opened.background } : {}) };
  }

  // A new, never saved project window (像塑 keeps it under ProjectCreatedTmp until it is saved).
  async newUnsaved() {
    const windows = await this.windows();
    if (!windows.length) throw Error('NO_EDITOR_WINDOW: open any project first; new projects are created through an open editor window');
    const seen = new Set(windows.map((w) => `${w.pid}|${w.project_path}`));
    const opened = await this.openWindow(
      QUIET_NEW_PROJECT,
      () => this.launch(windows[0].pid, { operation: 'createNew' }),
      async () => (await this.windows()).find((x) => !seen.has(`${x.pid}|${x.project_path}`) && x.project_path && isTempProject(x.project_path)),
    );
    if (!opened) throw Error('NEW_PROJECT_TIMEOUT: no new project window appeared');
    return { ...opened.window, ...(opened.background ? { background: opened.background } : {}) };
  }

  async create({ path: target }) {
    const abs = path.resolve(target);
    if (fs.existsSync(abs) && (!fs.statSync(abs).isDirectory() || fs.readdirSync(abs).length)) throw Error(`TARGET_NOT_EMPTY: ${abs}`);
    const w = await this.newUnsaved();
    const instance_id = await this.instanceIdForPid(w.pid, this.d.instanceTimeoutMs);
    if (instance_id === null) throw Error(`NO_OFFICIAL_INSTANCE: window ${w.pid} is not visible to the official MCP`);
    const saved = await this.d.official.callJson('save_project', { instance_id, path: abs, intention: '新建工程首次保存' });
    if (saved.save_status !== 'succeeded') throw Error(`SAVE_FAILED: ${JSON.stringify(saved)}`);
    const moved = await waitFor(async () => (await this.windows()).find((x) => x.pid === w.pid && samePath(x.project_path, abs)), { timeoutMs: this.d.saveTimeoutMs, sleep: this.d.sleep });
    if (!moved) throw Error(`SAVE_NOT_APPLIED: window ${w.pid} still shows ${w.project_path}`);
    return { pid: w.pid, instance_id, project_path: abs, ...(w.background ? { background: w.background } : {}) };
  }

  // Measured on 9.8.3: about 4 s after a window closes the home process starts an idle window process in
  // its place, which takes the focus and kept it once. The focus is watched past the close, without
  // holding it up, until that process's plugin is up or for d.idleSpawnMs; spawnWatch is that watch.
  async close(args) {
    const projectPath = await this.resolveProjectPath(args);
    const locate = async () => {
      if (projectPath && args.instance_id !== undefined) {
        let instances;
        try { instances = await this.officialInstances(); }
        catch (error) { return { windows: [], hits: [], errors: [{ pid: 'official', error }] }; }
        const matches = instances.filter((i) => String(i.instance_id) === String(args.instance_id));
        if (matches.length !== 1) return { windows: matches, hits: matches, errors: [] };
        const target = matches[0];
        if (!samePath(target.project_path, projectPath)) throw Error(`WINDOW_TARGET_MISMATCH: official instance ${target.instance_id} now shows ${target.project_path}`);
        if (!this.d.listInstances().some((s) => s.pid === target.pid)) return { windows: [], hits: [], errors: [] };
        let status;
        try { status = await this.d.callPlugin('status', {}, { pid: target.pid, timeoutMs: 5000 }); }
        catch (error) { return { windows: [], hits: [], errors: [{ pid: target.pid, error }] }; }
        if (!status.projectPath) return { windows: [], hits: [], errors: [] };
        if (!samePath(status.projectPath, projectPath)) throw Error(`WINDOW_TARGET_MISMATCH: pid ${target.pid} now shows ${status.projectPath}`);
        const hit = { pid: target.pid, project_path: status.projectPath };
        return { windows: [hit], hits: [hit], errors: [] };
      }
      const errors = [];
      const windows = await this.windows({ onError: (pid, error) => errors.push({ pid, error }) });
      const hits = projectPath ? windows.filter((w) => samePath(w.project_path, projectPath)) : windows;
      // An explicit path has a verified target even when another window's status is temporarily unreadable.
      return { windows, errors: projectPath && hits.length ? [] : errors, hits };
    };
    let found = await locate();
    if (found.errors.length || found.hits.length === 0) {
      // Picked 2 s cap: a live Windows 10.0.0 open→close missed one bridge status read,
      // while a retry found the same window. Persistent misses remain explicit failures.
      await waitFor(async () => {
        found = await locate();
        return !found.errors.length && found.hits.length ? found : null;
      }, { timeoutMs: 2000, intervalMs: 200, sleep: this.d.sleep });
    }
    if (found.errors.length) throw Error(`WINDOW_STATUS_UNAVAILABLE: ${found.errors.map(({ pid, error }) => `${pid}: ${error.message}`).join(' | ')}`);
    const { windows, hits } = found;
    if (hits.length !== 1) throw Error(projectPath ? `NO_UNIQUE_WINDOW for ${projectPath}: ${hits.length} matches` : `AMBIGUOUS_INSTANCE: ${windows.length} windows; pass project_path or instance_id`);
    const { pid } = hits[0];
    const watch = this.usesBackground();
    const owner = watch ? await this.d.frontApp() : null;
    const before = watch ? new Set(this.d.listInstances().map((s) => s.pid)) : null;
    const res = await this.d.callPlugin('project_close', { discard_changes: !!args.discard_changes }, { pid });
    const gone = await waitFor(() => !this.d.listInstances().some((s) => s.pid === pid), { timeoutMs: this.d.closeTimeoutMs, sleep: this.d.sleep });
    if (!gone) throw Error(`CLOSE_TIMEOUT: window ${pid} is still running`);
    if (owner && !isEditorApp(owner)) this.spawnWatch = this.watchSpawn(owner, before);
    return { closed: true, pid, project_path: res.project_path, discarded_changes: res.discarded_changes };
  }

  async watchSpawn(owner, before) {
    const stop = this.keepFocus(owner);
    try {
      await waitFor(() => this.d.listInstances().some((s) => !before.has(s.pid)), { timeoutMs: this.d.idleSpawnMs, intervalMs: 200, sleep: this.d.sleep });
      await this.d.sleep(FOCUS_TAIL_MS);
    } finally {
      const { error } = await stop();
      if (error) this.d.callLog?.write({ event: 'focus_watch_failed', after: 'project_close', error: error.message });
    }
  }
}
