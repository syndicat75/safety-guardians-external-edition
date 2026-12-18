/**
 * @file inspectionGrade.ts
 * @description 전국 사업장 현장점검 종합등급 산정 및 점수 정규화를 담당하는 통일된 공통 유틸리티 모듈입니다.
 *              사업장 종합점수(100점 환산), 미조치 중대위험 항목 유무, 점검상태(완료/미점검/점검제외)를
 *              명확히 분리하여 일관되고 정밀한 평가 등급을 산출합니다.
 */

import { logFunctionCall } from './logger';

/**
 * 전국 사업장 점검 등급 산정 기준 정책 상수
 */
export const INSPECTION_GRADE_POLICY = {
  excellentMinimumScore: 90,
  normalMinimumScore: 80,
  poorMinimumScore: 0,
  criticalFindingOverridesScore: true,
  version: "2026.1"
} as const;

/**
 * 사업장 점검 등급 타입
 * - excellent: 우수 (종합점수 90점 이상)
 * - normal: 보통 (종합점수 80점 이상 90점 미만)
 * - poor: 미흡 (종합점수 80점 미만 또는 미조치 중대위험 존재)
 * - notInspected: 미점검 (선택 분기 최종완료 점검기록 없음)
 * - excluded: 점검 제외 (선택 분기 점검계획 status가 excluded)
 */
export type WorkplaceInspectionGrade =
  | "excellent"
  | "normal"
  | "poor"
  | "notInspected"
  | "excluded";

/**
 * 점검 완료 상태 판정 공통 헬퍼
 * "완료", "점검완료", "최종완료", "completed" 등 레거시/신규 상태값을 포괄 판정합니다.
 */
export function isInspectionCompletedStatus(status: unknown): boolean {
  if (!status) return false;
  const str = String(status).trim().toLowerCase();
  return (
    str === '완료' ||
    str === '점검완료' ||
    str === '최종완료' ||
    str === 'completed' ||
    str === 'done'
  );
}

/**
 * 다양한 형식의 등급 값(영문 enum, 한글 명칭, 대소문자 혼용, 앞뒤 공백 등)을
 * 표준 WorkplaceInspectionGrade ('excellent' | 'normal' | 'poor' | 'excluded' | 'notInspected')로 안전하게 정규화합니다.
 */
export function normalizeInspectionGrade(value: unknown): WorkplaceInspectionGrade | null {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  if (!str) return null;
  const lower = str.toLowerCase();

  // 1. 우수 (excellent)
  if (
    lower === 'excellent' ||
    lower === '우수' ||
    lower === 'a' ||
    lower === 'grade_a' ||
    lower === 'score_excellent'
  ) {
    return 'excellent';
  }

  // 2. 보통 (normal)
  if (
    lower === 'normal' ||
    lower === '보통' ||
    lower === 'b' ||
    lower === 'grade_b' ||
    lower === 'score_normal'
  ) {
    return 'normal';
  }

  // 3. 미흡 (poor)
  if (
    lower === 'poor' ||
    lower === '미흡' ||
    lower === 'c' ||
    lower === 'grade_c' ||
    lower === 'score_poor'
  ) {
    return 'poor';
  }

  // 4. 점검 제외 (excluded)
  if (
    lower === 'excluded' ||
    lower === '점검 제외' ||
    lower === '점검제외' ||
    lower === '제외'
  ) {
    return 'excluded';
  }

  // 5. 미점검 (notInspected)
  if (
    lower === 'notinspected' ||
    lower === 'not_inspected' ||
    lower === '미점검'
  ) {
    return 'notInspected';
  }

  return null;
}

/**
 * Firestore 및 이력 데이터의 점수(숫자, 문자열, "88점", raw score 등)를 100점 만점 기준으로 정규화합니다.
 * 
 * @param value 입력 점수 값
 * @param maxPossibleScore 항목 동적 만점 (예: 400점 만점인 경우 raw 점수를 100점 환산)
 * @returns 0 ~ 100 사이의 정규화된 숫자 score 또는 null
 */
