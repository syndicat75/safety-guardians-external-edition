/**
 * @file legalSync.ts
 * @description 법정검사 및 교육에 관한 데이터 영속화(LocalStorage)와 Firestore 리모트 데이터 동기화(Replication)를 총괄 관리합니다.
 *             기존 사업장 현황 데이터로부터 안전검사 대상설비 및 선임자 교육 수료일을 자동 추출하는 마이그레이션 엔진과
 *             원자적 일괄 커밋(Batch Write), 10초 타임아웃, Firebase UID 추적을 완전히 포함합니다.
 */

import { doc, getDocs, setDoc, collection, Firestore, query, where, writeBatch } from 'firebase/firestore';
import { runWithTimeout, auth } from './firebase';
import { 
  LegalInspectionAsset, 
  LegalTrainingRecord, 
  InspectionHistory, 
  TrainingHistory, 
  WorkplaceStatus,
  EquipmentItem
} from '../types';
import { logFunctionCall, logEvent } from './logger';
import { calculateExpiryStatus, getKSTTodayString, calculateNextDate } from './legalUtils';
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';

const INSPECTION_ASSETS_COLLECTION = 'legal_inspection_assets';
const TRAINING_RECORDS_COLLECTION = 'legal_training_records';
const INSPECTION_HISTORIES_COLLECTION = 'legal_inspection_histories';
const TRAINING_HISTORIES_COLLECTION = 'legal_training_histories';

const KEYS = {
  ASSETS: 'safety_guardians_legal_inspection_assets',
  TRAININGS: 'safety_guardians_legal_training_records',
  INSP_HISTORIES: 'safety_guardians_legal_inspection_histories',
  TRAIN_HISTORIES: 'safety_guardians_legal_training_histories',
  MIGRATION_DONE: 'safety_guardians_legal_migration_completed'
};

export const LEGAL_WRITE_TIMEOUT_MS = 10000;
export const LEGAL_READ_TIMEOUT_MS = 8000;

/** 15분 TTL 캐시 시간 상수 (ms) */
export const LEGAL_SYNC_TTL_MS = 15 * 60 * 1000;

// ==========================================
// 인메모리 캐시 및 In-flight Promise 디둡 저장소
// ==========================================
const legalAssetsMemoryCache = new Map<string, { data: LegalInspectionAsset[]; timestamp: number }>();
const inFlightLegalAssetsMap = new Map<string, Promise<LegalInspectionAsset[]>>();

const legalTrainingsMemoryCache = new Map<string, { data: LegalTrainingRecord[]; timestamp: number }>();
const inFlightLegalTrainingsMap = new Map<string, Promise<LegalTrainingRecord[]>>();

const inspectionHistoriesMemoryCache = new Map<string, { data: InspectionHistory[]; timestamp: number }>();
const inFlightInspectionHistoriesMap = new Map<string, Promise<InspectionHistory[]>>();

const trainingHistoriesMemoryCache = new Map<string, { data: TrainingHistory[]; timestamp: number }>();
const inFlightTrainingHistoriesMap = new Map<string, Promise<TrainingHistory[]>>();

export function invalidateLegalAssetsCache(siteId?: string): void {
  if (siteId) {
    legalAssetsMemoryCache.delete(siteId);
    try {
      localStorage.removeItem(`sg_legal_assets_${siteId}_last_fetched`);
    } catch (_) {}
  } else {
    legalAssetsMemoryCache.clear();
  }
}

export function invalidateLegalTrainingsCache(siteId?: string): void {
  if (siteId) {
    legalTrainingsMemoryCache.delete(siteId);
    try {
      localStorage.removeItem(`sg_legal_trainings_${siteId}_last_fetched`);
    } catch (_) {}
  } else {
    legalTrainingsMemoryCache.clear();
  }
}

export function invalidateInspectionHistoriesCache(siteId?: string): void {
  if (siteId) {
    inspectionHistoriesMemoryCache.delete(siteId);
    try {
      localStorage.removeItem(`sg_legal_insp_hist_${siteId}_last_fetched`);
    } catch (_) {}
  } else {
    inspectionHistoriesMemoryCache.clear();
  }
}

export function invalidateTrainingHistoriesCache(siteId?: string): void {
  if (siteId) {
    trainingHistoriesMemoryCache.delete(siteId);
    try {
      localStorage.removeItem(`sg_legal_train_hist_${siteId}_last_fetched`);
    } catch (_) {}
  } else {
    trainingHistoriesMemoryCache.clear();
  }
}

export function invalidateAllLegalCaches(): void {
  legalAssetsMemoryCache.clear();
  legalTrainingsMemoryCache.clear();
  inspectionHistoriesMemoryCache.clear();
  trainingHistoriesMemoryCache.clear();
}

// ==========================================
// 1. LOCAL STORAGE ACCESSORS
// ==========================================

/**
 * 로컬 스토리지에 보관된 법정 안전검사 설비 대장을 읽어옵니다. (소프트 삭제 제외)
 * @returns {LegalInspectionAsset[]} 법정검사 설비 대장 배열
 */
export function getLocalAssets(): LegalInspectionAsset[] {
  logFunctionCall('legalSync.getLocalAssets');
  const stored = localStorage.getItem(KEYS.ASSETS);
  if (!stored) return [];
  try {
    const list = JSON.parse(stored) as LegalInspectionAsset[];
    return list.filter(item => !item.deletedAt);
  } catch (e) {
    console.error('Failed to parse legal assets from localStorage:', e);
    return [];
  }
}

/**
 * 법정 안전검사 설비 대장을 로컬 스토리지에 영속화합니다.
 * @param {LegalInspectionAsset[]} assets 저장할 설비 대장 목록
 */
export function saveLocalAssets(assets: LegalInspectionAsset[]): void {
  logFunctionCall('legalSync.saveLocalAssets', { count: assets.length });
  localStorage.setItem(KEYS.ASSETS, JSON.stringify(assets));
}

/**
 * 로컬 스토리지에 보관된 법정교육 대상자 현황을 읽어옵니다. (소프트 삭제 제외)
 * @returns {LegalTrainingRecord[]} 법정교육 대상자 현황 배열
 */
export function getLocalTrainings(): LegalTrainingRecord[] {
  logFunctionCall('legalSync.getLocalTrainings');
  const stored = localStorage.getItem(KEYS.TRAININGS);
  if (!stored) return [];
  try {
    const list = JSON.parse(stored) as LegalTrainingRecord[];
    return list.filter(item => !item.deletedAt);
  } catch (e) {
    console.error('Failed to parse legal trainings from localStorage:', e);
    return [];
  }
}

