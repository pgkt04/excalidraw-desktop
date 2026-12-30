const { app, BrowserWindow, WebContentsView, Menu, Notification, dialog, screen, shell, ipcMain, protocol, net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { readCanvas, setCanvas } = require('./drawing/canvas');
const { readDrawing, writeDrawing } = require('./drawing/files');
const { drawingExtension, computeNewFilePath, sanitizeFileName } = require('./drawing/paths');

const GITHUB_OWNER = 'pgkt04';
const GITHUB_REPO = 'excalidraw-desktop';
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const UPDATE_STATE_FILE = 'update-state.json';
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const WINDOW_STATE_FILE = 'window-state.json';
const WORKSPACE_STATE_FILE = 'workspace-state.json';
const DEFAULT_WINDOW_BOUNDS = { width: 1300, height: 900 };
const SIDEBAR_WIDTH = 260;
const SIDEBAR_COLLAPSED_WIDTH = 28;
const EXCALIDRAW_ORIGIN = 'https://excalidraw.com';
const EXCALIDRAW_URL = `${EXCALIDRAW_ORIGIN}/`;
const BUNDLE_ORIGIN = 'app://bundle';
const BUNDLE_URL = `${BUNDLE_ORIGIN}/`;
const BUNDLE_DIR = path.join(__dirname, 'app-bundle');
const HAS_BUNDLE = fs.existsSync(path.join(BUNDLE_DIR, 'index.html'));
const JSON_EXTENSION = '.excalidraw';
const SVG_EXTENSION = '.excalidraw.svg';
const SVG_FILTER = process.platform === 'darwin' ? 'svg' : 'excalidraw.svg';
const CONTENT_ORIGINS = new Set([EXCALIDRAW_ORIGIN, BUNDLE_ORIGIN]);
const ERR_ABORTED = -3;
const FONT_CACHE_DELAY_MS = 5000;
const FONTS_CACHED_KEY = 'excalidraw-desktop-fonts-cached';

// Track file paths requested before the app is ready (macOS open-file can fire early)
let pendingFilePath = null;
let updateCheckPromise = null;

// Per-window state: { win, contentView, sidebarView, sidebarVisible, workspaceDir, currentFilePath, lastSavedSnapshotHash, forceClosing }
const windowState = new Map();
let sidebarEnabled = loadWorkspaceState().sidebarEnabled !== false;
// Per-directory watchers, refcounted across windows: dir -> { watcher, subscribers: Set<winId>, debounceTimer }
const workspaceWatchers = new Map();
// In-flight New File dialogs, keyed by the dialog window's webContents.id: -> { resolve, existingNames }
const pendingNewFileDialogs = new Map();

function normalizeVersion(version) {
  return String(version || '')
    .replace(/^v\.?/i, '')
    .split('-')[0];
}

function compareVersions(a, b) {
  const left = normalizeVersion(a).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = normalizeVersion(b).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);

  for (let i = 0; i < length; i++) {
    if ((left[i] || 0) > (right[i] || 0)) return 1;
    if ((left[i] || 0) < (right[i] || 0)) return -1;
  }

  return 0;
}

function getUpdateStatePath() {
  return path.join(app.getPath('userData'), UPDATE_STATE_FILE);
}

function loadUpdateState() {
  try {
    return JSON.parse(fs.readFileSync(getUpdateStatePath(), 'utf8'));
  } catch {
    return {};
  }
}

function saveUpdateState(state) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getUpdateStatePath(), JSON.stringify(state, null, 2));
  } catch (err) {
    console.error('Failed to save update state:', err);
  }
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), WINDOW_STATE_FILE);
}

function boundsIntersect(bounds, workArea) {
  return (
    bounds.x < workArea.x + workArea.width &&
    bounds.x + bounds.width > workArea.x &&
    bounds.y < workArea.y + workArea.height &&
    bounds.y + bounds.height > workArea.y
  );
}

function isValidWindowBounds(bounds) {
  if (!bounds) return false;

  for (const key of ['x', 'y', 'width', 'height']) {
    if (!Number.isFinite(bounds[key])) return false;
  }

  if (bounds.width <= 0 || bounds.height <= 0) return false;

  return screen.getAllDisplays().some((display) => boundsIntersect(bounds, display.workArea));
}

function loadWindowState() {
  try {
    const state = JSON.parse(fs.readFileSync(getWindowStatePath(), 'utf8'));
    if (isValidWindowBounds(state.bounds)) return state;
  } catch {
    // Missing or invalid state should fall back to Electron's centered default.
  }
  return {};
}

