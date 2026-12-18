/**
 * @file firebase.ts
 * @description Firebase App, Authentication, and Firestore Database initialization module.
 *             Provides robust error handlers conforming to the requested security schema and operation logging.
 */

import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithCredential, signInAnonymously, GoogleAuthProvider, signInWithPopup, signInWithRedirect, User } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, getFirestore, doc, setDoc, getDoc, serverTimestamp, setLogLevel } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { logFunctionCall, logEvent } from './logger';
import { WORKPLACES } from '../data/workplaces';
import { removeUndefinedDeep } from './firestoreSanitizer';
import { normalizeSafetyDutyRole } from '../constants/safetyDutyRoles';
import { firebaseWebConfig as firebaseConfig, useFirebaseEmulator, emulatorHost, missingFirebaseWebConfigKeys } from '../config/firebaseWebConfig';
import { CurrentUser } from '../types';
import { getCanonicalWorkplaceId } from './correctiveActionUtils';
import { isSecondaryMembership, verifySecondaryMembership } from './workplaceMemberships';

// Set Firebase Firestore log level to silent benign connectivity probe noise
setLogLevel('silent');

// Filter benign internal Firestore WebChannel / gRPC idle stream disconnect warnings
if (typeof window !== 'undefined') {
  const originalConsoleError = console.error;
  console.error = function (...args: any[]) {
    const firstArg = typeof args[0] === 'string' ? args[0] : '';
    if (
      firstArg.includes('Disconnecting idle stream') ||
      (firstArg.includes("GrpcConnection RPC 'Listen' stream") && firstArg.includes('CANCELLED'))
    ) {
      // Benign internal stream close when real-time listeners are unmounted or stream is idle
      return;
    }
    originalConsoleError.apply(console, args);
  };
}

if (missingFirebaseWebConfigKeys.length > 0) {
  console.error('[FIREBASE_CONFIG_MISSING] 다음 환경변수를 설정한 뒤 다시 빌드하세요:', missingFirebaseWebConfigKeys.join(', '));
}

// Initialize Firebase SDK (설정값은 VITE_FIREBASE_* 환경변수에서 읽습니다)
const { firestoreDatabaseId: _dbId, ...firebaseAppOptions } = firebaseConfig;
// 필수 설정이 비어 있으면 SDK 초기화 단계(auth/invalid-api-key)에서 앱 전체가 멈추므로,
// 자리표시 값으로 초기화만 해 두고 SetupGate 가 "환경변수 미설정" 안내 화면을 표시하게 합니다.
// (자리표시 값으로는 어떤 Firebase 요청도 성공하지 않습니다)
const app = initializeApp(
  missingFirebaseWebConfigKeys.length > 0
    ? { ...firebaseAppOptions, apiKey: firebaseAppOptions.apiKey || 'missing-config', projectId: firebaseAppOptions.projectId || 'missing-config', appId: firebaseAppOptions.appId || 'missing-config', authDomain: firebaseAppOptions.authDomain || 'localhost' }
    : firebaseAppOptions
);

/**
 * Global Firestore Database Instance.
 * CRITICAL: Must pass firestoreDatabaseId explicitly.
 * Uses experimentalForceLongPolling and ignoreUndefinedProperties for immediate HTTP long-polling connection
 * without triggering 10s WebSocket timeout errors in proxy/sandboxed environments.
 */
export const db = initializeFirestore(
  app,
  {
    experimentalForceLongPolling: true,
    ignoreUndefinedProperties: true,
  },
  firebaseConfig.firestoreDatabaseId
);

/**
 * Global Firebase Authentication Instance.
 */
export const auth = getAuth(app);

/**
 * Global Firebase Storage Instance.
 */
export const storage = getStorage(app);

