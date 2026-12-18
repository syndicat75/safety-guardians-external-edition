/**
 * @file yearUtils.ts
 * @description 애플리케이션 전반에서 사용되는 연도 계산, 관리 및 동적 생성 공통 유틸리티 모듈입니다.
 *              모든 연도 계산은 대한민국 표준시(KST, Asia/Seoul)를 기준으로 신뢰성 있게 작동합니다.
 */

import { Firestore, collection, getDocs, doc, getDoc, setDoc, writeBatch } from 'firebase/firestore';
import { logFunctionCall, logEvent } from './logger';

export const SYSTEM_START_YEAR = 2026;
export const FUTURE_YEAR_RANGE = 5;
export const PAST_YEAR_RANGE = 10;

/**
 * 대한민국 KST (Asia/Seoul) 시간대를 기준으로 현재 연도를 반환합니다.
 * @returns {number} 대한민국 기준 현재 연도 (예: 2026)
 */
export function getCurrentYear(): number {
  // Repetitive call log silenced to prevent rendering lag
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
    });
    const parts = formatter.formatToParts(new Date());
    const yearPart = parts.find(p => p.type === 'year');
    if (yearPart) {
      return parseInt(yearPart.value, 10);
    }
  } catch (err) {
    console.warn('Intl timezone formatting failed, falling back to local time:', err);
  }
  return new Date().getFullYear();
}

/**
 * 기본 선택될 연도를 반환합니다. (현재 한국시간 기준 연도)
 * @returns {number} 기본 연도
 */
export function getDefaultYear(): number {
  return getCurrentYear();
}

/**
 * 주어진 범위 내의 연도들을 정수 배열로 생성합니다.
 * @param startYear 시작 연도
 * @param endYear 종료 연도
 * @returns {number[]} 연도 배열
 */
export function generateYearRange(startYear: number, endYear: number): number[] {
  const years: number[] = [];
  for (let y = startYear; y <= endYear; y++) {
    years.push(y);
  }
  return years;
}

/**
 * 선택 가능한 연도 목록을 수집하여 중복을 제거하고 내림차순(최신순)으로 정렬하여 반환합니다.
 * @param {number[]} existingYears - 실제 데이터베이스에 존재하는 연도 목록
 * @returns {number[]} 내림차순 정렬된 가용 연도 목록
 */
export function getSelectableYears(existingYears: number[] = []): number[] {
  const current = getCurrentYear();
  const calculatedMax = current + FUTURE_YEAR_RANGE;
  const calculatedMin = SYSTEM_START_YEAR;

  const yearsSet = new Set<number>();

  // 1. 계산된 기본 범위 (시작 연도 ~ 현재 연도 + 5년) 추가
  for (let y = calculatedMin; y <= calculatedMax; y++) {
    yearsSet.add(y);
  }

  // 2. 기존 데이터베이스 연도 추가 (범위를 벗어나는 데이터가 있을 경우 대비)
  existingYears.forEach(y => {
    if (y && typeof y === 'number' && !isNaN(y)) {
      yearsSet.add(y);
    }
  });

  // 3. 내림차순 정렬 후 반환
  return Array.from(yearsSet).sort((a, b) => b - a);
}

/**
 * Firestore의 system_year_settings 컬렉션의 자료형을 정의합니다.
 */
export interface SystemYearSetting {
  year: number;
  safetyGoalEnabled: boolean;
  dailyLogEnabled: boolean;
  safetyGoalClosed: boolean;
  dailyLogClosed: boolean;
  goalInputStartDate: string;
  goalInputEndDate: string;
  dailyLogStartDate: string;
  dailyLogEndDate: string;
  isDefault: boolean;
  createdAt: string;
  createdByUid: string;
  updatedAt: string;
  updatedByUid: string;
}

/**
 * DB에서 관리자가 활성화하거나 등록한 모든 연도 설정을 조회합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @returns {Promise<SystemYearSetting[]>} 연도 설정 목록 (내림차순 정렬)
 */
