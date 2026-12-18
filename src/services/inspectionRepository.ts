/**
 * @file inspectionRepository.ts
 * @description SAFETY GUARDIANS의 점검 요약본(inspection_summaries) 및 상세 기록(inspections)을
 *              비용 최적화(Billable Read Units & Listeners 최소화) 방식으로 통합 관리하는 레포지토리 서비스입니다.
 *              - 목록/대시보드는 경량 'inspection_summaries' 컬렉션 조회
 *              - 15분 TTL 영속화 캐시 (localStorage + 메모리 캐시)
 *              - 4초 수동 새로고침 디바운스 및 쿨다운 가드
 *              - 동일 쿼리 In-flight Promise 중복 방지 (Deduplication)
 *              - 상세 편집/인쇄 시에만 단일 doc 'inspections/{id}' 온디맨드 getDoc 조회
 *              - 저장/삭제 시 'inspections' 및 'inspection_summaries' 동시 원자적 동기화
 */

import { 
  Firestore, 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  deleteDoc, 
  query, 
  where, 
  Query, 
  serverTimestamp 
} from 'firebase/firestore';
import { InspectionRecord, InspectionSummary, CurrentUser } from '../types';
import { APP_CONFIG } from '../config';
import { logFunctionCall, logEvent } from '../utils/logger';
import { 
  trackFirestoreRead, 
  trackFirestoreWrite, 
  trackCacheHit, 
  trackDedupedRequest 
} from '../utils/firestoreUsageTracker';
import { isQuotaExceededError, runWithTimeout, ensureFirebaseAuth } from '../utils/firebase';
import { setQuotaExceeded, isQuotaCurrentlyExceeded } from '../utils/quotaManager';
import { 
  loadFullRecordFromIndexedDB, 
  saveFullRecordToIndexedDB, 
  sanitizeInspectionListForLocalStorage 
} from '../utils/inspectionDraftStorage';
import { sanitizeInspectionForFirestore } from '../utils/autoSyncService';
import { syncInspectionSummaryToFirestore, buildInspectionSummary } from '../utils/inspectionSummaryHelper';

// ==========================================
// 1. 메모리 캐시 및 내부 상태 레지스트리
// ==========================================

interface CachedListEntry {
  data: InspectionRecord[];
  timestamp: number;
  scopeKey: string;
}

interface MasterCacheEntry<T> {
  data: T;
  timestamp: number;
  ttlMs: number;
}

// 개별 점검기록 메모리 캐시 (ID -> InspectionRecord)
const memoryInspectionsMap = new Map<string, InspectionRecord>();

// 목록 메모리 캐시 (scopeKey -> CachedListEntry)
const memoryListCache = new Map<string, CachedListEntry>();

// 마스터 컬렉션 TTL 캐시
const masterCache = new Map<string, MasterCacheEntry<any>>();

// 중복 비동기 요청 방지용 (Key -> In-flight Promise)
const pendingPromises = new Map<string, Promise<any>>();

// 새로고침 쿨다운 (scopeKey -> lastManualRefreshTime)
const refreshCooldownMap = new Map<string, number>();
const REFRESH_COOLDOWN_MS = 4000; // 4초 쿨다운

// TTL 설정 (밀리초) - 단순 메뉴 조회 시 반복적인 네트워크 낭비를 원천 차단하기 위해 60분(1시간)으로 최적화
const TTL_SUMMARIES = 60 * 60 * 1000; // 요약본 60분
const TTL_WORKPLACES = 60 * 60 * 1000; // 사업장 마스터 60분
const TTL_TEMPLATES = 60 * 60 * 1000; // 템플릿 60분
const TTL_SCHEDULES = 60 * 60 * 1000; // 점검일정 60분
const TTL_USERS = 60 * 60 * 1000; // 사용자 목록 60분

// ==========================================
// 2. 헬퍼 함수
// ==========================================

/**
 * @function getScopeKeyForUser
 * @description 사용자의 권한 및 스코프에 따른 고유 캐시 키를 생성합니다.
 * @param {CurrentUser | null} user - 현재 세션 사용자 객체
 * @returns {string} 스코프 식별 키
 */
export function getScopeKeyForUser(user: CurrentUser | null): string {
  logFunctionCall('inspectionRepository.getScopeKeyForUser', { userId: user?.id, role: user?.role });
  if (!user) return 'ANONYMOUS';
  if (user.role === 'admin' || user.isAdmin || user.scope === 'all') {
    return 'ADMIN_ALL';
  }
  const site = user.plantId || user.workplaceId || user.siteName || user.workplaceName || 'SITE_UNKNOWN';
  return `SITE_${site}`;
}

/**
 * @function buildScopeQuery
 * @description 사용자 권한에 맞는 Firestore 쿼리를 생성합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {CurrentUser} user - 현재 사용자 객체
 * @param {string} [collectionName='inspection_summaries'] - 대상 컬렉션명 (기본: inspection_summaries)
 * @returns {Query} 계정 권한별 Firestore 쿼리
 */