function saveWindowState(win) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(
      getWindowStatePath(),
      JSON.stringify(
        {
          bounds: win.getNormalBounds(),
          isMaximized: win.isMaximized(),
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error('Failed to save window state:', err);
  }
}

function getWorkspaceStatePath() {
  return path.join(app.getPath('userData'), WORKSPACE_STATE_FILE);
}

function loadWorkspaceState() {
  try {
    return JSON.parse(fs.readFileSync(getWorkspaceStatePath(), 'utf8'));
  } catch {
    return {};
  }
}

function defaultExtension() {
  return loadWorkspaceState().defaultExtension === SVG_EXTENSION ? SVG_EXTENSION : JSON_EXTENSION;
}

function saveWorkspaceState(state) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getWorkspaceStatePath(), JSON.stringify(state, null, 2));
  } catch (err) {
    console.error('Failed to save workspace state:', err);
  }
}

async function fetchLatestRelease() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`GitHub release check failed: ${response.status} ${response.statusText}`);
    }

    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

function showUpdateNotification(release) {
  if (!Notification.isSupported()) return false;

  const latestVersion = normalizeVersion(release.tag_name);
  const notification = new Notification({
    title: `Excalidraw ${latestVersion} available`,
    body: `Current version ${app.getVersion()}. Click to open release page.`,
  });

  notification.once('click', () => {
    void shell.openExternal(release.html_url || RELEASES_PAGE_URL).catch((err) => {
      console.error('Failed to open release page:', err);
    });
  });

  notification.show();
  return true;
}

function showUpdateDialog(release) {
  const latestVersion = normalizeVersion(release.tag_name);
  dialog
    .showMessageBox({
      type: 'info',
      title: `Excalidraw ${latestVersion} available`,
      message: `Excalidraw ${latestVersion} is available.`,
      detail: `Current version ${app.getVersion()}.`,
      buttons: ['Open Release', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) {
        return shell.openExternal(release.html_url || RELEASES_PAGE_URL);
      }
      return undefined;
    })
    .catch((err) => {
      console.error('Failed to show update dialog:', err);
    });
}

function showNoUpdateDialog() {
  void dialog
    .showMessageBox({
      type: 'info',
      title: 'No Updates Available',
      message: 'Excalidraw is up to date.',
      detail: `Current version ${app.getVersion()}.`,
      buttons: ['OK'],
    })
    .catch((err) => {
      console.error('Failed to show update dialog:', err);
    });
}

async function checkForUpdates({ force = false } = {}) {
  if (updateCheckPromise && !force) return updateCheckPromise;
  if (!force && !app.isPackaged) return;

  updateCheckPromise = (async () => {
    const state = loadUpdateState();
    const now = Date.now();

    if (!force && state.lastCheckAt && now - state.lastCheckAt < UPDATE_CHECK_INTERVAL_MS) {
      return;
    }

    try {
      const release = await fetchLatestRelease();
      const latestVersion = normalizeVersion(release.tag_name);
      const currentVersion = normalizeVersion(app.getVersion());

      if (!latestVersion || compareVersions(latestVersion, currentVersion) <= 0) {
        if (force) {
          showNoUpdateDialog();
        }
        saveUpdateState({
          ...state,
          lastCheckAt: now,
        });
        return;
      }

      if (!force && state.lastNotifiedVersion === latestVersion) {
        saveUpdateState({
          ...state,
          lastCheckAt: now,
        });
        return;
      }

      const notified = force ? true : showUpdateNotification(release);
      if (force) {
        showUpdateDialog(release);
      }
      saveUpdateState({
        ...state,
        lastCheckAt: now,
        lastNotifiedVersion: notified ? latestVersion : state.lastNotifiedVersion,
        lastNotifiedAt: notified ? now : state.lastNotifiedAt,
      });
    } catch (err) {
      console.error('Update check failed:', err);
      if (force) {
        dialog.showErrorBox('Update Check Failed', err.message || String(err));
      }
      saveUpdateState({
        ...state,
        lastCheckAt: now,
      });
    }
  })().finally(() => {
    updateCheckPromise = null;
  });

  return updateCheckPromise;
}

// Parse a file path from argv (skip electron/app executable entries)
function getFilePathFromArgv(argv) {
  // In packaged app: argv = [appPath, ...args]
  // In dev (npm start): argv = [electron, '.', ...args]
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg && !arg.startsWith('-') && drawingExtension(arg)) {
      const resolved = path.resolve(arg);
      if (fs.existsSync(resolved)) {
        return resolved;
      }
    }
  }
  return null;
}

function contentWebContentsFor(win) {
  const state = windowState.get(win.id);
  return state ? state.contentView.webContents : win.webContents;
}

// executeJavaScript() can occasionally never settle (neither resolve nor reject) —
// e.g. when called in close proximity to another in-flight call on the same
// webContents, such as right after a reload triggered by loadFileIntoWindow.
// Race it against a timeout so callers never hang indefinitely.
function withTimeout(promise, ms, onTimeoutMessage) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      console.error(onTimeoutMessage);
      resolve(undefined);
    }, ms);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        console.error(onTimeoutMessage, err);
        resolve(undefined);
      },
    );
  });
}

