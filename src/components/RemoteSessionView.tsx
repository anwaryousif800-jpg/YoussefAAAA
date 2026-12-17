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
  Square,
  Upload,
  X,
} from 'lucide-react';
import type {
  ActiveFileTransfer,
  PlatformType,
  RemoteControlEvent,
  RemotePointerVisual,
  SharedFileItem,
} from '../types/remote';

interface RemoteSessionViewProps {
  status: 'idle' | 'waiting' | 'connecting' | 'connected' | 'ended';
  role: 'host' | 'viewer' | null;
  sessionCode: string | null;
  peerDeviceName: string;
  peerPlatform?: PlatformType;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  remotePointer: RemotePointerVisual | null;
  localSharedFiles: SharedFileItem[];
  remoteSharedFiles: SharedFileItem[];
  activeTransfers: ActiveFileTransfer[];
  onSendControl: (event: RemoteControlEvent) => void;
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

export const RemoteSessionView: React.FC<RemoteSessionViewProps> = ({
  status,
  role,
  sessionCode,
  peerDeviceName,
  peerPlatform,
  localStream,
  remoteStream,
  remotePointer,
  localSharedFiles,
  remoteSharedFiles,
  activeTransfers,
  onSendControl,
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
  const shareFilesInputRef = useRef<HTMLInputElement | null>(null);
  const pushFileInputRef = useRef<HTMLInputElement | null>(null);

  const [inputMode, setInputMode] = useState<'direct' | 'trackpad'>('direct');
  const [showKeyboard, setShowKeyboard] = useState(false);
  const [showFilesDrawer, setShowFilesDrawer] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const lastTouchRef = useRef<{ x: number; y: number } | null>(null);

  const activeStream = role === 'host' ? localStream : remoteStream;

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
    const rect = videoRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0.5, y: 0.5 };
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleVideoPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    setCursorPos({ x, y });
    onSendControl({ type: 'move', x, y });
  };

  const handleVideoClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    setCursorPos({ x, y });
    setTapRipple({ x, y, id: Date.now() });
    onSendControl({ type: 'click', x, y, button: 'left' });
  };

  const handleVideoContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || status !== 'connected') return;
    e.preventDefault();
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    setCursorPos({ x, y });
    onSendControl({ type: 'click', x, y, button: 'right' });
  };

  const handleVideoDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (role !== 'viewer' || inputMode !== 'direct' || status !== 'connected') return;
    const { x, y } = getNormalizedCoords(e.clientX, e.clientY);
    onSendControl({ type: 'click', x, y, button: 'double' });
  };

  const handleTrackpadMove = (e: React.PointerEvent<HTMLDivElement>) => {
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
    if (!textDraft) return;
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
      {/* Compact Session Control Header */}
      <div className="glass-panel rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate">
              {role === 'host' ? 'بث شاشة هذا الجهاز' : `التحكم في: ${peerDeviceName}`}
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
              {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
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
                <span>{inputMode === 'trackpad' ? 'وضع لوحة التتبع' : 'لمس مباشر'}</span>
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
                <span>لوحة المفاتيح</span>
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

      {/* Main Viewport + Optional Side File Drawer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className={showFilesDrawer ? 'lg:col-span-8 space-y-4' : 'lg:col-span-12 space-y-4'}>
          {/* Interactive Remote Screen Viewport */}
          <div
            onPointerMove={handleVideoPointerMove}
            onClick={handleVideoClick}
            onDoubleClick={handleVideoDoubleClick}
            onContextMenu={handleVideoContextMenu}
            className="glass-panel rounded-3xl overflow-hidden relative aspect-video bg-slate-950/90 flex items-center justify-center select-none touch-none"
          >
            {activeStream ? (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted={role === 'host'}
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
                    ? `أدخل الرمز ${sessionCode} على جهازك الأندرويد أو اضغط «اتصال مباشر» من صفحة الأجهزة.`
                    : 'يتم الآن فتح قناة الفيديو والتحكم المشفّرة مباشرة بين الجهازين.'}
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

            {/* Host Live Remote Pointer Preview (Shows where the phone is tapping/moving) */}
            {role === 'host' && remotePointer && Date.now() - remotePointer.timestamp < 4000 && (
              <div
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5"
                style={{ left: `${remotePointer.x * 100}%`, top: `${remotePointer.y * 100}%` }}
              >
                <span className="w-4 h-4 rounded-full bg-sky-400/90 border-2 border-white shadow-md" />
                <span className="px-2 py-0.5 rounded bg-slate-950/80 text-[11px] text-sky-200 whitespace-nowrap">
                  {peerDeviceName}
                </span>
              </div>
            )}
          </div>

          {/* Mobile Ergonomic Trackpad Surface (when controlling Windows/Android from phone) */}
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
                  onClick={() =>
                    onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'left' })
                  }
                  className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white min-h-[44px] cursor-pointer"
                >
                  كليك يسار
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'double' })
                  }
                  className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white min-h-[44px] cursor-pointer"
                >
                  دبل كليك
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onSendControl({ type: 'click', x: cursorPos.x, y: cursorPos.y, button: 'right' })
                  }
                  className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white min-h-[44px] cursor-pointer"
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
                      onClick={() => onSendControl({ type: 'android_nav', action: 'back' })}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-white min-h-[42px] cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>رجوع</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSendControl({ type: 'android_nav', action: 'home' })}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-white min-h-[42px] cursor-pointer"
                    >
                      <Home className="w-3.5 h-3.5" />
                      <span>الرئيسية</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSendControl({ type: 'android_nav', action: 'recents' })}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-white min-h-[42px] cursor-pointer"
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
                        ['alt_tab', 'Alt + Tab'],
                        ['copy', 'نسخ (Ctrl+C)'],
                        ['paste', 'لصق (Ctrl+V)'],
                        ['esc', 'Esc'],
                      ] as const
                    ).map(([action, label]) => (
                      <button
                        key={action}
                        type="button"
                        onClick={() => onSendControl({ type: 'windows_shortcut', action })}
                        className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-white min-h-[42px] cursor-pointer"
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
                    onChange={(e) => setTextDraft(e.target.value)}
                    placeholder="اكتب نصاً لإرساله مباشرة للجهاز البعيد..."
                    className="glass-input flex-1 rounded-xl px-3.5 py-2 text-sm text-white placeholder:text-slate-500 min-h-[44px]"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 min-h-[44px] cursor-pointer"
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

            {/* Instant Push File */}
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

            {/* Share Local Files for Remote Pull */}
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

            {/* Remote Shared Files Available to PULL */}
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

            {/* Active Transfer Progress */}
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
