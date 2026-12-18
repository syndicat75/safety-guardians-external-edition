/**
 * @file reportPhotoUtils.ts
 * @description 정기점검결과보고서 및 개선요청서에서 사용되는 현장 증빙 사진들의 수집, 캡션 정제, 중복 제거 및 인쇄 지면 배치를 위한 전문 유틸리티입니다.
 */

import { logFunctionCall, logEvent } from './logger';
import { getPhotoDisplaySrc, collectPhotosFromAnySource } from './photoUtils';

export interface ReportPhoto {
  id?: string;
  photoId?: string;
  url?: string;
  dataUrl?: string;
  src?: string;
  imageData?: string;
  itemId?: string;
  caption?: string;
  type?: string;
  uploadedAt?: string;
  fileName?: string;
  name?: string;
}

/**
 * @function normalizePhoto
 * @description 다양한 원본 형태(단순 string URL/Base64 또는 파일 정보 객체)의 사진 정보를 표준화된 ReportPhoto 객체 인터페이스로 정밀 변환합니다.
 * @param photo 변환 대상 사진 데이터
 * @returns {ReportPhoto} 규격화된 사진 모델
 */
export function normalizePhoto(photo: any): ReportPhoto {
  logFunctionCall('normalizePhoto', { hasPhoto: !!photo });
  if (!photo) {
    return { src: '', imageData: '', url: '', caption: '' };
  }
  
  if (typeof photo === 'string') {
    return {
      src: photo,
      imageData: photo,
      url: photo,
      caption: '',
    };
  }
  
  const srcVal = getPhotoDisplaySrc(photo);
  return {
    id: photo.id || photo.photoId,
    photoId: photo.photoId || photo.id,
    url: photo.url || srcVal,
    src: srcVal,
    imageData: srcVal,
    caption: photo.caption || '',
    fileName: photo.fileName || photo.name,
    name: photo.name || photo.fileName,
    uploadedAt: photo.uploadedAt,
    itemId: photo.itemId,
    type: photo.type,
  };
}

/**
 * @function getPhotoUniqueKey
 * @description 사진 객체 고유성 판별용 식별자 키(대표 이미지 바이너리/주소 또는 ID)를 정교하게 획득합니다.
 * @param {ReportPhoto} photo 식별 대상 사진
 * @returns {string} 고유 식별용 해시 문자열
 */
export function getPhotoUniqueKey(photo: ReportPhoto): string {
  return (
    photo.imageData ||
    photo.src ||
    photo.url ||
    photo.photoId ||
    photo.id ||
    ''
  );
}

/**
 * @function dedupePhotos
 * @description 동일한 이미지 소스(바이너리, URL 등)에 대해 캡션명이 상이하더라도 인위적 중복 출력을 원천 방지하여 고유한 사진들만 여과합니다.
 * @param {ReportPhoto[]} photos 여과 대상 원본 사진 배열
 * @returns {ReportPhoto[]} 중복 제거 완료된 사진 배열
 */
export function dedupePhotos(photos: ReportPhoto[]): ReportPhoto[] {
  logFunctionCall('dedupePhotos', { count: photos.length });
  const seen = new Set<string>();
  const result: ReportPhoto[] = [];

  for (const photo of Array.isArray(photos) ? photos : []) {
    const rawKey = getPhotoUniqueKey(photo);
    if (!rawKey) continue;

    // 대용량 Base64 스트링 처리를 위해 앞뒤 200문자를 슬라이스하여 고유 키 해시를 제작합니다.
    let key = rawKey;
    if (key.startsWith('data:image') && key.length > 500) {
      key = key.substring(0, 200) + '...' + key.substring(key.length - 200);
    }

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    result.push(photo);
  }

  logEvent('PHOTO_DEDUPLICATION', `Deduplicated ${photos.length} photos down to ${result.length} photos`);
  return result;
}

