import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { SecurityAlertEvent } from '../../shared/securityBackup.js';
import { errorResponse } from '../errors.js';

type RateBucket = { count: number; resetAt: number };

const RATE_BUCKETS = new Map<string, RateBucket>();
const SECURITY_EVENTS: SecurityAlertEvent[] = [];
const MAX_SECURITY_EVENTS = 80;
const MAX_RATE_BUCKETS = 5000;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function recordSecurityEvent(
  severity: SecurityAlertEvent['severity'],
  category: SecurityAlertEvent['category'],
  summary: string,
) {
  SECURITY_EVENTS.unshift({
    id: randomUUID(),
    occurred_at: new Date().toISOString(),
    severity,
    category,
    summary: summary.slice(0, 220),
  });
  if (SECURITY_EVENTS.length > MAX_SECURITY_EVENTS) {
    SECURITY_EVENTS.length = MAX_SECURITY_EVENTS;
  }
}

export function getRecentSecurityEvents(limit = 30): SecurityAlertEvent[] {
  return SECURITY_EVENTS.slice(0, Math.max(1, Math.min(limit, MAX_SECURITY_EVENTS)));
}

export function clearRecentSecurityEvents(ids?: readonly string[]): number {
  if (!ids || ids.length === 0) {
    const count = SECURITY_EVENTS.length;
    SECURITY_EVENTS.length = 0;
    return count;
  }
  const target = new Set(ids);
  let removed = 0;
  for (let i = SECURITY_EVENTS.length - 1; i >= 0; i -= 1) {
    if (target.has(SECURITY_EVENTS[i].id)) {
      SECURITY_EVENTS.splice(i, 1);
      removed += 1;
    }
  }
  return removed;
}

function clientIp(req: Request): string {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function pruneBuckets(now: number) {
  if (RATE_BUCKETS.size < MAX_RATE_BUCKETS) return;
  for (const [key, bucket] of RATE_BUCKETS) {
    if (bucket.resetAt <= now) RATE_BUCKETS.delete(key);
  }
  if (RATE_BUCKETS.size >= MAX_RATE_BUCKETS) {
    RATE_BUCKETS.clear();
  }
}

export function hasSuspiciousPayload(value: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (typeof value === 'string') {
    return value.includes('\u0000');
  }
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some(item => hasSuspiciousPayload(item, depth + 1));
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasSuspiciousPayload((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Global security headers middleware safe for iframe preview + Vercel HTTPS production.
 * Deliberately preserves iframe embedding while hardening transport, MIME, referrer, and permissions.
 */
export function securityHeadersShield(req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  const forwardedProto = req.get('x-forwarded-proto');
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

/**
 * Sliding-window IP rate limiter protecting API endpoints from brute-force and bursts.
 */
export function apiRateLimitShield(options?: {
  windowMs?: number;
  maxRequests?: number;
  authMaxRequests?: number;
}) {
  const windowMs = options?.windowMs ?? 60_000;
  const maxRequests = options?.maxRequests ?? 240;
  const authMaxRequests = options?.authMaxRequests ?? 40;

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health') {
      next();
      return;
    }
    const now = Date.now();
    pruneBuckets(now);

    const isSensitive =
      req.path.startsWith('/auth') ||
      req.path.startsWith('/security-backup/backup') ||
      req.path.startsWith('/security-backup/cleanup');
    const limit = isSensitive ? authMaxRequests : maxRequests;
    const bucketKey = `${isSensitive ? 'sens' : 'gen'}:${clientIp(req)}`;
    const existing = RATE_BUCKETS.get(bucketKey);

    if (!existing || existing.resetAt <= now) {
      RATE_BUCKETS.set(bucketKey, { count: 1, resetAt: now + windowMs });
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - 1)));
      next();
      return;
    }

    existing.count += 1;
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - existing.count)));

    if (existing.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      recordSecurityEvent(
        'warning',
        'rate_limit',
        `Bloqueio temporário por excesso de requisições em ${req.path.split('/').slice(0, 3).join('/') || '/api'}.`,
      );
      errorResponse(
        res,
        429,
        'RATE_LIMITED',
        'Muitas requisições em sequência. Tente novamente em instantes.',
      );
      return;
    }

    next();
  };
}

/**
 * Blocks prototype-pollution keys and null-byte payloads across JSON routes.
 */
export function payloadIntegrityShield(req: Request, res: Response, next: NextFunction) {
  if (req.body !== undefined && hasSuspiciousPayload(req.body)) {
    recordSecurityEvent(
      'critical',
      'payload',
      `Conteúdo bloqueado por verificação de integridade em ${req.path.split('/').slice(0, 3).join('/') || '/api'}.`,
    );
    errorResponse(res, 422, 'INVALID_PAYLOAD', 'Os dados enviados contêm estrutura inválida.');
    return;
  }
  next();
}
