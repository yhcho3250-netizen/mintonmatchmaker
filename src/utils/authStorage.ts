import {
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth, googleAuthProvider, prewarmFirebaseAuthPopupResolver } from '../lib/firebase';
import { syncServerClockFromResponse } from './serverClock';
import { isMedianOrAndroidWebView, openUrlInExternalSystemBrowser } from './deviceStorage';
import {
  clearFirestoreSyncCache,
  deleteFirestoreAdminUser,
  ensureFirestoreUserSession,
  exportFirestoreFullAdminDb,
  fetchFirestoreAdminUserDetail,
  fetchFirestoreAdminUsers,
  fetchFirestoreLiveBoard,
  fetchFirestoreUserCloudData,
  fetchOrCreateFirestoreLiveShareCode,
  getExistingFirestoreUserSession,
  isFirebaseBootstrapAdmin,
  isFirebaseSessionActive,
  isFirestoreQuotaExceeded,
  isQuotaExceededError,
  markFirestoreQuotaExceeded,
  pushFirestoreUserCloudData,
  refreshFirestoreUserProfile,
  resetFirestoreQuotaCooldown,
  restoreFirestoreFullAdminDb,
  rotateFirestoreLiveShareCode,
  subscribeFirestoreAdminUsers,
  subscribeFirestoreLiveBoard,
  subscribeFirestoreUserStream,
  updateFirestoreAccountProfile,
  updateFirestoreAdminUser,
  updateFirestoreAdminUserMasterMembers,
  updateFirestoreAppInstallStatus,
} from './firestoreDb';

export { isFirestoreQuotaExceeded, resetFirestoreQuotaCooldown };

export function canAccessFirebaseAdminDb(): boolean {
  return isFirebaseBootstrapAdmin();
}

export type MemberAgeGroup = '10대' | '20대' | '30대' | '40대' | '50대' | '60대 이상';

export type AccountApprovalStatus = 'pending' | 'approved' | 'rejected';

export const PENDING_APPROVAL_ALERT_MESSAGE = '관리자의 승인후 이용 가능 합니다.';
export const REJECTED_APPROVAL_MESSAGE =
  '가입 승인이 거부된 계정입니다. 관리자에게 문의해주세요.';

export function isAccountApproved(user: AuthUser | null | undefined): boolean {
  if (!user) return false;
  return user.approvalStatus !== 'pending' && user.approvalStatus !== 'rejected';
}

export interface AuthUser {
  id: string;
  identifier: string;
  username?: string;
  email?: string;
  displayName: string;
  nickname?: string;
  profileImage?: string;
  role?: 'admin' | 'user';
  accountType?: 'google' | 'local';
  approvalStatus?: AccountApprovalStatus;
  approvalReviewedAt?: number;
  gender?: 'M' | 'F';
  ageGroup?: string;
  birthDate?: string;
  birthYear?: number;
  introRegion?: string;
  introClub?: string;
  introJoinSource?: string;
  introMessage?: string;
  emailVerified?: boolean;
  autoLoginEnabled?: boolean;
  mustChangePassword?: boolean;
  termsAgreedAt?: number;
  privacyAgreedAt?: number;
  termsVersion?: string;
  profileStats?: {
    masterMemberCount: number;
    workoutDateCount: number;
    playerCount: number;
  };
  appInstallStatus?: {
    installed: boolean;
    runtimeType: string;
    installedAt?: number;
  };
  googleUid?: string;
  googleEmail?: string;
  googleLinkedAt?: number;
  createdAt: number;
}

export function isLocalAccountId(userId: string | undefined | null): boolean {
  return typeof userId === 'string' && userId.startsWith('local_');
}

export function hasRegisteredGoogleAccount(user: AuthUser | null | undefined): boolean {
  if (!user) return false;
  if (user.accountType !== 'local' && !isLocalAccountId(user.id)) return true;
  return Boolean(user.googleUid || user.googleEmail);
}

// Kept strictly in JS memory (never written to localStorage/sessionStorage).
// Reload persistence is provided by the server's HttpOnly session cookie.
let inMemoryNativeToken: string | null = null;

function buildNativeAuthHeaders(includeJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (inMemoryNativeToken) {
    headers.Authorization = `Bearer ${inMemoryNativeToken}`;
  }
  return headers;
}

async function getFirebaseAdminAuthHeaders(
  includeJsonContentType = false
): Promise<Record<string, string> | null> {
  const cur = auth.currentUser;
  if (!cur || !isFirebaseBootstrapAdmin()) return null;
  try {
    const idToken = await cur.getIdToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
    };
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  } catch {
    return null;
  }
}

export async function buildAuthenticatedApiHeaders(
  includeJsonContentType = false,
  forceRefresh = false
): Promise<Record<string, string> | null> {
  const user = getStoredAuthUser();
  if (!user?.id) return null;

  if (isLocalAccountId(user.id)) {
    return buildNativeAuthHeaders(includeJsonContentType);
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  const cur = auth.currentUser;
  if (!cur || cur.uid !== user.id) return null;

  try {
    const idToken = await cur.getIdToken(forceRefresh);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  } catch {
    return null;
  }
}

const AUTH_USER_STORAGE_KEY = 'minton_matchmaker_auth_user_v1';
const AUTH_TOKEN_STORAGE_KEY = 'minton_matchmaker_auth_token_v1';
const LEGACY_ADMIN_USER_SESSION_KEY = 'minton_matchmaker_admin_user_session_v1';
const LEGACY_ADMIN_TOKEN_SESSION_KEY = 'minton_matchmaker_admin_token_session_v1';
const LEGACY_LOCAL_ACCOUNTS_STORAGE_KEY = 'minton_matchmaker_local_accounts_v1';
const ACTIVE_LOGIN_DIRTY_FLAG_KEY = 'minton_matchmaker_active_login_dirty_v1';
const ACTIVE_LOGIN_TABS_KEY = 'minton_matchmaker_active_login_tabs_v1';
const ACTIVE_TAB_TTL_MS = 12_000;
const SESSION_UNLOAD_MARKER_KEY = 'minton_matchmaker_session_unload_ts_v1';
const USER_CLOUD_CACHE_PREFIX = 'minton_matchmaker_user_cloud_cache_v1_';
const USER_PROFILE_IMAGE_CACHE_PREFIX = 'minton_matchmaker_profile_img_v1_';
const SYNC_BROADCAST_CHANNEL_NAME = 'minton_matchmaker_confirmed_sync_v1';
const PENDING_APK_AUTH_SESSION_KEY = 'minton_matchmaker_pending_apk_auth_v1';
const PENDING_APK_AUTH_TTL_MS = 10 * 60 * 1000;
// Non-sensitive UI preference & active auto-login hint flags ONLY (never stores tokens or passwords)
const AUTO_LOGIN_PREF_KEY = 'minton_matchmaker_auto_login_pref_v1';
const AUTO_LOGIN_ACTIVE_KEY = 'minton_matchmaker_auto_login_active_v1';

export function getAutoLoginPreference(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(AUTO_LOGIN_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setAutoLoginPreference(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (enabled) {
      localStorage.setItem(AUTO_LOGIN_PREF_KEY, 'true');
    } else {
      localStorage.removeItem(AUTO_LOGIN_PREF_KEY);
    }
  } catch {
    // ignore
  }
}

export function isAutoLoginActive(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(AUTO_LOGIN_ACTIVE_KEY) === 'true';
  } catch {
    return false;
  }
}

function setAutoLoginActive(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (enabled) {
      localStorage.setItem(AUTO_LOGIN_ACTIVE_KEY, 'true');
    } else {
      localStorage.removeItem(AUTO_LOGIN_ACTIVE_KEY);
    }
  } catch {
    // ignore
  }
}

interface PendingApkAuthMeta {
  sessionId: string;
  bridgeUrl: string;
  displayName?: string;
  profileImage?: string;
  autoLogin?: boolean;
  intent?: 'login' | 'link_only';
  createdAt: number;
}

function readPendingApkAuthMeta(): PendingApkAuthMeta | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PENDING_APK_AUTH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingApkAuthMeta;
    if (
      parsed &&
      typeof parsed.sessionId === 'string' &&
      parsed.sessionId &&
      typeof parsed.createdAt === 'number' &&
      Date.now() - parsed.createdAt < PENDING_APK_AUTH_TTL_MS
    ) {
      return parsed;
    }
    localStorage.removeItem(PENDING_APK_AUTH_SESSION_KEY);
  } catch {
    // ignore
  }
  return null;
}

function writePendingApkAuthMeta(meta: PendingApkAuthMeta | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!meta) {
      localStorage.removeItem(PENDING_APK_AUTH_SESSION_KEY);
    } else {
      localStorage.setItem(PENDING_APK_AUTH_SESSION_KEY, JSON.stringify(meta));
    }
  } catch {
    // ignore
  }
}

let inMemoryAuthUser: AuthUser | null = null;
let hasBootedAuthSession = false;

export const CLIENT_SYNC_ID = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

interface ConfirmedBroadcastMessage {
  type: 'sync' | 'delta' | 'profile';
  userId: string;
  clientId: string;
  version?: number;
  updatedAt: number;
  profileUpdatedAt?: number;
  data?: Record<string, string>;
  patch?: Record<string, string>;
  deletedKeys?: string[];
  user?: AuthUser;
}

let sharedBroadcastChannel: BroadcastChannel | null = null;

function getSyncBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedBroadcastChannel;
}

function postConfirmedSyncBroadcast(msg: ConfirmedBroadcastMessage): void {
  const ch = getSyncBroadcastChannel();
  if (!ch) return;
  try {
    ch.postMessage(msg);
  } catch {
    // ignore closed or unsupported channel
  }
}

function readActiveAuthTabsMap(): Record<string, number> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(ACTIVE_LOGIN_TABS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const now = Date.now();
    const cleaned: Record<string, number> = {};
    for (const [tabId, ts] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof ts === 'number' && Number.isFinite(ts) && now - ts <= ACTIVE_TAB_TTL_MS) {
        cleaned[tabId] = ts;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function writeActiveAuthTabsMap(map: Record<string, number>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(ACTIVE_LOGIN_TABS_KEY);
    } else {
      localStorage.setItem(ACTIVE_LOGIN_TABS_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

export function refreshActiveAuthTabHeartbeat(): void {
  try {
    if (!sessionStorage.getItem(AUTH_USER_STORAGE_KEY)) return;
    const map = readActiveAuthTabsMap();
    map[CLIENT_SYNC_ID] = Date.now();
    writeActiveAuthTabsMap(map);
  } catch {
    // ignore
  }
}

export function unregisterActiveAuthTab(): void {
  try {
    const map = readActiveAuthTabsMap();
    if (CLIENT_SYNC_ID in map) {
      delete map[CLIENT_SYNC_ID];
      writeActiveAuthTabsMap(map);
    }
  } catch {
    // ignore
  }
}

export function hasOtherActiveAuthTabs(): boolean {
  const map = readActiveAuthTabsMap();
  return Object.keys(map).some((tabId) => tabId !== CLIENT_SYNC_ID);
}

function getNavigationType(): string {
  try {
    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const entries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      if (entries && entries.length > 0 && typeof entries[0].type === 'string') {
        return entries[0].type;
      }
    }
  } catch {
    // ignore
  }
  return 'navigate';
}

function readCachedUserProfileImage(userId: string): string | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const val = localStorage.getItem(`${USER_PROFILE_IMAGE_CACHE_PREFIX}${userId}`);
    return val && val.startsWith('data:image/') ? val : undefined;
  } catch {
    return undefined;
  }
}

function writeCachedUserProfileImage(userId: string, profileImage: string | undefined): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const key = `${USER_PROFILE_IMAGE_CACHE_PREFIX}${userId}`;
    if (profileImage && profileImage.startsWith('data:image/')) {
      localStorage.setItem(key, profileImage);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore quota errors
  }
}

interface CachedUserCloudEnvelope {
  updatedAt: number;
  data: Record<string, string>;
  hasUnsyncedChanges?: boolean;
}

function getUserCloudCacheKey(userId: string): string {
  return `${USER_CLOUD_CACHE_PREFIX}${userId}`;
}

