/**
 * Electron Main Process for building a hardened Windows (.exe) GlassDesk application.
 *
 * Serves the bundled `dist/` folder over a strict loopback-only HTTP server
 * (`http://localhost:45871`, bound exclusively to `127.0.0.1`) so that:
 *  1) Root-relative Vite bundle paths (`/assets/...`, `/src/assets/...`) load cleanly
 *     (eliminating the blank dark screen caused by `file://` path resolution).
 *  2) Firebase Authentication (`signInWithPopup`) works natively on `localhost`
 *     (which is a Chromium Secure Context and an authorized Firebase domain) and
 *     persists user login sessions across app restarts.
 *  3) WebRTC screen sharing (`desktopCapturer` & `getDisplayMedia`) and P2P file saving
 *     work reliably inside a sandboxed Electron renderer.
 */
const { app, BrowserWindow, desktopCapturer, ipcMain, session, shell } = require('electron');
const http = require('http');
const path = require('path');
const fs = require('fs');

const MAX_SAVE_FILE_BYTES = 250 * 1024 * 1024; // 250 MB cap
const PREFERRED_PORTS = [45871, 45872, 45873, 45874, 45875, 45876, 45877, 45878, 45879, 45880, 0];

const ALLOWED_AUTH_EXACT_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'myaccount.google.com',
  'turing-destination-tzp7b.firebaseapp.com',
]);

const ALLOWED_AUTH_HOST_SUFFIXES = [
  '.google.com',
  '.googleapis.com',
  '.gstatic.com',
];

const ALLOWED_EXTERNAL_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'release-assets-cdn.githubusercontent.com',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

let mainWindow = null;
let localServer = null;
let localOrigin = '';

function isAllowedAuthPopupUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (localOrigin && parsed.origin === localOrigin) return true;
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_AUTH_EXACT_HOSTS.has(host)) return true;
    return ALLOWED_AUTH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

function isAllowedExternalDownloadUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_EXTERNAL_DOWNLOAD_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

function isAllowedMainNavigationUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (localOrigin && parsed.origin === localOrigin) return true;
    return isAllowedAuthPopupUrl(rawUrl);
  } catch {
    return false;
  }
}

/**
 * Starts a hardened read-only loopback static server serving `dist/`.
 * Enforces strict `127.0.0.1` binding, GET/HEAD-only methods, and path-traversal confinement.
 */
function startStaticDistServer(distDir) {
  const rootDir = path.resolve(distDir);
  const indexHtmlPath = path.join(rootDir, 'index.html');

  const requestHandler = (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let pathname = '/';
    try {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (pathname.includes('\0')) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let candidatePath = path.resolve(rootDir, relativePath);

    // Strict path traversal confinement inside dist/
    if (candidatePath !== rootDir && !candidatePath.startsWith(rootDir + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const serveFile = (filePath) => {
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const isImmutableAsset = filePath.startsWith(path.join(rootDir, 'assets') + path.sep);
      const headers = {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-store',
      };

      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Failed to read application asset');
          return;
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(data);
        }
      });
    };

    fs.stat(candidatePath, (err, stats) => {
      if (!err && stats.isFile()) {
        serveFile(candidatePath);
        return;
      }

      // SPA fallback ONLY for extensionless routes; missing static assets return 404
      if (!path.extname(relativePath) && fs.existsSync(indexHtmlPath)) {
        serveFile(indexHtmlPath);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    });
  };

  return new Promise((resolve, reject) => {
    let idx = 0;

    const tryNextPort = () => {
      if (idx >= PREFERRED_PORTS.length) {
        reject(new Error('Could not bind local GlassDesk loopback server on any port.'));
        return;
      }
      const port = PREFERRED_PORTS[idx++];
      const server = http.createServer(requestHandler);

      server.once('error', (err) => {
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES') && idx < PREFERRED_PORTS.length) {
          tryNextPort();
        } else {
          reject(err);
        }
      });

      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve({ server, port: boundPort });
      });
    };

    tryNextPort();
  });
}

