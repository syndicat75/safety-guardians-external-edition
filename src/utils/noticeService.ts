/**
 * @file noticeService.ts
 * @description 안전보건 공지사항 및 업무요청 관리를 위한 Firestore CRUD 및 비즈니스 로직 서비스 유틸리티입니다.
 *              모든 읽기/쓰기 작업은 에러 래핑과 원자적 배치(writeBatch), 쓰기 절감 핫패스 캐싱을 준수합니다.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  writeBatch,
  serverTimestamp
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, runFirestoreWithRetry } from './firebase';
import {
  Notice,
  NoticeReceipt,
  NoticeTask,
  NoticeUserRead,
  NoticeHistory,
  NoticeSummary,
  NoticeStatus,
  NoticeType
} from '../types/notice';
import {
  normalizeNotice,
  normalizeNoticeReceipt,
  normalizeNoticeTask,
  normalizeNoticeUserRead,
  normalizeNoticeHistory,
  normalizeNoticeSummary
} from './noticeNormalizer';
import { generateNoticeContentHash } from './noticeHash';
import { NOTICE_CONFIG } from '../config/noticeConfig';
import { logFunctionCall, logEvent } from './logger';
import { CurrentUser } from '../types';
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';

const STORAGE_KEYS = {
  NOTICES_CACHE: 'safety_guardians_notices_cache',
  NOTICES_LAST_FETCHED: 'safety_guardians_notices_last_fetched',
  RECEIPTS_CACHE: 'safety_guardians_notice_receipts_cache',
  TASKS_CACHE: 'safety_guardians_notice_tasks_cache',
  SUMMARIES_CACHE: 'safety_guardians_notice_summaries_cache',
  RECENT_NOTICES_CACHE: 'safety_guardians_recent_notices_cache',
  RECENT_NOTICES_LAST_FETCHED: 'safety_guardians_recent_notices_last_fetched'
};

/** 상단 배너용 최근 7일 공지사항 Persistent TTL (15분) */
export const RECENT_NOTICES_TTL_MS = 15 * 60 * 1000;

/** 전체 공지사항 목록용 Persistent TTL (15분) */
export const NOTICES_LIST_TTL_MS = 15 * 60 * 1000;

// 싱글톤 메모리 캐시 및 in-flight promise (동시 요청 중복제거)
let recentNoticesMemoryCache: { data: Notice[]; remoteFetchedAt: number } | null = null;
let inFlightRecentNoticesPromise: Promise<Notice[]> | null = null;

let noticesListMemoryCache: { data: Notice[]; remoteFetchedAt: number } | null = null;
let inFlightNoticesListPromise: Promise<Notice[]> | null = null;

/**
 * 전체 공지사항 캐시를 즉시 무효화합니다 (공지 등록, 수정, 삭제 시 호출).
 */
export function invalidateNoticesCache(): void {
  noticesListMemoryCache = null;
  try {
    localStorage.removeItem(STORAGE_KEYS.NOTICES_LAST_FETCHED);
  } catch (_) {}
  invalidateRecentNoticesCache();
}

/**
 * Firestore Timestamp, Date, ISO 문자열, 수치형 등 다양한 형태의 날짜 데이터를 안전하게 JS Date로 변환합니다.
 */
export function parseNoticeDate(val: any): Date | null {
  if (val === null || val === undefined) return null;

  try {
    if (typeof val === 'object' && typeof val.toDate === 'function') {
      const d = val.toDate();
      if (d instanceof Date && !isNaN(d.getTime())) return d;
    }

    if (typeof val === 'object') {
      const seconds = val.seconds ?? val._seconds;
      if (typeof seconds === 'number' && !isNaN(seconds)) {
        const d = new Date(seconds * 1000);
        if (!isNaN(d.getTime())) return d;
      }
    }

    if (val instanceof Date) {
      return isNaN(val.getTime()) ? null : val;
    }

    if (typeof val === 'string' || typeof val === 'number') {
      const d = new Date(val);
      if (!isNaN(d.getTime())) return d;
    }
  } catch (err) {
    console.warn('[PARSE_NOTICE_DATE_FAILED]', err);
  }

  return null;
}

/**
 * 대상 날짜가 현재 시각 기준 7일 이내인지 검증합니다.
 */
export function isRecent7Days(noticeDate: Date | null): boolean {
  if (!noticeDate) return false;
  const now = Date.now();
  const noticeTime = noticeDate.getTime();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  const diff = now - noticeTime;
  return diff >= 0 && diff <= sevenDaysMs;
}

/**
 * 배너 공지사항 캐시를 강제 무효화합니다 (신규 작성, 보관, 삭제 시 호출).
 */
export function invalidateRecentNoticesCache(): void {
  recentNoticesMemoryCache = null;
  try {
    localStorage.removeItem(STORAGE_KEYS.RECENT_NOTICES_CACHE);
    localStorage.removeItem(STORAGE_KEYS.RECENT_NOTICES_LAST_FETCHED);
  } catch (_) {}
}

/**
 * 로컬스토리지 또는 메모리 캐시로부터 동기적으로 즉시 배너 공지사항 목록을 로드합니다.
 * (컴포넌트 초기 렌더링 시 0ms 즉시 표시용)
 */
