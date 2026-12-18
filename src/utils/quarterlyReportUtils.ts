/**
 * @file quarterlyReportUtils.ts
 * @description 전체 사업장 분기 안전보건 점검결과 경영진 보고서(Quarterly Inspection Executive Report)
 *              데이터 가공, KPI 지표 산출, 순위 집계, 전분기 증감 분석, 대분류별 취약분야 진단,
 *              반복/다빈도 지적사항 분석, 중대위험 및 개선조치 통계 산출 유틸리티입니다.
 *              모든 함수에 JSDoc docstring과 logger 호출을 포함합니다.
 */

import { getCompanyName } from '../config/companyBranding';
import { getDefaultIndustry } from '../config/companyBranding';
import { InspectionRecord, ImprovementAction, Workplace } from '../types';
import { WORKPLACES, getRegularInspectionWorkplacesForYear } from '../data/workplaces';
import { logFunctionCall } from './logger';
import {
  getValidImprovementActions,
  isActionCompleted,
  isActionOverdue,
  normalizeWorkplaceIdentity
} from './correctiveActionUtils';

export interface QuarterlyReportKpis {
  /** 전체 사업장 수 (등록 사업장 기준) */
  totalWorkplaces: number;
  /** 점검 대상 사업장 수 */
  targetWorkplaces: number;
  /** 점검 완료 사업장 수 */
  completedWorkplaces: number;
  /** 점검 완료율 (%) */
  completionRate: number;
  /** 전체 평균 점수 (scoreReliable === true 만 계산) */
  averageScore: number;
  /** 전분기 전체 평균 점수 */
  prevAverageScore: number | null;
  /** 전분기 대비 전체 평균 증감치 */
  averageScoreVariance: number | null;
  /** 우수 사업장 수 (finalGrade === 'excellent') */
  excellentCount: number;
  /** 보통 사업장 수 (finalGrade === 'normal') */
  normalCount: number;
  /** 미흡 사업장 수 (finalGrade === 'poor') */
  poorCount: number;
  /** 미실시/미점검 사업장 수 */
  uninspectedCount: number;
  /** 중대위험 총 발생 건수 */
  criticalFindingSum: number;
  /** 중대위험 미조치 건수 */
  unresolvedCriticalSum: number;
  /** 점검 연계 개선조치 총 요청 건수 */
  totalActionRequests: number;
  /** 개선조치 최종 완료 건수 */
  completedActions: number;
  /** 개선조치 진행/미완료 건수 */
  pendingActions: number;
  /** 개선조치 기한 초과 건수 */
  overdueActions: number;
  /** 개선조치 이행완료율 (%) */
  actionCompletionRate: number;
}

export interface QuarterlyWorkplaceResult {
  workplaceId: string;
  workplaceName: string;
  region: string;
  industry: string;
  rank: number | null; // scoreReliable === false 이거나 미실시 시 null
  hasInspection: boolean;
  isScoreReliable: boolean;
  currentScore: number | null; // 0점도 유효
  prevScore: number | null;
  variance: number | null;
  trend: 'UP' | 'DOWN' | 'EQUAL' | 'NONE';
  finalGrade: 'excellent' | 'normal' | 'poor' | 'notInspected' | 'excluded';
  gradeLabel: '우수' | '보통' | '미흡' | '미실시' | '점검 제외';
  inspectionDate?: string;
  inspectionId?: string;
  inspectorName?: string;
  finalGradeReason?: string | null;
  categoryScores?: {
    safetyManagementSystem?: { earned: number; max: number; rate: number | null };
    hazardIdentificationAndControl?: { earned: number; max: number; rate: number | null };
    safetyPolicyEvaluation?: { earned: number; max: number; rate: number | null };
    [key: string]: { earned: number; max: number; rate: number | null } | undefined;
  };
  criticalFindingCount: number;
  unresolvedCriticalCount: number;
  defectFindings: Array<{
    questionId: string;
    questionTitle?: string;
    question?: string;
    division?: string;
    severity?: string;
    count?: number;
  }>;
  actionStats: {
    total: number;
    completed: number;
    pending: number;
    overdue: number;
    completionRate: number;
  };
  isFocusManagement: boolean;
  focusReason?: string;
}

export interface CategoryScoreAggregate {
  key: string;
  label: string;
  earnedSum: number;
  maxSum: number;
  averageRate: number; // 0 ~ 100
  prevAverageRate: number | null;
  variance: number | null;
  status: '양호' | '보통' | '집중관리';
  weakWorkplaceCount: number; // 70% 미만 사업장 수
}

export interface DefectFindingAggregate {
  questionId: string;
  questionTitle: string;
  division: string;
  severity: string;
  workplaceCount: number;
  totalOccurrenceCount: number;
  workplaceNames: string[];
}