function readLocalUserCloudCache(userId: string): CachedUserCloudEnvelope | null {
  try {
    const raw = localStorage.getItem(getUserCloudCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.data && typeof parsed.data === 'object') {
      return {
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        data: parsed.data as Record<string, string>,
        hasUnsyncedChanges: Boolean(parsed.hasUnsyncedChanges),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function writeLocalUserCloudCache(
  userId: string,
  data: Record<string, string>,
  updatedAt: number,
  hasUnsyncedChanges = false
): void {
  try {
    localStorage.setItem(
      getUserCloudCacheKey(userId),
      JSON.stringify({ updatedAt, data, hasUnsyncedChanges })
    );
  } catch {
    // ignore quota errors
  }
}

function clearLegacyAdminAndLocalKeys(): void {
  try {
    sessionStorage.removeItem(LEGACY_ADMIN_USER_SESSION_KEY);
    sessionStorage.removeItem(LEGACY_ADMIN_TOKEN_SESSION_KEY);
    localStorage.removeItem(LEGACY_LOCAL_ACCOUNTS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getStoredAuthUser(): AuthUser | null {
  if (inMemoryAuthUser) {
    if (!isAccountApproved(inMemoryAuthUser)) {
      inMemoryAuthUser = null;
      return null;
    }
    return inMemoryAuthUser;
  }
  try {
    const raw = sessionStorage.getItem(AUTH_USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.id === 'string' &&
      typeof parsed.identifier === 'string' &&
      parsed.role !== 'admin' &&
      parsed.approvalStatus !== 'pending' &&
      parsed.approvalStatus !== 'rejected'
    ) {
      const hydratedUser: AuthUser = {
        ...(parsed as AuthUser),
        role: 'user',
        profileImage:
          (parsed as AuthUser).profileImage || readCachedUserProfileImage(parsed.id),
      };
      inMemoryAuthUser = hydratedUser;
      return hydratedUser;
    }
  } catch {
    // ignore
  }
  return null;
}

export function persistAuthSession(user: AuthUser): void {
  if (!isAccountApproved(user)) {
    clearAuthSession();
    return;
  }
  clearLegacyAdminAndLocalKeys();
  writePendingApkAuthMeta(null);
  const normalizedUser: AuthUser = {
    ...user,
    role: 'user',
  };
  inMemoryAuthUser = normalizedUser;

  writeCachedUserProfileImage(normalizedUser.id, normalizedUser.profileImage);

  try {
    sessionStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(normalizedUser));
  } catch {
    try {
      const compactUser: AuthUser = {
        id: normalizedUser.id,
        identifier: normalizedUser.identifier,
        username: normalizedUser.username,
        email: normalizedUser.email,
        displayName: normalizedUser.displayName,
        nickname: normalizedUser.nickname,
        role: 'user',
        accountType: normalizedUser.accountType,
        approvalStatus: normalizedUser.approvalStatus,
        approvalReviewedAt: normalizedUser.approvalReviewedAt,
        gender: normalizedUser.gender,
        ageGroup: normalizedUser.ageGroup,
        birthDate: normalizedUser.birthDate,
        birthYear: normalizedUser.birthYear,
        introRegion: normalizedUser.introRegion,
        introClub: normalizedUser.introClub,
        introJoinSource: normalizedUser.introJoinSource,
        introMessage: normalizedUser.introMessage,
        emailVerified: normalizedUser.emailVerified,
        autoLoginEnabled: normalizedUser.autoLoginEnabled,
        mustChangePassword: normalizedUser.mustChangePassword,
        termsAgreedAt: normalizedUser.termsAgreedAt,
        privacyAgreedAt: normalizedUser.privacyAgreedAt,
        termsVersion: normalizedUser.termsVersion,
        googleUid: normalizedUser.googleUid,
        googleEmail: normalizedUser.googleEmail,
        googleLinkedAt: normalizedUser.googleLinkedAt,
        createdAt: normalizedUser.createdAt,
      };
      sessionStorage.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(compactUser));
    } catch {
      // inMemoryAuthUser keeps session alive
    }
  }

  try {
    sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_UNLOAD_MARKER_KEY);
    localStorage.removeItem(AUTH_USER_STORAGE_KEY);
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    localStorage.setItem(ACTIVE_LOGIN_DIRTY_FLAG_KEY, 'true');
    refreshActiveAuthTabHeartbeat();
  } catch {
    // ignore
  }
}

export function markAuthSessionUnloading(): void {
  try {
    if (inMemoryAuthUser || sessionStorage.getItem(AUTH_USER_STORAGE_KEY)) {
      sessionStorage.setItem(SESSION_UNLOAD_MARKER_KEY, String(Date.now()));
    }
    unregisterActiveAuthTab();
  } catch {
    // ignore
  }
}

export function clearSessionUnloadMarker(): void {
  try {
    sessionStorage.removeItem(SESSION_UNLOAD_MARKER_KEY);
  } catch {
    // ignore
  }
}

export function clearAuthSession(): void {
  const wasLocal = isLocalAccountId(inMemoryAuthUser?.id);
  const logoutHeaders = buildNativeAuthHeaders(false);
  inMemoryAuthUser = null;
  inMemoryNativeToken = null;
  lastSyncedAppInstallKey = null;
  clearFirestoreSyncCache();
  clearLegacyAdminAndLocalKeys();
  writePendingApkAuthMeta(null);
  setAutoLoginActive(false);
  try {
    sessionStorage.removeItem(AUTH_USER_STORAGE_KEY);
    sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_UNLOAD_MARKER_KEY);
    unregisterActiveAuthTab();
    localStorage.removeItem(AUTH_USER_STORAGE_KEY);
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    if (!hasOtherActiveAuthTabs()) {
      localStorage.removeItem(ACTIVE_LOGIN_DIRTY_FLAG_KEY);
    }
    if ((wasLocal || typeof document !== 'undefined') && typeof fetch === 'function') {
      void fetch('/api/auth/logout', {
        method: 'POST',
        headers: logoutHeaders,
        credentials: 'same-origin',
      }).catch(() => {});
    }
    void signOut(auth).catch(() => {});
  } catch {
    // ignore
  }
}

export function initializeAuthSessionOnAppBoot(
  onTerminatedLoggedInSession?: (ctx: { otherTabsActive: boolean }) => void
): AuthUser | null {
  if (hasBootedAuthSession) {
    return getStoredAuthUser();
  }
  hasBootedAuthSession = true;
  clearLegacyAdminAndLocalKeys();

  try {
    const isApkBridgeTab =
      typeof window !== 'undefined' &&
      Boolean(new URLSearchParams(window.location.search).get('apk_google_auth'));
    if (isApkBridgeTab) {
      return null;
    }

    const pendingApkMeta = readPendingApkAuthMeta();
    const hasPendingExternalAuth = Boolean(pendingApkMeta);
    const autoLoginActive = isAutoLoginActive();
    const navType = getNavigationType();
    let hadTerminatedLoginSession = false;

    const legacyUser = localStorage.getItem(AUTH_USER_STORAGE_KEY);
    const legacyToken = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (legacyUser || legacyToken) {
      hadTerminatedLoginSession = true;
      localStorage.removeItem(AUTH_USER_STORAGE_KEY);
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }

    const unloadMarker = sessionStorage.getItem(SESSION_UNLOAD_MARKER_KEY);
    sessionStorage.removeItem(SESSION_UNLOAD_MARKER_KEY);
    if (unloadMarker && navType !== 'reload' && !hasPendingExternalAuth && !autoLoginActive) {
      hadTerminatedLoginSession = true;
      clearAuthSession();
    }

    const activeUser = getStoredAuthUser();
    if (activeUser) {
      refreshActiveAuthTabHeartbeat();
      return activeUser;
    }

    // When auto-login is active, defer cleanup and Firebase sign-out to
    // restoreAutoLoginSessionOnBoot() so the server HttpOnly cookie or Firebase session
    // can be verified and restored cleanly without wiping local data prematurely.
    if (autoLoginActive && !hasPendingExternalAuth) {
      return null;
    }

    // Fresh app launch without an active tab session (and no in-progress external browser auth):
    // ensure Firebase Auth is signed out so Google never silently auto-logs in.
    if (!hasPendingExternalAuth) {
      void signOut(auth).catch(() => {});
    }

    const otherTabsActive = hasOtherActiveAuthTabs();
    if (otherTabsActive) {
      onTerminatedLoggedInSession?.({ otherTabsActive: true });
      return null;
    }

    if (localStorage.getItem(ACTIVE_LOGIN_DIRTY_FLAG_KEY) === 'true' && !hasPendingExternalAuth) {
      hadTerminatedLoginSession = true;
      localStorage.removeItem(ACTIVE_LOGIN_DIRTY_FLAG_KEY);
    }

    if (hadTerminatedLoginSession && !hasPendingExternalAuth) {
      onTerminatedLoggedInSession?.({ otherTabsActive: false });
    }
  } catch {
    // ignore storage errors
  }

  return null;
}

/**
 * Restores a previously approved Auto-Login session on fresh app launch.
 * Native accounts rely exclusively on the server-issued HttpOnly session cookie
 * (validated via GET /api/native/me?autoLoginCheck=1); Google accounts rely on
 * Firebase Auth's persisted credential. No auth tokens are ever read from localStorage.
 */
export async function restoreAutoLoginSessionOnBoot(
  onRestored: (user: AuthUser) => void,
  onNotRestored?: (ctx: { otherTabsActive: boolean; hadDirtyFlag: boolean }) => void
): Promise<AuthUser | null> {
  if (typeof window === 'undefined') return null;
  if (new URLSearchParams(window.location.search).get('apk_google_auth')) return null;
  if (getStoredAuthUser()) return getStoredAuthUser();
  if (readPendingApkAuthMeta()) return null;
  if (!isAutoLoginActive()) return null;

  // 1) Try native server-side HttpOnly auto-login cookie first
  try {
    const res = await fetch('/api/native/me?autoLoginCheck=1', {
      method: 'GET',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        token?: string;
        autoLogin?: boolean;
        user?: AuthUser;
      };
      if (data.success && data.autoLogin && data.user && isAccountApproved(data.user)) {
        inMemoryNativeToken = typeof data.token === 'string' ? data.token : null;
        const normalizedUser: AuthUser = {
          ...data.user,
          accountType: 'local',
          role: 'user',
          autoLoginEnabled: true,
        };
        persistAuthSession(normalizedUser);
        onRestored(normalizedUser);
        return normalizedUser;
      }
    }
  } catch {
    // ignore and fall through to Firebase check
  }

  // 2) Try Firebase Google persisted session if the user enabled auto-login with Google
  try {
    await auth.authStateReady();
    if (auth.currentUser) {
      const user = await getExistingFirestoreUserSession(auth.currentUser);
      if (user && isAccountApproved(user)) {
        const restoredGoogleUser: AuthUser = {
          ...user,
          autoLoginEnabled: true,
        };
        persistAuthSession(restoredGoogleUser);
        onRestored(restoredGoogleUser);
        return restoredGoogleUser;
      }
      await signOut(auth).catch(() => {});
    }
  } catch {
    // ignore
  }

  // 3) Neither session could be restored -> clean up stale auto-login state cleanly
  setAutoLoginActive(false);
  void signOut(auth).catch(() => {});
  const otherTabsActive = hasOtherActiveAuthTabs();
  let hadDirtyFlag = false;
  try {
    if (!otherTabsActive && localStorage.getItem(ACTIVE_LOGIN_DIRTY_FLAG_KEY) === 'true') {
      hadDirtyFlag = true;
      localStorage.removeItem(ACTIVE_LOGIN_DIRTY_FLAG_KEY);
    }
  } catch {
    // ignore
  }
  onNotRestored?.({ otherTabsActive, hadDirtyFlag });
  return null;
}

export function __resetAuthBootGuardForTest(): void {
  hasBootedAuthSession = false;
}

export interface ApkExternalAuthWaitInfo {
  sessionId: string;
  bridgeUrl: string;
}

export interface GoogleAuthFlowOptions {
  displayName?: string;
  profileImage?: string;
  autoLogin?: boolean;
  forceExternalBrowser?: boolean;
  intent?: 'login' | 'link_only';
  onWaitingExternalBrowser?: (info: ApkExternalAuthWaitInfo) => void;
}

export interface GoogleAuthFlowResult {
  success: boolean;
  user?: AuthUser;
  pendingApproval?: boolean;
  approvalStatus?: AccountApprovalStatus;
  notRegistered?: boolean;
  firebaseIdToken?: string;
  googleUid?: string;
  googleEmail?: string;
  message?: string;
  cancelled?: boolean;
}

let activeApkAuthCancelFn: (() => void) | null = null;

export function cancelActiveApkExternalGoogleAuth(): void {
  writePendingApkAuthMeta(null);
  if (activeApkAuthCancelFn) {
    const fn = activeApkAuthCancelFn;
    activeApkAuthCancelFn = null;
    fn();
  }
}

export function reopenApkExternalBrowserAuth(bridgeUrl: string): void {
  openUrlInExternalSystemBrowser(bridgeUrl);
}

async function completeGoogleEasyLogin(
  fbUser: FirebaseUser,
  options?: { autoLogin?: boolean }
): Promise<GoogleAuthFlowResult> {
  const autoLogin = Boolean(options?.autoLogin);

  // 1) Check if this Google account is linked to a native member account in DB
  try {
    const firebaseIdToken = await fbUser.getIdToken();
    const res = await fetch('/api/auth/google-login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ firebaseIdToken, autoLogin }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      matched?: boolean;
      token?: string;
      autoLogin?: boolean;
      pendingApproval?: boolean;
      approvalStatus?: AccountApprovalStatus;
      user?: AuthUser;
      message?: string;
    };

    if (data.matched) {
      await signOut(auth).catch(() => {});
      if (res.ok && data.success && data.user && isAccountApproved(data.user)) {
        inMemoryNativeToken = typeof data.token === 'string' ? data.token : null;
        const isAuto = Boolean(data.autoLogin ?? autoLogin);
        setAutoLoginActive(isAuto);
        const normalizedUser: AuthUser = {
          ...data.user,
          accountType: 'local',
          role: 'user',
          autoLoginEnabled: isAuto,
        };
        persistAuthSession(normalizedUser);
        return { success: true, user: normalizedUser };
      }

      clearAuthSession();
      const isPending = Boolean(data.pendingApproval || data.approvalStatus === 'pending');
      return {
        success: false,
        pendingApproval: isPending,
        approvalStatus: data.approvalStatus,
        message:
          data.message ||
          (isPending ? PENDING_APPROVAL_ALERT_MESSAGE : REJECTED_APPROVAL_MESSAGE),
      };
    }
  } catch {
    // Fall through to Firestore user lookup if server check is transiently unavailable
  }

  // 2) Check existing Firestore Google member record (do NOT auto-create for unregistered accounts)
  let existingUser: AuthUser | null = null;
  try {
    existingUser = await getExistingFirestoreUserSession(fbUser);
  } catch {
    await signOut(auth).catch(() => {});
    return {
      success: false,
      message: '회원 정보를 확인하지 못했습니다. 네트워크 연결 후 다시 시도해주세요.',
    };
  }

  if (!existingUser) {
    await signOut(auth).catch(() => {});
    clearAuthSession();
    return {
      success: false,
      notRegistered: true,
    };
  }

  if (existingUser.approvalStatus === 'pending') {
    await signOut(auth).catch(() => {});
    clearAuthSession();
    return {
      success: false,
      pendingApproval: true,
      approvalStatus: 'pending',
      message: PENDING_APPROVAL_ALERT_MESSAGE,
    };
  }

  if (existingUser.approvalStatus === 'rejected') {
    await signOut(auth).catch(() => {});
    clearAuthSession();
    return {
      success: false,
      approvalStatus: 'rejected',
      message: REJECTED_APPROVAL_MESSAGE,
    };
  }

  setAutoLoginActive(autoLogin);
  const nextUser: AuthUser = { ...existingUser, autoLoginEnabled: autoLogin };
  persistAuthSession(nextUser);
  return { success: true, user: nextUser };
}

async function exchangeApkRelayTokensForSession(
  idToken: string,
  accessToken: string,
  options?: {
    displayName?: string;
    profileImage?: string;
    autoLogin?: boolean;
    intent?: 'login' | 'link_only';
  }
): Promise<GoogleAuthFlowResult> {
  try {
    const oauthCred = GoogleAuthProvider.credential(
      idToken || null,
      accessToken || undefined
    );
    const userCredential = await signInWithCredential(auth, oauthCred);
    if (!userCredential.user) {
      return { success: false, message: 'Google 계정 정보를 확인할 수 없습니다.' };
    }
    if (options?.intent === 'link_only') {
      const firebaseIdToken = await userCredential.user.getIdToken();
      const googleUid = userCredential.user.uid;
      const googleEmail = userCredential.user.email || '';
      await signOut(auth).catch(() => {});
      return {
        success: true,
        firebaseIdToken,
        googleUid,
        googleEmail,
      };
    }
    return completeGoogleEasyLogin(userCredential.user, {
      autoLogin: options?.autoLogin,
    });
  } catch (err) {
    console.error('APK signInWithCredential exchange failed:', err);
    return {
      success: false,
      message: 'Google 계정 인증 정보를 앱에 적용하지 못했습니다. 다시 시도해주세요.',
    };
  }
}

async function pollApkAuthSessionUntilDone(
  meta: PendingApkAuthMeta
): Promise<GoogleAuthFlowResult> {
  return new Promise((resolve) => {
    let finished = false;
    let pollInFlight = false;
    const startedAt = Date.now();
    const maxWaitMs = 5 * 60 * 1000;

    const cleanup = () => {
      finished = true;
      if (activeApkAuthCancelFn === cancelHandler) {
        activeApkAuthCancelFn = null;
      }
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('pageshow', onVisibilityOrFocus);
    };

    const cancelHandler = () => {
      if (finished) return;
      cleanup();
      writePendingApkAuthMeta(null);
      void fetch(`/api/apk-auth/cancel/${encodeURIComponent(meta.sessionId)}`, {
        method: 'POST',
      }).catch(() => {});
      resolve({ success: false, cancelled: true });
    };

    activeApkAuthCancelFn = cancelHandler;

    const checkNow = async () => {
      if (finished || pollInFlight) return;
      if (Date.now() - startedAt > maxWaitMs) {
        cleanup();
        writePendingApkAuthMeta(null);
        resolve({
          success: false,
          message: 'Google 로그인 대기 시간이 초과되었습니다. 다시 시도해주세요.',
        });
        return;
      }
      pollInFlight = true;
      try {
        const pollRes = await fetch(
          `/api/apk-auth/poll/${encodeURIComponent(meta.sessionId)}?_t=${Date.now()}`,
          { cache: 'no-store' }
        );
        if (!pollRes.ok) return;
        const pollData = (await pollRes.json()) as {
          success?: boolean;
          status?: 'pending' | 'completed' | 'cancelled' | 'expired';
          idToken?: string;
          accessToken?: string;
          errorMessage?: string;
        };
        if (finished) return;

        if (pollData.status === 'completed') {
          cleanup();
          writePendingApkAuthMeta(null);
          const exchanged = await exchangeApkRelayTokensForSession(
            pollData.idToken || '',
            pollData.accessToken || '',
            {
              displayName: meta.displayName,
              profileImage: meta.profileImage,
              autoLogin: meta.autoLogin,
              intent: meta.intent,
            }
          );
          resolve(exchanged);
          return;
        }

        if (pollData.status === 'cancelled') {
          cleanup();
          writePendingApkAuthMeta(null);
          if (pollData.errorMessage) {
            resolve({ success: false, message: pollData.errorMessage });
          } else {
            resolve({ success: false, cancelled: true });
          }
          return;
        }

        if (pollData.status === 'expired') {
          cleanup();
          writePendingApkAuthMeta(null);
          resolve({
            success: false,
            message: '인증 세션이 만료되었습니다. 다시 시도해주세요.',
          });
        }
      } catch {
        // transient network pause while switching between APK and Chrome; retry on next tick
      } finally {
        pollInFlight = false;
      }
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void checkNow();
      }
    };

    const intervalId = window.setInterval(() => {
      void checkNow();
    }, 700);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    window.addEventListener('pageshow', onVisibilityOrFocus);

    void checkNow();
  });
}

export async function startApkExternalGoogleAuth(
  options?: GoogleAuthFlowOptions
): Promise<GoogleAuthFlowResult> {
  cancelActiveApkExternalGoogleAuth();

  let sessionId = '';
  let bridgeUrl = '';
  try {
    const res = await fetch('/api/apk-auth/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
    });
    const data = (await res.json()) as {
      success?: boolean;
      sessionId?: string;
      bridgePath?: string;
    };
    if (!res.ok || !data.success || !data.sessionId) {
      return {
        success: false,
        message: '인증 세션을 준비하지 못했습니다. 네트워크 연결을 확인해주세요.',
      };
    }
    sessionId = data.sessionId;
    const origin = window.location.origin;
    bridgeUrl = `${origin}${data.bridgePath || `/?apk_google_auth=${encodeURIComponent(sessionId)}`}`;
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 인터넷 연결을 확인 후 다시 시도해주세요.',
    };
  }

  const meta: PendingApkAuthMeta = {
    sessionId,
    bridgeUrl,
    displayName: options?.displayName?.trim() || undefined,
    profileImage: options?.profileImage || undefined,
    autoLogin: Boolean(options?.autoLogin),
    intent: options?.intent || 'login',
    createdAt: Date.now(),
  };
  writePendingApkAuthMeta(meta);

  options?.onWaitingExternalBrowser?.({ sessionId, bridgeUrl });
  openUrlInExternalSystemBrowser(bridgeUrl);

  return pollApkAuthSessionUntilDone(meta);
}

