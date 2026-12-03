import * as macos from './macos.mjs';
import * as windows from './windows.mjs';

const platform = process.platform === 'win32' ? windows : macos;
export const { openWithApp, frontApp, activateApp, startTimes } = platform;
export const isEditorApp = (app) => app?.editor === true || /^com\.ies\.dyeh(\.|$)/.test(app?.bundle_id || '');
export const appKey = (app) => app.bundle_id || app.exe_path || `hwnd:${app.hwnd}`;
