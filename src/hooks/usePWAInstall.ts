import { useEffect, useState } from 'react';
import { isInstalledNativeAppWrapper } from '../utils/deviceStorage';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type AppInstallRuntimeType =
  | 'browser'
  | 'pwa_standalone'
  | 'pwa_fullscreen'
  | 'pwa_minimal_ui'
  | 'pwa_wco'
  | 'ios_standalone'
  | 'android_twa'
  | 'android_apk'
  | 'related_app'
  | 'session_installed';

export interface InstalledAppDetectionResult {
  installed: boolean;
  runtimeType: AppInstallRuntimeType;
}

interface RelatedInstalledApp {
  id?: string;
  platform?: string;
  url?: string;
  version?: string;
}

declare global {
  interface Window {
    __deferredPWAInstallPrompt?: BeforeInstallPromptEvent | null;
    __pwaInstalledThisSession?: boolean;
  }
}

const INSTALLED_DISPLAY_MODES: Array<{ query: string; runtimeType: AppInstallRuntimeType }> = [
  { query: '(display-mode: standalone)', runtimeType: 'pwa_standalone' },
  { query: '(display-mode: fullscreen)', runtimeType: 'pwa_fullscreen' },
  { query: '(display-mode: minimal-ui)', runtimeType: 'pwa_minimal_ui' },
  { query: '(display-mode: window-controls-overlay)', runtimeType: 'pwa_wco' },
];

const PWA_INSTALLED_LOCAL_TS_KEY = 'minton_matchmaker_pwa_installed_at_v1';

/**
 * 현재 실행 환경이 이미 앱(PWA 홈 화면 설치, TWA, Android APK 등)으로 설치되어 실행 중인지 동기적으로 정밀 판별
 * - 카카오톡/네이버/인스타그램 인앱 브라우저에서는 오탐(false positive)하지 않도록 엄격하게 구분
 */
export function detectInstalledAppEnvironment(env?: {
  matchMedia?: (query: string) => { matches: boolean };
  navigatorStandalone?: boolean;
  referrer?: string;
  isNativeWrapper?: boolean;
  hasAndroidBridge?: boolean;
  sessionInstalled?: boolean;
}): InstalledAppDetectionResult {
  if (!env && typeof window === 'undefined') {
    return { installed: false, runtimeType: 'browser' };
  }

  const mm =
    env?.matchMedia ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? (q: string) => window.matchMedia(q)
      : undefined);

  const navStandalone =
    env?.navigatorStandalone ??
    (typeof window !== 'undefined' &&
      (window.navigator as unknown as { standalone?: boolean })?.standalone === true);

  const referrer =
    env?.referrer ?? (typeof document !== 'undefined' ? document.referrer || '' : '');

  const hasAndroidBridge =
    env?.hasAndroidBridge ??
    (typeof window !== 'undefined' &&
      Boolean((window as unknown as Record<string, unknown>).AndroidBridge));

  const isNativeWrapper = env?.isNativeWrapper ?? isInstalledNativeAppWrapper();
  const sessionInstalled =
    env?.sessionInstalled ??
    (typeof window !== 'undefined' && window.__pwaInstalledThisSession === true);

  if (hasAndroidBridge) {
    return { installed: true, runtimeType: 'android_apk' };
  }

  if (referrer.startsWith('android-app://')) {
    return { installed: true, runtimeType: 'android_twa' };
  }

  if (isNativeWrapper) {
    return { installed: true, runtimeType: 'android_apk' };
  }

  if (navStandalone) {
    return { installed: true, runtimeType: 'ios_standalone' };
  }

  if (mm) {
    for (const item of INSTALLED_DISPLAY_MODES) {
      try {
        if (mm(item.query)?.matches) {
          return { installed: true, runtimeType: item.runtimeType };
        }
      } catch {
        // ignore unsupported media queries
      }
    }
  }

  if (sessionInstalled) {
    return { installed: true, runtimeType: 'session_installed' };
  }

  return { installed: false, runtimeType: 'browser' };
}

