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
const { app, BrowserWindow, desktopCapturer, ipcMain, screen, session, shell } = require('electron');
const http = require('http');
const path = require('path');
const fs = require('fs');

function createWin32InputBridge() {
  if (process.platform !== 'win32') return null;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');

    const MOUSEINPUT = koffi.struct('GD_MOUSEINPUT', {
      dx: 'long',
      dy: 'long',
      mouseData: 'uint32',
      dwFlags: 'uint32',
      time: 'uint32',
      dwExtraInfo: 'uintptr',
    });

    const KEYBDINPUT = koffi.struct('GD_KEYBDINPUT', {
      wVk: 'uint16',
      wScan: 'uint16',
      dwFlags: 'uint32',
      time: 'uint32',
      dwExtraInfo: 'uintptr',
    });

    const HARDWAREINPUT = koffi.struct('GD_HARDWAREINPUT', {
      uMsg: 'uint32',
      wParamL: 'uint16',
      wParamH: 'uint16',
    });

    const INPUT_UNION = koffi.union('GD_INPUT_UNION', {
      mi: MOUSEINPUT,
      ki: KEYBDINPUT,
      hi: HARDWAREINPUT,
    });

    const INPUT = koffi.struct('GD_INPUT', {
      type: 'uint32',
      u: INPUT_UNION,
    });

    const INPUT_SIZE = koffi.sizeof(INPUT);
    const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, GD_INPUT *pInputs, int cbSize)');
    const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)');

    const INPUT_MOUSE = 0;
    const INPUT_KEYBOARD = 1;
    const MOUSEEVENTF_MOVE = 0x0001;
    const MOUSEEVENTF_LEFTDOWN = 0x0002;
    const MOUSEEVENTF_LEFTUP = 0x0004;
    const MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const MOUSEEVENTF_RIGHTUP = 0x0010;
    const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    const MOUSEEVENTF_MIDDLEUP = 0x0040;
    const MOUSEEVENTF_WHEEL = 0x0800;
    const MOUSEEVENTF_HWHEEL = 0x1000;
    const MOUSEEVENTF_VIRTUALDESK = 0x4000;
    const MOUSEEVENTF_ABSOLUTE = 0x8000;
    const KEYEVENTF_EXTENDEDKEY = 0x0001;
    const KEYEVENTF_KEYUP = 0x0002;
    const KEYEVENTF_UNICODE = 0x0004;

    const SPECIAL_VK = {
      Backspace: 0x08,
      Tab: 0x09,
      Enter: 0x0d,
      Shift: 0x10,
      Control: 0x11,
      Alt: 0x12,
      Pause: 0x13,
      CapsLock: 0x14,
      Escape: 0x1b,
      Esc: 0x1b,
      ' ': 0x20,
      Space: 0x20,
      PageUp: 0x21,
      PageDown: 0x22,
      End: 0x23,
      Home: 0x24,
      ArrowLeft: 0x25,
      ArrowUp: 0x26,
      ArrowRight: 0x27,
      ArrowDown: 0x28,
      PrintScreen: 0x2c,
      Insert: 0x2d,
      Delete: 0x2e,
      Meta: 0x5b,
      OS: 0x5b,
      F1: 0x70,
      F2: 0x71,
      F3: 0x72,
      F4: 0x73,
      F5: 0x74,
      F6: 0x75,
      F7: 0x76,
      F8: 0x77,
      F9: 0x78,
      F10: 0x79,
      F11: 0x7a,
      F12: 0x7b,
    };

    const EXTENDED_VKS = new Set([
      0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b,
    ]);

    const toAbsCoords = (normX, normY) => {
      const clampedX = Math.max(0, Math.min(1, Number(normX)));
      const clampedY = Math.max(0, Math.min(1, Number(normY)));
      const primary = screen.getPrimaryDisplay();
      const bounds = primary ? primary.bounds : { x: 0, y: 0, width: 1920, height: 1080 };
      const targetPx = bounds.x + clampedX * bounds.width;
      const targetPy = bounds.y + clampedY * bounds.height;
      const vx = GetSystemMetrics(76) || 0;
      const vy = GetSystemMetrics(77) || 0;
      const vw = Math.max(1, GetSystemMetrics(78) || bounds.width);
      const vh = Math.max(1, GetSystemMetrics(79) || bounds.height);
      return {
        absX: Math.max(0, Math.min(65535, Math.round(((targetPx - vx) / vw) * 65535))),
        absY: Math.max(0, Math.min(65535, Math.round(((targetPy - vy) / vh) * 65535))),
      };
    };

    const makeMouse = (dx, dy, mouseData, dwFlags) => ({
      type: INPUT_MOUSE,
      u: { mi: { dx, dy, mouseData: mouseData >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } },
    });

    const makeKey = (wVk, wScan, dwFlags) => ({
      type: INPUT_KEYBOARD,
      u: { ki: { wVk, wScan, dwFlags, time: 0, dwExtraInfo: 0 } },
    });

    const sendBatch = (inputs) => {
      if (!inputs.length) return true;
      return SendInput(inputs.length, inputs, INPUT_SIZE) > 0;
    };

    const resolveVk = (keyName) => {
      if (!keyName || typeof keyName !== 'string') return 0;
      if (SPECIAL_VK[keyName]) return SPECIAL_VK[keyName];
      if (keyName.length === 1) {
        const upper = keyName.toUpperCase();
        const code = upper.charCodeAt(0);
        if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a)) {
          return code;
        }
      }
      return 0;
    };

    const sendKeyCombo = (vks) => {
      const inputs = [];
      for (const vk of vks) {
        const ext = EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
        inputs.push(makeKey(vk, 0, ext));
      }
      for (let i = vks.length - 1; i >= 0; i--) {
        const vk = vks[i];
        const ext = EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
        inputs.push(makeKey(vk, 0, ext | KEYEVENTF_KEYUP));
      }
      return sendBatch(inputs);
    };

    const sendUnicodeText = (text) => {
      const safe = String(text || '').slice(0, 500);
      if (!safe) return false;
      const inputs = [];
      for (let i = 0; i < safe.length; i++) {
        const unit = safe.charCodeAt(i);
        inputs.push(makeKey(0, unit, KEYEVENTF_UNICODE));
        inputs.push(makeKey(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
      }
      return sendBatch(inputs);
    };

    return {
      dispatch(payload) {
        const moveFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        if (payload.type === 'move') {
          const rx = Number(payload.x);
          const ry = Number(payload.y);
          if (!Number.isFinite(rx) || !Number.isFinite(ry)) return false;
          const { absX, absY } = toAbsCoords(rx, ry);
          return sendBatch([makeMouse(absX, absY, 0, moveFlags)]);
        }

        if (payload.type === 'mousedown' || payload.type === 'mouseup') {
          const rx = Number(payload.x);
          const ry = Number(payload.y);
          if (!Number.isFinite(rx) || !Number.isFinite(ry)) return false;
          const { absX, absY } = toAbsCoords(rx, ry);
          const isRight = payload.button === 'right';
          const isMiddle = payload.button === 'middle';
          const btnFlag =
            payload.type === 'mousedown'
              ? isRight
                ? MOUSEEVENTF_RIGHTDOWN
                : isMiddle
                  ? MOUSEEVENTF_MIDDLEDOWN
                  : MOUSEEVENTF_LEFTDOWN
              : isRight
                ? MOUSEEVENTF_RIGHTUP
                : isMiddle
                  ? MOUSEEVENTF_MIDDLEUP
                  : MOUSEEVENTF_LEFTUP;
          return sendBatch([
            makeMouse(absX, absY, 0, moveFlags),
            makeMouse(absX, absY, 0, btnFlag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
          ]);
        }

        if (payload.type === 'click') {
          const rx = Number(payload.x);
          const ry = Number(payload.y);
          if (!Number.isFinite(rx) || !Number.isFinite(ry)) return false;
          const { absX, absY } = toAbsCoords(rx, ry);
          const absFlags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
          if (payload.button === 'right') {
            return sendBatch([
              makeMouse(absX, absY, 0, moveFlags),
              makeMouse(absX, absY, 0, MOUSEEVENTF_RIGHTDOWN | absFlags),
              makeMouse(absX, absY, 0, MOUSEEVENTF_RIGHTUP | absFlags),
            ]);
          }
          const batch = [
            makeMouse(absX, absY, 0, moveFlags),
            makeMouse(absX, absY, 0, MOUSEEVENTF_LEFTDOWN | absFlags),
            makeMouse(absX, absY, 0, MOUSEEVENTF_LEFTUP | absFlags),
          ];
          if (payload.button === 'double') {
            batch.push(makeMouse(absX, absY, 0, MOUSEEVENTF_LEFTDOWN | absFlags));
            batch.push(makeMouse(absX, absY, 0, MOUSEEVENTF_LEFTUP | absFlags));
          }
          return sendBatch(batch);
        }

        if (payload.type === 'scroll') {
          const inputs = [];
          if (Number.isFinite(Number(payload.x)) && Number.isFinite(Number(payload.y))) {
            const { absX, absY } = toAbsCoords(Number(payload.x), Number(payload.y));
            inputs.push(makeMouse(absX, absY, 0, moveFlags));
          }
          const dy = Math.max(-1200, Math.min(1200, Number(payload.deltaY) || 0));
          const dx = Math.max(-1200, Math.min(1200, Number(payload.deltaX) || 0));
          if (dy !== 0) {
            inputs.push(makeMouse(0, 0, Math.round(-dy), MOUSEEVENTF_WHEEL));
          }
          if (dx !== 0) {
            inputs.push(makeMouse(0, 0, Math.round(dx), MOUSEEVENTF_HWHEEL));
          }
          return inputs.length ? sendBatch(inputs) : false;
        }

        if (payload.type === 'text') {
          return sendUnicodeText(payload.text);
        }

        if (payload.type === 'key') {
          const keyStr = String(payload.key || '');
          const hasModifier = Boolean(payload.ctrl || payload.alt || payload.meta);
          if (!hasModifier && keyStr.length === 1 && keyStr !== ' ') {
            return sendUnicodeText(keyStr);
          }
          const vk = resolveVk(keyStr);
          if (!vk) {
            return keyStr.length === 1 ? sendUnicodeText(keyStr) : false;
          }
          const vks = [];
          if (payload.ctrl) vks.push(0x11);
          if (payload.alt) vks.push(0x12);
          if (payload.shift) vks.push(0x10);
          if (payload.meta) vks.push(0x5b);
          vks.push(vk);
          return sendKeyCombo(vks);
        }

        if (payload.type === 'windows_shortcut') {
          switch (payload.action) {
            case 'win':
              return sendKeyCombo([0x5b]);
            case 'alt_tab':
              return sendKeyCombo([0x12, 0x09]);
            case 'copy':
              return sendKeyCombo([0x11, 0x43]);
            case 'paste':
              return sendKeyCombo([0x11, 0x56]);
            case 'esc':
              return sendKeyCombo([0x1b]);
            case 'task_manager':
              return sendKeyCombo([0x11, 0x10, 0x1b]);
            case 'show_desktop':
              return sendKeyCombo([0x5b, 0x44]);
            default:
              return false;
          }
        }

        return false;
      },
    };
  } catch (err) {
    console.warn('Win32 native SendInput unavailable, falling back to window input:', err?.message || err);
    return null;
  }
}

const win32Input = createWin32InputBridge();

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
 * Dispatches validated system-wide OS input on Windows using Win32 SendInput via koffi N-API
 * (full AnyDesk-style desktop mouse, drag, wheel scroll, Unicode keyboard, and shortcuts)
 * with graceful fallback to Electron window input when unavailable.
 */
ipcMain.handle('glassdesk:get-control-status', async () => ({
  systemWide: Boolean(win32Input),
  platform: process.platform,
}));

ipcMain.handle('glassdesk:inject-input', async (_event, payload) => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  if (win32Input) {
    try {
      if (win32Input.dispatch(payload)) {
        return true;
      }
    } catch (err) {
      console.warn('Win32 SendInput dispatch error:', err);
    }
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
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