export async function getSystemYearSettings(db: Firestore): Promise<SystemYearSetting[]> {
  logFunctionCall('yearUtils.getSystemYearSettings');
  const colRef = collection(db, 'system_year_settings');
  try {
    const snap = await getDocs(colRef);
    const list: SystemYearSetting[] = [];
    snap.forEach(d => {
      const data = d.data();
      list.push({
        ...data,
        year: data.year ? Number(data.year) : Number(d.id),
      } as SystemYearSetting);
    });

    // 만약 데이터가 아무것도 없다면, 2026~2028 초기 마스터 연도를 생성해 줍니다. (Seed)
    if (list.length === 0) {
      logEvent('SEED_YEAR_SETTINGS', 'No year settings found. Seeding 2026, 2027, 2028 defaults.');
      const batch = writeBatch(db);
      const defaultYears = [2026, 2027, 2028];
      const nowStr = new Date().toISOString();
      const seededList: SystemYearSetting[] = [];

      for (const y of defaultYears) {
        const item: SystemYearSetting = {
          year: y,
          safetyGoalEnabled: true,
          dailyLogEnabled: true,
          safetyGoalClosed: y < 2028, // 2026, 2027은 과거 연도로 마감 처리
          dailyLogClosed: y < 2028,
          goalInputStartDate: `${y - 1}-10-01`,
          goalInputEndDate: `${y}-01-31`,
          dailyLogStartDate: `${y}-01-01`,
          dailyLogEndDate: `${y}-12-31`,
          isDefault: y === 2026,
          createdAt: nowStr,
          createdByUid: 'system',
          updatedAt: nowStr,
          updatedByUid: 'system',
        };
        const docRef = doc(db, 'system_year_settings', String(y));
        batch.set(docRef, item);
        seededList.push(item);
      }
      await batch.commit();
      return seededList.sort((a, b) => b.year - a.year);
    }

    return list.sort((a, b) => b.year - a.year);
  } catch (err) {
    console.error('getSystemYearSettings failed:', err);
    // 폴백 기본 데이터 반환
    const fallbackYears = [2028, 2027, 2026];
    return fallbackYears.map(y => ({
      year: y,
      safetyGoalEnabled: true,
      dailyLogEnabled: true,
      safetyGoalClosed: y < 2028,
      dailyLogClosed: y < 2028,
      goalInputStartDate: `${y - 1}-10-01`,
      goalInputEndDate: `${y}-01-31`,
      dailyLogStartDate: `${y}-01-01`,
      dailyLogEndDate: `${y}-12-31`,
      isDefault: y === 2026,
      createdAt: '',
      createdByUid: 'fallback',
      updatedAt: '',
      updatedByUid: 'fallback',
    }));
  }
}

/**
 * DB에 신규 연도 설정을 저장하거나 업데이트합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {SystemYearSetting} setting - 연도 설정 데이터
 */
export async function saveSystemYearSetting(db: Firestore, setting: SystemYearSetting): Promise<void> {
  logFunctionCall('yearUtils.saveSystemYearSetting', { year: setting.year });
  const docRef = doc(db, 'system_year_settings', String(setting.year));
  try {
    await setDoc(docRef, {
      ...setting,
      updatedAt: new Date().toISOString(),
    });
    
    // 만약 isDefault가 true라면 다른 연도들의 isDefault는 false로 일괄 수정
    if (setting.isDefault) {
      const colRef = collection(db, 'system_year_settings');
      const snap = await getDocs(colRef);
      const batch = writeBatch(db);
      snap.forEach(d => {
        if (d.id !== String(setting.year)) {
          const data = d.data();
          if (data.isDefault) {
            batch.update(doc(db, 'system_year_settings', d.id), { isDefault: false });
          }
        }
      });
      await batch.commit();
    }
  } catch (err) {
    console.error('saveSystemYearSetting failed:', err);
    throw err;
  }
}

import { getSelectableQuarters as getSelectableQuartersImpl } from './quarterUtils';

/**
 * 최초 운영 분기(2026년 3분기)부터 향후 분기까지의 점검 분기 목록을 동적으로 계산하여 반환합니다.
 * 최신 분기가 가장 먼저 표시되도록 내림차순 정렬됩니다.
 * 
 * @param {string[]} existingQuarters - 기존 분기 목록
 * @param {boolean} includePastForAdmin - 과거 데이터 포함 여부
 * @returns {string[]} 점검 분기 일람
 */
export function getSelectableQuarters(existingQuarters: string[] = [], includePastForAdmin: boolean = false): string[] {
  logFunctionCall('yearUtils.getSelectableQuarters');
  return getSelectableQuartersImpl(existingQuarters, includePastForAdmin);
}