/**
 * 법정교육 대상자 현황을 로컬 스토리지에 영속화합니다.
 * @param {LegalTrainingRecord[]} trainings 저장할 교육 현황 목록
 */
export function saveLocalTrainings(trainings: LegalTrainingRecord[]): void {
  logFunctionCall('legalSync.saveLocalTrainings', { count: trainings.length });
  localStorage.setItem(KEYS.TRAININGS, JSON.stringify(trainings));
}

/**
 * 로컬 스토리지에 보관된 안전검사 실시 내역 과거 이력을 읽어옵니다.
 * @returns {InspectionHistory[]} 과거 점검 이력 배열
 */
export function getLocalInspectionHistories(): InspectionHistory[] {
  logFunctionCall('legalSync.getLocalInspectionHistories');
  const stored = localStorage.getItem(KEYS.INSP_HISTORIES);
  if (!stored) return [];
  try {
    return JSON.parse(stored) as InspectionHistory[];
  } catch (e) {
    console.error('Failed to parse inspection histories from localStorage:', e);
    return [];
  }
}

/**
 * 안전검사 실시 내역 과거 이력을 로컬 스토리지에 영속화합니다.
 * @param {InspectionHistory[]} histories 저장할 과거 이력 목록
 */
export function saveLocalInspectionHistories(histories: InspectionHistory[]): void {
  logFunctionCall('legalSync.saveLocalInspectionHistories', { count: histories.length });
  localStorage.setItem(KEYS.INSP_HISTORIES, JSON.stringify(histories));
}

/**
 * 로컬 스토리지에 보관된 법정교육 이수 내역 과거 이력을 읽어옵니다.
 * @returns {TrainingHistory[]} 과거 교육 이수 이력 배열
 */
export function getLocalTrainingHistories(): TrainingHistory[] {
  logFunctionCall('legalSync.getLocalTrainingHistories');
  const stored = localStorage.getItem(KEYS.TRAIN_HISTORIES);
  if (!stored) return [];
  try {
    return JSON.parse(stored) as TrainingHistory[];
  } catch (e) {
    console.error('Failed to parse training histories from localStorage:', e);
    return [];
  }
}

/**
 * 법정교육 이수 내역 과거 이력을 로컬 스토리지에 영속화합니다.
 * @param {TrainingHistory[]} histories 저장할 과거 이수 이력 목록
 */
export function saveLocalTrainingHistories(histories: TrainingHistory[]): void {
  logFunctionCall('legalSync.saveLocalTrainingHistories', { count: histories.length });
  localStorage.setItem(KEYS.TRAIN_HISTORIES, JSON.stringify(histories));
}

// ==========================================
// 2. FIRESTORE SITE-SPECIFIC QUERIES (8-SECOND TIMEOUT)
// ==========================================

/**
 * 특정 사업장의 법정 안전검사 설비 목록을 Firestore로부터 원격 조회합니다. (8초 타임아웃, 15분 TTL 캐싱 & In-flight 디둡)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} siteId 대상 사업장 ID
 * @param {boolean} [forceRefresh=false] 캐시 무시 강제 조회 여부
 * @returns {Promise<LegalInspectionAsset[]>} 해당 사업장의 설비 목록
 */
export async function loadLegalAssetsBySite(
  db: Firestore, 
  siteId: string, 
  forceRefresh: boolean = false
): Promise<LegalInspectionAsset[]> {
  logFunctionCall('legalSync.loadLegalAssetsBySite', { siteId, forceRefresh });
  const colName = INSPECTION_ASSETS_COLLECTION;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = legalAssetsMemoryCache.get(siteId);
  if (!forceRefresh && mem && (now - mem.timestamp < LEGAL_SYNC_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `legalSync.loadLegalAssetsBySite.${siteId}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`sg_legal_assets_${siteId}_last_fetched`);
      if (lastFetchedStr) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < LEGAL_SYNC_TTL_MS) {
          const localList = getLocalAssets().filter(item => item.siteId === siteId && !item.deletedAt);
          legalAssetsMemoryCache.set(siteId, { data: localList, timestamp: lastFetched });
          trackCacheHit(colName, localList.length, `legalSync.loadLegalAssetsBySite.${siteId}.persistent`);
          return localList;
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached legal assets:', e);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightLegalAssetsMap.has(siteId)) {
    trackDedupedRequest(colName, `legalSync.loadLegalAssetsBySite.${siteId}.inFlight`);
    return inFlightLegalAssetsMap.get(siteId)!;
  }

  const promise = (async () => {
    try {
      const q = query(collection(db, colName), where('siteId', '==', siteId));
      const snap = await runWithTimeout(getDocs(q), LEGAL_READ_TIMEOUT_MS);
      trackFirestoreRead(colName, snap.size, `legalSync.loadLegalAssetsBySite.${siteId}.remote`);

      const list: LegalInspectionAsset[] = [];
      snap.forEach(docSnap => {
        const data = docSnap.data() as LegalInspectionAsset;
        if (!data.deletedAt) {
          list.push(data);
        }
      });

      const fetchTime = Date.now();
      legalAssetsMemoryCache.set(siteId, { data: list, timestamp: fetchTime });

      // 로컬 스토리지에 병합 저장
      try {
        const localList = getLocalAssets();
        const otherSites = localList.filter(item => item.siteId !== siteId);
        const merged = [...otherSites, ...list];
        saveLocalAssets(merged);
        localStorage.setItem(`sg_legal_assets_${siteId}_last_fetched`, String(fetchTime));
      } catch (e) {
        console.warn('Failed to update local storage for assets:', e);
      }

      return list;
    } catch (error) {
      console.error('[LEGAL_ASSET_LOAD_FAILED]', error);
      const fallback = getLocalAssets().filter(item => item.siteId === siteId && !item.deletedAt);
      if (fallback.length > 0) {
        legalAssetsMemoryCache.set(siteId, { data: fallback, timestamp: Date.now() });
        return fallback;
      }
      throw error;
    } finally {
      inFlightLegalAssetsMap.delete(siteId);
    }
  })();

  inFlightLegalAssetsMap.set(siteId, promise);
  return promise;
}

/**
 * 특정 사업장의 법정교육 대상자 명단을 Firestore로부터 원격 조회합니다. (8초 타임아웃, 15분 TTL 캐싱 & In-flight 디둡)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} siteId 대상 사업장 ID
 * @param {boolean} [forceRefresh=false] 캐시 무시 강제 조회 여부
 * @returns {Promise<LegalTrainingRecord[]>} 해당 사업장의 교육 대장 목록
 */
export async function loadLegalTrainingsBySite(
  db: Firestore, 
  siteId: string, 
  forceRefresh: boolean = false
): Promise<LegalTrainingRecord[]> {
  logFunctionCall('legalSync.loadLegalTrainingsBySite', { siteId, forceRefresh });
  const colName = TRAINING_RECORDS_COLLECTION;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = legalTrainingsMemoryCache.get(siteId);
  if (!forceRefresh && mem && (now - mem.timestamp < LEGAL_SYNC_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `legalSync.loadLegalTrainingsBySite.${siteId}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`sg_legal_trainings_${siteId}_last_fetched`);
      if (lastFetchedStr) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < LEGAL_SYNC_TTL_MS) {
          const localList = getLocalTrainings().filter(item => item.siteId === siteId && !item.deletedAt);
          legalTrainingsMemoryCache.set(siteId, { data: localList, timestamp: lastFetched });
          trackCacheHit(colName, localList.length, `legalSync.loadLegalTrainingsBySite.${siteId}.persistent`);
          return localList;
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached legal trainings:', e);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightLegalTrainingsMap.has(siteId)) {
    trackDedupedRequest(colName, `legalSync.loadLegalTrainingsBySite.${siteId}.inFlight`);
    return inFlightLegalTrainingsMap.get(siteId)!;
  }

  const promise = (async () => {
    try {
      const q = query(collection(db, colName), where('siteId', '==', siteId));
      const snap = await runWithTimeout(getDocs(q), LEGAL_READ_TIMEOUT_MS);
      trackFirestoreRead(colName, snap.size, `legalSync.loadLegalTrainingsBySite.${siteId}.remote`);

      const list: LegalTrainingRecord[] = [];
      snap.forEach(docSnap => {
        const data = docSnap.data() as LegalTrainingRecord;
        if (!data.deletedAt) {
          list.push(data);
        }
      });

      const fetchTime = Date.now();
      legalTrainingsMemoryCache.set(siteId, { data: list, timestamp: fetchTime });

      // 로컬 스토리지에 병합 저장
      try {
        const localList = getLocalTrainings();
        const otherSites = localList.filter(item => item.siteId !== siteId);
        const merged = [...otherSites, ...list];
        saveLocalTrainings(merged);
        localStorage.setItem(`sg_legal_trainings_${siteId}_last_fetched`, String(fetchTime));
      } catch (e) {
        console.warn('Failed to update local storage for trainings:', e);
      }

      return list;
    } catch (error) {
      console.error('[LEGAL_TRAINING_LOAD_FAILED]', error);
      const fallback = getLocalTrainings().filter(item => item.siteId === siteId && !item.deletedAt);
      if (fallback.length > 0) {
        legalTrainingsMemoryCache.set(siteId, { data: fallback, timestamp: Date.now() });
        return fallback;
      }
      throw error;
    } finally {
      inFlightLegalTrainingsMap.delete(siteId);
    }
  })();

  inFlightLegalTrainingsMap.set(siteId, promise);
  return promise;
}

