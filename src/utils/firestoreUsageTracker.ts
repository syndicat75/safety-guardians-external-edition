/**
 * @file firestoreUsageTracker.ts
 * @description Firestore Read/Write/Cache 호출량을 메모리 상에서 정밀 추적하고 개발자/관리자에게
 *              최적화 전후의 논리적 요청량과 절감율을 실시간으로 제공하는 모니터링 유틸리티입니다.
 *              주의: 본 모듈은 Firestore에 어떠한 쓰기/읽기도 발생시키지 않는 순수 메모리 계측 모듈입니다.
 */

import { logFunctionCall } from './logger';

export interface CollectionUsageStats {
  reads: number;
  writes: number;
  cacheHits: number;
  dedupedRequests: number;
  listenersAttached: number;
  listenerEvents: number;
}

export interface CollectionStatSummary {
  reads: number;
  writes: number;
  cacheHits: number;
  deduped: number;
}

export interface FirestoreUsageSummary {
  sessionStartedAt: string;
  sessionStartTime: string;
  totalReads: number;
  totalWrites: number;
  totalCacheHits: number;
  totalDedupedRequests: number;
  totalLogicalRequests: number;
  estimatedReductionRate: string;
  estimatedFreeQuotaDailyLimit: {
    reads: number; // 50,000 / day
    writes: number; // 20,000 / day
    deletes: number; // 20,000 / day
  };
  byCollection: Record<string, CollectionStatSummary>;
  collections: Record<string, CollectionUsageStats>;
  history: Array<{
    timestamp: string;
    type: 'read' | 'write' | 'cache_hit' | 'deduped' | 'listener_event';
    collection: string;
    count: number;
    source: string;
  }>;
}

// 싱글톤 메모리 통계 상태
const sessionStartTime = new Date().toISOString();
const collectionStats: Map<string, CollectionUsageStats> = new Map();
const recentLogs: Array<{
  timestamp: string;
  type: 'read' | 'write' | 'cache_hit' | 'deduped' | 'listener_event';
  collection: string;
  count: number;
  source: string;
}> = [];

const MAX_LOG_HISTORY = 150;
const subscribers = new Set<(summary: FirestoreUsageSummary) => void>();

/**
 * 변경 사항 발생 시 모든 활성 리스너에 최신 요약을 통지합니다.
 */
function notifySubscribers(): void {
  if (subscribers.size === 0) return;
  const summary = getFirestoreUsageSummary();
  subscribers.forEach(cb => {
    try {
      cb(summary);
    } catch (e) {
      console.warn('[USAGE_TRACKER_SUBSCRIBER_ERROR]', e);
    }
  });
}

/**
 * 특정 컬렉션의 통계 객체를 획득하거나 초기화합니다.
 * @param {string} colName - Firestore 컬렉션 이름
 * @returns {CollectionUsageStats} 컬렉션 통계 객체
 */
function getOrCreateColStats(colName: string): CollectionUsageStats {
  if (!collectionStats.has(colName)) {
    collectionStats.set(colName, {
      reads: 0,
      writes: 0,
      cacheHits: 0,
      dedupedRequests: 0,
      listenersAttached: 0,
      listenerEvents: 0
    });
  }
  return collectionStats.get(colName)!;
}

/**
 * Firestore 읽기 호출을 기록합니다.
 * @param {string} colName - 컬렉션명
 * @param {number} count - 읽은 문서 수 (기본값: 1)
 * @param {string} source - 호출 소스/함수명
 */
export function trackFirestoreRead(colName: string, count: number = 1, source: string = 'unknown'): void {
  logFunctionCall('trackFirestoreRead', { colName, count, source });
  const stat = getOrCreateColStats(colName);
  stat.reads += count;

  const entry = {
    timestamp: new Date().toISOString(),
    type: 'read' as const,
    collection: colName,
    count,
    source
  };

  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_LOG_HISTORY) recentLogs.pop();

  if (process.env.NODE_ENV !== 'production') {
    console.debug(`%c[FIRESTORE_USAGE_READ] %c${colName} (+${count} docs) from [${source}]`, 'color: #2563eb; font-weight: bold;', 'color: #1e293b;');
  }

  notifySubscribers();
}