async function createWindow() {
  // Strip Electron/GlassDesk tokens from User-Agent so Google Sign-In popup accepts it cleanly
  const cleanChromeUa = app.userAgentFallback
    .replace(/\s*Electron\/[^\s]+/g, '')
    .replace(/\s*GlassDesk\/[^\s]+/g, '');
  app.userAgentFallback = cleanChromeUa;

  // Enable seamless Windows desktop screen capture for getDisplayMedia as well as desktopCapturer
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      if (sources[0]) {
        callback({ video: sources[0] });
        return;
      }
    } catch (err) {
      console.error('Display media request failed:', err);
    }
    callback({});
  });

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#090d16',
    icon: path.join(__dirname, 'icon.ico'),
    title: 'GlassDesk — Remote Desktop',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Block navigation hijacking to untrusted third-party origins
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedMainNavigationUrl(targetUrl)) {
      event.preventDefault();
      if (isAllowedExternalDownloadUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  // Allow Google / Firebase OAuth popups in a sandboxed BrowserWindow; open GitHub release links externally
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalDownloadUrl(url)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    if (isAllowedAuthPopupUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          backgroundColor: '#090d16',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.GLASSDESK_DEV_URL;
  if (devUrl && isAllowedAuthPopupUrl(devUrl)) {
    await mainWindow.loadURL(devUrl);
    return;
  }

  if (!localServer) {
    const distDir = path.join(__dirname, '..', 'dist');
    const { server, port } = await startStaticDistServer(distDir);
    localServer = server;
    localOrigin = `http://localhost:${port}`;
  }
  await mainWindow.loadURL(`${localOrigin}/`);
}

ipcMain.handle('glassdesk:get-primary-screen-source', async () => {
  const sources = await desktopCapturer.getSources({ types: ['screen'] });
  return sources[0] ? sources[0].id : null;
});

ipcMain.handle('glassdesk:save-file', async (_event, fileName, arrayBuffer) => {
  try {
    if (!arrayBuffer || typeof arrayBuffer.byteLength !== 'number') {
      throw new Error('Invalid file buffer.');
    }
    if (arrayBuffer.byteLength > MAX_SAVE_FILE_BYTES) {
      throw new Error('File exceeds 250 MB safety limit.');
    }

    const base = path.basename(String(fileName || 'received_file'));
    const sanitized = base
      .replace(/[^\w.\-\u0600-\u06FF ]/g, '_')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 140);
    const safeName = sanitized || `glassdesk_file_${Date.now()}.bin`;

    const downloadsDir = path.resolve(app.getPath('downloads'));
    let targetPath = path.resolve(downloadsDir, safeName);
    if (!targetPath.startsWith(downloadsDir + path.sep)) {
      throw new Error('Blocked path traversal outside Downloads directory.');
    }

    // Avoid silently overwriting an existing file in Downloads
    if (fs.existsSync(targetPath)) {
      const ext = path.extname(safeName);
      const stem = safeName.slice(0, safeName.length - ext.length);
      targetPath = path.resolve(downloadsDir, `${stem}_${Date.now()}${ext}`);
      if (!targetPath.startsWith(downloadsDir + path.sep)) {
        throw new Error('Blocked path traversal outside Downloads directory.');
      }
    }

    await fs.promises.writeFile(targetPath, Buffer.from(arrayBuffer));
    return true;
  } catch (err) {
    console.error('Failed to save received file:', err);
    return false;
  }
});

/**
 * Dispatches validated pointer/click input inside the GlassDesk window using Electron's
 * built-in sandboxed `webContents.sendInputEvent` (zero child-process / PowerShell spawning,
 * preventing Windows Defender / AMSI false-positive quarantines).
 */
ipcMain.handle('glassdesk:inject-input', async (_event, payload) => {
  if (!mainWindow || mainWindow.isDestroyed() || !payload || typeof payload !== 'object') {
    return false;
  }
  try {
    const [winW, winH] = mainWindow.getContentSize();
    if (payload.type === 'move' || payload.type === 'click') {
      const rawX = Number(payload.x);
      const rawY = Number(payload.y);
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return false;

      const x = Math.round(Math.max(0, Math.min(1, rawX)) * Math.max(1, winW));
      const y = Math.round(Math.max(0, Math.min(1, rawY)) * Math.max(1, winH));

      if (payload.type === 'move') {
        mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x, y });
        return true;
      }

      const button = payload.button === 'right' ? 'right' : 'left';
      const clickCount = payload.button === 'double' ? 2 : 1;
      mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount });
      mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount });
      return true;
    }
    return false;
  } catch (err) {
    console.error('Window input dispatch failed:', err);
    return false;
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    void createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    if (localServer) {
      try {
        localServer.close();
      } catch {
        // ignore
      }
      localServer = null;
    }
  });
}