// 로컬 개발/검증용 Firebase Emulator 연결 (VITE_USE_FIREBASE_EMULATOR=true 일 때만)
if (useFirebaseEmulator) {
  try {
    connectAuthEmulator(auth, `http://${emulatorHost}:9099`, { disableWarnings: true });
    connectFirestoreEmulator(db, emulatorHost, 8080);
    connectStorageEmulator(storage, emulatorHost, 9199);
    console.info('[FIREBASE_EMULATOR] Auth/Firestore/Storage emulator 연결됨:', emulatorHost);
    // 에뮬레이터 전용 테스트 로그인 도우미 (운영 빌드에서는 VITE_USE_FIREBASE_EMULATOR 가 없으므로 비활성)
    // 사용: await window.__SG_EMULATOR__.signInAsGoogle('owner@example.com', '홍길동')
    (window as any).__SG_EMULATOR__ = {
      signInAsGoogle: async (email: string, name = email.split('@')[0]) => {
        const fakeIdToken = JSON.stringify({ sub: 'emu-' + email.replace(/[^a-z0-9]/gi, '-'), email, email_verified: true, name });
        const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(fakeIdToken));
        return cred.user.uid;
      },
    };
  } catch (e) {
    console.warn('[FIREBASE_EMULATOR_CONNECT_FAILED]', e);
  }
}

/**
 * Global Firebase Auth Google Provider.
 */
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

/**
 * @function ensureFirebaseAuth
 * @description 로그인 성공 후 Firebase anonymous auth를 보장합니다.
 *              사진 업로드, Firestore 저장, 개선조치 저장 전에 반드시 호출됩니다.
 */
export async function ensureFirebaseAuth(): Promise<any> {
  logFunctionCall('ensureFirebaseAuth');
  if (auth.currentUser) {
    return auth.currentUser;
  }

  try {
    const result = await signInAnonymously(auth);
    console.log('[FIREBASE_AUTH_READY]', {
      uid: result.user.uid,
      isAnonymous: result.user.isAnonymous,
    });
    logEvent('FIREBASE_AUTH_SUCCESS', `Successfully signed in anonymously with UID: ${result.user.uid}`);
    return result.user;
  } catch (error) {
    console.error('[FIREBASE_AUTH_FAILED]', error);
    throw error;
  }
}

/**
 * Types of operations possible on Firestore.
 */
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

/**
 * Detailed error context structure for Security Rule failures.
 */
interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  }
}

/**
 * Catches Firestore "Missing or insufficient permissions" errors and converts them to the
 * required JSON format to allow diagnostic and triage logging in preview environments.
 * 
 * @param {unknown} error - The caught Firestore error.
 * @param {OperationType} operationType - Type of Firestore transaction.
 * @param {string | null} path - Firestore location path or query descriptor.
 * @returns {never} Always throws a formatted JSON error.
 */
