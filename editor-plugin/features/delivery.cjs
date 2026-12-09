'use strict';
// Getting an effect ready to ship: icons, pre-submit checks, the cloud effect check, filling in the
// submit window and pressing its 提交审核, and the phone preview upload.
const fs = require('fs');
const path = require('path');
const { M, scratchDir, exportEffectPackage, nextEvent } = require('./common.cjs');
const { submitPageBridge, perfPageBridge } = require('./webpages.cjs');
const { FAILED_STATUSES } = require('./community.cjs');
const { PROJECT_PACKAGE_LIMIT_BYTES, projectInventory, beforeDeadline, preparedProjectPackage, projectSizeIssue } = require('./submission-project.cjs');

// IconPreviewManager.iconTypeToProjectIconPathMap keys (IconType: Female 0, Male 1, Common 2).
const ICON_TYPES = { female: 0, male: 1, common: 2 };
// PerfTestButton's getPerfTestStatus codes.
const PERF_STATUS = { 1: 'passed', 2: 'not_passed', 3: 'needs_optimization', 4: 'failed' };
// MobilePreviewPopupContent: the server's answer when the effect fails content moderation.
const MODERATION_FAILED = 2706;
// Picked, not measured: the submit window normally opens within a few seconds of the export.
const SUBMIT_WINDOW_WAIT_MS = 60000;
const SUBMIT_WINDOW = 'DYEHEffectSubmissionWindow';
const PERF_WINDOW = 'DYEHPerfTestWebWindow';
// The submit page's 默认摄像头方向 options.
const CAMERA = { front: '前置', back: '后置' };
// Steps of the submit page, by their header labels.
const STEP = { basic: '特效基础信息', settings: '特效发布设置', review: '提交审核' };
// Sections each step fills; others on the page are reported as left as the page shows them.
const FILLED_SECTIONS = ['特效图标', '默认摄像头方向', '特效名称', '特效触发提示', '灵感绑定', '任务绑定', '精选提报'];
// Native browser logs on 2026-11-25 show 35–56 s cold loads while login CDN chunks fail; readyMs is
// twice that observed maximum, rounded up. The other values are picked. Its aiName config
// request (done 2.4 s in, after the form appeared) remounts the name field and wipes what was typed (seen
// live), so filling waits for that request, or, should the page stop making it, until no request has
// finished for quietMs. settleMs lets a picked option or typed text render before it is read back.
// The 提交审核 step's checks (performance, similarity…) finished within a minute live; checksMs is picked.
// closeMs is picked: closed submit windows were gone within 0.5 s live. resultMs is picked: after 提交审核
// the page uploads the package and the project before it submits.
// Native project uploads allow 200 s; resultMs adds a picked 40 s margin. A picked 30 s read-only
// reconciliation window covers delayed account listing (seen on 2026-11-25). Returned attempts and
// wait time let this be calibrated; the combined 270 s leaves room under a client's 300 s deadline.
const PAGE_TIMING = { readyMs: 120000, quietMs: 1500, pollMs: 300, settleMs: 800, stepMs: 5000, checksMs: 180000, closeMs: 10000, resultMs: 240000, verifyMs: 30000, verifyPollMs: 1500 };
// Picked: a repeated submission follows the first within minutes, so the newest effects hold the first.
const RECENT_EFFECTS = 10;
const checkPending = (c) => c.endsWith('中...');
const checkPassed = (c) => c.endsWith('通过') && !/[未不]通过$/.test(c);

function activeProject(lib) {
  const p = lib.mod(M.ef).ProjectManager.getInstance().getActiveProject();
  if (!p || !p.path) throw Error('NO_ACTIVE_PROJECT');
  return p;
}

