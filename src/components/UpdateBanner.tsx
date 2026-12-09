import React from 'react';
import { Download, Sparkles, X } from 'lucide-react';
import { APP_VERSION_NAME } from '../lib/appVersion';
import type { AppReleaseInfo } from '../lib/updateManager';
import type { PlatformType } from '../types/remote';

interface UpdateBannerProps {
  release: AppReleaseInfo;
  platform: PlatformType;
  onDismiss: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({ release, platform, onDismiss }) => {
  const downloadHref =
    platform === 'windows' && release.exeDownloadUrl
      ? release.exeDownloadUrl
      : release.apkDownloadUrl || release.exeDownloadUrl;

  const isSafeHttps = downloadHref.startsWith('https://');

  return (
    <div
      role="status"
      className="glass-panel rounded-2xl border-emerald-400/35 bg-emerald-500/10 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2 text-sm font-semibold text-white flex-wrap">
          <Sparkles className="w-4 h-4 text-emerald-300 shrink-0" />
          <span>يتوفر تحديث جديد لـ GlassDesk</span>
          <span className="font-mono-tabular text-xs text-emerald-300">
            v{APP_VERSION_NAME} ← v{release.versionName}
          </span>
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">
          {release.releaseNotes || 'نسخة أحدث متاحة الآن — قم بتحميلها وتثبيتها مباشرة فوق التطبيق بدون حذف بياناتك.'}
        </p>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {isSafeHttps && (
          <a
            href={downloadHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs min-h-[40px] whitespace-nowrap transition-colors"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>تحميل وتحديث الآن</span>
          </a>
        )}
        <button
          type="button"
          onClick={onDismiss}
          className="p-2 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 min-h-[40px] min-w-[40px] flex items-center justify-center cursor-pointer"
          aria-label="إخفاء تنبيه التحديث"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
