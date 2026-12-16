import React, { useState } from 'react';
import {
  Bell,
  Check,
  Copy,
  Download,
  KeyRound,
  Megaphone,
  Monitor,
  RefreshCw,
  Send,
  Smartphone,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  APP_VERSION_CODE,
  APP_VERSION_NAME,
  getGithubPagesHost,
  getGithubPagesUrl,
  RELEASE_ADMIN_EMAIL,
} from '../lib/appVersion';
import { FIREBASE_CONFIG_META } from '../lib/firebase';
import { recordObservabilityEvent } from '../lib/observability';
import {
  deleteBroadcastNotification,
  getSavedGithubRepo,
  requestUpdateNotificationPermission,
  saveGithubRepo,
  sendBroadcastNotification,
  triggerNativeApkDownloadAndInstall,
  type AppReleaseInfo,
  type BroadcastNotification,
} from '../lib/updateManager';
import type { PlatformType } from '../types/remote';
import { PWAInstallButton } from './PWAInstallButton';

interface BuildExportViewProps {
  platform: PlatformType;
  latestRelease: AppReleaseInfo | null;
  availableUpdate: AppReleaseInfo | null;
  checkingUpdates: boolean;
  onCheckUpdates: (repoOverride?: string) => Promise<AppReleaseInfo | null>;
  onOpenAndroidPermissions?: () => void;
  broadcasts?: BroadcastNotification[];
}

const KEYSTORE_SETUP_COMMANDS = `# 1. إنشاء مفتاح توقيع دائم مرة واحدة فقط على جهازك (احتفظ بالملف في مكان آمن)
keytool -genkeypair -v -keystore glassdesk-release.keystore \\
  -alias glassdesk -keyalg RSA -keysize 2048 -validity 10000

# 2. تحويل المفتاح إلى Base64 لإضافته في GitHub Secrets
# (على Windows PowerShell):
[Convert]::ToBase64String([IO.File]::ReadAllBytes("glassdesk-release.keystore")) | Set-Clipboard

# (على Linux / macOS):
base64 -w 0 glassdesk-release.keystore

# 3. أضف هذه الأسرار الأربعة في GitHub -> Settings -> Secrets and variables -> Actions:
# ANDROID_KEYSTORE_BASE64   = النص المنسوخ من الخطوة 2
# ANDROID_KEYSTORE_PASSWORD = كلمة مرور ملف keystore
# ANDROID_KEY_ALIAS         = glassdesk
# ANDROID_KEY_PASSWORD      = كلمة مرور المفتاح (نفس كلمة المرور)`;

const CAPACITOR_COMMANDS = `# 1. تثبيت Capacitor ومنصة Android وإضافات المتصفح والربط العميق
npm install
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/app @capacitor/browser

# 2. بناء الواجهة وتوليد مجلد dist
npm run build

# 3. إنشاء مشروع Android Studio ومزامنته وتفعيل رابط العودة glassdesk://auth
npx cap add android
npx cap sync android
node scripts/configure-android-manifest.mjs

# 4. فتح المشروع في Android Studio لبناء ملف APK حقيقي
npx cap open android
# داخل Android Studio: Build -> Build Bundle(s) / APK(s) -> Build APK(s)`;

const ELECTRON_COMMANDS = `# 1. تثبيت Electron و Electron Builder لبناء ملف EXE حقيقي
npm install
npm install -D electron electron-builder

# 2. بناء واجهة الويب أولاً
npm run build

# 3. تجربة تشغيل تطبيق Windows مباشرة
npx electron electron/main.cjs

# 4. تصدير ملف التثبيت GlassDesk-Setup.exe وملف Portable .exe
npx electron-builder --win --config electron-builder.json`;

const CAPACITOR_CONFIG_PREVIEW = `{
  "appId": "com.glassdesk.remote",
  "appName": "GlassDesk",
  "webDir": "dist",
  "server": { "androidScheme": "https", "cleartext": false },
  "android": { "captureInput": true }
}`;

const ELECTRON_BUILDER_PREVIEW = `{
  "appId": "com.glassdesk.remote.desktop",
  "productName": "GlassDesk",
  "asar": true,
  "compression": "normal",
  "directories": { "output": "release" },
  "extraMetadata": { "main": "electron/main.cjs" },
  "win": {
    "requestedExecutionLevel": "asInvoker",
    "target": [{ "target": "nsis", "arch": ["x64"] }],
    "artifactName": "GlassDesk-Setup-\${version}-\${arch}.\${ext}"
  },
  "nsis": { "oneClick": false, "perMachine": false, "allowElevation": false }
}`;

