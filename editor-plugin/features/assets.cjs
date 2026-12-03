'use strict';
// Official asset library operations, implemented on the editor's own modules so requests carry
// the editor's login state and imports follow the same path as the asset library panel.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { M, body, editingScene, sceneObjectSet, addedObjectEditors, describeAdded, projectResources, packageRootsAdded, recordImport } = require('./common.cjs');
const { SQUARE_PANEL } = require('./square.cjs');

const EDITING_SCENE = [[M.ef, 'ProjectManager.getInstance'], [M.scene, 'SceneModule.getEditingSceneService']];
const MENU_LIST = [
  [M.orionui, 'I18n.t'],
  [M.orionui, 'ExtensionManager.host.getAPI'],
  [M.ef, 'Extension.MenuConfig.MenuConfigAPIKey'],
  [M.dynamic, 'DynamicMenuConfigInfo.instance'],
];
const MAKEUP_TASKS = [
  [M.assetsLibrary, 'AssetsLibrary.getInstance'],
  [M.aiMakeupManager, 'AIMakeupManager.prototype.taskRecordToMessage'],
  ...['AIMakeupManagerScene', 'MakeupParts', 'MakeupPartsIndex'].map(p => [M.aiMakeupConst, p]),
  [M.aiEffectApi, 'queryAITaskHistories'],
];
const MAKEUP_TASK = [
  ...MAKEUP_TASKS,
  [M.aiEffectApi, 'queryAIGCResult'],
  ...['updateTaskProgress', 'ensurePartPreview'].map(p => [M.aiMakeupManager, `AIMakeupManager.prototype.${p}`]),
];
const command = name => [M.ehCommandManager, `EHCommandManager.prototype.${name}`];
const PROJECT = [[M.ef, 'ProjectManager.getInstance']];

