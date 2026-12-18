// Server only.
import { timingSafeEqual } from 'node:crypto';
import { verifyFirebaseToken } from '../bizrouter.js';
import { resolveCaller } from './recipients.js';
import { serviceAccountConfigured } from './gcp.js';

export function parseBody(req: any): any {
  if (!req?.body) return {};
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  return typeof req.body === 'object' ? req.body : {};
}

export function bearer(req: any): string {
  return String(req.headers?.authorization || '').match(/^Bearer (.+)$/i)?.[1] || '';
}

/** Vercel Cron: Authorization: Bearer ${CRON_SECRET} */
export function isCronRequest(req: any): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  const token = bearer(req);
  if (!secret || !token) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function firebaseIdentity(req: any): Promise<any | null> {
  const token = bearer(req);
  if (!token || token.split('.').length !== 3) return null;
  try { return await verifyFirebaseToken(token); } catch { return null; }
}

export async function adminCaller(req: any) {
  const identity = await firebaseIdentity(req);
  if (!identity) return null;
  const caller = await resolveCaller(identity);
  return caller?.isAdmin ? caller : null;
}

export function requireServiceAccount(res: any): boolean {
  if (serviceAccountConfigured()) return true;
  res.status(503).json({ ok: false, code: 'SERVICE_ACCOUNT_MISSING', message: 'Vercel 환경변수 FIREBASE_ADMIN_CLIENT_EMAIL / FIREBASE_ADMIN_PRIVATE_KEY 가 설정되지 않아 서버 알림 발송을 할 수 없습니다.' });
  return false;
}
