import React, { useEffect, useRef, useState } from 'react';
import { Volume2, X } from 'lucide-react';
import {
  voiceAnnouncer,
  buildCourtEntryAnnouncement,
  estimateCourtAnnouncementDurationMs,
} from '../utils/voiceAnnouncement';
import {
  LiveCourtAnnouncementEvent,
  subscribeAccountVoiceAnnouncements,
  claimAnnouncementEventForTab,
} from '../utils/liveAnnouncementSync';
import {
  COURT_VOICE_ACTIVE_MAX_GLOW_MS,
  COURT_VOICE_BLOCKED_FALLBACK_GLOW_MS,
  clearCourtVoiceHighlight,
  triggerCourtVoiceHighlight,
} from '../utils/courtHighlight';

interface AccountVoiceAnnouncementSyncProps {
  userId: string | null;
}

interface RemoteAnnouncementBanner {
  eventId: string;
  displayText: string;
  blocked: boolean;
}

export const AccountVoiceAnnouncementSync: React.FC<AccountVoiceAnnouncementSyncProps> = ({
  userId,
}) => {
  const [banner, setBanner] = useState<RemoteAnnouncementBanner | null>(null);
  const pendingBlockedEventRef = useRef<LiveCourtAnnouncementEvent | null>(null);
  const bannerHideTimerRef = useRef<number | null>(null);
  const activeRemoteKeyRef = useRef<string | null>(null);
  const playIncomingEventRef = useRef<((evt: LiveCourtAnnouncementEvent) => void) | null>(null);

  useEffect(() => {
    if (!userId) {
      if (bannerHideTimerRef.current !== null) {
        window.clearTimeout(bannerHideTimerRef.current);
        bannerHideTimerRef.current = null;
      }
      pendingBlockedEventRef.current = null;
      if (activeRemoteKeyRef.current) {
        voiceAnnouncer.stop(activeRemoteKeyRef.current);
        activeRemoteKeyRef.current = null;
      }
      clearCourtVoiceHighlight();
      setBanner(null);
      return;
    }

    let active = true;

    const clearBannerTimer = () => {
      if (bannerHideTimerRef.current !== null) {
        window.clearTimeout(bannerHideTimerRef.current);
        bannerHideTimerRef.current = null;
      }
    };

    const clearActiveVoiceDisplay = () => {
      clearBannerTimer();
      pendingBlockedEventRef.current = null;
      activeRemoteKeyRef.current = null;
      clearCourtVoiceHighlight();
      if (!active) return;
      setBanner(null);
    };

    const playIncomingEvent = (evt: LiveCourtAnnouncementEvent) => {
      if (!active) return;
      clearBannerTimer();

      const params = {
        courtName: evt.courtName,
        courtNumber: evt.courtNumber,
        playerNames: evt.playerNames,
      };
      const built = buildCourtEntryAnnouncement(params);
      const displayText = evt.displayText || built.displayText;
      const playbackKey = evt.matchId
        ? `account_remote:${evt.matchId}`
        : `account_remote:${evt.eventId}`;

      activeRemoteKeyRef.current = playbackKey;
      pendingBlockedEventRef.current = null;

      setBanner({
        eventId: evt.eventId,
        displayText,
        blocked: false,
      });

      triggerCourtVoiceHighlight(
        {
          matchId: evt.matchId || undefined,
          courtNumber: evt.courtNumber,
        },
        COURT_VOICE_ACTIVE_MAX_GLOW_MS
      );

      const playbackResult = voiceAnnouncer.playCourtAnnouncement(playbackKey, params, {
        onAutoplayBlocked: () => {
          if (!active || activeRemoteKeyRef.current !== playbackKey) return;
          pendingBlockedEventRef.current = evt;
          clearBannerTimer();
          // Keep BOTH court glow and tap-to-play banner visible while awaiting tap
          triggerCourtVoiceHighlight(
            {
              matchId: evt.matchId || undefined,
              courtNumber: evt.courtNumber,
            },
            COURT_VOICE_BLOCKED_FALLBACK_GLOW_MS
          );
          setBanner({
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

      if (!playbackResult.started) {
        const estimatedMs = estimateCourtAnnouncementDurationMs(params);
        triggerCourtVoiceHighlight(
          {
            matchId: evt.matchId || undefined,
            courtNumber: evt.courtNumber,
          },
          estimatedMs
        );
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
        playIncomingEvent(pending);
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
      if (state.status === 'idle') {
        if (state.reason === 'autoplay_blocked' || pendingBlockedEventRef.current !== null) {
          return;
        }
        if (activeRemoteKeyRef.current !== null) {
          clearActiveVoiceDisplay();
        }
      }
    });

    const unsubAccountAnnouncements = subscribeAccountVoiceAnnouncements(userId, (event) => {
      if (!active) return;

      if (event.action === 'stop') {
        const currentKey = voiceAnnouncer.getActiveKey();
        if (
          activeRemoteKeyRef.current !== null ||
          (event.matchId &&
            (currentKey === event.matchId || currentKey === `account_remote:${event.matchId}`))
        ) {
          voiceAnnouncer.stop();
        }
        clearActiveVoiceDisplay();
        return;
      }

      if (!claimAnnouncementEventForTab(event.eventId)) {
        return;
      }

      playIncomingEvent(event);
    });

    return () => {
      active = false;
      playIncomingEventRef.current = null;
      clearBannerTimer();
      pendingBlockedEventRef.current = null;
      if (activeRemoteKeyRef.current) {
        voiceAnnouncer.stop(activeRemoteKeyRef.current);
        activeRemoteKeyRef.current = null;
      }
      clearCourtVoiceHighlight();
      setBanner(null);
      document.removeEventListener('pointerdown', handleFirstUserInteraction, true);
      document.removeEventListener('mousedown', handleFirstUserInteraction, true);
      document.removeEventListener('click', handleFirstUserInteraction, true);
      document.removeEventListener('touchstart', handleFirstUserInteraction, true);
      document.removeEventListener('keydown', handleFirstUserInteraction, true);
      unsubVoiceState();
      unsubAccountAnnouncements();
    };
  }, [userId]);

  if (!banner) return null;

  return (
    <div
      data-account-voice-banner="true"
      className="fixed top-[calc(var(--app-header-visible-height,44px)+8px)] left-1/2 -translate-x-1/2 z-[68] w-[calc(100%-1.5rem)] max-w-xl pointer-events-auto animate-in fade-in slide-in-from-top-2 duration-150"
    >
      <div
        onClick={() => {
          if (!banner.blocked) return;
          voiceAnnouncer.unlockAudioForAutoplay();
          const pending = pendingBlockedEventRef.current;
          if (pending && playIncomingEventRef.current) {
            pendingBlockedEventRef.current = null;
            playIncomingEventRef.current(pending);
          }
        }}
        className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 shadow-xl backdrop-blur-md transition-all ${
          banner.blocked
            ? 'bg-amber-50/95 dark:bg-amber-950/90 border-amber-400/70 text-amber-950 dark:text-amber-100 cursor-pointer'
            : 'bg-amber-50/95 dark:bg-slate-900/95 border-amber-400/75 dark:border-amber-400/60 text-amber-950 dark:text-amber-100 shadow-amber-500/15'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
              banner.blocked
                ? 'bg-amber-400/30 text-amber-800 dark:text-amber-200'
                : 'bg-amber-400/30 text-amber-800 dark:text-amber-200 animate-pulse'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-black leading-snug break-keep">{banner.displayText}</p>
            {banner.blocked && (
              <p className="text-[10.5px] text-amber-800/90 dark:text-amber-200/90 font-semibold">
                화면을 클릭하거나 터치하면 입장 안내 음성이 바로 재생됩니다
              </p>
            )}
          </div>
        </div>

        {banner.blocked ? (
          <span className="px-2 py-1 rounded-lg bg-amber-400 text-slate-950 text-[10.5px] font-black shrink-0">
            소리 켜기
          </span>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (bannerHideTimerRef.current !== null) {
                window.clearTimeout(bannerHideTimerRef.current);
                bannerHideTimerRef.current = null;
              }
              pendingBlockedEventRef.current = null;
              clearCourtVoiceHighlight();
              if (activeRemoteKeyRef.current) {
                voiceAnnouncer.stop(activeRemoteKeyRef.current);
                activeRemoteKeyRef.current = null;
              } else {
                voiceAnnouncer.stop();
              }
              setBanner(null);
            }}
            aria-label="음성 안내 중지"
            title="음성 안내 중지"
            className="w-6 h-6 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/80 dark:hover:bg-slate-800/80 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
