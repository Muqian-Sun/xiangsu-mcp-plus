// Local side of the works tools: reference copies, a file inventory an agent can read from, and a
// registry of everything downloaded so it can be deleted again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import platform from './platform/shared.mjs';

// Editor cache, regenerated on open and useless as a reference.
const SKIP_DIRS = new Set(['Library']);
const MAX_FILES = 500;
// What studying a work reads: the project file, the scenes and the author's scripts. A work lists
// hundreds of textures and models besides (500 entries, 69 KB, in the trial), which only the counts
// stand for; the scripts inside official packages (_DynamicAsset, 脸蛋天才's algorithm and the like)
// are the same in every work that uses them.
const isKeyFile = (rel) => {
  if (rel.split(path.sep).includes('_DynamicAsset')) return false;
  return rel === 'effect.dyehpj' || /\.scene(\.extra)?$/.test(rel) || rel.startsWith(`Graph${path.sep}`) || /\.(js|ts)$/.test(rel);
};
// Picked, not measured: long enough to study a work within a working day, short enough that other
// people's projects do not pile up. works_cleanup deletes earlier.
export const DOWNLOAD_TTL_MS = 24 * 60 * 60 * 1000;

// Resolves symlinks through the nearest existing ancestor, so a path that is gone (or not yet there)
// still compares equal to its live siblings (/tmp vs /private/tmp on macOS).
const real = (p) => {
  const abs = path.resolve(p);
  try {
    return platform.pathIdentity(fs.realpathSync(abs));
  } catch (_) {
    const parent = path.dirname(abs);
    return platform.pathIdentity(parent === abs ? abs : path.join(real(parent), path.basename(abs)));
  }
};
const inside = (child, parent) => {
  const c = real(child);
  const p = real(parent);
  return c === p || c.startsWith(p + path.sep);
};

// The editor unzips every work into ProjectCreatedTmp/CreatedFromTemplate/<guid>/<name>; the guid
// folder is ours alone. Anywhere else only the project folder itself is claimed.
export function editorRoot(projectPath) {
  const guid = path.dirname(projectPath);
  return path.basename(path.dirname(guid)) === 'CreatedFromTemplate' ? guid : projectPath;
}

export class Downloads {
  constructor({ stateDir = process.env.XIANGSU_MCP_PLUS_STATE || path.join(os.homedir(), '.xiangsu-mcp-plus'), now = Date.now } = {}) {
    this.file = path.join(stateDir, 'works-downloads.json');
    this.now = now;
  }

  list() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  write(entries) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(entries, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  record(entry) {
    this.write([...this.list().filter((e) => e.path !== entry.path), { ...entry, created_at: this.now() }]);
  }

  // Deletes recorded downloads (all, the ones containing the given paths, or those older than
  // olderThanMs), keeping any that an editor window has open. A path inside no recorded download is
  // refused, never deleted.
  cleanup({ paths, olderThanMs, openPaths = [] } = {}) {
    const entries = this.list();
    if (paths) {
      const unknown = paths.filter((p) => !entries.some((e) => inside(p, e.path)));
      if (unknown.length) throw Error(`NOT_A_DOWNLOAD: ${unknown.join(' | ')}; only paths returned by works_download / works_open can be deleted`);
    }
    const chosen = (e) => (paths ? paths.some((p) => inside(p, e.path)) : olderThanMs === undefined || this.now() - e.created_at >= olderThanMs);
    const out = { deleted: [], kept_open: [], already_gone: [] };
    const keep = [];
    for (const e of entries) {
      if (!chosen(e)) keep.push(e);
      else if (!fs.existsSync(e.path)) out.already_gone.push(e.path);
      else if (openPaths.some((o) => o && inside(o, e.path))) {
        out.kept_open.push(e.path);
        keep.push(e);
      } else {
        fs.rmSync(e.path, { recursive: true, force: true });
        out.deleted.push(e.path);
      }
    }
    this.write(keep);
    return out;
  }
}

export function checkTarget(dest) {
  if (!path.isAbsolute(dest)) throw Error(`INVALID_PATH: dest must be absolute: ${dest}`);
  if (fs.existsSync(dest) && (!fs.statSync(dest).isDirectory() || fs.readdirSync(dest).length)) throw Error(`TARGET_NOT_EMPTY: ${dest}`);
  return path.resolve(dest);
}

// A copy that fails midway is removed only when this call created the folder.
export function copyProject(src, dest) {
  const abs = checkTarget(dest);
  const existed = fs.existsSync(abs);
  try {
    fs.cpSync(src, abs, { recursive: true, filter: (from) => !SKIP_DIRS.has(path.relative(src, from).split(path.sep)[0]) });
  } catch (e) {
    if (!existed) fs.rmSync(abs, { recursive: true, force: true });
    throw e;
  }
  return abs;
}

export function outlineProject(root) {
  const files = [];
  const byExt = {};
  let bytes = 0;
  let count = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full);
      if (e.isDirectory()) {
        if (!(dir === root && SKIP_DIRS.has(e.name))) walk(full);
      } else if (e.isFile()) {
        const size = fs.statSync(full).size;
        const ext = path.extname(e.name).toLowerCase() || '(none)';
        byExt[ext] = (byExt[ext] || 0) + 1;
        bytes += size;
        if (isKeyFile(rel)) files.push({ path: rel, size });
        count++;
      }
    }
  };
  walk(root);
  return { file_count: count, total_bytes: bytes, by_extension: byExt, key_files: files.slice(0, MAX_FILES), key_files_truncated: files.length > MAX_FILES };
}
