import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  BLUEPRINT_LIMITS,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  sanitizeId,
  sanitizeString,
} from '../lib/firebase';
import {
  detectDefaultDeviceName,
  detectPlatform,
  detectRuntime,
  getOrCreateLocalDeviceIdentity,
  getScreenResolutionLabel,
} from '../lib/nativeBridge';
import { idempotencyGuard, rateLimiter } from '../lib/rateLimiter';
import { recordObservabilityEvent, type ObservabilityEvent } from '../lib/observability';
import {
  buildApkAuthBridgeUrl,
  createApkAuthState,
  decodeManualAuthCode,
  isCapacitorNativeApp,
  parseApkDeepLink,
  verifyAndConsumeApkAuthState,
} from '../lib/apkAuthBridge';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  DeviceRecord,
  FileTransferRecord,
  PlatformType,
  RemoteSessionRecord,
} from '../types/remote';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  authLoading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInWithGoogleCredentials: (idToken: string, accessToken?: string) => Promise<void>;
  completeManualApkAuthCode: (code: string) => Promise<void>;
  signOutUser: () => Promise<void>;
  localDevice: {
    deviceId: string;
    pairingCode: string;
    name: string;
    platform: PlatformType;
    runtime: 'capacitor-android' | 'electron-windows' | 'web';
    screenResolution: string;
  };
  devices: DeviceRecord[];
  devicesLoading: boolean;
  activeSessions: RemoteSessionRecord[];
  transfers: FileTransferRecord[];
  transfersLoading: boolean;
  errorLogs: ObservabilityEvent[];
  renameDevice: (deviceId: string, newName: string) => Promise<void>;
  removeDevice: (deviceId: string) => Promise<void>;
  setLocalDeviceStatus: (status: 'online' | 'busy' | 'offline') => Promise<void>;
  ensureLocalDeviceRegistered: () => Promise<void>;
  logCompletedTransfer: (entry: {
    sessionId: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    direction: 'sent' | 'received';
    peerDeviceName: string;
  }) => Promise<void>;
  deleteTransferLog: (transferId: string) => Promise<void>;
  deleteErrorLog: (logId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [activeSessions, setActiveSessions] = useState<RemoteSessionRecord[]>([]);
  const [transfers, setTransfers] = useState<FileTransferRecord[]>([]);
  const [transfersLoading, setTransfersLoading] = useState(true);
  const [errorLogs, setErrorLogs] = useState<ObservabilityEvent[]>([]);

  const localIdentity = useMemo(() => getOrCreateLocalDeviceIdentity(user?.uid), [user?.uid]);
  const platform = useMemo(() => detectPlatform(), []);
  const runtime = useMemo(() => detectRuntime(), []);
  const [localDeviceName, setLocalDeviceName] = useState<string>(() => {
    const saved = localStorage.getItem('glassdesk_device_name_v1');
    return saved && saved.trim() ? saved.trim() : detectDefaultDeviceName();
  });
  const screenResolution = useMemo(() => getScreenResolutionLabel(), []);

  useEffect(() => {
    void getRedirectResult(auth).catch(() => {
      // Ignore empty/partitioned redirect state
    });
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Sync UserProfile & register local device in Firestore once signed in
  useEffect(() => {
    if (!authReady || !user) {
      setDevices([]);
      setActiveSessions([]);
      setTransfers([]);
      setErrorLogs([]);
      setDevicesLoading(false);
      setTransfersLoading(false);
      return;
    }

    const uid = user.uid;

    // Sync Firebase refreshToken to Android 24/7 Foreground Notification Service so normal messages
    // arrive even when GlassDesk is completely closed.
    const updater = window.Capacitor?.Plugins?.GlassDeskUpdater;
    if (updater?.saveAuthSession && user.refreshToken) {
      void updater.saveAuthSession({ refreshToken: user.refreshToken }).catch(() => {});
    }

    const bootstrapUserAndDevice = async () => {
      // 1. Sync /users/{uid}
      const userRef = doc(db, 'users', uid);
      try {
        const existingUser = await getDoc(userRef);
        const safeDisplayName = sanitizeString(
          user.displayName || 'مستخدم GlassDesk',
          BLUEPRINT_LIMITS.DISPLAY_NAME_MAX,
        );
        const safeEmail = sanitizeString(user.email || '', BLUEPRINT_LIMITS.EMAIL_MAX);
        const safePhoto = sanitizeString(user.photoURL || '', BLUEPRINT_LIMITS.PHOTO_URL_MAX);

        if (!existingUser.exists()) {
          await setDoc(userRef, {
            uid,
            displayName: safeDisplayName,
            email: safeEmail,
            photoURL: safePhoto,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(userRef, {
            displayName: safeDisplayName,
            email: safeEmail,
            photoURL: safePhoto,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        recordObservabilityEvent({
          source: 'firestore',
          severity: 'warn',
          error: err,
          context: `bootstrapUser:${uid}`,
        });
      }

      // 2. Register or update local /devices/{deviceId}
      const devId = sanitizeId(localIdentity.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
      const devRef = doc(db, 'devices', devId);
      try {
        const existingDev = await getDoc(devRef);
        if (!existingDev.exists()) {
          const safeDevName =
            sanitizeString(localDeviceName || 'جهاز GlassDesk', BLUEPRINT_LIMITS.DEVICE_NAME_MAX) ||
            'جهاز GlassDesk';
          await setDoc(devRef, {
            deviceId: devId,
            ownerUid: uid,
            name: safeDevName,
            platform,
            pairingCode: localIdentity.pairingCode,
            status: 'online',
            screenResolution: sanitizeString(screenResolution, BLUEPRINT_LIMITS.SCREEN_RES_MAX),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const data = existingDev.data() as DeviceRecord;
          if (data.name) {
            setLocalDeviceName(data.name);
            localStorage.setItem('glassdesk_device_name_v1', data.name);
          }
          await updateDoc(devRef, {
            status: 'online',
            screenResolution: sanitizeString(screenResolution, BLUEPRINT_LIMITS.SCREEN_RES_MAX),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        recordObservabilityEvent({
          source: 'firestore',
          severity: 'warn',
          error: err,
          context: `bootstrapDevice:${devId}`,
        });
      }
    };

    void bootstrapUserAndDevice().catch((err) => {
      recordObservabilityEvent({
        source: 'firestore',
        severity: 'warn',
        error: err,
        context: 'bootstrapUserAndDevice',
      });
    });

    // Mark offline best-effort on unload
    const handleBeforeUnload = () => {
      if (!auth.currentUser) return;
      const devId = sanitizeId(localIdentity.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
      void updateDoc(doc(db, 'devices', devId), {
        status: 'offline',
        screenResolution: sanitizeString(screenResolution, BLUEPRINT_LIMITS.SCREEN_RES_MAX),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    // 3. Subscribe to user's devices
    setDevicesLoading(true);
    const devicesQuery = query(
      collection(db, 'devices'),
      where('ownerUid', '==', uid),
      limit(25),
    );
    const unsubDevices = onSnapshot(
      devicesQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as DeviceRecord);
        list.sort((a, b) => {
          if (a.deviceId === localIdentity.deviceId) return -1;
          if (b.deviceId === localIdentity.deviceId) return 1;
          const tA = a.updatedAt?.toMillis?.() ?? 0;
          const tB = b.updatedAt?.toMillis?.() ?? 0;
          return tB - tA;
        });
        setDevices(list);
        setDevicesLoading(false);
      },
      (err) => {
        setDevicesLoading(false);
        if (!auth.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'devices');
      },
    );

    // 4. Subscribe to user's active waiting/connecting sessions (for 1-tap connect across own Android & Windows devices)
    const sessionsQuery = query(
      collection(db, 'sessions'),
      where('hostUid', '==', uid),
      limit(20),
    );
    const unsubSessions = onSnapshot(
      sessionsQuery,
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as RemoteSessionRecord)
          .filter((s) => s.status === 'waiting' || s.status === 'connecting' || s.status === 'connected');
        list.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
        setActiveSessions(list);
      },
      (err) => {
        if (!auth.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'sessions');
      },
    );

    // 5. Subscribe to user's file transfer history
    setTransfersLoading(true);
    const transfersQuery = query(
      collection(db, 'transfers'),
      where('ownerUid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(40),
    );
    const unsubTransfers = onSnapshot(
      transfersQuery,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<FileTransferRecord, 'id'>),
        }));
        setTransfers(list);
        setTransfersLoading(false);
      },
      (err) => {
        // Fallback without composite index if index is still warming up
        if (err.message?.includes('index')) {
          const fallbackQuery = query(
            collection(db, 'transfers'),
            where('ownerUid', '==', uid),
            limit(40),
          );
          onSnapshot(
            fallbackQuery,
            (fbSnap) => {
              const list = fbSnap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<FileTransferRecord, 'id'>),
              }));
              list.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
              setTransfers(list);
              setTransfersLoading(false);
            },
            (fbErr) => {
              setTransfersLoading(false);
              if (!auth.currentUser) return;
              handleFirestoreError(fbErr, OperationType.LIST, 'transfers');
            },
          );
        } else {
          setTransfersLoading(false);
          if (!auth.currentUser) return;
          handleFirestoreError(err, OperationType.LIST, 'transfers');
        }
      },
    );

    // 6. Subscribe to user's sanitized Observability /errorLogs
    const errorLogsQuery = query(
      collection(db, 'errorLogs'),
      where('ownerUid', '==', uid),
      limit(30),
    );
    const unsubErrorLogs = onSnapshot(
      errorLogsQuery,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data();
          const createdMillis = data.createdAt?.toMillis?.();
          return {
            logId: data.logId || d.id,
            refCode: data.refCode || 'ERR-000000',
            severity: data.severity || 'error',
            source: data.source || 'runtime',
            message: data.message || '',
            platform: data.platform || 'web',
            appVersion: data.appVersion || '1.0.0',
            timestampIso: createdMillis
              ? new Date(createdMillis).toISOString()
              : new Date().toISOString(),
          } as ObservabilityEvent;
        });
        list.sort((a, b) => b.timestampIso.localeCompare(a.timestampIso));
        setErrorLogs(list);
      },
      (err) => {
        if (!auth.currentUser) return;
        handleFirestoreError(err, OperationType.LIST, 'errorLogs');
      },
    );

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unsubDevices();
      unsubSessions();
      unsubTransfers();
      unsubErrorLogs();
    };
  }, [authReady, user, localIdentity.deviceId, localIdentity.pairingCode, platform, screenResolution]);

  const signInWithGoogleCredentials = useCallback(async (idToken: string, accessToken = '') => {
    const limitCheck = rateLimiter.check('google_signin');
    if (!limitCheck.allowed) {
      setAuthError(
        `محاولات تسجيل دخول كثيرة. انتظر ${limitCheck.retryAfterSec} ثانية ثم أعد المحاولة.`,
      );
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    try {
      await idempotencyGuard.run(
        'google_signin_credential',
        async () => {
          const credential = GoogleAuthProvider.credential(
            idToken || null,
            accessToken || null,
          );
          await signInWithCredential(auth, credential);
        },
        1500,
      );
    } catch (err: unknown) {
      const sanitized = recordObservabilityEvent({
        source: 'auth',
        severity: 'warn',
        error: err,
        context: 'signInWithGoogleCredentials',
      });
      setAuthError(`${sanitized.userMessage} (${sanitized.refCode})`);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  // Listen for Capacitor Android native Google Auth return via BOTH:
  // 1) Localhost loopback POST (`GlassDeskUpdater.googleAuthCallback`)
  // 2) Custom URL scheme deep link (`glassdesk://auth#id_token=...`)
  useEffect(() => {
    if (!isCapacitorNativeApp()) return;
    const appPlugin = window.Capacitor?.Plugins?.App;
    const updaterPlugin = window.Capacitor?.Plugins?.GlassDeskUpdater;
    if (!appPlugin && !updaterPlugin?.addListener) return;

    let active = true;
    const handledStates = new Set<string>();

    const handleTokenPayload = async (
      idToken?: string,
      accessToken?: string,
      state?: string,
    ) => {
      if (!active) return;
      const cleanId = (idToken || '').trim();
      const cleanAccess = (accessToken || '').trim();
      const cleanState = (state || '').trim();
      if (!cleanId && !cleanAccess) return;

      // Ignore duplicate arrival when both Channel 1 (loopback) and Channel 2 (deep link) fire
      if (auth.currentUser || (cleanState && handledStates.has(cleanState))) {
        return;
      }

      if (!verifyAndConsumeApkAuthState(cleanState)) {
        if (!auth.currentUser) {
          setAuthError(
            'انتهت صلاحية جلسة الربط الأمنية. اضغط على تسجيل الدخول بحساب Google مرة أخرى.',
          );
        }
        return;
      }

      if (cleanState) {
        handledStates.add(cleanState);
      }

      try {
        await window.Capacitor?.Plugins?.Browser?.close?.();
      } catch {
        // Ignore if browser tab already closed
      }
      await signInWithGoogleCredentials(cleanId, cleanAccess);
    };

    const handleIncomingUrl = async (rawUrl?: string) => {
      if (!active || !rawUrl) return;
      const parsed = parseApkDeepLink(rawUrl);
      if (!parsed) return;
      await handleTokenPayload(parsed.idToken, parsed.accessToken, parsed.state);
    };

    // Channel 1: Instant in-memory loopback delivery from LocalAuthBridgeServer
    const updaterHandlePromise = updaterPlugin?.addListener
      ? Promise.resolve(
          updaterPlugin.addListener('googleAuthCallback', (event) => {
            void handleTokenPayload(event.idToken, event.accessToken, event.state);
          }),
        )
      : null;

    // Channel 2: Deep link cold-start & warm-start (`glassdesk://auth#...`)
    if (appPlugin?.getLaunchUrl) {
      void appPlugin.getLaunchUrl().then((launch) => {
        if (launch?.url) void handleIncomingUrl(launch.url);
      });
    }

    const appHandlePromise = appPlugin?.addListener
      ? Promise.resolve(
          appPlugin.addListener('appUrlOpen', (event) => {
            void handleIncomingUrl(event.url);
          }),
        )
      : null;

    return () => {
      active = false;
      void updaterHandlePromise?.then((h) => h?.remove?.());
      void appHandlePromise?.then((h) => h?.remove?.());
    };
  }, [signInWithGoogleCredentials]);

  const completeManualApkAuthCode = useCallback(
    async (code: string) => {
      const parsed = decodeManualAuthCode(code);
      if (!parsed) {
        setAuthError('رمز الربط غير صحيح. تأكد من نسخه بالكامل من صفحة المتصفح ثم أعد المحاولة.');
        return;
      }
      await signInWithGoogleCredentials(parsed.idToken, parsed.accessToken);
    },
    [signInWithGoogleCredentials],
  );

  const signInWithGoogle = useCallback(async () => {
    const limitCheck = rateLimiter.check('google_signin');
    if (!limitCheck.allowed) {
      setAuthError(
        `محاولات تسجيل دخول كثيرة. انتظر ${limitCheck.retryAfterSec} ثانية ثم أعد المحاولة.`,
      );
      return;
    }

    setAuthError(null);

    // Inside Capacitor Android APK:
    // 1) PRIMARY: Native in-app Android Google Account Picker Sheet (zero external browser!)
    // 2) FALLBACK: Built-in localhost loopback bridge ONLY if SHA-1 is not yet added in Firebase Console
    if (isCapacitorNativeApp()) {
      setAuthLoading(true);
      try {
        const updater = window.Capacitor?.Plugins?.GlassDeskUpdater;
        if (updater?.signInWithGoogleNative) {
          const nativeRes = await updater.signInWithGoogleNative({
            webClientId: firebaseConfig.oAuthClientId || '',
          });
          if (nativeRes?.ok && nativeRes.idToken) {
            await signInWithGoogleCredentials(nativeRes.idToken);
            return;
          }
          if (nativeRes?.cancelled) {
            return;
          }
          // If SHA-1 is not registered yet in Firebase Console (status code 10), seamlessly fall back
        }

        const state = createApkAuthState();
        if (updater?.startLocalGoogleAuth) {
          await updater.startLocalGoogleAuth({ state });
        } else {
          const bridgeUrl = buildApkAuthBridgeUrl(state);
          if (window.Capacitor?.Plugins?.Browser?.open) {
            await window.Capacitor.Plugins.Browser.open({ url: bridgeUrl });
          } else {
            window.open(bridgeUrl, '_system');
          }
        }
      } catch (err: unknown) {
        const sanitized = recordObservabilityEvent({
          source: 'auth',
          severity: 'warn',
          error: err,
          context: 'capacitorNativeGoogleAuth',
        });
        setAuthError(`${sanitized.userMessage} (${sanitized.refCode})`);
      } finally {
        setAuthLoading(false);
      }
      return;
    }

    setAuthLoading(true);
    try {
      // On Web & Electron: call signInWithPopup synchronously inside click gesture
      await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        try {
          await signInWithRedirect(auth, googleProvider, browserPopupRedirectResolver);
          return;
        } catch (redirErr) {
          const sanitized = recordObservabilityEvent({
            source: 'auth',
            severity: 'warn',
            error: redirErr,
            context: 'signInWithGoogleRedirectFallback',
          });
          setAuthError(`${sanitized.userMessage} (${sanitized.refCode})`);
          return;
        }
      }

      if (code === 'auth/unauthorized-domain' && typeof window !== 'undefined') {
        const host = window.location.hostname;
        setAuthError(
          `النطاق (${host}) غير مُضاف بعد في قائمة النطاقات المصرّح بها داخل Firebase: افتح Firebase Console ← Authentication ← Settings ← Authorized domains وأضف ${host}`,
        );
        return;
      }

      const sanitized = recordObservabilityEvent({
        source: 'auth',
        severity: 'warn',
        error: err,
        context: 'signInWithGoogle',
      });
      setAuthError(`${sanitized.userMessage} (${sanitized.refCode})`);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    if (auth.currentUser && user) {
      const devId = sanitizeId(localIdentity.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
      await updateDoc(doc(db, 'devices', devId), {
        status: 'offline',
        screenResolution: sanitizeString(screenResolution, BLUEPRINT_LIMITS.SCREEN_RES_MAX),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    void window.Capacitor?.Plugins?.GlassDeskUpdater?.clearAuthSession?.().catch(() => {});
    await signOut(auth);
  }, [user, localIdentity.deviceId, screenResolution]);

  const renameDevice = useCallback(
    async (deviceId: string, newName: string) => {
      if (!auth.currentUser) return;
      const cleanName = sanitizeString(newName, BLUEPRINT_LIMITS.DEVICE_NAME_MAX);
      if (!cleanName) return;
      const limitCheck = rateLimiter.check('device_rename');
      if (!limitCheck.allowed) return;
      const safeId = sanitizeId(deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
      try {
        await updateDoc(doc(db, 'devices', safeId), {
          name: cleanName,
          updatedAt: serverTimestamp(),
        });
        if (safeId === localIdentity.deviceId) {
          setLocalDeviceName(cleanName);
          localStorage.setItem('glassdesk_device_name_v1', cleanName);
        }
      } catch (err) {
        if (!auth.currentUser) return;
        handleFirestoreError(err, OperationType.UPDATE, `devices/${safeId}`);
      }
    },
    [localIdentity.deviceId],
  );

  const removeDevice = useCallback(async (deviceId: string) => {
    if (!auth.currentUser) return;
    const safeId = sanitizeId(deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
    try {
      await deleteDoc(doc(db, 'devices', safeId));
    } catch (err) {
      if (!auth.currentUser) return;
      handleFirestoreError(err, OperationType.DELETE, `devices/${safeId}`);
    }
  }, []);

  const ensureLocalDeviceRegistered = useCallback(async () => {
    const liveUser = auth.currentUser;
    if (!liveUser || !user || liveUser.uid !== user.uid) {
      throw new Error('انتهت جلسة تسجيل الدخول. أعد تسجيل الدخول بحساب Google ثم حاول مجدداً.');
    }
    const devId = sanitizeId(localIdentity.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
    const devRef = doc(db, 'devices', devId);
    try {
      const existingDev = await getDoc(devRef);
      if (!existingDev.exists()) {
        const safeDevName =
          sanitizeString(localDeviceName || 'جهاز GlassDesk', BLUEPRINT_LIMITS.DEVICE_NAME_MAX) ||
          'جهاز GlassDesk';
        await setDoc(devRef, {
          deviceId: devId,
          ownerUid: liveUser.uid,
          name: safeDevName,
          platform,
          pairingCode: localIdentity.pairingCode,
          status: 'online',
          screenResolution: sanitizeString(screenResolution, BLUEPRINT_LIMITS.SCREEN_RES_MAX),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `devices/${devId}`);
    }
  }, [user, localIdentity.deviceId, localIdentity.pairingCode, localDeviceName, platform, screenResolution]);

  const setLocalDeviceStatus = useCallback(
    async (status: 'online' | 'busy' | 'offline') => {
      const liveUser = auth.currentUser;
      if (!liveUser || !user || liveUser.uid !== user.uid) return;
      const safeId = sanitizeId(localIdentity.deviceId, BLUEPRINT_LIMITS.DEVICE_ID_MAX);
      try {
        await updateDoc(doc(db, 'devices', safeId), {
          status,
          screenResolution: sanitizeString(screenResolution, BLUEPRINT_LIMITS.SCREEN_RES_MAX),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        // Presence update is best-effort; never throw unhandled rejections on sign-out or transient races
        if (!auth.currentUser) return;
        recordObservabilityEvent({
          source: 'firestore',
          severity: 'warn',
          error: err,
          context: `setLocalDeviceStatus:${safeId}`,
        });
      }
    },
    [user, localIdentity.deviceId, screenResolution],
  );

  const logCompletedTransfer = useCallback(
    async (entry: {
      sessionId: string;
      fileName: string;
      fileSize: number;
      mimeType: string;
      direction: 'sent' | 'received';
      peerDeviceName: string;
    }) => {
      if (!user) return;
      const transferId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const safeId = sanitizeId(transferId, 64);
      try {
        await setDoc(doc(db, 'transfers', safeId), {
          ownerUid: user.uid,
          sessionId: sanitizeId(entry.sessionId, BLUEPRINT_LIMITS.SESSION_ID_MAX),
          fileName: sanitizeString(entry.fileName, BLUEPRINT_LIMITS.FILE_NAME_MAX),
          fileSize: Math.max(0, Math.min(entry.fileSize, 10737418240)),
          mimeType: sanitizeString(entry.mimeType || 'application/octet-stream', BLUEPRINT_LIMITS.MIME_TYPE_MAX),
          direction: entry.direction,
          peerDeviceName: sanitizeString(entry.peerDeviceName || 'جهاز بعيد', BLUEPRINT_LIMITS.DEVICE_NAME_MAX),
          status: 'completed',
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `transfers/${safeId}`);
      }
    },
    [user],
  );

  const deleteTransferLog = useCallback(async (transferId: string) => {
    const safeId = sanitizeId(transferId, 64);
    try {
      await deleteDoc(doc(db, 'transfers', safeId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `transfers/${safeId}`);
    }
  }, []);

  const deleteErrorLog = useCallback(async (logId: string) => {
    const safeId = sanitizeId(logId, 64);
    try {
      await deleteDoc(doc(db, 'errorLogs', safeId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `errorLogs/${safeId}`);
    }
  }, []);

  const value: AuthContextValue = {
    user,
    authReady,
    authLoading,
    authError,
    signInWithGoogle,
    signInWithGoogleCredentials,
    completeManualApkAuthCode,
    signOutUser,
    localDevice: {
      deviceId: localIdentity.deviceId,
      pairingCode: localIdentity.pairingCode,
      name: localDeviceName,
      platform,
      runtime,
      screenResolution,
    },
    devices,
    devicesLoading,
    activeSessions,
    transfers,
    transfersLoading,
    errorLogs,
    renameDevice,
    removeDevice,
    setLocalDeviceStatus,
    ensureLocalDeviceRegistered,
    logCompletedTransfer,
    deleteTransferLog,
    deleteErrorLog,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
