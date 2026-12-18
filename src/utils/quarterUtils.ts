/**
 * @file quarterUtils.ts
 * @description 시스템의 정기 안전보건점검 최초 운영 분기(2026년 3분기) 기준 관리, 
 *              분기 숫자 비교, 동적 분기 목록 생성 및 KST 기준 분기 계산 공통 유틸리티 모듈입니다.
 */

import { logFunctionCall } from './logger';

/** 최초 시스템 운영 개시 연도 */
export const INSPECTION_OPERATION_START_YEAR = 2026;

/** 최초 시스템 운영 개시 분기 (3분기) */
export const INSPECTION_OPERATION_START_QUARTER = 3;

/** 최초 시스템 운영 개시 설정 객체 */
export const INSPECTION_OPERATION_START = {
  year: INSPECTION_OPERATION_START_YEAR,
  quarter: INSPECTION_OPERATION_START_QUARTER,
};

/**
 * 연도와 분기를 단일 정수 인덱스로 변환하여 대소 비교를 정확하게 수행합니다.
 * 예: 2026년 3분기 = 2026 * 4 + 3 = 8107
 * 
 * @param {number} year - 연도 (예: 2026)
 * @param {number} quarter - 분기 (1~4)
 * @returns {number} 정수화된 분기 인덱스
 */
export function getQuarterIndex(year: number, quarter: number): number {
  return year * 4 + quarter;
}

/**
 * 특정 연도/분기가 기준 연도/분기 이상(동일하거나 이후)인지 판별합니다.
 * 
 * @param {number} year - 대상 연도
 * @param {number} quarter - 대상 분기
 * @param {number} startYear - 기준 연도 (기본값 2026)
 * @param {number} startQuarter - 기준 분기 (기본값 3)
 * @returns {boolean} 기준 이후 여부
 */
export function isQuarterOnOrAfter(
  year: number,
  quarter: number,
  startYear: number = INSPECTION_OPERATION_START_YEAR,
  startQuarter: number = INSPECTION_OPERATION_START_QUARTER
): boolean {
  return getQuarterIndex(year, quarter) >= getQuarterIndex(startYear, startQuarter);
}

/**
 * 분기 문자열("2026년 3분기", "2026-Q3", "2026Q3" 등)을 연도와 분기 숫자로 정밀 파싱합니다.
 * 
 * @param {string} qStr - 파싱 대상 분기 문자열
 * @returns {{ year: number; quarter: number } | null} 파싱된 연도 및 분기 객체
 */
export function parseQuarter(qStr: string): { year: number; quarter: number } | null {
  if (!qStr || typeof qStr !== 'string') return null;
  
  // 1. "2026년 3분기" 또는 "2026년 3 분기" 형태
  let match = qStr.match(/^(\d{4})년\s*(\d)분기$/);
  if (match) {
    return { year: parseInt(match[1], 10), quarter: parseInt(match[2], 10) };
  }

  // 2. "2026-Q3" 또는 "2026-q3" 형태
  match = qStr.match(/^(\d{4})-Q(\d)$/i);
  if (match) {
    return { year: parseInt(match[1], 10), quarter: parseInt(match[2], 10) };
  }

  // 3. "2026Q3" 형태
  match = qStr.match(/^(\d{4})Q(\d)$/i);
  if (match) {
    return { year: parseInt(match[1], 10), quarter: parseInt(match[2], 10) };
  }

  // 4. "2026_3", "2026-3", "2026/3" 형태
  match = qStr.match(/^(\d{4})[_\-\/](\d)$/);
  if (match) {
    const q = parseInt(match[2], 10);
    if (q >= 1 && q <= 4) {
      return { year: parseInt(match[1], 10), quarter: q };
    }
  }

  return null;
}

/**
 * 정규화된 분기 객체 타입 정의
 */
export type NormalizedQuarter = {
  year: number;
  quarter: 1 | 2 | 3 | 4;
  key: string;   // 예: "2026-Q3"
  label: string; // 예: "2026년 3분기"
};

/**
 * 다양한 연도/분기 표현("2026년 3분기", "2026-Q3", "2026Q3", {year: 2026, quarter: 3} 등)을
 * 표준화된 NormalizedQuarter 형태(key: "2026-Q3", label: "2026년 3분기")로 통일 정규화합니다.
 * 
 * @param {unknown} yearValue - 연도, 분기 문자열, 또는 분기 파싱 대상 객체
 * @param {unknown} [quarterValue] - 분기 숫자 또는 문자열 (선택사항)
 * @returns {NormalizedQuarter | null} 정규화된 분기 객체
 */
