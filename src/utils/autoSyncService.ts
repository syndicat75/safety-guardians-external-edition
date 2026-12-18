/**
 * @file autoSyncService.ts
 * @description SAFETY GUARDIANS 웹앱의 자동 클라우드 배경 동기화 및 병합 충돌 방지 처리를 수행하는 고신뢰성 서비스 모듈입니다.
 *             로그인 시, 목록 진입 시, 그리고 개별 문항 점검 화면 진입 시 최신 Firestore 데이터를 자동으로 대조하고 로컬에 캐싱합니다.
 *             관리자(admin) 계정뿐 아니라 지정 사업장 계정(site/workplace)도 각자의 권한에 한정하여 안전하게 양방향 동기화를 제공합니다.
 */

import { doc, getDoc, getDocs, setDoc, collection, query, where, Firestore, Query, serverTimestamp } from 'firebase/firestore';
import { ensureFirebaseAuth, isQuotaExceededError } from './firebase';
import { loadFullRecordFromIndexedDB, saveFullRecordToIndexedDB, sanitizeInspectionListForLocalStorage } from './inspectionDraftStorage';
import { logFunctionCall, logEvent } from './logger';
import { InspectionRecord, CurrentUser } from '../types';
import { APP_CONFIG } from '../config';
import { normalizeInspectionSignatures, mergeSignaturesWithoutDeletion } from './signatureUtils';
import { normalizeValidAnswer } from './inspectionRecoveryService';
import { resolveCanonicalInspectionItems } from './inspectionScoring';
import { isQuotaCurrentlyExceeded, setQuotaExceeded } from './quotaManager';
import { trackFirestoreRead, trackFirestoreWrite, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';
import { syncInspectionSummaryToFirestore, buildInspectionSummary } from './inspectionSummaryHelper';
import { upsertInspectionSummaryCache } from '../services/inspectionRepository';

/**
 * 최초 완료 시점의 불변 스냅샷(immutable initial snapshot)을 inspection_revision_history 컬렉션에 독립 보존합니다.
 * ID가 ${record.id}_initial 인 문서가 이미 존재하는 경우 덮어쓰기를 하지 않습니다.
 */
export async function saveInitialImmutableSnapshot(db: Firestore, record: any): Promise<void> {
  if (!record || !record.id) return;
  if (isQuotaCurrentlyExceeded()) return;

  const snapId = `${record.id}_initial`;
  const initialSnapDocRef = doc(db, 'inspection_revision_history', snapId);
  try {
    const existingSnap = await getDoc(initialSnapDocRef);
    trackFirestoreRead('inspection_revision_history', 1, 'autoSyncService.saveInitialImmutableSnapshot.check');
    if (existingSnap.exists()) {
      console.log(`[IMMUTABLE_SNAPSHOT] Initial snapshot ${snapId} already exists. Bypassing write.`);
      return;
    }
    const snapshotPayload = {
      inspectionId: record.id,
      snapshotType: 'initialVersion',
      workplaceId: record.workplaceId || '',
      workplaceName: record.workplaceName || '',
      date: record.date || '',
      quarter: record.quarter || '',
      status: record.status || '완료',
      items: record.items || [],
      answers: record.answers || {},
      questionSnapshot: record.questionSnapshot || [],
      checklistSnapshot: record.checklistSnapshot || [],
      itemScore: record.itemScore ?? 0,
      finalScore: record.finalScore ?? 0,
      finalGrade: record.finalGrade ?? '',
      normalizedScore: record.normalizedScore ?? null,
      signatures: record.signatures || {},
      completedAt: record.completedAt || new Date().toISOString(),
      preservedAt: new Date().toISOString(),
      serverTimestamp: serverTimestamp()
    };
    await setDoc(initialSnapDocRef, snapshotPayload);
    trackFirestoreWrite('inspection_revision_history', 1, 'autoSyncService.saveInitialImmutableSnapshot');
    console.log(`[IMMUTABLE_SNAPSHOT] Successfully created immutable initial snapshot for ${snapId}`);
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      setQuotaExceeded('write', err);
    }
    console.warn(`[IMMUTABLE_SNAPSHOT_WARN] Failed to write initial immutable snapshot for ${record.id}:`, err);
  }
}

/**
 * 전송 객체의 이미지 및 대용량 필드를 정제(Sanitize)하여 Firestore document size limit(1MB)을 넘지 않도록 방지합니다.
 * @function sanitizeInspectionForFirestore
 * @param {any} record - 점검 기록 데이터 객체
 * @returns {any} 정제된 점검 기록 데이터 객체
 */
