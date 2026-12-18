/**
 * @file improvementLinkDiagnostic.ts
 * @description ④ 개선요청서 ↔ 원본 체크리스트 연결 누락 진단 (IMPROVEMENT_LINK_MISSING)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export interface ImprovementActionDoc {
  id: string;
  sourceInspectionId?: string;
  sourceChecklistItemId?: string;
  workplaceId?: string;
  workplaceName?: string;
  issueTitle?: string;
  status?: string;
  actionContent?: string;
  assignedToName?: string;
  createdAt?: string;
}

export function diagnoseImprovementLinkMismatches(
  inspections: InspectionRecord[],
  improvementActions: ImprovementActionDoc[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  // 1. 점검기록 내 '불량' 또는 개선필요 항목 중 개선요청서 연결이 누락된 건 찾기
  for (const insp of inspections) {
    if (!insp || !Array.isArray(insp.items)) continue;

    const deficientItems = insp.items.filter(
      (item: any) =>
        item.rating === '불량' || item.actionStatus === 'required' || item.isDeficient || item.isImprovementTarget
    );

    for (const item of deficientItems) {
      const itemId = item.id || item.itemId;
      if (!itemId) continue;

      // 연결된 개선요청서 조회
      const linkedActions = improvementActions.filter(
        (act) => act.sourceInspectionId === insp.id && act.sourceChecklistItemId === itemId
      );

      const yearNum = typeof insp.year === 'number' ? insp.year : Number(insp.year) || undefined;

      if (linkedActions.length === 0) {
        // 혹시 sourceInspectionId 가 없지만 workplaceId + 문항내용으로 존재하는 유사 개선요청서가 있는지 탐색
        const orphanCandidates = improvementActions.filter(
          (act) =>
            (!act.sourceInspectionId || act.sourceInspectionId === 'unknown') &&
            act.workplaceId === insp.workplaceId &&
            act.issueTitle &&
            (item.question || item.itemText || item.title || '').includes(act.issueTitle.substring(0, 10))
        );

        if (orphanCandidates.length === 1) {
          // 1개 발견된 경우 -> 복구 제안 (repairability: automatic 또는 reviewRequired)
          const cand = orphanCandidates[0];
          issues.push({
            id: `issue_imp_link_${insp.id}_${itemId}`,
            issueType: 'IMPROVEMENT_LINK_MISSING',
            severity: 'warning',
            repairability: 'automatic',
            year: yearNum,
            quarter: insp.quarter,
            workplaceId: insp.workplaceId,
            workplaceName: insp.workplaceName,
            sourceCollection: 'improvement_actions',
            sourceDocumentId: cand.id,
            relatedDocuments: [
              {
                collection: 'inspections',
                documentId: insp.id,
                relationship: 'source_inspection_record',
              },
            ],
            title: `개선요청서 원본 점검기록 연결 누락 (${insp.workplaceName || insp.workplaceId})`,
            summary: `개선요청서(ID: ${cand.id}, 제목: ${cand.issueTitle || '미지정'})의 원본 점검기록 ID(sourceInspectionId)가 누락되어 점검표와 개선요청서 간 상호 연결이 끊어져 있습니다.`,
            detectedCause: '개선요청서 생성 시 원본 점검기록 ID 및 문항 ID 파라미터 전달이 유실됨.',
            currentValue: {
              improvementActionId: cand.id,
              sourceInspectionId: cand.sourceInspectionId || null,
              sourceChecklistItemId: cand.sourceChecklistItemId || null,
            },
            expectedValue: {
              sourceInspectionId: insp.id,
              sourceChecklistItemId: itemId,
            },
            affectedFeatures: ['점검기록 내 개선조치 이행현황 탭', '개선요청서 원본 추적 링크', '조치 이행률 통계'],
            recommendedAction: '개선요청서에 원본 점검기록 ID 및 해당 문항 ID를 연결 저장합니다.',
            repairPreview: {
              fieldsToUpdate: {
                sourceInspectionId: insp.id,
                sourceChecklistItemId: itemId,
                workplaceId: insp.workplaceId,
                workplaceName: insp.workplaceName,
                updatedAt: new Date().toISOString(),
              },
              fieldsToPreserve: ['issueTitle', 'actionContent', 'assignedToName', 'photos'],
            },
            detectedAt: new Date().toISOString(),
            status: 'open',
          });
        }
      } else if (linkedActions.length > 1) {
        // 중복 생성된 개선요청서가 존재하는 경우
        issues.push({
          id: `issue_imp_duplicate_${insp.id}_${itemId}`,
          issueType: 'IMPROVEMENT_LINK_MISSING',
          severity: 'warning',
          repairability: 'reviewRequired',
          year: yearNum,
          quarter: insp.quarter,
          workplaceId: insp.workplaceId,
          workplaceName: insp.workplaceName,
          sourceCollection: 'improvement_actions',
          sourceDocumentId: linkedActions[0].id,
          relatedDocuments: linkedActions.slice(1).map((a) => ({
            collection: 'improvement_actions',
            documentId: a.id,
            relationship: 'duplicate_improvement_action',
          })),
          title: `동일 지적문항에 중복 개선요청서 생성 (${insp.workplaceName || insp.workplaceId})`,
          summary: `점검문항(${item.itemNumber || itemId})에 대해 ${linkedActions.length}개의 중복 개선요청서 문서가 생성되어 있습니다.`,
          detectedCause: '개선요청서 발행 처리 중 연속 클릭 또는 저장 재시도로 인해 복수 문서가 저장됨.',
          currentValue: {
            linkedActionIds: linkedActions.map((a) => a.id),
          },
          expectedValue: {
            primaryActionId: linkedActions[0].id,
            archivedActionIds: linkedActions.slice(1).map((a) => a.id),
          },
          affectedFeatures: ['개선요청 건수 이중 집계', '이행률 왜곡'],
          recommendedAction: '주요 개선요청서를 유지하고 중복 문서를 보관(archive) 처리합니다.',
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      }
    }
  }

  return issues;
}
