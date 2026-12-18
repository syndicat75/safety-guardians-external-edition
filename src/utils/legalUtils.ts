/**
 * @file legalUtils.ts
 * @description 법정검사 및 교육 관리 기능의 날짜 계산, 만료 상태 산출, 권한 검증 및 마이그레이션 유틸리티 함수들을 관리합니다.
 * 모든 연산은 대한민국 표준시(Asia/Seoul, UTC+9) 및 로컬 날짜 기준 계산을 원칙으로 하며, 모든 호출마다 로깅을 수행합니다.
 */

import { logFunctionCall } from './logger';
import { LegalInspectionAsset, LegalTrainingRecord } from '../types';

/**
 * 2개의 YYYY-MM-DD 형식 날짜 간의 일수 차이를 구합니다. (날짜2 - 날짜1)
 * 
 * @param {string} dateStr1 - 시작일 (YYYY-MM-DD)
 * @param {string} dateStr2 - 종료일 (YYYY-MM-DD)
 * @returns {number} 두 일자 간의 차이 일수
 */
export function differenceInCalendarDays(dateStr1: string, dateStr2: string): number {
  logFunctionCall('legalUtils.differenceInCalendarDays', { dateStr1, dateStr2 });
  const d1 = new Date(dateStr1);
  const d2 = new Date(dateStr2);
  
  // 시분초 시간차에 의한 왜곡 방지를 위해 UTC 자정 기준 값으로 산정
  const utc1 = Date.UTC(d1.getFullYear(), d1.getMonth(), d1.getDate());
  const utc2 = Date.UTC(d2.getFullYear(), d2.getMonth(), d2.getDate());
  
  const msPerDay = 1000 * 60 * 60 * 24;
  return Math.floor((utc2 - utc1) / msPerDay);
}

/**
 * 기준일(baseDate)로부터 주어진 주기(value, unit) 이후의 차기 예정 날짜를 계산합니다.
 * 윤년 및 월말 일자 연산 오류를 방지하는 자바스크립트 내장 Date 객체의 특성을 활용합니다.
 * 
 * @param {string} baseDate - 기준 날짜 (YYYY-MM-DD)
 * @param {number} cycleValue - 주기 수치 (예: 2, 6, 15)
 * @param {"day" | "month" | "year"} cycleUnit - 주기 단위 ('day' | 'month' | 'year')
 * @returns {string} 계산된 YYYY-MM-DD 형태의 차기 날짜
 */
