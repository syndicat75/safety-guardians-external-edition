/**
 * @file inspectionPlanDiagnostic.ts
 * @description ① 점검완료 ↔ 점검계획 상태 불일치 진단 (INSPECTION_PLAN_MISMATCH)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export interface InspectionPlanDoc {
  id: string;
  workplaceId?: string;
  workplaceName?: string;
  quarterKey?: string; // e.g. '2026-Q3'
  year?: number;
  quarter?: number;
  status?: string; // 'planned', 'in_progress', 'completed', 'cancelled', 'excluded'
  linkedInspectionId?: string;
  completedAt?: string;
  scheduledDate?: string;
  assignedManager?: string;
}

export function diagnoseInspectionPlanMismatches(
  inspections: InspectionRecord[],
  plans: InspectionPlanDoc[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  // 완료된 점검 기록 모음 (draft 나 임시저장이 아닌 최종완료된 기록)
  const completedInspections = inspections.filter(
    (insp) => insp.status === '완료' || insp.isCompleted || insp.finalized
  );

  for (const insp of completedInspections) {
    const quarterKey = insp.quarterKey || (insp.year && insp.quarter ? `${insp.year}-Q${insp.quarter}` : undefined);
    
    const yearNum = typeof insp.year === 'number' ? insp.year : Number(insp.year) || undefined;

    // 1. 점검기록의 inspectionPlanId 가 지정된 경우 우선 매칭
    let matchedPlan: InspectionPlanDoc | undefined;
    if (insp.inspectionPlanId) {
      matchedPlan = plans.find((p) => p.id === insp.inspectionPlanId);
    }

    // 2. inspectionPlanId 가 없거나 찾지 못한 경우 workplaceId + quarterKey 대체 매칭
    if (!matchedPlan && insp.workplaceId && quarterKey) {
      const candidates = plans.filter(
        (p) => p.workplaceId === insp.workplaceId && (p.quarterKey === quarterKey || (p.year === yearNum && p.quarter === Number(insp.quarter)))
      );
      if (candidates.length === 1) {
        matchedPlan = candidates[0];
      } else if (candidates.length > 1) {
        // 단일 매칭이 불가능한 경우 -> 검토 필요(reviewRequired)
        issues.push({
          id: `issue_plan_ambiguous_${insp.id}`,
          issueType: 'INSPECTION_PLAN_MISMATCH',
          severity: 'warning',
          repairability: 'reviewRequired',
          year: yearNum,
          quarter: insp.quarter,
          quarterKey,
          workplaceId: insp.workplaceId,
          workplaceName: insp.workplaceName,
          sourceCollection: 'inspections',
          sourceDocumentId: insp.id,
          relatedDocuments: candidates.map((c) => ({
            collection: 'inspection_plans',
            documentId: c.id,
            relationship: 'matching_candidate_plan',
          })),
          title: `점검계획 매칭 다중 후보 존재 (${insp.workplaceName || insp.workplaceId})`,
          summary: `현장점검은 최종 완료되었으나, 동일 사업장·분기에 ${candidates.length}개의 점검계획 후보가 발견되었습니다. 수동으로 올바른 계획을 선택해 주세요.`,
          detectedCause: '점검기록에 단일 점검계획 ID(inspectionPlanId) 연결 정보가 누락되었으며, 분기별 후보 계획이 복수 존재함.',
          currentValue: {
            inspectionStatus: insp.status,
            inspectionPlanId: insp.inspectionPlanId || null,
            candidatePlanIds: candidates.map((c) => c.id),
          },
          expectedValue: {
            inspectionPlanStatus: 'completed',
            linkedInspectionId: insp.id,
          },
          affectedFeatures: ['경영진 대시보드 점검 이행률', '점검 일정 현황', '사업장별 점검 이력 대장'],
          recommendedAction: '다중 점검계획 중 실제 연결 대상 계획을 선택하여 동기화 연결을 수행하세요.',
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
        continue;
      }
    }

    // 매칭된 점검계획이 존재하는 경우 상태 검사
    if (matchedPlan) {
      if (matchedPlan.status !== 'completed' || matchedPlan.linkedInspectionId !== insp.id) {
        issues.push({
          id: `issue_plan_mismatch_${insp.id}_${matchedPlan.id}`,
          issueType: 'INSPECTION_PLAN_MISMATCH',
          severity: 'error',
          repairability: 'automatic',
          year: yearNum || matchedPlan.year,
          quarter: insp.quarter || matchedPlan.quarter,
          quarterKey: quarterKey || matchedPlan.quarterKey,
          workplaceId: insp.workplaceId || matchedPlan.workplaceId,
          workplaceName: insp.workplaceName || matchedPlan.workplaceName,
          sourceCollection: 'inspection_plans',
          sourceDocumentId: matchedPlan.id,
          relatedDocuments: [
            {
              collection: 'inspections',
              documentId: insp.id,
              relationship: 'finalized_inspection_record',
            },
          ],
          title: `현장점검 완료 및 점검일정 상태 불일치 (${insp.workplaceName || insp.workplaceId})`,
          summary: `현장점검기록은 완료(${insp.date || insp.completedAt}) 상태이나, 연동된 점검일정(ID: ${matchedPlan.id})이 여전히 '${matchedPlan.status || 'planned'}' 상태로 남아 있습니다.`,
          detectedCause: '점검 작성 완료 시점에 원격 Firestore 점검계획 업데이트 네트워크가 지연되었거나 동기화가 누락됨.',
          currentValue: {
            planStatus: matchedPlan.status || 'planned',
            linkedInspectionId: matchedPlan.linkedInspectionId || null,
            inspectionStatus: insp.status,
            inspectionDate: insp.date,
          },
          expectedValue: {
            planStatus: 'completed',
            linkedInspectionId: insp.id,
            completedAt: insp.completedAt || insp.date || new Date().toISOString(),
          },
          affectedFeatures: ['경영진 대시보드 점검 이행률 분자', '사업장 점검 예정 대장', '점검 기한 초과 알림'],
          recommendedAction: '점검계획 상태를 completed(점검완료)로 업데이트하고 연결점검기록 ID를 저장합니다.',
          repairPreview: {
            fieldsToUpdate: {
              status: 'completed',
              linkedInspectionId: insp.id,
              completedAt: insp.completedAt || insp.date || new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            fieldsToPreserve: ['scheduledDate', 'assignedManager', 'workplaceId', 'quarterKey'],
          },
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      }
    }
  }

  return issues;
}
