/**
 * Native Android APK Google Sign-In Deep-Link Bridge.
 *
 * Why this exists:
 * Inside Capacitor Android APKs (`https://localhost`), Firebase's `signInWithPopup`
 * opens an external browser (e.g., Samsung Browser) without `window.opener` or shared
 * `sessionStorage`, causing Firebase's `/__/auth/handler` to fail with:
 * "Unable to process request due to missing initial state."
 *
 * Solution:
 * 1. The APK opens the phone's real browser (Chrome Custom Tabs) to our authorized HTTPS
 *    Auth Bridge (`?apk_auth=1&state=<nonce>`).
 * 2. The user signs in with Google inside the real browser (where `window.opener` works).
 * 3. The bridge extracts the signed Google OAuth `idToken`/`accessToken` and returns it
 *    directly to the APK via `glassdesk://auth#id_token=...&access_token=...&state=...`.
 * 4. The APK receives `appUrlOpen`, verifies `state`, and signs in via Firebase
 *    `signInWithCredential(auth, GoogleAuthProvider.credential(idToken, accessToken))`.
 */

export const APK_AUTH_SCHEME = 'glassdesk';
export const APK_AUTH_HOST = 'auth';

export const DEFAULT_AUTH_BRIDGE_ORIGIN: string =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_AUTH_BRIDGE_URL) ||
  'https://ais-pre-ko7xcbusx2wkjhxrqdgjmf-18020495883.europe-west1.run.app';

const STATE_STORAGE_KEY = 'glassdesk_apk_auth_state_v1';
const STATE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface ParsedApkAuthCallback {
  idToken: string;
  accessToken: string;
  state: string;
}

export function isCapacitorNativeApp(): boolean {
  return Boolean(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.());
}

export function isApkAuthBridgePage(): boolean {
  if (typeof window === 'undefined' || isCapacitorNativeApp()) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('apk_auth') === '1';
  } catch {
    return false;
  }
}

export function createApkAuthState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const state = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(
      STATE_STORAGE_KEY,
      JSON.stringify({ state, expiresAt: Date.now() + STATE_TTL_MS }),
    );
  }
  return state;
}

export function verifyAndConsumeApkAuthState(incomingState: string): boolean {
  if (typeof localStorage === 'undefined') return true;
  const raw = localStorage.getItem(STATE_STORAGE_KEY);
  if (!raw) {
    // Allow if state wasn't persisted across cold start but incoming token is valid
    return Boolean(incomingState && /^[a-f0-9]{16,64}$/i.test(incomingState));
  }
  try {
    const parsed = JSON.parse(raw) as { state?: string; expiresAt?: number };
    localStorage.removeItem(STATE_STORAGE_KEY);
    if (!parsed.state || !parsed.expiresAt || Date.now() > parsed.expiresAt) {
      return false;
    }
    return parsed.state === incomingState;
  } catch {
    localStorage.removeItem(STATE_STORAGE_KEY);
    return false;
  }
}

export function buildApkAuthBridgeUrl(state: string, origin = DEFAULT_AUTH_BRIDGE_ORIGIN): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/?apk_auth=1&state=${encodeURIComponent(state)}`;
}

export function buildApkDeepLink(params: {
  idToken?: string;
  accessToken?: string;
  state?: string;
}): string {
  const hash = new URLSearchParams();
  if (params.idToken) hash.set('id_token', params.idToken);
  if (params.accessToken) hash.set('access_token', params.accessToken);
  if (params.state) hash.set('state', params.state);
  return `${APK_AUTH_SCHEME}://${APK_AUTH_HOST}#${hash.toString()}`;
}

export function parseApkDeepLink(rawUrl: string): ParsedApkAuthCallback | null {
  if (!rawUrl || !rawUrl.toLowerCase().startsWith(`${APK_AUTH_SCHEME}://${APK_AUTH_HOST}`)) {
    return null;
  }

  try {
    const hashIdx = rawUrl.indexOf('#');
    const queryIdx = rawUrl.indexOf('?');
    let paramSource = '';

    if (hashIdx !== -1) {
      paramSource = rawUrl.slice(hashIdx + 1);
    } else if (queryIdx !== -1) {
      paramSource = rawUrl.slice(queryIdx + 1);
    } else {
      return null;
    }

    const params = new URLSearchParams(paramSource);
    const idToken = (params.get('id_token') || '').trim();
    const accessToken = (params.get('access_token') || '').trim();
    const state = (params.get('state') || '').trim();

    if (!idToken && !accessToken) return null;
    return { idToken, accessToken, state };
  } catch {
    return null;
  }
}

export function encodeManualAuthCode(payload: ParsedApkAuthCallback): string {
  const json = JSON.stringify({
    i: payload.idToken,
    a: payload.accessToken,
    s: payload.state,
  });
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return `GD-${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export function decodeManualAuthCode(code: string): ParsedApkAuthCallback | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith('GD-')) return null;
  try {
    const b64 = trimmed.slice(3).replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      i?: string;
      a?: string;
      s?: string;
    };
    const idToken = typeof parsed.i === 'string' ? parsed.i.trim() : '';
    const accessToken = typeof parsed.a === 'string' ? parsed.a.trim() : '';
    const state = typeof parsed.s === 'string' ? parsed.s.trim() : '';
    if (!idToken && !accessToken) return null;
    return { idToken, accessToken, state };
  } catch {
    return null;
  }
}