/**
 * Resumes any in-progress Android APK external browser Google login if the Android OS
 * reloaded the APK WebView when returning from Chrome.
 */
export async function resumePendingApkGoogleAuthOnBoot(
  onAuthenticated: (user: AuthUser) => void,
  onPendingApproval?: (message: string) => void,
  onNotRegistered?: () => void
): Promise<void> {
  if (typeof window === 'undefined') return;
  if (new URLSearchParams(window.location.search).get('apk_google_auth')) return;
  if (getStoredAuthUser()) return;

  const meta = readPendingApkAuthMeta();
  if (!meta) return;

  if (meta.intent === 'link_only') {
    writePendingApkAuthMeta(null);
    return;
  }

  const result = await pollApkAuthSessionUntilDone(meta);
  if (result.notRegistered) {
    onNotRegistered?.();
    return;
  }
  if (result.pendingApproval) {
    onPendingApproval?.(result.message || PENDING_APPROVAL_ALERT_MESSAGE);
    return;
  }
  if (result.success && result.user) {
    onAuthenticated(result.user);
  }
}

function shouldFallbackToExternalBrowserOnAuthError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return false;
  }
  if (isMedianOrAndroidWebView()) {
    return true;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAndroidDevice = /Android/i.test(ua);
  if (
    isAndroidDevice ||
    code === 'auth/web-storage-unsupported' ||
    code === 'auth/operation-not-supported-in-this-environment' ||
    code === 'auth/unauthorized-domain' ||
    code === 'auth/internal-error' ||
    code === 'auth/network-request-failed' ||
    code === 'auth/popup-blocked'
  ) {
    return true;
  }
  return false;
}

function mapFirebaseAuthError(err: unknown): {
  success: false;
  message?: string;
  cancelled?: boolean;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return { success: false, cancelled: true };
  }
  if (code === 'auth/popup-blocked') {
    return {
      success: false,
      message: '브라우저 팝업이 차단되었습니다. 팝업 허용 후 다시 시도해주세요.',
    };
  }
  return {
    success: false,
    message: 'Google 계정 인증 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
  };
}

export async function loginWithGoogle(
  options?: GoogleAuthFlowOptions
): Promise<GoogleAuthFlowResult> {
  if (options?.forceExternalBrowser || isMedianOrAndroidWebView()) {
    return startApkExternalGoogleAuth({ ...options, intent: 'login' });
  }

  try {
    await prewarmFirebaseAuthPopupResolver();
    googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
    const credential = await signInWithPopup(auth, googleAuthProvider);
    if (!credential.user) {
      return { success: false, message: 'Google 계정 정보를 확인할 수 없습니다.' };
    }
    return completeGoogleEasyLogin(credential.user, {
      autoLogin: options?.autoLogin,
    });
  } catch (err: unknown) {
    if (shouldFallbackToExternalBrowserOnAuthError(err)) {
      return startApkExternalGoogleAuth({ ...options, intent: 'login' });
    }
    return mapFirebaseAuthError(err);
  }
}

export async function authenticateGoogleForLink(
  options?: GoogleAuthFlowOptions
): Promise<{
  success: boolean;
  firebaseIdToken?: string;
  googleUid?: string;
  googleEmail?: string;
  message?: string;
  cancelled?: boolean;
}> {
  if (options?.forceExternalBrowser || isMedianOrAndroidWebView()) {
    const res = await startApkExternalGoogleAuth({ ...options, intent: 'link_only' });
    return {
      success: Boolean(res.success && res.firebaseIdToken),
      firebaseIdToken: res.firebaseIdToken,
      googleUid: res.googleUid,
      googleEmail: res.googleEmail,
      message: res.message,
      cancelled: res.cancelled,
    };
  }

  try {
    await prewarmFirebaseAuthPopupResolver();
    googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
    const credential = await signInWithPopup(auth, googleAuthProvider);
    if (!credential.user) {
      return { success: false, message: 'Google 계정 정보를 확인할 수 없습니다.' };
    }
    const firebaseIdToken = await credential.user.getIdToken();
    const googleUid = credential.user.uid;
    const googleEmail = credential.user.email || '';
    await signOut(auth).catch(() => {});
    return {
      success: true,
      firebaseIdToken,
      googleUid,
      googleEmail,
    };
  } catch (err: unknown) {
    if (shouldFallbackToExternalBrowserOnAuthError(err)) {
      const res = await startApkExternalGoogleAuth({ ...options, intent: 'link_only' });
      return {
        success: Boolean(res.success && res.firebaseIdToken),
        firebaseIdToken: res.firebaseIdToken,
        googleUid: res.googleUid,
        googleEmail: res.googleEmail,
        message: res.message,
        cancelled: res.cancelled,
      };
    }
    return mapFirebaseAuthError(err);
  }
}

export async function linkGoogleAccountToProfile(
  options?: GoogleAuthFlowOptions
): Promise<{
  success: boolean;
  user?: AuthUser;
  message?: string;
  cancelled?: boolean;
}> {
  const currentUser = getStoredAuthUser();
  if (!currentUser || !isLocalAccountId(currentUser.id)) {
    return { success: false, message: '로그인 상태를 확인한 후 다시 시도해주세요.' };
  }
  if (hasRegisteredGoogleAccount(currentUser)) {
    return { success: false, message: '이미 Google 계정이 등록되어 있습니다.' };
  }

  const googleAuth = await authenticateGoogleForLink(options);
  if (!googleAuth.success || !googleAuth.firebaseIdToken) {
    return {
      success: false,
      cancelled: googleAuth.cancelled,
      message: googleAuth.cancelled
        ? undefined
        : googleAuth.message || 'Google 계정 인증에 실패했습니다.',
    };
  }

  try {
    const res = await fetch('/api/native/link-google', {
      method: 'POST',
      headers: buildNativeAuthHeaders(true),
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ firebaseIdToken: googleAuth.firebaseIdToken }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      user?: AuthUser;
      message?: string;
    };
    if (!res.ok || !data.success || !data.user) {
      return {
        success: false,
        message: data.message || 'Google 계정 등록에 실패했습니다.',
      };
    }
    const nextUser: AuthUser = {
      ...data.user,
      accountType: 'local',
      role: 'user',
      autoLoginEnabled: currentUser.autoLoginEnabled,
    };
    persistAuthSession(nextUser);
    return { success: true, user: nextUser };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 잠시 후 다시 시도해주세요.',
    };
  }
}

// ============================================================================
// Native App Registration, Username Check, 6-Digit Email Verification, and Username Login
// ============================================================================

export async function checkUsernameAvailability(username: string): Promise<{
  success: boolean;
  available: boolean;
  username?: string;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/check-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ username }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      available?: boolean;
      username?: string;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        available: false,
        message: data.message || '아이디 중복 확인에 실패했습니다.',
      };
    }
    return {
      success: true,
      available: Boolean(data.available),
      username: data.username,
      message:
        data.message ||
        (data.available ? '사용 가능한 아이디입니다.' : '이미 사용 중인 아이디입니다.'),
    };
  } catch {
    return {
      success: false,
      available: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function checkNicknameAvailability(
  nickname: string,
  options?: { excludeUserId?: string }
): Promise<{
  success: boolean;
  available: boolean;
  nickname?: string;
  message?: string;
}> {
  try {
    const headers: Record<string, string> = buildNativeAuthHeaders(true);
    if (!inMemoryNativeToken && auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        if (idToken) {
          headers.Authorization = `Bearer ${idToken}`;
        }
      } catch {
        // ignore and proceed without Firebase token
      }
    }
    const res = await fetch('/api/auth/check-nickname', {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({
        nickname,
        ...(options?.excludeUserId ? { excludeUserId: options.excludeUserId } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      available?: boolean;
      nickname?: string;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        available: false,
        message: data.message || '별명 중복 확인에 실패했습니다.',
      };
    }
    return {
      success: true,
      available: Boolean(data.available),
      nickname: data.nickname,
      message:
        data.message ||
        (data.available ? '사용 가능한 별명입니다.' : '동일한 별명이 있습니다.'),
    };
  } catch {
    return {
      success: false,
      available: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function sendEmailVerificationCode(email: string): Promise<{
  success: boolean;
  expiresInSec?: number;
  resendCooldownSec?: number;
  retryAfterSec?: number;
  code?: string;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/email-code/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ email }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      expiresInSec?: number;
      resendCooldownSec?: number;
      retryAfterSec?: number;
      code?: string;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        retryAfterSec: data.retryAfterSec,
        code: data.code,
        message: data.message || '인증번호 발송에 실패했습니다.',
      };
    }
    return {
      success: true,
      expiresInSec: data.expiresInSec ?? 300,
      resendCooldownSec: data.resendCooldownSec ?? 60,
      message: data.message || '입력하신 이메일로 6자리 인증번호를 발송했습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function verifyEmailVerificationCode(
  email: string,
  code: string
): Promise<{
  success: boolean;
  verificationToken?: string;
  expiresInSec?: number;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/email-code/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ email, code }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      verificationToken?: string;
      expiresInSec?: number;
      message?: string;
    };
    if (!res.ok || !data.success || !data.verificationToken) {
      return {
        success: false,
        message: data.message || '인증번호 확인에 실패했습니다.',
      };
    }
    return {
      success: true,
      verificationToken: data.verificationToken,
      expiresInSec: data.expiresInSec ?? 900,
      message: data.message || '이메일 인증이 완료되었습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export interface LocalAccountRegistrationInput {
  username: string;
  displayName: string;
  nickname: string;
  email: string;
  password: string;
  gender: 'M' | 'F';
  ageGroup?: MemberAgeGroup;
  birthDate: string;
  birthYear?: number;
  introRegion?: string;
  introClub?: string;
  introJoinSource?: string;
  introMessage?: string;
  verificationToken: string;
  termsAgreed: boolean;
  privacyAgreed: boolean;
  termsVersion?: string;
  profileImage?: string;
  googleIdToken?: string;
}

export async function registerWithLocalAccount(
  payload: LocalAccountRegistrationInput
): Promise<{
  success: boolean;
  user?: AuthUser;
  pendingApproval?: boolean;
  approvalStatus?: AccountApprovalStatus;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      token?: string;
      pendingApproval?: boolean;
      approvalStatus?: AccountApprovalStatus;
      user?: AuthUser;
      message?: string;
    };
    if (!res.ok || !data.success || !data.user) {
      return {
        success: false,
        message: data.message || '회원가입에 실패했습니다.',
      };
    }
    try {
      await signOut(auth).catch(() => {});
    } catch {
      // ignore
    }
    if (data.pendingApproval || data.user.approvalStatus === 'pending') {
      clearAuthSession();
      return {
        success: true,
        pendingApproval: true,
        approvalStatus: 'pending',
        user: data.user,
        message: data.message || PENDING_APPROVAL_ALERT_MESSAGE,
      };
    }
    inMemoryNativeToken = typeof data.token === 'string' ? data.token : null;
    setAutoLoginActive(false);
    const normalizedUser: AuthUser = {
      ...data.user,
      accountType: 'local',
      role: 'user',
    };
    persistAuthSession(normalizedUser);
    return { success: true, user: normalizedUser };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 잠시 후 다시 시도해주세요.',
    };
  }
}

export async function loginWithLocalAccount(
  username: string,
  password: string,
  autoLogin = false
): Promise<{
  success: boolean;
  user?: AuthUser;
  pendingApproval?: boolean;
  approvalStatus?: AccountApprovalStatus;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ username, password, autoLogin: Boolean(autoLogin) }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      token?: string;
      autoLogin?: boolean;
      pendingApproval?: boolean;
      approvalStatus?: AccountApprovalStatus;
      user?: AuthUser;
      message?: string;
    };
    if (!res.ok || !data.success || !data.user) {
      const isPending = Boolean(data.pendingApproval || data.approvalStatus === 'pending');
      return {
        success: false,
        pendingApproval: isPending,
        approvalStatus: data.approvalStatus,
        message:
          data.message ||
          (isPending
            ? PENDING_APPROVAL_ALERT_MESSAGE
            : '아이디 또는 비밀번호가 올바르지 않습니다.'),
      };
    }
    if (!isAccountApproved(data.user)) {
      clearAuthSession();
      return {
        success: false,
        pendingApproval: data.user.approvalStatus === 'pending',
        approvalStatus: data.user.approvalStatus,
        message:
          data.user.approvalStatus === 'rejected'
            ? REJECTED_APPROVAL_MESSAGE
            : PENDING_APPROVAL_ALERT_MESSAGE,
      };
    }
    try {
      await signOut(auth).catch(() => {});
    } catch {
      // ignore
    }
    inMemoryNativeToken = typeof data.token === 'string' ? data.token : null;
    const isAuto = Boolean(data.autoLogin ?? autoLogin);
    setAutoLoginActive(isAuto);
    const normalizedUser: AuthUser = {
      ...data.user,
      accountType: 'local',
      role: 'user',
      autoLoginEnabled: isAuto,
    };
    persistAuthSession(normalizedUser);
    return { success: true, user: normalizedUser };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 잠시 후 다시 시도해주세요.',
    };
  }
}