// Simple features have one dependency list; multi-operation features check only the operation used.
const REQUIRED = {
  playthrough: {
    run: [[M.ef, 'Project.getCurrent'], [M.preview, 'PreviewManager.getInstance'], [M.preview, 'PreviewStreamState.Paused'], [M.orionui, 'LogLevel.error'], [M.businessLog, 'logService.registerCallback'], [M.commands, 'CommandExecutor.getCommand'], [M.humanActionService, 'AgentHumanActionService.prototype.beginSession'], [M.humanActionService, 'AgentHumanActionService.prototype.restoreSession'], [M.humanActionService, 'AgentHumanActionService.prototype.clearSession'], [M.playthroughController, 'AgentPlaythroughSessionController.prototype.beginSession'], [M.playthroughController, 'AgentPlaythroughSessionController.prototype.restoreSession'], [M.playthroughRuntime, 'isAgentPlaythroughRuntimeSessionActive'], [M.playthroughRuntime, 'deactivateAgentPlaythroughRuntimeSession'], [M.events, 'BusinessEventManager.TypeGuard']],
    logs: [[M.consoleLogsCommand, 'GetConsoleLogsCommand.prototype.isScriptRelevantLog']],
    wait: [],
    touch: [command('previewTouch'), command('previewTouchUp')],
    touch_down: [command('previewTouchDown'), command('previewTouchUp')],
    touch_up: [command('previewTouchUp')],
    drag: [command('previewDrag'), command('previewTouchUp')],
    audio: [[M.playAudio, 'AgentPlayAudioInputService.prototype.setPlayAudioInput'], [M.playAudio, 'AgentPlayAudioInputService.prototype.clearPlayAudioInput']],
    human_action: [[M.humanActionService, 'AgentHumanActionService.prototype.switchHumanAction'], [M.ef, 'Resource.EditorFoundation.env.getSharedResourcesPath'], command('pausePreview')],
  },
  compilation: {
    context: [[M.ef, 'Project.getCurrent']],
    typescript: [[M.commands, 'CommandExecutor.executeCommand'], [M.otscCommand, 'RunOtscCheckCommand.prototype.execute']],
    material: [[M.commands, 'CommandExecutor.executeCommand'], [M.compilationBridge, 'readResourceSourceHash'], [M.compilationCommands, 'WaitForResourceCompilationCommand.prototype.execute']],
    vfx: [[M.commands, 'CommandExecutor.executeCommand'], [M.compilationBridge, 'readResourceSourceHash'], [M.compilationCommands, 'WaitForResourceCompilationCommand.prototype.execute']],
  },
  projectRename: {
    inspect: [],
    rename: [command('prepareProjectRename'), command('commitProjectRename')],
    status: [command('getProjectRenameStatus')],
    commit: [command('commitProjectRename')],
    rollback: [command('rollbackProjectRename')],
  },
  managedScene: {
    layout: [[M.ef, 'Project.getCurrent'], [M.commands, 'CommandExecutor.executeCommand'], [M.layoutSnapshot, 'GetLayoutSnapshotCommand.prototype.executeSync'], [M.layoutDependencies, 'GetLayoutDependenciesCommand.prototype.executeSync']],
    types: [[M.hostTypeRegistry, 'createHostTypeRegistry']],
    query: [[M.ef, 'Project.getCurrent'], command('queryManagedScene')],
    apply: [[M.ef, 'Project.getCurrent'], command('applySceneMutations')],
    adopt: [[M.ef, 'Project.getCurrent'], command('adoptSceneObjects')],
  },
  audioSourceUpload: [
    [M.uploadApi, 'uploadFileCommon'],
    ...['Audio', 'Picture', 'Video', 'Effect', 'Project'].map(kind => [M.uploadApi, `FileType.${kind}`]),
  ],
  assets: [
    [M.nav, 'getDefaultNavList'],
    [M.navConst, 'SearchNavItemKeys'],
    [M.category, 'getAssetCategory'],
    [M.list, 'getAssetList'],
    [M.search, 'searchAsset'],
    [M.util, 'downloadLokiFile'],
    [M.ef, 'Resource.EditorFoundation.env.getSharedResourcesPath'],
    [M.ef, 'Resource.AssetPackageManager.instance.import'],
    [M.ef, 'Resource.ResourceUndoManager.createImportUndoID'],
    [M.ef, 'ProjectManager.getInstance'],
    [M.ef, 'PreviewSyncer.getInstance'],
    [M.ef, 'UndoSystem.instance.start'],
    [M.ef, 'UndoSystem.instance.end'],
    [M.scene, 'SceneModule.getEditingSceneService'],
  ],
  square: [
    [M.aiCategory, 'getAIAssetCategory'],
    [M.aiList, 'getAIAssetList'],
    [M.aiConst, 'AIAssetCategory.AIPicture'],
    [M.aiConst, 'AIAssetCategory.AIMakeup'],
    [M.aiConst, 'AIAssetCategory.UGCGAN'],
    [M.publish, 'PublishType.AiImage'],
    [M.publish, 'PublishType.AiMakeup'],
    [M.publish, 'PublishType.NormalAsset'],
    [M.resourceTypes, 'resourceType.Ehpackage'],
    [M.importTypes, 'ImportAssetType.Foreground'],
    [M.assetsLibrary, 'AssetsLibrary.getInstance'],
    [M.collect, 'getCollections'],
    [M.navConst, 'NavItemKey.DouyinMusicAssets'],
    [M.navConst, 'NavItemKey.karaokeMusicAssets'],
    [M.secondPanel, 'getAssetsSecondPanel'],
    [M.aiEffectApi, 'getDYEHFileUrls'],
  ],
  menu: {
    list: MENU_LIST,
    preview: [...MENU_LIST, [M.hover, 'HoverTipsMap.getObjectTipsBy']],
    add_builtin: [...MENU_LIST, ...EDITING_SCENE, [M.hierarchy, 'addEntityIntoHierarchy']],
    add_package: [...MENU_LIST, ...EDITING_SCENE, [M.dynamic, 'DynamicMenuConfigInfo.instance.downloadTaskMap'], [M.dynamic, 'DynamicMenuConfigInfo.instance.handleDownloadPromise']],
  },
  project: [
    [M.ef, 'Project.unload'],
    [M.analytics, 'AnalyticsBusinessPlugin.instance.flush'],
    [M.analytics, 'AnalyticsBusinessPlugin.instance.safelyExitApplication'],
    [M.ipc, 'OpenProjectFromEditCommand'],
    [M.sender, 'EditSender.getInstance'],
  ],
  quietWindows: [
    [M.ef, 'ProjectManager.getInstance'],
    [M.editWindow, 'EditWindowController.getInstance'],
    ...['show', 'showMinimized', 'requestActive', 'raise', 'bringToTop'].map((p) => [M.orionui, `Window.prototype.${p}`]),
    [M.orionui, 'WindowState.Minimized'],
    [M.orionui, 'WindowStyle.ButtonMin'],
    [M.orionui, 'WindowStyle.Borderless'],
  ],
  works: [
    [M.worksPanel, 'apiTemplatesPanel'],
    [M.worksCategory, 'apiTemplatesCategory'],
    [M.worksCategory, 'apiSearchTemplatesCategory'],
    [M.worksUtil, 'transformTemplate'],
    [M.worksDownload, 'DownloadTemplateModel.prototype.startDownload'],
    [M.worksDownload, 'DownloadTemplateModel.prototype.getTemplateProjectPath'],
  ],
  icon: [
    [M.iconPreview, 'iconTypeToProjectIconPathMap'],
    [M.iconPreview, 'IconPreviewManager.getInstance'],
    [M.iconPreview, 'IconPreviewManager.prototype.importAndCreateIcon'],
    [M.iconPreview, 'IconPreviewManager.prototype.setIconExistState'],
    [M.iconPreview, 'IconPreviewManager.prototype.saveIconJson'],
    [M.iconPreview, 'IconPreviewManager.prototype.isIconCreated'],
    [M.iconPreview, 'IconPreviewManager.prototype.deleteIcon'],
    [M.iconPreview, 'IconPreviewManager.prototype.uploadDeleteIcon'],
    [M.iconPreview, 'IconPreviewManager.prototype.updateIcon'],
    [M.iconUpload, 'default.uploadIcon'],
    [M.iconWindow, 'showIconCreationWindow'],
  ],
  check: [
    [M.orionui, 'ExtensionManager.host.getAPI'],
    [M.submission, 'EffectSubmissionAPIKey'],
    [M.perfTest, 'PerfTestAPIKey'],
    [M.events, 'BusinessEventManager.TypeGuard'],
    [M.login, 'loginContribution.getLoginStatus'],
    [M.remoteAssets, 'RemoteAssetManager.getInstance'],
    [M.ef, 'Resource.EditorFoundation.env.getInstancePath'],
  ],
  submit: [
    [M.events, 'BusinessEventManager.TypeGuard'],
    [M.ef, 'EventManager_deprecated.TypeGuard'],
  ],
  mobile: [
    [M.mobilePreview, 'getCookie'],
    [M.mobilePreview, 'requestMobilePreviewURL'],
    [M.bizUtils, 'ExportEffectPackageUtils.registerSDKVersionMapping'],
    [M.remoteAssets, 'RemoteAssetManager.getInstance'],
  ],
  community: [
    [M.urls, 'Domain.kBackendApiURL'],
    [M.urls, 'DomainPath.kActivityAPI'],
    [M.urls, 'DomainPath.kTaskListAPI'],
    [M.urls, 'DomainPath.kGrowthTaskList'],
    [M.bizUtils, 'PlatformUtils.genSignData'],
    [M.bizUtils, 'UserAgentUtils.userAgentGenerator'],
    [M.orionui, 'CookieManager'],
    [M.activityTypes, 'getTypeName'],
    [M.activityTypes, 'TaskStatus.WAIT_RECEIVE'],
    [M.activityTypes, 'TaskStatus.WAIT_SUBMIT'],
    [M.activityTypes, 'growthTaskType.Newbie'],
    [M.inspirationConst, 'IS_COLLECT_PARAMS_TYPE.Default'],
    [M.inspirationBridge, 'markAgentInspirationUsed'],
  ],
  music: [
    [M.musicCategory, 'MusicCategoryModel.prototype.updateCategoryList'],
    [M.musicCategory, 'MusicCategoryModel.prototype.setSelectedCategory'],
    [M.musicList, 'MusicListModel.prototype.getNextMusicListForDouyin'],
    [M.musicList, 'MusicListModel.prototype.getNextSearchMusicListForDouyin'],
    [M.musicSquare, 'MusicSquareManager.instance.setDouyinMusicInfo'],
  ],
  preview: [
    [M.preview, 'PreviewManager.getInstance'],
    [M.preview, 'PreviewManager.prototype.cacheCurrentFrame'],
    [M.preview, 'PreviewManager.prototype.captureScreenshotToMemory'],
  ],
  previewReset: [
    [M.ef, 'PreviewSyncer.getInstance'],
    [M.ef, 'PreviewSyncer.addListener'],
    [M.ef, 'PreviewSyncer.removeListener'],
    [M.events, 'BusinessEventManager.TypeGuard'],
  ],
  previewFullRate: [
    [M.preview, 'PreviewManager.getInstance'],
    [M.preview, 'PreviewManager.prototype.isRecording'],
    [M.backgroundMode, 'BackgroundModeManager.getInstance'],
    [M.backgroundMode, 'BackgroundModeManager.prototype.setRecordingMode'],
  ],
  previewWindow: [
    [M.orionui, 'WindowState.Minimized'],
    [M.editWindow, 'EditWindowController.getInstance'],
  ],
  makeup: [
    [M.scene, 'SceneModule.getEditingSceneService'],
    [M.ef, 'UndoSystem.instance.start'],
    [M.ef, 'UndoSystem.instance.end'],
    [M.ef, 'Resource.ResourceUndoManager.createImportUndoID'],
    [M.events, 'BusinessEventManager.TypeGuard'],
  ],
  aiCombine: [
    [M.aiGraphProject, 'createAIGraph'],
    [M.aiGraphManager, 'AIGraphManager.getInstance'],
    [M.aiGraphManager, 'AIGraphManager.prototype.addGraph'],
    [M.aiGraphManager, 'AIGraphManager.prototype.getGraphById'],
    [M.aiGraphManager, 'AIGraphManager.prototype.switchGraphbyGuid'],
    [M.aiGraphManager, 'AIGraphManager.prototype.editorPanelApply'],
    [M.events, 'BusinessEventManager.TypeGuard'],
  ],
  aiVideo: [
    [M.aiGraphManager, 'AIGraphManager.getInstance'],
    [M.aiGraphManager, 'AIGraphManager.prototype.getGraphById'],
    [M.aiGraphManager, 'AIGraphManager.prototype.switchGraphbyGuid'],
    [M.aiGraphManager, 'AIGraphManager.prototype.initNodeByName'],
    [M.aiEffectController, 'default.getInstance'],
    [M.aiEffectConst, 'BASE_MODEL_CATEGORY_ID_MAP.videoAllModelKey'],
    [M.aiEffectConst, 'BACKUP_AUTHOR_INFO'],
    [M.aiApiUtils, 'isBaseModelEntranceVisible'],
    [M.ef, 'UndoSystem.instance.start'],
    [M.ef, 'UndoSystem.instance.end'],
  ],
  ai3d: [
    [M.ai3dConst, 'AIGen3DModelScene.Image'],
    [M.ai3dConst, 'AIGen3DModelScene.Animation'],
    [M.ai3dConst, 'AIGen3DModelScene.Video'],
    [M.ai3dConst, 'AIGenModelIdMap.Image'],
    [M.ai3dConst, 'AIGenModelIdMap.Animation'],
    [M.ai3dConst, 'AIGenModelIdMap.Video'],
    [M.ai3dConst, 'AIGen3DModelQueryStatus'],
    [M.ai3dConst, 'AIGen3DFolder'],
    [M.ai3dUtils, 'getGen3DModelLocalInfoByTaskId'],
    [M.aiEffectApi, 'submitAIGCRequest'],
    [M.aiEffectApi, 'queryAIGCResult'],
    [M.aiEffectApi, 'queryAITaskHistories'],
    [M.aiEffectApi, 'cancelAIGCRequest'],
    [M.uploadApi, 'uploadFileCommon'],
    [M.uploadApi, 'uploadToSpace'],
    [M.uploadApi, 'FileType.Picture'],
    [M.aigcUtils, 'getAIGCEnv'],
    [M.lokiUtils, 'downloadTemplateFile'],
    [M.aiApiUtils, 'QueryTaskResult'],
    [M.resImport, 'ResourceImportHandles.importExtAsset'],
    [M.resImport, 'ResourceImportHandles.registerLoadingCallbackByResItem'],
    [M.preview, 'PreviewManager.getInstance'],
    [M.preview, 'PreviewManager.prototype.checkIsValidVideoFile'],
    [M.preview, 'PreviewManager.prototype.getFirstNonBlackFrame'],
    [M.ef, 'APJS.FbxLoaderAPJSWrapper.createFromPathAsync'],
    [M.ef, 'ImportLimitationNumber.BONE_NUM_LIMIT'],
    [M.ef, 'ImportLimitationNumber.SKIN_MESH_TRIANGLE_HARD_NUM_LIMIT'],
    [M.ef, 'Extension.Scene.AssetSceneObjectCreationSystem.createSceneObjectFromAssetWithUndo'],
    [M.ef, 'SceneView.SceneView.repaintAll'],
    [M.orionui, 'I18n.t'],
    [M.globalConfig, 'url'],
  ],
  aiMakeup: {
    tasks: MAKEUP_TASKS,
    task: MAKEUP_TASK,
    submit: [...MAKEUP_TASK, [M.aiMakeupManager, 'AIMakeupManager.prototype.submitMakeupExtract'], [M.events, 'BusinessEventManager.TypeGuard']],
    import: [
      ...MAKEUP_TASKS, ...EDITING_SCENE,
      [M.makeupEntity, 'createMakeupEntity'],
      [M.ef, 'Resource.EditorFoundation.env.getSharedCachePath'],
      [M.lokiUtils, 'downloadTemplateFile'],
      [M.resImport, 'ResourceImportHandles.importExtAsset'],
      [M.resImport, 'ResourceImportHandles.registerLoadingCallbackByResItem'],
      [M.events, 'BusinessEventManager.TypeGuard'],
    ],
  },
  arVideo: [
    [M.assetsLibrary, 'AssetsLibrary.getInstance'],
    [M.arVideoManager, 'AR_VIDEO_MAX_CONCURRENT_TASKS'],
    [M.arVideoManager, 'AR_VIDEO_CONCURRENT_LIMIT_MESSAGE'],
    ...['refreshRecords', 'loadMoreRecords', 'captureInput', 'discardAudit', 'getAuditState', 'generate', 'closeEditor', 'clearError', 'cancelTask', 'updateTask'].map((p) => [M.arVideoManager, `default.prototype.${p}`]),
    ...[
      'AR_VIDEO_MIN_DURATION_SECONDS',
      'AR_VIDEO_DEFAULT_DURATION_SECONDS',
      'AR_VIDEO_MAX_IMAGE_COUNT',
      'AR_VIDEO_MAX_VIDEO_COUNT',
      'AR_VIDEO_MAX_PROMPT_LENGTH',
      'AR_VIDEO_VIDEO_AUDIT_TIMEOUT_MS',
      'getARVideoMaxOutputDurationSeconds',
      'getARVideoMaxTotalVideoDurationMs',
      'getARVideoWithShadowDefault',
      'classifyARVideoMedia',
      'validateARVideoInputCounts',
    ].map((p) => [M.arVideoContract, p]),
    [M.arVideoAudit, 'ARVideoAuditStatus.Rejected'],
    [M.arVideoAudit, 'isAuditPending'],
    [M.arVideoAnalytics, 'arVideoInputFields'],
    [M.arVideoProject, 'importARVideosToCurrentProject'],
    [M.nav, 'getDefaultNavList'],
    [M.navConst, 'NavItemKey.ARVideo'],
    [M.ffmpeg, 'ffmpegExec'],
  ],
  previewInput: [
    [M.preview, 'PreviewManager.getInstance'],
    [M.preview, 'PreviewStreamState.Paused'],
    ...['reloadSticker', 'previewTouchMove', 'seekToTime', 'switchGestureVideo'].map((p) => [M.ehPreview, `EHPreviewCommand.prototype.${p}`]),
    ...['previewDrag', 'recordPreviewVideo', 'beginPreviewRecording', 'endPreviewRecording', 'abortPreviewRecording', 'pausePreview', 'resumePreview', 'transportPreviewProperty', 'beginHumanActionSession', 'switchHumanAction', 'restoreHumanActionSession'].map((p) => [M.ehCommandManager, `EHCommandManager.prototype.${p}`]),
    ...['setPlayAudioInput', 'clearPlayAudioInput'].map((p) => [M.playAudio, `AgentPlayAudioInputService.prototype.${p}`]),
    ...['activateAgentPlaythroughRuntimeSession', 'deactivateAgentPlaythroughRuntimeSession', 'isAgentPlaythroughRuntimeSessionActive', 'clearAgentPlaythroughRuntimeSession'].map((p) => [M.playthroughRuntime, p]),
  ],
  assetOps: {
    properties_list: [command('getAllAssets')],
    properties_get: [command('getAsset')],
    properties_set: [command('getAsset'), command('setAsset')],
    properties_resolve_path: [command('getAllAssets')],
    snapshot_list: PROJECT,
    snapshot_create: [...PROJECT, command('createProjectSnapshot')],
    snapshot_restore: [...PROJECT, command('restoreProjectSnapshot')],
    snapshot_delete: [...PROJECT, command('deleteProjectSnapshotRefs')],
    package_import_package: [command('addPackage')],
    package_create_prefab: [command('addPrefab')],
    package_instantiate_prefab: [command('instantiatePrefab')],
    package_export_package: [...PROJECT, [M.ef, 'Resource.AssetPackageManager.instance.exportAsPrefabsPkg']],
  },
  templatesTimeline: {
    builtin_resources: [[M.globalConfig, 'url']],
    text_list: [],
    text_apply: [...EDITING_SCENE, [M.orionui, 'ExtensionManager.host.getAPI'], [M.ef, 'Extension.MenuConfig.MenuConfigAPIKey'], [M.hierarchy, 'addEntityIntoHierarchy']],
    timeline_api: [[M.globalConfig, 'url']],
    timeline_inspect: [[M.ef, 'Project.getCurrent']],
    timeline_set_tracks: [[M.ef, 'Project.getCurrent']],
    timeline_import_beats: [[M.ef, 'Project.getCurrent']],
    graph_inspect: [[M.ef, 'Project.getCurrent']],
    graph_set: [[M.ef, 'Project.getCurrent']],
    graph_live_inspect: [[M.commands, 'CommandExecutor.executeCommand'], [M.surfaceGraphCommands, 'GetSurfaceGraphPropertiesCommand.prototype.executeSync']],
    graph_live_list: [...EDITING_SCENE, [M.commands, 'CommandExecutor.executeCommand'], [M.surfaceGraphCommands, 'GetSurfaceGraphPropertiesCommand.prototype.executeSync']],
    graph_live_set: [[M.commands, 'CommandExecutor.executeCommand'], [M.surfaceGraphCommands, 'GetSurfaceGraphPropertiesCommand.prototype.executeSync'], [M.surfaceGraphCommands, 'SetSurfaceGraphPropertiesCommand.prototype.executeSync'], [M.ef, 'Project.getCurrent'], [M.sceneStateStore, 'withSceneStateLock'], [M.ef, 'UndoSystem.instance.start'], [M.ef, 'UndoSystem.instance.end']],
  },
  aiVfx: [
    [M.assetsLibrary, 'AssetsLibrary.getInstance'],
    ...['resume', 'leavePage', 'updatePrompt', 'updateDurationSeconds', 'updateReferenceMedia', 'getReferenceAdmissionError', 'submit', 'queryTaskList', 'importCurrentResult', 'cancel'].map((p) => [M.aiVfxManager, `default.prototype.${p}`]),
    ...['VisualEffectDurationRange', 'VisualEffectReferenceLimits', 'VisualEffectMaxConcurrentTasks', 'isVisualEffectTaskRunning'].map((p) => [M.aiVfxManager, p]),
    ...['validateVisualEffectFile', 'visualEffectImageExtensions', 'visualEffectVideoExtensions'].map((p) => [M.aiVfxInput, p]),
    [M.aiVfxPreview, 'ensureGeneratedVisualEffectPreview'],
    [M.events, 'BusinessEventManager.TypeGuard'],
    [M.ffmpeg, 'ffmpegExec'],
  ],
  customGan: [
    [M.assetsLibrary, 'AssetsLibrary.getInstance'],
    ...['onUGanEditParamsUpdate', 'queryTaskList', 'getStyleItemFromTask', 'submitUGanPreviewRequest', 'submitGanModelRequest', 'submitGANPreviewSelectRequest', 'submitGanModelWithSelectImagesRequest', 'updatePreviewTask2GanTask', 'importUGanModel'].map((p) => [M.uganManager, `default.prototype.${p}`]),
    ...['isGanTask', 'isGanPreviewTask', 'getGanTaskStatus', 'getGanSelectPreviewTaskStatus', 'getGanPreviewImageList', 'getUGanModelLocalInfoByTaskId', 'queryQuota', 'assetGanSettings'].map((p) => [M.uganUtils, p]),
    [M.uganConst, 'MaxImportNum'],
    [M.uganConst, 'RespDownloadTimeOut'],
    [M.aiEffectApi, 'queryAIGCResultWithBizInfo'],
    [M.aiEffectApi, 'AIGCRecordStatus.Running'],
    [M.lokiUtils, 'downloadTemplateFile'],
    [M.preview, 'PreviewManager.getInstance'],
    [M.events, 'BusinessEventManager.TypeGuard'],
  ],
  imageEdit: [
    [M.imageEditAI, 'requestImageEditorAIResult'],
    [M.imageSegmentation, 'default'],
    [M.aiEffectApi, 'AI_SCENE.AIMattingGenPC'],
  ],
};