export function normalizeQuarter(
  yearValue: unknown,
  quarterValue?: unknown
): NormalizedQuarter | null {
  if (yearValue === undefined || yearValue === null || yearValue === '') return null;

  let y: number | null = null;
  let q: number | null = null;

  // 1. 객체 인자 처리 ({ year: 2026, quarter: 3 })
  if (typeof yearValue === 'object' && yearValue !== null) {
    const obj = yearValue as any;
    if (obj.year !== undefined && obj.quarter !== undefined) {
      y = Number(obj.year);
      q = Number(obj.quarter);
    }
  }

  // 2. 두 인자가 모두 전달된 경우 (normalizeQuarter(2026, 3) 또는 normalizeQuarter(2026, "3분기"))
  if (y === null && quarterValue !== undefined && quarterValue !== null) {
    const parsedY = Number(yearValue);
    let parsedQ: number | null = null;
    if (typeof quarterValue === 'number') {
      parsedQ = quarterValue;
    } else if (typeof quarterValue === 'string') {
      const qMatch = quarterValue.match(/(\d)/);
      if (qMatch) parsedQ = parseInt(qMatch[1], 10);
    }
    if (!isNaN(parsedY) && parsedQ !== null && parsedQ >= 1 && parsedQ <= 4) {
      y = parsedY;
      q = parsedQ;
    }
  }

  // 3. 단일 문자열 인자 처리 ("2026년 3분기", "2026-Q3", "2026Q3" 등)
  if (y === null && typeof yearValue === 'string') {
    const parsed = parseQuarter(yearValue);
    if (parsed) {
      y = parsed.year;
      q = parsed.quarter;
    } else {
      const m = yearValue.match(/(\d{4})[^\d]*([1-4])/);
      if (m) {
        y = parseInt(m[1], 10);
        q = parseInt(m[2], 10);
      }
    }
  }

  if (y === null || q === null || isNaN(y) || isNaN(q) || q < 1 || q > 4 || y < 2000 || y > 2100) {
    return null;
  }

  const validQuarter = q as 1 | 2 | 3 | 4;
  return {
    year: y,
    quarter: validQuarter,
    key: `${y}-Q${validQuarter}`,
    label: `${y}년 ${validQuarter}분기`
  };
}

/**
 * 두 연도/분기 표기(문자열, 객체 등)가 동등한 연도 및 분기인지 정밀 검증합니다.
 * 
 * @param {unknown} q1 - 첫 번째 분기 표기
 * @param {unknown} q2 - 두 번째 분기 표기
 * @returns {boolean} 동일 연도/분기 여부
 */
export function isSameQuarter(q1: unknown, q2: unknown): boolean {
  if (q1 === q2 && q1 !== undefined && q1 !== null && q1 !== '') return true;
  const n1 = normalizeQuarter(q1);
  const n2 = normalizeQuarter(q2);
  if (!n1 || !n2) return false;
  return n1.year === n2.year && n1.quarter === n2.quarter;
}

/**
 * 분기 문자열이 최초 운영 분기(기본값: 2026년 3분기) 이상인지 확인합니다.
 * 
 * @param {string} qStr - 분기 문자열
 * @param {number} startYear - 시작 연도 (기본값 2026)
 * @param {number} startQuarter - 시작 분기 (기본값 3)
 * @returns {boolean} 지원되는 운영 분기인지 여부
 */
export function isQuarterStringOnOrAfter(
  qStr: string,
  startYear: number = INSPECTION_OPERATION_START_YEAR,
  startQuarter: number = INSPECTION_OPERATION_START_QUARTER
): boolean {
  const parsed = parseQuarter(qStr);
  if (!parsed) {
    // 파싱되지 않는 기본 문자열은 안전을 위해 통과
    return true;
  }
  return isQuarterOnOrAfter(parsed.year, parsed.quarter, startYear, startQuarter);
}

/**
 * 대한민국 표준시(KST, Asia/Seoul)를 기준으로 현재 연도와 분기를 수집합니다.
 * 
 * @returns {{ year: number; quarter: number }} 한국시간 기준 현재 연도 및 분기
 */
export function getCurrentKoreaQuarter(): { year: number; quarter: number } {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: 'numeric',
    });
    const parts = formatter.formatToParts(new Date());
    const yearPart = parts.find(p => p.type === 'year')?.value;
    const monthPart = parts.find(p => p.type === 'month')?.value;
    if (yearPart && monthPart) {
      const year = parseInt(yearPart, 10);
      const month = parseInt(monthPart, 10);
      const quarter = Math.ceil(month / 3);
      return { year, quarter };
    }
  } catch (err) {
    console.warn('Failed to calculate KST quarter with Intl, falling back to local time:', err);
  }
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const quarter = Math.ceil(month / 3);
  return { year, quarter };
}