// ============================================================================
// Find ID / Find Password (6-Digit Email Verification) & Password Change APIs
// ============================================================================

export async function sendFindIdVerificationCode(
  displayName: string,
  email: string
): Promise<{
  success: boolean;
  expiresInSec?: number;
  resendCooldownSec?: number;
  retryAfterSec?: number;
  code?: string;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/find-id/send-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ displayName, email }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      expiresInSec?: number;
      resendCooldownSec?: number;
      retryAfterSec?: number;
      code?: string;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        retryAfterSec: data.retryAfterSec,
        code: data.code,
        message: data.message || '인증키 발송에 실패했습니다.',
      };
    }
    return {
      success: true,
      expiresInSec: data.expiresInSec ?? 300,
      resendCooldownSec: data.resendCooldownSec ?? 60,
      message: data.message || '입력하신 이메일로 6자리 인증키를 발송했습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function verifyFindIdCode(
  displayName: string,
  email: string,
  code: string
): Promise<{
  success: boolean;
  username?: string;
  displayName?: string;
  email?: string;
  createdAt?: number;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/find-id/verify-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ displayName, email, code }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      username?: string;
      displayName?: string;
      email?: string;
      createdAt?: number;
      message?: string;
    };
    if (!res.ok || !data.success || !data.username) {
      return {
        success: false,
        message: data.message || '인증키 확인에 실패했습니다.',
      };
    }
    return {
      success: true,
      username: data.username,
      displayName: data.displayName,
      email: data.email,
      createdAt: data.createdAt,
      message: data.message || '아이디 확인이 완료되었습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function sendFindPasswordVerificationCode(
  displayName: string,
  username: string,
  email: string
): Promise<{
  success: boolean;
  expiresInSec?: number;
  resendCooldownSec?: number;
  retryAfterSec?: number;
  code?: string;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/find-password/send-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ displayName, username, email }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      expiresInSec?: number;
      resendCooldownSec?: number;
      retryAfterSec?: number;
      code?: string;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        retryAfterSec: data.retryAfterSec,
        code: data.code,
        message: data.message || '인증키 발송에 실패했습니다.',
      };
    }
    return {
      success: true,
      expiresInSec: data.expiresInSec ?? 300,
      resendCooldownSec: data.resendCooldownSec ?? 60,
      message: data.message || '입력하신 이메일로 6자리 인증키를 발송했습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function verifyFindPasswordCode(
  displayName: string,
  username: string,
  email: string,
  code: string
): Promise<{
  success: boolean;
  temporaryPassword?: string;
  resetToken?: string;
  expiresInSec?: number;
  username?: string;
  displayName?: string;
  email?: string;
  message?: string;
}> {
  try {
    const res = await fetch('/api/auth/find-password/verify-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ displayName, username, email, code }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      temporaryPassword?: string;
      resetToken?: string;
      expiresInSec?: number;
      username?: string;
      displayName?: string;
      email?: string;
      message?: string;
    };
    if (!res.ok || !data.success || !data.temporaryPassword) {
      return {
        success: false,
        message: data.message || '인증키 확인에 실패했습니다.',
      };
    }
    return {
      success: true,
      temporaryPassword: data.temporaryPassword,
      resetToken: data.resetToken,
      expiresInSec: data.expiresInSec ?? 900,
      username: data.username,
      displayName: data.displayName,
      email: data.email,
      message: data.message || '인증이 완료되었습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function resetPasswordWithToken(
  resetToken: string,
  newPassword: string
): Promise<{ success: boolean; username?: string; message?: string }> {
  try {
    const res = await fetch('/api/auth/find-password/reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ resetToken, newPassword }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      username?: string;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        message: data.message || '새 비밀번호 저장에 실패했습니다.',
      };
    }
    return {
      success: true,
      username: data.username,
      message: data.message || '새 비밀번호로 변경되었습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

export async function changeNativeAccountPassword(
  currentPassword: string,
  newPassword: string
): Promise<{ success: boolean; user?: AuthUser; message?: string }> {
  try {
    const res = await fetch('/api/native/password', {
      method: 'PATCH',
      headers: buildNativeAuthHeaders(true),
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      user?: AuthUser;
      message?: string;
    };
    if (!res.ok || !data.success || !data.user) {
      return {
        success: false,
        message: data.message || '비밀번호 변경에 실패했습니다.',
      };
    }
    const nextUser: AuthUser = { ...data.user, accountType: 'local', role: 'user' };
    persistAuthSession(nextUser);
    return {
      success: true,
      user: nextUser,
      message: data.message || '비밀번호가 변경되었습니다.',
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크 상태를 확인해주세요.',
    };
  }
}

// ============================================================================
// User Cloud Sync (Firestore for Google UID + Server DB for Native Accounts)
// ============================================================================

export interface FetchUserCloudResult {
  ok: boolean;
  notModified?: boolean;
  hasData: boolean;
  version: number;
  updatedAt: number | null;
  profileUpdatedAt?: number;
  user?: AuthUser;
  data: Record<string, string>;
  source: 'server' | 'local-cache' | 'none';
  unauthorized?: boolean;
  needsServerPush?: boolean;
  quotaExceeded?: boolean;
}

export interface CloudWriteResult {
  ok: boolean;
  version?: number;
  updatedAt?: number;
  unchanged?: boolean;
  offline?: boolean;
  quotaExceeded?: boolean;
  hasRemoteUpdates?: boolean;
  data?: Record<string, string>;
}

function hasNonEmptyJsonArrayString(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '[]') return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

function hasNonEmptyJsonObjectString(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '{}') return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0
    );
  } catch {
    return false;
  }
}

function mergeUnsyncedLocalCacheWithServerData(
  serverData: Record<string, string>,
  cachedData: Record<string, string>
): Record<string, string> {
  const merged: Record<string, string> = {
    ...serverData,
    ...cachedData,
  };
  const masterKey = 'minton_matchmaker_master_members_v1';
  if (
    hasNonEmptyJsonArrayString(serverData[masterKey]) &&
    !hasNonEmptyJsonArrayString(cachedData[masterKey])
  ) {
    merged[masterKey] = serverData[masterKey];
  }
  const workoutKey = 'minton_matchmaker_workout_records_v1';
  if (
    hasNonEmptyJsonObjectString(serverData[workoutKey]) &&
    !hasNonEmptyJsonObjectString(cachedData[workoutKey])
  ) {
    merged[workoutKey] = serverData[workoutKey];
  }
  return merged;
}

export async function fetchUserCloudData(
  userId: string,
  options?: { sinceVersion?: number; sinceProfileUpdatedAt?: number }
): Promise<FetchUserCloudResult> {
  const isPollingCheck = Boolean(options?.sinceVersion && options.sinceVersion > 0);
  const cached = isPollingCheck ? null : readLocalUserCloudCache(userId);

  if (isLocalAccountId(userId)) {
    try {
      const qs = new URLSearchParams();
      if (options?.sinceVersion && options.sinceVersion > 0) {
        qs.set('sinceVersion', String(options.sinceVersion));
      }
      const url = `/api/native/cloud-data${qs.toString() ? `?${qs.toString()}` : ''}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: buildNativeAuthHeaders(false),
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401) {
        return {
          ok: false,
          hasData: false,
          version: 0,
          updatedAt: null,
          data: {},
          source: 'none',
          unauthorized: true,
        };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const payload = (await res.json()) as {
        ok?: boolean;
        notModified?: boolean;
        hasData?: boolean;
        version?: number;
        updatedAt?: number | null;
        profileUpdatedAt?: number;
        user?: AuthUser;
        data?: Record<string, string>;
      };
      if (payload.user && payload.user.id === userId) {
        persistAuthSession({ ...payload.user, accountType: 'local' });
      }
      const version = typeof payload.version === 'number' ? payload.version : 0;
      const serverData = payload.data && typeof payload.data === 'object' ? payload.data : {};
      if (payload.notModified) {
        return {
          ok: true,
          notModified: true,
          hasData: Boolean(payload.hasData),
          version,
          updatedAt: payload.updatedAt ?? null,
          profileUpdatedAt: payload.profileUpdatedAt,
          user: payload.user,
          data: {},
          source: 'server',
        };
      }
      if (
        !isPollingCheck &&
        cached &&
        cached.hasUnsyncedChanges &&
        Object.keys(cached.data).length > 0 &&
        cached.updatedAt > (payload.updatedAt ?? 0)
      ) {
        const safeMerged = payload.hasData
          ? mergeUnsyncedLocalCacheWithServerData(serverData, cached.data)
          : cached.data;
        return {
          ok: true,
          notModified: false,
          hasData: true,
          version,
          updatedAt: cached.updatedAt,
          profileUpdatedAt: payload.profileUpdatedAt,
          user: payload.user,
          data: safeMerged,
          source: 'local-cache',
          needsServerPush: true,
        };
      }
      if (payload.hasData && Object.keys(serverData).length > 0) {
        const updatedAt = payload.updatedAt ?? Date.now();
        writeLocalUserCloudCache(userId, serverData, updatedAt, false);
        return {
          ok: true,
          notModified: false,
          hasData: true,
          version,
          updatedAt,
          profileUpdatedAt: payload.profileUpdatedAt,
          user: payload.user,
          data: serverData,
          source: 'server',
        };
      }
      return {
        ok: true,
        notModified: false,
        hasData: false,
        version,
        updatedAt: null,
        profileUpdatedAt: payload.profileUpdatedAt,
        user: payload.user,
        data: {},
        source: 'server',
      };
    } catch {
      if (!isPollingCheck && cached && Object.keys(cached.data).length > 0) {
        return {
          ok: false,
          hasData: true,
          version: 0,
          updatedAt: cached.updatedAt,
          data: cached.data,
          source: 'local-cache',
          needsServerPush: cached.hasUnsyncedChanges,
        };
      }
      return {
        ok: false,
        hasData: false,
        version: 0,
        updatedAt: null,
        data: {},
        source: 'none',
      };
    }
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore auth ready error
  }

  if (!isFirebaseSessionActive(userId)) {
    return {
      ok: false,
      hasData: false,
      version: 0,
      updatedAt: null,
      data: {},
      source: 'none',
      unauthorized: true,
    };
  }

  try {
    const fsRes = await fetchFirestoreUserCloudData(userId);
    if (fsRes.user && fsRes.user.id === userId) {
      persistAuthSession(fsRes.user);
    }
    if (isPollingCheck && options?.sinceVersion && fsRes.version <= options.sinceVersion) {
      return {
        ok: true,
        notModified: true,
        hasData: fsRes.hasData,
        version: fsRes.version,
        updatedAt: fsRes.updatedAt,
        profileUpdatedAt: fsRes.profileUpdatedAt,
        user: fsRes.user,
        data: {},
        source: 'server',
      };
    }
    if (
      !isPollingCheck &&
      cached &&
      cached.hasUnsyncedChanges &&
      Object.keys(cached.data).length > 0 &&
      cached.updatedAt > (fsRes.updatedAt ?? 0)
    ) {
      const safeMerged = fsRes.hasData
        ? mergeUnsyncedLocalCacheWithServerData(fsRes.data, cached.data)
        : cached.data;
      return {
        ok: true,
        notModified: false,
        hasData: true,
        version: fsRes.version,
        updatedAt: cached.updatedAt,
        profileUpdatedAt: fsRes.profileUpdatedAt,
        user: fsRes.user,
        data: safeMerged,
        source: 'local-cache',
        needsServerPush: true,
      };
    }
    if (fsRes.hasData && Object.keys(fsRes.data).length > 0) {
      const updatedAt = fsRes.updatedAt ?? Date.now();
      writeLocalUserCloudCache(userId, fsRes.data, updatedAt, false);
      return {
        ok: true,
        notModified: false,
        hasData: true,
        version: fsRes.version,
        updatedAt,
        profileUpdatedAt: fsRes.profileUpdatedAt,
        user: fsRes.user,
        data: fsRes.data,
        source: 'server',
      };
    }
    return {
      ok: true,
      notModified: false,
      hasData: false,
      version: fsRes.version,
      updatedAt: null,
      profileUpdatedAt: fsRes.profileUpdatedAt,
      user: fsRes.user,
      data: {},
      source: 'server',
    };
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    if (!isPollingCheck && cached && Object.keys(cached.data).length > 0) {
      return {
        ok: false,
        hasData: true,
        version: 0,
        updatedAt: cached.updatedAt,
        data: cached.data,
        source: 'local-cache',
        needsServerPush: cached.hasUnsyncedChanges && !quotaExceeded,
        quotaExceeded,
      };
    }
    return {
      ok: false,
      hasData: false,
      version: 0,
      updatedAt: null,
      data: {},
      source: 'none',
      quotaExceeded,
    };
  }
}

export async function pushUserCloudData(
  userId: string,
  data: Record<string, string>,
  options?: {
    keepalive?: boolean;
    baseVersion?: number;
    allowEmptyMasterMembers?: boolean;
    allowEmptyWorkoutRecords?: boolean;
  }
): Promise<CloudWriteResult> {
  const now = Date.now();
  writeLocalUserCloudCache(userId, data, now, true);

  if (isLocalAccountId(userId)) {
    if (isFirestoreQuotaExceeded()) {
      return { ok: false, updatedAt: now, offline: true, quotaExceeded: true };
    }
    try {
      const res = await fetch('/api/native/cloud-data', {
        method: 'PUT',
        headers: buildNativeAuthHeaders(true),
        credentials: 'same-origin',
        keepalive: Boolean(options?.keepalive),
        body: JSON.stringify({
          data,
          clientId: CLIENT_SYNC_ID,
          baseVersion: options?.baseVersion,
          allowEmptyMasterMembers: options?.allowEmptyMasterMembers,
          allowEmptyWorkoutRecords: options?.allowEmptyWorkoutRecords,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          code?: string;
          quotaExceeded?: boolean;
        };
        const isQuota =
          res.status === 429 ||
          errBody.code === 'FIRESTORE_QUOTA_EXCEEDED' ||
          errBody.quotaExceeded === true;
        if (isQuota) {
          markFirestoreQuotaExceeded('FIRESTORE_QUOTA_EXCEEDED');
        }
        return { ok: false, updatedAt: now, offline: res.status !== 401, quotaExceeded: isQuota };
      }
      const body = (await res.json()) as {
        ok?: boolean;
        unchanged?: boolean;
        version?: number;
        updatedAt?: number;
      };
      const updatedAt = typeof body.updatedAt === 'number' ? body.updatedAt : now;
      const version = typeof body.version === 'number' ? body.version : (options?.baseVersion ?? 0) + 1;
      writeLocalUserCloudCache(userId, data, updatedAt, false);
      if (!body.unchanged) {
        postConfirmedSyncBroadcast({
          type: 'sync',
          userId,
          clientId: CLIENT_SYNC_ID,
          version,
          updatedAt,
          data,
        });
      }
      return { ok: true, version, updatedAt, unchanged: body.unchanged };
    } catch {
      return { ok: false, updatedAt: now, offline: true };
    }
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }

  if (!isFirebaseSessionActive(userId)) {
    return { ok: false, updatedAt: now, offline: true };
  }

  try {
    const fsWrite = await pushFirestoreUserCloudData(userId, data, CLIENT_SYNC_ID, {
      baseVersion: options?.baseVersion,
      allowEmptyMasterMembers: options?.allowEmptyMasterMembers,
      allowEmptyWorkoutRecords: options?.allowEmptyWorkoutRecords,
    });
    if (!fsWrite.ok) {
      return {
        ok: false,
        updatedAt: now,
        offline: true,
        quotaExceeded: Boolean(fsWrite.quotaExceeded),
      };
    }
    writeLocalUserCloudCache(userId, data, fsWrite.updatedAt, false);
    if (!fsWrite.unchanged) {
      postConfirmedSyncBroadcast({
        type: 'sync',
        userId,
        clientId: CLIENT_SYNC_ID,
        version: fsWrite.version,
        updatedAt: fsWrite.updatedAt,
        data,
      });
    }
    return {
      ok: true,
      version: fsWrite.version,
      updatedAt: fsWrite.updatedAt,
      unchanged: fsWrite.unchanged,
    };
  } catch (err) {
    return {
      ok: false,
      updatedAt: now,
      offline: true,
      quotaExceeded: isQuotaExceededError(err),
    };
  }
}

export async function patchUserCloudData(
  userId: string,
  fullSnapshot: Record<string, string>,
  patch: Record<string, string>,
  deletedKeys: string[] = [],
  options?: {
    keepalive?: boolean;
    baseVersion?: number;
    allowEmptyMasterMembers?: boolean;
    allowEmptyWorkoutRecords?: boolean;
  }
): Promise<CloudWriteResult> {
  const now = Date.now();
  writeLocalUserCloudCache(userId, fullSnapshot, now, true);

  if (isLocalAccountId(userId)) {
    if (isFirestoreQuotaExceeded()) {
      return { ok: false, updatedAt: now, offline: true, quotaExceeded: true };
    }
    try {
      const res = await fetch('/api/native/cloud-data', {
        method: 'PATCH',
        headers: buildNativeAuthHeaders(true),
        credentials: 'same-origin',
        keepalive: Boolean(options?.keepalive),
        body: JSON.stringify({
          patch,
          deletedKeys,
          clientId: CLIENT_SYNC_ID,
          baseVersion: options?.baseVersion,
          allowEmptyMasterMembers: options?.allowEmptyMasterMembers,
          allowEmptyWorkoutRecords: options?.allowEmptyWorkoutRecords,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          code?: string;
          quotaExceeded?: boolean;
        };
        const isQuota =
          res.status === 429 ||
          errBody.code === 'FIRESTORE_QUOTA_EXCEEDED' ||
          errBody.quotaExceeded === true;
        if (isQuota) {
          markFirestoreQuotaExceeded('FIRESTORE_QUOTA_EXCEEDED');
        }
        return { ok: false, updatedAt: now, offline: res.status !== 401, quotaExceeded: isQuota };
      }
      const body = (await res.json()) as {
        ok?: boolean;
        unchanged?: boolean;
        version?: number;
        updatedAt?: number;
        hasRemoteUpdates?: boolean;
        data?: Record<string, string>;
      };
      const updatedAt = typeof body.updatedAt === 'number' ? body.updatedAt : now;
      const version = typeof body.version === 'number' ? body.version : (options?.baseVersion ?? 0) + 1;
      writeLocalUserCloudCache(userId, body.data || fullSnapshot, updatedAt, false);
      if (!body.unchanged) {
        postConfirmedSyncBroadcast({
          type: 'delta',
          userId,
          clientId: CLIENT_SYNC_ID,
          version,
          updatedAt,
          patch,
          deletedKeys,
        });
      }
      return {
        ok: true,
        version,
        updatedAt,
        unchanged: body.unchanged,
        hasRemoteUpdates: Boolean(body.hasRemoteUpdates),
        data: body.data,
      };
    } catch {
      return { ok: false, updatedAt: now, offline: true };
    }
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }

  if (!isFirebaseSessionActive(userId)) {
    return { ok: false, updatedAt: now, offline: true };
  }

  try {
    const onlyKeys = [...Object.keys(patch), ...deletedKeys];
    const fsWrite = await pushFirestoreUserCloudData(userId, fullSnapshot, CLIENT_SYNC_ID, {
      baseVersion: options?.baseVersion,
      allowEmptyMasterMembers: options?.allowEmptyMasterMembers,
      allowEmptyWorkoutRecords: options?.allowEmptyWorkoutRecords,
      onlyKeys: onlyKeys.length > 0 ? onlyKeys : undefined,
    });
    if (!fsWrite.ok) {
      return {
        ok: false,
        updatedAt: now,
        offline: true,
        quotaExceeded: Boolean(fsWrite.quotaExceeded),
      };
    }
    writeLocalUserCloudCache(userId, fullSnapshot, fsWrite.updatedAt, false);
    if (!fsWrite.unchanged) {
      postConfirmedSyncBroadcast({
        type: 'sync',
        userId,
        clientId: CLIENT_SYNC_ID,
        version: fsWrite.version,
        updatedAt: fsWrite.updatedAt,
        data: fullSnapshot,
      });
    }
    return {
      ok: true,
      version: fsWrite.version,
      updatedAt: fsWrite.updatedAt,
      unchanged: fsWrite.unchanged,
    };
  } catch (err) {
    return {
      ok: false,
      updatedAt: now,
      offline: true,
      quotaExceeded: isQuotaExceededError(err),
    };
  }
}

export interface RemoteSyncPayload {
  version: number;
  updatedAt: number;
  data: Record<string, string>;
  mode?: 'snapshot' | 'delta';
  patch?: Record<string, string>;
  deletedKeys?: string[];
  changedKeys?: string[];
  allowSameVersion?: boolean;
  seq?: number;
}

/**
 * 초저지연 멀티 기기 실시간 델타 릴레이 전송
 * - DB 영구 저장과 별개로 변경된 키만 즉시 서버 SSE 룸 + 동일 브라우저 BroadcastChannel로 전파 (약 50~150ms 반영, 추가 DB 쓰기 0건)
 */
export async function broadcastAccountDelta(
  userId: string,
  patch: Record<string, string>,
  deletedKeys: string[] = [],
  options?: {
    baseVersion?: number;
    keepalive?: boolean;
  }
): Promise<boolean> {
  if (!userId) return false;
  if (Object.keys(patch).length === 0 && deletedKeys.length === 0) return false;

  const now = Date.now();
  const version = typeof options?.baseVersion === 'number' ? options.baseVersion : 0;

  // 1) 같은 브라우저의 다른 탭에는 즉시(1~5ms) 델타 전파
  postConfirmedSyncBroadcast({
    type: 'delta',
    userId,
    clientId: CLIENT_SYNC_ID,
    version,
    updatedAt: now,
    patch,
    deletedKeys,
  });

  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return false;
  }

  const sendOnce = async (forceRefreshToken: boolean): Promise<Response | null> => {
    const headers = await buildAuthenticatedApiHeaders(true, forceRefreshToken);
    if (!headers) return null;
    try {
      return await fetch('/api/account-sync/delta', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: Boolean(options?.keepalive),
        body: JSON.stringify({
          clientId: CLIENT_SYNC_ID,
          kind: 'delta',
          version,
          patch,
          deletedKeys,
        }),
      });
    } catch {
      return null;
    }
  };

  const firstRes = await sendOnce(false);
  if (firstRes && firstRes.ok) return true;
  if (firstRes && firstRes.status === 401 && !isLocalAccountId(userId)) {
    const retryRes = await sendOnce(true);
    return Boolean(retryRes && retryRes.ok);
  }
  return false;
}

async function broadcastAccountProfileRelay(
  user: AuthUser,
  profileUpdatedAt: number
): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  const headers = await buildAuthenticatedApiHeaders(true, false);
  if (!headers) return;
  try {
    await fetch('/api/account-sync/delta', {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({
        clientId: CLIENT_SYNC_ID,
        kind: 'profile',
        user,
        profileUpdatedAt,
      }),
    });
  } catch {
    // non-fatal best-effort relay
  }
}

async function requestAccountSyncStreamTicket(
  isLocal: boolean,
  forceRefreshToken = false
): Promise<string | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null;
  const headers = await buildAuthenticatedApiHeaders(true, forceRefreshToken);
  if (!headers) return null;
  try {
    const reqStartedAt = Date.now();
    const res = await fetch('/api/account-sync/stream-ticket', {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({}),
    });
    if (res.status === 401 && !isLocal && !forceRefreshToken) {
      return requestAccountSyncStreamTicket(false, true);
    }
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      ticket?: string;
      serverNow?: number;
    };
    if (typeof body.serverNow === 'number') {
      syncServerClockFromResponse(body.serverNow, reqStartedAt);
    }
    return body.success && typeof body.ticket === 'string' && body.ticket ? body.ticket : null;
  } catch {
    return null;
  }
}

export function subscribeUserCloudStream(
  userId: string,
  onRemoteUpdate: (payload: RemoteSyncPayload) => void,
  onProfileUpdate?: (user: AuthUser, profileUpdatedAt?: number) => void,
  onStreamConnected?: (meta: { version: number; updatedAt: number; profileUpdatedAt?: number }) => void
): () => void {
  const cleanups: Array<() => void> = [];
  let disposed = false;
  const isLocal = isLocalAccountId(userId);

  // -------------------------------------------------------------------------
  // 1) 초저지연 양방향 계정 SSE 스트림 (네이티브 계정 + Google/Firebase 계정 공통)
  //    다른 기기가 수정한 키만 50~150ms 내에 실시간 푸시 수신
  // -------------------------------------------------------------------------
  let sseConnected = false;
  let lastSeenSeq = 0;
  let activeEventSource: EventSource | null = null;
  let reconnectTimer: number | null = null;
  let reconnectAttempt = 0;
  let connectInFlight = false;

  const closeActiveSse = () => {
    sseConnected = false;
    if (activeEventSource) {
      try {
        activeEventSource.close();
      } catch {
        // ignore
      }
      activeEventSource = null;
    }
  };

  const scheduleSseReconnect = (immediate = false) => {
    if (disposed) return;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const delayMs = immediate
      ? 120
      : Math.min(6000, 800 * Math.pow(1.6, Math.min(reconnectAttempt, 5)));
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      void connectAccountSse();
    }, delayMs);
  };

  const connectAccountSse = async () => {
    if (disposed || connectInFlight) return;
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
    connectInFlight = true;
    try {
      closeActiveSse();
      if (!isLocal) {
        try {
          await auth.authStateReady();
        } catch {
          // ignore
        }
        if (disposed || !isFirebaseSessionActive(userId)) return;
      }

      const ticket = await requestAccountSyncStreamTicket(isLocal);
      if (disposed) return;
      if (!ticket && !isLocal) {
        reconnectAttempt += 1;
        scheduleSseReconnect(false);
        return;
      }

      const params = new URLSearchParams();
      if (ticket) params.set('ticket', ticket);
      params.set('clientId', CLIENT_SYNC_ID);
      if (lastSeenSeq > 0) params.set('sinceSeq', String(lastSeenSeq));

      const es = new EventSource(`/api/account-sync/stream?${params.toString()}`, {
        withCredentials: true,
      });
      activeEventSource = es;

      es.addEventListener('ready', (rawEvt) => {
        if (disposed || activeEventSource !== es) return;
        sseConnected = true;
        reconnectAttempt = 0;
        try {
          const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
            seq?: number;
            version?: number;
            serverTime?: number;
            serverNow?: number;
          };
          const srvNow =
            typeof parsed.serverNow === 'number'
              ? parsed.serverNow
              : typeof parsed.serverTime === 'number'
              ? parsed.serverTime
              : undefined;
          if (typeof srvNow === 'number') {
            syncServerClockFromResponse(srvNow);
          }
          if (typeof parsed.seq === 'number' && parsed.seq > lastSeenSeq) {
            lastSeenSeq = parsed.seq;
          }
          onStreamConnected?.({
            version: typeof parsed.version === 'number' ? parsed.version : 0,
            updatedAt: typeof srvNow === 'number' ? srvNow : Date.now(),
          });
        } catch {
          // ignore malformed ready payload
        }
      });

      es.addEventListener('ping', (rawEvt) => {
        if (disposed || activeEventSource !== es) return;
        try {
          const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
            ts?: number;
            serverNow?: number;
          };
          const srvNow =
            typeof parsed.serverNow === 'number'
              ? parsed.serverNow
              : typeof parsed.ts === 'number'
              ? parsed.ts
              : undefined;
          if (typeof srvNow === 'number') {
            syncServerClockFromResponse(srvNow);
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('sync_delta', (rawEvt) => {
        if (disposed || activeEventSource !== es) return;
        try {
          const evt = JSON.parse((rawEvt as MessageEvent).data) as {
            seq?: number;
            kind?: 'delta' | 'snapshot';
            senderClientId?: string;
            version?: number;
            updatedAt?: number;
            patch?: Record<string, string>;
            deletedKeys?: string[];
            data?: Record<string, string>;
          };
          if (typeof evt.seq === 'number' && evt.seq > lastSeenSeq) {
            lastSeenSeq = evt.seq;
          }
          if (evt.senderClientId && evt.senderClientId === CLIENT_SYNC_ID) {
            return;
          }
          const updatedAt = typeof evt.updatedAt === 'number' ? evt.updatedAt : Date.now();
          const version = typeof evt.version === 'number' ? evt.version : 0;

          if (evt.kind === 'snapshot' && evt.data && typeof evt.data === 'object') {
            writeLocalUserCloudCache(userId, evt.data, updatedAt, false);
            onRemoteUpdate({
              mode: 'snapshot',
              version,
              updatedAt,
              data: evt.data,
              allowSameVersion: true,
              seq: evt.seq,
            });
            return;
          }

          const patch = evt.patch && typeof evt.patch === 'object' ? evt.patch : {};
          const deletedKeys = Array.isArray(evt.deletedKeys) ? evt.deletedKeys : [];
          if (Object.keys(patch).length > 0 || deletedKeys.length > 0) {
            onRemoteUpdate({
              mode: 'delta',
              version,
              updatedAt,
              data: patch,
              patch,
              deletedKeys,
              changedKeys: [...Object.keys(patch), ...deletedKeys],
              allowSameVersion: true,
              seq: evt.seq,
            });
          }
        } catch {
          // ignore malformed event
        }
      });

      es.addEventListener('sync_profile', (rawEvt) => {
        if (disposed || activeEventSource !== es) return;
        try {
          const evt = JSON.parse((rawEvt as MessageEvent).data) as {
            seq?: number;
            senderClientId?: string;
            user?: AuthUser;
            profileUpdatedAt?: number;
          };
          if (typeof evt.seq === 'number' && evt.seq > lastSeenSeq) {
            lastSeenSeq = evt.seq;
          }
          if (evt.senderClientId && evt.senderClientId === CLIENT_SYNC_ID) {
            return;
          }
          if (evt.user && evt.user.id === userId) {
            const nextUser: AuthUser = isLocal
              ? { ...evt.user, accountType: 'local', role: 'user' }
              : evt.user;
            persistAuthSession(nextUser);
            onProfileUpdate?.(nextUser, evt.profileUpdatedAt);
          }
        } catch {
          // ignore
        }
      });

      es.onerror = () => {
        if (disposed || activeEventSource !== es) return;
        closeActiveSse();
        reconnectAttempt += 1;
        scheduleSseReconnect(false);
      };
    } finally {
      connectInFlight = false;
    }
  };

  void connectAccountSse();

  const handleNetworkOrVisibilityWake = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (!sseConnected && !connectInFlight) {
      reconnectAttempt = 0;
      scheduleSseReconnect(true);
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleNetworkOrVisibilityWake);
    window.addEventListener('pageshow', handleNetworkOrVisibilityWake);
    document.addEventListener('visibilitychange', handleNetworkOrVisibilityWake);
    cleanups.push(() => {
      window.removeEventListener('online', handleNetworkOrVisibilityWake);
      window.removeEventListener('pageshow', handleNetworkOrVisibilityWake);
      document.removeEventListener('visibilitychange', handleNetworkOrVisibilityWake);
    });
  }
  cleanups.push(() => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    closeActiveSse();
  });

  // -------------------------------------------------------------------------
  // 2) 영구 DB 감시 / 안전 폴백 계층
  //    - 네이티브 계정: SSE가 끊겼을 때만 4초 간격 빠른 폴백, 연결 중에는 30초 안전 검증
  //    - Google/Firebase 계정: Firestore onSnapshot 실시간 구독 병행 (멀티 인스턴스 안전망)
  // -------------------------------------------------------------------------
  if (isLocal) {
    let lastSeenVersion = 0;
    let lastSeenProfileTs = 0;
    let connectedNotified = false;
    let pollInFlight = false;
    let fallbackTicks = 0;

    const pollNative = async () => {
      if (disposed || pollInFlight || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        return;
      }
      pollInFlight = true;
      try {
        const res = await fetchUserCloudData(userId, {
          sinceVersion: connectedNotified && lastSeenVersion > 0 ? lastSeenVersion : undefined,
        });
        if (disposed || !res.ok) return;
        const profTs = res.profileUpdatedAt ?? 0;
        if (!connectedNotified) {
          connectedNotified = true;
          lastSeenVersion = res.version;
          lastSeenProfileTs = profTs;
          onStreamConnected?.({
            version: res.version,
            updatedAt: res.updatedAt ?? Date.now(),
            profileUpdatedAt: profTs || undefined,
          });
          return;
        }
        if (profTs > lastSeenProfileTs && res.user) {
          lastSeenProfileTs = profTs;
          persistAuthSession({ ...res.user, accountType: 'local' });
          onProfileUpdate?.({ ...res.user, accountType: 'local' }, profTs);
        }
        if (!res.notModified && res.version > lastSeenVersion && Object.keys(res.data).length > 0) {
          lastSeenVersion = res.version;
          writeLocalUserCloudCache(userId, res.data, res.updatedAt ?? Date.now(), false);
          onRemoteUpdate({
            mode: 'snapshot',
            version: res.version,
            updatedAt: res.updatedAt ?? Date.now(),
            data: res.data,
          });
        }
      } finally {
        pollInFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      if (isFirestoreQuotaExceeded()) return;
      fallbackTicks += 1;
      // SSE가 정상 연결된 상태에서는 30초마다 1회 경량 확인, SSE 단절 시에는 4초마다 즉시 폴백
      if (sseConnected) {
        if (fallbackTicks % 8 === 0) {
          void pollNative();
        }
      } else {
        void pollNative();
      }
    }, 4000);
    cleanups.push(() => window.clearInterval(timer));
  } else {
    void auth.authStateReady().then(() => {
      if (disposed || !isFirebaseSessionActive(userId)) return;
      const unsubFs = subscribeFirestoreUserStream(
        userId,
        CLIENT_SYNC_ID,
        (payload) => {
          writeLocalUserCloudCache(userId, payload.data, payload.updatedAt, false);
          onRemoteUpdate({
            ...payload,
            mode: 'snapshot',
          });
        },
        (updatedUser, profileUpdatedAt) => {
          persistAuthSession(updatedUser);
          onProfileUpdate?.(updatedUser, profileUpdatedAt);
        },
        onStreamConnected
      );
      cleanups.push(unsubFs);
    });
  }

  // -------------------------------------------------------------------------
  // 3) 동일 브라우저 다중 탭 즉시 동기화 (BroadcastChannel)
  // -------------------------------------------------------------------------
  if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const rxChannel = new BroadcastChannel(SYNC_BROADCAST_CHANNEL_NAME);
      const handleChannelMessage = (e: MessageEvent<ConfirmedBroadcastMessage>) => {
        const msg = e.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.userId !== userId || msg.clientId === CLIENT_SYNC_ID) return;
        if (msg.type === 'delta' && (msg.patch || msg.deletedKeys)) {
          onRemoteUpdate({
            mode: 'delta',
            version: typeof msg.version === 'number' ? msg.version : 0,
            updatedAt: typeof msg.updatedAt === 'number' ? msg.updatedAt : Date.now(),
            data: msg.patch || {},
            patch: msg.patch || {},
            deletedKeys: msg.deletedKeys || [],
            allowSameVersion: true,
          });
        } else if (msg.type === 'sync' && msg.data && typeof msg.data === 'object') {
          onRemoteUpdate({
            mode: 'snapshot',
            version: typeof msg.version === 'number' ? msg.version : 0,
            updatedAt: typeof msg.updatedAt === 'number' ? msg.updatedAt : Date.now(),
            data: msg.data,
          });
        } else if (msg.type === 'profile' && msg.user && msg.user.id === userId) {
          persistAuthSession(msg.user);
          onProfileUpdate?.(msg.user, msg.profileUpdatedAt);
        }
      };
      rxChannel.addEventListener('message', handleChannelMessage);
      cleanups.push(() => {
        rxChannel.removeEventListener('message', handleChannelMessage);
        rxChannel.close();
      });
    } catch {
      // ignore BroadcastChannel unsupported
    }
  }

  return () => {
    disposed = true;
    cleanups.forEach((fn) => fn());
  };
}

export function resizeProfileImageFile(file: File, size = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const hasImageMime = Boolean(file.type && file.type.toLowerCase().startsWith('image/'));
    const hasImageExt = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(file.name || '');
    if (file.type && !hasImageMime && !hasImageExt) {
      reject(new Error('이미지 파일(JPG, PNG, WEBP, GIF)만 선택할 수 있습니다.'));
      return;
    }

    const renderSourceToDataUrl = (source: CanvasImageSource, width: number, height: number): string => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('이미지 변환을 지원하지 않는 브라우저입니다.');
      }
      const minDim = Math.max(1, Math.min(width, height));
      const sx = Math.max(0, (width - minDim) / 2);
      const sy = Math.max(0, (height - minDim) / 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(source, sx, sy, minDim, minDim, 0, 0, size, size);

      for (const quality of [0.82, 0.68, 0.54]) {
        const compressed = canvas.toDataURL('image/jpeg', quality);
        if (compressed.startsWith('data:image/jpeg;base64,') && compressed.length <= 220_000) {
          return compressed;
        }
      }
      return canvas.toDataURL('image/jpeg', 0.45);
    };

    const loadViaFileReader = () => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'));
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!dataUrl) {
          reject(new Error('이미지 데이터가 비어 있습니다.'));
          return;
        }
        const img = new Image();
        img.onerror = () => reject(new Error('지원하지 않는 이미지 형식입니다. JPG 또는 PNG 이미지를 선택해주세요.'));
        img.onload = () => {
          try {
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;
            resolve(renderSourceToDataUrl(img, w, h));
          } catch {
            if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(dataUrl) && dataUrl.length <= 300_000) {
              resolve(dataUrl);
            } else {
              reject(new Error('이미지 크기를 변환하지 못했습니다. 다른 이미지를 선택해주세요.'));
            }
          }
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    };

    const loadViaObjectUrl = () => {
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        loadViaFileReader();
        return;
      }
      let objUrl = '';
      try {
        objUrl = URL.createObjectURL(file);
      } catch {
        loadViaFileReader();
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          const out = renderSourceToDataUrl(img, w, h);
          URL.revokeObjectURL(objUrl);
          resolve(out);
        } catch {
          URL.revokeObjectURL(objUrl);
          loadViaFileReader();
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        loadViaFileReader();
      };
      img.src = objUrl;
    };

    if (typeof createImageBitmap === 'function') {
      createImageBitmap(file)
        .then((bitmap) => {
          try {
            const out = renderSourceToDataUrl(bitmap, bitmap.width, bitmap.height);
            if (typeof bitmap.close === 'function') bitmap.close();
            resolve(out);
          } catch {
            if (typeof bitmap.close === 'function') bitmap.close();
            loadViaObjectUrl();
          }
        })
        .catch(() => {
          loadViaObjectUrl();
        });
      return;
    }

    loadViaObjectUrl();
  });
}

export async function verifyNativeAccountPassword(password: string): Promise<{
  success: boolean;
  reauthToken?: string;
  expiresInSec?: number;
  message?: string;
}> {
  const currentUser = getStoredAuthUser();
  if (!currentUser || !isLocalAccountId(currentUser.id)) {
    return { success: false, message: '로그인 상태를 확인한 후 다시 시도해주세요.' };
  }
  try {
    const res = await fetch('/api/native/verify-password', {
      method: 'POST',
      headers: buildNativeAuthHeaders(true),
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ password }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      reauthToken?: string;
      expiresInSec?: number;
      message?: string;
    };
    if (!res.ok || !data.success || !data.reauthToken) {
      return {
        success: false,
        message: data.message || '비밀번호가 일치하지 않습니다.',
      };
    }
    return {
      success: true,
      reauthToken: data.reauthToken,
      expiresInSec: data.expiresInSec,
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크를 확인 후 다시 시도해주세요.',
    };
  }
}

export async function resetNativeMasterMembersWithPassword(password: string): Promise<{
  success: boolean;
  version?: number;
  updatedAt?: number;
  message?: string;
}> {
  const currentUser = getStoredAuthUser();
  if (!currentUser || !isLocalAccountId(currentUser.id)) {
    return { success: false, message: '로그인 상태를 확인한 후 다시 시도해주세요.' };
  }
  try {
    const res = await fetch('/api/native/master-members/reset', {
      method: 'POST',
      headers: buildNativeAuthHeaders(true),
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({ password, clientId: CLIENT_SYNC_ID }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      version?: number;
      updatedAt?: number;
      message?: string;
    };
    if (!res.ok || !data.success) {
      return {
        success: false,
        message: data.message || '비밀번호가 일치하지 않습니다.',
      };
    }
    return {
      success: true,
      version: data.version,
      updatedAt: data.updatedAt,
    };
  } catch {
    return {
      success: false,
      message: '서버와 연결할 수 없습니다. 네트워크를 확인 후 다시 시도해주세요.',
    };
  }
}

export async function reauthenticateGoogleAccount(): Promise<{
  success: boolean;
  cancelled?: boolean;
  message?: string;
}> {
  const currentUser = getStoredAuthUser();
  if (!currentUser || isLocalAccountId(currentUser.id)) {
    return { success: false, message: 'Google 로그인 상태를 확인한 후 다시 시도해주세요.' };
  }
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  const fbUser = auth.currentUser;
  if (!fbUser || fbUser.uid !== currentUser.id) {
    return {
      success: false,
      message: 'Google 로그인 세션이 만료되었습니다. 다시 로그인 후 시도해주세요.',
    };
  }
  try {
    await prewarmFirebaseAuthPopupResolver();
    googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
    const cred = await reauthenticateWithPopup(fbUser, googleAuthProvider);
    if (!cred.user || cred.user.uid !== currentUser.id) {
      return {
        success: false,
        message: '현재 로그인된 Google 계정과 일치하지 않습니다.',
      };
    }
    return { success: true };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return { success: false, cancelled: true };
    }
    if (code === 'auth/user-mismatch') {
      return {
        success: false,
        message: '현재 로그인된 Google 계정과 다른 계정을 선택하셨습니다.',
      };
    }
    return mapFirebaseAuthError(err);
  }
}

export async function updateAccountProfile(updates: {
  profileImage?: string | null;
  nickname?: string;
  gender?: 'M' | 'F';
  ageGroup?: string;
  birthDate?: string;
  birthYear?: number;
  introRegion?: string;
  introClub?: string;
  introJoinSource?: string;
  introMessage?: string;
  reauthToken?: string;
}): Promise<{ success: boolean; user?: AuthUser; requiresReauth?: boolean; message?: string }> {
  const currentUser = getStoredAuthUser();
  if (!currentUser) {
    return { success: false, message: '로그인이 필요합니다.' };
  }

  if (isLocalAccountId(currentUser.id)) {
    try {
      const res = await fetch('/api/native/profile', {
        method: 'PATCH',
        headers: buildNativeAuthHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ ...updates, clientId: CLIENT_SYNC_ID }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        user?: AuthUser;
        profileUpdatedAt?: number;
        requiresReauth?: boolean;
        message?: string;
      };
      if (res.ok && data.success && data.user) {
        const nextUser: AuthUser = { ...data.user, accountType: 'local', role: 'user' };
        persistAuthSession(nextUser);
        postConfirmedSyncBroadcast({
          type: 'profile',
          userId: nextUser.id,
          clientId: CLIENT_SYNC_ID,
          updatedAt: Date.now(),
          profileUpdatedAt: data.profileUpdatedAt ?? Date.now(),
          user: nextUser,
        });
        return { success: true, user: nextUser };
      }
      return {
        success: false,
        requiresReauth: Boolean(data.requiresReauth),
        message: data.message || '프로필 저장에 실패했습니다.',
      };
    } catch {
      return {
        success: false,
        message: '프로필 정보를 저장하지 못했습니다. 네트워크를 확인 후 다시 시도해주세요.',
      };
    }
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }

  if (!isFirebaseSessionActive(currentUser.id)) {
    return {
      success: false,
      message: 'Google 로그인 세션이 만료되었습니다. 다시 로그인 후 시도해주세요.',
    };
  }

  try {
    const fsProfileRes = await updateFirestoreAccountProfile(currentUser.id, updates);
    if (fsProfileRes.success && fsProfileRes.user) {
      const profileUpdatedAt = Date.now();
      persistAuthSession(fsProfileRes.user);
      postConfirmedSyncBroadcast({
        type: 'profile',
        userId: fsProfileRes.user.id,
        clientId: CLIENT_SYNC_ID,
        updatedAt: profileUpdatedAt,
        profileUpdatedAt,
        user: fsProfileRes.user,
      });
      void broadcastAccountProfileRelay(fsProfileRes.user, profileUpdatedAt);
      return { success: true, user: fsProfileRes.user };
    }
    return {
      success: false,
      message: fsProfileRes.message || '프로필 저장에 실패했습니다.',
    };
  } catch {
    return {
      success: false,
      message: '프로필 정보를 저장하지 못했습니다. 네트워크를 확인 후 다시 시도해주세요.',
    };
  }
}

export async function refreshAuthUserProfile(): Promise<AuthUser | null> {
  const currentUser = getStoredAuthUser();
  if (!currentUser) return null;

  if (isLocalAccountId(currentUser.id)) {
    try {
      const res = await fetch('/api/native/me', {
        method: 'GET',
        headers: buildNativeAuthHeaders(false),
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 403) {
        clearAuthSession();
        return null;
      }
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as { success?: boolean; user?: AuthUser };
      if (data.success && data.user) {
        if (!isAccountApproved(data.user)) {
          clearAuthSession();
          return null;
        }
        const nextUser: AuthUser = { ...data.user, accountType: 'local', role: 'user' };
        persistAuthSession(nextUser);
        return nextUser;
      }
      return null;
    } catch {
      return null;
    }
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseSessionActive(currentUser.id)) return null;
  try {
    const refreshed = await refreshFirestoreUserProfile(currentUser.id);
    if (refreshed) {
      if (!isAccountApproved(refreshed)) {
        clearAuthSession();
        return null;
      }
      persistAuthSession(refreshed);
      return refreshed;
    }
  } catch {
    return null;
  }
  return null;
}

// ============================================================================
// Admin Member DB Management (Firestore-backed, Verified Admin Google Account)
// ============================================================================

export interface AdminMemberSummary extends AuthUser {
  hasCloudData: boolean;
  lastSyncedAt: number | null;
  meetupName: string;
  masterMemberCount: number;
  playerCount: number;
  courtCount: number;
  workoutDateCount: number;
  completedMatchCount: number;
}

export interface AdminMasterMemberItem {
  id: string;
  name: string;
  gender: 'M' | 'F';
  tier: 'A' | 'B' | 'C' | 'D' | 'E';
  registeredAt?: number;
  excludedMemberIds?: string[];
  createdAt?: number;
}

export interface AdminMemberDetail {
  user: AdminMemberSummary;
  db: {
    updatedAt: number | null;
    meetupName: string;
    masterMembers: AdminMasterMemberItem[];
    players: Array<{
      id: string;
      name: string;
      gender: string;
      tier: string;
      gamesPlayed?: number;
      matchesPlayed?: number;
      active?: boolean;
      isActive?: boolean;
    }>;
    courts: Array<{ courtNumber?: number; name?: string }>;
    roundHistory: Array<{ round?: number; roundNumber?: number; matches?: unknown[] }>;
    workoutRecords: Record<
      string,
      {
        date?: string;
        updatedAt?: number;
        meetupName?: string;
        players?: unknown[];
        roundHistory?: Array<{ matches?: unknown[] }>;
      }
    >;
    rawData: Record<string, string>;
  };
}

export async function fetchAdminUsers(): Promise<{
  success: boolean;
  users: AdminMemberSummary[];
  message?: string;
  unauthorized?: boolean;
}> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return {
      success: false,
      users: [],
      message: '관리자 Google 계정으로 로그인이 필요합니다.',
      unauthorized: true,
    };
  }
  try {
    const [fsRes, nativeUsers] = await Promise.all([
      fetchFirestoreAdminUsers(),
      (async (): Promise<AdminMemberSummary[]> => {
        const headers = await getFirebaseAdminAuthHeaders(false);
        if (!headers) return [];
        try {
          const resp = await fetch('/api/admin/native-users', {
            method: 'GET',
            headers,
            cache: 'no-store',
          });
          if (!resp.ok) return [];
          const data = (await resp.json()) as { success?: boolean; users?: AdminMemberSummary[] };
          return data.success && Array.isArray(data.users) ? data.users : [];
        } catch {
          return [];
        }
      })(),
    ]);
    if (!fsRes.success && nativeUsers.length === 0) {
      return fsRes;
    }
    const merged = [
      ...fsRes.users.map((u) => ({ ...u, accountType: u.accountType || ('google' as const) })),
      ...nativeUsers.map((u) => ({ ...u, accountType: 'local' as const })),
    ].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { success: true, users: merged };
  } catch {
    return { success: false, users: [], message: '회원 목록을 불러오지 못했습니다.' };
  }
}

export async function fetchAdminUserDetail(userId: string): Promise<{
  success: boolean;
  detail?: AdminMemberDetail;
  message?: string;
  notFound?: boolean;
  unauthorized?: boolean;
}> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return {
      success: false,
      message: '관리자 Google 계정으로 로그인이 필요합니다.',
      unauthorized: true,
    };
  }
  if (isLocalAccountId(userId)) {
    const headers = await getFirebaseAdminAuthHeaders(false);
    if (!headers) {
      return { success: false, unauthorized: true, message: '관리자 인증을 확인하지 못했습니다.' };
    }
    try {
      const resp = await fetch(`/api/admin/native-users/${encodeURIComponent(userId)}`, {
        method: 'GET',
        headers,
        cache: 'no-store',
      });
      const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        detail?: AdminMemberDetail;
        notFound?: boolean;
        unauthorized?: boolean;
        message?: string;
      };
      if (resp.status === 401 || resp.status === 403) {
        return { success: false, unauthorized: true, message: data.message };
      }
      if (resp.status === 404 || data.notFound) {
        return { success: false, notFound: true, message: data.message || '회원을 찾을 수 없습니다.' };
      }
      if (resp.ok && data.success && data.detail) {
        return { success: true, detail: data.detail };
      }
      return { success: false, message: data.message || '회원 상세 정보를 불러오지 못했습니다.' };
    } catch {
      return { success: false, message: '회원 상세 정보를 불러오지 못했습니다.' };
    }
  }
  try {
    return await fetchFirestoreAdminUserDetail(userId);
  } catch {
    return { success: false, message: '회원 상세 정보를 불러오지 못했습니다.' };
  }
}

export async function updateAdminUser(
  userId: string,
  payload: {
    displayName?: string;
    nickname?: string;
    clearProfileImage?: boolean;
    gender?: 'M' | 'F';
    ageGroup?: string;
    birthDate?: string;
    birthYear?: number;
    introRegion?: string;
    introClub?: string;
    introJoinSource?: string;
    introMessage?: string;
  }
): Promise<{ success: boolean; user?: AdminMemberSummary; message?: string }> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 Google 계정 권한이 필요합니다.' };
  }
  if (isLocalAccountId(userId)) {
    const headers = await getFirebaseAdminAuthHeaders(true);
    if (!headers) return { success: false, message: '관리자 인증을 확인하지 못했습니다.' };
    try {
      const resp = await fetch(`/api/admin/native-users/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(payload),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        user?: AdminMemberSummary;
        message?: string;
      };
      if (resp.ok && data.success && data.user) {
        return { success: true, user: data.user };
      }
      return { success: false, message: data.message || '회원 정보 수정에 실패했습니다.' };
    } catch {
      return { success: false, message: '회원 정보 수정에 실패했습니다.' };
    }
  }
  try {
    return await updateFirestoreAdminUser(userId, payload);
  } catch {
    return { success: false, message: '회원 정보 수정에 실패했습니다.' };
  }
}

export async function reviewAdminMemberApproval(
  userId: string,
  decision: 'approved' | 'rejected',
  memberInfo?: { email?: string; displayName?: string }
): Promise<{
  success: boolean;
  user?: AdminMemberSummary;
  emailSent?: boolean;
  emailWarning?: string;
  message?: string;
}> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 Google 계정 권한이 필요합니다.' };
  }

  if (isLocalAccountId(userId)) {
    const headers = await getFirebaseAdminAuthHeaders(true);
    if (!headers) {
      return { success: false, message: '관리자 인증을 확인하지 못했습니다.' };
    }
    try {
      const resp = await fetch(
        `/api/admin/native-users/${encodeURIComponent(userId)}/approval`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ decision }),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        user?: AdminMemberSummary;
        emailSent?: boolean;
        emailWarning?: string;
        message?: string;
      };
      if (resp.ok && data.success) {
        return {
          success: true,
          user: data.user ? { ...data.user, accountType: 'local' } : undefined,
          emailSent: Boolean(data.emailSent),
          emailWarning: data.emailWarning,
          message: data.message,
        };
      }
      return {
        success: false,
        message: data.message || '가입 승인 상태 변경에 실패했습니다.',
      };
    } catch {
      return { success: false, message: '가입 승인 상태 변경에 실패했습니다.' };
    }
  }

  try {
    const fsRes = await updateFirestoreAdminUser(userId, { approvalStatus: decision });
    if (!fsRes.success) {
      return {
        success: false,
        message: fsRes.message || '가입 승인 상태 변경에 실패했습니다.',
      };
    }

    const updatedUser: AdminMemberSummary | undefined = fsRes.user
      ? { ...fsRes.user, accountType: 'google' }
      : undefined;
    const targetEmail = (updatedUser?.identifier || memberInfo?.email || '').trim();
    const targetName = (updatedUser?.displayName || memberInfo?.displayName || '회원').trim();

    let emailSent = false;
    let emailWarning: string | undefined;

    if (targetEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail) && !targetEmail.endsWith('@google.local')) {
      const headers = await getFirebaseAdminAuthHeaders(true);
      if (headers) {
        try {
          const mailResp = await fetch('/api/admin/send-approval-email', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              email: targetEmail,
              displayName: targetName,
              decision,
            }),
          });
          const mailData = (await mailResp.json().catch(() => ({}))) as {
            success?: boolean;
            emailSent?: boolean;
            emailWarning?: string;
            message?: string;
          };
          if (mailResp.ok && mailData.emailSent) {
            emailSent = true;
          } else {
            emailWarning = mailData.emailWarning || mailData.message;
          }
        } catch {
          emailWarning = '통보 메일 발송 중 네트워크 오류가 발생했습니다.';
        }
      }
    }

    return {
      success: true,
      user: updatedUser,
      emailSent,
      emailWarning,
    };
  } catch {
    return { success: false, message: '가입 승인 상태 변경에 실패했습니다.' };
  }
}

