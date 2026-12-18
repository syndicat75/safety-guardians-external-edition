import { refreshWorkplaceMemberships } from './workplaceMemberships';
/**
 * @file firebaseSync.ts
 * @description 원격 Firestore 데이터베이스와 로컬 스토리지 간의 데이터 동기화를 총괄하는 고신뢰성 코어 유틸리티성 통신 인터페이스 모듈입니다.
 *             사용자 계정 정보, 사업장 설비 및 인원 현황, 체크리스트 마스터 데이터 등의 안전보건 데이터 일실을 보호합니다.
 */

import { doc, getDocs, getDoc, setDoc, deleteDoc, collection, query, where, Firestore } from 'firebase/firestore';
import { logFunctionCall, logEvent } from './logger';
import { UserAccount, WorkplaceStatus, Workplace, AccidentRecord } from '../types';
import { seedInitialUsersIfEmpty, saveAllUsers } from './authHelper';
import { WORKPLACES, updateWorkplacesInPlace } from '../data/workplaces';
import { getInitialWorkplaceStatus } from '../components/WorkplaceStatusTab';
import { runWithTimeout, isQuotaExceededError } from './firebase';
import { removeUndefinedDeep, hasUndefinedDeep, normalizeUserAccountForSave } from './firestoreSanitizer';
import { normalizeSafetyDutyRole } from '../constants/safetyDutyRoles';
import { createAccident, updateAccident, getSavedAccidents } from './accidentService';
import { getLocalSignature } from './accidentApproval';
import { syncWorkplaceStatusFields } from './workplaceStatusHelper';
import { isQuotaCurrentlyExceeded, setQuotaExceeded } from './quotaManager';
import { trackFirestoreRead, trackFirestoreWrite, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';
import { getCachedWorkplaces } from '../services/inspectionRepository';
import { saveRowToPostgres, deleteRowFromPostgres } from './postgresClient';

const USER_ACCOUNTS_COLLECTION = 'user_accounts';
const WORKPLACE_STATUS_COLLECTION = 'workplace_status';

// In-flight request deduplication & TTL cache for user accounts
const USER_ACCOUNTS_STORAGE_KEY = 'safety_guardians_users_accounts';
const USER_ACCOUNTS_FETCHED_KEY = 'safety_guardians_users_accounts_last_fetched';
let userAccountsCache: { data: UserAccount[]; timestamp: number } | null = null;
let pendingUserAccountsPromise: Promise<UserAccount[]> | null = null;
const USER_ACCOUNTS_TTL_MS = 15 * 60 * 1000; // 15 minutes persistent TTL

/**
 * 사용자 계정 메모리 캐시를 무효화(invalidate)합니다.
 */
export function invalidateUserAccountsCache(): void {
  logFunctionCall('firebaseSync.invalidateUserAccountsCache');
  userAccountsCache = null;
}

/**
 * 사용자 계정 메모리 캐시 및 로컬스토리지 영속화 캐시를 즉시 갱신합니다.
 * @param {UserAccount[] | UserAccount} updated - 갱신할 전체 목록 또는 단일 유저 객체
 */
export function updateUserAccountsCache(updated: UserAccount[] | UserAccount): void {
  logFunctionCall('firebaseSync.updateUserAccountsCache');
  const now = Date.now();
  let list: UserAccount[] = [];

  if (Array.isArray(updated)) {
    list = updated;
  } else if (updated && updated.id) {
    const currentList = userAccountsCache?.data || (() => {
      try {
        const stored = localStorage.getItem(USER_ACCOUNTS_STORAGE_KEY);
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    })();
    const idx = currentList.findIndex(u => u.id === updated.id);
    if (idx > -1) {
      list = [...currentList];
      list[idx] = { ...list[idx], ...updated };
    } else {
      list = [...currentList, updated];
    }
  }

  userAccountsCache = { data: list, timestamp: now };
  try {
    localStorage.setItem(USER_ACCOUNTS_STORAGE_KEY, JSON.stringify(list));
    localStorage.setItem(USER_ACCOUNTS_FETCHED_KEY, String(now));
    localStorage.setItem('safety_guardians_user_accounts_cache', JSON.stringify(list));
  } catch (_) {}
}

// In-flight request deduplication & TTL cache for workplace status
const WORKPLACE_STATUS_STORAGE_KEY = 'safety_guardians_workplace_status_map';
const WORKPLACE_STATUS_FETCHED_KEY = 'safety_guardians_workplace_status_map_last_fetched';
let workplaceStatusCache: { data: Record<string, WorkplaceStatus>; timestamp: number } | null = null;
let pendingWorkplaceStatusPromise: Promise<Record<string, WorkplaceStatus>> | null = null;
const WORKPLACE_STATUS_TTL_MS = 15 * 60 * 1000; // 15 minutes persistent TTL

// users 컬렉션 프로필 목록 전용 15분 TTL 캐시 및 디둡 레지스트리
const USERS_PROFILES_STORAGE_KEY = 'safety_guardians_users_profiles_cache';
const USERS_PROFILES_FETCHED_KEY = 'safety_guardians_users_profiles_fetched';
let usersProfilesCache: { data: any[]; timestamp: number } | null = null;
let pendingUsersProfilesPromise: Promise<any[]> | null = null;
const USERS_PROFILES_TTL_MS = 15 * 60 * 1000; // 15 minutes

/**
 * users 컬렉션 프로필 캐시 무효화
 */
export function invalidateUsersProfilesCache(): void {
  usersProfilesCache = null;
  pendingUsersProfilesPromise = null;
  try {
    localStorage.removeItem(USERS_PROFILES_STORAGE_KEY);
    localStorage.removeItem(USERS_PROFILES_FETCHED_KEY);
  } catch (e) {
    // ignore
  }
  console.log('[USERS_PROFILES_CACHE] Invalidated users profiles cache');
}

/**
 * users 컬렉션 프로필 목록 조회 (15분 TTL 캐시, In-flight 디둡, 텔레메트리 적용)
 */
export async function syncUsersProfilesFromRemote(db: Firestore, forceRefresh: boolean = false): Promise<any[]> {
  logFunctionCall('firebaseSync.syncUsersProfilesFromRemote', { forceRefresh });
  const now = Date.now();

  // (1) TTL 메모리 캐시 확인
  if (!forceRefresh && usersProfilesCache && (now - usersProfilesCache.timestamp < USERS_PROFILES_TTL_MS)) {
    trackCacheHit('users', usersProfilesCache.data.length, 'firebaseSync.usersProfilesCache');
    return usersProfilesCache.data;
  }

  // (2) 영속화 localStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(USERS_PROFILES_FETCHED_KEY);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < USERS_PROFILES_TTL_MS)) {
        const stored = localStorage.getItem(USERS_PROFILES_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed) && parsed.length > 0) {
            usersProfilesCache = { data: parsed, timestamp: lastFetched };
            trackCacheHit('users', parsed.length, 'firebaseSync.usersProfilesPersistentCache');
            return parsed;
          }
        }
      }
    } catch (e) {
      console.warn('[USERS_PROFILES_PERSISTENT_CACHE_WARN]', e);
    }
  }

  // (3) In-flight 디둡
  if (pendingUsersProfilesPromise) {
    trackDedupedRequest('users', 'firebaseSync.pendingUsersProfiles');
    return pendingUsersProfilesPromise;
  }

  pendingUsersProfilesPromise = (async () => {
    try {
      const snap = await runWithTimeout(getDocs(collection(db, 'users')), 3000);
      trackFirestoreRead('users', snap.size, 'firebaseSync.syncUsersProfilesFromRemote');

      const list: any[] = [];
      snap.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() });
      });

      try {
        localStorage.setItem(USERS_PROFILES_STORAGE_KEY, JSON.stringify(list));
        localStorage.setItem(USERS_PROFILES_FETCHED_KEY, String(Date.now()));
      } catch (e) {
        // ignore storage error
      }
      usersProfilesCache = { data: list, timestamp: Date.now() };

      return list;
    } catch (err) {
      console.warn('Users collection profile load failed in syncUsersProfilesFromRemote:', err);
      // 실패 시 기존 캐시 반환 시도
      if (usersProfilesCache) return usersProfilesCache.data;
      return [];
    } finally {
      pendingUsersProfilesPromise = null;
    }
  })();

  return pendingUsersProfilesPromise;
}

