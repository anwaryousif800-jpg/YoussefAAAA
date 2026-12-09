/**
 * User-Facing Error Sanitizer (Checklist Item 10).
 * Ensures users NEVER see raw stack traces, Firestore collection/document paths,
 * SQL/NoSQL syntax, or internal SDK messages. Every error gets a clean Arabic message
 * and a short Reference ID correlated with internal Observability logs.
 */

export interface SanitizedError {
  refCode: string;
  userMessage: string;
  category: 'auth' | 'permission' | 'network' | 'webrtc' | 'validation' | 'rate_limit' | 'unknown';
}

export function generateErrorRefCode(): string {
  const bytes = new Uint8Array(3);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    bytes[0] = Math.floor(Math.random() * 255);
    bytes[1] = Math.floor(Math.random() * 255);
    bytes[2] = Math.floor(Math.random() * 255);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `ERR-${hex}`;
}

export function sanitizeUserError(error: unknown, explicitRef?: string): SanitizedError {
  const refCode = explicitRef || generateErrorRefCode();
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  const lower = raw.toLowerCase();

  // Never leak stack traces, JSON blobs, or path prefixes
  if (lower.includes('rate_limit') || lower.includes('محاولات كثيرة')) {
    return {
      refCode,
      category: 'rate_limit',
      userMessage: 'تم إيقاف الطلب مؤقتاً بسبب كثرة المحاولات. انتظر لحظات ثم حاول مجدداً.',
    };
  }

  if (
    lower.includes('permission-denied') ||
    lower.includes('insufficient permissions') ||
    lower.includes('missing or insufficient')
  ) {
    return {
      refCode,
      category: 'permission',
      userMessage: 'لا تملك صلاحية تنفيذ هذا الإجراء. تأكد من تسجيل الدخول بحسابك الصحيح.',
    };
  }

  if (
    lower.includes('popup-closed-by-user') ||
    lower.includes('cancelled-popup-request')
  ) {
    return {
      refCode,
      category: 'auth',
      userMessage: 'تم إغلاق نافذة تسجيل الدخول قبل إتمام المصادقة.',
    };
  }

  if (lower.includes('popup-blocked')) {
    return {
      refCode,
      category: 'auth',
      userMessage: 'المتصفح منع النافذة المنبثقة. اسمح بالنوافذ المنبثقة ثم أعد المحاولة.',
    };
  }

  if (
    lower.includes('offline') ||
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('unavailable')
  ) {
    return {
      refCode,
      category: 'network',
      userMessage: 'تعذر الوصول للخدمة حالياً. تحقق من اتصالك بالإنترنت وحاول مجدداً.',
    };
  }

  if (
    lower.includes('notallowederror') ||
    lower.includes('permission denied') ||
    lower.includes('getdisplaymedia') ||
    lower.includes('mediaprojection')
  ) {
    return {
      refCode,
      category: 'webrtc',
      userMessage: 'لم يتم منح صلاحية مشاركة الشاشة. اسمح بالتقاط الشاشة للمتابعة.',
    };
  }

  // Allow explicitly crafted Arabic user messages that contain no internal symbols/paths
  const looksLikeSafeArabicMessage =
    /[\u0600-\u06FF]/.test(raw) &&
    !raw.includes('{') &&
    !raw.includes('at ') &&
    !raw.includes('/') &&
    raw.length <= 220;

  if (looksLikeSafeArabicMessage) {
    return {
      refCode,
      category: 'validation',
      userMessage: raw,
    };
  }

  return {
    refCode,
    category: 'unknown',
    userMessage: 'حدث خطأ غير متوقع أثناء تنفيذ العملية. يرجى المحاولة مرة أخرى.',
  };
}