export async function updateAdminUserMasterMembers(
  userId: string,
  masterMembers: AdminMasterMemberItem[]
): Promise<{
  success: boolean;
  masterMembers?: AdminMasterMemberItem[];
  user?: AdminMemberSummary;
  message?: string;
}> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 Google 계정 권한이 필요합니다.' };
  }
  if (isLocalAccountId(userId)) {
    const headers = await getFirebaseAdminAuthHeaders(true);
    if (!headers) return { success: false, message: '관리자 인증을 확인하지 못했습니다.' };
    try {
      const resp = await fetch(
        `/api/admin/native-users/${encodeURIComponent(userId)}/master-members`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ masterMembers }),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        masterMembers?: AdminMasterMemberItem[];
        user?: AdminMemberSummary;
        message?: string;
      };
      if (resp.ok && data.success) {
        return {
          success: true,
          masterMembers: data.masterMembers || masterMembers,
          user: data.user,
        };
      }
      return { success: false, message: data.message || '전체 회원 명부 저장에 실패했습니다.' };
    } catch {
      return { success: false, message: '전체 회원 명부 저장에 실패했습니다.' };
    }
  }
  try {
    return await updateFirestoreAdminUserMasterMembers(userId, masterMembers);
  } catch {
    return { success: false, message: '전체 회원 명부 저장에 실패했습니다.' };
  }
}

