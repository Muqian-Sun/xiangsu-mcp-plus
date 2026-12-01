import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { z } from 'zod';
import { frameDiff } from './measure.mjs';

const coordinate = z.number().min(0).max(1);
const duration = z.number().int().min(0).max(30000);
const bounds = shape => z.strictObject(shape).refine(s => s.min !== undefined || s.max !== undefined, 'Supply min or max').refine(s => s.min === undefined || s.max === undefined || s.min <= s.max, 'min must not exceed max');
const level = z.enum(['trace', 'debug', 'info', 'warn', 'error']);
const region = z.strictObject({ x: coordinate, y: coordinate, width: z.number().positive().max(1), height: z.number().positive().max(1) }).refine(b => b.x + b.width <= 1 && b.y + b.height <= 1, 'Region must stay within frame');
export const playthroughCheck = z.union([
  bounds({ kind: z.literal('log'), match: z.enum(['exact', 'contains']), text: z.string().min(1), level: level.optional(), min: z.number().int().min(0).optional(), max: z.number().int().min(0).optional() }),
  z.strictObject({ kind: z.literal('json_log'), prefix: z.string().min(1), path: z.array(z.string().min(1)).min(1), equals: z.unknown() }),
  bounds({ kind: z.literal('frame_diff'), reference_step: z.string().min(1), metric: z.enum(['mean', 'max']), min: z.number().min(0).max(255).optional(), max: z.number().min(0).max(255).optional(), region: region.optional() }),
]);
const audio = z.strictObject({ volume: coordinate.optional(), pitch_hz: z.number().min(45).max(650).optional(), keywords: z.array(z.string().min(1)).min(1).optional(), keyword_miss: z.literal(true).optional() })
  .refine(a => Object.keys(a).length > 0, 'Audio input required').refine(a => !(a.keywords && a.keyword_miss), 'Hit and miss are mutually exclusive');
export const playthroughStep = z.strictObject({
  id: z.string().min(1),
  action: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('wait'), duration_ms: duration }),
    z.strictObject({ kind: z.enum(['touch', 'touch_down', 'touch_up']), x: coordinate, y: coordinate }),
    z.strictObject({ kind: z.literal('drag'), x1: coordinate, y1: coordinate, x2: coordinate, y2: coordinate, segments: z.number().int().positive(), duration_ms: z.number().int().positive().max(30000) }),
    z.strictObject({ kind: z.literal('audio'), input: audio, duration_ms: z.number().int().min(100).max(30000) }),
    z.strictObject({ kind: z.literal('human_action'), input_type: z.enum(['preview_face', 'preview_hand', 'preview_fullbody', 'preview_twoperson']), action_id: z.string().min(1).optional(), file_path: z.string().min(1) }),
  ]),
  wait_ms: duration.optional(),
  checks: z.array(playthroughCheck).optional(),
});

export function validatePlaythrough(steps, timeout_ms) {
  const seen = new Set(); let checks = 0, knownDuration = 0;
  for (const step of steps) {
    if (seen.has(step.id)) throw Error(`DUPLICATE_STEP_ID: ${step.id}`);
    for (const check of step.checks || []) {
      checks++;
      if (check.kind === 'frame_diff' && !seen.has(check.reference_step)) throw Error(`REFERENCE_STEP_MUST_PRECEDE: ${check.reference_step}`);
      if (check.kind === 'json_log' && !Object.hasOwn(check, 'equals')) throw Error('JSON_LOG_EXPECTED_VALUE_REQUIRED');
    }
    knownDuration += (['wait', 'drag'].includes(step.action.kind) ? step.action.duration_ms || 0 : 0) + (step.wait_ms || 0);
    if (step.action.kind === 'human_action') {
      const file = step.action.file_path;
      if (!path.isAbsolute(file) || !['.mp4', '.mov', '.m4v', '.hevc'].includes(path.extname(file).toLowerCase()) || !fs.statSync(file).isFile()) throw Error('INVALID_PLAY_MATERIAL_FILE');
    }
    seen.add(step.id);
  }
  if (!checks) throw Error('ASSERTIONS_REQUIRED: evidence collection alone is not a passed test');
  if (knownDuration >= timeout_ms) throw Error('PLAYTHROUGH_BUDGET_TOO_SMALL: leave time for frames and command acknowledgements');
}

async function pixels(file) {
  const image = await loadImage(file), canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: ctx.getImageData(0, 0, image.width, image.height).data };
}

