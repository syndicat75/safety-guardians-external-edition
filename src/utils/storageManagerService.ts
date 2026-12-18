/**
 * @file storageManagerService.ts
 * @description SAFETY GUARDIANS 로컬 스토리지 진단, 캐시 안전 정리 및 자동 최적화 서비스입니다.
 *
 * [핵심 원칙]
 * 1. 절대 localStorage.clear()를 호출하지 않습니다.
 * 2. 미동기화 점검초안, 업무일지, 서명, 사진큐, Firebase 인증정보는 100% 보호합니다.
 * 3. 2026-Q4 현재 분기 문항표는 기본 보호 대상으로 지정합니다.
 * 4. 과거 문항표는 IndexedDB로 안전 이관한 후 localStorage에서만 캐시를 해소합니다.
 * 5. 로컬 진단 시 Firestore 전체 조회를 일체 수행하지 않습니다 (0 Read 최적화).
 */

import { getDefaultIndustry } from '../config/companyBranding';
import {
  classifyStorageKey,
  getProtectedQuarterInfo,
  CacheSafetyLevel
} from './storageCacheRegistry';
import {
  isBrowserStorageQuotaError,
  saveChecklistTemplateToIndexedDB,
  getChecklistTemplateFromIndexedDB
} from './checklistTemplateStorage';
import { initInspectionDB } from './inspectionDraftStorage';
import { logFunctionCall, logEvent } from './logger';

export interface StorageKeyItem {
  key: string;
  category: string;
  label: string;
  safetyLevel: CacheSafetyLevel;
  sizeBytes: number;
  sizeFormatted: string;
  lastUpdated?: string;
  canDelete: boolean;
  isProtected: boolean;
  description: string;
  quarter?: string;
  industry?: string;
}

export interface BrowserStorageEstimate {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  usageFormatted: string;
  quotaFormatted: string;
  usagePercent: number;
}

export interface IndexedDBStorageSummary {
  databaseName: string;
  templatesCount: number;
  draftsCount: number;
  answersCount: number;
  photosCount: number;
  signaturesCount: number;
  syncQueueCount: number;
  estimatedBytes: number;
  estimatedFormatted: string;
}

export interface StorageAnalysisReport {
  timestamp: string;
  totalLocalStorageBytes: number;
  totalLocalStorageFormatted: string;
  safeCacheBytes: number;
  safeCacheFormatted: string;
  conditionalBytes: number;
  conditionalFormatted: string;
  protectedBytes: number;
  protectedFormatted: string;
  cleanupEligibleBytes: number;
  cleanupEligibleFormatted: string;
  keyCount: number;
  top10Keys: StorageKeyItem[];
  allKeys: StorageKeyItem[];
  browserEstimate: BrowserStorageEstimate;
  indexedDB: IndexedDBStorageSummary;
  lastAutoCleanup?: {
    lastCleanupAt: string;
    freedBytes: number;
    freedFormatted: string;
    removedKeysCount: number;
  } | null;
}

export interface CleanupResult {
  success: boolean;
  actionType: 'EXPIRED_ONLY' | 'PAST_TEMPLATES' | 'ALL_SAFE_CACHE' | 'SELECTED_KEYS' | 'EMERGENCY';
  removedKeysCount: number;
  freedBytes: number;
  freedFormatted: string;
  remainingCacheBytes: number;
  remainingCacheFormatted: string;
  protectedKeysCount: number;
  cleanedKeys: string[];
}

const LAST_CHECK_KEY = 'safety_guardians_storage_cleanup_last_checked';
const LAST_META_KEY = 'safety_guardians_storage_cleanup_last_meta';

/**
 * 바이트 단위를 사람이 읽기 쉬운 KB/MB 문자열로 변환합니다.
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 브라우저 저장소 사용량 견적(navigator.storage.estimate)을 안전하게 조회합니다.
 */
