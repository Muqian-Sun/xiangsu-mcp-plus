'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { M } = require('./common.cjs');

const ACTIVE = Symbol.for('xiangsu-mcp-plus.playthrough-test');
const ACTIONS = ['wait', 'touch', 'touch_down', 'touch_up', 'drag', 'audio', 'human_action'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const methods = {
  async playthroughRun({ steps, expected_project_path, timeout_ms = 60000, max_logs = 500, max_log_chars = 1000000 } = {}) {
    if (!Array.isArray(steps) || !steps.length || steps.some(s => !s?.id || !ACTIONS.includes(s.action?.kind))) throw Error('INVALID_PLAYTHROUGH_STEPS');
    if (![timeout_ms, max_logs, max_log_chars].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('INVALID_PLAYTHROUGH_LIMITS');
    this.ensureCompatible('playthrough', 'run');
    this.ensureCompatible('playthrough', 'logs');
    this.ensureCompatible('preview');
    this.ensureCompatible('previewReset');
    const EF = this.mod(M.ef), project = EF.Project.getCurrent();
    if (!project?.path) throw Error('NO_ACTIVE_PROJECT');
    const projectPath = project.path;
    if (expected_project_path !== undefined && fs.realpathSync(expected_project_path) !== fs.realpathSync(projectPath)) throw Error('PROJECT_CONTEXT_CHANGED');
    const sameProject = () => EF.Project.getCurrent() === project && project.path === projectPath;
    const P = this.mod(M.preview), pm = P.PreviewManager.getInstance();
    const RS = this.mod(M.playthroughRuntime);
    if (!pm.isPreviewServiceInit || pm.playingState === P.PreviewStreamState.NoInput) throw Error('PREVIEW_NOT_READY');
    if (pm.isRecording() || globalThis[ACTIVE] || RS.isAgentPlaythroughRuntimeSessionActive()) throw Error('PLAYTHROUGH_BUSY');
    for (const kind of new Set(steps.map(s => s.action.kind))) this.ensureCompatible('playthrough', kind);
    const id = crypto.randomUUID(), originalState = pm.playingState;
    const manager = this.ehManager();
    const input = new (this.mod(M.humanActionService).AgentHumanActionService)();
    const reload = async () => { if (!sameProject()) throw Error('PROJECT_CONTEXT_CHANGED'); pm.resume(); return this.previewCommand().reloadSticker(); };
    const controller = new (this.mod(M.playthroughController).AgentPlaythroughSessionController)(input, reload);
    const audio = steps.some(s => s.action.kind === 'audio') ? new (this.mod(M.playAudio).AgentPlayAudioInputService)() : null;
    const logs = [], results = [], cleanup = { success: true, errors: [] };
    const capture = { overflow: 0, errors: [], chars: 0 };
    let armed = false, unsubscribe, began = false, touchAttempted = false, audioAttempted = false;
    let pointer = { x: 0.5, y: 0.5 }, deadline;
    globalThis[ACTIVE] = id;
    const check = () => {
      if (!sameProject()) throw Error('PROJECT_CONTEXT_CHANGED');
      if (deadline !== undefined && Date.now() >= deadline) throw Error('PLAYTHROUGH_TIMEOUT');
    };
    const wait = async ms => {
      check();
      await sleep(Math.min(ms, deadline === undefined ? ms : Math.max(0, deadline - Date.now())));
      check();
    };
    const freshFrames = async () => {
      check();
      const bus = this.mod(M.events).BusinessEventManager.TypeGuard();
      let timer, count = 0;
      const timeout = Math.min(5000, Math.max(1, deadline - Date.now())); // Existing preview frame timeout.
      let onFrame;
      try {
        await new Promise((resolve, reject) => {
          onFrame = () => { if (++count >= 2) resolve(); }; // Existing preview freshness rule.
          bus.on('PreviewTextureUpdated', onFrame);
          timer = setTimeout(() => reject(Error('NO_FRESH_PREVIEW_FRAME')), timeout);
        });
      } finally {
        clearTimeout(timer);
        bus.off('PreviewTextureUpdated', onFrame);
      }
      check();
    };
    const collect = log => {
      if (!armed) return; // registerCallback synchronously replays its cache.
      try {
        const command = this.mod(M.commands).CommandExecutor.getCommand('GetConsoleLogs');
        if (!command.isScriptRelevantLog(log)) return;
        if (typeof log.content !== 'string' || !Number.isFinite(new Date(log.time).getTime())) throw Error('INVALID_SCRIPT_LOG');
        const level_name = this.mod(M.orionui).LogLevel[log.level];
        if (!['trace', 'debug', 'info', 'warn', 'error'].includes(level_name)) throw Error('INVALID_SCRIPT_LOG_LEVEL');
        if (logs.length >= max_logs || capture.chars + log.content.length > max_log_chars) { capture.overflow++; return; }
        capture.chars += log.content.length;
        // Renderer log timestamps can be rounded to whole seconds. Subscription delivery, not a
        // millisecond timestamp comparison, defines the capture window; cache replay is disarmed.
        logs.push({ ...log, time: new Date(log.time).toISOString(), received_at: new Date().toISOString(), level_name });
      } catch (e) { capture.errors.push(e.message); }
    };
    try {
      unsubscribe = this.mod(M.businessLog).logService.registerCallback(collect);
      if (typeof unsubscribe !== 'function') throw Error('LOG_UNSUBSCRIBE_UNAVAILABLE');
      armed = true;
      pm.resume();
      const started = await controller.beginSession(id);
      began = started?.started === true;
      if (!began) throw Error('PLAYTHROUGH_SESSION_NOT_STARTED');
      await this.previewReset();
      check();
      const startup_log_count = logs.length;
      deadline = Date.now() + timeout_ms;
      for (const [step_index, step] of steps.entries()) {
        const row = { id: step.id, step_index, status: 'running' };
        results.push(row);
        const logStart = logs.length;
        try {
          check();
          pm.resume();
          const a = step.action;
          let audioExpiresAt;
          if (a.kind === 'wait') await wait(a.duration_ms);
          else if (['touch', 'touch_down', 'touch_up'].includes(a.kind)) {
            pointer = { x: a.x, y: a.y };
            touchAttempted = true;
            const method = { touch: 'previewTouch', touch_down: 'previewTouchDown', touch_up: 'previewTouchUp' }[a.kind];
            row.action_result = await manager[method](a.x, a.y);
          } else if (a.kind === 'drag') {
            touchAttempted = true;
            pointer = { x: a.x2, y: a.y2 };
            row.action_result = await manager.previewDrag(a.x1, a.y1, a.x2, a.y2, a.segments, a.duration_ms);
          } else if (a.kind === 'audio') {
            audioAttempted = true;
            const raw = { ...(a.input.volume !== undefined ? { volume: a.input.volume } : {}), ...(a.input.pitch_hz !== undefined ? { pitchHz: a.input.pitch_hz } : {}), ...(a.input.keywords ? { keywordEvent: { type: 'hit', keywords: a.input.keywords } } : {}), ...(a.input.keyword_miss ? { keywordEvent: { type: 'miss' } } : {}) };
            row.action_result = audio.setPlayAudioInput(id, raw, a.duration_ms);
            audioExpiresAt = Date.now() + a.duration_ms;
          } else if (a.kind === 'human_action') {
            const file = fs.realpathSync(a.file_path), ext = path.extname(file).toLowerCase();
            if (!['.mp4', '.mov', '.m4v', '.hevc'].includes(ext) || !fs.statSync(file).isFile()) throw Error('INVALID_PLAY_MATERIAL_FILE');
            const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
            const cache = path.join(EF.Resource.EditorFoundation.env.getSharedResourcesPath(), 'AgentPlayMaterials');
            fs.mkdirSync(cache, { recursive: true });
            const cached = path.join(cache, `sha256-${hash}${ext}`); // Native PreparePlayMaterial naming contract.
            if (!fs.existsSync(cached)) fs.copyFileSync(file, cached);
            await manager.pausePreview();
            row.action_result = await input.switchHumanAction(id, a.action_id || hash, cached, a.input_type);
            pm.resume();
          }
          check();
          if (row.action_result?.success === false) throw Error(`PLAYTHROUGH_ACTION_FAILED: ${JSON.stringify(row.action_result)}`);
          if (step.wait_ms) await wait(step.wait_ms);
          await freshFrames();
          row.frame = await this.previewFrame();
          check();
          if (audioExpiresAt !== undefined && Date.now() >= audioExpiresAt) throw Error('AUDIO_INPUT_EXPIRED_BEFORE_CHECKPOINT');
          pm.pause();
          if (a.kind === 'audio') { audio.clearPlayAudioInput(); audioAttempted = false; }
          row.logs = logs.slice(logStart);
          row.status = 'executed';
        } catch (e) {
          row.status = 'error'; row.error = e.message; row.logs = logs.slice(logStart);
          for (const [offset, pending] of steps.slice(step_index + 1).entries()) results.push({ id: pending.id, step_index: step_index + 1 + offset, status: 'not_run', error: 'PREVIOUS_STEP_FAILED' });
          break;
        }
      }
      return { run_id: id, project_path: projectPath, startup_log_count, results, logs, capture, cleanup };
    } catch (e) {
      return { run_id: id, project_path: projectPath, error: e.message, results, logs, capture, cleanup };
    } finally {
      armed = false;
      const clean = async (operation, fn) => { try { await fn(); } catch (e) { cleanup.success = false; cleanup.errors.push({ operation, message: e.message }); } };
      if (unsubscribe) await clean('unsubscribe_logs', () => unsubscribe());
      if (sameProject()) {
        if (audioAttempted) await clean('clear_audio', () => audio.clearPlayAudioInput());
        if (touchAttempted) await clean('release_touch', () => manager.previewTouchUp(pointer.x, pointer.y));
        if (began) await clean('restore_input_session', async () => { const r = await controller.restoreSession(id); if (r?.restored !== true || RS.isAgentPlaythroughRuntimeSessionActive()) throw Error('PLAYTHROUGH_RESTORE_NOT_CONFIRMED'); });
        if (began && RS.isAgentPlaythroughRuntimeSessionActive()) await clean('clear_owned_runtime_flag', () => RS.deactivateAgentPlaythroughRuntimeSession(id, async () => {}));
        if (!RS.isAgentPlaythroughRuntimeSessionActive()) await clean('restore_playing_state', () => {
          if (originalState === P.PreviewStreamState.Paused) pm.pause();
          else if (originalState === P.PreviewStreamState.Stopped) pm.stop();
          else pm.resume();
        });
      } else {
        cleanup.success = false;
        cleanup.errors.push({ operation: 'restore', message: 'PROJECT_CONTEXT_CHANGED: input restoration skipped for the new project' });
        await clean('clear_owned_input_state', () => input.clearSession());
        if (began) await clean('clear_owned_runtime_flag', () => RS.deactivateAgentPlaythroughRuntimeSession(id, async () => {}));
      }
      if (globalThis[ACTIVE] === id) delete globalThis[ACTIVE];
    }
  },
};

module.exports = { methods, METHODS: { playthrough_run: 'playthroughRun' } };
