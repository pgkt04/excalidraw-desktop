const fs = require('node:fs/promises');
const { WebContentsView } = require('electron');
const { drawingExtension } = require('./paths');

async function convertSvg(method, input) {
  const view = new WebContentsView({ webPreferences: { sandbox: true } });
  const contents = view.webContents;
  try {
    await contents.loadURL('app://bundle/desktop-svg.html');
    return await contents.executeJavaScript(`window.${method}(${JSON.stringify(input)})`);
  } finally {
    contents.close();
  }
}

async function readDrawing(filePath) {
  const extension = drawingExtension(filePath);
  if (!extension) throw new Error('Choose a .excalidraw or .excalidraw.svg file.');
  const text = await fs.readFile(filePath, 'utf8');
  let data;
  if (extension === '.excalidraw.svg') {
    data = await convertSvg('readDrawing', text);
  } else {
    data = JSON.parse(text);
  }
  if (data?.type !== 'excalidraw' || !Array.isArray(data.elements)) {
    throw new Error('The file does not contain an Excalidraw scene.');
  }
  return { elements: data.elements, appState: data.appState || {}, files: data.files || {} };
}

async function writeDrawing(filePath, data, { exclusive = false } = {}) {
  const extension = drawingExtension(filePath);
  if (!extension) throw new Error('Save as .excalidraw or .excalidraw.svg.');
  const text = extension === '.excalidraw.svg'
    ? await convertSvg('renderDrawing', data)
    : JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://excalidraw.com', ...data }, null, 2);
  await fs.writeFile(filePath, text, { flag: exclusive ? 'wx' : 'w' });
}

module.exports = { readDrawing, writeDrawing };
