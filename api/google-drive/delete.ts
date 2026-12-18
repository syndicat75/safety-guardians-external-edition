/**
 * @file delete.ts
 * @description Google Drive에 업로드된 사진 파일을 파일 ID를 기반으로 드라이브 상에서 삭제 처리합니다.
 *             공유 드라이브(supportsAllDrives=true) 지원 및 driveUtils 공통 유틸리티를 활용합니다.
 */

import { guardApi } from '../../server/apiAuth.js';
import {
  getGoogleAccessToken,
  googleFetchWithTimeout,
  readGoogleResponse,
} from './_lib/driveUtils.js';

function logApiCall(functionName: string, requestId: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] 📁 [GDrive_Delete_API] reqId: "${requestId}" | fn: "${functionName}"`, data ? `| Meta: ${JSON.stringify(data)}` : '');
}

/**
 * Google Drive에 있는 특정 파일 ID의 파일을 삭제합니다.
 */
async function deleteDriveFile(fileId: string, requestId: string): Promise<void> {
  logApiCall('deleteDriveFile', requestId, { fileId });
  const accessToken = await getGoogleAccessToken();
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`;
  
  const response = await googleFetchWithTimeout(url, accessToken, {
    method: 'DELETE',
  }, 10000);

  if (!response.ok && response.status !== 404) {
    const { rawText, data } = await readGoogleResponse(response);
    const errText = data?.error?.message || rawText.slice(0, 200);
    console.error('[DRIVE_FILE_DELETE_ERROR]', { requestId, fileId, status: response.status, errText });
    throw new Error(`Google Drive 파일 삭제 실패: HTTP ${response.status} (${errText})`);
  }
}

export default async function deleteHandler(req: any, res: any): Promise<void> {
  // External Edition: 로그인한 활성 사용자만 호출 가능 (Firebase ID 토큰 검증)
  if (!(await guardApi(req, res))) return;

  const requestId = String(
    req.headers?.['x-vercel-id'] ||
    req.headers?.['x-request-id'] ||
    `del-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
  );

  try {
    logApiCall('deleteHandler', requestId, { method: req.method });
    
    if (req.method !== 'DELETE' && req.method !== 'POST') {
      return res.status(405).json({
        ok: false,
        errorCode: 'METHOD_NOT_ALLOWED',
        message: 'DELETE 또는 POST 요청만 허용됩니다.',
        requestId,
      });
    }

    const fileId = req.body?.fileId || req.query?.fileId;
    
    if (!fileId || typeof fileId !== 'string') {
      return res.status(400).json({
        ok: false,
        errorCode: 'INVALID_FILE_ID',
        message: 'fileId 파라미터가 누락되었거나 유효하지 않습니다.',
        requestId,
      });
    }

    logApiCall('deleteHandler_processing', requestId, { fileId });
    await deleteDriveFile(fileId, requestId);
    
    return res.status(200).json({
      ok: true,
      success: true,
      message: 'Google Drive 파일이 성공적으로 삭제되었습니다.',
      requestId,
    });
  } catch (error: any) {
    console.error('[GDrive_Delete_API_ERR]', {
      requestId,
      message: error?.message,
      stack: error?.stack,
    });

    if (res.headersSent) {
      return;
    }

    return res.status(500).json({
      ok: false,
      errorCode: 'GOOGLE_DRIVE_DELETE_FAILED',
      message: error?.message || '서버 오류로 Google Drive 파일 삭제에 실패했습니다.',
      requestId,
    });
  }
}
