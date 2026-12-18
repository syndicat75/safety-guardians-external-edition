/**
 * @file signatureUtils.ts
 * @description 전자 서명 데이터의 보존, 정규화(Normalization), 변경 감지(Core vs Non-Core) 및
 * 점검 완료 후 사후 변경 이력(postCompletionEditHistory) 관리를 총괄하는 전용 유틸리티 모듈입니다.
 */

import { InspectionRecord, InspectionSignatures, SignatureData, PostCompletionEditEntry } from '../types';

/**
 * 직책 키 매핑 정의 (표준 키와 별칭/호환 키 모음)
 */
const ROLE_ALIASES: Record<string, string[]> = {
  inspectorSecondary: ['inspectorSecondary', 'inspectorSub', 'secondary', 'sub'],
  inspectorPrimary: ['inspectorPrimary', 'inspectorMain', 'primary', 'main'],
  inspectorTeamLeader: ['inspectorTeamLeader', 'safetyTeamLead', 'centerManager', 'teamLeader', 'teamLead'],
  auditedSupervisor: ['auditedSupervisor', 'supervisor', 'auditedSup'],
  auditedSafetyOfficer: ['auditedSafetyOfficer', 'manager', 'safetyManager', 'safetyOfficer', 'auditedManager'],
  auditedGeneralManager: ['auditedGeneralManager', 'generalManager', 'auditedGeneral', 'siteManager'],
};

/**
 * 단일 서명 객체에서 유효한 이미지 data URL / HTTP URL을 추출하는 헬퍼
 */
export function extractSignatureImage(sigObj: any): string {
  if (!sigObj) return '';
  if (typeof sigObj === 'string') return sigObj;
  
  const img =
    sigObj.signatureImage ||
    sigObj.signatureDataUrl ||
    sigObj.signatureUrl ||
    sigObj.value ||
    sigObj.image ||
    sigObj.dataUrl ||
    '';
    
  return typeof img === 'string' ? img : '';
}

/**
 * 단일 서명 객체에서 서명자 성명을 추출하는 헬퍼
 */
export function extractSignerName(sigObj: any): string {
  if (!sigObj) return '';
  if (typeof sigObj === 'string') return '';
  return sigObj.signerName || sigObj.name || sigObj.signer || sigObj.userName || '';
}

/**
 * 단일 서명 객체에서 서명 일시를 추출하는 헬퍼
 */
export function extractSignedAt(sigObj: any): string {
  if (!sigObj) return '';
  if (typeof sigObj === 'string') return '';
  return sigObj.signedAt || sigObj.time || sigObj.date || sigObj.signedDate || '';
}

/**
 * 단일 서명 데이터 정규화
 */
export function normalizeSingleSignature(sigObj: any): SignatureData | undefined {
  if (!sigObj) return undefined;

  const image = extractSignatureImage(sigObj);
  const name = extractSignerName(sigObj);
  const time = extractSignedAt(sigObj);

  // 이미지, 이름, 시각 중 하나라도 존재하면 유효 서명으로 취급
  if (!image && !name && !time) return undefined;

  return {
    signerName: name,
    signatureImage: image,
    signedAt: time || new Date().toISOString(),
    signerPosition: sigObj.signerPosition || sigObj.position || sigObj.roleLabel || '',
    signerUid: sigObj.signerUid || sigObj.uid || '',
    status: (image || time) ? 'signed' : 'unsigned',
    roleCode: sigObj.roleCode || '',
    roleLabel: sigObj.roleLabel || '',
    signatureDataUrl: image,
    signatureUrl: image
  };
}

/**
 * 다양한 서명 저장 형태(배열, 단일 객체, 중첩 객체)를 표준 InspectionSignatures 데이터셋으로 완벽 정규화합니다.
 * @param rawData - record.signatures, record.approvalSignatures, 또는 record.signatureData
 * @returns 정규화된 6종 직책 결재 서명 데이터 세트
 */
