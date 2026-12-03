'use strict';
// Use the same ZIP implementation in Node and inside the editor. getData verifies each entry's CRC.
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

function readArchive(file) {
  const zip = new AdmZip(file);
  const files = new Map();
  const names = new Set();
  for (const entry of zip.getEntries()) {
    const name = entry.entryName;
    const parts = name.replace(/\/$/, '').split('/');
    const key = process.platform === 'win32' ? name.toLowerCase() : name;
    if (!name || path.posix.isAbsolute(name) || path.win32.isAbsolute(name) || name.includes('\\') || /[\u0000-\u001f:*?]/.test(name) || (process.platform === 'win32' && parts.some(p => /[<>"|]/.test(p) || /[. ]$/.test(p) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) || parts.some((p) => !p || p === '.' || p === '..') || names.has(key)) throw Error(`ZIP_UNSAFE_OR_DUPLICATE_ENTRY: ${name}`);
    names.add(key);
    // Never materialize ZIP symlinks as filesystem links.
    if (((entry.header.attr >>> 16) & 0xf000) === 0xa000) throw Error(`ZIP_SYMLINK_ENTRY: ${name}`);
    const bytes = entry.getData();
    if (!entry.isDirectory) files.set(name, bytes);
  }
  return files;
}

function writeArchive(directory, file, { files } = {}) {
  const zip = new AdmZip();
  if (files) {
    for (const name of files) zip.addLocalFile(path.join(directory, name), '', name);
  } else zip.addLocalFolder(directory);
  zip.writeZip(file);
  readArchive(file);
}

function extractArchive(file, directory) {
  const entries = readArchive(file);
  for (const [name, bytes] of entries) {
    const dest = path.join(directory, ...name.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
}

module.exports = { readArchive, writeArchive, extractArchive };