/**
 * 특정 사업장의 안전검사 과거 실적 이력을 Firestore로부터 원격 조회합니다. (8초 타임아웃, 15분 TTL 캐싱 & In-flight 디둡)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} siteId 대상 사업장 ID
 * @param {boolean} [forceRefresh=false] 캐시 무시 강제 조회 여부
 * @returns {Promise<InspectionHistory[]>} 해당 사업장의 설비 검사 이력 목록
 */
export async function loadInspectionHistoriesBySite(
  db: Firestore, 
  siteId: string, 
  forceRefresh: boolean = false
): Promise<InspectionHistory[]> {
  logFunctionCall('legalSync.loadInspectionHistoriesBySite', { siteId, forceRefresh });
  const colName = INSPECTION_HISTORIES_COLLECTION;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = inspectionHistoriesMemoryCache.get(siteId);
  if (!forceRefresh && mem && (now - mem.timestamp < LEGAL_SYNC_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `legalSync.loadInspectionHistoriesBySite.${siteId}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`sg_legal_insp_hist_${siteId}_last_fetched`);
      if (lastFetchedStr) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < LEGAL_SYNC_TTL_MS) {
          const localList = getLocalInspectionHistories().filter(item => item.siteId === siteId);
          inspectionHistoriesMemoryCache.set(siteId, { data: localList, timestamp: lastFetched });
          trackCacheHit(colName, localList.length, `legalSync.loadInspectionHistoriesBySite.${siteId}.persistent`);
          return localList;
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached inspection histories:', e);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightInspectionHistoriesMap.has(siteId)) {
    trackDedupedRequest(colName, `legalSync.loadInspectionHistoriesBySite.${siteId}.inFlight`);
    return inFlightInspectionHistoriesMap.get(siteId)!;
  }

  const promise = (async () => {
    try {
      const q = query(collection(db, colName), where('siteId', '==', siteId));
      const snap = await runWithTimeout(getDocs(q), LEGAL_READ_TIMEOUT_MS);
      trackFirestoreRead(colName, snap.size, `legalSync.loadInspectionHistoriesBySite.${siteId}.remote`);

      const list: InspectionHistory[] = [];
      snap.forEach(docSnap => {
        list.push(docSnap.data() as InspectionHistory);
      });

      const fetchTime = Date.now();
      inspectionHistoriesMemoryCache.set(siteId, { data: list, timestamp: fetchTime });

      // 로컬 스토리지에 병합 저장
      try {
        const localList = getLocalInspectionHistories();
        const otherSites = localList.filter(item => item.siteId !== siteId);
        const merged = [...otherSites, ...list];
        saveLocalInspectionHistories(merged);
        localStorage.setItem(`sg_legal_insp_hist_${siteId}_last_fetched`, String(fetchTime));
      } catch (e) {
        console.warn('Failed to update local storage for inspection histories:', e);
      }

      return list;
    } catch (error) {
      console.error('[LEGAL_INSP_HIST_LOAD_FAILED]', error);
      const fallback = getLocalInspectionHistories().filter(item => item.siteId === siteId);
      if (fallback.length > 0) {
        inspectionHistoriesMemoryCache.set(siteId, { data: fallback, timestamp: Date.now() });
        return fallback;
      }
      throw error;
    } finally {
      inFlightInspectionHistoriesMap.delete(siteId);
    }
  })();

  inFlightInspectionHistoriesMap.set(siteId, promise);
  return promise;
}

/**
 * 특정 사업장의 법정교육 이수 과거 실적 이력을 Firestore로부터 원격 조회합니다. (8초 타임아웃, 15분 TTL 캐싱 & In-flight 디둡)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} siteId 대상 사업장 ID
 * @param {boolean} [forceRefresh=false] 캐시 무시 강제 조회 여부
 * @returns {Promise<TrainingHistory[]>} 해당 사업장의 교육 이수 이력 목록
 */
export async function loadTrainingHistoriesBySite(
  db: Firestore, 
  siteId: string, 
  forceRefresh: boolean = false
): Promise<TrainingHistory[]> {
  logFunctionCall('legalSync.loadTrainingHistoriesBySite', { siteId, forceRefresh });
  const colName = TRAINING_HISTORIES_COLLECTION;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = trainingHistoriesMemoryCache.get(siteId);
  if (!forceRefresh && mem && (now - mem.timestamp < LEGAL_SYNC_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `legalSync.loadTrainingHistoriesBySite.${siteId}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`sg_legal_train_hist_${siteId}_last_fetched`);
      if (lastFetchedStr) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < LEGAL_SYNC_TTL_MS) {
          const localList = getLocalTrainingHistories().filter(item => item.siteId === siteId);
          trainingHistoriesMemoryCache.set(siteId, { data: localList, timestamp: lastFetched });
          trackCacheHit(colName, localList.length, `legalSync.loadTrainingHistoriesBySite.${siteId}.persistent`);
          return localList;
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached training histories:', e);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightTrainingHistoriesMap.has(siteId)) {
    trackDedupedRequest(colName, `legalSync.loadTrainingHistoriesBySite.${siteId}.inFlight`);
    return inFlightTrainingHistoriesMap.get(siteId)!;
  }

  const promise = (async () => {
    try {
      const q = query(collection(db, colName), where('siteId', '==', siteId));
      const snap = await runWithTimeout(getDocs(q), LEGAL_READ_TIMEOUT_MS);
      trackFirestoreRead(colName, snap.size, `legalSync.loadTrainingHistoriesBySite.${siteId}.remote`);

      const list: TrainingHistory[] = [];
      snap.forEach(docSnap => {
        list.push(docSnap.data() as TrainingHistory);
      });

      const fetchTime = Date.now();
      trainingHistoriesMemoryCache.set(siteId, { data: list, timestamp: fetchTime });

      // 로컬 스토리지에 병합 저장
      try {
        const localList = getLocalTrainingHistories();
        const otherSites = localList.filter(item => item.siteId !== siteId);
        const merged = [...otherSites, ...list];
        saveLocalTrainingHistories(merged);
        localStorage.setItem(`sg_legal_train_hist_${siteId}_last_fetched`, String(fetchTime));
      } catch (e) {
        console.warn('Failed to update local storage for training histories:', e);
      }

      return list;
    } catch (error) {
      console.error('[LEGAL_TRAIN_HIST_LOAD_FAILED]', error);
      const fallback = getLocalTrainingHistories().filter(item => item.siteId === siteId);
      if (fallback.length > 0) {
        trainingHistoriesMemoryCache.set(siteId, { data: fallback, timestamp: Date.now() });
        return fallback;
      }
      throw error;
    } finally {
      inFlightTrainingHistoriesMap.delete(siteId);
    }
  })();

  inFlightTrainingHistoriesMap.set(siteId, promise);
  return promise;
}

