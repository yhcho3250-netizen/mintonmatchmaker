import React from 'react';
import { Player, isPlayerLastMatchCompleted } from '../types';
import { Flag, DoorOpen, Coffee, GraduationCap } from 'lucide-react';
import { PartnerDot } from './PartnerDot';

interface AssignQueuePlayerPillProps {
  player: Player | undefined;
  allPlayers: Player[];
  isDuplicate?: boolean;
  /** 'modal': 배정선수관리 창 기본 크기 / 'banner': 대기 1순위 경기 배너 좌우 균등·컴팩트 상하 크기 */
  size?: 'modal' | 'banner';
  /** true이면 한 줄 안에서 좌우 폭을 균등하게 채워 정렬 */
  fullWidth?: boolean;
}

/**
 * 배정선수관리 창(AssignQueueModal)과 코트현황 빈 코트의 대기 1순위 / 스페셜 경기 배너에서
 * 동일한 선수 이름 박스 스타일을 공유하되 용도별 크기를 cleanly 지원하는 컴포넌트.
 */
export const AssignQueuePlayerPill: React.FC<AssignQueuePlayerPillProps> = React.memo(({
  player,
  allPlayers,
  isDuplicate = false,
  size = 'modal',
  fullWidth = false,
}) => {
  const isBanner = size === 'banner';

  if (!player) {
    if (!isBanner) {
      return <span className="text-slate-500 text-xs shrink-0">미배정</span>;
    }
    return (
      <div
        className={`inline-flex items-center justify-center px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 text-slate-500 text-[13px] sm:text-sm font-medium ${
          fullWidth ? 'w-full min-w-0' : 'shrink-0'
        }`}
      >
        미배정
      </div>
    );
  }

  const isLastMatchDone = isPlayerLastMatchCompleted(player);
  const iconSizeClass = isBanner ? 'w-3 h-3' : 'w-2.5 h-2.5';

  return (
    <div
      className={`inline-flex items-center justify-center transition-all border ${
        isBanner
          ? 'gap-1 sm:gap-1.5 px-1.5 sm:px-2.5 py-0.5 sm:py-1 rounded-lg text-[13px] sm:text-sm'
          : 'gap-1 sm:gap-1.5 px-1.5 sm:px-2.5 py-0.5 sm:py-1 rounded-md sm:rounded-lg text-[11px] sm:text-xs'
      } ${fullWidth ? 'w-full min-w-0' : 'shrink-0'} ${
        isDuplicate
          ? 'border-orange-500 bg-orange-100/95 dark:bg-orange-950/60 shadow-[0_0_10px_rgba(249,115,22,0.32)] dark:shadow-[0_0_12px_rgba(249,115,22,0.65)] ring-2 ring-orange-400/75 dark:ring-orange-400/80 animate-pulse'
          : isLastMatchDone
          ? 'border-slate-400/60 ring-1 ring-slate-400/30 bg-white/90 dark:bg-slate-900/90 text-slate-800 dark:text-slate-200 animate-subtle-gray-glow'
          : isBanner
          ? 'border-slate-200 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.05)] dark:shadow-none'
          : 'border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 text-slate-800 dark:text-slate-200'
      }`}
      title={
        isDuplicate
          ? `${player.name} (현재 다른 코트에 배정되어 진행 중입니다)`
          : player.name
      }
    >
      <span
        className={`font-bold leading-tight ${
          fullWidth ? 'truncate' : 'whitespace-nowrap'
        } ${
          isLastMatchDone
            ? 'text-slate-700 dark:text-slate-300'
            : player.gender === 'M'
            ? 'text-blue-600 dark:text-blue-400'
            : 'text-pink-600 dark:text-pink-400'
        }`}
      >
        {player.name}
      </span>
      <PartnerDot
        player={player}
        allPlayers={allPlayers}
        size="xs"
      />
      {player.specialStatus === 'last_match' && !isLastMatchDone && (
        <span
          title="마지막판!"
          className="inline-flex items-center justify-center p-0.5 rounded bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-400/60 animate-pulse shrink-0"
        >
          <Flag className={`${iconSizeClass} text-rose-700 dark:text-rose-300`} />
        </span>
      )}
      {isLastMatchDone && (
        <span
          title="퇴장(마지막판 완료)"
          className="inline-flex items-center justify-center p-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-400/70 shadow-[0_0_8px_rgba(148,163,184,0.4)] shrink-0"
        >
          <DoorOpen className={`${iconSizeClass} text-slate-800 dark:text-slate-200`} />
        </span>
      )}
      {player.specialStatus === 'resting' && (
        <span
          title="휴식"
          className="inline-flex items-center justify-center p-0.5 rounded bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-400/60 animate-pulse shrink-0"
        >
          <Coffee className={`${iconSizeClass} text-amber-700 dark:text-amber-300`} />
        </span>
      )}
      {player.specialStatus === 'lesson' && (
        <span
          title="레슨"
          className="inline-flex items-center justify-center p-0.5 rounded bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 border border-indigo-400/60 animate-pulse shrink-0"
        >
          <GraduationCap className={`${iconSizeClass} text-indigo-700 dark:text-indigo-300`} />
        </span>
      )}
    </div>
  );
});

AssignQueuePlayerPill.displayName = 'AssignQueuePlayerPill';

interface AssignQueueMatchPlayersRowProps {
  players: Array<{
    key: string;
    player: Player | undefined;
    isDuplicate?: boolean;
  }>;
  allPlayers: Player[];
  isSpecial?: boolean;
}

/**
 * 대기 1순위 / 스페셜 경기 배너에서 4명의 선수 박스를 좌우 폭에 맞춰 균등 배치하면서
 * 각 선수 박스 사이에 '•' 구분자를 유지하는 행 컴포넌트.
 */
export const AssignQueueMatchPlayersRow: React.FC<AssignQueueMatchPlayersRowProps> = React.memo(({
  players,
  allPlayers,
  isSpecial = false,
}) => {
  return (
    <div className="flex items-center gap-1 sm:gap-1.5 w-full py-0.5">
      {players.map((item, idx) => (
        <React.Fragment key={item.key}>
          {idx > 0 && (
            <span
              aria-hidden="true"
              className={`text-xs font-bold shrink-0 select-none ${
                isSpecial
                  ? 'text-slate-700/80 dark:text-white/75'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              •
            </span>
          )}
          <div className="flex-1 min-w-0">
            <AssignQueuePlayerPill
              player={item.player}
              allPlayers={allPlayers}
              isDuplicate={item.isDuplicate}
              size="banner"
              fullWidth
            />
          </div>
        </React.Fragment>
      ))}
    </div>
  );
});

AssignQueueMatchPlayersRow.displayName = 'AssignQueueMatchPlayersRow';
