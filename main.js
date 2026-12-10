const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell, Notification } = require('electron');
const path = require('path');

const APP_URL = 'https://hugghjbvu.github.io/sitedrop-office/#office';
const APP_ID = 'com.sitedrop.office';

app.setAppUserModelId(APP_ID);

let mainWindow = null;
let tray = null;
let isQuitting = false;
let appIcon = null;

function showNativeToast(title, body) {
  try {
    if (Notification.isSupported()) {
      const n = new Notification({
        title: title || 'Site Drop',
        body: body || '',
        icon: appIcon || undefined,
        silent: true
      });
      n.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      n.show();
    } else if (tray) {
      tray.displayBalloon({
        title: title || 'Site Drop',
        content: body || ''
      });
    }
  } catch (e) {}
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
          console.log('__SITEDROP_NOTIFY__' + JSON.stringify({
            title: String(title || 'Site Drop'),
            body: String((options && options.body) || '')
          }));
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
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.maximize();
  mainWindow.loadURL(APP_URL);

  mainWindow.webContents.on('dom-ready', injectNotificationBridge);
  mainWindow.webContents.on('did-finish-load', injectNotificationBridge);

  mainWindow.webContents.on('console-message', (event, level, message) => {
    if (typeof message === 'string' && message.startsWith('__SITEDROP_NOTIFY__')) {
      try {
        const data = JSON.parse(message.slice('__SITEDROP_NOTIFY__'.length));
        showNativeToast(data.title, data.body);
      } catch (e) {}
    }
  });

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
        label: 'Test Notification',
        click: () => {
          showNativeToast('Site Drop', 'Notifications are working!');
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
});
