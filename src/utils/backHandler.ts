import { useEffect, useRef } from 'react';

export type BackPressEventName = 'hardwareBackPress';
export type BackPressHandler = () => boolean | null | undefined;

export interface NativeEventSubscription {
  remove: () => void;
}

interface NavigationApiEntry {
  index: number;
  url?: string | null;
  getState?: () => unknown;
}

interface NavigationApiLike {
  entries?: () => NavigationApiEntry[];
  currentEntry?: NavigationApiEntry | null;
}

interface NativeBridgeWindow {
  AndroidBridge?: {
    exitApp?: () => void;
    closeApp?: () => void;
    finishActivity?: () => void;
    finish?: () => void;
  };
  Android?: {
    exitApp?: () => void;
    closeApp?: () => void;
    finish?: () => void;
    close?: () => void;
  };
  AppInterface?: {
    exitApp?: () => void;
    closeApp?: () => void;
  };
  Capacitor?: {
    Plugins?: {
      App?: {
        exitApp?: () => void;
      };
    };
  };
  flutter_inappwebview?: {
    callHandler?: (handlerName: string, ...args: unknown[]) => unknown;
  };
  median?: {
    window?: { close?: () => void };
    app?: { exit?: () => void; close?: () => void };
  };
  gonative?: {
    window?: { close?: () => void };
    app?: { exit?: () => void; close?: () => void };
  };
  ReactNativeWebView?: {
    postMessage?: (msg: string) => void;
  };
  webkit?: {
    messageHandlers?: {
      exitApp?: { postMessage?: (msg: unknown) => void };
    };
  };
  navigation?: NavigationApiLike;
}

const listeners: BackPressHandler[] = [];
let isInitialized = false;
let isHandlingPopState = false;
let isExitingApp = false;
let isExitWindowArmed = false;
let isNativeHistoryUnwoundForExit = false;
let isUnwindingForExitWindow = false;
let lastDispatchTimestamp = 0;
let lastGesturePushTimestamp = 0;
let guardSeq = 0;
let pushedGuardDepth = 0;
let cleanNonSkipEntries = 0;
let nativeExitWindowTimer: number | null = null;
let nativeExitWindowDisarmCallback: (() => void) | null = null;
let unwindResetTimer: number | null = null;
let exitResetTimer: number | null = null;

const BACK_GUARD_STATE_KEY = '__mintonBackGuard';
const BACK_GUARD_SEQ_KEY = '__mintonBackGuardSeq';
const BACK_GUARD_DEPTH_KEY = '__mintonBackDepth';
const BACK_BASE_STATE_KEY = '__mintonBackBase';
const DISPATCH_DEBOUNCE_MS = 80;
const GESTURE_PUSH_THROTTLE_MS = 120;
const UNWIND_FAILSAFE_MS = 500;
const MAX_GUARD_BUFFER = 12;

/**
 * Returns true if ANY native app wrapper bridge capable of exiting the app directly is present
 * (custom Android APK `AndroidBridge`, WebView wrappers, Capacitor, Cordova, Flutter, RN, Median, GoNative, WKWebView).
 */
export function hasNativeExitBridge(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as NativeBridgeWindow;
  if (
    typeof w.AndroidBridge?.exitApp === 'function' ||
    typeof w.AndroidBridge?.closeApp === 'function' ||
    typeof w.AndroidBridge?.finishActivity === 'function' ||
    typeof w.AndroidBridge?.finish === 'function' ||
    Boolean(w.AndroidBridge)
  ) {
    return true;
  }
  if (
    typeof w.Android?.exitApp === 'function' ||
    typeof w.Android?.closeApp === 'function' ||
    typeof w.Android?.finish === 'function' ||
    typeof w.Android?.close === 'function'
  ) {
    return true;
  }
  if (
    typeof w.AppInterface?.exitApp === 'function' ||
    typeof w.AppInterface?.closeApp === 'function'
  ) {
    return true;
  }
  if (typeof w.Capacitor?.Plugins?.App?.exitApp === 'function') {
    return true;
  }
  if (typeof w.flutter_inappwebview?.callHandler === 'function') {
    return true;
  }
  if (typeof w.ReactNativeWebView?.postMessage === 'function') {
    return true;
  }
  if (
    typeof w.median?.app?.exit === 'function' ||
    typeof w.median?.window?.close === 'function' ||
    typeof w.gonative?.app?.exit === 'function' ||
    typeof w.gonative?.window?.close === 'function'
  ) {
    return true;
  }
  if (typeof navigator !== 'undefined') {
    const nav = navigator as unknown as { app?: { exitApp?: () => void } };
    if (typeof nav.app?.exitApp === 'function') {
      return true;
    }
  }
  if (typeof w.webkit?.messageHandlers?.exitApp?.postMessage === 'function') {
    return true;
  }
  return false;
}

