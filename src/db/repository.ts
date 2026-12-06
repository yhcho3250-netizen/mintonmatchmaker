import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { adminDb } from '../lib/firebase-admin.ts';
import { sanitizeMemberIntroFields } from '../utils/memberIntro.ts';

export type DbEnvScope = 'preview' | 'production';

export interface StoredUserRecord {
  id: string;
  uid?: string;
  accountType?: 'local' | 'google';
  identifier: string;
  normalizedIdentifier: string;
  username?: string;
  normalizedUsername?: string;
  phoneDigits?: string;
  email?: string;
  googleUid?: string;
  googleEmail?: string;
  normalizedGoogleEmail?: string;
  googleLinkedAt?: number;
  displayName: string;
  nickname?: string;
  normalizedNickname?: string;
  gender?: 'M' | 'F';
  ageGroup?: string;
  birthYear?: number;
  birthDate?: string;
  introRegion?: string;
  introClub?: string;
  introJoinSource?: string;
  introMessage?: string;
  emailVerified?: boolean;
  termsAgreedAt?: number;
  privacyAgreedAt?: number;
  termsVersion?: string;
  profileImage?: string;
  profileUpdatedAt?: number;
  role?: 'admin' | 'user';
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  approvalReviewedAt?: number;
  liveShareCode?: string;
  passwordSalt: string;
  passwordHash: string;
  autoLoginEnabled?: boolean;
  lastLoginAt?: number;
  passwordUpdatedAt?: number;
  mustChangePassword?: boolean;
  masterMemberCount?: number;
  workoutDateCount?: number;
  playerCount?: number;
  appInstalled?: boolean;
  appRuntimeType?: string;
  appInstalledAt?: number;
  createdAt: number;
}

export type VerificationCodePurpose = 'register' | 'find_id' | 'find_password';

export interface StoredVerificationCodeRecord {
  id: string;
  envScope: DbEnvScope;
  purpose: VerificationCodePurpose;
  email: string;
  userId?: string;
  codeDigest: string;
  expiresAt: number;
  sentAt: number;
  attempts: number;
  consumed: boolean;
  updatedAt: number;
}

export interface StoredUserDataEnvelope {
  userId: string;
  identifier: string;
  version?: number;
  updatedAt: number;
  profileImage?: string;
  lastNonEmptyMasterMembers?: string;
  data: Record<string, string>;
}

export interface ServerBackupSlot {
  id: string;
  fileName: string;
  createdAt: number;
  memberCount: number;
  playerCount: number;
  jsonContent: string;
}

export class PersistentDbPermissionError extends Error {
  readonly code = 'FIRESTORE_PERMISSION_DENIED';
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'PersistentDbPermissionError';
  }
}

export class PersistentDbQuotaExceededError extends Error {
  readonly code = 'FIRESTORE_QUOTA_EXCEEDED';
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'PersistentDbQuotaExceededError';
  }
}

const MAX_BACKUP_SLOTS = 30;
const INLINE_ENVELOPE_MAX_BYTES = 680_000;
const CHUNK_STRING_MAX_CHARS = 520_000;

const NATIVE_USERS_COL = 'nativeUsers';
const NATIVE_VERIFICATION_CODES_COL = 'nativeVerificationCodes';
const NATIVE_ENVELOPES_COL = 'nativeUserEnvelopes';
const NATIVE_ENVELOPE_CHUNKS_SUBCOL = 'chunks';
const NATIVE_BACKUP_SLOTS_COL = 'nativeBackupSlots';
const NATIVE_RUNTIME_CONFIG_COL = 'nativeRuntimeConfig';

const LEGACY_TMP_STORE_DIR = path.join(os.tmpdir(), 'minton_matchmaker_runtime_store_v1');
const migratedEnvScopes = new Set<DbEnvScope>();

