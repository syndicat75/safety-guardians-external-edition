// Server only: never import from a browser bundle.
/**
 * @file apiAuth.ts
 * @description 서버 API 공통 인증 가드 (External Edition).
 *  - Authorization: Bearer <Firebase ID 토큰> 을 RS256 서명·발급자·대상(project)까지 검증합니다.
 *  - users/{uid} 프로필을 "요청자 본인 토큰"으로 조회하므로 Firestore 보안 규칙이 그대로 적용됩니다.
 *  - 활성(isActive=true) 사용자만 통과, adminOnly 옵션이면 admin/super_admin 역할만 통과합니다.
 */
import { verifyFirebaseToken } from './bizrouter.js';
import { FIREBASE_PROJECT_ID, FIREBASE_DATABASE_ID } from './firebaseEnv.js';

export class ApiAuthError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function requireActiveMember(req: any, options: { adminOnly?: boolean } = {}): Promise<{ uid: string; email: string; role: string }> {
  const token = String(req.headers?.authorization || '').match(/^Bearer (.+)$/i)?.[1];
  if (!token) throw new ApiAuthError(401, 'AUTH_REQUIRED', '로그인 후 이용해 주세요.');
  if (!FIREBASE_PROJECT_ID) throw new ApiAuthError(500, 'FIREBASE_PROJECT_NOT_CONFIGURED', '서버 환경변수 FIREBASE_ADMIN_PROJECT_ID(또는 VITE_FIREBASE_PROJECT_ID)가 설정되지 않았습니다.');
  let identity: any;
  try { identity = await verifyFirebaseToken(token); } catch { throw new ApiAuthError(401, 'AUTH_REQUIRED', '로그인 인증을 다시 확인해 주세요.'); }
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIREBASE_PROJECT_ID + '/databases/' + encodeURIComponent(FIREBASE_DATABASE_ID) + '/documents/users/' + encodeURIComponent(identity.uid);
  const reply = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000) });
  if (!reply.ok) throw new ApiAuthError(403, 'AUTH_FORBIDDEN', '사용 권한을 확인하지 못했습니다.');
  const fields = (await reply.json())?.fields || {};
  const role = String(fields.role?.stringValue || '');
  if (fields.isActive?.booleanValue !== true) throw new ApiAuthError(403, 'AUTH_FORBIDDEN', '비활성 계정입니다.');
  if (options.adminOnly && !['admin', 'super_admin'].includes(role)) throw new ApiAuthError(403, 'AUTH_FORBIDDEN', '관리자만 사용할 수 있습니다.');
  return { uid: identity.uid, email: String(identity.email || ''), role };
}

/** 인증 실패 시 JSON 응답을 보내고 false 를 반환합니다. */
export async function guardApi(req: any, res: any, options: { adminOnly?: boolean } = {}): Promise<boolean> {
  try {
    await requireActiveMember(req, options);
    return true;
  } catch (e: any) {
    const err = e instanceof ApiAuthError ? e : new ApiAuthError(403, 'AUTH_FORBIDDEN', '사용 권한을 확인하지 못했습니다.');
    res.status(err.status).json({ ok: false, errorCode: err.code, code: err.code, message: err.message });
    return false;
  }
}