export async function getBrowserStorageEstimate(): Promise<BrowserStorageEstimate> {
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const estimate = await navigator.storage.estimate();
      const usageBytes = estimate.usage || 0;
      const quotaBytes = estimate.quota || 0;
      const usagePercent = quotaBytes > 0 ? Math.min(100, Math.round((usageBytes / quotaBytes) * 100)) : 0;

      return {
        supported: true,
        usageBytes,
        quotaBytes,
        usageFormatted: formatBytes(usageBytes),
        quotaFormatted: formatBytes(quotaBytes),
        usagePercent
      };
    } catch (e) {
      console.warn('[STORAGE_MANAGER] navigator.storage.estimate() failed:', e);
    }
  }

  return {
    supported: false,
    usageBytes: 0,
    quotaBytes: 0,
    usageFormatted: '확인 불가',
    quotaFormatted: '확인 불가',
    usagePercent: 0
  };
}

/**
 * SAFETY GUARDIANS 전용 IndexedDB(SafetyGuardiansInspectionDB)의 스토리지 현황을 분석합니다.
 */
export async function inspectSafetyGuardiansIndexedDB(): Promise<IndexedDBStorageSummary> {
  const summary: IndexedDBStorageSummary = {
    databaseName: 'SafetyGuardiansInspectionDB',
    templatesCount: 0,
    draftsCount: 0,
    answersCount: 0,
    photosCount: 0,
    signaturesCount: 0,
    syncQueueCount: 0,
    estimatedBytes: 0,
    estimatedFormatted: '0 B'
  };

  try {
    const db = await initInspectionDB();
    const countStore = async (storeName: string): Promise<number> => {
      if (!db.objectStoreNames.contains(storeName)) return 0;
      return new Promise<number>((resolve) => {
        const tx = db.transaction([storeName], 'readonly');
        const store = tx.objectStore(storeName);
        const req = store.count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => resolve(0);
      });
    };

    summary.templatesCount = await countStore('checklistTemplates');
    summary.draftsCount = await countStore('inspectionDrafts');
    summary.answersCount = await countStore('inspectionAnswers');
    summary.photosCount = await countStore('inspectionPhotos');
    summary.signaturesCount = await countStore('inspectionSignatures');
    summary.syncQueueCount = await countStore('syncQueue');

    // 템플릿 실측 크기 계산 (최대 10개 템플릿 샘플링 측정)
    if (summary.templatesCount > 0 && db.objectStoreNames.contains('checklistTemplates')) {
      const templatesBytes = await new Promise<number>((resolve) => {
        const tx = db.transaction(['checklistTemplates'], 'readonly');
        const store = tx.objectStore('checklistTemplates');
        const req = store.getAll();
        req.onsuccess = () => {
          try {
            const json = JSON.stringify(req.result || []);
            resolve(new Blob([json]).size);
          } catch {
            resolve(summary.templatesCount * 60 * 1024); // 문항당 평균 60KB 추산
          }
        };
        req.onerror = () => resolve(0);
      });
      summary.estimatedBytes += templatesBytes;
    }

    summary.estimatedBytes +=
      summary.draftsCount * 15 * 1024 +
      summary.answersCount * 1 * 1024 +
      summary.photosCount * 180 * 1024 +
      summary.signaturesCount * 8 * 1024;

    summary.estimatedFormatted = formatBytes(summary.estimatedBytes);
  } catch (err) {
    console.warn('[STORAGE_MANAGER] IndexedDB inspect error:', err);
  }

  return summary;
}

/**
 * localStorage 및 IndexedDB의 전반적인 저장공간 사용량을 정밀 진단합니다.
 * (100% 클라이언트 로컬 분석으로 Firestore 읽기 비용 0)
 */
