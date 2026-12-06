import React, { useState, useEffect, useRef, useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
  LogOut,
  Camera,
  Database,
  ShieldCheck,
  Pencil,
  Check,
  X,
  ExternalLink,
  Mail,
  Lock,
  Eye,
  EyeOff,
  FileText,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Settings,
  User,
  Copy,
  KeyRound,
  NotebookText,
} from 'lucide-react';
import { soundEffects } from '../utils/audio';
import { useBackHandler } from '../utils/backHandler';
import { setSystemBarSurface } from '../utils/themeStorage';
import {
  ApkExternalAuthWaitInfo,
  AuthUser,
  MemberAgeGroup,
  authenticateGoogleForLink,
  canAccessFirebaseAdminDb,
  cancelActiveApkExternalGoogleAuth,
  changeNativeAccountPassword,
  checkNicknameAvailability,
  checkUsernameAvailability,
  getAutoLoginPreference,
  hasRegisteredGoogleAccount,
  isLocalAccountId,
  linkGoogleAccountToProfile,
  loginWithGoogle,
  loginWithLocalAccount,
  reauthenticateGoogleAccount,
  registerWithLocalAccount,
  refreshAuthUserProfile,
  reopenApkExternalBrowserAuth,
  resetPasswordWithToken,
  clearAuthSession,
  resizeProfileImageFile,
  sendEmailVerificationCode,
  sendFindIdVerificationCode,
  sendFindPasswordVerificationCode,
  setAutoLoginPreference,
  updateAccountProfile,
  verifyEmailVerificationCode,
  verifyFindIdCode,
  verifyFindPasswordCode,
  verifyNativeAccountPassword,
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
import {
  PRIVACY_POLICY_SECTIONS,
  SERVICE_TERMS_SECTIONS,
  TERMS_EFFECTIVE_DATE,
  TERMS_VERSION,
} from '../constants/legalTerms';

type LoginViewMode = 'login' | 'register' | 'recovery' | 'profile';
type RecoverySubTab = 'find-id' | 'find-password';

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
  authUser: AuthUser | null;
  onAuthChange: (user: AuthUser | null) => void;
  onLogout?: () => Promise<void> | void;
  onOpenAdminDb?: () => void;
  onPendingApprovalNotice?: (message: string) => void;
  onRegistrationComplete?: () => void;
  initialShowNotRegisteredDialog?: boolean;
  onConsumeInitialNotRegisteredDialog?: () => void;
  totalMasterMembersCount?: number;
  workoutRecordDaysCount?: number;
  todayPlayersCount?: number;
}

const AGE_GROUPS: MemberAgeGroup[] = ['10대', '20대', '30대', '40대', '50대', '60대 이상'];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,19}$/;

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const GoogleGIcon: React.FC<{ className?: string }> = ({ className = 'w-[18px] h-[18px] shrink-0' }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.4v3.09A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.39 14.33a7.21 7.21 0 0 1 0-4.66V6.58H1.4a12 12 0 0 0 0 10.84l3.99-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.69 1.4 6.58l3.99 3.09A7.16 7.16 0 0 1 12 4.75z"
    />
  </svg>
);

