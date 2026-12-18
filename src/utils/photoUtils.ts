/**
 * @file photoUtils.ts
 * @description 점검기록(checklist items) 및 개선조치(corrective actions) 사진 데이터를 안전하게 정제, 역추적, 병합 및 중복제거 처리하는 전역 사진 통합 관리 유틸리티입니다.
 */

import { collection, getDocs, query, where, doc, getDoc, Firestore } from 'firebase/firestore';
import { logFunctionCall, logEvent } from './logger';
import { pdfAttachmentUrl } from './evidenceAttachments';
import { loadFullRecordFromIndexedDB, saveFullRecordToIndexedDB } from './inspectionDraftStorage';
import { loadInspectionPhotosFromFirestore } from './firestorePhotoStorage';
import { getSavedActions, normalizeUserScope } from './improvementSync';
import { analyzeInspectionDetailAvailability, resolveCanonicalInspectionItems } from './inspectionScoring';
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';

// 개선조치 15분 TTL 메모리 캐시 및 inFlight 디둡 레지스트리
const CORRECTIVE_ACTIONS_CACHE_TTL = 15 * 60 * 1000;
const correctiveActionsCache = new Map<string, { data: any[]; timestamp: number }>();
const correctiveActionsInFlightPromises = new Map<string, Promise<any[]>>();

/**
 * 개선조치 캐시 무효화 (특정 inspectionId 또는 전체)
 */
export function invalidateCorrectiveActionsCache(inspectionId?: string): void {
  if (inspectionId) {
    correctiveActionsCache.delete(inspectionId);
    console.log(`[CORRECTIVE_CACHE] Invalidated corrective actions cache for: ${inspectionId}`);
  } else {
    correctiveActionsCache.clear();
    console.log('[CORRECTIVE_CACHE] Cleared all corrective actions cache');
  }
}

/**
 * @function debugPhotoSource
 * @description 점검 도판 및 보고서 화면 등에서 렌더링 직전 이미지 객체의 원본 소스와 필드 분석용 로그를 Warn 레벨로 정밀 기록합니다.
 * @param {string} context 호출 위치/화면 식별자
 * @param {any} photo 대상 사진 데이터 객체
 * @param {string} src 최종 도출된 미디어 소스 문자열
 */
export function debugPhotoSource(context: string, photo: any, src: string) {
  logFunctionCall('photoUtils.debugPhotoSource', { context });
  console.warn('[PHOTO_DEBUG]', {
    context,
    photoId: photo?.photoId || photo?.id,
    itemId: photo?.itemId,
    provider: photo?.provider,
    fileIdSuffix: photo?.driveFileId ? String(photo.driveFileId).slice(-6) : '',
    hasSrc: !!src,
    srcStart: typeof src === 'string' ? (src.includes('pdfToken=') ? '[PDF attachment]' : src.slice(0, 80)) : '',
    hasDataUrl: !!photo?.dataUrl,
    hasUrl: !!photo?.url,
    hasSrcField: !!photo?.src,
    hasDownloadURL: !!(photo?.downloadURL || photo?.downloadUrl),
    hasRemoteUrl: !!(photo?.remoteUrl || photo?.remoteURL),
    hasWebContentLink: !!photo?.webContentLink,
    hasImageData: !!photo?.imageData,
    keys: photo && typeof photo === 'object' ? Object.keys(photo) : [],
  });
}

export function hasUsablePhotoSource(photo: unknown): boolean {
  if (typeof photo === 'string') {
    return photo.trim() !== '';
  }

  if (!photo || typeof photo !== 'object') {
    return false;
  }

  const record = photo as Record<string, unknown>;

  return [
    record.driveFileId,
    record.proxyUrl,
    record.downloadURL,
    record.downloadUrl,
    record.remoteUrl,
    record.remoteURL,
    record.thumbnailURL,
    record.thumbnailLink,
    record.imageData,
    record.base64,
    record.dataUrl,
    record.dataURL,
    record.src,
    record.url,
    record.URL,
    record.imageUrl,
    record.imageURL,
    record.photoUrl,
    record.photoURL,
    record.fileUrl,
    record.fileURL,
    record.webContentLink,
    record.webViewLink,
  ].some(
    (value) =>
      typeof value === 'string' &&
      value.trim() !== '' &&
      value.trim() !== 'undefined' &&
      value.trim() !== 'null'
  );
}

/**
 * @function getPhotoDisplaySrcCandidates
 * @description 단일 사진 데이터 객체 또는 URL 문자열로부터 가용 가능한 모든 이미지 소스 후보(dataUrl, downloadURL, driveFileId 프록시, thumbnail 등)를 우선순위에 따라 정렬된 배열로 추출합니다.
 * @param {any} photo 데이터 객체 또는 URL 문자열
 * @returns {string[]} 우선순위별 유효 주소 후보 배열
 */
export function getPhotoDisplaySrcCandidates(photo: any): string[] {
  if (!photo) return [];

  // Signed PDF URLs must survive normalization before legacy image candidates.
  const pdfUrl = pdfAttachmentUrl(photo);
  if (pdfUrl) return [pdfUrl];

  const candidates: string[] = [];

  const processValue = (val: any) => {
    if (!val) return;

    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return;

      if (trimmed.startsWith('data:image/')) {
        candidates.push(trimmed);
        return;
      }

      if (
        trimmed.startsWith('http://') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('blob:') ||
        trimmed.startsWith('/api/')
      ) {
        candidates.push(trimmed);
        return;
      }

      if (/^[A-Za-z0-9+/=]+$/.test(trimmed) && trimmed.length > 100) {
        candidates.push(`data:image/jpeg;base64,${trimmed}`);
        return;
      }

      candidates.push(trimmed);
      return;
    }

    if (typeof val === 'object') {
      // 1. Local Base64 / dataUrl (가장 빠르고 확실)
      if (val.dataUrl) processValue(val.dataUrl);
      if (val.dataURL) processValue(val.dataURL);
      if (val.imageData) processValue(val.imageData);
      if (val.base64) processValue(val.base64);

      // 2. Pre-configured proxyUrl
      if (val.proxyUrl) processValue(val.proxyUrl);

      // 3. Google Drive fileId proxy
      if (val.driveFileId) {
        const cleanFileId = String(val.driveFileId).trim();
        if (cleanFileId && cleanFileId !== 'undefined' && cleanFileId !== 'null') {
          processValue(`/api/google-drive/photo?fileId=${encodeURIComponent(cleanFileId)}`);
        }
      }

      // 4. Direct download URL
      if (val.downloadURL) processValue(val.downloadURL);
      if (val.downloadUrl) processValue(val.downloadUrl);

      // 5. Remote URL
      if (val.remoteUrl) processValue(val.remoteUrl);
      if (val.remoteURL) processValue(val.remoteURL);

      // 6. Thumbnail links
      if (val.thumbnailURL) processValue(val.thumbnailURL);
      if (val.thumbnailLink) processValue(val.thumbnailLink);

      // 7. Web content link
      if (val.webContentLink) processValue(val.webContentLink);

      // 8. General fields
      if (val.url) processValue(val.url);
      if (val.URL) processValue(val.URL);
      if (val.src) processValue(val.src);
      if (val.imageUrl) processValue(val.imageUrl);
      if (val.imageURL) processValue(val.imageURL);
      if (val.photoUrl) processValue(val.photoUrl);
      if (val.photoURL) processValue(val.photoURL);
      if (val.fileUrl) processValue(val.fileUrl);
      if (val.fileURL) processValue(val.fileURL);
    }
  };

  if (Array.isArray(photo)) {
    for (const item of photo) {
      processValue(item);
    }
  } else {
    processValue(photo);
  }

  // 중복 제거 및 구글 드라이브 HTML 뷰어 페이지 제외
  const unique = Array.from(new Set(candidates)).filter(url => {
    if (!url) return false;
    if (url.includes('drive.google.com/file/d/') && url.includes('/view')) return false;
    return true;
  });

  return unique;
}

