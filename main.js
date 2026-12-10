const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell, screen, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_URL = 'https://hugghjbvu.github.io/sitedrop-office/#office';
const APP_ID = 'com.sitedrop.office';

app.setAppUserModelId(APP_ID);

let mainWindow = null;
let tray = null;
let isQuitting = false;
let appIcon = null;
let appIconDataUrl = '';
let activeToast = null;
let toastTimer = null;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'sitedrop-config.json');
}

function getDefaultFolder() {
  return path.join(app.getPath('downloads'), 'SiteDrop');
}

function loadConfig() {
  const fallback = { enabled: true, folderPath: getDefaultFolder() };
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      folderPath: typeof parsed.folderPath === 'string' && parsed.folderPath.trim()
        ? parsed.folderPath.trim()
        : fallback.folderPath
    };
  } catch {
    return fallback;
  }
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch {}
  return cfg;
}

function sanitizeWinName(name, fallback) {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || fallback;
}

function getUniqueFilePath(dir, fileName) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = path.join(dir, fileName);
  let count = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${count})${ext}`);
    count += 1;
  }
  return candidate;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function closeActiveToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (activeToast && !activeToast.isDestroyed()) {
    activeToast.close();
  }
  activeToast = null;
}

function showFloatingToast(title, body) {
  try {
    closeActiveToast();

    const { workArea } = screen.getPrimaryDisplay();
    const width = 385;
    const height = 118;
    const x = workArea.x + workArea.width - width - 16;
    const y = workArea.y + workArea.height - height - 16;

    const rawTitle = String(title || 'Site Drop').trim();
    const isUrgent = rawTitle.toUpperCase().includes('URGENT');
    const cleanTitle = rawTitle.replace(/^URGENT\s*[·:\-–—]?\s*/i, '').trim() || 'Site Drop';

    let senderName = cleanTitle;
    let dept = '';
    const deptMatch = cleanTitle.match(/^(.+?)\s*\(([^)]+)\)$/);
    if (deptMatch) {
      senderName = deptMatch[1].trim();
      dept = deptMatch[2].trim();
    }

    const timeStr = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const safeSender = escapeHtml(senderName);
    const safeDept = escapeHtml(dept);
    const safeBody = escapeHtml(body || 'New message received');
    const safeTime = escapeHtml(timeStr);
    const accent = isUrgent ? '#EF4444' : '#F97316';
    const durationMs = 7000;

    const toastWin = new BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      focusable: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false
      }
    });

    activeToast = toastWin;

    const iconHtml = appIconDataUrl
      ? `<img src="${appIconDataUrl}" class="icon-img" alt="" />`
      : `<div class="icon-fallback">SD</div>`;

    const urgentBadge = isUrgent ? `<span class="urgent-badge">URGENT</span>` : '';
    const deptBadge = safeDept ? `<span class="dept-badge">${safeDept}</span>` : '';

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', system-ui, sans-serif; }
  html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; user-select: none; }
  .card {
    position: relative;
    width: 100%; height: 100%;
    background: linear-gradient(145deg, #111827 0%, #1E293B 100%);
    color: #ffffff;
    border-radius: 14px;
    border: 1px solid rgba(255,255,255,0.14);
    border-left: 4px solid ${accent};
    padding: 11px 14px 14px 12px;
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: pointer;
    box-shadow: 0 14px 32px rgba(0,0,0,0.42);
    overflow: hidden;
    animation: slideIn 0.24s cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes slideIn {
    from { transform: translateX(36px); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }
  .icon-wrap {
    position: relative;
    width: 44px; height: 44px;
    border-radius: 11px;
    background: rgba(255,255,255,0.06);
    border: 1px solid rgba(255,255,255,0.1);
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .icon-img { width: 34px; height: 34px; border-radius: 8px; display: block; }
  .icon-fallback { font-size: 14px; font-weight: 800; color: ${accent}; }
  .content { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .meta-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .brand { font-size: 10.5px; font-weight: 700; color: ${accent}; letter-spacing: 0.5px; text-transform: uppercase; }
  .time { font-size: 10.5px; color: #94A3B8; }
  .urgent-badge {
    font-size: 9.5px; font-weight: 800; color: #fff; background: #EF4444;
    padding: 1px 6px; border-radius: 999px; letter-spacing: 0.4px;
  }
  .close {
    width: 22px; height: 22px; border: none; background: rgba(255,255,255,0.08);
    color: #94A3B8; border-radius: 6px; font-size: 14px; line-height: 22px; text-align: center; cursor: pointer; flex-shrink: 0;
  }
  .close:hover { background: rgba(255,255,255,0.2); color: #fff; }
  .sender-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .sender {
    font-size: 14px; font-weight: 700; color: #F8FAFC;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .dept-badge {
    font-size: 10.5px; font-weight: 600; color: #CBD5E1;
    background: rgba(255,255,255,0.1);
    padding: 1px 7px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
  }
  .body {
    font-size: 12.5px; color: #E2E8F0; line-height: 1.35;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow: hidden; word-break: break-word;
  }
  .progress {
    position: absolute; left: 0; bottom: 0; height: 3px; width: 100%;
    background: ${accent}; opacity: 0.9;
    transform-origin: left center;
    animation: shrink ${durationMs}ms linear forwards;
  }
  @keyframes shrink {
    from { transform: scaleX(1); }
    to { transform: scaleX(0); }
  }
</style>
</head>
<body>
  <div class="card" id="card">
    <div class="icon-wrap">${iconHtml}</div>
    <div class="content">
      <div class="top">
        <div class="meta-left">
          <span class="brand">Site Drop</span>
          ${urgentBadge}
          <span class="time">&middot; ${safeTime}</span>
        </div>
        <button class="close" id="closeBtn">&times;</button>
      </div>
      <div class="sender-row">
        <span class="sender">${safeSender}</span>
        ${deptBadge}
      </div>
      <div class="body">${safeBody}</div>
    </div>
    <div class="progress"></div>
  </div>
  <script>
    document.getElementById('closeBtn').addEventListener('click', function(e) {
      e.stopPropagation();
      console.log('__TOAST_CLOSE__');
    });
    document.getElementById('card').addEventListener('click', function() {
      console.log('__TOAST_CLICK__');
    });
  </script>
</body>
</html>`;

    toastWin.webContents.on('console-message', (event, level, message) => {
      if (message === '__TOAST_CLOSE__') {
        closeActiveToast();
      } else if (message === '__TOAST_CLICK__') {
        closeActiveToast();
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      }
    });

    toastWin.once('ready-to-show', () => {
      if (!toastWin.isDestroyed()) {
        toastWin.setAlwaysOnTop(true, 'screen-saver');
        toastWin.showInactive();
      }
    });

    toastWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));

    toastTimer = setTimeout(() => {
      closeActiveToast();
    }, durationMs);
  } catch (e) {}
}

