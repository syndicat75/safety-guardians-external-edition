// Server only: never import from a browser bundle.
/**
 * @file gcp.ts
 * @description 서비스 계정 기반 Google API 호출 (Firestore REST · FCM HTTP v1).
 *  firebase-admin 대신 Node 내장 crypto 로 OAuth2 JWT 를 서명합니다.
 *  (기존 server/bizrouter.ts 와 동일하게 런타임 의존성 충돌을 피하기 위함)
 *
 *  필요한 Vercel 환경변수 (서버 전용, 기존 .env.example 에 정의된 이름 사용)
 *   - FIREBASE_ADMIN_PROJECT_ID   (미설정 시 VITE_FIREBASE_PROJECT_ID)
 *   - FIREBASE_DATABASE_ID        (미설정 시 "(default)")
 *   - FIREBASE_ADMIN_CLIENT_EMAIL
 *   - FIREBASE_ADMIN_PRIVATE_KEY  (줄바꿈은 \n 으로 입력 가능)
 */
import { createSign, createHash } from 'node:crypto';
import { FIREBASE_PROJECT_ID, FIREBASE_DATABASE_ID } from '../firebaseEnv.js';

export const DATABASE_ID = FIREBASE_DATABASE_ID;
export const PROJECT_ID = FIREBASE_PROJECT_ID;
const SCOPES = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging';
// 로컬 검증용: FIRESTORE_EMULATOR_HOST 가 설정된 경우에만 에뮬레이터·테스트용 FCM 주소를 사용합니다.
const EMULATOR = (process.env.FIRESTORE_EMULATOR_HOST || '').trim();
const DOCS_BASE = EMULATOR
  ? `http://${EMULATOR}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`
  : `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;
const FCM_ENDPOINT = EMULATOR && process.env.FCM_SEND_ENDPOINT_OVERRIDE
  ? process.env.FCM_SEND_ENDPOINT_OVERRIDE
  : `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`;

export class ConfigError extends Error {}

let cachedToken: { token: string; exp: number } | null = null;

export function serviceAccountConfigured(): boolean {
  if (EMULATOR) return true;
  return !!(PROJECT_ID && process.env.FIREBASE_ADMIN_CLIENT_EMAIL?.trim() && process.env.FIREBASE_ADMIN_PRIVATE_KEY?.trim());
}

async function accessToken(): Promise<string> {
  if (EMULATOR) return 'owner';
  if (cachedToken && Date.now() < cachedToken.exp - 60_000) return cachedToken.token;
  const email = process.env.FIREBASE_ADMIN_CLIENT_EMAIL?.trim();
  let key = process.env.FIREBASE_ADMIN_PRIVATE_KEY?.trim();
  if (!email || !key) throw new ConfigError('FIREBASE_ADMIN_CLIENT_EMAIL / FIREBASE_ADMIN_PRIVATE_KEY 환경변수가 설정되지 않았습니다.');
  if (key.startsWith('"') && key.endsWith('"')) key = key.slice(1, -1);
  key = key.replace(/\\n/g, '\n');
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({ iss: email, scope: SCOPES, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  const jwt = unsigned + '.' + signer.sign(key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new ConfigError(`서비스 계정 인증 실패 (HTTP ${res.status}). 서비스 계정 키를 확인해 주세요.`);
  const body: any = await res.json();
  cachedToken = { token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cachedToken.token;
}

export function sha1(s: string): string {
  return createHash('sha1').update(s).digest('hex');
}

// ---------------------------------------------------------------- Firestore value codec
export function decodeValue(v: any): any {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  if ('referenceValue' in v) return v.referenceValue;
  return null;
}
export function decodeFields(fields: Record<string, any>): any {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}
export function encodeValue(v: any): any {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') return { mapValue: { fields: encodeFields(v) } };
  return { stringValue: String(v) };
}
export function encodeFields(o: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = encodeValue(v);
  return out;
}

async function gfetch(url: string, init: RequestInit = {}, timeoutMs = 15000): Promise<Response> {
  const token = await accessToken();
  return fetch(url, {
    ...init,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export interface FsDoc<T = any> { id: string; path: string; updateTime: string; data: T }

function docFromResponse(d: any): FsDoc {
  const path = String(d.name || '');
  return { id: path.split('/').pop() || '', path, updateTime: d.updateTime, data: decodeFields(d.fields || {}) };
}

export type FieldFilter = [field: string, op: 'EQUAL' | 'GREATER_THAN_OR_EQUAL' | 'LESS_THAN_OR_EQUAL' | 'IN' | 'ARRAY_CONTAINS', value: any];

const quotePath = (f: string) => f.split('.').map(p => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(p) ? p : '`' + p.replace(/`/g, '\\`') + '`')).join('.');

/**
 * 구조화 질의 (필요 필드만 select, 페이지 단위로 전체 조회)
 * orderField: 범위 필터가 있으면 해당 필드를 지정해야 합니다.
 */
