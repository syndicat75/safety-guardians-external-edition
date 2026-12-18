/**
 * @file monthlyChecklistCalculations.ts
 * @description 월별 점검표 작성 진행률 계산, 연간 결재 상신 전 검증 및 항목별 통계 집계를 수행하는 유틸리티 모듈입니다.
 */

import { MonthlyChecklistAnnualRecord, MonthlyInspectionData } from '../../types/monthlyChecklist';
import { logFunctionCall, logEvent } from '../logger';
import { managementMonths, isManagementPeriodMarker } from './monthlyManagementPeriod';

/**
 * 단일 월 작성 진척도 통계 결과
 */
export interface MonthlyProgressStats {
  month: number;
  status: 'unwritten' | 'in_progress' | 'completed' | 'not_applicable';
  totalCells: number;
  filledCells: number;
  goodCount: number;      // ○ 개수
  warningCount: number;   // △ 개수
  defectiveCount: number; // X 개수
  naCount: number;        // N/A 개수
  completionRatePercent: number; // 0 ~ 100
  hasSignature: boolean;
  hasUnresolvedDefects: boolean;
}

/**
 * @function calculateMonthlyProgressStats
 * @description 단일 월의 점검 데이터로부터 Cell 단위 작성률, 평가 등급 수량 및 서명 유무를 계산합니다.
 * @param {MonthlyInspectionData | undefined} monthData - 해당 월의 점검 레코드
 * @param {number} totalAssetsCount - 대상 자산/설비 개수
 * @param {number} totalCriteriaCount - 대상 점검 항목 개수
 * @returns {MonthlyProgressStats} 월별 진척 통계 객체
 */
export function calculateMonthlyProgressStats(
  monthData: MonthlyInspectionData | undefined,
  totalAssetsCount: number,
  totalCriteriaCount: number
): MonthlyProgressStats {
  logFunctionCall('monthlyChecklistCalculations.calculateMonthlyProgressStats', {
    month: monthData?.month,
    totalAssetsCount,
    totalCriteriaCount,
  });

  if (!monthData) {
    return {
      month: 0,
      status: 'unwritten',
      totalCells: totalAssetsCount * totalCriteriaCount,
      filledCells: 0,
      goodCount: 0,
      warningCount: 0,
      defectiveCount: 0,
      naCount: 0,
      completionRatePercent: 0,
      hasSignature: false,
      hasUnresolvedDefects: false,
    };
  }

  const results = monthData.results || {};
  let goodCount = 0;
  let warningCount = 0;
  let defectiveCount = 0;
  let naCount = 0;
  let filledCells = 0;

  Object.values(results).forEach((cell) => {
    if (cell && cell.result) {
      filledCells += 1;
      if (cell.result === '○') goodCount += 1;
      else if (cell.result === '△') warningCount += 1;
      else if (cell.result === 'X') defectiveCount += 1;
      else if (cell.result === 'N/A') naCount += 1;
    }
  });

  // Cell 총 수량 계산
  const totalCells = Math.max(1, (totalAssetsCount || 1) * (totalCriteriaCount || 1));
  const completionRatePercent = Math.min(100, Math.round((filledCells / totalCells) * 100));

  const hasSignature = Boolean(
    (monthData.inspectorApproval &&
      monthData.inspectorApproval.status === 'approved' &&
      monthData.inspectorApproval.signerName) ||
    (monthData.inspectorSignature &&
      monthData.inspectorSignature.signatureDataUrl &&
      monthData.inspectorSignature.signerName)
  );

  const hasUnresolvedDefects = (warningCount > 0 || defectiveCount > 0);

  logEvent('CALC', `Month ${monthData.month} progress calculated: ${completionRatePercent}% filled.`);

  return {
    month: monthData.month,
    status: monthData.status,
    totalCells,
    filledCells,
    goodCount,
    warningCount,
    defectiveCount,
    naCount,
    completionRatePercent,
    hasSignature,
    hasUnresolvedDefects,
  };
}

/**
 * @function calculateOverallAnnualProgress
 * @description 연간 1월~12월 전체의 완성도 비율 및 결재 상신 가능 여부를 종합 계산합니다.
 * @param {MonthlyChecklistAnnualRecord} record - 연간 대장 레코드
 * @param {number} totalAssetsCount - 사업장 설비 개수
 * @param {number} totalCriteriaCount - 공통 점검 항목 개수
 * @returns {{ completedMonthsCount: number; annualCompletionRatePercent: number; isReadyForSubmission: boolean; validationErrors: string[] }} 연간 작성 종합
 */
