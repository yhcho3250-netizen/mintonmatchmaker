import { extractCourtNumberLabel } from '../types';

export interface CourtAnnouncementParams {
  courtName?: string;
  courtNumber?: number;
  playerNames: Array<string | undefined | null>;
}

export interface CourtAnnouncementSegment {
  text: string;
  pauseAfterMs: number;
}

export interface CourtAnnouncementText {
  courtLabel: string;
  playerNames: string[];
  displayText: string;
  speechText: string;
  smoothBrowserSpeechText: string;
  segments: CourtAnnouncementSegment[];
}

export type VoicePlaybackStatus = 'idle' | 'loading' | 'speaking';
export type VoicePlaybackEndReason = 'completed' | 'stopped' | 'autoplay_blocked';

export interface VoicePlaybackState {
  key: string | null;
  status: VoicePlaybackStatus;
  reason?: VoicePlaybackEndReason;
}

const SINO_KOREAN_DIGITS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'] as const;
const SINO_KOREAN_UNITS = ['', '십', '백', '천'] as const;

export const COURT_PAUSE_AFTER_MS = 480;
export const PLAYER_NAME_PAUSE_AFTER_MS = 460;
export const LAST_PLAYER_PAUSE_AFTER_MS = 420;

/**
 * Converts a non-negative integer into Sino-Korean words (한자어 수사).
 * Examples: 1 -> "일", 2 -> "이", 3 -> "삼", 10 -> "십", 12 -> "십이", 20 -> "이십"
 */
export function numberToSinoKorean(value: number): string {
  if (!Number.isFinite(value) || value < 0) return String(value);
  const intVal = Math.floor(value);
  if (intVal === 0) return '영';
  if (intVal >= 10000) return String(intVal);

  const digits = String(intVal).split('').map(Number);
  const len = digits.length;
  let result = '';

  for (let i = 0; i < len; i += 1) {
    const d = digits[i];
    if (d === 0) continue;
    const unitIdx = len - 1 - i;
    // Omit '일' before 십/백/천 (e.g. 10 -> "십", 12 -> "십이", 100 -> "백")
    if (d === 1 && unitIdx > 0) {
      result += SINO_KOREAN_UNITS[unitIdx];
    } else {
      result += `${SINO_KOREAN_DIGITS[d]}${SINO_KOREAN_UNITS[unitIdx]}`;
    }
  }

  return result;
}

/**
 * Formats a court name/number into natural display Korean.
 * Examples:
 * - ("1코트", 1) -> "1번코트"
 * - ("제3코트", 3) -> "3번코트"
 * - ("1번코트", 1) -> "1번코트"
 * - ("A코트", 1) -> "A번코트"
 * - ("중앙코트", 1) -> "중앙코트"
 */
export function formatSpokenCourtLabel(courtName?: string, courtNumber?: number): string {
  const rawLabel = extractCourtNumberLabel(courtName, courtNumber).trim();

  if (!rawLabel) {
    return courtNumber !== undefined && courtNumber !== null ? `${courtNumber}번코트` : '코트';
  }

  if (/코트$/.test(rawLabel)) {
    const prefix = rawLabel.replace(/코트$/, '').trim();
    if (/^\d+$/.test(prefix) || /^[A-Za-z]\d*$/.test(prefix)) {
      return `${prefix}번코트`;
    }
    return rawLabel;
  }

  if (/번$/.test(rawLabel)) {
    return `${rawLabel}코트`;
  }

  if (/^\d+$/.test(rawLabel) || /^[A-Za-z]\d*$/.test(rawLabel)) {
    return `${rawLabel}번코트`;
  }

  return `${rawLabel}코트`;
}

/**
 * Formats a court label for Korean TTS so Arabic numerals before "번" are read
 * as Sino-Korean ("일번 코트", "이번 코트", "삼번 코트"...) instead of "한번/두번/세번".
 */
