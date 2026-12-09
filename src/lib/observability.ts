import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, sanitizeId, sanitizeString } from './firebase';
import { detectPlatform } from './nativeBridge';
import { generateErrorRefCode, sanitizeUserError, type SanitizedError } from './errorSanitizer';
import { rateLimiter } from './rateLimiter';

export const APP_RELEASE_VERSION = '1.0.0';

export interface ObservabilityEvent {
  logId: string;
  refCode: string;
  severity: 'error' | 'warn' | 'info';
  source: 'runtime' | 'react_boundary' | 'firestore' | 'webrtc' | 'auth' | 'backup';
  message: string;
  platform: 'android' | 'windows' | 'web';
  appVersion: string;
  timestampIso: string;
}

const MAX_LOCAL_BUFFER = 50;
const localBuffer: ObservabilityEvent[] = [];
const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

export function subscribeObservability(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLocalObservabilityBuffer(): ObservabilityEvent[] {
  return [...localBuffer];
}

/**
 * Strips sensitive tokens, emails, and overly long stack frames before logging.
 */
function redactTechnicalMessage(raw: string): string {
  return raw
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
    .replace(/sk_[a-zA-Z0-9_-]{12,}/g, '[redacted-secret]')
    .slice(0, 320);
}

export function recordObservabilityEvent(params: {
  source: ObservabilityEvent['source'];
  severity: ObservabilityEvent['severity'];
  error: unknown;
  context?: string;
}): SanitizedError {
  const refCode = generateErrorRefCode();
  const sanitized = sanitizeUserError(params.error, refCode);
  const rawMessage =
    params.error instanceof Error
      ? `${params.context ? `[${params.context}] ` : ''}${params.error.message}`
      : `${params.context ? `[${params.context}] ` : ''}${String(params.error)}`;

  const cleanTechMessage = redactTechnicalMessage(rawMessage);
  const logId = sanitizeId(`log_${Date.now()}_${refCode.slice(4)}`, 64);
  const platform = detectPlatform();

  const event: ObservabilityEvent = {
    logId,
    refCode,
    severity: params.severity,
    source: params.source,
    message: cleanTechMessage,
    platform,
    appVersion: APP_RELEASE_VERSION,
    timestampIso: new Date().toISOString(),
  };

  localBuffer.unshift(event);
  if (localBuffer.length > MAX_LOCAL_BUFFER) {
    localBuffer.pop();
  }
  notifyListeners();

  // Structured console telemetry (safe for developer devtools / log shippers)
  if (params.severity === 'error') {
    console.error(`[GlassDesk:${event.source}:${refCode}]`, cleanTechMessage);
  } else if (params.severity === 'warn') {
    console.warn(`[GlassDesk:${event.source}:${refCode}]`, cleanTechMessage);
  }

  // Persist sanitized error record to Firestore /errorLogs/{logId} when authenticated & within rate limit
  const uid = auth.currentUser?.uid;
  const emailVerified = auth.currentUser?.emailVerified;
  if (uid && emailVerified && rateLimiter.check('error_log').allowed) {
    void setDoc(doc(db, 'errorLogs', logId), {
      logId,
      ownerUid: uid,
      refCode: sanitizeString(refCode, 24),
      severity: params.severity,
      source: params.source,
      message: sanitizeString(cleanTechMessage, 320),
      platform,
      appVersion: APP_RELEASE_VERSION,
      createdAt: serverTimestamp(),
    }).catch(() => {
      // Never cascade logging failures into user crashes
    });
  }

  return sanitized;
}

let globalHandlersInstalled = false;

export function installGlobalObservability(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return;
  globalHandlersInstalled = true;

  window.addEventListener('error', (event) => {
    recordObservabilityEvent({
      source: 'runtime',
      severity: 'error',
      error: event.error || event.message || 'Unhandled window error',
      context: 'window.onerror',
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    recordObservabilityEvent({
      source: 'runtime',
      severity: 'error',
      error: event.reason || 'Unhandled promise rejection',
      context: 'unhandledrejection',
    });
  });
}