export function normalizeInspectionScore(value: unknown, maxPossibleScore?: number): number | null {
  if (value === null || value === undefined || value === '') return null;

  let score: number;
  if (typeof value === 'number') {
    score = value;
  } else {
    const cleaned = String(value).replace('점', '').trim();
    score = Number(cleaned);
  }

  if (!Number.isFinite(score)) {
    return null;
  }

  // 만약 100점을 초과하고 maxPossibleScore가 100 초과로 주어진 경우 (예: 353점 / 400점 만점)
  if (score > 100 && maxPossibleScore && maxPossibleScore > 100) {
    score = (score / maxPossibleScore) * 100;
  }

  // 0 ~ 100 범위로 안착
  return Math.max(0, Math.min(100, Math.round(score * 10) / 10));
}

/**
 * 개별 점검문항이 미조치 상태의 중대위험(고위험) 항목인지 판정합니다.
 * 
 * @param item 점검 결과 문항 객체
 * @returns boolean
 */
export function isUnresolvedCriticalFinding(item: any): boolean {
  if (!item) return false;

  // 중대위험 식별 필드 확인
  const isCritical =
    item.isCritical === true ||
    item.isHighRisk === true ||
    item.highRisk === true ||
    item.criticalFinding === true ||
    item.immediateActionRequired === true ||
    ["critical", "high", "중대", "고위험"].includes(
      String(item.riskLevel ?? item.severity ?? item.hazardLevel ?? "")
        .trim()
        .toLowerCase()
    );

  // 미흡 문항 여부
  const isDefective = item.selectedAnswer === '미흡' || item.rating === '미흡' || item.status === '미흡';

  // 조치완료 여부
  const isResolved =
    ["completed", "resolved", "closed", "조치완료", "완료"].includes(
      String(item.actionStatus ?? item.status ?? item.improvementStatus ?? "")
        .trim()
        .toLowerCase()
    );

  return isCritical && (isDefective || !isResolved) && !isResolved;
}

/**
 * 사업장 종합점수, 최종완료 여부, 점검제외 여부, 미조치 중대위험 유무를 종합하여
 * 사업장의 최종 등급을 결정합니다.
 * 
 * @param params 입력 정보
 * @returns WorkplaceInspectionGrade
 */
export function resolveWorkplaceInspectionGrade({
  score,
  isCompleted,
  isExcluded = false,
  hasUnresolvedCriticalFinding = false
}: {
  score: number | null | undefined;
  isCompleted: boolean;
  isExcluded?: boolean;
  hasUnresolvedCriticalFinding?: boolean;
}): WorkplaceInspectionGrade {
  if (isExcluded) {
    return "excluded";
  }

  if (
    !isCompleted ||
    score === null ||
    score === undefined ||
    !Number.isFinite(score)
  ) {
    return "notInspected";
  }

  // 중대위험 항목이 미조치 상태로 남아있으면 점수와 관계없이 미흡으로 강등
  if (hasUnresolvedCriticalFinding) {
    return "poor";
  }

  if (score >= INSPECTION_GRADE_POLICY.excellentMinimumScore) {
    return "excellent";
  }

  if (score >= INSPECTION_GRADE_POLICY.normalMinimumScore) {
    return "normal";
  }

  return "poor";
}

/**
 * 등급 식별자 또는 한글 등급명, 레거시 필드값을 안전하게 한글 표준 명칭으로 반환합니다.
 * "보통", "우수", "미흡", "점검 제외", "미점검" 및 영문 enum/대소문자/공백을 모두 지원합니다.
 */
export function getWorkplaceGradeLabel(grade: unknown): string {
  const normalized = normalizeInspectionGrade(grade);
  if (normalized) {
    switch (normalized) {
      case 'excellent':
        return '우수';
      case 'normal':
        return '보통';
      case 'poor':
        return '미흡';
      case 'excluded':
        return '점검 제외';
      case 'notInspected':
        return '미점검';
    }
  }

  // fallback: 한글 문자열이 들어왔으나 공백 등이 포함된 경우
  if (typeof grade === 'string') {
    const trimmed = grade.trim();
    if (trimmed === '우수' || trimmed === '보통' || trimmed === '미흡' || trimmed === '점검 제외' || trimmed === '점검제외' || trimmed === '제외') {
      return trimmed.includes('제외') ? '점검 제외' : trimmed;
    }
    if (trimmed === '미점검') {
      return '미점검';
    }
  }

  return '미점검';
}

