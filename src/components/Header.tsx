import React, { useState, useEffect, useRef } from 'react';
import {
  Menu,
  LayoutGrid,
  Layers,
  User,
  History,
} from 'lucide-react';
import { soundEffects } from '../utils/audio';
import { MatchOptions } from '../types';
import { AuthUser, syncAppInstallStatusToDb } from '../utils/authStorage';
import { setSystemBarSurface, useAppTheme } from '../utils/themeStorage';
import { useIsAndroidAppEnvironment } from '../utils/appRuntime';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useScrollHideHeader } from '../hooks/useScrollHideHeader';
import { PWAInstallGuideModal } from './PWAInstallButton';
import { SettingsBottomSheet } from './SettingsBottomSheet';
import { UserGuideModal } from './UserGuideModal';

export type ActiveTab = 'courts' | 'games' | 'players' | 'history';

interface HeaderProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  onOpenGenerateModal: () => void;
  onOpenResetModal?: () => void;
  onOpenWorkoutCalendar?: () => void;
  onOpenQrModal?: () => void;
  onOpenLoginModal?: () => void;
  onMenuOrPageOpen?: () => void;
  isLoginOpen?: boolean;
  authUser?: AuthUser | null;
  viewingWorkoutDate?: string | null;
  activeMatchCount: number;
  queuedMatchCount: number;
  totalPlayersCount: number;
  options?: MatchOptions;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onTabChange,
  onOpenGenerateModal,
  onOpenWorkoutCalendar,
  onOpenQrModal,
  onOpenLoginModal,
  onMenuOrPageOpen,
  isLoginOpen,
  authUser,
  viewingWorkoutDate,
  activeMatchCount,
  queuedMatchCount,
  totalPlayersCount,
  options,
}) => {
  const { themeMode, setThemeMode } = useAppTheme();
  const isAndroidApp = useIsAndroidAppEnvironment();
  const { isInstallable, isInstalled, runtimeType, installedAt, isIOS, isAndroid, install } =
    usePWAInstall();
  const [isSettingsSheetOpen, setIsSettingsSheetOpen] = useState<boolean>(false);
  const [showInstallGuideModal, setShowInstallGuideModal] = useState<boolean>(false);
  const [showGuideModal, setShowGuideModal] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
  });
  const headerRef = useRef<HTMLElement | null>(null);

  const { revealHeader } = useScrollHideHeader({
    headerRef,
    resetKey: `${activeTab}:${viewingWorkoutDate ?? ''}`,
    forceVisible:
      isSettingsSheetOpen || showGuideModal || showInstallGuideModal || Boolean(isLoginOpen),
    cssHeightVarName: '--app-header-visible-height',
    onHiddenChange: (hidden) => {
      if (!isLoginOpen) {
        setSystemBarSurface(hidden ? 'header_hidden' : 'default');
      }
    },
  });

  useEffect(() => {
    if (isInstalled && showInstallGuideModal) {
      setShowInstallGuideModal(false);
    }
  }, [isInstalled, showInstallGuideModal]);

  useEffect(() => {
    if (!authUser?.id) return;
    void syncAppInstallStatusToDb({
      installed: isInstalled,
      runtimeType,
      installedAt,
    });
  }, [authUser?.id, isInstalled, runtimeType, installedAt]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, []);

  const handleToggleFullscreen = async () => {
    if (isAndroidApp) return;
    soundEffects.playRacketHit();
    try {
      if (!document.fullscreenElement) {
        const docEl = document.documentElement as HTMLElement & {
          webkitRequestFullscreen?: () => Promise<void>;
          mozRequestFullScreen?: () => Promise<void>;
          msRequestFullscreen?: () => Promise<void>;
        };
        if (docEl.requestFullscreen) {
          await docEl.requestFullscreen();
        } else if (docEl.webkitRequestFullscreen) {
          await docEl.webkitRequestFullscreen();
        } else if (docEl.mozRequestFullScreen) {
          await docEl.mozRequestFullScreen();
        } else if (docEl.msRequestFullscreen) {
          await docEl.msRequestFullscreen();
        }
      } else {
        const doc = document as Document & {
          webkitExitFullscreen?: () => Promise<void>;
          mozCancelFullScreen?: () => Promise<void>;
          msExitFullscreen?: () => Promise<void>;
        };
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        } else if (doc.mozCancelFullScreen) {
          await doc.mozCancelFullScreen();
        } else if (doc.msExitFullscreen) {
          await doc.msExitFullscreen();
        }
      }
    } catch (err) {
      console.error('Fullscreen toggle failed:', err);
    }
  };

  const handleInstallApp = async () => {
    soundEffects.playRacketHit();
    onMenuOrPageOpen?.();
    if (isInstallable) {
      await install();
      return;
    }
    setShowInstallGuideModal(true);
  };

  const handleSelectTab = (tab: ActiveTab) => {
    soundEffects.playRacketHit();
    revealHeader(true);
    if (tab !== 'games') {
      onMenuOrPageOpen?.();
    }
    onTabChange(tab);
  };

  return (
    <>
      {/* Edge-to-Edge Status Bar Atmospheric Frosted Veil (appears smoothly when header hides on scroll) */}
      <div className="app-status-bar-veil" aria-hidden="true" />

      {/* Slim Translucent Top Header */}
      <header
        ref={headerRef}
        className="sticky top-0 z-40 pt-safe px-safe will-change-transform app-glass-header border-b border-slate-200/75 dark:border-white/[0.08] transition-colors duration-200"
      >
        <div className="app-header-row max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 h-11 sm:h-12 flex items-center justify-between gap-2 sm:gap-4">
          {/* Zone 1: Brand Logo */}
          <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
            <button
              type="button"
              onClick={() => handleSelectTab('courts')}
              className="group cursor-pointer min-h-[40px] flex items-center justify-center shrink-0 focus:outline-none"
              title="MintonMatchMaker (민턴매치메이커) - 메인 화면으로 이동"
              aria-label="MintonMatchMaker 메인 화면으로 이동"
            >
              <img
                src="/assets/aistudio/logo_398f6a86.png"
                alt="MintonMatchMaker"
                className="h-[26px] sm:h-7 w-auto object-contain transition-transform group-hover:scale-105 select-none"
              />
            </button>
          </div>

          {/* Zone 2: Hamburger Settings Button */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                soundEffects.playRacketHit();
                onMenuOrPageOpen?.();
                setIsSettingsSheetOpen(true);
              }}
              title="설정"
              aria-label="설정"
              aria-haspopup="dialog"
              aria-expanded={isSettingsSheetOpen}
              className="min-w-[44px] h-10 sm:h-11 -mr-1.5 flex items-center justify-center rounded-xl text-slate-900 dark:text-white hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] active:scale-95 transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <Menu className="w-[22px] h-[22px]" strokeWidth={2.2} />
              <span className="sr-only">설정</span>
            </button>
          </div>
        </div>
      </header>

      {/* Bottom Settings Sheet */}
      <SettingsBottomSheet
        isOpen={isSettingsSheetOpen}
        onClose={() => setIsSettingsSheetOpen(false)}
        onOpenGenerateModal={onOpenGenerateModal}
        onOpenWorkoutCalendar={onOpenWorkoutCalendar}
        onOpenQrModal={onOpenQrModal}
        showFullscreenButton={!isAndroidApp}
        isFullscreen={isFullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        themeMode={themeMode}
        onChangeThemeMode={setThemeMode}
        onOpenGuideModal={() => {
          onMenuOrPageOpen?.();
          setShowGuideModal(true);
        }}
        showInstallApp={!isInstalled}
        isInstallable={isInstallable}
        onInstallApp={handleInstallApp}
        viewingWorkoutDate={viewingWorkoutDate}
        options={options}
      />

      {/* User Guide Modal (사용법 가이드) */}
      <UserGuideModal
        isOpen={showGuideModal}
        onClose={() => setShowGuideModal(false)}
      />

      {/* PWA Install Guide Modal (iOS / Android / Desktop fallback) */}
      <PWAInstallGuideModal
        isOpen={showInstallGuideModal}
        onClose={() => setShowInstallGuideModal(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
      />

      {/* Full-Width Translucent Frosted-Glass Bottom Navigation Bar (아이콘 전용, 하단 밀착) */}
      <nav
        aria-label="하단 메뉴"
        className="fixed bottom-0 left-0 right-0 z-40 app-glass-bottom-bar pb-safe px-safe transition-colors duration-200"
      >
        <div className="app-bottom-bar-row max-w-7xl mx-auto grid grid-cols-5 items-center h-[52px] sm:h-[58px] px-1 sm:px-4">
          <button
            type="button"
            onClick={() => handleSelectTab('courts')}
            aria-label="코트 현황"
            aria-current={activeTab === 'courts' && !isLoginOpen ? 'page' : undefined}
            title="코트 현황"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'courts' && !isLoginOpen
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'courts' && !isLoginOpen && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-9 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3 py-1.5 transition-all duration-200 ${
                activeTab === 'courts' && !isLoginOpen
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <LayoutGrid
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'courts' && !isLoginOpen ? 2.3 : 1.95}
              />
              {activeMatchCount > 0 && (
                <span className="absolute top-0 right-0.5 min-w-[16px] h-4 px-1 bg-emerald-500 text-slate-950 text-[9.5px] font-black rounded-full flex items-center justify-center shadow-xs">
                  {activeMatchCount}
                </span>
              )}
            </span>
            <span className="sr-only">코트 현황</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('games')}
            aria-label="게임 목록"
            aria-current={activeTab === 'games' && !isLoginOpen ? 'page' : undefined}
            title="게임 목록"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'games' && !isLoginOpen
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'games' && !isLoginOpen && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-9 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3 py-1.5 transition-all duration-200 ${
                activeTab === 'games' && !isLoginOpen
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <Layers
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'games' && !isLoginOpen ? 2.3 : 1.95}
              />
              {queuedMatchCount > 0 && (
                <span className="absolute top-0 right-0.5 min-w-[16px] h-4 px-1 bg-amber-400 text-slate-950 text-[9.5px] font-black rounded-full flex items-center justify-center shadow-xs">
                  {queuedMatchCount}
                </span>
              )}
            </span>
            <span className="sr-only">게임 목록</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('players')}
            aria-label="참가자 명단"
            aria-current={activeTab === 'players' && !isLoginOpen ? 'page' : undefined}
            title="참가자 명단"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'players' && !isLoginOpen
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'players' && !isLoginOpen && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-9 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3 py-1.5 transition-all duration-200 ${
                activeTab === 'players' && !isLoginOpen
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <User
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'players' && !isLoginOpen ? 2.3 : 1.95}
              />
              <span className="absolute top-0 right-0 text-[9.5px] font-mono font-bold text-slate-800 dark:text-slate-100 bg-white/85 dark:bg-slate-800/90 px-1 rounded-full border border-slate-300/80 dark:border-slate-600/80 leading-[14px]">
                {totalPlayersCount}
              </span>
            </span>
            <span className="sr-only">참가자 명단</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('history')}
            aria-label="대진 기록"
            aria-current={activeTab === 'history' && !isLoginOpen ? 'page' : undefined}
            title="대진 기록"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'history' && !isLoginOpen
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'history' && !isLoginOpen && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-9 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3 py-1.5 transition-all duration-200 ${
                activeTab === 'history' && !isLoginOpen
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <History
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'history' && !isLoginOpen ? 2.3 : 1.95}
              />
            </span>
            <span className="sr-only">대진 기록</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundEffects.playRacketHit();
              onMenuOrPageOpen?.();
              onOpenLoginModal?.();
            }}
            aria-label={authUser ? `${authUser.nickname || authUser.displayName} 프로필` : '로그인'}
            title={authUser ? `${authUser.nickname || authUser.displayName} 프로필` : '로그인'}
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              isLoginOpen
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {isLoginOpen && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-9 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            {authUser ? (
              <span
                className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full overflow-hidden flex items-center justify-center transition-all ${
                  isLoginOpen
                    ? 'ring-2 ring-emerald-500 dark:ring-emerald-400 ring-offset-2 ring-offset-white/80 dark:ring-offset-slate-950/80'
                    : 'ring-1 ring-slate-400/70 dark:ring-slate-400/60 hover:ring-slate-500 dark:hover:ring-slate-300'
                }`}
              >
                {authUser.profileImage ? (
                  <img
                    src={authUser.profileImage}
                    alt={authUser.nickname || authUser.displayName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="w-full h-full bg-gradient-to-br from-sky-500 to-indigo-600 text-white text-xs sm:text-sm font-extrabold flex items-center justify-center select-none">
                    {(authUser.nickname || authUser.displayName).slice(0, 1).toUpperCase()}
                  </span>
                )}
              </span>
            ) : (
              <span
                className={`inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-slate-900/90 dark:bg-white/95 hover:bg-slate-900 dark:hover:bg-white active:scale-95 text-white dark:text-slate-950 text-xs sm:text-[13px] font-extrabold leading-none whitespace-nowrap shadow-xs border transition-all ${
                  isLoginOpen
                    ? 'border-emerald-500 dark:border-emerald-400 ring-2 ring-emerald-500/40 dark:ring-emerald-400/60'
                    : 'border-slate-900/90 dark:border-white/90'
                }`}
              >
                로그인
              </span>
            )}
          </button>
        </div>
      </nav>
    </>
  );
};
