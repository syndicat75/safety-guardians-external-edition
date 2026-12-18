/**
 * @file postCompletionUtils.ts
 * @description 점검 완료 기록 잠금, 사후보완(사진첨부, 첨부파일, 오탈자정정, 핵심개정) 전용 처리 및
 *              기존 서명·결재상태 보존, 이전 버전 스냅샷 생성, 감사로그 관리를 전담하는 유틸리티입니다.
 */

import { doc, getDoc, updateDoc, addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { db, runWithTimeout } from './firebase';
import {
  InspectionRecord,
  PostEditMode,
  CompletedRecordChangeType,
  RevisionHistoryEntry,
  PostCompletionEditEntry,
  InspectionSignatures
} from '../types';
import { logFunctionCall, logEvent } from './logger';
import { saveFullRecordToIndexedDB } from './inspectionDraftStorage';
import { normalizeItemPhotoLinksBeforeSave } from './photoUtils';
import { syncInspectionSummaryToFirestore, buildInspectionSummary } from './inspectionSummaryHelper';
import { upsertInspectionSummaryCache } from '../services/inspectionRepository';
import { APP_CONFIG } from '../config';

/**
 * 로컬스토리지 점검기록 영속성 동기화 헬퍼
 */
export function syncRecordToLocalStorage(record: InspectionRecord): void {
  try {
    const key = APP_CONFIG.STORAGE_KEYS.INPECTIONS;
    const stored = localStorage.getItem(key);
    if (stored) {
      const parsed = JSON.parse(stored) as InspectionRecord[];
      const idx = parsed.findIndex(r => r.id === record.id);
      if (idx !== -1) {
        parsed[idx] = { ...parsed[idx], ...record };
      } else {
        parsed.unshift(record);
      }
      localStorage.setItem(key, JSON.stringify(parsed));
    }
  } catch (e) {
    console.warn('[PostCompletion] Failed to sync record to localStorage:', e);
  }
}

/**
 * 완료기록 판단 함수
 * 아래 조건 중 하나라도 충족하면 완료기록(잠금 대상)으로 판정합니다.
 */
export function isInspectionLocked(inspection: InspectionRecord | null | undefined): boolean {
  if (!inspection) return false;
  
  // 명시적 잠금 해제 플래그 우선 존중
  if (inspection.isLocked === false) return false;
  if (inspection.isLocked === true) return true;

  const statusStr = String(
    inspection.status ?? inspection.approvalStatus ?? ''
  ).trim().toLowerCase();

  // 재결재/수정중/작성중 상태이면 잠금 해제
  if (['작성중', 'draft', 'pending', '대기', '임시저장', 'reapprovalrequired'].includes(statusStr)) {
    return false;
  }
  if (inspection.revisionStatus === 'reapprovalRequired') {
    return false;
  }

  const isCompletedStatus = ['completed', 'finalized', 'approved', '완료', '결재완료', '최종완료'].includes(statusStr);
  const hasCompletedTimestamp = Boolean(inspection.completedAt) || Boolean(inspection.finalizedAt);

  return isCompletedStatus || (hasCompletedTimestamp && statusStr !== '작성중');
}

/**
 * 점검 기록의 현재 개정 버전 번호 (기본 1)
 */
export function getInspectionRevisionNumber(inspection: InspectionRecord | null | undefined): number {
  if (!inspection) return 1;
  return typeof inspection.revisionNumber === 'number' && inspection.revisionNumber > 0
    ? inspection.revisionNumber
    : 1;
}

/**
 * 서명이 유효한 개정 버전 번호 (기본 1)
 */
export function getInspectionSignedRevisionNumber(inspection: InspectionRecord | null | undefined): number {
  if (!inspection) return 1;
  return typeof inspection.signedRevisionNumber === 'number' && inspection.signedRevisionNumber > 0
    ? inspection.signedRevisionNumber
    : getInspectionRevisionNumber(inspection);
}

/**
 * 핵심 서명 내용 관련 필드 목록
 */
export const SIGNED_CONTENT_FIELDS = [
  'workplaceId',
  'workplaceName',
  'date',
  'quarter',
  'inspectorName',
  'inspectorPosition',
  'items',
  'answers',
  'evaluationResults',
  'improvementRequirements',
  'generalRequirement',
  'itemScore',
  'deductionScore',
  'finalScore',
  'finalGrade'
] as const;

/**
 * 완료기록 변경 내용 분류 함수
 */
export function classifyCompletedRecordChanges(
  original: InspectionRecord,
  edited: Partial<InspectionRecord>
): {
  changeType: CompletedRecordChangeType;
  changedFields: string[];
  requiresReapproval: boolean;
  minorViolationReason?: string;
} {
  logFunctionCall('classifyCompletedRecordChanges', { id: original.id });

  const changedFields: string[] = [];
  let isCoreChanged = false;
  let minorViolationReason: string | undefined;

  // 1. 사업장 및 기본 정보 변경 추적 (오기입 정정은 허용하되 감사로그에 기록)
  if (edited.workplaceId !== undefined && edited.workplaceId !== original.workplaceId) {
    changedFields.push('workplaceId');
  }
  if (edited.workplaceName !== undefined && edited.workplaceName !== original.workplaceName) {
    changedFields.push('workplaceName');
  }
  if (edited.date !== undefined && edited.date !== original.date) {
    changedFields.push('date');
  }
  if (edited.quarter !== undefined && edited.quarter !== original.quarter) {
    changedFields.push('quarter');
  }
  if (edited.inspectorPrimary !== undefined && edited.inspectorPrimary !== original.inspectorPrimary) {
    changedFields.push('inspectorPrimary');
  }
  if (edited.inspectorSecondary !== undefined && edited.inspectorSecondary !== original.inspectorSecondary) {
    changedFields.push('inspectorSecondary');
  }
  if (edited.inspectorTeamLeader !== undefined && edited.inspectorTeamLeader !== original.inspectorTeamLeader) {
    changedFields.push('inspectorTeamLeader');
  }
  if (edited.finalScore !== undefined && edited.finalScore !== original.finalScore) {
    changedFields.push('finalScore');
    isCoreChanged = true;
    minorViolationReason = '점수가 변경되었습니다.';
  }
  if (edited.finalGrade !== undefined && edited.finalGrade !== original.finalGrade) {
    changedFields.push('finalGrade');
    isCoreChanged = true;
    minorViolationReason = '최종 평가등급이 변경되었습니다.';
  }

  // 2. items 세부 비교 (답변, 평가, 점수, 선택항목 변경 여부)
  if (edited.items && Array.isArray(edited.items)) {
    const origItems = original.items || [];
    if (edited.items.length !== origItems.length) {
      changedFields.push('items.length');
      isCoreChanged = true;
      minorViolationReason = '체크리스트 문항 개수가 변경되었습니다.';
    } else {
      for (let i = 0; i < edited.items.length; i++) {
        const newItem = edited.items[i];
        const oldItem = origItems[i];
        if (!oldItem) {
          isCoreChanged = true;
          break;
        }

        const newAns = newItem.selectedAnswer || (newItem as any).rating || '';
        const oldAns = oldItem.selectedAnswer || (oldItem as any).rating || '';
        if (newAns !== oldAns) {
          changedFields.push(`items[${i}].selectedAnswer`);
          isCoreChanged = true;
          minorViolationReason = `문항(${newItem.id || i + 1})의 평가 판정(양호/보통/미흡)이 변경되었습니다.`;
          break;
        }

        const newScore = (newItem as any).score ?? (newItem as any).selectedScore ?? 0;
        const oldScore = (oldItem as any).score ?? (oldItem as any).selectedScore ?? 0;
        if (newScore !== oldScore) {
          changedFields.push(`items[${i}].score`);
          isCoreChanged = true;
          minorViolationReason = `문항(${newItem.id || i + 1})의 점수가 변경되었습니다.`;
          break;
        }

        const newImp = newItem.comment || (newItem as any).improvementNotice || '';
        const oldImp = oldItem.comment || (oldItem as any).improvementNotice || '';
        if (newImp !== oldImp) {
          // 개선요구사항/의견 수정은 감사 로그에 추적
          changedFields.push(`items[${i}].comment`);
        }
      }
    }
  }

  // 3. 종합의견 변경
  if (edited.generalRequirement !== undefined && edited.generalRequirement !== original.generalRequirement) {
    changedFields.push('generalRequirement');
  }

  if (isCoreChanged) {
    return {
      changeType: 'majorRevision',
      changedFields,
      requiresReapproval: true,
      minorViolationReason
    };
  }

  // 4. 문구 오탈자 정정 여부
  if (changedFields.length > 0) {
    return {
      changeType: 'minorCorrection',
      changedFields,
      requiresReapproval: false
    };
  }

  // 5. 사진만 변경
  if (edited.photos) {
    return {
      changeType: 'photoOnly',
      changedFields: ['photos'],
      requiresReapproval: false
    };
  }

  return {
    changeType: 'none',
    changedFields: [],
    requiresReapproval: false
  };
}

/**
 * 감사로그 저장
 */
export async function createAuditLog(params: {
  inspectionId: string;
  workplaceId?: string;
  quarterKey?: string;
  action: PostCompletionEditEntry['action'];
  editMode: PostEditMode;
  changedFields: string[];
  reason: string;
  previousRevisionNumber: number;
  nextRevisionNumber: number;
  signaturesPreserved: boolean;
  approvalStatusPreserved: boolean;
  user: { uid: string; name: string };
}) {
  logFunctionCall('createAuditLog', { inspectionId: params.inspectionId, action: params.action });

  const logPayload = {
    inspectionId: params.inspectionId,
    workplaceId: params.workplaceId || '',
    quarterKey: params.quarterKey || '',
    action: params.action,
    editMode: params.editMode,
    changedFields: params.changedFields,
    reason: params.reason,
    previousRevisionNumber: params.previousRevisionNumber,
    nextRevisionNumber: params.nextRevisionNumber,
    signaturesPreserved: params.signaturesPreserved,
    approvalStatusPreserved: params.approvalStatusPreserved,
    performedByUid: params.user.uid,
    performedByName: params.user.name,
    performedAt: new Date().toISOString(),
    serverTimestamp: serverTimestamp()
  };

  try {
    if (db) {
      await addDoc(collection(db, 'inspection_audit_logs'), logPayload);
    }
  } catch (err) {
    console.warn('[AuditLog] Firestore audit log save warning:', err);
  }

  return logPayload;
}

/**
 * 1. 사진 사후첨부 전용 저장 (Allowlist 업데이트, 서명/결재상태 100% 보존)
 */
export async function savePostCompletionPhotoOnly(params: {
  originalRecord: InspectionRecord;
  updatedItems: any[];
  reason: string;
  user: { uid: string; name: string };
}): Promise<{ success: boolean; message: string; record?: InspectionRecord }> {
  logFunctionCall('savePostCompletionPhotoOnly', { id: params.originalRecord.id });

  if (!params.reason || params.reason.trim().length < 3) {
    return { success: false, message: '사후첨부 사유를 3자 이상 명확히 입력하셔야 합니다.' };
  }

  const recordId = params.originalRecord.id;
  const nowStr = new Date().toISOString();

  // 동시수정 검증: 최신 문서 조회
  if (db) {
    try {
      const docRef = doc(db, 'inspections', recordId);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        const latestData = snap.data();
        const latestRev = latestData.revisionNumber || 1;
        const currentRev = params.originalRecord.revisionNumber || 1;
        if (latestRev > currentRev) {
          return {
            success: false,
            message: '다른 사용자가 해당 점검기록의 개정판을 새로 생성하였습니다. 최신 데이터를 다시 불러온 후 작업해 주세요.'
          };
        }
      }
    } catch (e) {
      console.warn('[PostCompletion] Concurrency check skipped due to error:', e);
    }
  }

  const newAuditEntry: PostCompletionEditEntry = {
    id: `edit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    action: 'postCompletionPhotoAdded',
    editMode: 'photoOnly',
    editedAt: nowStr,
    editedByUid: params.user.uid,
    editedByName: params.user.name,
    reason: params.reason,
    signaturesPreserved: true,
    changedFields: ['photos', 'items.photos'],
    previousRevisionNumber: getInspectionRevisionNumber(params.originalRecord),
    nextRevisionNumber: getInspectionRevisionNumber(params.originalRecord)
  };

  const updatedEditHistory = [
    ...(params.originalRecord.postCompletionEditHistory || []),
    newAuditEntry
  ];

  // Prepare normalized items so photo data is cleanly structured
  const tempRecord = {
    ...params.originalRecord,
    items: params.updatedItems
  };
  const normalizedRecord = normalizeItemPhotoLinksBeforeSave(tempRecord);
  const normalizedItems = normalizedRecord.items;

  // Allowlist payload: 오직 items, updatedAt, updatedBy, postCompletionEditHistory만 전달!
  const updatePayload = {
    items: normalizedItems,
    updatedAt: nowStr,
    updatedBy: params.user.name,
    postCompletionEditHistory: updatedEditHistory
  };

  if (db) {
    try {
      const docRef = doc(db, 'inspections', recordId);
      await updateDoc(docRef, updatePayload);
    } catch (err: any) {
      console.error('[PostCompletionPhoto] Firestore update failed:', err);
      return { success: false, message: `사진 저장 중 오류가 발생했습니다: ${err?.message || err}` };
    }
  }

  await createAuditLog({
    inspectionId: recordId,
    workplaceId: params.originalRecord.workplaceId,
    quarterKey: params.originalRecord.quarter,
    action: 'postCompletionPhotoAdded',
    editMode: 'photoOnly',
    changedFields: ['photos'],
    reason: params.reason,
    previousRevisionNumber: getInspectionRevisionNumber(params.originalRecord),
    nextRevisionNumber: getInspectionRevisionNumber(params.originalRecord),
    signaturesPreserved: true,
    approvalStatusPreserved: true,
    user: params.user
  });

  const updatedRecord: InspectionRecord = {
    ...params.originalRecord,
    items: normalizedItems,
    signatures: params.originalRecord.signatures, // 100% 디지털 서명 보존
    updatedAt: nowStr,
    updatedBy: params.user.name,
    postCompletionEditHistory: updatedEditHistory
  };

  // 로컬 IndexedDB 캐시 갱신
  try {
    await saveFullRecordToIndexedDB(updatedRecord, 'synced');
  } catch (idbErr) {
    console.error('[PostCompletionPhoto] Failed to save updated record to IndexedDB:', idbErr);
  }

  // 로컬스토리지 목록 동기화
  syncRecordToLocalStorage(updatedRecord);

  // 요약본 컬렉션 및 메모리 캐시 동기화
  if (db) {
    try {
      await syncInspectionSummaryToFirestore(db, updatedRecord);
    } catch (sErr) {
      console.warn('[PostCompletionPhoto] Summary sync warning:', sErr);
    }
  }
  try {
    const summaryObj = buildInspectionSummary(updatedRecord);
    upsertInspectionSummaryCache(summaryObj, params.user as any);
  } catch (cErr) {
    console.warn('[PostCompletionPhoto] Summary cache update warning:', cErr);
  }

  logEvent('POST_COMPLETION_PHOTO_SAVED', `Photos appended to completed record [${recordId}]`);
  return {
    success: true,
    message: '현장사진이 안전하게 추가되었습니다. 기존 디지털 서명 및 결재 완료상태는 완전히 유지되었습니다.',
    record: updatedRecord
  };
}

/**
 * 2. 오탈자 정정 전용 저장
 */
export async function savePostCompletionMinorCorrection(params: {
  originalRecord: InspectionRecord;
  updatedRecord: Partial<InspectionRecord>;
  reason: string;
  user: { uid: string; name: string };
}): Promise<{ success: boolean; message: string; record?: InspectionRecord }> {
  logFunctionCall('savePostCompletionMinorCorrection', { id: params.originalRecord.id });

  if (!params.reason || params.reason.trim().length < 3) {
    return { success: false, message: '오탈자 정정 사유를 3자 이상 명확히 입력해 주세요.' };
  }

  // 핵심 변경 감지 검증
  const classification = classifyCompletedRecordChanges(params.originalRecord, params.updatedRecord);
  if (classification.requiresReapproval) {
    return {
      success: false,
      message: classification.minorViolationReason || '평가결과, 점수, 등급 등 핵심내용이 변경되었습니다. 오탈자 정정 대신 "핵심내용 변경 및 재결재" 기능을 이용해 주세요.'
    };
  }

  const recordId = params.originalRecord.id;
  const nowStr = new Date().toISOString();

  const newAuditEntry: PostCompletionEditEntry = {
    id: `edit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    action: 'minorCorrectionApplied',
    editMode: 'minorCorrection',
    editedAt: nowStr,
    editedByUid: params.user.uid,
    editedByName: params.user.name,
    reason: params.reason,
    signaturesPreserved: true,
    changedFields: classification.changedFields,
    previousRevisionNumber: getInspectionRevisionNumber(params.originalRecord),
    nextRevisionNumber: getInspectionRevisionNumber(params.originalRecord)
  };

  const updatedEditHistory = [
    ...(params.originalRecord.postCompletionEditHistory || []),
    newAuditEntry
  ];

  // Allowlist payload with workplace, date, quarter, inspector support
  const updatePayload: any = {
    items: params.updatedRecord.items || params.originalRecord.items,
    generalRequirement: params.updatedRecord.generalRequirement ?? params.originalRecord.generalRequirement,
    updatedAt: nowStr,
    updatedBy: params.user.name,
    isCorrected: true,
    correctionReason: params.reason,
    correctedAt: nowStr,
    correctedBy: params.user.name,
    postCompletionEditHistory: updatedEditHistory
  };

  if (params.updatedRecord.workplaceId) {
    updatePayload.workplaceId = params.updatedRecord.workplaceId;
  }
  if (params.updatedRecord.workplaceName) {
    updatePayload.workplaceName = params.updatedRecord.workplaceName;
  }
  if (params.updatedRecord.date) {
    updatePayload.date = params.updatedRecord.date;
  }
  if (params.updatedRecord.quarter) {
    updatePayload.quarter = params.updatedRecord.quarter;
  }
  if (params.updatedRecord.inspectorPrimary !== undefined) {
    updatePayload.inspectorPrimary = params.updatedRecord.inspectorPrimary;
  }
  if (params.updatedRecord.inspectorSecondary !== undefined) {
    updatePayload.inspectorSecondary = params.updatedRecord.inspectorSecondary;
  }
  if (params.updatedRecord.inspectorTeamLeader !== undefined) {
    updatePayload.inspectorTeamLeader = params.updatedRecord.inspectorTeamLeader;
  }

  if (db) {
    try {
      const docRef = doc(db, 'inspections', recordId);
      await updateDoc(docRef, updatePayload);
    } catch (err: any) {
      console.error('[PostCompletionMinor] Firestore update failed:', err);
      return { success: false, message: `오탈자 정정 저장 중 오류 발생: ${err?.message || err}` };
    }
  }

  await createAuditLog({
    inspectionId: recordId,
    workplaceId: updatePayload.workplaceId || params.originalRecord.workplaceId,
    quarterKey: updatePayload.quarter || params.originalRecord.quarter,
    action: 'minorCorrectionApplied',
    editMode: 'minorCorrection',
    changedFields: classification.changedFields,
    reason: params.reason,
    previousRevisionNumber: getInspectionRevisionNumber(params.originalRecord),
    nextRevisionNumber: getInspectionRevisionNumber(params.originalRecord),
    signaturesPreserved: true,
    approvalStatusPreserved: true,
    user: params.user
  });

  const mergedRecord: InspectionRecord = {
    ...params.originalRecord,
    ...updatePayload,
    signatures: params.originalRecord.signatures
  };

  try {
    await saveFullRecordToIndexedDB(mergedRecord, 'synced');
  } catch (idbErr) {
    console.error('[PostCompletionMinor] Failed to save updated record to IndexedDB:', idbErr);
  }

  // 로컬스토리지 목록 동기화
  syncRecordToLocalStorage(mergedRecord);

  // 요약본 컬렉션 및 메모리 캐시 동기화
  if (db) {
    try {
      await syncInspectionSummaryToFirestore(db, mergedRecord);
    } catch (sErr) {
      console.warn('[PostCompletionMinor] Summary sync warning:', sErr);
    }
  }
  try {
    const summaryObj = buildInspectionSummary(mergedRecord);
    upsertInspectionSummaryCache(summaryObj, params.user as any);
  } catch (cErr) {
    console.warn('[PostCompletionMinor] Summary cache update warning:', cErr);
  }

  logEvent('POST_COMPLETION_MINOR_CORRECTED', `Minor correction applied to record [${recordId}]`);
  return {
    success: true,
    message: '사업장 정보 및 오탈자 정정이 안전하게 반영되었습니다. 점검판정, 종합점수, 서명 및 완료상태는 유지되었습니다.',
    record: mergedRecord
  };
}