export async function analyzeStorageUsage(): Promise<StorageAnalysisReport> {
  logFunctionCall('storageManagerService.analyzeStorageUsage');

  const allKeys: StorageKeyItem[] = [];
  let totalLocalStorageBytes = 0;
  let safeCacheBytes = 0;
  let conditionalBytes = 0;
  let protectedBytes = 0;

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;

      const rawVal = localStorage.getItem(key) ?? '';
      const sizeBytes = new Blob([key, rawVal]).size;
      const classification = classifyStorageKey(key);

      // 마지막 업데이트 시각 추정
      let lastUpdated: string | undefined;
      try {
        if (key.endsWith('_last_fetched') || key.includes('_fetched_time')) {
          const num = Number(rawVal);
          if (!isNaN(num) && num > 1000000000000) {
            lastUpdated = new Date(num).toLocaleString('ko-KR');
          }
        } else if (rawVal.startsWith('{') && rawVal.includes('"updatedAt"')) {
          const parsed = JSON.parse(rawVal);
          if (parsed.updatedAt) {
            lastUpdated = new Date(parsed.updatedAt).toLocaleString('ko-KR');
          }
        }
      } catch (_) {}

      const item: StorageKeyItem = {
        key: classification.key,
        category: classification.category,
        label: classification.label,
        safetyLevel: classification.safetyLevel,
        sizeBytes,
        sizeFormatted: formatBytes(sizeBytes),
        lastUpdated,
        canDelete: classification.canDelete,
        isProtected: classification.isProtected,
        description: classification.description,
        quarter: classification.quarter,
        industry: classification.industry
      };

      allKeys.push(item);
      totalLocalStorageBytes += sizeBytes;

      if (classification.safetyLevel === 'SAFE_CACHE') {
        safeCacheBytes += sizeBytes;
      } else if (classification.safetyLevel === 'CONDITIONAL') {
        conditionalBytes += sizeBytes;
      } else {
        protectedBytes += sizeBytes;
      }
    }
  } catch (err) {
    console.error('[STORAGE_MANAGER] analyzeStorageUsage error:', err);
  }

  // 용량 기준 내림차순 정렬
  allKeys.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const top10Keys = allKeys.slice(0, 10);

  const cleanupEligibleBytes = safeCacheBytes;

  const [browserEstimate, indexedDB] = await Promise.all([
    getBrowserStorageEstimate(),
    inspectSafetyGuardiansIndexedDB()
  ]);

  const lastAutoCleanup = getLastAutoCleanupInfo();

  return {
    timestamp: new Date().toISOString(),
    totalLocalStorageBytes,
    totalLocalStorageFormatted: formatBytes(totalLocalStorageBytes),
    safeCacheBytes,
    safeCacheFormatted: formatBytes(safeCacheBytes),
    conditionalBytes,
    conditionalFormatted: formatBytes(conditionalBytes),
    protectedBytes,
    protectedFormatted: formatBytes(protectedBytes),
    cleanupEligibleBytes,
    cleanupEligibleFormatted: formatBytes(cleanupEligibleBytes),
    keyCount: allKeys.length,
    top10Keys,
    allKeys,
    browserEstimate,
    indexedDB,
    lastAutoCleanup
  };
}

/**
 * 1. [만료된 캐시만 정리]
 * TTL이 경과된 SAFE_CACHE 항목 및 일회성 타임스탬프를 안전하게 삭제합니다.
 */
