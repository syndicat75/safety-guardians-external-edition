/**
 * @file inspectionDraftStorage.ts
 * @description 로컬 브라우저 저장소(LocalStorage)의 5MB 용량 한계를 극복하기 위해 IndexedDB를 기반으로
 *              현장 점검의 전체 데이터(문항 답변, 의견, 전자서명, 실태 사진 등)를 로컬 영속 저장하고 관리하는 전용 모듈입니다.
 */

import { logFunctionCall, logEvent } from './logger';
import { convertSnapshotAndAnswersToItems, convertItemsToSnapshotAndAnswers, normalizeChecklistOrder } from './checklistSyncHelper';
import { dedupeChecklistPhotos } from './photoUtils';
import { normalizeValidAnswer } from './inspectionRecoveryService';

const DB_NAME = 'SafetyGuardiansInspectionDB';
const DB_VERSION = 2;

// 타입 선언
export interface DraftMetadata {
  draftId: string;
  inspectionId: string;
  workplaceId: string;
  workplaceName: string;
  periodId: string;
  periodName: string;
  inspectionDate: string;
  inspectorPrimary: string;
  inspectorSecondary: string;
  inspectorTeamLeader: string;
  auditedGeneralManager: string;
  auditedSafetyOfficer: string;
  auditedSupervisor: string;
  status: '작성중' | '완료' | '반려';
  saveSource: 'indexeddb' | 'firestore';
  syncStatus: 'synced' | 'waiting' | 'failed' | 'pending_submit_sync';
  itemScore: number;
  deductionScore: number;
  officerBonusScore: number;
  finalScore: number;
  finalGrade: string;
  completedCount: number;
  unenteredCount: number;
  totalCount: number;
  generalRequirement: string;
  accidentDeductionDays4: number;
  accidentDeductionDays30: number;
  accidentDeductionMajorExist: boolean;
  officerBonusGeneral: number;
  officerBonusGeneralCert: string;
  officerBonusSafety: number;
  officerBonusSafetyCert: string;
  officerBonusSupervisor: number;
  officerBonusSupervisorCert: string;
  useDisasterDeduction: boolean;
  useOfficerBonus: boolean;
  workplaceStatus?: any; // 설비 및 근무자 현황 등
  snapshotJson?: string; // 스냅샷 전체 보존용 JSON
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

export interface InspectionAnswer {
  answerId: string; // `${draftId}_${checklistItemId}`
  draftId: string;
  inspectionId: string;
  checklistItemId: string;
  categoryName: string;
  subCategoryName: string;
  itemTitleSnapshot: string;
  criteriaSnapshot: string;
  selectedAnswer: '우수' | '보통' | '미흡' | null;
  score: number;
  comment: string;
  requirement: string;
  improvementPhoto?: string;
  updatedAt: string;
  no?: number;
  displayNo?: number;
  questionNo?: number;
  sortOrder?: number;
  order?: number;
  maxScore?: number;
  scoreOptions?: any;
  scoreGood?: number;
  scoreNormal?: number;
  scoreBad?: number;
  required?: boolean;
  useYn?: boolean;
}

export interface InspectionSignature {
  signatureId: string; // `${draftId}_${signerRole}`
  draftId: string;
  signerRole: string; // 'inspectorPrimary' | 'inspectorSecondary' | 'inspectorTeamLeader' | 'auditedSupervisor' | 'auditedSafetyOfficer' | 'auditedGeneralManager'
  signerName: string;
  signatureImage: string; // base64
  signedAt: string;
}

export interface InspectionPhoto {
  photoId: string;
  draftId: string;
  inspectionId: string;
  answerId: string;
  checklistItemId: string;

  itemId?: string;
  originalItemId?: string;
  linkedItemId?: string;

  provider?: 'google_drive' | 'local' | string;
  photoType?: string;

  driveFileId?: string;
  webViewLink?: string;
  proxyUrl?: string;

  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;

  imageData?: string; // base64, optional for drive files

  caption?: string;
  uploadedAt: string;
  uploadedBy?: string;
  syncStatus: 'synced' | 'pending_sync' | 'failed';
}

export interface SyncJob {
  queueId: string;
  draftId: string;
  operationType: 'create' | 'update' | 'submit';
  status: 'pending' | 'failed' | 'synced';
  retryCount: number;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * @function initInspectionDB
 * @description SafetyGuardiansInspectionDB IndexedDB 데이터베이스를 초기화하고 필요한 스토어 및 인덱스를 구축합니다.
 * @returns {Promise<IDBDatabase>} 초기화 완료된 데이터베이스 인스턴스
 */
export function initInspectionDB(): Promise<IDBDatabase> {
  logFunctionCall('inspectionDraftStorage.initInspectionDB');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      
      if (!db.objectStoreNames.contains('inspectionDrafts')) {
        db.createObjectStore('inspectionDrafts', { keyPath: 'draftId' });
      }
      
      if (!db.objectStoreNames.contains('inspectionAnswers')) {
        const answerStore = db.createObjectStore('inspectionAnswers', { keyPath: 'answerId' });
        answerStore.createIndex('draftId', 'draftId', { unique: false });
      }
      
      if (!db.objectStoreNames.contains('inspectionSignatures')) {
        const sigStore = db.createObjectStore('inspectionSignatures', { keyPath: 'signatureId' });
        sigStore.createIndex('draftId', 'draftId', { unique: false });
      }
      
      if (!db.objectStoreNames.contains('inspectionPhotos')) {
        const photoStore = db.createObjectStore('inspectionPhotos', { keyPath: 'photoId' });
        photoStore.createIndex('draftId', 'draftId', { unique: false });
        photoStore.createIndex('checklistItemId', 'checklistItemId', { unique: false });
      }
      
      if (!db.objectStoreNames.contains('syncQueue')) {
        const queueStore = db.createObjectStore('syncQueue', { keyPath: 'queueId' });
        queueStore.createIndex('draftId', 'draftId', { unique: false });
        queueStore.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains('checklistTemplates')) {
        const templateStore = db.createObjectStore('checklistTemplates', { keyPath: 'key' });
        templateStore.createIndex('quarter', 'quarter', { unique: false });
        templateStore.createIndex('industry', 'industry', { unique: false });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = (event) => {
      console.error('[IndexedDB] Inspection DB initialization failed:', request.error);
      reject(request.error);
    };
  });
}

/**
 * @function saveInspectionDraftToIndexedDB
 * @description 점검기록 메타데이터(기본정보, 점수 통계 등)를 IndexedDB의 'inspectionDrafts' 스토어에 보존합니다.
 * @param {DraftMetadata} draft - 점검 메타데이터 객체
 * @returns {Promise<void>}
 */
export async function saveInspectionDraftToIndexedDB(draft: DraftMetadata): Promise<void> {
  logFunctionCall('inspectionDraftStorage.saveInspectionDraftToIndexedDB', { draftId: draft.draftId, syncStatus: draft.syncStatus });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionDrafts', 'readwrite');
    const store = transaction.objectStore('inspectionDrafts');
    const request = store.put(draft);

    request.onsuccess = () => {
      logEvent('LOCAL_DRAFT_SAVE', `Successfully stored metadata for draft: ${draft.draftId}`);
      resolve();
    };

    request.onerror = () => {
      console.error('[IndexedDB] saveInspectionDraftToIndexedDB error:', request.error);
      reject(request.error);
    };
  });
}

