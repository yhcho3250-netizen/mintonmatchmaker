import { MasterMember, Player } from '../types';
import { isTestPlayer } from './masterMemberStorage';

export const MAX_EXCLUSIONS_PER_MEMBER = 50;

export interface MasterExclusionPair {
  pairKey: string;
  member1: MasterMember;
  member2: MasterMember;
}

/**
 * Firestore envScope 접두사(preview_/production_) 유무와 관계없이 동일 회원 ID를 안정적으로 비교하기 위한 정규화 키
 */
function stripEnvScopePrefix(id: string): string {
  const trimmed = id.trim();
  if (trimmed.startsWith('preview_')) return trimmed.slice('preview_'.length);
  if (trimmed.startsWith('production_')) return trimmed.slice('production_'.length);
  return trimmed;
}

function idsReferToSameMember(idA?: string | null, idB?: string | null): boolean {
  if (!idA || !idB) return false;
  const a = idA.trim();
  const b = idB.trim();
  if (!a || !b) return false;
  if (a === b) return true;
  return stripEnvScopePrefix(a) === stripEnvScopePrefix(b);
}

/**
 * 정렬된 ID 기반 고유 매칭 제외 쌍 키 생성
 */
export function getExclusionPairKey(id1: string, id2: string): string {
  return [id1, id2].sort().join('___');
}

/**
 * 전체 회원 중 두 회원이 서로 매칭 제외로 설정되어 있는지 확인
 */
export function areMasterMembersExcluded(
  m1?: MasterMember | null,
  m2?: MasterMember | null
): boolean {
  if (!m1 || !m2 || idsReferToSameMember(m1.id, m2.id)) return false;
  const m1ExcludesM2 = Boolean(
    m1.excludedMemberIds?.some((eid) => idsReferToSameMember(eid, m2.id))
  );
  const m2ExcludesM1 = Boolean(
    m2.excludedMemberIds?.some((eid) => idsReferToSameMember(eid, m1.id))
  );
  return m1ExcludesM2 || m2ExcludesM1;
}

/**
 * 전체 회원 목록에서 고유한 매칭 제외 쌍 목록 추출 (가나다순 정렬)
 */
export function getUniqueMasterExclusionPairs(
  members: MasterMember[]
): MasterExclusionPair[] {
  if (!members || members.length < 2) return [];

  const seenPairKeys = new Set<string>();
  const pairs: MasterExclusionPair[] = [];

  for (let i = 0; i < members.length; i++) {
    const m1 = members[i];
    if (!m1.excludedMemberIds || m1.excludedMemberIds.length === 0) continue;

    for (const targetId of m1.excludedMemberIds) {
      const m2 = members.find(
        (cand) => cand.id !== m1.id && idsReferToSameMember(cand.id, targetId)
      );
      if (!m2) continue;

      const pairKey = getExclusionPairKey(m1.id, m2.id);
      if (seenPairKeys.has(pairKey)) continue;
      seenPairKeys.add(pairKey);

      const ordered =
        m1.name.localeCompare(m2.name, 'ko') <= 0
          ? { member1: m1, member2: m2 }
          : { member1: m2, member2: m1 };

      pairs.push({
        pairKey,
        ...ordered,
      });
    }
  }

  return pairs.sort((a, b) => {
    const firstDiff = a.member1.name.localeCompare(b.member1.name, 'ko');
    if (firstDiff !== 0) return firstDiff;
    return a.member2.name.localeCompare(b.member2.name, 'ko');
  });
}

/**
 * 특정 전체 회원의 매칭 제외 대상 회원 목록 반환
 */
