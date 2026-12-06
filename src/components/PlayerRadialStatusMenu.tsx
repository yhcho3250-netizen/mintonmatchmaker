import React, { useEffect, useId } from 'react';
import { Coffee, GraduationCap, Flag, DoorOpen, X, Lock } from 'lucide-react';
import { Player, isPlayerLastMatchCompleted } from '../types';
import { useAppTheme } from '../utils/themeStorage';
import { useBackHandler } from '../utils/backHandler';

export type RadialSpecialStatus = 'resting' | 'lesson' | 'last_match' | 'exited';

interface PlayerRadialStatusMenuProps {
  player: Player;
  position: { x: number; y: number };
  onSelectStatus: (status: RadialSpecialStatus) => void;
  onClose: () => void;
  isLocked?: boolean;
  onLockedAction?: () => void;
}

export const PlayerRadialStatusMenu: React.FC<PlayerRadialStatusMenuProps> = ({
  player,
  position,
  onSelectStatus,
  onClose,
  isLocked = false,
  onLockedAction,
}) => {
  const { isDarkMode } = useAppTheme();
  const rawId = useId();
  const gradientId = `fanSemicircleBg_${rawId.replace(/:/g, '')}`;

  useBackHandler(() => {
    onClose();
    return true;
  }, true);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const menuHeight = 190;
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 390;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 844;
  const isNearTop = position.y < menuHeight + 20;
  const topPos = isNearTop
    ? Math.min(viewportHeight - menuHeight - 10, position.y + 60)
    : position.y - 10;
  const transformStyle = isNearTop
    ? 'translate(-50%, 0)'
    : 'translate(-50%, -100%)';

  const isRestingActive = !isLocked && player.specialStatus === 'resting';
  const isLessonActive = !isLocked && player.specialStatus === 'lesson';
  const isLastMatchDone = !isLocked && isPlayerLastMatchCompleted(player);
  const isLastMatchActive = !isLocked && player.specialStatus === 'last_match' && !isLastMatchDone;

  const handleActionClick = (e: React.MouseEvent, status: RadialSpecialStatus) => {
    e.stopPropagation();
    if (isLocked) {
      onClose();
      onLockedAction?.();
      return;
    }
    onSelectStatus(status);
  };

  const renderLockCornerBadge = () =>
    isLocked ? (
      <span
        aria-hidden="true"
        className="absolute -top-1 -right-1 w-4.5 h-4.5 rounded-full bg-slate-900 dark:bg-slate-950 border border-amber-400/90 text-amber-400 flex items-center justify-center shadow-md"
      >
        <Lock className="w-2.5 h-2.5 stroke-[2.5]" />
      </span>
    ) : null;

  return (
    <div
      data-court-modal="true"
      data-radial-status-menu="true"
      data-radial-locked={isLocked ? 'true' : undefined}
      data-theme-mode={isDarkMode ? 'dark' : 'night'}
      className="fixed inset-0 z-50 flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label={`${player.name} 선수 상태 선택 메뉴`}
    >
      {/* Theme-Adaptive Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/35 dark:bg-black/65 backdrop-blur-[2px] transition-opacity animate-fadeIn cursor-pointer"
        onClick={onClose}
      />

      {/* Fan Arc Menu Container positioned relative to the long-pressed card */}
      <div
        className="fixed z-50 pointer-events-auto flex flex-col items-center select-none animate-in fade-in zoom-in-95 duration-150"
        style={{
          left: Math.max(168, Math.min(viewportWidth - 168, position.x)),
          top: topPos,
          transform: transformStyle,
        }}
      >
        {/* 320x160 True Geometric Semicircle (부채꼴 반원) Container: 휴식 / 레슨 / 마지막판 / 퇴장 */}
        <div className="relative w-[320px] h-[160px] flex items-center justify-center">
          {/* Theme-Adaptive SVG Semicircle Background */}
          <svg
            viewBox="0 0 320 160"
            className={`absolute inset-0 w-[320px] h-[160px] pointer-events-none transition-all duration-200 ${
              isDarkMode
                ? 'drop-shadow-[0_16px_36px_rgba(0,0,0,0.85)]'
                : 'drop-shadow-[0_14px_30px_rgba(15,23,42,0.22)]'
            }`}
          >
            <defs>
              <radialGradient id={gradientId} cx="50%" cy="100%" r="100%">
                {isDarkMode ? (
                  <>
                    <stop offset="0%" stopColor="#1e293b" stopOpacity="0.98" />
                    <stop offset="55%" stopColor="#0f172a" stopOpacity="0.98" />
                    <stop offset="100%" stopColor="#020617" stopOpacity="0.99" />
                  </>
                ) : (
                  <>
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
                    <stop offset="55%" stopColor="#f1f5f9" stopOpacity="0.98" />
                    <stop offset="100%" stopColor="#e2e8f0" stopOpacity="0.99" />
                  </>
                )}
              </radialGradient>
            </defs>

            {/* Semicircle Solid Sector: Center (160, 156), Radius 152 */}
            <path
              d="M 8 156 A 152 152 0 0 1 312 156 Z"
              fill={`url(#${gradientId})`}
              stroke={isDarkMode ? 'rgba(71, 85, 105, 0.8)' : 'rgba(148, 163, 184, 0.8)'}
              strokeWidth="1.5"
            />
          </svg>

          {/* 1. 휴식 (Break) */}
          <div
            className="absolute z-10 flex flex-col items-center"
            style={{ left: '52px', top: '94px', transform: 'translate(-50%, -50%)' }}
          >
            <button
              type="button"
              onClick={(e) => handleActionClick(e, 'resting')}
              aria-disabled={isLocked}
              className="flex flex-col items-center gap-1 group/btn cursor-pointer transition-all transform -rotate-18 hover:scale-110 active:scale-95"
            >
              <div
                className={`relative w-11 h-11 rounded-full flex items-center justify-center transition-all ${
                  isLocked
                    ? 'bg-slate-400/80 dark:bg-slate-700/90 border-2 border-slate-300/80 dark:border-slate-500/80 text-slate-100 dark:text-slate-300 shadow-md'
                    : `bg-gradient-to-br from-amber-400 via-amber-500 to-amber-600 border-2 border-amber-200 text-slate-950 shadow-xl shadow-amber-500/40 group-hover/btn:ring-4 group-hover/btn:ring-amber-400/50 ${
                        isRestingActive ? 'ring-4 ring-amber-300 animate-pulse' : ''
                      }`
                }`}
              >
                <Coffee className="w-5 h-5 stroke-[2.5]" />
                {renderLockCornerBadge()}
              </div>
              <span
                className={`text-[11px] font-black px-2 py-0.5 rounded-full border shadow-md whitespace-nowrap inline-flex items-center gap-1 ${
                  isLocked
                    ? 'text-slate-200 dark:text-slate-300 bg-slate-800/90 dark:bg-slate-900/95 border-amber-400/60'
                    : 'text-white dark:text-black bg-slate-900/95 dark:bg-white/95 border-amber-400/80 dark:border-amber-400'
                }`}
              >
                {isLocked && <Lock className="w-2.5 h-2.5 text-amber-400 shrink-0" />}
                <span>{isRestingActive ? '휴식 해제' : '휴식'}</span>
              </span>
            </button>
          </div>

          {/* 2. 레슨 (Lesson) */}
          <div
            className="absolute z-10 flex flex-col items-center"
            style={{ left: '122px', top: '48px', transform: 'translate(-50%, -50%)' }}
          >
            <button
              type="button"
              onClick={(e) => handleActionClick(e, 'lesson')}
              aria-disabled={isLocked}
              className="flex flex-col items-center gap-1 group/btn cursor-pointer transition-all transform -rotate-6 hover:scale-110 active:scale-95"
            >
              <div
                className={`relative w-11 h-11 rounded-full flex items-center justify-center transition-all ${
                  isLocked
                    ? 'bg-slate-400/80 dark:bg-slate-700/90 border-2 border-slate-300/80 dark:border-slate-500/80 text-slate-100 dark:text-slate-300 shadow-md'
                    : `bg-gradient-to-br from-indigo-500 via-indigo-600 to-purple-600 border-2 border-indigo-200 text-white shadow-xl shadow-indigo-500/40 group-hover/btn:ring-4 group-hover/btn:ring-indigo-400/50 ${
                        isLessonActive ? 'ring-4 ring-indigo-300 animate-pulse' : ''
                      }`
                }`}
              >
                <GraduationCap className="w-5 h-5 stroke-[2.5]" />
                {renderLockCornerBadge()}
              </div>
              <span
                className={`text-[11px] font-black px-2 py-0.5 rounded-full border shadow-md whitespace-nowrap inline-flex items-center gap-1 ${
                  isLocked
                    ? 'text-slate-200 dark:text-slate-300 bg-slate-800/90 dark:bg-slate-900/95 border-amber-400/60'
                    : 'text-white dark:text-black bg-slate-900/95 dark:bg-white/95 border-indigo-400/80 dark:border-indigo-400'
                }`}
              >
                {isLocked && <Lock className="w-2.5 h-2.5 text-amber-400 shrink-0" />}
                <span>{isLessonActive ? '레슨 해제' : '레슨'}</span>
              </span>
            </button>
          </div>

          {/* 3. 마지막판 (Last Match / 막판) */}
          <div
            className="absolute z-10 flex flex-col items-center"
            style={{ left: '198px', top: '48px', transform: 'translate(-50%, -50%)' }}
          >
            <button
              type="button"
              onClick={(e) => handleActionClick(e, 'last_match')}
              aria-disabled={isLocked}
              className="flex flex-col items-center gap-1 group/btn cursor-pointer transition-all transform rotate-6 hover:scale-110 active:scale-95"
            >
              <div
                className={`relative w-11 h-11 rounded-full flex items-center justify-center transition-all ${
                  isLocked
                    ? 'bg-slate-400/80 dark:bg-slate-700/90 border-2 border-slate-300/80 dark:border-slate-500/80 text-slate-100 dark:text-slate-300 shadow-md'
                    : `bg-gradient-to-br from-rose-500 via-rose-600 to-red-600 border-2 border-rose-200 text-white shadow-xl shadow-rose-500/50 group-hover/btn:ring-4 group-hover/btn:ring-rose-400/50 animate-pulse ${
                        isLastMatchActive ? 'ring-4 ring-rose-300' : ''
                      }`
                }`}
              >
                <Flag className="w-5 h-5 stroke-[2.5]" />
                {renderLockCornerBadge()}
              </div>
              <span
                className={`text-[11px] font-black px-2 py-0.5 rounded-full border shadow-md whitespace-nowrap inline-flex items-center gap-1 ${
                  isLocked
                    ? 'text-slate-200 dark:text-slate-300 bg-slate-800/90 dark:bg-slate-900/95 border-amber-400/60'
                    : 'text-white dark:text-black bg-slate-900/95 dark:bg-white/95 border-rose-400/80 dark:border-rose-400'
                }`}
              >
                {isLocked && <Lock className="w-2.5 h-2.5 text-amber-400 shrink-0" />}
                <span>{isLastMatchActive ? '막판 해제' : '마지막판'}</span>
              </span>
            </button>
          </div>

          {/* 4. 퇴장 (Exit / 퇴장!) */}
          <div
            className="absolute z-10 flex flex-col items-center"
            style={{ left: '268px', top: '94px', transform: 'translate(-50%, -50%)' }}
          >
            <button
              type="button"
              onClick={(e) => handleActionClick(e, 'exited')}
              aria-disabled={isLocked}
              className="flex flex-col items-center gap-1 group/btn cursor-pointer transition-all transform rotate-18 hover:scale-110 active:scale-95"
            >
              <div
                className={`relative w-11 h-11 rounded-full flex items-center justify-center transition-all ${
                  isLocked
                    ? 'bg-slate-400/80 dark:bg-slate-700/90 border-2 border-slate-300/80 dark:border-slate-500/80 text-slate-100 dark:text-slate-300 shadow-md'
                    : `bg-gradient-to-br from-slate-600 via-slate-700 to-slate-800 dark:from-slate-500 dark:via-slate-600 dark:to-slate-800 border-2 border-slate-300 text-white shadow-[0_0_16px_rgba(100,116,139,0.45)] dark:shadow-[0_0_16px_rgba(148,163,184,0.55)] group-hover/btn:ring-4 group-hover/btn:ring-slate-300/50 ${
                        isLastMatchDone ? 'ring-4 ring-slate-300 dark:ring-slate-200' : ''
                      }`
                }`}
              >
                <DoorOpen className="w-5 h-5 stroke-[2.5]" />
                {renderLockCornerBadge()}
              </div>
              <span
                className={`text-[11px] font-black px-2 py-0.5 rounded-full border shadow-md whitespace-nowrap inline-flex items-center gap-1 ${
                  isLocked
                    ? 'text-slate-200 dark:text-slate-300 bg-slate-800/90 dark:bg-slate-900/95 border-amber-400/60'
                    : 'text-white dark:text-black bg-slate-900/95 dark:bg-white/95 border-slate-500/80 dark:border-slate-300'
                }`}
              >
                {isLocked && <Lock className="w-2.5 h-2.5 text-amber-400 shrink-0" />}
                <span>{isLastMatchDone ? '퇴장 해제' : '퇴장'}</span>
              </span>
            </button>
          </div>
        </div>

        {/* Base Anchor: Player Name Badge & Close Button */}
        <div className="relative z-20 -mt-2 flex items-center gap-1.5">
          <div className="px-3.5 py-1 rounded-full bg-white/95 dark:bg-slate-900/95 border border-slate-300/90 dark:border-slate-700/80 text-xs font-bold text-slate-800 dark:text-slate-200 shadow-lg dark:shadow-xl flex items-center gap-1.5 whitespace-nowrap">
            {isLocked && <Lock className="w-3 h-3 text-amber-500 dark:text-amber-400 shrink-0" />}
            <span
              className={
                player.gender === 'M'
                  ? 'text-blue-600 dark:text-blue-400 font-extrabold'
                  : 'text-pink-600 dark:text-pink-400 font-extrabold'
              }
            >
              {player.name}
            </span>
            <span className="text-slate-500 dark:text-slate-400 text-[11px] font-normal">선수</span>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            className="w-7 h-7 rounded-full bg-white/95 dark:bg-slate-800/95 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center border border-slate-300 dark:border-slate-700 shadow-md cursor-pointer transition-transform hover:scale-110 active:scale-95"
            title="닫기"
            aria-label="부채꼴 메뉴 닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
