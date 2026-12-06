import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ShieldCheck,
  Database,
  Search,
  RefreshCw,
  LogOut,
  Trash2,
  Pencil,
  Users,
  Calendar,
  Activity,
  Download,
  Upload,
  X,
  ArrowLeft,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Plus,
  LayoutGrid,
  NotebookText,
} from 'lucide-react';
import { BOOTSTRAP_ADMIN_EMAIL } from '../lib/firebase';
import { soundEffects } from '../utils/audio';
import { exportJsonPayloadToDevice } from '../utils/deviceStorage';
import { useBackHandler } from '../utils/backHandler';
import {
  AdminMemberSummary,
  AdminMemberDetail,
  AdminMasterMemberItem,
  checkNicknameAvailability,
  fetchAdminUsers,
  fetchAdminUserDetail,
  updateAdminUser,
  reviewAdminMemberApproval,
  updateAdminUserMasterMembers,
  deleteAdminUser,
  exportFullAdminDb,
  restoreFullAdminDb,
  subscribeAdminDbStream,
} from '../utils/authStorage';
import {
  formatBirthDateDisplay,
  sanitizeBirthDateDigits,
  validateBirthDate8,
} from '../utils/birthDate';
import {
  MEMBER_INTRO_LIMITS,
  MEMBER_INTRO_PLACEHOLDER,
  composeMemberIntroText,
  hasAnyMemberIntro,
  sanitizeMemberIntroFields,
} from '../utils/memberIntro';

interface AdminDbModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLogout: () => Promise<void> | void;
}

type DetailTab = 'members' | 'workouts' | 'session';

const TIERS: Array<'A' | 'B' | 'C' | 'D' | 'E'> = ['A', 'B', 'C', 'D', 'E'];
const AGE_GROUPS = ['10대', '20대', '30대', '40대', '50대', '60대 이상'] as const;

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

function formatDateOnly(ts: number | null | undefined): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleDateString('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return '-';
  }
}

