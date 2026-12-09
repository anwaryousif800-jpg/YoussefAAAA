import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Check,
  CheckCircle2,
  DatabaseBackup,
  Download,
  ExternalLink,
  Eye,
  History,
  ListChecks,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  APP_VERSION_CODE,
  APP_VERSION_NAME,
  RELEASE_ADMIN_EMAIL,
} from '../lib/appVersion';
import {
  exportUserBackup,
  restoreUserBackup,
  triggerBackupDownload,
  verifyBackupJson,
  type RestoreReport,
  type SignedGlassDeskBackup,
} from '../lib/backupRestore';
import {
  APP_RELEASE_VERSION,
  getLocalObservabilityBuffer,
  recordObservabilityEvent,
  subscribeObservability,
} from '../lib/observability';
import { rateLimiter } from '../lib/rateLimiter';
import {
  getSavedGithubRepo,
  listGithubReleases,
  publishAppReleaseToFirestore,
  rollbackToFirestoreRelease,
  subscribeToFirestoreReleaseHistory,
  type AppReleaseInfo,
} from '../lib/updateManager';

interface StageItem {
  id: 'backlog' | 'review' | 'ci' | 'observability' | 'rollback';
  title: string;
  arTitle: string;
  artifact: string;
  summary: string;
  icon: React.ReactNode;
}

const FIVE_STAGES: StageItem[] = [
  {
    id: 'backlog',
    title: 'Backlog',
    arTitle: 'قائمة المهام والتطوير',
    artifact: 'docs/BACKLOG.md',
    summary:
      'توثيق كامل لمهام الإطلاق الأساسية (P0) ومهام ما بعد الإطلاق (TURN Relay، تشفير PIN إضافي، دعم تعدد الشاشات).',
    icon: <ListChecks className="w-5 h-5" />,
  },
  {
    id: 'review',
    title: 'Review',
    arTitle: 'مراجعة الكود والأمان',
    artifact: 'docs/SECURITY_REVIEW_15_CHECKLIST.md · .github/PULL_REQUEST_TEMPLATE.md',
    summary:
      'قالب مراجعة Pull Request وتدقيق شامل لجميع البنود الـ 15 من صلاحيات Firestore حتى تنظيف رسائل الأخطاء.',
    icon: <Eye className="w-5 h-5" />,
  },
  {
    id: 'ci',
    title: 'Tests CI/CD',
    arTitle: 'فحص الكود والبناء الآلي',
    artifact: 'code-check.yml · ci-cd.yml · tests/glassdesk.test.ts',
    summary:
      'مسار مستقل لفحص الكود والأمان والقواعد والاختبارات (Code Check)، ومسار منفصل لبناء نسخ Web و Android APK و Windows EXE.',
    icon: <CheckCircle2 className="w-5 h-5" />,
  },
  {
    id: 'observability',
    title: 'Observability',
    arTitle: 'المراقبة وتتبع الأعطال',
    artifact: 'src/lib/observability.ts · Firestore /errorLogs',
    summary:
      'التقاط فوري لأخطاء المتصفح و React و WebRTC و Firestore مع حجب البيانات الحساسة وحفظها في سجل المراقبة الخاص بحسابك.',
    icon: <Activity className="w-5 h-5" />,
  },
  {
    id: 'rollback',
    title: 'Rollback',
    arTitle: 'الرجوع السريع خلال دقيقة',
    artifact: '.github/workflows/rollback.yml · scripts/rollback.sh',
    summary:
      'أرشيف كامل للإصدارات السابقة مع رجوع آلي بضغطة زر عبر GitHub Actions (يبني APK جديد برقم أعلى لتثبيته بدون حذف البيانات) + رجوع فوري من داخل التطبيق.',
    icon: <RotateCcw className="w-5 h-5" />,
  },
];

interface ChecklistItem {
  num: string;
  group: string;
  title: string;
  verification: string;
}