export function normalizeInspectionSignatures(rawData: any): InspectionSignatures {
  const result: InspectionSignatures = {};
  if (!rawData || typeof rawData !== 'object') return result;

  // Case 1: 배열 형태인 경우 [{ role: 'inspectorSecondary', signatureImage: '...' }, ...]
  if (Array.isArray(rawData)) {
    rawData.forEach(item => {
      if (!item) return;
      const role = item.roleCode || item.role || item.signerRole || item.type;
      const normalized = normalizeSingleSignature(item);
      if (normalized) {
        for (const [stdKey, aliases] of Object.entries(ROLE_ALIASES)) {
          if (aliases.includes(role)) {
            result[stdKey] = normalized;
            result[aliases[1] || stdKey] = normalized; // 하위 호환 별칭 키에도 함께 복제
          }
        }
      }
    });
    return result;
  }

  // Case 2: 객체 형태인 경우
  for (const [stdKey, aliases] of Object.entries(ROLE_ALIASES)) {
    let foundSig: any = null;

    for (const alias of aliases) {
      if (rawData[alias]) {
        foundSig = rawData[alias];
        break;
      }
    }

    if (foundSig) {
      const normalized = normalizeSingleSignature(foundSig);
      if (normalized) {
        result[stdKey] = normalized;
        // 별칭 키에도 보존하여 기존 코드와의 호환성 완벽 유지
        if (aliases[1]) {
          result[aliases[1]] = normalized;
        }
      }
    }
  }

  return result;
}

/**
 * 기존 저장 서명과 새로운 폼 서명을 병합하되, 기존 서명이 누락되거나 지워지지 않도록 비파괴적 병합을 수행합니다.
 * @param existingSignatures - DB/로컬에 이미 저장되어 있던 원본 서명 데이터
 * @param newSignatures - 현재 입력 폼 상태의 서명 데이터
 * @returns 비파괴적으로 완전 병합된 서명 세트
 */
export function mergeSignaturesWithoutDeletion(
  existingSignatures?: InspectionSignatures,
  newSignatures?: InspectionSignatures
): InspectionSignatures {
  const normExisting = normalizeInspectionSignatures(existingSignatures);
  const normNew = normalizeInspectionSignatures(newSignatures);

  const merged: InspectionSignatures = { ...normExisting };

  for (const [stdKey, aliases] of Object.entries(ROLE_ALIASES)) {
    const existingSig = normExisting[stdKey];
    const newSig = normNew[stdKey];

    if (newSig && extractSignatureImage(newSig)) {
      // 새 폼에 실제 서명 이미지가 등록되어 있다면 새로운 서명으로 교체
      merged[stdKey] = newSig;
      if (aliases[1]) merged[aliases[1]] = newSig;
    } else if (existingSig && extractSignatureImage(existingSig)) {
      // 새 폼에 서명 이미지가 비어있다면, 기존 저장본의 서명 이미지를 완벽 보존
      merged[stdKey] = existingSig;
      if (aliases[1]) merged[aliases[1]] = existingSig;
    } else if (newSig) {
      // 이미지는 없으나 신규 작성자 이름 등이 있을 경우 병합
      merged[stdKey] = {
        ...existingSig,
        ...newSig,
        signatureImage: extractSignatureImage(existingSig) || extractSignatureImage(newSig)
      };
    }
  }

  return merged;
}

export interface InspectionChangeClassification {
  hasSignedContentChanges: boolean;
  hasAttachmentOnlyChanges: boolean;
  changedCoreFields: string[];
  changedNonCoreFields: string[];
}

/**
 * 완료된 점검기록의 수정사항이 '핵심 점검내용 변경(재서명 필요)'인지 '사진/첨부파일 사후 추가(서명 유지)'인지를 정밀 분류합니다.
 */