function registerIpcHandlers() {
  ipcMain.on('sitedrop:notify', (_, data) => {
    showFloatingToast(data && data.title, data && data.body);
  });

  ipcMain.handle('sitedrop:get-autosave', () => {
    const cfg = loadConfig();
    try { fs.mkdirSync(cfg.folderPath, { recursive: true }); } catch {}
    return cfg;
  });

  ipcMain.handle('sitedrop:pick-autosave-folder', async () => {
    const cfg = loadConfig();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Site Drop Auto-Save Folder',
      defaultPath: cfg.folderPath,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) {
      return { ...cfg, canceled: true };
    }
    const updated = saveConfig({ enabled: true, folderPath: result.filePaths[0] });
    return { ...updated, canceled: false };
  });

  ipcMain.handle('sitedrop:toggle-autosave', (_, enabled) => {
    const cfg = loadConfig();
    return saveConfig({ ...cfg, enabled: Boolean(enabled) });
  });

  ipcMain.handle('sitedrop:open-autosave-folder', async () => {
    const cfg = loadConfig();
    try { fs.mkdirSync(cfg.folderPath, { recursive: true }); } catch {}
    await shell.openPath(cfg.folderPath);
    return { ok: true };
  });

  ipcMain.handle('sitedrop:save-file', async (_, payload) => {
    try {
      const cfg = loadConfig();
      if (!cfg.enabled || !cfg.folderPath) {
        return { ok: false, reason: 'disabled' };
      }
      const safeFolder = sanitizeWinName(payload && payload.folderName, 'General');
      const safeFile = sanitizeWinName(payload && payload.fileName, 'file');
      const targetDir = path.join(cfg.folderPath, safeFolder);
      fs.mkdirSync(targetDir, { recursive: true });

      let buffer = null;
      if (payload && payload.bytes) {
        buffer = Buffer.from(payload.bytes);
      } else if (payload && typeof payload.fileUrl === 'string' && payload.fileUrl.startsWith('https://')) {
        const res = await fetch(payload.fileUrl);
        if (!res.ok) throw new Error('Download failed');
        buffer = Buffer.from(await res.arrayBuffer());
      }

      if (!buffer || buffer.length === 0) {
        return { ok: false, reason: 'empty' };
      }

      const finalPath = getUniqueFilePath(targetDir, safeFile);
      await fs.promises.writeFile(finalPath, buffer);
      return { ok: true, savedPath: finalPath };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'write-failed' };
    }
  });
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const iconPath = path.join(__dirname, 'icon.png');
    appIcon = nativeImage.createFromPath(iconPath);
    try {
      appIconDataUrl = appIcon.resize({ width: 64, height: 64 }).toDataURL();
    } catch {}

    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: true });
    }

    session.defaultSession.setPermissionCheckHandler(() => true);
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      const allowed = [
        'notifications',
        'media',
        'clipboard-read',
        'clipboard-sanitized-write',
        'fileSystem'
      ];
      callback(allowed.includes(permission));
    });

    registerIpcHandlers();
    createWindow();
    createTray();
  });
}