export function sanitizeInspectionForFirestore(record: any): any {
  logFunctionCall('autoSyncService.sanitizeInspectionForFirestore', { id: record?.id });
  if (!record) return record;
  const cleaned = JSON.parse(JSON.stringify(record));

  function strip(value: any, parentKey?: string): any {
    if (Array.isArray(value)) {
      return value.map(item => strip(item, parentKey));
    }

    if (value && typeof value === 'object') {
      const result: any = {};

      for (const [key, val] of Object.entries(value)) {
        // 전자서명 데이터(signatures 필드 및 signatureImage/signatureDataUrl 등)는 절대 제거하지 않음
        const isSignatureContext = 
          parentKey === 'signatures' || 
          key === 'signatures' || 
          key === 'approvalSignatures' ||
          key === 'signatureData' ||
          key.includes('signature') || 
          key.includes('Signature');

        if (!isSignatureContext) {
          if (
            key === 'dataUrl' ||
            key === 'base64' ||
            key === 'imageData' ||
            key === 'blob' ||
            key === 'file' ||
            key === 'rawImage' ||
            key === 'canvasData' ||
            key === 'base64Image' ||
            key === 'preview' ||
            key === 'localPreview'
          ) {
            continue;
          }

          if (typeof val === 'string' && (val.startsWith('data:image/') || val.startsWith('blob:'))) {
            continue;
          }
        }

        result[key] = strip(val, key);
      }

      return result;
    }

    return value;
  }

  const finalized = strip(cleaned);
  
  // 데이터 용량 측정
  const recordSize = new Blob([JSON.stringify(finalized)]).size;
  console.log(`[autoSyncService] Sanitized inspection record size: ${(recordSize / 1024).toFixed(2)} KB`);
  
  return finalized;
}

/**
 * 원격 Firestore 점검 이력을 로컬 IndexedDB 및 localStorage 인덱스에 병합하고 캐시 처리합니다.
 * @function mergeRemoteRecordToLocal
 * @param {any} remoteRecord - Firestore에서 조회한 원격 점검 기록
 * @param {string} userEmail - 현재 세션 사용자의 이메일
 * @returns {Promise<boolean>} 로컬 데이터가 원격 데이터로 갱신되었는지 여부
 */