export function getExcludedMembersForMember(
  memberId: string,
  members: MasterMember[]
): MasterMember[] {
  if (!memberId || !members || members.length === 0) return [];
  const target = members.find((m) => idsReferToSameMember(m.id, memberId));
  if (!target) return [];

  return members
    .filter((other) => !idsReferToSameMember(other.id, target.id) && areMasterMembersExcluded(target, other))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

/**
 * 두 전체 회원을 상호 매칭 제외로 등록 (최대 50명 제한, 중복 자동 방지)
 */
export function addMasterExclusionPair(
  members: MasterMember[],
  member1Id: string,
  member2Id: string
): MasterMember[] {
  if (!member1Id || !member2Id || idsReferToSameMember(member1Id, member2Id)) {
    return members;
  }

  const m1 = members.find((m) => idsReferToSameMember(m.id, member1Id));
  const m2 = members.find((m) => idsReferToSameMember(m.id, member2Id));
  if (!m1 || !m2) return members;

  return members.map((m) => {
    if (m.id === m1.id) {
      const next = Array.from(
        new Set([...(m.excludedMemberIds || []), m2.id])
      )
        .filter((id) => !idsReferToSameMember(id, m.id))
        .slice(0, MAX_EXCLUSIONS_PER_MEMBER)
        .sort();
      return { ...m, excludedMemberIds: next.length > 0 ? next : undefined };
    }
    if (m.id === m2.id) {
      const next = Array.from(
        new Set([...(m.excludedMemberIds || []), m1.id])
      )
        .filter((id) => !idsReferToSameMember(id, m.id))
        .slice(0, MAX_EXCLUSIONS_PER_MEMBER)
        .sort();
      return { ...m, excludedMemberIds: next.length > 0 ? next : undefined };
    }
    return m;
  });
}

/**
 * 두 전체 회원의 매칭 제외 설정을 상호 해제
 */
export function removeMasterExclusionPair(
  members: MasterMember[],
  member1Id: string,
  member2Id: string
): MasterMember[] {
  return members.map((m) => {
    if (idsReferToSameMember(m.id, member1Id)) {
      const next = (m.excludedMemberIds || []).filter(
        (id) => !idsReferToSameMember(id, member2Id)
      );
      return { ...m, excludedMemberIds: next.length > 0 ? next : undefined };
    }
    if (idsReferToSameMember(m.id, member2Id)) {
      const next = (m.excludedMemberIds || []).filter(
        (id) => !idsReferToSameMember(id, member1Id)
      );
      return { ...m, excludedMemberIds: next.length > 0 ? next : undefined };
    }
    return m;
  });
}

/**
 * 전체 회원의 모든 매칭 제외 설정 일괄 해제
 */
export function clearAllMasterExclusions(members: MasterMember[]): MasterMember[] {
  return members.map((m) => {
    if (!m.excludedMemberIds || m.excludedMemberIds.length === 0) return m;
    const { excludedMemberIds: _removed, ...rest } = m;
    return rest;
  });
}

/**
 * 전체 회원 삭제 시 다른 회원들의 excludedMemberIds에 남아 있는 참조 자동 정리
 */
export function cleanupDeletedMasterMemberExclusions(
  members: MasterMember[],
  deletedMemberId: string
): MasterMember[] {
  if (!deletedMemberId) return members;
  return members
    .filter((m) => !idsReferToSameMember(m.id, deletedMemberId))
    .map((m) => {
      if (!m.excludedMemberIds || m.excludedMemberIds.length === 0) return m;
      const filtered = m.excludedMemberIds.filter(
        (id) => !idsReferToSameMember(id, deletedMemberId)
      );
      if (filtered.length === m.excludedMemberIds.length) return m;
      return {
        ...m,
        excludedMemberIds: filtered.length > 0 ? filtered : undefined,
      };
    });
}

/**
 * 당일 참가자(Player)와 전체 회원(MasterMember)을 매칭하여
 * 전체 회원 관리에 영구 저장된 매칭 제외 설정을 당일 참가자 목록에 실시간 동기화합니다.
 * - 날짜가 바뀌거나 새로운 날 참가자가 등록되어도 전체 회원 관리의 매칭 제외가 자동 적용됩니다.
 * - 만약 매칭 제외된 두 회원이 파트너로 묶여 있다면 파트너 충돌을 자동 해제합니다.
 */
export function syncPlayerExclusionsWithMasterMembers(
  players: Player[],
  members: MasterMember[]
): {
  updatedPlayers: Player[];
  hasChanges: boolean;
} {
  if (!players || players.length === 0) {
    return { updatedPlayers: players, hasChanges: false };
  }

  // 1. 각 당일 참가자에 대응하는 MasterMember 탐색
  const matchedMemberByPlayerId = new Map<string, MasterMember>();

  for (const player of players) {
    if (isTestPlayer(player)) continue;
    let matched: MasterMember | undefined;

    if (player.masterMemberId) {
      matched = members.find((m) => idsReferToSameMember(m.id, player.masterMemberId));
    }
    if (!matched) {
      const cleanName = player.name.trim().toLowerCase();
      matched = members.find(
        (m) =>
          m.name.trim().toLowerCase() === cleanName &&
          m.gender === player.gender &&
          m.tier === player.tier
      );
    }
    if (matched) {
      matchedMemberByPlayerId.set(player.id, matched);
    }
  }

  // 2. 당일 참가자 중 서로 매칭 제외 관계인 선수 ID 맵 구성
  const excludedPlayerIdsMap = new Map<string, string[]>();
  for (let i = 0; i < players.length; i++) {
    const p1 = players[i];
    const m1 = matchedMemberByPlayerId.get(p1.id);
    if (!m1) continue;

    for (let j = i + 1; j < players.length; j++) {
      const p2 = players[j];
      const m2 = matchedMemberByPlayerId.get(p2.id);
      if (!m2) continue;

      if (areMasterMembersExcluded(m1, m2)) {
        const list1 = excludedPlayerIdsMap.get(p1.id) || [];
        list1.push(p2.id);
        excludedPlayerIdsMap.set(p1.id, list1);

        const list2 = excludedPlayerIdsMap.get(p2.id) || [];
        list2.push(p1.id);
        excludedPlayerIdsMap.set(p2.id, list2);
      }
    }
  }

  // 3. 변경 여부 체크 후 업데이트된 배열 생성
  let hasChanges = false;
  const updatedPlayers = players.map((p) => {
    const nextIds = Array.from(new Set(excludedPlayerIdsMap.get(p.id) || [])).sort();
    const prevIds = Array.from(new Set(p.excludedPlayerIds || [])).sort();

    const sameExcluded =
      nextIds.length === prevIds.length &&
      nextIds.every((id, idx) => id === prevIds[idx]);

    // 파트너로 설정되어 있는데 매칭 제외 대상과 충돌하는 경우 파트너 자동 해제
    const partnerConflictsWithExclusion = Boolean(
      p.partnerId && nextIds.includes(p.partnerId)
    );

    if (sameExcluded && !partnerConflictsWithExclusion) {
      return p;
    }

    hasChanges = true;
    return {
      ...p,
      excludedPlayerIds: nextIds.length > 0 ? nextIds : undefined,
      ...(partnerConflictsWithExclusion
        ? { partnerId: undefined, partnerColorId: undefined }
        : {}),
    };
  });

  return { updatedPlayers, hasChanges };
}

/**
 * 두 당일 참가자가 매칭 제외(같은 코트 배정 금지) 관계인지 확인
 */
export function arePlayersExcludedFromSameCourt(
  p1?: Player | null,
  p2?: Player | null
): boolean {
  if (!p1 || !p2 || p1.id === p2.id) return false;
  const p1ExcludesP2 = Boolean(p1.excludedPlayerIds?.includes(p2.id));
  const p2ExcludesP1 = Boolean(p2.excludedPlayerIds?.includes(p1.id));
  return p1ExcludesP2 || p2ExcludesP1;
}

/**
 * 주어진 선수 그룹(예: 4명 1코트 경기) 안에 매칭 제외 쌍이 몇 개 포함되어 있는지 계산
 */
export function countExcludedPairsInGroup(players: Array<Player | null | undefined>): number {
  let count = 0;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      if (arePlayersExcludedFromSameCourt(players[i], players[j])) {
        count++;
      }
    }
  }
  return count;
}

