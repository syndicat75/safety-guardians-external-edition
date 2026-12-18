/**
 * @file improvementReportUtils.ts
 * @description 개선조치 경영진 보고서(Improvement Action Management Report) 생성을 위한
 *              데이터 필터링, 핵심 지표(KPI) 연산, 사업장/분야별 집계 및 CSV/엑셀 내보내기 유틸리티 모듈입니다.
 *              모든 함수는 완전한 docstring과 로깅(logFunctionCall, logEvent)을 준수합니다.
 */

import { ImprovementAction, ImprovementStatus, Workplace } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { WORKPLACES } from '../data/workplaces';
import { 
  getValidImprovementActions, 
  normalizeWorkplaceIdentity, 
  formatDisplayWorkplaceName,
  getCanonicalWorkplaceId,
  isActionCompleted,
  isActionOverdue
} from './correctiveActionUtils';

export { isActionCompleted, isActionOverdue };

/**
 * 보고서 필터링 옵션 인터페이스
 */
export interface ImprovementReportFilter {
  /** 시작일 (YYYY-MM-DD) */
  startDate: string;
  /** 종료일 (YYYY-MM-DD) */
  endDate: string;
  /** 사업장 ID ('ALL' 또는 사업장 고유 ID) */
  workplaceId: string;
  /** 조치 상태 필터 ('ALL' | 'COMPLETED' | 'IN_PROGRESS' | 'OVERDUE' | 개별 ImprovementStatus) */
  status: string;
  /** 위험도 필터 ('ALL' | 'low' | 'medium' | 'high' | 'critical') */
  riskLevel: string;
  /** 대분류 구분 ('ALL' 또는 특정 대분류) */
  division: string;
  /** 검색 키워드 (지적내용, 조치내용, 담당자, 사업장명 등) */
  searchKeyword: string;
  /** 기간 프리셋 ('1M' | '3M' | '6M' | 'THIS_YEAR' | 'ALL' | 'CUSTOM') */
  datePreset: '1M' | '3M' | '6M' | 'THIS_YEAR' | 'ALL' | 'CUSTOM';
}

/**
 * 경영진 보고서 핵심 KPI 통계 요약 인터페이스
 */
export interface ImprovementKpis {
  /** 총 개선요청 건수 */
  totalRequested: number;
  /** 조치 완료 건수 (최종완료 + 조치완료) */
  completedCount: number;
  /** 미완료(진행중) 건수 (접수, 조치중, 검토중, 반려) */
  inProgressCount: number;
  /** 기한초과 건수 */
  overdueCount: number;
  /** 조치 완료율 (%) (0 ~ 100) */
  completionRate: number;
  /** 기한 초과율 (%) (0 ~ 100) */
  overdueRate: number;
  /** 평균 조치 소요일 (일) */
  avgDaysToComplete: number;
  /** 고위험(High/Critical) 총 건수 */
  highRiskTotal: number;
  /** 고위험 조치완료 건수 */
  highRiskCompleted: number;
  /** 고위험 기한초과 건수 */
  highRiskOverdue: number;
}

/**
 * 사업장별 개선조치 현황 집계 데이터 인터페이스
 */
export interface WorkplaceImprovementSummary {
  /** 사업장 ID */
  workplaceId: string;
  /** 사업장명 */
  workplaceName: string;
  /** 총 요청 건수 */
  total: number;
  /** 조치 완료 건수 */
  completed: number;
  /** 미완료(진행중) 건수 */
  inProgress: number;
  /** 기한초과 건수 */
  overdue: number;
  /** 조치 완료율 (%) */
  completionRate: number;
  /** 평균 소요일 */
  avgDays: number;
}

/**
 * 대분류별 개선조치 현황 집계 데이터 인터페이스
 */
export interface DivisionImprovementSummary {
  /** 대분류명 */
  division: string;
  /** 총 요청 건수 */
  total: number;
  /** 조치 완료 건수 */
  completed: number;
  /** 미완료 건수 */
  inProgress: number;
  /** 기한초과 건수 */
  overdue: number;
  /** 조치 완료율 (%) */
  completionRate: number;
}