function injectNotificationBridge() {
  if (!mainWindow) return;
  mainWindow.webContents.executeJavaScript(`
    (function() {
      if (window.__siteDropNotifPatched) return;
      window.__siteDropNotifPatched = true;
      function NativeNotification(title, options) {
        try {
          if (window.siteDropDesktop && typeof window.siteDropDesktop.notify === 'function') {
            window.siteDropDesktop.notify(String(title || 'Site Drop'), String((options && options.body) || ''));
          }
        } catch (e) {}
        this.close = function() {};
      }
      NativeNotification.permission = 'granted';
      NativeNotification.requestPermission = function(cb) {
        if (typeof cb === 'function') cb('granted');
        return Promise.resolve('granted');
      };
      window.Notification = NativeNotification;
    })();
  `).catch(() => {});
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Site Drop',
    icon: appIcon,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.maximize();
  mainWindow.loadURL(APP_URL);

  mainWindow.webContents.on('dom-ready', injectNotificationBridge);
  mainWindow.webContents.on('did-finish-load', injectNotificationBridge);

  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    mainWindow.setTitle('Site Drop');
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (
      url.startsWith('https://hugghjbvu.github.io') ||
      url.includes('supabase.co') ||
      url.includes('firebase') ||
      url.includes('google.com')
    ) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const trayIcon = appIcon.resize({ width: 16, height: 16 });
  tray = new Tray(trayIcon);
  tray.setToolTip('Site Drop - Office File Desk');

  const buildMenu = () => {
    const loginSettings = app.getLoginItemSettings();
    return Menu.buildFromTemplate([
      {
        label: 'Open Site Drop',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      {
        label: 'Open Auto-Save Folder',
        click: () => {
          const cfg = loadConfig();
          try { fs.mkdirSync(cfg.folderPath, { recursive: true }); } catch {}
          shell.openPath(cfg.folderPath);
        }
      },
      {
        label: 'Test Notification',
        click: () => {
          showFloatingToast('Subhan Ali (Office Staff)', 'Print — Site_Report.pdf (2.4 MB)');
        }
      },
      {
        label: 'Refresh',
        click: () => {
          if (mainWindow) mainWindow.loadURL(APP_URL);
        }
      },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: loginSettings.openAtLogin,
        click: (menuItem) => {
          app.setLoginItemSettings({ openAtLogin: menuItem.checked });
        }
      },
      { type: 'separator' },
      {
        label: 'Quit Site Drop',
        click: () => {
          isQuitting = true;
          closeActiveToast();
          app.quit();
        }
      }
    ]);
  };

  tray.setContextMenu(buildMenu());
  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  closeActiveToast();
});