export async function mergeRemoteRecordToLocal(remoteRecord: any, userEmail: string): Promise<boolean> {
  logFunctionCall('autoSyncService.mergeRemoteRecordToLocal', { id: remoteRecord?.id, userEmail });
  if (!remoteRecord || !remoteRecord.id) return false;

  try {
    const localRecord = await loadFullRecordFromIndexedDB(remoteRecord.id);
    
    const remoteTime = remoteRecord.updatedAt ? new Date(remoteRecord.updatedAt).getTime() : 0;
    const localTime = (localRecord && localRecord.updatedAt) ? new Date(localRecord.updatedAt).getTime() : 0;

    // 로컬 데이터가 없거나 원격 데이터가 더 최신일 때 병합 및 캐싱 처리
    if (!localRecord || remoteTime > localTime) {
      console.log(`[autoSyncService] Syncing newer remote record ${remoteRecord.id} to local (Remote: ${remoteRecord.updatedAt}, Local: ${localRecord?.updatedAt || 'None'})`);
      
      const recordToSave = {
        ...remoteRecord,
        isSynced: true,
        isLightweight: false,
        hasFullData: true
      };

      // 1. IndexedDB에 전체 데이터 저장
      await saveFullRecordToIndexedDB(recordToSave, 'synced');

      // 2. localStorage 인덱스 (safety_guardians_inspection_draft_index) 업데이트
      const indexKey = 'safety_guardians_inspection_draft_index';
      const storedIndex = localStorage.getItem(indexKey) || '[]';
      let indexList: any[] = [];
      try {
        indexList = JSON.parse(storedIndex);
        if (!Array.isArray(indexList)) indexList = [];
      } catch (_) {
        indexList = [];
      }

      const metaItem = {
        draftId: recordToSave.id,
        inspectionId: recordToSave.id,
        workplaceId: recordToSave.workplaceId || '',
        workplaceName: recordToSave.workplaceName || '',
        periodId: recordToSave.quarter || '',
        periodName: recordToSave.quarter || '',
        inspectionDate: recordToSave.date || '',
        userEmail: userEmail,
        status: recordToSave.status || '작성중',
        saveSource: 'indexeddb',
        syncStatus: 'synced',
        updatedAt: recordToSave.updatedAt || new Date().toISOString(),
        completedCount: recordToSave.completedCount || 0,
        unenteredCount: recordToSave.unenteredCount || 0,
        totalCount: recordToSave.totalCount || 0,
        finalScore: recordToSave.finalScore || 0,
        finalGrade: recordToSave.finalGrade || '',
        inspectorPrimary: recordToSave.inspectorPrimary || '',
        inspectorSecondary: recordToSave.inspectorSecondary || '',
        inspectorTeamLeader: recordToSave.inspectorTeamLeader || ''
      };

      const idx = indexList.findIndex(r => r.draftId === recordToSave.id);
      if (idx !== -1) {
        indexList[idx] = metaItem;
      } else {
        indexList.push(metaItem);
      }
      localStorage.setItem(indexKey, JSON.stringify(indexList));

      // 3. localStorage 캐시 목록 (safety_guardians_inspections) 업데이트
      const primaryKey = APP_CONFIG.STORAGE_KEYS.INPECTIONS;
      const storedInspections = localStorage.getItem(primaryKey) || '[]';
      let list: any[] = [];
      try {
        list = JSON.parse(storedInspections);
        if (!Array.isArray(list)) list = [];
      } catch (_) {
        list = [];
      }

      const lightweightRecord = {
        ...recordToSave,
        isLightweight: true,
        hasFullData: false,
        items: undefined,
        checklistSnapshot: undefined,
        answers: undefined,
        photos: recordToSave.photos ? recordToSave.photos.map((p: any) => p.photoId || p) : [],
        signatures: undefined
      };

      const pIdx = list.findIndex(r => r.id === recordToSave.id);
      if (pIdx !== -1) {
        list[pIdx] = lightweightRecord;
      } else {
        list.push(lightweightRecord);
      }

      const sanitizedList = sanitizeInspectionListForLocalStorage(list);
      localStorage.setItem(primaryKey, JSON.stringify(sanitizedList));

      logEvent('AUTO_SYNC_MERGE', `Merged remote record ${remoteRecord.id} successfully into local cache.`);
      return true;
    } else {
      console.log(`[autoSyncService] Local record ${remoteRecord.id} is already up to date (Remote: ${remoteRecord.updatedAt}, Local: ${localRecord.updatedAt})`);
      return false;
    }
  } catch (err) {
    console.error(`[autoSyncService] Failed to merge remote record ${remoteRecord.id}:`, err);
    return false;
  }
}

/**
 * 로그인 세션 사용자가 접근 허용된 모든 사업장 식별코드(ID) 목록을 산출합니다.
 * @function getAllowedWorkplaceIds
 * @param {any} currentUser - 현재 세션 사용자 객체
 * @returns {string[]} 허용된 사업장 ID 배열
 */
export function getAllowedWorkplaceIds(currentUser: any): string[] {
  logFunctionCall('autoSyncService.getAllowedWorkplaceIds', { userId: currentUser?.id });
  if (!currentUser) return [];

  if (currentUser.role === 'admin' || currentUser.scope === 'all' || currentUser.permission === 'admin' || currentUser.isAdmin) {
    return ['ALL'];
  }

  const ids = [
    currentUser.workplaceId,
    currentUser.siteId,
    currentUser.assignedWorkplaceId,
    currentUser.plantId,
    ...(currentUser.workplaceIds || []),
    ...(currentUser.assignedWorkplaces || []),
  ].filter(Boolean);

  return ids;
}

/**
 * 사용자가 특정 점검기록(Inspection Record)을 원격 서버와 동기화(조회/저장)할 수 있는 합당한 권한이 있는지 파악합니다.
 * @function canUserSyncInspection
 * @param {any} currentUser - 현재 세션 사용자 객체
 * @param {any} record - 점검 기록 페이로드 데이터
 * @returns {boolean} 동기화 권한 승인 여부
 */
