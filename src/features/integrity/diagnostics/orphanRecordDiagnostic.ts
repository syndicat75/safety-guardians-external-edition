/**
 * @file orphanRecordDiagnostic.ts
 * @description ⑨ 고아 기록 진단 (ORPHAN_RECORD)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export function diagnoseOrphanRecords(
  inspections: InspectionRecord[],
  workplaces: any[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];
  const validWorkplaceIds = new Set(workplaces.map((w) => w.id));

  for (const record of inspections) {
    if (!record || !record.id) continue;

    const isMissingWorkplaceId = !record.workplaceId || record.workplaceId.trim() === '' || record.workplaceId === 'unknown';
    const isInvalidWorkplaceId = record.workplaceId && !validWorkplaceIds.has(record.workplaceId);

    if (isMissingWorkplaceId || isInvalidWorkplaceId) {
      // 사업장명(workplaceName)을 통해 마스터에서 단일 매칭되는지 시도
      const matchedWorkplaceByName = workplaces.find(
        (w) => w.name && record.workplaceName && w.name.trim() === record.workplaceName.trim()
      );

      const repairability = matchedWorkplaceByName ? 'automatic' : 'reviewRequired';

      const yearNum = typeof record.year === 'number' ? record.year : Number(record.year) || undefined;

      issues.push({
        id: `issue_orphan_${record.id}`,
        issueType: 'ORPHAN_RECORD',
        severity: 'error',
        repairability,
        year: yearNum,
        quarter: record.quarter,
        workplaceName: record.workplaceName,
        sourceCollection: 'inspections',
        sourceDocumentId: record.id,
        relatedDocuments: matchedWorkplaceByName
          ? [
              {
                collection: 'workplaces',
                documentId: matchedWorkplaceByName.id,
                relationship: 'matched_workplace_master',
              },
            ]
          : [],
        title: `사업장 연결 정보가 없거나 잘못된 고아 기록 (${record.workplaceName || '사업장 미상'})`,
        summary: `점검기록(ID: ${record.id})의 사업장 ID(workplaceId: '${record.workplaceId || '빈값'}')가 유효하지 않아 전체 목록 검색 및 권한 필터링에서 제외될 위험이 있습니다.`,
        detectedCause: '점검 생성 또는 마이그레이션 시 사업장 식별자 코드가 누락되거나 잘못 입력됨.',
        currentValue: {
          recordWorkplaceId: record.workplaceId || null,
          recordWorkplaceName: record.workplaceName || null,
        },
        expectedValue: {
          validWorkplaceId: matchedWorkplaceByName ? matchedWorkplaceByName.id : '사용자 매칭 필요',
          validWorkplaceName: matchedWorkplaceByName ? matchedWorkplaceByName.name : record.workplaceName,
        },
        affectedFeatures: ['사업장별 점검 목록 필터링', '소속 사업장 권한 가드', '지도 상황판 마커 노출'],
        recommendedAction: matchedWorkplaceByName
          ? '사업장명을 바탕으로 올바른 마스터 사업장 ID를 자동 연동합니다.'
          : '관리자가 수동으로 대상 사업장을 지정 연결하시기 바랍니다.',
        repairPreview: matchedWorkplaceByName
          ? {
              fieldsToUpdate: {
                workplaceId: matchedWorkplaceByName.id,
                workplaceName: matchedWorkplaceByName.name,
                siteId: matchedWorkplaceByName.id,
                siteName: matchedWorkplaceByName.name,
                updatedAt: new Date().toISOString(),
              },
              fieldsToPreserve: ['items', 'earnedScore', 'date', 'signatures'],
            }
          : undefined,
        detectedAt: new Date().toISOString(),
        status: 'open',
      });
    }
  }

  return issues;
}
