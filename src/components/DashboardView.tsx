import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Laptop,
  Monitor,
  Play,
  Radio,
  Search,
  Smartphone,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { PlatformType } from '../types/remote';

interface DashboardViewProps {
  sessionStatus: 'idle' | 'waiting' | 'connecting' | 'connected' | 'ended';
  sessionRole: 'host' | 'viewer' | null;
  activeSessionCode: string | null;
  allowControl: boolean;
  allowFiles: boolean;
  onToggleControl: (val: boolean) => void;
  onToggleFiles: (val: boolean) => void;
  onStartHosting: () => Promise<void>;
  onJoinSession: (sessionCode: string) => Promise<void>;
  onOpenActiveSession: () => void;
  busyAction: boolean;
  errorBanner: string | null;
  onDismissError?: () => void;
}

const PLATFORM_LABELS: Record<PlatformType, string> = {
  android: 'Android',
  windows: 'Windows',
  web: 'Web',
};

const STATUS_LABELS = {
  online: 'متصل',
  busy: 'في جلسة',
  offline: 'غير متصل',
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  sessionStatus,
  sessionRole,
  activeSessionCode,
  allowControl,
  allowFiles,
  onToggleControl,
  onToggleFiles,
  onStartHosting,
  onJoinSession,
  onOpenActiveSession,
  busyAction,
  errorBanner,
  onDismissError,
}) => {
  const { localDevice, devices, devicesLoading, activeSessions, renameDevice, removeDevice } = useAuth();

  const [joinCode, setJoinCode] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(localDevice.name);
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformType>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const handleCopyPairing = async () => {
    try {
      await navigator.clipboard.writeText(activeSessionCode || localDevice.pairingCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleSaveName = async () => {
    if (draftName.trim()) {
      await renameDevice(localDevice.deviceId, draftName.trim());
    }
    setEditingName(false);
  };

  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    await onJoinSession(joinCode.trim());
  };

  const filteredDevices = useMemo(() => {
    return devices.filter((dev) => {
      if (platformFilter !== 'all' && dev.platform !== platformFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          dev.name.toLowerCase().includes(q) ||
          dev.pairingCode.includes(q) ||
          dev.platform.includes(q)
        );
      }
      return true;
    });
  }, [devices, platformFilter, searchQuery]);

  const joinableOwnSessions = useMemo(() => {
    const cutoffMs = Date.now() - 45 * 60 * 1000;
    return activeSessions.filter((s) => {
      if (s.status === 'ended' || s.hostDeviceId === localDevice.deviceId) return false;
      const createdMs = s.createdAt?.toMillis?.();
      return !createdMs || createdMs >= cutoffMs;
    });
  }, [activeSessions, localDevice.deviceId]);

  const renderPlatformIcon = (platform: PlatformType) => {
    if (platform === 'android') return <Smartphone className="w-4 h-4 text-sky-300 shrink-0" />;
    if (platform === 'windows') return <Monitor className="w-4 h-4 text-sky-300 shrink-0" />;
    return <Laptop className="w-4 h-4 text-sky-300 shrink-0" />;
  };

  return (
    <div className="space-y-6">
      {errorBanner && (
        <div
          role="alert"
          className="glass-panel rounded-2xl border-rose-400/30 bg-rose-500/15 px-5 py-3.5 text-sm text-rose-100 flex items-center justify-between gap-3"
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
      )}

      {/* Active Session Recovery Banner if already hosting/connected */}
      {sessionStatus !== 'idle' && sessionStatus !== 'ended' && (
        <div className="glass-panel rounded-2xl px-5 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-sky-400/30">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-white">
              {sessionRole === 'host' ? 'أنت تشارك شاشتك حالياً' : 'أنت متصل بجهاز بعيد حالياً'}
            </div>
            <div className="text-xs text-slate-300 flex items-center gap-2 flex-wrap">
              <span>رمز الجلسة:</span>
              <span className="font-mono-tabular text-sky-300 font-semibold">
                {activeSessionCode}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {sessionStatus === 'waiting'
                  ? 'بانتظار اتصال الجهاز الآخر'
                  : sessionStatus === 'connecting'
                    ? 'جاري تأسيس الاتصال...'
                    : 'اتصال مباشر نشط'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenActiveSession}
            className="px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 min-h-[44px] cursor-pointer"
          >
            فتح شاشة الجلسة
          </button>
        </div>
      )}

      {/* Primary Two-Column Split: Host This Device | Connect to Remote Device */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Panel 1: This Device & Host Screen */}
        <section className="lg:col-span-6 glass-panel rounded-3xl p-6 md:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs text-slate-400">
                  هذا الجهاز · {PLATFORM_LABELS[localDevice.platform]} ·{' '}
                  <span className="font-mono-tabular">{localDevice.screenResolution}</span>
                </p>
                {editingName ? (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      maxLength={80}
                      className="glass-input rounded-xl px-3 py-2 text-sm text-white w-56"
                      aria-label="اسم الجهاز"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveName()}
                      className="px-3 py-2 rounded-xl bg-sky-500 text-slate-950 text-xs font-semibold min-h-[40px] cursor-pointer"
                    >
                      حفظ
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-xl md:text-2xl font-bold text-white">
                      {localDevice.name}
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftName(localDevice.name);
                        setEditingName(true);
                      }}
                      className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
                      aria-label="تعديل اسم الجهاز"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              <div className="text-xs text-emerald-300 font-medium whitespace-nowrap">
                {localDevice.runtime === 'capacitor-android'
                  ? 'وضع Android APK'
                  : localDevice.runtime === 'electron-windows'
                    ? 'وضع Windows EXE'
                    : 'جاهز للاتصال'}
              </div>
            </div>

            {/* Pairing / Session Code Readout (flat divider surface, no nested bordered card) */}
            <div className="py-5 border-y border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="text-xs text-slate-400">
                  {activeSessionCode ? 'رمز الجلسة النشط للمشاركة' : 'معرّف هذا الجهاز في Firebase'}
                </div>
                <div
                  dir="ltr"
                  className="font-mono-tabular text-2xl md:text-3xl font-semibold tracking-wider text-white text-right sm:text-left"
                >
                  {activeSessionCode || localDevice.pairingCode}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyPairing()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-slate-100 text-xs font-medium transition-colors min-h-[44px] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedCode ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-300" />
                    <span>تم النسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    <span>نسخ الرمز</span>
                  </>
                )}
              </button>
            </div>

            {/* Host Permissions */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex items-center justify-between gap-3 py-2 cursor-pointer select-none">
                <span className="text-sm text-slate-200">السماح بالتحكم عن بُعد</span>
                <input
                  type="checkbox"
                  checked={allowControl}
                  onChange={(e) => onToggleControl(e.target.checked)}
                  className="w-5 h-5 accent-sky-400 rounded cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between gap-3 py-2 cursor-pointer select-none">
                <span className="text-sm text-slate-200">السماح بسحب وإرسال الملفات</span>
                <input
                  type="checkbox"
                  checked={allowFiles}
                  onChange={(e) => onToggleFiles(e.target.checked)}
                  className="w-5 h-5 accent-sky-400 rounded cursor-pointer"
                />
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void onStartHosting()}
            disabled={busyAction}
            className="w-full min-h-[50px] px-5 py-3 rounded-2xl bg-sky-400 hover:bg-sky-300 active:scale-[0.99] text-slate-950 font-bold text-sm flex items-center justify-center gap-2.5 transition-all disabled:opacity-60 cursor-pointer"
          >
            <Radio className="w-4 h-4 shrink-0" />
            <span>{busyAction ? 'جاري تجهيز البث...' : 'مشاركة شاشة هذا الجهاز للتحكم'}</span>
          </button>
        </section>

        {/* Panel 2: Connect to Remote Device */}
        <section className="lg:col-span-6 glass-panel rounded-3xl p-6 md:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div className="space-y-1">
              <p className="text-xs text-slate-400">
                تحكّم من هاتفك أو جهازك · Android ↔ Windows · Android ↔ Android
              </p>
              <h2 className="font-display text-xl md:text-2xl font-bold text-white">
                الاتصال بجهاز بعيد
              </h2>
            </div>

            <form onSubmit={(e) => void handleConnectSubmit(e)} className="space-y-3">
              <label htmlFor="session-code-input" className="block text-xs text-slate-300">
                أدخل رمز الجلسة الظاهر على الجهاز الآخر (مثال: GD-7K9P-2M4X)
              </label>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  id="session-code-input"
                  dir="ltr"
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="GD-XXXX-XXXX"
                  maxLength={32}
                  className="glass-input flex-1 rounded-2xl px-4 py-3 font-mono-tabular text-base text-white placeholder:text-slate-500 min-h-[50px]"
                />
                <button
                  type="submit"
                  disabled={busyAction || !joinCode.trim()}
                  className="px-6 py-3 rounded-2xl bg-white hover:bg-slate-100 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-45 min-h-[50px] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4 shrink-0" />
                  <span>اتصال وتحكم</span>
                </button>
              </div>
            </form>

            {/* Instant 1-Tap Sessions from Same Google Account */}
            <div className="pt-4 border-t border-white/10 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  أجهزتك الجاهزة للاتصال الفوري
                </h3>
                <span className="text-xs text-slate-400 font-mono-tabular">
                  {joinableOwnSessions.length} متاح الآن
                </span>
              </div>

              {joinableOwnSessions.length === 0 ? (
                <p className="text-xs text-slate-400 leading-relaxed py-2">
                  افتح GlassDesk على جهازك الآخر (ويندوز أو أندرويد) بنفس حساب Google واضغط «مشاركة شاشة هذا الجهاز»، وسيظهر هنا فوراً للاتصال بضغطة واحدة بدون كتابة رمز حتى مع وجود أجهزة أخرى متصلة.
                </p>
              ) : (
                <div className="divide-y divide-white/10">
                  {joinableOwnSessions.map((sess) => (
                    <div
                      key={sess.sessionId}
                      className="py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-medium text-white truncate">
                          {renderPlatformIcon(sess.hostPlatform)}
                          <span className="truncate">{sess.hostDeviceName}</span>
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-2">
                          <span className="font-mono-tabular">{sess.sessionId}</span>
                          <span aria-hidden="true">·</span>
                          <span>{PLATFORM_LABELS[sess.hostPlatform]}</span>
                          {sess.status === 'connected' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-emerald-300">جلسة نشطة (تقبل أجهزة إضافية)</span>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void onJoinSession(sess.sessionId)}
                        disabled={busyAction}
                        className="px-4 py-2 rounded-xl bg-sky-400/20 hover:bg-sky-400/30 border border-sky-400/35 text-sky-200 text-xs font-semibold transition-colors min-h-[40px] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        اتصال مباشر
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="text-xs text-slate-400 flex items-center justify-between pt-2 border-t border-white/10">
            <span>تشفير WebRTC DTLS-SRTP مباشر</span>
            <span className="font-mono-tabular">Firestore Signaling</span>
          </div>
        </section>
      </div>

      {/* Full-Width Glass Directory: My Registered Devices */}
      <section className="glass-panel rounded-3xl p-6 md:p-8 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold text-white">أجهزتي المسجلة في الحساب</h2>
            <p className="text-xs text-slate-400">
              كل جهاز تسجّل فيه بحسابك يظهر هنا تلقائياً لسهولة المتابعة والإدارة.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            {/* Segmented Platform Filter */}
            <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/10">
              {(['all', 'android', 'windows', 'web'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPlatformFilter(tab)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer ${
                    platformFilter === tab
                      ? 'bg-white/15 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab === 'all' ? 'الكل' : PLATFORM_LABELS[tab]}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث بالاسم أو الرمز..."
                className="glass-input rounded-xl pr-9 pl-3 py-2 text-xs text-white placeholder:text-slate-500 w-full sm:w-52 min-h-[40px]"
              />
            </div>
          </div>
        </div>

        {devicesLoading ? (
          <div className="divide-y divide-white/10">
            {[1, 2, 3].map((row) => (
              <div key={row} className="py-4 flex items-center justify-between animate-pulse">
                <div className="h-4 w-44 rounded bg-white/10" />
                <div className="h-4 w-28 rounded bg-white/10" />
              </div>
            ))}
          </div>
        ) : filteredDevices.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <Wifi className="w-6 h-6 text-slate-500 mx-auto" />
            <p className="text-sm text-slate-300">لا توجد أجهزة مطابقة لخيارات البحث الحالية.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-xs text-slate-400">
                  <th className="py-3 font-medium">الجهاز</th>
                  <th className="py-3 font-medium">النظام</th>
                  <th className="py-3 font-medium">المعرّف</th>
                  <th className="py-3 font-medium">الدقة</th>
                  <th className="py-3 font-medium">الحالة</th>
                  <th className="py-3 font-medium text-left">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 text-sm">
                {filteredDevices.map((dev) => {
                  const isCurrent = dev.deviceId === localDevice.deviceId;
                  const matchingJoinable = activeSessions.find(
                    (s) => s.hostDeviceId === dev.deviceId && s.status !== 'ended',
                  );
                  return (
                    <tr
                      key={dev.deviceId}
                      className="hover:bg-white/[0.03] transition-colors"
                    >
                      <td className="py-3.5 pl-4">
                        <div className="flex items-center gap-2.5">
                          {renderPlatformIcon(dev.platform)}
                          <span className="font-medium text-white">{dev.name}</span>
                          {isCurrent && (
                            <span className="text-xs text-sky-300">· الجهاز الحالي</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 pl-4 text-slate-300 text-xs">
                        {PLATFORM_LABELS[dev.platform]}
                      </td>
                      <td className="py-3.5 pl-4 font-mono-tabular text-xs text-slate-300">
                        {dev.pairingCode}
                      </td>
                      <td className="py-3.5 pl-4 font-mono-tabular text-xs text-slate-400">
                        {dev.screenResolution}
                      </td>
                      <td className="py-3.5 pl-4 text-xs">
                        <span
                          className={
                            dev.status === 'online'
                              ? 'text-emerald-300'
                              : dev.status === 'busy'
                                ? 'text-amber-300'
                                : 'text-slate-400'
                          }
                        >
                          {STATUS_LABELS[dev.status]}
                        </span>
                      </td>
                      <td className="py-3.5 text-left whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {matchingJoinable && !isCurrent && (
                            <button
                              type="button"
                              onClick={() => void onJoinSession(matchingJoinable.sessionId)}
                              className="px-3 py-1.5 rounded-lg bg-sky-400/20 hover:bg-sky-400/30 text-sky-200 text-xs font-medium min-h-[36px] cursor-pointer"
                            >
                              اتصال
                            </button>
                          )}
                          {!isCurrent && (
                            <button
                              type="button"
                              onClick={() => void removeDevice(dev.deviceId)}
                              className="p-2 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors min-h-[36px] min-w-[36px] flex items-center justify-center cursor-pointer"
                              aria-label={`حذف ${dev.name}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
