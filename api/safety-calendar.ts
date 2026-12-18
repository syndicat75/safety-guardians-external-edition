/**
 * @file api/safety-calendar.ts
 * @description 안전보건캘린더 API 단일 진입점 (Vercel 함수 수 절약).
 * /api/safety-calendar/{cron|push-test|ack} → vercel.json rewrite 로 ?action= 전달
 */
import { safetyCalendarRouter } from '../server/safetyCalendar/handlers.js';

export default async function handler(req: any, res: any): Promise<void> {
  await safetyCalendarRouter(req, res);
}
