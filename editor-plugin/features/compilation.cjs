'use strict';
const fs = require('fs');
const path = require('path');
const { M } = require('./common.cjs');

// Native McpOtscCheckRuntime defaults to 60 seconds. Use that same per-target budget for the report.
const DEFAULT_TIMEOUT_MS = 60000;
const KINDS = ['typescript', 'material', 'vfx'];

function projectFile(root, name) {
  const file = fs.realpathSync(path.resolve(root, name));
  const rel = path.relative(root, file);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw Error('TARGET_OUTSIDE_PROJECT');
  return file;
}

const methods = {
  async compilationCheck({ targets, timeout_ms = DEFAULT_TIMEOUT_MS } = {}) {
    if (!Array.isArray(targets) || !targets.length || targets.some(t => !t || !KINDS.includes(t.kind))) throw Error('INVALID_COMPILE_TARGETS');
    if (!Number.isSafeInteger(timeout_ms) || timeout_ms <= 0) throw Error('INVALID_TIMEOUT_MS');
    this.ensureCompatible('compilation', 'context');
    const EF = this.mod(M.ef), project = EF.Project.getCurrent();
    if (!project?.path) throw Error('NO_ACTIVE_PROJECT');
    const originalPath = project.path, root = fs.realpathSync(originalPath);
    const sameProject = () => EF.Project.getCurrent() === project && project.path === originalPath;
    const results = [];
    let interrupted = false;
    for (const [target_index, target] of targets.entries()) {
      const entry = { target_index, target, passed: false };
      results.push(entry);
      if (interrupted || !sameProject()) {
        interrupted = true;
        Object.assign(entry, { state: 'not_run', error: 'PROJECT_CONTEXT_CHANGED' });
        continue;
      }
      try {
        this.ensureCompatible('compilation', target.kind);
        const script = target.kind === 'typescript';
        const requested = script ? target.tsconfig_path ?? 'tsconfig.json' : target.asset_path;
        if (typeof requested !== 'string' || !requested.trim()) throw Error('TARGET_PATH_REQUIRED');
        const file = projectFile(root, requested);
        entry.path = path.relative(root, file).split(path.sep).join('/');
        if (!script && path.extname(file).toLowerCase() !== (target.kind === 'material' ? '.omtl' : '.vfxsrc')) throw Error('TARGET_KIND_MISMATCH');
        const bridge = script ? null : this.mod(M.compilationBridge);
        const expected = script ? null : bridge.readResourceSourceHash(file);
        if (!script && (typeof expected !== 'string' || !expected)) throw Error('SOURCE_HASH_UNAVAILABLE');
        if (!script) entry.expected_source_hash = expected;
        entry.native = await this.mod(M.commands).CommandExecutor.executeCommand(
          script ? 'RunOtscCheck' : 'WaitForResourceCompilation',
          script
            ? { project_path: root, tsconfig_path: file, build: true, no_emit: true, incremental: false, pretty: false, timeout_ms }
            : { assetPath: file, sourceHash: expected, timeoutMs: timeout_ms },
        );
        if (!sameProject()) {
          interrupted = true;
          throw Error('PROJECT_CONTEXT_CHANGED');
        }
        const data = entry.native?.data;
        if (data?.error && (!Array.isArray(data.error) || data.error.length)) throw Error(`NATIVE_COMMAND_FAILED: ${JSON.stringify(data.error)}`);
        const output = data?.output;
        if (!output || typeof output !== 'object') throw Error('INVALID_COMPILE_RESPONSE');
        if (script) {
          if (output.project_path !== root || output.tsconfig_abs !== file) throw Error('COMPILE_TARGET_MISMATCH');
          entry.passed = output.success === true && output.exit_code === 0 && output.timed_out === false && !output.error;
          entry.state = entry.passed ? 'succeeded' : output.timed_out ? 'timed_out' : 'failed';
          if (output.truncated) entry.note = 'Native OTSC output was truncated; inspect native.data.output.truncated and increase its output limit with run_otsc_check if more output is needed.';
        } else {
          entry.source_hash_after = bridge.readResourceSourceHash(file);
          if (entry.source_hash_after !== expected || output.sourceHash !== expected) throw Error('COMPILE_SOURCE_CHANGED_OR_MISMATCHED');
          entry.passed = output.found === true && output.timedOut === false && output.state === 'succeeded';
          entry.state = entry.passed ? 'succeeded' : output.timedOut ? 'timed_out' : 'failed';
        }
      } catch (e) {
        entry.passed = false;
        entry.state = 'error';
        entry.error = e.message;
        if (!sameProject()) interrupted = true;
      }
    }
    const passed = results.filter(r => r.passed).length;
    const not_run = results.filter(r => r.state === 'not_run').length;
    return { success: passed === results.length, project_path: root, timeout_ms, summary: { total: results.length, passed, failed: results.length - passed - not_run, not_run }, results };
  },
};

module.exports = { methods, METHODS: { compile_check: 'compilationCheck' }, DEFAULT_TIMEOUT_MS };
