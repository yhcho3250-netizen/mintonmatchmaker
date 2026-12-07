import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  LayoutGrid,
  Layers,
  User,
  History,
  Search,
  Eye,
  Clock,
  X,
  AlertCircle,
  Sparkles,
  Maximize2,
  Minimize2,
  Volume2,
  Sun,
  Moon,
  Coffee,
  GraduationCap,
  Flag,
  DoorOpen,
} from 'lucide-react';
import {
  TIER_LABELS,
  Tier,
  Player,
  CourtMatch,
  formatPlayerDisplayName,
  getNormalizedTurnQueue,
} from '../types';
import {
  LiveBoardSnapshot,
  LiveBoardPlayer,
  LiveBoardMatch,
  LiveBoardPlayerSnapshot,
  fetchLiveBoardSnapshot,
  subscribeLiveBoardStream,
} from '../utils/authStorage';
import {
  voiceAnnouncer,
  buildCourtEntryAnnouncement,
  estimateCourtAnnouncementDurationMs,
} from '../utils/voiceAnnouncement';
import {
  LiveCourtAnnouncementEvent,
  subscribeLiveBoardAnnouncements,
  claimAnnouncementEventForTab,
} from '../utils/liveAnnouncementSync';
import { CourtElapsedTimer } from './CourtElapsedTimer';
import { DragScrollContainer } from './DragScrollContainer';
import { PartnerDot } from './PartnerDot';
import { isSpecialMatchTurnReady } from '../utils/matchmaker';
import { setSystemBarSurface, useAppTheme } from '../utils/themeStorage';
import { useIsAndroidAppEnvironment } from '../utils/appRuntime';
import {
  COURT_ASSIGN_HIGHLIGHT_DURATION_MS,
  COURT_VOICE_ACTIVE_MAX_GLOW_MS,
  COURT_VOICE_BLOCKED_FALLBACK_GLOW_MS,
} from '../utils/courtHighlight';
import { getServerNow, initServerClockAutoSync } from '../utils/serverClock';
import { BackHandler, useBackHandler } from '../utils/backHandler';
import { useScrollHideHeader } from '../hooks/useScrollHideHeader';

type LiveTab = 'courts' | 'games' | 'players' | 'history';

interface LiveBoardViewProps {
  shareCode: string;
  isPreview?: boolean;
  onClosePreview?: () => void;
}

function isLivePlayerExited(p: LiveBoardPlayer): boolean {
  if (p.specialStatus === 'exited') return true;
  if (p.specialStatus !== 'last_match') return false;
  if (p.lastMatchInitialGamesPlayed === undefined) return false;
  return (p.gamesPlayed || 0) > p.lastMatchInitialGamesPlayed;
}

function formatClockTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function getTierMeta(tier: string) {
  const key = (tier in TIER_LABELS ? tier : 'C') as Tier;
  return TIER_LABELS[key];
}

