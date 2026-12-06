import crypto from 'crypto';
import type express from 'express';
import nodemailer from 'nodemailer';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  type DbEnvScope,
  PersistentDbPermissionError,
  PersistentDbQuotaExceededError,
  type StoredUserDataEnvelope,
  type StoredUserRecord,
  type VerificationCodePurpose,
  deleteUserInEnv,
  deleteVerificationCodeInEnv,
  findNativeUserForIdRecoveryInEnv,
  findNativeUserForPasswordRecoveryInEnv,
  findUserByEmailInEnv,
  findUserByGoogleEmailInEnv,
  findUserByGoogleUidInEnv,
  findUserByIdInEnv,
  findUserByLiveShareCodeInEnv,
  findUserByNicknameInEnv,
  findUserByUsernameInEnv,
  getOrCreatePersistentRuntimeSecret,
  getVerificationCodeInEnv,
  hasFirestoreGoogleUserDoc,
  listEnvelopesInEnv,
  listUsersByEnv,
  readEnvelopeInEnv,
  saveVerificationCodeInEnv,
  upsertUserRecordInEnv,
  writeEnvelopeInEnv,
} from '../db/repository.ts';
import { validateBirthDate8 } from '../utils/birthDate.ts';
import { sanitizeMemberIntroFields } from '../utils/memberIntro.ts';
import { TERMS_VERSION } from '../constants/legalTerms.ts';
import {
  broadcastAccountSyncDelta,
  notifyNativeLiveBoardUpdated,
} from './accountSyncRoutes.ts';

const BOOTSTRAP_ADMIN_EMAIL = 'yh.cho3250@gmail.com';
const VALID_AGE_GROUPS = new Set(['10대', '20대', '30대', '40대', '50대', '60대 이상']);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,19}$/;
const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'support',
  'manager',
  'staff',
  'operator',
  'superuser',
  'master',
]);
const VALID_SHARE_CODE_REGEX = /^[a-zA-Z0-9_-]{6,48}$/;
const NATIVE_SESSION_COOKIE_NAME = 'minton_native_session';
const VALID_APP_RUNTIME_TYPES = new Set([
  'browser',
  'pwa_standalone',
  'pwa_fullscreen',
  'pwa_minimal_ui',
  'pwa_wco',
  'ios_standalone',
  'android_twa',
  'android_apk',
  'related_app',
  'session_installed',
]);

const CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const MAX_CODE_VERIFY_ATTEMPTS = 5;
const EMAIL_VERIFICATION_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const PASSWORD_RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const SESSION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const AUTO_LOGIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_EMAIL_SENDS_PER_IP_WINDOW = 15;
const MAX_USERNAME_CHECKS_PER_IP_WINDOW = 60;
const MAX_NICKNAME_CHECKS_PER_IP_WINDOW = 90;

// Ephemeral fallback secret when AUTH_TOKEN_SECRET is unset and Firestore config is unreachable
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
let cachedPersistentSigningSecret: string | null = null;
let signingSecretLoadPromise: Promise<string> | null = null;

function getSigningSecret(): string {
  const configured = (process.env.AUTH_TOKEN_SECRET || '').trim();
  if (configured.length >= 16) return configured;
  if (cachedPersistentSigningSecret) return cachedPersistentSigningSecret;
  return EPHEMERAL_SECRET;
}

export async function ensureSigningSecretLoaded(): Promise<string> {
  const configured = (process.env.AUTH_TOKEN_SECRET || '').trim();
  if (configured.length >= 16) return configured;
  if (cachedPersistentSigningSecret) return cachedPersistentSigningSecret;
  if (!signingSecretLoadPromise) {
    signingSecretLoadPromise = getOrCreatePersistentRuntimeSecret('session_signing_secret')
      .then((secret) => {
        cachedPersistentSigningSecret = secret;
        return secret;
      })
      .catch(() => EPHEMERAL_SECRET)
      .finally(() => {
        signingSecretLoadPromise = null;
      });
  }
  return signingSecretLoadPromise;
}

function respondRouteError(
  res: express.Response,
  err: unknown,
  fallbackMessage: string,
  options?: { useOkField?: boolean; extra?: Record<string, unknown> }
): void {
  const isPerm = err instanceof PersistentDbPermissionError;
  const isQuota = err instanceof PersistentDbQuotaExceededError;
  const status = isPerm ? 503 : isQuota ? 429 : 500;
  const message = isPerm || isQuota ? err.message : fallbackMessage;
  const codeField = isPerm ? { code: err.code } : isQuota ? { code: err.code, quotaExceeded: true } : {};
  if (options?.useOkField) {
    res.status(status).json({
      ok: false,
      ...codeField,
      ...(options.extra || {}),
      message,
    });
    return;
  }
  res.status(status).json({
    success: false,
    ...codeField,
    ...(options?.extra || {}),
    message,
  });
}

function areStringMapsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

// ============================================================================
// Verification Code & Token Helpers
// ============================================================================

interface PendingEmailCodeEntry {
  email: string;
  codeDigest: string;
  expiresAt: number;
  sentAt: number;
  attempts: number;
}

const pendingEmailCodes = new Map<string, PendingEmailCodeEntry>();
const consumedVerificationTokenJtis = new Map<string, number>();
const sendRateLimitByIp = new Map<string, number[]>();
const usernameCheckRateLimitByIp = new Map<string, number[]>();
const nicknameCheckRateLimitByIp = new Map<string, number[]>();
const passwordVerifyFailuresByUser = new Map<string, number[]>();
const PASSWORD_VERIFY_WINDOW_MS = 5 * 60 * 1000;
const MAX_PASSWORD_VERIFY_FAILURES = 5;
const MEMBER_INFO_REAUTH_TTL_MS = 10 * 60 * 1000;

function cleanupTransientAuthMaps(): void {
  const now = Date.now();
  pendingEmailCodes.forEach((entry, key) => {
    if (entry.expiresAt <= now) {
      pendingEmailCodes.delete(key);
    }
  });
  consumedVerificationTokenJtis.forEach((exp, jti) => {
    if (exp <= now) {
      consumedVerificationTokenJtis.delete(jti);
    }
  });
  sendRateLimitByIp.forEach((timestamps, ip) => {
    const active = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (active.length === 0) {
      sendRateLimitByIp.delete(ip);
    } else {
      sendRateLimitByIp.set(ip, active);
    }
  });
  usernameCheckRateLimitByIp.forEach((timestamps, ip) => {
    const active = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (active.length === 0) {
      usernameCheckRateLimitByIp.delete(ip);
    } else {
      usernameCheckRateLimitByIp.set(ip, active);
    }
  });
  nicknameCheckRateLimitByIp.forEach((timestamps, ip) => {
    const active = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (active.length === 0) {
      nicknameCheckRateLimitByIp.delete(ip);
    } else {
      nicknameCheckRateLimitByIp.set(ip, active);
    }
  });
  passwordVerifyFailuresByUser.forEach((timestamps, userId) => {
    const active = timestamps.filter((ts) => now - ts < PASSWORD_VERIFY_WINDOW_MS);
    if (active.length === 0) {
      passwordVerifyFailuresByUser.delete(userId);
    } else {
      passwordVerifyFailuresByUser.set(userId, active);
    }
  });
}

function hmacHex(purpose: string, value: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(`${purpose}:${value}`)
    .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length === 0 || bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return email.length >= 5 && email.length <= 254 && EMAIL_REGEX.test(email);
}

function validateUsername(raw: unknown): {
  valid: boolean;
  username: string;
  normalizedUsername: string;
  message?: string;
} {
  const username = typeof raw === 'string' ? raw.trim() : '';
  const normalizedUsername = username.toLowerCase();
  if (!username) {
    return {
      valid: false,
      username: '',
      normalizedUsername: '',
      message: '아이디를 입력해주세요.',
    };
  }
  if (!USERNAME_REGEX.test(username)) {
    return {
      valid: false,
      username,
      normalizedUsername,
      message: '아이디는 영문 또는 숫자로 시작하는 4~20자의 영문·숫자·_·- 조합으로 입력해주세요.',
    };
  }
  if (RESERVED_USERNAMES.has(normalizedUsername)) {
    return {
      valid: false,
      username,
      normalizedUsername,
      message: '사용할 수 없는 예약어 아이디입니다. 다른 아이디를 입력해주세요.',
    };
  }
  return { valid: true, username, normalizedUsername };
}

function validateNickname(raw: unknown): {
  valid: boolean;
  nickname: string;
  normalizedNickname: string;
  message?: string;
} {
  const nickname = typeof raw === 'string' ? raw.trim() : '';
  const normalizedNickname = nickname.toLowerCase();
  if (!nickname) {
    return {
      valid: false,
      nickname: '',
      normalizedNickname: '',
      message: '별명을 입력해주세요.',
    };
  }
  if (nickname.length > 30) {
    return {
      valid: false,
      nickname,
      normalizedNickname,
      message: '별명은 1자 이상 30자 이하로 입력해주세요.',
    };
  }
  if (/[\x00-\x1F\x7F]/.test(nickname)) {
    return {
      valid: false,
      nickname,
      normalizedNickname,
      message: '별명에 사용할 수 없는 문자가 포함되어 있습니다.',
    };
  }
  return { valid: true, nickname, normalizedNickname };
}

function sanitizeProfileImage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) return undefined;
  if (trimmed.length > 320_000) return undefined;
  return trimmed;
}

function hashPasswordScrypt(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPasswordScrypt(password: string, salt: string, expectedHash: string): boolean {
  const derived = hashPasswordScrypt(password, salt);
  return timingSafeHexEqual(derived, expectedHash);
}

function generateTemporaryPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%';
  const all = upper + lower + digits + symbols;
  const chars = [
    upper[crypto.randomInt(0, upper.length)],
    lower[crypto.randomInt(0, lower.length)],
    digits[crypto.randomInt(0, digits.length)],
    symbols[crypto.randomInt(0, symbols.length)],
  ];
  while (chars.length < 10) {
    chars.push(all[crypto.randomInt(0, all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

function signPasswordResetToken(userId: string, email: string): string {
  const now = Date.now();
  const payload = {
    userId,
    email,
    jti: crypto.randomBytes(12).toString('hex'),
    iat: now,
    exp: now + PASSWORD_RESET_TOKEN_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`pr1.${payloadB64}`)
    .digest('base64url');
  return `pr1.${payloadB64}.${sig}`;
}

function verifyAndConsumePasswordResetToken(token: string): {
  valid: boolean;
  userId?: string;
  email?: string;
  message?: string;
} {
  cleanupTransientAuthMaps();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'pr1') {
    return { valid: false, message: '비밀번호 변경 인증 정보가 유효하지 않습니다. 다시 인증해주세요.' };
  }
  const [, payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`pr1.${payloadB64}`)
    .digest('base64url');
  const sigBufA = Buffer.from(providedSig, 'utf8');
  const sigBufB = Buffer.from(expectedSig, 'utf8');
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return { valid: false, message: '비밀번호 변경 인증 서명이 유효하지 않습니다. 다시 인증해주세요.' };
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      userId?: string;
      email?: string;
      jti?: string;
      exp?: number;
    };
    if (
      !decoded ||
      typeof decoded.userId !== 'string' ||
      !decoded.userId.startsWith('local_') ||
      typeof decoded.email !== 'string' ||
      typeof decoded.jti !== 'string' ||
      typeof decoded.exp !== 'number'
    ) {
      return { valid: false, message: '비밀번호 변경 인증 정보가 손상되었습니다.' };
    }
    if (decoded.exp <= Date.now()) {
      return {
        valid: false,
        message: '비밀번호 변경 유효시간이 만료되었습니다. 다시 인증해주세요.',
      };
    }
    if (consumedVerificationTokenJtis.has(decoded.jti)) {
      return { valid: false, message: '이미 사용된 비밀번호 변경 토큰입니다. 다시 인증해주세요.' };
    }
    consumedVerificationTokenJtis.set(decoded.jti, decoded.exp);
    return { valid: true, userId: decoded.userId, email: decoded.email };
  } catch {
    return { valid: false, message: '비밀번호 변경 인증 정보를 확인할 수 없습니다.' };
  }
}

function signEmailVerificationToken(email: string): string {
  const now = Date.now();
  const payload = {
    email,
    jti: crypto.randomBytes(12).toString('hex'),
    iat: now,
    exp: now + EMAIL_VERIFICATION_TOKEN_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`ev1.${payloadB64}`)
    .digest('base64url');
  return `ev1.${payloadB64}.${sig}`;
}

function verifyAndConsumeEmailVerificationToken(
  token: string,
  expectedEmail: string
): { valid: boolean; message?: string } {
  cleanupTransientAuthMaps();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'ev1') {
    return { valid: false, message: '이메일 인증이 완료되지 않았습니다. 인증번호를 다시 확인해주세요.' };
  }
  const [, payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`ev1.${payloadB64}`)
    .digest('base64url');
  const sigBufA = Buffer.from(providedSig, 'utf8');
  const sigBufB = Buffer.from(expectedSig, 'utf8');
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return { valid: false, message: '유효하지 않은 이메일 인증 정보입니다. 다시 인증해주세요.' };
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      email?: string;
      jti?: string;
      exp?: number;
    };
    if (
      !decoded ||
      typeof decoded.email !== 'string' ||
      typeof decoded.jti !== 'string' ||
      typeof decoded.exp !== 'number'
    ) {
      return { valid: false, message: '이메일 인증 정보가 손상되었습니다.' };
    }
    if (decoded.exp <= Date.now()) {
      return { valid: false, message: '이메일 인증 유효시간이 만료되었습니다. 다시 인증해주세요.' };
    }
    if (decoded.email !== expectedEmail) {
      return {
        valid: false,
        message: '인증받은 이메일 주소와 입력한 이메일 주소가 다릅니다. 다시 인증해주세요.',
      };
    }
    if (consumedVerificationTokenJtis.has(decoded.jti)) {
      return { valid: false, message: '이미 사용된 이메일 인증입니다. 다시 인증해주세요.' };
    }
    consumedVerificationTokenJtis.set(decoded.jti, decoded.exp);
    return { valid: true };
  } catch {
    return { valid: false, message: '이메일 인증 정보를 확인할 수 없습니다.' };
  }
}

function signMemberInfoReauthToken(userId: string): string {
  const now = Date.now();
  const payload = {
    userId,
    purpose: 'member_info_edit',
    iat: now,
    exp: now + MEMBER_INFO_REAUTH_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`mi1.${payloadB64}`)
    .digest('base64url');
  return `mi1.${payloadB64}.${sig}`;
}

function verifyMemberInfoReauthToken(
  token: string,
  expectedUserId: string
): { valid: boolean; message?: string } {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'mi1') {
    return { valid: false, message: '비밀번호 확인이 필요합니다. 다시 비밀번호를 입력해주세요.' };
  }
  const [, payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`mi1.${payloadB64}`)
    .digest('base64url');
  const sigBufA = Buffer.from(providedSig, 'utf8');
  const sigBufB = Buffer.from(expectedSig, 'utf8');
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return { valid: false, message: '비밀번호 인증 정보가 유효하지 않습니다. 다시 확인해주세요.' };
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      userId?: string;
      purpose?: string;
      exp?: number;
    };
    if (
      !decoded ||
      decoded.purpose !== 'member_info_edit' ||
      decoded.userId !== expectedUserId ||
      typeof decoded.exp !== 'number'
    ) {
      return { valid: false, message: '비밀번호 인증 정보가 일치하지 않습니다. 다시 확인해주세요.' };
    }
    if (decoded.exp <= Date.now()) {
      return {
        valid: false,
        message: '비밀번호 확인 유효시간이 만료되었습니다. 비밀번호를 다시 입력해주세요.',
      };
    }
    return { valid: true };
  } catch {
    return { valid: false, message: '비밀번호 인증 정보를 확인할 수 없습니다.' };
  }
}

