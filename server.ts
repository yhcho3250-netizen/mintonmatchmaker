import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  type DbEnvScope,
  type ServerBackupSlot,
  deleteBackupSlotInEnv,
  findBackupSlotByIdInEnv,
  getAppBrandConfigInEnv,
  listBackupSlotsInEnv,
  saveBackupSlotInEnv,
  syncAppBrandConfigInEnv,
} from './src/db/repository.ts';
import { registerNativeAuthRoutes } from './src/server/nativeAuthRoutes.ts';
import { registerTtsRoutes } from './src/server/ttsRoutes.ts';
import { registerLiveAnnouncementRoutes } from './src/server/liveAnnouncementRoutes.ts';
import { registerAccountSyncRoutes } from './src/server/accountSyncRoutes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface RuntimeEnvConfig {
  envType: DbEnvScope;
  serviceScope: string;
}

function resolveRuntimeEnvConfig(): RuntimeEnvConfig {
  const kService = (process.env.K_SERVICE || '').trim();
  const appUrl = (process.env.APP_URL || '').trim();
  const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();

  let isPreview: boolean;
  if (/^ais-dev/i.test(kService)) {
    isPreview = true;
  } else if (kService) {
    // Any deployed Cloud Run service other than ais-dev-* (e.g., ais-pre-* or custom Cloud Run service)
    isPreview = false;
  } else if (/ais-dev-/i.test(appUrl)) {
    isPreview = true;
  } else if (/ais-pre-/i.test(appUrl)) {
    isPreview = false;
  } else {
    isPreview = nodeEnv !== 'production';
  }

  const envType: DbEnvScope = isPreview ? 'preview' : 'production';
  const rawScope = kService || (isPreview ? 'preview_local' : 'production_local');
  const serviceScope = rawScope.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || envType;
  return { envType, serviceScope };
}

function resolveListenPort(): number {
  const portFlagIdx = process.argv.findIndex((arg) => arg === '--port' || arg === '-p');
  if (portFlagIdx >= 0 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isInteger(cliPort) && cliPort > 0 && cliPort <= 65535) {
      return cliPort;
    }
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) {
    return envPort;
  }
  return 3000;
}

const RUNTIME_ENV = resolveRuntimeEnvConfig();
const ENV_SCOPE: DbEnvScope = RUNTIME_ENV.envType;

interface PreparedBackupEntry {
  fileName: string;
  jsonContent: string;
  createdAt: number;
}

const preparedBackups = new Map<string, PreparedBackupEntry>();
const BACKUP_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_BACKUP_SLOTS = 20;

interface ApkGoogleAuthRelaySession {
  sessionId: string;
  status: 'pending' | 'completed' | 'cancelled';
  idToken?: string;
  accessToken?: string;
  errorMessage?: string;
  createdAt: number;
  completedAt?: number;
}

const apkAuthSessions = new Map<string, ApkGoogleAuthRelaySession>();
const APK_AUTH_TTL_MS = 10 * 60 * 1000; // 10 minutes

function cleanupExpiredApkAuthSessions(): void {
  const now = Date.now();
  apkAuthSessions.forEach((entry, key) => {
    if (now - entry.createdAt > APK_AUTH_TTL_MS) {
      apkAuthSessions.delete(key);
    }
  });
}

function cleanupExpiredBackups(): void {
  const now = Date.now();
  preparedBackups.forEach((entry, key) => {
    if (now - entry.createdAt > BACKUP_TTL_MS) {
      preparedBackups.delete(key);
    }
  });
}