export async function runQuery(collectionId: string, filters: FieldFilter[], select: string[] | null, options: { orderField?: string; pageSize?: number; maxDocs?: number } = {}): Promise<FsDoc[]> {
  const pageSize = options.pageSize || 300;
  const maxDocs = options.maxDocs || 5000;
  const out: FsDoc[] = [];
  let cursor: any[] | null = null;
  const orderBy: any[] = [];
  if (options.orderField) orderBy.push({ field: { fieldPath: quotePath(options.orderField) }, direction: 'ASCENDING' });
  orderBy.push({ field: { fieldPath: '__name__' }, direction: 'ASCENDING' });
  const where = filters.length === 0 ? undefined : (() => {
    const fs = filters.map(([field, op, value]) => ({ fieldFilter: { field: { fieldPath: quotePath(field) }, op, value: encodeValue(value) } }));
    return fs.length === 1 ? fs[0] : { compositeFilter: { op: 'AND', filters: fs } };
  })();
  while (out.length < maxDocs) {
    const structuredQuery: any = { from: [{ collectionId }], orderBy, limit: pageSize };
    if (where) structuredQuery.where = where;
    if (select) structuredQuery.select = { fields: [...new Set([...select])].map(f => ({ fieldPath: quotePath(f) })) };
    if (cursor) structuredQuery.startAt = { values: cursor, before: false };
    const res = await gfetch(`${DOCS_BASE}:runQuery`, { method: 'POST', body: JSON.stringify({ structuredQuery }) }, 25000);
    if (!res.ok) throw new Error(`Firestore 질의 실패 ${collectionId} (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
    const rows: any[] = await res.json();
    const docs = rows.filter(r => r.document).map(r => docFromResponse(r.document));
    out.push(...docs);
    if (docs.length < pageSize) break;
    const last = rows.filter(r => r.document).pop().document;
    cursor = [];
    if (options.orderField) cursor.push(last.fields?.[options.orderField] ?? { nullValue: null });
    cursor.push({ referenceValue: last.name });
  }
  return out;
}

export async function batchGet(paths: string[], mask?: string[]): Promise<Map<string, FsDoc>> {
  const out = new Map<string, FsDoc>();
  const unique = [...new Set(paths)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const body: any = { documents: chunk.map(p => `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${p}`) };
    if (mask) body.mask = { fieldPaths: mask.map(quotePath) };
    const res = await gfetch(`${DOCS_BASE}:batchGet`, { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`Firestore batchGet 실패 (HTTP ${res.status})`);
    const rows: any[] = await res.json();
    for (const r of rows) if (r.found) {
      const d = docFromResponse(r.found);
      out.set(d.path.split('/documents/')[1], d);
    }
  }
  return out;
}

export async function getDocument(path: string): Promise<FsDoc | null> {
  const res = await gfetch(`${DOCS_BASE}/${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore 조회 실패 ${path} (HTTP ${res.status})`);
  return docFromResponse(await res.json());
}

export interface WriteOp {
  path: string;
  data?: Record<string, any>;
  /** 지정 시 해당 필드만 갱신 (merge) */
  mask?: string[];
  delete?: boolean;
  precondition?: { exists?: boolean; updateTime?: string };
}

/** 원자적 commit. 전제조건(precondition) 불일치 시 { ok:false, conflict:true } */
export async function commit(writes: WriteOp[]): Promise<{ ok: boolean; conflict: boolean; status: number }> {
  const body = {
    writes: writes.map(w => {
      const name = `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${w.path}`;
      const op: any = w.delete ? { delete: name } : { update: { name, fields: encodeFields(w.data || {}) } };
      if (w.mask) op.updateMask = { fieldPaths: w.mask.map(quotePath) };
      if (w.precondition) op.currentDocument = w.precondition;
      return op;
    }),
  };
  const res = await gfetch(`${DOCS_BASE}:commit`, { method: 'POST', body: JSON.stringify(body) });
  if (res.ok) return { ok: true, conflict: false, status: res.status };
  const text = await res.text();
  const conflict = res.status === 409 || /FAILED_PRECONDITION|ALREADY_EXISTS/i.test(text);
  if (!conflict) console.error('[SAFETY_CALENDAR_COMMIT_FAILED]', res.status, text.slice(0, 300));
  return { ok: false, conflict, status: res.status };
}

// ---------------------------------------------------------------- FCM HTTP v1
export interface FcmResult { ok: boolean; invalidToken: boolean; retryable: boolean; error?: string }

export async function sendFcm(token: string, data: Record<string, string>, link: string): Promise<FcmResult> {
  const message = {
    token,
    data,
    webpush: {
      headers: { Urgency: 'high', TTL: '86400' },
      fcm_options: { link },
    },
  };
  let res: Response;
  try {
    res = await gfetch(FCM_ENDPOINT, { method: 'POST', body: JSON.stringify({ message }) }, 10000);
  } catch (e: any) {
    return { ok: false, invalidToken: false, retryable: true, error: 'NETWORK:' + String(e?.message || e).slice(0, 80) };
  }
  if (res.ok) return { ok: true, invalidToken: false, retryable: false };
  const text = await res.text();
  const code = (text.match(/"errorCode"\s*:\s*"([A-Z_]+)"/) || text.match(/"status"\s*:\s*"([A-Z_]+)"/) || [])[1] || String(res.status);
  const invalidToken = res.status === 404 || code === 'UNREGISTERED' || (res.status === 400 && /registration token|INVALID_ARGUMENT/i.test(text) && /token/i.test(text));
  const retryable = res.status === 429 || res.status >= 500 || code === 'UNAVAILABLE' || code === 'INTERNAL' || code === 'QUOTA_EXCEEDED';
  return { ok: false, invalidToken, retryable, error: code };
}
