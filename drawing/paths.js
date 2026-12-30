const DRAWING_SUFFIX = /\.excalidraw(?:\.svg)?$/i;
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9])(?:\.|$)/i;
const MAX_BASENAME_LENGTH = 150;

function drawingExtension(name) {
  return name.match(DRAWING_SUFFIX)?.[0].toLowerCase() || '';
}

function cleanFileName(name) {
  return String(name || '').replace(/[\\/:*?"<>|\x00-\x1F]/g, '').trim().replace(/[. ]+$/, '');
}

function sanitizeBaseName(name) {
  let base = cleanFileName(name);
  while (DRAWING_SUFFIX.test(base)) {
    base = base.replace(DRAWING_SUFFIX, '').replace(/[. ]+$/, '');
  }
  if (WINDOWS_RESERVED_NAME.test(base)) return '';
  return base.slice(0, MAX_BASENAME_LENGTH);
}

function availableFileName(base, extension, existingNames) {
  let name = base + extension;
  for (let counter = 2; existingNames.has(name.toLowerCase()); counter++) {
    name = `${base} (${counter})${extension}`;
  }
  return name;
}

if (typeof module !== 'undefined') {
  const fs = require('fs');
  const path = require('path');

  function computeNewFilePath(dir, baseName, extension) {
    const base = sanitizeBaseName(baseName) || 'Untitled';
    const existingNames = new Set();
    for (const name of fs.readdirSync(dir)) existingNames.add(name.toLowerCase());
    return path.join(dir, availableFileName(base, extension, existingNames));
  }

  function sanitizeFileName(name, oldPath) {
    const base = sanitizeBaseName(name);
    const suffix = oldPath.match(DRAWING_SUFFIX)?.[0];
    return base && suffix ? base + suffix : '';
  }

  module.exports = { drawingExtension, sanitizeBaseName, computeNewFilePath, sanitizeFileName };
}
