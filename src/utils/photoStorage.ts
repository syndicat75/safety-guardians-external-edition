/**
 * @file photoStorage.ts
 * @description 로컬 브라우저 저장소(LocalStorage)의 5MB 용량 한계를 극복하기 위해 IndexedDB를 기반으로
 *              대용량 바이너리 사진 및 첨부파일 데이터를 안전하게 로컬 임시 보존(영속화)하고,
 *              온라인 복구 시 클라우드 Firebase Storage로 백그라운드 동기화하는 전용 모듈입니다.
 */

import { logFunctionCall, logEvent } from './logger';

const DB_NAME = 'SafetyGuardiansPhotoDB';
const DB_VERSION = 1;
const STORE_NAME = 'photos';

export interface LocalPhoto {
  photoId: string;
  inspectionId: string;
  answerId: string;
  checklistItemId: string;
  workplaceId?: string;
  periodId?: string;
  categoryName?: string;
  subCategoryName?: string;
  itemTitle?: string;
  imageData: string;      // 압축된 Base64 이미지 데이터
  caption?: string;
  uploadedAt: string;
  uploadedBy?: string;
  source: 'inspection' | 'corrective_action';
  photoType: 'risk_control' | 'corrective_action_proof';
  syncStatus: 'synced' | 'pending_sync';
}

/**
 * @function initPhotoDB
 * @description IndexedDB를 가동하고 오브젝트 스토어 구조를 초기화합니다.
 * @returns {Promise<IDBDatabase>} 가동된 IndexedDB 인스턴스
 */
export function initPhotoDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'photoId' });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = (event) => {
      console.error('[IndexedDB] DB initialization failed:', request.error);
      reject(request.error);
    };
  });
}

/**
 * @function savePhotoLocally
 * @description 단일 사진 데이터를 IndexedDB 로컬 저장소에 고유 보존하고 로그를 발생시킵니다.
 * @param {LocalPhoto} photo - 저장 대상 사진 메타 및 이미지 구조체
 */
export async function savePhotoLocally(photo: LocalPhoto): Promise<void> {
  logFunctionCall('photoStorage.savePhotoLocally', { photoId: photo.photoId, syncStatus: photo.syncStatus });
  try {
    const db = await initPhotoDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.put(photo);

      request.onsuccess = () => {
        logEvent('LOCAL_PHOTO_SAVE', `Successfully stored photo ${photo.photoId} [${photo.syncStatus}] in IndexedDB.`);
        resolve();
      };

      request.onerror = () => {
        reject(request.error);
      };
    });
  } catch (err) {
    console.error('[IndexedDB] Failed to save photo locally:', err);
  }
}

/**
 * @function getPhotoLocally
 * @description IndexedDB 로컬 임시 저장소로부터 특정 고유 ID의 사진 노드를 역로드합니다.
 * @param {string} photoId - 사진 고유 키 ID
 * @returns {Promise<LocalPhoto | null>} 로드 완료된 사진 데이터 객체
 */
export async function getPhotoLocally(photoId: string): Promise<LocalPhoto | null> {
  logFunctionCall('photoStorage.getPhotoLocally', { photoId });
  try {
    const db = await initPhotoDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(photoId);

      request.onsuccess = () => {
        resolve(request.result || null);
      };

      request.onerror = () => {
        reject(request.error);
      };
    });
  } catch (err) {
    console.error('[IndexedDB] Failed to get photo locally:', err);
    return null;
  }
}

/**
 * @function getAllLocalPhotos
 * @description IndexedDB 상에 영속 보존된 모든 사진 노드들을 일괄 발굴 리스트화합니다.
 * @returns {Promise<LocalPhoto[]>} 저장소 내 전량의 사진 리스트
 */
export async function getAllLocalPhotos(): Promise<LocalPhoto[]> {
  logFunctionCall('photoStorage.getAllLocalPhotos');
  try {
    const db = await initPhotoDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        resolve(request.result || []);
      };

      request.onerror = () => {
        reject(request.error);
      };
    });
  } catch (err) {
    console.error('[IndexedDB] Failed to query all local photos:', err);
    return [];
  }
}

/**
 * @function deletePhotoLocally
 * @description IndexedDB 스토리지로부터 고유 사진을 파괴 삭제합니다.
 * @param {string} photoId - 삭제할 사진 고유 식별 ID
 */
export async function deletePhotoLocally(photoId: string): Promise<void> {
  logFunctionCall('photoStorage.deletePhotoLocally', { photoId });
  try {
    const db = await initPhotoDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(photoId);

      request.onsuccess = () => {
        logEvent('LOCAL_PHOTO_DELETE', `Successfully erased local photo ${photoId} from IndexedDB.`);
        resolve();
      };

      request.onerror = () => {
        reject(request.error);
      };
    });
  } catch (err) {
    console.error('[IndexedDB] Failed to delete local photo:', err);
  }
}