/**
 * 날짜 객체를 YYYY-MM-DD 형식의 문자열로 변환합니다.
 * 
 * @param {Date} date - 변환할 Date 객체
 * @returns {string} YYYY-MM-DD 형식의 날짜 문자열
 */
export function formatDateToYMD(date: Date): string {
  logFunctionCall('improvementReportUtils.formatDateToYMD');
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 기간 프리셋 코드에 따라 시작일과 종료일 문자열을 반환합니다.
 * 
 * @param {'1M' | '3M' | '6M' | 'THIS_YEAR' | 'ALL' | 'CUSTOM'} preset - 기간 프리셋 키
 * @returns {{ startDate: string; endDate: string }} 계산된 시작일 및 종료일 (YYYY-MM-DD)
 */
export function getDateRangeForPreset(preset: '1M' | '3M' | '6M' | 'THIS_YEAR' | 'ALL' | 'CUSTOM'): { startDate: string; endDate: string } {
  logFunctionCall('improvementReportUtils.getDateRangeForPreset', { preset });
  const today = new Date();
  const endDate = formatDateToYMD(today);

  if (preset === '1M') {
    const start = new Date(today);
    start.setMonth(start.getMonth() - 1);
    return { startDate: formatDateToYMD(start), endDate };
  }

  if (preset === '3M') {
    const start = new Date(today);
    start.setMonth(start.getMonth() - 3);
    return { startDate: formatDateToYMD(start), endDate };
  }

  if (preset === '6M') {
    const start = new Date(today);
    start.setMonth(start.getMonth() - 6);
    return { startDate: formatDateToYMD(start), endDate };
  }

  if (preset === 'THIS_YEAR') {
    const start = new Date(today.getFullYear(), 0, 1);
    return { startDate: formatDateToYMD(start), endDate };
  }

  if (preset === 'ALL') {
    return { startDate: '2020-01-01', endDate };
  }

  // CUSTOM or fallback
  const fallbackStart = new Date(today);
  fallbackStart.setMonth(fallbackStart.getMonth() - 3);
  return { startDate: formatDateToYMD(fallbackStart), endDate };
}

// isActionCompleted 및 isActionOverdue는 correctiveActionUtils.ts 단일 진실 공급원(SSOT)을 재사용/재내보내기 합니다.

/**
 * 조치 소요 일수를 계산합니다. (완료일 - 요청일/점검일)
 * 
 * @param {string | undefined} startDateStr - 시작일 (점검일 또는 생성일)
 * @param {string | undefined} endDateStr - 완료일
 * @returns {number | null} 소요일수 (유효하지 않을 시 null)
 */
export function calculateDaysDiff(startDateStr?: string, endDateStr?: string): number | null {
  if (!startDateStr || !endDateStr) return null;

  try {
    const start = new Date(startDateStr.slice(0, 10)).getTime();
    const end = new Date(endDateStr.slice(0, 10)).getTime();
    if (isNaN(start) || isNaN(end)) return null;

    const diffTime = end - start;
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
    return diffDays >= 0 ? diffDays : 0;
  } catch {
    return null;
  }
}

/**
 * 설정된 필터 조건에 부합하는 개선조치 목록만 선별합니다.
 * 공통 Source of Truth인 getValidImprovementActions를 사용하여
 * 비정상 항목(지적사항 없음, 특이사항 없음 등) 및 삭제/무효 데이터를 원천 배제합니다.
 * 
 * @param {ImprovementAction[]} actions - 원본 전체 개선조치 목록
 * @param {ImprovementReportFilter} filters - 필터 조건 객체
 * @returns {ImprovementAction[]} 필터링된 개선조치 배열
 */
export function filterImprovementActions(
  actions: ImprovementAction[],
  filters: ImprovementReportFilter
): ImprovementAction[] {
  logFunctionCall('improvementReportUtils.filterImprovementActions', {
    totalInput: actions.length,
    workplaceId: filters.workplaceId,
    status: filters.status,
    dateRange: `${filters.startDate} ~ ${filters.endDate}`
  });

  // 1. 단일 진실 공급원(Single Source of Truth)을 통해 비정상/삭제/placeholder 데이터를 전면 제외하고 정규화
  const validActions = getValidImprovementActions(actions);

  const { startDate, endDate, workplaceId, status, riskLevel, division, searchKeyword, datePreset } = filters;
  const lowerKeyword = (searchKeyword || '').trim().toLowerCase();

  const filtered = validActions.filter((action) => {
    // 2. 일자 필터링 (datePreset이 'ALL'이거나 시작/종료일이 없으면 전체 포함)
    if (datePreset !== 'ALL' && (startDate || endDate)) {
      const actionDate = action.inspectionDate || (action.createdAt ? action.createdAt.slice(0, 10) : '');
      if (startDate && actionDate && actionDate < startDate) return false;
      if (endDate && actionDate && actionDate > endDate) return false;
    }

    // 3. 사업장 필터링 (canonicalWorkplaceId 기준 정확 비교, displayWorkplaceName fallback)
    if (workplaceId && workplaceId !== 'ALL') {
      const targetWpId = getCanonicalWorkplaceId(workplaceId);
      const actWpId = getCanonicalWorkplaceId(action);

      if (targetWpId && actWpId) {
        if (targetWpId !== actWpId) return false;
      } else {
        const targetCleanDisplay = formatDisplayWorkplaceName(workplaceId);
        const actCleanDisplay = formatDisplayWorkplaceName(action.workplaceName);
        if (targetCleanDisplay && actCleanDisplay && targetCleanDisplay !== actCleanDisplay) {
          return false;
        }
      }
    }

    // 4. 조치 상태 필터링
    if (status && status !== 'ALL') {
      if (status === 'COMPLETED' || status === '최종완료') {
        if (!isActionCompleted(action)) return false;
      } else if (status === 'IN_PROGRESS' || status === '조치중') {
        if (isActionCompleted(action) || isActionOverdue(action)) return false;
      } else if (status === 'OVERDUE' || status === '기한초과') {
        if (!isActionOverdue(action)) return false;
      } else {
        if (action.status !== status) return false;
      }
    }

    // 5. 위험도 필터링
    if (riskLevel && riskLevel !== 'ALL') {
      if (action.riskLevel !== riskLevel) return false;
    }

    // 6. 대분류 필터링
    if (division && division !== 'ALL') {
      if (action.division !== division) return false;
    }

    // 7. 검색 키워드 필터링
    if (lowerKeyword) {
      const targetStr = [
        action.workplaceName || '',
        action.requirement || '',
        action.actionContent || '',
        action.question || '',
        action.inspector || '',
        action.assignee || '',
        action.department || '',
        action.remarks || '',
        action.reviewComment || ''
      ].join(' ').toLowerCase();

      if (!targetStr.includes(lowerKeyword)) return false;
    }

    return true;
  });

  logEvent('IMPROVEMENT_REPORT_FILTER', `Filtered ${actions.length} raw actions -> ${validActions.length} valid actions -> ${filtered.length} matching actions.`);
  return filtered;
}

/**
 * 개선조치 목록을 바탕으로 핵심 KPI 통계를 계산합니다.
 * 
 * @param {ImprovementAction[]} actions - 집계 대상 개선조치 목록
 * @returns {ImprovementKpis} 산출된 KPI 통계 객체
 */
export function calculateImprovementKpis(actions: ImprovementAction[]): ImprovementKpis {
  logFunctionCall('improvementReportUtils.calculateImprovementKpis', { count: actions.length });

  // 유효한 개선조치 건만 안전하게 산출 (단일 진실 공급원)
  const validActions = getValidImprovementActions(actions);

  let totalRequested = 0;
  let completedCount = 0;
  let inProgressCount = 0;
  let overdueCount = 0;
  let totalDaysSpent = 0;
  let completedWithDaysCount = 0;

  let highRiskTotal = 0;
  let highRiskCompleted = 0;
  let highRiskOverdue = 0;

  validActions.forEach((action) => {
    totalRequested += 1;

    const completed = isActionCompleted(action);
    const overdue = isActionOverdue(action);

    if (completed) {
      completedCount += 1;
      const compDate = action.finalCompletedDate || action.actionCompletedDate || (action.updatedAt ? action.updatedAt.slice(0, 10) : '');
      const reqDate = action.inspectionDate || (action.createdAt ? action.createdAt.slice(0, 10) : '');
      const days = calculateDaysDiff(reqDate, compDate);
      if (days !== null) {
        totalDaysSpent += days;
        completedWithDaysCount += 1;
      }
    } else if (overdue) {
      overdueCount += 1;
    } else {
      inProgressCount += 1;
    }

    // 위험도 통계
    if (action.riskLevel === 'high' || action.riskLevel === 'critical') {
      highRiskTotal += 1;
      if (completed) {
        highRiskCompleted += 1;
      } else if (overdue) {
        highRiskOverdue += 1;
      }
    }
  });

  const completionRate = totalRequested > 0 ? Math.round((completedCount / totalRequested) * 100 * 10) / 10 : 0;
  const overdueRate = totalRequested > 0 ? Math.round((overdueCount / totalRequested) * 100 * 10) / 10 : 0;
  const avgDaysToComplete = completedWithDaysCount > 0 ? Math.round((totalDaysSpent / completedWithDaysCount) * 10) / 10 : 0;

  return {
    totalRequested,
    completedCount,
    inProgressCount,
    overdueCount,
    completionRate,
    overdueRate,
    avgDaysToComplete,
    highRiskTotal,
    highRiskCompleted,
    highRiskOverdue
  };
}

/**
 * 개선조치 목록을 사업장별로 그룹화하여 요약 통계를 생성합니다.
 * 공통 Source of Truth인 getValidImprovementActions를 사용하여 유효성을 보장하고,
 * normalizeWorkplaceIdentity를 사용하여 사업장 ID를 고유 키로 삼고,
 * 표시명에서는 앞의 번호('4 제4사업장' -> '제4사업장')를 완전히 제거합니다.
 * 
 * @param {ImprovementAction[]} actions - 개선조치 데이터 목록
 * @param {Workplace[]} [workplacesRef=WORKPLACES] - 사업장 기준 마스터 리스트
 * @returns {WorkplaceImprovementSummary[]} 사업장별 요약 통계 배열 (완료율 오름차순/요청건수 내림차순 정렬)
 */
export function groupActionsByWorkplace(
  actions: ImprovementAction[],
  workplacesRef: Workplace[] = WORKPLACES
): WorkplaceImprovementSummary[] {
  logFunctionCall('improvementReportUtils.groupActionsByWorkplace', { count: actions.length });

  const validActions = getValidImprovementActions(actions);

  const summaryMap = new Map<string, {
    workplaceId: string;
    workplaceName: string;
    total: number;
    completed: number;
    inProgress: number;
    overdue: number;
    totalDays: number;
    completedWithDaysCount: number;
  }>();

  validActions.forEach((action) => {
    const wpIdentity = normalizeWorkplaceIdentity(action);
    const key = wpIdentity.workplaceId || wpIdentity.displayName || 'UNKNOWN';

    if (!summaryMap.has(key)) {
      summaryMap.set(key, {
        workplaceId: wpIdentity.workplaceId || 'UNKNOWN',
        workplaceName: wpIdentity.displayName || '미확인 사업장',
        total: 0,
        completed: 0,
        inProgress: 0,
        overdue: 0,
        totalDays: 0,
        completedWithDaysCount: 0
      });
    }

    const item = summaryMap.get(key)!;
    item.total += 1;

    const completed = isActionCompleted(action);
    const overdue = isActionOverdue(action);

    if (completed) {
      item.completed += 1;
      const compDate = action.finalCompletedDate || action.actionCompletedDate || (action.updatedAt ? action.updatedAt.slice(0, 10) : '');
      const reqDate = action.inspectionDate || (action.createdAt ? action.createdAt.slice(0, 10) : '');
      const days = calculateDaysDiff(reqDate, compDate);
      if (days !== null) {
        item.totalDays += days;
        item.completedWithDaysCount += 1;
      }
    } else if (overdue) {
      item.overdue += 1;
    } else {
      item.inProgress += 1;
    }
  });

  const result: WorkplaceImprovementSummary[] = Array.from(summaryMap.values()).map((s) => {
    const rate = s.total > 0 ? Math.round((s.completed / s.total) * 100 * 10) / 10 : 0;
    const avgDays = s.completedWithDaysCount > 0 ? Math.round((s.totalDays / s.completedWithDaysCount) * 10) / 10 : 0;

    return {
      workplaceId: s.workplaceId,
      workplaceName: s.workplaceName, // "제4사업장", "제24사업장" 등 앞 번호 없는 깔끔한 명칭
      total: s.total,
      completed: s.completed,
      inProgress: s.inProgress,
      overdue: s.overdue,
      completionRate: rate,
      avgDays
    };
  });

  // 정렬: 요청건수 내림차순, 동일 시 완료율 오름차순
  result.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    return a.completionRate - b.completionRate;
  });

  return result;
}

