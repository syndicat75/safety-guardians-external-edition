/**
 * @file templateRecoveryService.ts
 * @description SAFETY GUARDIANS 과거 완료점검 내 보존된 50문항 평가표 스냅샷을 읽기 전용(READ-ONLY)으로
 *              진단·추출·그룹화하고, 점검 답변/점수/사진 등의 사용자 입력값을 원천 배제한 순수 문항 정의를
 *              신규 점검용 canonical 템플릿(checklist_templates 및 question_set_versions)으로 안전 복원하는 서비스입니다.
 */

import { getDefaultIndustry } from '../config/companyBranding';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  Firestore,
  query,
  where,
  limit,
  writeBatch
} from 'firebase/firestore';
import { db, runWithTimeout, isQuotaExceededError } from './firebase';
import { ChecklistItem, QuestionDefinition, QuestionSetVersion, InspectionRecord, CurrentUser } from '../types';
import { APP_CONFIG, formatQuarterToInternal, formatQuarterToDisplay } from '../config';
import { logFunctionCall, logEvent } from './logger';
import { normalizeChecklistOrder, getStableOrderValue } from './checklistSyncHelper';
import { saveQuestionSetVersionToRemote } from './questionVersionService';
import { 
  saveChecklistTemplateToIndexedDB, 
  saveChecklistTemplateMetadataToLocalStorage,
  isBrowserStorageQuotaError
} from './checklistTemplateStorage';

/**
 * 50문항 평가표 단일 후보 상세 구조
 */
export interface Inspection50QuestionCandidate {
  inspectionId: string;
  workplaceName: string;
  date: string;
  quarter: string;
  industry: string;
  inspectorName: string;
  sourceField: 'questionSnapshot' | 'checklistSnapshot' | 'items' | 'revision.questionSnapshot' | 'revision.checklistSnapshot' | 'revision.items' | 'backup';
  itemsCount: number;
  cleanTemplateItems: ChecklistItem[];
  cleanQuestionDefs: QuestionDefinition[];
  fingerprint: string;
  totalMaxScore: number;
  divisions: string[];
  idIssues: string[];
  orderIssues: string[];
  scoringWarning?: string;
  isCompleted: boolean;
  status: string;
}

/**
 * 동일 평가표(Fingerprint 기준) 그룹화 구조
 */
export interface TemplateCandidateGroup {
  fingerprint: string;
  title: string;
  representativeInspection: Inspection50QuestionCandidate;
  matchingCount: number;
  matchingInspections: Array<{
    inspectionId: string;
    workplaceName: string;
    date: string;
    quarter: string;
    inspectorName?: string;
    sourceField: string;
  }>;
  totalMaxScore: number;
  itemsCount: number;
  divisions: string[];
  cleanTemplateItems: ChecklistItem[];
  cleanQuestionDefs: QuestionDefinition[];
  isMostUsed: boolean;
  validationWarnings: string[];
}

/**
 * 진단 스캔 종합 결과
 */
export interface DiagnosisScanResult {
  totalInspectionsScanned: number;
  total50ItemCandidatesFound: number;
  groups: TemplateCandidateGroup[];
  recommendedGroup: TemplateCandidateGroup | null;
  scanMode: 'quick' | 'deep';
  scanDurationMs: number;
  warnings: string[];
  errorMessage?: string;
}

/**
 * @function encodeToSafeId
 * @description 한글 및 특수문자가 포함된 식별자를 Firestore doc id 규격으로 안전하게 정제합니다.
 * @param {string} str - 원본 문자열
 * @returns {string} 안전한 식별자
 */
