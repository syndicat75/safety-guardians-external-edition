/**
 * @file dashboardDiagnostic.ts
 * @description ② 대시보드 집계 불일치 진단 (DASHBOARD_STAT_MISMATCH)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export interface DashboardCacheDoc {
  id: string;
  quarterKey?: string;
  totalWorkplaces?: number;
  targetWorkplaces?: number;
  completedCount?: number;
  excludedCount?: number;
  completionRate?: number;
  updatedAt?: string;
}

export function diagnoseDashboardStatMismatches(
  inspections: InspectionRecord[],
  plans: any[],
  workplaces: any[],
  dashboardCaches: DashboardCacheDoc[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  // 분기별 집계 검사
  const quarterKeys = Array.from(
    new Set([
      ...inspections.map((i) => i.quarterKey || (i.year && i.quarter ? `${i.year}-Q${i.quarter}` : '')).filter(Boolean),
      ...plans.map((p) => p.quarterKey || (p.year && p.quarter ? `${p.year}-Q${p.quarter}` : '')).filter(Boolean),
    ])
  );

  for (const qKey of quarterKeys) {
    if (!qKey) continue;

    // 해당 분기의 원본 순수 집계
    const qInspections = inspections.filter(
      (i) => (i.quarterKey === qKey || `${i.year}-Q${i.quarter}` === qKey) && (i.status === '완료' || i.isCompleted || i.finalized)
    );
    const qPlans = plans.filter((p) => p.quarterKey === qKey || `${p.year}-Q${p.quarter}` === qKey);

    // 실제 완결 사업장 수 (중복 점검 제거 단일 사업장 수)
    const actualCompletedSiteIds = new Set(qInspections.map((i) => i.workplaceId).filter(Boolean));
    const actualCompletedCount = actualCompletedSiteIds.size;

    // 실제 대상 사업장 수 (전체 등록 사업장 중 점검 제외 사업장 제외)
    const activeWorkplaces = workplaces.filter((w) => w.isActive !== false && w.status !== 'excluded');
    const actualTargetCount = activeWorkplaces.length > 0 ? activeWorkplaces.length : (qPlans.length || workplaces.length);
    const actualExcludedCount = workplaces.filter((w) => w.status === 'excluded' || w.isExcluded).length;

    const actualCompletionRate = actualTargetCount > 0 ? (actualCompletedCount / actualTargetCount) * 100 : 0;

    // 캐시 문서 대조
    const cacheDoc = dashboardCaches.find((c) => c.quarterKey === qKey || c.id === `dash_${qKey}`);

    if (cacheDoc) {
      const cachedRate = cacheDoc.completionRate ?? 0;
      const cachedCompleted = cacheDoc.completedCount ?? 0;

      const countDiff = Math.abs(cachedCompleted - actualCompletedCount);
      const rateDiff = Math.abs(cachedRate - actualCompletionRate);

      if (countDiff > 0 || rateDiff > 0.5) {
        issues.push({
          id: `issue_dashboard_mismatch_${qKey}`,
          issueType: 'DASHBOARD_STAT_MISMATCH',
          severity: 'error',
          repairability: 'automatic',
          quarterKey: qKey,
          sourceCollection: 'dashboard_cache',
          sourceDocumentId: cacheDoc.id,
          relatedDocuments: [],
          title: `대시보드 통계 집계치 불일치 (${qKey})`,
          summary: `경영진 대시보드의 점검 완료 사업장 수(저장값: ${cachedCompleted}개) 및 달성률(저장값: ${cachedRate.toFixed(1)}%)이 원본 데이터 실시간 재집계치(완료: ${actualCompletedCount}개, 달성률: ${actualCompletionRate.toFixed(1)}%)와 다릅니다.`,
          detectedCause:
            '점검기록 추가/수정/제외 처리 시 대시보드 통계 캐시 트랜잭션 수신이 누락되었거나 비동기 갱신 오류가 발생함.',
          currentValue: {
            cachedCompletedCount: cachedCompleted,
            cachedCompletionRate: cachedRate,
            cachedTotalWorkplaces: cacheDoc.totalWorkplaces,
          },
          expectedValue: {
            actualCompletedCount,
            actualTargetCount,
            actualExcludedCount,
            actualCompletionRate: Math.round(actualCompletionRate * 10) / 10,
          },
          affectedFeatures: ['경영진 전용 대시보드 KPI 카드', '전국 사업장 상황판 이행률 헤더', '이행현황 통계 그래프'],
          recommendedAction: '실시 원본 점검기록을 기준으로 대시보드 원자적 캐시 통계 수치를 최신화합니다.',
          repairPreview: {
            fieldsToUpdate: {
              completedCount: actualCompletedCount,
              targetWorkplaces: actualTargetCount,
              excludedCount: actualExcludedCount,
              completionRate: Math.round(actualCompletionRate * 10) / 10,
              updatedAt: new Date().toISOString(),
            },
            fieldsToPreserve: ['quarterKey', 'createdAt'],
          },
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      }
    }
  }

  return issues;
}