/**
 * 1. 전역 원격 사용자 계정 정보를 Firestore와 양방향 동기화 처리합니다.
 * Persistent TTL 캐시 및 인플라이트 중복방지가 적용되어 불필요한 Firestore Read를 0회로 절감합니다.
 * @function syncUserAccountsFromRemote
 * @param {Firestore} db - Firestore 데이터베이스 커넥티비티 인스턴스
 * @param {boolean} [forceRefresh=false] - 캐시를 무시하고 강제 조회할지 여부
 * @returns {Promise<UserAccount[]>} 최종 동기화 완료되어 내려받은 최신 유저 리스트 배열
 */
export async function syncUserAccountsFromRemote(db: Firestore, forceRefresh: boolean = false): Promise<UserAccount[]> {
  logFunctionCall('firebaseSync.syncUserAccountsFromRemote', { forceRefresh });
  const now = Date.now();

  // (1) TTL 메모리 캐시 유효 시 즉시 반환 (Firestore Read 0회)
  if (!forceRefresh && userAccountsCache && (now - userAccountsCache.timestamp < USER_ACCOUNTS_TTL_MS)) {
    trackCacheHit(USER_ACCOUNTS_COLLECTION, userAccountsCache.data.length, 'firebaseSync.userAccountsCache');
    return userAccountsCache.data;
  }

  // (1.5) 영속화 localStorage TTL 캐시 유효 시 즉시 반환 (페이지 새로고침/F5 이후에도 Firestore Read 0회)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(USER_ACCOUNTS_FETCHED_KEY);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < USER_ACCOUNTS_TTL_MS)) {
        const stored = localStorage.getItem(USER_ACCOUNTS_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored) as UserAccount[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            userAccountsCache = { data: parsed, timestamp: lastFetched };
            trackCacheHit(USER_ACCOUNTS_COLLECTION, parsed.length, 'firebaseSync.userAccountsPersistentCache');
            return parsed;
          }
        }
      }
    } catch (e) {
      console.warn('[USER_ACCOUNTS_PERSISTENT_CACHE_WARN]', e);
    }
  }

  // (2) 할당량 초과 가드
  if (isQuotaCurrentlyExceeded()) {
    console.warn('Skipping remote user accounts fetch: active Firestore quota limitation. Using local cache fallback.');
    const local = seedInitialUsersIfEmpty();
    return local;
  }

  // (3) In-flight Promise Deduplication (동시 다중 호출 시 1회만 네트워크 요청)
  if (pendingUserAccountsPromise) {
    trackDedupedRequest(USER_ACCOUNTS_COLLECTION, 'firebaseSync.pendingUserAccounts');
    return pendingUserAccountsPromise;
  }

  pendingUserAccountsPromise = (async () => {
    try {
      const colRef = collection(db, USER_ACCOUNTS_COLLECTION);
      const snap = await runWithTimeout(getDocs(colRef), 3000);
      
      // (A) 만약 파이어스토어 원격 계정 정보 컬렉션이 완벽히 비어 있는 상태라면 (최초 세팅 혹은 세션 클린 상태)
      if (snap.empty) {
        logEvent('FIREBASE_SYNC', 'Remote user accounts are empty. Return local seed users without auto-seeding to remote.');
        const localSeeded = seedInitialUsersIfEmpty();
        localStorage.setItem(USER_ACCOUNTS_STORAGE_KEY, JSON.stringify(localSeeded));
        localStorage.setItem(USER_ACCOUNTS_FETCHED_KEY, String(Date.now()));
        userAccountsCache = { data: localSeeded, timestamp: Date.now() };
        return localSeeded;
      }
      
      // (B) 원격지에 데이터가 존재하면 그것을 source of truth로 삼음
      const remoteList: UserAccount[] = [];
      snap.forEach((docSnap) => {
        const u = docSnap.data() as UserAccount;
        remoteList.push({ id: docSnap.id, ...u } as UserAccount);
      });

      // Refresh administrator-issued memberships before resolving workplace approvers.
      await refreshWorkplaceMemberships(db);
      // 로컬 스토리지 및 메모리 캐시와 동조
      localStorage.setItem(USER_ACCOUNTS_STORAGE_KEY, JSON.stringify(remoteList));
      localStorage.setItem(USER_ACCOUNTS_FETCHED_KEY, String(Date.now()));
      userAccountsCache = { data: remoteList, timestamp: Date.now() };
      
      trackFirestoreRead(USER_ACCOUNTS_COLLECTION, snap.size, 'firebaseSync.syncUserAccountsFromRemote');
      logEvent('FIREBASE_SYNC', `Pulled ${remoteList.length} accounts from Firestore and refreshed localStorage container.`);
      return remoteList;
    } catch (error) {
      if (isQuotaExceededError(error)) {
        console.warn('Remote user account synchronization bypassed due to Firestore quota limitation. Bypassing to local storage fallback.');
        setQuotaExceeded('read', error);
      } else {
        console.error('Remote user account synchronization failure:', error);
      }
      return seedInitialUsersIfEmpty();
    } finally {
      pendingUserAccountsPromise = null;
    }
  })();

  return pendingUserAccountsPromise;
}

