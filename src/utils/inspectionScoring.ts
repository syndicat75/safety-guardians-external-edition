/**
 * @file inspectionScoring.ts
 * @description 점검표의 문항 배점, 적용/제외 문항, 100점 환산점수, 점수기준 등급 및 중대위험 강등을 포함한
 *              통일된 표준 공통 점수/등급 산정 엔진 모듈입니다.
 */

import { ChecklistItem, InspectionRecord } from '../types';
import { logFunctionCall } from './logger';
import { resolveCanonicalQuestionDivision, getDivisionKoreanName } from './divisionResolver';
import { 
  normalizeInspectionGrade, 
  getWorkplaceGradeLabel as getGradeLabelFromPolicy,
  resolveUnifiedWorkplaceGrade 
} from './inspectionGrade';

/**
 * 기본 등급 정책 상수 (2026.1 버전)
 */
export const DEFAULT_GRADE_POLICY = {
  excellentMinimumRate: 90,
  normalMinimumRate: 80,
  criticalOverrideEnabled: true,
  version: "2026.1"
} as const;

export type ScoreBasedGrade = 'excellent' | 'normal' | 'poor' | 'unscored';
export type FinalInspectionGrade = 'excellent' | 'normal' | 'poor' | 'notInspected' | 'excluded';

/**
 * 문항 개별 최대배점 추출
 */