export function getRecentBannerNoticesSync(): Notice[] {
  const now = Date.now();
  if (recentNoticesMemoryCache && (now - recentNoticesMemoryCache.remoteFetchedAt < RECENT_NOTICES_TTL_MS)) {
    return recentNoticesMemoryCache.data;
  }

  try {
    const lastFetchedRaw = localStorage.getItem(STORAGE_KEYS.RECENT_NOTICES_LAST_FETCHED);
    const lastFetched = lastFetchedRaw ? parseInt(lastFetchedRaw, 10) : 0;
    if (lastFetched > 0 && (now - lastFetched < RECENT_NOTICES_TTL_MS)) {
      const cached = localStorage.getItem(STORAGE_KEYS.RECENT_NOTICES_CACHE);
      if (cached) {
        const parsed: Notice[] = JSON.parse(cached).map((item: any) => normalizeNotice(item));
        recentNoticesMemoryCache = { data: parsed, remoteFetchedAt: lastFetched };
        return parsed;
      }
    }
  } catch (_) {}

  return [];
}

/**
 * @function fetchRecentBannerNotices
 * @description 상단 배너용 최근 7일 공지사항을 15분 Persistent TTL 및 in-flight deduplication으로 조회합니다.
 *              - limit(20)으로 Firestore Read를 엄격히 제한
 *              - orderBy 실패 시에도 전체 조회를 하지 않고 limit(20)으로 바운딩된 쿼리로 fallback
 *              - 15분 내 재호출 시 Firestore Read 0회 보장
 */