function makeScopedDocId(envScope: DbEnvScope, rawId: string): string {
  const safe = rawId.replace(/[^a-zA-Z0-9_.\-]/g, '_').slice(0, 180);
  return `${envScope}__${safe}`;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function classifyFirestoreError(err: unknown, context: string): never {
  const anyErr = err as { code?: number | string; message?: string } | null;
  const code = anyErr?.code;
  const msg = typeof anyErr?.message === 'string' ? anyErr.message : String(err || '');
  const isPermDenied =
    code === 7 ||
    code === 'permission-denied' ||
    code === 'PERMISSION_DENIED' ||
    /PERMISSION_DENIED|Missing or insufficient permissions|7 PERMISSION_DENIED|HTTP 403/i.test(msg);
  const isQuotaExceeded =
    code === 8 ||
    code === 'resource-exhausted' ||
    code === 'RESOURCE_EXHAUSTED' ||
    /RESOURCE_EXHAUSTED|Quota limit exceeded|Quota exceeded|Free daily write units/i.test(msg);

  console.error(`[PersistentFirestore:${context}]`, msg);
  if (isPermDenied) {
    throw new PersistentDbPermissionError(
      '일시적인 접근 권한 오류가 발생했습니다. 관리자에게 문의하거나 잠시 후 다시 시도해주세요.',
      err
    );
  }
  if (isQuotaExceeded) {
    throw new PersistentDbQuotaExceededError(
      '오늘 저장 한도가 초과되었습니다. 변경 사항은 기기에 안전하게 보관되며 내일 자동으로 초기화됩니다.',
      err
    );
  }
  throw new Error('정보를 처리하는 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.', {
    cause: err,
  });
}

function toStoredUserRecord(docData: Record<string, unknown>): StoredUserRecord {
  return {
    id: String(docData.id || ''),
    uid: typeof docData.uid === 'string' ? docData.uid : undefined,
    accountType: docData.accountType === 'google' ? 'google' : 'local',
    identifier: String(docData.identifier || ''),
    normalizedIdentifier: String(docData.normalizedIdentifier || ''),
    username: typeof docData.username === 'string' ? docData.username : undefined,
    normalizedUsername:
      typeof docData.normalizedUsername === 'string' ? docData.normalizedUsername : undefined,
    phoneDigits: typeof docData.phoneDigits === 'string' ? docData.phoneDigits : undefined,
    email: typeof docData.email === 'string' ? docData.email : undefined,
    googleUid:
      typeof docData.googleUid === 'string' && docData.googleUid.trim()
        ? docData.googleUid.trim()
        : undefined,
    googleEmail:
      typeof docData.googleEmail === 'string' && docData.googleEmail.trim()
        ? docData.googleEmail.trim().toLowerCase()
        : undefined,
    normalizedGoogleEmail:
      typeof docData.normalizedGoogleEmail === 'string' && docData.normalizedGoogleEmail.trim()
        ? docData.normalizedGoogleEmail.trim().toLowerCase()
        : typeof docData.googleEmail === 'string' && docData.googleEmail.trim()
        ? docData.googleEmail.trim().toLowerCase()
        : undefined,
    googleLinkedAt:
      typeof docData.googleLinkedAt === 'number' && Number.isFinite(docData.googleLinkedAt)
        ? Math.floor(docData.googleLinkedAt)
        : undefined,
    displayName: String(docData.displayName || ''),
    nickname: typeof docData.nickname === 'string' && docData.nickname.trim() ? docData.nickname.trim() : undefined,
    normalizedNickname:
      typeof docData.normalizedNickname === 'string' && docData.normalizedNickname.trim()
        ? docData.normalizedNickname.trim().toLowerCase()
        : typeof docData.nickname === 'string' && docData.nickname.trim()
        ? docData.nickname.trim().toLowerCase()
        : undefined,
    gender: docData.gender === 'M' || docData.gender === 'F' ? docData.gender : undefined,
    ageGroup: typeof docData.ageGroup === 'string' ? docData.ageGroup : undefined,
    birthDate:
      typeof docData.birthDate === 'string' && /^\d{8}$/.test(docData.birthDate.trim())
        ? docData.birthDate.trim()
        : undefined,
    birthYear:
      typeof docData.birthYear === 'number'
        ? docData.birthYear
        : typeof docData.birthDate === 'string' && /^\d{8}$/.test(docData.birthDate.trim())
        ? Number(docData.birthDate.trim().slice(0, 4))
        : undefined,
    ...sanitizeMemberIntroFields({
      introRegion: docData.introRegion,
      introClub: docData.introClub,
      introJoinSource: docData.introJoinSource,
      introMessage: docData.introMessage,
    }),
    emailVerified: docData.emailVerified === true,
    termsAgreedAt: typeof docData.termsAgreedAt === 'number' ? docData.termsAgreedAt : undefined,
    privacyAgreedAt:
      typeof docData.privacyAgreedAt === 'number' ? docData.privacyAgreedAt : undefined,
    termsVersion:
      typeof docData.termsVersion === 'string' && docData.termsVersion.trim()
        ? docData.termsVersion.trim().slice(0, 40)
        : undefined,
    profileImage: typeof docData.profileImage === 'string' ? docData.profileImage : undefined,
    profileUpdatedAt:
      typeof docData.profileUpdatedAt === 'number' ? docData.profileUpdatedAt : undefined,
    role: docData.role === 'admin' ? 'admin' : 'user',
    approvalStatus:
      docData.approvalStatus === 'pending' ||
      docData.approvalStatus === 'approved' ||
      docData.approvalStatus === 'rejected'
        ? docData.approvalStatus
        : 'approved',
    approvalReviewedAt:
      typeof docData.approvalReviewedAt === 'number' && Number.isFinite(docData.approvalReviewedAt)
        ? Math.floor(docData.approvalReviewedAt)
        : undefined,
    liveShareCode: typeof docData.liveShareCode === 'string' ? docData.liveShareCode : undefined,
    passwordSalt: String(docData.passwordSalt || ''),
    passwordHash: String(docData.passwordHash || ''),
    autoLoginEnabled: docData.autoLoginEnabled === true,
    lastLoginAt: typeof docData.lastLoginAt === 'number' ? docData.lastLoginAt : undefined,
    passwordUpdatedAt:
      typeof docData.passwordUpdatedAt === 'number' ? docData.passwordUpdatedAt : undefined,
    mustChangePassword: docData.mustChangePassword === true,
    masterMemberCount:
      typeof docData.masterMemberCount === 'number' && Number.isFinite(docData.masterMemberCount)
        ? Math.max(0, Math.floor(docData.masterMemberCount))
        : undefined,
    workoutDateCount:
      typeof docData.workoutDateCount === 'number' && Number.isFinite(docData.workoutDateCount)
        ? Math.max(0, Math.floor(docData.workoutDateCount))
        : undefined,
    playerCount:
      typeof docData.playerCount === 'number' && Number.isFinite(docData.playerCount)
        ? Math.max(0, Math.floor(docData.playerCount))
        : undefined,
    appInstalled: typeof docData.appInstalled === 'boolean' ? docData.appInstalled : undefined,
    appRuntimeType:
      typeof docData.appRuntimeType === 'string' && docData.appRuntimeType.trim()
        ? docData.appRuntimeType.trim().slice(0, 32)
        : undefined,
    appInstalledAt:
      typeof docData.appInstalledAt === 'number' && Number.isFinite(docData.appInstalledAt)
        ? Math.floor(docData.appInstalledAt)
        : undefined,
    createdAt: typeof docData.createdAt === 'number' ? docData.createdAt : Date.now(),
  };
}

function buildUserDocPayload(
  envScope: DbEnvScope,
  record: StoredUserRecord
): Record<string, unknown> {
  const normUsername = (record.normalizedUsername || record.username || '').trim().toLowerCase();
  const normNickname = (record.normalizedNickname || record.nickname || '').trim().toLowerCase();
  const normEmail = (record.email || '').trim().toLowerCase();
  const normGoogleUid = (record.googleUid || '').trim();
  const normGoogleEmail = (record.normalizedGoogleEmail || record.googleEmail || '').trim().toLowerCase();
  const normIdentifier = (record.normalizedIdentifier || record.identifier || '').trim().toLowerCase();

  const cleanBirthDate =
    typeof record.birthDate === 'string' && /^\d{8}$/.test(record.birthDate.trim())
      ? record.birthDate.trim()
      : undefined;
  const derivedBirthYear =
    typeof record.birthYear === 'number' && Number.isInteger(record.birthYear)
      ? record.birthYear
      : cleanBirthDate
      ? Number(cleanBirthDate.slice(0, 4))
      : undefined;

  const cleanIntro = sanitizeMemberIntroFields({
    introRegion: record.introRegion,
    introClub: record.introClub,
    introJoinSource: record.introJoinSource,
    introMessage: record.introMessage,
  });

  return stripUndefined({
    ...record,
    birthDate: cleanBirthDate,
    birthYear: derivedBirthYear,
    introRegion: cleanIntro.introRegion,
    introClub: cleanIntro.introClub,
    introJoinSource: cleanIntro.introJoinSource,
    introMessage: cleanIntro.introMessage,
    envScope,
    accountType: record.accountType || (record.id.startsWith('local_') ? 'local' : 'google'),
    normalizedIdentifier: normIdentifier,
    normalizedUsername: normUsername || undefined,
    nickname: record.nickname?.trim() || undefined,
    normalizedNickname: normNickname || undefined,
    profileUpdatedAt: record.profileUpdatedAt ?? record.createdAt ?? Date.now(),
    role: record.role === 'admin' ? 'admin' : 'user',
    approvalStatus:
      record.approvalStatus === 'pending' ||
      record.approvalStatus === 'approved' ||
      record.approvalStatus === 'rejected'
        ? record.approvalStatus
        : 'approved',
    approvalReviewedAt:
      typeof record.approvalReviewedAt === 'number' && Number.isFinite(record.approvalReviewedAt)
        ? Math.floor(record.approvalReviewedAt)
        : undefined,
    googleUid: normGoogleUid || undefined,
    googleEmail: normGoogleEmail || undefined,
    normalizedGoogleEmail: normGoogleEmail || undefined,
    googleLinkedAt:
      typeof record.googleLinkedAt === 'number' && Number.isFinite(record.googleLinkedAt)
        ? Math.floor(record.googleLinkedAt)
        : undefined,
    // Single-field composite keys avoid requiring manual Firestore composite indexes
    envUsernameKey: normUsername ? `${envScope}__${normUsername}` : undefined,
    envNicknameKey: normNickname ? `${envScope}__${normNickname}` : undefined,
    envEmailKey: normEmail ? `${envScope}__${normEmail}` : undefined,
    envGoogleUidKey: normGoogleUid ? `${envScope}__${normGoogleUid}` : undefined,
    envGoogleEmailKey: normGoogleEmail ? `${envScope}__${normGoogleEmail}` : undefined,
    envIdentifierKey: normIdentifier ? `${envScope}__${normIdentifier}` : undefined,
    envShareCodeKey: record.liveShareCode ? `${envScope}__${record.liveShareCode}` : undefined,
    envUidKey: record.uid ? `${envScope}__${record.uid}` : undefined,
    envPhoneKey: record.phoneDigits ? `${envScope}__${record.phoneDigits}` : undefined,
  });
}

async function migrateLegacyTmpStoreOnce(envScope: DbEnvScope): Promise<void> {
  if (migratedEnvScopes.has(envScope)) return;
  const legacyFile = path.join(LEGACY_TMP_STORE_DIR, `${envScope}_store.json`);
  if (!fs.existsSync(legacyFile)) {
    migratedEnvScopes.add(envScope);
    return;
  }

  try {
    const raw = fs.readFileSync(legacyFile, 'utf8');
    const parsed = JSON.parse(raw) as {
      users?: StoredUserRecord[];
      envelopes?: Record<string, StoredUserDataEnvelope>;
    };
    const legacyUsers = Array.isArray(parsed?.users) ? parsed.users : [];
    const legacyEnvelopes =
      parsed?.envelopes && typeof parsed.envelopes === 'object' ? parsed.envelopes : {};

    for (const user of legacyUsers) {
      if (!user || typeof user.id !== 'string' || !user.id.startsWith('local_')) continue;
      const docRef = adminDb.collection(NATIVE_USERS_COL).doc(makeScopedDocId(envScope, user.id));
      const snap = await docRef.get();
      if (!snap.exists) {
        await docRef.set(buildUserDocPayload(envScope, user));
      }
      const envData = legacyEnvelopes[user.id];
      if (envData && envData.userId === user.id) {
        const envRef = adminDb
          .collection(NATIVE_ENVELOPES_COL)
          .doc(makeScopedDocId(envScope, user.id));
        const envSnap = await envRef.get();
        if (!envSnap.exists) {
          await writeEnvelopeInternal(envScope, envData);
        }
      }
    }
    migratedEnvScopes.add(envScope);
  } catch (err) {
    // Only mark skipped if file parse failed; let permission errors surface on actual DB operations
    const anyErr = err as { code?: number | string } | null;
    if (anyErr?.code !== 7 && anyErr?.code !== 'permission-denied') {
      migratedEnvScopes.add(envScope);
    }
  }
}

async function deleteSubcollectionDocs(
  parentRef: FirebaseFirestore.DocumentReference,
  subcollectionName: string
): Promise<void> {
  const snap = await parentRef.collection(subcollectionName).get();
  if (snap.empty) return;
  const batch = adminDb.batch();
  snap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
  await batch.commit();
}

async function readEnvelopeDoc(
  docSnap: FirebaseFirestore.DocumentSnapshot
): Promise<StoredUserDataEnvelope | null> {
  if (!docSnap.exists) return null;
  const raw = docSnap.data() as Record<string, unknown> | undefined;
  if (!raw) return null;

  let dataMap: Record<string, string> = {};
  if (raw.chunked === true) {
    const chunkSnap = await docSnap.ref.collection(NATIVE_ENVELOPE_CHUNKS_SUBCOL).get();
    const partsByKey = new Map<string, { idx: number; text: string }[]>();
    chunkSnap.docs.forEach((chunkDoc) => {
      const c = chunkDoc.data() as {
        dataKey?: string;
        partIndex?: number;
        value?: string;
      };
      if (typeof c.dataKey === 'string' && typeof c.value === 'string') {
        const arr = partsByKey.get(c.dataKey) || [];
        arr.push({ idx: typeof c.partIndex === 'number' ? c.partIndex : 0, text: c.value });
        partsByKey.set(c.dataKey, arr);
      }
    });
    partsByKey.forEach((parts, key) => {
      parts.sort((a, b) => a.idx - b.idx);
      dataMap[key] = parts.map((p) => p.text).join('');
    });
  } else if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
    const src = raw.data as Record<string, unknown>;
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === 'string') {
        dataMap[k] = v;
      }
    }
  }

  return {
    userId: String(raw.userId || ''),
    identifier: String(raw.identifier || ''),
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    profileImage: typeof raw.profileImage === 'string' ? raw.profileImage : undefined,
    lastNonEmptyMasterMembers:
      typeof raw.lastNonEmptyMasterMembers === 'string'
        ? raw.lastNonEmptyMasterMembers
        : undefined,
    data: dataMap,
  };
}

