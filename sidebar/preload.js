const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workspaceAPI', {
  getInitialState: () => ipcRenderer.invoke('workspace:getState'),
  selectFolder: () => ipcRenderer.invoke('workspace:selectFolder'),
  setDefaultExtension: (extension) => ipcRenderer.invoke('workspace:setDefaultExtension', extension),
  onDefaultExtensionChanged: (cb) => {
    ipcRenderer.on('workspace:defaultExtensionChanged', (_event, extension) => cb(extension));
  },

  openFile: (filePath) => ipcRenderer.invoke('file:open', filePath),
  newFile: () => ipcRenderer.invoke('file:new'),
  renameFile: (oldPath, newName) => ipcRenderer.invoke('file:rename', { oldPath, newName }),
  deleteFile: (filePath) => ipcRenderer.invoke('file:delete', filePath),
  saveCurrent: () => ipcRenderer.invoke('file:save'),
  saveCurrentAs: () => ipcRenderer.invoke('file:saveAs'),

  toggleSidebar: () => ipcRenderer.invoke('sidebar:toggle'),
  onCollapsedChanged: (cb) => {
    ipcRenderer.on('sidebar:collapsedChanged', (_event, collapsed) => cb(collapsed));
  },

  onFilesChanged: (cb) => {
    ipcRenderer.on('workspace:filesChanged', (_event, files) => cb(files));
  },
  onWorkspaceChanged: (cb) => {
    ipcRenderer.on('workspace:changed', (_event, dir) => cb(dir));
  },
  onCurrentFileChanged: (cb) => {
    ipcRenderer.on('workspace:currentFileChanged', (_event, filePath) => cb(filePath));
  },
});