// ==========================================
// 3. SECURE MUTATION WRITE OPERATIONS (10-SECOND TIMEOUT)
// ==========================================

/**
 * 단일 법정검사 설비를 추가 또는 수정한 뒤 Firestore에 원격 저장하고 성공 시에만 로컬 캐시를 갱신합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {LegalInspectionAsset} asset 신규등록 또는 수정할 대상 설비 데이터
 * @returns {Promise<void>} 비동기 작업 수반 프로미스
 */
export async function saveAsset(db: Firestore, asset: LegalInspectionAsset): Promise<void> {
  logFunctionCall('legalSync.saveAsset', { assetId: asset.id });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  const localList = getLocalAssets();
  const index = localList.findIndex(item => item.id === asset.id);
  const existingRecord = index >= 0 ? localList[index] : null;

  const todayStr = getKSTTodayString();
  const createdByUid = existingRecord?.createdByUid || asset.createdByUid || firebaseUser.uid;
  const updatedByUid = firebaseUser.uid;

  const updatedAsset: LegalInspectionAsset = {
    ...asset,
    createdByUid,
    updatedByUid,
    inspectionStatus: calculateExpiryStatus(asset.nextInspectionDate, todayStr)
  };

  try {
    // 2. 원격 Firestore 적재 시도 (10초 임계값)
    await runWithTimeout(
      setDoc(doc(db, INSPECTION_ASSETS_COLLECTION, updatedAsset.id), updatedAsset),
      LEGAL_WRITE_TIMEOUT_MS
    );
    logEvent('LEGAL_SYNC', `Asset ${updatedAsset.id} saved securely to remote Firestore.`);

    // 3. 원격 저장에 성공하였을 때만 로컬 동기화 전개
    if (index >= 0) {
      localList[index] = updatedAsset;
    } else {
      localList.push(updatedAsset);
    }
    saveLocalAssets(localList);
    invalidateLegalAssetsCache(updatedAsset.siteId);
  } catch (error) {
    console.error('[LEGAL_ASSET_REMOTE_SAVE_FAILED]', error);
    throw error;
  }
}

/**
 * 단일 법정교육 대상 정보를 추가 또는 수정한 뒤 Firestore에 원격 저장하고 성공 시에만 로컬 캐시를 갱신합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {LegalTrainingRecord} record 신규등록 또는 수정할 대상 교육 대장 데이터
 * @returns {Promise<void>} 비동기 작업 수반 프로미스
 */
