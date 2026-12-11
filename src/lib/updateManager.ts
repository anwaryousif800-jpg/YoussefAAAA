import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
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
  LEGACY_GITHUB_REPO,
} from './appVersion';

export interface AppReleaseInfo {
  releaseId?: string;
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
  const trimmed = saved?.trim() || '';
  if (!trimmed || trimmed.toLowerCase() === LEGACY_GITHUB_REPO.toLowerCase()) {
    if (trimmed) {
      localStorage.setItem(GITHUB_REPO_STORAGE_KEY, DEFAULT_GITHUB_REPO);
    }
    return DEFAULT_GITHUB_REPO;
  }
  return /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(trimmed) ? trimmed : DEFAULT_GITHUB_REPO;
}

export function saveGithubRepo(repo: string): string {
  const cleaned = repo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const normalized =
    cleaned.toLowerCase() === LEGACY_GITHUB_REPO.toLowerCase() ? DEFAULT_GITHUB_REPO : cleaned;
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(normalized)) {
    localStorage.setItem(GITHUB_REPO_STORAGE_KEY, normalized);
    if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.GlassDeskUpdater?.setGithubRepo) {
      void window.Capacitor.Plugins.GlassDeskUpdater.setGithubRepo({ repo: normalized }).catch(() => {});
    }
    return normalized;
  }
  return getSavedGithubRepo();
}

export interface BroadcastNotification {
  broadcastId: string;
  messageId: string;
  title: string;
  body: string;
  publishedByUid: string;
  createdAtIso: string;
}

const LAST_BROADCAST_NOTIFIED_KEY = 'glassdesk_last_broadcast_id_v1';

export function isTrustedReleaseDownloadUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'github.com' || host === 'api.github.com' || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export async function triggerNativeApkDownloadAndInstall(
  url: string,
  versionName: string,
): Promise<boolean> {
  if (!isTrustedReleaseDownloadUrl(url)) return false;
  const plugin =
    typeof window !== 'undefined' ? window.Capacitor?.Plugins?.GlassDeskUpdater : undefined;
  if (!plugin?.downloadAndInstallApk) return false;
  try {
    const res = await plugin.downloadAndInstallApk({ url, versionName });
    return Boolean(res?.started);
  } catch {
    return false;
  }
}

export function isValidHttpsUrl(url: string): boolean {
  if (!url) return true;
  return isTrustedReleaseDownloadUrl(url);
}

interface GithubReleasePayload {
  tag_name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  assets?: Array<{ name?: string; browser_download_url?: string }>;
}