async function readCanvasStateFromWindow(win) {
  const contents = contentWebContentsFor(win);
  if (!CONTENT_ORIGINS.has(contents.mainFrame.origin)) return null;
  return (await withTimeout(readCanvas(contents), 8000, 'Failed to read the drawing:')) ?? null;
}

// Loading an image changes its status and revision, not the drawing. Its fileId identifies the content.
function hashContent({ elements }) {
  const drawing = elements.map((element) => {
    if (element.type !== 'image') return element;
    const { status, version, versionNonce, updated, ...image } = element;
    return image;
  });
  return crypto.createHash('sha256').update(JSON.stringify(drawing)).digest('hex');
}

async function hashCanvasState(win) {
  const data = await readCanvasStateFromWindow(win);
  if (data === null) return null;
  return hashContent(data);
}

// Right after a fresh load/reload, excalidraw.com's own app can still be
// restoring/normalizing elements and re-writing them to localStorage via its
// debounced autosave for a brief moment after 'did-finish-load' fires. Hashing
// immediately can capture a pre-normalization snapshot as the baseline, which
// will then never match the (already-normalized) live state read on the next
// dirty-check — a false-positive "unsaved changes" prompt on the very next
// file switch. Poll until two consecutive reads agree (or give up) so the
// baseline reflects the settled state.
async function waitForStableCanvasHash(win, { intervalMs = 150, maxWaitMs = 1500 } = {}) {
  let previous = await hashCanvasState(win);
  const deadline = Date.now() + maxWaitMs;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    const current = await hashCanvasState(win);
    if (current === previous) return current;
    previous = current;
  }

  return previous;
}

async function hasUnsavedChanges(win) {
  const state = windowState.get(win.id);
  if (!state) return false;

  const data = await readCanvasStateFromWindow(win);
  if (data === null) return true;

  if (state.lastSavedSnapshotHash === null) {
    // Never saved yet: only consider it dirty if there's actually something drawn.
    return Array.isArray(data.elements) && data.elements.length > 0;
  }

  return hashContent(data) !== state.lastSavedSnapshotHash;
}

async function loadFileIntoWindow(win, filePath) {
  const state = windowState.get(win.id);
  if (!state || state.saving) return false;
  const contents = state.contentView.webContents;
  const load = Symbol();
  state.loading = load;
  try {
    const data = filePath ? await readDrawing(filePath) : { elements: [], appState: {}, files: {} };
    if (state.loading !== load || !CONTENT_ORIGINS.has(contents.mainFrame.origin)) return false;
    const stored = await withTimeout(setCanvas(contents, data).then(() => true), 8000, 'Failed to load the drawing:');
    if (!stored) throw new Error('Could not load the drawing and its images into the editor.');
    const reloaded = await withTimeout(new Promise((resolve) => {
      onceContentLoaded(contents, () => resolve(true));
      contents.reload();
    }), 15000, 'Timed out reloading the drawing.');
    if (!reloaded || state.loading !== load || win.isDestroyed()) return false;
    state.currentFilePath = filePath || null;
    if (filePath) {
      state.lastSavedSnapshotHash = await waitForStableCanvasHash(win);
      win.setTitle(`${path.basename(filePath)} — Excalidraw`);
      notifyCurrentFileChanged(win);
    }
    return true;
  } catch (err) {
    dialog.showErrorBox('Open Failed', err.message || String(err));
    return false;
  } finally {
    if (state.loading === load) state.loading = null;
  }
}

async function openFileInWindow(win, filePath) {
  const state = win && windowState.get(win.id);
  if (!filePath || !state || state.loading || state.saving) return false;

  if (await hasUnsavedChanges(win)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: 'Do you want to save the changes you made?',
      detail: "Your changes will be lost if you don't save them.",
    });

    if (response === 2) return false; // Cancel
    if (response === 0) {
      const saved = await saveCurrentWindow(win);
      if (!saved) return false;
    }
  }

  return loadFileIntoWindow(win, filePath);
}

