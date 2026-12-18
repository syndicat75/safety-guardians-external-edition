/**
 * @file photo.ts
 * @description Google Drive에 보관된 점검 이미지 파일 ID를 매개로
 *             바이너리 원본 이미지를 프록시 로드하여 클라이언트 브라우저에 서빙합니다.
 *             공유 드라이브 파일(supportsAllDrives=true) 호환성을 보장합니다.
 */

import {
  getGoogleAccessToken,
  googleFetchWithTimeout,
} from './_lib/driveUtils.js';

import { verifyPdfToken } from './_lib/pdfAccess.js';

function logProxyStage(
  requestId: string,
  stage: string,
  data: {
    fileIdSuffix?: string;
    status?: number;
    contentType?: string;
    contentLength?: number;
    errorCode?: string;
    errorMessage?: string;
    [key: string]: any;
  }
): void {
  const timestamp = new Date().toISOString();
  console.log(
    `[${timestamp}] [GOOGLE_DRIVE_PHOTO_PROXY]`,
    JSON.stringify({
      requestId,
      stage,
      fileIdSuffix: data.fileIdSuffix || '????',
      status: data.status,
      contentType: data.contentType,
      contentLength: data.contentLength,
      errorCode: data.errorCode,
      errorMessage: data.errorMessage,
    })
  );
}

function normalizeDriveFileId(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  let str = String(raw ?? '').trim();
  if (!str || str === 'undefined' || str === 'null') return '';
  try {
    str = decodeURIComponent(str).trim();
  } catch {
    // ignore decoding errors
  }
  return str;
}

function isValidDriveFileId(fileId: string): boolean {
  if (!fileId) return false;
  if (fileId === 'undefined' || fileId === 'null') return false;
  if (fileId.includes('/') || fileId.includes('http') || fileId.includes('=')) return false;
  return /^[A-Za-z0-9_-]{10,200}$/.test(fileId);
}