/**
 * 주어진 선수 그룹 안에 매칭 제외 쌍이 하나라도 있는지 확인
 */
export function hasExcludedPairInGroup(players: Array<Player | null | undefined>): boolean {
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      if (arePlayersExcludedFromSameCourt(players[i], players[j])) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 주어진 선수 그룹 안에 포함된 매칭 제외 쌍 목록 반환
 */
export function getExcludedPairsInGroup(
  players: Array<Player | null | undefined>
): Array<[Player, Player]> {
  const result: Array<[Player, Player]> = [];
  for (let i = 0; i < players.length; i++) {
    const a = players[i];
    if (!a) continue;
    for (let j = i + 1; j < players.length; j++) {
      const b = players[j];
      if (!b) continue;
      if (arePlayersExcludedFromSameCourt(a, b)) {
        result.push([a, b]);
      }
    }
  }
  return result;
}

/**
 * 매칭 제외 충돌 쌍을 사용자 안내용 문자열로 포맷 ("홍길동 ↔ 김철수, ...")
 */
export function formatExcludedPairsMessage(pairs: Array<[Player, Player]>): string {
  return pairs.map(([a, b]) => `${a.name} ↔ ${b.name}`).join(', ');
}

/**
 * 당일 참가자 목록에서 특정 선수와 현재 함께 출석(등록) 중인 매칭 제외 대상 목록 반환
 */
export function getActiveExcludedPlayersForPlayer(
  playerId: string,
  allPlayers: Player[]
): Player[] {
  if (!playerId || !allPlayers || allPlayers.length === 0) return [];
  const target = allPlayers.find((p) => p.id === playerId);
  if (!target) return [];
  return allPlayers.filter(
    (other) => other.id !== target.id && arePlayersExcludedFromSameCourt(target, other)
  );
}
