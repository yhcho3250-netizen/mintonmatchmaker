import React, { useState, useRef } from 'react';
import { Edit2 } from 'lucide-react';
import { extractCourtNumberLabel, formatCourtName } from '../types';
import { soundEffects } from '../utils/audio';

interface CourtTitleBadgeProps {
  courtNumber: number;
  courtName?: string;
  onRenameCourt?: (courtNumber: number, newName: string) => void;
  isNumberPickerOpen?: boolean;
  onToggleNumberPicker?: () => void;
  badgeContainerRef?: React.RefObject<HTMLDivElement | null>;
}

export const CourtTitleBadge: React.FC<CourtTitleBadgeProps> = ({
  courtNumber,
  courtName,
  onRenameCourt,
  isNumberPickerOpen = false,
  onToggleNumberPicker,
  badgeContainerRef,
}) => {
  const currentN = extractCourtNumberLabel(courtName, courtNumber);
  const formattedTitle = formatCourtName(currentN);

  const [isHovered, setIsHovered] = useState(false);
  const pointerTypeRef = useRef<string>('mouse');

  const canChangeNumber = Boolean(onRenameCourt && onToggleNumberPicker);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    pointerTypeRef.current = e.pointerType || 'mouse';
  };

  const handleTitleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!canChangeNumber || !onToggleNumberPicker) return;
    soundEffects.playRacketHit();
    setIsHovered(false);
    onToggleNumberPicker();
  };

  const showEditOverlay = Boolean(canChangeNumber && !isNumberPickerOpen && isHovered);

  return (
    <div
      ref={badgeContainerRef}
      data-court-title-badge="true"
      onPointerDown={handlePointerDown}
      onTouchStart={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseEnter={() => {
        if (pointerTypeRef.current !== 'touch') {
          setIsHovered(true);
        }
      }}
      onMouseLeave={() => {
        setIsHovered(false);
      }}
      onClick={handleTitleClick}
      role={canChangeNumber ? 'button' : undefined}
      tabIndex={canChangeNumber ? 0 : undefined}
      aria-expanded={canChangeNumber ? isNumberPickerOpen : undefined}
      onKeyDown={(e) => {
        if (!canChangeNumber || !onToggleNumberPicker) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          soundEffects.playRacketHit();
          onToggleNumberPicker();
        }
      }}
      title={
        canChangeNumber
          ? `${formattedTitle} (클릭/터치하여 코트 번호 선택)`
          : formattedTitle
      }
      className={`relative inline-flex items-center justify-center px-1.5 py-0.5 rounded-md select-none shrink-0 transition-colors ${
        canChangeNumber ? 'cursor-pointer' : ''
      } ${
        isNumberPickerOpen
          ? 'bg-emerald-500/20 ring-1 ring-emerald-500/50 text-emerald-700 dark:text-emerald-300'
          : ''
      }`}
    >
      {/* 기본 코트 제목: n코트 */}
      <span
        className={`font-bold text-xs sm:text-sm tracking-tight whitespace-nowrap ${
          isNumberPickerOpen
            ? 'text-emerald-700 dark:text-emerald-300'
            : 'text-slate-900 dark:text-white'
        }`}
      >
        {formattedTitle}
      </span>

      {/* 데스크톱 호버 시 변경 힌트 오버레이 */}
      {canChangeNumber && (
        <div
          className={`absolute inset-0 z-20 rounded-md bg-slate-100/95 dark:bg-slate-950/95 border border-emerald-400/90 shadow-[0_0_10px_rgba(16,185,129,0.4)] flex items-center justify-center gap-1 transition-opacity duration-150 ${
            showEditOverlay
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none'
          }`}
        >
          <Edit2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 whitespace-nowrap leading-none">
            변경
          </span>
        </div>
      )}
    </div>
  );
};