/**
 * 개선조치 목록을 점검 대분류(구분)별로 그룹화하여 통계를 산출합니다.
 * 
 * @param {ImprovementAction[]} actions - 개선조치 데이터 목록
 * @returns {DivisionImprovementSummary[]} 대분류별 통계 배열
 */
export function groupActionsByDivision(actions: ImprovementAction[]): DivisionImprovementSummary[] {
  logFunctionCall('improvementReportUtils.groupActionsByDivision', { count: actions.length });

  const validActions = getValidImprovementActions(actions);

  const divisionMap = new Map<string, {
    division: string;
    total: number;
    completed: number;
    inProgress: number;
    overdue: number;
  }>();

  validActions.forEach((action) => {
    const div = action.division || '일반 안전보건';

    if (!divisionMap.has(div)) {
      divisionMap.set(div, {
        division: div,
        total: 0,
        completed: 0,
        inProgress: 0,
        overdue: 0
      });
    }

    const item = divisionMap.get(div)!;
    item.total += 1;

    const completed = isActionCompleted(action);
    const overdue = isActionOverdue(action);

    if (completed) {
      item.completed += 1;
    } else if (overdue) {
      item.overdue += 1;
    } else {
      item.inProgress += 1;
    }
  });

  const result: DivisionImprovementSummary[] = Array.from(divisionMap.values()).map((d) => {
    const rate = d.total > 0 ? Math.round((d.completed / d.total) * 100 * 10) / 10 : 0;
    return {
      division: d.division,
      total: d.total,
      completed: d.completed,
      inProgress: d.inProgress,
      overdue: d.overdue,
      completionRate: rate
    };
  });

  result.sort((a, b) => b.total - a.total);
  return result;
}