export async function saveTraining(db: Firestore, record: LegalTrainingRecord): Promise<void> {
  logFunctionCall('legalSync.saveTraining', { recordId: record.id });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  const localList = getLocalTrainings();
  const index = localList.findIndex(item => item.id === record.id);
  const existingRecord = index >= 0 ? localList[index] : null;

  const todayStr = getKSTTodayString();
  const createdByUid = existingRecord?.createdByUid || record.createdByUid || firebaseUser.uid;
  const updatedByUid = firebaseUser.uid;

  const updatedRecord: LegalTrainingRecord = {
    ...record,
    createdByUid,
    updatedByUid,
    trainingStatus: calculateExpiryStatus(record.nextTrainingDate, todayStr)
  };

  try {
    // 2. 원격 Firestore 적재 시도 (10초 임계값)
    await runWithTimeout(
      setDoc(doc(db, TRAINING_RECORDS_COLLECTION, updatedRecord.id), updatedRecord),
      LEGAL_WRITE_TIMEOUT_MS
    );
    logEvent('LEGAL_SYNC', `Training record ${updatedRecord.id} saved securely to remote.`);

    // 3. 원격 저장에 성공하였을 때만 로컬 동기화 전개
    if (index >= 0) {
      localList[index] = updatedRecord;
    } else {
      localList.push(updatedRecord);
    }
    saveLocalTrainings(localList);
    invalidateLegalTrainingsCache(updatedRecord.siteId);
  } catch (error) {
    console.error('[LEGAL_TRAINING_REMOTE_SAVE_FAILED]', error);
    throw error;
  }
}

// ==========================================
// 4. ATOMIC COMPLIANCE WORKFLOWS (BATCH TRANSACTION)
// ==========================================

/**
 * 특정 설비의 검사 실적 등록 시, 이력 데이터 적재(legal_inspection_histories)와
 * 설비 본체 주기 정보 갱신(legal_inspection_assets)을 하나의 트랜잭션 배치로 묶어 원자적으로 실행합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} assetId 대상 설비의 고유 ID
 * @param {object} completionDetails 이수 완료 상세 이력 정보
 * @returns {Promise<void>} 비동기 조율 프로미스
 */
export async function completeInspection(
  db: Firestore,
  assetId: string,
  completionDetails: {
    inspectionDate: string;
    inspectionAgency: string;
    inspectionResult: 'pass' | 'conditional' | 'fail' | 'pending';
    certificateNumber?: string;
    remarks?: string;
    attachments?: any[];
    createdBy: string;
  }
): Promise<void> {
  logFunctionCall('legalSync.completeInspection', { assetId });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  const assets = getLocalAssets();
  const assetIndex = assets.findIndex(a => a.id === assetId);
  if (assetIndex < 0) {
    throw new Error(`대상 안전검사 설비를 찾을 수 없습니다: ${assetId}`);
  }

  const asset = assets[assetIndex];
  
  // 2. 차기 검사예정일 산출 (주기가 있는 경우)
  let nextDate = asset.nextInspectionDate;
  if (asset.inspectionCycleValue && asset.inspectionCycleUnit) {
    nextDate = calculateNextDate(
      completionDetails.inspectionDate,
      asset.inspectionCycleValue,
      asset.inspectionCycleUnit
    );
  }

  // 3. 과거 검사이력 생성
  const historyId = `HIST_INSP_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const historyItem: InspectionHistory = {
    id: historyId,
    assetId: asset.id,
    siteId: asset.siteId,
    inspectionDate: completionDetails.inspectionDate,
    nextInspectionDate: nextDate || undefined,
    inspectionAgency: completionDetails.inspectionAgency,
    inspectionResult: completionDetails.inspectionResult,
    certificateNumber: completionDetails.certificateNumber,
    attachments: completionDetails.attachments,
    createdAt: new Date().toISOString(),
    createdBy: completionDetails.createdBy,
    createdByUid: firebaseUser.uid,
    updatedByUid: firebaseUser.uid
  };

  // 4. 안전설비 본체 정보 갱신
  const todayStr = getKSTTodayString();
  const updatedAsset: LegalInspectionAsset = {
    ...asset,
    lastInspectionDate: completionDetails.inspectionDate,
    nextInspectionDate: nextDate,
    inspectionResult: completionDetails.inspectionResult,
    inspectionAgency: completionDetails.inspectionAgency,
    certificateNumber: completionDetails.certificateNumber || asset.certificateNumber,
    attachments: completionDetails.attachments || asset.attachments,
    remarks: completionDetails.remarks || asset.remarks,
    inspectionStatus: calculateExpiryStatus(nextDate, todayStr),
    updatedAt: new Date().toISOString(),
    updatedBy: completionDetails.createdBy,
    createdByUid: asset.createdByUid || firebaseUser.uid,
    updatedByUid: firebaseUser.uid
  };

  // 5. Firestore 원자적 Batch 쓰기 조합 실행
  const batch = writeBatch(db);
  batch.set(doc(db, INSPECTION_HISTORIES_COLLECTION, historyItem.id), historyItem);
  batch.set(doc(db, INSPECTION_ASSETS_COLLECTION, updatedAsset.id), updatedAsset);

  try {
    await runWithTimeout(batch.commit(), LEGAL_WRITE_TIMEOUT_MS);
    logEvent('LEGAL_WORKFLOW', `Atomic inspection batch saved securely for asset ${assetId}`);

    // 원격 배치 성공 확인 후에만 로컬 스토리지 캐시 영속성 동기화
    const histories = getLocalInspectionHistories();
    histories.push(historyItem);
    saveLocalInspectionHistories(histories);

    assets[assetIndex] = updatedAsset;
    saveLocalAssets(assets);
    invalidateLegalAssetsCache(asset.siteId);
    invalidateInspectionHistoriesCache(asset.siteId);
  } catch (error) {
    console.error('[LEGAL_INSP_COMPLETE_BATCH_FAILED]', error);
    throw error;
  }
}

/**
 * 특정 임직원의 교육 이수 완료 시, 이력 데이터 적재(legal_training_histories)와
 * 교육 대상 대장 주기 정보 갱신(legal_training_records)을 하나의 트랜잭션 배치로 묶어 원자적으로 실행합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} recordId 대상 교육 대장 고유 ID
 * @param {object} completionDetails 이수 완료 상세 이력 정보
 * @returns {Promise<void>} 비동기 조율 프로미스
 */
export async function completeTraining(
  db: Firestore,
  recordId: string,
  completionDetails: {
    completionDate: string;
    trainingInstitution: string;
    trainingHours?: number;
    certificateNumber?: string;
    remarks?: string;
    attachments?: any[];
    createdBy: string;
  }
): Promise<void> {
  logFunctionCall('legalSync.completeTraining', { recordId });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  const trainings = getLocalTrainings();
  const index = trainings.findIndex(t => t.id === recordId);
  if (index < 0) {
    throw new Error(`대상 법정교육 대장을 찾을 수 없습니다: ${recordId}`);
  }

  const record = trainings[index];

  // 2. 차기 예정일 산출
  let nextDate = record.nextTrainingDate;
  if (record.trainingCycleValue && record.trainingCycleUnit) {
    nextDate = calculateNextDate(
      completionDetails.completionDate,
      record.trainingCycleValue,
      record.trainingCycleUnit
    );
  }

  // 3. 역사기록 (이력) 추가
  const historyId = `HIST_TRAIN_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const historyItem: TrainingHistory = {
    id: historyId,
    trainingRecordId: record.id,
    siteId: record.siteId,
    completionDate: completionDetails.completionDate,
    nextTrainingDate: nextDate || undefined,
    trainingInstitution: completionDetails.trainingInstitution,
    trainingHours: completionDetails.trainingHours,
    certificateNumber: completionDetails.certificateNumber,
    attachments: completionDetails.attachments,
    createdAt: new Date().toISOString(),
    createdBy: completionDetails.createdBy,
    createdByUid: firebaseUser.uid,
    updatedByUid: firebaseUser.uid
  };

  // 4. 원 기록 갱신
  const todayStr = getKSTTodayString();
  const updatedRecord: LegalTrainingRecord = {
    ...record,
    completionDate: completionDetails.completionDate,
    nextTrainingDate: nextDate,
    trainingInstitution: completionDetails.trainingInstitution,
    trainingHours: completionDetails.trainingHours || record.trainingHours,
    certificateNumber: completionDetails.certificateNumber || record.certificateNumber,
    attachments: completionDetails.attachments || record.attachments,
    remarks: completionDetails.remarks || record.remarks,
    trainingStatus: calculateExpiryStatus(nextDate, todayStr),
    updatedAt: new Date().toISOString(),
    updatedBy: completionDetails.createdBy,
    createdByUid: record.createdByUid || firebaseUser.uid,
    updatedByUid: firebaseUser.uid
  };

  // 5. Firestore 원자적 Batch 쓰기 조합 실행
  const batch = writeBatch(db);
  batch.set(doc(db, TRAINING_HISTORIES_COLLECTION, historyItem.id), historyItem);
  batch.set(doc(db, TRAINING_RECORDS_COLLECTION, updatedRecord.id), updatedRecord);

  try {
    await runWithTimeout(batch.commit(), LEGAL_WRITE_TIMEOUT_MS);
    logEvent('LEGAL_WORKFLOW', `Atomic training batch saved securely for record ${recordId}`);

    // 원격 배치 성공 확인 후에만 로컬 스토리지 캐시 영속성 동기화
    const histories = getLocalTrainingHistories();
    histories.push(historyItem);
    saveLocalTrainingHistories(histories);

    trainings[index] = updatedRecord;
    saveLocalTrainings(trainings);
    invalidateLegalTrainingsCache(record.siteId);
    invalidateTrainingHistoriesCache(record.siteId);
  } catch (error) {
    console.error('[LEGAL_TRAINING_COMPLETE_BATCH_FAILED]', error);
    throw error;
  }
}

