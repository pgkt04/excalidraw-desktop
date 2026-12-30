const SETTLE_TIMEOUT_MS = 2000;

// Image data by file id for each editor; null when the opened drawing already lacked it.
// Another window's editor purges stored images it does not use itself after a day.
const knownFiles = new WeakMap();

function imageElements(elements) {
  return elements.filter((element) => element.type === 'image' && element.fileId && !element.isDeleted);
}

// Everything below up to runInPage() is serialized and executed inside the editor page.

function openFilesDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('files-db');
    request.onupgradeneeded = () => request.result.createObjectStore('files-store');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readStoredFiles(ids) {
  const files = new Map();
  if (!ids.size) return files;
  const db = await openFilesDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('files-store', 'readonly');
      const store = transaction.objectStore('files-store');
      for (const id of ids) {
        const request = store.get(id);
        request.onsuccess = () => files.set(id, request.result);
      }
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
  return files;
}

// The editor saves 300ms after the last interaction and flushes that save on window blur, but a
// blur event would also cancel text editing and drags. Its visibilitychange listener shares the
// blur handler and only looks at event.type, so this flushes without the side effects.
function flushEditor() {
  const { setItem } = Storage.prototype;
  let failed = false;
  Storage.prototype.setItem = function (...args) {
    try {
      return setItem.apply(this, args);
    } catch (error) {
      failed = true;
      throw error;
    }
  };
  try {
    document.dispatchEvent(Object.defineProperty(new Event('visibilitychange'), 'type', { value: 'blur' }));
  } finally {
    Storage.prototype.setItem = setItem;
  }
  if (failed || document.querySelector('.alert--danger')) {
    throw new Error('The drawing is too large for the editor to store, so its latest changes cannot be read.');
  }
}

async function readPage({ known, timeoutMs }) {
  if (window.excalidrawDesktopReloading) throw new Error('The editor is still loading a drawing.');
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    flushEditor();
    const elements = JSON.parse(localStorage.getItem('excalidraw') || '[]');
    const appState = JSON.parse(localStorage.getItem('excalidraw-state') || '{}');
    const images = imageElements(elements);
    const stored = await readStoredFiles(new Set(images.map((image) => image.fileId)));

    const files = {};
    const missing = new Set();
    for (const { fileId, status } of images) {
      const file = stored.get(fileId);
      if (file && (file.version ?? 1) !== known[fileId]) {
        const { lastRetrieved, ...data } = file;
        files[fileId] = data;
      } else if (fileId in known || status === 'error') {
        files[fileId] = null;
      } else {
        missing.add(fileId);
      }
    }

    // A pasted image has no fileId until it is processed and turns from pending to saved once stored.
    const processing = elements.some(
      ({ type, status, fileId }) => type === 'image' && status === 'pending' && (!fileId || stored.get(fileId)),
    );
    if (!missing.size && !processing) return { elements, appState, files };
    if (Date.now() >= deadline) {
      if (missing.size) throw new Error(`The editor has no image data for ${missing.size} image(s) in this drawing.`);
      return { elements, appState, files };
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function writePage({ elements, appState, files }) {
  if (files.length) {
    const db = await openFilesDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('files-store', 'readwrite');
        const store = transaction.objectStore('files-store');
        const lastRetrieved = Date.now();
        for (const file of files) store.put({ ...file, lastRetrieved }, file.id);
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  localStorage.removeItem('excalidraw-files');
  const previousElements = localStorage.getItem('excalidraw') ?? '[]';
  try {
    localStorage['excalidraw'] = elements;
    localStorage['excalidraw-state'] = appState;
  } catch {
    localStorage['excalidraw'] = previousElements;
    throw new Error('The drawing is too large for the editor to store.');
  }

  // Until the reload, the old drawing must neither be saved over the new one nor cancel the unload.
  window.excalidrawDesktopReloading = true;
  Storage.prototype.setItem = () => {};
  const stop = (event) => event.stopImmediatePropagation();
  window.addEventListener('beforeunload', stop, true);
  window.addEventListener('unload', stop, true);
}

async function runInPage(webContents, pageFunction, argument) {
  const result = await webContents.executeJavaScript(`(() => {
    ${[imageElements, openFilesDb, readStoredFiles, flushEditor].join('\n')}
    return (${pageFunction})(${JSON.stringify(argument)}).then(
      (value) => JSON.stringify({ value }),
      (error) => JSON.stringify({ error: error?.message || String(error) }),
    );
  })()`);
  const { value, error } = JSON.parse(result);
  if (error) throw new Error(error);
  return value;
}

async function readCanvas(webContents) {
  let known = knownFiles.get(webContents);
  if (!known) knownFiles.set(webContents, (known = new Map()));

  const scene = await runInPage(webContents, readPage, {
    known: Object.fromEntries([...known].map(([id, file]) => [id, file ? (file.version ?? 1) : 0])),
    timeoutMs: SETTLE_TIMEOUT_MS,
  });

  const files = {};
  for (const [id, update] of Object.entries(scene.files)) {
    const file = update || known.get(id) || null;
    known.set(id, file);
    if (file) files[id] = file;
  }
  return { elements: scene.elements, appState: scene.appState, files };
}

async function setCanvas(webContents, { elements, appState, files }) {
  const known = new Map();
  for (const { fileId } of imageElements(elements)) {
    const { lastRetrieved, ...file } = files[fileId] ?? {};
    known.set(fileId, file.dataURL ? { ...file, id: fileId } : null);
  }

  await runInPage(webContents, writePage, {
    elements: JSON.stringify(elements),
    appState: JSON.stringify(appState),
    files: [...known.values()].filter(Boolean),
  });
  knownFiles.set(webContents, known);
}

module.exports = { readCanvas, setCanvas };