async function chooseSavePath(win, state) {
  const extension = defaultExtension();
  const base = state.currentFilePath
    ? path.basename(state.currentFilePath).slice(0, -drawingExtension(state.currentFilePath).length)
    : 'Untitled';
  const filters = [
    { name: 'Excalidraw drawing', extensions: ['excalidraw'] },
    { name: 'SVG with embedded scene', extensions: [SVG_FILTER] },
  ];
  if (extension === SVG_EXTENSION) filters.reverse();
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(state.workspaceDir || app.getPath('documents'), base + extension),
    filters,
  });
  if (canceled || !filePath) return null;
  if (drawingExtension(filePath)) return filePath;
  const target = /\.svg$/i.test(filePath) ? filePath.slice(0, -4) + SVG_EXTENSION : filePath + extension;
  if (fs.existsSync(target)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Replace "${path.basename(target)}"?`,
    });
    if (response !== 0) return null;
  }
  return target;
}

async function saveCurrentWindow(win, saveAs = false) {
  const state = windowState.get(win.id);
  if (!state || state.loading || state.saving) return false;
  state.saving = true;
  try {
    const target = saveAs || !state.currentFilePath ? await chooseSavePath(win, state) : state.currentFilePath;
    if (!target) return false;
    const data = await readCanvasStateFromWindow(win);
    if (!data) throw new Error('Could not read the drawing and its images. The file was not changed.');
    await writeDrawing(target, data);
    state.lastSavedSnapshotHash = hashContent(data);
    if (state.currentFilePath !== target) {
      state.currentFilePath = target;
      win.setTitle(`${path.basename(target)} — Excalidraw`);
      notifyCurrentFileChanged(win);
    }
    const dir = path.dirname(target);
    if (dir !== state.workspaceDir) {
      setWorkspace(win, dir);
      saveWorkspaceState({ ...loadWorkspaceState(), lastWorkspaceDir: dir });
    } else {
      refreshFileList(win);
    }
    return true;
  } catch (err) {
    dialog.showErrorBox('Save Failed', err.message || String(err));
    return false;
  } finally {
    state.saving = false;
  }
}

function scanWorkspaceFiles(dir) {
  if (!dir) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && drawingExtension(entry.name))
      .map((entry) => {
        const filePath = path.join(dir, entry.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(filePath).mtimeMs;
        } catch {
          // Ignore races with concurrent deletion.
        }
        return { path: filePath, mtimeMs };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  } catch (err) {
    console.error('Failed to scan workspace folder:', err);
    return [];
  }
}

function notifyFilesChanged(win) {
  const state = windowState.get(win.id);
  if (!state) return;
  state.sidebarView.webContents.send('workspace:filesChanged', scanWorkspaceFiles(state.workspaceDir));
}

function notifyWorkspaceChanged(win) {
  const state = windowState.get(win.id);
  if (!state) return;
  state.sidebarView.webContents.send('workspace:changed', state.workspaceDir);
}

function notifyCurrentFileChanged(win) {
  const state = windowState.get(win.id);
  if (!state) return;
  state.sidebarView.webContents.send('workspace:currentFileChanged', state.currentFilePath);
}

function refreshFileList(win) {
  notifyFilesChanged(win);
}

function debounceRefresh(dir, entry) {
  if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
  entry.debounceTimer = setTimeout(() => {
    entry.debounceTimer = null;
    for (const winId of entry.subscribers) {
      const state = windowState.get(winId);
      if (state) notifyFilesChanged(state.win);
    }
  }, 200);
}

function watchWorkspace(dir, winId) {
  if (!dir) return;

  const existing = workspaceWatchers.get(dir);
  if (existing) {
    existing.subscribers.add(winId);
    return;
  }

  const entry = { subscribers: new Set([winId]), debounceTimer: null, watcher: null };
  try {
    entry.watcher = fs.watch(dir, { persistent: true }, () => debounceRefresh(dir, entry));
  } catch (err) {
    console.error('Failed to watch workspace folder:', err);
  }
  workspaceWatchers.set(dir, entry);
}

function unwatchWorkspace(dir, winId) {
  if (!dir) return;
  const entry = workspaceWatchers.get(dir);
  if (!entry) return;

  entry.subscribers.delete(winId);
  if (entry.subscribers.size === 0) {
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    if (entry.watcher) entry.watcher.close();
    workspaceWatchers.delete(dir);
  }
}

function setWorkspace(win, dir) {
  const state = windowState.get(win.id);
  if (!state) return;

  if (state.workspaceDir && state.workspaceDir !== dir) {
    unwatchWorkspace(state.workspaceDir, win.id);
  }

  state.workspaceDir = dir || null;

  if (state.workspaceDir) {
    watchWorkspace(state.workspaceDir, win.id);
  }

  notifyWorkspaceChanged(win);
  notifyFilesChanged(win);
}

async function chooseWorkspaceFolder(win) {
  if (!win) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'],
  });
  if (canceled || !filePaths || !filePaths[0]) return;

  const dir = filePaths[0];
  setWorkspace(win, dir);
  saveWorkspaceState({ ...loadWorkspaceState(), lastWorkspaceDir: dir });
}

async function openFileDialogInWindow(win) {
  if (!win) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Excalidraw drawings', extensions: ['excalidraw', SVG_FILTER] }],
  });
  if (canceled || !filePaths[0]) return;
  await openFileInWindow(win, filePaths[0]);
}

// Includes time down to the second so repeated "New File" calls in the same
// minute (e.g. blank-name submits) don't collide and fall through to the
// " (2)", " (3)", ... suffix.
function formatDateForFilename(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}_${hours}-${minutes}-${seconds}`;
}