/**
 * 고위험(High/Critical) 항목 및 기한 초과 항목을 중점 관리 리스트로 추출합니다.
 * 
 * @param {ImprovementAction[]} actions - 전체 개선조치 목록
 * @returns {ImprovementAction[]} 중점 관리 대상 개선조치 배열
 */
export function getHighRiskAndOverdueActions(actions: ImprovementAction[]): ImprovementAction[] {
  logFunctionCall('improvementReportUtils.getHighRiskAndOverdueActions', { count: actions.length });

  const validActions = getValidImprovementActions(actions);

  return validActions
    .filter((a) => !isActionCompleted(a) || a.riskLevel === 'high' || a.riskLevel === 'critical' || isActionOverdue(a))
    .sort((a, b) => {
      // 1순위: 미완료 기한초과
      const aOverdue = isActionOverdue(a);
      const bOverdue = isActionOverdue(b);
      if (aOverdue && !bOverdue) return -1;
      if (!aOverdue && bOverdue) return 1;

      // 2순위: 위험도 (critical > high > medium > low)
      const riskWeight: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
      const aRisk = riskWeight[a.riskLevel || 'medium'] || 2;
      const bRisk = riskWeight[b.riskLevel || 'medium'] || 2;
      if (bRisk !== aRisk) return bRisk - aRisk;

      // 3순위: 조치기한 빠른 순
      const aDue = a.dueDate || '9999-99-99';
      const bDue = b.dueDate || '9999-99-99';
      return aDue.localeCompare(bDue);
    });
}

