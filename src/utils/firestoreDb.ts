import { onLog } from 'firebase/app';
import {
  collection,
  deleteDoc,
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User as FirebaseUser } from 'firebase/auth';
import { auth, BOOTSTRAP_ADMIN_EMAIL, db } from '../lib/firebase';
import type {
  AccountApprovalStatus,
  AdminMasterMemberItem,
  AdminMemberDetail,
  AdminMemberSummary,
  AuthUser,
  LiveBoardSnapshot,
} from './authStorage';
import { normalizeMatchOptions } from '../types';
import { sanitizeMemberIntroFields } from './memberIntro';
import { sanitizeBulkRegisterDraft } from './bulkRegisterDraftStorage';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

// ============================================================================
// Firestore Quota Circuit Breaker (Prevents Runaway Backoff & Repeated Errors)
// ============================================================================

const QUOTA_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes pause for background writes
const QUOTA_STORAGE_KEY = 'minton_firestore_quota_blocked_until_v1';

let firestoreQuotaBlockedUntil = 0;
let firestoreNetworkPausedForQuota = false;
let lastQuotaWarnAt = 0;
let firebaseLogMonitorInstalled = false;
const quotaStateListeners = new Set<(exceeded: boolean) => void>();

function readQuotaBlockedUntilFromStorage(): number {
  if (typeof window === 'undefined') return 0;
  for (const store of [window.localStorage, window.sessionStorage]) {
    try {
      const raw = store.getItem(QUOTA_STORAGE_KEY);
      const parsed = raw ? Number(raw) : 0;
      if (Number.isFinite(parsed) && parsed > Date.now()) {
        return parsed;
      }
      if (raw) {
        store.removeItem(QUOTA_STORAGE_KEY);
      }
    } catch {
      // ignore storage access errors
    }
  }
  return 0;
}

function writeQuotaBlockedUntilToStorage(untilMs: number | null): void {
  if (typeof window === 'undefined') return;
  for (const store of [window.localStorage, window.sessionStorage]) {
    try {
      if (untilMs && untilMs > Date.now()) {
        store.setItem(QUOTA_STORAGE_KEY, String(untilMs));
      } else {
        store.removeItem(QUOTA_STORAGE_KEY);
      }
    } catch {
      // ignore storage access errors
    }
  }
}

function loadPersistedQuotaBlockedUntil(): number {
  if (firestoreQuotaBlockedUntil > 0) return firestoreQuotaBlockedUntil;
  const stored = readQuotaBlockedUntilFromStorage();
  if (stored > Date.now()) {
    firestoreQuotaBlockedUntil = stored;
    return stored;
  }
  return 0;
}

export function isQuotaExceededError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object' && error !== null) {
    const errObj = error as { code?: unknown; name?: unknown; message?: unknown };
    if (errObj.code === 'resource-exhausted' || errObj.name === 'FirestoreQuotaExceededError') {
      return true;
    }
    if (typeof errObj.message === 'string') {
      const msg = errObj.message.toLowerCase();
      if (
        msg.includes('resource-exhausted') ||
        msg.includes('quota limit exceeded') ||
        msg.includes('quota exceeded') ||
        msg.includes('free daily write units') ||
        msg.includes('using maximum backoff delay')
      ) {
        return true;
      }
    }
  }
  const str = String(error).toLowerCase();
  return (
    str.includes('resource-exhausted') ||
    str.includes('quota limit exceeded') ||
    str.includes('quota exceeded') ||
    str.includes('free daily write units') ||
    str.includes('using maximum backoff delay')
  );
}

export function isFirestoreQuotaExceeded(): boolean {
  const blockedUntil = loadPersistedQuotaBlockedUntil();
  if (blockedUntil <= 0) return false;
  if (Date.now() >= blockedUntil) {
    firestoreQuotaBlockedUntil = 0;
    writeQuotaBlockedUntilToStorage(null);
    if (firestoreNetworkPausedForQuota) {
      firestoreNetworkPausedForQuota = false;
      void enableNetwork(db).catch(() => {});
    }
    return false;
  }
  return true;
}

export function markFirestoreQuotaExceeded(_error?: unknown): void {
  const wasExceeded = isFirestoreQuotaExceeded();
  const nextUntil = Date.now() + QUOTA_COOLDOWN_MS;
  firestoreQuotaBlockedUntil = nextUntil;
  writeQuotaBlockedUntilToStorage(nextUntil);
  // Pause Firestore network stream immediately to stop the SDK's internal WriteStream
  // maximum-backoff retry loop while daily free write quota is exhausted.
  if (!firestoreNetworkPausedForQuota) {
    firestoreNetworkPausedForQuota = true;
    void disableNetwork(db).catch(() => {});
  }
  const now = Date.now();
  if (now - lastQuotaWarnAt > 60_000) {
    lastQuotaWarnAt = now;
    console.warn(
      '[Firestore] 무료 일일 쓰기 할당량이 초과되어 클라우드 자동 저장을 일시 중지했습니다. 모든 변경 사항은 기기 로컬 저장소에 안전하게 보관됩니다.'
    );
  }
  if (!wasExceeded) {
    quotaStateListeners.forEach((listener) => {
      try {
        listener(true);
      } catch {
        // ignore
      }
    });
  }
}

export async function resetFirestoreQuotaCooldown(): Promise<void> {
  const wasExceeded = firestoreQuotaBlockedUntil > 0 || firestoreNetworkPausedForQuota;
  firestoreQuotaBlockedUntil = 0;
  writeQuotaBlockedUntilToStorage(null);
  if (firestoreNetworkPausedForQuota) {
    firestoreNetworkPausedForQuota = false;
    try {
      await enableNetwork(db);
    } catch {
      // ignore
    }
  }
  if (wasExceeded) {
    quotaStateListeners.forEach((listener) => {
      try {
        listener(false);
      } catch {
        // ignore
      }
    });
  }
}

export function subscribeFirestoreQuotaState(listener: (exceeded: boolean) => void): () => void {
  quotaStateListeners.add(listener);
  return () => {
    quotaStateListeners.delete(listener);
  };
}

function createQuotaExceededError(): Error {
  const err = new Error('Firestore daily write quota exceeded (resource-exhausted).');
  err.name = 'FirestoreQuotaExceededError';
  (err as Error & { code?: string }).code = 'resource-exhausted';
  return err;
}

/**
 * Firestore Web SDK treats PersistentWriteStream `resource-exhausted` as a retryable stream
 * error, so `setDoc`/`updateDoc` Promises hang indefinitely while the SDK retries on max backoff.
 * Racing writes with `withQuotaGuard` + `onLog` immediately aborts hanging writes and halts
 * the SDK backoff loop via `disableNetwork(db)`.
 */
function withQuotaGuard<T>(promise: Promise<T>): Promise<T> {
  if (isFirestoreQuotaExceeded()) {
    return Promise.reject(createQuotaExceededError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const unsub = subscribeFirestoreQuotaState((exceeded) => {
      if (exceeded && !settled) {
        settled = true;
        unsub();
        reject(createQuotaExceededError());
      }
    });
    promise.then(
      (val) => {
        if (!settled) {
          settled = true;
          unsub();
          resolve(val);
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          unsub();
          reject(err);
        }
      }
    );
  });
}

function installFirebaseQuotaLogMonitor(): void {
  if (firebaseLogMonitorInstalled) return;
  firebaseLogMonitorInstalled = true;
  try {
    onLog(
      (log) => {
        if (log.level === 'error' || log.level === 'warn') {
          if (isQuotaExceededError(log.message)) {
            markFirestoreQuotaExceeded(log.message);
          }
        }
      },
      { level: 'warn' }
    );
  } catch {
    // ignore if logger hook unavailable
  }
}

installFirebaseQuotaLogMonitor();

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  if (isQuotaExceededError(error)) {
    markFirestoreQuotaExceeded(error);
    throw createQuotaExceededError();
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export type ClientEnvScope = 'preview' | 'production';

export function getClientEnvScope(): ClientEnvScope {
  if (typeof window === 'undefined') return 'production';
  const host = (window.location.hostname || '').toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.startsWith('ais-dev-')
  ) {
    return 'preview';
  }
  return 'production';
}

export function isFirebaseSessionActive(userId?: string): boolean {
  const cur = auth.currentUser;
  if (!cur) return false;
  if (userId && cur.uid !== userId) return false;
  return true;
}

export function isFirebaseBootstrapAdmin(): boolean {
  const cur = auth.currentUser;
  return Boolean(
    cur &&
      cur.email &&
      cur.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
      cur.emailVerified === true
  );
}

// ============================================================================
// Validation & Sanitization Helpers (Synchronized with firebase-blueprint.json)
// ============================================================================

const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
const DATE_KEY_REGEX = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const VALID_TIERS = new Set(['S', 'A', 'B', 'C', 'D', 'E', 'Beginner']);

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.slice(0, maxLen);
}

function sanitizeDocId(raw: unknown, prefix = 'id'): string {
  const base = typeof raw === 'string' ? raw.replace(/[^a-zA-Z0-9_\-]/g, '_') : '';
  const trimmed = base.slice(0, 120);
  if (trimmed.length >= 1 && VALID_ID_REGEX.test(trimmed)) {
    return trimmed;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    if (value instanceof Timestamp || value instanceof Date) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Deterministic canonical JSON serialization (recursively sorted object keys).
 * Prevents false-positive Firestore writes caused by JS vs Firestore map key order differences.
 */
function canonicalizeForSignature(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Timestamp) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => canonicalizeForSignature(item));
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(obj).sort();
    for (const k of keys) {
      const v = obj[k];
      if (v !== undefined) {
        sorted[k] = canonicalizeForSignature(v);
      }
    }
    return sorted;
  }
  return value;
}

export function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(canonicalizeForSignature(value));
  } catch {
    return '';
  }
}

// ============================================================================
// Per-Scope Sync Signature Cache (Eliminates Unchanged Redundant Writes/Reads)
// ============================================================================

interface SyncedScopeCache {
  workspaceExists?: boolean;
  workspaceVersion?: number;
  workspaceSig?: string;
  membersSig?: string;
  membersCount?: number;
  workoutsSig?: string;
  workoutsCount?: number;
  userSummarySig?: string;
  liveShareCode?: string;
  hostDisplayName?: string;
  liveBoardSig?: string;
  liveBoardExists?: boolean;
  appInstallUiFlags?: Record<string, string>;
}

const syncedScopeCacheMap = new Map<string, SyncedScopeCache>();

function getScopeCacheKey(userId: string, envScope: ClientEnvScope): string {
  return `${userId}::${envScope}`;
}

function getOrCreateScopeCache(userId: string, envScope: ClientEnvScope): SyncedScopeCache {
  const key = getScopeCacheKey(userId, envScope);
  let cache = syncedScopeCacheMap.get(key);
  if (!cache) {
    cache = {};
    syncedScopeCacheMap.set(key, cache);
  }
  return cache;
}

export function clearFirestoreSyncCache(userId?: string): void {
  if (!userId) {
    syncedScopeCacheMap.clear();
    return;
  }
  const prefix = `${userId}::`;
  for (const key of Array.from(syncedScopeCacheMap.keys())) {
    if (key.startsWith(prefix)) {
      syncedScopeCacheMap.delete(key);
    }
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

function safeParseRecordMap(raw: string | undefined): Record<string, unknown> {
  const parsed = safeJsonParse<unknown>(raw, {});
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return stripUndefinedDeep(parsed as Record<string, unknown>);
  }
  return {};
}

function safeParseMapList(raw: string | undefined, maxLen: number): Record<string, unknown>[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .slice(0, maxLen)
    .map((item) => stripUndefinedDeep(item));
}

function timestampToMillis(ts: unknown, fallback = Date.now()): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return fallback;
}

const SAFE_PROFILE_IMAGE_PREFIXES = [
  'data:image/jpeg;base64,',
  'data:image/jpg;base64,',
  'data:image/png;base64,',
  'data:image/webp;base64,',
  'data:image/gif;base64,',
] as const;

function isSafeProfileImageDataUrl(val: unknown): val is string {
  if (typeof val !== 'string' || val.length > 320000) return false;
  return SAFE_PROFILE_IMAGE_PREFIXES.some((prefix) => val.startsWith(prefix));
}

function generateShareCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789abcdefghjkmnpqrstuvwxyz';
  const length = 16;
  const randomBytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < length; i++) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let code = '';
  for (let i = 0; i < length; i++) {
    code += chars[randomBytes[i] % chars.length];
  }
  return code;
}

function normalizeMemberTier(raw: unknown): 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'Beginner' {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (VALID_TIERS.has(s)) return s as 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'Beginner';
  return 'C';
}

function normalizeMemberGender(raw: unknown): 'M' | 'F' {
  return raw === 'F' ? 'F' : 'M';
}

function normalizeApprovalStatus(raw: unknown): AccountApprovalStatus {
  if (raw === 'pending' || raw === 'approved' || raw === 'rejected') {
    return raw;
  }
  // Backward compatibility: legacy accounts created before approval gating default to approved
  return 'approved';
}

// ============================================================================
// User Session & Profile Management
// ============================================================================

export async function ensureFirestoreUserSession(
  fbUser: FirebaseUser,
  options?: { displayName?: string; profileImage?: string }
): Promise<AuthUser> {
  const uid = fbUser.uid;
  const envScope = getClientEnvScope();
  const userPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/profile`;
  const userRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'profile');
  const email = clampString(fbUser.email || `${uid}@google.local`, 254);
  const customDisplayName =
    typeof options?.displayName === 'string' && options.displayName.trim()
      ? clampString(options.displayName.trim(), 80)
      : '';
  const customProfileImage = isSafeProfileImageDataUrl(options?.profileImage)
    ? clampString(options.profileImage, 320000)
    : undefined;
  const fallbackName = clampString(
    customDisplayName || (fbUser.displayName || email.split('@')[0] || '회원').trim(),
    80,
    '회원'
  );

  const isBootstrapAdminUser =
    Boolean(fbUser.email) &&
    fbUser.email!.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
    fbUser.emailVerified === true;

  let lastResolvedApprovalStatus: AccountApprovalStatus | null = null;

  const executeSessionBootstrap = async (): Promise<AuthUser> => {
    let existingUserData: Record<string, unknown> | null = null;
    let existingPrivateData: Record<string, unknown> | null = null;

    try {
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        existingUserData = snap.data();
        lastResolvedApprovalStatus = normalizeApprovalStatus(existingUserData.approvalStatus);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, userPath);
    }

    if (!existingUserData) {
      const now = Date.now();
      const initialApprovalStatus: AccountApprovalStatus = isBootstrapAdminUser
        ? 'approved'
        : 'pending';
      const initialPublicDoc = {
        uid,
        displayName: fallbackName,
        role: 'user',
        envScope,
        approvalStatus: initialApprovalStatus,
        liveShareCode: '',
        hasCloudData: false,
        meetupName: '',
        masterMemberCount: 0,
        playerCount: 0,
        courtCount: 0,
        workoutDateCount: 0,
        completedMatchCount: 0,
        lastSyncedAt: 0,
        profileUpdatedAt: now,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      try {
        await setDoc(userRef, initialPublicDoc);
        existingUserData = { ...initialPublicDoc, createdAt: now };
        lastResolvedApprovalStatus = initialApprovalStatus;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, userPath);
      }
    }

    try {
      const pSnap = await getDoc(privateRef);
      if (pSnap.exists()) {
        existingPrivateData = pSnap.data();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, privatePath);
    }

    if (!existingPrivateData) {
      const initialPrivateDoc = {
        uid,
        email,
        profileImage: customProfileImage || '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      try {
        await setDoc(privateRef, initialPrivateDoc);
        existingPrivateData = initialPrivateDoc;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, privatePath);
      }
    } else if (customProfileImage && existingPrivateData.profileImage !== customProfileImage) {
      try {
        await updateDoc(privateRef, {
          email,
          profileImage: customProfileImage,
          updatedAt: serverTimestamp(),
        });
        existingPrivateData = {
          ...existingPrivateData,
          email,
          profileImage: customProfileImage,
        };
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, privatePath);
      }
    }

    const profileImage = isSafeProfileImageDataUrl(existingPrivateData?.profileImage)
      ? existingPrivateData.profileImage
      : undefined;
    const approvalStatus = isBootstrapAdminUser
      ? 'approved'
      : normalizeApprovalStatus(existingUserData?.approvalStatus);
    const approvalReviewedAt =
      typeof existingUserData?.approvalReviewedAt === 'number' &&
      Number.isFinite(existingUserData.approvalReviewedAt)
        ? existingUserData.approvalReviewedAt
        : undefined;

    return {
      id: uid,
      identifier: typeof existingPrivateData?.email === 'string' ? existingPrivateData.email : email,
      displayName:
        typeof existingUserData?.displayName === 'string' && existingUserData.displayName.trim()
          ? existingUserData.displayName
          : fallbackName,
      nickname:
        typeof existingUserData?.nickname === 'string' && existingUserData.nickname.trim()
          ? existingUserData.nickname.trim()
          : undefined,
      introMessage:
        typeof existingUserData?.introMessage === 'string' && existingUserData.introMessage.trim()
          ? existingUserData.introMessage.trim()
          : undefined,
      profileImage,
      role: 'user',
      approvalStatus,
      approvalReviewedAt,
      createdAt: timestampToMillis(existingUserData?.createdAt, Date.now()),
    };
  };

  const fallbackApprovalStatus = (): AccountApprovalStatus => {
    if (isBootstrapAdminUser) return 'approved';
    if (lastResolvedApprovalStatus) return lastResolvedApprovalStatus;
    // Fail-closed for unknown/new accounts if Firestore could not be read or created
    return 'pending';
  };

  try {
    return await executeSessionBootstrap();
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      return {
        id: uid,
        identifier: email,
        displayName: fallbackName,
        profileImage: customProfileImage,
        role: 'user',
        approvalStatus: fallbackApprovalStatus(),
        createdAt: Date.now(),
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    try {
      return await executeSessionBootstrap();
    } catch (retryErr) {
      if (!isQuotaExceededError(retryErr)) {
        console.error('Firestore profile bootstrap fallback used after retry:', retryErr);
      }
      return {
        id: uid,
        identifier: email,
        displayName: fallbackName,
        profileImage: customProfileImage,
        role: 'user',
        approvalStatus: fallbackApprovalStatus(),
        createdAt: Date.now(),
      };
    }
  }
}

export async function getExistingFirestoreUserSession(
  fbUser: FirebaseUser
): Promise<AuthUser | null> {
  const uid = fbUser.uid;
  const isBootstrapAdminUser =
    Boolean(fbUser.email) &&
    fbUser.email!.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
    fbUser.emailVerified === true;

  if (isBootstrapAdminUser) {
    return ensureFirestoreUserSession(fbUser);
  }

  const userRef = doc(db, 'users', uid);
  const readExists = async (): Promise<boolean> => {
    const snap = await getDoc(userRef);
    return snap.exists();
  };

  let exists = false;
  try {
    exists = await readExists();
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      throw firstErr;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    exists = await readExists();
  }

  if (!exists) {
    return null;
  }

  return ensureFirestoreUserSession(fbUser);
}

export async function refreshFirestoreUserProfile(userId: string): Promise<AuthUser | null> {
  if (!isFirebaseSessionActive(userId)) return null;
  const userPath = `users/${userId}`;
  const privatePath = `users/${userId}/private/profile`;
  try {
    const [userSnap, privSnap] = await Promise.all([
      getDoc(doc(db, 'users', userId)),
      getDoc(doc(db, 'users', userId, 'private', 'profile')),
    ]);
    if (!userSnap.exists()) return null;
    const u = userSnap.data();
    const p = privSnap.exists() ? privSnap.data() : {};
    const profileImage = isSafeProfileImageDataUrl(p.profileImage) ? p.profileImage : undefined;
    const masterMemberCount =
      typeof u.masterMemberCount === 'number' && Number.isFinite(u.masterMemberCount)
        ? Math.max(0, Math.floor(u.masterMemberCount))
        : 0;
    const workoutDateCount =
      typeof u.workoutDateCount === 'number' && Number.isFinite(u.workoutDateCount)
        ? Math.max(0, Math.floor(u.workoutDateCount))
        : 0;
    const playerCount =
      typeof u.playerCount === 'number' && Number.isFinite(u.playerCount)
        ? Math.max(0, Math.floor(u.playerCount))
        : 0;
    const isBootstrapAdminUser =
      Boolean(auth.currentUser?.email) &&
      auth.currentUser!.email!.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
      auth.currentUser?.emailVerified === true;
    return {
      id: userId,
      identifier:
        typeof p.email === 'string' && p.email
          ? p.email
          : auth.currentUser?.email || userId,
      displayName: typeof u.displayName === 'string' ? u.displayName : '회원',
      nickname: typeof u.nickname === 'string' && u.nickname.trim() ? u.nickname.trim() : undefined,
      introMessage:
        typeof u.introMessage === 'string' && u.introMessage.trim()
          ? u.introMessage.trim()
          : undefined,
      profileImage,
      role: 'user',
      approvalStatus: isBootstrapAdminUser ? 'approved' : normalizeApprovalStatus(u.approvalStatus),
      approvalReviewedAt:
        typeof u.approvalReviewedAt === 'number' && Number.isFinite(u.approvalReviewedAt)
          ? u.approvalReviewedAt
          : undefined,
      profileStats: {
        masterMemberCount,
        workoutDateCount,
        playerCount,
      },
      createdAt: timestampToMillis(u.createdAt, Date.now()),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `${userPath} | ${privatePath}`);
  }
}

export async function updateFirestoreAccountProfile(
  userId: string,
  updates: { profileImage?: string | null; nickname?: string; introMessage?: string }
): Promise<{ success: boolean; user?: AuthUser; message?: string; quotaExceeded?: boolean }> {
  if (!isFirebaseSessionActive(userId)) {
    return { success: false, message: 'Google 로그인이 필요합니다.' };
  }
  if (isFirestoreQuotaExceeded()) {
    return {
      success: false,
      quotaExceeded: true,
      message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
    };
  }
  const now = Date.now();
  const userPath = `users/${userId}`;
  const privatePath = `users/${userId}/private/profile`;

  let cleanNickname: string | undefined;
  if ('nickname' in updates && updates.nickname !== undefined) {
    const trimmed = String(updates.nickname).trim();
    if (!trimmed) {
      return { success: false, message: '별명을 입력해주세요.' };
    }
    if (trimmed.length > 30) {
      return { success: false, message: '별명은 1자 이상 30자 이하로 입력해주세요.' };
    }
    if (/[\x00-\x1F\x7F]/.test(trimmed)) {
      return { success: false, message: '별명에 사용할 수 없는 문자가 포함되어 있습니다.' };
    }
    // Enforce cross-account global uniqueness check on the server before persisting to Firestore
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const checkRes = await fetch('/api/auth/check-nickname', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ nickname: trimmed }),
      });
      const checkData = (await checkRes.json().catch(() => ({}))) as {
        success?: boolean;
        available?: boolean;
        message?: string;
      };
      if (!checkRes.ok || !checkData.success || !checkData.available) {
        return {
          success: false,
          message: checkData.message || '동일한 별명이 있습니다.',
        };
      }
    } catch {
      return {
        success: false,
        message: '별명 중복 확인에 실패했습니다. 네트워크 상태를 확인 후 다시 시도해주세요.',
      };
    }
    cleanNickname = clampString(trimmed, 30);
  }

  try {
    const publicPatch: Record<string, unknown> = {
      profileUpdatedAt: now,
      updatedAt: serverTimestamp(),
    };
    if (cleanNickname !== undefined) {
      publicPatch.nickname = cleanNickname;
    }
    if ('introMessage' in updates && updates.introMessage !== undefined) {
      const cleanIntro = sanitizeMemberIntroFields({ introMessage: updates.introMessage });
      publicPatch.introMessage = cleanIntro.introMessage ?? '';
    }
    await updateDoc(doc(db, 'users', userId), publicPatch);
  } catch (error) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(error);
      return {
        success: false,
        quotaExceeded: true,
        message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
      };
    }
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }

  if ('profileImage' in updates) {
    const nextImage = isSafeProfileImageDataUrl(updates.profileImage)
      ? clampString(updates.profileImage, 320000)
      : '';
    try {
      const privRef = doc(db, 'users', userId, 'private', 'profile');
      const privSnap = await getDoc(privRef);
      if (privSnap.exists()) {
        await updateDoc(privRef, {
          email: clampString(auth.currentUser?.email || `${userId}@google.local`, 254),
          profileImage: nextImage,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privRef, {
          uid: userId,
          email: clampString(auth.currentUser?.email || `${userId}@google.local`, 254),
          profileImage: nextImage,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (isQuotaExceededError(error)) {
        markFirestoreQuotaExceeded(error);
        return {
          success: false,
          quotaExceeded: true,
          message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
        };
      }
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }

  const refreshed = await refreshFirestoreUserProfile(userId);
  if (!refreshed) {
    return { success: false, message: '프로필 정보를 다시 불러오지 못했습니다.' };
  }
  return { success: true, user: refreshed };
}

export async function updateFirestoreAppInstallStatus(
  userId: string,
  payload: { installed: boolean; runtimeType: string; installedAt?: number | null }
): Promise<{ ok: boolean; unchanged?: boolean; quotaExceeded?: boolean }> {
  if (!isFirebaseSessionActive(userId)) {
    return { ok: false };
  }
  if (isFirestoreQuotaExceeded()) {
    return { ok: false, quotaExceeded: true };
  }

  const envScope = getClientEnvScope();
  const cache = getOrCreateScopeCache(userId, envScope);
  const nextFlags: Record<string, string> = {
    appInstalled: payload.installed ? 'true' : 'false',
    appRuntimeType: clampString(payload.runtimeType || (payload.installed ? 'pwa_standalone' : 'browser'), 32),
  };
  if (typeof payload.installedAt === 'number' && Number.isFinite(payload.installedAt) && payload.installedAt > 0) {
    nextFlags.appInstalledAt = String(Math.floor(payload.installedAt));
  } else if (cache.appInstallUiFlags?.appInstalledAt) {
    nextFlags.appInstalledAt = cache.appInstallUiFlags.appInstalledAt;
  }

  const prevFlags = cache.appInstallUiFlags;
  if (
    prevFlags &&
    prevFlags.appInstalled === nextFlags.appInstalled &&
    prevFlags.appRuntimeType === nextFlags.appRuntimeType &&
    prevFlags.appInstalledAt === nextFlags.appInstalledAt
  ) {
    return { ok: true, unchanged: true };
  }

  cache.appInstallUiFlags = nextFlags;

  const wsRef = doc(db, 'users', userId, 'workspaces', envScope);
  try {
    const wsSnap = await getDoc(wsRef);
    if (!wsSnap.exists()) {
      // Workspace document will include cache.appInstallUiFlags when created on next cloud sync
      return { ok: true, unchanged: true };
    }
    const existingData = wsSnap.data();
    const existingUiFlags =
      existingData?.uiFlags && typeof existingData.uiFlags === 'object'
        ? { ...(existingData.uiFlags as Record<string, unknown>) }
        : {};
    const alreadyMatches =
      existingUiFlags.appInstalled === nextFlags.appInstalled &&
      existingUiFlags.appRuntimeType === nextFlags.appRuntimeType &&
      (nextFlags.appInstalledAt === undefined ||
        existingUiFlags.appInstalledAt === nextFlags.appInstalledAt);
    if (alreadyMatches) {
      return { ok: true, unchanged: true };
    }

    const mergedUiFlags: Record<string, unknown> = {
      ...existingUiFlags,
      ...nextFlags,
    };
    // Enforce firestore.rules map size bound (uiFlags.size() <= 20)
    const keys = Object.keys(mergedUiFlags);
    if (keys.length > 20) {
      return { ok: false };
    }

    await withQuotaGuard(
      updateDoc(wsRef, {
        uiFlags: mergedUiFlags,
        updatedAt: serverTimestamp(),
      })
    );
    return { ok: true, unchanged: false };
  } catch (error) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(error);
      return { ok: false, quotaExceeded: true };
    }
    return { ok: false };
  }
}

// ============================================================================
// Workspace, Master Members, and Workout Records (Snapshot Conversion)
// ============================================================================

function workspaceAndSubcollectionsToStorageMap(
  ws: Record<string, unknown> | null,
  masterMembers: Array<Record<string, unknown>>,
  workoutRecords: Array<Record<string, unknown>>
): Record<string, string> {
  const data: Record<string, string> = {};

  if (ws) {
    if (Array.isArray(ws.players)) {
      data.minton_matchmaker_players_v1 = JSON.stringify(ws.players);
    }
    if (Array.isArray(ws.courts)) {
      data.minton_matchmaker_courts_v1 = JSON.stringify(ws.courts);
    }
    if (Array.isArray(ws.activeMatches)) {
      data.minton_matchmaker_active_matches_v1 = JSON.stringify(ws.activeMatches);
    }
    if (Array.isArray(ws.queuedMatches)) {
      data.minton_matchmaker_queued_matches_v1 = JSON.stringify(ws.queuedMatches);
    }
    if (Array.isArray(ws.roundHistory)) {
      data.minton_matchmaker_round_history_v1 = JSON.stringify(ws.roundHistory);
    }
    if (ws.archivedPlayers && typeof ws.archivedPlayers === 'object') {
      data.minton_matchmaker_archived_players_v1 = JSON.stringify(ws.archivedPlayers);
    }
    if (ws.options && typeof ws.options === 'object' && Object.keys(ws.options).length > 0) {
      data.minton_matchmaker_options_v1 = JSON.stringify(
        normalizeMatchOptions(ws.options as Record<string, unknown>)
      );
    }
    if (typeof ws.meetupName === 'string' && ws.meetupName) {
      data.minton_matchmaker_meetup_name_v1 = ws.meetupName;
    }
    if (ws.fourAmState && typeof ws.fourAmState === 'object' && Object.keys(ws.fourAmState).length > 0) {
      data.minton_matchmaker_four_am_state_v1 = JSON.stringify(ws.fourAmState);
    }
    if (typeof ws.viewingWorkoutDate === 'string' && ws.viewingWorkoutDate) {
      data.minton_matchmaker_viewing_workout_date_v1 = ws.viewingWorkoutDate;
    }
    if (ws.todayLiveStash && typeof ws.todayLiveStash === 'object' && Object.keys(ws.todayLiveStash).length > 0) {
      data.minton_matchmaker_today_live_stash_v1 = JSON.stringify(ws.todayLiveStash);
    }
    if (
      ws.bulkRegisterDraft &&
      typeof ws.bulkRegisterDraft === 'object' &&
      Object.keys(ws.bulkRegisterDraft).length > 0
    ) {
      const validDraft = sanitizeBulkRegisterDraft(ws.bulkRegisterDraft);
      if (validDraft) {
        data.minton_matchmaker_bulk_register_draft_v1 = JSON.stringify(validDraft);
      }
    }
    const uiFlags =
      ws.uiFlags && typeof ws.uiFlags === 'object'
        ? (ws.uiFlags as Record<string, unknown>)
        : {};
    if (typeof uiFlags.coneCheckEnabled === 'string') {
      data.minton_matchmaker_cone_check_enabled_v1 = uiFlags.coneCheckEnabled;
    }
    if (typeof uiFlags.bulkAttendanceCheckEnabled === 'string') {
      data.minton_matchmaker_bulk_attendance_check_enabled_v1 = uiFlags.bulkAttendanceCheckEnabled;
    }
    if (typeof uiFlags.courtViewScrollMode === 'string') {
      data.court_view_scroll_mode = uiFlags.courtViewScrollMode;
    }
    if (typeof uiFlags.soundEnabled === 'string') {
      data.minton_matchmaker_sound_enabled_v1 = uiFlags.soundEnabled;
    }
    if (uiFlags.themeMode === 'dark' || uiFlags.themeMode === 'night') {
      data.minton_matchmaker_theme_v1 = uiFlags.themeMode;
    }
  }

  if (masterMembers.length > 0) {
    const normalized = masterMembers
      .map((m) => {
        const excludedMemberIds = Array.isArray(m.excludedMemberIds)
          ? Array.from(
              new Set(
                m.excludedMemberIds
                  .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                  .map((id) => id.trim())
              )
            ).slice(0, 50)
          : [];
        return {
          id: String(m.memberId || m.id || ''),
          name: String(m.name || ''),
          gender: normalizeMemberGender(m.gender),
          tier: normalizeMemberTier(m.tier),
          registeredAt: typeof m.registeredAt === 'number' ? m.registeredAt : undefined,
          ...(excludedMemberIds.length > 0 ? { excludedMemberIds } : {}),
          createdAt: timestampToMillis(m.createdAt, Date.now()),
        };
      })
      .sort((a, b) => (a.registeredAt ?? a.createdAt) - (b.registeredAt ?? b.createdAt));
    data.minton_matchmaker_master_members_v1 = JSON.stringify(normalized);
  } else if (ws) {
    data.minton_matchmaker_master_members_v1 = '[]';
  }

  if (workoutRecords.length > 0) {
    const recordsObj: Record<string, unknown> = {};
    for (const rec of workoutRecords) {
      const dateKey = typeof rec.dateKey === 'string' ? rec.dateKey : '';
      if (dateKey && rec.record && typeof rec.record === 'object') {
        recordsObj[dateKey] = rec.record;
      }
    }
    data.minton_matchmaker_workout_records_v1 = JSON.stringify(recordsObj);
  } else if (ws) {
    data.minton_matchmaker_workout_records_v1 = '{}';
  }

  return data;
}

export async function fetchFirestoreUserCloudData(userId: string): Promise<{
  ok: boolean;
  hasData: boolean;
  version: number;
  updatedAt: number | null;
  profileUpdatedAt?: number;
  user?: AuthUser;
  data: Record<string, string>;
}> {
  const envScope = getClientEnvScope();
  const wsPath = `users/${userId}/workspaces/${envScope}`;
  const membersPath = `users/${userId}/masterMembers`;
  const workoutsPath = `users/${userId}/workoutRecords`;

  let wsData: Record<string, unknown> | null = null;
  let memberDocs: Array<Record<string, unknown>> = [];
  let workoutDocs: Array<Record<string, unknown>> = [];

  try {
    const wsSnap = await getDoc(doc(db, 'users', userId, 'workspaces', envScope));
    if (wsSnap.exists()) {
      wsData = wsSnap.data();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, wsPath);
  }

  try {
    const qMembers = query(
      collection(db, 'users', userId, 'masterMembers'),
      where('ownerId', '==', userId),
      where('envScope', '==', envScope)
    );
    const snap = await getDocs(qMembers);
    memberDocs = snap.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, membersPath);
  }

  try {
    const qWorkouts = query(
      collection(db, 'users', userId, 'workoutRecords'),
      where('ownerId', '==', userId),
      where('envScope', '==', envScope)
    );
    const snap = await getDocs(qWorkouts);
    workoutDocs = snap.docs.map((d) => d.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, workoutsPath);
  }

  const profile = await refreshFirestoreUserProfile(userId);
  const hasData = Boolean(wsData || memberDocs.length > 0 || workoutDocs.length > 0);
  const dataMap = hasData
    ? workspaceAndSubcollectionsToStorageMap(wsData, memberDocs, workoutDocs)
    : {};

  const version = typeof wsData?.version === 'number' ? wsData.version : 0;
  const updatedAt = wsData ? timestampToMillis(wsData.updatedAt, Date.now()) : null;

  // Seed in-memory sync signature cache from authoritative server snapshot
  // so subsequent pushes skip writing unchanged workspace/members/workouts documents.
  const cache = getOrCreateScopeCache(userId, envScope);
  if (wsData) {
    cache.workspaceExists = true;
    cache.workspaceVersion = version;
    const rawUiFlags =
      wsData.uiFlags && typeof wsData.uiFlags === 'object'
        ? (wsData.uiFlags as Record<string, unknown>)
        : {};
    const preservedInstallFlags: Record<string, string> = {};
    if (typeof rawUiFlags.appInstalled === 'string') {
      preservedInstallFlags.appInstalled = rawUiFlags.appInstalled;
    }
    if (typeof rawUiFlags.appRuntimeType === 'string') {
      preservedInstallFlags.appRuntimeType = rawUiFlags.appRuntimeType;
    }
    if (typeof rawUiFlags.appInstalledAt === 'string') {
      preservedInstallFlags.appInstalledAt = rawUiFlags.appInstalledAt;
    }
    if (Object.keys(preservedInstallFlags).length > 0) {
      cache.appInstallUiFlags = preservedInstallFlags;
    }
    cache.workspaceSig = buildWorkspaceSignatureFromDataMap(dataMap, cache.appInstallUiFlags);
  } else {
    cache.workspaceExists = false;
    cache.workspaceVersion = 0;
    cache.workspaceSig = undefined;
  }
  if (memberDocs.length > 0 || wsData) {
    const parsedMembers = safeParseMapList(dataMap.minton_matchmaker_master_members_v1, 2000);
    cache.membersSig = buildMembersSignature(envScope, parsedMembers);
    cache.membersCount = parsedMembers.length;
  }
  if (workoutDocs.length > 0 || wsData) {
    const parsedWorkouts = safeParseRecordMap(dataMap.minton_matchmaker_workout_records_v1);
    const validEntries = Object.entries(parsedWorkouts).filter(
      ([k, v]) => DATE_KEY_REGEX.test(k) && v && typeof v === 'object' && !Array.isArray(v)
    ) as Array<[string, Record<string, unknown>]>;
    cache.workoutsSig = buildWorkoutsSignature(
      validEntries,
      clampString(dataMap.minton_matchmaker_meetup_name_v1 || '', 120)
    );
    cache.workoutsCount = validEntries.length;
  }

  return {
    ok: true,
    hasData,
    version,
    updatedAt,
    profileUpdatedAt: Date.now(),
    user: profile || undefined,
    data: dataMap,
  };
}

function buildLiveBoardPayload(
  userId: string,
  envScope: ClientEnvScope,
  shareCode: string,
  hostDisplayName: string,
  data: Record<string, string>
) {
  return {
    ownerId: userId,
    envScope,
    shareCode,
    hostDisplayName: clampString(hostDisplayName || '모임장', 80),
    meetupName: clampString(data.minton_matchmaker_meetup_name_v1 || '배드민턴 모임', 120),
    viewingWorkoutDate: clampString(data.minton_matchmaker_viewing_workout_date_v1 || '', 32),
    courts: safeParseMapList(data.minton_matchmaker_courts_v1, 50),
    activeMatches: safeParseMapList(data.minton_matchmaker_active_matches_v1, 50),
    queuedMatches: safeParseMapList(data.minton_matchmaker_queued_matches_v1, 100),
    players: safeParseMapList(data.minton_matchmaker_players_v1, 300),
    archivedPlayers: safeParseRecordMap(data.minton_matchmaker_archived_players_v1),
    roundHistory: safeParseMapList(data.minton_matchmaker_round_history_v1, 200),
  };
}

function buildWorkspaceFieldsFromDataMap(
  data: Record<string, string>,
  appInstallUiFlags?: Record<string, string>
) {
  const players = safeParseMapList(data.minton_matchmaker_players_v1, 300);
  const courts = safeParseMapList(data.minton_matchmaker_courts_v1, 50);
  const activeMatches = safeParseMapList(data.minton_matchmaker_active_matches_v1, 50);
  const queuedMatches = safeParseMapList(data.minton_matchmaker_queued_matches_v1, 100);
  const roundHistory = safeParseMapList(data.minton_matchmaker_round_history_v1, 200);
  const archivedPlayers = safeParseRecordMap(data.minton_matchmaker_archived_players_v1);
  const rawOptionsMap = safeParseRecordMap(data.minton_matchmaker_options_v1);
  const optionsMap =
    Object.keys(rawOptionsMap).length > 0
      ? (normalizeMatchOptions(rawOptionsMap) as unknown as Record<string, unknown>)
      : {};
  const fourAmState = safeParseRecordMap(data.minton_matchmaker_four_am_state_v1);
  const todayLiveStash = safeParseRecordMap(data.minton_matchmaker_today_live_stash_v1);
  let bulkRegisterDraft: Record<string, unknown> = {};
  if (
    typeof data.minton_matchmaker_bulk_register_draft_v1 === 'string' &&
    data.minton_matchmaker_bulk_register_draft_v1.trim().length > 0
  ) {
    try {
      const parsedDraft = JSON.parse(data.minton_matchmaker_bulk_register_draft_v1);
      const sanitizedDraft = sanitizeBulkRegisterDraft(parsedDraft);
      if (sanitizedDraft) {
        bulkRegisterDraft = sanitizedDraft as unknown as Record<string, unknown>;
      }
    } catch {
      bulkRegisterDraft = {};
    }
  }
  const meetupName = clampString(data.minton_matchmaker_meetup_name_v1 || '', 120);
  const viewingWorkoutDate = clampString(data.minton_matchmaker_viewing_workout_date_v1 || '', 32);

  const uiFlags: Record<string, string> = {};
  if (typeof data.minton_matchmaker_cone_check_enabled_v1 === 'string') {
    uiFlags.coneCheckEnabled = data.minton_matchmaker_cone_check_enabled_v1;
  }
  if (typeof data.minton_matchmaker_bulk_attendance_check_enabled_v1 === 'string') {
    uiFlags.bulkAttendanceCheckEnabled = data.minton_matchmaker_bulk_attendance_check_enabled_v1;
  }
  if (typeof data.court_view_scroll_mode === 'string') {
    uiFlags.courtViewScrollMode = data.court_view_scroll_mode;
  }
  if (typeof data.minton_matchmaker_sound_enabled_v1 === 'string') {
    uiFlags.soundEnabled = data.minton_matchmaker_sound_enabled_v1;
  }
  if (
    data.minton_matchmaker_theme_v1 === 'dark' ||
    data.minton_matchmaker_theme_v1 === 'night'
  ) {
    uiFlags.themeMode = data.minton_matchmaker_theme_v1;
  }
  if (appInstallUiFlags) {
    if (typeof appInstallUiFlags.appInstalled === 'string') {
      uiFlags.appInstalled = appInstallUiFlags.appInstalled;
    }
    if (typeof appInstallUiFlags.appRuntimeType === 'string') {
      uiFlags.appRuntimeType = appInstallUiFlags.appRuntimeType;
    }
    if (typeof appInstallUiFlags.appInstalledAt === 'string') {
      uiFlags.appInstalledAt = appInstallUiFlags.appInstalledAt;
    }
  }

  return {
    meetupName,
    viewingWorkoutDate,
    options: optionsMap,
    fourAmState,
    uiFlags,
    players,
    courts,
    activeMatches,
    queuedMatches,
    roundHistory,
    archivedPlayers,
    todayLiveStash,
    bulkRegisterDraft,
  };
}

function buildWorkspaceSignatureFromDataMap(
  data: Record<string, string>,
  appInstallUiFlags?: Record<string, string>
): string {
  return stableStringify(buildWorkspaceFieldsFromDataMap(data, appInstallUiFlags));
}

function toScopedMemberDocId(envScope: ClientEnvScope, rawMemberId: unknown): string {
  const rawId = sanitizeDocId(rawMemberId, 'm');
  return rawId.startsWith(`${envScope}_`) ? rawId : sanitizeDocId(`${envScope}_${rawId}`, 'm');
}

function normalizeExcludedIdsForSync(
  envScope: ClientEnvScope,
  selfDocId: string,
  rawExcluded: unknown
): string[] {
  if (!Array.isArray(rawExcluded)) return [];
  const unique = new Set<string>();
  for (const item of rawExcluded) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const scoped = toScopedMemberDocId(envScope, item.trim());
    if (scoped && scoped !== selfDocId) {
      unique.add(scoped);
      if (unique.size >= 50) break;
    }
  }
  return Array.from(unique).sort();
}

function normalizeMemberForSync(
  envScope: ClientEnvScope,
  rawMember: Record<string, unknown>
): {
  docId: string;
  name: string;
  gender: 'M' | 'F';
  tier: 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'Beginner';
  registeredAt: number;
  excludedMemberIds: string[];
} | null {
  const name = clampString(String(rawMember.name || '').trim(), 80);
  if (!name) return null;
  const docId = toScopedMemberDocId(envScope, rawMember.id || rawMember.memberId);
  const gender = normalizeMemberGender(rawMember.gender);
  const tier = normalizeMemberTier(rawMember.tier);
  const registeredAt =
    typeof rawMember.registeredAt === 'number' && Number.isFinite(rawMember.registeredAt)
      ? rawMember.registeredAt
      : typeof rawMember.createdAt === 'number' && Number.isFinite(rawMember.createdAt)
      ? rawMember.createdAt
      : 0;
  const excludedMemberIds = normalizeExcludedIdsForSync(envScope, docId, rawMember.excludedMemberIds);
  return { docId, name, gender, tier, registeredAt, excludedMemberIds };
}

function buildMembersSignature(
  envScope: ClientEnvScope,
  members: Array<Record<string, unknown>>
): string {
  const normalized = members
    .map((m) => normalizeMemberForSync(envScope, m))
    .filter((m): m is NonNullable<typeof m> => m !== null)
    .sort((a, b) => a.docId.localeCompare(b.docId));
  return stableStringify(normalized);
}

function buildWorkoutsSignature(
  entries: Array<[string, Record<string, unknown>]>,
  defaultMeetupName: string
): string {
  const normalized = entries
    .map(([dateKey, rawRec]) => {
      const cleanRec = stripUndefinedDeep(rawRec);
      const meetupName = clampString(
        typeof cleanRec.meetupName === 'string' ? cleanRec.meetupName : defaultMeetupName,
        120
      );
      return [dateKey, meetupName, cleanRec] as const;
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
  return stableStringify(normalized);
}

export async function pushFirestoreUserCloudData(
  userId: string,
  data: Record<string, string>,
  clientId: string,
  options?: {
    baseVersion?: number;
    allowEmptyMasterMembers?: boolean;
    allowEmptyWorkoutRecords?: boolean;
    onlyKeys?: string[];
  }
): Promise<{
  ok: boolean;
  version: number;
  updatedAt: number;
  unchanged?: boolean;
  quotaExceeded?: boolean;
}> {
  const envScope = getClientEnvScope();
  const now = Date.now();
  const cache = getOrCreateScopeCache(userId, envScope);

  // Immediately short-circuit if Firestore free daily write quota was hit
  if (isFirestoreQuotaExceeded()) {
    return {
      ok: false,
      version: cache.workspaceVersion ?? options?.baseVersion ?? 0,
      updatedAt: now,
      quotaExceeded: true,
    };
  }

  const wsRef = doc(db, 'users', userId, 'workspaces', envScope);
  const wsPath = `users/${userId}/workspaces/${envScope}`;

  const wsFields = buildWorkspaceFieldsFromDataMap(data, cache.appInstallUiFlags);
  const {
    meetupName,
    viewingWorkoutDate,
    options: optionsMap,
    fourAmState,
    uiFlags,
    players,
    courts,
    activeMatches,
    queuedMatches,
    roundHistory,
    archivedPlayers,
    todayLiveStash,
    bulkRegisterDraft,
  } = wsFields;

  const nextWorkspaceSig = stableStringify(wsFields);
  const workspaceChanged = !cache.workspaceExists || cache.workspaceSig !== nextWorkspaceSig;

  let nextVersion = Math.max(cache.workspaceVersion ?? 0, options?.baseVersion ?? 0);
  let wroteAnything = false;

  if (workspaceChanged) {
    nextVersion = Math.max(nextVersion + 1, (options?.baseVersion ?? 0) + 1);
    try {
      if (cache.workspaceExists === undefined) {
        const existingWs = await getDoc(wsRef);
        if (existingWs.exists()) {
          cache.workspaceExists = true;
          const prevVer = typeof existingWs.data()?.version === 'number' ? existingWs.data().version : 0;
          nextVersion = Math.max(prevVer + 1, nextVersion);
        } else {
          cache.workspaceExists = false;
        }
      }

      if (cache.workspaceExists) {
        await withQuotaGuard(
          updateDoc(wsRef, {
            version: nextVersion,
            clientId: clampString(clientId, 128),
            meetupName,
            viewingWorkoutDate,
            options: optionsMap,
            fourAmState,
            uiFlags,
            players,
            courts,
            activeMatches,
            queuedMatches,
            roundHistory,
            archivedPlayers,
            todayLiveStash,
            bulkRegisterDraft,
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        await withQuotaGuard(
          setDoc(wsRef, {
            ownerId: userId,
            envScope,
            version: nextVersion,
            clientId: clampString(clientId, 128),
            meetupName,
            viewingWorkoutDate,
            options: optionsMap,
            fourAmState,
            uiFlags,
            players,
            courts,
            activeMatches,
            queuedMatches,
            roundHistory,
            archivedPlayers,
            todayLiveStash,
            bulkRegisterDraft,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        cache.workspaceExists = true;
      }
      cache.workspaceVersion = nextVersion;
      cache.workspaceSig = nextWorkspaceSig;
      wroteAnything = true;
    } catch (error) {
      if (isQuotaExceededError(error)) {
        markFirestoreQuotaExceeded(error);
        return {
          ok: false,
          version: cache.workspaceVersion ?? options?.baseVersion ?? 0,
          updatedAt: now,
          quotaExceeded: true,
        };
      }
      handleFirestoreError(error, OperationType.WRITE, wsPath);
    }
  }

  // Sync Master Members subcollection ONLY when content actually changed
  const shouldSyncMembers =
    !options?.onlyKeys || options.onlyKeys.includes('minton_matchmaker_master_members_v1');
  let finalMasterMemberCount: number | null = cache.membersCount ?? null;
  if (shouldSyncMembers && 'minton_matchmaker_master_members_v1' in data) {
    const parsedMembers = safeParseMapList(data.minton_matchmaker_master_members_v1, 2000);
    if (parsedMembers.length > 0 || options?.allowEmptyMasterMembers) {
      const nextMembersSig = buildMembersSignature(envScope, parsedMembers);
      if (cache.membersSig !== nextMembersSig) {
        try {
          const syncRes = await syncMasterMembersSubcollection(userId, envScope, parsedMembers);
          finalMasterMemberCount = syncRes.count;
          cache.membersSig = nextMembersSig;
          cache.membersCount = syncRes.count;
          if (syncRes.writes > 0) wroteAnything = true;
        } catch (error) {
          if (isQuotaExceededError(error)) {
            markFirestoreQuotaExceeded(error);
            return {
              ok: false,
              version: cache.workspaceVersion ?? nextVersion,
              updatedAt: now,
              quotaExceeded: true,
            };
          }
          throw error;
        }
      }
    }
  }

  // Sync Workout Records subcollection ONLY when content actually changed
  const shouldSyncWorkouts =
    !options?.onlyKeys || options.onlyKeys.includes('minton_matchmaker_workout_records_v1');
  let finalWorkoutCount: number | null = cache.workoutsCount ?? null;
  if (shouldSyncWorkouts && 'minton_matchmaker_workout_records_v1' in data) {
    const parsedWorkouts = safeParseRecordMap(data.minton_matchmaker_workout_records_v1);
    const validEntries = Object.entries(parsedWorkouts).filter(
      ([k, v]) => DATE_KEY_REGEX.test(k) && v && typeof v === 'object' && !Array.isArray(v)
    ) as Array<[string, Record<string, unknown>]>;
    if (validEntries.length > 0 || options?.allowEmptyWorkoutRecords) {
      const nextWorkoutsSig = buildWorkoutsSignature(validEntries, meetupName);
      if (cache.workoutsSig !== nextWorkoutsSig) {
        try {
          const syncRes = await syncWorkoutRecordsSubcollection(
            userId,
            envScope,
            validEntries,
            meetupName
          );
          finalWorkoutCount = syncRes.count;
          cache.workoutsSig = nextWorkoutsSig;
          cache.workoutsCount = syncRes.count;
          if (syncRes.writes > 0) wroteAnything = true;
        } catch (error) {
          if (isQuotaExceededError(error)) {
            markFirestoreQuotaExceeded(error);
            return {
              ok: false,
              version: cache.workspaceVersion ?? nextVersion,
              updatedAt: now,
              quotaExceeded: true,
            };
          }
          throw error;
        }
      }
    }
  }

  // Update summary counts on /users/{userId} ONLY if summary metadata changed
  let liveShareCode = cache.liveShareCode ?? '';
  let hostDisplayName = cache.hostDisplayName ?? '모임장';
  try {
    const userRef = doc(db, 'users', userId);
    let userData: Record<string, unknown> | null = null;
    if (cache.liveShareCode === undefined || cache.hostDisplayName === undefined) {
      const userSnap = await getDoc(userRef);
      userData = userSnap.exists() ? userSnap.data() : {};
      liveShareCode = typeof userData.liveShareCode === 'string' ? userData.liveShareCode : '';
      hostDisplayName = typeof userData.displayName === 'string' ? userData.displayName : '모임장';
      cache.liveShareCode = liveShareCode;
      cache.hostDisplayName = hostDisplayName;
    }

    const completedMatchCount = roundHistory.reduce((acc, r) => {
      const m = Array.isArray(r.matches) ? r.matches.length : 0;
      return acc + m;
    }, 0);

    const summaryFields = {
      hasCloudData: true,
      meetupName,
      masterMemberCount:
        finalMasterMemberCount !== null
          ? finalMasterMemberCount
          : userData && typeof userData.masterMemberCount === 'number'
          ? userData.masterMemberCount
          : cache.membersCount ?? 0,
      playerCount: players.length,
      courtCount: courts.length,
      workoutDateCount:
        finalWorkoutCount !== null
          ? finalWorkoutCount
          : userData && typeof userData.workoutDateCount === 'number'
          ? userData.workoutDateCount
          : cache.workoutsCount ?? 0,
      completedMatchCount,
    };

    const nextUserSummarySig = stableStringify(summaryFields);
    if (cache.userSummarySig !== nextUserSummarySig) {
      await withQuotaGuard(
        updateDoc(userRef, {
          ...summaryFields,
          lastSyncedAt: now,
          updatedAt: serverTimestamp(),
        })
      );
      cache.userSummarySig = nextUserSummarySig;
      wroteAnything = true;
    }
  } catch (error) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(error);
      return {
        ok: false,
        version: cache.workspaceVersion ?? nextVersion,
        updatedAt: now,
        quotaExceeded: true,
      };
    }
    handleFirestoreError(error, OperationType.UPDATE, `users/${userId}`);
  }

  // Refresh live QR board ONLY if live board snapshot content actually changed
  if (liveShareCode && liveShareCode.length >= 6 && VALID_ID_REGEX.test(liveShareCode)) {
    const livePayload = buildLiveBoardPayload(userId, envScope, liveShareCode, hostDisplayName, data);
    const nextLiveBoardSig = stableStringify(livePayload);
    if (!cache.liveBoardExists || cache.liveBoardSig !== nextLiveBoardSig) {
      const liveRef = doc(db, 'liveBoards', liveShareCode);
      try {
        if (cache.liveBoardExists === undefined) {
          const existingLive = await getDoc(liveRef);
          cache.liveBoardExists = existingLive.exists();
        }
        if (cache.liveBoardExists) {
          await withQuotaGuard(
            updateDoc(liveRef, {
              hostDisplayName: livePayload.hostDisplayName,
              meetupName: livePayload.meetupName,
              viewingWorkoutDate: livePayload.viewingWorkoutDate,
              courts: livePayload.courts,
              activeMatches: livePayload.activeMatches,
              queuedMatches: livePayload.queuedMatches,
              players: livePayload.players,
              archivedPlayers: livePayload.archivedPlayers,
              roundHistory: livePayload.roundHistory,
              updatedAt: serverTimestamp(),
            })
          );
        } else {
          await withQuotaGuard(
            setDoc(liveRef, {
              ...livePayload,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
          cache.liveBoardExists = true;
        }
        cache.liveBoardSig = nextLiveBoardSig;
        wroteAnything = true;
      } catch (error) {
        if (isQuotaExceededError(error)) {
          markFirestoreQuotaExceeded(error);
          return {
            ok: false,
            version: cache.workspaceVersion ?? nextVersion,
            updatedAt: now,
            quotaExceeded: true,
          };
        }
        handleFirestoreError(error, OperationType.WRITE, `liveBoards/${liveShareCode}`);
      }
    }
  }

  return {
    ok: true,
    version: cache.workspaceVersion ?? nextVersion,
    updatedAt: now,
    unchanged: !wroteAnything,
  };
}

async function syncMasterMembersSubcollection(
  userId: string,
  envScope: ClientEnvScope,
  members: Array<Record<string, unknown>>
): Promise<{ count: number; writes: number }> {
  const membersColPath = `users/${userId}/masterMembers`;
  const existingMap = new Map<string, Record<string, unknown>>();

  try {
    const q = query(
      collection(db, 'users', userId, 'masterMembers'),
      where('ownerId', '==', userId),
      where('envScope', '==', envScope)
    );
    const snap = await getDocs(q);
    snap.docs.forEach((d) => existingMap.set(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, membersColPath);
  }

  const incomingIds = new Set<string>();
  const ops: Array<() => Promise<void>> = [];

  for (const rawMember of members) {
    const normalized = normalizeMemberForSync(envScope, rawMember);
    if (!normalized) continue;
    const { docId, name, gender, tier, excludedMemberIds } = normalized;
    incomingIds.add(docId);

    const prev = existingMap.get(docId);
    const registeredAt =
      normalized.registeredAt > 0
        ? normalized.registeredAt
        : prev && typeof prev.registeredAt === 'number' && Number.isFinite(prev.registeredAt)
        ? prev.registeredAt
        : Date.now();

    const prevExcluded = prev
      ? normalizeExcludedIdsForSync(envScope, docId, prev.excludedMemberIds)
      : [];
    const sameExcluded =
      prevExcluded.length === excludedMemberIds.length &&
      prevExcluded.every((id, idx) => id === excludedMemberIds[idx]);

    if (
      prev &&
      prev.name === name &&
      prev.gender === gender &&
      prev.tier === tier &&
      prev.registeredAt === registeredAt &&
      sameExcluded
    ) {
      continue;
    }

    const ref = doc(db, 'users', userId, 'masterMembers', docId);
    if (prev) {
      ops.push(() =>
        updateDoc(ref, {
          name,
          gender,
          tier,
          registeredAt,
          excludedMemberIds,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      ops.push(() =>
        setDoc(ref, {
          ownerId: userId,
          envScope,
          memberId: docId,
          name,
          gender,
          tier,
          registeredAt,
          excludedMemberIds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
  }

  for (const existingId of existingMap.keys()) {
    if (!incomingIds.has(existingId)) {
      const ref = doc(db, 'users', userId, 'masterMembers', existingId);
      ops.push(() => deleteDoc(ref));
    }
  }

  if (ops.length > 0) {
    try {
      // Execute in chunks of 40 for fast parallel commits without exceeding batch quotas
      for (let i = 0; i < ops.length; i += 40) {
        if (isFirestoreQuotaExceeded()) {
          throw createQuotaExceededError();
        }
        await withQuotaGuard(Promise.all(ops.slice(i, i + 40).map((fn) => fn())));
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, membersColPath);
    }
  }

  return { count: incomingIds.size, writes: ops.length };
}

async function syncWorkoutRecordsSubcollection(
  userId: string,
  envScope: ClientEnvScope,
  entries: Array<[string, Record<string, unknown>]>,
  defaultMeetupName: string
): Promise<{ count: number; writes: number }> {
  const colPath = `users/${userId}/workoutRecords`;
  const existingMap = new Map<string, Record<string, unknown>>();

  try {
    const q = query(
      collection(db, 'users', userId, 'workoutRecords'),
      where('ownerId', '==', userId),
      where('envScope', '==', envScope)
    );
    const snap = await getDocs(q);
    snap.docs.forEach((d) => existingMap.set(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }

  const incomingIds = new Set<string>();
  const ops: Array<() => Promise<void>> = [];

  for (const [dateKey, rawRec] of entries) {
    const docId = `${envScope}_${dateKey}`;
    incomingIds.add(docId);
    const cleanRec = stripUndefinedDeep(rawRec);
    const meetupName = clampString(
      typeof cleanRec.meetupName === 'string' ? cleanRec.meetupName : defaultMeetupName,
      120
    );

    const prev = existingMap.get(docId);
    // Use canonical key-sorted stableStringify so unchanged historical records are NEVER rewritten
    if (
      prev &&
      stableStringify(prev.record) === stableStringify(cleanRec) &&
      prev.meetupName === meetupName
    ) {
      continue;
    }

    const ref = doc(db, 'users', userId, 'workoutRecords', docId);
    if (prev) {
      ops.push(() =>
        updateDoc(ref, {
          meetupName,
          record: cleanRec,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      ops.push(() =>
        setDoc(ref, {
          ownerId: userId,
          envScope,
          dateKey,
          meetupName,
          record: cleanRec,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
  }

  for (const existingId of existingMap.keys()) {
    if (!incomingIds.has(existingId)) {
      ops.push(() => deleteDoc(doc(db, 'users', userId, 'workoutRecords', existingId)));
    }
  }

  if (ops.length > 0) {
    try {
      for (let i = 0; i < ops.length; i += 25) {
        if (isFirestoreQuotaExceeded()) {
          throw createQuotaExceededError();
        }
        await withQuotaGuard(Promise.all(ops.slice(i, i + 25).map((fn) => fn())));
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, colPath);
    }
  }

  return { count: incomingIds.size, writes: ops.length };
}

// ============================================================================
// Real-Time onSnapshot Subscription (Multi-Tab / Multi-Device / Android APK)
// ============================================================================

export function subscribeFirestoreUserStream(
  userId: string,
  clientId: string,
  onRemoteUpdate: (payload: {
    version: number;
    updatedAt: number;
    data: Record<string, string>;
    allowSameVersion?: boolean;
  }) => void,
  onProfileUpdate?: (user: AuthUser, profileUpdatedAt?: number) => void,
  onConnected?: (meta: { version: number; updatedAt: number; profileUpdatedAt?: number }) => void
): () => void {
  const envScope = getClientEnvScope();
  let latestWs: Record<string, unknown> | null = null;
  let latestMembers: Array<Record<string, unknown>> = [];
  let latestWorkouts: Array<Record<string, unknown>> = [];
  let hasInitialWs = false;
  let hasInitialMembers = false;
  let hasInitialWorkouts = false;
  let notifiedConnected = false;

  const emitCombined = (sourceClientId?: string, allowSameVersion = false) => {
    if (!hasInitialWs || !hasInitialMembers || !hasInitialWorkouts) return;
    const version = typeof latestWs?.version === 'number' ? latestWs.version : 0;
    const updatedAt = latestWs ? timestampToMillis(latestWs.updatedAt, Date.now()) : Date.now();
    if (!notifiedConnected) {
      notifiedConnected = true;
      onConnected?.({ version, updatedAt });
      return;
    }
    if (sourceClientId && sourceClientId === clientId) {
      return;
    }
    const combined = workspaceAndSubcollectionsToStorageMap(latestWs, latestMembers, latestWorkouts);
    if (Object.keys(combined).length > 0) {
      // Keep sync cache in sync with authoritative remote updates to prevent echo writes
      const cache = getOrCreateScopeCache(userId, envScope);
      if (latestWs) {
        cache.workspaceExists = true;
        cache.workspaceVersion = version;
        cache.workspaceSig = buildWorkspaceSignatureFromDataMap(combined);
      }
      const parsedMembers = safeParseMapList(combined.minton_matchmaker_master_members_v1, 2000);
      cache.membersSig = buildMembersSignature(envScope, parsedMembers);
      cache.membersCount = parsedMembers.length;
      const parsedWorkouts = safeParseRecordMap(combined.minton_matchmaker_workout_records_v1);
      const validEntries = Object.entries(parsedWorkouts).filter(
        ([k, v]) => DATE_KEY_REGEX.test(k) && v && typeof v === 'object' && !Array.isArray(v)
      ) as Array<[string, Record<string, unknown>]>;
      cache.workoutsSig = buildWorkoutsSignature(
        validEntries,
        clampString(combined.minton_matchmaker_meetup_name_v1 || '', 120)
      );
      cache.workoutsCount = validEntries.length;

      onRemoteUpdate({ version, updatedAt, data: combined, allowSameVersion });
    }
  };

  const handleListenerError = (error: unknown, path: string) => {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(error);
      return;
    }
    console.warn(`[Firestore listener warning] ${path}:`, error instanceof Error ? error.message : String(error));
  };

  const wsPath = `users/${userId}/workspaces/${envScope}`;
  const unsubWs = onSnapshot(
    doc(db, 'users', userId, 'workspaces', envScope),
    (snap) => {
      latestWs = snap.exists() ? snap.data() : null;
      const isLocalPending = snap.metadata.hasPendingWrites;
      const remoteClientId = typeof latestWs?.clientId === 'string' ? latestWs.clientId : undefined;
      if (!hasInitialWs) {
        hasInitialWs = true;
        emitCombined();
      } else if (!isLocalPending) {
        emitCombined(remoteClientId);
      }
    },
    (error) => {
      handleListenerError(error, wsPath);
    }
  );

  const membersPath = `users/${userId}/masterMembers`;
  const qMembers = query(
    collection(db, 'users', userId, 'masterMembers'),
    where('ownerId', '==', userId),
    where('envScope', '==', envScope)
  );
  const unsubMembers = onSnapshot(
    qMembers,
    (snap) => {
      latestMembers = snap.docs.map((d) => d.data());
      const isLocalPending = snap.metadata.hasPendingWrites;
      if (!hasInitialMembers) {
        hasInitialMembers = true;
        emitCombined();
      } else if (!isLocalPending) {
        emitCombined(undefined, true);
      }
    },
    (error) => {
      handleListenerError(error, membersPath);
    }
  );

  const workoutsPath = `users/${userId}/workoutRecords`;
  const qWorkouts = query(
    collection(db, 'users', userId, 'workoutRecords'),
    where('ownerId', '==', userId),
    where('envScope', '==', envScope)
  );
  const unsubWorkouts = onSnapshot(
    qWorkouts,
    (snap) => {
      latestWorkouts = snap.docs.map((d) => d.data());
      const isLocalPending = snap.metadata.hasPendingWrites;
      if (!hasInitialWorkouts) {
        hasInitialWorkouts = true;
        emitCombined();
      } else if (!isLocalPending) {
        emitCombined(undefined, true);
      }
    },
    (error) => {
      handleListenerError(error, workoutsPath);
    }
  );

  const userDocPath = `users/${userId}`;
  let initialUserLoaded = false;
  const unsubUser = onSnapshot(
    doc(db, 'users', userId),
    async (snap) => {
      if (!initialUserLoaded) {
        initialUserLoaded = true;
        return;
      }
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      const d = snap.data();
      const cache = getOrCreateScopeCache(userId, envScope);
      if (typeof d?.liveShareCode === 'string') {
        cache.liveShareCode = d.liveShareCode;
      }
      if (typeof d?.displayName === 'string') {
        cache.hostDisplayName = d.displayName;
      }
      try {
        const refreshed = await refreshFirestoreUserProfile(userId);
        if (refreshed) {
          const profileUpdatedAt =
            typeof d?.profileUpdatedAt === 'number'
              ? d.profileUpdatedAt
              : timestampToMillis(d?.updatedAt, Date.now());
          onProfileUpdate?.(refreshed, profileUpdatedAt);
        }
      } catch {
        // ignore transient refresh error inside listener
      }
    },
    (error) => {
      handleListenerError(error, userDocPath);
    }
  );

  const privPath = `users/${userId}/private/profile`;
  let initialPrivLoaded = false;
  const unsubPrivate = onSnapshot(
    doc(db, 'users', userId, 'private', 'profile'),
    async (snap) => {
      if (!initialPrivLoaded) {
        initialPrivLoaded = true;
        return;
      }
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      try {
        const refreshed = await refreshFirestoreUserProfile(userId);
        if (refreshed) {
          onProfileUpdate?.(refreshed, timestampToMillis(snap.data()?.updatedAt, Date.now()));
        }
      } catch {
        // ignore transient refresh error inside listener
      }
    },
    (error) => {
      handleListenerError(error, privPath);
    }
  );

  return () => {
    unsubWs();
    unsubMembers();
    unsubWorkouts();
    unsubUser();
    unsubPrivate();
  };
}

// ============================================================================
// QR Live Read-Only Board (Direct Firestore + Real-Time onSnapshot)
// ============================================================================

export async function fetchOrCreateFirestoreLiveShareCode(
  userId: string,
  currentSnapshotData?: Record<string, string>
): Promise<{ success: boolean; shareCode?: string; message?: string }> {
  if (isFirestoreQuotaExceeded()) {
    return {
      success: false,
      message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
    };
  }
  const envScope = getClientEnvScope();
  const cache = getOrCreateScopeCache(userId, envScope);
  const userRef = doc(db, 'users', userId);
  let shareCode = '';
  let displayName = '모임장';

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      return { success: false, message: '계정 정보를 찾을 수 없습니다.' };
    }
    const u = snap.data();
    displayName = typeof u.displayName === 'string' ? u.displayName : '모임장';
    if (typeof u.liveShareCode === 'string' && u.liveShareCode.length >= 12 && VALID_ID_REGEX.test(u.liveShareCode)) {
      shareCode = u.liveShareCode;
    } else {
      shareCode = generateShareCode();
      await updateDoc(userRef, {
        liveShareCode: shareCode,
        updatedAt: serverTimestamp(),
      });
    }
    cache.liveShareCode = shareCode;
    cache.hostDisplayName = displayName;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(error);
      return {
        success: false,
        message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
      };
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}`);
  }

  const dataToPublish = currentSnapshotData || (await fetchFirestoreUserCloudData(userId)).data;
  const liveRef = doc(db, 'liveBoards', shareCode);
  const payload = buildLiveBoardPayload(userId, envScope, shareCode, displayName, dataToPublish);
  const nextLiveSig = stableStringify(payload);

  if (!cache.liveBoardExists || cache.liveBoardSig !== nextLiveSig) {
    try {
      const existingLive = await getDoc(liveRef);
      if (existingLive.exists()) {
        await updateDoc(liveRef, {
          hostDisplayName: payload.hostDisplayName,
          meetupName: payload.meetupName,
          viewingWorkoutDate: payload.viewingWorkoutDate,
          courts: payload.courts,
          activeMatches: payload.activeMatches,
          queuedMatches: payload.queuedMatches,
          players: payload.players,
          archivedPlayers: payload.archivedPlayers,
          roundHistory: payload.roundHistory,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(liveRef, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      cache.liveBoardExists = true;
      cache.liveBoardSig = nextLiveSig;
    } catch (error) {
      if (isQuotaExceededError(error)) {
        markFirestoreQuotaExceeded(error);
        return {
          success: false,
          message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
        };
      }
      handleFirestoreError(error, OperationType.WRITE, `liveBoards/${shareCode}`);
    }
  }

  return { success: true, shareCode };
}

export async function rotateFirestoreLiveShareCode(
  userId: string,
  currentSnapshotData?: Record<string, string>
): Promise<{ success: boolean; shareCode?: string; message?: string }> {
  if (isFirestoreQuotaExceeded()) {
    return {
      success: false,
      message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
    };
  }
  const envScope = getClientEnvScope();
  const cache = getOrCreateScopeCache(userId, envScope);
  const userRef = doc(db, 'users', userId);
  let oldCode = '';

  try {
    const snap = await getDoc(userRef);
    if (snap.exists() && typeof snap.data()?.liveShareCode === 'string') {
      oldCode = snap.data().liveShareCode;
    }
    const newCode = generateShareCode();
    await updateDoc(userRef, {
      liveShareCode: newCode,
      updatedAt: serverTimestamp(),
    });
    cache.liveShareCode = newCode;
    cache.liveBoardExists = false;
    cache.liveBoardSig = undefined;
    if (oldCode && oldCode.length >= 6 && VALID_ID_REGEX.test(oldCode)) {
      await deleteDoc(doc(db, 'liveBoards', oldCode)).catch(() => {});
    }
  } catch (error) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(error);
      return {
        success: false,
        message: '오늘 저장 한도가 초과되었습니다. 내일 자동으로 초기화됩니다.',
      };
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}`);
  }

  return fetchOrCreateFirestoreLiveShareCode(userId, currentSnapshotData);
}

function docToLiveBoardSnapshot(raw: Record<string, unknown>): LiveBoardSnapshot {
  return {
    hostDisplayName: typeof raw.hostDisplayName === 'string' ? raw.hostDisplayName : '모임장',
    meetupName: typeof raw.meetupName === 'string' ? raw.meetupName : '배드민턴 모임',
    updatedAt: timestampToMillis(raw.updatedAt, Date.now()),
    viewingWorkoutDate:
      typeof raw.viewingWorkoutDate === 'string' && raw.viewingWorkoutDate
        ? raw.viewingWorkoutDate
        : null,
    courts: Array.isArray(raw.courts) ? (raw.courts as LiveBoardSnapshot['courts']) : [],
    activeMatches: Array.isArray(raw.activeMatches)
      ? (raw.activeMatches as LiveBoardSnapshot['activeMatches'])
      : [],
    queuedMatches: Array.isArray(raw.queuedMatches)
      ? (raw.queuedMatches as LiveBoardSnapshot['queuedMatches'])
      : [],
    players: Array.isArray(raw.players) ? (raw.players as LiveBoardSnapshot['players']) : [],
    archivedPlayers:
      raw.archivedPlayers && typeof raw.archivedPlayers === 'object'
        ? (raw.archivedPlayers as LiveBoardSnapshot['archivedPlayers'])
        : {},
    roundHistory: Array.isArray(raw.roundHistory)
      ? (raw.roundHistory as LiveBoardSnapshot['roundHistory'])
      : [],
  };
}

export async function fetchFirestoreLiveBoard(shareCode: string): Promise<{
  ok: boolean;
  notFound?: boolean;
  snapshot?: LiveBoardSnapshot;
  message?: string;
}> {
  if (!shareCode || shareCode.length < 6 || !VALID_ID_REGEX.test(shareCode)) {
    return { ok: false, notFound: true, message: '유효하지 않은 QR 링크입니다.' };
  }
  const path = `liveBoards/${shareCode}`;
  try {
    const snap = await getDoc(doc(db, 'liveBoards', shareCode));
    if (!snap.exists()) {
      return { ok: false, notFound: true, message: '만료되었거나 유효하지 않은 QR 링크입니다.' };
    }
    return { ok: true, snapshot: docToLiveBoardSnapshot(snap.data()) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeFirestoreLiveBoard(
  shareCode: string,
  onSnapshotUpdate: (snapshot: LiveBoardSnapshot) => void,
  onNotFound?: () => void
): () => void {
  if (!shareCode || shareCode.length < 6 || !VALID_ID_REGEX.test(shareCode)) {
    onNotFound?.();
    return () => {};
  }
  const path = `liveBoards/${shareCode}`;
  return onSnapshot(
    doc(db, 'liveBoards', shareCode),
    (snap) => {
      if (!snap.exists()) {
        onNotFound?.();
        return;
      }
      onSnapshotUpdate(docToLiveBoardSnapshot(snap.data()));
    },
    (error) => {
      if (isQuotaExceededError(error)) {
        markFirestoreQuotaExceeded(error);
        return;
      }
      console.warn(`[Firestore liveBoard listener warning] ${path}:`, error instanceof Error ? error.message : String(error));
    }
  );
}

// ============================================================================
// Admin Member DB Operations (Bootstrapped Verified Admin via Firestore Rules)
// ============================================================================

export async function fetchFirestoreAdminUsers(): Promise<{
  success: boolean;
  users: AdminMemberSummary[];
  message?: string;
  unauthorized?: boolean;
}> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, users: [], message: '관리자 권한이 필요합니다.', unauthorized: true };
  }
  const envScope = getClientEnvScope();
  const path = 'users';

  try {
    const snap = await getDocs(collection(db, 'users'));

    const summaryResults = await Promise.all(
      snap.docs.map(async (d): Promise<AdminMemberSummary | null> => {
        const u = d.data();
        const sameEnv = u.envScope === envScope;
        let wsData: Record<string, unknown> | null = null;
        let scopedMasterCount = typeof u.masterMemberCount === 'number' ? u.masterMemberCount : 0;
        let scopedWorkoutCount = typeof u.workoutDateCount === 'number' ? u.workoutDateCount : 0;

        if (!sameEnv) {
          // Preview/Production strict isolation: only include an account created in the other
          // environment if it has actually initialized a workspace in this envScope.
          try {
            const wsSnap = await getDoc(doc(db, 'users', d.id, 'workspaces', envScope));
            if (!wsSnap.exists()) {
              return null;
            }
            wsData = wsSnap.data();
            const [mSnap, wSnap] = await Promise.all([
              getDocs(
                query(
                  collection(db, 'users', d.id, 'masterMembers'),
                  where('ownerId', '==', d.id),
                  where('envScope', '==', envScope)
                )
              ),
              getDocs(
                query(
                  collection(db, 'users', d.id, 'workoutRecords'),
                  where('ownerId', '==', d.id),
                  where('envScope', '==', envScope)
                )
              ),
            ]);
            scopedMasterCount = mSnap.size;
            scopedWorkoutCount = wSnap.size;
          } catch {
            return null;
          }
        }

        let email = d.id;
        let profileImage: string | undefined;
        try {
          const pSnap = await getDoc(doc(db, 'users', d.id, 'private', 'profile'));
          if (pSnap.exists()) {
            const p = pSnap.data();
            if (typeof p.email === 'string' && p.email) email = p.email;
            if (isSafeProfileImageDataUrl(p.profileImage)) {
              profileImage = p.profileImage;
            }
          }
        } catch {
          // ignore per-doc private read error
        }

        const playersArr = wsData && Array.isArray(wsData.players) ? wsData.players : null;
        const courtsArr = wsData && Array.isArray(wsData.courts) ? wsData.courts : null;
        const roundsArr = wsData && Array.isArray(wsData.roundHistory)
          ? (wsData.roundHistory as Array<{ matches?: unknown[] }>)
          : null;

        return {
          id: d.id,
          identifier: email,
          displayName: typeof u.displayName === 'string' ? u.displayName : email,
          nickname: typeof u.nickname === 'string' && u.nickname.trim() ? u.nickname.trim() : undefined,
          introMessage:
            typeof u.introMessage === 'string' && u.introMessage.trim()
              ? u.introMessage.trim()
              : undefined,
          profileImage,
          role: 'user' as const,
          approvalStatus:
            email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
              ? ('approved' as const)
              : normalizeApprovalStatus(u.approvalStatus),
          approvalReviewedAt:
            typeof u.approvalReviewedAt === 'number' && Number.isFinite(u.approvalReviewedAt)
              ? u.approvalReviewedAt
              : undefined,
          createdAt: timestampToMillis(u.createdAt, Date.now()),
          hasCloudData: wsData ? true : Boolean(u.hasCloudData),
          lastSyncedAt: wsData
            ? timestampToMillis(wsData.updatedAt, Date.now())
            : typeof u.lastSyncedAt === 'number' && u.lastSyncedAt > 0
            ? u.lastSyncedAt
            : null,
          meetupName: wsData
            ? typeof wsData.meetupName === 'string'
              ? wsData.meetupName
              : ''
            : typeof u.meetupName === 'string'
            ? u.meetupName
            : '',
          masterMemberCount: scopedMasterCount,
          playerCount: playersArr
            ? playersArr.length
            : typeof u.playerCount === 'number'
            ? u.playerCount
            : 0,
          courtCount: courtsArr
            ? courtsArr.length
            : typeof u.courtCount === 'number'
            ? u.courtCount
            : 0,
          workoutDateCount: scopedWorkoutCount,
          completedMatchCount: roundsArr
            ? roundsArr.reduce((acc, r) => acc + (Array.isArray(r.matches) ? r.matches.length : 0), 0)
            : typeof u.completedMatchCount === 'number'
            ? u.completedMatchCount
            : 0,
        };
      })
    );

    const summaries = summaryResults.filter((item): item is AdminMemberSummary => item !== null);
    summaries.sort((a, b) => (b.lastSyncedAt ?? b.createdAt) - (a.lastSyncedAt ?? a.createdAt));
    return { success: true, users: summaries };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeFirestoreAdminUsers(
  onChange: (event: { reason: string; userId: string | null; updatedAt: number }) => void,
  onConnected?: () => void
): () => void {
  if (!isFirebaseBootstrapAdmin()) return () => {};
  let initial = true;
  return onSnapshot(
    collection(db, 'users'),
    () => {
      if (initial) {
        initial = false;
        onConnected?.();
        return;
      }
      onChange({ reason: 'firestore_sync', userId: null, updatedAt: Date.now() });
    },
    (error) => {
      if (isQuotaExceededError(error)) {
        markFirestoreQuotaExceeded(error);
        return;
      }
      console.warn('[Firestore admin users listener warning]:', error instanceof Error ? error.message : String(error));
    }
  );
}

export async function fetchFirestoreAdminUserDetail(userId: string): Promise<{
  success: boolean;
  detail?: AdminMemberDetail;
  message?: string;
  notFound?: boolean;
  unauthorized?: boolean;
}> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 권한이 필요합니다.', unauthorized: true };
  }
  const envScope = getClientEnvScope();
  const userPath = `users/${userId}`;

  try {
    const userSnap = await getDoc(doc(db, 'users', userId));
    if (!userSnap.exists()) {
      return { success: false, notFound: true, message: '해당 회원을 찾을 수 없습니다.' };
    }
    const u = userSnap.data();
    const [privSnap, wsSnap, membersSnap, workoutsSnap] = await Promise.all([
      getDoc(doc(db, 'users', userId, 'private', 'profile')),
      getDoc(doc(db, 'users', userId, 'workspaces', envScope)),
      getDocs(
        query(
          collection(db, 'users', userId, 'masterMembers'),
          where('ownerId', '==', userId),
          where('envScope', '==', envScope)
        )
      ),
      getDocs(
        query(
          collection(db, 'users', userId, 'workoutRecords'),
          where('ownerId', '==', userId),
          where('envScope', '==', envScope)
        )
      ),
    ]);

    const p = privSnap.exists() ? privSnap.data() : {};
    const ws = wsSnap.exists() ? wsSnap.data() : null;
    const memberDocs = membersSnap.docs.map((d) => d.data());
    const workoutDocs = workoutsSnap.docs.map((d) => d.data());

    const rawData = workspaceAndSubcollectionsToStorageMap(ws, memberDocs, workoutDocs);

    const masterMembers: AdminMasterMemberItem[] = memberDocs
      .map((m) => {
        const excludedMemberIds = Array.isArray(m.excludedMemberIds)
          ? m.excludedMemberIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          : [];
        return {
          id: String(m.memberId || ''),
          name: String(m.name || ''),
          gender: normalizeMemberGender(m.gender),
          tier: (['A', 'B', 'C', 'D', 'E'].includes(String(m.tier)) ? String(m.tier) : 'C') as
            | 'A'
            | 'B'
            | 'C'
            | 'D'
            | 'E',
          registeredAt: typeof m.registeredAt === 'number' ? m.registeredAt : undefined,
          ...(excludedMemberIds.length > 0 ? { excludedMemberIds } : {}),
          createdAt: timestampToMillis(m.createdAt, Date.now()),
        };
      })
      .sort((a, b) => (a.registeredAt ?? a.createdAt ?? 0) - (b.registeredAt ?? b.createdAt ?? 0));

    const workoutRecordsObj: AdminMemberDetail['db']['workoutRecords'] = {};
    for (const wd of workoutDocs) {
      if (typeof wd.dateKey === 'string' && wd.record && typeof wd.record === 'object') {
        workoutRecordsObj[wd.dateKey] = wd.record as AdminMemberDetail['db']['workoutRecords'][string];
      }
    }

    const players = Array.isArray(ws?.players)
      ? (ws.players as AdminMemberDetail['db']['players'])
      : [];
    const courts = Array.isArray(ws?.courts)
      ? (ws.courts as AdminMemberDetail['db']['courts'])
      : [];
    const roundHistory = Array.isArray(ws?.roundHistory)
      ? (ws.roundHistory as AdminMemberDetail['db']['roundHistory'])
      : [];

    const summary: AdminMemberSummary = {
      id: userId,
      identifier: typeof p.email === 'string' && p.email ? p.email : userId,
      displayName: typeof u.displayName === 'string' ? u.displayName : userId,
      nickname: typeof u.nickname === 'string' && u.nickname.trim() ? u.nickname.trim() : undefined,
      introMessage:
        typeof u.introMessage === 'string' && u.introMessage.trim()
          ? u.introMessage.trim()
          : undefined,
      profileImage: isSafeProfileImageDataUrl(p.profileImage) ? p.profileImage : undefined,
      role: 'user',
      approvalStatus:
        typeof p.email === 'string' &&
        p.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
          ? 'approved'
          : normalizeApprovalStatus(u.approvalStatus),
      approvalReviewedAt:
        typeof u.approvalReviewedAt === 'number' && Number.isFinite(u.approvalReviewedAt)
          ? u.approvalReviewedAt
          : undefined,
      createdAt: timestampToMillis(u.createdAt, Date.now()),
      hasCloudData: Boolean(ws || memberDocs.length > 0 || workoutDocs.length > 0),
      lastSyncedAt: ws ? timestampToMillis(ws.updatedAt, Date.now()) : null,
      meetupName: typeof ws?.meetupName === 'string' ? ws.meetupName : String(u.meetupName || ''),
      masterMemberCount: masterMembers.length,
      playerCount: players.length,
      courtCount: courts.length,
      workoutDateCount: Object.keys(workoutRecordsObj).length,
      completedMatchCount: roundHistory.reduce(
        (acc, r) => acc + (Array.isArray(r.matches) ? r.matches.length : 0),
        0
      ),
    };

    return {
      success: true,
      detail: {
        user: summary,
        db: {
          updatedAt: summary.lastSyncedAt,
          meetupName: summary.meetupName,
          masterMembers,
          players,
          courts,
          roundHistory,
          workoutRecords: workoutRecordsObj,
          rawData,
        },
      },
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }
}

export async function updateFirestoreAdminUser(
  userId: string,
  payload: {
    displayName?: string;
    nickname?: string;
    clearProfileImage?: boolean;
    introMessage?: string;
    approvalStatus?: AccountApprovalStatus;
  }
): Promise<{ success: boolean; user?: AdminMemberSummary; message?: string }> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 권한이 필요합니다.' };
  }
  const now = Date.now();
  try {
    const userPatch: Record<string, unknown> = {};
    if (typeof payload.displayName === 'string' && payload.displayName.trim()) {
      userPatch.displayName = clampString(payload.displayName.trim(), 80);
    }
    if ('introMessage' in payload && payload.introMessage !== undefined) {
      const cleanIntro = sanitizeMemberIntroFields({ introMessage: payload.introMessage });
      userPatch.introMessage = cleanIntro.introMessage ?? '';
    }
    if (
      payload.approvalStatus === 'pending' ||
      payload.approvalStatus === 'approved' ||
      payload.approvalStatus === 'rejected'
    ) {
      userPatch.approvalStatus = payload.approvalStatus;
      userPatch.approvalReviewedAt = now;
    }
    if (typeof payload.nickname === 'string' && payload.nickname.trim()) {
      const trimmedNick = payload.nickname.trim();
      if (trimmedNick.length > 30 || /[\x00-\x1F\x7F]/.test(trimmedNick)) {
        return { success: false, message: '별명은 1자 이상 30자 이하의 올바른 문자로 입력해주세요.' };
      }
      try {
        const idToken = await auth.currentUser?.getIdToken();
        const checkRes = await fetch('/api/auth/check-nickname', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          credentials: 'same-origin',
          cache: 'no-store',
          body: JSON.stringify({ nickname: trimmedNick, excludeUserId: userId }),
        });
        const checkData = (await checkRes.json().catch(() => ({}))) as {
          success?: boolean;
          available?: boolean;
          message?: string;
        };
        if (!checkRes.ok || !checkData.success || !checkData.available) {
          return {
            success: false,
            message: checkData.message || '동일한 별명이 있습니다.',
          };
        }
      } catch {
        return {
          success: false,
          message: '별명 중복 확인 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
        };
      }
      userPatch.nickname = clampString(trimmedNick, 30);
    }
    if (Object.keys(userPatch).length > 0) {
      await updateDoc(doc(db, 'users', userId), {
        ...userPatch,
        profileUpdatedAt: now,
        updatedAt: serverTimestamp(),
      });
    }
    if (payload.clearProfileImage) {
      const privRef = doc(db, 'users', userId, 'private', 'profile');
      const privSnap = await getDoc(privRef);
      if (privSnap.exists()) {
        await updateDoc(privRef, {
          profileImage: '',
          updatedAt: serverTimestamp(),
        });
      }
    }
    const detail = await fetchFirestoreAdminUserDetail(userId);
    return { success: true, user: detail.detail?.user };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${userId}`);
  }
}

