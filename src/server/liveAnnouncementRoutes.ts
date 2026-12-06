import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { adminAuth, adminDb } from '../lib/firebase-admin.ts';
import {
  ensureSigningSecretLoaded,
  extractNativeSessionFromRequest,
} from './nativeAuthRoutes.ts';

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

interface RelayFirestoreDoc extends LiveCourtAnnouncementEvent {
  originInstanceId: string;
  relayedAt: number;
}

interface SignedTicketPayload {
  uid: string;
  exp: number;
  nonce: string;
}

const VALID_SHARE_CODE_REGEX = /^[a-zA-Z0-9_-]{6,80}$/;
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{4,80}$/;
const EVENT_TTL_MS = 60 * 1000;
const LATEST_POLL_FRESH_MS = 30 * 1000;
const MAX_ROOMS_CACHED = 500;
const SSE_HEARTBEAT_MS = 18 * 1000;
const STREAM_TICKET_TTL_MS = 60 * 1000;
const MAX_CONSUMED_TICKETS = 4000;
const FIRESTORE_POLL_COOLDOWN_MS = 900;
const FIRESTORE_ERROR_COOLDOWN_MS = 15 * 1000;
const FIRESTORE_RELAY_FRESH_WINDOW_MS = 30 * 1000;
const RECENT_REPLAY_ON_CONNECT_MS = 4000;

const ACCOUNT_VOICE_COLLECTION = 'nativeVoiceAnnouncements';
const QR_VOICE_COLLECTION = 'nativeQrVoiceAnnouncements';

