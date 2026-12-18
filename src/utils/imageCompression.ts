/**
 * @file imageCompression.ts
 * @description SAFETY GUARDIANS 웹 애플리케이션용 고성능 클라이언트 사이드 이미지 압축 유틸리티.
 *              사용자가 현장 사진 또는 증빙 서류를 업로드할 때 브라우저 레벨에서 WebP 또는 JPEG 형식으로
 *              해상도 및 퀄리티를 최적화하여 100KB 이하의 초경량 이미지로 강제 압축 처리합니다.
 */

import { logFunctionCall, logEvent } from './logger';

export type CompressedImageResult = {
  blob: Blob;
  dataUrl: string;
  sizeBytes: number;
  width: number;
  height: number;
  mimeType: string;
  originalSizeBytes: number;
  compressionRatio: number;
};

export type CompressImageOptions = {
  maxBytes?: number;
  maxWidth?: number;
  maxHeight?: number;
  initialQuality?: number;
  minQuality?: number;
  preferredType?: 'image/webp' | 'image/jpeg';
};

/**
 * @function compressImageFile
 * @description 업로드된 File 또는 Blob 객체를 canvas를 활용하여 리사이즈 및 화질 품질 압축을 수행합니다.
 *              원하는 용량 제한(기본 100KB) 이하가 될 때까지 점진적으로 퀄리티를 낮추고, 
 *              최종 한계선에 도달하면 추가로 해상도를 배율 축소하여 목표 수치를 달성하는 강력한 이중 루프 압축 알고리즘을 사용합니다.
 * @param {File | Blob} file - 압축 대상 원본 파일 또는 블롭 객체
 * @param {CompressImageOptions} options - 압축 관련 설정 옵션
 * @returns {Promise<CompressedImageResult>} 압축 완료된 결과 데이터 객체 (Blob, DataURL 등 포함)
 */