/**
 * @function getInspectionDraftFromIndexedDB
 * @description draftId에 해당하는 단일 점검 메타데이터를 IndexedDB에서 조회하여 리턴합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @returns {Promise<DraftMetadata | null>} 메타데이터 또는 null
 */
export async function getInspectionDraftFromIndexedDB(draftId: string): Promise<DraftMetadata | null> {
  logFunctionCall('inspectionDraftStorage.getInspectionDraftFromIndexedDB', { draftId });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionDrafts', 'readonly');
    const store = transaction.objectStore('inspectionDrafts');
    const request = store.get(draftId);

    request.onsuccess = () => {
      resolve(request.result || null);
    };

    request.onerror = () => {
      console.error('[IndexedDB] getInspectionDraftFromIndexedDB error:', request.error);
      reject(request.error);
    };
  });
}

/**
 * @function getAllInspectionDraftsFromIndexedDB
 * @description IndexedDB 내에 보존된 모든 점검 메타데이터 목록을 로드합니다.
 * @returns {Promise<DraftMetadata[]>} 전체 점검 드래프트 메타데이터 목록
 */
export async function getAllInspectionDraftsFromIndexedDB(): Promise<DraftMetadata[]> {
  logFunctionCall('inspectionDraftStorage.getAllInspectionDraftsFromIndexedDB');
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionDrafts', 'readonly');
    const store = transaction.objectStore('inspectionDrafts');
    const request = store.getAll();

    request.onsuccess = () => {
      resolve(request.result || []);
    };

    request.onerror = () => {
      console.error('[IndexedDB] getAllInspectionDraftsFromIndexedDB error:', request.error);
      reject(request.error);
    };
  });
}

/**
 * @function deleteInspectionDraftFromIndexedDB
 * @description draftId에 연결된 모든 메타데이터, 문항 답변, 전자서명, 임시 사진을 완전히 삭제합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @returns {Promise<void>}
 */
export async function deleteInspectionDraftFromIndexedDB(draftId: string): Promise<void> {
  logFunctionCall('inspectionDraftStorage.deleteInspectionDraftFromIndexedDB', { draftId });
  const db = await initInspectionDB();
  
  // 1. 답변 삭제
  const answers = await getInspectionAnswersFromIndexedDB(draftId);
  const deleteAnswersPromises = answers.map(ans => {
    return new Promise<void>((res, rej) => {
      const tx = db.transaction('inspectionAnswers', 'readwrite');
      const store = tx.objectStore('inspectionAnswers');
      const req = store.delete(ans.answerId);
      req.onsuccess = () => res();
      req.onerror = () => rej(req.error);
    });
  });

  // 2. 서명 삭제
  const sigTx = db.transaction('inspectionSignatures', 'readwrite');
  const sigStore = sigTx.objectStore('inspectionSignatures');
  const sigIndex = sigStore.index('draftId');
  const deleteSignaturesPromise = new Promise<void>((res, rej) => {
    const request = sigIndex.openCursor(IDBKeyRange.only(draftId));
    request.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        res();
      }
    };
    request.onerror = () => rej(request.error);
  });

  // 3. 사진 삭제
  const photoTx = db.transaction('inspectionPhotos', 'readwrite');
  const photoStore = photoTx.objectStore('inspectionPhotos');
  const photoIndex = photoStore.index('draftId');
  const deletePhotosPromise = new Promise<void>((res, rej) => {
    const request = photoIndex.openCursor(IDBKeyRange.only(draftId));
    request.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        res();
      }
    };
    request.onerror = () => rej(request.error);
  });

  // 4. 드래프트 메타데이터 최종 삭제
  const deleteMetadataPromise = new Promise<void>((res, rej) => {
    const tx = db.transaction('inspectionDrafts', 'readwrite');
    const store = tx.objectStore('inspectionDrafts');
    const req = store.delete(draftId);
    req.onsuccess = () => res();
    req.onerror = () => rej(req.error);
  });

  // 5. 대기열 삭제
  const queueTx = db.transaction('syncQueue', 'readwrite');
  const queueStore = queueTx.objectStore('syncQueue');
  const queueIndex = queueStore.index('draftId');
  const deleteQueuePromise = new Promise<void>((res, rej) => {
    const request = queueIndex.openCursor(IDBKeyRange.only(draftId));
    request.onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        res();
      }
    };
    request.onerror = () => rej(request.error);
  });

  await Promise.all([
    ...deleteAnswersPromises,
    deleteSignaturesPromise,
    deletePhotosPromise,
    deleteMetadataPromise,
    deleteQueuePromise
  ]);
  
  logEvent('LOCAL_DRAFT_DELETE', `Fully purged draft ${draftId} and related entities from IndexedDB.`);
}

/**
 * @function saveInspectionAnswersToIndexedDB
 * @description 특정 점검 기록에 귀속되는 167개 개별 문항 답변 세트를 일괄 또는 누적으로 저장합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @param {InspectionAnswer[]} answers - 문항별 개별 답변 배열 데이터
 * @returns {Promise<void>}
 */
export async function saveInspectionAnswersToIndexedDB(draftId: string, answers: InspectionAnswer[]): Promise<void> {
  logFunctionCall('inspectionDraftStorage.saveInspectionAnswersToIndexedDB', { draftId, answersCount: answers.length });
  const db = await initInspectionDB();
  
  // Bulk write using transactional process
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionAnswers', 'readwrite');
    const store = transaction.objectStore('inspectionAnswers');

    let completed = 0;
    let hasError = false;

    if (answers.length === 0) {
      resolve();
      return;
    }

    answers.forEach(ans => {
      // Ensure answer is correctly linked to the draft
      ans.draftId = draftId;
      const request = store.put(ans);

      request.onsuccess = () => {
        completed++;
        if (completed === answers.length && !hasError) {
          logEvent('LOCAL_ANSWERS_SAVE', `Successfully stored ${answers.length} checklist responses.`);
          resolve();
        }
      };

      request.onerror = () => {
        if (!hasError) {
          hasError = true;
          reject(request.error);
        }
      };
    });
  });
}

/**
 * @function deleteInspectionAnswersLocally
 * @description 동일 draftId의 기존 답변들을 IndexedDB에서 삭제합니다.
 */
