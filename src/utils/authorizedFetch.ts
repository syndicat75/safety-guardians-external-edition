/**
 * @file authorizedFetch.ts
 * @description 서버 API 호출 시 Firebase ID 토큰을 Authorization 헤더로 첨부합니다. (External Edition)
 */
import { auth } from './firebase';

export async function authorizedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  const user = auth.currentUser;
  if (user && !headers.has('Authorization')) {
    try {
      headers.set('Authorization', 'Bearer ' + (await user.getIdToken()));
    } catch (e) {
      console.warn('[AUTHORIZED_FETCH_TOKEN_FAILED]', e);
    }
  }
  return fetch(input, { ...init, headers });
}