/**
 * @function getPhotoDisplaySrc
 * @description 후보 리스트 중 첫 번째 최우선 주소를 반환합니다.
 * @param {any} photo 원형 사진 데이터 객체
 * @returns {string} 가용 불가능 시 공백, 성공 시 최적 유효 주소
 */
export function getPhotoDisplaySrc(photo: any): string {
  const candidates = getPhotoDisplaySrcCandidates(photo);
  return candidates[0] || '';
}

export function actionInspectionPhotosToRiskPhotos(action: any): any[] {
  if (!action) return [];
  const photos = Array.isArray(action.inspectionPhotos)
    ? action.inspectionPhotos
    : action.inspectionPhoto
      ? [action.inspectionPhoto]
      : [];

  return photos
    .filter((src: any) => typeof src === 'string' && src.trim())
    .map((src: string, index: number) => ({
      photoId: `${action.id || action.itemId}_inspection_${index}`,
      imageData: src,
      dataUrl: src,
      src,
      caption: action.evaluationItem || action.itemTitle || '점검 당시 현장사진',
      uploadedAt: action.photoUpdatedAt || action.updatedAt || '',
      provider: 'improvement_actions',
      sourceField: 'inspectionPhotos'
    }));
}

/**
 * @function getPhotoUniqueKey
 * @description 사진 간 중복을 판정하기 위해 유일 키 값을 추정합니다.
 * @param {any} photo 대상 사진 객체
 * @returns {string} 고유 식별키
 */
export function getPhotoUniqueKey(photo: any): string {
  if (typeof photo === 'string') {
    return photo.slice(0, 120);
  }
  return (
    photo?.photoId ||
    photo?.id ||
    photo?.storagePath ||
    photo?.downloadURL ||
    photo?.remoteUrl ||
    photo?.webContentLink ||
    photo?.url ||
    photo?.src ||
    photo?.dataUrl?.slice?.(0, 120) ||
    photo?.imageData?.slice?.(0, 120) ||
    `${photo?.itemId || 'unknown'}_${photo?.caption || ''}_${photo?.createdAt || ''}`
  );
}

/**
 * @function createImageFingerprint
 * @description 이미지 dataUrl 콘텐츠로부터 SHA-256 해시 핑거프린트를 생성하여 고유성 비교 기준으로 사용합니다.
 * @param {string} dataUrl - 이미지의 base64 dataUrl 문자열
 * @returns {Promise<string>} 생성된 SHA-256 해시 문자열
 */
export async function createImageFingerprint(dataUrl: string): Promise<string> {
  logFunctionCall('photoUtils.createImageFingerprint');
  if (!dataUrl) return '';
  try {
    const buffer = new TextEncoder().encode(dataUrl.slice(0, 5000));
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  } catch (err) {
    console.warn('[FINGERPRINT_FAIL] Failed to compute crypto digest, fallback to length-slice hash', err);
    return `hash_fb_${dataUrl.length}_${dataUrl.slice(0, 50)}`;
  }
}

/**
 * @function getChecklistPhotoDedupeKey
 * @description 사진 객체의 실제 이미지 내용(Base64 데이터 또는 URL), 고유 ID, 해시값 등을 복합적으로 분석하여 
 *              서로 다른 데이터 소스(직접 업로드, 개선조치, Firestore)에서 넘어온 동일 이미지를 
 *              완벽하게 동일하게 매핑할 수 있는 유니크한 키를 생성합니다.
 * @param {any} photo - 대상 사진 객체
 * @returns {string} 사진을 구분할 고유 중복 제거 키
 */
export function getChecklistPhotoDedupeKey(photo: any): string {
  logFunctionCall('photoUtils.getChecklistPhotoDedupeKey', { id: photo?.photoId || photo?.id });
  if (!photo) return '';

  // 1. Google Drive 파일 ID 기준 (가장 확실함)
  if (photo.driveFileId && typeof photo.driveFileId === 'string') {
    return `gdrive_${photo.driveFileId}`;
  }

  // 2. 이미지 원천 해시가 제공되는 경우 사용
  if (photo.imageHash && typeof photo.imageHash === 'string') {
    return `hash_${photo.imageHash}`;
  }

  // 3. 파일명과 파일 크기 쌍 기준
  if (photo.fileName && photo.sizeBytes) {
    return `file_${photo.fileName}_${photo.sizeBytes}`;
  }

  // 4. 화면 표시 주소(URL 또는 Base64) 추출
  const src = getPhotoDisplaySrc(photo);

  // 5. 실제 이미지 소스(src, downloadURL, remoteUrl, base64 등)가 있는 경우 내용 기반 키를 우선합니다.
  if (src) {
    if (src.startsWith('data:image/')) {
      const base64Data = src.includes(',') ? src.substring(src.indexOf(',') + 1) : src;
      return `base64_${base64Data.length}_${base64Data.slice(0, 200)}_${base64Data.slice(-200)}`;
    }

    if (src.startsWith('http://') || src.startsWith('https://')) {
      return `url_${src}`;
    }

    if (src.startsWith('blob:')) {
      return `blob_${src}`;
    }

    return `src_${src.length}_${src.slice(0, 200)}_${src.slice(-200)}`;
  }

  // 6. 이미지 소스가 없을 때만 photoId를 fallback으로 사용합니다.
  const photoId = photo.photoId || photo.id;
  if (photoId) {
    return `id_${photoId}`;
  }

  return `fallback_${photo.caption || ''}_${photo.uploadedAt || ''}`;
}

