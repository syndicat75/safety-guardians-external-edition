/**
 * @file monthlyChecklistService.ts
 * @description 월별 점검표(난방설비, 휴게시설, 소화기) Firestore 데이터베이스 CRUD 및 로컬 스토리지 동기화 서비스 모듈입니다.
 *              템플릿 관리, 사업장 설비 설정, 연간 점검 대장(1~12월) 저장 및 결재 승인/반려/개정이력을 관리하며,
 *              데이터 조회 시 불완전한/레거시 데이터 구조를 안전하게 정규화합니다.
 */

import { 
  collection, 
  doc, 
  getDoc, 
  getDocs,
  getDocFromServer,
  getDocsFromServer,
  runTransaction, 
  setDoc, 
  updateDoc, 
  query, 
  where, 
  serverTimestamp,
  addDoc
} from 'firebase/firestore';
import { db, auth, runWithTimeout, isQuotaExceededError } from '../utils/firebase';
import { logFunctionCall, logEvent } from '../utils/logger';
import { 
  MonthlyChecklistTemplate, 
  WorkplaceChecklistConfig, 
  MonthlyChecklistAnnualRecord, 
  WorkplaceAssetItem,
  ChecklistCriterion,
  MonthlyInspectionData,
  InspectorAccountApproval,
  GeneralManagerAccountApproval
} from '../types/monthlyChecklist';
import { 
  buildMonthlyChecklistHashPayload, 
  buildAnnualChecklistHashPayload, 
  createSha256Hash, 
  createVerificationCode 
} from '../utils/monthlyChecklists/monthlyChecklistCrypto';
import { normalizeMembershipSite, isSecondaryMembership, verifySecondaryMembership } from '../utils/workplaceMemberships';
import { normalizeSafetyDutyRole } from '../constants/safetyDutyRoles';
import { isHeadOfficeWorkplace, WORKPLACES } from '../data/workplaces';
import { validateAnnualRecordForApproval } from '../utils/monthlyChecklists/monthlyChecklistCalculations';
import { resolveManagementStart, prepareManagementPeriod, isMonthOutsideManagement } from '../utils/monthlyChecklists/monthlyManagementPeriod';
import { getAllDefaultTemplates, getDefaultWorkplaceAssets } from '../config/monthlyChecklistConfig';
import { buildMonthlyFollowupActions, buildMonthlyFollowupSummary, missingMonthlyDefectRemarks, type MonthlyFollowupSummary } from '../utils/monthlyChecklists/monthlyFollowup';
import { cacheConfirmedMonthlyImprovement, resolveImprovementActionScope } from '../utils/improvementSync';
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from '../utils/firestoreUsageTracker';

/** Firestore 컬렉션 이름 상수 */
const COLLECTIONS = {
  TEMPLATES: 'monthly_checklist_templates',
  CONFIGS: 'workplace_monthly_checklist_configs',
  RECORDS: 'monthly_checklist_records',
  AUDIT_LOGS: 'monthly_checklist_audit_logs',
};

/** 로컬 스토리지 키 상수 */
const LOCAL_STORAGE_KEYS = {
  TEMPLATES: 'sg_monthly_checklist_templates_v1',
  CONFIGS: 'sg_monthly_checklist_configs_v1',
  RECORDS: 'sg_monthly_checklist_records_v1',
};

/** 15분 TTL 캐시 시간 상수 (ms) */
export const MONTHLY_CHECKLIST_TTL_MS = 15 * 60 * 1000;

// ==========================================
// 인메모리 캐시 및 In-flight Promise 디둡 저장소
// ==========================================
let templatesMemoryCache: { data: MonthlyChecklistTemplate[]; timestamp: number } | null = null;
let inFlightTemplatesPromise: Promise<MonthlyChecklistTemplate[]> | null = null;

const configsMemoryCache = new Map<string, { data: WorkplaceChecklistConfig; timestamp: number }>();
const inFlightConfigsMap = new Map<string, Promise<WorkplaceChecklistConfig>>();

const annualRecordsMemoryCache = new Map<string, { data: MonthlyChecklistAnnualRecord; timestamp: number }>();
const inFlightAnnualRecordsMap = new Map<string, Promise<MonthlyChecklistAnnualRecord>>();

const adminAnnualRecordsMemoryCache = new Map<number, { data: MonthlyChecklistAnnualRecord[]; timestamp: number }>();
const inFlightAdminAnnualRecordsMap = new Map<number, Promise<MonthlyChecklistAnnualRecord[]>>();

export function invalidateMonthlyTemplatesCache(): void {
  templatesMemoryCache = null;
  try {
    localStorage.removeItem('sg_monthly_checklist_templates_last_fetched');
  } catch (_) {}
}

export function invalidateWorkplaceConfigCache(workplaceId?: string, templateId?: string): void {
  if (workplaceId && templateId) {
    const configId = `${workplaceId}_${templateId}`;
    configsMemoryCache.delete(configId);
    try {
      localStorage.removeItem(`sg_monthly_config_${configId}_last_fetched`);
    } catch (_) {}
  } else {
    configsMemoryCache.clear();
  }
}

export function invalidateAnnualRecordCache(recordIdOrWpId?: string, templateId?: string, year?: number): void {
  if (recordIdOrWpId && templateId && year) {
    const recordId = `${recordIdOrWpId}_${templateId}_${year}`;
    annualRecordsMemoryCache.delete(recordId);
    try {
      localStorage.removeItem(`sg_monthly_record_${recordId}_last_fetched`);
    } catch (_) {}
  } else if (recordIdOrWpId && !templateId) {
    annualRecordsMemoryCache.delete(recordIdOrWpId);
    try {
      localStorage.removeItem(`sg_monthly_record_${recordIdOrWpId}_last_fetched`);
    } catch (_) {}
  } else {
    annualRecordsMemoryCache.clear();
  }
}

export function invalidateAdminAnnualRecordsCache(year?: number): void {
  if (year !== undefined) {
    adminAnnualRecordsMemoryCache.delete(year);
    try {
      localStorage.removeItem(`sg_monthly_admin_records_${year}_last_fetched`);
    } catch (_) {}
  } else {
    adminAnnualRecordsMemoryCache.clear();
  }
}

// ==========================================
// 0. 데이터 정규화 및 방어 유틸리티
// ==========================================

/**
 * @function normalizeConfigText
 * @description 안전하게 문자열 값을 정규화합니다. undefined, null 또는 비문자열 입력 시 안전하게 빈 문자열/문자열을 반환합니다.
 */
export function normalizeConfigText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).trim();
}

/**
 * @function normalizeSearchText
 * @description 검색어 또는 검색 대상 필드를 소문자/한글 기준 안전하게 정규화합니다.
 */
export function normalizeSearchText(value: unknown): string {
  return normalizeConfigText(value).toLocaleLowerCase('ko-KR');
}

/**
 * @function normalizeWorkplaceAssetItem
 * @description 구버전 레거시 데이터 및 누락된 필드를 안전한 WorkplaceAssetItem 객체로 정규화합니다.
 */
export function normalizeWorkplaceAssetItem(
  raw: any, 
  index: number, 
  isFireExtinguisher?: boolean
): WorkplaceAssetItem {
  if (!raw || typeof raw !== 'object') {
    return {
      id: `legacy_asset_${index + 1}`,
      order: index + 1,
      assetName: '',
      location: '',
      quantity: isFireExtinguisher ? 1 : undefined,
      fuelOrQuantity: isFireExtinguisher ? '1대' : '',
      managementNo: '',
      categoryOrType: '',
      remarks: '',
      isActive: true,
    };
  }

  const rawObj = raw as Record<string, any>;

  // 자산명 후보: assetName, equipmentName, extinguisherName, name, title
  const assetName = normalizeConfigText(
    rawObj.assetName ??
    rawObj.equipmentName ??
    rawObj.extinguisherName ??
    rawObj.name ??
    rawObj.title
  );

  // 위치 후보: location, installationLocation, placementLocation, area, place, zone
  const location = normalizeConfigText(
    rawObj.location ??
    rawObj.installationLocation ??
    rawObj.placementLocation ??
    rawObj.area ??
    rawObj.place ??
    rawObj.zone
  );

  const managementNo = normalizeConfigText(rawObj.managementNo ?? rawObj.no ?? rawObj.code);
  const categoryOrType = normalizeConfigText(rawObj.categoryOrType ?? rawObj.assetType ?? rawObj.spec ?? rawObj.type);
  const fuelOrQuantity = normalizeConfigText(rawObj.fuelOrQuantity);
  const remarks = normalizeConfigText(rawObj.remarks ?? rawObj.note);

  let rawQty = rawObj.quantity ?? rawObj.count ?? rawObj.qty;
  let parsedQty: number | undefined = undefined;

  if (isFireExtinguisher) {
    const qNum = Number(rawQty);
    parsedQty = Number.isInteger(qNum) && qNum > 0 ? qNum : 1;
  } else if (rawQty !== undefined && rawQty !== null && rawQty !== '') {
    const qNum = Number(rawQty);
    if (!isNaN(qNum) && qNum > 0) {
      parsedQty = qNum;
    }
  }

  const id = normalizeConfigText(rawObj.id) || `legacy_asset_${index + 1}`;
  const order = Number.isFinite(Number(rawObj.order)) ? Number(rawObj.order) : index + 1;
  const isActive = rawObj.isActive !== false;

  return {
    id,
    order,
    assetName,
    location,
    quantity: parsedQty,
    fuelOrQuantity: isFireExtinguisher ? (fuelOrQuantity || `${parsedQty || 1}대`) : fuelOrQuantity,
    managementNo,
    categoryOrType,
    remarks,
    isActive,
    archivedAt: rawObj.archivedAt ? normalizeConfigText(rawObj.archivedAt) : undefined,
    archivedReason: rawObj.archivedReason ? normalizeConfigText(rawObj.archivedReason) : undefined,
  };
}

