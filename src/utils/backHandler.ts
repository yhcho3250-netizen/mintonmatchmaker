import { useEffect, useRef } from 'react';

export type BackPressEventName = 'hardwareBackPress';
export type BackPressHandler = () => boolean | null | undefined;

export interface NativeEventSubscription {
  remove: () => void;
}

const listeners: BackPressHandler[] = [];
let isInitialized = false;
let isHandlingPopState = false;
let isExitingApp = false;
let lastDispatchTimestamp = 0;
let guardSeq = 0;
let pushedGuardDepth = 0;
let hasUserActivatedSentinel = false;

const BACK_GUARD_STATE_KEY = '__mintonBackGuard';
const BACK_GUARD_SEQ_KEY = '__mintonBackGuardSeq';
const BACK_BASE_STATE_KEY = '__mintonBackBase';
const DISPATCH_DEBOUNCE_MS = 80;

function hasActiveUserGesture(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    userActivation?: { isActive?: boolean; hasBeenActive?: boolean };
  };
  return Boolean(nav.userActivation?.isActive);
}

function createGuardState(baseState: unknown): Record<string, unknown> {
  guardSeq += 1;
  if (baseState && typeof baseState === 'object') {
    return {
      ...(baseState as Record<string, unknown>),
      [BACK_GUARD_STATE_KEY]: true,
      [BACK_GUARD_SEQ_KEY]: guardSeq,
    };
  }
  return {
    [BACK_GUARD_STATE_KEY]: true,
    [BACK_GUARD_SEQ_KEY]: guardSeq,
  };
}

function pushHistorySentinel(fromUserGesture: boolean): void {
  if (typeof window === 'undefined' || !window.history || isExitingApp) return;
  try {
    const currentState = window.history.state;
    const isAlreadyGuarded = Boolean(
      currentState &&
        typeof currentState === 'object' &&
        (currentState as Record<string, unknown>)[BACK_GUARD_STATE_KEY] === true
    );

    // If a guard sentinel already exists AND was already created/refreshed with a real user gesture,
    // do not push duplicate entries.
    if (isAlreadyGuarded && (hasUserActivatedSentinel || !fromUserGesture)) {
      return;
    }

    // Mark the base entry once before pushing the first guard entry so we can identify it reliably
    if (!isAlreadyGuarded && pushedGuardDepth === 0) {
      try {
        const baseObj =
          currentState && typeof currentState === 'object'
            ? { ...(currentState as Record<string, unknown>), [BACK_BASE_STATE_KEY]: true }
            : { [BACK_BASE_STATE_KEY]: true };
        window.history.replaceState(baseObj, '', window.location.href);
      } catch {
        // Ignore replaceState restrictions
      }
    }

    const nextState = createGuardState(currentState);
    window.history.pushState(nextState, '', window.location.href);
    pushedGuardDepth += 1;
    if (fromUserGesture || hasActiveUserGesture()) {
      hasUserActivatedSentinel = true;
    }
  } catch {
    // Ignore history API restrictions in sandboxed environments
  }
}

function forcePushHistorySentinel(): void {
  if (typeof window === 'undefined' || !window.history || isExitingApp) return;
  try {
    const nextState = createGuardState(window.history.state);
    window.history.pushState(nextState, '', window.location.href);
    pushedGuardDepth += 1;
    hasUserActivatedSentinel = hasActiveUserGesture();
  } catch {
    // Ignore history API errors
  }
}

/**
 * Dispatches hardwareBackPress to registered listeners in reverse order of registration (LIFO).
 * Returns true if any registered listener handled the back press and returned true.
 */