export function canUserSyncInspection(currentUser: any, record: any): boolean {
  logFunctionCall('autoSyncService.canUserSyncInspection', { userId: currentUser?.id, recordId: record?.id });
  if (!currentUser || !record) return false;

  // 관리자 권한인 경우 전체 승인
  if (currentUser.role === 'admin' || currentUser.scope === 'all' || currentUser.permission === 'admin' || currentUser.isAdmin) {
    return true;
  }

  const allowedIds = getAllowedWorkplaceIds(currentUser);
  const recordWpId = record.workplaceId;
  const recordWpName = record.workplaceName;

  // ID 기반 일치 여부
  const isIdAllowed = recordWpId && allowedIds.includes(recordWpId);
  
  // Name 기반 일치 여부 (ID 매핑 누락 대비 가용성 보강 Fallback)
  const userWpName = currentUser.workplaceName || currentUser.siteName || currentUser.site || '';
  const isNameAllowed = recordWpName && userWpName && (
    userWpName === recordWpName ||
    recordWpName.includes(userWpName) ||
    userWpName.includes(recordWpName)
  );

  return !!(isIdAllowed || isNameAllowed);
}

/**
 * @deprecated [DEPRECATED] 대용량 inspections 전체 컬렉션 쿼리는 폐기되었습니다. inspectionRepository의 inspection_summaries 조회를 사용하세요.
 * @function getQueryForUser
 * @param {Firestore} db - Firestore 커넥션 인스턴스
 * @param {CurrentUser} currentUser - 현재 세션 사용자 객체
 * @returns {Query} 계정 권한 전용으로 필터된 Firestore Query
 */
export function getQueryForUser(db: Firestore, currentUser: CurrentUser): Query {
  logFunctionCall('autoSyncService.getQueryForUser', { userId: currentUser?.id, role: currentUser?.role });
  
  if (currentUser.role === 'admin' || currentUser.scope === 'all' || currentUser.permission === 'admin' || currentUser.isAdmin) {
    return query(collection(db, 'inspections'));
  }

  // 사업장 ID가 명확히 주어졌을 경우 ID 최우선 필터링
  if (currentUser.plantId) {
    return query(
      collection(db, 'inspections'),
      where('workplaceId', '==', currentUser.plantId)
    );
  }

  // Fallback: 사업장명을 이용한 필터링
  const fallbackName = currentUser.siteName || currentUser.workplaceName || '';
  if (fallbackName) {
    return query(
      collection(db, 'inspections'),
      where('workplaceName', '==', fallbackName)
    );
  }

  // 그 외의 경우 비어있는 목록을 반환할 수 있도록 특정할 수 없는 임의의 값 매핑
  return query(
    collection(db, 'inspections'),
    where('workplaceId', '==', '__EMPTY_NON_PERMITTED__')
  );
}

/**
 * 로그인 성공 후 비동기적으로 클라우드 세션 상태를 준비합니다.
 * @function bootstrapCloudDataAfterLogin
 * @param {Firestore} db - Firestore 커넥션 인스턴스
 * @param {CurrentUser} currentUser - 현재 로그인 세션 사용자 객체
 * @returns {Promise<void>}
 */
export async function bootstrapCloudDataAfterLogin(db: Firestore, currentUser: CurrentUser): Promise<void> {
  logFunctionCall('autoSyncService.bootstrapCloudDataAfterLogin', { userId: currentUser.id, role: currentUser.role });
  
  if (isQuotaCurrentlyExceeded()) {
    console.warn('[AUTO_CLOUD_BOOTSTRAP_BYPASS] Firestore quota is currently exceeded. Skipping login bootstrap.');
    return;
  }

  try {
    // 1. Auth 세션 확보 검진
    await ensureFirebaseAuth();
    
    // 디버그 전용 윈도우 캐시 데이터 바인딩
    if (typeof window !== 'undefined') {
      (window as any)._debug_currentUser = currentUser;
    }

    if (process.env.NODE_ENV !== 'production') {
      console.log('[APP_FIRESTORE_FLOW]', {
        uid: currentUser.id,
        role: currentUser.role,
        event: 'bootstrap-ready',
        note: 'Inspections list is managed via lightweight inspection_summaries TTL cache'
      });
    }

    logEvent('AUTO_SYNC_LOGIN_SUCCESS', `Cloud bootstrap session ready for user ${currentUser.id}.`);
  } catch (error: any) {
    if (isQuotaExceededError(error)) {
      setQuotaExceeded('read', error);
    }
    console.warn('[AUTO_CLOUD_BOOTSTRAP_FAILED] Background bootstrap session check failed:', error);
  }
}