export async function cleanupExpiredSafeCaches(): Promise<CleanupResult> {
  logFunctionCall('storageManagerService.cleanupExpiredSafeCaches');

  const cleanedKeys: string[] = [];
  let freedBytes = 0;
  let protectedKeysCount = 0;
  const now = Date.now();

  try {
    const keysToCheck: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keysToCheck.push(k);
    }

    for (const key of keysToCheck) {
      const cls = classifyStorageKey(key);
      if (cls.safetyLevel === 'PROTECTED') {
        protectedKeysCount++;
        continue;
      }

      // 구형 레거시 할당량 초과 플래그는 무조건 정리
      if (key === 'firestore_quota_exceeded') {
        const size = new Blob([key, localStorage.getItem(key) || '']).size;
        localStorage.removeItem(key);
        cleanedKeys.push(key);
        freedBytes += size;
        continue;
      }

      // TTL 검사 대상 (notices_cache, summaries_ 등)
      if (cls.safetyLevel === 'SAFE_CACHE') {
        // timestamp 키들 중 24시간 이상 지난 구형 타임스탬프 정리
        if (key.endsWith('_last_fetched') || key.includes('_fetched_time')) {
          const val = localStorage.getItem(key);
          const num = Number(val);
          if (!isNaN(num) && now - num > 24 * 60 * 60 * 1000) {
            const size = new Blob([key, val || '']).size;
            localStorage.removeItem(key);
            cleanedKeys.push(key);
            freedBytes += size;
          }
        }
      }
    }

    logEvent('CACHE_CLEANUP_EXPIRED', `Cleaned ${cleanedKeys.length} expired cache keys, freed ${formatBytes(freedBytes)}`);
  } catch (e) {
    console.warn('[STORAGE_MANAGER] cleanupExpiredSafeCaches error:', e);
  }

  const report = await analyzeStorageUsage();
  return {
    success: true,
    actionType: 'EXPIRED_ONLY',
    removedKeysCount: cleanedKeys.length,
    freedBytes,
    freedFormatted: formatBytes(freedBytes),
    remainingCacheBytes: report.safeCacheBytes,
    remainingCacheFormatted: report.safeCacheFormatted,
    protectedKeysCount,
    cleanedKeys
  };
}

/**
 * 2. [과거 문항표 캐시 정리]
 * 현재 분기(2026-Q4) 및 직전 분기(2026-Q3)를 제외한
 * 과거 분기 템플릿을 IndexedDB에 확실히 보존한 후 localStorage에서만 캐시를 안전 정리합니다.
 */
export async function cleanupPastTemplateCaches(): Promise<CleanupResult> {
  logFunctionCall('storageManagerService.cleanupPastTemplateCaches');

  const { currentQuarter, previousQuarter, protectedQuarters } = getProtectedQuarterInfo();
  const cleanedKeys: string[] = [];
  let freedBytes = 0;
  let protectedKeysCount = 0;

  try {
    const keysToCheck: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keysToCheck.push(k);
    }

    for (const key of keysToCheck) {
      if (!key.startsWith('safety_guardians_checklist_templates_')) {
        continue;
      }

      // 옵션 플래그는 보존
      if (key.endsWith('_useOfficerBonus') || key.endsWith('_useDisasterDeduction') || key.includes('_meta_')) {
        continue;
      }

      const cls = classifyStorageKey(key);
      if (cls.safetyLevel === 'PROTECTED') {
        protectedKeysCount++;
        continue;
      }

      // 현재 분기 및 직전 분기는 절대 삭제하지 않음
      if (key.includes(currentQuarter) || key.includes(previousQuarter)) {
        protectedKeysCount++;
        continue;
      }

      let isProtected = false;
      for (const pq of protectedQuarters) {
        if (key.includes(pq)) {
          isProtected = true;
          break;
        }
      }
      if (isProtected) {
        protectedKeysCount++;
        continue;
      }

      // 과거 분기 문항표 발견: IndexedDB 백업 보장 후 삭제
      const raw = localStorage.getItem(key);
      if (!raw) continue;

      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const keySize = new Blob([key, raw]).size;
          const q = cls.quarter || '과거분기';
          const ind = cls.industry || getDefaultIndustry();

          // IndexedDB에 이미 존재하는지 확인하고 없으면 백업
          const idbExisting = await getChecklistTemplateFromIndexedDB(q, ind);
          if (!idbExisting) {
            await saveChecklistTemplateToIndexedDB({
              key: `${q}_${ind}`,
              safeId: `${q}_${ind}`.replace(/[^a-zA-Z0-9_\uAC00-\uD7A3-]/g, '_'),
              quarter: q,
              industry: ind,
              items: parsed,
              itemCount: parsed.length,
              updatedAt: new Date().toISOString()
            });
          }

          localStorage.removeItem(key);
          cleanedKeys.push(key);
          freedBytes += keySize;
        }
      } catch (_) {}
    }

    logEvent('CACHE_CLEANUP_PAST_TEMPLATES', `Cleaned ${cleanedKeys.length} past template keys, freed ${formatBytes(freedBytes)}`);
  } catch (err) {
    console.warn('[STORAGE_MANAGER] cleanupPastTemplateCaches error:', err);
  }

  const report = await analyzeStorageUsage();
  return {
    success: true,
    actionType: 'PAST_TEMPLATES',
    removedKeysCount: cleanedKeys.length,
    freedBytes,
    freedFormatted: formatBytes(freedBytes),
    remainingCacheBytes: report.safeCacheBytes,
    remainingCacheFormatted: report.safeCacheFormatted,
    protectedKeysCount,
    cleanedKeys
  };
}

