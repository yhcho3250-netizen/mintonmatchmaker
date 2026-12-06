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

/**
 * Dismisses the initial pre-paint launch splash screen smoothly after the app mounts.
 * - Inside the native Android APK, delegates fade-out to AndroidBridge.notifyAppReady()
 *   and removes the HTML splash immediately to prevent a double splash.
 * - In Android PWA / web browsers, waits for a brief visual settle window then fades out smoothly.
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
  if (!splashEl) return;

  const removeNow = () => {
    const el = document.getElementById(SPLASH_ELEMENT_ID);
    if (!el) return;
    el.style.pointerEvents = 'none';
    el.style.opacity = '0';
    window.setTimeout(() => {
      el.remove();
    }, 280);
  };

  // When native APK overlay is already displaying the exact same splash image,
  // clear the HTML overlay immediately so only one unified crossfade occurs.
  if (hasNativeSplashBridge) {
    splashEl.remove();
    return;
  }

  const shownAt = window.__appLaunchSplashShownAt ?? Date.now();
  const defaultMinMs = isAndroidStandaloneOrApkRuntime() ? 550 : 220;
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