export function buildScopeQuery(
  db: Firestore, 
  user: CurrentUser, 
  collectionName: string = 'inspection_summaries'
): Query {
  logFunctionCall('inspectionRepository.buildScopeQuery', { userId: user.id, role: user.role, collectionName });
  
  if (user.role === 'admin' || user.isAdmin || user.scope === 'all') {
    return query(collection(db, collectionName));
  }

  if (user.plantId) {
    return query(
      collection(db, collectionName),
      where('workplaceId', '==', user.plantId)
    );
  }

  const fallbackSite = user.siteName || user.workplaceName || '';
  if (fallbackSite) {
    return query(
      collection(db, collectionName),
      where('workplaceName', '==', fallbackSite)
    );
  }

  return query(
    collection(db, collectionName),
    where('workplaceId', '==', '__RESTRICTED_EMPTY__')
  );
}

// ==========================================
// 3. 점검 목록 및 요약본 조회 (Lightweight Summary Fetching)
// ==========================================

/**
 * @function getInspectionSummaries
 * @description Firestore 'inspection_summaries' 경량 컬렉션으로부터 점검 요약 목록을 조회합니다.
 *              - 15분 영속화 TTL 캐시 및 메모리 캐시가 적용되어 대다수 조회 시 0 Firestore Reads를 달성합니다.
 *              - 대용량 문항/답변/사진/서명이 제외된 경량 문서만을 수신하여 대역폭 및 비용을 대폭 절감합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {CurrentUser} user - 현재 사용자 세션
 * @param {{ forceRefresh?: boolean }} [options] - 강제 새로고침 여부
 * @returns {Promise<InspectionRecord[]>} 점검 요약본 목록 (InspectionRecord 호환)
 */
export async function getInspectionSummaries(
  db: Firestore,
  user: CurrentUser,
  options?: { forceRefresh?: boolean }
): Promise<InspectionRecord[]> {
  logFunctionCall('inspectionRepository.getInspectionSummaries', { userId: user.id, forceRefresh: options?.forceRefresh });
  const scopeKey = getScopeKeyForUser(user);
  const now = Date.now();

  const storageKey = `safety_guardians_summaries_${scopeKey}`;
  const fetchedKey = `safety_guardians_summaries_last_fetched_${scopeKey}`;

  // 1. 강제 새로고침이 아니고 메모리 캐시가 유효한 경우 즉시 반환 (0 Reads)
  if (!options?.forceRefresh) {
    const cached = memoryListCache.get(scopeKey);
    if (cached && (now - cached.timestamp < TTL_SUMMARIES)) {
      trackCacheHit('inspection_summaries', cached.data.length, 'inspectionRepository.memoryListCache');
      return cached.data;
    }
  }

  // 2. 영속화 localStorage TTL 캐시 확인 (새로고침 시에도 0 Reads 보장)
  if (!options?.forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(fetchedKey);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < TTL_SUMMARIES)) {
        const stored = localStorage.getItem(storageKey);
        if (stored) {
          const list = JSON.parse(stored) as InspectionRecord[];
          if (Array.isArray(list)) {
            memoryListCache.set(scopeKey, {
              data: list,
              timestamp: lastFetched,
              scopeKey
            });
            trackCacheHit('inspection_summaries', list.length, 'inspectionRepository.persistentStorageCache');
            return list;
          }
        }
      }
    } catch (e) {
      console.warn('[SUMMARIES_PERSISTENT_CACHE_WARN]', e);
    }
  }

  // 3. 수동 새로고침 쿨다운 검사 (4초 이내 연타 방지)
  if (options?.forceRefresh) {
    const lastRefresh = refreshCooldownMap.get(scopeKey) || 0;
    if (now - lastRefresh < REFRESH_COOLDOWN_MS) {
      console.log(`[REPOSITORY_DEBOUNCE] Refresh throttled for ${scopeKey}. Serving cache.`);
      const cached = memoryListCache.get(scopeKey);
      if (cached) {
        trackCacheHit('inspection_summaries', cached.data.length, 'inspectionRepository.cooldownDebounce');
        return cached.data;
      }
    }
    refreshCooldownMap.set(scopeKey, now);
  }

  // 4. 할당량 초과 시 현재 스코프 전용 로컬 요약본 캐시 반환 (Generic 캐시 참조 배제)
  if (isQuotaCurrentlyExceeded()) {
    console.warn(`[REPOSITORY_QUOTA_ACTIVE] Quota active. Retrieving scope summaries cache for ${scopeKey}.`);
    return getScopeSummaryFallback(scopeKey);
  }

  // 5. In-flight Promise Deduplication (동일 스코프 동시 호출 병합)
  const promiseKey = `getSummaries_${scopeKey}`;
  if (pendingPromises.has(promiseKey)) {
    trackDedupedRequest('inspection_summaries', 'inspectionRepository.pendingSummariesPromise');
    return pendingPromises.get(promiseKey)!;
  }

  const fetchPromise = (async () => {
    try {
      await ensureFirebaseAuth();
      const q = buildScopeQuery(db, user, 'inspection_summaries');
      
      const snap = await runWithTimeout(getDocs(q), 8000);
      const list: InspectionRecord[] = [];

      snap.forEach((docSnap) => {
        const item = docSnap.data() as InspectionSummary;
        
        // 점수 일관성 보정: finalScore와 applicableMaxScore가 유효하면 normalizedScore 재검증
        let itemNormalizedScore = item.normalizedScore;
        const appMax = Number(item.applicableMaxScore || 0);
        const fScore = item.finalScore !== undefined && item.finalScore !== null ? Number(item.finalScore) : undefined;
        if (fScore !== undefined && appMax > 0) {
          const expectedNorm = Math.round((fScore / appMax) * 100 * 100) / 100;
          if (itemNormalizedScore === null || itemNormalizedScore === undefined || Math.abs(itemNormalizedScore - expectedNorm) > 0.05) {
            itemNormalizedScore = expectedNorm;
          }
        }

        const normalized: InspectionRecord = {
          ...item,
          id: item.id || docSnap.id,
          date: item.date || item.inspectionDate || '',
          finalScore: fScore !== undefined ? fScore : item.finalScore,
          normalizedScore: itemNormalizedScore,
          achievementRate: itemNormalizedScore,
          isSynced: true,
          isLightweight: true,
          hasFullData: false,
          __isSummary: true,
          __isLightweight: true
        } as unknown as InspectionRecord;

        list.push(normalized);
      });

      // 점검일자 최신순 정렬
      list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

      // 메모리 캐시 저장
      memoryListCache.set(scopeKey, {
        data: list,
        timestamp: Date.now(),
        scopeKey
      });

      // 스코프별 LocalStorage 캐시 저장
      try {
        localStorage.setItem(storageKey, JSON.stringify(list));
        localStorage.setItem(fetchedKey, String(Date.now()));
      } catch (e) {
        console.warn('[LOCAL_STORAGE_SAVE_WARN]', e);
      }

      trackFirestoreRead('inspection_summaries', snap.size, 'inspectionRepository.getInspectionSummaries');
      return list;
    } catch (err: any) {
      if (isQuotaExceededError(err)) {
        setQuotaExceeded('read', err);
      }
      console.warn(`[SUMMARIES_FETCH_FAILED] Falling back to scope summaries cache for ${scopeKey}:`, err);
      return getScopeSummaryFallback(scopeKey);
    } finally {
      pendingPromises.delete(promiseKey);
    }
  })();

  pendingPromises.set(promiseKey, fetchPromise);
  return fetchPromise;
}