export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  logFunctionCall('handleFirestoreError', { operationType, path });
  
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };

  console.error('Firestore Error Raised: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

import { findUserAccountInPostgres } from './postgresClient';

/**
 * 지정된 계정 ID를 사용하여 PostgreSQL의 'user_accounts' 또는 Firestore에서 사용자 계정 문서를 직접 조회합니다.
 * @function loadUserAccountById
 * @param {string} accountId - 조회할 사용자 계정 ID
 * @returns {Promise<any>} 조회된 사용자 계정 데이터 객체 (문서 ID 포함)
 * @throws {Error} 해당 계정이 존재하지 않는 경우 EXPECTED_APP_ACCOUNT_NOT_FOUND 예외 반환
 */
export async function loadUserAccountById(accountId: string): Promise<any> {
  logFunctionCall('loadUserAccountById', { accountId });
  
  // 1. PostgreSQL osh.user_accounts 직접 조회 우선 시도
  try {
    const pgUser = await findUserAccountInPostgres({ id: accountId });
    if (pgUser) {
      return pgUser;
    }
  } catch (pgErr) {
    console.warn('[LOAD_USER_BY_ID_PG_FAILED_FALLBACK_TO_FIRESTORE]', pgErr);
  }

  const snapshot = await getDoc(doc(db, "user_accounts", accountId));
  if (!snapshot.exists()) {
    throw new Error("EXPECTED_APP_ACCOUNT_NOT_FOUND");
  }
  return {
    id: snapshot.id,
    ...snapshot.data()
  };
}

/**
 * user_accounts/admin 문서를 직접 원격에서 로드합니다. (하위 호환성 유지용)
 * @function loadAdminAccountDirectly
 * @returns {Promise<any>} 조회된 최고 관리자 계정 데이터 객체 또는 null
 */
export async function loadAdminAccountDirectly(): Promise<any> {
  logFunctionCall('loadAdminAccountDirectly');
  try {
    return await loadUserAccountById('admin');
  } catch (err) {
    console.error('Failed to load admin account directly:', err);
  }
  return null;
}

/**
 * Firebase 인증 사용자가 특정 'user_accounts' 계정에 지정된 Google 연결 정보(authUid, googleEmail, authEmail)와 매칭되는지 검증합니다.
 * @function isLinkedGoogleAccount
 * @param {any} account - 사용자 관리 계정 객체
 * @param {any} firebaseUser - Firebase Auth 사용자 객체
 * @returns {boolean} Google 연결 정보가 유효하게 매칭되는지 여부
 */
export function isLinkedGoogleAccount(
  account: any,
  firebaseUser: any
): boolean {
  logFunctionCall('isLinkedGoogleAccount', { accountId: account?.id, firebaseUid: firebaseUser?.uid });
  if (!account || !firebaseUser) return false;

  const firebaseEmail = String(
    firebaseUser.email ?? ""
  )
    .trim()
    .toLowerCase();

  const accountEmails = [
    account.googleEmail,
    account.authEmail
  ]
    .map(value =>
      String(value ?? "")
        .trim()
        .toLowerCase()
    )
    .filter(Boolean);

  const uidMatches =
    Boolean(account.authUid)
    && account.authUid === firebaseUser.uid;

  const emailMatches =
    Boolean(firebaseEmail)
    && accountEmails.includes(firebaseEmail);

  return uidMatches || emailMatches;
}

/**
 * Google 인증 완료된 Firebase 사용자가 user_accounts/admin 설정과 매칭되는지 엄격 검증합니다. (하위 호환성 유지용)
 * @function isLinkedAdminFirebaseUser
 * @param {any} account - 사용자 관리 계정 객체
 * @param {any} firebaseUser - Firebase Auth 사용자 객체
 * @returns {boolean} 매칭 여부
 */
export function isLinkedAdminFirebaseUser(
  account: any,
  firebaseUser: any
): boolean {
  logFunctionCall('isLinkedAdminFirebaseUser', { accountId: account?.id, firebaseUid: firebaseUser?.uid });
  return isLinkedGoogleAccount(account, firebaseUser);
}

/**
 * 현재 로그인한 안전보건 수호자 계정의 세션 권한 프로필(role)을 Firestore 'users' 컬렉션에 실시간 동기화하여
 * 백엔드 Firestore Security Rules가 해당 직무 권한(role)을 정확히 조회·검사할 수 있게 해줍니다.
 * 
 * @param {any} currentUser - 현재 세션 사용자 객체
 * @param {{ throwOnFailure?: boolean }} [options] - 실패 시 예외 투척 여부 옵션
 */
export async function syncUserProfile(currentUser: any, options?: { throwOnFailure?: boolean }): Promise<void> {
  logFunctionCall('syncUserProfile', { id: currentUser.id, role: currentUser.role });

  if (!auth.currentUser) {
    logEvent('PROFILE_SYNC', 'Skipping profile sync: Firebase Auth user is not active yet');
    if (options?.throwOnFailure) {
      throw new Error('Firebase Auth user is not active yet');
    }
    return;
  }

  // Switching a workplace never overwrites the permanent Firebase identity or primary profile.
  if (isSecondaryMembership(currentUser)) {
    try { await verifySecondaryMembership(db, currentUser, auth.currentUser.uid); }
    catch (error) { if (options?.throwOnFailure) throw error; console.warn('[MEMBERSHIP_PROFILE_VERIFY_FAILED]', error); }
    return;
  }

  const isAdmin =
    currentUser.role === 'admin' ||
    currentUser.role === 'super_admin' ||
    currentUser.scope === 'all' ||
    currentUser.isAdmin === true ||
    currentUser.permissions?.includes?.('all');

  const canonicalWpId = getCanonicalWorkplaceId(currentUser);
  const workplace = WORKPLACES.find(w => 
    (canonicalWpId && getCanonicalWorkplaceId(w) === canonicalWpId) ||
    w.name === currentUser.siteName ||
    w.id === currentUser.siteId
  );
  const plantId = isAdmin ? null : workplace?.id || currentUser.workplaceId || (canonicalWpId ? (/^\d+$/.test(canonicalWpId) ? `W${canonicalWpId.padStart(2, '0')}` : canonicalWpId) : null);
  const plantName = isAdmin ? null : workplace?.name || currentUser.siteName || currentUser.workplaceName || null;
  const region = isAdmin ? null : workplace?.region || null;

  const docRef = doc(db, 'users', auth.currentUser.uid);

  // 역할 정규화 헬퍼 (순환 참조 방지용 인라인 구현)
  const normalizeRoleInline = (role: string) => {
    if (role === 'site' || role === 'user' || role === '사업장 사용자' || role === '사업장') return 'site_user';
    return role;
  };

  const normalizedRole = isAdmin ? 'admin' : normalizeRoleInline(currentUser.role);
  const finalSiteId = isAdmin ? null : currentUser.siteId || plantId || null;

  let profileData: any;
  if (isAdmin) {
    profileData = {
      uid: auth.currentUser.uid,
      authUid: auth.currentUser.uid,

      id: currentUser.id,
      loginId: currentUser.loginId || currentUser.id,

      displayName: currentUser.name || currentUser.displayName || "최고 관리자",
      name: currentUser.name || currentUser.displayName || "최고 관리자",

      email: auth.currentUser.email || currentUser.email || '',
      authEmail: auth.currentUser.email || currentUser.email || '',
      googleEmail: auth.currentUser.email || currentUser.email || '',
      authProvider: auth.currentUser.isAnonymous ? "anonymous" : "google",

      role: currentUser.role || "admin",
      scope: currentUser.scope || "all",

      isAdmin: true,
      isActive: true,
      approved: true,
      isApproved: true,

      canSave: true,
      canCloudSync: true,
      permissions: currentUser.permissions || ["all"],

      siteId: null,
      siteName: null,
      workplaceId: null,
      plantId: null,

      allowedSiteIds: [],

      updatedAt: serverTimestamp(),
      lastLoginAt: currentUser.lastLoginAt || new Date().toISOString()
    };
  } else {
    profileData = {
      uid: auth.currentUser.uid,
      authUid: auth.currentUser.uid,
      accountId: currentUser.id,
      id: currentUser.id,
      loginId: currentUser.id,
      email: auth.currentUser.email || currentUser.email || '',
      googleEmail: currentUser.googleEmail || auth.currentUser.email || '',
      authEmail: auth.currentUser.email || currentUser.email || '',
      authProvider: currentUser.authProvider || "google",
      role: normalizedRole,
      safetyDutyRole: normalizeSafetyDutyRole(currentUser.safetyDutyRole),
      scope: currentUser.scope || 'workplace',
      isAdmin: false,
      isActive: currentUser.isActive !== false,
      approved: currentUser.approved !== false,
      isApproved: currentUser.isApproved !== false,
      canSave: currentUser.canSave !== false,
      canCloudSync: currentUser.canCloudSync !== false,
      permissions: currentUser.permissions || ["view_own_result", "edit_own_site_status"],
      siteId: finalSiteId,
      siteName: currentUser.siteName || plantName,
      workplaceId: finalSiteId,
      workplaceName: currentUser.workplaceName || plantName,
      plantId: finalSiteId,
      canonicalWorkplaceId: canonicalWpId || null,
      plantName,
      region,
      allowedSiteIds: currentUser.allowedSiteIds || [],
      updatedAt: serverTimestamp(),
      lastLoginAt: currentUser.lastLoginAt || new Date().toISOString()
    };
  }

  const PROFILE_SYNC_TIMEOUT_MS = 8000;

  try {
    await runWithTimeout(setDoc(docRef, removeUndefinedDeep(profileData), { merge: true }), PROFILE_SYNC_TIMEOUT_MS);
    logEvent('PROFILE_SYNC', `Successfully synchronized user session profile [${currentUser.id}] with role [${normalizedRole}] to Firestore users/${auth.currentUser.uid}`);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      console.warn('Failed to sync user session profile due to Firestore quota/resource limits. Bypassing to local session.');
      if (options?.throwOnFailure) {
        throw err;
      }
    } else {
      console.error('[PROFILE_SYNC_FAILED]', err);
      if (options?.throwOnFailure) {
        throw err;
      }
    }
  }
}

