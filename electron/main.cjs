/**
 * Electron Main Process for building a real Windows (.exe) GlassDesk application.
 * Captures the Windows desktop via desktopCapturer, saves P2P received files directly
 * to the user's Downloads folder, and executes OS-level Windows pointer/keyboard events.
 */
const { app, BrowserWindow, desktopCapturer, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

let mainWindow = null;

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
      sandbox: false,
    },
  });

  const devUrl = process.env.GLASSDESK_DEV_URL;
  if (devUrl) {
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
    const safeName = path.basename(String(fileName || 'received_file')).replace(/[^\w.\-\u0600-\u06FF ]/g, '_');
    const downloadsDir = path.resolve(app.getPath('downloads'));
    const targetPath = path.resolve(downloadsDir, safeName);
    if (!targetPath.startsWith(downloadsDir + path.sep)) {
      throw new Error('Blocked path traversal outside Downloads directory.');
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
 * (zero extra native C++ compilation required; can also swap in @nut-tree-fork/nut-js).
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
