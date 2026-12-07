import React, { useEffect, useRef, useState } from 'react';
import {
  getServerNow,
  subscribeServerClock,
  initServerClockAutoSync,
} from '../utils/serverClock';

export function formatElapsedTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function computeSynchronizedElapsedSeconds(params: {
  startedAt?: number;
  isCompleted?: boolean;
  completedAt?: number;
  fallbackBaseMs: number;
  nowServerMs?: number;
}): number {
  const start =
    typeof params.startedAt === 'number' && Number.isFinite(params.startedAt) && params.startedAt > 0
      ? params.startedAt
      : params.fallbackBaseMs;
  const end =
    params.isCompleted &&
    typeof params.completedAt === 'number' &&
    Number.isFinite(params.completedAt) &&
    params.completedAt > 0
      ? params.completedAt
      : params.nowServerMs ?? getServerNow();
  return Math.max(0, Math.floor((end - start) / 1000));
}

interface CourtElapsedTimerProps {
  /** Match start epoch ms (server-aligned UTC). If omitted, starts counting from mount/resetKey. */
  startedAt?: number;
  /** Unique key representing the current court session/match (resets fallback timer when changed). */
  resetKey: string;
  /** Whether the match is completed (stops ticking). */
  isCompleted?: boolean;
  /** Completed timestamp if available. */
  completedAt?: number;
  /** Visual variant for active court vs other-club court vs idle. */
  variant?: 'emerald' | 'slate';
  /** Render plain time text without outer box/border/background (for embedding inside an existing badge). */
  plain?: boolean;
  /** Extra classes */
  className?: string;
  title?: string;
}

/**
 * Isolated per-court 1-second timer component synchronized to the authoritative server clock.
 * Guarantees that ALL devices (Android APK, Mobile Browser, PWA, Desktop Browser) AND
 * the Member Live Share (`회원 실시간 현황`) screen display the exact same elapsed time.
 */
export const CourtElapsedTimer: React.FC<CourtElapsedTimerProps> = React.memo(({
  startedAt,
  resetKey,
  isCompleted = false,
  completedAt,
  variant = 'emerald',
  plain = false,
  className = '',
  title = '현재 코트 경기 진행 시간',
}) => {
  const fallbackStartRef = useRef<number>(getServerNow());
  const prevResetKeyRef = useRef<string>(resetKey);

  if (prevResetKeyRef.current !== resetKey) {
    prevResetKeyRef.current = resetKey;
    fallbackStartRef.current = getServerNow();
  }

  const computeSeconds = () =>
    computeSynchronizedElapsedSeconds({
      startedAt,
      isCompleted,
      completedAt,
      fallbackBaseMs: fallbackStartRef.current,
    });

  const [elapsedSeconds, setElapsedSeconds] = useState<number>(computeSeconds);

  useEffect(() => {
    initServerClockAutoSync();
    setElapsedSeconds(computeSeconds());

    const unsubClock = subscribeServerClock(() => {
      setElapsedSeconds(computeSeconds());
    });

    if (isCompleted) {
      return () => {
        unsubClock();
      };
    }

    const tick = () => {
      const next = computeSeconds();
      setElapsedSeconds((prev) => (prev === next ? prev : next));
    };

    const intervalId = window.setInterval(tick, 500);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      unsubClock();
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt, resetKey, isCompleted, completedAt]);

  const badgeStyle =
    variant === 'slate'
      ? 'bg-slate-200/80 dark:bg-slate-700/70 border-slate-300 dark:border-slate-600/80 text-slate-700 dark:text-slate-300'
      : isCompleted
      ? 'bg-slate-200/80 dark:bg-slate-800/80 border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
      : 'bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300';

  if (plain) {
    return (
      <span
        title={title}
        aria-label={`${title} ${formatElapsedTime(elapsedSeconds)}`}
        className={`font-mono font-black tabular-nums tracking-tight leading-none shrink-0 select-none ${className}`}
      >
        {formatElapsedTime(elapsedSeconds)}
      </span>
    );
  }

  return (
    <span
      title={title}
      aria-label={`${title} ${formatElapsedTime(elapsedSeconds)}`}
      className={`inline-flex items-center justify-center px-1.5 h-[22px] rounded border text-[11px] font-mono font-bold tabular-nums tracking-tight shrink-0 select-none ${badgeStyle} ${className}`}
    >
      {formatElapsedTime(elapsedSeconds)}
    </span>
  );
});

CourtElapsedTimer.displayName = 'CourtElapsedTimer';
