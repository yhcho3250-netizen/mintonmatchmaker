export interface MemberIntroFields {
  introRegion?: string;
  introClub?: string;
  introJoinSource?: string;
  introMessage?: string;
}

export const MEMBER_INTRO_LIMITS = {
  introRegion: 60,
  introClub: 80,
  introJoinSource: 120,
  introMessage: 1000,
} as const;

export const MEMBER_INTRO_PLACEHOLDER =
  '지역, 모임, 가입된 계기, 하고 싶은 말 등을 자유롭게 적어주세요.';

function sanitizeSingleLineText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // Strip control characters and collapse line breaks into spaces for single-line fields
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1F\x7F]/g, '')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLen);
}

function sanitizeMultilineText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLen);
}

export function sanitizeMemberIntroFields(raw: {
  introRegion?: unknown;
  introClub?: unknown;
  introJoinSource?: unknown;
  introMessage?: unknown;
} | null | undefined): MemberIntroFields {
  if (!raw || typeof raw !== 'object') return {};
  return {
    introRegion: sanitizeSingleLineText(raw.introRegion, MEMBER_INTRO_LIMITS.introRegion),
    introClub: sanitizeSingleLineText(raw.introClub, MEMBER_INTRO_LIMITS.introClub),
    introJoinSource: sanitizeSingleLineText(
      raw.introJoinSource,
      MEMBER_INTRO_LIMITS.introJoinSource
    ),
    introMessage: sanitizeMultilineText(raw.introMessage, MEMBER_INTRO_LIMITS.introMessage),
  };
}

/**
 * Returns a single unified introduction string.
 * Gracefully merges any legacy split fields (introRegion/introClub/introJoinSource)
 * with introMessage so older records remain readable without losing data.
 */
export function composeMemberIntroText(member: MemberIntroFields | null | undefined): string {
  if (!member) return '';
  const legacyParts: string[] = [];
  if (member.introRegion?.trim()) legacyParts.push(`지역: ${member.introRegion.trim()}`);
  if (member.introClub?.trim()) legacyParts.push(`모임: ${member.introClub.trim()}`);
  if (member.introJoinSource?.trim()) {
    legacyParts.push(`가입된 계기: ${member.introJoinSource.trim()}`);
  }
  const message = member.introMessage?.trim() || '';
  if (legacyParts.length === 0) return message;
  if (!message) return legacyParts.join('\n');
  return `${legacyParts.join('\n')}\n\n${message}`;
}

export function hasAnyMemberIntro(member: MemberIntroFields | null | undefined): boolean {
  return composeMemberIntroText(member).length > 0;
}