export async function deleteAdminUser(userId: string): Promise<{ success: boolean; message?: string }> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return { success: false, message: '관리자 Google 계정 권한이 필요합니다.' };
  }
  if (isLocalAccountId(userId)) {
    const headers = await getFirebaseAdminAuthHeaders(false);
    if (!headers) return { success: false, message: '관리자 인증을 확인하지 못했습니다.' };
    try {
      const resp = await fetch(`/api/admin/native-users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers,
      });
      const data = (await resp.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (resp.ok && data.success) {
        return { success: true };
      }
      return { success: false, message: data.message || '회원 삭제에 실패했습니다.' };
    } catch {
      return { success: false, message: '회원 삭제에 실패했습니다.' };
    }
  }
  try {
    return await deleteFirestoreAdminUser(userId);
  } catch {
    return { success: false, message: '회원 삭제에 실패했습니다.' };
  }
}

export async function exportFullAdminDb(): Promise<{
  success: boolean;
  snapshot?: Record<string, unknown>;
  message?: string;
  unauthorized?: boolean;
}> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return {
      success: false,
      message: '관리자 Google 계정 권한이 필요합니다.',
      unauthorized: true,
    };
  }
  try {
    const [fsExport, nativeAccounts] = await Promise.all([
      exportFirestoreFullAdminDb(),
      (async (): Promise<unknown[]> => {
        const headers = await getFirebaseAdminAuthHeaders(false);
        if (!headers) return [];
        try {
          const resp = await fetch('/api/admin/native-users-export', {
            method: 'GET',
            headers,
            cache: 'no-store',
          });
          if (!resp.ok) return [];
          const data = (await resp.json()) as { success?: boolean; accounts?: unknown[] };
          return data.success && Array.isArray(data.accounts) ? data.accounts : [];
        } catch {
          return [];
        }
      })(),
    ]);
    if (!fsExport.success || !fsExport.snapshot) {
      return fsExport;
    }
    const existingAccounts = Array.isArray(fsExport.snapshot.accounts)
      ? fsExport.snapshot.accounts
      : [];
    return {
      success: true,
      snapshot: {
        ...fsExport.snapshot,
        accounts: [...existingAccounts, ...nativeAccounts],
      },
    };
  } catch {
    return { success: false, message: '전체 백업 파일을 생성하지 못했습니다.' };
  }
}

export async function restoreFullAdminDb(snapshot: unknown): Promise<{
  success: boolean;
  restoredAccountCount?: number;
  updatedAccountCount?: number;
  restoredEnvelopeCount?: number;
  totalUsers?: number;
  message?: string;
  unauthorized?: boolean;
}> {
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseBootstrapAdmin()) {
    return {
      success: false,
      message: '관리자 Google 계정 권한이 필요합니다.',
      unauthorized: true,
    };
  }
  if (!snapshot || typeof snapshot !== 'object') {
    return { success: false, message: '올바른 백업 파일 형식이 아닙니다.' };
  }
  try {
    const snapObj = snapshot as Record<string, unknown>;
    const allAccounts = Array.isArray(snapObj.accounts) ? snapObj.accounts : [];
    const nativeAccounts: unknown[] = [];
    const googleAccounts: unknown[] = [];
    for (const item of allAccounts) {
      const uid =
        item && typeof item === 'object' && 'user' in item
          ? (item as { user?: { id?: string } }).user?.id
          : undefined;
      if (isLocalAccountId(uid)) {
        nativeAccounts.push(item);
      } else {
        googleAccounts.push(item);
      }
    }

    const fsResult =
      googleAccounts.length > 0
        ? await restoreFirestoreFullAdminDb({ ...snapObj, accounts: googleAccounts })
        : {
            success: true,
            restoredAccountCount: 0,
            updatedAccountCount: 0,
            restoredEnvelopeCount: 0,
          };

    let nativeRes = {
      success: true,
      restoredAccountCount: 0,
      updatedAccountCount: 0,
      restoredEnvelopeCount: 0,
    };
    if (nativeAccounts.length > 0) {
      const headers = await getFirebaseAdminAuthHeaders(true);
      if (headers) {
        const resp = await fetch('/api/admin/native-users-restore', {
          method: 'POST',
          headers,
          body: JSON.stringify({ accounts: nativeAccounts }),
        });
        const data = (await resp.json().catch(() => ({}))) as typeof nativeRes;
        if (resp.ok && data.success) {
          nativeRes = {
            success: true,
            restoredAccountCount: data.restoredAccountCount ?? 0,
            updatedAccountCount: data.updatedAccountCount ?? 0,
            restoredEnvelopeCount: data.restoredEnvelopeCount ?? 0,
          };
        }
      }
    }

    const listAfter = await fetchAdminUsers();
    return {
      success: Boolean(fsResult.success && nativeRes.success),
      restoredAccountCount:
        (fsResult.restoredAccountCount ?? 0) + (nativeRes.restoredAccountCount ?? 0),
      updatedAccountCount:
        (fsResult.updatedAccountCount ?? 0) + (nativeRes.updatedAccountCount ?? 0),
      restoredEnvelopeCount:
        (fsResult.restoredEnvelopeCount ?? 0) + (nativeRes.restoredEnvelopeCount ?? 0),
      totalUsers: listAfter.users.length,
    };
  } catch {
    return { success: false, message: '전체 복원에 실패했습니다.' };
  }
}

export interface AdminDbChangeEvent {
  reason: string;
  userId: string | null;
  updatedAt: number;
}

export function subscribeAdminDbStream(
  onChange: (event: AdminDbChangeEvent) => void,
  onConnected?: () => void
): () => void {
  let disposed = false;
  let unsub: (() => void) | null = null;

  void auth.authStateReady().then(() => {
    if (disposed || !isFirebaseBootstrapAdmin()) return;
    unsub = subscribeFirestoreAdminUsers(onChange, onConnected);
  });

  return () => {
    disposed = true;
    unsub?.();
  };
}

// ============================================================================
// QR Live Read-Only Board (Firestore for Google + Public API for Naver/Kakao)
// ============================================================================

export interface LiveBoardCone {
  id: string;
  color: 'red' | 'gray';
  label?: string;
  orderNumber?: number;
}

export interface LiveBoardCourt {
  id: string;
  courtNumber: number;
  name: string;
  cones: LiveBoardCone[];
  currentConeIndex: number;
  turnStartedAt?: number;
}

export interface LiveBoardTeam {
  player1Id: string;
  player2Id: string;
  score: number;
}

export interface LiveBoardPlayerSnapshot {
  id: string;
  name: string;
  tier: 'S' | 'A' | 'B' | 'C' | 'D' | 'Beginner';
  gender: 'M' | 'F';
  coneNumber?: number | string;
}

export interface LiveBoardMatch {
  id: string;
  courtNumber: number;
  courtName?: string;
  round?: number;
  teamA: LiveBoardTeam;
  teamB: LiveBoardTeam;
  status: string;
  winner?: 'teamA' | 'teamB' | 'draw';
  startedAt?: number;
  completedAt?: number;
  elapsedSeconds?: number;
  title?: string;
  isSpecialMatch?: boolean;
  playerSnapshots?: Record<string, LiveBoardPlayerSnapshot>;
}

export interface LiveBoardPlayer {
  id: string;
  name: string;
  gender: 'M' | 'F';
  tier: 'S' | 'A' | 'B' | 'C' | 'D' | 'Beginner';
  isActive: boolean;
  gamesPlayed: number;
  wins: number;
  losses: number;
  specialStatus?: 'resting' | 'lesson' | 'last_match' | 'exited';
  lastMatchInitialGamesPlayed?: number;
  coneNumber?: number | string;
  partnerId?: string;
  partnerColorId?: string;
  attendancePending?: boolean;
  registeredAt?: number;
  createdAt: number;
}

export interface LiveBoardRound {
  roundNumber: number;
  timestamp: number;
  matches: LiveBoardMatch[];
}

export interface LiveBoardSnapshot {
  hostDisplayName: string;
  meetupName: string;
  updatedAt: number;
  viewingWorkoutDate: string | null;
  courts: LiveBoardCourt[];
  activeMatches: LiveBoardMatch[];
  queuedMatches: LiveBoardMatch[];
  players: LiveBoardPlayer[];
  archivedPlayers: Record<string, LiveBoardPlayerSnapshot>;
  roundHistory: LiveBoardRound[];
}

export async function fetchOrCreateLiveShareCode(): Promise<{
  success: boolean;
  shareCode?: string;
  message?: string;
}> {
  const currentUser = getStoredAuthUser();
  if (!currentUser) {
    return { success: false, message: '로그인이 필요합니다.' };
  }
  if (isLocalAccountId(currentUser.id)) {
    try {
      const res = await fetch('/api/native/live-share', {
        method: 'POST',
        headers: buildNativeAuthHeaders(true),
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        shareCode?: string;
        message?: string;
      };
      if (res.ok && data.success && data.shareCode) {
        return { success: true, shareCode: data.shareCode };
      }
      return { success: false, message: data.message || 'QR 코드를 생성하지 못했습니다.' };
    } catch {
      return { success: false, message: 'QR 코드를 생성하지 못했습니다.' };
    }
  }
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseSessionActive(currentUser.id)) {
    return { success: false, message: '로그인이 필요합니다.' };
  }
  try {
    const cached = readLocalUserCloudCache(currentUser.id);
    return await fetchOrCreateFirestoreLiveShareCode(currentUser.id, cached?.data);
  } catch {
    return { success: false, message: 'QR 코드를 생성하지 못했습니다.' };
  }
}

export async function rotateLiveShareCode(): Promise<{
  success: boolean;
  shareCode?: string;
  message?: string;
}> {
  const currentUser = getStoredAuthUser();
  if (!currentUser) {
    return { success: false, message: '로그인이 필요합니다.' };
  }
  if (isLocalAccountId(currentUser.id)) {
    try {
      const res = await fetch('/api/native/live-share/rotate', {
        method: 'POST',
        headers: buildNativeAuthHeaders(true),
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        shareCode?: string;
        message?: string;
      };
      if (res.ok && data.success && data.shareCode) {
        return { success: true, shareCode: data.shareCode };
      }
      return { success: false, message: data.message || 'QR 코드를 재발급하지 못했습니다.' };
    } catch {
      return { success: false, message: 'QR 코드를 재발급하지 못했습니다.' };
    }
  }
  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseSessionActive(currentUser.id)) {
    return { success: false, message: '로그인이 필요합니다.' };
  }
  try {
    const cached = readLocalUserCloudCache(currentUser.id);
    return await rotateFirestoreLiveShareCode(currentUser.id, cached?.data);
  } catch {
    return { success: false, message: 'QR 코드를 재발급하지 못했습니다.' };
  }
}

export async function fetchLiveBoardSnapshot(
  shareCode: string,
  since?: number
): Promise<{
  ok: boolean;
  notModified?: boolean;
  notFound?: boolean;
  snapshot?: LiveBoardSnapshot;
  message?: string;
}> {
  if (shareCode.startsWith('n_')) {
    try {
      const reqStartedAt = Date.now();
      const qs = since && since > 0 ? `?since=${encodeURIComponent(String(since))}` : '';
      const res = await fetch(`/api/public/live-board/${encodeURIComponent(shareCode)}${qs}`, {
        method: 'GET',
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        notModified?: boolean;
        notFound?: boolean;
        serverNow?: number;
        snapshot?: LiveBoardSnapshot;
        message?: string;
      };
      if (typeof data.serverNow === 'number') {
        syncServerClockFromResponse(data.serverNow, reqStartedAt);
      }
      if (res.status === 404 || data.notFound) {
        return {
          ok: false,
          notFound: true,
          message: data.message || '만료되었거나 유효하지 않은 QR 링크입니다.',
        };
      }
      if (res.ok && data.ok) {
        if (data.notModified) return { ok: true, notModified: true };
        if (data.snapshot) return { ok: true, notModified: false, snapshot: data.snapshot };
      }
      return { ok: false, message: data.message || '실시간 현황을 불러오지 못했습니다.' };
    } catch {
      return { ok: false, message: '네트워크 연결을 확인해주세요.' };
    }
  }

  try {
    const fsLive = await fetchFirestoreLiveBoard(shareCode);
    if (fsLive.ok && fsLive.snapshot) {
      if (since && since > 0 && fsLive.snapshot.updatedAt <= since) {
        return { ok: true, notModified: true };
      }
      return { ok: true, notModified: false, snapshot: fsLive.snapshot };
    }
    return {
      ok: false,
      notFound: fsLive.notFound,
      message: fsLive.message || '실시간 현황을 불러오지 못했습니다.',
    };
  } catch {
    return { ok: false, message: '네트워크 연결을 확인해주세요.' };
  }
}

export function subscribeLiveBoardStream(
  shareCode: string,
  onSnapshot: (snapshot: LiveBoardSnapshot) => void,
  onRotated?: () => void
): () => void {
  if (shareCode.startsWith('n_')) {
    let disposed = false;
    let lastUpdatedAt = 0;
    let inFlight = false;
    let pendingRefresh = false;
    let sseConnected = false;
    let es: EventSource | null = null;
    let fallbackTicks = 0;

    const tick = async () => {
      if (disposed) return;
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      try {
        do {
          pendingRefresh = false;
          const res = await fetchLiveBoardSnapshot(shareCode, lastUpdatedAt || undefined);
          if (disposed) return;
          if (res.notFound) {
            onRotated?.();
            return;
          }
          if (res.ok && !res.notModified && res.snapshot) {
            lastUpdatedAt = res.snapshot.updatedAt;
            onSnapshot(res.snapshot);
          }
        } while (pendingRefresh && !disposed);
      } finally {
        inFlight = false;
      }
    };

    if (typeof window !== 'undefined' && typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(`/api/public/live-board/${encodeURIComponent(shareCode)}/stream`);
        es.addEventListener('ready', (rawEvt) => {
          sseConnected = true;
          try {
            const parsed = JSON.parse((rawEvt as MessageEvent).data) as { serverNow?: number };
            if (typeof parsed.serverNow === 'number') {
              syncServerClockFromResponse(parsed.serverNow);
            }
          } catch {
            // ignore
          }
        });
        es.addEventListener('ping', (rawEvt) => {
          try {
            const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
              ts?: number;
              serverNow?: number;
            };
            const srvNow =
              typeof parsed.serverNow === 'number'
                ? parsed.serverNow
                : typeof parsed.ts === 'number'
                ? parsed.ts
                : undefined;
            if (typeof srvNow === 'number') {
              syncServerClockFromResponse(srvNow);
            }
          } catch {
            // ignore
          }
        });
        es.addEventListener('board_updated', (rawEvt) => {
          try {
            const parsed = JSON.parse((rawEvt as MessageEvent).data) as { serverNow?: number };
            if (typeof parsed.serverNow === 'number') {
              syncServerClockFromResponse(parsed.serverNow);
            }
          } catch {
            // ignore
          }
          if (!disposed) {
            void tick();
          }
        });
        es.onerror = () => {
          sseConnected = false;
        };
      } catch {
        sseConnected = false;
      }
    }

    void tick();
    const timer = window.setInterval(() => {
      if (disposed) return;
      fallbackTicks += 1;
      // SSE 정상 연결 시에는 10초 안전 확인, 미연결 시 2초 폴백
      if (!sseConnected || fallbackTicks % 5 === 0) {
        void tick();
      }
    }, 2000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      if (es) {
        try {
          es.close();
        } catch {
          // ignore
        }
      }
    };
  }
  return subscribeFirestoreLiveBoard(shareCode, onSnapshot, onRotated);
}

let lastSyncedAppInstallKey: string | null = null;

/**
 * 현재 기기의 앱 설치 실행 상태(PWA/TWA/APK 여부)를 로그인된 회원 DB에 동기화
 * - 동일한 (userId, installed, runtimeType) 조합은 메모리에서 중복 전송을 차단해 DB 할당량 보호
 * - 다른 기기의 앱 설치 버튼 노출 여부는 각 기기 실시간 감지를 따르므로 멀티 기기 설치를 방해하지 않음
 */
export async function syncAppInstallStatusToDb(payload: {
  installed: boolean;
  runtimeType: string;
  installedAt?: number | null;
}): Promise<boolean> {
  const currentUser = getStoredAuthUser();
  if (!currentUser) return false;

  const dedupKey = `${currentUser.id}::${payload.installed ? '1' : '0'}::${payload.runtimeType}`;
  if (lastSyncedAppInstallKey === dedupKey) {
    return true;
  }

  if (isLocalAccountId(currentUser.id)) {
    try {
      const res = await fetch('/api/native/app-install-status', {
        method: 'PATCH',
        headers: buildNativeAuthHeaders(true),
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          installed: payload.installed,
          runtimeType: payload.runtimeType,
          ...(typeof payload.installedAt === 'number' && payload.installedAt > 0
            ? { installedAt: payload.installedAt }
            : {}),
        }),
      });
      if (res.ok) {
        lastSyncedAppInstallKey = dedupKey;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  try {
    await auth.authStateReady();
  } catch {
    // ignore
  }
  if (!isFirebaseSessionActive(currentUser.id)) {
    return false;
  }

  try {
    const result = await updateFirestoreAppInstallStatus(currentUser.id, payload);
    if (result.ok) {
      lastSyncedAppInstallKey = dedupKey;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