/**
 * @deprecated [DEPRECATED] inspections 전체 조회를 통한 당겨오기는 폐기되었습니다. inspectionRepository.fetchInspectionSummaries를 사용하세요.
 * @function autoPullChecklistList
 * @param {Firestore} db - Firestore 커넥션 인스턴스
 * @param {CurrentUser} currentUser - 현재 로그인 세션 사용자 객체
 * @param {boolean} [force=false] - Throttle를 우회하여 강제로 데이터베이스 새로고침할지 여부
 * @returns {Promise<void>}
 */
export async function autoPullChecklistList(db: Firestore, currentUser: CurrentUser, force: boolean = false): Promise<void> {
  logFunctionCall('autoSyncService.autoPullChecklistList', { userId: currentUser.id, force });
  console.warn('[DEPRECATED_CALL] autoPullChecklistList is deprecated. Inspection list is retrieved via inspection_summaries.');
}

/**
 * 특정 점검 상세 기록에 대해 원격Firestore 상 최신 상태를 자동 대조하여 로컬 캐시를 갱신합니다.
 * @function autoPullSingleChecklist
 * @param {Firestore} db - Firestore 커넥션 인스턴스
 * @param {string} inspectionId - 상세 대조할 점검 ID
 * @param {CurrentUser} currentUser - 현재 세션 사용자 객체
 * @returns {Promise<any | null>} 로컬 데이터가 원격으로 갱신되었을 경우 갱신된 full record, 그렇지 않으면 null
 */
export async function autoPullSingleChecklist(db: Firestore, inspectionId: string, currentUser: CurrentUser): Promise<any | null> {
  logFunctionCall('autoSyncService.autoPullSingleChecklist', { inspectionId, userId: currentUser.id });
  if (!inspectionId) return null;

  // 디버그 전용 윈도우 캐시 데이터 바인딩
  if (typeof window !== 'undefined') {
    (window as any)._debug_currentUser = currentUser;
  }

  try {
    await ensureFirebaseAuth();
    
    const docRef = doc(db, 'inspections', inspectionId);
    console.log(`[autoSyncService] Checking single document update status for ${inspectionId}...`);
    const docSnap = await getDoc(docRef);

    if (docSnap.exists()) {
      const remoteRecord = docSnap.data();
      
      // 권한 유효성 선진 가드
      if (!canUserSyncInspection(currentUser, remoteRecord)) {
        console.warn(`[autoSyncService] autoPullSingleChecklist rejected. User ${currentUser.id} does not have reading authority for inspection ${inspectionId}`);
        return null;
      }

      const updated = await mergeRemoteRecordToLocal(remoteRecord, currentUser.id);
      if (updated) {
        console.log(`[autoSyncService] Detected newer remote document version. Successfully reloaded.`);
        const freshLocal = await loadFullRecordFromIndexedDB(inspectionId);
        return freshLocal;
      }
    }
  } catch (err) {
    console.warn(`[autoSyncService] autoPullSingleChecklist failed for ${inspectionId}:`, err);
  }
  return null;
}

/**
 * 수동 저장 버튼 클릭 시 900KB 제한 검진을 수행하고 안전하게 클라우드로 자동 실시간 전송합니다.
 * @function saveInspectionAutoSync
 * @param {Firestore} db - Firestore 커넥션 인스턴스
 * @param {any} enrichedRecord - 가공 완료된 전체 점검 기록 페이로드
 * @param {CurrentUser} currentUser - 현재 로그인 세션 사용자 객체
 * @returns {Promise<{ firestoreSuccess: boolean, firestorePermissionDenied: boolean, firestoreErrorMsg: string, isPayloadTooLarge?: boolean, summarySyncFailed?: boolean }>}
 */
