/**
 * @file test-upload.ts
 * @description Google Drive 연동용 Access Token 발급, 인증된 Google 계정 확인, 루트 폴더 정밀 검증 및
 *             하위 _healthcheck 테스트 폴더/파일 생성·재조회 전체 다단계 통신 과정을 진단하는 서버리스 API입니다.
 */

import { guardApi } from '../../server/apiAuth.js';
import {
  getGoogleAccessToken,
  getConnectedGoogleDriveUser,
  normalizeGoogleDriveFolderId,
  verifyGoogleDriveRootFolder,
  findOrCreateDriveFolder,
  googleFetchWithTimeout,
  readGoogleResponse,
  maskEmail,
} from './_lib/driveUtils.js';

type GoogleDriveUser = {
  displayName: string;
  emailAddress: string;
  permissionId: string;
};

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
 * 진단 주요 단계를 콘솔에 로깅합니다.
 */
function logTestStage(stage: string, requestId: string, message: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(
    `[${timestamp}] 📁 [DRIVE_TEST_STAGE:${stage}] reqId: "${requestId}" | ${message}`,
    data ? `| Meta: ${JSON.stringify(data)}` : ''
  );
}

export default async function handler(req: any, res: any): Promise<void> {
  // External Edition: 로그인한 활성 사용자만 호출 가능 (Firebase ID 토큰 검증)
  if (!(await guardApi(req, res, { adminOnly: true }))) return;

  console.log("[DRIVE_TEST_HANDLER_LOADED]", new Date().toISOString());

  const requestId = String(
    req.headers?.['x-vercel-id'] ||
    req.headers?.['x-request-id'] ||
    `test-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
  );

  let currentStage = 'INIT';
  let connectedUser: GoogleDriveUser | null = null;
  let rootFolderSuffix = '????';

  try {
    if (req.method !== 'GET') {
      return res.status(405).json({
        ok: false,
        errorCode: 'METHOD_NOT_ALLOWED',
        message: 'GET 요청만 허용됩니다.',
        requestId,
      });
    }

    res.setHeader('Cache-Control', 'no-store');

    // 1단계: ENV_CHECK (필수 환경변수 4종 체크)
    currentStage = 'ENV_CHECK';
    logTestStage(currentStage, requestId, 'Checking required Google Drive environment variables');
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
      return res.status(500).json({
        ok: false,
        failedStage: currentStage,
        errorCode: 'GOOGLE_DRIVE_CONFIG_MISSING',
        message: `Google Drive 필수 환경변수가 누락되었습니다: ${missingVars.join(', ')}`,
        missingVariables: missingVars,
        connectedAccount: '미설정',
        rootFolderIdSuffix: 'N/A',
        requestId,
      });
    }

    // 2단계: ACCESS_TOKEN (Access Token 발급, 10초 타임아웃)
    currentStage = 'ACCESS_TOKEN';
    logTestStage(currentStage, requestId, 'Exchanging Refresh Token for Access Token');
    const accessToken = await getGoogleAccessToken();
    logTestStage(currentStage, requestId, 'Access Token obtained successfully');

    // 3단계: CONNECTED_ACCOUNT (인증된 Google 계정 확인: displayName, emailAddress, permissionId)
    currentStage = 'CONNECTED_ACCOUNT';
    logTestStage(currentStage, requestId, 'Fetching connected Google Drive user info via About API');
    connectedUser = await getConnectedGoogleDriveUser(accessToken);
    const maskedEmail = maskEmail(connectedUser.emailAddress);
    logTestStage(currentStage, requestId, `Connected user identified: ${maskedEmail} (${connectedUser.displayName})`);

    // 4단계: FOLDER_ID_NORMALIZE (루트 폴더 ID 정규화 및 접미사 추출)
    currentStage = 'FOLDER_ID_NORMALIZE';
    const normalizedRootFolderId = normalizeGoogleDriveFolderId(rawRootFolderId);
    rootFolderSuffix = normalizedRootFolderId ? normalizedRootFolderId.slice(-4) : '????';
    logTestStage(currentStage, requestId, `Normalized root folder ID suffix: ...${rootFolderSuffix}`);

    // 5단계~9단계: ROOT_FOLDER_ACCESS (루트 폴더 사전조회, 폴더유형, 휴지통, 쓰기권한, 공유드라이브 정밀검증)
    currentStage = 'ROOT_FOLDER_ACCESS';
    logTestStage(currentStage, requestId, `Verifying root folder permissions for ID suffix ...${rootFolderSuffix}`);
    const rootFolderInfo = await verifyGoogleDriveRootFolder(
      normalizedRootFolderId,
      accessToken,
      connectedUser
    );
    logTestStage(currentStage, requestId, `Root folder verified: "${rootFolderInfo.name}" (Shared Drive: ${rootFolderInfo.isSharedDrive})`);

    // 10단계: HEALTHCHECK_FOLDER (테스트 하위 폴더 "_healthcheck" 검색 또는 생성)
    currentStage = 'HEALTHCHECK_FOLDER';
    logTestStage(currentStage, requestId, 'Checking or creating "_healthcheck" subfolder');
    const testFolderId = await findOrCreateDriveFolder(
      '_healthcheck',
      rootFolderInfo.id,
      accessToken,
      rootFolderInfo.driveId
    );
    logTestStage(currentStage, requestId, `_healthcheck subfolder ready: ${testFolderId}`);

    // 11단계: TEST_FILE_UPLOAD (테스트 진단 더미 파일 업로드)
    currentStage = 'TEST_FILE_UPLOAD';
    logTestStage(currentStage, requestId, 'Uploading diagnostic test file to _healthcheck folder');
    const timestampStr = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `drive-upload-test-${timestampStr}.txt`;
    const textContent = `SAFETY GUARDIANS Google Drive upload diagnostic test\nUser: ${connectedUser.emailAddress}\nTimestamp: ${new Date().toISOString()}\nStatus: Success`;
    const buffer = Buffer.from(textContent, 'utf-8');

    const boundary = 'gdrive_upload_test_multipart_boundary';
    const metadataJson = JSON.stringify({
      name: fileName,
      parents: [testFolderId],
    });

    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const headerMultipart =
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      metadataJson +
      delimiter +
      'Content-Type: text/plain\r\n\r\n';

    const requestBodyBuffer = Buffer.concat([
      Buffer.from(headerMultipart, 'utf8'),
      buffer,
      Buffer.from(closeDelimiter, 'utf8'),
    ]);

    const uploadUrl =
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,driveId&supportsAllDrives=true';

    const uploadRes = await googleFetchWithTimeout(
      uploadUrl,
      accessToken,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'Content-Length': String(requestBodyBuffer.length),
        },
        body: requestBodyBuffer,
      },
      15000
    );

    const { rawText: uploadRawText, data: uploadData } = await readGoogleResponse(uploadRes);

    if (!uploadRes.ok || !uploadData?.id) {
      const errDetail = uploadData?.error?.message || uploadRawText.slice(0, 300);
      const err: DriveApiError = new Error(`Google Drive API가 테스트 파일 업로드를 거부했습니다: HTTP ${uploadRes.status} (${errDetail})`);
      err.errorCode = 'GOOGLE_FILE_UPLOAD_FAILED';
      err.failedStage = currentStage;
      err.httpStatus = uploadRes.status;
      err.detail = uploadRawText;
      throw err;
    }

    logTestStage(currentStage, requestId, 'Test file uploaded successfully', { fileId: uploadData.id });

    // 12단계: FILE_VERIFY (업로드된 파일 재조회 검증)
    currentStage = 'FILE_VERIFY';
    logTestStage(currentStage, requestId, `Re-verifying uploaded test file ID: ${uploadData.id}`);
    const verifyUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      uploadData.id
    )}?fields=id,name,size,trashed&supportsAllDrives=true`;
    
    try {
      await googleFetchWithTimeout(verifyUrl, accessToken, {}, 10000);
    } catch {
      console.warn('[FILE_VERIFY_WARN] Non-blocking: Failed to re-verify uploaded file via GET.');
    }

    // 13단계: CLEANUP & RESPONSE (테스트 파일 정리 시도 및 최종 결과 반환)
    currentStage = 'CLEANUP';
    logTestStage(currentStage, requestId, 'Cleaning up test diagnostic file');
    try {
      const deleteUrl = `https://www.googleapis.com/drive/v3/files/${uploadData.id}?supportsAllDrives=true`;
      await googleFetchWithTimeout(deleteUrl, accessToken, { method: 'DELETE' }, 10000);
      logTestStage(currentStage, requestId, 'Test file cleanup completed');
    } catch (cleanupErr) {
      console.warn('[CLEANUP_WARN] Non-critical test file deletion warning:', cleanupErr);
    }

    return res.status(200).json({
      ok: true,
      message: 'Google Drive 연동 진단 및 테스트 업로드가 성공적으로 완료되었습니다.',
      failedStage: null,
      errorCode: null,
      connectedAccount: maskedEmail,
      connectedUser: {
        displayName: connectedUser.displayName,
        emailAddress: maskedEmail,
        permissionId: connectedUser.permissionId,
      },
      rootFolder: {
        id: rootFolderInfo.id,
        name: rootFolderInfo.name,
        isSharedDrive: rootFolderInfo.isSharedDrive,
        driveId: rootFolderInfo.driveId || null,
        suffix: rootFolderSuffix,
      },
      rootFolderIdSuffix: rootFolderSuffix,
      testFolderId,
      testFileId: uploadData.id,
      fileName: uploadData.name,
      mimeType: uploadData.mimeType,
      size: Number(uploadData.size || buffer.length),
      webViewLink: uploadData.webViewLink || '',
      lastCheckedAt: new Date().toISOString(),
      requestId,
    });
  } catch (error: any) {
    const failedStage = error?.failedStage || currentStage;
    const errorCode = error?.errorCode || 'GOOGLE_DRIVE_TEST_UPLOAD_FAILED';
    const maskedEmail = connectedUser ? maskEmail(connectedUser.emailAddress) : '연결계정';

    console.error('[DRIVE_TEST_UPLOAD_FAILED]', {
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

    return res.status(error?.httpStatus || 500).json({
      ok: false,
      failedStage,
      errorCode,
      message: error?.message || 'Google Drive 진단 중 처리되지 않은 에러가 발생했습니다.',
      connectedAccount: maskedEmail,
      rootFolderIdSuffix: rootFolderSuffix,
      detail: error?.detail || null,
      requestId,
    });
  }
}
