import React, { useState, useEffect, useCallback } from 'react';
import QRCode from 'qrcode';
import { QrCode, X, Copy, Check, RefreshCw, Eye, AlertCircle } from 'lucide-react';
import { soundEffects } from '../utils/audio';
import {
  fetchOrCreateLiveShareCode,
  rotateLiveShareCode,
  getStoredAuthUser,
} from '../utils/authStorage';
import { setCachedOrganizerShareCode } from '../utils/liveAnnouncementSync';
import { LiveBoardView } from './LiveBoardView';
import { useBackHandler } from '../utils/backHandler';

interface QrLiveShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  meetupName: string;
  onForceSync: () => Promise<unknown> | void;
}

export const QrLiveShareModal: React.FC<QrLiveShareModalProps> = ({
  isOpen,
  onClose,
  meetupName,
  onForceSync,
}) => {
  const [shareCode, setShareCode] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [showRotateConfirm, setShowRotateConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  const shareUrl =
    shareCode && typeof window !== 'undefined'
      ? `${window.location.origin}/?live=${encodeURIComponent(shareCode)}`
      : '';

  const generateQrImage = useCallback(async (url: string) => {
    try {
      const dataUrl = await QRCode.toDataURL(url, {
        width: 320,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0f172a',
          light: '#ffffff',
        },
      });
      setQrDataUrl(dataUrl);
    } catch {
      setErrorMsg('QR 코드 이미지를 생성하지 못했습니다.');
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setShowRotateConfirm(false);
      setCopied(false);
      setShowPreview(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setErrorMsg(null);

    const init = async () => {
      try {
        await onForceSync();
      } catch {
        // ignore sync error
      }
      const res = await fetchOrCreateLiveShareCode();
      if (cancelled) return;
      if (res.success && res.shareCode) {
        const currentUser = getStoredAuthUser();
        if (currentUser?.id) {
          setCachedOrganizerShareCode(currentUser.id, res.shareCode);
        }
        setShareCode(res.shareCode);
        const url = `${window.location.origin}/?live=${encodeURIComponent(res.shareCode)}`;
        await generateQrImage(url);
      } else {
        setErrorMsg(res.message || 'QR 코드를 불러오지 못했습니다.');
      }
      if (!cancelled) setIsLoading(false);
    };

    void init();
    return () => {
      cancelled = true;
    };
  }, [isOpen, onForceSync, generateQrImage]);

  useBackHandler(() => {
    if (!isOpen) return false;
    if (showPreview) {
      setShowPreview(false);
      return true;
    }
    if (showRotateConfirm) {
      setShowRotateConfirm(false);
      return true;
    }
    onClose();
    return true;
  }, isOpen);

  useEffect(() => {
    if (!isOpen || showPreview) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showRotateConfirm) {
          setShowRotateConfirm(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, showPreview, showRotateConfirm, onClose]);

  if (!isOpen) return null;

  if (showPreview && shareCode) {
    return (
      <LiveBoardView
        shareCode={shareCode}
        isPreview
        onClosePreview={() => {
          soundEffects.playRacketHit();
          setShowPreview(false);
        }}
      />
    );
  }

  const handleCopyUrl = async () => {
    if (!shareUrl) return;
    soundEffects.playRacketHit();
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = shareUrl;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      } catch {
        // ignore
      }
      document.body.removeChild(textarea);
    }
  };

  const handleConfirmRotate = async () => {
    if (isRotating) return;
    soundEffects.playRacketHit();
    setIsRotating(true);
    setErrorMsg(null);
    try {
      const res = await rotateLiveShareCode();
      if (res.success && res.shareCode) {
        const currentUser = getStoredAuthUser();
        if (currentUser?.id) {
          setCachedOrganizerShareCode(currentUser.id, res.shareCode);
        }
        setShareCode(res.shareCode);
        const nextUrl = `${window.location.origin}/?live=${encodeURIComponent(res.shareCode)}`;
        await generateQrImage(nextUrl);
        setShowRotateConfirm(false);
        soundEffects.playWhistle();
      } else {
        setErrorMsg(res.message || 'QR 코드 재발급에 실패했습니다.');
      }
    } finally {
      setIsRotating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label="실시간 현황 QR 코드"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-300/90 dark:border-slate-700/90 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
              <QrCode className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-black text-slate-900 dark:text-white truncate">회원 실시간 현황 QR 코드</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{meetupName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              soundEffects.playRacketHit();
              onClose();
            }}
            aria-label="닫기"
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 text-center">
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            회원들이 휴대폰 카메라로 QR 코드를 스캔하면
            <br />
            <span className="text-emerald-700 dark:text-emerald-300 font-bold">
              코트현황 · 게임목록 · 참가자명단 · 대진기록
            </span>
            을
            <br />
            실시간 <span className="text-slate-900 dark:text-white font-bold">열람 전용</span>으로 확인할 수 있습니다.
          </p>

          {errorMsg ? (
            <div className="p-4 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-center justify-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          ) : isLoading || !qrDataUrl ? (
            <div className="w-56 h-56 mx-auto rounded-2xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center gap-2">
              <div className="w-7 h-7 border-2 border-emerald-600 dark:border-emerald-400 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs text-slate-600 dark:text-slate-400 font-semibold">QR 코드 생성 중...</span>
            </div>
          ) : (
            <div className="inline-block p-3.5 rounded-2xl bg-white shadow-xl shadow-slate-900/10 dark:shadow-black/40 border-2 border-emerald-400/50">
              <img
                src={qrDataUrl}
                alt="실시간 현황 QR 코드"
                className="w-52 h-52 sm:w-56 sm:h-56 object-contain select-none"
              />
            </div>
          )}

          {/* Share URL & Actions */}
          {shareUrl && (
            <div className="space-y-2.5 pt-1">
              <div className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate select-all">
                {shareUrl}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="h-10 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>링크 복사됨</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>링크 복사</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    soundEffects.playRacketHit();
                    void onForceSync();
                    setShowPreview(true);
                  }}
                  className="h-10 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  <Eye className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                  <span>회원 화면 보기</span>
                </button>
              </div>

              {!showRotateConfirm ? (
                <button
                  type="button"
                  onClick={() => {
                    soundEffects.playRacketHit();
                    setShowRotateConfirm(true);
                  }}
                  className="w-full py-2 rounded-xl text-[11.5px] font-bold text-slate-500 dark:text-slate-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-slate-200/70 dark:hover:bg-slate-800/70 flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>QR 코드 재발급 (기존 링크 만료)</span>
                </button>
              ) : (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2">
                  <p className="text-[11px] text-amber-800 dark:text-amber-200 font-semibold leading-snug">
                    새 QR 코드를 발급하면 기존 링크로 접속한 회원 화면은 만료됩니다. 재발급할까요?
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowRotateConfirm(false)}
                      className="flex-1 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold cursor-pointer"
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      disabled={isRotating}
                      onClick={() => void handleConfirmRotate()}
                      className="flex-1 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 text-xs font-black cursor-pointer"
                    >
                      {isRotating ? '발급 중...' : '재발급 확인'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
