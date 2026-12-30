const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { drawingExtension, sanitizeBaseName, computeNewFilePath, sanitizeFileName } = require('../drawing/paths');

test('drawing extensions match complete, case-insensitive suffixes only', () => {
  assert.equal(drawingExtension('diagram.v2.EXCALIDRAW'), '.excalidraw');
  assert.equal(drawingExtension('diagram.Excalidraw.SvG'), '.excalidraw.svg');
  assert.equal(drawingExtension('drawing.svg'), '');
  assert.equal(drawingExtension('drawing.excalidraw.svg.bak'), '');
  assert.equal(drawingExtension('drawing.excalidraw.png'), '');
});

test('sanitizing a pasted file name leaves just one usable stem', () => {
  assert.equal(sanitizeBaseName('  Flow:<chart> v1.2 .EXCALIDRAW.SVG. '), 'Flowchart v1.2');
  assert.equal(sanitizeBaseName('Plan.excalidraw.svg.excalidraw'), 'Plan');
  assert.equal(sanitizeBaseName('COM1.excalidraw.svg'), '');
  assert.equal(sanitizeBaseName('.excalidraw.svg'), '');
});

test('renaming cannot change the format or duplicate its extension', () => {
  const svg = path.join('drawings', 'old.Excalidraw.SVG');
  assert.equal(sanitizeFileName('Plan', svg), 'Plan.Excalidraw.SVG');
  assert.equal(sanitizeFileName('Plan.excalidraw', svg), 'Plan.Excalidraw.SVG');
  assert.equal(sanitizeFileName('Plan.EXCALIDRAW.svg', svg), 'Plan.Excalidraw.SVG');
  assert.equal(sanitizeFileName('Plan.excalidraw.svg', 'old.excalidraw'), 'Plan.excalidraw');
  assert.equal(sanitizeFileName('..', svg), '');
  assert.equal(sanitizeFileName('Plan', 'old.svg'), '');
});

test('new drawings resolve collisions only within the requested format', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawing-paths-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'PLAN.EXCALIDRAW.SVG'), '');
  fs.writeFileSync(path.join(dir, 'Plan (2).excalidraw.svg'), '');

  assert.equal(computeNewFilePath(dir, 'Plan.excalidraw.svg', '.excalidraw.svg'), path.join(dir, 'Plan (3).excalidraw.svg'));
  assert.equal(computeNewFilePath(dir, 'Plan.Excalidraw.Svg', '.excalidraw'), path.join(dir, 'Plan.excalidraw'));
  assert.equal(computeNewFilePath(dir, 'NUL', '.excalidraw.svg'), path.join(dir, 'Untitled.excalidraw.svg'));
});
