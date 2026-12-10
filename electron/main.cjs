/**
 * Electron Main Process for building a hardened Windows (.exe) GlassDesk application.
 * Captures the Windows desktop via desktopCapturer, saves P2P received files safely
 * inside the user's Downloads folder, and executes strictly validated Win32 pointer events.
 */
const { app, BrowserWindow, desktopCapturer, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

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
 * Executes OS-level Windows pointer/click input via PowerShell Win32 user32.dll
 * with strictly integer-clamped screen coordinates (no interpolated strings).
 */
ipcMain.handle('glassdesk:inject-input', async (_event, payload) => {
  if (process.platform !== 'win32' || !payload || typeof payload !== 'object') return false;
  try {
    const display = screen.getPrimaryDisplay();
    const width = Math.round(display.size.width * display.scaleFactor);
    const height = Math.round(display.size.height * display.scaleFactor);

    if (payload.type === 'move' || payload.type === 'click') {
      const rawX = Number(payload.x);
      const rawY = Number(payload.y);
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return false;

      const px = Math.round(Math.max(0, Math.min(1, rawX)) * width);
      const py = Math.round(Math.max(0, Math.min(1, rawY)) * height);
      if (!Number.isInteger(px) || !Number.isInteger(py)) return false;

      const CLICK_MAP = {
        right: '[Win32]::mouse_event(0x0008,0,0,0,0); [Win32]::mouse_event(0x0010,0,0,0,0);',
        left: '[Win32]::mouse_event(0x0002,0,0,0,0); [Win32]::mouse_event(0x0004,0,0,0,0);',
      };
      const clickFlag =
        payload.type === 'click'
          ? payload.button === 'right'
            ? CLICK_MAP.right
            : CLICK_MAP.left
          : '';

      const script = `
        Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Win32 { [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo); }'
        [Win32]::SetCursorPos(${px}, ${py}) | Out-Null
        ${clickFlag}
      `;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
      return true;
    }
    return false;
  } catch (err) {
    console.error('Windows input injection failed:', err);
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
