const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell, screen, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { pipeline } = require('stream/promises');
const dgram = require('dgram');
const os = require('os');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {}

const APP_URL = 'https://hugghjbvu.github.io/sitedrop-office/#office';
const APP_ID = 'com.sitedrop.office';
const LAN_HTTP_PORT = 4545;
const LAN_UDP_PORT = 4546;

app.setAppUserModelId(APP_ID);

let mainWindow = null;
let tray = null;
let isQuitting = false;
let appIcon = null;
let appIconDataUrl = '';
let activeToast = null;
let toastTimer = null;
let activePcName = os.hostname();
let lanHttpServer = null;
let lanUdpSocket = null;
let lanScannerTimer = null;
const discoveredLanPeers = new Map();

function getConfigPath() {
  return path.join(app.getPath('userData'), 'sitedrop-config.json');
}

function loadConfig() {
  const fallback = { enabled: false, folderPath: '', pcName: os.hostname() };
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const folderPath = typeof parsed.folderPath === 'string' ? parsed.folderPath.trim() : '';
    const enabled = Boolean(parsed.enabled) && Boolean(folderPath);
    return {
      enabled,
      folderPath,
      pcName: typeof parsed.pcName === 'string' && parsed.pcName.trim()
        ? parsed.pcName.trim()
        : fallback.pcName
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

function getAllLocalLanIps() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        candidates.push(iface.address);
      }
    }
  }
  return candidates;
}

function getLocalLanIp() {
  const candidates = getAllLocalLanIps();
  const preferred = candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.'));
  return preferred || candidates[0] || '';
}

function getBroadcastAddresses() {
  const ifaces = os.networkInterfaces();
  const addrs = new Set(['255.255.255.255']);
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal && iface.address && iface.netmask) {
        const ipParts = iface.address.split('.').map(Number);
        const maskParts = iface.netmask.split('.').map(Number);
        if (ipParts.length === 4 && maskParts.length === 4) {
          const bcast = ipParts.map((p, i) => (p | (~maskParts[i] & 255))).join('.');
          addrs.add(bcast);
        }
      }
    }
  }
  return Array.from(addrs);
}

function safeDecode(val) {
  if (!val) return '';
  const str = String(val).trim();
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function installerMime(fileName) {
  switch (path.extname(String(fileName || '').trim()).toLowerCase()) {
    case '.apk': return 'application/vnd.android.package-archive';
    case '.exe': return 'application/vnd.microsoft.portable-executable';
    default: return '';
  }
}

function inferMimeFromFileName(fileName) {
  const installer = installerMime(fileName);
  if (installer) return installer;
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const map = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.webm': 'video/webm',
    '.3gp': 'video/3gpp',
    '.pdf': 'application/pdf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.csv': 'text/csv',
    '.txt': 'text/plain',
    '.zip': 'application/zip'
  };
  return map[ext] || 'application/octet-stream';
}

function sanitizeWinName(name, fallback) {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || fallback;
}