export function formatSpeechCourtLabel(courtName?: string, courtNumber?: number): string {
  const displayLabel = formatSpokenCourtLabel(courtName, courtNumber);

  // Pure numbered court: "1번코트" -> "일번 코트"
  const pureNumMatch = displayLabel.match(/^(\d+)번코트$/);
  if (pureNumMatch) {
    return `${numberToSinoKorean(Number(pureNumMatch[1]))}번 코트`;
  }

  // Letter + number court: "A1번코트" -> "A 일번 코트"
  const alphaNumMatch = displayLabel.match(/^([A-Za-z]+)(\d+)번코트$/);
  if (alphaNumMatch) {
    return `${alphaNumMatch[1]} ${numberToSinoKorean(Number(alphaNumMatch[2]))}번 코트`;
  }

  // Custom names containing numbers before 번 or 코트: e.g. "신관2코트" -> "신관 이번 코트"
  const converted = displayLabel
    .replace(/(\d+)번코트/g, (_, num) => ` ${numberToSinoKorean(Number(num))}번 코트`)
    .replace(/(\d+)번/g, (_, num) => ` ${numberToSinoKorean(Number(num))}번`)
    .replace(/(\d+)코트/g, (_, num) => ` ${numberToSinoKorean(Number(num))}번 코트`)
    .replace(/번코트/g, '번 코트');

  return converted.replace(/\s+/g, ' ').trim();
}

/**
 * Builds the Korean court entry announcement copy with a clear one-beat pause
 * after the court label and after each player's name.
 * - displayText: "1번코트 홍길동 김연아 흥부 놀부 입장하세요"
 * - speechText (Neural TTS): "일번 코트... 홍길동... 김연아... 흥부... 놀부... 입장하세요."
 * - segments (Browser TTS): spoken sequentially with ~460ms pause between each name
 */
export function buildCourtEntryAnnouncement(params: CourtAnnouncementParams): CourtAnnouncementText {
  const courtLabel = formatSpokenCourtLabel(params.courtName, params.courtNumber);
  const speechCourtLabel = formatSpeechCourtLabel(params.courtName, params.courtNumber);
  const cleanNames = (params.playerNames || [])
    .map((name) => (typeof name === 'string' ? name.trim() : ''))
    .filter((name) => name.length > 0 && name !== '미상');

  if (cleanNames.length === 0) {
    return {
      courtLabel,
      playerNames: [],
      displayText: `${courtLabel} 입장하세요`,
      speechText: `${speechCourtLabel}... 입장하세요.`,
      smoothBrowserSpeechText: `${speechCourtLabel}. 입장하세요.`,
      segments: [
        { text: speechCourtLabel, pauseAfterMs: LAST_PLAYER_PAUSE_AFTER_MS },
        { text: '입장하세요', pauseAfterMs: 0 },
      ],
    };
  }

  const segments: CourtAnnouncementSegment[] = [
    { text: speechCourtLabel, pauseAfterMs: COURT_PAUSE_AFTER_MS },
    ...cleanNames.map((name, idx) => ({
      text: name,
      pauseAfterMs:
        idx === cleanNames.length - 1 ? LAST_PLAYER_PAUSE_AFTER_MS : PLAYER_NAME_PAUSE_AFTER_MS,
    })),
    { text: '입장하세요', pauseAfterMs: 0 },
  ];

  return {
    courtLabel,
    playerNames: cleanNames,
    displayText: `${courtLabel} ${cleanNames.join(' ')} 입장하세요`,
    speechText: `${speechCourtLabel}... ${cleanNames.join('... ')}... 입장하세요.`,
    smoothBrowserSpeechText: `${speechCourtLabel}. ${cleanNames.join('. ')}. 입장하세요.`,
    segments,
  };
}

/**
 * Estimates total spoken duration for visual fallback only when audio playback is not locally controlled.
 */