/**
 * @function getInspections
 * @description 사용자 권한에 맞는 점검 기록 목록을 가져옵니다.
 *              내부적으로 경량화된 getInspectionSummaries를 호출하여 대용량 inspection 원본 읽기를 방지합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {CurrentUser} user - 현재 사용자 세션
 * @param {{ forceRefresh?: boolean }} [options] - 강제 새로고침 여부
 * @returns {Promise<InspectionRecord[]>} 점검 요약본 목록
 */
export async function getInspections(
  db: Firestore,
  user: CurrentUser,
  options?: { forceRefresh?: boolean }
): Promise<InspectionRecord[]> {
  logFunctionCall('inspectionRepository.getInspections', { userId: user.id, forceRefresh: options?.forceRefresh });
  return getInspectionSummaries(db, user, options);
}

// ==========================================
// 4. 상세 단일 점검 온디맨드 조회 (On-Demand Detail Fetching)
// ==========================================

/**
 * @function getInspectionById
 * @description 단일 점검의 전체 상세 데이터(문항, 답변, 사진, 서명)를 온디맨드로 조회합니다.
 *              (메모리 -> IndexedDB -> Firestore getDoc 1회 순서로 탐색하여 네트워크와 비용을 최소화합니다)
 * @param {Firestore} db - Firestore 인스턴스
 * @param {string} inspectionId - 점검 기록 ID
 * @param {{ forceRemote?: boolean }} [options] - 원격 강제 조회 여부
 * @returns {Promise<InspectionRecord | null>} 전체 점검 상세 기록 객체
 */
