/**
 * @file inspectionScope.ts
 * @description 분기별 실제 적용 점검 영역 및 적용 문항 Scope를 동적으로 판정하고
 *              제외 항목이 점수, 평균, 순위 및 그래프 집계에 반영되는 것을 차단하는 공통 유틸리티 모듈입니다.
 *              모든 함수 호출 시 정밀 로그를 기록하며 2026년 3분기를 포함한 모든 분기의 Dynamic Scope를 처리합니다.
 */

import { InspectionRecord, ChecklistItem } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { resolveCanonicalQuestionDivision, classifyDivisionText } from './divisionResolver';

/**
 * 분기별 적용 점검 영역 및 문항 Scope 데이터 구조
 */
export interface ApplicableInspectionScope {
  /** 분기 키 (예: "2026년 3분기", "2026-Q3") */
  quarterKey: string;
  /** 연결된 템플릿 ID (있는 경우) */
  templateId?: string;
  /** 실제 적용되는 대분류/섹션 ID 또는 명칭 목록 */
  applicableSectionIds: string[];
  /** 제외되는 대분류/섹션 ID 또는 명칭 목록 */
  excludedSectionIds: string[];
  /** 지정된 세부 문항 ID 목록 (비어있으면 section/division 기준으로 판정) */
  applicableQuestionIds: string[];
  /** 직책자/역할 평가 문항 포함 여부 */
  hasRoleBasedQuestions: boolean;
  /** 적용 문항 총 수 */
  applicableQuestionCount: number;
}

/**
 * 대분류 명칭을 표준화된 섹션 ID 키로 정규화합니다.
 */
export function normalizeSectionId(divisionName: string = '', questionObj?: any, recordObj?: any): string {
  const cDiv = questionObj 
    ? resolveCanonicalQuestionDivision(questionObj, recordObj)
    : (classifyDivisionText(divisionName) || 'UNCLASSIFIED');

  switch (cDiv) {
    case 'SYSTEM':
      return 'safetyManagementSystem';
    case 'HAZARD':
      return 'hazardIdentificationAndControl';
    case 'OFFICER':
      return 'safetyPolicyEvaluation';
    case 'UNCLASSIFIED':
    default:
      if (divisionName.includes('재해') || divisionName.includes('사고') || divisionName === 'DISASTER') {
        return 'accidentStatus';
      }
      return 'other';
  }
}

/**
 * 선택된 분기 및 점검 레코드 목록으로부터 동적 적용 점검 Scope를 도출합니다.
 * 2026년 3분기의 경우 "위험요인 파악 및 통제" 영역만 적용 영역으로 자동 산출됩니다.
 * 
 * @param quarterKey 선택한 분기 (예: "2026년 3분기" 또는 "전체")
 * @param inspections 전체 또는 해당 분기 점검기록 목록
 * @returns ApplicableInspectionScope
 */