function readHistoryGuardDepth(state: unknown): number | null {
  if (!state || typeof state !== 'object') return null;
  const rec = state as Record<string, unknown>;
  const rawDepth = rec[BACK_GUARD_DEPTH_KEY];
  if (typeof rawDepth === 'number' && Number.isFinite(rawDepth) && rawDepth >= 0) {
    return Math.floor(rawDepth);
  }
  if (rec[BACK_BASE_STATE_KEY] === true && rec[BACK_GUARD_STATE_KEY] !== true) {
    return 0;
  }
  return null;
}

function isBaseHistoryState(state: unknown): boolean {
  if (!state || typeof state !== 'object') return false;
  const rec = state as Record<string, unknown>;
  return rec[BACK_BASE_STATE_KEY] === true && rec[BACK_GUARD_STATE_KEY] !== true;
}

function createGuardState(baseState: unknown, nextDepth: number): Record<string, unknown> {
  guardSeq += 1;
  const cleaned: Record<string, unknown> =
    baseState && typeof baseState === 'object'
      ? { ...(baseState as Record<string, unknown>) }
      : {};
  delete cleaned[BACK_BASE_STATE_KEY];
  return {
    ...cleaned,
    [BACK_GUARD_STATE_KEY]: true,
    [BACK_GUARD_SEQ_KEY]: guardSeq,
    [BACK_GUARD_DEPTH_KEY]: nextDepth,
  };
}

function markBaseHistoryEntry(): void {
  if (typeof window === 'undefined' || !window.history || isExitingApp) return;
  try {
    const currentState = window.history.state;
    const rec =
      currentState && typeof currentState === 'object'
        ? (currentState as Record<string, unknown>)
        : null;
    const isGuard = rec?.[BACK_GUARD_STATE_KEY] === true;
    const isMarkedBaseWithDepth =
      rec?.[BACK_BASE_STATE_KEY] === true && rec?.[BACK_GUARD_DEPTH_KEY] === 0;
    if (!isGuard && !isMarkedBaseWithDepth) {
      const baseObj: Record<string, unknown> = rec ? { ...rec } : {};
      baseObj[BACK_BASE_STATE_KEY] = true;
      baseObj[BACK_GUARD_DEPTH_KEY] = 0;
      window.history.replaceState(baseObj, '', window.location.href);
    }
  } catch {
    // Ignore replaceState restrictions
  }
}

function clearUnwindTimer(): void {
  if (typeof window !== 'undefined' && unwindResetTimer !== null) {
    window.clearTimeout(unwindResetTimer);
    unwindResetTimer = null;
  }
  isUnwindingForExitWindow = false;
}

function clearNativeExitWindow(notifyCallback: boolean): void {
  if (typeof window !== 'undefined' && nativeExitWindowTimer !== null) {
    window.clearTimeout(nativeExitWindowTimer);
    nativeExitWindowTimer = null;
  }
  clearUnwindTimer();
  const cb = nativeExitWindowDisarmCallback;
  nativeExitWindowDisarmCallback = null;
  isExitWindowArmed = false;
  isNativeHistoryUnwoundForExit = false;
  if (notifyCallback && cb) {
    try {
      cb();
    } catch {
      // Ignore callback errors
    }
  }
}

/**
 * Syncs `pushedGuardDepth` with the actual depth encoded in `window.history.state` if available.
 */
function syncDepthFromCurrentHistoryState(): number {
  if (typeof window === 'undefined' || !window.history) return pushedGuardDepth;
  try {
    const stateDepth = readHistoryGuardDepth(window.history.state);
    if (stateDepth !== null) {
      pushedGuardDepth = stateDepth;
      cleanNonSkipEntries = Math.min(cleanNonSkipEntries, pushedGuardDepth);
    }
  } catch {
    // Ignore history.state read restrictions
  }
  return pushedGuardDepth;
}

