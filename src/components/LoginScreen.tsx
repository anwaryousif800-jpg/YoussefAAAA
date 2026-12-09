import React, { useEffect, useRef, useState } from 'react';
import { MonitorSmartphone, FolderSync, ShieldCheck, PackageCheck, ArrowLeft } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { GOOGLE_OAUTH_CLIENT_ID } from '../lib/firebase';
import { loadGoogleIdentityScript } from '../lib/googleIdentity';

export const LoginScreen: React.FC = () => {
  const { signInWithGoogle, signInWithGoogleIdToken, authLoading, authError } = useAuth();
  const gsiContainerRef = useRef<HTMLDivElement | null>(null);
  const [gsiReady, setGsiReady] = useState(false);

  useEffect(() => {
    if (!GOOGLE_OAUTH_CLIENT_ID) return;
    let active = true;

    void loadGoogleIdentityScript().then((googleId) => {
      if (!active || !googleId || !gsiContainerRef.current) return;
      try {
        googleId.initialize({
          client_id: GOOGLE_OAUTH_CLIENT_ID,
          callback: (response) => {
            if (response.credential) {
              void signInWithGoogleIdToken(response.credential);
            }
          },
          ux_mode: 'popup',
          context: 'signin',
          auto_select: false,
          itp_support: true,
        });

        gsiContainerRef.current.innerHTML = '';
        const containerWidth = Math.min(
          360,
          Math.max(240, gsiContainerRef.current.clientWidth || 320),
        );
        googleId.renderButton(gsiContainerRef.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'continue_with',
          shape: 'pill',
          width: containerWidth,
          locale: 'ar',
        });
        setGsiReady(true);
      } catch {
        setGsiReady(false);
      }
    });

    return () => {
      active = false;
    };
  }, [signInWithGoogleIdToken]);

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

            {/* Primary Direct Google Identity Button (works cleanly on Samsung Browser & Mobile without sessionStorage handler errors) */}
            {GOOGLE_OAUTH_CLIENT_ID && (
              <div className="flex flex-col items-center gap-2">
                <div
                  ref={gsiContainerRef}
                  className="w-full flex justify-center min-h-[44px]"
                />
              </div>
            )}

            {gsiReady && (
              <div className="flex items-center gap-3 text-xs text-slate-400">
                <span className="h-px flex-1 bg-white/10" />
                <span>أو عبر نافذة المتصفح المباشرة</span>
                <span className="h-px flex-1 bg-white/10" />
              </div>
            )}

            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={authLoading}
              className={`w-full min-h-[50px] px-5 py-3 rounded-2xl font-semibold text-sm flex items-center justify-center gap-3 transition-all disabled:opacity-60 cursor-pointer ${
                gsiReady
                  ? 'bg-white/10 hover:bg-white/15 border border-white/15 text-white'
                  : 'bg-white hover:bg-slate-100 active:scale-[0.99] text-slate-950'
              }`}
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
              <span>
                {authLoading
                  ? 'جاري تسجيل الدخول...'
                  : gsiReady
                    ? 'تسجيل الدخول السريع (نافذة Firebase)'
                    : 'المتابعة بحساب Google'}
              </span>
              <ArrowLeft className="w-4 h-4 shrink-0" />
            </button>

            <p className="text-xs text-slate-400 text-center leading-relaxed">
              تُحفظ بيانات أجهزتك وجلساتك بشكل آمن في Firestore ولا يمكن لأي مستخدم آخر الاطلاع عليها.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
