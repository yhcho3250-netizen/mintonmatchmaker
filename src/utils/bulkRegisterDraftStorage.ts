import { Gender, Tier } from '../types';
import {
  DEVICE_STORAGE_KEYS,
  getDeviceStorageItem,
  setDeviceStorageItem,
  removeDeviceStorageItem,
} from './deviceStorage';
import {
  formatDateKey,
  getLatestFourAmBoundaryKey,
} from './workoutHistoryStorage';

export type BulkRegisterStep = 'input' | 'duplicate_select' | 'new_members';

export interface BulkRegisterDraftAmbiguousMemberFallback {
  id: string;
  name: string;
  gender: Gender;
  tier: Tier;
}

export interface BulkRegisterDraftAmbiguousGroup {
  key: string;
  searchName: string;
  matchedMemberIds: string[];
  matchedMembersFallback?: BulkRegisterDraftAmbiguousMemberFallback[];
  coneNumber?: string;
}

export interface BulkRegisterDraftNewMember {
  id: string;
  name: string;
  gender: Gender | null;
  tier: Tier | null;
  coneNumber?: string;
}

/**
 * 참가자 일괄 등록 당일 임시저장(Draft) 스냅샷
 * - 운동기록(AM 04:00 일일 경계)과 동일한 기준으로 하루가 지나면 자동 만료 및 정리됩니다.
 * - 모든 필드 길이/개수는 firebase-blueprint.json 및 firestore.rules 경계와 1:1 일치합니다.
 */
export interface BulkRegisterDraftPayload {
  dateKey: string; // 'YYYY-MM-DD'
  sessionDateKey: string; // AM 04:00 경계 기준 'YYYY-MM-DD'
  step: BulkRegisterStep;
  bulkText: string;
  ambiguousGroups?: BulkRegisterDraftAmbiguousGroup[];
  selectedDuplicateMemberIds?: Record<string, string[]>;
  newMemberDrafts?: BulkRegisterDraftNewMember[];
  accumulatedAddedCount?: number;
  accumulatedSkippedNames?: string[];
  accumulatedRestoredNames?: string[];
  accumulatedUpdatedConeNames?: string[];
  stepBannerMessage?: string;
  updatedAt: number;
}

export const BULK_REGISTER_DRAFT_LIMITS = {
  MAX_TEXT_LENGTH: 15000,
  MAX_AMBIGUOUS_GROUPS: 100,
  MAX_MATCHED_MEMBERS_PER_GROUP: 40,
  MAX_NEW_MEMBER_DRAFTS: 200,
  MAX_ACCUMULATED_NAMES: 300,
  MAX_BANNER_LENGTH: 400,
  MAX_NAME_LENGTH: 80,
  MAX_CONE_LENGTH: 16,
  MAX_KEY_LENGTH: 120,
  MAX_AGE_MS: 24 * 60 * 60 * 1000, // 24시간 안전 상한
} as const;

const DATE_KEY_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const VALID_STEPS = new Set<BulkRegisterStep>(['input', 'duplicate_select', 'new_members']);
const VALID_TIERS = new Set<Tier>(['S', 'A', 'B', 'C', 'D', 'Beginner']);

function clampStr(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.length <= maxLen ? value : value.slice(0, maxLen);
}

function normalizeGenderOrNull(value: unknown): Gender | null {
  if (value === 'M' || value === 'F') return value;
  return null;
}

function normalizeTierOrNull(value: unknown): Tier | null {
  if (typeof value === 'string' && VALID_TIERS.has(value as Tier)) {
    return value as Tier;
  }
  return null;
}

function sanitizeStringList(raw: unknown, maxItems: number, maxItemLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = clampStr(item.trim(), maxItemLen);
    if (!trimmed) continue;
    result.push(trimmed);
    if (result.length >= maxItems) break;
  }
  return result;
}

/**
 * 저장된 일괄등록 임시 데이터가 현재 당일 운동 세션(AM 04:00 기준 + 24시간 이내)에 유효한지 검증
 */
export function isBulkRegisterDraftActiveForNow(
  draft: Pick<BulkRegisterDraftPayload, 'dateKey' | 'sessionDateKey' | 'updatedAt'>,
  now: Date = new Date()
): boolean {
  if (!DATE_KEY_PATTERN.test(draft.sessionDateKey) || !DATE_KEY_PATTERN.test(draft.dateKey)) {
    return false;
  }
  const currentSessionKey = getLatestFourAmBoundaryKey(now);
  if (draft.sessionDateKey !== currentSessionKey) {
    return false;
  }
  if (typeof draft.updatedAt !== 'number' || !Number.isFinite(draft.updatedAt) || draft.updatedAt < 0) {
    return false;
  }
  const ageMs = now.getTime() - draft.updatedAt;
  if (ageMs > BULK_REGISTER_DRAFT_LIMITS.MAX_AGE_MS) {
    return false;
  }
  return true;
}

