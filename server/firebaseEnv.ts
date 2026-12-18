// Server only: never import from a browser bundle.
/**
 * @file firebaseEnv.ts
 * @description 서버 함수(Vercel api/*)가 사용할 Firebase 프로젝트/데이터베이스 식별자를 환경변수에서 읽습니다.
 *  - FIREBASE_ADMIN_PROJECT_ID  (미설정 시 VITE_FIREBASE_PROJECT_ID 사용)
 *  - FIREBASE_DATABASE_ID       (미설정 시 VITE_FIREBASE_DATABASE_ID, 그래도 없으면 "(default)")
 */
export const FIREBASE_PROJECT_ID = (process.env.FIREBASE_ADMIN_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
export const FIREBASE_DATABASE_ID = (process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || '').trim() || '(default)';

export function requireFirebaseProjectId(): string {
  if (!FIREBASE_PROJECT_ID) {
    throw new Error('FIREBASE_ADMIN_PROJECT_ID 또는 VITE_FIREBASE_PROJECT_ID 환경변수가 설정되지 않았습니다.');
  }
  return FIREBASE_PROJECT_ID;
}