export async function getInspectionById(
  db: Firestore,
  inspectionId: string,
  options?: { forceRemote?: boolean }
): Promise<InspectionRecord | null> {
  logFunctionCall('inspectionRepository.getInspectionById', { inspectionId, forceRemote: options?.forceRemote });
  if (!inspectionId) return null;

  // 1. 메모리 캐시 확인 (전체 상세 데이터가 이미 로드되어 있는 경우 즉시 반환)
  if (!options?.forceRemote && memoryInspectionsMap.has(inspectionId)) {
    const memoryRecord = memoryInspectionsMap.get(inspectionId)!;
    if (memoryRecord.hasFullData || (memoryRecord.items && memoryRecord.items.length > 0)) {
      trackCacheHit('inspections', 1, 'inspectionRepository.memoryCache');
      return memoryRecord;
    }
  }

  // 2. IndexedDB 전체 레코드 확인
  if (!options?.forceRemote) {
    try {
      const localFull = await loadFullRecordFromIndexedDB(inspectionId);
      if (localFull && (localFull.items || localFull.answers)) {
        memoryInspectionsMap.set(inspectionId, localFull);
        trackCacheHit('inspections', 1, 'inspectionRepository.indexedDB');
        return localFull;
      }
    } catch (dbErr) {
      console.warn('[INDEXEDDB_LOOKUP_WARN]', dbErr);
    }
  }

  // 3. 할당량 초과 시 로컬에 있는 데이터 최대한 반환
  if (isQuotaCurrentlyExceeded()) {
    return memoryInspectionsMap.get(inspectionId) || null;
  }

  // 4. In-flight Promise Deduplication
  const promiseKey = `getInspection_${inspectionId}`;
  if (pendingPromises.has(promiseKey)) {
    trackDedupedRequest('inspections', 'inspectionRepository.pendingSinglePromise');
    return pendingPromises.get(promiseKey)!;
  }

  const fetchSinglePromise = (async () => {
    try {
      await ensureFirebaseAuth();
      const docRef = doc(db, 'inspections', inspectionId);
      const snap = await runWithTimeout(getDoc(docRef), 6000);

      if (snap.exists()) {
        const record = snap.data() as InspectionRecord;
        const normalized: InspectionRecord = {
          ...record,
          id: record.id || snap.id,
          isSynced: true,
          hasFullData: true,
          isLightweight: false
        };

        memoryInspectionsMap.set(inspectionId, normalized);
        // IndexedDB에도 캐싱 보존
        await saveFullRecordToIndexedDB(normalized, 'synced').catch(() => {});

        trackFirestoreRead('inspections', 1, 'inspectionRepository.getInspectionById');
        return normalized;
      }
      return null;
    } catch (err: any) {
      if (isQuotaExceededError(err)) {
        setQuotaExceeded('read', err);
      }
      console.warn(`[REPOSITORY_GET_DOC_FAILED] ${inspectionId}:`, err);
      return memoryInspectionsMap.get(inspectionId) || null;
    } finally {
      pendingPromises.delete(promiseKey);
    }
  })();

  pendingPromises.set(promiseKey, fetchSinglePromise);
  return fetchSinglePromise;
}

// ==========================================
// 5. 저장 및 삭제 (Write Optimization & Dual Sync)
// ==========================================

/**
 * @function upsertInspectionSummaryCache
 * @description 점검 생성 또는 수정 시, 메모리 캐시 및 localStorage 캐시의 해당 요약본 항목을 즉시 갱신/삽입합니다.
 *              - F5 새로고침 시에도 최신 데이터(21건 등)를 즉시 보존하여 0 Reads 유지
 * @param {InspectionSummary} summary - 갱신/삽입할 요약본 데이터
 * @param {CurrentUser} [user] - 현재 사용자 세션
 */
export function upsertInspectionSummaryCache(summary: InspectionSummary, user?: CurrentUser | null): void {
  logFunctionCall('inspectionRepository.upsertInspectionSummaryCache', { summaryId: summary?.id });
  if (!summary || !summary.id) return;

  const now = Date.now();
  const summaryAsRecord = summary as unknown as InspectionRecord;

  // 1. 갱신 대상 스코프 키 목록 수집
  const scopesToUpdate = new Set<string>();
  if (user) {
    scopesToUpdate.add(getScopeKeyForUser(user));
  }
  scopesToUpdate.add('ADMIN_ALL');
  scopesToUpdate.add('ALL');
  scopesToUpdate.add('ANONYMOUS');
  scopesToUpdate.add('SITE_UNKNOWN');
  if (summary.workplaceId) {
    scopesToUpdate.add(`SITE_${summary.workplaceId}`);
  }
  if (summary.workplaceName) {
    scopesToUpdate.add(`SITE_${summary.workplaceName}`);
  }

  // 현재 활성화된 메모리 캐시 키들도 포함
  memoryListCache.forEach((_, key) => {
    scopesToUpdate.add(key);
  });

  scopesToUpdate.forEach(scopeKey => {
    let currentList: InspectionRecord[] = [];
    const memEntry = memoryListCache.get(scopeKey);
    if (memEntry && Array.isArray(memEntry.data)) {
      currentList = [...memEntry.data];
    } else {
      try {
        const stored = localStorage.getItem(`safety_guardians_summaries_${scopeKey}`);
        if (stored) {
          currentList = JSON.parse(stored);
        }
      } catch (_) {}
    }

    if (currentList.length > 0 || scopeKey === 'ALL' || scopeKey === 'ADMIN_ALL' || (user && scopeKey === getScopeKeyForUser(user))) {
      const idx = currentList.findIndex(item => item && (item.id === summary.id || (item as any).inspectionId === summary.id));
      if (idx >= 0) {
        currentList[idx] = { ...currentList[idx], ...summaryAsRecord };
      } else {
        currentList.unshift(summaryAsRecord);
      }

      memoryListCache.set(scopeKey, {
        data: currentList,
        timestamp: now,
        scopeKey
      });

      try {
        localStorage.setItem(`safety_guardians_summaries_${scopeKey}`, JSON.stringify(currentList));
        localStorage.setItem(`safety_guardians_summaries_last_fetched_${scopeKey}`, String(now));
      } catch (_) {}
    }
  });
}

/**
 * @function saveInspectionRecord
 * @description 점검 상세 기록(inspections) 및 요약본(inspection_summaries)을 안전하게 원격 저장합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {InspectionRecord} record - 저장할 점검 기록
 * @param {CurrentUser} user - 현재 사용자 세션
 * @returns {Promise<{ success: boolean; summarySyncFailed?: boolean; error?: string }>} 저장 결과
 */
