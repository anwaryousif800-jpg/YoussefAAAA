import React, { useState } from 'react';
import { Check, Copy, Download, Monitor, Smartphone, Terminal } from 'lucide-react';
import { FIREBASE_CONFIG_META } from '../lib/firebase';

const CAPACITOR_COMMANDS = `# 1. تثبيت Capacitor ومنصة Android داخل مجلد المشروع
npm install
npm install @capacitor/core @capacitor/cli @capacitor/android

# 2. بناء الواجهة وتوليد مجلد dist
npm run build

# 3. إنشاء مشروع Android Studio الحقيقي ومزامنته
npx cap add android
npx cap sync android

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

const CAPACITOR_CONFIG_PREVIEW = `const config = {
  appId: 'com.glassdesk.remote',
  appName: 'GlassDesk',
  webDir: 'dist',
  server: { androidScheme: 'https', cleartext: false },
  android: { captureInput: true }
};
export default config;`;

const ELECTRON_BUILDER_PREVIEW = `{
  "appId": "com.glassdesk.remote.desktop",
  "productName": "GlassDesk",
  "directories": { "output": "release" },
  "extraMetadata": { "main": "electron/main.cjs" },
  "win": {
    "target": ["nsis", "portable"],
    "artifactName": "GlassDesk-\${version}-\${arch}.\${ext}"
  }
}`;

export const BuildExportView: React.FC = () => {
  const [target, setTarget] = useState<'android' | 'windows'>('android');
  const [copiedId, setCopiedId] = useState<string | null>(null);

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

  return (
    <div className="space-y-6">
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
              هذا المشروع يحتوي بالفعل على إعدادات Capacitor لأندرويد (مع إضافة Kotlin لصلاحية MediaProjection و AccessibilityService) وإعدادات Electron لويندوز (مع desktopCapturer وحقن الماوس عبر Win32) مرتبطة مباشرة بنفس قاعدة بيانات Firebase.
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
                    أضف صلاحيات <span className="font-mono-tabular">FOREGROUND_SERVICE_MEDIA_PROJECTION</span> وخدمة{' '}
                    <span className="font-mono-tabular">GlassDeskAccessibilityService</span> داخل{' '}
                    <span className="font-mono-tabular">AndroidManifest.xml</span> للسماح باللمس عن بُعد على شاشة الأندرويد.
                  </li>
                  <li>
                    أضف بصمة <span className="font-mono-tabular">SHA-1</span> لجهازك في إعدادات تطبيق Android داخل Firebase Console ليعمل تسجيل الدخول بحساب Google بسلاسة داخل الـ APK.
                  </li>
                </ol>
              </div>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-white font-mono-tabular">
                  capacitor.config.ts
                </span>
                <button
                  type="button"
                  onClick={() => downloadFile('capacitor.config.ts', CAPACITOR_CONFIG_PREVIEW)}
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
                <p>
                  الملفات المضمنة بالفعل في الكود المصدري:
                </p>
                <p className="font-mono-tabular text-slate-200">
                  capacitor.config.ts · native/android/GlassDeskRemotePlugin.kt · src/lib/nativeBridge.ts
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

              <div className="space-y-2 pt-2">
                <h3 className="text-sm font-semibold text-white">
                  ماذا يوفّر ملف GlassDesk.exe على ويندوز؟
                </h3>
                <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                  <li>
                    التقاط كامل لشاشة سطح المكتب عبر <span className="font-mono-tabular text-sky-300">Electron desktopCapturer</span> بدون قيود المتصفح.
                  </li>
                  <li>
                    تنفيذ حقيقي لحركة الماوس والنقر (يسار ويمين) على نظام Windows مباشرة عند التحكم من هاتفك الأندرويد عبر <span className="font-mono-tabular">electron/main.cjs</span>.
                  </li>
                  <li>
                    حفظ فوري للملفات المستلمة من هاتفك مباشرة داخل مجلد <span className="font-mono-tabular">Downloads</span> على الكمبيوتر.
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
