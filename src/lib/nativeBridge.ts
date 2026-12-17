import type { PlatformType, RemoteControlEvent, SystemControlStatus } from '../types/remote';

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
          fetchLatestRelease?: (payload?: { repo?: string }) => Promise<{
            found: boolean;
            versionName?: string;
            versionCode?: number;
            apkDownloadUrl?: string;
          }>;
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
          saveAuthSession?: (payload: { refreshToken: string }) => Promise<{ ok: boolean }>;
          clearAuthSession?: () => Promise<{ ok: boolean }>;
          startRealtimeNotifications?: () => Promise<{ ok: boolean }>;
          showGeneralNotification?: (payload: {
            messageId: string;
            title: string;
            body: string;
          }) => Promise<{ ok: boolean }>;
          signInWithGoogleNative?: (payload?: {
            webClientId?: string;
          }) => Promise<{
            ok: boolean;
            idToken?: string;
            email?: string;
            displayName?: string;
            cancelled?: boolean;
            needsShaSetup?: boolean;
            code?: number;
          }>;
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
          startScreenCapture: () => Promise<{ granted: boolean; width?: number; height?: number }>;
          stopScreenCapture?: () => Promise<{ stopped: boolean }>;
          getControlStatus?: () => Promise<{
            systemWide: boolean;
            needsAccessibility?: boolean;
            accessibilityEnabled?: boolean;
          }>;
          injectEvent: (
            payload: Record<string, unknown>,
          ) => Promise<{ ok: boolean; systemWide?: boolean; needsAccessibility?: boolean }>;
          requestAccessibilityPermission: () => Promise<{ enabled: boolean; opened?: boolean }>;
          addListener?: (
            eventName: 'screenFrame' | 'screenCaptureStopped',
            listenerFunc: (event: {
              dataUrl?: string;
              width?: number;
              height?: number;
              stopped?: boolean;
            }) => void,
          ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> };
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
      getControlStatus?: () => Promise<{ systemWide: boolean; platform: string }>;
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

  // 2. Capacitor Android APK native MediaProjection -> offscreen canvas WebRTC MediaStream
  const remotePlugin = window.Capacitor?.Plugins?.GlassDeskRemote;
  if (
    window.Capacitor?.isNativePlatform?.() &&
    remotePlugin?.startScreenCapture &&
    typeof document !== 'undefined'
  ) {
    const res = await remotePlugin.startScreenCapture();
    if (!res?.granted) {
      throw new Error('لم يتم منح صلاحية مشاركة الشاشة. اضغط «البدء الآن» عند ظهور نافذة أندرويد.');
    }

    const width = Math.max(360, res.width || 720);
    const height = Math.max(480, res.height || 1280);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      await remotePlugin.stopScreenCapture?.().catch(() => {});
      throw new Error('تعذر تهيئة طبقة بث الشاشة المحلية.');
    }

    // Paint initial dark backdrop so WebRTC video encoder starts immediately
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, width, height);

    const stream = canvas.captureStream(15);
    let stopped = false;
    let painting = false;

    const frameHandle = remotePlugin.addListener
      ? await Promise.resolve(
          remotePlugin.addListener('screenFrame', (evt) => {
            if (stopped || painting || !evt?.dataUrl) return;
            if (!evt.dataUrl.startsWith('data:image/jpeg;base64,')) return;
            painting = true;
            const img = new Image();
            img.onload = () => {
              if (!stopped) {
                if (evt.width && evt.height && (canvas.width !== evt.width || canvas.height !== evt.height)) {
                  canvas.width = evt.width;
                  canvas.height = evt.height;
                }
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              }
              painting = false;
            };
            img.onerror = () => {
              painting = false;
            };
            img.src = evt.dataUrl;
          }),
        )
      : null;

    const cleanupNativeCapture = () => {
      if (stopped) return;
      stopped = true;
      void frameHandle?.remove?.();
      void stoppedHandle?.remove?.();
      void remotePlugin.stopScreenCapture?.().catch(() => {});
    };

    const stoppedHandle = remotePlugin.addListener
      ? await Promise.resolve(
          remotePlugin.addListener('screenCaptureStopped', () => {
            cleanupNativeCapture();
            stream.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch {
                // ignore
              }
            });
          }),
        )
      : null;

    // Hook track.stop() so stopping a WebRTC session always stops MediaProjection cleanly
    stream.getTracks().forEach((track) => {
      const origStop = track.stop.bind(track);
      track.stop = () => {
        cleanupNativeCapture();
        origStop();
      };
      track.addEventListener('ended', cleanupNativeCapture);
    });

    return stream;
  }

  // 3. Standard WebRTC Screen Capture API (Chrome Desktop, Edge)
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    throw new Error(
      'مشاركة الشاشة تتطلب متصفح Chrome/Edge حديث على الكمبيوتر، أو أحدث نسخة من تطبيق GlassDesk APK على أندرويد.',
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

export async function getSystemControlStatus(): Promise<SystemControlStatus> {
  if (typeof window !== 'undefined') {
    if (window.glassDeskElectron?.getControlStatus) {
      try {
        const res = await window.glassDeskElectron.getControlStatus();
        return {
          systemWide: Boolean(res?.systemWide),
          platform: 'windows',
          needsAccessibility: false,
        };
      } catch {
        return { systemWide: false, platform: 'windows', needsAccessibility: false };
      }
    }
    if (window.Capacitor?.Plugins?.GlassDeskRemote?.getControlStatus) {
      try {
        const res = await window.Capacitor.Plugins.GlassDeskRemote.getControlStatus();
        const enabled = Boolean(res?.systemWide ?? res?.accessibilityEnabled);
        return {
          systemWide: enabled,
          platform: 'android',
          needsAccessibility: !enabled,
        };
      } catch {
        return { systemWide: false, platform: 'android', needsAccessibility: true };
      }
    }
  }
  return {
    systemWide: false,
    platform: detectPlatform(),
    needsAccessibility: false,
  };
}

export async function requestAndroidAccessibility(): Promise<boolean> {
  const plugin = window.Capacitor?.Plugins?.GlassDeskRemote;
  if (!plugin?.requestAccessibilityPermission) return false;
  try {
    const res = await plugin.requestAccessibilityPermission();
    return Boolean(res?.enabled);
  } catch {
    return false;
  }
}

/**
 * Dispatches incoming remote control input events to native Electron/Capacitor hooks when available.
 */
export async function dispatchNativeControlEvent(event: RemoteControlEvent): Promise<boolean> {
  if (event.type === 'controllers_sync') return false;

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