/**
 * 점수 기반 등급과 최종 등급의 차이 및 강등 사유를 도출합니다.
 */
export function getWorkplaceGradeReason({
  score,
  isCompleted,
  isExcluded = false,
  hasUnresolvedCriticalFinding = false,
  unresolvedCriticalCount = 0
}: {
  score: number | null | undefined;
  isCompleted: boolean;
  isExcluded?: boolean;
  hasUnresolvedCriticalFinding?: boolean;
  unresolvedCriticalCount?: number;
}): {
  scoreGrade: WorkplaceInspectionGrade;
  finalGrade: WorkplaceInspectionGrade;
  isDowngraded: boolean;
  reason: string | null;
} {
  if (isExcluded) {
    return { scoreGrade: 'excluded', finalGrade: 'excluded', isDowngraded: false, reason: null };
  }

  if (!isCompleted || score === null || score === undefined || !Number.isFinite(score)) {
    return { scoreGrade: 'notInspected', finalGrade: 'notInspected', isDowngraded: false, reason: null };
  }

  const scoreGrade: WorkplaceInspectionGrade =
    score >= INSPECTION_GRADE_POLICY.excellentMinimumScore ? 'excellent' :
    score >= INSPECTION_GRADE_POLICY.normalMinimumScore ? 'normal' : 'poor';

  const finalGrade = hasUnresolvedCriticalFinding ? 'poor' : scoreGrade;
  const isDowngraded = scoreGrade !== 'poor' && finalGrade === 'poor';
  const reason = isDowngraded
    ? `미조치 고위험 항목 ${unresolvedCriticalCount > 0 ? unresolvedCriticalCount + '건' : '존재'}`
    : null;

  return {
    scoreGrade,
    finalGrade,
    isDowngraded,
    reason
  };
}

/**
 * @function resolveUnifiedWorkplaceGrade
 * @description 점검 레코드/요약본의 finalGrade, grade, gradeLabel, scoreGrade, normalizedScore를
 *              지정된 우선순위와 규칙에 따라 표준화하여 단일화된 최종 등급 및 라벨을 반환합니다.
 *              
 * [등급 소스 우선순위]
 * 1. record.finalGrade
 * 2. record.grade
 * 3. record.gradeLabel
 * 4. record.scoreGrade
 * 
 * [원칙]
 * - 저장된 확정 등급(우수/보통/미흡 등)이 있으면 점수 재판정 없이 최우선 보존 (중대위험 강등 보존)
 * - 저장된 등급 필드가 모두 없거나 유효하지 않은 경우에만 점수/중대위험 fallback 수행
 * - status가 완료이고 점수가 유효하면(0점 포함) 절대 미점검으로 떨어지지 않음
 * - 오직 완료된 점검이 없거나 실제 미점검인 경우에만 'notInspected' (미점검) 반환
 */