/**
 * 개선조치 경영진 보고서 데이터를 CSV 형식 파일로 다운로드합니다.
 * 
 * @param {ImprovementAction[]} actions - 세부 개선조치 목록
 * @param {ImprovementKpis} kpis - 핵심 KPI 통계
 * @param {WorkplaceImprovementSummary[]} workplaceSummaries - 사업장별 집계
 * @param {{ reportTitle: string; periodText: string; generatedAt: string }} metadata - 보고서 메타데이터
 */
export function exportImprovementReportToCsv(
  actions: ImprovementAction[],
  kpis: ImprovementKpis,
  workplaceSummaries: WorkplaceImprovementSummary[],
  metadata: { reportTitle: string; periodText: string; generatedAt: string }
): void {
  logFunctionCall('improvementReportUtils.exportImprovementReportToCsv', {
    actionCount: actions.length,
    title: metadata.reportTitle
  });

  const lines: string[] = [];

  // UTF-8 BOM 추가 (Excel 한글 깨짐 방지)
  const BOM = '\uFEFF';

  // 1. 헤더 영역
  lines.push(`"${metadata.reportTitle}"`);
  lines.push(`"조회기간","${metadata.periodText}"`);
  lines.push(`"출력일시","${metadata.generatedAt}"`);
  lines.push('');

  // 2. 경영진 핵심 KPI 요약
  lines.push('"[1] 핵심 KPI 종합 요약"');
  lines.push('"총 개선요청 건수","조치완료 건수","미완료(진행중) 건수","기한초과 건수","조치 완료율","기한 초과율","평균 소요일"');
  lines.push(`"${kpis.totalRequested}건","${kpis.completedCount}건","${kpis.inProgressCount}건","${kpis.overdueCount}건","${kpis.completionRate}%","${kpis.overdueRate}%","${kpis.avgDaysToComplete}일"`);
  lines.push('');

  // 3. 사업장별 집계표
  lines.push('"[2] 사업장별 개선조치 현황"');
  lines.push('"사업장명","총 요청건수","완료건수","미완료건수","기한초과건수","조치 완료율(%)","평균 소요일(일)"');
  workplaceSummaries.forEach((w) => {
    lines.push(`"${w.workplaceName}","${w.total}","${w.completed}","${w.inProgress}","${w.overdue}","${w.completionRate}%","${w.avgDays}일"`);
  });
  lines.push('');

  // 4. 세부 개선조치 목록
  lines.push('"[3] 세부 개선조치 이행 내역"');
  lines.push('"No","사업장","점검일자","대분류","평가항목","미흡 및 지적사항","조치내용","조치기한","완료일자","상태","위험도","담당자","점검자"');
  
  actions.forEach((a, idx) => {
    const no = idx + 1;
    const wp = (a.workplaceName || '').replace(/"/g, '""');
    const inspDate = a.inspectionDate || (a.createdAt ? a.createdAt.slice(0, 10) : '');
    const div = (a.division || '').replace(/"/g, '""');
    const q = (a.question || '').replace(/"/g, '""');
    const req = (a.requirement || '').replace(/"/g, '""').replace(/\r?\n/g, ' ');
    const content = (a.actionContent || '').replace(/"/g, '""').replace(/\r?\n/g, ' ');
    const due = a.dueDate || '';
    const compDate = a.finalCompletedDate || a.actionCompletedDate || '';
    const status = a.status || '';
    const risk = a.riskLevel || '보통';
    const assignee = (a.assignee || a.department || '').replace(/"/g, '""');
    const inspector = (a.inspector || '').replace(/"/g, '""');

    lines.push(`"${no}","${wp}","${inspDate}","${div}","${q}","${req}","${content}","${due}","${compDate}","${status}","${risk}","${assignee}","${inspector}"`);
  });

  const csvContent = BOM + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  const safeFilename = `${metadata.reportTitle.replace(/[\s/\\:*?"<>|]/g, '_')}_${formatDateToYMD(new Date())}.csv`;
  link.setAttribute('download', safeFilename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  logEvent('CSV_EXPORT_SUCCESS', `Exported improvement report CSV: ${safeFilename}`);
}
