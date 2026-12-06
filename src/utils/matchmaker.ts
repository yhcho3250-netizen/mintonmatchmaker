import {
  Player,
  CourtMatch,
  MatchRound,
  MatchOptions,
  MatchmakingMode,
  GenderPriority,
  Gender,
  Tier,
  TIER_SCORES,
  isPlayerLastMatchCompleted,
  getEffectiveGenderPriority,
} from '../types';
import {
  WaitingPauseInterval,
  getWaitingPauseIntervals,
  subtractPausedDurationMs,
} from './waitingClock';
import {
  arePlayersExcludedFromSameCourt,
  countExcludedPairsInGroup,
  hasExcludedPairInGroup,
  getExcludedPairsInGroup,
  formatExcludedPairsMessage,
} from './exclusionUtils';

/**
 * 선수의 참가자 명단 최초 등록 시각(밀리초 타임스탬프) 반환
 */
export function getPlayerBaseRegistrationTime(player: Player): number {
  return player.registeredAt ?? player.createdAt ?? 0;
}

/**
 * 선수의 참가자 명단 실시간 등록 시각(또는 휴식 해제 시각) 반환
 */
export function getPlayerRegistrationTime(player: Player): number {
  const baseTime = getPlayerBaseRegistrationTime(player);
  if (player.manualInterventionExempt) {
    return baseTime;
  }
  if (player.hasRested) {
    return Math.max(baseTime, player.restEndedAt ?? player.restStartedAt ?? baseTime);
  }
  return baseTime;
}

/**
 * 선수가 대기한 시각(마지막 완료 경기 종료 시각, 휴식/레슨 해제 시각, 대기 재개 시각, 또는 참가 등록 시각)으로부터
 * 현재(now)까지 몇 분 동안 대기했는지 계산하여 분 단위(숫자)로 반환합니다.
 * - 브라우저/앱 종료 및 장시간 비활성 정지 구간(pauseIntervals)은 자동으로 차감하여
 *   재실행 시 대기 시간이 비정상적으로 폭증하지 않도록 보정합니다.
 */
export function getPlayerWaitingMinutes(
  player: Player,
  completedMatches: CourtMatch[] = [],
  now: number = Date.now(),
  pauseIntervals?: readonly WaitingPauseInterval[]
): number {
  let lastActiveTime = 0;

  if (completedMatches && completedMatches.length > 0) {
    for (const m of completedMatches) {
      if (m.completedAt) {
        const isParticipant =
          m.teamA?.player1Id === player.id ||
          m.teamA?.player2Id === player.id ||
          m.teamB?.player1Id === player.id ||
          m.teamB?.player2Id === player.id;
        if (isParticipant && m.completedAt > lastActiveTime) {
          lastActiveTime = m.completedAt;
        }
      }
    }
  }

  if (player.restEndedAt && player.restEndedAt > lastActiveTime) {
    lastActiveTime = player.restEndedAt;
  }

  if (player.waitingSince && player.waitingSince > lastActiveTime) {
    lastActiveTime = player.waitingSince;
  }

  if (lastActiveTime === 0) {
    lastActiveTime = player.registeredAt || player.createdAt || now;
  }

  if (lastActiveTime >= now) {
    return 0;
  }

  const effectivePauses =
    pauseIntervals !== undefined ? pauseIntervals : getWaitingPauseIntervals();
  const diffMs = subtractPausedDurationMs(lastActiveTime, now, effectivePauses);
  return Math.floor(diffMs / 60000);
}

function getTimelineAnchorPlayers(players: Player[]): Player[] {
  return players.filter(
    (p) =>
      !p.attendancePending &&
      (p.specialStatus !== 'exited' ||
        (p.gamesPlayed || 0) > 0 ||
        (typeof p.firstFourAssignedAt === 'number' && p.firstFourAssignedAt > 0))
  );
}

/**
 * 활성 참가자 명단 중 가장 일찍 등록된 선수의 등록 시각 반환
 */
export function getEarliestRegistrationTime(players: Player[]): number {
  const valid = getTimelineAnchorPlayers(players);
  if (valid.length === 0) return Date.now();
  const nonRested = valid.filter((p) => !p.hasRested || p.manualInterventionExempt);
  const targetPool = nonRested.length > 0 ? nonRested : valid;
  return Math.min(...targetPool.map((p) => getPlayerBaseRegistrationTime(p)));
}

/**
 * 맨처음 등록된 4명의 선수들의 첫번째 배정/진행 시작 이후 지각 오프셋 산정이 시작되는 기준 경과 시간 (20분 = 1,200,000ms)
 * - 맨처음 등록된 4명의 선수들의 첫번째 배정/진행이 시작되기 전, 또는 시작 이후 20분 미만(< 20분)에 등록된 참가자는 지각 오프셋 0
 * - 맨처음 등록된 4명의 선수들의 첫번째 배정/진행이 시작된 이후 20분 경과 시점(>= 20분)부터 등록된 참가자는 지각 오프셋 시작 (최소 1 이상)
 */
export const FIRST_ASSIGN_LATE_OFFSET_START_MS = 20 * 60 * 1000;

/**
 * 지각 등록 선수 간 상대평가 단계 산정 기준 시간 간격 (30분 = 1,800,000ms)
 * - 첫 4명의 첫 배정/진행 시작 이후 20분 경과 시점부터 지각 오프셋(최소 1)이 시작되며,
 *   앞선 선수 대비 30분 간격 및 진행 단계 상대평가에 따라 오프셋 단계(+1, +2, ...) 누적 산정
 */
export const LATE_REGISTRATION_INTERVAL_MS = 30 * 60 * 1000;

/**
 * 맨처음 등록된 4명의 선수들의 첫번째 배정(대기열/코트) 또는 진행(코트/완료)이 시작되었는지 판별합니다.
 * - 활성(미퇴장) 참가자가 최소 4명 이상이어야 하며,
 * - 등록 시간순 상위 4명(맨처음 등록된 4명의 선수들) 중 최소 1명 이상(일반적으로 첫 경기 4명)이
 *   진행 중 코트(activeMatches), 대기열(queuedMatches), 또는 완료 경기(gamesPlayed > 0)에 배정/진행된 경우 true를 반환합니다.
 */
export function hasFirstFourStartedAssignment(
  players: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = []
): boolean {
  const valid = getTimelineAnchorPlayers(players);
  if (valid.length < 4) return false;

  const sortedByReg = [...valid]
    .map((p, idx) => ({ player: p, idx, regTime: getPlayerBaseRegistrationTime(p) }))
    .sort((a, b) => (a.regTime !== b.regTime ? a.regTime - b.regTime : a.idx - b.idx));

  const firstFour = sortedByReg.slice(0, 4).map((x) => x.player);

  const assignedOrPlayingIds = new Set<string>();
  activeMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) assignedOrPlayingIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) assignedOrPlayingIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) assignedOrPlayingIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) assignedOrPlayingIds.add(m.teamB.player2Id);
    }
  });
  queuedMatches.forEach((m) => {
    if (m.isSpecialMatch) return;
    if (m.teamA?.player1Id) assignedOrPlayingIds.add(m.teamA.player1Id);
    if (m.teamA?.player2Id) assignedOrPlayingIds.add(m.teamA.player2Id);
    if (m.teamB?.player1Id) assignedOrPlayingIds.add(m.teamB.player1Id);
    if (m.teamB?.player2Id) assignedOrPlayingIds.add(m.teamB.player2Id);
  });

  return (
    firstFour.some(
      (p) => (p.gamesPlayed || 0) > 0 || assignedOrPlayingIds.has(p.id)
    ) ||
    valid.some(
      (p) =>
        (p.gamesPlayed || 0) > 0 ||
        assignedOrPlayingIds.has(p.id) ||
        (typeof p.firstFourAssignedAt === 'number' && p.firstFourAssignedAt > 0)
    )
  );
}

/**
 * 맨처음 등록된 4명의 선수들 중 첫 배정(대기열/코트) 또는 경기 진행이 시작된 기준 시각(타임스탬프)을 반환합니다.
 * 아직 첫 4명의 배정/진행이 시작되지 않았다면 null을 반환합니다.
 */
export function getFirstFourAssignmentStartTime(
  players: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = [],
  hasFirstFourStartedOverride?: boolean
): number | null {
  const valid = getTimelineAnchorPlayers(players);
  if (valid.length < 4) return null;

  const sortedByReg = [...valid]
    .map((p, idx) => ({ player: p, idx, regTime: getPlayerBaseRegistrationTime(p) }))
    .sort((a, b) => (a.regTime !== b.regTime ? a.regTime - b.regTime : a.idx - b.idx));

  const firstFour = sortedByReg.slice(0, 4);
  const firstFourIds = new Set(firstFour.map((x) => x.player.id));
  const validIds = new Set(valid.map((p) => p.id));
  const firstFourMaxRegTime = Math.max(...firstFour.map((x) => x.regTime));

  const started =
    hasFirstFourStartedOverride !== undefined
      ? hasFirstFourStartedOverride
      : hasFirstFourStartedAssignment(valid, activeMatches, queuedMatches);

  if (!started) return null;

  // 1) 선수 데이터에 이미 기록된 첫 4명 배정 시작 시각(firstFourAssignedAt)이 있으면 최우선 사용
  const persistedTimes = valid
    .map((p) => p.firstFourAssignedAt)
    .filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0);
  if (persistedTimes.length > 0) {
    return Math.min(...persistedTimes);
  }

  // 2) 진행 중인 코트 경기 또는 대기열 경기 중 첫 4명(또는 출석 참가자)이 포함된 경기의 시작/배정 시각 확인
  const matchTimes: number[] = [];
  const anyValidMatchTimes: number[] = [];
  const collectMatchTime = (m: CourtMatch) => {
    const mPlayerIds = [
      m.teamA?.player1Id,
      m.teamA?.player2Id,
      m.teamB?.player1Id,
      m.teamB?.player2Id,
    ].filter(Boolean);
    const hasFirstFour = mPlayerIds.some((id) => firstFourIds.has(id));
    const hasAnyValid = mPlayerIds.some((id) => validIds.has(id));
    if (!hasFirstFour && !hasAnyValid) return;

    if (typeof m.startedAt === 'number' && m.startedAt > 0) {
      if (hasFirstFour) matchTimes.push(m.startedAt);
      if (hasAnyValid) anyValidMatchTimes.push(m.startedAt);
    }
    if (m.playerAssignedAt) {
      mPlayerIds.forEach((id) => {
        const t = m.playerAssignedAt?.[id];
        if (typeof t === 'number' && t > 0) {
          if (firstFourIds.has(id)) matchTimes.push(t);
          if (validIds.has(id)) anyValidMatchTimes.push(t);
        }
      });
    }
  };

  activeMatches.forEach((m) => {
    if (m.status !== 'completed') collectMatchTime(m);
  });
  queuedMatches.forEach((m) => {
    if (!m.isSpecialMatch) collectMatchTime(m);
  });

  if (matchTimes.length > 0) {
    return Math.max(firstFourMaxRegTime, Math.min(...matchTimes));
  }
  if (anyValidMatchTimes.length > 0) {
    return Math.min(...anyValidMatchTimes);
  }

  // 3) 첫 배정 시작 이전에 등록된 선수(registeredBeforeFirstAssign === true, 오프셋 0)가 명시되어 있는 경우,
  //    첫 배정 시작 시각은 최소한 그 선수들의 등록 시각 이후임
  const explicitPreAssignMaxTime = sortedByReg.reduce((maxT, item) => {
    if (
      item.player.registeredBeforeFirstAssign === true &&
      (item.player.gamesPlayed || 0) === 0 &&
      (item.player.initialAssignedOffset || 0) === 0
    ) {
      return Math.max(maxT, item.regTime);
    }
    return maxT;
  }, firstFourMaxRegTime);

  return explicitPreAssignMaxTime;
}

/**
 * 참가자 명단 내 모든 활성 선수들의 등록 순서/시각 및 맨처음 4명의 첫번째 배정/진행 시작 시각을 비교하여
 * 각 선수의 상대평가 지각 기준 오프셋(pureLateOffset 및 effectiveOffset)을 산출합니다.
 * - 맨처음 등록된 4명의 선수들의 첫번째 배정/진행이 시작되기 전, 또는 첫 배정/진행 시작 이후 20분 미만(< 20분)에 등록된 선수들은 지각 오프셋 0
 * - 맨처음 등록된 4명의 선수들의 첫번째 배정/진행이 시작된 이후 20분 경과 시점(>= 20분)부터 등록된 참가자는 지각 오프셋이 시작됨 (최소 1 이상)
 * - 앞선 선수보다 30분 이상 늦거나 앞선 오프셋 단계 선수의 배정/진행이 시작된 이후 등록된 선수는 상대평가 단계(+1, +2, ...)를 누적 산정
 */
export function computeRelativeLateOffsetMap(
  players: Player[],
  options?: {
    ignoreStoredWhenWithin30Min?: boolean;
    recalculatePureSteps?: boolean;
    hasFirstFourStarted?: boolean;
    firstFourStartedAt?: number | null;
    activeMatches?: CourtMatch[];
    queuedMatches?: CourtMatch[];
    rawAssignedMap?: Record<string, number>;
  }
): Record<string, number> {
  const valid = getTimelineAnchorPlayers(players);
  if (valid.length === 0) return {};

  const indexed = valid
    .map((p, idx) => ({
      player: p,
      idx,
      regTime: getPlayerBaseRegistrationTime(p),
    }))
    .sort((a, b) => {
      if (a.regTime !== b.regTime) return a.regTime - b.regTime;
      return a.idx - b.idx;
    });

  const pureLateOffsetMap: Record<string, number> = {};
  const effectiveOffsetMap: Record<string, number> = {};

  let firstFourStarted = false;
  if (options?.hasFirstFourStarted !== undefined) {
    firstFourStarted = options.hasFirstFourStarted;
  } else if (options?.activeMatches !== undefined || options?.queuedMatches !== undefined) {
    firstFourStarted = hasFirstFourStartedAssignment(
      valid,
      options?.activeMatches || [],
      options?.queuedMatches || []
    );
  } else if (indexed.length >= 4) {
    const firstFour = indexed.slice(0, 4).map((x) => x.player);
    firstFourStarted =
      firstFour.some(
        (p) => (options?.rawAssignedMap?.[p.id] ?? p.gamesPlayed ?? 0) > 0
      ) ||
      valid.some(
        (p) => typeof p.firstFourAssignedAt === 'number' && p.firstFourAssignedAt > 0
      ) ||
      indexed.some((x) => x.player.registeredBeforeFirstAssign === false) ||
      indexed
        .slice(4)
        .some(
          (x) =>
            x.player.registeredBeforeFirstAssign !== true &&
            !x.player.hasRested &&
            (x.player.initialAssignedOffset || 0) > 0
        );
  }

  const firstFourStartedAt = firstFourStarted
    ? (options?.firstFourStartedAt ??
        getFirstFourAssignmentStartTime(
          valid,
          options?.activeMatches || [],
          options?.queuedMatches || [],
          true
        ) ??
        Math.max(...indexed.slice(0, Math.min(4, indexed.length)).map((x) => x.regTime)))
    : null;

  for (let k = 0; k < indexed.length; k++) {
    const { player: p, regTime: tk } = indexed[k];
    const rawStoredOffset = Math.max(0, p.initialAssignedOffset || 0);

    // 맨처음 등록된 4명의 선수들의 첫번째 배정/진행 시작 이전이거나,
    // 첫 배정/진행 시작 시각(firstFourStartedAt)으로부터 20분 미만(< 20분) 이내에 등록된 선수인지 판별
    let isPreLateStartPlayer = false;
    if (!firstFourStarted || firstFourStartedAt === null) {
      isPreLateStartPlayer = true;
    } else if (k < 4) {
      // 맨처음 등록된 4명의 선수들은 지각 오프셋 0 고정
      isPreLateStartPlayer = true;
    } else if (tk - firstFourStartedAt < FIRST_ASSIGN_LATE_OFFSET_START_MS) {
      // 첫 4명의 첫 배정/진행 시작 이전이거나 시작 이후 20분이 아직 경과하지 않은 시점(< 20분)에 등록된 참가자는 지각 오프셋 0
      isPreLateStartPlayer = true;
    }

    if (isPreLateStartPlayer) {
      pureLateOffsetMap[p.id] = 0;
      if (p.manualInterventionExempt) {
        effectiveOffsetMap[p.id] = rawStoredOffset;
      } else if (p.hasRested) {
        effectiveOffsetMap[p.id] = Math.max(1, rawStoredOffset);
      } else {
        effectiveOffsetMap[p.id] = 0;
      }
      continue;
    }

    // 맨처음 등록된 4명의 첫번째 배정/진행 시작 이후 20분 이상(>= 20분) 경과 후 등록된 참가자:
    // 지각 기준 오프셋이 최소 1부터 시작하며, 첫 배정 시작 시각 및 앞선 모든 등록 선수(0 <= i < k)와의 30분 간격을 상대평가하여 누적 산정
    let relativeStepOffset = Math.max(
      1,
      Math.floor((tk - firstFourStartedAt!) / LATE_REGISTRATION_INTERVAL_MS)
    );
    for (let i = 0; i < k; i++) {
      const prev = indexed[i];
      if (prev.player.manualInterventionExempt) continue;
      const prevBaseOffset = pureLateOffsetMap[prev.player.id] ?? 0;
      const prevRefTime =
        prevBaseOffset === 0
          ? Math.max(prev.regTime, firstFourStartedAt!)
          : prev.regTime;
      const diffMs = tk - prevRefTime;
      if (diffMs >= LATE_REGISTRATION_INTERVAL_MS) {
        const steps = Math.max(1, Math.floor(diffMs / LATE_REGISTRATION_INTERVAL_MS));
        relativeStepOffset = Math.max(relativeStepOffset, prevBaseOffset + steps);
      }
    }

    let storedLateOffset = 1;
    if (!p.hasRested) {
      if (options?.recalculatePureSteps) {
        // 선수 삭제 등으로 재산정할 때: 앞선 남은 선수들의 진행/배정 단계가 지지할 수 있는 최대 오프셋 범위 내로 보정
        let maxSupportedOffset = relativeStepOffset;
        for (let i = 0; i < k; i++) {
          const prev = indexed[i];
          if (prev.player.manualInterventionExempt) continue;
          const prevOffset = pureLateOffsetMap[prev.player.id] ?? 0;
          const prevRaw =
            options?.rawAssignedMap?.[prev.player.id] ?? (prev.player.gamesPlayed || 0);
          if (prevRaw > 0) {
            maxSupportedOffset = Math.max(
              maxSupportedOffset,
              prevOffset + 1,
              prevRaw + prevOffset - 1
            );
          }
        }
        storedLateOffset =
          (p.gamesPlayed || 0) > 0
            ? Math.max(1, rawStoredOffset)
            : Math.min(Math.max(1, rawStoredOffset), maxSupportedOffset);
      } else {
        storedLateOffset = Math.max(1, rawStoredOffset);
      }
    }

    const pureLateOffset = Math.max(1, relativeStepOffset, storedLateOffset);
    pureLateOffsetMap[p.id] = pureLateOffset;

    if (p.manualInterventionExempt) {
      effectiveOffsetMap[p.id] = rawStoredOffset;
    } else if (p.hasRested) {
      effectiveOffsetMap[p.id] = Math.max(1, rawStoredOffset, pureLateOffset);
    } else {
      effectiveOffsetMap[p.id] = pureLateOffset;
    }
  }

  return effectiveOffsetMap;
}

/**
 * 해당 선수가 맨처음 등록된 4명의 첫번째 배정/진행 시작 이후 20분 경과 후 등록된(지각 등록) 선수이거나 휴식(부채꼴 메뉴) 후 복귀한 선수인지 판별.
 * 단, 사용자가 선수교체·대기열배정·코트에배정 등으로 배정/진행에 임의 관여한 선수(manualInterventionExempt)는
 * 동등 도달 방지 및 연속 투입 차단 기능으로 인해 배정/진행이 밀리지 않도록 제외합니다.
 */
export function isLateRegisteredPlayer(
  player: Player,
  earliestTimeOrRoster?: number | Player[]
): boolean {
  if (player.manualInterventionExempt) return false;
  if (player.hasRested) return true;
  if (Array.isArray(earliestTimeOrRoster)) {
    const offsetMap = computeRelativeLateOffsetMap(earliestTimeOrRoster);
    if (offsetMap[player.id] !== undefined) {
      return offsetMap[player.id] > 0;
    }
  }
  if (player.registeredBeforeFirstAssign === true) return false;
  if (player.registeredBeforeFirstAssign === false) return true;
  return (player.initialAssignedOffset || 0) > 0;
}

/**
 * 선수의 상대평가 지각 등록 또는 휴식 복귀 보정 오프셋(initialAssignedOffset) 반환
 */
export function getPlayerEffectiveOffset(
  player: Player,
  earliestTimeOrRoster?: number | Player[]
): number {
  if (player.manualInterventionExempt) {
    return Math.max(0, player.initialAssignedOffset || 0);
  }
  if (Array.isArray(earliestTimeOrRoster)) {
    const offsetMap = computeRelativeLateOffsetMap(earliestTimeOrRoster);
    if (offsetMap[player.id] !== undefined) {
      return offsetMap[player.id];
    }
  }
  if (player.hasRested) {
    return Math.max(1, player.initialAssignedOffset || 0);
  }
  if (player.registeredBeforeFirstAssign === true) {
    return 0;
  }
  if (player.registeredBeforeFirstAssign === false) {
    return Math.max(1, player.initialAssignedOffset || 1);
  }
  if ((player.initialAssignedOffset || 0) > 0) {
    return player.initialAssignedOffset!;
  }
  return 0;
}

/**
 * 참가자 명단에 신규 선수가 등록될 때,
 * 맨처음 등록된 4명의 선수들의 첫번째 배정/진행 시작 시각으로부터 20분 경과 여부 및 기존 선수들과의 상대평가(30분 간격 및 진행 단계)를 통해
 * 지각 등록 선수의 기준 오프셋(initialAssignedOffset)을 자동 산출합니다.
 * - 맨처음 등록된 4명의 선수들의 첫번째 배정/진행이 시작되기 전, 또는 시작 이후 20분 미만(< 20분)에 등록되는 참가자는 지각 오프셋 0
 * - 맨처음 등록된 4명의 선수들의 첫번째 배정/진행이 시작된 이후 20분 경과 시점(>= 20분)부터 등록되는 참가자는 지각 오프셋 시작 (최소 1 이상)
 * - 앞선 선수들 대비 30분 이상 늦거나 앞선 오프셋 그룹의 배정/진행이 시작된 이후 등록되면 상대평가로 기준 오프셋 자동 산정 (+1, +2, ...)
 */
export function computeLateArrivalOffset(
  existingPlayers: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = [],
  newPlayerGender?: Gender,
  now: number = Date.now()
): number {
  const activeExisting = getTimelineAnchorPlayers(existingPlayers);
  if (activeExisting.length < 4) return 0;

  // 맨처음 등록된 4명의 선수들의 첫번째 배정/진행 시작 시각 확인
  const firstFourStartedAt = getFirstFourAssignmentStartTime(
    activeExisting,
    activeMatches,
    queuedMatches
  );

  // 첫 4명의 첫 배정/진행이 아직 시작되지 않았거나, 시작된 지 20분 미만(< 20분)이면 지각 오프셋 0 반환
  if (
    firstFourStartedAt === null ||
    now - firstFourStartedAt < FIRST_ASSIGN_LATE_OFFSET_START_MS
  ) {
    return 0;
  }

  const activeCourtIds = new Set<string>();
  activeMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });

  const rawAssignedMap: Record<string, number> = {};
  activeExisting.forEach((p) => {
    const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
    const inQueue = queuedMatches.filter(
      (m) =>
        m.teamA?.player1Id === p.id ||
        m.teamA?.player2Id === p.id ||
        m.teamB?.player1Id === p.id ||
        m.teamB?.player2Id === p.id
    ).length;
    rawAssignedMap[p.id] = (p.gamesPlayed || 0) + inCourt + inQueue;
  });

  const relativeOffsetMap = computeRelativeLateOffsetMap(activeExisting, {
    hasFirstFourStarted: true,
    firstFourStartedAt,
    rawAssignedMap,
  });

  // 시간순 정렬된 기존 선수 목록
  const sortedExisting = [...activeExisting].sort(
    (a, b) => getPlayerBaseRegistrationTime(a) - getPlayerBaseRegistrationTime(b)
  );

  // 1) 맨처음 4명의 첫번째 배정/진행 시작 이후 20분 이상 경과 후 등록이므로 기본 지각 오프셋은 최소 1부터 시작하며,
  //    첫 배정 시작 시각 및 30분(LATE_REGISTRATION_INTERVAL_MS) 이상 앞선 선행 선수들과의 상대 시간 단계 오프셋 산정
  let maxRelativeStepOffset = Math.max(
    1,
    Math.floor((now - firstFourStartedAt) / LATE_REGISTRATION_INTERVAL_MS)
  );
  for (const prev of sortedExisting) {
    if (prev.manualInterventionExempt) continue;
    const prevBaseOffset = prev.hasRested ? 0 : (relativeOffsetMap[prev.id] ?? 0);
    const prevRefTime =
      prevBaseOffset === 0
        ? Math.max(getPlayerBaseRegistrationTime(prev), firstFourStartedAt)
        : getPlayerBaseRegistrationTime(prev);
    const diffMs = now - prevRefTime;
    if (diffMs >= LATE_REGISTRATION_INTERVAL_MS) {
      const steps = Math.max(1, Math.floor(diffMs / LATE_REGISTRATION_INTERVAL_MS));
      maxRelativeStepOffset = Math.max(maxRelativeStepOffset, prevBaseOffset + steps);
    }
  }

  // 2) 선행 선수 그룹들의 실제 배정/진행 단계와 상대 비교하여 기준 오프셋 산정
  const predStats = sortedExisting
    .filter((p) => !p.manualInterventionExempt)
    .map((p) => {
      const rawAssigned = rawAssignedMap[p.id] ?? 0;
      const offset = prevOffsetForStats(p, relativeOffsetMap);
      const effAssigned = rawAssigned + offset;
      const refTime =
        offset === 0
          ? Math.max(getPlayerBaseRegistrationTime(p), firstFourStartedAt)
          : getPlayerBaseRegistrationTime(p);
      const diffMs = now - refTime;
      const stepsFromPrev =
        diffMs >= LATE_REGISTRATION_INTERVAL_MS
          ? Math.max(1, Math.floor(diffMs / LATE_REGISTRATION_INTERVAL_MS))
          : 0;
      return { player: p, rawAssigned, offset, effAssigned, stepsFromPrev };
    });

  let progressOffset = 1;
  const distinctTiers = Array.from(new Set(predStats.map((s) => s.offset))).sort((a, b) => a - b);
  for (const tierVal of distinctTiers) {
    const tierAll = predStats.filter((s) => s.offset === tierVal);
    const tierHasStarted = tierAll.some((s) => s.rawAssigned > 0);
    const maxStepsFromTier = Math.max(0, ...tierAll.map((s) => s.stepsFromPrev));

    if (tierHasStarted) {
      const tierSameGender = newPlayerGender
        ? tierAll.filter((s) => s.player.gender === newPlayerGender && s.rawAssigned > 0)
        : [];
      const refGroup =
        tierSameGender.length > 0
          ? tierSameGender
          : tierAll.filter((s) => s.rawAssigned > 0);

      const minEff = Math.min(...refGroup.map((s) => s.effAssigned));
      const avgEff = refGroup.reduce((sum, s) => sum + s.effAssigned, 0) / refGroup.length;
      const refLevel = Math.max(minEff, Math.floor(avgEff));

      // 해당 선행 단계(tierVal)의 배정/진행이 이미 시작된 이후 30분 경과 후 등록된 선수이므로 최소 tierVal + 1 보장
      const tierProgressOffset = Math.max(
        tierVal + Math.max(1, maxStepsFromTier),
        refLevel >= 2 ? refLevel - 1 : tierVal + 1
      );
      progressOffset = Math.max(progressOffset, tierProgressOffset);
    } else if (maxStepsFromTier >= 1) {
      progressOffset = Math.max(progressOffset, tierVal + maxStepsFromTier);
    }
  }

  return Math.max(1, maxRelativeStepOffset, progressOffset);
}

function prevOffsetForStats(player: Player, relativeOffsetMap: Record<string, number>): number {
  if (player.hasRested) return 0;
  return relativeOffsetMap[player.id] ?? 0;
}

/**
 * 참가자 명단 추가/삭제/동기화 및 경기 배정/진행 상태 변경 시 전체 참가자의 지각 등록 기준 오프셋을
 * 맨처음 4명의 첫번째 배정/진행 시작 이후 20분 경과 기준 및 상대평가 기준에 맞춰 일괄 재산정하여 반환합니다.
 */
export function recalculateRelativeLateOffsets(
  players: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = []
): Player[] {
  if (players.length === 0) return players;

  const firstFourStarted = hasFirstFourStartedAssignment(players, activeMatches, queuedMatches);

  // 아직 맨처음 등록된 4명의 첫번째 배정/진행이 시작되지 않은 경우:
  // 현재까지 등록된 모든 참가자는 초기 참가자(registeredBeforeFirstAssign = true, 지각 오프셋 0, firstFourAssignedAt 초기화)로 설정
  if (!firstFourStarted) {
    return players.map((p) => {
      if (p.attendancePending || p.specialStatus === 'exited') {
        return p;
      }
      if (p.manualInterventionExempt || p.hasRested) {
        if (p.firstFourAssignedAt === undefined) return p;
        return { ...p, firstFourAssignedAt: undefined };
      }
      if (
        (p.initialAssignedOffset ?? 0) === 0 &&
        p.registeredBeforeFirstAssign === true &&
        p.firstFourAssignedAt === undefined
      ) {
        return p;
      }
      return {
        ...p,
        initialAssignedOffset: 0,
        registeredBeforeFirstAssign: true,
        firstFourAssignedAt: undefined,
      };
    });
  }

  const firstFourStartedAt =
    getFirstFourAssignmentStartTime(players, activeMatches, queuedMatches, true) ?? Date.now();

  const activeCourtIds = new Set<string>();
  activeMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });

  const rawAssignedMap: Record<string, number> = {};
  players.forEach((p) => {
    if (p.attendancePending) return;
    const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
    const inQueue = queuedMatches.filter(
      (m) =>
        !m.isSpecialMatch &&
        (m.teamA?.player1Id === p.id ||
          m.teamA?.player2Id === p.id ||
          m.teamB?.player1Id === p.id ||
          m.teamB?.player2Id === p.id)
    ).length;
    rawAssignedMap[p.id] = (p.gamesPlayed || 0) + inCourt + inQueue;
  });

  const relativeMap = computeRelativeLateOffsetMap(players, {
    hasFirstFourStarted: true,
    firstFourStartedAt,
    rawAssignedMap,
    recalculatePureSteps: true,
  });

  return players.map((p) => {
    if (p.attendancePending || p.specialStatus === 'exited') {
      return p;
    }
    if (p.manualInterventionExempt || p.hasRested) {
      if (p.firstFourAssignedAt === firstFourStartedAt) return p;
      return {
        ...p,
        firstFourAssignedAt: firstFourStartedAt,
      };
    }
    const nextOffset = relativeMap[p.id] ?? 0;
    const nextBeforeFirstAssign = nextOffset === 0;
    if (
      (p.initialAssignedOffset ?? 0) === nextOffset &&
      p.registeredBeforeFirstAssign === nextBeforeFirstAssign &&
      p.firstFourAssignedAt === firstFourStartedAt
    ) {
      return p;
    }
    return {
      ...p,
      initialAssignedOffset: nextOffset,
      registeredBeforeFirstAssign: nextBeforeFirstAssign,
      firstFourAssignedAt: firstFourStartedAt,
    };
  });
}

/**
 * 부채꼴 메뉴에서 선수에게 [휴식]이 선택되거나 해제될 때,
 * 휴식 없이 정상 참여 중인 선수들과 동일한 진행/배정 수에 도달하지 않고
 * 휴식 해제 후 격차를 메우기 위해 연속 경기에 투입되는 현상을 차단하기 위한 보정 오프셋을 산출합니다.
 */
export function computeRestReturnOffset(
  targetPlayer: Player,
  allPlayers: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = []
): number {
  const activeCourtIds = new Set<string>();
  activeMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });

  const getRawAssigned = (p: Player): number => {
    const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
    const inQueue = queuedMatches.filter(
      (m) =>
        !m.isSpecialMatch &&
        (m.teamA?.player1Id === p.id ||
          m.teamA?.player2Id === p.id ||
          m.teamB?.player1Id === p.id ||
          m.teamB?.player2Id === p.id)
    ).length;
    return (p.gamesPlayed || 0) + inCourt + inQueue;
  };

  const myRaw = getRawAssigned(targetPlayer);
  const peers = allPlayers.filter(
    (p) =>
      p.id !== targetPlayer.id &&
      p.isActive !== false &&
      !p.attendancePending &&
      !isPlayerLastMatchCompleted(p) &&
      p.specialStatus !== 'resting' &&
      p.specialStatus !== 'lesson'
  );

  if (peers.length === 0) {
    return Math.max(0, targetPlayer.initialAssignedOffset || 0);
  }

  const contEarlyPeers = peers.filter(
    (p) => !p.hasRested && !isLateRegisteredPlayer(p, allPlayers)
  );
  const sameGenderContEarly = contEarlyPeers.filter((p) => p.gender === targetPlayer.gender);
  const sameGenderPeers = peers.filter((p) => p.gender === targetPlayer.gender);

  const refGroup =
    sameGenderContEarly.length > 0
      ? sameGenderContEarly
      : contEarlyPeers.length > 0
      ? contEarlyPeers
      : sameGenderPeers.length > 0
      ? sameGenderPeers
      : peers;

  const peerRaws = refGroup.map((p) => getRawAssigned(p));
  const maxPeerRaw = Math.max(...peerRaws);

  // 휴식 중 동료 선수들과 배정/진행 격차가 전혀 발생하지 않은 경우(실수로 휴식 클릭 후 즉시 해제 등) 불필요한 오프셋 부과 방지
  if (maxPeerRaw <= myRaw) {
    return Math.max(0, targetPlayer.initialAssignedOffset || 0);
  }

  const minPeerRaw = Math.min(...peerRaws);
  const avgPeerRaw = peerRaws.reduce((sum, r) => sum + r, 0) / peerRaws.length;
  const refLevel = Math.max(minPeerRaw, Math.floor(avgPeerRaw));

  const gap = Math.max(0, refLevel - myRaw);
  const gapOffset = gap >= 2 ? gap - 1 : 1;

  return Math.max(1, targetPlayer.initialAssignedOffset || 0, gapOffset);
}

/**
 * 사용자가 임의로 선수교체, 대기열배정, 코트에배정 등으로 특정 선수의 배정/진행에 관여했을 때,
 * "동등한 진행/배정 수 도달 방지 및 연속 경기 투입 차단 기능" 때문에 해당 선수(또는 교체된 선수)의
 * 이후 배정/진행이 밀리지 않도록 오프셋 및 상태를 정밀 보정하는 헬퍼 함수.
 */
export function reconcileManualPlayerIntervention(
  allPlayers: Player[],
  intervenedPlayerIds: Iterable<string>,
  nextActiveMatches: CourtMatch[] = [],
  nextQueuedMatches: CourtMatch[] = [],
  swappedOutToBenchIds: Iterable<string> = []
): Player[] {
  const intervenedSet = new Set(Array.from(intervenedPlayerIds).filter(Boolean));
  const swappedOutSet = new Set(Array.from(swappedOutToBenchIds).filter(Boolean));
  swappedOutSet.forEach((id) => intervenedSet.add(id));

  if (intervenedSet.size === 0) return allPlayers;

  const activeCourtIds = new Set<string>();
  nextActiveMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });

  const queuedCountMap: Record<string, number> = {};
  nextQueuedMatches.forEach((m) => {
    if (m.isSpecialMatch) return;
    [m.teamA?.player1Id, m.teamA?.player2Id, m.teamB?.player1Id, m.teamB?.player2Id].forEach(
      (id) => {
        if (id) queuedCountMap[id] = (queuedCountMap[id] || 0) + 1;
      }
    );
  });

  const getRawAssigned = (p: Player): number => {
    const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
    const inQueue = queuedCountMap[p.id] || 0;
    return (p.gamesPlayed || 0) + inCourt + inQueue;
  };

  const eligibleActive = allPlayers.filter(
    (p) =>
      p.isActive &&
      !p.attendancePending &&
      p.specialStatus !== 'exited' &&
      p.specialStatus !== 'resting' &&
      p.specialStatus !== 'lesson'
  );

  return allPlayers.map((p) => {
    // 현재 휴식중·레슨중·퇴장·미출석 상태인 선수가 코트/대기열에서 벤치로 빠진 경우 수동 관여 면제(manualInterventionExempt)로 처리하지 않음
    if (
      p.attendancePending ||
      p.specialStatus === 'resting' ||
      p.specialStatus === 'lesson' ||
      p.specialStatus === 'exited' ||
      isPlayerLastMatchCompleted(p)
    ) {
      return p;
    }

    const isIntervened = intervenedSet.has(p.id);
    if (!isIntervened && !p.manualInterventionExempt) {
      return p;
    }

    const myRaw = getRawAssigned(p);
    const sameGenderPeers = eligibleActive.filter(
      (other) => other.id !== p.id && other.gender === p.gender && !swappedOutSet.has(other.id)
    );
    const allPeers = eligibleActive.filter(
      (other) => other.id !== p.id && !swappedOutSet.has(other.id)
    );
    const peerPool = sameGenderPeers.length > 0 ? sameGenderPeers : allPeers;

    let refPeerRaw = myRaw;
    if (peerPool.length > 0) {
      const sortedPeerRaws = peerPool.map((peer) => getRawAssigned(peer)).sort((a, b) => a - b);
      const q25Idx = Math.floor((sortedPeerRaws.length - 1) * 0.25);
      const q25Raw = sortedPeerRaws[q25Idx];
      const minPeerRaw = sortedPeerRaws[0];
      refPeerRaw = Math.min(q25Raw, minPeerRaw + 1);
    }

    const targetOffsetCap = Math.max(0, refPeerRaw - myRaw);
    const prevOffset = p.initialAssignedOffset || 0;

    if (!isIntervened && p.manualInterventionExempt) {
      const cappedOffset = Math.max(0, Math.min(prevOffset, targetOffsetCap));
      if (cappedOffset === prevOffset) return p;
      return {
        ...p,
        initialAssignedOffset: cappedOffset,
      };
    }

    // 수동 관여 대상 선수:
    // 1) 기존 지각/휴식 오프셋을 최소 1 차감하고, (myRaw + nextOffset)이 동료 기준치(refPeerRaw)를 절대 넘지 않도록 캡핑
    const nextOffset = Math.max(0, Math.min(Math.max(0, prevOffset - 1), targetOffsetCap));

    // 2) 코트에 투입된 선수는 연속 휴식 라운드를 0으로, 코트/대기열에서 벤치로 빠진 선수는 휴식 라운드를 최소 1 이상으로 보장하여
    //    다음 자동 배정 시 방금 경기를 마친 선수로 오인되어 순번이 밀리는 현상 방지
    let nextConsecutiveRests = p.consecutiveRestRounds || 0;
    if (activeCourtIds.has(p.id)) {
      nextConsecutiveRests = 0;
    } else if (swappedOutSet.has(p.id)) {
      nextConsecutiveRests = Math.max(1, (p.consecutiveRestRounds || 0) + 1);
    }

    return {
      ...p,
      manualInterventionExempt: true,
      initialAssignedOffset: nextOffset,
      consecutiveRestRounds: nextConsecutiveRests,
      restStartGamesPlayed: p.gamesPlayed || 0,
    };
  });
}

/**
 * 매치메이킹 우선순위 산출용 실효 배정 수(Effective Assigned Count) 계산 (다단계 상대평가 반영):
 * - 앞선 단계에 등록된 선수(offset T)가 30분 이상 늦게 등록된 후발 선수(offset > T)보다 항상 우선 배정되고 더 많은 총 게임 수를 유지하도록 보정
 * - 1번째 선수 대비 30분 지각자(offset 1), 2번째 선수 대비 30분 지각자(offset 2) 등 각 단계별 지각자가
 *   자신보다 일찍 온 모든 선행 단계 선수들과 동등한 배정/진행 수에 도달하려 하거나 연속 배정되는 현상을 엄격히 차단
 * - 단, 사용자가 선수교체·대기열배정·코트에배정 등으로 임의 관여한 선수(manualInterventionExempt)는 밀림 없이 정상 순환
 */
export function computeEffectiveAssignedMap(
  candidates: Player[],
  rawAssignedMap: Record<string, number> = {},
  recentOrActivePlayerIds: Set<string> = new Set(),
  allRosterPlayers?: Player[]
): Record<string, number> {
  const roster = allRosterPlayers && allRosterPlayers.length > 0 ? allRosterPlayers : candidates;
  const relativeOffsetMap = computeRelativeLateOffsetMap(roster, { rawAssignedMap });

  // 등록 시간 오름차순 순번 (동점 시 일찍 등록된 선수 우선 배정용 미세 가중치)
  const sortedByReg = [...roster].sort(
    (a, b) => getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b)
  );
  const regOrderMap: Record<string, number> = {};
  sortedByReg.forEach((p, idx) => {
    regOrderMap[p.id] = idx * 0.0001;
  });

  // 오프셋 단계(tier) 및 성별별 활성 선수 분류 (다단계 상대평가용)
  const eligibleRoster = roster.filter(
    (p) => isPlayerEligibleForMatchmaking(p) && !p.manualInterventionExempt
  );
  const distinctOffsets = Array.from(
    new Set(eligibleRoster.map((p) => relativeOffsetMap[p.id] ?? getPlayerEffectiveOffset(p, roster)))
  ).sort((a, b) => a - b);

  const result: Record<string, number> = {};

  candidates.forEach((p) => {
    const raw = rawAssignedMap[p.id] ?? p.gamesPlayed ?? 0;
    const offset = relativeOffsetMap[p.id] ?? getPlayerEffectiveOffset(p, roster);
    const regTieBreaker = regOrderMap[p.id] ?? 0;

    if (p.manualInterventionExempt || offset === 0) {
      // 초기 등록 선수(offset === 0) 또는 사용자가 수동으로 배정/교체에 관여한 선수:
      // 동등 도달 방지/연속 투입 차단 페널티 없이 정상 회전 보장
      const totalAssigned = raw + offset;
      const baseEff = p.tier === 'S' ? totalAssigned * 0.65 : totalAssigned;
      result[p.id] = baseEff + regTieBreaker;
    } else {
      // 맨처음 4명의 첫 배정/진행 시작 이후에 지각 등록되었거나 휴식 후 복귀한 선수 (수동 관여 없음):
      // 1) 기본 실효 배정 수 = 실제 배정 수 + 상대평가 오프셋 + 단계별 미세 가중치 (동일 실효 수에서도 앞선 단계 선수가 우선)
      let eff = raw + offset + Math.min(offset, 6) * 0.15 + regTieBreaker;

      // 2) 자신보다 앞선 모든 등록 단계(tierOffset < offset) 선수들과 상대 비교하여
      //    선행 단계 선수들과 동일한 진행/배정 수에 도달하거나 역전하는 현상을 단계별로 차단
      for (const tierOffset of distinctOffsets) {
        if (tierOffset >= offset) break;

        const tierAll = eligibleRoster.filter(
          (e) => (relativeOffsetMap[e.id] ?? getPlayerEffectiveOffset(e, roster)) === tierOffset
        );
        const tierSameGender = tierAll.filter((e) => e.gender === p.gender);
        const refPeers = tierSameGender.length > 0 ? tierSameGender : tierAll;

        if (refPeers.length > 0) {
          const peerRaws = refPeers.map((e) => rawAssignedMap[e.id] ?? e.gamesPlayed ?? 0);
          const maxTierRaw = Math.max(...peerRaws);
          const minTierRaw = Math.min(...peerRaws);
          const tierGap = Math.max(1, offset - tierOffset);

          const peersAtOrBelowNext = refPeers.filter(
            (e) => (rawAssignedMap[e.id] ?? e.gamesPlayed ?? 0) <= raw + 1
          );
          const busyPeersAtMin = peersAtOrBelowNext.filter((e) => recentOrActivePlayerIds.has(e.id));

          if (maxTierRaw > 0 && raw + 1 > maxTierRaw) {
            // 후발 선수가 선행 단계 그룹의 최고 배정 수를 초과하려는 경우 강력 지연
            eff = Math.max(eff, maxTierRaw + offset + 1.15 + regTieBreaker);
          } else if (
            maxTierRaw > 0 &&
            raw + tierGap > maxTierRaw &&
            (peersAtOrBelowNext.length >= 2 || busyPeersAtMin.length > 0)
          ) {
            // 선행 단계 그룹 대비 상대 오프셋 격차(tierGap)를 무너뜨리며 동률/추격하려는 경우 지연
            eff = Math.max(eff, maxTierRaw + tierOffset + 1.15 + regTieBreaker);
          } else if (minTierRaw === 0 && raw + 1 > minTierRaw && peersAtOrBelowNext.length >= 4) {
            // 선행 단계에 아직 1경기가 안 된 대기자가 4명 이상 남아 있을 때 지연
            eff = Math.max(eff, minTierRaw + offset + 1.15 + regTieBreaker);
          }
        }
      }

      // 3) 지각 등록 선수의 연속 게임 투입 방지:
      //    직전 경기(또는 현재 코트/웨이브)에 방금 포함된 지각 선수는 연속 배정되지 않도록 페널티 부여
      if (recentOrActivePlayerIds.has(p.id)) {
        eff += 1.5;
      }

      result[p.id] = eff;
    }
  });

  return result;
}

/**
 * 후보 4명 조합 내에 지각 등록 선수가 포함되어 있을 때,
 * 이번 경기 배정 결과로 인해 지각 등록 선수의 총 배정/진행 수가
 * 자신보다 앞선 등록 단계(맨처음 4명의 첫 배정/진행 전 그룹, 1차 지각 그룹 등) 선수의 배정/진행 수와 같아지거나 많아지는지(상대평가 역전/동률 위반) 검사하여 페널티 점수를 반환합니다.
 * 단, 사용자가 임의로 선수교체·대기열배정·코트에배정 등으로 관여한 선수(manualInterventionExempt)는 페널티에서 제외됩니다.
 */
export function getLatePlayerEqualizationPenalty(
  fourPlayers: Player[],
  allGenderOrActivePlayers: Player[],
  rawAssignedMap: Record<string, number> = {},
  _earliestTime?: number,
  recentPlayerIds?: Set<string>
): number {
  const relativeOffsetMap = computeRelativeLateOffsetMap(allGenderOrActivePlayers, {
    rawAssignedMap,
  });

  let violationCount = 0;
  const fourIds = new Set(fourPlayers.map((p) => p.id));

  const eligiblePool = allGenderOrActivePlayers.filter(
    (e) => isPlayerEligibleForMatchmaking(e) && !e.manualInterventionExempt
  );
  const distinctTiers = Array.from(
    new Set(
      eligiblePool.map(
        (e) => relativeOffsetMap[e.id] ?? getPlayerEffectiveOffset(e, allGenderOrActivePlayers)
      )
    )
  ).sort((a, b) => a - b);

  for (const p of fourPlayers) {
    if (p.manualInterventionExempt) continue;
    const pOffset =
      relativeOffsetMap[p.id] ?? getPlayerEffectiveOffset(p, allGenderOrActivePlayers);
    if (pOffset <= 0 && !isLateRegisteredPlayer(p, allGenderOrActivePlayers)) continue;

    // 직전 경기/웨이브에 방금 투입되었거나 방금 코트 경기를 마친 지각/휴식복귀 선수의 연속 경기 배정 차단
    if (recentPlayerIds && recentPlayerIds.has(p.id)) {
      violationCount += 2;
    }

    const pCurRaw = rawAssignedMap[p.id] ?? p.gamesPlayed ?? 0;
    const pNewRaw = pCurRaw + 1;

    // 자신보다 앞선 모든 오프셋 단계(tierOffset < pOffset)의 활성 선수들과 다단계 상대 비교
    for (const tierOffset of distinctTiers) {
      if (tierOffset >= pOffset) break;

      const sameGenderTierPeers = eligiblePool.filter(
        (e) =>
          e.gender === p.gender &&
          !e.hasRested &&
          (relativeOffsetMap[e.id] ?? getPlayerEffectiveOffset(e, allGenderOrActivePlayers)) ===
            tierOffset
      );
      const targetTierPeers =
        sameGenderTierPeers.length > 0
          ? sameGenderTierPeers
          : eligiblePool.filter(
              (e) =>
                !e.hasRested &&
                (relativeOffsetMap[e.id] ??
                  getPlayerEffectiveOffset(e, allGenderOrActivePlayers)) === tierOffset
            );

      if (targetTierPeers.length > 0) {
        const tierNewRaws = targetTierPeers.map(
          (e) => (rawAssignedMap[e.id] ?? e.gamesPlayed ?? 0) + (fourIds.has(e.id) ? 1 : 0)
        );
        const maxTierNewRaw = Math.max(...tierNewRaws);
        const tierGap = Math.max(1, pOffset - tierOffset);

        // 1) 앞선 단계(tierOffset) 선수 그룹 대비 상대 오프셋 격차(tierGap)를 무너뜨리며 같아지거나 역전하는 경우 위반
        if (pNewRaw + tierGap - 1 >= maxTierNewRaw) {
          violationCount += 2;
        }

        // 2) 이번 매치 밖에서 대기 중인 앞선 단계 선수들 중 아직 pCurRaw 이하인 가용 선수가 남아 있는데
        //    후발 단계 선수가 먼저 앞서 나가려는 경우 위반
        const unpickedAvailableTierBehind = targetTierPeers.filter((e) => {
          if (fourIds.has(e.id)) return false;
          if (recentPlayerIds && recentPlayerIds.has(e.id)) return false;
          const eCurRaw = rawAssignedMap[e.id] ?? e.gamesPlayed ?? 0;
          return eCurRaw <= pCurRaw;
        });

        if (unpickedAvailableTierBehind.length >= 2) {
          violationCount += unpickedAvailableTierBehind.length;
        }
      }
    }
  }

  return violationCount * 250000;
}

/**
 * Fisher-Yates array shuffle with random seed
 */
export function shuffleArray<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Generate a unique ID
 */
export function generateId(): string {
  return Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
}

/**
 * 두 선수가 클럽 지정 파트너(상호 또는 단방향)인지 확인
 */
export function areDesignatedPartners(p1?: Player | null, p2?: Player | null): boolean {
  if (!p1 || !p2 || p1.id === p2.id) return false;
  return Boolean(
    (p1.partnerId && p1.partnerId === p2.id) ||
      (p2.partnerId && p2.partnerId === p1.id)
  );
}

const SAME_COURT_EXCLUSION_PENALTY = 100_000_000;

/**
 * 4명(또는 후보 그룹) 내에 지정 파트너 쌍이 함께 포함되어 있는지 계산하여
 * 같은 코트 배정 보너스 점수(양수 값)를 반환합니다.
 * 반대로 매칭 제외(서로 같은 코트 배정 금지) 쌍이 포함된 경우 절대 배제 페널티를 차감합니다.
 */
export function getSameCourtPartnerBonus(players: Player[]): number {
  let pairCount = 0;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      if (areDesignatedPartners(players[i], players[j])) {
        pairCount++;
      }
    }
  }
  const excludedCount = countExcludedPairsInGroup(players);
  return pairCount * 40000 - excludedCount * SAME_COURT_EXCLUSION_PENALTY;
}

/**
 * 4명의 선수를 성비와 옵션에 맞게 남복/여복/혼복으로 팀 편성하여 CourtMatch 객체로 재구성
 */
function rebalanceFourPlayersIntoMatch(
  four: Player[],
  template: CourtMatch,
  options: MatchOptions
): CourtMatch {
  const males = four.filter((p) => p.gender === 'M');
  const females = four.filter((p) => p.gender === 'F');
  let title = template.title || '경기';
  let teamA: [Player, Player];
  let teamB: [Player, Player];

  if (males.length === 4) {
    title = '남복';
    const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], options.avoidDuplicatePartners, options.mode);
    teamA = bal.teamA;
    teamB = bal.teamB;
  } else if (females.length === 4) {
    title = '여복';
    const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], options.avoidDuplicatePartners, options.mode);
    teamA = bal.teamA;
    teamB = bal.teamB;
  } else if (males.length === 2 && females.length === 2) {
    title = '혼복';
    const bal = balanceMixedDoublesFour(males[0], males[1], females[0], females[1], options.avoidDuplicatePartners, options.mode);
    teamA = bal.teamA;
    teamB = bal.teamB;
  } else if (males.length === 3 && females.length === 1) {
    title = '혼복(3:1)';
    const bal = balanceThreeAndOne(females[0], [males[0], males[1], males[2]], options.avoidDuplicatePartners, options.mode);
    teamA = bal.teamA;
    teamB = bal.teamB;
  } else if (females.length === 3 && males.length === 1) {
    title = '혼복(3:1)';
    const bal = balanceThreeAndOne(males[0], [females[0], females[1], females[2]], options.avoidDuplicatePartners, options.mode);
    teamA = bal.teamA;
    teamB = bal.teamB;
  } else {
    title = '복식';
    const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], options.avoidDuplicatePartners, options.mode);
    teamA = bal.teamA;
    teamB = bal.teamB;
  }

  return {
    ...template,
    title,
    teamA: { ...template.teamA, player1Id: teamA[0].id, player2Id: teamA[1].id },
    teamB: { ...template.teamB, player1Id: teamB[0].id, player2Id: teamB[1].id },
  };
}

function isValidGenderCompositionForOptions(
  four: Player[],
  options: MatchOptions,
  requiredType?: 'MD' | 'WD' | 'XD'
): boolean {
  if (four.length !== 4) return false;
  const mCount = four.filter((p) => p.gender === 'M').length;
  const fCount = four.filter((p) => p.gender === 'F').length;
  if (requiredType === 'MD') return mCount === 4;
  if (requiredType === 'WD') return fCount === 4;
  if (requiredType === 'XD') {
    if (mCount === 2 && fCount === 2) return true;
    return options.mode === 'random' && mCount >= 1 && fCount >= 1;
  }
  const gp = getEffectiveGenderPriority(options);
  if (gp === 'same_gender_first') return mCount === 4 || fCount === 4;
  if (gp === 'mixed_first') return mCount === 2 && fCount === 2;
  if (mCount === 4 || fCount === 4 || (mCount === 2 && fCount === 2)) return true;
  return options.mode === 'random' && mCount >= 1 && fCount >= 1;
}

/**
 * 우선순위 정렬된 후보 풀에서 매칭 제외 충돌이 전혀 없는(0쌍) 최적의 4인 조합 탐색
 */
function findConflictFreeFourFromPool(
  pool: Player[],
  options: MatchOptions,
  requiredType?: 'MD' | 'WD' | 'XD',
  lockedPlayers: Player[] = []
): Player[] | null {
  if (hasExcludedPairInGroup(lockedPlayers)) return null;
  const lockedIds = new Set(lockedPlayers.map((p) => p.id));
  const compatiblePool = pool.filter(
    (p) =>
      !lockedIds.has(p.id) &&
      !lockedPlayers.some((lp) => arePlayersExcludedFromSameCourt(lp, p))
  );
  const needed = 4 - lockedPlayers.length;
  if (needed <= 0) {
    const four = lockedPlayers.slice(0, 4);
    return isValidGenderCompositionForOptions(four, options, requiredType) ? four : null;
  }
  if (compatiblePool.length < needed) return null;

  const scoreFour = (four: Player[], idxSum: number): number => {
    const males = four.filter((p) => p.gender === 'M');
    const females = four.filter((p) => p.gender === 'F');
    let diff = 0;
    let penalty = 0;
    if (males.length === 2 && females.length === 2) {
      const bal = balanceMixedDoublesFour(males[0], males[1], females[0], females[1], options.avoidDuplicatePartners, options.mode);
      const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
      const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
      diff = Math.abs(sA - sB);
      penalty =
        getPairPenalty(bal.teamA[0], bal.teamA[1], options.avoidDuplicatePartners) +
        getPairPenalty(bal.teamB[0], bal.teamB[1], options.avoidDuplicatePartners) +
        getOpponentPenalty(bal.teamA, bal.teamB, options.avoidDuplicatePartners) +
        getMatchOverlapPenalty(four, options.avoidDuplicatePartners);
    } else {
      const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], options.avoidDuplicatePartners, options.mode);
      const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
      const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
      diff = Math.abs(sA - sB);
      penalty =
        getPairPenalty(bal.teamA[0], bal.teamA[1], options.avoidDuplicatePartners) +
        getPairPenalty(bal.teamB[0], bal.teamB[1], options.avoidDuplicatePartners) +
        getOpponentPenalty(bal.teamA, bal.teamB, options.avoidDuplicatePartners) +
        getMatchOverlapPenalty(four, options.avoidDuplicatePartners);
    }
    const spreadPen = options.mode === 'skill_first' ? getSkillFirstTierPenalty(four) : 0;
    return idxSum * 1500 + spreadPen + diff * 1000 + penalty - getSameCourtPartnerBonus(four);
  };

  // 상위 후보(최대 18명) 내 조합 정밀 탐색
  const searchPool = compatiblePool.slice(0, Math.min(18, compatiblePool.length));
  let bestFour: Player[] | null = null;
  let bestScore = Infinity;

  const dfs = (startIdx: number, chosen: Player[], idxSum: number) => {
    if (chosen.length === needed) {
      const four = [...lockedPlayers, ...chosen];
      if (!isValidGenderCompositionForOptions(four, options, requiredType)) return;
      const sc = scoreFour(four, idxSum);
      if (sc < bestScore) {
        bestScore = sc;
        bestFour = four;
      }
      return;
    }
    for (let i = startIdx; i < searchPool.length; i++) {
      const cand = searchPool[i];
      if (chosen.some((c) => arePlayersExcludedFromSameCourt(c, cand))) continue;
      chosen.push(cand);
      dfs(i + 1, chosen, idxSum + i);
      chosen.pop();
    }
  };
  dfs(0, [], 0);
  if (bestFour) return bestFour;

  // 상위 18명 내에서 못 찾은 경우 전체 풀에서 탐욕(backtracking) 탐색
  const fullDfs = (startIdx: number, chosen: Player[]): Player[] | null => {
    if (chosen.length === needed) {
      const four = [...lockedPlayers, ...chosen];
      return isValidGenderCompositionForOptions(four, options, requiredType) ? four : null;
    }
    for (let i = startIdx; i < compatiblePool.length; i++) {
      const cand = compatiblePool[i];
      if (chosen.some((c) => arePlayersExcludedFromSameCourt(c, cand))) continue;
      chosen.push(cand);
      const found = fullDfs(i + 1, chosen);
      if (found) return found;
      chosen.pop();
    }
    return null;
  };
  return fullDfs(0, []);
}

/**
 * 단일 경기에 매칭 제외 충돌이 발생한 경우, 후보 풀에서 충돌 없는 조합으로 자동 복구(없으면 null 반환)
 */
function enforceMatchExclusionOnSingleMatch(
  match: CourtMatch,
  candidatePool: Player[],
  options: MatchOptions,
  requiredType?: 'MD' | 'WD' | 'XD'
): CourtMatch | null {
  const playerMap = new Map<string, Player>();
  candidatePool.forEach((p) => playerMap.set(p.id, p));
  const ids = [match.teamA.player1Id, match.teamA.player2Id, match.teamB.player1Id, match.teamB.player2Id];
  const four = ids.map((id) => playerMap.get(id)).filter((p): p is Player => Boolean(p));
  if (four.length < 4 || !hasExcludedPairInGroup(four)) {
    return match;
  }

  // 1단계: 기존 3명을 유지하고 충돌 선수 1명만 비충돌 후보로 교체 시도 (동성 우선 -> 허용 성별)
  const inMatchIds = new Set(ids);
  const outsidePool = candidatePool.filter((p) => !inMatchIds.has(p.id));
  for (let dropIdx = 3; dropIdx >= 0; dropIdx--) {
    const kept = four.filter((_, idx) => idx !== dropIdx);
    if (hasExcludedPairInGroup(kept)) continue;
    const dropped = four[dropIdx];
    const sameGenderFirst = [
      ...outsidePool.filter((c) => c.gender === dropped.gender),
      ...outsidePool.filter((c) => c.gender !== dropped.gender),
    ];
    for (const replacement of sameGenderFirst) {
      const nextFour = [...kept, replacement];
      if (
        !hasExcludedPairInGroup(nextFour) &&
        isValidGenderCompositionForOptions(nextFour, options, requiredType)
      ) {
        return rebalanceFourPlayersIntoMatch(nextFour, match, options);
      }
    }
  }

  // 2단계: 전체 후보 풀에서 매칭 제외 충돌이 없는 4인 조합 재탐색
  const repairedFour = findConflictFreeFourFromPool(candidatePool, options, requiredType);
  if (!repairedFour) return null;
  return rebalanceFourPlayersIntoMatch(repairedFour, match, options);
}

/**
 * 여러 경기가 동시에 생성된 배치에서 매칭 제외 충돌이 있는 경기를
 * 1) 다른 경기와 교차 스왑, 2) 미배정 후보 풀 교체, 3) 불가 시 해당 경기 제외 순으로 100% 해소
 */
function enforceMatchExclusionOnMatchBatch(
  matches: CourtMatch[],
  allCandidates: Player[],
  options: MatchOptions
): CourtMatch[] {
  if (!matches || matches.length === 0) return matches;

  const playerMap = new Map<string, Player>();
  allCandidates.forEach((p) => playerMap.set(p.id, p));

  const getMatchPlayers = (m: CourtMatch): Player[] =>
    [m.teamA.player1Id, m.teamA.player2Id, m.teamB.player1Id, m.teamB.player2Id]
      .map((id) => playerMap.get(id))
      .filter((p): p is Player => Boolean(p));

  const hasAnyConflict = matches.some((m) => hasExcludedPairInGroup(getMatchPlayers(m)));
  if (!hasAnyConflict) return matches;

  const working = matches.map((m) => ({
    template: m,
    players: getMatchPlayers(m),
  }));

  // Step A: 서로 다른 경기 간 선수 1:1 교차 스왑으로 충돌 해소 (성비/옵션 유지)
  for (let pass = 0; pass < 12; pass++) {
    let improved = false;
    for (let i = 0; i < working.length; i++) {
      const curConflicts = countExcludedPairsInGroup(working[i].players);
      if (curConflicts === 0) continue;

      let bestSwap: {
        j: number;
        pi: number;
        pj: number;
        gain: number;
        sameGender: boolean;
      } | null = null;

      for (let j = 0; j < working.length; j++) {
        if (i === j) continue;
        const otherConflicts = countExcludedPairsInGroup(working[j].players);
        for (let pi = 0; pi < working[i].players.length; pi++) {
          const pI = working[i].players[pi];
          for (let pj = 0; pj < working[j].players.length; pj++) {
            const pJ = working[j].players[pj];
            // 동일 선수가 한 경기에 중복 들어가는 것 방지
            if (working[i].players.some((p) => p.id === pJ.id)) continue;
            if (working[j].players.some((p) => p.id === pI.id)) continue;

            const nextI = working[i].players.map((p, idx) => (idx === pi ? pJ : p));
            const nextJ = working[j].players.map((p, idx) => (idx === pj ? pI : p));
            if (
              !isValidGenderCompositionForOptions(nextI, options) ||
              !isValidGenderCompositionForOptions(nextJ, options)
            ) {
              continue;
            }
            const nextConflicts =
              countExcludedPairsInGroup(nextI) + countExcludedPairsInGroup(nextJ);
            const prevConflicts = curConflicts + otherConflicts;
            const gain = prevConflicts - nextConflicts;
            if (gain > 0) {
              const sameGender = pI.gender === pJ.gender;
              if (
                !bestSwap ||
                gain > bestSwap.gain ||
                (gain === bestSwap.gain && sameGender && !bestSwap.sameGender)
              ) {
                bestSwap = { j, pi, pj, gain, sameGender };
              }
            }
          }
        }
      }

      if (bestSwap) {
        const tmp = working[i].players[bestSwap.pi];
        working[i].players[bestSwap.pi] = working[bestSwap.j].players[bestSwap.pj];
        working[bestSwap.j].players[bestSwap.pj] = tmp;
        improved = true;
      }
    }
    if (!improved) break;
  }

  // Step A2: 1:1 스왑으로 해소되지 않은 경우 2:2 교차 스왑 시도 (예: 남복+여복 → 혼복+혼복으로 전환해 충돌 해소)
  for (let pass = 0; pass < 8; pass++) {
    let improved = false;
    for (let i = 0; i < working.length; i++) {
      const curConflicts = countExcludedPairsInGroup(working[i].players);
      if (curConflicts === 0) continue;

      let bestPairSwap: {
        j: number;
        iIdx: [number, number];
        jIdx: [number, number];
        gain: number;
      } | null = null;

      for (let j = 0; j < working.length; j++) {
        if (i === j) continue;
        const otherConflicts = countExcludedPairsInGroup(working[j].players);
        const listI = working[i].players;
        const listJ = working[j].players;
        if (listI.length !== 4 || listJ.length !== 4) continue;

        for (let a1 = 0; a1 < 4; a1++) {
          for (let a2 = a1 + 1; a2 < 4; a2++) {
            for (let b1 = 0; b1 < 4; b1++) {
              for (let b2 = b1 + 1; b2 < 4; b2++) {
                const nextI = listI.map((p, idx) =>
                  idx === a1 ? listJ[b1] : idx === a2 ? listJ[b2] : p
                );
                const nextJ = listJ.map((p, idx) =>
                  idx === b1 ? listI[a1] : idx === b2 ? listI[a2] : p
                );

                // 한 경기 내 동일 선수 중복 방지
                if (new Set(nextI.map((p) => p.id)).size !== 4) continue;
                if (new Set(nextJ.map((p) => p.id)).size !== 4) continue;

                if (
                  !isValidGenderCompositionForOptions(nextI, options) ||
                  !isValidGenderCompositionForOptions(nextJ, options)
                ) {
                  continue;
                }

                const nextConflicts =
                  countExcludedPairsInGroup(nextI) + countExcludedPairsInGroup(nextJ);
                const gain = curConflicts + otherConflicts - nextConflicts;
                if (gain > 0 && (!bestPairSwap || gain > bestPairSwap.gain)) {
                  bestPairSwap = { j, iIdx: [a1, a2], jIdx: [b1, b2], gain };
                }
              }
            }
          }
        }
      }

      if (bestPairSwap) {
        const { j, iIdx, jIdx } = bestPairSwap;
        const tmp1 = working[i].players[iIdx[0]];
        const tmp2 = working[i].players[iIdx[1]];
        working[i].players[iIdx[0]] = working[j].players[jIdx[0]];
        working[i].players[iIdx[1]] = working[j].players[jIdx[1]];
        working[j].players[jIdx[0]] = tmp1;
        working[j].players[jIdx[1]] = tmp2;
        improved = true;
      }
    }
    if (!improved) break;
  }

  // Step B: 여전히 충돌이 남은 경기는 미배정 후보 풀(대기열 배치인 경우 전체 풀 포함)에서 교체/재구성 시도
  const isSimultaneousCourts = matches.some((m) => m.courtNumber > 0);
  const usedIds = new Set<string>();
  working.forEach((w) => {
    if (!hasExcludedPairInGroup(w.players)) {
      w.players.forEach((p) => usedIds.add(p.id));
    }
  });

  const finalMatches: CourtMatch[] = [];
  for (const w of working) {
    if (!hasExcludedPairInGroup(w.players)) {
      finalMatches.push(rebalanceFourPlayersIntoMatch(w.players, w.template, options));
      continue;
    }

    const unusedPool = allCandidates.filter((p) => !usedIds.has(p.id));
    const repairPool = isSimultaneousCourts
      ? unusedPool
      : unusedPool.length >= 4
      ? unusedPool
      : allCandidates;

    if (repairPool.length >= 4) {
      const repairedFromPool = enforceMatchExclusionOnSingleMatch(
        rebalanceFourPlayersIntoMatch(w.players, w.template, options),
        repairPool,
        options
      );
      if (repairedFromPool) {
        const repairedPlayers = getMatchPlayers(repairedFromPool);
        if (repairedPlayers.length === 4 && !hasExcludedPairInGroup(repairedPlayers)) {
          repairedPlayers.forEach((p) => usedIds.add(p.id));
          finalMatches.push(repairedFromPool);
        }
      }
    }
  }

  return finalMatches;
}

/**
 * Evaluates pairing penalty based on partner and opponent history.
 * When avoidDuplicatePartners is enabled, enforces strict penalties to avoid repeated partnerships.
 */
export function getPairPenalty(
  p1: Player,
  p2: Player,
  avoidDuplicatePartners: boolean
): number {
  if (!p1 || !p2 || p1.id === p2.id) return 0;
  // 클럽 파트너로 지정된 경우: 같은 팀 및 같은 코트 우선 배정을 위해 강력한 보너스 부여 (기존 -50000에서 30% 상향된 -65000)
  if (areDesignatedPartners(p1, p2)) {
    return -65000;
  }
  if (!avoidDuplicatePartners) return 0;

  const count1 = p1.partnerHistory?.[p2.id] || 0;
  const count2 = p2.partnerHistory?.[p1.id] || 0;
  const timesPartnered = Math.max(count1, count2);

  let penalty = 0;
  if (timesPartnered > 0) {
    // 이미 파트너를 했던 횟수당 강력한 페널티 부여 (급수 차이 1000~5000점을 압도하여 다른 조합 우선 선택)
    penalty += 50000 + (timesPartnered - 1) * 30000;
  }
  // 직전 배정 경기 파트너인 경우 절대적으로 중복 배제하기 위한 최고 강도 가산 페널티
  if (
    (p1.lastPartnerId && p1.lastPartnerId === p2.id) ||
    (p2.lastPartnerId && p2.lastPartnerId === p1.id)
  ) {
    penalty += 110000;
  }
  return penalty;
}

/**
 * Evaluates opponent duplication penalty between two teams (teamA vs teamB).
 * When avoidDuplicatePartners ("이전 배정 경기와 중복 방지") is enabled, penalizes repeating the same
 * opponent matchups and especially repeating the exact 2v2 matchup from the immediately preceding assigned match.
 */
export function getOpponentPenalty(
  teamA: [Player, Player],
  teamB: [Player, Player],
  avoidDuplicatePartners: boolean
): number {
  if (!avoidDuplicatePartners) return 0;

  let penalty = 0;
  let lastOpponentPairCount = 0;

  for (const a of teamA) {
    for (const b of teamB) {
      if (!a || !b || a.id === b.id) continue;
      const opp1 = a.opponentHistory?.[b.id] || 0;
      const opp2 = b.opponentHistory?.[a.id] || 0;
      const timesOpposed = Math.max(opp1, opp2);
      if (timesOpposed > 0) {
        penalty += 12000 + (timesOpposed - 1) * 8000;
      }

      const wasLastOpponent =
        (a.lastOpponentIds && a.lastOpponentIds.includes(b.id)) ||
        (b.lastOpponentIds && b.lastOpponentIds.includes(a.id));
      if (wasLastOpponent) {
        lastOpponentPairCount++;
        penalty += 30000;
      }
    }
  }

  // 직전 배정 경기와 상대팀 대진(2:2 매치업)까지 완전히 동일한 경우 추가 강력 페널티 부여
  if (lastOpponentPairCount >= 4) {
    penalty += 90000;
  } else if (lastOpponentPairCount >= 2) {
    penalty += 35000;
  }

  return penalty;
}

/**
 * Evaluates 4-player (or N-player) match composition overlap with previously assigned matches.
 * When avoidDuplicatePartners ("이전 배정 경기와 중복 방지") is enabled, penalizes selecting players
 * who were already assigned together in the immediately preceding match (as partner or opponent)
 * or have repeatedly been assigned to the same match.
 */
export function getMatchOverlapPenalty(
  players: Player[],
  avoidDuplicatePartners: boolean
): number {
  if (!avoidDuplicatePartners || players.length < 2) return 0;

  let penalty = 0;
  let lastMatchTogetherPairs = 0;

  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i];
      const b = players[j];
      if (!a || !b || a.id === b.id) continue;
      // 클럽 지정 파트너는 같은 경기에 배정되어야 하므로 중복 페널티에서 제외
      if (areDesignatedPartners(a, b)) continue;

      const wasLastPartner =
        (a.lastPartnerId && a.lastPartnerId === b.id) ||
        (b.lastPartnerId && b.lastPartnerId === a.id);
      const wasLastOpponent =
        Boolean(a.lastOpponentIds && a.lastOpponentIds.includes(b.id)) ||
        Boolean(b.lastOpponentIds && b.lastOpponentIds.includes(a.id));

      if (wasLastPartner || wasLastOpponent) {
        lastMatchTogetherPairs++;
        penalty += wasLastPartner ? 55000 : 38000;
      }

      const timesPartnered = Math.max(
        a.partnerHistory?.[b.id] || 0,
        b.partnerHistory?.[a.id] || 0
      );
      const timesOpposed = Math.max(
        a.opponentHistory?.[b.id] || 0,
        b.opponentHistory?.[a.id] || 0
      );

      if (timesPartnered > 0) {
        penalty += timesPartnered * 16000;
      }
      if (timesOpposed > 0) {
        penalty += timesOpposed * 10000;
      }
    }
  }

  // 직전 배정 경기의 4명 중 3명 이상(쌍 3개 이상) 또는 4명 전원(쌍 5~6개)이 다시 한 경기에 묶이는 것을 강력 방지
  if (lastMatchTogetherPairs >= 5) {
    penalty += 350000;
  } else if (lastMatchTogetherPairs >= 3) {
    penalty += 150000;
  }

  return penalty;
}

/**
 * Updates in-memory partnerHistory, lastPartnerId, opponentHistory, and lastOpponentIds
 * for the 4 players assigned to a newly generated match within a batch loop.
 */
export function updateInMemoryMatchHistory(
  playersList: Player[],
  teamA: [Player, Player],
  teamB: [Player, Player]
): void {
  const tA0 = playersList.find((p) => p.id === teamA[0]?.id);
  const tA1 = playersList.find((p) => p.id === teamA[1]?.id);
  const tB0 = playersList.find((p) => p.id === teamB[0]?.id);
  const tB1 = playersList.find((p) => p.id === teamB[1]?.id);

  const teamBOppIds = [teamB[0]?.id, teamB[1]?.id].filter(Boolean);
  const teamAOppIds = [teamA[0]?.id, teamA[1]?.id].filter(Boolean);

  if (tA0 && tA1) {
    tA0.lastPartnerId = tA1.id;
    tA1.lastPartnerId = tA0.id;
    tA0.partnerHistory = {
      ...(tA0.partnerHistory || {}),
      [tA1.id]: ((tA0.partnerHistory || {})[tA1.id] || 0) + 1,
    };
    tA1.partnerHistory = {
      ...(tA1.partnerHistory || {}),
      [tA0.id]: ((tA1.partnerHistory || {})[tA0.id] || 0) + 1,
    };
  }
  if (tB0 && tB1) {
    tB0.lastPartnerId = tB1.id;
    tB1.lastPartnerId = tB0.id;
    tB0.partnerHistory = {
      ...(tB0.partnerHistory || {}),
      [tB1.id]: ((tB0.partnerHistory || {})[tB1.id] || 0) + 1,
    };
    tB1.partnerHistory = {
      ...(tB1.partnerHistory || {}),
      [tB0.id]: ((tB1.partnerHistory || {})[tB0.id] || 0) + 1,
    };
  }

  [tA0, tA1].forEach((pA) => {
    if (!pA) return;
    pA.lastOpponentIds = [...teamBOppIds];
    const nextOpp = { ...(pA.opponentHistory || {}) };
    teamBOppIds.forEach((bId) => {
      nextOpp[bId] = (nextOpp[bId] || 0) + 1;
    });
    pA.opponentHistory = nextOpp;
  });

  [tB0, tB1].forEach((pB) => {
    if (!pB) return;
    pB.lastOpponentIds = [...teamAOppIds];
    const nextOpp = { ...(pB.opponentHistory || {}) };
    teamAOppIds.forEach((aId) => {
      nextOpp[aId] = (nextOpp[aId] || 0) + 1;
    });
    pB.opponentHistory = nextOpp;
  });
}

/**
 * 대진 기록(roundHistory)으로부터 모든 참가 선수의 파트너 횟수, 직전 파트너, 상대 횟수, 직전 상대 계산
 */
export function computePartnerHistoryFromHistory(
  roundHistory: MatchRound[]
): Record<
  string,
  {
    partnerHistory: Record<string, number>;
    lastPartnerId?: string;
    opponentHistory: Record<string, number>;
    lastOpponentIds?: string[];
  }
> {
  const result: Record<
    string,
    {
      partnerHistory: Record<string, number>;
      lastPartnerId?: string;
      opponentHistory: Record<string, number>;
      lastOpponentIds?: string[];
    }
  > = {};

  const ensure = (id: string) => {
    if (!result[id]) {
      result[id] = {
        partnerHistory: {},
        lastPartnerId: undefined,
        opponentHistory: {},
        lastOpponentIds: undefined,
      };
    }
    return result[id];
  };

  const sortedRounds = [...roundHistory].sort((a, b) => a.roundNumber - b.roundNumber);
  sortedRounds.forEach((r) => {
    const sortedMatches = [...r.matches].sort(
      (a, b) => (a.completedAt || a.startedAt || 0) - (b.completedAt || b.startedAt || 0)
    );
    sortedMatches.forEach((m) => {
      const pA1 = m.teamA?.player1Id;
      const pA2 = m.teamA?.player2Id;
      const pB1 = m.teamB?.player1Id;
      const pB2 = m.teamB?.player2Id;

      if (pA1 && pA2) {
        const d1 = ensure(pA1);
        const d2 = ensure(pA2);
        d1.partnerHistory[pA2] = (d1.partnerHistory[pA2] || 0) + 1;
        d2.partnerHistory[pA1] = (d2.partnerHistory[pA1] || 0) + 1;
        d1.lastPartnerId = pA2;
        d2.lastPartnerId = pA1;
      }
      if (pB1 && pB2) {
        const d1 = ensure(pB1);
        const d2 = ensure(pB2);
        d1.partnerHistory[pB2] = (d1.partnerHistory[pB2] || 0) + 1;
        d2.partnerHistory[pB1] = (d2.partnerHistory[pB1] || 0) + 1;
        d1.lastPartnerId = pB2;
        d2.lastPartnerId = pB1;
      }

      // Opponents
      const teamA = [pA1, pA2].filter(Boolean);
      const teamB = [pB1, pB2].filter(Boolean);
      teamA.forEach((aId) => {
        const data = ensure(aId);
        data.lastOpponentIds = [...teamB];
        teamB.forEach((bId) => {
          data.opponentHistory[bId] = (data.opponentHistory[bId] || 0) + 1;
        });
      });
      teamB.forEach((bId) => {
        const data = ensure(bId);
        data.lastOpponentIds = [...teamA];
        teamA.forEach((aId) => {
          data.opponentHistory[aId] = (data.opponentHistory[aId] || 0) + 1;
        });
      });
    });
  });

  return result;
}

/**
 * 파트너로 지정된 두 선수가 같은 경기(4명 조)에 들어갈 수 있도록 인접하게 묶어주는 헬퍼
 */
export function clusterPartners(players: Player[]): Player[] {
  const result: Player[] = [];
  const added = new Set<string>();

  for (const p of players) {
    if (added.has(p.id)) continue;
    result.push(p);
    added.add(p.id);

    const partner = players.find((x) => !added.has(x.id) && areDesignatedPartners(p, x));
    if (partner) {
      result.push(partner);
      added.add(partner.id);
    }
  }

  return result;
}

/**
 * 상위 필요 인원(neededCount) 안에 파트너 둘 중 한 명이 포함될 경우 다른 한 명도 함께 우선 선발
 */
export function prioritizePartnersForSelection(
  candidates: Player[],
  neededCount: number,
  effectiveAssignedMap?: Record<string, number>
): Player[] {
  if (candidates.length <= neededCount) return clusterPartners([...candidates]);

  const relativeOffsetMap = computeRelativeLateOffsetMap(candidates);
  const result = [...candidates];
  const inTop = new Set(result.slice(0, neededCount).map((p) => p.id));

  for (let i = 0; i < neededCount; i++) {
    const p = result[i];
    const hasPartnerInTop = result
      .slice(0, neededCount)
      .some((other) => areDesignatedPartners(p, other));
    if (hasPartnerInTop) continue;

    const partnerIdx = result.findIndex(
      (x, idx) => idx >= neededCount && areDesignatedPartners(p, x)
    );
    if (partnerIdx !== -1) {
      const candPartner = result[partnerIdx];
      const slotPlayer = result[neededCount - 1];
      const candOffset = relativeOffsetMap[candPartner.id] ?? getPlayerEffectiveOffset(candPartner, candidates);
      const slotOffset = relativeOffsetMap[slotPlayer.id] ?? getPlayerEffectiveOffset(slotPlayer, candidates);
      // 후발 지각 등록 파트너가 자신보다 앞선 등록 단계 선수를 밀어내고 선발군으로 올라오는 현상 방지
      if (!candPartner.manualInterventionExempt && candOffset > slotOffset) {
        continue;
      }
      if (effectiveAssignedMap) {
        const candEff = effectiveAssignedMap[candPartner.id] ?? 0;
        const slotEff = effectiveAssignedMap[slotPlayer.id] ?? 0;
        if (candEff - slotEff >= 1.0 && candOffset > 0) {
          continue;
        }
      }

      // neededCount 내의 뒤쪽 비파트너 슬롯과 교체하여 파트너가 함께 선발군에 포함되도록 보장
      let replaceIdx = neededCount - 1;
      while (
        replaceIdx > i + 1 &&
        result
          .slice(0, neededCount)
          .some((other) => other.id !== result[replaceIdx].id && areDesignatedPartners(result[replaceIdx], other))
      ) {
        replaceIdx--;
      }
      const [partnerPlayer] = result.splice(partnerIdx, 1);
      result.splice(replaceIdx, 0, partnerPlayer);
      inTop.add(partnerPlayer.id);
    }
  }

  return clusterPartners(result);
}


/**
 * Optimally balance 4 players into 2 doubles teams.
 * In 'balanced' mode: minimizes tier difference (급수 밸런스 우선) while avoiding duplicate partners.
 * In 'random' mode: forms pairs completely randomly among non-duplicate pairings (급수 차이에 구애받지 않고 무작위 추첨).
 */
export function balanceDoublesFour(
  p0: Player,
  p1: Player,
  p2: Player,
  p3: Player,
  avoidDuplicatePartners: boolean,
  mode: MatchmakingMode = 'balanced'
): { teamA: [Player, Player]; teamB: [Player, Player] } {
  const configs = [
    { teamA: [p0, p1] as [Player, Player], teamB: [p2, p3] as [Player, Player] },
    { teamA: [p0, p2] as [Player, Player], teamB: [p1, p3] as [Player, Player] },
    { teamA: [p0, p3] as [Player, Player], teamB: [p1, p2] as [Player, Player] },
  ];

  if (mode === 'random') {
    // 완전 랜덤: 급수 차이(tierDiff)에 구애받지 않고 무작위로 팀을 구성
    // 단, 지정 파트너가 있거나 avoidDuplicatePartners(이전 배정 경기와 중복 방지)가 켜져 있다면 페널티가 가장 낮은 조합 우선 선택
    const scoredConfigs = configs.map((cfg) => {
      const penalty =
        getPairPenalty(cfg.teamA[0], cfg.teamA[1], avoidDuplicatePartners) +
        getPairPenalty(cfg.teamB[0], cfg.teamB[1], avoidDuplicatePartners) +
        getOpponentPenalty(cfg.teamA, cfg.teamB, avoidDuplicatePartners);
      return { ...cfg, penalty };
    });

    const minPenalty = Math.min(...scoredConfigs.map((c) => c.penalty));
    const bestConfigs = scoredConfigs.filter((c) => c.penalty <= minPenalty);
    const chosen = bestConfigs[Math.floor(Math.random() * bestConfigs.length)];
    return Math.random() < 0.5
      ? { teamA: chosen.teamA, teamB: chosen.teamB }
      : { teamA: chosen.teamB, teamB: chosen.teamA };
  }

  const scoredConfigs = configs.map((cfg) => {
    const tierA = (TIER_SCORES[cfg.teamA[0].tier] || 1) + (TIER_SCORES[cfg.teamA[1].tier] || 1);
    const tierB = (TIER_SCORES[cfg.teamB[0].tier] || 1) + (TIER_SCORES[cfg.teamB[1].tier] || 1);
    const tierDiff = Math.abs(tierA - tierB);
    const penalty =
      getPairPenalty(cfg.teamA[0], cfg.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(cfg.teamB[0], cfg.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(cfg.teamA, cfg.teamB, avoidDuplicatePartners);
    return { ...cfg, totalScore: tierDiff * 1000 + penalty };
  });

  scoredConfigs.sort((a, b) => a.totalScore - b.totalScore);
  return { teamA: scoredConfigs[0].teamA, teamB: scoredConfigs[0].teamB };
}

/**
 * Optimally balance 2 males and 2 females into mixed doubles.
 * In 'balanced' mode: minimizes tier difference.
 * In 'random' mode: forms pairs completely randomly among non-duplicate pairings.
 */
export function balanceMixedDoublesFour(
  m0: Player,
  m1: Player,
  f0: Player,
  f1: Player,
  avoidDuplicatePartners: boolean,
  mode: MatchmakingMode = 'balanced'
): { teamA: [Player, Player]; teamB: [Player, Player] } {
  const configs = [
    { teamA: [m0, f1] as [Player, Player], teamB: [m1, f0] as [Player, Player] },
    { teamA: [m0, f0] as [Player, Player], teamB: [m1, f1] as [Player, Player] },
  ];

  if (mode === 'random') {
    // 완전 랜덤: 급수 차이에 구애받지 않고 무작위로 팀 구성 (지정 파트너 보너스 및 이전 배정 경기 중복 방지 반영)
    const scoredConfigs = configs.map((cfg) => {
      const penalty =
        getPairPenalty(cfg.teamA[0], cfg.teamA[1], avoidDuplicatePartners) +
        getPairPenalty(cfg.teamB[0], cfg.teamB[1], avoidDuplicatePartners) +
        getOpponentPenalty(cfg.teamA, cfg.teamB, avoidDuplicatePartners);
      return { ...cfg, penalty };
    });

    const minPenalty = Math.min(...scoredConfigs.map((c) => c.penalty));
    const bestConfigs = scoredConfigs.filter((c) => c.penalty <= minPenalty);
    const chosen = bestConfigs[Math.floor(Math.random() * bestConfigs.length)];
    return Math.random() < 0.5
      ? { teamA: chosen.teamA, teamB: chosen.teamB }
      : { teamA: chosen.teamB, teamB: chosen.teamA };
  }

  const scoredConfigs = configs.map((cfg) => {
    const tierA = (TIER_SCORES[cfg.teamA[0].tier] || 1) + (TIER_SCORES[cfg.teamA[1].tier] || 1);
    const tierB = (TIER_SCORES[cfg.teamB[0].tier] || 1) + (TIER_SCORES[cfg.teamB[1].tier] || 1);
    const tierDiff = Math.abs(tierA - tierB);
    const penalty =
      getPairPenalty(cfg.teamA[0], cfg.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(cfg.teamB[0], cfg.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(cfg.teamA, cfg.teamB, avoidDuplicatePartners);
    return { ...cfg, totalScore: tierDiff * 1000 + penalty };
  });

  scoredConfigs.sort((a, b) => a.totalScore - b.totalScore);
  return { teamA: scoredConfigs[0].teamA, teamB: scoredConfigs[0].teamB };
}

/**
 * Optimally balance 3 players of one gender and 1 of another (3:1 비율) into 2 doubles teams.
 * Pairs the solo player with one of the trio players.
 * In 'balanced' mode: minimizes tier difference and partner duplication.
 * In 'random' mode: pairs the solo player randomly among lowest penalty partner options.
 */
export function balanceThreeAndOne(
  soloPlayer: Player,
  trioPlayers: [Player, Player, Player],
  avoidDuplicatePartners: boolean = true,
  mode: MatchmakingMode = 'balanced'
): { teamA: [Player, Player]; teamB: [Player, Player] } {
  const [p0, p1, p2] = trioPlayers;
  const configs = [
    { teamA: [soloPlayer, p0] as [Player, Player], teamB: [p1, p2] as [Player, Player] },
    { teamA: [soloPlayer, p1] as [Player, Player], teamB: [p0, p2] as [Player, Player] },
    { teamA: [soloPlayer, p2] as [Player, Player], teamB: [p0, p1] as [Player, Player] },
  ];

  if (mode === 'random') {
    const scoredConfigs = configs.map((cfg) => {
      const penalty =
        getPairPenalty(cfg.teamA[0], cfg.teamA[1], avoidDuplicatePartners) +
        getPairPenalty(cfg.teamB[0], cfg.teamB[1], avoidDuplicatePartners) +
        getOpponentPenalty(cfg.teamA, cfg.teamB, avoidDuplicatePartners);
      return { ...cfg, penalty };
    });

    const minPenalty = Math.min(...scoredConfigs.map((c) => c.penalty));
    const bestConfigs = scoredConfigs.filter((c) => c.penalty <= minPenalty);
    const chosen = bestConfigs[Math.floor(Math.random() * bestConfigs.length)];
    return Math.random() < 0.5
      ? { teamA: chosen.teamA, teamB: chosen.teamB }
      : { teamA: chosen.teamB, teamB: chosen.teamA };
  }

  const scoredConfigs = configs.map((cfg) => {
    const tierA = (TIER_SCORES[cfg.teamA[0].tier] || 1) + (TIER_SCORES[cfg.teamA[1].tier] || 1);
    const tierB = (TIER_SCORES[cfg.teamB[0].tier] || 1) + (TIER_SCORES[cfg.teamB[1].tier] || 1);
    const tierDiff = Math.abs(tierA - tierB);
    const penalty =
      getPairPenalty(cfg.teamA[0], cfg.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(cfg.teamB[0], cfg.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(cfg.teamA, cfg.teamB, avoidDuplicatePartners);
    return { ...cfg, totalScore: tierDiff * 1000 + penalty };
  });

  scoredConfigs.sort((a, b) => a.totalScore - b.totalScore);
  return { teamA: scoredConfigs[0].teamA, teamB: scoredConfigs[0].teamB };
}

const TARGET_SAME_TIERS: Tier[] = ['A', 'B', 'C', 'D', 'Beginner', 'S'];

const sameTierUsageCounts: Record<Tier, number> = {
  S: 0,
  A: 0,
  B: 0,
  C: 0,
  D: 0,
  Beginner: 0,
};
let lastFormedMatchWasSameTier = false;
let consecutiveSameTierCount = 0;
let consecutiveMixedTierCount = 0;

export function resetSameTierUsageTracker(): void {
  sameTierUsageCounts.S = 0;
  sameTierUsageCounts.A = 0;
  sameTierUsageCounts.B = 0;
  sameTierUsageCounts.C = 0;
  sameTierUsageCounts.D = 0;
  sameTierUsageCounts.Beginner = 0;
  lastFormedMatchWasSameTier = false;
  consecutiveSameTierCount = 0;
  consecutiveMixedTierCount = 0;
}

export function isSameTierFour(players: Player[]): boolean {
  return players.length === 4 && players.every((p) => p.tier === players[0].tier);
}

const ADJACENT_TIER_PAIRS: [Tier, Tier][] = [
  ['S', 'A'],
  ['A', 'B'],
  ['B', 'C'],
  ['C', 'D'],
  ['D', 'Beginner'],
];

/**
 * 4명의 급수 편차(최고 급수 점수 - 최저 급수 점수)를 반환합니다.
 * - 0: 동일 급수 (예: A-A-A-A)
 * - 1: 인접 ±1 급수 (예: A+B, B+C, D+초심)
 * - 2 이상: 2급수 이상 차이
 */
export function getFourTierSpread(players: Player[]): number {
  if (players.length === 0) return 0;
  let minScore = Infinity;
  let maxScore = -Infinity;
  for (const p of players) {
    const s = TIER_SCORES[p.tier] || 1;
    if (s < minScore) minScore = s;
    if (s > maxScore) maxScore = s;
  }
  return Math.max(0, maxScore - minScore);
}

/**
 * 실력 우선(skill_first) 모드 전용 급수 편차 페널티:
 * 1순위: 같은 급수(spread === 0) -> 페널티 0
 * 2순위: 같은 급수 부족 시 ±1급수(spread === 1) -> 소폭 페널티
 * 3순위: ±1급수 구성도 불가능할 때 최소 급수 차이 폴백 -> 큰 페널티
 */
export function getSkillFirstTierPenalty(players: Player[]): number {
  const spread = getFourTierSpread(players);
  if (spread === 0) return 0;
  if (spread === 1) return 90000;
  return 340000 + (spread - 2) * 180000;
}

export function recordFormedMatchTierPattern(players: Player[]): void {
  if (players.length !== 4) return;
  if (isSameTierFour(players)) {
    const t = players[0].tier;
    sameTierUsageCounts[t] = (sameTierUsageCounts[t] || 0) + 1;
    lastFormedMatchWasSameTier = true;
    consecutiveSameTierCount++;
    consecutiveMixedTierCount = 0;
  } else {
    lastFormedMatchWasSameTier = false;
    consecutiveMixedTierCount++;
    consecutiveSameTierCount = 0;
  }
}

export function getSameTierUsageCount(tier: Tier): number {
  return sameTierUsageCounts[tier] || 0;
}

export function getMinTargetSameTierUsage(): number {
  return Math.min(
    sameTierUsageCounts.A || 0,
    sameTierUsageCounts.B || 0,
    sameTierUsageCounts.C || 0,
    sameTierUsageCounts.D || 0,
    sameTierUsageCounts.Beginner || 0
  );
}

export function shouldPreferSameTierMatch(candidateTier?: Tier): boolean {
  const minUsage = getMinTargetSameTierUsage();
  if (
    candidateTier &&
    candidateTier !== 'S' &&
    (sameTierUsageCounts[candidateTier] || 0) > minUsage
  ) {
    return false;
  }
  if (!lastFormedMatchWasSameTier) {
    return true;
  }
  if (
    candidateTier &&
    candidateTier !== 'S' &&
    (sameTierUsageCounts[candidateTier] || 0) === 0 &&
    consecutiveSameTierCount < 2
  ) {
    return true;
  }
  return false;
}

export function getUnplayedSameTierBreakPenalty(
  player: Player,
  rosterForCheck: Player[],
  rawAssignedMap: Record<string, number> = {}
): number {
  if (player.tier === 'S') return 0;
  const usage = sameTierUsageCounts[player.tier] || 0;
  if (usage > 0) return 0;

  const pRaw = rawAssignedMap[player.id] ?? player.gamesPlayed ?? 0;
  const sameTierPeers = rosterForCheck.filter(
    (other) =>
      other.tier === player.tier &&
      other.isActive !== false &&
      !other.attendancePending &&
      other.specialStatus !== 'resting' &&
      other.specialStatus !== 'lesson' &&
      other.specialStatus !== 'exited' &&
      Math.abs((rawAssignedMap[other.id] ?? other.gamesPlayed ?? 0) - pRaw) === 0
  );

  const mCount = sameTierPeers.filter((o) => o.gender === 'M').length;
  const fCount = sameTierPeers.filter((o) => o.gender === 'F').length;

  const unplayedTargetTiersCount = (['A', 'B', 'C', 'D', 'Beginner'] as Tier[]).filter(
    (t) => (sameTierUsageCounts[t] || 0) === 0
  ).length;

  const canForm4SameGender =
    (player.gender === 'M' && mCount >= 4) || (player.gender === 'F' && fCount >= 4);
  if (canForm4SameGender) {
    return unplayedTargetTiersCount <= 2 ? 35000 : 22000;
  }

  const canForm4MixedGender = mCount >= 2 && fCount >= 2 && mCount < 4 && fCount < 4;
  if (canForm4MixedGender) {
    if (unplayedTargetTiersCount <= 2) return 35000;
    if (player.tier === 'A') return 20000;
    if (player.tier === 'Beginner') return 18000;
    return 12000;
  }

  return 0;
}

function inferRequiredRestedCount(
  topSlice: Player[],
  allCandidates: Player[],
  localEffMap: Record<string, number>,
  avoidConsecutiveRests?: boolean
): number {
  if (avoidConsecutiveRests === false) return 0;
  const topRested = topSlice.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
  if (avoidConsecutiveRests === true) return topRested;
  if (topRested === 0) return 0;
  // Infer if candidates were sorted with avoidConsecutiveRests=true
  const hasUnrestedBeforeRested = allCandidates.some(
    (p, idx) =>
      idx > 0 &&
      (p.consecutiveRestRounds || 0) > 0 &&
      (allCandidates[idx - 1].consecutiveRestRounds || 0) === 0 &&
      (localEffMap[p.id] ?? 0) <= (localEffMap[allCandidates[idx - 1].id] ?? 0) + 0.05
  );
  return hasUnrestedBeforeRested ? 0 : topRested;
}

export function findFairSameTierSameGender(
  candidates: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean,
  mode: MatchOptions['mode'] = 'balanced'
): {
  tier: Tier;
  chosen: Player[];
  teamA: [Player, Player];
  teamB: [Player, Player];
  usageCount: number;
  rankSum: number;
} | null {
  if (candidates.length < 4) return null;

  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : candidates;
  const earliestTime = getEarliestRegistrationTime(rosterForCheck);
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    candidates.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(candidates, localRawMap, new Set(), rosterForCheck);

  const nonSCandidates = candidates.filter((p) => p.tier !== 'S');
  const baseSlotEffs = [0, 1, 2, 3].map((idx) => localEffMap[candidates[idx]?.id] ?? 0);
  const baseSlotEffsNonS = [0, 1, 2, 3].map(
    (idx) => localEffMap[(nonSCandidates[idx] || candidates[idx])?.id] ?? 0
  );
  const requiredRested = inferRequiredRestedCount(
    candidates.slice(0, 4),
    candidates,
    localEffMap,
    avoidConsecutiveRests
  );

  const windowPool =
    mode === 'skill_first'
      ? candidates
      : candidates.slice(0, Math.min(14, candidates.length));
  const validGroups: {
    tier: Tier;
    chosen: Player[];
    teamA: [Player, Player];
    teamB: [Player, Player];
    usageCount: number;
    rankSum: number;
  }[] = [];

  for (const tier of TARGET_SAME_TIERS) {
    const tierCands = windowPool.filter((p) => p.tier === tier);
    if (tierCands.length < 4) continue;

    const four = tierCands.slice(0, 4);
    const restedCount = four.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    if (restedCount < requiredRested) continue;

    let excess = 0;
    let maxSingleExcess = 0;
    const excessLimit = (sameTierUsageCounts[tier] || 0) === 0 ? 0.35 : 0.15;
    for (let idx = 0; idx < 4; idx++) {
      const pEff = localEffMap[four[idx].id] ?? 0;
      const baseEff = tier === 'S' ? (baseSlotEffs[idx] ?? 0) : (baseSlotEffsNonS[idx] ?? 0);
      const diff = pEff - baseEff;
      if (diff > 0.15) {
        excess += diff;
      }
      if (diff > maxSingleExcess) {
        maxSingleExcess = diff;
      }
    }
    if (excess > excessLimit || maxSingleExcess > 0.35) continue;

    const latePenalty = getLatePlayerEqualizationPenalty(
      four,
      rosterForCheck,
      localRawMap,
      earliestTime
    );
    if (latePenalty > 0) continue;

    const bal = balanceDoublesFour(
      four[0],
      four[1],
      four[2],
      four[3],
      avoidDuplicatePartners,
      mode
    );
    const rankSum = four.reduce(
      (sum, p) => sum + Math.max(0, candidates.findIndex((c) => c.id === p.id)),
      0
    );
    validGroups.push({
      tier,
      chosen: four,
      teamA: bal.teamA,
      teamB: bal.teamB,
      usageCount: sameTierUsageCounts[tier] || 0,
      rankSum,
    });
  }

  if (validGroups.length === 0) return null;

  validGroups.sort((a, b) => {
    if (a.usageCount !== b.usageCount) return a.usageCount - b.usageCount;
    return a.rankSum - b.rankSum;
  });

  return validGroups[0];
}

export function findFairSameTierMixedGender(
  males: Player[],
  females: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean,
  mode: MatchOptions['mode'] = 'balanced'
): {
  tier: Tier;
  chosen: Player[];
  teamA: [Player, Player];
  teamB: [Player, Player];
  usageCount: number;
  rankSum: number;
} | null {
  if (males.length < 2 || females.length < 2) return null;

  const combinedCandidates = [...males, ...females];
  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : combinedCandidates;
  const earliestTime = getEarliestRegistrationTime(rosterForCheck);
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    combinedCandidates.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(combinedCandidates, localRawMap, new Set(), rosterForCheck);

  const nonSMales = males.filter((p) => p.tier !== 'S');
  const nonSFemales = females.filter((p) => p.tier !== 'S');

  const baseEffM0 = localEffMap[males[0]?.id] ?? 0;
  const baseEffM1 = localEffMap[males[1]?.id] ?? 0;
  const baseEffF0 = localEffMap[females[0]?.id] ?? 0;
  const baseEffF1 = localEffMap[females[1]?.id] ?? 0;

  const baseEffM0NonS = localEffMap[(nonSMales[0] || males[0])?.id] ?? 0;
  const baseEffM1NonS = localEffMap[(nonSMales[1] || males[1])?.id] ?? 0;
  const baseEffF0NonS = localEffMap[(nonSFemales[0] || females[0])?.id] ?? 0;
  const baseEffF1NonS = localEffMap[(nonSFemales[1] || females[1])?.id] ?? 0;

  const requiredRestedM = inferRequiredRestedCount(
    males.slice(0, 2),
    males,
    localEffMap,
    avoidConsecutiveRests
  );
  const requiredRestedF = inferRequiredRestedCount(
    females.slice(0, 2),
    females,
    localEffMap,
    avoidConsecutiveRests
  );

  const windowM =
    mode === 'skill_first' ? males : males.slice(0, Math.min(12, males.length));
  const windowF =
    mode === 'skill_first' ? females : females.slice(0, Math.min(12, females.length));

  const validGroups: {
    tier: Tier;
    chosen: Player[];
    teamA: [Player, Player];
    teamB: [Player, Player];
    usageCount: number;
    rankSum: number;
  }[] = [];

  for (const tier of TARGET_SAME_TIERS) {
    const tierM = windowM.filter((p) => p.tier === tier);
    const tierF = windowF.filter((p) => p.tier === tier);
    if (tierM.length < 2 || tierF.length < 2) continue;

    const mPair = tierM.slice(0, 2);
    const fPair = tierF.slice(0, 2);
    const four = [mPair[0], mPair[1], fPair[0], fPair[1]];

    const restedM = mPair.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const restedF = fPair.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    if (restedM < requiredRestedM || restedF < requiredRestedF) continue;

    const refM0 = tier === 'S' ? baseEffM0 : baseEffM0NonS;
    const refM1 = tier === 'S' ? baseEffM1 : baseEffM1NonS;
    const refF0 = tier === 'S' ? baseEffF0 : baseEffF0NonS;
    const refF1 = tier === 'S' ? baseEffF1 : baseEffF1NonS;

    const excessM0 = (localEffMap[mPair[0].id] ?? 0) - refM0;
    const excessM1 = (localEffMap[mPair[1].id] ?? 0) - refM1;
    const excessF0 = (localEffMap[fPair[0].id] ?? 0) - refF0;
    const excessF1 = (localEffMap[fPair[1].id] ?? 0) - refF1;
    const excessThreshold = (sameTierUsageCounts[tier] || 0) === 0 ? 0.35 : 0.15;
    if (
      excessM0 > excessThreshold ||
      excessM1 > excessThreshold ||
      excessF0 > excessThreshold ||
      excessF1 > excessThreshold
    )
      continue;

    const latePenalty = getLatePlayerEqualizationPenalty(
      four,
      rosterForCheck,
      localRawMap,
      earliestTime
    );
    if (latePenalty > 0) continue;

    const bal = balanceMixedDoublesFour(
      mPair[0],
      mPair[1],
      fPair[0],
      fPair[1],
      avoidDuplicatePartners,
      mode
    );
    const rankSum =
      Math.max(0, males.findIndex((m) => m.id === mPair[0].id)) +
      Math.max(0, males.findIndex((m) => m.id === mPair[1].id)) +
      Math.max(0, females.findIndex((f) => f.id === fPair[0].id)) +
      Math.max(0, females.findIndex((f) => f.id === fPair[1].id));

    validGroups.push({
      tier,
      chosen: four,
      teamA: bal.teamA,
      teamB: bal.teamB,
      usageCount: sameTierUsageCounts[tier] || 0,
      rankSum,
    });
  }

  if (validGroups.length === 0) return null;

  validGroups.sort((a, b) => {
    if (a.usageCount !== b.usageCount) return a.usageCount - b.usageCount;
    return a.rankSum - b.rankSum;
  });

  return validGroups[0];
}

export function selectRandomFourSameGender(
  candidates: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : candidates;
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(candidates, localRawMap, new Set(), rosterForCheck);

  const pool = selectFairRandomPool(
    candidates,
    4,
    localEffMap,
    localRawMap,
    avoidConsecutiveRests ?? false
  );

  const drawFourFromPool = (): Player[] => {
    let picked: Player[];
    if (avoidConsecutiveRests && pool.length > 4) {
      // pool은 유효 배정수/파트너 클러스터링 순으로 정렬되어 있어 consecutiveRestRounds 내림차순이 보장되지 않음.
      // 휴식 라운드 내림차순 사본에서 4번째 기준값(cutoffRest)을 산출해야 항상 4명 이상 확보 가능.
      const restSorted = [...pool].sort(
        (a, b) => (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0)
      );
      const cutoffRest = restSorted[3]?.consecutiveRestRounds || 0;
      const locked = pool.filter((p) => (p.consecutiveRestRounds || 0) > cutoffRest).slice(0, 4);
      const lockedIds = new Set(locked.map((p) => p.id));
      const boundaryPool = pool.filter(
        (p) => !lockedIds.has(p.id) && (p.consecutiveRestRounds || 0) === cutoffRest
      );
      const shuffledBoundary = clusterPartners(shuffleArray(boundaryPool));
      picked = [...locked, ...shuffledBoundary.slice(0, Math.max(0, 4 - locked.length))];
    } else {
      const shuffled = shuffleArray(pool);
      picked = clusterPartners(shuffled).slice(0, 4);
    }

    // 어떤 예외적 풀 구성에서도 반드시 중복 없는 유효 선수 4명을 채워 undefined 슬롯 발생 원천 차단
    const result: Player[] = [];
    const seen = new Set<string>();
    const appendUnique = (source: Player[]) => {
      for (const p of source) {
        if (result.length >= 4) break;
        if (!p || !p.id || seen.has(p.id)) continue;
        seen.add(p.id);
        result.push(p);
      }
    };
    appendUnique(picked);
    if (result.length < 4) appendUnique(pool);
    if (result.length < 4) appendUnique(candidates);
    return result;
  };

  const evaluateDrawDupCost = (draw: Player[]) => {
    const bal = balanceDoublesFour(draw[0], draw[1], draw[2], draw[3], true, 'random');
    const totalDup =
      getMatchOverlapPenalty(draw, true) +
      getPairPenalty(bal.teamA[0], bal.teamA[1], true) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], true) +
      getOpponentPenalty(bal.teamA, bal.teamB, true) -
      getSameCourtPartnerBonus(draw);
    return { bal, totalDup };
  };

  if (!avoidDuplicatePartners || pool.length <= 4) {
    const chosen = drawFourFromPool();
    const balanced = balanceDoublesFour(
      chosen[0],
      chosen[1],
      chosen[2],
      chosen[3],
      avoidDuplicatePartners,
      'random'
    );
    return { chosen, teamA: balanced.teamA, teamB: balanced.teamB };
  }

  // avoidDuplicatePartners("이전 배정 경기와 중복 방지") 활성화 시:
  // 공정 후보 풀(pool) 내에서 무작위 추출하되 파트너/상대/4인 구성 중복도가 가장 낮은 조합을 선택
  let bestDraw = drawFourFromPool();
  let bestEval = evaluateDrawDupCost(bestDraw);
  const trials = Math.min(24, pool.length * 4);
  for (let t = 0; t < trials; t++) {
    if (bestEval.totalDup <= 0) break;
    const draw = drawFourFromPool();
    const curEval = evaluateDrawDupCost(draw);
    if (curEval.totalDup < bestEval.totalDup) {
      bestEval = curEval;
      bestDraw = draw;
    }
  }

  return { chosen: bestDraw, teamA: bestEval.bal.teamA, teamB: bestEval.bal.teamB };
}

export function selectRandomFourMixedGender(
  males: Player[],
  females: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  const combined = [...males, ...females];
  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : combined;
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(combined, localRawMap, new Set(), rosterForCheck);

  const fairPoolM = selectFairRandomPool(
    males,
    2,
    localEffMap,
    localRawMap,
    avoidConsecutiveRests ?? false
  );
  const fairPoolF = selectFairRandomPool(
    females,
    2,
    localEffMap,
    localRawMap,
    avoidConsecutiveRests ?? false
  );

  const drawTwoGender = (genderPool: Player[], fallbackSource: Player[]): Player[] => {
    let picked: Player[];
    if (avoidConsecutiveRests && genderPool.length > 2) {
      // genderPool은 휴식 라운드 내림차순이 아닐 수 있으므로 내림차순 사본에서 2번째 기준값(cutoffRest) 산출
      const restSorted = [...genderPool].sort(
        (a, b) => (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0)
      );
      const cutoffRest = restSorted[1]?.consecutiveRestRounds || 0;
      const locked = genderPool
        .filter((p) => (p.consecutiveRestRounds || 0) > cutoffRest)
        .slice(0, 2);
      const lockedIds = new Set(locked.map((p) => p.id));
      const boundaryPool = genderPool.filter(
        (p) => !lockedIds.has(p.id) && (p.consecutiveRestRounds || 0) === cutoffRest
      );
      picked = [...locked, ...shuffleArray(boundaryPool).slice(0, Math.max(0, 2 - locked.length))];
    } else {
      picked = shuffleArray(genderPool).slice(0, 2);
    }

    // 반드시 중복 없는 유효 선수 2명을 보장하여 undefined 슬롯 발생 원천 차단
    const result: Player[] = [];
    const seen = new Set<string>();
    const appendUnique = (source: Player[]) => {
      for (const p of source) {
        if (result.length >= 2) break;
        if (!p || !p.id || seen.has(p.id)) continue;
        seen.add(p.id);
        result.push(p);
      }
    };
    appendUnique(picked);
    if (result.length < 2) appendUnique(genderPool);
    if (result.length < 2) appendUnique(fallbackSource);
    return result;
  };

  const drawMixedFour = (): { topM: Player[]; topF: Player[] } => {
    let mPick = drawTwoGender(fairPoolM, males);
    let fPick = drawTwoGender(fairPoolF, females);

    const mixedMale = fairPoolM.find((m) => fairPoolF.some((f) => areDesignatedPartners(m, f)));
    if (mixedMale) {
      const mixedFemale = fairPoolF.find((f) => areDesignatedPartners(mixedMale, f));
      if (mixedFemale) {
        const remainingFairM = fairPoolM.filter((m) => m.id !== mixedMale.id);
        const remainingAllM = males.filter((m) => m.id !== mixedMale.id);
        const otherM = drawTwoGender(remainingFairM, remainingAllM);
        mPick = [mixedMale, ...otherM.slice(0, 1)];
        if (mPick.length < 2) {
          mPick = [mixedMale, ...remainingAllM.slice(0, 1)];
        }
        const remainingFairF = fairPoolF.filter((f) => f.id !== mixedFemale.id);
        const remainingAllF = females.filter((f) => f.id !== mixedFemale.id);
        const otherF = drawTwoGender(remainingFairF, remainingAllF);
        fPick = [mixedFemale, ...otherF.slice(0, 1)];
        if (fPick.length < 2) {
          fPick = [mixedFemale, ...remainingAllF.slice(0, 1)];
        }
      }
    }
    return { topM: mPick, topF: fPick };
  };

  const evaluateMixedDrawDupCost = (mPick: Player[], fPick: Player[]) => {
    const draw = [...mPick, ...fPick];
    const bal = balanceMixedDoublesFour(mPick[0], mPick[1], fPick[0], fPick[1], true, 'random');
    const totalDup =
      getMatchOverlapPenalty(draw, true) +
      getPairPenalty(bal.teamA[0], bal.teamA[1], true) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], true) +
      getOpponentPenalty(bal.teamA, bal.teamB, true) -
      getSameCourtPartnerBonus(draw);
    return { bal, totalDup };
  };

  let { topM, topF } = drawMixedFour();
  if (!avoidDuplicatePartners || (fairPoolM.length <= 2 && fairPoolF.length <= 2)) {
    const chosen = [...topM, ...topF];
    const balanced = balanceMixedDoublesFour(
      topM[0],
      topM[1],
      topF[0],
      topF[1],
      avoidDuplicatePartners,
      'random'
    );
    return { chosen, teamA: balanced.teamA, teamB: balanced.teamB };
  }

  let bestEval = evaluateMixedDrawDupCost(topM, topF);
  const trials = Math.min(24, (fairPoolM.length + fairPoolF.length) * 4);
  for (let t = 0; t < trials; t++) {
    if (bestEval.totalDup <= 0) break;
    const cand = drawMixedFour();
    const curEval = evaluateMixedDrawDupCost(cand.topM, cand.topF);
    if (curEval.totalDup < bestEval.totalDup) {
      bestEval = curEval;
      topM = cand.topM;
      topF = cand.topF;
    }
  }

  const chosen = [...topM, ...topF];
  return { chosen, teamA: bestEval.bal.teamA, teamB: bestEval.bal.teamB };
}

/**
 * 완전 랜덤(random) 모드에서 성비 불균형(3:1) 경기 편성 시
 * 공정 배정 풀(selectFairRandomPool)과 휴식자 우선출전(avoidConsecutiveRests),
 * 이전 배정 경기 중복 방지(avoidDuplicatePartners)를 모두 반영해 3+1명을 무작위 선발합니다.
 */
export function selectRandomThreeAndOne(
  trioCandidates: Player[],
  soloCandidates: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  const combined = [...trioCandidates, ...soloCandidates];
  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : combined;
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(combined, localRawMap, new Set(), rosterForCheck);

  const fairTrioPool = selectFairRandomPool(
    trioCandidates,
    3,
    localEffMap,
    localRawMap,
    avoidConsecutiveRests ?? false
  );
  const fairSoloPool = selectFairRandomPool(
    soloCandidates,
    1,
    localEffMap,
    localRawMap,
    avoidConsecutiveRests ?? false
  );

  const drawN = (pool: Player[], fallback: Player[], count: number): Player[] => {
    let picked: Player[];
    if (avoidConsecutiveRests && pool.length > count) {
      const restSorted = [...pool].sort(
        (a, b) => (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0)
      );
      const cutoffRest = restSorted[count - 1]?.consecutiveRestRounds || 0;
      const locked = pool
        .filter((p) => (p.consecutiveRestRounds || 0) > cutoffRest)
        .slice(0, count);
      const lockedIds = new Set(locked.map((p) => p.id));
      const boundary = pool.filter(
        (p) => !lockedIds.has(p.id) && (p.consecutiveRestRounds || 0) === cutoffRest
      );
      picked = [...locked, ...shuffleArray(boundary).slice(0, Math.max(0, count - locked.length))];
    } else {
      picked = shuffleArray(pool).slice(0, count);
    }

    const result: Player[] = [];
    const seen = new Set<string>();
    const appendUnique = (src: Player[]) => {
      for (const p of src) {
        if (result.length >= count) break;
        if (!p || !p.id || seen.has(p.id)) continue;
        seen.add(p.id);
        result.push(p);
      }
    };
    appendUnique(picked);
    if (result.length < count) appendUnique(pool);
    if (result.length < count) appendUnique(fallback);
    return result;
  };

  const drawOne = () => {
    const trio = drawN(fairTrioPool, trioCandidates, 3);
    const solo = drawN(fairSoloPool, soloCandidates, 1)[0];
    return { trio: [trio[0], trio[1], trio[2]] as [Player, Player, Player], solo };
  };

  const evalDraw = (solo: Player, trio: [Player, Player, Player]) => {
    const draw = [solo, ...trio];
    const bal = balanceThreeAndOne(solo, trio, avoidDuplicatePartners, 'random');
    const dupCost = avoidDuplicatePartners
      ? getMatchOverlapPenalty(draw, true) +
        getPairPenalty(bal.teamA[0], bal.teamA[1], true) +
        getPairPenalty(bal.teamB[0], bal.teamB[1], true) +
        getOpponentPenalty(bal.teamA, bal.teamB, true) -
        getSameCourtPartnerBonus(draw)
      : -getSameCourtPartnerBonus(draw);
    return { draw, bal, dupCost };
  };

  let best = (() => {
    const d = drawOne();
    return evalDraw(d.solo, d.trio);
  })();

  if (avoidDuplicatePartners && (fairTrioPool.length > 3 || fairSoloPool.length > 1)) {
    const trials = Math.min(20, (fairTrioPool.length + fairSoloPool.length) * 3);
    for (let t = 0; t < trials; t++) {
      if (best.dupCost <= 0) break;
      const d = drawOne();
      const cur = evalDraw(d.solo, d.trio);
      if (cur.dupCost < best.dupCost) {
        best = cur;
      }
    }
  }

  return { chosen: best.draw, teamA: best.bal.teamA, teamB: best.bal.teamB };
}

/**
 * 실력 밸런스(balanced) 모드에서 대기 우선순위가 가장 높은 선수를 포함하면서,
 * 초심~S 혼합 밸런스 경기와 동일 급수 4명(A 4명, B 4명, C 4명, D 4명, 초심 4명) 경기가 모두 공정하게 배정되도록 최적의 4명을 선발합니다.
 * 단, 늦게 등록된 선수가 일찍 온 선수보다 우선 배정되거나 일찍 온 선수와 동일한 배정/진행 수가 되는 조합은 엄격히 배제합니다.
 */
export function selectBalancedFourCandidates(
  candidates: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  if (candidates.length <= 4) {
    const p = candidates.slice(0, 4);
    const balanced = balanceDoublesFour(p[0], p[1], p[2], p[3], avoidDuplicatePartners, 'balanced');
    return { chosen: p, teamA: balanced.teamA, teamB: balanced.teamB };
  }

  const rosterForCheck = allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : candidates;
  const earliestTime = getEarliestRegistrationTime(rosterForCheck);
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap || computeEffectiveAssignedMap(candidates, localRawMap, new Set(), rosterForCheck);

  // 동일 급수 4명(A 4명, B 4명, C 4명, D 4명, 초심 4명) 공정 후보 확인
  const sameTierOption = findFairSameTierSameGender(
    candidates,
    avoidDuplicatePartners,
    localEffMap,
    localRawMap,
    rosterForCheck,
    avoidConsecutiveRests,
    'balanced'
  );
  const preferSameTier = shouldPreferSameTierMatch(sameTierOption?.tier);
  if (preferSameTier && sameTierOption) {
    const sameTierOverlap = getMatchOverlapPenalty(
      sameTierOption.chosen,
      avoidDuplicatePartners
    );
    // 이전 배정 경기와 중복 방지가 켜져 있을 때 직전 경기 3~4명이 그대로 다시 묶이는 경우가 아니면 동일 급수 우선 채택
    if (!avoidDuplicatePartners || sameTierOverlap < 200000) {
      return {
        chosen: sameTierOption.chosen,
        teamA: sameTierOption.teamA,
        teamB: sameTierOption.teamB,
      };
    }
  }

  // 상위 후보군에 파트너가 있는 선수가 있다면 파트너도 후보 풀(top 10) 안으로 끌어올려 같은 코트 배정률을 높임
  const prioritizedCandidates = prioritizePartnersForSelection(
    candidates,
    Math.min(6, candidates.length)
  );
  const pool = prioritizedCandidates.slice(0, Math.min(10, prioritizedCandidates.length));
  const mustInclude = candidates[0];

  // mustInclude가 pool에 반드시 첫 번째로 위치하도록 정렬 보장
  const orderedPool = [
    mustInclude,
    ...pool.filter((p) => p.id !== mustInclude.id),
  ].slice(0, Math.min(10, candidates.length));

  const nonSPool = orderedPool.filter((p) => p.tier !== 'S');
  const baseSlotEffs = [0, 1, 2, 3].map((idx) => localEffMap[orderedPool[idx]?.id] ?? 0);
  const baseSlotEffsNonS = [0, 1, 2, 3].map(
    (idx) => localEffMap[(nonSPool[idx] || orderedPool[idx])?.id] ?? 0
  );
  const requiredRested = inferRequiredRestedCount(
    orderedPool.slice(0, 4),
    candidates,
    localEffMap,
    avoidConsecutiveRests
  );
  const topRestSum = avoidConsecutiveRests
    ? orderedPool.slice(0, 4).reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0)
    : 0;

  const scoreFour = (four: Player[], rankSum: number, hasMust: boolean) => {
    const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], avoidDuplicatePartners, 'balanced');
    const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
    const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
    const diff = Math.abs(sA - sB);
    const pairPenalty =
      getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
      getMatchOverlapPenalty(four, avoidDuplicatePartners) -
      getSameCourtPartnerBonus(four);

    // 실효 배정 수 초과 페널티 (하위 순번/지각 선수가 상위 대기자를 제치고 들어오는 현상 방지)
    let effExcess = 0;
    for (let idx = 0; idx < 4; idx++) {
      const pEff = localEffMap[four[idx].id] ?? 0;
      const baseEff =
        four[idx].tier === 'S' ? (baseSlotEffs[idx] ?? 0) : (baseSlotEffsNonS[idx] ?? 0);
      if (pEff - baseEff > 0.05) {
        effExcess += pEff - baseEff;
      }
    }
    const effPenalty = effExcess * 400000;

    // 직전 경기 휴식자 우선 출전 보장 (체크 시 휴식자 수 및 누적 연속 휴식 라운드 합계 모두 보장)
    const restedInFour = four.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const fourRestSum = four.reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0);
    const restDeficitPenalty = avoidConsecutiveRests
      ? Math.max(0, requiredRested - restedInFour) * 300000 +
        Math.max(0, topRestSum - fourRestSum) * 150000
      : 0;

    // 늦게 등록된 선수가 일찍 등록된 선수와 동일한 배정/진행 수에 도달하는 위반 페널티
    const lateEqualPenalty = getLatePlayerEqualizationPenalty(
      four,
      rosterForCheck,
      localRawMap,
      earliestTime
    );

    const allSame = isSameTierFour(four);
    let tierPatternAdjustment = 0;
    if (!preferSameTier && allSame) {
      // 혼합 급수(초심~S) 차례일 때는 여러 급수가 섞인 조합을 우선
      tierPatternAdjustment += 95000;
    } else if (!allSame) {
      // 혼합 급수 조합을 짤 때, 아직 동일 급수 경기를 치르지 않은 4인 급수 그룹을 깨뜨리지 않도록 보호
      for (const p of four) {
        tierPatternAdjustment += getUnplayedSameTierBreakPenalty(p, rosterForCheck, localRawMap);
      }
    }

    const mustPenalty = hasMust
      ? 0
      : avoidConsecutiveRests ||
        (localEffMap[four[0].id] ?? 0) - (localEffMap[mustInclude.id] ?? 0) > 0.05
      ? 8000
      : 0;

    return {
      bal,
      totalScore:
        diff * 1000 +
        rankSum * 25 +
        mustPenalty +
        pairPenalty +
        effPenalty +
        restDeficitPenalty +
        lateEqualPenalty +
        tierPatternAdjustment,
    };
  };

  let bestFour = orderedPool.slice(0, 4);
  const initEval = scoreFour(bestFour, 6, true);
  let bestBalanced = initEval.bal;
  let bestScore = initEval.totalScore;

  for (let i = 0; i < orderedPool.length - 3; i++) {
    for (let j = i + 1; j < orderedPool.length - 2; j++) {
      for (let k = j + 1; k < orderedPool.length - 1; k++) {
        for (let l = k + 1; l < orderedPool.length; l++) {
          const four = [orderedPool[i], orderedPool[j], orderedPool[k], orderedPool[l]];
          const hasMust = i === 0;
          const evaluated = scoreFour(four, i + j + k + l, hasMust);
          if (evaluated.totalScore < bestScore) {
            bestScore = evaluated.totalScore;
            bestFour = four;
            bestBalanced = evaluated.bal;
          }
        }
      }
    }
  }

  return { chosen: bestFour, teamA: bestBalanced.teamA, teamB: bestBalanced.teamB };
}

/**
 * 실력 밸런스(balanced) 모드에서 대기 우선순위가 가장 높은 남성/여성을 포함하면서,
 * 초심~S 혼합 밸런스 경기와 동일 급수 4명(A 4명, B 4명, C 4명, D 4명, 초심 4명) 혼복 경기가 모두 공정하게 배정되도록 최적의 혼복 4명(2M + 2F)을 선발합니다.
 */
export function selectBalancedMixedCandidates(
  males: Player[],
  females: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  if (males.length < 2 || females.length < 2) {
    const chosen = [...males.slice(0, 2), ...females.slice(0, 2)];
    const p = chosen;
    return {
      chosen,
      teamA: [p[0], p[1] || p[0]],
      teamB: [p[2] || p[0], p[3] || p[1] || p[0]],
    };
  }

  if (males.length <= 2 && females.length <= 2) {
    const balanced = balanceMixedDoublesFour(males[0], males[1], females[0], females[1], avoidDuplicatePartners, 'balanced');
    return { chosen: [males[0], males[1], females[0], females[1]], teamA: balanced.teamA, teamB: balanced.teamB };
  }

  const combinedCandidates = [...males, ...females];
  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : combinedCandidates;
  const earliestTime = getEarliestRegistrationTime(rosterForCheck);
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(combinedCandidates, localRawMap, new Set(), rosterForCheck);

  // 동일 급수 4명(2M + 2F: A 4명, B 4명, C 4명, D 4명, 초심 4명) 공정 후보 확인
  const sameTierOption = findFairSameTierMixedGender(
    males,
    females,
    avoidDuplicatePartners,
    localEffMap,
    localRawMap,
    rosterForCheck,
    avoidConsecutiveRests,
    'balanced'
  );
  const preferSameTier = shouldPreferSameTierMatch(sameTierOption?.tier);
  if (preferSameTier && sameTierOption) {
    const sameTierOverlap = getMatchOverlapPenalty(
      sameTierOption.chosen,
      avoidDuplicatePartners
    );
    if (!avoidDuplicatePartners || sameTierOverlap < 200000) {
      return {
        chosen: sameTierOption.chosen,
        teamA: sameTierOption.teamA,
        teamB: sameTierOption.teamB,
      };
    }
  }

  // 상위 대기자와 파트너 관계인 이성/동성 선수가 후보 풀 밖에 있다면 풀 안으로 우선 승격 (단, 후발 지각 등록자는 선행 등록 선수를 밀어내지 않음)
  const relativeOffsetMap = computeRelativeLateOffsetMap(rosterForCheck);
  const topMaleIds = new Set(males.slice(0, 4).map((p) => p.id));
  const topFemaleIds = new Set(females.slice(0, 4).map((p) => p.id));
  const maxTopMaleOffset = Math.max(
    0,
    ...males.slice(0, 4).map((m) => relativeOffsetMap[m.id] ?? getPlayerEffectiveOffset(m, rosterForCheck))
  );
  const maxTopFemaleOffset = Math.max(
    0,
    ...females.slice(0, 4).map((f) => relativeOffsetMap[f.id] ?? getPlayerEffectiveOffset(f, rosterForCheck))
  );

  const promotedMales = [...prioritizePartnersForSelection(males, Math.min(4, males.length))];
  males.forEach((m) => {
    const mOffset = relativeOffsetMap[m.id] ?? getPlayerEffectiveOffset(m, rosterForCheck);
    if (
      females.slice(0, 4).some((f) => areDesignatedPartners(m, f)) &&
      !topMaleIds.has(m.id) &&
      mOffset <= maxTopMaleOffset
    ) {
      const idx = promotedMales.findIndex((x) => x.id === m.id);
      if (idx >= 4) {
        const [moved] = promotedMales.splice(idx, 1);
        promotedMales.splice(Math.min(2, promotedMales.length), 0, moved);
      }
    }
  });

  const promotedFemales = [...prioritizePartnersForSelection(females, Math.min(4, females.length))];
  females.forEach((f) => {
    const fOffset = relativeOffsetMap[f.id] ?? getPlayerEffectiveOffset(f, rosterForCheck);
    if (
      males.slice(0, 4).some((m) => areDesignatedPartners(f, m)) &&
      !topFemaleIds.has(f.id) &&
      fOffset <= maxTopFemaleOffset
    ) {
      const idx = promotedFemales.findIndex((x) => x.id === f.id);
      if (idx >= 4) {
        const [moved] = promotedFemales.splice(idx, 1);
        promotedFemales.splice(Math.min(2, promotedFemales.length), 0, moved);
      }
    }
  });

  const poolM = promotedMales.slice(0, Math.min(8, promotedMales.length));
  const poolF = promotedFemales.slice(0, Math.min(8, promotedFemales.length));
  const mustM = males[0];
  const mustF = females[0];

  const nonSMales = poolM.filter((p) => p.tier !== 'S');
  const nonSFemales = poolF.filter((p) => p.tier !== 'S');

  const baseEffM0 = localEffMap[poolM[0]?.id] ?? 0;
  const baseEffM1 = localEffMap[poolM[1]?.id] ?? 0;
  const baseEffF0 = localEffMap[poolF[0]?.id] ?? 0;
  const baseEffF1 = localEffMap[poolF[1]?.id] ?? 0;

  const baseEffM0NonS = localEffMap[(nonSMales[0] || poolM[0])?.id] ?? 0;
  const baseEffM1NonS = localEffMap[(nonSMales[1] || poolM[1])?.id] ?? 0;
  const baseEffF0NonS = localEffMap[(nonSFemales[0] || poolF[0])?.id] ?? 0;
  const baseEffF1NonS = localEffMap[(nonSFemales[1] || poolF[1])?.id] ?? 0;

  const requiredRestedM = inferRequiredRestedCount(
    poolM.slice(0, 2),
    males,
    localEffMap,
    avoidConsecutiveRests
  );
  const requiredRestedF = inferRequiredRestedCount(
    poolF.slice(0, 2),
    females,
    localEffMap,
    avoidConsecutiveRests
  );
  const topRestSumM = avoidConsecutiveRests
    ? poolM.slice(0, 2).reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0)
    : 0;
  const topRestSumF = avoidConsecutiveRests
    ? poolF.slice(0, 2).reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0)
    : 0;

  const evalMixedFour = (curM0: Player, curM1: Player, curF0: Player, curF1: Player, rankSum: number, mustPenalty: number) => {
    const four = [curM0, curM1, curF0, curF1];
    const bal = balanceMixedDoublesFour(curM0, curM1, curF0, curF1, avoidDuplicatePartners, 'balanced');
    const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
    const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
    const diff = Math.abs(sA - sB);
    const pairPenalty =
      getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
      getMatchOverlapPenalty(four, avoidDuplicatePartners) -
      getSameCourtPartnerBonus(four);

    const refM0 = curM0.tier === 'S' ? baseEffM0 : baseEffM0NonS;
    const refM1 = curM1.tier === 'S' ? baseEffM1 : baseEffM1NonS;
    const refF0 = curF0.tier === 'S' ? baseEffF0 : baseEffF0NonS;
    const refF1 = curF1.tier === 'S' ? baseEffF1 : baseEffF1NonS;

    const excessM0 = Math.max(0, (localEffMap[curM0.id] ?? 0) - refM0);
    const excessM1 = Math.max(0, (localEffMap[curM1.id] ?? 0) - refM1);
    const excessF0 = Math.max(0, (localEffMap[curF0.id] ?? 0) - refF0);
    const excessF1 = Math.max(0, (localEffMap[curF1.id] ?? 0) - refF1);
    const totalExcess =
      (excessM0 > 0.05 ? excessM0 : 0) +
      (excessM1 > 0.05 ? excessM1 : 0) +
      (excessF0 > 0.05 ? excessF0 : 0) +
      (excessF1 > 0.05 ? excessF1 : 0);
    const effPenalty = totalExcess * 400000;

    const restedM = [curM0, curM1].filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const restedF = [curF0, curF1].filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const restSumM = (curM0.consecutiveRestRounds || 0) + (curM1.consecutiveRestRounds || 0);
    const restSumF = (curF0.consecutiveRestRounds || 0) + (curF1.consecutiveRestRounds || 0);
    const restDeficitPenalty = avoidConsecutiveRests
      ? (Math.max(0, requiredRestedM - restedM) + Math.max(0, requiredRestedF - restedF)) * 300000 +
        (Math.max(0, topRestSumM - restSumM) + Math.max(0, topRestSumF - restSumF)) * 150000
      : 0;

    const lateEqualPenalty = getLatePlayerEqualizationPenalty(
      four,
      rosterForCheck,
      localRawMap,
      earliestTime
    );

    const allSame = isSameTierFour(four);
    let tierPatternAdjustment = 0;
    if (!preferSameTier && allSame) {
      tierPatternAdjustment += 95000;
    } else if (!allSame) {
      for (const p of four) {
        tierPatternAdjustment += getUnplayedSameTierBreakPenalty(p, rosterForCheck, localRawMap);
      }
    }

    return {
      bal,
      score:
        diff * 1000 +
        rankSum * 25 +
        mustPenalty +
        pairPenalty +
        effPenalty +
        restDeficitPenalty +
        lateEqualPenalty +
        tierPatternAdjustment,
    };
  };

  let bestM = [poolM[0], poolM[1]];
  let bestF = [poolF[0], poolF[1]];
  const initEvalM = evalMixedFour(bestM[0], bestM[1], bestF[0], bestF[1], 2, 0);
  let bestBalanced = initEvalM.bal;
  let bestScore = initEvalM.score;

  for (let mIdx0 = 0; mIdx0 < poolM.length - 1; mIdx0++) {
    for (let mIdx1 = mIdx0 + 1; mIdx1 < poolM.length; mIdx1++) {
      for (let fIdx0 = 0; fIdx0 < poolF.length - 1; fIdx0++) {
        for (let fIdx1 = fIdx0 + 1; fIdx1 < poolF.length; fIdx1++) {
          const curM0 = poolM[mIdx0];
          const curM1 = poolM[mIdx1];
          const curF0 = poolF[fIdx0];
          const curF1 = poolF[fIdx1];

          const hasMustM = curM0.id === mustM.id || curM1.id === mustM.id;
          const hasMustF = curF0.id === mustF.id || curF1.id === mustF.id;
          const enforceMustM =
            avoidConsecutiveRests ||
            (localEffMap[curM0.id] ?? 0) - (localEffMap[mustM.id] ?? 0) > 0.05;
          const enforceMustF =
            avoidConsecutiveRests ||
            (localEffMap[curF0.id] ?? 0) - (localEffMap[mustF.id] ?? 0) > 0.05;

          const mustPenalty =
            (hasMustM || !enforceMustM ? 0 : 7500) + (hasMustF || !enforceMustF ? 0 : 7500);
          const evaluated = evalMixedFour(curM0, curM1, curF0, curF1, mIdx0 + mIdx1 + fIdx0 + fIdx1, mustPenalty);
          if (evaluated.score < bestScore) {
            bestScore = evaluated.score;
            bestM = [curM0, curM1];
            bestF = [curF0, curF1];
            bestBalanced = evaluated.bal;
          }
        }
      }
    }
  }

  return {
    chosen: [...bestM, ...bestF],
    teamA: bestBalanced.teamA,
    teamB: bestBalanced.teamB,
  };
}

/**
 * 실력 우선(skill_first) 모드 전용 동성 4명(남복/여복) 선발 함수.
 * 1순위: 같은 급수 4명(spread === 0)
 * 2순위: 같은 급수 인원이 부족할 시 한 급수 위/아래(±1급수, spread === 1) 조합
 * 3순위: ±1급수 조합도 불가능할 시 급수 편차가 최소인 공정 조합 폴백
 */
export function selectSkillFirstFourCandidates(
  candidates: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  if (candidates.length <= 4) {
    const p = candidates.slice(0, 4);
    const balanced = balanceDoublesFour(p[0], p[1], p[2], p[3], avoidDuplicatePartners, 'skill_first');
    return { chosen: p, teamA: balanced.teamA, teamB: balanced.teamB };
  }

  const rosterForCheck = allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : candidates;
  const earliestTime = getEarliestRegistrationTime(rosterForCheck);
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap || computeEffectiveAssignedMap(candidates, localRawMap, new Set(), rosterForCheck);

  const indexMap = new Map<string, number>();
  candidates.forEach((p, idx) => indexMap.set(p.id, idx));

  const nonSCands = candidates.filter((p) => p.tier !== 'S');
  const baseSlotEffs = [0, 1, 2, 3].map((idx) => localEffMap[candidates[idx]?.id] ?? 0);
  const baseSlotEffsNonS = [0, 1, 2, 3].map(
    (idx) => localEffMap[(nonSCands[idx] || candidates[idx])?.id] ?? 0
  );
  const requiredRested = inferRequiredRestedCount(
    candidates.slice(0, 4),
    candidates,
    localEffMap,
    avoidConsecutiveRests
  );
  const topRestSum = avoidConsecutiveRests
    ? candidates.slice(0, 4).reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0)
    : 0;
  const mustInclude = candidates[0];

  const seenKeys = new Set<string>();
  let bestFour = candidates.slice(0, 4);
  let bestBalanced = balanceDoublesFour(
    bestFour[0],
    bestFour[1],
    bestFour[2],
    bestFour[3],
    avoidDuplicatePartners,
    'skill_first'
  );
  let bestScore = Infinity;

  const evalAndRecord = (four: Player[]) => {
    const key = four
      .map((p) => p.id)
      .sort()
      .join('|');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const bal = balanceDoublesFour(
      four[0],
      four[1],
      four[2],
      four[3],
      avoidDuplicatePartners,
      'skill_first'
    );
    const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
    const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
    const diff = Math.abs(sA - sB);

    const spreadPenalty = getSkillFirstTierPenalty(four);
    const pairPenalty =
      getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
      getMatchOverlapPenalty(four, avoidDuplicatePartners) -
      getSameCourtPartnerBonus(four);

    const sortedFourByEff = [...four].sort(
      (a, b) => (localEffMap[a.id] ?? 0) - (localEffMap[b.id] ?? 0)
    );
    let effExcess = 0;
    for (let idx = 0; idx < 4; idx++) {
      const pEff = localEffMap[sortedFourByEff[idx].id] ?? 0;
      const baseEff =
        sortedFourByEff[idx].tier === 'S'
          ? (baseSlotEffs[idx] ?? 0)
          : (baseSlotEffsNonS[idx] ?? 0);
      if (pEff - baseEff > 0.05) {
        effExcess += pEff - baseEff;
      }
    }
    const effPenalty = effExcess * 400000;

    const restedInFour = four.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const fourRestSum = four.reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0);
    const restDeficitPenalty = avoidConsecutiveRests
      ? Math.max(0, requiredRested - restedInFour) * 300000 +
        Math.max(0, topRestSum - fourRestSum) * 150000
      : 0;

    const lateEqualPenalty = getLatePlayerEqualizationPenalty(
      four,
      rosterForCheck,
      localRawMap,
      earliestTime
    );

    const rankSum = four.reduce((sum, p) => sum + (indexMap.get(p.id) ?? 0), 0);
    const hasMust = four.some((p) => p.id === mustInclude.id);
    const mustPenalty = hasMust ? 0 : avoidConsecutiveRests ? 4000 : 0;

    const totalScore =
      spreadPenalty +
      diff * 1500 +
      rankSum * 30 +
      mustPenalty +
      pairPenalty +
      effPenalty +
      restDeficitPenalty +
      lateEqualPenalty;

    if (totalScore < bestScore) {
      bestScore = totalScore;
      bestFour = four;
      bestBalanced = bal;
    }
  };

  // Bucket 1: 동일 급수 4명 (spread === 0)
  for (const tier of TARGET_SAME_TIERS) {
    const tierPool = candidates.filter((p) => p.tier === tier).slice(0, 7);
    if (tierPool.length < 4) continue;
    for (let i = 0; i < tierPool.length - 3; i++) {
      for (let j = i + 1; j < tierPool.length - 2; j++) {
        for (let k = j + 1; k < tierPool.length - 1; k++) {
          for (let l = k + 1; l < tierPool.length; l++) {
            evalAndRecord([tierPool[i], tierPool[j], tierPool[k], tierPool[l]]);
          }
        }
      }
    }
  }

  // Bucket 2: 인접 ±1 급수 조합 (spread === 1: S+A, A+B, B+C, C+D, D+초심)
  for (const [t1, t2] of ADJACENT_TIER_PAIRS) {
    const adjPool = candidates.filter((p) => p.tier === t1 || p.tier === t2).slice(0, 8);
    if (adjPool.length < 4) continue;
    for (let i = 0; i < adjPool.length - 3; i++) {
      for (let j = i + 1; j < adjPool.length - 2; j++) {
        for (let k = j + 1; k < adjPool.length - 1; k++) {
          for (let l = k + 1; l < adjPool.length; l++) {
            evalAndRecord([adjPool[i], adjPool[j], adjPool[k], adjPool[l]]);
          }
        }
      }
    }
  }

  // Bucket 3: 일반 폴백 (동일/±1급수 조합이 불가능한 경우 최소 급수 편차 조합 선택)
  const prioritized = prioritizePartnersForSelection(candidates, Math.min(6, candidates.length));
  const fallbackPool = [
    mustInclude,
    ...prioritized.filter((p) => p.id !== mustInclude.id),
  ].slice(0, Math.min(10, candidates.length));
  for (let i = 0; i < fallbackPool.length - 3; i++) {
    for (let j = i + 1; j < fallbackPool.length - 2; j++) {
      for (let k = j + 1; k < fallbackPool.length - 1; k++) {
        for (let l = k + 1; l < fallbackPool.length; l++) {
          evalAndRecord([fallbackPool[i], fallbackPool[j], fallbackPool[k], fallbackPool[l]]);
        }
      }
    }
  }

  return { chosen: bestFour, teamA: bestBalanced.teamA, teamB: bestBalanced.teamB };
}

/**
 * 실력 우선(skill_first) 모드 전용 혼복 4명(2M + 2F) 선발 함수.
 * 1순위: 같은 급수 4명(spread === 0)
 * 2순위: 같은 급수 부족 시 한 급수 위/아래(±1급수, spread === 1) 조합
 * 3순위: ±1급수 조합도 불가능할 시 최소 급수 편차 폴백
 */
export function selectSkillFirstMixedCandidates(
  males: Player[],
  females: Player[],
  avoidDuplicatePartners: boolean,
  effAssignedMap?: Record<string, number>,
  rawAssignedMap?: Record<string, number>,
  allActivePlayers?: Player[],
  avoidConsecutiveRests?: boolean
): { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] } {
  if (males.length < 2 || females.length < 2) {
    const chosen = [...males.slice(0, 2), ...females.slice(0, 2)];
    const p = chosen;
    return {
      chosen,
      teamA: [p[0], p[1] || p[0]],
      teamB: [p[2] || p[0], p[3] || p[1] || p[0]],
    };
  }

  if (males.length <= 2 && females.length <= 2) {
    const balanced = balanceMixedDoublesFour(
      males[0],
      males[1],
      females[0],
      females[1],
      avoidDuplicatePartners,
      'skill_first'
    );
    return {
      chosen: [males[0], males[1], females[0], females[1]],
      teamA: balanced.teamA,
      teamB: balanced.teamB,
    };
  }

  const combinedCandidates = [...males, ...females];
  const rosterForCheck =
    allActivePlayers && allActivePlayers.length > 0 ? allActivePlayers : combinedCandidates;
  const earliestTime = getEarliestRegistrationTime(rosterForCheck);
  const localRawMap: Record<string, number> = rawAssignedMap || {};
  if (!rawAssignedMap) {
    rosterForCheck.forEach((p) => {
      localRawMap[p.id] = p.gamesPlayed || 0;
    });
  }
  const localEffMap =
    effAssignedMap ||
    computeEffectiveAssignedMap(combinedCandidates, localRawMap, new Set(), rosterForCheck);

  const mIndexMap = new Map<string, number>();
  males.forEach((p, idx) => mIndexMap.set(p.id, idx));
  const fIndexMap = new Map<string, number>();
  females.forEach((p, idx) => fIndexMap.set(p.id, idx));

  const nonSMales = males.filter((p) => p.tier !== 'S');
  const nonSFemales = females.filter((p) => p.tier !== 'S');

  const baseEffM0 = localEffMap[males[0]?.id] ?? 0;
  const baseEffM1 = localEffMap[males[1]?.id] ?? 0;
  const baseEffF0 = localEffMap[females[0]?.id] ?? 0;
  const baseEffF1 = localEffMap[females[1]?.id] ?? 0;

  const baseEffM0NonS = localEffMap[(nonSMales[0] || males[0])?.id] ?? 0;
  const baseEffM1NonS = localEffMap[(nonSMales[1] || males[1])?.id] ?? 0;
  const baseEffF0NonS = localEffMap[(nonSFemales[0] || females[0])?.id] ?? 0;
  const baseEffF1NonS = localEffMap[(nonSFemales[1] || females[1])?.id] ?? 0;

  const requiredRestedM = inferRequiredRestedCount(
    males.slice(0, 2),
    males,
    localEffMap,
    avoidConsecutiveRests
  );
  const requiredRestedF = inferRequiredRestedCount(
    females.slice(0, 2),
    females,
    localEffMap,
    avoidConsecutiveRests
  );
  const topRestSumM = avoidConsecutiveRests
    ? males.slice(0, 2).reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0)
    : 0;
  const topRestSumF = avoidConsecutiveRests
    ? females.slice(0, 2).reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0)
    : 0;

  const mustM = males[0];
  const mustF = females[0];

  const seenKeys = new Set<string>();
  let bestM: [Player, Player] = [males[0], males[1]];
  let bestF: [Player, Player] = [females[0], females[1]];
  let bestBalanced = balanceMixedDoublesFour(
    bestM[0],
    bestM[1],
    bestF[0],
    bestF[1],
    avoidDuplicatePartners,
    'skill_first'
  );
  let bestScore = Infinity;

  const evalMixedAndRecord = (m0: Player, m1: Player, f0: Player, f1: Player) => {
    const four = [m0, m1, f0, f1];
    const key = four
      .map((p) => p.id)
      .sort()
      .join('|');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const bal = balanceMixedDoublesFour(m0, m1, f0, f1, avoidDuplicatePartners, 'skill_first');
    const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
    const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
    const diff = Math.abs(sA - sB);

    const spreadPenalty = getSkillFirstTierPenalty(four);
    const pairPenalty =
      getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
      getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
      getMatchOverlapPenalty(four, avoidDuplicatePartners) -
      getSameCourtPartnerBonus(four);

    const sortedM = [m0, m1].sort((a, b) => (localEffMap[a.id] ?? 0) - (localEffMap[b.id] ?? 0));
    const sortedF = [f0, f1].sort((a, b) => (localEffMap[a.id] ?? 0) - (localEffMap[b.id] ?? 0));

    const refM0 = sortedM[0].tier === 'S' ? baseEffM0 : baseEffM0NonS;
    const refM1 = sortedM[1].tier === 'S' ? baseEffM1 : baseEffM1NonS;
    const refF0 = sortedF[0].tier === 'S' ? baseEffF0 : baseEffF0NonS;
    const refF1 = sortedF[1].tier === 'S' ? baseEffF1 : baseEffF1NonS;

    const exM0 = Math.max(0, (localEffMap[sortedM[0].id] ?? 0) - refM0);
    const exM1 = Math.max(0, (localEffMap[sortedM[1].id] ?? 0) - refM1);
    const exF0 = Math.max(0, (localEffMap[sortedF[0].id] ?? 0) - refF0);
    const exF1 = Math.max(0, (localEffMap[sortedF[1].id] ?? 0) - refF1);
    const totalExcess =
      (exM0 > 0.05 ? exM0 : 0) +
      (exM1 > 0.05 ? exM1 : 0) +
      (exF0 > 0.05 ? exF0 : 0) +
      (exF1 > 0.05 ? exF1 : 0);
    const effPenalty = totalExcess * 400000;

    const restedM = [m0, m1].filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const restedF = [f0, f1].filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const restSumM = (m0.consecutiveRestRounds || 0) + (m1.consecutiveRestRounds || 0);
    const restSumF = (f0.consecutiveRestRounds || 0) + (f1.consecutiveRestRounds || 0);
    const restDeficitPenalty = avoidConsecutiveRests
      ? (Math.max(0, requiredRestedM - restedM) + Math.max(0, requiredRestedF - restedF)) * 300000 +
        (Math.max(0, topRestSumM - restSumM) + Math.max(0, topRestSumF - restSumF)) * 150000
      : 0;

    const lateEqualPenalty = getLatePlayerEqualizationPenalty(
      four,
      rosterForCheck,
      localRawMap,
      earliestTime
    );

    const rankSum =
      (mIndexMap.get(m0.id) ?? 0) +
      (mIndexMap.get(m1.id) ?? 0) +
      (fIndexMap.get(f0.id) ?? 0) +
      (fIndexMap.get(f1.id) ?? 0);
    const hasMustM = m0.id === mustM.id || m1.id === mustM.id;
    const hasMustF = f0.id === mustF.id || f1.id === mustF.id;
    const mustPenalty =
      (hasMustM || !avoidConsecutiveRests ? 0 : 3500) +
      (hasMustF || !avoidConsecutiveRests ? 0 : 3500);

    const totalScore =
      spreadPenalty +
      diff * 1500 +
      rankSum * 30 +
      mustPenalty +
      pairPenalty +
      effPenalty +
      restDeficitPenalty +
      lateEqualPenalty;

    if (totalScore < bestScore) {
      bestScore = totalScore;
      bestM = [m0, m1];
      bestF = [f0, f1];
      bestBalanced = bal;
    }
  };

  // Bucket 1: 동일 급수 혼복 (2M + 2F, spread === 0)
  for (const tier of TARGET_SAME_TIERS) {
    const tierM = males.filter((p) => p.tier === tier).slice(0, 6);
    const tierF = females.filter((p) => p.tier === tier).slice(0, 6);
    if (tierM.length < 2 || tierF.length < 2) continue;
    for (let mi = 0; mi < tierM.length - 1; mi++) {
      for (let mj = mi + 1; mj < tierM.length; mj++) {
        for (let fi = 0; fi < tierF.length - 1; fi++) {
          for (let fj = fi + 1; fj < tierF.length; fj++) {
            evalMixedAndRecord(tierM[mi], tierM[mj], tierF[fi], tierF[fj]);
          }
        }
      }
    }
  }

  // Bucket 2: 인접 ±1 급수 혼복 (2M + 2F, spread === 1)
  for (const [t1, t2] of ADJACENT_TIER_PAIRS) {
    const adjM = males.filter((p) => p.tier === t1 || p.tier === t2).slice(0, 6);
    const adjF = females.filter((p) => p.tier === t1 || p.tier === t2).slice(0, 6);
    if (adjM.length < 2 || adjF.length < 2) continue;
    for (let mi = 0; mi < adjM.length - 1; mi++) {
      for (let mj = mi + 1; mj < adjM.length; mj++) {
        for (let fi = 0; fi < adjF.length - 1; fi++) {
          for (let fj = fi + 1; fj < adjF.length; fj++) {
            evalMixedAndRecord(adjM[mi], adjM[mj], adjF[fi], adjF[fj]);
          }
        }
      }
    }
  }

  // Bucket 3: 일반 폴백
  const poolM = prioritizePartnersForSelection(males, Math.min(4, males.length)).slice(
    0,
    Math.min(8, males.length)
  );
  const poolF = prioritizePartnersForSelection(females, Math.min(4, females.length)).slice(
    0,
    Math.min(8, females.length)
  );
  for (let mi = 0; mi < poolM.length - 1; mi++) {
    for (let mj = mi + 1; mj < poolM.length; mj++) {
      for (let fi = 0; fi < poolF.length - 1; fi++) {
        for (let fj = fi + 1; fj < poolF.length; fj++) {
          evalMixedAndRecord(poolM[mi], poolM[mj], poolF[fi], poolF[fj]);
        }
      }
    }
  }

  return {
    chosen: [...bestM, ...bestF],
    teamA: bestBalanced.teamA,
    teamB: bestBalanced.teamB,
  };
}

export function buildStrictDoublesMatches(
  candidates: Player[],
  maxMatchesToForm: number,
  options: MatchOptions,
  currentRoundNumber: number,
  startCourtNumber: number = 1
): {
  matches: CourtMatch[];
  assignedPlayerIds: string[];
} {
  if (
    currentRoundNumber <= 1 &&
    candidates.every((p) => (p.gamesPlayed || 0) === 0)
  ) {
    resetSameTierUsageTracker();
  }
  const males = candidates.filter((p) => p.gender === 'M');
  const females = candidates.filter((p) => p.gender === 'F');

  const genderPriority = getEffectiveGenderPriority(options);
  const allowMixed = genderPriority !== 'same_gender_first';
  const allowSameGender = genderPriority !== 'mixed_first';

  // Check if same-tier groups exist in MD (4M), WD (4F), or XD (2M+2F)
  const sameTierMD = !allowSameGender
    ? null
    : findFairSameTierSameGender(
        males,
        options.avoidDuplicatePartners,
        undefined,
        undefined,
        candidates,
        options.avoidConsecutiveRests,
        options.mode
      );
  const sameTierWD = !allowSameGender
    ? null
    : findFairSameTierSameGender(
        females,
        options.avoidDuplicatePartners,
        undefined,
        undefined,
        candidates,
        options.avoidConsecutiveRests,
        options.mode
      );
  const sameTierXD = !allowMixed
    ? null
    : findFairSameTierMixedGender(
        males,
        females,
        options.avoidDuplicatePartners,
        undefined,
        undefined,
        candidates,
        options.avoidConsecutiveRests,
        options.mode
      );

  // Search optimal combination of:
  // m = 남복 (4M), w = 여복 (4F), x = 정규 혼복 (2M+2F),
  // x3m = 3:1 혼복 (3M+1F), x3f = 3:1 혼복 (3F+1M)
  let bestM = 0;
  let bestW = 0;
  let bestX = 0;
  let bestX3M = 0;
  let bestX3F = 0;
  let bestTotal = 0;
  let bestScore = -Infinity;

  const maxX =
    !allowMixed
      ? 0
      : Math.min(
          Math.floor(males.length / 2),
          Math.floor(females.length / 2),
          maxMatchesToForm
        );

  // 후보군 상위권 내 지정 파트너 쌍(남+남, 여+여, 남+여) 파악하여 종목 조합 점수에 반영
  const topCandidateLimit = Math.min(candidates.length, maxMatchesToForm * 4 + 4);
  const topPool = candidates.slice(0, topCandidateLimit);
  const topPoolIds = new Set(topPool.map((p) => p.id));
  let mixedPartnerPairsCount = 0;
  let malePartnerPairsCount = 0;
  let femalePartnerPairsCount = 0;
  const countedPartnerIds = new Set<string>();
  for (const p of topPool) {
    if (p.partnerId && topPoolIds.has(p.partnerId) && !countedPartnerIds.has(p.id)) {
      const partner = topPool.find((c) => c.id === p.partnerId);
      if (partner) {
        countedPartnerIds.add(p.id);
        countedPartnerIds.add(partner.id);
        if (p.gender !== partner.gender) {
          mixedPartnerPairsCount++;
        } else if (p.gender === 'M') {
          malePartnerPairsCount++;
        } else {
          femalePartnerPairsCount++;
        }
      }
    }
  }

  const minSameUsage = getMinTargetSameTierUsage();

  for (let x = 0; x <= maxX; x++) {
    const remM1 = males.length - 2 * x;
    const remF1 = females.length - 2 * x;
    const maxM = allowSameGender ? Math.min(Math.floor(remM1 / 4), maxMatchesToForm - x) : 0;

    for (let m = 0; m <= maxM; m++) {
      const remM2 = remM1 - 4 * m;
      const maxW = allowSameGender ? Math.min(Math.floor(remF1 / 4), maxMatchesToForm - x - m) : 0;

      for (let w = 0; w <= maxW; w++) {
        const remF2 = remF1 - 4 * w;

        // Can we form 3M + 1F (3:1)?
        // 옵션설정 복식조편성방식(알고리즘)의 '완전 랜덤'이고 종목 전용(복식우선/혼복우선)이 아닐 때만 3:1 편성 허용
        const allow3to1 = options.mode === 'random' && allowMixed && allowSameGender;
        const maxX3M = allow3to1
          ? Math.min(Math.floor(remM2 / 3), remF2, maxMatchesToForm - x - m - w)
          : 0;

        for (let x3m = 0; x3m <= maxX3M; x3m++) {
          const remM3 = remM2 - 3 * x3m;
          const remF3 = remF2 - x3m;

          // Can we form 3F + 1M (3:1)?
          const maxX3F = allow3to1
            ? Math.min(
                Math.floor(remF3 / 3),
                remM3,
                maxMatchesToForm - x - m - w - x3m
              )
            : 0;

          for (let x3f = 0; x3f <= maxX3F; x3f++) {
            const total = m + w + x + x3m + x3f;
            if (total === 0) continue;

            const remMales = remM3 - x3f;
            const remFemales = remF3 - 3 * x3f;
            const balancePenalty = Math.abs(remMales - remFemales);

            let score = total * 100000;

            // 지정 파트너 쌍이 같은 코트에서 뛸 수 있는 종목 구성에 가산점 부여 (배정률 약 20% 이상 향상)
            if (allowMixed && mixedPartnerPairsCount > 0 && x > 0) {
              score += Math.min(x, mixedPartnerPairsCount) * 32000;
            }
            if (malePartnerPairsCount > 0 && m > 0) {
              score += Math.min(m, malePartnerPairsCount) * 20000;
            }
            if (femalePartnerPairsCount > 0 && w > 0) {
              score += Math.min(w, femalePartnerPairsCount) * 20000;
            }

            // 동일 급수 4명 경기가 가능한 종목 포함 시 가산점 (완전 랜덤 모드 제외)
            if (options.mode !== 'random') {
              if (genderPriority !== 'mixed_first' && sameTierMD && sameTierMD.usageCount <= minSameUsage && m > 0) {
                score += 45000;
              }
              if (genderPriority !== 'mixed_first' && sameTierWD && sameTierWD.usageCount <= minSameUsage && w > 0) {
                score += 45000;
              }
              if (allowMixed && sameTierXD && sameTierXD.usageCount <= minSameUsage && x > 0) {
                score += 45000;
              }
            }

            // Gender parity: measure participation rates between male and female
            const malesUsed = 4 * m + 2 * x + 3 * x3m + x3f;
            const femalesUsed = 4 * w + 2 * x + x3m + 3 * x3f;
            const mRate = males.length > 0 ? malesUsed / males.length : 0;
            const fRate = females.length > 0 ? femalesUsed / females.length : 0;
            const genderDisparity = Math.abs(mRate - fRate);
            if (genderPriority === 'none') {
              score -= genderDisparity * 60000;
            }

            if (genderPriority === 'same_gender_first') {
              // 복식우선: 남복(4M) 및 여복(4F) 전용 (혼복 배제)
              score += (m + w) * 80000 - genderDisparity * 40000;
              if (options.mode === 'skill_first') {
                if (sameTierMD && m > 0) score += 90000;
                if (sameTierWD && w > 0) score += 90000;
              }
            } else if (genderPriority === 'mixed_first') {
              // 혼복우선: 정규 혼복(2남 2여) 전용 편성 (남복·여복 배제)
              score += x * 350000;
              if (options.mode === 'skill_first' && sameTierXD && x > 0) {
                score += 90000;
              }
            } else if (options.mode === 'skill_first') {
              // 실력 우선: 같은 급수 최우선, 부족 시 ±1급수 우선 편성 (동일 급수/인접 급수 종목에 가산점)
              score += (m + w) * 35000 + x * 12000;
              if (sameTierMD && m > 0) score += 90000;
              if (sameTierWD && w > 0) score += 90000;
              if (sameTierXD && x > 0) score += 90000;
            } else if (options.mode === 'balanced') {
              // 실력 밸런스: 급수 밸런스 중심
              score += (m + w) * 40000 + x * 5000;
            } else {
              // 완전 랜덤: 복식(남복·여복) 위주 적절한 혼복 배정 (15게임당 3~4.5게임, 약 25%) (성비 불균형 시 3:1 허용)
              const prevTotal = options.totalSessionMatches ?? 0;
              const prevMixed = options.mixedSessionMatches ?? 0;
              const projectedTotal = prevTotal + total;
              const currentMixedFormed = x + x3m + x3f;
              const projectedMixed = prevMixed + currentMixedFormed;

              // 15게임당 3~4.5게임 목표치 (평균 3.75 / 15 = 0.25)
              const targetMixed = projectedTotal * (3.75 / 15);
              const minMixed = projectedTotal * (3.0 / 15);
              const maxMixed = projectedTotal * (4.5 / 15);

              // 남복·여복 기본 보너스
              score += (m + w) * 35000;

              // 혼복 목표치와의 편차에 따른 점수 부여
              const mixedDiff = Math.abs(projectedMixed - targetMixed);
              score -= mixedDiff * 30000;

              // 상한(4.5게임/15게임) 초과 시 페널티 부여
              if (projectedMixed > maxMixed + 0.5) {
                score -= (projectedMixed - maxMixed) * 50000;
              } else if (projectedMixed < minMixed - 0.5 && currentMixedFormed === 0 && (maxX > 0 || maxX3M > 0 || maxX3F > 0)) {
                // 혼복이 비율에 미달하는 상황에서 혼복을 편성하지 않았을 경우 페널티
                score -= (minMixed - projectedMixed) * 35000;
              } else {
                // 적정 혼복 할당 시 균형 보너스
                score += currentMixedFormed * 22000;
              }
            }
            score -= balancePenalty * 10;

            // Prefer regular MD/WD/XD if same match count is reachable
            if (x3m + x3f > 0) {
              score -= (x3m + x3f) * 12000;
            }

            if (total > bestTotal || (total === bestTotal && score > bestScore)) {
              bestTotal = total;
              bestScore = score;
              bestM = m;
              bestW = w;
              bestX = x;
              bestX3M = x3m;
              bestX3F = x3f;
            }
          }
        }
      }
    }
  }

  if (bestTotal === 0) {
    return { matches: [], assignedPlayerIds: [] };
  }

  // 파트너 우선 선발을 반영한 전체 공정 대기자 풀 유지 (중간 슬라이스로 인해 동일 급수 4번째 선수가 잘리는 현상 방지)
  const malesNeeded = 4 * bestM + 2 * bestX + 3 * bestX3M + 1 * bestX3F;
  const femalesNeeded = 4 * bestW + 2 * bestX + 1 * bestX3M + 3 * bestX3F;

  let remainingMales = [...prioritizePartnersForSelection(males, malesNeeded)];
  let remainingFemales = [...prioritizePartnersForSelection(females, femalesNeeded)];

  const matches: CourtMatch[] = [];
  let currentCourt = startCourtNumber;

  let remMMatches = bestM;
  let remWMatches = bestW;
  let remXMatches = bestX;

  // 남복(MD), 여복(WD), 혼복(XD) 슬롯을 번갈아 생성하여 동일 급수 4명 그룹(B 4명, C 4명, A/D/초심 4명)과 초심~S 혼합 경기가 서로의 후보를 잠식하지 않고 고르게 생성되도록 처리
  while (remMMatches + remWMatches + remXMatches > 0) {
    let nextType: 'MD' | 'WD' | 'XD' | null = null;

    const availSameM =
      remMMatches > 0
        ? findFairSameTierSameGender(
            remainingMales,
            options.avoidDuplicatePartners,
            undefined,
            undefined,
            candidates,
            options.avoidConsecutiveRests,
            options.mode
          )
        : null;
    const availSameW =
      remWMatches > 0
        ? findFairSameTierSameGender(
            remainingFemales,
            options.avoidDuplicatePartners,
            undefined,
            undefined,
            candidates,
            options.avoidConsecutiveRests,
            options.mode
          )
        : null;
    const availSameX =
      remXMatches > 0
        ? findFairSameTierMixedGender(
            remainingMales,
            remainingFemales,
            options.avoidDuplicatePartners,
            undefined,
            undefined,
            candidates,
            options.avoidConsecutiveRests,
            options.mode
          )
        : null;

    if (genderPriority === 'mixed_first' && remXMatches > 0) {
      nextType = 'XD';
    } else if (
      options.mode !== 'random' &&
      (options.mode === 'skill_first' || shouldPreferSameTierMatch())
    ) {
      const sameCandidates: { type: 'MD' | 'WD' | 'XD'; usage: number }[] = [];
      if (availSameM) sameCandidates.push({ type: 'MD', usage: availSameM.usageCount });
      if (availSameW) sameCandidates.push({ type: 'WD', usage: availSameW.usageCount });
      if (availSameX && allowMixed) {
        sameCandidates.push({ type: 'XD', usage: availSameX.usageCount });
      }
      if (sameCandidates.length > 0) {
        sameCandidates.sort((a, b) => a.usage - b.usage);
        nextType = sameCandidates[0].type;
      }
    }

    if (!nextType) {
      if (remMMatches > 0 && remMMatches >= remWMatches && remMMatches >= remXMatches) {
        nextType = 'MD';
      } else if (remWMatches > 0 && remWMatches >= remXMatches) {
        nextType = 'WD';
      } else if (remXMatches > 0) {
        nextType = 'XD';
      } else if (remMMatches > 0) {
        nextType = 'MD';
      } else if (remWMatches > 0) {
        nextType = 'WD';
      }
    }

    if (nextType === 'MD') {
      remMMatches--;
      let balanced: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
      if (options.mode === 'random') {
        balanced = selectRandomFourSameGender(
          remainingMales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      } else if (options.mode === 'skill_first') {
        balanced = selectSkillFirstFourCandidates(
          remainingMales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      } else {
        balanced = selectBalancedFourCandidates(
          remainingMales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      }
      recordFormedMatchTierPattern(balanced.chosen);
      const chosenIds = new Set(balanced.chosen.map((p) => p.id));
      remainingMales = remainingMales.filter((p) => !chosenIds.has(p.id));

      matches.push({
        id: generateId(),
        courtNumber: currentCourt > 0 ? currentCourt++ : 0,
        round: currentRoundNumber,
        teamA: {
          player1Id: balanced.teamA[0].id,
          player2Id: balanced.teamA[1].id,
          score: 0,
        },
        teamB: {
          player1Id: balanced.teamB[0].id,
          player2Id: balanced.teamB[1].id,
          score: 0,
        },
        status: currentCourt > 0 ? 'waiting' : 'queued',
        title: '남복',
      });
    } else if (nextType === 'WD') {
      remWMatches--;
      let balanced: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
      if (options.mode === 'random') {
        balanced = selectRandomFourSameGender(
          remainingFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      } else if (options.mode === 'skill_first') {
        balanced = selectSkillFirstFourCandidates(
          remainingFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      } else {
        balanced = selectBalancedFourCandidates(
          remainingFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      }
      recordFormedMatchTierPattern(balanced.chosen);
      const chosenIds = new Set(balanced.chosen.map((p) => p.id));
      remainingFemales = remainingFemales.filter((p) => !chosenIds.has(p.id));

      matches.push({
        id: generateId(),
        courtNumber: currentCourt > 0 ? currentCourt++ : 0,
        round: currentRoundNumber,
        teamA: {
          player1Id: balanced.teamA[0].id,
          player2Id: balanced.teamA[1].id,
          score: 0,
        },
        teamB: {
          player1Id: balanced.teamB[0].id,
          player2Id: balanced.teamB[1].id,
          score: 0,
        },
        status: currentCourt > 0 ? 'waiting' : 'queued',
        title: '여복',
      });
    } else if (nextType === 'XD') {
      remXMatches--;
      let balanced: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
      if (options.mode === 'random') {
        balanced = selectRandomFourMixedGender(
          remainingMales,
          remainingFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      } else if (options.mode === 'skill_first') {
        balanced = selectSkillFirstMixedCandidates(
          remainingMales,
          remainingFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      } else {
        balanced = selectBalancedMixedCandidates(
          remainingMales,
          remainingFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          candidates,
          options.avoidConsecutiveRests
        );
      }
      recordFormedMatchTierPattern(balanced.chosen);
      const chosenIds = new Set(balanced.chosen.map((p) => p.id));
      remainingMales = remainingMales.filter((p) => !chosenIds.has(p.id));
      remainingFemales = remainingFemales.filter((p) => !chosenIds.has(p.id));

      matches.push({
        id: generateId(),
        courtNumber: currentCourt > 0 ? currentCourt++ : 0,
        round: currentRoundNumber,
        teamA: {
          player1Id: balanced.teamA[0].id,
          player2Id: balanced.teamA[1].id,
          score: 0,
        },
        teamB: {
          player1Id: balanced.teamB[0].id,
          player2Id: balanced.teamB[1].id,
          score: 0,
        },
        status: currentCourt > 0 ? 'waiting' : 'queued',
        title: '혼복',
      });
    }
  }


  // 4. Form 3:1 혼복 (3M + 1F) - 성비 불균형으로 정규 혼복/남복/여복 불가 시
  for (let i = 0; i < bestX3M; i++) {
    const m0 = remainingMales.shift()!;
    const m1 = remainingMales.shift()!;
    const m2 = remainingMales.shift()!;
    const f0 = remainingFemales.shift()!;

    const balanced = balanceThreeAndOne(
      f0,
      [m0, m1, m2],
      options.avoidDuplicatePartners,
      options.mode
    );

    matches.push({
      id: generateId(),
      courtNumber: currentCourt > 0 ? currentCourt++ : 0,
      round: currentRoundNumber,
      teamA: {
        player1Id: balanced.teamA[0].id,
        player2Id: balanced.teamA[1].id,
        score: 0,
      },
      teamB: {
        player1Id: balanced.teamB[0].id,
        player2Id: balanced.teamB[1].id,
        score: 0,
      },
      status: currentCourt > 0 ? 'waiting' : 'queued',
      title: '혼복(3:1)',
    });
  }

  // 5. Form 3:1 혼복 (3F + 1M) - 성비 불균형으로 정규 혼복/남복/여복 불가 시
  for (let i = 0; i < bestX3F; i++) {
    const f0 = remainingFemales.shift()!;
    const f1 = remainingFemales.shift()!;
    const f2 = remainingFemales.shift()!;
    const m0 = remainingMales.shift()!;

    const balanced = balanceThreeAndOne(
      m0,
      [f0, f1, f2],
      options.avoidDuplicatePartners,
      options.mode
    );

    matches.push({
      id: generateId(),
      courtNumber: currentCourt > 0 ? currentCourt++ : 0,
      round: currentRoundNumber,
      teamA: {
        player1Id: balanced.teamA[0].id,
        player2Id: balanced.teamA[1].id,
        score: 0,
      },
      teamB: {
        player1Id: balanced.teamB[0].id,
        player2Id: balanced.teamB[1].id,
        score: 0,
      },
      status: currentCourt > 0 ? 'waiting' : 'queued',
      title: '혼복(3:1)',
    });
  }

  const conflictFreeMatches = enforceMatchExclusionOnMatchBatch(
    matches,
    candidates,
    options
  );

  const assignedPlayerIds = conflictFreeMatches.flatMap((m) => [
    m.teamA.player1Id,
    m.teamA.player2Id,
    m.teamB.player1Id,
    m.teamB.player2Id,
  ]);

  return {
    matches: conflictFreeMatches,
    assignedPlayerIds,
  };
}

/**
 * Helper to check whether a player is eligible for matchmaking:
 * - Must be active (isActive === true)
 * - Must not be resting or in lesson (specialStatus !== 'resting' && specialStatus !== 'lesson')
 * - If last_match:
 *   - Must not have completed their game since last_match was set
 *   - Must not already be playing on an active court
 *   - Must not already have a match in existing queued matches
 */
export function isPlayerEligibleForMatchmaking(
  player: Player,
  activeCourtPlayerIds?: Set<string>,
  existingQueuedMatches?: CourtMatch[]
): boolean {
  if (!player.isActive) return false;
  if (player.attendancePending) return false;
  if (
    player.specialStatus === 'resting' ||
    player.specialStatus === 'lesson' ||
    player.specialStatus === 'exited'
  ) {
    return false;
  }

  if (player.specialStatus === 'last_match') {
    const initialGames = player.lastMatchInitialGamesPlayed ?? player.gamesPlayed;
    const completedSince = Math.max(0, player.gamesPlayed - initialGames);
    if (completedSince > 0) return false;

    if (activeCourtPlayerIds && activeCourtPlayerIds.has(player.id)) return false;

    if (existingQueuedMatches) {
      const inQueue = existingQueuedMatches.some(
        (m) =>
          m.teamA.player1Id === player.id ||
          m.teamA.player2Id === player.id ||
          m.teamB.player1Id === player.id ||
          m.teamB.player2Id === player.id
      );
      if (inQueue) return false;
    }
  }

  return true;
}

/**
 * Core doubles matchmaking engine
 */
export function generateDoublesMatches(
  allPlayers: Player[],
  options: MatchOptions,
  currentRoundNumber: number,
  existingQueuedMatches: CourtMatch[] = [],
  activeMatches: CourtMatch[] = []
): {
  matches: CourtMatch[];
  restingPlayerIds: string[];
  updatedPlayers: Player[];
} {
  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);
  const playersWithHistory = mergeQueuedPartnerHistory(
    allPlayers,
    normalExistingQueue,
    activeMatches
  );
  const activeCourtIds = new Set<string>();
  activeMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });
  const rawActivePlayers = playersWithHistory.filter((p) =>
    isPlayerEligibleForMatchmaking(p, activeCourtIds, existingQueuedMatches)
  );

  if (rawActivePlayers.length < 4) {
    throw new Error('최소 4명의 참가자가 활성화되어 있어야 복식 경기를 생성할 수 있습니다. (휴식중/레슨중/마지막판완료 제외)');
  }

  const specialHoldIds = getSpecialMatchHoldPlayerIds(
    allPlayers,
    activeCourtIds,
    existingQueuedMatches
  );
  const genderPriority = getEffectiveGenderPriority(options);
  const allowMixed = genderPriority !== 'same_gender_first';
  const allowSameGender = genderPriority !== 'mixed_first';
  const nonHoldPlayers = rawActivePlayers.filter((p) => !specialHoldIds.has(p.id));
  const nonHoldMales = nonHoldPlayers.filter((p) => p.gender === 'M');
  const nonHoldFemales = nonHoldPlayers.filter((p) => p.gender === 'F');
  const canFormWithoutHold =
    nonHoldPlayers.length >= 4 &&
    ((allowSameGender && nonHoldMales.length >= 4) ||
      (allowSameGender && nonHoldFemales.length >= 4) ||
      (allowMixed && nonHoldMales.length >= 2 && nonHoldFemales.length >= 2) ||
      (options.mode === 'random' &&
        allowMixed &&
        allowSameGender &&
        nonHoldMales.length >= 1 &&
        nonHoldFemales.length >= 1));

  const activePlayers = canFormWithoutHold ? nonHoldPlayers : rawActivePlayers;

  // Sort candidates by selection priority:
  // 1. Players with fewer effective games played get priority
  // 2. If avoidConsecutiveRests is on, players with higher consecutiveRestRounds get higher priority within the same assignment tier
  // 3. Random shuffle for ties
  const effectiveMap = computeEffectiveAssignedMap(activePlayers);
  const randomizedCandidates = shuffleArray(activePlayers);

  randomizedCandidates.sort((a, b) => {
    const aAssigned = effectiveMap[a.id] ?? a.gamesPlayed;
    const bAssigned = effectiveMap[b.id] ?? b.gamesPlayed;
    // S조는 다른 조(A,B,C,D,E조)보다 더 많은 비율의 배정/진행을 받을 수 있도록 실효 게임 수에 가중치 0.65 적용
    const aEff = a.tier === 'S' ? aAssigned * 0.65 : aAssigned;
    const bEff = b.tier === 'S' ? bAssigned * 0.65 : bAssigned;

    if (Math.abs(aEff - bEff) >= 0.35) {
      return aEff - bEff;
    }

    if (options.avoidConsecutiveRests) {
      const aRested = (a.consecutiveRestRounds || 0) > 0 ? 1 : 0;
      const bRested = (b.consecutiveRestRounds || 0) > 0 ? 1 : 0;
      if (bRested !== aRested) {
        return bRested - aRested;
      }
      if ((b.consecutiveRestRounds || 0) !== (a.consecutiveRestRounds || 0)) {
        return (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0);
      }
    }
    if (aEff !== bEff) {
      return aEff - bEff;
    }
    if (a.tier === 'S' && b.tier !== 'S') return -1;
    if (b.tier === 'S' && a.tier !== 'S') return 1;
    const regDiff = getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
    if (regDiff !== 0) return regDiff;
    return 0;
  });

  const { matches, assignedPlayerIds } = buildStrictDoublesMatches(
    randomizedCandidates,
    options.courtCount,
    options,
    currentRoundNumber,
    1
  );

  if (matches.length === 0) {
    if (hasExcludedPairInGroup(activePlayers)) {
      throw new Error(
        '매칭 차단 설정으로 인해 현재 인원으로 편성 가능한 경기가 없습니다. 참가자를 추가하거나 전체 회원 관리의 매칭 차단 설정을 확인해 주세요.'
      );
    }
    const malesCount = activePlayers.filter((p) => p.gender === 'M').length;
    const femalesCount = activePlayers.filter((p) => p.gender === 'F').length;
    if (genderPriority === 'same_gender_first') {
      throw new Error(
        `복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. (현재 활성: 남 ${malesCount}명, 여 ${femalesCount}명)`
      );
    }
    if (genderPriority === 'mixed_first') {
      throw new Error(
        `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (현재 활성: 남 ${malesCount}명, 여 ${femalesCount}명)`
      );
    }
    throw new Error(
      `복식 경기를 편성하기 위한 대기 인원이 부족합니다. (현재 활성: 남 ${malesCount}명, 여 ${femalesCount}명)`
    );
  }

  const playingIds = new Set(assignedPlayerIds);
  const restingPlayerIds = allPlayers
    .filter((p) => !p.attendancePending && !playingIds.has(p.id))
    .map((p) => p.id);

  // Update consecutive rest counters for all players
  const updatedPlayers = allPlayers.map((player) => {
    if (player.attendancePending) {
      return player;
    }
    if (playingIds.has(player.id)) {
      return {
        ...player,
        consecutiveRestRounds: 0,
      };
    } else {
      return {
        ...player,
        consecutiveRestRounds: player.isActive
          ? player.consecutiveRestRounds + 1
          : player.consecutiveRestRounds,
      };
    }
  });

  return {
    matches,
    restingPlayerIds,
    updatedPlayers,
  };
}

/**
 * Updates player history and win/loss records upon match completion
 */
export function recordCompletedMatch(
  match: CourtMatch,
  players: Player[]
): Player[] {
  const { teamA, teamB, winner } = match;
  const pA1 = teamA.player1Id;
  const pA2 = teamA.player2Id;
  const pB1 = teamB.player1Id;
  const pB2 = teamB.player2Id;

  const scoreA = teamA.score || 0;
  const scoreB = teamB.score || 0;

  const teamAIds = new Set([pA1, pA2]);
  const teamBIds = new Set([pB1, pB2]);

  return players.map((player) => {
    const isTeamA = teamAIds.has(player.id);
    const isTeamB = teamBIds.has(player.id);

    if (!isTeamA && !isTeamB) return player;

    const partnerId = isTeamA
      ? player.id === pA1 ? pA2 : pA1
      : player.id === pB1 ? pB2 : pB1;

    const opponents = (isTeamA ? [pB1, pB2] : [pA1, pA2]).filter(Boolean);

    const isWin = isTeamA ? winner === 'teamA' : winner === 'teamB';
    const isLoss = isTeamA ? winner === 'teamB' : winner === 'teamA';

    const pointsWon = isTeamA ? scoreA : scoreB;
    const pointsLost = isTeamA ? scoreB : scoreA;

    const newPartnerHistory = { ...player.partnerHistory };
    if (partnerId) {
      newPartnerHistory[partnerId] = (newPartnerHistory[partnerId] || 0) + 1;
    }

    const newOpponentHistory = { ...player.opponentHistory };
    for (const oppId of opponents) {
      if (oppId) {
        newOpponentHistory[oppId] = (newOpponentHistory[oppId] || 0) + 1;
      }
    }

    return {
      ...player,
      gamesPlayed: player.gamesPlayed + 1,
      wins: player.wins + (isWin ? 1 : 0),
      losses: player.losses + (isLoss ? 1 : 0),
      totalPointsWon: player.totalPointsWon + pointsWon,
      totalPointsLost: player.totalPointsLost + pointsLost,
      partnerHistory: newPartnerHistory,
      opponentHistory: newOpponentHistory,
      lastPartnerId: partnerId || player.lastPartnerId,
      lastOpponentIds: opponents.length > 0 ? opponents : player.lastOpponentIds,
    };
  });
}

/**
 * Merges partner history, lastPartnerId, opponentHistory, lastOpponentIds,
 * and simulated consecutiveRestRounds across activeMatches and existingQueuedMatches
 * into cloned player objects so that avoidDuplicatePartners and avoidConsecutiveRests
 * work accurately across queued and active court matches without mutating React state players.
 */
export function mergeQueuedPartnerHistory(
  players: Player[],
  existingQueuedMatches: CourtMatch[] = [],
  activeMatches: CourtMatch[] = [],
  courtCount: number = 1
): Player[] {
  const queuedMatchDataMap: Record<
    string,
    {
      partnerId?: string;
      partnerCounts: Record<string, number>;
      opponentIds?: string[];
      opponentCounts: Record<string, number>;
    }
  > = {};

  const ensureEntry = (id: string) => {
    if (!queuedMatchDataMap[id]) {
      queuedMatchDataMap[id] = {
        partnerCounts: {},
        opponentCounts: {},
      };
    }
    return queuedMatchDataMap[id];
  };

  const nonCompletedActive = (activeMatches || []).filter((m) => m && m.status !== 'completed');
  const queueList = (existingQueuedMatches || []).filter((m) => !m.isSpecialMatch);
  const allPriorMatches = [...nonCompletedActive, ...queueList];

  allPriorMatches.forEach((m) => {
    const pA1 = m.teamA?.player1Id;
    const pA2 = m.teamA?.player2Id;
    const pB1 = m.teamB?.player1Id;
    const pB2 = m.teamB?.player2Id;

    if (pA1 && pA2) {
      const e1 = ensureEntry(pA1);
      const e2 = ensureEntry(pA2);
      e1.partnerCounts[pA2] = (e1.partnerCounts[pA2] || 0) + 1;
      e2.partnerCounts[pA1] = (e2.partnerCounts[pA1] || 0) + 1;
      e1.partnerId = pA2;
      e2.partnerId = pB1 ? pA1 : pA1;
    }
    if (pB1 && pB2) {
      const e1 = ensureEntry(pB1);
      const e2 = ensureEntry(pB2);
      e1.partnerCounts[pB2] = (e1.partnerCounts[pB2] || 0) + 1;
      e2.partnerCounts[pB1] = (e2.partnerCounts[pB1] || 0) + 1;
      e1.partnerId = pB2;
      e2.partnerId = pB1;
    }

    const teamA = [pA1, pA2].filter(Boolean);
    const teamB = [pB1, pB2].filter(Boolean);
    teamA.forEach((aId) => {
      const entry = ensureEntry(aId);
      entry.opponentIds = [...teamB];
      teamB.forEach((bId) => {
        entry.opponentCounts[bId] = (entry.opponentCounts[bId] || 0) + 1;
      });
    });
    teamB.forEach((bId) => {
      const entry = ensureEntry(bId);
      entry.opponentIds = [...teamA];
      teamA.forEach((aId) => {
        entry.opponentCounts[aId] = (entry.opponentCounts[aId] || 0) + 1;
      });
    });
  });

  // Simulate consecutiveRestRounds across active courts and existing queued match waves
  const simRestRounds: Record<string, number> = {};
  players.forEach((p) => {
    simRestRounds[p.id] = p.consecutiveRestRounds || 0;
  });

  nonCompletedActive.forEach((m) => {
    [m.teamA?.player1Id, m.teamA?.player2Id, m.teamB?.player1Id, m.teamB?.player2Id]
      .filter(Boolean)
      .forEach((id) => {
        simRestRounds[id] = 0;
      });
  });

  if (queueList.length > 0) {
    const effectiveCourtCount = Math.max(1, courtCount || 1);
    const fullWaves = Math.floor(queueList.length / effectiveCourtCount);
    for (let w = 0; w < fullWaves; w++) {
      const waveSlice = queueList.slice(w * effectiveCourtCount, (w + 1) * effectiveCourtCount);
      const waveIds = new Set<string>();
      waveSlice.forEach((m) => {
        [m.teamA?.player1Id, m.teamA?.player2Id, m.teamB?.player1Id, m.teamB?.player2Id]
          .filter(Boolean)
          .forEach((id) => waveIds.add(id));
      });
      players.forEach((p) => {
        if (waveIds.has(p.id)) {
          simRestRounds[p.id] = 0;
        } else if (isPlayerEligibleForMatchmaking(p)) {
          simRestRounds[p.id] = (simRestRounds[p.id] || 0) + 1;
        }
      });
    }
    const partialSlice = queueList.slice(fullWaves * effectiveCourtCount);
    partialSlice.forEach((m) => {
      [m.teamA?.player1Id, m.teamA?.player2Id, m.teamB?.player1Id, m.teamB?.player2Id]
        .filter(Boolean)
        .forEach((id) => {
          simRestRounds[id] = 0;
        });
    });
  }

  return players.map((p) => {
    const queuedData = queuedMatchDataMap[p.id];
    const mergedPartnerHistory = { ...(p.partnerHistory || {}) };
    const mergedOpponentHistory = { ...(p.opponentHistory || {}) };
    if (queuedData) {
      Object.entries(queuedData.partnerCounts).forEach(([pid, cnt]) => {
        mergedPartnerHistory[pid] = (mergedPartnerHistory[pid] || 0) + cnt;
      });
      Object.entries(queuedData.opponentCounts).forEach(([oid, cnt]) => {
        mergedOpponentHistory[oid] = (mergedOpponentHistory[oid] || 0) + cnt;
      });
    }
    return {
      ...p,
      consecutiveRestRounds: simRestRounds[p.id] ?? (p.consecutiveRestRounds || 0),
      partnerHistory: mergedPartnerHistory,
      opponentHistory: mergedOpponentHistory,
      lastPartnerId: queuedData?.partnerId || p.lastPartnerId,
      lastOpponentIds: queuedData?.opponentIds || p.lastOpponentIds,
    };
  });
}

/**
 * Selects a fair candidate pool for 'random' mode so that only players within the same
 * lowest effective assignment band (and rest priority band when avoidConsecutiveRests is active)
 * are randomly drawn, preventing players with more games from jumping ahead.
 */
function selectFairRandomPool(
  sortedGenderCandidates: Player[],
  minRequired: number,
  effectiveAssignedMap: Record<string, number>,
  rawAssignedMap: Record<string, number>,
  avoidConsecutiveRests: boolean
): Player[] {
  if (sortedGenderCandidates.length <= minRequired) {
    return [...sortedGenderCandidates];
  }

  const getEff = (p: Player) => {
    const raw = effectiveAssignedMap[p.id] ?? (rawAssignedMap[p.id] || 0);
    return p.tier === 'S' ? raw * 0.65 : raw;
  };

  const refCandidate = sortedGenderCandidates[minRequired - 1];
  const refEff = getEff(refCandidate);
  const requireRested =
    avoidConsecutiveRests &&
    sortedGenderCandidates
      .slice(0, minRequired)
      .every((p) => (p.consecutiveRestRounds || 0) > 0);

  const fairPool = sortedGenderCandidates.filter((p, idx) => {
    if (idx < minRequired) return true;
    if (requireRested && (p.consecutiveRestRounds || 0) === 0) return false;
    return getEff(p) <= refEff + 0.45;
  });

  return prioritizePartnersForSelection(
    fairPool.length >= minRequired ? fairPool : sortedGenderCandidates.slice(0, minRequired),
    Math.max(minRequired, fairPool.length),
    effectiveAssignedMap
  );
}

/**
 * Pre-generates upcoming matches for the Game Queue (게임 목록 대기열)
 * without immediately placing them on active courts.
 */
export function generateNextQueuedMatches(
  allPlayers: Player[],
  options: MatchOptions,
  currentRoundNumber: number,
  matchCountToGenerate: number = 1,
  activeCourtPlayerIds: Set<string> = new Set(),
  existingQueuedMatches: CourtMatch[] = [],
  activeMatches: CourtMatch[] = []
): {
  queuedMatches: CourtMatch[];
  assignedPlayerIds: string[];
} {
  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);
  const specialExistingQueue = existingQueuedMatches.filter((m) => Boolean(m.isSpecialMatch));

  const rawActivePlayers = allPlayers.filter((p) =>
    isPlayerEligibleForMatchmaking(p, activeCourtPlayerIds, existingQueuedMatches)
  );

  if (rawActivePlayers.length < 4) {
    throw new Error('최소 4명의 활성 참가자가 필요합니다. (휴식중/레슨중/마지막판완료 제외)');
  }

  if (
    normalExistingQueue.length === 0 &&
    activeMatches.length === 0 &&
    activeCourtPlayerIds.size === 0 &&
    rawActivePlayers.every((p) => (p.gamesPlayed || 0) === 0)
  ) {
    resetSameTierUsageTracker();
  }

  // Clone active players and merge partner history and simulated rest rounds from normalExistingQueue and activeMatches
  const activePlayers = mergeQueuedPartnerHistory(
    rawActivePlayers,
    normalExistingQueue,
    activeMatches,
    options.courtCount
  );

  // Track each player's total current assigned count:
  // gamesPlayed + active court (if playing) + normal queue count
  const playerAssignedCount: Record<string, number> = {};
  activePlayers.forEach((p) => {
    const activeCourtCount = activeCourtPlayerIds.has(p.id) ? 1 : 0;
    const inQueueCount = normalExistingQueue.filter(
      (m) =>
        m.teamA.player1Id === p.id ||
        m.teamA.player2Id === p.id ||
        m.teamB.player1Id === p.id ||
        m.teamB.player2Id === p.id
    ).length;
    playerAssignedCount[p.id] = p.gamesPlayed + activeCourtCount + inQueueCount;
  });

  const queuedMatches: CourtMatch[] = [];
  const assignedPlayerIdsSet = new Set<string>();

  // 15게임당 3~4.5게임(약 25%) 혼복 배정 비율 유지를 위한 세션 경기 수 카운트
  let sessionTotalCount = options.totalSessionMatches ?? normalExistingQueue.length;
  let sessionMixedCount =
    options.mixedSessionMatches ??
    normalExistingQueue.filter((m) => m.title?.includes('혼복')).length;

  const genderPriority = getEffectiveGenderPriority(options);
  const allowMixed = genderPriority !== 'same_gender_first';
  const allowSameGender = genderPriority !== 'mixed_first';
  const effectiveCourtCount = Math.max(1, options.courtCount || 1);

  for (let matchIdx = 0; matchIdx < matchCountToGenerate; matchIdx++) {
    // 현재 일반 대기열 전체 (기존 일반 대기열 + 이번 연속 생성 중 추가된 대기열)
    const allCurrentQueue = [...normalExistingQueue, ...queuedMatches];

    // 현재 코트 개수(effectiveCourtCount)에 비례한 동시 코트 회전 묶음(Wave) 및 최근 (코트수 - 1)개 경기 내 선수 파악:
    // 코트가 C개일 때 연속된 C개의 대기열 경기는 동시에 C개 코트에 투입되므로 동일 선수가 중복 배정되지 않도록 함
    const waveStartIdx =
      Math.floor(allCurrentQueue.length / effectiveCourtCount) * effectiveCourtCount;
    const currentWaveMatches = allCurrentQueue.slice(waveStartIdx);
    const recentWindowMatches =
      effectiveCourtCount > 1 ? allCurrentQueue.slice(-(effectiveCourtCount - 1)) : [];

    const currentCourtWavePlayerIds = new Set<string>();
    [...currentWaveMatches, ...recentWindowMatches].forEach((m) => {
      currentCourtWavePlayerIds.add(m.teamA.player1Id);
      currentCourtWavePlayerIds.add(m.teamA.player2Id);
      currentCourtWavePlayerIds.add(m.teamB.player1Id);
      currentCourtWavePlayerIds.add(m.teamB.player2Id);
    });

    // 직전 코트 웨이브(또는 직전 경기)에 배정되었거나 방금 코트 경기를 마친 선수 파악 (지각/휴식복귀 선수의 연속 게임 배정 방지용)
    const recentQueueWaveMatches = allCurrentQueue.slice(-effectiveCourtCount);
    const lastMatchPlayerIds = new Set<string>();
    recentQueueWaveMatches.forEach((m) => {
      lastMatchPlayerIds.add(m.teamA.player1Id);
      lastMatchPlayerIds.add(m.teamA.player2Id);
      lastMatchPlayerIds.add(m.teamB.player1Id);
      lastMatchPlayerIds.add(m.teamB.player2Id);
    });
    if (allCurrentQueue.length === 0) {
      activePlayers.forEach((p) => {
        if (
          activeCourtPlayerIds.has(p.id) ||
          ((p.consecutiveRestRounds || 0) === 0 &&
            (p.gamesPlayed || 0) > (p.restStartGamesPlayed ?? 0))
        ) {
          lastMatchPlayerIds.add(p.id);
        }
      });
    }

    const recentOrActivePlayerIds = new Set<string>([
      ...activeCourtPlayerIds,
      ...currentCourtWavePlayerIds,
      ...lastMatchPlayerIds,
    ]);
    const effectiveAssignedCount = computeEffectiveAssignedMap(
      activePlayers,
      playerAssignedCount,
      recentOrActivePlayerIds,
      allPlayers
    );

    const specialHoldIds = getSpecialMatchHoldPlayerIds(
      allPlayers,
      activeCourtPlayerIds,
      [...allCurrentQueue, ...specialExistingQueue],
      playerAssignedCount
    );

    const eligibleForMatch = activePlayers.filter(
      (p) => !(p.specialStatus === 'last_match' && assignedPlayerIdsSet.has(p.id))
    );
    const nonHoldCandidates = eligibleForMatch.filter((p) => !specialHoldIds.has(p.id));
    const nonHoldMales = nonHoldCandidates.filter((p) => p.gender === 'M');
    const nonHoldFemales = nonHoldCandidates.filter((p) => p.gender === 'F');
    const canFormWithoutHold =
      nonHoldCandidates.length >= 4 &&
      ((allowSameGender && nonHoldMales.length >= 4) ||
        (allowSameGender && nonHoldFemales.length >= 4) ||
        (allowMixed &&
          nonHoldMales.length >= 2 &&
          nonHoldFemales.length >= 2) ||
        (options.mode === 'random' &&
          allowMixed &&
          allowSameGender &&
          nonHoldMales.length >= 1 &&
          nonHoldFemales.length >= 1));

    if (!canFormWithoutHold) {
      specialHoldIds.forEach((holdId) => {
        if (effectiveAssignedCount[holdId] !== undefined) {
          effectiveAssignedCount[holdId] += 0.85;
        }
      });
    }

    const baseCandidatePool = canFormWithoutHold ? nonHoldCandidates : eligibleForMatch;

    // Sort candidates for this match:
    // 1. Players not already assigned in the current C-court wave get highest priority
    // 2. Late-registered players never get consecutive games or equalize game counts with early arrivals
    // 3. Players with fewer total effective assigned matches get priority
    // 4. Within the same effective assignment band, resting players get preference
    const sortedAllCandidates = [...baseCandidatePool].sort((a, b) => {
      const aInWave = currentCourtWavePlayerIds.has(a.id) ? 1 : 0;
      const bInWave = currentCourtWavePlayerIds.has(b.id) ? 1 : 0;
      if (aInWave !== bInWave) {
        return aInWave - bInWave;
      }

      // 늦게 등록된 선수가 직전 경기에 이미 배정된 경우 연속 게임 배정 원천 차단
      const aIsLate = isLateRegisteredPlayer(a, allPlayers);
      const bIsLate = isLateRegisteredPlayer(b, allPlayers);
      const aLateConsecutive = aIsLate && lastMatchPlayerIds.has(a.id) ? 1 : 0;
      const bLateConsecutive = bIsLate && lastMatchPlayerIds.has(b.id) ? 1 : 0;
      if (aLateConsecutive !== bLateConsecutive) {
        return aLateConsecutive - bLateConsecutive;
      }

      const aEff = effectiveAssignedCount[a.id] ?? (playerAssignedCount[a.id] || 0);
      const bEff = effectiveAssignedCount[b.id] ?? (playerAssignedCount[b.id] || 0);

      // 코트 수 비례 첫 코트 회전 묶음(Wave)에서는 현재 코트에서 뛰고 있지 않은 대기/휴식자를 우선 배정
      if (allCurrentQueue.length < effectiveCourtCount) {
        const aPlaying = activeCourtPlayerIds.has(a.id) ? 1 : 0;
        const bPlaying = activeCourtPlayerIds.has(b.id) ? 1 : 0;
        if (aPlaying !== bPlaying) {
          return aPlaying - bPlaying;
        }
      }

      // 실효 배정 수에 차이가 있을 때는 배정 수가 적은 선수를 최우선 선발하여 특정 선수가 누락되거나 앞지르는 현상 방지
      if (Math.abs(aEff - bEff) >= 0.35) {
        return aEff - bEff;
      }

      // 직전 경기 휴식자 우선 출전 (연속 대기 방지) 활성화 시 (동일 배정 단계 내에서 우선):
      if (options.avoidConsecutiveRests) {
        const aRested = (a.consecutiveRestRounds || 0) > 0 ? 1 : 0;
        const bRested = (b.consecutiveRestRounds || 0) > 0 ? 1 : 0;
        if (bRested !== aRested) {
          return bRested - aRested;
        }
        if ((b.consecutiveRestRounds || 0) !== (a.consecutiveRestRounds || 0)) {
          return (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0);
        }
      }

      if (aEff !== bEff) {
        return aEff - bEff;
      }
      if (a.tier === 'S' && b.tier !== 'S') return -1;
      if (b.tier === 'S' && a.tier !== 'S') return 1;
      const regDiff = getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
      if (Math.abs(regDiff) >= 60000) return regDiff;
      if (!options.avoidConsecutiveRests || options.mode === 'random') {
        return Math.random() - 0.5;
      }
      if (regDiff !== 0) return regDiff;
      return Math.random() - 0.5;
    });

    // 동일 코트 회전 묶음(C개 코트) 내 중복 배정을 방지하기 위해 가능한 경우 비중복 후보군을 우선 사용
    const nonWaveCandidates = sortedAllCandidates.filter(
      (p) => !currentCourtWavePlayerIds.has(p.id)
    );
    const nonWaveMales = nonWaveCandidates.filter((p) => p.gender === 'M');
    const nonWaveFemales = nonWaveCandidates.filter((p) => p.gender === 'F');
    const canFormMatchWithoutWaveDuplicates =
      (allowSameGender && nonWaveMales.length >= 4) ||
      (allowSameGender && nonWaveFemales.length >= 4) ||
      (allowMixed && nonWaveMales.length >= 2 && nonWaveFemales.length >= 2) ||
      (options.mode === 'random' &&
        allowMixed &&
        allowSameGender &&
        nonWaveCandidates.length >= 4 &&
        nonWaveMales.length >= 1 &&
        nonWaveFemales.length >= 1);

    const candidates = canFormMatchWithoutWaveDuplicates
      ? nonWaveCandidates
      : sortedAllCandidates;

    const activeMales = candidates.filter((p) => p.gender === 'M');
    const activeFemales = candidates.filter((p) => p.gender === 'F');

    const sameTierWD = !allowSameGender
      ? null
      : findFairSameTierSameGender(
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests,
          options.mode
        );
    const sameTierMD = !allowSameGender
      ? null
      : findFairSameTierSameGender(
          activeMales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests,
          options.mode
        );
    const sameTierXD =
      !allowMixed
        ? null
        : findFairSameTierMixedGender(
            activeMales,
            activeFemales,
            options.avoidDuplicatePartners,
            effectiveAssignedCount,
            playerAssignedCount,
            allPlayers,
            options.avoidConsecutiveRests,
            options.mode
          );
    const minSameUsage = getMinTargetSameTierUsage();
    const availSameTierList = [sameTierWD, sameTierMD, sameTierXD]
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.usageCount - b.usageCount);
    const lowestAvailableSameTier = availSameTierList[0]?.tier;
    const minAvailSameUsage = availSameTierList[0]?.usageCount ?? Infinity;
    const preferSameTierNow =
      options.mode === 'skill_first'
        ? true
        : options.mode !== 'random' && shouldPreferSameTierMatch(lowestAvailableSameTier);

    const assignmentWeight = 350000;
    const maxAssignedWeight = 200000;

    // 성별 우선순위별 보너스 산출 (없음일 때는 15게임당 3~4.5게임 약 25% 비율 적용)
    let wdBaseBonus = 35000;
    let mdBaseBonus = 35000;
    let xdBonus = 10000;

    if (genderPriority === 'same_gender_first') {
      wdBaseBonus = 60000;
      mdBaseBonus = 60000;
      xdBonus = -1000000;
    } else if (genderPriority === 'mixed_first') {
      // 혼복우선: 정규 혼복(2남 2여) 전용 편성 (남복·여복 배제)
      wdBaseBonus = -1000000;
      mdBaseBonus = -1000000;
      xdBonus = 800000;
    } else {
      // 실력 밸런스 및 완전 랜덤: 복식(남복·여복) 약 75% : 혼복 약 25% (15게임당 3~4.5게임)
      wdBaseBonus = 35000;
      mdBaseBonus = 35000;

      if (activeFemales.length < 4 && activeMales.length < 4) {
        // 남복과 여복 모두 형성이 불가능한 성비(예: 남 2~3명, 여 2~3명)일 때는 혼복 우선
        xdBonus = 50000;
      } else {
        // 남복 또는 여복이 가능한 상태: 15게임당 3~4.5게임 (약 25%) 비율 관리
        const targetMixed = (sessionTotalCount + 1) * (3.75 / 15);
        const minMixed = (sessionTotalCount + 1) * (3.0 / 15);
        const maxMixed = (sessionTotalCount + 1) * (4.5 / 15);

        const deficit = targetMixed - sessionMixedCount;

        if (sessionMixedCount < minMixed || deficit >= 0.5) {
          // 혼복이 할당 비율(15게임당 3~4.5게임)보다 부족한 상황 -> 혼복 우선 편성
          xdBonus = 45000;
        } else if (sessionMixedCount >= maxMixed || deficit <= -0.5) {
          // 혼복이 이미 4.5게임 상한에 도달/초과된 상황 -> 남복/여복 강력 우선
          xdBonus = -30000;
        } else {
          // 정상 비율 범위: 남복/여복 75%가 우세하도록 기본 보너스 유지
          xdBonus = 15000 + deficit * 15000;
        }
      }
    }

    type MatchType = 'MD' | 'WD' | 'XD' | 'X3M' | 'X3F';
    const possibleTypes: {
      type: MatchType;
      score: number;
      preEval?: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
    }[] = [];

    // 1. Can we form 여복 (4 females)?
    if (allowSameGender && activeFemales.length >= 4) {
      let tierBonus = 0;
      let wdEval: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
      if (options.mode === 'skill_first') {
        wdEval = selectSkillFirstFourCandidates(
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        const tA = (TIER_SCORES[wdEval.teamA[0].tier] || 1) + (TIER_SCORES[wdEval.teamA[1].tier] || 1);
        const tB = (TIER_SCORES[wdEval.teamB[0].tier] || 1) + (TIER_SCORES[wdEval.teamB[1].tier] || 1);
        const diff = Math.abs(tA - tB);
        const spread = getFourTierSpread(wdEval.chosen);
        tierBonus =
          (spread === 0 ? 180000 : spread === 1 ? 90000 : -spread * 60000) + (3 - diff) * 3500;
      } else if (options.mode === 'balanced') {
        wdEval = selectBalancedFourCandidates(
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        const tA = (TIER_SCORES[wdEval.teamA[0].tier] || 1) + (TIER_SCORES[wdEval.teamA[1].tier] || 1);
        const tB = (TIER_SCORES[wdEval.teamB[0].tier] || 1) + (TIER_SCORES[wdEval.teamB[1].tier] || 1);
        const diff = Math.abs(tA - tB);
        tierBonus = (3 - diff) * 3500;
      } else {
        wdEval = selectRandomFourSameGender(
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        tierBonus = (Math.random() - 0.5) * 8000;
      }
      const wdChosen = wdEval.chosen;
      const avgAssigned =
        wdChosen.reduce(
          (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
          0
        ) / 4;
      const maxAssigned = Math.max(
        ...wdChosen.map((p) => effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0))
      );
      const restBonus = options.avoidConsecutiveRests
        ? wdChosen.filter((p) => (p.consecutiveRestRounds || 0) > 0).length * 40000 +
          wdChosen.reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0) * 15000
        : 0;
      let sameTierTypeBonus = 0;
      if (
        options.mode !== 'random' &&
        options.mode !== 'skill_first' &&
        preferSameTierNow &&
        sameTierWD &&
        sameTierWD.usageCount === minAvailSameUsage
      ) {
        sameTierTypeBonus = sameTierWD.usageCount <= minSameUsage ? 150000 : 40000;
      } else if (options.mode !== 'random' && options.mode !== 'skill_first' && !isSameTierFour(wdChosen)) {
        const breakPen = wdChosen.reduce(
          (sum, p) => sum + getUnplayedSameTierBreakPenalty(p, baseCandidatePool, playerAssignedCount),
          0
        );
        sameTierTypeBonus -= breakPen;
      }
      const top6Females = activeFemales.slice(0, 6);
      const hasFemalePartnerPair = top6Females.some((f) =>
        activeFemales.some((other) => other.id !== f.id && areDesignatedPartners(f, other))
      );
      const partnerBonus = hasFemalePartnerPair ? 28000 : 0;
      const genderPoolDiffBonus = (activeFemales.length - activeMales.length) * 5000;
      const latePenalty = getLatePlayerEqualizationPenalty(wdChosen, allPlayers, playerAssignedCount) * 0.5;
      const matchDupPenalty =
        (getMatchOverlapPenalty(wdChosen, options.avoidDuplicatePartners) +
          getPairPenalty(wdEval.teamA[0], wdEval.teamA[1], options.avoidDuplicatePartners) +
          getPairPenalty(wdEval.teamB[0], wdEval.teamB[1], options.avoidDuplicatePartners) +
          getOpponentPenalty(wdEval.teamA, wdEval.teamB, options.avoidDuplicatePartners)) *
        0.25;
      possibleTypes.push({
        type: 'WD',
        preEval: wdEval,
        score:
          -avgAssigned * assignmentWeight -
          maxAssigned * maxAssignedWeight +
          wdBaseBonus +
          restBonus +
          tierBonus +
          sameTierTypeBonus +
          partnerBonus +
          genderPoolDiffBonus -
          latePenalty -
          matchDupPenalty,
      });
    }

    // 2. Can we form 남복 (4 males)?
    if (allowSameGender && activeMales.length >= 4) {
      let tierBonus = 0;
      let mdEval: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
      if (options.mode === 'skill_first') {
        mdEval = selectSkillFirstFourCandidates(
          activeMales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        const tA = (TIER_SCORES[mdEval.teamA[0].tier] || 1) + (TIER_SCORES[mdEval.teamA[1].tier] || 1);
        const tB = (TIER_SCORES[mdEval.teamB[0].tier] || 1) + (TIER_SCORES[mdEval.teamB[1].tier] || 1);
        const diff = Math.abs(tA - tB);
        const spread = getFourTierSpread(mdEval.chosen);
        tierBonus =
          (spread === 0 ? 180000 : spread === 1 ? 90000 : -spread * 60000) + (3 - diff) * 3500;
      } else if (options.mode === 'balanced') {
        mdEval = selectBalancedFourCandidates(
          activeMales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        const tA = (TIER_SCORES[mdEval.teamA[0].tier] || 1) + (TIER_SCORES[mdEval.teamA[1].tier] || 1);
        const tB = (TIER_SCORES[mdEval.teamB[0].tier] || 1) + (TIER_SCORES[mdEval.teamB[1].tier] || 1);
        const diff = Math.abs(tA - tB);
        tierBonus = (3 - diff) * 3500;
      } else {
        mdEval = selectRandomFourSameGender(
          activeMales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        tierBonus = (Math.random() - 0.5) * 8000;
      }
      const mdChosen = mdEval.chosen;
      const avgAssigned =
        mdChosen.reduce(
          (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
          0
        ) / 4;
      const maxAssigned = Math.max(
        ...mdChosen.map((p) => effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0))
      );
      const restBonus = options.avoidConsecutiveRests
        ? mdChosen.filter((p) => (p.consecutiveRestRounds || 0) > 0).length * 40000 +
          mdChosen.reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0) * 15000
        : 0;
      let sameTierTypeBonus = 0;
      if (
        options.mode !== 'random' &&
        options.mode !== 'skill_first' &&
        preferSameTierNow &&
        sameTierMD &&
        sameTierMD.usageCount === minAvailSameUsage
      ) {
        sameTierTypeBonus = sameTierMD.usageCount <= minSameUsage ? 150000 : 40000;
      } else if (options.mode !== 'random' && options.mode !== 'skill_first' && !isSameTierFour(mdChosen)) {
        const breakPen = mdChosen.reduce(
          (sum, p) => sum + getUnplayedSameTierBreakPenalty(p, baseCandidatePool, playerAssignedCount),
          0
        );
        sameTierTypeBonus -= breakPen;
      }
      const top6Males = activeMales.slice(0, 6);
      const hasMalePartnerPair = top6Males.some((m) =>
        activeMales.some((other) => other.id !== m.id && areDesignatedPartners(m, other))
      );
      const partnerBonus = hasMalePartnerPair ? 28000 : 0;
      const genderPoolDiffBonus = (activeMales.length - activeFemales.length) * 5000;
      const latePenalty = getLatePlayerEqualizationPenalty(mdChosen, allPlayers, playerAssignedCount) * 0.5;
      const matchDupPenalty =
        (getMatchOverlapPenalty(mdChosen, options.avoidDuplicatePartners) +
          getPairPenalty(mdEval.teamA[0], mdEval.teamA[1], options.avoidDuplicatePartners) +
          getPairPenalty(mdEval.teamB[0], mdEval.teamB[1], options.avoidDuplicatePartners) +
          getOpponentPenalty(mdEval.teamA, mdEval.teamB, options.avoidDuplicatePartners)) *
        0.25;
      possibleTypes.push({
        type: 'MD',
        preEval: mdEval,
        score:
          -avgAssigned * assignmentWeight -
          maxAssigned * maxAssignedWeight +
          mdBaseBonus +
          restBonus +
          tierBonus +
          sameTierTypeBonus +
          partnerBonus +
          genderPoolDiffBonus -
          latePenalty -
          matchDupPenalty,
      });
    }

    // 3. Can we form 혼복 (2 males + 2 females)?
    if (
      allowMixed &&
      activeMales.length >= 2 &&
      activeFemales.length >= 2
    ) {
      let tierBonus = 0;
      let xdEval: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] };
      if (options.mode === 'skill_first') {
        xdEval = selectSkillFirstMixedCandidates(
          activeMales,
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        const tA = (TIER_SCORES[xdEval.teamA[0].tier] || 1) + (TIER_SCORES[xdEval.teamA[1].tier] || 1);
        const tB = (TIER_SCORES[xdEval.teamB[0].tier] || 1) + (TIER_SCORES[xdEval.teamB[1].tier] || 1);
        const diff = Math.abs(tA - tB);
        const spread = getFourTierSpread(xdEval.chosen);
        tierBonus =
          (spread === 0 ? 180000 : spread === 1 ? 90000 : -spread * 60000) + (3 - diff) * 3500;
      } else if (options.mode === 'balanced') {
        xdEval = selectBalancedMixedCandidates(
          activeMales,
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        const tA = (TIER_SCORES[xdEval.teamA[0].tier] || 1) + (TIER_SCORES[xdEval.teamA[1].tier] || 1);
        const tB = (TIER_SCORES[xdEval.teamB[0].tier] || 1) + (TIER_SCORES[xdEval.teamB[1].tier] || 1);
        const diff = Math.abs(tA - tB);
        tierBonus = (3 - diff) * 3500;
      } else {
        xdEval = selectRandomFourMixedGender(
          activeMales,
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        tierBonus = (Math.random() - 0.5) * 8000;
      }
      const xdChosen = xdEval.chosen;
      const avgAssigned =
        xdChosen.reduce(
          (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
          0
        ) / 4;
      const maxAssigned = Math.max(
        ...xdChosen.map((p) => effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0))
      );
      const restBonus = options.avoidConsecutiveRests
        ? xdChosen.filter((p) => (p.consecutiveRestRounds || 0) > 0).length * 40000 +
          xdChosen.reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0) * 15000
        : 0;
      let sameTierTypeBonus = 0;
      if (
        options.mode !== 'random' &&
        options.mode !== 'skill_first' &&
        preferSameTierNow &&
        sameTierXD &&
        sameTierXD.usageCount === minAvailSameUsage
      ) {
        sameTierTypeBonus = sameTierXD.usageCount <= minSameUsage ? 160000 : 45000;
      } else if (options.mode !== 'random' && options.mode !== 'skill_first' && !isSameTierFour(xdChosen)) {
        const breakPen = xdChosen.reduce(
          (sum, p) => sum + getUnplayedSameTierBreakPenalty(p, baseCandidatePool, playerAssignedCount),
          0
        );
        sameTierTypeBonus -= breakPen;
      }
      const top4MalesForXD = activeMales.slice(0, 4);
      const top4FemalesForXD = activeFemales.slice(0, 4);
      const hasMixedPartnerPair =
        top4MalesForXD.some((m) => activeFemales.some((f) => areDesignatedPartners(m, f))) ||
        top4FemalesForXD.some((f) => activeMales.some((m) => areDesignatedPartners(f, m)));
      const partnerBonus = hasMixedPartnerPair ? 35000 : 0;
      const latePenalty =
        getLatePlayerEqualizationPenalty(xdChosen, allPlayers, playerAssignedCount) * 0.5;
      const matchDupPenalty =
        (getMatchOverlapPenalty(xdChosen, options.avoidDuplicatePartners) +
          getPairPenalty(xdEval.teamA[0], xdEval.teamA[1], options.avoidDuplicatePartners) +
          getPairPenalty(xdEval.teamB[0], xdEval.teamB[1], options.avoidDuplicatePartners) +
          getOpponentPenalty(xdEval.teamA, xdEval.teamB, options.avoidDuplicatePartners)) *
        0.25;

      possibleTypes.push({
        type: 'XD',
        preEval: xdEval,
        score:
          -avgAssigned * assignmentWeight -
          maxAssigned * maxAssignedWeight +
          xdBonus +
          restBonus +
          tierBonus +
          sameTierTypeBonus +
          partnerBonus -
          latePenalty -
          matchDupPenalty,
      });
    }

    // 4. Can we form 3:1 혼복 (3 males + 1 female)?
    // 완전 랜덤 모드에서 종목 전용(복식우선/혼복우선)이 아니고 정규 복식(4M/4F/2M2F) 형성이 불가능한 성비 불균형일 때만 허용
    if (
      options.mode === 'random' &&
      allowMixed &&
      allowSameGender &&
      activeMales.length >= 3 &&
      activeFemales.length >= 1 &&
      activeMales.length < 4 &&
      activeFemales.length < 2
    ) {
      const top3Males = activeMales.slice(0, 3);
      const top1Female = activeFemales.slice(0, 1);
      const avgAssigned =
        (top3Males.reduce(
          (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
          0
        ) +
          top1Female.reduce(
            (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
            0
          )) /
        4;
      possibleTypes.push({ type: 'X3M', score: -avgAssigned * 10000 + 30000 });
    }

    // 5. Can we form 3:1 혼복 (3 females + 1 male)?
    // 완전 랜덤 모드에서 종목 전용(복식우선/혼복우선)이 아니고 정규 복식(4M/4F/2M2F) 형성이 불가능한 성비 불균형일 때만 허용
    if (
      options.mode === 'random' &&
      allowMixed &&
      allowSameGender &&
      activeFemales.length >= 3 &&
      activeMales.length >= 1 &&
      activeFemales.length < 4 &&
      activeMales.length < 2
    ) {
      const top3Females = activeFemales.slice(0, 3);
      const top1Male = activeMales.slice(0, 1);
      const avgAssigned =
        (top3Females.reduce(
          (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
          0
        ) +
          top1Male.reduce(
            (s, p) => s + (effectiveAssignedCount[p.id] ?? (playerAssignedCount[p.id] || 0)),
            0
          )) /
        4;
      possibleTypes.push({ type: 'X3F', score: -avgAssigned * 10000 + 30000 });
    }

    if (possibleTypes.length === 0) {
      break;
    }

    possibleTypes.sort((a, b) => b.score - a.score);
    const chosenEntry = possibleTypes[0];
    const chosenType = chosenEntry.type;

    let chosenPlayers: Player[] = [];
    let matchTitle = '경기';
    let teamA: [Player, Player];
    let teamB: [Player, Player];

    if (chosenType === 'MD') {
      matchTitle = '남복';
      const mdRes =
        chosenEntry.preEval ||
        selectBalancedFourCandidates(
          activeMales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
      chosenPlayers = mdRes.chosen;
      teamA = mdRes.teamA;
      teamB = mdRes.teamB;
    } else if (chosenType === 'WD') {
      matchTitle = '여복';
      const wdRes =
        chosenEntry.preEval ||
        selectBalancedFourCandidates(
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
      chosenPlayers = wdRes.chosen;
      teamA = wdRes.teamA;
      teamB = wdRes.teamB;
    } else if (chosenType === 'XD') {
      matchTitle = '혼복';
      const xdRes =
        chosenEntry.preEval ||
        selectBalancedMixedCandidates(
          activeMales,
          activeFemales,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
      chosenPlayers = xdRes.chosen;
      teamA = xdRes.teamA;
      teamB = xdRes.teamB;
    } else if (chosenType === 'X3M') {
      matchTitle = '혼복(3:1)';
      const x3mRes = selectRandomThreeAndOne(
        activeMales,
        activeFemales,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      chosenPlayers = x3mRes.chosen;
      teamA = x3mRes.teamA;
      teamB = x3mRes.teamB;
    } else {
      matchTitle = '혼복(3:1)';
      const x3fRes = selectRandomThreeAndOne(
        activeFemales,
        activeMales,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      chosenPlayers = x3fRes.chosen;
      teamA = x3fRes.teamA;
      teamB = x3fRes.teamB;
    }

    recordFormedMatchTierPattern(chosenPlayers);

    if (chosenType === 'XD' || chosenType === 'X3M' || chosenType === 'X3F') {
      sessionMixedCount++;
    }
    sessionTotalCount++;

    const rawNewMatch: CourtMatch = {
      id: generateId(),
      courtNumber: 0,
      round: currentRoundNumber,
      teamA: {
        player1Id: teamA[0].id,
        player2Id: teamA[1].id,
        score: 0,
      },
      teamB: {
        player1Id: teamB[0].id,
        player2Id: teamB[1].id,
        score: 0,
      },
      status: 'queued',
      title: matchTitle,
      startedAt: Date.now(),
    };

    const newMatch = hasExcludedPairInGroup(chosenPlayers)
      ? enforceMatchExclusionOnSingleMatch(rawNewMatch, activePlayers, options)
      : rawNewMatch;

    if (!newMatch) {
      break;
    }

    const finalChosenIds = [
      newMatch.teamA.player1Id,
      newMatch.teamA.player2Id,
      newMatch.teamB.player1Id,
      newMatch.teamB.player2Id,
    ];
    const finalChosenPlayers = finalChosenIds
      .map((id) => activePlayers.find((p) => p.id === id))
      .filter((p): p is Player => Boolean(p));
    if (finalChosenPlayers.length === 4) {
      chosenPlayers = finalChosenPlayers;
      teamA = [finalChosenPlayers[0], finalChosenPlayers[1]];
      teamB = [finalChosenPlayers[2], finalChosenPlayers[3]];
    }

    queuedMatches.push(newMatch);

    chosenPlayers.forEach((p) => {
      assignedPlayerIdsSet.add(p.id);
      playerAssignedCount[p.id] = (playerAssignedCount[p.id] || 0) + 1;
      p.consecutiveRestRounds = 0;
    });

    // Update in-memory consecutiveRestRounds when a full court wave completes in the queue
    const totalQueueNow = normalExistingQueue.length + queuedMatches.length;
    if (totalQueueNow % effectiveCourtCount === 0) {
      const completedWave = [...normalExistingQueue, ...queuedMatches].slice(-effectiveCourtCount);
      const wavePlayerIds = new Set<string>();
      completedWave.forEach((m) => {
        wavePlayerIds.add(m.teamA.player1Id);
        wavePlayerIds.add(m.teamA.player2Id);
        wavePlayerIds.add(m.teamB.player1Id);
        wavePlayerIds.add(m.teamB.player2Id);
      });
      activePlayers.forEach((ap) => {
        if (wavePlayerIds.has(ap.id)) {
          ap.consecutiveRestRounds = 0;
        } else {
          ap.consecutiveRestRounds = (ap.consecutiveRestRounds || 0) + 1;
        }
      });
    }

    // Update in-memory partner and opponent history for cloned candidate players so subsequent matches in this batch avoid duplicate assigned matches
    updateInMemoryMatchHistory(activePlayers, teamA, teamB);
  }

  const verifiedQueuedMatches = enforceMatchExclusionOnMatchBatch(
    queuedMatches,
    activePlayers,
    options
  );

  if (verifiedQueuedMatches.length === 0) {
    const malesCount = activePlayers.filter((p) => p.gender === 'M').length;
    const femalesCount = activePlayers.filter((p) => p.gender === 'F').length;
    if (activePlayers.length >= 4 && activePlayers.some((p) => (p.excludedPlayerIds?.length || 0) > 0)) {
      throw new Error(
        '매칭 차단 설정으로 인해 현재 출전 가능한 인원으로는 같은 코트에 배정할 수 있는 조합이 없습니다.'
      );
    }
    if (genderPriority === 'same_gender_first') {
      throw new Error(
        `복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. (현재 출전 가능: 남 ${malesCount}명, 여 ${femalesCount}명)`
      );
    }
    if (genderPriority === 'mixed_first') {
      throw new Error(
        `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (현재 출전 가능: 남 ${malesCount}명, 여 ${femalesCount}명)`
      );
    }
    throw new Error(
      `복식 경기를 편성하기 위한 대기 인원이 부족합니다. (현재 출전 가능: 남 ${malesCount}명, 여 ${femalesCount}명)`
    );
  }

  const finalAssignedIds = Array.from(
    new Set(
      verifiedQueuedMatches.flatMap((m) => [
        m.teamA.player1Id,
        m.teamA.player2Id,
        m.teamB.player1Id,
        m.teamB.player2Id,
      ])
    )
  );

  return {
    queuedMatches: verifiedQueuedMatches,
    assignedPlayerIds: finalAssignedIds,
  };
}

/**
 * Automatically draws 4 available players and creates a doubles match for a single court slot.
 */
export function generateSingleCourtMatch(
  allPlayers: Player[],
  options: MatchOptions,
  currentRoundNumber: number,
  courtNumber: number,
  alreadyPlayingPlayerIds: Set<string> = new Set(),
  existingQueuedMatches: CourtMatch[] = [],
  activeMatches: CourtMatch[] = [],
  dryRun: boolean = false
): {
  match: CourtMatch;
  assignedPlayerIds: string[];
} {
  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);

  const rawActivePlayers = allPlayers.filter(
    (p) =>
      !alreadyPlayingPlayerIds.has(p.id) &&
      isPlayerEligibleForMatchmaking(p, alreadyPlayingPlayerIds, existingQueuedMatches)
  );

  if (rawActivePlayers.length < 4) {
    throw new Error('현재 코트에 배정 가능한 대기 선수가 4명 미만입니다. (휴식중/레슨중/마지막판완료 제외)');
  }

  // Calculate each player's normal queued occurrence count and merge queued/active partner history
  const playerQueuedCount: Record<string, number> = {};
  normalExistingQueue.forEach((m) => {
    const pA1 = m.teamA?.player1Id;
    const pA2 = m.teamA?.player2Id;
    const pB1 = m.teamB?.player1Id;
    const pB2 = m.teamB?.player2Id;

    [pA1, pA2, pB1, pB2].forEach((id) => {
      if (id) playerQueuedCount[id] = (playerQueuedCount[id] || 0) + 1;
    });
  });

  const specialHoldIds = getSpecialMatchHoldPlayerIds(
    allPlayers,
    alreadyPlayingPlayerIds,
    existingQueuedMatches
  );

  const genderPriority = getEffectiveGenderPriority(options);
  const allowMixed = genderPriority !== 'same_gender_first';
  const allowSameGender = genderPriority !== 'mixed_first';
  const nonHoldPlayers = rawActivePlayers.filter((p) => !specialHoldIds.has(p.id));
  const nonHoldMales = nonHoldPlayers.filter((p) => p.gender === 'M');
  const nonHoldFemales = nonHoldPlayers.filter((p) => p.gender === 'F');
  const canFormWithoutSpecialHold =
    nonHoldPlayers.length >= 4 &&
    ((allowSameGender && nonHoldMales.length >= 4) ||
      (allowSameGender && nonHoldFemales.length >= 4) ||
      (allowMixed && nonHoldMales.length >= 2 && nonHoldFemales.length >= 2) ||
      (options.mode === 'random' &&
        allowMixed &&
        allowSameGender &&
        nonHoldMales.length >= 1 &&
        nonHoldFemales.length >= 1));

  const activePlayers = canFormWithoutSpecialHold ? nonHoldPlayers : rawActivePlayers;

  const candidatesWithHistory = mergeQueuedPartnerHistory(
    activePlayers,
    normalExistingQueue,
    activeMatches,
    options.courtCount
  );

  const rawAssignedMap: Record<string, number> = {};
  candidatesWithHistory.forEach((p) => {
    rawAssignedMap[p.id] = p.gamesPlayed + (playerQueuedCount[p.id] || 0);
  });

  const effectiveCourtCount = Math.max(1, options.courtCount || 1);
  const recentPlayedOrQueuedIds = new Set<string>([...alreadyPlayingPlayerIds]);
  normalExistingQueue.slice(-effectiveCourtCount).forEach((m) => {
    recentPlayedOrQueuedIds.add(m.teamA.player1Id);
    recentPlayedOrQueuedIds.add(m.teamA.player2Id);
    recentPlayedOrQueuedIds.add(m.teamB.player1Id);
    recentPlayedOrQueuedIds.add(m.teamB.player2Id);
  });
  candidatesWithHistory.forEach((p) => {
    if (
      (p.consecutiveRestRounds || 0) === 0 &&
      (p.gamesPlayed || 0) > (p.restStartGamesPlayed ?? 0)
    ) {
      recentPlayedOrQueuedIds.add(p.id);
    }
  });

  const effectiveAssignedMap = computeEffectiveAssignedMap(
    candidatesWithHistory,
    rawAssignedMap,
    recentPlayedOrQueuedIds,
    allPlayers
  );

  if (!canFormWithoutSpecialHold) {
    specialHoldIds.forEach((holdId) => {
      if (effectiveAssignedMap[holdId] !== undefined) {
        effectiveAssignedMap[holdId] += 0.85;
      }
    });
  }

  // Prioritize resting players fairly:
  // 1. Lowest effective assignment count (gamesPlayed + in queue + latecomer/rest offset)
  // 2. Highest consecutive rest rounds within the same assignment band
  // 3. Lowest gamesPlayed & earlier registration timestamp
  const sortedCandidates = [...candidatesWithHistory].sort((a, b) => {
    const aIsLate = isLateRegisteredPlayer(a, allPlayers);
    const bIsLate = isLateRegisteredPlayer(b, allPlayers);
    const aLateConsecutive = aIsLate && recentPlayedOrQueuedIds.has(a.id) ? 1 : 0;
    const bLateConsecutive = bIsLate && recentPlayedOrQueuedIds.has(b.id) ? 1 : 0;
    if (aLateConsecutive !== bLateConsecutive) {
      return aLateConsecutive - bLateConsecutive;
    }

    const aTotalAssigned = effectiveAssignedMap[a.id] ?? rawAssignedMap[a.id];
    const bTotalAssigned = effectiveAssignedMap[b.id] ?? rawAssignedMap[b.id];
    // S조 가중치(0.65배) 적용
    const aEffAssigned = a.tier === 'S' ? aTotalAssigned * 0.65 : aTotalAssigned;
    const bEffAssigned = b.tier === 'S' ? bTotalAssigned * 0.65 : bTotalAssigned;

    if (Math.abs(aEffAssigned - bEffAssigned) >= 0.35) {
      return aEffAssigned - bEffAssigned;
    }

    // 직전 경기 휴식자 우선 출전 (연속 대기 방지) 활성화 시 (동일 배정 단계 내 우선):
    if (options.avoidConsecutiveRests) {
      // 1. 직전 경기 휴식자(consecutiveRestRounds > 0)를 방금 경기를 마친 선수(consecutiveRestRounds === 0)보다 최우선 선발
      const aRested = (a.consecutiveRestRounds || 0) > 0 ? 1 : 0;
      const bRested = (b.consecutiveRestRounds || 0) > 0 ? 1 : 0;
      if (bRested !== aRested) {
        return bRested - aRested;
      }
      // 2. 휴식 라운드가 더 많은 선수를 우선 출전 (연속 대기 방지)
      if ((b.consecutiveRestRounds || 0) !== (a.consecutiveRestRounds || 0)) {
        return (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0);
      }
    }

    if (aEffAssigned !== bEffAssigned) {
      return aEffAssigned - bEffAssigned;
    }
    const aGames = a.tier === 'S' ? a.gamesPlayed * 0.65 : a.gamesPlayed;
    const bGames = b.tier === 'S' ? b.gamesPlayed * 0.65 : b.gamesPlayed;
    if (aGames !== bGames) {
      return aGames - bGames;
    }
    if (a.tier === 'S' && b.tier !== 'S') return -1;
    if (b.tier === 'S' && a.tier !== 'S') return 1;
    const regDiff = getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
    if (Math.abs(regDiff) >= 60000) return regDiff;
    if (!dryRun && (!options.avoidConsecutiveRests || options.mode === 'random')) {
      return Math.random() - 0.5;
    }
    if (regDiff !== 0) return regDiff;
    return 0;
  });

  const males = sortedCandidates.filter((p) => p.gender === 'M');
  const females = sortedCandidates.filter((p) => p.gender === 'F');

  // Candidate pool size to evaluate combinations (take top candidates of each gender and promote designated partners of top candidates into the pool)
  const POOL_LIMIT = 12;
  const poolMales = prioritizePartnersForSelection(males, POOL_LIMIT, effectiveAssignedMap).slice(
    0,
    Math.min(POOL_LIMIT, males.length)
  );
  const poolFemales = prioritizePartnersForSelection(females, POOL_LIMIT, effectiveAssignedMap).slice(
    0,
    Math.min(POOL_LIMIT, females.length)
  );

  // 상위 대기자의 혼복 지정 파트너가 후보 풀 바깥에 있다면 풀 내부로 합류시켜 같은 코트 배정 기회 보장
  for (const m of males.slice(0, 4)) {
    if (m.partnerId && !poolFemales.some((f) => f.id === m.partnerId)) {
      const fPartner = females.find((f) => f.id === m.partnerId);
      if (fPartner) {
        if (poolFemales.length < POOL_LIMIT) poolFemales.push(fPartner);
        else poolFemales[poolFemales.length - 1] = fPartner;
      }
    }
  }
  for (const f of females.slice(0, 4)) {
    if (f.partnerId && !poolMales.some((m) => m.id === f.partnerId)) {
      const mPartner = males.find((m) => m.id === f.partnerId);
      if (mPartner) {
        if (poolMales.length < POOL_LIMIT) poolMales.push(mPartner);
        else poolMales[poolMales.length - 1] = mPartner;
      }
    }
  }

  // Minimum assigned count within each gender to evaluate fairness without cross-gender distortion
  const nonSMales = males.filter((p) => p.tier !== 'S');
  const nonSFemales = females.filter((p) => p.tier !== 'S');

  const minMaleAssigned =
    males.length > 0
      ? Math.min(...males.map((p) => effectiveAssignedMap[p.id] ?? rawAssignedMap[p.id]))
      : 0;
  const minMaleNonSAssigned =
    nonSMales.length > 0
      ? Math.min(...nonSMales.map((p) => effectiveAssignedMap[p.id] ?? rawAssignedMap[p.id]))
      : minMaleAssigned;

  const minFemaleAssigned =
    females.length > 0
      ? Math.min(...females.map((p) => effectiveAssignedMap[p.id] ?? rawAssignedMap[p.id]))
      : 0;
  const minFemaleNonSAssigned =
    nonSFemales.length > 0
      ? Math.min(...nonSFemales.map((p) => effectiveAssignedMap[p.id] ?? rawAssignedMap[p.id]))
      : minFemaleAssigned;

  // Track session matches for precise Doubles (~75%) vs Mixed (~25%) ratio control (15게임당 3~4.5게임 기준)
  const sessionTotalCount = options.totalSessionMatches ?? existingQueuedMatches.length;
  const sessionMixedCount =
    options.mixedSessionMatches ??
    existingQueuedMatches.filter((m) => m.title?.includes('혼복')).length;

  const sameTierWD = !allowSameGender
    ? null
    : findFairSameTierSameGender(
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests,
        options.mode
      );
  const sameTierMD = !allowSameGender
    ? null
    : findFairSameTierSameGender(
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests,
        options.mode
      );
  const sameTierXD =
    !allowMixed
      ? null
      : findFairSameTierMixedGender(
          males,
          females,
          options.avoidDuplicatePartners,
          effectiveAssignedMap,
          rawAssignedMap,
          allPlayers,
          options.avoidConsecutiveRests,
          options.mode
        );
  const minSameUsage = getMinTargetSameTierUsage();
  const availSameList = [sameTierWD, sameTierMD, sameTierXD]
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.usageCount - b.usageCount);
  const lowestAvailableSameTier = availSameList[0]?.tier;
  const minAvailSameUsage = availSameList[0]?.usageCount ?? Infinity;
  const preferSameTierNow =
    options.mode === 'skill_first'
      ? true
      : options.mode !== 'random' && shouldPreferSameTierMatch(lowestAvailableSameTier);

  // Determine base bonuses for MD, WD, and XD based on genderPriority and session ratio
  let mdBaseBonus = 45000;
  let wdBaseBonus = 45000;
  let xdBaseBonus = 10000;

  if (genderPriority === 'same_gender_first') {
    // 복식우선: 남복(4M) 및 여복(4F) 전용 (혼복 배제)
    mdBaseBonus = 60000;
    wdBaseBonus = 60000;
    xdBaseBonus = -1000000;
  } else if (genderPriority === 'mixed_first') {
    // 혼복우선: 정규 혼복(2남 2여) 전용 편성 (남복·여복 배제)
    mdBaseBonus = -1000000;
    wdBaseBonus = -1000000;
    xdBaseBonus = 800000;
  } else {
    // 실력 밸런스 및 완전 랜덤: 복식(남복·여복) 약 75% : 혼복 약 25% (15게임당 3~4.5게임)
    // 남복 또는 여복 형성이 불가능한 성비 (예: 남 2~3명, 여 2~3명)일 때는 정규 혼복(2M+2F) 우선 편성
    if (males.length < 4 && females.length < 4) {
      xdBaseBonus = 50000;
    } else {
      // 15게임당 3~4.5게임 (평균 3.75/15 = 약 25%) 목표치
      const targetMixed = (sessionTotalCount + 1) * (3.75 / 15);
      const minMixed = (sessionTotalCount + 1) * (3.0 / 15);
      const maxMixed = (sessionTotalCount + 1) * (4.5 / 15);
      const deficit = targetMixed - sessionMixedCount;

      if (sessionMixedCount < minMixed || deficit >= 0.5) {
        // 혼복이 할당 목표치보다 부족함 -> 혼복 우선 보충
        xdBaseBonus = 42000;
      } else if (sessionMixedCount >= maxMixed || deficit <= -0.5) {
        // 혼복이 이미 상한선(4.5게임/15)에 도달/초과됨 -> 남복/여복 강력 우선
        xdBaseBonus = -30000;
      } else {
        // 정상 비율 범위: 남복/여복 75%가 우세하도록 XD는 기본 10,000점 유지
        xdBaseBonus = 10000 + deficit * 15000;
      }
    }

    // 상위 대기자 중 지정 파트너 쌍이 존재할 때 해당 종목 가산점 부여 (같은 코트 배정률 +20% 향상)
    const hasTopMixedPartner =
      males.slice(0, 4).some((m) => poolFemales.some((f) => areDesignatedPartners(m, f))) ||
      females.slice(0, 4).some((f) => poolMales.some((m) => areDesignatedPartners(f, m)));
    if (hasTopMixedPartner) {
      xdBaseBonus += 35000;
    }
    const hasTopMalePartner = males
      .slice(0, 4)
      .some((m) => poolMales.some((other) => other.id !== m.id && areDesignatedPartners(m, other)));
    if (hasTopMalePartner) {
      mdBaseBonus += 20000;
    }
    const hasTopFemalePartner = females
      .slice(0, 4)
      .some((f) => poolFemales.some((other) => other.id !== f.id && areDesignatedPartners(f, other)));
    if (hasTopFemalePartner) {
      wdBaseBonus += 20000;
    }
  }

  // 남복과 여복 간 우선순위: 직전 경기 휴식자 우선 출전(avoidConsecutiveRests) 활성화 시 더 오래 대기했거나 휴식 라운드가 많은 성별에 가산점
  if (options.avoidConsecutiveRests) {
    const avgMaleRests =
      males.slice(0, 4).reduce((sum, p) => sum + p.consecutiveRestRounds, 0) /
      Math.max(1, Math.min(4, males.length));
    const avgFemaleRests =
      females.slice(0, 4).reduce((sum, p) => sum + p.consecutiveRestRounds, 0) /
      Math.max(1, Math.min(4, females.length));
    if (avgMaleRests > avgFemaleRests) {
      mdBaseBonus += (avgMaleRests - avgFemaleRests) * 3000;
    } else if (avgFemaleRests > avgMaleRests) {
      wdBaseBonus += (avgFemaleRests - avgMaleRests) * 3000;
    }
  }

  type EvaluatedOption = {
    type: 'MD' | 'WD' | 'XD' | 'X3M' | 'X3F';
    title: string;
    players: Player[];
    teamA: [Player, Player];
    teamB: [Player, Player];
    tierDiff: number;
    score: number;
  };

  const candidateOptions: EvaluatedOption[] = [];
  const mdRandomTypeJitter = !dryRun && options.mode === 'random' ? (Math.random() - 0.5) * 18000 : 0;
  const wdRandomTypeJitter = !dryRun && options.mode === 'random' ? (Math.random() - 0.5) * 18000 : 0;
  const xdRandomTypeJitter = !dryRun && options.mode === 'random' ? (Math.random() - 0.5) * 18000 : 0;

  const evaluateCandidateFour = (fourPlayers: Player[], type: 'MD' | 'WD' | 'XD', title: string) => {
    let balancedResult: { teamA: [Player, Player]; teamB: [Player, Player] };
    if (type === 'XD') {
      const m = fourPlayers.filter((p) => p.gender === 'M');
      const f = fourPlayers.filter((p) => p.gender === 'F');
      if (m.length !== 2 || f.length !== 2) return;
      balancedResult = balanceMixedDoublesFour(
        m[0],
        m[1],
        f[0],
        f[1],
        options.avoidDuplicatePartners,
        options.mode
      );
    } else {
      balancedResult = balanceDoublesFour(
        fourPlayers[0],
        fourPlayers[1],
        fourPlayers[2],
        fourPlayers[3],
        options.avoidDuplicatePartners,
        options.mode
      );
    }

    const { teamA, teamB } = balancedResult;
    const scoreA = (TIER_SCORES[teamA[0].tier] || 1) + (TIER_SCORES[teamA[1].tier] || 1);
    const scoreB = (TIER_SCORES[teamB[0].tier] || 1) + (TIER_SCORES[teamB[1].tier] || 1);
    const tierDiff = Math.abs(scoreA - scoreB);

    // 1. 성별 내 공정성 평가 (Gender-relative fairness ranking)
    // 지정 파트너와 함께 같은 코트에 배정되는 경우에는 순번 페널티를 완화하여 동반 배정률 향상
    let rankPenalty = 0;
    if (type === 'MD') {
      rankPenalty = fourPlayers.reduce((sum, p) => {
        const hasPartnerInFour = fourPlayers.some((other) => other.id !== p.id && areDesignatedPartners(p, other));
        const rawRank = Math.max(0, males.indexOf(p) - 3);
        return sum + (hasPartnerInFour ? rawRank * 0.3 : rawRank);
      }, 0);
    } else if (type === 'WD') {
      rankPenalty = fourPlayers.reduce((sum, p) => {
        const hasPartnerInFour = fourPlayers.some((other) => other.id !== p.id && areDesignatedPartners(p, other));
        const rawRank = Math.max(0, females.indexOf(p) - 3);
        return sum + (hasPartnerInFour ? rawRank * 0.3 : rawRank);
      }, 0);
    } else if (type === 'XD') {
      rankPenalty = fourPlayers.reduce((sum, p) => {
        const hasPartnerInFour = fourPlayers.some((other) => other.id !== p.id && areDesignatedPartners(p, other));
        const idx = p.gender === 'M' ? males.indexOf(p) : females.indexOf(p);
        const rawRank = Math.max(0, idx - 1);
        return sum + (hasPartnerInFour ? rawRank * 0.3 : rawRank);
      }, 0);
    }

    // 2. 성별 내 초과 배정 게임 수 (Slot-by-slot excess over top available players of that gender)
    // 파트너와 함께 코트에 들어가는 경우 1게임 내외의 소폭 차이는 감점을 대폭 완화
    const getEff = (p: Player) => {
      const e = effectiveAssignedMap[p.id] ?? rawAssignedMap[p.id] ?? 0;
      return p.tier === 'S' ? e * 0.65 : e;
    };
    const mBaseEffs = [0, 1, 2, 3].map((idx) =>
      males[idx] ? getEff(males[idx]) : minMaleAssigned
    );
    const fBaseEffs = [0, 1, 2, 3].map((idx) =>
      females[idx] ? getEff(females[idx]) : minFemaleAssigned
    );
    const mInFour = fourPlayers
      .filter((p) => p.gender === 'M')
      .sort((a, b) => getEff(a) - getEff(b));
    const fInFour = fourPlayers
      .filter((p) => p.gender === 'F')
      .sort((a, b) => getEff(a) - getEff(b));

    let excessAssigned = 0;
    mInFour.forEach((p, idx) => {
      const rawExcess = Math.max(0, getEff(p) - (mBaseEffs[idx] ?? minMaleAssigned));
      const hasPartnerInFour = fourPlayers.some(
        (other) => other.id !== p.id && areDesignatedPartners(p, other)
      );
      excessAssigned += hasPartnerInFour && rawExcess <= 1.5 ? rawExcess * 0.35 : rawExcess;
    });
    fInFour.forEach((p, idx) => {
      const rawExcess = Math.max(0, getEff(p) - (fBaseEffs[idx] ?? minFemaleAssigned));
      const hasPartnerInFour = fourPlayers.some(
        (other) => other.id !== p.id && areDesignatedPartners(p, other)
      );
      excessAssigned += hasPartnerInFour && rawExcess <= 1.5 ? rawExcess * 0.35 : rawExcess;
    });

    const avgEffAssigned =
      fourPlayers.reduce((sum, p) => sum + getEff(p), 0) / Math.max(1, fourPlayers.length);
    const maxEffAssigned = Math.max(...fourPlayers.map((p) => getEff(p)));

    const totalRests = fourPlayers.reduce((sum, p) => sum + p.consecutiveRestRounds, 0);
    const lateEqualPenalty = getLatePlayerEqualizationPenalty(
      fourPlayers,
      allPlayers,
      rawAssignedMap,
      undefined,
      recentPlayedOrQueuedIds
    );

    let score = 0;

    // 공정성 점수 반영: 적게 뛴 선수 및 오래 쉰 선수 우선 배정
    score -= excessAssigned * 80000;
    score -= avgEffAssigned * 350000;
    score -= maxEffAssigned * 200000;
    // 늦게 등록되었거나 휴식 후 복귀한 선수가 일찍 온 선수와 동일한 게임 수가 되거나 연속 경기에 배정되는 경우 강력 페널티 부여
    score -= lateEqualPenalty;
    if (options.avoidConsecutiveRests) {
      score += totalRests * 30000;
      const restedInFour = fourPlayers.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
      if (type === 'MD') {
        const reqMD = inferRequiredRestedCount(poolMales.slice(0, 4), males, effectiveAssignedMap, true);
        const topRestMD = poolMales.slice(0, 4).reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
        score -= Math.max(0, reqMD - restedInFour) * 300000;
        score -= Math.max(0, topRestMD - totalRests) * 150000;
      } else if (type === 'WD') {
        const reqWD = inferRequiredRestedCount(poolFemales.slice(0, 4), females, effectiveAssignedMap, true);
        const topRestWD = poolFemales.slice(0, 4).reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
        score -= Math.max(0, reqWD - restedInFour) * 300000;
        score -= Math.max(0, topRestWD - totalRests) * 150000;
      } else if (type === 'XD') {
        const reqM = inferRequiredRestedCount(poolMales.slice(0, 2), males, effectiveAssignedMap, true);
        const reqF = inferRequiredRestedCount(poolFemales.slice(0, 2), females, effectiveAssignedMap, true);
        const restedM = fourPlayers.filter((p) => p.gender === 'M' && (p.consecutiveRestRounds || 0) > 0).length;
        const restedF = fourPlayers.filter((p) => p.gender === 'F' && (p.consecutiveRestRounds || 0) > 0).length;
        const topRestM = poolMales.slice(0, 2).reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
        const topRestF = poolFemales.slice(0, 2).reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
        const curRestM = fourPlayers.filter((p) => p.gender === 'M').reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
        const curRestF = fourPlayers.filter((p) => p.gender === 'F').reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
        score -= (Math.max(0, reqM - restedM) + Math.max(0, reqF - restedF)) * 300000;
        score -= (Math.max(0, topRestM - curRestM) + Math.max(0, topRestF - curRestF)) * 150000;
      }
    }

    const allSame = isSameTierFour(fourPlayers);
    const tierSpread = getFourTierSpread(fourPlayers);

    if (options.mode !== 'random') {
      if (options.avoidConsecutiveRests) {
        score -=
          options.mode === 'skill_first' && tierSpread <= 1
            ? rankPenalty * 1500
            : preferSameTierNow && allSame
            ? rankPenalty * 2000
            : rankPenalty * 15000;

        // 전체 대기 1순위 선수 (가장 오래 쉰 선수) 포함 시 강력한 가산점
        if (sortedCandidates.length > 0 && fourPlayers.some((p) => p.id === sortedCandidates[0].id)) {
          score += options.mode === 'skill_first' ? 15000 : 40000;
        }

        // 각 성별 대기 1순위 포함 가산점 (남복/여복/혼복 동등)
        if (type === 'MD' && poolMales.length > 0 && fourPlayers.some((p) => p.id === poolMales[0].id)) {
          score += options.mode === 'skill_first' ? 12000 : 30000;
        }
        if (type === 'WD' && poolFemales.length > 0 && fourPlayers.some((p) => p.id === poolFemales[0].id)) {
          score += options.mode === 'skill_first' ? 12000 : 30000;
        }
        if (type === 'XD') {
          if (poolMales.length > 0 && fourPlayers.some((p) => p.id === poolMales[0].id)) {
            score += options.mode === 'skill_first' ? 6000 : 15000;
          }
          if (poolFemales.length > 0 && fourPlayers.some((p) => p.id === poolFemales[0].id)) {
            score += options.mode === 'skill_first' ? 6000 : 15000;
          }
        }
      } else {
        // 직전 경기 휴식자 우선 출전 비체크 시: 동일 게임 수 내에서는 급수 밸런스/중복 방지가 우선 작동하도록 소폭의 순번 타이브레이커만 적용
        score -= rankPenalty * 25;
      }
    }

    // 동일 급수 4명(A 4명, B 4명, C 4명, D 4명, 초심 4명) 및 초심~S 혼합 경기 교차 보너스 (완전 랜덤 제외)
    if (options.mode !== 'random' && options.mode !== 'skill_first') {
      if (preferSameTierNow && allSame && excessAssigned <= 0.25 && lateEqualPenalty === 0) {
        const tUsage = getSameTierUsageCount(fourPlayers[0].tier);
        if (
          tUsage === minAvailSameUsage &&
          !(genderPriority === 'mixed_first' && (type === 'MD' || type === 'WD'))
        ) {
          score += 240000 - tUsage * 30000;
        }
      } else if (!preferSameTierNow) {
        if (allSame) {
          score -= 45000;
        } else {
          for (const p of fourPlayers) {
            score -= getUnplayedSameTierBreakPenalty(p, allPlayers, rawAssignedMap);
          }
        }
      }
    }

    // 종목별 기본 보너스 (남복/여복 75% : 혼복 25% 가이드라인 반영)
    if (type === 'MD') score += mdBaseBonus;
    else if (type === 'WD') score += wdBaseBonus;
    else if (type === 'XD') score += xdBaseBonus;

    // 이전 배정 경기(파트너+상대+4인 구성) 중복 페널티 및 지정 클럽 파트너 보너스 + 같은 코트 동반 배정 보너스 반영
    const pairPenalty =
      getPairPenalty(teamA[0], teamA[1], options.avoidDuplicatePartners) +
      getPairPenalty(teamB[0], teamB[1], options.avoidDuplicatePartners) +
      getOpponentPenalty(teamA, teamB, options.avoidDuplicatePartners) +
      getMatchOverlapPenalty(fourPlayers, options.avoidDuplicatePartners);
    score -= pairPenalty;
    score += getSameCourtPartnerBonus(fourPlayers);

    // 급수 밸런스(tierDiff) 및 실력 우선(tierSpread) 반영
    if (options.mode === 'skill_first') {
      if (tierSpread === 0) {
        // 1순위: 같은 급수 4명 최우선
        score += 240000;
      } else if (tierSpread === 1) {
        // 2순위: 같은 급수 부족 시 한 급수 위/아래(±1급수) 매칭
        score += 120000;
      } else {
        // 3순위: ±1급수도 불가능할 때만 최소 편차 폴백
        score -= (tierSpread - 1) * 140000;
      }
      score -= tierDiff * 12000;
      if (tierDiff === 0) score += 20000;
      else if (tierDiff === 1) score += 12000;
    } else if (options.mode === 'balanced') {
      score -= tierDiff * 12000;
      if (tierDiff === 0) score += 20000;
      else if (tierDiff === 1) score += 12000;
      else if (tierDiff === 2) score += 5000;
      else score -= (tierDiff - 2) * 10000;
    } else {
      // options.mode === 'random': 완전 랜덤 무작위 추첨 (급수 차이 감점 없음, 조합 개수 비대칭 보정)
      const typeJitter =
        type === 'MD' ? mdRandomTypeJitter : type === 'WD' ? wdRandomTypeJitter : xdRandomTypeJitter;
      score += typeJitter + (dryRun ? 0 : (Math.random() - 0.5) * 12000);
    }

    candidateOptions.push({
      type,
      title,
      players: fourPlayers,
      teamA,
      teamB,
      tierDiff,
      score,
    });
  };

  // 1. Evaluate Men's Doubles (남복 4M)
  if (allowSameGender && poolMales.length >= 4) {
    for (let i = 0; i < poolMales.length - 3; i++) {
      for (let j = i + 1; j < poolMales.length - 2; j++) {
        for (let k = j + 1; k < poolMales.length - 1; k++) {
          for (let l = k + 1; l < poolMales.length; l++) {
            evaluateCandidateFour(
              [poolMales[i], poolMales[j], poolMales[k], poolMales[l]],
              'MD',
              '남복'
            );
          }
        }
      }
    }
  }

  // 2. Evaluate Women's Doubles (여복 4F)
  if (allowSameGender && poolFemales.length >= 4) {
    for (let i = 0; i < poolFemales.length - 3; i++) {
      for (let j = i + 1; j < poolFemales.length - 2; j++) {
        for (let k = j + 1; k < poolFemales.length - 1; k++) {
          for (let l = k + 1; l < poolFemales.length; l++) {
            evaluateCandidateFour(
              [poolFemales[i], poolFemales[j], poolFemales[k], poolFemales[l]],
              'WD',
              '여복'
            );
          }
        }
      }
    }
  }

  // 3. Evaluate Mixed Doubles (혼복 2M + 2F)
  if (
    allowMixed &&
    poolMales.length >= 2 &&
    poolFemales.length >= 2
  ) {
    for (let i = 0; i < poolMales.length - 1; i++) {
      for (let j = i + 1; j < poolMales.length; j++) {
        for (let k = 0; k < poolFemales.length - 1; k++) {
          for (let l = k + 1; l < poolFemales.length; l++) {
            const fourCand = [poolMales[i], poolMales[j], poolFemales[k], poolFemales[l]];
            evaluateCandidateFour(fourCand, 'XD', '혼복');
          }
        }
      }
    }
  }

  // 3.5. 실력 우선(skill_first) 모드에서는 POOL_LIMIT 바깥에 있는 동일 급수/±1급수 최적 조합도 전체 대기자 풀에서 반드시 후보에 포함
  if (options.mode === 'skill_first') {
    if (allowSameGender && males.length >= 4) {
      const bestSkillMD = selectSkillFirstFourCandidates(
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      evaluateCandidateFour(bestSkillMD.chosen, 'MD', '남복');
    }
    if (allowSameGender && females.length >= 4) {
      const bestSkillWD = selectSkillFirstFourCandidates(
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      evaluateCandidateFour(bestSkillWD.chosen, 'WD', '여복');
    }
    if (allowMixed && males.length >= 2 && females.length >= 2) {
      const bestSkillXD = selectSkillFirstMixedCandidates(
        males,
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      evaluateCandidateFour(bestSkillXD.chosen, 'XD', '혼복');
    }
  }

  // 4. In random mode: 종목 전용(복식우선/혼복우선)이 아니고 정규 복식(4M/4F/2M2F) 형성이 불가능한 성비 불균형 시 3:1 (3M+1F or 3F+1M) 후보 평가
  if (options.mode === 'random' && allowMixed && allowSameGender) {
    if (poolMales.length >= 3 && poolFemales.length >= 1 && poolFemales.length < 2 && poolMales.length < 4) {
      const x3mRes = selectRandomThreeAndOne(
        poolMales,
        poolFemales,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      candidateOptions.push({
        type: 'X3M',
        title: '혼복(3:1)',
        players: x3mRes.chosen,
        teamA: x3mRes.teamA,
        teamB: x3mRes.teamB,
        tierDiff: 0,
        score: 30000 + (dryRun ? 0 : (Math.random() - 0.5) * 40000),
      });
    }
    if (poolFemales.length >= 3 && poolMales.length >= 1 && poolMales.length < 2 && poolFemales.length < 4) {
      const x3fRes = selectRandomThreeAndOne(
        poolFemales,
        poolMales,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      candidateOptions.push({
        type: 'X3F',
        title: '혼복(3:1)',
        players: x3fRes.chosen,
        teamA: x3fRes.teamA,
        teamB: x3fRes.teamB,
        tierDiff: 0,
        score: 30000 + (dryRun ? 0 : (Math.random() - 0.5) * 40000),
      });
    }
  }

  // 5. Fallback if no pure standard 4M, 4F, or 2M+2F can be formed from pool:
  // (e.g. only 3 males and 1 female, and options.mode === 'random' and allowMixed && allowSameGender)
  if (candidateOptions.length === 0 && options.mode === 'random' && allowMixed && allowSameGender) {
    if (males.length >= 3 && females.length >= 1) {
      const x3mRes = selectRandomThreeAndOne(
        males,
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      candidateOptions.push({
        type: 'X3M',
        title: '혼복(3:1)',
        players: x3mRes.chosen,
        teamA: x3mRes.teamA,
        teamB: x3mRes.teamB,
        tierDiff: 0,
        score: 0,
      });
    } else if (females.length >= 3 && males.length >= 1) {
      const x3fRes = selectRandomThreeAndOne(
        females,
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedMap,
        rawAssignedMap,
        allPlayers,
        options.avoidConsecutiveRests
      );
      candidateOptions.push({
        type: 'X3F',
        title: '혼복(3:1)',
        players: x3fRes.chosen,
        teamA: x3fRes.teamA,
        teamB: x3fRes.teamB,
        tierDiff: 0,
        score: 0,
      });
    }
  }

  if (candidateOptions.length === 0) {
    if (genderPriority === 'same_gender_first') {
      throw new Error(
        `복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. (대기 중: 남 ${males.length}명, 여 ${females.length}명)`
      );
    }
    if (genderPriority === 'mixed_first') {
      throw new Error(
        `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (대기 중: 남 ${males.length}명, 여 ${females.length}명)`
      );
    }
    throw new Error(
      `복식(남복, 여복, 혼복) 구성이 가능한 대기 선수가 부족합니다. (대기 중: 남 ${males.length}명, 여 ${females.length}명)`
    );
  }

  candidateOptions.sort((a, b) => {
    const aExcluded = countExcludedPairsInGroup(a.players);
    const bExcluded = countExcludedPairsInGroup(b.players);
    if (aExcluded !== bExcluded) return aExcluded - bExcluded;
    return b.score - a.score;
  });
  const best = candidateOptions[0];

  const rawMatch: CourtMatch = {
    id: generateId(),
    courtNumber,
    round: currentRoundNumber,
    teamA: {
      player1Id: best.teamA[0].id,
      player2Id: best.teamA[1].id,
      score: 0,
    },
    teamB: {
      player1Id: best.teamB[0].id,
      player2Id: best.teamB[1].id,
      score: 0,
    },
    status: 'waiting',
    title: best.title,
    startedAt: Date.now(),
  };

  const match = hasExcludedPairInGroup(best.players)
    ? enforceMatchExclusionOnSingleMatch(rawMatch, sortedCandidates, options)
    : rawMatch;

  if (!match) {
    throw new Error(
      '매칭 차단 설정으로 인해 현재 대기 인원으로는 같은 코트에 배정할 수 있는 조합이 없습니다.'
    );
  }

  const finalIds = [
    match.teamA.player1Id,
    match.teamA.player2Id,
    match.teamB.player1Id,
    match.teamB.player2Id,
  ];
  const finalPlayers = finalIds
    .map((id) => sortedCandidates.find((p) => p.id === id))
    .filter((p): p is Player => Boolean(p));

  if (!dryRun && finalPlayers.length === 4) {
    recordFormedMatchTierPattern(finalPlayers);
  }

  return {
    match,
    assignedPlayerIds: finalIds,
  };
}

/**
 * Helper to pick supplementary candidates from pool that achieve the best tier balance
 */
function pickBestSupplementaryCandidates(
  selected: Player[],
  candidates: Player[],
  neededCount: number,
  isMixed: boolean,
  avoidDuplicatePartners: boolean,
  avoidConsecutiveRests: boolean = true,
  mode: MatchmakingMode = 'balanced'
): Player[] {
  if (candidates.length <= neededCount) {
    return candidates.slice(0, neededCount);
  }

  let pool: Player[];
  if (mode === 'skill_first' && selected.length > 0) {
    const selectedScores = selected.map((p) => TIER_SCORES[p.tier] || 1);
    const minSel = Math.min(...selectedScores);
    const maxSel = Math.max(...selectedScores);
    const byProximity = [...candidates].sort((a, b) => {
      const aScore = TIER_SCORES[a.tier] || 1;
      const bScore = TIER_SCORES[b.tier] || 1;
      const aSpread = Math.max(maxSel, aScore) - Math.min(minSel, aScore);
      const bSpread = Math.max(maxSel, bScore) - Math.min(minSel, bScore);
      if (aSpread !== bSpread) return aSpread - bSpread;
      return candidates.indexOf(a) - candidates.indexOf(b);
    });
    const combined: Player[] = [];
    const seen = new Set<string>();
    for (const p of [...byProximity.slice(0, 10), ...prioritizePartnersForSelection(candidates, 8).slice(0, 8)]) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        combined.push(p);
      }
    }
    pool = combined.slice(0, Math.min(12, combined.length));
  } else {
    pool = prioritizePartnersForSelection(candidates, 8).slice(0, Math.min(8, candidates.length));
  }

  const topRestedCount = avoidConsecutiveRests
    ? candidates.slice(0, neededCount).filter((p) => (p.consecutiveRestRounds || 0) > 0).length
    : 0;
  const topRestSum = avoidConsecutiveRests
    ? candidates.slice(0, neededCount).reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0)
    : 0;
  const getRestPenalty = (picked: Player[]) => {
    if (!avoidConsecutiveRests) return 0;
    const pickedRested = picked.filter((p) => (p.consecutiveRestRounds || 0) > 0).length;
    const pickedRestSum = picked.reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0);
    return (
      Math.max(0, topRestedCount - pickedRested) * 300000 +
      Math.max(0, topRestSum - pickedRestSum) * 150000
    );
  };

  if (neededCount === 1) {
    let best = [pool[0]];
    let bestScore = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const four = [...selected, pool[i]];
      let diff = 0;
      let penalty = 0;
      if (
        isMixed &&
        four.filter((p) => p.gender === 'M').length === 2 &&
        four.filter((p) => p.gender === 'F').length === 2
      ) {
        const m = four.filter((p) => p.gender === 'M');
        const f = four.filter((p) => p.gender === 'F');
        const bal = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], avoidDuplicatePartners, mode);
        const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
        const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
        diff = Math.abs(sA - sB);
        penalty =
          getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
          getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
          getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
          getMatchOverlapPenalty(four, avoidDuplicatePartners) -
          getSameCourtPartnerBonus(four);
      } else if (four.length === 4) {
        const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], avoidDuplicatePartners, mode);
        const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
        const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
        diff = Math.abs(sA - sB);
        penalty =
          getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
          getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
          getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
          getMatchOverlapPenalty(four, avoidDuplicatePartners) -
          getSameCourtPartnerBonus(four);
      }
      const spreadPen = mode === 'skill_first' ? getSkillFirstTierPenalty(four) : 0;
      const candIdx = Math.max(0, candidates.indexOf(pool[i]));
      const score = spreadPen + diff * 1000 + candIdx * 5 + penalty + getRestPenalty([pool[i]]);
      if (score < bestScore) {
        bestScore = score;
        best = [pool[i]];
      }
    }
    return best;
  }

  if (neededCount === 2) {
    let best = [pool[0], pool[1]];
    let bestScore = Infinity;
    for (let i = 0; i < pool.length - 1; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const four = [...selected, pool[i], pool[j]];
        let diff = 0;
        let penalty = 0;
        if (
          isMixed &&
          four.filter((p) => p.gender === 'M').length === 2 &&
          four.filter((p) => p.gender === 'F').length === 2
        ) {
          const m = four.filter((p) => p.gender === 'M');
          const f = four.filter((p) => p.gender === 'F');
          const bal = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], avoidDuplicatePartners, mode);
          const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
          const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
          diff = Math.abs(sA - sB);
          penalty =
            getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
            getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
            getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
            getMatchOverlapPenalty(four, avoidDuplicatePartners) -
            getSameCourtPartnerBonus(four);
        } else if (four.length === 4) {
          const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], avoidDuplicatePartners, mode);
          const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
          const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
          diff = Math.abs(sA - sB);
          penalty =
            getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
            getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
            getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
            getMatchOverlapPenalty(four, avoidDuplicatePartners) -
            getSameCourtPartnerBonus(four);
        }
        const spreadPen = mode === 'skill_first' ? getSkillFirstTierPenalty(four) : 0;
        const candIdxSum = Math.max(0, candidates.indexOf(pool[i])) + Math.max(0, candidates.indexOf(pool[j]));
        const score = spreadPen + diff * 1000 + candIdxSum * 5 + penalty + getRestPenalty([pool[i], pool[j]]);
        if (score < bestScore) {
          bestScore = score;
          best = [pool[i], pool[j]];
        }
      }
    }
    return best;
  }

  if (neededCount === 3) {
    let best = [pool[0], pool[1], pool[2]];
    let bestScore = Infinity;
    for (let i = 0; i < pool.length - 2; i++) {
      for (let j = i + 1; j < pool.length - 1; j++) {
        for (let k = j + 1; k < pool.length; k++) {
          const four = [...selected, pool[i], pool[j], pool[k]];
          const bal = balanceDoublesFour(four[0], four[1], four[2], four[3], avoidDuplicatePartners, mode);
          const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
          const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
          const diff = Math.abs(sA - sB);
          const penalty =
            getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
            getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
            getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
            getMatchOverlapPenalty(four, avoidDuplicatePartners) -
            getSameCourtPartnerBonus(four);
          const spreadPen = mode === 'skill_first' ? getSkillFirstTierPenalty(four) : 0;
          const candIdxSum =
            Math.max(0, candidates.indexOf(pool[i])) +
            Math.max(0, candidates.indexOf(pool[j])) +
            Math.max(0, candidates.indexOf(pool[k]));
          const score =
            spreadPen + diff * 1000 + candIdxSum * 5 + penalty + getRestPenalty([pool[i], pool[j], pool[k]]);
          if (score < bestScore) {
            bestScore = score;
            best = [pool[i], pool[j], pool[k]];
          }
        }
      }
    }
    return best;
  }

  return candidates.slice(0, neededCount);
}

/**
 * 완전 랜덤(random) 모드에서 선택한 선수(1~3명)의 부족한 슬롯을 공정 후보 풀에서 무작위 추첨하여 채웁니다.
 * - 지정 파트너 최우선 포함
 * - avoidConsecutiveRests 활성화 시 직전 경기 휴식자 우선 밴드 유지
 * - avoidDuplicatePartners 활성화 시 파트너/상대/4인 구성 중복도가 가장 낮은 무작위 조합 선택
 */
function pickRandomSupplementaryCandidates(
  selected: Player[],
  candidates: Player[],
  neededCount: number,
  isMixed: boolean,
  avoidDuplicatePartners: boolean,
  avoidConsecutiveRests: boolean
): Player[] {
  if (candidates.length <= neededCount || neededCount <= 0) {
    return candidates.slice(0, neededCount);
  }

  const partnerIdSet = new Set(selected.map((p) => p.partnerId).filter(Boolean));
  const lockedPartners = candidates.filter(
    (c) => partnerIdSet.has(c.id) || selected.some((s) => areDesignatedPartners(s, c))
  );
  const locked = lockedPartners.slice(0, neededCount);
  const remNeed = neededCount - locked.length;
  if (remNeed <= 0) return locked;

  const lockedIds = new Set(locked.map((p) => p.id));
  const restCandidates = candidates.filter((c) => !lockedIds.has(c.id));
  if (restCandidates.length <= remNeed) {
    return [...locked, ...restCandidates];
  }

  // Fair pool: same lowest gamesPlayed/assignment band (candidates is already sorted by effective assigned count)
  const poolLimit = Math.min(restCandidates.length, Math.max(remNeed + 6, 10));
  const fairPool = restCandidates.slice(0, poolLimit);

  const drawOnce = (): Player[] => {
    let drawn: Player[];
    if (avoidConsecutiveRests && fairPool.length > remNeed) {
      const restSorted = [...fairPool].sort(
        (a, b) => (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0)
      );
      const cutoffRest = restSorted[remNeed - 1]?.consecutiveRestRounds || 0;
      const mustRest = fairPool
        .filter((p) => (p.consecutiveRestRounds || 0) > cutoffRest)
        .slice(0, remNeed);
      const mustIds = new Set(mustRest.map((p) => p.id));
      const boundary = fairPool.filter(
        (p) => !mustIds.has(p.id) && (p.consecutiveRestRounds || 0) === cutoffRest
      );
      drawn = [...mustRest, ...shuffleArray(boundary).slice(0, Math.max(0, remNeed - mustRest.length))];
    } else {
      drawn = shuffleArray(fairPool).slice(0, remNeed);
    }
    return [...locked, ...drawn];
  };

  if (!avoidDuplicatePartners) {
    return drawOnce();
  }

  const evalDupCost = (picked: Player[]): number => {
    const four = [...selected, ...picked];
    if (four.length < 4) {
      let cost = 0;
      for (const s of selected) {
        for (const p of picked) {
          cost += getPairPenalty(s, p, true) + (s.opponentHistory?.[p.id] || 0) * 1500;
        }
      }
      return cost - getSameCourtPartnerBonus(four);
    }
    const m = four.filter((p) => p.gender === 'M');
    const f = four.filter((p) => p.gender === 'F');
    const bal =
      isMixed && m.length === 2 && f.length === 2
        ? balanceMixedDoublesFour(m[0], m[1], f[0], f[1], true, 'random')
        : balanceDoublesFour(four[0], four[1], four[2], four[3], true, 'random');
    return (
      getPairPenalty(bal.teamA[0], bal.teamA[1], true) +
      getPairPenalty(bal.teamB[0], bal.teamB[1], true) +
      getOpponentPenalty(bal.teamA, bal.teamB, true) +
      getMatchOverlapPenalty(four, true) -
      getSameCourtPartnerBonus(four)
    );
  };

  let best = drawOnce();
  let bestCost = evalDupCost(best);
  const trials = Math.min(24, fairPool.length * 4);
  for (let t = 0; t < trials; t++) {
    if (bestCost <= 0) break;
    const cand = drawOnce();
    const cost = evalDupCost(cand);
    if (cost < bestCost) {
      bestCost = cost;
      best = cand;
    }
  }
  return best;
}

/**
 * 1명, 2명, 또는 3명의 선수가 선택되었을 때, 남복(4남), 여복(4여), 또는 정규 혼합복식(2남 2여)으로
 * 성비를 완벽하게 맞춰서 4명을 완성하는 헬퍼 함수.
 * 3:1 비율(3남1여 / 3여1남)을 엄격히 방지하고, 클럽 내 가용 선수가 극단적으로 부족한 비상 상황을 제외하고는
 * 반드시 남복, 여복, 또는 2:2 정규 혼복으로 매치 인원을 충원합니다.
 */
export function fillSelectedPlayersToBalancedFour(
  selected: Player[],
  availableCandidates: Player[],
  playerAssignedCount?: Record<string, number>,
  mode: MatchmakingMode = 'balanced',
  avoidDuplicatePartners: boolean = true,
  avoidConsecutiveRests: boolean = true,
  genderPriority: GenderPriority = 'none'
): {
  finalFour: Player[];
  chosenAddedIds: string[];
} {
  const selectedExcludedPairs = getExcludedPairsInGroup(selected);
  if (selectedExcludedPairs.length > 0) {
    throw new Error(
      `매칭 차단으로 설정된 회원(${formatExcludedPairsMessage(selectedExcludedPairs)})은 같은 코트에 배정할 수 없습니다.\n전체 회원 관리의 매칭 차단에서 해제 후 이용해 주세요.`
    );
  }

  if (selected.length >= 4) {
    let finalFour = [...selected.slice(0, 4)];
    const m = selected.filter((p) => p.gender === 'M');
    const f = selected.filter((p) => p.gender === 'F');

    if (genderPriority === 'same_gender_first') {
      if (m.length >= 4) {
        finalFour = m.slice(0, 4);
      } else if (f.length >= 4) {
        finalFour = f.slice(0, 4);
      } else {
        throw new Error(
          '복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. 남성과 여성이 혼합된 조는 생성할 수 없습니다.'
        );
      }
      return { finalFour, chosenAddedIds: [] };
    } else if (genderPriority === 'mixed_first') {
      if (m.length >= 2 && f.length >= 2) {
        finalFour = [...m.slice(0, 2), ...f.slice(0, 2)];
        return { finalFour, chosenAddedIds: [] };
      }
      throw new Error(
        '혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. 남녀 2명씩 선택해 주세요.'
      );
    } else if (m.length >= 4) {
      finalFour = m.slice(0, 4);
    } else if (f.length >= 4) {
      finalFour = f.slice(0, 4);
    } else if (m.length >= 2 && f.length >= 2) {
      finalFour = [...m.slice(0, 2), ...f.slice(0, 2)];
    }
    return { finalFour, chosenAddedIds: [] };
  }

  const selectedIds = new Set(selected.map((p) => p.id));
  const partnerIdSet = new Set(selected.map((p) => p.partnerId).filter(Boolean));

  const allRelevant = [...selected, ...availableCandidates];
  const effectiveMap = computeEffectiveAssignedMap(allRelevant, playerAssignedCount);

  // Sort candidates by:
  // 0) Strictly exclude anyone who has a match-exclusion relationship with any selected player
  // 1) Is partner of one of the selected players?
  // 2) Least effective assigned / games played (preventing latecomer equalization)
  // 3) Most consecutive rest rounds (if avoidConsecutiveRests is true) & registration timestamp
  const sortedCandidates = availableCandidates
    .filter(
      (p) =>
        !selectedIds.has(p.id) &&
        isPlayerEligibleForMatchmaking(p) &&
        !selected.some((s) => arePlayersExcludedFromSameCourt(s, p))
    )
    .sort((a, b) => {
      const aIsPartner =
        partnerIdSet.has(a.id) || selected.some((s) => areDesignatedPartners(s, a)) ? 1 : 0;
      const bIsPartner =
        partnerIdSet.has(b.id) || selected.some((s) => areDesignatedPartners(s, b)) ? 1 : 0;
      if (aIsPartner !== bIsPartner) return bIsPartner - aIsPartner;

      const aAssigned = effectiveMap[a.id] ?? (playerAssignedCount ? (playerAssignedCount[a.id] || 0) : a.gamesPlayed);
      const bAssigned = effectiveMap[b.id] ?? (playerAssignedCount ? (playerAssignedCount[b.id] || 0) : b.gamesPlayed);
      const aEff = a.tier === 'S' ? aAssigned * 0.65 : aAssigned;
      const bEff = b.tier === 'S' ? bAssigned * 0.65 : bAssigned;
      if (Math.abs(aEff - bEff) >= 0.5) return aEff - bEff;

      if (avoidConsecutiveRests) {
        const aRested = (a.consecutiveRestRounds || 0) > 0 ? 1 : 0;
        const bRested = (b.consecutiveRestRounds || 0) > 0 ? 1 : 0;
        if (bRested !== aRested) return bRested - aRested;
        if ((b.consecutiveRestRounds || 0) !== (a.consecutiveRestRounds || 0)) {
          return (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0);
        }
      }
      if (aEff !== bEff) return aEff - bEff;
      return getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
    });

  const mSel = selected.filter((p) => p.gender === 'M');
  const fSel = selected.filter((p) => p.gender === 'F');

  const mAvail = sortedCandidates.filter((p) => p.gender === 'M');
  const fAvail = sortedCandidates.filter((p) => p.gender === 'F');

  const pickSupplementary = (
    baseSelected: Player[],
    genderPool: Player[],
    needed: number,
    isMixed: boolean
  ): Player[] => {
    if (needed <= 0) return [];
    if (mode === 'random') {
      return pickRandomSupplementaryCandidates(
        baseSelected,
        genderPool,
        needed,
        isMixed,
        avoidDuplicatePartners,
        avoidConsecutiveRests
      );
    }
    return pickBestSupplementaryCandidates(
      baseSelected,
      genderPool,
      needed,
      isMixed,
      avoidDuplicatePartners,
      avoidConsecutiveRests,
      mode
    );
  };

  const pickMixedPair = (
    baseM: Player[],
    baseF: Player[],
    needM: number,
    needF: number
  ): Player[] => {
    // 1M + 1F selected -> need 1M + 1F: jointly optimize both slots
    if (needM === 1 && needF === 1 && baseM.length === 1 && baseF.length === 1) {
      if (mode === 'random') {
        const pickedM = pickRandomSupplementaryCandidates(
          [...baseM, ...baseF],
          mAvail,
          1,
          true,
          avoidDuplicatePartners,
          avoidConsecutiveRests
        );
        const pickedF = pickRandomSupplementaryCandidates(
          [...baseM, ...baseF, ...pickedM],
          fAvail,
          1,
          true,
          avoidDuplicatePartners,
          avoidConsecutiveRests
        );
        return [...pickedM, ...pickedF];
      }
      const limit = mode === 'skill_first' ? 10 : 6;
      const poolM = mAvail.slice(0, Math.min(limit, mAvail.length));
      const poolF = fAvail.slice(0, Math.min(limit, fAvail.length));
      const topRestM = avoidConsecutiveRests ? poolM[0].consecutiveRestRounds || 0 : 0;
      const topRestF = avoidConsecutiveRests ? poolF[0].consecutiveRestRounds || 0 : 0;
      let bestPair = [poolM[0], poolF[0]];
      let bestScore = Infinity;
      for (let j = 0; j < poolM.length; j++) {
        for (let k = 0; k < poolF.length; k++) {
          const curM = [baseM[0], poolM[j]];
          const curF = [baseF[0], poolF[k]];
          const four = [...curM, ...curF];
          const bal = balanceMixedDoublesFour(curM[0], curM[1], curF[0], curF[1], avoidDuplicatePartners, mode);
          const sA = (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
          const sB = (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
          const diff = Math.abs(sA - sB);
          const penalty =
            getPairPenalty(bal.teamA[0], bal.teamA[1], avoidDuplicatePartners) +
            getPairPenalty(bal.teamB[0], bal.teamB[1], avoidDuplicatePartners) +
            getOpponentPenalty(bal.teamA, bal.teamB, avoidDuplicatePartners) +
            getMatchOverlapPenalty(four, avoidDuplicatePartners) -
            getSameCourtPartnerBonus(four);
          const restPen = avoidConsecutiveRests
            ? (Math.max(0, topRestM - (poolM[j].consecutiveRestRounds || 0)) +
                Math.max(0, topRestF - (poolF[k].consecutiveRestRounds || 0))) *
              150000
            : 0;
          const spreadPen = mode === 'skill_first' ? getSkillFirstTierPenalty(four) : 0;
          const score = spreadPen + diff * 1000 + (j + k) * 5 + penalty + restPen;
          if (score < bestScore) {
            bestScore = score;
            bestPair = [poolM[j], poolF[k]];
          }
        }
      }
      return bestPair;
    }

    // 1M+2F -> need 1M, or 2M+1F -> need 1F
    if (needM === 1 && needF === 0) {
      return pickSupplementary([...baseM, ...baseF], mAvail, 1, true);
    }
    if (needM === 0 && needF === 1) {
      return pickSupplementary([...baseM, ...baseF], fAvail, 1, true);
    }

    // 1M -> need 1M+2F, or 2M -> need 2F, or 1F -> need 2M+1F, or 2F -> need 2M
    if (baseM.length > 0 && baseF.length === 0) {
      const pickedM = needM > 0 ? pickSupplementary(baseM, mAvail, needM, false) : [];
      const pickedF = pickSupplementary([...baseM, ...pickedM], fAvail, needF, true);
      return [...pickedM, ...pickedF];
    }
    const pickedF = needF > 0 ? pickSupplementary(baseF, fAvail, needF, false) : [];
    const pickedM = pickSupplementary([...baseF, ...pickedF], mAvail, needM, true);
    return [...pickedM, ...pickedF];
  };

  let chosenAdded: Player[] | null = null;

  // Case 1: Both genders are present among selected players (e.g. 1M+1F, 1M+2F, 2M+1F)
  if (mSel.length > 0 && fSel.length > 0) {
    if (genderPriority === 'same_gender_first') {
      throw new Error(
        '복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. 남성과 여성을 함께 선택할 수 없습니다.'
      );
    }
    const needM = 2 - mSel.length;
    const needF = 2 - fSel.length;
    if (needM >= 0 && needF >= 0 && mAvail.length >= needM && fAvail.length >= needF) {
      chosenAdded = pickMixedPair(mSel, fSel, needM, needF);
    }
  }

  // Case 2: Only Male(s) are selected (1M, 2M, or 3M)
  if (!chosenAdded && mSel.length > 0 && fSel.length === 0) {
    const needMForMixed = 2 - mSel.length;
    const needFForMixed = 2;
    const canMakeMixed = mSel.length <= 2 && mAvail.length >= needMForMixed && fAvail.length >= needFForMixed;
    const needMForMD = 4 - mSel.length;
    const canMakeMD = mAvail.length >= needMForMD;
    // 선택된 남성 선수에게 가용 여성 지정 파트너가 있는 경우 혼복으로 함께 배정
    const hasSelectedMaleWithFemalePartner = mSel.some((m) =>
      fAvail.some((f) => areDesignatedPartners(m, f))
    );

    if (genderPriority === 'same_gender_first') {
      if (canMakeMD) {
        chosenAdded = pickSupplementary(selected, mAvail, needMForMD, false);
      } else {
        throw new Error(`남복을 완성하기 위한 남성 대기 인원이 부족합니다. (남성 ${needMForMD}명 필요)`);
      }
    } else if (genderPriority === 'mixed_first') {
      // 혼복우선: 정규 혼복(2남 2여) 전용 편성 (남복 불가)
      if (mSel.length > 2) {
        throw new Error(
          '혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. 남성은 최대 2명까지만 선택할 수 있습니다.'
        );
      }
      if (!canMakeMixed) {
        throw new Error(
          `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (대기 인원: 남 ${mAvail.length}명, 여 ${fAvail.length}명)`
        );
      }
      chosenAdded = pickMixedPair(mSel, [], needMForMixed, needFForMixed);
    } else if (hasSelectedMaleWithFemalePartner && canMakeMixed) {
      // 선택된 남성에게 여성 지정 파트너가 있을 때: 정규 혼복(2M + 2F) 우선 편성
      chosenAdded = pickMixedPair(mSel, [], needMForMixed, needFForMixed);
    } else if (canMakeMD) {
      const mdAdded = pickSupplementary(selected, mAvail, needMForMD, false);
      if (mode === 'skill_first' && canMakeMixed && getFourTierSpread([...selected, ...mdAdded]) >= 2) {
        // 남복으로 같은 급수 또는 ±1급수 구성이 불가하고 혼복으로 더 가까운 급수가 가능하면 혼복 우선
        const xdAdded = pickMixedPair(mSel, [], needMForMixed, needFForMixed);
        chosenAdded =
          getFourTierSpread([...selected, ...xdAdded]) < getFourTierSpread([...selected, ...mdAdded])
            ? xdAdded
            : mdAdded;
      } else {
        chosenAdded = mdAdded;
      }
    } else if (canMakeMixed) {
      chosenAdded = pickMixedPair(mSel, [], needMForMixed, needFForMixed);
    }
  }

  // Case 3: Only Female(s) are selected (1F, 2F, or 3F)
  if (!chosenAdded && fSel.length > 0 && mSel.length === 0) {
    const needMForMixed = 2;
    const needFForMixed = 2 - fSel.length;
    const canMakeMixed = fSel.length <= 2 && mAvail.length >= needMForMixed && fAvail.length >= needFForMixed;
    const needFForWD = 4 - fSel.length;
    const canMakeWD = fAvail.length >= needFForWD;
    // 선택된 여성 선수에게 가용 남성 지정 파트너가 있는 경우 혼복으로 함께 배정
    const hasSelectedFemaleWithMalePartner = fSel.some((f) =>
      mAvail.some((m) => areDesignatedPartners(f, m))
    );

    if (genderPriority === 'same_gender_first') {
      if (canMakeWD) {
        chosenAdded = pickSupplementary(selected, fAvail, needFForWD, false);
      } else {
        throw new Error(`여복을 완성하기 위한 여성 대기 인원이 부족합니다. (여성 ${needFForWD}명 필요)`);
      }
    } else if (genderPriority === 'mixed_first') {
      // 혼복우선: 정규 혼복(2남 2여) 전용 편성 (여복 불가)
      if (fSel.length > 2) {
        throw new Error(
          '혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. 여성은 최대 2명까지만 선택할 수 있습니다.'
        );
      }
      if (!canMakeMixed) {
        throw new Error(
          `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (대기 인원: 남 ${mAvail.length}명, 여 ${fAvail.length}명)`
        );
      }
      chosenAdded = pickMixedPair([], fSel, needMForMixed, needFForMixed);
    } else if (hasSelectedFemaleWithMalePartner && canMakeMixed) {
      // 선택된 여성에게 남성 지정 파트너가 있을 때: 정규 혼복(2M + 2F) 우선 편성
      chosenAdded = pickMixedPair([], fSel, needMForMixed, needFForMixed);
    } else if (canMakeWD) {
      const wdAdded = pickSupplementary(selected, fAvail, needFForWD, false);
      if (mode === 'skill_first' && canMakeMixed && getFourTierSpread([...selected, ...wdAdded]) >= 2) {
        const xdAdded = pickMixedPair([], fSel, needMForMixed, needFForMixed);
        chosenAdded =
          getFourTierSpread([...selected, ...xdAdded]) < getFourTierSpread([...selected, ...wdAdded])
            ? xdAdded
            : wdAdded;
      } else {
        chosenAdded = wdAdded;
      }
    } else if (canMakeMixed) {
      chosenAdded = pickMixedPair([], fSel, needMForMixed, needFForMixed);
    }
  }

  // Emergency Fallback (Only if mathematically impossible to make 4M, 4F, or 2M+2F with available members and no strict gender priority):
  if (genderPriority === 'none' && !chosenAdded && sortedCandidates.length >= 4 - selected.length) {
    chosenAdded = sortedCandidates.slice(0, 4 - selected.length);
  }

  if (!chosenAdded || selected.length + chosenAdded.length < 4) {
    if (genderPriority === 'mixed_first') {
      throw new Error(
        `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (대기 인원: 남 ${mAvail.length}명, 여 ${fAvail.length}명)`
      );
    }
    throw new Error(
      `선택한 선수(${selected.length}명)를 포함하여 복식 경기를 완성할 대기 인원이 부족합니다. (최소 4명 필요)`
    );
  }

  const finalFour = [...selected, ...chosenAdded];
  const chosenAddedIds = chosenAdded.map((p) => p.id);
  return { finalFour, chosenAddedIds };
}

/**
 * Forms a doubles match for a specific court given a list of selected resting players.
 * If fewer than 4 players are selected, it fills the remaining slots from other active resting players
 * while strictly upholding 남복 (4M), 여복 (4F), or 정규 혼복 (2M+2F) rules without creating 3:1 matches.
 */
export function createDoublesMatchFromSelected(
  selectedPlayers: Player[],
  allRestingPlayers: Player[],
  courtNumber: number,
  roundNumber: number,
  options: MatchOptions,
  existingQueuedMatches: CourtMatch[] = [],
  activeMatches: CourtMatch[] = []
): {
  match: CourtMatch;
  assignedPlayerIds: string[];
} {
  const activeCourtIds = new Set<string>();
  activeMatches.forEach((m) => {
    if (m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });

  for (const sp of selectedPlayers) {
    if (!isPlayerEligibleForMatchmaking(sp, activeCourtIds, existingQueuedMatches)) {
      const reason =
        sp.specialStatus === 'resting'
          ? '휴식중'
          : sp.specialStatus === 'lesson'
          ? '레슨중'
          : sp.specialStatus === 'last_match' && !isPlayerLastMatchCompleted(sp)
          ? '마지막판으로 이미 코트/대기열에 배정됨'
          : '퇴장/마지막판 완료';
      throw new Error(`${sp.name} 선수는 현재 [${reason}] 상태이므로 코트에 배정할 수 없습니다.`);
    }
  }

  const selectedWithHistory = mergeQueuedPartnerHistory(
    selectedPlayers,
    existingQueuedMatches,
    activeMatches,
    options.courtCount
  );
  const restingWithHistory = mergeQueuedPartnerHistory(
    allRestingPlayers,
    existingQueuedMatches,
    activeMatches,
    options.courtCount
  );

  const selectedIds = new Set(selectedWithHistory.map((p) => p.id));
  const otherResting = restingWithHistory.filter(
    (p) => !selectedIds.has(p.id) && isPlayerEligibleForMatchmaking(p, activeCourtIds, existingQueuedMatches)
  );

  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);
  const playerAssignedCount: Record<string, number> = {};
  [...selectedWithHistory, ...otherResting].forEach((p) => {
    const inQueueCount = normalExistingQueue.filter(
      (m) =>
        m.teamA.player1Id === p.id ||
        m.teamA.player2Id === p.id ||
        m.teamB.player1Id === p.id ||
        m.teamB.player2Id === p.id
    ).length;
    playerAssignedCount[p.id] = (p.gamesPlayed || 0) + inQueueCount;
  });

  const fillResult = fillSelectedPlayersToBalancedFour(
    selectedWithHistory,
    otherResting,
    playerAssignedCount,
    options.mode,
    options.avoidDuplicatePartners,
    options.avoidConsecutiveRests,
    getEffectiveGenderPriority(options)
  );
  let finalFour = fillResult.finalFour;
  if (hasExcludedPairInGroup(finalFour)) {
    const repaired = findConflictFreeFourFromPool(
      otherResting,
      options,
      undefined,
      selectedWithHistory
    );
    if (!repaired) {
      throw new Error(
        '매칭 차단 설정으로 인해 선택한 선수들과 함께 같은 코트에 배정할 수 있는 대기 인원이 부족합니다.'
      );
    }
    finalFour = repaired;
  }

  // Create match from finalFour
  const males = finalFour.filter((p) => p.gender === 'M');
  const females = finalFour.filter((p) => p.gender === 'F');

  let matchTitle = '경기';
  let teamAPlayers: [Player, Player];
  let teamBPlayers: [Player, Player];

  if (males.length === 4) {
    matchTitle = '남복';
    const balanced = balanceDoublesFour(
      finalFour[0],
      finalFour[1],
      finalFour[2],
      finalFour[3],
      options.avoidDuplicatePartners,
      options.mode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (females.length === 4) {
    matchTitle = '여복';
    const balanced = balanceDoublesFour(
      finalFour[0],
      finalFour[1],
      finalFour[2],
      finalFour[3],
      options.avoidDuplicatePartners,
      options.mode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (males.length === 2 && females.length === 2) {
    matchTitle = '혼복';
    const balanced = balanceMixedDoublesFour(
      males[0],
      males[1],
      females[0],
      females[1],
      options.avoidDuplicatePartners,
      options.mode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (males.length === 3 && females.length === 1) {
    matchTitle = '혼복(3:1)';
    const balanced = balanceThreeAndOne(
      females[0],
      [males[0], males[1], males[2]],
      options.avoidDuplicatePartners,
      options.mode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (females.length === 3 && males.length === 1) {
    matchTitle = '혼복(3:1)';
    const balanced = balanceThreeAndOne(
      males[0],
      [females[0], females[1], females[2]],
      options.avoidDuplicatePartners,
      options.mode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else {
    matchTitle = '복식';
    const balanced = balanceDoublesFour(
      finalFour[0],
      finalFour[1],
      finalFour[2],
      finalFour[3],
      options.avoidDuplicatePartners,
      options.mode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  }

  const match: CourtMatch = {
    id: generateId(),
    courtNumber,
    round: roundNumber,
    teamA: {
      player1Id: teamAPlayers[0].id,
      player2Id: teamAPlayers[1].id,
      score: 0,
    },
    teamB: {
      player1Id: teamBPlayers[0].id,
      player2Id: teamBPlayers[1].id,
      score: 0,
    },
    status: courtNumber > 0 ? 'waiting' : 'queued',
    title: matchTitle,
    startedAt: Date.now(),
  };

  return {
    match,
    assignedPlayerIds: finalFour.map((p) => p.id),
  };
}

/**
 * Generates one or more queued matches featuring specifically selected players.
 * If 1 to 3 players are selected, remaining slots (to reach 4) are filled with the most rested/least assigned candidates.
 */
export function createQueuedMatchesFromSelectedPlayers(
  selectedPlayerIds: string[],
  allPlayers: Player[],
  existingQueuedMatches: CourtMatch[] = [],
  activeCourtPlayerIds: Set<string> = new Set(),
  options?: MatchOptions,
  activeMatches: CourtMatch[] = []
): CourtMatch[] {
  const playersWithHistory = mergeQueuedPartnerHistory(
    allPlayers,
    existingQueuedMatches,
    activeMatches,
    options?.courtCount
  );
  const selectedPlayers = playersWithHistory.filter((p) => selectedPlayerIds.includes(p.id));
  if (selectedPlayers.length === 0) return [];

  for (const sp of selectedPlayers) {
    if (!isPlayerEligibleForMatchmaking(sp, activeCourtPlayerIds, existingQueuedMatches)) {
      const reason =
        sp.specialStatus === 'resting'
          ? '휴식중'
          : sp.specialStatus === 'lesson'
          ? '레슨중'
          : sp.specialStatus === 'last_match' && !isPlayerLastMatchCompleted(sp)
          ? '마지막판으로 이미 코트/대기열에 배정됨'
          : '퇴장/마지막판 완료';
      throw new Error(`${sp.name} 선수는 현재 [${reason}] 상태이므로 대기열에 추가 배정할 수 없습니다.`);
    }
  }

  if (selectedPlayers.length <= 4) {
    const directConflicts = getExcludedPairsInGroup(selectedPlayers);
    if (directConflicts.length > 0) {
      throw new Error(
        `매칭 차단으로 설정된 회원(${formatExcludedPairsMessage(directConflicts)})은 같은 코트에 배정할 수 없습니다.\n전체 회원 관리의 매칭 차단에서 해제 후 이용해 주세요.`
      );
    }
  }

  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);
  const specialHoldIds = getSpecialMatchHoldPlayerIds(
    allPlayers,
    activeCourtPlayerIds,
    existingQueuedMatches
  );

  // Track each player's total current assigned count (excluding special matches):
  const playerAssignedCount: Record<string, number> = {};
  playersWithHistory.forEach((p) => {
    const activeCourtCount = activeCourtPlayerIds.has(p.id) ? 1 : 0;
    const inQueueCount = normalExistingQueue.filter(
      (m) =>
        m.teamA.player1Id === p.id ||
        m.teamA.player2Id === p.id ||
        m.teamB.player1Id === p.id ||
        m.teamB.player2Id === p.id
    ).length;
    playerAssignedCount[p.id] = p.gamesPlayed + activeCourtCount + inQueueCount;
  });

  const effectiveAssignedCount = computeEffectiveAssignedMap(
    playersWithHistory,
    playerAssignedCount,
    activeCourtPlayerIds,
    allPlayers
  );

  const rawRemainingCandidates = playersWithHistory
    .filter(
      (p) =>
        !selectedPlayerIds.includes(p.id) &&
        isPlayerEligibleForMatchmaking(p, activeCourtPlayerIds, existingQueuedMatches)
    )
    .sort((a, b) => {
      const aAssigned = effectiveAssignedCount[a.id] ?? (playerAssignedCount[a.id] || 0);
      const bAssigned = effectiveAssignedCount[b.id] ?? (playerAssignedCount[b.id] || 0);
      const aEff = a.tier === 'S' ? aAssigned * 0.65 : aAssigned;
      const bEff = b.tier === 'S' ? bAssigned * 0.65 : bAssigned;
      if (Math.abs(aEff - bEff) >= 0.5) return aEff - bEff;
      if (options?.avoidConsecutiveRests ?? true) {
        const aRested = (a.consecutiveRestRounds || 0) > 0 ? 1 : 0;
        const bRested = (b.consecutiveRestRounds || 0) > 0 ? 1 : 0;
        if (aRested !== bRested) return bRested - aRested;
        if ((a.consecutiveRestRounds || 0) !== (b.consecutiveRestRounds || 0)) {
          return (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0);
        }
      }
      if (aEff !== bEff) return aEff - bEff;
      const regDiff = getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
      if (regDiff !== 0) return regDiff;
      return Math.random() - 0.5;
    });

  // Protect special-match waiting players from being pulled as auto-fill whenever non-hold candidates can fill the remaining slots
  const neededSupplementary =
    selectedPlayers.length % 4 === 0 ? 0 : 4 - (selectedPlayers.length % 4);
  const nonHoldRemaining = rawRemainingCandidates.filter((p) => !specialHoldIds.has(p.id));
  const remainingCandidates =
    nonHoldRemaining.length >= Math.max(1, neededSupplementary)
      ? [
          ...nonHoldRemaining,
          ...rawRemainingCandidates.filter((p) => specialHoldIds.has(p.id)),
        ]
      : rawRemainingCandidates;

  const createdMatches: CourtMatch[] = [];
  const selectedPool = clusterPartners([...selectedPlayers]);
  let candidatePool = clusterPartners([...remainingCandidates]);
  const preferNonHoldPool = (pool: Player[], needed: number) => {
    const nonHold = pool.filter((p) => !specialHoldIds.has(p.id));
    return nonHold.length >= needed ? nonHold : pool;
  };

  const avoidDup = options?.avoidDuplicatePartners ?? true;
  const avoidRest = options?.avoidConsecutiveRests ?? true;
  const currentMode = options?.mode ?? 'balanced';
  const genderPriority = getEffectiveGenderPriority(options);

  // Helper to select an optimal 4-player group from selectedPool (> 4 players)
  // honoring options.mode (random / balanced / skill_first) & avoidDuplicatePartners
  const buildFlatMaps = (pool: Player[]) => {
    const flatMap: Record<string, number> = {};
    pool.forEach((p) => {
      flatMap[p.id] = 0;
    });
    return flatMap;
  };

  const pickSameGenderFourFromSelected = (genderPool: Player[]) => {
    const flatMap = buildFlatMaps(genderPool);
    if (currentMode === 'skill_first') {
      return selectSkillFirstFourCandidates(
        genderPool,
        avoidDup,
        flatMap,
        flatMap,
        genderPool,
        false
      );
    }
    if (currentMode === 'balanced') {
      return selectBalancedFourCandidates(
        genderPool,
        avoidDup,
        flatMap,
        flatMap,
        genderPool,
        false
      );
    }
    return selectRandomFourSameGender(
      genderPool,
      avoidDup,
      flatMap,
      flatMap,
      genderPool,
      false
    );
  };

  const pickMixedFourFromSelected = (mPool: Player[], fPool: Player[]) => {
    const combined = [...mPool, ...fPool];
    const flatMap = buildFlatMaps(combined);
    if (currentMode === 'skill_first') {
      return selectSkillFirstMixedCandidates(
        mPool,
        fPool,
        avoidDup,
        flatMap,
        flatMap,
        combined,
        false
      );
    }
    if (currentMode === 'balanced') {
      return selectBalancedMixedCandidates(
        mPool,
        fPool,
        avoidDup,
        flatMap,
        flatMap,
        combined,
        false
      );
    }
    return selectRandomFourMixedGender(
      mPool,
      fPool,
      avoidDup,
      flatMap,
      flatMap,
      combined,
      false
    );
  };

  const removeChosenFromSelectedPool = (chosen: Player[]) => {
    const chosenIds = new Set(chosen.map((p) => p.id));
    for (let i = selectedPool.length - 1; i >= 0; i--) {
      if (chosenIds.has(selectedPool[i].id)) {
        selectedPool.splice(i, 1);
      }
    }
  };

  while (selectedPool.length > 0) {
    const currentGroup: Player[] = [];

    if (genderPriority === 'same_gender_first') {
      const availM = clusterPartners(selectedPool.filter((p) => p.gender === 'M'));
      const availF = clusterPartners(selectedPool.filter((p) => p.gender === 'F'));
      if (availM.length >= 4) {
        const res = pickSameGenderFourFromSelected(availM);
        currentGroup.push(...res.chosen);
        removeChosenFromSelectedPool(res.chosen);
      } else if (availF.length >= 4) {
        const res = pickSameGenderFourFromSelected(availF);
        currentGroup.push(...res.chosen);
        removeChosenFromSelectedPool(res.chosen);
      } else if (availM.length > 0) {
        const takeM = availM.slice(0, 4);
        currentGroup.push(...takeM);
        removeChosenFromSelectedPool(takeM);
      } else if (availF.length > 0) {
        const takeF = availF.slice(0, 4);
        currentGroup.push(...takeF);
        removeChosenFromSelectedPool(takeF);
      }
    } else if (genderPriority === 'mixed_first') {
      // 혼복우선: 각 매치에 최대 남 2명 + 여 2명까지만 묶어 정규 혼복(2M + 2F) 전용으로 편성
      const availM = selectedPool.filter((p) => p.gender === 'M');
      const availF = selectedPool.filter((p) => p.gender === 'F');
      if (availM.length >= 2 && availF.length >= 2) {
        const res = pickMixedFourFromSelected(availM, availF);
        currentGroup.push(...res.chosen);
        removeChosenFromSelectedPool(res.chosen);
      } else {
        const chosenM: Player[] = [];
        const chosenF: Player[] = [];
        for (const m of availM) {
          if (chosenM.length < 2 && availF.some((f) => areDesignatedPartners(m, f))) {
            const fPartner = availF.find((f) => areDesignatedPartners(m, f))!;
            if (!chosenF.some((cf) => cf.id === fPartner.id) && chosenF.length < 2) {
              chosenM.push(m);
              chosenF.push(fPartner);
            }
          }
        }
        for (const m of availM) {
          if (chosenM.length < 2 && !chosenM.some((cm) => cm.id === m.id)) chosenM.push(m);
        }
        for (const f of availF) {
          if (chosenF.length < 2 && !chosenF.some((cf) => cf.id === f.id)) chosenF.push(f);
        }
        currentGroup.push(...chosenM, ...chosenF);
        removeChosenFromSelectedPool(currentGroup);
      }
    } else if (selectedPool.length > 4) {
      // 5명 이상 선택한 경우에도 설정된 복식 조 편성 방식(random/balanced/skill_first) 및 중복 방지 옵션 연동
      const availM = clusterPartners(selectedPool.filter((p) => p.gender === 'M'));
      const availF = clusterPartners(selectedPool.filter((p) => p.gender === 'F'));
      const candidatesForType: { chosen: Player[]; cost: number }[] = [];

      const evalTypeOption = (
        ev: { chosen: Player[]; teamA: [Player, Player]; teamB: [Player, Player] },
        remM: number,
        remF: number
      ) => {
        const sA = (TIER_SCORES[ev.teamA[0].tier] || 1) + (TIER_SCORES[ev.teamA[1].tier] || 1);
        const sB = (TIER_SCORES[ev.teamB[0].tier] || 1) + (TIER_SCORES[ev.teamB[1].tier] || 1);
        const diff = Math.abs(sA - sB);
        const dupCost =
          getMatchOverlapPenalty(ev.chosen, avoidDup) +
          getPairPenalty(ev.teamA[0], ev.teamA[1], avoidDup) +
          getPairPenalty(ev.teamB[0], ev.teamB[1], avoidDup) +
          getOpponentPenalty(ev.teamA, ev.teamB, avoidDup) -
          getSameCourtPartnerBonus(ev.chosen);
        const exclCost = hasExcludedPairInGroup(ev.chosen) ? 5000000 : 0;
        const remainderPenalty =
          remM + remF >= 4 && ((remM % 2 !== 0 && remF > 0) || (remF % 2 !== 0 && remM > 0))
            ? 25000
            : 0;
        const modeCost =
          currentMode === 'skill_first'
            ? getSkillFirstTierPenalty(ev.chosen) + diff * 1500
            : currentMode === 'balanced'
            ? diff * 2500
            : (Math.random() - 0.5) * 4000;
        return modeCost + dupCost + exclCost + remainderPenalty;
      };

      if (availM.length >= 4) {
        const mdEval = pickSameGenderFourFromSelected(availM);
        candidatesForType.push({
          chosen: mdEval.chosen,
          cost: evalTypeOption(mdEval, availM.length - 4, availF.length),
        });
      }
      if (availF.length >= 4) {
        const wdEval = pickSameGenderFourFromSelected(availF);
        candidatesForType.push({
          chosen: wdEval.chosen,
          cost: evalTypeOption(wdEval, availM.length, availF.length - 4),
        });
      }
      if (availM.length >= 2 && availF.length >= 2) {
        const xdEval = pickMixedFourFromSelected(availM, availF);
        candidatesForType.push({
          chosen: xdEval.chosen,
          cost: evalTypeOption(xdEval, availM.length - 2, availF.length - 2) + (currentMode === 'skill_first' ? 0 : 1200),
        });
      }

      if (candidatesForType.length > 0) {
        candidatesForType.sort((a, b) => a.cost - b.cost);
        currentGroup.push(...candidatesForType[0].chosen);
        removeChosenFromSelectedPool(candidatesForType[0].chosen);
      }
    }

    if (currentGroup.length === 0) {
      while (currentGroup.length < 4 && selectedPool.length > 0) {
        const nextP = selectedPool.shift()!;
        currentGroup.push(nextP);
        // 선택된 선수의 지정 파트너가 selectedPool에 남아있고 자리가 있으면 즉시 같은 그룹에 합류
        if (currentGroup.length < 4 && nextP.partnerId) {
          const partnerIdx = selectedPool.findIndex((sp) => areDesignatedPartners(nextP, sp));
          if (partnerIdx !== -1) {
            currentGroup.push(selectedPool.splice(partnerIdx, 1)[0]);
          }
        }
      }
    }

    let finalFour: Player[];
    if (currentGroup.length === 4) {
      const m = currentGroup.filter((p) => p.gender === 'M');
      const f = currentGroup.filter((p) => p.gender === 'F');
      if (genderPriority === 'same_gender_first' && m.length !== 4 && f.length !== 4) {
        throw new Error(
          '복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. 남성과 여성이 혼합된 조는 생성할 수 없습니다.'
        );
      }
      if (genderPriority === 'mixed_first' && (m.length !== 2 || f.length !== 2)) {
        throw new Error(
          '혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. 남녀 2명씩 선택해 주세요.'
        );
      }
      finalFour = currentGroup;
    } else {
      const needed = 4 - currentGroup.length;
      const primaryPool = preferNonHoldPool(candidatePool, needed);
      let balanced: { finalFour: Player[]; chosenAddedIds: string[] };
      try {
        balanced = fillSelectedPlayersToBalancedFour(
          currentGroup,
          primaryPool,
          playerAssignedCount,
          currentMode,
          avoidDup,
          avoidRest,
          genderPriority
        );
      } catch (primaryErr) {
        if (primaryPool.length < candidatePool.length) {
          balanced = fillSelectedPlayersToBalancedFour(
            currentGroup,
            candidatePool,
            playerAssignedCount,
            currentMode,
            avoidDup,
            avoidRest,
            genderPriority
          );
        } else {
          throw primaryErr;
        }
      }
      finalFour = balanced.finalFour;
      const chosenAddedSet = new Set(balanced.chosenAddedIds);
      candidatePool = candidatePool.filter((p) => !chosenAddedSet.has(p.id));
    }

    if (finalFour.length < 4) {
      // Not enough total players in the meetup to reach 4
      break;
    }

    const males = finalFour.filter((p) => p.gender === 'M');
    const females = finalFour.filter((p) => p.gender === 'F');

    let matchTitle = '경기';
    let teamAPlayers: [Player, Player];
    let teamBPlayers: [Player, Player];

    if (males.length === 4) {
      matchTitle = '남복';
      const balanced = balanceDoublesFour(finalFour[0], finalFour[1], finalFour[2], finalFour[3], avoidDup, currentMode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else if (females.length === 4) {
      matchTitle = '여복';
      const balanced = balanceDoublesFour(finalFour[0], finalFour[1], finalFour[2], finalFour[3], avoidDup, currentMode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else if (males.length === 2 && females.length === 2) {
      matchTitle = '혼복';
      const balanced = balanceMixedDoublesFour(males[0], males[1], females[0], females[1], avoidDup, currentMode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else if (males.length === 3 && females.length === 1) {
      matchTitle = '혼복(3:1)';
      const balanced = balanceThreeAndOne(females[0], [males[0], males[1], males[2]], avoidDup, currentMode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else if (females.length === 3 && males.length === 1) {
      matchTitle = '혼복(3:1)';
      const balanced = balanceThreeAndOne(males[0], [females[0], females[1], females[2]], avoidDup, currentMode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else {
      const balanced = balanceDoublesFour(finalFour[0], finalFour[1], finalFour[2], finalFour[3], avoidDup, currentMode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    }

    const newMatch: CourtMatch = {
      id: generateId(),
      courtNumber: 0,
      round: 1,
      teamA: {
        player1Id: teamAPlayers[0].id,
        player2Id: teamAPlayers[1].id,
        score: 0,
      },
      teamB: {
        player1Id: teamBPlayers[0].id,
        player2Id: teamBPlayers[1].id,
        score: 0,
      },
      status: 'queued',
      title: matchTitle,
      startedAt: Date.now(),
    };

    createdMatches.push(newMatch);
    updateInMemoryMatchHistory(playersWithHistory, teamAPlayers, teamBPlayers);
  }

  const verifiedMatches = enforceMatchExclusionOnMatchBatch(
    createdMatches,
    [...selectedPlayers, ...remainingCandidates],
    options || {
      mode: currentMode,
      genderPriority,
      courtCount: 2,
      avoidConsecutiveRests: true,
      avoidDuplicatePartners: avoidDup,
    }
  );
  if (verifiedMatches.length === 0 && createdMatches.length > 0) {
    throw new Error(
      '매칭 차단 설정으로 인해 선택한 선수들로 같은 코트에 배정 가능한 경기를 구성할 수 없습니다.'
    );
  }

  return verifiedMatches;
}

/**
 * Generates a specific doubles match ('MD' | 'WD' | 'XD') for the upcoming queue,
 * selecting active players with the lowest assignment and games played counts.
 */
export function generateSpecificTypeQueuedMatch(
  matchType: 'MD' | 'WD' | 'XD',
  allPlayers: Player[],
  existingQueuedMatches: CourtMatch[] = [],
  activeCourtPlayerIds: Set<string> = new Set(),
  options: MatchOptions = {
    mode: 'balanced',
    courtCount: 2,
    avoidConsecutiveRests: true,
    avoidDuplicatePartners: true,
  },
  activeMatches: CourtMatch[] = []
): CourtMatch {
  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);

  // Merge normalExistingQueue and activeMatches partner history and simulated rest rounds into cloned player objects
  const playersWithHistory = mergeQueuedPartnerHistory(
    allPlayers,
    normalExistingQueue,
    activeMatches,
    options.courtCount
  );

  // Compute total assignments per player (gamesPlayed + active + in normal queue)
  const playerAssignedCount: Record<string, number> = {};
  playersWithHistory.forEach((p) => {
    const activeCourtCount = activeCourtPlayerIds.has(p.id) ? 1 : 0;
    const inQueueCount = normalExistingQueue.filter(
      (m) =>
        m.teamA.player1Id === p.id ||
        m.teamA.player2Id === p.id ||
        m.teamB.player1Id === p.id ||
        m.teamB.player2Id === p.id
    ).length;
    playerAssignedCount[p.id] = p.gamesPlayed + activeCourtCount + inQueueCount;
  });

  const effectiveCourtCount = Math.max(1, options.courtCount || 1);
  const waveStartIdx =
    Math.floor(normalExistingQueue.length / effectiveCourtCount) * effectiveCourtCount;
  const currentWaveMatches = normalExistingQueue.slice(waveStartIdx);
  const recentWindowMatches =
    effectiveCourtCount > 1 ? normalExistingQueue.slice(-(effectiveCourtCount - 1)) : [];

  const currentCourtWavePlayerIds = new Set<string>();
  [...currentWaveMatches, ...recentWindowMatches].forEach((m) => {
    currentCourtWavePlayerIds.add(m.teamA.player1Id);
    currentCourtWavePlayerIds.add(m.teamA.player2Id);
    currentCourtWavePlayerIds.add(m.teamB.player1Id);
    currentCourtWavePlayerIds.add(m.teamB.player2Id);
  });

  const lastMatchIds = new Set<string>();
  normalExistingQueue.slice(-effectiveCourtCount).forEach((m) => {
    lastMatchIds.add(m.teamA.player1Id);
    lastMatchIds.add(m.teamA.player2Id);
    lastMatchIds.add(m.teamB.player1Id);
    lastMatchIds.add(m.teamB.player2Id);
  });
  if (normalExistingQueue.length === 0) {
    playersWithHistory.forEach((p) => {
      if (
        activeCourtPlayerIds.has(p.id) ||
        ((p.consecutiveRestRounds || 0) === 0 &&
          (p.gamesPlayed || 0) > (p.restStartGamesPlayed ?? 0))
      ) {
        lastMatchIds.add(p.id);
      }
    });
  }

  const effectiveAssignedCount = computeEffectiveAssignedMap(
    playersWithHistory,
    playerAssignedCount,
    new Set<string>([...activeCourtPlayerIds, ...currentCourtWavePlayerIds, ...lastMatchIds]),
    allPlayers
  );

  const specialHoldIds = getSpecialMatchHoldPlayerIds(
    allPlayers,
    activeCourtPlayerIds,
    existingQueuedMatches,
    playerAssignedCount
  );

  const rawEligibleCandidates = playersWithHistory.filter((p) =>
    isPlayerEligibleForMatchmaking(p, activeCourtPlayerIds, existingQueuedMatches)
  );
  const nonHoldCandidates = rawEligibleCandidates.filter((p) => !specialHoldIds.has(p.id));
  const nonHoldMales = nonHoldCandidates.filter((p) => p.gender === 'M');
  const nonHoldFemales = nonHoldCandidates.filter((p) => p.gender === 'F');
  const canFormTypeWithoutHold =
    (matchType === 'MD' && nonHoldMales.length >= 4) ||
    (matchType === 'WD' && nonHoldFemales.length >= 4) ||
    (matchType === 'XD' &&
      ((nonHoldMales.length >= 2 && nonHoldFemales.length >= 2) ||
        (options.mode === 'random' &&
          nonHoldCandidates.length >= 4 &&
          nonHoldMales.length >= 1 &&
          nonHoldFemales.length >= 1)));

  if (!canFormTypeWithoutHold) {
    specialHoldIds.forEach((holdId) => {
      if (effectiveAssignedCount[holdId] !== undefined) {
        effectiveAssignedCount[holdId] += 0.85;
      }
    });
  }

  const candidatePool = canFormTypeWithoutHold ? nonHoldCandidates : rawEligibleCandidates;

  const sortedAllCandidates = [...candidatePool].sort((a, b) => {
    const aInWave = currentCourtWavePlayerIds.has(a.id) ? 1 : 0;
    const bInWave = currentCourtWavePlayerIds.has(b.id) ? 1 : 0;
    if (aInWave !== bInWave) return aInWave - bInWave;

    const aIsLate = isLateRegisteredPlayer(a, allPlayers);
    const bIsLate = isLateRegisteredPlayer(b, allPlayers);
    const aLateConsecutive = aIsLate && lastMatchIds.has(a.id) ? 1 : 0;
    const bLateConsecutive = bIsLate && lastMatchIds.has(b.id) ? 1 : 0;
    if (aLateConsecutive !== bLateConsecutive) {
      return aLateConsecutive - bLateConsecutive;
    }

    if (normalExistingQueue.length < effectiveCourtCount) {
      const aPlaying = activeCourtPlayerIds.has(a.id) ? 1 : 0;
      const bPlaying = activeCourtPlayerIds.has(b.id) ? 1 : 0;
      if (aPlaying !== bPlaying) return aPlaying - bPlaying;
    }

    const aAssigned = effectiveAssignedCount[a.id] ?? (playerAssignedCount[a.id] || 0);
    const bAssigned = effectiveAssignedCount[b.id] ?? (playerAssignedCount[b.id] || 0);
    // S조는 다른 조(A,B,C,D,E조)보다 더 많은 비율의 배정/진행을 받을 수 있도록 가중치(0.65배) 적용
    const aEffAssigned = a.tier === 'S' ? aAssigned * 0.65 : aAssigned;
    const bEffAssigned = b.tier === 'S' ? bAssigned * 0.65 : bAssigned;

    if (Math.abs(aEffAssigned - bEffAssigned) >= 0.35) {
      return aEffAssigned - bEffAssigned;
    }

    if (options.avoidConsecutiveRests) {
      const aRested = (a.consecutiveRestRounds || 0) > 0 ? 1 : 0;
      const bRested = (b.consecutiveRestRounds || 0) > 0 ? 1 : 0;
      if (bRested !== aRested) return bRested - aRested;
      if ((b.consecutiveRestRounds || 0) !== (a.consecutiveRestRounds || 0)) {
        return (b.consecutiveRestRounds || 0) - (a.consecutiveRestRounds || 0);
      }
    }

    if (aEffAssigned !== bEffAssigned) return aEffAssigned - bEffAssigned;
    const aGames = a.tier === 'S' ? a.gamesPlayed * 0.65 : a.gamesPlayed;
    const bGames = b.tier === 'S' ? b.gamesPlayed * 0.65 : b.gamesPlayed;
    if (aGames !== bGames) return aGames - bGames;
    if (a.tier === 'S' && b.tier !== 'S') return -1;
    if (b.tier === 'S' && a.tier !== 'S') return 1;
    const regDiff = getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
    if (Math.abs(regDiff) >= 60000) return regDiff;
    if (!options.avoidConsecutiveRests || options.mode === 'random') {
      return Math.random() - 0.5;
    }
    if (regDiff !== 0) return regDiff;
    return Math.random() - 0.5;
  });

  const nonWaveCandidates = sortedAllCandidates.filter((p) => !currentCourtWavePlayerIds.has(p.id));
  const nonWaveMales = nonWaveCandidates.filter((p) => p.gender === 'M');
  const nonWaveFemales = nonWaveCandidates.filter((p) => p.gender === 'F');
  const canUseNonWave =
    (matchType === 'MD' && nonWaveMales.length >= 4) ||
    (matchType === 'WD' && nonWaveFemales.length >= 4) ||
    (matchType === 'XD' &&
      ((nonWaveMales.length >= 2 && nonWaveFemales.length >= 2) ||
        (options.mode === 'random' &&
          nonWaveCandidates.length >= 4 &&
          nonWaveMales.length >= 1 &&
          nonWaveFemales.length >= 1)));

  const activeCandidates = canUseNonWave ? nonWaveCandidates : sortedAllCandidates;

  const males = activeCandidates.filter((p) => p.gender === 'M');
  const females = activeCandidates.filter((p) => p.gender === 'F');

  let matchTitle = '경기';
  let teamAPlayers: [Player, Player];
  let teamBPlayers: [Player, Player];

  if (matchType === 'MD') {
    if (males.length < 4) {
      throw new Error(`남복 생성을 위해서는 참가 중인 남성 선수가 최소 4명 필요합니다. (현재 ${males.length}명)`);
    }
    matchTitle = '남복';
    if (options.mode === 'skill_first') {
      const skillRes = selectSkillFirstFourCandidates(
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = skillRes.teamA;
      teamBPlayers = skillRes.teamB;
    } else if (options.mode === 'balanced') {
      const balanced = selectBalancedFourCandidates(
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else {
      const randomRes = selectRandomFourSameGender(
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = randomRes.teamA;
      teamBPlayers = randomRes.teamB;
    }
  } else if (matchType === 'WD') {
    if (females.length < 4) {
      throw new Error(`여복 생성을 위해서는 참가 중인 여성 선수가 최소 4명 필요합니다. (현재 ${females.length}명)`);
    }
    matchTitle = '여복';
    if (options.mode === 'skill_first') {
      const skillRes = selectSkillFirstFourCandidates(
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = skillRes.teamA;
      teamBPlayers = skillRes.teamB;
    } else if (options.mode === 'balanced') {
      const balanced = selectBalancedFourCandidates(
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
    } else {
      const randomRes = selectRandomFourSameGender(
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = randomRes.teamA;
      teamBPlayers = randomRes.teamB;
    }
  } else {
    // XD (혼복) - 수동 '혼복 생성' 버튼 클릭 시 모든 복식 조 편성 방식에서 작동 보장
    if (males.length >= 2 && females.length >= 2) {
      matchTitle = '혼복';
      if (options.mode === 'skill_first') {
        const skillRes = selectSkillFirstMixedCandidates(
          males,
          females,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        teamAPlayers = skillRes.teamA;
        teamBPlayers = skillRes.teamB;
      } else if (options.mode === 'balanced') {
        const balanced = selectBalancedMixedCandidates(
          males,
          females,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
      } else {
        const randomRes = selectRandomFourMixedGender(
          males,
          females,
          options.avoidDuplicatePartners,
          effectiveAssignedCount,
          playerAssignedCount,
          allPlayers,
          options.avoidConsecutiveRests
        );
        teamAPlayers = randomRes.teamA;
        teamBPlayers = randomRes.teamB;
      }
    } else if (options.mode === 'random' && males.length >= 3 && females.length >= 1) {
      matchTitle = '혼복(3:1)';
      const x3mRes = selectRandomThreeAndOne(
        males,
        females,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = x3mRes.teamA;
      teamBPlayers = x3mRes.teamB;
    } else if (options.mode === 'random' && females.length >= 3 && males.length >= 1) {
      matchTitle = '혼복(3:1)';
      const x3fRes = selectRandomThreeAndOne(
        females,
        males,
        options.avoidDuplicatePartners,
        effectiveAssignedCount,
        playerAssignedCount,
        allPlayers,
        options.avoidConsecutiveRests
      );
      teamAPlayers = x3fRes.teamA;
      teamBPlayers = x3fRes.teamB;
    } else {
      throw new Error(
        `혼복 생성을 위한 인원이 부족합니다. (남성 2명, 여성 2명 이상 필요${
          options.mode === 'random' ? ' / 완전랜덤 시 3:1 가능' : ''
        })`
      );
    }
  }

  const rawSpecificMatch: CourtMatch = {
    id: generateId(),
    courtNumber: 0,
    round: 1,
    teamA: {
      player1Id: teamAPlayers[0].id,
      player2Id: teamAPlayers[1].id,
      score: 0,
    },
    teamB: {
      player1Id: teamBPlayers[0].id,
      player2Id: teamBPlayers[1].id,
      score: 0,
    },
    status: 'queued',
    title: matchTitle,
    startedAt: Date.now(),
  };

  const verifiedSpecific = hasExcludedPairInGroup([...teamAPlayers, ...teamBPlayers])
    ? enforceMatchExclusionOnSingleMatch(rawSpecificMatch, sortedAllCandidates, options, matchType)
    : rawSpecificMatch;

  if (!verifiedSpecific) {
    throw new Error(
      '매칭 차단 설정으로 인해 선택한 경기 유형에 배정 가능한 조합을 생성할 수 없습니다.'
    );
  }

  const finalSpecificPlayers = [
    verifiedSpecific.teamA.player1Id,
    verifiedSpecific.teamA.player2Id,
    verifiedSpecific.teamB.player1Id,
    verifiedSpecific.teamB.player2Id,
  ]
    .map((id) => sortedAllCandidates.find((p) => p.id === id))
    .filter((p): p is Player => Boolean(p));
  if (finalSpecificPlayers.length === 4) {
    recordFormedMatchTierPattern(finalSpecificPlayers);
  }

  return verifiedSpecific;
}

/**
 * Generates queued matches prioritized strictly by participant arrival/registration order (참가자 명단 오름차순).
 * Properly mixes Men's/Women's Doubles (복식: 남복, 여복) and Mixed Doubles (혼복: 2M+2F),
 * giving absolute priority to earlier arrivals in the roster while maintaining balanced 4:0, 0:4, or 2:2 gender compositions.
 */
export function generateQueueMatchesByArrivalOrder(
  allPlayers: Player[],
  activeCourtPlayerIds: Set<string> = new Set(),
  existingQueuedMatches: CourtMatch[] = [],
  options: MatchOptions = {
    mode: 'balanced',
    courtCount: 2,
    avoidConsecutiveRests: true,
    avoidDuplicatePartners: true,
  },
  maxMatchesToGenerate?: number,
  activeMatches: CourtMatch[] = []
): CourtMatch[] {
  // 1. Identify players already busy (in existing normal queued matches, plus special match hold players when enough others exist)
  const normalExistingQueue = existingQueuedMatches.filter((m) => !m.isSpecialMatch);
  const busyIds = new Set<string>();
  normalExistingQueue.forEach((m) => {
    busyIds.add(m.teamA.player1Id);
    busyIds.add(m.teamA.player2Id);
    busyIds.add(m.teamB.player1Id);
    busyIds.add(m.teamB.player2Id);
  });

  const specialHoldIds = getSpecialMatchHoldPlayerIds(
    allPlayers,
    activeCourtPlayerIds,
    existingQueuedMatches
  );
  const nonBusyNonHoldCount = allPlayers.filter(
    (p) =>
      !busyIds.has(p.id) &&
      !specialHoldIds.has(p.id) &&
      isPlayerEligibleForMatchmaking(p, activeCourtPlayerIds, existingQueuedMatches)
  ).length;
  if (nonBusyNonHoldCount >= 4) {
    specialHoldIds.forEach((id) => busyIds.add(id));
  }

  // Merge normalExistingQueue and activeMatches partner history and simulated rest rounds into cloned player objects
  const playersWithHistory = mergeQueuedPartnerHistory(
    allPlayers,
    normalExistingQueue,
    activeMatches,
    options.courtCount
  );

  // 2. Filter available active players (excluding those already in existing queue)
  // To assign ALL participants on the roster into queued matches:
  // - Priority 1: Resting players (not currently on court), ordered by arrival index
  // - Priority 2: Players currently on active courts, ordered by arrival index
  // This ensures resting players are placed at the head of the queue (ready to enter courts first),
  // while currently active players are placed in subsequent matches in the queue.
  const relativeOffsetMap = computeRelativeLateOffsetMap(playersWithHistory);

  const activeRoster = playersWithHistory
    .map((p, idx) => ({ player: p, arrivalIndex: idx }))
    .filter(
      ({ player }) =>
        !busyIds.has(player.id) &&
        isPlayerEligibleForMatchmaking(player, activeCourtPlayerIds, existingQueuedMatches)
    )
    .sort((a, b) => {
      // 사용자가 수동으로 순서를 변경했거나 수동 배정/교체에 관여한 선수는 현재 명단 순번(arrivalIndex)을 그대로 존중
      if (a.player.manualInterventionExempt || b.player.manualInterventionExempt) {
        return a.arrivalIndex - b.arrivalIndex;
      }
      const aOffset = relativeOffsetMap[a.player.id] ?? getPlayerEffectiveOffset(a.player, allPlayers);
      const bOffset = relativeOffsetMap[b.player.id] ?? getPlayerEffectiveOffset(b.player, allPlayers);
      if (aOffset !== bOffset) return aOffset - bOffset;
      const regDiff = getPlayerRegistrationTime(a.player) - getPlayerRegistrationTime(b.player);
      if (regDiff !== 0 && Math.abs(regDiff) > 5000) return regDiff;
      return a.arrivalIndex - b.arrivalIndex;
    });

  const restingPlayers = activeRoster.filter(
    ({ player }) => !activeCourtPlayerIds.has(player.id)
  );
  const onCourtPlayers = activeRoster.filter(
    ({ player }) => activeCourtPlayerIds.has(player.id)
  );

  // Combine with sortRank: resting players get arrival order (with relative latecomer tier offset * 500 so later waves don't jump ahead of earlier waves),
  // on-court players get 10000 + arrival order so they are queued after resting players.
  // When avoidConsecutiveRests is active, resting players with consecutiveRestRounds > 0 are prioritized ahead of non-rested players.
  const orderedAvailable = [
    ...restingPlayers.map((item, orderedIdx) => {
      const restBonus =
        options.avoidConsecutiveRests && (item.player.consecutiveRestRounds || 0) > 0
          ? -2000 - Math.min(10, item.player.consecutiveRestRounds || 1) * 100
          : 0;
      const gamesRank = (item.player.gamesPlayed || 0) * 5000;
      return {
        ...item,
        sortRank:
          orderedIdx +
          gamesRank +
          restBonus +
          (!item.player.manualInterventionExempt
            ? (relativeOffsetMap[item.player.id] ?? getPlayerEffectiveOffset(item.player, allPlayers)) * 500
            : 0),
      };
    }),
    ...onCourtPlayers.map((item, orderedIdx) => ({
      ...item,
      sortRank:
        10000 +
        orderedIdx +
        (item.player.gamesPlayed || 0) * 5000 +
        (!item.player.manualInterventionExempt
          ? (relativeOffsetMap[item.player.id] ?? getPlayerEffectiveOffset(item.player, allPlayers)) * 500
          : 0),
    })),
  ];

  if (orderedAvailable.length < 4) {
    throw new Error(
      `대기열을 생성하기 위한 참가자가 부족합니다. (최소 4명 필요, 현재 참가자: ${orderedAvailable.length}명)`
    );
  }

  // Separate by gender while preserving priority rank
  let males = orderedAvailable
    .filter(({ player }) => player.gender === 'M')
    .sort((a, b) => a.sortRank - b.sortRank);
  let females = orderedAvailable
    .filter(({ player }) => player.gender === 'F')
    .sort((a, b) => a.sortRank - b.sortRank);
  const initialMaleCount = males.length;
  const initialFemaleCount = females.length;

  const newMatches: CourtMatch[] = [];

  // Determine how many matches to generate: 참가자 명단 인원을 최대한 모두 배정
  const totalPossibleMatches = Math.floor((males.length + females.length) / 4);
  const targetMatchCount =
    maxMatchesToGenerate !== undefined
      ? Math.min(maxMatchesToGenerate, totalPossibleMatches)
      : totalPossibleMatches;

  const genderPriority = getEffectiveGenderPriority(options);
  const allowMixed = genderPriority !== 'same_gender_first';
  const allowSameGender = genderPriority !== 'mixed_first';

  // 3. Ratio control: "배정 비율이 혼복보다 복식(남복/여복)의 배정 비율을 75% 정도로 해줘 혼복이 될 비율은 25% 인거야"
  // Target: Doubles (남복/여복) ~75%, Mixed Doubles (혼복) ~25%
  let doublesCount = 0;
  let mixedCount = 0;
  const targetMixedMatches =
    genderPriority === 'same_gender_first'
      ? 0
      : genderPriority === 'mixed_first'
      ? targetMatchCount
      : Math.max(
          targetMatchCount >= 2 ? 1 : 0,
          Math.round(targetMatchCount * 0.25)
        );

  // Helper to pick N players strictly by arrival order while honoring:
  // - skill_first (동일/±1급수 최우선), balanced (심한 급수 불균형 시 동일 웨이브 내 미세 조정),
  // - avoidDuplicatePartners (지정 파트너가 있어도 직전 중복 상대/4인 구성 방지),
  // - designated partner pairing within the same arrival wave.
  const pickSameGenderWithPartner = (
    list: typeof males,
    count: number,
    windowSize: number = 6
  ): typeof males => {
    if (list.length <= count) {
      return list.slice(0, count);
    }

    const topSlice = list.slice(0, count);
    const hasTopPartner = topSlice.some((item) => Boolean(item.player.partnerId));
    const evaluateSameGenderFour = (fourPlayers: Player[]) => {
      const bal = balanceDoublesFour(
        fourPlayers[0],
        fourPlayers[1],
        fourPlayers[2],
        fourPlayers[3],
        options.avoidDuplicatePartners,
        options.mode
      );
      const teamAVal =
        (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
      const teamBVal =
        (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
      const teamDiff = Math.abs(teamAVal - teamBVal);
      const rawDup = options.avoidDuplicatePartners
        ? getMatchOverlapPenalty(fourPlayers, true) +
          getPairPenalty(bal.teamA[0], bal.teamA[1], true) +
          getPairPenalty(bal.teamB[0], bal.teamB[1], true) +
          getOpponentPenalty(bal.teamA, bal.teamB, true)
        : 0;
      const partnerBonus = getSameCourtPartnerBonus(fourPlayers);
      return {
        teamDiff,
        rawDup: Math.max(0, rawDup),
        partnerBonus,
      };
    };

    const topEval = count === 4 ? evaluateSameGenderFour(topSlice.map((x) => x.player)) : null;
    const topOverlap = topEval ? topEval.rawDup : 0;
    const baseRank = list[0].sortRank;

    // 1. 실력 우선 모드: 동일 도착 시간대(Wave) 내에서는 같은 급수 → ±1급수 우선 조합 선발
    if (options.mode === 'skill_first' && count === 4) {
      const sameWave = list
        .filter((item) => Math.abs(item.sortRank - baseRank) < 350)
        .slice(0, Math.min(12, list.length));
      if (sameWave.length >= 4) {
        let bestItems = sameWave.slice(0, 4);
        let bestCost = Infinity;
        for (let i = 0; i < sameWave.length - 3; i++) {
          for (let j = i + 1; j < sameWave.length - 2; j++) {
            for (let k = j + 1; k < sameWave.length - 1; k++) {
              for (let l = k + 1; l < sameWave.length; l++) {
                const candItems = [sameWave[i], sameWave[j], sameWave[k], sameWave[l]];
                const candPlayers = candItems.map((x) => x.player);
                const spreadCost = getSkillFirstTierPenalty(candPlayers);
                const ev = evaluateSameGenderFour(candPlayers);
                const rankCost = (i + j + k + l) * 1500;
                const totalCost =
                  spreadCost + ev.teamDiff * 4000 + ev.rawDup - ev.partnerBonus + rankCost;
                if (totalCost < bestCost) {
                  bestCost = totalCost;
                  bestItems = candItems;
                }
              }
            }
          }
        }
        return bestItems;
      }
    }

    // 2. 중복 방지(지정 파트너가 있어도 파트너 동반은 유지하되 직전 중복 상대 회피) 또는 실력 밸런스 심한 불균형(diff >= 2) 보정
    const needDupRefinement = Boolean(options.avoidDuplicatePartners && count === 4 && topOverlap > 0);
    const needBalancedRefinement = Boolean(
      options.mode === 'balanced' && count === 4 && topEval && topEval.teamDiff >= 2
    );

    if (needDupRefinement || needBalancedRefinement) {
      const waveLimit = needDupRefinement ? 8 : 6;
      const sameWave = list
        .filter((item) => Math.abs(item.sortRank - baseRank) < 350)
        .slice(0, Math.min(waveLimit, list.length));
      if (sameWave.length >= 4) {
        let bestItems = sameWave.slice(0, 4);
        let bestCost = Infinity;
        for (let i = 0; i < sameWave.length - 3; i++) {
          for (let j = i + 1; j < sameWave.length - 2; j++) {
            for (let k = j + 1; k < sameWave.length - 1; k++) {
              for (let l = k + 1; l < sameWave.length; l++) {
                const candItems = [sameWave[i], sameWave[j], sameWave[k], sameWave[l]];
                const candPlayers = candItems.map((x) => x.player);
                const ev = evaluateSameGenderFour(candPlayers);
                const rankCost = (i + j + k + l) * (needDupRefinement ? 3500 : 4200);
                const mustCost = i === 0 ? 0 : 25000;
                const diffCost = options.mode === 'balanced' ? ev.teamDiff * 7000 : 0;
                const totalCost = ev.rawDup - ev.partnerBonus + diffCost + rankCost + mustCost;
                if (totalCost < bestCost) {
                  bestCost = totalCost;
                  bestItems = candItems;
                }
              }
            }
          }
        }
        return bestItems;
      }
    }

    // 지정 파트너가 없고 이전 배정 경기와 중복도 없다면 참가순 그대로 상위 N명 즉시 반환
    if (!hasTopPartner && topOverlap === 0) {
      return topSlice;
    }

    const picked: typeof males = [];
    const usedIds = new Set<string>();
    const windowList = list
      .filter((item) => Math.abs(item.sortRank - baseRank) < 350)
      .slice(0, Math.min(list.length, windowSize));

    for (const item of list) {
      if (picked.length >= count) break;
      if (usedIds.has(item.player.id)) continue;
      picked.push(item);
      usedIds.add(item.player.id);

      if (picked.length < count && item.player.partnerId) {
        const partnerItem = windowList.find(
          (cand) =>
            !usedIds.has(cand.player.id) &&
            areDesignatedPartners(item.player, cand.player) &&
            Math.abs(cand.sortRank - item.sortRank) < 350
        );
        if (partnerItem) {
          picked.push(partnerItem);
          usedIds.add(partnerItem.player.id);
        }
      }
    }
    return picked;
  };

  for (let mIdx = 0; mIdx < targetMatchCount; mIdx++) {
    if (males.length + females.length < 4) break;

    type MatchCandidateOption = {
      type: 'MD' | 'WD' | 'XD' | 'X3M' | 'X3F';
      malesUsed: typeof males;
      femalesUsed: typeof females;
      avgArrivalIndex: number;
      maxArrivalIndex: number;
      hasPartnerPair: boolean;
      title: string;
    };

    const validOptions: MatchCandidateOption[] = [];

    // Can we form MD (남복 4M)?
    if (allowSameGender && males.length >= 4) {
      const top4M = pickSameGenderWithPartner(males, 4, 6);
      const hasPartnerPair = top4M.some((a) =>
        top4M.some((b) => a.player.id !== b.player.id && areDesignatedPartners(a.player, b.player))
      );
      const avgArrival = top4M.reduce((sum, item) => sum + item.sortRank, 0) / 4;
      const maxArrival = Math.max(...top4M.map((item) => item.sortRank));
      validOptions.push({
        type: 'MD',
        malesUsed: top4M,
        femalesUsed: [],
        avgArrivalIndex: hasPartnerPair ? avgArrival - 2.0 : avgArrival,
        maxArrivalIndex: maxArrival,
        hasPartnerPair,
        title: '남복',
      });
    }

    // Can we form WD (여복 4F)?
    if (allowSameGender && females.length >= 4) {
      const top4F = pickSameGenderWithPartner(females, 4, 6);
      const hasPartnerPair = top4F.some((a) =>
        top4F.some((b) => a.player.id !== b.player.id && areDesignatedPartners(a.player, b.player))
      );
      const avgArrival = top4F.reduce((sum, item) => sum + item.sortRank, 0) / 4;
      const maxArrival = Math.max(...top4F.map((item) => item.sortRank));
      validOptions.push({
        type: 'WD',
        malesUsed: [],
        femalesUsed: top4F,
        avgArrivalIndex: hasPartnerPair ? avgArrival - 2.0 : avgArrival,
        maxArrivalIndex: maxArrival,
        hasPartnerPair,
        title: '여복',
      });
    }

    // Can we form XD (혼복 2M + 2F)?
    if (allowMixed && males.length >= 2 && females.length >= 2) {
      let top2M = males.slice(0, 2);
      let top2F = females.slice(0, 2);
      const baseMRank = males[0].sortRank;
      const baseFRank = females[0].sortRank;
      // 동일 도착/휴식 웨이브 내에서만 후보 윈도우 구성 (코트 진행중 선수나 후발 지각자가 대기자를 제치고 끌려오는 현상 원천 차단)
      const sameWaveM = males
        .filter((item) => Math.abs(item.sortRank - baseMRank) < 350)
        .slice(0, Math.min(8, males.length));
      const sameWaveF = females
        .filter((item) => Math.abs(item.sortRank - baseFRank) < 350)
        .slice(0, Math.min(8, females.length));
      const windowM = sameWaveM.length >= 2 ? sameWaveM : males.slice(0, 2);
      const windowF = sameWaveF.length >= 2 ? sameWaveF : females.slice(0, 2);

      const evalMixedCandidate = (m1: Player, m2: Player, f1: Player, f2: Player) => {
        const bal = balanceMixedDoublesFour(m1, m2, f1, f2, options.avoidDuplicatePartners, options.mode);
        const four = [m1, m2, f1, f2];
        const teamAVal =
          (TIER_SCORES[bal.teamA[0].tier] || 1) + (TIER_SCORES[bal.teamA[1].tier] || 1);
        const teamBVal =
          (TIER_SCORES[bal.teamB[0].tier] || 1) + (TIER_SCORES[bal.teamB[1].tier] || 1);
        const teamDiff = Math.abs(teamAVal - teamBVal);
        const rawDup = options.avoidDuplicatePartners
          ? getMatchOverlapPenalty(four, true) +
            getPairPenalty(bal.teamA[0], bal.teamA[1], true) +
            getPairPenalty(bal.teamB[0], bal.teamB[1], true) +
            getOpponentPenalty(bal.teamA, bal.teamB, true)
          : 0;
        const partnerBonus = getSameCourtPartnerBonus(four);
        return {
          teamDiff,
          rawDup: Math.max(0, rawDup),
          partnerBonus,
        };
      };

      // 참가순 상위권(동일 웨이브) 내에 혼복 지정 파트너 쌍(남+여)이 있는지 확인
      const mixedM = windowM.find((m) =>
        windowF.some(
          (f) =>
            areDesignatedPartners(m.player, f.player) &&
            Math.abs(m.sortRank - f.sortRank) < 350
        )
      );

      if (options.mode === 'skill_first') {
        if (windowM.length >= 2 && windowF.length >= 2) {
          let bestM = [windowM[0], windowM[1]];
          let bestF = [windowF[0], windowF[1]];
          let bestCost = Infinity;
          for (let mi = 0; mi < windowM.length - 1; mi++) {
            for (let mj = mi + 1; mj < windowM.length; mj++) {
              for (let fi = 0; fi < windowF.length - 1; fi++) {
                for (let fj = fi + 1; fj < windowF.length; fj++) {
                  const four = [windowM[mi].player, windowM[mj].player, windowF[fi].player, windowF[fj].player];
                  const spreadCost = getSkillFirstTierPenalty(four);
                  const ev = evalMixedCandidate(
                    windowM[mi].player,
                    windowM[mj].player,
                    windowF[fi].player,
                    windowF[fj].player
                  );
                  const rankCost = (mi + mj + fi + fj) * 1500;
                  const totalCost =
                    spreadCost + ev.teamDiff * 4000 + ev.rawDup - ev.partnerBonus + rankCost;
                  if (totalCost < bestCost) {
                    bestCost = totalCost;
                    bestM = [windowM[mi], windowM[mj]];
                    bestF = [windowF[fi], windowF[fj]];
                  }
                }
              }
            }
          }
          top2M = bestM;
          top2F = bestF;
        }
      } else {
        const topMixedEval = evalMixedCandidate(
          top2M[0].player,
          top2M[1].player,
          top2F[0].player,
          top2F[1].player
        );
        const needMixedDup = Boolean(options.avoidDuplicatePartners && topMixedEval.rawDup > 0);
        const needMixedBal = Boolean(options.mode === 'balanced' && topMixedEval.teamDiff >= 2);

        if ((needMixedDup || needMixedBal || Boolean(mixedM)) && (windowM.length > 2 || windowF.length > 2)) {
          const searchM = windowM.slice(0, Math.min(6, windowM.length));
          const searchF = windowF.slice(0, Math.min(6, windowF.length));
          let bestM = top2M;
          let bestF = top2F;
          let bestCost = Infinity;
          for (let mi = 0; mi < searchM.length - 1; mi++) {
            for (let mj = mi + 1; mj < searchM.length; mj++) {
              for (let fi = 0; fi < searchF.length - 1; fi++) {
                for (let fj = fi + 1; fj < searchF.length; fj++) {
                  const ev = evalMixedCandidate(
                    searchM[mi].player,
                    searchM[mj].player,
                    searchF[fi].player,
                    searchF[fj].player
                  );
                  const rankCost = (mi + mj + fi + fj) * (needMixedDup ? 3500 : 4200);
                  const diffCost = options.mode === 'balanced' ? ev.teamDiff * 7000 : 0;
                  const totalCost = ev.rawDup - ev.partnerBonus + diffCost + rankCost;
                  if (totalCost < bestCost) {
                    bestCost = totalCost;
                    bestM = [searchM[mi], searchM[mj]];
                    bestF = [searchF[fi], searchF[fj]];
                  }
                }
              }
            }
          }
          top2M = bestM;
          top2F = bestF;
        } else if (mixedM) {
          const mixedF = windowF.find((f) => areDesignatedPartners(mixedM.player, f.player))!;
          top2M = [mixedM, ...males.filter((m) => m.player.id !== mixedM.player.id).slice(0, 1)];
          top2F = [mixedF, ...females.filter((f) => f.player.id !== mixedF.player.id).slice(0, 1)];
        }
      }

      const hasPartnerPair = top2M.some((m) =>
        top2F.some((f) => areDesignatedPartners(m.player, f.player))
      );
      const avgArrival =
        (top2M[0].sortRank +
          top2M[1].sortRank +
          top2F[0].sortRank +
          top2F[1].sortRank) /
        4;
      const maxArrival = Math.max(
        top2M[0].sortRank,
        top2M[1].sortRank,
        top2F[0].sortRank,
        top2F[1].sortRank
      );
      validOptions.push({
        type: 'XD',
        malesUsed: top2M,
        femalesUsed: top2F,
        avgArrivalIndex: hasPartnerPair ? avgArrival - 2.5 : avgArrival,
        maxArrivalIndex: maxArrival,
        hasPartnerPair,
        title: '혼복',
      });
    }

    // If no pure standard match (4M, 4F, or 2M+2F) can be formed from unassigned pool,
    // break out to borrow from earlier assigned teams (starting from newMatches[0])
    if (validOptions.length === 0) break;

    const remainingMatches = targetMatchCount - mIdx;
    const mixedNeeded = targetMixedMatches - mixedCount;

    const hasDoublesOption = validOptions.some((o) => o.type === 'MD' || o.type === 'WD');
    const hasMixedOption = validOptions.some((o) => o.type === 'XD');
    const xdOptionObj = validOptions.find((o) => o.type === 'XD');

    let preferMixed = false;
    if (genderPriority === 'same_gender_first') {
      preferMixed = false;
    } else if (genderPriority === 'mixed_first') {
      preferMixed = hasMixedOption;
    } else if (!hasDoublesOption && hasMixedOption) {
      preferMixed = true;
    } else if (hasDoublesOption && !hasMixedOption) {
      preferMixed = false;
    } else if (hasDoublesOption && hasMixedOption) {
      if (xdOptionObj?.hasPartnerPair) {
        preferMixed = true;
      } else if (mixedCount >= targetMixedMatches) {
        preferMixed = false;
      } else if (mixedNeeded >= remainingMatches) {
        preferMixed = true;
      } else {
        if (doublesCount < 2 || (doublesCount < 3 * (mixedCount + 1) && remainingMatches > mixedNeeded + 1)) {
          preferMixed = false;
        } else {
          preferMixed = true;
        }
      }
    }

    const prevType = newMatches.length > 0 ? newMatches[newMatches.length - 1].title : '';

    validOptions.sort((a, b) => {
      const aIsMixed = a.type === 'XD';
      const bIsMixed = b.type === 'XD';

      // 혼복우선 설정일 때는 같은 시간대(지각 오프셋 단계) 내에서 혼복을 최우선 선택
      if (genderPriority === 'mixed_first' && Math.abs(a.avgArrivalIndex - b.avgArrivalIndex) < 250) {
        if (preferMixed && aIsMixed && !bIsMixed) return -1;
        if (preferMixed && !aIsMixed && bIsMixed) return 1;
      }

      // 실력 우선 모드일 때는 같은 시간대(지각 오프셋 단계) 내에서 같은 급수(spread 0) → ±1급수(spread 1) 조합 최우선 선택
      if (options.mode === 'skill_first' && Math.abs(a.avgArrivalIndex - b.avgArrivalIndex) < 250) {
        const aSpread = getFourTierSpread([
          ...a.malesUsed.map((x) => x.player),
          ...a.femalesUsed.map((x) => x.player),
        ]);
        const bSpread = getFourTierSpread([
          ...b.malesUsed.map((x) => x.player),
          ...b.femalesUsed.map((x) => x.player),
        ]);
        if (aSpread !== bSpread) return aSpread - bSpread;
      }

      // 1. 참가순(도착 순서) 최우선: 먼저 온 참가자 그룹(평균 참가순 및 최대 순번)이 눈에 띄게 앞선다면 급수나 종목에 무관하게 먼저 배정
      const arrivalDiff = a.avgArrivalIndex - b.avgArrivalIndex;
      if (Math.abs(arrivalDiff) > 1.25) {
        return arrivalDiff;
      }
      const maxDiff = a.maxArrivalIndex - b.maxArrivalIndex;
      if (Math.abs(maxDiff) > 2) {
        return maxDiff;
      }

      // 2. 참가순이 거의 동일한 후보 간에는 복식/혼복 비율 및 남복/여복 교차 적용
      if (preferMixed && aIsMixed && !bIsMixed) return -1;
      if (preferMixed && !aIsMixed && bIsMixed) return 1;
      if (!preferMixed && !aIsMixed && bIsMixed) return -1;
      if (!preferMixed && aIsMixed && !bIsMixed) return 1;

      if (!aIsMixed && !bIsMixed && prevType) {
        if (a.title.includes(prevType) && !b.title.includes(prevType)) return 1;
        if (!a.title.includes(prevType) && b.title.includes(prevType)) return -1;
      }

      return arrivalDiff;
    });

    const chosenOption = validOptions[0];

    // Balance teams
    let teamAPlayers: [Player, Player];
    let teamBPlayers: [Player, Player];

    if (chosenOption.type === 'MD') {
      const p = chosenOption.malesUsed.map((x) => x.player);
      const balanced = balanceDoublesFour(p[0], p[1], p[2], p[3], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      const usedIds = new Set(p.map((x) => x.id));
      males = males.filter((x) => !usedIds.has(x.player.id));
    } else if (chosenOption.type === 'WD') {
      const p = chosenOption.femalesUsed.map((x) => x.player);
      const balanced = balanceDoublesFour(p[0], p[1], p[2], p[3], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      const usedIds = new Set(p.map((x) => x.id));
      females = females.filter((x) => !usedIds.has(x.player.id));
    } else {
      const m = chosenOption.malesUsed.map((x) => x.player);
      const f = chosenOption.femalesUsed.map((x) => x.player);
      const balanced = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      const usedMIds = new Set(m.map((x) => x.id));
      const usedFIds = new Set(f.map((x) => x.id));
      males = males.filter((x) => !usedMIds.has(x.player.id));
      females = females.filter((x) => !usedFIds.has(x.player.id));
    }

    recordFormedMatchTierPattern([...teamAPlayers, ...teamBPlayers]);

    const match: CourtMatch = {
      id: generateId(),
      courtNumber: 0,
      round: 1,
      teamA: {
        player1Id: teamAPlayers[0].id,
        player2Id: teamAPlayers[1].id,
        score: 0,
      },
      teamB: {
        player1Id: teamBPlayers[0].id,
        player2Id: teamBPlayers[1].id,
        score: 0,
      },
      status: 'queued',
      title: chosenOption.title,
      startedAt: Date.now(),
    };

    newMatches.push(match);

    // Update in-memory partner and opponent history for cloned candidate players so subsequent matches in this batch avoid duplicate assigned matches
    updateInMemoryMatchHistory(playersWithHistory, teamAPlayers, teamBPlayers);

    if (chosenOption.type === 'MD' || chosenOption.type === 'WD') {
      doublesCount++;
    } else {
      mixedCount++;
    }
  }

  // Helper to retrieve borrowable players from earlier assigned teams,
  // prioritizing the first assigned team (newMatches[0]) as requested
  const getBorrowablePlayers = () => {
    const list: Player[] = [];
    const seen = new Set<string>();
    for (const match of newMatches) {
      const ids = [
        match.teamA.player1Id,
        match.teamA.player2Id,
        match.teamB.player1Id,
        match.teamB.player2Id,
      ];
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          const p = playersWithHistory.find((x) => x.id === id);
          if (p) list.push(p);
        }
      }
    }
    return list;
  };

  // Remaining unassigned players resolution:
  // User instruction: "3:1 배정은 만들지 말고 먼저 참가해 제일 처음 배정된 팀에서 대려와 복식/혼복 배정을 해줘"
  // 잔여 인원의 지정 파트너가 앞선 배정 팀(borrowable)에 있다면 우선 차출하여 파트너 동반 코트 배정 보장
  while (males.length > 0 || females.length > 0) {
    const rawBorrowable = getBorrowablePlayers().filter((p) =>
      isPlayerEligibleForMatchmaking(p, activeCourtPlayerIds, [...existingQueuedMatches, ...newMatches])
    );
    const nonHoldBorrowable = rawBorrowable.filter((p) => !specialHoldIds.has(p.id));
    const borrowable = nonHoldBorrowable.length >= 4 ? nonHoldBorrowable : rawBorrowable;
    const unassignedPlayers = [
      ...males.map((x) => x.player),
      ...females.map((x) => x.player),
    ];
    const prioritizeBorrow = (list: Player[]) => {
      return [...list].sort((a, b) => {
        // 늦게 등록된 선수는 상대평가 오프셋 단계에 따라 추가 차출(보충 경기)에서 후순위로 배치하여 앞선 단계 선수와 배정 수가 같아지거나 연속 게임에 들어가는 것을 방지
        const aOffset = relativeOffsetMap[a.id] ?? getPlayerEffectiveOffset(a, allPlayers);
        const bOffset = relativeOffsetMap[b.id] ?? getPlayerEffectiveOffset(b, allPlayers);
        if (aOffset !== bOffset) return aOffset - bOffset;
        const aIsPartner = unassignedPlayers.some((u) => areDesignatedPartners(u, a)) ? 1 : 0;
        const bIsPartner = unassignedPlayers.some((u) => areDesignatedPartners(u, b)) ? 1 : 0;
        if (bIsPartner !== aIsPartner) return bIsPartner - aIsPartner;
        if (options.avoidDuplicatePartners) {
          const aDup = unassignedPlayers.reduce(
            (sum, u) =>
              sum +
              (u.partnerHistory?.[a.id] || 0) * 2 +
              (u.opponentHistory?.[a.id] || 0),
            0
          );
          const bDup = unassignedPlayers.reduce(
            (sum, u) =>
              sum +
              (u.partnerHistory?.[b.id] || 0) * 2 +
              (u.opponentHistory?.[b.id] || 0),
            0
          );
          if (aDup !== bDup) return aDup - bDup;
        }
        if ((options.mode === 'skill_first' || options.mode === 'balanced') && unassignedPlayers.length > 0) {
          const avgTier =
            unassignedPlayers.reduce((s, u) => s + (TIER_SCORES[u.tier] || 1), 0) /
            unassignedPlayers.length;
          const aTierGap = Math.abs((TIER_SCORES[a.tier] || 1) - avgTier);
          const bTierGap = Math.abs((TIER_SCORES[b.tier] || 1) - avgTier);
          if (Math.abs(aTierGap - bTierGap) > 0.01) return aTierGap - bTierGap;
        }
        return getPlayerRegistrationTime(a) - getPlayerRegistrationTime(b);
      });
    };
    const bMales = prioritizeBorrow(borrowable.filter((p) => p.gender === 'M'));
    const bFemales = prioritizeBorrow(borrowable.filter((p) => p.gender === 'F'));

    let teamAPlayers: [Player, Player] | null = null;
    let teamBPlayers: [Player, Player] | null = null;
    let title = '';

    if (genderPriority === 'same_gender_first') {
      if (males.length > 0) {
        const takeM = males.slice(0, Math.min(4, males.length)).map((x) => x.player);
        const needed = 4 - takeM.length;
        const takeIds = new Set(takeM.map((p) => p.id));
        const availBMales = bMales.filter((p) => !takeIds.has(p.id));
        if (availBMales.length >= needed) {
          const fourM = [...takeM, ...availBMales.slice(0, needed)];
          const balanced = balanceDoublesFour(fourM[0], fourM[1], fourM[2], fourM[3], options.avoidDuplicatePartners, options.mode);
          teamAPlayers = balanced.teamA;
          teamBPlayers = balanced.teamB;
          title = '남복';
        }
        males = males.slice(takeM.length);
      } else if (females.length > 0) {
        const takeF = females.slice(0, Math.min(4, females.length)).map((x) => x.player);
        const needed = 4 - takeF.length;
        const takeIds = new Set(takeF.map((p) => p.id));
        const availBFemales = bFemales.filter((p) => !takeIds.has(p.id));
        if (availBFemales.length >= needed) {
          const fourF = [...takeF, ...availBFemales.slice(0, needed)];
          const balanced = balanceDoublesFour(fourF[0], fourF[1], fourF[2], fourF[3], options.avoidDuplicatePartners, options.mode);
          teamAPlayers = balanced.teamA;
          teamBPlayers = balanced.teamB;
          title = '여복';
        }
        females = females.slice(takeF.length);
      } else {
        break;
      }
    } else if (genderPriority === 'mixed_first') {
      // 혼복우선: 잔여 인원도 반드시 앞선 혼복 팀에서 차출하여 정규 혼복(2남 2여) 전용으로 편성 (남복·여복 배제)
      const takeM = males.slice(0, Math.min(2, males.length)).map((x) => x.player);
      const takeF = females.slice(0, Math.min(2, females.length)).map((x) => x.player);
      if (takeM.length === 0 && takeF.length === 0) {
        break;
      }
      const needM = 2 - takeM.length;
      const needF = 2 - takeF.length;
      const takeMIds = new Set(takeM.map((p) => p.id));
      const takeFIds = new Set(takeF.map((p) => p.id));
      const availBMales = bMales.filter((p) => !takeMIds.has(p.id));
      const availBFemales = bFemales.filter((p) => !takeFIds.has(p.id));
      if (availBMales.length >= needM && availBFemales.length >= needF) {
        const finalM = [...takeM, ...availBMales.slice(0, needM)];
        const finalF = [...takeF, ...availBFemales.slice(0, needF)];
        const balanced = balanceMixedDoublesFour(
          finalM[0],
          finalM[1],
          finalF[0],
          finalF[1],
          options.avoidDuplicatePartners,
          options.mode
        );
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '혼복';
      }
      males = males.slice(takeM.length);
      females = females.slice(takeF.length);
    } else if (males.length >= 3 && bMales.length >= 1) {
      const p = males.slice(0, 3).map((x) => x.player);
      const balanced = balanceDoublesFour(p[0], p[1], p[2], bMales[0], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      title = '남복';
      males = males.slice(3);
    } else if (females.length >= 3 && bFemales.length >= 1) {
      const p = females.slice(0, 3).map((x) => x.player);
      const balanced = balanceDoublesFour(p[0], p[1], p[2], bFemales[0], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      title = '여복';
      females = females.slice(3);
    } else if (males.length >= 2 && females.length >= 1 && bFemales.length >= 1) {
      const m = males.slice(0, 2).map((x) => x.player);
      const f = [females[0].player, bFemales[0]];
      const balanced = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      title = '혼복';
      males = males.slice(2);
      females = females.slice(1);
    } else if (males.length >= 1 && females.length >= 2 && bMales.length >= 1) {
      const m = [males[0].player, bMales[0]];
      const f = females.slice(0, 2).map((x) => x.player);
      const balanced = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      title = '혼복';
      males = males.slice(1);
      females = females.slice(2);
    } else if (males.length >= 1 && females.length >= 1 && bMales.length >= 1 && bFemales.length >= 1) {
      const m = [males[0].player, bMales[0]];
      const f = [females[0].player, bFemales[0]];
      const balanced = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], options.avoidDuplicatePartners, options.mode);
      teamAPlayers = balanced.teamA;
      teamBPlayers = balanced.teamB;
      title = '혼복';
      males = males.slice(1);
      females = females.slice(1);
    } else if (males.length >= 2) {
      const p = males.slice(0, 2).map((x) => x.player);
      if (bMales.length >= 2) {
        const balanced = balanceDoublesFour(p[0], p[1], bMales[0], bMales[1], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '남복';
      } else if (bFemales.length >= 2) {
        const balanced = balanceMixedDoublesFour(p[0], p[1], bFemales[0], bFemales[1], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '혼복';
      }
      males = males.slice(2);
    } else if (females.length >= 2) {
      const p = females.slice(0, 2).map((x) => x.player);
      if (bFemales.length >= 2) {
        const balanced = balanceDoublesFour(p[0], p[1], bFemales[0], bFemales[1], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '여복';
      } else if (bMales.length >= 2) {
        const balanced = balanceMixedDoublesFour(bMales[0], bMales[1], p[0], p[1], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '혼복';
      }
      females = females.slice(2);
    } else if (males.length === 1) {
      if (bMales.length >= 1 && bFemales.length >= 2) {
        const m = [males[0].player, bMales[0]];
        const f = [bFemales[0], bFemales[1]];
        const balanced = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '혼복';
      } else if (bMales.length >= 3) {
        const balanced = balanceDoublesFour(males[0].player, bMales[0], bMales[1], bMales[2], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '남복';
      }
      males = males.slice(1);
    } else if (females.length === 1) {
      if (bMales.length >= 2 && bFemales.length >= 1) {
        const m = [bMales[0], bMales[1]];
        const f = [females[0].player, bFemales[0]];
        const balanced = balanceMixedDoublesFour(m[0], m[1], f[0], f[1], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '혼복';
      } else if (bFemales.length >= 3) {
        const balanced = balanceDoublesFour(females[0].player, bFemales[0], bFemales[1], bFemales[2], options.avoidDuplicatePartners, options.mode);
        teamAPlayers = balanced.teamA;
        teamBPlayers = balanced.teamB;
        title = '여복';
      }
      females = females.slice(1);
    } else {
      break;
    }

    // 완전 랜덤 모드이고 종목 전용(복식우선/혼복우선)이 아닐 때: 차출할 앞선 경기가 없고 3:1 성비 불균형(3M+1F 또는 3F+1M)만 남은 경우 3:1 혼복 허용
    if (
      !teamAPlayers &&
      !teamBPlayers &&
      options.mode === 'random' &&
      allowMixed &&
      allowSameGender &&
      newMatches.length === 0
    ) {
      const remAllMales = orderedAvailable
        .filter(({ player }) => player.gender === 'M')
        .map((x) => x.player);
      const remAllFemales = orderedAvailable
        .filter(({ player }) => player.gender === 'F')
        .map((x) => x.player);
      if (remAllMales.length >= 3 && remAllFemales.length >= 1) {
        const x3mRes = selectRandomThreeAndOne(
          remAllMales,
          remAllFemales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          allPlayers,
          options.avoidConsecutiveRests
        );
        teamAPlayers = x3mRes.teamA;
        teamBPlayers = x3mRes.teamB;
        title = '혼복(3:1)';
        males = [];
        females = [];
      } else if (remAllFemales.length >= 3 && remAllMales.length >= 1) {
        const x3fRes = selectRandomThreeAndOne(
          remAllFemales,
          remAllMales,
          options.avoidDuplicatePartners,
          undefined,
          undefined,
          allPlayers,
          options.avoidConsecutiveRests
        );
        teamAPlayers = x3fRes.teamA;
        teamBPlayers = x3fRes.teamB;
        title = '혼복(3:1)';
        males = [];
        females = [];
      }
    }

    if (!teamAPlayers || !teamBPlayers) {
      continue;
    }

    const match: CourtMatch = {
      id: generateId(),
      courtNumber: 0,
      round: 1,
      teamA: {
        player1Id: teamAPlayers[0].id,
        player2Id: teamAPlayers[1].id,
        score: 0,
      },
      teamB: {
        player1Id: teamBPlayers[0].id,
        player2Id: teamBPlayers[1].id,
        score: 0,
      },
      status: 'queued',
      title,
      startedAt: Date.now(),
    };

    newMatches.push(match);

    // Update in-memory partner and opponent history for borrowed/assigned candidate players
    updateInMemoryMatchHistory(playersWithHistory, teamAPlayers, teamBPlayers);
  }


  const verifiedArrivalMatches = enforceMatchExclusionOnMatchBatch(
    newMatches,
    orderedAvailable.map((item) => item.player),
    options
  );

  if (verifiedArrivalMatches.length === 0) {
    if (
      orderedAvailable.length >= 4 &&
      orderedAvailable.some((item) => (item.player.excludedPlayerIds?.length || 0) > 0)
    ) {
      throw new Error(
        '매칭 차단 설정으로 인해 현재 참가자 구성으로는 같은 코트에 배정할 수 있는 경기가 없습니다.'
      );
    }
    if (genderPriority === 'same_gender_first') {
      throw new Error(
        `복식우선 설정에서는 남복(남 4명) 또는 여복(여 4명)만 편성 가능합니다. (현재 참가자: 남 ${initialMaleCount}명, 여 ${initialFemaleCount}명)`
      );
    }
    if (genderPriority === 'mixed_first') {
      throw new Error(
        `혼복우선 설정에서는 혼복(남 2명, 여 2명)만 편성 가능합니다. (현재 참가자: 남 ${initialMaleCount}명, 여 ${initialFemaleCount}명)`
      );
    }
    throw new Error('참가자 순서에 맞춰 배정할 수 있는 유효한 복식/혼복 조합을 생성하지 못했습니다.');
  }

  return verifiedArrivalMatches;
}

/**
 * 스페셜 게임(isSpecialMatch === true)에 등록된 4명의 선수들이
 * 대기열에서 자기 차례를 기다리는 동안 일반 자동 생성/대기열 생성에 중복 차출되어
 * 기준 단계가 계속 올라가거나 코트에 뿔뿔이 흩어지는 현상을 방지하기 위해 보호(Hold)할 선수 ID 집합을 반환합니다.
 */
export function getSpecialMatchHoldPlayerIds(
  _allPlayers: Player[],
  _activeCourtPlayerIds: Set<string> = new Set(),
  queuedMatches: CourtMatch[] = [],
  _precomputedRawAssignedMap?: Record<string, number>
): Set<string> {
  const holdIds = new Set<string>();
  const specialMatches = (queuedMatches || []).filter((m) => Boolean(m.isSpecialMatch));
  if (specialMatches.length === 0) return holdIds;

  for (const sm of specialMatches) {
    const ids = [
      sm.teamA?.player1Id,
      sm.teamA?.player2Id,
      sm.teamB?.player1Id,
      sm.teamB?.player2Id,
    ].filter((id): id is string => Boolean(id));
    for (const id of ids) {
      holdIds.add(id);
    }
  }

  return holdIds;
}

/**
 * 선택한 4명의 선수로 대기열 가장 아래에 등록되는 스페셜 게임(isSpecialMatch: true)을 생성합니다.
 */
export function createSpecialMatchFromSelectedPlayers(
  selectedPlayerIds: string[],
  allPlayers: Player[],
  options?: MatchOptions,
  activeMatches: CourtMatch[] = [],
  existingQueuedMatches: CourtMatch[] = []
): CourtMatch {
  const uniqueIds = Array.from(new Set(selectedPlayerIds.filter(Boolean)));
  if (uniqueIds.length !== 4) {
    throw new Error('스페셜 게임 생성은 정확히 4명의 선수를 선택해야 합니다.');
  }

  const selectedPlayers = uniqueIds
    .map((id) => allPlayers.find((p) => p.id === id))
    .filter((p): p is Player => Boolean(p));

  if (selectedPlayers.length !== 4) {
    throw new Error('선택한 선수 정보를 찾을 수 없습니다.');
  }

  const specialExcludedPairs = getExcludedPairsInGroup(selectedPlayers);
  if (specialExcludedPairs.length > 0) {
    throw new Error(
      `매칭 차단으로 설정된 회원(${formatExcludedPairsMessage(specialExcludedPairs)})은 같은 스페셜 게임(같은 코트)에 배정할 수 없습니다.\n전체 회원 관리의 매칭 차단에서 해제 후 이용해 주세요.`
    );
  }

  const selectedIdSet = new Set(uniqueIds);
  const hasIdenticalSpecialInQueue = (existingQueuedMatches || []).some((m) => {
    if (!m.isSpecialMatch) return false;
    const mIds = [
      m.teamA?.player1Id,
      m.teamA?.player2Id,
      m.teamB?.player1Id,
      m.teamB?.player2Id,
    ].filter((id): id is string => Boolean(id));
    return mIds.length === 4 && mIds.every((id) => selectedIdSet.has(id));
  });
  if (hasIdenticalSpecialInQueue) {
    throw new Error('선택한 4명으로 생성된 스페셜 게임이 이미 대기열에 있습니다.');
  }

  for (const sp of selectedPlayers) {
    if (
      !sp.isActive ||
      sp.attendancePending ||
      sp.specialStatus === 'resting' ||
      sp.specialStatus === 'lesson' ||
      sp.specialStatus === 'exited' ||
      isPlayerLastMatchCompleted(sp)
    ) {
      const reason =
        sp.specialStatus === 'resting'
          ? '휴식중'
          : sp.specialStatus === 'lesson'
          ? '레슨중'
          : '퇴장/마지막판 완료';
      throw new Error(`${sp.name} 선수는 현재 [${reason}] 상태이므로 스페셜 게임을 생성할 수 없습니다.`);
    }
  }

  const activeCourtIds = new Set<string>();
  (activeMatches || []).forEach((m) => {
    if (m && m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });

  const normalQueue = (existingQueuedMatches || []).filter((m) => !m.isSpecialMatch);
  const normalQueueCountMap: Record<string, number> = {};
  normalQueue.forEach((m) => {
    [m.teamA?.player1Id, m.teamA?.player2Id, m.teamB?.player1Id, m.teamB?.player2Id].forEach(
      (id) => {
        if (id) normalQueueCountMap[id] = (normalQueueCountMap[id] || 0) + 1;
      }
    );
  });

  const eligiblePlayers = allPlayers.filter(
    (p) =>
      p.isActive &&
      !p.attendancePending &&
      p.specialStatus !== 'resting' &&
      p.specialStatus !== 'lesson' &&
      p.specialStatus !== 'exited' &&
      !isPlayerLastMatchCompleted(p)
  );

  const assignedRawMap: Record<string, number> = {};
  eligiblePlayers.forEach((p) => {
    const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
    const inNormalQueue = normalQueueCountMap[p.id] || 0;
    assignedRawMap[p.id] = (p.gamesPlayed || 0) + inCourt + inNormalQueue;
  });

  const relativeOffsetMap = computeRelativeLateOffsetMap(eligiblePlayers, {
    rawAssignedMap: assignedRawMap,
  });

  const getAssignedIntLevel = (p: Player): number => {
    const raw = assignedRawMap[p.id] ?? p.gamesPlayed ?? 0;
    const offset = relativeOffsetMap[p.id] ?? getPlayerEffectiveOffset(p, allPlayers);
    return raw + offset;
  };

  // 생성 시점의 선택 선수 4명의 기준 배정 단계(최댓값)를 목표 단계로 기록
  const specialTargetLevel = Math.max(...selectedPlayers.map((p) => getAssignedIntLevel(p)));

  const avoidDup = options?.avoidDuplicatePartners ?? true;
  const currentMode = options?.mode ?? 'balanced';
  const males = selectedPlayers.filter((p) => p.gender === 'M');
  const females = selectedPlayers.filter((p) => p.gender === 'F');

  let matchTitle = '스페셜';
  let teamAPlayers: [Player, Player];
  let teamBPlayers: [Player, Player];

  if (males.length === 4) {
    matchTitle = '스페셜 남복';
    const balanced = balanceDoublesFour(
      selectedPlayers[0],
      selectedPlayers[1],
      selectedPlayers[2],
      selectedPlayers[3],
      avoidDup,
      currentMode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (females.length === 4) {
    matchTitle = '스페셜 여복';
    const balanced = balanceDoublesFour(
      selectedPlayers[0],
      selectedPlayers[1],
      selectedPlayers[2],
      selectedPlayers[3],
      avoidDup,
      currentMode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (males.length === 2 && females.length === 2) {
    matchTitle = '스페셜 혼복';
    const balanced = balanceMixedDoublesFour(
      males[0],
      males[1],
      females[0],
      females[1],
      avoidDup,
      currentMode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (males.length === 3 && females.length === 1) {
    matchTitle = '스페셜 혼복(3:1)';
    const balanced = balanceThreeAndOne(
      females[0],
      [males[0], males[1], males[2]],
      avoidDup,
      currentMode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else if (females.length === 3 && males.length === 1) {
    matchTitle = '스페셜 혼복(3:1)';
    const balanced = balanceThreeAndOne(
      males[0],
      [females[0], females[1], females[2]],
      avoidDup,
      currentMode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  } else {
    const balanced = balanceDoublesFour(
      selectedPlayers[0],
      selectedPlayers[1],
      selectedPlayers[2],
      selectedPlayers[3],
      avoidDup,
      currentMode
    );
    teamAPlayers = balanced.teamA;
    teamBPlayers = balanced.teamB;
  }

  const maxExistingSpecialTime = (existingQueuedMatches || [])
    .filter((m) => Boolean(m.isSpecialMatch))
    .reduce((max, m) => Math.max(max, m.startedAt || 0), 0);
  const startedAt = Math.max(Date.now(), maxExistingSpecialTime + 1);

  const playerSnapshots: CourtMatch['playerSnapshots'] = {};
  selectedPlayers.forEach((p) => {
    playerSnapshots[p.id] = {
      id: p.id,
      name: p.name,
      tier: p.tier,
      gender: p.gender,
      ...(p.coneNumber !== undefined ? { coneNumber: p.coneNumber } : {}),
    };
  });

  return {
    id: generateId(),
    courtNumber: 0,
    round: 1,
    teamA: {
      player1Id: teamAPlayers[0].id,
      player2Id: teamAPlayers[1].id,
      score: 0,
    },
    teamB: {
      player1Id: teamBPlayers[0].id,
      player2Id: teamBPlayers[1].id,
      score: 0,
    },
    status: 'queued',
    title: matchTitle,
    isSpecialMatch: true,
    specialTargetLevel,
    startedAt,
    playerSnapshots,
  };
}

export interface SpecialMatchTurnInfo {
  isReady: boolean;
  /**
   * normalMatches 배열(0 .. normalMatches.length) 내에서
   * 이 스페셜 게임이 입장해야 할 대기순서 인덱스
   */
  insertBeforeNormalIndex: number;
}

/**
 * 스페셜 게임(isSpecialMatch === true)의 4명이 모든 선수의 배정 순서에 맞게
 * 배정/진행에 방해되지 않고 코트에 투입될 수 있는 차례가 되었는지(isReady)와,
 * 대기열 내에서 해당 스페셜 게임이 위치해야 할 정확한 대기순서(insertBeforeNormalIndex)를 계산합니다.
 */
export function getSpecialMatchTurnInfo(
  specialMatch: CourtMatch | undefined | null,
  allPlayers: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = [],
  options?: MatchOptions
): SpecialMatchTurnInfo {
  const normalQueue = (queuedMatches || []).filter((m) => !m.isSpecialMatch);
  if (!specialMatch) {
    return { isReady: false, insertBeforeNormalIndex: normalQueue.length };
  }
  if (!specialMatch.isSpecialMatch) {
    return { isReady: true, insertBeforeNormalIndex: 0 };
  }

  const specialIds = [
    specialMatch.teamA?.player1Id,
    specialMatch.teamA?.player2Id,
    specialMatch.teamB?.player1Id,
    specialMatch.teamB?.player2Id,
  ].filter((id): id is string => Boolean(id));

  if (specialIds.length < 4 || new Set(specialIds).size < 4) {
    return { isReady: false, insertBeforeNormalIndex: normalQueue.length };
  }

  // 1. 현재 코트에서 진행 중인 경기에 포함된 선수가 1명이라도 있으면 아직 투입 불가
  const activeCourtIds = new Set<string>();
  (activeMatches || []).forEach((m) => {
    if (m && m.status !== 'completed') {
      if (m.teamA?.player1Id) activeCourtIds.add(m.teamA.player1Id);
      if (m.teamA?.player2Id) activeCourtIds.add(m.teamA.player2Id);
      if (m.teamB?.player1Id) activeCourtIds.add(m.teamB.player1Id);
      if (m.teamB?.player2Id) activeCourtIds.add(m.teamB.player2Id);
    }
  });
  for (const id of specialIds) {
    if (activeCourtIds.has(id)) {
      return { isReady: false, insertBeforeNormalIndex: normalQueue.length };
    }
  }

  const specialIdSet = new Set(specialIds);

  // 2. 먼저 생성된 스페셜 게임 중 동일 선수가 겹치는 스페셜 게임이 대기열에 남아 있으면 앞선 스페셜 게임이 먼저 소화되어야 함
  const currentStartedAt = specialMatch.startedAt ?? 0;
  for (const qm of queuedMatches || []) {
    if (!qm.isSpecialMatch || qm.id === specialMatch.id) continue;
    const qmStartedAt = qm.startedAt ?? 0;
    const isEarlierSpecial =
      qmStartedAt < currentStartedAt ||
      (qmStartedAt === currentStartedAt && qm.id.localeCompare(specialMatch.id) < 0);
    if (isEarlierSpecial) {
      const qmIds = [
        qm.teamA?.player1Id,
        qm.teamA?.player2Id,
        qm.teamB?.player1Id,
        qm.teamB?.player2Id,
      ];
      if (qmIds.some((id) => id && specialIdSet.has(id))) {
        return { isReady: false, insertBeforeNormalIndex: normalQueue.length };
      }
    }
  }

  // 3. 스페셜 게임 4명 모두 현재 정상 출전 가능 상태(활성, 출석완료, 휴식/레슨/퇴장 아님)여야 함
  const playerMap = new Map<string, Player>(allPlayers.map((p) => [p.id, p]));
  const specialPlayers: Player[] = [];
  for (const id of specialIds) {
    const p = playerMap.get(id);
    if (
      !p ||
      !p.isActive ||
      p.attendancePending ||
      p.specialStatus === 'resting' ||
      p.specialStatus === 'lesson' ||
      p.specialStatus === 'exited' ||
      isPlayerLastMatchCompleted(p)
    ) {
      return { isReady: false, insertBeforeNormalIndex: normalQueue.length };
    }
    specialPlayers.push(p);
  }

  // 스페셜 게임 선수 중 이전 일반 대기 경기에 이미 편성된 경기가 있다면 그 경기보다는 뒤에 위치해야 함
  let minPrefixIdx = 0;
  normalQueue.forEach((nm, idx) => {
    const nmIds = [
      nm.teamA?.player1Id,
      nm.teamA?.player2Id,
      nm.teamB?.player1Id,
      nm.teamB?.player2Id,
    ];
    if (nmIds.some((id) => id && specialIdSet.has(id))) {
      minPrefixIdx = Math.max(minPrefixIdx, idx + 1);
    }
  });

  // 4. 전체 정상 참가자 기준 배정/진행 순서 비교 (완료 게임 수 + 코트 진행 + 일반 대기열 배정 + 지각 오프셋)
  const eligiblePlayers = allPlayers.filter(
    (p) =>
      p.isActive &&
      !p.attendancePending &&
      p.specialStatus !== 'resting' &&
      p.specialStatus !== 'lesson' &&
      p.specialStatus !== 'exited' &&
      !isPlayerLastMatchCompleted(p)
  );

  const getMatchPlayerIds = (m: CourtMatch): string[] =>
    [
      m.teamA?.player1Id,
      m.teamA?.player2Id,
      m.teamB?.player1Id,
      m.teamB?.player2Id,
    ].filter((id): id is string => Boolean(id));

  const getPlayerWaitTs = (p: Player): number =>
    p.waitingSince ?? p.registeredAt ?? p.createdAt ?? 0;

  // 주어진 대기열 누적 카운트(scanCountMap) 기준, nextNormal이 specialMatch보다
  // 앞 순서에 위치해야 하는지(true) 아니면 specialMatch가 nextNormal 앞에 들어가야 하는지(false) 판별
  const shouldNormalPrecedeSpecial = (
    nextNormal: CourtMatch,
    scanCountMap: Record<string, number>
  ): boolean => {
    const nextIds = getMatchPlayerIds(nextNormal);
    if (nextIds.length === 0) return false;

    const scanRawMap: Record<string, number> = {};
    eligiblePlayers.forEach((p) => {
      const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
      const inScanQueue = scanCountMap[p.id] || 0;
      scanRawMap[p.id] = (p.gamesPlayed || 0) + inCourt + inScanQueue;
    });
    const scanOffsetMap = computeRelativeLateOffsetMap(eligiblePlayers, {
      rawAssignedMap: scanRawMap,
    });

    const getLevel = (p: Player): number => {
      const raw = scanRawMap[p.id] ?? p.gamesPlayed ?? 0;
      const offset = scanOffsetMap[p.id] ?? getPlayerEffectiveOffset(p, allPlayers);
      return raw + offset;
    };

    const specialLevels = specialPlayers.map(getLevel);
    const specialMinLevel = Math.min(...specialLevels);
    const specialAvgLevel =
      specialLevels.reduce((sum, lvl) => sum + lvl, 0) / specialLevels.length;

    const nextPlayers = nextIds
      .map((id) => playerMap.get(id))
      .filter((p): p is Player => Boolean(p));
    if (nextPlayers.length === 0) return false;

    const nextLevels = nextPlayers.map(getLevel);
    const nextMinLevel = Math.min(...nextLevels);
    const nextAvgLevel =
      nextLevels.reduce((sum, lvl) => sum + lvl, 0) / nextLevels.length;

    // 1) 더 적은 게임 단계의 선수가 포함된 일반 경기는 스페셜 경기보다 먼저 배정되어야 함
    if (nextMinLevel !== specialMinLevel) {
      return nextMinLevel < specialMinLevel;
    }

    // 2) 평균 게임 단계가 더 낮은 경기가 먼저 배정
    if (Math.abs(nextAvgLevel - specialAvgLevel) > 1e-6) {
      return nextAvgLevel < specialAvgLevel;
    }

    // 3) 동급 단계에서 현재 타 코트 진행 중인 선수가 포함된 일반 경기는
    //    이미 4명 전원 출전 준비가 끝난 스페셜 경기보다 앞서지 않음
    const nextHasActiveCourtPlayer = nextIds.some((id) => activeCourtIds.has(id));
    if (nextHasActiveCourtPlayer) {
      return false;
    }

    // 4) 동급 단계에서는 연속 휴식 라운드 수가 많은(더 오래 기다린) 경기가 먼저 배정
    const specialAvgRest =
      specialPlayers.reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0) /
      specialPlayers.length;
    const nextAvgRest =
      nextPlayers.reduce((sum, p) => sum + (p.consecutiveRestRounds || 0), 0) /
      nextPlayers.length;
    if (Math.abs(nextAvgRest - specialAvgRest) > 1e-6) {
      return nextAvgRest > specialAvgRest;
    }

    // 5) 연속 휴식 라운드도 동일하면 더 먼저 대기/등록한 선수들이 포함된 경기가 먼저 배정
    const specialAvgWaitTs =
      specialPlayers.reduce((sum, p) => sum + getPlayerWaitTs(p), 0) / specialPlayers.length;
    const nextAvgWaitTs =
      nextPlayers.reduce((sum, p) => sum + getPlayerWaitTs(p), 0) / nextPlayers.length;
    if (Math.abs(nextAvgWaitTs - specialAvgWaitTs) > 1) {
      return nextAvgWaitTs < specialAvgWaitTs;
    }

    // 6) 완전히 동률일 경우 먼저 생성된 경기 우선
    return (nextNormal.startedAt ?? 0) < (specialMatch.startedAt ?? 0);
  };

  // 주어진 시작 위치(startIdx)부터 normalQueue를 순회하며
  // 스페셜 경기보다 명백히 앞선 일반 경기들 뒤의 정확한 삽입 위치(insertIdx)를 계산
  const findExactInsertIndex = (
    startIdx: number,
    baseCountMap: Record<string, number>
  ): number => {
    let insertIdx = startIdx;
    const scanCountMap: Record<string, number> = { ...baseCountMap };
    while (insertIdx < normalQueue.length) {
      const nextNormal = normalQueue[insertIdx];
      if (shouldNormalPrecedeSpecial(nextNormal, scanCountMap)) {
        getMatchPlayerIds(nextNormal).forEach((id) => {
          scanCountMap[id] = (scanCountMap[id] || 0) + 1;
        });
        insertIdx += 1;
      } else {
        break;
      }
    }
    return insertIdx;
  };

  // 일반 대기열의 앞에서부터 minPrefixIdx까지의 기본 누적 배정 수 초기화
  const prefixQueueCountMap: Record<string, number> = {};
  for (let i = 0; i < minPrefixIdx && i < normalQueue.length; i++) {
    getMatchPlayerIds(normalQueue[i]).forEach((id) => {
      prefixQueueCountMap[id] = (prefixQueueCountMap[id] || 0) + 1;
    });
  }

  // 모든 스페셜 대기에 묶여 있는 선수들은 일반 경기 후보군에서 보호(Hold)되므로 비교 대상(otherEligible)에서 제외
  const allSpecialHoldIds = getSpecialMatchHoldPlayerIds(
    allPlayers,
    activeCourtIds,
    queuedMatches
  );
  const otherEligible = eligiblePlayers.filter((p) => !allSpecialHoldIds.has(p.id));
  if (otherEligible.length < 4) {
    return {
      isReady: true,
      insertBeforeNormalIndex: findExactInsertIndex(minPrefixIdx, prefixQueueCountMap),
    };
  }

  // 스페셜 대기 외 나머지 참가자(otherEligible) 중에서 성비 조건상 실제로 일반 경기 편성이 가능한 인원만 판별
  const mode = options?.mode ?? 'balanced';
  const genderPriority = getEffectiveGenderPriority(options);
  const allowMixed = genderPriority !== 'same_gender_first';
  const allowSameGender = genderPriority !== 'mixed_first';
  const otherMales = otherEligible.filter((p) => p.gender === 'M');
  const otherFemales = otherEligible.filter((p) => p.gender === 'F');
  const canAssignMale =
    (allowSameGender && otherMales.length >= 4) ||
    (allowMixed && otherMales.length >= 2 && otherFemales.length >= 2) ||
    (mode === 'random' &&
      allowMixed &&
      allowSameGender &&
      otherEligible.length >= 4 &&
      otherMales.length >= 1 &&
      otherFemales.length >= 1);
  const canAssignFemale =
    (allowSameGender && otherFemales.length >= 4) ||
    (allowMixed && otherMales.length >= 2 && otherFemales.length >= 2) ||
    (mode === 'random' &&
      allowMixed &&
      allowSameGender &&
      otherEligible.length >= 4 &&
      otherMales.length >= 1 &&
      otherFemales.length >= 1);

  // 일반 대기열의 앞에서부터(prefixLen = minPrefixIdx .. normalQueue.length) 순차 누적하며
  // 스페셜 선수들보다 배정 횟수가 적은(level < targetLevel) 다른 선수들이 모두 배정되는
  // 정확한 대기열 입장 순서(insertBeforeNormalIndex)를 탐색
  for (let prefixLen = minPrefixIdx; prefixLen <= normalQueue.length; prefixLen++) {
    if (prefixLen > minPrefixIdx) {
      getMatchPlayerIds(normalQueue[prefixLen - 1]).forEach((id) => {
        prefixQueueCountMap[id] = (prefixQueueCountMap[id] || 0) + 1;
      });
    }

    const prefixAssignedRawMap: Record<string, number> = {};
    eligiblePlayers.forEach((p) => {
      const inCourt = activeCourtIds.has(p.id) ? 1 : 0;
      const inPrefixQueue = prefixQueueCountMap[p.id] || 0;
      prefixAssignedRawMap[p.id] = (p.gamesPlayed || 0) + inCourt + inPrefixQueue;
    });

    const prefixOffsetMap = computeRelativeLateOffsetMap(eligiblePlayers, {
      rawAssignedMap: prefixAssignedRawMap,
    });

    const targetLevel = Math.max(
      ...specialPlayers.map((p) => {
        const raw = prefixAssignedRawMap[p.id] ?? p.gamesPlayed ?? 0;
        const offset = prefixOffsetMap[p.id] ?? getPlayerEffectiveOffset(p, allPlayers);
        return raw + offset;
      })
    );

    const assignableOthersBelow = otherEligible.filter((q) => {
      if (!(q.gender === 'M' ? canAssignMale : canAssignFemale)) return false;
      const raw = prefixAssignedRawMap[q.id] ?? q.gamesPlayed ?? 0;
      const offset = prefixOffsetMap[q.id] ?? getPlayerEffectiveOffset(q, allPlayers);
      return raw + offset < targetLevel;
    });

    if (assignableOthersBelow.length < 4) {
      const insertIdx = findExactInsertIndex(prefixLen, prefixQueueCountMap);
      return { isReady: true, insertBeforeNormalIndex: insertIdx };
    }
  }

  return { isReady: false, insertBeforeNormalIndex: normalQueue.length };
}

/**
 * 스페셜 게임(isSpecialMatch === true)의 4명이 모든 선수의 배정 순서에 맞게
 * 배정/진행에 방해되지 않고 코트에 투입될 수 있는 차례가 되었는지(무지개 오로라 활성화 조건) 판별합니다.
 */
export function isSpecialMatchTurnReady(
  specialMatch: CourtMatch | undefined | null,
  allPlayers: Player[],
  activeMatches: CourtMatch[] = [],
  queuedMatches: CourtMatch[] = [],
  options?: MatchOptions
): boolean {
  return getSpecialMatchTurnInfo(
    specialMatch,
    allPlayers,
    activeMatches,
    queuedMatches,
    options
  ).isReady;
}

/**
 * 스페셜 게임(isSpecialMatch === true)의 대기열 순서를 정렬합니다:
 * - 모든 선수의 배정/진행 순서에 맞게 출전 차례가 도래하여 오로라 애니메이션이 켜진(isReady === true)
 *   스페셜 게임은 대기열 하단에 고정되지 않고 자신이 들어가야 할 정확한 대기순서(insertBeforeNormalIndex)로 이동합니다.
 * - 아직 출전 차례가 되지 않은(isReady === false) 스페셜 게임은
 *   새로운 일반 대기 경기가 추가되더라도 항상 대기열 가장 아래(최하단)에 유지됩니다.
 */
export function orderQueuedMatchesWithSpecial(
  matches: CourtMatch[],
  allPlayers?: Player[],
  activeMatches: CourtMatch[] = [],
  options?: MatchOptions
): CourtMatch[] {
  if (!matches || matches.length <= 1) return matches || [];
  const hasSpecial = matches.some((m) => Boolean(m.isSpecialMatch));
  if (!hasSpecial) return matches;

  const normalMatches = matches.filter((m) => !m.isSpecialMatch);
  const specialMatches = matches
    .filter((m) => Boolean(m.isSpecialMatch))
    .sort((a, b) => {
      const tA = a.startedAt ?? 0;
      const tB = b.startedAt ?? 0;
      if (tA !== tB) return tA - tB;
      return a.id.localeCompare(b.id);
    });

  if (!allPlayers || allPlayers.length === 0) {
    const fallbackOrdered = [...normalMatches, ...specialMatches];
    const isSame =
      fallbackOrdered.length === matches.length &&
      fallbackOrdered.every((m, idx) => m.id === matches[idx]?.id);
    return isSame ? matches : fallbackOrdered;
  }

  const playerMap = new Map<string, Player>(allPlayers.map((p) => [p.id, p]));
  const getSpecialPriorityKey = (sm: CourtMatch) => {
    const ps = [
      sm.teamA?.player1Id,
      sm.teamA?.player2Id,
      sm.teamB?.player1Id,
      sm.teamB?.player2Id,
    ]
      .filter((id): id is string => Boolean(id))
      .map((id) => playerMap.get(id))
      .filter((p): p is Player => Boolean(p));
    if (ps.length === 0) {
      return { avgGames: 999, avgRest: 0, avgWaitTs: Number.MAX_SAFE_INTEGER };
    }
    const avgGames = ps.reduce((s, p) => s + (p.gamesPlayed || 0), 0) / ps.length;
    const avgRest = ps.reduce((s, p) => s + (p.consecutiveRestRounds || 0), 0) / ps.length;
    const avgWaitTs =
      ps.reduce((s, p) => s + (p.waitingSince ?? p.registeredAt ?? p.createdAt ?? 0), 0) /
      ps.length;
    return { avgGames, avgRest, avgWaitTs };
  };

  const waitingSpecialMatches: CourtMatch[] = [];
  const bucketsBeforeNormal: Map<number, CourtMatch[]> = new Map();

  for (const sm of specialMatches) {
    const turnInfo = getSpecialMatchTurnInfo(sm, allPlayers, activeMatches, matches, options);
    if (turnInfo.isReady) {
      const idx = Math.max(0, Math.min(normalMatches.length, turnInfo.insertBeforeNormalIndex));
      const list = bucketsBeforeNormal.get(idx) || [];
      list.push(sm);
      bucketsBeforeNormal.set(idx, list);
    } else {
      waitingSpecialMatches.push(sm);
    }
  }

  const ordered: CourtMatch[] = [];
  for (let i = 0; i <= normalMatches.length; i++) {
    const readyAtI = bucketsBeforeNormal.get(i);
    if (readyAtI && readyAtI.length > 0) {
      if (readyAtI.length > 1) {
        readyAtI.sort((a, b) => {
          const ka = getSpecialPriorityKey(a);
          const kb = getSpecialPriorityKey(b);
          if (Math.abs(ka.avgGames - kb.avgGames) > 1e-6) return ka.avgGames - kb.avgGames;
          if (Math.abs(ka.avgRest - kb.avgRest) > 1e-6) return kb.avgRest - ka.avgRest;
          if (Math.abs(ka.avgWaitTs - kb.avgWaitTs) > 1) return ka.avgWaitTs - kb.avgWaitTs;
          const tA = a.startedAt ?? 0;
          const tB = b.startedAt ?? 0;
          if (tA !== tB) return tA - tB;
          return a.id.localeCompare(b.id);
        });
      }
      ordered.push(...readyAtI);
    }
    if (i < normalMatches.length) {
      ordered.push(normalMatches[i]);
    }
  }
  ordered.push(...waitingSpecialMatches);

  const isSameOrder =
    ordered.length === matches.length &&
    ordered.every((m, idx) => m.id === matches[idx]?.id);

  return isSameOrder ? matches : ordered;
}