// Plain asset lists, 素材广场 and 收藏 can be applied; AI generation panels (妆容/图片/视频/实时变脸 UGC)
// generate in the cloud through a flow of their own, so they are not listed here (AI 妆容, AI 3D and AR
// 视频 have their own tools).
const PANEL_KINDS = { GeneralAssetsList: 'general', AssetsSquareList: 'square', CollectionAssetsList: 'collection' };

function slim(item, kind) {
  const extra = item.businessExtra || {};
  const file = Object.values(extra.fileMap || {})[0] || {};
  const covers = Object.values(extra.coverMap || {});
  // Square cards keep a still and an animated cover; the still one is the preview image.
  const cover = covers.find((c) => c && c.iconType === 'image/png') || covers[0] || {};
  return {
    template_id: String(item.templateId),
    title: item.title,
    panel_key: item.panelKey || null,
    kind,
    desc: item.desc || '',
    material_type: extra.originalMaterialType || null,
    // Square cards all carry 3409 here (2026-11-09), the size of no file the apply downloads.
    file_size: item.panelKey === SQUARE_PANEL ? null : file.fileSize ?? null,
    cover_url: cover.url || null,
  };
}

class Library {
  constructor(mod, fetchImpl = (...args) => globalThis.fetch(...args)) {
    this.mod = mod;
    this.fetch = fetchImpl;
    this.applying = false;
  }