function buildPcFolderName(fromPc) {
  const clean = sanitizeWinName(fromPc, 'Office');
  if (/\bpc$/i.test(clean)) return clean;
  return `${clean} PC`;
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

// One window per burst, including notifications forwarded by the web app.
let pendingToast = null;
function queueTransferToast(title, body) {
  if (pendingToast) {
    pendingToast.count++;
    if (/urgent/i.test(title)) pendingToast.urgent = true;
    return;
  }
  pendingToast = { count: 1, urgent: /urgent/i.test(title) };
  setTimeout(() => {
    const { count, urgent } = pendingToast;
    pendingToast = null;
    if (isQuitting) return;
    if (count === 1) showFloatingToast(title, body);
    else showFloatingToast(urgent ? 'URGENT · Site Drop' : 'Site Drop', `${count} new notifications`);
  }, 600);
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
    position: relative; width: 100%; height: 100%;
    background: linear-gradient(145deg, #111827 0%, #1E293B 100%);
    color: #ffffff; border-radius: 14px;
    border: 1px solid rgba(255,255,255,0.14); border-left: 4px solid ${accent};
    padding: 11px 14px 14px 12px; display: flex; align-items: center; gap: 12px;
    cursor: pointer; box-shadow: 0 14px 32px rgba(0,0,0,0.42); overflow: hidden;
    animation: slideIn 0.24s cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes slideIn { from { transform: translateX(36px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
  .icon-wrap {
    width: 44px; height: 44px; border-radius: 11px; background: rgba(255,255,255,0.06);
    border: 1px solid rgba(255,255,255,0.1); display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .icon-img { width: 34px; height: 34px; border-radius: 8px; display: block; }
  .icon-fallback { font-size: 14px; font-weight: 800; color: ${accent}; }
  .content { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .meta-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .brand { font-size: 10.5px; font-weight: 700; color: ${accent}; letter-spacing: 0.5px; text-transform: uppercase; }
  .time { font-size: 10.5px; color: #94A3B8; }
  .urgent-badge { font-size: 9.5px; font-weight: 800; color: #fff; background: #EF4444; padding: 1px 6px; border-radius: 999px; letter-spacing: 0.4px; }
  .close {
    width: 22px; height: 22px; border: none; background: rgba(255,255,255,0.08);
    color: #94A3B8; border-radius: 6px; font-size: 14px; line-height: 22px; text-align: center; cursor: pointer; flex-shrink: 0;
  }
  .close:hover { background: rgba(255,255,255,0.2); color: #fff; }
  .sender-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .sender { font-size: 14px; font-weight: 700; color: #F8FAFC; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .dept-badge { font-size: 10.5px; font-weight: 600; color: #CBD5E1; background: rgba(255,255,255,0.1); padding: 1px 7px; border-radius: 999px; white-space: nowrap; flex-shrink: 0; }
  .body { font-size: 12.5px; color: #E2E8F0; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
  .progress { position: absolute; left: 0; bottom: 0; height: 3px; width: 100%; background: ${accent}; opacity: 0.9; transform-origin: left center; animation: shrink ${durationMs}ms linear forwards; }
  @keyframes shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }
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
  } catch {}
}

let updateReady = false;
let updateBusy = false;
let updateManual = false;
let refreshUpdateMenu = () => {};

function checkForDesktopUpdate(manual = false) {
  if (!autoUpdater || !app.isPackaged || isQuitting || updateBusy || updateReady) return;
  updateBusy = true;
  updateManual = manual;
  refreshUpdateMenu();
  Promise.resolve().then(() => autoUpdater.checkForUpdates()).catch(updateFailed);
}

function updateFailed(error) {
  if (updateReady) return;
  console.warn('Site Drop update failed', error?.code || 'check or download');
  if (updateManual) showFloatingToast('Site Drop Update', 'Could not update. Check your connection and try again.');
  updateManual = updateBusy = false;
  refreshUpdateMenu();
}

function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.on('update-available', info => {
    if (updateManual) showFloatingToast('Site Drop Update', 'Downloading version ' + info.version);
  });
  autoUpdater.on('update-not-available', () => {
    if (updateManual) showFloatingToast('Site Drop Update', 'You have the latest version.');
    updateManual = updateBusy = false;
    refreshUpdateMenu();
  });
  autoUpdater.on('update-downloaded', info => {
    updateReady = true;
    updateManual = updateBusy = false;
    refreshUpdateMenu();
    showFloatingToast('Site Drop Update', 'Version ' + info.version + ' ready. Quit Site Drop from the tray to install.');
  });
  autoUpdater.on('error', updateFailed);
  autoUpdater.on('update-cancelled', () => updateFailed());
  const startup = setTimeout(() => checkForDesktopUpdate(), 8000);
  const interval = setInterval(() => checkForDesktopUpdate(), 6 * 60 * 60 * 1000);
  app.once('before-quit', () => {
    clearTimeout(startup);
    clearInterval(interval);
  });
}

function scanLanPeersOnce() {
  try {
    const myIps = new Set(getAllLocalLanIps());
    const client = dgram.createSocket('udp4');
    const payload = Buffer.from('SITEDROP_DISCOVER');
    const targets = getBroadcastAddresses();

    client.on('message', (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString('utf8').trim());
        const ip = (parsed.ip && String(parsed.ip).trim()) || rinfo.address;
        const pcName = parsed.pcName ? String(parsed.pcName).trim() : '';
        const port = Number(parsed.port) || LAN_HTTP_PORT;
        if (!ip || !pcName || myIps.has(ip)) return;
        discoveredLanPeers.set(ip, {
          pcName,
          ip,
          port,
          url: `http://${ip}:${port}`,
          lastSeen: Date.now()
        });
      } catch {}
    });

    client.on('error', () => {
      try { client.close(); } catch {}
    });

    client.bind(0, () => {
      try {
        client.setBroadcast(true);
        for (const t of targets) {
          client.send(payload, 0, payload.length, LAN_UDP_PORT, t);
        }
      } catch {}
      setTimeout(() => {
        try { client.close(); } catch {}
      }, 900);
    });

    const cutoff = Date.now() - 30000;
    for (const [ip, peer] of discoveredLanPeers.entries()) {
      if (peer.lastSeen < cutoff) discoveredLanPeers.delete(ip);
    }
  } catch {}
}

function startLanPeerScanner() {
  scanLanPeersOnce();
  lanScannerTimer = setInterval(scanLanPeersOnce, 8000);
}

function pingLanEndpoint(ip, port) {
  return new Promise((resolve) => {
    try {
      const safePort = Number(port) || LAN_HTTP_PORT;
      const req = http.get(
        { hostname: String(ip || '').trim(), port: safePort, path: '/ping', timeout: 700 },
        (res) => {
          res.resume();
          resolve(res.statusCode >= 200 && res.statusCode < 300);
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// Reserve names atomically even when concurrent senders use the same filename.
function receiveLanFile(req, targetDir, name) {
  return saveStream(req, targetDir, name, req.headers['content-length']);
}

async function saveStream(source, targetDir, name, expected) {
  await fs.promises.mkdir(targetDir, { recursive: true });
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  for (let i = 0; ; i++) {
    const finalPath = path.join(targetDir, i ? `${stem} (${i})${ext}` : name);
    let handle;
    try {
      handle = await fs.promises.open(finalPath, 'wx');
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
    try {
      const out = handle.createWriteStream({ highWaterMark: 256 * 1024 });
      await pipeline(source, out);
      if (source.complete === false || !out.bytesWritten ||
          (expected != null && Number(expected) !== out.bytesWritten)) {
        throw new Error('Empty or incomplete transfer');
      }
      return { finalPath, bytesReceived: out.bytesWritten };
    } catch (err) {
      await handle.close().catch(() => {});
      await fs.promises.unlink(finalPath).catch(() => {});
      throw err;
    }
  }
}

// Bind incoming Android uploads to a Firebase identity. Never promote a
// display name, device ID or bare UID to a private conversation.
const LAN_PROJECT = 'awesome-aggregator-1knl3';
const keyEndpoint = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let signingKeys = new Map();
let keysExpire = 0;
let retryKeysAfter = 0;
let pendingKeys;

async function lanSigningKey(kid) {
  const now = Date.now();
  if (now < keysExpire && signingKeys.has(kid)) return signingKeys.get(kid);
  if (!pendingKeys && now >= retryKeysAfter) {
    retryKeysAfter = now + 30000;
    pendingKeys = (async () => {
      const response = await fetch(keyEndpoint, {
        redirect: 'error', signal: AbortSignal.timeout(3500)
      });
      if (!response.ok) throw new Error('Key service unavailable');
      const age = /max-age=(\d+)/i.exec(response.headers.get('cache-control') || '');
      const keys = new Map(Object.entries(await response.json()).map(([id, pem]) =>
        [id, require('node:crypto').createPublicKey(pem)]));
      signingKeys = keys;
      keysExpire = Date.now() + Math.min(Number(age?.[1] || 0), 86400) * 1000;
      return keys;
    })().finally(() => { pendingKeys = null; });
  }
  return pendingKeys ? (await pendingKeys).get(kid) : undefined;
}

async function verifiedLanSender(headers, query) {
  try {
    const token = headers['x-auth-token'];
    if (!token || token.length > 12000) return;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) return;
    const [head, body, signature] = parts;
    const { alg, kid } = JSON.parse(Buffer.from(head, 'base64url'));
    if (alg !== 'RS256' || typeof kid !== 'string' || !kid) return;
    const { aud, iss, sub, exp, iat, auth_time } = JSON.parse(Buffer.from(body, 'base64url'));
    const now = Math.floor(Date.now() / 1000);
    if (aud !== LAN_PROJECT || iss !== 'https://securetoken.google.com/' + LAN_PROJECT ||
        typeof sub !== 'string' || !/^[a-zA-Z0-9_-]{6,128}$/.test(sub) ||
        ![exp, iat, auth_time].every(Number.isSafeInteger) ||
        exp <= now || iat > now || auth_time > now || auth_time <= 0 ||
        (headers['x-sender-uid'] && headers['x-sender-uid'] !== sub) ||
        query.getAll('senderUid').some(value => value !== sub)) return;
    const key = await lanSigningKey(kid);
    if (key && require('node:crypto').verify('RSA-SHA256', Buffer.from(head + '.' + body),
        key, Buffer.from(signature, 'base64url'))) return sub;
  } catch {
    // Offline or malformed credentials: preserve the file in read-only history.
  }
}

function startFastLanServers() {
  try {
    const handleRequest = async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${LAN_HTTP_PORT}`);
      } catch {
        res.writeHead(400).end();
        return;
      }

      if (req.method === 'GET' && parsedUrl.pathname === '/ping') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          pcName: activePcName,
          ip: getLocalLanIp(),
          ips: getAllLocalLanIps(),
          port: LAN_HTTP_PORT
        }));
        return;
      }

      if (req.method === 'GET' && parsedUrl.pathname === '/file') {
        const remote = req.socket.remoteAddress || '';
        const isLocal = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
        const reqPath = parsedUrl.searchParams.get('path') || '';
        const cfg = loadConfig();
        const fallbackBase = path.resolve(path.join(app.getPath('downloads'), 'SiteDrop'));
        const allowedBases = cfg.folderPath ? [path.resolve(cfg.folderPath), fallbackBase] : [fallbackBase];
        const fileResolved = path.resolve(reqPath);
        const insideAllowed = allowedBases.some((base) => {
          const relative = path.relative(base, fileResolved);
          return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
        });

        if (!isLocal || !reqPath || !insideAllowed || !fs.existsSync(fileResolved)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        if (installerMime(fileResolved)) {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(fileResolved)).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)),
            'X-Content-Type-Options': 'nosniff'
          });
        } else {
          const mime = parsedUrl.searchParams.get('mime') || inferMimeFromFileName(fileResolved);
          res.writeHead(200, { 'Content-Type': mime });
        }
        await pipeline(fs.createReadStream(fileResolved), res).catch(() => res.destroy());
        return;
      }

      if (req.method === 'POST' && parsedUrl.pathname === '/pc-message') {
        readJsonBody(req)
          .then((body) => {
            const fromPc = String(body.fromPc || 'Office PC').trim();
            const toPc = String(body.toPc || activePcName).trim();
            const note = String(body.note || '').trim();
            const messageId = String(body.messageId || `lan_pc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
            const voiceNoteData = typeof body.voiceNoteData === 'string' ? body.voiceNoteData : '';
            const voiceNoteMimeType = typeof body.voiceNoteMimeType === 'string' ? body.voiceNoteMimeType : '';
            const voiceNoteDurationSec = typeof body.voiceNoteDurationSec === 'number' ? body.voiceNoteDurationSec : 0;

            showFloatingToast(`${fromPc} (Office PC)`, voiceNoteData ? 'Voice note' : (note || 'New message'));

            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('sitedrop:lan-pc-message-received', {
                messageId,
                fromPc,
                toPc,
                note,
                fileName: voiceNoteData ? 'Voice_Note.webm' : 'PC_Message.txt',
                mimeType: voiceNoteData ? (voiceNoteMimeType || 'audio/webm') : 'text/plain',
                fileSize: 0,
                voiceNoteData: voiceNoteData || undefined,
                voiceNoteMimeType: voiceNoteMimeType || undefined,
                voiceNoteDurationSec: voiceNoteDurationSec || undefined,
                transferMode: 'wifi'
              });
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, messageId }));
          })
          .catch(() => {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false }));
          });
        return;
      }

      if (req.method === 'POST' && parsedUrl.pathname === '/pc-upload') {
        const h = req.headers || {};
        const fromPc =
          safeDecode(parsedUrl.searchParams.get('fromPc')) ||
          safeDecode(h['x-from-pc']) ||
          'Office PC';
        const toPc =
          safeDecode(parsedUrl.searchParams.get('toPc')) ||
          safeDecode(h['x-to-pc']) ||
          activePcName;
        const fileName =
          safeDecode(parsedUrl.searchParams.get('fileName')) ||
          safeDecode(h['x-file-name']) ||
          'file';
        const rawMime =
          safeDecode(parsedUrl.searchParams.get('mimeType')) ||
          safeDecode(h['x-mime-type']) ||
          safeDecode(h['content-type']) ||
          '';
        const mimeType = installerMime(fileName) ||
          (rawMime && rawMime !== 'application/octet-stream'
            ? rawMime.split(';')[0].trim()
            : inferMimeFromFileName(fileName));
        const note =
          safeDecode(parsedUrl.searchParams.get('note')) ||
          safeDecode(h['x-note']) ||
          '';
        const messageId =
          safeDecode(parsedUrl.searchParams.get('messageId')) ||
          safeDecode(h['x-message-id']) ||
          `lan_pc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

        const cfg = loadConfig();
        const baseDir = cfg.folderPath || path.join(app.getPath('downloads'), 'SiteDrop');
        const pcFolderName = buildPcFolderName(fromPc);
        const safeFile = sanitizeWinName(fileName, 'file');
        const targetDir = path.join(baseDir, pcFolderName);
        try {
          const { finalPath, bytesReceived } = await receiveLanFile(req, targetDir, safeFile);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, messageId, fileSize: bytesReceived, pcName: activePcName }));

          queueTransferToast(`${fromPc} (Office PC)`, fileName);

          if (mainWindow && !mainWindow.isDestroyed()) {
            const localFileUrl = `http://127.0.0.1:${LAN_HTTP_PORT}/file?path=${encodeURIComponent(finalPath)}&mime=${encodeURIComponent(mimeType)}`;
            mainWindow.webContents.send('sitedrop:lan-pc-message-received', {
              messageId,
              fromPc,
              toPc,
              fileName,
              mimeType,
              fileSize: bytesReceived,
              note,
              savedPath: finalPath,
              fileUrl: localFileUrl,
              transferMode: 'wifi'
            });
          }
        } catch (err) {
          console.warn('LAN receive failed', err.code || err.message);
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false }));
          }
        }
        return;
      }

      if (req.method === 'POST' && parsedUrl.pathname === '/upload') {
        const h = req.headers || {};
        const senderName =
          safeDecode(parsedUrl.searchParams.get('senderName')) ||
          safeDecode(h['x-sender-name']) ||
          safeDecode(h['x-staff-name']) ||
          'Staff';
        const senderRole =
          safeDecode(parsedUrl.searchParams.get('senderRole')) ||
          safeDecode(h['x-sender-role']) ||
          safeDecode(h['x-staff-role']) ||
          'Office Staff';
        const fileName =
          safeDecode(parsedUrl.searchParams.get('fileName')) ||
          safeDecode(parsedUrl.searchParams.get('filename')) ||
          safeDecode(h['x-file-name']) ||
          safeDecode(h['x-filename']) ||
          'file';
        const rawMime =
          safeDecode(parsedUrl.searchParams.get('mimeType')) ||
          safeDecode(h['x-mime-type']) ||
          safeDecode(h['x-file-type']) ||
          safeDecode(h['content-type']) ||
          '';
        const mimeType = installerMime(fileName) ||
          (rawMime && rawMime !== 'application/octet-stream'
            ? rawMime.split(';')[0].trim()
            : inferMimeFromFileName(fileName));
        const taskTag =
          safeDecode(parsedUrl.searchParams.get('taskTag')) ||
          safeDecode(parsedUrl.searchParams.get('action')) ||
          safeDecode(h['x-action']) ||
          'Print';
        const urgentParam =
          parsedUrl.searchParams.get('urgent') ||
          String(h['x-urgent'] || '');
        const note =
          safeDecode(parsedUrl.searchParams.get('note')) ||
          (urgentParam === 'true' ? 'urgent' : '');
        const targetPc =
          safeDecode(parsedUrl.searchParams.get('targetPc')) ||
          safeDecode(h['x-pc-name']) ||
          activePcName;
        const transferId =
          safeDecode(parsedUrl.searchParams.get('transferId')) ||
          safeDecode(h['x-message-id']) ||
          `lan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

        const cfg = loadConfig();
        const baseDir = cfg.folderPath || path.join(app.getPath('downloads'), 'SiteDrop');
        const folderName = sanitizeWinName(`${senderName} - ${senderRole}`, 'General');
        const safeFile = sanitizeWinName(fileName, 'file');
        const targetDir = path.join(baseDir, folderName);
        try {
          const [{ finalPath, bytesReceived }, senderUid] = await Promise.all([
            receiveLanFile(req, targetDir, safeFile),
            verifiedLanSender(h, parsedUrl.searchParams)
          ]);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, transferId, fileSize: bytesReceived, pcName: activePcName }));

          const isUrgent = note.toLowerCase().includes('urgent') || urgentParam === 'true';
          const toastTitle = isUrgent ? `URGENT · ${senderName} (${senderRole})` : `${senderName} (${senderRole})`;
          queueTransferToast(toastTitle, `${taskTag} — ${fileName}`);

          if (mainWindow && !mainWindow.isDestroyed()) {
            const localFileUrl = `http://127.0.0.1:${LAN_HTTP_PORT}/file?path=${encodeURIComponent(finalPath)}&mime=${encodeURIComponent(mimeType)}`;
            mainWindow.webContents.send('sitedrop:lan-file-received', {
              transferId,
              senderUid,
              forwarded: h['x-forwarded'] === 'true',
              senderName,
              senderRole,
              fileName,
              mimeType,
              fileSize: bytesReceived,
              taskTag,
              note,
              targetPc,
              savedPath: finalPath,
              fileUrl: localFileUrl
            });
          }
        } catch (err) {
          console.warn('LAN receive failed', err.code || err.message);
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false }));
          }
        }
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    };
    lanHttpServer = http.createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
        else res.destroy();
      });
    });

    lanHttpServer.requestTimeout = 0;
    lanHttpServer.timeout = 120_000;
    lanHttpServer.keepAliveTimeout = 15_000;
    lanHttpServer.listen(LAN_HTTP_PORT, '0.0.0.0');
  } catch {}

  try {
    lanUdpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    lanUdpSocket.on('message', (msg, rinfo) => {
      if (msg.toString('utf8').trim() === 'SITEDROP_DISCOVER') {
        const ip = getLocalLanIp();
        if (!ip) return;
        const payload = Buffer.from(JSON.stringify({
          pcName: activePcName,
          ip,
          port: LAN_HTTP_PORT
        }));
        lanUdpSocket.send(payload, 0, payload.length, rinfo.port, rinfo.address);
      }
    });
    lanUdpSocket.bind(LAN_UDP_PORT, '0.0.0.0');
  } catch {}
}