export const BuildExportView: React.FC<BuildExportViewProps> = ({
  platform,
  latestRelease,
  availableUpdate,
  checkingUpdates,
  onCheckUpdates,
  onOpenAndroidPermissions,
  broadcasts = [],
}) => {
  const { user } = useAuth();
  const [target, setTarget] = useState<'android' | 'windows'>('android');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [githubRepo, setGithubRepo] = useState<string>(() => getSavedGithubRepo());
  const [checkMessage, setCheckMessage] = useState<string | null>(null);
  const hasNativeAndroidUpdater =
    typeof window !== 'undefined' && Boolean(window.Capacitor?.Plugins?.GlassDeskUpdater);
  const [notifStatus, setNotifStatus] = useState<string>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  // Admin general broadcast message form state (regular push notifications)
  const isReleaseAdmin = user?.email?.toLowerCase() === RELEASE_ADMIN_EMAIL.toLowerCase();
  const [msgTitle, setMsgTitle] = useState<string>('');
  const [msgBody, setMsgBody] = useState<string>('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  const downloadFile = (fileName: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleCheckNow = async () => {
    setCheckMessage(null);
    const cleanedRepo = saveGithubRepo(githubRepo);
    setGithubRepo(cleanedRepo);
    if (window.Capacitor?.Plugins?.GlassDeskUpdater?.checkNowInBackground) {
      void window.Capacitor.Plugins.GlassDeskUpdater.checkNowInBackground({ force: true }).catch(
        () => {},
      );
    }
    const found = await onCheckUpdates(cleanedRepo);
    if (!found && !availableUpdate) {
      setCheckMessage('لا يوجد إصدار أحدث من نسختك الحالية الآن.');
    } else if (availableUpdate) {
      setCheckMessage(`تم العثور على إصدار أحدث v${availableUpdate.versionName} جاهز للتحميل.`);
    } else if (found) {
      setCheckMessage(`أحدث إصدار منشور على GitHub هو v${found.versionName}.`);
    }
  };

  const handleEnableNotifications = async () => {
    const perm = await requestUpdateNotificationPermission();
    setNotifStatus(perm);
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !isReleaseAdmin) return;
    setSendFeedback(null);
    setSendingMsg(true);
    try {
      await sendBroadcastNotification({
        publisherUid: user.uid,
        title: msgTitle.trim(),
        body: msgBody.trim(),
      });
      setMsgTitle('');
      setMsgBody('');
      setSendFeedback({
        kind: 'ok',
        text: 'تم إرسال الإشعار بنجاح — سيصل لجميع المستخدمين على هواتفهم حتى والتطبيق مغلق.',
      });
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'firestore',
        severity: 'error',
        error: err,
        context: 'sendBroadcastNotification',
      });
      setSendFeedback({
        kind: 'err',
        text: `${sanitized.userMessage} (${sanitized.refCode})`,
      });
    } finally {
      setSendingMsg(false);
    }
  };

  const preferredDownloadUrl = availableUpdate
    ? platform === 'windows' && availableUpdate.exeDownloadUrl
      ? availableUpdate.exeDownloadUrl
      : availableUpdate.apkDownloadUrl || availableUpdate.exeDownloadUrl
    : '';

  return (
    <div className="space-y-6">
      {/* In-Place APK Updates & Automatic Release Notifications Panel */}
      <section className="glass-panel rounded-3xl p-6 md:p-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs text-emerald-300">
              تحديث تلقائي بالكامل بدون أي إرسال يدوي · يعمل حتى والتطبيق مغلق
            </p>
            <h2 className="font-display text-2xl font-bold text-white">
              التحديثات التلقائية والإشعارات الفورية
            </h2>
            <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
              بمجرد رفع أي تحديث جديد على GitHub، ترصده خدمة الإشعارات الفورية تلقائياً وترسل إشعاراً للهواتف حتى والتطبيق مغلق تماماً، ليتحمّل ويُثبّت مباشرة فوق التطبيق بدون حذف بياناتك.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCheckNow()}
              disabled={checkingUpdates}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs min-h-[44px] cursor-pointer disabled:opacity-60 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`} />
              <span>{checkingUpdates ? 'جاري الفحص...' : 'التحقق من التحديثات الآن'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (hasNativeAndroidUpdater && onOpenAndroidPermissions) {
                  onOpenAndroidPermissions();
                } else {
                  void handleEnableNotifications();
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-slate-100 font-semibold text-xs min-h-[44px] cursor-pointer transition-colors"
            >
              <Bell className="w-4 h-4 text-emerald-300" />
              <span>
                {hasNativeAndroidUpdater
                  ? 'أذونات الهاتف والإشعارات بالخلفية'
                  : notifStatus === 'granted'
                    ? 'إشعارات التحديث مفعّلة'
                    : notifStatus === 'denied'
                      ? 'الإشعارات محظورة من المتصفح'
                      : 'تفعيل إشعارات التحديث'}
              </span>
            </button>
          </div>
        </div>

        {/* Version Telemetry Strip (zero pills, hairline divider) */}
        <div className="py-4 border-y border-white/10 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span>
              الإصدار المثبّت حالياً:{' '}
              <strong className="font-mono-tabular text-white">
                v{APP_VERSION_NAME} (Build {APP_VERSION_CODE})
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              أحدث إصدار مرصود:{' '}
              <strong className="font-mono-tabular text-emerald-300">
                {latestRelease
                  ? `v${latestRelease.versionName} (Build ${latestRelease.versionCode})`
                  : `v${APP_VERSION_NAME} (محدّث)`}
              </strong>
            </span>
          </div>

          {availableUpdate && preferredDownloadUrl.startsWith('https://') && (
            hasNativeAndroidUpdater ? (
              <button
                type="button"
                onClick={() =>
                  void triggerNativeApkDownloadAndInstall(
                    preferredDownloadUrl,
                    availableUpdate.versionName,
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[40px] transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>تحميل وتثبيت v{availableUpdate.versionName} الآن</span>
              </button>
            ) : (
              <a
                href={preferredDownloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[40px] transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>تحميل التحديث v{availableUpdate.versionName}</span>
              </a>
            )
          )}
        </div>

        {checkMessage && (
          <p className="text-xs text-sky-200">{checkMessage}</p>
        )}

        {/* GitHub Repo + Signing Key Setup */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <KeyRound className="w-4 h-4 text-emerald-300 shrink-0" />
                <span>مفتاح التوقيع الدائم (مرة واحدة لتحديث الـ APK بدون حذف التطبيق)</span>
              </div>
              <button
                type="button"
                onClick={() => void copyText('keystore-cmd', KEYSTORE_SETUP_COMMANDS)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-100 min-h-[36px] shrink-0 cursor-pointer"
              >
                {copiedId === 'keystore-cmd' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-300" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'keystore-cmd' ? 'تم النسخ' : 'نسخ الأوامر'}</span>
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              نظام أندرويد يسمح بتحديث التطبيق فوق النسخة الموجودة <strong className="text-white">بدون حذفها</strong> بشرطين: توقيع كل إصدار جديد بنفس المفتاح، وزيادة رقم <span className="font-mono-tabular text-sky-300">versionCode</span> تلقائياً. تم تفعيل زيادة الرقم ونشر GitHub Releases تلقائياً؛ أضف مفتاح التوقيع الدائم مرة واحدة في GitHub Secrets ليصبح كل تحديث لاحقاً يُثبّت مباشرة فوق القديم بدون فقدان بيانات.
            </p>
            <pre
              dir="ltr"
              className="rounded-2xl bg-slate-950/75 border border-white/10 p-4 text-xs font-mono-tabular text-emerald-100 overflow-x-auto leading-relaxed"
            >
              {KEYSTORE_SETUP_COMMANDS}
            </pre>
          </div>

          <div className="lg:col-span-5 space-y-5">
            <div className="space-y-2">
              <label
                htmlFor="github-repo-input"
                className="block text-xs font-semibold text-slate-200"
              >
                مستودع GitHub لمتابعة الإصدارات (Releases)
              </label>
              <div className="flex gap-2">
                <input
                  id="github-repo-input"
                  type="text"
                  dir="ltr"
                  value={githubRepo}
                  onChange={(e) => setGithubRepo(e.target.value)}
                  placeholder="username/repository"
                  className="flex-1 rounded-xl bg-white/[0.06] border border-white/15 px-3.5 py-2.5 text-xs font-mono-tabular text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400 min-h-[44px]"
                />
                <button
                  type="button"
                  onClick={() => void handleCheckNow()}
                  className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white min-h-[44px] cursor-pointer whitespace-nowrap"
                >
                  حفظ وفحص
                </button>
              </div>
            </div>

            {isReleaseAdmin && (
              <form
                onSubmit={(e) => void handleSendBroadcast(e)}
                className="pt-5 border-t border-white/10 space-y-3"
              >
                <div className="space-y-0.5">
                  <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Megaphone className="w-4 h-4 text-sky-300 shrink-0" />
                    <span>إرسال إشعار عام للجميع (للمالك فقط)</span>
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    أرسل رسالة أو تنبيهاً عادياً ليصل كإشعار فوري على هواتف جميع المستخدمين حتى والتطبيق مغلق (بينما التحديثات تُرسل تلقائياً من GitHub).
                  </p>
                </div>

                <div className="space-y-1">
                  <label htmlFor="broadcast-title" className="block text-[11px] text-slate-300">
                    عنوان الإشعار
                  </label>
                  <input
                    id="broadcast-title"
                    type="text"
                    required
                    maxLength={100}
                    value={msgTitle}
                    onChange={(e) => setMsgTitle(e.target.value)}
                    placeholder="مثال: تعليمات هامة من إدارة التطبيق"
                    className="w-full rounded-xl bg-white/[0.06] border border-white/15 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400 min-h-[42px]"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="broadcast-body" className="block text-[11px] text-slate-300">
                    نص الرسالة
                  </label>
                  <textarea
                    id="broadcast-body"
                    rows={3}
                    required
                    maxLength={500}
                    value={msgBody}
                    onChange={(e) => setMsgBody(e.target.value)}
                    placeholder="اكتب نص الإشعار الذي سيظهر على شاشة الهاتف..."
                    className="w-full rounded-xl bg-white/[0.06] border border-white/15 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
                  />
                </div>

                <button
                  type="submit"
                  disabled={sendingMsg || !msgTitle.trim() || !msgBody.trim()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[44px] cursor-pointer disabled:opacity-60 transition-colors"
                >
                  <Send className="w-4 h-4" />
                  <span>{sendingMsg ? 'جاري الإرسال...' : 'إرسال الإشعار الآن'}</span>
                </button>

                {sendFeedback && (
                  <p
                    className={`text-xs ${
                      sendFeedback.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {sendFeedback.text}
                  </p>
                )}
              </form>
            )}

            {broadcasts.length > 0 && (
              <div className="pt-5 border-t border-white/10 space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-200">آخر الإشعارات المرسلة</h3>
                <div className="divide-y divide-white/10">
                  {broadcasts.slice(0, 5).map((item) => (
                    <div key={item.broadcastId} className="py-2.5 flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-xs font-semibold text-white truncate">{item.title}</div>
                        <p className="text-[11px] text-slate-300 leading-relaxed">{item.body}</p>
                        <div className="text-[10px] text-slate-400 font-mono-tabular">
                          {new Date(item.createdAtIso).toLocaleString('ar-EG')}
                        </div>
                      </div>
                      {isReleaseAdmin && (
                        <button
                          type="button"
                          onClick={() => void deleteBroadcastNotification(item.broadcastId)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-white/10 shrink-0 cursor-pointer"
                          aria-label="حذف الإشعار"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Native Capacitor & Electron Build Studio */}
      <div className="glass-panel rounded-3xl p-6 md:p-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs text-sky-300">
              ملفات البناء الأصلية مُدرجة وجاهزة داخل هذا المشروع
            </p>
            <h2 className="font-display text-2xl font-bold text-white">
              تصدير تطبيق APK حقيقي (Capacitor) وتطبيق EXE (Electron)
            </h2>
            <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
              هذا المشروع يحتوي بالفعل على إعدادات Capacitor لأندرويد (مع إضافة Kotlin لصلاحية MediaProjection و AccessibilityService وإشعارات التحديث) وإعدادات Electron لويندوز (مع desktopCapturer وحقن الماوس عبر Win32) مرتبطة مباشرة بنفس قاعدة بيانات Firebase.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-2xl bg-white/[0.06] border border-white/10 shrink-0 self-start">
            <button
              type="button"
              onClick={() => setTarget('android')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold min-h-[42px] whitespace-nowrap cursor-pointer transition-colors ${
                target === 'android'
                  ? 'bg-sky-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Smartphone className="w-4 h-4" />
              <span>أندرويد APK (Capacitor)</span>
            </button>
            <button
              type="button"
              onClick={() => setTarget('windows')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold min-h-[42px] whitespace-nowrap cursor-pointer transition-colors ${
                target === 'windows'
                  ? 'bg-sky-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Monitor className="w-4 h-4" />
              <span>ويندوز EXE (Electron)</span>
            </button>
          </div>
        </div>

        {/* Linked Firebase Project Summary */}
        <div className="py-4 border-y border-white/10 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-300">
          <span>
            مشروع Firebase المرتبط:{' '}
            <strong className="font-mono-tabular text-white">{FIREBASE_CONFIG_META.projectId}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            قاعدة Firestore:{' '}
            <strong className="font-mono-tabular text-white">{FIREBASE_CONFIG_META.databaseId}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            حزمة التطبيق: <strong className="font-mono-tabular text-sky-300">com.glassdesk.remote</strong>
          </span>
        </div>

        {target === 'android' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Terminal className="w-4 h-4 text-sky-300" />
                  <span>أوامر بناء ملف APK الحقيقي عبر Capacitor</span>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('cap-cmd', CAPACITOR_COMMANDS)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-100 min-h-[36px] cursor-pointer"
                >
                  {copiedId === 'cap-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-300" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedId === 'cap-cmd' ? 'تم النسخ' : 'نسخ الأوامر'}</span>
                </button>
              </div>
              <pre
                dir="ltr"
                className="rounded-2xl bg-slate-950/75 border border-white/10 p-4 text-xs font-mono-tabular text-sky-100 overflow-x-auto leading-relaxed"
              >
                {CAPACITOR_COMMANDS}
              </pre>

              <div className="space-y-2 pt-2">
                <h3 className="text-sm font-semibold text-white">
                  خطوات تفعيل التحكم الحقيقي أندرويد ← أندرويد في Android Studio
                </h3>
                <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                  <li>
                    انسخ الملف <span className="font-mono-tabular text-sky-300">native/android/GlassDeskRemotePlugin.kt</span> إلى مجلد{' '}
                    <span className="font-mono-tabular">android/app/src/main/java/com/glassdesk/remote/</span>.
                  </li>
                  <li>
                    أضف صلاحيات <span className="font-mono-tabular">FOREGROUND_SERVICE_MEDIA_PROJECTION</span> و{' '}
                    <span className="font-mono-tabular">POST_NOTIFICATIONS</span> وخدمة{' '}
                    <span className="font-mono-tabular">GlassDeskAccessibilityService</span> داخل{' '}
                    <span className="font-mono-tabular">AndroidManifest.xml</span>.
                  </li>
                  <li>
                    أضف بصمة <span className="font-mono-tabular">SHA-1</span> لمفتاح التوقيع الدائم داخل Firebase Console ليعمل تسجيل الدخول بحساب Google بسلاسة داخل الـ APK.
                  </li>
                </ol>
              </div>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white font-mono-tabular">
                  capacitor.config.json
                </span>
                <button
                  type="button"
                  onClick={() => downloadFile('capacitor.config.json', CAPACITOR_CONFIG_PREVIEW)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-white min-h-[36px] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>تنزيل</span>
                </button>
              </div>
              <pre
                dir="ltr"
                className="rounded-2xl bg-slate-950/75 border border-white/10 p-4 text-xs font-mono-tabular text-slate-200 overflow-x-auto leading-relaxed"
              >
                {CAPACITOR_CONFIG_PREVIEW}
              </pre>
              <div className="pt-2 space-y-2 text-xs text-slate-400 leading-relaxed">
                <p>الملفات المضمنة بالفعل في الكود المصدري:</p>
                <p className="font-mono-tabular text-slate-200">
                  capacitor.config.json · native/android/GlassDeskRemotePlugin.kt · src/lib/nativeBridge.ts
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Terminal className="w-4 h-4 text-sky-300" />
                  <span>أوامر بناء ملف EXE حقيقي لويندوز عبر Electron</span>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('elec-cmd', ELECTRON_COMMANDS)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-100 min-h-[36px] cursor-pointer"
                >
                  {copiedId === 'elec-cmd' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-300" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedId === 'elec-cmd' ? 'تم النسخ' : 'نسخ الأوامر'}</span>
                </button>
              </div>
              <pre
                dir="ltr"
                className="rounded-2xl bg-slate-950/75 border border-white/10 p-4 text-xs font-mono-tabular text-sky-100 overflow-x-auto leading-relaxed"
              >
                {ELECTRON_COMMANDS}
              </pre>

              <div className="space-y-3 pt-2">
                <h3 className="text-sm font-semibold text-white">
                  موقع الويب على GitHub Pages وتثبيت تطبيق ويندوز بدون حظر
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  يتم نشر GlassDesk تلقائياً كموقع ويب رسمي على GitHub Pages وتثبيته مباشرة على ويندوز كتطبيق مستقل من متصفح Edge أو Chrome بدون أي حظر من Smart App Control:
                </p>

                <div className="rounded-2xl bg-slate-950/75 border border-sky-400/25 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <a
                    href={getGithubPagesUrl(githubRepo)}
                    target="_blank"
                    rel="noopener noreferrer"
                    dir="ltr"
                    className="text-xs font-mono-tabular text-sky-300 hover:text-sky-200 underline underline-offset-4 break-all"
                  >
                    {getGithubPagesUrl(githubRepo)}
                  </a>
                  <button
                    type="button"
                    onClick={() => void copyText('pages-url', getGithubPagesUrl(githubRepo))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-100 min-h-[36px] shrink-0 cursor-pointer"
                  >
                    {copiedId === 'pages-url' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-300" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedId === 'pages-url' ? 'تم النسخ' : 'نسخ رابط الموقع'}</span>
                  </button>
                </div>

                <div className="pt-1">
                  <PWAInstallButton />
                </div>

                <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                  <li>
                    <strong className="text-emerald-300">تفعيل GitHub Pages (مرة واحدة فقط):</strong> من مستودعك على GitHub ← <span className="font-mono-tabular text-white">Settings → Pages → Source</span> اختر <strong className="text-white">GitHub Actions</strong>.
                  </li>
                  <li>
                    <strong className="text-sky-300">تفعيل تسجيل الدخول بحساب Google على الموقع (مرة واحدة):</strong> أضف النطاق{' '}
                    <button
                      type="button"
                      onClick={() => void copyText('pages-host', getGithubPagesHost(githubRepo))}
                      dir="ltr"
                      className="font-mono-tabular text-emerald-300 underline underline-offset-2 cursor-pointer"
                    >
                      {getGithubPagesHost(githubRepo)}
                    </button>{' '}
                    {copiedId === 'pages-host' ? '(تم النسخ!) ' : ''}داخل Firebase Console ← Authentication ← Settings ← Authorized domains.
                  </li>
                  <li>
                    <strong className="text-white">التثبيت على ويندوز:</strong> افتح رابط الموقع في Edge أو Chrome واضغط <strong className="text-white">«تثبيت على ويندوز»</strong> ليُثبّت التطبيق بأيقونة مستقلة على سطح المكتب مع مشاركة الشاشة ونقل الملفات وتطبيق الأندرويد.
                  </li>
                </ol>
              </div>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white font-mono-tabular">
                  electron-builder.json
                </span>
                <button
                  type="button"
                  onClick={() => downloadFile('electron-builder.json', ELECTRON_BUILDER_PREVIEW)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-white min-h-[36px] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>تنزيل</span>
                </button>
              </div>
              <pre
                dir="ltr"
                className="rounded-2xl bg-slate-950/75 border border-white/10 p-4 text-xs font-mono-tabular text-slate-200 overflow-x-auto leading-relaxed"
              >
                {ELECTRON_BUILDER_PREVIEW}
              </pre>
              <div className="pt-2 space-y-2 text-xs text-slate-400 leading-relaxed">
                <p>الملفات المضمنة بالفعل في الكود المصدري:</p>
                <p className="font-mono-tabular text-slate-200">
                  electron/main.cjs · electron/preload.cjs · electron-builder.json
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