  // Called with a feature name or an RPC params object: {}, { feature }, { feature, operation }.
  selfCheck(arg) {
    const feature = typeof arg === 'string' ? arg : arg && arg.feature;
    const operation = typeof arg === 'object' && arg ? arg.operation : undefined;
    if (feature !== undefined && !Object.prototype.hasOwnProperty.call(REQUIRED, feature)) throw Error(`UNKNOWN_FEATURE: ${feature}`);
    if (operation !== undefined && (!feature || Array.isArray(REQUIRED[feature]) || !Object.prototype.hasOwnProperty.call(REQUIRED[feature], operation))) throw Error(`UNKNOWN_OPERATION: ${feature}.${operation}`);
    const features = {};
    const operations = {};
    const missing = [];
    for (const [name, requirements] of Object.entries(REQUIRED)) {
      if (feature && name !== feature) continue;
      const split = !Array.isArray(requirements);
      const lists = split ? Object.entries(requirements).filter(([op]) => operation === undefined || op === operation) : [[null, requirements]];
      features[name] = true;
      if (split) operations[name] = {};
      for (const [op, list] of lists) {
        const own = [];
        for (const [mod, prop] of list) {
          try {
            let v = this.mod(mod);
            for (const k of prop.split('.')) v = v == null ? undefined : v[k];
            if (v == null) own.push(`${mod} :: ${prop}`);
          } catch (e) {
            own.push(`${mod} :: ${prop} (${e.message})`);
          }
        }
        if (split) operations[name][op] = own.length === 0;
        features[name] &&= own.length === 0;
        missing.push(...own);
      }
    }
    return { ok: missing.length === 0, missing: [...new Set(missing)], features, ...(Object.keys(operations).length ? { operations } : {}) };
  }