export async function deleteInspectionAnswersLocally(draftId: string): Promise<void> {
  logFunctionCall('inspectionDraftStorage.deleteInspectionAnswersLocally', { draftId });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionAnswers', 'readwrite');
    const store = transaction.objectStore('inspectionAnswers');
    const index = store.index('draftId');
    const request = index.openCursor(IDBKeyRange.only(draftId));
    
    request.onsuccess = (event: any) => {
      const cursor = event.target.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        resolve();
      }
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * @function deleteInspectionPhotosLocally
 * @description 동일 draftId의 기존 사진들을 IndexedDB에서 삭제합니다.
 */
export async function deleteInspectionPhotosLocally(draftId: string): Promise<void> {
  logFunctionCall('inspectionDraftStorage.deleteInspectionPhotosLocally', { draftId });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionPhotos', 'readwrite');
    const store = transaction.objectStore('inspectionPhotos');
    const index = store.index('draftId');
    const request = index.openCursor(IDBKeyRange.only(draftId));
    
    request.onsuccess = (event: any) => {
      const cursor = event.target.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        resolve();
      }
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * @function getInspectionAnswersFromIndexedDB
 * @description draftId에 매칭되어 로컬 저장된 모든 점검 문항 답변 목록을 조회합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @returns {Promise<InspectionAnswer[]>} 답변 목록
 */
export async function getInspectionAnswersFromIndexedDB(draftId: string): Promise<InspectionAnswer[]> {
  logFunctionCall('inspectionDraftStorage.getInspectionAnswersFromIndexedDB', { draftId });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionAnswers', 'readonly');
    const store = transaction.objectStore('inspectionAnswers');
    const index = store.index('draftId');
    const request = index.getAll(IDBKeyRange.only(draftId));

    request.onsuccess = () => {
      resolve(request.result || []);
    };

    request.onerror = () => {
      console.error('[IndexedDB] getInspectionAnswersFromIndexedDB error:', request.error);
      reject(request.error);
    };
  });
}

/**
 * @function saveInspectionSignaturesToIndexedDB
 * @description 드래프트의 각 직책별 전자서명(Base64)을 IndexedDB에 분리 저장합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @param {InspectionSignature[]} signatures - 서명 정보 배열
 * @returns {Promise<void>}
 */
export async function saveInspectionSignaturesToIndexedDB(draftId: string, signatures: InspectionSignature[]): Promise<void> {
  logFunctionCall('inspectionDraftStorage.saveInspectionSignaturesToIndexedDB', { draftId, signaturesCount: signatures.length });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionSignatures', 'readwrite');
    const store = transaction.objectStore('inspectionSignatures');

    if (signatures.length === 0) {
      resolve();
      return;
    }

    let completed = 0;
    let hasError = false;

    signatures.forEach(sig => {
      sig.draftId = draftId;
      const request = store.put(sig);

      request.onsuccess = () => {
        completed++;
        if (completed === signatures.length && !hasError) {
          resolve();
        }
      };

      request.onerror = () => {
        if (!hasError) {
          hasError = true;
          reject(request.error);
        }
      };
    });
  });
}

/**
 * @function getInspectionSignaturesFromIndexedDB
 * @description draftId에 매칭 보존 중인 모든 서명 정보(Base64)를 조회합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @returns {Promise<InspectionSignature[]>} 서명 정보 목록
 */
export async function getInspectionSignaturesFromIndexedDB(draftId: string): Promise<InspectionSignature[]> {
  logFunctionCall('inspectionDraftStorage.getInspectionSignaturesFromIndexedDB', { draftId });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionSignatures', 'readonly');
    const store = transaction.objectStore('inspectionSignatures');
    const index = store.index('draftId');
    const request = index.getAll(IDBKeyRange.only(draftId));

    request.onsuccess = () => {
      resolve(request.result || []);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * @function saveInspectionPhotosToIndexedDB
 * @description 드래프트 및 문항에 종속된 현장 실태 사진들을 IndexedDB에 저장합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @param {InspectionPhoto[]} photos - 사진 정보 배열
 * @returns {Promise<void>}
 */
export async function saveInspectionPhotosToIndexedDB(draftId: string, photos: InspectionPhoto[]): Promise<void> {
  logFunctionCall('inspectionDraftStorage.saveInspectionPhotosToIndexedDB', { draftId, photosCount: photos.length });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionPhotos', 'readwrite');
    const store = transaction.objectStore('inspectionPhotos');

    if (photos.length === 0) {
      resolve();
      return;
    }

    let completed = 0;
    let hasError = false;

    photos.forEach(photo => {
      photo.draftId = draftId;
      const request = store.put(photo);

      request.onsuccess = () => {
        completed++;
        if (completed === photos.length && !hasError) {
          resolve();
        }
      };

      request.onerror = () => {
        if (!hasError) {
          hasError = true;
          reject(request.error);
        }
      };
    });
  });
}

/**
 * @function getInspectionPhotosFromIndexedDB
 * @description draftId에 해당하는 모든 점검 현장 실태 사진들을 조회합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @returns {Promise<InspectionPhoto[]>} 사진 목록
 */