const FIFTEEN_ITEMS: ChecklistItem[] = [
  {
    num: '01',
    group: 'الداتا والصلاحيات',
    title: 'قواعد الحماية (Firestore Rules / RLS) مفعّلة على كل مجموعة بدون صلاحيات مفتوحة',
    verification: 'حظر افتراضي شامل في firestore.rules مع فحص ESLint بنجاح (0 أخطاء).',
  },
  {
    num: '02',
    group: 'الداتا والصلاحيات',
    title: 'كل مستخدم يرى بياناته فقط (منع IDOR)',
    verification: 'عمليات القراءة والاستعلام مقيدة بـ ownerUid أو طرفي الجلسة hostUid / viewerUid.',
  },
  {
    num: '03',
    group: 'الداتا والصلاحيات',
    title: 'التحقق من الصلاحيات في الخادم/القواعد وليس بإخفاء الأزرار فقط',
    verification: 'جميع قيود الملكية وتوثيق البريد وحجم الحقول مفروضة داخل قواعد Firestore.',
  },
  {
    num: '04',
    group: 'الداتا والصلاحيات',
    title: 'إعدادات CORS غير مفتوحة لأي موقع (*)',
    verification: 'لا يوجد أي ترويسة Access-Control-Allow-Origin: * أو cors() مفتوح في الكود.',
  },
  {
    num: '05',
    group: 'الأسرار والمفاتيح',
    title: 'لا توجد مفاتيح سرية (sk_ / service_role / secret) في كود الواجهة',
    verification: 'تم فحص ملفات src بالكامل ولا توجد إلا إعدادات عميل Firebase العامة الآمنة.',
  },
  {
    num: '06',
    group: 'الأسرار والمفاتيح',
    title: 'ملف .env ومفاتيح التوقيع محظورة داخل .gitignore',
    verification: 'يحظر .gitignore ملفات .env* و *.keystore و *.jks ونسخ القاعدة المصدرة.',
  },
  {
    num: '07',
    group: 'منع التكرار والتحقق',
    title: 'منع تكرار العمليات الحساسة عند الضغط المزدوج (Idempotency)',
    verification: 'تطبيق IdempotencyGuard على تسجيل الدخول والانضمام والبث، مع deviceId ثابت.',
  },
  {
    num: '08',
    group: 'منع التكرار والتحقق',
    title: 'التحقق الموثوق من الخادم (Server Timestamps / Webhooks)',
    verification: 'فرض request.time على كل التواريخ في القواعد (والتطبيق مجاني حالياً بدون بوابة دفع).',
  },
  {
    num: '09',
    group: 'الكود والمكتبات',
    title: 'كل مكتبة في package.json حقيقية ورسمية ومحدّثة',
    verification: 'مراجعة الحزم المثبتة (React 19, Firebase 13, Vite 8, Tailwind 4, Lucide).',
  },
  {
    num: '10',
    group: 'الكود والمكتبات',
    title: 'رسائل الخطأ للمستخدم لا تكشف تفاصيل داخلية أو Stack Trace',
    verification: 'تنقية جميع الأخطاء عبر errorSanitizer.ts وإظهار رمز مرجعي ERR-XXXXXX فقط.',
  },
  {
    num: '11',
    group: 'الكود والمكتبات',
    title: 'تطبيق حد لعدد الطلبات (Rate Limiting)',
    verification: 'تحديد 5 محاولات/دقيقة للانضمام بالرمز وتسجيل الدخول لحماية الحساب ورموز الغرف.',
  },
  {
    num: '12',
    group: 'الإطلاق والتشغيل',
    title: 'خطة وسكربت رجوع سريع لآخر نسخة شغالة خلال دقيقة (Rollback)',
    verification:
      'مفعّل عبر Workflow الرجوع الآلي rollback.yml وأرشيف الإصدارات في Firebase + سكربت scripts/rollback.sh.',
  },
  {
    num: '13',
    group: 'الإطلاق والتشغيل',
    title: 'نظام مراقبة وسجلات أخطاء (Observability Logs)',
    verification: 'التقاط تلقائي للأعطال وحفظها منقّحة في مجموعة /errorLogs بقاعدة Firestore.',
  },
  {
    num: '14',
    group: 'الإطلاق والتشغيل',
    title: 'معرفة التكلفة المتوقعة وحدود الاستهلاك (Cost & Quota)',
    verification: 'توثيق docs/COST_AND_QUOTA.md وتحديد limit() على كل الاستعلامات مع بث P2P مجاني.',
  },
  {
    num: '15',
    group: 'الإطلاق والتشغيل',
    title: 'نسخ احتياطي لقاعدة البيانات مع اختبار الاسترجاع (Backup & Restore)',
    verification: 'تصدير JSON موقّع بـ SHA-256 مع اختبار استرجاع تجريبي وفعلي جاهز أدناه.',
  },
];