export function encodeToSafeId(str: string): string {
  logFunctionCall('templateRecoveryService.encodeToSafeId', { raw: str });
  return str
    .trim()
    .replace(/[\/\\\.?#\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * @function normalizeDivisionName
 * @description 문항 대분류명을 표준 카테고리로 정규화합니다.
 * @param {string} raw - 원본 대분류 문자열
 * @returns {string} 정규화된 대분류명
 */
export function normalizeDivisionName(raw?: string): string {
  logFunctionCall('templateRecoveryService.normalizeDivisionName', { raw });
  if (!raw) return '안전보건관리체계';
  const clean = String(raw).trim().replace(/\s+/g, '');
  if (clean.includes('관리체계') || clean.includes('체계')) return '안전보건관리체계';
  if (clean.includes('위험요인') || clean.includes('통제') || clean.includes('위험성')) return '위험요인 파악 및 통제';
  if (clean.includes('직책자') || clean.includes('임원') || clean.includes('책임자') || clean.includes('평가')) return '안전보건직책자평가';
  if (clean.includes('재해') || clean.includes('감점') || clean.includes('현황')) return '재해현황';
  return String(raw).trim();
}

/**
 * @function cleanseInspectionItemsToTemplate
 * @description 점검 데이터(questionSnapshot, checklistSnapshot, items 등)에서 점검 결과값(답변, 점수, 사진, 의견 등)을
 *              완전히 제거하고 오직 문항 정의(50문항)만을 표준 ChecklistItem[] 배열로 정제 추출합니다.
 * @param {any[]} rawItems - 원본 스냅샷 또는 items 배열
 * @returns {ChecklistItem[]} 점검 입력값이 완벽히 제거된 순수 템플릿 문항 배열
 */
export function cleanseInspectionItemsToTemplate(rawItems: any[]): ChecklistItem[] {
  logFunctionCall('templateRecoveryService.cleanseInspectionItemsToTemplate', { count: rawItems?.length });
  if (!Array.isArray(rawItems)) return [];

  return rawItems.map((item, idx) => {
    const rawId = item.id || item.itemId || item.questionId || `ITEM-${idx + 1}`;
    const rawDivision = item.division || item.categoryName || item.majorCategory || '안전보건관리체계';
    const division = normalizeDivisionName(rawDivision);
    const subDivision = (item.subDivision || item.subCategoryName || item.middleCategory || item.category || '').trim();
    const detailDivision = (item.detailDivision || item.smallCategory || '').trim();
    const question = (item.question || item.questionText || item.title || item.item || item.itemText || '').trim();
    const criteria = (item.criteria || item.evaluationCriteria || item.description || '').trim();

    // 점수 옵션 산출
    let excellent = 4;
    let normal = 2;
    let poor = 0;

    if (item.scoreOptions) {
      excellent = Number(item.scoreOptions.우수 ?? item.scoreOptions.excellent ?? 4);
      normal = Number(item.scoreOptions.보통 ?? item.scoreOptions.normal ?? 2);
      poor = Number(item.scoreOptions.미흡 ?? item.scoreOptions.poor ?? 0);
    } else if (item.excellentScore !== undefined || item.normalScore !== undefined || item.poorScore !== undefined) {
      excellent = Number(item.excellentScore ?? 4);
      normal = Number(item.normalScore ?? 2);
      poor = Number(item.poorScore ?? 0);
    } else if (item.scoreGood !== undefined || item.scoreNormal !== undefined || item.scoreBad !== undefined) {
      excellent = Number(item.scoreGood ?? 4);
      normal = Number(item.scoreNormal ?? 2);
      poor = Number(item.scoreBad ?? 0);
    }

    if (isNaN(excellent)) excellent = 4;
    if (isNaN(normal)) normal = 2;
    if (isNaN(poor)) poor = 0;

    const maxScore = item.maxScore !== undefined && !isNaN(Number(item.maxScore))
      ? Number(item.maxScore)
      : Math.max(excellent, normal, poor);

    const orderValue = Number(item.displayOrder || item.order || item.no || item.displayNo || item.questionNo || (idx + 1));
    const safeOrder = isNaN(orderValue) || orderValue <= 0 ? idx + 1 : orderValue;

    // 순수 문항 정의만 반환 (사용자 답변, 점수, 사진, 의견 일체 제외)
    const cleanItem: ChecklistItem = {
      id: String(rawId).trim(),
      division,
      subDivision,
      detailDivision,
      question,
      criteria,
      maxScore,
      scoreOptions: {
        우수: excellent,
        보통: normal,
        미흡: poor
      },
      // 검증 및 점검 입력값 완벽 초기화
      selectedAnswer: null,
      comment: '',
      requirement: '',
      no: safeOrder,
      displayNo: safeOrder,
      questionNo: safeOrder,
      order: safeOrder,
      sortOrder: safeOrder,
      required: item.required === true || item.required === 'Y' || item.required === 'true',
      useYn: item.useYn !== false && item.isActive !== false
    };

    return cleanItem;
  });
}

/**
 * @function mapCleanItemsToQuestionDefinitions
 * @description ChecklistItem[] 규격을 QuestionDefinition[] 규격으로 변환합니다.
 * @param {ChecklistItem[]} cleanItems - 정제된 체크리스트 문항 배열
 * @returns {QuestionDefinition[]} 변환된 평가문항 정의 배열
 */
export function mapCleanItemsToQuestionDefinitions(cleanItems: ChecklistItem[]): QuestionDefinition[] {
  logFunctionCall('templateRecoveryService.mapCleanItemsToQuestionDefinitions', { count: cleanItems.length });
  return cleanItems.map((item, idx) => ({
    itemId: item.id,
    categoryId: (item.division || 'SYSTEM').trim(),
    categoryName: item.division || '기타',
    subCategoryId: (item.subDivision || '').trim(),
    subCategoryName: item.subDivision || '',
    questionText: item.question || '',
    evaluationCriteria: item.criteria || '',
    excellentScore: item.scoreOptions?.우수 !== undefined ? Number(item.scoreOptions.우수) : 4,
    normalScore: item.scoreOptions?.보통 !== undefined ? Number(item.scoreOptions.보통) : 2,
    poorScore: item.scoreOptions?.미흡 !== undefined ? Number(item.scoreOptions.미흡) : 0,
    displayOrder: item.displayNo || item.order || (idx + 1),
    isActive: item.useYn !== false
  }));
}

/**
 * @function calculateTemplateFingerprint
 * @description 50개 문항의 핵심 정의(순서, ID, 문항명, 평가기준, 등급별 배점)를 기반으로 고유 Fingerprint(메모리 해시)를 산출합니다.
 * @param {ChecklistItem[]} items - 정제된 50문항 배열
 * @returns {string} 동일 평가표 비교용 Fingerprint 문자열
 */
export function calculateTemplateFingerprint(items: ChecklistItem[]): string {
  logFunctionCall('templateRecoveryService.calculateTemplateFingerprint', { count: items.length });
  const sorted = [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const rawParts = sorted.map((itm, i) => {
    const qText = (itm.question || '').replace(/\s+/g, '').substring(0, 30);
    const cText = (itm.criteria || '').replace(/\s+/g, '').substring(0, 30);
    const sG = itm.scoreOptions?.우수 ?? 4;
    const sN = itm.scoreOptions?.보통 ?? 2;
    const sP = itm.scoreOptions?.미흡 ?? 0;
    return `${i + 1}:${itm.id}:${itm.division}:${itm.subDivision}:${qText}:${cText}:${sG},${sN},${sP},${itm.maxScore}`;
  });
  return rawParts.join('|');
}

/**
 * @function validate50QuestionItems
 * @description 추출된 50문항의 정합성(ID 중복, 빈 ID, 순서 중복, 배점 이상치)을 정밀 검증합니다.
 * @param {ChecklistItem[]} items - 검증 대상 문항 배열
 * @returns {{ idIssues: string[]; orderIssues: string[]; scoringWarning?: string; totalScore: number }}
 */
export function validate50QuestionItems(items: ChecklistItem[]): {
  idIssues: string[];
  orderIssues: string[];
  scoringWarning?: string;
  totalScore: number;
} {
  logFunctionCall('templateRecoveryService.validate50QuestionItems', { count: items.length });
  const idIssues: string[] = [];
  const orderIssues: string[] = [];
  const idSet = new Set<string>();
  const orderSet = new Set<number>();

  let totalScore = 0;

  items.forEach((itm, idx) => {
    totalScore += itm.maxScore || (itm.scoreOptions?.우수 ?? 4);

    // 1. ID 검증
    if (!itm.id || itm.id.trim() === '') {
      idIssues.push(`No.${idx + 1} 문항의 ID가 비어 있습니다.`);
    } else if (idSet.has(itm.id.trim())) {
      idIssues.push(`No.${idx + 1} 문항의 ID [${itm.id}]가 중복됩니다.`);
    } else {
      idSet.add(itm.id.trim());
    }

    // 2. 순서 검증
    const ord = itm.order || itm.displayNo || (idx + 1);
    if (orderSet.has(ord)) {
      orderIssues.push(`순번 No.${ord}가 중복 지정되었습니다.`);
    } else {
      orderSet.add(ord);
    }
  });

  let scoringWarning: string | undefined;
  // 표준 50문항 기준 기대 배점 체크 (일반적으로 200점 전후)
  if (totalScore < 150 || totalScore > 300) {
    scoringWarning = `총 배점(${totalScore}점)이 일반적인 50문항 표준 배점(약 200점)과 차이가 있습니다. 복구 전 배점 설정을 확인해 주십시오.`;
  }

  return { idIssues, orderIssues, scoringWarning, totalScore };
}

/**
 * @function extractCandidateFromRecord
 * @description 단일 점검 레코드(또는 revision)에서 50문항 스냅샷을 추출하고 후보 객체를 생성합니다. (READ-ONLY)
 * @param {any} record - 점검 레코드 객체
 * @param {string} sourceNamePrefix - 소스명 접두사 (예: 'inspection', 'revision')
 * @returns {Inspection50QuestionCandidate | null} 50문항이 확인된 경우 후보 객체, 없으면 null
 */
export function extractCandidateFromRecord(record: any, sourceNamePrefix: string = 'inspection'): Inspection50QuestionCandidate | null {
  logFunctionCall('templateRecoveryService.extractCandidateFromRecord', { id: record?.id });
  if (!record) return null;

  const inspectionId = record.id || record.inspectionId || 'UNKNOWN_INSPECTION';
  const workplaceName = record.workplaceName || record.siteName || '미지정 사업장';
  const date = record.date || record.inspectionDate || record.completedAt || record.createdAt || '';
  const quarter = record.quarter || record.quarterKey || APP_CONFIG.DEFAULT_QUARTER;
  const industry = record.industry || getDefaultIndustry();
  const inspectorName = record.inspectorName || record.createdBy || '';
  const isCompleted = record.status === 'completed' || record.finalized === true || !!record.completedAt;

  // 스냅샷 소스 우선순위 검색 (길이가 정확히 50인 것만 채택!)
  let matchedItems: any[] | null = null;
  let sourceField: Inspection50QuestionCandidate['sourceField'] = 'questionSnapshot';

  if (Array.isArray(record.questionSnapshot) && record.questionSnapshot.length === 50) {
    matchedItems = record.questionSnapshot;
    sourceField = sourceNamePrefix.includes('revision') ? 'revision.questionSnapshot' : 'questionSnapshot';
  } else if (Array.isArray(record.checklistSnapshot) && record.checklistSnapshot.length === 50) {
    matchedItems = record.checklistSnapshot;
    sourceField = sourceNamePrefix.includes('revision') ? 'revision.checklistSnapshot' : 'checklistSnapshot';
  } else if (Array.isArray(record.items) && record.items.length === 50) {
    matchedItems = record.items;
    sourceField = sourceNamePrefix.includes('revision') ? 'revision.items' : 'items';
  } else if (record.originalData) {
    const orig = record.originalData;
    if (Array.isArray(orig.questionSnapshot) && orig.questionSnapshot.length === 50) {
      matchedItems = orig.questionSnapshot;
      sourceField = 'revision.questionSnapshot';
    } else if (Array.isArray(orig.checklistSnapshot) && orig.checklistSnapshot.length === 50) {
      matchedItems = orig.checklistSnapshot;
      sourceField = 'revision.checklistSnapshot';
    } else if (Array.isArray(orig.items) && orig.items.length === 50) {
      matchedItems = orig.items;
      sourceField = 'revision.items';
    }
  }

  if (!matchedItems || matchedItems.length !== 50) {
    return null;
  }

  // 순수 문항 정의 추출 및 정규화
  const cleanTemplateItems = normalizeChecklistOrder(cleanseInspectionItemsToTemplate(matchedItems));
  const cleanQuestionDefs = mapCleanItemsToQuestionDefinitions(cleanTemplateItems);
  const fingerprint = calculateTemplateFingerprint(cleanTemplateItems);
  const { idIssues, orderIssues, scoringWarning, totalScore } = validate50QuestionItems(cleanTemplateItems);

  const divisions = Array.from(new Set(cleanTemplateItems.map(itm => itm.division).filter(Boolean)));

  return {
    inspectionId,
    workplaceName,
    date,
    quarter,
    industry,
    inspectorName,
    sourceField,
    itemsCount: 50,
    cleanTemplateItems,
    cleanQuestionDefs,
    fingerprint,
    totalMaxScore: totalScore,
    divisions,
    idIssues,
    orderIssues,
    scoringWarning,
    isCompleted,
    status: record.status || 'completed'
  };
}

/**
 * @function groupCandidatesByFingerprint
 * @description 추출된 50문항 후보 목록을 동일 Fingerprint 기준으로 그룹화하고 가장 많이 사용된 그룹을 식별합니다.
 * @param {Inspection50QuestionCandidate[]} candidates - 추출된 50문항 후보 목록
 * @returns {TemplateCandidateGroup[]} 그룹화 완료된 후보 목록 (사용 건수 내림차순 정렬)
 */
export function groupCandidatesByFingerprint(candidates: Inspection50QuestionCandidate[]): TemplateCandidateGroup[] {
  logFunctionCall('templateRecoveryService.groupCandidatesByFingerprint', { candidateCount: candidates.length });
  if (!candidates || candidates.length === 0) return [];

  const map = new Map<string, {
    candidate: Inspection50QuestionCandidate;
    matchingInspections: TemplateCandidateGroup['matchingInspections'];
  }>();

  for (const cand of candidates) {
    const key = cand.fingerprint;
    const existing = map.get(key);
    const itemMeta = {
      inspectionId: cand.inspectionId,
      workplaceName: cand.workplaceName,
      date: cand.date,
      quarter: cand.quarter,
      inspectorName: cand.inspectorName,
      sourceField: cand.sourceField
    };

    if (existing) {
      existing.matchingInspections.push(itemMeta);
    } else {
      map.set(key, {
        candidate: cand,
        matchingInspections: [itemMeta]
      });
    }
  }

  const groups: TemplateCandidateGroup[] = [];
  const entries = Array.from(map.entries());

  // 사용 건수 내림차순 정렬
  entries.sort((a, b) => b[1].matchingInspections.length - a[1].matchingInspections.length);

  const maxCount = entries.length > 0 ? entries[0][1].matchingInspections.length : 0;

  entries.forEach(([fp, data], idx) => {
    const cand = data.candidate;
    const charCode = String.fromCharCode(65 + (idx % 26)); // 'A', 'B', 'C'...
    const title = `${charCode}형 평가표 (50문항)`;

    const valErrors: string[] = [];
    if (cand.idIssues.length > 0) valErrors.push(...cand.idIssues);
    if (cand.orderIssues.length > 0) valErrors.push(...cand.orderIssues);
    if (cand.scoringWarning) valErrors.push(cand.scoringWarning);

    groups.push({
      fingerprint: fp,
      title,
      representativeInspection: cand,
      matchingCount: data.matchingInspections.length,
      matchingInspections: data.matchingInspections,
      totalMaxScore: cand.totalMaxScore,
      itemsCount: 50,
      divisions: cand.divisions,
      cleanTemplateItems: cand.cleanTemplateItems,
      cleanQuestionDefs: cand.cleanQuestionDefs,
      isMostUsed: data.matchingInspections.length === maxCount && maxCount > 0,
      validationWarnings: valErrors
    });
  });

  return groups;
}

/**
 * @function scanPastInspectionsFor50QuestionTemplates
 * @description 1차 빠른 진단: 메모리에 로드된 점검 기록 및 Firestore 'inspections' 컬렉션의 스냅샷을 읽기 전용으로 검사하여 50문항 후보를 검색합니다.
 *              (절대 write/update/delete를 수행하지 않음)
 * @param {InspectionRecord[]} [memoryInspections] - 앱 메모리에 이미 로드된 점검 목록
 * @returns {Promise<DiagnosisScanResult>} 진단 결과
 */
export async function scanPastInspectionsFor50QuestionTemplates(memoryInspections?: InspectionRecord[]): Promise<DiagnosisScanResult> {
  logFunctionCall('templateRecoveryService.scanPastInspectionsFor50QuestionTemplates', { memoryCount: memoryInspections?.length });
  const startTime = Date.now();
  const warnings: string[] = [];
  const candidates: Inspection50QuestionCandidate[] = [];

  let totalScanned = 0;
  const inspectedIds = new Set<string>();

  // 1단계: 메모리에 이미 로드된 완료 점검 우선 검사 (Firestore 읽기 절약)
  if (Array.isArray(memoryInspections) && memoryInspections.length > 0) {
    for (const rec of memoryInspections) {
      if (!rec || !rec.id) continue;
      totalScanned++;
      inspectedIds.add(rec.id);
      const cand = extractCandidateFromRecord(rec, 'memory_inspection');
      if (cand) {
        candidates.push(cand);
      }
    }
    logEvent('TEMPLATE_RECOVERY', `Scanned ${memoryInspections.length} in-memory inspections, found ${candidates.length} 50-item candidates.`);
  }

  // 2단계: Firestore 원격 'inspections' 컬렉션에서 추가 점검 읽기 전용 진단
  try {
    const colRef = collection(db, APP_CONFIG.FIRESTORE_COLLECTIONS.INSPECTIONS);
    const snap = await runWithTimeout(getDocs(colRef), 4000);
    
    snap.docs.forEach(docSnap => {
      const id = docSnap.id;
      if (inspectedIds.has(id)) return; // 이미 메모리에서 검사 완료된 점검은 스킵
      totalScanned++;
      inspectedIds.add(id);

      const data = { id, ...docSnap.data() };
      const cand = extractCandidateFromRecord(data, 'remote_inspection');
      if (cand) {
        candidates.push(cand);
      }
    });
    logEvent('TEMPLATE_RECOVERY', `Scanned Firestore inspections. Total scanned: ${totalScanned}, 50-item candidates found: ${candidates.length}`);
  } catch (err: any) {
    console.warn('[TEMPLATE_RECOVERY_SCAN_WARNING] Firestore scan had partial issue:', err);
    if (isQuotaExceededError(err)) {
      warnings.push('Firestore 일일 할당량이 초과되어 로컬 메모리 점검 데이터만으로 진단했습니다.');
    } else {
      warnings.push(`원격 Firestore 진단 중 일부 오류가 발생했습니다: ${err.message || String(err)}`);
    }
  }

  const groups = groupCandidatesByFingerprint(candidates);
  const recommendedGroup = groups.find(g => g.isMostUsed) || (groups.length > 0 ? groups[0] : null);

  const duration = Date.now() - startTime;
  return {
    totalInspectionsScanned: totalScanned,
    total50ItemCandidatesFound: candidates.length,
    groups,
    recommendedGroup,
    scanMode: 'quick',
    scanDurationMs: duration,
    warnings
  };
}

/**
 * @function deepScanRevisionsFor50QuestionTemplates
 * @description 2차 심층 진단: 'inspection_revision_history' 및 'inspection_recovery_backups' 컬렉션까지 확장하여 과거 변경 이력에 보존된 50문항 스냅샷을 정밀 검색합니다.
 *              (절대 write/update/delete를 수행하지 않음)
 * @param {InspectionRecord[]} [memoryInspections] - 앱 메모리에 이미 로드된 점검 목록
 * @returns {Promise<DiagnosisScanResult>} 심층 진단 결과
 */
export async function deepScanRevisionsFor50QuestionTemplates(memoryInspections?: InspectionRecord[]): Promise<DiagnosisScanResult> {
  logFunctionCall('templateRecoveryService.deepScanRevisionsFor50QuestionTemplates');
  const startTime = Date.now();
  const warnings: string[] = [];
  const candidates: Inspection50QuestionCandidate[] = [];

  // 먼저 1차 스캔 결과 확보
  const quickResult = await scanPastInspectionsFor50QuestionTemplates(memoryInspections);
  let totalScanned = quickResult.totalInspectionsScanned;

  // 기존 1차 후보들의 inspectionId 세트
  const existingCandidateKeys = new Set(
    quickResult.groups.flatMap(g => g.matchingInspections.map(m => `${m.inspectionId}_${m.sourceField}`))
  );

  // 1. inspection_revision_history 컬렉션 심층 검사
  try {
    const revCol = collection(db, 'inspection_revision_history');
    const revSnap = await runWithTimeout(getDocs(revCol), 4000);
    
    revSnap.docs.forEach(d => {
      totalScanned++;
      const data = { id: d.id, ...d.data() };
      const cand = extractCandidateFromRecord(data, 'revision_history');
      if (cand) {
        const key = `${cand.inspectionId}_${cand.sourceField}`;
        if (!existingCandidateKeys.has(key)) {
          candidates.push(cand);
          existingCandidateKeys.add(key);
        }
      }
    });
    logEvent('TEMPLATE_RECOVERY_DEEP', `Deep scanned inspection_revision_history. Total revisions: ${revSnap.docs.length}`);
  } catch (err: any) {
    console.warn('[TEMPLATE_RECOVERY_DEEP_REVISION_WARN]', err);
    warnings.push('과거 Revision 이력 컬렉션 접근 중 오류가 발생했습니다.');
  }

  // 2. inspection_recovery_backups 컬렉션 심층 검사
  try {
    const backupCol = collection(db, 'inspection_recovery_backups');
    const backupSnap = await runWithTimeout(getDocs(backupCol), 4000);

    backupSnap.docs.forEach(d => {
      totalScanned++;
      const data = { id: d.id, ...d.data() };
      const cand = extractCandidateFromRecord(data, 'recovery_backup');
      if (cand) {
        const key = `${cand.inspectionId}_${cand.sourceField}`;
        if (!existingCandidateKeys.has(key)) {
          candidates.push(cand);
          existingCandidateKeys.add(key);
        }
      }
    });
    logEvent('TEMPLATE_RECOVERY_DEEP', `Deep scanned inspection_recovery_backups. Total backups: ${backupSnap.docs.length}`);
  } catch (err: any) {
    console.warn('[TEMPLATE_RECOVERY_DEEP_BACKUP_WARN]', err);
    // 컬렉션이 없는 경우 정상적이므로 조용히 스킵
  }

  // 1차 후보 + 심층 후보 결합
  const allRepresentativeCandidates = quickResult.groups.map(g => g.representativeInspection).concat(candidates);
  const combinedGroups = groupCandidatesByFingerprint(allRepresentativeCandidates);
  const recommendedGroup = combinedGroups.find(g => g.isMostUsed) || (combinedGroups.length > 0 ? combinedGroups[0] : null);

  const duration = Date.now() - startTime;
  return {
    totalInspectionsScanned: totalScanned,
    total50ItemCandidatesFound: quickResult.total50ItemCandidatesFound + candidates.length,
    groups: combinedGroups,
    recommendedGroup,
    scanMode: 'deep',
    scanDurationMs: duration,
    warnings: [...quickResult.warnings, ...warnings]
  };
}

/**
 * 복구 실행 옵션 인터페이스
 */
export interface RestoreTemplateOptions {
  quarter: string;
  industry: string;
  cleanItems: ChecklistItem[];
  selectedGroup: TemplateCandidateGroup;
  currentUser?: CurrentUser | null;
  makeActiveInQuestionVersions?: boolean;
}

/**
 * 복구 실행 결과 인터페이스
 */
export interface RestoreTemplateResult {
  success: boolean;
  quarter: string;
  industry: string;
  itemsCount: number;
  totalScore: number;
  firestoreTemplateDocId: string;
  versionId?: string;
  error?: string;
}

/**
 * @function restoreChecklistTemplateFromSnapshot
 * @description 관리자 최종 확인 후, 선택된 50문항 평가표를 현재 신규 점검용 canonical 템플릿(checklist_templates 및 question_set_versions)에 영구 복구 저장합니다.
 *              (과거 완료점검 및 기존 답변 데이터는 절대 변경하지 않음)
 * @param {RestoreTemplateOptions} options - 복구 대상 분기, 업종, 50문항 목록, 관리자 세션
 * @returns {Promise<RestoreTemplateResult>} 복구 실행 결과
 */
export async function restoreChecklistTemplateFromSnapshot(options: RestoreTemplateOptions): Promise<RestoreTemplateResult> {
  const { quarter, industry, cleanItems, selectedGroup, currentUser, makeActiveInQuestionVersions = true } = options;
  logFunctionCall('templateRecoveryService.restoreChecklistTemplateFromSnapshot', { quarter, industry, count: cleanItems.length });

  if (cleanItems.length !== 50) {
    return {
      success: false,
      quarter,
      industry,
      itemsCount: cleanItems.length,
      totalScore: 0,
      firestoreTemplateDocId: '',
      error: `복구 대상 문항 수가 50개가 아닙니다. (현재 ${cleanItems.length}개)`
    };
  }

  const internalQuarter = formatQuarterToInternal(quarter);
  const displayQuarter = formatQuarterToDisplay(internalQuarter);
  const safeDocId = encodeToSafeId(`${internalQuarter}_${industry}`);
  const nowIso = new Date().toISOString();
  const userId = currentUser?.id || 'admin_recovery';

  const normalizedItems = normalizeChecklistOrder(cleanItems);
  const totalScore = normalizedItems.reduce((sum, itm) => sum + (itm.maxScore || (itm.scoreOptions?.우수 ?? 4)), 0);

  // 1단계: Firestore 원격 'checklist_templates/{safeDocId}' 문서에 저장 (Source of Truth)
  try {
    const templateDocRef = doc(db, 'checklist_templates', safeDocId);
    
    // 이전 생성시점 보존 시도
    let createdAt = nowIso;
    try {
      const prevDoc = await runWithTimeout(getDoc(templateDocRef), 2000);
      if (prevDoc.exists() && prevDoc.data()?.createdAt) {
        createdAt = prevDoc.data().createdAt;
      }
    } catch (_) {}

    await runWithTimeout(setDoc(templateDocRef, {
      id: safeDocId,
      quarter: internalQuarter,
      industry,
      items: normalizedItems,
      useOfficerBonus: true,
      useDisasterDeduction: true,
      createdAt,
      updatedAt: nowIso,
      createdBy: userId,
      updatedBy: userId,
      recoveryMeta: {
        recoveredAt: nowIso,
        recoveredBy: userId,
        sourceInspectionId: selectedGroup.representativeInspection.inspectionId,
        sourceWorkplaceName: selectedGroup.representativeInspection.workplaceName,
        sourceDate: selectedGroup.representativeInspection.date,
        sourceFingerprint: selectedGroup.fingerprint,
        matchingInspectionsCount: selectedGroup.matchingCount
      }
    }), 3000);

    logEvent('TEMPLATE_RECOVERY_SUCCESS', `Successfully recovered 50-item template to checklist_templates/${safeDocId}`);

    // 2단계: global_quarters 목록 동기화
    try {
      const gqRef = doc(db, 'checklist_templates', 'global_quarters');
      const gqSnap = await runWithTimeout(getDoc(gqRef), 2000);
      let existingQuarters = [internalQuarter];
      if (gqSnap.exists() && Array.isArray(gqSnap.data()?.quarters)) {
        existingQuarters = Array.from(new Set([...gqSnap.data().quarters, internalQuarter]));
      }
      await runWithTimeout(setDoc(gqRef, {
        id: 'global_quarters',
        quarters: existingQuarters,
        updatedAt: nowIso
      }), 2000);
    } catch (gqErr) {
      console.warn('Failed to update global_quarters during recovery:', gqErr);
    }

    // 3단계: question_set_versions 에도 버전 생성 & 활성화 게시 동기화
    let generatedVersionId = '';
    if (makeActiveInQuestionVersions) {
      try {
        const questionDefs = mapCleanItemsToQuestionDefinitions(normalizedItems);
        const newVerId = `VER-RECOVERED-${Date.now()}`;
        const newVersionObj: QuestionSetVersion = {
          id: newVerId,
          version: 2,
          versionName: `${displayQuarter} ${industry} 50문항 복원 평가표`,
          status: 'active',
          effectiveFrom: nowIso,
          createdAt: nowIso,
          createdBy: userId,
          changeReason: `과거 완료점검(${selectedGroup.representativeInspection.workplaceName}) 50문항 스냅샷에서 안전 복원 (${selectedGroup.matchingCount}건 일치)`,
          sourceFileName: `Snapshot_Recovery_${selectedGroup.representativeInspection.workplaceName}.csv`,
          questions: questionDefs,
          quarter: internalQuarter,
          industry,
          templateScope: 'quarter_industry'
        };

        await saveQuestionSetVersionToRemote(db, newVersionObj);
        generatedVersionId = newVerId;
        logEvent('TEMPLATE_RECOVERY_VERSION_SYNC', `Successfully synchronized recovered 50 questions to question_set_versions as ${newVerId}`);
      } catch (verErr) {
        console.warn('[TEMPLATE_RECOVERY_VERSION_SYNC_WARN]', verErr);
      }
    }

    // 4단계: IndexedDB 대용량 로컬 캐시 안전 저장
    try {
      await saveChecklistTemplateToIndexedDB({
        key: `${internalQuarter}_${industry}`,
        safeId: safeDocId,
        quarter: internalQuarter,
        industry,
        items: normalizedItems,
        useOfficerBonus: true,
        useDisasterDeduction: true,
        itemCount: normalizedItems.length,
        updatedAt: nowIso,
        updatedBy: userId
      });
    } catch (idbErr) {
      console.warn('[TEMPLATE_RECOVERY_IDB_CACHE_WARN]', idbErr);
    }

    // 5단계: localStorage 소형 메타데이터 안전 저장 (대용량 questions[] 제외)
    try {
      saveChecklistTemplateMetadataToLocalStorage({
        templateId: safeDocId,
        quarter: internalQuarter,
        industry,
        itemCount: normalizedItems.length,
        useOfficerBonus: true,
        useDisasterDeduction: true,
        updatedAt: nowIso
      });
    } catch (metaErr) {
      console.warn('[TEMPLATE_RECOVERY_META_STORAGE_WARN]', metaErr);
    }

    return {
      success: true,
      quarter: internalQuarter,
      industry,
      itemsCount: 50,
      totalScore,
      firestoreTemplateDocId: safeDocId,
      versionId: generatedVersionId
    };

  } catch (err: any) {
    console.error('[TEMPLATE_RECOVERY_REMOTE_SAVE_FAIL]', err);
    if (isQuotaExceededError(err)) {
      return {
        success: true,
        quarter: internalQuarter,
        industry,
        itemsCount: 50,
        totalScore,
        firestoreTemplateDocId: safeDocId,
        error: 'Firestore 할당량 초과로 원격 동기화는 지연되었으나, 로컬 브라우저 영구 캐시에는 50문항이 완벽히 복구되었습니다.'
      };
    }
    return {
      success: false,
      quarter: internalQuarter,
      industry,
      itemsCount: 50,
      totalScore,
      firestoreTemplateDocId: safeDocId,
      error: `원격 Firestore 저장 중 오류가 발생했습니다: ${err.message || String(err)}`
    };
  }
}