/**
 * 2. 원격 신규/수정 비즈니스 계정 하나를 Firestore 'user_accounts'에 기록합니다.
 * @function saveUserAccountToRemote
 * @param {Firestore} db - Firestore 인스턴스
 * @param {UserAccount} user - 저장하거나 업데이트할 사용자 정보 구조체
 * @returns {Promise<void>}
 */
export async function saveUserAccountToRemote(db: Firestore, user: UserAccount): Promise<void> {
  logFunctionCall('firebaseSync.saveUserAccountToRemote', { accountId: user.id, role: user.role });
  
  try {
    const docRef = doc(db, USER_ACCOUNTS_COLLECTION, user.id);
    
    // 기존 원격 문서 조회 및 auth 관련 필드 병합 보존
    let existingData: any = {};
    try {
      const snap = await runWithTimeout(getDoc(docRef), 1500);
      if (snap.exists()) {
        existingData = snap.data() || {};
        console.log('[SAVE_USER_REMOTE_EXISTING_FOUND]', {
          id: user.id,
          existingData,
        });
      }
    } catch (getErr) {
      console.warn('[SAVE_USER_REMOTE_GET_EXISTING_FAILED_CONTINUE]', getErr);
    }

    const normalizedUser = normalizeUserAccountForSave(user);

    const resolvedDutyRole = normalizedUser.role === 'site'
      ? normalizeSafetyDutyRole(
          user.safetyDutyRole || normalizedUser.safetyDutyRole || existingData.safetyDutyRole || 'generalUser'
        )
      : undefined;

    const resolvedHistory = user.safetyDutyRoleHistory || normalizedUser.safetyDutyRoleHistory || existingData.safetyDutyRoleHistory || [];

    // 보존 대상 필드 병합 적용
    const mergedUser = {
      ...normalizedUser,
      googleEmail: user.googleEmail || existingData.googleEmail || undefined,
      authEmail: user.authEmail || existingData.authEmail || undefined,
      authUid: user.authUid || existingData.authUid || undefined,
      authProvider: user.authProvider || existingData.authProvider || undefined,
      canCloudSync: user.canCloudSync ?? existingData.canCloudSync ?? true,
      scope: user.scope || existingData.scope || undefined,
      isAdmin: user.isAdmin ?? existingData.isAdmin ?? undefined,
      permissions: user.permissions || existingData.permissions || undefined,
      approved: user.approved ?? existingData.approved ?? undefined,
      isActive: user.isActive ?? existingData.isActive ?? undefined,
      safetyDutyRole: resolvedDutyRole,
      safetyDutyRoleHistory: resolvedHistory.length > 0 ? resolvedHistory : undefined
    };

    const cleanUserData = removeUndefinedDeep(mergedUser);

    console.log('[USER_DUTY_ROLE_SAVE_PAYLOAD]', {
      accountId: user.id,
      safetyDutyRole: cleanUserData.safetyDutyRole
    });

    console.log('[USER_ACCOUNT_SAVE_PAYLOAD]', {
      id: user.id,
      role: user.role,
      keys: Object.keys(cleanUserData),
      payload: cleanUserData,
    });

    if (hasUndefinedDeep(cleanUserData)) {
      console.error('[USER_ACCOUNT_SAVE_BLOCKED_UNDEFINED]', cleanUserData);
      throw new Error('사용자 계정 저장 중 누락된 값이 있어 저장하지 못했습니다.');
    }

    await runWithTimeout(setDoc(docRef, cleanUserData, { merge: true }), 2000);
    logEvent('FIREBASE_SYNC', `Successfully saved user account [${user.id}] to remote Firestore.`);

    // PostgreSQL osh.user_accounts에도 동시 기록 (Dual-write)
    saveRowToPostgres('user_accounts', cleanUserData).catch(pgErr => {
      console.warn('[POSTGRES_USER_DUAL_WRITE_WARNING]', user.id, pgErr);
    });

    // 저장 성공 시 메모리 캐시 및 로컬 영속화 스토리지 즉각 갱신 (Stale 방지)
    updateUserAccountsCache(cleanUserData as UserAccount);
    saveAllUsers(userAccountsCache?.data || [cleanUserData as UserAccount]);

    // users/{authUid} 프로필 동기화 (authUid 연결 사용자인 경우)
    const targetAuthUid = cleanUserData.authUid;
    if (targetAuthUid && cleanUserData.role === 'site') {
      try {
        const userProfileRef = doc(db, 'users', targetAuthUid);
        await setDoc(userProfileRef, removeUndefinedDeep({
          safetyDutyRole: cleanUserData.safetyDutyRole,
          updatedAt: new Date().toISOString()
        }), { merge: true });
        logEvent('FIREBASE_SYNC', `Synchronized users/${targetAuthUid} safetyDutyRole to ${cleanUserData.safetyDutyRole}`);
      } catch (profileSyncErr) {
        console.warn(`[USER_PROFILE_DUTY_ROLE_SYNC_FAILED] UID: ${targetAuthUid}`, profileSyncErr);
      }
    }
  } catch (err: any) {
    console.error('Failed to save user account to remote:', err);
    if (
      err?.code === 'permission-denied' ||
      String(err?.message || '').includes('Missing or insufficient permissions')
    ) {
      const permErr = new Error(
        '사용자 계정 클라우드 저장 권한이 없습니다. 로컬 저장은 유지됩니다. Google 관리자 계정으로 로그인했는지 확인해 주세요.'
      );
      (permErr as any).code = 'permission-denied';
      throw permErr;
    }
    throw new Error('사용자 계정 저장 중 오류가 발생했습니다. 상세: ' + (err?.message || err));
  }
}

/**
 * 3. 원격 비즈니스 계정 하나를 Firestore 'user_accounts'에서 영구 삭제 처리합니다.
 * @function deleteUserAccountFromRemote
 * @param {Firestore} db - Firestore 인스턴스
 * @param {string} accountId - 삭제할 유저의 로그인 ID
 * @returns {Promise<void>}
 */
