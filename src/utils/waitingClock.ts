import type { CourtInfo, CourtMatch, Player } from '../types';

export interface WaitingPauseInterval {
  start: number;
  end: number;
}

export interface WaitingClockState {
  scopeKey: string;
  lastActiveAt: number | null;
  lastUnloadAt: number | null;
  pauseIntervals: WaitingPauseInterval[];
}

export interface SessionActivityInput {
  players: readonly Player[];
  activeMatches?: readonly CourtMatch[];
  queuedMatches?: readonly CourtMatch[];
  completedMatches?: readonly CourtMatch[];
  courts?: readonly CourtInfo[];
}

/**
 * 대기 시간표 보정용 로컬 시계 저장 키
 * - 의도적으로 DEVICE_STORAGE_KEYS(클라우드 동기화 대상)에서 제외하여
 *   주기적 하트비트가 Firestore 쓰기 할당량을 소비하지 않도록 완전 분리합니다.
 */
export const WAITING_CLOCK_STORAGE_KEY = 'minton_matchmaker_waiting_clock_v1';

/** 화면 활성 상태에서 로컬 하트비트 기록 주기 (15초) */
export const HEARTBEAT_INTERVAL_MS = 15 * 1000;

/**
 * 브라우저/앱을 완전히 종료(또는 BFCache) 후 다시 열었을 때
 * 종료 중 경과 시간을 대기 시간에서 제외하기 시작하는 최소 간격 (1분)
 * - 빠른 새로고침(F5 등 수 초 이내)은 끊김 없이 유지
 * - 1분 이상 닫혀 있다가 다시 열면 닫혀 있던 구간을 정확히 정지 처리
 */
export const REOPEN_PAUSE_THRESHOLD_MS = 60 * 1000;

/**
 * 브라우저/앱을 닫지 않고 백그라운드/절전 상태로 오래 두었을 때
 * 대기 시간 폭증을 방지하기 위해 정지 처리하는 최소 간격 (30분)
 * - 경기 진행 중 5~20분 화면을 꺼두는 정상적인 운영 시간은 그대로 카운트 유지
 */
export const BACKGROUND_SUSPEND_PAUSE_THRESHOLD_MS = 30 * 60 * 1000;

/**
 * 로컬 하트비트 기록이 없는 새 기기/최초 실행/클라우드 복원 시
 * 기존 세션의 마지막 활동 시각으로부터 이 시간 이상 지났으면 휴면 구간으로 보정 (15분)
 */
export const HYDRATION_STALE_GAP_MS = 15 * 60 * 1000;

/** 최대 보관 정지 구간 수 및 보존 기간 (48시간) */
export const MAX_PAUSE_INTERVALS = 60;
export const PAUSE_RETENTION_MS = 48 * 60 * 60 * 1000;

/**
 * 정지 구간 목록을 유효성 검증·정렬·병합하여 겹치지 않는 정규 배열로 반환
 */
export function normalizePauseIntervals(
  intervals: readonly WaitingPauseInterval[],
  now?: number
): WaitingPauseInterval[] {
  if (!Array.isArray(intervals) || intervals.length === 0) return [];

  const minAllowedStart = typeof now === 'number' && Number.isFinite(now)
    ? now - PAUSE_RETENTION_MS
    : -Infinity;

  const cleaned: WaitingPauseInterval[] = [];
  for (const item of intervals) {
    if (!item || typeof item.start !== 'number' || typeof item.end !== 'number') continue;
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end)) continue;
    const clampedEnd = typeof now === 'number' && Number.isFinite(now)
      ? Math.min(item.end, now)
      : item.end;
    if (clampedEnd <= item.start) continue;
    if (clampedEnd < minAllowedStart) continue;
    cleaned.push({ start: item.start, end: clampedEnd });
  }

  if (cleaned.length === 0) return [];

  cleaned.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: WaitingPauseInterval[] = [cleaned[0]];
  for (let i = 1; i < cleaned.length; i++) {
    const cur = cleaned[i];
    const last = merged[merged.length - 1];
    // 1초 이내 인접하거나 겹치는 구간은 하나로 병합
    if (cur.start <= last.end + 1000) {
      last.end = Math.max(last.end, cur.end);
    } else {
      merged.push({ start: cur.start, end: cur.end });
    }
  }

  return merged.length > MAX_PAUSE_INTERVALS
    ? merged.slice(merged.length - MAX_PAUSE_INTERVALS)
    : merged;
}