  ensureCompatible(feature = 'assets', operation) {
    const { ok, missing } = this.selfCheck({ feature, operation });
    if (!ok) throw Error(`INCOMPATIBLE_EDITOR: missing ${missing.join('; ')}${operation === undefined ? '' : ` (operation ${feature}.${operation})`}`);
  }

  // Windows open and close while an agent works, so the plugin keeps no library state: the raw
  // records go back with the slim items and the MCP server hands one back to library_apply.
  // Square cards with nothing to apply are left out and counted.
  page(items) {
    const rows = items.filter((it) => it && it.templateId).map((it) => [it, this.assetKind(it)]);
    const raw = rows.filter(([, kind]) => kind).map(([it]) => it);
    const out = { items: rows.filter(([, kind]) => kind).map(([it, kind]) => slim(it, kind)), raw };
    const unsupported = rows.length - raw.length;
    return unsupported ? { ...out, unsupported } : out;
  }

  navEntries() {
    const groups = this.mod(M.nav).getDefaultNavList();
    const out = [];
    for (const group of groups) {
      for (const item of group) {
        const children = item.children || [];
        for (const c of children.length ? children : [item]) {
          const kind = PANEL_KINDS[c.componentType] || null;
          out.push({ panel_key: c.id, name: c.name, group: children.length ? item.name : null, kind, applicable: !!kind });
        }
      }
    }
    return out;
  }

