import { createHmac, timingSafeEqual } from 'node:crypto';

export function createPdfToken(fileId: string): string {
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!secret) throw new Error('Google Drive credentials are not configured.');
  return createHmac('sha256', secret).update('safety-guardians-pdf-v1:' + fileId).digest('hex');
}

export function verifyPdfToken(fileId: string, token: unknown): boolean {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(createPdfToken(fileId), 'hex'));
}