export async function saveInspectionAutoSync(
  db: Firestore, 
  enrichedRecord: any, 
  currentUser: CurrentUser
): Promise<{ firestoreSuccess: boolean, firestorePermissionDenied: boolean, firestoreErrorMsg: string, isPayloadTooLarge?: boolean, summarySyncFailed?: boolean }> {
  logFunctionCall('autoSyncService.saveInspectionAutoSync', { id: enrichedRecord.id, userId: currentUser.id });
  
  // 디버그 전용 윈도우 캐시 데이터 바인딩
  if (typeof window !== 'undefined') {
    (window as any)._debug_currentUser = currentUser;
  }

  let firestoreSuccess = false;
  let firestorePermissionDenied = false;
  let firestoreErrorMsg = "";
  let isPayloadTooLarge = false;
  let summarySyncFailed = false;

  try {
    await ensureFirebaseAuth();

    // 1. 사업장 점검기록 저장 권한 검사
    if (!canUserSyncInspection(currentUser, enrichedRecord)) {
      console.warn(`[autoSyncService] Cloud save rejected. User ${currentUser.id} does not have authority to write to workplace ${enrichedRecord.workplaceName}`);
      return {
        firestoreSuccess: false,
        firestorePermissionDenied: true,
        firestoreErrorMsg: "현재 계정은 이 사업장 점검기록을 클라우드에 저장할 권한이 없습니다.",
        isPayloadTooLarge: false
      };
    }

    // 1-1. 기존 서명 비파괴 보존을 위한 병합 처리
    let normalizedSigs = normalizeInspectionSignatures(enrichedRecord.signatures);
    try {
      const localExisting = await loadFullRecordFromIndexedDB(enrichedRecord.id);
      if (localExisting && localExisting.signatures) {
        normalizedSigs = mergeSignaturesWithoutDeletion(localExisting.signatures, normalizedSigs);
      }
    } catch (dbErr) {
      console.warn('[autoSyncService] Failed to load local record for signature merge:', dbErr);
    }

    const recordWithSignatures = {
      ...enrichedRecord,
      signatures: normalizedSigs
    };

    // 2. 전송 데이터 정제 (대용량 첨부이미지 감축 및 전자서명 완벽 보존)
    const recordToUpload = sanitizeInspectionForFirestore({
      ...recordWithSignatures,
      isSynced: true,
      hasFullData: true,
      isLightweight: false
    });

    console.log('[PHOTO_SAVE_VERIFY_BEFORE_FIRESTORE]', {
      inspectionId: recordToUpload.id,
      signaturesCount: Object.keys(recordToUpload.signatures || {}).length,
      itemPhotoCounts: (recordToUpload.items || []).map((item: any) => ({
        itemId: item.id,
        riskControlPhotoCount: item.riskControlPhotos?.length || 0,
        driveFileIds: (item.riskControlPhotos || []).map((p: any) => p.driveFileId).filter(Boolean),
      })),
      answerPhotoCounts: Object.entries(recordToUpload.answers || {}).map(([key, ans]: any) => ({
        questionId: key,
        riskControlPhotoCount: ans?.riskControlPhotos?.length || 0,
        driveFileIds: (ans?.riskControlPhotos || []).map((p: any) => p.driveFileId).filter(Boolean),
      })),
    });

    // 3. REMOTE_ANSWER_DATA_LOSS_GUARD 사전 검증: 클라우드 기존 원본 답변 보호
    try {
      const existingRemoteSnap = await getDoc(doc(db, 'inspections', enrichedRecord.id));
      if (existingRemoteSnap.exists()) {
        const remoteData = existingRemoteSnap.data();
        const remoteCanonicalItems = resolveCanonicalInspectionItems(remoteData);
        const remoteAnsweredCount = remoteCanonicalItems.filter(i => normalizeValidAnswer(i.selectedAnswer)).length;

        const uploadCanonicalItems = resolveCanonicalInspectionItems(recordToUpload);
        const uploadAnsweredCount = uploadCanonicalItems.filter(i => normalizeValidAnswer(i.selectedAnswer)).length;

        const isConfirmedClear = recordToUpload.confirmedClearAllAnswers === true;

        if (remoteAnsweredCount > 0 && !isConfirmedClear) {
          if (uploadAnsweredCount === 0 || (remoteAnsweredCount >= 4 && uploadAnsweredCount < remoteAnsweredCount * 0.5)) {
            const guardMsg = `[REMOTE_ANSWER_DATA_LOSS_GUARD] 기존 클라우드 점검답변 ${remoteAnsweredCount}건이 존재하지만 저장 데이터에는 답변이 ${uploadAnsweredCount}건이므로 업로드를 차단했습니다.`;
            console.error(guardMsg, { inspectionId: enrichedRecord.id, remoteAnsweredCount, uploadAnsweredCount });
            return {
              firestoreSuccess: false,
              firestorePermissionDenied: false,
              firestoreErrorMsg: guardMsg,
              isPayloadTooLarge: false
            };
          }
        }
      }
    } catch (guardErr) {
      console.warn('[REMOTE_ANSWER_DATA_LOSS_GUARD_WARN] Failed remote pre-check:', guardErr);
    }

    // 4. 업로드 최종 데이터 용량 추정 (Blob Size 검사)
    const jsonStr = JSON.stringify(recordToUpload);
    const payloadSize = new Blob([jsonStr]).size;

    // 900KB 상한선 초과 시 원격 전송 보류
    if (payloadSize > 900 * 1024) {
      console.warn(`[autoSyncService] Cloud save bypassed. Payload size ${(payloadSize / 1024).toFixed(1)} KB exceeds 900KB threshold.`);
      isPayloadTooLarge = true;
      return {
        firestoreSuccess: false,
        firestorePermissionDenied: false,
        firestoreErrorMsg: "데이터 크기 900KB 초과로 클라우드 저장이 대기 상태로 전환되었습니다.",
        isPayloadTooLarge: true
      };
    }

    // 5. Firestore 원격 세이브 업로드 (merge: true 적용하여 서명 및 기타 결재 정보 훼손 차단)
    await setDoc(doc(db, 'inspections', enrichedRecord.id), recordToUpload, { merge: true });
    trackFirestoreWrite('inspections', 1, 'autoSyncService.saveInspectionAutoSync');
    console.log(`[autoSyncService] Successfully pushed inspection document ${enrichedRecord.id} to Firestore.`);
    firestoreSuccess = true;

    // 5.1. 경량화 요약본(inspection_summaries) 동시 동기화 및 로컬 캐시 즉시 upsert
    summarySyncFailed = false;
    try {
      const summarySyncRes = await syncInspectionSummaryToFirestore(db, recordToUpload);
      if (!summarySyncRes.success) {
        summarySyncFailed = true;
      }
    } catch (sumErr) {
      console.warn('[autoSyncService] Summary sync warning:', sumErr);
      summarySyncFailed = true;
    }

    try {
      const summaryObj = buildInspectionSummary(recordToUpload);
      upsertInspectionSummaryCache(summaryObj, currentUser);
    } catch (cacheErr) {
      console.warn('[autoSyncService] Summary cache upsert warning:', cacheErr);
    }

    // 6. 점검 완료 상태일 경우 최초 불변 스냅샷(initial immutable snapshot) 저장
    const isCompletedStatus = ['완료', 'completed', 'finalized', '결재완료'].includes(String(recordToUpload.status).trim().toLowerCase());
    if (isCompletedStatus) {
      await saveInitialImmutableSnapshot(db, recordToUpload);
    }
  } catch (error: any) {
    if (isQuotaExceededError(error)) {
      setQuotaExceeded('write', error);
    }
    console.error('[autoSyncService] Firestore push error:', error);
    firestoreErrorMsg = error.message || String(error);
    if (error.code === 'permission-denied' || error.message?.includes('permission') || error.message?.includes('insufficient')) {
      firestorePermissionDenied = true;
    }
  }

  return {
    firestoreSuccess,
    firestorePermissionDenied,
    firestoreErrorMsg,
    isPayloadTooLarge,
    summarySyncFailed: firestoreSuccess && summarySyncFailed
  };
}

