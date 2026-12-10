const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('siteDropDesktop', {
  isDesktopApp: true,
  notify: (title, body) => ipcRenderer.send('sitedrop:notify', { title, body }),
  getAutoSaveConfig: () => ipcRenderer.invoke('sitedrop:get-autosave'),
  pickAutoSaveFolder: () => ipcRenderer.invoke('sitedrop:pick-autosave-folder'),
  toggleAutoSave: (enabled) => ipcRenderer.invoke('sitedrop:toggle-autosave', enabled),
  saveFileToDisk: (payload) => ipcRenderer.invoke('sitedrop:save-file', payload),
  openAutoSaveFolder: () => ipcRenderer.invoke('sitedrop:open-autosave-folder')
});