function readStoredInstalledAt(): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PWA_INSTALLED_LOCAL_TS_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeStoredInstalledAt(ts: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(PWA_INSTALLED_LOCAL_TS_KEY, String(ts));
    }
  } catch {
    // ignore
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() => {
    if (typeof window !== 'undefined' && window.__deferredPWAInstallPrompt) {
      return window.__deferredPWAInstallPrompt;
    }
    return null;
  });

  const [detection, setDetection] = useState<InstalledAppDetectionResult>(() =>
    detectInstalledAppEnvironment()
  );
  const [installedAt, setInstalledAt] = useState<number | null>(() => {
    const initial = detectInstalledAppEnvironment();
    const stored = readStoredInstalledAt();
    if (initial.installed) {
      const ts = stored ?? Date.now();
      if (!stored) writeStoredInstalledAt(ts);
      return ts;
    }
    return stored;
  });
  const [isIOS, setIsIOS] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return /iphone|ipad|ipod/.test(window.navigator.userAgent.toLowerCase());
  });
  const [isAndroid, setIsAndroid] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return /android/.test(window.navigator.userAgent.toLowerCase());
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));
    setIsAndroid(/android/.test(ua));

    let active = true;

    const syncEnvironmentState = async () => {
      const syncResult = detectInstalledAppEnvironment();
      if (!active) return;

      if (syncResult.installed) {
        setDetection(syncResult);
        setDeferredPrompt(null);
        const ts = readStoredInstalledAt() ?? Date.now();
        writeStoredInstalledAt(ts);
        setInstalledAt(ts);
        return;
      }

      // Check Chrome/Android getInstalledRelatedApps() API (detects installed PWA/APK even inside browser tab)
      try {
        const navWithRelated = window.navigator as Navigator & {
          getInstalledRelatedApps?: () => Promise<RelatedInstalledApp[]>;
        };
        if (typeof navWithRelated.getInstalledRelatedApps === 'function') {
          const relatedApps = await navWithRelated.getInstalledRelatedApps();
          if (active && Array.isArray(relatedApps) && relatedApps.length > 0) {
            setDetection({ installed: true, runtimeType: 'related_app' });
            setDeferredPrompt(null);
            const ts = readStoredInstalledAt() ?? Date.now();
            writeStoredInstalledAt(ts);
            setInstalledAt(ts);
            return;
          }
        }
      } catch {
        // Ignore in browsers/iframes that restrict getInstalledRelatedApps
      }

      if (active) {
        setDetection(syncResult);
      }
    };

    void syncEnvironmentState();

    // Pick up any prompt captured before React mounted
    if (window.__deferredPWAInstallPrompt) {
      setDeferredPrompt(window.__deferredPWAInstallPrompt);
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      const promptEv = e as BeforeInstallPromptEvent;
      window.__deferredPWAInstallPrompt = promptEv;
      setDeferredPrompt(promptEv);
    };

    const handleAppInstalled = () => {
      const now = Date.now();
      window.__pwaInstalledThisSession = true;
      window.__deferredPWAInstallPrompt = null;
      writeStoredInstalledAt(now);
      setInstalledAt(now);
      setDeferredPrompt(null);
      const next = detectInstalledAppEnvironment();
      setDetection(next.installed ? next : { installed: true, runtimeType: 'session_installed' });
    };

    const handleMediaChange = () => {
      void syncEnvironmentState();
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void syncEnvironmentState();
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    const mediaQueryLists: MediaQueryList[] = [];
    if (typeof window.matchMedia === 'function') {
      for (const item of INSTALLED_DISPLAY_MODES) {
        try {
          const mql = window.matchMedia(item.query);
          mediaQueryLists.push(mql);
          if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', handleMediaChange);
          } else if (typeof mql.addListener === 'function') {
            mql.addListener(handleMediaChange);
          }
        } catch {
          // ignore
        }
      }
    }

    return () => {
      active = false;
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      mediaQueryLists.forEach((mql) => {
        try {
          if (typeof mql.removeEventListener === 'function') {
            mql.removeEventListener('change', handleMediaChange);
          } else if (typeof mql.removeListener === 'function') {
            mql.removeListener(handleMediaChange);
          }
        } catch {
          // ignore
        }
      });
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent = deferredPrompt || (typeof window !== 'undefined' ? window.__deferredPWAInstallPrompt : null);
    if (!promptEvent) return false;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      const now = Date.now();
      window.__pwaInstalledThisSession = true;
      window.__deferredPWAInstallPrompt = null;
      writeStoredInstalledAt(now);
      setInstalledAt(now);
      setDeferredPrompt(null);
      setDetection({ installed: true, runtimeType: 'session_installed' });
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt) && !detection.installed,
    isInstalled: detection.installed,
    runtimeType: detection.runtimeType,
    installedAt,
    isIOS,
    isAndroid,
    install,
  };
}
