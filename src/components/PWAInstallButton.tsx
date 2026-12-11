import React, { useState } from 'react';
import { MonitorDown } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isNativeWrapper, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled || isNativeWrapper) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[40px] whitespace-nowrap cursor-pointer transition-colors'
            : 'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[44px] whitespace-nowrap cursor-pointer transition-colors'
        }
      >
        <MonitorDown className="w-4 h-4 shrink-0" />
        <span>{compact ? 'تثبيت على ويندوز' : 'تثبيت GlassDesk كتطبيق سطح مكتب (بدون حظر)'}</span>
      </button>
    );
  }

  if (compact) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-400/15 hover:bg-emerald-400/25 border border-emerald-400/30 text-emerald-200 font-semibold text-xs min-h-[44px] whitespace-nowrap cursor-pointer transition-colors"
      >
        <MonitorDown className="w-4 h-4 shrink-0" />
        <span>طريقة التثبيت على ويندوز 11 بدون حظر Smart App Control</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md glass-panel rounded-3xl p-6 space-y-4 text-right"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display text-lg font-bold text-white">
              {isIOS
                ? 'تثبيت GlassDesk على iPhone / iPad'
                : 'تثبيت GlassDesk كتطبيق ويندوز بدون حظر Smart App Control'}
            </h3>
            {isIOS ? (
              <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                <li>اضغط على زر المشاركة (Share) في متصفح Safari.</li>
                <li>اختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).</li>
              </ol>
            ) : (
              <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                <li>افتح رابط GlassDesk في متصفح Microsoft Edge أو Google Chrome على ويندوز.</li>
                <li>
                  اضغط على أيقونة <strong className="text-white">التثبيت (+)</strong> في شريط العنوان أعلى اليمين (أو القائمة ⋯ ← التطبيقات ← تثبيت هذا الموقع كتطبيق).
                </li>
                <li>
                  سيُثبّت GlassDesk بأيقونة مستقلة على سطح المكتب وشريط المهام وبدون أي حظر من «التحكم الذكي في التطبيقات».
                </li>
              </ol>
            )}
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white min-h-[42px] cursor-pointer"
            >
              حسناً
            </button>
          </div>
        </div>
      )}
    </>
  );
};