interface NativeSessionPayload {
  userId: string;
  username: string;
  email: string;
  autoLogin?: boolean;
  iat: number;
  exp: number;
}

function signNativeSessionToken(user: StoredUserRecord, autoLogin = false): string {
  const now = Date.now();
  const ttlMs = autoLogin ? AUTO_LOGIN_SESSION_TTL_MS : SESSION_TOKEN_TTL_MS;
  const payload: NativeSessionPayload = {
    userId: user.id,
    username: user.username || user.identifier,
    email: user.email || '',
    autoLogin: Boolean(autoLogin),
    iat: now,
    exp: now + ttlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`nt1.${payloadB64}`)
    .digest('base64url');
  return `nt1.${payloadB64}.${sig}`;
}

function verifyNativeSessionToken(token: string): NativeSessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'nt1') return null;
  const [, payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(`nt1.${payloadB64}`)
    .digest('base64url');
  const sigBufA = Buffer.from(providedSig, 'utf8');
  const sigBufB = Buffer.from(expectedSig, 'utf8');
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return null;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as NativeSessionPayload;
    if (
      !decoded ||
      typeof decoded.userId !== 'string' ||
      !decoded.userId.startsWith('local_') ||
      typeof decoded.exp !== 'number' ||
      decoded.exp <= Date.now()
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isSecureRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return xfProto.includes('https');
}

function setNativeSessionCookie(
  req: express.Request,
  res: express.Response,
  token: string,
  autoLogin = false
): void {
  const secure = isSecureRequest(req);
  const attrs = [
    `${NATIVE_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/api',
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (autoLogin) {
    attrs.push(`Max-Age=${Math.floor(AUTO_LOGIN_SESSION_TTL_MS / 1000)}`);
  }
  if (secure) {
    attrs.push('Secure');
    attrs.push('Partitioned');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearNativeSessionCookie(req: express.Request, res: express.Response): void {
  const secure = isSecureRequest(req);
  const attrs = [
    `${NATIVE_SESSION_COOKIE_NAME}=`,
    'Path=/api',
    'HttpOnly',
    'Max-Age=0',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
    attrs.push('Partitioned');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function isTrustedCookieMutationOrigin(req: express.Request): boolean {
  const xrw = String(req.headers['x-requested-with'] || '').trim();
  if (xrw) return true;
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

export function extractNativeSessionFromRequest(req: express.Request): NativeSessionPayload | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    const verified = verifyNativeSessionToken(bearerToken);
    if (verified) return verified;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[NATIVE_SESSION_COOKIE_NAME];
  if (cookieToken) {
    const method = (req.method || 'GET').toUpperCase();
    if (
      (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') &&
      !isTrustedCookieMutationOrigin(req)
    ) {
      return null;
    }
    return verifyNativeSessionToken(cookieToken);
  }
  return null;
}

// ============================================================================
// Firebase Admin Google Account ID Token Verification (via Firebase Admin SDK)
// ============================================================================

async function verifyFirebaseAdminBearerToken(
  req: express.Request
): Promise<{ ok: boolean; email?: string; uid?: string }> {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return { ok: false };
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return { ok: false };

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (
      typeof decoded.email !== 'string' ||
      decoded.email.toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL.toLowerCase() ||
      decoded.email_verified !== true
    ) {
      return { ok: false };
    }
    return { ok: true, email: decoded.email, uid: decoded.uid };
  } catch {
    return { ok: false };
  }
}

// ============================================================================
// Real Email Verification Code Delivery (Resend / SMTP / Gmail App Password)
// ============================================================================

export type VerificationEmailSender = (params: {
  to: string;
  code: string;
  expiresMinutes: number;
  purpose?: VerificationCodePurpose;
}) => Promise<void>;

function getVerificationEmailCopy(purpose: VerificationCodePurpose = 'register'): {
  heading: string;
  description: string;
  subjectPrefix: string;
  textLabel: string;
} {
  if (purpose === 'find_id') {
    return {
      heading: 'MintonMatchMaker 아이디 찾기 인증',
      description: '아이디 찾기를 진행하시려면 아래 6자리 인증키를 앱 화면에 입력해주세요.',
      subjectPrefix: '[MintonMatchMaker] 아이디 찾기 인증번호',
      textLabel: '아이디 찾기',
    };
  }
  if (purpose === 'find_password') {
    return {
      heading: 'MintonMatchMaker 비밀번호 찾기 인증',
      description: '비밀번호 찾기를 진행하시려면 아래 6자리 인증키를 앱 화면에 입력해주세요.',
      subjectPrefix: '[MintonMatchMaker] 비밀번호 찾기 인증번호',
      textLabel: '비밀번호 찾기',
    };
  }
  return {
    heading: 'MintonMatchMaker 이메일 인증',
    description: '새 계정 만들기를 진행하시려면 아래 6자리 인증번호를 앱 화면에 입력해주세요.',
    subjectPrefix: '[MintonMatchMaker] 이메일 인증번호',
    textLabel: '회원가입 이메일',
  };
}

function buildVerificationEmailHtml(
  code: string,
  expiresMinutes: number,
  purpose: VerificationCodePurpose = 'register'
): string {
  const escapedCode = code.replace(/[^0-9]/g, '');
  const copy = getVerificationEmailCopy(purpose);
  return `<!doctype html>
<html lang="ko">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:440px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;text-align:center;">
    <h2 style="margin:0 0 8px;font-size:20px;color:#0f172a;">${copy.heading}</h2>
    <p style="margin:0 0 20px;font-size:14px;color:#475569;line-height:1.6;">
      ${copy.description}
    </p>
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:18px;margin-bottom:18px;">
      <span style="font-size:32px;font-weight:800;letter-spacing:8px;color:#0064e0;font-family:monospace;">${escapedCode}</span>
    </div>
    <p style="margin:0;font-size:12px;color:#64748b;line-height:1.5;">
      이 인증번호는 발송 시점으로부터 <strong>${expiresMinutes}분</strong> 동안 유효합니다.<br />
      본인이 요청하지 않은 경우 이 메일을 무시해주세요.
    </p>
  </div>
</body>
</html>`;
}

function resolveGmailCredentials(): { user: string; pass: string } | null {
  const rawPass = (process.env.GMAIL_APP_PASSWORD || '').trim();
  const cleanPass = rawPass.replace(/\s+/g, '');
  if (!cleanPass) return null;
  const user = (process.env.GMAIL_USER || BOOTSTRAP_ADMIN_EMAIL).trim();
  if (!user) return null;
  return { user, pass: cleanPass };
}

function isMailProviderConfigured(): boolean {
  if (resolveGmailCredentials()) return true;
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  if (smtpHost && smtpUser && smtpPass) return true;
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) return true;
  return false;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendRealEmailMessage(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  // 1) Primary: Gmail SMTP (Google App Password)
  const gmailCreds = resolveGmailCredentials();
  if (gmailCreds) {
    const customFrom = (process.env.SMTP_FROM || process.env.MAIL_FROM || '').trim();
    const from = customFrom || `"MintonMatchMaker" <${gmailCreds.user}>`;
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user: gmailCreds.user, pass: gmailCreds.pass },
    });
    await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return;
  }

  // 2) Fallback: Generic SMTP
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim().replace(/\s+/g, '');
  if (smtpHost && smtpUser && smtpPass) {
    const smtpPort = Number(process.env.SMTP_PORT) || 465;
    const smtpSecureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
    const secure = smtpSecureEnv ? smtpSecureEnv === 'true' : smtpPort === 465;
    const from =
      (process.env.SMTP_FROM || process.env.MAIL_FROM || '').trim() ||
      `"MintonMatchMaker" <${smtpUser}>`;
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure,
      auth: { user: smtpUser, pass: smtpPass },
    });
    await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return;
  }

  // 3) Fallback: Resend API
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    const from =
      (process.env.MAIL_FROM || process.env.SMTP_FROM || '').trim() ||
      'MintonMatchMaker <onboarding@resend.dev>';
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        html: params.html,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Resend API error (${resp.status})`);
    }
    return;
  }

  const err = new Error('MAIL_NOT_CONFIGURED');
  (err as Error & { code?: string }).code = 'MAIL_NOT_CONFIGURED';
  throw err;
}

async function sendRealVerificationEmail(params: {
  to: string;
  code: string;
  expiresMinutes: number;
  purpose?: VerificationCodePurpose;
}): Promise<void> {
  const purpose = params.purpose || 'register';
  const copy = getVerificationEmailCopy(purpose);
  const subject = `${copy.subjectPrefix} ${params.code}`;
  const text = `MintonMatchMaker ${copy.textLabel} 인증번호는 [${params.code}] 입니다. ${params.expiresMinutes}분 이내에 입력해주세요.`;
  const html = buildVerificationEmailHtml(params.code, params.expiresMinutes, purpose);
  await sendRealEmailMessage({ to: params.to, subject, text, html });
}

function buildApprovalDecisionEmailHtml(params: {
  displayName: string;
  accountLabel: string;
  decision: 'approved' | 'rejected';
}): string {
  const safeName = escapeHtml(params.displayName || '회원');
  const safeAccount = escapeHtml(params.accountLabel || '');
  const isApproved = params.decision === 'approved';
  const badgeColor = isApproved ? '#059669' : '#e11d48';
  const badgeBg = isApproved ? '#ecfdf5' : '#fff1f2';
  const badgeText = isApproved ? '가입 승인 완료' : '가입 승인 거부';
  const headline = isApproved
    ? '회원가입이 승인되었습니다'
    : '회원가입 승인 결과를 안내드립니다';
  const bodyCopy = isApproved
    ? '관리자가 회원님의 가입 요청을 승인했습니다. 이제 MintonMatchMaker 앱에 로그인하여 모든 기능을 이용하실 수 있습니다.'
    : '관리자 검토 결과 회원님의 가입 요청이 거부되었습니다. 자세한 사항은 클럽 관리자에게 문의해주세요.';

  return `<!DOCTYPE html>
<html lang="ko">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans KR',sans-serif;color:#0f172a;">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;box-shadow:0 4px 16px rgba(15,23,42,0.06);">
    <div style="padding:20px 24px;background:#0f172a;color:#ffffff;">
      <div style="font-size:18px;font-weight:800;letter-spacing:-0.02em;">MintonMatchMaker</div>
      <div style="font-size:12px;color:#94a3b8;margin-top:4px;">회원가입 승인 안내</div>
    </div>
    <div style="padding:24px;">
      <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgeBg};color:${badgeColor};font-size:12px;font-weight:700;margin-bottom:12px;">
        ${badgeText}
      </div>
      <h1 style="margin:0 0 12px 0;font-size:18px;font-weight:800;color:#0f172a;">${headline}</h1>
      <p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#334155;">
        안녕하세요, <strong>${safeName}</strong>님.<br />
        ${bodyCopy}
      </p>
      ${
        safeAccount
          ? `<div style="padding:12px 14px;border-radius:10px;background:#f1f5f9;border:1px solid #e2e8f0;font-size:13px;color:#334155;margin-bottom:16px;">
              <strong>가입 계정:</strong> ${safeAccount}
            </div>`
          : ''
      }
      <p style="margin:0;font-size:12px;color:#64748b;line-height:1.5;">
        본 메일은 MintonMatchMaker 회원가입 승인 처리 결과 안내를 위해 자동 발송되었습니다.
      </p>
    </div>
  </div>
</body>
</html>`;
}

async function sendApprovalDecisionEmail(params: {
  to: string;
  displayName: string;
  username?: string;
  accountType?: 'local' | 'google';
  decision: 'approved' | 'rejected';
}): Promise<{ sent: boolean; warning?: string }> {
  const to = normalizeEmail(params.to);
  if (!isValidEmail(to)) {
    return { sent: false, warning: '수신 가능한 이메일 주소가 없어 알림 메일을 발송하지 못했습니다.' };
  }
  const isApproved = params.decision === 'approved';
  const accountLabel =
    params.accountType === 'local' && params.username
      ? `${params.username} (${to})`
      : to;
  const subject = isApproved
    ? '[MintonMatchMaker] 회원가입이 승인되었습니다'
    : '[MintonMatchMaker] 회원가입 승인 결과 안내';
  const text = isApproved
    ? `안녕하세요, ${params.displayName || '회원'}님. MintonMatchMaker 회원가입(${accountLabel})이 관리자에 의해 승인되었습니다. 이제 로그인하여 서비스를 이용하실 수 있습니다.`
    : `안녕하세요, ${params.displayName || '회원'}님. MintonMatchMaker 회원가입(${accountLabel})이 관리자 검토 결과 거부되었습니다. 자세한 사항은 클럽 관리자에게 문의해주세요.`;
  const html = buildApprovalDecisionEmailHtml({
    displayName: params.displayName || '회원',
    accountLabel,
    decision: params.decision,
  });

  if (!isMailProviderConfigured()) {
    return {
      sent: false,
      warning: '메일 발송 서버(SMTP/Resend)가 설정되지 않아 상태만 변경되었습니다.',
    };
  }
  try {
    await sendRealEmailMessage({ to, subject, text, html });
    return { sent: true };
  } catch (err) {
    console.error('Approval decision email send failed:', err);
    return {
      sent: false,
      warning: '승인 상태는 저장되었으나 안내 이메일 발송 중 오류가 발생했습니다.',
    };
  }
}

function isRecordApproved(record: StoredUserRecord): boolean {
  return record.approvalStatus !== 'pending' && record.approvalStatus !== 'rejected';
}

function getUnapprovedStatusMessage(status?: string): string {
  if (status === 'rejected') {
    return '가입 승인이 거부된 계정입니다. 관리자에게 문의해주세요.';
  }
  return '관리자의 승인후 이용 가능 합니다.';
}

// ============================================================================
// Data Serialization & Cloud Envelope Helpers
// ============================================================================

