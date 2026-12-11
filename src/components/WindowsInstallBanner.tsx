import React, { useState } from 'react';
import { MonitorDown, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

const DISMISS_KEY = 'glassdesk_win_install_banner_dismissed_v1';

export const WindowsInstallBanner: React.FC = () => {
  const { isInstallable, isInstalled, isNativeWrapper, install } = usePWAInstall();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const params = new URLSearchParams(window.location.search);
    if (params.get('install') === 'windows') return false;
    return localStorage.getItem(DISMISS_KEY) === '1';
  });

  if (typeof window === 'undefined') return null;
  const isWindowsBrowser = /windows/i.test(navigator.userAgent);
  const explicitPrompt = new URLSearchParams(window.location.search).get('install') === 'windows';

  if (isInstalled || isNativeWrapper || dismissed || (!isWindowsBrowser && !explicitPrompt)) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // ignore
    }
  };

  return (
    <div
      role="region"
      aria-label="تثبيت تطبيق ويندوز"
      className="glass-panel rounded-2xl border-sky-400/35 bg-sky-500/10 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <MonitorDown className="w-4 h-4 text-sky-300 shrink-0" />
          <span>ثبّت GlassDesk كتطبيق ويندوز رسمي (بدون حظر Smart App Control)</span>
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">
          {isInstallable
            ? 'اضغط زر التثبيت الآن ليظهر GlassDesk بأيقونة مستقلة على سطح المكتب وقائمة ابدأ وبدون أي حظر من ويندوز 11.'
            : 'اضغط أيقونة التثبيت (+) في شريط عنوان المتصفح (Edge أو Chrome) ← «تثبيت» ليصبح GlassDesk تطبيقاً مستقلاً على ويندوز بدون حظر.'}
        </p>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {isInstallable && (
          <button
            type="button"
            onClick={() => void install()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[42px] whitespace-nowrap cursor-pointer transition-colors"
          >
            <MonitorDown className="w-4 h-4 shrink-0" />
            <span>تثبيت على ويندوز الآن</span>
          </button>
        )}
        <button
          type="button"
          onClick={handleDismiss}
          className="p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 min-h-[42px] min-w-[42px] flex items-center justify-center cursor-pointer"
          aria-label="إغلاق"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
