import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { extractCourtNumberLabel, formatCourtName } from '../types';
import { soundEffects } from '../utils/audio';
import { useBackHandler } from '../utils/backHandler';

const COURT_NUMBER_OPTIONS = Array.from({ length: 20 }, (_, i) => i + 1);

interface CourtNumberPickerPanelProps {
  isOpen: boolean;
  courtNumber: number;
  courtName?: string;
  otherUsedCourtNumbers?: string[];
  triggerRef?: React.RefObject<HTMLElement | null>;
  onSelectCourtNumber: (courtNumber: number, newName: string) => void;
  onClose: () => void;
}

export const CourtNumberPickerPanel: React.FC<CourtNumberPickerPanelProps> = ({
  isOpen,
  courtNumber,
  courtName,
  otherUsedCourtNumbers = [],
  triggerRef,
  onSelectCourtNumber,
  onClose,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const currentN = extractCourtNumberLabel(courtName, courtNumber).trim();

  useBackHandler(() => {
    if (!isOpen) return false;
    onClose();
    return true;
  }, isOpen);

  useEffect(() => {
    if (!isOpen) return;

    const handleOutsideClick = (e: MouseEvent | TouchEvent | PointerEvent) => {
      const target = e.target as Node;
      if (!target) return;
      if (panelRef.current && panelRef.current.contains(target)) {
        return;
      }
      if (triggerRef?.current && triggerRef.current.contains(target)) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        soundEffects.playRacketHit();
        onClose();
      }
    };

    const timer = setTimeout(() => {
      document.addEventListener('pointerdown', handleOutsideClick, true);
      document.addEventListener('touchstart', handleOutsideClick, true);
      document.addEventListener('click', handleOutsideClick, true);
    }, 40);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', handleOutsideClick, true);
      document.removeEventListener('touchstart', handleOutsideClick, true);
      document.removeEventListener('click', handleOutsideClick, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, triggerRef]);

  if (!isOpen) return null;

  const otherUsedSet = new Set(otherUsedCourtNumbers);

  return (
    <>
      {/* Backdrop inside court card */}
      <div
        className="absolute inset-0 z-20 bg-black/35 backdrop-blur-[0.5px]"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      />

      {/* In-court Number Picker Settings Panel (설정메뉴처럼 코트 내부 오버레이) */}
      <div
        ref={panelRef}
        data-court-number-picker="true"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="사용하는 코트 번호 선택"
        className="absolute inset-x-0 top-[42px] bottom-0 z-30 overflow-y-auto no-scrollbar [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden p-2.5 sm:p-3 bg-slate-50/97 dark:bg-slate-950/97 backdrop-blur-md flex flex-col justify-between gap-2 animate-in fade-in duration-150 rounded-b-2xl border-t border-slate-200 dark:border-slate-800"
      >
        {/* Header row */}
        <div className="flex items-center justify-between gap-2 shrink-0 px-0.5">
          <span className="text-[11px] sm:text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
            사용하는 코트 번호를 선택하세요
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
              {formatCourtName(currentN)}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                soundEffects.playRacketHit();
                onClose();
              }}
              aria-label="코트 번호 선택 창 닫기"
              title="닫기"
              className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/80 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 5x4 Court Number Grid (1 ~ 20) */}
        <div className="grid grid-cols-5 gap-1.5 flex-1 content-center">
          {COURT_NUMBER_OPTIONS.map((num) => {
            const numStr = String(num);
            const isSelected = currentN === numStr;
            const isUsedByOther = !isSelected && otherUsedSet.has(numStr);

            return (
              <button
                key={num}
                type="button"
                data-court-number-option={num}
                aria-pressed={isSelected}
                onClick={(e) => {
                  e.stopPropagation();
                  soundEffects.playRacketHit();
                  if (isSelected) {
                    onClose();
                    return;
                  }
                  onSelectCourtNumber(courtNumber, formatCourtName(numStr));
                }}
                title={
                  isSelected
                    ? `${num}코트 선택됨 (다시 클릭하면 닫기)`
                    : isUsedByOther
                    ? `${num}코트로 변경 (다른 코트에서 사용 중)`
                    : `${num}코트로 변경`
                }
                className={`relative h-[30px] sm:h-8 rounded-xl border text-xs sm:text-sm tabular-nums flex items-center justify-center transition-all cursor-pointer select-none active:scale-95 ${
                  isSelected
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-white border-emerald-400 font-black shadow-sm shadow-emerald-500/35 ring-1 ring-emerald-400/70'
                    : 'bg-white hover:bg-emerald-50 text-slate-700 hover:text-emerald-700 border-slate-200/90 hover:border-emerald-400/70 font-bold shadow-[0_1px_2px_rgba(15,23,42,0.05)] dark:bg-slate-900 dark:hover:bg-emerald-500/15 dark:text-slate-200 dark:hover:text-emerald-300 dark:border-slate-700/85 dark:hover:border-emerald-500/60'
                }`}
              >
                <span>{num}</span>
                {isUsedByOther && (
                  <span
                    aria-hidden="true"
                    data-other-court-dot="true"
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500 dark:bg-amber-400 shadow-[0_0_4px_rgba(245,158,11,0.55)]"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
};
