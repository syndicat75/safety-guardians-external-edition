/**
 * @file exclusionDiagnostic.ts
 * @description ⑧ 점검 제외 사업장 집계 오류 진단 (EXCLUSION_STAT_ERROR)
 */

import { IntegrityIssue } from '../types';

export interface WorkplaceMasterDoc {
  id: string;
  name?: string;
  status?: string; // 'active', 'excluded', 'closed'
  isExcluded?: boolean;
  exclusionReason?: string;
}

export function diagnoseExclusionStatErrors(
  workplaces: WorkplaceMasterDoc[],
  dashboardCaches: any[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  const excludedWorkplaces = workplaces.filter((w) => w.status === 'excluded' || w.isExcluded);

  for (const cache of dashboardCaches) {
    if (!cache) continue;

    // 대시보드 캐시 대상 사업장 수에 제외 사업장이 포함되었는지 검사
    const targetCount = cache.targetWorkplaces || 0;
    const totalCount = cache.totalWorkplaces || workplaces.length;
    const cachedExcluded = cache.excludedCount || 0;

    if (excludedWorkplaces.length > 0 && targetCount === totalCount && cachedExcluded === 0) {
      issues.push({
        id: `issue_exclusion_stat_${cache.id}`,
        issueType: 'EXCLUSION_STAT_ERROR',
        severity: 'error',
        repairability: 'automatic',
        quarterKey: cache.quarterKey,
        sourceCollection: 'dashboard_cache',
        sourceDocumentId: cache.id,
        relatedDocuments: excludedWorkplaces.map((w) => ({
          collection: 'workplaces',
          documentId: w.id,
          relationship: 'excluded_workplace_master',
        })),
        title: `점검 제외 사업장의 점검이행률 분모 포함 오류 (${cache.quarterKey || cache.id})`,
        summary: `점검 제외 사업장(${excludedWorkplaces.length}개소)이 대시보드 점검 대상 분모(targetWorkplaces)에서 차감되지 않고 분모에 포함되어 전체 완료율이 왜곡되고 있습니다.`,
        detectedCause: '대시보드 통계 집계 쿼리에서 status == "excluded" 조건 필터링이 누락됨.',
        currentValue: {
          targetWorkplaces: targetCount,
          totalWorkplaces: totalCount,
          excludedCount: cachedExcluded,
        },
        expectedValue: {
          targetWorkplaces: Math.max(0, totalCount - excludedWorkplaces.length),
          totalWorkplaces: totalCount,
          excludedCount: excludedWorkplaces.length,
        },
        affectedFeatures: ['전국 사업장 점검 완료율 분모', '미실시·기한초과 사업장 대장'],
        recommendedAction: '통계 모듈에서 점검 제외 사업장 분모 제외 수식을 적용하고 대시보드 캐시를 갱신합니다.',
        repairPreview: {
          fieldsToUpdate: {
            targetWorkplaces: Math.max(0, totalCount - excludedWorkplaces.length),
            excludedCount: excludedWorkplaces.length,
            completionRate:
              Math.max(0, totalCount - excludedWorkplaces.length) > 0
                ? Math.round(
                    ((cache.completedCount || 0) / Math.max(1, totalCount - excludedWorkplaces.length)) * 1000
                  ) / 10
                : 0,
            updatedAt: new Date().toISOString(),
          },
          fieldsToPreserve: ['completedCount', 'quarterKey'],
        },
        detectedAt: new Date().toISOString(),
        status: 'open',
      });
    }
  }

  return issues;
}
