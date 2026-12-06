export type BirthDateAgeGroup = '10대' | '20대' | '30대' | '40대' | '50대' | '60대 이상';

export const MIN_BIRTH_YEAR = 1920;

export function sanitizeBirthDateDigits(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(Math.trunc(raw)).replace(/\D/g, '').slice(0, 8);
  }
  if (typeof raw !== 'string') return '';
  return raw.replace(/\D/g, '').slice(0, 8);
}

export function calcAgeGroupFromBirthYear(
  year: number,
  referenceDate: Date = new Date()
): BirthDateAgeGroup {
  const age = referenceDate.getFullYear() - year;
  if (age < 20) return '10대';
  if (age < 30) return '20대';
  if (age < 40) return '30대';
  if (age < 50) return '40대';
  if (age < 60) return '50대';
  return '60대 이상';
}

export type BirthDateValidationResult =
  | {
      valid: true;
      birthDate: string;
      birthYear: number;
      month: number;
      day: number;
      ageGroup: BirthDateAgeGroup;
    }
  | {
      valid: false;
      message: string;
    };

export function validateBirthDate8(
  raw: unknown,
  referenceDate: Date = new Date()
): BirthDateValidationResult {
  const trimmed =
    typeof raw === 'string'
      ? raw.trim()
      : typeof raw === 'number' && Number.isInteger(raw)
      ? String(raw)
      : '';

  if (!trimmed) {
    return {
      valid: false,
      message: '생년월일 8자리 숫자를 입력해주세요. (예: 19900515)',
    };
  }

  if (!/^\d{8}$/.test(trimmed)) {
    return {
      valid: false,
      message: '생년월일은 숫자 8자리(YYYYMMDD)로 입력해주세요. (예: 19900515)',
    };
  }

  const year = Number(trimmed.slice(0, 4));
  const month = Number(trimmed.slice(4, 6));
  const day = Number(trimmed.slice(6, 8));
  const currentYear = referenceDate.getFullYear();

  if (year < MIN_BIRTH_YEAR || year > currentYear) {
    return {
      valid: false,
      message: `출생연도는 ${MIN_BIRTH_YEAR}년~${currentYear}년 사이로 입력해주세요.`,
    };
  }

  if (month < 1 || month > 12) {
    return {
      valid: false,
      message: '올바른 월(01~12)을 입력해주세요.',
    };
  }

  const calendarDate = new Date(year, month - 1, day);
  if (
    calendarDate.getFullYear() !== year ||
    calendarDate.getMonth() !== month - 1 ||
    calendarDate.getDate() !== day
  ) {
    return {
      valid: false,
      message: '존재하지 않는 날짜입니다. 생년월일을 다시 확인해주세요.',
    };
  }

  const todayYmd =
    referenceDate.getFullYear() * 10000 +
    (referenceDate.getMonth() + 1) * 100 +
    referenceDate.getDate();
  const inputYmd = year * 10000 + month * 100 + day;

  if (inputYmd > todayYmd) {
    return {
      valid: false,
      message: '오늘 이후의 미래 날짜는 입력할 수 없습니다.',
    };
  }

  return {
    valid: true,
    birthDate: trimmed,
    birthYear: year,
    month,
    day,
    ageGroup: calcAgeGroupFromBirthYear(year, referenceDate),
  };
}

export function formatBirthDateDisplay(
  birthDate?: string,
  birthYear?: number,
  options?: {
    style?: 'dot' | 'korean';
    legacySuffix?: '년' | '년생';
    emptyFallback?: string;
  }
): string {
  const style = options?.style ?? 'dot';
  const legacySuffix = options?.legacySuffix ?? '년';
  const emptyFallback = options?.emptyFallback ?? '-';

  if (typeof birthDate === 'string' && /^\d{8}$/.test(birthDate.trim())) {
    const clean = birthDate.trim();
    const y = clean.slice(0, 4);
    const m = clean.slice(4, 6);
    const d = clean.slice(6, 8);
    if (style === 'korean') {
      return `${y}년 ${m}월 ${d}일`;
    }
    return `${y}.${m}.${d}`;
  }

  if (typeof birthYear === 'number' && Number.isInteger(birthYear) && birthYear >= MIN_BIRTH_YEAR) {
    return `${birthYear}${legacySuffix}`;
  }

  return emptyFallback;
}