/**
 * @function collectReportPhotos
 * @description 인스펙션 점검 기록(InspectionRecord) 내의 개별 문항 점검/조치 사진들과 보고서 전역 업로드 사진들을 통합 수집 및 정제하고, 캡션 우선순위에 따라 최종 사진첩 목록을 생성합니다.
 * @param {any} record 인스펙션 레코드 객체
 * @returns {ReportPhoto[]} 중복 제거가 보장된 캡션 부여 사진 리스트
 */
export function collectReportPhotos(record: any): ReportPhoto[] {
  logFunctionCall('collectReportPhotos', { recordId: record?.id });
  const rawPhotos: ReportPhoto[] = [];

  const items = Array.isArray(record?.items) ? record.items : [];

  for (const item of items) {
    if (!item) continue;
    
    // 점검 당초 시점의 현장 사진 데이터 수집
    const itemPhotos = collectPhotosFromAnySource(item);

    for (const photo of itemPhotos) {
      const normalized = normalizePhoto(photo);
      const displaySrc = getPhotoDisplaySrc(normalized);
      if (!displaySrc || !displaySrc.trim()) continue;
      
      // 캡션 우선순위 적용:
      // 1. 사용자가 직접 기재한 사진 캡션
      // 2. 개선요청 항목 질문 또는 평가문항 타이틀
      // 3. 디폴트 표식구: '점검 현장 사진'
      const decidedCaption = 
        normalized.caption?.trim() || 
        item.question?.trim() || 
        item.title?.trim() || 
        item.name?.trim() || 
        '점검 현장 사진';

      rawPhotos.push({
        ...normalized,
        itemId: item.id,
        caption: decidedCaption,
        type: 'inspection',
      });
    }

    // 완료/사후 조치 단계의 사진 데이터 수집
    const afterPhotos = [
      ...(Array.isArray(item.afterPhotos) ? item.afterPhotos : []),
      ...(Array.isArray(item.completionPhotos) ? item.completionPhotos : []),
      ...(item.improvementPhoto ? [item.improvementPhoto] : []),
    ];

    for (const photo of afterPhotos) {
      const normalized = normalizePhoto(photo);
      const displaySrc = getPhotoDisplaySrc(normalized);
      if (!displaySrc || !displaySrc.trim()) continue;

      const decidedCaption = 
        normalized.caption?.trim() || 
        `${item.question || item.title || item.name || '개선 조치'} 완료 사진`;

      rawPhotos.push({
        ...normalized,
        itemId: item.id,
        caption: decidedCaption,
        type: 'completion',
      });
    }
  }

  // 보고서 전역으로 별도 수집된 공용 사진들 (record.photos) 추가 매칭
  const recordPhotos = Array.isArray(record?.photos) ? record.photos : [];
  for (const photo of recordPhotos) {
    const normalized = normalizePhoto(photo);
    const displaySrc = getPhotoDisplaySrc(normalized);
    if (!displaySrc || !displaySrc.trim()) continue;

    rawPhotos.push({
      ...normalized,
      caption: normalized.caption?.trim() || '점검 현장 사진',
      type: 'record_general',
    });
  }

  // 중복 배제 필터 가동
  const dedupedPhotos = dedupePhotos(rawPhotos);

  console.log('[PHOTO_GALLERY_BUILD]', {
    rawPhotoCount: rawPhotos.length,
    dedupedPhotoCount: dedupedPhotos.length,
    duplicateCount: rawPhotos.length - dedupedPhotos.length,
    photoKeys: dedupedPhotos.map(getPhotoUniqueKey),
  });

  return dedupedPhotos;
}

/**
 * @function chunkArray
 * @description 1차원 배열을 A4 지면 2열 x 3행 구조(한 페이지당 최대 6장)에 맞춰 분할하여 2차원 매트릭스를 반환합니다.
 * @param {T[]} array 분할 대상 단일 차원 배열
 * @param {number} size 한 청크당 최대 요소 개수 (6개)
 * @returns {T[][]} 페이지별 데이터 묶음 리스트
 */
export function chunkArray<T>(array: T[], size: number): T[][] {
  logFunctionCall('chunkArray', { length: array.length, size });
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}
