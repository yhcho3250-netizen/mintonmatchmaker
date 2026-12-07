import { useCallback, useEffect, useState } from 'react';
import {
  DEVICE_STORAGE_KEYS,
  setDeviceStorageItem,
  subscribeDeviceStorageHydration,
} from './deviceStorage';

export type AppThemeMode = 'dark' | 'night';

export type SystemBarSurface = 'default' | 'header_hidden' | 'login_fullscreen';

export interface ThemeSystemBarColors {
  mode: AppThemeMode;
  surface: SystemBarSurface;
  statusBarColor: string;
  navigationBarColor: string;
  pageBackgroundColor: string;
  isLightStatusBar: boolean;
  isLightNavigationBar: boolean;
  colorScheme: 'dark' | 'light';
}

export const THEME_STORAGE_KEY = 'minton_matchmaker_theme_v1';
export const THEME_COOKIE_NAME = 'minton_theme';
const THEME_CHANGE_EVENT = 'minton-theme-change';

const DARK_BAR_COLOR = '#020617'; // Harmonious deep slate-950 canvas (blends seamlessly with translucent dark top/bottom bars)
const DARK_PAGE_BG = '#020617'; // Tailwind slate-950
const NIGHT_BAR_COLOR = '#f8fafc'; // Crisp light surface (blends seamlessly with frosted white header & slate-100 canvas)
const NIGHT_PAGE_BG = '#f1f5f9'; // Tailwind slate-100

let activeThemeMode: AppThemeMode | null = null;
let activeSystemBarSurface: SystemBarSurface = 'default';

export interface AndroidSystemInsets {
  top: number;
  bottom: number;
  left?: number;
  right?: number;
  imeBottom?: number;
}

declare global {
  interface Window {
    AndroidBridge?: {
      getPackageName?: () => string;
      getSystemInsetsJson?: () => string;
      openExternal?: (url: string) => void;
      shareText?: (title: string, text: string) => void;
      getSavedThemeMode?: () => string;
      setThemeMode?: (mode: string) => void;
      setSystemBarColors?: (
        statusBarColor: string,
        navigationBarColor: string,
        isLightBars: boolean,
        mode: string
      ) => void;
      exitApp?: () => void;
      closeApp?: () => void;
      finishActivity?: () => void;
      notifyAppReady?: () => void;
    };
    __syncAndroidSystemBars?: () => void;
    __setAndroidSystemInsets?: (
      top: number,
      bottom: number,
      left?: number,
      right?: number,
      imeBottom?: number
    ) => void;
    __onAndroidOrientationChange?: (orientation?: string) => void;
  }
}

function clampInsetPx(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

export function applyAndroidSystemInsets(
  top: number,
  bottom: number,
  left: number = 0,
  right: number = 0,
  imeBottom: number = 0
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const safeTop = clampInsetPx(top);
  const safeBottom = clampInsetPx(bottom);
  const safeLeft = clampInsetPx(left);
  const safeRight = clampInsetPx(right);
  const safeIme = clampInsetPx(imeBottom);

  root.style.setProperty('--android-inset-top', `${safeTop}px`);
  root.style.setProperty('--android-inset-bottom', `${safeBottom}px`);
  root.style.setProperty('--android-inset-left', `${safeLeft}px`);
  root.style.setProperty('--android-inset-right', `${safeRight}px`);
  root.style.setProperty('--android-ime-bottom', `${safeIme}px`);
  root.dataset.androidEdgeToEdge =
    safeTop > 0 || safeBottom > 0 || safeLeft > 0 || safeRight > 0 ? 'true' : 'false';
}

export function pullInitialAndroidSystemInsets(): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.AndroidBridge?.getSystemInsetsJson?.();
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<AndroidSystemInsets>;
    applyAndroidSystemInsets(
      parsed.top ?? 0,
      parsed.bottom ?? 0,
      parsed.left ?? 0,
      parsed.right ?? 0,
      parsed.imeBottom ?? 0
    );
  } catch {
    // Ignore when bridge or JSON is unavailable
  }
}

