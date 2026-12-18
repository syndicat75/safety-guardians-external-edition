/**
 * @file checklistTemplateStorage.ts
 * @description 대용량 점검 문항표(Checklist Template)를 로컬 스토리지 한도(QuotaExceededError) 없이
 *              안전하게 관리하기 위한 전용 스토리지 아키텍처 모듈입니다.
 *
 * [저장 계층 분리 원칙]
 * 1. Firestore: Source of Truth (마스터 원본)
 * 2. IndexedDB (SafetyGuardiansInspectionDB -> checklistTemplates): 대용량 문항 전체 로컬 캐시
 * 3. localStorage: 초경량 메타데이터(ID, 분기, 업종, 문항수, 가감점설정, 최종동기화시각)만 허용
 */

import { getDefaultIndustry, getIndustries } from '../config/companyBranding';
import { ChecklistItem } from '../types';
import { initInspectionDB } from './inspectionDraftStorage';
import { logFunctionCall, logEvent } from './logger';
import { APP_CONFIG } from '../config';

const STORE_NAME = 'checklistTemplates';

export interface StoredChecklistTemplate {
  key: string; // e.g. `2026-Q4_레미콘`
  safeId: string;
  quarter: string; // e.g. `2026-Q4`
  year?: number;
  quarterNum?: string;
  industry: string; // e.g. `레미콘`
  items: ChecklistItem[];
  useOfficerBonus?: boolean;
  useDisasterDeduction?: boolean;
  itemCount: number;
  createdAt?: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface TemplateMetadata {
  templateId: string;
  quarter: string;
  year?: number;
  quarterNum?: string;
  industry: string;
  itemCount: number;
  useOfficerBonus: boolean;
  useDisasterDeduction: boolean;
  lastFetched?: number;
  updatedAt: string;
}

// 런타임 메모리 캐시 (세션 내 0-Disk, 0-Firestore)
const memoryTemplateCache = new Map<string, { template: StoredChecklistTemplate; timestamp: number }>();
const TEMPLATE_MEMORY_TTL_MS = 60 * 60 * 1000; // 60분

/**
 * 브라우저 로컬 스토리지 또는 IndexedDB의 QuotaExceededError 여부를 정밀 판정합니다.
 */
export function isBrowserStorageQuotaError(error: unknown): boolean {
  if (!error) return false;
  const anyErr = error as any;
  const errName = anyErr.name || '';
  const errCode = anyErr.code;
  const msg = String(anyErr.message || anyErr).toLowerCase();

  return (
    errName === 'QuotaExceededError' ||
    errName === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    errCode === 22 ||
    errCode === 1014 ||
    msg.includes('quota') ||
    msg.includes('exceeded the quota') ||
    msg.includes('storage full') ||
    msg.includes('failed to execute \'setitem\' on \'storage\'')
  );
}

/**
 * 문항표 JSON 데이터의 실측 용량을 측정합니다.
 */
export function measureTemplateSize(items: any[]): {
  itemCount: number;
  jsonSizeBytes: number;
  jsonSizeKB: string;
} {
  try {
    const json = JSON.stringify(items || []);
    const sizeBytes = new Blob([json]).size;
    const sizeKB = (sizeBytes / 1024).toFixed(2);
    return {
      itemCount: items?.length || 0,
      jsonSizeBytes: sizeBytes,
      jsonSizeKB: `${sizeKB} KB`
    };
  } catch (_) {
    return {
      itemCount: items?.length || 0,
      jsonSizeBytes: 0,
      jsonSizeKB: '0 KB'
    };
  }
}

/**
 * 안전한 템플릿 고유 키를 생성합니다.
 */
export function getTemplateStorageKey(quarter: string, industry: string): string {
  const q = (quarter || '').trim();
  const ind = (industry || getDefaultIndustry()).trim();
  return `${q}_${ind}`;
}

/**
 * 대용량 문항표 전체를 IndexedDB의 'checklistTemplates' 스토어에 보존합니다.
 */
export async function saveChecklistTemplateToIndexedDB(template: StoredChecklistTemplate): Promise<boolean> {
  logFunctionCall('checklistTemplateStorage.saveChecklistTemplateToIndexedDB', {
    quarter: template.quarter,
    industry: template.industry,
    itemCount: template.items?.length
  });

  const key = getTemplateStorageKey(template.quarter, template.industry);
  const dataToStore: StoredChecklistTemplate = {
    ...template,
    key,
    itemCount: template.items?.length || 0
  };

  // 1. 메모리 캐시 갱신
  memoryTemplateCache.set(key, { template: dataToStore, timestamp: Date.now() });

  // 2. IndexedDB 저장
  try {
    const db = await initInspectionDB();
    if (!db.objectStoreNames.contains(STORE_NAME)) {
      console.warn(`[IndexedDB] Store '${STORE_NAME}' does not exist yet.`);
      return false;
    }

    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(dataToStore);

      req.onsuccess = () => {
        logEvent('TEMPLATE_IDB_SAVE_SUCCESS', `Template cached to IndexedDB: ${key} (${dataToStore.itemCount} items)`);
        resolve(true);
      };

      req.onerror = (e) => {
        console.warn(`[IndexedDB] Failed to save template for ${key}:`, req.error || e);
        resolve(false);
      };
    });
  } catch (err) {
    console.warn('[IndexedDB] saveChecklistTemplateToIndexedDB error:', err);
    return false;
  }
}