export async function saveInspectionRecord(
  db: Firestore,
  record: InspectionRecord,
  user: CurrentUser
): Promise<{ success: boolean; summarySyncFailed?: boolean; error?: string }> {
  logFunctionCall('inspectionRepository.saveInspectionRecord', { id: record.id, userId: user.id });

  // 1. 메모리 캐시 즉시 업데이트
  const updatedRecord: InspectionRecord = {
    ...record,
    isSynced: false,
    updatedAt: record.updatedAt || new Date().toISOString()
  };
  memoryInspectionsMap.set(record.id, updatedRecord);

  // 2. IndexedDB에 전체 데이터 우선 로컬 영속화 (데이터 유실 100% 방지)
  try {
    await saveFullRecordToIndexedDB(updatedRecord, 'waiting');
  } catch (idbErr) {
    console.warn('[INDEXEDDB_SAVE_WARN]', idbErr);
  }

  // 3. 할당량 초과 상태 시 클라우드 전송을 보류하고 로컬 유지
  if (isQuotaCurrentlyExceeded()) {
    console.warn('[SAVE_QUOTA_BYPASS] Quota exceeded. Record safely kept in local IndexedDB.');
    const summaryObj = buildInspectionSummary(updatedRecord);
    upsertInspectionSummaryCache(summaryObj, user);
    return { success: true };
  }

  // 4. Firestore 원격 전송 (inspections + inspection_summaries)
  try {
    await ensureFirebaseAuth();
    const sanitized = sanitizeInspectionForFirestore({
      ...updatedRecord,
      isSynced: true
    });

    const docRef = doc(db, 'inspections', record.id);
    await setDoc(docRef, sanitized, { merge: true });

    // 성공 시 isSynced 마킹
    updatedRecord.isSynced = true;
    memoryInspectionsMap.set(record.id, updatedRecord);
    await saveFullRecordToIndexedDB(updatedRecord, 'synced').catch(() => {});
    trackFirestoreWrite('inspections', 1, 'inspectionRepository.saveInspectionRecord');

    // 5. 경량 요약본(inspection_summaries) 컬렉션 동기화
    const summarySyncRes = await syncInspectionSummaryToFirestore(db, updatedRecord);

    // 6. 요약본 로컬/메모리 캐시 즉시 upsert
    const summaryObj = buildInspectionSummary(updatedRecord);
    upsertInspectionSummaryCache(summaryObj, user);

    if (!summarySyncRes.success) {
      console.warn('[SUMMARY_SYNC_PARTIAL_FAIL] Inspection saved to inspections collection, but summary sync failed:', summarySyncRes.error);
      return { 
        success: true, 
        summarySyncFailed: true, 
        error: summarySyncRes.error || '점검 원본은 저장되었으나 요약 목록 동기화에 실패했습니다.' 
      };
    }

    return { success: true };
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      setQuotaExceeded('write', err);
    }
    console.warn('[REPOSITORY_WRITE_WARN] Cloud save deferred to local storage:', err);
    const summaryObj = buildInspectionSummary(updatedRecord);
    upsertInspectionSummaryCache(summaryObj, user);
    return { success: true, error: err.message };
  }
}

/**
 * @function retryInspectionSummarySync
 * @description 점검 요약본 동기화 실패 시 수동 재시도 유틸리티
 */
export async function retryInspectionSummarySync(
  db: Firestore,
  inspectionId: string,
  fullRecord?: InspectionRecord
): Promise<{ success: boolean; error?: string }> {
  logFunctionCall('inspectionRepository.retryInspectionSummarySync', { inspectionId });
  let recordToSync = fullRecord;
  if (!recordToSync) {
    try {
      recordToSync = (await getInspectionById(db, inspectionId)) || undefined;
    } catch (e: any) {
      return { success: false, error: '점검 원본 조회 실패: ' + (e.message || String(e)) };
    }
  }
  if (!recordToSync) {
    return { success: false, error: '동기화할 점검 데이터를 찾을 수 없습니다.' };
  }
  const syncRes = await syncInspectionSummaryToFirestore(db, recordToSync);
  if (syncRes.success) {
    const summaryObj = buildInspectionSummary(recordToSync);
    upsertInspectionSummaryCache(summaryObj);
  }
  return syncRes;
}

/**
 * @function deleteInspectionRecord
 * @description 점검 기록을 Firestore 및 요약본에서 완전히 삭제합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {string} inspectionId - 삭제 대상 ID
 * @param {CurrentUser} user - 현재 사용자 세션
 * @returns {Promise<boolean>} 성공 여부
 */
export async function deleteInspectionRecord(
  db: Firestore,
  inspectionId: string,
  user: CurrentUser
): Promise<boolean> {
  logFunctionCall('inspectionRepository.deleteInspectionRecord', { inspectionId, userId: user.id });

  // 1. 메모리 캐시에서 제거
  memoryInspectionsMap.delete(inspectionId);

  // 2. 스코프 목록 캐시에서도 제거
  const scopeKey = getScopeKeyForUser(user);
  const listEntry = memoryListCache.get(scopeKey);
  if (listEntry) {
    listEntry.data = listEntry.data.filter(r => r.id !== inspectionId);
  }

  // 3. Firestore 삭제 (inspections 및 inspection_summaries 동시 삭제)
  try {
    await ensureFirebaseAuth();
    await deleteDoc(doc(db, 'inspections', inspectionId));
    trackFirestoreWrite('inspections', 1, 'inspectionRepository.deleteInspectionRecord');

    try {
      await deleteDoc(doc(db, 'inspection_summaries', inspectionId));
      trackFirestoreWrite('inspection_summaries', 1, 'inspectionRepository.deleteSummaryDoc');
    } catch (_) {}

    invalidateInspectionSummariesCache();
    return true;
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      setQuotaExceeded('write', err);
    }
    console.warn(`[REPOSITORY_DELETE_WARN] ${inspectionId}:`, err);
    return true; // 로컬 제거는 완료됨
  }
}

