import React, { useState } from 'react';
import {
  MonitorSmartphone,
  FolderSync,
  ShieldCheck,
  PackageCheck,
  ArrowLeft,
  KeyRound,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { isCapacitorNativeApp } from '../lib/apkAuthBridge';
import { PWAInstallButton } from './PWAInstallButton';

export const LoginScreen: React.FC = () => {
  const { signInWithGoogle, completeManualApkAuthCode, authLoading, authError } = useAuth();
  const isNativeApk = isCapacitorNativeApp();
  const [showManualPaste, setShowManualPaste] = useState(false);
  const [manualCodeInput, setManualCodeInput] = useState('');

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCodeInput.trim()) return;
    await completeManualApkAuthCode(manualCodeInput);
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10 relative">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Main Editorial & Capabilities Column */}
        <div className="lg:col-span-7 glass-panel rounded-3xl p-8 md:p-10 flex flex-col justify-between gap-8">
          <div className="space-y-5">
            <div className="text-sm text-sky-300 font-medium">
              التحكم عن بُعد ونقل الملفات · Android و Windows
            </div>
            <h1 className="font-display text-3xl md:text-5xl font-bold text-white leading-[1.2] text-balance">
              تحكّم في أجهزتك واسحب ملفاتك بواجهة زجاجية فائقة السرعة
            </h1>
            <p className="text-base text-slate-300 leading-relaxed max-w-xl">
              شاهد شاشة هاتفك الأندرويد أو جهاز الكمبيوتر بنظام ويندوز وتحكم بها مباشرة من هاتفك، مع نقل وسحب الملفات بين الأجهزة بـ WebRTC ومزامنة فورية عبر Firebase.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-6 border-t border-white/10">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5 text-white font-semibold text-sm">
                <MonitorSmartphone className="w-4 h-4 text-sky-300 shrink-0" />
                <span>أندرويد إلى أندرويد وويندوز</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                بث حي للشاشة مع تحكم باللمس أو لوحة التتبع الافتراضية وأزرار اختصار النظام.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5 text-white font-semibold text-sm">
                <FolderSync className="w-4 h-4 text-sky-300 shrink-0" />
                <span>سحب وإرسال الملفات مباشرة</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                قناة نقل مباشرة مشفّرة بين الأجهزة بدون رفع لخوادم خارجية مع سجل محفوظ في Firestore.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5 text-white font-semibold text-sm">
                <ShieldCheck className="w-4 h-4 text-sky-300 shrink-0" />
                <span>مصادقة Google عبر Firebase</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                اربط كل أجهزتك بحساب جوجل واحد لتظهر تلقائياً وتتصل بها بضغطة واحدة.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-2.5 text-white font-semibold text-sm">
                <PackageCheck className="w-4 h-4 text-sky-300 shrink-0" />
                <span>جاهز لبناء APK و EXE حقيقيين</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                يتضمن إعدادات Capacitor لأندرويد مع MediaProjection وملفات Electron لويندوز.
              </p>
            </div>
          </div>
        </div>

        {/* Google Auth Glass Column */}
        <div className="lg:col-span-5 glass-panel rounded-3xl p-8 md:p-10 flex flex-col justify-between gap-8">
          <div className="space-y-3">
            <div className="font-display text-2xl font-bold text-white tracking-tight">
              GlassDesk
            </div>
            <h2 className="font-display text-xl font-semibold text-white">
              تسجيل الدخول للبدء
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              سجّل دخولك بحساب Google لتسجيل هذا الجهاز تلقائياً في قاعدة بيانات Firebase والبدء بالتحكم أو مشاركة الشاشة.
            </p>
          </div>

          <div className="space-y-4">
            {authError && (
              <div
                role="alert"
                className="rounded-2xl bg-rose-500/15 border border-rose-400/25 px-4 py-3 text-xs text-rose-200 leading-relaxed"
              >
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={authLoading}
              className="w-full min-h-[54px] px-5 py-3 rounded-2xl bg-white hover:bg-slate-100 active:scale-[0.99] text-slate-950 font-semibold text-sm flex items-center justify-center gap-3 transition-all disabled:opacity-60 cursor-pointer"
            >
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                />
                <path
                  fill="#34A853"
                  d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
                />
                <path
                  fill="#EA4335"
                  d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                />
              </svg>
              <span>{authLoading ? 'جاري تسجيل الدخول...' : 'المتابعة بحساب Google'}</span>
              <ArrowLeft className="w-4 h-4 shrink-0" />
            </button>

            {isNativeApk && (
              <div className="space-y-3 pt-2 border-t border-white/10">
                <p className="text-[11px] text-slate-300 leading-relaxed text-center">
                  سيفتح متصفح هاتفك الآمن لتوثيق حساب Google ثم يعود تلقائياً إلى التطبيق بدون أخطاء.
                </p>

                <button
                  type="button"
                  onClick={() => setShowManualPaste((prev) => !prev)}
                  className="w-full py-2 text-xs text-sky-300 hover:text-sky-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{showManualPaste ? 'إخفاء إدخال رمز الربط' : 'لدي رمز ربط سريع من المتصفح'}</span>
                </button>

                {showManualPaste && (
                  <form onSubmit={(e) => void handleManualSubmit(e)} className="space-y-2">
                    <input
                      type="text"
                      dir="ltr"
                      value={manualCodeInput}
                      onChange={(e) => setManualCodeInput(e.target.value)}
                      placeholder="GD-..."
                      className="w-full rounded-xl bg-white/[0.06] border border-white/15 px-3.5 py-2.5 text-xs font-mono-tabular text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400 min-h-[44px]"
                    />
                    <button
                      type="submit"
                      disabled={authLoading || !manualCodeInput.trim()}
                      className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      إكمال الدخول برمز الربط
                    </button>
                  </form>
                )}
              </div>
            )}

            {!isNativeApk && (
              <div className="pt-1 flex justify-center">
                <PWAInstallButton />
              </div>
            )}

            <p className="text-xs text-slate-400 text-center leading-relaxed">
              تُحفظ بيانات أجهزتك وجلساتك بشكل آمن في Firestore ولا يمكن لأي مستخدم آخر الاطلاع عليها.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
