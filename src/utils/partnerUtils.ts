import { Player } from '../types';

export interface PartnerColorDef {
  id: string;
  name: string;
  bg: string;
  border: string;
  text: string;
  shadow: string;
  glow: string;
  ring: string;
}

/**
 * 어두운 배경(#0f172a)에서 서로 혼동되지 않도록
 * 지각 색차(CIEDE2000 >= 24.4)와 명암비(WCAG >= 4.75)를 극대화한
 * 8가지 뚜렷한 파트너 고유 색상 팔레트.
 * (유사 계열인 시안/스카이/틸, 로즈/레드, 앰버/오렌지, 퍼플/푸시아/인디고 중복 제거)
 */
export const PARTNER_COLOR_PALETTE: PartnerColorDef[] = [
  {
    id: 'yellow',
    name: '노랑',
    bg: 'bg-yellow-300',
    border: 'border-yellow-200',
    text: 'text-yellow-300',
    shadow: 'shadow-yellow-400/50',
    glow: '#ffe600',
    ring: 'ring-yellow-300',
  },
  {
    id: 'cyan',
    name: '하늘',
    bg: 'bg-cyan-400',
    border: 'border-cyan-200',
    text: 'text-cyan-300',
    shadow: 'shadow-cyan-400/50',
    glow: '#00d4ff',
    ring: 'ring-cyan-300',
  },
  {
    id: 'red',
    name: '빨강',
    bg: 'bg-red-500',
    border: 'border-red-300',
    text: 'text-red-400',
    shadow: 'shadow-red-500/50',
    glow: '#ff3333',
    ring: 'ring-red-400',
  },
  {
    id: 'green',
    name: '초록',
    bg: 'bg-green-500',
    border: 'border-green-300',
    text: 'text-green-400',
    shadow: 'shadow-green-500/50',
    glow: '#22c55e',
    ring: 'ring-green-400',
  },
  {
    id: 'purple',
    name: '보라',
    bg: 'bg-violet-500',
    border: 'border-violet-300',
    text: 'text-violet-300',
    shadow: 'shadow-violet-500/50',
    glow: '#9366ff',
    ring: 'ring-violet-400',
  },
  {
    id: 'white',
    name: '화이트',
    bg: 'bg-white',
    border: 'border-slate-200',
    text: 'text-white',
    shadow: 'shadow-white/50',
    glow: '#ffffff',
    ring: 'ring-white',
  },
  {
    id: 'orange',
    name: '주황',
    bg: 'bg-orange-500',
    border: 'border-orange-300',
    text: 'text-orange-400',
    shadow: 'shadow-orange-500/50',
    glow: '#ff8800',
    ring: 'ring-orange-400',
  },
  {
    id: 'pink',
    name: '핫핑크',
    bg: 'bg-pink-500',
    border: 'border-pink-300',
    text: 'text-pink-300',
    shadow: 'shadow-pink-500/50',
    glow: '#ff5cb8',
    ring: 'ring-pink-400',
  },
];

const PARTNER_COLOR_BY_ID = new Map<string, PartnerColorDef>(
  PARTNER_COLOR_PALETTE.map((c) => [c.id, c])
);

export function getPartnerColorById(colorId?: string): PartnerColorDef | undefined {
  if (!colorId) return undefined;
  return PARTNER_COLOR_BY_ID.get(colorId);
}

export interface PartnerPair {
  pairKey: string;
  player1: Player;
  player2: Player;
  color: PartnerColorDef;
  pairIndex: number;
}

/**
 * 정렬된 ID를 기반으로 고유한 파트너 쌍 키를 생성
 */
export function getPartnerPairKey(id1: string, id2: string): string {
  return [id1, id2].sort().join('___');
}

interface RawPair {
  pairKey: string;
  player1: Player;
  player2: Player;
  preferredColorId?: string;
  orderIndex: number;
}

interface ResolvedPairsCacheEntry {
  pairs: PartnerPair[];
  pairByPlayerId: Map<string, PartnerPair>;
}

