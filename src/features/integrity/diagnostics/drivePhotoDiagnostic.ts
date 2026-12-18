/**
 * @file drivePhotoDiagnostic.ts
 * @description ⑦ Google Drive 사진 ↔ 점검기록 메타데이터 불일치 진단 (DRIVE_PHOTO_MISMATCH)
 */

import { InspectionRecord } from '../../../types';
import { IntegrityIssue } from '../types';

export interface DriveFileMetaDoc {
  id: string; // drive file id or metadata doc id
  driveFileId?: string;
  inspectionId?: string;
  checklistItemId?: string;
  fileName?: string;
  webContentLink?: string;
  thumbnailLink?: string;
  createdAt?: string;
}

export function diagnoseDrivePhotoMismatches(
  inspections: InspectionRecord[],
  driveMetas: DriveFileMetaDoc[]
): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];

  // 1. Drive 메타데이터에는 inspectionId 가 매칭되어 있으나, 점검기록 photos 배열에 누락된 사진 탐색
  for (const meta of driveMetas) {
    if (!meta.inspectionId) continue;

    const insp = inspections.find((i) => i.id === meta.inspectionId);
    if (!insp) continue;

    const currentPhotos = insp.photos || [];
    const isPhotoAttached = currentPhotos.some(
      (p: any) =>
        (typeof p === 'string' && p.includes(meta.driveFileId || meta.id)) ||
        p.driveFileId === meta.driveFileId ||
        p.url === meta.webContentLink
    );

    if (!isPhotoAttached && meta.webContentLink) {
      issues.push({
        id: `issue_photo_unlinked_${meta.id}`,
        issueType: 'DRIVE_PHOTO_MISMATCH',
        severity: 'warning',
        repairability: 'automatic',
        year: insp.year,
        quarter: insp.quarter,
        workplaceId: insp.workplaceId,
        workplaceName: insp.workplaceName,
        sourceCollection: 'inspections',
        sourceDocumentId: insp.id,
        relatedDocuments: [
          {
            collection: 'drive_photo_metas',
            documentId: meta.id,
            relationship: 'unlinked_drive_photo',
          },
        ],
        title: `Google Drive 업로드 사진의 점검기록 누락 (${insp.workplaceName || insp.workplaceId})`,
        summary: `Google Drive 에 저장된 점검사진(파일명: ${meta.fileName || meta.id})이 해당 점검기록의 사진 첨부목록에 연동 표시되지 않고 있습니다.`,
        detectedCause: '사진은 Google Drive 저장소에 전송 완료되었으나, 점검기록 Document 내 photos URL 저장 중 네트워크 응답 지연 발생.',
        currentValue: {
          currentPhotoCount: currentPhotos.length,
          unlinkedPhotoUrl: meta.webContentLink,
        },
        expectedValue: {
          updatedPhotoCount: currentPhotos.length + 1,
          addedPhotoUrl: meta.webContentLink,
        },
        affectedFeatures: ['현장점검 사진 갤러리', 'PDF 인쇄 보고서 사진 첨부'],
        recommendedAction: 'Google Drive 사진 링크를 점검기록 사진 목록에 다시 연결합니다.',
        repairPreview: {
          fieldsToUpdate: {
            photos: [
              ...currentPhotos,
              {
                id: meta.id,
                driveFileId: meta.driveFileId || meta.id,
                url: meta.webContentLink,
                thumbnailUrl: meta.thumbnailLink || meta.webContentLink,
                name: meta.fileName || '현장 점검 사진',
                checklistItemId: meta.checklistItemId || null,
              },
            ],
            updatedAt: new Date().toISOString(),
          },
          fieldsToPreserve: ['items', 'workplaceId', 'workplaceName', 'earnedScore'],
        },
        detectedAt: new Date().toISOString(),
        status: 'open',
      });
    }
  }

  return issues;
}