/**
 * Pushes a guard entry during a genuine user gesture (pointerdown / touchstart / click / keydown).
 * Building a bounded buffer of real user-activated entries guarantees that pressing Android Back
 * repeatedly from ANY nested modal or menu page steps cleanly back through modals -> Home -> Exit Toast,
 * even under Chrome's History Manipulation Intervention.
 */
function pushGestureGuardEntry(allowPrewarmSecondEntry: boolean): void {
  if (typeof window === 'undefined' || !window.history || isExitingApp) return;
  if (isUnwindingForExitWindow) return;

  syncDepthFromCurrentHistoryState();
  if (pushedGuardDepth >= MAX_GUARD_BUFFER) return;

  const now = Date.now();
  const isPrewarmClick = allowPrewarmSecondEntry && cleanNonSkipEntries < 2;
  if (!isPrewarmClick && now - lastGesturePushTimestamp < GESTURE_PUSH_THROTTLE_MS) {
    return;
  }

  try {
    if (pushedGuardDepth === 0) {
      markBaseHistoryEntry();
    }
    const nextDepth = pushedGuardDepth + 1;
    const nextState = createGuardState(window.history.state, nextDepth);
    window.history.pushState(nextState, '', window.location.href);
    pushedGuardDepth = nextDepth;
    cleanNonSkipEntries = Math.min(pushedGuardDepth, cleanNonSkipEntries + 1);
    lastGesturePushTimestamp = now;
  } catch {
    // Ignore history API restrictions in sandboxed environments
  }
}

/**
 * Fallback sentinel used when depth is 0 and NOT suppressed by an active browser/PWA exit window.
 * Ensures Samsung Internet, Firefox Android, KakaoTalk/Naver in-app browsers, older APKs,
 * and PWAs intercept Back even before a user tap or after an exit toast expires.
 */
function pushFallbackSentinelAtBottom(): void {
  if (typeof window === 'undefined' || !window.history || isExitingApp) {
    return;
  }
  if (isExitWindowArmed && !hasNativeExitBridge()) {
    return;
  }
  if (isUnwindingForExitWindow) {
    return;
  }
  syncDepthFromCurrentHistoryState();
  if (pushedGuardDepth > 0) {
    return;
  }
  try {
    markBaseHistoryEntry();
    const nextState = createGuardState(window.history.state, 1);
    window.history.pushState(nextState, '', window.location.href);
    pushedGuardDepth = 1;
    cleanNonSkipEntries = 0;
  } catch {
    // Ignore history API errors
  }
}

/**
 * Computes exact, guaranteed in-bounds history steps for unwinding to Base or exiting to an external page.
 */
function resolveSafeHistoryExitPlan(): {
  externalStepsBack: number;
  unwindToBaseSteps: number;
} {
  if (typeof window === 'undefined' || !window.history) {
    return { externalStepsBack: 0, unwindToBaseSteps: 0 };
  }

  // 1. Prefer the Navigation API (Chrome 102+, Edge, Samsung Internet 19+, modern Android WebView)
  try {
    const nav = (window as unknown as NativeBridgeWindow).navigation;
    if (nav && typeof nav.entries === 'function' && nav.currentEntry) {
      const entries = nav.entries();
      const curIdx = nav.currentEntry.index;
      if (Array.isArray(entries) && curIdx > 0) {
        let externalIndex = -1;
        let baseIndex = -1;
        for (let i = curIdx - 1; i >= 0; i -= 1) {
          const st = entries[i]?.getState?.();
          const isGuard = Boolean(
            st && typeof st === 'object' && (st as Record<string, unknown>)[BACK_GUARD_STATE_KEY] === true
          );
          const isBase = Boolean(
            st && typeof st === 'object' && (st as Record<string, unknown>)[BACK_BASE_STATE_KEY] === true
          );
          if (isBase && baseIndex === -1) {
            baseIndex = i;
          }
          if (!isGuard && !isBase) {
            externalIndex = i;
            break;
          }
        }
        if (externalIndex >= 0) {
          const stepsToBase = baseIndex >= 0 ? curIdx - baseIndex : curIdx - externalIndex - 1;
          return {
            externalStepsBack: curIdx - externalIndex,
            unwindToBaseSteps: Math.max(0, stepsToBase),
          };
        }
        return { externalStepsBack: 0, unwindToBaseSteps: curIdx };
      }
      if (curIdx === 0) {
        return { externalStepsBack: 0, unwindToBaseSteps: 0 };
      }
    }
  } catch {
    // Fall back to encoded history.state depth / history.length below
  }

  // 2. Next prefer exact depth encoded inside `window.history.state` (Firefox Android, Safari, older WebView)
  const histLen = Number(window.history.length || 0);
  const maxSafeBack = Math.max(0, histLen - 1);
  const stateDepth = readHistoryGuardDepth(window.history.state);
  const effectiveDepth = stateDepth !== null ? stateDepth : pushedGuardDepth;

  if (histLen > effectiveDepth + 1) {
    return {
      externalStepsBack: Math.min(effectiveDepth + 1, maxSafeBack),
      unwindToBaseSteps: Math.min(effectiveDepth, maxSafeBack),
    };
  }
  return {
    externalStepsBack: 0,
    unwindToBaseSteps: Math.min(effectiveDepth, maxSafeBack),
  };
}

