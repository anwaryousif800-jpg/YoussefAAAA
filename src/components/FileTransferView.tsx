import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  FileUp,
  FolderPlus,
  Search,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { ActiveFileTransfer, SharedFileItem } from '../types/remote';

interface FileTransferViewProps {
  sessionConnected: boolean;
  peerDeviceName: string;
  localSharedFiles: SharedFileItem[];
  remoteSharedFiles: SharedFileItem[];
  activeTransfers: ActiveFileTransfer[];
  onSelectLocalSharedFiles: (files: File[]) => void;
  onPushFile: (file: File) => Promise<void>;
  onPullRemoteFile: (fileId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export const FileTransferView: React.FC<FileTransferViewProps> = ({
  sessionConnected,
  peerDeviceName,
  localSharedFiles,
  remoteSharedFiles,
  activeTransfers,
  onSelectLocalSharedFiles,
  onPushFile,
  onPullRemoteFile,
}) => {
  const { transfers, transfersLoading, deleteTransferLog } = useAuth();
  const pushInputRef = useRef<HTMLInputElement | null>(null);
  const shareInputRef = useRef<HTMLInputElement | null>(null);

  const [directionFilter, setDirectionFilter] = useState<'all' | 'sent' | 'received'>('all');
  const [search, setSearch] = useState('');
  const [dragActive, setDragActive] = useState(false);

  const filteredTransfers = useMemo(() => {
    return transfers.filter((t) => {
      if (directionFilter !== 'all' && t.direction !== directionFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          t.fileName.toLowerCase().includes(q) || t.peerDeviceName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [transfers, directionFilter, search]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (!sessionConnected) return;
    const files = Array.from(e.dataTransfer.files || []);
    files.forEach((f) => void onPushFile(f));
  };

  return (
    <div className="space-y-6">
      {/* Top 2-Column P2P Send & Remote Pull Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Send / Drop Zone */}
        <section className="lg:col-span-6 glass-panel rounded-3xl p-6 md:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-2">
            <p className="text-xs text-slate-400">
              نقل P2P مباشر عبر WebRTC DataChannel · بدون حد تخزين سحابي
            </p>
            <h2 className="font-display text-xl font-bold text-white">إرسال ملف للجهاز المتصل</h2>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`rounded-2xl border border-dashed p-8 text-center transition-colors space-y-4 ${
              dragActive
                ? 'border-sky-400 bg-sky-400/10'
                : 'border-white/20 bg-white/[0.03]'
            }`}
          >
            <FileUp className="w-8 h-8 text-sky-300 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-white">
                {sessionConnected
                  ? `اسحب الملفات هنا للإرسال إلى ${peerDeviceName}`
                  : 'اتصل بجهاز أولاً لتفعيل الإرسال المباشر'}
              </p>
              <p className="text-xs text-slate-400">
                يدعم الصور والفيديوهات والمستندات والملفات المضغوطة بسرعة الشبكة المحلية أو الإنترنت.
              </p>
            </div>
            <input
              ref={pushInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const list = Array.from(e.target.files || []);
                list.forEach((f) => void onPushFile(f));
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={!sessionConnected}
              onClick={() => pushInputRef.current?.click()}
              className="px-5 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-40 text-slate-950 font-semibold text-xs min-h-[44px] cursor-pointer"
            >
              اختيار ملفات للإرسال
            </button>
          </div>

          {/* Live Transfer Bars */}
          {activeTransfers.length > 0 && (
            <div className="space-y-3 pt-4 border-t border-white/10">
              <h3 className="text-xs font-semibold text-white">حالة النقل الحالية</h3>
              {activeTransfers.slice(0, 4).map((tx) => {
                const pct =
                  tx.fileSize > 0
                    ? Math.min(100, Math.round((tx.transferredBytes / tx.fileSize) * 100))
                    : 100;
                return (
                  <div key={tx.transferId} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="text-slate-200 truncate">{tx.fileName}</span>
                      <span className="font-mono-tabular text-sky-300 shrink-0">
                        {pct}% · {formatBytes(tx.speedBytesPerSec)}/s
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          tx.status === 'completed' ? 'bg-emerald-400' : 'bg-sky-400'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Remote Pull Folder & Local Share Folder */}
        <section className="lg:col-span-6 glass-panel rounded-3xl p-6 md:p-8 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs text-slate-400">تصفح وسحب الملفات عن بُعد</p>
                <h2 className="font-display text-xl font-bold text-white">مجلد السحب المشترك</h2>
              </div>
              <input
                ref={shareInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files || []);
                  if (list.length > 0) onSelectLocalSharedFiles(list);
                }}
              />
              <button
                type="button"
                onClick={() => shareInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-medium text-white min-h-[42px] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderPlus className="w-4 h-4 text-sky-300" />
                <span>إتاحة ملفات من جهازي</span>
              </button>
            </div>

            {/* Remote Device Files to Pull */}
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-300">
                ملفات متاحة للسحب من {sessionConnected ? peerDeviceName : 'الجهاز البعيد'}
              </div>
              {remoteSharedFiles.length === 0 ? (
                <p className="text-xs text-slate-400 py-3">
                  عند اتصال جهازين، اختر ملفات عبر «إتاحة ملفات من جهازي» على الويندوز أو الأندرويد لتظهر هنا ويمكنك سحب أي ملف منها بضغطة واحدة.
                </p>
              ) : (
                <ul className="divide-y divide-white/10 max-h-44 overflow-y-auto">
                  {remoteSharedFiles.map((file) => (
                    <li
                      key={file.id}
                      className="py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm text-white truncate">{file.name}</div>
                        <div className="font-mono-tabular text-xs text-slate-400">
                          {formatBytes(file.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onPullRemoteFile(file.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-400/20 hover:bg-sky-400 hover:text-slate-950 text-sky-200 text-xs font-semibold transition-colors min-h-[38px] shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>سحب الملف</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Local Shared Files */}
            <div className="pt-4 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300">الملفات التي شاركتها من هذا الجهاز</span>
                <span className="font-mono-tabular text-slate-400">{localSharedFiles.length}</span>
              </div>
              {localSharedFiles.length > 0 && (
                <ul className="divide-y divide-white/10 max-h-32 overflow-y-auto">
                  {localSharedFiles.map((f) => (
                    <li key={f.id} className="py-2 flex items-center justify-between text-xs gap-2">
                      <span className="text-slate-200 truncate">{f.name}</span>
                      <span className="font-mono-tabular text-slate-400 shrink-0">
                        {formatBytes(f.size)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Firestore Synced Transfer History */}
      <section className="glass-panel rounded-3xl p-6 md:p-8 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold text-white">سجل نقل الملفات (Firestore)</h2>
            <p className="text-xs text-slate-400">
              يتم توثيق كل ملف مرسل أو مسحوب تلقائياً في حسابك لسهولة الرجوع إليه.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/10">
              {(
                [
                  ['all', 'الكل'],
                  ['sent', 'مرسلة'],
                  ['received', 'مستلمة'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setDirectionFilter(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium min-h-[36px] whitespace-nowrap cursor-pointer ${
                    directionFilter === key
                      ? 'bg-white/15 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ابحث باسم الملف..."
                className="glass-input rounded-xl pr-9 pl-3 py-2 text-xs text-white placeholder:text-slate-500 w-full sm:w-52 min-h-[40px]"
              />
            </div>
          </div>
        </div>

        {transfersLoading ? (
          <div className="divide-y divide-white/10">
            {[1, 2, 3].map((n) => (
              <div key={n} className="py-4 flex justify-between animate-pulse">
                <div className="h-4 w-52 bg-white/10 rounded" />
                <div className="h-4 w-24 bg-white/10 rounded" />
              </div>
            ))}
          </div>
        ) : filteredTransfers.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-400">
            لا توجد عمليات نقل محفوظة بعد. ستظهر هنا فور إرسال أو سحب أول ملف بين أجهزتك.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-xs text-slate-400">
                  <th className="py-3 font-medium">اسم الملف</th>
                  <th className="py-3 font-medium">الاتجاه</th>
                  <th className="py-3 font-medium">الجهاز الآخر</th>
                  <th className="py-3 font-medium">الحجم</th>
                  <th className="py-3 font-medium text-left">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 text-sm">
                {filteredTransfers.map((item) => (
                  <tr key={item.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-3.5 pl-4 font-medium text-white">{item.fileName}</td>
                    <td className="py-3.5 pl-4 text-xs">
                      <span
                        className={`inline-flex items-center gap-1 ${
                          item.direction === 'sent' ? 'text-sky-300' : 'text-emerald-300'
                        }`}
                      >
                        {item.direction === 'sent' ? (
                          <>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            <span>مرسل</span>
                          </>
                        ) : (
                          <>
                            <ArrowDownLeft className="w-3.5 h-3.5" />
                            <span>مستلم</span>
                          </>
                        )}
                      </span>
                    </td>
                    <td className="py-3.5 pl-4 text-xs text-slate-300">{item.peerDeviceName}</td>
                    <td className="py-3.5 pl-4 font-mono-tabular text-xs text-slate-400">
                      {formatBytes(item.fileSize)}
                    </td>
                    <td className="py-3.5 text-left">
                      <button
                        type="button"
                        onClick={() => void deleteTransferLog(item.id)}
                        className="p-2 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 min-h-[36px] min-w-[36px] inline-flex items-center justify-center cursor-pointer"
                        aria-label={`حذف سجل ${item.fileName}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
