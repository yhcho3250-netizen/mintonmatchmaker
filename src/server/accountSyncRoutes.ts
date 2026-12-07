import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { adminAuth, adminDb } from '../lib/firebase-admin.ts';
import {
  type DbEnvScope,
  readEnvelopeInEnv,
} from '../db/repository.ts';
import {
  ensureSigningSecretLoaded,
  extractNativeSessionFromRequest,
} from './nativeAuthRoutes.ts';

const ALLOWED_SYNC_STORAGE_KEYS = new Set<string>([
  'minton_matchmaker_players_v1',
  'minton_matchmaker_courts_v1',
  'minton_matchmaker_active_matches_v1',
  'minton_matchmaker_queued_matches_v1',
  'minton_matchmaker_round_history_v1',
  'minton_matchmaker_options_v1',
  'minton_matchmaker_meetup_name_v1',
  'minton_matchmaker_master_members_v1',
  'minton_matchmaker_archived_players_v1',
  'minton_matchmaker_cone_check_enabled_v1',
  'minton_matchmaker_bulk_attendance_check_enabled_v1',
  'minton_matchmaker_bulk_register_draft_v1',
  'court_view_scroll_mode',
  'minton_matchmaker_sound_enabled_v1',
  'minton_matchmaker_workout_records_v1',
  'minton_matchmaker_pre_midnight_records_v1',
  'minton_matchmaker_today_live_stash_v1',
  'minton_matchmaker_viewing_workout_date_v1',
  'minton_matchmaker_four_am_state_v1',
  'minton_matchmaker_theme_v1',
]);

const VALID_CLIENT_ID_REGEX = /^[a-zA-Z0-9_-]{4,80}$/;
const VALID_SHARE_CODE_REGEX = /^[a-zA-Z0-9_-]{6,80}$/;

const STREAM_TICKET_TTL_MS = 60 * 1000;
const MAX_CONSUMED_TICKETS = 4000;
const SSE_HEARTBEAT_MS = 20 * 1000;
const RECENT_EVENTS_MAX = 40;
const RECENT_EVENTS_TTL_MS = 2 * 60 * 1000;
const MAX_DELTA_PAYLOAD_BYTES = 12 * 1024 * 1024;
const MAX_SINGLE_KEY_BYTES = 8 * 1024 * 1024;
const FIRESTORE_ERROR_COOLDOWN_MS = 60 * 1000;

export interface AccountSyncEvent {
  seq: number;
  eventId: string;
  kind: 'delta' | 'snapshot' | 'profile';
  senderClientId?: string;
  version: number;
  updatedAt: number;
  patch?: Record<string, string>;
  deletedKeys?: string[];
  data?: Record<string, string>;
  user?: Record<string, unknown>;
  profileUpdatedAt?: number;
}

interface AccountSyncSubscriber {
  res: Response;
  clientId: string;
  connectedAt: number;
}

interface AccountSyncRoom {
  subscribers: Set<AccountSyncSubscriber>;
  seq: number;
  recentEvents: AccountSyncEvent[];
  lastLocalCommittedVersion: number;
  lastActivityAt: number;
}

interface SignedSyncTicketPayload {
  uid: string;
  exp: number;
  nonce: string;
}

const accountRooms = new Map<string, AccountSyncRoom>();
const consumedSyncTicketNonces = new Map<string, number>();
const activeEnvelopeWatchers = new Map<string, () => void>();
const liveBoardSubscribers = new Map<string, Set<Response>>();
let firestoreWatchDisabledUntil = 0;

function makeScopedEnvelopeDocId(envScope: DbEnvScope, userId: string): string {
  const safe = userId.replace(/[^a-zA-Z0-9_.\-]/g, '_').slice(0, 180);
  return `${envScope}__${safe}`;
}

function getOrCreateRoom(userId: string): AccountSyncRoom {
  let room = accountRooms.get(userId);
  if (!room) {
    room = {
      subscribers: new Set<AccountSyncSubscriber>(),
      seq: 0,
      recentEvents: [],
      lastLocalCommittedVersion: 0,
      lastActivityAt: Date.now(),
    };
    accountRooms.set(userId, room);
  }
  return room;
}

