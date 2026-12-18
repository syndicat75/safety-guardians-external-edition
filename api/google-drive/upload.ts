/**
 * @file upload.ts
 * @description 정기 안전 점검 현장 사진을 Google Drive에 최소 경로(Token 발급 -> 루트 ID -> 하위 폴더 -> Multipart 업로드)로
 *             경량화/고속 업로드하는 Serverless API 핸들러입니다. 최상위 try/catch 및 JSON 표준 에러 응답을 보장합니다.
 */

import { guardApi } from '../../server/apiAuth.js';
import {
  getGoogleAccessToken,
  normalizeGoogleDriveFolderId,
  findOrCreateDriveFolder,
  googleFetchWithTimeout,
  readGoogleResponse,
  sanitizeDriveName,
} from './_lib/driveUtils.js';

import { createPdfToken } from './_lib/pdfAccess.js';

type DriveApiError = Error & {
  errorCode?: string;
  failedStage?: string;
  httpStatus?: number;
  detail?: string;
  connectedAccount?: string;
  rootFolderIdSuffix?: string;
  requestId?: string;
};

/**
 * 단계별 실행 로그 기록 함수
 */
function logStage(stage: string, requestId: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(
    `[${timestamp}] 📁 [DRIVE_UPLOAD_STAGE:${stage}] reqId: "${requestId}"`,
    data ? `| Meta: ${JSON.stringify(data)}` : ''
  );
}

/**
 * Base64 Data URL의 바이트 크기를 안전 추정합니다.
 */
function estimateDataUrlBytes(dataUrl: string): number {
  if (!dataUrl || typeof dataUrl !== 'string') return 0;
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  return Math.floor((base64 || '').length * 0.75);
}

/**
 * 요청 본문을 객체로 파싱합니다.
 */
function parseRequestBody(req: any): any {
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      const error: DriveApiError = new Error('업로드 요청 JSON을 해석할 수 없습니다.');
      error.errorCode = 'INVALID_UPLOAD_REQUEST_JSON';
      error.failedStage = 'PARSE_REQUEST';
      throw error;
    }
  }
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  return {};
}

/**
 * MIME 타입에 따른 파일 확장자 정제
 */
function ensureCorrectExtension(fileName: string, mimeType: string): string {
  const sanitized = sanitizeDriveName(fileName);
  const baseName = sanitized.replace(/\.[^/.]+$/, '');

  if (mimeType === 'application/pdf') return `${baseName || 'attachment'}.pdf`;
  if (mimeType === 'image/webp') return `${baseName}.webp`;
  if (mimeType === 'image/png') return `${baseName}.png`;
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return `${baseName}.jpg`;
  return sanitized || 'photo.jpg';
}