/**
 * IndexedDB로부터 캐시된 대용량 문항표를 조회합니다.
 */
export async function getChecklistTemplateFromIndexedDB(
  quarter: string,
  industry: string
): Promise<StoredChecklistTemplate | null> {
  const key = getTemplateStorageKey(quarter, industry);

  // 1. 메모리 캐시 확인
  const mem = memoryTemplateCache.get(key);
  if (mem && (Date.now() - mem.timestamp < TEMPLATE_MEMORY_TTL_MS)) {
    return mem.template;
  }

  // 2. IndexedDB 조회
  try {
    const db = await initInspectionDB();
    if (!db.objectStoreNames.contains(STORE_NAME)) {
      return null;
    }

    return await new Promise<StoredChecklistTemplate | null>((resolve) => {
      const tx = db.transaction([STORE_NAME], 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);

      req.onsuccess = () => {
        const result = req.result as StoredChecklistTemplate | undefined;
        if (result && Array.isArray(result.items) && result.items.length > 0) {
          memoryTemplateCache.set(key, { template: result, timestamp: Date.now() });
          resolve(result);
        } else {
          // safeId 키로 2차 탐색 시도
          const fallbackReq = store.get(templateSafeId(quarter, industry));
          fallbackReq.onsuccess = () => {
            const fallbackResult = fallbackReq.result as StoredChecklistTemplate | undefined;
            if (fallbackResult && Array.isArray(fallbackResult.items) && fallbackResult.items.length > 0) {
              memoryTemplateCache.set(key, { template: fallbackResult, timestamp: Date.now() });
              resolve(fallbackResult);
            } else {
              resolve(null);
            }
          };
          fallbackReq.onerror = () => resolve(null);
        }
      };

      req.onerror = () => {
        resolve(null);
      };
    });
  } catch (err) {
    console.warn('[IndexedDB] getChecklistTemplateFromIndexedDB error:', err);
    return null;
  }
}

/**
 * IndexedDB의 'checklistTemplates'에서 특정 템플릿을 삭제합니다.
 */
