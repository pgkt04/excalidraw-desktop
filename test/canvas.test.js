const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readCanvas, setCanvas } = require('../drawing/canvas');

const IMAGE = { id: 'image-1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA', created: 1 };
const imageElement = (props = {}) => ({ id: 'a', type: 'image', fileId: IMAGE.id, status: 'saved', ...props });
const scene = (elements, files = {}) => ({ elements, appState: { gridModeEnabled: true }, files });

function createIndexedDb(disk) {
  const settle = (request, result) => {
    setImmediate(() => {
      request.result = result;
      request.onsuccess?.();
    });
    return request;
  };
  const objectStore = () => ({
    get: (id) => settle({}, structuredClone(disk.files.get(id))),
    put: (file, id) => disk.files.set(id, structuredClone(file)),
  });
  const db = {
    createObjectStore: () => {
      disk.files = new Map();
    },
    transaction: () => {
      if (!disk.files) throw new Error('NotFoundError');
      const transaction = { objectStore };
      setImmediate(() => setImmediate(() => transaction.oncomplete()));
      return transaction;
    },
    close: () => {},
  };
  return {
    open: () => {
      const request = {};
      setImmediate(() => {
        request.result = db;
        if (!disk.files) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
}

// Stands in for the editor page: storage outlives reload(), page globals and pending saves do not.
function createEditor({ quota = Infinity } = {}) {
  const disk = { local: new Map(), files: null };
  let now = 1000;

  const loadPage = () => {
    const write = (key, value) => {
      const others = [...disk.local].filter(([name]) => name !== key).reduce((sum, [, text]) => sum + text.length, 0);
      if (others + value.length > quota) throw new Error('QuotaExceededError');
      disk.local.set(key, value);
    };
    class Storage {
      getItem(key) {
        return disk.local.get(key) ?? null;
      }
      setItem(key, value) {
        write(key, value);
      }
      removeItem(key) {
        disk.local.delete(key);
      }
    }
    class Event {
      constructor(type) {
        this.listenerType = type;
      }
      get type() {
        return this.listenerType;
      }
    }
    const page = {
      Storage,
      Event,
      localStorage: new Proxy(new Storage(), {
        set: (_target, key, value) => {
          write(key, value);
          return true;
        },
      }),
      indexedDB: createIndexedDb(disk),
      document: {
        querySelector: () => null,
        dispatchEvent: (event) => {
          if (event.listenerType === 'visibilitychange' && event.type === 'blur') page.flushSave();
        },
      },
      addEventListener: () => {},
      Date: { now: () => now },
      setTimeout: (callback, ms) => {
        now += ms;
        setImmediate(callback);
      },
      pendingSave: null,
      flushSave: () => {
        const save = page.pendingSave;
        page.pendingSave = null;
        save?.();
      },
    };
    page.window = page;
    return vm.createContext(page);
  };

  const editor = {
    disk,
    page: loadPage(),
    reload: () => {
      editor.page.flushSave();
      editor.page = loadPage();
    },
    draw: (elements, files = {}) => {
      const { page } = editor;
      page.pendingSave = () => {
        page.localStorage.setItem('excalidraw', JSON.stringify(elements));
        for (const file of Object.values(files)) disk.files.set(file.id, file);
      };
    },
    executeJavaScript: async (code) => vm.runInContext(code, editor.page),
  };
  return editor;
}

test('restores images on a fresh profile without putting them in localStorage', async () => {
  const editor = createEditor();
  const opened = scene([imageElement()], { [IMAGE.id]: { ...IMAGE, lastRetrieved: 5 } });

  await setCanvas(editor, opened);
  editor.reload();

  assert.equal(editor.disk.files.get(IMAGE.id).dataURL, IMAGE.dataURL);
  assert.ok(![...editor.disk.local.values()].some((text) => text.includes(IMAGE.dataURL)));
  assert.deepEqual(await readCanvas(editor), scene([imageElement()], { [IMAGE.id]: IMAGE }));
});

test('reads edits and images the editor has not saved yet', async () => {
  const editor = createEditor();
  await setCanvas(editor, scene([]));
  editor.reload();
  editor.disk.files = new Map();
  editor.draw([imageElement()], { [IMAGE.id]: IMAGE });

  const { elements, files } = await readCanvas(editor);

  assert.deepEqual(elements, [imageElement()]);
  assert.deepEqual(files, { [IMAGE.id]: IMAGE });
});

test('a pending save of the previous drawing cannot overwrite the opened one', async () => {
  const editor = createEditor();
  editor.draw([{ id: 'old', type: 'rectangle' }]);
  await setCanvas(editor, scene([{ id: 'new', type: 'rectangle' }]));

  await assert.rejects(readCanvas(editor), /still loading/);
  editor.reload();

  assert.deepEqual((await readCanvas(editor)).elements, [{ id: 'new', type: 'rectangle' }]);
});

test('keeps image data that was purged from storage while the drawing was open', async () => {
  const editor = createEditor();
  await setCanvas(editor, scene([imageElement()], { [IMAGE.id]: IMAGE }));
  editor.reload();
  editor.disk.files.clear();

  assert.deepEqual((await readCanvas(editor)).files, { [IMAGE.id]: IMAGE });
});

test('fails on lost image data but accepts images the opened drawing already lacked', async () => {
  const editor = createEditor();
  await setCanvas(editor, scene([imageElement()]));
  editor.reload();
  assert.deepEqual((await readCanvas(editor)).files, {});

  editor.draw([imageElement(), imageElement({ id: 'b', fileId: 'image-2' })]);
  await assert.rejects(readCanvas(editor), /no image data for 1 image/);
});

test('a drawing that exceeds storage leaves the previous one intact', async () => {
  const editor = createEditor({ quota: 200 });
  const previous = [{ id: 'old', type: 'rectangle' }];
  await setCanvas(editor, { elements: previous, appState: {}, files: {} });
  editor.reload();

  await assert.rejects(
    setCanvas(editor, { elements: [{ id: 'new', type: 'text' }], appState: { name: 'x'.repeat(200) }, files: {} }),
    /too large/,
  );

  assert.deepEqual((await readCanvas(editor)).elements, previous);
});