/**
 * @function ensureAccidentCloudWriteReady
 * @description 재해사고 등록·수정 전 클라우드 데이터베이스에 정상적으로 데이터를 기록할 수 있도록
 *              인증 상태, 익명 여부, Firestore 프로필 동기화를 종합적이고 엄격하게 검사 및 보정합니다.
 * 
 * @param {any} currentUser - 현재 앱 내의 세션 사용자 객체
 * @throws {Error} 각 단계별 검사 및 권한 누락 시 구체적인 에러 객체 반환
 * @returns {Promise<any>} Firebase auth user 객체 반환
 */
export async function ensureAccidentCloudWriteReady(currentUser: any): Promise<any> {
  logFunctionCall('ensureAccidentCloudWriteReady', { id: currentUser?.id });

  if (!currentUser?.id) {
    throw new Error("APP_SESSION_MISSING");
  }

  const isAdmin =
    currentUser.role === "admin" ||
    currentUser.role === "super_admin" ||
    currentUser.isAdmin === true ||
    currentUser.scope === "all" ||
    currentUser.permissions?.includes?.("all");

  let firebaseUser = auth.currentUser;

  if (isAdmin && (!firebaseUser || firebaseUser.isAnonymous)) {
    throw new Error("ADMIN_GOOGLE_REAUTH_REQUIRED");
  }

  if (!firebaseUser) {
    if (!isAdmin) {
      try {
        const cred = await runWithTimeout(signInAnonymously(auth), 5000);
        firebaseUser = cred.user;
      } catch (authErr) {
        console.warn('[ENSURE_ACCIDENT_CLOUD] Anonymous sign-in attempt failed:', authErr);
        throw new Error("FIREBASE_AUTH_REQUIRED");
      }
    } else {
      throw new Error("FIREBASE_AUTH_REQUIRED");
    }
  }

  if (isAdmin) {
    const adminAccount = await loadUserAccountById(currentUser.id).catch(() => null);

    if (!adminAccount || !isLinkedGoogleAccount(adminAccount, firebaseUser)) {
      const connectedEmail = adminAccount?.googleEmail || adminAccount?.authEmail || "(연결된 구글 이메일 없음)";
      throw new Error(`선택한 Google 계정이 현재 로그인한 ${currentUser.id} 계정에 연결된 계정과 다릅니다.\n연결된 계정: ${connectedEmail}`);
    }
  }

  await firebaseUser.getIdToken(true);

  await syncUserProfile(currentUser, { throwOnFailure: true });

  const profileSnapshot = await getDoc(doc(db, "users", firebaseUser.uid));

  if (!profileSnapshot.exists()) {
    throw new Error("FIREBASE_PROFILE_MISSING");
  }

  const profile = profileSnapshot.data();

  if (profile.isActive !== true) {
    throw new Error("FIREBASE_PROFILE_INACTIVE");
  }

  if (isAdmin && !["admin", "super_admin"].includes(profile.role)) {
    throw new Error("FIREBASE_ADMIN_ROLE_MISSING");
  }

  return firebaseUser;
}

