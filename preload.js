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

// Compatibility for the hosted Office composer. A web-owned drop zone or
// a handled React event takes priority. Never send files or expose paths here.
if (window.top === window && location.origin === 'https://hugghjbvu.github.io' &&
    location.pathname.startsWith('/sitedrop-office/')) {
  let overlay;
  let timer;
  function clearHint() {
    clearTimeout(timer);
    overlay?.remove();
    overlay = null;
  }

  function hint(area, message, error = false) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.setAttribute('role', 'status');
      overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;' +
        'padding:15px 22px;border-radius:14px;box-shadow:0 5px 24px #0002;' +
        'font:600 15px system-ui;text-align:center;white-space:pre-line;' +
        'transform:translate(-50%,-50%);max-width:75vw;color:white';
      document.body.appendChild(overlay);
    }
    const bounds = area.getBoundingClientRect();
    overlay.style.left = (bounds.left + bounds.width / 2) + 'px';
    overlay.style.top = (bounds.top + bounds.height / 2) + 'px';
    overlay.style.background = error ? '#9f3022' : '#14243c';
    overlay.textContent = message;
    clearTimeout(timer);
    timer = setTimeout(clearHint, error ? 3200 : 1200);
  }

  function handleExternalFiles(event) {
    const data = event.dataTransfer;
    if (!data || !Array.from(data.types).includes('Files')) return;
    const target = event.target;
    if (event.defaultPrevented || target.closest?.('[data-sitedrop-dropzone]')) {
      clearHint();
      return;
    }
    // Prevent Chromium from replacing the app with a dropped file.
    event.preventDefault();
    const dropping = event.type === 'drop';
    const section = target.closest?.('section');
    const input = section?.querySelector('form input[type="file"][accept="*/*"]');
    const form = input?.form;
    const editor = form?.querySelector('textarea');
    const recipient = section?.querySelector('#sitedrop-pc-recipient-select');
    const pc = editor?.getAttribute('aria-label')?.match(/^Message to (.+)$/)?.[1];
    const destination = recipient?.selectedOptions[0]?.textContent?.trim() || pc;
    const reject = (reason) => {
      data.dropEffect = 'none';
      if (dropping) hint(section || document.documentElement, reason, true);
      else clearHint();
    };
    if (!destination || !input || !editor || !editor.getClientRects().length ||
        editor.disabled || input.disabled || recipient?.disabled) {
      reject('Open a chat and choose the recipient first.');
      return;
    }
    if (section.querySelector('[aria-label="Remove attached file"]')) {
      reject('Send or remove the attached file first.');
      return;
    }
    if (!dropping) {
      data.dropEffect = 'copy';
      hint(section, 'Drop to attach • ' + destination + '\nReview before sending');
      return;
    }
    clearHint();
    const files = Array.from(data.files);
    if (!files.length || Array.from(data.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      reject('Drop files, not folders.');
      return;
    }
    if (!input.multiple && files.length > 1) {
      reject('This chat accepts one file at a time.');
      return;
    }
    if (pc && files.length + form.parentElement.querySelectorAll('button[aria-label^="Remove "]').length > 10) {
      reject('Attach up to 10 files per PC message.');
      return;
    }
    // Preserve the original disk-backed Files for Electron webUtils and LAN streaming.
    const selection = new DataTransfer();
    for (const file of files) selection.items.add(file);
    input.files = selection.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  window.addEventListener('dragover', handleExternalFiles);
  window.addEventListener('drop', handleExternalFiles);
  window.addEventListener('dragleave', event => {
    if (!event.relatedTarget) clearHint();
  });
  window.addEventListener('dragend', clearHint);
  window.addEventListener('blur', clearHint);
}