export function calculateNextDate(
  baseDate: string,
  cycleValue: number,
  cycleUnit: "day" | "month" | "year"
): string {
  logFunctionCall('legalUtils.calculateNextDate', { baseDate, cycleValue, cycleUnit });
  
  if (!baseDate) {
    return '';
  }
  
  const parts = baseDate.split('-');
  if (parts.length !== 3) {
    return '';
  }
  
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1; // JS Month는 0-indexed
  const day = parseInt(parts[2], 10);
  
  const date = new Date(year, month, day);
  
  if (isNaN(date.getTime())) {
    return '';
  }
  
  if (cycleUnit === 'day') {
    date.setDate(date.getDate() + cycleValue);
  } else if (cycleUnit === 'month') {
    date.setMonth(date.getMonth() + cycleValue);
  } else if (cycleUnit === 'year') {
    date.setFullYear(date.getFullYear() + cycleValue);
  }
  
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 차기 만료 예정일과 오늘 날짜를 대한민국 시간대 기준으로 비교하여, 만료 관리 상태를 반환합니다.
 * 
 * @param {string | null | undefined} expiryDate - 만료 예정일 (YYYY-MM-DD)
 * @param {string} todayStr - 비교 대상 오늘 날짜 (YYYY-MM-DD, Asia/Seoul 기준 권장)
 * @returns {string} 상태 문자열 ('not_registered' | 'valid' | 'due_90' | 'due_60' | 'due_30' | 'due_7' | 'due_today' | 'expired')
 */
export function calculateExpiryStatus(
  expiryDate: string | null | undefined,
  todayStr: string
): "not_registered" | "valid" | "due_90" | "due_60" | "due_30" | "due_7" | "due_today" | "expired" {
  logFunctionCall('legalUtils.calculateExpiryStatus', { expiryDate, todayStr });
  
  if (!expiryDate) {
    return 'not_registered';
  }
  
  const remainingDays = differenceInCalendarDays(todayStr, expiryDate);
  
  if (remainingDays > 90) return 'valid';
  if (remainingDays >= 61) return 'due_90';
  if (remainingDays >= 31) return 'due_60';
  if (remainingDays >= 8) return 'due_30';
  if (remainingDays >= 1) return 'due_7';
  if (remainingDays === 0) return 'due_today';
  
  return 'expired';
}

/**
 * 설비의 차기 검사일 및 교육의 차기 이수일과 오늘 날짜 사이의 잔여/지연일수를 반환합니다.
 * 양수인 경우 잔여일수(D-Day 남음), 음수 또는 0인 경우 경과/지연일수를 뜻합니다.
 * 
 * @param {string | null | undefined} targetDate - 차기 일정 예정일
 * @param {string} todayStr - 오늘 일자
 * @returns {number | null} 정수 일차 수치
 */
export function getRemainingDays(targetDate: string | null | undefined, todayStr: string): number | null {
  logFunctionCall('legalUtils.getRemainingDays', { targetDate, todayStr });
  if (!targetDate) return null;
  return differenceInCalendarDays(todayStr, targetDate);
}

/**
 * YYYY-MM-DD 형식의 문자열 혹은 Date 객체를 받아서 날짜 형식을 표준화합니다.
 * @function formatKSTDate
 */
export function formatKSTDate(date: string | Date | null | undefined): string {
  logFunctionCall('legalUtils.formatKSTDate', { date });
  if (!date) return '';
  if (date instanceof Date) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return String(date).substring(0, 10);
}

/**
 * 두 날짜 문자열 사이의 일수 차이를 반환합니다.
 * @function getDaysDifference
 */
export function getDaysDifference(dateStr1: string, dateStr2: string): number {
  logFunctionCall('legalUtils.getDaysDifference', { dateStr1, dateStr2 });
  return differenceInCalendarDays(dateStr1, dateStr2);
}

/**
 * 대한민국 현지 시각(KST, Asia/Seoul)의 오늘 자정을 나타내는 YYYY-MM-DD 문자열을 가져옵니다.
 * 
 * @returns {string} 오늘 날짜 (YYYY-MM-DD)
 */
export function getKSTTodayString(): string {
  logFunctionCall('legalUtils.getKSTTodayString');
  const now = new Date();
  
  // Asia/Seoul 시간 오프셋 적용 수동 보정 (UTC + 9시간)
  const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
  const kstOffset = 9 * 60 * 60 * 1000;
  const kstDate = new Date(utc + kstOffset);
  
  const yyyy = kstDate.getFullYear();
  const mm = String(kstDate.getMonth() + 1).padStart(2, '0');
  const dd = String(kstDate.getDate()).padStart(2, '0');
  
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 엑셀 다운로드용 한글 표기 상태 텍스트를 반환합니다.
 * 
 * @param {string} status - 영문 상태 코드
 * @returns {string} 한글 상태 명칭
 */
export function getKoreanStatusLabel(status: string): string {
  logFunctionCall('legalUtils.getKoreanStatusLabel', { status });
  switch (status) {
    case 'valid': return '정상';
    case 'due_90': return '90일 이내';
    case 'due_60': return '60일 이내';
    case 'due_30': return '30일 이내';
    case 'due_7': return '7일 이내';
    case 'due_today': return '오늘 만료';
    case 'expired': return '만료';
    case 'not_registered': return '미등록';
    case 'not_performed': return '미실시';
    case 'not_completed': return '미이수';
    case 'not_applicable': return '대상외';
    default: return status || '미등록';
  }
}