function sanitizeFileName(rawName: unknown): string {
  const fallbackDate = new Date().toISOString().slice(0, 10);
  if (typeof rawName !== 'string' || !rawName.trim()) {
    return `MintonMatchMaker_기기내부데이터_${fallbackDate}.json`;
  }
  const cleaned = rawName.trim().replace(/[\\/:*?"<>|]/g, '_');
  return cleaned.toLowerCase().endsWith('.json') ? cleaned : `${cleaned}.json`;
}

function sendAttachmentDownload(
  res: express.Response,
  fileName: string,
  jsonContent: string
): void {
  const safeName = sanitizeFileName(fileName);
  const asciiFallback = safeName.replace(/[^\x20-\x7E]/g, '_') || 'minton_backup.json';
  const encodedName = encodeURIComponent(safeName);
  const buffer = Buffer.from(jsonContent, 'utf-8');

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`
  );
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.status(200).send(buffer);
}

type ServerThemeMode = 'dark' | 'night';

function resolveRequestThemeMode(req: express.Request): ServerThemeMode {
  const queryTheme = typeof req.query?.theme === 'string' ? req.query.theme.trim().toLowerCase() : '';
  if (queryTheme === 'night' || queryTheme === 'dark') {
    return queryTheme;
  }
  const rawCookie = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  if (rawCookie) {
    const match = rawCookie.match(/(?:^|;\s*)minton_theme=(night|dark)(?:;|$)/i);
    if (match) {
      return match[1].toLowerCase() === 'night' ? 'night' : 'dark';
    }
  }
  return 'dark';
}

function buildDynamicPwaManifest(mode: ServerThemeMode) {
  const isNight = mode === 'night';
  return {
    id: '/',
    name: 'MintonMatchMaker',
    short_name: 'MintonMatch',
    description:
      'MintonMatchMaker - 배드민턴 모임 전용 자동 복식 대진표 생성 및 실시간 경기 진행 관리 앱',
    theme_color: isNight ? '#f8fafc' : '#020617',
    background_color: isNight ? '#ffffff' : '#020617',
    display: 'standalone',
    orientation: 'any',
    start_url: '/',
    scope: '/',
    lang: 'ko',
    prefer_related_applications: false,
    related_applications: [
      {
        platform: 'play',
        url: 'https://play.google.com/store/apps/details?id=com.mintonmatchmaker.app',
        id: 'com.mintonmatchmaker.app',
      },
    ],
    icons: [
      {
        src: '/pwa-192x192.png?v=mmm-loding-3',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa-512x512.png?v=mmm-loding-3',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa-maskable-512x512.png?v=mmm-loding-3',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/assets/aistudio/MMM_loding_727adbc1.png?v=mmm-loding-3',
        sizes: '1024x1024',
        type: 'image/png',
        purpose: 'any',
      },
    ],
  };
}

async function startServer() {
  const app = express();
  const PORT = resolveListenPort();

  app.set('trust proxy', true);

  // Instantaneous health check endpoints for Cloud Run startup/liveness probes
  app.get(['/healthz', '/health', '/_ah/health'], (_req, res) => {
    res.status(200).json({ ok: true, env: ENV_SCOPE });
  });

  // Dynamic theme-aware PWA manifest (adapts splash background_color & theme_color to Night/Dark mode)
  app.get('/manifest.webmanifest', (req, res) => {
    const mode = resolveRequestThemeMode(req);
    const manifest = buildDynamicPwaManifest(mode);
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Cookie');
    res.status(200).send(JSON.stringify(manifest));
  });

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Minton-Env', ENV_SCOPE);
    res.setHeader('X-App-Brand', 'MintonMatchMaker');
    next();
  });

  // 0) App Brand Metadata (synced with Firestore nativeRuntimeConfig)
  app.get('/api/app/brand', async (_req, res) => {
    const brand = await getAppBrandConfigInEnv(ENV_SCOPE);
    res.json({ success: true, brand });
  });

  // 0.5) Lightweight authoritative server UTC clock endpoint for cross-device timer & event sync
  app.get('/api/server-time', (_req, res) => {
    res.json({ ok: true, serverNow: Date.now() });
  });

  // 1) Prepare backup download & external browser save page URL
  app.post('/api/backup-prepare', async (req, res) => {
    try {
      cleanupExpiredBackups();
      const fileName = sanitizeFileName(req.body?.fileName);
      const jsonContent =
        typeof req.body?.jsonContent === 'string'
          ? req.body.jsonContent
          : JSON.stringify(req.body?.jsonContent ?? {}, null, 2);

      const token = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      preparedBackups.set(token, {
        fileName,
        jsonContent,
        createdAt: Date.now(),
      });

      if (req.body?.saveSlot !== false) {
        let memberCount = 0;
        let playerCount = 0;
        try {
          const parsed = JSON.parse(jsonContent);
          const dataObj = parsed?.data || parsed;
          const members = dataObj?.minton_matchmaker_master_members_v1;
          const players = dataObj?.minton_matchmaker_players_v1;
          if (Array.isArray(members)) memberCount = members.length;
          if (Array.isArray(players)) playerCount = players.length;
        } catch {
          // ignore malformed preview counts
        }

        const newSlot: ServerBackupSlot = {
          id: token,
          fileName,
          createdAt: Date.now(),
          memberCount,
          playerCount,
          jsonContent,
        };
        try {
          await saveBackupSlotInEnv(ENV_SCOPE, newSlot, MAX_BACKUP_SLOTS);
        } catch (slotErr) {
          console.error('Failed to persist backup slot:', slotErr);
        }
      }

      res.json({
        success: true,
        token,
        fileName,
        downloadPath: `/api/backup-download/${token}/${encodeURIComponent(fileName)}`,
        browserSavePath: `/api/backup-browser-save/${token}`,
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to prepare backup download.' });
    }
  });

  // 2) External Browser Save Page (Content-Type: text/html)
  app.get('/api/backup-browser-save/:token', async (req, res) => {
    try {
      cleanupExpiredBackups();
      const pageTheme = resolveRequestThemeMode(req);
      const isNightPage = pageTheme === 'night';
      const token = req.params.token;
      const entry =
        preparedBackups.get(token) || (await findBackupSlotByIdInEnv(ENV_SCOPE, token).catch(() => null));
      if (!entry) {
        const expiredBg = isNightPage ? '#ffffff' : '#020617';
        const expiredFg = isNightPage ? '#0f172a' : '#f8fafc';
        res
          .status(404)
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .send(
            `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="${expiredBg}"><title>백업 만료</title></head><body style="background:${expiredBg};color:${expiredFg};font-family:sans-serif;padding:24px;text-align:center;"><h3>백업 링크가 만료되었습니다. 앱에서 다시 시도해주세요.</h3></body></html>`
          );
        return;
      }

      const safeFileName = sanitizeFileName(entry.fileName);
      const base64Json = Buffer.from(entry.jsonContent, 'utf-8').toString('base64');

      const bodyBg = isNightPage ? '#f1f5f9' : '#020617';
      const bodyFg = isNightPage ? '#0f172a' : '#f8fafc';
      const cardBg = isNightPage ? '#ffffff' : '#0f172a';
      const cardBorder = isNightPage ? '#e2e8f0' : '#334155';
      const cardShadow = isNightPage
        ? '0 20px 25px -5px rgba(15,23,42,0.08)'
        : '0 20px 25px -5px rgba(0,0,0,0.5)';
      const titleFg = isNightPage ? '#0f172a' : '#ffffff';
      const descFg = isNightPage ? '#475569' : '#94a3b8';
      const fnameBg = isNightPage ? '#f8fafc' : '#020617';
      const fnameBorder = isNightPage ? '#cbd5e1' : '#475569';
      const fnameFg = isNightPage ? '#1e293b' : '#e2e8f0';
      const secBg = isNightPage ? '#f1f5f9' : '#1e293b';
      const secFg = isNightPage ? '#334155' : '#cbd5e1';
      const secBorder = isNightPage ? '#cbd5e1' : '#334155';
      const statusFg = isNightPage ? '#059669' : '#34d399';
      const metaThemeColor = isNightPage ? '#f8fafc' : '#020617';

      const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="${metaThemeColor}" />
  <title>MintonMatchMaker - 기기 파일 저장</title>
  <style>
    body { margin: 0; padding: 24px 16px; background: ${bodyBg}; color: ${bodyFg}; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 90vh; }
    .card { width: 100%; max-width: 400px; background: ${cardBg}; border: 1px solid ${cardBorder}; border-radius: 16px; padding: 22px; box-shadow: ${cardShadow}; text-align: center; }
    h2 { margin: 0 0 6px; font-size: 17px; color: ${titleFg}; }
    p { margin: 0 0 14px; font-size: 12px; color: ${descFg}; line-height: 1.5; }
    .filename { background: ${fnameBg}; border: 1px solid ${fnameBorder}; border-radius: 10px; padding: 9px 12px; font-family: monospace; font-size: 12px; color: ${fnameFg}; word-break: break-all; margin-bottom: 16px; }
    .btn { display: block; width: 100%; box-sizing: border-box; padding: 12px 16px; border-radius: 12px; border: none; font-size: 13px; font-weight: 700; cursor: pointer; margin-bottom: 8px; text-decoration: none; }
    .btn-primary { background: #a855f7; color: #ffffff; }
    .btn-secondary { background: ${secBg}; color: ${secFg}; border: 1px solid ${secBorder}; }
    .status { font-size: 12px; color: ${statusFg}; margin-top: 10px; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <h2 id="pageTitle">MintonMatchMaker 기기 파일 저장</h2>
    <p id="pageDesc">백업 파일(.json)을 기기에 저장하거나 다른 앱으로 직접 전송합니다.</p>
    <div class="filename" id="fname"></div>
    <button type="button" class="btn btn-primary" id="shareBtn">다른 앱(카카오톡·메모장 등)으로 .json 파일 공유</button>
    <button type="button" class="btn btn-secondary" id="dlBtn">기기 다운로드 폴더에 파일 저장 (.json)</button>
    <div class="status" id="statusMsg">원하시는 항목을 터치해주세요.</div>
  </div>
  <script>
    (function() {
      var fileName = ${JSON.stringify(safeFileName)};
      var base64Data = ${JSON.stringify(base64Json)};
      var downloadPath = '/api/backup-download/' + ${JSON.stringify(token)} + '/' + encodeURIComponent(fileName);
      document.getElementById('fname').textContent = fileName;

      function b64ToUtf8(b64) {
        var binString = atob(b64);
        var bytes = new Uint8Array(binString.length);
        for (var i = 0; i < binString.length; i++) {
          bytes[i] = binString.charCodeAt(i);
        }
        return new TextDecoder('utf-8').decode(bytes);
      }

      var jsonText = b64ToUtf8(base64Data);

      function triggerDownload() {
        try {
          var blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(function() { URL.revokeObjectURL(url); }, 2000);
          document.getElementById('statusMsg').textContent = '파일 저장이 실행되었습니다. 완료 후 앱으로 돌아가세요.';
        } catch (e) {
          window.location.href = downloadPath;
        }
      }

      function triggerShare() {
        if (navigator.share && typeof File !== 'undefined') {
          var mimeList = ['application/json', 'text/plain;charset=utf-8', 'text/plain', 'application/octet-stream'];
          var chosenFile = null;
          for (var i = 0; i < mimeList.length; i++) {
            try {
              var f = new File([jsonText], fileName, { type: mimeList[i] });
              if (!navigator.canShare || navigator.canShare({ files: [f] })) {
                chosenFile = f;
                break;
              }
            } catch (e) {}
          }
          if (!chosenFile) {
            try { chosenFile = new File([jsonText], fileName, { type: 'application/json' }); } catch (e) {}
          }
          if (chosenFile) {
            navigator.share({ files: [chosenFile] }).then(function() {
              document.getElementById('statusMsg').textContent = '.json 백업 파일 공유가 완료되었습니다.';
            }).catch(function(err) {
              if (err && err.name === 'AbortError') return;
              navigator.share({ files: [chosenFile], title: fileName }).catch(function() { triggerDownload(); });
            });
            return;
          }
        }
        triggerDownload();
      }

      document.getElementById('dlBtn').addEventListener('click', triggerDownload);
      document.getElementById('shareBtn').addEventListener('click', triggerShare);

      var params = new URLSearchParams(window.location.search);
      if (params.get('mode') === 'share') {
        document.getElementById('pageTitle').textContent = '백업 파일(.json) 다른 앱으로 공유';
        document.getElementById('pageDesc').textContent = '위 보라색 버튼을 터치하면 카카오톡·메모장 등으로 .json 파일 자체가 바로 전송됩니다.';
        document.getElementById('statusMsg').textContent = '위 [.json 파일 공유] 버튼을 터치해주세요.';
      } else {
        document.getElementById('dlBtn').className = 'btn btn-primary';
        document.getElementById('shareBtn').className = 'btn btn-secondary';
        document.getElementById('statusMsg').textContent = '파일 저장창을 실행 중입니다...';
        setTimeout(triggerDownload, 250);
      }
    })();
  </script>
</body>
</html>`;

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(html);
    } catch {
      res.status(500).send('백업 페이지를 불러오지 못했습니다.');
    }
  });

  // 3) In-app Server Backup Slots API
  app.get('/api/backup-slots', async (_req, res) => {
    try {
      const slots = await listBackupSlotsInEnv(ENV_SCOPE, MAX_BACKUP_SLOTS);
      const summaries = slots.map((s) => ({
        id: s.id,
        fileName: s.fileName,
        createdAt: s.createdAt,
        memberCount: s.memberCount,
        playerCount: s.playerCount,
      }));
      res.json({ success: true, slots: summaries });
    } catch {
      res.status(500).json({ success: false, slots: [], message: '저장된 백업 목록을 불러오지 못했습니다.' });
    }
  });

  app.get('/api/backup-slots/:id', async (req, res) => {
    try {
      const slot = await findBackupSlotByIdInEnv(ENV_SCOPE, req.params.id);
      if (!slot) {
        res.status(404).json({ success: false, message: '저장된 백업을 찾을 수 없습니다.' });
        return;
      }
      res.json({ success: true, slot });
    } catch {
      res.status(500).json({ success: false, message: '백업 슬롯을 불러오지 못했습니다.' });
    }
  });

  app.delete('/api/backup-slots/:id', async (req, res) => {
    try {
      await deleteBackupSlotInEnv(ENV_SCOPE, req.params.id);
      res.json({ success: true });
    } catch {
      res.status(500).json({ success: false, message: '백업 슬롯 삭제에 실패했습니다.' });
    }
  });

  // 4) Direct HTTP GET/POST download endpoints
  app.get('/api/backup-download/:token/:fileName', async (req, res) => {
    try {
      cleanupExpiredBackups();
      const token = req.params.token;
      const entry =
        preparedBackups.get(token) || (await findBackupSlotByIdInEnv(ENV_SCOPE, token).catch(() => null));
      if (!entry) {
        res.status(404).send('Backup download link expired or not found.');
        return;
      }
      sendAttachmentDownload(res, entry.fileName, entry.jsonContent);
    } catch {
      res.status(500).send('Failed to download backup.');
    }
  });

  app.get('/api/backup-download/:token', async (req, res) => {
    try {
      cleanupExpiredBackups();
      const token = req.params.token;
      const entry =
        preparedBackups.get(token) || (await findBackupSlotByIdInEnv(ENV_SCOPE, token).catch(() => null));
      if (!entry) {
        res.status(404).send('Backup download link expired or not found.');
        return;
      }
      sendAttachmentDownload(res, entry.fileName, entry.jsonContent);
    } catch {
      res.status(500).send('Failed to download backup.');
    }
  });

  app.post('/api/backup-download', (req, res) => {
    const fileName = sanitizeFileName(req.body?.fileName);
    const jsonContent =
      typeof req.body?.jsonContent === 'string'
        ? req.body.jsonContent
        : JSON.stringify(req.body?.jsonContent ?? {}, null, 2);
    sendAttachmentDownload(res, fileName, jsonContent);
  });

  // 5) Android APK External System Browser Google OAuth Credential Relay
  app.post('/api/apk-auth/start', (_req, res) => {
    try {
      cleanupExpiredApkAuthSessions();
      const sessionId = `apk_${Date.now()}_${crypto.randomBytes(12).toString('hex')}`;
      apkAuthSessions.set(sessionId, {
        sessionId,
        status: 'pending',
        createdAt: Date.now(),
      });
      res.json({
        success: true,
        sessionId,
        bridgePath: `/?apk_google_auth=${encodeURIComponent(sessionId)}`,
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to create APK auth session.' });
    }
  });

  app.get('/api/apk-auth/poll/:sessionId', (req, res) => {
    try {
      cleanupExpiredApkAuthSessions();
      const sessionId = String(req.params.sessionId || '').trim();
      const entry = apkAuthSessions.get(sessionId);
      if (!entry) {
        res.json({ success: true, status: 'expired' });
        return;
      }
      if (entry.status === 'completed') {
        res.json({
          success: true,
          status: 'completed',
          idToken: entry.idToken || '',
          accessToken: entry.accessToken || '',
        });
        return;
      }
      if (entry.status === 'cancelled') {
        res.json({
          success: true,
          status: 'cancelled',
          errorMessage: entry.errorMessage,
        });
        return;
      }
      res.json({ success: true, status: 'pending' });
    } catch {
      res.status(500).json({ success: false, status: 'expired' });
    }
  });

  app.post('/api/apk-auth/complete/:sessionId', (req, res) => {
    try {
      cleanupExpiredApkAuthSessions();
      const sessionId = String(req.params.sessionId || '').trim();
      const entry = apkAuthSessions.get(sessionId);
      if (!entry) {
        res.status(404).json({
          success: false,
          message: '인증 대기 시간이 만료되었습니다. 앱에서 다시 로그인 버튼을 눌러주세요.',
        });
        return;
      }
      const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
      const accessToken =
        typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
      if (!idToken && !accessToken) {
        res.status(400).json({
          success: false,
          message: 'Google 인증 토큰이 전달되지 않았습니다.',
        });
        return;
      }
      entry.status = 'completed';
      entry.idToken = idToken;
      entry.accessToken = accessToken;
      entry.completedAt = Date.now();
      apkAuthSessions.set(sessionId, entry);
      res.json({ success: true });
    } catch {
      res.status(500).json({ success: false, message: '인증 완료 처리에 실패했습니다.' });
    }
  });

  app.post('/api/apk-auth/cancel/:sessionId', (req, res) => {
    try {
      cleanupExpiredApkAuthSessions();
      const sessionId = String(req.params.sessionId || '').trim();
      const entry = apkAuthSessions.get(sessionId);
      if (entry && entry.status === 'pending') {
        entry.status = 'cancelled';
        entry.errorMessage =
          typeof req.body?.errorMessage === 'string' ? req.body.errorMessage : undefined;
        apkAuthSessions.set(sessionId, entry);
      }
      res.json({ success: true });
    } catch {
      res.status(500).json({ success: false });
    }
  });

  // 6) Native App Registration, 6-Digit Email Verification, Cloud Sync & Admin Native DB
  registerNativeAuthRoutes(app, ENV_SCOPE);

  // 7) Natural Korean Neural TTS for Court Entry Announcements
  registerTtsRoutes(app);

  // 8) Real-Time Court Voice Announcement Broadcast to Open QR Live Boards
  registerLiveAnnouncementRoutes(app);

  // 9) Ultra-Fast Multi-Device Account Data Sync Stream & Delta Relay
  registerAccountSyncRoutes(app, ENV_SCOPE);

  // Clean 404 JSON for any unknown or removed legacy /api/* endpoints
  app.use('/api', (_req, res) => {
    res.status(404).json({ success: false, message: 'Not found' });
  });

  const distPath = path.join(__dirname, 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  const hasBuiltDist = fs.existsSync(distIndexPath);
  const isNpmStart = (process.env.npm_lifecycle_event || '').trim().toLowerCase() === 'start';
  const shouldServeStaticProd =
    process.env.NODE_ENV === 'production' ||
    (hasBuiltDist && (ENV_SCOPE === 'production' || isNpmStart));

  const mountStaticProductionAssets = () => {
    app.use(
      express.static(distPath, {
        index: 'index.html',
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (
            normalized.endsWith('/index.html') ||
            normalized.endsWith('/sw.js') ||
            normalized.endsWith('/registerSW.js') ||
            normalized.endsWith('/manifest.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      if (!fs.existsSync(distIndexPath)) {
        res.status(503).send('Application build not found.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(distIndexPath);
    });
  };

  if (!shouldServeStaticProd) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      if (process.env.DISABLE_HMR === 'true') {
        app.get('/@vite/client', async (_req, res, next) => {
          try {
            const transformed = await vite.transformRequest('/@vite/client');
            if (!transformed?.code) {
              next();
              return;
            }
            const patchedCode = transformed.code
              .replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* HMR WebSocket disabled via DISABLE_HMR=true */'
              )
              .replace(
                'setupForwardConsoleHandler(transport, forwardConsole);',
                '/* Console forwarding disabled via DISABLE_HMR=true */'
              )
              .replace(
                'throw new SendBeforeConnectError("send was called before connect");',
                'return;'
              )
              .replace(
                'throw new SendBeforeConnectError("invoke was called before connect");',
                'return;'
              );
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.status(200).send(patchedCode);
          } catch {
            next();
          }
        });

        app.get('/@vite-plugin-pwa/pwa-entry-point-loaded', (_req, res) => {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).send('export default function registerDevSW() {}\n');
        });

        app.get('/dev-sw.js', (_req, res) => {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res
            .status(200)
            .send(
              "self.addEventListener('install', () => self.skipWaiting());\n" +
                "self.addEventListener('activate', (e) => {\n" +
                '  e.waitUntil(self.registration.unregister());\n' +
                '});\n'
            );
        });
      }
      app.use(vite.middlewares);
    } catch (viteErr) {
      if (hasBuiltDist) {
        console.warn('[server] Vite middleware unavailable, falling back to static dist:', viteErr);
        mountStaticProductionAssets();
      } else {
        throw viteErr;
      }
    }
  } else {
    mountStaticProductionAssets();
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `MintonMatchMaker server running on http://0.0.0.0:${PORT} (env=${ENV_SCOPE}, mode=${shouldServeStaticProd ? 'static-prod' : 'vite-dev'})`
    );
    void syncAppBrandConfigInEnv(ENV_SCOPE).catch((err) => {
      console.warn('[server] Non-fatal brand sync error on startup:', err);
    });
  });

  const handleShutdown = (signal: string) => {
    console.log(`[server] Received ${signal}, shutting down gracefully...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => {
      process.exit(0);
    }, 5000).unref();
  };

  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  process.on('SIGINT', () => handleShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
