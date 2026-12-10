import type { PlatformType, RemoteControlEvent } from '../types/remote';

export interface NativeBridgeAPI {
  runtime: 'capacitor-android' | 'electron-windows' | 'web';
  injectControlEvent: (event: RemoteControlEvent) => Promise<boolean>;
  requestDesktopSourceId?: () => Promise<string | null>;
  saveReceivedFile?: (name: string, blob: Blob) => Promise<boolean>;
}

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: {
        App?: {
          addListener: (
            eventName: 'appUrlOpen',
            listenerFunc: (event: { url: string }) => void,
          ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> };
          getLaunchUrl?: () => Promise<{ url?: string } | undefined>;
        };
        Browser?: {
          open: (options: { url: string; presentationStyle?: 'fullscreen' | 'popover' }) => Promise<void>;
          close?: () => Promise<void>;
        };
        GlassDeskUpdater?: {
          getPermissionsStatus: () => Promise<{
            notificationsGranted: boolean;
            installPackagesGranted: boolean;
            batteryOptimizationIgnored: boolean;
            sdkInt: number;
            versionName: string;
            versionCode: number;
          }>;
          requestNotificationPermission: () => Promise<{ requested: boolean }>;
          requestInstallPermission: () => Promise<{ opened: boolean }>;
          requestBatteryOptimizationExemption: () => Promise<{ opened: boolean }>;
          setGithubRepo: (payload: { repo: string }) => Promise<{ ok: boolean }>;
          checkNowInBackground: (payload?: { force?: boolean }) => Promise<{ enqueued: boolean }>;
          downloadAndInstallApk: (payload: {
            url: string;
            versionName: string;
          }) => Promise<{ downloadId: number; started: boolean }>;
          showUpdateNotification: (payload: {
            title: string;
            body: string;
            downloadUrl: string;
            versionName: string;
          }) => Promise<{ ok: boolean }>;
          startLocalGoogleAuth?: (payload: {
            state: string;
          }) => Promise<{ started: boolean; port: number }>;
          addListener?: (
            eventName: 'googleAuthCallback',
            listenerFunc: (event: {
              idToken?: string;
              accessToken?: string;
              state?: string;
            }) => void,
          ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> };
        };
        GlassDeskRemote?: {
          startScreenCapture: () => Promise<{ granted: boolean }>;
          injectEvent: (payload: Record<string, unknown>) => Promise<{ ok: boolean }>;
          requestAccessibilityPermission: () => Promise<{ enabled: boolean }>;
          showUpdateNotification?: (payload: {
            title: string;
            body: string;
            downloadUrl: string;
          }) => Promise<{ ok: boolean }>;
        };
      };
    };
    glassDeskElectron?: {
      platform: string;
      getPrimaryScreenSourceId: () => Promise<string | null>;
      injectInput: (event: RemoteControlEvent) => Promise<boolean>;
      saveFileToDownloads: (fileName: string, buffer: ArrayBuffer) => Promise<boolean>;
    };
  }
}

export function detectRuntime(): NativeBridgeAPI['runtime'] {
  if (typeof window !== 'undefined') {
    if (window.glassDeskElectron) return 'electron-windows';
    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor.getPlatform?.() === 'android') {
      return 'capacitor-android';
    }
  }
  return 'web';
}

export function detectPlatform(): PlatformType {
  const runtime = detectRuntime();
  if (runtime === 'capacitor-android') return 'android';
  if (runtime === 'electron-windows') return 'windows';

  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent.toLowerCase();
    if (/android/.test(ua)) return 'android';
    if (/windows|win32|win64/.test(ua)) return 'windows';
  }
  return 'web';
}

export function detectDefaultDeviceName(): string {
  const platform = detectPlatform();
  if (typeof navigator === 'undefined') return 'GlassDesk Device';
  const ua = navigator.userAgent;

  if (platform === 'android') {
    const match = ua.match(/Android\s[\d.]+;\s([^;)]+)/i);
    if (match?.[1]) {
      return `${match[1].trim().slice(0, 48)} (Android)`;
    }
    return 'هاتف Android';
  }

  if (platform === 'windows') {
    if (window.glassDeskElectron) return 'كمبيوتر Windows (EXE)';
    return 'كمبيوتر Windows';
  }

  if (/macintosh|mac os/i.test(ua)) return 'جهاز macOS';
  if (/iphone|ipad/i.test(ua)) return 'جهاز iOS';
  return 'متصفح Web';
}