function promptForNewFileName(parentWin, defaultName, existingNames) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const dialogWin = new BrowserWindow({
      width: 420,
      height: 220,
      resizable: false,
      minimizable: false,
      maximizable: false,
      modal: true,
      parent: parentWin,
      show: false,
      title: 'New File',
      webPreferences: {
        preload: path.join(__dirname, 'dialogs', 'new-file-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    // Windows/Linux would otherwise inherit the app's full menu bar on this tiny window.
    dialogWin.setMenu(null);

    // Captured up front: by the time 'closed' fires, dialogWin.webContents has
    // already been destroyed, so re-reading .webContents.id there throws.
    const webContentsId = dialogWin.webContents.id;
    pendingNewFileDialogs.set(webContentsId, { resolve: settle, existingNames });

    dialogWin.on('closed', () => {
      pendingNewFileDialogs.delete(webContentsId);
      settle(null);
    });

    dialogWin.once('ready-to-show', () => dialogWin.show());

    dialogWin.loadFile(path.join(__dirname, 'dialogs', 'new-file-dialog.html'), {
      query: { default: defaultName, extension: defaultExtension() },
    });
  });
}

async function createNewFileInWindow(win) {
  const state = windowState.get(win.id);
  if (!state || !state.workspaceDir) return false;

  const defaultName = `drawing_${formatDateForFilename()}`;
  let newPath;
  try {
    const existingNames = fs.readdirSync(state.workspaceDir).map((name) => name.toLowerCase());
    const name = await promptForNewFileName(win, defaultName, existingNames);
    if (name === null) return false;
    newPath = computeNewFilePath(state.workspaceDir, name, drawingExtension(name) || defaultExtension());
    await writeDrawing(newPath, { elements: [], appState: {}, files: {} }, { exclusive: true });
  } catch (err) {
    dialog.showErrorBox('New File Failed', err.message || String(err));
    return false;
  }

  refreshFileList(win);
  return openFileInWindow(win, newPath);
}

async function renameFileInWindow(win, oldPath, newName) {
  const state = windowState.get(win.id);
  if (!state || !state.workspaceDir) return false;

  const sanitized = sanitizeFileName(newName, oldPath);
  if (!sanitized) return false;

  const newPath = path.join(state.workspaceDir, sanitized);
  if (newPath === oldPath) return true;

  // On case-insensitive filesystems (macOS/Windows) a case-only rename makes
  // existsSync(newPath) match the file being renamed itself — allow that case
  // through so users can fix capitalization.
  const isCaseOnlyRename = newPath.toLowerCase() === oldPath.toLowerCase();
  if (!isCaseOnlyRename && fs.existsSync(newPath)) {
    dialog.showErrorBox('Rename Failed', `A file named "${sanitized}" already exists.`);
    return false;
  }

  try {
    fs.renameSync(oldPath, newPath);
  } catch (err) {
    dialog.showErrorBox('Rename Failed', err.message || String(err));
    return false;
  }

  if (state.currentFilePath === oldPath) {
    state.currentFilePath = newPath;
    win.setTitle(`${path.basename(newPath)} — Excalidraw`);
    notifyCurrentFileChanged(win);
  }

  refreshFileList(win);
  return true;
}

async function deleteFileInWindow(win, filePath) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Move to Trash', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Delete "${path.basename(filePath)}"?`,
    detail: 'The file will be moved to the trash.',
  });
  if (response !== 0) return false;

  try {
    await shell.trashItem(filePath);
  } catch (err) {
    dialog.showErrorBox('Delete Failed', err.message || String(err));
    return false;
  }

  const state = windowState.get(win.id);
  if (state) {
    if (state.currentFilePath === filePath) {
      state.currentFilePath = null;
      win.setTitle('Excalidraw');
      notifyCurrentFileChanged(win);
    }
    refreshFileList(win);
  }
  return true;
}

function layoutViews(win) {
  const state = windowState.get(win.id);
  if (!state) return;

  const { width, height } = win.contentView.getBounds();
  let sidebarWidth = 0;
  if (sidebarEnabled) {
    sidebarWidth = state.sidebarVisible ? SIDEBAR_WIDTH : SIDEBAR_COLLAPSED_WIDTH;
    state.sidebarView.setBounds({ x: 0, y: 0, width: sidebarWidth, height });
  }
  state.contentView.setBounds({ x: sidebarWidth, y: 0, width: Math.max(0, width - sidebarWidth), height });
}

