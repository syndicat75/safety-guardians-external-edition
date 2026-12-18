/**
 * @file budgetConfig.ts
 * @description 간소화 예산관리 설정, 기본 예산 6개 항목 정의 및 초기 연도별 예산 객체 생성 헬퍼 모듈입니다.
 */

import { BudgetPlanItem, BudgetActualItem, YearlyBudget, BudgetManagement, BudgetItemCode } from '../types';
import { logFunctionCall } from '../utils/logger';

/**
 * 기본 6개 예산 항목 마스터 정의 상수
 */
export const STANDARD_BUDGET_ITEMS: Array<{ itemCode: BudgetItemCode; itemName: string }> = [
  { itemCode: 'facilityRepair', itemName: '설비보수' },
  { itemCode: 'safetySupplies', itemName: '안전용품' },
  { itemCode: 'fees', itemName: '수수료' },
  { itemCode: 'education', itemName: '교육' },
  { itemCode: 'workEnvironmentMeasurement', itemName: '작업환경측정' },
  { itemCode: 'specialHealthExamination', itemName: '특수건강검진' },
];

/**
 * 4분기(10, 11, 12월) 빈 월별 값 객체 생성 (기본값 null)
 * 
 * @returns {Record<string, number | null>} "10", "11", "12" 키를 가지는 객체
 */
export function createEmptyQ4Estimate(): Record<string, number | null> {
  logFunctionCall('budgetConfig.createEmptyQ4Estimate');
  return {
    '10': null,
    '11': null,
    '12': null,
  };
}

/**
 * 12개월(01~12월) 빈 월별 값 객체 생성 (기본값 null)
 * 
 * @returns {Record<string, number | null>} "01"~"12" 키를 가지는 객체
 */
export function createEmptyMonthlyValues(): Record<string, number | null> {
  logFunctionCall('budgetConfig.createEmptyMonthlyValues');
  return {
    '01': null,
    '02': null,
    '03': null,
    '04': null,
    '05': null,
    '06': null,
    '07': null,
    '08': null,
    '09': null,
    '10': null,
    '11': null,
    '12': null,
  };
}

/**
 * 초기 단일 연도 예산 데이터 구조 생성
 * 
 * @param {string} accountId - 생성자의 계정 ID
 * @returns {YearlyBudget} 초기화된 연도별 예산 객체
 */
export function createInitialYearlyBudget(accountId: string = ''): YearlyBudget {
  logFunctionCall('budgetConfig.createInitialYearlyBudget', { accountId });

  const planItems: BudgetPlanItem[] = STANDARD_BUDGET_ITEMS.map((item) => ({
    itemCode: item.itemCode,
    itemName: item.itemName,
    previousYearJanToSepActual: 0,
    previousYearQ4Estimate: createEmptyQ4Estimate(),
    monthlyPlan: createEmptyMonthlyValues(),
    budgetBasis: '',
  }));

  const actualItems: BudgetActualItem[] = STANDARD_BUDGET_ITEMS.map((item) => ({
    itemCode: item.itemCode,
    monthlyActual: createEmptyMonthlyValues(),
  }));

  return {
    unit: 'KRW_THOUSAND',
    plan: {
      items: planItems,
      updatedAt: null,
      updatedByAccountId: accountId,
    },
    actual: {
      items: actualItems,
      updatedAt: null,
      updatedByAccountId: accountId,
    },
  };
}

/**
 * 초기 간소화 예산관리 최상위 구조 생성
 * 
 * @param {string} year - 연도 문자열 (기본값: "2026")
 * @param {string} accountId - 계정 ID
 * @returns {BudgetManagement} 초기화된 예산관리 객체
 */
export function createInitialBudgetManagement(year: string = '2026', accountId: string = ''): BudgetManagement {
  logFunctionCall('budgetConfig.createInitialBudgetManagement', { year, accountId });

  return {
    schemaVersion: 1,
    years: {
      [year]: createInitialYearlyBudget(accountId),
    },
  };
}
