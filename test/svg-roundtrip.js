const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'excalidraw-test-'));
  try {
    const { status, error } = require('node:child_process').spawnSync(require('electron'), [__filename, root, ...process.argv.slice(2)], {
      stdio: 'inherit', timeout: 40000,
    });
    if (error) throw error;
    process.exitCode = status ?? 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  return;
}

const { app, BrowserWindow, Menu, nativeImage } = require('electron');
const { readDrawing, writeDrawing } = require('../drawing/files');
const root = process.argv[2];
const online = process.argv.includes('--online');
const profile = path.join(root, 'profile');
fs.mkdirSync(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
if (!online) app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');

async function run() {
  const filePath = path.join(root, 'test.excalidraw.svg');
  const dataURL = nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 }).toDataURL();
  const image = {
    type: 'image', id: 'red', fileId: 'pixel', status: 'saved', x: 120, y: 160,
    width: 100, height: 100, scale: [1, 1], version: 1, versionNonce: 1, seed: 1,
  };
  const scene = {
    type: 'excalidraw', version: 2, elements: [image], appState: {},
    files: { pixel: { id: 'pixel', mimeType: 'image/png', created: 1, dataURL } },
  };
  const payload = Buffer.from(JSON.stringify(scene)).toString('base64');
  fs.writeFileSync(filePath, `<svg xmlns="http://www.w3.org/2000/svg"><metadata><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-start -->${payload}<!-- payload-end --></metadata></svg>`);
  const plainPath = path.join(root, 'plain.excalidraw.svg');
  fs.writeFileSync(plainPath, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  process.argv.push(filePath);
  const created = once(app, 'browser-window-created');
  require('../index');
  const [, win] = await created;
  const [sidebar, editor] = win.contentView.children.map((view) => view.webContents);
  await once(sidebar, 'did-finish-load');
  await sidebar.executeJavaScript(`new Promise(resolve => {
    window.workspaceAPI.onCurrentFileChanged(resolve);
    window.workspaceAPI.getInitialState().then(state => { if (state.currentFilePath) resolve(); });
  })`);
  assert.equal(editor.getURL(), online ? 'https://excalidraw.com/' : 'app://bundle/');
  console.log('Opened embedded scene in', editor.getURL());
  assert.equal(await sidebar.executeJavaScript(`document.querySelector('.file-row.active')?.dataset.path`), filePath);
  await assert.rejects(readDrawing(plainPath), /Embed scene/);
  const redPixels = await editor.executeJavaScript(`new Promise(resolve => {
    const check = () => {
      for (const canvas of document.querySelectorAll('canvas')) {
        const ctx = canvas.getContext('2d');
        if (!ctx || !canvas.width || !canvas.height) continue;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let red = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] === 255 && pixels[i+1] === 0 && pixels[i+2] === 0 && pixels[i+3] === 255) red++;
        }
        if (red > 100) return resolve(red);
      }
      requestAnimationFrame(check);
    };
    check();
  })`);
  console.log(`Embedded PNG visible (${redPixels} red pixels); plain SVG rejected`);
  editor.focus();
  editor.sendInputEvent({ type: 'keyDown', keyCode: 'R' });
  editor.sendInputEvent({ type: 'keyUp', keyCode: 'R' });
  editor.sendInputEvent({ type: 'mouseDown', x: 450, y: 400, button: 'left', clickCount: 1 });
  editor.sendInputEvent({ type: 'mouseMove', x: 580, y: 500, modifiers: ['leftButtonDown'] });
  editor.sendInputEvent({ type: 'mouseUp', x: 580, y: 500, button: 'left', clickCount: 1 });
  await editor.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve()))');
  assert.equal(await sidebar.executeJavaScript('window.workspaceAPI.saveCurrent()'), true);
  const svg = fs.readFileSync(filePath, 'utf8');
  assert.match(svg, /<image\b/);
  assert.ok(svg.includes(dataURL));
  assert.match(svg, /<path\b/);
  const edited = await readDrawing(filePath);
  assert.deepEqual(edited.elements.map((element) => element.type), ['image', 'rectangle']);
  assert.equal(edited.files.pixel.dataURL, dataURL);
  const jsonPath = path.join(root, 'other.excalidraw');
  await writeDrawing(jsonPath, edited);
  assert.deepEqual(await readDrawing(jsonPath), edited);
  console.log('Edited SVG contains visible shapes and an editable scene; JSON round trip passed');

  const menu = Menu.getApplicationMenu();
  menu.getMenuItemById('show-file-sidebar').click(undefined, win);
  assert.equal(win.contentView.children[0].getVisible(), false);
  editor.focus();
  const modifiers = [process.platform === 'darwin' ? 'meta' : 'control', 'shift'];
  for (const type of ['keyDown', 'keyUp']) editor.sendInputEvent({ type, keyCode: 'E', modifiers });
  const click = async (selector) => {
    const point = await editor.executeJavaScript(`new Promise(resolve => {
      const find = () => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return requestAnimationFrame(find);
        el.scrollIntoView({ block: 'nearest' });
        const { x, y, width, height } = el.getBoundingClientRect();
        resolve({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) });
      };
      find();
    })`);
    for (const type of ['mouseDown', 'mouseUp']) editor.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
  };
  if (online) await click('input[name="exportFileType"][aria-label="SVG"]');
  await click('#desktopSvgDefault');
  assert.equal(await editor.executeJavaScript(`document.querySelector('#desktopSvgDefault').checked`), true);
  assert.equal(await editor.executeJavaScript(`document.querySelector('#exportEmbedSwitch').checked`), false);
  for (const type of ['keyDown', 'keyUp']) editor.sendInputEvent({ type, keyCode: 'Escape' });
  const dialogCreated = once(app, 'browser-window-created');
  const newFile = sidebar.executeJavaScript('window.workspaceAPI.newFile()');
  const [, dialog] = await dialogCreated;
  await once(dialog.webContents, 'did-finish-load');
  assert.equal(await dialog.webContents.executeJavaScript(`document.querySelector('#file-extension').value`), '.excalidraw.svg');
  await dialog.webContents.executeJavaScript(`document.querySelector('#name-input').value = 'test'; document.querySelector('#create-btn').click()`);
  assert.equal(await newFile, true);
  const blank = path.join(root, 'test (2).excalidraw.svg');
  assert.deepEqual((await readDrawing(blank)).elements, []);
  assert.equal(await sidebar.executeJavaScript(`window.workspaceAPI.openFile(${JSON.stringify(filePath)})`), true);
  assert.equal(await editor.executeJavaScript(`JSON.parse(localStorage.getItem('excalidraw')).length`), 2);
  console.log('Default SVG, New File, collision handling and sidebar reopen passed');
}

function finish(code) {
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  app.exit(code);
}

setTimeout(() => {
  console.error('Timed out waiting for the SVG round trip');
  finish(1);
}, 30000).unref();
run().then(() => finish(0), (error) => {
  console.error(error);
  finish(1);
});