function dispatchBackPress(): boolean {
  const now = Date.now();
  // Prevent duplicate simultaneous triggers when both native bridge and popstate fire together
  if (now - lastDispatchTimestamp < DISPATCH_DEBOUNCE_MS) {
    return true;
  }
  lastDispatchTimestamp = now;

  // Snapshot and iterate in reverse registration order (LIFO)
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

  pushHistorySentinel(hasActiveUserGesture());

  // Chromium's History Manipulation Intervention skips pushState() entries made without user activation.
  // Refresh the guard sentinel once inside a genuine user gesture after load and after each popstate.
  const handleUserInteraction = (event: Event) => {
    if (isExitingApp) return;
    const target = event.target as HTMLElement | null;
    if (target && typeof target.closest === 'function') {
      if (target.closest('[data-exit-confirm-button="true"]')) {
        return;
      }
    }
    if (!hasUserActivatedSentinel) {
      pushHistorySentinel(true);
    }
  };
  const interactionOpts: AddEventListenerOptions = { capture: true, passive: true };
  window.addEventListener('pointerdown', handleUserInteraction, interactionOpts);
  window.addEventListener('touchstart', handleUserInteraction, interactionOpts);
  window.addEventListener('click', handleUserInteraction, interactionOpts);
  window.addEventListener('keydown', handleUserInteraction, interactionOpts);

  // Browser / Android PWA / Android WebView history popstate listener
  window.addEventListener('popstate', () => {
    if (isExitingApp || isHandlingPopState) return;
    isHandlingPopState = true;
    pushedGuardDepth = Math.max(0, pushedGuardDepth - 1);
    // The user-activated sentinel was consumed by this back press; re-arm on next interaction
    hasUserActivatedSentinel = false;
    try {
      dispatchBackPress();
      if (!isExitingApp) {
        forcePushHistorySentinel();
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

    // If re-adding an existing handler reference, move it to the top of the LIFO stack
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
   * Exits the application on Android APK / WebView / Capacitor / PWA or steps cleanly out of browser history.
   */
  exitApp(): void {
    if (typeof window === 'undefined') return;
    isExitingApp = true;

    try {
      const w = window as unknown as {
        AndroidBridge?: {
          exitApp?: () => void;
          closeApp?: () => void;
          finishActivity?: () => void;
        };
        Capacitor?: {
          Plugins?: {
            App?: {
              exitApp?: () => void;
            };
          };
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
      };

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

      // 2. Capacitor App Plugin
      if (typeof w.Capacitor?.Plugins?.App?.exitApp === 'function') {
        w.Capacitor.Plugins.App.exitApp();
        return;
      }

      // 3. React Native WebView bridge if embedded
      if (typeof w.ReactNativeWebView?.postMessage === 'function') {
        w.ReactNativeWebView.postMessage(JSON.stringify({ type: 'EXIT_APP' }));
      }

      // 4. Median / GoNative native bridge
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

      // 5. Cordova navigator.app.exitApp
      const nav = navigator as unknown as { app?: { exitApp?: () => void } };
      if (typeof nav.app?.exitApp === 'function') {
        nav.app.exitApp();
        return;
      }

      // 6. Standalone PWA / window.close()
      try {
        window.close();
      } catch {
        // Ignore window.close() restrictions
      }

      // 7. Browser / Android PWA history fallback: pop all pushed guard entries plus base entry
      const stepsBack = Math.max(1, pushedGuardDepth + 1);
      pushedGuardDepth = 0;
      hasUserActivatedSentinel = false;

      window.setTimeout(() => {
        try {
          if (window.history && window.history.length > 1) {
            window.history.go(-stepsBack);
          } else {
            window.history?.back();
          }
        } catch {
          try {
            window.history?.back();
          } catch {
            // Ignore
          }
        } finally {
          // If the page remains alive (e.g., direct desktop browser tab with no prior history),
          // re-enable back interception so future back presses continue working cleanly.
          window.setTimeout(() => {
            isExitingApp = false;
            pushHistorySentinel(false);
          }, 700);
        }
      }, 60);
    } catch {
      isExitingApp = false;
    }
  },

  /**
   * Returns current active listener count and guard state (useful for diagnostics/tests).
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
    hasUserActivatedSentinel: boolean;
    isExitingApp: boolean;
  } {
    return {
      listenerCount: listeners.length,
      pushedGuardDepth,
      hasUserActivatedSentinel,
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