/**
 * @function normalizeChecklistCriterion
 * @description 구버전 레거시 데이터 및 누락된 점검항목을 안전한 ChecklistCriterion 객체로 정규화합니다.
 */
export function normalizeChecklistCriterion(raw: any, index: number): ChecklistCriterion {
  if (!raw || typeof raw !== 'object') {
    return {
      id: `legacy_criterion_${index + 1}`,
      order: index + 1,
      criterionText: '',
      guidance: '',
      required: true,
      isActive: true,
    };
  }

  const rawObj = raw as Record<string, any>;

  // 점검 문항 후보: criterionText, questionText, itemText, criteria, description, text
  const criterionText = normalizeConfigText(
    rawObj.criterionText ??
    rawObj.questionText ??
    rawObj.itemText ??
    rawObj.criteria ??
    rawObj.description ??
    rawObj.text
  );

  const guidance = normalizeConfigText(rawObj.guidance ?? rawObj.guide ?? rawObj.standard);
  const id = normalizeConfigText(rawObj.id) || `legacy_criterion_${index + 1}`;
  const order = Number.isFinite(Number(rawObj.order)) ? Number(rawObj.order) : index + 1;
  const required = rawObj.required !== false;
  const isActive = rawObj.isActive !== false;

  return {
    id,
    order,
    criterionText,
    guidance,
    required,
    isActive,
    archivedAt: rawObj.archivedAt ? normalizeConfigText(rawObj.archivedAt) : undefined,
    archivedReason: rawObj.archivedReason ? normalizeConfigText(rawObj.archivedReason) : undefined,
  };
}

/**
 * @function normalizeWorkplaceChecklistConfig
 * @description 원격/로컬 스토리지 데이터의 설정 객체를 안전하게 정규화합니다.
 */
export function normalizeWorkplaceChecklistConfig(
  raw: any,
  fallbackTemplate?: MonthlyChecklistTemplate
): WorkplaceChecklistConfig {
  if (!raw || typeof raw !== 'object') {
    const defaultAssets = fallbackTemplate ? getDefaultWorkplaceAssets(fallbackTemplate.typeCode) : [];
    return {
      id: raw?.id || 'unknown_config',
      workplaceId: raw?.workplaceId || '',
      workplaceName: raw?.workplaceName || '',
      templateId: raw?.templateId || fallbackTemplate?.id || '',
      assets: defaultAssets.map((a, i) => normalizeWorkplaceAssetItem(a, i, fallbackTemplate?.typeCode === 'FIRE_EXTINGUISHER')),
      customCriteria: (fallbackTemplate?.commonCriteria || []).map((c, i) => normalizeChecklistCriterion(c, i)),
      configVersion: 1,
      updatedAt: new Date().toISOString(),
      updatedByUid: '',
    };
  }

  const rawObj = raw as Partial<WorkplaceChecklistConfig>;
  const isFireExtinguisher = fallbackTemplate?.typeCode === 'FIRE_EXTINGUISHER' || rawObj.id?.includes('FIRE_EXTINGUISHER');

  const assetsList = Array.isArray(rawObj.assets)
    ? rawObj.assets.filter(Boolean).map((a, i) => normalizeWorkplaceAssetItem(a, i, isFireExtinguisher))
    : (fallbackTemplate ? getDefaultWorkplaceAssets(fallbackTemplate.typeCode).map((a, i) => normalizeWorkplaceAssetItem(a, i, isFireExtinguisher)) : []);

  const criteriaList = Array.isArray(rawObj.customCriteria) && rawObj.customCriteria.length > 0
    ? rawObj.customCriteria.filter(Boolean).map((c, i) => normalizeChecklistCriterion(c, i))
    : (fallbackTemplate?.commonCriteria || []).map((c, i) => normalizeChecklistCriterion(c, i));

  return {
    id: normalizeConfigText(rawObj.id) || 'unknown_config',
    workplaceId: normalizeConfigText(rawObj.workplaceId),
    workplaceName: normalizeConfigText(rawObj.workplaceName),
    templateId: normalizeConfigText(rawObj.templateId) || fallbackTemplate?.id || '',
    assets: assetsList,
    customCriteria: criteriaList,
    configVersion: Number.isFinite(Number(rawObj.configVersion)) ? Number(rawObj.configVersion) : 1,
    updatedAt: normalizeConfigText(rawObj.updatedAt) || new Date().toISOString(),
    updatedByUid: normalizeConfigText(rawObj.updatedByUid),
  };
}

/**
 * @function normalizeMonthlyChecklistTemplate
 * @description 템플릿 객체를 정규화하고 원격 템플릿에 누락된 값이 있을 경우 기본 템플릿으로 안심 보완합니다.
 */
export function normalizeMonthlyChecklistTemplate(
  raw: any,
  defaultFallback?: MonthlyChecklistTemplate
): MonthlyChecklistTemplate {
  if (!raw || typeof raw !== 'object') {
    return defaultFallback || {
      id: 'unknown_template',
      typeCode: 'FIRE_EXTINGUISHER',
      title: '점검표',
      description: '',
      commonCriteria: [],
      assetFieldHeaders: [
        { key: 'assetName', label: '설비/자산명', required: true },
        { key: 'location', label: '위치', required: true },
      ],
      printOrientation: 'landscape',
      status: 'active',
      version: 1,
      createdAt: new Date().toISOString(),
      createdByUid: '',
      updatedAt: new Date().toISOString(),
      updatedByUid: '',
    };
  }

  const rawObj = raw as Partial<MonthlyChecklistTemplate>;
  const criteriaList = Array.isArray(rawObj.commonCriteria)
    ? rawObj.commonCriteria.filter(Boolean).map((c, i) => normalizeChecklistCriterion(c, i))
    : (defaultFallback?.commonCriteria || []).map((c, i) => normalizeChecklistCriterion(c, i));

  return {
    id: normalizeConfigText(rawObj.id) || defaultFallback?.id || 'unknown_template',
    typeCode: (rawObj.typeCode || defaultFallback?.typeCode || 'FIRE_EXTINGUISHER') as any,
    title: normalizeConfigText(rawObj.title) || defaultFallback?.title || '점검표',
    description: normalizeConfigText(rawObj.description) || defaultFallback?.description || '',
    commonCriteria: criteriaList,
    assetFieldHeaders: Array.isArray(rawObj.assetFieldHeaders)
      ? rawObj.assetFieldHeaders
      : (defaultFallback?.assetFieldHeaders || [
          { key: 'assetName', label: '설비/자산명', required: true },
          { key: 'location', label: '위치', required: true },
        ]),
    printOrientation: rawObj.printOrientation || defaultFallback?.printOrientation || 'landscape',
    status: rawObj.status || defaultFallback?.status || 'active',
    version: Number.isFinite(Number(rawObj.version)) ? Number(rawObj.version) : (defaultFallback?.version || 1),
    createdAt: normalizeConfigText(rawObj.createdAt) || defaultFallback?.createdAt || new Date().toISOString(),
    createdByUid: normalizeConfigText(rawObj.createdByUid) || defaultFallback?.createdByUid || '',
    updatedAt: normalizeConfigText(rawObj.updatedAt) || defaultFallback?.updatedAt || new Date().toISOString(),
    updatedByUid: normalizeConfigText(rawObj.updatedByUid) || defaultFallback?.updatedByUid || '',
  };
}

// ==========================================
// 1. 템플릿(MonthlyChecklistTemplate) 서비스
// ==========================================

/**
 * @function fetchMonthlyChecklistTemplates
 * @description Firestore 및 로컬 스토리지에서 모든 마스터 점검표 템플릿 목록을 조회합니다.
 * @returns {Promise<MonthlyChecklistTemplate[]>} 템플릿 목록
 */