/**
 * [startMs, endMs] 구간에서 앱 종료/휴면 정지 구간(pauseIntervals)과 겹치는 시간을 차감하여
 * 실제 유효 대기 시간(밀리초)을 계산합니다.
 */
export function subtractPausedDurationMs(
  startMs: number,
  endMs: number,
  pauseIntervals: readonly WaitingPauseInterval[] = []
): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }

  const rawDiff = endMs - startMs;
  if (!pauseIntervals || pauseIntervals.length === 0) {
    return rawDiff;
  }

  const normalized = normalizePauseIntervals(pauseIntervals, endMs);
  let totalPausedOverlap = 0;

  for (const interval of normalized) {
    if (interval.end <= startMs) continue;
    if (interval.start >= endMs) break;
    const overlapStart = Math.max(startMs, interval.start);
    const overlapEnd = Math.min(endMs, interval.end);
    if (overlapEnd > overlapStart) {
      totalPausedOverlap += overlapEnd - overlapStart;
    }
  }

  return Math.max(0, rawDiff - totalPausedOverlap);
}

/**
 * 세션 내 모든 의미 있는 활동 타임스탬프 목록을 수집합니다.
 */
export function collectSessionActivityTimestamps(
  input: SessionActivityInput
): number[] {
  const timestamps: number[] = [];
  const pushValid = (ts: unknown) => {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      timestamps.push(ts);
    }
  };

  for (const p of input.players || []) {
    if (!p || p.attendancePending) continue;
    pushValid(p.registeredAt);
    pushValid(p.createdAt);
    pushValid(p.restEndedAt);
    pushValid(p.restStartedAt);
    pushValid(p.waitingSince);
    pushValid(p.firstFourAssignedAt);
  }

  const allMatchLists = [
    input.activeMatches || [],
    input.queuedMatches || [],
    input.completedMatches || [],
  ];
  for (const list of allMatchLists) {
    for (const m of list) {
      if (!m) continue;
      pushValid(m.startedAt);
      pushValid(m.completedAt);
      if (m.playerAssignedAt && typeof m.playerAssignedAt === 'object') {
        for (const assignedTs of Object.values(m.playerAssignedAt)) {
          pushValid(assignedTs);
        }
      }
    }
  }

  for (const c of input.courts || []) {
    if (!c) continue;
    pushValid(c.turnStartedAt);
  }

  return timestamps;
}

/**
 * 세션 내 가장 최근 활동 타임스탬프를 반환합니다 (데이터가 없으면 0).
 * - 과거 운동 기록 열람 시 기준 시각(frozenWaitingNow)으로 사용
 * - 최초/원격 세션 복원 시 휴면 구간 판정 기준으로 사용
 */
export function computeSessionLatestActivityAt(
  input: SessionActivityInput
): number {
  const timestamps = collectSessionActivityTimestamps(input);
  let latest = 0;
  for (const ts of timestamps) {
    if (ts > latest) latest = ts;
  }
  return latest;
}

/**
 * 순수 함수: 세션 활동 타임스탬프와 현재 정지 구간 상태를 대조하여 정합성을 맞춥니다.
 * 1) 원격 기기에서 이 기기가 닫혀 있던 구간 도중 실제 경기가 진행된 경우:
 *    해당 로컬 정지 구간의 종료 시각을 원격 활동 시작 시각으로 앞당겨(trim) 정확한 대기 시간을 보존합니다.
 * 2) 이 기기에 기존 하트비트 기록이 없거나(새 기기/최초 실행/계정 전환) 원격 세션이 오래 휴면 상태였던 경우:
 *    마지막 세션 활동 시각으로부터 now까지를 휴면 정지 구간으로 자동 보정합니다.
 */
