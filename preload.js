const { contextBridge, ipcRenderer, webUtils } = require('electron');

const notify = (title, body) => ipcRenderer.send('sitedrop:notify', { title, body });
const setPcName = (pcName) => ipcRenderer.send('sitedrop:set-pc-name', pcName);
const getLanInfo = () => ipcRenderer.invoke('sitedrop:get-lan-info');
const discoverLanPcs = () => ipcRenderer.invoke('sitedrop:discover-lan-pcs');
const pingLanPc = (ip, port) => ipcRenderer.invoke('sitedrop:ping-lan-pc', { ip, port });
const getAutoSave = () => ipcRenderer.invoke('sitedrop:get-autosave');
const pickAutoSaveFolder = () => ipcRenderer.invoke('sitedrop:pick-autosave-folder');
const toggleAutoSave = (enabled) => ipcRenderer.invoke('sitedrop:toggle-autosave', enabled);
const openAutoSaveFolder = () => ipcRenderer.invoke('sitedrop:open-autosave-folder');
const showInFolder = (filePath) => ipcRenderer.invoke('sitedrop:show-in-folder', filePath);
const saveFile = (payload) => ipcRenderer.invoke('sitedrop:save-file', payload);
const sendPcLanFile = (payload) => ipcRenderer.invoke('sitedrop:send-pc-lan-file', payload);
const sendPcLanMessage = (payload) => ipcRenderer.invoke('sitedrop:send-pc-lan-message', payload);

const getFilePath = (file) => {
  try {
    return webUtils && typeof webUtils.getPathForFile === 'function'
      ? webUtils.getPathForFile(file) || ''
      : '';
  } catch {
    return '';
  }
};

const onLanFileReceived = (cb) => {
  if (typeof cb !== 'function') return () => {};
  const handler = (_, data) => cb(data);
  ipcRenderer.on('sitedrop:lan-file-received', handler);
  return () => ipcRenderer.removeListener('sitedrop:lan-file-received', handler);
};

const onLanPcMessageReceived = (cb) => {
  if (typeof cb !== 'function') return () => {};
  const handler = (_, data) => cb(data);
  ipcRenderer.on('sitedrop:lan-pc-message-received', handler);
  return () => ipcRenderer.removeListener('sitedrop:lan-pc-message-received', handler);
};

const onLanPcUploadProgress = (cb) => {
  if (typeof cb !== 'function') return () => {};
  const handler = (_, data) => cb(data);
  ipcRenderer.on('sitedrop:lan-pc-upload-progress', handler);
  return () => ipcRenderer.removeListener('sitedrop:lan-pc-upload-progress', handler);
};

contextBridge.exposeInMainWorld('siteDropDesktop', {
  isDesktop: true,
  isDesktopApp: true,
  notify,
  setPcName,
  setActivePcName: setPcName,
  getLanInfo,
  discoverLanPcs,
  pingLanPc,
  getFilePath,
  onLanFileReceived,
  onLanPcMessageReceived,
  onLanPcUploadProgress,
  sendPcLanFile,
  sendPcLanMessage,
  getAutoSave,
  getAutoSaveConfig: getAutoSave,
  pickAutoSaveFolder,
  toggleAutoSave,
  openAutoSaveFolder,
  showInFolder,
  saveFile,
  saveFileToDisk: saveFile
});