export function classifyCompletedInspectionChanges(
  originalRecord: Partial<InspectionRecord>,
  editedRecord: Partial<InspectionRecord>
): InspectionChangeClassification {
  const changedCoreFields: string[] = [];
  const changedNonCoreFields: string[] = [];

  // 1. 점검 답변(answers) 변경 비교
  const origAnswers = originalRecord.answers || {};
  const editedAnswers = editedRecord.answers || {};
  const answerKeys = new Set([...Object.keys(origAnswers), ...Object.keys(editedAnswers)]);
  let answerChanged = false;

  for (const key of answerKeys) {
    const origObj = origAnswers[key] as any;
    const editedObj = editedAnswers[key] as any;
    const origAns = typeof origObj === 'string' ? origObj : (origObj?.selectedAnswer || origObj?.answer || '');
    const editedAns = typeof editedObj === 'string' ? editedObj : (editedObj?.selectedAnswer || editedObj?.answer || '');
    if (origAns !== editedAns) {
      answerChanged = true;
      break;
    }
  }
  if (answerChanged) {
    changedCoreFields.push('체크리스트 점검 항목 답변 (양호/보통/미흡 등)');
  }

  // 2. 점수 및 평가 등급 변경 비교
  if (originalRecord.finalScore !== editedRecord.finalScore) {
    changedCoreFields.push(`최종 점수 (${originalRecord.finalScore ?? '-'}점 → ${editedRecord.finalScore ?? '-'}점)`);
  }
  if (originalRecord.finalGrade !== editedRecord.finalGrade) {
    changedCoreFields.push(`최종 평가 등급 (${originalRecord.finalGrade ?? '-'} → ${editedRecord.finalGrade ?? '-'})`);
  }

  // 3. 종합 개선요구사항 요약 변경 비교
  const origReq = (originalRecord.generalRequirement || '').trim();
  const editedReq = (editedRecord.generalRequirement || '').trim();
  if (origReq !== editedReq) {
    changedCoreFields.push('종합 주요 개선 요구사항');
  }

  // 4. 점검 기본 정보 변경 비교
  if (originalRecord.date !== editedRecord.date) {
    changedCoreFields.push(`점검일자 (${originalRecord.date ?? '-'} → ${editedRecord.date ?? '-'})`);
  }
  if (originalRecord.workplaceId !== editedRecord.workplaceId) {
    changedCoreFields.push('대상 사업장');
  }

  // 5. 점검자/수검자 성명 명의 변경 비교
  if (originalRecord.inspectorPrimary !== editedRecord.inspectorPrimary) {
    changedCoreFields.push('점검자(정) 명의');
  }
  if (originalRecord.inspectorSecondary !== editedRecord.inspectorSecondary) {
    changedCoreFields.push('점검자(부) 명의');
  }
  if (originalRecord.inspectorTeamLeader !== editedRecord.inspectorTeamLeader) {
    changedCoreFields.push('안전보건팀장/센터장 명의');
  }

  // 6. 비핵심 필드(사진, 첨부파일 등) 변경 비교
  const origPhotoCount = originalRecord.photos?.length || 0;
  const editedPhotoCount = editedRecord.photos?.length || 0;
  if (origPhotoCount !== editedPhotoCount) {
    changedNonCoreFields.push(`현장 사진 (${origPhotoCount}장 → ${editedPhotoCount}장)`);
  }

  const hasSignedContentChanges = changedCoreFields.length > 0;
  const hasAttachmentOnlyChanges = !hasSignedContentChanges && changedNonCoreFields.length > 0;

  return {
    hasSignedContentChanges,
    hasAttachmentOnlyChanges,
    changedCoreFields,
    changedNonCoreFields
  };
}

/**
 * 완료 후 사후 변경 이력(postCompletionEditHistory) 객체 생성 헬퍼
 */
export function createPostCompletionEditEntry(
  currentUser: any,
  photoCount: number,
  reason: string = '완료 후 현장사진 사후첨부',
  changedFields: string[] = []
): PostCompletionEditEntry {
  return {
    id: `EDIT-HIST-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    action: changedFields.length > 0 ? 'core_content_edited' : 'photo_added',
    editedAt: new Date().toISOString(),
    editedByUid: currentUser?.id || currentUser?.uid || 'unknown',
    editedByName: currentUser?.name || currentUser?.userName || currentUser?.email || '사용자',
    photoCount,
    reason,
    signaturesPreserved: changedFields.length === 0,
    changedFields
  };
}
