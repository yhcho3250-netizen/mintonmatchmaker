import React from 'react';
import { Player } from '../types';
import { getActiveExcludedPlayersForPlayer } from '../utils/exclusionUtils';
import { BrokenHeartIcon } from './BrokenHeartIcon';

interface ExclusionDotProps {
  player?: Player | null;
  playerId?: string;
  allPlayers: Player[];
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

/**
 * 운영자 화면(참가자 명단) 전용 매칭 제외 표시 아이콘.
 * 매칭 제외로 설정된 상대 회원이 오늘 참가자 명단에도 함께 등록되어 있을 때만 표시됩니다.
 * (공개 전광판 LiveBoardView에는 노출하지 않습니다.)
 */
export const ExclusionDot: React.FC<ExclusionDotProps> = React.memo(({
  player,
  playerId,
  allPlayers,
  size = 'sm',
  className = '',
}) => {
  const targetId = player?.id || playerId;
  if (!targetId || !allPlayers || allPlayers.length === 0) return null;

  const activeExcluded = getActiveExcludedPlayersForPlayer(targetId, allPlayers);
  if (activeExcluded.length === 0) return null;

  const sizeClasses = {
    xs: 'w-3 h-3',
    sm: 'w-3.5 h-3.5',
    md: 'w-4 h-4',
  };

  const names = activeExcluded.map((p) => p.name).join(', ');

  return (
    <span
      className={`inline-flex items-center gap-0.5 shrink-0 select-none text-rose-500 dark:text-rose-400 ${className}`}
      title={`매칭 차단 (오늘 동반 출석): ${names} — 같은 코트 배정 불가`}
      aria-label={`매칭 차단 대상: ${names}`}
    >
      <BrokenHeartIcon className={`${sizeClasses[size]} shrink-0`} />
      {activeExcluded.length > 1 && (
        <span className="text-[9px] font-mono font-bold leading-none">
          {activeExcluded.length}
        </span>
      )}
    </span>
  );
});

ExclusionDot.displayName = 'ExclusionDot';