/**
 * Checks if a Firestore or Firebase error is a Quota/Resource Exhausted limitation.
 * @param error Caught error object or message
 */
export function isQuotaExceededError(error: any): boolean {
  if (!error) return false;
  const errStr = String(error.message || error).toLowerCase();
  
  // 타임아웃 에러는 할당량 초과가 아니므로 예외 처리
  if (errStr.includes('timeout')) {
    return false;
  }
  
  return (
    errStr.includes('resource-exhausted') ||
    errStr.includes('quota-exceeded') ||
    errStr.includes('quota limit exceeded') ||
    errStr.includes('quota exceeded') ||
    error.code === 'resource-exhausted'
  );
}

/**
 * Checks if a Firestore error is temporary and retryable.
 * @param error Caught error object or message
 */
export function isRetryableError(error: any): boolean {
  if (!error) return false;
  const code = error.code;
  const message = String(error.message || error).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    message.includes('unavailable') ||
    message.includes('deadline-exceeded') ||
    message.includes('timeout')
  );
}

/**
 * Executes a Firestore action with smart retries (max 2 retries for unavailable/deadline-exceeded)
 * and halts immediately on quota exhaustion or permission errors.
 */
export async function runFirestoreWithRetry<T>(
  operation: () => Promise<T>,
  maxAttempts: number = 3
): Promise<T> {
  logFunctionCall('runFirestoreWithRetry', { maxAttempts });
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt++;
    try {
      return await operation();
    } catch (error: any) {
      const isQuota = isQuotaExceededError(error);
      const isRetryable = isRetryableError(error);
      
      console.warn(`[Firestore Attempt ${attempt}/${maxAttempts}] Failed:`, error);
      
      if (isQuota) {
        logEvent('FIREBASE_ERROR', 'Firestore Quota exceeded (resource-exhausted). Halting immediately.');
        throw new Error('Firestore Quota Exceeded (Resource Exhausted). Please wait for quota refresh.');
      }
      
      if (!isRetryable || attempt >= maxAttempts) {
        throw error;
      }
      
      const delay = Math.pow(2, attempt) * 250;
      console.log(`[Firestore Retry] Waiting ${delay}ms before next attempt...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw new Error('Firestore operation failed after retries.');
}

/**
 * 지정된 시간 내에 비동기 작업을 완수하도록 보장하며, 초과 시 즉시 Timeout 에러를 발생시킵니다.
 * @param promise 수행할 비동기 작업
 * @param timeoutMs 허용 시간 (밀리초) - 기본값 10초로 상향 조정
 */
export async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number = 10000): Promise<T> {
  let timer: NodeJS.Timeout | any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Firestore operation timeout (network lag or temporary connection issue assumed)'));
    }, timeoutMs);
  });
  
  try {
    const result = await Promise.race([promise, timeoutPromise]);
    clearTimeout(timer);
    return result;
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
}

/**
 * @function reauthenticateLinkedCurrentAccount
 * @description 현재 로그인한 앱 세션 계정(currentUser) 정보를 기반으로 Google 인증 팝업을 띄우고,
 *              해당 계정 문서의 Google 연결 정보(authUid, googleEmail, authEmail)와 인증된 계정이 매칭되는지 검증한 후,
 *              users/{uid}에 프로필을 실시간 동기화하고 활성화 여부 등을 엄격하게 검사 및 보정합니다.
 * 
 * @param {() => Promise<any>} signInWithGoogleFn - FirebaseProvider의 signInWithGoogle 함수 대리자
 * @param {any} currentUser - 현재 로그인 세션 사용자 객체
 * @returns {Promise<{ firebaseUser: any; readySession: any }>} 인증 완료된 파이어베이스 유저 및 신규 세션 반환
 */
export async function reauthenticateLinkedCurrentAccount(
  signInWithGoogleFn: () => Promise<any>,
  currentUser: any
): Promise<{ firebaseUser: any; readySession: any }> {
  logFunctionCall('reauthenticateLinkedCurrentAccount', { id: currentUser?.id });

  if (!currentUser?.id) {
    throw new Error("APP_SESSION_MISSING");
  }

  // 1단계. 현재 로그인 사용자 계정 정보 직접 로드
  const account = await loadUserAccountById(currentUser.id).catch((err) => {
    if (err?.message === "EXPECTED_APP_ACCOUNT_NOT_FOUND") {
      throw new Error(`STALE_APP_SESSION_ACCOUNT_MISSING:${currentUser.id}`);
    }
    throw err;
  });

  if (!account) {
    throw new Error(`STALE_APP_SESSION_ACCOUNT_MISSING:${currentUser.id}`);
  }

  if (account.isActive === false) {
    throw new Error(`STALE_APP_SESSION_ACCOUNT_INACTIVE:${currentUser.id}`);
  }

  if (window.self !== window.top) {
    logEvent('GOOGLE_REAUTH_FAILED', 'Reauth blocked: App is running inside an iframe.');
    throw new Error("GOOGLE_REAUTH_REQUIRES_TOP_LEVEL");
  }

  // 2단계. Google 로그인 팝업 호출
  const firebaseUser = await signInWithGoogleFn();
  if (!firebaseUser) {
    throw new Error("FIREBASE_AUTH_FAILED");
  }

  // 3단계. 구글 계정 정보 일치 판정 정밀 검증
  if (!isLinkedGoogleAccount(account, firebaseUser)) {
    const connectedEmail = account.googleEmail || account.authEmail || "(연결된 구글 이메일 없음)";
    throw new Error(`선택한 Google 계정이 현재 로그인한 ${currentUser.id} 계정에 연결된 계정과 다릅니다.\n연결된 계정: ${connectedEmail}`);
  }

  // 4단계. ID Token 강제 갱신
  try {
    await firebaseUser.getIdToken(true);
  } catch (tokenErr) {
    console.warn('ID Token refresh failed, proceeding with best effort', tokenErr);
  }

  // 5단계. users/{uid} 컬렉션 실시간 프로필 동기화 준비
  const provisionalSession: any = {
    id: account.id,
    loginId: account.loginId || account.id,
    name: account.displayName || account.name || firebaseUser.displayName || "관리자",
    email: firebaseUser.email || account.email,
    googleEmail: firebaseUser.email || undefined,
    authEmail: firebaseUser.email || undefined,
    authUid: firebaseUser.uid,
    authProvider: "google",
    role: currentUser.role || account.role || "admin",
    scope: currentUser.scope || account.scope || "all",
    isAdmin: true,
    isActive: true,
    approved: true,
    isApproved: true,
    permissions: account.permissions || ["all"],
    canSave: true,
    canCloudSync: true,
    siteName: currentUser.siteName || null,
    cloudAuthStatus: "reauth_required"
  };

  // 프로필 동기화 실행
  await syncUserProfile(provisionalSession, { throwOnFailure: true });

  // 6단계. users/{uid} 문서 실제 권한 재조회 및 엄격한 검증
  const profileRef = doc(db, "users", firebaseUser.uid);
  const profileSnapshot = await getDoc(profileRef);

  if (!profileSnapshot.exists()) {
    throw new Error("FIREBASE_PROFILE_MISSING");
  }

  const profile = profileSnapshot.data();

  // 사용자 검증 로직 추가
  // users/{firebaseUid}를 다시 조회하여 다음을 검증한다:
  // id == [currentUser.id] (e.g. admin1)
  // loginId == [currentUser.id]
  // email == [firebaseUser.email]
  // role == admin 또는 super_admin
  // scope == all
  // isActive == true
  // 기존 users/{uid}가 id: admin으로 되어 있다면 currentUser.id 기준으로 안전하게 갱신한다.
  const isProfileValid = 
    profile.id === currentUser.id &&
    profile.loginId === (currentUser.loginId || currentUser.id) &&
    profile.email === firebaseUser.email &&
    (profile.role === 'admin' || profile.role === 'super_admin') &&
    profile.scope === 'all' &&
    profile.isActive === true;

  if (!isProfileValid) {
    // 프로필 불일치 시, 자동 보정 기회를 주거나 에러를 던집니다.
    // 기존에 users/{uid}가 id: admin으로 잘못 동기화되어 있었다면 currentUser.id 기준으로 재갱신
    console.warn("[PROFILE_MISMATCH_DETECTED] Re-synchronizing user profile under ID:", currentUser.id);
    await syncUserProfile(provisionalSession, { throwOnFailure: true });
    
    // 재동기화 후 확인
    const reSnapshot = await getDoc(profileRef);
    const reProfile = reSnapshot.data() || {};
    if (reProfile.id !== currentUser.id || reProfile.isActive !== true) {
      throw new Error("FIREBASE_PROFILE_MISMATCH_VERIFICATION_FAILED");
    }
  }

  // 7단계. 권한 상태 진단 로그 출력
  console.info(
    "[ADMIN_REAUTH_COMPLETE]",
    {
      firebaseUid: firebaseUser.uid,
      firebaseEmail: firebaseUser.email,
      isAnonymous: firebaseUser.isAnonymous,
      appUserId: provisionalSession.id,
      role: provisionalSession.role,
      scope: provisionalSession.scope,
      isAdmin: provisionalSession.isAdmin,
      cloudAuthStatus: "ready",
      profileExists: profileSnapshot.exists(),
      profileRole: profileSnapshot.data()?.role,
      profileActive: profileSnapshot.data()?.isActive
    }
  );

  // 8단계. 최종 readySession 생성 및 반환
  const readySession: any = {
    ...provisionalSession,
    cloudAuthStatus: "ready"
  };

  logEvent('GOOGLE_ADMIN_REAUTH_SUCCESS', `Successfully verified linked Google admin profile: ${firebaseUser.email || firebaseUser.uid}`);

  return {
    firebaseUser,
    readySession
  };
}

/**
 * @function reauthenticateLinkedGoogleAdmin
 * @description 사이드바와 재해사고 등록/수정 모달 등에서 구글 관리자 재인증을 한 경로로 처리하는 핵심 중앙 함수입니다. (하위 호환용)
 * 
 * @param {() => Promise<any>} signInWithGoogleFn - FirebaseProvider의 signInWithGoogle 함수 대리자
 * @returns {Promise<{ firebaseUser: any; readySession: any }>} 인증 완료된 파이어베이스 유저 및 신규 세션 반환
 */
export async function reauthenticateLinkedGoogleAdmin(
  signInWithGoogleFn: () => Promise<any>
): Promise<{ firebaseUser: any; readySession: any }> {
  logFunctionCall('reauthenticateLinkedGoogleAdmin');
  // 하위 호환을 위해 admin 하드코딩된 세션 전송
  const legacyAdminSession = {
    id: "admin",
    role: "admin",
    scope: "all",
    isAdmin: true
  };
  return reauthenticateLinkedCurrentAccount(signInWithGoogleFn, legacyAdminSession);
}