/**
 * @function invalidateInspectionSummariesCache
 * @description 요약본 메모리 캐시 및 영속화 타임스탬프를 무효화합니다.
 */
export function invalidateInspectionSummariesCache(): void {
  logFunctionCall('inspectionRepository.invalidateInspectionSummariesCache');
  memoryListCache.clear();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('safety_guardians_summaries_last_fetched_')) {
        localStorage.removeItem(key);
      }
    }
  } catch (_) {}
}

/**
 * @function updateInspectionSummariesCache
 * @description 특정 스코프의 요약본 캐시를 메모리와 로컬스토리지에 직접 갱신합니다.
 * @param {string} scopeKey - 스코프 키
 * @param {InspectionRecord[]} list - 갱신할 목록
 */
export function updateInspectionSummariesCache(scopeKey: string, list: InspectionRecord[]): void {
  logFunctionCall('inspectionRepository.updateInspectionSummariesCache', { scopeKey, count: list.length });
  const now = Date.now();
  memoryListCache.set(scopeKey, {
    data: list,
    timestamp: now,
    scopeKey
  });
  try {
    localStorage.setItem(`safety_guardians_summaries_${scopeKey}`, JSON.stringify(list));
    localStorage.setItem(`safety_guardians_summaries_last_fetched_${scopeKey}`, String(now));
  } catch (_) {}
}

// ==========================================
// 6. 마스터 컬렉션 TTL 캐시 조회 (Static & Master Tables)
// ==========================================

/**
 * @function getCachedWorkplaces
 * @description 사업장 마스터(workplaces) 목록을 TTL 캐시 기반으로 조회합니다. (기본 TTL: 30분)
 * @param {Firestore} db - Firestore 인스턴스
 * @param {boolean} [force=false] - 강제 갱신 여부
 * @returns {Promise<any[]>} 사업장 목록
 */
export async function getCachedWorkplaces(db: Firestore, force: boolean = false): Promise<any[]> {
  logFunctionCall('inspectionRepository.getCachedWorkplaces', { force });
  const cacheKey = 'master_workplaces';
  const storageKey = 'safety_guardians_dynamic_workplaces';
  const fetchedKey = 'safety_guardians_dynamic_workplaces_last_fetched';
  const now = Date.now();
  const cached = masterCache.get(cacheKey);

  // 1. 메모리 TTL 캐시 확인
  if (!force && cached && (now - cached.timestamp < cached.ttlMs)) {
    trackCacheHit('workplaces', cached.data.length, 'inspectionRepository.workplacesCache');
    return cached.data;
  }

  // 2. 영속화 localStorage TTL 캐시 확인 (새로고침/F5 이후에도 0-Read 보장)
  if (!force) {
    try {
      const lastFetchedStr = localStorage.getItem(fetchedKey);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < TTL_WORKPLACES)) {
        const stored = localStorage.getItem(storageKey);
        if (stored) {
          const list = JSON.parse(stored);
          if (Array.isArray(list) && list.length > 0) {
            masterCache.set(cacheKey, { data: list, timestamp: lastFetched, ttlMs: TTL_WORKPLACES });
            trackCacheHit('workplaces', list.length, 'inspectionRepository.workplacesPersistentCache');
            return list;
          }
        }
      }
    } catch (e) {
      console.warn('[WORKPLACES_PERSISTENT_CACHE_WARN]', e);
    }
  }

  // 3. In-flight Promise 중복 호출 합류
  if (pendingPromises.has(cacheKey)) {
    trackDedupedRequest('workplaces', 'inspectionRepository.workplacesPending');
    return pendingPromises.get(cacheKey)!;
  }

  const p = (async () => {
    try {
      const snap = await runWithTimeout(getDocs(collection(db, 'workplaces')), 5000);
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      masterCache.set(cacheKey, { data: list, timestamp: now, ttlMs: TTL_WORKPLACES });
      try {
        localStorage.setItem(storageKey, JSON.stringify(list));
        localStorage.setItem(fetchedKey, String(now));
      } catch (_) {}
      trackFirestoreRead('workplaces', snap.size, 'inspectionRepository.getCachedWorkplaces');
      return list;
    } catch (e) {
      console.warn('[WORKPLACES_CACHE_FETCH_WARN] Fallback to existing or empty:', e);
      return cached?.data || [];
    } finally {
      pendingPromises.delete(cacheKey);
    }
  })();

  pendingPromises.set(cacheKey, p);
  return p;
}