/**
 * 3. [전체 안전 캐시 정리]
 * 모든 SAFE_CACHE 항목을 안전 정리합니다.
 * (단, PROTECTED 및 CONDITIONAL 데이터는 100% 보존)
 */
export async function cleanupAllSafeCaches(): Promise<CleanupResult> {
  logFunctionCall('storageManagerService.cleanupAllSafeCaches');

  const cleanedKeys: string[] = [];
  let freedBytes = 0;
  let protectedKeysCount = 0;

  try {
    // 1단계: 과거 문항표를 IndexedDB로 이관 및 정리
    const templateClean = await cleanupPastTemplateCaches();
    cleanedKeys.push(...templateClean.cleanedKeys);
    freedBytes += templateClean.freedBytes;

    // 2단계: 나머지 SAFE_CACHE 일괄 정리
    const keysToCheck: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keysToCheck.push(k);
    }

    for (const key of keysToCheck) {
      const cls = classifyStorageKey(key);

      // 절대 보호 대상 및 조건부 데이터는 스킵
      if (cls.safetyLevel === 'PROTECTED') {
        protectedKeysCount++;
        continue;
      }
      if (cls.safetyLevel === 'CONDITIONAL') {
        continue;
      }

      if (cls.safetyLevel === 'SAFE_CACHE') {
        const val = localStorage.getItem(key);
        const size = new Blob([key, val || '']).size;
        localStorage.removeItem(key);
        cleanedKeys.push(key);
        freedBytes += size;
      }
    }

    logEvent('CACHE_CLEANUP_ALL_SAFE', `Cleaned all safe cache: ${cleanedKeys.length} keys, freed ${formatBytes(freedBytes)}`);
  } catch (err) {
    console.warn('[STORAGE_MANAGER] cleanupAllSafeCaches error:', err);
  }

  const report = await analyzeStorageUsage();
  return {
    success: true,
    actionType: 'ALL_SAFE_CACHE',
    removedKeysCount: cleanedKeys.length,
    freedBytes,
    freedFormatted: formatBytes(freedBytes),
    remainingCacheBytes: report.safeCacheBytes,
    remainingCacheFormatted: report.safeCacheFormatted,
    protectedKeysCount,
    cleanedKeys
  };
}

/**
 * 4. [선택 정리 기능]
 * 사용자가 UI에서 직접 체크한 키들을 안전 검증 후 삭제합니다.
 * (만약 사용자가 실수로 PROTECTED 키를 선택하더라도 절대 삭제되지 않도록 2중 보안 가드 적용)
 */
