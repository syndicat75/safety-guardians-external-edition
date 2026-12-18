/**
 * @file callback.ts
 * @description Google OAuth 2.0 승인 절차 완료 후 전달된 인가 코드(Code)를 
 *             Refresh Token 및 Access Token으로 교환하여 화면에 출력합니다.
 *             Vercel 서버리스 런타임 내 상대 경로 임포트 문제(ESM 확장자 유실 등)를 완전히 예방하기 위해 독자적으로 실행되는 자립형 코드로 작성되었습니다.
 * 
 * *경고 및 보안 안내*:
 * 이 콜백 화면은 Refresh Token을 화면에 직접 노출합니다. 초기 인프라 셋업 목적의 특수 API이며,
 * Vercel 배포 시 복사하여 환경변수에 등록한 후에는 주석처리하거나 접근을 차단하는 것이 보안상 권장됩니다.
 */

/**
 * API 호출 및 주요 단계를 표준 콘솔에 기록합니다.
 * 
 * @param {string} message - 기록할 로그 메시지
 * @param {any} [data] - 동반 기록할 추가 메타데이터 정보 객체
 */
function logCallbackApi(message: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] 📁 [GDrive_Callback_API] ${message}`, data ? `| Meta: ${JSON.stringify(data)}` : '');
}

/**
 * Google OAuth 2.0 인가 코드 콜백 처리 및 리프레시 토큰 교환 Serverless API 핸들러입니다.
 * 
 * @param {any} req - Vercel Serverless Function 요청 객체
 * @param {any} res - Vercel Serverless Function 응답 객체
 * @returns {Promise<void>}
 */
export default async function handler(req: any, res: any): Promise<void> {
  logCallbackApi('Processing callback request', { 
    method: req.method, 
    query: { ...req.query, code: req.query.code ? 'PRESENT' : 'MISSING' } 
  });

  if (req.method !== 'GET') {
    res.status(405).send('Method Not Allowed');
    return;
  }

  const code = req.query.code;
  if (!code) {
    console.error('[OAUTH_CALLBACK_ERROR] Auth code is missing in callback.');
    res.status(400).send('<h1>승인 에러</h1><p>Google Auth 인가 코드가 누락되었습니다.</p>');
    return;
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    console.error('[OAUTH_CALLBACK_ENV_MISSING] Essential credentials not configured.');
    res.status(500).json({
      error: 'Google OAuth 자격 정보 환경변수가 설정되지 않았습니다.',
      missing: {
        GOOGLE_CLIENT_ID: !clientId,
        GOOGLE_CLIENT_SECRET: !clientSecret,
        GOOGLE_REDIRECT_URI: !redirectUri,
      },
    });
    return;
  }

  try {
    console.log('Exchanging authorization code for OAuth tokens...');
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code: String(code),
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }).toString(),
    });

    if (!tokenResponse.ok) {
      const errText = await tokenResponse.text();
      console.error('[TOKEN_EXCHANGE_FAILED]', errText);
      res.status(500).send(`<h1>토큰 교환 실패</h1><pre>${errText}</pre>`);
      return;
    }

    const tokenData = await tokenResponse.json() as any;
    const { refresh_token } = tokenData;

    // 사용자 화면 제공용 HTML 구성 (Safety Guardians 스타일 적용)
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    
    if (refresh_token) {
      logCallbackApi('Successfully retrieved refresh token');
      res.send(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Google Drive API 연동 승인 완료</title>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
          <style>
            body {
              font-family: 'Inter', -apple-system, sans-serif;
              background-color: #f9fafb;
              color: #1f2937;
              display: flex;
              align-items: center;
              justify-content: center;
              min-height: 100vh;
              margin: 0;
              padding: 20px;
            }
            .card {
              background: white;
              padding: 40px;
              border-radius: 12px;
              box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
              max-width: 600px;
              width: 100%;
              box-sizing: border-box;
            }
            .header {
              text-align: center;
              margin-bottom: 30px;
            }
            .logo {
              font-size: 24px;
              font-weight: 700;
              color: #10b981;
              letter-spacing: -0.05em;
              margin-bottom: 10px;
            }
            h1 {
              font-size: 20px;
              font-weight: 600;
              margin: 0;
              color: #111827;
            }
            .p-desc {
              font-size: 14px;
              color: #4b5563;
              line-height: 1.6;
              margin-bottom: 24px;
            }
            .token-box {
              background-color: #f3f4f6;
              border: 1px solid #e5e7eb;
              border-radius: 8px;
              padding: 16px;
              margin-bottom: 24px;
              position: relative;
            }
            .token-label {
              font-size: 11px;
              text-transform: uppercase;
              color: #6b7280;
              font-weight: 600;
              margin-bottom: 8px;
              letter-spacing: 0.05em;
            }
            .token-value {
              font-family: 'JetBrains Mono', monospace;
              font-size: 13px;
              color: #059669;
              word-break: break-all;
              user-select: all;
              padding: 10px;
              background: #ffffff;
              border: 1px solid #e5e7eb;
              border-radius: 6px;
            }
            .instruction {
              font-size: 13px;
              line-height: 1.6;
              color: #374151;
              background-color: #ecfdf5;
              border-left: 4px solid #10b981;
              padding: 12px 16px;
              border-radius: 0 8px 8px 0;
              margin-bottom: 24px;
            }
            .btn-copy {
              display: block;
              width: 100%;
              background-color: #111827;
              color: white;
              border: none;
              padding: 12px;
              border-radius: 6px;
              font-weight: 500;
              cursor: pointer;
              text-align: center;
              font-size: 14px;
              transition: background-color 0.2s;
            }
            .btn-copy:hover {
              background-color: #1f2937;
            }
            .warning-footer {
              font-size: 11px;
              color: #9ca3af;
              text-align: center;
              margin-top: 30px;
              line-height: 1.4;
            }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="header">
              <div class="logo">🛡️ SAFETY GUARDIANS</div>
              <h1>Google Drive 연동 인증 성공</h1>
            </div>
            
            <p class="p-desc">구글 드라이브 업로드 처리를 지속하기 위한 리프레시 토큰(Refresh Token)이 발급되었습니다. 이 값을 운영 환경변수에 등록해 주십시오.</p>
            
            <div class="instruction">
              <strong>다음 단계를 진행해 주십시오:</strong><br>
              1. 아래 토큰 문자열을 전체 복사합니다.<br>
              2. Vercel 대시보드 프로젝트 설정의 Environment Variables 메뉴로 이동합니다.<br>
              3. 변수명 <code>GOOGLE_REFRESH_TOKEN</code>으로 값을 추가한 후 재배포해 주십시오.
            </div>

            <div class="token-box">
              <div class="token-label">GOOGLE_REFRESH_TOKEN 발급값</div>
              <div class="token-value" id="refreshToken">${refresh_token}</div>
            </div>

            <button class="btn-copy" onclick="copyToken()">토큰 복사하기</button>

            <div class="warning-footer">
              *보안 경고: 이 화면은 기밀 정보인 리프레시 토큰을 노출합니다. 환경변수 등록이 끝난 후에는 더 이상 접근할 수 없도록 callback API 접근을 차단하거나 주석 처리할 것을 권장합니다.
            </div>
          </div>

          <script>
            function copyToken() {
              const text = document.getElementById('refreshToken').innerText;
              navigator.clipboard.writeText(text).then(function() {
                alert('리프레시 토큰이 클립보드에 복사되었습니다.');
              }, function(err) {
                alert('복사 실패: ' + err);
              });
            }
          </script>
        </body>
        </html>
      `);
    } else {
      console.warn('[OAUTH_CALLBACK_NO_REFRESH_TOKEN] Token received but Refresh Token is missing. Maybe consent was already given.');
      res.send(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Google Drive API - 추가 승인 필요</title>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
          <style>
            body {
              font-family: 'Inter', -apple-system, sans-serif;
              background-color: #fdf2f2;
              color: #1f2937;
              display: flex;
              align-items: center;
              justify-content: center;
              min-height: 100vh;
              margin: 0;
              padding: 20px;
            }
            .card {
              background: white;
              padding: 40px;
              border-radius: 12px;
              box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
              max-width: 550px;
              width: 100%;
              box-sizing: border-box;
              border-top: 4px solid #ef4444;
            }
            .header h1 {
              font-size: 18px;
              color: #b91c1c;
              margin-top: 0;
            }
            p {
              font-size: 14px;
              line-height: 1.6;
              color: #4b5563;
            }
            .action-btn {
              display: inline-block;
              background-color: #ef4444;
              color: white;
              padding: 10px 20px;
              text-decoration: none;
              border-radius: 6px;
              font-weight: 500;
              font-size: 14px;
              margin-top: 15px;
            }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="header">
              <h1>리프레시 토큰(Refresh Token) 발급 누락</h1>
            </div>
            <p>Access Token은 갱신되었으나 리프레시 토큰이 반환되지 않았습니다. 이미 해당 구글 계정으로 승인이 이루어진 경우 구글에서 리프레시 토큰을 다시 제공하지 않습니다.</p>
            <p><strong>해결 방법:</strong></p>
            <p>1. 구글 계정 설정 -> 보안 -> 타사 앱 액세스에서 'SAFETY GUARDIANS' 또는 생성한 앱의 권한 승인을 명시적으로 취소합니다.<br>
            2. 아래 버튼을 눌러 다시 동의 절차를 진행해 주십시오. (이때 승인 화면에 동의 체크박스가 반드시 체크되어야 하며, <code>prompt=consent</code>를 통해 새로 동의를 얻어야 합니다.)</p>
            <a href="/api/google-drive/oauth/start" class="action-btn">다시 처음부터 인증하기</a>
          </div>
        </body>
        </html>
      `);
    }
  } catch (error: any) {
    console.error('Error during token callback processing:', error);
    res.status(500).send(`<h1>서버 장애 발생</h1><pre>${error.message || error}</pre>`);
  }
}