export function resolveUnifiedWorkplaceGrade(record: any): {
  grade: WorkplaceInspectionGrade;
  gradeLabel: string;
  scoreBasedGrade: WorkplaceInspectionGrade;
  isDowngraded: boolean;
  downgradeReason: string | null;
  normalizedScore: number | null;
  isCompleted: boolean;
} {
  if (!record) {
    return {
      grade: 'notInspected',
      gradeLabel: '미점검',
      scoreBasedGrade: 'notInspected',
      isDowngraded: false,
      downgradeReason: null,
      normalizedScore: null,
      isCompleted: false
    };
  }

  const isCompleted = isInspectionCompletedStatus(record.status);
  const isExcluded = (record.status as string) === '점검제외' || (record.status as string) === 'excluded';

  if (isExcluded) {
    return {
      grade: 'excluded',
      gradeLabel: '점검 제외',
      scoreBasedGrade: 'excluded',
      isDowngraded: false,
      downgradeReason: null,
      normalizedScore: null,
      isCompleted: false
    };
  }

  // 점수 추출 및 정규화 (0점도 정상적인 유효 점수로 처리)
  const maxScore = Number(record.applicableMaxScore ?? record.maxPossibleScore ?? 0);
  let normalizedScore: number | null = null;

  // finalScore와 maxScore가 존재하는 경우 finalScore 기반의 100점 환산점수를 최우선 적용
  if (record.finalScore !== undefined && record.finalScore !== null && maxScore > 0) {
    normalizedScore = normalizeInspectionScore(record.finalScore, maxScore);
  }
  if (normalizedScore === null) {
    const rawScore = record.normalizedScore ?? record.finalScore ?? record.score ?? record.achievementRate;
    normalizedScore = normalizeInspectionScore(rawScore, maxScore > 0 ? maxScore : undefined);
  }

  const unresolvedCriticalCount = Number(
    record.unresolvedCriticalCount ??
    record.unresolvedCriticalFindingCount ??
    record.criticalFindingCount ??
    0
  );
  const hasUnresolvedCritical = unresolvedCriticalCount > 0;

  // 1. 점수 기반 순수 등급 산출 (scoreBasedGrade)
  let scoreBasedGrade: WorkplaceInspectionGrade = 'notInspected';
  if (normalizedScore !== null && Number.isFinite(normalizedScore)) {
    if (normalizedScore >= INSPECTION_GRADE_POLICY.excellentMinimumScore) {
      scoreBasedGrade = 'excellent';
    } else if (normalizedScore >= INSPECTION_GRADE_POLICY.normalMinimumScore) {
      scoreBasedGrade = 'normal';
    } else {
      scoreBasedGrade = 'poor';
    }
  }

  // 2. 저장된 확정 등급 우선순위 판별
  // 1순위: finalGrade, 2순위: grade, 3순위: gradeLabel, 4순위: scoreGrade
  const candidateFinal = normalizeInspectionGrade(record.finalGrade);
  const candidateGrade = normalizeInspectionGrade(record.grade);
  const candidateGradeLabel = normalizeInspectionGrade(record.gradeLabel);
  const candidateScoreGrade = normalizeInspectionGrade(record.scoreGrade);

  const explicitGrade = candidateFinal || candidateGrade || candidateGradeLabel || candidateScoreGrade;

  let finalGrade: WorkplaceInspectionGrade;
  let isDowngraded = false;
  let downgradeReason: string | null = record.finalGradeReason || null;

  if (explicitGrade && explicitGrade !== 'notInspected') {
    // 저장된 확정 등급 최우선 사용 (기존 미흡 강등 등 보존)
    finalGrade = explicitGrade;
    if (scoreBasedGrade !== 'poor' && finalGrade === 'poor') {
      isDowngraded = true;
      if (!downgradeReason) {
        downgradeReason = `미조치 중대위험 항목 ${unresolvedCriticalCount > 0 ? unresolvedCriticalCount + '건 ' : ''}존재로 미흡 강등`;
      }
    }
  } else if (isCompleted && normalizedScore !== null && Number.isFinite(normalizedScore)) {
    // 3. 저장된 등급이 전혀 없으나 완료점검이고 점수가 유효한 경우 (Fallback)
    if (hasUnresolvedCritical) {
      finalGrade = 'poor';
      isDowngraded = scoreBasedGrade !== 'poor';
      downgradeReason = `미조치 중대위험 항목 ${unresolvedCriticalCount}건 존재로 미흡 강등`;
    } else {
      finalGrade = scoreBasedGrade !== 'notInspected' ? scoreBasedGrade : 'poor';
    }
  } else if (isCompleted) {
    // 완료인데 점수도 등급도 없는 극단적 레거시인 경우 'normal' 기본값
    finalGrade = 'normal';
  } else {
    // 실제 미점검
    finalGrade = 'notInspected';
  }

  const gradeLabel = getWorkplaceGradeLabel(finalGrade);

  return {
    grade: finalGrade,
    gradeLabel,
    scoreBasedGrade: scoreBasedGrade !== 'notInspected' ? scoreBasedGrade : finalGrade,
    isDowngraded,
    downgradeReason,
    normalizedScore: isCompleted ? normalizedScore : null,
    isCompleted
  };
}