async function writeEnvelopeInternal(
  envScope: DbEnvScope,
  envelope: StoredUserDataEnvelope
): Promise<void> {
  const docRef = adminDb
    .collection(NATIVE_ENVELOPES_COL)
    .doc(makeScopedDocId(envScope, envelope.userId));

  const cleanData: Record<string, string> = {};
  for (const [k, v] of Object.entries(envelope.data || {})) {
    if (typeof v === 'string') {
      cleanData[k] = v;
    }
  }

  const approxBytes = Buffer.byteLength(
    JSON.stringify({
      userId: envelope.userId,
      identifier: envelope.identifier,
      version: envelope.version ?? 1,
      updatedAt: envelope.updatedAt,
      profileImage: envelope.profileImage,
      lastNonEmptyMasterMembers: envelope.lastNonEmptyMasterMembers,
      data: cleanData,
    }),
    'utf8'
  );

  if (approxBytes <= INLINE_ENVELOPE_MAX_BYTES) {
    const prevSnap = await docRef.get().catch(() => null);
    const wasChunked = Boolean(prevSnap?.exists && prevSnap.data()?.chunked === true);
    await docRef.set(
      stripUndefined({
        envScope,
        userId: envelope.userId,
        identifier: envelope.identifier,
        version: envelope.version ?? 1,
        updatedAt: envelope.updatedAt,
        profileImage: envelope.profileImage,
        lastNonEmptyMasterMembers: envelope.lastNonEmptyMasterMembers,
        chunked: false,
        data: cleanData,
      })
    );
    if (wasChunked) {
      await deleteSubcollectionDocs(docRef, NATIVE_ENVELOPE_CHUNKS_SUBCOL);
    }
    return;
  }

  // Split large payloads cleanly into subcollection chunks so Firestore's 1MiB document limit is never exceeded
  await deleteSubcollectionDocs(docRef, NATIVE_ENVELOPE_CHUNKS_SUBCOL);

  const entries = Object.entries(cleanData);
  const chunkWrites: { id: string; dataKey: string; partIndex: number; value: string }[] = [];
  for (const [dataKey, rawValue] of entries) {
    if (rawValue.length <= CHUNK_STRING_MAX_CHARS) {
      chunkWrites.push({
        id: `${Buffer.from(dataKey, 'utf8').toString('hex').slice(0, 80)}_0`,
        dataKey,
        partIndex: 0,
        value: rawValue,
      });
    } else {
      let partIndex = 0;
      for (let offset = 0; offset < rawValue.length; offset += CHUNK_STRING_MAX_CHARS) {
        chunkWrites.push({
          id: `${Buffer.from(dataKey, 'utf8').toString('hex').slice(0, 80)}_${partIndex}`,
          dataKey,
          partIndex,
          value: rawValue.slice(offset, offset + CHUNK_STRING_MAX_CHARS),
        });
        partIndex += 1;
      }
    }
  }

  const lastNonEmpty =
    typeof envelope.lastNonEmptyMasterMembers === 'string' &&
    Buffer.byteLength(envelope.lastNonEmptyMasterMembers, 'utf8') <= 250_000
      ? envelope.lastNonEmptyMasterMembers
      : undefined;

  await docRef.set(
    stripUndefined({
      envScope,
      userId: envelope.userId,
      identifier: envelope.identifier,
      version: envelope.version ?? 1,
      updatedAt: envelope.updatedAt,
      profileImage: envelope.profileImage,
      lastNonEmptyMasterMembers: lastNonEmpty,
      chunked: true,
      data: {},
    })
  );

  for (let i = 0; i < chunkWrites.length; i += 200) {
    const slice = chunkWrites.slice(i, i + 200);
    const batch = adminDb.batch();
    for (const item of slice) {
      const cRef = docRef.collection(NATIVE_ENVELOPE_CHUNKS_SUBCOL).doc(item.id);
      batch.set(cRef, {
        dataKey: item.dataKey,
        partIndex: item.partIndex,
        value: item.value,
      });
    }
    await batch.commit();
  }
}