export function estimateCourtAnnouncementDurationMs(params: CourtAnnouncementParams): number {
  const built = buildCourtEntryAnnouncement(params);
  const segMs = built.segments.reduce(
    (sum, seg) => sum + Math.max(700, seg.text.length * 220) + Math.max(0, seg.pauseAfterMs),
    0
  );
  return Math.max(4500, Math.min(20000, segMs + 600));
}

/**
 * Scores available Korean browser voices so smooth Neural/Online/Enhanced voices
 * always win over robotic legacy OS voices (like Microsoft Heami / SAPI5).
 */
export function scoreKoreanVoice(
  voice: Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'localService'>
): number {
  const lang = (voice.lang || '').toLowerCase();
  if (!/^ko([-_]|$)/.test(lang)) return -1;

  const name = (voice.name || '').toLowerCase();
  let score = /^ko[-_]kr$/.test(lang) ? 20 : 10;

  // Tier 1: Cloud/Neural human-like voices (Edge Natural Online, Chrome Google 한국의, Apple Premium/Enhanced, Samsung Neural)
  if (/sunhi.*natural|natural.*online|online.*natural/i.test(name)) score += 120;
  else if (/natural|neural|wavenet|chirp|studio/i.test(name)) score += 110;
  else if (/google.*한국|google\s*korean/i.test(name)) score += 105;
  else if (/(yuna|sora|jiyun|minsu|sujin).*(premium|enhanced|고품질|향상)/i.test(name)) score += 100;
  else if (/ko-kr-x-(ism|kod|koc|kob)-network/i.test(name)) score += 95;
  else if (/sunhi|seohyeon|yujin|jimin|sora|yuna/i.test(name)) score += 65;

  // Prefer remote/cloud neural voices over robotic local legacy engines
  if (voice.localService === false) score += 25;

  // Penalize notoriously robotic legacy voices so they are only used as last resort
  if (/heami|espeak|pico|compact/i.test(name)) score -= 60;

  return score;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

type VoiceListener = (activeKey: string | null) => void;
type VoiceStateListener = (state: VoicePlaybackState) => void;

const MAX_CLIENT_AUDIO_CACHE = 40;
const TTS_FETCH_TIMEOUT_MS = 10000;
const NEURAL_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const AUDIO_CONTEXT_RESUME_TIMEOUT_MS = 420;

interface CachedAudioBuffers {
  decoded: AudioBuffer;
  rawWav: ArrayBuffer;
}

class VoiceAnnouncer {
  private activeKey: string | null = null;
  private status: VoicePlaybackStatus = 'idle';
  private lastEndReason: VoicePlaybackEndReason | undefined = undefined;
  private listeners: Set<VoiceListener> = new Set();
  private stateListeners: Set<VoiceStateListener> = new Set();

  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeHtmlAudio: HTMLAudioElement | null = null;
  private activeHtmlAudioUrl: string | null = null;
  private activeAbortController: AbortController | null = null;
  private audioBufferCache: Map<string, CachedAudioBuffers> = new Map();
  private neuralUnavailableUntil = 0;
  private statusChecked = false;
  private audioUnlocked = false;

  private cachedKoreanVoice: SpeechSynthesisVoice | null = null;
  private voicesBound = false;
  private utteranceSeq = 0;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;

  public unlockAudioForAutoplay(): void {
    const ctx = this.getAudioContext();
    if (ctx) {
      try {
        if (ctx.state === 'running') {
          this.audioUnlocked = true;
        } else if (ctx.state === 'suspended') {
          void ctx
            .resume()
            .then(() => {
              if (ctx.state === 'running') {
                this.audioUnlocked = true;
              }
            })
            .catch(() => {
              // Ignore resume errors
            });
        }
        // Play a 1-sample silent buffer to permanently unlock Web Audio on iOS Safari / Chrome Mobile / Desktop
        const silentBuf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ctx.destination);
        src.start(0);
        if (ctx.state === 'running') {
          this.audioUnlocked = true;
        }
      } catch {
        // Ignore unlock errors
      }
    } else {
      this.audioUnlocked = true;
    }
    this.pickKoreanVoice();
  }

  public isAudioUnlocked(): boolean {
    if (this.audioCtx) {
      return this.audioCtx.state === 'running';
    }
    return this.audioUnlocked;
  }

  private notify() {
    const snapshot: VoicePlaybackState = {
      key: this.activeKey,
      status: this.status,
      reason: this.status === 'idle' ? this.lastEndReason : undefined,
    };
    this.listeners.forEach((listener) => {
      try {
        listener(this.activeKey);
      } catch {
        // Ignore subscriber errors
      }
    });
    this.stateListeners.forEach((listener) => {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber errors
      }
    });
  }

  private clearSafetyTimer() {
    if (this.safetyTimer !== null) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
  }

  private clearPauseTimer() {
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
  }

  private primeServerStatusAndVoices() {
    if (typeof window === 'undefined') return;
    this.pickKoreanVoice();

    if (this.statusChecked || typeof fetch !== 'function') return;
    this.statusChecked = true;
    fetch('/api/tts/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.available === false) {
          this.neuralUnavailableUntil = Date.now() + NEURAL_RETRY_COOLDOWN_MS;
        }
      })
      .catch(() => {
        // Ignore status check network errors
      });
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;

    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      try {
        this.audioCtx = new Ctor();
      } catch {
        return null;
      }
    }

    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {
        // Ignore resume errors
      });
    }

    return this.audioCtx;
  }

  private getCachedBuffers(cacheKey: string): CachedAudioBuffers | null {
    const entry = this.audioBufferCache.get(cacheKey);
    if (!entry) return null;
    this.audioBufferCache.delete(cacheKey);
    this.audioBufferCache.set(cacheKey, entry);
    return entry;
  }

  private setCachedBuffers(cacheKey: string, entry: CachedAudioBuffers): void {
    if (this.audioBufferCache.has(cacheKey)) {
      this.audioBufferCache.delete(cacheKey);
    }
    this.audioBufferCache.set(cacheKey, entry);
    while (this.audioBufferCache.size > MAX_CLIENT_AUDIO_CACHE) {
      const oldestKey = this.audioBufferCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.audioBufferCache.delete(oldestKey);
    }
  }

  private stopActiveHtmlAudio() {
    if (this.activeHtmlAudio) {
      try {
        this.activeHtmlAudio.onended = null;
        this.activeHtmlAudio.onerror = null;
        this.activeHtmlAudio.pause();
        this.activeHtmlAudio.src = '';
      } catch {
        // Ignore
      }
      this.activeHtmlAudio = null;
    }
    if (this.activeHtmlAudioUrl) {
      try {
        URL.revokeObjectURL(this.activeHtmlAudioUrl);
      } catch {
        // Ignore
      }
      this.activeHtmlAudioUrl = null;
    }
  }

  private stopActiveAudioNodes() {
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.activeAbortController = null;
    }

    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Ignore already stopped source errors
      }
      this.activeSource = null;
    }

    this.stopActiveHtmlAudio();
  }

  private pickKoreanVoice(): SpeechSynthesisVoice | null {
    if (!isSpeechSynthesisSupported()) return null;

    const synth = window.speechSynthesis;
    if (!this.voicesBound && typeof synth.addEventListener === 'function') {
      this.voicesBound = true;
      synth.addEventListener('voiceschanged', () => {
        this.cachedKoreanVoice = null;
        this.pickKoreanVoice();
      });
    }

    if (this.cachedKoreanVoice) return this.cachedKoreanVoice;

    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    if (!voices || voices.length === 0) return null;

    let bestVoice: SpeechSynthesisVoice | null = null;
    let bestScore = -1;

    for (const voice of voices) {
      const s = scoreKoreanVoice(voice);
      if (s > bestScore) {
        bestScore = s;
        bestVoice = voice;
      }
    }

    this.cachedKoreanVoice = bestVoice;
    return this.cachedKoreanVoice;
  }

  /**
   * HTML5 <audio> fallback used when Desktop Chrome suspends Web AudioContext without a user gesture.
   * Unlike AudioContext.resume() (which hangs forever on blocked Desktop tabs), audio.play() either
   * plays immediately (when Chrome Media Engagement allows) or rejects immediately with NotAllowedError.
   */
  private playViaHtmlAudio(
    rawWav: ArrayBuffer,
    durationHintSec: number,
    seq: number,
    key: string,
    onAutoplayBlocked?: () => void
  ): void {
    if (seq !== this.utteranceSeq) return;
    if (typeof window === 'undefined' || typeof Audio === 'undefined' || typeof URL === 'undefined') {
      this.activeKey = null;
      this.status = 'idle';
      this.lastEndReason = 'autoplay_blocked';
      onAutoplayBlocked?.();
      this.notify();
      return;
    }

    this.stopActiveAudioNodes();
    this.clearSafetyTimer();
    this.clearPauseTimer();

    try {
      const blob = new Blob([rawWav.slice(0)], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.volume = 1.0;

      this.activeHtmlAudio = audio;
      this.activeHtmlAudioUrl = url;

      const finalize = () => {
        if (seq !== this.utteranceSeq) return;
        this.clearSafetyTimer();
        this.stopActiveHtmlAudio();
        this.activeKey = null;
        this.status = 'idle';
        this.lastEndReason = 'completed';
        this.notify();
      };

      audio.onended = finalize;
      audio.onerror = finalize;

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (seq !== this.utteranceSeq) {
              this.stopActiveHtmlAudio();
              return;
            }
            this.audioUnlocked = true;
            this.activeKey = key;
            this.status = 'speaking';
            this.lastEndReason = undefined;
            this.notify();
            const actualDurSec =
              Number.isFinite(audio.duration) && audio.duration > 0
                ? Math.max(durationHintSec, audio.duration)
                : durationHintSec;
            const timeoutMs = Math.max(6000, Math.ceil(actualDurSec * 1000) + 4000);
            this.safetyTimer = setTimeout(finalize, timeoutMs);
          })
          .catch(() => {
            if (seq !== this.utteranceSeq) return;
            this.stopActiveHtmlAudio();
            this.activeKey = null;
            this.status = 'idle';
            this.lastEndReason = 'autoplay_blocked';
            onAutoplayBlocked?.();
            this.notify();
          });
      } else {
        this.audioUnlocked = true;
        this.activeKey = key;
        this.status = 'speaking';
        this.lastEndReason = undefined;
        this.notify();
        const timeoutMs = Math.max(6000, Math.ceil(durationHintSec * 1000) + 4000);
        this.safetyTimer = setTimeout(finalize, timeoutMs);
      }
    } catch {
      if (seq !== this.utteranceSeq) return;
      this.stopActiveHtmlAudio();
      this.activeKey = null;
      this.status = 'idle';
      this.lastEndReason = 'autoplay_blocked';
      onAutoplayBlocked?.();
      this.notify();
    }
  }

  private playDecodedBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    rawWav: ArrayBuffer | null,
    seq: number,
    key: string,
    onAutoplayBlocked?: () => void
  ) {
    if (seq !== this.utteranceSeq) return;

    this.stopActiveAudioNodes();
    this.clearSafetyTimer();
    this.clearPauseTimer();

    const startNow = () => {
      if (seq !== this.utteranceSeq) return;
      if (ctx.state !== 'running') {
        if (rawWav) {
          this.playViaHtmlAudio(rawWav, buffer.duration, seq, key, onAutoplayBlocked);
          return;
        }
        this.activeKey = null;
        this.status = 'idle';
        this.lastEndReason = 'autoplay_blocked';
        onAutoplayBlocked?.();
        this.notify();
        return;
      }

      this.audioUnlocked = true;
      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const gain = ctx.createGain();
      const now = ctx.currentTime;
      const fadeIn = Math.min(0.025, buffer.duration * 0.1);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(1.0, now + fadeIn);

      source.connect(gain);
      gain.connect(ctx.destination);

      const finalize = () => {
        if (seq !== this.utteranceSeq) return;
        this.clearSafetyTimer();
        this.activeSource = null;
        this.activeKey = null;
        this.status = 'idle';
        this.lastEndReason = 'completed';
        this.notify();
      };

      source.onended = finalize;
      this.activeSource = source;
      this.activeKey = key;
      this.status = 'speaking';
      this.lastEndReason = undefined;
      this.notify();

      const timeoutMs = Math.max(6000, Math.ceil(buffer.duration * 1000) + 3500);
      this.safetyTimer = setTimeout(finalize, timeoutMs);

      try {
        source.start(0);
      } catch {
        finalize();
      }
    };

    if (ctx.state === 'suspended') {
      // CRITICAL: On Desktop Chrome, AudioContext.resume() hangs indefinitely without a user gesture.
      // Race resume() against a short timeout and fall back to HTML5 <audio> (which plays via MEI or rejects cleanly).
      let settled = false;
      const onResumeFinished = () => {
        if (settled || seq !== this.utteranceSeq) return;
        settled = true;
        startNow();
      };
      const resumeTimeout = setTimeout(onResumeFinished, AUDIO_CONTEXT_RESUME_TIMEOUT_MS);
      ctx
        .resume()
        .then(() => {
          clearTimeout(resumeTimeout);
          onResumeFinished();
        })
        .catch(() => {
          clearTimeout(resumeTimeout);
          onResumeFinished();
        });
      return;
    }

    startNow();
  }

  /**
   * Speaks court label, each player's name, and "입장하세요" one segment at a time
   * with an explicit calm one-beat pause between each segment.
   */
  private speakSegmentsWithBrowserFallback(
    segments: CourtAnnouncementSegment[],
    seq: number,
    key: string,
    onAutoplayBlocked?: () => void
  ): boolean {
    if (seq !== this.utteranceSeq) return false;
    if (!isSpeechSynthesisSupported() || segments.length === 0) {
      this.activeKey = null;
      this.status = 'idle';
      this.lastEndReason = 'completed';
      this.notify();
      return false;
    }

    const synth = window.speechSynthesis;
    try {
      synth.cancel();
      if (synth.paused && typeof synth.resume === 'function') {
        synth.resume();
      }
    } catch {
      // Ignore cancel/resume errors
    }

    const koreanVoice = this.pickKoreanVoice();
    this.activeKey = key;
    this.status = 'speaking';
    this.lastEndReason = undefined;
    this.notify();

    const finalize = (reason: VoicePlaybackEndReason = 'completed') => {
      if (seq !== this.utteranceSeq) return;
      this.clearSafetyTimer();
      this.clearPauseTimer();
      this.currentUtterance = null;
      if (this.activeKey !== null || this.status !== 'idle') {
        this.activeKey = null;
        this.status = 'idle';
        this.lastEndReason = reason;
        this.notify();
      }
    };

    const speakIndex = (idx: number) => {
      if (seq !== this.utteranceSeq) return;
      if (idx >= segments.length) {
        finalize();
        return;
      }

      const segment = segments[idx];
      const utterance = new SpeechSynthesisUtterance(segment.text);
      utterance.lang = 'ko-KR';
      // Calm, clear, gentle announcement pacing
      utterance.rate = 0.88;
      utterance.pitch = 1.02;
      utterance.volume = 1.0;

      if (koreanVoice) {
        utterance.voice = koreanVoice;
      }

      let advanced = false;
      let startedSpeaking = false;
      let autoplayWatchTimer: ReturnType<typeof setTimeout> | null = null;

      const clearAutoplayWatch = () => {
        if (autoplayWatchTimer !== null) {
          clearTimeout(autoplayWatchTimer);
          autoplayWatchTimer = null;
        }
      };

      const handleSegmentComplete = () => {
        if (advanced || seq !== this.utteranceSeq) return;
        advanced = true;
        clearAutoplayWatch();
        this.clearSafetyTimer();
        this.currentUtterance = null;

        if (idx + 1 >= segments.length) {
          finalize();
          return;
        }

        const waitMs = Math.max(0, segment.pauseAfterMs);
        if (waitMs === 0) {
          speakIndex(idx + 1);
        } else {
          this.clearPauseTimer();
          this.pauseTimer = setTimeout(() => {
            this.pauseTimer = null;
            speakIndex(idx + 1);
          }, waitMs);
        }
      };

      const handleSegmentError = (ev?: SpeechSynthesisErrorEvent) => {
        if (advanced || seq !== this.utteranceSeq) return;
        advanced = true;
        clearAutoplayWatch();
        const errType = ev?.error || '';
        if (errType === 'not-allowed') {
          onAutoplayBlocked?.();
          finalize('autoplay_blocked');
          return;
        }
        finalize('completed');
      };

      utterance.onstart = () => {
        startedSpeaking = true;
        clearAutoplayWatch();
      };
      utterance.onend = handleSegmentComplete;
      utterance.onerror = handleSegmentError;

      // Hold strong reference to avoid Chromium GC dropping utterance callbacks mid-speech
      this.currentUtterance = utterance;

      const segmentTimeoutMs = Math.max(5500, segment.text.length * 700);
      this.clearSafetyTimer();
      this.safetyTimer = setTimeout(handleSegmentComplete, segmentTimeoutMs);

      // Detect silent browser autoplay blocking on untouched Desktop/Mobile screens
      if (idx === 0 && onAutoplayBlocked && !this.isAudioUnlocked()) {
        autoplayWatchTimer = setTimeout(() => {
          autoplayWatchTimer = null;
          if (seq !== this.utteranceSeq || advanced || startedSpeaking) return;
          advanced = true;
          try {
            synth.cancel();
          } catch {
            // Ignore
          }
          onAutoplayBlocked();
          finalize('autoplay_blocked');
        }, 1600);
      }

      try {
        if (synth.paused && typeof synth.resume === 'function') {
          synth.resume();
        }
        synth.speak(utterance);
      } catch {
        handleSegmentError();
      }
    };

    // Start segment 0 synchronously inside the user click/touch gesture
    speakIndex(0);
    return true;
  }

  public getActiveKey(): string | null {
    return this.activeKey;
  }

  public getState(): VoicePlaybackState {
    return {
      key: this.activeKey,
      status: this.status,
      reason: this.status === 'idle' ? this.lastEndReason : undefined,
    };
  }

  public subscribe(listener: VoiceListener): () => void {
    this.primeServerStatusAndVoices();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeState(listener: VoiceStateListener): () => void {
    this.primeServerStatusAndVoices();
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public stop(onlyIfKey?: string) {
    if (onlyIfKey !== undefined && this.activeKey !== onlyIfKey) {
      return;
    }

    this.utteranceSeq += 1;
    this.clearSafetyTimer();
    this.clearPauseTimer();
    this.stopActiveAudioNodes();
    this.currentUtterance = null;

    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors
      }
    }

    if (this.activeKey !== null || this.status !== 'idle') {
      this.activeKey = null;
      this.status = 'idle';
      this.lastEndReason = 'stopped';
      this.notify();
    }
  }

  private startAnnouncementInternal(
    key: string,
    params: CourtAnnouncementParams,
    options?: { onAutoplayBlocked?: () => void }
  ): { started: boolean; supported: boolean; text: string } {
    const built = buildCourtEntryAnnouncement(params);

    if (typeof window === 'undefined') {
      return { started: false, supported: false, text: built.displayText };
    }

    // Stop any previous playback / pending fetch / pending pause timer
    this.utteranceSeq += 1;
    const seq = this.utteranceSeq;
    this.clearSafetyTimer();
    this.clearPauseTimer();
    this.stopActiveAudioNodes();
    this.currentUtterance = null;

    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    // Synchronously unlock Web Audio API inside the user gesture for iOS Safari / Android Chrome / Desktop
    const ctx = this.getAudioContext();
    const shouldTryNeural =
      typeof fetch === 'function' &&
      ctx !== null &&
      Date.now() >= this.neuralUnavailableUntil;

    // Fast path: instant replay from decoded AudioBuffer + raw WAV cache
    if (ctx) {
      const cached = this.getCachedBuffers(built.speechText);
      if (cached) {
        this.playDecodedBuffer(
          ctx,
          cached.decoded,
          cached.rawWav,
          seq,
          key,
          options?.onAutoplayBlocked
        );
        return { started: true, supported: true, text: built.displayText };
      }
    }

    // If server neural TTS is known unavailable, speak synchronously with calm segmented browser voice
    if (!shouldTryNeural) {
      const ok = this.speakSegmentsWithBrowserFallback(
        built.segments,
        seq,
        key,
        options?.onAutoplayBlocked
      );
      return { started: ok, supported: isSpeechSynthesisSupported(), text: built.displayText };
    }

    // Enter loading state immediately for crisp tactile feedback
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.activeKey = key;
    this.status = 'loading';
    this.lastEndReason = undefined;
    this.notify();

    const fetchTimeout = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // Ignore
      }
    }, TTS_FETCH_TIMEOUT_MS);

    void (async () => {
      try {
        const res = await fetch('/api/tts/court-announce', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: built.speechText }),
          signal: controller.signal,
        });

        clearTimeout(fetchTimeout);
        if (seq !== this.utteranceSeq) return;

        if (!res.ok) {
          if (
            res.status === 400 ||
            res.status === 401 ||
            res.status === 403 ||
            res.status === 503
          ) {
            this.neuralUnavailableUntil = Date.now() + NEURAL_RETRY_COOLDOWN_MS;
          }
          throw new Error(`TTS HTTP ${res.status}`);
        }

        const arrayBuffer = await res.arrayBuffer();
        if (seq !== this.utteranceSeq) return;
        if (!arrayBuffer || arrayBuffer.byteLength < 64) {
          throw new Error('Empty audio payload');
        }

        const rawWavCopy = arrayBuffer.slice(0);
        const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
        if (seq !== this.utteranceSeq) return;

        this.activeAbortController = null;
        this.setCachedBuffers(built.speechText, { decoded, rawWav: rawWavCopy });
        this.playDecodedBuffer(ctx, decoded, rawWavCopy, seq, key, options?.onAutoplayBlocked);
      } catch {
        clearTimeout(fetchTimeout);
        if (seq !== this.utteranceSeq) return;
        this.activeAbortController = null;
        this.speakSegmentsWithBrowserFallback(
          built.segments,
          seq,
          key,
          options?.onAutoplayBlocked
        );
      }
    })();

    return { started: true, supported: true, text: built.displayText };
  }

  /**
   * Plays (or restarts) a court announcement immediately (used for remote QR Live Board & Same-Account broadcasts).
   */
  public playCourtAnnouncement(
    key: string,
    params: CourtAnnouncementParams,
    options?: { onAutoplayBlocked?: () => void }
  ): { started: boolean; supported: boolean; text: string } {
    return this.startAnnouncementInternal(key, params, options);
  }

  /**
   * Speaks or stops the court entry announcement (used by the organizer's court voice button).
   */
  public toggleCourtAnnouncement(
    key: string,
    params: CourtAnnouncementParams
  ): { started: boolean; supported: boolean; text: string } {
    this.audioUnlocked = true;
    const built = buildCourtEntryAnnouncement(params);

    if (typeof window === 'undefined') {
      return { started: false, supported: false, text: built.displayText };
    }

    if (this.activeKey === key) {
      this.stop();
      return { started: false, supported: true, text: built.displayText };
    }

    return this.startAnnouncementInternal(key, params);
  }
}

export const voiceAnnouncer = new VoiceAnnouncer();
