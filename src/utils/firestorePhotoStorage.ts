/**
 * @file firestorePhotoStorage.ts
 * @description SAFETY GUARDIANS 전용 대용량 점검 사진 Firestore 별도 서브컬렉션 분할 보존 인프라.
 *              이 모듈은 inspections/{id} 문서의 1MB 본문 제한을 영구 우회하기 위해,
 *              개별 점검 사진 데이터를 inspectionPhotos/{inspectionId}/photos/{photoId} 경로에 100KB 미만으로 각 1문서씩 격리 보존합니다.
 */

import { doc, setDoc, deleteDoc, collection, getDocs, getDoc } from 'firebase/firestore';
import { compressImageFileForFirestore } from './imageCompression';
import { logFunctionCall, logEvent } from './logger';
import { auth, ensureFirebaseAuth } from './firebase';
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';

// 15분 TTL 메모리 캐시 레지스트리 및 In-flight 디둡 관리
const PHOTO_CACHE_TTL = 15 * 60 * 1000;
const inspectionPhotosCache = new Map<string, { data: any[]; timestamp: number }>();
const photoInFlightPromises = new Map<string, Promise<any[]>>();

/**
 * 점검 사진 캐시 무효화 (특정 inspectionId 또는 전체)
 */
export function invalidateInspectionPhotoCache(inspectionId?: string): void {
  if (inspectionId) {
    inspectionPhotosCache.delete(inspectionId);
    console.log(`[PHOTO_CACHE] Invalidated inspection photos cache for: ${inspectionId}`);
  } else {
    inspectionPhotosCache.clear();
    console.log('[PHOTO_CACHE] Cleared all inspection photos cache');
  }
}

/**
 * @function estimateBytes
 * @description 객체가 차지하는 직렬화 바이트 크기를 근사치로 연산합니다.
 */
export function estimateBytes(value: unknown): number {
  try {
    return new Blob([JSON.stringify(value)]).size;
  } catch (e) {
    return String(value).length * 2;
  }
}

/**
 * @function createImageFingerprint
 * @description 이미지 dataUrl 콘텐츠로부터 SHA-256 해시 핑거프린트를 생성하여 고유성 비교 기준으로 사용합니다.
 */
export async function createImageFingerprint(dataUrl: string): Promise<string> {
  if (!dataUrl) return '';
  try {
    const buffer = new TextEncoder().encode(dataUrl.slice(0, 5000));
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  } catch (err) {
    return `hash_fb_${dataUrl.length}`;
  }
}

/**
 * @function assertPhotoDocSizeSafe
 * @description Firestore 단일 문서 안전 규격(200KB 미만)을 확보하였는지 엄격하게 검사하고 로그를 남깁니다.
 */
export function assertPhotoDocSizeSafe(photoDoc: any) {
  const bytes = estimateBytes(photoDoc);

  console.log('[PHOTO_DOC_SIZE]', {
    photoId: photoDoc.photoId,
    bytes,
    kb: Math.round(bytes / 1024),
  });

  if (bytes > 200 * 1024) {
    throw new Error(`사진 문서가 너무 큽니다: ${bytes} bytes (200KB 초과)`);
  }
}

/**
 * @function getPhotoDisplaySrc
 * @description 사진을 화면에 렌더링할 때의 안전 원천 주소(URL) 우선순위 해결사입니다.
 */
export function getPhotoDisplaySrc(photo: any): string {
  if (!photo) return '';
  return (
    photo.downloadURL ||
    photo.remoteUrl ||
    photo.webContentLink ||
    photo.thumbnailLink ||
    photo.dataUrl ||
    ''
  );
}

/**
 * @function dedupePhotos
 * @description 동일한 고유 키 또는 속성치를 갖는 중복 사진 개체 리스트를 가려냅니다.
 */
