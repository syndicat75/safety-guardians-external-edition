/**
 * @file checklistSyncHelper.ts
 * @description 문항관리에서 수정/추가/삭제된 최신 체크리스트 템플릿과 
 *              개별 현장에서 이미 작성되었거나 작성 중이던 점검 기록의 문항 목록을 유실 없이 안전하게 병합하고 정렬하는 유틸리티 모듈입니다.
 *              모든 함수에 docstring을 포함하고, 함수 호출 마다 명시적으로 로깅을 수행합니다.
 */

import { ChecklistItem, SnapshotItem, AnswerItemDetail, InspectionRecord } from '../types';
import { getInitialChecklist } from '../data/initialChecklist';
import { normalizeInspectionAnswer } from './inspectionScoring';

/**
 * @function logFunctionCall
 * @description 함수 호출 기록을 추적 로깅합니다.
 */
const logFunctionCall = (funcName: string, args?: any) => {
  console.log(`[LOG_CALL] [checklistSyncHelper] Function '${funcName}' called with args:`, JSON.stringify(args || {}));
};

/**
 * @function logEvent
 * @description 비즈니스 로그 이벤트를 발생시키고 로깅합니다.
 */
const logEvent = (category: string, message: string) => {
  console.log(`[LOG_EVENT] [${category}] ${message}`);
};

/**
 * @function toSafeNumber
 * @description 전달된 값을 검사하여 안전한 양의 정수 타입으로 형변환하여 반환하며 실패 시 null을 반환합니다.
 * @param {unknown} value - 가공 대상 값
 * @returns {number | null} 유효 정수 혹은 null
 */
