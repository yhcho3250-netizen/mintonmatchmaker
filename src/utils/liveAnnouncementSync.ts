import {
  getStoredAuthUser,
  fetchOrCreateLiveShareCode,
  buildAuthenticatedApiHeaders,
} from './authStorage';
import {
  getServerNow,
  isServerClockSynced,
  syncServerClockFromResponse,
  ensureServerClockSynced,
} from './serverClock';

export interface LiveCourtAnnouncementEvent {
  eventId: string;
  shareCode?: string;
  userId?: string;
  senderClientId?: string;
  action: 'announce' | 'stop';
  matchId: string;
  courtName?: string;
  courtNumber?: number;
  playerNames: string[];
  displayText: string;
  timestamp: number;
}

const LIVE_BROADCAST_CHANNEL_NAME = 'minton_live_announcement_v1';
const ACCOUNT_BROADCAST_CHANNEL_NAME = 'minton_account_announcement_v1';
const SHARE_CODE_STORAGE_PREFIX = 'minton_cached_live_share_code_v1:';
const FALLBACK_POLL_INTERVAL_MS = 2000;
const HIDDEN_FALLBACK_POLL_INTERVAL_MS = 4000;
const SSE_WATCHDOG_INTERVAL_MS = 5000;
const SSE_STALE_TIMEOUT_MS = 30000;
const STALE_EVENT_GRACE_MS = 4500;
const MAX_LIVE_EVENT_AGE_MS = 45000;
const MAX_SEEN_EVENT_IDS = 100;

// Unique per browser tab/window instance so the originating tab never echoes its own broadcast
const ANNOUNCEMENT_CLIENT_ID = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

// Tab-level dedup so if both AccountVoiceAnnouncementSync and LiveBoardView preview exist in the same tab,
// a given announcement eventId only triggers audio once per tab.
const tabHandledEventIds = new Set<string>();

export function claimAnnouncementEventForTab(eventId: string): boolean {
  if (!eventId) return true;
  if (tabHandledEventIds.has(eventId)) return false;
  tabHandledEventIds.add(eventId);
  while (tabHandledEventIds.size > MAX_SEEN_EVENT_IDS) {
    const first = tabHandledEventIds.values().next().value;
    if (first === undefined) break;
    tabHandledEventIds.delete(first);
  }
  return true;
}

let cachedUserId: string | null = null;
let cachedShareCode: string | null = null;
let inflightShareCodePromise: Promise<string | null> | null = null;

export function setCachedOrganizerShareCode(userId: string, shareCode: string): void {
  if (!userId || !shareCode) return;
  cachedUserId = userId;
  cachedShareCode = shareCode;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(`${SHARE_CODE_STORAGE_PREFIX}${userId}`, shareCode);
    } catch {
      // Ignore storage errors
    }
  }
}

export function clearCachedOrganizerShareCode(): void {
  cachedUserId = null;
  cachedShareCode = null;
  inflightShareCodePromise = null;
}

export function getCachedOrganizerShareCodeSync(): string | null {
  const user = getStoredAuthUser();
  if (!user?.id) {
    clearCachedOrganizerShareCode();
    return null;
  }

  if (cachedUserId === user.id && cachedShareCode) {
    return cachedShareCode;
  }

  if (typeof window !== 'undefined') {
    try {
      const fromStorage = window.sessionStorage.getItem(`${SHARE_CODE_STORAGE_PREFIX}${user.id}`);
      if (fromStorage && fromStorage.length >= 6) {
        cachedUserId = user.id;
        cachedShareCode = fromStorage;
        return fromStorage;
      }
    } catch {
      // Ignore storage errors
    }
  }

  return null;
}

/**
 * Resolves the currently logged-in organizer's live QR shareCode (cached per user session).
 * Returns null if the user is not logged in.
 */
