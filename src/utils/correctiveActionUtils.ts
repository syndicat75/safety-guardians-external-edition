/**
 * @file correctiveActionUtils.ts
 * @description 개선조치(Action Item) 생성 및 필터링 기준을 관리하는 공통 유틸리티 모듈입니다.
 *              체크리스트의 "현장 개선요구사항"이 없거나 placeholder인 경우를 제외하는 강력한 기준을 정의합니다.
 */

import { ChecklistItem, ImprovementAction, ImprovementStatus, InspectionRecord } from '../types';
import { logFunctionCall } from './logger';
import { WORKPLACES } from '../data/workplaces';
import { matchWorkplace } from './userImportMatcher';
import { APP_CONFIG } from '../config';

/**
 * 전달받은 문자열이 실제 유효한 현장 개선요구사항 텍스트인지 판별합니다.
 * 빈 문자열이거나 placeholder 문구인 경우 false를 반환합니다.
 * 
 * @param {unknown} value 검증할 개선요구사항 값
 * @returns {boolean} 유효한 개선요구사항 텍스트인지 여부
 */
export function hasActionRequiredText(value: unknown): boolean {
  logFunctionCall('hasActionRequiredText', { value: typeof value === 'string' ? `${value.substring(0, 30)}...` : value });

  if (typeof value !== 'string') return false;

  const text = value.trim();

  if (!text) return false;

  // 필터링 대상이 되는 무효한 placeholder 목록
  const invalidPlaceholders = [
    '-',
    '--',
    '---',
    '없음',
    '없음.',
    '해당없음',
    '해당 없음',
    '해당사항없음',
    '해당사항 없음',
    '해당 사항 없음',
    '해당 사항없음',
    '지적사항 없음',
    '지적사항없음',
    '지적 사항 없음',
    '특이사항 없음',
    '특이사항없음',
    '특이 사항 없음',
    '이상 없음',
    '이상없음',
    '이상 유무 없음',
    '특이사항 없음.',
    '지적사항 없음.',
    '이상 없음.',
    '권고 사항 미지정',
    '권고사항 미지정',
    '개선 필요사항 없음',
    '개선필요사항 없음',
    '조치사항 없음',
    '조치사항없음',
    '조치 사항 없음',
    '조치 필요사항 없음',
    '개선 필요사항 추가 기술 요망',
    '미입력',
    '확인 필요',
    '조치 필요',
    '내용 없음',
    '내용없음',
    '비고 없음',
    '비고없음',
    '정상',
    '양호',
    '우수',
    '적합',
    'N/A',
    'n/a',
    'NA',
    'na',
    'null',
    'undefined',
    '공란'
  ];

  // 공백 소거 텍스트
  const noSpaceText = text.replace(/\s+/g, '').toLowerCase();

  // 대소문자 구분 없이 무효한 패턴에 해당하거나, 양끝 공백이 소거된 텍스트가 포함되는지 비교
  const lowerText = text.toLowerCase();
  if (invalidPlaceholders.some(p => {
    const lowerP = p.toLowerCase();
    const noSpaceP = lowerP.replace(/\s+/g, '');
    return lowerText === lowerP || text === p || noSpaceText === noSpaceP;
  })) {
    return false;
  }

  return true;
}

/**
 * ChecklistItem 객체로부터 가능한 개선요구사항 관련 모든 필드를 우선순위대로 스캔하여 가져옵니다.
 * 
 * @param {ChecklistItem} item 평가 체크리스트 단일 문항 객체
 * @returns {string} 추출된 개선요구사항 텍스트
 */
export function getActionRequiredText(item: ChecklistItem): string {
  logFunctionCall('getActionRequiredText', { itemId: item?.id });

  if (!item) return '';

  return (
    item.requirement ||
    (item as any).actionRequired ||
    (item as any).improvementRequirement ||
    (item as any).improvementRequired ||
    (item as any).improvementAction ||
    (item as any).correctiveAction ||
    (item as any).requiredAction ||
    (item as any).actionPlan ||
    (item as any).improvementComment ||
    ''
  ).trim();
}

/**
 * 체크리스트 내부 평가 등급 정규화 타입
 */
export type NormalizedChecklistEvaluation = "good" | "normal" | "poor" | "unknown";

/**
 * 체크리스트 입력/저장 시 사용되는 다양한 형태의 평가 등급 문자열을 표준화된 코드("good" | "normal" | "poor" | "unknown")로 정규화합니다.
 * 
 * @param {unknown} value 평가 등급 값
 * @returns {NormalizedChecklistEvaluation} 정규화된 평가 등급
 */
export function normalizeChecklistEvaluation(value: unknown): NormalizedChecklistEvaluation {
  logFunctionCall('normalizeChecklistEvaluation', { rawValue: value });
  const normalized = String(value || "").trim().toLowerCase();

  if (["양호", "good", "satisfactory", "pass", "우수", "적합"].includes(normalized)) {
    return "good";
  }

  if (["보통", "normal", "average", "ordinary"].includes(normalized)) {
    return "normal";
  }

  if (["불량", "poor", "bad", "unsatisfactory", "fail", "미흡", "부적합", "개선필요"].includes(normalized)) {
    return "poor";
  }

  return "unknown";
}

/**
 * 현장개선요구사항(Action Required) 텍스트에서 특수 공백, 줄바꿈, 다중 공백 등을 정제하여 유효 문자열을 추출합니다.
 * 
 * @param {unknown} value 입력받은 개선요구사항 값
 * @returns {string} 정규화된 개선요구사항 문자열
 */