export const LoginModal: React.FC<LoginModalProps> = ({
  isOpen,
  onClose,
  authUser,
  onAuthChange,
  onLogout,
  onOpenAdminDb,
  onPendingApprovalNotice,
  onRegistrationComplete,
  initialShowNotRegisteredDialog,
  onConsumeInitialNotRegisteredDialog,
  totalMasterMembersCount,
  workoutRecordDaysCount,
  todayPlayersCount,
}) => {
  const [mode, setMode] = useState<LoginViewMode>(authUser ? 'profile' : 'login');
  const [showProfilePhotoMenu, setShowProfilePhotoMenu] = useState(false);
  const [showProfileOptionSheet, setShowProfileOptionSheet] = useState(false);
  const [profileOptionSheetView, setProfileOptionSheetView] = useState<
    'main' | 'settings' | 'password' | 'intro'
  >('main');
  const optionSheetTouchStartYRef = useRef<number | null>(null);
  const [optionSheetDragOffsetY, setOptionSheetDragOffsetY] = useState(0);

  // Login form state (Username + Password + Auto-Login)
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [autoLoginChecked, setAutoLoginChecked] = useState<boolean>(() => getAutoLoginPreference());

  // Account Recovery (Find ID / Find Password) state
  const [recoveryTab, setRecoveryTab] = useState<RecoverySubTab>('find-id');

  // Find ID state
  const [fiDisplayName, setFiDisplayName] = useState('');
  const [fiEmail, setFiEmail] = useState('');
  const [fiCode, setFiCode] = useState('');
  const [fiCodeSent, setFiCodeSent] = useState(false);
  const [fiExpiresLeftSec, setFiExpiresLeftSec] = useState(0);
  const [fiCooldownLeftSec, setFiCooldownLeftSec] = useState(0);
  const [fiSending, setFiSending] = useState(false);
  const [fiVerifying, setFiVerifying] = useState(false);
  const [fiResult, setFiResult] = useState<{
    username: string;
    displayName: string;
    email: string;
    createdAt?: number;
  } | null>(null);
  const [copiedIdFlag, setCopiedIdFlag] = useState(false);

  // Find Password state
  const [fpDisplayName, setFpDisplayName] = useState('');
  const [fpUsername, setFpUsername] = useState('');
  const [fpEmail, setFpEmail] = useState('');
  const [fpCode, setFpCode] = useState('');
  const [fpCodeSent, setFpCodeSent] = useState(false);
  const [fpExpiresLeftSec, setFpExpiresLeftSec] = useState(0);
  const [fpCooldownLeftSec, setFpCooldownLeftSec] = useState(0);
  const [fpSending, setFpSending] = useState(false);
  const [fpVerifying, setFpVerifying] = useState(false);
  const [fpResult, setFpResult] = useState<{
    temporaryPassword: string;
    resetToken?: string;
    username: string;
    displayName: string;
    email: string;
  } | null>(null);
  const [showTempPassword, setShowTempPassword] = useState(true);
  const [copiedTempPwFlag, setCopiedTempPwFlag] = useState(false);
  const [fpNewPassword, setFpNewPassword] = useState('');
  const [fpNewPasswordConfirm, setFpNewPasswordConfirm] = useState('');
  const [showFpNewPassword, setShowFpNewPassword] = useState(false);
  const [fpResetting, setFpResetting] = useState(false);

  // Profile password change state
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [profileCurrentPassword, setProfileCurrentPassword] = useState('');
  const [profileNewPassword, setProfileNewPassword] = useState('');
  const [profileNewPasswordConfirm, setProfileNewPasswordConfirm] = useState('');
  const [showProfilePassword, setShowProfilePassword] = useState(false);
  const [isSubmittingPasswordChange, setIsSubmittingPasswordChange] = useState(false);

  // Native Register form state
  const [regUsername, setRegUsername] = useState('');
  const [isCheckingUsername, setIsCheckingUsername] = useState(false);
  const [checkedUsername, setCheckedUsername] = useState<string | null>(null);
  const [usernameCheckStatus, setUsernameCheckStatus] = useState<
    'idle' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [usernameCheckFeedback, setUsernameCheckFeedback] = useState<string | null>(null);
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regNickname, setRegNickname] = useState('');
  const [isCheckingNickname, setIsCheckingNickname] = useState(false);
  const [checkedNickname, setCheckedNickname] = useState<string | null>(null);
  const [nicknameCheckStatus, setNicknameCheckStatus] = useState<
    'idle' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [nicknameCheckFeedback, setNicknameCheckFeedback] = useState<string | null>(null);
  const nicknameCheckSeqRef = useRef(0);
  const [regEmail, setRegEmail] = useState('');
  const [regEmailCode, setRegEmailCode] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regPasswordConfirm, setRegPasswordConfirm] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [regGender, setRegGender] = useState<'M' | 'F' | ''>('');
  const [regBirthDate, setRegBirthDate] = useState<string>('');
  const [regIntroText, setRegIntroText] = useState<string>('');
  const [regProfileImage, setRegProfileImage] = useState<string | undefined>(undefined);

  // Email 6-digit verification state
  const [isSendingCode, setIsSendingCode] = useState(false);
  const [isVerifyingCode, setIsVerifyingCode] = useState(false);
  const [codeSentEmail, setCodeSentEmail] = useState<string | null>(null);
  const [codeExpiresLeftSec, setCodeExpiresLeftSec] = useState(0);
  const [resendCooldownLeftSec, setResendCooldownLeftSec] = useState(0);
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [emailVerificationToken, setEmailVerificationToken] = useState<string | null>(null);

  // Consent Terms Modal state
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [consentRegisterIntent, setConsentRegisterIntent] = useState<'local' | 'google'>('local');
  const [agreeTerms, setAgreeTerms] = useState(false);
  const [agreePrivacy, setAgreePrivacy] = useState(false);
  const [expandTermsDetail, setExpandTermsDetail] = useState(false);
  const [expandPrivacyDetail, setExpandPrivacyDetail] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);

  // Unregistered Google confirm dialog & Registration complete alert dialog
  const [showUnregisteredGoogleDialog, setShowUnregisteredGoogleDialog] = useState(false);
  const [registrationDoneDialog, setRegistrationDoneDialog] = useState<{
    title: string;
    subtitle?: string;
    closeToMain: boolean;
  } | null>(null);
  const [isLinkingGoogle, setIsLinkingGoogle] = useState(false);

  const regFileInputRef = useRef<HTMLInputElement | null>(null);
  const profileFileInputRef = useRef<HTMLInputElement | null>(null);

  // Profile edit state (성명은 변경 불가, 별명은 중복 확인 후 변경 가능)
  const [isEditingNickname, setIsEditingNickname] = useState(false);
  const [editProfileNickname, setEditProfileNickname] = useState('');
  const [isCheckingProfileNickname, setIsCheckingProfileNickname] = useState(false);
  const [checkedProfileNickname, setCheckedProfileNickname] = useState<string | null>(null);
  const [profileNicknameCheckStatus, setProfileNicknameCheckStatus] = useState<
    'idle' | 'available' | 'taken' | 'invalid' | 'same'
  >('idle');
  const [profileNicknameCheckFeedback, setProfileNicknameCheckFeedback] = useState<string | null>(null);
  const profileNicknameCheckSeqRef = useRef(0);

  const [isEditingMemberInfo, setIsEditingMemberInfo] = useState(false);
  const [isMemberInfoUnlocked, setIsMemberInfoUnlocked] = useState(false);
  const [memberInfoReauthToken, setMemberInfoReauthToken] = useState<string | null>(null);
  const [showMemberInfoPasswordPrompt, setShowMemberInfoPasswordPrompt] = useState(false);
  const [memberInfoVerifyPassword, setMemberInfoVerifyPassword] = useState('');
  const [showMemberInfoVerifyPassword, setShowMemberInfoVerifyPassword] = useState(false);
  const [isVerifyingMemberInfoPassword, setIsVerifyingMemberInfoPassword] = useState(false);
  const [memberInfoVerifyError, setMemberInfoVerifyError] = useState<string | null>(null);
  const [editProfileGender, setEditProfileGender] = useState<'M' | 'F'>('M');
  const [editProfileBirthDate, setEditProfileBirthDate] = useState<string>('');
  const [editProfileAgeGroup, setEditProfileAgeGroup] = useState<MemberAgeGroup>('30대');
  const [editProfileIntroText, setEditProfileIntroText] = useState<string>('');
  const [isEditingProfileIntro, setIsEditingProfileIntro] = useState(false);
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);

  // Shared feedback states
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [apkWaitingInfo, setApkWaitingInfo] = useState<ApkExternalAuthWaitInfo | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorSource, setErrorSource] = useState<'google' | 'native' | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const regBirthDateValidation = useMemo(
    () => (regBirthDate.length === 8 ? validateBirthDate8(regBirthDate) : null),
    [regBirthDate]
  );

  const editProfileBirthDateValidation = useMemo(
    () => (editProfileBirthDate.length === 8 ? validateBirthDate8(editProfileBirthDate) : null),
    [editProfileBirthDate]
  );

  const prevIsOpenRef = useRef<boolean>(false);
  const prevAuthUserIdRef = useRef<string | null>(authUser?.id ?? null);

  const lockMemberInfoSection = () => {
    setIsMemberInfoUnlocked(false);
    setMemberInfoReauthToken(null);
    setShowMemberInfoPasswordPrompt(false);
    setMemberInfoVerifyPassword('');
    setShowMemberInfoVerifyPassword(false);
    setIsVerifyingMemberInfoPassword(false);
    setMemberInfoVerifyError(null);
    setIsEditingNickname(false);
    setIsEditingMemberInfo(false);
  };

  useEffect(() => {
    const justOpened = isOpen && !prevIsOpenRef.current;
    const authUserIdChanged = (authUser?.id ?? null) !== prevAuthUserIdRef.current;

    if (isOpen && (justOpened || authUserIdChanged)) {
      setMode(authUser ? 'profile' : 'login');
      setErrorMessage(null);
      setErrorSource(null);
      setSuccessMessage(null);
      setApkWaitingInfo(null);
      setShowConsentModal(false);
      setConsentRegisterIntent('local');
      setShowUnregisteredGoogleDialog(Boolean(!authUser && initialShowNotRegisteredDialog));
      if (!authUser && initialShowNotRegisteredDialog) {
        onConsumeInitialNotRegisteredDialog?.();
      }
      setRegistrationDoneDialog(null);
      setIsLinkingGoogle(false);
      setShowProfilePhotoMenu(false);
      setShowProfileOptionSheet(false);
      setProfileOptionSheetView('main');
      setOptionSheetDragOffsetY(0);
      setConsentError(null);
      lockMemberInfoSection();
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('idle');
      setProfileNicknameCheckFeedback(null);
      setIsEditingProfileIntro(false);
      setIsChangingPassword(Boolean(authUser?.mustChangePassword));
      setProfileCurrentPassword('');
      setProfileNewPassword('');
      setProfileNewPasswordConfirm('');
      if (authUser) {
        setEditProfileNickname(authUser.nickname || '');
        setEditProfileGender(authUser.gender === 'F' ? 'F' : 'M');
        setEditProfileBirthDate(authUser.birthDate || '');
        setEditProfileAgeGroup(
          AGE_GROUPS.includes(authUser.ageGroup as MemberAgeGroup)
            ? (authUser.ageGroup as MemberAgeGroup)
            : '30대'
        );
        setEditProfileIntroText(composeMemberIntroText(authUser));
      }
    }

    if (!isOpen && prevIsOpenRef.current) {
      cancelActiveApkExternalGoogleAuth();
      setApkWaitingInfo(null);
      setShowConsentModal(false);
      setConsentRegisterIntent('local');
      setShowUnregisteredGoogleDialog(false);
      setRegistrationDoneDialog(null);
      setIsLinkingGoogle(false);
      setShowProfilePhotoMenu(false);
      setShowProfileOptionSheet(false);
      setProfileOptionSheetView('main');
      lockMemberInfoSection();
      setIsEditingProfileIntro(false);
      setOptionSheetDragOffsetY(0);
      setIsSubmitting(false);
    }

    prevIsOpenRef.current = isOpen;
    prevAuthUserIdRef.current = authUser?.id ?? null;
  }, [isOpen, authUser, initialShowNotRegisteredDialog, onConsumeInitialNotRegisteredDialog]);

  useEffect(() => {
    if (isOpen && !authUser && initialShowNotRegisteredDialog) {
      setMode('login');
      setShowUnregisteredGoogleDialog(true);
      onConsumeInitialNotRegisteredDialog?.();
    }
  }, [isOpen, authUser, initialShowNotRegisteredDialog, onConsumeInitialNotRegisteredDialog]);

  // Keep intro draft in sync when authUser updates from DB/other devices while not actively editing
  useEffect(() => {
    if (!authUser || isEditingProfileIntro || isEditingMemberInfo) return;
    setEditProfileIntroText(composeMemberIntroText(authUser));
  }, [
    authUser?.id,
    authUser?.introRegion,
    authUser?.introClub,
    authUser?.introJoinSource,
    authUser?.introMessage,
    isEditingProfileIntro,
    isEditingMemberInfo,
  ]);

  // Refresh latest member profile (including nickname and stats) from DB when profile modal opens
  useEffect(() => {
    if (!isOpen || !authUser) return;
    let active = true;
    void refreshAuthUserProfile().then((refreshed) => {
      if (!active || !refreshed || refreshed.id !== authUser.id) return;
      const changed =
        refreshed.displayName !== authUser.displayName ||
        refreshed.nickname !== authUser.nickname ||
        refreshed.profileImage !== authUser.profileImage ||
        refreshed.gender !== authUser.gender ||
        refreshed.ageGroup !== authUser.ageGroup ||
        refreshed.birthDate !== authUser.birthDate ||
        refreshed.birthYear !== authUser.birthYear ||
        refreshed.introRegion !== authUser.introRegion ||
        refreshed.introClub !== authUser.introClub ||
        refreshed.introJoinSource !== authUser.introJoinSource ||
        refreshed.introMessage !== authUser.introMessage ||
        refreshed.mustChangePassword !== authUser.mustChangePassword ||
        refreshed.googleUid !== authUser.googleUid ||
        refreshed.googleEmail !== authUser.googleEmail ||
        refreshed.profileStats?.masterMemberCount !== authUser.profileStats?.masterMemberCount ||
        refreshed.profileStats?.workoutDateCount !== authUser.profileStats?.workoutDateCount ||
        refreshed.profileStats?.playerCount !== authUser.profileStats?.playerCount;
      if (changed) {
        onAuthChange(refreshed);
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, authUser?.id]);

  // Countdown timers for 6-digit email verification expiry & resend cooldown (register + recovery)
  const hasActiveTimers =
    codeExpiresLeftSec > 0 ||
    resendCooldownLeftSec > 0 ||
    fiExpiresLeftSec > 0 ||
    fiCooldownLeftSec > 0 ||
    fpExpiresLeftSec > 0 ||
    fpCooldownLeftSec > 0;
  useEffect(() => {
    if (!hasActiveTimers) return;
    const timer = window.setInterval(() => {
      setCodeExpiresLeftSec((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldownLeftSec((prev) => (prev > 0 ? prev - 1 : 0));
      setFiExpiresLeftSec((prev) => (prev > 0 ? prev - 1 : 0));
      setFiCooldownLeftSec((prev) => (prev > 0 ? prev - 1 : 0));
      setFpExpiresLeftSec((prev) => (prev > 0 ? prev - 1 : 0));
      setFpCooldownLeftSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveTimers]);

  const handleStepBack = (): boolean => {
    if (!isOpen) return false;
    if (registrationDoneDialog) {
      const shouldCloseToMain = registrationDoneDialog.closeToMain;
      setRegistrationDoneDialog(null);
      if (shouldCloseToMain) {
        resetRegisterForm();
        onClose();
        onRegistrationComplete?.();
      }
      return true;
    }
    if (showMemberInfoPasswordPrompt) {
      if (!isVerifyingMemberInfoPassword) {
        setShowMemberInfoPasswordPrompt(false);
        setMemberInfoVerifyPassword('');
        setShowMemberInfoVerifyPassword(false);
        setMemberInfoVerifyError(null);
      }
      return true;
    }
    if (showUnregisteredGoogleDialog) {
      setShowUnregisteredGoogleDialog(false);
      return true;
    }
    if (showProfilePhotoMenu) {
      setShowProfilePhotoMenu(false);
      return true;
    }
    if (showProfileOptionSheet) {
      if (profileOptionSheetView !== 'main') {
        setProfileOptionSheetView('main');
        lockMemberInfoSection();
        setIsEditingProfileIntro(false);
        setErrorMessage(null);
        setSuccessMessage(null);
      } else {
        setShowProfileOptionSheet(false);
        setOptionSheetDragOffsetY(0);
        lockMemberInfoSection();
      }
      return true;
    }
    if (showConsentModal) {
      setShowConsentModal(false);
      setConsentError(null);
      return true;
    }
    if (apkWaitingInfo) {
      cancelActiveApkExternalGoogleAuth();
      setApkWaitingInfo(null);
      setIsSubmitting(false);
      setIsLinkingGoogle(false);
      return true;
    }
    if (mode === 'register' || mode === 'recovery') {
      setMode('login');
      setErrorMessage(null);
      setErrorSource(null);
      setSuccessMessage(null);
      return true;
    }
    if (isEditingMemberInfo) {
      setIsEditingMemberInfo(false);
      return true;
    }
    if (isChangingPassword) {
      setIsChangingPassword(false);
      return true;
    }
    onClose();
    return true;
  };

  useBackHandler(handleStepBack, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleStepBack();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isOpen,
    mode,
    registrationDoneDialog,
    showMemberInfoPasswordPrompt,
    isVerifyingMemberInfoPassword,
    showUnregisteredGoogleDialog,
    showProfilePhotoMenu,
    showProfileOptionSheet,
    profileOptionSheetView,
    showConsentModal,
    isEditingMemberInfo,
    isChangingPassword,
    apkWaitingInfo,
    onClose,
  ]);

  // Automatic debounced DB lookup for nickname uniqueness while typing in registration mode
  useEffect(() => {
    if (!isOpen || mode !== 'register') return;
    const candidate = regNickname.trim();
    if (!candidate) return;
    const norm = candidate.toLowerCase();
    if (checkedNickname === norm && nicknameCheckStatus === 'available') return;
    if (candidate.length > 30) {
      setNicknameCheckStatus('invalid');
      setNicknameCheckFeedback('별명은 30자 이하로 입력해주세요.');
      return;
    }

    const seq = ++nicknameCheckSeqRef.current;
    const timer = window.setTimeout(async () => {
      setIsCheckingNickname(true);
      try {
        const res = await checkNicknameAvailability(candidate);
        if (seq !== nicknameCheckSeqRef.current) return;
        if (res.success && res.available) {
          setCheckedNickname(norm);
          setNicknameCheckStatus('available');
          setNicknameCheckFeedback(res.message || '사용 가능한 별명입니다.');
        } else {
          setCheckedNickname(null);
          setNicknameCheckStatus(res.success ? 'taken' : 'invalid');
          setNicknameCheckFeedback(res.message || '동일한 별명이 있습니다.');
        }
      } finally {
        if (seq === nicknameCheckSeqRef.current) {
          setIsCheckingNickname(false);
        }
      }
    }, 350);

    return () => window.clearTimeout(timer);
  }, [isOpen, mode, regNickname, checkedNickname, nicknameCheckStatus]);

  useEffect(() => {
    if (!isOpen) return;
    setSystemBarSurface('login_fullscreen');
    return () => {
      setSystemBarSurface('default');
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const isAdminAccount = canAccessFirebaseAdminDb();
  const isLocalUser = Boolean(
    authUser && (authUser.accountType === 'local' || isLocalAccountId(authUser.id))
  );
  const trimmedRegUsername = regUsername.trim();
  const normalizedRegUsername = trimmedRegUsername.toLowerCase();
  const isUsernameAvailableForCurrentInput = Boolean(
    usernameCheckStatus === 'available' &&
      checkedUsername &&
      checkedUsername === normalizedRegUsername
  );
  const trimmedRegNickname = regNickname.trim();
  const normalizedRegNickname = trimmedRegNickname.toLowerCase();
  const isNicknameAvailableForCurrentInput = Boolean(
    nicknameCheckStatus === 'available' &&
      checkedNickname &&
      checkedNickname === normalizedRegNickname
  );
  const normalizedRegEmail = regEmail.trim().toLowerCase();
  const isEmailVerifiedForCurrentInput = Boolean(
    emailVerificationToken && verifiedEmail && verifiedEmail === normalizedRegEmail
  );
  const isCodeSentForCurrentInput = Boolean(
    codeSentEmail && codeSentEmail === normalizedRegEmail
  );
  const allConsentsChecked = agreeTerms && agreePrivacy;

  const resetRegisterForm = () => {
    setRegUsername('');
    setCheckedUsername(null);
    setUsernameCheckStatus('idle');
    setUsernameCheckFeedback(null);
    setRegDisplayName('');
    setRegNickname('');
    setCheckedNickname(null);
    setNicknameCheckStatus('idle');
    setNicknameCheckFeedback(null);
    setRegEmail('');
    setRegEmailCode('');
    setRegPassword('');
    setRegPasswordConfirm('');
    setRegGender('');
    setRegBirthDate('');
    setRegIntroText('');
    setRegProfileImage(undefined);
    setCodeSentEmail(null);
    setCodeExpiresLeftSec(0);
    setResendCooldownLeftSec(0);
    setVerifiedEmail(null);
    setEmailVerificationToken(null);
    setShowConsentModal(false);
    setAgreeTerms(false);
    setAgreePrivacy(false);
    setConsentError(null);
  };

  const switchMode = (nextMode: LoginViewMode) => {
    soundEffects.playRacketHit();
    cancelActiveApkExternalGoogleAuth();
    setApkWaitingInfo(null);
    setShowConsentModal(false);
    setConsentError(null);
    setIsSubmitting(false);
    setMode(nextMode);
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
  };

  const handleBackAction = () => {
    soundEffects.playRacketHit();
    if (showProfileOptionSheet) {
      if (profileOptionSheetView !== 'main') {
        setProfileOptionSheetView('main');
        setIsEditingNickname(false);
        setIsEditingMemberInfo(false);
        setIsEditingProfileIntro(false);
        setErrorMessage(null);
        setSuccessMessage(null);
        return;
      }
      setShowProfileOptionSheet(false);
      setOptionSheetDragOffsetY(0);
      return;
    }
    if (showConsentModal) {
      setShowConsentModal(false);
      setConsentError(null);
      return;
    }
    if (apkWaitingInfo) {
      cancelActiveApkExternalGoogleAuth();
      setApkWaitingInfo(null);
      setIsSubmitting(false);
      return;
    }
    if (mode === 'register' || mode === 'recovery') {
      setMode('login');
      setErrorMessage(null);
      setErrorSource(null);
      setSuccessMessage(null);
      return;
    }
    onClose();
  };

  const resetFindIdState = () => {
    setFiDisplayName('');
    setFiEmail('');
    setFiCode('');
    setFiCodeSent(false);
    setFiExpiresLeftSec(0);
    setFiCooldownLeftSec(0);
    setFiResult(null);
    setCopiedIdFlag(false);
  };

  const resetFindPasswordState = () => {
    setFpDisplayName('');
    setFpUsername('');
    setFpEmail('');
    setFpCode('');
    setFpCodeSent(false);
    setFpExpiresLeftSec(0);
    setFpCooldownLeftSec(0);
    setFpResult(null);
    setCopiedTempPwFlag(false);
    setFpNewPassword('');
    setFpNewPasswordConfirm('');
  };

  const openRecoveryMode = (initialTab: RecoverySubTab = 'find-id') => {
    soundEffects.playRacketHit();
    setRecoveryTab(initialTab);
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    if (initialTab === 'find-id') {
      setFiResult(null);
      setFiCode('');
    } else {
      setFpResult(null);
      setFpCode('');
      if (loginUsername.trim() && !fpUsername) {
        setFpUsername(loginUsername.trim());
      }
    }
    setMode('recovery');
  };

  const copyTextSafe = async (text: string, onCopied: () => void) => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      soundEffects.playWhistle();
      onCopied();
    } catch {
      // ignore
    }
  };

  const handleUsernameChange = (value: string) => {
    setRegUsername(value);
    const nextNorm = value.trim().toLowerCase();
    if (checkedUsername !== nextNorm) {
      setCheckedUsername(null);
      setUsernameCheckStatus('idle');
      setUsernameCheckFeedback(null);
    }
  };

  const handleCheckUsername = async () => {
    if (isCheckingUsername) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const candidate = regUsername.trim();
    if (!candidate) {
      soundEffects.playScorePoint();
      setUsernameCheckStatus('invalid');
      setUsernameCheckFeedback('사용하실 아이디를 입력해주세요.');
      return;
    }
    if (!USERNAME_REGEX.test(candidate)) {
      soundEffects.playScorePoint();
      setUsernameCheckStatus('invalid');
      setUsernameCheckFeedback('영문 또는 숫자로 시작하는 4~20자(영문·숫자·_·-)로 입력해주세요.');
      return;
    }

    setIsCheckingUsername(true);
    try {
      const res = await checkUsernameAvailability(candidate);
      if (res.success && res.available) {
        soundEffects.playWhistle();
        setCheckedUsername(candidate.toLowerCase());
        setUsernameCheckStatus('available');
        setUsernameCheckFeedback(res.message || '사용 가능한 아이디입니다.');
      } else {
        soundEffects.playScorePoint();
        setCheckedUsername(null);
        setUsernameCheckStatus(res.success ? 'taken' : 'invalid');
        setUsernameCheckFeedback(res.message || '이미 사용 중인 아이디입니다.');
      }
    } finally {
      setIsCheckingUsername(false);
    }
  };

  const handleNicknameChange = (value: string) => {
    setRegNickname(value);
    const nextNorm = value.trim().toLowerCase();
    if (!nextNorm) {
      nicknameCheckSeqRef.current += 1;
      setIsCheckingNickname(false);
      setCheckedNickname(null);
      setNicknameCheckStatus('idle');
      setNicknameCheckFeedback(null);
      return;
    }
    if (checkedNickname !== nextNorm) {
      setCheckedNickname(null);
      setNicknameCheckStatus('idle');
      setNicknameCheckFeedback(null);
    }
  };

  const handleCheckNickname = async (silentOnSuccess = false): Promise<boolean> => {
    const candidate = regNickname.trim();
    if (!candidate) {
      if (!silentOnSuccess) soundEffects.playScorePoint();
      setCheckedNickname(null);
      setNicknameCheckStatus('invalid');
      setNicknameCheckFeedback('사용하실 별명을 입력해주세요.');
      return false;
    }
    if (candidate.length > 30) {
      if (!silentOnSuccess) soundEffects.playScorePoint();
      setCheckedNickname(null);
      setNicknameCheckStatus('invalid');
      setNicknameCheckFeedback('별명은 30자 이하로 입력해주세요.');
      return false;
    }

    const seq = ++nicknameCheckSeqRef.current;
    setIsCheckingNickname(true);
    try {
      const res = await checkNicknameAvailability(candidate);
      if (seq !== nicknameCheckSeqRef.current) return false;
      if (res.success && res.available) {
        if (!silentOnSuccess) soundEffects.playWhistle();
        setCheckedNickname(candidate.toLowerCase());
        setNicknameCheckStatus('available');
        setNicknameCheckFeedback(res.message || '사용 가능한 별명입니다.');
        return true;
      } else {
        if (!silentOnSuccess) soundEffects.playScorePoint();
        setCheckedNickname(null);
        setNicknameCheckStatus(res.success ? 'taken' : 'invalid');
        setNicknameCheckFeedback(res.message || '동일한 별명이 있습니다.');
        return false;
      }
    } finally {
      if (seq === nicknameCheckSeqRef.current) {
        setIsCheckingNickname(false);
      }
    }
  };

  const handleEmailChange = (value: string) => {
    setRegEmail(value);
    const nextNorm = value.trim().toLowerCase();
    if (verifiedEmail && verifiedEmail !== nextNorm) {
      setVerifiedEmail(null);
      setEmailVerificationToken(null);
    }
    if (codeSentEmail && codeSentEmail !== nextNorm) {
      setCodeSentEmail(null);
      setRegEmailCode('');
      setCodeExpiresLeftSec(0);
    }
  };

  const handleBirthDateChange = (value: string) => {
    const digits = sanitizeBirthDateDigits(value);
    setRegBirthDate(digits);
  };

  // Native Username + Password Login
  const handleNativeLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const username = loginUsername.trim();
    if (!username) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('아이디를 입력해주세요.');
      return;
    }
    if (!loginPassword) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('비밀번호를 입력해주세요.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await loginWithLocalAccount(username, loginPassword, autoLoginChecked);
      if (result.success && result.user) {
        soundEffects.playWinFanfare();
        setLoginPassword('');
        onAuthChange(result.user);
        onClose();
      } else if (result.pendingApproval) {
        setLoginPassword('');
        onClose();
        onPendingApprovalNotice?.(result.message || '관리자의 승인후 이용 가능 합니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorSource('native');
        setErrorMessage(result.message || '아이디 또는 비밀번호가 올바르지 않습니다.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Google Easy Login (only registered members can log in; unregistered prompts to sign up)
  const handleGoogleLogin = async (forceExternalBrowser = false) => {
    if (isSubmitting) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setApkWaitingInfo(null);
    setIsSubmitting(true);
    try {
      const result = await loginWithGoogle({
        autoLogin: autoLoginChecked,
        forceExternalBrowser,
        onWaitingExternalBrowser: (info) => {
          setApkWaitingInfo(info);
        },
      });
      if (result.notRegistered) {
        soundEffects.playScorePoint();
        setShowUnregisteredGoogleDialog(true);
      } else if (result.pendingApproval) {
        onClose();
        onPendingApprovalNotice?.(result.message || '관리자의 승인후 이용 가능 합니다.');
      } else if (result.success && result.user) {
        soundEffects.playWinFanfare();
        onAuthChange(result.user);
        onClose();
      } else if (!result.cancelled) {
        soundEffects.playScorePoint();
        setErrorSource('google');
        setErrorMessage(result.message || 'Google 로그인에 실패했습니다.');
      }
    } finally {
      setApkWaitingInfo(null);
      setIsSubmitting(false);
    }
  };

  // Profile: Link Google Account for native members who haven't registered Google yet
  const handleLinkGoogleFromProfile = async (forceExternalBrowser = false) => {
    if (isLinkingGoogle || isSubmitting || !authUser) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setApkWaitingInfo(null);
    setIsLinkingGoogle(true);
    try {
      const result = await linkGoogleAccountToProfile({
        forceExternalBrowser,
        onWaitingExternalBrowser: (info) => {
          setApkWaitingInfo(info);
        },
      });
      if (result.success && result.user) {
        soundEffects.playWhistle();
        onAuthChange(result.user);
        setRegistrationDoneDialog({
          title: '등록되었습니다.',
          closeToMain: false,
        });
      } else if (!result.cancelled) {
        soundEffects.playScorePoint();
        setErrorSource('google');
        setErrorMessage(result.message || 'Google 계정 등록에 실패했습니다.');
      }
    } finally {
      setApkWaitingInfo(null);
      setIsLinkingGoogle(false);
    }
  };

  // Find ID: Step 1 Send 6-Digit Code
  const handleSendFindIdCode = async () => {
    if (fiSending || fiCooldownLeftSec > 0) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const name = fiDisplayName.trim();
    const email = fiEmail.trim().toLowerCase();
    if (!name) {
      soundEffects.playScorePoint();
      setErrorMessage('가입하신 성명을 입력해주세요.');
      return;
    }
    if (!EMAIL_REGEX.test(email)) {
      soundEffects.playScorePoint();
      setErrorMessage('가입하신 올바른 이메일 주소를 입력해주세요.');
      return;
    }

    setFiSending(true);
    try {
      const res = await sendFindIdVerificationCode(name, email);
      if (res.success) {
        soundEffects.playWhistle();
        setFiCodeSent(true);
        setFiResult(null);
        setFiCode('');
        setFiExpiresLeftSec(res.expiresInSec ?? 300);
        setFiCooldownLeftSec(res.resendCooldownSec ?? 60);
        setSuccessMessage(res.message || '이메일로 6자리 인증키를 발송했습니다.');
      } else {
        soundEffects.playScorePoint();
        if (res.retryAfterSec && res.retryAfterSec > 0) {
          setFiCooldownLeftSec(res.retryAfterSec);
        }
        setErrorMessage(res.message || '인증키 발송에 실패했습니다.');
      }
    } finally {
      setFiSending(false);
    }
  };

  // Find ID: Step 2 Verify 6-Digit Code
  const handleVerifyFindIdCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fiVerifying) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const name = fiDisplayName.trim();
    const email = fiEmail.trim().toLowerCase();
    const cleanCode = fiCode.replace(/\D/g, '').slice(0, 6);
    if (!name || !EMAIL_REGEX.test(email)) {
      soundEffects.playScorePoint();
      setErrorMessage('성명과 이메일 주소를 먼저 입력해주세요.');
      return;
    }
    if (cleanCode.length !== 6) {
      soundEffects.playScorePoint();
      setErrorMessage('이메일로 받은 6자리 숫자 인증키를 입력해주세요.');
      return;
    }

    setFiVerifying(true);
    try {
      const res = await verifyFindIdCode(name, email, cleanCode);
      if (res.success && res.username) {
        soundEffects.playWinFanfare();
        setFiExpiresLeftSec(0);
        setFiResult({
          username: res.username,
          displayName: res.displayName || name,
          email: res.email || email,
          createdAt: res.createdAt,
        });
        setSuccessMessage(res.message || '인증이 완료되어 아이디를 확인했습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '인증키 확인에 실패했습니다.');
      }
    } finally {
      setFiVerifying(false);
    }
  };

  // Find Password: Step 1 Send 6-Digit Code
  const handleSendFindPasswordCode = async () => {
    if (fpSending || fpCooldownLeftSec > 0) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const name = fpDisplayName.trim();
    const username = fpUsername.trim();
    const email = fpEmail.trim().toLowerCase();
    if (!name) {
      soundEffects.playScorePoint();
      setErrorMessage('가입하신 성명을 입력해주세요.');
      return;
    }
    if (!username) {
      soundEffects.playScorePoint();
      setErrorMessage('가입하신 아이디를 입력해주세요.');
      return;
    }
    if (!EMAIL_REGEX.test(email)) {
      soundEffects.playScorePoint();
      setErrorMessage('가입하신 올바른 이메일 주소를 입력해주세요.');
      return;
    }

    setFpSending(true);
    try {
      const res = await sendFindPasswordVerificationCode(name, username, email);
      if (res.success) {
        soundEffects.playWhistle();
        setFpCodeSent(true);
        setFpResult(null);
        setFpCode('');
        setFpExpiresLeftSec(res.expiresInSec ?? 300);
        setFpCooldownLeftSec(res.resendCooldownSec ?? 60);
        setSuccessMessage(res.message || '이메일로 6자리 인증키를 발송했습니다.');
      } else {
        soundEffects.playScorePoint();
        if (res.retryAfterSec && res.retryAfterSec > 0) {
          setFpCooldownLeftSec(res.retryAfterSec);
        }
        setErrorMessage(res.message || '인증키 발송에 실패했습니다.');
      }
    } finally {
      setFpSending(false);
    }
  };

  // Find Password: Step 2 Verify 6-Digit Code -> Show Temporary Password + Optional Immediate Reset
  const handleVerifyFindPasswordCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fpVerifying) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const name = fpDisplayName.trim();
    const username = fpUsername.trim();
    const email = fpEmail.trim().toLowerCase();
    const cleanCode = fpCode.replace(/\D/g, '').slice(0, 6);
    if (!name || !username || !EMAIL_REGEX.test(email)) {
      soundEffects.playScorePoint();
      setErrorMessage('성명, 아이디, 이메일 주소를 모두 입력해주세요.');
      return;
    }
    if (cleanCode.length !== 6) {
      soundEffects.playScorePoint();
      setErrorMessage('이메일로 받은 6자리 숫자 인증키를 입력해주세요.');
      return;
    }

    setFpVerifying(true);
    try {
      const res = await verifyFindPasswordCode(name, username, email, cleanCode);
      if (res.success && res.temporaryPassword) {
        soundEffects.playWinFanfare();
        setFpExpiresLeftSec(0);
        setFpResult({
          temporaryPassword: res.temporaryPassword,
          resetToken: res.resetToken,
          username: res.username || username,
          displayName: res.displayName || name,
          email: res.email || email,
        });
        setShowTempPassword(true);
        setFpNewPassword('');
        setFpNewPasswordConfirm('');
        setSuccessMessage(
          res.message || '인증이 완료되었습니다. 발급된 임시 비밀번호로 바로 로그인하실 수 있습니다.'
        );
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '인증키 확인에 실패했습니다.');
      }
    } finally {
      setFpVerifying(false);
    }
  };

  // Find Password: Step 3A Direct Login with Temporary Password
  const handleLoginWithTemporaryPassword = async () => {
    if (!fpResult || isSubmitting) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsSubmitting(true);
    try {
      const res = await loginWithLocalAccount(
        fpResult.username,
        fpResult.temporaryPassword,
        autoLoginChecked
      );
      if (res.success && res.user) {
        soundEffects.playWinFanfare();
        resetFindPasswordState();
        onAuthChange(res.user);
        onClose();
      } else if (res.pendingApproval) {
        resetFindPasswordState();
        onClose();
        onPendingApprovalNotice?.(res.message || '관리자의 승인후 이용 가능 합니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '임시 비밀번호 로그인에 실패했습니다.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Find Password: Step 3B Optional Immediate Custom Password Reset
  const handleResetPasswordFromRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fpResult?.resetToken || fpResetting) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (fpNewPassword.length < 8) {
      soundEffects.playScorePoint();
      setErrorMessage('새 비밀번호는 8자 이상으로 입력해주세요.');
      return;
    }
    if (fpNewPassword !== fpNewPasswordConfirm) {
      soundEffects.playScorePoint();
      setErrorMessage('새 비밀번호와 비밀번호 확인이 일치하지 않습니다.');
      return;
    }

    setFpResetting(true);
    try {
      const res = await resetPasswordWithToken(fpResult.resetToken, fpNewPassword);
      if (res.success) {
        soundEffects.playWinFanfare();
        const targetUsername = res.username || fpResult.username;
        resetFindPasswordState();
        setLoginUsername(targetUsername);
        setLoginPassword('');
        setMode('login');
        setSuccessMessage(
          res.message || '새 비밀번호가 저장되었습니다. 변경한 비밀번호로 로그인해주세요.'
        );
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '새 비밀번호 저장에 실패했습니다.');
      }
    } finally {
      setFpResetting(false);
    }
  };

  // Profile: Change Password for Logged-In Native Account
  const handleSubmitProfilePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingPasswordChange) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!profileCurrentPassword) {
      soundEffects.playScorePoint();
      setErrorMessage('현재 비밀번호를 입력해주세요.');
      return;
    }
    if (profileNewPassword.length < 8) {
      soundEffects.playScorePoint();
      setErrorMessage('새 비밀번호는 8자 이상으로 입력해주세요.');
      return;
    }
    if (profileNewPassword !== profileNewPasswordConfirm) {
      soundEffects.playScorePoint();
      setErrorMessage('새 비밀번호와 비밀번호 확인이 일치하지 않습니다.');
      return;
    }

    setIsSubmittingPasswordChange(true);
    try {
      const res = await changeNativeAccountPassword(profileCurrentPassword, profileNewPassword);
      if (res.success && res.user) {
        soundEffects.playWhistle();
        onAuthChange(res.user);
        setProfileCurrentPassword('');
        setProfileNewPassword('');
        setProfileNewPasswordConfirm('');
        setIsChangingPassword(false);
        setSuccessMessage(res.message || '비밀번호가 안전하게 변경되었습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '비밀번호 변경에 실패했습니다.');
      }
    } finally {
      setIsSubmittingPasswordChange(false);
    }
  };

  // Send 6-Digit Verification Code to Email
  const handleSendVerificationCode = async () => {
    if (isSendingCode || resendCooldownLeftSec > 0) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const email = regEmail.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('인증받을 올바른 이메일 주소를 입력해주세요.');
      return;
    }

    setIsSendingCode(true);
    try {
      const res = await sendEmailVerificationCode(email);
      if (res.success) {
        soundEffects.playWhistle();
        setCodeSentEmail(email);
        setVerifiedEmail(null);
        setEmailVerificationToken(null);
        setRegEmailCode('');
        setCodeExpiresLeftSec(res.expiresInSec ?? 300);
        setResendCooldownLeftSec(res.resendCooldownSec ?? 60);
        setSuccessMessage(res.message || '입력하신 이메일로 6자리 인증키를 발송했습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorSource('native');
        if (res.retryAfterSec && res.retryAfterSec > 0) {
          setResendCooldownLeftSec(res.retryAfterSec);
        }
        setErrorMessage(res.message || '인증키 발송에 실패했습니다.');
      }
    } finally {
      setIsSendingCode(false);
    }
  };

  // Verify 6-Digit Code
  const handleVerifyEmailCode = async () => {
    if (isVerifyingCode) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const email = regEmail.trim().toLowerCase();
    const cleanCode = regEmailCode.replace(/\D/g, '').slice(0, 6);
    if (!EMAIL_REGEX.test(email)) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('올바른 이메일 주소를 입력해주세요.');
      return;
    }
    if (cleanCode.length !== 6) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('이메일로 받은 6자리 숫자 인증키를 입력해주세요.');
      return;
    }

    setIsVerifyingCode(true);
    try {
      const res = await verifyEmailVerificationCode(email, cleanCode);
      if (res.success && res.verificationToken) {
        soundEffects.playWhistle();
        setVerifiedEmail(email);
        setEmailVerificationToken(res.verificationToken);
        setCodeExpiresLeftSec(0);
        setSuccessMessage('이메일 인증이 완료되었습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorSource('native');
        setErrorMessage(res.message || '인증키가 일치하지 않습니다.');
      }
    } finally {
      setIsVerifyingCode(false);
    }
  };

  // Shared mandatory field validator for both '계정생성' and 'Google 계정 등록하기'
  const validateRegisterRequiredFields = async (): Promise<boolean> => {
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setConsentError(null);

    if (!trimmedRegUsername) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('아이디를 입력해주세요.');
      return false;
    }
    if (!USERNAME_REGEX.test(trimmedRegUsername)) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('아이디는 영문 또는 숫자로 시작하는 4~20자의 영문·숫자·_·- 조합으로 입력해주세요.');
      return false;
    }
    if (!isUsernameAvailableForCurrentInput) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('아이디 입력 후 [중복 확인] 버튼을 눌러 사용 가능 여부를 확인해주세요.');
      return false;
    }
    const trimmedName = regDisplayName.trim();
    if (!trimmedName) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('성명을 입력해주세요.');
      return false;
    }
    if (trimmedName.length > 80) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('성명은 80자 이하로 입력해주세요.');
      return false;
    }
    if (!trimmedRegNickname) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('별명을 입력해주세요.');
      return false;
    }
    if (trimmedRegNickname.length > 30) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('별명은 30자 이하로 입력해주세요.');
      return false;
    }
    if (nicknameCheckStatus === 'taken') {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('동일한 별명이 있습니다. 다른 별명을 입력해주세요.');
      return false;
    }
    if (!isNicknameAvailableForCurrentInput) {
      const nickAvailable = await handleCheckNickname(true);
      if (!nickAvailable) {
        soundEffects.playScorePoint();
        setErrorSource('native');
        setErrorMessage('동일한 별명이 있습니다. 다른 별명을 입력해주세요.');
        return false;
      }
    }
    if (!EMAIL_REGEX.test(normalizedRegEmail)) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('올바른 이메일 주소를 입력해주세요.');
      return false;
    }
    if (!isEmailVerifiedForCurrentInput) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('이메일 주소 입력 후 [인증] 버튼을 눌러 6자리 인증키 인증을 완료해주세요.');
      return false;
    }
    if (regPassword.length < 8) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('비밀번호는 8자 이상으로 입력해주세요.');
      return false;
    }
    if (regPassword !== regPasswordConfirm) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('비밀번호와 비밀번호 확인이 일치하지 않습니다.');
      return false;
    }
    if (regGender !== 'M' && regGender !== 'F') {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage('성별을 선택해주세요.');
      return false;
    }
    const birthDateCheck = validateBirthDate8(regBirthDate);
    if (!birthDateCheck.valid) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage(birthDateCheck.message);
      return false;
    }
    return true;
  };

  // Step 1 of Native Registration ('계정생성'): Validate all required inputs -> Open Consent Modal
  const handleOpenConsentModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const valid = await validateRegisterRequiredFields();
    if (!valid) return;

    soundEffects.playRacketHit();
    setConsentRegisterIntent('local');
    setShowConsentModal(true);
  };

  // Step 1 of Registration with Google ('Google 계정 등록하기'): Validate all mandatory fields first
  const handleStartRegisterWithGoogle = async (forceExternalBrowser = false) => {
    if (isSubmitting) return;
    const valid = await validateRegisterRequiredFields();
    if (!valid) return;

    if (!allConsentsChecked) {
      soundEffects.playRacketHit();
      setConsentRegisterIntent('google');
      setShowConsentModal(true);
      return;
    }

    await handleConfirmRegisterWithGoogle(forceExternalBrowser);
  };

  // Step 2A of Registration: Confirm Consent & Create Local Account
  const handleConfirmRegisterAfterConsent = async () => {
    if (isSubmitting || !allConsentsChecked || !emailVerificationToken) return;
    if (regGender !== 'M' && regGender !== 'F') return;
    const birthDateCheck = validateBirthDate8(regBirthDate);
    if (!birthDateCheck.valid) {
      soundEffects.playScorePoint();
      setConsentError(birthDateCheck.message);
      return;
    }

    setConsentError(null);
    setIsSubmitting(true);
    try {
      const cleanIntro = sanitizeMemberIntroFields({
        introMessage: regIntroText,
      });
      const result = await registerWithLocalAccount({
        username: trimmedRegUsername,
        displayName: regDisplayName.trim(),
        nickname: trimmedRegNickname,
        email: normalizedRegEmail,
        password: regPassword,
        gender: regGender,
        ageGroup: birthDateCheck.ageGroup,
        birthDate: birthDateCheck.birthDate,
        birthYear: birthDateCheck.birthYear,
        introMessage: cleanIntro.introMessage,
        verificationToken: emailVerificationToken,
        termsAgreed: agreeTerms,
        privacyAgreed: agreePrivacy,
        termsVersion: TERMS_VERSION,
        profileImage: regProfileImage,
      });
      if (result.pendingApproval || (result.success && result.user)) {
        soundEffects.playWhistle();
        setShowConsentModal(false);
        if (!result.pendingApproval && result.user) {
          onAuthChange(result.user);
        }
        setRegistrationDoneDialog({
          title: '등록되었습니다.',
          subtitle: result.pendingApproval ? '관리자의 승인후 이용 가능 합니다.' : undefined,
          closeToMain: true,
        });
      } else {
        soundEffects.playScorePoint();
        setConsentError(result.message || '회원가입 처리에 실패했습니다.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Step 2B of Registration: Authenticate Google account & Register Member with Google Linked
  const handleConfirmRegisterWithGoogle = async (forceExternalBrowser = false) => {
    if (isSubmitting || !allConsentsChecked || !emailVerificationToken) return;
    if (regGender !== 'M' && regGender !== 'F') return;
    const birthDateCheck = validateBirthDate8(regBirthDate);
    if (!birthDateCheck.valid) {
      soundEffects.playScorePoint();
      if (showConsentModal) {
        setConsentError(birthDateCheck.message);
      } else {
        setErrorSource('native');
        setErrorMessage(birthDateCheck.message);
      }
      return;
    }

    setErrorMessage(null);
    setErrorSource(null);
    setConsentError(null);
    setApkWaitingInfo(null);
    setIsSubmitting(true);
    try {
      const googleAuth = await authenticateGoogleForLink({
        forceExternalBrowser,
        onWaitingExternalBrowser: (info) => {
          setShowConsentModal(false);
          setApkWaitingInfo(info);
        },
      });
      if (!googleAuth.success || !googleAuth.firebaseIdToken) {
        if (!googleAuth.cancelled) {
          soundEffects.playScorePoint();
          setShowConsentModal(false);
          setErrorSource('google');
          setErrorMessage(googleAuth.message || 'Google 계정 인증에 실패했습니다.');
        }
        return;
      }

      const cleanIntro = sanitizeMemberIntroFields({
        introMessage: regIntroText,
      });
      const result = await registerWithLocalAccount({
        username: trimmedRegUsername,
        displayName: regDisplayName.trim(),
        nickname: trimmedRegNickname,
        email: normalizedRegEmail,
        password: regPassword,
        gender: regGender,
        ageGroup: birthDateCheck.ageGroup,
        birthDate: birthDateCheck.birthDate,
        birthYear: birthDateCheck.birthYear,
        introMessage: cleanIntro.introMessage,
        verificationToken: emailVerificationToken,
        termsAgreed: agreeTerms,
        privacyAgreed: agreePrivacy,
        termsVersion: TERMS_VERSION,
        profileImage: regProfileImage,
        googleIdToken: googleAuth.firebaseIdToken,
      });

      if (result.pendingApproval || (result.success && result.user)) {
        soundEffects.playWhistle();
        setShowConsentModal(false);
        if (!result.pendingApproval && result.user) {
          onAuthChange(result.user);
        }
        setRegistrationDoneDialog({
          title: '등록되었습니다.',
          subtitle: result.pendingApproval ? '관리자의 승인후 이용 가능 합니다.' : undefined,
          closeToMain: true,
        });
      } else {
        soundEffects.playScorePoint();
        const msg = result.message || 'Google 계정 등록 회원가입에 실패했습니다.';
        if (showConsentModal) {
          setConsentError(msg);
        } else {
          setErrorSource('native');
          setErrorMessage(msg);
        }
      }
    } finally {
      setApkWaitingInfo(null);
      setIsSubmitting(false);
    }
  };

  const handleToggleAllConsents = (checked: boolean) => {
    soundEffects.playRacketHit();
    setAgreeTerms(checked);
    setAgreePrivacy(checked);
    if (checked) setConsentError(null);
  };

  const handleSelectRegisterPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMessage(null);
    setErrorSource(null);
    try {
      const dataUrl = await resizeProfileImageFile(file);
      soundEffects.playRacketHit();
      setRegProfileImage(dataUrl);
    } catch (err) {
      soundEffects.playScorePoint();
      setErrorSource('native');
      setErrorMessage(err instanceof Error ? err.message : '프로필 이미지를 불러오지 못했습니다.');
    }
  };

  const handleUpdateProfilePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isUpdatingProfile) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setIsUpdatingProfile(true);
    try {
      const dataUrl = await resizeProfileImageFile(file);
      const res = await updateAccountProfile({ profileImage: dataUrl });
      if (res.success && res.user) {
        soundEffects.playWhistle();
        onAuthChange(res.user);
        setSuccessMessage('프로필 사진이 변경되었습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '프로필 이미지 저장에 실패했습니다.');
      }
    } catch (err) {
      soundEffects.playScorePoint();
      setErrorMessage(err instanceof Error ? err.message : '프로필 이미지를 불러오지 못했습니다.');
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const handleRemoveProfilePhoto = async () => {
    if (isUpdatingProfile) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setIsUpdatingProfile(true);
    try {
      const res = await updateAccountProfile({ profileImage: null });
      if (res.success && res.user) {
        soundEffects.playRacketHit();
        onAuthChange(res.user);
        setSuccessMessage('기본 프로필 이미지로 변경되었습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '프로필 이미지 삭제에 실패했습니다.');
      }
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  // 성명은 프로필 페이지에서 변경 불가; 별명은 중복 확인 후 변경 가능
  const trimmedEditProfileNickname = editProfileNickname.trim();
  const isProfileNicknameAvailableForCurrentInput = Boolean(
    trimmedEditProfileNickname &&
      profileNicknameCheckStatus === 'available' &&
      checkedProfileNickname === trimmedEditProfileNickname.toLowerCase()
  );

  const handleOpenProfileNicknameEdit = () => {
    if (!authUser) return;
    soundEffects.playRacketHit();
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setIsEditingMemberInfo(false);
    const currentNick = authUser.nickname || '';
    setEditProfileNickname(currentNick);
    setCheckedProfileNickname(null);
    setProfileNicknameCheckStatus(currentNick ? 'same' : 'idle');
    setProfileNicknameCheckFeedback(currentNick ? '현재 사용 중인 별명입니다.' : null);
    setIsEditingNickname(true);
  };

  const handleProfileNicknameChange = (value: string) => {
    setEditProfileNickname(value);
    const trimmed = value.trim();
    const currentNick = (authUser?.nickname || '').trim();
    if (!trimmed) {
      profileNicknameCheckSeqRef.current += 1;
      setIsCheckingProfileNickname(false);
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('idle');
      setProfileNicknameCheckFeedback(null);
      return;
    }
    if (currentNick && trimmed === currentNick) {
      profileNicknameCheckSeqRef.current += 1;
      setIsCheckingProfileNickname(false);
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('same');
      setProfileNicknameCheckFeedback('현재 사용 중인 별명입니다.');
      return;
    }
    if (checkedProfileNickname !== trimmed.toLowerCase()) {
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('idle');
      setProfileNicknameCheckFeedback(null);
    }
  };

  const handleCheckProfileNickname = async (silentOnSuccess = false): Promise<boolean> => {
    if (!authUser) return false;
    const candidate = editProfileNickname.trim();
    if (!candidate) {
      if (!silentOnSuccess) soundEffects.playScorePoint();
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('invalid');
      setProfileNicknameCheckFeedback('변경하실 별명을 입력해주세요.');
      return false;
    }
    if (candidate.length > 30) {
      if (!silentOnSuccess) soundEffects.playScorePoint();
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('invalid');
      setProfileNicknameCheckFeedback('별명은 30자 이하로 입력해주세요.');
      return false;
    }
    if (/[\x00-\x1F\x7F]/.test(candidate)) {
      if (!silentOnSuccess) soundEffects.playScorePoint();
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('invalid');
      setProfileNicknameCheckFeedback('별명에 사용할 수 없는 문자가 포함되어 있습니다.');
      return false;
    }
    if (authUser.nickname && candidate === authUser.nickname.trim()) {
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus('same');
      setProfileNicknameCheckFeedback('현재 사용 중인 별명입니다.');
      return false;
    }

    const seq = ++profileNicknameCheckSeqRef.current;
    setIsCheckingProfileNickname(true);
    try {
      const res = await checkNicknameAvailability(candidate);
      if (seq !== profileNicknameCheckSeqRef.current) return false;
      if (res.success && res.available) {
        if (!silentOnSuccess) soundEffects.playWhistle();
        setCheckedProfileNickname(candidate.toLowerCase());
        setProfileNicknameCheckStatus('available');
        setProfileNicknameCheckFeedback(res.message || '사용 가능한 별명입니다.');
        return true;
      }
      if (!silentOnSuccess) soundEffects.playScorePoint();
      setCheckedProfileNickname(null);
      setProfileNicknameCheckStatus(res.success ? 'taken' : 'invalid');
      setProfileNicknameCheckFeedback(res.message || '동일한 별명이 있습니다.');
      return false;
    } finally {
      if (seq === profileNicknameCheckSeqRef.current) {
        setIsCheckingProfileNickname(false);
      }
    }
  };

  const handleRequestMemberInfoEdit = () => {
    if (!authUser) return;
    soundEffects.playRacketHit();
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setMemberInfoVerifyError(null);

    if (isMemberInfoUnlocked) {
      if (isLocalUser) {
        setIsEditingNickname(false);
        setEditProfileGender(authUser.gender === 'F' ? 'F' : 'M');
        setEditProfileBirthDate(authUser.birthDate || '');
        setEditProfileAgeGroup(
          AGE_GROUPS.includes(authUser.ageGroup as MemberAgeGroup)
            ? (authUser.ageGroup as MemberAgeGroup)
            : '30대'
        );
        setEditProfileIntroText(composeMemberIntroText(authUser));
        setIsEditingMemberInfo(true);
      } else {
        handleOpenProfileNicknameEdit();
      }
      return;
    }

    setMemberInfoVerifyPassword('');
    setShowMemberInfoVerifyPassword(false);
    setShowMemberInfoPasswordPrompt(true);
  };

  const handleSubmitMemberInfoPasswordVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || isVerifyingMemberInfoPassword) return;
    setMemberInfoVerifyError(null);

    if (!memberInfoVerifyPassword) {
      soundEffects.playScorePoint();
      setMemberInfoVerifyError('비밀번호를 입력해주세요.');
      return;
    }

    setIsVerifyingMemberInfoPassword(true);
    try {
      const res = await verifyNativeAccountPassword(memberInfoVerifyPassword);
      if (res.success && res.reauthToken) {
        soundEffects.playWhistle();
        setMemberInfoReauthToken(res.reauthToken);
        setMemberInfoVerifyPassword('');
        setShowMemberInfoVerifyPassword(false);
        setMemberInfoVerifyError(null);
        setShowMemberInfoPasswordPrompt(false);
        setIsMemberInfoUnlocked(true);
        setIsEditingNickname(false);
        setEditProfileGender(authUser.gender === 'F' ? 'F' : 'M');
        setEditProfileBirthDate(authUser.birthDate || '');
        setEditProfileAgeGroup(
          AGE_GROUPS.includes(authUser.ageGroup as MemberAgeGroup)
            ? (authUser.ageGroup as MemberAgeGroup)
            : '30대'
        );
        setEditProfileIntroText(composeMemberIntroText(authUser));
        setIsEditingMemberInfo(true);
      } else {
        soundEffects.playScorePoint();
        setMemberInfoVerifyError(res.message || '비밀번호가 일치하지 않습니다.');
      }
    } finally {
      setIsVerifyingMemberInfoPassword(false);
    }
  };

  const handleReauthGoogleForMemberInfo = async () => {
    if (!authUser || isVerifyingMemberInfoPassword) return;
    setMemberInfoVerifyError(null);
    setIsVerifyingMemberInfoPassword(true);
    try {
      const res = await reauthenticateGoogleAccount();
      if (res.success) {
        soundEffects.playWhistle();
        setShowMemberInfoPasswordPrompt(false);
        setIsMemberInfoUnlocked(true);
        handleOpenProfileNicknameEdit();
      } else if (!res.cancelled) {
        soundEffects.playScorePoint();
        setMemberInfoVerifyError(res.message || 'Google 계정 본인 확인에 실패했습니다.');
      }
    } finally {
      setIsVerifyingMemberInfoPassword(false);
    }
  };

  const handleSaveProfileNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || isUpdatingProfile || isCheckingProfileNickname) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);

    const candidate = editProfileNickname.trim();
    if (!candidate) {
      soundEffects.playScorePoint();
      setProfileNicknameCheckStatus('invalid');
      setProfileNicknameCheckFeedback('변경하실 별명을 입력해주세요.');
      return;
    }
    if (authUser.nickname && candidate === authUser.nickname.trim()) {
      soundEffects.playScorePoint();
      setProfileNicknameCheckStatus('same');
      setProfileNicknameCheckFeedback('현재 사용 중인 별명과 동일합니다. 새 별명을 입력해주세요.');
      return;
    }
    if (profileNicknameCheckStatus === 'taken') {
      soundEffects.playScorePoint();
      setErrorMessage('동일한 별명이 있습니다. 다른 별명을 입력해주세요.');
      return;
    }
    if (!isProfileNicknameAvailableForCurrentInput) {
      const ok = await handleCheckProfileNickname(true);
      if (!ok) {
        soundEffects.playScorePoint();
        return;
      }
    }

    setIsUpdatingProfile(true);
    try {
      const res = await updateAccountProfile({
        nickname: candidate,
        reauthToken: memberInfoReauthToken || undefined,
      });
      if (res.success && res.user) {
        soundEffects.playWhistle();
        onAuthChange(res.user);
        setIsEditingNickname(false);
        setCheckedProfileNickname(null);
        setProfileNicknameCheckStatus('idle');
        setProfileNicknameCheckFeedback(null);
        setSuccessMessage('별명이 변경되었습니다.');
      } else if (res.requiresReauth) {
        soundEffects.playScorePoint();
        lockMemberInfoSection();
        setMemberInfoVerifyError(
          res.message || '본인 확인 시간이 만료되었습니다. 비밀번호를 다시 입력해주세요.'
        );
        setShowMemberInfoPasswordPrompt(true);
      } else {
        soundEffects.playScorePoint();
        const msg = res.message || '별명 저장에 실패했습니다.';
        if (msg.includes('동일한 별명')) {
          setCheckedProfileNickname(null);
          setProfileNicknameCheckStatus('taken');
          setProfileNicknameCheckFeedback(msg);
        }
        setErrorMessage(msg);
      }
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const handleSaveProfileMemberInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || isUpdatingProfile) return;
    const birthDateCheck = validateBirthDate8(editProfileBirthDate);
    if (!birthDateCheck.valid) {
      soundEffects.playScorePoint();
      setErrorMessage(birthDateCheck.message);
      return;
    }
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setIsUpdatingProfile(true);
    try {
      const cleanIntro = sanitizeMemberIntroFields({
        introMessage: editProfileIntroText,
      });
      const res = await updateAccountProfile({
        gender: editProfileGender,
        birthDate: birthDateCheck.birthDate,
        birthYear: birthDateCheck.birthYear,
        ageGroup: editProfileAgeGroup,
        introRegion: '',
        introClub: '',
        introJoinSource: '',
        introMessage: cleanIntro.introMessage ?? '',
        reauthToken: memberInfoReauthToken || undefined,
      });
      if (res.success && res.user) {
        soundEffects.playWhistle();
        onAuthChange(res.user);
        setIsEditingMemberInfo(false);
        setSuccessMessage('회원 정보가 수정되었습니다.');
      } else if (res.requiresReauth) {
        soundEffects.playScorePoint();
        lockMemberInfoSection();
        setMemberInfoVerifyError(
          res.message || '본인 확인 시간이 만료되었습니다. 비밀번호를 다시 입력해주세요.'
        );
        setShowMemberInfoPasswordPrompt(true);
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '회원 정보 저장에 실패했습니다.');
      }
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const handleSaveProfileIntro = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || isUpdatingProfile) return;
    setErrorMessage(null);
    setErrorSource(null);
    setSuccessMessage(null);
    setIsUpdatingProfile(true);
    try {
      const cleanIntro = sanitizeMemberIntroFields({
        introMessage: editProfileIntroText,
      });
      const res = await updateAccountProfile({
        introRegion: '',
        introClub: '',
        introJoinSource: '',
        introMessage: cleanIntro.introMessage ?? '',
      });
      if (res.success && res.user) {
        soundEffects.playWhistle();
        onAuthChange(res.user);
        setEditProfileIntroText(composeMemberIntroText(res.user));
        setIsEditingProfileIntro(false);
        setSuccessMessage('소개 내용이 수정 되었습니다.');
      } else {
        soundEffects.playScorePoint();
        setErrorMessage(res.message || '소개 저장에 실패했습니다.');
      }
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const closeProfileOptionSheet = () => {
    setShowProfileOptionSheet(false);
    setProfileOptionSheetView('main');
    setOptionSheetDragOffsetY(0);
    lockMemberInfoSection();
    setIsEditingProfileIntro(false);
  };

  const handleOptionSheetTouchStart = (e: React.TouchEvent) => {
    optionSheetTouchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleOptionSheetTouchMove = (e: React.TouchEvent) => {
    if (optionSheetTouchStartYRef.current === null) return;
    const currentY = e.touches[0]?.clientY ?? optionSheetTouchStartYRef.current;
    const delta = currentY - optionSheetTouchStartYRef.current;
    if (delta > 0) {
      setOptionSheetDragOffsetY(Math.min(delta, 220));
    }
  };

  const handleOptionSheetTouchEnd = () => {
    if (optionSheetDragOffsetY > 75) {
      closeProfileOptionSheet();
    }
    optionSheetTouchStartYRef.current = null;
    setOptionSheetDragOffsetY(0);
  };

  const handleLogout = async () => {
    if (isSubmitting) return;
    soundEffects.playRacketHit();
    setIsSubmitting(true);
    try {
      if (onLogout) {
        await onLogout();
      } else {
        clearAuthSession();
        onAuthChange(null);
      }
      closeProfileOptionSheet();
      setMode('login');
      setSuccessMessage('로그아웃 되었습니다');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 pt-safe pb-safe px-safe bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-y-auto flex flex-col animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label="로그인"
    >
      {/* Top Bar */}
      <div className="w-full max-w-md mx-auto px-4 pt-3 pb-1 flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={handleBackAction}
          aria-label="뒤로 가기"
          className="w-11 h-11 -ml-2 rounded-full flex items-center justify-center text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-95 transition-all cursor-pointer"
        >
          <ArrowLeft className="w-6 h-6 stroke-[2]" />
        </button>
        <div className="w-11 h-11" aria-hidden="true" />
      </div>

      {/* Main Centered Container */}
      <div className="flex-1 w-full max-w-[420px] mx-auto px-5 pb-8 flex flex-col">
        {/* Brand Logo (hidden on logged-in member profile view) */}
        {mode !== 'profile' && (
          <div
            className={`${
              mode === 'register' || mode === 'recovery'
                ? 'pt-2 pb-5'
                : 'pt-6 sm:pt-10 pb-7 sm:pb-9'
            } flex flex-col items-center justify-center shrink-0`}
          >
            <div className="h-[74px] sm:h-[84px] flex items-center justify-center overflow-hidden">
              <img
                src="/assets/aistudio/MMM_main_LOGO_d6a85694.png"
                alt="MintonMatchMaker"
                referrerPolicy="no-referrer"
                className="w-[148px] sm:w-[168px] h-auto object-contain select-none"
              />
            </div>
          </div>
        )}

        {/* Inline Feedback Messages */}
        {errorMessage && !showProfileOptionSheet && (
          <div
            role="alert"
            className="mb-4 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[13px] font-medium flex flex-col gap-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{errorMessage}</span>
            </div>
            {errorSource === 'google' &&
              (mode === 'login' || mode === 'register' || mode === 'profile') &&
              !isSubmitting &&
              !isLinkingGoogle && (
              <button
                type="button"
                onClick={() => {
                  if (mode === 'register') {
                    void handleStartRegisterWithGoogle(true);
                  } else if (mode === 'profile') {
                    void handleLinkGoogleFromProfile(true);
                  } else {
                    void handleGoogleLogin(true);
                  }
                }}
                className="w-full h-9 px-3 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] text-white text-[12px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>
                  {mode === 'login'
                    ? '휴대폰 외부 브라우저(Chrome)로 Google 로그인'
                    : '휴대폰 외부 브라우저(Chrome)로 Google 계정 등록'}
                </span>
              </button>
            )}
          </div>
        )}

        {apkWaitingInfo && (
          <div
            role="status"
            className="mb-4 p-3.5 rounded-xl bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 text-slate-800 dark:text-slate-200 text-[13px] space-y-2.5"
          >
            <p className="font-semibold text-[#0064e0]">
              휴대폰 브라우저에서 Google 계정을 선택해주세요
            </p>
            <p className="text-[12px] text-slate-600 dark:text-slate-400 leading-relaxed">
              외부 브라우저에서 사용할 Google 계정을 선택하면 현재 앱 화면으로 자동 로그인됩니다.
            </p>
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => reopenApkExternalBrowserAuth(apkWaitingInfo.bridgeUrl)}
                className="flex-1 h-9 px-3 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] text-white text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Google 계정 선택창 다시 열기</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  cancelActiveApkExternalGoogleAuth();
                  setApkWaitingInfo(null);
                  setIsSubmitting(false);
                }}
                className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 text-[12px] font-semibold cursor-pointer"
              >
                취소
              </button>
            </div>
          </div>
        )}

        {successMessage && !showProfileOptionSheet && (
          <div
            role="status"
            className="mb-4 px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[13px] font-medium flex items-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        {/* MODE 1: LOGIN (Username/Password + Google) */}
        {mode === 'login' && (
          <>
            <div className="mb-5 text-center">
              <h1 className="text-[20px] font-bold text-slate-900 dark:text-slate-100">로그인</h1>
            </div>

            <form onSubmit={handleNativeLoginSubmit} className="w-full space-y-2.5">
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={loginUsername}
                  onChange={(e) => setLoginUsername(e.target.value)}
                  placeholder="아이디"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full h-[50px] pl-10 pr-11 rounded-[14px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none transition-colors"
                />
                {loginUsername && (
                  <button
                    type="button"
                    onClick={() => setLoginUsername('')}
                    aria-label="아이디 입력 지우기"
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-slate-400/85 hover:bg-slate-500 text-white flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <X className="w-3 h-3 stroke-[2.6]" />
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showLoginPassword ? 'text' : 'password'}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="비밀번호"
                  autoComplete="current-password"
                  className="w-full h-[50px] pl-10 pr-11 rounded-[14px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword((prev) => !prev)}
                  aria-label={showLoginPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {/* Auto-Login Checkbox & Find ID/Password Link Row */}
              <div className="flex items-center justify-between px-0.5 pt-1 pb-1.5">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none group">
                  <input
                    type="checkbox"
                    checked={autoLoginChecked}
                    onChange={(e) => {
                      const next = e.target.checked;
                      soundEffects.playRacketHit();
                      setAutoLoginChecked(next);
                      setAutoLoginPreference(next);
                    }}
                    className="sr-only"
                  />
                  <span
                    className={`w-[19px] h-[19px] rounded-[5px] border flex items-center justify-center transition-colors ${
                      autoLoginChecked
                        ? 'bg-[#0064e0] border-[#0064e0] text-white'
                        : 'bg-white dark:bg-slate-950 border-slate-400/80 text-slate-300 group-hover:border-slate-500'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 stroke-[2.7]" />
                  </span>
                  <span className="text-[13.5px] font-medium text-slate-700 dark:text-slate-300 group-hover:text-slate-900 dark:group-hover:text-white">
                    자동 로그인
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => openRecoveryMode('find-id')}
                  className="text-[13.5px] font-medium text-slate-600 dark:text-slate-400 hover:text-[#0064e0] transition-colors cursor-pointer"
                >
                  아이디·비밀번호 찾기
                </button>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full h-[50px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] active:scale-[0.99] disabled:opacity-60 text-white text-[15px] font-semibold shadow-sm transition-all cursor-pointer"
              >
                {isSubmitting ? '로그인 확인 중...' : '로그인'}
              </button>
            </form>

            {/* Divider */}
            <div className="flex items-center gap-3 my-5">
              <div className="flex-1 h-px bg-slate-200" />
              <span className="text-[12px] font-medium text-slate-400">또는</span>
              <div className="flex-1 h-px bg-slate-200" />
            </div>

            <div className="w-full space-y-2.5">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleGoogleLogin(false)}
                className="w-full h-[48px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60 text-slate-800 dark:text-slate-200 text-[14px] font-semibold flex items-center justify-center gap-2.5 shadow-xs transition-all cursor-pointer"
              >
                <GoogleGIcon className="w-[18px] h-[18px]" />
                <span>{isSubmitting ? 'Google 계정 확인 중...' : 'Google 계정으로 간편 로그인'}</span>
              </button>

              <p className="text-center text-[11px] text-slate-400">
                Google 간편 로그인 시 사용할 계정을 직접 선택할 수 있습니다.
              </p>
            </div>

            {/* Bottom-pinned Secondary CTA */}
            <div className="mt-auto pt-10 pb-2">
              <button
                type="button"
                onClick={() => switchMode('register')}
                className="w-full h-[46px] rounded-full border border-[#0064e0] bg-white dark:bg-slate-950 hover:bg-[#0064e0]/5 active:scale-[0.99] text-[#0064e0] text-[15px] font-semibold transition-all cursor-pointer"
              >
                새 계정 만들기
              </button>
            </div>
          </>
        )}

        {/* MODE 2: NATIVE APP SIGNUP + 6-DIGIT EMAIL VERIFICATION + CONSENT TERMS */}
        {mode === 'register' && (
          <>
            <div className="mb-4 text-center">
              <h1 className="text-[19px] font-bold text-slate-900 dark:text-slate-100">새 계정 만들기</h1>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-1">
                필수 회원 정보를 입력하고 이메일 인증을 완료해주세요
              </p>
            </div>

            {/* Optional Profile Photo */}
            <div className="mb-4 flex flex-col items-center">
              <input
                ref={regFileInputRef}
                type="file"
                accept="image/*"
                onChange={handleSelectRegisterPhoto}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => regFileInputRef.current?.click()}
                className="relative w-16 h-16 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:border-[#0064e0] flex items-center justify-center overflow-hidden transition-colors cursor-pointer group"
                aria-label="프로필 사진 선택"
              >
                {regProfileImage ? (
                  <img
                    src={regProfileImage}
                    alt="프로필 미리보기"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Camera className="w-5 h-5 text-slate-400 group-hover:text-[#0064e0] transition-colors" />
                )}
              </button>
              <div className="mt-1.5 flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => regFileInputRef.current?.click()}
                  className="text-[12px] font-semibold text-[#0064e0] hover:underline cursor-pointer"
                >
                  {regProfileImage ? '프로필 사진 변경' : '프로필 사진 추가 (선택)'}
                </button>
                {regProfileImage && (
                  <button
                    type="button"
                    onClick={() => setRegProfileImage(undefined)}
                    className="text-[12px] font-medium text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    삭제
                  </button>
                )}
              </div>
            </div>

            <form onSubmit={handleOpenConsentModal} className="w-full space-y-3.5" noValidate>
              {/* 1. 아이디 + 중복 확인 (필수) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] font-bold text-slate-700 dark:text-slate-300">
                    아이디 <span className="text-rose-500">*</span>
                  </label>
                  {isUsernameAvailableForCurrentInput && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      사용 가능
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      required
                      maxLength={20}
                      value={regUsername}
                      onChange={(e) => handleUsernameChange(e.target.value)}
                      placeholder="영문·숫자 4~20자"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      className={`w-full h-[46px] pl-10 pr-3 rounded-[12px] border text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#86909c] focus:outline-none transition-colors ${
                        isUsernameAvailableForCurrentInput
                          ? 'border-emerald-400 bg-emerald-50/40'
                          : usernameCheckStatus === 'taken' || usernameCheckStatus === 'invalid'
                          ? 'border-rose-400 bg-white dark:bg-slate-950 focus:border-rose-500'
                          : 'border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25'
                      }`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isCheckingUsername || !regUsername.trim()}
                    onClick={() => void handleCheckUsername()}
                    className="h-[46px] px-3.5 rounded-[12px] bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 disabled:text-slate-500 text-white text-[13px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    {isCheckingUsername ? '확인 중...' : '중복 확인'}
                  </button>
                </div>
                {usernameCheckFeedback ? (
                  <p
                    className={`mt-1 text-[11.5px] font-medium ${
                      isUsernameAvailableForCurrentInput ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    {usernameCheckFeedback}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-slate-400">
                    로그인 시 사용할 아이디입니다. (영문·숫자 시작 4~20자, _·- 가능)
                  </p>
                )}
              </div>

              {/* 2. 성명 (필수) */}
              <div>
                <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  성명 <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={regDisplayName}
                    onChange={(e) => setRegDisplayName(e.target.value)}
                    placeholder="성명을 입력해주세요"
                    autoComplete="name"
                    className="w-full h-[46px] pl-10 pr-4 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#86909c] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none transition-colors"
                  />
                </div>
              </div>

              {/* 2-B. 별명 (필수 + DB 실시간 중복 조회) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] font-bold text-slate-700 dark:text-slate-300">
                    별명 <span className="text-rose-500">*</span>
                  </label>
                  {isNicknameAvailableForCurrentInput && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      사용 가능
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      required
                      maxLength={30}
                      value={regNickname}
                      onChange={(e) => handleNicknameChange(e.target.value)}
                      onBlur={() => {
                        if (regNickname.trim() && !isNicknameAvailableForCurrentInput && !isCheckingNickname) {
                          void handleCheckNickname(true);
                        }
                      }}
                      placeholder="별명을 입력해주세요 (최대 30자)"
                      autoComplete="nickname"
                      className={`w-full h-[46px] pl-10 pr-3 rounded-[12px] border text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#86909c] focus:outline-none transition-colors ${
                        isNicknameAvailableForCurrentInput
                          ? 'border-emerald-400 bg-emerald-50/40'
                          : nicknameCheckStatus === 'taken' || nicknameCheckStatus === 'invalid'
                          ? 'border-rose-400 bg-rose-50/30 focus:border-rose-500'
                          : 'border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25'
                      }`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isCheckingNickname || !regNickname.trim()}
                    onClick={() => void handleCheckNickname(false)}
                    className="h-[46px] px-3.5 rounded-[12px] bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 disabled:text-slate-500 text-white text-[13px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    {isCheckingNickname ? '확인 중...' : '중복 확인'}
                  </button>
                </div>
                {nicknameCheckFeedback ? (
                  <p
                    role={nicknameCheckStatus === 'taken' || nicknameCheckStatus === 'invalid' ? 'alert' : undefined}
                    className={`mt-1 text-[11.5px] font-semibold ${
                      isNicknameAvailableForCurrentInput ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    {nicknameCheckFeedback}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-slate-400">
                    등록된 회원과 중복되지 않는 별명을 입력해주세요. (가입 후 프로필에서 변경 가능)
                  </p>
                )}
              </div>

              {/* 2. 이메일 주소 + 인증 버튼 (필수) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] font-bold text-slate-700 dark:text-slate-300">
                    이메일 주소 <span className="text-rose-500">*</span>
                  </label>
                  {isEmailVerifiedForCurrentInput && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      이메일 인증 완료
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="email"
                      required
                      maxLength={254}
                      value={regEmail}
                      onChange={(e) => handleEmailChange(e.target.value)}
                      placeholder="example@email.com"
                      autoComplete="email"
                      className={`w-full h-[46px] pl-10 pr-3 rounded-[12px] border text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#86909c] focus:outline-none transition-colors ${
                        isEmailVerifiedForCurrentInput
                          ? 'border-emerald-400 bg-emerald-50/40'
                          : 'border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25'
                      }`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isSendingCode || resendCooldownLeftSec > 0 || !regEmail.trim()}
                    onClick={() => void handleSendVerificationCode()}
                    className="h-[46px] px-3.5 rounded-[12px] bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 disabled:text-slate-500 text-white text-[13px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    {isSendingCode
                      ? '발송 중...'
                      : resendCooldownLeftSec > 0
                      ? `재전송(${resendCooldownLeftSec}s)`
                      : isCodeSentForCurrentInput
                      ? '재전송'
                      : '인증'}
                  </button>
                </div>

                {/* 6-Digit Verification Code Input */}
                {isCodeSentForCurrentInput && !isEmailVerifiedForCurrentInput && (
                  <div className="mt-2 p-3 rounded-[12px] bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="font-semibold text-slate-600 dark:text-slate-400">
                        메일로 발송된 6자리 인증키 입력
                      </span>
                      <span
                        className={`font-mono font-bold ${
                          codeExpiresLeftSec <= 30 ? 'text-rose-600' : 'text-[#0064e0]'
                        }`}
                      >
                        {codeExpiresLeftSec > 0
                          ? `남은시간 ${formatCountdown(codeExpiresLeftSec)}`
                          : '인증시간 만료'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        maxLength={6}
                        value={regEmailCode}
                        onChange={(e) =>
                          setRegEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        placeholder="6자리 숫자 입력"
                        className="flex-1 h-[42px] px-3.5 rounded-[10px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[15px] font-mono tracking-[0.25em] text-slate-900 dark:text-slate-100 placeholder:tracking-normal placeholder:font-sans placeholder:text-[13px] placeholder:text-[#86909c] focus:border-[#0064e0] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={
                          isVerifyingCode ||
                          regEmailCode.length !== 6 ||
                          codeExpiresLeftSec === 0
                        }
                        onClick={() => void handleVerifyEmailCode()}
                        className="h-[42px] px-3.5 rounded-[10px] bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 text-white text-[13px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                      >
                        {isVerifyingCode ? '확인 중...' : '인증 확인'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 3. 비밀번호 & 확인 (필수) */}
              <div className="grid grid-cols-1 gap-2.5">
                <div>
                  <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                    비밀번호 <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showRegPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      maxLength={128}
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      placeholder="비밀번호 (8자 이상)"
                      autoComplete="new-password"
                      className="w-full h-[46px] pl-10 pr-11 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#86909c] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPassword((prev) => !prev)}
                      aria-label={showRegPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showRegPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <input
                    type={showRegPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    maxLength={128}
                    value={regPasswordConfirm}
                    onChange={(e) => setRegPasswordConfirm(e.target.value)}
                    placeholder="비밀번호 확인"
                    autoComplete="new-password"
                    className={`w-full h-[46px] px-4 rounded-[12px] border bg-white dark:bg-slate-950 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#86909c] focus:outline-none transition-colors ${
                      regPasswordConfirm && regPassword !== regPasswordConfirm
                        ? 'border-rose-400 focus:border-rose-500'
                        : 'border-[#cbd2d9] dark:border-slate-700 focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25'
                    }`}
                  />
                  {regPasswordConfirm && regPassword !== regPasswordConfirm && (
                    <p className="mt-1 text-[11.5px] text-rose-600 font-medium">
                      비밀번호가 일치하지 않습니다.
                    </p>
                  )}
                </div>
              </div>

              {/* 4. 성별 (필수) */}
              <div>
                <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  성별 <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setRegGender('M');
                    }}
                    className={`h-[44px] rounded-[12px] border text-[14px] font-bold transition-all cursor-pointer ${
                      regGender === 'M'
                        ? 'border-[#0064e0] bg-[#0064e0]/10 text-[#0064e0]'
                        : 'border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    남성
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setRegGender('F');
                    }}
                    className={`h-[44px] rounded-[12px] border text-[14px] font-bold transition-all cursor-pointer ${
                      regGender === 'F'
                        ? 'border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-600'
                        : 'border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    여성
                  </button>
                </div>
              </div>

              {/* 5. 생년월일 8자리 (필수) */}
              <div>
                <label
                  htmlFor="reg-birth-date-input"
                  className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  생년월일 <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    id="reg-birth-date-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="bday"
                    maxLength={8}
                    required
                    value={regBirthDate}
                    onChange={(e) => handleBirthDateChange(e.target.value)}
                    placeholder="예: 19900515 (8자리 숫자)"
                    className={`w-full h-[46px] pl-3.5 pr-14 rounded-[12px] border bg-white dark:bg-slate-950 text-[14px] font-mono tracking-wider text-slate-900 dark:text-slate-100 placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none focus:ring-1 transition-colors ${
                      regBirthDateValidation
                        ? regBirthDateValidation.valid
                          ? 'border-emerald-500 focus:border-emerald-600 focus:ring-emerald-500/25'
                          : 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/25'
                        : 'border-[#cbd2d9] dark:border-slate-700 focus:border-[#0064e0] focus:ring-[#0064e0]/25'
                    }`}
                  />
                  <span
                    className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold tabular-nums ${
                      regBirthDateValidation
                        ? regBirthDateValidation.valid
                          ? 'text-emerald-600'
                          : 'text-rose-500'
                        : 'text-slate-400'
                    }`}
                  >
                    {regBirthDate.length}/8
                  </span>
                </div>
                {regBirthDateValidation ? (
                  regBirthDateValidation.valid ? (
                    <p className="mt-1 text-[11.5px] font-medium text-emerald-600 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {formatBirthDateDisplay(regBirthDateValidation.birthDate, undefined, {
                          style: 'korean',
                        })}
                      </span>
                    </p>
                  ) : (
                    <p className="mt-1 text-[11.5px] font-medium text-rose-600 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{regBirthDateValidation.message}</span>
                    </p>
                  )
                ) : (
                  <p className="mt-1 text-[11.5px] text-slate-400">
                    숫자 8자리로 입력해주세요 (예: 1990년 5월 15일 → 19900515)
                  </p>
                )}
              </div>

              {/* 5-2. 소개 (선택) */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="reg-intro-text-input"
                    className="flex items-center gap-1.5 text-[12px] font-bold text-slate-700 dark:text-slate-300"
                  >
                    <NotebookText className="w-3.5 h-3.5 text-[#0064e0] dark:text-sky-400 shrink-0" />
                    <span>소개</span>
                    <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                      (선택)
                    </span>
                  </label>
                  <span className="text-[10.5px] tabular-nums text-slate-400 dark:text-slate-500">
                    {regIntroText.length}/{MEMBER_INTRO_LIMITS.introMessage}
                  </span>
                </div>
                <textarea
                  id="reg-intro-text-input"
                  rows={4}
                  maxLength={MEMBER_INTRO_LIMITS.introMessage}
                  value={regIntroText}
                  onChange={(e) => setRegIntroText(e.target.value)}
                  placeholder={MEMBER_INTRO_PLACEHOLDER}
                  className="w-full px-3.5 py-2.5 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-900 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/30 transition-colors resize-none leading-relaxed"
                />
              </div>

              {/* 6. 약관 동의 (필수) */}
              <div className="pt-1 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] font-bold text-slate-700 dark:text-slate-300">
                    약관 동의 <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                    {TERMS_VERSION} · 시행일 {TERMS_EFFECTIVE_DATE}
                  </span>
                </div>

                <div className="rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden">
                  {/* Master Checkbox */}
                  <label className="flex items-center gap-2.5 px-3.5 py-3 bg-[#0064e0]/6 dark:bg-sky-500/15 border-b border-slate-200 dark:border-slate-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allConsentsChecked}
                      onChange={(e) => handleToggleAllConsents(e.target.checked)}
                      className="w-4 h-4 accent-[#0064e0] rounded cursor-pointer"
                    />
                    <span className="text-[13.5px] font-extrabold text-slate-900 dark:text-slate-100">
                      필수 약관에 모두 동의합니다
                    </span>
                  </label>

                  {/* Terms of Service */}
                  <div className="border-b border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                      <label className="flex items-center gap-2.5 cursor-pointer flex-1 select-none">
                        <input
                          type="checkbox"
                          checked={agreeTerms}
                          onChange={(e) => {
                            soundEffects.playRacketHit();
                            setAgreeTerms(e.target.checked);
                            if (e.target.checked) setConsentError(null);
                          }}
                          className="w-4 h-4 accent-[#0064e0] rounded cursor-pointer"
                        />
                        <span className="text-[12.5px] font-bold text-slate-800 dark:text-slate-200">
                          <span className="text-[#0064e0] dark:text-sky-400">[필수]</span> 서비스 이용약관 동의
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setExpandTermsDetail((prev) => !prev)}
                        aria-label="서비스 이용약관 상세 보기"
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {expandTermsDetail ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    {expandTermsDetail && (
                      <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 max-h-[160px] overflow-y-auto text-[11.5px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-2">
                        {SERVICE_TERMS_SECTIONS.map((section) => (
                          <div key={section.title}>
                            <p className="font-bold text-slate-700 dark:text-slate-300">
                              {section.title}
                            </p>
                            <p>{section.body}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Privacy Policy */}
                  <div>
                    <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                      <label className="flex items-center gap-2.5 cursor-pointer flex-1 select-none">
                        <input
                          type="checkbox"
                          checked={agreePrivacy}
                          onChange={(e) => {
                            soundEffects.playRacketHit();
                            setAgreePrivacy(e.target.checked);
                            if (e.target.checked) setConsentError(null);
                          }}
                          className="w-4 h-4 accent-[#0064e0] rounded cursor-pointer"
                        />
                        <span className="text-[12.5px] font-bold text-slate-800 dark:text-slate-200">
                          <span className="text-[#0064e0] dark:text-sky-400">[필수]</span> 개인정보 수집 및 이용 동의
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setExpandPrivacyDetail((prev) => !prev)}
                        aria-label="개인정보 수집 및 이용 상세 보기"
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {expandPrivacyDetail ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    {expandPrivacyDetail && (
                      <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 max-h-[160px] overflow-y-auto text-[11.5px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-2">
                        {PRIVACY_POLICY_SECTIONS.map((section) => (
                          <div key={section.title}>
                            <p className="font-bold text-slate-700 dark:text-slate-300">
                              {section.title}
                            </p>
                            <p>{section.body}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Primary CTA: 계정생성 -> 동의약관 안내창 오픈 */}
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full h-[50px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] active:scale-[0.99] disabled:opacity-60 text-white text-[15px] font-bold shadow-sm transition-all cursor-pointer"
                >
                  계정생성
                </button>
              </div>
            </form>

            {/* Secondary Google Signup & Back to Login */}
            <div className="flex items-center gap-3 my-4">
              <div className="flex-1 h-px bg-slate-200" />
              <span className="text-[12px] font-medium text-slate-400">또는</span>
              <div className="flex-1 h-px bg-slate-200" />
            </div>

            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void handleStartRegisterWithGoogle(false)}
              className="w-full h-[46px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60 text-slate-800 dark:text-slate-200 text-[14px] font-semibold flex items-center justify-center gap-2.5 transition-all cursor-pointer"
            >
              <GoogleGIcon className="w-[18px] h-[18px]" />
              <span>{isSubmitting ? 'Google 계정 등록 중...' : 'Google 계정 등록하기'}</span>
            </button>

            <div className="pt-4 pb-2">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="w-full h-[44px] rounded-full border border-[#0064e0] bg-white dark:bg-slate-950 hover:bg-[#0064e0]/5 active:scale-[0.99] text-[#0064e0] text-[14px] font-semibold transition-all cursor-pointer"
              >
                이미 계정이 있으신가요? 로그인
              </button>
            </div>
          </>
        )}

        {/* MODE 2-B: FIND ID / FIND PASSWORD (6-DIGIT EMAIL VERIFICATION) */}
        {mode === 'recovery' && (
          <>
            <div className="mb-4 text-center">
              <h1 className="text-[19px] font-bold text-slate-900 dark:text-slate-100">아이디·비밀번호 찾기</h1>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-1">
                {recoveryTab === 'find-id'
                  ? '가입한 성명과 이메일이 일치하면 6자리 인증키를 보내드립니다.'
                  : '가입한 성명, 아이디, 이메일이 일치하면 6자리 인증키를 보내드립니다.'}
              </p>
            </div>

            {/* 2-Tab Switcher */}
            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 mb-4">
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  setRecoveryTab('find-id');
                  setErrorMessage(null);
                  setSuccessMessage(null);
                }}
                className={`h-10 rounded-lg text-[13.5px] font-bold transition-all cursor-pointer ${
                  recoveryTab === 'find-id'
                    ? 'bg-white dark:bg-slate-950 text-[#0064e0] shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                아이디 찾기
              </button>
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  setRecoveryTab('find-password');
                  setErrorMessage(null);
                  setSuccessMessage(null);
                }}
                className={`h-10 rounded-lg text-[13.5px] font-bold transition-all cursor-pointer ${
                  recoveryTab === 'find-password'
                    ? 'bg-white dark:bg-slate-950 text-[#0064e0] shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                비밀번호 찾기
              </button>
            </div>

            {/* SUB-TAB A: FIND ID */}
            {recoveryTab === 'find-id' && (
              <div className="w-full space-y-3.5">
                {!fiResult ? (
                  <form onSubmit={handleVerifyFindIdCode} className="space-y-3" noValidate>
                    <div>
                      <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        성명 <span className="text-rose-500">*</span>
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={fiDisplayName}
                          onChange={(e) => {
                            setFiDisplayName(e.target.value);
                            if (fiCodeSent) {
                              setFiCodeSent(false);
                              setFiCode('');
                              setFiExpiresLeftSec(0);
                            }
                          }}
                          placeholder="가입 시 등록한 성명"
                          maxLength={80}
                          className="w-full h-[46px] pl-10 pr-3.5 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        이메일 주소 <span className="text-rose-500">*</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="email"
                            value={fiEmail}
                            onChange={(e) => {
                              setFiEmail(e.target.value);
                              if (fiCodeSent) {
                                setFiCodeSent(false);
                                setFiCode('');
                                setFiExpiresLeftSec(0);
                              }
                            }}
                            placeholder="가입 시 등록한 이메일"
                            autoComplete="email"
                            className="w-full h-[46px] pl-10 pr-3 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={fiSending || fiCooldownLeftSec > 0}
                          onClick={() => void handleSendFindIdCode()}
                          className="h-[46px] px-3.5 rounded-[12px] bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 disabled:text-slate-500 text-white text-[13px] font-bold shrink-0 transition-colors cursor-pointer"
                        >
                          {fiSending
                            ? '발송 중...'
                            : fiCooldownLeftSec > 0
                            ? `재발송 (${fiCooldownLeftSec}s)`
                            : fiCodeSent
                            ? '재발송'
                            : '인증키 발송'}
                        </button>
                      </div>
                    </div>

                    {fiCodeSent && (
                      <div className="p-3.5 rounded-xl bg-blue-50/75 border border-blue-200 dark:border-blue-500/30 space-y-2.5">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-bold text-slate-700 dark:text-slate-300">6자리 이메일 인증키</span>
                          {fiExpiresLeftSec > 0 ? (
                            <span className="font-mono font-bold text-[#0064e0]">
                              남은 시간 {formatCountdown(fiExpiresLeftSec)}
                            </span>
                          ) : (
                            <span className="font-bold text-rose-600">만료됨 · 재발송 필요</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={fiCode}
                            onChange={(e) => setFiCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="숫자 6자리 입력"
                            className="flex-1 h-[44px] px-3.5 rounded-[11px] border border-blue-300 bg-white dark:bg-slate-950 text-[16px] font-mono tracking-[0.28em] text-center text-slate-900 dark:text-slate-100 placeholder:tracking-normal placeholder:font-sans placeholder:text-[13.5px] focus:border-[#0064e0] focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={fiVerifying || fiCode.length !== 6}
                            className="h-[44px] px-4 rounded-[11px] bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-[13px] font-bold shrink-0 transition-colors cursor-pointer"
                          >
                            {fiVerifying ? '확인 중...' : '아이디 확인'}
                          </button>
                        </div>
                      </div>
                    )}
                  </form>
                ) : (
                  <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 dark:border-emerald-500/30 space-y-3.5">
                    <div className="flex items-center gap-2 text-emerald-800">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                      <span className="text-[14.5px] font-extrabold">
                        가입하신 아이디를 확인했습니다
                      </span>
                    </div>

                    <div className="p-3.5 rounded-xl bg-white dark:bg-slate-950 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-slate-400">회원 아이디</div>
                        <div className="text-[19px] font-extrabold font-mono text-slate-900 dark:text-slate-100 truncate mt-0.5">
                          {fiResult.username}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void copyTextSafe(fiResult.username, () => {
                            setCopiedIdFlag(true);
                            window.setTimeout(() => setCopiedIdFlag(false), 2000);
                          })
                        }
                        className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[12px] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        {copiedIdFlag ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span className="text-emerald-700">복사됨</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>복사</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="text-[12px] text-slate-600 dark:text-slate-400 space-y-1 px-0.5">
                      <div className="flex justify-between">
                        <span className="text-slate-400">성명</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{fiResult.displayName}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">이메일</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">{fiResult.email}</span>
                      </div>
                      {fiResult.createdAt && (
                        <div className="flex justify-between">
                          <span className="text-slate-400">가입일</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {new Date(fiResult.createdAt).toLocaleDateString('ko-KR')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          soundEffects.playRacketHit();
                          setLoginUsername(fiResult.username);
                          setLoginPassword('');
                          resetFindIdState();
                          setMode('login');
                          setErrorMessage(null);
                          setSuccessMessage('확인된 아이디가 입력되었습니다. 비밀번호를 입력해 로그인해주세요.');
                        }}
                        className="w-full h-[46px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] text-white text-[14.5px] font-bold transition-colors cursor-pointer"
                      >
                        이 아이디로 로그인하기
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          soundEffects.playRacketHit();
                          setFpDisplayName(fiResult.displayName);
                          setFpUsername(fiResult.username);
                          setFpEmail(fiResult.email);
                          setFpResult(null);
                          setFpCodeSent(false);
                          setFpCode('');
                          setRecoveryTab('find-password');
                          setErrorMessage(null);
                          setSuccessMessage(null);
                        }}
                        className="w-full h-[42px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[13.5px] font-semibold transition-colors cursor-pointer"
                      >
                        비밀번호도 잊으셨나요? 비밀번호 찾기
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB B: FIND PASSWORD */}
            {recoveryTab === 'find-password' && (
              <div className="w-full space-y-3.5">
                {!fpResult ? (
                  <form onSubmit={handleVerifyFindPasswordCode} className="space-y-3" noValidate>
                    <div>
                      <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        성명 <span className="text-rose-500">*</span>
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={fpDisplayName}
                          onChange={(e) => {
                            setFpDisplayName(e.target.value);
                            if (fpCodeSent) {
                              setFpCodeSent(false);
                              setFpCode('');
                              setFpExpiresLeftSec(0);
                            }
                          }}
                          placeholder="가입 시 등록한 성명"
                          maxLength={80}
                          className="w-full h-[46px] pl-10 pr-3.5 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        아이디 <span className="text-rose-500">*</span>
                      </label>
                      <div className="relative">
                        <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={fpUsername}
                          onChange={(e) => {
                            setFpUsername(e.target.value);
                            if (fpCodeSent) {
                              setFpCodeSent(false);
                              setFpCode('');
                              setFpExpiresLeftSec(0);
                            }
                          }}
                          placeholder="가입 시 등록한 아이디"
                          autoCapitalize="none"
                          spellCheck={false}
                          className="w-full h-[46px] pl-10 pr-3.5 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                        이메일 주소 <span className="text-rose-500">*</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="email"
                            value={fpEmail}
                            onChange={(e) => {
                              setFpEmail(e.target.value);
                              if (fpCodeSent) {
                                setFpCodeSent(false);
                                setFpCode('');
                                setFpExpiresLeftSec(0);
                              }
                            }}
                            placeholder="가입 시 등록한 이메일"
                            autoComplete="email"
                            className="w-full h-[46px] pl-10 pr-3 rounded-[12px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14.5px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:ring-1 focus:ring-[#0064e0]/25 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={fpSending || fpCooldownLeftSec > 0}
                          onClick={() => void handleSendFindPasswordCode()}
                          className="h-[46px] px-3.5 rounded-[12px] bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 disabled:text-slate-500 text-white text-[13px] font-bold shrink-0 transition-colors cursor-pointer"
                        >
                          {fpSending
                            ? '발송 중...'
                            : fpCooldownLeftSec > 0
                            ? `재발송 (${fpCooldownLeftSec}s)`
                            : fpCodeSent
                            ? '재발송'
                            : '인증키 발송'}
                        </button>
                      </div>
                    </div>

                    {fpCodeSent && (
                      <div className="p-3.5 rounded-xl bg-blue-50/75 border border-blue-200 dark:border-blue-500/30 space-y-2.5">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-bold text-slate-700 dark:text-slate-300">6자리 이메일 인증키</span>
                          {fpExpiresLeftSec > 0 ? (
                            <span className="font-mono font-bold text-[#0064e0]">
                              남은 시간 {formatCountdown(fpExpiresLeftSec)}
                            </span>
                          ) : (
                            <span className="font-bold text-rose-600">만료됨 · 재발송 필요</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={fpCode}
                            onChange={(e) => setFpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="숫자 6자리 입력"
                            className="flex-1 h-[44px] px-3.5 rounded-[11px] border border-blue-300 bg-white dark:bg-slate-950 text-[16px] font-mono tracking-[0.28em] text-center text-slate-900 dark:text-slate-100 placeholder:tracking-normal placeholder:font-sans placeholder:text-[13.5px] focus:border-[#0064e0] focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={fpVerifying || fpCode.length !== 6}
                            className="h-[44px] px-4 rounded-[11px] bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-[13px] font-bold shrink-0 transition-colors cursor-pointer"
                          >
                            {fpVerifying ? '확인 중...' : '비밀번호 확인'}
                          </button>
                        </div>
                      </div>
                    )}
                  </form>
                ) : (
                  <div className="space-y-4">
                    <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 dark:border-emerald-500/30 space-y-3">
                      <div className="flex items-center gap-2 text-emerald-800">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                        <span className="text-[14.5px] font-extrabold">
                          임시 비밀번호가 발급·적용되었습니다
                        </span>
                      </div>
                      <p className="text-[12px] text-slate-600 dark:text-slate-400 leading-relaxed">
                        기존 비밀번호는 보안상 일방향 암호화되어 저장되므로 복호화할 수 없습니다.
                        아래 임시 비밀번호가 계정에 즉시 반영되어 바로 로그인하실 수 있습니다.
                      </p>

                      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-950 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] font-semibold text-slate-400">
                            아이디 {fpResult.username} · 임시 비밀번호
                          </div>
                          <div className="text-[18px] font-extrabold font-mono text-slate-900 dark:text-slate-100 tracking-wider mt-0.5 select-all">
                            {showTempPassword ? fpResult.temporaryPassword : '••••••••••'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setShowTempPassword((prev) => !prev)}
                            aria-label={showTempPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                            className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 flex items-center justify-center cursor-pointer"
                          >
                            {showTempPassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void copyTextSafe(fpResult.temporaryPassword, () => {
                                setCopiedTempPwFlag(true);
                                window.setTimeout(() => setCopiedTempPwFlag(false), 2000);
                              })
                            }
                            className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[12px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            {copiedTempPwFlag ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                <span className="text-emerald-700">복사됨</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>복사</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => void handleLoginWithTemporaryPassword()}
                          className="w-full h-[46px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] disabled:opacity-60 text-white text-[14.5px] font-bold transition-colors cursor-pointer"
                        >
                          {isSubmitting ? '로그인 중...' : '임시 비밀번호로 바로 로그인'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            soundEffects.playRacketHit();
                            setLoginUsername(fpResult.username);
                            setLoginPassword(fpResult.temporaryPassword);
                            resetFindPasswordState();
                            setMode('login');
                            setErrorMessage(null);
                            setSuccessMessage('아이디와 임시 비밀번호가 로그인 화면에 입력되었습니다.');
                          }}
                          className="w-full h-[40px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[13px] font-semibold transition-colors cursor-pointer"
                        >
                          로그인 화면으로 이동
                        </button>
                      </div>
                    </div>

                    {/* Optional immediate custom password reset */}
                    {fpResult.resetToken && (
                      <form
                        onSubmit={handleResetPasswordFromRecovery}
                        className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5"
                      >
                        <div className="text-[13px] font-extrabold text-slate-800 dark:text-slate-200">
                          원하는 새 비밀번호로 바로 변경하기 (권장)
                        </div>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type={showFpNewPassword ? 'text' : 'password'}
                            value={fpNewPassword}
                            onChange={(e) => setFpNewPassword(e.target.value)}
                            placeholder="새 비밀번호 (8자 이상)"
                            autoComplete="new-password"
                            className="w-full h-[44px] pl-10 pr-10 rounded-[11px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowFpNewPassword((prev) => !prev)}
                            aria-label="새 비밀번호 보기 전환"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            {showFpNewPassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type={showFpNewPassword ? 'text' : 'password'}
                            value={fpNewPasswordConfirm}
                            onChange={(e) => setFpNewPasswordConfirm(e.target.value)}
                            placeholder="새 비밀번호 확인"
                            autoComplete="new-password"
                            className="w-full h-[44px] pl-10 pr-3.5 rounded-[11px] border border-[#cbd2d9] dark:border-slate-700 bg-white dark:bg-slate-950 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-[#737c86] focus:border-[#0064e0] focus:outline-none"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={fpResetting}
                          className="w-full h-[42px] rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-[13.5px] font-bold transition-colors cursor-pointer"
                        >
                          {fpResetting ? '새 비밀번호 저장 중...' : '새 비밀번호 저장'}
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="mt-auto pt-8 pb-2">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="w-full h-[44px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[14px] font-semibold transition-all cursor-pointer"
              >
                로그인 화면으로 돌아가기
              </button>
            </div>
          </>
        )}

        {/* MODE 3: LOGGED-IN PROFILE VIEW */}
        {mode === 'profile' && authUser && (() => {
          const profileMasterMemberCount =
            typeof totalMasterMembersCount === 'number'
              ? totalMasterMembersCount
              : authUser.profileStats?.masterMemberCount ?? 0;
          const profileWorkoutRecordDaysCount =
            typeof workoutRecordDaysCount === 'number'
              ? workoutRecordDaysCount
              : authUser.profileStats?.workoutDateCount ?? 0;
          const profileTodayPlayersCount =
            typeof todayPlayersCount === 'number'
              ? todayPlayersCount
              : authUser.profileStats?.playerCount ?? 0;

          return (
          <>
            <div className="flex flex-col py-2">
              <input
                ref={profileFileInputRef}
                type="file"
                accept="image/*"
                onChange={handleUpdateProfilePhoto}
                className="hidden"
              />

              {/* Horizontal Profile Header: Avatar on Left, Nickname + Gear Option Button / Name / Stats on Right */}
              <div className="w-full flex items-center gap-4 sm:gap-5 text-left pt-1 pb-4">
                <button
                  type="button"
                  disabled={isUpdatingProfile}
                  onClick={() => {
                    soundEffects.playRacketHit();
                    setShowProfilePhotoMenu(true);
                  }}
                  aria-label="프로필 사진 바꾸기"
                  className="relative w-20 h-20 sm:w-[88px] sm:h-[88px] shrink-0 rounded-full bg-[#0064e0]/10 dark:bg-sky-500/15 border-2 border-[#0064e0]/25 hover:border-[#0064e0] dark:border-slate-700 dark:hover:border-sky-400 flex items-center justify-center text-[#0064e0] dark:text-sky-400 text-2xl font-bold overflow-hidden transition-all cursor-pointer active:scale-95 disabled:opacity-60"
                >
                  {authUser.profileImage ? (
                    <img
                      src={authUser.profileImage}
                      alt={authUser.displayName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    authUser.displayName.slice(0, 1).toUpperCase()
                  )}
                  {isUpdatingProfile && (
                    <span className="absolute inset-0 bg-black/45 flex items-center justify-center text-[11px] font-bold text-white">
                      저장 중...
                    </span>
                  )}
                </button>

                <div className="flex-1 min-w-0 flex flex-col justify-center">
                  {/* 별명 + 오른쪽 톱니바퀴 옵션 버튼 */}
                  <div className="flex items-center gap-2 min-w-0">
                    <h1 className="text-[19px] sm:text-[21px] font-bold text-slate-900 dark:text-slate-100 leading-tight truncate">
                      {authUser.nickname || '미등록'}
                    </h1>
                    <button
                      type="button"
                      onClick={() => {
                        soundEffects.playRacketHit();
                        setErrorMessage(null);
                        setSuccessMessage(null);
                        setProfileOptionSheetView('main');
                        setShowProfileOptionSheet(true);
                      }}
                      aria-label="프로필 옵션"
                      title="옵션"
                      className="relative w-8 h-8 -my-1 rounded-full flex items-center justify-center text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 transition-all shrink-0 cursor-pointer"
                    >
                      <Settings className="w-[21px] h-[21px]" strokeWidth={1.9} />
                      {isLocalUser && authUser.mustChangePassword && (
                        <span
                          aria-hidden="true"
                          className="absolute top-1 right-1 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-slate-950"
                        />
                      )}
                    </button>
                  </div>
                  {/* 별명 밑 이름 */}
                  <p className="text-[13px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {authUser.displayName}
                  </p>
                  {/* 이름 밑 전체회원 / 운동기록 / 당일 통계 */}
                  <div className="flex flex-wrap items-center gap-x-2 sm:gap-x-2.5 gap-y-0.5 mt-2 text-[12px] sm:text-[13px] leading-snug text-slate-600 dark:text-slate-400 tabular-nums">
                    <span className="whitespace-nowrap">
                      전체회원{' '}
                      <strong className="font-bold text-slate-900 dark:text-slate-100">
                        {profileMasterMemberCount}명
                      </strong>
                    </span>
                    <span className="text-slate-300 dark:text-slate-700 select-none" aria-hidden="true">
                      /
                    </span>
                    <span className="whitespace-nowrap">
                      운동기록{' '}
                      <strong className="font-bold text-slate-900 dark:text-slate-100">
                        {profileWorkoutRecordDaysCount}일
                      </strong>
                    </span>
                    <span className="text-slate-300 dark:text-slate-700 select-none" aria-hidden="true">
                      /
                    </span>
                    <span className="whitespace-nowrap">
                      당일{' '}
                      <strong className="font-bold text-slate-900 dark:text-slate-100">
                        {profileTodayPlayersCount}명
                      </strong>
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-auto pt-8 pb-2 space-y-2.5">
              {!hasRegisteredGoogleAccount(authUser) && (
                <button
                  type="button"
                  disabled={isLinkingGoogle || isSubmitting}
                  onClick={() => void handleLinkGoogleFromProfile(false)}
                  className="w-full h-[46px] rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60 text-slate-800 dark:text-slate-100 text-[14.5px] font-semibold flex items-center justify-center gap-2.5 shadow-xs transition-all cursor-pointer"
                >
                  <GoogleGIcon className="w-[18px] h-[18px]" />
                  <span>{isLinkingGoogle ? 'Google 계정 등록 중...' : 'Google 계정 등록하기'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  onClose();
                }}
                className="w-full h-[46px] rounded-full bg-[#0064e0] hover:bg-[#0055c4] active:scale-[0.99] text-white text-[15px] font-semibold transition-all cursor-pointer"
              >
                앱으로 돌아가기
              </button>
            </div>
          </>
          );
        })()}
      </div>

      {/* PROFILE OPTION BOTTOM SHEET (Full-Width Responsive Bottom Banner) */}
      <AnimatePresence>
        {showProfileOptionSheet && mode === 'profile' && authUser && (
          <div
            className="fixed inset-0 z-[65] flex items-end justify-center"
            role="dialog"
            aria-modal="true"
            aria-label={
              profileOptionSheetView === 'settings'
                ? '설정 및 개인정보'
                : profileOptionSheetView === 'password'
                ? '비밀번호 보안 관리'
                : profileOptionSheetView === 'intro'
                ? '소개'
                : '프로필 옵션'
            }
          >
            {/* Dimmed Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              onClick={() => {
                if (!isSubmitting && !isUpdatingProfile && !isSubmittingPasswordChange) {
                  closeProfileOptionSheet();
                }
              }}
              className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
            />

            {/* Bottom Sheet Container - Full Screen Width Across All Devices */}
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: optionSheetDragOffsetY }}
              exit={{ y: '100%' }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="relative z-10 w-full max-h-[90dvh] flex flex-col rounded-t-3xl bg-white/95 dark:bg-[#141923]/95 backdrop-blur-2xl text-slate-900 dark:text-slate-100 border-t border-slate-200/80 dark:border-white/[0.1] shadow-2xl overflow-hidden px-safe pb-[max(1rem,var(--app-safe-bottom))]"
            >
              {/* Drag Handle & Header */}
              <div
                onTouchStart={handleOptionSheetTouchStart}
                onTouchMove={handleOptionSheetTouchMove}
                onTouchEnd={handleOptionSheetTouchEnd}
                className="shrink-0 pt-2.5 pb-3 border-b border-slate-200/90 dark:border-slate-700/70 select-none"
              >
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                  <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-3" />

                  {profileOptionSheetView === 'main' ? (
                    <div className="flex items-center justify-center relative">
                      <h2 className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
                        옵션
                      </h2>
                      <button
                        type="button"
                        onClick={closeProfileOptionSheet}
                        aria-label="닫기"
                        className="absolute right-0 w-8 h-8 rounded-full flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            soundEffects.playRacketHit();
                            setProfileOptionSheetView('main');
                            lockMemberInfoSection();
                            setIsEditingProfileIntro(false);
                            setErrorMessage(null);
                            setSuccessMessage(null);
                          }}
                          aria-label="옵션 목록으로 돌아가기"
                          className="w-8 h-8 -ml-1.5 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                        >
                          <ChevronLeft className="w-5 h-5" />
                        </button>
                        <h2 className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
                          {profileOptionSheetView === 'settings'
                            ? '설정 및 개인정보'
                            : profileOptionSheetView === 'password'
                            ? '비밀번호 보안 관리'
                            : '소개'}
                        </h2>
                      </div>
                      <button
                        type="button"
                        onClick={closeProfileOptionSheet}
                        aria-label="닫기"
                        className="w-8 h-8 rounded-full flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Sheet Body */}
              <div className="flex-1 overflow-y-auto overscroll-contain">
              {profileOptionSheetView === 'main' && (
                <div className="max-w-7xl mx-auto py-2 px-2 sm:px-5 lg:px-7">
                  {/* 1. 설정 및 개인정보 */}
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setErrorMessage(null);
                      setSuccessMessage(null);
                      lockMemberInfoSection();
                      setProfileOptionSheetView('settings');
                    }}
                    className="w-full min-h-[54px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <User className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        설정 및 개인정보
                      </span>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                  </button>

                  {/* 2. 비밀번호 보안 관리 */}
                  <button
                    type="button"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setErrorMessage(null);
                      setSuccessMessage(null);
                      setIsChangingPassword(true);
                      setProfileOptionSheetView('password');
                    }}
                    className="w-full min-h-[54px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <Lock className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        비밀번호 보안 관리
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isLocalUser && authUser.mustChangePassword && (
                        <span className="text-xs font-bold text-amber-600 dark:text-amber-400">
                          변경 권장
                        </span>
                      )}
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    </div>
                  </button>

                  {/* 3. 소개 */}
                  <button
                    type="button"
                    data-profile-option-intro="true"
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setErrorMessage(null);
                      setSuccessMessage(null);
                      setEditProfileIntroText(composeMemberIntroText(authUser));
                      setIsEditingProfileIntro(!hasAnyMemberIntro(authUser));
                      setProfileOptionSheetView('intro');
                    }}
                    className="w-full min-h-[54px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <NotebookText className="w-5 h-5 text-slate-800 dark:text-slate-100 shrink-0" />
                      <span className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                        소개
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasAnyMemberIntro(authUser) && (
                        <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                          작성됨
                        </span>
                      )}
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    </div>
                  </button>

                  {/* Admin Only: 회원관리 DB 열기 */}
                  {isAdminAccount && onOpenAdminDb && (
                    <button
                      type="button"
                      onClick={() => {
                        soundEffects.playRacketHit();
                        closeProfileOptionSheet();
                        onOpenAdminDb();
                      }}
                      className="w-full min-h-[54px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-slate-100 dark:hover:bg-white/5 active:scale-[0.99] transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <Database className="w-5 h-5 text-[#0064e0] dark:text-sky-400 shrink-0" />
                        <span className="text-[15px] font-semibold text-[#0064e0] dark:text-sky-400">
                          회원관리 DB 열기
                        </span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    </button>
                  )}

                  <div className="my-1.5 mx-3 border-t border-slate-200/80 dark:border-slate-700/60" />

                  {/* 3. 로그아웃 */}
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleLogout}
                    className="w-full min-h-[54px] px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left hover:bg-rose-50 dark:hover:bg-rose-500/10 active:scale-[0.99] disabled:opacity-60 transition-all cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <LogOut className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
                      <span className="text-[15px] font-semibold text-rose-600 dark:text-rose-400">
                        {isSubmitting ? '동기화 후 로그아웃 중...' : '로그아웃'}
                      </span>
                    </div>
                  </button>
                </div>
              )}

              {/* Sub-view 1: 설정 및 개인정보 (아이디, 이메일, 가입일, 등록된 회원 정보) */}
              {profileOptionSheetView === 'settings' && (
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 max-h-[75dvh] overflow-y-auto space-y-4">
                  {errorMessage && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12.5px] font-medium flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                      <span>{errorMessage}</span>
                    </div>
                  )}
                  {successMessage && (
                    <div
                      role="status"
                      className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[12.5px] font-medium flex items-start gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      <span>{successMessage}</span>
                    </div>
                  )}

                  {/* 계정 기본 정보 (아이디, 이메일, 가입일) */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200/80 dark:border-slate-800">
                      <span className="text-[12.5px] font-bold text-slate-700 dark:text-slate-300">
                        계정 정보
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                            isLocalUser
                              ? 'bg-sky-50 dark:bg-sky-500/15 border-sky-200 dark:border-sky-500/30 text-sky-700 dark:text-sky-300'
                              : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {isLocalUser ? '자체 회원' : 'Google'}
                        </span>
                        {isLocalUser && hasRegisteredGoogleAccount(authUser) && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                            Google 연동
                          </span>
                        )}
                        {isAdminAccount && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                            <ShieldCheck className="w-3 h-3" />
                            관리자
                          </span>
                        )}
                        {authUser.autoLoginEnabled && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 text-[#0064e0] dark:text-sky-300 text-[11px] font-bold">
                            자동 로그인
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-2 text-[13px]">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-500 dark:text-slate-400 shrink-0">아이디</span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {isLocalUser ? authUser.username || authUser.identifier : authUser.identifier}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-500 dark:text-slate-400 shrink-0">이메일</span>
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                          {authUser.email || authUser.identifier || '-'}
                        </span>
                      </div>
                      {isLocalUser && authUser.googleEmail && (
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-slate-500 dark:text-slate-400 shrink-0">Google 연동</span>
                          <span className="font-medium text-emerald-700 dark:text-emerald-300 truncate">
                            {authUser.googleEmail}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-500 dark:text-slate-400 shrink-0">가입일</span>
                        <span className="font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                          {new Date(authUser.createdAt).toLocaleDateString('ko-KR')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 등록된 회원 정보 (기본 숨김 → 정보 수정 클릭 후 비밀번호 확인 시 조회 및 수정 가능) */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 text-left space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-bold text-slate-700 dark:text-slate-300">
                        등록된 회원 정보
                      </span>
                      <div className="flex items-center gap-3">
                        {(!isMemberInfoUnlocked || (isLocalUser && !isEditingMemberInfo)) && (
                          <button
                            type="button"
                            onClick={handleRequestMemberInfoEdit}
                            className="text-[12px] font-semibold text-[#0064e0] dark:text-sky-400 hover:underline flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>정보 수정</span>
                          </button>
                        )}
                        {isMemberInfoUnlocked && (
                          <button
                            type="button"
                            onClick={() => {
                              soundEffects.playRacketHit();
                              lockMemberInfoSection();
                            }}
                            className="text-[12px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 flex items-center gap-1 cursor-pointer"
                          >
                            <EyeOff className="w-3 h-3" />
                            <span>숨기기</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {!isMemberInfoUnlocked ? (
                      <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200/90 dark:border-slate-800 px-4 py-5 flex flex-col items-center justify-center text-center gap-2">
                        <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400">
                          <Lock className="w-4 h-4" />
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-[13px] font-bold text-slate-800 dark:text-slate-200">
                            등록된 회원 정보가 숨겨져 있습니다
                          </p>
                          <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-relaxed">
                            {isLocalUser
                              ? '정보 수정 버튼을 눌러 비밀번호를 입력하면 정보를 확인하고 수정할 수 있습니다.'
                              : '정보 수정 버튼을 눌러 Google 본인 확인 후 정보를 확인하고 수정할 수 있습니다.'}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* 성명 (변경 불가) & 별명 (중복 확인 후 변경 가능) */}
                        <div className="grid grid-cols-2 gap-2 text-center">
                          <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 py-2 px-2">
                            <div className="text-[11px] text-slate-400">성명 (변경 불가)</div>
                            <div className="text-[13px] font-bold text-slate-800 dark:text-slate-200 mt-0.5 truncate">
                              {authUser.displayName || '-'}
                            </div>
                          </div>
                          <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 py-2 px-2 flex flex-col justify-between">
                            <div className="flex items-center justify-center gap-1.5">
                              <span className="text-[11px] text-slate-400">별명</span>
                              {!isEditingNickname && (
                                <button
                                  type="button"
                                  onClick={handleOpenProfileNicknameEdit}
                                  className="text-[11px] font-bold text-[#0064e0] dark:text-sky-400 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                                >
                                  <Pencil className="w-2.5 h-2.5" />
                                  <span>{authUser.nickname ? '변경' : '등록'}</span>
                                </button>
                              )}
                            </div>
                            <div className="text-[13px] font-bold text-slate-800 dark:text-slate-200 mt-0.5 truncate">
                              {authUser.nickname || '미등록'}
                            </div>
                          </div>
                        </div>

                        {/* Inline Nickname Editor with Duplicate Check */}
                        {isEditingNickname && (
                          <form
                            onSubmit={handleSaveProfileNickname}
                            className="p-2.5 rounded-xl bg-white dark:bg-slate-950 border border-[#0064e0]/30 space-y-2"
                          >
                            <label
                              htmlFor="profile-nickname-edit-input"
                              className="block text-[11.5px] font-bold text-slate-700 dark:text-slate-300"
                            >
                              새 별명 입력 (중복 확인 필수)
                            </label>
                            <div className="flex items-center gap-1.5">
                              <input
                                id="profile-nickname-edit-input"
                                type="text"
                                required
                                maxLength={30}
                                value={editProfileNickname}
                                onChange={(e) => handleProfileNicknameChange(e.target.value)}
                                placeholder="새 별명 입력 (최대 30자)"
                                className={`flex-1 min-w-0 h-9 px-2.5 rounded-lg border text-[12.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none transition-colors ${
                                  isProfileNicknameAvailableForCurrentInput
                                    ? 'border-emerald-400 bg-emerald-50/40 dark:bg-emerald-500/10'
                                    : profileNicknameCheckStatus === 'taken' ||
                                      profileNicknameCheckStatus === 'invalid'
                                    ? 'border-rose-400 bg-rose-50/30 dark:bg-rose-500/10 focus:border-rose-500'
                                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 focus:border-[#0064e0]'
                                }`}
                              />
                              <button
                                type="button"
                                disabled={
                                  isCheckingProfileNickname ||
                                  isUpdatingProfile ||
                                  !trimmedEditProfileNickname ||
                                  profileNicknameCheckStatus === 'same'
                                }
                                onClick={() => void handleCheckProfileNickname(false)}
                                className="h-9 px-2.5 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white text-[12px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                              >
                                {isCheckingProfileNickname ? '확인 중...' : '중복 확인'}
                              </button>
                            </div>
                            {profileNicknameCheckFeedback && (
                              <p
                                role={
                                  profileNicknameCheckStatus === 'taken' ||
                                  profileNicknameCheckStatus === 'invalid'
                                    ? 'alert'
                                    : undefined
                                }
                                className={`text-[11px] font-semibold flex items-center gap-1 ${
                                  isProfileNicknameAvailableForCurrentInput
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : profileNicknameCheckStatus === 'same'
                                    ? 'text-slate-500 dark:text-slate-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {isProfileNicknameAvailableForCurrentInput && (
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                )}
                                {(profileNicknameCheckStatus === 'taken' ||
                                  profileNicknameCheckStatus === 'invalid') && (
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>{profileNicknameCheckFeedback}</span>
                              </p>
                            )}
                            <div className="flex items-center justify-end gap-1.5 pt-0.5">
                              <button
                                type="button"
                                disabled={isUpdatingProfile}
                                onClick={() => {
                                  setIsEditingNickname(false);
                                  setCheckedProfileNickname(null);
                                  setProfileNicknameCheckStatus('idle');
                                  setProfileNicknameCheckFeedback(null);
                                }}
                                className="h-8 px-3 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[12px] font-semibold cursor-pointer"
                              >
                                취소
                              </button>
                              <button
                                type="submit"
                                disabled={
                                  isUpdatingProfile ||
                                  isCheckingProfileNickname ||
                                  !trimmedEditProfileNickname ||
                                  profileNicknameCheckStatus === 'taken' ||
                                  profileNicknameCheckStatus === 'same'
                                }
                                className="h-8 px-3 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] disabled:opacity-50 text-white text-[12px] font-bold cursor-pointer"
                              >
                                {isUpdatingProfile ? '저장 중...' : '별명 저장'}
                              </button>
                            </div>
                          </form>
                        )}

                        {isLocalUser && (
                          !isEditingMemberInfo ? (
                            <div className="grid grid-cols-3 gap-2 text-center">
                              <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 py-2 px-1">
                                <div className="text-[11px] text-slate-400">성별</div>
                                <div className="text-[13px] font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                                  {authUser.gender === 'M'
                                    ? '남성'
                                    : authUser.gender === 'F'
                                    ? '여성'
                                    : '-'}
                                </div>
                              </div>
                              <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 py-2 px-1">
                                <div className="text-[11px] text-slate-400">생년월일</div>
                                <div className="text-[12.5px] font-bold text-slate-800 dark:text-slate-200 mt-0.5 tabular-nums">
                                  {formatBirthDateDisplay(authUser.birthDate, authUser.birthYear)}
                                </div>
                              </div>
                              <div className="bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 py-2 px-1">
                                <div className="text-[11px] text-slate-400">연령대</div>
                                <div className="text-[13px] font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                                  {authUser.ageGroup || '-'}
                                </div>
                              </div>
                              {hasAnyMemberIntro(authUser) && (
                                <div className="col-span-3 bg-white dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 p-2.5 text-left space-y-1.5">
                                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                                    <NotebookText className="w-3 h-3 text-[#0064e0] dark:text-sky-400 shrink-0" />
                                    <span>소개</span>
                                  </div>
                                  <div className="text-[12px] text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                                    {composeMemberIntroText(authUser)}
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : (
                            <form onSubmit={handleSaveProfileMemberInfo} className="space-y-2.5 pt-1">
                              <div className="grid grid-cols-2 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditProfileGender('M')}
                                  className={`h-9 rounded-lg border text-[12.5px] font-bold cursor-pointer ${
                                    editProfileGender === 'M'
                                      ? 'border-[#0064e0] bg-[#0064e0]/10 dark:bg-sky-500/20 text-[#0064e0] dark:text-sky-400'
                                      : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  남성
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditProfileGender('F')}
                                  className={`h-9 rounded-lg border text-[12.5px] font-bold cursor-pointer ${
                                    editProfileGender === 'F'
                                      ? 'border-rose-500 bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                      : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  여성
                                </button>
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  maxLength={8}
                                  value={editProfileBirthDate}
                                  onChange={(e) => {
                                    const digits = sanitizeBirthDateDigits(e.target.value);
                                    setEditProfileBirthDate(digits);
                                    if (digits.length === 8) {
                                      const check = validateBirthDate8(digits);
                                      if (check.valid) {
                                        setEditProfileAgeGroup(check.ageGroup);
                                      }
                                    }
                                  }}
                                  placeholder={
                                    authUser.birthYear
                                      ? `예: ${authUser.birthYear}0101 (8자리)`
                                      : '생년월일 8자리 (19900515)'
                                  }
                                  className={`h-9 px-2.5 rounded-lg border bg-white dark:bg-slate-950 text-[12.5px] font-mono text-slate-800 dark:text-slate-200 placeholder:font-sans placeholder:text-slate-400 focus:outline-none ${
                                    editProfileBirthDateValidation
                                      ? editProfileBirthDateValidation.valid
                                        ? 'border-emerald-500 focus:border-emerald-600'
                                        : 'border-rose-400 focus:border-rose-500'
                                      : 'border-slate-300 dark:border-slate-700 focus:border-[#0064e0]'
                                  }`}
                                />
                                <select
                                  value={editProfileAgeGroup}
                                  onChange={(e) =>
                                    setEditProfileAgeGroup(e.target.value as MemberAgeGroup)
                                  }
                                  className="h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[12.5px] text-slate-800 dark:text-slate-200 focus:border-[#0064e0] focus:outline-none"
                                >
                                  {AGE_GROUPS.map((g) => (
                                    <option key={g} value={g}>
                                      {g}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              {editProfileBirthDateValidation ? (
                                <p
                                  className={`text-[11px] font-medium ${
                                    editProfileBirthDateValidation.valid
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  {editProfileBirthDateValidation.valid
                                    ? `확인: ${formatBirthDateDisplay(
                                        editProfileBirthDateValidation.birthDate,
                                        undefined,
                                        { style: 'korean' }
                                      )}`
                                    : editProfileBirthDateValidation.message}
                                </p>
                              ) : authUser.birthYear && !authUser.birthDate && !editProfileBirthDate ? (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                  기존 출생연도({authUser.birthYear}년) · 생년월일 8자리(예:{' '}
                                  {authUser.birthYear}0101)를 입력해주세요.
                                </p>
                              ) : null}
                              <div className="pt-1.5 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-slate-600 dark:text-slate-300">
                                    <NotebookText className="w-3.5 h-3.5 text-[#0064e0] dark:text-sky-400 shrink-0" />
                                    <span>소개 (선택)</span>
                                  </div>
                                  <span className="text-[10.5px] tabular-nums text-slate-400 dark:text-slate-500">
                                    {editProfileIntroText.length}/{MEMBER_INTRO_LIMITS.introMessage}
                                  </span>
                                </div>
                                <textarea
                                  rows={3}
                                  maxLength={MEMBER_INTRO_LIMITS.introMessage}
                                  value={editProfileIntroText}
                                  onChange={(e) => setEditProfileIntroText(e.target.value)}
                                  placeholder={MEMBER_INTRO_PLACEHOLDER}
                                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[12.5px] text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:border-[#0064e0] focus:outline-none resize-none leading-relaxed"
                                />
                              </div>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setIsEditingMemberInfo(false)}
                                  className="h-8 px-3 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[12px] font-semibold cursor-pointer"
                                >
                                  취소
                                </button>
                                <button
                                  type="submit"
                                  disabled={isUpdatingProfile}
                                  className="h-8 px-3 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] disabled:opacity-50 text-white text-[12px] font-bold cursor-pointer"
                                >
                                  {isUpdatingProfile ? '저장 중...' : '저장'}
                                </button>
                              </div>
                            </form>
                          )
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Sub-view 2: 비밀번호 보안 관리 */}
              {profileOptionSheetView === 'password' && (
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 max-h-[75dvh] overflow-y-auto space-y-3">
                  {errorMessage && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12.5px] font-medium flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                      <span>{errorMessage}</span>
                    </div>
                  )}
                  {successMessage && (
                    <div
                      role="status"
                      className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[12.5px] font-medium flex items-start gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      <span>{successMessage}</span>
                    </div>
                  )}

                  {isLocalUser ? (
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 space-y-3">
                      {authUser.mustChangePassword && (
                        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 text-[12px] font-medium leading-relaxed">
                          임시 비밀번호로 로그인되어 있습니다. 보안을 위해 새 비밀번호로 변경해주세요.
                        </div>
                      )}

                      <form onSubmit={handleSubmitProfilePasswordChange} className="space-y-2.5">
                        <div className="relative">
                          <input
                            type={showProfilePassword ? 'text' : 'password'}
                            value={profileCurrentPassword}
                            onChange={(e) => setProfileCurrentPassword(e.target.value)}
                            placeholder="현재 비밀번호 (또는 임시 비밀번호)"
                            autoComplete="current-password"
                            className="w-full h-10 px-3 pr-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[13px] text-slate-900 dark:text-slate-100 focus:border-[#0064e0] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowProfilePassword((prev) => !prev)}
                            aria-label="비밀번호 표시 전환"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          >
                            {showProfilePassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                        <input
                          type={showProfilePassword ? 'text' : 'password'}
                          value={profileNewPassword}
                          onChange={(e) => setProfileNewPassword(e.target.value)}
                          placeholder="새 비밀번호 (8자 이상)"
                          autoComplete="new-password"
                          className="w-full h-10 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[13px] text-slate-900 dark:text-slate-100 focus:border-[#0064e0] focus:outline-none"
                        />
                        <input
                          type={showProfilePassword ? 'text' : 'password'}
                          value={profileNewPasswordConfirm}
                          onChange={(e) => setProfileNewPasswordConfirm(e.target.value)}
                          placeholder="새 비밀번호 확인"
                          autoComplete="new-password"
                          className="w-full h-10 px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[13px] text-slate-900 dark:text-slate-100 focus:border-[#0064e0] focus:outline-none"
                        />
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setProfileCurrentPassword('');
                              setProfileNewPassword('');
                              setProfileNewPasswordConfirm('');
                              setIsChangingPassword(false);
                              setProfileOptionSheetView('main');
                            }}
                            className="h-9 px-4 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-[12.5px] font-semibold cursor-pointer"
                          >
                            취소
                          </button>
                          <button
                            type="submit"
                            disabled={isSubmittingPasswordChange}
                            className="h-9 px-4 rounded-xl bg-[#0064e0] hover:bg-[#0055c4] disabled:opacity-50 text-white text-[12.5px] font-bold cursor-pointer"
                          >
                            {isSubmittingPasswordChange ? '변경 중...' : '비밀번호 저장'}
                          </button>
                        </div>
                      </form>
                    </div>
                  ) : (
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 space-y-2 text-left">
                      <div className="flex items-center gap-2 text-[13.5px] font-bold text-slate-800 dark:text-slate-200">
                        <ShieldCheck className="w-4 h-4 text-[#0064e0] dark:text-sky-400 shrink-0" />
                        <span>Google 계정 보안 연동 중</span>
                      </div>
                      <p className="text-[12.5px] text-slate-600 dark:text-slate-400 leading-relaxed">
                        현재 Google 계정으로 로그인되어 있습니다. 비밀번호 변경 및 2단계 인증 설정은 Google 계정 보안 페이지에서 안전하게 관리할 수 있습니다.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Sub-view 3: 소개 (회원가입 시 입력한 소개 조회 및 수정) */}
              {profileOptionSheetView === 'intro' && (
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 max-h-[75dvh] overflow-y-auto space-y-3">
                  {errorMessage && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12.5px] font-medium flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                      <span>{errorMessage}</span>
                    </div>
                  )}
                  {successMessage && (
                    <div
                      role="status"
                      className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[12.5px] font-medium flex items-start gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      <span>{successMessage}</span>
                    </div>
                  )}

                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/80 space-y-3">
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200/80 dark:border-slate-800">
                      <div className="flex items-center gap-2 min-w-0">
                        <NotebookText className="w-4 h-4 text-[#0064e0] dark:text-sky-400 shrink-0" />
                        <span className="text-[13px] font-bold text-slate-800 dark:text-slate-200">
                          내 소개
                        </span>
                      </div>
                      {isEditingProfileIntro ? (
                        <span className="text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                          {editProfileIntroText.length}/{MEMBER_INTRO_LIMITS.introMessage}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            soundEffects.playRacketHit();
                            setErrorMessage(null);
                            setSuccessMessage(null);
                            setEditProfileIntroText(composeMemberIntroText(authUser));
                            setIsEditingProfileIntro(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0064e0]/10 hover:bg-[#0064e0]/20 text-[#0064e0] dark:text-sky-400 text-[12px] font-bold transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>수정</span>
                        </button>
                      )}
                    </div>

                    {!isEditingProfileIntro ? (
                      <div className="space-y-3">
                        {hasAnyMemberIntro(authUser) ? (
                          <div className="p-3.5 rounded-xl bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-800 text-[13.5px] text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words leading-relaxed min-h-[110px]">
                            {composeMemberIntroText(authUser)}
                          </div>
                        ) : (
                          <div className="p-5 rounded-xl bg-white dark:bg-slate-950 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-1.5">
                            <p className="text-[13px] font-semibold text-slate-600 dark:text-slate-300">
                              아직 작성된 소개가 없습니다.
                            </p>
                            <p className="text-[12px] text-slate-400 dark:text-slate-500">
                              {MEMBER_INTRO_PLACEHOLDER}
                            </p>
                          </div>
                        )}
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              soundEffects.playRacketHit();
                              setErrorMessage(null);
                              setSuccessMessage(null);
                              setEditProfileIntroText(composeMemberIntroText(authUser));
                              setIsEditingProfileIntro(true);
                            }}
                            className="h-9 px-4 rounded-xl bg-[#0064e0] hover:bg-[#0055c4] text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer active:scale-[0.99]"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>{hasAnyMemberIntro(authUser) ? '소개 수정하기' : '소개 작성하기'}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <form onSubmit={handleSaveProfileIntro} className="space-y-3">
                        <textarea
                          rows={5}
                          maxLength={MEMBER_INTRO_LIMITS.introMessage}
                          value={editProfileIntroText}
                          onChange={(e) => setEditProfileIntroText(e.target.value)}
                          placeholder={MEMBER_INTRO_PLACEHOLDER}
                          autoFocus
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[13.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[#0064e0] focus:outline-none resize-none leading-relaxed"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={isUpdatingProfile}
                            onClick={() => {
                              soundEffects.playRacketHit();
                              setEditProfileIntroText(composeMemberIntroText(authUser));
                              setErrorMessage(null);
                              if (hasAnyMemberIntro(authUser)) {
                                setIsEditingProfileIntro(false);
                              } else {
                                setIsEditingProfileIntro(false);
                                setProfileOptionSheetView('main');
                              }
                            }}
                            className="h-9 px-4 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-700 dark:text-slate-300 text-[12.5px] font-semibold cursor-pointer"
                          >
                            취소
                          </button>
                          <button
                            type="submit"
                            disabled={isUpdatingProfile}
                            className="h-9 px-4 rounded-xl bg-[#0064e0] hover:bg-[#0055c4] disabled:opacity-50 text-white text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{isUpdatingProfile ? '저장 중...' : '저장'}</span>
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* PROFILE PHOTO ACTION MODAL ("프로필 사진 바꾸기") */}
      {showProfilePhotoMenu && mode === 'profile' && authUser && (
        <div
          className="fixed inset-0 z-[70] bg-black/65 backdrop-blur-[1px] flex items-center justify-center p-5 animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
          aria-label="프로필 사진 바꾸기"
          onClick={() => {
            if (!isUpdatingProfile) {
              setShowProfilePhotoMenu(false);
            }
          }}
        >
          <div
            className="w-full max-w-[380px] rounded-2xl bg-white dark:bg-[#262626] border border-slate-200/80 dark:border-white/10 shadow-2xl overflow-hidden text-center animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="py-5 px-4 border-b border-slate-200 dark:border-white/10">
              <h2 className="text-[17px] font-bold text-slate-900 dark:text-white tracking-tight">
                프로필 사진 바꾸기
              </h2>
            </div>

            <button
              type="button"
              disabled={isUpdatingProfile}
              onClick={() => {
                soundEffects.playRacketHit();
                setShowProfilePhotoMenu(false);
                profileFileInputRef.current?.click();
              }}
              className="w-full min-h-[48px] py-3.5 px-4 text-[14.5px] font-bold text-[#0095f6] hover:bg-slate-50 dark:hover:bg-white/5 active:bg-slate-100 dark:active:bg-white/10 transition-colors border-b border-slate-200 dark:border-white/10 cursor-pointer disabled:opacity-50"
            >
              사진 업로드
            </button>

            <button
              type="button"
              disabled={!authUser.profileImage || isUpdatingProfile}
              onClick={() => {
                setShowProfilePhotoMenu(false);
                void handleRemoveProfilePhoto();
              }}
              className="w-full min-h-[48px] py-3.5 px-4 text-[14.5px] font-bold text-rose-600 dark:text-[#ed4956] hover:bg-slate-50 dark:hover:bg-white/5 active:bg-slate-100 dark:active:bg-white/10 transition-colors border-b border-slate-200 dark:border-white/10 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              현재 사진 삭제
            </button>

            <button
              type="button"
              disabled={isUpdatingProfile}
              onClick={() => {
                soundEffects.playRacketHit();
                setShowProfilePhotoMenu(false);
              }}
              className="w-full min-h-[48px] py-3.5 px-4 text-[14.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 active:bg-slate-100 dark:active:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
            >
              취소
            </button>
          </div>
        </div>
      )}

      {/* CONSENT TERMS MODAL OVERLAY (Triggered on '계정생성' click) */}
      {showConsentModal && (
        <div
          className="fixed inset-0 z-[60] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
          aria-label="동의약관 안내"
          onClick={() => {
            if (!isSubmitting) {
              setShowConsentModal(false);
              setConsentError(null);
            }
          }}
        >
          <div
            className="w-full max-w-[420px] max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-5 space-y-4 text-slate-900 dark:text-slate-100"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#0064e0]/10 dark:bg-sky-500/20 text-[#0064e0] dark:text-sky-400 flex items-center justify-center shrink-0">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-[16px] font-extrabold text-slate-900 dark:text-slate-100">
                    회원가입 약관 및 정보 제공 동의
                  </h2>
                  <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    {TERMS_VERSION} · 시행일 {TERMS_EFFECTIVE_DATE} · 필수 항목 동의 후 가입됩니다.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setShowConsentModal(false);
                  setConsentError(null);
                }}
                aria-label="닫기"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Summary of provided member info */}
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5 text-[12.5px]">
              <div className="font-bold text-slate-700 dark:text-slate-300 mb-1">제공하시는 회원 정보 확인</div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">아이디</span>
                <span className="font-bold font-mono text-slate-900 dark:text-slate-100">{trimmedRegUsername}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">성명</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">{regDisplayName.trim()}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">별명</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">{trimmedRegNickname}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">이메일 주소</span>
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">{normalizedRegEmail}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">성별 / 생년월일</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  {regGender === 'M' ? '남성' : '여성'} · {formatBirthDateDisplay(regBirthDate)}
                </span>
              </div>
            </div>

            {consentError && (
              <div
                role="alert"
                className="px-3 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12.5px] font-medium flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <span>{consentError}</span>
              </div>
            )}

            {/* Master Checkbox: All Agree */}
            <label className="flex items-center gap-2.5 p-3 rounded-xl bg-[#0064e0]/6 dark:bg-sky-500/15 border border-[#0064e0]/25 dark:border-sky-500/35 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allConsentsChecked}
                onChange={(e) => handleToggleAllConsents(e.target.checked)}
                className="w-4.5 h-4.5 accent-[#0064e0] rounded cursor-pointer"
              />
              <span className="text-[14px] font-extrabold text-slate-900 dark:text-slate-100">
                아래 필수 약관에 모두 동의합니다
              </span>
            </label>

            {/* Individual Required Checkboxes */}
            <div className="space-y-2.5">
              {/* 1. Terms of Service */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-white dark:bg-slate-950">
                  <label className="flex items-center gap-2.5 cursor-pointer flex-1 select-none">
                    <input
                      type="checkbox"
                      checked={agreeTerms}
                      onChange={(e) => {
                        setAgreeTerms(e.target.checked);
                        if (e.target.checked) setConsentError(null);
                      }}
                      className="w-4 h-4 accent-[#0064e0] rounded cursor-pointer"
                    />
                    <span className="text-[13px] font-bold text-slate-800 dark:text-slate-200">
                      <span className="text-[#0064e0] dark:text-sky-400">[필수]</span> 서비스 이용약관 동의
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setExpandTermsDetail((prev) => !prev)}
                    aria-label="서비스 이용약관 내용 보기"
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {expandTermsDetail ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {expandTermsDetail && (
                  <div className="px-3 py-2.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 max-h-[170px] overflow-y-auto text-[11.5px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-2">
                    {SERVICE_TERMS_SECTIONS.map((section) => (
                      <div key={section.title}>
                        <p className="font-bold text-slate-700 dark:text-slate-300">
                          {section.title}
                        </p>
                        <p>{section.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. Privacy Collection & Usage */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-white dark:bg-slate-950">
                  <label className="flex items-center gap-2.5 cursor-pointer flex-1 select-none">
                    <input
                      type="checkbox"
                      checked={agreePrivacy}
                      onChange={(e) => {
                        setAgreePrivacy(e.target.checked);
                        if (e.target.checked) setConsentError(null);
                      }}
                      className="w-4 h-4 accent-[#0064e0] rounded cursor-pointer"
                    />
                    <span className="text-[13px] font-bold text-slate-800 dark:text-slate-200">
                      <span className="text-[#0064e0] dark:text-sky-400">[필수]</span> 개인정보 수집 및 이용 동의
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setExpandPrivacyDetail((prev) => !prev)}
                    aria-label="개인정보 수집 및 이용 내용 보기"
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {expandPrivacyDetail ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {expandPrivacyDetail && (
                  <div className="px-3 py-2.5 bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 max-h-[170px] overflow-y-auto text-[11.5px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-2">
                    {PRIVACY_POLICY_SECTIONS.map((section) => (
                      <div key={section.title}>
                        <p className="font-bold text-slate-700 dark:text-slate-300">
                          {section.title}
                        </p>
                        <p>{section.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setShowConsentModal(false);
                  setConsentError(null);
                }}
                className="flex-1 h-[46px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[14px] font-bold cursor-pointer disabled:opacity-50"
              >
                취소
              </button>
              <button
                type="button"
                disabled={!allConsentsChecked || isSubmitting}
                onClick={() => {
                  if (consentRegisterIntent === 'google') {
                    void handleConfirmRegisterWithGoogle(false);
                  } else {
                    void handleConfirmRegisterAfterConsent();
                  }
                }}
                className="flex-[1.6] h-[46px] rounded-xl bg-[#0064e0] hover:bg-[#0055c4] disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 text-white text-[14px] font-bold transition-colors cursor-pointer"
              >
                {isSubmitting
                  ? '가입 처리 중...'
                  : consentRegisterIntent === 'google'
                  ? '동의하고 Google 계정 등록하기'
                  : '동의하고 회원가입 완료'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* UNREGISTERED GOOGLE ACCOUNT CONFIRM DIALOG */}
      {showUnregisteredGoogleDialog && (
        <div
          className="fixed inset-0 z-[80] bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4 animate-in fade-in duration-150"
          role="alertdialog"
          aria-modal="true"
          aria-label="신규 가입 확인"
          onClick={() => setShowUnregisteredGoogleDialog(false)}
        >
          <div
            className="w-full max-w-[380px] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700/80 shadow-2xl px-6 pt-6 pb-5 space-y-6 animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-left space-y-1">
              <p className="text-[15.5px] font-semibold text-slate-900 dark:text-slate-100 leading-relaxed">
                일치하는 회원이 없습니다.
              </p>
              <p className="text-[15px] font-medium text-slate-700 dark:text-slate-300 leading-relaxed">
                신규 가입 하시겠습니까?
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  setShowUnregisteredGoogleDialog(false);
                  switchMode('register');
                }}
                className="min-w-[68px] h-9 px-4 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] active:scale-[0.98] text-white text-[13.5px] font-semibold transition-all cursor-pointer"
              >
                확인
              </button>
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  setShowUnregisteredGoogleDialog(false);
                }}
                className="min-w-[68px] h-9 px-4 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 active:scale-[0.98] text-slate-700 dark:text-slate-200 text-[13.5px] font-semibold transition-all cursor-pointer"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REGISTRATION / GOOGLE LINK COMPLETE ALERT DIALOG */}
      {registrationDoneDialog && (
        <div
          className="fixed inset-0 z-[85] bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4 animate-in fade-in duration-150"
          role="alertdialog"
          aria-modal="true"
          aria-label="등록 완료 안내"
        >
          <div
            className="w-full max-w-[380px] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700/80 shadow-2xl px-6 pt-6 pb-5 space-y-6 animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-left space-y-1.5">
              <p className="text-[15.5px] font-semibold text-slate-900 dark:text-slate-100 leading-relaxed">
                {registrationDoneDialog.title}
              </p>
              {registrationDoneDialog.subtitle && (
                <p className="text-[13.5px] font-medium text-slate-600 dark:text-slate-400 leading-relaxed">
                  {registrationDoneDialog.subtitle}
                </p>
              )}
            </div>
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => {
                  soundEffects.playRacketHit();
                  const shouldCloseToMain = registrationDoneDialog.closeToMain;
                  setRegistrationDoneDialog(null);
                  if (shouldCloseToMain) {
                    resetRegisterForm();
                    onClose();
                    onRegistrationComplete?.();
                  }
                }}
                className="min-w-[68px] h-9 px-4 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] active:scale-[0.98] text-white text-[13.5px] font-semibold transition-all cursor-pointer"
              >
                확인
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MEMBER INFO PASSWORD / GOOGLE RE-AUTH PROMPT */}
      {showMemberInfoPasswordPrompt && authUser && (
        <div
          className="fixed inset-0 z-[82] bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4 animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
          aria-label="등록된 회원 정보 본인 확인"
          onClick={() => {
            if (!isVerifyingMemberInfoPassword) {
              setShowMemberInfoPasswordPrompt(false);
              setMemberInfoVerifyPassword('');
              setShowMemberInfoVerifyPassword(false);
              setMemberInfoVerifyError(null);
            }
          }}
        >
          <div
            className="w-full max-w-[380px] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700/80 shadow-2xl px-6 pt-6 pb-5 space-y-5 animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {isLocalUser ? (
              <form onSubmit={handleSubmitMemberInfoPasswordVerify} className="space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-sky-500/15 border border-blue-200/80 dark:border-sky-500/30 flex items-center justify-center text-[#0064e0] dark:text-sky-400 shrink-0">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div className="space-y-1 text-left">
                    <h3 className="text-[15.5px] font-bold text-slate-900 dark:text-slate-100">
                      비밀번호 확인
                    </h3>
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      등록된 회원 정보를 확인하고 수정하려면 회원의 비밀번호를 입력해주세요.
                    </p>
                  </div>
                </div>

                {memberInfoVerifyError && (
                  <div
                    role="alert"
                    className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12px] font-medium flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                    <span>{memberInfoVerifyError}</span>
                  </div>
                )}

                <div className="relative">
                  <input
                    id="member-info-verify-password"
                    type={showMemberInfoVerifyPassword ? 'text' : 'password'}
                    autoFocus
                    autoComplete="current-password"
                    value={memberInfoVerifyPassword}
                    onChange={(e) => {
                      setMemberInfoVerifyPassword(e.target.value);
                      if (memberInfoVerifyError) setMemberInfoVerifyError(null);
                    }}
                    placeholder="비밀번호 입력"
                    disabled={isVerifyingMemberInfoPassword}
                    className="w-full h-11 pl-3.5 pr-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-[14px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[#0064e0] focus:outline-none disabled:opacity-60"
                  />
                  <button
                    type="button"
                    aria-label={showMemberInfoVerifyPassword ? '비밀번호 숨기기' : '비밀번호 표시'}
                    onClick={() => setShowMemberInfoVerifyPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showMemberInfoVerifyPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isVerifyingMemberInfoPassword}
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setShowMemberInfoPasswordPrompt(false);
                      setMemberInfoVerifyPassword('');
                      setShowMemberInfoVerifyPassword(false);
                      setMemberInfoVerifyError(null);
                    }}
                    className="min-w-[68px] h-9 px-4 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[13.5px] font-semibold transition-all cursor-pointer disabled:opacity-50"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    disabled={isVerifyingMemberInfoPassword || !memberInfoVerifyPassword}
                    className="min-w-[76px] h-9 px-4 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] active:scale-[0.98] disabled:opacity-50 text-white text-[13.5px] font-semibold transition-all cursor-pointer"
                  >
                    {isVerifyingMemberInfoPassword ? '확인 중...' : '확인'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
                    <GoogleGIcon className="w-5 h-5" />
                  </div>
                  <div className="space-y-1 text-left">
                    <h3 className="text-[15.5px] font-bold text-slate-900 dark:text-slate-100">
                      Google 계정 본인 확인
                    </h3>
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      등록된 회원 정보를 확인하고 수정하려면 현재 로그인된 Google 계정으로 본인 확인을 진행해주세요.
                    </p>
                  </div>
                </div>

                {memberInfoVerifyError && (
                  <div
                    role="alert"
                    className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[12px] font-medium flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                    <span>{memberInfoVerifyError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isVerifyingMemberInfoPassword}
                    onClick={() => {
                      soundEffects.playRacketHit();
                      setShowMemberInfoPasswordPrompt(false);
                      setMemberInfoVerifyError(null);
                    }}
                    className="min-w-[68px] h-9 px-4 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[13.5px] font-semibold transition-all cursor-pointer disabled:opacity-50"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={isVerifyingMemberInfoPassword}
                    onClick={() => void handleReauthGoogleForMemberInfo()}
                    className="h-9 px-4 rounded-lg bg-[#0064e0] hover:bg-[#0055c4] active:scale-[0.98] disabled:opacity-50 text-white text-[13.5px] font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <GoogleGIcon className="w-4 h-4 bg-white rounded-full p-0.5" />
                    <span>{isVerifyingMemberInfoPassword ? '확인 중...' : 'Google 본인 확인'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
