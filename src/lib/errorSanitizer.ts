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
    lower.includes('unauthenticated') ||
    lower.includes('user-token-expired') ||
    lower.includes('auth/network-request-failed')
  ) {
    return {
      refCode,
      category: 'auth',
      userMessage: 'انتهت جلسة تسجيل الدخول أو تعذر التحقق من الحساب. أعد تسجيل الدخول بحساب Google ثم حاول مجدداً.',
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
      userMessage: 'لا تملك صلاحية تنفيذ هذا الإجراء. تأكد من تسجيل الدخول بحسابك الصحيح وبريد Google المُفعّل.',
    };
  }

  if (
    lower.includes('failed-precondition') ||
    lower.includes('not-found')
  ) {
    return {
      refCode,
      category: 'webrtc',
      userMessage: 'الجلسة غير متاحة أو انتهت صلاحيتها. أنشئ رمز جلسة جديد من الجهاز المضيف.',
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
    lower.includes('unavailable') ||
    lower.includes('deadline-exceeded')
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
  const hasTechnicalPath =
    /\/(databases|documents|src|node_modules|sessions|devices|users|transfers|errorLogs)\//i.test(raw) ||
    /firebase\.ts|webrtcSession\.ts/i.test(raw);

  const looksLikeSafeArabicMessage =
    /[\u0600-\u06FF]/.test(raw) &&
    !raw.includes('{') &&
    !raw.includes('at ') &&
    !hasTechnicalPath &&
    raw.length <= 240;

  if (looksLikeSafeArabicMessage) {
    return {
      refCode,
      category: 'validation',
      userMessage: raw,
    };
  }

  if (
    lower.includes('rtc') ||
    lower.includes('ice') ||
    lower.includes('sdp') ||
    lower.includes('peerconnection')
  ) {
    return {
      refCode,
      category: 'webrtc',
      userMessage: 'تعذر تأسيس اتصال مباشر (WebRTC) بين الجهازين. تأكد من استقرار الشبكة ثم أعد المحاولة.',
    };
  }

  return {
    refCode,
    category: 'unknown',
    userMessage: 'حدث خطأ غير متوقع أثناء تنفيذ العملية. يرجى المحاولة مرة أخرى.',
  };
}