/**
 * Dispatches hardwareBackPress to registered listeners in reverse order of registration (LIFO).
 * Returns true if any registered listener handled the back press and returned true.
 */
function dispatchBackPress(): boolean {
  const now = Date.now();
  if (now - lastDispatchTimestamp < DISPATCH_DEBOUNCE_MS) {
    return true;
  }
  lastDispatchTimestamp = now;

  const snapshot = [...listeners];
  for (let i = snapshot.length - 1; i >= 0; i -= 1) {
    const handler = snapshot[i];
    try {
      const handled = handler();
      if (handled === true) {
        return true;
      }
    } catch (err) {
      console.error('[BackHandler] listener error:', err);
    }
  }
  return false;
}

function ensureInitialized(): void {
  if (isInitialized || typeof window === 'undefined') return;
  isInitialized = true;

  markBaseHistoryEntry();
  syncDepthFromCurrentHistoryState();

  // Push one initial sentinel on boot across ALL runtimes (APK, PWA, Browser) so that
  // Samsung Internet, Firefox Android, KakaoTalk/Naver in-app browsers, older APKs,
  // and PWAs intercept even the very first Back press before any screen tap.
  if (pushedGuardDepth === 0) {
    pushFallbackSentinelAtBottom();
  }

  const handlePrimaryGesture = () => {
    if (isExitingApp) return;
    // In ALL runtimes (APK, PWA, Browser), interacting with the app while the exit toast
    // is visible immediately cancels the double-back exit window and restores guard protection.
    if (isExitWindowArmed) {
      clearNativeExitWindow(true);
    }
    pushGestureGuardEntry(false);
  };

  const handleClickPrewarm = () => {
    if (isExitingApp) return;
    if (isExitWindowArmed) {
      clearNativeExitWindow(true);
    }
    if (cleanNonSkipEntries < 2) {
      pushGestureGuardEntry(true);
    }
  };

  const interactionOpts: AddEventListenerOptions = { capture: true, passive: true };
  window.addEventListener('pointerdown', handlePrimaryGesture, interactionOpts);
  window.addEventListener('touchstart', handlePrimaryGesture, interactionOpts);
  window.addEventListener('keydown', handlePrimaryGesture, interactionOpts);
  window.addEventListener('click', handleClickPrewarm, interactionOpts);

  // Cleanly disarm stale exit toast on background/pagehide and restore sentinel on resume/BFCache
  const handleVisibilityOrShow = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (isExitWindowArmed) {
        clearNativeExitWindow(true);
      }
      return;
    }
    if (!isExitingApp && !isExitWindowArmed) {
      syncDepthFromCurrentHistoryState();
      if (pushedGuardDepth === 0) {
        pushFallbackSentinelAtBottom();
      }
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityOrShow);
  }
  window.addEventListener('pageshow', handleVisibilityOrShow);
  window.addEventListener('pagehide', () => {
    if (isExitWindowArmed) {
      clearNativeExitWindow(true);
    }
  });

  // Browser / Android PWA / Android WebView history popstate listener
  window.addEventListener('popstate', (event: PopStateEvent) => {
    if (isExitingApp || isHandlingPopState) return;

    const landedState = event?.state ?? window.history?.state;

    // Ignore the synthetic popstate produced when unwinding guard entries down to Base
    // for PWA/browser double-back native exit.
    if (isUnwindingForExitWindow) {
      clearUnwindTimer();
      const landedDepth = readHistoryGuardDepth(landedState);
      pushedGuardDepth = landedDepth !== null ? landedDepth : 0;
      cleanNonSkipEntries = 0;
      return;
    }

    isHandlingPopState = true;
    const stateDepth = readHistoryGuardDepth(landedState);
    if (stateDepth !== null) {
      pushedGuardDepth = stateDepth;
    } else if (isBaseHistoryState(landedState)) {
      pushedGuardDepth = 0;
    } else {
      pushedGuardDepth = Math.max(0, pushedGuardDepth - 1);
    }
    cleanNonSkipEntries = Math.min(pushedGuardDepth, Math.max(0, cleanNonSkipEntries - 1));

    try {
      dispatchBackPress();
      // In PWA / Browser (no native exit bridge), do NOT re-push a sentinel while the exit
      // window is armed so pressing Android Back a 2nd time exits immediately via Android OS / browser.
      // In native APK / WebView wrappers that rely on webView.canGoBack(), DO re-push a sentinel
      // so the 2nd press still triggers popstate -> BackHandler.exitApp() -> native bridge exit.
      const shouldSuppressSentinelDuringExitWindow =
        isExitWindowArmed && !hasNativeExitBridge();
      if (!isExitingApp && !shouldSuppressSentinelDuringExitWindow && pushedGuardDepth === 0) {
        pushFallbackSentinelAtBottom();
      }
    } finally {
      isHandlingPopState = false;
    }
  });

  // Cordova / Capacitor / Custom Android WebView 'backbutton' event
  if (typeof document !== 'undefined') {
    document.addEventListener(
      'backbutton',
      (event: Event) => {
        const handled = dispatchBackPress();
        if (handled) {
          event.preventDefault?.();
          event.stopPropagation?.();
        }
      },
      false
    );
  }

  // Expose global bridge callbacks for Android APK MainActivity / Median / GoNative / Custom WebView wrappers
  const w = window as unknown as Record<string, unknown>;
  const bridgeHandler = (): boolean => {
    return dispatchBackPress();
  };
  w.__mintonHandleBackPress = bridgeHandler;
  if (typeof w.onAndroidBackPress !== 'function') {
    w.onAndroidBackPress = bridgeHandler;
  }
}