/**
 * Firestore 쓰기/수정/삭제 호출을 기록합니다.
 * @param {string} colName - 컬렉션명
 * @param {number} count - 쓰기 문서 수 (기본값: 1)
 * @param {string} source - 호출 소스/함수명
 */
export function trackFirestoreWrite(colName: string, count: number = 1, source: string = 'unknown'): void {
  logFunctionCall('trackFirestoreWrite', { colName, count, source });
  const stat = getOrCreateColStats(colName);
  stat.writes += count;

  const entry = {
    timestamp: new Date().toISOString(),
    type: 'write' as const,
    collection: colName,
    count,
    source
  };

  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_LOG_HISTORY) recentLogs.pop();

  if (process.env.NODE_ENV !== 'production') {
    console.debug(`%c[FIRESTORE_USAGE_WRITE] %c${colName} (+${count} docs) from [${source}]`, 'color: #ea580c; font-weight: bold;', 'color: #1e293b;');
  }

  notifySubscribers();
}

/**
 * 메모리/IndexedDB 캐시 히트로 인해 Firestore 읽기가 방지된 건수를 기록합니다.
 * @param {string} colName - 컬렉션명
 * @param {number} count - 방지된 문서 수 (기본값: 1)
 * @param {string} source - 호출 소스/함수명
 */
export function trackCacheHit(colName: string, count: number = 1, source: string = 'unknown'): void {
  logFunctionCall('trackCacheHit', { colName, count, source });
  const stat = getOrCreateColStats(colName);
  stat.cacheHits += count;

  const entry = {
    timestamp: new Date().toISOString(),
    type: 'cache_hit' as const,
    collection: colName,
    count,
    source
  };

  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_LOG_HISTORY) recentLogs.pop();

  if (process.env.NODE_ENV !== 'production') {
    console.debug(`%c[FIRESTORE_CACHE_SAVED] %c${colName} (+${count} saved by cache) from [${source}]`, 'color: #059669; font-weight: bold;', 'color: #1e293b;');
  }

  notifySubscribers();
}

/**
 * 동일 쿼리 중복 호출(Promise Deduplication)로 방지된 건수를 기록합니다.
 * @param {string} colName - 컬렉션명
 * @param {string} source - 호출 소스/함수명
 */
export function trackDedupedRequest(colName: string, source: string = 'unknown'): void {
  logFunctionCall('trackDedupedRequest', { colName, source });
  const stat = getOrCreateColStats(colName);
  stat.dedupedRequests += 1;

  const entry = {
    timestamp: new Date().toISOString(),
    type: 'deduped' as const,
    collection: colName,
    count: 1,
    source
  };

  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_LOG_HISTORY) recentLogs.pop();

  if (process.env.NODE_ENV !== 'production') {
    console.debug(`%c[FIRESTORE_DEDUPED] %c${colName} (in-flight deduplicated) from [${source}]`, 'color: #7c3aed; font-weight: bold;', 'color: #1e293b;');
  }

  notifySubscribers();
}

/**
 * 실시간 onSnapshot 리스너 등록을 기록합니다.
 * @param {string} colName - 컬렉션명
 * @param {string} source - 호출 소스/함수명
 */
export function trackListenerAttached(colName: string, source: string = 'unknown'): void {
  logFunctionCall('trackListenerAttached', { colName, source });
  const stat = getOrCreateColStats(colName);
  stat.listenersAttached += 1;
  notifySubscribers();
}

/**
 * 실시간 onSnapshot 이벤트 수신을 기록합니다.
 * @param {string} colName - 컬렉션명
 * @param {number} docCount - 수신된 문서 수
 * @param {string} source - 호출 소스/함수명
 */