function registerIpcHandlers() {
  ipcMain.on('sitedrop:notify', (_, data) => {
    queueTransferToast(data && data.title, data && data.body);
  });

  ipcMain.on('sitedrop:set-pc-name', (_, pcName) => {
    if (typeof pcName === 'string' && pcName.trim()) {
      activePcName = pcName.trim();
      const cfg = loadConfig();
      saveConfig({ ...cfg, pcName: activePcName });
    }
  });

  ipcMain.handle('sitedrop:get-lan-info', () => {
    return {
      ip: getLocalLanIp(),
      ips: getAllLocalLanIps(),
      port: LAN_HTTP_PORT,
      pcName: activePcName
    };
  });

  ipcMain.handle('sitedrop:discover-lan-pcs', () => {
    return Array.from(discoveredLanPeers.values()).map(({ pcName, ip, port, url }) => ({
      pcName,
      ip,
      port,
      url
    }));
  });

  ipcMain.handle('sitedrop:ping-lan-pc', async (_, params) => {
    if (!params || !params.ip) return false;
    return pingLanEndpoint(params.ip, params.port || LAN_HTTP_PORT);
  });

  ipcMain.handle('sitedrop:send-pc-lan-message', async (_, payload) => {
    return new Promise((resolve) => {
      try {
        const ip = String((payload && payload.ip) || '').trim();
        const port = Number((payload && payload.port) || LAN_HTTP_PORT);
        if (!ip) return resolve({ ok: false, reason: 'no-ip' });

        const bodyStr = JSON.stringify({
          messageId: payload.messageId || `lan_pc_${Date.now()}`,
          fromPc: payload.fromPc || activePcName,
          toPc: payload.toPc || '',
          note: payload.note || '',
          voiceNoteData: payload.voiceNoteData || '',
          voiceNoteMimeType: payload.voiceNoteMimeType || '',
          voiceNoteDurationSec: payload.voiceNoteDurationSec || 0
        });
        const bodyBuf = Buffer.from(bodyStr, 'utf8');

        const req = http.request(
          {
            hostname: ip,
            port,
            path: '/pc-message',
            method: 'POST',
            timeout: 5000,
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': bodyBuf.length
            }
          },
          (res) => {
            res.resume();
            resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, messageId: payload.messageId });
          }
        );

        req.on('timeout', () => {
          req.destroy();
          resolve({ ok: false, reason: 'timeout' });
        });
        req.on('error', (err) => resolve({ ok: false, reason: err.message }));
        req.write(bodyBuf);
        req.end();
      } catch (err) {
        resolve({ ok: false, reason: err && err.message ? err.message : 'failed' });
      }
    });
  });

  ipcMain.handle('sitedrop:send-pc-lan-file', async (_, payload) => {
    return new Promise((resolve) => {
      try {
        const ip = String((payload && payload.ip) || '').trim();
        const port = Number((payload && payload.port) || LAN_HTTP_PORT);
        const fileName = String((payload && payload.fileName) || 'file');
        const mimeType = installerMime(fileName) || String((payload && payload.mimeType) || inferMimeFromFileName(fileName));
        const fromPc = String((payload && payload.fromPc) || activePcName);
        const toPc = String((payload && payload.toPc) || '');
        const note = String((payload && payload.note) || '');
        const messageId = String((payload && payload.messageId) || `lan_pc_${Date.now()}`);
        const filePath = payload && typeof payload.filePath === 'string' ? payload.filePath.trim() : '';

        if (!ip) return resolve({ ok: false, reason: 'no-ip' });

        const hasDiskFile = Boolean(filePath && fs.existsSync(filePath));
        const memBuffer = !hasDiskFile && payload && payload.bytes ? Buffer.from(payload.bytes) : null;
        if (!hasDiskFile && !memBuffer) {
          return resolve({ ok: false, reason: 'no-file-data' });
        }

        const totalBytes = hasDiskFile ? fs.statSync(filePath).size : memBuffer.length;
        const qs = new URLSearchParams({
          fromPc,
          toPc,
          fileName,
          mimeType,
          note,
          messageId
        }).toString();

        const req = http.request(
          {
            hostname: ip,
            port,
            path: `/pc-upload?${qs}`,
            method: 'POST',
            headers: {
              'Content-Type': mimeType,
              'Content-Length': totalBytes
            }
          },
          (res) => {
            res.resume();
            const ok = res.statusCode >= 200 && res.statusCode < 300;
            if (ok && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('sitedrop:lan-pc-upload-progress', { messageId, percent: 100 });
            }
            resolve({ ok, messageId, fileSize: totalBytes });
          }
        );

        req.setTimeout(120_000, () => req.destroy(new Error('PC upload stalled')));
        req.on('error', (err) => resolve({ ok: false, reason: err.message }));

        if (hasDiskFile) {
          const stream = fs.createReadStream(filePath, { highWaterMark: 262144 });
          let sent = 0;
          let lastEmit = 0;
          stream.on('data', (chunk) => {
            sent += chunk.length;
            const now = Date.now();
            if (now - lastEmit >= 200 || sent >= totalBytes) {
              lastEmit = now;
              const pct = totalBytes > 0 ? Math.min(99, Math.round((sent / totalBytes) * 100)) : 0;
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('sitedrop:lan-pc-upload-progress', { messageId, percent: pct });
              }
            }
          });
          stream.on('error', (err) => {
            req.destroy();
            resolve({ ok: false, reason: err.message });
          });
          req.once('close', () => stream.destroy());
          stream.pipe(req);
        } else {
          req.write(memBuffer);
          req.end();
        }
      } catch (err) {
        resolve({ ok: false, reason: err && err.message ? err.message : 'failed' });
      }
    });
  });

  ipcMain.handle('sitedrop:get-autosave', () => {
    const cfg = loadConfig();
    if (cfg.folderPath) {
      try { fs.mkdirSync(cfg.folderPath, { recursive: true }); } catch {}
    }
    return cfg;
  });

  ipcMain.handle('sitedrop:pick-autosave-folder', async () => {
    const cfg = loadConfig();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Site Drop Auto-Save Folder',
      defaultPath: cfg.folderPath || app.getPath('desktop'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) {
      return { ...cfg, canceled: true };
    }
    const updated = saveConfig({ ...cfg, enabled: true, folderPath: result.filePaths[0] });
    return { ...updated, canceled: false };
  });

  ipcMain.handle('sitedrop:toggle-autosave', (_, enabled) => {
    const cfg = loadConfig();
    if (!cfg.folderPath) {
      return { ...cfg, enabled: false };
    }
    return saveConfig({ ...cfg, enabled: Boolean(enabled) });
  });

  ipcMain.handle('sitedrop:open-autosave-folder', async () => {
    const cfg = loadConfig();
    if (!cfg.folderPath) {
      return { ok: false };
    }
    try { fs.mkdirSync(cfg.folderPath, { recursive: true }); } catch {}
    await shell.openPath(cfg.folderPath);
    return { ok: true };
  });

  ipcMain.handle('sitedrop:show-in-folder', async (_, filePath) => {
    const cfg = loadConfig();
    try {
      if (typeof filePath === 'string' && filePath.trim() && fs.existsSync(filePath)) {
        shell.showItemInFolder(path.resolve(filePath));
        return { ok: true };
      }
      if (!cfg.folderPath) return { ok: false };
      fs.mkdirSync(cfg.folderPath, { recursive: true });
      await shell.openPath(cfg.folderPath);
      return { ok: true };
    } catch {
      return { ok: false };
    }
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
      let finalPath;
      if (payload && payload.bytes) {
        const bytes = Buffer.from(payload.bytes);
        if (!bytes.length) return { ok: false, reason: 'empty' };
        ({ finalPath } = await saveStream([bytes], targetDir, safeFile, bytes.length));
      } else if (payload && typeof payload.fileUrl === 'string' && payload.fileUrl.startsWith('https://')) {
        const res = await fetch(payload.fileUrl);
        if (!res.ok || !res.body) throw new Error('Download failed');
        // Fetch decodes compressed responses, whose wire length can differ.
        const expected = res.headers.has('content-encoding') ? null : res.headers.get('content-length');
        try {
          ({ finalPath } = await saveStream(res.body, targetDir, safeFile, expected));
        } finally {
          if (!res.body.locked) await res.body.cancel().catch(() => {});
        }
      } else {
        return { ok: false, reason: 'empty' };
      }

      const mime = inferMimeFromFileName(safeFile);
      const localFileUrl = `http://127.0.0.1:${LAN_HTTP_PORT}/file?path=${encodeURIComponent(finalPath)}&mime=${encodeURIComponent(mime)}`;
      return { ok: true, savedPath: finalPath, fileUrl: localFileUrl };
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
    const initialCfg = loadConfig();
    if (initialCfg.pcName) activePcName = initialCfg.pcName;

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
    startFastLanServers();
    startLanPeerScanner();
    createWindow();
    createTray();
    setupAutoUpdater();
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
      url.includes('google.com') ||
      url.startsWith('http://127.0.0.1:4545')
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
          if (cfg.folderPath) {
            try { fs.mkdirSync(cfg.folderPath, { recursive: true }); } catch {}
            shell.openPath(cfg.folderPath);
          } else if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      {
        label: updateReady ? 'Restart and Install Update' :
          updateBusy ? 'Checking or downloading update…' : 'Check for Updates (v' + app.getVersion() + ')',
        enabled: !!autoUpdater && app.isPackaged && !updateBusy,
        click: async () => {
          if (!updateReady) return checkForDesktopUpdate(true);
          const { response } = await dialog.showMessageBox({
            type: 'question', title: 'Site Drop Update',
            message: 'Finish any transfers before restarting Site Drop.',
            buttons: ['Restart and Install', 'Later'], defaultId: 1, cancelId: 1
          });
          if (response === 0 && !isQuitting) autoUpdater.quitAndInstall(true, true);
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
          if (lanScannerTimer) clearInterval(lanScannerTimer);
          try { lanHttpServer && lanHttpServer.close(); } catch {}
          try { lanUdpSocket && lanUdpSocket.close(); } catch {}
          app.quit();
        }
      }
    ]);
  };

  refreshUpdateMenu = () => {
    if (!isQuitting && tray && !tray.isDestroyed()) tray.setContextMenu(buildMenu());
  };
  refreshUpdateMenu();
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
  if (lanScannerTimer) clearInterval(lanScannerTimer);
  try { lanHttpServer && lanHttpServer.close(); } catch {}
  try { lanUdpSocket && lanUdpSocket.close(); } catch {}
});
