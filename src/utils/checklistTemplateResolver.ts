/**
 * @file checklistTemplateResolver.ts
 * @description 분기 및 업종에 특화된 안전보건 점검 문항 템플릿을 Cloud Firestore(question_set_versions, checklist_templates)
 *              및 로컬 캐시(IndexedDB, localStorage)를 활용하여 엄격한 분기 격리 및 우선순위에 따라 정밀 해결(Resolve)하는 공통 모듈입니다.
 * 
 * [우선순위 원칙]
 * 1순위: question_set_versions (status === 'active' && quarter === 요청 && industry === 요청)
 * 2순위: checklist_templates (quarter === 요청 && industry === 요청) -> Firestore 원격, IndexedDB 로컬 캐시, localStorage
 * 3순위: question_set_versions (status === 'active' && quarter === 요청 && industry 비어있음 - 분기 전사 공통)
 * 4순위: question_set_versions (status === 'active' && industry === 요청 && quarter 비어있음 - 업종 공통)
 * 5순위: question_set_versions (status === 'active' && quarter 비어있음 && industry 비어있음 - 진짜 global)
 * 6순위: 적용 가능한 평가표 없음 (source: 'none') - 타 분기 자동 fallback 절대 금지!
 */

import { Firestore, doc, getDoc } from 'firebase/firestore';
import { ChecklistItem } from '../types';
import { 
  syncQuestionSetVersionsFromRemote, 
  getSavedQuestionSetVersions, 
  resolveActiveQuestionSetVersion,
  mapQuestionDefinitionToChecklistItem,
  invalidateQuestionSetVersionsCache
} from './questionVersionService';
import { getInitialChecklist } from '../data/initialChecklist';
import { normalizeChecklistOrder } from './checklistSyncHelper';
import { runWithTimeout } from './firebase';
import { formatQuarterToDisplay } from '../config';
import { logFunctionCall, logEvent } from './logger';
import { 
  getChecklistTemplateFromIndexedDB, 
  saveChecklistTemplateToIndexedDB 
} from './checklistTemplateStorage';

export type ChecklistTemplateSource =
  | "scoped_question_version"
  | "quarter_industry_firestore"
  | "quarter_industry_local"
  | "industry_fallback"
  | "initial_default"
  | "none";

export type ResolvedChecklistTemplate = {
  items: ChecklistItem[];
  source: ChecklistTemplateSource;

  quarter: string;
  industry: string;

  templateId?: string;
  templateName: string;
  versionNumber?: number;
  templateScope?: 'global' | 'industry' | 'site' | 'custom';
  hasDraftOnly?: boolean;
  itemCount: number;

  useOfficerBonus: boolean;
  useDisasterDeduction: boolean;
};

/**
 * 한글, 특수문자, 공백이 포함된 체크리스트 타이틀을 Firestore 문서 ID로 사용할 수 있도록 안전하게 가공합니다.
 */
