/**
 * @file start.ts
 * @description Google Drive 연동을 위해 사용자를 Google OAuth 2.0 승인 동의 화면으로 리다이렉트합니다.
 *             Vercel 서버리스 런타임 내 모듈 로딩 문제를 원천 봉쇄하기 위해 어떤 외부 로컬 모듈도 임포트하지 않는 독립 실행형으로 작동합니다.
 */

/**
 * API 호출 및 주요 단계를 표준 콘솔에 기록합니다.
 * 
 * @param {string} message - 기록할 로그 메시지
 * @param {any} [data] - 동반 기록할 추가 메타데이터 정보 객체
 */
function logStartApi(message: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] 📁 [GDrive_Start_API] ${message}`, data ? `| Meta: ${JSON.stringify(data)}` : '');
}

/**
 * Google OAuth 동의 화면 요청을 시작하는 Serverless API 핸들러입니다.
 * 
 * @param {any} req - Vercel Serverless Function 요청 객체
 * @param {any} res - Vercel Serverless Function 응답 객체
 * @returns {void}
 */
export default function handler(req: any, res: any): void {
  try {
    logStartApi('Processing request', { method: req.method, query: req.query });

    if (req.method !== 'GET') {
      res.status(405).json({
        ok: false,
        error: 'Method Not Allowed',
        method: req.method,
      });
      return;
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri = (process.env.GOOGLE_REDIRECT_URI || '').trim();

    const missing: string[] = [];
    if (!clientId) missing.push('GOOGLE_CLIENT_ID');
    if (!redirectUri) missing.push('GOOGLE_REDIRECT_URI');

    if (missing.length > 0) {
      logStartApi('Missing environment variables', { missing });
      res.status(500).json({
        ok: false,
        error: 'Missing Google OAuth environment variables',
        missing,
        envCheck: {
          hasGoogleClientId: !!clientId,
          hasGoogleRedirectUri: !!redirectUri,
        },
        hint: 'Vercel Environment Variables에 Production 값 추가 후 Redeploy 하세요.',
      });
      return;
    }

    const scope = process.env.GOOGLE_DRIVE_SCOPE || 'https://www.googleapis.com/auth/drive.file';

    const params = new URLSearchParams({
      client_id: clientId!,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      scope: scope,
    });

    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;

    logStartApi('Redirecting user to Google Auth screen', { authUrl });
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 302;
    res.setHeader('Location', authUrl);
    res.end();
  } catch (error: any) {
    console.error('[GOOGLE_DRIVE_OAUTH_START_CRASH]', {
      message: error?.message,
      stack: error?.stack,
      name: error?.name,
    });

    res.status(500).json({
      ok: false,
      error: 'GOOGLE_DRIVE_OAUTH_START_CRASH',
      message: error?.message || String(error),
    });
  }
}
