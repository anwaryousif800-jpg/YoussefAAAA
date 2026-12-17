import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FolderOpen,
  Hand,
  Home,
  Keyboard,
  Maximize2,
  MousePointer2,
  PhoneOff,
  Send,
  ShieldAlert,
  Square,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  ActiveFileTransfer,
  ConnectedControllerInfo,
  PlatformType,
  RemoteControlEvent,
  RemotePointerVisual,
  SharedFileItem,
  SystemControlStatus,
} from '../types/remote';

interface RemoteSessionViewProps {
  status: 'idle' | 'waiting' | 'connecting' | 'connected' | 'ended';
  role: 'host' | 'viewer' | null;
  sessionCode: string | null;
  peerDeviceName: string;
  peerPlatform?: PlatformType;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  remotePointers: RemotePointerVisual[];
  connectedControllers: ConnectedControllerInfo[];
  viewerPermissions?: { allowMouse: boolean; allowKeyboard: boolean; allowFiles: boolean };
  systemControlStatus?: SystemControlStatus;
  localSharedFiles: SharedFileItem[];
  remoteSharedFiles: SharedFileItem[];
  activeTransfers: ActiveFileTransfer[];
  onSendControl: (event: RemoteControlEvent) => void;
  onUpdateControllerPermissions?: (
    peerId: string,
    perms: { allowMouse?: boolean; allowKeyboard?: boolean; allowFiles?: boolean },
  ) => Promise<void>;
  onDisconnectController?: (peerId: string) => Promise<void>;
  onRequestAccessibility?: () => Promise<void>;
  onSelectLocalSharedFiles: (files: File[]) => void;
  onPushFile: (file: File) => Promise<void>;
  onPullRemoteFile: (fileId: string) => void;
  onEndSession: () => Promise<void>;
  onBackToHome: () => void;
  errorBanner?: string | null;
  onDismissError?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const SPECIAL_KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]);