function pruneRecentEvents(room: AccountSyncRoom): void {
  const cutoff = Date.now() - RECENT_EVENTS_TTL_MS;
  while (
    room.recentEvents.length > 0 &&
    (room.recentEvents.length > RECENT_EVENTS_MAX || room.recentEvents[0].updatedAt < cutoff)
  ) {
    room.recentEvents.shift();
  }
}

function pruneIdleRooms(): void {
  if (accountRooms.size <= 300) return;
  const cutoff = Date.now() - 10 * 60 * 1000;
  accountRooms.forEach((room, key) => {
    if (room.subscribers.size === 0 && room.lastActivityAt < cutoff) {
      accountRooms.delete(key);
    }
  });
}

function pruneConsumedTickets(): void {
  const now = Date.now();
  consumedSyncTicketNonces.forEach((expiresAt, nonce) => {
    if (expiresAt <= now) {
      consumedSyncTicketNonces.delete(nonce);
    }
  });
  while (consumedSyncTicketNonces.size > MAX_CONSUMED_TICKETS) {
    const oldestKey = consumedSyncTicketNonces.keys().next().value;
    if (oldestKey === undefined) break;
    consumedSyncTicketNonces.delete(oldestKey);
  }
}

function signSyncTicketPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac('sha256', `${secret}:account-sync-stream-ticket-v1`)
    .update(payloadB64)
    .digest('base64url');
}

async function createSignedSyncTicket(userId: string): Promise<{
  ticket: string;
  expiresAt: number;
}> {
  const secret = await ensureSigningSecretLoaded();
  const expiresAt = Date.now() + STREAM_TICKET_TTL_MS;
  const payload: SignedSyncTicketPayload = {
    uid: userId,
    exp: expiresAt,
    nonce: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signSyncTicketPayload(payloadB64, secret);
  return {
    ticket: `v1.${payloadB64}.${sig}`,
    expiresAt,
  };
}

async function verifyAndConsumeSignedSyncTicket(rawTicket: string): Promise<string | null> {
  if (!rawTicket || !rawTicket.startsWith('v1.') || rawTicket.length > 512) {
    return null;
  }
  const parts = rawTicket.split('.');
  if (parts.length !== 3) return null;
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const secret = await ensureSigningSecretLoaded();
  const expectedSig = signSyncTicketPayload(payloadB64, secret);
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
    ) as Partial<SignedSyncTicketPayload>;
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
    if (consumedSyncTicketNonces.has(decoded.nonce)) {
      return null;
    }
    consumedSyncTicketNonces.set(decoded.nonce, decoded.exp);
    return decoded.uid;
  } catch {
    return null;
  }
}

function hasValidCsrfGuardForCookieAuth(req: Request): boolean {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return true;
  }
  const xRequestedWith = String(req.headers['x-requested-with'] || '').trim();
  if (xRequestedWith.length > 0) {
    return true;
  }
  const origin = String(req.headers.origin || '').trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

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
        // invalid or expired token
      }
    }
  }

  return null;
}

function sanitizeClientId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return VALID_CLIENT_ID_REGEX.test(trimmed) ? trimmed : undefined;
}

function sanitizeSyncPatch(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  let totalBytes = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_SYNC_STORAGE_KEYS.has(key)) continue;
    if (typeof val !== 'string') continue;
    const len = Buffer.byteLength(val, 'utf8');
    if (len > MAX_SINGLE_KEY_BYTES) continue;
    if (totalBytes + len > MAX_DELTA_PAYLOAD_BYTES) break;
    result[key] = val;
    totalBytes += len;
  }
  return result;
}

function sanitizeDeletedKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    if (!ALLOWED_SYNC_STORAGE_KEYS.has(item)) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function sanitizeProfilePayload(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  if (typeof src.id !== 'string' || !src.id.trim()) return undefined;
  const allowedFields = [
    'id',
    'identifier',
    'username',
    'email',
    'displayName',
    'nickname',
    'profileImage',
    'role',
    'accountType',
    'gender',
    'ageGroup',
    'birthDate',
    'birthYear',
    'introRegion',
    'introClub',
    'introJoinSource',
    'introMessage',
    'emailVerified',
    'autoLoginEnabled',
    'mustChangePassword',
    'createdAt',
  ];
  const out: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (field in src && src[field] !== undefined) {
      out[field] = src[field];
    }
  }
  return out;
}

function writeSseEvent(res: Response, eventName: string, event: AccountSyncEvent): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    const payload = `id: ${event.seq}\nevent: ${eventName}\ndata: ${JSON.stringify(event)}\n\n`;
    res.write(payload);
    return true;
  } catch {
    return false;
  }
}

export function broadcastAccountSyncDelta(params: {
  userId: string;
  senderClientId?: string;
  kind?: 'delta' | 'snapshot' | 'profile';
  version?: number;
  updatedAt?: number;
  patch?: Record<string, string>;
  deletedKeys?: string[];
  data?: Record<string, string>;
  user?: Record<string, unknown>;
  profileUpdatedAt?: number;
  markLocalCommittedVersion?: boolean;
}): { seq: number; listenerCount: number } {
  const userId = params.userId.trim();
  if (!userId) return { seq: 0, listenerCount: 0 };

  pruneIdleRooms();
  const room = getOrCreateRoom(userId);
  const now = typeof params.updatedAt === 'number' && params.updatedAt > 0 ? params.updatedAt : Date.now();
  const version = typeof params.version === 'number' && Number.isFinite(params.version) ? params.version : 0;

  if (params.markLocalCommittedVersion && version > room.lastLocalCommittedVersion) {
    room.lastLocalCommittedVersion = version;
  }

  room.seq += 1;
  room.lastActivityAt = Date.now();
  const kind = params.kind || 'delta';
  const event: AccountSyncEvent = {
    seq: room.seq,
    eventId: `sync_${room.seq}_${crypto.randomBytes(4).toString('hex')}`,
    kind,
    ...(params.senderClientId ? { senderClientId: params.senderClientId } : {}),
    version,
    updatedAt: now,
    ...(params.patch && Object.keys(params.patch).length > 0 ? { patch: params.patch } : {}),
    ...(params.deletedKeys && params.deletedKeys.length > 0 ? { deletedKeys: params.deletedKeys } : {}),
    ...(params.data && Object.keys(params.data).length > 0 ? { data: params.data } : {}),
    ...(params.user ? { user: params.user } : {}),
    ...(typeof params.profileUpdatedAt === 'number' ? { profileUpdatedAt: params.profileUpdatedAt } : {}),
  };

  // Cache delta/profile events in bounded ring buffer for brief reconnect catch-up
  if (kind !== 'snapshot') {
    room.recentEvents.push(event);
    pruneRecentEvents(room);
  } else {
    // Full snapshot supersedes earlier deltas
    room.recentEvents.length = 0;
  }

  const sseEventName = kind === 'profile' ? 'sync_profile' : 'sync_delta';
  let delivered = 0;
  room.subscribers.forEach((sub) => {
    if (event.senderClientId && sub.clientId && sub.clientId === event.senderClientId) {
      return;
    }
    const ok = writeSseEvent(sub.res, sseEventName, event);
    if (ok) {
      delivered += 1;
    } else {
      room.subscribers.delete(sub);
    }
  });

  return { seq: event.seq, listenerCount: delivered };
}

export function notifyNativeLiveBoardUpdated(shareCode: string | undefined, updatedAt = Date.now()): number {
  const code = typeof shareCode === 'string' ? shareCode.trim() : '';
  if (!code || !VALID_SHARE_CODE_REGEX.test(code)) return 0;
  const subs = liveBoardSubscribers.get(code);
  if (!subs || subs.size === 0) return 0;

  const payload = `event: board_updated\ndata: ${JSON.stringify({ updatedAt, serverNow: Date.now() })}\n\n`;
  let delivered = 0;
  subs.forEach((res) => {
    try {
      if (res.writableEnded || res.destroyed) {
        subs.delete(res);
        return;
      }
      res.write(payload);
      delivered += 1;
    } catch {
      subs.delete(res);
    }
  });
  if (subs.size === 0) {
    liveBoardSubscribers.delete(code);
  }
  return delivered;
}

