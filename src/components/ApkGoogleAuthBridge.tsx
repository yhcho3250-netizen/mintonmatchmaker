import React, { useEffect, useState } from 'react';
import { GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { AlertCircle, CheckCircle2, Smartphone } from 'lucide-react';
import { auth, googleAuthProvider, prewarmFirebaseAuthPopupResolver } from '../lib/firebase';
import { setSystemBarSurface, useAppTheme } from '../utils/themeStorage';

interface ApkGoogleAuthBridgeProps {
  sessionId: string;
}

const GoogleGIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5 shrink-0' }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.4v3.09A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.39 14.33a7.21 7.21 0 0 1 0-4.66V6.58H1.4a12 12 0 0 0 0 10.84l3.99-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.69 1.4 6.58l3.99 3.09A7.16 7.16 0 0 1 12 4.75z"
    />
  </svg>
);

export const ApkGoogleAuthBridge: React.FC<ApkGoogleAuthBridgeProps> = ({ sessionId }) => {
  const [status, setStatus] = useState<'ready' | 'authenticating' | 'completed' | 'error'>('ready');
  const [isCancelling, setIsCancelling] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedEmail, setSelectedEmail] = useState<string>('');

  useAppTheme();

  useEffect(() => {
    setSystemBarSurface('login_fullscreen');
    void prewarmFirebaseAuthPopupResolver();
    return () => {
      setSystemBarSurface('default');
    };
  }, []);

  const tryCloseMedianInAppWindow = (): boolean => {
    try {
      const w = window as unknown as {
        median?: { window?: { close?: () => void } };
        gonative?: { window?: { close?: () => void } };
      };
      if (typeof w?.median?.window?.close === 'function') {
        w.median.window.close();
        return true;
      }
      if (typeof w?.gonative?.window?.close === 'function') {
        w.gonative.window.close();
        return true;
      }
    } catch {
      // fallback below
    }
    return false;
  };

  const handleStartGoogleChoose = async () => {
    if (status === 'authenticating' || isCancelling) return;
    setStatus('authenticating');
    setErrorMessage(null);

    try {
      await prewarmFirebaseAuthPopupResolver();
      googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, googleAuthProvider);
      const oauthCred = GoogleAuthProvider.credentialFromResult(result);
      const tokenResponse = (result as unknown as {
        _tokenResponse?: { oauthIdToken?: string; oauthAccessToken?: string };
      })?._tokenResponse;

      const idToken = oauthCred?.idToken || tokenResponse?.oauthIdToken || '';
      const accessToken = oauthCred?.accessToken || tokenResponse?.oauthAccessToken || '';

      if (!idToken && !accessToken) {
        setStatus('error');
        setErrorMessage('Google 인증 토큰을 가져오지 못했습니다. 다시 시도해주세요.');
        return;
      }

      setSelectedEmail(result.user?.email || '');

      const completeRes = await fetch(
        `/api/apk-auth/complete/${encodeURIComponent(sessionId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken, accessToken }),
        }
      );

      const completeData = (await completeRes.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
      };

      // Clean up temporary Firebase Auth session in this external browser bridge tab
      void signOut(auth).catch(() => {});

      if (!completeRes.ok || !completeData.success) {
        setStatus('error');
        setErrorMessage(
          completeData.message || '앱으로 인증 정보를 전달하지 못했습니다. 앱에서 다시 시도해주세요.'
        );
        return;
      }

      setStatus('completed');
      // Only auto-close when inside Median/GoNative in-app window; in external Chrome,
      // avoid blind window.close() which could reveal an unrelated background tab (e.g. QR live board).
      setTimeout(() => {
        tryCloseMedianInAppWindow();
      }, 600);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setStatus('ready');
        return;
      }
      setStatus('error');
      setErrorMessage('Google 계정 선택 중 오류가 발생했습니다. 아래 버튼을 다시 눌러주세요.');
    }
  };

  const handleReturnToAppMain = () => {
    if (tryCloseMedianInAppWindow()) return;
    window.location.replace(`${window.location.origin}/`);
  };

  const handleCancelAndReturn = async () => {
    if (isCancelling) return;
    setIsCancelling(true);
    try {
      try {
        localStorage.removeItem('minton_matchmaker_pending_apk_auth_v1');
      } catch {
        // ignore storage errors
      }
      await fetch(`/api/apk-auth/cancel/${encodeURIComponent(sessionId)}`, {
        method: 'POST',
        keepalive: true,
      });
    } catch {
      // ignore network error on cancel
    }

    // If opened inside Median/GoNative in-app window, close it to return directly to APK LoginModal
    if (tryCloseMedianInAppWindow()) {
      return;
    }

    // In external Chrome / mobile / desktop browsers, never call window.close(),
    // because closing this tab would reveal whatever unrelated tab was behind it (such as a QR live board tab).
    // Instead, replace the current page directly with the app's Login screen.
    window.location.replace(`${window.location.origin}/?return_login=1`);
  };

  return (
    <div className="min-h-screen pt-safe pb-safe bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center px-5 py-8 transition-colors duration-200">
      <div className="w-full max-w-[380px] flex flex-col items-center text-center">
        <div className="mb-8 flex items-center justify-center">
          <img
            src="/assets/aistudio/MMM_main_LOGO_d6a85694.png"
            alt="MintonMatchMaker"
            referrerPolicy="no-referrer"
            className="w-[156px] h-auto object-contain select-none"
          />
        </div>

        {status === 'completed' ? (
          <div className="w-full rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 p-6 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-7 h-7" />
            </div>
            <h1 className="text-[19px] font-bold text-slate-900 dark:text-white">Google 인증이 완료되었습니다!</h1>
            {selectedEmail && (
              <p className="text-[13px] font-semibold text-emerald-800 dark:text-emerald-300">{selectedEmail}</p>
            )}
            <p className="text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
              이제 실행 중인 <strong>MintonMatchMaker 앱(APK)</strong> 화면으로 돌아가시면 자동으로
              로그인이 완료됩니다.
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={handleReturnToAppMain}
                className="w-full h-[48px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] text-white text-[15px] font-semibold flex items-center justify-center gap-2 shadow-sm cursor-pointer"
              >
                <Smartphone className="w-4 h-4" />
                <span>앱 화면으로 이동</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full space-y-5">
            <div>
              <h1 className="text-[20px] font-bold text-slate-900 dark:text-white">앱 Google 계정 인증</h1>
              <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                아래 버튼을 눌러 로그인할 Google 계정을 선택하면
                <br />
                MintonMatchMaker 앱에 즉시 연결됩니다.
              </p>
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-[13px] font-medium flex items-center gap-2 text-left"
              >
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <button
              type="button"
              disabled={status === 'authenticating' || isCancelling}
              onClick={handleStartGoogleChoose}
              className="w-full h-[52px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] active:scale-[0.99] disabled:opacity-60 text-white text-[15px] font-semibold flex items-center justify-center gap-2.5 shadow-sm transition-all cursor-pointer"
            >
              <span className="w-6 h-6 rounded-full bg-white flex items-center justify-center shrink-0">
                <GoogleGIcon className="w-4 h-4" />
              </span>
              <span>
                {status === 'authenticating' ? 'Google 계정 선택 중...' : 'Google 계정 선택하기'}
              </span>
            </button>

            <button
              type="button"
              disabled={isCancelling}
              onClick={() => void handleCancelAndReturn()}
              className="w-full h-[44px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-600 dark:text-slate-300 text-[14px] font-semibold transition-all cursor-pointer"
            >
              {isCancelling ? '로그인 화면으로 돌아가는 중...' : '취소하고 앱으로 돌아가기'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