// ==========================================
// 5. SECURE SOFT DELETION & RESTORATION (10-SECOND TIMEOUT)
// ==========================================

/**
 * 대장 내 특정 문서를 소프트 삭제 처리하여 화면에서 배제하고, 복원을 위해 Firestore 원격에도 전파합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {'asset' | 'training'} type 대상의 종류 (설비 대장 혹은 교육 대장)
 * @param {string} id 대상 객체의 ID
 * @param {string} actorId 작업 요청 주체 ID
 * @returns {Promise<void>} 비동기 작업 수반 프로미스
 */
export async function softDeleteRecord(
  db: Firestore,
  type: 'asset' | 'training',
  id: string,
  actorId: string
): Promise<void> {
  logFunctionCall('legalSync.softDeleteRecord', { type, id, actorId });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  const nowISO = new Date().toISOString();

  if (type === 'asset') {
    const list = getLocalAssets();
    const index = list.findIndex(item => item.id === id);
    if (index >= 0) {
      const updated = {
        ...list[index],
        deletedAt: nowISO,
        deletedBy: actorId,
        updatedByUid: firebaseUser.uid
      };

      try {
        await runWithTimeout(
          setDoc(doc(db, INSPECTION_ASSETS_COLLECTION, id), updated),
          LEGAL_WRITE_TIMEOUT_MS
        );
        logEvent('LEGAL_SYNC', `Asset ${id} soft-deleted from remote successfully.`);

        list[index] = updated;
        saveLocalAssets(list);
        invalidateLegalAssetsCache(updated.siteId);
      } catch (error) {
        console.error('[LEGAL_ASSET_SOFT_DELETE_FAILED]', error);
        throw error;
      }
    } else {
      throw new Error(`삭제 대상 설비를 찾을 수 없습니다: ${id}`);
    }
  } else {
    const list = getLocalTrainings();
    const index = list.findIndex(item => item.id === id);
    if (index >= 0) {
      const updated = {
        ...list[index],
        deletedAt: nowISO,
        deletedBy: actorId,
        updatedByUid: firebaseUser.uid
      };

      try {
        await runWithTimeout(
          setDoc(doc(db, TRAINING_RECORDS_COLLECTION, id), updated),
          LEGAL_WRITE_TIMEOUT_MS
        );
        logEvent('LEGAL_SYNC', `Training record ${id} soft-deleted from remote successfully.`);

        list[index] = updated;
        saveLocalTrainings(list);
        invalidateLegalTrainingsCache(updated.siteId);
      } catch (error) {
        console.error('[LEGAL_TRAINING_SOFT_DELETE_FAILED]', error);
        throw error;
      }
    } else {
      throw new Error(`삭제 대상 교육대장을 찾을 수 없습니다: ${id}`);
    }
  }
}

/**
 * 소프트 삭제 처리된 설비나 교육 대장을 원래대로 복원 처리합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {'asset' | 'training'} type 대상의 종류 (설비 대장 혹은 교육 대장)
 * @param {string} id 대상 객체의 ID
 * @param {string} actorId 작업 요청 주체 ID
 * @returns {Promise<void>} 비동기 작업 수반 프로미스
 */