export function resolveSystemBarColors(
  mode: AppThemeMode,
  surface: SystemBarSurface = 'default'
): ThemeSystemBarColors {
  const isDark = mode === 'dark';

  if (isDark) {
    return {
      mode,
      surface,
      statusBarColor: DARK_BAR_COLOR,
      navigationBarColor: DARK_BAR_COLOR,
      pageBackgroundColor: DARK_PAGE_BG,
      isLightStatusBar: false,
      isLightNavigationBar: false,
      colorScheme: 'dark',
    };
  }

  // Night mode = bright/light UI theme in this app
  const statusBarColor =
    surface === 'header_hidden'
      ? NIGHT_PAGE_BG
      : surface === 'login_fullscreen'
        ? '#ffffff'
        : NIGHT_BAR_COLOR;
  const navigationBarColor =
    surface === 'login_fullscreen' ? '#ffffff' : NIGHT_PAGE_BG;

  return {
    mode,
    surface,
    statusBarColor,
    navigationBarColor,
    pageBackgroundColor: surface === 'login_fullscreen' ? '#ffffff' : NIGHT_PAGE_BG,
    isLightStatusBar: true,
    isLightNavigationBar: true,
    colorScheme: 'light',
  };
}

export interface LaunchSplashThemeColors {
  mode: AppThemeMode;
  backgroundColor: string;
  themeColor: string;
  appleStatusBarStyle: 'black-translucent' | 'default';
  isDark: boolean;
}

export function resolveLaunchSplashThemeColors(mode: AppThemeMode): LaunchSplashThemeColors {
  const isDark = mode === 'dark';
  return {
    mode,
    backgroundColor: isDark ? DARK_PAGE_BG : '#ffffff',
    themeColor: isDark ? DARK_BAR_COLOR : '#ffffff',
    appleStatusBarStyle: isDark ? 'black-translucent' : 'default',
    isDark,
  };
}

export function readThemeCookie(): AppThemeMode | null {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return null;
  try {
    const match = document.cookie.match(/(?:^|;\s*)minton_theme=(night|dark)(?:;|$)/i);
    if (!match) return null;
    return match[1].toLowerCase() === 'night' ? 'night' : 'dark';
  } catch {
    return null;
  }
}