function mapGithubRelease(json: GithubReleasePayload): AppReleaseInfo | null {
  const rawTag = (json.tag_name || '').trim();
  if (!rawTag) return null;

  const versionName = rawTag.replace(/^v/i, '');
  const buildMatch = /Build\s+(\d+)/i.exec(json.body || '');
  const patchPart = parseInt(versionName.split('.')[2] || '0', 10) || 0;
  const derivedCode = buildMatch
    ? parseInt(buildMatch[1], 10)
    : patchPart >= 100
      ? patchPart
      : 100 + patchPart;

  const assets = Array.isArray(json.assets) ? json.assets : [];
  const apkAsset =
    assets.find((a) => a.name?.toLowerCase().endsWith('.apk') && !a.name?.toLowerCase().includes('debug')) ||
    assets.find((a) => a.name?.toLowerCase().endsWith('.apk'));
  const exeAsset = assets.find((a) => a.name?.toLowerCase().endsWith('.exe'));

  return {
    releaseId: `gh_${rawTag.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    versionName,
    versionCode: derivedCode,
    apkDownloadUrl: apkAsset?.browser_download_url || json.html_url || '',
    exeDownloadUrl: exeAsset?.browser_download_url || json.html_url || '',
    releaseNotes: (json.body || 'تحديث جديد لتحسين الأداء والاستقرار بدون حذف بياناتك.').slice(0, 480),
    source: 'github',
    publishedAtIso: json.published_at || new Date().toISOString(),
  };
}

/**
 * Checks GitHub Releases for the newest published APK/EXE release.
 * On Android APK, uses the native plugin first (fetches GitHub CDN latest-release.json directly
 * with zero CORS issues and zero 60/hr mobile-carrier API rate limits).
 */
export async function checkGithubLatestRelease(repo = getSavedGithubRepo()): Promise<AppReleaseInfo | null> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) return null;

  const nativeFetcher =
    typeof window !== 'undefined' ? window.Capacitor?.Plugins?.GlassDeskUpdater?.fetchLatestRelease : undefined;
  if (nativeFetcher) {
    try {
      const nativeRes = await nativeFetcher({ repo });
      if (nativeRes?.found && nativeRes.versionName && nativeRes.apkDownloadUrl) {
        return {
          releaseId: `gh_v${nativeRes.versionName.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
          versionName: nativeRes.versionName,
          versionCode: Number(nativeRes.versionCode || 100),
          apkDownloadUrl: nativeRes.apkDownloadUrl,
          exeDownloadUrl: `https://github.com/${repo}/releases/latest`,
          releaseNotes: 'تحديث جديد لتحسين الأداء والاستقرار بدون حذف بياناتك.',
          source: 'github',
          publishedAtIso: new Date().toISOString(),
        };
      }
    } catch {
      // fall through to web fetch
    }
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.ok) {
      const json = (await res.json()) as GithubReleasePayload;
      return mapGithubRelease(json);
    }
    if (res.status === 404) {
      const listRes = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=1`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (listRes.ok) {
        const list = (await listRes.json()) as GithubReleasePayload[];
        if (Array.isArray(list) && list[0]) {
          return mapGithubRelease(list[0]);
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Lists up to 15 previous releases from GitHub Releases (used by the Rollback archive).
 * Note: For private GitHub repositories, unauthenticated browser requests return 404,
 * so the app seamlessly relies on the Firestore /appReleases archive as well.
 */
export async function listGithubReleases(repo = getSavedGithubRepo()): Promise<AppReleaseInfo[]> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) return [];

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=15`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return [];
    const list = (await res.json()) as GithubReleasePayload[];
    if (!Array.isArray(list)) return [];
    return list
      .map(mapGithubRelease)
      .filter((item): item is AppReleaseInfo => item !== null);
  } catch {
    return [];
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
        releaseId: 'latest',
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
 * Subscribes in real time to the Firestore `/appReleases` archive so admins and
 * users can inspect previous versions and trigger a 1-click rollback.
 */
export function subscribeToFirestoreReleaseHistory(
  onHistory: (releases: AppReleaseInfo[]) => void,
): Unsubscribe {
  const q = query(collection(db, 'appReleases'), orderBy('updatedAt', 'desc'), limit(20));
  return onSnapshot(
    q,
    (snap) => {
      const items: AppReleaseInfo[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data();
        const updatedMillis = data.updatedAt?.toMillis?.();
        items.push({
          releaseId: docSnap.id,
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
      });
      onHistory(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'appReleases');
    },
  );
}

/**
 * Publishes a new app release announcement to BOTH `/appReleases/latest` (active channel)
 * AND `/appReleases/rel_<code_ver>` (permanent Rollback archive).
 * Strictly enforced by Firestore Rules to RELEASE_ADMIN_EMAIL.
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
  const archiveId = `rel_${safeCode}_${cleanVersionName.replace(/\./g, '_')}`.slice(0, 32);

  const sharedFields = {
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
  };

  try {
    await setDoc(doc(db, 'appReleases', 'latest'), {
      releaseId: 'latest',
      ...sharedFields,
    });
    await setDoc(doc(db, 'appReleases', archiveId), {
      releaseId: archiveId,
      ...sharedFields,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'appReleases/latest');
  }
}

/**
 * Executes an instant in-app Rollback by pointing `/appReleases/latest` back to a
 * previously archived stable release and broadcasting a rollback notice to all devices.
 */
export async function rollbackToFirestoreRelease(params: {
  publisherUid: string;
  targetRelease: AppReleaseInfo;
  highestKnownVersionCode: number;
  reason?: string;
}): Promise<{ rolledBackVersionName: string; rolledBackVersionCode: number }> {
  const nextCode = Math.min(
    999999,
    Math.max(APP_VERSION_CODE, params.highestKnownVersionCode, params.targetRelease.versionCode) + 1,
  );
  const cleanTargetVersion = sanitizeString(
    params.targetRelease.versionName.replace(/^v/i, ''),
    24,
  );
  const safeVersionName = /^[0-9]+\.[0-9]+\.[0-9]+$/.test(cleanTargetVersion)
    ? cleanTargetVersion
    : '1.0.0';
  const reasonText = sanitizeString(
    params.reason?.trim() || 'الرجوع السريع إلى آخر نسخة مستقرة ومعتمدة',
    180,
  );
  const notes = sanitizeString(
    `[Rollback] تم الرجوع السريع إلى الإصدار المستقر v${safeVersionName} — ${reasonText}`,
    500,
  );

  const archiveId = `rb_${nextCode}_${safeVersionName.replace(/\./g, '_')}`.slice(0, 32);
  const sharedFields = {
    versionName: safeVersionName,
    versionCode: nextCode,
    apkDownloadUrl: sanitizeString(params.targetRelease.apkDownloadUrl, 500),
    exeDownloadUrl: sanitizeString(params.targetRelease.exeDownloadUrl, 500),
    releaseNotes: notes,
    publishedByUid: params.publisherUid,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'appReleases', 'latest'), {
      releaseId: 'latest',
      ...sharedFields,
    });
    await setDoc(doc(db, 'appReleases', archiveId), {
      releaseId: archiveId,
      ...sharedFields,
    });
    return { rolledBackVersionName: safeVersionName, rolledBackVersionCode: nextCode };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'appReleases/latest');
    throw err;
  }
}