export async function restoreRecord(
  db: Firestore,
  type: 'asset' | 'training',
  id: string,
  actorId: string
): Promise<void> {
  logFunctionCall('legalSync.restoreRecord', { type, id, actorId });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  if (type === 'asset') {
    const list = getLocalAssets();
    const index = list.findIndex(item => item.id === id);
    if (index >= 0) {
      const updated = {
        ...list[index],
        deletedAt: null,
        deletedBy: null,
        updatedAt: new Date().toISOString(),
        updatedBy: actorId,
        updatedByUid: firebaseUser.uid
      };

      try {
        await runWithTimeout(
          setDoc(doc(db, INSPECTION_ASSETS_COLLECTION, id), updated),
          LEGAL_WRITE_TIMEOUT_MS
        );
        logEvent('LEGAL_SYNC', `Asset ${id} restored on remote successfully.`);

        list[index] = updated;
        saveLocalAssets(list);
        invalidateLegalAssetsCache(updated.siteId);
      } catch (error) {
        console.error('[LEGAL_ASSET_RESTORE_FAILED]', error);
        throw error;
      }
    } else {
      throw new Error(`복원 대상 설비를 찾을 수 없습니다: ${id}`);
    }
  } else {
    const list = getLocalTrainings();
    const index = list.findIndex(item => item.id === id);
    if (index >= 0) {
      const updated = {
        ...list[index],
        deletedAt: null,
        deletedBy: null,
        updatedAt: new Date().toISOString(),
        updatedBy: actorId,
        updatedByUid: firebaseUser.uid
      };

      try {
        await runWithTimeout(
          setDoc(doc(db, TRAINING_RECORDS_COLLECTION, id), updated),
          LEGAL_WRITE_TIMEOUT_MS
        );
        logEvent('LEGAL_SYNC', `Training record ${id} restored on remote successfully.`);

        list[index] = updated;
        saveLocalTrainings(list);
        invalidateLegalTrainingsCache(updated.siteId);
      } catch (error) {
        console.error('[LEGAL_TRAINING_RESTORE_FAILED]', error);
        throw error;
      }
    } else {
      throw new Error(`복원 대상 교육대장을 찾을 수 없습니다: ${id}`);
    }
  }
}

// ==========================================
// 6. BACKGROUND MIGRATION PROCEDURE (10-SECOND TIMEOUT)
// ==========================================

/**
 * 기존 '사업장 현황' 기재 항목으로부터 안전검사 설비 및 선임자 교육 수료일 데이터를 원화 적재 마이그레이션 합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} actorId 이주 작업을 실행한 관리자 ID
 * @param {boolean} force 마이그레이션 이력이 존재하더라도 강제 재구동 여부
 * @returns {Promise<boolean>} 이주 성공 및 신규 데이터 유무 여부
 */
export async function runDataMigration(db: Firestore, actorId: string, force: boolean = false): Promise<boolean> {
  logFunctionCall('legalSync.runDataMigration', { actorId, force });
  
  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  if (!force && localStorage.getItem(KEYS.MIGRATION_DONE) === 'true') {
    logEvent('MIGRATION_ENGINE', 'Data migration already marked completed. Skipping to avoid contamination.');
    return false;
  }

  const todayStr = getKSTTodayString();
  const rawStatusMap = localStorage.getItem('safety_guardians_workplace_status_map');
  if (!rawStatusMap) {
    logEvent('MIGRATION_ENGINE', 'No workplace status map found in local storage to migrate.');
    return false;
  }

  let statusMap: Record<string, WorkplaceStatus> = {};
  try {
    statusMap = JSON.parse(rawStatusMap);
  } catch (e) {
    console.error('Failed to parse safety_guardians_workplace_status_map:', e);
    return false;
  }

  const existingAssets = getLocalAssets();
  const existingTrainings = getLocalTrainings();

  const assetKeys = new Set(existingAssets.map(a => `${a.siteId}_${a.equipmentName}`));
  const trainingKeys = new Set(existingTrainings.map(t => `${t.siteId}_${t.trainingType}_${t.targetName}`));

  const newAssets: LegalInspectionAsset[] = [...existingAssets];
  const newTrainings: LegalTrainingRecord[] = [...existingTrainings];

  const nowISO = new Date().toISOString();

  // 순회 마이그레이션 개시
  Object.entries(statusMap).forEach(([siteId, wpStatus]) => {
    // 1. 설비 마이그레이션
    if (wpStatus.equipments && Array.isArray(wpStatus.equipments)) {
      wpStatus.equipments.forEach((eq: EquipmentItem, idx: number) => {
        const isTarget = 
          eq.category === '안전검사 대상 기계·기구' || 
          ['압력용기', '컨베이어', '호이스트', '리프트', '크레인', '곤돌라', '프레스'].some(kw => eq.name.includes(kw));

        if (isTarget) {
          const compKey = `${siteId}_${eq.name}`;
          if (!assetKeys.has(compKey)) {
            const assetId = `MIG_EQ_${siteId}_${idx}_${Math.random().toString(36).substring(2, 6)}`;
            const nextInspDate = eq.validUntil || null;
            
            const item: LegalInspectionAsset = {
              id: assetId,
              siteId: siteId,
              equipmentCategory: '안전검사 대상 기계·기구',
              equipmentName: eq.name,
              equipmentNumber: `SN-${idx + 100}`,
              installationLocation: '공장 내 작업장',
              inspectionType: '정기 안전검사',
              lastInspectionDate: null,
              nextInspectionDate: nextInspDate,
              inspectionCycleValue: 2,
              inspectionCycleUnit: 'year',
              inspectionStatus: calculateExpiryStatus(nextInspDate, todayStr),
              createdAt: nowISO,
              createdBy: actorId,
              createdByUid: firebaseUser.uid,
              updatedAt: nowISO,
              updatedBy: actorId,
              updatedByUid: firebaseUser.uid
            };
            newAssets.push(item);
            assetKeys.add(compKey);
          }
        }
      });
    }

    // 2. 인원 교육 마이그레이션
    const handlePersonnel = (role: string, name: string, trainedDate: string) => {
      if (!name || !trainedDate) return;
      const compKey = `${siteId}_${role}_${name}`;
      if (!trainingKeys.has(compKey)) {
        const recordId = `MIG_TR_${siteId}_${role.replace(/\s+/g, '')}_${Math.random().toString(36).substring(2, 6)}`;
        const nextDate = calculateNextDate(trainedDate, 1, 'year');

        const item: LegalTrainingRecord = {
          id: recordId,
          siteId: siteId,
          trainingType: role,
          trainingName: `${role} 직무교육`,
          targetName: name,
          completionDate: trainedDate,
          nextTrainingDate: nextDate,
          trainingCycleValue: 1,
          trainingCycleUnit: 'year',
          trainingStatus: calculateExpiryStatus(nextDate, todayStr),
          createdAt: nowISO,
          createdBy: actorId,
          createdByUid: firebaseUser.uid,
          updatedAt: nowISO,
          updatedBy: actorId,
          updatedByUid: firebaseUser.uid
        };
        newTrainings.push(item);
        trainingKeys.add(compKey);
      }
    };

    if (wpStatus.generalManager) {
      handlePersonnel('안전보건총괄책임자', wpStatus.generalManager.name, wpStatus.generalManager.trainedDate);
    }
    if (wpStatus.safetyManager) {
      handlePersonnel('안전보건관리담당자', wpStatus.safetyManager.name, wpStatus.safetyManager.trainedDate);
    }
    if (wpStatus.supervisor) {
      handlePersonnel('관리감독자', wpStatus.supervisor.name, wpStatus.supervisor.trainedDate);
    }
    if (wpStatus.otherOfficers && Array.isArray(wpStatus.otherOfficers)) {
      wpStatus.otherOfficers.forEach(off => {
        handlePersonnel(off.role, off.name, off.trainedDate);
      });
    }
  });

  // 단, 새로 추가할 항목만 안전하게 Firestore 적재
  for (const asset of newAssets.filter(a => !existingAssets.some(ea => ea.id === a.id))) {
    try {
      await runWithTimeout(
        setDoc(doc(db, INSPECTION_ASSETS_COLLECTION, asset.id), asset),
        LEGAL_WRITE_TIMEOUT_MS
      );
    } catch (e) {
      console.error(`Asset ${asset.id} remote upload failed during migration:`, e);
      throw e;
    }
  }

  for (const tr of newTrainings.filter(t => !existingTrainings.some(et => et.id === t.id))) {
    try {
      await runWithTimeout(
        setDoc(doc(db, TRAINING_RECORDS_COLLECTION, tr.id), tr),
        LEGAL_WRITE_TIMEOUT_MS
      );
    } catch (e) {
      console.error(`Training ${tr.id} remote upload failed during migration:`, e);
      throw e;
    }
  }

  // 성공 시 로컬 영속화 반영
  saveLocalAssets(newAssets);
  saveLocalTrainings(newTrainings);
  invalidateAllLegalCaches();
  localStorage.setItem(KEYS.MIGRATION_DONE, 'true');
  logEvent('MIGRATION_ENGINE', `Migration completed successfully! Imported ${newAssets.length} assets and ${newTrainings.length} trainings.`);
  return true;
}