export async function updateFirestoreAdminUserMasterMembers(
  userId: string,
  masterMembers: AdminMasterMemberItem[]
): Promise<{
  success: boolean;
  masterMembers?: AdminMasterMemberItem[];
  user?: AdminMemberSummary;
  message?: string;
}> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 권한이 필요합니다.' };
  }
  const envScope = getClientEnvScope();
  const { count } = await syncMasterMembersSubcollection(
    userId,
    envScope,
    masterMembers as unknown as Array<Record<string, unknown>>
  );
  try {
    // Bump workspace version so any open client immediately reflects admin's master member edits
    const wsRef = doc(db, 'users', userId, 'workspaces', envScope);
    const wsSnap = await getDoc(wsRef);
    if (wsSnap.exists()) {
      const prevVer = typeof wsSnap.data()?.version === 'number' ? wsSnap.data().version : 0;
      await updateDoc(wsRef, {
        version: prevVer + 1,
        clientId: 'admin_db_edit',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(wsRef, {
        ownerId: userId,
        envScope,
        version: 1,
        clientId: 'admin_db_edit',
        meetupName: '',
        viewingWorkoutDate: '',
        options: {},
        fourAmState: {},
        uiFlags: {},
        players: [],
        courts: [],
        activeMatches: [],
        queuedMatches: [],
        roundHistory: [],
        archivedPlayers: {},
        todayLiveStash: {},
        bulkRegisterDraft: {},
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await updateDoc(doc(db, 'users', userId), {
      hasCloudData: true,
      masterMemberCount: count,
      lastSyncedAt: Date.now(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${userId}`);
  }
  const detail = await fetchFirestoreAdminUserDetail(userId);
  return {
    success: true,
    masterMembers: detail.detail?.db.masterMembers || masterMembers,
    user: detail.detail?.user,
  };
}

export async function deleteFirestoreAdminUser(
  userId: string
): Promise<{ success: boolean; message?: string }> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 권한이 필요합니다.' };
  }
  const envScope = getClientEnvScope();
  try {
    const userRef = doc(db, 'users', userId);
    const userSnap = await getDoc(userRef);
    const liveShareCode =
      userSnap.exists() && typeof userSnap.data()?.liveShareCode === 'string'
        ? userSnap.data().liveShareCode
        : '';

    const [membersSnap, workoutsSnap, backupsSnap] = await Promise.all([
      getDocs(query(collection(db, 'users', userId, 'masterMembers'), where('ownerId', '==', userId))),
      getDocs(query(collection(db, 'users', userId, 'workoutRecords'), where('ownerId', '==', userId))),
      getDocs(query(collection(db, 'users', userId, 'backups'), where('ownerId', '==', userId))),
    ]);

    const refsToDelete = [
      ...membersSnap.docs.map((d) => d.ref),
      ...workoutsSnap.docs.map((d) => d.ref),
      ...backupsSnap.docs.map((d) => d.ref),
      doc(db, 'users', userId, 'workspaces', envScope),
      doc(db, 'users', userId, 'private', 'profile'),
      userRef,
    ];
    if (liveShareCode && liveShareCode.length >= 6 && VALID_ID_REGEX.test(liveShareCode)) {
      refsToDelete.push(doc(db, 'liveBoards', liveShareCode));
    }

    for (let i = 0; i < refsToDelete.length; i += 400) {
      const batch = writeBatch(db);
      refsToDelete.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
    return { success: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${userId}`);
  }
}

export async function exportFirestoreFullAdminDb(): Promise<{
  success: boolean;
  snapshot?: Record<string, unknown>;
  message?: string;
}> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 권한이 필요합니다.' };
  }
  const listRes = await fetchFirestoreAdminUsers();
  if (!listRes.success) return { success: false, message: listRes.message };

  const details = await Promise.all(
    listRes.users.map((u) => fetchFirestoreAdminUserDetail(u.id))
  );
  const accounts = details
    .filter((d) => d.success && d.detail)
    .map((d) => ({
      user: d.detail!.user,
      rawData: d.detail!.db.rawData,
    }));

  return {
    success: true,
    snapshot: {
      app: 'MintonMatchMaker',
      format: 'minton_firestore_full_db_v1',
      envScope: getClientEnvScope(),
      exportedAt: Date.now(),
      accounts,
    },
  };
}

export async function restoreFirestoreFullAdminDb(snapshot: unknown): Promise<{
  success: boolean;
  restoredAccountCount?: number;
  updatedAccountCount?: number;
  restoredEnvelopeCount?: number;
  totalUsers?: number;
  message?: string;
}> {
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 권한이 필요합니다.' };
  }
  if (!snapshot || typeof snapshot !== 'object') {
    return { success: false, message: '올바른 백업 파일 형식이 아닙니다.' };
  }
  const envScope = getClientEnvScope();
  const snapObj = snapshot as Record<string, unknown>;
  const accounts = Array.isArray(snapObj.accounts) ? snapObj.accounts : [];
  let restoredAccountCount = 0;
  let updatedAccountCount = 0;
  let restoredEnvelopeCount = 0;

  for (const item of accounts) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as {
      user?: {
        id?: string;
        identifier?: string;
        displayName?: string;
        profileImage?: string;
      };
      rawData?: Record<string, string>;
    };
    const uid = entry.user?.id;
    if (!uid || !VALID_ID_REGEX.test(uid)) continue;

    const userRef = doc(db, 'users', uid);
    const privRef = doc(db, 'users', uid, 'private', 'profile');
    const now = Date.now();
    const displayName = clampString(
      (entry.user?.displayName || entry.user?.identifier || '회원').trim(),
      80,
      '회원'
    );
    const email = clampString(
      (entry.user?.identifier || `${uid}@google.local`).trim(),
      254,
      `${uid}@google.local`
    );
    const profileImage = isSafeProfileImageDataUrl(entry.user?.profileImage)
      ? clampString(entry.user.profileImage, 320000)
      : '';

    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        displayName,
        role: 'user',
        envScope,
        liveShareCode: '',
        hasCloudData: false,
        meetupName: '',
        masterMemberCount: 0,
        playerCount: 0,
        courtCount: 0,
        workoutDateCount: 0,
        completedMatchCount: 0,
        lastSyncedAt: 0,
        profileUpdatedAt: now,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(privRef, {
        uid,
        email,
        profileImage,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      restoredAccountCount += 1;
    } else {
      await updateDoc(userRef, {
        displayName,
        profileUpdatedAt: now,
        updatedAt: serverTimestamp(),
      });
      const privSnap = await getDoc(privRef);
      if (privSnap.exists() && profileImage) {
        await updateDoc(privRef, {
          profileImage,
          updatedAt: serverTimestamp(),
        });
      } else if (!privSnap.exists()) {
        await setDoc(privRef, {
          uid,
          email,
          profileImage,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      updatedAccountCount += 1;
    }

    if (entry.rawData && typeof entry.rawData === 'object') {
      await pushFirestoreUserCloudData(uid, entry.rawData, 'admin_restore', {
        allowEmptyMasterMembers: true,
        allowEmptyWorkoutRecords: true,
      });
      restoredEnvelopeCount += 1;
    }
  }

  const listAfter = await fetchFirestoreAdminUsers();
  return {
    success: true,
    restoredAccountCount,
    updatedAccountCount,
    restoredEnvelopeCount,
    totalUsers: listAfter.users.length,
  };
}