export const LiveBoardView: React.FC<LiveBoardViewProps> = ({
  shareCode,
  isPreview = false,
  onClosePreview,
}) => {
  const { isDarkMode, toggleThemeMode } = useAppTheme();
  const isAndroidApp = useIsAndroidAppEnvironment();
  const [activeTab, setActiveTab] = useState<LiveTab>('courts');
  const [snapshot, setSnapshot] = useState<LiveBoardSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [playerSearch, setPlayerSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
  });
  const [liveAnnouncementBanner, setLiveAnnouncementBanner] = useState<{
    eventId: string;
    displayText: string;
    blocked: boolean;
  } | null>(null);
  const [liveAssignHighlightCourts, setLiveAssignHighlightCourts] = useState<
    Record<number, boolean>
  >({});
  const [activeVoiceCourtTarget, setActiveVoiceCourtTarget] = useState<{
    matchId?: string;
    courtNumber?: number;
  } | null>(null);
  const [showLiveExitToast, setShowLiveExitToast] = useState(false);
  const lastLiveExitBackPressAtRef = useRef<number>(0);

  const lastUpdatedAtRef = useRef<number>(0);
  const pendingBlockedEventRef = useRef<LiveCourtAnnouncementEvent | null>(null);
  const bannerHideTimerRef = useRef<number | null>(null);
  const voiceGlowTimerRef = useRef<number | null>(null);
  const activeRemoteKeyRef = useRef<string | null>(null);
  const mirroringSameTabVoiceRef = useRef<boolean>(false);
  const playIncomingEventRef = useRef<
    ((evt: LiveCourtAnnouncementEvent, playAudio: boolean) => void) | null
  >(null);
  const prevLiveCourtSigsRef = useRef<Map<number, string> | null>(null);
  const liveAssignTimersRef = useRef<Record<number, number>>({});
  const liveRootRef = useRef<HTMLDivElement | null>(null);
  const liveHeaderRef = useRef<HTMLElement | null>(null);

  const { revealHeader: revealLiveHeader } = useScrollHideHeader({
    headerRef: liveHeaderRef,
    scrollContainerRef: isPreview ? liveRootRef : undefined,
    resetKey: `${activeTab}:${snapshot?.viewingWorkoutDate ?? ''}:${isPreview ? 'preview' : 'live'}`,
    forceVisible: showLiveExitToast,
    cssHeightVarName: '--live-header-visible-height',
    cssVarTargetRef: liveRootRef,
    onHiddenChange: (hidden) => {
      setSystemBarSurface(hidden ? 'header_hidden' : 'default');
    },
  });

  useEffect(() => {
    setSystemBarSurface('default');
    return () => {
      setSystemBarSurface('default');
      if (!isPreview) {
        BackHandler.disarmNativeBackExitWindow();
      }
    };
  }, [isPreview]);

  useEffect(() => {
    if (activeTab !== 'courts') {
      lastLiveExitBackPressAtRef.current = 0;
      setShowLiveExitToast(false);
      if (!isPreview) {
        BackHandler.disarmNativeBackExitWindow();
      }
    }
  }, [activeTab, isPreview]);

  useBackHandler(() => {
    if (playerSearch.trim() && activeTab === 'players') {
      setPlayerSearch('');
      return true;
    }
    if (historySearch.trim() && activeTab === 'history') {
      setHistorySearch('');
      return true;
    }
    if (activeTab !== 'courts') {
      setActiveTab('courts');
      return true;
    }
    if (isPreview && onClosePreview) {
      onClosePreview();
      return true;
    }

    const DOUBLE_BACK_EXIT_WINDOW_MS = 2200;
    const now = Date.now();
    if (
      lastLiveExitBackPressAtRef.current > 0 &&
      now - lastLiveExitBackPressAtRef.current <= DOUBLE_BACK_EXIT_WINDOW_MS
    ) {
      lastLiveExitBackPressAtRef.current = 0;
      setShowLiveExitToast(false);
      voiceAnnouncer.stop();
      BackHandler.exitApp();
      return true;
    }

    lastLiveExitBackPressAtRef.current = now;
    setShowLiveExitToast(true);
    BackHandler.armNativeBackExitWindow(DOUBLE_BACK_EXIT_WINDOW_MS, () => {
      lastLiveExitBackPressAtRef.current = 0;
      setShowLiveExitToast(false);
    });
    return true;
  }, true);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, []);

  const handleToggleFullscreen = async () => {
    if (isAndroidApp) return;
    try {
      if (!document.fullscreenElement) {
        const docEl = document.documentElement as HTMLElement & {
          webkitRequestFullscreen?: () => Promise<void>;
          mozRequestFullScreen?: () => Promise<void>;
          msRequestFullscreen?: () => Promise<void>;
        };
        if (docEl.requestFullscreen) {
          await docEl.requestFullscreen();
        } else if (docEl.webkitRequestFullscreen) {
          await docEl.webkitRequestFullscreen();
        } else if (docEl.mozRequestFullScreen) {
          await docEl.mozRequestFullScreen();
        } else if (docEl.msRequestFullscreen) {
          await docEl.msRequestFullscreen();
        }
      } else {
        const doc = document as Document & {
          webkitExitFullscreen?: () => Promise<void>;
          mozCancelFullScreen?: () => Promise<void>;
          msExitFullscreen?: () => Promise<void>;
        };
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        } else if (doc.mozCancelFullScreen) {
          await doc.mozCancelFullScreen();
        } else if (doc.msExitFullscreen) {
          await doc.msExitFullscreen();
        }
      }
    } catch {
      // ignore unsupported browser fullscreen
    }
  };

  useEffect(() => {
    let active = true;
    initServerClockAutoSync();
    setIsLoading(true);
    setErrorMsg(null);
    lastUpdatedAtRef.current = 0;

    const applySnapshot = (next: LiveBoardSnapshot) => {
      if (!active) return;
      lastUpdatedAtRef.current = next.updatedAt || Date.now();
      setSnapshot(next);
      setIsLoading(false);
      setErrorMsg(null);
    };

    // 1) Initial fetch
    const loadOnce = async (useSince = false) => {
      const res = await fetchLiveBoardSnapshot(
        shareCode,
        useSince ? lastUpdatedAtRef.current : undefined
      );
      if (!active) return;
      if (res.notFound) {
        setErrorMsg(res.message || '만료되었거나 유효하지 않은 QR 링크입니다.');
        setIsLoading(false);
        return;
      }
      if (res.ok && !res.notModified && res.snapshot) {
        applySnapshot(res.snapshot);
      } else if (res.ok && res.notModified) {
        setIsLoading(false);
      } else if (!useSince && !res.ok) {
        setErrorMsg(res.message || '실시간 현황을 불러오지 못했습니다.');
        setIsLoading(false);
      }
    };

    void loadOnce(false);

    // 2) Real-time SSE stream for instant sub-second push whenever organizer edits anything
    const unsubscribeSse = subscribeLiveBoardStream(
      shareCode,
      (next) => {
        applySnapshot(next);
      },
      () => {
        if (!active) return;
        setErrorMsg('모임장이 QR 코드를 재발급하여 기존 링크가 만료되었습니다. 새 QR 코드를 스캔해주세요.');
      }
    );

    // 3) 1-second automatic refresh fallback (elapsed timers run inside isolated CourtElapsedTimer nodes)
    let pollInFlight = false;
    const oneSecTimer = window.setInterval(() => {
      if (!active) return;
      if (pollInFlight || document.visibilityState === 'hidden') return;
      pollInFlight = true;
      void loadOnce(true).finally(() => {
        pollInFlight = false;
      });
    }, 1000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadOnce(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      unsubscribeSse();
      window.clearInterval(oneSecTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      prevLiveCourtSigsRef.current = null;
      Object.values(liveAssignTimersRef.current).forEach((t) => window.clearTimeout(t));
      liveAssignTimersRef.current = {};
      setLiveAssignHighlightCourts({});
    };
  }, [shareCode]);

  // 코트 선수 배정·교체 시 회원 실시간 현황 코트박스 5초간 노란색 발광 감지 (초기 진입 직전 배정 포함)
  useEffect(() => {
    if (!snapshot) return;

    const nextSigs = new Map<number, string>();
    const nextMatchByCourt = new Map<number, LiveBoardMatch>();
    for (const m of snapshot.activeMatches || []) {
      if (m.status === 'completed') continue;
      const hasPlayer = Boolean(
        m.teamA.player1Id || m.teamA.player2Id || m.teamB.player1Id || m.teamB.player2Id
      );
      if (!hasPlayer) continue;
      const cNum = Number(m.courtNumber);
      if (!Number.isFinite(cNum)) continue;
      nextSigs.set(
        cNum,
        [
          m.id,
          m.teamA.player1Id || '',
          m.teamA.player2Id || '',
          m.teamB.player1Id || '',
          m.teamB.player2Id || '',
        ].join('|')
      );
      nextMatchByCourt.set(cNum, m);
    }

    const triggerLiveCourtGlow = (courtsWithDurations: Array<{ courtNumber: number; durationMs: number }>, clearedCourts: number[]) => {
      if (courtsWithDurations.length === 0 && clearedCourts.length === 0) return;
      setLiveAssignHighlightCourts((prev) => {
        const next = { ...prev };
        for (const cNum of clearedCourts) {
          if (liveAssignTimersRef.current[cNum]) {
            window.clearTimeout(liveAssignTimersRef.current[cNum]);
            delete liveAssignTimersRef.current[cNum];
          }
          delete next[cNum];
        }
        for (const { courtNumber: cNum, durationMs } of courtsWithDurations) {
          if (liveAssignTimersRef.current[cNum]) {
            window.clearTimeout(liveAssignTimersRef.current[cNum]);
          }
          next[cNum] = true;
          liveAssignTimersRef.current[cNum] = window.setTimeout(() => {
            delete liveAssignTimersRef.current[cNum];
            setLiveAssignHighlightCourts((cur) => {
              if (!cur[cNum]) return cur;
              const copy = { ...cur };
              delete copy[cNum];
              return copy;
            });
          }, Math.max(400, durationMs));
        }
        return next;
      });
    };

    if (prevLiveCourtSigsRef.current === null) {
      prevLiveCourtSigsRef.current = nextSigs;
      // 방금(5초 이내) 배정된 코트가 있다면 진입 즉시 남은 시간만큼 발광 표시
      const serverNow = getServerNow();
      const freshOnMount: Array<{ courtNumber: number; durationMs: number }> = [];
      nextMatchByCourt.forEach((m, cNum) => {
        if (typeof m.startedAt === 'number' && Number.isFinite(m.startedAt)) {
          const ageMs = serverNow - m.startedAt;
          if (ageMs >= -2000 && ageMs < COURT_ASSIGN_HIGHLIGHT_DURATION_MS) {
            freshOnMount.push({
              courtNumber: cNum,
              durationMs: Math.min(
                COURT_ASSIGN_HIGHLIGHT_DURATION_MS,
                COURT_ASSIGN_HIGHLIGHT_DURATION_MS - Math.max(0, ageMs)
              ),
            });
          }
        }
      });
      triggerLiveCourtGlow(freshOnMount, []);
      return;
    }

    const prevSigs = prevLiveCourtSigsRef.current;
    const changedCourts: Array<{ courtNumber: number; durationMs: number }> = [];
    const clearedCourts: number[] = [];

    nextSigs.forEach((sig, cNum) => {
      if (prevSigs.get(cNum) !== sig) {
        changedCourts.push({ courtNumber: cNum, durationMs: COURT_ASSIGN_HIGHLIGHT_DURATION_MS });
      }
    });

    prevSigs.forEach((_sig, cNum) => {
      if (!nextSigs.has(cNum)) {
        clearedCourts.push(cNum);
      }
    });

    prevLiveCourtSigsRef.current = nextSigs;
    triggerLiveCourtGlow(changedCourts, clearedCourts);
  }, [snapshot]);

  // Real-time organizer court voice announcement receiver, visual court glow, & automatic playback
  useEffect(() => {
    let active = true;

    const clearBannerTimer = () => {
      if (bannerHideTimerRef.current !== null) {
        window.clearTimeout(bannerHideTimerRef.current);
        bannerHideTimerRef.current = null;
      }
    };

    const clearVoiceGlowTimer = () => {
      if (voiceGlowTimerRef.current !== null) {
        window.clearTimeout(voiceGlowTimerRef.current);
        voiceGlowTimerRef.current = null;
      }
    };

    // Atomically end BOTH yellow court glow and announcement banner together
    const clearActiveVoiceDisplay = () => {
      clearBannerTimer();
      clearVoiceGlowTimer();
      pendingBlockedEventRef.current = null;
      activeRemoteKeyRef.current = null;
      mirroringSameTabVoiceRef.current = false;
      if (!active) return;
      setActiveVoiceCourtTarget(null);
      setLiveAnnouncementBanner(null);
    };

    const startVoiceGlow = (
      target: { matchId?: string; courtNumber?: number },
      durationMs: number
    ) => {
      clearVoiceGlowTimer();
      setActiveVoiceCourtTarget(target);
      voiceGlowTimerRef.current = window.setTimeout(() => {
        voiceGlowTimerRef.current = null;
        if (!active) return;
        // Safety ceiling reached — clear both glow and banner together so UI never gets stuck
        clearActiveVoiceDisplay();
      }, durationMs);
    };

    const playIncomingEvent = (evt: LiveCourtAnnouncementEvent, playAudio: boolean) => {
      if (!active) return;
      clearBannerTimer();
      const params = {
        courtName: evt.courtName,
        courtNumber: evt.courtNumber,
        playerNames: evt.playerNames,
      };
      const built = buildCourtEntryAnnouncement(params);
      const displayText = evt.displayText || built.displayText;
      const playbackKey = `live_remote:${evt.eventId}`;
      const glowTarget = {
        matchId: evt.matchId || undefined,
        courtNumber: evt.courtNumber,
      };

      setLiveAnnouncementBanner({
        eventId: evt.eventId,
        displayText,
        blocked: false,
      });

      if (!playAudio) {
        // Same-tab preview mode: organizer's tab already claimed audio playback in voiceAnnouncer.
        // Mirror voiceAnnouncer state so BOTH yellow glow and announcement banner remain active
        // for the full voice duration and end immediately together when voice finishes.
        activeRemoteKeyRef.current = null;
        pendingBlockedEventRef.current = null;
        const currentVoiceStatus = voiceAnnouncer.getState().status;
        if (currentVoiceStatus !== 'idle') {
          mirroringSameTabVoiceRef.current = true;
          startVoiceGlow(glowTarget, COURT_VOICE_ACTIVE_MAX_GLOW_MS);
        } else {
          mirroringSameTabVoiceRef.current = false;
          const estimatedMs = estimateCourtAnnouncementDurationMs(params);
          startVoiceGlow(glowTarget, estimatedMs);
          bannerHideTimerRef.current = window.setTimeout(() => {
            bannerHideTimerRef.current = null;
            clearActiveVoiceDisplay();
          }, estimatedMs);
        }
        return;
      }

      activeRemoteKeyRef.current = playbackKey;
      mirroringSameTabVoiceRef.current = false;
      pendingBlockedEventRef.current = null;
      startVoiceGlow(glowTarget, COURT_VOICE_ACTIVE_MAX_GLOW_MS);

      const playbackResult = voiceAnnouncer.playCourtAnnouncement(playbackKey, params, {
        onAutoplayBlocked: () => {
          if (!active || activeRemoteKeyRef.current !== playbackKey) return;
          pendingBlockedEventRef.current = evt;
          clearBannerTimer();
          // Keep BOTH yellow court glow and tap-to-play announcement banner visible while awaiting tap
          startVoiceGlow(glowTarget, COURT_VOICE_BLOCKED_FALLBACK_GLOW_MS);
          setLiveAnnouncementBanner({
            eventId: evt.eventId,
            displayText,
            blocked: true,
          });
          bannerHideTimerRef.current = window.setTimeout(() => {
            bannerHideTimerRef.current = null;
            if (!active) return;
            if (pendingBlockedEventRef.current?.eventId === evt.eventId) {
              clearActiveVoiceDisplay();
            }
          }, COURT_VOICE_BLOCKED_FALLBACK_GLOW_MS);
        },
      });

      // Fallback when browser supports neither Web Audio nor SpeechSynthesis
      if (!playbackResult.started) {
        const estimatedMs = estimateCourtAnnouncementDurationMs(params);
        startVoiceGlow(glowTarget, estimatedMs);
        bannerHideTimerRef.current = window.setTimeout(() => {
          bannerHideTimerRef.current = null;
          clearActiveVoiceDisplay();
        }, estimatedMs);
      }
    };

    playIncomingEventRef.current = playIncomingEvent;

    const handleFirstUserInteraction = () => {
      voiceAnnouncer.unlockAudioForAutoplay();
      const pending = pendingBlockedEventRef.current;
      if (pending) {
        pendingBlockedEventRef.current = null;
        playIncomingEvent(pending, true);
      }
    };

    const listenerOpts: AddEventListenerOptions = { capture: true, passive: true };
    document.addEventListener('pointerdown', handleFirstUserInteraction, listenerOpts);
    document.addEventListener('mousedown', handleFirstUserInteraction, listenerOpts);
    document.addEventListener('click', handleFirstUserInteraction, listenerOpts);
    document.addEventListener('touchstart', handleFirstUserInteraction, listenerOpts);
    document.addEventListener('keydown', handleFirstUserInteraction, listenerOpts);

    const unsubVoiceState = voiceAnnouncer.subscribeState((state) => {
      if (!active) return;

      // If preview mode received SSE milliseconds before local voice started, upgrade to live mirroring
      if (
        state.status !== 'idle' &&
        activeRemoteKeyRef.current === null &&
        !mirroringSameTabVoiceRef.current &&
        bannerHideTimerRef.current !== null
      ) {
        mirroringSameTabVoiceRef.current = true;
        clearBannerTimer();
        clearVoiceGlowTimer();
        voiceGlowTimerRef.current = window.setTimeout(() => {
          voiceGlowTimerRef.current = null;
          clearActiveVoiceDisplay();
        }, COURT_VOICE_ACTIVE_MAX_GLOW_MS);
        return;
      }

      if (state.status === 'idle') {
        // Autoplay blocked: keep glow + blocked prompt visible until user taps or fallback timeout expires
        if (state.reason === 'autoplay_blocked' || pendingBlockedEventRef.current !== null) {
          return;
        }
        // Voice finished or was stopped: immediately clear BOTH yellow court glow and announcement banner
        if (activeRemoteKeyRef.current !== null || mirroringSameTabVoiceRef.current) {
          clearActiveVoiceDisplay();
        }
      }
    });

    const unsubAnnouncements = subscribeLiveBoardAnnouncements(shareCode, (event) => {
      if (!active) return;
      if (event.action === 'stop') {
        if (activeRemoteKeyRef.current !== null) {
          voiceAnnouncer.stop(activeRemoteKeyRef.current);
        } else if (!isPreview) {
          voiceAnnouncer.stop();
        }
        clearActiveVoiceDisplay();
        return;
      }
      // In preview mode (same tab as organizer), another listener may have claimed audio playback;
      // mirror voiceAnnouncer state so visual court glow and banner stay synced without duplicate audio.
      const shouldPlayAudio = claimAnnouncementEventForTab(event.eventId);
      playIncomingEvent(event, shouldPlayAudio);
    });

    return () => {
      active = false;
      playIncomingEventRef.current = null;
      clearBannerTimer();
      clearVoiceGlowTimer();
      pendingBlockedEventRef.current = null;
      mirroringSameTabVoiceRef.current = false;
      if (activeRemoteKeyRef.current) {
        voiceAnnouncer.stop(activeRemoteKeyRef.current);
        activeRemoteKeyRef.current = null;
      }
      setActiveVoiceCourtTarget(null);
      setLiveAnnouncementBanner(null);
      document.removeEventListener('pointerdown', handleFirstUserInteraction, true);
      document.removeEventListener('mousedown', handleFirstUserInteraction, true);
      document.removeEventListener('click', handleFirstUserInteraction, true);
      document.removeEventListener('touchstart', handleFirstUserInteraction, true);
      document.removeEventListener('keydown', handleFirstUserInteraction, true);
      unsubVoiceState();
      unsubAnnouncements();
    };
  }, [shareCode, isPreview]);

  const fullPlayersMap = useMemo(() => {
    const map: Record<string, LiveBoardPlayer> = {};
    if (!snapshot) return map;
    (snapshot.players || []).forEach((p) => {
      if (p?.id) map[p.id] = p;
    });
    return map;
  }, [snapshot]);

  const snapshotPlayersAsPlayers = useMemo(() => {
    return (snapshot?.players || []) as unknown as Player[];
  }, [snapshot]);

  const playersMap = useMemo(() => {
    const map: Record<string, LiveBoardPlayerSnapshot & { gamesPlayed?: number }> = {};
    if (!snapshot) return map;
    Object.values(snapshot.archivedPlayers || {}).forEach((ap) => {
      if (ap?.id) map[ap.id] = ap;
    });
    (snapshot.players || []).forEach((p) => {
      map[p.id] = {
        id: p.id,
        name: p.name,
        tier: p.tier,
        gender: p.gender,
        coneNumber: p.coneNumber,
        gamesPlayed: p.gamesPlayed,
      };
    });
    return map;
  }, [snapshot]);

  const resolvePlayer = (
    playerId: string,
    matchSnapshots?: Record<string, LiveBoardPlayerSnapshot>
  ): LiveBoardPlayerSnapshot => {
    if (playersMap[playerId]) return playersMap[playerId];
    if (matchSnapshots && matchSnapshots[playerId]) return matchSnapshots[playerId];
    return { id: playerId, name: '미상', tier: 'C', gender: 'M' };
  };

  // Active court assignments: playerId -> courtNumber
  const playingCourtByPlayerId = useMemo(() => {
    const map: Record<string, number> = {};
    if (!snapshot) return map;
    snapshot.activeMatches.forEach((m) => {
      [m.teamA.player1Id, m.teamA.player2Id, m.teamB.player1Id, m.teamB.player2Id].forEach((pid) => {
        if (pid) map[pid] = m.courtNumber;
      });
    });
    return map;
  }, [snapshot]);

  // Queued match assignments: playerId -> 1-based queue order
  const queueOrderByPlayerId = useMemo(() => {
    const map: Record<string, number> = {};
    if (!snapshot) return map;
    snapshot.queuedMatches.forEach((m, idx) => {
      [m.teamA.player1Id, m.teamA.player2Id, m.teamB.player1Id, m.teamB.player2Id].forEach((pid) => {
        if (pid && map[pid] === undefined) {
          map[pid] = idx + 1;
        }
      });
    });
    return map;
  }, [snapshot]);

  const attendedPlayers = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.players.filter((p) => !p.attendancePending);
  }, [snapshot]);

  const waitingBenchPlayers = useMemo(() => {
    return attendedPlayers.filter((p) => {
      if (!p.isActive) return false;
      if (playingCourtByPlayerId[p.id] !== undefined) return false;
      if (p.specialStatus === 'resting' || p.specialStatus === 'lesson') return false;
      if (isLivePlayerExited(p)) return false;
      return true;
    });
  }, [attendedPlayers, playingCourtByPlayerId]);

  const courtCards = useMemo(() => {
    if (!snapshot) return [];
    const activeByCourt = new Map<number, LiveBoardMatch>();
    snapshot.activeMatches.forEach((m) => {
      activeByCourt.set(Number(m.courtNumber), m);
    });
    const matchedCourtNumbers = new Set<number>();
    const list = snapshot.courts.map((court) => {
      const cNum = Number(court.courtNumber);
      const match = activeByCourt.get(cNum);
      if (match) matchedCourtNumbers.add(cNum);
      return { court, match };
    });

    snapshot.activeMatches.forEach((m) => {
      if (!matchedCourtNumbers.has(Number(m.courtNumber))) {
        list.push({
          court: {
            id: `extra_${m.courtNumber}`,
            courtNumber: m.courtNumber,
            name: m.courtName || `제 ${m.courtNumber}코트`,
            cones: [],
            currentConeIndex: 0,
          },
          match: m,
        });
      }
    });
    return list;
  }, [snapshot]);

  const filteredPlayers = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    const sorted = [...attendedPlayers].sort((a, b) => {
      const rank = (p: LiveBoardPlayer) => {
        if (playingCourtByPlayerId[p.id] !== undefined) return 0;
        if (queueOrderByPlayerId[p.id] !== undefined) return 1;
        if (isLivePlayerExited(p)) return 5;
        if (p.specialStatus === 'resting' || p.specialStatus === 'lesson') return 4;
        return 2;
      };
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'ko-KR');
    });
    if (!q) return sorted;
    return sorted.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        formatPlayerDisplayName(p).toLowerCase().includes(q) ||
        getTierMeta(p.tier).short.toLowerCase().includes(q)
    );
  }, [attendedPlayers, playerSearch, playingCourtByPlayerId, queueOrderByPlayerId]);

  const completedMatches = useMemo(() => {
    if (!snapshot) return [];
    const byId = new Map<string, { match: LiveBoardMatch; roundNumber: number; timestamp: number }>();
    snapshot.roundHistory.forEach((round) => {
      (round.matches || []).forEach((m) => {
        const key = m.id || `${round.roundNumber}_${m.courtNumber}_${m.completedAt || 0}`;
        byId.set(key, {
          match: m,
          roundNumber: round.roundNumber,
          timestamp: m.completedAt || round.timestamp || 0,
        });
      });
    });
    const list = Array.from(byId.values()).sort((a, b) => b.timestamp - a.timestamp);
    const q = historySearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(({ match }) => {
      const courtLabel = (match.courtName || `제 ${match.courtNumber}코트`).toLowerCase();
      if (courtLabel.includes(q)) return true;
      const ids = [
        match.teamA.player1Id,
        match.teamA.player2Id,
        match.teamB.player1Id,
        match.teamB.player2Id,
      ];
      return ids.some((pid) => {
        const p = resolvePlayer(pid, match.playerSnapshots);
        return (
          p.name.toLowerCase().includes(q) ||
          formatPlayerDisplayName(p).toLowerCase().includes(q)
        );
      });
    });
  }, [snapshot, historySearch, playersMap]);

  const getGenderNameColorClass = (gender: 'M' | 'F') =>
    gender === 'M' ? 'text-sky-600 dark:text-sky-400' : 'text-pink-600 dark:text-pink-400';

  const renderPlayerChip = (
    playerId: string,
    matchSnapshots?: Record<string, LiveBoardPlayerSnapshot>,
    showActiveCourtTag = false,
    compact = false
  ) => {
    const p = resolvePlayer(playerId, matchSnapshots);
    const tierMeta = getTierMeta(p.tier);
    const activeCourt = showActiveCourtTag ? playingCourtByPlayerId[playerId] : undefined;
    const nameColorClass = getGenderNameColorClass(p.gender);

    if (compact) {
      return (
        <div
          className={`flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 rounded-lg border min-w-0 ${
            activeCourt !== undefined
              ? 'bg-emerald-500/10 border-emerald-500/40'
              : 'bg-slate-100/80 dark:bg-slate-950/80 border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex items-center justify-center gap-0.5 min-w-0 max-w-full">
            <span className={`text-[11px] sm:text-xs font-extrabold truncate ${nameColorClass}`}>
              {formatPlayerDisplayName(p)}
            </span>
            <span className={`text-[9.5px] sm:text-[10px] font-extrabold shrink-0 ${tierMeta.color}`}>
              {tierMeta.short}
            </span>
          </div>
          {activeCourt !== undefined && (
            <span className="text-[9px] font-black text-emerald-700 dark:text-emerald-300 leading-none">
              {activeCourt}코트
            </span>
          )}
        </div>
      );
    }

    return (
      <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 min-w-0">
        <span className={`text-xs sm:text-sm font-extrabold truncate min-w-0 ${nameColorClass}`}>
          {formatPlayerDisplayName(p)}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {activeCourt !== undefined && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 text-[9px] font-black">
              {activeCourt}코트
            </span>
          )}
          <span className={`text-[10.5px] font-extrabold ${tierMeta.color}`}>
            {tierMeta.short}
          </span>
        </div>
      </div>
    );
  };

  // 앱 메인 게임목록(GameListView)의 대기열 선수칸(renderPlayerPill)과 동일한 디자인
  const renderQueuedPlayerPill = (
    playerId: string,
    matchSnapshots?: Record<string, LiveBoardPlayerSnapshot>
  ) => {
    if (!playerId) return <span className="text-slate-500 text-xs">미배정</span>;
    const fullPlayer = fullPlayersMap[playerId];
    const p = resolvePlayer(playerId, matchSnapshots);
    const tierMeta = getTierMeta(p.tier);
    const isCompletedExit = fullPlayer ? isLivePlayerExited(fullPlayer) : false;

    return (
      <div
        className={`inline-flex items-center gap-1 sm:gap-1.5 px-1.5 sm:px-2.5 py-1 rounded-lg text-xs text-slate-800 dark:text-slate-200 transition-all shrink-0 ${
          isCompletedExit
            ? 'bg-white/90 dark:bg-slate-900/90 border border-slate-400/60 ring-1 ring-slate-400/30 animate-subtle-gray-glow'
            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800'
        }`}
      >
        <span
          className={`font-bold whitespace-nowrap ${
            isCompletedExit
              ? 'text-slate-700 dark:text-slate-300'
              : p.gender === 'M'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-pink-600 dark:text-pink-400'
          }`}
        >
          {p.name}
        </span>
        {fullPlayer && (
          <PartnerDot
            player={fullPlayer as unknown as Player}
            allPlayers={snapshotPlayersAsPlayers}
            size="xs"
          />
        )}
        <span className={`text-[10px] font-bold shrink-0 ${tierMeta.color}`}>
          {tierMeta.short.replace(/조$/, '')}
        </span>
        {fullPlayer?.specialStatus === 'resting' && (
          <span
            title="휴식중"
            className="inline-flex items-center justify-center p-0.5 rounded bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-400/60 animate-pulse shadow-[0_0_8px_rgba(251,191,36,0.5)] shrink-0"
          >
            <Coffee className="w-2.5 h-2.5 text-amber-700 dark:text-amber-300" />
          </span>
        )}
        {fullPlayer?.specialStatus === 'lesson' && (
          <span
            title="레슨중"
            className="inline-flex items-center justify-center p-0.5 rounded bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 border border-indigo-400/60 animate-pulse shadow-[0_0_8px_rgba(129,140,248,0.5)] shrink-0"
          >
            <GraduationCap className="w-2.5 h-2.5 text-indigo-700 dark:text-indigo-300" />
          </span>
        )}
        {fullPlayer?.specialStatus === 'last_match' && !isCompletedExit && (
          <span
            title="마지막판!"
            className="inline-flex items-center justify-center p-0.5 rounded bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-400/60 animate-pulse shadow-[0_0_8px_rgba(244,63,94,0.5)] shrink-0"
          >
            <Flag className="w-2.5 h-2.5 text-rose-700 dark:text-rose-300" />
          </span>
        )}
        {isCompletedExit && (
          <span
            title="퇴장(마지막판 완료)"
            className="inline-flex items-center justify-center p-0.5 rounded bg-slate-100/90 dark:bg-slate-800/90 text-slate-800 dark:text-slate-200 border border-slate-400/70 shadow-[0_0_8px_rgba(148,163,184,0.4)] shrink-0"
          >
            <DoorOpen className="w-2.5 h-2.5 text-slate-800 dark:text-slate-200" />
          </span>
        )}
      </div>
    );
  };

  return (
    <div
      ref={liveRootRef}
      className={`${
        isPreview ? 'fixed inset-0 z-[70] overflow-y-auto' : 'min-h-screen'
      } ${
        isLoading && !snapshot
          ? 'bg-white dark:bg-slate-950'
          : 'bg-slate-100 dark:bg-slate-950'
      } text-slate-900 dark:text-slate-100 flex flex-col font-sans select-none`}
    >
      {/* Edge-to-Edge Status Bar Atmospheric Frosted Veil */}
      <div className="app-status-bar-veil" aria-hidden="true" />

      {/* Slim Translucent Top Header (Read-Only) */}
      <header
        ref={liveHeaderRef}
        className="sticky top-0 z-40 shrink-0 pt-safe px-safe will-change-transform app-glass-header border-b border-slate-200/75 dark:border-white/[0.08]"
      >
        <div className="app-header-row max-w-3xl mx-auto px-3 sm:px-5 h-11 sm:h-12 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                revealLiveHeader(true);
                setActiveTab('courts');
              }}
              className="group cursor-pointer min-h-[40px] flex items-center justify-center shrink-0 focus:outline-none"
              title="MintonMatchMaker - 코트 현황으로 이동"
              aria-label="MintonMatchMaker 코트 현황으로 이동"
            >
              <img
                src="/assets/aistudio/logo_398f6a86.png"
                alt="MintonMatchMaker"
                className="h-[26px] sm:h-7 w-auto object-contain transition-transform group-hover:scale-105 select-none"
              />
            </button>
            {snapshot?.viewingWorkoutDate && (
              <span className="text-[11px] text-amber-700 dark:text-amber-300 font-bold truncate">
                {snapshot.viewingWorkoutDate} 기록 보기
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleThemeMode}
              title={isDarkMode ? 'Night 모드로 전환' : 'Dark 모드로 전환'}
              aria-label={isDarkMode ? 'Night 모드로 전환' : 'Dark 모드로 전환'}
              className="h-7 w-7 rounded-lg border border-slate-300/80 dark:border-slate-700/80 bg-white/70 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 flex items-center justify-center transition-all cursor-pointer active:scale-95 shrink-0"
            >
              {isDarkMode ? (
                <Moon className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Sun className="w-3.5 h-3.5 shrink-0 text-amber-500" />
              )}
            </button>
            {!isAndroidApp && (
              <button
                type="button"
                onClick={handleToggleFullscreen}
                title={isFullscreen ? '전체 화면 종료' : '전체 화면'}
                aria-label={isFullscreen ? '전체 화면 종료' : '전체 화면'}
                aria-pressed={isFullscreen}
                className={`h-7 px-2 rounded-lg border transition-all flex items-center justify-center gap-1 cursor-pointer active:scale-95 shrink-0 text-[10.5px] font-extrabold whitespace-nowrap ${
                  isFullscreen
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-700 dark:text-emerald-300'
                    : 'bg-white/70 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 border-slate-300/80 dark:border-slate-700/80 text-slate-800 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{isFullscreen ? '축소' : '전체화면'}</span>
              </button>
            )}
            <span className="inline-flex items-center gap-1 px-2 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-extrabold whitespace-nowrap">
              <Eye className="w-3 h-3" />
              <span>실시간 열람</span>
            </span>
            {isPreview && onClosePreview && (
              <button
                type="button"
                onClick={onClosePreview}
                className="h-7 px-2.5 rounded-lg bg-white/70 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300/80 dark:border-slate-700/80 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>닫기</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Real-time Court Entry Announcement Strip (synced 1:1 with voice playback & yellow court glow) */}
      {liveAnnouncementBanner && (
        <div
          data-live-voice-banner="true"
          className="sticky top-[var(--live-header-visible-height,44px)] z-30 shrink-0 px-3 sm:px-5 pt-2"
        >
          <div
            onClick={() => {
              if (!liveAnnouncementBanner.blocked) return;
              voiceAnnouncer.unlockAudioForAutoplay();
              const pending = pendingBlockedEventRef.current;
              if (pending && playIncomingEventRef.current) {
                pendingBlockedEventRef.current = null;
                playIncomingEventRef.current(pending, true);
              }
            }}
            className={`max-w-3xl mx-auto rounded-xl border px-3 py-2 flex items-center justify-between gap-2 shadow-lg backdrop-blur-md transition-all ${
              liveAnnouncementBanner.blocked
                ? 'bg-amber-50/95 dark:bg-amber-950/90 border-amber-400/70 text-amber-950 dark:text-amber-100 cursor-pointer'
                : 'bg-amber-50/95 dark:bg-slate-900/95 border-amber-400/75 dark:border-amber-400/60 text-amber-950 dark:text-amber-100 shadow-amber-500/15'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                  liveAnnouncementBanner.blocked
                    ? 'bg-amber-400/30 text-amber-800 dark:text-amber-200'
                    : 'bg-amber-400/30 text-amber-800 dark:text-amber-200 animate-pulse'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-black leading-snug break-keep">
                  {liveAnnouncementBanner.displayText}
                </p>
                {liveAnnouncementBanner.blocked && (
                  <p className="text-[10.5px] text-amber-800/90 dark:text-amber-200/90 font-semibold">
                    화면을 한 번 터치하면 입장 안내 음성이 자동 재생됩니다
                  </p>
                )}
              </div>
            </div>
            {liveAnnouncementBanner.blocked && (
              <span className="px-2 py-1 rounded-lg bg-amber-400 text-slate-950 text-[10.5px] font-black shrink-0">
                소리 켜기
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-3xl w-full mx-auto pl-[calc(0.75rem+var(--app-safe-left))] pr-[calc(0.75rem+var(--app-safe-right))] sm:pl-[calc(1.25rem+var(--app-safe-left))] sm:pr-[calc(1.25rem+var(--app-safe-right))] py-3.5 pb-[calc(5rem+var(--app-safe-bottom))] space-y-3.5">
        {isLoading && !snapshot ? (
          <div className="min-h-[60vh] flex items-center justify-center py-12">
            <img
              src="/assets/aistudio/MMM_loding_727adbc1.png"
              alt="MintonMatchMaker"
              className="w-[min(62vw,240px)] max-w-[240px] h-auto object-contain select-none pointer-events-none"
            />
          </div>
        ) : errorMsg ? (
          <div className="my-12 p-6 rounded-2xl bg-white dark:bg-slate-900 border border-rose-500/40 text-center space-y-3">
            <div className="w-11 h-11 rounded-full bg-rose-500/15 border border-rose-500/35 flex items-center justify-center mx-auto text-rose-600 dark:text-rose-400">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">현황판을 표시할 수 없습니다</h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">{errorMsg}</p>
          </div>
        ) : snapshot ? (
          <>
            {/* Compact Summary Bar */}
            <div className="grid grid-cols-3 gap-2">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-center">
                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">진행 중</div>
                <div className="text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400 font-mono leading-tight mt-0.5">
                  {snapshot.activeMatches.length}
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 font-bold ml-0.5">코트</span>
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-center">
                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">대기 게임</div>
                <div className="text-base sm:text-lg font-black text-amber-600 dark:text-amber-400 font-mono leading-tight mt-0.5">
                  {snapshot.queuedMatches.length}
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 font-bold ml-0.5">경기</span>
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-center">
                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">출석 참가자</div>
                <div className="text-base sm:text-lg font-black text-sky-600 dark:text-sky-400 font-mono leading-tight mt-0.5">
                  {attendedPlayers.length}
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 font-bold ml-0.5">명</span>
                </div>
              </div>
            </div>

            {/* TAB 1: 코트 현황 */}
            {activeTab === 'courts' && (
              <div className="space-y-3">
                {courtCards.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                    <LayoutGrid className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                    현재 개설된 코트가 없습니다.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {courtCards.map(({ court, match }) => {
                      const normalizedCones = getNormalizedTurnQueue(
                        court.cones || [],
                        court.currentConeIndex || 0
                      );
                      const activeCone = normalizedCones[0];
                      const isOtherClubTurn = activeCone?.color === 'gray';

                      const isVoiceMatch = Boolean(
                        activeVoiceCourtTarget &&
                          ((match &&
                            activeVoiceCourtTarget.matchId &&
                            activeVoiceCourtTarget.matchId === match.id) ||
                            (activeVoiceCourtTarget.courtNumber !== undefined &&
                              Number(activeVoiceCourtTarget.courtNumber) === Number(court.courtNumber)))
                      );
                      const isYellowBlinking = Boolean(
                        isVoiceMatch ||
                          (match &&
                            match.status !== 'completed' &&
                            liveAssignHighlightCourts[Number(court.courtNumber)])
                      );

                      return (
                        <div
                          key={court.id}
                          data-court-yellow-blink={
                            isYellowBlinking ? (isVoiceMatch ? 'voice' : 'assign') : undefined
                          }
                          className={`relative overflow-hidden rounded-2xl border p-3.5 space-y-3 transition-colors ${
                            match
                              ? 'bg-white/95 dark:bg-slate-900/95 border-emerald-500/45 shadow-lg shadow-emerald-950/20'
                              : 'bg-white/80 dark:bg-slate-900/80 border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          {isYellowBlinking && (
                            <div
                              aria-hidden="true"
                              data-court-yellow-blink-overlay="true"
                              className="absolute inset-0 z-[15] court-yellow-blink-overlay"
                            />
                          )}
                          {/* Court Header */}
                          <div className="relative z-20 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="text-sm font-black text-slate-900 dark:text-white truncate shrink-0 max-w-[55%]">
                                {court.name}
                              </span>
                              {normalizedCones.length > 0 && (
                                <div
                                  className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1 px-1 min-w-0"
                                  title={
                                    activeCone?.color === 'red'
                                      ? '현재 우리클럽 차례'
                                      : activeCone?.color === 'gray'
                                      ? '현재 타클럽 차례'
                                      : '코트 차례 순서'
                                  }
                                >
                                  {normalizedCones.map((cn, idx) => (
                                    <span
                                      key={cn.id || idx}
                                      title={
                                        idx === 0
                                          ? cn.color === 'red'
                                            ? '현재 차례: 우리클럽'
                                            : '현재 차례: 타클럽'
                                          : cn.color === 'red'
                                          ? '대기 차례: 우리클럽'
                                          : '대기 차례: 타클럽'
                                      }
                                      className={`w-3 h-3 rounded-full border shrink-0 ${
                                        cn.color === 'red'
                                          ? 'bg-rose-500 border-rose-300'
                                          : 'bg-slate-500 border-slate-300'
                                      } ${idx === 0 ? 'ring-2 ring-amber-400 scale-110' : 'opacity-60'}`}
                                    />
                                  ))}
                                </div>
                              )}
                            </div>

                            {match ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 text-[11px] font-black font-mono shrink-0">
                                <Clock className="w-3 h-3 shrink-0" />
                                <CourtElapsedTimer
                                  startedAt={match.startedAt}
                                  resetKey={`live_${match.id}`}
                                  isCompleted={match.status === 'completed'}
                                  completedAt={match.completedAt}
                                  variant="emerald"
                                  plain
                                />
                              </span>
                            ) : (
                              <span className="text-[11px] font-bold text-slate-500 shrink-0">
                                {isOtherClubTurn ? '타클럽 진행중' : '대기중'}
                              </span>
                            )}
                          </div>

                          {/* Active Match Players (Single Row, No VS) */}
                          {match ? (
                            <div className="relative z-10 grid grid-cols-4 items-stretch gap-1">
                              {renderPlayerChip(match.teamA.player1Id, match.playerSnapshots, false, true)}
                              {renderPlayerChip(match.teamA.player2Id, match.playerSnapshots, false, true)}
                              {renderPlayerChip(match.teamB.player1Id, match.playerSnapshots, false, true)}
                              {renderPlayerChip(match.teamB.player2Id, match.playerSnapshots, false, true)}
                            </div>
                          ) : (
                            <div className="relative z-10 py-6 text-center rounded-xl bg-slate-100/60 dark:bg-slate-950/60 border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 font-semibold">
                              {isOtherClubTurn
                                ? '현재 타클럽 차례입니다'
                                : '배정된 경기가 없습니다'}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Waiting Bench Overview */}
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-black text-slate-800 dark:text-slate-200">
                      대기 중인 참가자 ({waitingBenchPlayers.length}명)
                    </h2>
                  </div>
                  {waitingBenchPlayers.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">대기 중인 참가자가 없습니다.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {waitingBenchPlayers.map((p) => {
                        const qOrder = queueOrderByPlayerId[p.id];
                        const tierMeta = getTierMeta(p.tier);
                        return (
                          <span
                            key={p.id}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-bold ${
                              qOrder !== undefined
                                ? 'bg-amber-500/15 border-amber-500/40 text-amber-800 dark:text-amber-200'
                                : 'bg-slate-100 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            <span className={`font-extrabold ${getGenderNameColorClass(p.gender)}`}>
                              {formatPlayerDisplayName(p)}
                            </span>
                            <span className={`text-[10px] font-bold ${tierMeta.color}`}>
                              {tierMeta.short}
                            </span>
                            {qOrder !== undefined && (
                              <span className="font-sans text-[10px] font-bold text-amber-700 dark:text-amber-300 tabular-nums">
                                대기{qOrder}
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: 게임 목록 (대기열) */}
            {activeTab === 'games' && (
              <div className="space-y-2">
                {snapshot.queuedMatches.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                    <Layers className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                    현재 대기 중인 게임 목록이 없습니다.
                  </div>
                ) : (
                  snapshot.queuedMatches.map((match, idx) => {
                    const isSpecial = Boolean(match.isSpecialMatch);
                    const isSpecialReady = isSpecial
                      ? isSpecialMatchTurnReady(
                          match as unknown as CourtMatch,
                          snapshotPlayersAsPlayers,
                          snapshot.activeMatches as unknown as CourtMatch[],
                          snapshot.queuedMatches as unknown as CourtMatch[]
                        )
                      : false;

                    return (
                      <div
                        key={match.id}
                        className={`px-2.5 py-2 sm:p-3 rounded-xl border transition-all flex flex-nowrap items-center justify-between gap-1.5 sm:gap-2.5 select-none ${
                          isSpecial && isSpecialReady
                            ? 'animate-rainbow-aurora-card'
                            : isSpecial
                            ? 'border-indigo-500/40 bg-white/75 dark:bg-slate-900/75'
                            : 'border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80'
                        }`}
                      >
                        {/* Left: Order Number or Special Badge (앱 메인 게임목록과 동일한 순서 번호 색상/스타일) */}
                        <div className="flex items-center gap-1 shrink-0">
                          {isSpecial ? (
                            isSpecialReady ? (
                              <span
                                className="min-w-7 h-6 -ml-1 px-1 flex items-center justify-center gap-0.5 text-xs font-mono font-black text-amber-900 dark:text-amber-200 shrink-0"
                                title={`스페셜 게임 대기 ${idx + 1}번 (출전 차례 도착)`}
                              >
                                <Sparkles className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300 animate-spin shrink-0" />
                                <span>{idx + 1}</span>
                              </span>
                            ) : (
                              <span
                                className="p-1 sm:p-1.5 -ml-1 flex items-center justify-center shrink-0"
                                title="스페셜 게임 (출전 차례 대기 중)"
                              >
                                <Sparkles className="w-4 h-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                              </span>
                            )
                          ) : (
                            <span
                              className="w-7 h-6 -ml-1 flex items-center justify-center text-xs font-mono font-bold border border-transparent rounded text-slate-500 dark:text-slate-400 shrink-0"
                              title={`대기 ${idx + 1}번`}
                            >
                              {idx + 1}
                            </span>
                          )}
                        </div>

                        {/* Middle: 4 Players in 1 single line (앱 메인 게임목록 선수칸과 동일) */}
                        <DragScrollContainer className="flex-1 min-w-0 flex items-center gap-1 sm:gap-1.5 py-0.5 px-0.5 max-w-full">
                          {renderQueuedPlayerPill(match.teamA.player1Id, match.playerSnapshots)}
                          {renderQueuedPlayerPill(match.teamA.player2Id, match.playerSnapshots)}
                          {renderQueuedPlayerPill(match.teamB.player1Id, match.playerSnapshots)}
                          {renderQueuedPlayerPill(match.teamB.player2Id, match.playerSnapshots)}
                        </DragScrollContainer>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* TAB 3: 참가자 명단 */}
            {activeTab === 'players' && (
              <div className="space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={playerSearch}
                    onChange={(e) => setPlayerSearch(e.target.value)}
                    placeholder="본인 이름 또는 급수 검색..."
                    className="w-full h-10 pl-9 pr-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                {filteredPlayers.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                    <User className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                    {playerSearch ? '검색 결과가 없습니다.' : '등록된 참가자가 없습니다.'}
                  </div>
                ) : (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-200/80 dark:divide-slate-800/80 overflow-hidden">
                    {filteredPlayers.map((p) => {
                      const tierMeta = getTierMeta(p.tier);
                      const courtNum = playingCourtByPlayerId[p.id];
                      const queueNum = queueOrderByPlayerId[p.id];
                      const exited = isLivePlayerExited(p);

                      let statusBadge: { text: string; cls: string };
                      if (courtNum !== undefined) {
                        statusBadge = {
                          text: `${courtNum}코트 경기중`,
                          cls: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
                        };
                      } else if (queueNum !== undefined) {
                        statusBadge = {
                          text: `대기 ${queueNum}경기`,
                          cls: 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40',
                        };
                      } else if (exited) {
                        statusBadge = {
                          text: '퇴장',
                          cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
                        };
                      } else if (p.specialStatus === 'resting') {
                        statusBadge = {
                          text: '휴식중',
                          cls: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-slate-700',
                        };
                      } else if (p.specialStatus === 'lesson') {
                        statusBadge = {
                          text: '레슨중',
                          cls: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35',
                        };
                      } else if (p.specialStatus === 'last_match') {
                        statusBadge = {
                          text: '막판',
                          cls: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/35',
                        };
                      } else {
                        statusBadge = {
                          text: '대기중',
                          cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35',
                        };
                      }

                      return (
                        <div
                          key={p.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`text-sm font-extrabold truncate ${
                                exited
                                  ? 'text-slate-500 line-through'
                                  : getGenderNameColorClass(p.gender)
                              }`}
                            >
                              {formatPlayerDisplayName(p)}
                            </span>
                            <span
                              className={`text-[10.5px] font-extrabold shrink-0 ${tierMeta.color}`}
                            >
                              {tierMeta.short}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold border ${statusBadge.cls}`}
                            >
                              {statusBadge.text}
                            </span>
                            <span className="text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400 min-w-[38px] text-right">
                              {p.gamesPlayed || 0}게임
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: 대진 기록 */}
            {activeTab === 'history' && (
              <div className="space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="선수 이름으로 완료된 대진 검색..."
                    className="w-full h-10 pl-9 pr-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                {completedMatches.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                    <History className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                    {historySearch ? '검색된 대진 기록이 없습니다.' : '아직 완료된 대진 기록이 없습니다.'}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {completedMatches.map(({ match, timestamp }, idx) => {
                      const a1 = resolvePlayer(match.teamA.player1Id, match.playerSnapshots);
                      const a2 = resolvePlayer(match.teamA.player2Id, match.playerSnapshots);
                      const b1 = resolvePlayer(match.teamB.player1Id, match.playerSnapshots);
                      const b2 = resolvePlayer(match.teamB.player2Id, match.playerSnapshots);
                      const hasScore =
                        (match.teamA.score || 0) > 0 || (match.teamB.score || 0) > 0;
                      const historyPlayers = [
                        { player: a1, isWinner: match.winner === 'teamA' },
                        { player: a2, isWinner: match.winner === 'teamA' },
                        { player: b1, isWinner: match.winner === 'teamB' },
                        { player: b2, isWinner: match.winner === 'teamB' },
                      ];

                      return (
                        <div
                          key={`${match.id}_${idx}`}
                          className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-bold">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="truncate">
                                {match.courtName || `제 ${match.courtNumber}코트`}
                              </span>
                              {hasScore && (
                                <span className="font-mono font-black text-emerald-700 dark:text-emerald-300 shrink-0">
                                  {match.teamA.score} : {match.teamB.score}
                                </span>
                              )}
                            </div>
                            <span className="font-mono shrink-0">{formatClockTime(timestamp)}</span>
                          </div>

                          <div className="grid grid-cols-4 items-stretch gap-1">
                            {historyPlayers.map(({ player, isWinner }, pIdx) => {
                              const tierMeta = getTierMeta(player.tier);
                              return (
                                <div
                                  key={`${player.id}_${pIdx}`}
                                  className={`flex items-center justify-center gap-0.5 px-1 py-1.5 rounded-lg border min-w-0 ${
                                    isWinner
                                      ? 'bg-emerald-500/12 border-emerald-500/40'
                                      : 'bg-slate-100/80 dark:bg-slate-950/80 border-slate-200 dark:border-slate-800'
                                  }`}
                                >
                                  <span
                                    className={`text-[11px] sm:text-xs font-extrabold truncate ${getGenderNameColorClass(
                                      player.gender
                                    )}`}
                                  >
                                    {formatPlayerDisplayName(player)}
                                  </span>
                                  <span
                                    className={`text-[9.5px] sm:text-[10px] font-extrabold shrink-0 ${tierMeta.color}`}
                                  >
                                    {tierMeta.short}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        ) : null}
      </main>

      {/* Full-Width Translucent Frosted-Glass Bottom 4-Tab Read-Only Navigation Bar (아이콘 전용, 하단 밀착) */}
      <nav
        aria-label="실시간 현황판 메뉴"
        className="fixed bottom-0 left-0 right-0 z-40 app-glass-bottom-bar pb-safe px-safe transition-colors duration-200"
      >
        <div className="app-bottom-bar-row max-w-3xl mx-auto grid grid-cols-4 items-center h-[52px] sm:h-[58px] px-1 sm:px-4">
          <button
            type="button"
            onClick={() => {
              revealLiveHeader(true);
              setActiveTab('courts');
            }}
            aria-label="코트 현황"
            aria-current={activeTab === 'courts' ? 'page' : undefined}
            title="코트 현황"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'courts'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'courts' && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-10 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3.5 py-1.5 transition-all duration-200 ${
                activeTab === 'courts'
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <LayoutGrid
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'courts' ? 2.3 : 1.95}
              />
              {(snapshot?.activeMatches.length || 0) > 0 && (
                <span className="absolute top-0 right-1 min-w-[16px] h-4 px-1 bg-emerald-500 text-slate-950 text-[9.5px] font-black rounded-full flex items-center justify-center shadow-xs">
                  {snapshot?.activeMatches.length}
                </span>
              )}
            </span>
            <span className="sr-only">코트 현황</span>
          </button>

          <button
            type="button"
            onClick={() => {
              revealLiveHeader(true);
              setActiveTab('games');
            }}
            aria-label="게임 목록"
            aria-current={activeTab === 'games' ? 'page' : undefined}
            title="게임 목록"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'games'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'games' && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-10 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3.5 py-1.5 transition-all duration-200 ${
                activeTab === 'games'
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <Layers
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'games' ? 2.3 : 1.95}
              />
              {(snapshot?.queuedMatches.length || 0) > 0 && (
                <span className="absolute top-0 right-1 min-w-[16px] h-4 px-1 bg-amber-400 text-slate-950 text-[9.5px] font-black rounded-full flex items-center justify-center shadow-xs">
                  {snapshot?.queuedMatches.length}
                </span>
              )}
            </span>
            <span className="sr-only">게임 목록</span>
          </button>

          <button
            type="button"
            onClick={() => {
              revealLiveHeader(true);
              setActiveTab('players');
            }}
            aria-label="참가자 명단"
            aria-current={activeTab === 'players' ? 'page' : undefined}
            title="참가자 명단"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'players'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'players' && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-10 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3.5 py-1.5 transition-all duration-200 ${
                activeTab === 'players'
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <User
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'players' ? 2.3 : 1.95}
              />
              <span className="absolute top-0 right-0.5 text-[9.5px] font-mono font-bold text-slate-800 dark:text-slate-100 bg-white/85 dark:bg-slate-800/90 px-1 rounded-full border border-slate-300/80 dark:border-slate-600/80 leading-[14px]">
                {attendedPlayers.length}
              </span>
            </span>
            <span className="sr-only">참가자 명단</span>
          </button>

          <button
            type="button"
            onClick={() => {
              revealLiveHeader(true);
              setActiveTab('history');
            }}
            aria-label="대진 기록"
            aria-current={activeTab === 'history' ? 'page' : undefined}
            title="대진 기록"
            className={`relative flex items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              activeTab === 'history'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-600 dark:text-slate-300/85 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {activeTab === 'history' && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-10 sm:w-14 h-0.5 bg-emerald-500 dark:bg-emerald-400 rounded-b-full" />
            )}
            <span
              className={`relative flex items-center justify-center rounded-2xl px-3.5 py-1.5 transition-all duration-200 ${
                activeTab === 'history'
                  ? 'bg-emerald-500/[0.14] dark:bg-emerald-400/[0.16]'
                  : ''
              }`}
            >
              <History
                className="w-[22px] h-[22px] sm:w-6 sm:h-6"
                strokeWidth={activeTab === 'history' ? 2.3 : 1.95}
              />
            </span>
            <span className="sr-only">대진 기록</span>
          </button>
        </div>
      </nav>

      {/* Double-Back-to-Exit Toast for Standalone Live Board */}
      {showLiveExitToast && (
        <div
          role="status"
          aria-live="polite"
          data-exit-toast="true"
          className="fixed bottom-[calc(4.75rem+var(--app-safe-bottom))] left-1/2 -translate-x-1/2 z-[165] px-4 py-2.5 rounded-full bg-slate-900/95 dark:bg-slate-800/95 border border-slate-700/80 text-white text-xs sm:text-sm font-bold shadow-xl backdrop-blur-md whitespace-nowrap pointer-events-none animate-in fade-in slide-in-from-bottom-2 duration-150"
        >
          종료하시려면 다시 누르세요
        </div>
      )}
    </div>
  );
};

