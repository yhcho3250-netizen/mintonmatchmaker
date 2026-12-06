import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  MatchOptions,
  MatchmakingMode,
  GenderPriority,
  MasterMember,
  Player,
  enforceGuestMatchOptions,
  getEffectiveGenderPriority,
} from '../types';
import {
  X,
  Shuffle,
  Scale,
  Award,
  Check,
  Settings,
  RotateCcw,
  Volume2,
  VolumeX,
  HardDrive,
  Download,
  Upload,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Lock,
} from 'lucide-react';
import { soundEffects } from '../utils/audio';
import { AuthUser } from '../utils/authStorage';
import {
  DEVICE_STORAGE_KEYS,
  exportDataToDeviceFile,
  getDefaultBackupFileName,
  parseAndRestoreDeviceBackupJson,
} from '../utils/deviceStorage';
import { useBackHandler } from '../utils/backHandler';

interface GenerateModalProps {
  isOpen: boolean;
  onClose: () => void;
  options: MatchOptions;
  onOptionsChange: (newOptions: MatchOptions) => void;
  activePlayersCount: number;
  onGenerateTestPlayers?: () => void;
  onOpenResetModal?: () => void;
  masterMembers?: MasterMember[];
  onUpdateMasterMembers?: (members: MasterMember[]) => void;
  currentPlayers?: Player[];
  onUpdatePlayers?: (players: Player[]) => void;
  isLoggedIn?: boolean;
  authUser?: AuthUser | null;
  onRequireLoginAlert?: () => void;
  onForceSync?: () => Promise<{ ok: boolean; offline?: boolean } | void> | void;
  onDataRestored?: () => void;
}