export function encodeToSafeId(str: string): string {
  return str
    .trim()
    .replace(/[\/\\\.?#\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * 개발/운영 환경에서 문항표 resolve 결과를 console.table 규격으로 출력하고,
 * 타 분기 오염 여부를 엄격 검증합니다.
 */
function outputDebugAndVerify(
  requestedQuarter: string, 
  requestedIndustry: string, 
  result: ResolvedChecklistTemplate
): void {
  // 요구사항 16: console.table 규격 디버그 출력
  console.table({
    requestedQuarter,
    requestedIndustry,
    source: result.source,
    resolvedQuarter: result.quarter,
    resolvedIndustry: result.industry,
    templateId: result.templateId || '-',
    templateName: result.templateName,
    itemCount: result.itemCount
  });

  // resolvedQuarter가 요청 quarter와 다르면 운영 신규점검에서는 오류로 차단
  if (result.source !== 'none' && result.source !== 'initial_default' && result.quarter && requestedQuarter) {
    if (result.quarter !== requestedQuarter) {
      console.error(`[TEMPLATE_RESOLUTION_CRITICAL_ERROR] 분기 불일치 감지! 요청: ${requestedQuarter}, 해결됨: ${result.quarter}`);
      throw new Error(`[TEMPLATE_RESOLUTION_ERROR] 분기 불일치 오류: 요청 분기(${requestedQuarter})와 일치하지 않는 타 분기(${result.quarter}) 평가표가 선택되었습니다.`);
    }
  }
}

/**
 * @function resolveChecklistTemplate
 * @description 지정된 분기와 업종에 대해 알맞은 점검표 템플릿을 운영 엄격 우선순위에 따라 조회하고 정규화하여 반환합니다.
 *              타 분기의 active 버전으로 자동 fallback되는 현상을 절대 방지합니다.
 * 
 * @param {Object} params
 * @param {Firestore} params.db - Firestore 인스턴스
 * @param {string} params.quarter - 분기 코드 (예: "2026-Q4")
 * @param {string} params.industry - 업종명 (예: "레미콘")
 * @param {boolean} [params.forceRefresh=false] - 캐시를 무시하고 원격 Firestore 강제 재동기화 여부
 * @param {boolean} [params.allowInitialFallback=false] - 평가표 미존재 시 8문항 initial fallback 허용 여부 (개발/비상 플래그)
 * @returns {Promise<ResolvedChecklistTemplate>} 해결된 템플릿 결과 객체
 */
export async function resolveChecklistTemplate({
  db,
  quarter,
  industry,
  forceRefresh = false,
  allowInitialFallback = false
}: {
  db: Firestore;
  quarter: string;
  industry: string;
  forceRefresh?: boolean;
  allowInitialFallback?: boolean;
}): Promise<ResolvedChecklistTemplate> {
  const requestedQuarter = (quarter || '').trim();
  const requestedIndustry = (industry || '').trim();
  const safeId = encodeToSafeId(`${requestedQuarter}_${requestedIndustry}`);
  const TEMPLATE_LOOKUP_TIMEOUT_MS = 8000;

  logFunctionCall('resolveChecklistTemplate', { requestedQuarter, requestedIndustry, forceRefresh, allowInitialFallback });

  if (forceRefresh) {
    invalidateQuestionSetVersionsCache();
  }

  // 0. question_set_versions 목록 동기화
  let allVersions: any[] = [];
  try {
    allVersions = await syncQuestionSetVersionsFromRemote(db, forceRefresh);
  } catch (verErr) {
    console.warn('Failed to sync question set versions from remote, using local cache:', verErr);
    allVersions = getSavedQuestionSetVersions();
  }

  // =========================================================================
  // 1순위: question_set_versions 정밀 일치
  //       (status === 'active' && quarter === 요청 quarter && industry === 요청 industry)
  // =========================================================================
  const exactVersionMatch = resolveActiveQuestionSetVersion({
    quarter: requestedQuarter,
    industry: requestedIndustry,
    versions: allVersions,
    allowSystemDefault: false,
    strictQuarterMatch: true,
    exactMatchOnly: true
  });

  if (exactVersionMatch && Array.isArray(exactVersionMatch.questions) && exactVersionMatch.questions.length > 0) {
    const activeQuestions = exactVersionMatch.questions
      .filter(q => q.isActive)
      .map(mapQuestionDefinitionToChecklistItem);

    if (activeQuestions.length > 0) {
      const items = normalizeChecklistOrder(activeQuestions);
      const result: ResolvedChecklistTemplate = {
        items,
        source: 'scoped_question_version',
        quarter: requestedQuarter,
        industry: requestedIndustry,
        templateId: exactVersionMatch.id,
        templateName: exactVersionMatch.versionName,
        versionNumber: exactVersionMatch.version,
        templateScope: 'industry',
        itemCount: items.length,
        useOfficerBonus: true,
        useDisasterDeduction: true
      };
      outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
      return result;
    }
  }

  // =========================================================================
  // 2순위: Firestore checklist_templates 정밀 일치
  //       (quarter === 요청 quarter && industry === 요청 industry)
  //       예: 2026-Q4 / 레미콘 -> checklist_templates/2026-Q4_레미콘 (143문항)
  //       (1) Firestore 원격 조회 -> (2) IndexedDB 캐시 조회 -> (3) localStorage 캐시 조회
  // =========================================================================

  // 2-1. Firestore 원격 checklist_templates/{safeId} 조회
  try {
    const docRef = doc(db, 'checklist_templates', safeId);
    const docSnap = await runWithTimeout(getDoc(docRef), TEMPLATE_LOOKUP_TIMEOUT_MS);

    if (docSnap.exists()) {
      const data = docSnap.data();
      if (data && Array.isArray(data.items) && data.items.length > 0) {
        logEvent('TEMPLATE_RESOLVE', `Successfully loaded exact quarter-industry template from Firestore: ${safeId}`);
        const items = normalizeChecklistOrder(data.items as ChecklistItem[]);

        // IndexedDB 로컬 캐시에 비동기 안전 보존 (오프라인 가속화)
        saveChecklistTemplateToIndexedDB({
          key: `${requestedQuarter}_${requestedIndustry}`,
          safeId,
          quarter: requestedQuarter,
          industry: requestedIndustry,
          items,
          useOfficerBonus: data.useOfficerBonus !== false,
          useDisasterDeduction: data.useDisasterDeduction !== false,
          itemCount: items.length,
          updatedAt: data.updatedAt || new Date().toISOString()
        }).catch(() => {});

        const result: ResolvedChecklistTemplate = {
          items,
          source: 'quarter_industry_firestore',
          quarter: requestedQuarter,
          industry: requestedIndustry,
          templateId: safeId,
          templateName: data.templateName || `${formatQuarterToDisplay(requestedQuarter)} ${requestedIndustry} 점검표`,
          versionNumber: 1,
          itemCount: items.length,
          useOfficerBonus: data.useOfficerBonus !== false,
          useDisasterDeduction: data.useDisasterDeduction !== false
        };
        outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
        return result;
      }
    }
  } catch (error: any) {
    const errStr = String(error.message || error).toLowerCase();
    const isNetworkOrTimeout = errStr.includes('timeout') || errStr.includes('unavailable') || errStr.includes('offline') || errStr.includes('deadline-exceeded');
    if (isNetworkOrTimeout) {
      logEvent('TEMPLATE_RESOLVE_FAIL', `Network/timeout error during Firestore lookup: ${errStr}`);
      // 네트워크 오류 시 즉시 중단하지 않고 로컬 IndexedDB 캐시 검사 진행
    }
    console.warn('Firestore checklist_templates lookup failed, proceeding to local cache:', error);
  }

  // 2-2. IndexedDB 대용량 분기·업종 로컬 캐시 조회
  try {
    const idbTemplate = await getChecklistTemplateFromIndexedDB(requestedQuarter, requestedIndustry);
    if (idbTemplate && Array.isArray(idbTemplate.items) && idbTemplate.items.length > 0) {
      // IndexedDB 항목이 요청 분기와 일치하는지 정밀 검증
      if (!idbTemplate.quarter || idbTemplate.quarter === requestedQuarter) {
        logEvent('TEMPLATE_RESOLVE', `Loaded template from IndexedDB cache: ${requestedQuarter}_${requestedIndustry}`);
        const items = normalizeChecklistOrder(idbTemplate.items);
        const result: ResolvedChecklistTemplate = {
          items,
          source: 'quarter_industry_local',
          quarter: requestedQuarter,
          industry: requestedIndustry,
          templateId: safeId,
          templateName: (idbTemplate as any).templateName || `${formatQuarterToDisplay(requestedQuarter)} ${requestedIndustry} 점검표`,
          versionNumber: 1,
          itemCount: items.length,
          useOfficerBonus: idbTemplate.useOfficerBonus !== false,
          useDisasterDeduction: idbTemplate.useDisasterDeduction !== false
        };
        outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
        return result;
      }
    }
  } catch (idbErr) {
    console.warn('IndexedDB template lookup warning, continuing:', idbErr);
  }

  // 2-3. localStorage 레거시 분기·업종 캐시 조회
  const localKeys = [
    `safety_guardians_checklist_templates_${requestedQuarter}_${requestedIndustry}`,
    `safety_guardians_checklist_templates_${encodeToSafeId(requestedQuarter + '_' + requestedIndustry)}`,
    `safety_guardians_checklist_template_${encodeToSafeId(requestedQuarter + '_' + requestedIndustry)}`,
  ];
  for (const key of localKeys) {
    const stored = localStorage.getItem(key);
    if (stored) {
      try {
        const customItems = JSON.parse(stored) as ChecklistItem[];
        if (customItems && customItems.length > 0) {
          logEvent('TEMPLATE_RESOLVE', `Found exact quarter-industry local cache template for key [${key}]`);
          const items = normalizeChecklistOrder(customItems);
          const lBonus = localStorage.getItem(`${key}_useOfficerBonus`);
          const lDeduct = localStorage.getItem(`${key}_useDisasterDeduction`);
          const useBonus = lBonus !== null ? lBonus === 'true' : true;
          const useDeduct = lDeduct !== null ? lDeduct === 'true' : true;

          // IndexedDB로 자동 마이그레이션 백업
          saveChecklistTemplateToIndexedDB({
            key: `${requestedQuarter}_${requestedIndustry}`,
            safeId,
            quarter: requestedQuarter,
            industry: requestedIndustry,
            items,
            useOfficerBonus: useBonus,
            useDisasterDeduction: useDeduct,
            itemCount: items.length,
            updatedAt: new Date().toISOString()
          }).catch(() => {});

          const result: ResolvedChecklistTemplate = {
            items,
            source: 'quarter_industry_local',
            quarter: requestedQuarter,
            industry: requestedIndustry,
            templateId: safeId,
            templateName: `${formatQuarterToDisplay(requestedQuarter)} ${requestedIndustry} 점검표`,
            versionNumber: 1,
            itemCount: items.length,
            useOfficerBonus: useBonus,
            useDisasterDeduction: useDeduct
          };
          outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
          return result;
        }
      } catch (e) {
        console.error(`Failed to parse local template cache for key: ${key}`, e);
      }
    }
  }

  // =========================================================================
  // 3순위: 요청 quarter와 정확히 일치하는 분기 전사 공통 active version (question_set_versions)
  //       (status === 'active' && quarter === 요청 quarter && (!industry || industry === ''))
  // =========================================================================
  const quarterCommonVersion = allVersions.find(
    v => v.status === 'active' &&
         (v.quarter || '').trim() === requestedQuarter &&
         !(v.industry || '').trim() &&
         Array.isArray(v.questions) &&
         v.questions.length > 0 &&
         v.id !== 'VER_DEFAULT_2026_V1'
  );
  if (quarterCommonVersion) {
    const activeQuestions = quarterCommonVersion.questions
      .filter((q: any) => q.isActive)
      .map(mapQuestionDefinitionToChecklistItem);
    if (activeQuestions.length > 0) {
      const items = normalizeChecklistOrder(activeQuestions);
      const result: ResolvedChecklistTemplate = {
        items,
        source: 'scoped_question_version',
        quarter: requestedQuarter,
        industry: requestedIndustry,
        templateId: quarterCommonVersion.id,
        templateName: quarterCommonVersion.versionName,
        versionNumber: quarterCommonVersion.version,
        templateScope: 'global',
        itemCount: items.length,
        useOfficerBonus: true,
        useDisasterDeduction: true
      };
      outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
      return result;
    }
  }

  // =========================================================================
  // 4순위: quarter가 명시적으로 비어 있는 업종 공통 version (question_set_versions)
  //       (status === 'active' && industry === 요청 industry && (!quarter || quarter === ''))
  // =========================================================================
  if (requestedIndustry) {
    const industryCommonVersion = allVersions.find(
      v => v.status === 'active' &&
           (v.industry || '').trim() === requestedIndustry &&
           !(v.quarter || '').trim() &&
           Array.isArray(v.questions) &&
           v.questions.length > 0 &&
           v.id !== 'VER_DEFAULT_2026_V1'
    );
    if (industryCommonVersion) {
      const activeQuestions = industryCommonVersion.questions
        .filter((q: any) => q.isActive)
        .map(mapQuestionDefinitionToChecklistItem);
      if (activeQuestions.length > 0) {
        const items = normalizeChecklistOrder(activeQuestions);
        const result: ResolvedChecklistTemplate = {
          items,
          source: 'scoped_question_version',
          quarter: requestedQuarter,
          industry: requestedIndustry,
          templateId: industryCommonVersion.id,
          templateName: industryCommonVersion.versionName,
          versionNumber: industryCommonVersion.version,
          templateScope: 'industry',
          itemCount: items.length,
          useOfficerBonus: true,
          useDisasterDeduction: true
        };
        outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
        return result;
      }
    }
  }

  // =========================================================================
  // 5순위: quarter와 industry가 모두 비어 있는 진짜 global version (question_set_versions)
  //       (status === 'active' && (!quarter || quarter === '') && (!industry || industry === ''))
  // =========================================================================
  const trueGlobalVersion = allVersions.find(
    v => v.status === 'active' &&
         !(v.quarter || '').trim() &&
         !(v.industry || '').trim() &&
         Array.isArray(v.questions) &&
         v.questions.length > 0 &&
         (allowInitialFallback || v.id !== 'VER_DEFAULT_2026_V1')
  );
  if (trueGlobalVersion) {
    const activeQuestions = trueGlobalVersion.questions
      .filter((q: any) => q.isActive)
      .map(mapQuestionDefinitionToChecklistItem);
    if (activeQuestions.length > 0) {
      const items = normalizeChecklistOrder(activeQuestions);
      const result: ResolvedChecklistTemplate = {
        items,
        source: 'scoped_question_version',
        quarter: requestedQuarter,
        industry: requestedIndustry,
        templateId: trueGlobalVersion.id,
        templateName: trueGlobalVersion.versionName,
        versionNumber: trueGlobalVersion.version,
        templateScope: 'global',
        itemCount: items.length,
        useOfficerBonus: true,
        useDisasterDeduction: true
      };
      outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
      return result;
    }
  }

  // =========================================================================
  // 6순위: 적용 가능한 평가표 없음 (다른 quarter 자동 fallback 엄격 금지!)
  // =========================================================================
  if (allowInitialFallback) {
    logEvent('TEMPLATE_RESOLVE', 'Bypassed all custom templates, falling back to initial default checklist (explicit dev/emergency flag).');
    const initialItems = normalizeChecklistOrder(getInitialChecklist());
    const result: ResolvedChecklistTemplate = {
      items: initialItems,
      source: 'initial_default',
      quarter: requestedQuarter,
      industry: requestedIndustry,
      templateName: '기본 폴백 문항',
      versionNumber: 1,
      itemCount: initialItems.length,
      useOfficerBonus: true,
      useDisasterDeduction: true
    };
    outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
    return result;
  }

  // 업로드된 초안(draft) 문항이 존재하는지 검사
  const hasDraftOnly = Array.isArray(allVersions) && allVersions.some(
    v => v.status === 'draft' && Array.isArray(v.questions) && v.questions.length > 0
  );

  // 운영 환경에서는 과거 분기로 조용히 fallback하지 않고 'none' 소스 반환
  logEvent('TEMPLATE_RESOLVE', `[CHECKLIST_TEMPLATE] no-compatible-active-template found for given quarter: ${requestedQuarter}, industry: ${requestedIndustry}. hasDraftOnly=${hasDraftOnly}`);
  const result: ResolvedChecklistTemplate = {
    items: [],
    source: 'none',
    quarter: requestedQuarter,
    industry: requestedIndustry,
    templateName: hasDraftOnly ? '게시 대기 중인 초안 존재 (활성화 필요)' : '적용 가능한 평가표 없음',
    hasDraftOnly,
    versionNumber: 0,
    itemCount: 0,
    useOfficerBonus: true,
    useDisasterDeduction: true
  };
  outputDebugAndVerify(requestedQuarter, requestedIndustry, result);
  return result;
}
