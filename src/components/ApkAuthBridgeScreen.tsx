import React, { useCallback, useEffect, useState } from 'react';
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import { ArrowLeft, Check, CheckCircle2, Copy, ExternalLink, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import {
  buildApkDeepLink,
  encodeManualAuthCode,
} from '../lib/apkAuthBridge';
import { recordObservabilityEvent } from '../lib/observability';

/**
 * Browser-side Google Sign-In handoff screen opened by the GlassDesk Android APK
 * via Chrome Custom Tabs (`/?apk_auth=1&state=...`).
 * Completes Google authentication inside the real browser and returns the signed
 * Google OAuth token directly to the APK via `glassdesk://auth#...`.
 */
export const ApkAuthBridgeScreen: React.FC = () => {
  const [stateParam] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('state') || '';
    } catch {
      return '';
    }
  });
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deepLinkUrl, setDeepLinkUrl] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState<string | null>(null);
  const [signedEmail, setSignedEmail] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const completeHandoff = useCallback(
    (idToken: string, accessToken: string, email: string | null) => {
      const link = buildApkDeepLink({
        idToken,
        accessToken,
        state: stateParam,
      });
      const code = encodeManualAuthCode({
        idToken,
        accessToken,
        state: stateParam,
      });
      setDeepLinkUrl(link);
      setManualCode(code);
      setSignedEmail(email);

      // Immediately launch the GlassDesk Android APK via custom URL scheme
      window.location.href = link;
    },
    [stateParam],
  );

  // Catch result if browser used redirect fallback
  useEffect(() => {
    let mounted = true;
    void getRedirectResult(auth)
      .then((result) => {
        if (!mounted || !result) return;
        const cred = GoogleAuthProvider.credentialFromResult(result);
        if (cred?.idToken || cred?.accessToken) {
          completeHandoff(cred.idToken || '', cred.accessToken || '', result.user.email);
        }
      })
      .catch(() => {
        // Ignore empty redirect state
      });
    return () => {
      mounted = false;
    };
  }, [completeHandoff]);

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const result = await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      if (!cred?.idToken && !cred?.accessToken) {
        throw new Error('لم يتم استلام رمز مصادقة Google من المتصفح.');
      }
      completeHandoff(cred.idToken || '', cred.accessToken || '', result.user.email);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/popup-blocked') {
        try {
          await signInWithRedirect(auth, googleProvider, browserPopupRedirectResolver);
          return;
        } catch (redirErr) {
          const sanitized = recordObservabilityEvent({
            source: 'auth',
            severity: 'warn',
            error: redirErr,
            context: 'apkBridgeRedirectFallback',
          });
          setErrorMsg(`${sanitized.userMessage} (${sanitized.refCode})`);
        }
      } else {
        const sanitized = recordObservabilityEvent({
          source: 'auth',
          severity: 'warn',
          error: err,
          context: 'apkBridgePopup',
        });
        setErrorMsg(`${sanitized.userMessage} (${sanitized.refCode})`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCode = async () => {
    if (!manualCode) return;
    try {
      await navigator.clipboard.writeText(manualCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div dir="rtl" className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md glass-panel rounded-3xl p-8 space-y-6">
        <div className="space-y-2 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-sky-400/15 border border-sky-400/30 text-sky-300 mx-auto">
            {deepLinkUrl ? <CheckCircle2 className="w-6 h-6 text-emerald-300" /> : <ShieldCheck className="w-6 h-6" />}
          </div>
          <h1 className="font-display text-2xl font-bold text-white">
            {deepLinkUrl ? 'تم توثيق حساب Google بنجاح' : 'إكمال الدخول لتطبيق GlassDesk'}
          </h1>
          <p className="text-xs text-slate-300 leading-relaxed">
            {deepLinkUrl
              ? `جاري إعادتك تلقائياً إلى تطبيق GlassDesk بحساب ${signedEmail || 'Google'}. إذا لم يفتح التطبيق تلقائياً اضغط الزر أدناه.`
              : 'سجّل الدخول بحساب Google هنا عبر المتصفح الآمن ليتم إعادتك فوراً إلى تطبيق GlassDesk على هاتفك بدون أي أخطاء.'}
          </p>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-2xl bg-rose-500/15 border border-rose-400/30 px-4 py-3 text-xs text-rose-200 leading-relaxed"
          >
            {errorMsg}
          </div>
        )}

        {!deepLinkUrl ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGoogleSignIn()}
            className="w-full min-h-[52px] px-5 py-3 rounded-2xl bg-white hover:bg-slate-100 active:scale-[0.99] text-slate-950 font-semibold text-sm flex items-center justify-center gap-3 transition-all disabled:opacity-60 cursor-pointer"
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
            <span>{busy ? 'جاري تسجيل الدخول...' : 'المتابعة بحساب Google'}</span>
            <ArrowLeft className="w-4 h-4 shrink-0" />
          </button>
        ) : (
          <div className="space-y-3">
            <a
              href={deepLinkUrl}
              className="w-full min-h-[52px] px-5 py-3 rounded-2xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 transition-colors"
            >
              <ExternalLink className="w-4 h-4 shrink-0" />
              <span>فتح تطبيق GlassDesk وإكمال الدخول</span>
            </a>

            {manualCode && (
              <div className="pt-3 border-t border-white/10 space-y-2">
                <p className="text-[11px] text-slate-400 text-center">
                  في حال لم يفتح التطبيق تلقائياً، انسخ رمز الربط السريع والصقه داخل التطبيق:
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopyCode()}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white flex items-center justify-center gap-2 cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-4 h-4 text-emerald-300" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                  <span>{copied ? 'تم نسخ رمز الربط السريع' : 'نسخ رمز الربط السريع'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
