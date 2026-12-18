/**
 * @file imageCompressor.ts
 * @description 현장 점검 중 위험요인 파악 및 통제 항목에 첨부되는 대용량 이미지를 브라우저 단에서 효율적으로 압축하기 위한 모듈형 유틸리티입니다.
 *              내부적으로 신규 imageCompression 유틸을 래핑하여 100KB 이하 최적의 WebP/JPEG 압축 성능을 보장합니다.
 */

import { logFunctionCall } from './logger';
import { compressImageFile } from './imageCompression';

/**
 * @function isSupportedFormat
 * @description 전달받은 파일명의 확장자 또는 MIME 타입을 검사하여 jpg, jpeg, png, webp 형식인지 판별합니다.
 * @param {string} fileNameOrType - 파일명 혹은 MIME 타입 정보 (예: "image/png" 또는 "photo.jpg")
 * @returns {boolean} 지원 여부
 */
export function isSupportedFormat(fileNameOrType: string): boolean {
  logFunctionCall('isSupportedFormat', { fileNameOrType });
  const lower = fileNameOrType.toLowerCase();
  
  // MIME 타입 검사
  if (lower.startsWith('image/')) {
    const type = lower.split('/')[1];
    return ['jpeg', 'jpg', 'png', 'webp'].includes(type);
  }
  
  // 확장자 검사
  const extMatch = lower.match(/\.([a-z0-9]+)$/);
  if (extMatch) {
    return ['jpeg', 'jpg', 'png', 'webp'].includes(extMatch[1]);
  }
  
  return false;
}

/**
 * @function compressImage
 * @description File 객체를 입력받아 Canvas를 활용해 지정된 크기 및 품질로 압축한 뒤 Base64 데이터 URI 문자열을 반환합니다.
 *              새로운 고성능 압축 유틸을 활용하여 100KB 이하 크기를 정밀 보장합니다.
 * @param {File} file - 압축할 이미지 파일 객체
 * @param {number} [maxWidth=1024] - 변환할 이미지의 최대 가로 해상도 (픽셀)
 * @param {number} [quality=0.7] - 압축 품질 (0.0 ~ 1.0)
 * @param {object} [options] - 추가 제어 옵션 (allowOriginalFallback: false 설정 시 원본전송 금지)
 * @returns {Promise<string>} 압축 완료된 Base64 데이터 URI 문자열
 */
export async function compressImage(
  file: File, 
  maxWidth: number = 1024, 
  quality: number = 0.7,
  options?: { allowOriginalFallback?: boolean }
): Promise<string> {
  logFunctionCall('compressImage', { fileName: file.name, fileSize: file.size, maxWidth, quality, options });
  
  // 지원하지 않는 이미지 포맷인 경우 에러 처리
  if (!isSupportedFormat(file.name) && !isSupportedFormat(file.type)) {
    const errMsg = '지원하지 않는 이미지 형식입니다. JPG, JPEG, PNG, WEBP 파일만 업로드할 수 있습니다.';
    console.error(`[compressImage] Error: ${errMsg}`);
    throw new Error(errMsg);
  }

  try {
    const result = await compressImageFile(file, {
      maxBytes: 100 * 1024, // 100KB 강제 제한 목표
      maxWidth: maxWidth,
      maxHeight: maxWidth, // 가로세로 비율 보존
      initialQuality: quality,
      preferredType: 'image/webp' // 고화질 고압축 WebP 우선 순위
    });
    return result.dataUrl;
  } catch (err: any) {
    console.error('[IMAGE_COMPRESSION_FAILED]', err);

    if (options?.allowOriginalFallback) {
      console.warn('[compressImage] Compression failed, falling back to basic reader per option flag');
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') {
            resolve(reader.result);
          } else {
            reject(new Error('Failed to read file on compression fallback'));
          }
        };
        reader.onerror = () => reject(new Error('FileReader fallback error'));
        reader.readAsDataURL(file);
      });
    }

    throw new Error(
      '사진 압축에 실패했습니다. 다른 사진을 선택하거나 사진 해상도를 낮춘 후 다시 시도해 주세요.'
    );
  }
}

/**
 * @function compressImageUnder100KB
 * @description ActionPlanReport 등에서 호환용으로 쓰이는 이미지 100KB 내외 압축 래퍼 함수입니다.
 * @param {File} file - 압축할 이미지 파일 객체
 * @returns {Promise<string>} 압축 완료된 Base64 데이터 URI
 */
export async function compressImageUnder100KB(file: File): Promise<string> {
  logFunctionCall('compressImageUnder100KB', { fileName: file.name, fileSize: file.size });
  return compressImage(file, 1024, 0.7);
}

