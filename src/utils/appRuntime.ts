import { useEffect, useState } from 'react';
import { isInstalledNativeAppWrapper } from './deviceStorage';

export interface AndroidRuntimeCheckEnv {
  userAgent?: string;
  referrer?: string;
  hasAndroidBridge?: boolean;
  isNativeWrapper?: boolean;
  matchMedia?: (query: string) => { matches: boolean };
}

const STANDALONE_DISPLAY_MODE_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: fullscreen)',
  '(display-mode: minimal-ui)',
  '(display-mode: window-controls-overlay)',
] as const;

/**
 * Returns true when running inside an installed Android App runtime:
 * - Native Android APK WebView (`window.AndroidBridge` / `MintonMatchMakerApp` / TWA `android-app://`)
 * - Installed Android PWA (`Android` UA + standalone/fullscreen/minimal-ui/WCO display mode)
 *
 * Returns false in normal browser tabs (Desktop browsers, Android Chrome browser tab, iOS Safari tab),
 * so browser-only features like the Fullscreen button remain available in browsers.
 */
export function isAndroidAppEnvironment(env?: AndroidRuntimeCheckEnv): boolean {
  if (!env && typeof window === 'undefined') return false;

  const ua =
    env?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const referrer =
    env?.referrer ??
    (typeof document !== 'undefined' ? document.referrer || '' : '');
  const hasAndroidBridge =
    env?.hasAndroidBridge ??
    (typeof window !== 'undefined' &&
      Boolean((window as unknown as Record<string, unknown>).AndroidBridge));
  const isNativeWrapper = env?.isNativeWrapper ?? isInstalledNativeAppWrapper();

  if (hasAndroidBridge) return true;
  if (referrer.startsWith('android-app://')) return true;

  const isAndroidUa = /Android/i.test(ua);
  if (isNativeWrapper && (isAndroidUa || /MintonMatchMakerApp|MinTurnApp/i.test(ua))) {
    return true;
  }

  if (!isAndroidUa) return false;

  const mm =
    env?.matchMedia ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? (q: string) => window.matchMedia(q)
      : undefined);

  if (mm) {
    for (const query of STANDALONE_DISPLAY_MODE_QUERIES) {
      try {
        if (mm(query)?.matches) {
          return true;
        }
      } catch {
        // Ignore unsupported media queries
      }
    }
  }

  return false;
}

/**
 * Fullscreen toggle button is only available in browser environments,
 * and hidden inside Android App (APK / TWA / installed Android PWA) runtimes.
 */
export function canUseBrowserFullscreen(env?: AndroidRuntimeCheckEnv): boolean {
  return !isAndroidAppEnvironment(env);
}

export function useIsAndroidAppEnvironment(): boolean {
  const [isAndroidApp, setIsAndroidApp] = useState<boolean>(() =>
    isAndroidAppEnvironment()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const update = () => {
      setIsAndroidApp(isAndroidAppEnvironment());
    };

    update();

    const mqls: MediaQueryList[] = [];
    if (typeof window.matchMedia === 'function') {
      for (const query of STANDALONE_DISPLAY_MODE_QUERIES) {
        try {
          const mql = window.matchMedia(query);
          mqls.push(mql);
          if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', update);
          } else if (typeof mql.addListener === 'function') {
            mql.addListener(update);
          }
        } catch {
          // ignore
        }
      }
    }

    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);

    return () => {
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
      mqls.forEach((mql) => {
        try {
          if (typeof mql.removeEventListener === 'function') {
            mql.removeEventListener('change', update);
          } else if (typeof mql.removeListener === 'function') {
            mql.removeListener(update);
          }
        } catch {
          // ignore
        }
      });
    };
  }, []);

  return isAndroidApp;
}
