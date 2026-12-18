// Server only: never import from a browser bundle.
/**
 * @file bizrouter.ts (External Edition: 범용 AI 게이트웨이 클라이언트)
 * @description OpenAI 호환 Chat Completions API(OpenAI, OpenRouter, Azure OpenAI 호환 프록시, 사내 게이트웨이 등)를
 *  서버에서만 호출합니다. 모든 접속 정보는 서버 환경변수로 관리하며 브라우저에 노출되지 않습니다.
 *   - AI_API_BASE_URL   예) https://api.openai.com/v1  ,  https://openrouter.ai/api/v1
 *   - AI_API_KEY        게이트웨이 API 키 (서버 전용, VITE_ 접두사 금지)
 *   - AI_MODEL          텍스트/이미지 분석 모델 ID (예: gpt-4o-mini)
 *   - AI_PDF_MODEL      PDF 분석 모델 ID (선택, 미설정 시 AI_MODEL)
 *   - AI_PDF_API_STYLE  openai(기본: chat/completions + file 파트) | anthropic(/messages + document 파트)
 *  AI 환경변수가 없으면 AI 기능만 "미설정" 안내를 반환하고 나머지 기능은 정상 동작합니다.
 */
import { verify, createPublicKey } from 'node:crypto';
import { FIREBASE_PROJECT_ID, FIREBASE_DATABASE_ID } from './firebaseEnv.js';