/**
 * 사용자가 실제로 입력/진행 중인 의미 있는 내용이 있는지 판별
 */
export function hasMeaningfulBulkRegisterDraft(
  draft: Partial<BulkRegisterDraftPayload> | null | undefined
): boolean {
  if (!draft) return false;
  if (typeof draft.bulkText === 'string' && draft.bulkText.trim().length > 0) {
    return true;
  }
  if (
    draft.step === 'duplicate_select' &&
    Array.isArray(draft.ambiguousGroups) &&
    draft.ambiguousGroups.length > 0
  ) {
    return true;
  }
  if (
    draft.step === 'new_members' &&
    Array.isArray(draft.newMemberDrafts) &&
    draft.newMemberDrafts.length > 0
  ) {
    return true;
  }
  return false;
}

/**
 * 임의의 JSON/객체를 검증·정규화하여 Firestore 규칙 및 클라이언트 규격에 100% 부합하는 Draft로 변환.
 * 만료되었거나 비어 있으면 null을 반환합니다.
 */
export function sanitizeBulkRegisterDraft(
  raw: unknown,
  now: Date = new Date()
): BulkRegisterDraftPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const dateKey = typeof obj.dateKey === 'string' ? obj.dateKey.trim() : '';
  const sessionDateKey = typeof obj.sessionDateKey === 'string' ? obj.sessionDateKey.trim() : '';
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
      ? Math.floor(obj.updatedAt)
      : -1;

  if (!isBulkRegisterDraftActiveForNow({ dateKey, sessionDateKey, updatedAt }, now)) {
    return null;
  }

  const rawStep = typeof obj.step === 'string' ? (obj.step as BulkRegisterStep) : 'input';
  let step: BulkRegisterStep = VALID_STEPS.has(rawStep) ? rawStep : 'input';
  const bulkText = clampStr(obj.bulkText, BULK_REGISTER_DRAFT_LIMITS.MAX_TEXT_LENGTH);

  const ambiguousGroups: BulkRegisterDraftAmbiguousGroup[] = [];
  if (Array.isArray(obj.ambiguousGroups)) {
    for (const rawGroup of obj.ambiguousGroups) {
      if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) continue;
      const g = rawGroup as Record<string, unknown>;
      const key = clampStr(typeof g.key === 'string' ? g.key.trim() : '', BULK_REGISTER_DRAFT_LIMITS.MAX_KEY_LENGTH);
      const searchName = clampStr(
        typeof g.searchName === 'string' ? g.searchName.trim() : '',
        BULK_REGISTER_DRAFT_LIMITS.MAX_NAME_LENGTH
      );
      if (!key || !searchName) continue;

      const matchedMemberIds = sanitizeStringList(
        g.matchedMemberIds,
        BULK_REGISTER_DRAFT_LIMITS.MAX_MATCHED_MEMBERS_PER_GROUP,
        128
      );
      const matchedMembersFallback: BulkRegisterDraftAmbiguousMemberFallback[] = [];
      if (Array.isArray(g.matchedMembersFallback)) {
        for (const rawM of g.matchedMembersFallback) {
          if (!rawM || typeof rawM !== 'object' || Array.isArray(rawM)) continue;
          const m = rawM as Record<string, unknown>;
          const id = clampStr(typeof m.id === 'string' ? m.id.trim() : '', 128);
          const name = clampStr(
            typeof m.name === 'string' ? m.name.trim() : '',
            BULK_REGISTER_DRAFT_LIMITS.MAX_NAME_LENGTH
          );
          const gender = normalizeGenderOrNull(m.gender);
          const tier = normalizeTierOrNull(m.tier);
          if (!id || !name || !gender || !tier) continue;
          matchedMembersFallback.push({ id, name, gender, tier });
          if (matchedMembersFallback.length >= BULK_REGISTER_DRAFT_LIMITS.MAX_MATCHED_MEMBERS_PER_GROUP) {
            break;
          }
        }
      }
      if (matchedMemberIds.length === 0 && matchedMembersFallback.length === 0) continue;

      const coneNumber = clampStr(
        typeof g.coneNumber === 'string' ? g.coneNumber.trim() : '',
        BULK_REGISTER_DRAFT_LIMITS.MAX_CONE_LENGTH
      );

      ambiguousGroups.push({
        key,
        searchName,
        matchedMemberIds:
          matchedMemberIds.length > 0
            ? matchedMemberIds
            : matchedMembersFallback.map((m) => m.id),
        ...(matchedMembersFallback.length > 0 ? { matchedMembersFallback } : {}),
        ...(coneNumber ? { coneNumber } : {}),
      });
      if (ambiguousGroups.length >= BULK_REGISTER_DRAFT_LIMITS.MAX_AMBIGUOUS_GROUPS) break;
    }
  }

  const selectedDuplicateMemberIds: Record<string, string[]> = {};
  if (
    obj.selectedDuplicateMemberIds &&
    typeof obj.selectedDuplicateMemberIds === 'object' &&
    !Array.isArray(obj.selectedDuplicateMemberIds)
  ) {
    let keyCount = 0;
    for (const [k, val] of Object.entries(obj.selectedDuplicateMemberIds as Record<string, unknown>)) {
      const cleanKey = clampStr(k.trim(), BULK_REGISTER_DRAFT_LIMITS.MAX_KEY_LENGTH);
      if (!cleanKey) continue;
      const ids = sanitizeStringList(val, BULK_REGISTER_DRAFT_LIMITS.MAX_MATCHED_MEMBERS_PER_GROUP, 128);
      if (ids.length > 0) {
        selectedDuplicateMemberIds[cleanKey] = ids;
        keyCount++;
        if (keyCount >= BULK_REGISTER_DRAFT_LIMITS.MAX_AMBIGUOUS_GROUPS) break;
      }
    }
  }

  const newMemberDrafts: BulkRegisterDraftNewMember[] = [];
  if (Array.isArray(obj.newMemberDrafts)) {
    for (const rawDraft of obj.newMemberDrafts) {
      if (!rawDraft || typeof rawDraft !== 'object' || Array.isArray(rawDraft)) continue;
      const d = rawDraft as Record<string, unknown>;
      const id = clampStr(typeof d.id === 'string' ? d.id.trim() : '', BULK_REGISTER_DRAFT_LIMITS.MAX_KEY_LENGTH);
      if (!id) continue;
      const name = clampStr(typeof d.name === 'string' ? d.name : '', BULK_REGISTER_DRAFT_LIMITS.MAX_NAME_LENGTH);
      const gender = normalizeGenderOrNull(d.gender);
      const tier = normalizeTierOrNull(d.tier);
      const coneNumber = clampStr(
        typeof d.coneNumber === 'string' ? d.coneNumber.trim() : '',
        BULK_REGISTER_DRAFT_LIMITS.MAX_CONE_LENGTH
      );
      newMemberDrafts.push({
        id,
        name,
        gender,
        tier,
        ...(coneNumber ? { coneNumber } : {}),
      });
      if (newMemberDrafts.length >= BULK_REGISTER_DRAFT_LIMITS.MAX_NEW_MEMBER_DRAFTS) break;
    }
  }

  // 일관성 보정: step이 duplicate_select / new_members인데 대상 목록이 비어 있으면 유효한 단계로 복귀
  if (step === 'duplicate_select' && ambiguousGroups.length === 0) {
    step = newMemberDrafts.length > 0 ? 'new_members' : 'input';
  }
  if (step === 'new_members' && newMemberDrafts.length === 0) {
    step = 'input';
  }

  const accumulatedAddedCount =
    typeof obj.accumulatedAddedCount === 'number' &&
    Number.isFinite(obj.accumulatedAddedCount) &&
    obj.accumulatedAddedCount > 0
      ? Math.min(1000, Math.floor(obj.accumulatedAddedCount))
      : 0;
  const accumulatedSkippedNames = sanitizeStringList(
    obj.accumulatedSkippedNames,
    BULK_REGISTER_DRAFT_LIMITS.MAX_ACCUMULATED_NAMES,
    BULK_REGISTER_DRAFT_LIMITS.MAX_NAME_LENGTH
  );
  const accumulatedRestoredNames = sanitizeStringList(
    obj.accumulatedRestoredNames,
    BULK_REGISTER_DRAFT_LIMITS.MAX_ACCUMULATED_NAMES,
    BULK_REGISTER_DRAFT_LIMITS.MAX_NAME_LENGTH
  );
  const accumulatedUpdatedConeNames = sanitizeStringList(
    obj.accumulatedUpdatedConeNames,
    BULK_REGISTER_DRAFT_LIMITS.MAX_ACCUMULATED_NAMES,
    BULK_REGISTER_DRAFT_LIMITS.MAX_NAME_LENGTH
  );
  const stepBannerMessage = clampStr(
    typeof obj.stepBannerMessage === 'string' ? obj.stepBannerMessage.trim() : '',
    BULK_REGISTER_DRAFT_LIMITS.MAX_BANNER_LENGTH
  );

  const sanitized: BulkRegisterDraftPayload = {
    dateKey,
    sessionDateKey,
    step,
    bulkText,
    ...(ambiguousGroups.length > 0 ? { ambiguousGroups } : {}),
    ...(Object.keys(selectedDuplicateMemberIds).length > 0 ? { selectedDuplicateMemberIds } : {}),
    ...(newMemberDrafts.length > 0 ? { newMemberDrafts } : {}),
    ...(accumulatedAddedCount > 0 ? { accumulatedAddedCount } : {}),
    ...(accumulatedSkippedNames.length > 0 ? { accumulatedSkippedNames } : {}),
    ...(accumulatedRestoredNames.length > 0 ? { accumulatedRestoredNames } : {}),
    ...(accumulatedUpdatedConeNames.length > 0 ? { accumulatedUpdatedConeNames } : {}),
    ...(stepBannerMessage ? { stepBannerMessage } : {}),
    updatedAt,
  };

  if (!hasMeaningfulBulkRegisterDraft(sanitized)) {
    return null;
  }

  return sanitized;
}