export function applyReconcileSessionActivity(
  state: WaitingClockState,
  sessionTimestamps: readonly number[],
  now: number,
  options: {
    allowStaleAnchor: boolean;
    staleThresholdMs?: number;
  }
): { nextState: WaitingClockState; changed: boolean } {
  const staleThresholdMs = options.staleThresholdMs ?? HYDRATION_STALE_GAP_MS;
  const validTimestamps = sessionTimestamps.filter(
    (ts) => typeof ts === 'number' && Number.isFinite(ts) && ts > 0 && ts <= now + 5000
  );
  if (validTimestamps.length === 0) {
    return { nextState: state, changed: false };
  }

  let changed = false;
  let nextIntervals = normalizePauseIntervals(state.pauseIntervals, now);

  // 1. 로컬 정지 구간 (start, end) 내부에 실제 원격 활동 타임스탬프가 존재한다면
  //    다른 기기에서 그 시점에 세션이 재개된 것이므로 정지 구간 end를 최초 원격 활동 시각으로 보정
  if (nextIntervals.length > 0) {
    const trimmedIntervals: WaitingPauseInterval[] = [];
    for (const interval of nextIntervals) {
      let earliestInside = Infinity;
      for (const ts of validTimestamps) {
        if (ts > interval.start + 1000 && ts < interval.end - 1000) {
          if (ts < earliestInside) {
            earliestInside = ts;
          }
        }
      }
      if (earliestInside < Infinity) {
        changed = true;
        if (earliestInside - interval.start >= REOPEN_PAUSE_THRESHOLD_MS) {
          trimmedIntervals.push({ start: interval.start, end: earliestInside });
        }
      } else {
        trimmedIntervals.push(interval);
      }
    }
    nextIntervals = normalizePauseIntervals(trimmedIntervals, now);
  }

  // 2. 새 기기/최초 실행/계정 전환 직후 복원된 세션의 최신 활동이 오래 전인 경우 휴면 구간 자동 보정
  if (options.allowStaleAnchor) {
    let latestActivityAt = 0;
    for (const ts of validTimestamps) {
      if (ts <= now && ts > latestActivityAt) {
        latestActivityAt = ts;
      }
    }
    if (latestActivityAt > 0) {
      const effectiveGapAfterExistingPauses = subtractPausedDurationMs(
        latestActivityAt,
        now,
        nextIntervals
      );
      if (effectiveGapAfterExistingPauses >= staleThresholdMs) {
        nextIntervals = normalizePauseIntervals(
          [...nextIntervals, { start: latestActivityAt, end: now }],
          now
        );
        changed = true;
      }
    }
  }

  if (!changed) {
    return { nextState: state, changed: false };
  }

  return {
    nextState: {
      ...state,
      pauseIntervals: nextIntervals,
    },
    changed: true,
  };
}

// ---------------------------------------------------------------------------
// 브라우저 런타임 로컬 시계 컨트롤러 (localStorage 전용 · Firestore 쓰기 0회)
// ---------------------------------------------------------------------------

const DEFAULT_SCOPE_KEY = 'guest';

function createEmptyState(scopeKey: string, now: number | null): WaitingClockState {
  return {
    scopeKey,
    lastActiveAt: now,
    lastUnloadAt: null,
    pauseIntervals: [],
  };
}