/**
 * 3. 핵심내용 변경 및 재결재 (새 revision 생성 + 이전 버전 스냅샷 보존)
 */
export async function savePostCompletionMajorRevision(params: {
  originalRecord: InspectionRecord;
  revisedRecord: Partial<InspectionRecord>;
  reason: string;
  user: { uid: string; name: string };
}): Promise<{ success: boolean; message: string; record?: InspectionRecord }> {
  logFunctionCall('savePostCompletionMajorRevision', { id: params.originalRecord.id });

  if (!params.reason || params.reason.trim().length < 5) {
    return { success: false, message: '핵심개정 사유를 5자 이상 상세히 입력해 주세요.' };
  }

  const recordId = params.originalRecord.id;
  const nowStr = new Date().toISOString();
  const prevRevNum = getInspectionRevisionNumber(params.originalRecord);
  const nextRevNum = prevRevNum + 1;

  // 1. 이전 버전 스냅샷 생성
  const revisionSnapshot: RevisionHistoryEntry = {
    revisionId: `rev_${prevRevNum}_${Date.now()}`,
    revisionNumber: prevRevNum,
    signedRevisionNumber: getInspectionSignedRevisionNumber(params.originalRecord),
    snapshotType: 'beforeMajorRevision',
    originalData: { ...params.originalRecord },
    originalSignatures: params.originalRecord.signatures ? { ...params.originalRecord.signatures } : undefined,
    originalApprovalStatus: params.originalRecord.approvalStatus || 'approved',
    originalCompletedAt: params.originalRecord.completedAt || params.originalRecord.date,
    reason: params.reason,
    preservedAt: nowStr,
    preservedByUid: params.user.uid,
    preservedByName: params.user.name
  };

  const updatedRevisions = [
    ...(params.originalRecord.revisions || []),
    revisionSnapshot
  ];

  const newAuditEntry: PostCompletionEditEntry = {
    id: `edit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    action: 'majorRevisionStarted',
    editMode: 'majorRevision',
    editedAt: nowStr,
    editedByUid: params.user.uid,
    editedByName: params.user.name,
    reason: params.reason,
    signaturesPreserved: false,
    changedFields: ['items', 'finalScore', 'finalGrade', 'revisionNumber'],
    previousRevisionNumber: prevRevNum,
    nextRevisionNumber: nextRevNum
  };

  const updatedEditHistory = [
    ...(params.originalRecord.postCompletionEditHistory || []),
    newAuditEntry
  ];

  // 핵심 개정된 새 기록 상태 설정
  const mergedPayload: any = {
    ...params.revisedRecord,
    revisionNumber: nextRevNum,
    signedRevisionNumber: prevRevNum, // 이전 서명은 prevRevNum용으로 보존됨
    revisionStatus: 'reapprovalRequired',
    approvalStatus: 'pending',
    status: '작성중', // 재서명/재결재 대기
    isLocked: false,
    updatedAt: nowStr,
    updatedBy: params.user.name,
    revisions: updatedRevisions,
    postCompletionEditHistory: updatedEditHistory
  };

  if (params.revisedRecord.workplaceId) {
    mergedPayload.workplaceId = params.revisedRecord.workplaceId;
  }
  if (params.revisedRecord.workplaceName) {
    mergedPayload.workplaceName = params.revisedRecord.workplaceName;
  }
  if (params.revisedRecord.date) {
    mergedPayload.date = params.revisedRecord.date;
  }
  if (params.revisedRecord.quarter) {
    mergedPayload.quarter = params.revisedRecord.quarter;
  }

  if (db) {
    // 1) 개정 스냅샷 컬렉션에 독립 저장 (보조 저장소이므로 실패 시 경고만 남김)
    try {
      await addDoc(collection(db, 'inspection_revision_history'), {
        inspectionId: recordId,
        ...revisionSnapshot,
        serverTimestamp: serverTimestamp()
      });
    } catch (snapErr) {
      console.warn('[MajorRevision] Revision history snapshot save warning:', snapErr);
    }

    // 2) 메인 문서 업데이트
    try {
      const docRef = doc(db, 'inspections', recordId);
      await updateDoc(docRef, mergedPayload);
    } catch (err: any) {
      console.error('[MajorRevision] Firestore save error:', err);
      return { success: false, message: `개정본 저장 중 오류 발생: ${err?.message || err}` };
    }
  }

  await createAuditLog({
    inspectionId: recordId,
    workplaceId: mergedPayload.workplaceId || params.originalRecord.workplaceId,
    quarterKey: mergedPayload.quarter || params.originalRecord.quarter,
    action: 'majorRevisionStarted',
    editMode: 'majorRevision',
    changedFields: ['coreContent', 'revisionNumber'],
    reason: params.reason,
    previousRevisionNumber: prevRevNum,
    nextRevisionNumber: nextRevNum,
    signaturesPreserved: false,
    approvalStatusPreserved: false,
    user: params.user
  });

  const finalMerged: InspectionRecord = {
    ...params.originalRecord,
    ...mergedPayload
  } as InspectionRecord;

  // 로컬 IndexedDB 캐시 갱신
  try {
    await saveFullRecordToIndexedDB(finalMerged, 'synced');
  } catch (idbErr) {
    console.error('[MajorRevision] IndexedDB save warning:', idbErr);
  }

  // 로컬스토리지 목록 동기화
  syncRecordToLocalStorage(finalMerged);

  // 요약본 컬렉션 및 메모리 캐시 동기화
  if (db) {
    try {
      await syncInspectionSummaryToFirestore(db, finalMerged);
    } catch (sErr) {
      console.warn('[MajorRevision] Summary sync warning:', sErr);
    }
  }
  try {
    const summaryObj = buildInspectionSummary(finalMerged);
    upsertInspectionSummaryCache(summaryObj, params.user as any);
  } catch (cErr) {
    console.warn('[MajorRevision] Summary cache update warning:', cErr);
  }

  logEvent('POST_COMPLETION_MAJOR_REVISED', `Major revision [rev ${nextRevNum}] created for record [${recordId}]`);
  return {
    success: true,
    message: `개정본(개정 ${nextRevNum})이 성공적으로 발족되었습니다. 이전 버전(개정 ${prevRevNum}) 스냅샷과 서명이 이력에 보존되었으며, 새 버전 결재를 위한 재서명/재결재 절차가 진행됩니다.`,
    record: finalMerged
  };
}
