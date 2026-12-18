/**
 * @file server/safetyCalendar/handlers.ts
 * @description 안전보건캘린더 API 처리기 (Vercel 함수 1개: api/safety-calendar.ts 에서 분기)
 *  - cron      : 예약 알림 발송 (Vercel Cron: Authorization: Bearer ${CRON_SECRET} / 관리자 수동 실행: Firebase ID 토큰)
 *  - push-test : 로그인 사용자 본인 기기로 테스트 푸시
 *  - ack       : 서비스워커의 알림 표시·클릭 확인 (발송 접수와 실제 수신·열람 구분)
 */
import { acknowledge, runDispatch, sendTestPush } from './dispatcher.js';
import { adminCaller, firebaseIdentity, isCronRequest, parseBody, requireServiceAccount } from './http.js';
import { serviceAccountConfigured } from './gcp.js';

export async function cronHandler(req: any, res: any): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') { res.status(405).json({ ok: false, message: 'GET/POST only' }); return; }
  let trigger = '';
  if (isCronRequest(req)) trigger = 'cron';
  else {
    const caller = await adminCaller(req).catch(() => null);
    if (caller) trigger = `manual:${caller.accountId || caller.uid}`;
  }
  if (!trigger) { res.status(401).json({ ok: false, code: 'UNAUTHORIZED', message: '인증되지 않은 예약 발송 요청입니다.' }); return; }
  if (!requireServiceAccount(res)) return;
  const summary = await runDispatch(trigger);
  console.log('[SAFETY_CALENDAR_DISPATCH]', JSON.stringify({ ...summary, errors: summary.errors.slice(0, 5) }));
  res.status(summary.ok || summary.skipped ? 200 : 500).json(summary);
}

export async function pushTestHandler(req: any, res: any): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, message: 'POST only' }); return; }
  const identity = await firebaseIdentity(req);
  if (!identity?.uid) { res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', message: '로그인 인증을 다시 확인해 주세요.' }); return; }
  if (!requireServiceAccount(res)) return;
  try {
    const result = await sendTestPush(identity.uid);
    res.status(200).json({ ok: result.ok > 0, ...result });
  } catch (e: any) {
    console.error('[SAFETY_CALENDAR_PUSH_TEST_FAILED]', e);
    res.status(500).json({ ok: false, message: String(e?.message || e).slice(0, 200) });
  }
}

export async function ackHandler(req: any, res: any): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).end(); return; }
  if (!serviceAccountConfigured()) { res.status(204).end(); return; }
  const body = parseBody(req);
  const type = body.type === 'clicked' ? 'clicked' : 'displayed';
  const ok = await acknowledge(String(body.logId || ''), String(body.ack || ''), type).catch(() => false);
  res.status(ok ? 200 : 202).json({ ok });
}

const ROUTES: Record<string, (req: any, res: any) => Promise<void>> = { cron: cronHandler, 'push-test': pushTestHandler, ack: ackHandler };

export async function safetyCalendarRouter(req: any, res: any): Promise<void> {
  // action 이 없으면 Vercel Cron 호출(/api/safety-calendar)로 간주 — cronHandler 가 CRON_SECRET/관리자 토큰을 별도 검증
  const action = String(req.query?.action || '').trim() || 'cron';
  const handler = ROUTES[action];
  if (!handler) { res.status(404).json({ ok: false, message: 'Unknown safety-calendar action' }); return; }
  await handler(req, res);
}