export function normalizeQuestionMaxScore(item: any): number {
  if (!item) return 0;
  
  // scoreOptions가 있는 경우 ('우수', '보통', '미흡' 중 최고값)
  if (item.scoreOptions && typeof item.scoreOptions === 'object') {
    const opts = item.scoreOptions;
    const vals = [
      opts['우수'] !== undefined ? Number(opts['우수']) : 0,
      opts['보통'] !== undefined ? Number(opts['보통']) : 0,
      opts['미흡'] !== undefined ? Number(opts['미흡']) : 0
    ].filter(v => !isNaN(v));
    if (vals.length > 0) {
      const maxOpt = Math.max(...vals, 0);
      if (maxOpt > 0) return maxOpt;
    }
  }

  const raw = Number(
    item.maxScore ??
    item.maximumScore ??
    item.points ??
    item.maxPoint ??
    item.weight ??
    item.scoreWeight ??
    item.assignedScore ??
    0
  );

  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/**
 * 개별 문항의 적용 가능 여부 (제외 문항 판정)
 */
export function isResultApplicable(item: any): boolean {
  if (!item) return false;

  if (item.enabled === false || item.isExcluded === true) {
    return false;
  }

  const ans = String(item.selectedAnswer ?? item.rating ?? item.status ?? '').trim().toLowerCase();
  if (['n/a', 'na', '해당없음', '제외', 'excluded'].includes(ans)) {
    return false;
  }

  return true;
}

/**
 * 개별 문항 획득 점수
 */
export function normalizeEarnedQuestionScore(item: any): number {
  if (!item || !isResultApplicable(item)) return 0;

  if (item.scoreOptions && typeof item.scoreOptions === 'object' && item.selectedAnswer) {
    const optScore = item.scoreOptions[item.selectedAnswer];
    if (optScore !== undefined && !isNaN(Number(optScore))) {
      return Number(optScore);
    }
  }

  const raw = Number(item.score ?? item.selectedScore ?? item.earnedScore ?? 0);
  return Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

/**
 * 1. templateMaxScore: 점검표 전체 문항 최대 배점 합계
 */
export function calculateTemplateMaxScore(items: any[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items.reduce((sum, item) => sum + normalizeQuestionMaxScore(item), 0);
}

/**
 * 2. excludedMaxScore: 해당 사업장에서 점검 제외된 문항의 최대배점 합계
 */
export function calculateExcludedMaxScore(items: any[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items.reduce((sum, item) => {
    if (!isResultApplicable(item)) {
      return sum + normalizeQuestionMaxScore(item);
    }
    return sum;
  }, 0);
}

/**
 * 3. applicableMaxScore: 실제 적용 문항의 최대배점 합계
 */
export function calculateApplicableMaxScore(items: any[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items.reduce((sum, item) => {
    if (isResultApplicable(item)) {
      return sum + normalizeQuestionMaxScore(item);
    }
    return sum;
  }, 0);
}

/**
 * 4. earnedScore: 실제 적용 문항에서 획득한 점수 합계
 */
export function calculateEarnedScore(items: any[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items.reduce((sum, item) => {
    if (isResultApplicable(item)) {
      return sum + normalizeEarnedQuestionScore(item);
    }
    return sum;
  }, 0);
}

/**
 * 5. normalizedScore (achievementRate): 100점 환산점수 (소수점 2자리 정밀도)
 */
export function calculateNormalizedScore({
  earnedScore,
  applicableMaxScore
}: {
  earnedScore: number;
  applicableMaxScore: number;
}): number | null {
  if (
    !Number.isFinite(earnedScore) ||
    !Number.isFinite(applicableMaxScore) ||
    applicableMaxScore <= 0
  ) {
    return null;
  }

  const rawScore = (earnedScore / applicableMaxScore) * 100;
  const clamped = Math.max(0, Math.min(100, rawScore));
  
  // 소수점 2자리 반올림
  return Math.round(clamped * 100) / 100;
}

/**
 * 환산점수 기준 등급 결정
 */
export function resolveScoreBasedGrade(
  normalizedScore: number | null | undefined
): ScoreBasedGrade {
  if (
    normalizedScore === null ||
    normalizedScore === undefined ||
    !Number.isFinite(normalizedScore)
  ) {
    return "unscored";
  }

  if (normalizedScore >= DEFAULT_GRADE_POLICY.excellentMinimumRate) {
    return "excellent";
  }

  if (normalizedScore >= DEFAULT_GRADE_POLICY.normalMinimumRate) {
    return "normal";
  }

  return "poor";
}

/**
 * 개별 점검문항이 미조치 상태의 중대위험(고위험) 항목인지 판정
 */
export function hasUnresolvedCriticalFinding(items: any[]): boolean {
  if (!Array.isArray(items) || items.length === 0) return false;

  return items.some(item => {
    if (!item || !isResultApplicable(item)) return false;

    const isCritical =
      item.isCritical === true ||
      item.isHighRisk === true ||
      item.highRisk === true ||
      item.criticalFinding === true ||
      item.immediateActionRequired === true ||
      ["critical", "high", "중대", "고위험"].includes(
        String(item.riskLevel ?? item.severity ?? item.hazardLevel ?? "")
          .trim()
          .toLowerCase()
      );

    const isDefective = item.selectedAnswer === '미흡' || item.rating === '미흡' || item.status === '미흡';

    const isResolved =
      ["completed", "resolved", "closed", "조치완료", "완료"].includes(
        String(item.actionStatus ?? item.status ?? item.improvementStatus ?? "")
          .trim()
          .toLowerCase()
      );

    return isCritical && (isDefective || !isResolved) && !isResolved;
  });
}

/**
 * 최종 점검 등급 산출 (중대위험 강등 포함)
 */
export function resolveFinalInspectionGrade({
  normalizedScore,
  isCompleted,
  isExcluded = false,
  hasUnresolvedCritical = false
}: {
  normalizedScore: number | null | undefined;
  isCompleted: boolean;
  isExcluded?: boolean;
  hasUnresolvedCritical?: boolean;
}): FinalInspectionGrade {
  if (isExcluded) {
    return "excluded";
  }

  if (!isCompleted) {
    return "notInspected";
  }

  if (
    normalizedScore === null ||
    normalizedScore === undefined ||
    !Number.isFinite(normalizedScore)
  ) {
    return "notInspected";
  }

  if (hasUnresolvedCritical) {
    return "poor";
  }

  if (normalizedScore >= DEFAULT_GRADE_POLICY.excellentMinimumRate) {
    return "excellent";
  }

  if (normalizedScore >= DEFAULT_GRADE_POLICY.normalMinimumRate) {
    return "normal";
  }

  return "poor";
}

/**
 * 점검기록 전체 종합 점수 산출 구조체
 */
export interface FullInspectionScoringResult {
  templateMaxScore: number;
  excludedMaxScore: number;
  applicableMaxScore: number;
  earnedScore: number;
  rawFinalScore: number;
  finalScore: number;
  normalizedScore: number | null;
  achievementRate: number | null;
  scoreBasedGrade: ScoreBasedGrade;
  finalGrade: FinalInspectionGrade;
  gradeLabel: string;
  criticalFindingCount: number;
  unresolvedCriticalFindingCount: number;
  criticalOverrideApplied: boolean;
  criticalOverrideReason: string | null;
  gradePolicyVersion: string;
  isReliable: boolean;
  scoreSource: string;
}

/**
 * @function isLightweightRecord
 * @description 점검 레코드가 로컬스토리지용 경량화(lightweight) 객체이거나 상세 문항/답변/스냅샷 데이터가 생략된 상태인지 판별합니다.
 * @param {any} record - 판별 대상 점검 레코드
 * @returns {boolean} 경량/불완전 레코드 여부
 */
export function isLightweightRecord(record: any): boolean {
  logFunctionCall('isLightweightRecord', { recordId: record?.id });
  if (!record) return false;
  if (
    record.__isLightweight === true ||
    record.isLightweight === true ||
    record.hasFullData === false ||
    record.__source === 'list-cache'
  ) {
    return true;
  }
  
  const hasAnswers = record.answers && typeof record.answers === 'object' && Object.keys(record.answers).length > 0;
  const hasSnapshot = Array.isArray(record.checklistSnapshot) && record.checklistSnapshot.length > 0;
  
  let hasAnsweredItems = false;
  if (Array.isArray(record.items) && record.items.length > 0) {
    hasAnsweredItems = record.items.some((item: any) => {
      if (!item) return false;
      const ans = item.selectedAnswer ?? item.rating ?? item.selectedGrade;
      return ans !== null && ans !== undefined && String(ans).trim() !== '';
    });
  }

  // 완료 상태인데 유효한 상세 답변/스냅샷이 전혀 없는 레거시 목록 캐시는 경량/불완전 레코드로 판별
  if (record.status === '완료') {
    return !hasAnsweredItems && !hasSnapshot && !hasAnswers;
  }

  const hasItems = Array.isArray(record.items) && record.items.length > 0;
  return !hasItems && !hasSnapshot && !hasAnswers;
}

export function getWorkplaceGradeLabel(grade: FinalInspectionGrade | string | unknown): string {
  return getGradeLabelFromPolicy(grade);
}

/**
 * @function countValidAnsweredItems
 * @description 문항 배열에서 유효한 답변(우수/보통/미흡/etc.)이 채워진 문항 개수를 세어 반환합니다.
 */
export function countValidAnsweredItems(items: any[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items.filter(item => {
    if (!item) return false;
    const ans = item.selectedAnswer ?? item.rating ?? item.selectedGrade;
    return ans !== null && ans !== undefined && String(ans).trim() !== '';
  }).length;
}

/**
 * @function getCanonicalQuestionId
 * @description 다양한 개체 형태에서 표준 질문/항목 ID를 추출합니다.
 */
export function getCanonicalQuestionId(obj: any): string {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  return String(obj.id || obj.questionId || obj.itemId || obj.no || obj.questionNo || '').trim();
}

/**
 * @function normalizeInspectionAnswer
 * @description '우수' | '보통' | '미흡' 및 영문 코드('excellent', 'good', 'normal', 'poor', 'bad', etc.)를
 *              표준 UI 한글 등급('우수' | '보통' | '미흡')으로 정규화합니다.
 */
export function normalizeInspectionAnswer(val: any): '우수' | '보통' | '미흡' | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object') {
    val = val.selectedAnswer 
      ?? val.selectedGrade 
      ?? val.evaluationResult 
      ?? val.rating 
      ?? val.grade 
      ?? val.result 
      ?? val.answer 
      ?? val.value;
    if (val === null || val === undefined) return null;
  }
  const str = String(val).trim().toLowerCase();
  if (!str) return null;
  if (['우수', '양호', '적합', 'good', 'excellent', 'satisfactory', 'pass'].includes(str)) return '우수';
  if (['보통', 'normal', 'average', 'ordinary'].includes(str)) return '보통';
  if (['미흡', '불량', '부적합', '개선필요', 'bad', 'poor', 'unsatisfactory', 'fail'].includes(str)) return '미흡';
  return null;
}

/**
 * @function resolveCanonicalInspectionItems
 * @description 레코드 내의 items, answers, checklistSnapshot, questionSnapshot을 비교분석하여
 *              유효 답변이 가장 풍부하고 손상되지 않은 Canonical(표준) 문항 배열을 정밀 복원합니다.
 *              Source of Truth 우선순위:
 *              1. 실제 items가 온전하고 충분한 경우 (문항 수 결손 없음) -> items 사용
 *              2. items가 비어있거나 누락/축소되었고 checklistSnapshot + answers가 존재 -> snapshot과 answers를 결합해 runtime full items 생성
 *              3. answers만 존재하는 경우 -> answers 기반 복원
 *              4. 원본이 전혀 없는 경우 -> 빈 배열 반환 (임의 답변이나 getInitialChecklist 주입 절대 금지)
 */
export function resolveCanonicalInspectionItems(record: Partial<InspectionRecord>): ChecklistItem[] {
  logFunctionCall('resolveCanonicalInspectionItems', { recordId: record?.id });
  if (!record) return [];

  // 1. rawItems 추출
  const rawItems = Array.isArray(record.items) ? record.items : [];

  // 2. answersMap 및 answersList 정규화 (Source of Truth)
  const normalizedAnswersMap: Record<string, any> = {};
  const rawAnswersList: any[] = [];
  if (record.answers && typeof record.answers === 'object') {
    const rawAnswers = Array.isArray(record.answers) 
      ? record.answers 
      : Object.entries(record.answers).map(([k, v]: [string, any]) => {
          if (typeof v === 'object' && v !== null) {
            return { ...v, _key: k };
          }
          return { selectedAnswer: v, _key: k };
        });
      
    rawAnswers.forEach((ans: any, index: number) => {
      if (ans === null || ans === undefined) return;
      const ansObj = typeof ans === 'object' ? ans : { selectedAnswer: ans, _key: String(index) };
      rawAnswersList.push(ansObj);

      const qId = getCanonicalQuestionId(ansObj) || ansObj._key;
      if (qId) normalizedAnswersMap[qId] = ansObj;
      if (ansObj.id) normalizedAnswersMap[String(ansObj.id)] = ansObj;
      if (ansObj.questionId) normalizedAnswersMap[String(ansObj.questionId)] = ansObj;
      if (ansObj.itemId) normalizedAnswersMap[String(ansObj.itemId)] = ansObj;
      if (ansObj.checklistItemId) normalizedAnswersMap[String(ansObj.checklistItemId)] = ansObj;
      if (ansObj._key) normalizedAnswersMap[String(ansObj._key)] = ansObj;
      if (ansObj.no !== undefined && ansObj.no !== null) normalizedAnswersMap[String(ansObj.no)] = ansObj;
      if (ansObj.displayNo !== undefined && ansObj.displayNo !== null) normalizedAnswersMap[String(ansObj.displayNo)] = ansObj;
      if (ansObj.questionNo !== undefined && ansObj.questionNo !== null) normalizedAnswersMap[String(ansObj.questionNo)] = ansObj;
      if (ansObj.order !== undefined && ansObj.order !== null) normalizedAnswersMap[String(ansObj.order)] = ansObj;
      if (ansObj.title && typeof ansObj.title === 'string' && ansObj.title.trim()) {
        normalizedAnswersMap[ansObj.title.trim()] = ansObj;
      }
      if (ansObj.question && typeof ansObj.question === 'string' && ansObj.question.trim()) {
        normalizedAnswersMap[ansObj.question.trim()] = ansObj;
      }
      normalizedAnswersMap[`idx_${index}`] = ansObj;
    });
  }

  // 3. rawItemsMap 정규화
  const rawItemsMap: Record<string, any> = {};
  rawItems.forEach((it: any) => {
    if (!it || typeof it !== 'object') return;
    const qId = getCanonicalQuestionId(it);
    if (qId) rawItemsMap[qId] = it;
    if (it.id) rawItemsMap[String(it.id)] = it;
    if (it.questionId) rawItemsMap[String(it.questionId)] = it;
    if (it.itemId) rawItemsMap[String(it.itemId)] = it;
  });

  // 4. snapshotList 정규화 (checklistSnapshot 우선, 없으면 questionSnapshot)
  const checklistSnapshot = Array.isArray(record.checklistSnapshot) ? record.checklistSnapshot : [];
  const questionSnapshot = Array.isArray(record.questionSnapshot) ? record.questionSnapshot : [];
  const snapshotList: any[] = checklistSnapshot.length > 0 ? checklistSnapshot : questionSnapshot;

  const snapshotMap: Record<string, any> = {};
  snapshotList.forEach((snap: any, index: number) => {
    if (!snap || typeof snap !== 'object') return;
    const qId = getCanonicalQuestionId(snap) || `snap_${index}`;
    if (qId) snapshotMap[qId] = snap;
    if (snap.id) snapshotMap[String(snap.id)] = snap;
    if (snap.questionId) snapshotMap[String(snap.questionId)] = snap;
    if (snap.itemId) snapshotMap[String(snap.itemId)] = snap;
  });

  // rawItems의 실제 답변 채워짐 여부 판정 및 충분성(Sufficiency) 검증
  const rawItemsAnsweredCount = rawItems.filter((i: any) => normalizeInspectionAnswer(i?.selectedAnswer ?? i?.selectedGrade)).length;
  // rawItems가 스냅샷이나 답변 목록보다 문항 수가 적은 경우(예: 8문항 vs 143문항) 충분한 원본으로 보지 않음
  const hasValidRawItems = rawItems.length > 0 
    && rawItems.length >= snapshotList.length 
    && rawItems.length >= rawAnswersList.length 
    && (rawItemsAnsweredCount > 0 || (snapshotList.length === 0 && rawAnswersList.length === 0));

  let canonicalList: ChecklistItem[] = [];

  // 복원 우선순위 적용
  if (hasValidRawItems) {
    // Case 1: rawItems에 유효 답변이 온전하게 존재 -> answersMap 및 snapshot과 병합하여 유효답변 보강
    canonicalList = rawItems.map((item: any, index: number) => {
      const qId = getCanonicalQuestionId(item) || item.id || item.questionId || `raw_${index}`;
      const ansDetail = normalizedAnswersMap[qId] 
        || normalizedAnswersMap[item.id] 
        || normalizedAnswersMap[item.questionId] 
        || normalizedAnswersMap[item.itemId] 
        || normalizedAnswersMap[String(item.no)]
        || {};
      const snapDetail = snapshotMap[qId] || snapshotMap[item.id] || snapshotMap[item.questionId] || {};

      const rawAns = ansDetail.selectedAnswer 
        ?? ansDetail.selectedGrade 
        ?? ansDetail.evaluationResult 
        ?? ansDetail.rating
        ?? ansDetail.grade
        ?? ansDetail.result
        ?? ansDetail.answer
        ?? ansDetail.value
        ?? (typeof ansDetail === 'string' ? ansDetail : null)
        ?? item.selectedAnswer 
        ?? item.selectedGrade 
        ?? snapDetail.selectedAnswer 
        ?? snapDetail.evaluationResult 
        ?? null;
      let selAns = normalizeInspectionAnswer(rawAns);

      const scoreOpts = snapDetail.scoreOptions ?? item.scoreOptions ?? {
        '우수': item.scoreOptions?.우수 ?? snapDetail.scoreGood ?? 4,
        '보통': item.scoreOptions?.보통 ?? snapDetail.scoreNormal ?? 2,
        '미흡': item.scoreOptions?.미흡 ?? snapDetail.scoreBad ?? 0
      };
      const maxScore = item.maxScore ?? snapDetail.maxScore ?? Math.max(scoreOpts['우수'] || 0, scoreOpts['보통'] || 0, scoreOpts['미흡'] || 0);

      if (!selAns && ansDetail && typeof ansDetail.score === 'number') {
        const sc = ansDetail.score;
        if (sc === (scoreOpts['우수'] ?? 4) || sc >= maxScore) selAns = '우수';
        else if (sc === (scoreOpts['보통'] ?? 2)) selAns = '보통';
        else if (sc === (scoreOpts['미흡'] ?? 0) || sc === 0) selAns = '미흡';
      }

      return {
        ...item,
        id: qId,
        question: item.question || item.title || snapDetail.title || snapDetail.question || snapDetail.questionText || ansDetail.question || ansDetail.title || '',
        division: item.division || snapDetail.majorCategory || snapDetail.categoryName || snapDetail.division || ansDetail.division || '기타',
        subDivision: item.subDivision || snapDetail.middleCategory || snapDetail.subCategory || snapDetail.subDivision || '',
        detailDivision: item.detailDivision || snapDetail.smallCategory || snapDetail.detailDivision || '',
        criteria: item.criteria || snapDetail.description || snapDetail.criteria || '',
        maxScore,
        scoreOptions: scoreOpts,
        selectedAnswer: selAns,
        comment: ansDetail.comment || ansDetail.auditOpinion || ansDetail.opinion || ansDetail.notes || item.comment || snapDetail.comment || '',
        requirement: ansDetail.requirement || ansDetail.actionRequired || ansDetail.improvementRequirement || item.requirement || snapDetail.requirement || '',
        remarks: item.remarks || ansDetail.remarks || snapDetail.remarks || '',
        improvementPhoto: item.improvementPhoto || ansDetail.improvementPhoto || (ansDetail.attachments && ansDetail.attachments[0]) || snapDetail.improvementPhoto || '',
        riskControlPhotos: (Array.isArray(item.riskControlPhotos) && item.riskControlPhotos.length > 0)
          ? item.riskControlPhotos
          : (Array.isArray(ansDetail.riskControlPhotos) ? ansDetail.riskControlPhotos : (snapDetail.riskControlPhotos || [])),
        completionPhotos: (Array.isArray(item.completionPhotos) && item.completionPhotos.length > 0)
          ? item.completionPhotos
          : (Array.isArray(ansDetail.completionPhotos) ? ansDetail.completionPhotos : []),
        deletedPhotoKeys: item.deletedPhotoKeys || ansDetail.deletedPhotoKeys || [],
        no: item.no || snapDetail.displayNo || snapDetail.no || (index + 1)
      };
    });
  } else if (snapshotList.length > 0) {
    // Case 2: rawItems는 비어있거나 불완전(items: [])하나 snapshot 존재 -> snapshot + answersMap 복원 (Source of Truth: answers)
    canonicalList = snapshotList.map((snap: any, index: number) => {
      const snapId = String(snap.id || snap.questionId || snap.itemId || '').trim();
      const canonicalId = getCanonicalQuestionId(snap);
      const snapNo = snap.no !== undefined && snap.no !== null ? String(snap.no) : undefined;
      const snapDisplayNo = snap.displayNo !== undefined && snap.displayNo !== null ? String(snap.displayNo) : undefined;
      const snapQuestionNo = snap.questionNo !== undefined && snap.questionNo !== null ? String(snap.questionNo) : undefined;
      const snapOrder = snap.order !== undefined && snap.order !== null ? String(snap.order) : undefined;
      const snapTitle = (snap.title || snap.question || snap.item || snap.questionText || '').trim();

      const ansDetail = 
        (snapId && normalizedAnswersMap[snapId]) ||
        (snap.questionId && normalizedAnswersMap[String(snap.questionId)]) ||
        (snap.itemId && normalizedAnswersMap[String(snap.itemId)]) ||
        (canonicalId && normalizedAnswersMap[canonicalId]) ||
        (snapNo && normalizedAnswersMap[snapNo]) ||
        (snapDisplayNo && normalizedAnswersMap[snapDisplayNo]) ||
        (snapQuestionNo && normalizedAnswersMap[snapQuestionNo]) ||
        (snapOrder && normalizedAnswersMap[snapOrder]) ||
        (snapTitle && normalizedAnswersMap[snapTitle]) ||
        normalizedAnswersMap[`idx_${index}`] ||
        rawAnswersList[index] ||
        {};

      const rawDetail = 
        (snapId && rawItemsMap[snapId]) ||
        (snap.questionId && rawItemsMap[String(snap.questionId)]) ||
        (snap.itemId && rawItemsMap[String(snap.itemId)]) ||
        (canonicalId && rawItemsMap[canonicalId]) ||
        {};

      const rawAns = ansDetail.selectedAnswer 
        ?? ansDetail.selectedGrade 
        ?? ansDetail.evaluationResult 
        ?? ansDetail.rating
        ?? ansDetail.grade
        ?? ansDetail.result
        ?? ansDetail.answer
        ?? ansDetail.value
        ?? (typeof ansDetail === 'string' ? ansDetail : null)
        ?? snap.selectedAnswer 
        ?? snap.evaluationResult 
        ?? rawDetail.selectedAnswer 
        ?? null;

      let selAns = normalizeInspectionAnswer(rawAns);

      const scoreOpts = snap.scoreOptions ?? rawDetail.scoreOptions ?? {
        '우수': snap.scoreGood ?? snap.excellentScore ?? 4,
        '보통': snap.scoreNormal ?? snap.normalScore ?? 2,
        '미흡': snap.scoreBad ?? snap.poorScore ?? 0
      };

      const maxScore = snap.maxScore ?? rawDetail.maxScore ?? Math.max(scoreOpts['우수'] || 0, scoreOpts['보통'] || 0, scoreOpts['미흡'] || 0);

      // Score-based fallback if selAns is still null but score is present
      if (!selAns && ansDetail && typeof ansDetail.score === 'number') {
        const sc = ansDetail.score;
        if (sc === (scoreOpts['우수'] ?? 4) || sc >= maxScore) selAns = '우수';
        else if (sc === (scoreOpts['보통'] ?? 2)) selAns = '보통';
        else if (sc === (scoreOpts['미흡'] ?? 0) || sc === 0) selAns = '미흡';
      }

      const displayNo = snap.displayNo ?? snap.no ?? snap.order ?? rawDetail.no ?? (index + 1);

      return {
        id: snapId || canonicalId || `snap_${index}`,
        division: snap.majorCategory || snap.categoryName || snap.division || rawDetail.division || '기타',
        subDivision: snap.middleCategory || snap.subCategory || snap.subDivision || rawDetail.subDivision || '',
        detailDivision: snap.smallCategory || snap.detailDivision || rawDetail.detailDivision || '',
        question: snap.title || snap.item || snap.question || snap.questionText || rawDetail.question || ansDetail.question || '',
        criteria: snap.description || snap.criteria || snap.evaluationCriteria || rawDetail.criteria || '',
        maxScore,
        scoreOptions: scoreOpts,
        selectedAnswer: selAns,
        comment: ansDetail.comment || ansDetail.auditOpinion || ansDetail.opinion || ansDetail.notes || snap.comment || snap.opinion || rawDetail.comment || '',
        requirement: ansDetail.requirement || ansDetail.actionRequired || ansDetail.improvementRequirement || snap.requirement || rawDetail.requirement || '',
        remarks: ansDetail.remarks || snap.remarks || rawDetail.remarks || '',
        improvementPhoto: ansDetail.improvementPhoto || (ansDetail.attachments && ansDetail.attachments[0]) || snap.improvementPhoto || rawDetail.improvementPhoto || '',
        riskControlPhotos: Array.isArray(ansDetail.riskControlPhotos) ? ansDetail.riskControlPhotos : (Array.isArray(snap.riskControlPhotos) ? snap.riskControlPhotos : (rawDetail.riskControlPhotos || [])),
        completionPhotos: Array.isArray(ansDetail.completionPhotos) ? ansDetail.completionPhotos : (rawDetail.completionPhotos || []),
        deletedPhotoKeys: ansDetail.deletedPhotoKeys || rawDetail.deletedPhotoKeys || [],
        no: displayNo,
        useYn: snap.useYn !== undefined ? snap.useYn : true,
        required: snap.required !== undefined ? snap.required : true,
        displayNo: displayNo,
        questionNo: snap.questionNo ?? displayNo,
        sortOrder: snap.sortOrder ?? displayNo,
        order: snap.order ?? (index + 1)
      };
    });
  } else if (rawAnswersList.length > 0) {
    // Case 3: rawItems/snapshot 모두 없으나 answers에 질문/답변 객체가 존재하는 경우
    canonicalList = rawAnswersList.map((ansDetail: any, index: number) => {
      const qId = getCanonicalQuestionId(ansDetail) || ansDetail._key || `ans_${index}`;
      const rawAns = ansDetail.selectedAnswer 
        ?? ansDetail.selectedGrade 
        ?? ansDetail.evaluationResult 
        ?? ansDetail.rating
        ?? ansDetail.grade
        ?? ansDetail.result
        ?? ansDetail.answer
        ?? ansDetail.value
        ?? (typeof ansDetail === 'string' ? ansDetail : null);
      let selAns = normalizeInspectionAnswer(rawAns);

      const scoreOpts = ansDetail.scoreOptions || { '우수': 4, '보통': 2, '미흡': 0 };
      const maxScore = ansDetail.maxScore ?? 4;

      if (!selAns && typeof ansDetail.score === 'number') {
        const sc = ansDetail.score;
        if (sc === (scoreOpts['우수'] ?? 4) || sc >= maxScore) selAns = '우수';
        else if (sc === (scoreOpts['보통'] ?? 2)) selAns = '보통';
        else if (sc === (scoreOpts['미흡'] ?? 0) || sc === 0) selAns = '미흡';
      }

      return {
        id: qId,
        division: ansDetail.division || '기타',
        subDivision: ansDetail.subDivision || '',
        detailDivision: ansDetail.detailDivision || '',
        question: ansDetail.question || ansDetail.title || ansDetail.questionText || `점검항목 ${index + 1}`,
        criteria: ansDetail.criteria || '',
        maxScore,
        scoreOptions: scoreOpts,
        selectedAnswer: selAns,
        comment: ansDetail.comment || ansDetail.auditOpinion || ansDetail.opinion || ansDetail.notes || '',
        requirement: ansDetail.requirement || ansDetail.actionRequired || ansDetail.improvementRequirement || '',
        remarks: ansDetail.remarks || '',
        improvementPhoto: ansDetail.improvementPhoto || (ansDetail.attachments && ansDetail.attachments[0]) || '',
        riskControlPhotos: Array.isArray(ansDetail.riskControlPhotos) ? ansDetail.riskControlPhotos : [],
        completionPhotos: Array.isArray(ansDetail.completionPhotos) ? ansDetail.completionPhotos : [],
        no: ansDetail.no || (index + 1)
      };
    });
  }

  // 문항별 canonical division 및 한글 명칭 확정 보완
  return canonicalList.map(item => {
    const cDiv = resolveCanonicalQuestionDivision(item, record);
    const koreanDivName = getDivisionKoreanName(cDiv);
    return {
      ...item,
      division: koreanDivName,
      canonicalDivision: cDiv
    } as ChecklistItem;
  });
}

/**
 * 점검기록 내 세부 문항 가용성 분석 인터페이스 및 연산 함수
 */
export interface InspectionDetailAvailability {
  itemsCount: number;
  itemAnsweredCount: number;

  questionSnapshotCount: number;
  questionSnapshotAnsweredCount: number;

  checklistSnapshotCount: number;
  answersCount: number;
  answersAnsweredCount: number;

  canonicalItemsCount: number;
  canRestoreItems: boolean;
  detailSource:
    | 'items'
    | 'questionSnapshot'
    | 'checklistSnapshot+answers'
    | 'mixed'
    | 'none';
}

/**
 * @function analyzeInspectionDetailAvailability
 * @description 레코드 내의 items, questionSnapshot, checklistSnapshot, answers 데이터의 풍부도를 종합 진단합니다.
 */
export function analyzeInspectionDetailAvailability(record: any): InspectionDetailAvailability {
  if (!record || typeof record !== 'object') {
    return {
      itemsCount: 0,
      itemAnsweredCount: 0,
      questionSnapshotCount: 0,
      questionSnapshotAnsweredCount: 0,
      checklistSnapshotCount: 0,
      answersCount: 0,
      answersAnsweredCount: 0,
      canonicalItemsCount: 0,
      canRestoreItems: false,
      detailSource: 'none'
    };
  }

  const items = Array.isArray(record.items) ? record.items : [];
  const itemsCount = items.length;
  const itemAnsweredCount = items.filter(
    (i: any) => i && (i.selectedAnswer || i.selectedGrade || i.answer)
  ).length;

  const questionSnapshot = Array.isArray(record.questionSnapshot) ? record.questionSnapshot : [];
  const questionSnapshotCount = questionSnapshot.length;
  const questionSnapshotAnsweredCount = questionSnapshot.filter(
    (q: any) => q && (q.evaluationResult || q.selectedAnswer || q.answer)
  ).length;

  const checklistSnapshot = Array.isArray(record.checklistSnapshot) ? record.checklistSnapshot : [];
  const checklistSnapshotCount = checklistSnapshot.length;

  const answers = record.answers && typeof record.answers === 'object' ? record.answers : {};
  const answersEntries = Array.isArray(answers) ? answers : Object.values(answers);
  const answersCount = answersEntries.length;
  const answersAnsweredCount = answersEntries.filter(
    (a: any) => a && (a.selectedAnswer || a.selectedGrade || a.evaluationResult || a.score > 0)
  ).length;

  const canonicalItems = resolveCanonicalInspectionItems(record);
  const canonicalItemsCount = canonicalItems.length;
  const canRestoreItems = canonicalItemsCount > 0;

  let detailSource: InspectionDetailAvailability['detailSource'] = 'none';
  if (!canRestoreItems) {
    detailSource = 'none';
  } else if (itemsCount > 0 && itemAnsweredCount >= answersAnsweredCount) {
    detailSource = 'items';
  } else if (questionSnapshotCount > 0) {
    detailSource = 'questionSnapshot';
  } else if (checklistSnapshotCount > 0 && answersCount > 0) {
    detailSource = 'checklistSnapshot+answers';
  } else {
    detailSource = 'mixed';
  }

  return {
    itemsCount,
    itemAnsweredCount,
    questionSnapshotCount,
    questionSnapshotAnsweredCount,
    checklistSnapshotCount,
    answersCount,
    answersAnsweredCount,
    canonicalItemsCount,
    canRestoreItems,
    detailSource
  };
}

/**
 * 점검표 인쇄 가용성 검증 결과 구조체 및 검증 함수
 */
export interface InspectionPrintValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * @function validateInspectionForPrint
 * @description 인쇄 전 해당 점검 레코드가 필수 필드 및 문항 세부를 갖추었는지 검증합니다.
 */
export function validateInspectionForPrint(record: any): InspectionPrintValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!record || typeof record !== 'object') {
    return {
      valid: false,
      errors: ['점검기록 객체가 유효하지 않습니다.'],
      warnings: []
    };
  }

  const workplaceName = record.workplaceName || record.siteName;
  if (!workplaceName || String(workplaceName).trim() === '') {
    warnings.push('사업장명이 기재되어 있지 않습니다.');
  }

  const date = record.date || record.createdAt;
  if (!date || String(date).trim() === '') {
    warnings.push('점검일자가 기재되어 있지 않습니다.');
  }

  const canonicalItems = resolveCanonicalInspectionItems(record);
  if (!canonicalItems || canonicalItems.length === 0) {
    errors.push('점검 상세 문항 데이터를 찾을 수 없습니다.');
  } else {
    const validQuestions = canonicalItems.filter(
      (item: any) => item && (item.question || item.title) && String(item.question || item.title).trim() !== ''
    );
    if (validQuestions.length === 0) {
      errors.push('점검 문항에 유효한 질문 내용이 없습니다.');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

/**
 * 표준 점수 연산 해결 구조체
 */
export interface ResolvedInspectionScore {
  earnedScore: number;
  applicableMaxScore: number;
  normalizedScore: number | null;
  rawFinalScore: number;
  grade: FinalInspectionGrade;
  gradeLabel: string;
  answeredCount: number;
  totalCount: number;
  scoreSource: 'recalculated_items' | 'stored_normalized' | 'stored_final' | 'fallback_zero';
  answerSource: 'items' | 'answers' | 'snapshot' | 'none';
  isReliable: boolean;
  hasUnresolvedCritical: boolean;
  unresolvedCriticalCount: number;
}

/**
 * @function resolveInspectionScore
 * @description 신형/구형 레코드의 저장점수, 스냅샷, 답변 목록을 종합 분석하여
 *              점수 0점 유실 버그를 완전히 차단하고 신뢰할 수 있는 최종 점수 및 등급을 도출합니다.
 */
export function resolveInspectionScore(record: Partial<InspectionRecord>): ResolvedInspectionScore {
  logFunctionCall('resolveInspectionScore', { recordId: record?.id });
  if (!record) {
    return {
      earnedScore: 0,
      applicableMaxScore: 400,
      normalizedScore: null,
      rawFinalScore: 0,
      grade: 'notInspected',
      gradeLabel: '미점검',
      answeredCount: 0,
      totalCount: 0,
      scoreSource: 'fallback_zero',
      answerSource: 'none',
      isReliable: false,
      hasUnresolvedCritical: false,
      unresolvedCriticalCount: 0
    };
  }

  const canonicalItems = resolveCanonicalInspectionItems(record);
  const answeredCount = countValidAnsweredItems(canonicalItems);
  const totalCount = canonicalItems.length;

  const isCompleted = record.status === '완료';
  const isExcluded = (record.status as string) === '점검제외' || (record.status as string) === 'excluded';

  // 가감점 계산
  let deduction = 0;
  if (record.useDisasterDeduction !== false) {
    deduction = Number(record.deductionScore ?? 0);
  }
  let bonus = 0;
  if (record.useOfficerBonus !== false) {
    bonus = Number(record.officerBonusScore ?? 0);
  }

  // 0. 점검 요약본(InspectionSummary) 또는 scoreReliable이 명시된 레코드의 경우:
  // 재계산(items 순회) 없이 저장된 권위 점수 및 등급을 그대로 즉시 반환 (미흡 강등 등 완벽 보존)
  if (record.__isSummary === true || (record as any).scoreReliable !== undefined) {
    const isReliable = (record as any).scoreReliable !== false;
    const unified = resolveUnifiedWorkplaceGrade(record);
    const finalGradeVal = unified.grade as FinalInspectionGrade;
    const applicableMax = Number(record.applicableMaxScore ?? 400);

    // 저장된 finalScore와 applicableMaxScore가 있으면 100점 환산점수를 일관되게 정밀 동기화
    let normScore = unified.normalizedScore;
    if (record.finalScore !== undefined && record.finalScore !== null && applicableMax > 0) {
      const calcNorm = calculateNormalizedScore({
        earnedScore: Number(record.finalScore),
        applicableMaxScore: applicableMax
      });
      if (calcNorm !== null) {
        normScore = calcNorm;
      }
    }

    const unresolvedCrit = Number((record as any).unresolvedCriticalCount ?? (record as any).unresolvedCriticalFindingCount ?? 0);
    const critCount = Number((record as any).criticalFindingCount ?? unresolvedCrit);

    return {
      earnedScore: Number(record.earnedScore ?? record.itemScore ?? (normScore !== null ? Math.round((normScore / 100) * applicableMax) : 0)),
      applicableMaxScore: applicableMax,
      normalizedScore: normScore !== null ? Math.round(normScore * 100) / 100 : null,
      rawFinalScore: Number(record.finalScore ?? (normScore !== null ? normScore : 0)),
      grade: finalGradeVal,
      gradeLabel: unified.gradeLabel,
      answeredCount: record.completedCount || 0,
      totalCount: record.totalCount || 0,
      scoreSource: 'stored_normalized',
      answerSource: 'none',
      isReliable: isReliable && (normScore !== null || !isCompleted),
      hasUnresolvedCritical: unresolvedCrit > 0 || unified.isDowngraded,
      unresolvedCriticalCount: unresolvedCrit
    };
  }

  // 1. 상세 문항 답변이 존재하는 경우 (정상 재산출)
  if (answeredCount > 0) {
    const earned = calculateEarnedScore(canonicalItems);
    const applicableMax = calculateApplicableMaxScore(canonicalItems);
    const finalScoreVal = Math.min(applicableMax, Math.max(0, earned - deduction + bonus));

    // normalizedScore는 체크리스트 원점수에서 재해감점/직책자가점을 합산한 최종 점수(finalScoreVal)의 백분율로 산출
    const norm = calculateNormalizedScore({
      earnedScore: finalScoreVal,
      applicableMaxScore: applicableMax
    });

    const isUnresolvedCritical = hasUnresolvedCriticalFinding(canonicalItems);
    const finalGrade = resolveFinalInspectionGrade({
      normalizedScore: norm,
      isCompleted,
      isExcluded,
      hasUnresolvedCritical: isUnresolvedCritical
    });

    return {
      earnedScore: earned,
      applicableMaxScore: applicableMax > 0 ? applicableMax : 400,
      normalizedScore: norm,
      rawFinalScore: finalScoreVal,
      grade: finalGrade,
      gradeLabel: getWorkplaceGradeLabel(finalGrade),
      answeredCount,
      totalCount,
      scoreSource: 'recalculated_items',
      answerSource: 'items',
      isReliable: true,
      hasUnresolvedCritical: isUnresolvedCritical,
      unresolvedCriticalCount: isUnresolvedCritical ? 1 : 0
    };
  }

  // 2. 상세 문항 답변이 없는 경우 (레거시 요약 레코드):
  // 저장된 normalizedScore / achievementRate / finalScore 등 보존 점수 파악 (0점도 유효 점수로 인정)
  const storedNorm = Number(
    record.normalizedScore ??
    record.achievementRate ??
    (record as any).convertedScore ??
    (record as any).scoreRate
  );

  const hasStoredNorm = Number.isFinite(storedNorm) && storedNorm >= 0;

  const storedEarned = Number(record.earnedScore ?? record.finalScore ?? record.itemScore ?? 0);
  const storedMax = Number(record.applicableMaxScore ?? record.maxPossibleScore ?? record.templateMaxScore ?? 400);

  if (hasStoredNorm) {
    console.log(`[LEGACY_SCORE_RESTORE] Preserved legacy normalized score (${storedNorm}점) for record: ${record.id}`);
    const unified = resolveUnifiedWorkplaceGrade(record);
    const finalGrade = unified.grade as FinalInspectionGrade;

    return {
      earnedScore: storedEarned > 0 ? storedEarned : Math.round((storedNorm / 100) * storedMax),
      applicableMaxScore: storedMax,
      normalizedScore: Math.round(storedNorm * 100) / 100,
      rawFinalScore: Math.max(0, (storedEarned > 0 ? storedEarned : (storedNorm / 100) * storedMax) - deduction + bonus),
      grade: finalGrade,
      gradeLabel: unified.gradeLabel,
      answeredCount: 0,
      totalCount,
      scoreSource: 'stored_normalized',
      answerSource: 'none',
      isReliable: true,
      hasUnresolvedCritical: unified.isDowngraded,
      unresolvedCriticalCount: 0
    };
  }

  if (storedEarned > 0 && storedMax > 0) {
    const derivedNorm = calculateNormalizedScore({
      earnedScore: storedEarned,
      applicableMaxScore: storedMax
    });
    console.log(`[LEGACY_SCORE_RESTORE] Preserved legacy raw score (${storedEarned}/${storedMax} -> ${derivedNorm}점) for record: ${record.id}`);

    const finalGrade = resolveFinalInspectionGrade({
      normalizedScore: derivedNorm,
      isCompleted,
      isExcluded,
      hasUnresolvedCritical: false
    });

    return {
      earnedScore: storedEarned,
      applicableMaxScore: storedMax,
      normalizedScore: derivedNorm,
      rawFinalScore: Math.max(0, storedEarned - deduction + bonus),
      grade: finalGrade,
      gradeLabel: getWorkplaceGradeLabel(finalGrade),
      answeredCount: 0,
      totalCount,
      scoreSource: 'stored_final',
      answerSource: 'none',
      isReliable: true,
      hasUnresolvedCritical: false,
      unresolvedCriticalCount: 0
    };
  }

  // 3. 진실로 미작성된 레코드
  if (isCompleted) {
    console.warn(`[LEGACY_SCORE_DETAIL_UNRECOVERABLE] Completed record ${record.id} has 0 valid answers and no stored scores!`);
  }

  const zeroGrade = resolveFinalInspectionGrade({
    normalizedScore: isCompleted ? 0 : null,
    isCompleted,
    isExcluded,
    hasUnresolvedCritical: false
  });

  return {
    earnedScore: 0,
    applicableMaxScore: storedMax > 0 ? storedMax : 400,
    normalizedScore: isCompleted ? 0 : null,
    rawFinalScore: 0,
    grade: zeroGrade,
    gradeLabel: getWorkplaceGradeLabel(zeroGrade),
    answeredCount: 0,
    totalCount,
    scoreSource: 'fallback_zero',
    answerSource: 'none',
    isReliable: false,
    hasUnresolvedCritical: false,
    unresolvedCriticalCount: 0
  };
}

/**
 * 점검 레코드 전체에 대해 표준 점수 및 등급 산출
 */
export function computeFullInspectionScoring(record: Partial<InspectionRecord>): FullInspectionScoringResult {
  logFunctionCall('computeFullInspectionScoring', { recordId: record?.id });
  
  const resolved = resolveInspectionScore(record);
  const canonicalItems = resolveCanonicalInspectionItems(record);

  const templateMax = calculateTemplateMaxScore(canonicalItems);
  const excludedMax = calculateExcludedMaxScore(canonicalItems);

  let unresolvedCriticalCount = 0;
  let totalCriticalCount = 0;

  canonicalItems.forEach((item: any) => {
    if (!item) return;
    const isCritical =
      item.isCritical === true ||
      item.isHighRisk === true ||
      item.criticalFinding === true ||
      ["critical", "high", "중대", "고위험"].includes(
        String(item.riskLevel ?? item.severity ?? "").trim().toLowerCase()
      );

    if (isCritical) {
      totalCriticalCount++;
      const isDefective = item.selectedAnswer === '미흡' || item.rating === '미흡';
      const isResolved = ["completed", "resolved", "closed", "조치완료", "완료"].includes(
        String(item.actionStatus ?? item.status ?? "").trim().toLowerCase()
      );
      if (isDefective && !isResolved) {
        unresolvedCriticalCount++;
      }
    }
  });

  const isCompleted = record.status === '완료';
  const criticalOverrideApplied = isCompleted && resolved.normalizedScore !== null && resolved.normalizedScore >= DEFAULT_GRADE_POLICY.normalMinimumRate && resolved.grade === 'poor';
  const criticalOverrideReason = criticalOverrideApplied ? `미조치 중대위험 항목 ${unresolvedCriticalCount}건 존재로 미흡 강등` : null;

  return {
    templateMaxScore: templateMax > 0 ? templateMax : ((record as any).templateMaxScore ?? 400),
    excludedMaxScore: excludedMax,
    applicableMaxScore: resolved.applicableMaxScore,
    earnedScore: resolved.earnedScore,
    rawFinalScore: resolved.rawFinalScore,
    finalScore: resolved.rawFinalScore,
    normalizedScore: resolved.normalizedScore,
    achievementRate: resolved.normalizedScore,
    scoreBasedGrade: resolveScoreBasedGrade(resolved.normalizedScore),
    finalGrade: resolved.grade,
    gradeLabel: resolved.gradeLabel,
    criticalFindingCount: totalCriticalCount,
    unresolvedCriticalFindingCount: unresolvedCriticalCount,
    criticalOverrideApplied,
    criticalOverrideReason,
    gradePolicyVersion: DEFAULT_GRADE_POLICY.version,
    isReliable: resolved.isReliable,
    scoreSource: resolved.scoreSource
  };
}

/**
 * 점검 완료 시 저장할 등급 및 스냅샷 객체 생성
 */
export function buildScorePolicySnapshot(record: Partial<InspectionRecord>) {
  const scoring = computeFullInspectionScoring(record);
  return {
    templateMaxScore: scoring.templateMaxScore,
    excludedMaxScore: scoring.excludedMaxScore,
    applicableMaxScore: scoring.applicableMaxScore,
    earnedScore: scoring.earnedScore,
    normalizedScore: scoring.normalizedScore,
    achievementRate: scoring.achievementRate,
    scoreBasedGrade: scoring.scoreBasedGrade,
    finalGrade: scoring.finalGrade,
    criticalFindingCount: scoring.criticalFindingCount,
    unresolvedCriticalFindingCount: scoring.unresolvedCriticalFindingCount,
    criticalOverrideApplied: scoring.criticalOverrideApplied,
    criticalOverrideReason: scoring.criticalOverrideReason,
    gradePolicyVersion: DEFAULT_GRADE_POLICY.version,
    gradePolicySnapshot: {
      version: DEFAULT_GRADE_POLICY.version,
      excellentMinimumRate: DEFAULT_GRADE_POLICY.excellentMinimumRate,
      normalMinimumRate: DEFAULT_GRADE_POLICY.normalMinimumRate,
      criticalOverrideEnabled: DEFAULT_GRADE_POLICY.criticalOverrideEnabled
    },
    scorePolicySnapshot: {
      templateId: (record as any).templateId || 'default',
      templateVersion: (record as any).templateVersion || 1,
      templateMaxScore: scoring.templateMaxScore,
      applicableMaxScore: scoring.applicableMaxScore,
      questionCount: Array.isArray(record.items) ? record.items.length : 0,
      calculationMethod: "applicableWeightedScorePercentage"
    }
  };
}

/**
 * @function diagnoseInspectionAnswerRecovery
 * @description 점검 레코드(record)의 Firestore 원본, IndexedDB 로컬 상태, Snapshot, Answers 및 Items를 비교 분석하여
 *              답변 유실/복원 진단 로그([INSPECTION_ANSWER_RECOVERY_DIAGNOSTIC])를 정밀 출력하고 결과를 반환합니다.
 */
export async function diagnoseInspectionAnswerRecovery(record: any): Promise<{
  inspectionId: string;
  itemsCount: number;
  itemsAnsweredCount: number;
  answersCount: number;
  answersAnsweredCount: number;
  questionSnapshotCount: number;
  questionSnapshotAnsweredCount: number;
  checklistSnapshotCount: number;
  storedItemScore: number;
  storedFinalScore: number;
  storedNormalizedScore: number | null;
  storedApplicableMaxScore: number;
  indexedDbItemsAnsweredCount: number;
  indexedDbAnswersAnsweredCount: number;
  recoveryResult: string;
}> {
  logFunctionCall('diagnoseInspectionAnswerRecovery', { id: record?.id });

  if (!record || typeof record !== 'object') {
    const fallbackRes = {
      inspectionId: 'N/A',
      itemsCount: 0,
      itemsAnsweredCount: 0,
      answersCount: 0,
      answersAnsweredCount: 0,
      questionSnapshotCount: 0,
      questionSnapshotAnsweredCount: 0,
      checklistSnapshotCount: 0,
      storedItemScore: 0,
      storedFinalScore: 0,
      storedNormalizedScore: null,
      storedApplicableMaxScore: 0,
      indexedDbItemsAnsweredCount: 0,
      indexedDbAnswersAnsweredCount: 0,
      recoveryResult: '원본 데이터 없음 (유효하지 않은 레코드)'
    };
    console.warn('[INSPECTION_ANSWER_RECOVERY_DIAGNOSTIC] Invalid record supplied');
    return fallbackRes;
  }

  const inspectionId = record.id || record.inspectionId || 'UNKNOWN_ID';

  // 1. Memory / Input Record 상태 분석
  const items = Array.isArray(record.items) ? record.items : [];
  const itemsCount = items.length;
  const itemsAnsweredCount = items.filter((i: any) => i && i.selectedAnswer && String(i.selectedAnswer).trim() !== '').length;

  const answersObj = record.answers || {};
  const answersList = Array.isArray(answersObj) ? answersObj : Object.values(answersObj);
  const answersCount = answersList.length;
  const answersAnsweredCount = answersList.filter((a: any) => a && (a.selectedAnswer || a.evaluationResult) && String(a.selectedAnswer || a.evaluationResult).trim() !== '').length;

  const qSnap = Array.isArray(record.questionSnapshot) ? record.questionSnapshot : [];
  const questionSnapshotCount = qSnap.length;
  const questionSnapshotAnsweredCount = qSnap.filter((q: any) => q && (q.evaluationResult || q.selectedAnswer) && String(q.evaluationResult || q.selectedAnswer).trim() !== '').length;

  const cSnap = Array.isArray(record.checklistSnapshot) ? record.checklistSnapshot : [];
  const checklistSnapshotCount = cSnap.length;

  const storedItemScore = Number(record.itemScore ?? 0);
  const storedFinalScore = Number(record.finalScore ?? 0);
  const storedNormalizedScore = record.normalizedScore !== undefined ? Number(record.normalizedScore) : null;
  const storedApplicableMaxScore = Number(record.applicableMaxScore ?? record.maxPossibleScore ?? 400);

  // 2. IndexedDB 로컬 분석 (비동기)
  let indexedDbItemsAnsweredCount = 0;
  let indexedDbAnswersAnsweredCount = 0;
  try {
    const { loadFullRecordFromIndexedDB } = await import('./inspectionDraftStorage');
    const idbRecord = await loadFullRecordFromIndexedDB(inspectionId);
    if (idbRecord) {
      const idbItems = Array.isArray(idbRecord.items) ? idbRecord.items : [];
      indexedDbItemsAnsweredCount = idbItems.filter((i: any) => i && i.selectedAnswer && String(i.selectedAnswer).trim() !== '').length;

      const idbAnswersObj = idbRecord.answers || {};
      const idbAnswersList = Array.isArray(idbAnswersObj) ? idbAnswersObj : Object.values(idbAnswersObj);
      indexedDbAnswersAnsweredCount = idbAnswersList.filter((a: any) => a && (a.selectedAnswer || a.evaluationResult) && String(a.selectedAnswer || a.evaluationResult).trim() !== '').length;
    }
  } catch (e) {
    console.warn('[DIAGNOSTIC] Failed to read IndexedDB record:', e);
  }

  // 3. 복구 결과 판정
  let recoveryResult = '원본 개별 답변 확인 필요';
  if (answersAnsweredCount > 0) {
    recoveryResult = 'Firestore 원본 답변 살아 있음';
  } else if (questionSnapshotAnsweredCount > 0) {
    recoveryResult = 'questionSnapshot으로 복구 가능';
  } else if (itemsAnsweredCount > 0 || indexedDbItemsAnsweredCount > 0) {
    recoveryResult = 'items에서 복구 가능';
  } else {
    recoveryResult = '원본 개별 답변 확인 필요 (원점수 보존 상태)';
  }

  // 4. 콘솔 로그 출력 (요구사항 규격에 완벽 일치)
  console.log("%c==================================================", "color: #059669; font-weight: bold;");
  console.log("%c[INSPECTION_ANSWER_RECOVERY_DIAGNOSTIC]", "color: #059669; font-size: 14px; font-weight: bold;");
  console.log(`- inspectionId: ${inspectionId}`);
  console.log(`- items: total ${itemsCount}, answered ${itemsAnsweredCount}`);
  console.log(`- answers: total ${answersCount}, answered ${answersAnsweredCount}`);
  console.log(`- questionSnapshot: total ${questionSnapshotCount}, answered ${questionSnapshotAnsweredCount}`);
  console.log(`- checklistSnapshot: total ${checklistSnapshotCount}`);
  console.log(`- stored scores: itemScore ${storedItemScore}, finalScore ${storedFinalScore}, normalizedScore ${storedNormalizedScore}, applicableMaxScore ${storedApplicableMaxScore}`);
  console.log(`- indexedDb: items answered ${indexedDbItemsAnsweredCount}, answers answered ${indexedDbAnswersAnsweredCount}`);
  console.log(`- recovery result: ${recoveryResult}`);
  console.log("%c==================================================", "color: #059669; font-weight: bold;");

  return {
    inspectionId,
    itemsCount,
    itemsAnsweredCount,
    answersCount,
    answersAnsweredCount,
    questionSnapshotCount,
    questionSnapshotAnsweredCount,
    checklistSnapshotCount,
    storedItemScore,
    storedFinalScore,
    storedNormalizedScore,
    storedApplicableMaxScore,
    indexedDbItemsAnsweredCount,
    indexedDbAnswersAnsweredCount,
    recoveryResult
  };
}

if (typeof window !== 'undefined') {
  (window as any).diagnoseInspectionAnswerRecovery = diagnoseInspectionAnswerRecovery;
}