export async function fetchRecentBannerNotices(forceRefresh: boolean = false): Promise<Notice[]> {
  logFunctionCall('fetchRecentBannerNotices', { forceRefresh });
  const now = Date.now();

  // 1. 메모리 캐시 유효 시 (0-Read)
  if (!forceRefresh && recentNoticesMemoryCache && (now - recentNoticesMemoryCache.remoteFetchedAt < RECENT_NOTICES_TTL_MS)) {
    trackCacheHit(NOTICE_CONFIG.COLLECTIONS.NOTICES, recentNoticesMemoryCache.data.length, 'RecentNoticeBanner.memory');
    return recentNoticesMemoryCache.data;
  }

  // 2. Persistent LocalStorage TTL 캐시 유효 시 (0-Read, F5 새로고침 및 재방문 대응)
  if (!forceRefresh) {
    try {
      const lastFetchedRaw = localStorage.getItem(STORAGE_KEYS.RECENT_NOTICES_LAST_FETCHED);
      const lastFetched = lastFetchedRaw ? parseInt(lastFetchedRaw, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < RECENT_NOTICES_TTL_MS)) {
        const cached = localStorage.getItem(STORAGE_KEYS.RECENT_NOTICES_CACHE);
        if (cached) {
          const list: Notice[] = JSON.parse(cached).map((item: any) => normalizeNotice(item));
          recentNoticesMemoryCache = { data: list, remoteFetchedAt: lastFetched };
          trackCacheHit(NOTICE_CONFIG.COLLECTIONS.NOTICES, list.length, 'RecentNoticeBanner.persistent');
          return list;
        }
      }
    } catch (cacheReadErr) {
      console.warn('[RECENT_NOTICES_CACHE_READ_WARN]', cacheReadErr);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거 (동일 렌더 사이클 0-Read)
  if (inFlightRecentNoticesPromise) {
    trackDedupedRequest(NOTICE_CONFIG.COLLECTIONS.NOTICES, 'RecentNoticeBanner.inFlight');
    return inFlightRecentNoticesPromise;
  }

  inFlightRecentNoticesPromise = (async () => {
    try {
      const noticesRef = collection(db, NOTICE_CONFIG.COLLECTIONS.NOTICES);
      let snap;

      // 4. Firestore 쿼리: limit(20)으로 과도한 읽기 방지 (50 -> 20 최적화)
      try {
        const q = query(noticesRef, orderBy('createdAt', 'desc'), limit(20));
        snap = await runFirestoreWithRetry(() => getDocs(q));
      } catch (indexErr) {
        console.warn('[RECENT_NOTICE_ORDER_BY_CREATED_AT_FALLBACK]', indexErr);
        try {
          const qFallback = query(noticesRef, orderBy('publishAt', 'desc'), limit(20));
          snap = await runFirestoreWithRetry(() => getDocs(qFallback));
        } catch (pubErr) {
          console.warn('[RECENT_NOTICE_FALLBACK_BOUNDED]', pubErr);
          // 절대 전체 조회를 수행하지 않고 limit(20) 바운딩 쿼리 수행
          const qBounded = query(noticesRef, limit(20));
          snap = await runFirestoreWithRetry(() => getDocs(qBounded));
        }
      }

      trackFirestoreRead(NOTICE_CONFIG.COLLECTIONS.NOTICES, snap.size, 'RecentNoticeBanner.fetchRecentBannerNotices');

      const rawList: Notice[] = snap.docs.map(docSnap => normalizeNotice({ id: docSnap.id, ...docSnap.data() }));
      const uniqueRawList: Notice[] = Array.from(new Map(rawList.map((n: Notice) => [n.id, n])).values());

      const filtered = uniqueRawList.filter(notice => {
        if (notice.status === 'draft' || notice.status === 'cancelled' || notice.status === 'archived') {
          return false;
        }
        const parsedDate = parseNoticeDate(notice.createdAt) || parseNoticeDate(notice.publishAt);
        return isRecent7Days(parsedDate);
      });

      filtered.sort((a, b) => {
        const dateA = parseNoticeDate(a.createdAt) || parseNoticeDate(a.publishAt);
        const dateB = parseNoticeDate(b.createdAt) || parseNoticeDate(b.publishAt);
        const timeA = dateA ? dateA.getTime() : 0;
        const timeB = dateB ? dateB.getTime() : 0;
        return timeB - timeA;
      });

      const fetchSuccessTime = Date.now();
      recentNoticesMemoryCache = { data: filtered, remoteFetchedAt: fetchSuccessTime };

      try {
        localStorage.setItem(STORAGE_KEYS.RECENT_NOTICES_CACHE, JSON.stringify(filtered));
        localStorage.setItem(STORAGE_KEYS.RECENT_NOTICES_LAST_FETCHED, String(fetchSuccessTime));
      } catch (storageSaveErr) {
        console.warn('[RECENT_NOTICES_STORAGE_SAVE_WARN]', storageSaveErr);
      }

      return filtered;
    } catch (fetchErr) {
      console.error('[RECENT_NOTICES_FETCH_ERROR]', fetchErr);
      // 오프라인 / 네트워크 오류 시 기존 로컬 캐시 폴백
      try {
        const cached = localStorage.getItem(STORAGE_KEYS.RECENT_NOTICES_CACHE);
        if (cached) {
          return JSON.parse(cached).map((item: any) => normalizeNotice(item));
        }
      } catch (_) {}
      return [];
    } finally {
      inFlightRecentNoticesPromise = null;
    }
  })();

  return inFlightRecentNoticesPromise;
}

/**
 * @function fetchNotices
 * @description 공지사항 목록을 조회합니다. 15분 Persistent TTL, 메모리 캐시, In-flight Promise 중복제거를 적용합니다.
 */
export async function fetchNotices(currentUser: CurrentUser | null, forceRefresh: boolean = false): Promise<Notice[]> {
  logFunctionCall('fetchNotices', { userId: currentUser?.id, role: currentUser?.role, forceRefresh });
  const path = NOTICE_CONFIG.COLLECTIONS.NOTICES;
  const now = Date.now();

  // 1. 메모리 캐시 유효 시 (0-Read)
  if (!forceRefresh && noticesListMemoryCache && (now - noticesListMemoryCache.remoteFetchedAt < NOTICES_LIST_TTL_MS)) {
    trackCacheHit(path, noticesListMemoryCache.data.length, 'noticeService.fetchNotices.memory');
    if (process.env.NODE_ENV !== 'production') {
      console.table({
        noticesSource: 'Memory Cache',
        noticesReadCount: 0,
        noticesCacheAgeMs: now - noticesListMemoryCache.remoteFetchedAt
      });
    }
    return filterNoticesForUser(noticesListMemoryCache.data, currentUser);
  }

  // 2. Persistent LocalStorage TTL 캐시 유효 시 (0-Read, F5 새로고침 및 재진입 대응)
  if (!forceRefresh) {
    try {
      const lastFetchedRaw = localStorage.getItem(STORAGE_KEYS.NOTICES_LAST_FETCHED);
      const lastFetched = lastFetchedRaw ? parseInt(lastFetchedRaw, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < NOTICES_LIST_TTL_MS)) {
        const cached = localStorage.getItem(STORAGE_KEYS.NOTICES_CACHE);
        if (cached) {
          const list: Notice[] = JSON.parse(cached).map((item: any) => normalizeNotice(item));
          noticesListMemoryCache = { data: list, remoteFetchedAt: lastFetched };
          trackCacheHit(path, list.length, 'noticeService.fetchNotices.persistent');
          if (process.env.NODE_ENV !== 'production') {
            console.table({
              noticesSource: 'Persistent localStorage Cache',
              noticesReadCount: 0,
              noticesCacheAgeMs: now - lastFetched
            });
          }
          return filterNoticesForUser(list, currentUser);
        }
      }
    } catch (cacheReadErr) {
      console.warn('[NOTICES_CACHE_READ_WARN]', cacheReadErr);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거 (동일 렌더 사이클 0-Read)
  if (inFlightNoticesListPromise) {
    trackDedupedRequest(path, 'noticeService.fetchNotices.inFlight');
    const rawList = await inFlightNoticesListPromise;
    return filterNoticesForUser(rawList, currentUser);
  }

  inFlightNoticesListPromise = (async () => {
    try {
      let snap;
      try {
        const q = query(collection(db, path), orderBy('publishAt', 'desc'), limit(100));
        snap = await runFirestoreWithRetry(() => getDocs(q));
      } catch (orderErr) {
        console.warn('[FETCH_NOTICES_ORDER_BY_FALLBACK_BOUNDED]', orderErr);
        const qBounded = query(collection(db, path), limit(100));
        snap = await runFirestoreWithRetry(() => getDocs(qBounded));
      }

      trackFirestoreRead(path, snap.size, 'noticeService.fetchNotices.remote');
      const list: Notice[] = snap.docs.map(d => normalizeNotice({ id: d.id, ...d.data() }));

      // 중복 문서 ID 제거
      const uniqueMap = new Map<string, Notice>();
      list.forEach(n => uniqueMap.set(n.id, n));
      const uniqueList = Array.from(uniqueMap.values());

      const fetchSuccessTime = Date.now();
      noticesListMemoryCache = { data: uniqueList, remoteFetchedAt: fetchSuccessTime };

      try {
        localStorage.setItem(STORAGE_KEYS.NOTICES_CACHE, JSON.stringify(uniqueList));
        localStorage.setItem(STORAGE_KEYS.NOTICES_LAST_FETCHED, String(fetchSuccessTime));
      } catch (quotaErr) {
        console.warn('[NOTICES_STORAGE_SAVE_WARN]', quotaErr);
      }

      if (process.env.NODE_ENV !== 'production') {
        console.table({
          noticesSource: 'Firestore Remote',
          noticesReadCount: snap.size,
          noticesCacheAgeMs: 0
        });
      }

      return uniqueList;
    } catch (err) {
      console.warn('[FETCH_NOTICES_FIRESTORE_FALLBACK_TO_LOCAL]', err);
      const cached = localStorage.getItem(STORAGE_KEYS.NOTICES_CACHE);
      if (cached) {
        try {
          const list = JSON.parse(cached).map((item: any) => normalizeNotice(item));
          return list;
        } catch (_) {}
      }
      return [];
    } finally {
      inFlightNoticesListPromise = null;
    }
  })();

  const rawResult = await inFlightNoticesListPromise;
  return filterNoticesForUser(rawResult, currentUser);
}

/**
 * @function filterNoticesForUser
 * @description 사용자 권한 및 사업장 대상 기준에 맞게 공지를 필터링합니다.
 */
export function filterNoticesForUser(notices: Notice[], currentUser: CurrentUser | null): Notice[] {
  logFunctionCall('filterNoticesForUser', { userRole: currentUser?.role, siteId: currentUser?.siteId });
  if (!currentUser) return [];

  // 관리자는 작성 중, 보관, 취소 등 모든 공지 조회 가능
  if (currentUser.role === 'admin' || currentUser.isAdmin) {
    return notices;
  }

  const userSiteId = currentUser.siteId || '';
  const userRole = currentUser.role || 'site';
  const nowStr = new Date().toISOString();

  return notices.filter(notice => {
    // 1. 상태 필터 (게시 중이거나 종료된 보관 공지)
    if (notice.status === 'draft' || notice.status === 'cancelled') {
      return false;
    }

    // 예약 게시인 경우 현재 시각 이후인지 검사
    if (notice.status === 'scheduled' && notice.publishAt > nowStr) {
      return false;
    }

    // 2. 게시 대상 필터
    if (notice.targetType === 'all') {
      return true;
    }
    if (notice.targetType === 'sites') {
      return notice.targetSiteIds.includes(userSiteId);
    }
    if (notice.targetType === 'roles') {
      return notice.targetRoleIds.includes(userRole);
    }
    if (notice.targetType === 'admins') {
      return currentUser.role === 'admin';
    }

    return true;
  });
}

/**
 * @function fetchNoticeById
 * @description 특정 공지사항 문서를 ID로 정밀 조회합니다.
 */
export async function fetchNoticeById(noticeId: string): Promise<Notice | null> {
  logFunctionCall('fetchNoticeById', { noticeId });
  const path = `${NOTICE_CONFIG.COLLECTIONS.NOTICES}/${noticeId}`;

  try {
    const docRef = doc(db, NOTICE_CONFIG.COLLECTIONS.NOTICES, noticeId);
    const snap = await runFirestoreWithRetry(() => getDoc(docRef));
    if (snap.exists()) {
      return normalizeNotice({ id: snap.id, ...snap.data() });
    }
  } catch (err) {
    console.warn('[FETCH_NOTICE_BY_ID_FAILED]', err);
  }

  // 캐시 탐색
  const cached = localStorage.getItem(STORAGE_KEYS.NOTICES_CACHE);
  if (cached) {
    try {
      const list: Notice[] = JSON.parse(cached);
      const found = list.find(n => n.id === noticeId);
      if (found) return normalizeNotice(found);
    } catch (_) {}
  }
  return null;
}

/**
 * @function saveNotice
 * @description 신규 공지사항 생성 또는 기존 공지사항 수정을 처리합니다.
 *              상태 변경, 내용 해시 생성, 대상 사업장 수용체/업무요청 문서 원자적 발급(writeBatch)을 지원합니다.
 */
export async function saveNotice(
  noticeData: Partial<Notice>,
  allSiteList: Array<{ id: string; name: string }>,
  currentUser: CurrentUser,
  isCoreContentChanged = false
): Promise<Notice> {
  logFunctionCall('saveNotice', { id: noticeData.id, title: noticeData.title, isCoreContentChanged });
  const isEditMode = !!noticeData.id;
  const editingNoticeId = noticeData.id || null;

  let noticeId: string;
  let existingData: Record<string, any> | null = null;

  if (isEditMode) {
    if (!editingNoticeId) {
      throw new Error('수정할 공지사항 ID를 찾지 못했습니다. 공지목록으로 돌아간 뒤 다시 수정해 주세요.');
    }
    noticeId = editingNoticeId;
    const existingRef = doc(db, NOTICE_CONFIG.COLLECTIONS.NOTICES, noticeId);
    const existingSnap = await runFirestoreWithRetry(() => getDoc(existingRef));
    if (!existingSnap.exists()) {
      throw new Error('수정할 기존 공지사항을 찾을 수 없습니다.');
    }
    existingData = existingSnap.data();
  } else {
    const newDocRef = doc(collection(db, NOTICE_CONFIG.COLLECTIONS.NOTICES));
    noticeId = newDocRef.id;
  }

  const currentVersion = existingData?.version || noticeData.version || 1;
  const newVersion = (isEditMode && isCoreContentChanged) ? currentVersion + 1 : currentVersion;

  const contentHash = await generateNoticeContentHash({
    ...noticeData,
    id: noticeId,
    version: newVersion
  });

  // 대상 사업장 ID 목록 결정
  let targetSiteIds: string[] = [];
  if (noticeData.targetType === 'all') {
    targetSiteIds = allSiteList.map(s => s.id);
  } else if (noticeData.targetType === 'sites') {
    targetSiteIds = noticeData.targetSiteIds || [];
  }

  const nowIso = new Date().toISOString();

  const normalized = normalizeNotice(
    {
      ...existingData,
      ...noticeData,
      id: noticeId,
      version: newVersion,
      contentHash,
      targetSiteIds,
      targetCount: targetSiteIds.length,
      requiresReconfirmation: isCoreContentChanged ? true : noticeData.requiresReconfirmation || false,
      updatedAt: nowIso,
      updatedByUid: currentUser.authUid || currentUser.id,
      ...(isEditMode
        ? {
            createdAt: existingData?.createdAt || noticeData.createdAt || nowIso,
            createdByUid: existingData?.createdByUid || noticeData.createdByUid || (currentUser.authUid || currentUser.id),
            authorUid: existingData?.authorUid || noticeData.authorUid || currentUser.id,
            authorAccountId: existingData?.authorAccountId || currentUser.id,
            authorName: noticeData.authorName || existingData?.authorName || currentUser.name || '관리자',
            publishedAt: existingData?.publishedAt || existingData?.publishAt || noticeData.publishedAt || noticeData.publishAt || nowIso
          }
        : {
            createdAt: nowIso,
            createdByUid: currentUser.authUid || currentUser.id,
            authorUid: currentUser.authUid || currentUser.id,
            authorAccountId: currentUser.id,
            authorName: currentUser.name || '관리자',
            publishedAt: nowIso,
            publishedByUid: currentUser.authUid || currentUser.id
          })
    },
    noticeId
  );

  const noticeDocRef = doc(db, NOTICE_CONFIG.COLLECTIONS.NOTICES, noticeId);

  // Firestore 저장용 페이로드
  const firestorePayload: Record<string, any> = {
    ...normalized,
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.authUid || currentUser.id
  };

  if (isEditMode) {
    if (existingData?.createdAt) {
      firestorePayload.createdAt = existingData.createdAt;
    } else {
      delete firestorePayload.createdAt;
    }
    if (existingData?.createdByUid) {
      firestorePayload.createdByUid = existingData.createdByUid;
    }
    if (existingData?.publishedAt || existingData?.publishAt) {
      firestorePayload.publishedAt = existingData.publishedAt || existingData.publishAt;
      firestorePayload.publishAt = existingData.publishAt || existingData.publishedAt;
    }
  } else {
    firestorePayload.createdAt = serverTimestamp();
    firestorePayload.createdByUid = currentUser.authUid || currentUser.id;
    firestorePayload.publishedAt = serverTimestamp();
  }

  try {
    await runFirestoreWithRetry(() => setDoc(noticeDocRef, firestorePayload, { merge: true }));
    logEvent('NOTICE_SAVED', `Successfully saved notice: ${noticeId} (v${normalized.version})`);

    // 공지가 게시(published)되었거나 예약(scheduled) 게시인 경우 사업장 수용체 및 업무요청 문서 일괄 생성
    if (normalized.status === 'published' || normalized.status === 'scheduled') {
      await generateTargetReceiptsAndTasks(normalized, allSiteList, currentUser, isCoreContentChanged);
    }

    // 변경 이력 기록
    await addNoticeHistory({
      entityType: 'notice',
      entityId: noticeId,
      noticeId,
      siteId: null,
      action: !isEditMode ? 'CREATE' : isCoreContentChanged ? 'VERSION_UP' : 'UPDATE',
      previousStatus: existingData?.status || noticeData.status || 'draft',
      nextStatus: normalized.status,
      actorUid: currentUser.authUid || currentUser.id,
      actorAccountId: currentUser.id,
      actorName: currentUser.name || '관리자',
      actorRole: currentUser.role,
      comment: isCoreContentChanged
        ? `핵심내용 변경으로 버전 ${normalized.version}으로 갱신됨`
        : (isEditMode ? '공지사항 수정 완료' : '신규 공지사항 게시 완료'),
      contentHash: normalized.contentHash,
      changedAt: nowIso
    });

    invalidateNoticesCache();
    return normalized;
  } catch (err) {
    console.error('[SAVE_NOTICE_FAILED]', err);
    handleFirestoreError(err, OperationType.WRITE, `${NOTICE_CONFIG.COLLECTIONS.NOTICES}/${noticeId}`);
    throw err;
  }
}

/**
 * @function findDuplicateNotices
 * @description 동일한 제목과 본문으로 생성된 중복 공지사항 그룹을 감지합니다.
 */
export async function findDuplicateNotices(): Promise<Array<{
  original: Notice;
  duplicates: Notice[];
}>> {
  const noticesRef = collection(db, NOTICE_CONFIG.COLLECTIONS.NOTICES);
  const snap = await getDocs(noticesRef);
  const allNotices = snap.docs.map(d => normalizeNotice({ id: d.id, ...d.data() }));

  const activeNotices = allNotices.filter(n => n.status !== 'archived' && n.status !== 'cancelled');

  const groups = new Map<string, Notice[]>();
  for (const n of activeNotices) {
    const key = `${n.title.trim()}:::${n.content.trim().slice(0, 80)}`;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(n);
  }

  const results: Array<{ original: Notice; duplicates: Notice[] }> = [];
  for (const group of groups.values()) {
    if (group.length > 1) {
      // 작성일 또는 게시일이 가장 빠른 것을 원본으로 결정
      group.sort((a, b) => {
        const timeA = new Date(a.createdAt || a.publishAt).getTime();
        const timeB = new Date(b.createdAt || b.publishAt).getTime();
        return timeA - timeB;
      });

      results.push({
        original: group[0],
        duplicates: group.slice(1)
      });
    }
  }

  return results;
}

/**
 * @function archiveDuplicateNotice
 * @description 편집 중 중복 생성된 공지사항 문서를 보관(archived) 처리합니다.
 */
export async function archiveDuplicateNotice(duplicateId: string, currentUser: CurrentUser): Promise<void> {
  const docRef = doc(db, NOTICE_CONFIG.COLLECTIONS.NOTICES, duplicateId);
  await updateDoc(docRef, {
    status: 'archived',
    archivedReason: 'duplicateCreatedDuringEdit',
    archivedAt: serverTimestamp(),
    archivedByUid: currentUser.authUid || currentUser.id,
    archivedByName: currentUser.name || '관리자',
    updatedAt: serverTimestamp()
  });

  await addNoticeHistory({
    entityType: 'notice',
    entityId: duplicateId,
    noticeId: duplicateId,
    siteId: null,
    action: 'NOTICE_ARCHIVED',
    previousStatus: 'published',
    nextStatus: 'archived',
    actorUid: currentUser.authUid || currentUser.id,
    actorAccountId: currentUser.id,
    actorName: currentUser.name || '관리자',
    actorRole: currentUser.role,
    comment: '편집 중 중복 생성된 공지사항 정리 보관(Archived) 처리',
    changedAt: new Date().toISOString()
  });
  invalidateNoticesCache();
}

/**
 * @function deleteNotice
 * @description 관리자가 공지사항 문서를 삭제합니다.
 */
export async function deleteNotice(noticeId: string, currentUser: CurrentUser): Promise<void> {
  logFunctionCall('deleteNotice', { noticeId, user: currentUser.id });
  const docRef = doc(db, NOTICE_CONFIG.COLLECTIONS.NOTICES, noticeId);

  try {
    await deleteDoc(docRef);
    logEvent('NOTICE_DELETED', `Notice ${noticeId} deleted by ${currentUser.id}`);

    // 캐시 반영
    invalidateNoticesCache();
    try {
      const cached = localStorage.getItem(STORAGE_KEYS.NOTICES_CACHE);
      if (cached) {
        const list: Notice[] = JSON.parse(cached);
        const updated = list.filter(n => n.id !== noticeId);
        localStorage.setItem(STORAGE_KEYS.NOTICES_CACHE, JSON.stringify(updated));
      }
    } catch (_) {}
  } catch (err) {
    console.error('[DELETE_NOTICE_FAILED]', err);
    throw err;
  }
}

/**
 * @function generateTargetReceiptsAndTasks
 * @description 게시 대상 사업장별로 `notice_receipts` 또는 `notice_tasks` 문서를 writeBatch로 원자적 생성/갱신합니다.
 */
export async function generateTargetReceiptsAndTasks(
  notice: Notice,
  allSiteList: Array<{ id: string; name: string }>,
  currentUser: CurrentUser,
  isCoreContentChanged = false
): Promise<void> {
  logFunctionCall('generateTargetReceiptsAndTasks', { noticeId: notice.id, noticeType: notice.noticeType });

  let targetSites = allSiteList;
  if (notice.targetType === 'sites') {
    targetSites = allSiteList.filter(s => notice.targetSiteIds.includes(s.id));
  } else if (notice.targetType === 'region') {
    // 권역 매핑이 있는 사업장 필터
    targetSites = allSiteList;
  }

  const batch = writeBatch(db);
  let opCount = 0;

  for (const site of targetSites) {
    if (notice.noticeType === 'important' || notice.confirmationRequired) {
      const receiptId = `${notice.id}_${site.id}`;
      const receiptRef = doc(db, NOTICE_CONFIG.COLLECTIONS.RECEIPTS, receiptId);

      const existingReceipt = await getDoc(receiptRef);
      const isAlreadyConfirmed = existingReceipt.exists() && existingReceipt.data().status === 'confirmed';

      const receiptData: NoticeReceipt = normalizeNoticeReceipt(
        {
          id: receiptId,
          noticeId: notice.id,
          noticeVersion: notice.version,
          noticeTitle: notice.title,
          siteId: site.id,
          siteName: site.name,
          status: isCoreContentChanged && isAlreadyConfirmed ? 'reconfirmationRequired' : isAlreadyConfirmed ? 'confirmed' : 'pending',
          dueAt: notice.confirmationDueAt || null,
          contentHash: notice.contentHash,
          updatedAt: new Date().toISOString(),
          ...(existingReceipt.exists() ? existingReceipt.data() : { createdAt: new Date().toISOString() })
        },
        receiptId
      );

      batch.set(receiptRef, receiptData, { merge: true });
      opCount++;
    }

    if (notice.noticeType === 'task') {
      const taskId = `${notice.id}_${site.id}`;
      const taskRef = doc(db, NOTICE_CONFIG.COLLECTIONS.TASKS, taskId);

      const existingTask = await getDoc(taskRef);

      const taskData: NoticeTask = normalizeNoticeTask(
        {
          id: taskId,
          noticeId: notice.id,
          noticeVersion: notice.version,
          noticeTitle: notice.title,
          siteId: site.id,
          siteName: site.name,
          status: existingTask.exists() ? existingTask.data().status : 'unread',
          taskDueAt: notice.taskDueAt || null,
          contentHash: notice.contentHash,
          updatedAt: new Date().toISOString(),
          ...(existingTask.exists() ? existingTask.data() : { createdAt: new Date().toISOString() })
        },
        taskId
      );

      batch.set(taskRef, taskData, { merge: true });
      opCount++;
    }
  }

  if (opCount > 0) {
    try {
      await batch.commit();
      logEvent('TARGET_DOCS_BATCH_COMMITTED', `Successfully committed ${opCount} receipt/task batch docs.`);
    } catch (err) {
      console.warn('[BATCH_COMMIT_FAILED]', err);
    }
  }
}

/**
 * @function recordNoticeRead
 * @description 개인별 읽음 기록(`notice_user_reads`)을 기록합니다.
 *              Firestore 쓰기 사용량 절감을 위해 10분 이내 재방문 시 쓰기를 생략하는 핫패스 쓰기 제한을 가집니다.
 */
export async function recordNoticeRead(notice: Notice, currentUser: CurrentUser): Promise<void> {
  logFunctionCall('recordNoticeRead', { noticeId: notice.id, userId: currentUser.id });
  if (!currentUser || !currentUser.authUid) return;

  const readDocId = `${notice.id}_${currentUser.authUid}`;
  const readRef = doc(db, NOTICE_CONFIG.COLLECTIONS.USER_READS, readDocId);

  try {
    const existingSnap = await getDoc(readRef);
    const now = new Date().toISOString();

    if (existingSnap.exists()) {
      const data = existingSnap.data();
      const lastReadTime = new Date(data.lastReadAt || 0).getTime();
      const tenMinutesMs = NOTICE_CONFIG.LIMITS.READ_THROTTLE_MINUTES * 60 * 1000;

      // 10분 이내 반복 조회의 경우 쓰기 비용 절감을 위해 쓰기 생략
      if (Date.now() - lastReadTime < tenMinutesMs) {
        logEvent('READ_THROTTLED', `Skipped read count write for user ${currentUser.id} within 10 minutes.`);
        return;
      }

      await updateDoc(readRef, {
        lastReadAt: now,
        readCount: (data.readCount || 1) + 1,
        noticeVersion: notice.version,
        contentHash: notice.contentHash
      });
    } else {
      const newReadDoc: NoticeUserRead = normalizeNoticeUserRead(
        {
          id: readDocId,
          noticeId: notice.id,
          noticeVersion: notice.version,
          userUid: currentUser.authUid,
          userAccountId: currentUser.id,
          userName: currentUser.name || '사용자',
          siteId: currentUser.siteId || '',
          siteName: currentUser.siteName || '',
          firstReadAt: now,
          lastReadAt: now,
          readCount: 1,
          contentHash: notice.contentHash
        },
        readDocId
      );

      await setDoc(readRef, newReadDoc);
    }
  } catch (err) {
    console.warn('[RECORD_NOTICE_READ_FAILED]', err);
  }
}

/**
 * @function confirmNoticeReceipt
 * @description 사업장 대표 권한으로 중요공지 확인(`notice_receipts`)을 저장합니다.
 */
export async function confirmNoticeReceipt(
  notice: Notice,
  currentUser: CurrentUser,
  confirmationComment = ''
): Promise<NoticeReceipt> {
  logFunctionCall('confirmNoticeReceipt', { noticeId: notice.id, siteId: currentUser.siteId });
  if (!currentUser.siteId) {
    throw new Error('사업장 소속 사용자만 공지 확인을 등록할 수 있습니다.');
  }

  const receiptId = `${notice.id}_${currentUser.siteId}`;
  const receiptRef = doc(db, NOTICE_CONFIG.COLLECTIONS.RECEIPTS, receiptId);

  const now = new Date().toISOString();
  const confirmedData: Partial<NoticeReceipt> = {
    id: receiptId,
    noticeId: notice.id,
    noticeVersion: notice.version,
    noticeTitle: notice.title,
    siteId: currentUser.siteId,
    siteName: currentUser.siteName || '',
    status: 'confirmed',
    confirmerUid: currentUser.authUid || currentUser.id,
    confirmerAccountId: currentUser.id,
    confirmerName: currentUser.name || '사업장 담당자',
    confirmerPosition: currentUser.role === 'admin' ? '최고관리자' : '안전보건담당자',
    confirmedAt: now,
    contentHash: notice.contentHash,
    confirmationComment: confirmationComment.trim(),
    updatedAt: now
  };

  const normalized = normalizeNoticeReceipt(confirmedData, receiptId);

  try {
    await runFirestoreWithRetry(() => setDoc(receiptRef, normalized, { merge: true }));

    // 공지 문서의 confirmedCount 수치 증대
    const noticeRef = doc(db, NOTICE_CONFIG.COLLECTIONS.NOTICES, notice.id);
    const noticeSnap = await getDoc(noticeRef);
    if (noticeSnap.exists()) {
      const currentConfirmed = noticeSnap.data().confirmedCount || 0;
      await updateDoc(noticeRef, { confirmedCount: currentConfirmed + 1 });
    }

    // 확인 이력 생성
    await addNoticeHistory({
      entityType: 'receipt',
      entityId: receiptId,
      noticeId: notice.id,
      siteId: currentUser.siteId,
      action: 'CONFIRM',
      previousStatus: 'pending',
      nextStatus: 'confirmed',
      actorUid: currentUser.authUid || currentUser.id,
      actorAccountId: currentUser.id,
      actorName: currentUser.name || '사업장 담당자',
      actorRole: currentUser.role,
      comment: confirmationComment || '사업장 중요공지 내용 확인 완료',
      contentHash: notice.contentHash,
      changedAt: now
    });

    return normalized;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${NOTICE_CONFIG.COLLECTIONS.RECEIPTS}/${receiptId}`);
    return normalized;
  }
}

/**
 * @function updateNoticeTaskStatus
 * @description 업무요청 상태(`notice_tasks`)를 업데이트합니다 (진행중, 제출, 반려, 완료).
 */
export async function updateNoticeTaskStatus(
  taskId: string,
  newStatus: NoticeTask['status'],
  updatePayload: Partial<NoticeTask>,
  currentUser: CurrentUser,
  historyComment = ''
): Promise<NoticeTask> {
  logFunctionCall('updateNoticeTaskStatus', { taskId, newStatus });
  const taskRef = doc(db, NOTICE_CONFIG.COLLECTIONS.TASKS, taskId);

  try {
    const existingSnap = await getDoc(taskRef);
    const previousStatus = existingSnap.exists() ? existingSnap.data().status : 'unread';

    const updatedTask: NoticeTask = normalizeNoticeTask(
      {
        ...(existingSnap.exists() ? existingSnap.data() : {}),
        ...updatePayload,
        id: taskId,
        status: newStatus,
        updatedAt: new Date().toISOString()
      },
      taskId
    );

    await runFirestoreWithRetry(() => setDoc(taskRef, updatedTask, { merge: true }));

    // 이력 등록
    await addNoticeHistory({
      entityType: 'task',
      entityId: taskId,
      noticeId: updatedTask.noticeId,
      siteId: updatedTask.siteId,
      action: `TASK_${newStatus.toUpperCase()}`,
      previousStatus,
      nextStatus: newStatus,
      actorUid: currentUser.authUid || currentUser.id,
      actorAccountId: currentUser.id,
      actorName: currentUser.name || '사용자',
      actorRole: currentUser.role,
      comment: historyComment || `업무요청 상태 변경: ${previousStatus} -> ${newStatus}`,
      contentHash: updatedTask.contentHash,
      changedAt: new Date().toISOString()
    });

    return updatedTask;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${NOTICE_CONFIG.COLLECTIONS.TASKS}/${taskId}`);
    throw err;
  }
}

/**
 * @function fetchNoticeReceipts
 * @description 특정 공지 또는 전체 공지의 확인 현황 목록을 조회합니다.
 */
export async function fetchNoticeReceipts(noticeId?: string): Promise<NoticeReceipt[]> {
  logFunctionCall('fetchNoticeReceipts', { noticeId });
  const path = NOTICE_CONFIG.COLLECTIONS.RECEIPTS;

  try {
    let q = query(collection(db, path), limit(200));
    if (noticeId) {
      q = query(collection(db, path), where('noticeId', '==', noticeId));
    }
    const snap = await runFirestoreWithRetry(() => getDocs(q));
    return snap.docs.map(d => normalizeNoticeReceipt({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('[FETCH_RECEIPTS_FAILED]', err);
    return [];
  }
}

/**
 * @function fetchNoticeTasks
 * @description 특정 공지 또는 전체 업무요청 목록을 조회합니다.
 */
export async function fetchNoticeTasks(noticeId?: string, siteId?: string): Promise<NoticeTask[]> {
  logFunctionCall('fetchNoticeTasks', { noticeId, siteId });
  const path = NOTICE_CONFIG.COLLECTIONS.TASKS;

  try {
    let q = query(collection(db, path), limit(200));
    if (noticeId && siteId) {
      q = query(collection(db, path), where('noticeId', '==', noticeId), where('siteId', '==', siteId));
    } else if (noticeId) {
      q = query(collection(db, path), where('noticeId', '==', noticeId));
    } else if (siteId) {
      q = query(collection(db, path), where('siteId', '==', siteId));
    }

    const snap = await runFirestoreWithRetry(() => getDocs(q));
    return snap.docs.map(d => normalizeNoticeTask({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('[FETCH_TASKS_FAILED]', err);
    return [];
  }
}

/**
 * @function addNoticeHistory
 * @description 공지 및 업무 관련 모든 작업 변경 이력을 감사 로그 컬렉션(`notice_histories`)에 생성합니다. (수정/삭제 불가)
 */
export async function addNoticeHistory(history: Partial<NoticeHistory>): Promise<void> {
  logFunctionCall('addNoticeHistory', { action: history.action, noticeId: history.noticeId });
  const historyId = `hist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const historyRef = doc(db, NOTICE_CONFIG.COLLECTIONS.HISTORIES, historyId);

  const normalized = normalizeNoticeHistory(
    {
      ...history,
      id: historyId,
      changedAt: history.changedAt || new Date().toISOString()
    },
    historyId
  );

  try {
    await setDoc(historyRef, normalized);
  } catch (err) {
    console.warn('[ADD_NOTICE_HISTORY_FAILED]', err);
  }
}