export interface RecurringDefectFinding {
  workplaceId: string;
  workplaceName: string;
  questionId: string;
  questionTitle: string;
  division: string;
  consecutiveQuarters: number;
  currentQuarterStatus: string;
  prevQuarterScore?: number | null;
}

export interface QuarterTrendItem {
  quarterKey: string; // "2026-Q3"
  quarterLabel: string; // "2026년 3분기"
  year: number;
  quarter: number;
  averageScore: number;
  completionRate: number;
  inspectedCount: number;
  excellentCount: number;
  normalCount: number;
  poorCount: number;
}

export interface ExecutiveQuarterlyReportData {
  year: number;
  quarter: number;
  quarterLabel: string;
  prevQuarterLabel: string;
  targetQuarterKey: string;
  prevQuarterKey: string;
  kpis: QuarterlyReportKpis;
  briefingText: string;
  workplaceResults: QuarterlyWorkplaceResult[];
  chartData: Array<{
    workplaceId: string;
    workplaceName: string;
    score: number;
    gradeLabel: '우수' | '보통' | '미흡';
    prevScore: number | null;
    variance: number | null;
    finalGrade: string;
    colorHex: string;
  }>;
  trend4Quarters: QuarterTrendItem[];
  categoryAggregates: CategoryScoreAggregate[];
  defectTop10: DefectFindingAggregate[];
  recurringDefects: RecurringDefectFinding[];
  criticalWorkplaces: QuarterlyWorkplaceResult[];
  topImproved: QuarterlyWorkplaceResult[];
  topDeclined: QuarterlyWorkplaceResult[];
  focusWorkplaces: QuarterlyWorkplaceResult[];
  uninspectedWorkplaces: Workplace[];
}

/**
 * 날짜(YYYY-MM-DD) 또는 분기 문자열로부터 연도(Year)와 분기(Quarter: 1~4)를 안전하게 판별합니다.
 * 
 * @param {string} [dateStr] - '2026-08-15' 또는 '2026년 3분기' 또는 '2026-Q3'
 * @param {string} [quarterStr] - '2026년 3분기', '2026-Q3', '3분기' 등
 * @returns {{ year: number; quarter: number; key: string; label: string }}
 */
export function parseYearQuarter(dateStr?: string, quarterStr?: string): {
  year: number;
  quarter: number;
  key: string;
  label: string;
} {
  logFunctionCall('quarterlyReportUtils.parseYearQuarter', { dateStr, quarterStr });

  let year = new Date().getFullYear();
  let quarter = Math.ceil((new Date().getMonth() + 1) / 3);

  // 1. quarterStr 명시 시 우선 분석
  if (quarterStr) {
    const qMatch = quarterStr.match(/(\d{4})?[^\d]*([1-4])\s*(분기|Q|q)?/);
    if (qMatch) {
      if (qMatch[1]) year = parseInt(qMatch[1], 10);
      if (qMatch[2]) quarter = parseInt(qMatch[2], 10);
      return {
        year,
        quarter,
        key: `${year}-Q${quarter}`,
        label: `${year}년 ${quarter}분기`
      };
    }
  }

  // 2. dateStr (YYYY-MM-DD) 분석
  if (dateStr) {
    const dMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (dMatch) {
      year = parseInt(dMatch[1], 10);
      const month = parseInt(dMatch[2], 10);
      quarter = Math.ceil(month / 3);
    }
  }

  return {
    year,
    quarter,
    key: `${year}-Q${quarter}`,
    label: `${year}년 ${quarter}분기`
  };
}

/**
 * 특정 연도와 분기의 이전 분기 정보를 반환합니다 (연도 경계 처리: 2026 Q1 -> 2025 Q4).
 * 
 * @param {number} year 
 * @param {number} quarter 
 * @returns {{ year: number; quarter: number; key: string; label: string }}
 */
export function getPreviousQuarter(year: number, quarter: number): {
  year: number;
  quarter: number;
  key: string;
  label: string;
} {
  logFunctionCall('quarterlyReportUtils.getPreviousQuarter', { year, quarter });
  if (quarter === 1) {
    return {
      year: year - 1,
      quarter: 4,
      key: `${year - 1}-Q4`,
      label: `${year - 1}년 4분기`
    };
  }
  return {
    year,
    quarter: quarter - 1,
    key: `${year}-Q${quarter - 1}`,
    label: `${year}년 ${quarter - 1}분기`
  };
}

/**
 * 점검 기록이 특정 연도/분기에 속하는지 판별합니다.
 * 
 * @param {InspectionRecord} rec 
 * @param {number} targetYear 
 * @param {number} targetQuarter 
 * @returns {boolean}
 */