export function toSafeNumber(value: unknown): number | null {
  logFunctionCall('toSafeNumber', { value });
  if (value === null || value === undefined) return null;
  const num = typeof value === 'number'
    ? value
    : parseInt(String(value).trim(), 10);

  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * @function getStableOrderValue
 * @description 후보 순서값 필드들 중 유효한 정수값을 발굴하고 실패 시 대체 인덱스를 기점으로 순번을 추출합니다. 모든 함수 호출에 명확히 로깅을 남깁니다.
 * @param {ChecklistItem} item - 가공 대상 체크리스트 문항 객체
 * @param {number} fallbackIndex - 대체 인덱스 번호 (0-indexed)
 * @returns {number} 정량 순서값 (1-indexed)
 */
export function getStableOrderValue(item: ChecklistItem, fallbackIndex: number): number {
  logFunctionCall('getStableOrderValue', { itemId: item?.id, fallbackIndex });
  if (!item) return fallbackIndex + 1;
  const candidates = [
    item.sortOrder,
    item.order,
    item.displayNo,
    item.questionNo,
    item.no
  ];

  for (const value of candidates) {
    const n = Number.parseInt(String(value ?? '').trim(), 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  return fallbackIndex + 1;
}

/**
 * @function compareChecklistOrder
 * @description 두 체크리스트 문항 객체의 순위 가중치를 비교합니다. 모든 함수 호출에 명확히 로깅을 남깁니다.
 * @param {ChecklistItem} a - 첫 번째 문항
 * @param {ChecklistItem} b - 두 번째 문항
 * @returns {number} 두 순서의 차이값
 */
export function compareChecklistOrder(a: ChecklistItem, b: ChecklistItem): number {
  logFunctionCall('compareChecklistOrder', { aId: a?.id, bId: b?.id });
  const aOrder = getStableOrderValue(a, 0);
  const bOrder = getStableOrderValue(b, 0);

  return aOrder - bOrder;
}

/**
 * @function normalizeChecklistOrder
 * @description 복사본 배열을 정렬하여 no, displayNo, questionNo, sortOrder, order를 안전하게 동일한 순서값으로 바인딩합니다. 모든 함수 호출에 명확히 로깅을 남깁니다.
 * @param {ChecklistItem[]} items - 정규화 대상 문항 배열
 * @returns {ChecklistItem[]} 정규화 완료된 신규 복제 문항 배열
 */
export function normalizeChecklistOrder(items: ChecklistItem[], renumber: boolean = true): ChecklistItem[] {
  logFunctionCall('normalizeChecklistOrder', { count: items?.length || 0, renumber });
  if (!items || !Array.isArray(items)) return [];

  // 중복 ID 검출 및 경고 로그 (기존 데이터 ID는 보존)
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item && item.id) {
      if (seenIds.has(item.id)) {
        console.warn(`[DUPLICATE_ID_DETECTED] Duplicate item ID found: ${item.id}`);
      } else {
        seenIds.add(item.id);
      }
    }
  }

  // 안전보건 수호자 기획에 맞춘 정렬 규칙 강제 적용:
  // 1순위: 대분류 순서 (getMajorCategoryOrder)
  // 2순위: 원래의 정렬 번호 (no, displayNo, sortOrder, order 등)
  const sortedItems = [...items].sort((a, b) => {
    const aDiv = a.division || (a as any).majorCategory || '기타';
    const bDiv = b.division || (b as any).majorCategory || '기타';
    
    const aOrder = getMajorCategoryOrder(aDiv);
    const bOrder = getMajorCategoryOrder(bDiv);
    
    if (aOrder !== bOrder) {
      return aOrder - bOrder;
    }
    
    const aNo = Number(a.no ?? a.displayNo ?? a.sortOrder ?? a.order ?? 9999);
    const bNo = Number(b.no ?? b.displayNo ?? b.sortOrder ?? b.order ?? 9999);
    return aNo - bNo;
  });

  // 정렬된 항목들에 대해 순번(no, displayNo 등)을 순차적으로 깔끔하게 부여해 줍니다.
  return sortedItems.map((item, index) => {
    const seq = index + 1;
    const resolvedNo = renumber 
      ? seq 
      : (item.no ?? item.displayNo ?? item.order ?? seq);

    return {
      ...item,
      no: resolvedNo,
      displayNo: resolvedNo,
      questionNo: resolvedNo,
      sortOrder: resolvedNo,
      order: resolvedNo
    };
  });
}

/**
 * @function mergeItemsWithTemplate
 * @description 최신 템플릿을 기준으로 이미 기입된 기존 작성 문항 정보를 정밀하게 결합 및 동화합니다.
 * @param {ChecklistItem[]} existingItems - 현장에 보관되던 기존 점검 문항 리스트
 * @param {ChecklistItem[]} templateItems - 데이터베이스 최신 템플릿 문항 리스트
 * @returns {ChecklistItem[]} 병합 및 정렬이 완료된 안정보건 평가 문항 어레이
 */
export function mergeItemsWithTemplate(existingItems: ChecklistItem[], templateItems: ChecklistItem[]): ChecklistItem[] {
  logFunctionCall('mergeItemsWithTemplate', {
    existingCount: existingItems?.length || 0,
    templateCount: templateItems?.length || 0
  });

  // 1. 최신 템플릿 문항 정규화 정렬
  const normalizedTemplates = normalizeChecklistOrder(templateItems || []);

  // 2. existingItems id 기반 및 질문 텍스트 기반 맵 구성
  const existingMap = new Map<string, ChecklistItem>();
  const textMap = new Map<string, ChecklistItem>();

  if (Array.isArray(existingItems)) {
    existingItems.forEach(item => {
      if (item) {
        if (item.id) {
          existingMap.set(item.id, item);
        }
        if (item.question) {
          const cleanText = item.question.trim().replace(/\s+/g, ' ');
          if (cleanText) {
            textMap.set(cleanText, item);
          }
        }
      }
    });
  }

  const mergedList: ChecklistItem[] = [];

  // 3. 최종 배열은 templateItems 순서를 기준으로 생성
  normalizedTemplates.forEach(templateItem => {
    let existing = existingMap.get(templateItem.id);
    let matchedByText = false;

    if (!existing && templateItem.question) {
      const cleanText = templateItem.question.trim().replace(/\s+/g, ' ');
      existing = textMap.get(cleanText);
      if (existing) {
        matchedByText = true;
        logEvent('SYNC_MATCH_BY_TEXT', `Matched template item ID [${templateItem.id}] with existing item ID [${existing.id}] by question text.`);
      }
    }

    if (existing) {
      // 매칭되는 기존 문항이 있으면 사용자 입력값만 보존, 나머지는 최신 템플릿 정보 적용
      mergedList.push({
        ...templateItem,
        selectedAnswer: existing.selectedAnswer !== undefined ? existing.selectedAnswer : null,
        comment: existing.comment || '',
        requirement: existing.requirement || '',
        improvementPhoto: existing.improvementPhoto || '',
        riskControlPhotos: existing.riskControlPhotos || [],
      });
      existingMap.delete(existing.id);
      if (existing.question) {
        const cleanText = existing.question.trim().replace(/\s+/g, ' ');
        textMap.delete(cleanText);
      }
    } else {
      // 신규 문항 추가
      mergedList.push({
        ...templateItem,
        selectedAnswer: null,
        comment: '',
        requirement: '',
        improvementPhoto: '',
        riskControlPhotos: [],
      });
    }
  });

  // 4. 최신 템플릿에서 삭제된 문항 중 이미 작성한 입력값이 있으면 데이터 유실 방지를 위해 하단에 보존
  existingMap.forEach((existing, exId) => {
    const hasAnswer = 
      existing.selectedAnswer !== null || 
      (existing.comment && existing.comment.trim().length > 0) || 
      (existing.requirement && existing.requirement.trim().length > 0) || 
      existing.improvementPhoto ||
      (existing.riskControlPhotos && existing.riskControlPhotos.length > 0);

    if (hasAnswer) {
      logEvent('SYNC_PROTECT', `Retaining historically-answered obsolete item ID: ${exId}`);
      mergedList.push({
        ...existing,
        question: `[삭제된 문항] ${existing.question}`,
        sortOrder: 999000 + (existing.sortOrder ?? 0),
        order: 999000 + (existing.order ?? 0),
      });
    } else {
      logEvent('SYNC_PRUNE', `Pruning empty deleted item ID from record: ${exId}`);
    }
  });

  // 5. 최종 반환도 정규화 적용
  return normalizeChecklistOrder(mergedList);
}

/**
 * @function getMajorCategoryOrder
 * @description 대분류 명칭을 기준으로 고유의 기획 정렬 순위(1~5)를 정밀 매핑하여 반환합니다.
 * @param {string} category - 대분류 카테고리 텍스트
 * @returns {number} 고유 정렬 가용 가중치
 */
export function getMajorCategoryOrder(category: string): number {
  logFunctionCall('getMajorCategoryOrder', { category });
  const clean = (category || '').trim().replace(/\s+/g, '');
  if (clean.includes('관리체계') || clean === 'SYSTEM') return 1;
  if (clean.includes('위험요인') || clean === 'HAZARD') return 2;
  if (clean.includes('직책자') || clean.includes('임원') || clean.includes('책임자') || clean.includes('간부') || clean === 'OFFICER') return 3;
  if (clean.includes('재해') || clean.includes('감점') || clean === 'DISASTER') return 4;
  return 5;
}

/**
 * @function getAllStoredTemplateItems
 * @description 로컬 저장소 및 초기 파일 전체에서 템플릿 문항 정보들을 발굴하여 수집합니다.
 * @returns {ChecklistItem[]} 복사된 문항 템플릿 배열
 */
function getAllStoredTemplateItems(): ChecklistItem[] {
  logFunctionCall('getAllStoredTemplateItems');
  const list: ChecklistItem[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.includes('checklist_templates') || key.includes('checklist_template'))) {
        const stored = localStorage.getItem(key);
        if (stored) {
          try {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) {
              parsed.forEach((item: any) => {
                if (item && item.id) {
                  list.push(item);
                }
              });
            }
          } catch {
            // 무시
          }
        }
      }
    }
  } catch (err) {
    console.warn('[MIGRATION] Failed to extract templates from localStorage for migration:', err);
  }
  
  try {
    const initial = getInitialChecklist();
    if (Array.isArray(initial)) {
      list.push(...initial);
    }
  } catch (err) {
    console.warn('[MIGRATION] Failed to fetch initial checklist template:', err);
  }
  
  return list;
}