export async function resolveOrganizerShareCode(): Promise<string | null> {
  const user = getStoredAuthUser();
  if (!user?.id) {
    clearCachedOrganizerShareCode();
    return null;
  }

  const syncCached = getCachedOrganizerShareCodeSync();
  if (syncCached) return syncCached;

  if (inflightShareCodePromise) {
    return inflightShareCodePromise;
  }

  const targetUserId = user.id;
  inflightShareCodePromise = fetchOrCreateLiveShareCode()
    .then((res) => {
      if (res.success && res.shareCode) {
        setCachedOrganizerShareCode(targetUserId, res.shareCode);
        return res.shareCode;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflightShareCodePromise = null;
    });

  return inflightShareCodePromise;
}

function generateAnnouncementEventId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `ann_${Date.now()}_${rand}`;
}

export interface PublishCourtAnnouncementInput {
  action: 'announce' | 'stop';
  matchId: string;
  courtName?: string;
  courtNumber?: number;
  playerNames: Array<string | undefined | null>;
  displayText: string;
}

async function fetchWithAuthRetry(
  url: string,
  initFactory: (headers: Record<string, string>) => RequestInit,
  includeJsonContentType: boolean
): Promise<Response | null> {
  if (typeof fetch !== 'function') return null;

  const headers = await buildAuthenticatedApiHeaders(includeJsonContentType, false);
  if (!headers) return null;

  const res = await fetch(url, initFactory(headers));
  if (res.status !== 401) {
    return res;
  }

  // Retry once with a force-refreshed Firebase ID token if an idle tab had an expired token
  const refreshedHeaders = await buildAuthenticatedApiHeaders(includeJsonContentType, true);
  if (!refreshedHeaders) return res;
  return fetch(url, initFactory(refreshedHeaders));
}

/**
 * Publishes an organizer's court voice announcement (or stop signal) simultaneously to:
 * 1) All devices logged into the SAME account (via cross-instance server SSE + Firestore relay + BroadcastChannel)
 * 2) All open QR Live Board screens (via shareCode server SSE + Firestore relay + BroadcastChannel)
 */
export async function publishCourtVoiceAnnouncement(
  input: PublishCourtAnnouncementInput
): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  const user = getStoredAuthUser();
  if (!user?.id) return false;

  const cleanNames = (input.playerNames || [])
    .map((n) => (typeof n === 'string' ? n.trim() : ''))
    .filter((n) => n.length > 0 && n !== '미상');

  const eventId = generateAnnouncementEventId();
  const timestamp = getServerNow();

  const basePayload = {
    eventId,
    senderClientId: ANNOUNCEMENT_CLIENT_ID,
    action: input.action,
    matchId: input.matchId,
    courtName: input.courtName,
    courtNumber: input.courtNumber,
    playerNames: cleanNames,
    displayText: input.displayText,
    timestamp,
  };

  // Mark as already handled on the originating tab
  claimAnnouncementEventForTab(eventId);

  // Channel 1: Same-Account multi-device + multi-tab broadcast (runs immediately, never blocked by shareCode)
  const publishToAccount = async (): Promise<boolean> => {
    const accountEvent: LiveCourtAnnouncementEvent = {
      ...basePayload,
      userId: user.id,
    };

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const channel = new BroadcastChannel(ACCOUNT_BROADCAST_CHANNEL_NAME);
        channel.postMessage(accountEvent);
        channel.close();
      } catch {
        // Ignore BroadcastChannel errors
      }
    }

    if (typeof fetch !== 'function') return false;
    const serialized = JSON.stringify(accountEvent);
    try {
      const reqStartedAt = Date.now();
      const res = await fetchWithAuthRetry(
        '/api/account/announcements',
        (headers) => ({
          method: 'POST',
          headers,
          credentials: 'same-origin',
          cache: 'no-store',
          body: serialized,
          ...(input.action === 'stop' ? { keepalive: true } : {}),
        }),
        true
      );
      if (res?.ok) {
        const body = (await res.json().catch(() => null)) as { serverNow?: number } | null;
        if (typeof body?.serverNow === 'number') {
          syncServerClockFromResponse(body.serverNow, reqStartedAt);
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  // Channel 2: QR Live Board viewers broadcast
  const publishToQrLiveBoard = async (): Promise<boolean> => {
    const shareCode = await resolveOrganizerShareCode();
    if (!shareCode) return false;

    const liveEvent: LiveCourtAnnouncementEvent = {
      ...basePayload,
      shareCode,
    };

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const channel = new BroadcastChannel(LIVE_BROADCAST_CHANNEL_NAME);
        channel.postMessage(liveEvent);
        channel.close();
      } catch {
        // Ignore BroadcastChannel errors
      }
    }

    if (typeof fetch !== 'function') return false;
    try {
      const reqStartedAt = Date.now();
      const res = await fetch(
        `/api/public/live-board/${encodeURIComponent(shareCode)}/announcements`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify(liveEvent),
          ...(input.action === 'stop' ? { keepalive: true } : {}),
        }
      );
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { serverNow?: number } | null;
        if (typeof body?.serverNow === 'number') {
          syncServerClockFromResponse(body.serverNow, reqStartedAt);
        }
      }
      return res.ok;
    } catch {
      return false;
    }
  };

  const [accountOk, qrOk] = await Promise.all([publishToAccount(), publishToQrLiveBoard()]);
  return accountOk || qrOk;
}

