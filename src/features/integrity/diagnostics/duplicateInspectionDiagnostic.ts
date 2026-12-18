/**
 * @file duplicateInspectionDiagnostic.ts
 * @description ⑩ 중복 점검기록 진단 (DUPLICATE_INSPECTION)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export function diagnoseDuplicateInspections(
  inspections: InspectionRecord[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  // 사업장 ID + 분기 키 (또는 연도-분기) 기준으로 중복 완료 레코드 탐색
  const groups = new Map<string, InspectionRecord[]>();

  for (const record of inspections) {
    if (!record || !record.id || !record.workplaceId) continue;
    const qKey = record.quarterKey || (record.year && record.quarter ? `${record.year}-Q${record.quarter}` : undefined);
    if (!qKey) continue;

    const groupKey = `${record.workplaceId}___${qKey}`;
    const list = groups.get(groupKey) || [];
    list.push(record);
    groups.set(groupKey, list);
  }

  for (const [groupKey, list] of groups.entries()) {
    if (list.length > 1) {
      // 완료 및 정식 승인된 레코드 위주로 신뢰성 가중치 부여하여 주 문서(Primary) 선정
      const sorted = [...list].sort((a, b) => {
        // 1. finalized / 완료 우선
        const aCompleted = a.status === '완료' || a.isCompleted || a.finalized ? 1 : 0;
        const bCompleted = b.status === '완료' || b.isCompleted || b.finalized ? 1 : 0;
        if (aCompleted !== bCompleted) return bCompleted - aCompleted;

        // 2. 서명 유무
        const aSigCount = a.signatures ? Object.keys(a.signatures).length : 0;
        const bSigCount = b.signatures ? Object.keys(b.signatures).length : 0;
        if (aSigCount !== bSigCount) return bSigCount - aSigCount;

        // 3. 최신 수정일
        const aTime = new Date(a.updatedAt || a.date || 0).getTime();
        const bTime = new Date(b.updatedAt || b.date || 0).getTime();
        return bTime - aTime;
      });

      const primary = sorted[0];
      const duplicates = sorted.slice(1);

      for (const dup of duplicates) {
        const dupYearNum = typeof dup.year === 'number' ? dup.year : Number(dup.year) || undefined;
        issues.push({
          id: `issue_dup_insp_${dup.id}`,
          issueType: 'DUPLICATE_INSPECTION',
          severity: 'error',
          repairability: 'reviewRequired', // 안전을 위해 관리자 검토 후 통합/보관 권장
          year: dupYearNum,
          quarter: dup.quarter,
          quarterKey: dup.quarterKey || (dupYearNum && dup.quarter ? `${dupYearNum}-Q${dup.quarter}` : undefined),
          workplaceId: dup.workplaceId,
          workplaceName: dup.workplaceName,
          sourceCollection: 'inspections',
          sourceDocumentId: dup.id,
          relatedDocuments: [
            {
              collection: 'inspections',
              documentId: primary.id,
              relationship: 'primary_inspection_record',
            },
          ],
          title: `동일 사업장·분기 중복 점검기록 발견 (${dup.workplaceName || dup.workplaceId})`,
          summary: `동일 사업장·분기(${dup.quarterKey || (dupYearNum ? dupYearNum + '년 ' + (dup.quarter || '') + '분기' : '지정분기')})에 ${list.length}개의 중복 점검기록이 생성되어 있어 통계 이중 집계 위험이 있습니다.`,
          detectedCause: '동시 접속 작성 또는 네트워크 오프라인 재동기화 시 별도 ID로 이중 저장됨.',
          currentValue: {
            duplicateRecordId: dup.id,
            duplicateStatus: dup.status,
            duplicateDate: dup.date,
            primaryRecordId: primary.id,
          },
          expectedValue: {
            primaryRecordId: primary.id,
            duplicateAction: 'archive_and_link',
          },
          affectedFeatures: ['분기별 종합평가 이중 집계', '대시보드 완료 건수 왜곡'],
          recommendedAction: '관리자 검토 후 주요 점검기록 1건을 원본으로 지정하고, 부차 기록은 보관(archived) 처리합니다. (법적 증빙 보존을 위해 원본 물리 삭제 금지)',
          repairPreview: {
            fieldsToUpdate: {
              status: '보관(중복)',
              isArchived: true,
              archivedReason: `중복 점검기록 생성 (주 원본: ${primary.id})`,
              primaryRecordId: primary.id,
              updatedAt: new Date().toISOString(),
            },
            fieldsToPreserve: ['items', 'signatures', 'photos'],
          },
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      }
    }
  }

  return issues;
}