export async function fetchMonthlyChecklistTemplates(forceRefresh: boolean = false): Promise<MonthlyChecklistTemplate[]> {
  logFunctionCall('monthlyChecklistService.fetchMonthlyChecklistTemplates', { forceRefresh });
  const colName = COLLECTIONS.TEMPLATES;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  if (!forceRefresh && templatesMemoryCache && (now - templatesMemoryCache.timestamp < MONTHLY_CHECKLIST_TTL_MS)) {
    trackCacheHit(colName, templatesMemoryCache.data.length, 'monthlyChecklistService.fetchMonthlyChecklistTemplates.memory');
    return templatesMemoryCache.data;
  }

  // 2. 기본 3종 템플릿으로 초기화 맵 준비
  const defaultTemplates = getAllDefaultTemplates().map((dt) => normalizeMonthlyChecklistTemplate(dt));
  const defaultMap = new Map<string, MonthlyChecklistTemplate>();
  defaultTemplates.forEach((dt) => defaultMap.set(dt.id, dt));

  // 3. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem('sg_monthly_checklist_templates_last_fetched');
      const cached = localStorage.getItem(LOCAL_STORAGE_KEYS.TEMPLATES);
      if (lastFetchedStr && cached) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < MONTHLY_CHECKLIST_TTL_MS) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const list = parsed.map((item) => {
              const fallback = defaultMap.get(item.id);
              return normalizeMonthlyChecklistTemplate(item, fallback);
            });
            templatesMemoryCache = { data: list, timestamp: lastFetched };
            trackCacheHit(colName, list.length, 'monthlyChecklistService.fetchMonthlyChecklistTemplates.persistent');
            return list;
          }
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached templates:', e);
    }
  }

  // 4. In-flight Promise 동시 요청 중복제거
  if (inFlightTemplatesPromise) {
    trackDedupedRequest(colName, 'monthlyChecklistService.fetchMonthlyChecklistTemplates.inFlight');
    return inFlightTemplatesPromise;
  }

  inFlightTemplatesPromise = (async () => {
    try {
      const q = query(collection(db, colName));
      const querySnapshot = await runWithTimeout(getDocs(q), 5000);
      trackFirestoreRead(colName, querySnapshot.size, 'monthlyChecklistService.fetchMonthlyChecklistTemplates.remote');
      
      if (!querySnapshot.empty) {
        const fetched: MonthlyChecklistTemplate[] = [];
        querySnapshot.forEach((docSnap) => {
          const rawT = docSnap.data();
          const fallback = defaultMap.get(rawT.id);
          fetched.push(normalizeMonthlyChecklistTemplate(rawT, fallback));
        });

        // 기본 템플릿과 커스텀 템플릿 병합 (ID 중복 시 원격 우선)
        const templateMap = new Map<string, MonthlyChecklistTemplate>();
        defaultTemplates.forEach((t) => templateMap.set(t.id, t));
        fetched.forEach((t) => templateMap.set(t.id, t));

        const mergedList = Array.from(templateMap.values());
        const fetchTime = Date.now();
        templatesMemoryCache = { data: mergedList, timestamp: fetchTime };
        try {
          localStorage.setItem(LOCAL_STORAGE_KEYS.TEMPLATES, JSON.stringify(mergedList));
          localStorage.setItem('sg_monthly_checklist_templates_last_fetched', String(fetchTime));
        } catch (_) {}
        logEvent('FIREBASE', `Fetched ${fetched.length} templates from Firestore.`);
        return mergedList;
      }
    } catch (error) {
      console.warn('Failed to fetch templates from Firestore, using local fallback:', error);
    } finally {
      inFlightTemplatesPromise = null;
    }

    // 로컬 스토리지 캐시 백업 확인
    const cached = localStorage.getItem(LOCAL_STORAGE_KEYS.TEMPLATES);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const list = parsed.map((item) => {
            const fallback = defaultMap.get(item.id);
            return normalizeMonthlyChecklistTemplate(item, fallback);
          });
          templatesMemoryCache = { data: list, timestamp: Date.now() };
          return list;
        }
      } catch (e) {
        console.error('Failed to parse cached templates:', e);
      }
    }

    // 초기 기본 저장 및 반환
    templatesMemoryCache = { data: defaultTemplates, timestamp: Date.now() };
    try {
      localStorage.setItem(LOCAL_STORAGE_KEYS.TEMPLATES, JSON.stringify(defaultTemplates));
      localStorage.setItem('sg_monthly_checklist_templates_last_fetched', String(Date.now()));
    } catch (_) {}
    return defaultTemplates;
  })();

  return inFlightTemplatesPromise;
}

/**
 * @function saveMonthlyChecklistTemplate
 * @description 신규 점검표 템플릿을 저장하거나 기존 템플릿을 수정합니다.
 * @param {MonthlyChecklistTemplate} template - 저장할 템플릿 객체
 * @returns {Promise<void>}
 */
export async function saveMonthlyChecklistTemplate(template: MonthlyChecklistTemplate): Promise<void> {
  logFunctionCall('monthlyChecklistService.saveMonthlyChecklistTemplate', { templateId: template.id });

  // 로컬 스토리지 즉시 업데이트
  const templates = await fetchMonthlyChecklistTemplates();
  const index = templates.findIndex((t) => t.id === template.id);
  if (index >= 0) {
    templates[index] = template;
  } else {
    templates.push(template);
  }
  localStorage.setItem(LOCAL_STORAGE_KEYS.TEMPLATES, JSON.stringify(templates));
  invalidateMonthlyTemplatesCache();

  // Firestore 원격 영속화
  try {
    const docRef = doc(db, COLLECTIONS.TEMPLATES, template.id);
    await runWithTimeout(setDoc(docRef, template, { merge: true }), 5000);
    logEvent('FIREBASE', `Template ${template.id} saved to Firestore successfully.`);
  } catch (error) {
    console.warn('Failed to save template to Firestore (offline fallback used):', error);
  }
}

// ==========================================
// 2. 사업장별 설비/자산 설정(WorkplaceChecklistConfig) 서비스
// ==========================================

/**
 * @function fetchWorkplaceChecklistConfig
 * @description 특정 사업장 및 템플릿에 대한 설비/자산 구성 설정을 로드합니다. 없으면 기본 샘플로 자동 생성합니다.
 * @param {string} workplaceId - 사업장 ID
 * @param {string} workplaceName - 사업장 명칭
 * @param {MonthlyChecklistTemplate} template - 템플릿 객체
 * @param {string} userUid - 현재 사용자 UID
 * @returns {Promise<WorkplaceChecklistConfig>} 사업장 설비 구성 정보
 */