export const RemoteSessionView: React.FC<RemoteSessionViewProps> = ({
  status,
  role,
  sessionCode,
  peerDeviceName,
  peerPlatform,
  localStream,
  remoteStream,
  remotePointers,
  connectedControllers,
  viewerPermissions,
  systemControlStatus,
  localSharedFiles,
  remoteSharedFiles,
  activeTransfers,
  onSendControl,
  onUpdateControllerPermissions,
  onDisconnectController,
  onRequestAccessibility,
  onSelectLocalSharedFiles,
  onPushFile,
  onPullRemoteFile,
  onEndSession,
  onBackToHome,
  errorBanner,
  onDismissError,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const shareFilesInputRef = useRef<HTMLInputElement | null>(null);
  const pushFileInputRef = useRef<HTMLInputElement | null>(null);

  const [inputMode, setInputMode] = useState<'direct' | 'trackpad'>('direct');
  const [showKeyboard, setShowKeyboard] = useState(false);
  const [showFilesDrawer, setShowFilesDrawer] = useState(false);
  const [viewportFocused, setViewportFocused] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const lastTouchRef = useRef<{ x: number; y: number } | null>(null);
  const lastMoveSentAtRef = useRef(0);
  const pointerDownButtonRef = useRef<'left' | 'right' | null>(null);

  const activeStream = role === 'host' ? localStream : remoteStream;
  const allowMouseViewer = viewerPermissions?.allowMouse ?? true;
  const allowKeyboardViewer = viewerPermissions?.allowKeyboard ?? true;

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (activeStream) {
      el.srcObject = activeStream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [activeStream]);

  const handleCopySession = async () => {
    if (!sessionCode) return;
    try {
      await navigator.clipboard.writeText(sessionCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore
    }
  };

  const getNormalizedCoords = (clientX: number, clientY: number) => {
    const el = videoRef.current || viewportRef.current;
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0.5, y: 0.5 };
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleVideoPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    if (!allowMouseViewer) return;

    e.currentTarget.focus({ preventScroll: true });
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    const button: 'left' | 'right' = e.button === 2 ? 'right' : 'left';
    pointerDownButtonRef.current = button;

    setCursorPos({ x, y });
    setTapRipple({ x, y, id: Date.now() });
    onSendControl({ type: 'mousedown', x, y, button });
  };

  const handleVideoPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    if (!allowMouseViewer) return;
    const now = Date.now();
    if (now - lastMoveSentAtRef.current < 24 && e.buttons === 0) return;
    lastMoveSentAtRef.current = now;

    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    setCursorPos({ x, y });
    onSendControl({ type: 'move', x, y });
  };

  const handleVideoPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    if (!allowMouseViewer) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    const button: 'left' | 'right' =
      e.button === 2 ? 'right' : pointerDownButtonRef.current || 'left';
    pointerDownButtonRef.current = null;
    setCursorPos({ x, y });
    onSendControl({ type: 'mouseup', x, y, button });
  };

  const handleVideoDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    if (!allowMouseViewer) return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    onSendControl({ type: 'click', x, y, button: 'double' });
  };

  const handleVideoContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || status !== 'connected') return;
    e.preventDefault();
  };

  const handleVideoWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || status !== 'connected' || !allowMouseViewer) return;
    e.preventDefault();
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    onSendControl({
      type: 'scroll',
      x,
      y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
    });
  };

  const handleViewportKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || status !== 'connected' || !allowKeyboardViewer) return;
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') {
      return;
    }

    e.preventDefault();
    const hasModifier = e.ctrlKey || e.altKey || e.metaKey;
    if (!hasModifier && !SPECIAL_KEYS.has(e.key) && e.key.length === 1) {
      // Direct character typing (supports Arabic & English across keyboard layouts)
      onSendControl({ type: 'text', text: e.key });
      return;
    }

    onSendControl({
      type: 'key',
      key: e.key,
      code: e.code,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      shift: e.shiftKey,
      meta: e.metaKey,
    });
  };

  const handleTrackpadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!allowMouseViewer) return;
    if (e.buttons === 0 && e.pointerType === 'mouse') return;
    if (!lastTouchRef.current) {
      lastTouchRef.current = { x: e.clientX, y: e.clientY };
      return;
    }
    const dx = (e.clientX - lastTouchRef.current.x) / 360;
    const dy = (e.clientY - lastTouchRef.current.y) / 240;
    lastTouchRef.current = { x: e.clientX, y: e.clientY };

    setCursorPos((prev) => {
      const nx = Math.max(0, Math.min(1, prev.x + dx));
      const ny = Math.max(0, Math.min(1, prev.y + dy));
      onSendControl({ type: 'move', x: nx, y: ny });
      return { x: nx, y: ny };
    });
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!textDraft || !allowKeyboardViewer) return;
    onSendControl({ type: 'text', text: textDraft });
    setTextDraft('');
  };

  const toggleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  };

  const errorAlert = errorBanner ? (
    <div
      role="alert"
      className="glass-panel rounded-2xl border-rose-400/30 bg-rose-500/15 px-5 py-3.5 text-sm text-rose-100 flex items-center justify-between gap-3 text-right"
    >
      <span>{errorBanner}</span>
      {onDismissError && (
        <button
          type="button"
          onClick={onDismissError}
          className="p-1.5 rounded-lg text-rose-200 hover:text-white hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
          aria-label="إغلاق التنبيه"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  ) : null;

  if (status === 'idle' || status === 'ended' || !role) {
    return (
      <div className="space-y-4 max-w-2xl mx-auto">
        {errorAlert}
        <div className="glass-panel rounded-3xl p-8 md:p-12 text-center space-y-4">
          <h2 className="font-display text-2xl font-bold text-white">لا توجد جلسة نشطة حالياً</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            ابدأ بمشاركة شاشة هذا الجهاز أو أدخل رمز الجلسة من الصفحة الرئيسية لبدء التحكم عن بُعد وسحب الملفات.
          </p>
          <button
            type="button"
            onClick={onBackToHome}
            className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-sm transition-colors min-h-[46px] cursor-pointer"
          >
            <span>العودة للوحة الاتصال</span>
            <ArrowLeft className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div ref={stageRef} className="space-y-4">
      {errorAlert}

      {/* Android Accessibility Activation Prompt on Host */}
      {role === 'host' && systemControlStatus?.needsAccessibility && onRequestAccessibility && (
        <div className="glass-panel rounded-2xl border-amber-400/35 bg-amber-500/15 px-5 py-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-100 leading-relaxed">
              <strong className="block text-sm text-white">
                فعّل خدمة التحكم الكامل بالهاتف (Accessibility)
              </strong>
              لتشغيل اللمس والسحب والكتابة في كامل تطبيقات ونظام أندرويد من الأجهزة المتصلة، فعّل «GlassDesk التحكم الكامل».
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onRequestAccessibility()}
            className="px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs whitespace-nowrap shrink-0 min-h-[40px] cursor-pointer"
          >
            تفعيل التحكم الكامل الآن
          </button>
        </div>
      )}

      {/* Compact Session Control Header */}
      <div className="glass-panel rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate flex items-center gap-2">
              <span>
                {role === 'host'
                  ? `بث شاشة هذا الجهاز${
                      connectedControllers.length > 0
                        ? ` (${connectedControllers.length} جهاز متصل)`
                        : ''
                    }`
                  : `التحكم في: ${peerDeviceName}`}
              </span>
            </div>
            <div className="text-xs text-slate-400 flex items-center gap-2 flex-wrap">
              <span className="font-mono-tabular text-sky-300">{sessionCode}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  status === 'connected'
                    ? 'text-emerald-300'
                    : status === 'waiting'
                      ? 'text-amber-300'
                      : 'text-sky-300'
                }
              >
                {status === 'waiting'
                  ? 'بانتظار الطرف الآخر'
                  : status === 'connecting'
                    ? 'جاري المصافحة...'
                    : 'متصل مباشر (WebRTC)'}
              </span>
              {role === 'host' && systemControlStatus?.systemWide && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-300">تحكم شامل بالنظام نشط</span>
                </>
              )}
              {role === 'viewer' && (!allowMouseViewer || !allowKeyboardViewer) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-300">
                    {!allowMouseViewer && !allowKeyboardViewer
                      ? 'وضع مشاهدة فقط'
                      : !allowMouseViewer
                        ? 'الماوس موقوف من المضيف'
                        : 'الكيبورد موقوف من المضيف'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {role === 'host' && sessionCode && (
            <button
              type="button"
              onClick={() => void handleCopySession()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white min-h-[40px] cursor-pointer"
            >
              {copiedCode ? (
                <Check className="w-3.5 h-3.5 text-emerald-300" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedCode ? 'تم النسخ' : 'نسخ الرمز'}</span>
            </button>
          )}

          {role === 'viewer' && (
            <>
              <button
                type="button"
                onClick={() => setInputMode((m) => (m === 'direct' ? 'trackpad' : 'direct'))}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium min-h-[40px] cursor-pointer transition-colors ${
                  inputMode === 'trackpad'
                    ? 'bg-sky-400 text-slate-950 font-semibold'
                    : 'bg-white/10 text-slate-100 hover:bg-white/15'
                }`}
              >
                {inputMode === 'trackpad' ? (
                  <MousePointer2 className="w-3.5 h-3.5" />
                ) : (
                  <Hand className="w-3.5 h-3.5" />
                )}
                <span>{inputMode === 'trackpad' ? 'وضع لوحة التتبع' : 'تحكم مباشر'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowKeyboard((k) => !k)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium min-h-[40px] cursor-pointer transition-colors ${
                  showKeyboard
                    ? 'bg-sky-400 text-slate-950 font-semibold'
                    : 'bg-white/10 text-slate-100 hover:bg-white/15'
                }`}
              >
                <Keyboard className="w-3.5 h-3.5" />
                <span>إدخال نص</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowFilesDrawer((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium min-h-[40px] cursor-pointer transition-colors ${
              showFilesDrawer
                ? 'bg-sky-400 text-slate-950 font-semibold'
                : 'bg-white/10 text-slate-100 hover:bg-white/15'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>سحب وإرسال الملفات</span>
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
            aria-label="ملء الشاشة"
          >
            <Maximize2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => void onEndSession()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-200 text-xs font-semibold min-h-[40px] cursor-pointer"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            <span>إنهاء</span>
          </button>
        </div>
      </div>

      {/* Host Multi-Controller Management Bar (Separate Mouse / Keyboard / Files per device) */}
      {role === 'host' && connectedControllers.length > 0 && (
        <div className="glass-panel rounded-2xl px-4 py-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Users className="w-4 h-4 text-sky-300" />
              <span>الأجهزة المتحكّمة المتصلة ({connectedControllers.length})</span>
            </div>
            <span className="text-[11px] text-slate-400">
              {connectedControllers.length > 1
                ? 'وضع تعدد الجلسات نشط: كل جهاز له مؤشر ماوس ملون وبؤرة كيبورد منفصلة'
                : 'يمكن لعدة أجهزة أخرى الانضمام الآن بنفس الرمز وسيعمل كل جهاز بماوس وكيبورد منفصل'}
            </span>
          </div>

          <div className="divide-y divide-white/10">
            {connectedControllers.map((ctrl) => (
              <div
                key={ctrl.peerId}
                className="py-2 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-3 h-3 rounded-full shrink-0 border border-white/60"
                    style={{ backgroundColor: ctrl.color }}
                  />
                  <span className="font-medium text-white truncate">{ctrl.deviceName}</span>
                  <span className="text-slate-400">· {ctrl.platform}</span>
                  <span
                    className={
                      ctrl.status === 'connected' ? 'text-emerald-300' : 'text-amber-300'
                    }
                  >
                    {ctrl.status === 'connected' ? 'متصل' : 'جاري الربط'}
                  </span>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateControllerPermissions?.(ctrl.peerId, {
                        allowMouse: !ctrl.allowMouse,
                      })
                    }
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                      ctrl.allowMouse
                        ? 'bg-sky-400/20 border-sky-400/40 text-sky-200'
                        : 'bg-white/5 border-white/10 text-slate-400'
                    }`}
                  >
                    ماوس {ctrl.allowMouse ? 'مفعل' : 'موقوف'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateControllerPermissions?.(ctrl.peerId, {
                        allowKeyboard: !ctrl.allowKeyboard,
                      })
                    }
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                      ctrl.allowKeyboard
                        ? 'bg-emerald-400/20 border-emerald-400/40 text-emerald-200'
                        : 'bg-white/5 border-white/10 text-slate-400'
                    }`}
                  >
                    كيبورد {ctrl.allowKeyboard ? 'مفعل' : 'موقوف'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateControllerPermissions?.(ctrl.peerId, {
                        allowFiles: !ctrl.allowFiles,
                      })
                    }
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                      ctrl.allowFiles
                        ? 'bg-violet-400/20 border-violet-400/40 text-violet-200'
                        : 'bg-white/5 border-white/10 text-slate-400'
                    }`}
                  >
                    ملفات {ctrl.allowFiles ? 'مفعل' : 'موقوف'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDisconnectController?.(ctrl.peerId)}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/30 text-rose-200 text-[11px] font-medium cursor-pointer"
                  >
                    فصل
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Viewport + Optional Side File Drawer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className={showFilesDrawer ? 'lg:col-span-8 space-y-4' : 'lg:col-span-12 space-y-4'}>
          {/* Interactive Remote Screen Viewport */}
          <div
            ref={viewportRef}
            tabIndex={role === 'viewer' ? 0 : -1}
            onFocus={() => setViewportFocused(true)}
            onBlur={() => setViewportFocused(false)}
            onKeyDown={handleViewportKeyDown}
            onPointerDown={handleVideoPointerDown}
            onPointerMove={handleVideoPointerMove}
            onPointerUp={handleVideoPointerUp}
            onDoubleClick={handleVideoDoubleClick}
            onContextMenu={handleVideoContextMenu}
            onWheel={handleVideoWheel}
            className={`glass-panel rounded-3xl overflow-hidden relative aspect-video bg-slate-950/90 flex items-center justify-center select-none touch-none outline-none ${
              role === 'viewer' && viewportFocused ? 'ring-2 ring-sky-400/50' : ''
            }`}
          >
            {activeStream ? (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-contain"
              />
            ) : (
              <div className="p-8 text-center space-y-3 max-w-md">
                <p className="font-display text-lg font-semibold text-white">
                  {status === 'waiting'
                    ? 'في انتظار اتصال الجهاز المتحكّم...'
                    : 'جاري استقبال بث الشاشة...'}
                </p>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {role === 'host'
                    ? `أدخل الرمز ${sessionCode} على أي عدد من الأجهزة (أندرويد أو ويندوز) للتحكم في هذا الجهاز بمؤشرات وكيبورد منفصلة.`
                    : 'يتم الآن فتح قناة الفيديو والتحكم المشفّرة مباشرة مع الجهاز المضيف.'}
                </p>
              </div>
            )}

            {/* Viewer Trackpad Floating Cursor Indicator */}
            {role === 'viewer' && inputMode === 'trackpad' && status === 'connected' && (
              <div
                className="pointer-events-none absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sky-300 bg-sky-400/40 shadow-lg"
                style={{ left: `${cursorPos.x * 100}%`, top: `${cursorPos.y * 100}%` }}
              />
            )}

            {/* Viewer Tap Ripple Feedback */}
            {tapRipple && (
              <span
                key={tapRipple.id}
                className="pointer-events-none absolute w-8 h-8 -translate-x-1/2 -translate-y-1/2 rounded-full border border-sky-300/80 bg-sky-400/20 animate-ping"
                style={{ left: `${tapRipple.x * 100}%`, top: `${tapRipple.y * 100}%` }}
              />
            )}

            {/* Multi-Controller Separate Colored Cursors Overlay (Visible on Host AND all Viewers) */}
            {remotePointers.map((ptr) => (
              <div
                key={ptr.controllerId}
                className="pointer-events-none absolute z-20 flex items-start gap-1 transition-[left,top] duration-75"
                style={{ left: `${ptr.x * 100}%`, top: `${ptr.y * 100}%` }}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill={ptr.controllerColor}
                  stroke="#ffffff"
                  strokeWidth="1.8"
                  className="drop-shadow -translate-x-0.5 -translate-y-0.5 shrink-0"
                >
                  <path d="M4 3l7.2 17 2.8-6.2L20 11 4 3z" />
                </svg>
                <span
                  className="px-2 py-0.5 rounded-md bg-slate-950/85 border text-[11px] font-medium whitespace-nowrap shadow"
                  style={{
                    color: ptr.controllerColor,
                    borderColor: `${ptr.controllerColor}66`,
                  }}
                >
                  {ptr.controllerName}
                </span>
              </div>
            ))}

            {role === 'viewer' && status === 'connected' && (
              <div className="pointer-events-none absolute bottom-3 left-3 px-2.5 py-1 rounded-lg bg-slate-950/75 text-[11px] text-slate-300">
                {viewportFocused
                  ? 'الكيبورد المباشر نشط (اكتب أو استخدم Ctrl+C / Alt+Tab)'
                  : 'انقر داخل الشاشة لتفعيل الكتابة المباشرة'}
              </div>
            )}
          </div>

          {/* Mobile Ergonomic Trackpad Surface */}
          {role === 'viewer' && inputMode === 'trackpad' && (
            <div className="glass-panel rounded-3xl p-4 space-y-3">
              <div
                onPointerDown={(e) => {
                  lastTouchRef.current = { x: e.clientX, y: e.clientY };
                }}
                onPointerMove={handleTrackpadMove}
                onPointerUp={() => {
                  lastTouchRef.current = null;
                }}
                onClick={() =>
                  allowMouseViewer &&
                  onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'left' })
                }
                className="h-36 rounded-2xl bg-white/[0.04] border border-white/10 flex flex-col items-center justify-center text-xs text-slate-400 touch-none select-none cursor-crosshair"
              >
                <span>اسحب إصبعك هنا لتحريك مؤشر الماوس بدقة</span>
                <span className="font-mono-tabular text-[11px] text-slate-500 mt-1">
                  X: {Math.round(cursorPos.x * 100)}% · Y: {Math.round(cursorPos.y * 100)}%
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={!allowMouseViewer}
                  onClick={() =>
                    onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'left' })
                  }
                  className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs font-medium text-white min-h-[44px] cursor-pointer"
                >
                  كليك يسار
                </button>
                <button
                  type="button"
                  disabled={!allowMouseViewer}
                  onClick={() =>
                    onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'double' })
                  }
                  className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs font-medium text-white min-h-[44px] cursor-pointer"
                >
                  دبل كليك
                </button>
                <button
                  type="button"
                  disabled={!allowMouseViewer}
                  onClick={() =>
                    onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'right' })
                  }
                  className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs font-medium text-white min-h-[44px] cursor-pointer"
                >
                  كليك يمين
                </button>
              </div>
            </div>
          )}

          {/* Contextual OS Navigation & Virtual Keyboard Controls */}
          {role === 'viewer' && (
            <div className="glass-panel rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {peerPlatform === 'android' ? (
                  <>
                    <button
                      type="button"
                      disabled={!allowKeyboardViewer}
                      onClick={() => onSendControl({ type: 'android_nav', action: 'back' })}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs text-white min-h-[42px] cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>رجوع</span>
                    </button>
                    <button
                      type="button"
                      disabled={!allowKeyboardViewer}
                      onClick={() => onSendControl({ type: 'android_nav', action: 'home' })}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs text-white min-h-[42px] cursor-pointer"
                    >
                      <Home className="w-3.5 h-3.5" />
                      <span>الرئيسية</span>
                    </button>
                    <button
                      type="button"
                      disabled={!allowKeyboardViewer}
                      onClick={() => onSendControl({ type: 'android_nav', action: 'recents' })}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs text-white min-h-[42px] cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>التطبيقات</span>
                    </button>
                  </>
                ) : (
                  <>
                    {(
                      [
                        ['win', 'زر Windows'],
                        ['show_desktop', 'سطح المكتب (Win+D)'],
                        ['alt_tab', 'Alt + Tab'],
                        ['copy', 'نسخ (Ctrl+C)'],
                        ['paste', 'لصق (Ctrl+V)'],
                        ['task_manager', 'إدارة المهام'],
                        ['esc', 'Esc'],
                      ] as const
                    ).map(([action, label]) => (
                      <button
                        key={action}
                        type="button"
                        disabled={!allowKeyboardViewer}
                        onClick={() => onSendControl({ type: 'windows_shortcut', action })}
                        className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-45 text-xs text-white min-h-[42px] cursor-pointer"
                      >
                        {label}
                      </button>
                    ))}
                  </>
                )}
              </div>

              {showKeyboard && (
                <form onSubmit={handleSendText} className="flex gap-2 pt-2 border-t border-white/10">
                  <input
                    type="text"
                    value={textDraft}
                    disabled={!allowKeyboardViewer}
                    onChange={(e) => setTextDraft(e.target.value)}
                    placeholder="اكتب نصاً بالعربي أو الإنجليزي لإرساله للجهاز البعيد..."
                    className="glass-input flex-1 rounded-xl px-3.5 py-2 text-sm text-white placeholder:text-slate-500 min-h-[44px]"
                  />
                  <button
                    type="submit"
                    disabled={!allowKeyboardViewer}
                    className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-45 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 min-h-[44px] cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>إرسال</span>
                  </button>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Live P2P File Push & Pull Drawer */}
        {showFilesDrawer && (
          <aside className="lg:col-span-4 glass-panel rounded-3xl p-5 space-y-5">
            <div className="space-y-1">
              <h3 className="font-display text-base font-bold text-white">
                نقل وسحب الملفات المباشر
              </h3>
              <p className="text-xs text-slate-400">
                أرسل ملفاً فورياً أو اسحب ملفات من الجهاز المتصل عبر قناة WebRTC.
              </p>
            </div>

            <div className="space-y-2">
              <input
                ref={pushFileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void onPushFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={status !== 'connected'}
                onClick={() => pushFileInputRef.current?.click()}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-45 text-slate-950 font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>إرسال ملف للجهاز الآخر الآن</span>
              </button>
            </div>

            <div className="pt-4 border-t border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">ملفات جهازك المتاحة للسحب</span>
                <button
                  type="button"
                  onClick={() => shareFilesInputRef.current?.click()}
                  className="text-xs text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  + اختيار ملفات
                </button>
              </div>
              <input
                ref={shareFilesInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files || []);
                  if (list.length > 0) onSelectLocalSharedFiles(list);
                }}
              />
              {localSharedFiles.length === 0 ? (
                <p className="text-xs text-slate-400">
                  اختر ملفات من جهازك ليتمكن الطرف الآخر من تصفحها وسحبها في أي وقت.
                </p>
              ) : (
                <ul className="divide-y divide-white/10 max-h-36 overflow-y-auto">
                  {localSharedFiles.map((f) => (
                    <li key={f.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-200 truncate">{f.name}</span>
                      <span className="font-mono-tabular text-slate-400 shrink-0">
                        {formatBytes(f.size)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="pt-4 border-t border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white">
                  ملفات الجهاز الآخر (جاهزة للسحب)
                </span>
                <span className="font-mono-tabular text-xs text-slate-400">
                  {remoteSharedFiles.length}
                </span>
              </div>

              {remoteSharedFiles.length === 0 ? (
                <p className="text-xs text-slate-400">
                  لم يشارك الجهاز الآخر ملفات في مجلد السحب السريع بعد.
                </p>
              ) : (
                <ul className="divide-y divide-white/10 max-h-48 overflow-y-auto">
                  {remoteSharedFiles.map((file) => (
                    <li
                      key={file.id}
                      className="py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs text-white truncate">{file.name}</div>
                        <div className="font-mono-tabular text-[11px] text-slate-400">
                          {formatBytes(file.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onPullRemoteFile(file.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-sky-400 hover:text-slate-950 text-xs font-medium text-sky-200 transition-colors min-h-[36px] shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>سحب</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {activeTransfers.length > 0 && (
              <div className="pt-4 border-t border-white/10 space-y-3">
                <span className="text-xs font-semibold text-white block">عمليات النقل الجارية</span>
                {activeTransfers.slice(0, 4).map((tx) => {
                  const pct =
                    tx.fileSize > 0
                      ? Math.min(100, Math.round((tx.transferredBytes / tx.fileSize) * 100))
                      : 100;
                  return (
                    <div key={tx.transferId} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="text-slate-200 truncate">{tx.fileName}</span>
                        <span className="font-mono-tabular text-sky-300 shrink-0">{pct}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            tx.status === 'completed'
                              ? 'bg-emerald-400'
                              : tx.status === 'failed'
                                ? 'bg-rose-400'
                                : 'bg-sky-400'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