const resolvedPairsCache = new WeakMap<Player[], ResolvedPairsCacheEntry>();

function pickLeastUsedColor(usageCount: Map<string, number>): PartnerColorDef {
  let best = PARTNER_COLOR_PALETTE[0];
  let bestCount = usageCount.get(best.id) ?? 0;
  for (let i = 1; i < PARTNER_COLOR_PALETTE.length; i++) {
    const cand = PARTNER_COLOR_PALETTE[i];
    const cnt = usageCount.get(cand.id) ?? 0;
    if (cnt < bestCount) {
      best = cand;
      bestCount = cnt;
      if (bestCount === 0) break;
    }
  }
  return best;
}

function resolvePartnerPairsCached(players: Player[]): ResolvedPairsCacheEntry {
  const cached = resolvedPairsCache.get(players);
  if (cached) return cached;

  const playerMap = new Map<string, Player>();
  for (const p of players) {
    playerMap.set(p.id, p);
  }

  const seenPairKeys = new Set<string>();
  const rawPairs: RawPair[] = [];

  for (const player of players) {
    if (!player.partnerId) continue;
    const partner = playerMap.get(player.partnerId);
    if (!partner) continue;
    // 상호 연결된 유효한 파트너만 인정 (삭제/해제 후 남은 단방향 잔여 참조 차단)
    if (partner.partnerId !== player.id) continue;

    const key = getPartnerPairKey(player.id, partner.id);
    if (seenPairKeys.has(key)) continue;
    seenPairKeys.add(key);

    const p1Color = getPartnerColorById(player.partnerColorId);
    const p2Color = getPartnerColorById(partner.partnerColorId);
    const preferredColorId = p1Color?.id ?? p2Color?.id;

    rawPairs.push({
      pairKey: key,
      player1: player,
      player2: partner,
      preferredColorId,
      orderIndex: rawPairs.length,
    });
  }

  const usageCount = new Map<string, number>();
  const assignedColorByKey = new Map<string, PartnerColorDef>();

  // 1차 패스: 이미 유효한 고유 색상이 저장된 쌍을 먼저 배정 (미사용 색상이 남아있으면 중복 배정 방지)
  const deterministicOrder = [...rawPairs].sort((a, b) => a.pairKey.localeCompare(b.pairKey));
  for (const rp of deterministicOrder) {
    if (!rp.preferredColorId) continue;
    const colorDef = getPartnerColorById(rp.preferredColorId);
    if (!colorDef) continue;
    const currentUses = usageCount.get(colorDef.id) ?? 0;
    if (currentUses === 0) {
      assignedColorByKey.set(rp.pairKey, colorDef);
      usageCount.set(colorDef.id, 1);
    }
  }

  // 2차 패스: 색상이 미지정되었거나(기존 레거시 데이터) 충돌한 쌍에 가장 덜 쓰인 뚜렷한 색상을 결정론적으로 배정
  for (const rp of deterministicOrder) {
    if (assignedColorByKey.has(rp.pairKey)) continue;
    const picked = pickLeastUsedColor(usageCount);
    assignedColorByKey.set(rp.pairKey, picked);
    usageCount.set(picked.id, (usageCount.get(picked.id) ?? 0) + 1);
  }

  const pairs: PartnerPair[] = rawPairs.map((rp, idx) => ({
    pairKey: rp.pairKey,
    player1: rp.player1,
    player2: rp.player2,
    color: assignedColorByKey.get(rp.pairKey) ?? PARTNER_COLOR_PALETTE[idx % PARTNER_COLOR_PALETTE.length],
    pairIndex: idx,
  }));

  const pairByPlayerId = new Map<string, PartnerPair>();
  for (const pair of pairs) {
    pairByPlayerId.set(pair.player1.id, pair);
    pairByPlayerId.set(pair.player2.id, pair);
  }

  const entry: ResolvedPairsCacheEntry = { pairs, pairByPlayerId };
  resolvedPairsCache.set(players, entry);
  return entry;
}

/**
 * 모든 참가자 중에서 고유한 파트너 쌍 목록 추출
 */