// ============================================================================
// Persistent Runtime Config (HMAC Signing Secret Survives Restarts/Publishes)
// ============================================================================

export async function getOrCreatePersistentRuntimeSecret(configKey: string): Promise<string> {
  try {
    const docRef = adminDb.collection(NATIVE_RUNTIME_CONFIG_COL).doc(configKey);
    const snap = await docRef.get();
    if (snap.exists) {
      const existing = snap.data()?.value;
      if (typeof existing === 'string' && existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    try {
      await docRef.create({
        key: configKey,
        value: generated,
        updatedAt: Date.now(),
      });
      return generated;
    } catch {
      const retrySnap = await docRef.get();
      const raced = retrySnap.data()?.value;
      if (typeof raced === 'string' && raced.length >= 32) {
        return raced;
      }
      return generated;
    }
  } catch (err) {
    classifyFirestoreError(err, 'getOrCreatePersistentRuntimeSecret');
  }
}

export const APP_BRAND_NAME = 'MintonMatchMaker';
export const APP_BRAND_SUBTITLE = '배드민턴 자동 복식 매치메이커';
export const APP_BRAND_LOGO_URL = '/assets/aistudio/logo_398f6a86.png';

export interface AppBrandConfig {
  appName: string;
  subtitle: string;
  logoUrl: string;
  envScope: DbEnvScope;
  syncedToDb: boolean;
  updatedAt: number;
}

const brandConfigCache = new Map<DbEnvScope, AppBrandConfig>();

function buildDefaultBrandConfig(envScope: DbEnvScope, syncedToDb = false): AppBrandConfig {
  return {
    appName: APP_BRAND_NAME,
    subtitle: APP_BRAND_SUBTITLE,
    logoUrl: APP_BRAND_LOGO_URL,
    envScope,
    syncedToDb,
    updatedAt: Date.now(),
  };
}

/**
 * Persists the canonical MintonMatchMaker brand metadata into Firestore `nativeRuntimeConfig`
 * (matching the existing `{ key, value, updatedAt }` schema). Skips redundant writes
 * when Firestore already holds the exact same brand metadata.
 */
export async function syncAppBrandConfigInEnv(envScope: DbEnvScope): Promise<AppBrandConfig> {
  const configKey = `app_brand_config_${envScope}`;
  const desiredPayload = JSON.stringify({
    appName: APP_BRAND_NAME,
    subtitle: APP_BRAND_SUBTITLE,
    logoUrl: APP_BRAND_LOGO_URL,
  });

  try {
    const docRef = adminDb.collection(NATIVE_RUNTIME_CONFIG_COL).doc(configKey);
    const snap = await docRef.get();
    if (snap.exists) {
      const data = snap.data() as { value?: unknown; updatedAt?: unknown } | undefined;
      if (data?.value === desiredPayload) {
        const config: AppBrandConfig = {
          appName: APP_BRAND_NAME,
          subtitle: APP_BRAND_SUBTITLE,
          logoUrl: APP_BRAND_LOGO_URL,
          envScope,
          syncedToDb: true,
          updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        };
        brandConfigCache.set(envScope, config);
        return config;
      }
    }

    const now = Date.now();
    await docRef.set({
      key: configKey,
      value: desiredPayload,
      updatedAt: now,
    });
    const config: AppBrandConfig = {
      appName: APP_BRAND_NAME,
      subtitle: APP_BRAND_SUBTITLE,
      logoUrl: APP_BRAND_LOGO_URL,
      envScope,
      syncedToDb: true,
      updatedAt: now,
    };
    brandConfigCache.set(envScope, config);
    return config;
  } catch (err) {
    console.warn(
      `[PersistentFirestore:syncAppBrandConfigInEnv] Skipping DB brand sync (${envScope}):`,
      err instanceof Error ? err.message : String(err)
    );
    const fallback = buildDefaultBrandConfig(envScope, false);
    brandConfigCache.set(envScope, fallback);
    return fallback;
  }
}

export async function getAppBrandConfigInEnv(envScope: DbEnvScope): Promise<AppBrandConfig> {
  const cached = brandConfigCache.get(envScope);
  if (cached && cached.syncedToDb) {
    return cached;
  }
  return syncAppBrandConfigInEnv(envScope);
}

// ============================================================================
// Persistent User CRUD Operations
// ============================================================================

export async function listUsersByEnv(envScope: DbEnvScope): Promise<StoredUserRecord[]> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envScope', '==', envScope)
      .get();
    return snap.docs
      .map((d) => toStoredUserRecord(d.data() as Record<string, unknown>))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } catch (err) {
    classifyFirestoreError(err, 'listUsersByEnv');
  }
}