function normalizeIncomingAnnouncement(
  raw: unknown,
  fallbackMeta: { shareCode?: string; userId?: string }
): LiveCourtAnnouncementEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const evt = raw as Partial<LiveCourtAnnouncementEvent>;
  if (!evt.eventId || typeof evt.eventId !== 'string') return null;
  if (evt.action !== 'announce' && evt.action !== 'stop') return null;

  const ts =
    typeof evt.timestamp === 'number' && Number.isFinite(evt.timestamp)
      ? evt.timestamp
      : getServerNow();

  return {
    eventId: evt.eventId,
    shareCode: typeof evt.shareCode === 'string' ? evt.shareCode : fallbackMeta.shareCode,
    userId: typeof evt.userId === 'string' ? evt.userId : fallbackMeta.userId,
    senderClientId: typeof evt.senderClientId === 'string' ? evt.senderClientId : undefined,
    action: evt.action,
    matchId: typeof evt.matchId === 'string' ? evt.matchId : '',
    courtName: typeof evt.courtName === 'string' ? evt.courtName : undefined,
    courtNumber: typeof evt.courtNumber === 'number' ? evt.courtNumber : undefined,
    playerNames: Array.isArray(evt.playerNames)
      ? evt.playerNames.filter((n): n is string => typeof n === 'string')
      : [],
    displayText: typeof evt.displayText === 'string' ? evt.displayText : '',
    timestamp: ts,
  };
}

/**
 * Pure freshness check that operates strictly in server-synchronized time so local device
 * clock skew (e.g., Desktop PC clock ahead of server/mobile by several minutes) can NEVER
 * drop live incoming announcements.
 */
export function isAnnouncementFreshInServerTime(params: {
  source: 'sse' | 'poll' | 'broadcast';
  eventTimestamp: number;
  subscribedAtServer: number;
  serverTimeAnchored: boolean;
  currentServerNow: number;
}): boolean {
  const { source, eventTimestamp, subscribedAtServer, serverTimeAnchored, currentServerNow } = params;
  if (!Number.isFinite(eventTimestamp) || eventTimestamp <= 0) return true;

  // Real-time SSE frames pushed after ready and same-device BroadcastChannel messages are live by definition.
  // Only filter out genuinely stale replays if server clock is synced.
  if (source === 'sse' || source === 'broadcast') {
    if (!serverTimeAnchored) return true;
    return currentServerNow - eventTimestamp <= MAX_LIVE_EVENT_AGE_MS;
  }

  // Polling catch-up: compare strictly against server-anchored subscription timestamp.
  if (!serverTimeAnchored) return true;
  return eventTimestamp >= subscribedAtServer - STALE_EVENT_GRACE_MS;
}