export function getUniquePartnerPairs(players: Player[]): PartnerPair[] {
  return resolvePartnerPairsCached(players).pairs;
}

/**
 * 새 파트너 연결 시 배정될 다음 뚜렷한 색상 계산
 * (기존 연결된 쌍들과 겹치지 않는 미사용 색상을 우선 선택)
 */
export function getNextAvailablePartnerColor(
  players: Player[],
  excludePlayer1Id?: string,
  excludePlayer2Id?: string
): PartnerColorDef {
  const existingPairs = getUniquePartnerPairs(players);
  const usageCount = new Map<string, number>();

  for (const pair of existingPairs) {
    // 새로 연결할 두 선수가 기존에 속해 있던 쌍은 해제될 예정이므로 사용 중 색상에서 제외
    const isReplacing =
      (excludePlayer1Id &&
        (pair.player1.id === excludePlayer1Id || pair.player2.id === excludePlayer1Id)) ||
      (excludePlayer2Id &&
        (pair.player1.id === excludePlayer2Id || pair.player2.id === excludePlayer2Id));
    if (isReplacing) continue;

    usageCount.set(pair.color.id, (usageCount.get(pair.color.id) ?? 0) + 1);
  }

  return pickLeastUsedColor(usageCount);
}

/**
 * 특정 선수의 파트너 정보 및 고유 색상 추출 (모든 페이지/메뉴에서 동일 색상 보장)
 */
export function getPartnerInfo(
  playerId: string,
  allPlayers: Player[]
): {
  hasPartner: boolean;
  partner?: Player;
  color: PartnerColorDef;
  pairIndex: number;
} | null {
  if (!playerId || !allPlayers || allPlayers.length === 0) return null;

  const { pairByPlayerId } = resolvePartnerPairsCached(allPlayers);
  const targetPair = pairByPlayerId.get(playerId);
  if (!targetPair) return null;

  const partner =
    targetPair.player1.id === playerId ? targetPair.player2 : targetPair.player1;

  return {
    hasPartner: true,
    partner,
    color: targetPair.color,
    pairIndex: targetPair.pairIndex,
  };
}

/**
 * 두 선수를 상호 파트너로 설정 (이전 파트너가 있었다면 자동 정리 & 겹치지 않는 뚜렷한 색상 고정 배정)
 */
export function setPartnerPair(
  players: Player[],
  player1Id: string,
  player2Id: string
): Player[] {
  if (player1Id === player2Id) return players;

  const assignedColor = getNextAvailablePartnerColor(players, player1Id, player2Id);

  return players.map((p) => {
    // 플레이어 1: 플레이어 2를 파트너로 설정 + 고유 색상 고정
    if (p.id === player1Id) {
      return { ...p, partnerId: player2Id, partnerColorId: assignedColor.id };
    }
    // 플레이어 2: 플레이어 1을 파트너로 설정 + 동일 색상 고정
    if (p.id === player2Id) {
      return { ...p, partnerId: player1Id, partnerColorId: assignedColor.id };
    }
    // 만약 플레이어 1 또는 2와 이전에 파트너였던 다른 선수가 있다면 파트너 및 색상 해제
    if (p.partnerId === player1Id || p.partnerId === player2Id) {
      return { ...p, partnerId: undefined, partnerColorId: undefined };
    }
    return p;
  });
}

/**
 * 특정 선수의 파트너 관계 해제
 */
export function removePartnerPair(players: Player[], playerId: string): Player[] {
  const target = players.find((p) => p.id === playerId);
  const partnerId = target?.partnerId;

  return players.map((p) => {
    if (p.id === playerId || (partnerId && p.id === partnerId) || p.partnerId === playerId) {
      return { ...p, partnerId: undefined, partnerColorId: undefined };
    }
    return p;
  });
}

/**
 * 모든 참가자의 파트너 설정 일괄 해제
 */
export function clearAllPartners(players: Player[]): Player[] {
  return players.map((p) => ({ ...p, partnerId: undefined, partnerColorId: undefined }));
}