export default async function handler(req: any, res: any): Promise<void> {
  const requestId = String(
    req.headers?.['x-vercel-id'] ||
    req.headers?.['x-request-id'] ||
    `img-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
  );

  let rawFileId = req.query?.fileId;

  // Vercel / Web Standard Request 호환성: req.query에 fileId가 없을 때 req.url 또는 req.originalUrl 파싱
  if (!rawFileId && req.url) {
    try {
      const parsedUrl = new URL(req.url, 'http://localhost');
      rawFileId = parsedUrl.searchParams.get('fileId');
    } catch {
      // ignore url parse error
    }
  }
  if (!rawFileId && req.originalUrl) {
    try {
      const parsedUrl = new URL(req.originalUrl, 'http://localhost');
      rawFileId = parsedUrl.searchParams.get('fileId');
    } catch {
      // ignore url parse error
    }
  }

  const fileId = normalizeDriveFileId(rawFileId);
  const fileIdSuffix = fileId.length >= 6 ? fileId.slice(-6) : fileId;

  console.log('[GOOGLE_DRIVE_PHOTO_REQUEST]', JSON.stringify({
    method: req.method,
    hasFileId: Boolean(fileId),
    fileIdLength: fileId.length,
    fileIdSuffix,
    validationResult: !fileId ? 'MISSING' : isValidDriveFileId(fileId) ? 'VALID' : 'INVALID',
  }));

  logProxyStage(requestId, 'ROUTE_ENTER', { fileIdSuffix, method: req.method });

  try {
    if (req.method !== 'GET') {
      return res.status(405).json({
        ok: false,
        errorCode: 'METHOD_NOT_ALLOWED',
        message: 'GET 요청만 허용됩니다.',
        requestId,
      });
    }

    // 1. FILE_ID_VALIDATION
    if (!fileId) {
      logProxyStage(requestId, 'FILE_ID_VALIDATION', {
        fileIdSuffix: 'EMPTY',
        errorCode: 'MISSING_FILE_ID',
        errorMessage: '사진 파일 ID가 전달되지 않았습니다.',
      });
      return res.status(400).json({
        ok: false,
        errorCode: 'MISSING_FILE_ID',
        message: '사진 파일 ID가 전달되지 않았습니다.',
        failedStage: 'FILE_ID_VALIDATION',
        requestId,
      });
    }

    if (!isValidDriveFileId(fileId)) {
      logProxyStage(requestId, 'FILE_ID_VALIDATION', {
        fileIdSuffix,
        errorCode: 'INVALID_FILE_ID',
        errorMessage: '사진 파일 ID 형식이 올바르지 않습니다.',
      });
      return res.status(400).json({
        ok: false,
        errorCode: 'INVALID_FILE_ID',
        message: '사진 파일 ID 형식이 올바르지 않습니다.',
        failedStage: 'FILE_ID_VALIDATION',
        requestId,
      });
    }

    logProxyStage(requestId, 'FILE_ID_VALIDATION', { fileIdSuffix, status: 200 });

    // 2. ENV_CHECK & ACCESS_TOKEN_REQUEST
    logProxyStage(requestId, 'ENV_CHECK', { fileIdSuffix });

    let accessToken: string;
    try {
      logProxyStage(requestId, 'ACCESS_TOKEN_REQUEST', { fileIdSuffix });
      accessToken = await getGoogleAccessToken();
    } catch (tokenErr: any) {
      const errCode = tokenErr?.errorCode || 'GOOGLE_TOKEN_INVALID';
      const failedStage = tokenErr?.failedStage || 'ACCESS_TOKEN';
      logProxyStage(requestId, 'ERROR', {
        fileIdSuffix,
        errorCode: errCode,
        errorMessage: tokenErr?.message,
      });
      return res.status(tokenErr?.httpStatus || 500).json({
        ok: false,
        errorCode: errCode,
        message: tokenErr?.message || 'Google Drive 인증 토큰 발급에 실패했습니다.',
        failedStage,
        requestId,
      });
    }

    // 3. DRIVE_MEDIA_REQUEST
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?alt=media&supportsAllDrives=true`;

    logProxyStage(requestId, 'DRIVE_MEDIA_REQUEST', { fileIdSuffix, hasAccessToken: Boolean(accessToken) });

    const response = await googleFetchWithTimeout(driveUrl, accessToken, {}, 15000);

    // 4. DRIVE_MEDIA_RESPONSE
    if (!response.ok) {
      const status = response.status;
      let errorCode = 'GOOGLE_PHOTO_FETCH_FAILED';
      let message = `Google Drive에서 이미지를 가져오지 못했습니다: HTTP ${status}`;

      if (status === 401) {
        errorCode = 'GOOGLE_TOKEN_INVALID';
        message = 'Google Drive 인증 토큰이 유효하지 않습니다.';
      } else if (status === 403) {
        errorCode = 'GOOGLE_DRIVE_FILE_FORBIDDEN';
        message = '현재 Google Drive 연결계정으로 사진 파일을 읽을 수 없습니다.';
      } else if (status === 404) {
        errorCode = 'GOOGLE_DRIVE_FILE_NOT_FOUND';
        message = 'Google Drive에서 해당 사진 파일을 찾을 수 없습니다.';
      } else if (status === 429) {
        errorCode = 'GOOGLE_DRIVE_RATE_LIMIT';
        message = 'Google Drive API 사용량 제한이 초과되었습니다.';
      } else if (status >= 500) {
        errorCode = 'GOOGLE_DRIVE_SERVER_ERROR';
        message = `Google Drive 서버 일시 오류가 발생했습니다. (HTTP ${status})`;
      }

      logProxyStage(requestId, 'DRIVE_MEDIA_RESPONSE', {
        fileIdSuffix,
        status,
        errorCode,
        errorMessage: message,
      });

      return res.status(status).json({
        ok: false,
        errorCode,
        message,
        httpStatus: status,
        failedStage: 'DRIVE_MEDIA_RESPONSE',
        requestId,
      });
    }

    // 5. BINARY_VALIDATION
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    let contentType = response.headers.get('content-type') || 'image/jpeg';

    logProxyStage(requestId, 'DRIVE_MEDIA_RESPONSE', {
      fileIdSuffix,
      status: 200,
      contentType,
      contentLength: buffer.length,
    });

    if (buffer.length === 0) {
      logProxyStage(requestId, 'BINARY_VALIDATION', {
        fileIdSuffix,
        errorCode: 'GOOGLE_DRIVE_EMPTY_IMAGE',
        errorMessage: 'Google Drive에서 빈 이미지가 반환되었습니다.',
      });
      return res.status(502).json({
        ok: false,
        errorCode: 'GOOGLE_DRIVE_EMPTY_IMAGE',
        message: 'Google Drive에서 빈 이미지가 반환되었습니다.',
        failedStage: 'BINARY_VALIDATION',
        requestId,
      });
    }

    const isPdf = contentType.toLowerCase().includes('application/pdf') || buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    if (isPdf) {
      const params = new URL(req.url || req.originalUrl || '/', 'http://localhost').searchParams;
      const token = req.query?.pdfToken || params.get('pdfToken');
      if (!verifyPdfToken(fileId, token) || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        return res.status(403).json({ ok: false, message: 'PDF 첨부파일 접근권한이 없습니다.', requestId });
      }
      if (buffer.length > 3 * 1024 * 1024) return res.status(413).json({ ok: false, message: 'PDF 용량 제한을 초과했습니다.', requestId });
      const name = String(req.query?.name || params.get('name') || 'attachment.pdf').slice(0, 180).replace(/[\r\n]/g, '');
      const download = String(req.query?.download || params.get('download') || '') === '1';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Content-Disposition', (download ? 'attachment' : 'inline') + "; filename=\"attachment.pdf\"; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, '%27'));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(buffer);
    }

    if (
      contentType.includes('text/html') ||
      contentType.includes('application/json') ||
      (!contentType.startsWith('image/') && !contentType.startsWith('application/octet-stream'))
    ) {
      logProxyStage(requestId, 'BINARY_VALIDATION', {
        fileIdSuffix,
        contentType,
        errorCode: 'GOOGLE_DRIVE_INVALID_CONTENT_TYPE',
        errorMessage: 'Google Drive에서 유효한 이미지 데이터가 전달되지 않았습니다.',
      });
      return res.status(502).json({
        ok: false,
        errorCode: 'GOOGLE_DRIVE_INVALID_CONTENT_TYPE',
        message: 'Google Drive에서 유효한 이미지 데이터가 전달되지 않았습니다.',
        failedStage: 'BINARY_VALIDATION',
        requestId,
      });
    }

    if (contentType === 'application/octet-stream') {
      contentType = 'image/jpeg';
    }

    logProxyStage(requestId, 'BINARY_VALIDATION', {
      fileIdSuffix,
      status: 200,
      contentType,
      contentLength: buffer.length,
    });

    // 6. RESPONSE_SEND
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=300, stale-while-revalidate=600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Photo-Request-Id', requestId);

    logProxyStage(requestId, 'RESPONSE_SEND', {
      fileIdSuffix,
      status: 200,
      contentType,
      contentLength: buffer.length,
    });

    return res.send(buffer);
  } catch (error: any) {
    logProxyStage(requestId, 'ERROR', {
      fileIdSuffix,
      errorCode: 'GOOGLE_PHOTO_PROXY_FAILED',
      errorMessage: error?.message,
    });

    if (res.headersSent) {
      return;
    }

    return res.status(500).json({
      ok: false,
      errorCode: 'GOOGLE_PHOTO_PROXY_FAILED',
      message: error?.message || '이미지를 서빙하는 중 시스템 오류가 발생했습니다.',
      requestId,
    });
  }
}