export async function cleanupSelectedKeys(keys: string[]): Promise<CleanupResult> {
  logFunctionCall('storageManagerService.cleanupSelectedKeys', { count: keys.length });

  const cleanedKeys: string[] = [];
  let freedBytes = 0;
  let protectedKeysCount = 0;

  try {
    for (const key of keys) {
      const cls = classifyStorageKey(key);
      if (cls.safetyLevel === 'PROTECTED') {
        protectedKeysCount++;
        continue; // 2중 가드로 절대 삭제 불가
      }

      // 과거 템플릿인 경우 IndexedDB 백업 확인
      if (key.startsWith('safety_guardians_checklist_templates_')) {
        const raw = localStorage.getItem(key);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && cls.quarter) {
              const idb = await getChecklistTemplateFromIndexedDB(cls.quarter, cls.industry || getDefaultIndustry());
              if (!idb) {
                await saveChecklistTemplateToIndexedDB({
                  key: `${cls.quarter}_${cls.industry || getDefaultIndustry()}`,
                  safeId: `${cls.quarter}_${cls.industry || getDefaultIndustry()}`.replace(/[^a-zA-Z0-9_\uAC00-\uD7A3-]/g, '_'),
                  quarter: cls.quarter,
                  industry: cls.industry || getDefaultIndustry(),
                  items: parsed,
                  itemCount: parsed.length,
                  updatedAt: new Date().toISOString()
                });
              }
            }
          } catch (_) {}
        }
      }

      const val = localStorage.getItem(key);
      const size = new Blob([key, val || '']).size;
      localStorage.removeItem(key);
      cleanedKeys.push(key);
      freedBytes += size;
    }

    logEvent('CACHE_CLEANUP_SELECTED', `Cleaned ${cleanedKeys.length} selected keys, freed ${formatBytes(freedBytes)}`);
  } catch (err) {
    console.warn('[STORAGE_MANAGER] cleanupSelectedKeys error:', err);
  }

  const report = await analyzeStorageUsage();
  return {
    success: true,
    actionType: 'SELECTED_KEYS',
    removedKeysCount: cleanedKeys.length,
    freedBytes,
    freedFormatted: formatBytes(freedBytes),
    remainingCacheBytes: report.safeCacheBytes,
    remainingCacheFormatted: report.safeCacheFormatted,
    protectedKeysCount,
    cleanedKeys
  };
}

/**
 * 5. [긴급 정리 - QuotaExceededError 발생 시 1회 호출]
 * localStorage.setItem 중 저장공간 초과 예외가 터졌을 때 즉각 안전 캐시를 정리하여 재시도 공간을 확보합니다.
 */
export async function emergencyCleanupSafeCaches(): Promise<number> {
  logFunctionCall('storageManagerService.emergencyCleanupSafeCaches');
  let freedBytes = 0;

  try {
    // 1단계: 과거 문항표 캐시 정리
    const resTemplates = await cleanupPastTemplateCaches();
    freedBytes += resTemplates.freedBytes;

    // 2단계: 그래도 공간이 부족하면 만료된 TTL 캐시 및 타임스탬프 정리
    if (freedBytes < 200 * 1024) {
      const resExpired = await cleanupExpiredSafeCaches();
      freedBytes += resExpired.freedBytes;
    }

    logEvent('EMERGENCY_CACHE_CLEANUP', `Emergency cleanup freed ${formatBytes(freedBytes)}`);
  } catch (e) {
    console.warn('[STORAGE_MANAGER] Emergency cleanup failed:', e);
  }

  return freedBytes;
}

/**
 * 안전한 localStorage.setItem 래퍼 함수:
 * QuotaExceededError 발생 시 자동으로 SAFE_CACHE 긴급 정리를 1회 수행한 후 1회에 한하여 재시도합니다.
 * (무한 루프 방지 보장)
 */
export async function safeLocalStorageSetItem(
  key: string,
  value: string
): Promise<{ success: boolean; freedBytes?: number; error?: string }> {
  try {
    localStorage.setItem(key, value);
    return { success: true };
  } catch (err) {
    if (isBrowserStorageQuotaError(err)) {
      console.warn(`[STORAGE_QUOTA] QuotaExceededError on key '${key}'. Triggering emergency cleanup...`);
      const freed = await emergencyCleanupSafeCaches();
      if (freed > 0) {
        try {
          localStorage.setItem(key, value);
          logEvent('STORAGE_QUOTA_RECOVERED', `Successfully wrote '${key}' after emergency cleanup (${formatBytes(freed)} freed)`);
          return { success: true, freedBytes: freed };
        } catch (retryErr: any) {
          console.error(`[STORAGE_QUOTA] Retry setItem failed even after freeing ${formatBytes(freed)}:`, retryErr);
          return {
            success: false,
            error: '로컬 스토리지 공간이 부족하여 캐시 저장을 건너뛰었습니다.'
          };
        }
      }
      return {
        success: false,
        error: '로컬 스토리지 한도에 도달하여 캐시 저장을 건너뛰었습니다.'
      };
    }
    return { success: false, error: (err as any)?.message || '로컬 스토리지 쓰기 실패' };
  }
}