export async function deleteUserAccountFromRemote(db: Firestore, accountId: string): Promise<void> {
  logFunctionCall('firebaseSync.deleteUserAccountFromRemote', { accountId });
  try {
    const docRef = doc(db, USER_ACCOUNTS_COLLECTION, accountId);
    await runWithTimeout(deleteDoc(docRef), 2000);
    logEvent('FIREBASE_SYNC', `Successfully deleted user account [${accountId}] from remote Firestore.`);

    // PostgreSQL osh.user_accounts에서도 동시 삭제합니다.
    // App 로그인 계정 로더가 PostgreSQL을 함께 사용하므로 fire-and-forget으로 두면
    // 삭제된 계정이 다음 새로고침 때 다시 나타나는 "ghost account"가 발생할 수 있습니다.
    let pgDeleted = await deleteRowFromPostgres('user_accounts', accountId);
    if (!pgDeleted) {
      console.warn('[POSTGRES_USER_DUAL_DELETE_RETRY]', accountId);
      await new Promise(resolve => setTimeout(resolve, 250));
      pgDeleted = await deleteRowFromPostgres('user_accounts', accountId);
    }
    if (!pgDeleted) {
      console.error('[POSTGRES_USER_DUAL_DELETE_FAILED]', accountId);
    }

    // 삭제 성공 시 메모리 캐시 및 로컬 영속화 스토리지 즉각 갱신 (Stale 방지)
    const currentList = userAccountsCache?.data || (() => {
      try {
        const stored = localStorage.getItem(USER_ACCOUNTS_STORAGE_KEY);
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    })();
    const filtered = currentList.filter(u => u.id !== accountId);
    userAccountsCache = { data: filtered, timestamp: Date.now() };
    try {
      localStorage.setItem(USER_ACCOUNTS_STORAGE_KEY, JSON.stringify(filtered));
      localStorage.setItem(USER_ACCOUNTS_FETCHED_KEY, String(Date.now()));
      localStorage.setItem('safety_guardians_user_accounts_cache', JSON.stringify(filtered));
    } catch (_) {}
    saveAllUsers(filtered);
  } catch (err) {
    console.error('Failed to deleted user account from remote:', err);
    throw err;
  }
}

/**
 * 4. 전역 원격 사업장별 정밀 현황(설비/인력 구성 정보)을 Firestore와 양방향 동기화 처리합니다.
 * Persistent TTL 캐시 및 인플라이트 중복방지가 적용되어 불필요한 Firestore Read를 0회로 절감합니다.
 * @function syncWorkplaceStatusesFromRemote
 * @param {Firestore} db - Firestore 인스턴스
 * @param {boolean} [forceRefresh=false] - 캐시를 무시하고 강제 조회할지 여부
 * @returns {Promise<Record<string, WorkplaceStatus>>} 로딩 완료된 최신 사업장 정보 매핑 맵
 */
export async function syncWorkplaceStatusesFromRemote(db: Firestore, forceRefresh: boolean = false): Promise<Record<string, WorkplaceStatus>> {
  logFunctionCall('firebaseSync.syncWorkplaceStatusesFromRemote', { forceRefresh });
  const now = Date.now();

  // (1) TTL 메모리 캐시 유효 시 즉시 반환 (Firestore Read 0회)
  if (!forceRefresh && workplaceStatusCache && (now - workplaceStatusCache.timestamp < WORKPLACE_STATUS_TTL_MS)) {
    trackCacheHit(WORKPLACE_STATUS_COLLECTION, Object.keys(workplaceStatusCache.data).length, 'firebaseSync.workplaceStatusCache');
    return workplaceStatusCache.data;
  }

  // (1.5) 영속화 localStorage TTL 캐시 유효 시 즉시 반환 (페이지 새로고침/F5 이후에도 Firestore Read 0회)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(WORKPLACE_STATUS_FETCHED_KEY);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < WORKPLACE_STATUS_TTL_MS)) {
        const storedMap = localStorage.getItem(WORKPLACE_STATUS_STORAGE_KEY);
        if (storedMap) {
          const parsed = JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
          if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
            workplaceStatusCache = { data: parsed, timestamp: lastFetched };
            trackCacheHit(WORKPLACE_STATUS_COLLECTION, Object.keys(parsed).length, 'firebaseSync.workplaceStatusPersistentCache');
            return parsed;
          }
        }
      }
    } catch (e) {
      console.warn('[WORKPLACE_STATUS_PERSISTENT_CACHE_WARN]', e);
    }
  }

  if (isQuotaCurrentlyExceeded()) {
    console.warn('Skipping remote workplace statuses fetch: active Firestore quota limitation. Using local cache fallback.');
    const storedMap = localStorage.getItem(WORKPLACE_STATUS_STORAGE_KEY);
    if (storedMap) {
      try {
        return JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
      } catch {
        return {};
      }
    }
    return {};
  }

  // (3) In-flight Promise Deduplication (동시 다중 호출 시 1회만 네트워크 요청)
  if (pendingWorkplaceStatusPromise) {
    trackDedupedRequest(WORKPLACE_STATUS_COLLECTION, 'firebaseSync.pendingWorkplaceStatus');
    return pendingWorkplaceStatusPromise;
  }

  pendingWorkplaceStatusPromise = (async () => {
    try {
      const colRef = collection(db, WORKPLACE_STATUS_COLLECTION);
      const snap = await runWithTimeout(getDocs(colRef), 3000);
      
      // (A) 만약 파이어스토어에 개별 사업장 현황 데이터가 전단 전무하다면 (최초 데이터베이스 생성 시)
      if (snap.empty) {
        logEvent('FIREBASE_SYNC', 'Remote workplace statuses are empty. Return local standard placeholders without auto-seeding to remote.');
        const initialMap: Record<string, WorkplaceStatus> = {};
        
        // 29개 전체 사업장을 순회하며 본사 배포 기본 공란 템플릿(Seeding) 생성
        for (const wp of WORKPLACES) {
          const item: WorkplaceStatus = {
            ...getInitialWorkplaceStatus(),
            siteId: wp.id,
            siteName: wp.name,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            createdBy: 'system_seed',
            updatedBy: 'system_seed'
          };
          initialMap[wp.id] = item;
        }
        
        // 로컬 스토리지 기입 연동
        localStorage.setItem(WORKPLACE_STATUS_STORAGE_KEY, JSON.stringify(initialMap));
        localStorage.setItem(WORKPLACE_STATUS_FETCHED_KEY, String(Date.now()));
        workplaceStatusCache = { data: initialMap, timestamp: Date.now() };
        return initialMap;
      }
      
      // (B) 원격지에 사업장별 상세 현황이 풍족히 있다면, 마이그레이션 다운로드 하여 맵 구조로 치환 후 로컬 세인팅
      const remoteMap: Record<string, WorkplaceStatus> = {};
      snap.forEach((docRef) => {
        const data = docRef.data() as WorkplaceStatus;
        if (data.siteId) {
          remoteMap[data.siteId] = syncWorkplaceStatusFields(data);
        }
      });
      
      // 맵 구조를 로컬 스토리지 및 메모리 캐시에 동조
      localStorage.setItem(WORKPLACE_STATUS_STORAGE_KEY, JSON.stringify(remoteMap));
      localStorage.setItem(WORKPLACE_STATUS_FETCHED_KEY, String(Date.now()));
      workplaceStatusCache = { data: remoteMap, timestamp: Date.now() };
      trackFirestoreRead(WORKPLACE_STATUS_COLLECTION, snap.size, 'firebaseSync.syncWorkplaceStatusesFromRemote');
      logEvent('FIREBASE_SYNC', `Pulled ${Object.keys(remoteMap).length} workplace status entities and synched map cache.`);
      return remoteMap;
    } catch (error) {
      if (isQuotaExceededError(error)) {
        console.warn('Remote workplace status synchronization bypassed due to Firestore quota limitation. Bypassing to local storage fallback.');
        setQuotaExceeded('read', error);
      } else {
        console.error('Remote workplace status synchronization failure:', error);
      }
      
      // 예외 시에는 로컬 스토리지의 기존 맵 캐시를 파싱해서 반환
      const storedMap = localStorage.getItem(WORKPLACE_STATUS_STORAGE_KEY);
      if (storedMap) {
        try {
          return JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
        } catch {
          return {};
        }
      }
      return {};
    } finally {
      pendingWorkplaceStatusPromise = null;
    }
  })();

  return pendingWorkplaceStatusPromise;
}