function readPersistedState(): WaitingClockState | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(WAITING_CLOCK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const scopeKey =
      typeof parsed.scopeKey === 'string' && parsed.scopeKey.trim()
        ? parsed.scopeKey.trim()
        : DEFAULT_SCOPE_KEY;
    const lastActiveAt =
      typeof parsed.lastActiveAt === 'number' && Number.isFinite(parsed.lastActiveAt)
        ? parsed.lastActiveAt
        : null;
    const lastUnloadAt =
      typeof parsed.lastUnloadAt === 'number' && Number.isFinite(parsed.lastUnloadAt)
        ? parsed.lastUnloadAt
        : null;
    const pauseIntervals = Array.isArray(parsed.pauseIntervals)
      ? normalizePauseIntervals(parsed.pauseIntervals)
      : [];
    return {
      scopeKey,
      lastActiveAt,
      lastUnloadAt,
      pauseIntervals,
    };
  } catch {
    return null;
  }
}

function writePersistedState(state: WaitingClockState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(WAITING_CLOCK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 저장소 용량 부족 또는 프라이빗 모드 예외 무시
  }
}

let memoryState: WaitingClockState | null = null;
let bootInitialized = false;
let hadPriorHeartbeatAtBoot = false;
let staleAnchorPending = false;
let lastInMemoryTickAt: number | null = null;
let clockVersion = 0;
const listeners = new Set<() => void>();
let storageListenerBound = false;

function notifySubscribers(): void {
  clockVersion += 1;
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}

function ensureStorageListener(): void {
  if (storageListenerBound || typeof window === 'undefined') return;
  storageListenerBound = true;
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== WAITING_CLOCK_STORAGE_KEY) return;
    const fresh = readPersistedState();
    if (fresh) {
      memoryState = fresh;
      notifySubscribers();
    }
  });
}

function getOrLoadState(defaultScope: string = DEFAULT_SCOPE_KEY): WaitingClockState {
  if (memoryState) return memoryState;
  const persisted = readPersistedState();
  if (persisted) {
    memoryState = persisted;
    return memoryState;
  }
  memoryState = createEmptyState(defaultScope, null);
  return memoryState;
}

/**
 * 앱 부팅(새 페이지 로드 / 브라우저·앱 재실행) 시 1회 호출됩니다.
 * 이전 활성 시각(lastActiveAt)으로부터 1분 이상 경과했으면 닫혀 있던 구간을 정지 구간으로 기록합니다.
 */
export function initializeWaitingClockOnBoot(
  scopeKey: string = DEFAULT_SCOPE_KEY,
  now: number = Date.now()
): {
  state: WaitingClockState;
  hadPriorHeartbeat: boolean;
  recordedPause: WaitingPauseInterval | null;
} {
  ensureStorageListener();

  if (bootInitialized && memoryState) {
    return {
      state: memoryState,
      hadPriorHeartbeat: hadPriorHeartbeatAtBoot,
      recordedPause: null,
    };
  }

  bootInitialized = true;
  lastInMemoryTickAt = now;

  const persisted = readPersistedState();
  let recordedPause: WaitingPauseInterval | null = null;

  if (persisted && persisted.scopeKey === scopeKey && persisted.lastActiveAt !== null) {
    hadPriorHeartbeatAtBoot = true;
    staleAnchorPending = false;
    let nextIntervals = normalizePauseIntervals(persisted.pauseIntervals, now);

    // 브라우저/앱이 닫혀 있다가(또는 중단되었다가) 다시 열렸고 1분 이상 지났으면 정지 구간 추가
    const gapMs = now - persisted.lastActiveAt;
    if (gapMs >= REOPEN_PAUSE_THRESHOLD_MS) {
      recordedPause = { start: persisted.lastActiveAt, end: now };
      nextIntervals = normalizePauseIntervals([...nextIntervals, recordedPause], now);
    }

    memoryState = {
      scopeKey,
      lastActiveAt: now,
      lastUnloadAt: null,
      pauseIntervals: nextIntervals,
    };
  } else {
    // 최초 실행이거나, 다른 계정(또는 저장소 초기화 후)으로 열린 경우
    hadPriorHeartbeatAtBoot = false;
    staleAnchorPending = true;
    memoryState = createEmptyState(scopeKey, now);
  }

  writePersistedState(memoryState);
  notifySubscribers();

  return {
    state: memoryState,
    hadPriorHeartbeat: hadPriorHeartbeatAtBoot,
    recordedPause,
  };
}