// Unique ID for this Node.js container instance to avoid re-broadcasting our own Firestore writes locally
const SERVER_INSTANCE_ID = `srv_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

// QR Live Board rooms (keyed by shareCode)
const roomSubscribers = new Map<string, Set<Response>>();
const latestRoomEvents = new Map<string, LiveCourtAnnouncementEvent>();

// Authenticated Same-Account rooms (keyed by verified server-side userId)
const accountSubscribers = new Map<string, Set<Response>>();
const latestAccountEvents = new Map<string, LiveCourtAnnouncementEvent>();

// Bounded local replay-prevention map for single-use signed SSE tickets (nonce -> expiresAt)
const consumedTicketNonces = new Map<string, number>();

// Ref-counted Firestore onSnapshot listeners keyed by `${collectionName}:${docId}`
const activeRelayWatchers = new Map<string, () => void>();
const lastFirestoreReadAt = new Map<string, number>();
let firestoreRelayDisabledUntil = 0;

function isFirestoreRelayAvailable(): boolean {
  return Date.now() >= firestoreRelayDisabledUntil;
}

function handleFirestoreRelayError(context: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (/resource-exhausted|quota|permission-denied|unauthenticated/i.test(msg)) {
    firestoreRelayDisabledUntil = Date.now() + FIRESTORE_ERROR_COOLDOWN_MS;
  }
  console.warn(`[LiveAnnouncement Firestore relay] ${context}:`, msg);
}

function encodeRelayDocId(rawKey: string): string {
  const safe = rawKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  if (safe && safe !== '.' && safe !== '..') {
    return safe;
  }
  return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 48);
}

function pruneMapByTimestamp(
  map: Map<string, LiveCourtAnnouncementEvent>,
  ttlMs: number,
  maxSize: number
): void {
  const now = Date.now();
  map.forEach((evt, key) => {
    if (now - evt.timestamp > ttlMs) {
      map.delete(key);
    }
  });
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function pruneConsumedTickets(): void {
  const now = Date.now();
  consumedTicketNonces.forEach((expiresAt, nonce) => {
    if (expiresAt <= now) {
      consumedTicketNonces.delete(nonce);
    }
  });
  while (consumedTicketNonces.size > MAX_CONSUMED_TICKETS) {
    const oldestKey = consumedTicketNonces.keys().next().value;
    if (oldestKey === undefined) break;
    consumedTicketNonces.delete(oldestKey);
  }
}

function signTicketPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac('sha256', `${secret}:voice-stream-ticket-v1`)
    .update(payloadB64)
    .digest('base64url');
}

async function createSignedStreamTicket(userId: string): Promise<{
  ticket: string;
  expiresAt: number;
}> {
  const secret = await ensureSigningSecretLoaded();
  const expiresAt = Date.now() + STREAM_TICKET_TTL_MS;
  const payload: SignedTicketPayload = {
    uid: userId,
    exp: expiresAt,
    nonce: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signTicketPayload(payloadB64, secret);
  return {
    ticket: `v1.${payloadB64}.${sig}`,
    expiresAt,
  };
}

async function verifyAndConsumeSignedStreamTicket(rawTicket: string): Promise<string | null> {
  if (!rawTicket || !rawTicket.startsWith('v1.') || rawTicket.length > 512) {
    return null;
  }
  const parts = rawTicket.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const secret = await ensureSigningSecretLoaded();
  const expectedSig = signTicketPayload(payloadB64, secret);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<SignedTicketPayload>;
    if (
      !decoded ||
      typeof decoded.uid !== 'string' ||
      !decoded.uid ||
      typeof decoded.exp !== 'number' ||
      decoded.exp <= Date.now() ||
      typeof decoded.nonce !== 'string' ||
      !decoded.nonce
    ) {
      return null;
    }

    pruneConsumedTickets();
    if (consumedTicketNonces.has(decoded.nonce)) {
      return null;
    }
    consumedTicketNonces.set(decoded.nonce, decoded.exp);
    return decoded.uid;
  } catch {
    return null;
  }
}

function broadcastToSubscribers(
  registry: Map<string, Set<Response>>,
  roomKey: string,
  event: LiveCourtAnnouncementEvent
): number {
  const subscribers = registry.get(roomKey);
  if (!subscribers || subscribers.size === 0) return 0;

  const payload = `id: ${event.eventId}\nevent: announcement\ndata: ${JSON.stringify(event)}\n\n`;
  let delivered = 0;

  subscribers.forEach((clientRes) => {
    try {
      if (clientRes.writableEnded || clientRes.destroyed) {
        subscribers.delete(clientRes);
        return;
      }
      clientRes.write(payload);
      delivered += 1;
    } catch {
      subscribers.delete(clientRes);
    }
  });

  if (subscribers.size === 0) {
    registry.delete(roomKey);
  }

  return delivered;
}

function parseRelayDocToEvent(
  data: Record<string, unknown> | undefined
): (LiveCourtAnnouncementEvent & { originInstanceId?: string }) | null {
  if (!data || typeof data !== 'object') return null;
  const eventId = typeof data.eventId === 'string' ? data.eventId.trim() : '';
  const action = data.action === 'stop' ? 'stop' : data.action === 'announce' ? 'announce' : null;
  const timestamp =
    typeof data.timestamp === 'number' && Number.isFinite(data.timestamp) ? data.timestamp : 0;
  if (!eventId || !action || !timestamp) return null;

  return {
    eventId,
    shareCode: typeof data.shareCode === 'string' ? data.shareCode : undefined,
    userId: typeof data.userId === 'string' ? data.userId : undefined,
    senderClientId: typeof data.senderClientId === 'string' ? data.senderClientId : undefined,
    action,
    matchId: typeof data.matchId === 'string' ? data.matchId : '',
    courtName: typeof data.courtName === 'string' ? data.courtName : undefined,
    courtNumber: typeof data.courtNumber === 'number' ? data.courtNumber : undefined,
    playerNames: Array.isArray(data.playerNames)
      ? data.playerNames.filter((n): n is string => typeof n === 'string')
      : [],
    displayText: typeof data.displayText === 'string' ? data.displayText : '',
    timestamp,
    originInstanceId:
      typeof data.originInstanceId === 'string' ? data.originInstanceId : undefined,
  };
}

/**
 * Publishes an announcement event to Firestore so ALL Cloud Run instances and environments
 * (e.g., Mobile APK/browser on ais-pre -> Desktop browser on ais-dev or another container)
 * immediately receive and fan out the event over their local SSE connections.
 */
function persistRelayEventToFirestore(
  collectionName: string,
  roomKey: string,
  event: LiveCourtAnnouncementEvent
): void {
  if (!isFirestoreRelayAvailable()) return;
  const docId = encodeRelayDocId(roomKey);
  const payload: RelayFirestoreDoc = {
    ...event,
    originInstanceId: SERVER_INSTANCE_ID,
    relayedAt: Date.now(),
  };
  const cleanPayload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v !== undefined) {
      cleanPayload[k] = v;
    }
  }

  void adminDb
    .collection(collectionName)
    .doc(docId)
    .set(cleanPayload)
    .catch((err) => {
      handleFirestoreRelayError(`write ${collectionName}/${docId}`, err);
    });
}

async function fetchLatestRelayEventFromFirestore(
  collectionName: string,
  roomKey: string,
  latestMap: Map<string, LiveCourtAnnouncementEvent>
): Promise<LiveCourtAnnouncementEvent | null> {
  if (!isFirestoreRelayAvailable()) return null;
  const docId = encodeRelayDocId(roomKey);
  const cacheKey = `${collectionName}:${docId}`;
  const now = Date.now();
  const lastRead = lastFirestoreReadAt.get(cacheKey) || 0;
  if (now - lastRead < FIRESTORE_POLL_COOLDOWN_MS) {
    return latestMap.get(roomKey) || null;
  }
  lastFirestoreReadAt.set(cacheKey, now);
  if (lastFirestoreReadAt.size > MAX_ROOMS_CACHED * 2) {
    const oldest = lastFirestoreReadAt.keys().next().value;
    if (oldest !== undefined) lastFirestoreReadAt.delete(oldest);
  }

  try {
    const snap = await adminDb.collection(collectionName).doc(docId).get();
    if (!snap.exists) return null;
    const parsed = parseRelayDocToEvent(snap.data() as Record<string, unknown> | undefined);
    if (!parsed) return null;
    const { originInstanceId: _ignored, ...cleanEvent } = parsed;
    const existing = latestMap.get(roomKey);
    if (!existing || cleanEvent.timestamp >= existing.timestamp) {
      latestMap.set(roomKey, cleanEvent);
    }
    return latestMap.get(roomKey) || cleanEvent;
  } catch (err) {
    handleFirestoreRelayError(`read ${collectionName}/${docId}`, err);
    return null;
  }
}

function ensureFirestoreRelayWatcher(
  collectionName: string,
  roomKey: string,
  registry: Map<string, Set<Response>>,
  latestMap: Map<string, LiveCourtAnnouncementEvent>
): void {
  if (!isFirestoreRelayAvailable()) return;
  const docId = encodeRelayDocId(roomKey);
  const watcherKey = `${collectionName}:${docId}`;
  if (activeRelayWatchers.has(watcherKey)) return;

  const attachedAt = Date.now();
  let isFirstSnapshot = true;

  try {
    const unsub = adminDb
      .collection(collectionName)
      .doc(docId)
      .onSnapshot(
        (snap) => {
          const first = isFirstSnapshot;
          isFirstSnapshot = false;

          if (!snap.exists) return;
          const parsed = parseRelayDocToEvent(snap.data() as Record<string, unknown> | undefined);
          if (!parsed) return;

          const now = Date.now();
          // Skip stale historical doc on initial watcher attach
          if (first && parsed.timestamp < attachedAt - 4000) {
            return;
          }
          if (now - parsed.timestamp > FIRESTORE_RELAY_FRESH_WINDOW_MS) {
            return;
          }

          // Skip events that originated on THIS exact server instance (already broadcast locally)
          if (parsed.originInstanceId === SERVER_INSTANCE_ID) {
            return;
          }

          const existing = latestMap.get(roomKey);
          if (existing && existing.eventId === parsed.eventId) {
            return;
          }

          const { originInstanceId: _ignored, ...cleanEvent } = parsed;
          latestMap.set(roomKey, cleanEvent);
          broadcastToSubscribers(registry, roomKey, cleanEvent);
        },
        (err) => {
          activeRelayWatchers.delete(watcherKey);
          handleFirestoreRelayError(`watch ${collectionName}/${docId}`, err);
        }
      );

    activeRelayWatchers.set(watcherKey, unsub);
  } catch (err) {
    handleFirestoreRelayError(`attach ${collectionName}/${docId}`, err);
  }
}

function releaseFirestoreRelayWatcherIfIdle(
  collectionName: string,
  roomKey: string,
  registry: Map<string, Set<Response>>
): void {
  const subscribers = registry.get(roomKey);
  if (subscribers && subscribers.size > 0) return;

  const docId = encodeRelayDocId(roomKey);
  const watcherKey = `${collectionName}:${docId}`;
  const unsub = activeRelayWatchers.get(watcherKey);
  if (unsub) {
    activeRelayWatchers.delete(watcherKey);
    try {
      unsub();
    } catch {
      // ignore
    }
  }
}

function attachSseClient(
  registry: Map<string, Set<Response>>,
  latestMap: Map<string, LiveCourtAnnouncementEvent>,
  collectionName: string,
  roomKey: string,
  readyPayload: Record<string, unknown>,
  req: Request,
  res: Response
): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let subscribers = registry.get(roomKey);
  if (!subscribers) {
    subscribers = new Set<Response>();
    registry.set(roomKey, subscribers);
  }
  subscribers.add(res);

  // Attach shared cross-instance Firestore onSnapshot watcher while at least 1 local SSE client is connected
  ensureFirestoreRelayWatcher(collectionName, roomKey, registry, latestMap);
  const watcherKey = `${collectionName}:${encodeRelayDocId(roomKey)}`;

  try {
    const now = Date.now();
    // Send retry hint + ready event with authoritative serverNow & relay health so clients sync clocks immediately
    res.write(
      `retry: 2500\nevent: ready\ndata: ${JSON.stringify({
        ...readyPayload,
        serverNow: now,
        relayActive: activeRelayWatchers.has(watcherKey),
      })}\n\n`
    );

    // If a live announcement arrived moments before this SSE finished connecting, replay it immediately
    const recentEvent = latestMap.get(roomKey);
    if (recentEvent && now - recentEvent.timestamp <= RECENT_REPLAY_ON_CONNECT_MS) {
      res.write(`id: ${recentEvent.eventId}\nevent: announcement\ndata: ${JSON.stringify(recentEvent)}\n\n`);
    }
  } catch {
    subscribers.delete(res);
    if (subscribers.size === 0) {
      registry.delete(roomKey);
      releaseFirestoreRelayWatcherIfIdle(collectionName, roomKey, registry);
    }
    return;
  }

  // Named heartbeat event: keeps proxies open, re-calibrates client server clock, and auto-heals dropped Firestore watchers
  const heartbeat = setInterval(() => {
    try {
      if (res.writableEnded || res.destroyed) {
        clearInterval(heartbeat);
        const set = registry.get(roomKey);
        set?.delete(res);
        if (set && set.size === 0) {
          registry.delete(roomKey);
          releaseFirestoreRelayWatcherIfIdle(collectionName, roomKey, registry);
        }
        return;
      }
      // Self-heal cross-instance Firestore onSnapshot watcher if a prior transient error detached it
      ensureFirestoreRelayWatcher(collectionName, roomKey, registry, latestMap);
      const now = Date.now();
      res.write(
        `event: ping\ndata: ${JSON.stringify({
          ts: now,
          serverNow: now,
          relayActive: activeRelayWatchers.has(watcherKey),
        })}\n\n`
      );
    } catch {
      clearInterval(heartbeat);
      const set = registry.get(roomKey);
      set?.delete(res);
      if (set && set.size === 0) {
        registry.delete(roomKey);
        releaseFirestoreRelayWatcherIfIdle(collectionName, roomKey, registry);
      }
    }
  }, SSE_HEARTBEAT_MS);

  req.on('close', () => {
    clearInterval(heartbeat);
    const set = registry.get(roomKey);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        registry.delete(roomKey);
      }
    }
    releaseFirestoreRelayWatcherIfIdle(collectionName, roomKey, registry);
  });
}

function parseAnnouncementBody(body: Record<string, unknown> | undefined) {
  const rawAction = body?.action;
  const action: 'announce' | 'stop' = rawAction === 'stop' ? 'stop' : 'announce';
  const matchId =
    typeof body?.matchId === 'string' ? body.matchId.trim().slice(0, 100) : '';
  const courtName =
    typeof body?.courtName === 'string'
      ? body.courtName.trim().slice(0, 60)
      : undefined;
  const rawCourtNumber = body?.courtNumber;
  const courtNumber =
    typeof rawCourtNumber === 'number' && Number.isFinite(rawCourtNumber)
      ? rawCourtNumber
      : undefined;

  const rawPlayerNames = Array.isArray(body?.playerNames) ? body.playerNames : [];
  const playerNames = rawPlayerNames
    .slice(0, 8)
    .map((n: unknown) => (typeof n === 'string' ? n.trim().slice(0, 40) : ''))
    .filter((n: string) => n.length > 0 && n !== '미상');

  const displayText =
    typeof body?.displayText === 'string'
      ? body.displayText.trim().slice(0, 240)
      : '';

  const rawEventId = typeof body?.eventId === 'string' ? body.eventId.trim() : '';
  const eventId =
    rawEventId && VALID_ID_REGEX.test(rawEventId)
      ? rawEventId
      : `ann_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const rawSenderClientId =
    typeof body?.senderClientId === 'string' ? body.senderClientId.trim() : '';
  const senderClientId =
    rawSenderClientId && VALID_ID_REGEX.test(rawSenderClientId)
      ? rawSenderClientId
      : undefined;

  return {
    eventId,
    senderClientId,
    action,
    matchId,
    courtName,
    courtNumber,
    playerNames,
    displayText,
  };
}