export function isRecordInQuarter(
  rec: InspectionRecord,
  targetYear: number,
  targetQuarter: number
): boolean {
  if (!rec) return false;
  const parsed = parseYearQuarter(rec.date, rec.quarter);
  return parsed.year === targetYear && parsed.quarter === targetQuarter;
}

/**
 * 사업장 고유 ID 및 표준 명칭을 매핑합니다.
 * 
 * @param {string} rawWorkplaceId 
 * @param {string} rawWorkplaceName 
 * @returns {{ id: string; name: string; region: string; industry: string }}
 */
export function resolveWorkplaceIdentity(rawWorkplaceId?: string, rawWorkplaceName?: string) {
  const match = WORKPLACES.find(w => 
    (rawWorkplaceId && w.id === rawWorkplaceId) ||
    (rawWorkplaceName && (w.name === rawWorkplaceName || w.name.includes(rawWorkplaceName) || rawWorkplaceName.includes(w.name)))
  );

  if (match) {
    return {
      id: match.id,
      name: match.name,
      region: match.region || '기타',
      industry: match.industry || getDefaultIndustry()
    };
  }

  return {
    id: rawWorkplaceId || 'W_UNKNOWN',
    name: rawWorkplaceName || rawWorkplaceId || '미상 사업장',
    region: '기타',
    industry: getDefaultIndustry()
  };
}

/**
 * 점검 요약본(inspection_summaries)과 개선조치(improvement_actions)를 기반으로
 * 경영진 보고서에 필요한 모든 종합 분석 데이터를 정밀 집계합니다.
 * 
 * @param {InspectionRecord[]} inspections - 전체 점검 요약 기록 목록
 * @param {ImprovementAction[]} actions - 개선조치 목록
 * @param {number} targetYear - 대상 연도 (예: 2026)
 * @param {number} targetQuarter - 대상 분기 (1 ~ 4)
 * @returns {ExecutiveQuarterlyReportData}
 */