export async function getInspectionPhotosFromIndexedDB(draftId: string): Promise<InspectionPhoto[]> {
  logFunctionCall('inspectionDraftStorage.getInspectionPhotosFromIndexedDB', { draftId });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inspectionPhotos', 'readonly');
    const store = transaction.objectStore('inspectionPhotos');
    const index = store.index('draftId');
    const request = index.getAll(IDBKeyRange.only(draftId));

    request.onsuccess = () => {
      resolve(request.result || []);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * @function enqueueInspectionSyncJob
 * @description 백그라운드 클라우드 업로드 대기열에 신규 작업을 대기 상태로 적재합니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @param {'create' | 'update' | 'submit'} operationType - 수행 작업 성격
 * @returns {Promise<void>}
 */
export async function enqueueInspectionSyncJob(draftId: string, operationType: 'create' | 'update' | 'submit'): Promise<void> {
  logFunctionCall('inspectionDraftStorage.enqueueInspectionSyncJob', { draftId, operationType });
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('syncQueue', 'readwrite');
    const store = transaction.objectStore('syncQueue');
    
    const job: SyncJob = {
      queueId: `Q_${draftId}_${Date.now()}`,
      draftId,
      operationType,
      status: 'pending',
      retryCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const request = store.put(job);

    request.onsuccess = () => {
      logEvent('SYNC_QUEUE_ENQUEUE', `Successfully queued synchronization job for ${draftId} [${operationType}]`);
      resolve();
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * @function getPendingSyncJobs
 * @description 클라우드 동화가 진행되지 않고 대기 상태로 대기 중인 모든 미해결 동기화 작업 리스트를 추출합니다.
 * @returns {Promise<SyncJob[]>} 대기열 목록
 */
export async function getPendingSyncJobs(): Promise<SyncJob[]> {
  logFunctionCall('inspectionDraftStorage.getPendingSyncJobs');
  const db = await initInspectionDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('syncQueue', 'readonly');
    const store = transaction.objectStore('syncQueue');
    const index = store.index('status');
    const request = index.getAll(IDBKeyRange.only('pending'));

    request.onsuccess = () => {
      resolve(request.result || []);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

/**
 * @function updateSyncJobStatus
 * @description 대기열의 특정 작업 실행 상태(성공, 실패 등)를 업데이트합니다.
 * @param {string} queueId - 대기열 항목 고유 키 ID
 * @param {'pending' | 'failed' | 'synced'} status - 동기화 최종 결과 상태
 * @param {string} [errorCode] - 에러 코드
 * @param {string} [errorMessage] - 에러 구체 내용
 * @returns {Promise<void>}
 */
export async function updateSyncJobStatus(
  queueId: string, 
  status: 'pending' | 'failed' | 'synced', 
  errorCode?: string, 
  errorMessage?: string
): Promise<void> {
  logFunctionCall('inspectionDraftStorage.updateSyncJobStatus', { queueId, status });
  const db = await initInspectionDB();
  
  // Get existing job first
  const getJob = (): Promise<SyncJob | null> => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('syncQueue', 'readonly');
      const store = transaction.objectStore('syncQueue');
      const req = store.get(queueId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  };

  const job = await getJob();
  if (!job) return;

  job.status = status;
  job.updatedAt = new Date().toISOString();
  if (status === 'failed') {
    job.retryCount += 1;
    job.lastErrorCode = errorCode;
    job.lastErrorMessage = errorMessage;
  }

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('syncQueue', 'readwrite');
    const store = transaction.objectStore('syncQueue');
    const req = store.put(job);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/**
 * @function saveFullRecordToIndexedDB
 * @description 단일 InspectionRecord 객체를 메타데이터, 답변, 사진, 서명 등으로 분류 해체하여 IndexedDB로 영속 저장합니다.
 * @param {any} record - 안전보건 점검 기록 객체
 * @param {'synced' | 'waiting' | 'failed' | 'pending_submit_sync'} syncStatus - 클라우드 연동 상태 코드
 * @returns {Promise<void>}
 */
export async function saveFullRecordToIndexedDB(
  record: any, 
  syncStatus: 'synced' | 'waiting' | 'failed' | 'pending_submit_sync'
): Promise<void> {
  logFunctionCall('inspectionDraftStorage.saveFullRecordToIndexedDB', { id: record.id, syncStatus });
  
  // (1) 기존 IndexedDB에 저장된 데이터 로드하여 기존 유효 답변 보호
  let existingAnswersMap: Record<string, any> = {};
  try {
    const existingDbAnswers = await getInspectionAnswersFromIndexedDB(record.id);
    if (Array.isArray(existingDbAnswers) && existingDbAnswers.length > 0) {
      existingDbAnswers.forEach(ans => {
        if (ans && ans.checklistItemId) {
          existingAnswersMap[ans.checklistItemId] = ans;
        }
      });
    }
  } catch (e) {
    console.warn('[SAVE_EXISTING_LOAD_WARN] Failed to read existing IndexedDB answers:', e);
  }

  // record.answers도 existingAnswersMap에 병합
  if (record.answers && typeof record.answers === 'object') {
    const rawAnswers = Array.isArray(record.answers)
      ? record.answers
      : Object.entries(record.answers).map(([k, v]: [string, any]) => ({ ...v, _key: k }));
    rawAnswers.forEach((ans: any) => {
      if (!ans || typeof ans !== 'object') return;
      const qId = ans.checklistItemId || ans.questionId || ans.id || ans.itemId || ans._key;
      if (qId && !existingAnswersMap[qId]) {
        existingAnswersMap[qId] = ans;
      } else if (qId && ans.selectedAnswer) {
        existingAnswersMap[qId] = { ...existingAnswersMap[qId], ...ans };
      }
    });
  }

  const existingAnsweredCount = Object.values(existingAnswersMap).filter(
    (a: any) => a && a.selectedAnswer && String(a.selectedAnswer).trim() !== ''
  ).length;

  // (1-1) snapshot과 answers 분리 가공 및 무손실 병합
  let snapshotToStore = record.checklistSnapshot || [];
  let answersToStore = record.answers || {};

  if (record.items && record.items.length > 0) {
    const generated = convertItemsToSnapshotAndAnswers(record.items);
    snapshotToStore = generated.checklistSnapshot;
    answersToStore = generated.answers;
    console.log(`[SAVE_REBUILD_SNAPSHOT] Rebuilt snapshot (${snapshotToStore.length}) and answers (${Object.keys(answersToStore).length}) from record.items (${record.items.length})`);
  }

  // generatedAnswers의 유효 답변 수 측정
  const newAnsweredCount = Object.values(answersToStore).filter(
    (a: any) => a && a.selectedAnswer && String(a.selectedAnswer).trim() !== ''
  ).length;

  // ANSWER_DATA_LOSS_GUARD 검증
  // 기존 레코드에 유효 답변이 존재하는데 새 payload의 답변이 0이거나 기존 답변 수의 50% 이하로 급감한 경우
  const isConfirmedClear = record.confirmedClearAllAnswers === true;
  if (existingAnsweredCount > 0 && !isConfirmedClear) {
    if (newAnsweredCount === 0 || (existingAnsweredCount >= 4 && newAnsweredCount < existingAnsweredCount * 0.5)) {
      const guardErrorMsg = `[ANSWER_DATA_LOSS_GUARD] 기존 점검 답변이 ${existingAnsweredCount}건 존재하지만, 저장하려는 새 데이터의 답변이 ${newAnsweredCount}건으로 급감하여 데이터를 차단했습니다.`;
      console.error(guardErrorMsg, {
        recordId: record.id,
        existingAnsweredCount,
        newAnsweredCount
      });
      throw new Error(guardErrorMsg);
    }
  }

  // 무손실 답변 병합 (Non-destructive merge): 기존 유효 답변이 새 빈 답변에 의해 지워지지 않도록 함
  if (existingAnsweredCount > newAnsweredCount) {
    console.log(`[NON_DESTRUCTIVE_MERGE] Merging existing valid answers (${existingAnsweredCount}) with new answers (${newAnsweredCount})`);
    Object.keys(existingAnswersMap).forEach(qId => {
      const existAns = existingAnswersMap[qId];
      if (existAns && existAns.selectedAnswer) {
        if (!answersToStore[qId] || !answersToStore[qId].selectedAnswer) {
          answersToStore[qId] = {
            ...(answersToStore[qId] || {}),
            selectedAnswer: existAns.selectedAnswer,
            comment: answersToStore[qId]?.comment || existAns.comment || existAns.auditOpinion || '',
            requirement: answersToStore[qId]?.requirement || existAns.requirement || existAns.actionRequired || '',
            improvementPhoto: answersToStore[qId]?.improvementPhoto || existAns.improvementPhoto || ''
          };
        }
      }
    });
  }

  // 만약 record.items가 없거나 유효 답변이 빠진 경우 items를 무손실 복원 재구성
  let items = record.items || [];
  if ((!items || items.length === 0) && snapshotToStore && snapshotToStore.length > 0) {
    items = convertSnapshotAndAnswersToItems(snapshotToStore, answersToStore);
    console.log(`[SAVE_REBUILD_ITEMS] Reconstructed items (${items.length}) from snapshot (${snapshotToStore.length}) and answers (${Object.keys(answersToStore).length})`);
  } else if (items.length > 0) {
    // items의 selectedAnswer도 answersToStore의 답변으로 보강
    items = items.map((it: any) => {
      if (!it.selectedAnswer && answersToStore[it.id]?.selectedAnswer) {
        return {
          ...it,
          selectedAnswer: answersToStore[it.id].selectedAnswer,
          comment: it.comment || answersToStore[it.id].comment || '',
          requirement: it.requirement || answersToStore[it.id].requirement || ''
        };
      }
      return it;
    });
  }

  // checklistSnapshot.length, answers count, items.length 불일치 시 상세 로그 기입
  const answersCount = Object.keys(answersToStore).length;
  if (snapshotToStore.length !== answersCount || snapshotToStore.length !== items.length) {
    console.warn(`[SAVE_VERIFY_MISMATCH] Discrepancy detected in record saving! checklistSnapshot: ${snapshotToStore.length}, answers count: ${answersCount}, items: ${items.length}`);
  } else {
    console.log(`[SAVE_VERIFY_MATCH] Checklist counts match. snapshot: ${snapshotToStore.length}, answers: ${answersCount}, items: ${items.length}`);
  }

  const metadata: DraftMetadata = {
    draftId: record.id,
    inspectionId: record.id,
    workplaceId: record.workplaceId || '',
    workplaceName: record.workplaceName || '',
    periodId: record.quarter || '', 
    periodName: record.quarter || '',
    inspectionDate: record.date || '',
    inspectorPrimary: record.inspectorPrimary || '',
    inspectorSecondary: record.inspectorSecondary || '',
    inspectorTeamLeader: record.inspectorTeamLeader || '',
    auditedGeneralManager: record.auditedGeneralManager || '',
    auditedSafetyOfficer: record.auditedSafetyOfficer || '',
    auditedSupervisor: record.auditedSupervisor || '',
    status: record.status || '작성중',
    saveSource: 'indexeddb',
    syncStatus: syncStatus,
    itemScore: record.itemScore || 0,
    deductionScore: record.deductionScore || 0,
    officerBonusScore: record.officerBonusScore || 0,
    finalScore: record.finalScore || 0,
    finalGrade: record.finalGrade || '',
    completedCount: record.completedCount || 0,
    unenteredCount: record.unenteredCount || 0,
    totalCount: record.totalCount || 0,
    generalRequirement: record.generalRequirement || '',
    accidentDeductionDays4: record.deduction?.days4PaidLeaveCount || 0,
    accidentDeductionDays30: record.deduction?.days30PaidLeaveCount || 0,
    accidentDeductionMajorExist: record.deduction?.majorAccidentExist || false,
    officerBonusGeneral: record.officerBonus?.generalManagerBonus || 0,
    officerBonusGeneralCert: record.officerBonus?.generalManagerCert || '',
    officerBonusSafety: record.officerBonus?.safetyManagerBonus || 0,
    officerBonusSafetyCert: record.officerBonus?.safetyManagerCert || '',
    officerBonusSupervisor: record.officerBonus?.supervisorBonus || 0,
    officerBonusSupervisorCert: record.officerBonus?.supervisorCert || '',
    useDisasterDeduction: record.useDisasterDeduction !== false,
    useOfficerBonus: record.useOfficerBonus !== false,
    workplaceStatus: record.workplaceStatus,
    snapshotJson: snapshotToStore && snapshotToStore.length > 0 ? JSON.stringify(snapshotToStore) : undefined,
    createdAt: record.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: record.createdBy || '',
    updatedBy: record.updatedBy || ''
  };

  // (2) 메타데이터 저장
  await saveInspectionDraftToIndexedDB(metadata);

  // (3) 답변 리스트 가공 후 일괄 저장
  const answersList: InspectionAnswer[] = [];
  const photosList: InspectionPhoto[] = [];
  
  items.forEach((item: any) => {
    const qId = item.id || item.checklistItemId || item.questionId;
    const ansId = `${record.id}_${qId}`;
    
    // Issue #20/21: answersToStore 및 existingAnswersMap을 참값(Source of Truth)으로 참조하여 null 덮어쓰기 방지
    const storedAns = answersToStore[qId] || existingAnswersMap[qId];
    const selectedAnswer = normalizeValidAnswer(item.selectedAnswer)
      ?? normalizeValidAnswer(storedAns?.selectedAnswer)
      ?? normalizeValidAnswer(storedAns?.evaluationResult)
      ?? null;

    const selectedScore = selectedAnswer
      ? item.scoreOptions?.[selectedAnswer] ?? storedAns?.score ?? 0
      : 0;

    answersList.push({
      answerId: ansId,
      draftId: record.id,
      inspectionId: record.id,
      checklistItemId: qId,
      categoryName: item.division || item.majorCategory || '',
      subCategoryName: item.subDivision || item.subCategory || '',
      itemTitleSnapshot: item.question || item.item || '',
      criteriaSnapshot: item.criteria || '',
      selectedAnswer: selectedAnswer,
      score: selectedScore,
      comment: item.comment || storedAns?.comment || '',
      requirement: item.requirement || storedAns?.requirement || '',
      improvementPhoto: item.improvementPhoto || storedAns?.improvementPhoto || '',
      updatedAt: new Date().toISOString(),
      no: item.no ?? item.order ?? item.displayNo,
      displayNo: item.displayNo ?? item.no ?? item.order,
      questionNo: item.questionNo ?? item.no ?? item.order,
      sortOrder: item.sortOrder ?? item.no ?? item.order,
      order: item.order ?? item.no ?? item.displayNo,
      maxScore: item.maxScore,
      scoreOptions: item.scoreOptions,
      scoreGood: item.scoreOptions?.우수 ?? item.scoreGood ?? 4,
      scoreNormal: item.scoreOptions?.보통 ?? item.scoreNormal ?? 2,
      scoreBad: item.scoreOptions?.미흡 ?? item.scoreBad ?? 0,
      required: item.required !== undefined ? item.required : true,
      useYn: item.useYn !== undefined ? item.useYn : true
    });

    // 문항별 사진 분리 가공
    if (item.riskControlPhotos && Array.isArray(item.riskControlPhotos)) {
      item.riskControlPhotos.forEach((photo: any, pIdx: number) => {
        if (photo.imageData || photo.driveFileId || photo.proxyUrl || photo.webViewLink) {
          photosList.push({
            photoId: photo.photoId || photo.id || `${ansId}_${pIdx}_${Date.now()}`,
            draftId: record.id,
            inspectionId: record.id,
            answerId: ansId,
            checklistItemId: photo.checklistItemId || photo.itemId || item.id,

            itemId: photo.itemId || item.id,
            originalItemId: photo.originalItemId || item.id,
            linkedItemId: photo.linkedItemId || item.id,

            provider: photo.provider || (photo.driveFileId ? 'google_drive' : 'local'),
            photoType: photo.photoType || 'inspection_risk_control',

            driveFileId: photo.driveFileId || '',
            webViewLink: photo.webViewLink || '',
            proxyUrl: photo.proxyUrl || (
              photo.driveFileId
                ? `/api/google-drive/photo?fileId=${encodeURIComponent(photo.driveFileId)}`
                : ''
            ),

            fileName: photo.fileName || `${photo.photoId || pIdx}.jpg`,
            mimeType: photo.mimeType || 'image/jpeg',
            sizeBytes: photo.sizeBytes || photo.size || 0,

            imageData: photo.imageData || '',

            caption: photo.caption || '',
            uploadedAt: photo.uploadedAt || new Date().toISOString(),
            uploadedBy: photo.uploadedBy || '',
            syncStatus: photo.driveFileId ? 'synced' : 'pending_sync',
          });
        }
      });
    }
  });

  // Issue #22/23: answersList 내의 실체적 유효 답변 수 재검증
  const finalValidAnswersCount = answersList.filter(
    a => a && a.selectedAnswer && ['우수', '보통', '미흡'].includes(String(a.selectedAnswer).trim())
  ).length;

  if (existingAnsweredCount > 0 && !isConfirmedClear) {
    if (finalValidAnswersCount === 0 || (existingAnsweredCount >= 4 && finalValidAnswersCount < existingAnsweredCount * 0.5)) {
      throw new Error(`[ANSWER_DATA_LOSS_GUARD] 기존 IndexedDB 답변 ${existingAnsweredCount}건이 존재하지만, 저장하려는 유효 답변이 ${finalValidAnswersCount}건으로 급감하여 데이터를 차단했습니다.`);
    }
  }

  // answersList.length가 0인데 snapshot 문항 수가 1개 이상이면 기존 답변 삭제를 수행하지 말고 저장을 중단
  if (answersList.length === 0 && snapshotToStore.length > 0) {
    throw new Error(`[SAVE_ABORTED] Refusing to delete existing local data: Generated answers list is empty, but snapshot has ${snapshotToStore.length} items!`);
  }

  // 중복이나 데이터 파편화 방지를 위한 기존 rows 삭제는 새 answersList 생성과 검증이 완료된 시점에 수행
  await deleteInspectionAnswersLocally(record.id);
  await deleteInspectionPhotosLocally(record.id);

  if (answersList.length > 0) {
    await saveInspectionAnswersToIndexedDB(record.id, answersList);
  }

  if (photosList.length > 0) {
    await saveInspectionPhotosToIndexedDB(record.id, photosList);
  }

  // (4) 서명 데이터 가공 후 저장
  const signaturesList: InspectionSignature[] = [];
  if (record.signatures) {
    const rolesMapping: Record<string, string> = {
      inspectorSecondary: 'inspectorSecondary',
      inspectorPrimary: 'inspectorPrimary',
      inspectorTeamLeader: 'inspectorTeamLeader',
      auditedSupervisor: 'auditedSupervisor',
      auditedSafetyOfficer: 'auditedSafetyOfficer',
      auditedGeneralManager: 'auditedGeneralManager',
      
      // 하위 호환성 매칭 바인딩
      inspectorSub: 'inspectorSecondary',
      inspectorMain: 'inspectorPrimary',
      safetyTeamLead: 'inspectorTeamLeader',
      supervisor: 'auditedSupervisor',
      manager: 'auditedSafetyOfficer',
      generalManager: 'auditedGeneralManager'
    };

    Object.keys(record.signatures).forEach(key => {
      const sigObj = record.signatures[key];
      const targetRole = rolesMapping[key] || key;
      if (sigObj && sigObj.signatureImage) {
        signaturesList.push({
          signatureId: `${record.id}_${targetRole}`,
          draftId: record.id,
          signerRole: targetRole,
          signerName: sigObj.signerName || '',
          signatureImage: sigObj.signatureImage,
          signedAt: sigObj.signedAt || new Date().toISOString()
        });
      }
    });
  }

  if (signaturesList.length > 0) {
    await saveInspectionSignaturesToIndexedDB(record.id, signaturesList);
  }

  // (5) 즉시 loadFullRecordFromIndexedDB 로드하여 round-trip 무결성 검증 수행
  try {
    const verifiedRecord = await loadFullRecordFromIndexedDB(record.id);
    if (verifiedRecord) {
      const targetCompleted = record.completedCount || 0;
      const actualCompleted = Array.isArray(verifiedRecord.items)
        ? verifiedRecord.items.filter((i: any) => !!i.selectedAnswer).length
        : 0;

      console.log('[SAVE_VERIFY_ROUNDTRIP]', {
        recordId: record.id,
        itemsLength: verifiedRecord.items?.length,
        snapshotLength: verifiedRecord.checklistSnapshot?.length,
        answersLength: Object.keys(verifiedRecord.answers || {}).length,
        completedCount: targetCompleted,
        actualCompleted: actualCompleted
      });

      if (targetCompleted !== actualCompleted) {
        console.warn(`[SAVE_VERIFY_MISMATCH] Round-trip verification mismatch for record ${record.id}! Expected completed: ${targetCompleted}, actual recovered completed: ${actualCompleted}`);
      } else {
        console.log(`[SAVE_VERIFY_OK] Round-trip verification succeeded for record ${record.id}`);
      }
    }
  } catch (err) {
    console.error(`[SAVE_VERIFY_ERROR] Round-trip verification crashed for record ${record.id}:`, err);
  }
}

/**
 * @function loadFullRecordFromIndexedDB
 * @description IndexedDB에 쪼개어 영속된 드래프트 메타, 답변, 서명, 사진을 완전 병합 조립하여 온전한 InspectionRecord 객체를 복구해냅니다.
 * @param {string} draftId - 드래프트 식별자 고유 ID
 * @returns {Promise<any | null>} 병합 복원 완료된 InspectionRecord 또는 null
 */
export async function loadFullRecordFromIndexedDB(draftId: string): Promise<any | null> {
  logFunctionCall('inspectionDraftStorage.loadFullRecordFromIndexedDB', { draftId });
  
  // (1) 메타데이터 로드
  const meta = await getInspectionDraftFromIndexedDB(draftId);
  if (!meta) {
    console.warn(`[IndexedDB] Draft metadata not found for draftId: ${draftId}`);
    return null;
  }

  // (2) 답변 목록 로드
  const answers = await getInspectionAnswersFromIndexedDB(draftId);
  
  // (3) 사진 목록 로드
  const photos = await getInspectionPhotosFromIndexedDB(draftId);
  
  // (4) 서명 목록 로드
  const signaturesList = await getInspectionSignaturesFromIndexedDB(draftId);

  // (6) 서명 오브젝트 조립
  const signaturesObj: Record<string, any> = {};
  signaturesList.forEach(sig => {
    signaturesObj[sig.signerRole] = {
      signerName: sig.signerName,
      signatureImage: sig.signatureImage,
      signedAt: sig.signedAt
    };
    // 하위 호환성 이중 매핑 지원
    if (sig.signerRole === 'inspectorSecondary') signaturesObj['inspectorSub'] = signaturesObj[sig.signerRole];
    if (sig.signerRole === 'inspectorPrimary') signaturesObj['inspectorMain'] = signaturesObj[sig.signerRole];
    if (sig.signerRole === 'inspectorTeamLeader') signaturesObj['safetyTeamLead'] = signaturesObj[sig.signerRole];
    if (sig.signerRole === 'auditedSupervisor') signaturesObj['supervisor'] = signaturesObj[sig.signerRole];
    if (sig.signerRole === 'auditedSafetyOfficer') signaturesObj['manager'] = signaturesObj[sig.signerRole];
    if (sig.signerRole === 'auditedGeneralManager') signaturesObj['generalManager'] = signaturesObj[sig.signerRole];
  });

  // (7) Snapshot 및 answers 맵 구축
  let checklistSnapshot: any[] = [];
  if (meta.snapshotJson) {
    try {
      checklistSnapshot = JSON.parse(meta.snapshotJson);
      console.log(`[LOAD_SNAPSHOT_SUCCESS] Loaded ${checklistSnapshot.length} snapshot items from metadata.`);
    } catch (e) {
      console.warn('[IndexedDB] Failed to parse snapshotJson from meta:', e);
    }
  }

  if (!checklistSnapshot || checklistSnapshot.length === 0) {
    console.warn('[LOAD_SNAPSHOT_FALLBACK] No snapshot found in metadata. Reconstructing from answers...');
    
    const sortedAnswers = [...answers].sort((a, b) => {
      const ao = Number(a.sortOrder ?? a.order ?? a.displayNo ?? a.questionNo ?? 999999);
      const bo = Number(b.sortOrder ?? b.order ?? b.displayNo ?? b.questionNo ?? 999999);
      return ao - bo;
    });

    checklistSnapshot = sortedAnswers.map((ans, idx) => ({
      id: ans.checklistItemId,
      questionId: ans.checklistItemId,
      majorCategory: ans.categoryName || '기타',
      middleCategory: ans.subCategoryName || '',
      title: ans.itemTitleSnapshot || '',
      description: ans.criteriaSnapshot || '',
      scoreGood: ans.scoreGood ?? 4,
      scoreNormal: ans.scoreNormal ?? 2,
      scoreBad: ans.scoreBad ?? 0,
      order: ans.order ?? idx + 1,
      displayNo: ans.displayNo ?? ans.order ?? idx + 1,
      sortOrder: ans.sortOrder ?? ans.order ?? idx + 1,
      questionNo: ans.questionNo ?? ans.order ?? idx + 1,
      no: ans.no ?? ans.order ?? idx + 1
    }));
  }

  const answersMap: Record<string, any> = {};
  answers.forEach(ans => {
    const matchedPhotos = photos.filter(p => p.checklistItemId === ans.checklistItemId);
    answersMap[ans.checklistItemId] = {
      questionId: ans.checklistItemId,
      selectedAnswer: ans.selectedAnswer || null,
      selectedGrade: ans.selectedAnswer === '우수' ? 'good' : ans.selectedAnswer === '보통' ? 'normal' : ans.selectedAnswer === '미흡' ? 'bad' : null,
      score: ans.score,
      comment: ans.comment || '',
      auditOpinion: ans.comment || '',
      requirement: ans.requirement || '',
      actionRequired: ans.requirement || '',
      improvementPhoto: ans.improvementPhoto || '',
      attachments: ans.improvementPhoto ? [ans.improvementPhoto] : [],
      updatedAt: ans.updatedAt,
      riskControlPhotos: dedupeChecklistPhotos(matchedPhotos.map(p => ({
        photoId: p.photoId,
        id: p.photoId,

        provider: p.provider || (p.driveFileId ? 'google_drive' : 'local'),
        photoType: p.photoType || 'inspection_risk_control',

        inspectionId: p.inspectionId || draftId,
        itemId: p.itemId || p.checklistItemId,
        checklistItemId: p.checklistItemId,
        originalItemId: p.originalItemId || p.checklistItemId,
        linkedItemId: p.linkedItemId || p.checklistItemId,

        fileName: p.fileName || `${p.photoId}.jpg`,
        driveFileId: p.driveFileId || '',
        webViewLink: p.webViewLink || '',
        proxyUrl: p.proxyUrl || (
          p.driveFileId
            ? `/api/google-drive/photo?fileId=${encodeURIComponent(p.driveFileId)}`
            : ''
        ),

        mimeType: p.mimeType || 'image/jpeg',
        sizeBytes: p.sizeBytes || 0,

        imageData: p.imageData || '',
        caption: p.caption || '',
        uploadedAt: p.uploadedAt,
        uploadedBy: p.uploadedBy || '',
        syncStatus: p.syncStatus || 'synced',
      })))
    };
  });

  // (5) 문항 복원 - answersMap과 checklistSnapshot을 기반으로 완벽한 items 생성
  const restoredItems = normalizeChecklistOrder(convertSnapshotAndAnswersToItems(checklistSnapshot, answersMap));

  // items 리턴에 riskControlPhotos 및 improvementPhoto 추가 주입 보장
  const items = restoredItems.map(item => {
    const matchedPhotos = photos.filter(p => p.checklistItemId === item.id);
    const ans = answersMap[item.id];
    return {
      ...item,
      improvementPhoto: ans?.improvementPhoto || '',
      attachments: ans?.improvementPhoto ? [ans.improvementPhoto] : [],
      riskControlPhotos: dedupeChecklistPhotos(matchedPhotos.map(p => ({
        photoId: p.photoId,
        id: p.photoId,

        provider: p.provider || (p.driveFileId ? 'google_drive' : 'local'),
        photoType: p.photoType || 'inspection_risk_control',

        inspectionId: p.inspectionId || draftId,
        itemId: p.itemId || p.checklistItemId,
        checklistItemId: p.checklistItemId,
        originalItemId: p.originalItemId || p.checklistItemId,
        linkedItemId: p.linkedItemId || p.checklistItemId,

        fileName: p.fileName || `${p.photoId}.jpg`,
        driveFileId: p.driveFileId || '',
        webViewLink: p.webViewLink || '',
        proxyUrl: p.proxyUrl || (
          p.driveFileId
            ? `/api/google-drive/photo?fileId=${encodeURIComponent(p.driveFileId)}`
            : ''
        ),

        mimeType: p.mimeType || 'image/jpeg',
        sizeBytes: p.sizeBytes || 0,

        imageData: p.imageData || '',
        caption: p.caption || '',
        uploadedAt: p.uploadedAt,
        uploadedBy: p.uploadedBy || '',
        syncStatus: p.syncStatus || 'synced',
      })))
    };
  });

  // 복원 직후 검증 로그 출력
  console.log('[LOAD_VERIFY]', {
    recordId: meta.draftId,
    itemsLength: items?.length,
    snapshotLength: checklistSnapshot?.length,
    answersLength: Object.keys(answersMap || {}).length,
    completedCount: meta.completedCount,
    actualCompleted: restoredItems.filter(i => !!i.selectedAnswer).length
  });

  // (8) 최종 객체 반환
  return {
    id: meta.draftId,
    workplaceId: meta.workplaceId,
    workplaceName: meta.workplaceName,
    date: meta.inspectionDate,
    quarter: meta.periodName,
    status: meta.status,
    inspectorTeamLeader: meta.inspectorTeamLeader,
    inspectorPrimary: meta.inspectorPrimary,
    inspectorSecondary: meta.inspectorSecondary,
    auditedGeneralManager: meta.auditedGeneralManager,
    auditedSafetyOfficer: meta.auditedSafetyOfficer,
    auditedSupervisor: meta.auditedSupervisor,
    items,
    checklistSnapshot,
    answers: answersMap,
    siteId: meta.workplaceId,
    siteName: meta.workplaceName,
    deduction: {
      days4PaidLeaveCount: meta.accidentDeductionDays4,
      days30PaidLeaveCount: meta.accidentDeductionDays30,
      majorAccidentExist: meta.accidentDeductionMajorExist
    },
    officerBonus: {
      generalManagerBonus: meta.officerBonusGeneral,
      generalManagerCert: meta.officerBonusGeneralCert,
      safetyManagerBonus: meta.officerBonusSafety,
      safetyManagerCert: meta.officerBonusSafetyCert,
      supervisorBonus: meta.officerBonusSupervisor,
      supervisorCert: meta.officerBonusSupervisorCert
    },
    photos: photos.map(p => p.imageData),
    itemScore: meta.itemScore,
    deductionScore: meta.deductionScore,
    officerBonusScore: meta.officerBonusScore,
    finalScore: meta.finalScore,
    finalGrade: meta.finalGrade,
    generalRequirement: meta.generalRequirement,
    workplaceStatus: meta.workplaceStatus,
    signatures: signaturesObj,
    useOfficerBonus: meta.useOfficerBonus,
    useDisasterDeduction: meta.useDisasterDeduction,
    completedCount: meta.completedCount,
    unenteredCount: meta.unenteredCount,
    totalCount: meta.totalCount,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    createdBy: meta.createdBy,
    updatedBy: meta.updatedBy,
    syncStatus: meta.syncStatus,
    isLightweight: false,
    hasFullData: true
  };
}

/**
 * @function sanitizeInspectionListForLocalStorage
 * @description localStorage 용량을 극적으로 절약하기 위해, 전체 안전보건 점검 기록 목록 내의 각 레코드에서
 *              대용량 데이터(전체 문항 배열, 스냅샷, 개별 문항 답변 객체, 자필서명, 사진 base64 등)를 완벽히 정제(sanitize)하여 복제본을 생성합니다.
 * @param {any[]} list - localStorage에 직렬화 저장할 원본 점검기록 배열
 * @returns {any[]} 대용량 데이터가 완벽히 소거되고, lightweight 및 hasFullData 플래그가 매핑된 안전한 메타데이터 배열
 */
export function sanitizeInspectionListForLocalStorage(list: any[]): any[] {
  logFunctionCall('inspectionDraftStorage.sanitizeInspectionListForLocalStorage', { originalCount: list?.length || 0 });
  if (!list || !Array.isArray(list)) return [];
  return list.map(r => ({
    ...r,
    items: undefined,
    checklistSnapshot: undefined,
    answers: undefined,
    signatures: undefined,
    photos: Array.isArray(r.photos)
      ? r.photos.map((p: any) => {
          if (typeof p === 'string') return '[photo-ref]';
          return p.photoId || p.id || '[photo-ref]';
        })
      : [],
    isLightweight: true,
    hasFullData: false
  }));
}

/**
 * @function debugStorageUsage
 * @description 브라우저의 localStorage 사용량 및 각 점검 기록별 크기/상세 포함 여부를 정밀 분석하여 개발자 콘솔에 예쁘게 출력합니다.
 */
export function debugStorageUsage(): void {
  logFunctionCall('inspectionDraftStorage.debugStorageUsage', {});
  console.log("%c==================================================", "color: #4F46E5; font-weight: bold;");
  console.log("%c[STORAGE DIAGNOSTICS] Browser Storage Audit", "color: #4F46E5; font-size: 14px; font-weight: bold;");
  console.log("%c==================================================", "color: #4F46E5; font-weight: bold;");

  // 1. Total localStorage usage
  let totalLength = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key) {
      const val = localStorage.getItem(key) || '';
      totalLength += val.length;
    }
  }
  const totalKB = (totalLength * 2) / 1024; // 2 bytes per char in JS strings (UTF-16)
  console.log(`%c● Total localStorage Usage: ~${totalKB.toFixed(2)} KB (${(totalKB / 1024).toFixed(2)} MB)`, "font-weight: bold;");

  // 2. safety_guardians_inspections size
  const inspectionsKey = 'safety_guardians_inspections';
  const inspectionsVal = localStorage.getItem(inspectionsKey) || '';
  const inspectionsKB = (inspectionsVal.length * 2) / 1024;
  console.log(`%c● '${inspectionsKey}' Key Size: ~${inspectionsKB.toFixed(2)} KB`, "font-weight: bold;");

  // 3. Breakdown of safety_guardians_inspections
  try {
    const list = JSON.parse(inspectionsVal || '[]');
    if (Array.isArray(list)) {
      console.log(`%c● Inspection Records Count in Local List: ${list.length}`, "color: #10B981; font-weight: bold;");
      list.forEach((r: any, idx: number) => {
        const itemStr = JSON.stringify(r);
        const itemKB = (itemStr.length * 2) / 1024;
        const hasItems = r.items !== undefined && r.items !== null;
        const hasSnapshot = r.checklistSnapshot !== undefined && r.checklistSnapshot !== null;
        const hasAnswers = r.answers !== undefined && r.answers !== null;
        const hasSignatures = r.signatures !== undefined && r.signatures !== null;
        const photosCount = Array.isArray(r.photos) ? r.photos.length : 0;
        
        console.log(
          `  [Record #${idx + 1}] ID: ${r.id || 'N/A'} | Size: ~${itemKB.toFixed(2)} KB\n` +
          `  - Workplace: ${r.workplaceName || 'N/A'} | Date: ${r.date || 'N/A'}\n` +
          `  - Presence: { items: ${hasItems}, checklistSnapshot: ${hasSnapshot}, answers: ${hasAnswers}, signatures: ${hasSignatures}, photosCount: ${photosCount} }\n` +
          `  - isLightweight: ${r.isLightweight} | hasFullData: ${r.hasFullData}`
        );
      });
    } else {
      console.warn(`%c● WARNING: '${inspectionsKey}' value is not a valid array!`, "color: #EF4444; font-weight: bold;");
    }
  } catch (err: any) {
    console.error("Failed to parse inspections list:", err);
  }

  // 4. Draft Index size
  const indexKey = 'safety_guardians_inspection_draft_index';
  const indexVal = localStorage.getItem(indexKey) || '';
  const indexKB = (indexVal.length * 2) / 1024;
  console.log(`%c● '${indexKey}' Key Size: ~${indexKB.toFixed(2)} KB`, "font-weight: bold;");

  console.log("%c==================================================", "color: #4F46E5; font-weight: bold;");
}

// Global window registration for debugger
if (typeof window !== 'undefined') {
  (window as any).debugStorageUsage = debugStorageUsage;
}

