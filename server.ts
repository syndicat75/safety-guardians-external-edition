/**
 * @file server.ts
 * @description 로컬 개발용 Express + Vite 서버 (npm run dev).
 *             운영 배포(Vercel)에서는 api/ 폴더의 서버리스 함수가 같은 핸들러를 사용합니다.
 */

import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import executiveSummaryHandler from './api/executive-summary';
import { ocrChecklist, importTemplate } from './server/aitfDocumentHandlers';

// Google Drive Serverless APIs 연동 라우트 임포트
import oauthStartHandler from './api/google-drive/oauth/start';
import oauthCallbackHandler from './api/google-drive/oauth/callback';
import uploadHandler from './api/google-drive/upload';
import photoHandler from './api/google-drive/photo';
import debugHandler from './api/google-drive/debug';
import testUploadHandler from './api/google-drive/test-upload';
import deleteHandler from './api/google-drive/delete';

import { startLegalCronJob, runLegalExpiryCheckSweep } from './src/utils/legalScheduler';
import { guardApi } from './server/apiAuth.js';
import { safetyCalendarRouter, cronHandler as safetyCalendarCronHandler, pushTestHandler as safetyCalendarPushTestHandler, ackHandler as safetyCalendarAckHandler } from './server/safetyCalendar/handlers';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// JSON 업로드 규격 증강 (Base64 고용량 이미지 수렴용 15MB 확장)
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ limit: '15mb', extended: true }));


/**
 * 서버 API 호출 상황을 콘솔에 공통 포맷으로 출력합니다.
 * 
 * @param apiName 호출 주소명
 * @param payload 전달된 페이로드 객체
 */
function logServerCall(apiName: string, payload?: any): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] 🚀 [BACKEND_CALL] api: "${apiName}"`, payload ? `| Payload info: ${JSON.stringify(payload)}` : '');
}

/**
 * [API Route] 이미지 파일로부터 체크리스트 문항을 자동 추출하는 OCR AI 라우트입니다.
 * 
 * @param req Express 요청 객체 (Base64 형태의 이미지 문자열 포함)
 * @param res Express 응답 객체 (추출된 ChecklistItem 배열 또는 에러 반환)
 */
app.post('/api/ocr-checklist', ocrChecklist);
app.post('/api/self-inspection/import-template', importTemplate);
app.post('/api/executive-summary', executiveSummaryHandler);

/**
 * [API Route] Google Drive OAuth 2.0 연동 시작 라우트
 */
app.get('/api/google-drive/oauth/start', (req, res, next) => {
  Promise.resolve(oauthStartHandler(req, res)).catch(next);
});

/**
 * [API Route] Google Drive OAuth 2.0 동의 콜백 라우트
 */
app.get('/api/google-drive/oauth/callback', (req, res, next) => {
  Promise.resolve(oauthCallbackHandler(req, res)).catch(next);
});

/**
 * [API Route] Google Drive 정기 점검 사진 멀티파트 업로드 라우트
 */
app.post('/api/google-drive/upload', (req, res, next) => {
  Promise.resolve(uploadHandler(req, res)).catch(next);
});

/**
 * [API Route] Google Drive 보관 사진 완전 삭제 라우트
 */
app.delete('/api/google-drive/delete', (req, res, next) => {
  Promise.resolve(deleteHandler(req, res)).catch(next);
});

/**
 * [API Route] Google Drive 보관 사진 뷰어 프록시 라우트
 */
app.get('/api/google-drive/photo', (req, res, next) => {
  Promise.resolve(photoHandler(req, res)).catch(next);
});

/**
 * [API Route] Google Drive 연동 환경변수(존재 여부) 디버그 라우트
 */
app.get('/api/google-drive/debug', (req, res, next) => {
  Promise.resolve(debugHandler(req, res)).catch(next);
});

/**
 * [API Route] Google Drive 연동 기능 자체 진단용 테스트 업로드 라우트
 */
app.get('/api/google-drive/test-upload', (req, res, next) => {
  Promise.resolve(testUploadHandler(req, res)).catch(next);
});

/**
 * [API Route] 법정 검사·교육 수동 만료 점검 실행 및 알림 발송용 진단 엔드포인트
 */
app.post('/api/legal/sweep', async (req, res) => {
  logServerCall('/api/legal/sweep');
  if (!(await guardApi(req, res, { adminOnly: true }))) return;
  try {
    await runLegalExpiryCheckSweep();
    res.json({ success: true, message: '법정 검사·교육 만료 백그라운드 스윕 및 이메일/내부 알림 발송이 수동 가동되었습니다.' });
  } catch (err: any) {
    console.error('[API_LEGAL_SWEEP_ERROR]', err);
    res.status(500).json({ error: '수동 스윕 조치 실패', detail: err.message });
  }
});

/**
 * [API Route] 안전보건캘린더 예약 알림 발송 / 테스트 푸시 / 수신 확인 (Vercel 함수와 동일 핸들러)
 */
app.all('/api/safety-calendar', (req, res, next) => {
  Promise.resolve(safetyCalendarRouter(req, res)).catch(next);
});
app.all('/api/safety-calendar/cron', (req, res, next) => {
  Promise.resolve(safetyCalendarCronHandler(req, res)).catch(next);
});
app.post('/api/safety-calendar/push-test', (req, res, next) => {
  Promise.resolve(safetyCalendarPushTestHandler(req, res)).catch(next);
});
app.post('/api/safety-calendar/ack', (req, res, next) => {
  Promise.resolve(safetyCalendarAckHandler(req, res)).catch(next);
});

/**
 * 서버 구동 및 리스닝을 총괄 진행하는 비동기 함수입니다.
 */
async function startServer() {
  logServerCall('startServerInitiation');

  // 백그라운드 크론 예약 데몬 구동
  startLegalCronJob();

  // Vite 통합 미들웨어 설정
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    console.log('Vite middleware mounted in Development mode.');
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    console.log('Production static client files serving from /dist folder.');
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[` + new Date().toISOString() + `] [Safety Guardians server] Port http://0.0.0.0:${PORT} - booted successfully`);
  });
}

startServer();