// 개발자 디버그 헬퍼 함수 윈도우 객체 전역 주입 바인딩
try {
  if (typeof window !== 'undefined') {
    (window as any).debugCurrentUserCloudAccess = async () => {
      const { getAuth } = await import('firebase/auth');
      const auth = getAuth();
      const cachedUser = (window as any)._debug_currentUser;
      console.log('[DEBUG_CURRENT_USER_CLOUD_ACCESS]', {
        appCurrentUser: cachedUser || null,
        firebaseAuthUser: auth.currentUser
          ? {
              uid: auth.currentUser.uid,
              email: auth.currentUser.email,
              isAnonymous: auth.currentUser.isAnonymous,
            }
          : null,
        allowedWorkplaceIds: getAllowedWorkplaceIds(cachedUser),
      });
    };

    (window as any).debugCanSyncInspection = (record: any) => {
      const cachedUser = (window as any)._debug_currentUser;
      console.log('[DEBUG_CAN_SYNC_INSPECTION]', {
        recordId: record?.id,
        recordWorkplaceId: record?.workplaceId,
        recordWorkplaceName: record?.workplaceName,
        currentUser: cachedUser || null,
        canSync: canUserSyncInspection(cachedUser, record),
      });
    };
  }
} catch (e) {
  console.warn('[autoSyncService] Global debug helper bindings failed:', e);
}