/**
 * 로그인/로그아웃/계정 전환 시 대기 시계 스코프를 동기화합니다.
 */
export function setWaitingClockScope(
  scopeKey: string = DEFAULT_SCOPE_KEY,
  now: number = Date.now()
): void {
  ensureStorageListener();
  const current = getOrLoadState(scopeKey);
  if (current.scopeKey === scopeKey) return;

  hadPriorHeartbeatAtBoot = false;
  staleAnchorPending = true;
  lastInMemoryTickAt = now;
  memoryState = createEmptyState(scopeKey, now);
  writePersistedState(memoryState);
  notifySubscribers();
}

/**
 * 주기적 로컬 하트비트 기록 (15초 주기, 화면이 보이는 동안만 실행, Firestore 쓰기 없음)
 * - 탭이 열려 있던 채로 PC 절전/모바일 OS 슬립으로 30분 이상 타이머가 멈춘 경우도 자동 감지합니다.
 */
export function recordWaitingClockHeartbeat(now: number = Date.now()): void {
  const persisted = readPersistedState();
  const current = persisted || getOrLoadState();
  let nextIntervals = normalizePauseIntervals(current.pauseIntervals, now);
  let intervalsChanged = false;

  // 같은 탭이 열려 있는 채로 OS 절전/프로세스 일시정지로 장시간(>= 30분) 멈췄던 경우 감지
  const referenceLastActive = Math.max(
    lastInMemoryTickAt ?? 0,
    current.lastActiveAt ?? 0
  );
  if (
    referenceLastActive > 0 &&
    now - referenceLastActive >= BACKGROUND_SUSPEND_PAUSE_THRESHOLD_MS
  ) {
    nextIntervals = normalizePauseIntervals(
      [...nextIntervals, { start: referenceLastActive, end: now }],
      now
    );
    intervalsChanged = true;
  }

  lastInMemoryTickAt = now;
  memoryState = {
    scopeKey: current.scopeKey,
    lastActiveAt: now,
    lastUnloadAt: null,
    pauseIntervals: nextIntervals,
  };
  writePersistedState(memoryState);

  if (intervalsChanged) {
    notifySubscribers();
  }
}

/**
 * 앱이 백그라운드로 내려가거나 브라우저가 닫힐 때(visibilitychange:hidden, pagehide, beforeunload)
 * 마지막 활성 시각을 즉시 동기 저장합니다.
 */
export function markWaitingClockBackground(options?: {
  isUnload?: boolean;
  now?: number;
}): void {
  const now = options?.now ?? Date.now();
  const isUnload = Boolean(options?.isUnload);
  const persisted = readPersistedState();
  const current = persisted || getOrLoadState();

  lastInMemoryTickAt = now;
  memoryState = {
    scopeKey: current.scopeKey,
    lastActiveAt: now,
    lastUnloadAt: isUnload ? now : current.lastUnloadAt,
    pauseIntervals: normalizePauseIntervals(current.pauseIntervals, now),
  };
  writePersistedState(memoryState);
}

/**
 * 앱이 다시 포그라운드로 복귀할 때(visibilitychange:visible, focus, pageshow) 호출됩니다.
 * - BFCache 복원 또는 명시적 종료 마커(lastUnloadAt)가 있고 1분 이상 경과한 경우 -> 정지 구간 기록
 * - 일반 백그라운드 전환이었으나 30분 이상 장기 방치된 경우 -> 정지 구간 기록
 * - 다른 탭이 계속 활성 하트비트를 갱신하고 있었다면 lastActiveAt이 최신이므로 오탐 정지 없음
 */