/**
 * @function getCachedInspectionSchedules
 * @description 점검 스케줄(inspection_schedules) 목록을 TTL 캐시 기반으로 조회합니다. (기본 TTL: 10분)
 * @param {Firestore} db - Firestore 인스턴스
 * @param {boolean} [force=false] - 강제 갱신 여부
 * @returns {Promise<any[]>} 스케줄 목록
 */
export async function getCachedInspectionSchedules(db: Firestore, force: boolean = false): Promise<any[]> {
  logFunctionCall('inspectionRepository.getCachedInspectionSchedules', { force });
  const cacheKey = 'master_inspection_schedules';
  const storageKey = 'safety_guardians_inspection_schedules';
  const fetchedKey = 'safety_guardians_inspection_schedules_last_fetched';
  const now = Date.now();
  const cached = masterCache.get(cacheKey);

  // 1. 메모리 TTL 캐시 확인
  if (!force && cached && (now - cached.timestamp < cached.ttlMs)) {
    trackCacheHit('inspection_schedules', cached.data.length, 'inspectionRepository.schedulesCache');
    return cached.data;
  }

  // 2. 영속화 localStorage TTL 캐시 확인
  if (!force) {
    try {
      const lastFetchedStr = localStorage.getItem(fetchedKey);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < TTL_SCHEDULES)) {
        const stored = localStorage.getItem(storageKey);
        if (stored !== null) {
          const list = JSON.parse(stored);
          if (Array.isArray(list)) {
            masterCache.set(cacheKey, { data: list, timestamp: lastFetched, ttlMs: TTL_SCHEDULES });
            trackCacheHit('inspection_schedules', list.length, 'inspectionRepository.schedulesPersistentCache');
            return list;
          }
        }
      }
    } catch (e) {
      console.warn('[SCHEDULES_PERSISTENT_CACHE_WARN]', e);
    }
  }

  // 3. In-flight Promise 중복 호출 합류
  if (pendingPromises.has(cacheKey)) {
    trackDedupedRequest('inspection_schedules', 'inspectionRepository.schedulesPending');
    return pendingPromises.get(cacheKey)!;
  }

  const p = (async () => {
    try {
      const snap = await runWithTimeout(getDocs(collection(db, 'inspection_schedules')), 5000);
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      masterCache.set(cacheKey, { data: list, timestamp: now, ttlMs: TTL_SCHEDULES });
      try {
        localStorage.setItem(storageKey, JSON.stringify(list));
        localStorage.setItem(fetchedKey, String(now));
      } catch (_) {}
      trackFirestoreRead('inspection_schedules', snap.size, 'inspectionRepository.getCachedInspectionSchedules');
      return list;
    } catch (e) {
      console.warn('[SCHEDULES_CACHE_FETCH_WARN]', e);
      return cached?.data || [];
    } finally {
      pendingPromises.delete(cacheKey);
    }
  })();

  pendingPromises.set(cacheKey, p);
  return p;
}

/**
 * @function getLocalInspectionSchedulesOnly
 * @description Firestore 원격 읽기를 절대 발생시키지 않고, 메모리 및 localStorage에 보관된 점검 일정 캐시만 즉시 반환합니다.
 *              개선조치 관리 화면 등에서 불필요한 전체 inspection_schedules 원격 조회를 방지하기 위해 사용됩니다. (Firestore Read 0회 보장)
 * @returns {any[]} 로컬 캐시된 점검 일정 목록
 */
export function getLocalInspectionSchedulesOnly(): any[] {
  logFunctionCall('inspectionRepository.getLocalInspectionSchedulesOnly');
  const cacheKey = 'master_inspection_schedules';
  const storageKey = 'safety_guardians_inspection_schedules';
  const cached = masterCache.get(cacheKey);

  if (cached && Array.isArray(cached.data) && cached.data.length > 0) {
    trackCacheHit('inspection_schedules', cached.data.length, 'inspectionRepository.getLocalInspectionSchedulesOnly.memory');
    return cached.data;
  }

  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) {
      const list = JSON.parse(stored);
      if (Array.isArray(list) && list.length > 0) {
        masterCache.set(cacheKey, { data: list, timestamp: Date.now(), ttlMs: TTL_SCHEDULES });
        trackCacheHit('inspection_schedules', list.length, 'inspectionRepository.getLocalInspectionSchedulesOnly.persistent');
        return list;
      }
    }
  } catch (e) {
    console.warn('[LOCAL_SCHEDULES_READ_WARN]', e);
  }

  return [];
}

/**
 * @function invalidateInspectionSchedulesCache
 * @description 점검 스케줄 캐시를 무효화합니다.
 */
export function invalidateInspectionSchedulesCache(): void {
  logFunctionCall('inspectionRepository.invalidateInspectionSchedulesCache');
  masterCache.delete('master_inspection_schedules');
  try {
    localStorage.removeItem('safety_guardians_inspection_schedules_last_fetched');
  } catch (_) {}
}

/**
 * @function invalidateInspectionSchedulesFreshness
 * @description 점검 스케줄의 원격 최신성(freshness)만 무효화합니다.
 */
export function invalidateInspectionSchedulesFreshness(): void {
  logFunctionCall('inspectionRepository.invalidateInspectionSchedulesFreshness');
  masterCache.delete('master_inspection_schedules');
  try {
    localStorage.removeItem('safety_guardians_inspection_schedules_last_fetched');
  } catch (_) {}
}