export function calculateOverallAnnualProgress(
  record: MonthlyChecklistAnnualRecord,
  totalAssetsCount: number,
  totalCriteriaCount: number,
  managementStart?: string
) {
  logFunctionCall('monthlyChecklistCalculations.calculateOverallAnnualProgress', {
    recordId: record.id,
    year: record.year,
  });

  let completedMonthsCount = 0;
  const requiredMonths = managementMonths(record, managementStart);
  const validationErrors = validateAnnualRecordForApproval(record, managementStart).errors;

  for (const m of requiredMonths) {
    const monthData = record.monthlyData?.[String(m)];
    const stats = calculateMonthlyProgressStats(monthData, totalAssetsCount, totalCriteriaCount);

    if (monthData && !isManagementPeriodMarker(monthData) && ((monthData.status === 'completed' && stats.hasSignature) || monthData.status === 'not_applicable')) {
      completedMonthsCount += 1;
    }
  }

  const annualCompletionRatePercent = requiredMonths.length ? Math.round((completedMonthsCount / requiredMonths.length) * 100) : 0;
  const isReadyForSubmission = (requiredMonths.length > 0 && completedMonthsCount === requiredMonths.length && validationErrors.length === 0);

  logEvent('CALC', `Annual Progress: ${completedMonthsCount}/12 months completed (${annualCompletionRatePercent}%).`);

  return {
    completedMonthsCount,
    requiredMonthsCount: requiredMonths.length,
    annualCompletionRatePercent,
    isReadyForSubmission,
    validationErrors,
  };
}

/**
 * @function validateAnnualRecordForApproval
 * @description 연간 결재 상신 시 제출 조건(1~12월 작성 완료, 월별 점검자 서명, △/X 사유 기재)을 엄격히 상호 검증합니다.
 * @param {MonthlyChecklistAnnualRecord} record - 연간 대장 레코드
 * @returns {{ isValid: boolean; errors: string[] }} 검증 결과
 */
export function validateAnnualRecordForApproval(record: MonthlyChecklistAnnualRecord, managementStart?: string): { isValid: boolean; errors: string[] } {
  logFunctionCall('monthlyChecklistCalculations.validateAnnualRecordForApproval', { recordId: record.id });
  const errors: string[] = [];

  if (!record.monthlyData) {
    errors.push('연간 월별 점검 데이터가 전혀 존재하지 않습니다.');
    return { isValid: false, errors };
  }

  const requiredMonths = managementMonths(record, managementStart);
  if (!requiredMonths.length) errors.push('해당 연도에는 점검 관리 대상 기간이 없습니다.');
  for (const m of requiredMonths) {
    const mData = record.monthlyData[String(m)];
    if (!mData) {
      errors.push(`${m}월 점검 데이터가 생성되지 않았습니다.`);
      continue;
    }

    if (isManagementPeriodMarker(mData) || (mData.status !== 'completed' && mData.status !== 'not_applicable')) {
      errors.push(`${m}월 점검 상태가 '완료' 또는 '해당없음' 상태가 아닙니다 (현재: ${mData.status}).`);
    }

    if (mData.status === 'completed') {
      const hasVerification = Boolean(
        (mData.inspectorApproval && mData.inspectorApproval.status === 'approved') ||
        (mData.inspectorSignature && mData.inspectorSignature.signatureDataUrl)
      );
      if (!hasVerification) {
        errors.push(`${m}월 점검자 전자확인이 누락되어 결재 상신할 수 없습니다.`);
      }

      // △ 또는 X 항목에 대해 비고/사유가 누락되었는지 확인
      const results = mData.results || {};
      Object.entries(results).forEach(([key, cell]) => {
        if (cell && (cell.result === '△' || cell.result === 'X')) {
          if (!cell.remarks || !cell.remarks.trim()) {
            errors.push(`${m}월 점검 항목 중 지적사항(△/X)에 대한 특기사항/사유 미작성 건이 존재합니다.`);
          }
        }
      });
    }
  }

  const isValid = (errors.length === 0);
  logEvent('VALIDATION', `Approval validation finished. Result: ${isValid ? 'PASSED' : 'FAILED (' + errors.length + ' errors)'}`);
  return { isValid, errors };
}
