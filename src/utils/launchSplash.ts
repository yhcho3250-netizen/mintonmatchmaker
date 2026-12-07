import { syncCurrentSystemBars } from './themeStorage';

export const APP_LAUNCH_SPLASH_IMAGE_URL = '/assets/aistudio/MMM_loding_727adbc1.png';

const SPLASH_ELEMENT_ID = 'app-launch-splash';

let hasDismissed = false;

declare global {
  interface Window {
    __appLaunchSplashShownAt?: number;
  }
}

export function isAndroidStandaloneOrApkRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const hasAndroidBridge = Boolean(window.AndroidBridge);
  const isIosStandalone =
    typeof navigator !== 'undefined' &&
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const isStandalone =
    (typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches)) ||
    isIosStandalone ||
    (typeof document !== 'undefined' && document.referrer.startsWith('android-app://'));
  return hasAndroidBridge || isStandalone;
}

export function isStandalonePwaRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  if (Boolean(window.AndroidBridge)) return false;
  const isIosStandalone =
    typeof navigator !== 'undefined' &&
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const isStandalone =
    (typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches)) ||
    isIosStandalone ||
    (typeof document !== 'undefined' && document.referrer.startsWith('android-app://'));
  return isStandalone;
}

/**
 * Dismisses the initial pre-paint launch splash screen smoothly after the app mounts.
 * - Native Android APK: delegates fade-out solely to AndroidBridge.notifyAppReady()
 *   and removes the HTML splash immediately so only one unified loading screen is ever shown.
 * - Installed PWA (standalone/fullscreen): Android/iOS OS already displayed the launch frame
 *   before first paint, so dismiss immediately after the first rendered app frame (0ms extra hold)
 *   to eliminate the "app icon -> second loading screen" double-splash effect.
 * - Mobile/Desktop Browser: holds the loading screen briefly (180ms) for a crisp, flicker-free handoff.
 */
export function dismissAppLaunchSplash(options?: { minDisplayMs?: number }): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (hasDismissed) return;
  hasDismissed = true;

  const hasNativeSplashBridge = typeof window.AndroidBridge?.notifyAppReady === 'function';
  if (hasNativeSplashBridge) {
    try {
      window.AndroidBridge?.notifyAppReady?.();
    } catch {
      // Ignore native bridge errors
    }
  }

  const splashEl = document.getElementById(SPLASH_ELEMENT_ID);
  if (!splashEl) {
    syncCurrentSystemBars();
    return;
  }

  // When native APK overlay is already displaying the exact same loading screen,
  // remove the HTML overlay immediately so only one unified crossfade occurs.
  if (hasNativeSplashBridge) {
    splashEl.remove();
    syncCurrentSystemBars();
    return;
  }

  const isPwaStandalone = isStandalonePwaRuntime();
  const fadeDurationMs = isPwaStandalone ? 180 : 200;

  const removeNow = () => {
    const el = document.getElementById(SPLASH_ELEMENT_ID);
    if (!el) {
      syncCurrentSystemBars();
      return;
    }
    el.style.pointerEvents = 'none';
    el.style.transition = `opacity ${fadeDurationMs}ms ease-out`;
    el.style.opacity = '0';
    syncCurrentSystemBars();
    window.setTimeout(() => {
      el.remove();
      syncCurrentSystemBars();
    }, fadeDurationMs + 20);
  };

  const shownAt = window.__appLaunchSplashShownAt ?? Date.now();
  // In standalone PWA, OS launch splash already bridged boot time -> 0ms extra artificial hold
  // so the user never sees a prolonged second splash screen after the OS launch screen.
  const defaultMinMs = isPwaStandalone ? 0 : 180;
  const minDisplayMs = options?.minDisplayMs ?? defaultMinMs;
  const elapsed = Math.max(0, Date.now() - shownAt);
  const remaining = Math.max(0, minDisplayMs - elapsed);

  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (remaining > 0) {
        window.setTimeout(removeNow, remaining);
      } else {
        removeNow();
      }
    });
  });
}
