import React, { useState, useEffect, useMemo } from 'react';
import { MasterMember, Player, TIER_LABELS } from '../types';
import {
  X,
  Search,
  AlertCircle,
  RotateCcw,
  Unlink2,
  ShieldAlert,
  CheckCircle2,
} from 'lucide-react';
import { soundEffects } from '../utils/audio';
import {
  MAX_EXCLUSIONS_PER_MEMBER,
  areMasterMembersExcluded,
  getUniqueMasterExclusionPairs,
  addMasterExclusionPair,
  removeMasterExclusionPair,
  clearAllMasterExclusions,
} from '../utils/exclusionUtils';
import { isTestPlayer } from '../utils/masterMemberStorage';
import { BrokenHeartIcon } from './BrokenHeartIcon';
import { useBackHandler } from '../utils/backHandler';

interface MatchExclusionModalProps {
  isOpen: boolean;
  onClose: () => void;
  masterMembers: MasterMember[];
  onUpdateMasterMembers: (members: MasterMember[]) => void;
  currentPlayers: Player[];
}

export const MatchExclusionModal: React.FC<MatchExclusionModalProps> = ({
  isOpen,
  onClose,
  masterMembers,
  onUpdateMasterMembers,
  currentPlayers,
}) => {
  const [selectedMember1Id, setSelectedMember1Id] = useState<string>('');
  const [selectedMember2Id, setSelectedMember2Id] = useState<string>('');
  const [memberSearch, setMemberSearch] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  useBackHandler(() => {
    if (!isOpen) return false;
    if (confirmClearAll) {
      setConfirmClearAll(false);
      return true;
    }
    onClose();
    return true;
  }, isOpen);

  useEffect(() => {
    if (isOpen) {
      setSelectedMember1Id('');
      setSelectedMember2Id('');
      setMemberSearch('');
      setErrorMessage(null);
      setConfirmClearAll(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (selectedMember1Id && !masterMembers.some((m) => m.id === selectedMember1Id)) {
      setSelectedMember1Id('');
    }
    if (selectedMember2Id && !masterMembers.some((m) => m.id === selectedMember2Id)) {
      setSelectedMember2Id('');
    }
  }, [masterMembers, selectedMember1Id, selectedMember2Id]);

  const participatingKeySet = useMemo(() => {
    const set = new Set<string>();
    currentPlayers.forEach((p) => {
      if (isTestPlayer(p)) return;
      if (p.masterMemberId) {
        set.add(`id__${p.masterMemberId}`);
      }
      set.add(`${p.name.trim().toLowerCase()}__${p.gender}__${p.tier}`);
    });
    return set;
  }, [currentPlayers]);

  const isMemberParticipatingToday = (m: MasterMember): boolean =>
    participatingKeySet.has(`id__${m.id}`) ||
    participatingKeySet.has(`${m.name.trim().toLowerCase()}__${m.gender}__${m.tier}`);

  const pairs = useMemo(
    () => getUniqueMasterExclusionPairs(masterMembers),
    [masterMembers]
  );

  const selectableMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return masterMembers;
    return masterMembers.filter((m) => {
      if (m.id === selectedMember1Id || m.id === selectedMember2Id) return true;
      const tierShort = (TIER_LABELS[m.tier]?.short || m.tier).toLowerCase();
      return m.name.toLowerCase().includes(q) || tierShort.includes(q);
    });
  }, [masterMembers, memberSearch, selectedMember1Id, selectedMember2Id]);

  if (!isOpen) return null;

  const m1 = masterMembers.find((m) => m.id === selectedMember1Id);
  const m2 = masterMembers.find((m) => m.id === selectedMember2Id);

  const handleAddExclusion = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMessage(null);

    if (!selectedMember1Id || !selectedMember2Id) {
      setErrorMessage('매칭 차단으로 설정할 두 회원을 모두 선택해 주세요.');
      return;
    }

    if (selectedMember1Id === selectedMember2Id) {
      setErrorMessage('서로 다른 두 회원을 선택해야 합니다.');
      return;
    }

    if (!m1 || !m2) {
      setErrorMessage('선택한 회원 정보를 찾을 수 없습니다.');
      return;
    }

    if (areMasterMembersExcluded(m1, m2)) {
      setErrorMessage(`'${m1.name}' 회원과 '${m2.name}' 회원은 이미 매칭 차단으로 등록되어 있습니다.`);
      return;
    }

    if ((m1.excludedMemberIds?.length || 0) >= MAX_EXCLUSIONS_PER_MEMBER) {
      setErrorMessage(`'${m1.name}' 회원은 최대 ${MAX_EXCLUSIONS_PER_MEMBER}명까지만 매칭 차단을 등록할 수 있습니다.`);
      return;
    }

    if ((m2.excludedMemberIds?.length || 0) >= MAX_EXCLUSIONS_PER_MEMBER) {
      setErrorMessage(`'${m2.name}' 회원은 최대 ${MAX_EXCLUSIONS_PER_MEMBER}명까지만 매칭 차단을 등록할 수 있습니다.`);
      return;
    }

    soundEffects.playScorePoint();
    const updated = addMasterExclusionPair(masterMembers, m1.id, m2.id);
    onUpdateMasterMembers(updated);

    setSelectedMember1Id('');
    setSelectedMember2Id('');
  };

  const handleRemovePair = (member1Id: string, member2Id: string) => {
    soundEffects.playRacketHit();
    const updated = removeMasterExclusionPair(masterMembers, member1Id, member2Id);
    onUpdateMasterMembers(updated);
  };

  const handleClearAll = () => {
    if (pairs.length === 0) return;
    soundEffects.playRacketHit();
    const updated = clearAllMasterExclusions(masterMembers);
    onUpdateMasterMembers(updated);
    setConfirmClearAll(false);
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label="매칭 차단 설정"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] flex flex-col bg-white dark:bg-slate-900 border border-rose-500/30 dark:border-rose-500/30 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2.5 bg-slate-100/60 dark:bg-slate-950/60 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-rose-500/20 to-red-500/20 border border-rose-500/35 flex items-center justify-center text-rose-500 dark:text-rose-400 shrink-0">
              <BrokenHeartIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  매칭 차단 설정
                </h2>
                <span className="text-[10px] sm:text-[11px] font-mono px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-700 dark:text-rose-300 font-bold">
                  {pairs.length}쌍 설정됨
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 break-keep">
                지정된 두 회원은 같은 날 참가해도 같은 코트에 배정되지 않습니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="매칭 차단 설정 닫기"
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-5 overflow-y-auto flex-1">
          {/* New Exclusion Pair Form */}
          <div className="p-4 bg-slate-100/80 dark:bg-slate-950/80 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <BrokenHeartIcon className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400" />
                <span>새 매칭 차단 등록</span>
              </div>
              <span className="text-[10px] sm:text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                모든 날 운동에 영구 자동 적용
              </span>
            </div>

            {masterMembers.length < 2 ? (
              <div className="p-4 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/70 dark:bg-slate-900/70 text-xs text-slate-500 dark:text-slate-400 break-keep">
                매칭 차단을 설정하려면 전체 회원이 최소 2명 이상 등록되어 있어야 합니다.
              </div>
            ) : (
              <>
                {masterMembers.length > 8 && (
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder="회원 이름 검색으로 빠르게 찾기..."
                      className="w-full pl-8 pr-8 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-rose-400"
                    />
                    {memberSearch && (
                      <button
                        type="button"
                        onClick={() => setMemberSearch('')}
                        aria-label="회원 검색어 지우기"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* Member 1 Selector */}
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                      첫 번째 회원
                    </label>
                    <select
                      value={selectedMember1Id}
                      onChange={(e) => {
                        setSelectedMember1Id(e.target.value);
                        setErrorMessage(null);
                      }}
                      className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-rose-400"
                    >
                      <option value="">회원 선택...</option>
                      {selectableMembers.map((m) => {
                        const tierShort = TIER_LABELS[m.tier]?.short || m.tier;
                        const attending = isMemberParticipatingToday(m);
                        return (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={m.id === selectedMember2Id}
                          >
                            {m.name} ({m.gender === 'M' ? '남' : '여'} / {tierShort})
                            {attending ? ' [오늘 참가]' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  {/* Member 2 Selector */}
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                      두 번째 회원
                    </label>
                    <select
                      value={selectedMember2Id}
                      onChange={(e) => {
                        setSelectedMember2Id(e.target.value);
                        setErrorMessage(null);
                      }}
                      className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-rose-400"
                    >
                      <option value="">회원 선택...</option>
                      {selectableMembers.map((m) => {
                        const tierShort = TIER_LABELS[m.tier]?.short || m.tier;
                        const attending = isMemberParticipatingToday(m);
                        return (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={m.id === selectedMember1Id}
                          >
                            {m.name} ({m.gender === 'M' ? '남' : '여'} / {tierShort})
                            {attending ? ' [오늘 참가]' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {/* Error Message */}
                {errorMessage && (
                  <div
                    role="alert"
                    className="flex items-start gap-1.5 text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 px-3 py-1.5 rounded-lg"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span className="break-keep">{errorMessage}</span>
                  </div>
                )}

                {/* Preview & Submit */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2 min-w-0">
                    {m1 && m2 ? (
                      <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-2.5 py-1 rounded-lg border border-rose-500/25 min-w-0">
                        <span
                          className={`font-bold truncate ${
                            m1.gender === 'M'
                              ? 'text-blue-600 dark:text-blue-400'
                              : 'text-pink-600 dark:text-pink-400'
                          }`}
                        >
                          {m1.name}
                        </span>
                        <BrokenHeartIcon className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400 shrink-0" />
                        <span
                          className={`font-bold truncate ${
                            m2.gender === 'M'
                              ? 'text-blue-600 dark:text-blue-400'
                              : 'text-pink-600 dark:text-pink-400'
                          }`}
                        >
                          {m2.name}
                        </span>
                        <span className="text-slate-500 ml-0.5 shrink-0">같은 코트 차단</span>
                      </div>
                    ) : (
                      <span className="break-keep">
                        같은 코트에 배정되지 않을 두 회원을 선택해 주세요.
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handleAddExclusion()}
                    disabled={!selectedMember1Id || !selectedMember2Id}
                    className="px-4 py-2 bg-gradient-to-r from-rose-500 to-red-500 hover:from-rose-400 hover:to-red-400 disabled:opacity-40 disabled:pointer-events-none text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-all shadow-md shadow-rose-500/20 cursor-pointer shrink-0 active:scale-95"
                  >
                    <BrokenHeartIcon className="w-3.5 h-3.5" />
                    <span>매칭 차단 추가</span>
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Registered Exclusion Pairs List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400" />
                <span>등록된 매칭 차단 목록 ({pairs.length}쌍)</span>
              </span>
              {pairs.length > 0 &&
                (confirmClearAll ? (
                  <div className="flex items-center gap-1.5 animate-in fade-in duration-100">
                    <span className="text-[11px] text-rose-600 dark:text-rose-400 font-bold">
                      전체 해제할까요?
                    </span>
                    <button
                      type="button"
                      onClick={handleClearAll}
                      className="px-2 py-0.5 rounded bg-rose-500 hover:bg-rose-400 text-white font-bold text-[10px] transition-colors cursor-pointer"
                    >
                      확인
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[10px] transition-colors cursor-pointer"
                    >
                      취소
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="text-[11px] text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>전체 해제</span>
                  </button>
                ))}
            </div>

            {pairs.length === 0 ? (
              <div className="p-8 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-100/40 dark:bg-slate-950/40">
                <BrokenHeartIcon className="w-7 h-7 text-slate-400 dark:text-slate-600 mx-auto mb-2" />
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  현재 설정된 매칭 차단이 없습니다
                </div>
                <p className="text-[11px] text-slate-500 mt-1 break-keep">
                  한 번 설정해 두면 운동이 끝나도 사라지지 않고, 수정 전까지 모든 날에 자동 적용됩니다.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {pairs.map((pair) => {
                  const meta1 = TIER_LABELS[pair.member1.tier] || TIER_LABELS.Beginner;
                  const meta2 = TIER_LABELS[pair.member2.tier] || TIER_LABELS.Beginner;
                  const m1Today = isMemberParticipatingToday(pair.member1);
                  const m2Today = isMemberParticipatingToday(pair.member2);
                  const bothToday = m1Today && m2Today;

                  return (
                    <div
                      key={pair.pairKey}
                      className={`px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2.5 transition-colors ${
                        bothToday
                          ? 'bg-rose-50/70 dark:bg-rose-950/25 border-rose-300/70 dark:border-rose-500/35'
                          : 'bg-slate-100 dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      {/* Left: Today Active Status */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {bothToday ? (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded border bg-rose-500/15 border-rose-500/35 text-rose-700 dark:text-rose-300 whitespace-nowrap"
                            title="두 회원 모두 오늘 참가 중 — 오늘 경기에서 자동 분리 적용"
                          >
                            <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                            <span>오늘 적용</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded border bg-white/80 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            상시 적용
                          </span>
                        )}
                      </div>

                      {/* Middle: Member 1 & Member 2 */}
                      <div className="flex items-center gap-1.5 sm:gap-2.5 flex-1 justify-center min-w-0">
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className={`text-xs font-bold truncate ${
                              pair.member1.gender === 'M'
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-pink-600 dark:text-pink-400'
                            }`}
                          >
                            {pair.member1.name}
                          </span>
                          <span
                            className={`text-[9px] px-1 py-0.2 rounded border ${meta1.bg} ${meta1.color} shrink-0`}
                          >
                            {meta1.short}
                          </span>
                        </div>

                        <BrokenHeartIcon className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400 shrink-0" />

                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className={`text-xs font-bold truncate ${
                              pair.member2.gender === 'M'
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-pink-600 dark:text-pink-400'
                            }`}
                          >
                            {pair.member2.name}
                          </span>
                          <span
                            className={`text-[9px] px-1 py-0.2 rounded border ${meta2.bg} ${meta2.color} shrink-0`}
                          >
                            {meta2.short}
                          </span>
                        </div>
                      </div>

                      {/* Right: Remove Exclusion Button */}
                      <button
                        type="button"
                        onClick={() => handleRemovePair(pair.member1.id, pair.member2.id)}
                        title="매칭 차단 해제"
                        className="px-2 py-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/30 text-[11px] font-semibold flex items-center gap-1 transition-all cursor-pointer shrink-0"
                      >
                        <Unlink2 className="w-3 h-3" />
                        <span className="hidden sm:inline">해제</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-950/80 flex items-center justify-between gap-2 shrink-0">
          <div className="text-[11px] text-slate-500 dark:text-slate-400 break-keep">
            전체 회원 관리에서 해제하기 전까지 모든 날의 자동/수동 배정에 자동 동기화됩니다.
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-900 dark:text-white font-semibold text-xs rounded-xl transition-colors cursor-pointer shrink-0"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
