import React, { useState, useMemo, useRef, useEffect } from 'react';
import { MasterMember, Player, Gender, Tier, TIER_LABELS } from '../types';
import {
  X,
  Users,
  Search,
  UserPlus,
  Plus,
  Trash2,
  Edit2,
  AlertCircle,
  CheckCircle2,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  Lock,
  Eye,
  EyeOff,
} from 'lucide-react';
import { soundEffects } from '../utils/audio';
import { isTestPlayer } from '../utils/masterMemberStorage';
import {
  getStoredAuthUser,
  isLocalAccountId,
  resetNativeMasterMembersWithPassword,
  reauthenticateGoogleAccount,
} from '../utils/authStorage';
import { useBackHandler } from '../utils/backHandler';
import { DragScrollContainer } from './DragScrollContainer';
import { BrokenHeartIcon } from './BrokenHeartIcon';
import { MatchExclusionModal } from './MatchExclusionModal';
import {
  cleanupDeletedMasterMemberExclusions,
  getExcludedMembersForMember,
  getUniqueMasterExclusionPairs,
} from '../utils/exclusionUtils';

const STATS_TIER_CONFIG: {
  tier: Tier;
  label: string;
  barClass: string;
  dotClass: string;
  textClass: string;
  activeButtonClass: string;
}[] = [
  {
    tier: 'A',
    label: 'A조',
    barClass: 'bg-amber-400 dark:bg-amber-400',
    dotClass: 'bg-amber-400',
    textClass: 'text-amber-600 dark:text-amber-400',
    activeButtonClass:
      'border-amber-500 text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/15 font-bold shadow-xs',
  },
  {
    tier: 'B',
    label: 'B조',
    barClass: 'bg-emerald-500 dark:bg-emerald-400',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-600 dark:text-emerald-400',
    activeButtonClass:
      'border-emerald-500 text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 font-bold shadow-xs',
  },
  {
    tier: 'C',
    label: 'C조',
    barClass: 'bg-sky-500 dark:bg-sky-400',
    dotClass: 'bg-sky-500',
    textClass: 'text-sky-600 dark:text-sky-400',
    activeButtonClass:
      'border-sky-500 text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-500/15 font-bold shadow-xs',
  },
  {
    tier: 'D',
    label: 'D조',
    barClass: 'bg-indigo-500 dark:bg-indigo-400',
    dotClass: 'bg-indigo-500',
    textClass: 'text-indigo-600 dark:text-indigo-400',
    activeButtonClass:
      'border-indigo-500 text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/15 font-bold shadow-xs',
  },
  {
    tier: 'Beginner',
    label: 'E조',
    barClass: 'bg-purple-500 dark:bg-purple-400',
    dotClass: 'bg-purple-500',
    textClass: 'text-purple-600 dark:text-purple-400',
    activeButtonClass:
      'border-purple-500 text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-500/15 font-bold shadow-xs',
  },
];

interface MasterMemberModalProps {
  isOpen: boolean;
  onClose: () => void;
  masterMembers: MasterMember[];
  onUpdateMasterMembers: (members: MasterMember[]) => void;
  currentPlayers: Player[];
  onAddPlayerToToday: (
    name: string,
    gender: Gender,
    tier: Tier,
    masterMemberId?: string
  ) => void;
  onUpdatePlayers?: (players: Player[]) => void;
  onSyncMemberEdit?: (oldMember: MasterMember, updatedMember: MasterMember) => void;
}