export async function findUserByIdInEnv(
  envScope: DbEnvScope,
  userId: string
): Promise<StoredUserRecord | null> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .doc(makeScopedDocId(envScope, userId))
      .get();
    if (!snap.exists) return null;
    return toStoredUserRecord(snap.data() as Record<string, unknown>);
  } catch (err) {
    classifyFirestoreError(err, 'findUserByIdInEnv');
  }
}

export async function findUserByUidInEnv(
  envScope: DbEnvScope,
  uid: string
): Promise<StoredUserRecord | null> {
  if (!uid) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envUidKey', '==', `${envScope}__${uid}`)
      .limit(1)
      .get();
    if (snap.empty) return null;
    return toStoredUserRecord(snap.docs[0].data() as Record<string, unknown>);
  } catch (err) {
    classifyFirestoreError(err, 'findUserByUidInEnv');
  }
}

export async function findAdminUserInEnv(
  envScope: DbEnvScope
): Promise<StoredUserRecord | null> {
  const users = await listUsersByEnv(envScope);
  return users.find((u) => u.role === 'admin' || u.normalizedIdentifier === 'admin') ?? null;
}

export async function findUserByIdentifierInEnv(
  envScope: DbEnvScope,
  normalizedIdentifier: string,
  phoneDigits?: string
): Promise<StoredUserRecord | null> {
  const norm = normalizedIdentifier.trim().toLowerCase();
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    if (norm) {
      const snap = await adminDb
        .collection(NATIVE_USERS_COL)
        .where('envIdentifierKey', '==', `${envScope}__${norm}`)
        .limit(1)
        .get();
      if (!snap.empty) {
        return toStoredUserRecord(snap.docs[0].data() as Record<string, unknown>);
      }
    }
    if (phoneDigits) {
      const pSnap = await adminDb
        .collection(NATIVE_USERS_COL)
        .where('envPhoneKey', '==', `${envScope}__${phoneDigits}`)
        .limit(1)
        .get();
      if (!pSnap.empty) {
        return toStoredUserRecord(pSnap.docs[0].data() as Record<string, unknown>);
      }
    }
    return null;
  } catch (err) {
    classifyFirestoreError(err, 'findUserByIdentifierInEnv');
  }
}

export async function findUserByUsernameInEnv(
  envScope: DbEnvScope,
  normalizedUsername: string
): Promise<StoredUserRecord | null> {
  const norm = normalizedUsername.trim().toLowerCase();
  if (!norm) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envUsernameKey', '==', `${envScope}__${norm}`)
      .limit(5)
      .get();
    for (const docSnap of snap.docs) {
      const u = toStoredUserRecord(docSnap.data() as Record<string, unknown>);
      if (u.id.startsWith('local_') || u.accountType === 'local') {
        return u;
      }
    }
    // Fallback check against envIdentifierKey for legacy native accounts
    const idSnap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envIdentifierKey', '==', `${envScope}__${norm}`)
      .limit(5)
      .get();
    for (const docSnap of idSnap.docs) {
      const u = toStoredUserRecord(docSnap.data() as Record<string, unknown>);
      if (u.id.startsWith('local_') || u.accountType === 'local') {
        return u;
      }
    }
    return null;
  } catch (err) {
    classifyFirestoreError(err, 'findUserByUsernameInEnv');
  }
}