/**
 * @function updateInspectionSchedulesCache
 * @description 점검 스케줄 메모리 및 로컬스토리지 캐시를 즉시 갱신합니다.
 * @param {any[]} updatedList - 갱신할 스케줄 목록
 */
export function updateInspectionSchedulesCache(updatedList: any[]): void {
  logFunctionCall('inspectionRepository.updateInspectionSchedulesCache', { count: updatedList.length });
  const now = Date.now();
  masterCache.set('master_inspection_schedules', { data: updatedList, timestamp: now, ttlMs: TTL_SCHEDULES });
  try {
    localStorage.setItem('safety_guardians_inspection_schedules', JSON.stringify(updatedList));
    localStorage.setItem('safety_guardians_inspection_schedules_last_fetched', String(now));
  } catch (_) {}
}

/**
 * @function getScopeSummaryFallback
 * @description 네트워크 오류 또는 Firestore 할당량(Quota) 초과 시,
 *              '현재 사용자 스코프(scopeKey)'에 격리된 요약본 캐시(메모리 또는 safety_guardians_summaries_${scopeKey})만을 반환합니다.
 *              - 앱 전체 공용 generic inspections cache (safety_guardians_inspections) 참조 원천 차단
 *              - 관리자의 전체 스코프 캐시가 일반 사업장 사용자에게 유출되는 보안/권한 결함 방지
 *              - 스코프 캐시가 없을 경우 안전하게 빈 배열([]) 반환
 * @param {string} scopeKey - 현재 사용자 스코프 키 (예: ADMIN_ALL, SITE_인천 등)
 * @returns {InspectionRecord[]} 스코프 격리된 요약본 배열
 */
export function getScopeSummaryFallback(scopeKey: string): InspectionRecord[] {
  logFunctionCall('inspectionRepository.getScopeSummaryFallback', { scopeKey });
  if (!scopeKey) return [];

  try {
    // 1. 메모리 캐시 확인
    const mem = memoryListCache.get(scopeKey);
    if (mem && Array.isArray(mem.data) && mem.data.length > 0) {
      trackCacheHit('inspection_summaries', mem.data.length, 'inspectionRepository.scopeSummaryFallback.memory');
      return mem.data;
    }

    // 2. 영속화 LocalStorage 스코프별 summary 캐시 확인
    const storageKey = `safety_guardians_summaries_${scopeKey}`;
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list) && list.length > 0) {
        trackCacheHit('inspection_summaries', list.length, 'inspectionRepository.scopeSummaryFallback.localStorage');
        return list;
      }
    }
  } catch (e) {
    console.warn('[SCOPE_SUMMARY_FALLBACK_WARN]', e);
  }

  // 타 사용자 스코프나 generic inspections 캐시로 절대 우회하지 않음
  return [];
}

/**
 * @function resyncStaleInspectionSummaryFromSource
 * @description Firestore 'inspections' 원본 문서를 직접 조회하여 파생 요약본을 재산출하고,
 *              'inspection_summaries' 문서 및 캐시(메모리/localStorage)를 정밀 동기화합니다.
 * @param {Firestore} db - Firestore 인스턴스
 * @param {string} inspectionId - 점검 고유 ID
 * @param {CurrentUser} [user] - 현재 사용자 세션
 * @returns {Promise<InspectionSummary | null>} 갱신된 요약본 객체 또는 null
 */
export async function resyncStaleInspectionSummaryFromSource(
  db: Firestore,
  inspectionId: string,
  user?: CurrentUser | null
): Promise<InspectionSummary | null> {
  logFunctionCall('inspectionRepository.resyncStaleInspectionSummaryFromSource', { inspectionId });
  if (!db || !inspectionId) return null;

  try {
    await ensureFirebaseAuth();
    const inspSnap = await getDoc(doc(db, 'inspections', inspectionId));
    if (!inspSnap.exists()) {
      console.warn(`[RESYNC_STALE_SUMMARY_WARN] inspection not found: ${inspectionId}`);
      return null;
    }

    const inspData = { id: inspSnap.id, ...inspSnap.data() } as InspectionRecord;

    // Source of Truth 기반 Canonical summary 재산출
    const freshSummary = buildInspectionSummary(inspData);

    // Firestore 요약본 문서 동기화 (merge: true)
    await syncInspectionSummaryToFirestore(db, inspData);

    // 로컬 메모리 및 영속화 캐시 즉시 갱신
    upsertInspectionSummaryCache(freshSummary, user);

    console.log(`[RESYNC_STALE_SUMMARY_SUCCESS] Successfully resynced summary for ${inspectionId}:`, {
      workplaceName: freshSummary.workplaceName,
      quarter: freshSummary.quarter,
      itemScore: freshSummary.itemScore,
      officerBonusScore: freshSummary.officerBonusScore,
      deductionScore: freshSummary.deductionScore,
      finalScore: freshSummary.finalScore,
      normalizedScore: freshSummary.normalizedScore,
      finalGrade: freshSummary.finalGrade
    });

    return freshSummary;
  } catch (err: any) {
    console.warn(`[RESYNC_STALE_SUMMARY_ERROR] Failed to resync summary for ${inspectionId}:`, err);
    return null;
  }
}

