/**
 * Client-side Sliding-Window Rate Limiter (Checklist Item 11)
 * & Idempotency Guard (Checklist Item 07).
 * Prevents brute-force room code guessing, double-click duplicate mutations,
 * and runaway Firestore write bursts.
 */

export interface RateLimitRule {
  maxRequests: number;
  windowMs: number;
}

export const RATE_LIMIT_RULES = {
  google_signin: { maxRequests: 5, windowMs: 60_000 },
  session_join: { maxRequests: 5, windowMs: 60_000 },
  session_host: { maxRequests: 6, windowMs: 60_000 },
  device_rename: { maxRequests: 8, windowMs: 60_000 },
  file_send: { maxRequests: 25, windowMs: 60_000 },
  error_log: { maxRequests: 12, windowMs: 60_000 },
  backup_export: { maxRequests: 4, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitAction = keyof typeof RATE_LIMIT_RULES;

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();

  public check(action: RateLimitAction, now = Date.now()): RateLimitCheckResult {
    const rule = RATE_LIMIT_RULES[action];
    const cutoff = now - rule.windowMs;
    const recent = (this.buckets.get(action) || []).filter((ts) => ts > cutoff);

    if (recent.length >= rule.maxRequests) {
      const oldest = recent[0] ?? now;
      const retryAfterMs = Math.max(1000, oldest + rule.windowMs - now);
      this.buckets.set(action, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    }

    recent.push(now);
    this.buckets.set(action, recent);
    return {
      allowed: true,
      remaining: Math.max(0, rule.maxRequests - recent.length),
      retryAfterSec: 0,
    };
  }

  public getSnapshot(now = Date.now()): Record<RateLimitAction, { used: number; max: number }> {
    const out = {} as Record<RateLimitAction, { used: number; max: number }>;
    (Object.keys(RATE_LIMIT_RULES) as RateLimitAction[]).forEach((action) => {
      const rule = RATE_LIMIT_RULES[action];
      const cutoff = now - rule.windowMs;
      const used = (this.buckets.get(action) || []).filter((ts) => ts > cutoff).length;
      out[action] = { used, max: rule.maxRequests };
    });
    return out;
  }

  public reset(action?: RateLimitAction): void {
    if (action) {
      this.buckets.delete(action);
    } else {
      this.buckets.clear();
    }
  }
}

export const rateLimiter = new SlidingWindowRateLimiter();

/**
 * Idempotency Guard (Checklist Item 07):
 * Ensures rapid double-clicks or duplicate retries with the same key
 * execute only once while in-flight (or within a short dedupe window).
 */
export class IdempotencyGuard {
  private inFlight = new Map<string, Promise<unknown>>();
  private completedKeys = new Map<string, number>();

  public async run<T>(
    key: string,
    fn: () => Promise<T>,
    dedupeWindowMs = 3000,
  ): Promise<{ executed: boolean; value?: T }> {
    const now = Date.now();
    const lastDone = this.completedKeys.get(key);
    if (lastDone && now - lastDone < dedupeWindowMs) {
      return { executed: false };
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      await existing;
      return { executed: false };
    }

    const promise = fn();
    this.inFlight.set(key, promise);
    try {
      const value = await promise;
      this.completedKeys.set(key, Date.now());
      return { executed: true, value };
    } finally {
      this.inFlight.delete(key);
    }
  }

  public clear(): void {
    this.inFlight.clear();
    this.completedKeys.clear();
  }
}

export const idempotencyGuard = new IdempotencyGuard();