/**
 * @function dedupeChecklistPhotos
 * @description getChecklistPhotoDedupeKey 기반의 고성능 중복 제거를 적용하여, 
 *              서로 다른 가용 필드나 소스로부터 흘러들어온 동일 사진들을 완벽하게 병합/소거합니다.
 * @param {any[]} photos - 원본 사진 객체 배열
 * @returns {any[]} 중복이 완전히 제거되고 정돈된 고유 사진 객체 배열
 */
export function dedupeChecklistPhotos(photos: any[]): any[] {
  logFunctionCall('photoUtils.dedupeChecklistPhotos', { count: photos?.length });
  if (!photos || !Array.isArray(photos)) return [];

  const seenKeys = new Set<string>();
  const uniquePhotos: any[] = [];

  for (const photo of photos) {
    if (!photo) continue;
    const key = getChecklistPhotoDedupeKey(photo);
    if (!key) continue;

    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      uniquePhotos.push(photo);
    } else {
      // 이미 중복 등록된 동일 컨텐츠 사진이 있을 경우, 더 명확한/오리지널 photoId를 지닌 객체로 치환
      const existingIndex = uniquePhotos.findIndex(p => getChecklistPhotoDedupeKey(p) === key);
      if (existingIndex !== -1) {
        const existing = uniquePhotos[existingIndex];
        const currentId = existing.photoId || existing.id;
        const newId = photo.photoId || photo.id;

        const isCurrentSynthesized = typeof currentId === 'string' && (
          currentId.startsWith('inspectionPhotos_') ||
          currentId.startsWith('ACTION_PHOTO_') ||
          currentId.includes('_inspection_')
        );
        const isNewSynthesized = typeof newId === 'string' && (
          newId.startsWith('inspectionPhotos_') ||
          newId.startsWith('ACTION_PHOTO_') ||
          newId.includes('_inspection_')
        );

        if (isCurrentSynthesized && !isNewSynthesized && newId) {
          uniquePhotos[existingIndex] = photo;
        }
      }
    }
  }

  return uniquePhotos;
}

/**
 * @function dedupePhotosByContent
 * @description 이미 중복 저장된 사진들을 화면 표시 단계 및 마스터 동기화 단계에서 안전하게 중복 제거합니다.
 * @param {any[]} photos - 원본 사진 객체 배열
 * @returns {any[]} 중복이 완벽하게 필터링된 고유 사진 객체 배열
 */
export function dedupePhotosByContent(photos: any[]): any[] {
  logFunctionCall('photoUtils.dedupePhotosByContent', { count: photos?.length });
  return dedupeChecklistPhotos(photos);
}

/**
 * @function dedupePhotos
 * @description 고유 식별 키를 기반으로 리스트 내의 사진이 중복 렌더링되지 않도록 제거하며, 동일 키가 복수 존재할 시 가용 소스 우선 순위가 앞선 인스턴스를 병합 채택합니다.
 * @param {any[]} photos 원본 사진 배열
 * @returns {any[]} 중복이 걸러진 사진 리스트
 */
export function dedupePhotos(photos: any[]): any[] {
  logFunctionCall('photoUtils.dedupePhotos', { count: photos?.length });
  return dedupeChecklistPhotos(photos);
}

/**
 * @function collectPhotosFromAnySource
 * @description 단일 객체 내의 복수의 1차/2차 사진 필드 후보(단수/복수 어레이 무관)들을 남김 없이 파싱하여 통합 사진배열로 응집시킵니다.
 * @param {any} source 점검 아이템 또는 개선조치 액션 레코드
 * @returns {any[]} 파싱 정제 완료된 표준 사진 목록
 */
export function collectPhotosFromAnySource(source: any): any[] {
  logFunctionCall('photoUtils.collectPhotosFromAnySource');
  if (!source) return [];

  const photoFields = [
    'photos',
    'inspectionPhotos',
    'beforePhotos',
    'afterPhotos',
    'evidencePhotos',
    'fieldPhotos',
    'completionPhotos',
    'actionPhotos',
    'reportPhotos',
    'photoGallery',
    'attachments',
    'images',
    'beforeImages',
    'afterImages',
    'riskControlPhotos',
  ];

  const result: any[] = [];

  for (const field of photoFields) {
    const value = source[field];

    if (Array.isArray(value)) {
      value.forEach((photo, index) => {
        if (typeof photo === 'string' && photo.trim()) {
          result.push({
            id: `${field}_${index}`,
            photoId: `${field}_${index}`,
            dataUrl: photo,
            imageData: photo,
            src: photo,
            sourceField: field,
          });
        } else if (photo && typeof photo === 'object') {
          result.push({
            ...photo,
            id: photo.id || photo.photoId || `${field}_${index}`,
            photoId: photo.photoId || photo.id || `${field}_${index}`,
            sourceField: field,
          });
        }
      });
    } else if (value && typeof value === 'object') {
      result.push(value);
    } else if (typeof value === 'string' && value.trim()) {
      result.push({
        id: `${field}_0`,
        photoId: `${field}_0`,
        dataUrl: value,
        imageData: value,
        src: value,
        sourceField: field,
      });
    }
  }

  // 단일 이미지 필드도 수집
  const singleFields = [
    'photo',
    'inspectionPhoto',
    'image',
    'imageUrl',
    'imageURL',
    'photoUrl',
    'photoURL',
    'beforeImage',
    'beforeImageUrl',
    'beforeImageData',
    'src',
    'url',
    'dataUrl',
    'dataURL',
    'imageData',
    'base64',
  ];

  for (const field of singleFields) {
    const value = source[field];

    if (typeof value === 'string' && value.trim()) {
      result.push({
        id: `${field}_0`,
        photoId: `${field}_0`,
        dataUrl: value,
        imageData: value,
        src: value,
        sourceField: field,
      });
    }
  }

  return dedupePhotos(result);
}

/**
 * @function getItemMatchKeys
 * @description 점검 문항이 지닌 다양한 ID/넘버 필드를 문자열 배열 형태로 통합 획득하여 비교 대조군으로 공급합니다.
 * @param {any} item 대상 점검 문항 객체
 * @returns {string[]} 일치 비교 가능한 키 문자열 리스트
 */