/**
 * 6. [자동 정리 정책 (앱 구동 시 1일 1회 실행)]
 * - 하루 1회만 실행 (safety_guardians_storage_cleanup_last_checked 체크)
 * - 브라우저 estimate usage / quota >= 70% 또는 localStorage 사용량 > 3.5MB 일 때만 발동
 * - 보수적 실행: 목표 사용량 이하로 내려오면 즉시 정리 중단
 */
export async function runAutoStorageCleanupIfNeeded(): Promise<boolean> {
  try {
    const lastCheckStr = localStorage.getItem(LAST_CHECK_KEY);
    const now = Date.now();
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;

    if (lastCheckStr) {
      const lastCheck = Number(lastCheckStr);
      if (!isNaN(lastCheck) && now - lastCheck < ONE_DAY_MS) {
        return false; // 오늘 이미 점검 완료
      }
    }

    // 점검 일시 갱신
    try { localStorage.setItem(LAST_CHECK_KEY, String(now)); } catch { /* A full store must not prevent the safe cleanup scan. */ }

    // 사용량 측정
    const report = await analyzeStorageUsage();
    const LOCAL_STORAGE_WARN_THRESHOLD = 3.5 * 1024 * 1024; // 3.5 MB
    const TARGET_USAGE_THRESHOLD = 2.0 * 1024 * 1024; // 2.0 MB 목표

    let shouldCleanup = false;

    if (report.browserEstimate.supported && report.browserEstimate.usagePercent >= 70) {
      shouldCleanup = true;
    } else if (report.totalLocalStorageBytes >= LOCAL_STORAGE_WARN_THRESHOLD) {
      shouldCleanup = true;
    }

    if (!shouldCleanup) {
      return false;
    }

    console.log(`[STORAGE_AUTO_CLEANUP] Triggering conservative auto-cleanup. Current local: ${report.totalLocalStorageFormatted}`);

    // 단계별 보수적 정리
    let totalFreed = 0;
    let removedCount = 0;

    // 1단계: 만료된 캐시 정리
    const expiredRes = await cleanupExpiredSafeCaches();
    totalFreed += expiredRes.freedBytes;
    removedCount += expiredRes.removedKeysCount;

    // 2단계: 과거 템플릿 정리 (아직 목표치 도달 전인 경우)
    if (report.totalLocalStorageBytes - totalFreed > TARGET_USAGE_THRESHOLD) {
      const templateRes = await cleanupPastTemplateCaches();
      totalFreed += templateRes.freedBytes;
      removedCount += templateRes.removedKeysCount;
    }

    // 메타데이터 보존
    const meta = {
      lastCleanupAt: new Date().toISOString(),
      freedBytes: totalFreed,
      removedKeysCount: removedCount
    };
    localStorage.setItem(LAST_META_KEY, JSON.stringify(meta));
    logEvent('STORAGE_AUTO_CLEANUP_COMPLETE', `Auto-cleanup freed ${formatBytes(totalFreed)} across ${removedCount} keys`);

    return true;
  } catch (err) {
    console.warn('[STORAGE_MANAGER] runAutoStorageCleanupIfNeeded error:', err);
    return false;
  }
}

/**
 * 최근 자동 정리 결과 메타데이터를 조회합니다.
 */
export function getLastAutoCleanupInfo(): {
  lastCleanupAt: string;
  freedBytes: number;
  freedFormatted: string;
  removedKeysCount: number;
} | null {
  try {
    const raw = localStorage.getItem(LAST_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        lastCleanupAt: parsed.lastCleanupAt,
        freedBytes: parsed.freedBytes,
        freedFormatted: formatBytes(parsed.freedBytes),
        removedKeysCount: parsed.removedKeysCount
      };
    }
  } catch (_) {}
  return null;
}
