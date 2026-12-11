const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('siteDropDesktop', {
  isDesktop: true,
  notify: (title, body) => ipcRenderer.send('sitedrop:notify', { title, body }),
  setPcName: (pcName) => ipcRenderer.send('sitedrop:set-pc-name', pcName),
  getLanInfo: () => ipcRenderer.invoke('sitedrop:get-lan-info'),
  onLanFileReceived: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_, data) => cb(data);
    ipcRenderer.on('sitedrop:lan-file-received', handler);
    return () => ipcRenderer.removeListener('sitedrop:lan-file-received', handler);
  },
  getAutoSave: () => ipcRenderer.invoke('sitedrop:get-autosave'),
  pickAutoSaveFolder: () => ipcRenderer.invoke('sitedrop:pick-autosave-folder'),
  toggleAutoSave: (enabled) => ipcRenderer.invoke('sitedrop:toggle-autosave', enabled),
  openAutoSaveFolder: () => ipcRenderer.invoke('sitedrop:open-autosave-folder'),
  showInFolder: (filePath) => ipcRenderer.invoke('sitedrop:show-in-folder', filePath),
  saveFile: (payload) => ipcRenderer.invoke('sitedrop:save-file', payload)
});