export function getItemMatchKeys(item: any): string[] {
  logFunctionCall('photoUtils.getItemMatchKeys');
  return [
    item?.id,
    item?.itemId,
    item?.questionId,
    item?.checklistItemId,
    item?.sourceItemId,
    item?.no,
    item?.displayNo,
    item?.originalNo,
    item?.question,
    item?.title,
    item?.evaluationItem,
  ]
    .filter(v => v !== undefined && v !== null && String(v).trim())
    .map(v => String(v).trim());
}

/**
 * @function getPhotoItemMatchKeys
 * @description 사진/개선조치 레코드가 기재하고 있는 문항 연동성 ID/넘버 필드군을 대조용 문자열로 수집합니다.
 * @param {any} photo 대상 사진 또는 개선요청 데이터
 * @returns {string[]} 일치 비교 가능한 키 문자열 리스트
 */
export function getPhotoItemMatchKeys(photo: any): string[] {
  logFunctionCall('photoUtils.getPhotoItemMatchKeys');
  return [
    photo?.itemId,
    photo?.questionId,
    photo?.checklistItemId,
    photo?.sourceItemId,
    photo?.inspectionItemId,
    photo?.no,
    photo?.displayNo,
    photo?.originalNo,
    photo?.question,
    photo?.itemTitle,
    photo?.evaluationItem,
  ]
    .filter(v => v !== undefined && v !== null && String(v).trim())
    .map(v => String(v).trim());
}