export function resolveInspectionScope(
  quarterKey: string,
  inspections: InspectionRecord[] = []
): ApplicableInspectionScope {
  logFunctionCall('inspectionScope.resolveInspectionScope', { quarterKey, totalInspections: inspections.length });

  // 분기 필터에 해당하는 점검 레코드 수집
  const quarterInspections = quarterKey === '전체'
    ? inspections
    : inspections.filter(i => i && i.quarter === quarterKey);

  // 해당 분기 레코드들의 모든 items 수집
  const allQuarterItems: ChecklistItem[] = [];
  quarterInspections.forEach(ins => {
    if (Array.isArray(ins.items)) {
      allQuarterItems.push(...ins.items);
    }
  });

  // 항목별 대분류 분석 및 동적 적용 영역 결정
  const sectionCounts: Record<string, number> = {};
  let totalRoleQuestions = 0;

  allQuarterItems.forEach(item => {
    if (!item) return;
    if ((item as any).isExcluded === true || (item as any).enabled === false) return;

    const sectionId = normalizeSectionId(item.division);
    sectionCounts[sectionId] = (sectionCounts[sectionId] || 0) + 1;

    // 직책자/역할 평가문항 여부
    if (
      sectionId === 'safetyPolicyEvaluation' ||
      (item as any).dimensionType === 'role' ||
      Boolean((item as any).targetRoleCode) ||
      (item.division || '').includes('직책자') ||
      (item.subDivision || '').includes('공장장') ||
      (item.subDivision || '').includes('안전담당자')
    ) {
      totalRoleQuestions++;
    }
  });

  // 만약 2026년 3분기이거나, 데이터상 위험요인 영역만 존재하는 분기인 경우
  // 2026년 3분기 특례가 아닌 실제 점검항목이 존재하는 영역만 적용 영역으로 채택
  let applicableSectionIds: string[] = [];
  let excludedSectionIds: string[] = [];

  const ALL_SECTIONS = [
    'hazardIdentificationAndControl',
    'safetyManagementSystem',
    'safetyPolicyEvaluation',
    'accidentStatus'
  ];

  // 각 섹션별 적용 가능한 활성 문항 수
  const activeSections = Object.keys(sectionCounts).filter(sec => sectionCounts[sec] > 0);

  if (activeSections.length > 0) {
    applicableSectionIds = activeSections;
    excludedSectionIds = ALL_SECTIONS.filter(s => !applicableSectionIds.includes(s));
  } else {
    // 2026년 3분기이거나 기본 fallback: 위험요인 영역만 적용
    applicableSectionIds = ['hazardIdentificationAndControl'];
    excludedSectionIds = ['safetyManagementSystem', 'safetyPolicyEvaluation', 'accidentStatus'];
  }

  // 2026년 3분기인 경우 강제 적용: 2026년 3분기는 운영기준상 "위험요인 파악 및 통제"만 해당
  if (quarterKey.includes('2026') && quarterKey.includes('3분기')) {
    applicableSectionIds = ['hazardIdentificationAndControl'];
    excludedSectionIds = ['safetyManagementSystem', 'safetyPolicyEvaluation', 'accidentStatus'];
  }

  const applicableQuestionCount = allQuarterItems.filter(item => {
    if (!item || (item as any).isExcluded === true || (item as any).enabled === false) return false;
    const secId = normalizeSectionId(item.division);
    return applicableSectionIds.includes(secId);
  }).length;

  const hasRoleBasedQuestions = applicableSectionIds.includes('safetyPolicyEvaluation') && totalRoleQuestions > 0;

  const scope: ApplicableInspectionScope = {
    quarterKey,
    applicableSectionIds,
    excludedSectionIds,
    applicableQuestionIds: [],
    hasRoleBasedQuestions,
    applicableQuestionCount
  };

  if ((import.meta as any).env?.DEV || typeof window !== 'undefined') {
    console.log('[DASHBOARD_SCOPE_RESOLVED]', {
      quarterKey,
      templateId: scope.templateId || 'N/A',
      applicableSectionIds: scope.applicableSectionIds,
      applicableQuestionCount: scope.applicableQuestionCount,
      excludedSectionIds: scope.excludedSectionIds,
      hasRoleBasedQuestions: scope.hasRoleBasedQuestions
    });
  }

  return scope;
}

/**
 * 개별 점검 문항이 현재 분기 Scope 상에서 적용 가능한 문항인지 판정합니다.
 * 
 * @param question 점검 문항 객체
 * @param scope 분기 적용 Scope
 * @returns boolean
 */
export function isQuestionApplicable(
  question: { id?: string; questionId?: string; division?: string; isExcluded?: boolean; enabled?: boolean },
  scope: ApplicableInspectionScope
): boolean {
  if (!question) return false;
  if (question.isExcluded === true || question.enabled === false) {
    return false;
  }

  const sectionId = normalizeSectionId(question.division);
  if (!scope.applicableSectionIds.includes(sectionId)) {
    return false;
  }

  if (scope.applicableQuestionIds && scope.applicableQuestionIds.length > 0) {
    const qId = question.id || question.questionId;
    if (qId && !scope.applicableQuestionIds.includes(qId)) {
      return false;
    }
  }

  return true;
}

/**
 * 선택 분기 Scope에 기초하여 특정 점검 레코드의 득점, 만점, 백분율 득점률을 동적으로 산출합니다.
 * 적용 문항이 없는 영역이나 제외된 항목은 분모/분자에서 완벽히 차단됩니다.
 * 
 * @param record 점검 레코드
 * @param scope 적용 Scope
 * @returns { score: number; maxScore: number; percentage: number | null; isApplicable: boolean }
 */
export function calculateApplicableQuarterScore(
  record: InspectionRecord,
  scope: ApplicableInspectionScope
): {
  score: number;
  maxScore: number;
  percentage: number | null;
  isApplicable: boolean;
} {
  logFunctionCall('inspectionScope.calculateApplicableQuarterScore', { recordId: record?.id, quarterKey: scope.quarterKey });

  if (!record || record.status !== '완료' || !Array.isArray(record.items)) {
    return { score: 0, maxScore: 0, percentage: null, isApplicable: false };
  }

  let earnedScore = 0;
  let maxPossibleScore = 0;
  let validCount = 0;

  record.items.forEach(item => {
    if (!isQuestionApplicable(item, scope)) return;

    const opts = item.scoreOptions || {};
    const maxVal = Math.max(
      opts['우수'] !== undefined ? Number(opts['우수']) : 0,
      opts['보통'] !== undefined ? Number(opts['보통']) : 0,
      opts['미흡'] !== undefined ? Number(opts['미흡']) : 0
    );
    const itemMax = isNaN(maxVal) ? 0 : maxVal;
    const itemEarned = item.selectedAnswer ? (opts[item.selectedAnswer] || 0) : 0;

    earnedScore += itemEarned;
    maxPossibleScore += itemMax;
    validCount++;
  });

  if (validCount === 0 || maxPossibleScore === 0) {
    return { score: 0, maxScore: 0, percentage: null, isApplicable: false };
  }

  const percentage = Math.round((earnedScore / maxPossibleScore) * 100 * 10) / 10;

  return {
    score: earnedScore,
    maxScore: maxPossibleScore,
    percentage,
    isApplicable: true
  };
}