export async function buildPlaythroughReport(plan, execution, { dir, allow_script_errors = false, decode = pixels } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const report = { success: false, run_id: execution?.run_id, project_path: execution?.project_path, results: [], errors: [], cleanup: execution?.cleanup };
  const frames = new Map(), decoded = new Map();
  if (!execution || typeof execution.run_id !== 'string' || !execution.run_id || typeof execution.project_path !== 'string' || !Array.isArray(execution.results) || !Array.isArray(execution.logs) || !Number.isSafeInteger(execution.capture?.overflow) || execution.capture.overflow < 0 || !Array.isArray(execution.capture.errors) || typeof execution.cleanup?.success !== 'boolean') {
    report.errors.push('INVALID_PLAYTHROUGH_RESPONSE');
  } else {
    if (execution.error) report.errors.push(execution.error);
    if (execution.cleanup.success !== true) report.errors.push('PLAYTHROUGH_CLEANUP_FAILED');
    if (execution.capture.overflow || execution.capture.errors?.length) report.errors.push('PLAYTHROUGH_LOG_CAPTURE_INCOMPLETE');
    if (!allow_script_errors && execution.logs.some(l => l.level_name === 'error')) report.errors.push('SCRIPT_ERRORS_OBSERVED');
    if (execution.results.length !== plan.length) report.errors.push('PLAYTHROUGH_STEP_COUNT_MISMATCH');
    for (const [index, step] of plan.entries()) {
      const native = execution.results[index];
      const row = { id: step.id, status: native?.status || 'not_run', checks: [] };
      report.results.push(row);
      if (!native || native.id !== step.id || native.step_index !== index) { row.error = 'PLAYTHROUGH_STEP_IDENTITY_MISMATCH'; continue; }
      if (native.status !== 'executed') { row.error = native.error || 'STEP_NOT_EXECUTED'; continue; }
      try {
        if (!Array.isArray(native.logs) || !native.frame || !['image/jpeg', 'image/png'].includes(native.frame.mimeType) || typeof native.frame.data !== 'string' || !native.frame.data) throw Error('INVALID_STEP_EVIDENCE');
        const file = path.join(dir, `step-${String(index + 1).padStart(2, '0')}.${native.frame.mimeType === 'image/png' ? 'png' : 'jpg'}`);
        fs.writeFileSync(file, Buffer.from(native.frame.data, 'base64'));
        row.frame_file = file;
        const image = await decode(file);
        if (!(image.width > 0 && image.height > 0 && image.data?.length === image.width * image.height * 4)) throw Error('INVALID_FRAME_PIXELS');
        decoded.set(step.id, image);
        row.frame_file = file; row.log_count = native.logs.length; frames.set(step.id, file);
        for (const check of step.checks || []) {
          const result = { kind: check.kind, passed: false };
          row.checks.push(result);
          try {
            if (check.kind === 'log') {
              const count = native.logs.filter(l => (!check.level || l.level_name === check.level) && typeof l.content === 'string' && (check.match === 'exact' ? l.content === check.text : l.content.includes(check.text))).length;
              result.actual = count;
              result.passed = (check.min === undefined || count >= check.min) && (check.max === undefined || count <= check.max);
            } else if (check.kind === 'json_log') {
              const selected = native.logs.filter(l => typeof l.content === 'string' && l.content.startsWith(check.prefix));
              if (!selected.length) throw Error('JSON_LOG_NOT_FOUND');
              const values = selected.map(l => {
                let value = JSON.parse(l.content.slice(check.prefix.length));
                for (const key of check.path) {
                  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw Error(`JSON_LOG_PATH_NOT_FOUND: ${key}`);
                  value = value[key];
                }
                return value;
              });
              result.actual = values.at(-1);
              result.passed = isDeepStrictEqual(result.actual, check.equals);
            } else if (check.kind === 'frame_diff') {
              const ref = frames.get(check.reference_step);
              if (!ref) throw Error('REFERENCE_FRAME_UNAVAILABLE');
              for (const name of [step.id, check.reference_step]) if (!decoded.has(name)) decoded.set(name, await decode(frames.get(name)));
              const diff = frameDiff(decoded.get(check.reference_step), decoded.get(step.id), check.region || { x: 0, y: 0, width: 1, height: 1 });
              result.actual = diff;
              result.passed = (check.min === undefined || diff[check.metric] >= check.min) && (check.max === undefined || diff[check.metric] <= check.max);
            } else throw Error('UNSUPPORTED_PLAYTHROUGH_ASSERTION');
          } catch (e) { result.error = e.message; }
        }
        row.passed = row.checks.every(c => c.passed);
      } catch (e) { row.error = e.message; }
    }
  }
  const checks = report.results.flatMap(r => r.checks);
  report.summary = { steps: plan.length, executed: report.results.filter(r => r.status === 'executed' && !r.error).length, checks: checks.length, passed: checks.filter(c => c.passed).length, failed: checks.filter(c => !c.passed).length };
  report.success = report.errors.length === 0 && report.summary.executed === plan.length && checks.length > 0 && checks.every(c => c.passed) && report.results.every(r => r.passed === true);
  const evidence = execution && Array.isArray(execution.results) ? { ...execution, results: execution.results.map((r, i) => { if (!r || typeof r !== 'object') return r; const { frame, ...rest } = r; return { ...rest, frame_file: report.results[i]?.frame_file }; }) } : execution;
  report.evidence_file = path.join(dir, 'evidence.json');
  report.report_file = path.join(dir, 'report.json');
  fs.writeFileSync(report.evidence_file, JSON.stringify(evidence ?? null, null, 2));
  fs.writeFileSync(report.report_file, JSON.stringify(report, null, 2));
  return report;
}
