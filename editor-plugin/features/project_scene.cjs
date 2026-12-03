'use strict';
const fs = require('fs');
const path = require('path');
const { M } = require('./common.cjs');

const RAW_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Resolve parent aliases even after prepare moved the old folder. Keep the final segment intact so
// the native lstat can still reject a project folder that is itself a symbolic link.
function projectFolder(folder) {
  const absolute = path.resolve(folder);
  return path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
}

function inspectProject(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw Error('INVALID_PATH: absolute project folder required');
  const info = JSON.parse(fs.readFileSync(path.join(folder, 'effect.dyehpj'), 'utf8'));
  if (typeof info.projectID !== 'string' || !info.projectID) throw Error('INVALID_PROJECT_ID: effect.dyehpj has no projectID');
  return { path: projectFolder(folder), name: info.name, project_id: info.projectID };
}

function receipt(value) {
  if (!value || typeof value.success !== 'boolean') throw Error('INVALID_NATIVE_RESPONSE: missing success boolean');
  return value;
}

function renameReceipt(value, operationId, stage) {
  if (!value || typeof value.success !== 'boolean') {
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    throw Error(`INVALID_NATIVE_RESPONSE(${stage}): missing success boolean; received ${type}`);
  }
  if (value.operationId !== operationId || !['prepared', 'committed', 'rolled_back', 'not_found'].includes(value.state)) {
    throw Error(`INVALID_RENAME_RESPONSE(${stage}): operation identity or state mismatch`);
  }
  return value;
}

function explicitObjects(objects) {
  if (!Array.isArray(objects) || !objects.length || objects.some(o => !o || typeof o.object_id !== 'string' || !o.object_id.trim() || !RAW_GUID.test(o.guid || ''))) throw Error('EXPLICIT_OBJECT_GUIDS_REQUIRED: supply object_id and full raw object GUID for every object');
}

const methods = {
  async projectRename({ action, path: folder, new_name, expected_project_id, operation_id } = {}) {
    if (action === 'inspect') return inspectProject(folder);
    if (!['rename', 'status', 'commit', 'rollback'].includes(action)) throw Error(`INVALID_ACTION: ${action}`);
    if (!RAW_GUID.test(operation_id || '')) throw Error('INVALID_OPERATION_ID: supply a stable UUID and reuse it for recovery');
    this.ensureCompatible('projectRename', action);
    const eh = new (this.mod(M.ehCommandManager).EHCommandManager)();
    if (action !== 'rename') {
      const method = { status: 'getProjectRenameStatus', commit: 'commitProjectRename', rollback: 'rollbackProjectRename' }[action];
      return renameReceipt(await eh[method](operation_id), operation_id, action);
    }
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw Error('INVALID_PATH: absolute project folder required');
    if (typeof new_name !== 'string' || !new_name.trim() || new_name.trim() !== path.basename(new_name.trim()) || ['.', '..'].includes(new_name.trim())) throw Error('INVALID_NAME: sibling folder name required');
    if (typeof expected_project_id !== 'string' || !expected_project_id) throw Error('EXPECTED_PROJECT_ID_REQUIRED: inspect the closed project first');
    const oldPath = projectFolder(folder);
    const newPath = path.join(path.dirname(oldPath), new_name.trim());
    let prepared;
    try {
      // Native prepare moves the directory and updates the manifest immediately; never present it as a dry run.
      prepared = renameReceipt(await eh.prepareProjectRename(operation_id, oldPath, new_name.trim(), expected_project_id), operation_id, 'prepare');
      if (!prepared.success) return prepared;
      if (!['prepared', 'committed'].includes(prepared.state) || prepared.oldPath !== oldPath || prepared.newPath !== newPath) throw Error('RENAME_BINDING_MISMATCH');
      // Native replay checks paths/name but not expectedProjectId. Check identity again before commit.
      if (inspectProject(newPath).project_id !== expected_project_id) throw Error('PROJECT_ID_MISMATCH');
      const committed = renameReceipt(await eh.commitProjectRename(operation_id), operation_id, 'commit');
      if (committed.success && (committed.state !== 'committed' || committed.oldPath !== oldPath || committed.newPath !== newPath)) throw Error('RENAME_COMMIT_MISMATCH');
      return committed;
    } catch (e) {
      return { success: false, operationId: operation_id, state: 'unknown', error: e.message, ...(prepared ? { prepare_receipt: prepared } : {}), recovery: 'Query status with this operation_id before retrying. not_found after expiry/restart does not prove the folder was unchanged. Rollback is only available while prepared.' };
    }
  },

  async managedScene({ action, commands, objects, targets, component_type, expected_project_path } = {}) {
    if (!['types', 'query', 'apply', 'adopt', 'layout'].includes(action)) throw Error(`INVALID_ACTION: ${action}`);
    this.ensureCompatible('managedScene', action);
    if (action === 'types') {
      const registry = this.mod(M.hostTypeRegistry).createHostTypeRegistry();
      if (component_type !== undefined && !Object.hasOwn(registry.data.components, component_type)) throw Error(`UNKNOWN_COMPONENT_TYPE: ${component_type}`);
      return { objects: registry.inputs.objectCatalog.objects, component_types: Object.keys(registry.data.components), ...(component_type ? { component: registry.data.components[component_type] } : {}) };
    }
    if (action === 'layout') {
      explicitObjects(objects);
      return this.sceneLayout({ objects, expected_project_path });
    }
    const project = this.mod(M.ef).Project.getCurrent();
    if (!project || !project.path) throw Error('NO_ACTIVE_PROJECT');
    const eh = new (this.mod(M.ehCommandManager).EHCommandManager)();
    // The native executor owns the scene-state lock, mapping writes and recovery file. Do not lock twice.
    if (action === 'query') return receipt(await eh.queryManagedScene({ project_path: project.path, ...(targets === undefined ? {} : { targets }) }));
    if (action === 'apply') {
      if (!Array.isArray(commands) || !commands.length) throw Error('COMMANDS_REQUIRED');
      return receipt(await eh.applySceneMutations({ project_path: project.path, commands }));
    }
    explicitObjects(objects);
    return receipt(await eh.adoptSceneObjects({ project_path: project.path, objects }));
  },
};

module.exports = { methods, METHODS: { project_rename: 'projectRename', managed_scene: 'managedScene' }, inspectProject };