/**
 * 영역별(안전보건관리체계, 위험요인 파악 및 통제, 직책자 평가 등) 점수를 선택 분기 Scope에 맞춰 동적 계산합니다.
 * 적용 영역이 아닌 영역은 score: null, maxScore: 0, rate: null로 반환되어 "점검 제외"로 표기됩니다.
 */
export interface SectionScoreDetail {
  sectionId: string;
  sectionName: string;
  score: number | null;
  maxScore: number;
  rate: number | null;
  isExcluded: boolean;
}

export function calculateSectionScoresByScope(
  record: InspectionRecord,
  scope: ApplicableInspectionScope
): Record<string, SectionScoreDetail> {
  logFunctionCall('inspectionScope.calculateSectionScoresByScope', { recordId: record?.id });

  const result: Record<string, SectionScoreDetail> = {
    hazardIdentificationAndControl: {
      sectionId: 'hazardIdentificationAndControl',
      sectionName: '위험요인 파악 및 통제',
      score: null,
      maxScore: 0,
      rate: null,
      isExcluded: !scope.applicableSectionIds.includes('hazardIdentificationAndControl')
    },
    safetyManagementSystem: {
      sectionId: 'safetyManagementSystem',
      sectionName: '안전보건관리체계',
      score: null,
      maxScore: 0,
      rate: null,
      isExcluded: !scope.applicableSectionIds.includes('safetyManagementSystem')
    },
    safetyPolicyEvaluation: {
      sectionId: 'safetyPolicyEvaluation',
      sectionName: '안전보건정책자/직책자평가',
      score: null,
      maxScore: 0,
      rate: null,
      isExcluded: !scope.applicableSectionIds.includes('safetyPolicyEvaluation')
    }
  };

  if (!record || record.status !== '완료') {
    return result;
  }

  // 1. 점검 요약본(InspectionSummary)으로 items가 없고 categoryScores가 사전 집계되어 있는 경우
  if (!Array.isArray(record.items) || record.items.length === 0) {
    const rawCategoryScores = (record as any).categoryScores;
    if (rawCategoryScores && typeof rawCategoryScores === 'object') {
      Object.keys(result).forEach(secKey => {
        const catData = rawCategoryScores[secKey];
        if (catData && catData.max > 0 && !result[secKey].isExcluded) {
          result[secKey].score = catData.earned;
          result[secKey].maxScore = catData.max;
          result[secKey].rate = catData.rate !== null && catData.rate !== undefined 
            ? catData.rate 
            : Math.round((catData.earned / catData.max) * 100 * 10) / 10;
        }
      });
      return result;
    }
    return result;
  }

  const sectionTotals: Record<string, { earned: number; max: number; count: number }> = {
    hazardIdentificationAndControl: { earned: 0, max: 0, count: 0 },
    safetyManagementSystem: { earned: 0, max: 0, count: 0 },
    safetyPolicyEvaluation: { earned: 0, max: 0, count: 0 }
  };

  record.items.forEach(item => {
    if (!isQuestionApplicable(item, scope)) return;
    const secId = normalizeSectionId(item.division);
    if (!sectionTotals[secId]) {
      sectionTotals[secId] = { earned: 0, max: 0, count: 0 };
    }

    const opts = item.scoreOptions || {};
    const maxVal = Math.max(
      opts['우수'] !== undefined ? Number(opts['우수']) : 0,
      opts['보통'] !== undefined ? Number(opts['보통']) : 0,
      opts['미흡'] !== undefined ? Number(opts['미흡']) : 0
    );
    const itemMax = isNaN(maxVal) ? 0 : maxVal;
    const itemEarned = item.selectedAnswer ? (opts[item.selectedAnswer] || 0) : 0;

    sectionTotals[secId].earned += itemEarned;
    sectionTotals[secId].max += itemMax;
    sectionTotals[secId].count++;
  });

  Object.keys(result).forEach(secKey => {
    const secData = sectionTotals[secKey];
    if (secData && secData.count > 0 && secData.max > 0 && !result[secKey].isExcluded) {
      result[secKey].score = secData.earned;
      result[secKey].maxScore = secData.max;
      result[secKey].rate = Math.round((secData.earned / secData.max) * 100 * 10) / 10;
    }
  });

  return result;
}