  nav() {
    this.ensureCompatible();
    return { panels: this.navEntries().filter((e) => e.applicable).map(({ applicable, ...e }) => e) };
  }

  async list({ panel_key, category_id, cursor, count = 20 }) {
    this.ensureCompatible();
    const panels = this.nav().panels;
    const panel = panels.find((p) => p.panel_key === panel_key);
    if (!panel) throw Error(`INVALID_PANEL_KEY: ${panel_key}; valid: ${panels.map((p) => p.panel_key).join(', ')}`);
    if (panel.kind === 'collection') return this.collectionList({ category_id, cursor });
    if (cursor !== undefined && !(Number.isInteger(cursor) && cursor >= 0)) throw Error(`INVALID_CURSOR: ${cursor}; panel ${panel_key} pages by a numeric cursor`);
    if (panel.kind === 'square') return this.squareList({ category_id, cursor: cursor || 0, count });
    const catData = body(await this.mod(M.category).getAssetCategory({ cursor: 0, count: 50, panelKey: panel_key }), 'GET_CATEGORY');
    const categories = (catData.categories || []).map((c) => ({ id: String(c.id), name: c.name }));
    if (!categories.length) throw Error(`NO_CATEGORIES: panel ${panel_key} returned no categories`);
    const catId = category_id === undefined ? categories[0].id : String(category_id);
    if (!categories.some((c) => c.id === catId)) throw Error(`INVALID_CATEGORY_ID: ${category_id}; valid: ${categories.map((c) => `${c.id}(${c.name})`).join(', ')}`);
    const data = body(await this.mod(M.list).getAssetList({ cursor: cursor || 0, count, categoryIds: JSON.stringify([catId]) }), 'GET_ASSET_LIST');
    const info = data.dataInfos || {};
    const raw = (info.template || []).map((t) => ({ ...t, panelKey: t.panelKey || panel_key }));
    return { panel_key, categories, category_id: catId, ...this.page(raw), next_cursor: info.cursor ?? null, has_more: !!info.hasNext };
  }

