/**
 * @file scoreHelper.ts
 * @description 점검 문항 배점 및 대분류별 만점 한도를 동적으로 계산하는 고성능 유틸리티 모듈입니다.
 * 하드코딩된 원형 최대 점수 대신 전개된 문항들의 가중치를 합산하여 최적의 동적 만점을 산출합니다.
 */

import { ChecklistItem } from '../types';
import { logFunctionCall } from './logger';
import { resolveCanonicalInspectionItems, resolveInspectionScore } from './inspectionScoring';
import { resolveCanonicalQuestionDivision } from './divisionResolver';

/**
 * 활성 체크리스트 문항들의 최대 득점 가능 총점을 동적으로 누적 계산합니다.
 * 
 * @param items 현재 점검 대상 체크리스트 문항 배열
 * @returns 합산 산출된 동적 최대 가능 점수 (기본값 400)
 */
export function calculateDynamicMaxScore(items: ChecklistItem[]): number {
  logFunctionCall('calculateDynamicMaxScore', { itemsCount: items?.length });
  if (!items || items.length === 0) {
    return 400; // 하드코딩 폴백 방어막
  }
  return items.reduce((sum, item) => {
    const opts = item.scoreOptions || {};
    const maxVal = Math.max(
      opts['우수'] !== undefined ? Number(opts['우수']) : 0,
      opts['보통'] !== undefined ? Number(opts['보통']) : 0,
      opts['미흡'] !== undefined ? Number(opts['미흡']) : 0
    );
    return sum + (isNaN(maxVal) ? 0 : maxVal);
  }, 0);
}

/**
 * 대분류별로 가산 점수의 실제 득점 합산과 최대 배한(총점 한도)을 동적으로 연산하여 그룹 분리 정보를 반환합니다.
 */
export interface DivisionScoresSummary {
  system: number;
  systemMax: number;
  hazard: number;
  hazardMax: number;
  officer: number;
  officerMax: number;
  unclassified: number;
  unclassifiedMax: number;
}

/**
 * 대분류별 득점 및 최대 배점을 동적 합산 산출합니다.
 * 
 * @param items 개별 문항 점검 내역 목록
 * @param record (선택) 부모 점검 레코드 객체
 * @returns 대분류별 점수 및 배분 한량 통계
 */
export function calculateDynamicDivisionScores(items: ChecklistItem[], record?: any): DivisionScoresSummary {
  logFunctionCall('calculateDynamicDivisionScores', { itemsCount: items?.length });
  const summary: DivisionScoresSummary = {
    system: 0,
    systemMax: 0,
    hazard: 0,
    hazardMax: 0,
    officer: 0,
    officerMax: 0,
    unclassified: 0,
    unclassifiedMax: 0,
  };

  if (!items || items.length === 0) {
    return summary;
  }

  items.forEach(item => {
    if (!item || (item as any).isExcluded === true || (item as any).enabled === false) return;

    const opts = item.scoreOptions || {};
    const maxVal = Math.max(
      opts['우수'] !== undefined ? Number(opts['우수']) : 0,
      opts['보통'] !== undefined ? Number(opts['보통']) : 0,
      opts['미흡'] !== undefined ? Number(opts['미흡']) : 0
    );
    const itemMax = isNaN(maxVal) ? 0 : maxVal;
    const score = item.selectedAnswer ? (opts[item.selectedAnswer] || 0) : 0;

    const divType = (item as any).canonicalDivision || resolveCanonicalQuestionDivision(item, record);

    switch (divType) {
      case 'SYSTEM':
        summary.system += score;
        summary.systemMax += itemMax;
        break;
      case 'HAZARD':
        summary.hazard += score;
        summary.hazardMax += itemMax;
        break;
      case 'OFFICER':
        summary.officer += score;
        summary.officerMax += itemMax;
        break;
      case 'UNCLASSIFIED':
      default:
        summary.unclassified += score;
        summary.unclassifiedMax += itemMax;
        break;
    }
  });

  return summary;
}

export interface CategoryScoreDetail {
  score: number;
  maxScore: number;
  rate: number;
}

export interface UnifiedScores {
  checklistScore: number;
  checklistMaxScore: number;
  disasterDeductionScore: number;
  officerBonusScore: number;
  finalAdjustedScore: number;
  finalPercent: number;
  categoryScores: {
    system: CategoryScoreDetail;      // 안전보건관리체계
    hazard: CategoryScoreDetail;      // 위험요인 파악 및 통제
    officer: CategoryScoreDetail;     // 안전보건직책자평가
    unclassified: CategoryScoreDetail;// 미분류 / 분류 확인 필요
  };
}