export async function compressImageFile(
  file: File | Blob,
  options: CompressImageOptions = {}
): Promise<CompressedImageResult> {
  logFunctionCall('imageCompression.compressImageFile', { 
    name: file instanceof File ? file.name : 'Blob', 
    originalSize: file.size, 
    options 
  });

  const maxBytes = options.maxBytes ?? 100 * 1024; // 기본 100KB
  const initialMaxWidth = options.maxWidth ?? 1280; // 기본 긴변 최대 1280px
  const initialMaxHeight = options.maxHeight ?? 1280;
  const minQuality = options.minQuality ?? 0.45; // 최저 허용 품질
  const preferredType = options.preferredType ?? 'image/webp'; // 기본 WebP 선호

  const originalSizeBytes = file.size;

  // 원본이 이미 목표보다 작고 이미 압축 포맷인 경우라도, 통일성 있게 메타 확인 겸 이미지 로드 진행
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target?.result as string;
      if (!dataUrl) {
        reject(new Error('Failed to read file into dataURL'));
        return;
      }

      const img = new Image();
      img.onload = async () => {
        try {
          const result = await performIterativeCompression(
            img, 
            originalSizeBytes, 
            maxBytes, 
            initialMaxWidth, 
            initialMaxHeight, 
            minQuality, 
            preferredType
          );
          resolve(result);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => {
        reject(new Error('Failed to load image element'));
      };
      img.src = dataUrl;
    };
    reader.onerror = () => {
      reject(new Error('FileReader read error'));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * @function performIterativeCompression
 * @description 이미지 요소를 기반으로 퀄리티 루프 및 해상도 다운스케일링 루프를 통해 목표 크기 이하의 이미지를 추출합니다.
 * @private
 */
async function performIterativeCompression(
  img: HTMLImageElement,
  originalSizeBytes: number,
  maxBytes: number,
  maxWidth: number,
  maxHeight: number,
  minQuality: number,
  preferredType: 'image/webp' | 'image/jpeg'
): Promise<CompressedImageResult> {
  logFunctionCall('imageCompression.performIterativeCompression', { 
    imgWidth: img.width, 
    imgHeight: img.height, 
    maxBytes 
  });

  // 1. 긴 변 비율 유지하며 축소 크기 도출
  let targetWidth = img.width;
  let targetHeight = img.height;

  if (targetWidth > maxWidth || targetHeight > maxHeight) {
    if (targetWidth > targetHeight) {
      targetHeight = Math.round((targetHeight * maxWidth) / targetWidth);
      targetWidth = maxWidth;
    } else {
      targetWidth = Math.round((targetWidth * maxHeight) / targetHeight);
      targetHeight = maxHeight;
    }
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context not available');
  }

  // 2. 루프 제어 변수 선언
  let currentWidth = targetWidth;
  let currentHeight = targetHeight;
  let quality = 0.85; // 초기 퀄리티
  let mimeType = preferredType;

  // WebP 브라우저 지원 여부 즉시 검사 (실제 canvas.toDataURL 테스트)
  const isWebpSupported = canvas.toDataURL('image/webp').indexOf('data:image/webp') === 0;
  if (!isWebpSupported && preferredType === 'image/webp') {
    mimeType = 'image/jpeg';
    logEvent('IMAGE_COMPRESSION_FALLBACK', 'WebP is not supported. Falling back to image/jpeg.');
  }

  let finalBlob: Blob | null = null;
  let finalDataUrl = '';
  let attempts = 0;
  const maxAttempts = 12; // 폭주 방지 최대 시도 횟수

  while (attempts < maxAttempts) {
    attempts++;
    canvas.width = currentWidth;
    canvas.height = currentHeight;
    ctx.clearRect(0, 0, currentWidth, currentHeight);
    
    // 부드러운 이미지 축소를 위한 옵션 적용
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    
    ctx.drawImage(img, 0, 0, currentWidth, currentHeight);

    // canvas에서 Blob 추출
    const blobPromise = new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), mimeType, quality);
    });

    const blob = await blobPromise;
    if (!blob) {
      throw new Error('Canvas conversion to blob failed');
    }

    logEvent('COMPRESSION_ATTEMPT', `Attempt: ${attempts}, dimensions: ${currentWidth}x${currentHeight}, quality: ${quality.toFixed(2)}, size: ${(blob.size / 1024).toFixed(1)}KB`);

    if (blob.size <= maxBytes) {
      // 성공 범위 진입
      finalBlob = blob;
      break;
    }

    // 용량이 초과하면 조절 시도
    if (quality > minQuality) {
      // 퀄리티 먼저 차감 (0.85 -> 0.70 -> 0.55 -> 0.45 등)
      quality -= 0.15;
      if (quality < minQuality) quality = minQuality;
    } else {
      // 퀄리티가 최저 한도인데도 용량 초과 시, 해상도를 0.8배로 감쇄
      currentWidth = Math.round(currentWidth * 0.8);
      currentHeight = Math.round(currentHeight * 0.8);
      // 최소 100px 이하로는 축소 방지 가드
      if (currentWidth < 100 || currentHeight < 100) {
        finalBlob = blob; // 한계점에 도달했으므로 더 이상 줄이지 않고 현재 단계 적용
        break;
      }
    }
  }

  // 최종 블롭 확보 실패 시 가드 복구
  if (!finalBlob) {
    throw new Error('Image compression failure.');
  }

  // Blob을 DataURL로 변환
  finalDataUrl = await new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onloadend = () => resolve(r.result as string);
    r.readAsDataURL(finalBlob!);
  });

  const compressionRatio = Number((1 - finalBlob.size / originalSizeBytes).toFixed(4));

  logEvent('IMAGE_COMPRESSION_SUCCESS', `Original size: ${(originalSizeBytes / 1024).toFixed(1)}KB, Compressed: ${(finalBlob.size / 1024).toFixed(1)}KB, Ratio: ${(compressionRatio * 100).toFixed(1)}%, dimensions: ${currentWidth}x${currentHeight}, format: ${mimeType}`);

  return {
    blob: finalBlob,
    dataUrl: finalDataUrl,
    sizeBytes: finalBlob.size,
    width: currentWidth,
    height: currentHeight,
    mimeType,
    originalSizeBytes,
    compressionRatio
  };
}

/**
 * @function compressBase64Image
 * @description Base64 포맷의 dataUrl 문자열을 전달받아 지정된 최대 바이트 이하로 즉시 압축합니다.
 *              모바일 카메라 업로드나 서명 패드의 raw base64 데이터를 빠르게 압축하기 적합합니다.
 * @param {string} dataUrl - 압축 대상 Base64 이미지 문자열
 * @param {CompressImageOptions} options - 압축 옵션 사양
 * @returns {Promise<string>} 압축 완료된 Base64 dataUrl 문자열
 */
