import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Role } from '@mirro/shared';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  displayName: string;
  avatarColor: string;
  /** Optional board-scoped role embedded in eval/share tokens */
  boardRoles?: Record<string, Role>;
  iat: number;
  exp: number;
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function verifyJwt(token: string, secret: string): AuthTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const data = `${headerB64}.${payloadB64}`;
    const expected = createHmac('sha256', secret).update(data).digest();
    const actual = base64UrlDecode(sigB64);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return null;
    }
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as AuthTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp === 'number' && payload.exp < nowSec) {
      return null;
    }
    if (!payload.sub) return null;
    return payload;
  } catch {
    return null;
  }
}

export function checkInternalSecret(headerValue: string | string[] | undefined, expected: string): boolean {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw || !expected) return false;
  const a = Buffer.from(raw);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
