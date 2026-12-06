import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Settings,
  CalendarDays,
  QrCode,
  Maximize,
  Minimize,
  Sun,
  Moon,
  ChevronLeft,
  ChevronRight,
  Check,
  Download,
  BookOpen,
} from 'lucide-react';
import { soundEffects } from '../utils/audio';
import { AppThemeMode } from '../utils/themeStorage';
import { MatchOptions, formatMatchOptionLabels } from '../types';
import { useBackHandler } from '../utils/backHandler';

interface SettingsBottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenGenerateModal: () => void;
  onOpenWorkoutCalendar?: () => void;
  onOpenQrModal?: () => void;
  showFullscreenButton?: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  themeMode: AppThemeMode;
  onChangeThemeMode: (mode: AppThemeMode) => void;
  onOpenGuideModal?: () => void;
  showInstallApp?: boolean;
  isInstallable?: boolean;
  onInstallApp?: () => void;
  viewingWorkoutDate?: string | null;
  options?: MatchOptions;
}

type SheetView = 'main' | 'theme';

export const SettingsBottomSheet: React.FC<SettingsBottomSheetProps> = ({
  isOpen,
  onClose,
  onOpenGenerateModal,
  onOpenWorkoutCalendar,
  onOpenQrModal,
  showFullscreenButton = true,
  isFullscreen,
  onToggleFullscreen,
  themeMode,
  onChangeThemeMode,
  onOpenGuideModal,
  showInstallApp = false,
  isInstallable = false,
  onInstallApp,
  viewingWorkoutDate,
  options,
}) => {
  const [sheetView, setSheetView] = useState<SheetView>('main');
  const touchStartYRef = useRef<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState<number>(0);

  useBackHandler(() => {
    if (!isOpen) return false;
    soundEffects.playScorePoint();
    if (sheetView === 'theme') {
      setSheetView('main');
    } else {
      onClose();
    }
    return true;
  }, isOpen);

  useEffect(() => {
    if (!isOpen) {
      setSheetView('main');
      setDragOffsetY(0);
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (sheetView === 'theme') {
          setSheetView('main');
        } else {
          onClose();
        }
      }
    };

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, sheetView, onClose]);

  const optLabels = formatMatchOptionLabels(options);
  const isDarkMode = themeMode === 'dark';

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const currentY = e.touches[0]?.clientY ?? touchStartYRef.current;
    const delta = currentY - touchStartYRef.current;
    if (delta > 0) {
      setDragOffsetY(Math.min(delta, 220));
    }
  };

  const handleTouchEnd = () => {
    if (dragOffsetY > 75) {
      onClose();
    }
    touchStartYRef.current = null;
    setDragOffsetY(0);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center"
          role="dialog"
          aria-modal="true"
          aria-label={sheetView === 'theme' ? '모드 전환' : '설정'}
        >
          {/* Dimmed Dark Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            onClick={onClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
          />

          {/* Bottom Sheet Container - Full Screen Width Across All Devices */}
          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: dragOffsetY }}
            exit={{ y: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-h-[90dvh] flex flex-col rounded-t-3xl bg-white/95 dark:bg-[#141923]/95 backdrop-blur-2xl text-slate-900 dark:text-slate-100 border-t border-slate-200/80 dark:border-white/[0.1] shadow-2xl overflow-hidden px-safe pb-[max(1rem,var(--app-safe-bottom))]"
          >
            {/* Drag Handle & Sheet Header */}
            <div
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              className="shrink-0 pt-2.5 pb-3 border-b border-slate-200/90 dark:border-slate-700/70 select-none"
            >
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-3" />

                {sheetView === 'main' ? (
                  <div className="flex items-center justify-center">
                    <h2 className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
                      설정
                    </h2>
                  </div>
                ) : (
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          soundEffects.playRacketHit();
                          setSheetView('main');
                        }}
                        aria-label="설정 목록으로 돌아가기"
                        className="w-8 h-8 -ml-1.5 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                      >
                        <ChevronLeft className="w-5 h-5" />
                      </button>
                      <h2 className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
                        모드 전환
                      </h2>
                    </div>
                    <div className="w-8 h-8 flex items-center justify-center text-slate-800 dark:text-slate-100">
                      {isDarkMode ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Sheet Body */}
            <div className="flex-1 overflow-y-auto overscroll-contain">
            {sheetView === 'main' ? (
              <div className="max-w-7xl mx-auto py-2 px-2 sm:px-5 lg:px-7">
                {/* 1. 옵션 설정 */}
                <button
                  type="button"
                  onClick={() => {
                    soundEffects.playRacketHit();
                    onClose();
                    onOpenGenerateModal();
                  }}
                  title={optLabels.fullTooltipLabel}
                  className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <Settings className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                    <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                      옵션 설정
                    </span>
                  </div>
                  <div className="text-right min-w-0 max-w-[180px]">
                    <div className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate">
                      {optLabels.shortCombinedLabel}
                    </div>
                    {optLabels.detailFlagsLabel && (
                      <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                        {optLabels.detailFlagsLabel}
                      </div>
                    )}
                  </div>
                </button>

                {/* 2. 운동 기록 */}
                {onOpenWorkoutCalendar && (
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      onClose();
                      onOpenWorkoutCalendar();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <CalendarDays className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        운동 기록
                      </span>
                    </div>
                    {viewingWorkoutDate && (
                      <span className="text-xs font-semibold font-mono tabular-nums text-amber-600 dark:text-amber-400 shrink-0">
                        {viewingWorkoutDate.slice(5).replace('-', '/')} 열람 중
                      </span>
                    )}
                  </button>
                )}

                {/* 3. 회원 공유 */}
                {onOpenQrModal && (
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      onClose();
                      onOpenQrModal();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <QrCode className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        회원 공유
                      </span>
                    </div>
                  </button>
                )}

                {/* 4. 전체화면 (브라우저 환경 전용 — Android 앱 환경에서는 숨김) */}
                {showFullscreenButton && (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleFullscreen();
                      onClose();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {isFullscreen ? (
                        <Minimize className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                      ) : (
                        <Maximize className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      )}
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        전체화면
                      </span>
                    </div>
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0">
                      {isFullscreen ? '해제' : '켜기'}
                    </span>
                  </button>
                )}

                {/* 5. 모드 전환 */}
                <button
                  type="button"
                  onClick={() => {
                    soundEffects.playRacketHit();
                    setSheetView('theme');
                  }}
                  className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {isDarkMode ? (
                      <Moon className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                    ) : (
                      <Sun className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                    )}
                    <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                      모드 전환
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 text-slate-500 dark:text-slate-400">
                    <span className="text-xs font-medium">
                      {isDarkMode ? 'Dark 모드' : 'Night 모드'}
                    </span>
                    <ChevronRight className="w-4 h-4" />
                  </div>
                </button>

                {/* 6. 사용법 가이드 */}
                {onOpenGuideModal && (
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      onClose();
                      onOpenGuideModal();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <BookOpen className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        사용법 가이드
                      </span>
                    </div>
                  </button>
                )}

                {/* 7. 앱 설치 */}
                {showInstallApp && onInstallApp && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onInstallApp();
                    }}
                    className="w-full min-h-[52px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <Download className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        앱 설치
                      </span>
                    </div>
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400 shrink-0">
                      {isInstallable ? '바로 설치' : '설치 안내'}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <div className="max-w-7xl mx-auto py-3 px-4 sm:px-6 lg:px-8 space-y-3">
                {/* Quick Switch Row (Instagram-style Dark Mode Toggle) */}
                <div className="flex items-center justify-between px-3 py-3 rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-slate-700/60">
                  <span className="text-[15px] font-semibold text-slate-900 dark:text-white">
                    다크 모드
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isDarkMode}
                    aria-label="다크 모드 전환"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      onChangeThemeMode(isDarkMode ? 'night' : 'dark');
                    }}
                    className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                      isDarkMode ? 'bg-white' : 'bg-slate-500'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full transition-transform duration-200 ${
                        isDarkMode
                          ? 'translate-x-6 bg-[#1e2128]'
                          : 'translate-x-1 bg-white'
                      }`}
                    />
                  </button>
                </div>

                {/* Explicit Night Mode / Dark Mode Selection */}
                <div className="space-y-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      onChangeThemeMode('night');
                    }}
                    aria-pressed={!isDarkMode}
                    className={`w-full min-h-[54px] px-3.5 py-3 rounded-2xl flex items-center justify-between gap-3 border transition-all cursor-pointer ${
                      !isDarkMode
                        ? 'bg-slate-100 border-slate-300 text-slate-900'
                        : 'bg-transparent border-transparent hover:bg-white/5 text-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <Sun className="w-5 h-5 text-amber-500 dark:text-amber-400 shrink-0" />
                      <div className="text-left">
                        <div className="text-[15px] font-semibold leading-snug text-slate-900 dark:text-white">
                          Night 모드
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          밝은 화이트 화면
                        </div>
                      </div>
                    </div>
                    {!isDarkMode && (
                      <Check className="w-5 h-5 text-emerald-600 shrink-0" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      onChangeThemeMode('dark');
                    }}
                    aria-pressed={isDarkMode}
                    className={`w-full min-h-[54px] px-3.5 py-3 rounded-2xl flex items-center justify-between gap-3 border transition-all cursor-pointer ${
                      isDarkMode
                        ? 'bg-white/10 border-slate-600 text-white'
                        : 'bg-transparent border-transparent hover:bg-slate-100 text-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <Moon className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0" />
                      <div className="text-left">
                        <div className="text-[15px] font-semibold leading-snug text-slate-900 dark:text-white">
                          Dark 모드
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          어두운 다크 화면
                        </div>
                      </div>
                    </div>
                    {isDarkMode && (
                      <Check className="w-5 h-5 text-emerald-400 shrink-0" />
                    )}
                  </button>
                </div>
              </div>
            )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