export async function compressBase64Image(
  dataUrl: string,
  options: CompressImageOptions = {}
): Promise<string> {
  logFunctionCall('imageCompression.compressBase64Image', { dataUrlLength: dataUrl?.length || 0 });
  if (!dataUrl || !dataUrl.startsWith('data:image')) {
    return dataUrl;
  }

  try {
    // dataUrl을 Blob으로 디코딩
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    
    const result = await compressImageFile(blob, options);
    return result.dataUrl;
  } catch (err) {
    console.error('[Compression] compressBase64Image failed, returning original:', err);
    return dataUrl;
  }
}

export type CompressedFirestoreImageResult = {
  blob: Blob;
  dataUrl: string;
  dataUrlBytes: number;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  mimeType: string;
  compressionRatio: number;
};

/**
 * @function compressImageFileForFirestore
 * @description Firestore 저장에 완벽히 안전한 초경량 이미지 데이터(DataURL 기준 90KB 이하, Blob 65KB 이하)를 점진적으로 압축하여 추출합니다.
 * @param {File | Blob} file - 원본 파일 또는 Blob
 * @param {object} [options] - 타겟 파라미터 옵션
 */
export async function compressImageFileForFirestore(
  file: File | Blob,
  options?: {
    maxDataUrlBytes?: number;
    maxBlobBytes?: number;
    maxWidth?: number;
    maxHeight?: number;
    preferredType?: 'image/webp' | 'image/jpeg';
  }
): Promise<CompressedFirestoreImageResult> {
  logFunctionCall('imageCompression.compressImageFileForFirestore', { size: file.size });

  const maxDataUrlBytes = options?.maxDataUrlBytes ?? 90 * 1024;
  const maxBlobBytes = options?.maxBlobBytes ?? 65 * 1024;
  const maxWidth = options?.maxWidth ?? 1024;
  const maxHeight = options?.maxHeight ?? 1024;
  const preferredType = options?.preferredType ?? 'image/webp';

  const originalSizeBytes = file.size;

  // 1. Blob 기반 일차 퀄리티 제어로 압축 처리
  const firstPass = await compressImageFile(file, {
    maxBytes: maxBlobBytes,
    maxWidth,
    maxHeight,
    preferredType,
    minQuality: 0.35 // 더 낮은 품질 한계선 부여
  });

  let finalBlob = firstPass.blob;
  let finalDataUrl = firstPass.dataUrl;
  let finalWidth = firstPass.width;
  let finalHeight = firstPass.height;
  let finalMimeType = firstPass.mimeType;

  // 2. DataURL 바이트 길이 확인 및 필요 시 추가 강제 다운스케일 2차 루프
  let dataUrlBytes = finalDataUrl.length;
  let scaleDownRatio = 0.85;

  while (dataUrlBytes > maxDataUrlBytes && finalWidth > 80 && finalHeight > 80) {
    logEvent('FIRESTORE_DATA_URL_OVERSIZED', `Oversized dataURL: current bytes: ${dataUrlBytes}, limit: ${maxDataUrlBytes}, scaling down by ${scaleDownRatio}`);

    // 0.85배 해상도 추가 리사이즈 진행
    finalWidth = Math.round(finalWidth * scaleDownRatio);
    finalHeight = Math.round(finalHeight * scaleDownRatio);

    const reCompressed = await compressImageFile(finalBlob, {
      maxBytes: Math.round(maxBlobBytes * 0.8),
      maxWidth: finalWidth,
      maxHeight: finalHeight,
      preferredType: finalMimeType as any,
      minQuality: 0.30
    });

    finalBlob = reCompressed.blob;
    finalDataUrl = reCompressed.dataUrl;
    finalMimeType = reCompressed.mimeType;
    dataUrlBytes = finalDataUrl.length;
  }

  const result: CompressedFirestoreImageResult = {
    blob: finalBlob,
    dataUrl: finalDataUrl,
    dataUrlBytes: finalDataUrl.length,
    sizeBytes: finalBlob.size,
    originalSizeBytes,
    width: finalWidth,
    height: finalHeight,
    mimeType: finalMimeType,
    compressionRatio: Number((1 - finalBlob.size / originalSizeBytes).toFixed(4))
  };

  // 요청된 필수 포맷 로그 기록
  console.log('[PHOTO_COMPRESSED_FOR_FIRESTORE]', {
    fileName: file instanceof File ? file.name : 'Blob-image',
    originalSizeBytes: file.size,
    compressedBlobBytes: result.sizeBytes,
    dataUrlBytes: result.dataUrlBytes,
    width: result.width,
    height: result.height,
    mimeType: result.mimeType,
  });

  return result;
}