export async function requestUpdateNotificationPermission(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.GlassDeskUpdater) {
    try {
      await window.Capacitor.Plugins.GlassDeskUpdater.requestNotificationPermission();
      const status = await window.Capacitor.Plugins.GlassDeskUpdater.getPermissionsStatus();
      return status.notificationsGranted ? 'granted' : 'default';
    } catch {
      // fall through
    }
  }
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
  const body = 'نسخة أحدث متاحة الآن — اضغط للتحميل والتثبيت المباشر بدون حذف بياناتك.';

  // 1. Native Capacitor Android GlassDeskUpdater clickable notification (starts DownloadManager + auto-install)
  if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.GlassDeskUpdater?.showUpdateNotification) {
    try {
      await window.Capacitor.Plugins.GlassDeskUpdater.showUpdateNotification({
        title,
        body,
        downloadUrl: release.apkDownloadUrl,
        versionName: release.versionName,
      });
      return true;
    } catch {
      // Fall through
    }
  }

  // 2. Fallback native bridge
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

  // 3. Standard Web Notification API (Android Chrome / Samsung Browser / Desktop / Electron)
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

/**
 * Sends a normal broadcast notification message (title + body) to all signed-in users.
 * Writes both `/broadcasts/latest` (polled 24/7 by Android Foreground Service even when closed)
 * and `/broadcasts/msg_<timestamp>` (message history log).
 */
export async function sendBroadcastNotification(params: {
  publisherUid: string;
  title: string;
  body: string;
}): Promise<string> {
  const cleanTitle = sanitizeString(params.title, 100);
  const cleanBody = sanitizeString(params.body, 500);
  if (!cleanTitle || !cleanBody) {
    throw new Error('يرجى كتابة عنوان الإشعار ونص الرسالة قبل الإرسال.');
  }

  const rand = Math.random().toString(36).slice(2, 6);
  const messageId = `msg_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

  try {
    const latestRef = doc(db, 'broadcasts', 'latest');
    const latestSnap = await getDoc(latestRef);
    if (!latestSnap.exists()) {
      await setDoc(latestRef, {
        broadcastId: 'latest',
        messageId,
        title: cleanTitle,
        body: cleanBody,
        publishedByUid: params.publisherUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(latestRef, {
        messageId,
        title: cleanTitle,
        body: cleanBody,
        publishedByUid: params.publisherUid,
        updatedAt: serverTimestamp(),
      });
    }

    await setDoc(doc(db, 'broadcasts', messageId), {
      broadcastId: messageId,
      messageId,
      title: cleanTitle,
      body: cleanBody,
      publishedByUid: params.publisherUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return messageId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'broadcasts/latest');
    throw err;
  }
}

export async function deleteBroadcastNotification(broadcastId: string): Promise<void> {
  if (!broadcastId || broadcastId === 'latest') return;
  try {
    await deleteDoc(doc(db, 'broadcasts', broadcastId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `broadcasts/${broadcastId}`);
  }
}

/**
 * Subscribes in real time to general broadcast notifications from `/broadcasts`.
 */
export function subscribeToBroadcastNotifications(
  onMessages: (messages: BroadcastNotification[]) => void,
): Unsubscribe {
  const q = query(collection(db, 'broadcasts'), orderBy('updatedAt', 'desc'), limit(20));
  return onSnapshot(
    q,
    (snap) => {
      const items: BroadcastNotification[] = [];
      snap.forEach((docSnap) => {
        if (docSnap.id === 'latest') return;
        const data = docSnap.data();
        const millis = data.createdAt?.toMillis?.() ?? data.updatedAt?.toMillis?.();
        items.push({
          broadcastId: docSnap.id,
          messageId: String(data.messageId || docSnap.id),
          title: String(data.title || ''),
          body: String(data.body || ''),
          publishedByUid: String(data.publishedByUid || ''),
          createdAtIso: millis ? new Date(millis).toISOString() : new Date().toISOString(),
        });
      });
      onMessages(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'broadcasts');
    },
  );
}

/**
 * Displays a normal system notification for a newly received broadcast message once per messageId.
 */
export async function notifyUserOfBroadcast(msg: BroadcastNotification): Promise<boolean> {
  if (!msg.messageId || !msg.title) return false;
  if (typeof localStorage !== 'undefined') {
    if (localStorage.getItem(LAST_BROADCAST_NOTIFIED_KEY) === msg.messageId) {
      return false;
    }
    localStorage.setItem(LAST_BROADCAST_NOTIFIED_KEY, msg.messageId);
  }

  if (typeof window !== 'undefined' && window.Capacitor?.Plugins?.GlassDeskUpdater?.showGeneralNotification) {
    try {
      await window.Capacitor.Plugins.GlassDeskUpdater.showGeneralNotification({
        messageId: msg.messageId,
        title: msg.title,
        body: msg.body,
      });
      return true;
    } catch {
      // fall through to Web Notification API
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(msg.title, {
        body: msg.body,
        tag: `glassdesk-msg-${msg.messageId}`,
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