export const AdminDbModal: React.FC<AdminDbModalProps> = ({ isOpen, onClose, onLogout }) => {
  const [users, setUsers] = useState<AdminMemberSummary[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<AdminMemberDetail | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>('members');

  // Toast / banner feedback
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Action & export states
  const [isSavingAction, setIsSavingAction] = useState(false);
  const [reviewingApprovalUserId, setReviewingApprovalUserId] = useState<string | null>(null);
  const [isExportingJson, setIsExportingJson] = useState(false);
  const [isFullDbBusy, setIsFullDbBusy] = useState(false);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);

  // Edit Member modal state
  const [editingUser, setEditingUser] = useState<AdminMemberSummary | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editNickname, setEditNickname] = useState('');
  const [isCheckingEditNickname, setIsCheckingEditNickname] = useState(false);
  const [editNicknameCheckStatus, setEditNicknameCheckStatus] = useState<
    'idle' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [editNicknameCheckFeedback, setEditNicknameCheckFeedback] = useState<string | null>(null);
  const [editClearPhoto, setEditClearPhoto] = useState(false);
  const [editGender, setEditGender] = useState<'M' | 'F'>('M');
  const [editAgeGroup, setEditAgeGroup] = useState<string>('30대');
  const [editBirthDate, setEditBirthDate] = useState<string>('');
  const [editIntroText, setEditIntroText] = useState<string>('');

  // Member Intro (수첩) modal state
  const [introModalUser, setIntroModalUser] = useState<AdminMemberSummary | null>(null);
  const [isEditingIntroInModal, setIsEditingIntroInModal] = useState(false);
  const [introEditText, setIntroEditText] = useState('');

  // Delete Member confirmation state
  const [deletingUser, setDeletingUser] = useState<AdminMemberSummary | null>(null);

  // Quick-add master member inside selected user's DB
  const [newMasterName, setNewMasterName] = useState('');
  const [newMasterGender, setNewMasterGender] = useState<'M' | 'F'>('M');
  const [newMasterTier, setNewMasterTier] = useState<'A' | 'B' | 'C' | 'D' | 'E'>('C');
  const [masterSearch, setMasterSearch] = useState('');

  const selectedUserIdRef = useRef<string | null>(null);
  const isSavingActionRef = useRef<boolean>(false);
  const listFetchInFlightRef = useRef<boolean>(false);
  const detailFetchInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    selectedUserIdRef.current = selectedUserId;
  }, [selectedUserId]);

  useEffect(() => {
    isSavingActionRef.current = isSavingAction;
  }, [isSavingAction]);

  const showFeedback = useCallback((type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
  }, []);

  useEffect(() => {
    if (!banner) return;
    const t = window.setTimeout(() => setBanner(null), 4000);
    return () => window.clearTimeout(t);
  }, [banner]);

  const loadUsers = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (silent && (listFetchInFlightRef.current || isSavingActionRef.current)) return;
      listFetchInFlightRef.current = true;
      if (!silent) setIsLoadingList(true);
      try {
        let res = await fetchAdminUsers();
        // Android APK 모바일 네트워크 초기 콜드스타트 지연 시 1회 자동 재시도
        if (!res.success && !res.unauthorized && !silent) {
          await new Promise((resolve) => window.setTimeout(resolve, 400));
          res = await fetchAdminUsers();
        }
        if (res.unauthorized) {
          await onLogout();
          return;
        }
        if (res.success) {
          setUsers(res.users);
        } else if (!silent) {
          showFeedback('error', res.message || '회원 목록을 불러오지 못했습니다.');
        }
      } finally {
        listFetchInFlightRef.current = false;
        if (!silent) setIsLoadingList(false);
      }
    },
    [onLogout, showFeedback]
  );

  const loadUserDetail = useCallback(
    async (userId: string, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (silent && (detailFetchInFlightRef.current || isSavingActionRef.current)) return;
      detailFetchInFlightRef.current = true;
      if (!silent) setIsLoadingDetail(true);
      try {
        const res = await fetchAdminUserDetail(userId);
        if (res.unauthorized) {
          await onLogout();
          return;
        }
        if (selectedUserIdRef.current !== userId) return;
        if (res.notFound) {
          setSelectedUserId(null);
          setSelectedDetail(null);
          return;
        }
        if (res.success && res.detail) {
          setSelectedDetail(res.detail);
        } else if (!silent) {
          showFeedback('error', res.message || '회원 상세 정보를 불러오지 못했습니다.');
        }
      } finally {
        detailFetchInFlightRef.current = false;
        if (!silent) setIsLoadingDetail(false);
      }
    },
    [onLogout, showFeedback]
  );

  useEffect(() => {
    if (isOpen) {
      void loadUsers();
    } else {
      setSelectedUserId(null);
      setSelectedDetail(null);
      setBanner(null);
    }
  }, [isOpen, loadUsers]);

  useEffect(() => {
    if (isOpen && selectedUserId) {
      void loadUserDetail(selectedUserId);
    } else {
      setSelectedDetail(null);
    }
  }, [isOpen, selectedUserId, loadUserDetail]);

  // 회원관리 DB 실시간 자동 업데이트 (SSE 푸시 + 2초 무깜빡임 백그라운드 폴링 + 화면 복귀 즉시 동기화)
  useEffect(() => {
    if (!isOpen) return;

    let refreshDebounceTimer: number | null = null;
    const scheduleSilentRefresh = (targetUserId?: string | null) => {
      if (refreshDebounceTimer !== null) {
        window.clearTimeout(refreshDebounceTimer);
      }
      refreshDebounceTimer = window.setTimeout(() => {
        refreshDebounceTimer = null;
        void loadUsers({ silent: true });
        const currentSelected = selectedUserIdRef.current;
        if (currentSelected && (!targetUserId || targetUserId === currentSelected)) {
          void loadUserDetail(currentSelected, { silent: true });
        }
      }, 120);
    };

    const unsubscribeStream = subscribeAdminDbStream(
      (event) => {
        if (event.reason === 'admin_user_deleted' && event.userId && selectedUserIdRef.current === event.userId) {
          setSelectedUserId(null);
          setSelectedDetail(null);
        }
        scheduleSilentRefresh(event.userId);
      },
      () => {
        scheduleSilentRefresh(null);
      }
    );

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void loadUsers({ silent: true });
      const currentSelected = selectedUserIdRef.current;
      if (currentSelected) {
        void loadUserDetail(currentSelected, { silent: true });
      }
    }, 30000);

    const handleResumeSync = () => {
      if (document.visibilityState === 'hidden') return;
      void loadUsers({ silent: true });
      const currentSelected = selectedUserIdRef.current;
      if (currentSelected) {
        void loadUserDetail(currentSelected, { silent: true });
      }
    };

    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);
    window.addEventListener('online', handleResumeSync);

    return () => {
      if (refreshDebounceTimer !== null) {
        window.clearTimeout(refreshDebounceTimer);
      }
      unsubscribeStream();
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
      window.removeEventListener('online', handleResumeSync);
    };
  }, [isOpen, loadUsers, loadUserDetail]);

  // Android APK 및 브라우저 뒤로가기 버튼 처리 (LIFO BackHandler): 서브모달 닫기 -> 회원 상세에서 목록 복귀 -> 관리자 모달 닫기
  useBackHandler(() => {
    if (!isOpen) return false;
    if (deletingUser) {
      setDeletingUser(null);
      return true;
    }
    if (introModalUser) {
      setIntroModalUser(null);
      setIsEditingIntroInModal(false);
      return true;
    }
    if (editingUser) {
      setEditingUser(null);
      return true;
    }
    if (selectedUserId) {
      setSelectedUserId(null);
      return true;
    }
    onClose();
    return true;
  }, isOpen);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = !q
      ? users
      : users.filter(
          (u) =>
            u.identifier.toLowerCase().includes(q) ||
            (u.username || '').toLowerCase().includes(q) ||
            (u.email || '').toLowerCase().includes(q) ||
            (u.googleEmail || '').toLowerCase().includes(q) ||
            u.displayName.toLowerCase().includes(q) ||
            (u.nickname || '').toLowerCase().includes(q) ||
            u.id.toLowerCase().includes(q) ||
            u.meetupName.toLowerCase().includes(q) ||
            (u.ageGroup || '').toLowerCase().includes(q) ||
            (u.birthDate || '').includes(q) ||
            formatBirthDateDisplay(u.birthDate, u.birthYear, { emptyFallback: '' }).includes(q) ||
            (u.birthYear ? String(u.birthYear) : '').includes(q) ||
            (u.introRegion || '').toLowerCase().includes(q) ||
            (u.introClub || '').toLowerCase().includes(q) ||
            (u.introJoinSource || '').toLowerCase().includes(q) ||
            (u.introMessage || '').toLowerCase().includes(q) ||
            (u.approvalStatus === 'pending'
              ? '승인대기 승인 대기'
              : u.approvalStatus === 'rejected'
              ? '가입거부 거부'
              : '승인됨'
            ).includes(q) ||
            (u.accountType === 'local'
              ? u.googleUid || u.googleEmail
                ? '자체 아이디 이메일 google 연동'
                : '자체 아이디 이메일'
              : 'google'
            ).includes(q)
        );
    // Keep pending accounts at the top so admins immediately spot new registrations
    return [...matched].sort((a, b) => {
      const rank = (u: AdminMemberSummary) =>
        u.approvalStatus === 'pending' ? 0 : u.approvalStatus === 'rejected' ? 1 : 2;
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }, [users, searchQuery]);

  const stats = useMemo(() => {
    let syncedCount = 0;
    let totalMasterMembers = 0;
    let totalWorkoutDates = 0;
    let pendingApprovalCount = 0;
    users.forEach((u) => {
      if (u.hasCloudData) syncedCount += 1;
      totalMasterMembers += u.masterMemberCount;
      totalWorkoutDates += u.workoutDateCount;
      if (
        u.approvalStatus === 'pending' &&
        u.identifier.trim().toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
      ) {
        pendingApprovalCount += 1;
      }
    });
    return {
      totalUsers: users.length,
      syncedCount,
      totalMasterMembers,
      totalWorkoutDates,
      pendingApprovalCount,
    };
  }, [users]);

  const filteredMasterMembers = useMemo(() => {
    const list = selectedDetail?.db.masterMembers || [];
    const q = masterSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.tier.toLowerCase().includes(q) ||
        (m.gender === 'M' ? '남' : '여').includes(q)
    );
  }, [selectedDetail, masterSearch]);

  const sortedWorkoutDates = useMemo(() => {
    const recs = selectedDetail?.db.workoutRecords || {};
    return Object.entries(recs).sort(([dateA], [dateB]) => dateB.localeCompare(dateA));
  }, [selectedDetail]);

  if (!isOpen) return null;

  const isBootstrapAdminEmail = (identifier: string) =>
    identifier.trim().toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

  const handleReviewApproval = async (
    member: AdminMemberSummary,
    decision: 'approved' | 'rejected'
  ) => {
    if (reviewingApprovalUserId || isSavingAction) return;
    if (isBootstrapAdminEmail(member.identifier)) return;
    setReviewingApprovalUserId(member.id);
    setIsSavingAction(true);
    try {
      const res = await reviewAdminMemberApproval(member.id, decision, {
        email: member.email || member.identifier,
        displayName: member.displayName,
      });
      if (res.success) {
        if (decision === 'approved') {
          soundEffects.playWhistle();
        } else {
          soundEffects.playRacketHit();
        }
        const now = Date.now();
        const patchedUser: AdminMemberSummary = res.user
          ? { ...member, ...res.user, approvalStatus: decision }
          : { ...member, approvalStatus: decision, approvalReviewedAt: now };
        setUsers((prev) => prev.map((u) => (u.id === member.id ? patchedUser : u)));
        if (selectedDetail && selectedDetail.user.id === member.id) {
          setSelectedDetail({ ...selectedDetail, user: patchedUser });
        }
        const actionLabel = decision === 'approved' ? '승인' : '거부';
        if (res.emailSent) {
          showFeedback(
            'success',
            `${member.displayName}님의 가입을 ${actionLabel}하고 통보 메일을 발송했습니다.`
          );
        } else if (res.emailWarning) {
          showFeedback(
            'success',
            `${member.displayName}님의 가입을 ${actionLabel}했습니다. (${res.emailWarning})`
          );
        } else {
          showFeedback('success', `${member.displayName}님의 가입을 ${actionLabel}했습니다.`);
        }
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '가입 승인 상태 변경에 실패했습니다.');
      }
    } finally {
      setReviewingApprovalUserId(null);
      setIsSavingAction(false);
    }
  };

  const openIntroModal = (user: AdminMemberSummary) => {
    soundEffects.playRacketHit();
    setIntroModalUser(user);
    setIsEditingIntroInModal(false);
    setIntroEditText(composeMemberIntroText(user));
  };

  const handleSaveIntroFromModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!introModalUser || isSavingAction) return;
    const cleanIntro = sanitizeMemberIntroFields({
      introMessage: introEditText,
    });
    setIsSavingAction(true);
    try {
      const res = await updateAdminUser(introModalUser.id, {
        introRegion: '',
        introClub: '',
        introJoinSource: '',
        introMessage: cleanIntro.introMessage ?? '',
      });
      if (res.success && res.user) {
        soundEffects.playWhistle();
        setUsers((prev) => prev.map((u) => (u.id === res.user!.id ? res.user! : u)));
        if (selectedDetail && selectedDetail.user.id === res.user.id) {
          setSelectedDetail({ ...selectedDetail, user: res.user });
        }
        setIntroModalUser(res.user);
        setIsEditingIntroInModal(false);
        showFeedback('success', '회원 소개 내용이 저장되었습니다.');
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '회원 소개 저장에 실패했습니다.');
      }
    } finally {
      setIsSavingAction(false);
    }
  };

  const openEditUserModal = (user: AdminMemberSummary) => {
    soundEffects.playRacketHit();
    setEditingUser(user);
    setEditDisplayName(user.displayName);
    setEditNickname(user.nickname || '');
    setEditNicknameCheckStatus('idle');
    setEditNicknameCheckFeedback(null);
    setEditClearPhoto(false);
    setEditGender(user.gender === 'F' ? 'F' : 'M');
    setEditAgeGroup(user.ageGroup || '30대');
    setEditBirthDate(user.birthDate || '');
    setEditIntroText(composeMemberIntroText(user));
  };

  const handleCheckEditNickname = async () => {
    if (!editingUser || isCheckingEditNickname) return;
    const candidate = editNickname.trim();
    if (!candidate) {
      soundEffects.playScorePoint();
      setEditNicknameCheckStatus('invalid');
      setEditNicknameCheckFeedback('확인할 별명을 입력해주세요.');
      return;
    }
    setIsCheckingEditNickname(true);
    try {
      const res = await checkNicknameAvailability(candidate, { excludeUserId: editingUser.id });
      if (res.success && res.available) {
        soundEffects.playWhistle();
        setEditNicknameCheckStatus('available');
        setEditNicknameCheckFeedback(res.message || '사용 가능한 별명입니다.');
      } else {
        soundEffects.playScorePoint();
        setEditNicknameCheckStatus(res.success ? 'taken' : 'invalid');
        setEditNicknameCheckFeedback(res.message || '동일한 별명이 있습니다.');
      }
    } finally {
      setIsCheckingEditNickname(false);
    }
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser || isSavingAction) return;
    const isNative = editingUser.accountType === 'local' || editingUser.id.startsWith('local_');
    const trimmedBirthDate = editBirthDate.trim();
    let validatedBirthDate: string | undefined;
    let validatedBirthYear: number | undefined;
    if (isNative && trimmedBirthDate !== '') {
      const check = validateBirthDate8(trimmedBirthDate);
      if (!check.valid) {
        soundEffects.playScorePoint();
        showFeedback('error', check.message);
        return;
      }
      validatedBirthDate = check.birthDate;
      validatedBirthYear = check.birthYear;
    }

    const cleanIntro = isNative
      ? sanitizeMemberIntroFields({
          introMessage: editIntroText,
        })
      : {};

    setIsSavingAction(true);
    try {
      const res = await updateAdminUser(editingUser.id, {
        displayName: editDisplayName.trim() || undefined,
        nickname: editNickname.trim() || undefined,
        clearProfileImage: editClearPhoto || undefined,
        ...(isNative
          ? {
              gender: editGender,
              ageGroup: editAgeGroup || undefined,
              ...(validatedBirthDate
                ? {
                    birthDate: validatedBirthDate,
                    birthYear: validatedBirthYear,
                  }
                : {}),
              introRegion: '',
              introClub: '',
              introJoinSource: '',
              introMessage: cleanIntro.introMessage ?? '',
            }
          : {}),
      });
      if (res.success && res.user) {
        soundEffects.playWhistle();
        setUsers((prev) => prev.map((u) => (u.id === res.user!.id ? res.user! : u)));
        if (selectedDetail && selectedDetail.user.id === res.user.id) {
          setSelectedDetail({ ...selectedDetail, user: res.user });
        }
        if (introModalUser && introModalUser.id === res.user.id) {
          setIntroModalUser(res.user);
        }
        setEditingUser(null);
        showFeedback('success', '회원 계정 정보가 수정되었습니다.');
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '회원 정보 수정에 실패했습니다.');
      }
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!deletingUser || isSavingAction) return;
    setIsSavingAction(true);
    try {
      const target = deletingUser;
      const res = await deleteAdminUser(target.id);
      if (res.success) {
        soundEffects.playRacketHit();
        setUsers((prev) => prev.filter((u) => u.id !== target.id));
        if (selectedUserId === target.id) {
          setSelectedUserId(null);
          setSelectedDetail(null);
        }
        setDeletingUser(null);
        showFeedback('success', `${target.displayName}(${target.identifier}) 계정과 저장된 데이터가 삭제되었습니다.`);
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '회원 삭제에 실패했습니다.');
      }
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleAddMasterMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDetail || isSavingAction) return;
    const cleanName = newMasterName.trim();
    if (!cleanName) return;

    setIsSavingAction(true);
    try {
      const now = Date.now();
      const nextMember: AdminMasterMemberItem = {
        id: `mm_${now}_${Math.random().toString(36).slice(2, 7)}`,
        name: cleanName,
        gender: newMasterGender,
        tier: newMasterTier,
        registeredAt: now,
        createdAt: now,
      };
      const updatedList = [nextMember, ...selectedDetail.db.masterMembers];
      const res = await updateAdminUserMasterMembers(selectedDetail.user.id, updatedList);
      if (res.success && res.masterMembers && res.user) {
        soundEffects.playWhistle();
        setSelectedDetail({
          ...selectedDetail,
          user: res.user,
          db: {
            ...selectedDetail.db,
            updatedAt: res.user.lastSyncedAt,
            masterMembers: res.masterMembers,
          },
        });
        setUsers((prev) => prev.map((u) => (u.id === res.user!.id ? res.user! : u)));
        setNewMasterName('');
        showFeedback('success', `전체 회원 명부에 '${cleanName}'이(가) 추가되었습니다.`);
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '전체 회원 추가에 실패했습니다.');
      }
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleDeleteMasterMember = async (memberId: string, memberName: string) => {
    if (!selectedDetail || isSavingAction) return;
    setIsSavingAction(true);
    try {
      const updatedList = selectedDetail.db.masterMembers.filter((m) => m.id !== memberId);
      const res = await updateAdminUserMasterMembers(selectedDetail.user.id, updatedList);
      if (res.success && res.masterMembers && res.user) {
        soundEffects.playRacketHit();
        setSelectedDetail({
          ...selectedDetail,
          user: res.user,
          db: {
            ...selectedDetail.db,
            updatedAt: res.user.lastSyncedAt,
            masterMembers: res.masterMembers,
          },
        });
        setUsers((prev) => prev.map((u) => (u.id === res.user!.id ? res.user! : u)));
        showFeedback('success', `'${memberName}'이(가) 전체 회원 명부에서 삭제되었습니다.`);
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '전체 회원 삭제에 실패했습니다.');
      }
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleExportMemberJson = async () => {
    if (!selectedDetail || isExportingJson) return;
    soundEffects.playRacketHit();
    setIsExportingJson(true);
    try {
      const payload = {
        exportedAt: new Date().toISOString(),
        account: selectedDetail.user,
        db: selectedDetail.db,
      };
      const safeId = selectedDetail.user.identifier.replace(/[^a-zA-Z0-9가-힣_-]/g, '_');
      const fileName = `회원DB_${safeId}_${new Date().toISOString().slice(0, 10)}.json`;
      const result = await exportJsonPayloadToDevice(fileName, JSON.stringify(payload, null, 2));
      if (result.ok) {
        showFeedback(
          'success',
          result.method === 'apk-browser'
            ? '브라우저 저장 창에서 회원 데이터 파일을 저장할 수 있습니다.'
            : '회원 데이터 파일이 다운로드되었습니다.'
        );
      } else {
        showFeedback('error', 'JSON 파일 저장이 취소되었거나 실패했습니다.');
      }
    } finally {
      setIsExportingJson(false);
    }
  };

  const handleExportFullDb = async () => {
    if (isFullDbBusy) return;
    soundEffects.playRacketHit();
    setIsFullDbBusy(true);
    try {
      const res = await exportFullAdminDb();
      if (res.unauthorized) {
        await onLogout();
        return;
      }
      if (!res.success || !res.snapshot) {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '전체 백업 파일을 생성하지 못했습니다.');
        return;
      }
      const fileName = `MintonMatchMaker_전체회원관리DB_백업_${new Date().toISOString().slice(0, 10)}.json`;
      const result = await exportJsonPayloadToDevice(
        fileName,
        JSON.stringify(res.snapshot, null, 2)
      );
      if (result.ok) {
        soundEffects.playWhistle();
        showFeedback(
          'success',
          result.method === 'apk-browser'
            ? '브라우저 저장 창에서 전체 회원 백업 파일을 저장할 수 있습니다.'
            : '전체 회원 백업 파일이 다운로드되었습니다.'
        );
      } else {
        showFeedback('error', '전체 백업 저장이 취소되었거나 실패했습니다.');
      }
    } finally {
      setIsFullDbBusy(false);
    }
  };

  const handleRestoreFullDbFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isFullDbBusy) return;
    setIsFullDbBusy(true);
    try {
      const rawText = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        soundEffects.playScorePoint();
        showFeedback('error', 'JSON 형식이 올바르지 않은 백업 파일입니다.');
        return;
      }
      const res = await restoreFullAdminDb(parsed);
      if (res.unauthorized) {
        await onLogout();
        return;
      }
      if (res.success) {
        soundEffects.playWinFanfare();
        await loadUsers();
        if (selectedUserIdRef.current) {
          await loadUserDetail(selectedUserIdRef.current);
        }
        showFeedback(
          'success',
          `전체 복원 완료: 신규 ${res.restoredAccountCount ?? 0}개 · 갱신 ${res.updatedAccountCount ?? 0}개 계정 (총 ${res.totalUsers ?? 0}명)`
        );
      } else {
        soundEffects.playScorePoint();
        showFeedback('error', res.message || '전체 복원에 실패했습니다.');
      }
    } finally {
      setIsFullDbBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 h-[100dvh] z-50 bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label="회원 관리 DB"
    >
      {/* Top Bar */}
      <header className="shrink-0 pt-safe app-glass-header border-b border-slate-200/75 dark:border-white/[0.08] pl-[calc(0.75rem+var(--app-safe-left))] pr-[calc(0.75rem+var(--app-safe-right))] sm:pl-[calc(1.5rem+var(--app-safe-left))] sm:pr-[calc(1.5rem+var(--app-safe-right))] min-h-[calc(3rem+var(--app-safe-top))] sm:min-h-[calc(3.5rem+var(--app-safe-top))] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-black text-slate-900 dark:text-white tracking-tight truncate">
                회원 관리 DB
              </h1>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold shrink-0">
                <ShieldCheck className="w-3 h-3" />
                ADMIN
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate hidden sm:block">
              {BOOTSTRAP_ADMIN_EMAIL} · 가입 계정 · 전체 회원 명부 · 운동 기록 실시간 관리
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <input
            ref={restoreFileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleRestoreFullDbFile(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => void handleExportFullDb()}
            disabled={isFullDbBusy}
            title="전체 회원관리 DB 백업"
            className="h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95 disabled:opacity-50 touch-manipulation whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">전체 DB 백업</span>
            <span className="md:hidden">백업</span>
          </button>
          <button
            type="button"
            onClick={() => {
              soundEffects.playRacketHit();
              restoreFileInputRef.current?.click();
            }}
            disabled={isFullDbBusy}
            title="전체 회원관리 DB 복원"
            className="h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-sky-700 dark:text-sky-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95 disabled:opacity-50 touch-manipulation whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">전체 DB 복원</span>
            <span className="md:hidden">복원</span>
          </button>
          <button
            type="button"
            onClick={() => {
              soundEffects.playRacketHit();
              void loadUsers();
              if (selectedUserId) void loadUserDetail(selectedUserId);
            }}
            disabled={isLoadingList}
            title="DB 새로고침"
            className="h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95 disabled:opacity-50 touch-manipulation"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingList ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">새로고침</span>
          </button>
        </div>
      </header>

      {/* Feedback Banner */}
      {banner && (
        <div className="shrink-0 pl-[calc(0.75rem+var(--app-safe-left))] pr-[calc(0.75rem+var(--app-safe-right))] sm:pl-[calc(1.5rem+var(--app-safe-left))] sm:pr-[calc(1.5rem+var(--app-safe-right))] pt-3">
          <div
            role={banner.type === 'error' ? 'alert' : 'status'}
            className={`max-w-7xl mx-auto px-3.5 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 ${
              banner.type === 'success'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-800 dark:text-emerald-200'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-800 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
              aria-label="알림 닫기"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto pl-[calc(0.75rem+var(--app-safe-left))] pr-[calc(0.75rem+var(--app-safe-right))] sm:pl-[calc(1.5rem+var(--app-safe-left))] sm:pr-[calc(1.5rem+var(--app-safe-right))] py-4">
        <div className="max-w-7xl mx-auto space-y-4">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 sm:p-4">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-[11px] sm:text-xs font-semibold">
                <span>가입 회원 계정</span>
                <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="mt-1.5 text-xl sm:text-2xl font-black text-slate-900 dark:text-white font-mono">
                {stats.totalUsers}
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">명</span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 sm:p-4">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-[11px] sm:text-xs font-semibold">
                <span>동기화 DB 보유</span>
                <Database className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              </div>
              <div className="mt-1.5 text-xl sm:text-2xl font-black text-slate-900 dark:text-white font-mono">
                {stats.syncedCount}
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">계정</span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 sm:p-4">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-[11px] sm:text-xs font-semibold">
                <span>누적 전체회원 명부</span>
                <Activity className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              </div>
              <div className="mt-1.5 text-xl sm:text-2xl font-black text-slate-900 dark:text-white font-mono">
                {stats.totalMasterMembers}
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">명</span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 sm:p-4">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-[11px] sm:text-xs font-semibold">
                <span>누적 운동 기록</span>
                <Calendar className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              </div>
              <div className="mt-1.5 text-xl sm:text-2xl font-black text-slate-900 dark:text-white font-mono">
                {stats.totalWorkoutDates}
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 ml-1">일</span>
              </div>
            </div>
          </div>

          {/* 2-Column Split: Member Accounts List + Selected Member DB Inspector */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left Column: Registered Accounts List */}
            <section
              className={`lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col ${
                selectedUserId ? 'hidden lg:flex' : 'flex'
              }`}
            >
              <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-black text-slate-900 dark:text-white">등록된 회원 목록 ({filteredUsers.length})</h2>
                  {stats.pendingApprovalCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-[11px] font-extrabold shrink-0">
                      승인 대기 {stats.pendingApprovalCount}명
                    </span>
                  )}
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="아이디, 이름, 이메일, 모임명 검색..."
                    className="w-full h-10 pl-9 pr-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80 lg:max-h-[62vh] lg:overflow-y-auto overscroll-contain">
                {isLoadingList && users.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">회원 목록을 불러오는 중...</div>
                ) : filteredUsers.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                      {searchQuery ? '검색 결과가 없습니다.' : '등록된 회원이 아직 없습니다.'}
                    </p>
                    <p className="text-xs text-slate-500">
                      회원이 아이디(이메일 인증) 또는 Google 계정으로 가입하거나 로그인하면 이 목록에 실시간으로 자동 등록됩니다.
                    </p>
                  </div>
                ) : (
                  filteredUsers.map((member) => {
                    const isSelected = selectedUserId === member.id;
                    return (
                      <div
                        key={member.id}
                        onClick={() => {
                          soundEffects.playRacketHit();
                          setSelectedUserId(member.id);
                          setDetailTab('members');
                          setMasterSearch('');
                        }}
                        className={`p-3.5 cursor-pointer touch-manipulation transition-colors ${
                          isSelected
                            ? 'bg-emerald-500/12 dark:bg-emerald-500/15 hover:bg-emerald-500/16 dark:hover:bg-emerald-500/20 border-l-2 border-l-emerald-500 dark:border-l-emerald-400'
                            : 'hover:bg-slate-100/90 active:bg-slate-200/80 dark:hover:bg-slate-800/60 dark:active:bg-slate-800/80'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-10 h-10 rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shrink-0 flex items-center justify-center">
                              {member.profileImage ? (
                                <img
                                  src={member.profileImage}
                                  alt={member.displayName}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <span className="text-sm font-black text-emerald-700 dark:text-emerald-300">
                                  {member.displayName.slice(0, 1).toUpperCase()}
                                </span>
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                                  {member.displayName}
                                </span>
                                {member.nickname && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-amber-700 dark:text-amber-300 text-[10px] font-bold shrink-0">
                                    {member.nickname}
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold shrink-0 border ${
                                    member.accountType === 'local' || member.id.startsWith('local_')
                                      ? 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300'
                                      : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                  }`}
                                >
                                  {member.accountType === 'local' || member.id.startsWith('local_')
                                    ? '자체 회원'
                                    : 'Google'}
                                </span>
                                {(member.accountType === 'local' || member.id.startsWith('local_')) &&
                                  (member.googleUid || member.googleEmail) && (
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-extrabold shrink-0">
                                      Google 연동
                                    </span>
                                  )}
                                {isBootstrapAdminEmail(member.identifier) && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold shrink-0">
                                    관리자
                                  </span>
                                )}
                                {!isBootstrapAdminEmail(member.identifier) &&
                                  member.approvalStatus === 'pending' && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold shrink-0">
                                      승인 대기
                                    </span>
                                  )}
                                {!isBootstrapAdminEmail(member.identifier) &&
                                  member.approvalStatus === 'rejected' && (
                                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-[10px] font-extrabold shrink-0">
                                      가입 거부
                                    </span>
                                  )}
                                {member.hasCloudData && (
                                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" title="DB 동기화됨" />
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                                {member.accountType === 'local' || member.id.startsWith('local_')
                                  ? `ID: ${member.username || member.identifier}`
                                  : member.identifier}
                              </p>
                              {(member.accountType === 'local' || member.id.startsWith('local_')) &&
                                member.email &&
                                member.email !== (member.username || member.identifier) && (
                                  <p className="text-[11px] text-slate-500 font-mono truncate">
                                    {member.email}
                                  </p>
                                )}
                              {(member.accountType === 'local' || member.id.startsWith('local_')) &&
                                member.googleEmail &&
                                member.googleEmail !== member.email && (
                                  <p className="text-[11px] text-indigo-600 dark:text-indigo-300 font-mono truncate">
                                    Google: {member.googleEmail}
                                  </p>
                                )}
                              {(member.gender || member.birthDate || member.birthYear || member.ageGroup) && (
                                <p className="text-[11px] text-sky-700 dark:text-sky-300/90 mt-0.5 truncate">
                                  {[
                                    member.gender === 'M'
                                      ? '남성'
                                      : member.gender === 'F'
                                      ? '여성'
                                      : '',
                                    formatBirthDateDisplay(member.birthDate, member.birthYear, {
                                      legacySuffix: '년생',
                                      emptyFallback: '',
                                    }),
                                    member.ageGroup || '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => openIntroModal(member)}
                              title={hasAnyMemberIntro(member) ? '회원 소개 보기 (작성됨)' : '회원 소개 보기'}
                              aria-label="회원 소개 보기"
                              className={`relative p-2 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer touch-manipulation transition-colors ${
                                hasAnyMemberIntro(member)
                                  ? 'text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300'
                                  : 'text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400'
                              }`}
                            >
                              <NotebookText className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                              {hasAnyMemberIntro(member) && (
                                <span
                                  aria-hidden="true"
                                  className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-500"
                                />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditUserModal(member)}
                              title="회원 정보 수정"
                              aria-label="회원 정보 수정"
                              className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-slate-200 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer touch-manipulation"
                            >
                              <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                            </button>
                            {!isBootstrapAdminEmail(member.identifier) && (
                              <button
                                type="button"
                                onClick={() => {
                                  soundEffects.playRacketHit();
                                  setDeletingUser(member);
                                }}
                                title="회원 삭제"
                                className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-200 dark:hover:bg-slate-800 active:bg-slate-200 dark:active:bg-slate-700 cursor-pointer touch-manipulation"
                              >
                                <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300/80 dark:border-slate-700/80">
                            전체회원 {member.masterMemberCount}명
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300/80 dark:border-slate-700/80">
                            운동기록 {member.workoutDateCount}일
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300/80 dark:border-slate-700/80">
                            당일 {member.playerCount}명
                          </span>
                        </div>

                        {!isBootstrapAdminEmail(member.identifier) &&
                          (member.approvalStatus === 'pending' ||
                            member.approvalStatus === 'rejected') && (
                            <div
                              className="mt-2 flex items-center gap-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                data-admin-approve-btn="true"
                                disabled={reviewingApprovalUserId !== null || isSavingAction}
                                onClick={() => void handleReviewApproval(member, 'approved')}
                                className="flex-1 sm:flex-none px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-1 shadow-sm cursor-pointer touch-manipulation transition-colors"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>
                                  {reviewingApprovalUserId === member.id ? '처리 중...' : '승인'}
                                </span>
                              </button>
                              {member.approvalStatus === 'pending' ? (
                                <button
                                  type="button"
                                  data-admin-reject-btn="true"
                                  disabled={reviewingApprovalUserId !== null || isSavingAction}
                                  onClick={() => void handleReviewApproval(member, 'rejected')}
                                  className="flex-1 sm:flex-none px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-xs font-extrabold inline-flex items-center justify-center gap-1 cursor-pointer touch-manipulation transition-colors"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>거부</span>
                                </button>
                              ) : (
                                <span className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                                  거부됨 (승인 버튼으로 변경 가능)
                                </span>
                              )}
                            </div>
                          )}

                        <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500">
                          <span>가입: {formatDateOnly(member.createdAt)}</span>
                          <span>최근 동기화: {formatDateTime(member.lastSyncedAt)}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* Right Column: Selected Member DB Inspector & Editor */}
            <section
              className={`lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col min-h-[420px] ${
                selectedUserId ? 'flex' : 'hidden lg:flex'
              }`}
            >
              {!selectedUserId ? (
                <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-2.5">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400">
                    <Database className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-extrabold text-slate-800 dark:text-slate-200">회원을 선택해주세요</h3>
                  <p className="text-xs text-slate-500 max-w-xs leading-relaxed">
                    좌측 목록에서 회원을 선택하면 해당 계정에 저장된 전체 회원 명부, 운동 기록, 현재 세션 DB를 조회하고 관리할 수 있습니다.
                  </p>
                </div>
              ) : isLoadingDetail && !selectedDetail ? (
                <div className="flex-1 flex items-center justify-center p-10 text-xs text-slate-500 dark:text-slate-400">
                  회원 정보를 불러오는 중...
                </div>
              ) : selectedDetail ? (
                <>
                  {/* Member Detail Header */}
                  <div className="p-3.5 sm:p-4 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 space-y-2.5 sm:space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 sm:gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              soundEffects.playRacketHit();
                              setSelectedUserId(null);
                            }}
                            className="lg:hidden p-2 -ml-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 shrink-0 cursor-pointer"
                            aria-label="목록으로 돌아가기"
                          >
                            <ArrowLeft className="w-4 h-4" />
                          </button>
                          <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shrink-0 flex items-center justify-center">
                            {selectedDetail.user.profileImage ? (
                              <img
                                src={selectedDetail.user.profileImage}
                                alt={selectedDetail.user.displayName}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <span className="text-base sm:text-lg font-black text-emerald-700 dark:text-emerald-300">
                                {selectedDetail.user.displayName.slice(0, 1).toUpperCase()}
                              </span>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h2 className="text-base font-black text-slate-900 dark:text-white truncate">
                                {selectedDetail.user.displayName}
                              </h2>
                              {selectedDetail.user.nickname && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-amber-700 dark:text-amber-300 text-[11px] font-bold shrink-0">
                                  별명: {selectedDetail.user.nickname}
                                </span>
                              )}
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold border shrink-0 ${
                                  selectedDetail.user.accountType === 'local' ||
                                  selectedDetail.user.id.startsWith('local_')
                                    ? 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300'
                                    : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                {selectedDetail.user.accountType === 'local' ||
                                selectedDetail.user.id.startsWith('local_')
                                  ? '자체 가입'
                                  : 'Google'}
                              </span>
                              {(selectedDetail.user.accountType === 'local' ||
                                selectedDetail.user.id.startsWith('local_')) &&
                                (selectedDetail.user.googleUid || selectedDetail.user.googleEmail) && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-extrabold shrink-0">
                                    Google 연동
                                  </span>
                                )}
                              {!isBootstrapAdminEmail(selectedDetail.user.identifier) &&
                                selectedDetail.user.approvalStatus === 'pending' && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold shrink-0">
                                    승인 대기
                                  </span>
                                )}
                              {!isBootstrapAdminEmail(selectedDetail.user.identifier) &&
                                selectedDetail.user.approvalStatus === 'rejected' && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-[10px] font-extrabold shrink-0">
                                    가입 거부
                                  </span>
                                )}
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                              ID: {selectedDetail.user.username || selectedDetail.user.identifier}
                              {selectedDetail.user.email &&
                              selectedDetail.user.email !==
                                (selectedDetail.user.username || selectedDetail.user.identifier)
                                ? ` · ${selectedDetail.user.email}`
                                : ''}
                            </p>
                            {(selectedDetail.user.accountType === 'local' ||
                              selectedDetail.user.id.startsWith('local_')) &&
                              selectedDetail.user.googleEmail && (
                                <p className="text-[11px] text-indigo-600 dark:text-indigo-300 font-mono truncate mt-0.5">
                                  Google 연동: {selectedDetail.user.googleEmail}
                                </p>
                              )}
                            {(selectedDetail.user.gender ||
                              selectedDetail.user.birthDate ||
                              selectedDetail.user.birthYear ||
                              selectedDetail.user.ageGroup) && (
                              <p className="text-[11px] text-sky-700 dark:text-sky-300 mt-0.5 truncate">
                                {[
                                  selectedDetail.user.gender === 'M'
                                    ? '남성'
                                    : selectedDetail.user.gender === 'F'
                                    ? '여성'
                                    : '',
                                  formatBirthDateDisplay(
                                    selectedDetail.user.birthDate,
                                    selectedDetail.user.birthYear,
                                    { legacySuffix: '년생', emptyFallback: '' }
                                  ),
                                  selectedDetail.user.ageGroup || '',
                                  selectedDetail.user.termsAgreedAt
                                    ? `약관동의(${formatDateOnly(selectedDetail.user.termsAgreedAt)}${
                                        selectedDetail.user.termsVersion
                                          ? ` · ${selectedDetail.user.termsVersion}`
                                          : ''
                                      })`
                                    : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            )}
                            <p className="hidden sm:block text-[11px] text-slate-500 mt-0.5 whitespace-nowrap truncate">
                              가입 {formatDateOnly(selectedDetail.user.createdAt)} · 동기화{' '}
                              {formatDateTime(selectedDetail.db.updatedAt)}
                            </p>
                          </div>
                        </div>

                        <p className="sm:hidden text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap overflow-hidden text-ellipsis">
                          가입 {formatDateOnly(selectedDetail.user.createdAt)} · 동기화{' '}
                          {formatDateTime(selectedDetail.db.updatedAt)}
                        </p>
                      </div>

                      <div className="flex items-center justify-end gap-1.5 shrink-0 flex-wrap">
                        <button
                          type="button"
                          onClick={() => openIntroModal(selectedDetail.user)}
                          title="회원 소개 보기"
                          aria-label="회원 소개 보기"
                          className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap touch-manipulation transition-colors ${
                            hasAnyMemberIntro(selectedDetail.user)
                              ? 'bg-emerald-500/12 hover:bg-emerald-500/20 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          <NotebookText
                            className={`w-3.5 h-3.5 ${
                              hasAnyMemberIntro(selectedDetail.user)
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          />
                          <span>소개</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditUserModal(selectedDetail.user)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Pencil className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                          <span>계정 수정</span>
                        </button>
                        <button
                          type="button"
                          disabled={isExportingJson}
                          onClick={() => void handleExportMemberJson()}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 disabled:opacity-50 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap touch-manipulation"
                        >
                          <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>{isExportingJson ? '저장 중...' : 'JSON'}</span>
                        </button>
                        {!isBootstrapAdminEmail(selectedDetail.user.identifier) && (
                          <button
                            type="button"
                            onClick={() => {
                              soundEffects.playRacketHit();
                              setDeletingUser(selectedDetail.user);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap touch-manipulation"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>삭제</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {!isBootstrapAdminEmail(selectedDetail.user.identifier) &&
                      (selectedDetail.user.approvalStatus === 'pending' ||
                        selectedDetail.user.approvalStatus === 'rejected') && (
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30">
                          <span className="text-xs font-bold text-amber-800 dark:text-amber-200">
                            {selectedDetail.user.approvalStatus === 'pending'
                              ? '신규 가입 승인 대기 중인 회원입니다. 승인/거부 시 가입 이메일로 결과가 발송됩니다.'
                              : '가입이 거부된 회원입니다. 승인 버튼을 누르면 계정을 활성화할 수 있습니다.'}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={reviewingApprovalUserId !== null || isSavingAction}
                              onClick={() =>
                                void handleReviewApproval(selectedDetail.user, 'approved')
                              }
                              className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer touch-manipulation"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                {reviewingApprovalUserId === selectedDetail.user.id
                                  ? '처리 중...'
                                  : '승인'}
                              </span>
                            </button>
                            {selectedDetail.user.approvalStatus === 'pending' && (
                              <button
                                type="button"
                                disabled={reviewingApprovalUserId !== null || isSavingAction}
                                onClick={() =>
                                  void handleReviewApproval(selectedDetail.user, 'rejected')
                                }
                                className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer touch-manipulation"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>거부</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                    {/* Detail Tabs */}
                    <div className="flex items-center gap-1.5 pt-1 overflow-x-auto pb-0.5">
                      <button
                        type="button"
                        onClick={() => setDetailTab('members')}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                          detailTab === 'members'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700'
                        }`}
                      >
                        전체 회원 명부 ({selectedDetail.db.masterMembers.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetailTab('workouts')}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                          detailTab === 'workouts'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700'
                        }`}
                      >
                        운동 기록 ({sortedWorkoutDates.length}일)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetailTab('session')}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                          detailTab === 'session'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700'
                        }`}
                      >
                        현재 세션 ({selectedDetail.db.players.length}명)
                      </button>
                    </div>
                  </div>

                  {/* Tab Body */}
                  <div className="p-3.5 sm:p-4 flex-1 lg:overflow-y-auto lg:max-h-[54vh] space-y-3 overscroll-contain">
                    {/* TAB 1: MASTER MEMBERS */}
                    {detailTab === 'members' && (
                      <>
                        {/* Quick Add Master Member into this Account's DB */}
                        <form
                          onSubmit={handleAddMasterMember}
                          className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2"
                        >
                          <input
                            type="text"
                            value={newMasterName}
                            onChange={(e) => setNewMasterName(e.target.value)}
                            placeholder="클럽 회원 이름 추가..."
                            className="flex-1 min-w-[120px] h-9 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                          />
                          <div className="flex items-center rounded-lg overflow-hidden border border-slate-300 dark:border-slate-700">
                            <button
                              type="button"
                              onClick={() => setNewMasterGender('M')}
                              className={`h-9 px-2.5 text-xs font-bold cursor-pointer ${
                                newMasterGender === 'M'
                                  ? 'bg-sky-500 text-slate-950'
                                  : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              남
                            </button>
                            <button
                              type="button"
                              onClick={() => setNewMasterGender('F')}
                              className={`h-9 px-2.5 text-xs font-bold cursor-pointer ${
                                newMasterGender === 'F'
                                  ? 'bg-rose-400 text-slate-950'
                                  : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              여
                            </button>
                          </div>
                          <select
                            value={newMasterTier}
                            onChange={(e) =>
                              setNewMasterTier(e.target.value as 'A' | 'B' | 'C' | 'D' | 'E')
                            }
                            aria-label="급수 선택"
                            className="h-9 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                          >
                            {TIERS.map((t) => (
                              <option key={t} value={t}>
                                {t}조
                              </option>
                            ))}
                          </select>
                          <button
                            type="submit"
                            disabled={isSavingAction || !newMasterName.trim()}
                            className="h-9 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-black flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>추가</span>
                          </button>
                        </form>

                        {selectedDetail.db.masterMembers.length > 0 && (
                          <div className="relative">
                            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={masterSearch}
                              onChange={(e) => setMasterSearch(e.target.value)}
                              placeholder="전체 회원 명부 내 검색..."
                              className="w-full h-9 pl-8 pr-3 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                            />
                          </div>
                        )}

                        {filteredMasterMembers.length === 0 ? (
                          <div className="p-6 text-center text-xs text-slate-500 bg-slate-100/60 dark:bg-slate-950/60 rounded-xl border border-slate-200 dark:border-slate-800">
                            저장된 전체 회원 명부가 없습니다.
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {filteredMasterMembers.map((m) => (
                              <div
                                key={m.id}
                                className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`text-xs font-extrabold truncate ${
                                      m.gender === 'M' ? 'text-blue-600 dark:text-blue-400' : 'text-pink-600 dark:text-pink-400'
                                    }`}
                                  >
                                    {m.name}
                                  </span>
                                  <span className="text-amber-700 dark:text-amber-300 text-[11px] font-black font-mono shrink-0">
                                    {m.tier}조
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  disabled={isSavingAction}
                                  onClick={() => void handleDeleteMasterMember(m.id, m.name)}
                                  title="명부에서 삭제"
                                  className="p-1 rounded-lg text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}

                    {/* TAB 2: WORKOUT RECORDS */}
                    {detailTab === 'workouts' && (
                      <>
                        {sortedWorkoutDates.length === 0 ? (
                          <div className="p-6 text-center text-xs text-slate-500 bg-slate-100/60 dark:bg-slate-950/60 rounded-xl border border-slate-200 dark:border-slate-800">
                            저장된 운동 기록이 없습니다.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {sortedWorkoutDates.map(([dateKey, rec]) => {
                              const pCount = Array.isArray(rec?.players) ? rec.players.length : 0;
                              const matchCount = Array.isArray(rec?.roundHistory)
                                ? rec.roundHistory.reduce(
                                    (sum, r) => sum + (Array.isArray(r?.matches) ? r.matches.length : 0),
                                    0
                                  )
                                : 0;
                              return (
                                <div
                                  key={dateKey}
                                  className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2"
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="text-xs font-black font-mono text-emerald-600 dark:text-emerald-400">
                                        {dateKey}
                                      </span>
                                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                        {rec?.meetupName || '정기 모임'}
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-slate-500 mt-0.5">
                                      최종 저장: {formatDateTime(rec?.updatedAt)}
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-1.5 text-[11px] font-bold">
                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                                      참가 {pCount}명
                                    </span>
                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-amber-700 dark:text-amber-300">
                                      완료 {matchCount}경기
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}

                    {/* TAB 3: CURRENT SESSION */}
                    {detailTab === 'session' && (
                      <div className="space-y-3">
                        <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 grid grid-cols-3 gap-2 text-center">
                          <div>
                            <div className="text-[11px] text-slate-500">모임 이름</div>
                            <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate mt-0.5">
                              {selectedDetail.db.meetupName || '-'}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500">활성 코트</div>
                            <div className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400 font-mono mt-0.5">
                              {selectedDetail.db.courts.length}코트
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500">완료 경기</div>
                            <div className="text-xs font-extrabold text-amber-600 dark:text-amber-400 font-mono mt-0.5">
                              {selectedDetail.user.completedMatchCount}경기
                            </div>
                          </div>
                        </div>

                        {selectedDetail.db.players.length === 0 ? (
                          <div className="p-6 text-center text-xs text-slate-500 bg-slate-100/60 dark:bg-slate-950/60 rounded-xl border border-slate-200 dark:border-slate-800">
                            현재 세션에 등록된 참가자가 없습니다.
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {selectedDetail.db.players.map((p) => (
                              <div
                                key={p.id}
                                className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-1.5"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className={`text-[10px] font-black px-1 py-0.5 rounded ${
                                      p.gender === 'M'
                                        ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300'
                                        : 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                    }`}
                                  >
                                    {p.gender === 'M' ? '남' : '여'}
                                  </span>
                                  <span className="text-xs font-bold text-slate-900 dark:text-white truncate">{p.name}</span>
                                </div>
                                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                                  {p.tier}조 · {p.gamesPlayed ?? p.matchesPlayed ?? 0}G
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </section>
          </div>
        </div>
      </div>

      {/* Bottom Menu Bar */}
      <nav
        aria-label="회원 관리 DB 하단 메뉴"
        className="shrink-0 app-glass-header border-t border-slate-200/75 dark:border-white/[0.08] pl-[calc(0.75rem+var(--app-safe-left))] pr-[calc(0.75rem+var(--app-safe-right))] sm:pl-[calc(1.5rem+var(--app-safe-left))] sm:pr-[calc(1.5rem+var(--app-safe-right))] min-h-[56px] py-2 pb-[max(0.5rem,var(--app-safe-bottom))] shadow-2xl shadow-slate-900/10 dark:shadow-black/60"
      >
        <div className="max-w-7xl mx-auto h-full grid grid-cols-2 sm:flex sm:items-center sm:justify-end items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={() => {
              soundEffects.playRacketHit();
              onClose();
            }}
            title="앱 화면으로 이동"
            aria-label="앱 화면으로 이동"
            className="h-10 px-3.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 whitespace-nowrap transition-all"
          >
            <LayoutGrid className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <span>앱 화면</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              soundEffects.playRacketHit();
              await onLogout();
            }}
            title="관리자 로그아웃"
            aria-label="관리자 로그아웃"
            className="h-10 px-3.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-700 dark:text-rose-300 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 whitespace-nowrap transition-all"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>로그아웃</span>
          </button>
        </div>
      </nav>

      {/* SUB-MODAL 1: EDIT MEMBER ACCOUNT */}
      {editingUser && (
        <div
          className="fixed inset-0 z-[60] bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setEditingUser(null)}
        >
          <div
            className="w-full max-w-md max-h-[88dvh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                <Pencil className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>회원 계정 정보 수정</span>
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono break-all">
              {editingUser.accountType === 'local' || editingUser.id.startsWith('local_')
                ? `회원 아이디: ${editingUser.username || editingUser.identifier}${
                    editingUser.email &&
                    editingUser.email !== (editingUser.username || editingUser.identifier)
                      ? ` (${editingUser.email})`
                      : ''
                  }`
                : `Google 계정: ${editingUser.identifier}`}
            </p>

            <form onSubmit={handleSaveEditUser} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">성명</label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">별명</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    maxLength={30}
                    value={editNickname}
                    onChange={(e) => {
                      setEditNickname(e.target.value);
                      setEditNicknameCheckStatus('idle');
                      setEditNicknameCheckFeedback(null);
                    }}
                    placeholder="별명 (중복 불가)"
                    className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    disabled={isCheckingEditNickname || !editNickname.trim()}
                    onClick={() => void handleCheckEditNickname()}
                    className="h-10 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    {isCheckingEditNickname ? '확인 중...' : '중복 확인'}
                  </button>
                </div>
                {editNicknameCheckFeedback && (
                  <p
                    className={`mt-1 text-[11px] font-semibold ${
                      editNicknameCheckStatus === 'available'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {editNicknameCheckFeedback}
                  </p>
                )}
              </div>
              {(editingUser.accountType === 'local' || editingUser.id.startsWith('local_')) && (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">성별</label>
                      <select
                        value={editGender}
                        onChange={(e) => setEditGender(e.target.value === 'F' ? 'F' : 'M')}
                        className="w-full h-10 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                      >
                        <option value="M">남성</option>
                        <option value="F">여성</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                        생년월일 (8자리)
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        value={editBirthDate}
                        onChange={(e) => {
                          const digits = sanitizeBirthDateDigits(e.target.value);
                          setEditBirthDate(digits);
                          if (digits.length === 8) {
                            const check = validateBirthDate8(digits);
                            if (check.valid) {
                              setEditAgeGroup(check.ageGroup);
                            }
                          }
                        }}
                        placeholder={
                          editingUser.birthYear ? `${editingUser.birthYear}0101` : '19900515'
                        }
                        className="w-full h-10 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-mono font-bold text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">연령대</label>
                      <select
                        value={editAgeGroup}
                        onChange={(e) => setEditAgeGroup(e.target.value)}
                        className="w-full h-10 px-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                      >
                        {AGE_GROUPS.map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {editBirthDate.length === 8 ? (
                    (() => {
                      const check = validateBirthDate8(editBirthDate);
                      return check.valid ? (
                        <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                          확인: {formatBirthDateDisplay(check.birthDate, undefined, { style: 'korean' })}
                        </p>
                      ) : (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400">{check.message}</p>
                      );
                    })()
                  ) : editingUser.birthYear && !editingUser.birthDate && !editBirthDate ? (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      기존 등록: {editingUser.birthYear}년생 (비워두면 유지, 8자리 입력 시 갱신)
                    </p>
                  ) : null}
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <NotebookText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>소개 (선택)</span>
                      </div>
                      <span className="text-[10.5px] tabular-nums text-slate-400">
                        {editIntroText.length}/{MEMBER_INTRO_LIMITS.introMessage}
                      </span>
                    </div>
                    <textarea
                      rows={4}
                      maxLength={MEMBER_INTRO_LIMITS.introMessage}
                      value={editIntroText}
                      onChange={(e) => setEditIntroText(e.target.value)}
                      placeholder={MEMBER_INTRO_PLACEHOLDER}
                      className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 resize-none leading-relaxed"
                    />
                  </div>
                </div>
              )}
              {editingUser.profileImage && (
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editClearPhoto}
                    onChange={(e) => setEditClearPhoto(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-600"
                  />
                  <span>등록된 프로필 사진 초기화</span>
                </label>
              )}
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={isSavingAction}
                  className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-xs font-black text-slate-950 cursor-pointer"
                >
                  {isSavingAction ? '저장 중...' : '저장'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SUB-MODAL 2: DELETE MEMBER CONFIRM */}
      {deletingUser && (
        <div
          className="fixed inset-0 z-[60] bg-slate-100/80 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setDeletingUser(null)}
        >
          <div
            className="w-full max-w-sm max-h-[88dvh] overflow-y-auto bg-white dark:bg-slate-900 border border-rose-500/40 rounded-2xl p-5 shadow-2xl space-y-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-11 h-11 rounded-xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-600 dark:text-rose-400 mx-auto">
              <Trash2 className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-black text-slate-900 dark:text-white">회원 계정을 삭제할까요?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                <span className="text-slate-900 dark:text-white font-bold">
                  {deletingUser.displayName} ({deletingUser.identifier})
                </span>
                <br />
                계정과 해당 회원의 모든 동기화 DB(전체회원·운동기록)가 영구 삭제됩니다.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeletingUser(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                disabled={isSavingAction}
                onClick={() => void handleConfirmDeleteUser()}
                className="flex-1 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-xs font-black text-white cursor-pointer"
              >
                {isSavingAction ? '삭제 중...' : '영구 삭제'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SUB-MODAL 3: MEMBER INTRO (수첩) */}
      {introModalUser && (() => {
        const currentIntroUser =
          users.find((u) => u.id === introModalUser.id) || introModalUser;
        const isNativeIntroUser =
          currentIntroUser.accountType === 'local' ||
          currentIntroUser.id.startsWith('local_');
        const hasIntroContent = hasAnyMemberIntro(currentIntroUser);

        return (
          <div
            className="fixed inset-0 z-[60] bg-slate-900/55 dark:bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => {
              setIntroModalUser(null);
              setIsEditingIntroInModal(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="회원 소개"
              className="w-full max-w-md max-h-[88dvh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-2xl p-5 shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <span className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                    <NotebookText className="w-4 h-4" />
                  </span>
                  <span>회원 소개</span>
                </h3>
                <div className="flex items-center gap-1">
                  {isNativeIntroUser && !isEditingIntroInModal && (
                    <button
                      type="button"
                      onClick={() => {
                        soundEffects.playRacketHit();
                        setIntroEditText(composeMemberIntroText(currentIntroUser));
                        setIsEditingIntroInModal(true);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-xs font-bold text-sky-700 dark:text-sky-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>수정</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setIntroModalUser(null);
                      setIsEditingIntroInModal(false);
                    }}
                    aria-label="소개 창 닫기"
                    className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Member Identity Strip */}
              <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-100/80 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800">
                <div className="w-10 h-10 rounded-full overflow-hidden bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shrink-0 flex items-center justify-center">
                  {currentIntroUser.profileImage ? (
                    <img
                      src={currentIntroUser.profileImage}
                      alt={currentIntroUser.displayName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-sm font-black text-emerald-700 dark:text-emerald-300">
                      {currentIntroUser.displayName.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-black text-slate-900 dark:text-white truncate">
                      {currentIntroUser.displayName}
                    </span>
                    {currentIntroUser.nickname && (
                      <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-amber-700 dark:text-amber-300 text-[10.5px] font-bold">
                        {currentIntroUser.nickname}
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400 font-mono truncate">
                    {isNativeIntroUser
                      ? `ID: ${currentIntroUser.username || currentIntroUser.identifier}`
                      : currentIntroUser.identifier}
                  </p>
                </div>
              </div>

              {isEditingIntroInModal && isNativeIntroUser ? (
                <form onSubmit={handleSaveIntroFromModal} className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        소개
                      </label>
                      <span className="text-[11px] tabular-nums text-slate-400">
                        {introEditText.length}/{MEMBER_INTRO_LIMITS.introMessage}
                      </span>
                    </div>
                    <textarea
                      rows={6}
                      maxLength={MEMBER_INTRO_LIMITS.introMessage}
                      value={introEditText}
                      onChange={(e) => setIntroEditText(e.target.value)}
                      placeholder={MEMBER_INTRO_PLACEHOLDER}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 resize-none leading-relaxed"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setIsEditingIntroInModal(false)}
                      className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      취소
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingAction}
                      className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-xs font-black text-slate-950 cursor-pointer"
                    >
                      {isSavingAction ? '저장 중...' : '소개 저장'}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/90 border border-slate-200 dark:border-slate-800 min-h-[120px]">
                    {hasIntroContent ? (
                      <div className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                        {composeMemberIntroText(currentIntroUser)}
                      </div>
                    ) : (
                      <div className="h-[96px] flex items-center justify-center text-center text-xs text-slate-400 dark:text-slate-500">
                        {isNativeIntroUser
                          ? '작성된 소개 내용이 아직 없습니다.'
                          : 'Google 간편 가입 계정은 가입 시 소개 항목을 입력하지 않습니다.'}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setIntroModalUser(null);
                        setIsEditingIntroInModal(false);
                      }}
                      className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      닫기
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
