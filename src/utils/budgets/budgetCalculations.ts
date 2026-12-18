/**
 * @file budgetCalculations.ts
 * @description 간소화 예산관리의 당해연도 계획 합계, 전년도 10~12월 적용값, 전년도 예산실적, 
 *              전년대비 증감률, 실적누계, 누계 대비 비율 등을 자동 계산하는 코어 유틸리티 모듈입니다.
 */

import { BudgetPlanItem, BudgetActualItem } from '../../types';
import { logFunctionCall } from '../logger';

/**
 * 안전한 금액 정규화 함수
 * - null, undefined, '', NaN, Infinity -> null
 * - 0 -> 0 (0원은 유지)
 * - '1,000' -> 1000
 */
export function normalizeBudgetAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (typeof value === 'string') {
    const normalized = value.replace(/,/g, '').trim();
    if (normalized === '') {
      return null;
    }
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 안전한 금액 포맷팅 함수
 * - null/undefined/유효하지 않은 값 -> emptyText ('-')
 * - 0 -> '0'
 * - 천단위 콤마 적용
 */
export function formatBudgetAmount(value: unknown, emptyText = '-'): string {
  const amount = normalizeBudgetAmount(value);
  if (amount === null) {
    return emptyText;
  }
  return amount.toLocaleString('ko-KR', {
    maximumFractionDigits: 2,
  });
}

/**
 * 월별 데이터 접근 안전 함수 (객체, 배열, 다양한 키 호환)
 */
export type BudgetMonth = '10' | '11' | '12' | string;

export function getMonthValue(source: unknown, month: BudgetMonth): unknown {
  if (source === null || source === undefined) {
    return undefined;
  }

  if (Array.isArray(source)) {
    const monthNumber = Number(month);
    return source[monthNumber - 1] ?? source[monthNumber] ?? undefined;
  }

  if (typeof source === 'object') {
    const record = source as Record<string, unknown>;
    return (
      record[month] ??
      record[String(Number(month))] ??
      record[month.padStart(2, '0')] ??
      undefined
    );
  }

  return undefined;
}

/**
 * 안전한 출력/저장 일시 포맷팅 함수
 */
export function formatPrintDateTime(value: unknown): string {
  if (!value) {
    return '-';
  }

  let date: Date;

  if (value instanceof Date) {
    date = value;
  } else if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    date = (value as { toDate: () => Date }).toDate();
  } else {
    date = new Date(value as string | number);
  }

  if (Number.isNaN(date.getTime())) {
    return '-';
  }

  return date.toLocaleString('ko-KR');
}

export const Q4_MONTHS = ['10', '11', '12'] as const;

export interface Q4MonthDetail {
  month: string;
  actual: number | null;
  estimate: number | null;
  applied: number | null;
  valueType: '실제' | '추정' | '미입력';
}

export interface Q4ItemDetail {
  itemCode: string;
  itemName: string;
  months: Q4MonthDetail[];
  appliedTotal: number;
}

/**
 * 전년도 4분기(10~12월) 상세 추정표 데이터 세트 안전 생성
 */
export function buildPreviousYearQ4Details(budgetItems: BudgetPlanItem[]): Q4ItemDetail[] {
  const safeBudgetItems = Array.isArray(budgetItems) ? budgetItems.filter(Boolean) : [];

  return safeBudgetItems.map((item) => {
    const itemObj = (item as unknown) as Record<string, unknown>;

    // 실제값 소스 필드 호환성 처리
    const actualSource =
      itemObj.previousYearQ4Actuals ??
      itemObj.previousYearQ4Actual ??
      itemObj.q4Actuals ??
      itemObj.q4Actual ??
      itemObj.previousYearActuals ??
      itemObj.monthlyActual;

    // 추정값 소스 필드 호환성 처리
    const estimateSource =
      itemObj.previousYearQ4Estimate ??
      itemObj.previousYearQ4Estimates ??
      itemObj.q4Estimate ??
      itemObj.q4Estimates;

    const months = Q4_MONTHS.map((month) => {
      const actualRaw = getMonthValue(actualSource, month);
      const estimateRaw = getMonthValue(estimateSource, month);

      const actual = normalizeBudgetAmount(actualRaw);
      const estimate = normalizeBudgetAmount(estimateRaw);

      const applied = actual !== null ? actual : estimate;

      const valueType: '실제' | '추정' | '미입력' =
        actual !== null ? '실제' : estimate !== null ? '추정' : '미입력';

      return {
        month,
        actual,
        estimate,
        applied,
        valueType,
      };
    });

    const appliedTotal = months.reduce((sum, monthData) => sum + (monthData.applied ?? 0), 0);

    return {
      itemCode: String(item.itemCode ?? ''),
      itemName: String(item.itemName ?? itemObj.name ?? '항목 미지정'),
      months,
      appliedTotal,
    };
  });
}