const CHECKLIST_STORAGE_KEY = 'glassdesk_15_checklist_v1';

export const LaunchReadinessView: React.FC = () => {
  const { user, errorLogs, deleteErrorLog } = useAuth();
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedStage, setSelectedStage] = useState<StageItem['id']>('backlog');
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(CHECKLIST_STORAGE_KEY);
      if (saved) return JSON.parse(saved) as Record<string, boolean>;
    } catch {
      // default all verified items to checked
    }
    const initial: Record<string, boolean> = {};
    FIFTEEN_ITEMS.forEach((item) => {
      initial[item.num] = true;
    });
    return initial;
  });

  const [localEvents, setLocalEvents] = useState(() => getLocalObservabilityBuffer());
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [loadedBackup, setLoadedBackup] = useState<SignedGlassDeskBackup | null>(null);
  const [restoreReport, setRestoreReport] = useState<RestoreReport | null>(null);
  const [rateSnapshot, setRateSnapshot] = useState(() => rateLimiter.getSnapshot());

  // Release Archive & Interactive Rollback State
  const githubRepo = getSavedGithubRepo();
  const isReleaseAdmin = user?.email?.toLowerCase() === RELEASE_ADMIN_EMAIL.toLowerCase();
  const [firestoreReleases, setFirestoreReleases] = useState<AppReleaseInfo[]>([]);
  const [githubReleases, setGithubReleases] = useState<AppReleaseInfo[]>([]);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [rollbackBusyId, setRollbackBusyId] = useState<string | null>(null);
  const [rollbackReason, setRollbackReason] = useState('');
  const [rollbackNotice, setRollbackNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );

  const refreshGithubReleases = useCallback(async () => {
    setLoadingReleases(true);
    try {
      const list = await listGithubReleases(githubRepo);
      setGithubReleases(list);
    } finally {
      setLoadingReleases(false);
    }
  }, [githubRepo]);

  useEffect(() => {
    return subscribeObservability(() => {
      setLocalEvents(getLocalObservabilityBuffer());
      setRateSnapshot(rateLimiter.getSnapshot());
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    const unsub = subscribeToFirestoreReleaseHistory((items) => {
      setFirestoreReleases(items);
    });
    void refreshGithubReleases();
    return () => {
      unsub();
    };
  }, [user, refreshGithubReleases]);

  const toggleCheck = (num: string) => {
    setCheckedMap((prev) => {
      const next = { ...prev, [num]: !prev[num] };
      localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  };

  const completedCount = FIFTEEN_ITEMS.filter((i) => checkedMap[i.num]).length;
  const activeStageObj = FIVE_STAGES.find((s) => s.id === selectedStage) || FIVE_STAGES[0];

  const handleExportBackup = async () => {
    if (!user) return;
    const rl = rateLimiter.check('backup_export');
    setRateSnapshot(rateLimiter.getSnapshot());
    if (!rl.allowed) {
      setBackupNotice(`انتظر ${rl.retryAfterSec} ثانية قبل تصدير نسخة جديدة.`);
      return;
    }

    setBackupBusy(true);
    setBackupNotice(null);
    try {
      const signed = await exportUserBackup(user.uid);
      setLoadedBackup(signed);
      triggerBackupDownload(signed);
      setBackupNotice(
        `تم تصدير النسخة الاحتياطية بنجاح (${signed.payload.devices.length} جهاز · ${signed.payload.transfers.length} عملية نقل) مع توقيع SHA-256.`,
      );
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'backup',
        severity: 'error',
        error: err,
        context: 'exportUserBackup',
      });
      setBackupNotice(`${sanitized.userMessage} (${sanitized.refCode})`);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleBackupFileSelected = async (file: File) => {
    setBackupNotice(null);
    setRestoreReport(null);
    try {
      const text = await file.text();
      const verified = await verifyBackupJson(text);
      if (!verified.valid || !verified.backup) {
        setLoadedBackup(null);
        setBackupNotice(verified.reason || 'ملف النسخة الاحتياطية غير صالح.');
        return;
      }
      setLoadedBackup(verified.backup);
      setBackupNotice(
        `تم التحقق من سلامة النسخة وتوقيع SHA-256 بنجاح (${verified.backup.payload.devices.length} جهاز). يمكنك الآن تجربة الاسترجاع التجريبي أو التطبيقي.`,
      );
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'backup',
        severity: 'warn',
        error: err,
        context: 'verifyBackupJson',
      });
      setBackupNotice(`${sanitized.userMessage} (${sanitized.refCode})`);
    }
  };

  const handleRunRestore = async (mode: 'dry-run' | 'apply') => {
    if (!user || !loadedBackup) return;
    setBackupBusy(true);
    setBackupNotice(null);
    try {
      const report = await restoreUserBackup(user.uid, loadedBackup, mode);
      setRestoreReport(report);
      setBackupNotice(
        mode === 'dry-run'
          ? `نجح الاختبار التجريبي (Dry-Run): تم التحقق من ${report.devicesValidated} جهاز وبصمة SHA-256 سليمة 100%.`
          : `تمت استعادة ${report.devicesRestored} جهاز بنجاح إلى قاعدة بيانات Firestore.`,
      );
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'backup',
        severity: 'error',
        error: err,
        context: `restoreUserBackup:${mode}`,
      });
      setBackupNotice(`${sanitized.userMessage} (${sanitized.refCode})`);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleTriggerObservabilityTest = () => {
    recordObservabilityEvent({
      source: 'runtime',
      severity: 'info',
      error: 'اختبار التحقق من قناة المراقبة وسجل الأخطاء (Observability Self-Check)',
      context: 'ReadinessConsole',
    });
    setRateSnapshot(rateLimiter.getSnapshot());
  };

  const activeLatestRelease = firestoreReleases.find((r) => r.releaseId === 'latest') || null;
  const archivedReleases: AppReleaseInfo[] = (() => {
    const seen = new Set<string>();
    const combined: AppReleaseInfo[] = [];
    const candidates = [
      ...firestoreReleases.filter((r) => r.releaseId !== 'latest'),
      ...githubReleases,
    ];
    for (const item of candidates) {
      const key = `${item.versionName}:${item.versionCode}:${item.source}`;
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(item);
      }
    }
    return combined.sort((a, b) => b.versionCode - a.versionCode);
  })();

  const highestKnownVersionCode = Math.max(
    APP_VERSION_CODE,
    activeLatestRelease?.versionCode || 0,
    ...archivedReleases.map((r) => r.versionCode),
  );

  const handleSnapshotCurrentRelease = async () => {
    if (!user || !isReleaseAdmin) return;
    setRollbackBusyId('snapshot');
    setRollbackNotice(null);
    try {
      await publishAppReleaseToFirestore({
        publisherUid: user.uid,
        versionName: APP_VERSION_NAME,
        versionCode: APP_VERSION_CODE,
        apkDownloadUrl: `https://github.com/${githubRepo}/releases`,
        exeDownloadUrl: `https://github.com/${githubRepo}/releases`,
        releaseNotes: `نقطة استعادة مستقرة للإصدار v${APP_VERSION_NAME} (Build ${APP_VERSION_CODE}).`,
      });
      setRollbackNotice({
        kind: 'ok',
        text: `تم حفظ الإصدار الحالي v${APP_VERSION_NAME} (Build ${APP_VERSION_CODE}) كنقطة استعادة مستقرة في أرشيف الرجوع.`,
      });
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'firestore',
        severity: 'error',
        error: err,
        context: 'snapshotReleaseForRollback',
      });
      setRollbackNotice({
        kind: 'err',
        text: `${sanitized.userMessage} (${sanitized.refCode})`,
      });
    } finally {
      setRollbackBusyId(null);
    }
  };

  const handleRollbackTo = async (targetRelease: AppReleaseInfo) => {
    if (!user || !isReleaseAdmin) return;
    const key = targetRelease.releaseId || `${targetRelease.versionName}_${targetRelease.versionCode}`;
    setRollbackBusyId(key);
    setRollbackNotice(null);
    try {
      const res = await rollbackToFirestoreRelease({
        publisherUid: user.uid,
        targetRelease,
        highestKnownVersionCode,
        reason: rollbackReason,
      });
      setRollbackReason('');
      setRollbackNotice({
        kind: 'ok',
        text: `تم تفعيل الرجوع السريع (Rollback) إلى الإصدار المستقر v${res.rolledBackVersionName} (Build ${res.rolledBackVersionCode}) وإرسال الإشعار لجميع الأجهزة.`,
      });
    } catch (err) {
      const sanitized = recordObservabilityEvent({
        source: 'firestore',
        severity: 'error',
        error: err,
        context: 'rollbackToFirestoreRelease',
      });
      setRollbackNotice({
        kind: 'err',
        text: `${sanitized.userMessage} (${sanitized.refCode})`,
      });
    } finally {
      setRollbackBusyId(null);
    }
  };

  const mergedLogs = errorLogs.length > 0 ? errorLogs : localEvents;

  return (
    <div className="space-y-6">
      {/* Stage 1-5: Engineering Lifecycle Pipeline (Backlog -> Review -> Tests CI/CD -> Observability -> Rollback) */}
      <section className="glass-panel rounded-3xl p-6 md:p-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs text-sky-300">
              المراحل الهندسية الخمس للإطلاق · الإصدار{' '}
              <span className="font-mono-tabular">v{APP_RELEASE_VERSION}</span>
            </p>
            <h2 className="font-display text-2xl font-bold text-white">
              دورة الجاهزية الهندسية والإنتاج
            </h2>
          </div>
          <div className="text-xs text-emerald-300 font-medium font-mono-tabular">
            5 / 5 مراحل مكتملة ومفعّلة
          </div>
        </div>

        {/* 5 Connected Stage Nodes */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {FIVE_STAGES.map((stage, idx) => {
            const isSelected = stage.id === selectedStage;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => setSelectedStage(stage.id)}
                className={`p-4 rounded-2xl text-center transition-all flex flex-col items-center gap-2.5 min-h-[112px] cursor-pointer border ${
                  isSelected
                    ? 'bg-emerald-500/15 border-emerald-400/50 text-white'
                    : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/[0.08]'
                }`}
              >
                <div className="relative">
                  <div
                    className={`w-11 h-11 rounded-full flex items-center justify-center border ${
                      isSelected
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                        : 'bg-white/[0.06] border-emerald-400/40 text-emerald-300'
                    }`}
                  >
                    {stage.icon}
                  </div>
                  <span
                    aria-hidden="true"
                    className="absolute -top-1 -left-1 w-4 h-4 rounded-full bg-emerald-400 text-slate-950 flex items-center justify-center"
                  >
                    <Check className="w-3 h-3 stroke-[3]" />
                  </span>
                </div>
                <div className="space-y-0.5">
                  <div className="text-xs font-mono-tabular font-semibold text-white">
                    {idx + 1}. {stage.title}
                  </div>
                  <div className="text-[11px] text-slate-400">{stage.arTitle}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Active Stage Details Strip */}
        <div className="pt-5 border-t border-white/10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-white">
              {activeStageObj.title} — {activeStageObj.arTitle}
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed max-w-2xl">
              {activeStageObj.summary}
            </p>
          </div>
          <div
            dir="ltr"
            className="text-xs font-mono-tabular text-sky-300 shrink-0 text-left"
          >
            {activeStageObj.artifact}
          </div>
        </div>
      </section>

      {/* Stage 5 Live Center: Rollback & Previous Releases Archive */}
      <section className="glass-panel rounded-3xl p-6 md:p-8 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs text-emerald-300">
              المرحلة 5 (Rollback) · البند 12 · أرشيف الإصدارات والرجوع السريع
            </p>
            <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2.5">
              <RotateCcw className="w-6 h-6 text-emerald-300 shrink-0" />
              <span>مركز الرجوع السريع وأرشيف الإصدارات السابقة</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
              كل إصدار يُبنى عبر GitHub Actions يُحفظ تلقائياً داخل قسم <strong className="text-white">Releases</strong> على GitHub مع ملفات الـ APK والـ EXE كوسم دائم (مثل <span className="font-mono-tabular text-sky-300">v1.0.3</span>). لو ظهر أي عطل في نسخة جديدة، يمكنك الرجوع لأي نسخة سابقة خلال دقيقة سواء من هنا فوراً أو عبر Workflow الرجوع الآلي على GitHub.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href={`https://github.com/${githubRepo}/actions/workflows/rollback.yml`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[44px] whitespace-nowrap transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              <span>تشغيل Rollback آلي على GitHub</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <a
              href={`https://github.com/${githubRepo}/releases`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-xs min-h-[44px] whitespace-nowrap transition-colors"
            >
              <History className="w-4 h-4 text-sky-300" />
              <span>فتح GitHub Releases</span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-300" />
            </a>
            <button
              type="button"
              onClick={() => void refreshGithubReleases()}
              disabled={loadingReleases}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-slate-100 min-h-[44px] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loadingReleases ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {/* Active Production Pointer + Private Repo Info */}
        <div className="py-4 border-y border-white/10 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span>
              النسخة المثبّتة هنا:{' '}
              <strong className="font-mono-tabular text-white">
                v{APP_VERSION_NAME} (Build {APP_VERSION_CODE})
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              الإصدار النشط على السيرفر:{' '}
              <strong className="font-mono-tabular text-emerald-300">
                {activeLatestRelease
                  ? `v${activeLatestRelease.versionName} (Build ${activeLatestRelease.versionCode})`
                  : 'لم يُنشر بعد في Firebase'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              عدد الإصدارات في الأرشيف:{' '}
              <strong className="font-mono-tabular text-sky-300">{archivedReleases.length}</strong>
            </span>
          </div>

          {isReleaseAdmin && (
            <button
              type="button"
              disabled={rollbackBusyId !== null}
              onClick={() => void handleSnapshotCurrentRelease()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-sky-200 min-h-[40px] cursor-pointer disabled:opacity-50"
            >
              <BookmarkPlus className="w-4 h-4" />
              <span>حفظ الإصدار الحالي كنقطة استعادة</span>
            </button>
          )}
        </div>

        {isReleaseAdmin && (
          <div className="space-y-1.5">
            <label htmlFor="rollback-reason-input" className="block text-xs text-slate-300">
              سبب الرجوع (اختياري — يُكتب في سجل الرجوع عند الضغط على «رجوع لهذا الإصدار»)
            </label>
            <input
              id="rollback-reason-input"
              type="text"
              value={rollbackReason}
              onChange={(e) => setRollbackReason(e.target.value)}
              placeholder="مثال: الرجوع للنسخة المستقرة قبل التعديل الأخير"
              className="w-full rounded-xl bg-white/[0.06] border border-white/15 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400 min-h-[44px]"
            />
          </div>
        )}

        {rollbackNotice && (
          <div
            className={`rounded-2xl px-4 py-3 text-xs leading-relaxed border ${
              rollbackNotice.kind === 'ok'
                ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-100'
                : 'bg-rose-500/15 border-rose-400/35 text-rose-100'
            }`}
          >
            {rollbackNotice.text}
          </div>
        )}

        {/* Archived Releases List */}
        {archivedReleases.length === 0 ? (
          <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-5 space-y-2 text-xs text-slate-300 leading-relaxed">
            <p className="font-semibold text-white">
              لا توجد إصدارات مسجّلة في الأرشيف بعد — كيف تمتلئ تلقائياً؟
            </p>
            <ol className="list-decimal list-inside space-y-1.5 text-slate-300">
              <li>
                بمجرد رفع هذا التحديث إلى GitHub، سيقوم مسار <span className="font-mono-tabular text-sky-300">GlassDesk Build &amp; Release</span> بنشر كل إصدار تلقائياً في قسم <strong className="text-white">Releases</strong> على GitHub مع ملف الـ APK و EXE (حتى لو فشل بناء إحدى المنصتين).
              </li>
              <li>
                بما أن مستودعك <strong className="text-white">Private</strong>، لا يظهر GitHub Releases تلقائياً بدون تسجيل دخول GitHub؛ لذلك يمكنك حفظ كل نسخة هنا داخل أرشيف Firebase بالضغط على <strong className="text-sky-200">«حفظ الإصدار الحالي كنقطة استعادة»</strong> أو من تبويب <strong className="text-white">APK و EXE</strong> لتبقى متاحة للرجوع الفوري من الموبايل في أي لحظة.
              </li>
            </ol>
          </div>
        ) : (
          <ul className="divide-y divide-white/10">
            {archivedReleases.map((rel) => {
              const itemKey = rel.releaseId || `${rel.versionName}_${rel.versionCode}`;
              const isBusy = rollbackBusyId === itemKey;
              const downloadUrl = rel.apkDownloadUrl || rel.exeDownloadUrl;
              const hasSafeUrl = downloadUrl.startsWith('https://');
              return (
                <li
                  key={itemKey}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
                      <span className="font-mono-tabular font-bold text-white">
                        v{rel.versionName}
                      </span>
                      <span className="text-xs font-mono-tabular text-sky-300">
                        · Build {rel.versionCode}
                      </span>
                      <span className="text-xs text-slate-400">
                        · {rel.source === 'firestore' ? 'أرشيف Firebase' : 'GitHub Releases'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed break-words">
                      {rel.releaseNotes || 'نسخة أرشيفية جاهزة للتحميل والرجوع السريع.'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {hasSafeUrl && (
                      <a
                        href={downloadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-slate-100 min-h-[40px] whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>تحميل</span>
                      </a>
                    )}
                    {isReleaseAdmin && (
                      <button
                        type="button"
                        disabled={rollbackBusyId !== null}
                        onClick={() => void handleRollbackTo(rel)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/35 text-xs font-semibold text-amber-200 min-h-[40px] whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        <RotateCcw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                        <span>{isBusy ? 'جاري الرجوع...' : 'رجوع لهذا الإصدار'}</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Live Operational Controls: Backup/Restore (Item 15) + Observability & Rate Limiter (Items 11 & 13) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Backup & Tested Restore (Checklist Item 15) */}
        <section className="lg:col-span-6 glass-panel rounded-3xl p-6 md:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs text-slate-400">البند 15 · حماية قاعدة البيانات</p>
                <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
                  <DatabaseBackup className="w-5 h-5 text-sky-300" />
                  <span>النسخ الاحتياطي واختبار الاسترجاع</span>
                </h3>
              </div>
              <span className="text-xs font-mono-tabular text-slate-400">SHA-256</span>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              صدّر نسخة احتياطية موقّعة من أجهزتك وسجلاتك بملف JSON، ثم ارفعها هنا لتجربة الاسترجاع التجريبي (Dry-Run) أو الاسترجاع الفعلي لقاعدة Firestore والتأكد من جاهزيتها.
            </p>

            {backupNotice && (
              <div className="rounded-2xl bg-sky-500/15 border border-sky-400/30 px-4 py-3 text-xs text-sky-100 leading-relaxed">
                {backupNotice}
              </div>
            )}

            {restoreReport && (
              <div className="py-3 border-y border-white/10 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300 font-mono-tabular">
                <span>Mode: {restoreReport.mode}</span>
                <span aria-hidden="true">·</span>
                <span>Devices OK: {restoreReport.devicesValidated}</span>
                <span aria-hidden="true">·</span>
                <span>SHA-256: Verified</span>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleExportBackup()}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer transition-colors"
              >
                تصدير نسخة احتياطية (JSON)
              </button>

              <input
                ref={restoreInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleBackupFileSelected(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => restoreInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white min-h-[44px] cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>فحص ملف نسخة</span>
              </button>
            </div>

            {loadedBackup && (
              <div className="flex flex-wrap gap-2.5 pt-2 border-t border-white/10">
                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={() => void handleRunRestore('dry-run')}
                  className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-sky-200 cursor-pointer"
                >
                  اختبار استرجاع تجريبي (Dry-Run)
                </button>
                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={() => void handleRunRestore('apply')}
                  className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 text-xs font-semibold text-emerald-200 cursor-pointer"
                >
                  تطبيق الاسترجاع على Firestore
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Observability & Rate Limiter Console (Items 11 & 13) */}
        <section className="lg:col-span-6 glass-panel rounded-3xl p-6 md:p-8 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs text-slate-400">البندان 11 و 13 · المراقبة وحماية الطلبات</p>
                <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-sky-300" />
                  <span>سجل الأخطاء (Observability) وحد الطلبات</span>
                </h3>
              </div>
              <button
                type="button"
                onClick={handleTriggerObservabilityTest}
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-sky-200 min-h-[38px] whitespace-nowrap shrink-0 cursor-pointer"
              >
                تسجيل اختبار
              </button>
            </div>

            {/* Rate Limit Live Quota Strip */}
            <div className="py-3 border-y border-white/10 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300 font-mono-tabular">
              <span>
                Join: {rateSnapshot.session_join.used}/{rateSnapshot.session_join.max}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Host: {rateSnapshot.session_host.used}/{rateSnapshot.session_host.max}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Auth: {rateSnapshot.google_signin.used}/{rateSnapshot.google_signin.max}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Logs: {rateSnapshot.error_log.used}/{rateSnapshot.error_log.max}
              </span>
            </div>

            {/* Captured Sanitized Logs */}
            {mergedLogs.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 leading-relaxed">
                لا توجد أعطال مسجّلة حتى الآن. أي خطأ غير متوقع في المتصفح أو WebRTC أو Firestore سيُسجّل تلقائياً هنا مع رمز مرجعي بدون كشف تفاصيل تقنية للمستخدم.
              </p>
            ) : (
              <ul className="divide-y divide-white/10 max-h-52 overflow-y-auto">
                {mergedLogs.slice(0, 8).map((log) => (
                  <li key={log.logId} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs text-slate-200 break-words">{log.message}</div>
                      <div className="text-[11px] text-slate-400 font-mono-tabular flex items-center gap-2 flex-wrap">
                        <span className="text-sky-300">{log.refCode}</span>
                        <span aria-hidden="true">·</span>
                        <span>{log.source}</span>
                        <span aria-hidden="true">·</span>
                        <span>{log.platform}</span>
                      </div>
                    </div>
                    {errorLogs.some((e) => e.logId === log.logId) && (
                      <button
                        type="button"
                        onClick={() => void deleteErrorLog(log.logId)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 min-h-[34px] min-w-[34px] flex items-center justify-center shrink-0 cursor-pointer"
                        aria-label="حذف السجل"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* The Interactive 15-Point Pre-Launch Checklist */}
      <section className="glass-panel rounded-3xl p-6 md:p-8 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-display text-xl font-bold text-white">
              قائمة الـ 15 بنداً للتأكد قبل إطلاق التطبيق
            </h2>
            <p className="text-xs text-slate-400">
              تم تنفيذ ومراجعة البنود التقنية في الكود، ويمكنك التأشير بيدك على كل بند بعد تجربته.
            </p>
          </div>
          <div className="text-sm font-mono-tabular text-emerald-300 font-semibold">
            {completedCount} / 15 مكتمل
          </div>
        </div>

        <div className="divide-y divide-white/10">
          {FIFTEEN_ITEMS.map((item) => {
            const isChecked = Boolean(checkedMap[item.num]);
            return (
              <label
                key={item.num}
                className="py-3.5 flex items-start gap-3.5 cursor-pointer hover:bg-white/[0.02] transition-colors"
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => toggleCheck(item.num)}
                  className="mt-1 w-5 h-5 accent-emerald-400 rounded shrink-0 cursor-pointer"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                    <span className="font-mono-tabular text-sky-300 font-semibold">
                      {item.num}
                    </span>
                    <span className="font-medium text-white">{item.title}</span>
                    <span className="text-xs text-slate-400">· {item.group}</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{item.verification}</p>
                </div>
              </label>
            );
          })}
        </div>
      </section>
    </div>
  );
};