/**
 * Subscribes a QR Live Board screen to real-time court voice announcements from the organizer.
 * Combines Server-Sent Events (SSE) with heartbeat watchdog, same-device BroadcastChannel,
 * server-clock-aligned cursors, and a cross-instance fallback poll with strict eventId deduplication.
 */
export function subscribeLiveBoardAnnouncements(
  shareCode: string,
  onEvent: (event: LiveCourtAnnouncementEvent) => void
): () => void {
  if (typeof window === 'undefined' || !shareCode) {
    return () => {};
  }

  let disposed = false;
  let sseConnected = false;
  let serverRelayActive = true;
  let lastSseActivityAt = 0;
  let hasConnectedOnce = false;

  const localSubscribedAtMs = Date.now();
  let serverTimeAnchored = isServerClockSynced();
  let subscribedAtServer = getServerNow();
  let lastSeenServerTs = serverTimeAnchored ? subscribedAtServer - STALE_EVENT_GRACE_MS : 0;
  const seenEventIds = new Set<string>();

  const anchorServerClock = (serverNow: unknown, reqStartedAt?: number) => {
    if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) return;
    syncServerClockFromResponse(serverNow, reqStartedAt);
    if (!serverTimeAnchored) {
      serverTimeAnchored = true;
      const elapsedSinceSub = Math.max(0, Date.now() - localSubscribedAtMs);
      subscribedAtServer = serverNow - elapsedSinceSub;
      if (lastSeenServerTs <= 0) {
        lastSeenServerTs = subscribedAtServer - STALE_EVENT_GRACE_MS;
      }
    }
  };

  void ensureServerClockSynced().then(() => {
    if (!disposed && !serverTimeAnchored && isServerClockSynced()) {
      const serverNow = getServerNow();
      serverTimeAnchored = true;
      const elapsedSinceSub = Math.max(0, Date.now() - localSubscribedAtMs);
      subscribedAtServer = serverNow - elapsedSinceSub;
      if (lastSeenServerTs <= 0) {
        lastSeenServerTs = subscribedAtServer - STALE_EVENT_GRACE_MS;
      }
    }
  });

  const deliver = (raw: unknown, source: 'sse' | 'poll' | 'broadcast') => {
    if (disposed) return;
    const normalized = normalizeIncomingAnnouncement(raw, { shareCode });
    if (!normalized) return;
    if (normalized.shareCode !== shareCode) return;

    if (
      !isAnnouncementFreshInServerTime({
        source,
        eventTimestamp: normalized.timestamp,
        subscribedAtServer,
        serverTimeAnchored,
        currentServerNow: getServerNow(),
      })
    ) {
      return;
    }

    // Strict idempotency guard across SSE + BroadcastChannel + fallback poll
    if (seenEventIds.has(normalized.eventId)) return;
    seenEventIds.add(normalized.eventId);
    while (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const first = seenEventIds.values().next().value;
      if (first === undefined) break;
      seenEventIds.delete(first);
    }

    if (normalized.timestamp > lastSeenServerTs) {
      lastSeenServerTs = normalized.timestamp;
    }

    onEvent(normalized);
  };

  let eventSource: EventSource | null = null;
  let pollInFlight = false;

  const pollLatest = async () => {
    if (disposed || pollInFlight || typeof fetch !== 'function') return;
    pollInFlight = true;
    try {
      const reqStartedAt = Date.now();
      const sinceParam = serverTimeAnchored && lastSeenServerTs > 0 ? lastSeenServerTs : 0;
      const res = await fetch(
        `/api/public/live-board/${encodeURIComponent(shareCode)}/announcements/latest?since=${encodeURIComponent(String(sinceParam))}`,
        { method: 'GET', cache: 'no-store' }
      );
      if (!res.ok || disposed) return;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        event?: LiveCourtAnnouncementEvent | null;
        serverNow?: number;
      } | null;
      if (typeof data?.serverNow === 'number') {
        anchorServerClock(data.serverNow, reqStartedAt);
      }
      if (data?.ok && data.event) {
        deliver(data.event, 'poll');
      }
    } catch {
      // Ignore transient network poll failures
    } finally {
      pollInFlight = false;
    }
  };

  const closeEventSource = () => {
    if (eventSource) {
      try {
        eventSource.close();
      } catch {
        // Ignore
      }
      eventSource = null;
    }
    sseConnected = false;
  };

  const connectSse = () => {
    if (disposed || typeof EventSource === 'undefined') return;
    closeEventSource();
    try {
      const streamUrl = `/api/public/live-board/${encodeURIComponent(shareCode)}/announcements/stream`;
      const es = new EventSource(streamUrl);
      eventSource = es;

      es.addEventListener('ready', (rawEvt) => {
        if (disposed || eventSource !== es) return;
        const wasReconnecting = hasConnectedOnce;
        hasConnectedOnce = true;
        sseConnected = true;
        lastSseActivityAt = Date.now();
        try {
          const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
            serverNow?: number;
            relayActive?: boolean;
          };
          anchorServerClock(parsed?.serverNow);
          if (typeof parsed?.relayActive === 'boolean') {
            serverRelayActive = parsed.relayActive;
          }
        } catch {
          // ignore
        }
        if (wasReconnecting) {
          void pollLatest();
        }
      });
      es.onopen = () => {
        if (disposed || eventSource !== es) return;
        sseConnected = true;
        lastSseActivityAt = Date.now();
      };
      es.addEventListener('ping', (rawEvt) => {
        if (disposed || eventSource !== es) return;
        sseConnected = true;
        lastSseActivityAt = Date.now();
        try {
          const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
            ts?: number;
            serverNow?: number;
            relayActive?: boolean;
          };
          anchorServerClock(parsed?.serverNow ?? parsed?.ts);
          if (typeof parsed?.relayActive === 'boolean') {
            serverRelayActive = parsed.relayActive;
          }
        } catch {
          // ignore
        }
      });
      es.onerror = () => {
        if (disposed || eventSource !== es) return;
        sseConnected = false;
      };
      es.addEventListener('announcement', (msg) => {
        if (disposed || eventSource !== es) return;
        lastSseActivityAt = Date.now();
        try {
          const parsed = JSON.parse((msg as MessageEvent).data);
          deliver(parsed, 'sse');
        } catch {
          // Ignore malformed SSE frame
        }
      });
    } catch {
      sseConnected = false;
    }
  };

  // 1) Server-Sent Events (primary real-time cross-device push)
  connectSse();

  // 2) Same-device / multi-tab instant channel
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(LIVE_BROADCAST_CHANNEL_NAME);
      channel.onmessage = (msgEvent) => {
        deliver(msgEvent.data, 'broadcast');
      };
    } catch {
      channel = null;
    }
  }

  let lastPollTickAt = 0;
  const pollTimer = window.setInterval(() => {
    if (disposed) return;
    if (sseConnected && serverRelayActive) return;
    const now = Date.now();
    const minGap =
      document.visibilityState === 'hidden'
        ? HIDDEN_FALLBACK_POLL_INTERVAL_MS
        : FALLBACK_POLL_INTERVAL_MS;
    if (now - lastPollTickAt >= minGap - 100) {
      lastPollTickAt = now;
      void pollLatest();
    }
  }, FALLBACK_POLL_INTERVAL_MS);

  const watchdogTimer = window.setInterval(() => {
    if (disposed) return;
    if (sseConnected && lastSseActivityAt > 0 && Date.now() - lastSseActivityAt > SSE_STALE_TIMEOUT_MS) {
      closeEventSource();
      void pollLatest();
      connectSse();
    }
  }, SSE_WATCHDOG_INTERVAL_MS);

  const handleWake = () => {
    if (disposed) return;
    void pollLatest();
    if (!sseConnected) {
      connectSse();
    }
  };
  const handleVisibility = () => {
    if (!disposed && document.visibilityState === 'visible') {
      handleWake();
    }
  };
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleWake);
  window.addEventListener('online', handleWake);
  window.addEventListener('pageshow', handleWake);

  return () => {
    disposed = true;
    window.clearInterval(pollTimer);
    window.clearInterval(watchdogTimer);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', handleWake);
    window.removeEventListener('online', handleWake);
    window.removeEventListener('pageshow', handleWake);
    closeEventSource();
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore
      }
      channel = null;
    }
  };
}