/**
 * 저장소에서 당일 유효한 참가자 일괄 등록 임시저장을 불러옵니다.
 * 하루가 지나 만료된 데이터가 남아 있으면 자동으로 제거합니다.
 */
export function loadBulkRegisterDraft(now: Date = new Date()): BulkRegisterDraftPayload | null {
  const raw = getDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const sanitized = sanitizeBulkRegisterDraft(parsed, now);
    if (!sanitized) {
      removeDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT);
      return null;
    }
    return sanitized;
  } catch {
    removeDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT);
    return null;
  }
}

function buildDraftContentSignature(draft: BulkRegisterDraftPayload): string {
  return JSON.stringify({
    sessionDateKey: draft.sessionDateKey,
    step: draft.step,
    bulkText: draft.bulkText,
    ambiguousGroups: draft.ambiguousGroups ?? [],
    selectedDuplicateMemberIds: draft.selectedDuplicateMemberIds ?? {},
    newMemberDrafts: draft.newMemberDrafts ?? [],
    accumulatedAddedCount: draft.accumulatedAddedCount ?? 0,
    accumulatedSkippedNames: draft.accumulatedSkippedNames ?? [],
    accumulatedRestoredNames: draft.accumulatedRestoredNames ?? [],
    accumulatedUpdatedConeNames: draft.accumulatedUpdatedConeNames ?? [],
    stepBannerMessage: draft.stepBannerMessage ?? '',
  });
}

