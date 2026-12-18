/**
 * @file divisionResolver.ts
 * @description 점검 문항의 대분류(Category/Division)를 정규화하고, 
 *              과거 스냅샷/아이템 간의 불일치를 복원하여 
 *              'SYSTEM' | 'HAZARD' | 'OFFICER' | 'UNCLASSIFIED' 의 표준 대분류로 통합 판정하는 공통 유틸리티 모듈입니다.
 */

import { ChecklistItem, InspectionRecord } from '../types';
import { logFunctionCall } from './logger';

export type CanonicalDivision = 'SYSTEM' | 'HAZARD' | 'OFFICER' | 'UNCLASSIFIED';

export const CANONICAL_DIVISION_LABELS: Record<CanonicalDivision, string> = {
  SYSTEM: '안전보건관리체계',
  HAZARD: '위험요인 파악 및 통제',
  OFFICER: '안전보건직책자평가',
  UNCLASSIFIED: '분류 확인 필요'
};

/**
 * 대분류 텍스트 정규화
 */
function cleanText(val: unknown): string {
  if (!val) return '';
  return String(val).trim().replace(/\s+/g, '').toLowerCase();
}

/**
 * 단일 텍스트/코드로부터 대분류 판정 (단순 판단)
 */
export function classifyDivisionText(text: string): CanonicalDivision | null {
  const clean = cleanText(text);
  if (!clean) return null;

  // 1. 위험요인 (HAZARD)
  if (
    clean.includes('위험요인') ||
    clean.includes('hazard') ||
    clean.includes('hazardidentification')
  ) {
    return 'HAZARD';
  }

  // 2. 안전보건관리체계 (SYSTEM)
  if (
    clean.includes('관리체계') ||
    clean.includes('managementsystem') ||
    clean === 'system' ||
    (clean.includes('체계') && !clean.includes('직책자'))
  ) {
    return 'SYSTEM';
  }

  // 3. 안전보건직책자평가 (OFFICER)
  if (
    clean.includes('직책자') ||
    clean.includes('safetypolicyevaluation') ||
    clean === 'officer'
  ) {
    return 'OFFICER';
  }

  return null;
}

/**
 * @function resolveCanonicalQuestionDivision
 * @description 1~5순위 복원 알고리즘을 사용하여 문항의 실제 표준 대분류를 판정합니다.
 * 
 * 우선순위:
 * 1순위: item.division
 * 2순위: item.majorCategory / item.categoryName
 * 3순위: record.questionSnapshot 내 동일 문항 ID의 categoryName
 * 4순위: record.checklistSnapshot 내 동일 문항 ID의 majorCategory
 * 5순위: 메타데이터 (dimensionType === 'role' or targetRoleCode)
 * 마지막: UNCLASSIFIED
 */
export function resolveCanonicalQuestionDivision(
  item: Partial<ChecklistItem> & { majorCategory?: string; categoryName?: string; dimensionType?: string; targetRoleCode?: string },
  record?: Partial<InspectionRecord>
): CanonicalDivision {
  // 1순위: item.division
  let match = classifyDivisionText(item?.division || '');
  if (match) return match;

  // 2순위: item.majorCategory 또는 item.categoryName
  match = classifyDivisionText(item?.majorCategory || item?.categoryName || '');
  if (match) return match;

  // 3순위 & 4순위: record 내 스냅샷 탐색
  const itemId = item?.id || (item as any)?.itemId || (item as any)?.questionId;
  if (record && itemId) {
    // 3순위: questionSnapshot
    const qSnap = Array.isArray((record as any).questionSnapshot) ? (record as any).questionSnapshot : [];
    const matchedQ = qSnap.find((q: any) => 
      q && (q.itemId === itemId || q.questionId === itemId || q.id === itemId)
    );
    if (matchedQ) {
      match = classifyDivisionText(matchedQ.categoryName || matchedQ.category || matchedQ.categoryId || '');
      if (match) return match;
    }

    // 4순위: checklistSnapshot
    const cSnap = Array.isArray(record.checklistSnapshot) ? record.checklistSnapshot : [];
    const matchedC = cSnap.find((c: any) =>
      c && (c.id === itemId || c.questionId === itemId || c.itemId === itemId)
    );
    if (matchedC) {
      match = classifyDivisionText(matchedC.majorCategory || (matchedC as any).division || '');
      if (match) return match;
    }
  }

  // 5순위: 메타데이터 확인 (역할평가)
  if (
    item?.dimensionType === 'role' ||
    Boolean(item?.targetRoleCode)
  ) {
    return 'OFFICER';
  }

  // 미분류 처리 및 경고 로그
  if ((import.meta as any).env?.DEV || typeof window !== 'undefined') {
    console.warn('[UNCLASSIFIED_INSPECTION_ITEM]', {
      inspectionId: record?.id,
      itemId,
      question: item?.question,
      division: item?.division,
      majorCategory: item?.majorCategory
    });
  }

  return 'UNCLASSIFIED';
}