/**
 * 체크리스트 문항의 원점수 합계를 연산합니다.
 * 
 * @param items 개별 문항 점검 내역 목록
 * @returns 체크리스트 원점수 합계
 */
export function calculateChecklistScore(items: ChecklistItem[]): number {
  if (!items) return 0;
  return items.reduce((sum, item) => {
    const opts = item.scoreOptions || {};
    const score = item.selectedAnswer ? (opts[item.selectedAnswer] || 0) : 0;
    return sum + score;
  }, 0);
}

/**
 * 재해 감점 금액 산출
 * 
 * @param deduction 재해 감점 객체
 * @returns 양수 감점액 (기존 deductionScore에 해당)
 */
export function calculateDisasterDeductionAmount(deduction: any): number {
  if (!deduction) return 0;
  let score = 0;
  if (deduction.majorAccidentExist) {
    score += 30;
  }
  const days4 = Number(deduction.days4PaidLeaveCount || 0);
  const days30 = Number(deduction.days30PaidLeaveCount || 0);
  score += days4 * 2;
  score += days30 * 5;
  return score;
}

/**
 * 직책자 가점 금액 산출
 * 
 * @param officerBonus 직책자 가점 객체
 * @returns 가점 점수
 */
export function calculateOfficerBonusAmount(officerBonus: any): number {
  if (!officerBonus) return 0;
  let score = 0;
  const gm = Number(officerBonus.generalManagerBonus || 0);
  const sm = Number(officerBonus.safetyManagerBonus || 0);
  const sv = Number(officerBonus.supervisorBonus || 0);
  score += gm + sm + sv;
  return score;
}

/**
 * 통일된 점수 계산기
 * 
 * @param record 점검기록 레코드 객체
 * @returns UnifiedScores 규격 통합 점수 세트
 */
export function calculateUnifiedInspectionScores(record: any): UnifiedScores {
  logFunctionCall('calculateUnifiedInspectionScores', { recordId: record?.id });
  
  const resolved = resolveInspectionScore(record);
  const canonicalItems = resolveCanonicalInspectionItems(record);

  const checklistScore = resolved.earnedScore;
  const checklistMaxScore = resolved.applicableMaxScore;

  const divisionSummary = calculateDynamicDivisionScores(canonicalItems, record);

  // 대분류별 득점률 계산 (대분류별 득점률 100% 초과 금지)
  const systemRate = divisionSummary.systemMax > 0 ? Math.min(100, Math.round((divisionSummary.system / divisionSummary.systemMax) * 100)) : 0;
  const hazardRate = divisionSummary.hazardMax > 0 ? Math.min(100, Math.round((divisionSummary.hazard / divisionSummary.hazardMax) * 100)) : 0;
  const officerRate = divisionSummary.officerMax > 0 ? Math.min(100, Math.round((divisionSummary.officer / divisionSummary.officerMax) * 100)) : 0;
  const unclassifiedRate = divisionSummary.unclassifiedMax > 0 ? Math.min(100, Math.round((divisionSummary.unclassified / divisionSummary.unclassifiedMax) * 100)) : 0;

  // 재해 감점 및 직책자 가점 추출
  const disasterDeductionScore = record?.deductionScore !== undefined && record.deductionScore !== null
    ? record.deductionScore
    : calculateDisasterDeductionAmount(record?.deduction);

  const officerBonusScore = record?.officerBonusScore !== undefined && record.officerBonusScore !== null
    ? record.officerBonusScore
    : calculateOfficerBonusAmount(record?.officerBonus);

  const finalAdjustedScore = resolved.rawFinalScore;
  const finalPercent = resolved.normalizedScore !== null ? Math.round(resolved.normalizedScore) : 0;

  return {
    checklistScore,
    checklistMaxScore,
    disasterDeductionScore,
    officerBonusScore,
    finalAdjustedScore,
    finalPercent,
    categoryScores: {
      system: { score: divisionSummary.system, maxScore: divisionSummary.systemMax, rate: systemRate },
      hazard: { score: divisionSummary.hazard, maxScore: divisionSummary.hazardMax, rate: hazardRate },
      officer: { score: divisionSummary.officer, maxScore: divisionSummary.officerMax, rate: officerRate },
      unclassified: { score: divisionSummary.unclassified, maxScore: divisionSummary.unclassifiedMax, rate: unclassifiedRate },
    }
  };
}