function computeProfileStatsFromDataMap(data: Record<string, string> | undefined | null): {
  masterMemberCount: number;
  workoutDateCount: number;
  playerCount: number;
} {
  const safeData = data && typeof data === 'object' ? data : {};
  const masterMembers = safeJsonParse<unknown[]>(
    safeData.minton_matchmaker_master_members_v1,
    []
  );
  const viewingDateRaw = safeData.minton_matchmaker_viewing_workout_date_v1;
  const isViewingPastDate =
    typeof viewingDateRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(viewingDateRaw.trim());
  const todayStash = safeJsonParse<{
    players?: unknown[];
    courts?: unknown[];
    activeMatches?: unknown[];
    queuedMatches?: unknown[];
    roundHistory?: unknown[];
  } | null>(safeData.minton_matchmaker_today_live_stash_v1, null);
  const currentPlayers = safeJsonParse<unknown[]>(safeData.minton_matchmaker_players_v1, []);
  const todayPlayers =
    isViewingPastDate && todayStash && Array.isArray(todayStash.players)
      ? todayStash.players
      : currentPlayers;

  const workoutRecords = safeJsonParse<Record<string, Record<string, unknown>>>(
    safeData.minton_matchmaker_workout_records_v1,
    {}
  );
  const recordedDateKeys = new Set<string>();
  if (workoutRecords && typeof workoutRecords === 'object' && !Array.isArray(workoutRecords)) {
    for (const [dateKey, rec] of Object.entries(workoutRecords)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !rec || typeof rec !== 'object') continue;
      const hasContent =
        (Array.isArray(rec.players) && rec.players.length > 0) ||
        (Array.isArray(rec.activeMatches) && rec.activeMatches.length > 0) ||
        (Array.isArray(rec.queuedMatches) && rec.queuedMatches.length > 0) ||
        (Array.isArray(rec.roundHistory) && rec.roundHistory.length > 0);
      if (hasContent) recordedDateKeys.add(dateKey);
    }
  }
  const hasTodayLiveContent =
    (Array.isArray(todayPlayers) && todayPlayers.length > 0) ||
    (isViewingPastDate &&
      todayStash &&
      ((Array.isArray(todayStash.activeMatches) && todayStash.activeMatches.length > 0) ||
        (Array.isArray(todayStash.queuedMatches) && todayStash.queuedMatches.length > 0) ||
        (Array.isArray(todayStash.roundHistory) && todayStash.roundHistory.length > 0))) ||
    (!isViewingPastDate &&
      (safeJsonParse<unknown[]>(safeData.minton_matchmaker_active_matches_v1, []).length > 0 ||
        safeJsonParse<unknown[]>(safeData.minton_matchmaker_queued_matches_v1, []).length > 0 ||
        safeJsonParse<unknown[]>(safeData.minton_matchmaker_round_history_v1, []).length > 0));
  if (hasTodayLiveContent) {
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;
    recordedDateKeys.add(todayKey);
  }

  return {
    masterMemberCount: Array.isArray(masterMembers) ? masterMembers.length : 0,
    workoutDateCount: recordedDateKeys.size,
    playerCount: Array.isArray(todayPlayers) ? todayPlayers.length : 0,
  };
}

function toPublicAuthUser(
  record: StoredUserRecord,
  overrideStats?: { masterMemberCount: number; workoutDateCount: number; playerCount: number }
) {
  const username =
    record.username ||
    (record.identifier && !record.identifier.includes('@') ? record.identifier : undefined);
  const profileStats =
    overrideStats ??
    (typeof record.masterMemberCount === 'number' ||
    typeof record.workoutDateCount === 'number' ||
    typeof record.playerCount === 'number'
      ? {
          masterMemberCount: record.masterMemberCount ?? 0,
          workoutDateCount: record.workoutDateCount ?? 0,
          playerCount: record.playerCount ?? 0,
        }
      : undefined);
  return {
    id: record.id,
    identifier: username || record.email || record.identifier,
    username,
    email: record.email,
    googleUid: record.googleUid,
    googleEmail: record.googleEmail,
    googleLinkedAt: record.googleLinkedAt,
    displayName: record.displayName,
    nickname: record.nickname,
    profileImage: record.profileImage,
    role: 'user' as const,
    approvalStatus: record.approvalStatus || ('approved' as const),
    approvalReviewedAt: record.approvalReviewedAt,
    accountType: 'local' as const,
    gender: record.gender,
    ageGroup: record.ageGroup,
    birthDate: record.birthDate,
    birthYear:
      record.birthYear ??
      (record.birthDate && /^\d{8}$/.test(record.birthDate)
        ? Number(record.birthDate.slice(0, 4))
        : undefined),
    introRegion: record.introRegion,
    introClub: record.introClub,
    introJoinSource: record.introJoinSource,
    introMessage: record.introMessage,
    emailVerified: Boolean(record.emailVerified),
    autoLoginEnabled: Boolean(record.autoLoginEnabled),
    mustChangePassword: Boolean(record.mustChangePassword),
    termsAgreedAt: record.termsAgreedAt,
    privacyAgreedAt: record.privacyAgreedAt,
    termsVersion: record.termsVersion,
    ...(profileStats ? { profileStats } : {}),
    ...(typeof record.appInstalled === 'boolean' || record.appRuntimeType
      ? {
          appInstallStatus: {
            installed: Boolean(record.appInstalled),
            runtimeType: record.appRuntimeType || (record.appInstalled ? 'pwa_standalone' : 'browser'),
            ...(typeof record.appInstalledAt === 'number'
              ? { installedAt: record.appInstalledAt }
              : {}),
          },
        }
      : {}),
    createdAt: record.createdAt,
  };
}

function hasNonEmptyJsonArray(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '[]') return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

function hasNonEmptyJsonObject(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '{}') return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0
    );
  } catch {
    return false;
  }
}

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}

function buildAdminSummaryFromLocalRecord(
  record: StoredUserRecord,
  envelope: StoredUserDataEnvelope | null
) {
  const data = envelope?.data || {};
  const masterMembers = safeJsonParse<unknown[]>(data.minton_matchmaker_master_members_v1, []);
  const players = safeJsonParse<unknown[]>(data.minton_matchmaker_players_v1, []);
  const courts = safeJsonParse<unknown[]>(data.minton_matchmaker_courts_v1, []);
  const roundHistory = safeJsonParse<Array<{ matches?: unknown[] }>>(
    data.minton_matchmaker_round_history_v1,
    []
  );
  const workoutRecords = safeJsonParse<Record<string, unknown>>(
    data.minton_matchmaker_workout_records_v1,
    {}
  );
  const completedMatchCount = Array.isArray(roundHistory)
    ? roundHistory.reduce((sum, r) => sum + (Array.isArray(r?.matches) ? r.matches.length : 0), 0)
    : 0;

  return {
    ...toPublicAuthUser(record),
    hasCloudData: Boolean(envelope && Object.keys(data).length > 0),
    lastSyncedAt: envelope?.updatedAt ?? null,
    meetupName: typeof data.minton_matchmaker_meetup_name_v1 === 'string'
      ? data.minton_matchmaker_meetup_name_v1
      : '',
    masterMemberCount: Array.isArray(masterMembers) ? masterMembers.length : 0,
    playerCount: Array.isArray(players) ? players.length : 0,
    courtCount: Array.isArray(courts) ? courts.length : 0,
    workoutDateCount:
      workoutRecords && typeof workoutRecords === 'object' && !Array.isArray(workoutRecords)
        ? Object.keys(workoutRecords).length
        : 0,
    completedMatchCount,
  };
}

function buildAdminDetailFromLocalRecord(
  record: StoredUserRecord,
  envelope: StoredUserDataEnvelope | null
) {
  const data = envelope?.data || {};
  const summary = buildAdminSummaryFromLocalRecord(record, envelope);
  const masterMembers = safeJsonParse<
    Array<{
      id: string;
      name: string;
      gender: 'M' | 'F';
      tier: 'A' | 'B' | 'C' | 'D' | 'E';
      registeredAt?: number;
      createdAt?: number;
    }>
  >(data.minton_matchmaker_master_members_v1, []);
  const players = safeJsonParse<
    Array<{
      id: string;
      name: string;
      gender: string;
      tier: string;
      gamesPlayed?: number;
      matchesPlayed?: number;
      active?: boolean;
      isActive?: boolean;
    }>
  >(data.minton_matchmaker_players_v1, []);
  const courts = safeJsonParse<Array<{ courtNumber?: number; name?: string }>>(
    data.minton_matchmaker_courts_v1,
    []
  );
  const roundHistory = safeJsonParse<
    Array<{ round?: number; roundNumber?: number; matches?: unknown[] }>
  >(data.minton_matchmaker_round_history_v1, []);
  const workoutRecords = safeJsonParse<
    Record<
      string,
      {
        date?: string;
        updatedAt?: number;
        meetupName?: string;
        players?: unknown[];
        roundHistory?: Array<{ matches?: unknown[] }>;
      }
    >
  >(data.minton_matchmaker_workout_records_v1, {});

  return {
    user: summary,
    db: {
      updatedAt: envelope?.updatedAt ?? null,
      meetupName: summary.meetupName,
      masterMembers: Array.isArray(masterMembers) ? masterMembers : [],
      players: Array.isArray(players) ? players : [],
      courts: Array.isArray(courts) ? courts : [],
      roundHistory: Array.isArray(roundHistory) ? roundHistory : [],
      workoutRecords:
        workoutRecords && typeof workoutRecords === 'object' && !Array.isArray(workoutRecords)
          ? workoutRecords
          : {},
      rawData: data,
    },
  };
}

function sanitizeIncomingStorageMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  for (const [k, v] of entries) {
    if (typeof k === 'string' && k.length > 0 && k.length <= 120 && typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

function generateNativeShareCode(): string {
  return `n_${crypto.randomBytes(9).toString('base64url')}`;
}

function getClientIp(req: express.Request): string {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.ip || 'unknown';
}

// ============================================================================
// Route Registration
// ============================================================================

export function registerNativeAuthRoutes(
  app: express.Express,
  envScope: DbEnvScope,
  options?: {
    mailSender?: VerificationEmailSender;
    verifyAdmin?: (req: express.Request) => Promise<{ ok: boolean; email?: string; uid?: string }>;
  }
): void {
  const sendEmailFn: VerificationEmailSender = options?.mailSender || sendRealVerificationEmail;
  const verifyAdminFn = options?.verifyAdmin || verifyFirebaseAdminBearerToken;

  // --------------------------------------------------------------------------
  // 1) 6-Digit Email Verification Code: Registration, Find ID, and Find Password
  // --------------------------------------------------------------------------
  const handleMailSendError = (res: express.Response, err: unknown) => {
    if (err instanceof PersistentDbPermissionError) {
      respondRouteError(res, err, err.message);
      return;
    }
    const errCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    const responseCode =
      typeof err === 'object' && err !== null && 'responseCode' in err
        ? Number((err as { responseCode?: unknown }).responseCode)
        : 0;
    if (errCode === 'MAIL_NOT_CONFIGURED') {
      res.status(503).json({
        success: false,
        code: 'MAIL_NOT_CONFIGURED',
        message:
          'Gmail 발송 설정이 아직 등록되지 않았습니다. AI Studio 설정(Secrets)에 GMAIL_USER와 GMAIL_APP_PASSWORD를 등록해주세요.',
      });
      return;
    }
    console.error('Failed to send verification email:', err);
    if (errCode === 'EAUTH' || responseCode === 535) {
      res.status(502).json({
        success: false,
        message:
          'Gmail 인증에 실패했습니다. 일반 비밀번호가 아닌 Google 2단계 인증 16자리 앱 비밀번호(GMAIL_APP_PASSWORD)가 정확한지 확인해주세요.',
      });
      return;
    }
    res.status(502).json({
      success: false,
      message: 'Gmail 인증 메일 발송 중 오류가 발생했습니다. 이메일 주소와 Gmail 설정을 확인해주세요.',
    });
  };

  const issuePersistentEmailCode = async (params: {
    req: express.Request;
    res: express.Response;
    purpose: VerificationCodePurpose;
    email: string;
    userId?: string;
    successMessage: string;
  }): Promise<void> => {
    const { req, res, purpose, email, userId, successMessage } = params;
    const now = Date.now();
    const prevEntry = await getVerificationCodeInEnv(envScope, purpose, email);
    if (prevEntry && !prevEntry.consumed && now - prevEntry.sentAt < RESEND_COOLDOWN_MS) {
      const retryAfterSec = Math.ceil((RESEND_COOLDOWN_MS - (now - prevEntry.sentAt)) / 1000);
      res.status(429).json({
        success: false,
        retryAfterSec,
        message: `인증번호는 ${retryAfterSec}초 후에 다시 요청할 수 있습니다.`,
      });
      return;
    }

    const ip = getClientIp(req);
    const ipHistory = (sendRateLimitByIp.get(ip) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    if (ipHistory.length >= MAX_EMAIL_SENDS_PER_IP_WINDOW) {
      res.status(429).json({
        success: false,
        message: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.',
      });
      return;
    }

    if (!options?.mailSender && !isMailProviderConfigured()) {
      res.status(503).json({
        success: false,
        code: 'MAIL_NOT_CONFIGURED',
        message:
          'Gmail 발송 설정이 아직 등록되지 않았습니다. AI Studio 설정(Secrets)에 GMAIL_USER와 GMAIL_APP_PASSWORD(Google 2단계 인증 16자리 앱 비밀번호)를 등록해주세요.',
      });
      return;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    await sendEmailFn({
      to: email,
      code,
      expiresMinutes: Math.round(CODE_TTL_MS / 60_000),
      purpose,
    });

    await ensureSigningSecretLoaded();
    const codeDigest = hmacHex(`email_code_${purpose}`, `${email}:${code}`);
    await saveVerificationCodeInEnv(envScope, {
      purpose,
      email,
      userId,
      codeDigest,
      expiresAt: now + CODE_TTL_MS,
      sentAt: now,
      attempts: 0,
      consumed: false,
    });

    // Keep in-memory mirror for fast fallback compatibility
    if (purpose === 'register') {
      pendingEmailCodes.set(email, {
        email,
        codeDigest,
        expiresAt: now + CODE_TTL_MS,
        sentAt: now,
        attempts: 0,
      });
    }

    ipHistory.push(now);
    sendRateLimitByIp.set(ip, ipHistory);

    res.json({
      success: true,
      expiresInSec: Math.round(CODE_TTL_MS / 1000),
      resendCooldownSec: Math.round(RESEND_COOLDOWN_MS / 1000),
      message: successMessage,
    });
  };

  const verifyPersistentEmailCode = async (params: {
    purpose: VerificationCodePurpose;
    email: string;
    code: string;
  }): Promise<
    | { ok: true; userId?: string }
    | { ok: false; status: number; message: string }
  > => {
    const { purpose, email, code } = params;
    await ensureSigningSecretLoaded();
    const entry = await getVerificationCodeInEnv(envScope, purpose, email);
    if (!entry || entry.consumed || entry.expiresAt <= Date.now()) {
      if (entry) {
        await deleteVerificationCodeInEnv(envScope, purpose, email).catch(() => {});
      }
      return {
        ok: false,
        status: 400,
        message: '인증키가 만료되었거나 존재하지 않습니다. 인증키를 다시 요청해주세요.',
      };
    }

    if (entry.attempts >= MAX_CODE_VERIFY_ATTEMPTS) {
      await deleteVerificationCodeInEnv(envScope, purpose, email).catch(() => {});
      return {
        ok: false,
        status: 429,
        message: '인증 시도 횟수를 초과했습니다. 인증키를 다시 요청해주세요.',
      };
    }

    const candidateDigest = hmacHex(`email_code_${purpose}`, `${email}:${code}`);
    if (!timingSafeHexEqual(candidateDigest, entry.codeDigest)) {
      const nextAttempts = entry.attempts + 1;
      const remaining = Math.max(0, MAX_CODE_VERIFY_ATTEMPTS - nextAttempts);
      if (remaining === 0) {
        await deleteVerificationCodeInEnv(envScope, purpose, email).catch(() => {});
        return {
          ok: false,
          status: 429,
          message: '인증키를 5회 잘못 입력하여 만료되었습니다. 인증키를 다시 요청해주세요.',
        };
      }
      await saveVerificationCodeInEnv(envScope, {
        purpose,
        email,
        userId: entry.userId,
        codeDigest: entry.codeDigest,
        expiresAt: entry.expiresAt,
        sentAt: entry.sentAt,
        attempts: nextAttempts,
        consumed: false,
      });
      return {
        ok: false,
        status: 400,
        message: `인증키가 일치하지 않습니다. (남은 시도 ${remaining}회)`,
      };
    }

    await deleteVerificationCodeInEnv(envScope, purpose, email);
    if (purpose === 'register') {
      pendingEmailCodes.delete(email);
    }
    return { ok: true, userId: entry.userId };
  };

  app.post('/api/auth/email-code/send', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const email = normalizeEmail(req.body?.email);
      if (!isValidEmail(email)) {
        res.status(400).json({
          success: false,
          message: '올바른 이메일 주소를 입력해주세요.',
        });
        return;
      }

      const existing = await findUserByEmailInEnv(envScope, email);
      if (existing) {
        res.status(409).json({
          success: false,
          message: '이미 가입된 이메일 주소입니다. 로그인 화면에서 로그인해주세요.',
        });
        return;
      }

      await issuePersistentEmailCode({
        req,
        res,
        purpose: 'register',
        email,
        successMessage: '입력하신 이메일 주소로 6자리 인증번호를 발송했습니다.',
      });
    } catch (err) {
      handleMailSendError(res, err);
    }
  });

  app.post('/api/auth/email-code/verify', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const email = normalizeEmail(req.body?.email);
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

      if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
        res.status(400).json({
          success: false,
          message: '이메일 주소와 6자리 숫자 인증번호를 정확히 입력해주세요.',
        });
        return;
      }

      const check = await verifyPersistentEmailCode({
        purpose: 'register',
        email,
        code,
      });
      if (!check.ok) {
        res.status(check.status).json({
          success: false,
          message: check.message,
        });
        return;
      }

      const verificationToken = signEmailVerificationToken(email);
      res.json({
        success: true,
        verificationToken,
        expiresInSec: Math.round(EMAIL_VERIFICATION_TOKEN_TTL_MS / 1000),
        message: '이메일 인증이 완료되었습니다.',
      });
    } catch (err) {
      respondRouteError(res, err, '이메일 인증 확인 중 오류가 발생했습니다.');
    }
  });

  // --------------------------------------------------------------------------
  // 1-B) Find ID (성명 + 이메일 일치 시 6자리 인증키 발송 -> 검증 시 아이디 확인)
  // --------------------------------------------------------------------------
  app.post('/api/auth/find-id/send-code', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const email = normalizeEmail(req.body?.email);

      if (!displayName || displayName.length > 80) {
        res.status(400).json({
          success: false,
          message: '가입하신 성명을 입력해주세요.',
        });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(400).json({
          success: false,
          message: '가입하신 올바른 이메일 주소를 입력해주세요.',
        });
        return;
      }

      const matched = await findNativeUserForIdRecoveryInEnv(envScope, displayName, email);
      if (!matched) {
        res.status(404).json({
          success: false,
          message: '입력하신 성명과 이메일이 일치하는 자체 가입 계정을 찾을 수 없습니다.',
        });
        return;
      }

      await issuePersistentEmailCode({
        req,
        res,
        purpose: 'find_id',
        email,
        userId: matched.id,
        successMessage: '회원정보가 확인되었습니다. 입력하신 이메일로 6자리 인증키를 발송했습니다.',
      });
    } catch (err) {
      handleMailSendError(res, err);
    }
  });

  app.post('/api/auth/find-id/verify-code', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const email = normalizeEmail(req.body?.email);
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

      if (!displayName || !isValidEmail(email) || !/^\d{6}$/.test(code)) {
        res.status(400).json({
          success: false,
          message: '성명, 이메일 주소, 6자리 숫자 인증키를 정확히 입력해주세요.',
        });
        return;
      }

      const matched = await findNativeUserForIdRecoveryInEnv(envScope, displayName, email);
      if (!matched) {
        res.status(404).json({
          success: false,
          message: '입력하신 성명과 이메일이 일치하는 계정을 찾을 수 없습니다.',
        });
        return;
      }

      const check = await verifyPersistentEmailCode({
        purpose: 'find_id',
        email,
        code,
      });
      if (!check.ok) {
        res.status(check.status).json({
          success: false,
          message: check.message,
        });
        return;
      }
      if (check.userId && check.userId !== matched.id) {
        res.status(400).json({
          success: false,
          message: '인증 요청 정보와 일치하지 않습니다. 다시 시도해주세요.',
        });
        return;
      }

      const foundUsername = matched.username || matched.identifier;
      res.json({
        success: true,
        username: foundUsername,
        displayName: matched.displayName,
        email: matched.email || email,
        createdAt: matched.createdAt,
        message: '인증이 완료되었습니다. 가입하신 아이디를 확인해주세요.',
      });
    } catch (err) {
      respondRouteError(res, err, '아이디 찾기 인증 확인 중 오류가 발생했습니다.');
    }
  });

  // --------------------------------------------------------------------------
  // 1-C) Find Password (성명 + 아이디 + 이메일 일치 시 6자리 인증키 발송 ->
  //      검증 시 임시 비밀번호 즉시 발급/DB 반영 + 바로 새 비밀번호 변경 지원)
  // --------------------------------------------------------------------------
  app.post('/api/auth/find-password/send-code', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const email = normalizeEmail(req.body?.email);

      if (!displayName || displayName.length > 80) {
        res.status(400).json({
          success: false,
          message: '가입하신 성명을 입력해주세요.',
        });
        return;
      }
      if (!username || username.length > 40) {
        res.status(400).json({
          success: false,
          message: '가입하신 아이디를 입력해주세요.',
        });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(400).json({
          success: false,
          message: '가입하신 올바른 이메일 주소를 입력해주세요.',
        });
        return;
      }

      const matched = await findNativeUserForPasswordRecoveryInEnv(
        envScope,
        displayName,
        username,
        email
      );
      if (!matched) {
        res.status(404).json({
          success: false,
          message:
            '입력하신 성명, 아이디, 이메일이 모두 일치하는 자체 가입 계정을 찾을 수 없습니다.',
        });
        return;
      }

      await issuePersistentEmailCode({
        req,
        res,
        purpose: 'find_password',
        email,
        userId: matched.id,
        successMessage: '회원정보가 확인되었습니다. 입력하신 이메일로 6자리 인증키를 발송했습니다.',
      });
    } catch (err) {
      handleMailSendError(res, err);
    }
  });

  app.post('/api/auth/find-password/verify-code', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const email = normalizeEmail(req.body?.email);
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

      if (!displayName || !username || !isValidEmail(email) || !/^\d{6}$/.test(code)) {
        res.status(400).json({
          success: false,
          message: '성명, 아이디, 이메일, 6자리 숫자 인증키를 정확히 입력해주세요.',
        });
        return;
      }

      const matched = await findNativeUserForPasswordRecoveryInEnv(
        envScope,
        displayName,
        username,
        email
      );
      if (!matched) {
        res.status(404).json({
          success: false,
          message: '입력하신 성명, 아이디, 이메일이 일치하는 계정을 찾을 수 없습니다.',
        });
        return;
      }

      const check = await verifyPersistentEmailCode({
        purpose: 'find_password',
        email,
        code,
      });
      if (!check.ok) {
        res.status(check.status).json({
          success: false,
          message: check.message,
        });
        return;
      }
      if (check.userId && check.userId !== matched.id) {
        res.status(400).json({
          success: false,
          message: '인증 요청 정보와 일치하지 않습니다. 다시 시도해주세요.',
        });
        return;
      }

      // Issue a ready-to-use temporary password and persist its scrypt hash to Firestore
      const now = Date.now();
      const temporaryPassword = generateTemporaryPassword();
      const newSalt = crypto.randomBytes(16).toString('hex');
      const newHash = hashPasswordScrypt(temporaryPassword, newSalt);

      await upsertUserRecordInEnv(envScope, {
        ...matched,
        passwordSalt: newSalt,
        passwordHash: newHash,
        passwordUpdatedAt: now,
        mustChangePassword: true,
        profileUpdatedAt: now,
      });

      const resetToken = signPasswordResetToken(matched.id, email);
      res.json({
        success: true,
        temporaryPassword,
        resetToken,
        expiresInSec: Math.round(PASSWORD_RESET_TOKEN_TTL_MS / 1000),
        username: matched.username || matched.identifier,
        displayName: matched.displayName,
        email: matched.email || email,
        message:
          '인증이 완료되었습니다. 바로 로그인할 수 있는 임시 비밀번호가 발급되어 계정에 반영되었습니다.',
      });
    } catch (err) {
      respondRouteError(res, err, '비밀번호 찾기 인증 확인 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/auth/find-password/reset', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const resetToken =
        typeof req.body?.resetToken === 'string' ? req.body.resetToken.trim() : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!resetToken) {
        res.status(400).json({
          success: false,
          message: '비밀번호 변경 인증 정보가 없습니다. 다시 인증해주세요.',
        });
        return;
      }
      if (newPassword.length < 8 || newPassword.length > 128) {
        res.status(400).json({
          success: false,
          message: '새 비밀번호는 8자 이상 128자 이하로 입력해주세요.',
        });
        return;
      }

      const tokenCheck = verifyAndConsumePasswordResetToken(resetToken);
      if (!tokenCheck.valid || !tokenCheck.userId) {
        res.status(400).json({
          success: false,
          message: tokenCheck.message || '비밀번호 변경 인증이 만료되었습니다.',
        });
        return;
      }

      const record = await findUserByIdInEnv(envScope, tokenCheck.userId);
      if (!record) {
        res.status(404).json({
          success: false,
          message: '계정을 찾을 수 없습니다.',
        });
        return;
      }

      const now = Date.now();
      const newSalt = crypto.randomBytes(16).toString('hex');
      const newHash = hashPasswordScrypt(newPassword, newSalt);
      await upsertUserRecordInEnv(envScope, {
        ...record,
        passwordSalt: newSalt,
        passwordHash: newHash,
        passwordUpdatedAt: now,
        mustChangePassword: false,
        profileUpdatedAt: now,
      });

      res.json({
        success: true,
        username: record.username || record.identifier,
        message: '새 비밀번호로 안전하게 변경되었습니다. 새 비밀번호로 로그인해주세요.',
      });
    } catch (err) {
      respondRouteError(res, err, '새 비밀번호 저장 중 오류가 발생했습니다.');
    }
  });

  // --------------------------------------------------------------------------
  // 2) Username Availability Check, Native Registration, Login, and Logout
  // --------------------------------------------------------------------------
  app.post('/api/auth/check-username', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const now = Date.now();
      const ip = getClientIp(req);
      const ipHistory = (usernameCheckRateLimitByIp.get(ip) || []).filter(
        (ts) => now - ts < RATE_LIMIT_WINDOW_MS
      );
      if (ipHistory.length >= MAX_USERNAME_CHECKS_PER_IP_WINDOW) {
        res.status(429).json({
          success: false,
          available: false,
          message: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.',
        });
        return;
      }
      ipHistory.push(now);
      usernameCheckRateLimitByIp.set(ip, ipHistory);

      const check = validateUsername(req.body?.username);
      if (!check.valid) {
        res.status(400).json({
          success: false,
          available: false,
          message: check.message,
        });
        return;
      }

      const existing = await findUserByUsernameInEnv(envScope, check.normalizedUsername);
      if (existing) {
        res.json({
          success: true,
          available: false,
          username: check.username,
          message: '이미 사용 중인 아이디입니다. 다른 아이디를 입력해주세요.',
        });
        return;
      }

      res.json({
        success: true,
        available: true,
        username: check.username,
        message: '사용 가능한 아이디입니다.',
      });
    } catch (err) {
      respondRouteError(res, err, '아이디 중복 확인 중 오류가 발생했습니다.', {
        extra: { available: false },
      });
    }
  });

  app.post('/api/auth/check-nickname', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      const now = Date.now();
      const ip = getClientIp(req);
      const ipHistory = (nicknameCheckRateLimitByIp.get(ip) || []).filter(
        (ts) => now - ts < RATE_LIMIT_WINDOW_MS
      );
      if (ipHistory.length >= MAX_NICKNAME_CHECKS_PER_IP_WINDOW) {
        res.status(429).json({
          success: false,
          available: false,
          message: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.',
        });
        return;
      }
      ipHistory.push(now);
      nicknameCheckRateLimitByIp.set(ip, ipHistory);

      const check = validateNickname(req.body?.nickname);
      if (!check.valid) {
        res.status(400).json({
          success: false,
          available: false,
          message: check.message,
        });
        return;
      }

      // Securely resolve caller identity so logged-in users checking their own nickname
      // (or admins editing a specific member) do not collide with the account being edited.
      let excludeUserId: string | undefined;
      try {
        await ensureSigningSecretLoaded();
        const nativeSession = extractNativeSessionFromRequest(req);
        if (nativeSession?.userId) {
          excludeUserId = nativeSession.userId;
        }
      } catch {
        // ignore unauthenticated native session lookup
      }

      if (!excludeUserId) {
        const authHeader = req.headers.authorization;
        const bearerToken =
          typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
            ? authHeader.slice(7).trim()
            : '';
        if (bearerToken && bearerToken.split('.').length === 3) {
          try {
            const decoded = await adminAuth.verifyIdToken(bearerToken);
            const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
            const isBootstrapAdmin =
              email === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() && decoded.email_verified === true;
            const requestedExclude =
              typeof req.body?.excludeUserId === 'string' ? req.body.excludeUserId.trim() : '';
            if (isBootstrapAdmin && requestedExclude && requestedExclude.length <= 128) {
              excludeUserId = requestedExclude;
            } else if (decoded.uid) {
              excludeUserId = decoded.uid;
            }
          } catch {
            // ignore invalid/expired token and treat as anonymous check
          }
        }
      }

      const existing = await findUserByNicknameInEnv(
        envScope,
        check.normalizedNickname,
        excludeUserId
      );
      if (existing) {
        res.json({
          success: true,
          available: false,
          nickname: check.nickname,
          message: '동일한 별명이 있습니다.',
        });
        return;
      }

      res.json({
        success: true,
        available: true,
        nickname: check.nickname,
        message: '사용 가능한 별명입니다.',
      });
    } catch (err) {
      respondRouteError(res, err, '별명 중복 확인 중 오류가 발생했습니다.', {
        extra: { available: false },
      });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      const usernameCheck = validateUsername(req.body?.username);
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const nicknameCheck = validateNickname(req.body?.nickname);
      const email = normalizeEmail(req.body?.email);
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const gender = req.body?.gender;
      const rawAgeGroup = typeof req.body?.ageGroup === 'string' ? req.body.ageGroup.trim() : '';
      const birthDateCheck = validateBirthDate8(req.body?.birthDate);
      const verificationToken =
        typeof req.body?.verificationToken === 'string' ? req.body.verificationToken.trim() : '';
      const termsAgreed = req.body?.termsAgreed === true;
      const privacyAgreed = req.body?.privacyAgreed === true;
      const rawTermsVersion =
        typeof req.body?.termsVersion === 'string' && req.body.termsVersion.trim()
          ? req.body.termsVersion.trim().slice(0, 40)
          : TERMS_VERSION;
      const profileImage = sanitizeProfileImage(req.body?.profileImage);
      const googleIdToken =
        typeof req.body?.googleIdToken === 'string' ? req.body.googleIdToken.trim() : '';
      const introFields = sanitizeMemberIntroFields({
        introRegion: req.body?.introRegion,
        introClub: req.body?.introClub,
        introJoinSource: req.body?.introJoinSource,
        introMessage: req.body?.introMessage,
      });

      if (!usernameCheck.valid) {
        res.status(400).json({
          success: false,
          message: usernameCheck.message,
        });
        return;
      }
      if (!displayName || displayName.length > 80) {
        res.status(400).json({
          success: false,
          message: '성명을 1자 이상 80자 이하로 입력해주세요.',
        });
        return;
      }
      if (!nicknameCheck.valid) {
        res.status(400).json({
          success: false,
          message: nicknameCheck.message,
        });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(400).json({
          success: false,
          message: '올바른 이메일 주소를 입력해주세요.',
        });
        return;
      }
      if (password.length < 8 || password.length > 128) {
        res.status(400).json({
          success: false,
          message: '비밀번호는 8자 이상 128자 이하로 입력해주세요.',
        });
        return;
      }
      if (gender !== 'M' && gender !== 'F') {
        res.status(400).json({
          success: false,
          message: '성별을 선택해주세요.',
        });
        return;
      }
      if (!birthDateCheck.valid) {
        res.status(400).json({
          success: false,
          message: birthDateCheck.message,
        });
        return;
      }
      const ageGroup = VALID_AGE_GROUPS.has(rawAgeGroup)
        ? rawAgeGroup
        : birthDateCheck.ageGroup;
      if (!termsAgreed || !privacyAgreed) {
        res.status(400).json({
          success: false,
          message: '필수 약관 및 개인정보 수집·이용에 모두 동의해주세요.',
        });
        return;
      }

      // Check duplicate username, nickname & email before consuming verification token
      const existingByUsername = await findUserByUsernameInEnv(
        envScope,
        usernameCheck.normalizedUsername
      );
      if (existingByUsername) {
        res.status(409).json({
          success: false,
          message: '이미 사용 중인 아이디입니다. 다른 아이디를 입력해주세요.',
        });
        return;
      }

      const existingByNickname = await findUserByNicknameInEnv(
        envScope,
        nicknameCheck.normalizedNickname
      );
      if (existingByNickname) {
        res.status(409).json({
          success: false,
          message: '동일한 별명이 있습니다.',
        });
        return;
      }

      const existingByEmail = await findUserByEmailInEnv(envScope, email);
      if (existingByEmail) {
        res.status(409).json({
          success: false,
          message: '이미 가입된 이메일 주소입니다. 로그인 화면에서 로그인해주세요.',
        });
        return;
      }

      let linkedGoogleUid: string | undefined;
      let linkedGoogleEmail: string | undefined;
      if (googleIdToken) {
        let decodedGoogle: { uid?: string; email?: string; email_verified?: boolean };
        try {
          decodedGoogle = await adminAuth.verifyIdToken(googleIdToken);
        } catch {
          res.status(401).json({
            success: false,
            message: 'Google 계정 인증이 만료되었거나 유효하지 않습니다. 다시 시도해주세요.',
          });
          return;
        }
        const gUid = typeof decodedGoogle.uid === 'string' ? decodedGoogle.uid.trim() : '';
        const gEmail = normalizeEmail(decodedGoogle.email);
        if (!gUid || !isValidEmail(gEmail) || decodedGoogle.email_verified !== true) {
          res.status(400).json({
            success: false,
            message: '인증된 Google 계정 이메일 정보를 확인할 수 없습니다.',
          });
          return;
        }
        if (gEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
          res.status(409).json({
            success: false,
            message: '이미 등록된 관리자 Google 계정입니다.',
          });
          return;
        }
        const [dupByGoogleUid, dupByGoogleEmail, existsInFirestoreUsers] = await Promise.all([
          findUserByGoogleUidInEnv(envScope, gUid),
          findUserByGoogleEmailInEnv(envScope, gEmail),
          hasFirestoreGoogleUserDoc(gUid),
        ]);
        if (dupByGoogleUid || dupByGoogleEmail || existsInFirestoreUsers) {
          res.status(409).json({
            success: false,
            message: '이미 등록된 Google 계정입니다. 다른 Google 계정을 선택하거나 로그인해주세요.',
          });
          return;
        }
        linkedGoogleUid = gUid;
        linkedGoogleEmail = gEmail;
      }

      await ensureSigningSecretLoaded();
      const tokenCheck = verifyAndConsumeEmailVerificationToken(verificationToken, email);
      if (!tokenCheck.valid) {
        res.status(400).json({
          success: false,
          message: tokenCheck.message || '이메일 인증을 먼저 완료해주세요.',
        });
        return;
      }

      const now = Date.now();
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPasswordScrypt(password, salt);
      const userId = `local_${crypto.randomBytes(12).toString('hex')}`;

      const saved = await upsertUserRecordInEnv(envScope, {
        id: userId,
        accountType: 'local',
        identifier: usernameCheck.username,
        normalizedIdentifier: usernameCheck.normalizedUsername,
        username: usernameCheck.username,
        normalizedUsername: usernameCheck.normalizedUsername,
        email,
        ...(linkedGoogleUid && linkedGoogleEmail
          ? {
              googleUid: linkedGoogleUid,
              googleEmail: linkedGoogleEmail,
              normalizedGoogleEmail: linkedGoogleEmail,
              googleLinkedAt: now,
            }
          : {}),
        displayName,
        nickname: nicknameCheck.nickname,
        normalizedNickname: nicknameCheck.normalizedNickname,
        gender,
        ageGroup,
        birthDate: birthDateCheck.birthDate,
        birthYear: birthDateCheck.birthYear,
        introRegion: introFields.introRegion,
        introClub: introFields.introClub,
        introJoinSource: introFields.introJoinSource,
        introMessage: introFields.introMessage,
        emailVerified: true,
        termsAgreedAt: now,
        privacyAgreedAt: now,
        termsVersion: rawTermsVersion,
        profileImage,
        profileUpdatedAt: now,
        role: 'user',
        approvalStatus: 'pending',
        passwordSalt: salt,
        passwordHash,
        createdAt: now,
      });

      // Do NOT issue session token or cookie until an administrator approves the account
      clearNativeSessionCookie(req, res);
      res.status(201).json({
        success: true,
        pendingApproval: true,
        approvalStatus: 'pending',
        message: '관리자의 승인후 이용 가능 합니다.',
        user: toPublicAuthUser(saved),
      });
    } catch (err) {
      console.error('Native registration failed:', err);
      respondRouteError(res, err, '회원가입 처리 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const rawLoginId =
        typeof req.body?.username === 'string'
          ? req.body.username
          : typeof req.body?.identifier === 'string'
          ? req.body.identifier
          : typeof req.body?.email === 'string'
          ? req.body.email
          : '';
      const loginKey = rawLoginId.trim().toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!loginKey || loginKey.length > 254 || !password) {
        res.status(400).json({
          success: false,
          message: '아이디와 비밀번호를 입력해주세요.',
        });
        return;
      }

      let record = await findUserByUsernameInEnv(envScope, loginKey);
      if (!record) {
        // Backward compatibility for any pre-existing email-only local accounts
        record = await findUserByEmailInEnv(envScope, loginKey);
      }

      const isLocal = Boolean(
        record && (record.id.startsWith('local_') || record.accountType === 'local')
      );

      if (!record || !isLocal) {
        // Constant-time dummy scrypt work to mitigate user-enumeration timing
        hashPasswordScrypt(password, '00000000000000000000000000000000');
        res.status(401).json({
          success: false,
          message: '아이디 또는 비밀번호가 올바르지 않습니다.',
        });
        return;
      }

      const validPassword = verifyPasswordScrypt(password, record.passwordSalt, record.passwordHash);
      if (!validPassword) {
        res.status(401).json({
          success: false,
          message: '아이디 또는 비밀번호가 올바르지 않습니다.',
        });
        return;
      }

      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          pendingApproval: record.approvalStatus === 'pending',
          approvalStatus: record.approvalStatus,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const autoLogin = req.body?.autoLogin === true;
      const now = Date.now();
      const updatedRecord = await upsertUserRecordInEnv(envScope, {
        ...record,
        autoLoginEnabled: autoLogin,
        lastLoginAt: now,
      });

      await ensureSigningSecretLoaded();
      const sessionToken = signNativeSessionToken(updatedRecord, autoLogin);
      setNativeSessionCookie(req, res, sessionToken, autoLogin);
      res.json({
        success: true,
        token: sessionToken,
        autoLogin,
        user: toPublicAuthUser(updatedRecord),
      });
    } catch (err) {
      console.error('Native login failed:', err);
      respondRouteError(res, err, '로그인 처리 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/auth/google-login', async (req, res) => {
    try {
      const firebaseIdToken =
        typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
      if (!firebaseIdToken) {
        res.status(400).json({
          success: false,
          message: 'Google 인증 토큰이 필요합니다.',
        });
        return;
      }

      let decoded: { uid?: string; email?: string; email_verified?: boolean };
      try {
        decoded = await adminAuth.verifyIdToken(firebaseIdToken);
      } catch {
        res.status(401).json({
          success: false,
          message: 'Google 계정 인증이 유효하지 않습니다. 다시 시도해주세요.',
        });
        return;
      }

      const googleUid = typeof decoded.uid === 'string' ? decoded.uid.trim() : '';
      const googleEmail = normalizeEmail(decoded.email);
      if (!googleUid || !isValidEmail(googleEmail) || decoded.email_verified !== true) {
        res.status(400).json({
          success: false,
          message: '인증된 Google 계정 정보를 확인할 수 없습니다.',
        });
        return;
      }

      let record = await findUserByGoogleUidInEnv(envScope, googleUid);
      if (!record) {
        record = await findUserByGoogleEmailInEnv(envScope, googleEmail);
      }

      if (!record) {
        res.json({
          success: true,
          matched: false,
        });
        return;
      }

      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          matched: true,
          pendingApproval: record.approvalStatus === 'pending',
          approvalStatus: record.approvalStatus,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const autoLogin = req.body?.autoLogin === true;
      const now = Date.now();
      const updatedRecord = await upsertUserRecordInEnv(envScope, {
        ...record,
        googleUid,
        googleEmail,
        normalizedGoogleEmail: googleEmail,
        googleLinkedAt: record.googleLinkedAt ?? now,
        autoLoginEnabled: autoLogin,
        lastLoginAt: now,
      });

      await ensureSigningSecretLoaded();
      const sessionToken = signNativeSessionToken(updatedRecord, autoLogin);
      setNativeSessionCookie(req, res, sessionToken, autoLogin);
      res.json({
        success: true,
        matched: true,
        token: sessionToken,
        autoLogin,
        user: toPublicAuthUser(updatedRecord),
      });
    } catch (err) {
      console.error('Google quick login match failed:', err);
      respondRouteError(res, err, 'Google 간편 로그인 처리 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (session) {
        const record = await findUserByIdInEnv(envScope, session.userId).catch(() => null);
        if (record && record.autoLoginEnabled) {
          await upsertUserRecordInEnv(envScope, {
            ...record,
            autoLoginEnabled: false,
          }).catch(() => {});
        }
      }
    } catch {
      // ignore cleanup failures on logout
    }
    clearNativeSessionCookie(req, res);
    res.json({ success: true });
  });

  // --------------------------------------------------------------------------
  // 3) Authenticated Native User Profile, Password Change, Cloud Data Sync, and QR Live Share
  // --------------------------------------------------------------------------
  app.get('/api/native/me', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        clearNativeSessionCookie(req, res);
        res.status(401).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          approvalStatus: record.approvalStatus,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }
      const autoLoginCheck = req.query.autoLoginCheck === '1';
      if (autoLoginCheck && (!session.autoLogin || !record.autoLoginEnabled)) {
        res.status(401).json({ success: false, message: '자동 로그인 세션이 아닙니다.' });
        return;
      }
      const isAuto = Boolean(session.autoLogin && record.autoLoginEnabled);
      const refreshedToken = signNativeSessionToken(record, isAuto);
      let computedStats:
        | { masterMemberCount: number; workoutDateCount: number; playerCount: number }
        | undefined;
      if (
        typeof record.masterMemberCount !== 'number' ||
        typeof record.workoutDateCount !== 'number' ||
        typeof record.playerCount !== 'number'
      ) {
        const env = await readEnvelopeInEnv(envScope, record.id).catch(() => null);
        computedStats = computeProfileStatsFromDataMap(env?.data);
      }
      res.json({
        success: true,
        token: refreshedToken,
        autoLogin: isAuto,
        user: toPublicAuthUser(record, computedStats),
        profileUpdatedAt: record.profileUpdatedAt ?? record.createdAt,
      });
    } catch (err) {
      respondRouteError(res, err, '계정 정보를 불러오지 못했습니다.');
    }
  });

  app.patch('/api/native/password', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!currentPassword) {
        res.status(400).json({ success: false, message: '현재 비밀번호를 입력해주세요.' });
        return;
      }
      if (newPassword.length < 8 || newPassword.length > 128) {
        res.status(400).json({
          success: false,
          message: '새 비밀번호는 8자 이상 128자 이하로 입력해주세요.',
        });
        return;
      }

      const validCurrent = verifyPasswordScrypt(
        currentPassword,
        record.passwordSalt,
        record.passwordHash
      );
      if (!validCurrent) {
        res.status(400).json({ success: false, message: '현재 비밀번호가 일치하지 않습니다.' });
        return;
      }

      const now = Date.now();
      const newSalt = crypto.randomBytes(16).toString('hex');
      const newHash = hashPasswordScrypt(newPassword, newSalt);
      const saved = await upsertUserRecordInEnv(envScope, {
        ...record,
        passwordSalt: newSalt,
        passwordHash: newHash,
        passwordUpdatedAt: now,
        mustChangePassword: false,
        profileUpdatedAt: now,
      });

      res.json({
        success: true,
        user: toPublicAuthUser(saved),
        message: '비밀번호가 안전하게 변경되었습니다.',
      });
    } catch (err) {
      respondRouteError(res, err, '비밀번호 변경 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/native/verify-password', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const now = Date.now();
      const recentFailures = (passwordVerifyFailuresByUser.get(record.id) || []).filter(
        (ts) => now - ts < PASSWORD_VERIFY_WINDOW_MS
      );
      if (recentFailures.length >= MAX_PASSWORD_VERIFY_FAILURES) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((PASSWORD_VERIFY_WINDOW_MS - (now - recentFailures[0])) / 1000)
        );
        res.status(429).json({
          success: false,
          retryAfterSec,
          message: `비밀번호 입력 오류 횟수를 초과했습니다. ${Math.ceil(retryAfterSec / 60)}분 후 다시 시도해주세요.`,
        });
        return;
      }

      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!password) {
        res.status(400).json({ success: false, message: '비밀번호를 입력해주세요.' });
        return;
      }

      const valid = verifyPasswordScrypt(password, record.passwordSalt, record.passwordHash);
      if (!valid) {
        recentFailures.push(now);
        passwordVerifyFailuresByUser.set(record.id, recentFailures);
        const remaining = Math.max(0, MAX_PASSWORD_VERIFY_FAILURES - recentFailures.length);
        res.status(400).json({
          success: false,
          message:
            remaining > 0
              ? `비밀번호가 일치하지 않습니다. (남은 시도 ${remaining}회)`
              : '비밀번호가 일치하지 않습니다. 잠시 후 다시 시도해주세요.',
        });
        return;
      }

      passwordVerifyFailuresByUser.delete(record.id);
      const reauthToken = signMemberInfoReauthToken(record.id);
      res.json({
        success: true,
        reauthToken,
        expiresInSec: Math.round(MEMBER_INFO_REAUTH_TTL_MS / 1000),
      });
    } catch (err) {
      respondRouteError(res, err, '비밀번호 확인 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/native/master-members/reset', async (req, res) => {
    try {
      cleanupTransientAuthMaps();
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const now = Date.now();
      const recentFailures = (passwordVerifyFailuresByUser.get(record.id) || []).filter(
        (ts) => now - ts < PASSWORD_VERIFY_WINDOW_MS
      );
      if (recentFailures.length >= MAX_PASSWORD_VERIFY_FAILURES) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((PASSWORD_VERIFY_WINDOW_MS - (now - recentFailures[0])) / 1000)
        );
        res.status(429).json({
          success: false,
          retryAfterSec,
          message: `비밀번호 입력 오류 횟수를 초과했습니다. ${Math.ceil(retryAfterSec / 60)}분 후 다시 시도해주세요.`,
        });
        return;
      }

      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!password || password.length > 128) {
        res.status(400).json({ success: false, message: '비밀번호를 입력해주세요.' });
        return;
      }

      const valid = verifyPasswordScrypt(password, record.passwordSalt, record.passwordHash);
      if (!valid) {
        recentFailures.push(now);
        passwordVerifyFailuresByUser.set(record.id, recentFailures);
        const remaining = Math.max(0, MAX_PASSWORD_VERIFY_FAILURES - recentFailures.length);
        res.status(400).json({
          success: false,
          message:
            remaining > 0
              ? `비밀번호가 일치하지 않습니다. (남은 시도 ${remaining}회)`
              : '비밀번호가 일치하지 않습니다. 잠시 후 다시 시도해주세요.',
        });
        return;
      }

      passwordVerifyFailuresByUser.delete(record.id);

      const masterKey = 'minton_matchmaker_master_members_v1';
      const existing = await readEnvelopeInEnv(envScope, record.id);
      const prevData = existing?.data || {};
      const nextData: Record<string, string> = {
        ...prevData,
        [masterKey]: '[]',
      };
      const nextVersion = (existing?.version ?? 0) + 1;
      await writeEnvelopeInEnv(envScope, {
        userId: record.id,
        identifier: record.username || record.email || record.identifier,
        version: nextVersion,
        updatedAt: now,
        profileImage: record.profileImage,
        lastNonEmptyMasterMembers: undefined,
        data: nextData,
      });

      const nextStats = computeProfileStatsFromDataMap(nextData);
      if (
        record.masterMemberCount !== nextStats.masterMemberCount ||
        record.workoutDateCount !== nextStats.workoutDateCount ||
        record.playerCount !== nextStats.playerCount
      ) {
        await upsertUserRecordInEnv(envScope, {
          ...record,
          masterMemberCount: nextStats.masterMemberCount,
          workoutDateCount: nextStats.workoutDateCount,
          playerCount: nextStats.playerCount,
        }).catch(() => undefined);
      }

      const rawResetClientId =
        typeof req.body?.clientId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.clientId.trim())
          ? req.body.clientId.trim()
          : undefined;
      broadcastAccountSyncDelta({
        userId: record.id,
        senderClientId: rawResetClientId,
        kind: 'delta',
        version: nextVersion,
        updatedAt: now,
        patch: { [masterKey]: '[]' },
        deletedKeys: [],
        markLocalCommittedVersion: true,
      });
      notifyNativeLiveBoardUpdated(record.liveShareCode, now);

      res.json({
        success: true,
        version: nextVersion,
        updatedAt: now,
      });
    } catch (err) {
      respondRouteError(res, err, '전체 회원 초기화 중 오류가 발생했습니다.');
    }
  });

  app.patch('/api/native/profile', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const touchesProtectedMemberInfo =
        ('nickname' in body && body.nickname !== undefined) ||
        ('gender' in body && body.gender !== undefined) ||
        ('ageGroup' in body && body.ageGroup !== undefined) ||
        ('birthDate' in body && body.birthDate !== undefined) ||
        ('birthYear' in body && body.birthYear !== undefined);
      if (touchesProtectedMemberInfo) {
        const reauthToken = typeof body.reauthToken === 'string' ? body.reauthToken.trim() : '';
        const reauthCheck = verifyMemberInfoReauthToken(reauthToken, record.id);
        if (!reauthCheck.valid) {
          res.status(403).json({
            success: false,
            requiresReauth: true,
            message:
              reauthCheck.message || '비밀번호 확인이 필요합니다. 다시 비밀번호를 입력해주세요.',
          });
          return;
        }
      }

      const nextRecord: StoredUserRecord = { ...record };
      if (
        'displayName' in (req.body || {}) &&
        String(req.body?.displayName ?? '').trim() !== record.displayName
      ) {
        res.status(400).json({
          success: false,
          message: '성명은 변경할 수 없습니다.',
        });
        return;
      }
      if ('nickname' in (req.body || {}) && req.body.nickname !== undefined) {
        const nickCheck = validateNickname(req.body.nickname);
        if (!nickCheck.valid) {
          res.status(400).json({
            success: false,
            message: nickCheck.message,
          });
          return;
        }
        const dupNick = await findUserByNicknameInEnv(
          envScope,
          nickCheck.normalizedNickname,
          record.id
        );
        if (dupNick) {
          res.status(409).json({
            success: false,
            message: '동일한 별명이 있습니다.',
          });
          return;
        }
        nextRecord.nickname = nickCheck.nickname;
        nextRecord.normalizedNickname = nickCheck.normalizedNickname;
      }
      if ('profileImage' in (req.body || {})) {
        if (req.body.profileImage === null || req.body.profileImage === '') {
          nextRecord.profileImage = undefined;
        } else {
          const cleanImg = sanitizeProfileImage(req.body.profileImage);
          if (!cleanImg) {
            res.status(400).json({ success: false, message: '올바른 이미지 형식이 아닙니다.' });
            return;
          }
          nextRecord.profileImage = cleanImg;
        }
      }
      if ('gender' in (req.body || {}) && req.body.gender !== undefined) {
        if (req.body.gender !== 'M' && req.body.gender !== 'F') {
          res.status(400).json({ success: false, message: '올바른 성별을 선택해주세요.' });
          return;
        }
        nextRecord.gender = req.body.gender;
      }
      if ('ageGroup' in (req.body || {}) && req.body.ageGroup !== undefined) {
        const ag = String(req.body.ageGroup).trim();
        if (!VALID_AGE_GROUPS.has(ag)) {
          res.status(400).json({ success: false, message: '올바른 연령대를 선택해주세요.' });
          return;
        }
        nextRecord.ageGroup = ag;
      }
      if ('birthDate' in (req.body || {}) && req.body.birthDate !== undefined) {
        const bdCheck = validateBirthDate8(req.body.birthDate);
        if (!bdCheck.valid) {
          res.status(400).json({ success: false, message: bdCheck.message });
          return;
        }
        nextRecord.birthDate = bdCheck.birthDate;
        nextRecord.birthYear = bdCheck.birthYear;
        if (!('ageGroup' in (req.body || {})) || req.body.ageGroup === undefined) {
          nextRecord.ageGroup = bdCheck.ageGroup;
        }
      } else if ('birthYear' in (req.body || {}) && req.body.birthYear !== undefined) {
        const by = Number(req.body.birthYear);
        const currentYear = new Date().getFullYear();
        if (!Number.isInteger(by) || by < 1920 || by > currentYear) {
          res.status(400).json({ success: false, message: '올바른 출생연도를 입력해주세요.' });
          return;
        }
        nextRecord.birthYear = by;
      }
      if ('introRegion' in (req.body || {})) {
        nextRecord.introRegion = sanitizeMemberIntroFields({
          introRegion: req.body.introRegion,
        }).introRegion;
      }
      if ('introClub' in (req.body || {})) {
        nextRecord.introClub = sanitizeMemberIntroFields({
          introClub: req.body.introClub,
        }).introClub;
      }
      if ('introJoinSource' in (req.body || {})) {
        nextRecord.introJoinSource = sanitizeMemberIntroFields({
          introJoinSource: req.body.introJoinSource,
        }).introJoinSource;
      }
      if ('introMessage' in (req.body || {})) {
        nextRecord.introMessage = sanitizeMemberIntroFields({
          introMessage: req.body.introMessage,
        }).introMessage;
      }

      nextRecord.profileUpdatedAt = Date.now();
      const saved = await upsertUserRecordInEnv(envScope, nextRecord);
      if ('profileImage' in (req.body || {})) {
        try {
          const existingEnvelope = await readEnvelopeInEnv(envScope, saved.id);
          if (existingEnvelope && existingEnvelope.profileImage !== saved.profileImage) {
            await writeEnvelopeInEnv(envScope, {
              ...existingEnvelope,
              profileImage: saved.profileImage,
            });
          }
        } catch {
          // Non-fatal envelope mirror sync
        }
      }
      const publicUser = toPublicAuthUser(saved);
      const rawSenderClientId =
        typeof req.body?.clientId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.clientId.trim())
          ? req.body.clientId.trim()
          : undefined;
      broadcastAccountSyncDelta({
        userId: saved.id,
        senderClientId: rawSenderClientId,
        kind: 'profile',
        user: publicUser as unknown as Record<string, unknown>,
        profileUpdatedAt: saved.profileUpdatedAt,
      });
      res.json({
        success: true,
        user: publicUser,
        profileUpdatedAt: saved.profileUpdatedAt,
      });
    } catch (err) {
      respondRouteError(res, err, '프로필 저장 중 오류가 발생했습니다.');
    }
  });

  app.post('/api/native/link-google', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const firebaseIdToken =
        typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
      if (!firebaseIdToken) {
        res.status(400).json({
          success: false,
          message: '등록할 Google 계정 인증 정보가 필요합니다.',
        });
        return;
      }

      let decoded: { uid?: string; email?: string; email_verified?: boolean };
      try {
        decoded = await adminAuth.verifyIdToken(firebaseIdToken);
      } catch {
        res.status(401).json({
          success: false,
          message: 'Google 계정 인증이 만료되었거나 유효하지 않습니다. 다시 시도해주세요.',
        });
        return;
      }

      const googleUid = typeof decoded.uid === 'string' ? decoded.uid.trim() : '';
      const googleEmail = normalizeEmail(decoded.email);
      if (!googleUid || !isValidEmail(googleEmail) || decoded.email_verified !== true) {
        res.status(400).json({
          success: false,
          message: '인증된 Google 계정 이메일 정보를 확인할 수 없습니다.',
        });
        return;
      }

      if (record.googleUid && record.googleUid === googleUid) {
        res.json({
          success: true,
          alreadyLinked: true,
          user: toPublicAuthUser(record),
        });
        return;
      }

      if (record.googleUid || record.googleEmail) {
        res.status(409).json({
          success: false,
          message: '이미 Google 계정이 등록되어 있습니다.',
        });
        return;
      }

      if (googleEmail === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
        res.status(409).json({
          success: false,
          message: '관리자 Google 계정은 일반 계정에 등록할 수 없습니다.',
        });
        return;
      }

      const [dupByUid, dupByEmail, existsInFirestoreUsers] = await Promise.all([
        findUserByGoogleUidInEnv(envScope, googleUid),
        findUserByGoogleEmailInEnv(envScope, googleEmail),
        hasFirestoreGoogleUserDoc(googleUid),
      ]);
      if (
        (dupByUid && dupByUid.id !== record.id) ||
        (dupByEmail && dupByEmail.id !== record.id) ||
        existsInFirestoreUsers
      ) {
        res.status(409).json({
          success: false,
          message: '이미 다른 회원에 등록된 Google 계정입니다.',
        });
        return;
      }

      const now = Date.now();
      const saved = await upsertUserRecordInEnv(envScope, {
        ...record,
        googleUid,
        googleEmail,
        normalizedGoogleEmail: googleEmail,
        googleLinkedAt: now,
        profileUpdatedAt: now,
      });
      const publicUser = toPublicAuthUser(saved);
      const rawSenderClientId =
        typeof req.body?.clientId === 'string' &&
        /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.clientId.trim())
          ? req.body.clientId.trim()
          : undefined;
      broadcastAccountSyncDelta({
        userId: saved.id,
        senderClientId: rawSenderClientId,
        kind: 'profile',
        user: publicUser as unknown as Record<string, unknown>,
        profileUpdatedAt: saved.profileUpdatedAt,
      });

      res.json({
        success: true,
        user: publicUser,
        profileUpdatedAt: saved.profileUpdatedAt,
      });
    } catch (err) {
      respondRouteError(res, err, 'Google 계정 등록 중 오류가 발생했습니다.');
    }
  });

  app.patch('/api/native/app-install-status', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }

      if (typeof req.body?.installed !== 'boolean') {
        res.status(400).json({ success: false, message: 'installed 값이 올바르지 않습니다.' });
        return;
      }
      const installed = req.body.installed;
      const rawRuntimeType =
        typeof req.body?.runtimeType === 'string' ? req.body.runtimeType.trim().slice(0, 32) : '';
      const runtimeType = VALID_APP_RUNTIME_TYPES.has(rawRuntimeType)
        ? rawRuntimeType
        : installed
        ? 'pwa_standalone'
        : 'browser';

      const rawInstalledAt = req.body?.installedAt;
      const installedAt =
        typeof rawInstalledAt === 'number' && Number.isFinite(rawInstalledAt) && rawInstalledAt > 0
          ? Math.floor(rawInstalledAt)
          : installed
          ? record.appInstalledAt ?? Date.now()
          : record.appInstalledAt;

      const unchanged =
        record.appInstalled === installed &&
        record.appRuntimeType === runtimeType &&
        (installedAt === undefined || record.appInstalledAt === installedAt);

      if (unchanged) {
        res.json({
          success: true,
          unchanged: true,
          appInstallStatus: {
            installed,
            runtimeType,
            ...(installedAt ? { installedAt } : {}),
          },
        });
        return;
      }

      const saved = await upsertUserRecordInEnv(envScope, {
        ...record,
        appInstalled: installed,
        appRuntimeType: runtimeType,
        ...(installedAt ? { appInstalledAt: installedAt } : {}),
      });

      res.json({
        success: true,
        unchanged: false,
        appInstallStatus: {
          installed: Boolean(saved.appInstalled),
          runtimeType: saved.appRuntimeType || runtimeType,
          ...(saved.appInstalledAt ? { installedAt: saved.appInstalledAt } : {}),
        },
      });
    } catch (err) {
      respondRouteError(res, err, '앱 설치 상태 저장 중 오류가 발생했습니다.');
    }
  });

  app.get('/api/native/cloud-data', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ ok: false, unauthorized: true, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(401).json({ ok: false, unauthorized: true, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          ok: false,
          unauthorized: true,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }
      const envelope = await readEnvelopeInEnv(envScope, record.id);
      const version = typeof envelope?.version === 'number' ? envelope.version : 0;
      const sinceVersion = Number(req.query.sinceVersion || 0);
      const hasData = Boolean(envelope && Object.keys(envelope.data || {}).length > 0);
      if (sinceVersion > 0 && version <= sinceVersion) {
        res.json({
          ok: true,
          notModified: true,
          hasData,
          version,
          updatedAt: envelope?.updatedAt ?? null,
          profileUpdatedAt: record.profileUpdatedAt ?? record.createdAt,
          user: toPublicAuthUser(record),
          data: {},
        });
        return;
      }
      res.json({
        ok: true,
        notModified: false,
        hasData,
        version,
        updatedAt: envelope?.updatedAt ?? null,
        profileUpdatedAt: record.profileUpdatedAt ?? record.createdAt,
        user: toPublicAuthUser(record),
        data: envelope?.data || {},
      });
    } catch (err) {
      respondRouteError(res, err, '동기화 데이터를 불러오지 못했습니다.', { useOkField: true });
    }
  });

  app.put('/api/native/cloud-data', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ ok: false, unauthorized: true, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(401).json({ ok: false, unauthorized: true, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          ok: false,
          unauthorized: true,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const incoming = sanitizeIncomingStorageMap(req.body?.data);
      const allowEmptyMaster = req.body?.allowEmptyMasterMembers === true;
      const allowEmptyWorkouts = req.body?.allowEmptyWorkoutRecords === true;
      const existing = await readEnvelopeInEnv(envScope, record.id);
      const prevData = existing?.data || {};
      const nextData: Record<string, string> = { ...incoming };

      const masterKey = 'minton_matchmaker_master_members_v1';
      if (
        !allowEmptyMaster &&
        hasNonEmptyJsonArray(prevData[masterKey]) &&
        !hasNonEmptyJsonArray(nextData[masterKey])
      ) {
        nextData[masterKey] = prevData[masterKey];
      }

      const workoutKey = 'minton_matchmaker_workout_records_v1';
      if (
        !allowEmptyWorkouts &&
        hasNonEmptyJsonObject(prevData[workoutKey]) &&
        !hasNonEmptyJsonObject(nextData[workoutKey])
      ) {
        nextData[workoutKey] = prevData[workoutKey];
      }

      if (existing && areStringMapsEqual(prevData, nextData)) {
        res.json({
          ok: true,
          unchanged: true,
          version: existing.version ?? 1,
          updatedAt: existing.updatedAt ?? Date.now(),
        });
        return;
      }

      const now = Date.now();
      const nextVersion = Math.max(
        (existing?.version ?? 0) + 1,
        (Number(req.body?.baseVersion) || 0) + 1
      );
      const nextEnvelope: StoredUserDataEnvelope = {
        userId: record.id,
        identifier: record.username || record.email || record.identifier,
        version: nextVersion,
        updatedAt: now,
        profileImage: record.profileImage,
        lastNonEmptyMasterMembers: hasNonEmptyJsonArray(nextData[masterKey])
          ? nextData[masterKey]
          : allowEmptyMaster
          ? undefined
          : existing?.lastNonEmptyMasterMembers,
        data: nextData,
      };
      await writeEnvelopeInEnv(envScope, nextEnvelope);
      const nextStats = computeProfileStatsFromDataMap(nextData);
      if (
        record.masterMemberCount !== nextStats.masterMemberCount ||
        record.workoutDateCount !== nextStats.workoutDateCount ||
        record.playerCount !== nextStats.playerCount
      ) {
        await upsertUserRecordInEnv(envScope, {
          ...record,
          masterMemberCount: nextStats.masterMemberCount,
          workoutDateCount: nextStats.workoutDateCount,
          playerCount: nextStats.playerCount,
        }).catch(() => undefined);
      }

      const rawPutClientId =
        typeof req.body?.clientId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.clientId.trim())
          ? req.body.clientId.trim()
          : undefined;
      broadcastAccountSyncDelta({
        userId: record.id,
        senderClientId: rawPutClientId,
        kind: 'snapshot',
        version: nextVersion,
        updatedAt: now,
        data: nextData,
        markLocalCommittedVersion: true,
      });
      notifyNativeLiveBoardUpdated(record.liveShareCode, now);

      res.json({
        ok: true,
        version: nextVersion,
        updatedAt: now,
      });
    } catch (err) {
      respondRouteError(res, err, '동기화 데이터 저장에 실패했습니다.', { useOkField: true });
    }
  });

  app.patch('/api/native/cloud-data', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ ok: false, unauthorized: true, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(401).json({ ok: false, unauthorized: true, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          ok: false,
          unauthorized: true,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }

      const patch = sanitizeIncomingStorageMap(req.body?.patch);
      const deletedKeys = Array.isArray(req.body?.deletedKeys)
        ? req.body.deletedKeys.filter((k: unknown): k is string => typeof k === 'string')
        : [];
      const allowEmptyMaster = req.body?.allowEmptyMasterMembers === true;
      const allowEmptyWorkouts = req.body?.allowEmptyWorkoutRecords === true;

      const existing = await readEnvelopeInEnv(envScope, record.id);
      const prevData = existing?.data || {};
      const nextData: Record<string, string> = { ...prevData, ...patch };
      for (const delKey of deletedKeys) {
        delete nextData[delKey];
      }

      const masterKey = 'minton_matchmaker_master_members_v1';
      if (
        !allowEmptyMaster &&
        hasNonEmptyJsonArray(prevData[masterKey]) &&
        !hasNonEmptyJsonArray(nextData[masterKey])
      ) {
        nextData[masterKey] = prevData[masterKey];
      }

      const workoutKey = 'minton_matchmaker_workout_records_v1';
      if (
        !allowEmptyWorkouts &&
        hasNonEmptyJsonObject(prevData[workoutKey]) &&
        !hasNonEmptyJsonObject(nextData[workoutKey])
      ) {
        nextData[workoutKey] = prevData[workoutKey];
      }

      if (existing && areStringMapsEqual(prevData, nextData)) {
        res.json({
          ok: true,
          unchanged: true,
          version: existing.version ?? 1,
          updatedAt: existing.updatedAt ?? Date.now(),
        });
        return;
      }

      const now = Date.now();
      const nextVersion = Math.max(
        (existing?.version ?? 0) + 1,
        (Number(req.body?.baseVersion) || 0) + 1
      );
      await writeEnvelopeInEnv(envScope, {
        userId: record.id,
        identifier: record.username || record.email || record.identifier,
        version: nextVersion,
        updatedAt: now,
        profileImage: record.profileImage,
        lastNonEmptyMasterMembers: hasNonEmptyJsonArray(nextData[masterKey])
          ? nextData[masterKey]
          : allowEmptyMaster
          ? undefined
          : existing?.lastNonEmptyMasterMembers,
        data: nextData,
      });
      const nextStats = computeProfileStatsFromDataMap(nextData);
      if (
        record.masterMemberCount !== nextStats.masterMemberCount ||
        record.workoutDateCount !== nextStats.workoutDateCount ||
        record.playerCount !== nextStats.playerCount
      ) {
        await upsertUserRecordInEnv(envScope, {
          ...record,
          masterMemberCount: nextStats.masterMemberCount,
          workoutDateCount: nextStats.workoutDateCount,
          playerCount: nextStats.playerCount,
        }).catch(() => undefined);
      }

      const effectivePatch: Record<string, string> = {};
      for (const [k, v] of Object.entries(nextData)) {
        if (prevData[k] !== v) {
          effectivePatch[k] = v;
        }
      }
      const effectiveDeletedKeys = deletedKeys.filter((k: string) => k in prevData && !(k in nextData));
      const rawPatchClientId =
        typeof req.body?.clientId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.clientId.trim())
          ? req.body.clientId.trim()
          : undefined;
      broadcastAccountSyncDelta({
        userId: record.id,
        senderClientId: rawPatchClientId,
        kind: 'delta',
        version: nextVersion,
        updatedAt: now,
        patch: effectivePatch,
        deletedKeys: effectiveDeletedKeys,
        markLocalCommittedVersion: true,
      });
      notifyNativeLiveBoardUpdated(record.liveShareCode, now);

      const protectedKeyRestored =
        (masterKey in patch && nextData[masterKey] !== patch[masterKey]) ||
        (workoutKey in patch && nextData[workoutKey] !== patch[workoutKey]);

      res.json({
        ok: true,
        version: nextVersion,
        updatedAt: now,
        ...(protectedKeyRestored ? { hasRemoteUpdates: true, data: nextData } : {}),
      });
    } catch (err) {
      respondRouteError(res, err, '부분 동기화 저장에 실패했습니다.', { useOkField: true });
    }
  });

  app.post('/api/native/live-share', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }
      let shareCode = record.liveShareCode;
      if (!shareCode || !shareCode.startsWith('n_')) {
        shareCode = generateNativeShareCode();
        await upsertUserRecordInEnv(envScope, { ...record, liveShareCode: shareCode });
      }
      res.json({ success: true, shareCode });
    } catch (err) {
      respondRouteError(res, err, 'QR 공유 코드를 생성하지 못했습니다.');
    }
  });

  app.post('/api/native/live-share/rotate', async (req, res) => {
    try {
      await ensureSigningSecretLoaded();
      const session = extractNativeSessionFromRequest(req);
      if (!session) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, session.userId);
      if (!record) {
        res.status(404).json({ success: false, message: '계정을 찾을 수 없습니다.' });
        return;
      }
      if (!isRecordApproved(record)) {
        clearNativeSessionCookie(req, res);
        res.status(403).json({
          success: false,
          message: getUnapprovedStatusMessage(record.approvalStatus),
        });
        return;
      }
      const shareCode = generateNativeShareCode();
      await upsertUserRecordInEnv(envScope, { ...record, liveShareCode: shareCode });
      res.json({ success: true, shareCode });
    } catch (err) {
      respondRouteError(res, err, 'QR 공유 코드를 재발급하지 못했습니다.');
    }
  });

  // --------------------------------------------------------------------------
  // 4) Public Read-Only Live Board Snapshot for Native Accounts (n_* codes)
  // --------------------------------------------------------------------------
  app.get('/api/public/live-board/:shareCode', async (req, res) => {
    try {
      const shareCode = String(req.params.shareCode || '').trim();
      if (!VALID_SHARE_CODE_REGEX.test(shareCode) || !shareCode.startsWith('n_')) {
        res.status(404).json({
          ok: false,
          notFound: true,
          message: '유효하지 않은 QR 링크입니다.',
        });
        return;
      }
      const record = await findUserByLiveShareCodeInEnv(envScope, shareCode);
      if (!record) {
        res.status(404).json({
          ok: false,
          notFound: true,
          message: '만료되었거나 유효하지 않은 QR 링크입니다.',
        });
        return;
      }
      const envelope = await readEnvelopeInEnv(envScope, record.id);
      const updatedAt = envelope?.updatedAt ?? record.profileUpdatedAt ?? record.createdAt;
      const since = Number(req.query.since || 0);
      const serverNow = Date.now();
      if (since > 0 && updatedAt <= since) {
        res.json({ ok: true, notModified: true, serverNow });
        return;
      }
      const data = envelope?.data || {};
      res.json({
        ok: true,
        notModified: false,
        serverNow,
        snapshot: {
          hostDisplayName: record.displayName || '모임장',
          meetupName:
            typeof data.minton_matchmaker_meetup_name_v1 === 'string' &&
            data.minton_matchmaker_meetup_name_v1
              ? data.minton_matchmaker_meetup_name_v1
              : '배드민턴 모임',
          updatedAt,
          viewingWorkoutDate:
            typeof data.minton_matchmaker_viewing_workout_date_v1 === 'string' &&
            data.minton_matchmaker_viewing_workout_date_v1
              ? data.minton_matchmaker_viewing_workout_date_v1
              : null,
          courts: safeJsonParse<unknown[]>(data.minton_matchmaker_courts_v1, []),
          activeMatches: safeJsonParse<unknown[]>(data.minton_matchmaker_active_matches_v1, []),
          queuedMatches: safeJsonParse<unknown[]>(data.minton_matchmaker_queued_matches_v1, []),
          players: safeJsonParse<unknown[]>(data.minton_matchmaker_players_v1, []),
          archivedPlayers: safeJsonParse<Record<string, unknown>>(
            data.minton_matchmaker_archived_players_v1,
            {}
          ),
          roundHistory: safeJsonParse<unknown[]>(data.minton_matchmaker_round_history_v1, []),
        },
      });
    } catch (err) {
      respondRouteError(res, err, '실시간 현황을 불러오지 못했습니다.', { useOkField: true });
    }
  });

  // --------------------------------------------------------------------------
  // 5) Admin Google Account (yh.cho3250@gmail.com) Native Member DB Routes
  // --------------------------------------------------------------------------
  const requireAdmin: express.RequestHandler = async (req, res, next) => {
    const authCheck = await verifyAdminFn(req);
    if (!authCheck.ok) {
      res.status(403).json({
        success: false,
        unauthorized: true,
        message: '관리자 Google 계정 권한이 필요합니다.',
      });
      return;
    }
    next();
  };

  app.get('/api/admin/native-users', requireAdmin, async (_req, res) => {
    try {
      const [allUsers, envelopes] = await Promise.all([
        listUsersByEnv(envScope),
        listEnvelopesInEnv(envScope),
      ]);
      const localUsers = allUsers.filter(
        (u) => u.id.startsWith('local_') || u.accountType === 'local'
      );
      const summaries = localUsers.map((u) =>
        buildAdminSummaryFromLocalRecord(u, envelopes.get(u.id) || null)
      );
      res.json({ success: true, users: summaries });
    } catch (err) {
      respondRouteError(res, err, '자체 가입 회원 목록을 불러오지 못했습니다.', {
        extra: { users: [] },
      });
    }
  });

  app.get('/api/admin/native-users/:userId', requireAdmin, async (req, res) => {
    try {
      const userId = String(req.params.userId || '').trim();
      if (!userId.startsWith('local_')) {
        res.status(404).json({ success: false, notFound: true, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, userId);
      if (!record) {
        res.status(404).json({ success: false, notFound: true, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      const envelope = await readEnvelopeInEnv(envScope, userId);
      res.json({
        success: true,
        detail: buildAdminDetailFromLocalRecord(record, envelope),
      });
    } catch (err) {
      respondRouteError(res, err, '회원 상세 정보를 불러오지 못했습니다.');
    }
  });

  app.patch('/api/admin/native-users/:userId', requireAdmin, async (req, res) => {
    try {
      const userId = String(req.params.userId || '').trim();
      if (!userId.startsWith('local_')) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, userId);
      if (!record) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }

      const nextRecord: StoredUserRecord = { ...record };
      if (typeof req.body?.displayName === 'string' && req.body.displayName.trim()) {
        nextRecord.displayName = req.body.displayName.trim().slice(0, 80);
      }
      if (typeof req.body?.nickname === 'string') {
        const trimmedNick = req.body.nickname.trim();
        if (trimmedNick) {
          const nickCheck = validateNickname(trimmedNick);
          if (!nickCheck.valid) {
            res.status(400).json({ success: false, message: nickCheck.message });
            return;
          }
          const dupNick = await findUserByNicknameInEnv(
            envScope,
            nickCheck.normalizedNickname,
            userId
          );
          if (dupNick) {
            res.status(409).json({ success: false, message: '동일한 별명이 있습니다.' });
            return;
          }
          nextRecord.nickname = nickCheck.nickname;
          nextRecord.normalizedNickname = nickCheck.normalizedNickname;
        }
      }
      if (req.body?.clearProfileImage === true) {
        nextRecord.profileImage = undefined;
      }
      if (req.body?.gender === 'M' || req.body?.gender === 'F') {
        nextRecord.gender = req.body.gender;
      }
      if (typeof req.body?.ageGroup === 'string' && VALID_AGE_GROUPS.has(req.body.ageGroup.trim())) {
        nextRecord.ageGroup = req.body.ageGroup.trim();
      }
      if (req.body?.birthDate !== undefined && String(req.body.birthDate).trim() !== '') {
        const bdCheck = validateBirthDate8(req.body.birthDate);
        if (!bdCheck.valid) {
          res.status(400).json({ success: false, message: bdCheck.message });
          return;
        }
        nextRecord.birthDate = bdCheck.birthDate;
        nextRecord.birthYear = bdCheck.birthYear;
      } else if (req.body?.birthYear !== undefined) {
        const by = Number(req.body.birthYear);
        const currentYear = new Date().getFullYear();
        if (Number.isInteger(by) && by >= 1920 && by <= currentYear) {
          nextRecord.birthYear = by;
        }
      }
      if ('introRegion' in (req.body || {})) {
        nextRecord.introRegion = sanitizeMemberIntroFields({
          introRegion: req.body.introRegion,
        }).introRegion;
      }
      if ('introClub' in (req.body || {})) {
        nextRecord.introClub = sanitizeMemberIntroFields({
          introClub: req.body.introClub,
        }).introClub;
      }
      if ('introJoinSource' in (req.body || {})) {
        nextRecord.introJoinSource = sanitizeMemberIntroFields({
          introJoinSource: req.body.introJoinSource,
        }).introJoinSource;
      }
      if ('introMessage' in (req.body || {})) {
        nextRecord.introMessage = sanitizeMemberIntroFields({
          introMessage: req.body.introMessage,
        }).introMessage;
      }

      nextRecord.profileUpdatedAt = Date.now();
      const saved = await upsertUserRecordInEnv(envScope, nextRecord);
      const envelope = await readEnvelopeInEnv(envScope, userId);
      res.json({
        success: true,
        user: buildAdminSummaryFromLocalRecord(saved, envelope),
      });
    } catch (err) {
      respondRouteError(res, err, '회원 정보 수정에 실패했습니다.');
    }
  });

  app.post('/api/admin/native-users/:userId/approval', requireAdmin, async (req, res) => {
    try {
      const userId = String(req.params.userId || '').trim();
      const decision = req.body?.decision;
      if (!userId.startsWith('local_')) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ success: false, message: '유효한 승인/거부 상태가 아닙니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, userId);
      if (!record) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }

      const now = Date.now();
      const saved = await upsertUserRecordInEnv(envScope, {
        ...record,
        approvalStatus: decision,
        approvalReviewedAt: now,
        profileUpdatedAt: now,
      });
      const envelope = await readEnvelopeInEnv(envScope, userId);
      const emailResult = await sendApprovalDecisionEmail({
        to: saved.email || '',
        displayName: saved.displayName,
        username: saved.username || saved.identifier,
        accountType: 'local',
        decision,
      });

      res.json({
        success: true,
        user: buildAdminSummaryFromLocalRecord(saved, envelope),
        emailSent: emailResult.sent,
        emailWarning: emailResult.warning,
      });
    } catch (err) {
      respondRouteError(res, err, '회원 승인 상태 변경에 실패했습니다.');
    }
  });

  app.post('/api/admin/send-approval-email', requireAdmin, async (req, res) => {
    try {
      const email = normalizeEmail(req.body?.email);
      const displayName =
        typeof req.body?.displayName === 'string' && req.body.displayName.trim()
          ? req.body.displayName.trim().slice(0, 80)
          : '회원';
      const decision = req.body?.decision;
      if (!isValidEmail(email)) {
        res.status(400).json({ success: false, message: '올바른 이메일 주소가 아닙니다.' });
        return;
      }
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ success: false, message: '유효한 승인/거부 상태가 아닙니다.' });
        return;
      }
      const emailResult = await sendApprovalDecisionEmail({
        to: email,
        displayName,
        accountType: 'google',
        decision,
      });
      res.json({
        success: true,
        emailSent: emailResult.sent,
        emailWarning: emailResult.warning,
      });
    } catch (err) {
      respondRouteError(res, err, '승인 안내 이메일 발송 중 오류가 발생했습니다.');
    }
  });

  app.put('/api/admin/native-users/:userId/master-members', requireAdmin, async (req, res) => {
    try {
      const userId = String(req.params.userId || '').trim();
      if (!userId.startsWith('local_')) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      const record = await findUserByIdInEnv(envScope, userId);
      if (!record) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      const rawList: unknown[] = Array.isArray(req.body?.masterMembers)
        ? (req.body.masterMembers as unknown[])
        : [];
      const sanitized = rawList
        .filter((item: unknown): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((m: Record<string, unknown>) => {
          const id = String(m.id || `mm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`).slice(0, 120);
          const excludedMemberIds = Array.isArray(m.excludedMemberIds)
            ? Array.from(
                new Set(
                  m.excludedMemberIds
                    .filter((eid): eid is string => typeof eid === 'string' && eid.trim().length > 0 && eid.trim() !== id)
                    .map((eid) => eid.trim().slice(0, 120))
                )
              ).slice(0, 50)
            : [];
          return {
            id,
            name: String(m.name || '').trim().slice(0, 80),
            gender: m.gender === 'F' ? ('F' as const) : ('M' as const),
            tier: ['A', 'B', 'C', 'D', 'E'].includes(String(m.tier))
              ? (String(m.tier) as 'A' | 'B' | 'C' | 'D' | 'E')
              : ('C' as const),
            registeredAt: typeof m.registeredAt === 'number' ? m.registeredAt : Date.now(),
            ...(excludedMemberIds.length > 0 ? { excludedMemberIds } : {}),
            createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
          };
        })
        .filter((m) => m.name.length > 0);

      const existing = await readEnvelopeInEnv(envScope, userId);
      const now = Date.now();
      const nextData: Record<string, string> = {
        ...(existing?.data || {}),
        minton_matchmaker_master_members_v1: JSON.stringify(sanitized),
      };
      const nextEnvelope: StoredUserDataEnvelope = {
        userId,
        identifier: record.username || record.email || record.identifier,
        version: (existing?.version ?? 0) + 1,
        updatedAt: now,
        profileImage: record.profileImage,
        lastNonEmptyMasterMembers:
          sanitized.length > 0 ? nextData.minton_matchmaker_master_members_v1 : existing?.lastNonEmptyMasterMembers,
        data: nextData,
      };
      await writeEnvelopeInEnv(envScope, nextEnvelope);

      res.json({
        success: true,
        masterMembers: sanitized,
        user: buildAdminSummaryFromLocalRecord(record, nextEnvelope),
      });
    } catch (err) {
      respondRouteError(res, err, '전체 회원 명부 저장에 실패했습니다.');
    }
  });

  app.delete('/api/admin/native-users/:userId', requireAdmin, async (req, res) => {
    try {
      const userId = String(req.params.userId || '').trim();
      if (!userId.startsWith('local_')) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      const deleted = await deleteUserInEnv(envScope, userId);
      if (!deleted) {
        res.status(404).json({ success: false, message: '회원을 찾을 수 없습니다.' });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      respondRouteError(res, err, '회원 삭제에 실패했습니다.');
    }
  });

  app.get('/api/admin/native-users-export', requireAdmin, async (_req, res) => {
    try {
      const [allUsers, envelopes] = await Promise.all([
        listUsersByEnv(envScope),
        listEnvelopesInEnv(envScope),
      ]);
      const localUsers = allUsers.filter(
        (u) => u.id.startsWith('local_') || u.accountType === 'local'
      );
      const accounts = localUsers.map((u) => {
        const env = envelopes.get(u.id) || null;
        return {
          user: buildAdminSummaryFromLocalRecord(u, env),
          rawData: env?.data || {},
        };
      });
      res.json({ success: true, accounts });
    } catch (err) {
      respondRouteError(res, err, '회원 데이터 내보내기에 실패했습니다.', {
        extra: { accounts: [] },
      });
    }
  });

  app.post('/api/admin/native-users-restore', requireAdmin, async (req, res) => {
    try {
      const accounts = Array.isArray(req.body?.accounts) ? req.body.accounts : [];
      let restoredAccountCount = 0;
      let updatedAccountCount = 0;
      let restoredEnvelopeCount = 0;

      for (const item of accounts) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as {
          user?: {
            id?: string;
            identifier?: string;
            username?: string;
            email?: string;
            displayName?: string;
            profileImage?: string;
            gender?: 'M' | 'F';
            ageGroup?: string;
            birthDate?: string;
            birthYear?: number;
            introRegion?: string;
            introClub?: string;
            introJoinSource?: string;
            introMessage?: string;
            termsAgreedAt?: number;
            privacyAgreedAt?: number;
            termsVersion?: string;
            createdAt?: number;
          };
          rawData?: Record<string, string>;
        };
        const uid = entry.user?.id;
        if (!uid || !uid.startsWith('local_')) continue;

        const existing = await findUserByIdInEnv(envScope, uid);
        const now = Date.now();
        const rawUsernameCandidate =
          typeof entry.user?.username === 'string' && entry.user.username.trim()
            ? entry.user.username.trim()
            : typeof entry.user?.identifier === 'string' &&
              entry.user.identifier.trim() &&
              !entry.user.identifier.includes('@')
            ? entry.user.identifier.trim()
            : undefined;
        const username = rawUsernameCandidate || existing?.username;
        const normalizedUsername = username ? username.toLowerCase() : existing?.normalizedUsername;
        const email =
          normalizeEmail(entry.user?.email) ||
          (typeof entry.user?.identifier === 'string' && entry.user.identifier.includes('@')
            ? normalizeEmail(entry.user.identifier)
            : '') ||
          existing?.email ||
          `${uid}@local.invalid`;
        const primaryIdentifier = username || email;
        const primaryNormalizedIdentifier = normalizedUsername || email;
        const displayName = String(entry.user?.displayName || primaryIdentifier || '회원')
          .trim()
          .slice(0, 80);
        const cleanImg = sanitizeProfileImage(entry.user?.profileImage);

        const restoredBirthDateCheck =
          entry.user?.birthDate !== undefined ? validateBirthDate8(entry.user.birthDate) : null;
        const restoredBirthDate =
          restoredBirthDateCheck && restoredBirthDateCheck.valid
            ? restoredBirthDateCheck.birthDate
            : undefined;
        const restoredBirthYear =
          restoredBirthDateCheck && restoredBirthDateCheck.valid
            ? restoredBirthDateCheck.birthYear
            : typeof entry.user?.birthYear === 'number' && Number.isInteger(entry.user.birthYear)
            ? entry.user.birthYear
            : undefined;

        const restoredIntro = sanitizeMemberIntroFields({
          introRegion: entry.user?.introRegion,
          introClub: entry.user?.introClub,
          introJoinSource: entry.user?.introJoinSource,
          introMessage: entry.user?.introMessage,
        });

        if (!existing) {
          const salt = crypto.randomBytes(16).toString('hex');
          const randomHash = hashPasswordScrypt(crypto.randomBytes(24).toString('hex'), salt);
          await upsertUserRecordInEnv(envScope, {
            id: uid,
            accountType: 'local',
            identifier: primaryIdentifier,
            normalizedIdentifier: primaryNormalizedIdentifier,
            username,
            normalizedUsername,
            email,
            displayName,
            gender: entry.user?.gender === 'F' ? 'F' : entry.user?.gender === 'M' ? 'M' : undefined,
            ageGroup:
              typeof entry.user?.ageGroup === 'string' && VALID_AGE_GROUPS.has(entry.user.ageGroup)
                ? entry.user.ageGroup
                : undefined,
            birthDate: restoredBirthDate,
            birthYear: restoredBirthYear,
            introRegion: restoredIntro.introRegion,
            introClub: restoredIntro.introClub,
            introJoinSource: restoredIntro.introJoinSource,
            introMessage: restoredIntro.introMessage,
            emailVerified: true,
            termsAgreedAt: entry.user?.termsAgreedAt ?? now,
            privacyAgreedAt: entry.user?.privacyAgreedAt ?? now,
            termsVersion:
              typeof entry.user?.termsVersion === 'string' && entry.user.termsVersion.trim()
                ? entry.user.termsVersion.trim().slice(0, 40)
                : TERMS_VERSION,
            profileImage: cleanImg,
            profileUpdatedAt: now,
            role: 'user',
            passwordSalt: salt,
            passwordHash: randomHash,
            createdAt: typeof entry.user?.createdAt === 'number' ? entry.user.createdAt : now,
          });
          restoredAccountCount += 1;
        } else {
          await upsertUserRecordInEnv(envScope, {
            ...existing,
            identifier: primaryIdentifier,
            normalizedIdentifier: primaryNormalizedIdentifier,
            username,
            normalizedUsername,
            email,
            displayName,
            gender: entry.user?.gender === 'F' ? 'F' : entry.user?.gender === 'M' ? 'M' : existing.gender,
            ageGroup:
              typeof entry.user?.ageGroup === 'string' && VALID_AGE_GROUPS.has(entry.user.ageGroup)
                ? entry.user.ageGroup
                : existing.ageGroup,
            birthDate: restoredBirthDate ?? existing.birthDate,
            birthYear: restoredBirthYear ?? existing.birthYear,
            introRegion: restoredIntro.introRegion ?? existing.introRegion,
            introClub: restoredIntro.introClub ?? existing.introClub,
            introJoinSource: restoredIntro.introJoinSource ?? existing.introJoinSource,
            introMessage: restoredIntro.introMessage ?? existing.introMessage,
            profileImage: cleanImg ?? existing.profileImage,
            profileUpdatedAt: now,
          });
          updatedAccountCount += 1;
        }

        if (entry.rawData && typeof entry.rawData === 'object') {
          const prevEnv = await readEnvelopeInEnv(envScope, uid);
          const cleanData = sanitizeIncomingStorageMap(entry.rawData);
          await writeEnvelopeInEnv(envScope, {
            userId: uid,
            identifier: primaryIdentifier,
            version: (prevEnv?.version ?? 0) + 1,
            updatedAt: now,
            profileImage: cleanImg ?? existing?.profileImage,
            data: cleanData,
          });
          restoredEnvelopeCount += 1;
        }
      }

      res.json({
        success: true,
        restoredAccountCount,
        updatedAccountCount,
        restoredEnvelopeCount,
      });
    } catch (err) {
      respondRouteError(res, err, '회원 데이터 복원에 실패했습니다.');
    }
  });
}