/**
 * 월별 값 객체에서 숫자 합계를 계산합니다 (null 값은 제외).
 * 
 * @param {Record<string, number | null>} valuesMap - 월별 숫자/null 맵
 * @returns {number} 합계
 */
export function calculateMonthlySum(valuesMap: Record<string, number | null> | undefined): number {
  logFunctionCall('budgetCalculations.calculateMonthlySum');
  if (!valuesMap) return 0;
  return Object.values(valuesMap).reduce<number>((sum, val) => {
    if (typeof val === 'number' && Number.isFinite(val)) {
      return sum + val;
    }
    return sum;
  }, 0);
}

/**
 * 특정 월까지의 누적 합계를 계산합니다.
 * 
 * @param {Record<string, number | null> | undefined} valuesMap - 월별 맵
 * @param {string} targetMonth - 계산 기준 월 ("01" ~ "12")
 * @returns {number} 1월부터 targetMonth까지의 누계
 */
export function calculateCumulativeUpToMonth(
  valuesMap: Record<string, number | null> | undefined,
  targetMonth: string
): number {
  logFunctionCall('budgetCalculations.calculateCumulativeUpToMonth', { targetMonth });
  if (!valuesMap) return 0;

  const monthNum = parseInt(targetMonth, 10);
  if (isNaN(monthNum) || monthNum < 1 || monthNum > 12) return 0;

  let sum = 0;
  for (let i = 1; i <= monthNum; i++) {
    const monthKey = String(i).padStart(2, '0');
    const val = valuesMap[monthKey];
    if (typeof val === 'number' && Number.isFinite(val)) {
      sum += val;
    }
  }
  return sum;
}

/**
 * 전년도 10~12월 적용값 계산:
 * - 해당 월의 전년도 실적(actual.monthlyActual)에 값이 존재(not null, 0 포함)하면 실적값 사용
 * - 실적값이 null이면 Q4 추정값(previousYearQ4Estimate) 사용
 * 
 * @param {Record<string, number | null> | undefined} q4Estimate - 전년도 Q4 추정값 맵
 * @param {Record<string, number | null> | undefined} prevYearActualMonthly - 전년도 실제 실적 맵
 * @param {string} month - 월 ("10", "11", "12")
 * @returns {number} 적용할 숫자값
 */
export function getQ4AppliedValue(
  q4Estimate: Record<string, number | null> | undefined,
  prevYearActualMonthly: Record<string, number | null> | undefined,
  month: '10' | '11' | '12'
): number {
  logFunctionCall('budgetCalculations.getQ4AppliedValue', { month });

  // 1. 전년도 실제 실적에 확정값(0 포함)이 존재하는지 판단
  if (prevYearActualMonthly) {
    const actRaw = getMonthValue(prevYearActualMonthly, month);
    const act = normalizeBudgetAmount(actRaw);
    if (act !== null) {
      return act;
    }
  }

  // 2. 실적값이 없으면 추정값 사용
  if (q4Estimate) {
    const estRaw = getMonthValue(q4Estimate, month);
    const est = normalizeBudgetAmount(estRaw);
    if (est !== null) {
      return est;
    }
  }

  return 0;
}

/**
 * 전년도 10~12월 총 적용 합계 계산
 * 
 * @param {Record<string, number | null> | undefined} q4Estimate - Q4 추정값 맵
 * @param {Record<string, number | null> | undefined} prevYearActualMonthly - 전년도 실제 실적 맵
 * @returns {number} 10~12월 적용 합계
 */
export function calculateQ4AppliedTotal(
  q4Estimate: Record<string, number | null> | undefined,
  prevYearActualMonthly: Record<string, number | null> | undefined
): number {
  logFunctionCall('budgetCalculations.calculateQ4AppliedTotal');
  const m10 = getQ4AppliedValue(q4Estimate, prevYearActualMonthly, '10');
  const m11 = getQ4AppliedValue(q4Estimate, prevYearActualMonthly, '11');
  const m12 = getQ4AppliedValue(q4Estimate, prevYearActualMonthly, '12');
  return m10 + m11 + m12;
}