  async download(item) {
    const EF = this.mod(M.ef);
    const file = Object.values((item.businessExtra && item.businessExtra.fileMap) || {})[0];
    if (!file || !file.url || !file.md5) throw Error(`NO_PACKAGE_FILE: template ${item.templateId} has no downloadable package`);
    const root = path.join(EF.Resource.EditorFoundation.env.getSharedResourcesPath(), 'LokiDownload', 'assets');
    fs.mkdirSync(root, { recursive: true });
    const pkg = path.join(root, `${item.templateId}.ehpackage`);
    const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
    if (fs.existsSync(pkg) && md5(pkg) === file.md5) return { pkg, cached: true };
    const tmp = `${pkg}_temp`;
    const code = await this.mod(M.util).downloadLokiFile(file.url, tmp);
    if (!(code > -1) || !fs.existsSync(tmp)) throw Error(`DOWNLOAD_FAILED: template ${item.templateId} code=${code}`);
    const got = md5(tmp);
    if (got !== file.md5) {
      fs.rmSync(tmp, { force: true });
      throw Error(`MD5_MISMATCH: template ${item.templateId} expected ${file.md5} got ${got}`);
    }
    fs.renameSync(tmp, pkg);
    return { pkg, cached: false };
  }

  // `item` is a raw record from library_list / library_search.
  async apply({ item, auto_instantiate = true, image_index }) {
    this.ensureCompatible();
    if (!item || !item.templateId) throw Error('INVALID_TEMPLATE: pass the raw record returned by library_list / library_search');
    if (item.panelKey === SQUARE_PANEL) return this.squareApply({ item, auto_instantiate, image_index });
    if (image_index !== undefined) throw Error('INVALID_IMAGE_INDEX: image_index only applies to AI image cards from 素材广场');
    const { EF, sceneEditor, project } = editingScene(this);
    if (this.applying) throw Error('APPLY_IN_PROGRESS');
    this.applying = true;
    try {
      const { pkg, cached } = await this.download(item);
      const before = sceneObjectSet(sceneEditor);
      const beforePaths = new Set(projectResources(project).map((r) => r.assetPath));
      const syncer = EF.PreviewSyncer.getInstance();
      syncer.lockReloadSticker('ImportAssetFromAssetLibrary');
      EF.UndoSystem.instance.start(`import asset library: ${item.title}`);
      let res;
      try {
        res = await EF.Resource.AssetPackageManager.instance.import({
          path: pkg,
          assetPackageName: item.title,
          assetPackageID: String(item.templateId),
          autoInstantiate: !!auto_instantiate,
          windowID: '',
          undoID: EF.Resource.ResourceUndoManager.createImportUndoID(String(item.templateId)),
          sceneEditor,
        });
      } finally {
        EF.UndoSystem.instance.end();
        syncer.unlockReloadSticker('ImportAssetFromAssetLibrary');
      }
      if (!res || !res.result || res.errorCode !== undefined) throw Error(`IMPORT_FAILED: template ${item.templateId} errorCode=${res && res.errorCode}`);
      if (auto_instantiate) syncer.requestReloadSticker();
      const resources = (res.result.resourceItems || []).map((r) => ({ name: r.name, path: r.path || r.filePath || null }));
      const added = addedObjectEditors(before, sceneEditor);
      const packageFolders = packageRootsAdded(project, beforePaths);
      recordImport(project, added, packageFolders);
      return {
        template_id: String(item.templateId),
        title: item.title,
        package_path: pkg,
        package_cached: cached,
        kind: 'package',
        auto_instantiated: !!auto_instantiate,
        added_objects: describeAdded(added, before, sceneEditor),
        package_folders: packageFolders,
        resources,
      };
    } finally {
      this.applying = false;
    }
  }
}

const METHODS = {
  self_check: 'selfCheck',
  library_nav: 'nav',
  library_list: 'list',
  library_apply: 'apply',
};

module.exports = { Library, slim, REQUIRED, METHODS };