function setSidebarEnabled(enabled) {
  if (enabled === sidebarEnabled) return;
  sidebarEnabled = enabled;
  saveWorkspaceState({ ...loadWorkspaceState(), sidebarEnabled });
  menu.getMenuItemById('show-file-sidebar').checked = enabled;
  menu.getMenuItemById('toggle-sidebar').enabled = enabled;
  for (const { win, sidebarView, contentView } of windowState.values()) {
    if (!enabled && sidebarView.webContents.isFocused()) contentView.webContents.focus();
    sidebarView.setVisible(enabled);
    layoutViews(win);
  }
}

function toggleSidebar(win) {
  if (!win || !sidebarEnabled) return;
  const state = windowState.get(win.id);
  if (!state) return;

  state.sidebarVisible = !state.sidebarVisible;

  layoutViews(win);
  state.sidebarView.webContents.send('sidebar:collapsedChanged', !state.sidebarVisible);
  saveWorkspaceState({ ...loadWorkspaceState(), sidebarVisible: state.sidebarVisible });
}

function serveBundle(request) {
  const notFound = () => new Response('Not found', { status: 404 });
  const { host, pathname } = new URL(request.url);
  let filePath;
  try {
    filePath = path.join(BUNDLE_DIR, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
  } catch {
    return notFound();
  }
  if (host !== 'bundle' || !filePath.startsWith(BUNDLE_DIR + path.sep)) return notFound();
  return net.fetch(pathToFileURL(filePath).toString()).catch(notFound);
}

const mainFrameHttpStatus = new WeakMap();

function trackMainFrameHttpStatus(webContents) {
  webContents.on('did-navigate', (_event, _url, httpResponseCode) => {
    mainFrameHttpStatus.set(webContents, httpResponseCode);
  });
}

// 'did-finish-load' also fires for Chromium's error page (opaque origin) and for HTTP error responses.
function onceContentLoaded(webContents, callback) {
  const onFinish = () => {
    if (!CONTENT_ORIGINS.has(webContents.mainFrame.origin) || mainFrameHttpStatus.get(webContents) >= 400) return;
    webContents.off('did-finish-load', onFinish);
    callback();
  };
  webContents.on('did-finish-load', onFinish);
}

// excalidraw.com's service worker caches a font only after the page uses it, so load
// every face once per excalidraw.com build to make all of them work offline.
function cacheAllFontsForOffline(webContents) {
  if (webContents.isDestroyed()) return;
  webContents
    .executeJavaScript(`
      (async () => {
        const build = document.querySelector('script[type="module"][src]')?.src;
        if (localStorage.getItem('${FONTS_CACHED_KEY}') === build) return;
        if (!navigator.serviceWorker.controller) {
          await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
        }
        const results = await Promise.allSettled([...document.fonts].map((font) => font.load()));
        if (results.every((result) => result.status === 'fulfilled')) {
          Storage.prototype.setItem.call(localStorage, '${FONTS_CACHED_KEY}', build);
        }
      })();
      true;
    `)
    .catch((err) => console.error('Failed to cache fonts for offline use:', err));
}

function createWindow(filePath) {
  const savedWindowState = loadWindowState();
  const workspacePrefs = loadWorkspaceState();

  const win = new BrowserWindow({
    ...DEFAULT_WINDOW_BOUNDS,
    ...savedWindowState.bounds,
  });

  if (savedWindowState.isMaximized) {
    win.maximize();
  }

  const contentView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'dialogs', 'export-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const sidebarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'sidebar', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const sidebarVisible = workspacePrefs.sidebarVisible !== false;

  windowState.set(win.id, {
    win,
    contentView,
    sidebarView,
    sidebarVisible,
    workspaceDir: null,
    currentFilePath: null,
    lastSavedSnapshotHash: null,
    forceClosing: false,
  });

  const handleFileShortcut = (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (!(input.control || input.meta) || input.alt) return;
    const key = input.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      void saveCurrentWindow(win, input.shift);
    } else if (key === 'o') {
      event.preventDefault();
      if (input.shift) void chooseWorkspaceFolder(win);
      else void openFileDialogInWindow(win);
    }
  };

  contentView.webContents.on('before-input-event', handleFileShortcut);
  sidebarView.webContents.on('before-input-event', handleFileShortcut);

  sidebarView.setVisible(sidebarEnabled);
  win.contentView.addChildView(sidebarView);
  win.contentView.addChildView(contentView);

  sidebarView.webContents.loadFile(path.join(__dirname, 'sidebar', 'index.html'));
  trackMainFrameHttpStatus(contentView.webContents);

  let startupStarted = false;
  let startupDone = false;
  const startContent = () => {
    startupStarted = true;
    contentView.webContents.focus();
    void loadFileIntoWindow(win, filePath).finally(() => {
      startupDone = true;
    });
  };

  // Until the startup load/reload settles, any excalidraw.com failure switches to the bundle.
  // If startContent already ran on excalidraw.com, it runs again on the bundle.
  const fallBackToBundle = (url) => {
    if (startupDone || !HAS_BUNDLE || !url.startsWith(EXCALIDRAW_URL)) return;
    if (startupStarted) onceContentLoaded(contentView.webContents, startContent);
    contentView.webContents.loadURL(BUNDLE_URL);
  };
  contentView.webContents.on('did-fail-load', (_event, errorCode, _description, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== ERR_ABORTED) fallBackToBundle(validatedURL);
  });
  contentView.webContents.on('did-navigate', (_event, url, httpResponseCode) => {
    if (httpResponseCode >= 400) fallBackToBundle(url);
  });

  // The page registers its fonts after load, and the startup reload can interrupt caching.
  let fontCacheTimer = null;
  contentView.webContents.on('did-finish-load', () => {
    clearTimeout(fontCacheTimer);
    if (CONTENT_ORIGINS.has(contentView.webContents.mainFrame.origin)) {
      contentView.webContents.send('export:svgDefaultChanged', defaultExtension() === SVG_EXTENSION);
    }
    if (contentView.webContents.mainFrame.origin !== EXCALIDRAW_ORIGIN) return;
    fontCacheTimer = setTimeout(() => cacheAllFontsForOffline(contentView.webContents), FONT_CACHE_DELAY_MS);
  });

  onceContentLoaded(contentView.webContents, startContent);
  contentView.webContents.loadURL(EXCALIDRAW_URL);

  layoutViews(win);
  win.contentView.on('bounds-changed', () => layoutViews(win));

  const initialWorkspaceDir = filePath
    ? path.dirname(filePath)
    : workspacePrefs.lastWorkspaceDir && fs.existsSync(workspacePrefs.lastWorkspaceDir)
      ? workspacePrefs.lastWorkspaceDir
      : null;

  setWorkspace(win, initialWorkspaceDir);

  win.on('close', (event) => {
    const state = windowState.get(win.id);
    if (!state || state.forceClosing) {
      return;
    }

    event.preventDefault();
    if (state.loading || state.saving) return;

    (async () => {
      if (await hasUnsavedChanges(win)) {
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning',
          buttons: ['Save', "Don't Save", 'Cancel'],
          defaultId: 0,
          cancelId: 2,
          message: 'Do you want to save the changes you made?',
          detail: "Your changes will be lost if you don't save them.",
        });

        if (response === 2) return; // Cancel
        if (response === 0) {
          const saved = await saveCurrentWindow(win);
          if (!saved) return;
        }
      }

      saveWindowState(win);
      state.forceClosing = true;
      win.close();
    })();
  });

  win.on('closed', () => {
    const state = windowState.get(win.id);
    if (state && state.workspaceDir) {
      unwatchWorkspace(state.workspaceDir, win.id);
    }
    windowState.delete(win.id);
  });

  return win;
}