/**
 * 5. 특정 사업장 한 개소의 설비/기제 상태를 원격 Firestore 및 로컬 캐시에 동시 커밋 처리합니다.
 * @function saveWorkplaceStatusToRemote
 * @param {Firestore} db - Firestore 데이터베이스 커넥트
 * @param {string} siteId - 사업장 고유 ID (예: "W01")
 * @param {string} siteName - 사업장명 (예: "1 제1사업장")
 * @param {WorkplaceStatus} status - 저장 대상 상세 현황 데이터셋
 * @param {string} currentUserId - 작업을 실행하는 로그인 사용자 아이디 (로그 수집용)
 * @returns {Promise<void>}
 */
export async function saveWorkplaceStatusToRemote(
  db: Firestore,
  siteId: string,
  siteName: string,
  status: WorkplaceStatus,
  currentUserId: string
): Promise<void> {
  logFunctionCall('firebaseSync.saveWorkplaceStatusToRemote', { siteId, siteName, currentUserId });
  
  const targetPath = `${WORKPLACE_STATUS_COLLECTION}/${siteId}`;
  try {
    const timestamp = new Date().toISOString();
    
    // (A) Firestore 전송용으로 규격화된 필수 메타 데이터 병합
    const rawPayload: WorkplaceStatus = {
      ...status,
      siteId,
      siteName,
      createdAt: status.createdAt || timestamp,
      updatedAt: timestamp,
      createdBy: status.createdBy || currentUserId,
      updatedBy: currentUserId
    };
    const payload = syncWorkplaceStatusFields(rawPayload);
    
    // (B) 원격 Firestore 쓰기 실행
    await runWithTimeout(setDoc(doc(db, WORKPLACE_STATUS_COLLECTION, siteId), payload), 2000);
    
    // (C) 로컬 캐시 스토리지 맵 최신화 동조화
    const storedMap = localStorage.getItem(WORKPLACE_STATUS_STORAGE_KEY);
    let map: Record<string, WorkplaceStatus> = {};
    if (storedMap) {
      try {
        map = JSON.parse(storedMap);
      } catch {
        map = {};
      }
    }
    map[siteId] = payload;
    localStorage.setItem(WORKPLACE_STATUS_STORAGE_KEY, JSON.stringify(map));
    localStorage.setItem(WORKPLACE_STATUS_FETCHED_KEY, String(Date.now()));
    workplaceStatusCache = { data: map, timestamp: Date.now() };
    
    // 호환용 레거시 전역 단독 키에도 동시 미러링 전파
    localStorage.setItem('safety_guardians_global_workplace_status', JSON.stringify(payload));
    
    logEvent('FIREBASE_SYNC', `Successfully synchronized workplace status for [${siteName}] to Firestore path: ${targetPath}`);
  } catch (error) {
    console.error('Failed to serialize workplace status to remote database (Fallen back to local storage):', error);
    logEvent('FIREBASE_SYNC_FALLBACK', `Proceeding with local fallbacks due to Firestore saving block on workplace ${siteId}`);

    const timestamp = new Date().toISOString();
    const payload: WorkplaceStatus = {
      ...status,
      siteId,
      siteName,
      createdAt: status.createdAt || timestamp,
      updatedAt: timestamp,
      createdBy: status.createdBy || currentUserId,
      updatedBy: currentUserId
    };
    const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
    let map: Record<string, WorkplaceStatus> = {};
    if (storedMap) {
      try {
        map = JSON.parse(storedMap);
      } catch {
        map = {};
      }
    }
    map[siteId] = payload;
    localStorage.setItem('safety_guardians_workplace_status_map', JSON.stringify(map));
    localStorage.setItem('safety_guardians_global_workplace_status', JSON.stringify(payload));
  }
}

/**
 * 외부 배포판: 기존 회사 전용 사업장 주소 일괄 수정(마이그레이션)은 제거되었습니다.
 * 호출부 호환을 위해 입력 목록을 그대로 반환합니다.
 */
export async function runWorkplaceAddressMigration(_db: Firestore, list: Workplace[]): Promise<Workplace[]> {
  return list;
}