export async function fetchWorkplaceChecklistConfig(
  workplaceId: string,
  workplaceName: string,
  template: MonthlyChecklistTemplate,
  userUid: string,
  forceRefresh: boolean = false
): Promise<WorkplaceChecklistConfig> {
  logFunctionCall('monthlyChecklistService.fetchWorkplaceChecklistConfig', { workplaceId, templateId: template.id, forceRefresh });

  const colName = COLLECTIONS.CONFIGS;
  const configId = `${workplaceId}_${template.id}`;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = configsMemoryCache.get(configId);
  if (!forceRefresh && mem && (now - mem.timestamp < MONTHLY_CHECKLIST_TTL_MS)) {
    trackCacheHit(colName, 1, `monthlyChecklistService.fetchWorkplaceChecklistConfig.${configId}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`sg_monthly_config_${configId}_last_fetched`);
      const cachedConfigsStr = localStorage.getItem(LOCAL_STORAGE_KEYS.CONFIGS);
      if (lastFetchedStr && cachedConfigsStr) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < MONTHLY_CHECKLIST_TTL_MS) {
          const cachedConfigs: Record<string, any> = JSON.parse(cachedConfigsStr);
          if (cachedConfigs[configId]) {
            const normalizedConfig = normalizeWorkplaceChecklistConfig(cachedConfigs[configId], template);
            configsMemoryCache.set(configId, { data: normalizedConfig, timestamp: lastFetched });
            trackCacheHit(colName, 1, `monthlyChecklistService.fetchWorkplaceChecklistConfig.${configId}.persistent`);
            return normalizedConfig;
          }
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached configs:', e);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightConfigsMap.has(configId)) {
    trackDedupedRequest(colName, `monthlyChecklistService.fetchWorkplaceChecklistConfig.${configId}.inFlight`);
    return inFlightConfigsMap.get(configId)!;
  }

  const promise = (async () => {
    try {
      const docRef = doc(db, colName, configId);
      const docSnap = await runWithTimeout(getDoc(docRef), 5000);
      trackFirestoreRead(colName, 1, `monthlyChecklistService.fetchWorkplaceChecklistConfig.${configId}.remote`);

      if (docSnap.exists()) {
        const configData = docSnap.data();
        const normalizedConfig = normalizeWorkplaceChecklistConfig(configData, template);
        const fetchTime = Date.now();
        configsMemoryCache.set(configId, { data: normalizedConfig, timestamp: fetchTime });
        saveWorkplaceConfigToLocal(normalizedConfig);
        logEvent('FIREBASE', `Loaded config for ${workplaceName} - ${template.title}`);
        return normalizedConfig;
      }
    } catch (error) {
      console.warn('Failed to fetch config from Firestore, checking local storage:', error);
    } finally {
      inFlightConfigsMap.delete(configId);
    }

    // 로컬 캐시 조회 백업
    const cachedConfigsStr = localStorage.getItem(LOCAL_STORAGE_KEYS.CONFIGS);
    if (cachedConfigsStr) {
      try {
        const cachedConfigs: Record<string, any> = JSON.parse(cachedConfigsStr);
        if (cachedConfigs[configId]) {
          const normalizedConfig = normalizeWorkplaceChecklistConfig(cachedConfigs[configId], template);
          configsMemoryCache.set(configId, { data: normalizedConfig, timestamp: Date.now() });
          return normalizedConfig;
        }
      } catch (e) {
        console.error('Failed to parse cached configs:', e);
      }
    }

    // 설정이 없으므로 기본 샘플 자산 자동 생성
    const defaultAssets = getDefaultWorkplaceAssets(template.typeCode);
    const newConfig: WorkplaceChecklistConfig = normalizeWorkplaceChecklistConfig({
      id: configId,
      workplaceId,
      workplaceName,
      templateId: template.id,
      assets: defaultAssets,
      customCriteria: template.commonCriteria || [],
      configVersion: 1,
      updatedAt: new Date().toISOString(),
      updatedByUid: userUid || 'system',
    }, template);

    // 로컬 및 인메모리 저장
    saveWorkplaceConfigToLocal(newConfig);

    // Firestore 백그라운드 영속화 시도
    try {
      const docRef = doc(db, colName, configId);
      await runWithTimeout(setDoc(docRef, newConfig), 5000);
    } catch (err) {
      console.warn('Could not save initial default config to Firestore:', err);
    }

    return newConfig;
  })();

  inFlightConfigsMap.set(configId, promise);
  return promise;
}

/**
 * @function saveWorkplaceConfigToLocal
 * @description 설정을 로컬 스토리지 맵과 인메모리 캐시에 영속화합니다.
 */
function saveWorkplaceConfigToLocal(config: WorkplaceChecklistConfig): void {
  const cachedStr = localStorage.getItem(LOCAL_STORAGE_KEYS.CONFIGS) || '{}';
  const now = Date.now();
  configsMemoryCache.set(config.id, { data: config, timestamp: now });
  try {
    const map = JSON.parse(cachedStr);
    map[config.id] = config;
    localStorage.setItem(LOCAL_STORAGE_KEYS.CONFIGS, JSON.stringify(map));
    localStorage.setItem(`sg_monthly_config_${config.id}_last_fetched`, String(now));
  } catch (e) {
    console.error('Failed to store config in local storage:', e);
  }
}

/**
 * @function saveWorkplaceChecklistConfig
 * @description 사업장 설비/자산 추가, 수정, 삭제(소프트 삭제) 변경 내용을 영속화합니다.
 * @param {WorkplaceChecklistConfig} config - 설비 구성 정보
 * @returns {Promise<void>}
 */
export async function saveWorkplaceChecklistConfig(config: WorkplaceChecklistConfig): Promise<void> {
  logFunctionCall('monthlyChecklistService.saveWorkplaceChecklistConfig', { configId: config.id });

  config.updatedAt = new Date().toISOString();
  saveWorkplaceConfigToLocal(config);

  try {
    const docRef = doc(db, COLLECTIONS.CONFIGS, config.id);
    await runWithTimeout(setDoc(docRef, config, { merge: true }), 5000);
    logEvent('FIREBASE', `Updated workplace config ${config.id} in Firestore.`);
  } catch (error) {
    console.warn('Failed to save config to Firestore:', error);
  }
}

// Annual approval must be tied to the authenticated account, selected workplace and live record.
export function monthlyChecklistSite(user: any): string {
  return normalizeMembershipSite(user?.activeMembershipSiteId) ||
    normalizeMembershipSite(user?.siteId) || normalizeMembershipSite(user?.workplaceId) ||
    normalizeMembershipSite(user?.siteName) || normalizeMembershipSite(user?.workplaceName);
}
export async function fetchMonthlyManagementStart(siteId: string): Promise<string> {
  const snap = await runWithTimeout(getDocFromServer(doc(db, 'workplaces', siteId)), 8000);
  if (!snap.exists()) return ''; // Conservative full-year fallback for legacy workplaces without master document.
  return resolveManagementStart(snap.data());
}
export function isMonthlyHeadOffice(siteId: string): boolean {
  return isHeadOfficeWorkplace(WORKPLACES.find(w => w.id === siteId));
}
export function isMonthlyNamedAdmin(user: any, accountId: 'admin01' | 'admin'): boolean {
  return !!user && user.isActive !== false && (user.role === 'admin' || user.role === 'super_admin') &&
    user.id === accountId;
}
export function canSubmitMonthlyApproval(user: any, siteId: string): boolean {
  if (isMonthlyHeadOffice(siteId)) return isMonthlyNamedAdmin(user, 'admin01');
  return !!user && user.isActive !== false;
}
export function canManageMonthlyApproval(user: any, siteId: string): boolean {
  if (!user || user.isActive === false) return false;
  if (isMonthlyHeadOffice(siteId)) return isMonthlyNamedAdmin(user, 'admin');
  return user.role === 'site' && monthlyChecklistSite(user) === siteId &&
    normalizeSafetyDutyRole(user.safetyDutyRole === 'general_manager' ? 'generalManager' : user.safetyDutyRole) === 'generalManager';
}
async function verifyMonthlyNamedAdmin(user: any, accountId: 'admin01' | 'admin'): Promise<void> {
  const authUser = auth.currentUser;
  if (!authUser || !authUser.emailVerified || !authUser.email || authUser.uid !== user?.authUid ||
      !isMonthlyNamedAdmin(user, accountId)) throw new Error(accountId + ' 계정으로 Google 인증 후 진행해 주세요.');
  const snap = await getDocFromServer(doc(db, 'user_accounts', accountId));
  const live = snap.data();
  if (!live || live.isActive !== true || !['admin','super_admin','관리자'].includes(live.role) ||
      (live.authUid || live.linkedUid) !== authUser.uid ||
      ![live.googleEmail, live.authEmail, live.email].includes(authUser.email)) {
    throw new Error(accountId + '의 서버 계정 연결 정보와 현재 Google 계정이 일치하지 않습니다. 사용자관리를 확인해 주세요.');
  }
}
async function verifyAnnualApprover(user: any, siteId: string): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== user?.authUid || !canManageMonthlyApproval(user, siteId)) {
    throw new Error('해당 사업장의 실제 총괄책임자 또는 본사 담당 최고관리자 계정으로 승인해 주세요.');
  }
  if (isMonthlyHeadOffice(siteId)) await verifyMonthlyNamedAdmin(user, 'admin');
  if (isSecondaryMembership(user)) await verifySecondaryMembership(db, user, auth.currentUser.uid);
}
const missingServerRecords = new Set<string>();
export function isMonthlyRecordLocalOnly(id: string): boolean { return missingServerRecords.has(id); }
function readLocalAnnualRecord(id: string): MonthlyChecklistAnnualRecord | undefined {
  try { return JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.RECORDS) || '{}')[id]; } catch { return undefined; }
}
const backupKey = (id: string) => 'sg_monthly_recovery_backup_' + id;
export function readMonthlyRecoveryBackup(id: string): MonthlyChecklistAnnualRecord | null {
  try { return JSON.parse(localStorage.getItem(backupKey(id)) || 'null'); } catch { return null; }
}
function preserveDivergentLocal(record: MonthlyChecklistAnnualRecord): boolean {
  const local = readLocalAnnualRecord(record.id);
  if (!local || (local.updatedAt === record.updatedAt && local.approvalStatus === record.approvalStatus)) return true;
  const lastConfirmed = annualRecordsMemoryCache.get(record.id)?.data;
  if (lastConfirmed && lastConfirmed.updatedAt === local.updatedAt && lastConfirmed.approvalStatus === local.approvalStatus && !missingServerRecords.has(record.id)) return true;
  if (!Object.values(local.monthlyData || {}).some(m => m.status !== 'unwritten') && local.approvalStatus === 'draft') return true;
  try {
    if (!readMonthlyRecoveryBackup(record.id)) localStorage.setItem(backupKey(record.id), JSON.stringify(local));
    else if (readMonthlyRecoveryBackup(record.id)?.updatedAt !== local.updatedAt) return false;
    return true;
  } catch { return false; }
}
function cacheConfirmedAnnual(record: MonthlyChecklistAnnualRecord): void {
  const safeToReplace = preserveDivergentLocal(record);
  missingServerRecords.delete(record.id);
  if (safeToReplace) saveAnnualRecordToLocal(record);
  else {
    annualRecordsMemoryCache.set(record.id, { data: record, timestamp: Date.now() });
    invalidateAdminAnnualRecordsCache(record.year);
  }
}
// A fresh, site-scoped read; no local-only record is treated as a completed inspection.
export async function fetchMonthlyFollowupSummary(siteId: string, year: number): Promise<MonthlyFollowupSummary> {
  if (!auth.currentUser || !siteId) throw new Error('로그인 또는 사업장 정보를 확인해 주세요.');
  const uid = auth.currentUser.uid;
  const [snap, templateSnap, start] = await Promise.all([
    runWithTimeout(getDocsFromServer(query(collection(db, COLLECTIONS.RECORDS), where('workplaceId','==',siteId))), 8000),
    runWithTimeout(getDocsFromServer(collection(db, COLLECTIONS.TEMPLATES)), 8000),
    fetchMonthlyManagementStart(siteId)
  ]);
  if (auth.currentUser?.uid !== uid) throw new Error('인증 계정이 변경되었습니다.');
  const records = snap.docs.map(d=>({...d.data(),id:d.id} as MonthlyChecklistAnnualRecord)).filter(r=>r.year===year && r.workplaceId===siteId);
  const templates = new Map(getAllDefaultTemplates().map(t=>[t.id,normalizeMonthlyChecklistTemplate(t)]));
  templateSnap.docs.forEach(d=>templates.set(d.id,normalizeMonthlyChecklistTemplate({...d.data(),id:d.id},templates.get(d.id))));
  const now = new Date();
  const kst = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit'}).formatToParts(now);
  const todayYear=Number(kst.find(p=>p.type==='year')?.value), todayMonth=Number(kst.find(p=>p.type==='month')?.value);
  return buildMonthlyFollowupSummary(siteId,year,records,[...templates.values()],start,todayYear,todayMonth,now.toISOString());
}

// Idempotent server-confirmed transfer. Separate from signing to preserve the signed original if followup fails.
export async function syncMonthlyFollowupActions(recordId:string, month:number, user:any):Promise<{created:number; existing:number; conflicts:number}> {
  const uid=auth.currentUser?.uid;
  if (!uid || uid!==user?.authUid || !Number.isInteger(month) || month<1 || month>12) throw new Error('Google 인증 또는 점검 월을 확인해 주세요.');
  const source=doc(db,COLLECTIONS.RECORDS,recordId);
  const initial=await getDocFromServer(source);
  if(!initial.exists()) throw new Error('서버 점검 대장이 없습니다.');
  const record={...initial.data(),id:initial.id} as MonthlyChecklistAnnualRecord;
  if (isMonthlyHeadOffice(record.workplaceId)) await verifyMonthlyNamedAdmin(user,'admin01');
  else if (user.role==='site') {
    if(monthlyChecklistSite(user)!==record.workplaceId) throw new Error('소속 사업장만 개선조치를 연결할 수 있습니다.');
    if(isSecondaryMembership(user)) await verifySecondaryMembership(db,user,uid);
  } else if (!['admin','super_admin'].includes(user.role)) throw new Error('개선조치 등록 권한이 없습니다.');
  const actions=buildMonthlyFollowupActions(record,month,user.id,new Date().toISOString());
  let created=0,existing=0,conflicts=0;
  // Small sequential transactions avoid Firestore access-limit failures and preserve existing action history.
  for(const action of actions) {
    const ref=doc(db,'improvement_actions',action.id);
    const result=await runTransaction(db,async tx=>{
      const [live,previous]=await Promise.all([tx.get(source),tx.get(ref)]);
      if(auth.currentUser?.uid!==uid || !live.exists()) throw new Error('점검 원본 또는 인증이 변경되었습니다.');
      const latest={...live.data(),id:live.id} as MonthlyChecklistAnnualRecord;
      const current=buildMonthlyFollowupActions(latest,month,user.id,action.createdAt).find(a=>a.id===action.id);
      if(!current || current.monthlySourceHash!==action.monthlySourceHash) throw new Error('점검 원본이 변경되었습니다. 다시 확인해 주세요.');
      if(previous.exists()) {
        const old=previous.data();
        return old.sourceType==='monthlyChecklist' && old.sourceInspectionId===action.sourceInspectionId && old.monthlySourceCell===action.monthlySourceCell && old.monthlySourceMonth===action.monthlySourceMonth && old.monthlySourceGrade===action.monthlySourceGrade && old.requirement===action.requirement && !old.isDeleted && !old.deletedAt ? 'existing' : 'conflict';
      }
      tx.set(ref,action);
      return 'created';
    });
    if(result==='created') {created++;cacheConfirmedMonthlyImprovement(action,resolveImprovementActionScope(user));}
    else if(result==='existing') existing++;
    else conflicts++;
  }
  return {created,existing,conflicts};
}

export async function fetchMonthlyPendingApprovals(year: number, workplaceId?: string): Promise<MonthlyChecklistAnnualRecord[]> {
  const base = collection(db, COLLECTIONS.RECORDS);
  // Query scope matches Firestore workplace permission; filter status locally to avoid a new composite index.
  const q = workplaceId ? query(base, where('workplaceId', '==', workplaceId)) : query(base, where('year', '==', year));
  const snap = await runWithTimeout(getDocsFromServer(q), 8000);
  return snap.docs.map(d => ({ ...d.data(), id: d.id } as MonthlyChecklistAnnualRecord))
    .filter(r => r.year === year && r.approvalStatus === 'pending_approval');
}
function recoveryDraft(local: MonthlyChecklistAnnualRecord, actor: string): MonthlyChecklistAnnualRecord {
  if (local.isLocked || local.approvalStatus === 'approved' || local.generalManagerAccountApproval || local.generalManagerApproval ||
      local.revisionNumber > 0 || (local.revisionHistory || []).length > 0) {
    throw new Error('과거 승인·개정 이력이 있는 기기 자료는 자동 복구할 수 없습니다. 원본을 보존하고 관리자에게 문의해 주세요.');
  }
  return { ...local, approvalStatus: 'draft', isLocked: false, submittedAt: null,
    submittedByUid: null, submittedByName: null, returnedAt: null, returnedByUid: null, returnReason: null,
    updatedAt: new Date().toISOString(), updatedByUid: actor };
}
// Explicit recovery only when the server document does not exist; never overwrite another user's data.
export async function recoverMonthlyRecord(record: MonthlyChecklistAnnualRecord, user: any): Promise<void> {
  if (!auth.currentUser || auth.currentUser.uid !== user?.authUid ||
      (user.role !== 'admin' && user.role !== 'super_admin' && monthlyChecklistSite(user) !== record.workplaceId)) throw new Error('복구 권한이 없습니다.');
  const local = readLocalAnnualRecord(record.id);
  if (!local || local.workplaceId !== record.workplaceId || local.id !== record.id ||
      local.templateId !== record.templateId || local.year !== record.year) throw new Error('복구할 기기 원본을 찾을 수 없습니다.');
  const restored = recoveryDraft(local, user.id);
  const ref = doc(db, COLLECTIONS.RECORDS, record.id);
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (snap.exists()) throw new Error('서버에 이미 대장이 존재합니다. 원본을 덮어쓰지 않았습니다.');
    tx.set(ref, restored);
  });
  missingServerRecords.delete(record.id);
  saveAnnualRecordToLocal(restored);
}
// ==========================================
// 3. 연간 점검 대장(MonthlyChecklistAnnualRecord) 서비스
// ==========================================

/**
 * @function fetchAnnualChecklistRecord
 * @description 사업장, 템플릿, 연도 기준 연간 대장 문서를 조회합니다. 없으면 1~12월 빈 레코드로 자동 생성합니다.
 * @param {string} workplaceId - 사업장 ID
 * @param {string} workplaceName - 사업장명
 * @param {MonthlyChecklistTemplate} template - 템플릿
 * @param {number} year - 연도 (예: 2026)
 * @param {string} userUid - 현재 사용자 UID
 * @returns {Promise<MonthlyChecklistAnnualRecord>} 연간 대장 문서
 */
export async function fetchAnnualChecklistRecord(
  workplaceId: string,
  workplaceName: string,
  template: MonthlyChecklistTemplate,
  year: number,
  userUid: string,
  forceRefresh: boolean = false
): Promise<MonthlyChecklistAnnualRecord> {
  const recordId = `${workplaceId}_${template.id}_${year}`;
  const ref = doc(db, COLLECTIONS.RECORDS, recordId);
  // A failed read is not proof of absence: do not create/overwrite records on permission or network errors.
  const snap = await runWithTimeout(getDocFromServer(ref), 8000);
  if (snap.exists()) {
    const record = { ...snap.data(), id: snap.id } as MonthlyChecklistAnnualRecord;
    cacheConfirmedAnnual(record);
    return record;
  }
  missingServerRecords.add(recordId);
  const local = readLocalAnnualRecord(recordId);
  if (local) { annualRecordsMemoryCache.set(recordId, { data: local, timestamp: Date.now() }); return local; }
  const monthlyData: Record<string, MonthlyInspectionData> = {};
  for (let month = 1; month <= 12; month++) monthlyData[String(month)] = {
    month, status: 'unwritten', results: {}, monthlySummaryRemarks: '', inspectorSignature: null,
    completedAt: null, completedByUid: null
  };
  const record: MonthlyChecklistAnnualRecord = {
    id: recordId, workplaceId, workplaceName, templateId: template.id, templateTitle: template.title,
    templateTypeCode: template.typeCode, year, monthlyData, approvalStatus: 'draft', submittedAt: null,
    submittedByUid: null, submittedByName: null, generalManagerApproval: null, returnedAt: null,
    returnedByUid: null, returnReason: null, revisionNumber: 0, isLocked: false, revisionHistory: [],
    createdAt: new Date().toISOString(), createdByUid: userUid, updatedAt: new Date().toISOString(), updatedByUid: userUid
  };
  saveAnnualRecordToLocal(record);
  return record;
}

/**
 * @function fetchAllAnnualRecordsForAdmin
 * @description 최고관리자 전 사업장 작성 현황 대시보드를 위한 전체 연간대장 조회 함수입니다.
 * @param {number} year - 대상 연도
 * @param {boolean} [forceRefresh=false] - 캐시 무시 강제 조회 여부
 * @returns {Promise<MonthlyChecklistAnnualRecord[]>} 전 사업장 연간대장 배열
 */
export async function fetchAllAnnualRecordsForAdmin(year: number, forceRefresh: boolean = false): Promise<MonthlyChecklistAnnualRecord[]> {
  logFunctionCall('monthlyChecklistService.fetchAllAnnualRecordsForAdmin', { year, forceRefresh });

  const colName = COLLECTIONS.RECORDS;
  const now = Date.now();

  // 1. 메모리 캐시 확인 (0-Read)
  const mem = adminAnnualRecordsMemoryCache.get(year);
  if (!forceRefresh && mem && (now - mem.timestamp < MONTHLY_CHECKLIST_TTL_MS)) {
    trackCacheHit(colName, mem.data.length, `monthlyChecklistService.fetchAllAnnualRecordsForAdmin.${year}.memory`);
    return mem.data;
  }

  // 2. LocalStorage 캐시 확인
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(`sg_monthly_admin_records_${year}_last_fetched`);
      const cachedStr = localStorage.getItem(LOCAL_STORAGE_KEYS.RECORDS);
      if (lastFetchedStr && cachedStr) {
        const lastFetched = parseInt(lastFetchedStr, 10);
        if (now - lastFetched < MONTHLY_CHECKLIST_TTL_MS) {
          const map: Record<string, MonthlyChecklistAnnualRecord> = JSON.parse(cachedStr);
          const filtered = Object.values(map).filter((r) => r.year === year);
          if (filtered.length > 0) {
            adminAnnualRecordsMemoryCache.set(year, { data: filtered, timestamp: lastFetched });
            trackCacheHit(colName, filtered.length, `monthlyChecklistService.fetchAllAnnualRecordsForAdmin.${year}.persistent`);
            return filtered;
          }
        }
      }
    } catch (e) {
      console.warn('Failed to parse cached admin records:', e);
    }
  }

  // 3. In-flight Promise 동시 요청 중복제거
  if (inFlightAdminAnnualRecordsMap.has(year)) {
    trackDedupedRequest(colName, `monthlyChecklistService.fetchAllAnnualRecordsForAdmin.${year}.inFlight`);
    return inFlightAdminAnnualRecordsMap.get(year)!;
  }

  const promise = (async () => {
    try {
      const q = query(collection(db, colName), where('year', '==', year));
      const querySnapshot = await runWithTimeout(getDocs(q), 8000);
      trackFirestoreRead(colName, querySnapshot.size, `monthlyChecklistService.fetchAllAnnualRecordsForAdmin.${year}.remote`);

      const records: MonthlyChecklistAnnualRecord[] = [];
      querySnapshot.forEach((docSnap) => {
        records.push(docSnap.data() as MonthlyChecklistAnnualRecord);
      });

      const fetchTime = Date.now();
      adminAnnualRecordsMemoryCache.set(year, { data: records, timestamp: fetchTime });

      // 로컬 스토리지 병합 갱신
      try {
        const cachedStr = localStorage.getItem(LOCAL_STORAGE_KEYS.RECORDS) || '{}';
        const map: Record<string, MonthlyChecklistAnnualRecord> = JSON.parse(cachedStr);
        records.forEach((r) => {
          if (preserveDivergentLocal(r)) map[r.id] = r;
          annualRecordsMemoryCache.set(r.id, { data: r, timestamp: fetchTime });
        });
        localStorage.setItem(LOCAL_STORAGE_KEYS.RECORDS, JSON.stringify(map));
        localStorage.setItem(`sg_monthly_admin_records_${year}_last_fetched`, String(fetchTime));
      } catch (quotaErr) {
        console.warn('Could not update local storage for admin records:', quotaErr);
      }

      logEvent('FIREBASE', `Fetched ${records.length} annual records for admin overview.`);
      return records;
    } catch (error) {
      console.warn('Failed to query all annual records from Firestore, resorting to local storage:', error);
    } finally {
      inFlightAdminAnnualRecordsMap.delete(year);
    }

    // 로컬 캐시 백업
    const cachedStr = localStorage.getItem(LOCAL_STORAGE_KEYS.RECORDS);
    if (cachedStr) {
      try {
        const map: Record<string, MonthlyChecklistAnnualRecord> = JSON.parse(cachedStr);
        const filtered = Object.values(map).filter((r) => r.year === year);
        adminAnnualRecordsMemoryCache.set(year, { data: filtered, timestamp: Date.now() });
        return filtered;
      } catch (e) {
        console.error('Failed to parse local annual records:', e);
      }
    }

    return [];
  })();

  inFlightAdminAnnualRecordsMap.set(year, promise);
  return promise;
}

/**
 * @function saveAnnualRecordToLocal
 * @description 연간 대장을 로컬 스토리지와 인메모리 캐시에 영속화합니다.
 */
function saveAnnualRecordToLocal(record: MonthlyChecklistAnnualRecord): void {
  const now = Date.now();
  annualRecordsMemoryCache.set(record.id, { data: record, timestamp: now });
  invalidateAdminAnnualRecordsCache(record.year);
  try {
    const map = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.RECORDS) || '{}');
    map[record.id] = record;
    localStorage.setItem(LOCAL_STORAGE_KEYS.RECORDS, JSON.stringify(map));
    localStorage.setItem(`sg_monthly_record_${record.id}_last_fetched`, String(now));
  } catch (e) {
    console.error('Failed to save annual record in local storage:', e);
  }
}

/**
 * @function updateMonthlyInspectionInAnnualRecord
 * @description 특정 월(1~12월)의 점검 데이터(○, △, X 평가, 서명, 비고)를 연간 대장에 업데이트합니다.
 * @param {string} recordId - 연간 대장 ID
 * @param {number} month - 대상 월 (1~12)
 * @param {MonthlyInspectionData} monthData - 해당 월 신규 점검 데이터
 * @param {string} userUid - 작성자 UID
 * @returns {Promise<void>}
 */
export async function updateMonthlyInspectionInAnnualRecord(
  recordId: string,
  month: number,
  monthData: MonthlyInspectionData,
  userUid: string
): Promise<void> {
  if (!auth.currentUser) throw new Error('로그인 후 저장해 주세요.');
  const ref = doc(db, COLLECTIONS.RECORDS, recordId);
  const local = annualRecordsMemoryCache.get(recordId)?.data || readLocalAnnualRecord(recordId);
  const record = await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const live = snap.exists() ? ({ ...snap.data(), id: snap.id } as MonthlyChecklistAnnualRecord) : null;
    if (!live && (!local || Object.values(local.monthlyData || {}).some(m => m.status !== 'unwritten'))) {
      throw new Error('기기에만 남은 기존 점검자료가 있습니다. 먼저 서버 복구 기능으로 원본을 복구해 주세요.');
    }
    const base = live || recoveryDraft(local!, userUid);
    const workplace = await tx.get(doc(db, 'workplaces', base.workplaceId));
    if (isMonthOutsideManagement(base, month, resolveManagementStart(workplace.data()))) throw new Error('관리 시작 전 월에는 점검을 작성할 수 없습니다.');
    if (base.isLocked || !['draft', 'returned'].includes(base.approvalStatus)) throw new Error('상신 또는 승인된 대장은 수정할 수 없습니다.');
    const next = { ...base, monthlyData: { ...base.monthlyData, [String(month)]: monthData }, updatedAt: new Date().toISOString(), updatedByUid: userUid };
    if (live) tx.update(ref, { [`monthlyData.${month}`]: monthData, updatedAt: next.updatedAt, updatedByUid: userUid });
    else tx.set(ref, next);
    return next;
  });
  cacheConfirmedAnnual(record);
}

/**
 * @function submitAnnualRecordForApproval
 * @description 12개월 점검 완료 후 결재 상신을 처리합니다.
 * @param {string} recordId - 연간 대장 ID
 * @param {string} userUid - 상신자 UID
 * @param {string} userName - 상신자 성명
 * @returns {Promise<void>}
 */
export async function submitAnnualRecordForApproval(
  recordId: string,
  userUid: string,
  userName: string,
  user?: any
): Promise<void> {
  if (!auth.currentUser) throw new Error('로그인 후 상신해 주세요.');
  const ref = doc(db, COLLECTIONS.RECORDS, recordId);
  const initial = await getDocFromServer(ref);
  if (!initial.exists()) throw new Error('서버에 점검표가 없습니다. 기기 자료 복구 후 다시 상신해 주세요.');
  const siteId = initial.data().workplaceId;
  const isHQ = isMonthlyHeadOffice(siteId);
  if (isHQ) await verifyMonthlyNamedAdmin(user, 'admin01');
  const actorAuthUid = auth.currentUser.uid;
  // Persist the scope as explicit non-inspection markers in a draft-only transaction.
  // V4 allows draft monthlyData edits and a separate submission transition.
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('서버 대장이 없습니다.');
    const live = { ...snap.data(), id: snap.id } as MonthlyChecklistAnnualRecord;
    if (live.workplaceId !== siteId || live.isLocked || !['draft','returned'].includes(live.approvalStatus) || auth.currentUser?.uid !== actorAuthUid) throw new Error('상신 대상 또는 인증 계정이 변경되었습니다.');
    const wp = await tx.get(doc(db, 'workplaces', siteId));
    const start = resolveManagementStart(wp.data());
    const prepared = prepareManagementPeriod(live, start);
    const validation = validateAnnualRecordForApproval(prepared, start);
    if (!validation.isValid) throw new Error(validation.errors.join('\n'));
    if (!sameApprovalRecordValue(live.monthlyData, prepared.monthlyData)) {
      tx.update(ref, { monthlyData: prepared.monthlyData, updatedAt: new Date().toISOString(), updatedByUid: isHQ ? 'admin01' : userUid });
    }
  });
  const next = await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('서버에 점검표가 없습니다. 기기 자료 복구 후 다시 상신해 주세요.');
    const record = { ...snap.data(), id: snap.id } as MonthlyChecklistAnnualRecord;
    if (record.workplaceId !== siteId || auth.currentUser?.uid !== actorAuthUid) throw new Error('계정 또는 대장 정보가 변경되었습니다. 다시 확인해 주세요.');
    if (record.isLocked || !['draft', 'returned'].includes(record.approvalStatus)) throw new Error('현재 상신 가능한 상태가 아닙니다.');
    const wp = await tx.get(doc(db, 'workplaces', siteId));
    const start = resolveManagementStart(wp.data());
    const prepared = prepareManagementPeriod(record, start);
    if (!sameApprovalRecordValue(prepared.monthlyData, record.monthlyData)) throw new Error('관리 시작 연월 또는 점검 자료가 변경되었습니다. 다시 상신해 주세요.');
    const validation = validateAnnualRecordForApproval(record, start);
    if (!validation.isValid) throw new Error(validation.errors.join('\n'));
    const payload = { approvalStatus: 'pending_approval' as const, submittedAt: new Date().toISOString(),
      submittedByUid: isHQ ? 'admin01' : userUid, submittedByName: isHQ ? (user.name || user.displayName || 'admin01') : userName,
      ...(isHQ ? { submittedByAuthUid: actorAuthUid } : {}), updatedAt: new Date().toISOString(), updatedByUid: isHQ ? 'admin01' : userUid };
    tx.update(ref, payload);
    return { ...record, ...payload };
  });
  cacheConfirmedAnnual(next);
}

/**
 * @function approveAnnualRecordByGeneralManager
 * @description 안전보건총괄책임자가 결재를 최종 승인하고 문서를 잠금(Lock) 처리합니다.
 * @param {string} recordId - 연간 대장 ID
 * @param {object} approverInfo - 결재자 정보 (UID, 성명, 직책, 서명, 승인의견)
 * @returns {Promise<void>}
 */
export async function approveAnnualRecordByGeneralManager(
  recordId: string,
  approverInfo: {
    approverUid: string;
    approverName: string;
    approverPosition: string;
    signatureDataUrl: string;
    approvalComment?: string;
  }
): Promise<void> {
  throw new Error('기존 서명 방식은 지원하지 않습니다. 로그인 계정 전자승인을 이용해 주세요.');
}

/**
 * @function returnAnnualRecord
 * @description 안전보건총괄책임자가 보완 필요 항목으로 대장을 반려합니다.
 * @param {string} recordId - 연간 대장 ID
 * @param {string} returnerUid - 반려자 UID
 * @param {string} reason - 반려 사유
 * @returns {Promise<void>}
 */
export async function returnAnnualRecord(recordId: string, returnerUid: string, reason: string, user?: any): Promise<void> {
  const ref = doc(db, COLLECTIONS.RECORDS, recordId);
  const snap = await getDocFromServer(ref);
  if (!snap.exists()) throw new Error('서버 대장이 없습니다.');
  await verifyAnnualApprover(user, snap.data().workplaceId);
  if (!reason.trim()) throw new Error('반려 사유를 입력해 주세요.');
  const next = await runTransaction(db, async tx => {
    const fresh = await tx.get(ref);
    const live = fresh.data() as MonthlyChecklistAnnualRecord | undefined;
    if (!live || live.approvalStatus !== 'pending_approval' || live.isLocked || live.workplaceId !== snap.data().workplaceId) throw new Error('반려 가능한 상태가 아닙니다.');
    const payload = { approvalStatus: 'returned' as const, returnedAt: new Date().toISOString(), returnedByUid: returnerUid,
      returnReason: reason.trim(), updatedAt: new Date().toISOString(), updatedByUid: returnerUid };
    tx.update(ref, payload);
    return { ...live, ...payload };
  });
  cacheConfirmedAnnual(next);
}

/**
 * @function requestAnnualRecordRevision
 * @description 승인 및 잠금 완료된 대장에 대해 사유 기재 후 개정 스냅샷을 생성하고 수정 가능한 잠금 해제 상태로 변경합니다.
 * @param {string} recordId - 연간 대장 ID
 * @param {string} userUid - 개정자 UID
 * @param {string} userName - 개정자 성명
 * @param {string} revisionReason - 개정 사유
 * @returns {Promise<void>}
 */
export async function requestAnnualRecordRevision(
  recordId: string,
  userUid: string,
  userName: string,
  revisionReason: string
): Promise<void> {
  const ref = doc(db, COLLECTIONS.RECORDS, recordId);
  const next = await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const live = snap.data() as MonthlyChecklistAnnualRecord | undefined;
    if (!live || !live.isLocked || live.approvalStatus !== 'approved' || !revisionReason.trim()) throw new Error('개정 가능한 승인 대장이 아닙니다.');
    const revisionNumber = (live.revisionNumber || 0) + 1;
    const entry = { revisionNumber, reason: revisionReason, snapshotAt: new Date().toISOString(), snapshotByUid: userUid,
      snapshotByName: userName, dataSnapshot: live.monthlyData,
      approvalSnapshot: { account: live.generalManagerAccountApproval || null, legacy: live.generalManagerApproval || null } };
    const payload = { revisionNumber, isLocked: false, approvalStatus: 'draft' as const, revisionHistory: [...(live.revisionHistory || []), entry],
      generalManagerAccountApproval: null, generalManagerApproval: null, updatedAt: new Date().toISOString(), updatedByUid: userUid };
    tx.update(ref, payload);
    return { ...live, ...payload };
  });
  cacheConfirmedAnnual(next);
}

/**
 * @function recordMonthlyChecklistAuditLog
 * @description 월별 점검표 전자확인 및 연간대장 결재 변경 시 감사이력(Audit Log)을 Firestore에 기록합니다.
 */
export async function recordMonthlyChecklistAuditLog(logData: {
  action: string;
  workplaceId: string;
  templateId: string;
  year: number;
  month?: number;
  recordVersion?: number;
  signerAccountId: string;
  signerName: string;
  signerRole: string;
  signedRecordHash: string;
  verificationCode: string;
  performedAt: string;
}): Promise<void> {
  logFunctionCall('monthlyChecklistService.recordMonthlyChecklistAuditLog', { action: logData.action });
  try {
    const docRef = collection(db, COLLECTIONS.AUDIT_LOGS);
    await runWithTimeout(addDoc(docRef, logData), 3000);
    logEvent('AUDIT', `Recorded audit log: ${logData.action}`);
  } catch (error) {
    console.warn('Could not record audit log to Firestore:', error);
  }
}

/**
 * @function approveMonthlyInspectionWithAccount
 * @description 현재 로그인 계정 정보 및 SHA-256 해시 기반으로 월별 점검표 전자확인 승인을 완료합니다.
 */
export async function approveMonthlyInspectionWithAccount(params: {
  recordId: string;
  month: number;
  monthData: MonthlyInspectionData;
  user: any;
  inspectionDate?: string;
}): Promise<InspectorAccountApproval> {
  logFunctionCall('monthlyChecklistService.approveMonthlyInspectionWithAccount', {
    recordId: params.recordId,
    month: params.month,
    userId: params.user?.id,
  });

  if (!params.user) {
    throw new Error('로그인 계정을 확인할 수 없습니다. 다시 로그인한 후 진행해 주세요.');
  }
  if (missingMonthlyDefectRemarks(params.monthData)) throw new Error('△ 또는 X 항목의 실제 지적사항을 입력해 주세요.');

  const signerName = normalizeConfigText(params.user.name || params.user.userName);
  if (!signerName) {
    throw new Error('로그인 계정에 성명이 등록되어 있지 않습니다. 사용자관리에서 성명을 확인해 주세요.');
  }

  const signerPosition = normalizeConfigText(params.user.position || params.user.role || '안전점검자');
  const signerAccountId = normalizeConfigText(params.user.accountId || params.user.id || params.user.email || 'user');
  const signerAuthUid = auth.currentUser?.uid || null;
  if (!signerAuthUid || signerAuthUid !== params.user.authUid) throw new Error('Google 인증 계정 확인 후 저장해 주세요.');
  const sourceRecord = annualRecordsMemoryCache.get(params.recordId)?.data || readLocalAnnualRecord(params.recordId);
  if (!sourceRecord) throw new Error('점검 대상 대장을 확인할 수 없습니다.');
  const workplaceId = sourceRecord.workplaceId;
  const signerRole = normalizeConfigText(params.user.role || 'inspector');

  const currentVersion = Number(params.monthData.recordVersion) || 1;
  const inspectionDateStr = params.inspectionDate || params.monthData.inspectionDate || new Date().toISOString().split('T')[0];

  // SHA-256 해시 대상 정규화 페이로드 생성
  const payload = buildMonthlyChecklistHashPayload({
    workplaceId,
    templateId: sourceRecord.templateId,
    workplaceConfigVersion: params.monthData.configVersion || 1,
    year: sourceRecord.year,
    month: params.month,
    inspectionDate: inspectionDateStr,
    assetSnapshots: params.monthData.assetSnapshots,
    criteriaSnapshots: params.monthData.criteriaSnapshots,
    results: params.monthData.results,
    monthlyRemarks: params.monthData.monthlySummaryRemarks,
    recordVersion: currentVersion,
  });

  const signedRecordHash = await createSha256Hash(payload);
  const verificationCode = createVerificationCode(signedRecordHash);

  const approval: InspectorAccountApproval = {
    approvalType: 'authenticatedAccount',
    status: 'approved',
    signerAccountId,
    signerAuthUid,
    signerName,
    signerPosition,
    signerRole,
    workplaceId,
    approvedAt: new Date().toISOString(),
    recordVersion: currentVersion,
    signedRecordHash,
    verificationCode,
    confirmationTextVersion: 'MONTHLY_CHECKLIST_CONFIRMATION_V1',
  };

  const updatedMonthData: MonthlyInspectionData = {
    ...params.monthData,
    month: params.month,
    status: 'completed',
    inspectionDate: inspectionDateStr,
    inspectorApproval: approval,
    completedAt: new Date().toISOString(),
    completedByUid: signerAccountId,
    isLocked: true,
  };

  await updateMonthlyInspectionInAnnualRecord(params.recordId, params.month, updatedMonthData, signerAccountId);

  // 감사이력 무소음 기록
  await recordMonthlyChecklistAuditLog({
    action: 'monthlyChecklistAccountApproved',
    workplaceId,
    templateId: sourceRecord.templateId,
    year: sourceRecord.year,
    month: params.month,
    recordVersion: currentVersion,
    signerAccountId,
    signerName,
    signerRole,
    signedRecordHash,
    verificationCode,
    performedAt: new Date().toISOString(),
  });

  logEvent('APPROVAL', `Monthly checklist ${params.month}m account approved (${signerName}). Verification code: ${verificationCode}`);
  return approval;
}

/**
 * @function approveAnnualRecordByGeneralManagerAccount
 * @description 로그인한 안전보건총괄책임자 계정 정보로 연간 대장 전자승인을 완료하고 문서를 잠금(Lock) 처리합니다.
 */
/** Compare Firestore document values independently of map-field enumeration order.
 * Arrays remain ordered; SDK value types (Timestamp, GeoPoint, Bytes) use their own equality.
 * Unknown class instances fail closed rather than weakening the approval guard.
 */
function sameApprovalRecordValue(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((value, index) => sameApprovalRecordValue(value, b[index]));
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (typeof a.isEqual === 'function') return a.isEqual(b);
  if (a instanceof Date) return a.getTime() === b.getTime();
  if (Object.getPrototypeOf(a) !== Object.prototype && Object.getPrototypeOf(a) !== null) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && sameApprovalRecordValue(a[key], b[key]));
}

export async function approveAnnualRecordByGeneralManagerAccount(
  recordId: string,
  approverUser: any,
  approvalComment?: string
): Promise<GeneralManagerAccountApproval> {
  logFunctionCall('monthlyChecklistService.approveAnnualRecordByGeneralManagerAccount', { recordId, approverId: approverUser?.id });

  if (!approverUser) {
    throw new Error('로그인 계정을 확인할 수 없습니다. 다시 로그인한 후 진행해 주세요.');
  }

  const approverName = normalizeConfigText(approverUser.name || approverUser.userName);
  if (!approverName) {
    throw new Error('로그인 계정에 성명이 등록되어 있지 않습니다. 사용자관리에서 성명을 확인해 주세요.');
  }

  const approverPosition = approverUser.role === 'admin' || approverUser.role === 'super_admin' ? '최고관리자(본사)' : '안전보건총괄책임자';
  const approverAccountId = normalizeConfigText(approverUser.id || approverUser.accountId || '');
  const approverAuthUid = auth.currentUser?.uid || null;

  const ref = doc(db, COLLECTIONS.RECORDS, recordId);
  const snap = await getDocFromServer(ref);
  if (!snap.exists()) throw new Error('서버에 상신된 연간 대장이 없습니다.');
  const record = snap.data() as MonthlyChecklistAnnualRecord;
  await verifyAnnualApprover(approverUser, record.workplaceId);
  if (isMonthlyHeadOffice(record.workplaceId) &&
      (record.submittedByUid !== 'admin01' || !record.submittedByAuthUid || record.submittedByAuthUid === approverAuthUid)) {
    throw new Error('본사 대장은 admin01의 인증된 상신이 필요합니다. 기존 상신 기록은 반려 후 admin01이 다시 상신해 주세요.');
  }
  if (record.approvalStatus !== 'pending_approval' || record.isLocked) throw new Error('결재 대기 상태의 대장만 승인할 수 있습니다.');
  const validation = validateAnnualRecordForApproval(record);
  if (!validation.isValid) throw new Error(validation.errors.join('\n'));

  const monthlySnapshots = Object.keys(record.monthlyData || {}).map((mKey) => {
    const mData = record!.monthlyData[mKey];
    return {
      month: Number(mKey),
      recordVersion: mData?.inspectorApproval?.recordVersion || mData?.recordVersion || 1,
      signedRecordHash: mData?.inspectorApproval?.signedRecordHash || '',
      verificationCode: mData?.inspectorApproval?.verificationCode || '',
      status: mData?.status || '',
      managementPeriodExcludedFrom: mData?.managementPeriodExcludedFrom,
    };
  });

  const annualPayload = buildAnnualChecklistHashPayload({
    workplaceId: record.workplaceId,
    templateId: record.templateId,
    year: record.year,
    monthlySnapshots,
    revisionNumber: record.revisionNumber || 0,
  });

  const annualRecordHash = await createSha256Hash(annualPayload);
  const verificationCode = createVerificationCode(annualRecordHash);

  const approval: GeneralManagerAccountApproval = {
    approvalType: 'authenticatedAccount',
    status: 'approved',
    approverAccountId,
    approverAuthUid,
    approverName,
    approverPosition,
    approverRole: approverUser.role === 'admin' || approverUser.role === 'super_admin' ? 'headOfficeAdministrator' : 'safetyHealthGeneralManager',
    approvedAt: new Date().toISOString(),
    annualRevisionNumber: record.revisionNumber || 0,
    annualRecordHash,
    verificationCode,
    confirmationTextVersion: 'ANNUAL_CHECKLIST_APPROVAL_V1',
    approvalComment: approvalComment || '승인합니다.',
  };

  const updatePayload = {
    approvalStatus: 'approved' as const,
    generalManagerAccountApproval: approval,
    isLocked: true,
    returnedAt: null,
    returnReason: null,
    updatedAt: new Date().toISOString(),
    updatedByUid: approverAccountId,
  };

  const auditRef = doc(collection(db, COLLECTIONS.AUDIT_LOGS));
  await runTransaction(db, async tx => {
    const fresh = await tx.get(ref);
    const live = fresh.data() as MonthlyChecklistAnnualRecord | undefined;
    if (!live || live.approvalStatus !== 'pending_approval' || live.isLocked) {
      throw new Error('대장의 결재 상태가 변경되었습니다. 서버 새로고침 후 확인해 주세요.');
    }
    if (auth.currentUser?.uid !== approverAuthUid) throw new Error('로그인 인증 계정이 변경되었습니다. 다시 로그인해 주세요.');
    if (!sameApprovalRecordValue(live, record)) {
      throw new Error('서버 대장의 실제 내용 또는 상신 정보가 변경되었습니다. 서버 새로고침 후 내용을 확인하고 다시 승인해 주세요.');
    }
    tx.update(ref, updatePayload);
    tx.set(auditRef, {
    action: 'annualChecklistAccountApproved',
    workplaceId: record.workplaceId,
    templateId: record.templateId,
    year: record.year,
    signerAccountId: approverAccountId,
    signerName: approverName,
    signerRole: approval.approverRole,
    signedRecordHash: annualRecordHash,
    verificationCode,
    performedAt: new Date().toISOString(),

    });
  });
  cacheConfirmedAnnual({ ...record, ...updatePayload });

  return approval;
}