export function getOrCreateLocalDeviceIdentity(uid?: string): {
  deviceId: string;
  pairingCode: string;
} {
  const safeUidSuffix = uid ? uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) : 'anon';
  const STORAGE_ID_KEY = `glassdesk_device_id_v2_${safeUidSuffix}`;
  const STORAGE_CODE_KEY = `glassdesk_pairing_code_v2_${safeUidSuffix}`;

  let deviceId = localStorage.getItem(STORAGE_ID_KEY);
  let pairingCode = localStorage.getItem(STORAGE_CODE_KEY);

  if (!deviceId || !/^[a-zA-Z0-9_-]{8,64}$/.test(deviceId)) {
    const rand = crypto.getRandomValues(new Uint32Array(3));
    deviceId = `dev_${safeUidSuffix}_${rand[0].toString(36)}${rand[1].toString(36)}${rand[2].toString(36)}`.slice(
      0,
      40,
    );
    localStorage.setItem(STORAGE_ID_KEY, deviceId);
  }

  if (!pairingCode || !/^\d{3}-\d{3}-\d{3}$/.test(pairingCode)) {
    const nums = crypto.getRandomValues(new Uint32Array(3));
    const p1 = String(100 + (nums[0] % 900));
    const p2 = String(100 + (nums[1] % 900));
    const p3 = String(100 + (nums[2] % 900));
    pairingCode = `${p1}-${p2}-${p3}`;
    localStorage.setItem(STORAGE_CODE_KEY, pairingCode);
  }

  return { deviceId, pairingCode };
}

export function getScreenResolutionLabel(): string {
  if (typeof window === 'undefined') return '1920x1080';
  const w = Math.round(window.screen.width * (window.devicePixelRatio || 1));
  const h = Math.round(window.screen.height * (window.devicePixelRatio || 1));
  return `${w}x${h}`.slice(0, 32);
}

/**
 * Captures the local screen stream across Electron (desktopCapturer), Capacitor Android, and Web Browsers.
 */
export async function captureLocalScreen(): Promise<MediaStream> {
  // 1. Electron Windows EXE native desktopCapturer path
  if (window.glassDeskElectron) {
    const sourceId = await window.glassDeskElectron.getPrimaryScreenSourceId();
    if (sourceId) {
      return navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          // Electron Chrome mandatory constraints for desktopCapturer
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
            maxFrameRate: 30,
          },
        } as unknown as MediaTrackConstraints,
      });
    }
  }

  // 2. Capacitor Android APK native MediaProjection warm-up
  if (window.Capacitor?.Plugins?.GlassDeskRemote) {
    await window.Capacitor.Plugins.GlassDeskRemote.startScreenCapture();
  }

  // 3. Standard WebRTC Screen Capture API (Chrome Desktop, Edge, Android Chrome / WebView with MediaProjection)
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    throw new Error(
      'مشاركة الشاشة تتطلب متصفح Chrome/Edge حديث على الكمبيوتر، أو تشغيل تطبيق Capacitor APK على أندرويد بصلاحية MediaProjection.',
    );
  }

  return navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: 30, max: 60 },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
    audio: false,
  });
}

/**
 * Dispatches incoming remote control input events to native Electron/Capacitor hooks when available.
 */
export async function dispatchNativeControlEvent(event: RemoteControlEvent): Promise<boolean> {
  if (window.glassDeskElectron) {
    return window.glassDeskElectron.injectInput(event);
  }

  if (window.Capacitor?.Plugins?.GlassDeskRemote) {
    const res = await window.Capacitor.Plugins.GlassDeskRemote.injectEvent(
      event as unknown as Record<string, unknown>,
    );
    return Boolean(res?.ok);
  }

  return false;
}

/**
 * Saves a received file cleanly via Electron Downloads folder or standard Browser download anchor.
 */
export async function saveReceivedBlob(fileName: string, blob: Blob): Promise<void> {
  if (window.glassDeskElectron) {
    const arrayBuffer = await blob.arrayBuffer();
    const ok = await window.glassDeskElectron.saveFileToDownloads(fileName, arrayBuffer);
    if (ok) return;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