export function getStableChecklistItemId(item: any, index?: number): string {
  if (!item) return '';
  return String(
    item.itemId ||
    item.checklistItemId ||
    item.originalItemId ||
    item.id ||
    item.questionId ||
    item.templateItemId ||
    `item_${item.no || item.displayNo || (index !== undefined ? index + 1 : 'unknown')}`
  ).replace(/[\/.#$[\]]/g, '_');
}

export function isPhotoLinkedToItem(photo: any, item: any, itemIndex?: number): boolean {
  if (!photo || !item) return false;
  
  // Extract all possible IDs for this item to avoid mismatching due to slightly different ID fields
  const itemIdCandidates = [
    item.id,
    item.itemId,
    item.checklistItemId,
    item.originalItemId,
    item.questionId,
    item.templateItemId,
  ].filter(Boolean).map(String).map(s => s.replace(/[\/.#$[\]]/g, '_'));

  const stableItemId = getStableChecklistItemId(item, itemIndex);
  if (stableItemId) {
    itemIdCandidates.push(stableItemId);
  }

  const photoItemIds = [
    photo.itemId,
    photo.checklistItemId,
    photo.originalItemId,
    photo.linkedItemId,
    photo.questionId,
    photo.templateItemId,
  ].filter(Boolean).map(String).map(s => s.replace(/[\/.#$[\]]/g, '_'));

  // If there's an overlap between photoItemIds and itemIdCandidates, they are linked!
  const hasOverlap = photoItemIds.some(pId => itemIdCandidates.includes(pId));
  if (hasOverlap) {
    return true;
  }

  // Backwards/local compatibility check: if photoId or id starts with any item candidate ID
  const pId = photo.photoId || photo.id;
  if (typeof pId === 'string') {
    const cleanPid = pId.replace(/[\/.#$[\]]/g, '_');
    for (const itemCandidate of itemIdCandidates) {
      if (cleanPid.startsWith(`${itemCandidate}_`)) {
        return true;
      }
    }
  }

  return false;
}

export function hasAnyPhotoItemId(photo: any): boolean {
  if (!photo) return false;
  const hasDirectId = !!(
    photo.itemId ||
    photo.checklistItemId ||
    photo.originalItemId ||
    photo.linkedItemId ||
    photo.questionId ||
    photo.templateItemId
  );
  if (hasDirectId) return true;

  const pId = photo.photoId || photo.id;
  if (typeof pId === 'string' && pId.includes('_')) {
    return true;
  }
  return false;
}

export function isDeletedPhotoForItem(photo: any, item: any, record: any): boolean {
  if (!photo || !item || !record) return false;
  const itemId = getStableChecklistItemId(item);
  let photoKey = '';
  try {
    photoKey = getChecklistPhotoDedupeKey(photo);
  } catch (e) {
    photoKey = photo.photoId || photo.id || '';
  }

  const deletedPhotoKeys = Array.isArray(record.deletedPhotoKeys) ? record.deletedPhotoKeys : [];
  if (photoKey && deletedPhotoKeys.includes(photoKey)) return true;
  const pId = photo.photoId || photo.id;
  if (pId && deletedPhotoKeys.includes(pId)) return true;

  const links = Array.isArray(record.deletedPhotoItemLinks) ? record.deletedPhotoItemLinks : [];
  return links.some((link: any) => {
    return link.itemId === itemId && (link.photoKey === photoKey || link.photoKey === pId);
  });
}

export function normalizeItemPhotoLinksAfterLoad(record: any): any {
  logFunctionCall('photoUtils.normalizeItemPhotoLinksAfterLoad', { id: record?.id });
  if (!record) return record;

  const items = Array.isArray(record.items) ? record.items : [];
  const unlinkedPhotos: any[] = Array.isArray(record.unlinkedPhotos) ? record.unlinkedPhotos : [];

  const updatedItems = items.map((item: any, index: number) => {
    const stableItemId = getStableChecklistItemId(item, index);

    // Collect all possible raw photos attached to this item
    const rawPhotos = [
      ...(Array.isArray(item.riskControlPhotos) ? item.riskControlPhotos : []),
      ...(Array.isArray(item.photos) ? item.photos : []),
      ...(Array.isArray(item.beforePhotos) ? item.beforePhotos : []),
      ...(Array.isArray(item.inspectionPhotos) ? item.inspectionPhotos : []),
      ...(Array.isArray(item.evidencePhotos) ? item.evidencePhotos : []),
      ...(Array.isArray(item.attachments) ? item.attachments : []),
    ];

    // Ensure every photo attached to this item has a valid photo object and item ID stamp
    const preparedPhotos = rawPhotos.map((photo: any, pIdx: number) => {
      if (!photo) return null;
      if (typeof photo === 'string') {
        const srcVal = photo.trim();
        if (!srcVal) return null;
        return {
          photoId: `${stableItemId}_p_${pIdx}_${Date.now()}`,
          id: `${stableItemId}_p_${pIdx}_${Date.now()}`,
          itemId: stableItemId,
          checklistItemId: stableItemId,
          originalItemId: stableItemId,
          linkedItemId: stableItemId,
          dataUrl: srcVal,
          imageData: srcVal,
          src: srcVal,
          url: srcVal,
          sourceField: 'riskControlPhotos'
        };
      } else if (typeof photo === 'object') {
        const srcVal = getPhotoDisplaySrc(photo);
        if (!srcVal && !photo.driveFileId && !photo.photoId && !photo.id) return null;
        return {
          ...photo,
          photoId: photo.photoId || photo.id || `${stableItemId}_p_${pIdx}_${Date.now()}`,
          id: photo.id || photo.photoId || `${stableItemId}_p_${pIdx}_${Date.now()}`,
          itemId: photo.itemId || stableItemId,
          checklistItemId: photo.checklistItemId || stableItemId,
          originalItemId: photo.originalItemId || stableItemId,
          linkedItemId: photo.linkedItemId || stableItemId,
          dataUrl: photo.dataUrl || srcVal,
          imageData: photo.imageData || srcVal,
          src: photo.src || srcVal,
          url: photo.url || srcVal,
          sourceField: 'riskControlPhotos'
        };
      }
      return null;
    }).filter(Boolean);

    const dedupedRaw = dedupeChecklistPhotos(preparedPhotos);
    const cleanedPhotos = dedupedRaw.filter(photo => !isDeletedPhotoForItem(photo, item, record));

    return {
      ...item,
      itemId: stableItemId,
      checklistItemId: stableItemId,
      originalItemId: stableItemId,
      riskControlPhotos: cleanedPhotos,
      photos: cleanedPhotos.map(p => p.imageData || p.src || getPhotoDisplaySrc(p)),
      beforePhotos: [],
      inspectionPhotos: []
    };
  });

  return {
    ...record,
    items: updatedItems,
    unlinkedPhotos: dedupeChecklistPhotos([...unlinkedPhotos])
  };
}

export function normalizeItemPhotoLinksBeforeSave(record: any): any {
  logFunctionCall('photoUtils.normalizeItemPhotoLinksBeforeSave', { id: record?.id });
  if (!record) return record;

  const items = Array.isArray(record.items) ? record.items : [];
  const unlinkedPhotos: any[] = Array.isArray(record.unlinkedPhotos) ? record.unlinkedPhotos : [];

  const updatedItems = items.map((item: any, index: number) => {
    const stableItemId = getStableChecklistItemId(item, index);

    const rawPhotos = [
      ...(Array.isArray(item.riskControlPhotos) ? item.riskControlPhotos : []),
      ...(Array.isArray(item.photos) ? item.photos : []),
      ...(Array.isArray(item.beforePhotos) ? item.beforePhotos : []),
      ...(Array.isArray(item.inspectionPhotos) ? item.inspectionPhotos : []),
      ...(Array.isArray(item.evidencePhotos) ? item.evidencePhotos : []),
      ...(Array.isArray(item.attachments) ? item.attachments : []),
    ];

    const preparedPhotos = rawPhotos.map((photo: any, pIdx: number) => {
      if (!photo) return null;
      if (typeof photo === 'string') {
        const srcVal = photo.trim();
        if (!srcVal) return null;
        return {
          photoId: `${stableItemId}_p_${pIdx}_${Date.now()}`,
          id: `${stableItemId}_p_${pIdx}_${Date.now()}`,
          itemId: stableItemId,
          checklistItemId: stableItemId,
          originalItemId: stableItemId,
          linkedItemId: stableItemId,
          dataUrl: srcVal,
          imageData: srcVal,
          src: srcVal,
          url: srcVal,
          sourceField: 'riskControlPhotos'
        };
      } else if (typeof photo === 'object') {
        const srcVal = getPhotoDisplaySrc(photo);
        if (!srcVal && !photo.driveFileId && !photo.photoId && !photo.id) return null;
        return {
          ...photo,
          photoId: photo.photoId || photo.id || `${stableItemId}_p_${pIdx}_${Date.now()}`,
          id: photo.id || photo.photoId || `${stableItemId}_p_${pIdx}_${Date.now()}`,
          itemId: photo.itemId || stableItemId,
          checklistItemId: photo.checklistItemId || stableItemId,
          originalItemId: photo.originalItemId || stableItemId,
          linkedItemId: photo.linkedItemId || stableItemId,
          dataUrl: photo.dataUrl || srcVal,
          imageData: photo.imageData || srcVal,
          src: photo.src || srcVal,
          url: photo.url || srcVal,
          sourceField: 'riskControlPhotos'
        };
      }
      return null;
    }).filter(Boolean);

    const dedupedRaw = dedupeChecklistPhotos(preparedPhotos);
    const cleanedPhotos = dedupedRaw.filter(photo => !isDeletedPhotoForItem(photo, item, record));

    return {
      ...item,
      itemId: stableItemId,
      checklistItemId: stableItemId,
      originalItemId: stableItemId,
      riskControlPhotos: cleanedPhotos,
      photos: cleanedPhotos.map(p => p.imageData || p.src || getPhotoDisplaySrc(p)),
      beforePhotos: [],
      inspectionPhotos: []
    };
  });

  const updatedAnswers = { ...(record.answers || {}) };
  for (const key of Object.keys(updatedAnswers)) {
    const ans = updatedAnswers[key];
    if (ans && Array.isArray(ans.riskControlPhotos)) {
      ans.riskControlPhotos = dedupeChecklistPhotos(
        ans.riskControlPhotos.filter((p: any) => {
          if (p.driveFileId) {
            p.itemId = p.itemId || key;
            p.checklistItemId = p.checklistItemId || key;
            p.originalItemId = p.originalItemId || key;
            p.linkedItemId = p.linkedItemId || key;
            p.provider = p.provider || 'google_drive';
            p.photoType = p.photoType || 'inspection_risk_control';
            p.proxyUrl = p.proxyUrl || `/api/google-drive/photo?fileId=${encodeURIComponent(p.driveFileId)}`;
            return true;
          }
          if (hasAnyPhotoItemId(p)) {
            const photoItemIds = [
              p.itemId,
              p.checklistItemId,
              p.originalItemId,
              p.linkedItemId,
              p.questionId,
              p.templateItemId,
            ].filter(Boolean).map(String).map(s => s.replace(/[\/.#$[\]]/g, '_'));

            if (photoItemIds.includes(key)) {
              p.itemId = key;
              p.checklistItemId = key;
              p.originalItemId = key;
              return true;
            }
            const pId = p.photoId || p.id;
            if (typeof pId === 'string' && pId.startsWith(`${key}_`)) {
              p.itemId = key;
              p.checklistItemId = key;
              p.originalItemId = key;
              return true;
            }
          }
          return false;
        }).map((p: any) => ({
          ...p,
          itemId: key,
          checklistItemId: key,
          originalItemId: key,
          linkedItemId: key,
          sourceField: 'riskControlPhotos'
        }))
      );
    }
  }

  let recordPhotos = Array.isArray(record.photos) ? record.photos : [];
  recordPhotos = dedupeChecklistPhotos(
    recordPhotos.filter((p: any) => hasAnyPhotoItemId(p))
  );

  return {
    ...record,
    items: updatedItems,
    answers: updatedAnswers,
    photos: recordPhotos,
    unlinkedPhotos: dedupeChecklistPhotos([...unlinkedPhotos])
  };
}

export function mergePhotosIntoInspectionItems({
  inspection,
  remotePhotos = [],
  correctiveActions = [],
}: {
  inspection: any;
  remotePhotos?: any[];
  correctiveActions?: any[];
}) {
  logFunctionCall('photoUtils.mergePhotosIntoInspectionItems', {
    inspectionId: inspection?.id,
    remoteCount: remotePhotos?.length,
    actionsCount: correctiveActions?.length,
  });

  if (!inspection) return inspection;

  const items = Array.isArray(inspection.items) ? inspection.items : [];

  const updatedItems = items.map((item: any, itemIndex: number) => {
    const stableItemId = getStableChecklistItemId(item, itemIndex);

    const isNotDeleted = (p: any): boolean => {
      return !isDeletedPhotoForItem(p, item, inspection);
    };

    // 1. 점검 항목에 직속된 사진 수집 후 삭제 필터링
    const itemPhotos = collectPhotosFromAnySource(item)
      .filter(p => isPhotoLinkedToItem(p, item, itemIndex))
      .filter(isNotDeleted);

    // 2. ID 교차 매칭을 통한 Firestore 원격 사진 매핑 수집 후 삭제 필터링 (개선조치 사진 절대 차단)
    const remotePhotosForItem = (remotePhotos || [])
      .filter((photo: any) => {
        return (
          photo.photoType === 'inspection_risk_control' ||
          photo.ownerType === 'inspection' ||
          (!photo.photoType && !photo.ownerType && !photo.actionId && !photo.improvementActionId)
        );
      })
      .filter((photo: any) => {
        return (
          photo.photoType !== 'improvement_completion' &&
          photo.ownerType !== 'improvement_action' &&
          !photo.actionId &&
          !photo.improvementActionId
        );
      })
      .filter((photo: any) => isPhotoLinkedToItem(photo, item, itemIndex))
      .filter(isNotDeleted);

    const mergedRiskControlPhotos = dedupeChecklistPhotos([
      ...(Array.isArray(item.riskControlPhotos) ? item.riskControlPhotos : []).filter(isNotDeleted),
      ...(Array.isArray(item.photos) ? item.photos : []).filter(isNotDeleted),
      ...(Array.isArray(item.beforePhotos) ? item.beforePhotos : []).filter(isNotDeleted),
      ...itemPhotos,
      ...remotePhotosForItem
    ]).filter(photo => isPhotoLinkedToItem(photo, item, itemIndex));

    // 디버그 로그 및 경고 출력 (Rule 13)
    const displayPhotos = mergedRiskControlPhotos.filter(photo => isPhotoLinkedToItem(photo, item, itemIndex));
    const skippedPhotos = (item.riskControlPhotos || []).filter((photo: any) => !isPhotoLinkedToItem(photo, item, itemIndex));

    console.log('[ITEM_PHOTO_LINK_DEBUG]', {
      itemNo: item.no,
      itemTitle: item.evaluationItem || item.question,
      stableItemId,
      rawRiskPhotoCount: item.riskControlPhotos?.length || 0,
      displayPhotoCount: displayPhotos.length,
      skippedPhotos: skippedPhotos.map((photo: any) => ({
        photoId: photo.photoId || photo.id,
        photoItemId: photo.itemId || photo.checklistItemId,
        caption: photo.caption,
        reason: 'itemId mismatch or missing',
      })),
    });

    if (item.riskControlPhotos?.length && displayPhotos.length === 0) {
      console.warn('[ITEM_PHOTOS_REMOVED_DUE_TO_LINK_MISMATCH]', {
        itemId: stableItemId,
        rawCount: item.riskControlPhotos.length,
      });
    }

    return {
      ...item,
      itemId: stableItemId,
      checklistItemId: stableItemId,
      originalItemId: stableItemId,
      riskControlPhotos: mergedRiskControlPhotos,
      photos: [],
      beforePhotos: [],
    };
  });

  return {
    ...inspection,
    items: updatedItems,
  };
}

/**
 * @function dedupeActionPhotos
 * @description 개선조치용 사진 고성능 중복 제거
 * @param {any[]} photos 원본 개선조치 사진 배열
 * @returns {any[]} 중복 제거된 개선조치 사진 배열
 */
export function dedupeActionPhotos(photos: any[]): any[] {
  logFunctionCall('photoUtils.dedupeActionPhotos', { count: photos?.length });
  return dedupeChecklistPhotos(photos);
}

/**
 * @function collectInspectionRiskPhotos
 * @description 현장점검 당시에 사용되는 사진 전용 수집기
 * @param {any} source 점검 기록 또는 문항 정보
 * @returns {any[]} 현장점검 사진 배열
 */
export function collectInspectionRiskPhotos(source: any): any[] {
  logFunctionCall('photoUtils.collectInspectionRiskPhotos');
  const raw = [
    ...(Array.isArray(source?.riskControlPhotos) ? source.riskControlPhotos : []),
  ];

  return dedupeChecklistPhotos(raw)
    .filter((photo: any) => {
      return (
        photo.photoType === 'inspection_risk_control' ||
        photo.ownerType === 'inspection' ||
        (!photo.photoType && !photo.ownerType && !photo.actionId && !photo.improvementActionId)
      );
    })
    .filter((photo: any) => {
      return (
        photo.photoType !== 'improvement_completion' &&
        photo.ownerType !== 'improvement_action' &&
        !photo.actionId &&
        !photo.improvementActionId
      );
    });
}

/**
 * @function collectImprovementCompletionPhotos
 * @description 개선조치 완료 처리에 사용되는 사진 전용 수집기
 * @param {any} action 개선조치 레코드
 * @returns {any[]} 개선조치 완료 사진 배열
 */
export function collectImprovementCompletionPhotos(action: any): any[] {
  logFunctionCall('photoUtils.collectImprovementCompletionPhotos');
  const raw = [
    ...(Array.isArray(action?.completionPhotos) ? action.completionPhotos : []),
  ];

  return dedupeActionPhotos(raw)
    .filter((photo: any) => {
      return (
        photo.photoType === 'improvement_completion' ||
        photo.ownerType === 'improvement_action' ||
        photo.actionId ||
        photo.improvementActionId
      );
    })
    .filter((photo: any) => {
      return (
        photo.photoType !== 'inspection_risk_control' &&
        photo.ownerType !== 'inspection'
      );
    });
}

export function getInspectionRiskPhotos(itemOrAnswer: any) {
  logFunctionCall('photoUtils.getInspectionRiskPhotos');
  const photos = itemOrAnswer?.riskControlPhotos || [];

  return photos.filter((photo: any) => {
    return (
      photo.ownerType === "inspection" ||
      photo.photoType === "inspection_risk_control" ||
      (!photo.photoType && !photo.actionId && !photo.improvementActionId)
    );
  }).filter((photo: any) => {
    return photo.photoType !== "improvement_completion"
      && photo.ownerType !== "improvement_action"
      && !photo.actionId
      && !photo.improvementActionId;
  });
}

export function getImprovementCompletionPhotos(action: any) {
  logFunctionCall('photoUtils.getImprovementCompletionPhotos');
  const photos = action?.completionPhotos || [];

  return photos.filter((photo: any) => {
    return (
      photo.ownerType === "improvement_action" ||
      photo.photoType === "improvement_completion" ||
      photo.actionId ||
      photo.improvementActionId
    );
  }).filter((photo: any) => {
    return photo.photoType !== "inspection_risk_control"
      && photo.ownerType !== "inspection";
  });
}

export function normalizeImprovementPhotosBeforeSave(action: any) {
  const completionPhotos = (action.completionPhotos || [])
    .filter((photo: any) => {
      return photo.photoType !== "inspection_risk_control"
        && photo.ownerType !== "inspection";
    })
    .map((photo: any) => ({
      ...photo,
      ownerType: "improvement_action",
      photoType: "improvement_completion",
      actionId: photo.actionId || action.id,
      improvementActionId: photo.improvementActionId || action.id,
    }));

  return {
    ...action,
    completionPhotos,
    actionPhotos: [],
    afterPhotos: [],
    resultPhotos: [],
    completedPhotos: [],
    evidenceAfterPhotos: [],
  };
}

export function normalizeInspectionPhotosBeforeSave(record: any): any {
  logFunctionCall('photoUtils.normalizeInspectionPhotosBeforeSave', { id: record?.id });
  if (!record) return record;

  const cleanRecord = normalizeItemPhotoLinksBeforeSave(record);

  const normalizeRiskPhotos = (photos: any[] = []) => {
    return photos
      .filter(photo => {
        return photo.photoType !== "improvement_completion"
          && photo.ownerType !== "improvement_action"
          && !photo.actionId
          && !photo.improvementActionId;
      })
      .map(photo => ({
        ...photo,
        ownerType: "inspection",
        photoType: "inspection_risk_control",
      }));
  };

  return {
    ...cleanRecord,
    items: (cleanRecord.items || []).map((item: any) => ({
      ...item,
      riskControlPhotos: normalizeRiskPhotos(item.riskControlPhotos || []),
    })),
    answers: Object.fromEntries(
      Object.entries(cleanRecord.answers || {}).map(([key, answer]: any) => [
        key,
        {
          ...answer,
          riskControlPhotos: normalizeRiskPhotos(answer?.riskControlPhotos || []),
        },
      ])
    ),
  };
}

/**
 * @function loadCorrectiveActionsForInspection
 * @description Firestore 'improvement_actions' 컬렉션에서 해당 inspectionId에 소속된 모든 원격 개선조치 레코드를 스캔해 옵니다. (15분 TTL 캐시 & 디둡 적용)
 * @param {any} db Firestore 커넥션 인스턴스
 * @param {string} inspectionId 점검기록 ID
 * @param {boolean} [forceRefresh=false] 캐시 강제 새로고침 여부
 * @returns {Promise<any[]>} 개선조치 데이터 목록
 */
export async function loadCorrectiveActionsForInspection(db: any, inspectionId: string, forceRefresh: boolean = false): Promise<any[]> {
  logFunctionCall('photoUtils.loadCorrectiveActionsForInspection', { inspectionId });
  if (!db || !inspectionId) return [];

  const now = Date.now();

  // (1) 15분 TTL 메모리 캐시 확인
  if (!forceRefresh) {
    const cached = correctiveActionsCache.get(inspectionId);
    if (cached && (now - cached.timestamp < CORRECTIVE_ACTIONS_CACHE_TTL)) {
      trackCacheHit('improvement_actions', cached.data.length, 'photoUtils.loadCorrectiveActionsForInspection.cache');
      return cached.data;
    }
  }

  // (2) In-flight Promise 디둡 (동시 다중 조회 시 1회만 네트워크 호출)
  const dedupKey = `loadCorrectiveActions_${inspectionId}`;
  if (correctiveActionsInFlightPromises.has(dedupKey)) {
    trackDedupedRequest('improvement_actions', 'photoUtils.loadCorrectiveActionsForInspection');
    return correctiveActionsInFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const colRef = collection(db as Firestore, 'improvement_actions');
      const q = query(colRef, where('inspectionId', '==', inspectionId));
      const snap = await getDocs(q);
      trackFirestoreRead('improvement_actions', snap.size, 'photoUtils.loadCorrectiveActionsForInspection');

      const remoteActions: any[] = [];
      snap.forEach(d => {
        remoteActions.push(d.data());
      });
      console.log(`[CORRECTIVE_ACTIONS_LOAD] Loaded ${remoteActions.length} actions from Firestore for inspection ${inspectionId}`);

      correctiveActionsCache.set(inspectionId, { data: remoteActions, timestamp: Date.now() });
      return remoteActions;
    } catch (err) {
      console.error(`[CORRECTIVE_ACTIONS_LOAD] Failed to load remote corrective actions for inspection ${inspectionId}:`, err);
      return [];
    } finally {
      correctiveActionsInFlightPromises.delete(dedupKey);
    }
  })();

  correctiveActionsInFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * @function loadInspectionPhotosFromFirestoreIfAvailable
 * @description Firestore 'inspectionPhotos' 서브컬렉션 등으로부터 점검 사진 목록을 안전하게 조회합니다. 오류 시 공백 리스트로 복구 대체합니다.
 * @param {any} db Firestore 커넥션 인스턴스
 * @param {string} inspectionId 점검기록 ID
 * @returns {Promise<any[]>} 원격 사진 목록
 */
export async function loadInspectionPhotosFromFirestoreIfAvailable(db: any, inspectionId: string): Promise<any[]> {
  logFunctionCall('photoUtils.loadInspectionPhotosFromFirestoreIfAvailable', { inspectionId });
  if (!db) return [];
  try {
    return await loadInspectionPhotosFromFirestore(db, inspectionId);
  } catch (err) {
    console.warn(`[PHOTO_LOAD_FALLBACK] Failed to load photos from Firestore subcollection for ${inspectionId}:`, err);
    return [];
  }
}

/**
 * @function hydrateInspectionForReport
 * @description 보고서 및 인쇄 출력 시점 전용: IndexedDB, Firestore, Fallback 레코드 가용성을 다중 평가하여 
 *              최적 원본 레코드를 선택하고, 사진군/개선조치 및 Canonical 문항을 메모리 상에 결합 복원합니다.
 *              (인쇄 작업은 읽기 전용으로 수행되며, Firestore/IndexedDB 덮어쓰기를 방지합니다)
 * @param {any} db Firestore 커넥션 인스턴스
 * @param {string} inspectionId 점검기록 ID
 * @param {any} [fallbackRecord] 로컬 리스트에 있던 예비 점검 레코드
 * @returns {Promise<any | null>} 하이드레이션 및 Canonical 문항이 결합된 최신 레코드 객체
 */
export async function hydrateInspectionForReport(db: any, inspectionId: string, fallbackRecord?: any): Promise<any | null> {
  logFunctionCall('photoUtils.hydrateInspectionForReport', { inspectionId, hasFallback: !!fallbackRecord });
  try {
    // 1. 후보 레코드 A: IndexedDB 원본 조율
    const indexedDbRecord = await loadFullRecordFromIndexedDB(inspectionId);
    
    // 2. 후보 레코드 B: Firestore 원격 조회 (docRef 및 'id' query 병행 지원)
    let firestoreRecord: any = null;
    let firestoreError: any = null;

    if (db) {
      try {
        const docRef = doc(db as Firestore, 'inspections', inspectionId);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          firestoreRecord = { id: docSnap.id, ...docSnap.data() };
        } else {
          const q = query(collection(db as Firestore, 'inspections'), where('id', '==', inspectionId));
          const snap = await getDocs(q);
          if (!snap.empty) {
            firestoreRecord = { id: snap.docs[0].id, ...snap.docs[0].data() };
          }
        }
      } catch (fsErr) {
        firestoreError = fsErr;
        console.warn(`[HYDRATE_REPORT_FS_ERR] Failed to fetch inspection from Firestore: ${inspectionId}`, fsErr);
      }
    }

    // 3. 소스별 세부 문항 가용성 측정
    const idbAvail = analyzeInspectionDetailAvailability(indexedDbRecord);
    const fsAvail = analyzeInspectionDetailAvailability(firestoreRecord);
    const fbAvail = analyzeInspectionDetailAvailability(fallbackRecord);

    let baseRecord: any = null;
    let selectedSource: 'indexedDB' | 'firestore' | 'fallback' | 'none' = 'none';

    if (idbAvail.canRestoreItems) {
      baseRecord = indexedDbRecord;
      selectedSource = 'indexedDB';
    } else if (fsAvail.canRestoreItems) {
      baseRecord = firestoreRecord;
      selectedSource = 'firestore';
    } else if (fbAvail.canRestoreItems) {
      baseRecord = fallbackRecord;
      selectedSource = 'fallback';
    } else {
      baseRecord = indexedDbRecord || firestoreRecord || fallbackRecord || null;
      selectedSource = 'none';
    }

    if (!baseRecord) {
      console.warn(`[HYDRATE_REPORT_ABORT] No base record found anywhere for ID: ${inspectionId}`);
      return null;
    }

    // 4. Firestore 서브컬렉션 상의 별도 보관 사진 로딩
    const remotePhotos = await loadInspectionPhotosFromFirestoreIfAvailable(db, inspectionId);

    // 5. Firestore 원격 및 Local Storage 스코프별 캐시의 개선조치 사진 로딩
    const remoteActions = await loadCorrectiveActionsForInspection(db, inspectionId);
    const wpRawId = String(baseRecord.workplaceId || baseRecord.siteId || baseRecord.plantId || '').trim();
    const wpScope = wpRawId ? normalizeUserScope(wpRawId) : '';
    const scopedLocalActions = [
      ...(wpScope && wpScope !== 'workplace_unassigned' ? getSavedActions(wpScope) : []),
      ...getSavedActions('admin_all')
    ].filter(a => a.inspectionId === inspectionId);

    const actionsMap = new Map<string, any>();
    scopedLocalActions.forEach(a => actionsMap.set(a.id, a));
    remoteActions.forEach(a => actionsMap.set(a.id, a));
    const mergedActions = Array.from(actionsMap.values());

    // 6. 세 가지 사진 목록 교차 병합 머지 적용
    const mergedWithPhotos = mergePhotosIntoInspectionItems({
      inspection: baseRecord,
      remotePhotos,
      correctiveActions: mergedActions,
    });

    // 7. Canonical(표준) 세부 문항 복원 적용
    const canonicalItems = resolveCanonicalInspectionItems(mergedWithPhotos);

    const hydratedRecord = {
      ...mergedWithPhotos,
      items: canonicalItems,
      isLightweight: false,
      hasFullData: canonicalItems.length > 0
    };

    // 진단 로그 출력
    console.log('[PRINT_INSPECTION_HYDRATION]', {
      inspectionId,
      workplaceId: hydratedRecord.workplaceId || baseRecord.workplaceId || '',
      workplaceName: hydratedRecord.workplaceName || baseRecord.workplaceName || baseRecord.siteName || '',

      indexedDbFound: !!indexedDbRecord,
      firestoreFound: !!firestoreRecord,
      fallbackFound: !!fallbackRecord,

      indexedDbItemsCount: idbAvail.itemsCount,
      firestoreItemsCount: fsAvail.itemsCount,
      fallbackItemsCount: fbAvail.itemsCount,

      questionSnapshotCount: idbAvail.questionSnapshotCount || fsAvail.questionSnapshotCount || fbAvail.questionSnapshotCount,
      checklistSnapshotCount: idbAvail.checklistSnapshotCount || fsAvail.checklistSnapshotCount || fbAvail.checklistSnapshotCount,
      answersCount: idbAvail.answersCount || fsAvail.answersCount || fbAvail.answersCount,

      canonicalItemsCount: canonicalItems.length,

      selectedSource,
      canPrint: canonicalItems.length > 0,
      hasFirestoreError: !!firestoreError
    });

    return hydratedRecord;
  } catch (err) {
    console.error(`[HYDRATE_REPORT_CRASH] Failed to hydrate inspection record for ${inspectionId}:`, err);
    return null;
  }
}

