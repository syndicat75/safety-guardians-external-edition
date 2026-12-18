/**
 * @file firebaseWebConfig.ts
 * @description Safety Guardians External Edition — Firebase 웹 앱 설정을 빌드 환경변수(VITE_FIREBASE_*)에서 읽습니다.
 *
 * Firebase 웹 설정값(apiKey 등)은 브라우저에 공개되는 "식별자"이며 비밀키가 아닙니다.
 * 실제 보호는 Firestore/Storage 보안 규칙과 Firebase Authentication 승인 도메인 설정으로 이루어집니다.
 * 서비스 계정 비밀키(FIREBASE_ADMIN_PRIVATE_KEY)나 AI API 키는 절대로 VITE_ 접두사로 등록하지 마십시오.
 */

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
  /** Firestore 데이터베이스 ID. 기본 데이터베이스는 "(default)" */
  firestoreDatabaseId: string;
}

const env: Record<string, string | undefined> = (import.meta as any).env || {};

const read = (key: string): string => String(env[key] ?? '').trim();

export const firebaseWebConfig: FirebaseWebConfig = {
  apiKey: read('VITE_FIREBASE_API_KEY'),
  authDomain: read('VITE_FIREBASE_AUTH_DOMAIN'),
  projectId: read('VITE_FIREBASE_PROJECT_ID'),
  storageBucket: read('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: read('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  appId: read('VITE_FIREBASE_APP_ID'),
  measurementId: read('VITE_FIREBASE_MEASUREMENT_ID') || undefined,
  firestoreDatabaseId: read('VITE_FIREBASE_DATABASE_ID') || '(default)',
};

/** 필수 Firebase 웹 설정 중 누락된 환경변수 이름 목록 */
export const missingFirebaseWebConfigKeys: string[] = [
  ['VITE_FIREBASE_API_KEY', firebaseWebConfig.apiKey],
  ['VITE_FIREBASE_AUTH_DOMAIN', firebaseWebConfig.authDomain],
  ['VITE_FIREBASE_PROJECT_ID', firebaseWebConfig.projectId],
  ['VITE_FIREBASE_APP_ID', firebaseWebConfig.appId],
].filter(([, value]) => !value).map(([key]) => key as string);

export const isFirebaseWebConfigured = missingFirebaseWebConfigKeys.length === 0;

/** 로컬 개발/검증용 Firebase Emulator 사용 여부 (VITE_USE_FIREBASE_EMULATOR=true) */
export const useFirebaseEmulator = read('VITE_USE_FIREBASE_EMULATOR') === 'true';
export const emulatorHost = read('VITE_FIREBASE_EMULATOR_HOST') || '127.0.0.1';