/**
 * @function convertItemsToSnapshotAndAnswers
 * @description ChecklistItem[] 데이터를 checklistSnapshot과 answers 객체 맵으로 정밀 양분 분리하며, 누락된 값 없이 모든 문항을 전체 보존합니다.
 * @param {ChecklistItem[]} items - 가공 대상이 되는 가용 체크리스트 문항 배열 
 * @returns {{ checklistSnapshot: SnapshotItem[], answers: Record<string, AnswerItemDetail> }} 가중 추출된 데이터 세트
 */
export function convertItemsToSnapshotAndAnswers(items: ChecklistItem[]): {
  checklistSnapshot: SnapshotItem[];
  answers: Record<string, AnswerItemDetail>;
} {
  logFunctionCall('convertItemsToSnapshotAndAnswers', { itemsCount: items?.length || 0 });

  const checklistSnapshot: SnapshotItem[] = [];
  const answers: Record<string, AnswerItemDetail> = {};

  if (!items || items.length === 0) {
    return { checklistSnapshot, answers };
  }

  items.forEach((item, index) => {
    const questionId = item.id || `q_${index}_${Date.now()}`;
    const anyItem = item as any;
    const mOrder = getMajorCategoryOrder(anyItem.division || anyItem.majorCategory || '기타');

    const targetDispNo = anyItem.displayNo ?? anyItem.no ?? (index + 1);
    const targetOrder = anyItem.order ?? anyItem.no ?? (index + 1);
    const targetQNo = anyItem.questionNo ?? anyItem.no ?? (index + 1);
    const targetSOrder = anyItem.sortOrder ?? anyItem.no ?? (index + 1);

    checklistSnapshot.push({
      id: anyItem.id,
      questionId,
      no: anyItem.no ?? targetDispNo,
      displayNo: targetDispNo,
      questionNo: targetQNo,
      sortOrder: targetSOrder,
      order: targetOrder,
      majorCategory: anyItem.majorCategory || anyItem.division || '기타',
      subCategory: anyItem.subCategory || anyItem.subDivision || '',
      item: anyItem.item || anyItem.question || '',
      criteria: anyItem.criteria || '',
      scoreOptions: anyItem.scoreOptions,
      maxScore: anyItem.maxScore ?? Math.max(anyItem.scoreOptions?.우수 ?? 4, anyItem.scoreOptions?.보통 ?? 2, anyItem.scoreOptions?.미흡 ?? 0),
      required: anyItem.required !== undefined ? anyItem.required : true,
      useYn: anyItem.useYn !== undefined ? anyItem.useYn : true,

      // 구형 필드 호환용 데이터 바인딩
      title: anyItem.question || anyItem.item || '',
      description: anyItem.criteria || '',
      middleCategory: anyItem.subDivision || anyItem.subCategory || '',
      smallCategory: anyItem.detailDivision || '',
      scoreGood: anyItem.scoreOptions?.우수 ?? 4,
      scoreNormal: anyItem.scoreOptions?.보통 ?? 2,
      scoreBad: anyItem.scoreOptions?.미흡 ?? 0,
      majorCategoryId: `cat_${encodeURIComponent(anyItem.division || anyItem.majorCategory || 'etc')}`,
      middleCategoryId: `mid_${encodeURIComponent(anyItem.subDivision || anyItem.subCategory || 'etc')}`,
      smallCategoryId: `small_${encodeURIComponent(anyItem.detailDivision || 'etc')}`,
      majorOrder: mOrder,
      middleOrder: targetOrder,
      smallOrder: targetOrder,
    } as any);

    let mappedGrade: 'good' | 'normal' | 'bad' | null = null;
    if (item.selectedAnswer === '우수') mappedGrade = 'good';
    else if (item.selectedAnswer === '보통') mappedGrade = 'normal';
    else if (item.selectedAnswer === '미흡') mappedGrade = 'bad';

    const currentScore = item.selectedAnswer
      ? item.scoreOptions?.[item.selectedAnswer] ?? 0
      : 0;

    answers[questionId] = {
      questionId,
      selectedAnswer: item.selectedAnswer ?? null,
      selectedGrade: mappedGrade,
      score: currentScore,
      comment: item.comment ?? '',
      auditOpinion: item.comment ?? '',
      requirement: item.requirement ?? '',
      actionRequired: item.requirement ?? '',
      improvementPhoto: item.improvementPhoto ?? null,
      attachments: item.improvementPhoto ? [item.improvementPhoto] : [],
      riskControlPhotos: item.riskControlPhotos ?? [],
      updatedAt: new Date().toISOString()
    } as any;
  });

  return { checklistSnapshot, answers };
}

