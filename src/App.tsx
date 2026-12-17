import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderSync,
  LayoutDashboard,
  LogOut,
  MonitorPlay,
  Package,
  ShieldCheck,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { LoginScreen } from './components/LoginScreen';
import { DashboardView } from './components/DashboardView';
import { RemoteSessionView } from './components/RemoteSessionView';
import { FileTransferView } from './components/FileTransferView';
import { BuildExportView } from './components/BuildExportView';
import { LaunchReadinessView } from './components/LaunchReadinessView';
import { UpdateBanner } from './components/UpdateBanner';
import { PWAInstallButton } from './components/PWAInstallButton';
import { WindowsInstallBanner } from './components/WindowsInstallBanner';
import { ApkAuthBridgeScreen } from './components/ApkAuthBridgeScreen';
import {
  ANDROID_PERMISSIONS_ONBOARDING_KEY,
  AndroidPermissionsModal,
} from './components/AndroidPermissionsModal';
import { isApkAuthBridgePage } from './lib/apkAuthBridge';
import { APP_VERSION_CODE, APP_VERSION_NAME, isNewerRelease } from './lib/appVersion';
import {
  checkGithubLatestRelease,
  getSavedGithubRepo,
  notifyUserOfBroadcast,
  notifyUserOfUpdate,
  subscribeToBroadcastNotifications,
  subscribeToFirestoreRelease,
  type AppReleaseInfo,
  type BroadcastNotification,
} from './lib/updateManager';
import {
  captureLocalScreen,
  getSystemControlStatus,
  requestAndroidAccessibility,
} from './lib/nativeBridge';
import { GlassDeskSessionEngine } from './lib/webrtcSession';
import { installGlobalObservability, recordObservabilityEvent } from './lib/observability';
import { idempotencyGuard, rateLimiter } from './lib/rateLimiter';
import type {
  ActiveFileTransfer,
  ConnectedControllerInfo,
  PlatformType,
  RemoteControlEvent,
  RemotePointerVisual,
  SharedFileItem,
  SystemControlStatus,
} from './types/remote';

type AppTab = 'dashboard' | 'session' | 'files' | 'build' | 'readiness';