export async function deleteChecklistTemplateFromIndexedDB(quarter: string, industry: string): Promise<boolean> {
  const key = getTemplateStorageKey(quarter, industry);
  memoryTemplateCache.delete(key);

  try {
    const db = await initInspectionDB();
    if (!db.objectStoreNames.contains(STORE_NAME)) return false;

    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      store.delete(templateSafeId(quarter, industry));
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (err) {
    console.warn('[IndexedDB] deleteChecklistTemplateFromIndexedDB error:', err);
    return false;
  }
}

/**
 * IndexedDB에 캐시된 전체 문항표 목록을 조회합니다.
 */
export async function getAllChecklistTemplatesFromIndexedDB(): Promise<StoredChecklistTemplate[]> {
  try {
    const db = await initInspectionDB();
    if (!db.objectStoreNames.contains(STORE_NAME)) return [];

    return await new Promise<StoredChecklistTemplate[]>((resolve) => {
      const tx = db.transaction([STORE_NAME], 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();

      req.onsuccess = () => {
        resolve((req.result || []) as StoredChecklistTemplate[]);
      };
      req.onerror = () => resolve([]);
    });
  } catch (err) {
    return [];
  }
}

/**
 * localStorage에 문항표의 '소형 메타데이터'만 안전하게 저장합니다.
 * (대용량 questions[], items[] 등은 일체 포함하지 않아 QuotaExceededError를 원천 방지)
 */
export function saveChecklistTemplateMetadataToLocalStorage(meta: TemplateMetadata): boolean {
  try {
    const metaKey = `safety_guardians_checklist_template_meta_${meta.quarter}_${meta.industry}`;
    const cleanMeta: TemplateMetadata = {
      templateId: meta.templateId,
      quarter: meta.quarter,
      year: meta.year,
      quarterNum: meta.quarterNum,
      industry: meta.industry,
      itemCount: meta.itemCount,
      useOfficerBonus: meta.useOfficerBonus,
      useDisasterDeduction: meta.useDisasterDeduction,
      lastFetched: meta.lastFetched || Date.now(),
      updatedAt: meta.updatedAt
    };

    localStorage.setItem(metaKey, JSON.stringify(cleanMeta));

    // 기존 UI 호환을 위한 가감점 boolean 플래그만 경량 유지 (문항 데이터 제외)
    const baseKey = `${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${meta.quarter}_${meta.industry}`;
    localStorage.setItem(`${baseKey}_useOfficerBonus`, String(meta.useOfficerBonus));
    localStorage.setItem(`${baseKey}_useDisasterDeduction`, String(meta.useDisasterDeduction));

    return true;
  } catch (err) {
    if (isBrowserStorageQuotaError(err)) {
      console.warn('[STORAGE_QUOTA_WARN] Failed to write lightweight template metadata due to storage quota:', err);
    } else {
      console.warn('[STORAGE_WARN] Failed to write template metadata:', err);
    }
    return false;
  }
}

/**
 * localStorage에서 소형 메타데이터를 조회합니다.
 */
export function getChecklistTemplateMetadataFromLocalStorage(
  quarter: string,
  industry: string
): TemplateMetadata | null {
  try {
    const metaKey = `safety_guardians_checklist_template_meta_${quarter}_${industry}`;
    const raw = localStorage.getItem(metaKey);
    if (raw) {
      return JSON.parse(raw) as TemplateMetadata;
    }
  } catch (_) {}
  return null;
}

/**
 * 개발환경 및 관리자 진단용: localStorage의 'safety_guardians_' 항목별 사용량을 분석하여 정렬 출력합니다.
 * (사용자 개인정보나 데이터 내용은 절대 출력하지 않고 키 이름과 크기만 출력)
 */
export function analyzeLocalStorageUsage(): { key: string; sizeBytes: number; sizeKB: string }[] {
  const results: { key: string; sizeBytes: number; sizeKB: string }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('safety_guardians_')) {
        const val = localStorage.getItem(key) || '';
        const sizeBytes = new Blob([val]).size;
        const sizeKB = (sizeBytes / 1024).toFixed(2);
        results.push({
          key,
          sizeBytes,
          sizeKB: `${sizeKB} KB`
        });
      }
    }

    results.sort((a, b) => b.sizeBytes - a.sizeBytes);

    if (process.env.NODE_ENV !== 'production' || (import.meta as any).env?.DEV) {
      console.group('📊 [LOCAL_STORAGE_DIAGNOSTICS] safety_guardians_* Key별 사용량 분석 (내림차순)');
      console.table(results.map(r => ({ key: r.key, sizeKB: r.sizeKB })));
      const totalBytes = results.reduce((sum, r) => sum + r.sizeBytes, 0);
      console.log(`총 용량: ${(totalBytes / 1024).toFixed(2)} KB / ${(totalBytes / (1024 * 1024)).toFixed(2)} MB`);
      console.groupEnd();
    }
  } catch (e) {
    console.warn('[STORAGE_DIAGNOSTICS_FAIL]', e);
  }
  return results;
}

/**
 * 안전한 legacy cache cleanup 함수:
 * - 현재 분기(2026-Q4 등 현재 작업 중인 분기)는 절대 삭제하지 않음
 * - Firestore 원본이 존재하는 과거 분기의 대용량 문항 JSON을 IndexedDB로 백업/이관한 후
 *   localStorage에서만 제거하여 QuotaExceededError를 해소함
 * - 경량 메타데이터 및 가감점 설정 플래그는 보존
 */