export async function findUserByEmailInEnv(
  envScope: DbEnvScope,
  normalizedEmail: string
): Promise<StoredUserRecord | null> {
  const norm = normalizedEmail.trim().toLowerCase();
  if (!norm) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envEmailKey', '==', `${envScope}__${norm}`)
      .limit(5)
      .get();
    for (const docSnap of snap.docs) {
      const u = toStoredUserRecord(docSnap.data() as Record<string, unknown>);
      if (u.id.startsWith('local_') || u.accountType === 'local') {
        return u;
      }
    }
    const idSnap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envIdentifierKey', '==', `${envScope}__${norm}`)
      .limit(5)
      .get();
    for (const docSnap of idSnap.docs) {
      const u = toStoredUserRecord(docSnap.data() as Record<string, unknown>);
      if (u.id.startsWith('local_') || u.accountType === 'local') {
        return u;
      }
    }
    return null;
  } catch (err) {
    classifyFirestoreError(err, 'findUserByEmailInEnv');
  }
}

export async function findUserByGoogleUidInEnv(
  envScope: DbEnvScope,
  googleUid: string
): Promise<StoredUserRecord | null> {
  const cleanUid = googleUid.trim();
  if (!cleanUid) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envGoogleUidKey', '==', `${envScope}__${cleanUid}`)
      .limit(1)
      .get();
    if (snap.empty) return null;
    return toStoredUserRecord(snap.docs[0].data() as Record<string, unknown>);
  } catch (err) {
    classifyFirestoreError(err, 'findUserByGoogleUidInEnv');
  }
}

export async function findUserByGoogleEmailInEnv(
  envScope: DbEnvScope,
  normalizedGoogleEmail: string
): Promise<StoredUserRecord | null> {
  const norm = normalizedGoogleEmail.trim().toLowerCase();
  if (!norm) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envGoogleEmailKey', '==', `${envScope}__${norm}`)
      .limit(1)
      .get();
    if (snap.empty) return null;
    return toStoredUserRecord(snap.docs[0].data() as Record<string, unknown>);
  } catch (err) {
    classifyFirestoreError(err, 'findUserByGoogleEmailInEnv');
  }
}

export async function hasFirestoreGoogleUserDoc(uid: string): Promise<boolean> {
  const cleanUid = uid.trim();
  if (!cleanUid) return false;
  try {
    const snap = await adminDb.collection('users').doc(cleanUid).get();
    return snap.exists;
  } catch {
    return false;
  }
}

export async function findUserByNicknameInEnv(
  envScope: DbEnvScope,
  nickname: string,
  excludeUserId?: string
): Promise<{ id: string; nickname: string } | null> {
  const norm = nickname.trim().toLowerCase();
  if (!norm) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    // 1. Check nativeUsers via indexed envNicknameKey
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envNicknameKey', '==', `${envScope}__${norm}`)
      .limit(5)
      .get();
    for (const docSnap of snap.docs) {
      const u = toStoredUserRecord(docSnap.data() as Record<string, unknown>);
      if (excludeUserId && u.id === excludeUserId) continue;
      if ((u.nickname || '').trim().toLowerCase() === norm) {
        return { id: u.id, nickname: u.nickname || nickname.trim() };
      }
    }

    // 2. Also check Firestore Google-authenticated users collection for matching nickname
    const googleUsersSnap = await adminDb
      .collection('users')
      .where('envScope', '==', envScope)
      .get();
    for (const docSnap of googleUsersSnap.docs) {
      if (excludeUserId && docSnap.id === excludeUserId) continue;
      const d = docSnap.data() as Record<string, unknown>;
      const existingNick = typeof d.nickname === 'string' ? d.nickname.trim() : '';
      if (existingNick && existingNick.toLowerCase() === norm) {
        return { id: docSnap.id, nickname: existingNick };
      }
    }

    return null;
  } catch (err) {
    classifyFirestoreError(err, 'findUserByNicknameInEnv');
  }
}

export async function findNativeUserForIdRecoveryInEnv(
  envScope: DbEnvScope,
  displayName: string,
  normalizedEmail: string
): Promise<StoredUserRecord | null> {
  const normName = displayName.trim().toLowerCase();
  const normEmail = normalizedEmail.trim().toLowerCase();
  if (!normName || !normEmail) return null;
  const user = await findUserByEmailInEnv(envScope, normEmail);
  if (!user) return null;
  const isLocal = user.id.startsWith('local_') || user.accountType === 'local';
  if (!isLocal) return null;
  if (user.displayName.trim().toLowerCase() !== normName) return null;
  return user;
}

export async function findNativeUserForPasswordRecoveryInEnv(
  envScope: DbEnvScope,
  displayName: string,
  username: string,
  normalizedEmail: string
): Promise<StoredUserRecord | null> {
  const normName = displayName.trim().toLowerCase();
  const normUsername = username.trim().toLowerCase();
  const normEmail = normalizedEmail.trim().toLowerCase();
  if (!normName || !normUsername || !normEmail) return null;
  const user = await findUserByUsernameInEnv(envScope, normUsername);
  if (!user) return null;
  const isLocal = user.id.startsWith('local_') || user.accountType === 'local';
  if (!isLocal) return null;
  const userEmail = (user.email || '').trim().toLowerCase();
  if (userEmail !== normEmail) return null;
  if (user.displayName.trim().toLowerCase() !== normName) return null;
  return user;
}

// ============================================================================
// Persistent 6-Digit Email Verification Codes (Registration, Find ID/Password)
// ============================================================================

function makeVerificationCodeDocId(
  envScope: DbEnvScope,
  purpose: VerificationCodePurpose,
  normalizedEmail: string
): string {
  const emailHash = crypto.createHash('sha256').update(normalizedEmail).digest('hex').slice(0, 32);
  return `${envScope}__${purpose}__${emailHash}`;
}

export async function getVerificationCodeInEnv(
  envScope: DbEnvScope,
  purpose: VerificationCodePurpose,
  normalizedEmail: string
): Promise<StoredVerificationCodeRecord | null> {
  const norm = normalizedEmail.trim().toLowerCase();
  if (!norm) return null;
  try {
    const docId = makeVerificationCodeDocId(envScope, purpose, norm);
    const snap = await adminDb.collection(NATIVE_VERIFICATION_CODES_COL).doc(docId).get();
    if (!snap.exists) return null;
    const d = snap.data() as Record<string, unknown>;
    return {
      id: String(d.id || docId),
      envScope,
      purpose,
      email: String(d.email || norm),
      userId: typeof d.userId === 'string' ? d.userId : undefined,
      codeDigest: String(d.codeDigest || ''),
      expiresAt: typeof d.expiresAt === 'number' ? d.expiresAt : 0,
      sentAt: typeof d.sentAt === 'number' ? d.sentAt : 0,
      attempts: typeof d.attempts === 'number' ? d.attempts : 0,
      consumed: d.consumed === true,
      updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : 0,
    };
  } catch (err) {
    classifyFirestoreError(err, 'getVerificationCodeInEnv');
  }
}