/**
 * Subscribes a logged-in device to real-time court voice announcements broadcast from
 * ANY OTHER device or tab logged into the SAME account (Mobile APK <-> Mobile Browser <-> Desktop Browser).
 * Uses cross-instance HMAC-signed single-use SSE tickets, server-side Firestore real-time relay,
 * named ping heartbeat watchdog, BroadcastChannel, and authenticated catch-up polling.
 */
export function subscribeAccountVoiceAnnouncements(
  userId: string,
  onEvent: (event: LiveCourtAnnouncementEvent) => void
): () => void {
  if (typeof window === 'undefined' || !userId) {
    return () => {};
  }

  let disposed = false;
  let sseConnected = false;
  let serverRelayActive = true;
  let sseConnecting = false;
  let lastSseActivityAt = 0;
  let hasConnectedOnce = false;
  let eventSource: EventSource | null = null;
  let reconnectTimer: number | null = null;
  let reconnectAttempt = 0;

  const localSubscribedAtMs = Date.now();
  let serverTimeAnchored = isServerClockSynced();
  let subscribedAtServer = getServerNow();
  let lastSeenServerTs = serverTimeAnchored ? subscribedAtServer - STALE_EVENT_GRACE_MS : 0;
  const seenEventIds = new Set<string>();

  const anchorServerClock = (serverNow: unknown, reqStartedAt?: number) => {
    if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) return;
    syncServerClockFromResponse(serverNow, reqStartedAt);
    if (!serverTimeAnchored) {
      serverTimeAnchored = true;
      const elapsedSinceSub = Math.max(0, Date.now() - localSubscribedAtMs);
      subscribedAtServer = serverNow - elapsedSinceSub;
      if (lastSeenServerTs <= 0) {
        lastSeenServerTs = subscribedAtServer - STALE_EVENT_GRACE_MS;
      }
    }
  };

  void ensureServerClockSynced().then(() => {
    if (!disposed && !serverTimeAnchored && isServerClockSynced()) {
      const serverNow = getServerNow();
      serverTimeAnchored = true;
      const elapsedSinceSub = Math.max(0, Date.now() - localSubscribedAtMs);
      subscribedAtServer = serverNow - elapsedSinceSub;
      if (lastSeenServerTs <= 0) {
        lastSeenServerTs = subscribedAtServer - STALE_EVENT_GRACE_MS;
      }
    }
  });

  const deliver = (raw: unknown, source: 'sse' | 'poll' | 'broadcast') => {
    if (disposed) return;
    const normalized = normalizeIncomingAnnouncement(raw, { userId });
    if (!normalized) return;
    if (normalized.userId && normalized.userId !== userId) return;

    // Never echo back to the originating tab/device that already played locally
    if (normalized.senderClientId === ANNOUNCEMENT_CLIENT_ID) return;

    if (
      !isAnnouncementFreshInServerTime({
        source,
        eventTimestamp: normalized.timestamp,
        subscribedAtServer,
        serverTimeAnchored,
        currentServerNow: getServerNow(),
      })
    ) {
      return;
    }

    // Strict idempotency guard across SSE + BroadcastChannel + fallback poll
    if (seenEventIds.has(normalized.eventId)) return;
    seenEventIds.add(normalized.eventId);
    while (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const first = seenEventIds.values().next().value;
      if (first === undefined) break;
      seenEventIds.delete(first);
    }

    if (normalized.timestamp > lastSeenServerTs) {
      lastSeenServerTs = normalized.timestamp;
    }

    onEvent(normalized);
  };

  let pollInFlight = false;
  const pollLatest = async () => {
    if (disposed || pollInFlight || typeof fetch !== 'function') return;
    pollInFlight = true;
    try {
      const reqStartedAt = Date.now();
      const sinceParam = serverTimeAnchored && lastSeenServerTs > 0 ? lastSeenServerTs : 0;
      const res = await fetchWithAuthRetry(
        `/api/account/announcements/latest?since=${encodeURIComponent(String(sinceParam))}`,
        (headers) => ({
          method: 'GET',
          headers,
          credentials: 'same-origin',
          cache: 'no-store',
        }),
        false
      );
      if (!res?.ok || disposed) return;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        event?: LiveCourtAnnouncementEvent | null;
        serverNow?: number;
      } | null;
      if (typeof data?.serverNow === 'number') {
        anchorServerClock(data.serverNow, reqStartedAt);
      }
      if (data?.ok && data.event) {
        deliver(data.event, 'poll');
      }
    } catch {
      // Ignore transient network poll failures
    } finally {
      pollInFlight = false;
    }
  };

  const closeEventSource = () => {
    if (eventSource) {
      try {
        eventSource.close();
      } catch {
        // Ignore
      }
      eventSource = null;
    }
    sseConnected = false;
  };

  const scheduleReconnect = (immediateDelayMs?: number) => {
    if (disposed || reconnectTimer !== null) return;
    const delayMs =
      immediateDelayMs !== undefined
        ? immediateDelayMs
        : Math.min(10000, 800 * Math.pow(1.5, reconnectAttempt));
    reconnectAttempt += 1;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      if (!disposed) {
        void connectSse();
      }
    }, delayMs);
  };

  const connectSse = async () => {
    if (disposed || sseConnecting || typeof EventSource === 'undefined' || typeof fetch !== 'function') {
      return;
    }
    sseConnecting = true;
    closeEventSource();

    try {
      const ticketReqStartedAt = Date.now();
      const ticketRes = await fetchWithAuthRetry(
        '/api/account/announcements/stream-ticket',
        (headers) => ({
          method: 'POST',
          headers,
          credentials: 'same-origin',
          cache: 'no-store',
        }),
        false
      );

      if (disposed) return;
      if (!ticketRes || !ticketRes.ok) {
        scheduleReconnect(reconnectAttempt === 0 ? 600 : undefined);
        return;
      }

      const ticketJson = (await ticketRes.json().catch(() => null)) as {
        success?: boolean;
        ticket?: string;
        serverNow?: number;
      } | null;

      if (typeof ticketJson?.serverNow === 'number') {
        anchorServerClock(ticketJson.serverNow, ticketReqStartedAt);
      }

      if (disposed || !ticketJson?.success || !ticketJson.ticket) {
        scheduleReconnect();
        return;
      }

      const streamUrl = `/api/account/announcements/stream?ticket=${encodeURIComponent(ticketJson.ticket)}`;
      const es = new EventSource(streamUrl);
      eventSource = es;

      es.addEventListener('ready', (rawEvt) => {
        if (disposed || eventSource !== es) return;
        const wasReconnecting = hasConnectedOnce;
        hasConnectedOnce = true;
        sseConnected = true;
        lastSseActivityAt = Date.now();
        reconnectAttempt = 0;
        try {
          const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
            serverNow?: number;
            relayActive?: boolean;
          };
          anchorServerClock(parsed?.serverNow);
          if (typeof parsed?.relayActive === 'boolean') {
            serverRelayActive = parsed.relayActive;
          }
        } catch {
          // ignore
        }
        // Catch up any announcement emitted while connecting/reconnecting
        if (wasReconnecting || !serverRelayActive) {
          void pollLatest();
        }
      });

      es.onopen = () => {
        if (disposed || eventSource !== es) return;
        sseConnected = true;
        lastSseActivityAt = Date.now();
        reconnectAttempt = 0;
      };

      es.addEventListener('ping', (rawEvt) => {
        if (disposed || eventSource !== es) return;
        sseConnected = true;
        lastSseActivityAt = Date.now();
        try {
          const parsed = JSON.parse((rawEvt as MessageEvent).data) as {
            ts?: number;
            serverNow?: number;
            relayActive?: boolean;
          };
          anchorServerClock(parsed?.serverNow ?? parsed?.ts);
          if (typeof parsed?.relayActive === 'boolean') {
            serverRelayActive = parsed.relayActive;
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('announcement', (msg) => {
        if (disposed || eventSource !== es) return;
        lastSseActivityAt = Date.now();
        try {
          const parsed = JSON.parse((msg as MessageEvent).data);
          deliver(parsed, 'sse');
        } catch {
          // Ignore malformed SSE frame
        }
      });

      es.onerror = () => {
        if (disposed || eventSource !== es) return;
        // Close and re-issue a fresh signed ticket instead of letting EventSource retry a spent ticket
        closeEventSource();
        scheduleReconnect();
      };
    } catch {
      if (!disposed) {
        scheduleReconnect();
      }
    } finally {
      sseConnecting = false;
    }
  };

  // 1) Primary real-time cross-device SSE connection
  void connectSse();

  // 2) Same-device / multi-tab instant channel
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(ACCOUNT_BROADCAST_CHANNEL_NAME);
      channel.onmessage = (msgEvent) => {
        deliver(msgEvent.data, 'broadcast');
      };
    } catch {
      channel = null;
    }
  }

  // 3) Fallback poll whenever SSE is disconnected OR server-side cross-instance Firestore relay is inactive
  let lastPollTickAt = 0;
  const pollTimer = window.setInterval(() => {
    if (disposed) return;
    if (sseConnected && serverRelayActive) return;
    const now = Date.now();
    const minGap =
      document.visibilityState === 'hidden'
        ? HIDDEN_FALLBACK_POLL_INTERVAL_MS
        : FALLBACK_POLL_INTERVAL_MS;
    if (now - lastPollTickAt >= minGap - 100) {
      lastPollTickAt = now;
      void pollLatest();
    }
  }, FALLBACK_POLL_INTERVAL_MS);

  // 4) SSE heartbeat watchdog: detects silently dropped Desktop proxy/sleep connections
  const watchdogTimer = window.setInterval(() => {
    if (disposed) return;
    if (sseConnected && lastSseActivityAt > 0 && Date.now() - lastSseActivityAt > SSE_STALE_TIMEOUT_MS) {
      closeEventSource();
      void pollLatest();
      reconnectAttempt = 0;
      void connectSse();
    }
  }, SSE_WATCHDOG_INTERVAL_MS);

  const handleWake = () => {
    if (disposed) return;
    void pollLatest();
    if (!sseConnected && !sseConnecting) {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
      void connectSse();
    }
  };

  const handleVisibility = () => {
    if (!disposed && document.visibilityState === 'visible') {
      handleWake();
    }
  };

  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleWake);
  window.addEventListener('online', handleWake);
  window.addEventListener('pageshow', handleWake);

  return () => {
    disposed = true;
    window.clearInterval(pollTimer);
    window.clearInterval(watchdogTimer);
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', handleWake);
    window.removeEventListener('online', handleWake);
    window.removeEventListener('pageshow', handleWake);
    closeEventSource();
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore
      }
      channel = null;
    }
  };
}