/**
 * @function convertSnapshotAndAnswersToItems
 * @description 저장된 스냅샷과 답변들을 바탕으로 ChecklistItem[]를 안정적으로 복원합니다.
 * @param {SnapshotItem[]} snapshot - 스냅샷 정보
 * @param {Record<string, AnswerItemDetail>} [answers] - 답변 객체 맵
 * @returns {ChecklistItem[]} 화면에 사용할 문항 정보 배열
 */
export function convertSnapshotAndAnswersToItems(
  snapshot: SnapshotItem[],
  answers?: Record<string, AnswerItemDetail>
): ChecklistItem[] {
  logFunctionCall('convertSnapshotAndAnswersToItems', { 
    snapshotCount: snapshot?.length || 0,
    answersCount: answers ? Object.keys(answers).length : 0
  });

  if (!snapshot || snapshot.length === 0) {
    return [];
  }

  const rawItems = snapshot.map((snap, index) => {
    const qId = snap.questionId || (snap as any).id;
    const ans = answers ? answers[qId] : undefined;

    let selectedAnswer: '우수' | '보통' | '미흡' | null = null;
    if (ans) {
      const rawAns = (ans as any).selectedAnswer 
        ?? ans.selectedGrade 
        ?? (ans as any).evaluationResult 
        ?? (ans as any).rating
        ?? (ans as any).grade
        ?? (ans as any).result
        ?? (ans as any).answer
        ?? (typeof ans === 'string' ? ans : null);
      selectedAnswer = normalizeInspectionAnswer(rawAns);
    }

    const resolvedDisplayNo = snap.displayNo ?? (snap as any).no ?? snap.order ?? (index + 1);

    const scoreOpts = (snap as any).scoreOptions ?? {
      우수: snap.scoreGood ?? 4,
      보통: snap.scoreNormal ?? 2,
      미흡: snap.scoreBad ?? 0
    };

    const maxSc = (snap as any).maxScore ?? Math.max(scoreOpts.우수, scoreOpts.보통, scoreOpts.미흡);

    if (!selectedAnswer && ans && typeof (ans as any).score === 'number') {
      const sc = (ans as any).score;
      if (sc === (scoreOpts.우수 ?? 4) || sc >= maxSc) selectedAnswer = '우수';
      else if (sc === (scoreOpts.보통 ?? 2)) selectedAnswer = '보통';
      else if (sc === (scoreOpts.미흡 ?? 0) || sc === 0) selectedAnswer = '미흡';
    }

    return {
      id: qId,
      division: snap.majorCategory || (snap as any).majorCategory || '기타',
      subDivision: snap.middleCategory || (snap as any).subCategory || '',
      detailDivision: snap.smallCategory || '',
      question: snap.title || (snap as any).item || '',
      criteria: (snap as any).description || (snap as any).criteria || '',
      maxScore: maxSc,
      scoreOptions: scoreOpts,
      selectedAnswer,
      comment: ans ? (('comment' in ans) ? (ans as any).comment : ans.auditOpinion) : '',
      requirement: ans ? (('requirement' in ans) ? (ans as any).requirement : ans.actionRequired) : '',
      improvementPhoto: ans ? (('improvementPhoto' in ans) ? (ans as any).improvementPhoto : ((ans.attachments && ans.attachments.length > 0) ? ans.attachments[0] : '')) : '',
      riskControlPhotos: ans && (ans as any).riskControlPhotos ? (ans as any).riskControlPhotos : [],
      no: resolvedDisplayNo,
      useYn: (snap as any).useYn !== undefined ? (snap as any).useYn : true,
      required: (snap as any).required !== undefined ? (snap as any).required : true,
      displayNo: resolvedDisplayNo,
      questionNo: snap.questionNo ?? (snap as any).questionNo ?? snap.order ?? (index + 1),
      sortOrder: snap.sortOrder ?? (snap as any).sortOrder ?? snap.order ?? (index + 1),
      order: snap.order ?? (index + 1)
    };
  });

  return normalizeChecklistOrder(rawItems);
}