export const GenerateModal: React.FC<GenerateModalProps> = ({
  isOpen,
  onClose,
  options,
  onOptionsChange,
  activePlayersCount,
  onOpenResetModal,
  isLoggedIn = false,
  authUser = null,
  onRequireLoginAlert,
  onForceSync,
  onDataRestored,
}) => {
  // Local draft options so changes are only committed when clicking 저장 (Save)
  // and discarded when clicking 취소 (Cancel) or closing the modal
  const [draftOptions, setDraftOptions] = useState<MatchOptions>(() =>
    enforceGuestMatchOptions(options, isLoggedIn, options.courtCount)
  );

  // Fullscreen state synced with browser events across all menus
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => {
    return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
  });

  // Sound state synced with soundEffects controller & deviceStorage across all menus
  const [isSoundEnabled, setIsSoundEnabled] = useState<boolean>(() => {
    return soundEffects.isEnabled();
  });
  const initialSoundEnabledRef = useRef<boolean>(soundEffects.isEnabled());
  const prevIsOpenRef = useRef<boolean>(false);
  const [testPlayersNotice, setTestPlayersNotice] = useState<string | null>(null);
  const [storageBusy, setStorageBusy] = useState<'save' | 'load' | null>(null);
  const [storageNotice, setStorageNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      setDraftOptions(enforceGuestMatchOptions(options, isLoggedIn, options.courtCount));
      setIsFullscreen(Boolean(document.fullscreenElement));
      const currentSound = soundEffects.isEnabled();
      setIsSoundEnabled(currentSound);
      initialSoundEnabledRef.current = currentSound;
      setTestPlayersNotice(null);
      setStorageNotice(null);
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen, options, isLoggedIn]);

  useEffect(() => {
    if (isOpen) {
      setDraftOptions((prev) =>
        prev.courtCount !== options.courtCount
          ? { ...prev, courtCount: options.courtCount }
          : prev
      );
    }
  }, [isOpen, options.courtCount]);

  useEffect(() => {
    return soundEffects.subscribe((enabled) => {
      setIsSoundEnabled(enabled);
    });
  }, []);

  useBackHandler(() => {
    if (!isOpen) return false;
    soundEffects.setEnabled(initialSoundEnabledRef.current);
    onClose();
    return true;
  }, isOpen);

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

  const handleCancel = useCallback(() => {
    if (soundEffects.isEnabled() !== initialSoundEnabledRef.current) {
      soundEffects.setEnabled(initialSoundEnabledRef.current);
      setIsSoundEnabled(initialSoundEnabledRef.current);
    }
    setDraftOptions(enforceGuestMatchOptions(options, isLoggedIn, options.courtCount));
    setTestPlayersNotice(null);
    soundEffects.playRacketHit();
    onClose();
  }, [options, isLoggedIn, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleCancel]);

  if (!isOpen) return null;

  const maxPlayableCourts = Math.floor(activePlayersCount / 4);

  const handleToggleFullscreen = async () => {
    soundEffects.playRacketHit();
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
    } catch (err) {
      console.error('Fullscreen toggle failed:', err);
    }
  };

  const handleToggleSound = () => {
    const next = soundEffects.toggle();
    setIsSoundEnabled(next);
  };

  const triggerLockedOptionAlert = () => {
    if (onRequireLoginAlert) {
      onRequireLoginAlert();
    } else {
      soundEffects.playScorePoint();
    }
  };

  const handleModeChange = (mode: MatchmakingMode) => {
    if (!isLoggedIn && mode !== 'balanced') {
      triggerLockedOptionAlert();
      return;
    }
    soundEffects.playRacketHit();
    setDraftOptions((prev) => ({ ...prev, mode }));
  };

  const handleGenderPriorityToggle = (target: Exclude<GenderPriority, 'none'>) => {
    if (!isLoggedIn) {
      triggerLockedOptionAlert();
      return;
    }
    soundEffects.playRacketHit();
    setDraftOptions((prev) => {
      const current = getEffectiveGenderPriority(prev);
      return {
        ...prev,
        genderPriority: current === target ? 'none' : target,
      };
    });
  };

  const effectiveDraft = enforceGuestMatchOptions(draftOptions, isLoggedIn, options.courtCount);
  const activeGenderPriority = getEffectiveGenderPriority(effectiveDraft);

  const readTextFromFile = (file: File): Promise<string> => {
    if (typeof file.text === 'function') {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
      reader.readAsText(file, 'utf-8');
    });
  };

  const handleExportDeviceFile = async () => {
    if (!isLoggedIn || storageBusy) return;
    soundEffects.playRacketHit();
    setStorageBusy('save');
    setStorageNotice(null);

    try {
      const memberLabel = authUser?.displayName || authUser?.identifier || '';
      const fileName = getDefaultBackupFileName(new Date(), memberLabel);

      // 최신 상태를 로그인 회원 서버 DB와 먼저 동기화
      await onForceSync?.();

      const exported = await exportDataToDeviceFile(
        fileName,
        undefined,
        authUser
          ? {
              userId: authUser.id,
              displayName: authUser.displayName,
              identifier: authUser.identifier,
            }
          : undefined
      );

      if (exported) {
        soundEffects.playWhistle();
        setStorageNotice({
          type: 'success',
          text: memberLabel
            ? `${memberLabel} 데이터를 기기 파일(${fileName})로 저장했습니다.`
            : `앱 데이터를 기기 파일(${fileName})로 저장했습니다.`,
        });
      }
    } catch {
      setStorageNotice({
        type: 'error',
        text: '기기 파일 저장 중 오류가 발생했습니다. 다시 시도해주세요.',
      });
    } finally {
      setStorageBusy(null);
    }
  };

  const handleClickImportDeviceFile = () => {
    if (!isLoggedIn || storageBusy) return;
    soundEffects.playRacketHit();
    setStorageNotice(null);
    fileInputRef.current?.click();
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isLoggedIn) return;

    setStorageBusy('load');
    setStorageNotice(null);

    try {
      const rawText = await readTextFromFile(file);
      const restored = parseAndRestoreDeviceBackupJson(rawText);

      if (!restored.success) {
        setStorageNotice({
          type: 'error',
          text: restored.message,
        });
        return;
      }

      // 복원된 옵션/사운드 설정이 있으면 현재 모달 드래프트에도 즉시 반영
      if (DEVICE_STORAGE_KEYS.OPTIONS in restored.restoredKeys) {
        try {
          const parsedOpt = JSON.parse(restored.restoredKeys[DEVICE_STORAGE_KEYS.OPTIONS]);
          if (parsedOpt && typeof parsedOpt === 'object') {
            setDraftOptions((prev) => ({ ...prev, ...parsedOpt }));
          }
        } catch {
          // ignore
        }
      }
      if (DEVICE_STORAGE_KEYS.SOUND_ENABLED in restored.restoredKeys) {
        const nextSound = soundEffects.isEnabled();
        setIsSoundEnabled(nextSound);
        initialSoundEnabledRef.current = nextSound;
      }

      // 복원된 전체 데이터를 즉시 해당 로그인 회원의 서버 DB에 동기화 (SSE · QR 실시간 현황판 · 관리자 DB 즉시 반영)
      const syncResult = await onForceSync?.();
      onDataRestored?.();

      const memberLabel = authUser?.displayName || authUser?.identifier || '회원';
      const summaryParts: string[] = [];
      if (restored.summary) {
        if (restored.summary.memberCount > 0) {
          summaryParts.push(`전체회원 ${restored.summary.memberCount}명`);
        }
        if (restored.summary.playerCount > 0) {
          summaryParts.push(`참가자 ${restored.summary.playerCount}명`);
        }
        if (restored.summary.courtCount > 0) {
          summaryParts.push(`코트 ${restored.summary.courtCount}개`);
        }
        if (restored.summary.historyCount > 0) {
          summaryParts.push(`대진 ${restored.summary.historyCount}건`);
        }
        if (restored.summary.workoutDayCount > 0) {
          summaryParts.push(`운동기록 ${restored.summary.workoutDayCount}일`);
        }
      }
      const detailSuffix = summaryParts.length > 0 ? ` (${summaryParts.join(' · ')})` : '';
      if (syncResult && typeof syncResult === 'object' && !syncResult.ok) {
        setStorageNotice({
          type: 'error',
          text: `기기 파일은 불러왔으나 ${memberLabel} 계정 동기화에 실패했습니다. 다시 로그인 후 시도해주세요.${detailSuffix}`,
        });
        return;
      }

      const syncedSuffix =
        syncResult && typeof syncResult === 'object' && syncResult.offline
          ? `기기에 반영되었습니다 (온라인 연결 시 자동 동기화)`
          : `${memberLabel} 계정에 반영되었습니다`;

      soundEffects.playWhistle();
      setStorageNotice({
        type: 'success',
        text: `기기 파일을 불러와 ${syncedSuffix}${detailSuffix}`,
      });
    } catch {
      setStorageNotice({
        type: 'error',
        text: '선택한 파일을 읽지 못했습니다. 올바른 JSON 백업 파일인지 확인해주세요.',
      });
    } finally {
      setStorageBusy(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const committedOptions: MatchOptions = enforceGuestMatchOptions(
      {
        ...draftOptions,
        courtCount: options.courtCount,
      },
      isLoggedIn,
      options.courtCount
    );
    initialSoundEnabledRef.current = soundEffects.isEnabled();
    onOptionsChange(committedOptions);
    setTestPlayersNotice(null);
    soundEffects.playWhistle();
    onClose();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
        onClick={handleCancel}
      >
      <div
        className="w-full max-w-lg max-h-[92vh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-100/60 dark:bg-slate-950/60 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                옵션 설정
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                복식 조 편성 알고리즘 및 코트 운영 방식을 설정합니다
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Content & Fixed Footer */}
        <form onSubmit={handleSubmit} className="flex-1 flex flex-col overflow-hidden">
          <div className="p-4 sm:p-6 space-y-4 sm:space-y-5 overflow-y-auto flex-1">
            {/* Active Player & Court Sync Status Alert */}
            <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">현재 출전 가능 인원</span>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-900 dark:text-white tabular-nums font-mono">
                    {activePlayersCount}명
                  </span>
                  {activePlayersCount >= 4 && (
                    <>
                      <span className="text-slate-600">·</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        최대 {maxPlayableCourts}코트 동시 운영 가능
                      </span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
                <span className="text-slate-500 dark:text-slate-400">실시간 연동 운영 코트</span>
                <span className="text-amber-700 dark:text-amber-300 font-semibold font-mono">
                  {options.courtCount}개 코트
                </span>
              </div>
            </div>

            {/* Mode Selector */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                복식 조 편성 방식 (알고리즘)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* Random Mode */}
                <button
                  type="button"
                  onClick={() => handleModeChange('random')}
                  aria-disabled={!isLoggedIn}
                  data-locked-option={!isLoggedIn ? 'true' : undefined}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                    !isLoggedIn
                      ? 'bg-slate-100/50 dark:bg-slate-950/50 border-slate-200/80 dark:border-slate-800/80 text-slate-400 dark:text-slate-500 opacity-75 hover:border-amber-400/50'
                      : effectiveDraft.mode === 'random'
                      ? 'bg-emerald-500/15 border-emerald-400 text-slate-900 dark:text-white ring-1 ring-emerald-400 shadow-sm'
                      : 'bg-slate-100/60 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 font-bold text-xs">
                        <Shuffle className={`w-3.5 h-3.5 ${!isLoggedIn ? 'text-slate-400 dark:text-slate-500' : 'text-emerald-600 dark:text-emerald-400'}`} />
                        <span>완전 랜덤</span>
                      </div>
                      {!isLoggedIn ? (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-md">
                          <Lock className="w-2.5 h-2.5" />
                        </span>
                      ) : effectiveDraft.mode === 'random' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : null}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                      무작위 추첨 (성비 불균형 시 3:1 경기 허용)
                    </div>
                  </div>
                  <div className="mt-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-800/80">
                    <span className={`inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                      !isLoggedIn
                        ? 'text-slate-500 dark:text-slate-400 bg-slate-200/50 dark:bg-slate-800/60 border-slate-300/60 dark:border-slate-700/60'
                        : 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                    }`}>
                      혼복 비율: 15게임당 3~4.5게임 (약 25%)
                    </span>
                  </div>
                </button>

                {/* Balanced Mode */}
                <button
                  type="button"
                  onClick={() => handleModeChange('balanced')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                    effectiveDraft.mode === 'balanced'
                      ? 'bg-emerald-500/15 border-emerald-400 text-slate-900 dark:text-white ring-1 ring-emerald-400 shadow-sm'
                      : 'bg-slate-100/60 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 font-bold text-xs">
                        <Scale className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>실력 밸런스</span>
                      </div>
                      {effectiveDraft.mode === 'balanced' && (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                      급수(A~E조)를 고려해 박빙 경기
                    </div>
                  </div>
                  <div className="mt-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-800/80">
                    <span className="inline-block text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 rounded">
                      급수 균형: 팀 합산 점수 차이 최소화
                    </span>
                  </div>
                </button>

                {/* Skill First Mode */}
                <button
                  type="button"
                  onClick={() => handleModeChange('skill_first')}
                  aria-disabled={!isLoggedIn}
                  data-locked-option={!isLoggedIn ? 'true' : undefined}
                  className={`sm:col-span-2 p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                    !isLoggedIn
                      ? 'bg-slate-100/50 dark:bg-slate-950/50 border-slate-200/80 dark:border-slate-800/80 text-slate-400 dark:text-slate-500 opacity-75 hover:border-amber-400/50'
                      : effectiveDraft.mode === 'skill_first'
                      ? 'bg-emerald-500/15 border-emerald-400 text-slate-900 dark:text-white ring-1 ring-emerald-400 shadow-sm'
                      : 'bg-slate-100/60 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5 font-bold text-xs">
                        <Award className={`w-3.5 h-3.5 ${!isLoggedIn ? 'text-slate-400 dark:text-slate-500' : 'text-emerald-600 dark:text-emerald-400'}`} />
                        <span>실력 우선</span>
                      </div>
                      {!isLoggedIn ? (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-md">
                          <Lock className="w-2.5 h-2.5" />
                        </span>
                      ) : effectiveDraft.mode === 'skill_first' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : null}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                      같은 급수 최우선 배정 (같은 급수 부족 시 한 급수 위·아래 상대와 배정/진행)
                    </div>
                  </div>
                  <div className="mt-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-800/80">
                    <span className={`inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                      !isLoggedIn
                        ? 'text-slate-500 dark:text-slate-400 bg-slate-200/50 dark:bg-slate-800/60 border-slate-300/60 dark:border-slate-700/60'
                        : 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                    }`}>
                      급수 우선: 동일 급수 → ±1급수 인접 매칭
                    </span>
                  </div>
                </button>
              </div>

              {/* Gender Priority Toggleable Check Buttons (복식우선 / 혼복우선, 중복 선택 불가) */}
              <div className="mt-2 space-y-1">
                <div
                  role="group"
                  aria-label="종목 우선 선택"
                  className="grid grid-cols-2 gap-1.5"
                >
                  {(
                    [
                      { value: 'same_gender_first', label: '복식우선' },
                      { value: 'mixed_first', label: '혼복우선' },
                    ] as const
                  ).map((item) => {
                    const isChecked = isLoggedIn && activeGenderPriority === item.value;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        role="checkbox"
                        aria-checked={isChecked}
                        aria-disabled={!isLoggedIn}
                        data-locked-option={!isLoggedIn ? 'true' : undefined}
                        onClick={() => handleGenderPriorityToggle(item.value)}
                        className={`px-2 py-1 rounded-lg border text-[11px] font-semibold leading-tight transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                          !isLoggedIn
                            ? 'bg-slate-100/50 dark:bg-slate-950/50 border-slate-200/80 dark:border-slate-800/80 text-slate-400 dark:text-slate-500 opacity-80 hover:border-amber-400/50'
                            : isChecked
                            ? 'bg-emerald-500/15 border-emerald-400 text-slate-900 dark:text-white ring-1 ring-emerald-400/70 shadow-sm'
                            : 'bg-slate-100/60 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded flex items-center justify-center shrink-0 border transition-colors ${
                            !isLoggedIn
                              ? 'bg-amber-500/10 border-amber-500/35 text-amber-600 dark:text-amber-400'
                              : isChecked
                              ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                              : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {!isLoggedIn ? (
                            <Lock className="w-2.5 h-2.5" />
                          ) : isChecked ? (
                            <Check className="w-2.5 h-2.5 stroke-[3]" />
                          ) : null}
                        </span>
                        <span className="whitespace-nowrap">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight px-0.5">
                  {activeGenderPriority === 'same_gender_first'
                    ? '• 복식우선: 남복·여복 전용 편성 (혼합복식 배제, 다시 클릭하면 해제)'
                    : activeGenderPriority === 'mixed_first'
                    ? '• 혼복우선: 남녀 혼합복식(2남 2여) 전용 편성 (남복·여복 배제, 다시 클릭하면 해제)'
                    : '• 미선택: 선택한 알고리즘 기본 비율로 남복·여복·혼복 편성'}
                </p>
              </div>
            </div>

            {/* Additional Options */}
            <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label
                onClick={(e) => {
                  if (!isLoggedIn) {
                    e.preventDefault();
                    triggerLockedOptionAlert();
                  }
                }}
                data-locked-option={!isLoggedIn ? 'true' : undefined}
                className={`flex items-center justify-between gap-2.5 text-xs cursor-pointer rounded-lg py-0.5 transition-colors ${
                  !isLoggedIn
                    ? 'text-slate-400 dark:text-slate-500'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={isLoggedIn ? effectiveDraft.avoidConsecutiveRests : false}
                    onChange={(e) => {
                      if (!isLoggedIn) {
                        e.preventDefault();
                        triggerLockedOptionAlert();
                        return;
                      }
                      soundEffects.playRacketHit();
                      setDraftOptions((prev) => ({
                        ...prev,
                        avoidConsecutiveRests: e.target.checked,
                      }));
                    }}
                    className={`w-4 h-4 rounded border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-emerald-500 focus:ring-emerald-400 shrink-0 ${
                      !isLoggedIn ? 'opacity-50 pointer-events-none' : ''
                    }`}
                  />
                  <span>직전 경기 휴식자 우선 출전 (연속 대기 방지)</span>
                </span>
                {!isLoggedIn && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-md shrink-0">
                    <Lock className="w-2.5 h-2.5" />
                  </span>
                )}
              </label>

              <label
                onClick={(e) => {
                  if (!isLoggedIn) {
                    e.preventDefault();
                    triggerLockedOptionAlert();
                  }
                }}
                data-locked-option={!isLoggedIn ? 'true' : undefined}
                className={`flex items-center justify-between gap-2.5 text-xs cursor-pointer rounded-lg py-0.5 transition-colors ${
                  !isLoggedIn
                    ? 'text-slate-400 dark:text-slate-500'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={isLoggedIn ? effectiveDraft.avoidDuplicatePartners : false}
                    onChange={(e) => {
                      if (!isLoggedIn) {
                        e.preventDefault();
                        triggerLockedOptionAlert();
                        return;
                      }
                      soundEffects.playRacketHit();
                      setDraftOptions((prev) => ({
                        ...prev,
                        avoidDuplicatePartners: e.target.checked,
                      }));
                    }}
                    className={`w-4 h-4 rounded border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-emerald-500 focus:ring-emerald-400 shrink-0 ${
                      !isLoggedIn ? 'opacity-50 pointer-events-none' : ''
                    }`}
                  />
                  <span>이전 배정 경기와 중복 방지</span>
                </span>
                {!isLoggedIn && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-md shrink-0">
                    <Lock className="w-2.5 h-2.5" />
                  </span>
                )}
              </label>
            </div>

            {/* App Data Storage (Logged-in Member DB <-> Device File Export / Import) */}
            {isLoggedIn && (
              <div className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <HardDrive className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap leading-none">
                    앱 데이터 저장
                  </span>
                  {authUser?.displayName && (
                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 rounded truncate max-w-[140px] leading-none">
                      {authUser.displayName}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-1.5 w-full">
                  <button
                    type="button"
                    onClick={handleExportDeviceFile}
                    disabled={storageBusy !== null}
                    className="w-full h-7 px-2.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-200 text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {storageBusy === 'save' ? (
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    ) : (
                      <Download className="w-3 h-3 shrink-0" />
                    )}
                    <span>기기 파일 저장</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleClickImportDeviceFile}
                    disabled={storageBusy !== null}
                    className="w-full h-7 px-2.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-700 dark:text-sky-300 hover:text-sky-800 dark:hover:text-sky-200 text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {storageBusy === 'load' ? (
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    ) : (
                      <Upload className="w-3 h-3 shrink-0" />
                    )}
                    <span>기기 파일 불러오기</span>
                  </button>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json,.txt,text/plain"
                  onChange={handleImportFileChange}
                  className="hidden"
                />

                {storageNotice && (
                  <div
                    className={`p-2 rounded-lg border text-[11px] flex items-start justify-between gap-2 ${
                      storageNotice.type === 'success'
                        ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-800 dark:text-emerald-200'
                        : 'bg-rose-500/10 border-rose-500/35 text-rose-800 dark:text-rose-200'
                    }`}
                  >
                    <div className="flex items-start gap-1.5 min-w-0">
                      {storageNotice.type === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      )}
                      <span className="leading-snug break-words">{storageNotice.text}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStorageNotice(null)}
                      className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-0.5 shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {testPlayersNotice && (
              <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs flex items-center justify-between gap-2">
                <span>{testPlayersNotice}</span>
                <button
                  type="button"
                  onClick={() => setTestPlayersNotice(null)}
                  className="text-amber-700 dark:text-amber-300 hover:text-slate-900 dark:hover:text-white p-0.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Fixed Footer Actions: Single-row alignment for Reset + Sound (Left) & Cancel + Save (Right) */}
          <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-950/80 flex flex-row flex-nowrap items-center justify-between gap-2 shrink-0 overflow-x-auto no-scrollbar">
            {/* Bottom-left: Reset Button + Sound Button */}
            <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
              {/* 초기화 버튼 */}
              {onOpenResetModal && (
                <button
                  type="button"
                  onClick={() => {
                    soundEffects.playRacketHit();
                    onClose();
                    onOpenResetModal();
                  }}
                  title="데이터 초기화"
                  aria-label="데이터 초기화"
                  className="px-3 h-9 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 bg-slate-100/90 dark:bg-slate-800/90 hover:bg-rose-500/15 border border-slate-300/80 dark:border-slate-700/80 hover:border-rose-500/40 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-sm active:scale-95 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                  <span>초기화</span>
                </button>
              )}

              {/* 소리 켜기/끄기 버튼 (초기화 버튼 오른쪽) */}
              <button
                type="button"
                onClick={handleToggleSound}
                title={isSoundEnabled ? '소리 켜짐 (클릭하여 소리 끄기)' : '소리 꺼짐 (클릭하여 소리 켜기)'}
                aria-label={isSoundEnabled ? '소리 끄기' : '소리 켜기'}
                aria-pressed={isSoundEnabled}
                className={`w-9 h-9 rounded-xl border transition-all flex items-center justify-center cursor-pointer shadow-sm active:scale-95 shrink-0 ${
                  isSoundEnabled
                    ? 'bg-slate-100/90 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 border-slate-300/80 dark:border-slate-700/80 hover:border-emerald-500/50'
                    : 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 border-rose-500/40'
                }`}
              >
                {isSoundEnabled ? (
                  <Volume2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <VolumeX className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                )}
              </button>
            </div>

            {/* Bottom-right: Cancel & Save Buttons */}
            <div className="flex items-center justify-end gap-1 sm:gap-2 flex-nowrap shrink-0">
              <button
                type="button"
                onClick={handleCancel}
                className="px-2.5 sm:px-3.5 h-9 text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                취소
              </button>
              <button
                type="submit"
                className="px-3.5 sm:px-5 h-9 text-[11px] sm:text-xs font-bold rounded-xl shadow-lg active:scale-98 transition-all flex items-center justify-center gap-1 cursor-pointer bg-emerald-400 hover:bg-emerald-300 text-slate-950 shadow-emerald-500/20 whitespace-nowrap shrink-0"
              >
                <Check className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />
                <span>저장</span>
              </button>
            </div>
          </div>
        </form>
      </div>
      </div>
    </>
  );
};
