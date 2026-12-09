import { doc, onSnapshot, serverTimestamp, setDoc, type Unsubscribe } from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  sanitizeString,
} from './firebase';
import {
  APP_VERSION_CODE,
  APP_VERSION_NAME,
  DEFAULT_GITHUB_REPO,
  isNewerRelease,
} from './appVersion';

export interface AppReleaseInfo {
  versionName: string;
  versionCode: number;
  apkDownloadUrl: string;
  exeDownloadUrl: string;
  releaseNotes: string;
  source: 'firestore' | 'github';
  publishedAtIso: string;
}

const GITHUB_REPO_STORAGE_KEY = 'glassdesk_github_repo_v1';
const LAST_NOTIFIED_VERSION_KEY = 'glassdesk_last_notified_version_v1';

export function getSavedGithubRepo(): string {
  if (typeof localStorage === 'undefined') return DEFAULT_GITHUB_REPO;
  const saved = localStorage.getItem(GITHUB_REPO_STORAGE_KEY);
  return saved && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(saved.trim())
    ? saved.trim()
    : DEFAULT_GITHUB_REPO;
}

export function saveGithubRepo(repo: string): string {
  const cleaned = repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(cleaned)) {
    localStorage.setItem(GITHUB_REPO_STORAGE_KEY, cleaned);
    return cleaned;
  }
  return getSavedGithubRepo();
}

export function isValidHttpsUrl(url: string): boolean {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Checks GitHub Releases API for the newest published APK/EXE release.
 */
export async function checkGithubLatestRelease(repo = getSavedGithubRepo()): Promise<AppReleaseInfo | null> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) return null;

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      tag_name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };

    const rawTag = (json.tag_name || '').trim();
    if (!rawTag) return null;

    const versionName = rawTag.replace(/^v/i, '');
    const patchPart = parseInt(versionName.split('.')[2] || '0', 10) || 0;
    const derivedCode = 100 + patchPart;

    const assets = Array.isArray(json.assets) ? json.assets : [];
    const apkAsset = assets.find((a) => a.name?.toLowerCase().endsWith('.apk'));
    const exeAsset = assets.find((a) => a.name?.toLowerCase().endsWith('.exe'));

    return {
      versionName,
      versionCode: derivedCode,
      apkDownloadUrl: apkAsset?.browser_download_url || json.html_url || '',
      exeDownloadUrl: exeAsset?.browser_download_url || json.html_url || '',
      releaseNotes: (json.body || 'تحديث جديد لتحسين الأداء والاستقرار بدون حذف بياناتك.').slice(0, 480),
      source: 'github',
      publishedAtIso: json.published_at || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Subscribes in real time to Firestore `/appReleases/latest` so phones receive
 * instant update notifications the moment a new release is published.
 */
export function subscribeToFirestoreRelease(
  onRelease: (release: AppReleaseInfo | null) => void,
): Unsubscribe {
  const ref = doc(db, 'appReleases', 'latest');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onRelease(null);
        return;
      }
      const data = snap.data();
      const updatedMillis = data.updatedAt?.toMillis?.();
      onRelease({
        versionName: String(data.versionName || '1.0.0'),
        versionCode: Number(data.versionCode || 100),
        apkDownloadUrl: String(data.apkDownloadUrl || ''),
        exeDownloadUrl: String(data.exeDownloadUrl || ''),
        releaseNotes: String(data.releaseNotes || ''),
        source: 'firestore',
        publishedAtIso: updatedMillis
          ? new Date(updatedMillis).toISOString()
          : new Date().toISOString(),
      });
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, 'appReleases/latest');
    },
  );
}

/**
 * Publishes a new app release announcement to Firestore `/appReleases/latest`
 * (strictly enforced by Firestore Rules to RELEASE_ADMIN_EMAIL).
 */
export async function publishAppReleaseToFirestore(params: {
  publisherUid: string;
  versionName: string;
  versionCode: number;
  apkDownloadUrl: string;
  exeDownloadUrl: string;
  releaseNotes: string;
}): Promise<void> {
  if (!isValidHttpsUrl(params.apkDownloadUrl) || !isValidHttpsUrl(params.exeDownloadUrl)) {
    throw new Error('يجب أن تكون روابط التحميل بصيغة HTTPS صحيحة.');
  }

  const cleanVersionName = sanitizeString(params.versionName.replace(/^v/i, ''), 24);
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(cleanVersionName)) {
    throw new Error('صيغة رقم الإصدار يجب أن تكون مثل 1.0.5');
  }

  const safeCode = Math.max(1, Math.min(999999, Math.round(params.versionCode)));
  const ref = doc(db, 'appReleases', 'latest');

  try {
    await setDoc(ref, {
      releaseId: 'latest',
      versionName: cleanVersionName,
      versionCode: safeCode,
      apkDownloadUrl: sanitizeString(params.apkDownloadUrl, 500),
      exeDownloadUrl: sanitizeString(params.exeDownloadUrl, 500),
      releaseNotes: sanitizeString(
        params.releaseNotes || 'تحديث جديد متاح الآن بدون حذف البيانات.',
        500,
      ),
      publishedByUid: params.publisherUid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'appReleases/latest');
  }
}

export async function requestUpdateNotificationPermission(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'default';
  }
}

/**
 * Fires a mobile/desktop system notification once per newer release version.
 */
export async function notifyUserOfUpdate(release: AppReleaseInfo, force = false): Promise<boolean> {
  if (!isNewerRelease(release.versionCode, release.versionName, APP_VERSION_CODE, APP_VERSION_NAME)) {
    return false;
  }

  const versionKey = `${release.versionName}:${release.versionCode}`;
  if (!force && typeof localStorage !== 'undefined') {
    if (localStorage.getItem(LAST_NOTIFIED_VERSION_KEY) === versionKey) {
      return false;
    }
    localStorage.setItem(LAST_NOTIFIED_VERSION_KEY, versionKey);
  }

  const title = `تحديث جديد لـ GlassDesk (v${release.versionName})`;
  const body = 'نسخة أحدث متاحة الآن — اضغط للتحميل والتحديث بدون حذف بياناتك.';

  // 1. Native Capacitor Android notification bridge if running inside APK
  if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.GlassDeskRemote?.showUpdateNotification) {
    try {
      await window.Capacitor.Plugins.GlassDeskRemote.showUpdateNotification({
        title,
        body,
        downloadUrl: release.apkDownloadUrl,
      });
      return true;
    } catch {
      // Fall through to Web Notification API
    }
  }

  // 2. Standard Web Notification API (Android Chrome / Samsung Browser / Desktop / Electron)
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, {
        body,
        tag: `glassdesk-update-${release.versionCode}`,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