export function handleWaitingClockResume(options?: {
  fromBfCache?: boolean;
  now?: number;
}): WaitingPauseInterval | null {
  const now = options?.now ?? Date.now();
  const fromBfCache = Boolean(options?.fromBfCache);
  const persisted = readPersistedState();
  const current = persisted || getOrLoadState();

  let nextIntervals = normalizePauseIntervals(current.pauseIntervals, now);
  let recordedPause: WaitingPauseInterval | null = null;

  const lastActive = current.lastActiveAt;
  if (lastActive !== null && now > lastActive) {
    const gapMs = now - lastActive;
    const wasExplicitlyUnloaded =
      fromBfCache ||
      (current.lastUnloadAt !== null &&
        Math.abs(current.lastUnloadAt - lastActive) <= 5000);

    if (
      (wasExplicitlyUnloaded && gapMs >= REOPEN_PAUSE_THRESHOLD_MS) ||
      gapMs >= BACKGROUND_SUSPEND_PAUSE_THRESHOLD_MS
    ) {
      recordedPause = { start: lastActive, end: now };
      nextIntervals = normalizePauseIntervals([...nextIntervals, recordedPause], now);
    }
  }

  lastInMemoryTickAt = now;
  memoryState = {
    scopeKey: current.scopeKey,
    lastActiveAt: now,
    lastUnloadAt: null,
    pauseIntervals: nextIntervals,
  };
  writePersistedState(memoryState);
  notifySubscribers();

  return recordedPause;
}

/**
 * 로드/클라우드 동기화된 세션 데이터와 로컬 정지 구간을 대조하여 보정합니다.
 * - 과거 날짜 열람 중(isViewingPastDate: true)에는 호출을 건너뜁니다.
 */
export function reconcileWaitingClockWithSession(
  input: SessionActivityInput & {
    isViewingPastDate?: boolean;
    forceStaleAnchorCheck?: boolean;
    now?: number;
  }
): boolean {
  if (input.isViewingPastDate) return false;

  const now = input.now ?? Date.now();
  const persisted = readPersistedState();
  const current = persisted || getOrLoadState();
  const timestamps = collectSessionActivityTimestamps(input);
  if (timestamps.length === 0) return false;

  const allowStaleAnchor = Boolean(staleAnchorPending || input.forceStaleAnchorCheck);
  const { nextState, changed } = applyReconcileSessionActivity(
    current,
    timestamps,
    now,
    { allowStaleAnchor }
  );

  // 세션 데이터가 실제로 로드된 이후에는 최초 stale 보정 플래그 해제
  staleAnchorPending = false;

  if (changed) {
    memoryState = {
      ...nextState,
      lastActiveAt: Math.max(nextState.lastActiveAt ?? 0, now),
    };
    writePersistedState(memoryState);
    notifySubscribers();
    return true;
  }

  return false;
}

/**
 * 전체 초기화, 대진 초기화, AM 04:00 자동 초기화, 로그아웃 시 정지 구간을 깨끗하게 초기화합니다.
 */
export function clearWaitingClockState(
  scopeKey?: string,
  now: number = Date.now()
): void {
  const currentScope = scopeKey ?? memoryState?.scopeKey ?? DEFAULT_SCOPE_KEY;
  hadPriorHeartbeatAtBoot = true;
  staleAnchorPending = false;
  lastInMemoryTickAt = now;
  memoryState = createEmptyState(currentScope, now);
  writePersistedState(memoryState);
  notifySubscribers();
}

/**
 * 현재 유효한 대기 정지 구간 목록을 동기적으로 반환합니다.
 */
export function getWaitingPauseIntervals(): WaitingPauseInterval[] {
  const state = getOrLoadState();
  return state.pauseIntervals;
}

export function getWaitingClockVersion(): number {
  return clockVersion;
}

export function subscribeWaitingClock(listener: () => void): () => void {
  ensureStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 테스트 전용: 모듈 내부 메모리 상태를 초기화합니다.
 */
export function __resetWaitingClockModuleForTests(): void {
  memoryState = null;
  bootInitialized = false;
  hadPriorHeartbeatAtBoot = false;
  staleAnchorPending = false;
  lastInMemoryTickAt = null;
  clockVersion = 0;
  listeners.clear();
}
