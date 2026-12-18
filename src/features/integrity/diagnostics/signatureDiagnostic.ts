/**
 * @file signatureDiagnostic.ts
 * @description ⑥ 디지털 서명 누락 / UI 매핑 오류 진단 (SIGNATURE_MISSING)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export interface SignatureHistoryDoc {
  id: string;
  inspectionId: string;
  signatures: Record<string, any>;
  createdAt?: string;
}

export function diagnoseSignatureMismatches(
  inspections: InspectionRecord[],
  signatureHistories: SignatureHistoryDoc[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  for (const record of inspections) {
    if (!record || record.status !== '완료') continue;

    const currentSigs = (record.signatures || {}) as Record<string, any>;
    const hasCurrentSigs = Boolean(
      currentSigs.inspectorSecondary?.signatureImage ||
      currentSigs.inspectorPrimary?.signatureImage ||
      currentSigs.auditedGeneralManager?.signatureImage ||
      currentSigs.inspector?.signatureImage ||
      currentSigs.inspector?.signatureData ||
      currentSigs.manager?.signatureImage ||
      currentSigs.inspectorSign ||
      currentSigs.managerSign ||
      Object.keys(currentSigs).some((k) => currentSigs[k]?.signatureImage || currentSigs[k]?.signatureData || currentSigs[k]?.signatureDataUrl)
    );

    const yearNum = typeof record.year === 'number' ? record.year : Number(record.year) || undefined;

    // 점검완료 표기인데 서명이 백지(empty)인 경우
    if (!hasCurrentSigs) {
      // 1. 과거 감사 이력 / 서명 이력 테이블에 서명 데이터가 존재하는지 탐색
      const historyMatch = signatureHistories.find(
        (h) => h.inspectionId === record.id && h.signatures && Object.keys(h.signatures).length > 0
      );

      if (historyMatch) {
        // 복구 가능 후보!
        issues.push({
          id: `issue_sig_history_recoverable_${record.id}`,
          issueType: 'SIGNATURE_MISSING',
          severity: 'error',
          repairability: 'automatic',
          year: yearNum,
          quarter: record.quarter,
          workplaceId: record.workplaceId,
          workplaceName: record.workplaceName,
          sourceCollection: 'inspections',
          sourceDocumentId: record.id,
          relatedDocuments: [
            {
              collection: 'signature_histories',
              documentId: historyMatch.id,
              relationship: 'previous_signature_backup',
            },
          ],
          title: `체크리스트 편집 시 디지털 서명 백지화 현상 (${record.workplaceName || record.workplaceId})`,
          summary: `점검완료된 체크리스트의 현재 서명 데이터가 빈칸으로 표시되나, 과거 서명 이력 백업(ID: ${historyMatch.id})에 서명 이미지가 보존되어 있어 복구 가능합니다.`,
          detectedCause: '체크리스트 재편집 및 저장 시 서명 상태 객체(signatures) 데이터 파싱 매핑 누락으로 초기화됨.',
          currentValue: {
            currentSignatures: currentSigs,
          },
          expectedValue: {
            restoredSignatures: historyMatch.signatures,
          },
          affectedFeatures: ['점검표 PDF 인쇄 결재란', '디지털 서명 법적 증빙 효력'],
          recommendedAction: '이전 백업 이력에서 디지털 서명 이미지 및 결재인 정보를 복원합니다.',
          repairPreview: {
            fieldsToUpdate: {
              signatures: historyMatch.signatures,
              updatedAt: new Date().toISOString(),
            },
            fieldsToPreserve: ['items', 'workplaceId', 'workplaceName', 'earnedScore'],
          },
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      } else {
        // 복구 불가 (수동 재서명 필요)
        issues.push({
          id: `issue_sig_missing_manual_${record.id}`,
          issueType: 'SIGNATURE_MISSING',
          severity: 'warning',
          repairability: 'manualOnly',
          year: yearNum,
          quarter: record.quarter,
          workplaceId: record.workplaceId,
          workplaceName: record.workplaceName,
          sourceCollection: 'inspections',
          sourceDocumentId: record.id,
          relatedDocuments: [],
          title: `완료 체크리스트 디지털 서명 데이터 누락 (${record.workplaceName || record.workplaceId})`,
          summary: `점검완료 레코드의 디지털 서명이 누락되었으며, 과거 감사 이력에서도 서명 데이터를 찾을 수 없습니다. (시스템이 가짜 서명을 임의 작성하지 않습니다)`,
          detectedCause: '점검 작성 당시 서명 누락 상태로 완료 처리되었거나 백업 이력이 존재하지 않음.',
          currentValue: {
            currentSignatures: currentSigs,
          },
          expectedValue: {
            requiredSignatures: '점검자 및 확인자 디지털 서명 재입력 필요',
          },
          affectedFeatures: ['점검표 PDF 결재란'],
          recommendedAction: '해당 점검표 수정 화면에서 실제 점검자/확인자가 서명을 재입력하시기 바랍니다.',
          detectedAt: new Date().toISOString(),
          status: 'open',
        });
      }
    }
  }

  return issues;
}