export function generateQuarterlyExecutiveReportData(
  inspections: InspectionRecord[],
  actions: ImprovementAction[] = [],
  targetYear: number,
  targetQuarter: number
): ExecutiveQuarterlyReportData {
  logFunctionCall('quarterlyReportUtils.generateQuarterlyExecutiveReportData', {
    inspectionCount: inspections?.length || 0,
    actionCount: actions?.length || 0,
    targetYear,
    targetQuarter
  });

  const targetQuarterInfo = {
    year: targetYear,
    quarter: targetQuarter,
    key: `${targetYear}-Q${targetQuarter}`,
    label: `${targetYear}년 ${targetQuarter}분기`
  };

  // 종료 사업장은 종료연도까지 과거 보고서에 포함하고 다음 연도부터 보고서 대상에서 제외
  const targetYearWorkplaces = getRegularInspectionWorkplacesForYear(targetYear);

  const prevQuarterInfo = getPreviousQuarter(targetYear, targetQuarter);

  // 1. 해당 분기 및 전분기 점검 완료 레코드 필터링
  const currentCompletedRecords = (inspections || []).filter(rec => 
    rec && rec.status === '완료' && isRecordInQuarter(rec, targetYear, targetQuarter)
  );

  const prevCompletedRecords = (inspections || []).filter(rec => 
    rec && rec.status === '완료' && isRecordInQuarter(rec, prevQuarterInfo.year, prevQuarterInfo.quarter)
  );

  // 사업장 ID별 맵 구성 (동일 사업장 중복 시 최신 완료 레코드 채택)
  const currentRecordMap = new Map<string, InspectionRecord>();
  currentCompletedRecords.forEach(rec => {
    const ident = resolveWorkplaceIdentity(rec.workplaceId, rec.workplaceName);
    const existing = currentRecordMap.get(ident.id);
    if (!existing || (rec.date && (!existing.date || rec.date > existing.date))) {
      currentRecordMap.set(ident.id, rec);
    }
  });

  const prevRecordMap = new Map<string, InspectionRecord>();
  prevCompletedRecords.forEach(rec => {
    const ident = resolveWorkplaceIdentity(rec.workplaceId, rec.workplaceName);
    const existing = prevRecordMap.get(ident.id);
    if (!existing || (rec.date && (!existing.date || rec.date > existing.date))) {
      prevRecordMap.set(ident.id, rec);
    }
  });

  // 2. 개선조치 매핑 (SSOT 정규화 후 inspectionId 기준 또는 workplaceId/quarter 기준)
  const validActions = getValidImprovementActions(actions || []);
  const currentActionMap = new Map<string, ImprovementAction[]>();
  validActions.forEach(act => {
    if (!act) return;
    const actParsed = parseYearQuarter(act.inspectionDate || act.createdAt || act.dueDate, act.quarter);
    const isMatchingQuarter = actParsed.year === targetYear && actParsed.quarter === targetQuarter;

    // 점검 ID가 매칭되거나, 같은 분기 같은 사업장일 때 할당
    const wpIdent = normalizeWorkplaceIdentity(act);
    let wpId = wpIdent.workplaceId || act.workplaceId;
    if (!wpId && act.workplaceName) {
      const match = WORKPLACES.find(w => w.name === act.workplaceName || act.workplaceName.includes(w.name));
      if (match) wpId = match.id;
    }

    if (wpId && (isMatchingQuarter || (act.inspectionId && Array.from(currentRecordMap.values()).some(r => r.id === act.inspectionId)))) {
      const list = currentActionMap.get(wpId) || [];
      list.push(act);
      currentActionMap.set(wpId, list);
    }
  });

  // 3. 29개 전체 사업장 대상 결과 모델 생성
  const workplaceResults: QuarterlyWorkplaceResult[] = targetYearWorkplaces.map(wp => {
    const rec: any = currentRecordMap.get(wp.id);
    const prevRec: any = prevRecordMap.get(wp.id);
    const wpActions = currentActionMap.get(wp.id) || [];

    // 개선조치 통계 계산
    const actTotal = wpActions.length;
    let actCompleted = 0;
    let actOverdue = 0;
    wpActions.forEach(a => {
      if (isActionCompleted(a)) actCompleted++;
      else if (isActionOverdue(a)) actOverdue++;
    });
    const actPending = actTotal - actCompleted;
    const actRate = actTotal > 0 ? Math.round((actCompleted / actTotal) * 100) : 100;

    if (!rec) {
      // 미실시 사업장
      return {
        workplaceId: wp.id,
        workplaceName: wp.name,
        region: wp.region || '경인권역',
        industry: wp.industry || getDefaultIndustry(),
        rank: null,
        hasInspection: false,
        isScoreReliable: false,
        currentScore: null,
        prevScore: prevRec?.scoreReliable !== false && typeof prevRec?.normalizedScore === 'number' ? prevRec.normalizedScore : null,
        variance: null,
        trend: 'NONE',
        finalGrade: 'notInspected',
        gradeLabel: '미실시',
        criticalFindingCount: 0,
        unresolvedCriticalCount: 0,
        defectFindings: [],
        actionStats: {
          total: actTotal,
          completed: actCompleted,
          pending: actPending,
          overdue: actOverdue,
          completionRate: actRate
        },
        isFocusManagement: true,
        focusReason: '해당 분기 안전보건 점검 미실시'
      };
    }

    // 완료 점검 데이터 파싱
    const isReliable = rec.scoreReliable !== false;
    const currentScore = isReliable && typeof rec.normalizedScore === 'number' ? rec.normalizedScore : (isReliable && typeof rec.finalScore === 'number' ? rec.finalScore : null);
    const prevScore = prevRec && prevRec.scoreReliable !== false && typeof prevRec.normalizedScore === 'number' ? prevRec.normalizedScore : null;
    
    let variance: number | null = null;
    let trend: 'UP' | 'DOWN' | 'EQUAL' | 'NONE' = 'NONE';
    if (currentScore !== null && prevScore !== null) {
      variance = Math.round((currentScore - prevScore) * 10) / 10;
      if (variance > 0) trend = 'UP';
      else if (variance < 0) trend = 'DOWN';
      else trend = 'EQUAL';
    }

    // 등급 결정: summary.finalGrade 우선 보존 (중대위험 강등 등 보존)
    let finalGrade: 'excellent' | 'normal' | 'poor' | 'notInspected' | 'excluded' = 'normal';
    let gradeLabel: '우수' | '보통' | '미흡' | '미실시' | '점검 제외' = '보통';

    if (rec.finalGrade === 'excellent' || rec.gradeLabel === '우수') {
      finalGrade = 'excellent';
      gradeLabel = '우수';
    } else if (rec.finalGrade === 'poor' || rec.gradeLabel === '미흡') {
      finalGrade = 'poor';
      gradeLabel = '미흡';
    } else if (rec.finalGrade === 'excluded' || rec.gradeLabel === '점검 제외') {
      finalGrade = 'excluded';
      gradeLabel = '점검 제외';
    } else {
      finalGrade = 'normal';
      gradeLabel = '보통';
    }

    // defectFindings 파싱
    const defectFindings = Array.isArray(rec.defectFindings) && rec.defectFindings.length > 0
      ? rec.defectFindings
      : Array.isArray(rec.urgentFindings)
      ? rec.urgentFindings.map((u: any) => ({
          questionId: u.id,
          questionTitle: u.question,
          question: u.question,
          division: u.division,
          severity: '중대위험',
          count: u.count || 1
        }))
      : [];

    const criticalCount = rec.criticalFindingCount || 0;
    const unresolvedCritical = rec.unresolvedCriticalCount || rec.unresolvedCriticalFindingCount || 0;

    // 집중관리 사유 산출
    let isFocus = false;
    const focusReasons: string[] = [];
    if (finalGrade === 'poor') {
      isFocus = true;
      focusReasons.push('평가점수 미흡(70점 미만)');
    }
    if (unresolvedCritical > 0) {
      isFocus = true;
      focusReasons.push(`중대위험 미조치 ${unresolvedCritical}건`);
    }
    if (variance !== null && variance <= -5) {
      isFocus = true;
      focusReasons.push(`전분기 대비 점수 급락(${variance}점)`);
    }
    if (actOverdue >= 2) {
      isFocus = true;
      focusReasons.push(`개선조치 기한초과 ${actOverdue}건`);
    }

    return {
      workplaceId: wp.id,
      workplaceName: wp.name,
      region: wp.region || '경인권역',
      industry: wp.industry || getDefaultIndustry(),
      rank: null, // 순위는 아래에서 소팅 후 부여
      hasInspection: true,
      isScoreReliable: isReliable,
      currentScore,
      prevScore,
      variance,
      trend,
      finalGrade,
      gradeLabel,
      inspectionDate: rec.date,
      inspectionId: rec.id,
      inspectorName: rec.inspectorPrimary || rec.inspectorName || rec.createdBy,
      finalGradeReason: rec.finalGradeReason,
      categoryScores: rec.categoryScores,
      criticalFindingCount: criticalCount,
      unresolvedCriticalCount: unresolvedCritical,
      defectFindings,
      actionStats: {
        total: actTotal,
        completed: actCompleted,
        pending: actPending,
        overdue: actOverdue,
        completionRate: actRate
      },
      isFocusManagement: isFocus,
      focusReason: focusReasons.join(' / ') || undefined
    };
  });

  // 4. 순위 부여: scoreReliable === true 이고 점수가 있는 사업장만 내림차순 정렬
  const evaluatedList = workplaceResults.filter(r => r.hasInspection && r.isScoreReliable && r.currentScore !== null);
  evaluatedList.sort((a, b) => (b.currentScore as number) - (a.currentScore as number));
  
  evaluatedList.forEach((r, idx) => {
    r.rank = idx + 1;
  });

  // 전체 리스트도 점수 높은 순으로 정렬 (미실시 및 미신뢰는 맨 뒤로)
  workplaceResults.sort((a, b) => {
    if (a.rank !== null && b.rank !== null) return a.rank - b.rank;
    if (a.rank !== null) return -1;
    if (b.rank !== null) return 1;
    return a.workplaceName.localeCompare(b.workplaceName, 'ko');
  });

  // 5. 막대그래프 전용 데이터 배열 생성 (점수 높은 순 내림차순: 최고 점수가 가장 왼쪽)
  const chartData = evaluatedList.map(item => {
    let colorHex = '#2563eb'; // 우수 기본 파랑
    if (item.finalGrade === 'excellent') colorHex = '#2563eb';
    else if (item.finalGrade === 'normal') colorHex = '#f59e0b'; // 보통 주황
    else if (item.finalGrade === 'poor') colorHex = '#ef4444'; // 미흡 빨강

    return {
      workplaceId: item.workplaceId,
      workplaceName: item.workplaceName,
      score: item.currentScore as number,
      gradeLabel: item.gradeLabel as '우수' | '보통' | '미흡',
      prevScore: item.prevScore,
      variance: item.variance,
      finalGrade: item.finalGrade,
      colorHex
    };
  });

  // 6. KPI 요약 통계 계산
  const totalWorkplaces = targetYearWorkplaces.length;
  const targetWorkplaces = targetYearWorkplaces.length;
  const completedWorkplaces = evaluatedList.length;
  const completionRate = targetWorkplaces > 0 
    ? Math.round((completedWorkplaces / targetWorkplaces) * 1000) / 10 
    : 0;

  const validScores = evaluatedList.map(r => r.currentScore as number);
  const averageScore = validScores.length > 0 
    ? Math.round((validScores.reduce((sum, s) => sum + s, 0) / validScores.length) * 10) / 10 
    : 0;

  const prevValidScores = Array.from(prevRecordMap.values())
    .filter((r: any) => r.scoreReliable !== false && typeof r.normalizedScore === 'number')
    .map((r: any) => r.normalizedScore as number);
  const prevAverageScore = prevValidScores.length > 0
    ? Math.round((prevValidScores.reduce((sum, s) => sum + s, 0) / prevValidScores.length) * 10) / 10
    : null;

  const averageScoreVariance = prevAverageScore !== null
    ? Math.round((averageScore - prevAverageScore) * 10) / 10
    : null;

  const excellentCount = evaluatedList.filter(r => r.finalGrade === 'excellent').length;
  const normalCount = evaluatedList.filter(r => r.finalGrade === 'normal').length;
  const poorCount = evaluatedList.filter(r => r.finalGrade === 'poor').length;
  const uninspectedCount = totalWorkplaces - completedWorkplaces;

  const criticalFindingSum = workplaceResults.reduce((sum, r) => sum + r.criticalFindingCount, 0);
  const unresolvedCriticalSum = workplaceResults.reduce((sum, r) => sum + r.unresolvedCriticalCount, 0);

  const totalActionRequests = workplaceResults.reduce((sum, r) => sum + r.actionStats.total, 0);
  const completedActions = workplaceResults.reduce((sum, r) => sum + r.actionStats.completed, 0);
  const pendingActions = workplaceResults.reduce((sum, r) => sum + r.actionStats.pending, 0);
  const overdueActions = workplaceResults.reduce((sum, r) => sum + r.actionStats.overdue, 0);
  const actionCompletionRate = totalActionRequests > 0
    ? Math.round((completedActions / totalActionRequests) * 1000) / 10
    : 100;

  const kpis: QuarterlyReportKpis = {
    totalWorkplaces,
    targetWorkplaces,
    completedWorkplaces,
    completionRate,
    averageScore,
    prevAverageScore,
    averageScoreVariance,
    excellentCount,
    normalCount,
    poorCount,
    uninspectedCount,
    criticalFindingSum,
    unresolvedCriticalSum,
    totalActionRequests,
    completedActions,
    pendingActions,
    overdueActions,
    actionCompletionRate
  };

  // 7. 대분류별 평균 득점률 집계
  const categoryDefs = [
    { key: 'safetyManagementSystem', label: '안전보건관리체계' },
    { key: 'hazardIdentificationAndControl', label: '위험요인 파악 및 통제' },
    { key: 'safetyPolicyEvaluation', label: '안전보건직책자 평가' }
  ];

  const categoryAggregates: CategoryScoreAggregate[] = categoryDefs.map(def => {
    let earnedSum = 0;
    let maxSum = 0;
    let rateCount = 0;
    let rateSum = 0;
    let weakCount = 0;

    evaluatedList.forEach(r => {
      const cat = r.categoryScores?.[def.key];
      if (cat) {
        if (typeof cat.earned === 'number' && typeof cat.max === 'number' && cat.max > 0) {
          earnedSum += cat.earned;
          maxSum += cat.max;
        }
        if (typeof cat.rate === 'number') {
          rateSum += cat.rate;
          rateCount++;
          if (cat.rate < 70) weakCount++;
        }
      }
    });

    const averageRate = rateCount > 0 
      ? Math.round((rateSum / rateCount) * 10) / 10 
      : maxSum > 0 
      ? Math.round((earnedSum / maxSum) * 1000) / 10 
      : 80.0;

    let status: '양호' | '보통' | '집중관리' = '보통';
    if (averageRate >= 85) status = '양호';
    else if (averageRate < 70) status = '집중관리';

    return {
      key: def.key,
      label: def.label,
      earnedSum,
      maxSum,
      averageRate,
      prevAverageRate: null, // 추후 다분기 누적 시 반영
      variance: null,
      status,
      weakWorkplaceCount: weakCount
    };
  });

  // 8. 공통 다빈도 지적사항 TOP 10 집계
  const defectMap = new Map<string, {
    questionId: string;
    questionTitle: string;
    division: string;
    severity: string;
    workplaces: Set<string>;
    totalCount: number;
  }>();

  workplaceResults.forEach(wpRes => {
    wpRes.defectFindings.forEach(df => {
      const qId = df.questionId || df.question || 'DEFECT_UNKNOWN';
      const existing = defectMap.get(qId) || {
        questionId: qId,
        questionTitle: df.questionTitle || df.question || '지적 문항',
        division: df.division || '현장점검',
        severity: df.severity || '일반결함',
        workplaces: new Set<string>(),
        totalCount: 0
      };
      existing.workplaces.add(wpRes.workplaceName);
      existing.totalCount += (df.count || 1);
      defectMap.set(qId, existing);
    });
  });

  const defectTop10: DefectFindingAggregate[] = Array.from(defectMap.values())
    .map(item => ({
      questionId: item.questionId,
      questionTitle: item.questionTitle,
      division: item.division,
      severity: item.severity,
      workplaceCount: item.workplaces.size,
      totalOccurrenceCount: item.totalCount,
      workplaceNames: Array.from(item.workplaces)
    }))
    .sort((a, b) => b.workplaceCount - a.workplaceCount || b.totalOccurrenceCount - a.totalOccurrenceCount)
    .slice(0, 10);

  // 9. 2분기 연속 반복 지적사항 분석
  const recurringDefects: RecurringDefectFinding[] = [];
  workplaceResults.forEach(curWp => {
    if (!curWp.hasInspection) return;
    const prevRec: any = prevRecordMap.get(curWp.workplaceId);
    if (!prevRec) return;

    const prevDefects = prevRec.defectFindings || [];
    curWp.defectFindings.forEach(curDf => {
      const isPrevMatch = prevDefects.some((pd: any) => 
        (pd.questionId && curDf.questionId && pd.questionId === curDf.questionId) ||
        (pd.question && curDf.question && pd.question === curDf.question)
      );

      if (isPrevMatch) {
        recurringDefects.push({
          workplaceId: curWp.workplaceId,
          workplaceName: curWp.workplaceName,
          questionId: curDf.questionId,
          questionTitle: curDf.questionTitle || curDf.question || '반복 지적사항',
          division: curDf.division || '현장점검',
          consecutiveQuarters: 2,
          currentQuarterStatus: '미개선 재지적',
          prevQuarterScore: curWp.prevScore
        });
      }
    });
  });

  // 10. 전분기 대비 개선 우수 TOP 5 및 점수 하락 사업장
  const improvedList = evaluatedList
    .filter(r => r.variance !== null && r.variance > 0)
    .sort((a, b) => (b.variance as number) - (a.variance as number));
  const topImproved = improvedList.slice(0, 5);

  const declinedList = evaluatedList
    .filter(r => r.variance !== null && r.variance < 0)
    .sort((a, b) => (a.variance as number) - (b.variance as number));
  const topDeclined = declinedList.slice(0, 5);

  // 11. 중대위험 발생 사업장 목록
  const criticalWorkplaces = workplaceResults.filter(r => r.criticalFindingCount > 0 || r.unresolvedCriticalCount > 0);

  // 12. 경영진 핵심 집중관리 사업장 (최대 5개소 추천)
  const focusWorkplaces = workplaceResults.filter(r => r.isFocusManagement).slice(0, 5);

  // 13. 미실시 사업장 목록
  const uninspectedWorkplaces = targetYearWorkplaces.filter(wp => !currentRecordMap.has(wp.id));

  // 14. 최근 4개 분기 추이 가공 (2025 Q4 ~ 2026 Q3 등)
  const trend4Quarters: QuarterTrendItem[] = [];
  const quartersToTrace = [
    getPreviousQuarter(prevQuarterInfo.year, prevQuarterInfo.quarter), // 2분기 전
    prevQuarterInfo, // 전분기
    targetQuarterInfo // 당해분기
  ];

  quartersToTrace.forEach(qInfo => {
    const qWorkplaceIds = new Set(getRegularInspectionWorkplacesForYear(qInfo.year).map(w => w.id));
    const qRecs = (inspections || []).filter((r: any) => {
      if (!(r && r.status === '완료' && isRecordInQuarter(r, qInfo.year, qInfo.quarter) && r.scoreReliable !== false && typeof r.normalizedScore === 'number')) {
        return false;
      }
      const identity = resolveWorkplaceIdentity(r.workplaceId, r.workplaceName);
      return qWorkplaceIds.has(identity.id);
    });
    const qScores = qRecs.map((r: any) => r.normalizedScore as number);
    const qAvg = qScores.length > 0 
      ? Math.round((qScores.reduce((a, b) => a + b, 0) / qScores.length) * 10) / 10 
      : 0;
    const qTargetCount = getRegularInspectionWorkplacesForYear(qInfo.year).length;
    const qRate = qTargetCount > 0 ? Math.round((qRecs.length / qTargetCount) * 1000) / 10 : 0;
    const qEx = qRecs.filter((r: any) => r.finalGrade === 'excellent' || r.gradeLabel === '우수').length;
    const qNorm = qRecs.filter((r: any) => r.finalGrade === 'normal' || r.gradeLabel === '보통').length;
    const qPoor = qRecs.filter((r: any) => r.finalGrade === 'poor' || r.gradeLabel === '미흡').length;

    trend4Quarters.push({
      quarterKey: qInfo.key,
      quarterLabel: qInfo.label,
      year: qInfo.year,
      quarter: qInfo.quarter,
      averageScore: qAvg,
      completionRate: qRate,
      inspectedCount: qRecs.length,
      excellentCount: qEx,
      normalCount: qNorm,
      poorCount: qPoor
    });
  });

  // 15. 경영진을 위한 데이터 기반 자동 요약 브리핑 문장 생성
  const lowestCat = [...categoryAggregates].sort((a, b) => a.averageRate - b.averageRate)[0];
  const highestScoreWp = evaluatedList[0];
  const lowestScoreWp = evaluatedList[evaluatedList.length - 1];

  const varianceWord = averageScoreVariance !== null
    ? averageScoreVariance > 0
      ? `전분기 대비 +${averageScoreVariance}점 상승`
      : averageScoreVariance < 0
      ? `전분기 대비 ${averageScoreVariance}점 하락`
      : '전분기와 동일한 수준을 유지'
    : '기준치';

  const briefingText = `${targetQuarterInfo.label} ${getCompanyName()} 전체 사업장(총 ${totalWorkplaces}개소 중 ${completedWorkplaces}개소 완료, 완료율 ${completionRate}%)의 종합 안전보건 점검 결과, 전사 평균점수는 ${averageScore}점으로 ${varianceWord}했습니다. 점검 완료 사업장 중 우수 등급은 ${excellentCount}개소(${Math.round((excellentCount / (completedWorkplaces || 1)) * 100)}%), 보통 등급은 ${normalCount}개소, 미흡 등급은 ${poorCount}개소로 집계되었습니다. 최고 득점 사업장은 [${highestScoreWp?.workplaceName || '-'}](${highestScoreWp?.currentScore || 0}점), 최저 득점 사업장은 [${lowestScoreWp?.workplaceName || '-'}](${lowestScoreWp?.currentScore || 0}점)입니다. 평가 대분류 중에서는 [${lowestCat?.label || '위험요인 파악 및 통제'}] 분야의 득점률(${lowestCat?.averageRate || 0}%)이 상대적으로 취약하여 차기 분기 집중 관리가 요구됩니다.`;

  return {
    year: targetYear,
    quarter: targetQuarter,
    quarterLabel: targetQuarterInfo.label,
    prevQuarterLabel: prevQuarterInfo.label,
    targetQuarterKey: targetQuarterInfo.key,
    prevQuarterKey: prevQuarterInfo.key,
    kpis,
    briefingText,
    workplaceResults,
    chartData,
    trend4Quarters,
    categoryAggregates,
    defectTop10,
    recurringDefects,
    criticalWorkplaces,
    topImproved,
    topDeclined,
    focusWorkplaces,
    uninspectedWorkplaces
  };
}