ipcMain.handle('workspace:selectFolder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) await chooseWorkspaceFolder(win);
});

ipcMain.handle('workspace:getState', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const state = win && windowState.get(win.id);
  if (!state) return { workspaceDir: null, files: [], currentFilePath: null, collapsed: false };
  return {
    workspaceDir: state.workspaceDir,
    files: scanWorkspaceFiles(state.workspaceDir),
    currentFilePath: state.currentFilePath,
    collapsed: !state.sidebarVisible,
  };
});

ipcMain.on('export:setSvgDefault', (event, enabled) => {
  const state = windowState.get(BrowserWindow.fromWebContents(event.sender)?.id);
  if (state?.contentView.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) return;
  if (!CONTENT_ORIGINS.has(event.senderFrame.origin) || typeof enabled !== 'boolean') return;
  saveWorkspaceState({ ...loadWorkspaceState(), defaultExtension: enabled ? SVG_EXTENSION : JSON_EXTENSION });
  for (const { contentView } of windowState.values()) {
    contentView.webContents.send('export:svgDefaultChanged', enabled);
  }
});

ipcMain.handle('sidebar:toggle', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) toggleSidebar(win);
});

ipcMain.handle('file:open', async (event, filePath) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  return openFileInWindow(win, filePath);
});

ipcMain.handle('file:new', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  return createNewFileInWindow(win);
});

ipcMain.handle('file:rename', async (event, { oldPath, newName }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  return renameFileInWindow(win, oldPath, newName);
});

ipcMain.handle('file:delete', async (event, filePath) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  return deleteFileInWindow(win, filePath);
});

ipcMain.handle('file:save', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  return saveCurrentWindow(win);
});

ipcMain.handle('file:saveAs', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  return saveCurrentWindow(win, true);
});

