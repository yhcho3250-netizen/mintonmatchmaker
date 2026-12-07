import React, { useMemo } from 'react';
import { CourtMatch, Player, MatchOptions, extractCourtNumberLabel, formatCourtName } from '../types';
import { X, Play, Clock, Sparkles, Users } from 'lucide-react';
import { AssignQueueMatchPlayersRow } from './AssignQueuePlayerPill';
import { generateSingleCourtMatch, isSpecialMatchTurnReady } from '../utils/matchmaker';
import { useBackHandler } from '../utils/backHandler';

interface AssignQueueModalProps {
  isOpen: boolean;
  onClose: () => void;
  courtNumber: number;
  courtName?: string;
  queuedMatches: CourtMatch[];
  activeMatches: CourtMatch[];
  playersMap: Map<string, Player>;
  allPlayers?: Player[];
  options?: MatchOptions;
  currentRound?: number;
  onOpenGenerateModal?: () => void;
  onSelectMatch: (matchId: string, courtNumber: number) => void;
  onAutoGenerateForCourt?: (courtNumber: number, pregeneratedMatch?: CourtMatch) => void;
}

export const AssignQueueModal: React.FC<AssignQueueModalProps> = ({
  isOpen,
  onClose,
  courtNumber,
  courtName,
  queuedMatches,
  activeMatches,
  playersMap,
  allPlayers = [],
  options,
  currentRound = 1,
  onSelectMatch,
  onAutoGenerateForCourt,
}) => {
  useBackHandler(() => {
    if (!isOpen) return false;
    onClose();
    return true;
  }, isOpen);

  const displayCourtName = formatCourtName(extractCourtNumberLabel(courtName, courtNumber));

  const rosterForSpecial = useMemo(
    () =>
      isOpen
        ? (allPlayers.length > 0 ? allPlayers : Array.from(playersMap.values())).filter(
            (p) => !p.attendancePending
          )
        : [],
    [isOpen, allPlayers, playersMap]
  );

  // 대기열에 정렬된 대기순서 그대로 일반 대기 경기 및 투입 차례가 도래한 스페셜 경기를 후보로 추출 (차례가 안 된 스페셜 대기 경기는 제외)
  const candidateMatches = useMemo(() => {
    if (!isOpen) return [];
    return queuedMatches
      .filter(
        (m) =>
          !m.isSpecialMatch ||
          isSpecialMatchTurnReady(m, rosterForSpecial, activeMatches, queuedMatches, options)
      )
      .slice(0, 5);
  }, [isOpen, queuedMatches, rosterForSpecial, activeMatches, options]);

  const expectedMatchPreview = useMemo(() => {
    if (!isOpen || !options || candidateMatches.length > 0) return null;
    const playerList = allPlayers.filter((p) => !p.attendancePending);
    if (playerList.length < 4) return null;

    const playingPlayerIds = new Set<string>();
    activeMatches.forEach(m => {
      if (m.status !== 'completed') {
        playingPlayerIds.add(m.teamA.player1Id);
        playingPlayerIds.add(m.teamA.player2Id);
        playingPlayerIds.add(m.teamB.player1Id);
        playingPlayerIds.add(m.teamB.player2Id);
      }
    });

    try {
      const res = generateSingleCourtMatch(
        playerList,
        options,
        (currentRound || 0) + 1,
        courtNumber,
        playingPlayerIds,
        queuedMatches,
        activeMatches,
        true
      );
      if (res && res.match) {
        const pA1 = playersMap.get(res.match.teamA.player1Id) || playerList.find(p => p.id === res.match.teamA.player1Id);
        const pA2 = playersMap.get(res.match.teamA.player2Id) || playerList.find(p => p.id === res.match.teamA.player2Id);
        const pB1 = playersMap.get(res.match.teamB.player1Id) || playerList.find(p => p.id === res.match.teamB.player1Id);
        const pB2 = playersMap.get(res.match.teamB.player2Id) || playerList.find(p => p.id === res.match.teamB.player2Id);
        if (pA1 && pA2 && pB1 && pB2) {
          return { pA1, pA2, pB1, pB2, match: res.match };
        }
      }
    } catch {
      // ignore
    }
    return null;
  }, [isOpen, allPlayers, playersMap, options, currentRound, courtNumber, activeMatches, queuedMatches, candidateMatches.length]);

  const resolvedAllPlayers = useMemo(
    () => (allPlayers.length > 0 ? allPlayers : Array.from(playersMap.values())),
    [allPlayers, playersMap]
  );

  if (!isOpen) return null;

  // 다른 코트에 이미 배정(진행) 중인지 확인하는 함수
  const isPlayerActiveOnOtherCourt = (playerId: string): boolean => {
    return activeMatches.some(
      (m) =>
        Number(m.courtNumber) !== Number(courtNumber) &&
        m.status !== 'completed' &&
        (m.teamA.player1Id === playerId ||
          m.teamA.player2Id === playerId ||
          m.teamB.player1Id === playerId ||
          m.teamB.player2Id === playerId)
    );
  };

  const handleSelect = (matchId: string) => {
    onSelectMatch(matchId, courtNumber);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white dark:bg-slate-900 border border-slate-300/80 dark:border-slate-700/80 rounded-2xl w-full max-w-md sm:max-w-[560px] max-h-[90vh] shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-100/50 dark:bg-slate-950/50 gap-4">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
              <Users className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2 whitespace-nowrap">
                <span>배정선수관리</span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-semibold">
                  {displayCourtName}
                </span>
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg transition-colors cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-3.5 sm:p-4 overflow-y-auto space-y-2.5 flex-1">
          {candidateMatches.length === 0 ? (
            <div className="p-5 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-100/40 dark:bg-slate-950/40 w-fit max-w-full mx-auto">
              <Clock className="w-7 h-7 text-slate-600 mx-auto mb-2" />
              <div className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                대기열에 대기 중인 경기가 없습니다
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                현재 대기 중인 참가자들을 기반으로 {displayCourtName}의 다음 복식 경기를 바로 자동 생성할 수 있습니다.
              </p>
              {onAutoGenerateForCourt && (
                <div className="mt-3.5 flex flex-col items-center gap-2.5">
                  {expectedMatchPreview && (
                    <div className="w-fit max-w-full bg-white/90 dark:bg-slate-900/90 border border-emerald-500/30 rounded-xl p-2.5 shadow-md text-center mx-auto">
                      <div className="flex items-center justify-center gap-1.5 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 mb-1.5 pb-1 border-b border-emerald-500/20 whitespace-nowrap">
                        <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>이 코트 투입 예상 선수 (4명)</span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 font-normal ml-0.5">(자동 편성 기준)</span>
                      </div>
                      <div className="w-fit mx-auto bg-slate-100/70 dark:bg-slate-950/70 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center gap-2 text-xs font-bold whitespace-nowrap overflow-hidden">
                        <span className={expectedMatchPreview.pA1.gender === 'M' ? 'text-blue-600 dark:text-blue-400' : 'text-pink-600 dark:text-pink-400'}>
                          {expectedMatchPreview.pA1.name}
                        </span>
                        <span className="text-slate-600 text-[10px]">•</span>
                        <span className={expectedMatchPreview.pA2.gender === 'M' ? 'text-blue-600 dark:text-blue-400' : 'text-pink-600 dark:text-pink-400'}>
                          {expectedMatchPreview.pA2.name}
                        </span>
                        <span className="text-slate-600 text-[10px]">•</span>
                        <span className={expectedMatchPreview.pB1.gender === 'M' ? 'text-blue-600 dark:text-blue-400' : 'text-pink-600 dark:text-pink-400'}>
                          {expectedMatchPreview.pB1.name}
                        </span>
                        <span className="text-slate-600 text-[10px]">•</span>
                        <span className={expectedMatchPreview.pB2.gender === 'M' ? 'text-blue-600 dark:text-blue-400' : 'text-pink-600 dark:text-pink-400'}>
                          {expectedMatchPreview.pB2.name}
                        </span>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onAutoGenerateForCourt(courtNumber, expectedMatchPreview?.match);
                      onClose();
                    }}
                    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-xl shadow-lg shadow-emerald-500/20 transition-all cursor-pointer inline-flex items-center gap-1.5 active:scale-95"
                    title={`${displayCourtName} 경기를 대기 인원으로 자동 편성하여 즉시 시작합니다`}
                  >
                    <Sparkles className="w-3.5 h-3.5 fill-current" />
                    <span>이 코트 경기 자동 생성</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2 w-full">
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-4 px-1">
                <span>선택 가능한 대기 경기 (총 {candidateMatches.length}개)</span>
                <span className="text-[10px] text-orange-700 dark:text-orange-300 font-medium flex items-center gap-1 whitespace-nowrap">
                  <span className="w-2 h-2 rounded-full bg-orange-500 animate-ping" />
                  주황색 발광: 타 코트 진행 중 선수
                </span>
              </div>

              {candidateMatches.map((match, idx) => {
                const matchOrder = idx + 1;
                const isSpecial = Boolean(match.isSpecialMatch);

                return (
                  <div
                    key={match.id}
                    className={`p-2.5 sm:p-3 rounded-xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 shadow-sm w-full ${
                      isSpecial
                        ? 'animate-rainbow-aurora-card'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-950/60 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    {/* Left: Match Info & Players (대기 1순위 경기 배너와 동일한 선수 폰트·박스 크기·균등 정렬) */}
                    <div className="space-y-1.5 min-w-0 flex-1 w-full">
                      {isSpecial && (
                        <div className="flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1 text-[10px] text-slate-900 dark:text-white font-black bg-slate-100/60 dark:bg-slate-950/60 border border-white/30 px-2 py-0.5 rounded-full">
                            <Sparkles className="w-3 h-3 text-amber-800 dark:text-amber-200 animate-spin" style={{ animationDuration: '5s' }} />
                            <span>#{matchOrder} 스페셜 대기 경기 (출전 차례 도착)</span>
                          </span>
                        </div>
                      )}

                      <AssignQueueMatchPlayersRow
                        isSpecial={isSpecial}
                        allPlayers={resolvedAllPlayers}
                        players={[
                          match.teamA.player1Id,
                          match.teamA.player2Id,
                          match.teamB.player1Id,
                          match.teamB.player2Id,
                        ].map((playerId, pIdx) => {
                          const p = playersMap.get(playerId);
                          return {
                            key: p?.id || playerId || String(pIdx),
                            player: p,
                            isDuplicate: p ? isPlayerActiveOnOtherCourt(p.id) : false,
                          };
                        })}
                      />
                    </div>

                    {/* Right: Assign Button */}
                    <div className="flex items-center justify-center shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSelect(match.id)}
                        className={`w-full sm:w-auto px-3 py-1.5 font-bold text-xs rounded-xl flex items-center justify-center gap-1 transition-all active:scale-95 cursor-pointer whitespace-nowrap ${
                          isSpecial
                            ? 'animate-rainbow-aurora-btn text-white font-black'
                            : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md shadow-emerald-500/20'
                        }`}
                        title={
                          isSpecial
                            ? `스페셜 경기를 ${displayCourtName}에 즉시 투입합니다`
                            : `#${matchOrder} 경기를 ${displayCourtName}에 배정합니다`
                        }
                      >
                        <Play className="w-3 h-3 fill-current" />
                        <span>{isSpecial ? '스페셜 경기 즉시 투입' : '이 코트에 배정'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-100/50 dark:bg-slate-950/50 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-800 border border-slate-300/80 dark:border-slate-700/80 rounded-xl transition-colors cursor-pointer w-full sm:w-auto text-center"
          >
            닫기 (코트 비워두기)
          </button>
        </div>
      </div>
    </div>
  );
};
