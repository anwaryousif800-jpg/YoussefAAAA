import React, { useCallback, useEffect, useState } from 'react';
import { BatteryCharging, Bell, CheckCircle2, MousePointer2, PackageCheck, ShieldCheck, X } from 'lucide-react';

interface PermissionsState {
  notificationsGranted: boolean;
  installPackagesGranted: boolean;
  batteryOptimizationIgnored: boolean;
  accessibilityEnabled: boolean;
}

interface AndroidPermissionsModalProps {
  open: boolean;
  onClose: () => void;
}

export const ANDROID_PERMISSIONS_ONBOARDING_KEY = 'glassdesk_android_perms_onboarded_v1';

export const AndroidPermissionsModal: React.FC<AndroidPermissionsModalProps> = ({
  open,
  onClose,
}) => {
  const [status, setStatus] = useState<PermissionsState>({
    notificationsGranted: false,
    installPackagesGranted: false,
    batteryOptimizationIgnored: false,
    accessibilityEnabled: false,
  });

  const refreshStatus = useCallback(async () => {
    const plugin = window.Capacitor?.Plugins?.GlassDeskUpdater;
    const remotePlugin = window.Capacitor?.Plugins?.GlassDeskRemote;
    try {
      let accEnabled = false;
      if (remotePlugin?.getControlStatus) {
        const ctrl = await remotePlugin.getControlStatus().catch(() => ({ accessibilityEnabled: false }));
        accEnabled = Boolean(ctrl?.accessibilityEnabled);
      }
      if (!plugin?.getPermissionsStatus) {
        setStatus((prev) => ({ ...prev, accessibilityEnabled: accEnabled }));
        return;
      }
      const res = await plugin.getPermissionsStatus();
      const notifGranted = Boolean(res.notificationsGranted);
      setStatus({
        notificationsGranted: notifGranted,
        installPackagesGranted: Boolean(res.installPackagesGranted),
        batteryOptimizationIgnored: Boolean(res.batteryOptimizationIgnored),
        accessibilityEnabled: accEnabled,
      });
      if (notifGranted) {
        void plugin.startRealtimeNotifications?.().catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshStatus();

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshStatus();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [open, refreshStatus]);

  if (!open) return null;

  const allGranted =
    status.notificationsGranted &&
    status.installPackagesGranted &&
    status.batteryOptimizationIgnored &&
    status.accessibilityEnabled;

  const handleRequestNotifications = async () => {
    await window.Capacitor?.Plugins?.GlassDeskUpdater?.requestNotificationPermission?.();
    window.setTimeout(() => void refreshStatus(), 600);
  };

  const handleRequestInstall = async () => {
    await window.Capacitor?.Plugins?.GlassDeskUpdater?.requestInstallPermission?.();
  };

  const handleRequestBattery = async () => {
    await window.Capacitor?.Plugins?.GlassDeskUpdater?.requestBatteryOptimizationExemption?.();
  };

  const handleRequestAccessibility = async () => {
    await window.Capacitor?.Plugins?.GlassDeskRemote?.requestAccessibilityPermission?.();
  };

  const handleFinish = () => {
    try {
      localStorage.setItem(ANDROID_PERMISSIONS_ONBOARDING_KEY, '1');
    } catch {
      // ignore
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="android-perms-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md"
    >
      <div className="w-full max-w-lg glass-panel rounded-3xl p-6 md:p-8 space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <p className="text-xs text-emerald-300 font-medium">
              إعداد الهاتف لأول مرة · التحديث التلقائي والإشعارات
            </p>
            <h2
              id="android-perms-title"
              className="font-display text-xl font-bold text-white flex items-center gap-2"
            >
              <ShieldCheck className="w-5 h-5 text-sky-300 shrink-0" />
              <span>تفعيل الأذونات المطلوبة لعمل التطبيق</span>
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              فعّل هذه الأذونات مرة واحدة فقط لتصلك إشعارات التحديثات الجديدة حتى والتطبيق مغلق، ويبدأ تحميل وتثبيت التحديث تلقائياً بضغطة واحدة بدون حذف بياناتك.
            </p>
          </div>
          <button
            type="button"
            onClick={handleFinish}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="divide-y divide-white/10">
          {/* 1. Notifications */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <Bell className="w-5 h-5 text-sky-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-white">إذن الإشعارات</div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  لوصول إشعار فوري على هاتفك عند رفع أي تحديث جديد على GitHub حتى والتطبيق مقفول.
                </p>
              </div>
            </div>
            {status.notificationsGranted ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 shrink-0">
                <CheckCircle2 className="w-4 h-4" />
                <span>مفعّل</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestNotifications()}
                className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs min-h-[42px] shrink-0 cursor-pointer"
              >
                تفعيل
              </button>
            )}
          </div>

          {/* 2. Install Unknown Apps */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <PackageCheck className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-white">إذن تثبيت التحديثات المباشر</div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  يسمح للتطبيق بفتح شاشة تحديث الـ APK تلقائياً فور اكتمال التحميل بدون حذف بياناتك.
                </p>
              </div>
            </div>
            {status.installPackagesGranted ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 shrink-0">
                <CheckCircle2 className="w-4 h-4" />
                <span>مفعّل</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestInstall()}
                className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs min-h-[42px] shrink-0 cursor-pointer"
              >
                سماح
              </button>
            )}
          </div>

          {/* 3. Background Battery Optimization */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <BatteryCharging className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-white">
                  العمل في الخلفية بدون تقييد البطارية
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  يمنع هواتف سامسونج وأندرويد من إيقاف فحص التحديثات التلقائي عندما يكون التطبيق مغلقاً.
                </p>
              </div>
            </div>
            {status.batteryOptimizationIgnored ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 shrink-0">
                <CheckCircle2 className="w-4 h-4" />
                <span>مفعّل</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestBattery()}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-xs min-h-[42px] shrink-0 cursor-pointer"
              >
                تفعيل
              </button>
            )}
          </div>

          {/* 4. System-wide Remote Control (AccessibilityService) */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <MousePointer2 className="w-5 h-5 text-sky-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-white">
                  إذن التحكم الكامل في نظام الهاتف (إمكانية الوصول)
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  يتيح للأجهزة الأخرى اللمس والتمرير والكتابة والتنقل داخل جميع تطبيقات الهاتف مثل AnyDesk.
                </p>
              </div>
            </div>
            {status.accessibilityEnabled ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 shrink-0">
                <CheckCircle2 className="w-4 h-4" />
                <span>مفعّل</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestAccessibility()}
                className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs min-h-[42px] shrink-0 cursor-pointer"
              >
                تفعيل
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={handleFinish}
            className={`w-full min-h-[46px] px-5 py-2.5 rounded-2xl font-bold text-xs cursor-pointer transition-colors ${
              allGranted
                ? 'bg-emerald-400 hover:bg-emerald-300 text-slate-950'
                : 'bg-white/10 hover:bg-white/15 text-white'
            }`}
          >
            {allGranted ? 'ممتاز — جميع الأذونات مفعّلة، ابدأ الاستخدام' : 'متابعة إلى التطبيق'}
          </button>
        </div>
      </div>
    </div>
  );
};