export default async function handler(req: any, res: any): Promise<void> {
  // External Edition: 로그인한 활성 사용자만 호출 가능 (Firebase ID 토큰 검증)
  if (!(await guardApi(req, res))) return;

  console.log("[DRIVE_UPLOAD_HANDLER_LOADED]", new Date().toISOString());

  const requestId = String(
    req.headers?.['x-vercel-id'] ||
    req.headers?.['x-request-id'] ||
    `req-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
  );

  let currentStage = 'PARSE_REQUEST';

  try {
    // 0. HTTP 메소드 검증
    if (req.method !== 'POST') {
      return res.status(405).json({
        ok: false,
        errorCode: 'METHOD_NOT_ALLOWED',
        message: 'POST 요청만 허용됩니다.',
        requestId,
      });
    }

    // 1. 요청 파싱 및 페이로드 기본 검증
    currentStage = 'PARSE_REQUEST';
    logStage(currentStage, requestId);
    const body = parseRequestBody(req);

    const { inspectionId, itemId, quarter, workplaceName, fileName, base64Image } = body;

    if (!inspectionId || !itemId || !quarter || !workplaceName || !fileName || !base64Image) {
      console.warn('[DRIVE_UPLOAD_PAYLOAD_MISSING]', { requestId, inspectionId, itemId, fileName });
      return res.status(400).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'INVALID_PAYLOAD',
        message: '업로드 필수 파라미터(inspectionId, itemId, quarter, workplaceName, fileName, base64Image)가 누락되었습니다.',
        requestId,
      });
    }

    // 2. Base64 이미지 데이터 형식 및 용량 검증 (서버 허용 한도: 500KB)
    currentStage = 'VALIDATE_PAYLOAD';
    if (typeof base64Image !== 'string' || (!base64Image.startsWith('data:image/') && !base64Image.startsWith('data:application/pdf;base64,') && base64Image.length < 100)) {
      return res.status(400).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'INVALID_IMAGE_DATA',
        message: '사진 데이터 형식이 올바르지 않습니다.',
        requestId,
      });
    }

    const isPdf = base64Image.startsWith('data:application/pdf;base64,');
    const maxBytes = isPdf ? 3 * 1024 * 1024 : 500 * 1024;
    const estimatedBytes = estimateDataUrlBytes(base64Image);
    if (estimatedBytes > maxBytes + 2) {
      console.warn('[DRIVE_UPLOAD_TOO_LARGE]', { requestId, estimatedBytes });
      return res.status(413).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'IMAGE_PAYLOAD_TOO_LARGE',
        message: isPdf ? 'PDF는 최대 3MB까지 첨부할 수 있습니다.' : `사진 용량이 서버 업로드 제한(500KB)을 초과했습니다. (약 ${(estimatedBytes / 1024).toFixed(1)}KB)`,
        requestId,
      });
    }

    // Data URL 파싱 및 Buffer 변환
    const match = base64Image.match(/^data:(image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,(.+)$/s);
    let mimeType = 'image/jpeg';
    let rawBase64 = base64Image;

    if (match && match[1] && match[2]) {
      mimeType = match[1].toLowerCase();
      rawBase64 = match[2].replace(/\s+/g, '');
    } else if (!base64Image.startsWith('data:')) {
      rawBase64 = base64Image.replace(/\s+/g, '');
    } else {
      return res.status(400).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'INVALID_IMAGE_DATA_URL',
        message: '사진 데이터가 손상되었거나 지원하지 않는 Data URL 형식입니다.',
        requestId,
      });
    }

    const imageBuffer = Buffer.from(rawBase64, 'base64');
    if (imageBuffer.length === 0) {
      return res.status(400).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'EMPTY_IMAGE_BUFFER',
        message: '디코딩된 사진 바이너리 데이터가 비어 있습니다.',
        requestId,
      });
    }

    if (imageBuffer.length > maxBytes) {
      return res.status(413).json({ ok: false, message: '첨부파일 용량 제한을 초과했습니다.', requestId });
    }
    const hasPdfHeader = imageBuffer.subarray(0, 5).toString('ascii') === '%PDF-';
    if (isPdf !== hasPdfHeader || (isPdf && !/\.pdf$/i.test(String(fileName)))) {
      return res.status(400).json({ ok: false, message: '파일 형식이 올바르지 않습니다.', requestId });
    }
    const safeFileName = ensureCorrectExtension(fileName, mimeType);

    // 3. 환경변수 검증
    currentStage = 'VALIDATE_ENV';
    logStage(currentStage, requestId);

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;
    const rawRootFolderId = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;

    const missingVars: string[] = [];
    if (!clientId?.trim()) missingVars.push('GOOGLE_CLIENT_ID');
    if (!clientSecret?.trim()) missingVars.push('GOOGLE_CLIENT_SECRET');
    if (!refreshToken?.trim()) missingVars.push('GOOGLE_REFRESH_TOKEN');
    if (!rawRootFolderId?.trim()) missingVars.push('GOOGLE_DRIVE_ROOT_FOLDER_ID');

    if (missingVars.length > 0) {
      console.error('[DRIVE_UPLOAD_ENV_MISSING]', { requestId, missingVars });
      return res.status(500).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'GOOGLE_DRIVE_CONFIG_MISSING',
        message: `Google Drive 필수 환경변수가 누락되었습니다: ${missingVars.join(', ')}`,
        missingVariables: missingVars,
        requestId,
      });
    }

    // 4. Access Token 발급
    currentStage = 'ISSUE_ACCESS_TOKEN';
    logStage(currentStage, requestId);
    const accessToken = await getGoogleAccessToken();

    // 5. 루트 폴더 ID 정규화
    currentStage = 'NORMALIZE_ROOT_FOLDER';
    const rootFolderId = normalizeGoogleDriveFolderId(rawRootFolderId);
    if (!rootFolderId || rootFolderId.length < 5) {
      return res.status(500).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'GOOGLE_DRIVE_ROOT_FOLDER_INVALID',
        message: '설정된 GOOGLE_DRIVE_ROOT_FOLDER_ID 환경변수가 유효하지 않습니다.',
        requestId,
      });
    }

    // 6. 계층 구조 하위 폴더 검색 또는 생성
    currentStage = 'FIND_OR_CREATE_FOLDER';
    logStage(currentStage, requestId, { quarter, workplaceName, inspectionId, itemId });

    const quarterFolderId = await findOrCreateDriveFolder(quarter, rootFolderId, accessToken);
    const workplaceFolderId = await findOrCreateDriveFolder(workplaceName, quarterFolderId, accessToken);
    const inspectionFolderId = await findOrCreateDriveFolder(inspectionId, workplaceFolderId, accessToken);
    const itemFolderId = await findOrCreateDriveFolder(itemId, inspectionFolderId, accessToken);

    // 7. Multipart 업로드 실행 (Base64 인코딩 스트림 방식 multipart body)
    currentStage = 'UPLOAD_FILE';
    logStage(currentStage, requestId, { targetFolderId: itemFolderId, byteLength: imageBuffer.length });

    const boundary = `drive_upload_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const metadata = {
      name: safeFileName,
      parents: [itemFolderId],
    };

    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const multipartBody = Buffer.concat([
      Buffer.from(
        delimiter +
          'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
          JSON.stringify(metadata) +
          '\r\n' +
          delimiter +
          `Content-Type: ${mimeType}\r\n` +
          'Content-Transfer-Encoding: base64\r\n\r\n'
      ),
      Buffer.from(imageBuffer.toString('base64')),
      Buffer.from(closeDelimiter),
    ]);

    const uploadUrl =
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink&supportsAllDrives=true';

    const uploadRes = await googleFetchWithTimeout(
      uploadUrl,
      accessToken,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'Content-Length': String(multipartBody.length),
        },
        body: multipartBody,
      },
      20000
    );

    const { rawText: uploadRawText, data: uploadData } = await readGoogleResponse(uploadRes);

    if (!uploadRes.ok || !uploadData?.id) {
      console.error('[DRIVE_UPLOAD_HTTP_FAILED]', {
        requestId,
        status: uploadRes.status,
        rawText: uploadRawText.slice(0, 300),
      });

      const errMessage =
        uploadData?.error?.message ||
        `Google Drive에서 사진 업로드를 거부했습니다. (HTTP ${uploadRes.status})`;

      const error: DriveApiError = new Error(errMessage);
      error.errorCode = 'GOOGLE_FILE_UPLOAD_FAILED';
      error.failedStage = currentStage;
      error.httpStatus = uploadRes.status;
      error.detail = uploadRawText;
      throw error;
    }

    // 8. 성공 반환
    logStage('RETURN_SUCCESS', requestId, { fileId: uploadData.id });
    return res.status(200).json({
      ok: true,
      fileId: uploadData.id,
      driveFileId: uploadData.id,
      ...(isPdf ? { proxyUrl: '/api/google-drive/photo?fileId=' + encodeURIComponent(uploadData.id) + '&pdfToken=' + createPdfToken(uploadData.id) + '&name=' + encodeURIComponent(uploadData.name || safeFileName) } : {}),
      webViewLink: uploadData.webViewLink || '',
      fileName: uploadData.name || safeFileName,
      mimeType: uploadData.mimeType || mimeType,
      size: Number(uploadData.size || imageBuffer.length),
      uploadedAt: new Date().toISOString(),
      requestId,
    });
  } catch (error: any) {
    const failedStage = error?.failedStage || currentStage;
    const errorCode = error?.errorCode || 'GOOGLE_DRIVE_UPLOAD_SERVER_ERROR';

    console.error('[DRIVE_UPLOAD_FAILED]', {
      requestId,
      failedStage,
      errorName: error?.name,
      errorCode,
      errorMessage: error?.message,
      stack: error?.stack,
    });

    if (res.headersSent) {
      return;
    }

    const httpStatus = error?.httpStatus || (errorCode === 'IMAGE_PAYLOAD_TOO_LARGE' ? 413 : 500);

    return res.status(httpStatus).json({
      ok: false,
      failedStage,
      errorCode,
      message: error?.message || 'Google Drive 업로드 중 처리되지 않은 서버 오류가 발생했습니다.',
      detail: error?.detail || null,
      requestId,
    });
  }
}
