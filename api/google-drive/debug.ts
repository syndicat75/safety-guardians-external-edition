/**
 * @file debug.ts
 * @description Google Drive 연동용 환경변수의 설정 유무(Boolean 여부)를 안전하게 점검하기 위한 자립형 디버그 서버리스 API 파일입니다.
 *             실제 API Key나 Client Secret 등 민감 데이터 값 자체는 원천적으로 마스킹 처리하여 로그 유출을 방지합니다.
 */
import { guardApi } from '../../server/apiAuth.js';

/**
 * 디버그 API 진입 및 각 단계를 표준 콘솔에 안전하게 로깅합니다.
 * 
 * @param {string} message - 출력할 기본 로그 메시지
 * @param {any} [data] - 세부 동반 메타데이터 객체
 */
function logDebugApi(message: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] 📁 [GDrive_Debug_API] ${message}`, data ? `| Meta: ${JSON.stringify(data)}` : '');
}

/**
 * Google Drive 연동 설정값을 확인하고 환경 변수가 제대로 마운트되었는지 점검하는 Serverless API 핸들러입니다.
 * 
 * @param {any} req - Vercel Serverless Function 요청 객체
 * @param {any} res - Vercel Serverless Function 응답 객체
 * @returns {void}
 */
export default async function handler(req: any, res: any): Promise<void> {
  // External Edition: 관리자만 호출 가능 (Firebase ID 토큰 검증)
  if (!(await guardApi(req, res, { adminOnly: true }))) return;

  try {
    logDebugApi('Verifying Google Drive environment credentials existence.', { method: req.method });

    if (req.method !== 'GET') {
      res.status(405).json({
        ok: false,
        errorCode: 'METHOD_NOT_ALLOWED',
        message: 'Method Not Allowed',
      });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');

    const clientId = process.env.GOOGLE_CLIENT_ID || '';
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
    const refreshToken = process.env.GOOGLE_REFRESH_TOKEN || '';
    const redirectUri = (process.env.GOOGLE_REDIRECT_URI || '').trim();
    const rootFolderId = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '';

    const hasGoogleClientId = !!clientId.trim();
    const hasGoogleClientSecret = !!clientSecret.trim();
    const hasGoogleRefreshToken = !!refreshToken.trim();
    const hasGoogleRedirectUri = !!redirectUri.trim();
    const hasGoogleDriveRootFolderId = !!rootFolderId.trim();

    const allConfigured = 
      hasGoogleClientId && 
      hasGoogleClientSecret && 
      hasGoogleRefreshToken && 
      hasGoogleRedirectUri && 
      hasGoogleDriveRootFolderId;

    res.status(200).json({
      ok: true,
      message: allConfigured 
        ? 'Google Drive 환경변수가 올바르게 설정되었습니다.' 
        : '일부 Google Drive 환경변수가 누락되었습니다.',
      environment: {
        hasGoogleClientId,
        hasGoogleClientSecret,
        hasGoogleRefreshToken,
        hasGoogleRedirectUri,
        hasGoogleDriveRootFolderId,
      },
      values: {
        redirectUri,
        rootFolderIdLength: rootFolderId.length,
      },
      runtime: {
        nodeEnv: process.env.NODE_ENV || 'production',
        time: new Date().toISOString(),
      },
    });
  } catch (error: any) {
    console.error('[GOOGLE_DRIVE_DEBUG_CRASH]', {
      message: error?.message,
      stack: error?.stack,
      name: error?.name,
    });

    res.status(500).json({
      ok: false,
      errorCode: 'GOOGLE_DRIVE_DEBUG_CRASH',
      message: error?.message || String(error),
    });
  }
}
