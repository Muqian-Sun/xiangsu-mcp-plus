// Every temp dir a test file creates lives under one root that is removed when the test process exits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-test-'));
process.on('exit', () => fs.rmSync(ROOT, { recursive: true, force: true }));

export const tmpdir = (prefix) => fs.mkdtempSync(path.join(ROOT, prefix));

// Every test file imports this module first, so the plugin state directory (live editor windows,
// download registry) points at an empty folder before src/ modules read it: tests never see the
// windows of an editor running on this machine.
process.env.XIANGSU_MCP_PLUS_STATE = tmpdir('xs-state-');
// Model the Windows installation layout without any executable editor code. Both the user-data
// directory and app root stay isolated: automatic installation fails at the absent Plugins folder,
// never repointing the real editor's plugin at a test checkout.
process.env.XIANGSU_APP = path.join(ROOT, 'no-editor.app');
process.env.XIANGSU_USER_DATA = tmpdir('xs-user-data-');
if (process.platform === 'win32') {
  const resources = path.join(process.env.XIANGSU_APP, 'Resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(process.env.XIANGSU_APP, 'Douyin AR.exe'), 'not an executable');
  fs.writeFileSync(path.join(resources, 'dyeh-version.json'), JSON.stringify({ version: '0.0.0' }));
}
