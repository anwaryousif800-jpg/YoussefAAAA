/**
 * Single source of truth for GlassDesk build version.
 * In CI/CD (GitHub Actions), VITE_APP_VERSION and VITE_APP_VERSION_CODE are injected
 * automatically from `github.run_number` so every new APK/EXE has a strictly higher versionCode.
 */

export const APP_VERSION_NAME: string =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION) || '1.0.0';

export const APP_VERSION_CODE: number = Number(
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION_CODE) || 100,
);

export const DEFAULT_GITHUB_REPO: string =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GITHUB_REPO) ||
  'anwaryousif800-jpg/YoussefAAAA';

export const LEGACY_GITHUB_REPO = 'anwaryousif800-jpg/hausefAAAA';

export const RELEASE_ADMIN_EMAIL = 'anwaryousif800@gmail.com';

export function getGithubPagesHost(repo = DEFAULT_GITHUB_REPO): string {
  const [owner] = repo.split('/');
  const cleanOwner = (owner || 'anwaryousif800-jpg').toLowerCase();
  return `${cleanOwner}.github.io`;
}

export function getGithubPagesUrl(repo = DEFAULT_GITHUB_REPO): string {
  const [owner, name] = repo.split('/');
  const cleanOwner = (owner || 'anwaryousif800-jpg').toLowerCase();
  const cleanRepo = name || 'YoussefAAAA';
  return `https://${cleanOwner}.github.io/${cleanRepo}/`;
}

export function parseSemver(version: string): [number, number, number] {
  const cleaned = version.trim().replace(/^v/i, '');
  const parts = cleaned.split('.').map((n) => parseInt(n.replace(/[^0-9]/g, ''), 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function compareSemver(a: string, b: string): number {
  const [a1, a2, a3] = parseSemver(a);
  const [b1, b2, b3] = parseSemver(b);
  if (a1 !== b1) return a1 > b1 ? 1 : -1;
  if (a2 !== b2) return a2 > b2 ? 1 : -1;
  if (a3 !== b3) return a3 > b3 ? 1 : -1;
  return 0;
}

export function isNewerRelease(
  remoteVersionCode: number,
  remoteVersionName: string,
  localVersionCode = APP_VERSION_CODE,
  localVersionName = APP_VERSION_NAME,
): boolean {
  if (Number.isFinite(remoteVersionCode) && remoteVersionCode > localVersionCode) {
    return true;
  }
  return compareSemver(remoteVersionName, localVersionName) > 0;
}