export function writeThemeCookie(mode: AppThemeMode): void {
  if (typeof document === 'undefined') return;
  try {
    const secureAttr =
      typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${THEME_COOKIE_NAME}=${mode}; path=/; max-age=31536000; SameSite=Lax${secureAttr}`;
  } catch {
    // Ignore cookie errors in restricted contexts
  }
}

export function syncManifestThemeLink(mode: AppThemeMode): void {
  if (typeof document === 'undefined' || !document.head) return;
  try {
    const nextHref = `/manifest.webmanifest?theme=${mode}`;
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'manifest';
      document.head.appendChild(link);
    }
    if (link.getAttribute('href') !== nextHref) {
      link.setAttribute('href', nextHref);
    }
  } catch {
    // Ignore DOM errors
  }
}

function isLaunchSplashCurrentlyVisible(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.classList.contains('native-apk-splash')) return false;
  const splashEl = document.getElementById('app-launch-splash');
  if (!splashEl) return false;
  if (splashEl.style.opacity === '0' || splashEl.style.display === 'none') return false;
  return true;
}

export function getStoredThemeMode(): AppThemeMode {
  if (typeof window === 'undefined') return 'dark';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'night' || raw === 'dark') {
      return raw;
    }
  } catch {
    // Ignore storage access errors in private/sandboxed modes
  }
  try {
    const nativeMode = window.AndroidBridge?.getSavedThemeMode?.();
    if (nativeMode === 'night' || nativeMode === 'dark') {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, nativeMode);
      } catch {
        // Ignore storage write errors
      }
      return nativeMode;
    }
  } catch {
    // Ignore native bridge access errors
  }
  const cookieMode = readThemeCookie();
  if (cookieMode) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, cookieMode);
    } catch {
      // Ignore storage write errors
    }
    return cookieMode;
  }
  return 'dark';
}

function updateThemeColorMetaTag(color: string): void {
  if (typeof document === 'undefined') return;
  const existing = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (existing) {
    if (existing.content !== color) {
      existing.content = color;
    }
    return;
  }
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = color;
  document.head.appendChild(meta);
}

function applySystemBarsToEnvironment(colors: ThemeSystemBarColors): void {
  if (typeof document === 'undefined') return;

  const splashVisible = isLaunchSplashCurrentlyVisible();
  const splashColors = resolveLaunchSplashThemeColors(colors.mode);

  const root = document.documentElement;
  root.style.colorScheme = colors.colorScheme;
  root.style.backgroundColor = splashVisible
    ? splashColors.backgroundColor
    : colors.pageBackgroundColor;
  root.style.setProperty('--app-status-bar-color', colors.statusBarColor);
  root.style.setProperty('--app-nav-bar-color', colors.navigationBarColor);
  root.dataset.headerHidden = colors.surface === 'header_hidden' ? 'true' : 'false';

  updateThemeColorMetaTag(splashVisible ? splashColors.themeColor : colors.statusBarColor);

  const appleStatusMeta = document.querySelector<HTMLMetaElement>(
    'meta[name="apple-mobile-web-app-status-bar-style"]'
  );
  if (appleStatusMeta) {
    appleStatusMeta.content = colors.isLightStatusBar ? 'default' : 'black-translucent';
  }

  if (typeof window !== 'undefined') {
    try {
      if (typeof window.AndroidBridge?.setSystemBarColors === 'function') {
        window.AndroidBridge.setSystemBarColors(
          colors.statusBarColor,
          colors.navigationBarColor,
          colors.isLightStatusBar,
          colors.mode
        );
      } else {
        window.AndroidBridge?.setThemeMode?.(colors.mode);
      }
    } catch {
      // Ignore native bridge unavailability on web browsers
    }
  }
}

export function applyThemeModeToDocument(
  mode: AppThemeMode,
  surface: SystemBarSurface = activeSystemBarSurface
): void {
  if (typeof document === 'undefined') return;
  activeThemeMode = mode;
  activeSystemBarSurface = surface;

  const root = document.documentElement;
  const isDark = mode === 'dark';

  root.classList.toggle('dark', isDark);
  root.dataset.theme = mode;

  writeThemeCookie(mode);
  syncManifestThemeLink(mode);

  const splashEl = document.getElementById('app-launch-splash');
  if (splashEl) {
    const splashColors = resolveLaunchSplashThemeColors(mode);
    splashEl.style.backgroundColor = splashColors.backgroundColor;
    splashEl.dataset.theme = mode;
  }

  const colors = resolveSystemBarColors(mode, surface);
  applySystemBarsToEnvironment(colors);
}

export function setSystemBarSurface(surface: SystemBarSurface): void {
  if (activeSystemBarSurface === surface && activeThemeMode !== null) {
    return;
  }
  activeSystemBarSurface = surface;
  const mode = activeThemeMode ?? getStoredThemeMode();
  const colors = resolveSystemBarColors(mode, surface);
  applySystemBarsToEnvironment(colors);
}

const ORIENTATION_CHANGE_EVENT = 'minton-orientation-change';

export function detectViewportOrientation(): 'landscape' | 'portrait' {
  if (typeof window === 'undefined') return 'portrait';
  if (typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(orientation: landscape)').matches) return 'landscape';
      if (window.matchMedia('(orientation: portrait)').matches) return 'portrait';
    } catch {
      // Fallback to innerWidth/innerHeight
    }
  }
  return window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
}

export function notifyAndroidOrientationChange(explicitOrientation?: string): void {
  if (typeof document !== 'undefined') {
    const resolved =
      explicitOrientation === 'landscape' || explicitOrientation === 'portrait'
        ? explicitOrientation
        : detectViewportOrientation();
    document.documentElement.dataset.orientation = resolved;
  }
  pullInitialAndroidSystemInsets();
  const mode = activeThemeMode ?? getStoredThemeMode();
  applyThemeModeToDocument(mode, activeSystemBarSurface);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<'landscape' | 'portrait'>(ORIENTATION_CHANGE_EVENT, {
        detail:
          explicitOrientation === 'landscape' || explicitOrientation === 'portrait'
            ? explicitOrientation
            : detectViewportOrientation(),
      })
    );
  }
}

export function syncCurrentSystemBars(): void {
  pullInitialAndroidSystemInsets();
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.orientation = detectViewportOrientation();
  }
  const mode = activeThemeMode ?? getStoredThemeMode();
  applyThemeModeToDocument(mode, activeSystemBarSurface);
}

if (typeof window !== 'undefined') {
  window.__syncAndroidSystemBars = syncCurrentSystemBars;
  window.__setAndroidSystemInsets = applyAndroidSystemInsets;
  window.__onAndroidOrientationChange = notifyAndroidOrientationChange;
  pullInitialAndroidSystemInsets();
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.orientation = detectViewportOrientation();
  }
  // 클라우드 계정 실시간 동기화 / 기기 내부 저장소 복원 / 백업 복원 시 테마 즉시 전역 반영
  subscribeDeviceStorageHydration((restored) => {
    if (DEVICE_STORAGE_KEYS.THEME_MODE in restored) {
      const next = restored[DEVICE_STORAGE_KEYS.THEME_MODE];
      if (next === 'dark' || next === 'night') {
        persistAndApplyThemeMode(next, { syncToDeviceStorage: false });
      }
    }
  });
}

export function persistAndApplyThemeMode(
  mode: AppThemeMode,
  options?: { syncToDeviceStorage?: boolean }
): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore storage quota / privacy errors
    }
  }
  if (options?.syncToDeviceStorage !== false) {
    setDeviceStorageItem(DEVICE_STORAGE_KEYS.THEME_MODE, mode);
  }
  applyThemeModeToDocument(mode, activeSystemBarSurface);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<AppThemeMode>(THEME_CHANGE_EVENT, { detail: mode }));
  }
}

export function useAppTheme() {
  const [themeMode, setThemeModeState] = useState<AppThemeMode>(() => getStoredThemeMode());

  useEffect(() => {
    applyThemeModeToDocument(themeMode);
  }, [themeMode]);

  useEffect(() => {
    const handleCustomEvent = (e: Event) => {
      const next = (e as CustomEvent<AppThemeMode>).detail;
      if (next === 'dark' || next === 'night') {
        setThemeModeState(next);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && (e.newValue === 'dark' || e.newValue === 'night')) {
        setThemeModeState(e.newValue);
        applyThemeModeToDocument(e.newValue);
      }
    };
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        syncCurrentSystemBars();
      }
    };
    const handleOrientationChange = () => {
      notifyAndroidOrientationChange();
    };

    window.addEventListener(THEME_CHANGE_EVENT, handleCustomEvent);
    window.addEventListener('storage', handleStorage);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('orientationchange', handleOrientationChange);

    const screenOrientation =
      typeof screen !== 'undefined' && screen.orientation ? screen.orientation : null;
    try {
      screenOrientation?.addEventListener?.('change', handleOrientationChange);
    } catch {
      // Ignore unsupported screen.orientation listener
    }

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, handleCustomEvent);
      window.removeEventListener('storage', handleStorage);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('orientationchange', handleOrientationChange);
      try {
        screenOrientation?.removeEventListener?.('change', handleOrientationChange);
      } catch {
        // ignore
      }
    };
  }, []);

  const setThemeMode = useCallback((mode: AppThemeMode) => {
    setThemeModeState(mode);
    persistAndApplyThemeMode(mode);
  }, []);

  const toggleThemeMode = useCallback(() => {
    setThemeMode(themeMode === 'dark' ? 'night' : 'dark');
  }, [themeMode, setThemeMode]);

  return {
    themeMode,
    isDarkMode: themeMode === 'dark',
    setThemeMode,
    toggleThemeMode,
  };
}
