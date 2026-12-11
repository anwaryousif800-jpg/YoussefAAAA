/**
 * Electron Main Process for building a hardened Windows (.exe) GlassDesk application.
 * Captures the Windows desktop via desktopCapturer, saves P2P received files safely
 * inside the user's Downloads folder, and executes strictly validated Win32 pointer events.
 */
const { app, BrowserWindow, desktopCapturer, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const MAX_SAVE_FILE_BYTES = 250 * 1024 * 1024; // 250 MB cap
const ALLOWED_EXTERNAL_HOSTS = new Set([
  'accounts.google.com',
  'turing-destination-tzp7b.firebaseapp.com',
  'github.com',
]);

let mainWindow = null;

function isAllowedNavigationUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'file:') return true;
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return parsed.protocol === 'https:' && ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function createWindow() {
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
    if (!isAllowedNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  // Restrict popup windows strictly to Google / Firebase auth popups
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedNavigationUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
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
  if (devUrl && isAllowedNavigationUrl(devUrl)) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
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

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
