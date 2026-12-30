const { ipcRenderer } = require('electron');

let svgDefault;
let row;

function syncDefault() {
  if (!row) return;
  row.querySelector('input').checked = svgDefault;
  row.querySelector('.Switch').classList.toggle('toggled', svgDefault);
}

function updateExportDialog() {
  const embed = document.getElementById('exportEmbedSwitch');
  if (!embed || svgDefault === undefined) return;
  const settings = embed.closest('.ImageExportModal__settings');
  if (!settings) return;
  const format = document.querySelector('input[name="exportFileType"]:checked');
  if (format && format.getAttribute('aria-label') !== 'SVG') {
    row?.remove();
    return;
  }
  if (row?.isConnected) return;

  const live = embed.closest('.ImageExportModal__switch');
  const anchor = live || embed.closest('.ImageExportModal__settings__setting');
  if (!anchor) return;
  row = document.createElement('div');
  row.className = anchor.className;
  const label = document.createElement('label');
  label.htmlFor = 'desktopSvgDefault';
  label.textContent = 'Use SVG for new drawings';
  const shortcut = process.platform === 'darwin' ? 'Cmd+S' : 'Ctrl+S';
  row.title = `${shortcut} saves new drawings as .excalidraw.svg with editable drawing data`;
  if (live) {
    const hint = document.createElement('small');
    hint.textContent = `${shortcut} always includes drawing data`;
    label.append(hint);
  } else {
    label.className = 'ImageExportModal__settings__setting__label';
  }
  const toggle = document.createElement('div');
  toggle.className = 'Switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = label.htmlFor;
  input.addEventListener('click', (event) => {
    if (!event.isTrusted) {
      event.preventDefault();
      return;
    }
    ipcRenderer.send('export:setSvgDefault', input.checked);
  });
  toggle.append(input);
  row.append(label, toggle);
  syncDefault();
  anchor.after(row);
}

ipcRenderer.on('export:svgDefaultChanged', (_event, enabled) => {
  svgDefault = enabled;
  syncDefault();
  updateExportDialog();
});

document.addEventListener('change', (event) => {
  if (event.target.name === 'exportFileType') updateExportDialog();
});
new MutationObserver(updateExportDialog).observe(document, { childList: true, subtree: true });
