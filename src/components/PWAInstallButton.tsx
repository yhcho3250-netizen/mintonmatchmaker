import React, { useEffect, useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { soundEffects } from '../utils/audio';
import { useBackHandler } from '../utils/backHandler';

interface PWAInstallGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  isIOS: boolean;
  isAndroid: boolean;
}

export const PWAInstallGuideModal: React.FC<PWAInstallGuideModalProps> = ({
  isOpen,
  onClose,
  isIOS,
  isAndroid,
}) => {
  useBackHandler(() => {
    if (!isOpen) return false;
    onClose();
    return true;
  }, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      data-court-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label="앱 설치 방법"
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px] animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 shadow-2xl text-slate-900 dark:text-slate-100 space-y-4 animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-700 dark:text-sky-300 shrink-0">
              <Smartphone className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
              {isIOS
                ? '아이폰 / 아이패드 앱 설치'
                : isAndroid
                ? 'Android 앱 설치 방법'
                : 'MintonMatchMaker 앱 설치 방법'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isIOS ? (
          <ol className="text-xs text-slate-700 dark:text-slate-300 space-y-2 leading-relaxed list-decimal list-inside">
            <li>
              Safari 하단의 <strong className="text-slate-900 dark:text-white">공유(↑)</strong> 버튼을 누릅니다.
            </li>
            <li>
              아래로 내려 <strong className="text-slate-900 dark:text-white">홈 화면에 추가</strong>를 선택합니다.
            </li>
            <li>
              우측 상단 <strong className="text-slate-900 dark:text-white">추가</strong>를 누르면 일반 앱처럼
              실행됩니다.
            </li>
          </ol>
        ) : isAndroid ? (
          <div className="text-xs text-slate-700 dark:text-slate-300 space-y-2.5 leading-relaxed">
            <ol className="space-y-2 list-decimal list-inside">
              <li>
                브라우저 메뉴(<strong className="text-slate-900 dark:text-white">⋮</strong> 또는{' '}
                <strong className="text-slate-900 dark:text-white">≡</strong>)를 누릅니다.
              </li>
              <li>
                <strong className="text-slate-900 dark:text-white">앱 설치</strong> 또는{' '}
                <strong className="text-slate-900 dark:text-white">홈 화면에 추가</strong>를 선택합니다.
              </li>
            </ol>
            <p className="text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
              설치된 Android 앱은 주소창 없이 전체화면으로 실행되며 Google 로그인도 앱 안에서
              바로 완료됩니다.
            </p>
          </div>
        ) : (
          <ol className="text-xs text-slate-700 dark:text-slate-300 space-y-2 leading-relaxed list-decimal list-inside">
            <li>
              브라우저 주소창 오른쪽의 <strong className="text-slate-900 dark:text-white">앱 설치(⊕)</strong> 아이콘 또는 브라우저 메뉴(<strong className="text-slate-900 dark:text-white">⋮</strong>)를 누릅니다.
            </li>
            <li>
              <strong className="text-slate-900 dark:text-white">MintonMatchMaker 설치</strong> 또는{' '}
              <strong className="text-slate-900 dark:text-white">홈 화면에 추가</strong>를 선택하면 앱으로 바로 실행할 수 있습니다.
            </li>
          </ol>
        )}

        <button
          type="button"
          onClick={() => {
            soundEffects.playRacketHit();
            onClose();
          }}
          className="w-full min-h-[44px] py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] text-slate-950 text-xs font-extrabold cursor-pointer transition-all"
        >
          확인
        </button>
      </div>
    </div>
  );
};

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  // Hide when already running as an installed standalone PWA or inside an Android APK
  if (isInstalled) {
    return null;
  }

  // Native 1-tap install prompt (Android Chrome, Samsung Internet, Naver Whale, Desktop Chromium)
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          soundEffects.playRacketHit();
          void install();
        }}
        title="휴대폰에 MintonMatchMaker 앱 설치하기"
        aria-label="앱 설치"
        className="px-2 sm:px-2.5 py-1.5 sm:py-2 text-xs font-bold rounded-lg border bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 border-sky-400/40 transition-all flex items-center justify-center gap-1 cursor-pointer shrink-0 min-h-[36px] sm:min-h-[40px] active:scale-95"
      >
        <Download className="w-3.5 h-3.5 text-sky-700 dark:text-sky-300 shrink-0" />
        <span className="sm:hidden text-[11px]">앱</span>
        <span className="hidden sm:inline">앱 설치</span>
      </button>
    );
  }

  // Fallback install instructions for mobile browsers (iOS Safari or Android browser without prompt event yet)
  if (isIOS || isAndroid) {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            soundEffects.playRacketHit();
            setShowGuideModal(true);
          }}
          title="홈 화면에 앱 설치 방법 보기"
          aria-label="앱 설치 안내"
          className="px-2 sm:px-2.5 py-1.5 sm:py-2 text-xs font-bold rounded-lg border bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 border-sky-400/40 transition-all flex items-center justify-center gap-1 cursor-pointer shrink-0 min-h-[36px] sm:min-h-[40px] active:scale-95"
        >
          <Smartphone className="w-3.5 h-3.5 text-sky-700 dark:text-sky-300 shrink-0" />
          <span className="sm:hidden text-[11px]">앱</span>
          <span className="hidden sm:inline">앱 설치</span>
        </button>

        <PWAInstallGuideModal
          isOpen={showGuideModal}
          onClose={() => setShowGuideModal(false)}
          isIOS={isIOS}
          isAndroid={isAndroid}
        />
      </>
    );
  }

  return null;
};
