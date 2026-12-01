'use strict';
const fs = require('fs');
const { M } = require('./common.cjs');

// HostSceneQuery.readLayoutSnapshot uses this native 9.9.1 coordinate canvas.
const CANVAS = { x: 360, y: 640, width: 720, height: 1280 };
const finite = (obj, keys) => obj && keys.every(key => Number.isFinite(obj[key]));
const rect = value => finite(value, ['x', 'y', 'width', 'height']) && value.width >= 0 && value.height >= 0;
const identity = (value, guid) => typeof value?.guid === 'string' && value.guid.toLowerCase() === guid.toLowerCase();

function overflow(child, parent) {
  return {
    left: Math.max(0, parent.x - parent.width / 2 - (child.x - child.width / 2)),
    top: Math.max(0, parent.y - parent.height / 2 - (child.y - child.height / 2)),
    right: Math.max(0, child.x + child.width / 2 - (parent.x + parent.width / 2)),
    bottom: Math.max(0, child.y + child.height / 2 - (parent.y + parent.height / 2)),
  };
}

const methods = {
  // managedScene validates explicit labels and raw GUIDs before delegating here. This path never
  // adopts objects, edits properties or writes the managed mapping.
  async sceneLayout({ objects, expected_project_path }) {
    const EF = this.mod(M.ef), project = EF.Project.getCurrent();
    if (!project?.path) throw Error('NO_ACTIVE_PROJECT');
    const projectPath = project.path;
    if (expected_project_path !== undefined && fs.realpathSync(expected_project_path) !== fs.realpathSync(projectPath)) throw Error('PROJECT_CONTEXT_CHANGED: requested project does not match this window');
    const sameProject = () => EF.Project.getCurrent() === project && project.path === projectPath;
    const results = [];
    let interrupted = false;
    for (const [target_index, obj] of objects.entries()) {
      const entry = { target_index, object_id: obj.object_id, guid: obj.guid, success: false, errors: [] };
      results.push(entry);
      if (interrupted || !sameProject()) {
        interrupted = true;
        entry.status = 'not_run';
        entry.errors.push({ operation: 'context', message: 'PROJECT_CONTEXT_CHANGED' });
        continue;
      }
      const read = async (operation, command, validate) => {
        let native;
        try {
          if (!sameProject()) throw Error('PROJECT_CONTEXT_CHANGED');
          native = await this.mod(M.commands).CommandExecutor.executeCommand(command, { guid: obj.guid });
          if (!sameProject()) throw Error('PROJECT_CONTEXT_CHANGED');
          const error = native?.data?.error;
          if (error && (!Array.isArray(error) || error.length)) throw Error(`LAYOUT_COMMAND_FAILED: ${JSON.stringify(error)}`);
          const value = native?.data?.output;
          if (!identity(value, obj.guid) || !validate(value)) throw Error(`INVALID_LAYOUT_RESPONSE: ${operation}`);
          return value;
        } catch (e) {
          entry.errors.push({ operation, message: e.message, ...(native === undefined ? {} : { native }) });
          if (!sameProject()) interrupted = true;
          return null;
        }
      };
      const snapshot = await read('snapshot', 'GetLayoutSnapshot', s =>
        rect(s.rect) && rect(s.parent_rect) && finite(s.parent_scale, ['x', 'y']) && finite(s.scale, ['x', 'y']) &&
        finite(s.pivot, ['x', 'y']) && finite(s.anchors, ['x', 'y', 'z', 'w']) && Array.isArray(s.dependencies) && typeof s.component_guid === 'string' && !!s.component_guid);
      if (snapshot) {
        entry.snapshot = snapshot;
        entry.overflow_pixels = { parent: overflow(snapshot.rect, snapshot.parent_rect), canvas: overflow(snapshot.rect, CANVAS) };
      }
      if (!interrupted) {
        const dependencies = await read('dependencies', 'GetLayoutDependencies', d => Array.isArray(d.dependencies));
        if (dependencies) entry.direct_dependencies = dependencies;
      }
      entry.success = entry.errors.length === 0;
      entry.status = interrupted ? 'context_changed' : entry.success ? 'measured' : 'unavailable';
    }
    const measured = results.filter(r => r.success).length;
    const not_run = results.filter(r => r.status === 'not_run').length;
    return { success: measured === results.length, project_path: projectPath, canvas: { ...CANVAS }, summary: { total: results.length, measured, failed: results.length - measured - not_run, not_run }, results };
  },
};

module.exports = { methods, METHODS: {} };