export async function saveVerificationCodeInEnv(
  envScope: DbEnvScope,
  params: {
    purpose: VerificationCodePurpose;
    email: string;
    userId?: string;
    codeDigest: string;
    expiresAt: number;
    sentAt: number;
    attempts: number;
    consumed: boolean;
  }
): Promise<StoredVerificationCodeRecord> {
  const norm = params.email.trim().toLowerCase();
  const docId = makeVerificationCodeDocId(envScope, params.purpose, norm);
  const now = Date.now();
  const record: StoredVerificationCodeRecord = {
    id: docId,
    envScope,
    purpose: params.purpose,
    email: norm,
    userId: params.userId,
    codeDigest: params.codeDigest,
    expiresAt: params.expiresAt,
    sentAt: params.sentAt,
    attempts: params.attempts,
    consumed: params.consumed,
    updatedAt: now,
  };
  try {
    await adminDb
      .collection(NATIVE_VERIFICATION_CODES_COL)
      .doc(docId)
      .set(stripUndefined(record as unknown as Record<string, unknown>));
    return record;
  } catch (err) {
    classifyFirestoreError(err, 'saveVerificationCodeInEnv');
  }
}

export async function deleteVerificationCodeInEnv(
  envScope: DbEnvScope,
  purpose: VerificationCodePurpose,
  normalizedEmail: string
): Promise<void> {
  const norm = normalizedEmail.trim().toLowerCase();
  if (!norm) return;
  try {
    const docId = makeVerificationCodeDocId(envScope, purpose, norm);
    await adminDb.collection(NATIVE_VERIFICATION_CODES_COL).doc(docId).delete();
  } catch (err) {
    classifyFirestoreError(err, 'deleteVerificationCodeInEnv');
  }
}

export async function findUserByDisplayNameInEnv(
  envScope: DbEnvScope,
  displayName: string,
  excludeUserId?: string
): Promise<StoredUserRecord | null> {
  const norm = displayName.trim().toLowerCase();
  const users = await listUsersByEnv(envScope);
  return (
    users.find(
      (u) =>
        u.role !== 'admin' &&
        u.id !== excludeUserId &&
        u.displayName.trim().toLowerCase() === norm
    ) ?? null
  );
}

export async function findUserByLiveShareCodeInEnv(
  envScope: DbEnvScope,
  shareCode: string
): Promise<StoredUserRecord | null> {
  if (!shareCode) return null;
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_USERS_COL)
      .where('envShareCodeKey', '==', `${envScope}__${shareCode}`)
      .limit(1)
      .get();
    if (snap.empty) return null;
    return toStoredUserRecord(snap.docs[0].data() as Record<string, unknown>);
  } catch (err) {
    classifyFirestoreError(err, 'findUserByLiveShareCodeInEnv');
  }
}

export async function upsertUserRecordInEnv(
  envScope: DbEnvScope,
  record: StoredUserRecord
): Promise<StoredUserRecord> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const nextRecord: StoredUserRecord = {
      ...record,
      profileUpdatedAt: record.profileUpdatedAt ?? record.createdAt ?? Date.now(),
      role: record.role === 'admin' ? 'admin' : 'user',
    };
    const docRef = adminDb
      .collection(NATIVE_USERS_COL)
      .doc(makeScopedDocId(envScope, nextRecord.id));
    await docRef.set(buildUserDocPayload(envScope, nextRecord));
    return nextRecord;
  } catch (err) {
    classifyFirestoreError(err, 'upsertUserRecordInEnv');
  }
}

export async function getOrCreateFirebaseUserInEnv(
  envScope: DbEnvScope,
  params: {
    uid: string;
    email: string;
    displayName?: string;
    profileImage?: string;
  }
): Promise<StoredUserRecord> {
  const existingByUid = await findUserByUidInEnv(envScope, params.uid);
  if (existingByUid) {
    if (params.email && params.email !== existingByUid.email) {
      return upsertUserRecordInEnv(envScope, {
        ...existingByUid,
        email: params.email,
        profileUpdatedAt: Date.now(),
      });
    }
    return existingByUid;
  }

  const cleanEmail = (params.email || `${params.uid}@google.local`).trim();
  const normEmail = cleanEmail.toLowerCase();
  const existingByEmail = await findUserByIdentifierInEnv(envScope, normEmail);
  if (existingByEmail && existingByEmail.role !== 'admin') {
    return upsertUserRecordInEnv(envScope, {
      ...existingByEmail,
      uid: params.uid,
      email: cleanEmail,
      profileUpdatedAt: Date.now(),
    });
  }

  const now = Date.now();
  const baseName = (params.displayName || cleanEmail.split('@')[0] || '회원').trim().slice(0, 32);
  const dupName = await findUserByDisplayNameInEnv(envScope, baseName);
  const finalDisplayName = dupName
    ? `${baseName}_${params.uid.slice(0, 4)}`.slice(0, 40)
    : baseName;

  const randomSalt = crypto.randomBytes(16).toString('hex');
  const randomHash = crypto
    .scryptSync(crypto.randomBytes(24).toString('hex'), randomSalt, 64)
    .toString('hex');
  const userId = `fb_${envScope === 'preview' ? 'p' : 'r'}_${params.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`;

  return upsertUserRecordInEnv(envScope, {
    id: userId,
    uid: params.uid,
    accountType: 'google',
    identifier: cleanEmail,
    normalizedIdentifier: normEmail,
    email: cleanEmail,
    displayName: finalDisplayName,
    profileImage: params.profileImage,
    profileUpdatedAt: now,
    role: 'user',
    passwordSalt: randomSalt,
    passwordHash: randomHash,
    createdAt: now,
  });
}