/**
 * @function migrateLegacyRecord
 * @description 이전 레거시 기록들의 문항 정보들을 스냅샷과 정렬화 보완하도록 복구합니다.
 * @param {InspectionRecord} record - 로드된 점검 기록 레코드
 * @returns {InspectionRecord} 정규화 보완된 점검 기록 레코드
 */
export function migrateLegacyRecord(record: InspectionRecord): InspectionRecord {
  logFunctionCall('migrateLegacyRecord', { recordId: record.id });
  
  const allTemplates = getAllStoredTemplateItems();

  let currentSnapshot = record.checklistSnapshot || [];
  let currentAnswers = record.answers || {};

  if (!record.checklistSnapshot || record.checklistSnapshot.length === 0) {
    const converted = convertItemsToSnapshotAndAnswers(record.items || []);
    currentSnapshot = converted.checklistSnapshot;
    currentAnswers = converted.answers;
  }

  let needsRepreserving = false;
  const migratedSnapshot = currentSnapshot.map((snap, idx) => {
    const matchedTemplate = allTemplates.find(t => t.id === snap.questionId);
    
    const displayNo = snap.displayNo ?? (matchedTemplate ? (matchedTemplate.displayNo ?? matchedTemplate.no) : snap.order);
    const order = snap.order ?? (matchedTemplate ? (matchedTemplate.order ?? matchedTemplate.no) : (idx + 1));
    const questionNo = snap.questionNo ?? (matchedTemplate ? (matchedTemplate.questionNo ?? matchedTemplate.no) : snap.order);
    const sortOrder = snap.sortOrder ?? (matchedTemplate ? (matchedTemplate.sortOrder ?? matchedTemplate.no) : snap.order);

    const updatedSnap = {
      ...snap,
      displayNo: displayNo !== undefined ? displayNo : (idx + 1),
      order: order !== undefined ? order : (idx + 1),
      questionNo: questionNo !== undefined ? questionNo : (idx + 1),
      sortOrder: sortOrder !== undefined ? sortOrder : (idx + 1)
    };

    if (
      snap.displayNo !== updatedSnap.displayNo ||
      snap.order !== updatedSnap.order ||
      snap.questionNo !== updatedSnap.questionNo ||
      snap.sortOrder !== updatedSnap.sortOrder
    ) {
      needsRepreserving = true;
    }

    return updatedSnap;
  });

  const migrated: InspectionRecord = {
    ...record,
    checklistSnapshot: migratedSnapshot,
    answers: currentAnswers
  };

  if (needsRepreserving) {
    logEvent('MIGRATION_補正', `Completed legacy displayNo repair on record: ${record.id}`);
  }

  return migrated;
}