/**
 * 6. 전역 원격 사업장 목록(Workplace)을 Firestore 및 로컬 캐시와 양방향 동기화 처리합니다.
 * Persistent TTL 캐시 및 인플라이트 중복방지가 적용되어 불필요한 Firestore Read를 0회로 절감합니다.
 * @function syncWorkplacesFromRemote
 * @param {Firestore} db - Firestore 데이터베이스 커넥티비티 인스턴스
 * @param {boolean} [forceRefresh=false] - 캐시를 무시하고 강제 조회할지 여부
 * @returns {Promise<Workplace[]>} 최종 동기화 완료되어 내려받은 최신 사업장 리스트 배열
 */
export async function syncWorkplacesFromRemote(db: Firestore, forceRefresh: boolean = false): Promise<Workplace[]> {
  logFunctionCall('firebaseSync.syncWorkplacesFromRemote', { forceRefresh });
  
  if (isQuotaCurrentlyExceeded()) {
    console.warn('Skipping remote workplaces fetch: active Firestore quota limitation. Using local cache fallback.');
    const stored = localStorage.getItem('safety_guardians_dynamic_workplaces');
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as Workplace[];
        const migrated = await runWorkplaceAddressMigration(db, parsed);
        updateWorkplacesInPlace(migrated);
        return migrated;
      } catch {
        const migrated = await runWorkplaceAddressMigration(db, WORKPLACES);
        return migrated;
      }
    }
    const migrated = await runWorkplaceAddressMigration(db, WORKPLACES);
    return migrated;
  }

  try {
    const rawList = await getCachedWorkplaces(db, forceRefresh);
    
    if (rawList.length === 0) {
      logEvent('FIREBASE_SYNC', 'Remote workplaces are empty. Return local workplaces without auto-seeding to remote.');
      const list: Workplace[] = WORKPLACES.map(w => ({
        ...w,
        status: w.status || 'active',
        statusLabel: w.statusLabel || '운영중',
        isActive: w.isActive !== false,
        isDeleted: w.isDeleted || false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: 'system_seed',
        updatedBy: 'system_seed'
      }));

      const migrated = await runWorkplaceAddressMigration(db, list);
      localStorage.setItem('safety_guardians_dynamic_workplaces', JSON.stringify(migrated));
      updateWorkplacesInPlace(migrated);
      return migrated;
    }

    const list: Workplace[] = rawList.map((data: any) => ({
      ...data,
      id: data.id,
      status: data.status || 'active',
      statusLabel: data.statusLabel || '운영중',
      isActive: data.isActive !== false,
      isDeleted: data.isDeleted || false
    }));

    // ID 기준 오름차순 정렬 (W01, W02...)
    list.sort((a, b) => {
      const aNum = parseInt(a.id.replace(/\D/g, ''), 10);
      const bNum = parseInt(b.id.replace(/\D/g, ''), 10);
      if (!isNaN(aNum) && !isNaN(bNum)) {
        return aNum - bNum;
      }
      return a.id.localeCompare(b.id);
    });

    const migrated = await runWorkplaceAddressMigration(db, list);
    localStorage.setItem('safety_guardians_dynamic_workplaces', JSON.stringify(migrated));
    updateWorkplacesInPlace(migrated);
    logEvent('FIREBASE_SYNC', `Pulled ${migrated.length} workplaces from remote Firestore successfully.`);
    return migrated;
  } catch (err) {
    console.error('Failed to sync workplaces from remote:', err);
    const stored = localStorage.getItem('safety_guardians_dynamic_workplaces');
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as Workplace[];
        const migrated = await runWorkplaceAddressMigration(db, parsed);
        updateWorkplacesInPlace(migrated);
        return migrated;
      } catch {
        const migrated = await runWorkplaceAddressMigration(db, WORKPLACES);
        return migrated;
      }
    }
    const migrated = await runWorkplaceAddressMigration(db, WORKPLACES);
    return migrated;
  }
}

/**
 * 7. 특정 사업장 목록 정보를 Firestore 및 로컬 캐시에 저장하고, 변경 로그(workplace_change_logs)를 기록합니다.
 * @function saveWorkplaceToCloud
 */
export async function saveWorkplaceToCloud(
  db: Firestore, 
  workplace: Workplace, 
  currentUserId: string,
  logAction?: 'create' | 'pause' | 'close' | 'resume' | 'update',
  reason?: string,
  beforeState?: any
): Promise<void> {
  logFunctionCall('firebaseSync.saveWorkplaceToCloud', { workplaceId: workplace.id, currentUserId, logAction });

  const clean = removeUndefinedDeep({
    ...workplace,
    updatedAt: new Date().toISOString(),
    updatedBy: currentUserId
  });

  try {
    // A. workplaces 컬렉션에 저장
    await runWithTimeout(setDoc(doc(db, 'workplaces', workplace.id), clean, { merge: true }), 2000);

    // B. workplace_status 기본 슬롯 존재 여부 체크 및 Seeding 연동
    const statusDocRef = doc(db, WORKPLACE_STATUS_COLLECTION, workplace.id);
    let statusExists = false;
    try {
      const snap = await runWithTimeout(getDoc(statusDocRef), 1500);
      statusExists = snap.exists();
    } catch (e) {
      console.warn('Checking workplace status existence failed:', e);
    }

    if (!statusExists) {
      const initialStatus = {
        ...getInitialWorkplaceStatus(),
        siteId: workplace.id,
        siteName: workplace.name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUserId,
        updatedBy: currentUserId
      };
      await runWithTimeout(setDoc(statusDocRef, removeUndefinedDeep(initialStatus)), 2000)
        .catch(e => console.warn('Failed to seed workplace_status for new workplace:', e));
    }

    // C. 변경 이력 로그(workplace_change_logs) 작성
    if (logAction) {
      const logId = `LOG_${workplace.id}_${Date.now()}`;
      const changeLog = {
        id: logId,
        workplaceId: workplace.id,
        workplaceName: workplace.name,
        action: logAction,
        before: beforeState ? removeUndefinedDeep(beforeState) : null,
        after: clean,
        reason: reason || '',
        changedAt: new Date().toISOString(),
        changedBy: currentUserId
      };
      await runWithTimeout(setDoc(doc(db, 'workplace_change_logs', logId), removeUndefinedDeep(changeLog)), 2000)
        .catch(e => console.error('Failed to write workplace change log:', e));
    }

    // D. 로컬 캐시 갱신
    const stored = localStorage.getItem('safety_guardians_dynamic_workplaces');
    let localList: Workplace[] = [];
    if (stored) {
      try {
        localList = JSON.parse(stored) as Workplace[];
      } catch {
        localList = [...WORKPLACES];
      }
    } else {
      localList = [...WORKPLACES];
    }

    const index = localList.findIndex(wp => wp.id === workplace.id);
    if (index >= 0) {
      localList[index] = { ...localList[index], ...clean };
    } else {
      localList.push(clean as Workplace);
    }

    localStorage.setItem('safety_guardians_dynamic_workplaces', JSON.stringify(localList));
    updateWorkplacesInPlace(localList);

    logEvent('FIREBASE_SYNC', `Successfully saved workplace [${workplace.name}] and updated cache.`);
  } catch (err: any) {
    console.error('Failed to save workplace to remote:', err);
    throw err;
  }
}