export const MasterMemberModal: React.FC<MasterMemberModalProps> = ({
  isOpen,
  onClose,
  masterMembers,
  onUpdateMasterMembers,
  currentPlayers,
  onAddPlayerToToday,
  onUpdatePlayers,
  onSyncMemberEdit,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<Tier | 'ALL'>('ALL');
  const [genderFilter, setGenderFilter] = useState<Gender | 'ALL'>('ALL');
  const [showAddForm, setShowAddForm] = useState(false);
  const [isStatsCollapsed, setIsStatsCollapsed] = useState(false);
  const [isSearchBannerHidden, setIsSearchBannerHidden] = useState(false);

  // Scroll-hide refs for search banner
  const memberListRef = useRef<HTMLDivElement>(null);
  const searchBannerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastScrollTopRef = useRef<number>(0);
  const scrollAccumRef = useRef<number>(0);
  const transitionLockUntilRef = useRef<number>(0);
  const touchStartYRef = useRef<number | null>(null);

  // New Member Form State
  const [newName, setNewName] = useState('');
  const [newGender, setNewGender] = useState<Gender | null>(null);
  const [newTier, setNewTier] = useState<Tier | null>(null);
  const newMemberNameInputRef = useRef<HTMLInputElement>(null);

  // Editing Member State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editGender, setEditGender] = useState<Gender>('M');
  const [editTier, setEditTier] = useState<Tier>('C');
  const editMemberNameInputRef = useRef<HTMLInputElement>(null);

  // In-app Alert / Confirm Dialog States
  const [modalAlert, setModalAlert] = useState<string | null>(null);
  const [deleteConfirmMember, setDeleteConfirmMember] = useState<MasterMember | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showResetPasswordPrompt, setShowResetPasswordPrompt] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
  const [isVerifyingResetPassword, setIsVerifyingResetPassword] = useState(false);
  const [showExclusionModal, setShowExclusionModal] = useState(false);

  const exclusionPairsCount = useMemo(
    () => getUniqueMasterExclusionPairs(masterMembers).length,
    [masterMembers]
  );

  // Currently participating players key set (id and name + gender + tier) for fast lookup
  const participatingKeySet = useMemo(() => {
    const set = new Set<string>();
    currentPlayers.forEach((p) => {
      if (isTestPlayer(p)) return; // 테스트 생성 선수는 전체 회원과 무관하므로 제외
      if (p.masterMemberId) {
        set.add(`id__${p.masterMemberId}`);
      }
      set.add(`${p.name.trim().toLowerCase()}__${p.gender}__${p.tier}`);
    });
    return set;
  }, [currentPlayers]);

  // 전체 회원 남/여 비율 및 A~E 급수 비율 통계 (S조 제외)
  const memberStats = useMemo(() => {
    let maleCount = 0;
    let femaleCount = 0;
    const tierCounts: Record<Tier, number> = {
      S: 0,
      A: 0,
      B: 0,
      C: 0,
      D: 0,
      Beginner: 0,
    };

    masterMembers.forEach((m) => {
      if (m.gender === 'M') maleCount += 1;
      else if (m.gender === 'F') femaleCount += 1;
      if (tierCounts[m.tier] !== undefined) {
        tierCounts[m.tier] += 1;
      }
    });

    const genderTotal = maleCount + femaleCount;
    const malePercent = genderTotal > 0 ? Math.round((maleCount / genderTotal) * 100) : 0;
    const femalePercent = genderTotal > 0 ? 100 - malePercent : 0;

    const tierTotal = STATS_TIER_CONFIG.reduce(
      (sum, item) => sum + (tierCounts[item.tier] || 0),
      0
    );

    return {
      total: masterMembers.length,
      maleCount,
      femaleCount,
      genderTotal,
      malePercent,
      femalePercent,
      tierCounts,
      tierTotal,
    };
  }, [masterMembers]);

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const isFiltered = tierFilter !== 'ALL' || genderFilter !== 'ALL' || trimmedSearch.length > 0;

  const filteredMembers = useMemo(() => {
    return masterMembers.filter((m) => {
      if (tierFilter !== 'ALL' && m.tier !== tierFilter) return false;
      if (genderFilter !== 'ALL' && m.gender !== genderFilter) return false;
      if (!trimmedSearch) return true;
      const tierShort = (TIER_LABELS[m.tier]?.short || m.tier).toLowerCase();
      const genderLabel = m.gender === 'M' ? '남성' : '여성';
      return (
        m.name.toLowerCase().includes(trimmedSearch) ||
        tierShort.includes(trimmedSearch) ||
        genderLabel.includes(trimmedSearch)
      );
    });
  }, [masterMembers, tierFilter, genderFilter, trimmedSearch]);

  // 모달을 열 때마다 이전 편집/확인 다이얼로그 및 필터/배너 잔여 상태 초기화
  useEffect(() => {
    if (isOpen) {
      setEditingId(null);
      setModalAlert(null);
      setDeleteConfirmMember(null);
      setShowResetConfirm(false);
      setShowExclusionModal(false);
      setTierFilter('ALL');
      setGenderFilter('ALL');
      setSearchQuery('');
      setIsStatsCollapsed(false);
      setIsSearchBannerHidden(false);
      lastScrollTopRef.current = 0;
      scrollAccumRef.current = 0;
      transitionLockUntilRef.current = 0;
    }
  }, [isOpen]);

  // 회원 목록이 필터/삭제/비율 접기 등으로 짧아져 스크롤이 불필요해지면 검색 배너 자동 복원
  useEffect(() => {
    if (!isOpen || !isSearchBannerHidden) return;
    const checkAndRestore = () => {
      const el = memberListRef.current;
      if (!el) return;
      if (el.scrollHeight <= el.clientHeight + 4) {
        transitionLockUntilRef.current = performance.now() + 320;
        scrollAccumRef.current = 0;
        setIsSearchBannerHidden(false);
      }
    };
    const rafId = requestAnimationFrame(checkAndRestore);
    const timerId = window.setTimeout(checkAndRestore, 340);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [isOpen, isSearchBannerHidden, filteredMembers.length, showAddForm, isStatsCollapsed]);

  const toggleStatsCollapsed = () => {
    transitionLockUntilRef.current = performance.now() + 340;
    scrollAccumRef.current = 0;
    setIsStatsCollapsed((prev) => !prev);
  };

  const revealSearchBanner = () => {
    setIsSearchBannerHidden((prev) => {
      if (!prev) return false;
      transitionLockUntilRef.current = performance.now() + 320;
      scrollAccumRef.current = 0;
      return false;
    });
  };

  const handleMemberListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const currentTop = Math.max(0, el.scrollTop);
    const prevTop = lastScrollTopRef.current;
    const delta = currentTop - prevTop;
    lastScrollTopRef.current = currentTop;

    // 애니메이션 전환 중 발생하는 레이아웃 변화 스크롤은 무시 (바운스 방지)
    if (performance.now() < transitionLockUntilRef.current) {
      scrollAccumRef.current = 0;
      return;
    }

    // 맨 위에 도달하면 항상 검색 배너 표시
    if (currentTop <= 6) {
      scrollAccumRef.current = 0;
      if (isSearchBannerHidden) {
        transitionLockUntilRef.current = performance.now() + 320;
        setIsSearchBannerHidden(false);
      }
      return;
    }

    if (delta === 0) return;

    // 스크롤 방향이 바뀌면 누적 이동량 초기화
    if ((delta > 0 && scrollAccumRef.current < 0) || (delta < 0 && scrollAccumRef.current > 0)) {
      scrollAccumRef.current = 0;
    }
    scrollAccumRef.current += delta;

    // 아래로 스크롤 시 검색 배너를 위로 자연스럽게 숨김
    if (!isSearchBannerHidden && scrollAccumRef.current > 16 && currentTop > 16) {
      if (document.activeElement === searchInputRef.current) {
        scrollAccumRef.current = 0;
        return;
      }
      const bannerHeight = searchBannerRef.current?.offsetHeight || 96;
      const maxScroll = el.scrollHeight - el.clientHeight;
      // 배너가 접힌 뒤에도 스크롤 여유가 유지되는 경우에만 숨김 (목록 튕김 방지)
      if (maxScroll > bannerHeight + 8) {
        transitionLockUntilRef.current = performance.now() + 320;
        scrollAccumRef.current = 0;
        setIsSearchBannerHidden(true);
      }
      return;
    }

    // 위로 스크롤 시 하단 오버스크롤 바운스가 아니면 검색 배너 다시 표시
    const isAtBottomBounce = currentTop + el.clientHeight >= el.scrollHeight - 6;
    if (isSearchBannerHidden && scrollAccumRef.current < -12 && !isAtBottomBounce) {
      transitionLockUntilRef.current = performance.now() + 320;
      scrollAccumRef.current = 0;
      setIsSearchBannerHidden(false);
    }
  };

  const handleMemberListWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (isSearchBannerHidden && e.deltaY < -4) {
      const el = memberListRef.current;
      if (el && el.scrollTop <= 4) {
        revealSearchBanner();
      }
    }
  };

  const handleMemberListTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleMemberListTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isSearchBannerHidden || touchStartYRef.current === null) return;
    const currentY = e.touches[0]?.clientY;
    if (currentY === undefined) return;
    const pullDownDelta = currentY - touchStartYRef.current;
    const el = memberListRef.current;
    if (pullDownDelta > 18 && el && el.scrollTop <= 4) {
      revealSearchBanner();
      touchStartYRef.current = currentY;
    }
  };

  const handleMemberListTouchEnd = () => {
    touchStartYRef.current = null;
  };

  const closeResetPasswordPrompt = () => {
    if (isVerifyingResetPassword) return;
    setShowResetPasswordPrompt(false);
    setResetPassword('');
    setShowResetPassword(false);
    setResetPasswordError(null);
  };

  useEffect(() => {
    if (!isOpen) {
      setShowResetConfirm(false);
      setShowResetPasswordPrompt(false);
      setShowExclusionModal(false);
      setResetPassword('');
      setShowResetPassword(false);
      setResetPasswordError(null);
      setIsVerifyingResetPassword(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!showResetPasswordPrompt) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isVerifyingResetPassword) {
        e.preventDefault();
        soundEffects.playRacketHit();
        setShowResetPasswordPrompt(false);
        setResetPassword('');
        setShowResetPassword(false);
        setResetPasswordError(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showResetPasswordPrompt, isVerifyingResetPassword]);

  useBackHandler(() => {
    if (!isOpen) return false;
    if (modalAlert !== null) {
      setModalAlert(null);
      return true;
    }
    if (deleteConfirmMember !== null) {
      setDeleteConfirmMember(null);
      return true;
    }
    if (showResetPasswordPrompt) {
      if (!isVerifyingResetPassword) {
        setShowResetPasswordPrompt(false);
        setResetPassword('');
        setShowResetPassword(false);
        setResetPasswordError(null);
      }
      return true;
    }
    if (showResetConfirm) {
      setShowResetConfirm(false);
      return true;
    }
    if (showExclusionModal) {
      setShowExclusionModal(false);
      return true;
    }
    if (editingId !== null) {
      setEditingId(null);
      return true;
    }
    if (showAddForm) {
      setShowAddForm(false);
      return true;
    }
    onClose();
    return true;
  }, isOpen);

  if (!isOpen) return null;

  const handleCreateMember = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    if (!cleanName) {
      soundEffects.playScorePoint();
      setModalAlert('회원 이름을 입력해주세요.');
      return;
    }
    if (!newGender || !newTier) {
      soundEffects.playScorePoint();
      setModalAlert('성별과 급수를 모두 선택해주세요.');
      return;
    }

    // 이름, 성별, 급수가 모두 일치하는 동일 회원이 이미 있는지 확인
    const exactExisting = masterMembers.find(
      (m) =>
        m.name.trim().toLowerCase() === cleanName.toLowerCase() &&
        m.gender === newGender &&
        m.tier === newTier
    );

    if (exactExisting) {
      soundEffects.playScorePoint();
      setModalAlert(
        `'${cleanName}' (${newGender === 'M' ? '남성' : '여성'}, ${
          TIER_LABELS[newTier]?.short || newTier
        }) 선수는 이미 전체 회원에 등록되어 있습니다.`
      );
      return;
    }

    // 회원 등록 (꼬깔 번호는 당일 참가자 전용이므로 전체 회원 명부에서는 입력 불필요)
    soundEffects.playWhistle();

    const newMember: MasterMember = {
      id: `master_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      gender: newGender,
      tier: newTier,
      registeredAt: Date.now(),
    };

    const updated = [...masterMembers, newMember].sort((a, b) => {
      const nameDiff = a.name.localeCompare(b.name, 'ko');
      if (nameDiff !== 0) return nameDiff;
      const genderDiff = a.gender.localeCompare(b.gender);
      if (genderDiff !== 0) return genderDiff;
      return a.tier.localeCompare(b.tier);
    });
    onUpdateMasterMembers(updated);

    // 당일 참가자 명단에 동일 선수가 이미 있는 경우 masterMemberId 연동 보장 (테스트 선수 제외)
    if (onUpdatePlayers) {
      const hasMatch = currentPlayers.some(
        (p) =>
          !isTestPlayer(p) &&
          p.name.trim().toLowerCase() === cleanName.toLowerCase() &&
          p.gender === newGender &&
          p.tier === newTier &&
          p.masterMemberId !== newMember.id
      );
      if (hasMatch) {
        onUpdatePlayers(
          currentPlayers.map((p) =>
            !isTestPlayer(p) &&
            p.name.trim().toLowerCase() === cleanName.toLowerCase() &&
            p.gender === newGender &&
            p.tier === newTier
              ? { ...p, masterMemberId: newMember.id }
              : p
          )
        );
      }
    }

    // Reset form and keep focus for consecutive registration (연속 등록 지원)
    setNewName('');
    setNewGender(null);
    setNewTier(null);
    requestAnimationFrame(() => {
      try {
        newMemberNameInputRef.current?.focus({ preventScroll: true });
      } catch {
        newMemberNameInputRef.current?.focus();
      }
    });
  };

  const handleStartEdit = (member: MasterMember) => {
    setEditingId(member.id);
    setEditName(member.name);
    setEditGender(member.gender);
    setEditTier(member.tier);
    requestAnimationFrame(() => {
      try {
        editMemberNameInputRef.current?.focus({ preventScroll: true });
        editMemberNameInputRef.current?.select();
      } catch {
        editMemberNameInputRef.current?.focus();
      }
    });
  };

  const handleSaveEdit = (id: string) => {
    const cleanName = editName.trim();
    if (!cleanName) {
      soundEffects.playScorePoint();
      setModalAlert('이름을 입력해주세요.');
      return;
    }

    // 수정 시 다른 회원과 이름+성별+급수가 완전히 중복되는지 검사
    const exactConflict = masterMembers.find(
      (m) =>
        m.id !== id &&
        m.name.trim().toLowerCase() === cleanName.toLowerCase() &&
        m.gender === editGender &&
        m.tier === editTier
    );

    if (exactConflict) {
      soundEffects.playScorePoint();
      setModalAlert(
        `'${cleanName}' (${editGender === 'M' ? '남성' : '여성'}, ${
          TIER_LABELS[editTier]?.short || editTier
        }) 회원이 이미 존재합니다.`
      );
      return;
    }

    const targetOld = masterMembers.find((m) => m.id === id);
    const updatedMemberObj: MasterMember = {
      id,
      name: cleanName,
      gender: editGender,
      tier: editTier,
      registeredAt: targetOld?.registeredAt || Date.now(),
      ...(targetOld?.excludedMemberIds && targetOld.excludedMemberIds.length > 0
        ? { excludedMemberIds: targetOld.excludedMemberIds }
        : {}),
    };

    const updated = masterMembers
      .map((m) => (m.id === id ? updatedMemberObj : m))
      .sort((a, b) => {
        const nameDiff = a.name.localeCompare(b.name, 'ko');
        if (nameDiff !== 0) return nameDiff;
        const genderDiff = a.gender.localeCompare(b.gender);
        if (genderDiff !== 0) return genderDiff;
        return a.tier.localeCompare(b.tier);
      });

    onUpdateMasterMembers(updated);
    setEditingId(null);
    soundEffects.playRacketHit();

    // 전체 회원 관리에서 정보가 수정되었을 때 당일 참가자 명단에 있는 해당 선수의 기본 정보도 1:1 동기화 (꼬깔 번호 유지, 테스트 선수 제외)
    if (onUpdatePlayers && targetOld) {
      let playerChanged = false;
      const syncedPlayers = currentPlayers.map((p) => {
        if (isTestPlayer(p)) return p;
        const isTarget =
          (p.masterMemberId && p.masterMemberId === id) ||
          (!p.masterMemberId &&
            p.name.trim().toLowerCase() === targetOld.name.trim().toLowerCase() &&
            p.gender === targetOld.gender &&
            p.tier === targetOld.tier);

        if (isTarget) {
          playerChanged = true;
          return {
            ...p,
            name: cleanName,
            gender: editGender,
            tier: editTier,
            masterMemberId: id,
          };
        }
        return p;
      });
      if (playerChanged) {
        onUpdatePlayers(syncedPlayers);
      }
    }

    if (onSyncMemberEdit && targetOld) {
      onSyncMemberEdit(targetOld, updatedMemberObj);
    }
  };

  const handleDeleteMember = (member: MasterMember) => {
    setDeleteConfirmMember(member);
  };

  const confirmDeleteMember = () => {
    if (!deleteConfirmMember) return;
    const updated = cleanupDeletedMasterMemberExclusions(
      masterMembers,
      deleteConfirmMember.id
    );
    onUpdateMasterMembers(updated);
    soundEffects.playScorePoint();
    setDeleteConfirmMember(null);
  };

  const handleAddMemberToToday = (member: MasterMember) => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    soundEffects.playWhistle();
    onAddPlayerToToday(member.name, member.gender, member.tier, member.id);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 md:p-6 bg-slate-100/85 dark:bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-150">
      <div className="relative w-full max-w-2xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-300/80 dark:border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-3 sm:px-6 py-3 sm:py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-950/60 flex flex-col gap-2 shrink-0">
          {/* 1행: 상단 아이콘 + 전체 회원 관리 문구 + 매칭 차단 버튼 + 회원 등록 버튼 + 닫기 버튼 (항상 같은 라인) */}
          <div className="flex items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-purple-500/10 border border-purple-500/30 flex items-center justify-center text-purple-600 dark:text-purple-400 shrink-0">
                <Users className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
              <h2 className="text-[13px] sm:text-base font-bold text-slate-900 dark:text-white whitespace-nowrap">
                전체 회원 관리
              </h2>
            </div>

            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  setShowExclusionModal(true);
                }}
                className="px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-bold rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-600 dark:text-rose-400 flex items-center gap-1 transition-all cursor-pointer shadow-xs active:scale-95 whitespace-nowrap shrink-0"
                title="매칭 차단 설정 (지정한 회원끼리 같은 코트 배정 금지)"
                aria-label="매칭 차단 설정"
              >
                <BrokenHeartIcon className="w-3.5 h-3.5 shrink-0" />
                <span>매칭 차단</span>
                {exclusionPairsCount > 0 && (
                  <span className="px-1 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-mono leading-tight">
                    {exclusionPairsCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAddForm((prev) => {
                    const next = !prev;
                    if (next) {
                      requestAnimationFrame(() => {
                        newMemberNameInputRef.current?.focus({ preventScroll: true });
                      });
                    }
                    return next;
                  });
                }}
                className="px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1 transition-all cursor-pointer shadow-sm active:scale-95 whitespace-nowrap shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5 shrink-0" />
                <span>{showAddForm ? '접기' : '회원 등록'}</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="p-1 sm:p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                aria-label="전체 회원 관리 닫기"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Direct Add Member Form (Collapsible) */}
        {showAddForm && (
          <form
            onSubmit={handleCreateMember}
            className="p-4 bg-slate-100/70 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 space-y-3 shrink-0 animate-in slide-in-from-top-2 duration-150"
          >
            <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>신규 전체 회원 등록</span>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <input
                ref={newMemberNameInputRef}
                type="text"
                placeholder="회원 이름 (예: 박지성)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="flex-1 px-3.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />

              {/* Gender */}
              <div className="flex items-center bg-white dark:bg-slate-900 p-0.5 rounded-xl border border-slate-300 dark:border-slate-700 shrink-0">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setNewGender('M')}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                    newGender === 'M'
                      ? 'bg-blue-500/20 text-blue-600 dark:text-blue-400 border border-blue-500/40'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  남성
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setNewGender('F')}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                    newGender === 'F'
                      ? 'bg-pink-500/20 text-pink-600 dark:text-pink-400 border border-pink-500/40'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  여성
                </button>
              </div>

              {/* Tier */}
              <div className="flex items-center gap-1 shrink-0 overflow-x-auto">
                {(['S', 'A', 'B', 'C', 'D', 'Beginner'] as Tier[]).map((t) => {
                  const isSelected = newTier === t;
                  const meta = TIER_LABELS[t];
                  return (
                    <button
                      key={t}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setNewTier(t)}
                      className={`px-2 py-1 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                        isSelected
                          ? `${meta.bg} ${meta.color} ring-1 ring-emerald-400`
                          : 'border-slate-200 dark:border-slate-800 text-slate-500 bg-white dark:bg-slate-900 hover:text-slate-800 dark:hover:text-slate-300'
                      }`}
                    >
                      {meta.short}
                    </button>
                  );
                })}
              </div>

              <button
                type="submit"
                onMouseDown={(e) => e.preventDefault()}
                className="px-3.5 py-1.5 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs rounded-xl flex items-center justify-center gap-1 transition-colors cursor-pointer shrink-0"
              >
                <span>등록</span>
              </button>
            </div>
          </form>
        )}

        {/* Member Ratio Stats (Gender + A~E Tier excluding S) & Search/Filter Bar */}
        <div
          className={`px-4 sm:px-6 bg-slate-50/90 dark:bg-slate-950/60 border-b border-slate-200/80 dark:border-slate-800/80 shrink-0 transition-[padding] duration-300 ease-out ${
            isStatsCollapsed
              ? isSearchBannerHidden
                ? 'py-1.5'
                : 'pt-1.5 pb-2.5'
              : isSearchBannerHidden
              ? 'pt-3 pb-1.5'
              : 'pt-3 pb-3'
          }`}
        >
          {/* 남/여 비율 + A~E 급수 비율 및 인원 수 범례 (접기/펼치기 가능) */}
          <div
            className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
              isStatsCollapsed
                ? 'grid-rows-[0fr] opacity-0 pointer-events-none'
                : 'grid-rows-[1fr] opacity-100'
            }`}
            aria-hidden={isStatsCollapsed}
          >
            <div className="overflow-hidden">
              <div
                className={`space-y-2.5 transition-transform duration-300 ease-out ${
                  isStatsCollapsed ? '-translate-y-3' : 'translate-y-0'
                }`}
              >
                {/* 남/여 비율 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <button
                      type="button"
                      tabIndex={isStatsCollapsed ? -1 : 0}
                      onClick={() => {
                        revealSearchBanner();
                        setGenderFilter((prev) => (prev === 'M' ? 'ALL' : 'M'));
                      }}
                      className={`flex items-center gap-1 text-blue-600 dark:text-blue-400 transition-opacity cursor-pointer ${
                        genderFilter === 'F' ? 'opacity-45 hover:opacity-80' : 'opacity-100'
                      }`}
                      title="남성 회원만 보기"
                    >
                      <span>남 {memberStats.maleCount}명</span>
                      {memberStats.genderTotal > 0 && (
                        <span className="text-[11px] font-mono font-semibold opacity-75">
                          ({memberStats.malePercent}%)
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      tabIndex={isStatsCollapsed ? -1 : 0}
                      onClick={() => {
                        revealSearchBanner();
                        setGenderFilter((prev) => (prev === 'F' ? 'ALL' : 'F'));
                      }}
                      className={`flex items-center gap-1 text-rose-500 dark:text-pink-400 transition-opacity cursor-pointer ${
                        genderFilter === 'M' ? 'opacity-45 hover:opacity-80' : 'opacity-100'
                      }`}
                      title="여성 회원만 보기"
                    >
                      {memberStats.genderTotal > 0 && (
                        <span className="text-[11px] font-mono font-semibold opacity-75">
                          ({memberStats.femalePercent}%)
                        </span>
                      )}
                      <span>여 {memberStats.femaleCount}명</span>
                    </button>
                  </div>

                  {/* 성별 비율 바 */}
                  <div className="h-2.5 w-full flex items-center gap-1">
                    {memberStats.genderTotal === 0 ? (
                      <div className="w-full h-full rounded-full bg-slate-200 dark:bg-slate-800" />
                    ) : (
                      <>
                        {memberStats.maleCount > 0 && (
                          <button
                            type="button"
                            tabIndex={isStatsCollapsed ? -1 : 0}
                            aria-label={`남성 ${memberStats.maleCount}명 (${memberStats.malePercent}%)`}
                            onClick={() => {
                              revealSearchBanner();
                              setGenderFilter((prev) => (prev === 'M' ? 'ALL' : 'M'));
                            }}
                            style={{ flexGrow: memberStats.maleCount }}
                            className={`h-full min-w-[6px] rounded-full bg-blue-500 transition-all duration-300 cursor-pointer ${
                              genderFilter === 'F' ? 'opacity-30 hover:opacity-60' : 'opacity-100'
                            }`}
                            title={`남 ${memberStats.maleCount}명 (${memberStats.malePercent}%)`}
                          />
                        )}
                        {memberStats.femaleCount > 0 && (
                          <button
                            type="button"
                            tabIndex={isStatsCollapsed ? -1 : 0}
                            aria-label={`여성 ${memberStats.femaleCount}명 (${memberStats.femalePercent}%)`}
                            onClick={() => {
                              revealSearchBanner();
                              setGenderFilter((prev) => (prev === 'F' ? 'ALL' : 'F'));
                            }}
                            style={{ flexGrow: memberStats.femaleCount }}
                            className={`h-full min-w-[6px] rounded-full bg-rose-400 dark:bg-pink-500 transition-all duration-300 cursor-pointer ${
                              genderFilter === 'M' ? 'opacity-30 hover:opacity-60' : 'opacity-100'
                            }`}
                            title={`여 ${memberStats.femaleCount}명 (${memberStats.femalePercent}%)`}
                          />
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* A, B, C, D, E 급수 비율 (S조 제외) */}
                <div className="space-y-1.5">
                  <div className="h-2.5 w-full flex items-center gap-1">
                    {memberStats.tierTotal === 0 ? (
                      <div className="w-full h-full rounded-full bg-slate-200 dark:bg-slate-800" />
                    ) : (
                      STATS_TIER_CONFIG.map((item) => {
                        const count = memberStats.tierCounts[item.tier] || 0;
                        if (count === 0) return null;
                        const pct = Math.round((count / memberStats.tierTotal) * 100);
                        const isDimmed = tierFilter !== 'ALL' && tierFilter !== item.tier;
                        return (
                          <button
                            key={item.tier}
                            type="button"
                            tabIndex={isStatsCollapsed ? -1 : 0}
                            aria-label={`${item.label} ${count}명 (${pct}%)`}
                            onClick={() => {
                              revealSearchBanner();
                              setTierFilter((prev) => (prev === item.tier ? 'ALL' : item.tier));
                            }}
                            style={{ flexGrow: count }}
                            className={`h-full min-w-[6px] rounded-full ${item.barClass} transition-all duration-300 cursor-pointer ${
                              isDimmed ? 'opacity-25 hover:opacity-60' : 'opacity-100'
                            }`}
                            title={`${item.label} ${count}명 (${pct}%)`}
                          />
                        );
                      })
                    )}
                  </div>

                  {/* 급수 범례 */}
                  <div className="flex items-center flex-wrap gap-x-3 gap-y-1">
                    {STATS_TIER_CONFIG.map((item) => {
                      const count = memberStats.tierCounts[item.tier] || 0;
                      const isSelected = tierFilter === item.tier;
                      const isDimmed = tierFilter !== 'ALL' && !isSelected;
                      return (
                        <button
                          key={item.tier}
                          type="button"
                          tabIndex={isStatsCollapsed ? -1 : 0}
                          onClick={() => {
                            revealSearchBanner();
                            setTierFilter((prev) => (prev === item.tier ? 'ALL' : item.tier));
                          }}
                          className={`inline-flex items-center gap-1 text-xs font-bold transition-all cursor-pointer rounded px-0.5 ${
                            isDimmed ? 'opacity-40 hover:opacity-80' : 'opacity-100'
                          }`}
                          title={`${item.label} 회원만 보기`}
                        >
                          <span className={`w-2.5 h-2.5 rounded-[3px] shrink-0 ${item.dotClass}`} />
                          <span className={item.textClass}>{item.label}</span>
                          <span className={`font-mono ${item.textClass}`}>{count}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 비율 바 접기(^) / 펼치기(v) 토글 화살표 버튼 */}
          <div
            className={`flex items-center justify-center transition-[margin] duration-300 ease-out ${
              isStatsCollapsed ? 'mt-0' : 'mt-1.5'
            }`}
          >
            <button
              type="button"
              onClick={toggleStatsCollapsed}
              aria-expanded={!isStatsCollapsed}
              aria-label={isStatsCollapsed ? '남/여 및 급수 비율 펼치기' : '남/여 및 급수 비율 숨기기'}
              title={isStatsCollapsed ? '남/여 및 급수 비율 보기' : '남/여 및 급수 비율 숨기기'}
              className="px-4 py-0.5 rounded-full bg-slate-200/75 dark:bg-slate-800/80 hover:bg-slate-300/80 dark:hover:bg-slate-700/80 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-all cursor-pointer active:scale-95 flex items-center justify-center"
            >
              {isStatsCollapsed ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronUp className="w-4 h-4" />
              )}
            </button>
          </div>

          {/* 검색 + 급수/성별 필터 배너 카드 (아래 스크롤 시 위로 자연스럽게 숨김 / 위 스크롤 시 복원) */}
          <div
            className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-out ${
              isSearchBannerHidden
                ? 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                : 'grid-rows-[1fr] opacity-100 mt-2'
            }`}
            aria-hidden={isSearchBannerHidden}
          >
            <div className="overflow-hidden">
              <div
                ref={searchBannerRef}
                className={`bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-2.5 space-y-2 shadow-xs transition-transform duration-300 ease-out ${
                  isSearchBannerHidden ? '-translate-y-4' : 'translate-y-0'
                }`}
              >
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    placeholder="이름으로 검색"
                    value={searchQuery}
                    tabIndex={isSearchBannerHidden ? -1 : 0}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-8 py-2 bg-slate-100/80 dark:bg-slate-950/80 border border-slate-200/70 dark:border-slate-800 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-blue-400 dark:focus:border-blue-500"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      tabIndex={isSearchBannerHidden ? -1 : 0}
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                      aria-label="검색어 지우기"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* 필터 필 버튼 행: 전체 | A조 B조 C조 D조 E조 | 남 여 */}
                <DragScrollContainer className="flex items-center gap-1.5 py-0.5">
                  <button
                    type="button"
                    tabIndex={isSearchBannerHidden ? -1 : 0}
                    onClick={() => {
                      setTierFilter('ALL');
                      setGenderFilter('ALL');
                    }}
                    className={`px-3 py-1 rounded-full text-xs whitespace-nowrap shrink-0 border transition-all cursor-pointer active:scale-95 ${
                      tierFilter === 'ALL' && genderFilter === 'ALL'
                        ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/15 font-bold shadow-xs'
                        : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 font-medium hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    전체
                  </button>

                  {STATS_TIER_CONFIG.map((item) => {
                    const isSelected = tierFilter === item.tier;
                    return (
                      <button
                        key={item.tier}
                        type="button"
                        tabIndex={isSearchBannerHidden ? -1 : 0}
                        onClick={() =>
                          setTierFilter((prev) => (prev === item.tier ? 'ALL' : item.tier))
                        }
                        className={`px-3 py-1 rounded-full text-xs whitespace-nowrap shrink-0 border transition-all cursor-pointer active:scale-95 ${
                          isSelected
                            ? item.activeButtonClass
                            : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 font-medium hover:border-slate-300 dark:hover:border-slate-600'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}

                  <div
                    className="w-px h-4 bg-slate-200 dark:bg-slate-700 shrink-0 mx-0.5"
                    aria-hidden="true"
                  />

                  <button
                    type="button"
                    tabIndex={isSearchBannerHidden ? -1 : 0}
                    onClick={() => setGenderFilter((prev) => (prev === 'M' ? 'ALL' : 'M'))}
                    className={`px-3 py-1 rounded-full text-xs whitespace-nowrap shrink-0 border transition-all cursor-pointer active:scale-95 ${
                      genderFilter === 'M'
                        ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/15 font-bold shadow-xs'
                        : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 font-medium hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    남
                  </button>

                  <button
                    type="button"
                    tabIndex={isSearchBannerHidden ? -1 : 0}
                    onClick={() => setGenderFilter((prev) => (prev === 'F' ? 'ALL' : 'F'))}
                    className={`px-3 py-1 rounded-full text-xs whitespace-nowrap shrink-0 border transition-all cursor-pointer active:scale-95 ${
                      genderFilter === 'F'
                        ? 'border-rose-400 dark:border-pink-500 text-rose-600 dark:text-pink-400 bg-rose-50 dark:bg-pink-500/15 font-bold shadow-xs'
                        : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 font-medium hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    여
                  </button>
                </DragScrollContainer>
              </div>
            </div>
          </div>
        </div>

        {/* Member List */}
        <div
          ref={memberListRef}
          onScroll={handleMemberListScroll}
          onWheel={handleMemberListWheel}
          onTouchStart={handleMemberListTouchStart}
          onTouchMove={handleMemberListTouchMove}
          onTouchEnd={handleMemberListTouchEnd}
          className="flex-1 overflow-y-auto p-4 space-y-2 overscroll-contain"
        >
          {filteredMembers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-2.5">
              <div>
                {masterMembers.length === 0
                  ? '등록된 전체 회원이 없습니다. 상단 [회원 등록]으로 회원을 추가해보세요.'
                  : isFiltered
                  ? '선택한 조건에 해당하는 회원이 없습니다.'
                  : '등록된 전체 회원이 없습니다.'}
              </div>
              {masterMembers.length > 0 && isFiltered && (
                <button
                  type="button"
                  onClick={() => {
                    setTierFilter('ALL');
                    setGenderFilter('ALL');
                    setSearchQuery('');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition-colors cursor-pointer"
                >
                  필터 초기화
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {filteredMembers.map((member) => {
                const tierMeta = TIER_LABELS[member.tier] || TIER_LABELS.Beginner;
                const isParticipating =
                  participatingKeySet.has(`id__${member.id}`) ||
                  participatingKeySet.has(
                    `${member.name.trim().toLowerCase()}__${member.gender}__${member.tier}`
                  );
                const isEditing = editingId === member.id;

                if (isEditing) {
                  return (
                    <form
                      key={member.id}
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveEdit(member.id);
                      }}
                      className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-purple-500/60 space-y-2.5 animate-in fade-in duration-100"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          ref={editMemberNameInputRef}
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSaveEdit(member.id);
                            }
                            if (e.key === 'Escape') {
                              setEditingId(null);
                            }
                          }}
                          enterKeyHint="done"
                          placeholder="회원 이름 (엔터로 저장)"
                          className="flex-1 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-xs text-slate-900 dark:text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 font-bold"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-1 flex-wrap">
                        {/* Gender */}
                        <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => setEditGender('M')}
                            className={`px-2 py-0.5 text-[10px] font-bold rounded transition-colors cursor-pointer ${
                              editGender === 'M' ? 'bg-blue-500/20 text-blue-600 dark:text-blue-400 border border-blue-500/40' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                            }`}
                          >
                            남성
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditGender('F')}
                            className={`px-2 py-0.5 text-[10px] font-bold rounded transition-colors cursor-pointer ${
                              editGender === 'F' ? 'bg-pink-500/20 text-pink-600 dark:text-pink-400 border border-pink-500/40' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                            }`}
                          >
                            여성
                          </button>
                        </div>

                        {/* Tier */}
                        <div className="flex items-center gap-0.5">
                          {(['S', 'A', 'B', 'C', 'D', 'Beginner'] as Tier[]).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setEditTier(t)}
                              className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border transition-all cursor-pointer ${
                                editTier === t ? `${TIER_LABELS[t].bg} ${TIER_LABELS[t].color} ring-1 ring-purple-400` : 'border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                              }`}
                            >
                              {TIER_LABELS[t].short}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-slate-900">
                        <button
                          type="submit"
                          className="px-3 py-1 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] rounded-lg transition-all cursor-pointer shadow-sm active:scale-95 flex items-center gap-1"
                        >
                          <span>저장 (Enter)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[11px] rounded-lg transition-colors cursor-pointer"
                        >
                          취소
                        </button>
                      </div>
                    </form>
                  );
                }

                const excludedOthers = getExcludedMembersForMember(member.id, masterMembers);

                return (
                  <div
                    key={member.id}
                    className="p-3 rounded-xl bg-slate-100/70 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700 flex items-center justify-between gap-2.5 transition-all"
                  >
                    {/* Left: Name, Gender, Tier, Exclusion Badge */}
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`text-sm font-bold truncate ${
                          member.gender === 'M' ? 'text-blue-600 dark:text-blue-400' : 'text-pink-600 dark:text-pink-400'
                        }`}
                      >
                        {member.name}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.2 rounded border shrink-0 ${
                          member.gender === 'M'
                            ? 'bg-blue-500/15 border-blue-500/30 text-blue-700 dark:text-blue-300'
                            : 'bg-pink-500/15 border-pink-500/30 text-pink-700 dark:text-pink-300'
                        }`}
                      >
                        {member.gender === 'M' ? '남' : '여'}
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.2 rounded border shrink-0 ${tierMeta.bg} ${tierMeta.color}`}
                      >
                        {tierMeta.short}
                      </span>
                      {excludedOthers.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            soundEffects.playRacketHit();
                            setShowExclusionModal(true);
                          }}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-500 dark:text-rose-400 text-[10px] font-bold transition-colors cursor-pointer shrink-0"
                          title={`매칭 차단 대상: ${excludedOthers.map((x) => x.name).join(', ')}`}
                          aria-label={`매칭 차단 ${excludedOthers.length}명`}
                        >
                          <BrokenHeartIcon className="w-3 h-3 shrink-0" />
                          {excludedOthers.length > 1 && (
                            <span className="font-mono leading-none">{excludedOthers.length}</span>
                          )}
                        </button>
                      )}
                    </div>

                    {/* Right: Add to today / Participating status + Edit/Delete */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isParticipating ? (
                        <span className="px-2 py-1 text-[11px] font-bold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 flex items-center gap-1 border border-slate-300/60 dark:border-slate-700/60">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                          <span>참가 중</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleAddMemberToToday(member)}
                          className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:text-slate-900 dark:hover:text-white flex items-center gap-1 transition-all cursor-pointer shadow-sm active:scale-95"
                          title="오늘 모임 참가자로 추가"
                        >
                          <Plus className="w-3 h-3" />
                          <span>오늘 참가</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleStartEdit(member)}
                        className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-300 rounded hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        title="회원 정보 수정"
                      >
                        <Edit2 className="w-3 h-3" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteMember(member)}
                        className="p-1.5 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 rounded hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                        title="회원 삭제"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-950/80 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 shrink-0 flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span>
              총 등록 회원:{' '}
              <strong className="text-slate-900 dark:text-white font-mono">
                {masterMembers.length}명
              </strong>
            </span>
            <button
              type="button"
              onClick={() => {
                if (masterMembers.length === 0) {
                  soundEffects.playScorePoint();
                  setModalAlert('초기화할 등록 회원이 없습니다.');
                  return;
                }
                setShowResetConfirm(true);
              }}
              className="px-2 py-0.5 rounded-lg text-[10px] sm:text-[11px] font-bold bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 hover:text-rose-800 dark:hover:text-rose-200 border border-rose-500/30 hover:border-rose-500/50 flex items-center gap-1 transition-all cursor-pointer shadow-sm active:scale-95 whitespace-nowrap shrink-0"
              title="전체 회원 명부 목록 초기화"
            >
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>회원초기화</span>
            </button>
            {isFiltered && (
              <span className="text-[11px] text-blue-600 dark:text-blue-400 font-bold">
                · 검색 결과 <span className="font-mono">{filteredMembers.length}명</span>
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-bold transition-colors cursor-pointer"
          >
            닫기
          </button>
        </div>

        {/* In-app Alert Dialog */}
        {modalAlert && (
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150"
            onClick={() => setModalAlert(null)}
          >
            <div
              className="relative w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl shadow-2xl p-6 text-center animate-in zoom-in-95 duration-150"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 mx-auto mb-3.5 shadow-sm shadow-amber-500/20">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h4 className="text-base font-bold text-slate-900 dark:text-white mb-2">알림</h4>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed mb-5 whitespace-pre-line font-medium">
                {modalAlert}
              </p>
              <button
                type="button"
                autoFocus
                onClick={() => setModalAlert(null)}
                className="w-full py-2.5 px-4 bg-emerald-400 hover:bg-emerald-300 active:scale-[0.98] text-slate-950 font-bold text-sm rounded-xl transition-all cursor-pointer"
              >
                확인
              </button>
            </div>
          </div>
        )}

        {/* Delete Confirmation Dialog */}
        {deleteConfirmMember && (
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150"
            onClick={() => setDeleteConfirmMember(null)}
          >
            <div
              className="relative w-full max-w-sm bg-white dark:bg-slate-900 border border-rose-500/30 rounded-2xl shadow-2xl p-6 text-center animate-in zoom-in-95 duration-150"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400 mx-auto mb-3.5 shadow-sm shadow-rose-500/20">
                <Trash2 className="w-6 h-6" />
              </div>
              <h4 className="text-base font-bold text-slate-900 dark:text-white mb-2">회원 삭제</h4>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed mb-5 whitespace-pre-line">
                <strong className="text-slate-900 dark:text-white">'{deleteConfirmMember.name}'</strong> 회원을 전체 회원 목록에서 삭제하시겠습니까?
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteConfirmMember(null)}
                  className="flex-1 py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-sm rounded-xl transition-all cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={confirmDeleteMember}
                  className="flex-1 py-2.5 px-4 bg-rose-500 hover:bg-rose-400 text-white font-bold text-sm rounded-xl transition-all shadow-md cursor-pointer"
                >
                  삭제하기
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Reset All Master Members Confirmation Dialog (Step 1) */}
        {showResetConfirm && (
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150"
            onClick={() => setShowResetConfirm(false)}
          >
            <div
              className="relative w-full max-w-sm bg-white dark:bg-slate-900 border border-rose-500/40 rounded-2xl shadow-2xl p-6 text-center animate-in zoom-in-95 duration-150"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400 mx-auto mb-3.5 shadow-sm shadow-rose-500/20">
                <RotateCcw className="w-6 h-6" />
              </div>
              <h4 className="text-base font-bold text-slate-900 dark:text-white mb-2">전체 회원 초기화</h4>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed mb-5 whitespace-pre-line break-keep">
                등록된 전체 회원 <strong className="text-rose-600 dark:text-rose-400 font-bold font-mono">{masterMembers.length}명</strong>의 정보를 모두 삭제하시겠습니까?
                {'\n'}
                <span className="text-xs text-slate-500 dark:text-slate-400 mt-1 block">초기화 후에는 저장된 회원 명부를 복구할 수 없습니다.</span>
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowResetConfirm(false)}
                  className="flex-1 py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-sm rounded-xl transition-all cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={() => {
                    soundEffects.playRacketHit();
                    setShowResetConfirm(false);
                    setResetPassword('');
                    setShowResetPassword(false);
                    setResetPasswordError(null);
                    setShowResetPasswordPrompt(true);
                  }}
                  className="flex-1 py-2.5 px-4 bg-rose-500 hover:bg-rose-400 text-white font-bold text-sm rounded-xl transition-all shadow-md cursor-pointer"
                >
                  초기화하기
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Reset All Master Members Password Verification Dialog (Step 2) */}
        {showResetPasswordPrompt && (() => {
          const currentAuthUser = getStoredAuthUser();
          const isLocalUser = Boolean(currentAuthUser && isLocalAccountId(currentAuthUser.id));

          const finalizeMasterMembersReset = () => {
            onUpdateMasterMembers([]);
            setTierFilter('ALL');
            setGenderFilter('ALL');
            setSearchQuery('');
            setShowResetPasswordPrompt(false);
            setResetPassword('');
            setShowResetPassword(false);
            setResetPasswordError(null);
            soundEffects.playScorePoint();
            setModalAlert('전체 회원 목록이 초기화되었습니다.');
          };

          const handleSubmitResetPassword = async (e: React.FormEvent) => {
            e.preventDefault();
            if (isVerifyingResetPassword) return;
            if (!resetPassword) {
              soundEffects.playScorePoint();
              setResetPasswordError('회원 비밀번호를 입력해 주세요.');
              return;
            }
            setResetPasswordError(null);
            setIsVerifyingResetPassword(true);
            try {
              const res = await resetNativeMasterMembersWithPassword(resetPassword);
              if (res.success) {
                finalizeMasterMembersReset();
              } else {
                soundEffects.playScorePoint();
                setResetPasswordError(res.message || '비밀번호가 일치하지 않습니다.');
              }
            } finally {
              setIsVerifyingResetPassword(false);
            }
          };

          const handleReauthGoogleReset = async () => {
            if (isVerifyingResetPassword) return;
            setResetPasswordError(null);
            setIsVerifyingResetPassword(true);
            try {
              const res = await reauthenticateGoogleAccount();
              if (res.success) {
                finalizeMasterMembersReset();
              } else if (!res.cancelled) {
                soundEffects.playScorePoint();
                setResetPasswordError(res.message || 'Google 계정 본인 확인에 실패했습니다.');
              }
            } finally {
              setIsVerifyingResetPassword(false);
            }
          };

          return (
            <div
              className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150"
              role="dialog"
              aria-modal="true"
              aria-label="전체 회원 초기화 비밀번호 확인"
              onClick={closeResetPasswordPrompt}
            >
              <div
                className="relative w-full max-w-sm bg-white dark:bg-slate-900 border border-rose-500/40 rounded-2xl shadow-2xl p-6 animate-in zoom-in-95 duration-150 overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                {!currentAuthUser ? (
                  <div className="space-y-4 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400 mx-auto">
                      <Lock className="w-6 h-6" />
                    </div>
                    <div className="space-y-1.5">
                      <h4 className="text-base font-bold text-slate-900 dark:text-white">
                        본인 확인 필요
                      </h4>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed break-keep">
                        로그인 상태를 확인한 후 다시 시도해 주세요.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closeResetPasswordPrompt}
                      className="w-full py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-sm rounded-xl transition-all cursor-pointer"
                    >
                      닫기
                    </button>
                  </div>
                ) : isLocalUser ? (
                  <form onSubmit={handleSubmitResetPassword} className="space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                        <Lock className="w-5 h-5" />
                      </div>
                      <div className="space-y-1 text-left min-w-0 flex-1">
                        <h4 className="text-base font-bold text-slate-900 dark:text-white break-keep">
                          회원 비밀번호 확인
                        </h4>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed break-keep">
                          전체 회원 <strong className="text-rose-600 dark:text-rose-400 font-mono">{masterMembers.length}명</strong>을 초기화하려면 회원 비밀번호를 입력해 주세요.
                        </p>
                      </div>
                    </div>

                    {resetPasswordError && (
                      <div
                        role="alert"
                        className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-start gap-2"
                      >
                        <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                        <span className="break-keep break-words">{resetPasswordError}</span>
                      </div>
                    )}

                    <div className="relative">
                      <input
                        id="master-member-reset-password"
                        type={showResetPassword ? 'text' : 'password'}
                        autoFocus
                        autoComplete="current-password"
                        value={resetPassword}
                        onChange={(e) => {
                          setResetPassword(e.target.value);
                          if (resetPasswordError) setResetPasswordError(null);
                        }}
                        placeholder="회원 비밀번호 입력"
                        disabled={isVerifyingResetPassword}
                        className="w-full h-11 pl-3.5 pr-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-rose-500 focus:outline-none disabled:opacity-60"
                      />
                      <button
                        type="button"
                        aria-label={showResetPassword ? '비밀번호 숨기기' : '비밀번호 표시'}
                        onClick={() => setShowResetPassword((prev) => !prev)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showResetPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={isVerifyingResetPassword}
                        onClick={() => {
                          soundEffects.playRacketHit();
                          closeResetPasswordPrompt();
                        }}
                        className="flex-1 py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-sm rounded-xl transition-all cursor-pointer disabled:opacity-50"
                      >
                        취소
                      </button>
                      <button
                        type="submit"
                        disabled={isVerifyingResetPassword || !resetPassword}
                        className="flex-1 py-2.5 px-4 bg-rose-500 hover:bg-rose-400 active:scale-[0.98] disabled:opacity-50 text-white font-bold text-sm rounded-xl transition-all shadow-md cursor-pointer"
                      >
                        {isVerifyingResetPassword ? '확인 중...' : '삭제하기'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                        <Lock className="w-5 h-5" />
                      </div>
                      <div className="space-y-1 text-left min-w-0 flex-1">
                        <h4 className="text-base font-bold text-slate-900 dark:text-white break-keep">
                          Google 계정 본인 확인
                        </h4>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed break-keep">
                          전체 회원 <strong className="text-rose-600 dark:text-rose-400 font-mono">{masterMembers.length}명</strong>을 초기화하려면 현재 로그인된 Google 계정으로 본인 확인을 진행해 주세요.
                        </p>
                      </div>
                    </div>

                    {resetPasswordError && (
                      <div
                        role="alert"
                        className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-start gap-2"
                      >
                        <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                        <span className="break-keep break-words">{resetPasswordError}</span>
                      </div>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={isVerifyingResetPassword}
                        onClick={() => {
                          soundEffects.playRacketHit();
                          closeResetPasswordPrompt();
                        }}
                        className="flex-1 py-2.5 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-sm rounded-xl transition-all cursor-pointer disabled:opacity-50"
                      >
                        취소
                      </button>
                      <button
                        type="button"
                        disabled={isVerifyingResetPassword}
                        onClick={() => void handleReauthGoogleReset()}
                        className="flex-1 py-2.5 px-4 bg-rose-500 hover:bg-rose-400 active:scale-[0.98] disabled:opacity-50 text-white font-bold text-sm rounded-xl transition-all shadow-md cursor-pointer whitespace-nowrap"
                      >
                        {isVerifyingResetPassword ? '확인 중...' : '본인 확인 후 삭제'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
        {/* Match Exclusion Settings Modal */}
        <MatchExclusionModal
          isOpen={showExclusionModal}
          onClose={() => setShowExclusionModal(false)}
          masterMembers={masterMembers}
          onUpdateMasterMembers={onUpdateMasterMembers}
          currentPlayers={currentPlayers}
        />
      </div>
    </div>
  );
};