/**
 * 시스템의 기본 선택 분기 문자열을 반환합니다.
 * 현재 한국시간 기준 분기가 2026년 3분기 이상이면 현재 분기를,
 * 2026년 3분기 이전이면 2026년 3분기를 기본 선택값으로 사용합니다.
 * 
 * @returns {string} 기본 선택 분기 문자열 (예: "2026년 3분기")
 */
export function getDefaultOperationQuarterStr(): string {
  const current = getCurrentKoreaQuarter();
  if (isQuarterOnOrAfter(current.year, current.quarter, INSPECTION_OPERATION_START_YEAR, INSPECTION_OPERATION_START_QUARTER)) {
    return `${current.year}년 ${current.quarter}분기`;
  }
  return `${INSPECTION_OPERATION_START_YEAR}년 ${INSPECTION_OPERATION_START_QUARTER}분기`;
}

/**
 * 주어진 분기의 다음 분기(Next Quarter) 연도 및 분기를 반환합니다.
 * 4분기 다음은 다음 해 1분기로 자동 전환됩니다.
 * 
 * @param {number} year - 연도
 * @param {number} quarter - 분기
 * @returns {{ year: number; quarter: number }} 다음 분기 객체
 */
export function getNextQuarter(year: number, quarter: number): { year: number; quarter: number } {
  if (quarter === 4) {
    return { year: year + 1, quarter: 1 };
  }
  return { year, quarter: quarter + 1 };
}

/**
 * 드롭다운 등에 표시할 선택 가능한 분기 목록을 동적으로 계산합니다.
 * - 최초 표시 분기: 2026년 3분기
 * - 종료 분기: 현재 한국시간 분기 기준 + 8개 분기 (약 2년) 또는 기존 데이터에 포함된 최대 분기
 * - 2026년 3분기 이전 분기는 일반 사용자/기본 뷰에서 철저히 제외됩니다.
 * - 관리자 전용 옵션(includePastForAdmin=true)이 활성화된 경우만 과거 데이터 포함
 * 
 * @param {string[]} existingQuarters - Firestore/LocalStorage 등 기존 데이터에 존재하는 분기 목록
 * @param {boolean} includePastForAdmin - 관리자 과거 운영 이전 데이터 포함 옵션 여부
 * @returns {string[]} 한글 표기명 배열 (최신순 내림차순 정렬)
 */
export function getSelectableQuarters(
  existingQuarters: string[] = [],
  includePastForAdmin: boolean = false
): string[] {
  logFunctionCall('quarterUtils.getSelectableQuarters', { includePastForAdmin });

  const current = getCurrentKoreaQuarter();
  
  // 1. 동적 생성 상한선 연도/분기 계산 (현재 분기 + 8분기)
  let maxYear = current.year + 2;
  let maxQuarter = current.quarter;

  // 2. 기존 데이터 중 더 상한의 분기가 있다면 상한 확장
  existingQuarters.forEach(qStr => {
    const parsed = parseQuarter(qStr);
    if (parsed) {
      if (getQuarterIndex(parsed.year, parsed.quarter) > getQuarterIndex(maxYear, maxQuarter)) {
        maxYear = parsed.year;
        maxQuarter = parsed.quarter;
      }
    }
  });

  const quartersSet = new Set<string>();

  // 3. 최초 운영 분기(2026년 3분기)부터 maxYear/maxQuarter까지 동적 생성
  let currY = INSPECTION_OPERATION_START_YEAR;
  let currQ = INSPECTION_OPERATION_START_QUARTER;

  const targetMaxIdx = getQuarterIndex(maxYear, maxQuarter);

  while (getQuarterIndex(currY, currQ) <= targetMaxIdx) {
    quartersSet.add(`${currY}년 ${currQ}분기`);
    const next = getNextQuarter(currY, currQ);
    currY = next.year;
    currQ = next.quarter;
  }

  // 4. 기존 데이터 세트 중 조건에 맞는 분기들 병합
  existingQuarters.forEach(qStr => {
    const parsed = parseQuarter(qStr);
    if (parsed) {
      const formatted = `${parsed.year}년 ${parsed.quarter}분기`;
      if (includePastForAdmin || isQuarterOnOrAfter(parsed.year, parsed.quarter)) {
        quartersSet.add(formatted);
      }
    }
  });

  // 5. 내림차순(최신순) 정렬하여 반환
  const result = Array.from(quartersSet).sort((a, b) => {
    const pA = parseQuarter(a);
    const pB = parseQuarter(b);
    if (!pA || !pB) return b.localeCompare(a);
    return getQuarterIndex(pB.year, pB.quarter) - getQuarterIndex(pA.year, pA.quarter);
  });

  return result;
}