// In-flight request deduplication & TTL cache for accident records
const accidentRecordsCacheByScope = new Map<string, { data: AccidentRecord[]; timestamp: number }>();
const pendingAccidentRecordsPromiseByScope = new Map<string, Promise<AccidentRecord[]>>();
const ACCIDENT_RECORDS_TTL_MS = 15 * 60 * 1000; // 15 minutes Persistent TTL

function getAccidentScopeKey(scopeSiteId?: string): string {
  const raw = String(scopeSiteId || '').trim();
  return raw ? raw.toUpperCase() : 'ALL';
}

function getAccidentLocalCacheKeys(scopeSiteId?: string): { dataKey: string; timestampKey: string } {
  const scopeKey = getAccidentScopeKey(scopeSiteId);
  if (scopeKey === 'ALL') {
    return {
      dataKey: 'safety_guardians_accident_records',
      timestampKey: 'safety_guardians_accident_records_last_fetched'
    };
  }
  const safeScope = scopeKey.replace(/[^A-Z0-9_-]/g, '_');
  return {
    dataKey: `safety_guardians_accident_records_scope_${safeScope}`,
    timestampKey: `safety_guardians_accident_records_last_fetched_scope_${safeScope}`
  };
}

function buildAccidentSiteIdVariants(scopeSiteId: string): string[] {
  const raw = String(scopeSiteId || '').trim();
  if (!raw) return [];

  const variants = new Set<string>([raw]);
  const wMatch = raw.match(/^W0*(\d+)$/i);
  const numericMatch = raw.match(/^0*(\d+)$/);

  const numeric = wMatch?.[1] || numericMatch?.[1];
  if (numeric) {
    const normalized = String(parseInt(numeric, 10));
    variants.add(normalized);
    variants.add(normalized.padStart(2, '0'));
    variants.add(`W${normalized.padStart(2, '0')}`);
    variants.add(`W${normalized}`);
  }

  return Array.from(variants).filter(Boolean);
}

export function invalidateAccidentRecordsCache(): void {
  accidentRecordsCacheByScope.clear();
  pendingAccidentRecordsPromiseByScope.clear();
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (
        key === 'safety_guardians_accident_records_last_fetched' ||
        key?.startsWith('safety_guardians_accident_records_last_fetched_scope_')
      ) {
        localStorage.removeItem(key);
      }
    }
  } catch (_) {}
}

/**
 * 8. 원격 Firestore 로부터 재해사고 이력 목록을 풀링하여 로컬 캐시에 저장합니다.
 * @function syncAccidentRecordsFromRemote
 * @param {Firestore} db - Firestore 데이터베이스 인스턴스
 * @param {boolean} [forceRefresh=false] - 강제 갱신 여부
 * @param {string} [scopeSiteId] - 비관리자 사업장 제한 조회용 siteId (예: W04)
 * @returns {Promise<AccidentRecord[]>} 불러온 재해사고 이력 목록
 */
