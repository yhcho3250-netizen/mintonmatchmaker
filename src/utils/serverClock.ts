/**
 * Unified Server Clock Synchronization Utility
 *
 * Ensures every device (Android APK, Mobile Browser, PWA, Desktop Browser, and QR Live Share viewers)
 * calculates court match elapsed time (`startedAt` -> `mm:ss`) and real-time voice announcement
 * cursors against the SAME authoritative server UTC clock instead of raw local device `Date.now()`.
 */

type ClockListener = () => void;

const listeners = new Set<ClockListener>();

// Offset in milliseconds: serverEpochMs - localDateNowMs
let serverClockOffsetMs = 0;
let hasSyncedOnce = false;
let bestRttMs = Number.POSITIVE_INFINITY;
let lastFullSyncAtMs = 0;
let inFlightSyncPromise: Promise<number> | null = null;
let autoLifecycleBound = false;

const RESYNC_INTERVAL_MS = 5 * 60 * 1000; // Re-calibrate at most every 5 minutes during active use
const WAKE_RESYNC_MIN_GAP_MS = 45 * 1000; // Re-calibrate after sleep/visibility wake if >45s old
const MAX_ACCEPTED_RTT_MS = 4000;
const NOTIFY_SHIFT_THRESHOLD_MS = 250;

function notifyClockListeners(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // isolate subscriber errors
    }
  });
}

/**
 * Returns the current UTC epoch timestamp in milliseconds aligned to the server clock.
 */
export function getServerNow(): number {
  return Math.round(Date.now() + serverClockOffsetMs);
}

/**
 * Returns the current estimated offset (`serverNow - localDateNow`) in milliseconds.
 */
export function getServerClockOffsetMs(): number {
  return serverClockOffsetMs;
}

/**
 * Returns true once at least one authoritative server timestamp has been observed.
 */
export function isServerClockSynced(): boolean {
  return hasSyncedOnce;
}

/**
 * Subscribes to server clock offset calibration updates.
 * Components like CourtElapsedTimer subscribe so they snap to the exact synchronized
 * second immediately once calibration completes.
 */
export function subscribeServerClock(listener: ClockListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Calibrates the local offset using a server-provided epoch timestamp (`serverNow`).
 * When `requestStartedAtMs` is provided, compensates for half the round-trip latency (RTT / 2).
 */
export function syncServerClockFromResponse(
  serverNow: number,
  requestStartedAtMs?: number
): void {
  if (typeof serverNow !== 'number' || !Number.isFinite(serverNow) || serverNow < 1_577_836_800_000) {
    return;
  }

  const receivedAtMs = Date.now();
  const hasRtt =
    typeof requestStartedAtMs === 'number' &&
    Number.isFinite(requestStartedAtMs) &&
    requestStartedAtMs > 0 &&
    receivedAtMs >= requestStartedAtMs;

  const rttMs = hasRtt ? Math.min(receivedAtMs - requestStartedAtMs, MAX_ACCEPTED_RTT_MS) : 0;

  // Ignore very slow responses when we already have a much tighter RTT sample,
  // unless the device clock clearly jumped (e.g. OS sleep/NTP adjustment > 2s).
  const estimatedServerNowAtReceive = serverNow + Math.round(rttMs / 2);
  const candidateOffsetMs = estimatedServerNowAtReceive - receivedAtMs;
  const shiftFromCurrent = Math.abs(candidateOffsetMs - serverClockOffsetMs);

  if (
    hasSyncedOnce &&
    hasRtt &&
    rttMs > Math.max(bestRttMs * 3, 1200) &&
    shiftFromCurrent < 2000
  ) {
    return;
  }

  const prevOffset = serverClockOffsetMs;
  const wasSynced = hasSyncedOnce;

  if (!hasSyncedOnce || shiftFromCurrent >= 1500 || (hasRtt && rttMs <= bestRttMs)) {
    serverClockOffsetMs = candidateOffsetMs;
    if (hasRtt) {
      bestRttMs = Math.min(bestRttMs, rttMs);
    }
  } else {
    // Gentle exponential smoothing for small network jitter (< 1.5s)
    serverClockOffsetMs = Math.round(serverClockOffsetMs * 0.7 + candidateOffsetMs * 0.3);
  }

  hasSyncedOnce = true;

  if (!wasSynced || Math.abs(serverClockOffsetMs - prevOffset) >= NOTIFY_SHIFT_THRESHOLD_MS) {
    notifyClockListeners();
  }
}

/**
 * Performs a lightweight GET /api/server-time request to calibrate the device's clock offset.
 * Deduplicates concurrent calls and throttles automatic refreshes.
 */
export async function ensureServerClockSynced(force = false): Promise<number> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return serverClockOffsetMs;
  }

  const now = Date.now();
  if (!force && hasSyncedOnce && now - lastFullSyncAtMs < RESYNC_INTERVAL_MS) {
    return serverClockOffsetMs;
  }

  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = (async () => {
    try {
      const startedAt = Date.now();
      const res = await fetch('/api/server-time', {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return serverClockOffsetMs;
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        serverNow?: number;
      } | null;
      if (body?.ok && typeof body.serverNow === 'number') {
        lastFullSyncAtMs = Date.now();
        syncServerClockFromResponse(body.serverNow, startedAt);
      }
    } catch {
      // Non-fatal: piggybacked server timestamps from SSE/API responses will still calibrate
    } finally {
      inFlightSyncPromise = null;
    }
    return serverClockOffsetMs;
  })();

  return inFlightSyncPromise;
}

/**
 * Binds automatic browser wake/online re-calibration once per window lifecycle.
 */
export function initServerClockAutoSync(): void {
  if (typeof window === 'undefined' || autoLifecycleBound) return;
  autoLifecycleBound = true;

  void ensureServerClockSynced(false);

  const handleWake = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (Date.now() - lastFullSyncAtMs >= WAKE_RESYNC_MIN_GAP_MS) {
      void ensureServerClockSynced(true);
    }
  };

  window.addEventListener('online', handleWake);
  window.addEventListener('pageshow', handleWake);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleWake);
  }
}

/**
 * Test-only helper to reset singleton state cleanly between test cases.
 */
export function resetServerClockForTest(): void {
  serverClockOffsetMs = 0;
  hasSyncedOnce = false;
  bestRttMs = Number.POSITIVE_INFINITY;
  lastFullSyncAtMs = 0;
  inFlightSyncPromise = null;
}