ipcMain.handle('dialog:new-file-submit', (event, name) => {
  const entry = pendingNewFileDialogs.get(event.sender.id);
  if (!entry) return;
  pendingNewFileDialogs.delete(event.sender.id);
  entry.resolve(name);
  BrowserWindow.fromWebContents(event.sender)?.close();
});

ipcMain.handle('dialog:new-file-cancel', (event) => {
  const entry = pendingNewFileDialogs.get(event.sender.id);
  if (!entry) return;
  pendingNewFileDialogs.delete(event.sender.id);
  entry.resolve(null);
  BrowserWindow.fromWebContents(event.sender)?.close();
});

ipcMain.handle('dialog:new-file-getExistingNames', (event) => {
  return pendingNewFileDialogs.get(event.sender.id)?.existingNames ?? [];
});

// macOS: open-file fires when a file is double-clicked or dragged onto the dock icon
// This can fire BEFORE app 'ready', so we store the path for later
app.on('open-file', (event, filePath) => {
  event.preventDefault();

  if (!drawingExtension(filePath)) return;

  if (app.isReady()) {
    createWindow(filePath);
  } else {
    pendingFilePath = filePath;
  }
});

// Windows/Linux: when a second instance is launched with a file argument,
// this event fires on the first instance. Open a new window with that file.
app.on('second-instance', (event, argv) => {
  const filePath = getFilePathFromArgv(argv);
  if (filePath) {
    createWindow(filePath);
  } else {
    // No file — just open a new blank window
    createWindow();
  }
});

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Request single instance lock so second-instance events work
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // Another instance is already running; it will handle the second-instance event.
  // We quit this instance.
  app.quit();
} else {
  app.whenReady().then(() => {
    protocol.handle('app', serveBundle);

    // Check if launched with a file path via command line (Windows/Linux)
    const argFilePath = getFilePathFromArgv(process.argv);
    const fileToOpen = pendingFilePath || argFilePath || null;

    createWindow(fileToOpen);
    // Silent startup check for packaged app only.
    void checkForUpdates();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

// Quit when all windows are closed, except on macOS
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

const template = [
  ...(process.platform === 'darwin'
    ? [
        {
          label: 'Excalidraw',
          submenu: [
            { role: 'about' },
            {
              label: 'Check for Updates...',
              accelerator: 'CmdOrCtrl+Shift+U',
              click: () => {
                void checkForUpdates({ force: true });
              },
            },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
      ]
    : []),
  {
    label: 'File',
    submenu: [
      {
        label: 'New File',
        accelerator: 'CmdOrCtrl+N',
        click: () => {
          const win = BrowserWindow.getFocusedWindow();
          if (win) void createNewFileInWindow(win);
        },
      },
      { type: 'separator' },
      {
        label: 'Open File...',
        accelerator: 'CmdOrCtrl+O',
        click: () => {
          const win = BrowserWindow.getFocusedWindow();
          if (win) void openFileDialogInWindow(win);
        },
      },
      {
        label: 'Open Folder...',
        accelerator: 'CmdOrCtrl+Shift+O',
        click: () => {
          const win = BrowserWindow.getFocusedWindow();
          if (win) void chooseWorkspaceFolder(win);
        },
      },
      { type: 'separator' },
      {
        label: 'Save',
        accelerator: 'CmdOrCtrl+S',
        click: () => {
          const win = BrowserWindow.getFocusedWindow();
          if (win) void saveCurrentWindow(win);
        },
      },
      {
        label: 'Save As...',
        accelerator: 'CmdOrCtrl+Shift+S',
        click: () => {
          const win = BrowserWindow.getFocusedWindow();
          if (win) void saveCurrentWindow(win, true);
        },
      },
    ],
  },
  {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  },
  {
    label: 'View',
    submenu: [
      {
        id: 'show-file-sidebar',
        label: 'Show File Sidebar',
        type: 'checkbox',
        checked: sidebarEnabled,
        click: (item) => setSidebarEnabled(item.checked),
      },
      {
        id: 'toggle-sidebar',
        label: 'Collapse or Expand Sidebar',
        enabled: sidebarEnabled,
        accelerator: 'CmdOrCtrl+B',
        click: () => toggleSidebar(BrowserWindow.getFocusedWindow()),
      },
      { type: 'separator' },
      { role: 'reload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  },
  {
    label: 'Window',
    submenu: [
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      { role: 'close' },
    ],
  },
  ...(process.platform === 'darwin'
    ? []
    : [
        {
          label: 'Help',
          submenu: [
            {
              label: 'Check for Updates...',
              accelerator: 'CmdOrCtrl+Shift+U',
              click: () => {
                void checkForUpdates({ force: true });
              },
            },
          ],
        },
      ]),
];

const menu = Menu.buildFromTemplate(template);
Menu.setApplicationMenu(menu);