/**
 * Verifies the caller's identity strictly from server-verified credentials:
 * 1) Native account signed Bearer token or HttpOnly session cookie (after hydrating shared HMAC secret)
 * 2) Firebase/Google account Bearer ID token verified via Firebase Admin SDK
 */
async function resolveAuthenticatedAccountUserId(req: Request): Promise<string | null> {
  try {
    await ensureSigningSecretLoaded();
  } catch {
    // fallback handled inside nativeAuthRoutes
  }

  const nativeSession = extractNativeSessionFromRequest(req);
  if (nativeSession?.userId && typeof nativeSession.userId === 'string') {
    return nativeSession.userId;
  }

  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      try {
        const decoded = await adminAuth.verifyIdToken(idToken);
        if (typeof decoded.uid === 'string' && decoded.uid.length > 0) {
          return decoded.uid;
        }
      } catch {
        // Invalid or expired Firebase token
      }
    }
  }

  return null;
}

export function registerLiveAnnouncementRoutes(app: Express): void {
  // ==========================================================================
  // A) Public QR Live Board Voice Announcement Routes (scoped by shareCode)
  // ==========================================================================

  // 1) Real-time SSE stream for QR Live Board viewers
  app.get('/api/public/live-board/:shareCode/announcements/stream', (req: Request, res: Response) => {
    const shareCode = String(req.params.shareCode || '').trim();
    if (!VALID_SHARE_CODE_REGEX.test(shareCode)) {
      res.status(400).json({ ok: false, message: '유효하지 않은 QR 공유 코드입니다.' });
      return;
    }

    attachSseClient(
      roomSubscribers,
      latestRoomEvents,
      QR_VOICE_COLLECTION,
      shareCode,
      { ok: true, shareCode },
      req,
      res
    );
  });

  // 2) Lightweight polling fallback (cross-instance aware via Firestore relay)
  app.get('/api/public/live-board/:shareCode/announcements/latest', async (req: Request, res: Response) => {
    pruneMapByTimestamp(latestRoomEvents, EVENT_TTL_MS, MAX_ROOMS_CACHED);
    const shareCode = String(req.params.shareCode || '').trim();
    if (!VALID_SHARE_CODE_REGEX.test(shareCode)) {
      res.status(400).json({ ok: false, event: null });
      return;
    }

    const since = Number(req.query.since || 0);
    const now = Date.now();
    let latest = latestRoomEvents.get(shareCode) || null;

    const localIsFreshMatch =
      Boolean(latest) &&
      now - (latest?.timestamp || 0) <= LATEST_POLL_FRESH_MS &&
      (!Number.isFinite(since) || since <= 0 || (latest?.timestamp || 0) > since);

    if (!localIsFreshMatch) {
      const remoteLatest = await fetchLatestRelayEventFromFirestore(
        QR_VOICE_COLLECTION,
        shareCode,
        latestRoomEvents
      );
      if (remoteLatest) {
        latest = remoteLatest;
      }
    }

    if (
      latest &&
      now - latest.timestamp <= LATEST_POLL_FRESH_MS &&
      (!Number.isFinite(since) || since <= 0 || latest.timestamp > since)
    ) {
      res.json({ ok: true, event: latest, serverNow: now });
      return;
    }

    res.json({ ok: true, event: null, serverNow: now });
  });

  // 3) Organizer publishes a court voice announcement / stop signal to all open QR boards
  app.post('/api/public/live-board/:shareCode/announcements', (req: Request, res: Response) => {
    try {
      pruneMapByTimestamp(latestRoomEvents, EVENT_TTL_MS, MAX_ROOMS_CACHED);
      const shareCode = String(req.params.shareCode || '').trim();
      if (!VALID_SHARE_CODE_REGEX.test(shareCode)) {
        res.status(400).json({ success: false, message: '유효하지 않은 QR 공유 코드입니다.' });
        return;
      }

      const parsed = parseAnnouncementBody(req.body as Record<string, unknown> | undefined);
      const event: LiveCourtAnnouncementEvent = {
        ...parsed,
        shareCode,
        timestamp: Date.now(),
      };

      latestRoomEvents.set(shareCode, event);
      const listenerCount = broadcastToSubscribers(roomSubscribers, shareCode, event);
      persistRelayEventToFirestore(QR_VOICE_COLLECTION, shareCode, event);

      res.status(200).json({
        success: true,
        event,
        listenerCount,
        serverNow: event.timestamp,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '음성 브로드캐스트에 실패했습니다.';
      console.error('[LiveAnnouncement] publish error:', msg);
      res.status(500).json({ success: false, message: '음성 브로드캐스트에 실패했습니다.' });
    }
  });

  // ==========================================================================
  // B) Authenticated Same-Account Multi-Device Voice Announcement Routes
  //    (strictly isolated per server-verified userId & cross-instance relayed)
  // ==========================================================================

  // 1) Issue a short-lived HMAC-signed SSE stream ticket (valid across all server instances)
  app.post('/api/account/announcements/stream-ticket', async (req: Request, res: Response) => {
    try {
      const userId = await resolveAuthenticatedAccountUserId(req);
      if (!userId) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }

      const { ticket, expiresAt } = await createSignedStreamTicket(userId);
      res.status(200).json({
        success: true,
        ticket,
        expiresAt,
        serverNow: Date.now(),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '스트림 인증 티켓 발급에 실패했습니다.';
      console.error('[AccountAnnouncement] ticket error:', msg);
      res.status(500).json({ success: false, message: '스트림 인증 티켓 발급에 실패했습니다.' });
    }
  });

  // 2) Real-time SSE stream for all devices logged into the same account
  app.get('/api/account/announcements/stream', async (req: Request, res: Response) => {
    let verifiedUserId: string | null = null;

    const rawTicket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    if (rawTicket) {
      verifiedUserId = await verifyAndConsumeSignedStreamTicket(rawTicket);
    }

    if (!verifiedUserId) {
      try {
        await ensureSigningSecretLoaded();
      } catch {
        // fallback handled inside nativeAuthRoutes
      }
      const nativeSession = extractNativeSessionFromRequest(req);
      if (nativeSession?.userId && typeof nativeSession.userId === 'string') {
        verifiedUserId = nativeSession.userId;
      }
    }

    if (!verifiedUserId) {
      res.status(401).json({ ok: false, message: '인증이 필요합니다.' });
      return;
    }

    attachSseClient(
      accountSubscribers,
      latestAccountEvents,
      ACCOUNT_VOICE_COLLECTION,
      verifiedUserId,
      { ok: true, scope: 'account' },
      req,
      res
    );
  });

  // 3) Authenticated fallback poll (checks local memory first, then cross-instance Firestore relay)
  app.get('/api/account/announcements/latest', async (req: Request, res: Response) => {
    try {
      pruneMapByTimestamp(latestAccountEvents, EVENT_TTL_MS, MAX_ROOMS_CACHED);
      const userId = await resolveAuthenticatedAccountUserId(req);
      if (!userId) {
        res.status(401).json({ ok: false, event: null, message: '로그인이 필요합니다.' });
        return;
      }

      const since = Number(req.query.since || 0);
      const now = Date.now();
      let latest = latestAccountEvents.get(userId) || null;

      const localIsFreshMatch =
        Boolean(latest) &&
        now - (latest?.timestamp || 0) <= LATEST_POLL_FRESH_MS &&
        (!Number.isFinite(since) || since <= 0 || (latest?.timestamp || 0) > since);

      if (!localIsFreshMatch) {
        const remoteLatest = await fetchLatestRelayEventFromFirestore(
          ACCOUNT_VOICE_COLLECTION,
          userId,
          latestAccountEvents
        );
        if (remoteLatest) {
          latest = remoteLatest;
        }
      }

      if (
        latest &&
        now - latest.timestamp <= LATEST_POLL_FRESH_MS &&
        (!Number.isFinite(since) || since <= 0 || latest.timestamp > since)
      ) {
        res.json({ ok: true, event: latest, serverNow: now });
        return;
      }

      res.json({ ok: true, event: null, serverNow: now });
    } catch {
      res.status(500).json({ ok: false, event: null, serverNow: Date.now() });
    }
  });

  // 4) Authenticated publish: broadcasts voice announcement/stop to all devices logged into the same account
  app.post('/api/account/announcements', async (req: Request, res: Response) => {
    try {
      pruneMapByTimestamp(latestAccountEvents, EVENT_TTL_MS, MAX_ROOMS_CACHED);
      const userId = await resolveAuthenticatedAccountUserId(req);
      if (!userId) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }

      const parsed = parseAnnouncementBody(req.body as Record<string, unknown> | undefined);
      const event: LiveCourtAnnouncementEvent = {
        ...parsed,
        userId,
        timestamp: Date.now(),
      };

      latestAccountEvents.set(userId, event);
      const listenerCount = broadcastToSubscribers(accountSubscribers, userId, event);
      persistRelayEventToFirestore(ACCOUNT_VOICE_COLLECTION, userId, event);

      res.status(200).json({
        success: true,
        event,
        listenerCount,
        serverNow: event.timestamp,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '계정 음성 브로드캐스트에 실패했습니다.';
      console.error('[AccountAnnouncement] publish error:', msg);
      res.status(500).json({ success: false, message: '계정 음성 브로드캐스트에 실패했습니다.' });
    }
  });
}