/**
 * 분기 점검 보고서 데이터를 CSV 형식으로 내보내기 위한 문자열을 생성합니다.
 * 
 * @param {ExecutiveQuarterlyReportData} data 
 * @returns {string} CSV UTF-8 문자열
 */
export function exportQuarterlyReportToCsv(data: ExecutiveQuarterlyReportData): string {
  logFunctionCall('quarterlyReportUtils.exportQuarterlyReportToCsv', { quarter: data?.quarterLabel });
  if (!data) return '';

  const rows: string[][] = [
    [`SAFETY GUARDIANS - ${data.quarterLabel} 전체 사업장 안전보건 점검결과 경영진 보고서`],
    [`작성일자`, new Date().toLocaleDateString('ko-KR')],
    [`전체 사업장`, `${data.kpis.totalWorkplaces}개소`, `점검 완료`, `${data.kpis.completedWorkplaces}개소`, `완료율`, `${data.kpis.completionRate}%`],
    [`전사 평균점수`, `${data.kpis.averageScore}점`, `전분기 대비`, `${data.kpis.averageScoreVariance !== null ? data.kpis.averageScoreVariance : '-'}점`],
    [],
    [`[사업장별 점검결과 순위표]`],
    [`순위`, `사업장명`, `권역`, `점검점수`, `안전등급`, `전분기 점수`, `증감`, `중대위험`, `개선조치(요청)`, `개선조치(완료)`, `개선조치(기한초과)`, `비고`]
  ];

  data.workplaceResults.forEach(res => {
    rows.push([
      res.rank !== null ? String(res.rank) : '미실시',
      res.workplaceName,
      res.region,
      res.currentScore !== null ? String(res.currentScore) : '-',
      res.gradeLabel,
      res.prevScore !== null ? String(res.prevScore) : '-',
      res.variance !== null ? (res.variance > 0 ? `+${res.variance}` : String(res.variance)) : '-',
      String(res.criticalFindingCount),
      String(res.actionStats.total),
      String(res.actionStats.completed),
      String(res.actionStats.overdue),
      res.focusReason || ''
    ]);
  });

  return rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
}