const PROJECT = FIREBASE_PROJECT_ID;
const DATABASE = FIREBASE_DATABASE_ID;
export function aiBaseUrl(): string {
  return String(process.env.AI_API_BASE_URL || '').trim().replace(/\/+$/, '');
}
export function aiConfigured(): boolean {
  return !!(aiBaseUrl() && process.env.AI_API_KEY?.trim());
}
const MAX_FILE_BASE64 = 5_500_000;
export class AiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export function failAI(res: any, error: unknown) {
  const e = error instanceof AiError ? error : new AiError(502, 'AI_REQUEST_FAILED', 'AI 요청을 처리하지 못했습니다.');
  console.error('[AI_ERROR]', { status: e.status, code: e.code });
  return res.status(e.status).json({ ok: false, code: e.code, message: e.message, error: e.message });
}
// Firebase ID token verification: official RS256, issuer, audience and time claims.
// Native cryptography avoids the runtime dependency conflict.
const CERT_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cachedCerts: Record<string, string> = {};
let certExpiry = 0;
export async function verifyFirebaseToken(token: string) {
  const parts = token.split('.');
  if (token.length > 16384 || parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) throw Error('malformed token');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const now = Math.floor(Date.now() / 1000);
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.kid.length > 128) throw Error('invalid header');
  if (!PROJECT) throw Error('firebase project not configured');
  if (claims?.aud !== PROJECT || claims.iss !== 'https://securetoken.google.com/' + PROJECT ||
      typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128 ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
      !Number.isSafeInteger(claims.iat) || claims.iat > now ||
      !Number.isSafeInteger(claims.auth_time) || claims.auth_time > now) throw Error('invalid claims');
  if (Date.now() >= certExpiry || !Object.hasOwn(cachedCerts, header.kid)) {
    const response = await fetch(CERT_URL, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error('certificate request failed');
    const certificates = await response.json();
    if (!certificates || typeof certificates !== 'object' || Array.isArray(certificates)) throw Error('invalid certificates');
    cachedCerts = certificates;
    const maxAge = Number(response.headers.get('cache-control')?.match(/max-age=(\d+)/i)?.[1] || 0);
    certExpiry = Date.now() + Math.min(maxAge, 86400) * 1000;
  }
  const cert = Object.hasOwn(cachedCerts, header.kid) ? cachedCerts[header.kid] : null;
  if (typeof cert !== 'string' || !verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1], 'ascii'), createPublicKey(cert), Buffer.from(parts[2], 'base64url'))) throw Error('invalid signature');
  return { ...claims, uid: claims.sub };
}
export async function authorizeAI(req: any, allowExecutive = false) {
  const token = String(req.headers?.authorization || '').match(/^Bearer (.+)$/i)?.[1];
  if (!token) throw new AiError(401, 'AUTH_REQUIRED', 'Google 계정으로 로그인한 후 이용해 주세요.');
  let identity;
  try {
    identity = await verifyFirebaseToken(token);
  } catch {
    throw new AiError(401, 'AUTH_REQUIRED', '로그인 인증을 다시 확인해 주세요.');
  }
  if (identity.firebase?.sign_in_provider !== 'google.com' || identity.email_verified !== true || typeof identity.email !== 'string' || !identity.email) {
    throw new AiError(403, 'AUTH_REQUIRED', '확인된 Google 계정으로 로그인해 주세요.');
  }
  // External Edition: 이메일 하드코딩 없음. users/{uid} 프로필의 역할·활성 상태를 사용자 본인 토큰으로 조회(보안 규칙 적용)합니다.
  const url = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/' + encodeURIComponent(DATABASE) + '/documents/users/' + encodeURIComponent(identity.uid);
  const reply = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000) });
  if (!reply.ok) throw new AiError(403, 'AUTH_FORBIDDEN', 'AI 기능 사용 권한을 확인하지 못했습니다.');
  const fields = (await reply.json())?.fields || {};
  const roles = allowExecutive ? ['admin', 'super_admin', 'executive_viewer'] : ['admin', 'super_admin'];
  if (fields.isActive?.booleanValue !== true || !roles.includes(fields.role?.stringValue)) {
    throw new AiError(403, 'AUTH_FORBIDDEN', 'AI 기능 사용 권한이 없습니다.');
  }
}
function key() {
  const value = process.env.AI_API_KEY?.trim();
  if (!value || !aiBaseUrl()) throw new AiError(503, 'AI_NOT_CONFIGURED', 'AI 기능이 설정되지 않았습니다. 관리자가 AI_API_BASE_URL / AI_API_KEY / AI_MODEL 환경변수를 등록하면 사용할 수 있습니다.');
  return value;
}
async function router(path: '/models' | '/chat/completions' | '/messages', body?: unknown) {
  let response: Response;
  try {
    const apiKey = key();
    response = await fetch(aiBaseUrl() + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(body === undefined ? 10000 : 65000),
    });
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(504, 'AI_TIMEOUT', 'AI 서버 연결이 지연되거나 실패했습니다.');
  }
  if (!response.ok) {
    const status = response.status;
    if (status === 401 || status === 403) throw new AiError(403, 'AI_AUTH_ERROR', 'AI_API_KEY 또는 모델 사용 권한을 확인해 주세요.');
    if (status === 402 || status === 429) throw new AiError(429, 'AI_QUOTA_EXCEEDED', 'AI 사용 한도 또는 요청 제한에 도달했습니다.');
    if (status === 404) throw new AiError(502, 'AI_MODEL_ERROR', '요청한 AI 모델을 사용할 수 없습니다. AI_MODEL 값을 확인해 주세요.');
    throw new AiError(502, 'AI_UPSTREAM_ERROR', 'AI 서버에서 요청을 처리하지 못했습니다. (HTTP ' + status + ')');
  }
  try { return await response.json(); } catch { throw new AiError(502, 'AI_INVALID_RESPONSE', 'AI 응답 형식이 올바르지 않습니다.'); }
}
type Mode = 'text' | 'image' | 'pdf';
async function selectModel(mode: Mode) {
  const configured = (mode === 'pdf' ? (process.env.AI_PDF_MODEL || process.env.AI_MODEL) : process.env.AI_MODEL)?.trim();
  if (configured) return configured;
  // AI_MODEL 미설정 시: 게이트웨이 모델 목록(/models)에서 호환 모델을 자동 선택합니다.
  const catalog = await router('/models');
  const list: any[] = Array.isArray(catalog?.data) ? catalog.data : [];
  const preferred = mode === 'pdf'
    ? ['gpt-4o-mini', 'openai/gpt-4o-mini', 'gpt-4.1-mini', 'openai/gpt-4.1-mini']
    : ['gpt-4o-mini', 'openai/gpt-4o-mini', 'gpt-4.1-mini', 'openai/gpt-4.1-mini', 'google/gemini-2.5-flash'];
  for (const id of preferred) {
    const m = list.find(x => x?.id === id);
    if (!m) continue;
    if (Array.isArray(m.output_modalities) && !m.output_modalities.includes('text')) continue;
    if (mode === 'image' && Array.isArray(m.input_modalities) && !m.input_modalities.includes('image')) continue;
    return id;
  }
  throw new AiError(502, 'AI_MODEL_ERROR', '사용 가능한 AI 모델을 찾지 못했습니다. AI_MODEL 환경변수에 모델 ID를 지정해 주세요.');
}
function parseFile(value: unknown, mime = 'image/jpeg') {
  if (typeof value !== 'string' || !value || value.length > MAX_FILE_BASE64) {
    throw new AiError(400, 'INVALID_FILE', '파일이 비어 있거나 업로드 용량 한도를 초과했습니다.');
  }
  const m = value.match(/^data:([^;,]+);base64,([\s\S]+)$/);
  const data = (m ? m[2] : value).replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new AiError(400, 'INVALID_FILE', '파일 인코딩이 올바르지 않습니다.');
  return { data, mime: (m ? m[1] : mime).toLowerCase() };
}
function resultText(body: any, pdf = false) {
  const choice = body?.choices?.[0];
  const stop = pdf ? body?.stop_reason : choice?.finish_reason;
  if (stop === 'length' || stop === 'max_tokens') throw new AiError(502, 'AI_OUTPUT_LIMIT', 'AI 출력 토큰 한도에 도달했습니다. 보고서 생성 범위를 줄여 다시 시도해 주세요.');
  if (stop === 'content_filter' || stop === 'refusal') throw new AiError(502, 'AI_CONTENT_BLOCKED', 'AI가 콘텐츠 정책에 따라 응답을 중단했습니다. 입력 내용을 확인해 주세요.');
  const raw = pdf ? body?.content : choice?.message?.content;
  const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n') : '';
  if (!text.trim()) throw new AiError(502, 'AI_EMPTY_RESPONSE', 'AI가 빈 응답을 반환했습니다.');
  return text.trim();
}
export async function generateAITF(options: { prompt: string; system: string; file?: { value: unknown; mime: string; name?: string }; schema?: object }) {
  let mode: Mode = 'text';
  let image: { data: string; mime: string } | undefined;
  let pdf: { data: string; mime: string } | undefined;
  let prompt = options.prompt;
  if (options.file) {
    const f = parseFile(options.file.value, options.file.mime);
    const name = options.file.name || '';
    if (f.mime === 'application/pdf' || /\.pdf$/i.test(name)) { mode = 'pdf'; pdf = f; }
    else if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(f.mime)) { mode = 'image'; image = f; }
    else if (/\.xlsx?$/i.test(name) || /spreadsheet|excel/.test(f.mime)) {
      const XLSX = await import('xlsx');
      const book = XLSX.read(Buffer.from(f.data, 'base64'), { type: 'buffer' });
      const text = book.SheetNames.map(n => '[' + n + ']\n' + XLSX.utils.sheet_to_csv(book.Sheets[n])).join('\n\n');
      if (!text.trim() || text.length > 180000) throw new AiError(400, 'INVALID_FILE', '스프레드시트가 비어 있거나 너무 큽니다. 파일을 나누어 주세요.');
      prompt += '\n\n[문서 데이터]\n' + text;
    } else if (/\.csv$/i.test(name) || /csv|text\/plain/.test(f.mime)) {
      const text = Buffer.from(f.data, 'base64').toString('utf8');
      if (!text.trim() || text.length > 180000) throw new AiError(400, 'INVALID_FILE', 'CSV가 비어 있거나 너무 큽니다. 파일을 나누어 주세요.');
      prompt += '\n\n[문서 데이터]\n' + text;
    } else throw new AiError(400, 'INVALID_FILE', 'PDF, Excel, CSV 또는 지원되는 이미지 파일을 사용해 주세요.');
  }
  if (options.schema) prompt += '\nReturn only a JSON object with a single "items" array matching this JSON schema for the array: ' + JSON.stringify(options.schema);
  const model = await selectModel(mode);
  let result: any;
  const anthropicPdf = String(process.env.AI_PDF_API_STYLE || 'openai').trim().toLowerCase() === 'anthropic';
  if (pdf && anthropicPdf) {
    result = await router('/messages', {
      model, max_tokens: 8192, system: options.system,
      messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.data } }, { type: 'text', text: prompt }] }],
    });
  } else {
    const content = image
      ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: 'data:' + image.mime + ';base64,' + image.data } }]
      : pdf
        ? [{ type: 'text', text: prompt }, { type: 'file', file: { filename: options.file?.name || 'document.pdf', file_data: 'data:application/pdf;base64,' + pdf.data } }]
        : prompt;
    result = await router('/chat/completions', {
      model, max_tokens: 8192,
      ...(/^google\/gemini-3(?:[.-]|$)/.test(model) ? { thinking_level: 'low', include_thoughts: false } : {}),
      messages: [{ role: 'system', content: options.system }, { role: 'user', content }],
    });
  }
  // Log only non-sensitive response metadata, including the exact reason for early termination.
  console.info('[AI_RESPONSE]', {
    model, mode,
    finishReason: (pdf && anthropicPdf) ? result?.stop_reason : result?.choices?.[0]?.finish_reason,
    completionTokens: result?.usage?.completion_tokens ?? result?.usage?.output_tokens,
    reasoningTokens: result?.usage?.completion_tokens_details?.reasoning_tokens,
  });
  let text = resultText(result, !!pdf && anthropicPdf);
  if (options.schema) {
    try {
      const parsed = JSON.parse(text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
      const items = Array.isArray(parsed) ? parsed : parsed.items;
      if (!Array.isArray(items) || !items.length || items.some((x: any) => !x || typeof x !== 'object' || Array.isArray(x))) throw Error('shape');
      text = JSON.stringify(items);
    } catch { throw new AiError(502, 'AI_INVALID_RESPONSE', 'AI 문항 데이터 형식이 올바르지 않습니다. 다시 시도해 주세요.'); }
  }
  // Never log prompts, documents, tokens, raw upstream errors or secrets.
  console.info('[AI_SUCCESS]', { model, mode, outputLength: text.length });
  return { text, model: String(result?.model || model) };
}