export function normalizeImprovementRequirement(value: unknown): string {
  logFunctionCall('normalizeImprovementRequirement', { valueType: typeof value });
  if (typeof value !== "string") {
    return "";
  }
  return value
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 체크리스트 문항에 대해 개선요청서(ImprovementAction)가 자동 생성되어야 하는지 판별합니다.
 * - 평가 결과가 '불량'인 경우: 항상 생성 대상 (요구사항 텍스트 여부 불문)
 * - 평가 결과가 '보통'인 경우: 현장개선요구사항 텍스트가 유효하게 입력된 경우에만 생성 대상
 * - 평가 결과가 '보통'이지만 현장개선요구사항이 비어 있는 경우: 생성 대상 아님
 * - 평가 결과가 '양호'인 경우: 생성 대상 아님
 * 
 * @param {any} item 평가 체크리스트 단일 문항 객체 또는 호환 객체
 * @returns {boolean} 개선요청서 자동 생성 대상 여부
 */
export function shouldCreateImprovementRequest(item: any): boolean {
  logFunctionCall('shouldCreateImprovementRequest', { itemId: item?.id || item?.itemId });
  if (!item) return false;

  const evaluation = normalizeChecklistEvaluation(
    item.evaluation ??
    item.rating ??
    item.result ??
    item.selectedAnswer ??
    item.answer
  );

  const rawText = getActionRequiredText(item);
  const improvementText = normalizeImprovementRequirement(rawText);
  const hasText = hasActionRequiredText(improvementText);

  const isPoor = evaluation === "poor" || (item.score === 0 && evaluation !== "good" && evaluation !== "normal");
  const isNormalWithRequirement = evaluation === "normal" && hasText;

  const shouldCreate = isPoor || isNormalWithRequirement;

  console.info("[IMPROVEMENT_REQUEST_ELIGIBILITY]", {
    itemId: item.id || item.itemId || item.checklistItemId,
    evaluation,
    hasImprovementRequirement: hasText,
    shouldCreate
  });

  return shouldCreate;
}

/**
 * 단일 ChecklistItem에 대해 개선조치관리 대상을 새로 생성해야 하는지 여부를 판별합니다.
 * shouldCreateImprovementRequest 공통 검증 로직으로 연결됩니다.
 * 
 * @param {ChecklistItem} item 평가 체크리스트 단일 문항 객체
 * @returns {boolean} 개선조치 생성 대상 여부
 */
export function shouldCreateCorrectiveActionFromItem(item: ChecklistItem): boolean {
  logFunctionCall('shouldCreateCorrectiveActionFromItem', { itemId: item?.id, answer: item?.selectedAnswer });
  return shouldCreateImprovementRequest(item);
}

/**
 * 사업장명에서 앞쪽 일련번호(예: "4 ", "24 ", "1 ") 및 권역 표기 등을 제거하여
 * 화면에 순수하게 표시될 깔끔한 사업장 이름을 반환합니다.
 * 
 * 예:
 * "4 제4사업장" -> "제4사업장"
 * "24 제24사업장" -> "제24사업장"
 * "[수도권] 1 제1사업장" -> "제1사업장"
 * 
 * @param {string | undefined | null} rawName 가공할 원본 사업장 문자열
 * @returns {string} 화면 표시용 정제된 사업장명
 */
export function formatDisplayWorkplaceName(rawName?: string | null): string {
  if (!rawName) return '';
  return String(rawName)
    .trim()
    .replace(/^\[.*?\]\s*/, '') // [경인권역] 등 권역 접두사 제거
    .replace(/^[0-9]+\s*/, '')   // 4 , 24  등 번호 접두사 제거
    .trim();
}

export interface NormalizedWorkplaceIdentity {
  workplaceId: string;
  workplaceName: string;
  displayName: string;
  canonicalWorkplaceId: string;
}

/**
 * 임의의 사업장 ID 문자열 또는 번호 접두사('24 제24사업장', 'W24', '24', 24 등)를 표준 숫자 ID('24')로 정규화합니다.
 */
export function normalizeWorkplaceIdString(raw: string | number | undefined | null): string {
  if (raw === undefined || raw === null) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';

  // 1. W 접두사 (예: W24, W04, w24)
  const wMatch = trimmed.match(/^W(\d+)$/i);
  if (wMatch) {
    return String(parseInt(wMatch[1], 10));
  }

  // 2. 순수 숫자 문자열 (예: "24", "4", "04")
  if (/^\d+$/.test(trimmed)) {
    return String(parseInt(trimmed, 10));
  }

  // 3. 번호 접두사 포함 사업장명 (예: "24 제24사업장", "4 제4사업장", "1 제1사업장")
  const leadMatch = trimmed.match(/^(\d+)\s+/);
  if (leadMatch) {
    return String(parseInt(leadMatch[1], 10));
  }

  // 4. WORKPLACES 마스터 매칭 (전 29개 사업장 공통 적용)
  const matched = WORKPLACES.find(w => 
    w.id.toUpperCase() === trimmed.toUpperCase() ||
    w.name === trimmed ||
    w.name.replace(/^\d+\s*/, '') === trimmed ||
    w.name.includes(trimmed) ||
    trimmed.includes(w.name.replace(/^\d+\s*/, ''))
  );
  if (matched) {
    const mNum = matched.name.match(/^(\d+)/);
    if (mNum) return String(parseInt(mNum[1], 10));
    return matched.id.replace(/^W0?/i, '');
  }

  return trimmed;
}

/**
 * 사업장 엔티티, 사용자 객체 또는 임의의 소스로부터 표준화된 canonicalWorkplaceId를 반환합니다.
 * 
 * 우선순위:
 * 1. source.canonicalWorkplaceId
 * 2. source.workplaceId
 * 3. source.siteId
 * 4. source.businessId
 * 5. source.plantId
 * 
 * ID가 없거나 불분명한 레거시 데이터에 한해서만:
 * - 이름(source.workplaceName / source.siteName / source.name 등) 또는 계정 ID(site24 등)
 *   기반으로 사업장 마스터(WORKPLACES)를 조회하여 표준 ID를 복구합니다.
 * 
 * 예:
 * - "24 제24사업장" -> "24"
 * - "제24사업장" -> "24"
 * - "W24" -> "24"
 * - 24 / "24" -> "24"
 * - { id: "site24", role: "site", siteName: "24 제2공장" } -> "24"
 */
export function getCanonicalWorkplaceId(source: any): string {
  if (!source) return '';

  if (typeof source === 'string' || typeof source === 'number') {
    return normalizeWorkplaceIdString(source);
  }

  // 1. canonicalWorkplaceId 명시적 지정 확인
  if (source.canonicalWorkplaceId && String(source.canonicalWorkplaceId).trim()) {
    return normalizeWorkplaceIdString(source.canonicalWorkplaceId);
  }

  // 2. 우선순위: workplaceId -> siteId -> businessId -> plantId
  const candidateId = (
    source.workplaceId ??
    source.siteId ??
    source.businessId ??
    source.plantId
  );

  const invalidPlaceholders = ['미지정 사업장', '지정되지 않음', '사업장 미지정', '미지정', '미확인 사업장', 'N/A', 'n/a', 'unknown', ''];
  if (candidateId !== undefined && candidateId !== null) {
    const rawCandidate = String(candidateId).trim();
    if (rawCandidate && !invalidPlaceholders.includes(rawCandidate)) {
      const normalized = normalizeWorkplaceIdString(rawCandidate);
      if (normalized) return normalized;
    }
  }

  // 3. ID가 없는 경우: sourceInspectionId / inspectionId 기반 원천 점검기록 조회
  const sourceId = source.sourceInspectionId || source.inspectionId;
  if (sourceId && typeof localStorage !== 'undefined') {
    try {
      const localStored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
      if (localStored) {
        const list = JSON.parse(localStored);
        if (Array.isArray(list)) {
          const matchedInsp = list.find((insp: any) => insp && insp.id === sourceId);
          if (matchedInsp) {
            const inspId = matchedInsp.workplaceId || matchedInsp.siteId;
            if (inspId) {
              const normalized = normalizeWorkplaceIdString(inspId);
              if (normalized) return normalized;
            }
            if (matchedInsp.workplaceName) {
              const normalized = normalizeWorkplaceIdString(matchedInsp.workplaceName);
              if (normalized) return normalized;
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. 이름 기반 마스터 매칭 (fallback)
  const candidateName = (
    source.workplaceName ??
    source.siteName ??
    source.workplace ??
    source.site ??
    source.name
  );

  if (candidateName && typeof candidateName === 'string') {
    const trimmedName = candidateName.trim();
    if (trimmedName && !invalidPlaceholders.includes(trimmedName)) {
      const normalized = normalizeWorkplaceIdString(trimmedName);
      if (normalized) return normalized;
    }
  }

  // 5. 사용자 계정 ID 기반 fallback (e.g. site24 -> 24, 하위 호환)
  if (source.id && typeof source.id === 'string') {
    const siteAccountMatch = source.id.match(/^site(\d+)$/i);
    if (siteAccountMatch) {
      return String(parseInt(siteAccountMatch[1], 10));
    }
  }

  return '';
}

/**
 * 개선조치 객체로부터 표준화된 사업장 식별 정보(workplaceId, workplaceName, displayName, canonicalWorkplaceId)를 산출합니다.
 * 
 * 우선순위:
 * 1. workplaceId / siteId / businessId / plantId (고유 식별자 우선)
 * 2. sourceInspectionId / inspectionId 기반 원본 점검기록 조회
 * 3. workplaceName 기반 WORKPLACES 마스터 매칭
 * 
 * 정규화 특징:
 * - Number/String 타입 불일치 해결 (4 vs "4" vs "W04")
 * - displayName에는 절대로 "4 제4사업장"처럼 앞쪽 숫자가 붙지 않고 "제4사업장", "제24사업장"으로 표시됨.
 * - canonicalWorkplaceId는 권한 판정 및 필터링용 표준 ID("24", "4")로 제공됨.
 */
export function normalizeWorkplaceIdentity(
  action: Partial<ImprovementAction> | undefined | null,
  inspectionMap?: Map<string, any>,
  scheduleMap?: Map<string, any>
): NormalizedWorkplaceIdentity {
  if (!action) {
    return { workplaceId: '', workplaceName: '미확인 사업장', displayName: '미확인 사업장', canonicalWorkplaceId: '' };
  }

  // 1. 고유 사업장 ID 후보 수집 (우선순위: workplaceId -> siteId -> businessId -> plantId)
  const candidateId = (
    action.workplaceId ||
    (action as any).siteId ||
    (action as any).businessId ||
    (action as any).plantId ||
    ''
  );
  const rawId = String(candidateId || '').trim();

  // 2. ID를 기반으로 WORKPLACES 마스터 매칭
  if (rawId) {
    // 2-A. 정확한 ID 일치 (예: 'W04', 'W24')
    const matchedDirect = WORKPLACES.find(w => w.id.toUpperCase() === rawId.toUpperCase());
    if (matchedDirect) {
      return {
        workplaceId: matchedDirect.id,
        workplaceName: matchedDirect.name,
        displayName: formatDisplayWorkplaceName(matchedDirect.name),
        canonicalWorkplaceId: normalizeWorkplaceIdString(matchedDirect.id)
      };
    }

    // 2-B. 숫자 ID 처리 (예: '4' 또는 4 -> 'W04', '24' -> 'W24')
    const numericPart = rawId.replace(/^W/i, '').trim();
    if (numericPart && !isNaN(Number(numericPart))) {
      const paddedId = 'W' + numericPart.padStart(2, '0');
      const matchedPadded = WORKPLACES.find(w => w.id === paddedId);
      if (matchedPadded) {
        return {
          workplaceId: matchedPadded.id,
          workplaceName: matchedPadded.name,
          displayName: formatDisplayWorkplaceName(matchedPadded.name),
          canonicalWorkplaceId: String(parseInt(numericPart, 10))
        };
      }
    }
  }

  // 3. sourceInspectionId / inspectionId 기반 원본 점검기록 조회
  const sourceId = action.sourceInspectionId || action.inspectionId;
  if (sourceId) {
    let sourceInsp = inspectionMap?.get(sourceId);
    if (!sourceInsp && typeof localStorage !== 'undefined') {
      try {
        const localStored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
        if (localStored) {
          const list = JSON.parse(localStored);
          if (Array.isArray(list)) {
            sourceInsp = list.find((insp: any) => insp.id === sourceId);
          }
        }
      } catch (e) {
        // ignore
      }
    }
    if (sourceInsp) {
      const canonical = resolveCanonicalInspectionWorkplace(sourceInsp, scheduleMap);
      if (canonical.workplaceId && canonical.workplaceName !== '미확인 사업장') {
        return {
          workplaceId: canonical.workplaceId,
          workplaceName: canonical.workplaceName,
          displayName: formatDisplayWorkplaceName(canonical.workplaceName),
          canonicalWorkplaceId: normalizeWorkplaceIdString(canonical.workplaceId)
        };
      }
    }
  }

  // 4. workplaceName 기반 WORKPLACES 마스터 매칭
  const rawWpName = String(action.workplaceName || '').trim();
  const invalidPlaceholders = ['미지정 사업장', '지정되지 않음', '사업장 미지정', '미지정', '미확인 사업장', 'N/A', 'n/a', ''];
  if (rawWpName && !invalidPlaceholders.includes(rawWpName)) {
    const matchedByName = matchWorkplace(rawWpName);
    if (matchedByName) {
      return {
        workplaceId: matchedByName.id,
        workplaceName: matchedByName.name,
        displayName: formatDisplayWorkplaceName(matchedByName.name),
        canonicalWorkplaceId: normalizeWorkplaceIdString(matchedByName.id)
      };
    }
    const cleanDisplay = formatDisplayWorkplaceName(rawWpName);
    return {
      workplaceId: rawId || '',
      workplaceName: rawWpName,
      displayName: cleanDisplay || rawWpName,
      canonicalWorkplaceId: normalizeWorkplaceIdString(rawId || rawWpName)
    };
  }

  // 5. fallback: 일반화된 ID 및 이름 기반 정규화
  const fallbackCanonicalId = normalizeWorkplaceIdString(rawId || rawWpName);
  return {
    workplaceId: rawId,
    workplaceName: rawWpName || '미확인 사업장',
    displayName: formatDisplayWorkplaceName(rawWpName) || (rawId ? `${rawId} 사업장` : '미확인 사업장'),
    canonicalWorkplaceId: fallbackCanonicalId
  };
}

export type NormalizedActionStatus = ImprovementStatus;

/**
 * 레거시 완료 계열 상태값 목록 (trim + lowercase 기준 비교)
 */
export const LEGACY_COMPLETED_STATUSES = [
  '최종완료',
  '조치완료',
  '완료',
  'completed',
  'done',
  'closed',
  'approved',
  '결재완료'
] as const;

/**
 * 로컬 시간대 기준 오늘 날짜를 YYYY-MM-DD 문자열로 반환합니다.
 *
 * @returns {string} 로컬 기준 YYYY-MM-DD 날짜 문자열
 */
export function getLocalTodayYMD(): string {
  logFunctionCall('correctiveActionUtils.getLocalTodayYMD');
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 상태 문자열이 완료 계열('최종완료', '조치완료', '완료', 'completed', 'done', 'closed', 'approved', '결재완료')인지 판별합니다.
 * 오직 상태 문자열(trim/lowercase)만 검증하며, 조치완료일이나 사진 존재 여부로 완료를 추정하지 않습니다.
 *
 * @param {unknown} status 검증할 상태 값
 * @returns {boolean} 완료 계열 상태 여부
 */
export function isCompletedActionStatus(status: unknown): boolean {
  logFunctionCall('correctiveActionUtils.isCompletedActionStatus', { status });
  const raw = String(status ?? '').trim().toLowerCase();
  if (!raw) return false;
  return (LEGACY_COMPLETED_STATUSES as readonly string[]).includes(raw);
}

/**
 * 임의의 상태 문자열을 표준 워크플로 상태(ImprovementStatus)로 정규화합니다.
 * 기한초과 여부를 상태값에 섞지 않으며, 원시 완료 계열 문자열만 완료 상태로 매핑합니다.
 *
 * @param {unknown} status 원본 상태 문자열
 * @returns {ImprovementStatus} 정규화된 워크플로 상태
 */
export function normalizeWorkflowStatusString(status: unknown): ImprovementStatus {
  logFunctionCall('correctiveActionUtils.normalizeWorkflowStatusString', { status });
  const raw = String(status ?? '').trim();
  const lower = raw.toLowerCase();

  if (!raw) return '접수';
  if (raw === '조치완료') return '조치완료';
  if (isCompletedActionStatus(raw)) return '최종완료';
  if (raw === '검토중' || lower === 'reviewing' || lower === 'review') return '검토중';
  if (raw === '반려' || raw === '보완' || lower === 'returned' || lower === 'rejected') return '반려';
  if (raw === '조치중' || raw === '진행중' || lower === 'in_progress' || lower === 'progress') return '조치중';
  if (raw === '기한초과' || lower === 'overdue') return '기한초과';
  if (raw === '접수' || lower === 'received' || lower === 'open' || lower === 'pending') return '접수';

  return '접수';
}

/**
 * 병합 및 중복 제거 시 사용할 워크플로 상태 진행 우선순위를 반환합니다.
 *
 * @param {unknown} status 비교할 상태 값
 * @returns {number} 우선순위 점수 (높을수록 진행/완료된 상태)
 */
export function getWorkflowStatusPriority(status: unknown): number {
  logFunctionCall('correctiveActionUtils.getWorkflowStatusPriority', { status });
  const normalized = normalizeWorkflowStatusString(status);
  switch (normalized) {
    case '최종완료':
      return 6;
    case '조치완료':
      return 5;
    case '검토중':
      return 4;
    case '반려':
      return 3;
    case '조치중':
      return 2;
    case '접수':
    case '기한초과':
    default:
      return 1;
  }
}

/**
 * 개선조치 건이 완료 상태인지 여부를 판별하는 단일 진실 공급원(SSOT) 함수입니다.
 *
 * @param {Partial<ImprovementAction> | undefined | null} action 개선조치 엔티티
 * @returns {boolean} 완료 상태 여부
 */
export function isActionCompleted(action: Partial<ImprovementAction> | undefined | null): boolean {
  logFunctionCall('correctiveActionUtils.isActionCompleted', { actionId: action?.id, status: action?.status });
  if (!action) return false;
  return isCompletedActionStatus(action.status);
}

/**
 * 개선조치 건의 기한경과 여부를 화면/통계용 파생 상태로 판별하는 SSOT 함수입니다.
 * 완료 상태('최종완료', '조치완료', 레거시 완료 상태)이거나 삭제된 건은 절대 기한초과로 판정하지 않습니다.
 * '검토중' 상태여도 기한이 지났다면 파생 기한경과(true)를 반환하되, 원본 workflow status는 변경하지 않습니다.
 *
 * @param {Partial<ImprovementAction> | undefined | null} action 개선조치 엔티티
 * @param {string} [todayYMD] 기준 일자 (YYYY-MM-DD, 기본값: 로컬 오늘)
 * @returns {boolean} 파생 기한경과 여부
 */
export function isActionOverdue(
  action: Partial<ImprovementAction> | undefined | null,
  todayYMD?: string
): boolean {
  logFunctionCall('correctiveActionUtils.isActionOverdue', { actionId: action?.id, status: action?.status, dueDate: action?.dueDate });
  if (!action || action.isDeleted) return false;
  if (isActionCompleted(action)) return false;

  const rawLower = String(action.status ?? '').trim().toLowerCase();
  if (rawLower === '기한초과' || rawLower === 'overdue') {
    return true;
  }

  if (action.dueDate) {
    const trimmedDue = String(action.dueDate).trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedDue)) {
      const refToday = todayYMD || getLocalTodayYMD();
      return trimmedDue < refToday;
    }
  }

  return false;
}

/**
 * 워크플로 상태와 파생 기한경과 여부를 결합해 화면 표시용 배지 라벨을 반환합니다.
 * 예: status='검토중', overdue=true -> '검토중 · 기한경과'
 *
 * @param {unknown} status 워크플로 상태
 * @param {boolean} overdue 파생 기한경과 여부
 * @returns {string} 화면 표시용 상태 라벨
 */
export function formatActionStatusWithOverdue(status: unknown, overdue: boolean): string {
  logFunctionCall('correctiveActionUtils.formatActionStatusWithOverdue', { status, overdue });
  const normalized = normalizeWorkflowStatusString(status);
  if (isCompletedActionStatus(normalized)) {
    return normalized;
  }
  if (normalized === '기한초과') {
    return '기한초과';
  }
  return overdue ? `${normalized} · 기한경과` : normalized;
}

/**
 * 개선조치의 영속 워크플로 상태(workflow status)만 안전하게 정규화합니다.
 * - dueDate 경과를 이유로 persisted status를 '기한초과'로 변형하지 않습니다.
 * - '검토중', '조치중', '반려', '접수' 및 기존 DB의 '기한초과' 원본을 그대로 보존합니다.
 * - 완료 계열 문자열('최종완료', '조치완료', '완료', 'completed', 'done', 'closed', 'approved', '결재완료')은 완료로 인식합니다.
 * - actionCompletedDate / completionPhotos / actionContent 존재만으로 '최종완료'로 자동 승격하지 않습니다.
 *
 * @param {ImprovementAction} action 정규화 대상 개선조치 엔티티
 * @returns {NormalizedActionStatus} 정규화된 영속 워크플로 상태
 */
export function normalizeImprovementActionStatus(action: ImprovementAction): NormalizedActionStatus {
  logFunctionCall('correctiveActionUtils.normalizeImprovementActionStatus', { actionId: action?.id, status: action?.status });
  if (!action) return '접수';

  const rawStatus = String(action.status || '').trim();
  const sLower = rawStatus.toLowerCase();

  // 1. 완료 상태 판정 (오직 status 문자열만 기준 — 날짜/사진/내용 기반 자동완료 금지)
  if (rawStatus === '조치완료') {
    return '조치완료';
  }
  if (isCompletedActionStatus(rawStatus)) {
    return '최종완료';
  }

  // 2. 검토중 / 반려 / 조치중 / 접수 / 기존 DB raw '기한초과' 보존 (dueDate 기반 변형 금지)
  if (rawStatus === '검토중' || sLower === 'reviewing' || sLower === 'review') {
    return '검토중';
  }
  if (rawStatus === '반려' || rawStatus === '보완' || sLower === 'returned' || sLower === 'rejected') {
    return '반려';
  }
  if (rawStatus === '조치중' || sLower === 'in_progress' || sLower === 'progress' || rawStatus === '진행중') {
    return '조치중';
  }
  if (rawStatus === '기한초과' || sLower === 'overdue') {
    return '기한초과';
  }
  if (rawStatus === '접수' || sLower === 'received' || sLower === 'open' || sLower === 'pending') {
    return '접수';
  }

  // 3. status 자체가 비어 있는 레거시 레코드에 한해 담당자/조치내용 유무로 최소 추론
  if (!rawStatus && (action.assignee || (action as any).assigneeId || action.actionContent)) {
    return '조치중';
  }

  return '접수';
}

/**
 * 실시간 트래커와 경영진 보고서가 공유하는 단일 진실 공급원(Single Source of Truth) 함수입니다.
 * 개선조치(ImprovementAction) 목록 중 유효한 건들만 필터링하고 중복 제거, 워크플로 상태, 파생 기한경과(derivedOverdue) 및 사업장 정규화를 적용합니다.
 *
 * @param {ImprovementAction[]} actions 검사 대상 개선조치 원본 목록
 * @returns {ImprovementAction[]} 유효하게 정제 및 정규화된 개선조치 데이터 목록
 */
export function getValidImprovementActions(actions: ImprovementAction[]): ImprovementAction[] {
  logFunctionCall('correctiveActionUtils.getValidImprovementActions', { totalActionsCount: actions?.length });

  if (!Array.isArray(actions)) return [];

  // 1. 중복 제거 (동일 (inspectionId, itemId) 또는 고유 ID 기준 최신/최고 진척도 레코드 단일화)
  const deduped = deduplicateImprovementActions(actions);

  // 2. 비즈니스 유효성 검증 필터링
  const valid = deduped.filter(action => isValidImprovementAction(action) && !action.isDeleted);

  // 3. 워크플로 상태 정규화, 파생 기한경과 산출 및 사업장 ID/표시명 표준 정규화 적용
  const todayYMD = getLocalTodayYMD();
  return valid.map(action => {
    const stdStatus = normalizeImprovementActionStatus(action);
    const derivedOverdue = isActionOverdue({ ...action, status: stdStatus }, todayYMD);
    const wpIdentity = normalizeWorkplaceIdentity(action);

    const primaryId = (
      action.id ||
      (action as any).improvementActionId ||
      (action as any).actionId ||
      (action as any)['document.id'] ||
      (action as any).documentId ||
      (action as any).docId ||
      (action as any)._id ||
      ''
    );

    return {
      ...action,
      id: primaryId || action.id,
      status: stdStatus,
      workflowStatus: stdStatus,
      derivedOverdue,
      canonicalWorkplaceId: wpIdentity.canonicalWorkplaceId || getCanonicalWorkplaceId(action),
      workplaceId: wpIdentity.workplaceId || action.workplaceId,
      siteId: wpIdentity.workplaceId || action.siteId,
      businessId: wpIdentity.workplaceId || action.businessId,
      workplaceName: wpIdentity.displayName, // 화면 표시용은 항상 번호 없는 "제4사업장", "제24사업장"
      canonicalWorkplaceName: wpIdentity.workplaceName,
      displayWorkplaceName: wpIdentity.displayName
    };
  });
}

export interface ImprovementDebugStats {
  trackerTotal: number;
  executiveReportTotal: number;
  completed: number;
  inProgress: number;
  overdue: number;
  invalidWorkplace: number;
  invalidFinding: number;
  duplicateCount: number;
}

/**
 * 트래커와 경영진 보고서 간 데이터 일치성을 콘솔에서 검증하기 위한 디버그 통계 산출 함수
 *
 * @param {ImprovementAction[]} rawActions 검사 대상 개선조치 원본 목록
 * @returns {ImprovementDebugStats} 집계 통계 객체
 */
export function analyzeImprovementActionsDebug(rawActions: ImprovementAction[]): ImprovementDebugStats {
  logFunctionCall('correctiveActionUtils.analyzeImprovementActionsDebug', { count: rawActions?.length });
  if (!Array.isArray(rawActions)) {
    return {
      trackerTotal: 0,
      executiveReportTotal: 0,
      completed: 0,
      inProgress: 0,
      overdue: 0,
      invalidWorkplace: 0,
      invalidFinding: 0,
      duplicateCount: 0
    };
  }

  // 1. 중복 건수
  const deduped = deduplicateImprovementActions(rawActions);
  const duplicateCount = rawActions.length - deduped.length;

  // 2. 무효 지적사항 및 무효 사업장 건수
  let invalidFinding = 0;
  let invalidWorkplace = 0;

  deduped.forEach(action => {
    if (action.isDeleted) return;
    const findingText = getImprovementFindingText(action);
    if (!findingText || !hasActionRequiredText(findingText)) {
      invalidFinding++;
    }
    const wpIdentity = normalizeWorkplaceIdentity(action);
    if (!wpIdentity.workplaceId || wpIdentity.displayName === '미확인 사업장') {
      invalidWorkplace++;
    }
  });

  // 3. 유효 정규화 건수 (SSOT 완료/기한경과 판정 공통 사용)
  const validActions = getValidImprovementActions(rawActions);
  const total = validActions.length;

  let completed = 0;
  let overdue = 0;
  let inProgress = 0;

  validActions.forEach(a => {
    if (isActionCompleted(a)) {
      completed++;
    } else if (isActionOverdue(a)) {
      overdue++;
    } else {
      inProgress++;
    }
  });

  return {
    trackerTotal: total,
    executiveReportTotal: total,
    completed,
    inProgress,
    overdue,
    invalidWorkplace,
    invalidFinding,
    duplicateCount
  };
}

/**
 * @function extractActionRequiredItems
 * @description 점검표의 items와 answers를 전수 조사하여 개선요청서 생성 대상(불량 항목 또는 개선요구사항이 등록된 보통 항목) 항목을 추출합니다.
 *              이 함수는 개선요청서(ActionPlanReport)와 개선조치관리 동기화(syncImprovementActionsFromInspection)에서 공통 소스오브트루스로 활용됩니다.
 * @param {any} inspection 점검 기록 객체
 * @returns {any[]} 개선요구/조치사항 대상 항목 리스트 (ChecklistItem 및 sync용 필드 양방향 호환)
 */
export function extractActionRequiredItems(inspection: any): any[] {
  logFunctionCall('correctiveActionUtils.extractActionRequiredItems', { inspectionId: inspection?.id });
  
  if (!inspection) return [];

  const results = [];
  const items = Array.isArray(inspection.items) ? inspection.items : [];
  const answers = inspection.answers || {};

  for (const item of items) {
    if (!item) continue;
    const itemId = item.id || item.itemId || item.checklistItemId;
    const answer = answers[itemId] || item.answer || {};

    const actionRequired = normalizeImprovementRequirement(
      answer.actionRequired ||
      answer.improvementRequired ||
      answer.correctiveAction ||
      item.actionRequired ||
      item.improvementRequired ||
      item.correctiveAction ||
      item.requirement ||
      ""
    );

    const auditOpinion = (
      answer.auditOpinion ||
      answer.opinion ||
      item.auditOpinion ||
      item.opinion ||
      item.comment ||
      ""
    ).trim();

    const rating =
      answer.rating ||
      answer.result ||
      item.rating ||
      item.result ||
      item.selectedAnswer ||
      "";

    const score = answer.score ?? item.score;

    const candidateItem = {
      ...item,
      id: itemId,
      itemId,
      checklistItemId: itemId,
      rating,
      evaluation: rating,
      selectedAnswer: rating,
      actionRequired,
      requirement: actionRequired,
      score,
      auditOpinion,
    };

    if (!shouldCreateImprovementRequest(candidateItem)) {
      continue;
    }

    results.push({
      itemId,
      id: itemId, // ChecklistItem 호환용
      checklistItemId: itemId,

      category: item.category || item.division || '',
      majorCategory: item.majorCategory || item.division || '',
      subCategory: item.subCategory || item.subDivision || '',
      detailCategory: item.detailCategory || item.detailDivision || '',

      division: item.division || item.category || item.majorCategory || '', // ChecklistItem 호환용
      subDivision: item.subDivision || item.subCategory || '', // ChecklistItem 호환용
      detailDivision: item.detailDivision || item.detailCategory || '', // ChecklistItem 호환용
      question: item.question || item.questionText || item.title || item.itemName || item.name || '', // ChecklistItem 호환용
      questionText: item.questionText || item.title || item.itemName || item.name || item.question || '',
      itemTitle: item.title || item.itemName || item.questionText || item.question || '',

      auditOpinion,
      comment: auditOpinion || item.comment || '', // ChecklistItem 호환용
      requirement: actionRequired || item.requirement || '', // ChecklistItem 호환용
      actionRequired,

      rating,
      selectedAnswer: (rating === '미흡' || rating === '우수' || rating === '보통' || rating === '불량' || rating === '양호') ? rating : (item.selectedAnswer || null), // ChecklistItem 호환용
      score,

      riskControlPhotos:
        answer.riskControlPhotos ||
        item.riskControlPhotos ||
        [],
      improvementPhoto: item.improvementPhoto || '', // ChecklistItem 호환용
    });
  }

  return results;
}

/**
 * @function hasActionRequired
 * @description 문항에 실제 개선 조치가 필요한지 판별합니다.
 *              shouldCreateImprovementRequest 공통 검증으로 일관되게 판단합니다.
 * @param {any} item - ChecklistItem 또는 ChecklistItem과 호환되는 데이터 객체
 * @returns {boolean} 실제 개선 조치가 기입되었는지 여부
 */
export function hasActionRequired(item: any): boolean {
  logFunctionCall('correctiveActionUtils.hasActionRequired', { itemId: item?.id });
  if (!item) return false;
  return shouldCreateImprovementRequest(item);
}

/**
 * @function shouldShowImprovementRequest
 * @description 개선요청서 데이터(ImprovementAction)를 화면에 렌더링할지 여부를 최종 결정합니다.
 *              - actionRequired 또는 improvementRequirement 값이 공란이 아님 (trim 적용)
 *              - isActive가 false가 아님 (값이 undefined이거나 true여야 함, 즉 !== false)
 *              - status가 deleted 또는 cancelled가 아님
 *              - isDeleted가 true가 아님
 * @param {any} request - ImprovementAction 객체
 * @param {boolean} [allowDeleted=false] - 소프트 삭제된 건도 예외로 허용할지 여부 (관리자의 휴지통 뷰 지원용)
 * @returns {boolean} 표시 가능 여부 (true면 표시, false면 숨김)
 */
export function shouldShowImprovementRequest(request: any, allowDeleted: boolean = false): boolean {
  logFunctionCall('correctiveActionUtils.shouldShowImprovementRequest', { requestId: request?.id, allowDeleted });
  if (!request) return false;

  // 1. 공란 체크 (trim() 적용)
  const reqText = (
    request.requirement ||
    request.actionRequired ||
    request.improvementRequirement ||
    request.improvementAction ||
    request.correctiveAction ||
    ''
  ).trim();

  if (!hasActionRequiredText(reqText)) {
    return false;
  }

  const statusLower = String(request.status || '').toLowerCase();
  const isDeletedRecord =
    request.isDeleted === true ||
    Boolean(request.deletedAt) ||
    statusLower === 'deleted';

  // 2. isActive 체크
  // 일반 목록에서는 명시적 비활성(false)을 차단하지만,
  // 관리자 삭제목록(allowDeleted=true)에서는 소프트삭제 문서가 isActive=false로 저장되므로
  // 해당 문서를 복원 UI에서 볼 수 있도록 허용합니다.
  if (request.isActive === false && !(allowDeleted && isDeletedRecord)) {
    return false;
  }

  // 3. status 체크 (일반 목록에서는 deleted / cancelled 차단)
  if (!allowDeleted && (statusLower === 'deleted' || statusLower === 'cancelled')) {
    return false;
  }

  // 4. isDeleted / deletedAt 체크
  if (!allowDeleted && isDeletedRecord) {
    return false;
  }

  return true;
}

/**
 * 개선조치 레코드에서 실제 지적사항 또는 개선요구 사항 텍스트를 우선순위대로 추출합니다.
 * 
 * @param {ImprovementAction} action 개선조치 객체
 * @returns {string} 추출된 지적사항 텍스트
 */
export function getImprovementFindingText(action: ImprovementAction): string {
  logFunctionCall('correctiveActionUtils.getImprovementFindingText', { actionId: action?.id });
  if (!action) return "";
  return String(
    action.requirement ??
    (action as any).actionRequired ??
    (action as any).actionRequiredText ??
    (action as any).improvementRequirement ??
    (action as any).improvementRequired ??
    (action as any).improvementAction ??
    (action as any).correctiveAction ??
    (action as any).finding ??
    (action as any).findingText ??
    (action as any).issue ??
    (action as any).deficiency ??
    (action as any).requestContent ??
    (action as any).findingContent ??
    (action as any).correctiveActionRequest ??
    ""
  ).trim();
}

/**
 * 개선조치 레코드가 비즈니스 규칙 및 사양 상 유효한지 검증합니다.
 * 
 * @param {ImprovementAction} action 검증할 개선조치 객체
 * @returns {boolean} 유효한 개선조치인지 여부
 */

/**
 * 2026-Q4 누락 백필 도입 직후 잘못 생성된 과거 Q3 '순수 접수' 산출물을 탐지합니다.
 * 기존 Q3 완료/진행 문서는 절대 해당하지 않도록 조건을 보수적으로 제한합니다.
 */
export function isHistoricalBackfillArtifact(action: ImprovementAction): boolean {
  if (!action) return false;

  const quarterRaw = String(action.quarter || '').toUpperCase().replace(/\s+/g, '');
  const isQ3 =
    quarterRaw.includes('2026') &&
    (quarterRaw.includes('Q3') || quarterRaw.includes('3분기') || quarterRaw.includes('3Q'));
  if (!isQ3) return false;

  const actionId = String(action.id || '').trim();
  if (!/^IMP_/i.test(actionId)) return false;

  const sourceType = String((action as any).sourceType || '').trim();
  const sourceMenu = String((action as any).sourceMenu || '').trim();
  if (sourceType !== 'fieldChecklist' && sourceMenu !== '현장점검기록') return false;

  if (normalizeWorkflowStatusString(action.status) !== '접수') return false;

  const createdAtMs = new Date(String(action.createdAt || '')).getTime();
  const cutoffMs = new Date('2026-11-12T15:00:00.000Z').getTime(); // 2026-11-13 00:00 KST
  if (!Number.isFinite(createdAtMs) || createdAtMs < cutoffMs) return false;

  const hasProgress = Boolean(
    String(action.assignee || '').trim() ||
    String(action.department || '').trim() ||
    String(action.dueDate || '').trim() ||
    String(action.actionContent || '').trim() ||
    String(action.remarks || '').trim() ||
    String(action.reviewComment || '').trim() ||
    action.actionCompletedDate ||
    action.finalCompletedDate ||
    action.completedAt ||
    action.closedAt ||
    (action as any).approvedAt ||
    (Array.isArray(action.completionPhotos) && action.completionPhotos.length > 0) ||
    (Array.isArray(action.actionPhotos) && action.actionPhotos.length > 0)
  );
  if (hasProgress) return false;

  return (action as any).backfillGenerated === true ||
    Boolean(action.inspectionId || (action as any).sourceInspectionId);
}

export function isValidImprovementAction(action: ImprovementAction): boolean {
  logFunctionCall('correctiveActionUtils.isValidImprovementAction', { actionId: action?.id });
  if (!action) return false;

  if (isHistoricalBackfillArtifact(action)) {
    console.warn('[HISTORICAL_BACKFILL_ARTIFACT_FILTERED]', {
      id: action.id,
      workplaceName: action.workplaceName,
      quarter: action.quarter,
      createdAt: action.createdAt,
      inspectionId: action.inspectionId
    });
    return false;
  }

  const primaryId = (
    action.id ||
    (action as any).improvementActionId ||
    (action as any).actionId ||
    (action as any)['document.id'] ||
    (action as any).documentId ||
    (action as any).docId ||
    (action as any)._id ||
    ''
  );
  if (!primaryId) {
    // 고유 ID가 없는 레거시 데이터는 점검 연결(inspectionId)과 문항(itemId/questionId)이 존재할 때만 허용
    const hasLegacySource = Boolean(action.inspectionId || (action as any).sourceInspectionId) && Boolean(action.itemId || (action as any).questionId);
    if (!hasLegacySource) return false;
  }
  
  // 사업장 ID/이름 또는 원본 점검 연결 중 하나 이상 존재해야 함 (점검 연결 시 normalizeWorkplaceIdentity가 사업장 복구)
  const hasWorkplaceOrInspection =
    Boolean((action as any).siteId) ||
    Boolean((action as any).workplaceId) ||
    Boolean((action as any).businessId) ||
    Boolean((action as any).plantId) ||
    Boolean(action.workplaceName) ||
    Boolean(action.inspectionId) ||
    Boolean((action as any).sourceInspectionId);

  if (!hasWorkplaceOrInspection) return false;

  if (
    action.isDeleted === true ||
    action.deletedAt ||
    String(action.status).toLowerCase() === 'deleted'
  ) {
    return false;
  }

  const statusLower = String(action.status || '').toLowerCase();
  if (
    statusLower === "draft" ||
    statusLower === "temporary" ||
    statusLower === "cancelled" ||
    statusLower === "local_only" ||
    statusLower === "pending_creation"
  ) {
    return false;
  }

  const findingText = getImprovementFindingText(action);
  if (!findingText || !hasActionRequiredText(findingText)) {
    return false;
  }

  const hasSource =
    Boolean(action.inspectionId) ||
    Boolean((action as any).requestId) ||
    Boolean((action as any).checklistRecordId) ||
    Boolean((action as any).sourceInspectionId) ||
    Boolean((action as any).sourceKey) ||
    Boolean((action as any).sourceChecklistItemId);

  if (!hasSource) {
    return false;
  }

  return true;
}

/**
 * 개선조치 목록에서 중복 문서를 탐지·병합하여 단일화합니다.
 * - (inspectionId, itemId) 조합이 모두 존재하는 경우 동일한 원천 문항으로 간주하여 중복 제거합니다.
 * - 기존 완료/진행 중인 문서가 후발 빈 '접수' 문서나 소프트삭제 문서에 의해 밀리지 않도록
 *   활성 여부 -> 워크플로 상태 우선순위 -> 완료 증적 점수 -> 수정 시각 순으로 대표 문서를 선정합니다.
 * (주의: 본 함수는 메모리/렌더링용 중복 식별·정규화만 수행하며 Firestore 원격 문서를 자동 삭제하지 않습니다.)
 *
 * @param {ImprovementAction[]} actions 중복 제거 대상 개선조치 목록
 * @returns {ImprovementAction[]} 중복 제거된 개선조치 목록
 */
export function deduplicateImprovementActions(actions: ImprovementAction[]): ImprovementAction[] {
  logFunctionCall('correctiveActionUtils.deduplicateImprovementActions', { count: actions?.length });
  if (!Array.isArray(actions)) return [];
  const map = new Map<string, ImprovementAction>();

  const getCompletionEvidenceScore = (act: ImprovementAction): number => {
    return (
      (act.finalCompletedDate ? 4 : 0) +
      (act.completedAt ? 3 : 0) +
      (act.closedAt ? 3 : 0) +
      ((act as any).approvedAt ? 3 : 0) +
      (act.actionCompletedDate ? 2 : 0) +
      (Array.isArray(act.completionPhotos) ? act.completionPhotos.length : 0) +
      (Array.isArray(act.actionPhotos) ? act.actionPhotos.length : 0) +
      (act.actionContent ? 2 : 0) +
      (act.assignee ? 1 : 0)
    );
  };

  const pickPreferredAction = (existing: ImprovementAction, candidate: ImprovementAction, inspId: string, itemId: string): ImprovementAction => {
    // 1. 비삭제(활성) 문서 우선
    const existingActive = existing.isDeleted ? 0 : 1;
    const candidateActive = candidate.isDeleted ? 0 : 1;
    if (candidateActive !== existingActive) {
      return candidateActive > existingActive ? candidate : existing;
    }

    // 2. 워크플로 상태 우선순위 ('최종완료' > '조치완료' > '검토중' > '반려' > '조치중' > '접수'/'기한초과')
    const existingPriority = getWorkflowStatusPriority(existing.status);
    const candidatePriority = getWorkflowStatusPriority(candidate.status);
    if (candidatePriority !== existingPriority) {
      return candidatePriority > existingPriority ? candidate : existing;
    }

    // 3. 완료 증적 및 조치 내용 완성도 우선
    const existingEvidence = getCompletionEvidenceScore(existing);
    const candidateEvidence = getCompletionEvidenceScore(candidate);
    if (candidateEvidence !== existingEvidence) {
      return candidateEvidence > existingEvidence ? candidate : existing;
    }

    // 4. 최신 타임스탬프 우선
    const existingTime = new Date(existing.updatedAt ?? existing.createdAt ?? 0).getTime() || 0;
    const currentTime = new Date(candidate.updatedAt ?? candidate.createdAt ?? 0).getTime() || 0;
    if (currentTime !== existingTime) {
      return currentTime > existingTime ? candidate : existing;
    }

    // 5. 표준 결정적 ID(IMP_${inspectionId}_${itemId}) 우선
    if (inspId && itemId) {
      const canonicalDocId = `IMP_${inspId}_${itemId}`;
      if (candidate.id === canonicalDocId && existing.id !== canonicalDocId) {
        return candidate;
      }
    }

    return existing;
  };

  for (const action of actions) {
    if (!action) continue;

    // 1. 실제 개선조치 고유 ID 추출
    const rawUniqueId = (
      action.id ||
      (action as any).improvementActionId ||
      (action as any).actionId ||
      (action as any)['document.id'] ||
      (action as any).documentId ||
      (action as any).docId ||
      (action as any)._id ||
      ''
    );
    const primaryId = typeof rawUniqueId === 'string' ? rawUniqueId.trim() : String(rawUniqueId || '').trim();

    // 2. 원천 점검/문항 식별자 추출 (동일 (inspectionId, itemId) 중복 생성 문서 탐지)
    const inspectionId = String(
      action.inspectionId ||
      (action as any).sourceInspectionId ||
      (action as any).checklistRecordId ||
      ''
    ).trim();

    const itemId = String(
      action.itemId ||
      (action as any).checklistItemId ||
      (action as any).sourceChecklistItemId ||
      (action as any).questionId ||
      ''
    ).trim();

    let key = '';
    if (inspectionId && itemId) {
      key = `SOURCE_PAIR:${inspectionId}::${itemId}`;
    } else if (primaryId) {
      key = `ACTION_ID:${primaryId}`;
    } else {
      const findingText = getImprovementFindingText(action).trim();
      const siteOrWorkplace = String(
        (action as any).workplaceId ||
        (action as any).siteId ||
        (action as any).businessId ||
        action.workplaceName ||
        ''
      ).trim();

      key = `LEGACY_FALLBACK:${siteOrWorkplace}_${inspectionId}_${itemId}_${findingText}`;
    }

    if (!key || key === 'LEGACY_FALLBACK:___') continue;

    const normalizedAction = (!action.id && primaryId) ? { ...action, id: primaryId } : action;
    const existing = map.get(key);

    if (!existing) {
      map.set(key, normalizedAction);
      continue;
    }

    map.set(key, pickPreferredAction(existing, normalizedAction, inspectionId, itemId));
  }

  const pairDeduped = [...map.values()];

  /**
   * 레거시 완료 문서와 후발 백필 '접수' 문서가 itemId 체계 변경 때문에 SOURCE_PAIR로 묶이지 못한 경우를
   * 화면/집계에서 한 번 더 안전하게 단일화합니다.
   *
   * 안전 조건:
   * - 동일 사업장 + 동일 분기 + 동일 문항명 + 동일 개선요구사항
   * - 정확히 2건만 존재
   * - 한쪽은 진행/완료 증적이 있고, 다른 한쪽은 담당자/조치내용/사진/완료일이 전혀 없는 순수 '접수'
   *
   * 위 조건을 모두 만족할 때에만 기존 진행/완료 문서를 우선합니다.
   * 동일 문구의 반복 지적이 실제로 여러 번 발생한 경우까지 합치지 않도록 3건 이상 그룹은 자동 병합하지 않습니다.
   */
  const normalizeSemanticText = (value: unknown): string =>
    String(value || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[.,;:!?()[\]{}"'“”‘’·ㆍ\-_/\\]/g, '');

  const normalizeQuarterKey = (value: unknown): string => {
    const raw = String(value || '').trim();
    const ko = raw.match(/(20\d{2})\s*년?\s*([1-4])\s*분기/);
    if (ko) return `${ko[1]}-Q${ko[2]}`;
    const q = raw.toUpperCase().match(/(20\d{2})\s*[-_/]?\s*Q([1-4])/);
    if (q) return `${q[1]}-Q${q[2]}`;
    return raw.toUpperCase().replace(/\s+/g, '');
  };

  const getSemanticFingerprint = (act: ImprovementAction): string => {
    const wp = getCanonicalWorkplaceId(act);
    const quarter = normalizeQuarterKey(act.quarter);
    const question = normalizeSemanticText(
      (act as any).checklistQuestion ||
      (act as any).questionText ||
      act.question ||
      ''
    );
    const finding = normalizeSemanticText(getImprovementFindingText(act));

    if (!wp || !quarter || !question || !finding) return '';
    return `SEMANTIC:${wp}::${quarter}::${question}::${finding}`;
  };

  const isPristineReception = (act: ImprovementAction): boolean => {
    const status = normalizeWorkflowStatusString(act.status);
    if (status !== '접수') return false;

    return !Boolean(
      String(act.assignee || '').trim() ||
      String(act.actionContent || '').trim() ||
      act.actionCompletedDate ||
      act.finalCompletedDate ||
      act.completedAt ||
      act.closedAt ||
      (act as any).approvedAt ||
      (Array.isArray(act.completionPhotos) && act.completionPhotos.length > 0) ||
      (Array.isArray(act.actionPhotos) && act.actionPhotos.length > 0)
    );
  };

  const semanticGroups = new Map<string, ImprovementAction[]>();
  const noSemanticKey: ImprovementAction[] = [];

  for (const action of pairDeduped) {
    const semanticKey = getSemanticFingerprint(action);
    if (!semanticKey) {
      noSemanticKey.push(action);
      continue;
    }
    const group = semanticGroups.get(semanticKey) || [];
    group.push(action);
    semanticGroups.set(semanticKey, group);
  }

  const semanticDeduped: ImprovementAction[] = [...noSemanticKey];

  for (const group of semanticGroups.values()) {
    if (group.length !== 2) {
      semanticDeduped.push(...group);
      continue;
    }

    const [a, b] = group;
    const aPristine = isPristineReception(a);
    const bPristine = isPristineReception(b);
    const aProgress = !aPristine && (getWorkflowStatusPriority(a.status) > 1 || getCompletionEvidenceScore(a) > 0);
    const bProgress = !bPristine && (getWorkflowStatusPriority(b.status) > 1 || getCompletionEvidenceScore(b) > 0);

    if ((aPristine && bProgress) || (bPristine && aProgress)) {
      const preferred = pickPreferredAction(a, b, '', '');
      console.warn('[IMPROVEMENT_SEMANTIC_DUPLICATE_SUPPRESSED]', {
        keptId: preferred.id,
        suppressedId: preferred.id === a.id ? b.id : a.id,
        keptStatus: preferred.status,
        suppressedStatus: preferred.id === a.id ? b.status : a.status,
        workplaceId: getCanonicalWorkplaceId(preferred),
        quarter: preferred.quarter
      });
      semanticDeduped.push(preferred);
      continue;
    }

    semanticDeduped.push(...group);
  }

  return semanticDeduped;
}

/**
 * 개선조치 저장 전 필수 값 존재 및 유효성 위반 여부를 검증합니다.
 * 
 * @param {ImprovementAction} action 저장할 개선조치 객체
 * @returns {string[]} 발생한 유효성 검증 오류 메시지 배열
 */
export function validateImprovementActionBeforeSave(action: ImprovementAction): string[] {
  logFunctionCall('correctiveActionUtils.validateImprovementActionBeforeSave', { actionId: action?.id });
  const errors: string[] = [];

  if (!action.id) {
    errors.push("개선조치 ID가 없습니다.");
  }

  const siteId = (action as any).siteId || (action as any).workplaceId || (action as any).businessId || action.workplaceName;
  if (!siteId) {
    errors.push("사업장 식별 정보가 없습니다.");
  }

  if (!getImprovementFindingText(action)) {
    errors.push("지적사항 또는 개선요청 내용이 공란입니다.");
  }

  return errors;
}

/**
 * 아무런 유효 데이터가 기입되지 않아 정리 대상이 되는 완전 빈 개선조치 레코드인지 판별합니다.
 * 정상 데이터가 삭제되지 않도록 지적사항, 조치내용, 담당자, 사진, 완료일자 등이 모두 없는 경우에만 true를 반환합니다.
 * 
 * @param {ImprovementAction} action 판별할 개선조치 객체
 * @returns {boolean} 완전 빈 레코드인지 여부
 */
export function isClearlyEmptyImprovementAction(action: ImprovementAction): boolean {
  logFunctionCall('correctiveActionUtils.isClearlyEmptyImprovementAction', { actionId: action?.id });
  if (!action) return true;

  const findingText = getImprovementFindingText(action);

  const actionText = String(
    action.actionContent ??
    (action as any).actionContent ??
    (action as any).correctiveAction ??
    (action as any).completionContent ??
    ""
  ).trim();

  const hasPhotos =
    (Array.isArray((action as any).photos) && (action as any).photos.length > 0) ||
    (Array.isArray(action.completionPhotos) && action.completionPhotos.length > 0) ||
    (Array.isArray(action.inspectionPhotos) && action.inspectionPhotos.length > 0) ||
    Boolean(action.inspectionPhoto);

  const hasAssignee =
    Boolean(action.assignee) ||
    Boolean((action as any).assigneeId) ||
    Boolean((action as any).assigneeName);

  const hasDueDate =
    Boolean(action.dueDate);

  const hasHistory =
    Array.isArray((action as any).history) &&
    (action as any).history.length > 0;

  return (
    !findingText &&
    !actionText &&
    !hasPhotos &&
    !hasAssignee &&
    !hasDueDate &&
    !hasHistory
  );
}

/**
 * 점검기록(InspectionRecord) 데이터로부터 정밀 검증된 표준 사업장(workplaceId, workplaceName) 정보 세트를 산출합니다.
 * 
 * 우선순위 규정:
 * 0순위: inspection.inspectionPlanId 또는 scheduleId가 존재하고 scheduleMap에서 계획을 찾을 수 있으면 해당 사업장 정보.
 * 1순위: inspection.workplaceId 가 WORKPLACES 마스터에 존재하면 해당 사업장.
 * 2순위: inspection.siteId 가 WORKPLACES 마스터에 존재하면 해당 사업장.
 * 3순위: workplaceName/siteName을 WORKPLACES 마스터와 매칭.
 * 4순위: 매칭 실패 시 원본 문자열 또는 '미확인 사업장'.
 * 
 * Conflict Logging: ID 기반 사업장과 Name 기반 사업장이 충돌 시 console.warn([INSPECTION_WORKPLACE_CONFLICT]) 출력 및 hasConflict=true 설정.
 */
export function resolveCanonicalInspectionWorkplace(
  inspection: Partial<InspectionRecord> | any,
  scheduleMap?: Map<string, any>
): { workplaceId: string; workplaceName: string; hasConflict?: boolean } {
  logFunctionCall('correctiveActionUtils.resolveCanonicalInspectionWorkplace', { inspectionId: inspection?.id });

  if (!inspection) {
    return { workplaceId: '', workplaceName: '미확인 사업장', hasConflict: false };
  }

  const planId = (inspection.inspectionPlanId || inspection.scheduleId || '').trim();
  const rawWpId = (inspection.workplaceId || '').trim();
  const rawSiteId = (inspection.siteId || '').trim();
  const rawWpName = (inspection.workplaceName || inspection.siteName || '').trim();

  // 0순위: inspectionPlanId 또는 scheduleId 기반 inspection_schedules 매칭
  if (planId && scheduleMap && scheduleMap.has(planId)) {
    const sched = scheduleMap.get(planId);
    if (sched) {
      const schedWpId = (sched.workplaceId || sched.siteId || '').trim();
      const schedWpName = (sched.workplaceName || sched.siteName || '').trim();
      
      const matchedSched = WORKPLACES.find(w => w.id === schedWpId) || matchWorkplace(schedWpName);
      if (matchedSched) {
        const nameMatch = rawWpName ? matchWorkplace(rawWpName) : null;
        const hasConflict = (rawWpId && rawWpId !== matchedSched.id) || (nameMatch && nameMatch.id !== matchedSched.id);
        if (hasConflict) {
          console.warn('[INSPECTION_WORKPLACE_CONFLICT]', {
            inspectionId: inspection.id,
            planId,
            scheduleWorkplaceId: schedWpId,
            scheduleWorkplaceName: schedWpName,
            rawWorkplaceId: rawWpId,
            rawWorkplaceName: rawWpName,
            canonicalWorkplaceId: matchedSched.id,
            canonicalWorkplaceName: matchedSched.name
          });
        }
        return {
          workplaceId: matchedSched.id,
          workplaceName: matchedSched.name,
          hasConflict: Boolean(hasConflict)
        };
      }
    }
  }

  // 1순위: inspection.workplaceId 가 WORKPLACES 마스터에 존재하면 해당 사업장
  if (rawWpId) {
    const matchedByWpId = WORKPLACES.find(w => w.id === rawWpId);
    if (matchedByWpId) {
      const nameMatch = rawWpName ? matchWorkplace(rawWpName) : null;
      const hasConflict = nameMatch && nameMatch.id !== matchedByWpId.id;
      if (hasConflict) {
        console.warn('[INSPECTION_WORKPLACE_CONFLICT]', {
          inspectionId: inspection.id,
          matchedBy: 'workplaceId',
          rawWorkplaceId: rawWpId,
          rawWorkplaceName: rawWpName,
          canonicalWorkplaceId: matchedByWpId.id,
          canonicalWorkplaceName: matchedByWpId.name
        });
      }
      return {
        workplaceId: matchedByWpId.id,
        workplaceName: matchedByWpId.name,
        hasConflict: Boolean(hasConflict)
      };
    }
  }

  // 2순위: inspection.siteId 가 WORKPLACES 마스터에 존재하면 해당 사업장
  if (rawSiteId) {
    const matchedBySiteId = WORKPLACES.find(w => w.id === rawSiteId);
    if (matchedBySiteId) {
      const nameMatch = rawWpName ? matchWorkplace(rawWpName) : null;
      const hasConflict = nameMatch && nameMatch.id !== matchedBySiteId.id;
      if (hasConflict) {
        console.warn('[INSPECTION_WORKPLACE_CONFLICT]', {
          inspectionId: inspection.id,
          matchedBy: 'siteId',
          rawSiteId,
          rawWorkplaceName: rawWpName,
          canonicalWorkplaceId: matchedBySiteId.id,
          canonicalWorkplaceName: matchedBySiteId.name
        });
      }
      return {
        workplaceId: matchedBySiteId.id,
        workplaceName: matchedBySiteId.name,
        hasConflict: Boolean(hasConflict)
      };
    }
  }

  // 3순위: workplaceName/siteName을 WORKPLACES 마스터와 매칭
  if (rawWpName) {
    const matchedByName = matchWorkplace(rawWpName);
    if (matchedByName) {
      return {
        workplaceId: matchedByName.id,
        workplaceName: matchedByName.name,
        hasConflict: false
      };
    }
  }

  // 4순위: 매칭 실패 시 fallback
  return {
    workplaceId: rawWpId || rawSiteId || '',
    workplaceName: rawWpName || '미확인 사업장',
    hasConflict: false
  };
}

/**
 * 개선요청사항의 표시용 사업장명을 규정된 우선순위에 맞춰 추출 및 반환합니다.
 * (화면 표시용 fallback 도우미 함수)
 * 
 * 우선순위:
 * 1) sourceInspectionId / inspectionId 기반 원본 점검기록 조회 -> resolveCanonicalInspectionWorkplace 사용
 * 2) action.workplaceId / siteId / businessId 기반 WORKPLACES 마스터 매칭 (ID 우선)
 * 3) action.workplaceName과 WORKPLACES 마스터 매칭
 * 4) action.workplaceName이 '미지정 사업장' 등 플레이스홀더가 아니면 사용
 * 5) 최후의 fallback: '미확인 사업장'
 * 
 * @param {Partial<ImprovementAction>} action 평가할 개선조치 객체
 * @param {Map<string, any>} [inspectionMap] 원본 점검기록 맵 (선택사항)
 * @param {Map<string, any>} [scheduleMap] 점검계획 맵 (선택사항)
 * @returns {string} 최종 표시용 사업장명
 */
export function resolveActionWorkplaceName(
  action: Partial<ImprovementAction> | undefined | null,
  inspectionMap?: Map<string, any>,
  scheduleMap?: Map<string, any>
): string {
  logFunctionCall('correctiveActionUtils.resolveActionWorkplaceName', { actionId: action?.id });

  if (!action) return '미확인 사업장';

  const identity = normalizeWorkplaceIdentity(action, inspectionMap, scheduleMap);
  return identity.displayName || '미확인 사업장';
}