/**
 * 대분류의 표준 한국어 명칭 반환
 */
export function getDivisionKoreanName(division: CanonicalDivision): string {
  return CANONICAL_DIVISION_LABELS[division] || '분류 확인 필요';
}

/**
 * 레코드 내 대분류 충돌 및 유실 항목 진단
 */
export interface DivisionConflictDiagnosis {
  inspectionId: string;
  workplaceName: string;
  itemId: string;
  question: string;
  itemDivision: string;
  itemMajorCategory: string;
  questionSnapshotCategory: string;
  checklistSnapshotCategory: string;
  resolvedDivision: CanonicalDivision;
  resolvedKoreanName: string;
}

export function diagnoseInspectionDivisionConflicts(inspections: Partial<InspectionRecord>[]): DivisionConflictDiagnosis[] {
  logFunctionCall('diagnoseInspectionDivisionConflicts', { totalCount: inspections?.length });
  const conflicts: DivisionConflictDiagnosis[] = [];

  if (!Array.isArray(inspections)) return conflicts;

  inspections.forEach(rec => {
    if (!rec) return;
    const rawItems = Array.isArray(rec.items) ? rec.items : [];
    const qSnap = Array.isArray((rec as any).questionSnapshot) ? (rec as any).questionSnapshot : [];
    const cSnap = Array.isArray(rec.checklistSnapshot) ? rec.checklistSnapshot : [];

    rawItems.forEach((item: any) => {
      const itemId = item.id || item.itemId || item.questionId;
      const matchedQ = qSnap.find((q: any) => q && (q.itemId === itemId || q.questionId === itemId || q.id === itemId));
      const matchedC = cSnap.find((c: any) => c && (c.id === itemId || c.questionId === itemId || c.itemId === itemId));

      const itemDiv = item.division || '';
      const itemMaj = item.majorCategory || '';
      const qCat = matchedQ?.categoryName || '';
      const cMaj = matchedC?.majorCategory || '';

      const resolved = resolveCanonicalQuestionDivision(item, rec);

      // 세 필드 중 하나라도 비어있거나 서로 다른 경우 충돌로 파악
      const values = [itemDiv, itemMaj, qCat, cMaj].filter(v => Boolean(v.trim()));
      const uniqueValues = new Set(values.map(v => cleanText(v)));

      if (uniqueValues.size > 1 || values.length < 2) {
        conflicts.push({
          inspectionId: rec.id || 'N/A',
          workplaceName: rec.workplaceName || 'N/A',
          itemId: itemId || 'N/A',
          question: item.question || matchedQ?.questionText || matchedC?.title || 'N/A',
          itemDivision: itemDiv,
          itemMajorCategory: itemMaj,
          questionSnapshotCategory: qCat,
          checklistSnapshotCategory: cMaj,
          resolvedDivision: resolved,
          resolvedKoreanName: getDivisionKoreanName(resolved)
        });

        console.warn('[INSPECTION_DIVISION_CONFLICT]', {
          inspectionId: rec.id,
          workplaceName: rec.workplaceName,
          itemId,
          question: item.question,
          itemDivision: itemDiv,
          itemMajorCategory: itemMaj,
          questionSnapshotCategory: qCat,
          checklistSnapshotCategory: cMaj,
          resolvedDivision: resolved,
          resolutionSource: 'resolveCanonicalQuestionDivision'
        });
      }
    });
  });

  return conflicts;
}