const GlassDeskShell: React.FC = () => {
  const {
    user,
    authReady,
    signOutUser,
    localDevice,
    setLocalDeviceStatus,
    ensureLocalDeviceRegistered,
    logCompletedTransfer,
  } = useAuth();

  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [sessionStatus, setSessionStatus] = useState<
    'idle' | 'waiting' | 'connecting' | 'connected' | 'ended'
  >('idle');
  const [sessionRole, setSessionRole] = useState<'host' | 'viewer' | null>(null);
  const [activeSessionCode, setActiveSessionCode] = useState<string | null>(null);
  const [peerDeviceName, setPeerDeviceName] = useState<string>('جهاز بعيد');
  const [peerPlatform, setPeerPlatform] = useState<PlatformType | undefined>(undefined);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [remotePointers, setRemotePointers] = useState<RemotePointerVisual[]>([]);
  const [connectedControllers, setConnectedControllers] = useState<ConnectedControllerInfo[]>([]);
  const [viewerPermissions, setViewerPermissions] = useState<{
    allowMouse: boolean;
    allowKeyboard: boolean;
    allowFiles: boolean;
  }>({ allowMouse: true, allowKeyboard: true, allowFiles: true });
  const [systemControlStatus, setSystemControlStatus] = useState<SystemControlStatus | undefined>(
    undefined,
  );
  const [allowControl, setAllowControl] = useState(true);
  const [allowFiles, setAllowFiles] = useState(true);
  const [localSharedFiles, setLocalSharedFiles] = useState<SharedFileItem[]>([]);
  const [remoteSharedFiles, setRemoteSharedFiles] = useState<SharedFileItem[]>([]);
  const [activeTransfers, setActiveTransfers] = useState<ActiveFileTransfer[]>([]);
  const [busyAction, setBusyAction] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [bgLoaded, setBgLoaded] = useState(true);
  const [firestoreRelease, setFirestoreRelease] = useState<AppReleaseInfo | null>(null);
  const [githubRelease, setGithubRelease] = useState<AppReleaseInfo | null>(null);
  const [dismissedUpdateCode, setDismissedUpdateCode] = useState<number | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [showAndroidPermsModal, setShowAndroidPermsModal] = useState(false);
  const [broadcasts, setBroadcasts] = useState<BroadcastNotification[]>([]);
  const initialBroadcastLoadedRef = useRef(false);

  const engineRef = useRef<GlassDeskSessionEngine | null>(null);

  useEffect(() => {
    installGlobalObservability();

    const refreshControlStatus = () => {
      void getSystemControlStatus().then((st) => setSystemControlStatus(st));
    };
    refreshControlStatus();
    const onFocus = () => refreshControlStatus();
    window.addEventListener('focus', onFocus);

    // Inside Android APK: sync configured GitHub repo to native WorkManager and prompt permissions on first launch
    const updater = window.Capacitor?.Plugins?.GlassDeskUpdater;
    if (updater) {
      void updater.setGithubRepo({ repo: getSavedGithubRepo() }).catch(() => {});
      void updater.startRealtimeNotifications?.().catch(() => {});
      const alreadyOnboarded =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(ANDROID_PERMISSIONS_ONBOARDING_KEY) === '1';
      if (!alreadyOnboarded) {
        void updater
          .getPermissionsStatus()
          .then((st) => {
            if (!st.notificationsGranted || !st.installPackagesGranted) {
              setShowAndroidPermsModal(true);
            }
          })
          .catch(() => {});
      }
    }

    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const latestRelease: AppReleaseInfo | null = (() => {
    if (firestoreRelease && githubRelease) {
      return isNewerRelease(
        githubRelease.versionCode,
        githubRelease.versionName,
        firestoreRelease.versionCode,
        firestoreRelease.versionName,
      )
        ? githubRelease
        : firestoreRelease;
    }
    return firestoreRelease || githubRelease;
  })();

  const availableUpdate: AppReleaseInfo | null =
    latestRelease &&
    isNewerRelease(
      latestRelease.versionCode,
      latestRelease.versionName,
      APP_VERSION_CODE,
      APP_VERSION_NAME,
    )
      ? latestRelease
      : null;

  useEffect(() => {
    if (!authReady || !user) {
      setBroadcasts([]);
      initialBroadcastLoadedRef.current = false;
      return;
    }
    const unsubscribeRelease = subscribeToFirestoreRelease((rel) => {
      setFirestoreRelease(rel);
    });
    const unsubscribeBroadcasts = subscribeToBroadcastNotifications((items) => {
      setBroadcasts(items);
      const newest = items[0];
      if (!newest) return;
      if (!initialBroadcastLoadedRef.current) {
        initialBroadcastLoadedRef.current = true;
        // On first load, notify only if the newest message was posted within the last 10 minutes
        const ageMs = Date.now() - new Date(newest.createdAtIso).getTime();
        if (ageMs < 10 * 60 * 1000) {
          void notifyUserOfBroadcast(newest);
        }
      } else {
        void notifyUserOfBroadcast(newest);
      }
    });
    void checkGithubLatestRelease().then((rel) => {
      if (rel) setGithubRelease(rel);
    });
    return () => {
      unsubscribeRelease();
      unsubscribeBroadcasts();
    };
  }, [authReady, user]);

  useEffect(() => {
    if (!availableUpdate) return;
    void notifyUserOfUpdate(availableUpdate);
  }, [availableUpdate]);

  const handleManualCheckUpdates = useCallback(async (repoOverride?: string) => {
    setCheckingUpdates(true);
    try {
      const gh = await checkGithubLatestRelease(repoOverride);
      if (gh) {
        setGithubRelease(gh);
        if (isNewerRelease(gh.versionCode, gh.versionName, APP_VERSION_CODE, APP_VERSION_NAME)) {
          setDismissedUpdateCode(null);
          await notifyUserOfUpdate(gh, true);
        }
      }
      return gh;
    } finally {
      setCheckingUpdates(false);
    }
  }, []);

  const setLocalDeviceStatusRef = useRef(setLocalDeviceStatus);
  const logCompletedTransferRef = useRef(logCompletedTransfer);
  useEffect(() => {
    setLocalDeviceStatusRef.current = setLocalDeviceStatus;
    logCompletedTransferRef.current = logCompletedTransfer;
  }, [setLocalDeviceStatus, logCompletedTransfer]);

  useEffect(() => {
    let mounted = true;
    const engine = new GlassDeskSessionEngine({
      onStatusChange: (nextStatus) => {
        if (!mounted) return;
        setSessionStatus(nextStatus);
        if (nextStatus === 'connected') {
          setErrorBanner(null);
          void setLocalDeviceStatusRef.current('busy');
        } else if (nextStatus === 'idle' || nextStatus === 'ended') {
          setSessionRole(null);
          setActiveSessionCode(null);
          setLocalStream(null);
          setRemoteStream(null);
          setRemotePointers([]);
          setConnectedControllers([]);
          void setLocalDeviceStatusRef.current('online');
        }
      },
      onRemoteStream: (stream) => {
        setRemoteStream(stream);
      },
      onPointersChange: (pointers) => {
        setRemotePointers(pointers);
      },
      onControllersChange: (controllers) => {
        setConnectedControllers(controllers);
      },
      onViewerPermissionsChange: (perms) => {
        setViewerPermissions(perms);
      },
      onRemoteSharedFiles: (files) => {
        setRemoteSharedFiles(files);
      },
      onTransferUpdate: (tx) => {
        setActiveTransfers((prev) => {
          const idx = prev.findIndex((item) => item.transferId === tx.transferId);
          if (idx === -1) return [tx, ...prev].slice(0, 10);
          const copy = [...prev];
          copy[idx] = tx;
          return copy;
        });
      },
      onTransferCompleted: (meta) => {
        void logCompletedTransferRef.current(meta).catch(() => {});
      },
      onPeerInfoChange: (name, platform) => {
        setPeerDeviceName(name);
        if (platform) setPeerPlatform(platform);
      },
      onError: (msg) => {
        const sanitized = recordObservabilityEvent({
          source: 'webrtc',
          severity: 'error',
          error: msg,
          context: 'SessionEngine',
        });
        setErrorBanner(`${sanitized.userMessage} (${sanitized.refCode})`);
      },
    });

    engineRef.current = engine;
    return () => {
      mounted = false;
      void engine.stopSession(false);
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setPermissions(allowControl, allowFiles);
  }, [allowControl, allowFiles]);

  useEffect(() => {
    if (!user) {
      void engineRef.current?.stopSession(false);
    }
  }, [user]);

  const handleStartHosting = useCallback(async () => {
    if (!user || !engineRef.current) return;
    const rl = rateLimiter.check('session_host');
    if (!rl.allowed) {
      setErrorBanner(`محاولات كثيرة لبدء البث. انتظر ${rl.retryAfterSec} ثانية ثم أعد المحاولة.`);
      return;
    }

    setErrorBanner(null);
    setBusyAction(true);
    try {
      await idempotencyGuard.run(
        'host_session_start',
        async () => {
          // Capture screen directly inside user gesture first so browser getDisplayMedia activation is preserved
          const stream = await captureLocalScreen();
          try {
            await ensureLocalDeviceRegistered();
            setLocalStream(stream);
            const code = await engineRef.current!.startHosting({
              uid: user.uid,
              deviceId: localDevice.deviceId,
              deviceName: localDevice.name,
              platform: localDevice.platform,
              stream,
              allowControl,
              allowFiles,
            });
            setSessionRole('host');
            setActiveSessionCode(code);
            setActiveTab('session');
          } catch (innerErr) {
            stream.getTracks().forEach((t) => t.stop());
            setLocalStream(null);
            throw innerErr;
          }
        },
        2000,
      );
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'webrtc',
        severity: 'error',
        error: err,
        context: 'startHosting',
      });
      setErrorBanner(`${sanitized.userMessage} (${sanitized.refCode})`);
    } finally {
      setBusyAction(false);
    }
  }, [user, localDevice, allowControl, allowFiles, ensureLocalDeviceRegistered]);

  const handleJoinSession = useCallback(
    async (sessionCode: string) => {
      if (!user || !engineRef.current) return;
      const rl = rateLimiter.check('session_join');
      if (!rl.allowed) {
        setErrorBanner(
          `محاولات اتصال كثيرة. تم إيقاف المحاولات مؤقتاً لمدة ${rl.retryAfterSec} ثانية حمايةً للحساب.`,
        );
        return;
      }

      setErrorBanner(null);
      setBusyAction(true);
      try {
        const key = `join:${sessionCode.trim().toUpperCase()}`;
        await idempotencyGuard.run(
          key,
          async () => {
            const joined = await engineRef.current!.joinSession({
              sessionId: sessionCode,
              uid: user.uid,
              deviceId: localDevice.deviceId,
              deviceName: localDevice.name,
            });
            setSessionRole('viewer');
            setActiveSessionCode(joined.sessionId);
            setPeerDeviceName(joined.hostDeviceName);
            setPeerPlatform(joined.hostPlatform);
            setActiveTab('session');
          },
          2000,
        );
      } catch (err) {
        const sanitized = recordObservabilityEvent({
          source: 'webrtc',
          severity: 'warn',
          error: err,
          context: 'joinSession',
        });
        setErrorBanner(`${sanitized.userMessage} (${sanitized.refCode})`);
      } finally {
        setBusyAction(false);
      }
    },
    [user, localDevice],
  );

  const handleEndSession = useCallback(async () => {
    await engineRef.current?.stopSession(true);
    setActiveTab('dashboard');
  }, []);

  const handleSendControl = useCallback((event: RemoteControlEvent) => {
    engineRef.current?.sendControlEvent(event);
  }, []);

  const handleSelectLocalSharedFiles = useCallback((files: File[]) => {
    if (!engineRef.current) return;
    const items = engineRef.current.setLocalSharedFiles(files);
    setLocalSharedFiles(items);
  }, []);

  const handlePushFile = useCallback(async (file: File) => {
    if (!engineRef.current) return;
    const rl = rateLimiter.check('file_send');
    if (!rl.allowed) {
      setErrorBanner(`تم تجاوز حد إرسال الملفات مؤقتاً. انتظر ${rl.retryAfterSec} ثانية.`);
      return;
    }

    setErrorBanner(null);
    try {
      await engineRef.current.sendFile(file);
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'webrtc',
        severity: 'error',
        error: err,
        context: 'sendFile',
      });
      setErrorBanner(`${sanitized.userMessage} (${sanitized.refCode})`);
    }
  }, []);

  const handlePullRemoteFile = useCallback((fileId: string) => {
    engineRef.current?.requestPullFile(fileId);
  }, []);

  const handleUpdateControllerPermissions = useCallback(
    async (
      peerId: string,
      perms: { allowMouse?: boolean; allowKeyboard?: boolean; allowFiles?: boolean },
    ) => {
      await engineRef.current?.updateControllerPermissions(peerId, perms);
    },
    [],
  );

  const handleDisconnectController = useCallback(async (peerId: string) => {
    await engineRef.current?.disconnectController(peerId);
  }, []);

  const handleRequestAccessibility = useCallback(async () => {
    await requestAndroidAccessibility();
    const st = await getSystemControlStatus();
    setSystemControlStatus(st);
  }, []);

  const navItems: { id: AppTab; label: string; icon: React.ReactNode }[] = [
    { id: 'dashboard', label: 'الرئيسية', icon: <LayoutDashboard className="w-5 h-5" /> },
    { id: 'session', label: 'الجلسة الحية', icon: <MonitorPlay className="w-5 h-5" /> },
    { id: 'files', label: 'الملفات', icon: <FolderSync className="w-5 h-5" /> },
    { id: 'build', label: 'APK و EXE', icon: <Package className="w-5 h-5" /> },
    { id: 'readiness', label: 'الجاهزية', icon: <ShieldCheck className="w-5 h-5" /> },
  ];

  return (
    <div dir="rtl" className="min-h-screen relative overflow-x-hidden text-slate-100">
      {/* Architectural Frosted Glass Ambient Canvas */}
      <div className="fixed inset-0 -z-10 bg-[#090d16]">
        {bgLoaded && (
          <img
            src={`${import.meta.env.BASE_URL}src/assets/images/ambient_glass_bg_1796771840271.jpg`}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBgLoaded(false)}
            className="w-full h-full object-cover opacity-55 scale-105"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-b from-[#090d16]/75 via-[#0b1220]/70 to-[#070a12]/90"
        />
      </div>

      {isApkAuthBridgePage() ? (
        <ApkAuthBridgeScreen />
      ) : !authReady ? (
        <div className="min-h-screen flex items-center justify-center">
          <div className="glass-panel rounded-3xl px-8 py-6 text-sm text-slate-200">
            جاري التحقق من جلسة Firebase...
          </div>
        </div>
      ) : !user ? (
        <LoginScreen />
      ) : (
        <div className="min-h-screen flex flex-col">
          {/* Desktop & Mobile Top Navigation Bar (Strict 3-Zone Top Bar Contract) */}
          <header className="sticky top-0 z-30 glass-bar border-b pt-safe">
            <div className="max-w-7xl mx-auto px-4 md:px-8 h-14 md:h-16 flex items-center justify-between gap-8">
              {/* Zone 1: Single-line Brand Wordmark */}
              <button
                type="button"
                onClick={() => setActiveTab('dashboard')}
                className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                GlassDesk
              </button>

              {/* Zone 2: 4 Clean Single-Line Nav Links (Desktop) */}
              <nav
                aria-label="التنقل الرئيسي"
                className="hidden md:flex items-center gap-7 text-sm font-medium"
              >
                {navItems.map((item) => {
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                        isActive
                          ? 'text-white border-sky-400'
                          : 'text-slate-300 border-transparent hover:text-white'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </nav>

              {/* Zone 3: Single Primary Account Action (+ compact Desktop Install when installable) */}
              <div className="flex items-center gap-3 shrink-0">
                <PWAInstallButton compact />
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-100 transition-colors whitespace-nowrap shrink-0 min-h-[40px] cursor-pointer"
                  title={user.email || 'تسجيل الخروج'}
                >
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'صورة المستخدم'}
                      referrerPolicy="no-referrer"
                      className="w-5 h-5 rounded-full object-cover shrink-0"
                    />
                  ) : null}
                  <span className="max-w-[110px] truncate hidden sm:inline">
                    {user.displayName || 'الحساب'}
                  </span>
                  <LogOut className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                </button>
              </div>
            </div>
          </header>

          {/* Main Workspace Canvas */}
          <main className="flex-1 max-w-7xl w-full mx-auto px-4 md:px-8 py-6 md:py-8 pb-24 md:pb-12">
            <div className="mb-6 empty:hidden">
              <WindowsInstallBanner />
            </div>

            {availableUpdate && dismissedUpdateCode !== availableUpdate.versionCode && (
              <div className="mb-6">
                <UpdateBanner
                  release={availableUpdate}
                  platform={localDevice.platform}
                  onDismiss={() => setDismissedUpdateCode(availableUpdate.versionCode)}
                />
              </div>
            )}

            {activeTab === 'dashboard' && (
              <DashboardView
                sessionStatus={sessionStatus}
                sessionRole={sessionRole}
                activeSessionCode={activeSessionCode}
                allowControl={allowControl}
                allowFiles={allowFiles}
                onToggleControl={setAllowControl}
                onToggleFiles={setAllowFiles}
                onStartHosting={handleStartHosting}
                onJoinSession={handleJoinSession}
                onOpenActiveSession={() => setActiveTab('session')}
                busyAction={busyAction}
                errorBanner={errorBanner}
                onDismissError={() => setErrorBanner(null)}
              />
            )}

            {activeTab === 'session' && (
              <RemoteSessionView
                status={sessionStatus}
                role={sessionRole}
                sessionCode={activeSessionCode}
                peerDeviceName={peerDeviceName}
                peerPlatform={peerPlatform}
                localStream={localStream}
                remoteStream={remoteStream}
                remotePointers={remotePointers}
                connectedControllers={connectedControllers}
                viewerPermissions={viewerPermissions}
                systemControlStatus={systemControlStatus}
                localSharedFiles={localSharedFiles}
                remoteSharedFiles={remoteSharedFiles}
                activeTransfers={activeTransfers}
                onSendControl={handleSendControl}
                onUpdateControllerPermissions={handleUpdateControllerPermissions}
                onDisconnectController={handleDisconnectController}
                onRequestAccessibility={handleRequestAccessibility}
                onSelectLocalSharedFiles={handleSelectLocalSharedFiles}
                onPushFile={handlePushFile}
                onPullRemoteFile={handlePullRemoteFile}
                onEndSession={handleEndSession}
                onBackToHome={() => setActiveTab('dashboard')}
                errorBanner={errorBanner}
                onDismissError={() => setErrorBanner(null)}
              />
            )}

            {activeTab === 'files' && (
              <FileTransferView
                sessionConnected={sessionStatus === 'connected'}
                peerDeviceName={peerDeviceName}
                localSharedFiles={localSharedFiles}
                remoteSharedFiles={remoteSharedFiles}
                activeTransfers={activeTransfers}
                onSelectLocalSharedFiles={handleSelectLocalSharedFiles}
                onPushFile={handlePushFile}
                onPullRemoteFile={handlePullRemoteFile}
              />
            )}

            {activeTab === 'build' && (
              <BuildExportView
                platform={localDevice.platform}
                latestRelease={latestRelease}
                availableUpdate={availableUpdate}
                checkingUpdates={checkingUpdates}
                onCheckUpdates={handleManualCheckUpdates}
                onOpenAndroidPermissions={() => setShowAndroidPermsModal(true)}
                broadcasts={broadcasts}
              />
            )}

            {activeTab === 'readiness' && <LaunchReadinessView />}
          </main>

          {/* Mobile Thumb-Zone Bottom Navigation Bar (Compact 58px within 15% sticky budget) */}
          <nav
            aria-label="التنقل السفلي"
            className="md:hidden fixed bottom-0 left-0 right-0 z-40 glass-bar border-t pb-safe"
          >
            <div className="grid grid-cols-5 h-[58px]">
              {navItems.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`flex flex-col items-center justify-center gap-1 min-h-[44px] cursor-pointer transition-colors ${
                      isActive ? 'text-sky-300' : 'text-slate-400'
                    }`}
                  >
                    {item.icon}
                    <span className="text-[10px] font-medium whitespace-nowrap">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        </div>
      )}

      <AndroidPermissionsModal
        open={showAndroidPermsModal}
        onClose={() => setShowAndroidPermsModal(false)}
      />
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <GlassDeskShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