/**
 * 참가자 일괄 등록 임시저장 데이터를 로컬 저장소(+클라우드 동기화)에 저장합니다.
 * - 내용이 비어 있으면 저장된 임시데이터를 삭제합니다.
 * - 직전 저장본과 실질 내용이 동일하면 중복 쓰기를 건너뜁니다(Firestore 쓰기 절약).
 */
export function saveBulkRegisterDraft(
  input: Omit<BulkRegisterDraftPayload, 'dateKey' | 'sessionDateKey' | 'updatedAt'> & {
    dateKey?: string;
    sessionDateKey?: string;
    updatedAt?: number;
  },
  now: Date = new Date()
): boolean {
  const candidate: BulkRegisterDraftPayload = {
    ...input,
    dateKey: input.dateKey && DATE_KEY_PATTERN.test(input.dateKey) ? input.dateKey : formatDateKey(now),
    sessionDateKey:
      input.sessionDateKey && DATE_KEY_PATTERN.test(input.sessionDateKey)
        ? input.sessionDateKey
        : getLatestFourAmBoundaryKey(now),
    updatedAt:
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) && input.updatedAt >= 0
        ? Math.floor(input.updatedAt)
        : now.getTime(),
  };

  const sanitized = sanitizeBulkRegisterDraft(candidate, now);
  if (!sanitized) {
    clearBulkRegisterDraft();
    return false;
  }

  // 기존 저장 내용과 동일하면 불필요한 저장 및 클라우드 쓰기 생략
  const existingRaw = getDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT);
  if (existingRaw) {
    try {
      const existingSanitized = sanitizeBulkRegisterDraft(JSON.parse(existingRaw), now);
      if (
        existingSanitized &&
        buildDraftContentSignature(existingSanitized) === buildDraftContentSignature(sanitized)
      ) {
        return false;
      }
    } catch {
      // overwrite invalid JSON
    }
  }

  setDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT, JSON.stringify(sanitized));
  return true;
}

/**
 * 저장된 참가자 일괄 등록 임시저장 데이터 삭제
 */
export function clearBulkRegisterDraft(): void {
  if (getDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT) !== null) {
    removeDeviceStorageItem(DEVICE_STORAGE_KEYS.BULK_REGISTER_DRAFT);
  }
}
