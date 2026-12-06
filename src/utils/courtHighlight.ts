import type { CourtMatch } from '../types';

export const COURT_ASSIGN_HIGHLIGHT_DURATION_MS = 5000;
export const COURT_VOICE_BLOCKED_FALLBACK_GLOW_MS = 12000;
export const COURT_VOICE_ACTIVE_MAX_GLOW_MS = 60000;

interface CourtHighlightEntry {
  matchId?: string;
  expiresAt: number;
  timerId: ReturnType<typeof setTimeout> | null;
}

interface CourtVoiceHighlightEntry {
  matchId?: string;
  courtNumber?: number;
  expiresAt: number;
  timerId: ReturnType<typeof setTimeout> | null;
}

const activeHighlights = new Map<number, CourtHighlightEntry>();
let activeVoiceHighlight: CourtVoiceHighlightEntry | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  });
}

/**
 * Builds a deterministic player-assignment signature for an active court match
 * so new court deployments, replacement matches, and player swaps are detected reliably.
 */
export function buildCourtMatchAssignmentSignature(match: CourtMatch): string {
  return [
    match.id,
    match.teamA.player1Id || '',
    match.teamA.player2Id || '',
    match.teamB.player1Id || '',
    match.teamB.player2Id || '',
  ].join('|');
}

export function hasAnyAssignedPlayer(match: CourtMatch): boolean {
  return Boolean(
    match.teamA.player1Id ||
      match.teamA.player2Id ||
      match.teamB.player1Id ||
      match.teamB.player2Id
  );
}

/**
 * Highlights a court box in blinking yellow for `durationMs` (default 5 seconds)
 * when players are newly assigned or swapped into that court.
 */
export function triggerCourtAssignHighlight(
  courtNumber: number,
  matchId?: string,
  durationMs = COURT_ASSIGN_HIGHLIGHT_DURATION_MS
): void {
  const key = Number(courtNumber);
  if (!Number.isFinite(key)) return;

  const existing = activeHighlights.get(key);
  if (existing?.timerId !== null && existing?.timerId !== undefined) {
    clearTimeout(existing.timerId);
  }

  const safeDuration = Math.max(200, durationMs);
  const expiresAt = Date.now() + safeDuration;

  const timerId = setTimeout(() => {
    const cur = activeHighlights.get(key);
    if (cur && cur.expiresAt <= Date.now() + 30) {
      activeHighlights.delete(key);
      notifyListeners();
    }
  }, safeDuration + 20);

  activeHighlights.set(key, {
    matchId,
    expiresAt,
    timerId,
  });

  notifyListeners();
}

export function clearCourtAssignHighlight(courtNumber: number): void {
  const key = Number(courtNumber);
  const existing = activeHighlights.get(key);
  if (!existing) return;
  if (existing.timerId !== null) {
    clearTimeout(existing.timerId);
  }
  activeHighlights.delete(key);
  notifyListeners();
}

export function clearAllCourtAssignHighlights(): void {
  let changed = false;
  if (activeHighlights.size > 0) {
    activeHighlights.forEach((entry) => {
      if (entry.timerId !== null) {
        clearTimeout(entry.timerId);
      }
    });
    activeHighlights.clear();
    changed = true;
  }
  if (activeVoiceHighlight) {
    if (activeVoiceHighlight.timerId !== null) {
      clearTimeout(activeVoiceHighlight.timerId);
    }
    activeVoiceHighlight = null;
    changed = true;
  }
  if (changed) {
    notifyListeners();
  }
}

export function isCourtAssignHighlighted(courtNumber: number, matchId?: string): boolean {
  const key = Number(courtNumber);
  const entry = activeHighlights.get(key);
  if (!entry) return false;
  if (Date.now() >= entry.expiresAt) {
    if (entry.timerId !== null) {
      clearTimeout(entry.timerId);
    }
    activeHighlights.delete(key);
    return false;
  }
  if (matchId && entry.matchId && entry.matchId !== matchId) {
    return false;
  }
  return true;
}

/**
 * Highlights a court box during a remote/cross-device voice announcement —
 * stays active even if browser autoplay policy blocks sound playback so the visual
 * court glow always matches the originating device.
 */
export function triggerCourtVoiceHighlight(
  target: { matchId?: string; courtNumber?: number },
  durationMs = COURT_VOICE_ACTIVE_MAX_GLOW_MS
): void {
  if (activeVoiceHighlight?.timerId !== null && activeVoiceHighlight?.timerId !== undefined) {
    clearTimeout(activeVoiceHighlight.timerId);
  }

  const normalizedCourt =
    target.courtNumber !== undefined && Number.isFinite(Number(target.courtNumber))
      ? Number(target.courtNumber)
      : undefined;
  const normalizedMatchId =
    typeof target.matchId === 'string' && target.matchId.trim()
      ? target.matchId.trim()
      : undefined;

  if (normalizedCourt === undefined && !normalizedMatchId) {
    activeVoiceHighlight = null;
    notifyListeners();
    return;
  }

  const safeDuration = Math.max(500, durationMs);
  const expiresAt = Date.now() + safeDuration;
  const timerId = setTimeout(() => {
    if (activeVoiceHighlight && activeVoiceHighlight.expiresAt <= Date.now() + 30) {
      activeVoiceHighlight = null;
      notifyListeners();
    }
  }, safeDuration + 20);

  activeVoiceHighlight = {
    matchId: normalizedMatchId,
    courtNumber: normalizedCourt,
    expiresAt,
    timerId,
  };

  notifyListeners();
}

export function clearCourtVoiceHighlight(): void {
  if (!activeVoiceHighlight) return;
  if (activeVoiceHighlight.timerId !== null) {
    clearTimeout(activeVoiceHighlight.timerId);
  }
  activeVoiceHighlight = null;
  notifyListeners();
}

export function isCourtVoiceHighlighted(courtNumber: number, matchId?: string): boolean {
  const entry = activeVoiceHighlight;
  if (!entry) return false;
  if (Date.now() >= entry.expiresAt) {
    if (entry.timerId !== null) {
      clearTimeout(entry.timerId);
    }
    activeVoiceHighlight = null;
    return false;
  }
  if (matchId && entry.matchId && entry.matchId === matchId) {
    return true;
  }
  if (entry.courtNumber !== undefined && Number(courtNumber) === entry.courtNumber) {
    return true;
  }
  return false;
}

export function subscribeCourtAssignHighlights(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