export const BackHandler = {
  /**
   * Registers a hardwareBackPress listener.
   * Listeners are invoked in reverse order of registration (LIFO).
   */
  addEventListener(
    eventName: BackPressEventName,
    handler: BackPressHandler
  ): NativeEventSubscription {
    if (eventName !== 'hardwareBackPress') {
      return { remove: () => {} };
    }
    ensureInitialized();

    const existingIdx = listeners.indexOf(handler);
    if (existingIdx !== -1) {
      listeners.splice(existingIdx, 1);
    }
    listeners.push(handler);

    return {
      remove: () => {
        BackHandler.removeEventListener(eventName, handler);
      },
    };
  },

  /**
   * Removes a registered hardwareBackPress listener.
   */
  removeEventListener(
    eventName: BackPressEventName,
    handler: BackPressHandler
  ): void {
    if (eventName !== 'hardwareBackPress') return;
    const idx = listeners.lastIndexOf(handler);
    if (idx !== -1) {
      listeners.splice(idx, 1);
    }
  },

  /**
   * Programmatically dispatches a hardwareBackPress event in LIFO order.
   */
  dispatchBackPress(): boolean {
    ensureInitialized();
    return dispatchBackPress();
  },

  /**
   * Arms the double-back-to-exit window after the 1st Back press on the Home screen ("종료하시려면 다시 누르세요").
   * - On ALL runtimes (APK, PWA, Browser): marks `isExitWindowArmed = true` so any tap/click/navigation
   *   immediately cancels the exit toast and resets the window.
   * - On Android PWA / Mobile Browser (no native exit bridge): unwinds any remaining guard entries cleanly
   *   to Base (index 0 for standalone PWA, or Base right above external page) with NO sentinel on top,
   *   so pressing Android Back a 2nd time within `durationMs` IMMEDIATELY exits the PWA/browser natively!
   *   When the `durationMs` window expires WITHOUT a 2nd press, restores a fallback sentinel so the NEXT
   *   Back press shows "종료하시려면 다시 누르세요" again instead of unexpectedly exiting on 1 press.
   * - On Native Android APK (`hasNativeExitBridge() === true`): keeps back interception active so the
   *   2nd Back press calls `BackHandler.exitApp()` -> `AndroidBridge.exitApp()` cleanly on both old and new APKs.
   */
  armNativeBackExitWindow(durationMs: number = 2200, onExpiredOrCancelled?: () => void): void {
    if (typeof window === 'undefined' || isExitingApp) return;
    clearNativeExitWindow(false);

    nativeExitWindowDisarmCallback = onExpiredOrCancelled ?? null;
    isExitWindowArmed = true;

    const nativeBridge = hasNativeExitBridge();
    if (!nativeBridge) {
      isNativeHistoryUnwoundForExit = true;
      const plan = resolveSafeHistoryExitPlan();
      if (plan.unwindToBaseSteps > 0) {
        isUnwindingForExitWindow = true;
        pushedGuardDepth = 0;
        cleanNonSkipEntries = 0;
        try {
          window.history.go(-plan.unwindToBaseSteps);
        } catch {
          isUnwindingForExitWindow = false;
        }
        // Generous failsafe in case popstate was synchronous or suppressed by environment
        unwindResetTimer = window.setTimeout(() => {
          unwindResetTimer = null;
          isUnwindingForExitWindow = false;
        }, UNWIND_FAILSAFE_MS);
      } else {
        pushedGuardDepth = 0;
        cleanNonSkipEntries = 0;
      }
    }

    nativeExitWindowTimer = window.setTimeout(() => {
      const wasUnwoundForBrowserOrPwa = isNativeHistoryUnwoundForExit && !hasNativeExitBridge();
      clearNativeExitWindow(true);
      // Restore guard sentinel after the 2.2s window expires without a 2nd Back press,
      // so a subsequent single Back press re-shows the exit toast rather than exiting immediately.
      if (wasUnwoundForBrowserOrPwa && !isExitingApp) {
        syncDepthFromCurrentHistoryState();
        if (pushedGuardDepth === 0) {
          pushFallbackSentinelAtBottom();
        }
      }
    }, durationMs);
  },

  /**
   * Cancels any active double-back-to-exit window (e.g. when user navigates to another tab or opens a modal).
   * Restores a guard sentinel if the browser/PWA was unwound to Base.
   */
  disarmNativeBackExitWindow(): void {
    const wasUnwound = isNativeHistoryUnwoundForExit && !hasNativeExitBridge();
    clearNativeExitWindow(false);
    if (wasUnwound && !isExitingApp) {
      syncDepthFromCurrentHistoryState();
      if (pushedGuardDepth === 0) {
        pushFallbackSentinelAtBottom();
      }
    }
  },

  /**
   * Immediately exits the application on Android APK, WebView wrappers, Capacitor, Cordova, PWA, or browser.
   */
  exitApp(): void {
    if (typeof window === 'undefined') return;
    clearNativeExitWindow(false);
    if (exitResetTimer !== null) {
      window.clearTimeout(exitResetTimer);
      exitResetTimer = null;
    }
    isExitingApp = true;

    try {
      const w = window as unknown as NativeBridgeWindow;

      // 1. Custom Android APK WebView Bridge (MainActivity.AndroidAppBridge)
      if (typeof w.AndroidBridge?.exitApp === 'function') {
        w.AndroidBridge.exitApp();
        return;
      }
      if (typeof w.AndroidBridge?.closeApp === 'function') {
        w.AndroidBridge.closeApp();
        return;
      }
      if (typeof w.AndroidBridge?.finishActivity === 'function') {
        w.AndroidBridge.finishActivity();
        return;
      }
      if (typeof w.AndroidBridge?.finish === 'function') {
        w.AndroidBridge.finish();
        return;
      }

      // 2. Common third-party Android WebView wrapper bridges
      if (typeof w.Android?.exitApp === 'function') {
        w.Android.exitApp();
        return;
      }
      if (typeof w.Android?.closeApp === 'function') {
        w.Android.closeApp();
        return;
      }
      if (typeof w.Android?.finish === 'function') {
        w.Android.finish();
        return;
      }
      if (typeof w.Android?.close === 'function') {
        w.Android.close();
        return;
      }
      if (typeof w.AppInterface?.exitApp === 'function') {
        w.AppInterface.exitApp();
        return;
      }
      if (typeof w.AppInterface?.closeApp === 'function') {
        w.AppInterface.closeApp();
        return;
      }

      // 3. Capacitor / Flutter / React Native / Median / GoNative / Cordova / iOS WKWebView
      if (typeof w.Capacitor?.Plugins?.App?.exitApp === 'function') {
        w.Capacitor.Plugins.App.exitApp();
        return;
      }
      if (typeof w.flutter_inappwebview?.callHandler === 'function') {
        w.flutter_inappwebview.callHandler('exitApp');
        return;
      }
      if (typeof w.ReactNativeWebView?.postMessage === 'function') {
        w.ReactNativeWebView.postMessage(JSON.stringify({ type: 'EXIT_APP' }));
        return;
      }
      if (typeof w.median?.app?.exit === 'function') {
        w.median.app.exit();
        return;
      }
      if (typeof w.median?.window?.close === 'function') {
        w.median.window.close();
        return;
      }
      if (typeof w.gonative?.app?.exit === 'function') {
        w.gonative.app.exit();
        return;
      }
      if (typeof w.gonative?.window?.close === 'function') {
        w.gonative.window.close();
        return;
      }
      const nav = navigator as unknown as { app?: { exitApp?: () => void } };
      if (typeof nav.app?.exitApp === 'function') {
        nav.app.exitApp();
        return;
      }
      if (typeof w.webkit?.messageHandlers?.exitApp?.postMessage === 'function') {
        w.webkit.messageHandlers.exitApp.postMessage({ action: 'exitApp' });
        return;
      }

      // 4. Browser / PWA fallback (when 2nd press reached JS instead of native OS exit)
      const exitPlan = resolveSafeHistoryExitPlan();
      pushedGuardDepth = 0;
      cleanNonSkipEntries = 0;

      try {
        window.close();
      } catch {
        // Ignore
      }
      if (exitPlan.externalStepsBack > 0) {
        try {
          window.history.go(-exitPlan.externalStepsBack);
        } catch {
          // Ignore
        }
      } else if (exitPlan.unwindToBaseSteps > 0) {
        try {
          window.history.go(-exitPlan.unwindToBaseSteps);
        } catch {
          // Ignore
        }
      }

      exitResetTimer = window.setTimeout(() => {
        exitResetTimer = null;
        isExitingApp = false;
        // If the browser blocked window.close() and no external page existed, re-arm sentinel
        // so subsequent Back presses stay consistent instead of leaving depth at 0.
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
          syncDepthFromCurrentHistoryState();
          if (pushedGuardDepth === 0) {
            pushFallbackSentinelAtBottom();
          }
        }
      }, 500);
    } catch {
      isExitingApp = false;
    }
  },

  /**
   * Returns current active listener count (useful for diagnostics/tests).
   */
  getListenerCount(): number {
    return listeners.length;
  },

  /**
   * Internal state snapshot for automated verification tests.
   */
  getDiagnostics(): {
    listenerCount: number;
    pushedGuardDepth: number;
    cleanNonSkipEntries: number;
    isNativeExitWindowArmed: boolean;
    isNativeHistoryUnwoundForExit: boolean;
    isUnwindingForExitWindow: boolean;
    hasNativeExitBridge: boolean;
    isExitingApp: boolean;
  } {
    return {
      listenerCount: listeners.length,
      pushedGuardDepth,
      cleanNonSkipEntries,
      isNativeExitWindowArmed: isExitWindowArmed,
      isNativeHistoryUnwoundForExit,
      isUnwindingForExitWindow,
      hasNativeExitBridge: hasNativeExitBridge(),
      isExitingApp,
    };
  },
};

/**
 * React hook that registers a hardwareBackPress handler while `enabled` is true.
 * Because hooks in child modals/overlays become enabled after parent views mount,
 * their handlers are automatically placed at the top of the LIFO stack and run first.
 */
export function useBackHandler(
  handler: BackPressHandler,
  enabled: boolean = true
): void {
  const handlerRef = useRef<BackPressHandler>(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      return handlerRef.current();
    });
    return () => {
      subscription.remove();
    };
  }, [enabled]);
}