function ensureNativeEnvelopeWatcher(envScope: DbEnvScope, userId: string): void {
  if (!userId.startsWith('local_')) return;
  if (Date.now() < firestoreWatchDisabledUntil) return;
  const watcherKey = `${envScope}:${userId}`;
  if (activeEnvelopeWatchers.has(watcherKey)) return;

  const docId = makeScopedEnvelopeDocId(envScope, userId);
  let isFirstSnapshot = true;

  try {
    const unsub = adminDb
      .collection('nativeUserEnvelopes')
      .doc(docId)
      .onSnapshot(
        (snap) => {
          const first = isFirstSnapshot;
          isFirstSnapshot = false;
          if (first || !snap.exists) return;

          const raw = snap.data() as { version?: unknown; updatedAt?: unknown } | undefined;
          const version = typeof raw?.version === 'number' ? raw.version : 0;
          const updatedAt = typeof raw?.updatedAt === 'number' ? raw.updatedAt : Date.now();
          const room = accountRooms.get(userId);
          if (!room || room.subscribers.size === 0) return;

          // If this exact server instance just committed this version, local broadcast already happened
          if (version > 0 && version <= room.lastLocalCommittedVersion) {
            return;
          }

          void readEnvelopeInEnv(envScope, userId)
            .then((envelope) => {
              if (!envelope || !envelope.data) return;
              const currentRoom = accountRooms.get(userId);
              if (!currentRoom || currentRoom.subscribers.size === 0) return;
              const envVersion = typeof envelope.version === 'number' ? envelope.version : version;
              if (envVersion <= currentRoom.lastLocalCommittedVersion) return;
              broadcastAccountSyncDelta({
                userId,
                kind: 'snapshot',
                version: envVersion,
                updatedAt: envelope.updatedAt || updatedAt,
                data: envelope.data,
                markLocalCommittedVersion: true,
              });
            })
            .catch(() => {
              // non-fatal cross-instance watcher read error
            });
        },
        (err) => {
          activeEnvelopeWatchers.delete(watcherKey);
          const msg = err instanceof Error ? err.message : String(err);
          if (/resource-exhausted|quota|permission-denied|unauthenticated/i.test(msg)) {
            firestoreWatchDisabledUntil = Date.now() + FIRESTORE_ERROR_COOLDOWN_MS;
          }
        }
      );

    activeEnvelopeWatchers.set(watcherKey, unsub);
  } catch {
    // non-fatal if Firestore watch unavailable
  }
}

function releaseNativeEnvelopeWatcherIfIdle(envScope: DbEnvScope, userId: string): void {
  const room = accountRooms.get(userId);
  if (room && room.subscribers.size > 0) return;
  const watcherKey = `${envScope}:${userId}`;
  const unsub = activeEnvelopeWatchers.get(watcherKey);
  if (unsub) {
    activeEnvelopeWatchers.delete(watcherKey);
    try {
      unsub();
    } catch {
      // ignore
    }
  }
}