export async function cleanupLegacyChecklistTemplateCache(options?: {
  currentQuarter?: string;
  currentIndustry?: string;
  protectedQuarters?: string[];
}): Promise<{
  cleanedKeys: string[];
  migratedToIndexedDB: number;
  freedBytes: number;
}> {
  const currentQuarter = options?.currentQuarter || '2026-Q4';
  const protectedQuarters = new Set(options?.protectedQuarters || ['2026-Q4', '2026-Q3']);
  protectedQuarters.add(currentQuarter);

  const cleanedKeys: string[] = [];
  let migratedToIndexedDB = 0;
  let freedBytes = 0;

  try {
    const keysToCheck: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith('safety_guardians_checklist_templates_') || key.startsWith('safety_guardians_checklist_template_'))) {
        // 옵션 플래그(_useOfficerBonus, _useDisasterDeduction, _meta)는 삭제 대상에서 제외
        if (key.endsWith('_useOfficerBonus') || key.endsWith('_useDisasterDeduction') || key.includes('_meta_')) {
          continue;
        }
        keysToCheck.push(key);
      }
    }

    for (const key of keysToCheck) {
      // 보호 대상 분기 검사 (현재 편집 중인 Q4 등은 절대 삭제 금지)
      let isProtected = false;
      for (const pq of protectedQuarters) {
        if (key.includes(pq)) {
          isProtected = true;
          break;
        }
      }
      if (isProtected) {
        continue;
      }

      const raw = localStorage.getItem(key);
      if (!raw) continue;

      try {
        const parsed = JSON.parse(raw);
        // 대용량 문항 배열이 맞는지 확인
        if (Array.isArray(parsed) && parsed.length > 0) {
          const keySizeBytes = new Blob([raw]).size;

          // 삭제 전 IndexedDB에 안전 백업/이관 확인
          const extractedQuarter = extractQuarterFromKey(key);
          const extractedIndustry = extractIndustryFromKey(key) || getDefaultIndustry();

          if (extractedQuarter) {
            const existingIdb = await getChecklistTemplateFromIndexedDB(extractedQuarter, extractedIndustry);
            if (!existingIdb) {
              await saveChecklistTemplateToIndexedDB({
                key: `${extractedQuarter}_${extractedIndustry}`,
                safeId: templateSafeId(extractedQuarter, extractedIndustry),
                quarter: extractedQuarter,
                industry: extractedIndustry,
                items: parsed,
                itemCount: parsed.length,
                updatedAt: new Date().toISOString()
              });
              migratedToIndexedDB++;
            }

            // localStorage에서 대용량 JSON 안전 제거 (소형 플래그는 유지)
            localStorage.removeItem(key);
            cleanedKeys.push(key);
            freedBytes += keySizeBytes;
          }
        }
      } catch (_) {
        // JSON 파싱 실패 시 무시
      }
    }

    if (cleanedKeys.length > 0) {
      logEvent('TEMPLATE_CACHE_CLEANUP', `Cleaned ${cleanedKeys.length} legacy template keys, migrated ${migratedToIndexedDB} to IndexedDB, freed ${(freedBytes / 1024).toFixed(1)} KB`);
    }
  } catch (err) {
    console.warn('[TEMPLATE_CLEANUP_WARN]', err);
  }

  return { cleanedKeys, migratedToIndexedDB, freedBytes };
}

function templateSafeId(quarter: string, industry: string): string {
  return `${quarter}_${industry}`.replace(/[^a-zA-Z0-9_\uAC00-\uD7A3-]/g, '_');
}

function extractQuarterFromKey(key: string): string | null {
  const match = key.match(/(20\d\d[-_]Q[1-4])/i);
  if (match) {
    return match[1].replace('_', '-');
  }
  return null;
}

function extractIndustryFromKey(key: string): string | null {
  for (const ind of getIndustries()) { if (key.includes(ind)) return ind; }
  
  if (key.includes('아스콘')) return '아스콘';
  if (key.includes('골재')) return '골재';
  if (key.includes('건자재')) return '건자재';
  if (key.includes('PC')) return 'PC';
  return null;
}