/**
 * 전년도 예산실적 합계 계산:
 * (전년도 1~9월 실적) + (10~12월 실제·추정 적용값)
 * 
 * @param {number} janToSepActual - 전년도 1~9월 실적
 * @param {Record<string, number | null> | undefined} q4Estimate - Q4 추정값
 * @param {Record<string, number | null> | undefined} prevYearActualMonthly - 전년도 실제 실적 맵
 * @returns {number} 전년도 예산실적 총액
 */
export function calculatePreviousYearTotalBudgetActual(
  janToSepActual: number,
  q4Estimate: Record<string, number | null> | undefined,
  prevYearActualMonthly: Record<string, number | null> | undefined
): number {
  logFunctionCall('budgetCalculations.calculatePreviousYearTotalBudgetActual');
  const q4Total = calculateQ4AppliedTotal(q4Estimate, prevYearActualMonthly);
  const baseJanToSep = typeof janToSepActual === 'number' && Number.isFinite(janToSepActual) ? janToSepActual : 0;
  return baseJanToSep + q4Total;
}

/**
 * 전년대비 증감률 계산 (%):
 * ((당해연도 예산계획 합계 - 전년도 예산실적) / 전년도 예산실적) * 100
 * 분모(전년도 예산실적)가 0이면 null 반환 (화면 표시: "-")
 * 
 * @param {number} currentYearPlanTotal - 당해연도 예산계획 합계
 * @param {number} prevYearBudgetActualTotal - 전년도 예산실적
 * @returns {number | null} 백분율 숫자 또는 null
 */
export function calculateYearOverYearChangeRate(
  currentYearPlanTotal: number,
  prevYearBudgetActualTotal: number
): number | null {
  logFunctionCall('budgetCalculations.calculateYearOverYearChangeRate', { currentYearPlanTotal, prevYearBudgetActualTotal });
  if (!prevYearBudgetActualTotal || prevYearBudgetActualTotal === 0) {
    return null;
  }
  const diff = currentYearPlanTotal - prevYearBudgetActualTotal;
  const rate = (diff / prevYearBudgetActualTotal) * 100;
  return Number.isFinite(rate) ? rate : null;
}

/**
 * 누계 대비 비율 계산 (%):
 * (해당 월까지 실적누계 / 해당 월까지 계획누계) * 100
 * 분모(계획누계)가 0이면 null 반환 (화면 표시: "-")
 * 
 * @param {number} cumulativeActual - 실적 누계
 * @param {number} cumulativePlan - 계획 누계
 * @returns {number | null} 백분율 숫자 또는 null
 */
export function calculateCumulativeComparisonRate(
  cumulativeActual: number,
  cumulativePlan: number
): number | null {
  logFunctionCall('budgetCalculations.calculateCumulativeComparisonRate', { cumulativeActual, cumulativePlan });
  if (!cumulativePlan || cumulativePlan === 0) {
    return null;
  }
  const rate = (cumulativeActual / cumulativePlan) * 100;
  return Number.isFinite(rate) ? rate : null;
}

/**
 * 예산계획 단일 항목의 당해연도 계획 총합계 계산
 * 
 * @param {BudgetPlanItem} planItem - 계획 항목
 * @returns {number} 1~12월 합계
 */
export function calculatePlanItemTotal(planItem: BudgetPlanItem): number {
  logFunctionCall('budgetCalculations.calculatePlanItemTotal', { itemCode: planItem.itemCode });
  return calculateMonthlySum(planItem.monthlyPlan);
}

/**
 * 예산실적 단일 항목의 특정 월까지 실적 누계 계산
 * 
 * @param {BudgetActualItem} actualItem - 실적 항목
 * @param {string} month - 기준 월 ("01" ~ "12")
 * @returns {number} 실적 누계
 */
export function calculateActualItemCumulative(actualItem: BudgetActualItem, month: string): number {
  logFunctionCall('budgetCalculations.calculateActualItemCumulative', { itemCode: actualItem.itemCode, month });
  return calculateCumulativeUpToMonth(actualItem.monthlyActual, month);
}