export function registerAccountSyncRoutes(app: Express, envScope: DbEnvScope): void {
  // 1) Issue a short-lived HMAC-signed single-use SSE stream ticket (supports both Native & Firebase accounts)
  app.post('/api/account-sync/stream-ticket', async (req: Request, res: Response) => {
    try {
      if (!hasValidCsrfGuardForCookieAuth(req)) {
        res.status(403).json({ success: false, message: '허용되지 않은 요청 출처입니다.' });
        return;
      }
      const userId = await resolveAuthenticatedAccountUserId(req);
      if (!userId) {
        res.status(401).json({ success: false, message: '로그인이 필요합니다.' });
        return;
      }
      const { ticket, expiresAt } = await createSignedSyncTicket(userId);
      res.status(200).json({
        success: true,
        ticket,
        expiresAt,
        serverNow: Date.now(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '동기화 티켓 발급에 실패했습니다.';
      console.error('[AccountSync] ticket error:', msg);
      res.status(500).json({ success: false, message: '동기화 티켓 발급에 실패했습니다.' });
    }
  });

  // 2) Real-Time Account Sync SSE Stream (instant push across all devices signed into the same account)
  app.get('/api/account-sync/stream', async (req: Request, res: Response) => {
    let verifiedUserId: string | null = null;
    const rawTicket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    if (rawTicket) {
      verifiedUserId = await verifyAndConsumeSignedSyncTicket(rawTicket);
    }

    if (!verifiedUserId) {
      try {
        await ensureSigningSecretLoaded();
      } catch {
        // ignore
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

    const clientId = sanitizeClientId(req.query.clientId) || '';
    const sinceSeq = Number(req.query.sinceSeq || 0);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const room = getOrCreateRoom(verifiedUserId);
    room.lastActivityAt = Date.now();
    const subscriber: AccountSyncSubscriber = {
      res,
      clientId,
      connectedAt: Date.now(),
    };
    room.subscribers.add(subscriber);

    // Watch native envelope doc for cross-instance commits (0 extra Firestore writes)
    ensureNativeEnvelopeWatcher(envScope, verifiedUserId);

    try {
      const now = Date.now();
      res.write(
        `retry: 1500\nevent: ready\ndata: ${JSON.stringify({
          ok: true,
          seq: room.seq,
          version: room.lastLocalCommittedVersion,
          serverTime: now,
          serverNow: now,
        })}\n\n`
      );

      // Replay any recent missed delta events if client reconnected after a brief drop
      if (Number.isFinite(sinceSeq) && sinceSeq > 0) {
        pruneRecentEvents(room);
        for (const evt of room.recentEvents) {
          if (evt.seq <= sinceSeq) continue;
          if (evt.senderClientId && clientId && evt.senderClientId === clientId) continue;
          const eventName = evt.kind === 'profile' ? 'sync_profile' : 'sync_delta';
          if (!writeSseEvent(res, eventName, evt)) {
            room.subscribers.delete(subscriber);
            releaseNativeEnvelopeWatcherIfIdle(envScope, verifiedUserId);
            return;
          }
        }
      }
    } catch {
      room.subscribers.delete(subscriber);
      releaseNativeEnvelopeWatcherIfIdle(envScope, verifiedUserId);
      return;
    }

    const heartbeat = setInterval(() => {
      try {
        if (res.writableEnded || res.destroyed) {
          clearInterval(heartbeat);
          room.subscribers.delete(subscriber);
          releaseNativeEnvelopeWatcherIfIdle(envScope, verifiedUserId!);
          return;
        }
        // Auto-heal dropped Firestore envelope watcher if a transient gRPC error previously detached it
        ensureNativeEnvelopeWatcher(envScope, verifiedUserId!);
        const now = Date.now();
        res.write(`event: ping\ndata: ${JSON.stringify({ ts: now, serverNow: now, seq: room.seq })}\n\n`);
      } catch {
        clearInterval(heartbeat);
        room.subscribers.delete(subscriber);
        releaseNativeEnvelopeWatcherIfIdle(envScope, verifiedUserId!);
      }
    }, SSE_HEARTBEAT_MS);

    req.on('close', () => {
      clearInterval(heartbeat);
      room.subscribers.delete(subscriber);
      releaseNativeEnvelopeWatcherIfIdle(envScope, verifiedUserId!);
    });
  });

  // 3) Ultra-fast in-memory delta relay (delivers changed keys to peer devices in <50ms, 0 extra DB writes)
  app.post('/api/account-sync/delta', async (req: Request, res: Response) => {
    try {
      if (!hasValidCsrfGuardForCookieAuth(req)) {
        res.status(403).json({ ok: false, message: '허용되지 않은 요청 출처입니다.' });
        return;
      }
      const userId = await resolveAuthenticatedAccountUserId(req);
      if (!userId) {
        res.status(401).json({ ok: false, unauthorized: true, message: '로그인이 필요합니다.' });
        return;
      }

      const senderClientId = sanitizeClientId(req.body?.clientId);
      const kind =
        req.body?.kind === 'profile'
          ? 'profile'
          : req.body?.kind === 'snapshot'
          ? 'snapshot'
          : 'delta';
      const version =
        typeof req.body?.version === 'number' && Number.isFinite(req.body.version)
          ? req.body.version
          : 0;
      const updatedAt = Date.now();

      if (kind === 'profile') {
        const sanitizedUser = sanitizeProfilePayload(req.body?.user);
        if (!sanitizedUser || sanitizedUser.id !== userId) {
          res.status(400).json({ ok: false, message: '올바른 프로필 데이터가 아닙니다.' });
          return;
        }
        const profileUpdatedAt =
          typeof req.body?.profileUpdatedAt === 'number' && Number.isFinite(req.body.profileUpdatedAt)
            ? req.body.profileUpdatedAt
            : updatedAt;
        const result = broadcastAccountSyncDelta({
          userId,
          senderClientId,
          kind: 'profile',
          version,
          updatedAt,
          user: sanitizedUser,
          profileUpdatedAt,
        });
        res.status(200).json({ ok: true, seq: result.seq, listenerCount: result.listenerCount });
        return;
      }

      const patch = sanitizeSyncPatch(req.body?.patch);
      const deletedKeys = sanitizeDeletedKeys(req.body?.deletedKeys);
      if (Object.keys(patch).length === 0 && deletedKeys.length === 0) {
        res.status(200).json({ ok: true, seq: 0, listenerCount: 0, ignored: true });
        return;
      }

      const result = broadcastAccountSyncDelta({
        userId,
        senderClientId,
        kind: 'delta',
        version,
        updatedAt,
        patch,
        deletedKeys,
      });

      res.status(200).json({
        ok: true,
        seq: result.seq,
        listenerCount: result.listenerCount,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '실시간 델타 전송에 실패했습니다.';
      console.error('[AccountSync] delta error:', msg);
      res.status(500).json({ ok: false, message: '실시간 델타 전송에 실패했습니다.' });
    }
  });

  // 4) Public Real-Time SSE stream for Native QR Live Boards (n_* share codes)
  app.get('/api/public/live-board/:shareCode/stream', (req: Request, res: Response) => {
    const shareCode = String(req.params.shareCode || '').trim();
    if (!VALID_SHARE_CODE_REGEX.test(shareCode) || !shareCode.startsWith('n_')) {
      res.status(400).json({ ok: false, message: '유효하지 않은 QR 공유 코드입니다.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let subs = liveBoardSubscribers.get(shareCode);
    if (!subs) {
      subs = new Set<Response>();
      liveBoardSubscribers.set(shareCode, subs);
    }
    subs.add(res);

    try {
      res.write(
        `retry: 2000\nevent: ready\ndata: ${JSON.stringify({ ok: true, shareCode, serverNow: Date.now() })}\n\n`
      );
    } catch {
      subs.delete(res);
      if (subs.size === 0) liveBoardSubscribers.delete(shareCode);
      return;
    }

    const heartbeat = setInterval(() => {
      try {
        if (res.writableEnded || res.destroyed) {
          clearInterval(heartbeat);
          const set = liveBoardSubscribers.get(shareCode);
          set?.delete(res);
          if (set && set.size === 0) liveBoardSubscribers.delete(shareCode);
          return;
        }
        const now = Date.now();
        res.write(`event: ping\ndata: ${JSON.stringify({ ts: now, serverNow: now })}\n\n`);
      } catch {
        clearInterval(heartbeat);
        const set = liveBoardSubscribers.get(shareCode);
        set?.delete(res);
        if (set && set.size === 0) liveBoardSubscribers.delete(shareCode);
      }
    }, SSE_HEARTBEAT_MS);

    req.on('close', () => {
      clearInterval(heartbeat);
      const set = liveBoardSubscribers.get(shareCode);
      set?.delete(res);
      if (set && set.size === 0) {
        liveBoardSubscribers.delete(shareCode);
      }
    });
  });
}