function projectIcons(lib, project) {
  const map = lib.mod(M.iconPreview).iconTypeToProjectIconPathMap;
  return Object.keys(ICON_TYPES).filter((name) => fs.existsSync(path.join(project.path, map[ICON_TYPES[name]])));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quote = (list) => (list.length ? `; the page says: ${list.join(' | ')}` : '');

// The editor keeps no reference to the submit and 特效检测 windows it opens, and opens a new one on every
// call, so they are found among the process's top-level windows (App._windows) by class.
function openWindows(className) {
  const list = globalThis.App && globalThis.App._windows;
  if (!Array.isArray(list)) throw Error('INCOMPATIBLE_EDITOR: App._windows is not the list of open windows');
  return list.filter((w) => w && w.constructor && w.constructor.name === className && !w.isClosed);
}

async function closeWindows(wins) {
  for (const w of wins) if (!w.isClosed) w.closeWindow();
  const until = Date.now() + PAGE_TIMING.closeMs;
  while (wins.some((w) => !w.isClosed) && Date.now() < until) await sleep(100);
  const left = wins.filter((w) => !w.isClosed);
  if (left.length) throw Error(`WINDOW_NOT_CLOSED: ${left.length} ${left[0].constructor.name} window(s) did not close in ${PAGE_TIMING.closeMs} ms`);
  return wins.length;
}

// Runs `open` and returns the `className` window it added, or null when it added none.
async function windowOpenedBy(className, open) {
  const before = new Set(openWindows(className));
  await open();
  return openWindows(className).find((w) => !before.has(w)) || null;
}

// Emits the toolbar's SubmitEffect and returns the submit window it opens (null when it does not open).
async function openSubmitWindow(lib) {
  let opened = false;
  const win = await windowOpenedBy(SUBMIT_WINDOW, async () => {
    const event = nextEvent(lib.mod(M.ef).EventManager_deprecated.TypeGuard(), 'OnSubmitWindowOpened', SUBMIT_WINDOW_WAIT_MS, () => null);
    lib.mod(M.events).BusinessEventManager.TypeGuard().emit('SubmitEffect');
    opened = !!(await event);
  });
  if (!opened) return null;
  if (!win) throw Error(`SUBMIT_WINDOW_NOT_FOUND: a submit window opened but no new ${SUBMIT_WINDOW} is among the open windows; the editor changed`);
  return win;
}

async function waitForForm(run) {
  const until = Date.now() + PAGE_TIMING.readyMs;
  let state = null;
  let lastError = null;
  let resources = null;
  let quietSince = 0;
  while (Date.now() < until) {
    // The page has not loaded the bridge yet while it is still opening; such calls get no answer.
    state = await run({ action: 'state' }, PAGE_TIMING.pollMs * 10).catch((e) => ((lastError = e.message), state));
    if (state && state.ready_state === 'complete' && state.has_form && state.icons_loaded) {
      if (state.name_config_loaded) return;
      if (state.resources !== resources) {
        resources = state.resources;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= PAGE_TIMING.quietMs) {
        return;
      }
    }
    await sleep(PAGE_TIMING.pollMs);
  }
  throw Error(`SUBMIT_PAGE_NOT_READY: the submit page did not finish loading in ${PAGE_TIMING.readyMs} ms; last seen ${JSON.stringify(state)}, last error ${lastError}`);
}

async function nextStep(run) {
  const { from, to, errors } = await run({ action: 'next', wait_ms: PAGE_TIMING.stepMs });
  if (to === from) {
    const icon = errors.includes('请至少上传一个图标') ? '; set the icon with icon_set, which uploads it' : '';
    throw Error(`SUBMIT_STEP_BLOCKED: 「${from}」 did not move on${quote(errors)}${icon}`);
  }
  return to;
}

// Fills the submit page and stops on its 提交审核 step. Fields left undefined keep what the page shows
// (the editor passes the project's bound inspiration and task, and the trigger hint of AI assets).
async function fillSubmitPage(run, { name, trigger_hint, camera, inspiration, task, task_track, pick_nomination, pick_types, pick_highlight }) {
  await waitForForm(run);
  const basic = await run({ action: 'basic', name, trigger_hint, camera, settle_ms: PAGE_TIMING.settleMs });
  if (basic.errors.length) throw Error(`SUBMIT_FIELD_REJECTED${quote(basic.errors)}`);
  if (basic.name !== name) throw Error(`SUBMIT_NAME_REJECTED: the page kept 「${basic.name}」 of 「${name}」 (特效名称 takes at most 10 characters, two Latin letters or digits counting as one)`);
  if (trigger_hint !== undefined && basic.trigger_hint !== trigger_hint) {
    throw Error(`SUBMIT_TRIGGER_HINT_REJECTED: the page kept 「${basic.trigger_hint}」 of 「${trigger_hint}」 (特效触发提示 takes at most 10 characters)`);
  }
  if (camera !== undefined && basic.camera !== camera) throw Error(`SUBMIT_CAMERA_NOT_APPLIED: 默认摄像头方向 shows ${basic.camera}, not ${camera}`);
  const otherSections = basic.sections.filter((s) => !FILLED_SECTIONS.includes(s));
  let step = await nextStep(run);
  let bindings = null;
  if (step === STEP.settings) {
    bindings = await run({ action: 'bind', inspiration, task, task_track, pick_nomination, pick_types, pick_highlight, settle_ms: PAGE_TIMING.settleMs, wait_ms: PAGE_TIMING.stepMs });
    if (inspiration !== undefined && bindings.inspiration !== inspiration) {
      throw Error(`SUBMIT_BINDING_NOT_APPLIED: 灵感绑定 shows 「${bindings.inspiration}」, not 「${inspiration}」 (an inspiration that belongs to a task is dropped when another task is picked)`);
    }
    const wantTask = task_track === undefined ? task : `${task}/${task_track}`;
    if (task !== undefined && bindings.task !== wantTask) throw Error(`SUBMIT_BINDING_NOT_APPLIED: 任务绑定 shows 「${bindings.task}」, not 「${wantTask}」`);
    otherSections.push(...bindings.sections.filter((s) => !FILLED_SECTIONS.includes(s)));
    step = await nextStep(run);
  } else if (inspiration !== undefined || task !== undefined) {
    throw Error(`SUBMIT_NO_SETTINGS_STEP: this effect's submit page has no 「${STEP.settings}」 step, so inspiration and task cannot be set`);
  } else if (pick_nomination === true || pick_types !== undefined || pick_highlight !== undefined) {
    throw Error(`SUBMIT_PICK_NOMINATION_UNAVAILABLE: this effect's submit page has no 「${STEP.settings}」 step`);
  }
  if (step !== STEP.review) throw Error(`SUBMIT_PAGE_CHANGED: expected the 「${STEP.review}」 step, the page moved to 「${step}」`);
  const first = await run({ action: 'review' });
  // The summary is what gets submitted; a field that was wiped after it was typed shows up here.
  const hint = basic.trigger_hint || '无';
  if (first.name !== basic.name || first.trigger_hint !== hint) {
    throw Error(`SUBMIT_REVIEW_MISMATCH: the summary shows 名称「${first.name}」 触发提示「${first.trigger_hint}」, filled 「${basic.name}」 「${hint}」`);
  }
  const review = await settledReview(run, first);
  if (!review.checks.length) throw Error('SUBMIT_PAGE_CHANGED: no review checks were found');
  const projectError = projectPageError(review);
  if (projectError) throw Error(`PROJECT_PACKAGE_TOO_LARGE: ${projectError}`);
  const failing = review.checks.filter((c) => !checkPassed(c) && !checkPending(c));
  let next;
  if (review.checks.some(checkPending)) next = `the page's checks were still running after ${PAGE_TIMING.checksMs} ms; call submit_confirm once they are done`;
  else if (failing.length) next = `the page's checks did not pass: ${failing.join(' | ')}; fix the effect and run submit_prepare again`;
  else if (!review.submit_enabled && review.agreed !== false) next = `提交审核 is still disabled (the page says ${review.title}); look at the window`;
  else next = `call submit_confirm to ${review.agreed === false ? 'tick the agreement (《创作者协议》) and ' : ''}press 提交审核, or press it in the window`;
  return {
    step,
    filled: { icons: basic.icons, name: basic.name, trigger_hint: basic.trigger_hint, camera: basic.camera },
    bindings: bindings && { inspiration: bindings.inspiration, task: bindings.task },
    pick_nomination: bindings?.pick_nomination ?? { available: false, checked: null, remaining: null, daily_limit: null, disabled: false, text: null, types: [], type_options: [], highlight: null },
    other_sections: otherSections,
    review,
    next,
  };
}

// Reads the 提交审核 step again until its checks are no longer running, or checksMs runs out.
async function settledReview(run, review) {
  for (const until = Date.now() + PAGE_TIMING.checksMs; review.checks.some(checkPending) && Date.now() < until; ) {
    await sleep(PAGE_TIMING.pollMs * 10);
    review = await run({ action: 'review' });
  }
  return review;
}

// Polls the page after 提交审核 until it reports a result or shows its 提交成功 page, until it stops
// submitting (it marks the button loading meanwhile) without either, or until resultMs runs out.
async function submitOutcome(run, win, until) {
  let busy = false;
  let out;
  do {
    await sleep(PAGE_TIMING.pollMs);
    try {
      out = await run({ action: 'outcome' }, Math.max(1, Math.min(15000, until - Date.now())));
    } catch (error) {
      return { ...out, bridge_error: error.message, timed_out: false };
    }
    out.native_error = win.lastErrorMessage || null;
    if (out.result || out.submitted) return { ...out, timed_out: false };
    if (projectPageError(out)) return { ...out, timed_out: false };
    if (busy && !out.loading) return { ...out, timed_out: false };
    busy = busy || out.loading;
  } while (Date.now() < until);
  return { ...out, timed_out: true };
}

// Why the page left the submission unconfirmed, or null when it confirmed it (an effect id, or its
// 提交成功 view).
function unconfirmed(out) {
  if (out.submitted || reportedEffectId(out)) return null;
  const projectError = projectPageError(out);
  if (projectError) return `PROJECT_PACKAGE_TOO_LARGE: ${projectError}`;
  if (out.result && out.result.unreadable !== undefined) return `SUBMIT_RESULT_UNKNOWN: the page reported ${out.result.unreadable}, which does not parse`;
  if (out.result) return `SUBMIT_FAILED: ${out.result.failReason || JSON.stringify(out.result)}`;
  if (out.bridge_error) return `SUBMIT_RESULT_UNKNOWN: ${out.bridge_error}`;
  if (out.native_error) return `SUBMIT_FAILED: ${out.native_error}`;
  if (out.timed_out) return `SUBMIT_RESULT_UNKNOWN: the page reported no result in ${PAGE_TIMING.resultMs} ms`;
  return 'SUBMIT_RESULT_UNKNOWN: the page stopped submitting without a result';
}

// The account's effect named `name` that is in review or past it (one whose review failed does not
// count), among its newest.
function reportedEffectId(out) {
  const id = out.result?.effectId;
  return (typeof id === 'string' || typeof id === 'number') && String(id).trim() ? String(id) : null;
}

function projectPageError(out) {
  return [out.result?.failReason, out.native_error, ...(out.toasts || []), ...(out.page_errors || [])]
    .find((message) => typeof message === 'string' && (/工程(?:源文件|文件|包).*?(?:超出|超过|过大)/.test(message) || /Uploaded Project Oversize/i.test(message))) || null;
}

async function recentEffects(lib, deadline) {
  const result = await beforeDeadline(lib.myEffects({ count: RECENT_EFFECTS }), deadline, 'GET_MY_EFFECTS_TIMEOUT');
  if (!Array.isArray(result?.items)) throw Error('GET_MY_EFFECTS_INVALID: items is not an array');
  return result.items;
}

function findLiveEffect(items, name, excluded = new Set()) {
  return items.find((effect) => effect.name === name && !FAILED_STATUSES.includes(effect.status) && !excluded.has(String(effect.effect_id))) || null;
}

async function verifySubmission(lib, name, excluded, deadline) {
  const started = Date.now();
  let attempts = 0;
  let error = null;
  while (Date.now() < deadline) {
    attempts++;
    try {
      const found = findLiveEffect(await recentEffects(lib, deadline), name, excluded);
      error = null;
      if (found) return { found, attempts, waited_ms: Date.now() - started, error: null };
    } catch (e) {
      error = e.message;
    }
    if (Date.now() < deadline) await sleep(Math.min(PAGE_TIMING.verifyPollMs, deadline - Date.now()));
  }
  return { found: null, attempts, waited_ms: Date.now() - started, error };
}

const methods = {
  // `png_path` is a square PNG prepared by the MCP server; it becomes the project's icon for each of
  // `types`, the same files the icon creation window saves, and is uploaded the way that window's 完成
  // button does: the submit page only accepts icons the platform already has. The submit window asks
  // for the female and male icons, hence the default.
  async iconSet({ types = ['female', 'male'], png_path }) {
    this.ensureCompatible('icon');
    const bad = (Array.isArray(types) && types.length ? types : [null]).filter((t) => !Object.prototype.hasOwnProperty.call(ICON_TYPES, t));
    if (bad.length) throw Error(`INVALID_ICON_TYPE: ${bad.join(', ')}; valid: ${Object.keys(ICON_TYPES).join(', ')}`);
    if (typeof png_path !== 'string' || !fs.existsSync(png_path)) throw Error(`ICON_FILE_NOT_FOUND: ${png_path}`);
    const project = activeProject(this);
    const { IconPreviewManager, iconTypeToProjectIconPathMap } = this.mod(M.iconPreview);
    const icons = IconPreviewManager.getInstance();
    // The submit window takes the common icon whenever one exists and then ignores the female and male
    // ones (seen live), so the two modes are kept exclusive, removing the other mode the way the icon
    // window deletes an icon.
    const other = types.includes('common') ? ['female', 'male'] : ['common'];
    const removed = [];
    for (const type of other) {
      const t = ICON_TYPES[type];
      if (!fs.existsSync(path.join(project.path, iconTypeToProjectIconPathMap[t])) && !icons.isIconCreated(t)) continue;
      icons.deleteIcon(t);
      icons.uploadDeleteIcon(t);
      removed.push(type);
    }
    const written = [];
    for (const type of types) {
      const t = ICON_TYPES[type];
      const dest = path.join(project.path, iconTypeToProjectIconPathMap[t]);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(png_path, dest);
      icons.importAndCreateIcon(t, project.path);
      icons.setIconExistState(t, true);
      // The uri of an earlier upload names the old image; kept after a failed upload, it would be submitted.
      icons.updateIcon(t, { iconUri: undefined, uploadData: undefined });
      written.push(dest);
    }
    const uploaded = await this.mod(M.iconUpload).default.uploadIcon();
    icons.saveIconJson();
    if (!uploaded) throw Error('ICON_UPLOAD_FAILED: the icon files are written but the platform did not take the upload (network or login); call icon_set again');
    return { types, icon_paths: written, removed, uploaded, project_icons: projectIcons(this, project) };
  },

  // Opens minimized on macOS (see quiet.cjs); opens in the foreground on Windows.
  iconOpen() {
    this.ensureCompatible('icon');
    activeProject(this);
    const minimized = (this.platform ?? process.platform) !== 'win32';
    return this.withQuietWindows(() => {
      this.mod(M.iconWindow).showIconCreationWindow('tool_bar');
      return { opened: true, minimized };
    });
  },

  // submit_prepare's gate: what the submit flow would refuse, checked locally so the agent learns the
  // reason (the editor only shows it in a toast): package size against the submit limit,
  // unchanged-template detection, login and icons. The editor's minimum-SDK helper is left out: it
  // resolves a relative export folder against the process cwd ('/') and fails here.
  async submitChecks() {
    this.ensureCompatible('check');
    const project = activeProject(this);
    // Read before the export, which can mark the project changed by itself.
    const unsaved = typeof project.isProjectChanged === 'function' ? project.isProjectChanged() : null;
    const inventory = projectInventory(project.path);
    const api = this.mod(M.orionui).ExtensionManager.host.getAPI(this.mod(M.submission).EffectSubmissionAPIKey);
    const dir = scratchDir(this, 'check');
    let pkg;
    try {
      pkg = await exportEffectPackage(this, dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const issues = [];
    const maxBytes = api.maxEffectPackageSize;
    if (pkg.size >= maxBytes) issues.push(`PACKAGE_TOO_LARGE: ${pkg.size} bytes, limit ${maxBytes}`);
    const effectIdOk = api.checkEffectIdConsistency();
    if (!effectIdOk) issues.push('TEMPLATE_TAMPERED: the template this project came from was modified in a way the submit check rejects');
    const sameAsTemplate = api.checkResourceConsistency();
    if (sameAsTemplate) issues.push('SAME_AS_TEMPLATE: resources are identical to the template; change the effect before submitting');
    const { isLoggedIn } = await this.mod(M.login).loginContribution.getLoginStatus();
    if (!isLoggedIn) issues.push('NOT_LOGGED_IN: log in to 像塑 first');
    const icons = projectIcons(this, project);
    if (!icons.length) issues.push('NO_ICON: set one with icon_set or icon_open');
    return {
      ok: issues.length === 0,
      issues,
      package_bytes: pkg.size,
      package_limit_bytes: maxBytes,
      ...inventory,
      project_package_limit_bytes: PROJECT_PACKAGE_LIMIT_BYTES,
      icons,
      logged_in: !!isLoggedIn,
      saved: typeof project.isSaved === 'function' ? project.isSaved() : null,
      unsaved_changes: unsaved,
    };
  },

  // Closes the submit windows open in this process without opening another.
  async submitClose() {
    return { closed: await closeWindows(openWindows(SUBMIT_WINDOW)) };
  },

  // The toolbar's 特效检测 button (PerfTestButton) only opens this window; its page uploads the package
  // and runs the cloud check, then reports a status code back through getPerfTestStatus. Once the code
  // arrives the page's details are read and the window is closed; when they cannot be read the window is
  // left open for the user. One left by an earlier call (e.g. still running at its timeout) is closed first.
  effectCheck(args) {
    return this.withQuietWindows(() => this.runEffectCheck(args));
  },

  async runEffectCheck({ timeout_ms = 300000 } = {}) {
    this.ensureCompatible('check');
    activeProject(this);
    const closed_previous = await closeWindows(openWindows(PERF_WINDOW));
    const bus = this.mod(M.events).BusinessEventManager.TypeGuard();
    const result = nextEvent(bus, 'getPerfTestStatus', timeout_ms, () => null);
    const api = this.mod(M.orionui).ExtensionManager.host.getAPI(this.mod(M.perfTest).PerfTestAPIKey);
    const win = await windowOpenedBy(PERF_WINDOW, () => api.showWindow());
    if (!win) throw Error(`PERF_WINDOW_NOT_FOUND: 特效检测 opened no ${PERF_WINDOW} window; the editor changed`);
    const hit = await result;
    if (!hit) return { finished: false, result: 'timeout', closed_previous, note: 'the 特效检测 window is left open with the check running; the next effect_check closes it' };
    const code = hit.args[0];
    const out = { finished: true, status_code: code, result: PERF_STATUS[code] || 'unknown', closed_previous };
    let details;
    try {
      details = await perfPageBridge(win)({ wait_ms: PAGE_TIMING.stepMs });
    } catch (e) {
      return { ...out, window_closed: false, details_error: `${e.message}; the 特效检测 window is left open to read there` };
    }
    await closeWindows([win]);
    return { ...out, ...details, window_closed: true };
  },

  // Same entry as the toolbar's 提交特效 button: the editor runs its own pre-checks and opens the submit
  // window, after any submit window still open (from an earlier call) is closed. The window's page is then
  // filled in step by step and left on its 提交审核 step; every value is read back from the page, and
  // anything the page refused or changed fails the call with the window open. The window stays minimized
  // (see quiet.cjs) for submitConfirm, or for the user to bring it up from the Dock and press 提交审核.
  submitPrepare(args) {
    return this.withQuietWindows(() => this.runSubmitPrepare(args));
  },

  async runSubmitPrepare({ name, trigger_hint, camera, inspiration, task, task_track, pick_nomination, pick_types, pick_highlight } = {}) {
    this.ensureCompatible('submit');
    if (typeof name !== 'string' || !name) throw Error('INVALID_NAME: pass the effect name');
    if (camera !== undefined && !Object.prototype.hasOwnProperty.call(CAMERA, camera)) throw Error(`INVALID_CAMERA: ${camera}; valid: ${Object.keys(CAMERA).join(', ')}`);
    if (task_track !== undefined && task === undefined) throw Error('INVALID_TASK: task_track needs task');
    if (pick_nomination !== undefined && typeof pick_nomination !== 'boolean') throw Error('INVALID_PICK_NOMINATION: pass true or false');
    if (pick_types !== undefined && (!Array.isArray(pick_types) || !pick_types.length || pick_types.some((t) => typeof t !== 'string' || !t.trim()))) {
      throw Error('INVALID_PICK_TYPES: pass a non-empty array of 提报类型 display labels');
    }
    if (pick_types !== undefined && pick_nomination === false) throw Error('INVALID_PICK_TYPES: pick_types cannot be set with pick_nomination=false');
    if (pick_highlight !== undefined && typeof pick_highlight !== 'string') throw Error('INVALID_PICK_HIGHLIGHT: pass the 亮点 text');
    if (pick_highlight !== undefined && pick_nomination === false) throw Error('INVALID_PICK_HIGHLIGHT: pick_highlight cannot be set with pick_nomination=false');
    const closed_previous = await closeWindows(openWindows(SUBMIT_WINDOW));
    const check = await this.submitChecks();
    if (!check.ok) return { opened: false, check, closed_previous };
    const win = await openSubmitWindow(this);
    if (!win) return { opened: false, check, closed_previous, note: 'the submit window did not open; the editor shows the reason (e.g. login, size limit) in a toast or dialog' };
    const run = submitPageBridge(win);
    try {
      Object.assign(check, await preparedProjectPackage(win, Date.now() + PAGE_TIMING.readyMs, PAGE_TIMING.pollMs));
      const issue = projectSizeIssue(check);
      if (issue) {
        check.ok = false;
        check.issues.push(issue);
        await closeWindows([win]);
        return { opened: false, check, closed_previous };
      }
      return { opened: true, check, closed_previous, ...(await fillSubmitPage(run, { name, trigger_hint, camera: camera && CAMERA[camera], inspiration, task, task_track, pick_nomination, pick_types, pick_highlight })) };
    } catch (e) {
      if (e.message.startsWith('PROJECT_EXPORT_FAILED:')) {
        await closeWindows([win]);
        throw Error(`${e.message} (the submit window was closed; nothing was submitted)`);
      }
      const action = e.message.startsWith('SUBMIT_OPTION_NOT_FOUND: 任务绑定') ? 'diagnose' : 'state';
      const details = e.message.startsWith('SUBMIT_PAGE_NOT_READY:') ? '' : await run({ action, wait_ms: PAGE_TIMING.stepMs }, PAGE_TIMING.stepMs + PAGE_TIMING.pollMs * 10)
        .then((state) => `; page state ${JSON.stringify(state)}`, (error) => `; page diagnostics unavailable: ${error.message}`);
      throw Error(`${e.message}${details} (the submit window is left open)`);
    }
  },

  // Presses 提交审核 in the submit window submit_prepare left open, which sends the effect to review.
  // `name` must match the window's summary, so a window filled for something else is not submitted.
  // Nothing is pressed while the page's checks run or fail, or while the account already has a live
  // effect of that name. A submission the page does not confirm can still have gone through (seen live
  // on 2026-11-14: the page stopped submitting without a result, and the effect was already in review),
  // so it is looked up among the account's effects before it is reported unconfirmed, and never pressed
  // a second time here.
  submitConfirm(args) {
    return this.withQuietWindows(() => this.runSubmitConfirm(args));
  },

  async runSubmitConfirm({ name } = {}) {
    this.ensureCompatible('submit');
    if (typeof name !== 'string' || !name) throw Error('INVALID_NAME: pass the effect name the submit window was filled with');
    const wins = openWindows(SUBMIT_WINDOW);
    if (!wins.length) throw Error('SUBMIT_WINDOW_NOT_OPEN: no submit window is open; fill one with submit_prepare first');
    if (wins.length > 1) throw Error(`SUBMIT_WINDOW_AMBIGUOUS: ${wins.length} submit windows are open; run submit_prepare again, which leaves one`);
    const win = wins[0];
    const run = submitPageBridge(win);
    const deadline = Date.now() + PAGE_TIMING.resultMs + PAGE_TIMING.verifyMs;
    const review = await run({ action: 'review' });
    if (!review.checks.length) throw Error('SUBMIT_PAGE_CHANGED: no review checks were found; nothing was pressed');
    const projectError = projectPageError(review);
    if (projectError) throw Error(`PROJECT_PACKAGE_TOO_LARGE: ${projectError}`);
    if (review.name !== name) throw Error(`SUBMIT_NAME_MISMATCH: the submit window is filled for 「${review.name}」, not 「${name}」`);
    if (review.checks.some(checkPending)) throw Error('SUBMIT_CHECKS_RUNNING: the page checks are not finished; nothing was pressed, wait for them before confirming');
    const failing = review.checks.filter((c) => !checkPassed(c));
    if (failing.length) throw Error(`SUBMIT_CHECKS_FAILED: ${failing.join(' | ')}; fix the effect and run submit_prepare again`);
    const source = await preparedProjectPackage(win, Math.min(deadline, Date.now() + PAGE_TIMING.readyMs), PAGE_TIMING.pollMs);
    const sourceIssue = projectSizeIssue(source);
    if (sourceIssue) throw Error(sourceIssue);
    let before;
    try {
      before = await recentEffects(this, deadline - PAGE_TIMING.verifyMs);
    } catch (e) {
      throw Error(`SUBMIT_LOOKUP_FAILED: the account's effects could not be read to rule out submitting 「${name}」 twice (${e.message}); nothing was pressed, call submit_confirm again`);
    }
    const prior = findLiveEffect(before, name);
    if (prior) {
      throw Error(`SUBMIT_ALREADY_SUBMITTED: the account already has 「${name}」 (effect ${prior.effect_id}, ${prior.status_text || prior.status}, created ${prior.created_at}); nothing was pressed, close the window with submit_close`);
    }
    if (Date.now() >= deadline - PAGE_TIMING.verifyMs) throw Error('SUBMIT_DEADLINE_EXCEEDED: pre-submit checks used the call budget; nothing was pressed');
    let ticked = null;
    let out;
    try {
      ({ ticked } = await run({ action: 'confirm', settle_ms: PAGE_TIMING.settleMs }));
      out = await submitOutcome(run, win, deadline - PAGE_TIMING.verifyMs);
    } catch (e) {
      // A lost bridge reply does not establish whether the press happened. Only reconcile; never press again.
      out = { bridge_error: e.message, toasts: [] };
    }
    let effectId = reportedEffectId(out);
    let confirmationSource = effectId ? 'bridge' : out.submitted ? 'success_page' : null;
    let pageProblem = unconfirmed(out);
    let verification;
    if (pageProblem?.startsWith('PROJECT_PACKAGE_TOO_LARGE:')) throw Error(`${pageProblem} (the submit window is left open)`);
    if (pageProblem) pageProblem += quote(out.toasts || []);
    if (!effectId) {
      verification = await verifySubmission(this, name, new Set(before.map((effect) => String(effect.effect_id))), Math.min(deadline, Date.now() + PAGE_TIMING.verifyMs));
      if (verification.found) {
        effectId = String(verification.found.effect_id);
        confirmationSource = 'account_list';
      } else if (pageProblem) {
        const lookup = verification.error ? `; reading the account's effects to see whether it went through anyway failed (${verification.error})` : '';
        throw Error(`${pageProblem}${lookup}; the account's newest ${RECENT_EFFECTS} effects have no new 「${name}」 after ${verification.attempts} read-only checks, but it may still show up, so call pipeline_refresh and look at pipeline_works before submitting again (the submit window is left open)`);
      }
    }
    let closed = true;
    let close_error;
    try {
      await closeWindows([win]);
    } catch (e) {
      closed = false;
      close_error = e.message;
    }
    return {
      submitted: true,
      effect_id: effectId,
      confirmation_source: confirmationSource,
      name: review.name,
      trigger_hint: review.trigger_hint,
      agreement_ticked: ticked,
      success_text: out.success_text,
      needs_real_name: out.needs_real_name,
      window_closed: closed,
      ...(pageProblem ? { page_problem: pageProblem } : {}),
      ...(verification ? { confirmation: { attempts: verification.attempts, waited_ms: verification.waited_ms, ...(verification.error ? { lookup_error: verification.error } : {}) } } : {}),
      ...(close_error ? { close_error } : {}),
    };
  },

  // What the toolbar's 手机预览 popup does (MobilePreviewPopupContent): register the SDK version
  // mapping, export a preview package, upload it, and turn `data` of a code-0 answer into the QR text
  // the Douyin app scans. The package is uploaded to Douyin's preview service.
  async mobilePreview() {
    this.ensureCompatible('mobile');
    const project = activeProject(this);
    const helper = this.mod(M.mobilePreview);
    await helper.getCookie();
    this.mod(M.bizUtils).ExportEffectPackageUtils.registerSDKVersionMapping();
    const dir = scratchDir(this, 'preview');
    let res;
    let pkg;
    try {
      pkg = await exportEffectPackage(this, dir, 'preview');
      res = await helper.requestMobilePreviewURL(pkg.packagePath);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (!res || res.statusCode !== 200) throw Error(`MOBILE_PREVIEW_HTTP_${res && res.statusCode}`);
    const body = JSON.parse(res.body);
    if (body.code === MODERATION_FAILED) throw Error(`MOBILE_PREVIEW_MODERATION_FAILED: ${body.message || ''}`);
    if (body.code !== 0 || !body.data) throw Error(`MOBILE_PREVIEW_FAILED: code=${body.code} message=${body.message || ''}`);
    return { project_path: project.path, qr_text: JSON.stringify(body.data), expires_in_sec: body.data.ttl ?? null, package_bytes: pkg.size };
  },
};

const METHODS = {
  icon_set: 'iconSet',
  icon_open: 'iconOpen',
  effect_check: 'effectCheck',
  submit_prepare: 'submitPrepare',
  submit_confirm: 'submitConfirm',
  submit_close: 'submitClose',
  mobile_preview: 'mobilePreview',
};

module.exports = { methods, METHODS, ICON_TYPES, PERF_STATUS, PAGE_TIMING };
