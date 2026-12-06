import type { Express, Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';

interface CachedAudioEntry {
  wavBuffer: Buffer;
  createdAt: number;
}

const AUDIO_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_AUDIO_CACHE_ENTRIES = 80;
const AUTH_ERROR_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes before retrying after auth/key failure
const MAX_TRANSIENT_RETRIES = 1;
const TRANSIENT_RETRY_DELAY_MS = 450;

const audioCache = new Map<string, CachedAudioEntry>();

let geminiClient: GoogleGenAI | null = null;
let cachedApiKey = '';
let authFailedUntil = 0;
let lastAuthErrorReason: string | null = null;

function getUsableApiKey(): string {
  const raw = (process.env.GEMINI_API_KEY || '').trim();
  const apiKey = raw.replace(/^["']|["']$/g, '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return '';
  return apiKey;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = getUsableApiKey();
  if (!apiKey) return null;
  if (!geminiClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    authFailedUntil = 0;
    lastAuthErrorReason = null;
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiClient;
}

function getNeuralTtsStatus(): { available: boolean; reason: string | null } {
  const apiKey = getUsableApiKey();
  if (!apiKey) {
    return { available: false, reason: 'missing_key' };
  }
  if (cachedApiKey && cachedApiKey !== apiKey) {
    authFailedUntil = 0;
    lastAuthErrorReason = null;
  }
  if (Date.now() < authFailedUntil) {
    return { available: false, reason: lastAuthErrorReason || 'auth_invalid' };
  }
  return { available: true, reason: null };
}

function getCachedAudio(cacheKey: string): Buffer | null {
  const entry = audioCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > AUDIO_CACHE_TTL_MS) {
    audioCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU order
  audioCache.delete(cacheKey);
  audioCache.set(cacheKey, entry);
  return entry.wavBuffer;
}

function setCachedAudio(cacheKey: string, wavBuffer: Buffer): void {
  if (audioCache.has(cacheKey)) {
    audioCache.delete(cacheKey);
  }
  audioCache.set(cacheKey, { wavBuffer, createdAt: Date.now() });
  while (audioCache.size > MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = audioCache.keys().next().value;
    if (oldestKey === undefined) break;
    audioCache.delete(oldestKey);
  }
}

function parseUpstreamError(err: unknown): {
  status: number;
  message: string;
  reason: string;
  isAuthError: boolean;
  isTransient: boolean;
} {
  const anyErr = err as { status?: number; message?: string } | undefined;
  const message = anyErr?.message || '음성 생성 중 오류가 발생했습니다.';
  const status = typeof anyErr?.status === 'number' ? anyErr.status : 502;

  let reason = '';
  try {
    const parsed = JSON.parse(message);
    const details = parsed?.error?.details;
    if (Array.isArray(details)) {
      for (const detail of details) {
        if (typeof detail?.reason === 'string' && detail.reason) {
          reason = detail.reason;
          break;
        }
      }
    }
    if (!reason && typeof parsed?.error?.status === 'string') {
      reason = parsed.error.status;
    }
  } catch {
    // Non-JSON upstream error message
  }

  const isAuthError =
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|ACCESS_TOKEN_TYPE_UNSUPPORTED|UNAUTHENTICATED|PERMISSION_DENIED/i.test(
      `${reason} ${message}`
    );

  const isTransient = !isAuthError && (status === 429 || status >= 500);

  return { status, message, reason, isAuthError, isTransient };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateCourtSpeechWav(ai: GoogleGenAI, normalizedText: string): Promise<string | null> {
  let attempt = 0;
  while (true) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: normalizedText,
                speechMetadata: {
                  style:
                    'Warm, soft, gentle, unhurried Korean female badminton club announcer. Speak calmly and clearly, pausing for one clear beat (about half a second) after the court number and after each individual player name so everyone in the gym can easily hear their name.',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)
          ?.inlineData?.data || null;

      return base64Audio;
    } catch (err) {
      const parsed = parseUpstreamError(err);
      if (parsed.isTransient && attempt < MAX_TRANSIENT_RETRIES) {
        attempt += 1;
        await sleep(TRANSIENT_RETRY_DELAY_MS * attempt);
        continue;
      }
      throw err;
    }
  }
}

export function registerTtsRoutes(app: Express): void {
  app.get('/api/tts/status', (_req: Request, res: Response) => {
    res.json(getNeuralTtsStatus());
  });

  app.post('/api/tts/court-announce', async (req: Request, res: Response) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        res.status(400).json({ success: false, message: '안내 문구가 비어 있습니다.' });
        return;
      }

      const normalizedText = rawText.replace(/\s+/g, ' ').slice(0, 240);
      const cacheKey = `v3:Kore:${normalizedText}`;

      const cached = getCachedAudio(cacheKey);
      if (cached) {
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Content-Length', String(cached.length));
        res.setHeader('Cache-Control', 'private, max-age=1800');
        res.setHeader('X-TTS-Cache', 'HIT');
        res.status(200).send(cached);
        return;
      }

      const ttsStatus = getNeuralTtsStatus();
      if (!ttsStatus.available) {
        res.status(503).json({
          success: false,
          code: ttsStatus.reason || 'TTS_UNAVAILABLE',
          message:
            ttsStatus.reason === 'missing_key'
              ? 'Gemini API 키가 설정되지 않아 기기 음성으로 안내합니다. Settings > Secrets에서 API 키를 확인해주세요.'
              : '서버 음성 안내 인증이 유효하지 않아 기기 음성으로 안내합니다. Settings > Secrets에서 Gemini API 키를 확인해주세요.',
        });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          success: false,
          code: 'missing_key',
          message: '음성 생성 API 키가 설정되어 있지 않습니다.',
        });
        return;
      }

      const base64Audio = await generateCourtSpeechWav(ai, normalizedText);
      if (!base64Audio) {
        res.status(502).json({
          success: false,
          code: 'EMPTY_AUDIO',
          message: '안내 음성 오디오를 생성하지 못했습니다.',
        });
        return;
      }

      const wavBuffer = Buffer.from(base64Audio, 'base64');
      setCachedAudio(cacheKey, wavBuffer);

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', String(wavBuffer.length));
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.setHeader('X-TTS-Cache', 'MISS');
      res.status(200).send(wavBuffer);
    } catch (err: unknown) {
      const { status, message, reason, isAuthError } = parseUpstreamError(err);

      if (isAuthError) {
        authFailedUntil = Date.now() + AUTH_ERROR_COOLDOWN_MS;
        lastAuthErrorReason = reason || 'auth_invalid';
        console.warn(
          `[TTS /api/tts/court-announce] Gemini API authentication failed (${status}${reason ? ` ${reason}` : ''}); cooling down neural TTS and using device speech fallback.`
        );
      } else {
        console.error('[TTS /api/tts/court-announce] error:', status, message);
      }

      const httpStatus = status >= 400 && status < 600 ? status : 502;
      res.status(httpStatus).json({
        success: false,
        code: reason || (isAuthError ? 'AUTH_ERROR' : 'TTS_ERROR'),
        message: isAuthError
          ? 'Gemini API 키가 유효하지 않거나 지원되지 않는 형식입니다. Settings > Secrets에서 유효한 Gemini API 키를 확인해주세요.'
          : '자연스러운 음성 생성에 일시적으로 실패했습니다.',
      });
    }
  });
}