/**
 * 등급별 뱃지 스타일 및 UI 테마 속성을 제공합니다.
 */
export function getWorkplaceGradeBadgeStyle(grade: unknown) {
  const normalized = normalizeInspectionGrade(grade) || 'notInspected';
  switch (normalized) {
    case 'excellent':
      return {
        label: '우수',
        textColor: 'text-emerald-700',
        bgColor: 'bg-emerald-50',
        borderColor: 'border-emerald-200',
        dotColor: 'bg-emerald-500',
        hexColor: '#10b981'
      };
    case 'normal':
      return {
        label: '보통',
        textColor: 'text-amber-700',
        bgColor: 'bg-amber-50',
        borderColor: 'border-amber-200',
        dotColor: 'bg-amber-500',
        hexColor: '#f59e0b'
      };
    case 'poor':
      return {
        label: '미흡',
        textColor: 'text-rose-700',
        bgColor: 'bg-rose-50',
        borderColor: 'border-rose-200',
        dotColor: 'bg-rose-500',
        hexColor: '#f43f5e'
      };
    case 'excluded':
      return {
        label: '점검 제외',
        textColor: 'text-slate-600',
        bgColor: 'bg-slate-100',
        borderColor: 'border-slate-300',
        dotColor: 'bg-slate-400',
        hexColor: '#9ca3af'
      };
    case 'notInspected':
    default:
      return {
        label: '미점검',
        textColor: 'text-slate-500',
        bgColor: 'bg-slate-100',
        borderColor: 'border-slate-200',
        dotColor: 'bg-slate-400',
        hexColor: '#9ca3af'
      };
  }
}

/**
 * 진단 로그 기록
 */
export function logWorkplaceGradeDiagnosis(input: {
  workplaceId: string;
  inspectionId?: string;
  quarterKey?: string;
  isCompleted: boolean;
  score: number | null;
  normalDeficiencyCount?: number;
  criticalFindingCount?: number;
  unresolvedCriticalFindingCount?: number;
}) {
  const result = getWorkplaceGradeReason({
    score: input.score,
    isCompleted: input.isCompleted,
    hasUnresolvedCriticalFinding: (input.unresolvedCriticalFindingCount || 0) > 0,
    unresolvedCriticalCount: input.unresolvedCriticalFindingCount || 0
  });

  if ((import.meta as any).env?.DEV || typeof window !== 'undefined') {
    console.log('[WORKPLACE_GRADE_INPUT]', {
      workplaceId: input.workplaceId,
      inspectionId: input.inspectionId || 'N/A',
      quarterKey: input.quarterKey || 'N/A',
      isCompleted: input.isCompleted,
      score: input.score,
      normalDeficiencyCount: input.normalDeficiencyCount || 0,
      criticalFindingCount: input.criticalFindingCount || 0,
      unresolvedCriticalFindingCount: input.unresolvedCriticalFindingCount || 0
    });

    console.log('[WORKPLACE_GRADE_RESOLVED]', {
      workplaceId: input.workplaceId,
      scoreBasedGrade: getWorkplaceGradeLabel(result.scoreGrade),
      finalGrade: getWorkplaceGradeLabel(result.finalGrade),
      overrideApplied: result.isDowngraded,
      overrideReason: result.reason
    });
  }
}

/**
 * 권역 통계 진단 로그 기록
 */
export function logRegionalGradeSummary(summary: {
  regionId: string;
  completedCount: number;
  excellentCount: number;
  normalCount: number;
  poorCount: number;
  notInspectedCount: number;
  excludedCount: number;
  averageScore: number | null;
}) {
  if ((import.meta as any).env?.DEV || typeof window !== 'undefined') {
    console.log('[REGIONAL_GRADE_SUMMARY]', summary);
  }
}