export function dedupePhotos(photos: any[]): any[] {
  const seen = new Set();
  return photos.filter(p => {
    if (!p) return false;
    const key = p.photoId || p.id || `${p.itemId}_${p.createdAt}_${p.dataUrlBytes || 0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * @function saveInspectionPhotoToFirestore
 * @description 단일 점검 사진 파일을 업로드 받아 100KB 이하 압축 후 Firestore 별도 서브컬렉션에 즉각 업로드합니다.
 */
export async function saveInspectionPhotoToFirestore({
  db,
  inspectionId,
  itemId,
  file,
  photoType,
  caption,
  userId,
  currentUser,
}: {
  db: any;
  inspectionId: string;
  itemId: string;
  file: File | Blob;
  photoType?: 'before' | 'after' | 'evidence' | 'action';
  caption?: string;
  userId?: string;
  currentUser?: any;
}): Promise<any> {
  logFunctionCall('firestorePhotoStorage.saveInspectionPhotoToFirestore', { inspectionId, itemId });

  // 1. Firebase Auth 준비 및 자동 로그인 보장
  await ensureFirebaseAuth();

  // 2. Firestore 전용 고압축 수행 (Blob 기준 65KB, DataURL 기준 90KB 수렴 가드)
  const compressed = await compressImageFileForFirestore(file);

  if (compressed.dataUrlBytes > 120 * 1024) {
    throw new Error(`사진 압축 후에도 클라우드 임시 제한 용량을 초과합니다: ${compressed.dataUrlBytes} bytes (120KB 초과)`);
  }

  const photoId = typeof crypto !== 'undefined' && crypto.randomUUID 
    ? crypto.randomUUID() 
    : `photo_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  const imageHash = await createImageFingerprint(compressed.dataUrl);

  // 3. 문서 레코드 객체 합성
  const photoDoc = {
    id: photoId,
    photoId,
    inspectionId,
    itemId,
    photoType: photoType || 'evidence',
    caption: caption || '',
    dataUrl: compressed.dataUrl,
    dataUrlBytes: compressed.dataUrlBytes,
    sizeBytes: compressed.sizeBytes,
    originalSizeBytes: compressed.originalSizeBytes,
    width: compressed.width,
    height: compressed.height,
    mimeType: compressed.mimeType,
    provider: 'firestore-photo-doc',
    syncStatus: 'synced',
    imageHash,
    createdAt: new Date().toISOString(),
    uploadedBy: userId || '',
  };

  // 4. 문서 사이즈 사전 체크 및 강제 어설션
  assertPhotoDocSizeSafe(photoDoc);

  const collectionPath = `inspectionPhotos/${inspectionId}/photos/${photoId}`;

  // 5. 업로드 직전 세부정보 로깅
  console.log('[PHOTO_UPLOAD_ATTEMPT]', {
    inspectionId,
    itemId,
    photoId,
    collectionPath,
    currentUser,
    firebaseAuthUser: auth?.currentUser
      ? {
          uid: auth.currentUser.uid,
          email: auth.currentUser.email,
          isAnonymous: auth.currentUser.isAnonymous,
        }
      : null,
  });

  try {
    // 6. Firestore inspectionPhotos/{inspectionId}/photos/{photoId} 경로로 쏘아 올리기
    const targetDocRef = doc(db, 'inspectionPhotos', inspectionId, 'photos', photoId);
    await setDoc(targetDocRef, photoDoc);

    // 업로드 성공 시 해당 점검 사진 캐시 즉시 무효화
    invalidateInspectionPhotoCache(inspectionId);

    logEvent('FIREBASE_PHOTO_UPLOAD_SUCCESS', `Successfully saved photo document ${photoId} to subcollection for item ${itemId}`);
    return photoDoc;
  } catch (error: any) {
    // 7. 업로드 실패 에러 로그 상세화
    console.error('[PHOTO_UPLOAD_FAILED]', {
      inspectionId,
      itemId,
      photoId,
      collectionPath,
      errorCode: error?.code,
      errorMessage: error?.message,
      currentUser,
      firebaseAuthUser: auth?.currentUser,
    });

    if (
      error?.message?.includes('permission') || 
      error?.message?.includes('insufficient') || 
      error?.code === 'permission-denied'
    ) {
      console.error('[FIRESTORE_PERMISSION_DENIED]', error);
      const customErr: any = new Error('사진 업로드 권한이 없어 클라우드 저장에 실패했습니다. 사진은 이 PC에 임시 저장되었습니다. 관리자에게 클라우드 권한 설정을 요청해 주세요.');
      customErr.code = 'permission-denied';
      customErr.originalError = error;
      customErr.photoDoc = {
        ...photoDoc,
        provider: 'local',
        localOnly: true,
        syncStatus: 'failed',
        errorCode: error?.code || 'permission-denied',
        errorMessage: error?.message || 'Permission denied',
      };
      throw customErr;
    }
    throw error;
  }
}

/**
 * @function loadInspectionPhotosFromFirestore
 * @description Firestore의 서브컬렉션으로부터 특정 점검기록(inspectionId)에 매핑된 모든 격리 사진 문서를 로드합니다. (15분 TTL 캐시 & 디둡 적용)
 */
export async function loadInspectionPhotosFromFirestore(db: any, inspectionId: string, forceRefresh: boolean = false): Promise<any[]> {
  logFunctionCall('firestorePhotoStorage.loadInspectionPhotosFromFirestore', { inspectionId });
  const now = Date.now();

  // (1) 15분 TTL 메모리 캐시 확인
  if (!forceRefresh) {
    const cached = inspectionPhotosCache.get(inspectionId);
    if (cached && (now - cached.timestamp < PHOTO_CACHE_TTL)) {
      trackCacheHit('inspectionPhotos', cached.data.length, 'firestorePhotoStorage.loadInspectionPhotosFromFirestore.cache');
      return cached.data;
    }
  }

  // (2) In-flight Promise 디둡 (동일 점검 사진 동시 다중 로드 시 1회만 Firestore 네트워크 요청)
  const dedupKey = `loadInspectionPhotos_${inspectionId}`;
  if (photoInFlightPromises.has(dedupKey)) {
    trackDedupedRequest('inspectionPhotos', 'firestorePhotoStorage.loadInspectionPhotosFromFirestore');
    return photoInFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const snap = await getDocs(collection(db, 'inspectionPhotos', inspectionId, 'photos'));
      trackFirestoreRead('inspectionPhotos', snap.size, 'firestorePhotoStorage.loadInspectionPhotosFromFirestore');
      const photos = snap.docs.map(d => d.data());

      inspectionPhotosCache.set(inspectionId, { data: photos, timestamp: Date.now() });
      return photos;
    } catch (err) {
      console.error(`[firestorePhotoStorage] Failed to fetch remote photos for ${inspectionId}:`, err);
      throw err;
    } finally {
      photoInFlightPromises.delete(dedupKey);
    }
  })();

  photoInFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * @function mergeRemotePhotosIntoInspection
 * @description 로드된 원격지 분할 사진 데이터를 로컬 점검 마스터 객체 레코드 내부 각 항목(item) 배열로 중복 없이 병합합니다.
 */
export function mergeRemotePhotosIntoInspection(record: any, remotePhotos: any[]): any {
  if (!record) return record;

  const byItemId = new Map<string, any[]>();

  for (const photo of remotePhotos) {
    if (!photo.itemId) continue;
    if (!byItemId.has(photo.itemId)) {
      byItemId.set(photo.itemId, []);
    }
    byItemId.get(photo.itemId)!.push(photo);
  }

  const mergeItemPhotos = (item: any) => {
    const itemId = item.id || item.itemId;
    const remoteItemPhotos = byItemId.get(itemId) || [];
    const existingPhotos = Array.isArray(item.photos) ? item.photos : [];
    const existingRiskPhotos = Array.isArray(item.riskControlPhotos) ? item.riskControlPhotos : [];

    // Map remote photo fields for riskControlPhotos structure
    const mappedRemotePhotos = remoteItemPhotos.map(p => ({
      photoId: p.photoId || p.id,
      fileName: p.fileName || `${p.photoId || p.id}.webp`,
      imageData: p.dataUrl || p.imageData || '',
      caption: p.caption || '',
      uploadedAt: p.createdAt || p.uploadedAt || new Date().toISOString(),
      uploadedBy: p.uploadedBy || ''
    }));

    const mergedPhotos = dedupePhotos([...existingPhotos, ...remoteItemPhotos]);
    const mergedRiskPhotos = dedupePhotos([...existingRiskPhotos, ...mappedRemotePhotos]);

    return {
      ...item,
      photos: mergedPhotos,
      riskControlPhotos: mergedRiskPhotos,
    };
  };

  const updatedRecord = { ...record };
  if (Array.isArray(updatedRecord.items)) {
    updatedRecord.items = updatedRecord.items.map(mergeItemPhotos);
  }
  if (Array.isArray(updatedRecord.checklistSnapshot)) {
    updatedRecord.checklistSnapshot = updatedRecord.checklistSnapshot.map(mergeItemPhotos);
  }

  return updatedRecord;
}

/**
 * @function deleteInspectionPhotoFromFirestore
 * @description 특정 점검 기록의 격리 보존 사진을 클라우드 Firestore에서 영구 제거합니다.
 */
export async function deleteInspectionPhotoFromFirestore(db: any, inspectionId: string, photoId: string): Promise<void> {
  logFunctionCall('firestorePhotoStorage.deleteInspectionPhotoFromFirestore', { inspectionId, photoId });
  try {
    await deleteDoc(doc(db, 'inspectionPhotos', inspectionId, 'photos', photoId));
    invalidateInspectionPhotoCache(inspectionId);
  } catch (err) {
    console.error(`[firestorePhotoStorage] Failed to delete remote photo ${photoId}:`, err);
    throw err;
  }
}

/**
 * @function savePhotoToImprovementAction
 * @description 사진을 'improvement_actions' 컬렉션의 특정 문서 내에 inspectionPhotos 배열 필드로 직접 병합 저장합니다.
 */
export async function savePhotoToImprovementAction({
  db,
  inspectionId,
  item,
  file,
  currentUser,
}: {
  db: any;
  inspectionId: string;
  item: any;
  file: File | Blob;
  currentUser?: any;
}): Promise<any> {
  logFunctionCall('firestorePhotoStorage.savePhotoToImprovementAction', { inspectionId });

  // 1. Firebase Auth 준비 및 자동 로그인 보장
  await ensureFirebaseAuth();

  // 2. 고압축 수행
  const compressed = await compressImageFileForFirestore(file);
  const compressedDataUrl = compressed.dataUrl;

  const itemId =
    item.id ||
    item.itemId ||
    item.questionId ||
    item.checklistItemId ||
    String(item.no || item.displayNo || '');

  const actionId = `IMP_${inspectionId}_${itemId}`;
  const actionRef = doc(db, 'improvement_actions', actionId);

  // 3. 업로드 직전 세부정보 로깅
  const collectionPath = `improvement_actions/${actionId}`;
  console.log('[PHOTO_UPLOAD_ATTEMPT]', {
    inspectionId,
    itemId,
    actionId,
    collectionPath,
    currentUser,
    firebaseAuthUser: auth?.currentUser
      ? {
          uid: auth.currentUser.uid,
          email: auth.currentUser.email,
          isAnonymous: auth.currentUser.isAnonymous,
        }
      : null,
  });

  let existing: any = {};
  try {
    const snap = await getDoc(actionRef);
    existing = snap.exists() ? snap.data() : {};
  } catch (readErr) {
    console.warn('[ACTION_READ_WARN] Could not read existing action. Proceeding anyway.', readErr);
  }

  const existingPhotos = Array.isArray(existing.inspectionPhotos)
    ? existing.inspectionPhotos
    : existing.inspectionPhoto
      ? [existing.inspectionPhoto]
      : [];

  const imageHash = await createImageFingerprint(compressedDataUrl);

  const isDuplicate = existingPhotos.some((src: any) =>
    typeof src === 'string' &&
    (src.slice(0, 300) === compressedDataUrl.slice(0, 300) || src.includes(imageHash))
  );

  if (isDuplicate) {
    console.warn('[DUPLICATE_ACTION_PHOTO_SKIPPED]', {
      actionId,
      itemId
    });

    return {
      id: actionId,
      photoId: imageHash,
      alreadyExists: true,
      actionId,
      inspectionPhoto: existing.inspectionPhoto || compressedDataUrl,
      inspectionPhotos: existingPhotos,
      dataUrl: compressedDataUrl,
      imageHash,
      sizeBytes: compressed.sizeBytes,
      createdAt: new Date().toISOString()
    };
  }

  const nextPhotos = [...existingPhotos, compressedDataUrl];
  const photoDoc = {
    ...existing,
    id: actionId,
    inspectionId,
    itemId,
    checklistItemId: item.checklistItemId || item.id || itemId,
    questionId: item.questionId || item.id || itemId,
    displayNo: item.displayNo || item.no || '',
    category: item.category || item.largeCategory || item.majorCategory || '',
    subCategory: item.subCategory || item.middleCategory || '',
    evaluationItem: item.evaluationItem || item.question || item.title || '',
    issueText: item.comment || item.opinion || item.issueText || '',
    actionRequiredText:
      item.actionRequired ||
      item.improvementRequirement ||
      item.improvementAction ||
      item.correctiveAction ||
      '',
    inspectionPhoto: nextPhotos[0],
    inspectionPhotos: nextPhotos,
    photoUpdatedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updatedBy: currentUser?.email || currentUser?.id || ''
  };

  try {
    await setDoc(actionRef, photoDoc, { merge: true });
    logEvent('FIREBASE_PHOTO_UPLOAD_SUCCESS', `Successfully saved photo to improvement action ${actionId}`);
    return {
      id: actionId,
      photoId: imageHash,
      alreadyExists: false,
      actionId,
      inspectionPhoto: nextPhotos[0],
      inspectionPhotos: nextPhotos,
      dataUrl: compressedDataUrl,
      imageHash,
      sizeBytes: compressed.sizeBytes,
      createdAt: new Date().toISOString(),
      localOnly: false,
      syncStatus: 'synced'
    };
  } catch (error: any) {
    console.error('[PHOTO_UPLOAD_FAILED]', {
      inspectionId,
      itemId,
      actionId,
      collectionPath,
      errorCode: error?.code,
      errorMessage: error?.message,
      currentUser,
      firebaseAuthUser: auth?.currentUser,
    });

    if (
      error?.message?.includes('permission') || 
      error?.message?.includes('insufficient') || 
      error?.code === 'permission-denied'
    ) {
      console.error('[FIRESTORE_PERMISSION_DENIED]', error);
      const customErr: any = new Error('사진은 이 PC에 임시 저장되었습니다. 클라우드 저장 권한이 설정되면 다른 PC에서도 확인할 수 있습니다.');
      customErr.code = 'permission-denied';
      customErr.originalError = error;
      customErr.photoDoc = {
        id: actionId,
        photoId: imageHash,
        inspectionId,
        itemId,
        caption: item.evaluationItem || item.question || '',
        dataUrl: compressed.dataUrl,
        imageData: compressed.dataUrl,
        src: compressed.dataUrl,
        sizeBytes: compressed.sizeBytes,
        provider: 'local',
        localOnly: true,
        syncStatus: 'failed',
        errorCode: error?.code || 'permission-denied',
        errorMessage: error?.message || 'Permission denied',
        imageHash,
        createdAt: new Date().toISOString()
      };
      throw customErr;
    }
    throw error;
  }
}