export function trackListenerEvent(colName: string, docCount: number, source: string = 'unknown'): void {
  logFunctionCall('trackListenerEvent', { colName, docCount, source });
  const stat = getOrCreateColStats(colName);
  stat.listenerEvents += 1;
  stat.reads += docCount;

  const entry = {
    timestamp: new Date().toISOString(),
    type: 'listener_event' as const,
    collection: colName,
    count: docCount,
    source
  };

  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_LOG_HISTORY) recentLogs.pop();

  notifySubscribers();
}

/**
 * 현재 세션의 전체 Firestore 사용량 및 절감 현황 요약을 반환합니다.
 * @returns {FirestoreUsageSummary} Firestore 사용량 및 절감 요약 리포트
 */
export function getFirestoreUsageSummary(): FirestoreUsageSummary {
  logFunctionCall('getFirestoreUsageSummary');
  let totalReads = 0;
  let totalWrites = 0;
  let totalCacheHits = 0;
  let totalDedupedRequests = 0;
  let totalListenersAttached = 0;
  let totalListenerEvents = 0;

  const collectionsObj: Record<string, CollectionUsageStats> = {};
  const byCollectionObj: Record<string, CollectionStatSummary> = {};

  collectionStats.forEach((stat, colName) => {
    totalReads += stat.reads;
    totalWrites += stat.writes;
    totalCacheHits += stat.cacheHits;
    totalDedupedRequests += stat.dedupedRequests;
    totalListenersAttached += stat.listenersAttached;
    totalListenerEvents += stat.listenerEvents;

    collectionsObj[colName] = { ...stat };
    byCollectionObj[colName] = {
      reads: stat.reads,
      writes: stat.writes,
      cacheHits: stat.cacheHits,
      deduped: stat.dedupedRequests
    };
  });

  const totalLogicalRequests = totalReads + totalCacheHits + totalDedupedRequests;
  const savedRequests = totalCacheHits + totalDedupedRequests;
  const estimatedReductionRate = totalLogicalRequests > 0
    ? ((savedRequests / totalLogicalRequests) * 100).toFixed(1)
    : '0.0';

  return {
    sessionStartedAt: sessionStartTime,
    sessionStartTime,
    totalReads,
    totalWrites,
    totalCacheHits,
    totalDedupedRequests,
    totalLogicalRequests,
    estimatedReductionRate,
    estimatedFreeQuotaDailyLimit: {
      reads: 50000,
      writes: 20000,
      deletes: 20000
    },
    byCollection: byCollectionObj,
    collections: collectionsObj,
    history: [...recentLogs]
  };
}

/**
 * getFirestoreUsageSummary의 별칭입니다.
 */
export const getFirestoreUsageStats = getFirestoreUsageSummary;

/**
 * Firestore 사용량 실시간 업데이트 구독
 * @param {(summary: FirestoreUsageSummary) => void} callback - 변경 통지 콜백
 * @returns {() => void} 구독 해제 함수
 */
export function subscribeFirestoreUsage(callback: (summary: FirestoreUsageSummary) => void): () => void {
  subscribers.add(callback);
  callback(getFirestoreUsageSummary());
  return () => {
    subscribers.delete(callback);
  };
}

/**
 * 세션 통계를 초기화합니다.
 */
export function resetFirestoreUsageStats(): void {
  logFunctionCall('resetFirestoreUsageStats');
  collectionStats.clear();
  recentLogs.length = 0;
  notifySubscribers();
}

// 브라우저 개발자 도구 콘솔에서 바로 확인할 수 있도록 window 객체에 바인딩
if (typeof window !== 'undefined') {
  (window as any).getFirestoreUsageReport = () => {
    const summary = getFirestoreUsageSummary();
    console.table(summary.collections);
    console.log('[FIRESTORE_USAGE_SUMMARY]', {
      totalReads: summary.totalReads,
      totalWrites: summary.totalWrites,
      totalCacheHits: summary.totalCacheHits,
      totalDedupedRequests: summary.totalDedupedRequests,
      reductionRate: summary.estimatedReductionRate + '%',
      freeTierReadPercent: ((summary.totalReads / 50000) * 100).toFixed(2) + '%',
      freeTierWritePercent: ((summary.totalWrites / 20000) * 100).toFixed(2) + '%'
    });
    return summary;
  };
}