export async function syncAccidentRecordsFromRemote(
  db: Firestore,
  forceRefresh: boolean = false,
  scopeSiteId?: string
): Promise<AccidentRecord[]> {
  const scopeKey = getAccidentScopeKey(scopeSiteId);
  const localKeys = getAccidentLocalCacheKeys(scopeSiteId);
  logFunctionCall('firebaseSync.syncAccidentRecordsFromRemote', { forceRefresh, scopeSiteId, scopeKey });
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read) — 사업장 스코프별 완전 분리
  const memoryCache = accidentRecordsCacheByScope.get(scopeKey);
  if (!forceRefresh && memoryCache && (now - memoryCache.timestamp < ACCIDENT_RECORDS_TTL_MS)) {
    trackCacheHit(`accident_records:${scopeKey}`, memoryCache.data.length, 'firebaseSync.accidentRecordsCache.memory');
    return memoryCache.data;
  }

  // 2. Persistent LocalStorage 캐시 확인 (0-Read) — 관리자 전체캐시와 사업장 캐시를 분리
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(localKeys.timestampKey);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < ACCIDENT_RECORDS_TTL_MS)) {
        const cached = localStorage.getItem(localKeys.dataKey);
        if (cached) {
          const list: AccidentRecord[] = JSON.parse(cached);
          accidentRecordsCacheByScope.set(scopeKey, { data: list, timestamp: lastFetched });
          trackCacheHit(`accident_records:${scopeKey}`, list.length, 'firebaseSync.accidentRecordsCache.persistent');
          return list;
        }
      }
    } catch (e) {
      console.warn('Failed to parse persistent accident records cache:', e);
    }
  }

  if (isQuotaCurrentlyExceeded()) {
    console.warn('Skipping remote accident records fetch: active Firestore quota limitation.');
    const cached = localStorage.getItem(localKeys.dataKey);
    return cached ? JSON.parse(cached) : [];
  }

  const pending = pendingAccidentRecordsPromiseByScope.get(scopeKey);
  if (pending) {
    trackDedupedRequest(`accident_records:${scopeKey}`, 'firebaseSync.pendingAccidents');
    return pending;
  }

  const requestPromise = (async () => {
    try {
      const colRef = collection(db, 'accident_records');
      const docMap = new Map<string, any>();
      let totalReadCount = 0;

      const appendSnapshot = (snap: any) => {
        totalReadCount += snap.size || 0;
        snap.forEach((docRef: any) => {
          if (!docMap.has(docRef.id)) {
            docMap.set(docRef.id, docRef);
          }
        });
      };

      if (scopeSiteId) {
        // Firestore 보안규칙은 사업장 사용자의 전체 컬렉션 스캔을 허용하지 않습니다.
        // 반드시 siteId/workplaceId 동등조건으로 제한해서 조회해야 합니다.
        const variants = buildAccidentSiteIdVariants(scopeSiteId);
        let successfulScopedQuery = false;

        for (const variant of variants) {
          try {
            const snap = await runWithTimeout(
              getDocs(query(colRef, where('siteId', '==', variant))),
              3000
            );
            appendSnapshot(snap);
            successfulScopedQuery = true;
          } catch (siteQueryErr: any) {
            console.warn('[ACCIDENT_SCOPED_SITE_QUERY_FAILED]', { variant, siteQueryErr });
          }
        }

        // 레거시 문서 중 siteId 없이 workplaceId만 저장된 경우 보완
        for (const variant of variants) {
          try {
            const snap = await runWithTimeout(
              getDocs(query(colRef, where('workplaceId', '==', variant))),
              3000
            );
            appendSnapshot(snap);
            successfulScopedQuery = true;
          } catch (workplaceQueryErr: any) {
            console.warn('[ACCIDENT_SCOPED_WORKPLACE_QUERY_FAILED]', { variant, workplaceQueryErr });
          }
        }

        if (!successfulScopedQuery) {
          throw new Error(`No permitted scoped accident query succeeded for ${scopeSiteId}`);
        }
      } else {
        // 최고관리자만 전체 컬렉션 조회
        const snap = await runWithTimeout(getDocs(colRef), 3000);
        appendSnapshot(snap);
      }

      const list: AccidentRecord[] = [];
      docMap.forEach((docRef) => {
        const data = docRef.data() as AccidentRecord;
        if (data) {
          // 4단계 및 레거시 결재선 모두 대응하여 서명 이미지 로컬 복원 하이드레이션
          const approval = data.approval;
          if (approval && approval.steps) {
            approval.steps = approval.steps.map(step => {
              if (step.signatureId && !step.signatureImageUrl) {
                const localImg = getLocalSignature(step.signatureId);
                if (localImg) {
                  return {
                    ...step,
                    signatureImageUrl: localImg
                  };
                }
              }
              return step;
            });
          }
          list.push({
            ...data,
            id: data.id || docRef.id,
            approval
          });
        }
      });

      // 재해발생일 기준 내림차순 정렬 (최신순)
      list.sort((a, b) => new Date(b.accidentDate).getTime() - new Date(a.accidentDate).getTime());

      const fetchTime = Date.now();
      try {
        localStorage.setItem(localKeys.dataKey, JSON.stringify(list));
        localStorage.setItem(localKeys.timestampKey, String(fetchTime));
      } catch (quotaErr) {
        console.warn('LocalStorage save quota error for accident records:', quotaErr);
      }
      accidentRecordsCacheByScope.set(scopeKey, { data: list, timestamp: fetchTime });

      trackFirestoreRead(`accident_records:${scopeKey}`, totalReadCount, 'firebaseSync.syncAccidentRecordsFromRemote');
      logEvent(
        'FIREBASE_SYNC',
        `Pulled ${list.length} accident records from remote Firestore successfully (scope: ${scopeKey}).`
      );
      return list;
    } catch (err: any) {
      if (isQuotaExceededError(err)) {
        setQuotaExceeded('read', err);
      }
      console.error('Failed to sync accident records from remote:', err);
      const cached = localStorage.getItem(localKeys.dataKey);
      return cached ? JSON.parse(cached) : [];
    } finally {
      pendingAccidentRecordsPromiseByScope.delete(scopeKey);
    }
  })();

  pendingAccidentRecordsPromiseByScope.set(scopeKey, requestPromise);
  return requestPromise;
}

/**
 * 9. 재해사고 이력 정보를 Firestore 및 로컬 캐시에 저장합니다.
 * @function saveAccidentRecordToRemote
 * @param {Firestore} db - Firestore 데이터베이스 인스턴스
 * @param {AccidentRecord} record - 저장할 재해사고 이력 객체
 * @param {string} currentUserId - 편집자 아이디
 * @returns {Promise<void>}
 */
export async function saveAccidentRecordToRemote(
  db: Firestore,
  record: AccidentRecord,
  currentUserId: string
): Promise<void> {
  logFunctionCall('firebaseSync.saveAccidentRecordToRemote', { recordId: record.id, currentUserId });

  // 공통 서비스 모듈의 통합 저장/수정 트랜잭션 함수를 호출합니다 (요구사항 13번 준수)
  let exists = false;
  try {
    const docRef = doc(db, 'accident_records', record.id);
    const snap = await runWithTimeout(getDoc(docRef), 3000);
    exists = snap.exists();
  } catch (err) {
    console.warn('[saveAccidentRecordToRemote] Firestore exists check failed, falling back to local check:', err);
    const localList = getSavedAccidents();
    exists = localList.some(r => r.id === record.id);
  }

  if (exists) {
    await updateAccident(record.id, record);
  } else {
    await createAccident(record);
  }
  invalidateAccidentRecordsCache();
}

/**
 * 10. 재해사고 이력을 소프트 삭제(soft delete) 처리합니다.
 * @function deleteAccidentRecordToRemote
 * @param {Firestore} db - Firestore 데이터베이스 인스턴스
 * @param {string} recordId - 삭제할 사고 기록 ID
 * @param {string} currentUserId - 수행자 아이디
 * @returns {Promise<void>}
 */
export async function deleteAccidentRecordToRemote(
  db: Firestore,
  recordId: string,
  currentUserId: string
): Promise<void> {
  logFunctionCall('firebaseSync.deleteAccidentRecordToRemote', { recordId, currentUserId });

  try {
    // 소프트 삭제를 위해 isDeleted: true 플래그 지정
    const patch = {
      isDeleted: true,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUserId
    };

    // A. Firestore에 업데이트
    await runWithTimeout(setDoc(doc(db, 'accident_records', recordId), patch, { merge: true }), 2000);
    invalidateAccidentRecordsCache();

    // B. 로컬 캐시 갱신
    const stored = localStorage.getItem('safety_guardians_accident_records');
    if (stored) {
      try {
        const localList = JSON.parse(stored) as AccidentRecord[];
        const index = localList.findIndex(r => r.id === recordId);
        if (index >= 0) {
          localList[index] = { ...localList[index], ...patch } as AccidentRecord;
          localStorage.setItem('safety_guardians_accident_records', JSON.stringify(localList));
        }
      } catch (err) {
        console.error('Failed to update local cache during accident deletion:', err);
      }
    }

    logEvent('FIREBASE_SYNC', `Successfully soft-deleted accident record [${recordId}].`);
  } catch (err) {
    console.error('Failed to soft-delete accident record from remote:', err);
    throw err;
  }
}

