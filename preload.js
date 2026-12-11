const { contextBridge, ipcRenderer } = require('electron');

const notify = (title, body) => ipcRenderer.send('sitedrop:notify', { title, body });
const setPcName = (pcName) => ipcRenderer.send('sitedrop:set-pc-name', pcName);
const getLanInfo = () => ipcRenderer.invoke('sitedrop:get-lan-info');
const getAutoSave = () => ipcRenderer.invoke('sitedrop:get-autosave');
const pickAutoSaveFolder = () => ipcRenderer.invoke('sitedrop:pick-autosave-folder');
const toggleAutoSave = (enabled) => ipcRenderer.invoke('sitedrop:toggle-autosave', enabled);
const openAutoSaveFolder = () => ipcRenderer.invoke('sitedrop:open-autosave-folder');
const showInFolder = (filePath) => ipcRenderer.invoke('sitedrop:show-in-folder', filePath);
const saveFile = (payload) => ipcRenderer.invoke('sitedrop:save-file', payload);

const onLanFileReceived = (cb) => {
  if (typeof cb !== 'function') return () => {};
  const handler = (_, data) => cb(data);
  ipcRenderer.on('sitedrop:lan-file-received', handler);
  return () => ipcRenderer.removeListener('sitedrop:lan-file-received', handler);
};

contextBridge.exposeInMainWorld('siteDropDesktop', {
  isDesktop: true,
  isDesktopApp: true,
  notify,
  setPcName,
  setActivePcName: setPcName,
  getLanInfo,
  onLanFileReceived,
  getAutoSave,
  getAutoSaveConfig: getAutoSave,
  pickAutoSaveFolder,
  toggleAutoSave,
  openAutoSaveFolder,
  showInFolder,
  saveFile,
  saveFileToDisk: saveFile
});