// ==========================================
// 7. MANUAL CACHE TO CLOUD SYNCHRONIZER (ADMIN EXCLUSIVE)
// ==========================================

/**
 * 기존 LocalStorage에만 캐싱되어 있던 비영속 법정관리 자료를 중복이나 무단 덮어쓰기 없이 클라우드와 정밀 동기화합니다. (10초 타임아웃)
 * @param {Firestore} db Firestore 데이터베이스 커넥션
 * @param {string} siteId 동기화 처리를 지향할 사업장 ID
 * @returns {Promise<{ uploadedCount: number; skippedCount: number }>} 업로드된 건수 및 건너뛴 건수 목록
 */
export async function syncLocalCacheToCloud(
  db: Firestore, 
  siteId: string
): Promise<{ uploadedCount: number; skippedCount: number }> {
  logFunctionCall('legalSync.syncLocalCacheToCloud', { siteId });

  // 1. Firebase 실 인증 유효성 판단 (Anonymous 계정 거부)
  const firebaseUser = auth.currentUser;
  if (!firebaseUser || firebaseUser.isAnonymous) {
    throw new Error('LEGAL_FIREBASE_AUTH_REQUIRED');
  }

  let uploadedCount = 0;
  let skippedCount = 0;

  // 2. 충돌 방지를 위해 리모트 Firestore 대장 우선 확보
  const remoteAssets = await loadLegalAssetsBySite(db, siteId);
  const remoteTrainings = await loadLegalTrainingsBySite(db, siteId);

  const remoteAssetMap = new Map<string, LegalInspectionAsset>(remoteAssets.map(a => [a.id, a]));
  const remoteTrainingMap = new Map<string, LegalTrainingRecord>(remoteTrainings.map(t => [t.id, t]));

  const localAssets = getLocalAssets().filter(a => a.siteId === siteId);
  const localTrainings = getLocalTrainings().filter(t => t.siteId === siteId);

  // 설비 대장 차례대로 동조화 처리
  for (const localAsset of localAssets) {
    const remoteAsset = remoteAssetMap.get(localAsset.id);
    let shouldUpload = false;

    if (!remoteAsset) {
      shouldUpload = true;
    } else {
      const localTime = new Date(localAsset.updatedAt).getTime();
      const remoteTime = new Date(remoteAsset.updatedAt).getTime();
      if (localTime > remoteTime) {
        shouldUpload = true;
      }
    }

    if (shouldUpload) {
      const sanitizedAsset = {
        ...localAsset,
        createdByUid: localAsset.createdByUid || firebaseUser.uid,
        updatedByUid: firebaseUser.uid
      };
      await runWithTimeout(
        setDoc(doc(db, INSPECTION_ASSETS_COLLECTION, sanitizedAsset.id), sanitizedAsset),
        LEGAL_WRITE_TIMEOUT_MS
      );
      uploadedCount++;
    } else {
      skippedCount++;
    }
  }

  // 교육 대장 차례대로 동조화 처리
  for (const localTraining of localTrainings) {
    const remoteTraining = remoteTrainingMap.get(localTraining.id);
    let shouldUpload = false;

    if (!remoteTraining) {
      shouldUpload = true;
    } else {
      const localTime = new Date(localTraining.updatedAt).getTime();
      const remoteTime = new Date(remoteTraining.updatedAt).getTime();
      if (localTime > remoteTime) {
        shouldUpload = true;
      }
    }

    if (shouldUpload) {
      const sanitizedTraining = {
        ...localTraining,
        createdByUid: localTraining.createdByUid || firebaseUser.uid,
        updatedByUid: firebaseUser.uid
      };
      await runWithTimeout(
        setDoc(doc(db, TRAINING_RECORDS_COLLECTION, sanitizedTraining.id), sanitizedTraining),
        LEGAL_WRITE_TIMEOUT_MS
      );
      uploadedCount++;
    } else {
      skippedCount++;
    }
  }

  logEvent('LEGAL_SYNC', `Manual local-to-cloud sync completed. Site: ${siteId}. Uploaded: ${uploadedCount}, Skipped: ${skippedCount}`);
  invalidateLegalAssetsCache(siteId);
  invalidateLegalTrainingsCache(siteId);
  return { uploadedCount, skippedCount };
}