export async function deleteUserInEnv(
  envScope: DbEnvScope,
  userId: string
): Promise<boolean> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const userRef = adminDb
      .collection(NATIVE_USERS_COL)
      .doc(makeScopedDocId(envScope, userId));
    const snap = await userRef.get();
    const existed = snap.exists;
    if (existed) {
      await userRef.delete();
    }
    const envRef = adminDb
      .collection(NATIVE_ENVELOPES_COL)
      .doc(makeScopedDocId(envScope, userId));
    await deleteSubcollectionDocs(envRef, NATIVE_ENVELOPE_CHUNKS_SUBCOL);
    await envRef.delete();
    return existed;
  } catch (err) {
    classifyFirestoreError(err, 'deleteUserInEnv');
  }
}

// ============================================================================
// Persistent Cloud Data Envelopes
// ============================================================================

export async function readEnvelopeInEnv(
  envScope: DbEnvScope,
  userId: string
): Promise<StoredUserDataEnvelope | null> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_ENVELOPES_COL)
      .doc(makeScopedDocId(envScope, userId))
      .get();
    return await readEnvelopeDoc(snap);
  } catch (err) {
    classifyFirestoreError(err, 'readEnvelopeInEnv');
  }
}

export async function listEnvelopesInEnv(
  envScope: DbEnvScope
): Promise<Map<string, StoredUserDataEnvelope>> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    const snap = await adminDb
      .collection(NATIVE_ENVELOPES_COL)
      .where('envScope', '==', envScope)
      .get();
    const map = new Map<string, StoredUserDataEnvelope>();
    for (const docSnap of snap.docs) {
      const envObj = await readEnvelopeDoc(docSnap);
      if (envObj && envObj.userId) {
        map.set(envObj.userId, envObj);
      }
    }
    return map;
  } catch (err) {
    classifyFirestoreError(err, 'listEnvelopesInEnv');
  }
}

export async function writeEnvelopeInEnv(
  envScope: DbEnvScope,
  envelope: StoredUserDataEnvelope
): Promise<void> {
  try {
    await migrateLegacyTmpStoreOnce(envScope);
    await writeEnvelopeInternal(envScope, envelope);
  } catch (err) {
    classifyFirestoreError(err, 'writeEnvelopeInEnv');
  }
}

export async function deleteEnvelopeInEnv(
  envScope: DbEnvScope,
  userId: string
): Promise<void> {
  try {
    const envRef = adminDb
      .collection(NATIVE_ENVELOPES_COL)
      .doc(makeScopedDocId(envScope, userId));
    await deleteSubcollectionDocs(envRef, NATIVE_ENVELOPE_CHUNKS_SUBCOL);
    await envRef.delete();
  } catch (err) {
    classifyFirestoreError(err, 'deleteEnvelopeInEnv');
  }
}

// ============================================================================
// Persistent Server Backup Slots
// ============================================================================

export async function listBackupSlotsInEnv(
  envScope: DbEnvScope,
  maxSlots = MAX_BACKUP_SLOTS
): Promise<ServerBackupSlot[]> {
  try {
    const snap = await adminDb
      .collection(NATIVE_BACKUP_SLOTS_COL)
      .where('envScope', '==', envScope)
      .get();
    return snap.docs
      .map((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        return {
          id: String(d.id || ''),
          fileName: String(d.fileName || ''),
          createdAt: typeof d.createdAt === 'number' ? d.createdAt : 0,
          memberCount: typeof d.memberCount === 'number' ? d.memberCount : 0,
          playerCount: typeof d.playerCount === 'number' ? d.playerCount : 0,
          jsonContent: typeof d.jsonContent === 'string' ? d.jsonContent : '{}',
        };
      })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, maxSlots);
  } catch (err) {
    classifyFirestoreError(err, 'listBackupSlotsInEnv');
  }
}

export async function findBackupSlotByIdInEnv(
  envScope: DbEnvScope,
  slotId: string
): Promise<ServerBackupSlot | null> {
  try {
    const snap = await adminDb
      .collection(NATIVE_BACKUP_SLOTS_COL)
      .doc(makeScopedDocId(envScope, slotId))
      .get();
    if (!snap.exists) return null;
    const d = snap.data() as Record<string, unknown>;
    return {
      id: String(d.id || slotId),
      fileName: String(d.fileName || ''),
      createdAt: typeof d.createdAt === 'number' ? d.createdAt : 0,
      memberCount: typeof d.memberCount === 'number' ? d.memberCount : 0,
      playerCount: typeof d.playerCount === 'number' ? d.playerCount : 0,
      jsonContent: typeof d.jsonContent === 'string' ? d.jsonContent : '{}',
    };
  } catch (err) {
    classifyFirestoreError(err, 'findBackupSlotByIdInEnv');
  }
}

export async function saveBackupSlotInEnv(
  envScope: DbEnvScope,
  slot: ServerBackupSlot,
  maxSlots = MAX_BACKUP_SLOTS
): Promise<ServerBackupSlot> {
  try {
    const docRef = adminDb
      .collection(NATIVE_BACKUP_SLOTS_COL)
      .doc(makeScopedDocId(envScope, slot.id));
    await docRef.set({
      envScope,
      id: slot.id,
      fileName: slot.fileName,
      createdAt: slot.createdAt,
      memberCount: slot.memberCount,
      playerCount: slot.playerCount,
      jsonContent: slot.jsonContent.slice(0, 750_000),
    });

    // Trim excess oldest backup slots cleanly
    const allSlots = await listBackupSlotsInEnv(envScope, maxSlots + 50);
    if (allSlots.length > maxSlots) {
      const toRemove = allSlots.slice(maxSlots);
      const batch = adminDb.batch();
      for (const oldSlot of toRemove) {
        batch.delete(
          adminDb.collection(NATIVE_BACKUP_SLOTS_COL).doc(makeScopedDocId(envScope, oldSlot.id))
        );
      }
      await batch.commit();
    }
    return slot;
  } catch (err) {
    classifyFirestoreError(err, 'saveBackupSlotInEnv');
  }
}

export async function deleteBackupSlotInEnv(
  envScope: DbEnvScope,
  slotId: string
): Promise<boolean> {
  try {
    const docRef = adminDb
      .collection(NATIVE_BACKUP_SLOTS_COL)
      .doc(makeScopedDocId(envScope, slotId));
    const snap = await docRef.get();
    if (!snap.exists) return false;
    await docRef.delete();
    return true;
  } catch (err) {
    classifyFirestoreError(err, 'deleteBackupSlotInEnv');
  }
}
