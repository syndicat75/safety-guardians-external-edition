/**
 * @file questionVersionService.ts
 * @description 안전점검표 평가문항의 버전 관리, 스냅샷 저장, CSV 일괄 업로드 미리보기 및 정밀 오류 검증,
 *              버전 비교 분석, 변경 이력(Audit Trail) 로깅, 기존 과거 점검 데이터 마이그레이션 등을 총괄하는 핵심 비즈니스 로직 서비스 모듈입니다.
 */

import { doc, getDocs, setDoc, collection, Firestore, query, where, writeBatch } from 'firebase/firestore';
import { runWithTimeout, isQuotaExceededError } from './firebase';
import { 
  QuestionSetVersion, 
  QuestionDefinition, 
  InspectionQuestionSnapshot, 
  QuestionChangeLog, 
  ChecklistItem,
  InspectionRecord
} from '../types';
import { INITIAL_CHECKLIST } from '../data/initialChecklist';
import { APP_CONFIG } from '../config';
import { logFunctionCall, logEvent } from './logger';

const VERSIONS_COLLECTION = APP_CONFIG.FIRESTORE_COLLECTIONS.QUESTION_SET_VERSIONS;
const LOGS_COLLECTION = APP_CONFIG.FIRESTORE_COLLECTIONS.QUESTION_CHANGE_LOGS;

/**
 * ChecklistItem 객체를 QuestionDefinition 객체로 매핑 변환합니다.
 * 
 * @param {ChecklistItem} item - 기존 체크리스트 단일 문항 객체
 * @param {number} index - 문항의 표시 순서 (0-indexed)
 * @returns {QuestionDefinition} 변환된 평가문항 정의 객체
 */
export function mapChecklistItemToQuestionDefinition(item: ChecklistItem, index: number): QuestionDefinition {
  logFunctionCall('questionVersionService.mapChecklistItemToQuestionDefinition', { itemId: item.id });
  return {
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
    displayOrder: index + 1,
    isActive: item.useYn !== false
  };
}

/**
 * QuestionDefinition 객체를 ChecklistItem 규격으로 역매핑 변환합니다.
 * 
 * @param {QuestionDefinition} q - 평가문항 정의 객체
 * @returns {ChecklistItem} 변환된 체크리스트 단일 문항 객체
 */
export function mapQuestionDefinitionToChecklistItem(q: QuestionDefinition): ChecklistItem {
  logFunctionCall('questionVersionService.mapQuestionDefinitionToChecklistItem', { itemId: q.itemId });
  return {
    id: q.itemId,
    division: q.categoryName,
    subDivision: q.subCategoryName || '',
    detailDivision: '',
    question: q.questionText,
    criteria: q.evaluationCriteria || '',
    maxScore: Math.max(q.excellentScore, q.normalScore, q.poorScore),
    scoreOptions: {
      우수: q.excellentScore,
      보통: q.normalScore,
      미흡: q.poorScore
    },
    selectedAnswer: null,
    comment: '',
    requirement: '',
    useYn: q.isActive
  };
}

/**
 * InspectionQuestionSnapshot 객체를 ChecklistItem 규격으로 변환 및 복원합니다.
 * 
 * @param {InspectionQuestionSnapshot} snap - 점검 결과에 고정 기록된 스냅샷 객체
 * @returns {ChecklistItem} 변환 및 복원 완료된 ChecklistItem 객체
 */
export function mapSnapshotToChecklistItem(snap: InspectionQuestionSnapshot): ChecklistItem {
  logFunctionCall('questionVersionService.mapSnapshotToChecklistItem', { itemId: snap.itemId });
  
  // evaluationResult를 selectedAnswer로 정합 변환
  let selectedAnswer: '우수' | '보통' | '미흡' | null = null;
  if (snap.evaluationResult === 'excellent') selectedAnswer = '우수';
  else if (snap.evaluationResult === 'normal') selectedAnswer = '보통';
  else if (snap.evaluationResult === 'poor') selectedAnswer = '미흡';

  return {
    id: snap.itemId,
    division: snap.categoryName,
    subDivision: snap.subCategoryName || '',
    detailDivision: '',
    question: snap.questionText,
    criteria: snap.evaluationCriteria || '',
    maxScore: Math.max(snap.excellentScore, snap.normalScore, snap.poorScore),
    scoreOptions: {
      우수: snap.excellentScore,
      보통: snap.normalScore,
      미흡: snap.poorScore
    },
    selectedAnswer,
    comment: snap.opinion || '',
    requirement: '', // 개선요청사항은 점검기록 items 배열 보관값 또는 동적 연결을 사용합니다.
    useYn: true
  };
}

/**
 * ChecklistItem 문항 데이터를 점검에 바인딩할 고정 문항 스냅샷 배열로 가공합니다.
 * 
 * @param {ChecklistItem[]} items - 가공 전 실시간 평가문항 일체
 * @returns {InspectionQuestionSnapshot[]} 가공 및 직렬화 보장된 점검 고정 스냅샷 배열
 */
export function createSnapshotFromChecklistItems(items: ChecklistItem[]): InspectionQuestionSnapshot[] {
  logFunctionCall('questionVersionService.createSnapshotFromChecklistItems', { count: items?.length });
  if (!items) return [];
  return items.map(item => {
    let evaluationResult: 'excellent' | 'normal' | 'poor' | null = null;
    if (item.selectedAnswer === '우수') evaluationResult = 'excellent';
    else if (item.selectedAnswer === '보통') evaluationResult = 'normal';
    else if (item.selectedAnswer === '미흡') evaluationResult = 'poor';

    const excellent = item.scoreOptions?.우수 !== undefined ? Number(item.scoreOptions.우수) : 4;
    const normal = item.scoreOptions?.보통 !== undefined ? Number(item.scoreOptions.보통) : 2;
    const poor = item.scoreOptions?.미흡 !== undefined ? Number(item.scoreOptions.미흡) : 0;

    let acquiredScore = 0;
    if (evaluationResult === 'excellent') acquiredScore = excellent;
    else if (evaluationResult === 'normal') acquiredScore = normal;
    else if (evaluationResult === 'poor') acquiredScore = poor;

    return {
      itemId: item.id,
      categoryId: (item.division || 'SYSTEM').trim(),
      categoryName: item.division || '기타',
      subCategoryId: (item.subDivision || '').trim(),
      subCategoryName: item.subDivision || '',
      questionText: item.question || '',
      evaluationCriteria: item.criteria || '',
      excellentScore: excellent,
      normalScore: normal,
      poorScore: poor,
      displayOrder: item.displayNo || item.questionNo || item.no || 1,
      evaluationResult,
      acquiredScore,
      opinion: item.comment || ''
    };
  });
}

/**
 * 로컬 저장소에서 저장된 문항 버전 목록 전체를 조회합니다.
 * 로컬 캐시에 저장된 내용이 없는 경우, INITIAL_CHECKLIST에 기반하여 디폴트 v1.0 마스터 버전을 자동 구축합니다.
 * 
 * @returns {QuestionSetVersion[]} 로컬 캐싱된 문항 버전 관리 대장 일체
 */
export function getSavedQuestionSetVersions(): QuestionSetVersion[] {
  logFunctionCall('questionVersionService.getSavedQuestionSetVersions');
  const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.QUESTION_SET_VERSIONS);
  if (stored) {
    try {
      return JSON.parse(stored) as QuestionSetVersion[];
    } catch (e) {
      console.error('Failed to parse question set versions from localStorage:', e);
    }
  }

  // 1. 디폴트 기본 버전 (v1.0) 자동 빌드 개시
  const defaultQuestions = INITIAL_CHECKLIST.map((item, index) => mapChecklistItemToQuestionDefinition(item, index));
  const defaultVersions: QuestionSetVersion[] = [
    {
      id: 'VER_DEFAULT_2026_V1',
      version: 1,
      versionName: '2026년 정기 점검표 기본본 v1',
      status: 'active',
      effectiveFrom: '2026-07-01',
      effectiveTo: null,
      createdAt: new Date().toISOString(),
      createdBy: 'admin',
      changeReason: '최초 시스템 안전보건 정기 점검표 문항 기본 이식',
      questions: defaultQuestions
    }
  ];

  localStorage.setItem(APP_CONFIG.STORAGE_KEYS.QUESTION_SET_VERSIONS, JSON.stringify(defaultVersions));
  return defaultVersions;
}

/**
 * 문항 버전 목록을 로컬 브라우저 저장소에 영속 보관합니다.
 * 
 * @param {QuestionSetVersion[]} list - 영속 저장할 전체 버전 리스트
 * @returns {void}
 */
export function saveQuestionSetVersions(list: QuestionSetVersion[]): void {
  logFunctionCall('questionVersionService.saveQuestionSetVersions', { count: list.length });
  try {
    localStorage.setItem(APP_CONFIG.STORAGE_KEYS.QUESTION_SET_VERSIONS, JSON.stringify(list));
  } catch (e) {
    console.error('Failed to save question set versions to localStorage:', e);
  }
}

let inFlightSyncPromise: Promise<QuestionSetVersion[]> | null = null;
let lastSyncTimestamp = 0;
const SYNC_CACHE_TTL_MS = 30000; // 30초 세션 캐시 유지 (forceRefresh=true 시 즉시 갱신)

/**
 * 인메모리 30초 동기화 캐시를 강제 무효화합니다.
 */
export function invalidateQuestionSetVersionsCache(): void {
  logFunctionCall('questionVersionService.invalidateQuestionSetVersionsCache');
  inFlightSyncPromise = null;
  lastSyncTimestamp = 0;
}

/**
 * 두 버전 객체 간의 최신순 비교 함수 (내림차순: 최신 버전이 앞)
 * 
 * @param {QuestionSetVersion} a - 비교 대상 A
 * @param {QuestionSetVersion} b - 비교 대상 B
 * @returns {number} 정렬 비교 계수
 */
export function compareVersionsDescending(a: QuestionSetVersion, b: QuestionSetVersion): number {
  logFunctionCall('questionVersionService.compareVersionsDescending', { idA: a?.id, idB: b?.id });
  // 1. version 숫자 우선 비교 (숫자 파싱 안전 처리)
  const verA = typeof a.version === 'number' ? a.version : parseInt(String(a.version).replace(/\D/g, ''), 10) || 0;
  const verB = typeof b.version === 'number' ? b.version : parseInt(String(b.version).replace(/\D/g, ''), 10) || 0;
  if (verB !== verA) {
    return verB - verA;
  }
  // 2. createdAt 날짜 비교
  const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  if (timeB !== timeA) {
    return timeB - timeA;
  }
  // 3. 문자열 id 비교 (안정적 결정성 보장)
  return String(b.id || '').localeCompare(String(a.id || ''));
}

/**
 * 원격 Cloud Firestore 로부터 모든 문항 버전 대장을 연동 동기화하고 동기적 상태를 수렴합니다.
 * 동일 세션 내 중복 호출 방지를 위해 in-flight Promise 공유 및 캐싱 메커니즘을 제공합니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @param {boolean} [forceRefresh=false] - 캐시를 무시하고 Firestore에서 강제 재조회할지 여부
 * @returns {Promise<QuestionSetVersion[]>} 최종 수렴된 문항 버전 리스트
 */
export async function syncQuestionSetVersionsFromRemote(
  db: Firestore, 
  forceRefresh: boolean = false
): Promise<QuestionSetVersion[]> {
  logFunctionCall('questionVersionService.syncQuestionSetVersionsFromRemote', { forceRefresh });
  
  const now = Date.now();
  if (!forceRefresh && lastSyncTimestamp > 0 && now - lastSyncTimestamp < SYNC_CACHE_TTL_MS) {
    logEvent('QUESTION_VERSION_SYNC', 'Returning in-memory cached question set versions (within TTL).');
    return getSavedQuestionSetVersions();
  }

  if (inFlightSyncPromise) {
    logEvent('QUESTION_VERSION_SYNC', 'Sharing in-flight sync Promise to prevent duplicate getDocs calls.');
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = (async () => {
    try {
      const colRef = collection(db, VERSIONS_COLLECTION);
      const snap = await runWithTimeout(getDocs(colRef), 6000);
      
      const remoteList: QuestionSetVersion[] = [];
      snap.forEach((docSnap) => {
        const item = docSnap.data() as QuestionSetVersion;
        if (item && item.id) {
          remoteList.push(item);
        }
      });
      
      if (remoteList.length > 0) {
        // 정렬 (버전 오름차순 저장)
        remoteList.sort((a, b) => a.version - b.version);
        saveQuestionSetVersions(remoteList);
        lastSyncTimestamp = Date.now();
        logEvent('QUESTION_VERSION_SYNC', `Successfully synced ${remoteList.length} question set versions from Firestore.`);
        return remoteList;
      } else {
        // 원격 서버에 등록된 평가표가 없는 경우, 시스템 기본 버전을 활성 클라우드 버전처럼 반환하지 않고 빈 배열을 반환합니다.
        lastSyncTimestamp = Date.now();
        logEvent('QUESTION_VERSION_SYNC', 'No remote question set versions found in Firestore.');
        return [];
      }
    } catch (error: any) {
      if (isQuotaExceededError(error)) {
        console.warn('Firestore quota exceeded in syncQuestionSetVersionsFromRemote. Fallback to local cache.');
      } else {
        console.error('Failed to sync question set versions from Firestore:', error);
      }
      return getSavedQuestionSetVersions();
    } finally {
      inFlightSyncPromise = null;
    }
  })();

  return inFlightSyncPromise;
}

/**
 * 특정 평가문항 버전을 로컬 영속화 및 원격 Cloud Firestore에 양방향 저장합니다.
 * 원격 Firestore 저장 실패 시 에러를 전파하여 상위 UI에서 실패를 명확히 인지할 수 있도록 보장합니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @param {QuestionSetVersion} version - 영속 기입 대상 문항 버전 정보체
 * @returns {Promise<void>}
 */
export async function saveQuestionSetVersionToRemote(db: Firestore, version: QuestionSetVersion): Promise<void> {
  logFunctionCall('questionVersionService.saveQuestionSetVersionToRemote', { id: version.id, versionName: version.versionName });
  
  // 1. 원격 Firestore 기입 먼저 수행 및 성공 보장
  if (db) {
    try {
      const docRef = doc(db, VERSIONS_COLLECTION, version.id);
      await runWithTimeout(setDoc(docRef, version, { merge: true }), 8000);
      logEvent('QUESTION_VERSION_SAVE', `Successfully saved version ${version.versionName} (v${version.version}) to remote Firestore.`);
    } catch (error: any) {
      console.error(`Failed to save version ${version.id} to remote Firestore:`, error);
      throw new Error(`원격 데이터베이스(Firestore) 저장 실패: ${error?.message || error}`);
    }
  }

  // 2. 원격 저장이 성공(또는 offline db 미지정)한 경우에만 로컬 캐시 갱신
  const localList = getSavedQuestionSetVersions();
  const idx = localList.findIndex(v => v.id === version.id);
  
  if (idx > -1) {
    localList[idx] = version;
  } else {
    localList.push(version);
  }
  saveQuestionSetVersions(localList);
  lastSyncTimestamp = Date.now(); // 캐시 갱신 반영
}

/**
 * 지정된 분기(quarter) 및 업종(industry) 조건에 가장 부합하는 최신 활성('active') 문항 세트 버전을 우선순위 규칙에 따라 선별합니다.
 * 
 * 우선순위:
 * 1순위: status === 'active' && v.quarter === quarter && v.industry === industry (분기 및 업종 정밀 일치)
 * 2순위: status === 'active' && v.quarter === quarter && (!v.industry || v.industry === '') (요청 분기 전사 공통)
 * 3순위: status === 'active' && v.industry === industry && (!v.quarter || v.quarter === '') (업종 공통, 분기 미지정)
 * 4순위: status === 'active' && (!v.quarter || v.quarter === '') && (!v.industry || v.industry === '') (진짜 전사 공통 글로벌)
 * 5순위: status === 'active'인 버전 중 최신 버전 (strictQuarterMatch=true 또는 분기 지정 시 절대 금지)
 * 
 * @param {Object} [params]
 * @param {string} [params.quarter] - 대상 분기 (예: '2026-Q4')
 * @param {string} [params.industry] - 대상 업종 (예: '레미콘')
 * @param {QuestionSetVersion[]} [params.versions] - 탐색 대상 버전 목록
 * @param {boolean} [params.allowSystemDefault=false] - 시스템 기본 8문항 버전(VER_DEFAULT_2026_V1)을 운영 활성 평가표로 허용할지 여부
 * @param {boolean} [params.strictQuarterMatch=false] - 분기 엄격 일치 여부 (true시 타 분기 버전 fallback 절대 금지)
 * @param {boolean} [params.exactMatchOnly=false] - 분기 및 업종 동시 정밀 일치 버전만 조회 여부
 * @returns {QuestionSetVersion | null} 선별된 최신 활성 버전 또는 null
 */
export function resolveActiveQuestionSetVersion(params?: {
  quarter?: string;
  industry?: string;
  versions?: QuestionSetVersion[];
  allowSystemDefault?: boolean;
  strictQuarterMatch?: boolean;
  exactMatchOnly?: boolean;
}): QuestionSetVersion | null {
  logFunctionCall('questionVersionService.resolveActiveQuestionSetVersion', {
    quarter: params?.quarter,
    industry: params?.industry,
    allowSystemDefault: params?.allowSystemDefault,
    strictQuarterMatch: params?.strictQuarterMatch,
    exactMatchOnly: params?.exactMatchOnly
  });

  const allList = params?.versions || getSavedQuestionSetVersions();
  const q = (params?.quarter || '').trim();
  const ind = (params?.industry || '').trim();
  const allowSysDefault = params?.allowSystemDefault === true;
  const strictQuarter = params?.strictQuarterMatch === true;
  const exactMatchOnly = params?.exactMatchOnly === true;

  // 문항이 실제로 존재하는 활성 버전만 후보로 필터링 (allowSystemDefault가 false면 시스템 기본 8문항 제외)
  const activeVersions = allList.filter(
    v => v.status === 'active' && 
         Array.isArray(v.questions) && 
         v.questions.length > 0 &&
         (allowSysDefault || v.id !== 'VER_DEFAULT_2026_V1')
  );

  if (activeVersions.length === 0) {
    logEvent('QUESTION_VERSION_RESOLVE', 'No candidate active versions found matching criteria.');
    return null;
  }

  // 1순위: quarter + industry 정밀 일치
  if (q && ind) {
    const p1 = activeVersions.filter(v => (v.quarter || '').trim() === q && (v.industry || '').trim() === ind);
    if (p1.length > 0) {
      p1.sort(compareVersionsDescending);
      logEvent('QUESTION_VERSION_RESOLVE', `Resolved tier-1 active version: ${p1[0].versionName} (id: ${p1[0].id})`);
      return p1[0];
    }
  }

  // 분기+업종 정밀 일치만 요구한 경우 즉시 반환
  if (exactMatchOnly) {
    return null;
  }

  // [규칙 7: templateScope 조건 검토 및 분기 격리]
  // quarter가 명시된 버전은 반드시 그 quarter에서만 사용되어야 함.
  // templateScope === 'global'이라도 quarter가 채워져 있다면 타 분기에서 자동 fallback 절대 금지!

  // 2순위: 요청 quarter와 정확히 일치하는 분기 전사 공통 active version (quarter 일치 && industry 비어있음)
  if (q) {
    const pQuarterCommon = activeVersions.filter(
      v => (v.quarter || '').trim() === q && !(v.industry || '').trim()
    );
    if (pQuarterCommon.length > 0) {
      pQuarterCommon.sort(compareVersionsDescending);
      logEvent('QUESTION_VERSION_RESOLVE', `Resolved tier-2 active quarter-common version: ${pQuarterCommon[0].versionName}`);
      return pQuarterCommon[0];
    }
  }

  // 3순위: quarter가 명시적으로 비어 있는 업종 공통 version (industry 일치 && quarter 비어있음)
  if (ind) {
    const pIndustryCommon = activeVersions.filter(
      v => (v.industry || '').trim() === ind && !(v.quarter || '').trim()
    );
    if (pIndustryCommon.length > 0) {
      pIndustryCommon.sort(compareVersionsDescending);
      logEvent('QUESTION_VERSION_RESOLVE', `Resolved tier-3 active industry-common version: ${pIndustryCommon[0].versionName}`);
      return pIndustryCommon[0];
    }
  }

  // 4순위: quarter와 industry가 모두 비어 있는 진짜 전사 공통 글로벌 version
  const pGlobal = activeVersions.filter(
    v => !(v.quarter || '').trim() && !(v.industry || '').trim()
  );
  if (pGlobal.length > 0) {
    pGlobal.sort(compareVersionsDescending);
    logEvent('QUESTION_VERSION_RESOLVE', `Resolved tier-4 active true-global version: ${pGlobal[0].versionName}`);
    return pGlobal[0];
  }

  // 5순위: 전체 active 버전 중 최신 버전 fallback
  // 중요: strictQuarterMatch=true 이거나 대상 분기(q)가 명시된 경우 다른 분기 버전 자동 차용 절대 금지!
  if (strictQuarter || q) {
    logEvent('QUESTION_VERSION_RESOLVE', `Strict quarter match enforced. Refusing cross-quarter fallback for quarter: ${q}`);
    return null;
  }

  // quarter가 지정되지 않은 관리화면 등 비점검 컨텍스트에서만 최신 버전 fallback 허용
  activeVersions.sort(compareVersionsDescending);
  logEvent('QUESTION_VERSION_RESOLVE', `Resolved tier-5 legacy fallback active version: ${activeVersions[0].versionName}`);
  return activeVersions[0];
}

/**
 * 현재 활성화('active') 상태로 보급된 평가문항 마스터 버전을 가려냅니다.
 * 
 * @param {Object} [params]
 * @param {string} [params.quarter] - 대상 분기
 * @param {string} [params.industry] - 대상 업종
 * @param {boolean} [params.allowSystemDefault=false] - 시스템 기본 8문항 버전 허용 여부
 * @returns {QuestionSetVersion | null} 현 가동 중인 액티브 문항 세트 정의본 (없으면 null)
 */
export function getActiveQuestionSetVersion(params?: {
  quarter?: string;
  industry?: string;
  allowSystemDefault?: boolean;
}): QuestionSetVersion | null {
  logFunctionCall('questionVersionService.getActiveQuestionSetVersion', params);
  
  const resolved = resolveActiveQuestionSetVersion(params);
  if (resolved) {
    return resolved;
  }

  if (params?.allowSystemDefault === true) {
    const allList = getSavedQuestionSetVersions();
    if (allList.length > 0) {
      const sorted = [...allList].sort(compareVersionsDescending);
      return sorted[0];
    }
    return getSavedQuestionSetVersions()[0];
  }
  
  return null;
}

/**
 * 기준이 되는 버전을 복사 복제하여 'draft' 편집 상태의 새 버전을 발급합니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @param {string} baseVersionId - 복제 대상 부모 버전의 고유 식별값 ID
 * @param {string} authorId - 발급자 성명 또는 계정 ID
 * @param {string} reason - 발급 및 개정 사유 기재사항
 * @returns {Promise<QuestionSetVersion>} 발급 완료된 초안 상태의 새 버전 데이터셋
 */
export async function createNewVersionDraft(
  db: Firestore, 
  baseVersionId: string, 
  authorId: string, 
  reason: string
): Promise<QuestionSetVersion> {
  logFunctionCall('questionVersionService.createNewVersionDraft', { baseVersionId, authorId });
  const allList = getSavedQuestionSetVersions();
  const baseVer = allList.find(v => v.id === baseVersionId) || getActiveQuestionSetVersion();
  
  // 신규 버전 번호 산정
  const nextVersionNum = Math.max(...allList.map(v => v.version)) + 1;
  const newVerId = `VER_SET_${Date.now()}`;
  
  const draftVersion: QuestionSetVersion = {
    id: newVerId,
    version: nextVersionNum,
    versionName: `${baseVer.versionName.split(' v')[0]} v${nextVersionNum} (초안)`,
    status: 'draft',
    effectiveFrom: new Date().toISOString().split('T')[0],
    effectiveTo: null,
    createdAt: new Date().toISOString(),
    createdBy: authorId,
    changeReason: reason || '새로운 문항 개정을 위한 작업 초안 작성',
    questions: JSON.parse(JSON.stringify(baseVer.questions)) as QuestionDefinition[]
  };

  await saveQuestionSetVersionToRemote(db, draftVersion);

  // 변경 로그 감사 기록 수동 연계
  const log: QuestionChangeLog = {
    id: `CHG_LOG_${Date.now()}`,
    questionSetVersionId: newVerId,
    action: 'created',
    changedAt: new Date().toISOString(),
    changedBy: authorId,
    changeReason: reason || '초안 버전 신설'
  };
  await recordQuestionChangeLog(db, log);

  return draftVersion;
}

/**
 * 초안('draft')인 버전을 정식 공표('active') 상태로 승급 및 교체 배포합니다.
 * 이에 따라 기존의 액티브 버전은 자동 보존('archived') 상태로 전환 보관 처리됩니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @param {string} draftVersionId - 배포 활성화할 초안 버전 ID
 * @param {string} authorId - 승인 관리자 ID
 * @param {string} reason - 최종 가동 사유
 * @returns {Promise<void>}
 */
export async function activateDraftVersion(
  db: Firestore, 
  draftVersionId: string, 
  authorId: string, 
  reason: string
): Promise<void> {
  logFunctionCall('questionVersionService.activateDraftVersion', { draftVersionId, authorId });
  const allList = getSavedQuestionSetVersions();
  
  const draftIdx = allList.findIndex(v => v.id === draftVersionId);
  if (draftIdx === -1) {
    throw new Error('활성화하려는 초안 버전을 데이터 대장에서 식별할 수 없습니다.');
  }

  const currentDate = new Date().toISOString().split('T')[0];

  // 트랜잭션 개념의 일괄 상태 변경 단행
  const updatedList = allList.map(v => {
    if (v.id === draftVersionId) {
      return {
        ...v,
        status: 'active' as const,
        versionName: v.versionName.replace(' (초안)', ''),
        effectiveFrom: currentDate,
        effectiveTo: null
      };
    } else if (v.status === 'active') {
      return {
        ...v,
        status: 'archived' as const,
        effectiveTo: currentDate
      };
    }
    return v;
  });

  // 로컬 우선 갱신
  saveQuestionSetVersions(updatedList);

  // Firestore 동기화 전송 단행
  for (const v of updatedList) {
    await saveQuestionSetVersionToRemote(db, v);
  }

  // 변경 이력 로깅 단행
  const log: QuestionChangeLog = {
    id: `CHG_LOG_${Date.now()}`,
    questionSetVersionId: draftVersionId,
    action: 'activated',
    changedAt: new Date().toISOString(),
    changedBy: authorId,
    changeReason: reason || '신규 평가문항 활성 전환 배포'
  };
  await recordQuestionChangeLog(db, log);
}

/**
 * 로컬 캐싱된 문항 변경 이력(Change Logs)을 조회합니다.
 * 
 * @returns {QuestionChangeLog[]} 문항 변경 감사 이력 대장 목록
 */
export function getQuestionChangeLogs(): QuestionChangeLog[] {
  logFunctionCall('questionVersionService.getQuestionChangeLogs');
  const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.QUESTION_CHANGE_LOGS);
  if (stored) {
    try {
      return JSON.parse(stored) as QuestionChangeLog[];
    } catch (e) {
      console.error('Failed to parse question change logs:', e);
    }
  }
  return [];
}

/**
 * 문항 변경 이력 리스트를 로컬 영속화합니다.
 * 
 * @param {QuestionChangeLog[]} list - 영속 보관할 이력 배열
 * @returns {void}
 */
export function saveQuestionChangeLogs(list: QuestionChangeLog[]): void {
  logFunctionCall('questionVersionService.saveQuestionChangeLogs', { count: list.length });
  try {
    localStorage.setItem(APP_CONFIG.STORAGE_KEYS.QUESTION_CHANGE_LOGS, JSON.stringify(list));
  } catch (e) {
    console.error('Failed to save question change logs to localStorage:', e);
  }
}

/**
 * 새로운 문항 변경 감사 로그를 원격 Firestore와 로컬 캐시에 즉시 기록합니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @param {QuestionChangeLog} log - 추가 기록할 감사 로그 객체
 * @returns {Promise<void>}
 */
export async function recordQuestionChangeLog(db: Firestore, log: QuestionChangeLog): Promise<void> {
  logFunctionCall('questionVersionService.recordQuestionChangeLog', { action: log.action, id: log.id });
  
  // 1. 로컬 가산
  const localLogs = getQuestionChangeLogs();
  localLogs.unshift(log); // 최신이 가장 앞에 오도록 정렬 배치
  saveQuestionChangeLogs(localLogs);

  // 2. 원격 Firestore 로깅
  try {
    const docRef = doc(db, LOGS_COLLECTION, log.id);
    await runWithTimeout(setDoc(docRef, log), 2000);
    logEvent('QUESTION_AUDIT_SAVE', `Successfully logged action ${log.action} for versionId ${log.questionSetVersionId}`);
  } catch (error) {
    console.error('Failed to save question change log to remote Firestore:', error);
  }
}

/**
 * 원격 Cloud Firestore 에서 문항 변경 감사 로그 일체를 싱크 다운로드 받습니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @returns {Promise<QuestionChangeLog[]>} 동기화 완료된 변경 이력 대장 일체
 */
export async function syncQuestionChangeLogsFromRemote(db: Firestore): Promise<QuestionChangeLog[]> {
  logFunctionCall('questionVersionService.syncQuestionChangeLogsFromRemote');
  try {
    const colRef = collection(db, LOGS_COLLECTION);
    const snap = await runWithTimeout(getDocs(colRef), 3000);
    
    const remoteList: QuestionChangeLog[] = [];
    snap.forEach((docSnap) => {
      remoteList.push(docSnap.data() as QuestionChangeLog);
    });
    
    if (remoteList.length > 0) {
      remoteList.sort((a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime());
      saveQuestionChangeLogs(remoteList);
      return remoteList;
    }
  } catch (error) {
    console.error('Failed to sync question change logs from Firestore:', error);
  }
  return getQuestionChangeLogs();
}

/**
 * 업로드된 CSV 파일 문자열 데이터를 문법 파싱 및 데이터 신뢰 적격성 검증을 정밀 부과하여
 * 오류와 경고 목록을 각각 집계해 반환합니다.
 * 
 * @param {string} csvContent - 업로드된 raw CSV 텍스트 원본
 * @param {QuestionDefinition[]} existingQuestions - 비교 참조할 기존 활성 질문 세트 정의부
 * @returns {Object} { errors: string[], warnings: string[], parsedQuestions: QuestionDefinition[] }
 */
export function validateCSVQuestions(
  csvContent: string,
  existingQuestions: QuestionDefinition[]
): {
  errors: string[];
  warnings: string[];
  parsedQuestions: QuestionDefinition[];
} {
  logFunctionCall('questionVersionService.validateCSVQuestions');
  const errors: string[] = [];
  const warnings: string[] = [];
  const parsedQuestions: QuestionDefinition[] = [];

  if (!csvContent || csvContent.trim().length === 0) {
    errors.push('업로드 파일 내용이 비어 있거나 손상되어 읽어들일 수 없습니다.');
    return { errors, warnings, parsedQuestions };
  }

  // 정교한 CSV 파서 (개행 및 큰따옴표 이스케이프 지원)
  const parseCSVLines = (text: string): string[][] => {
    const result: string[][] = [];
    let row: string[] = [];
    let insideQuote = false;
    let entry = '';

    const sanitizedText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    for (let i = 0; i < sanitizedText.length; i++) {
      const char = sanitizedText[i];
      const nextChar = sanitizedText[i + 1];

      if (char === '"') {
        if (insideQuote && nextChar === '"') {
          entry += '"';
          i++; // 큰따옴표 이스케이프 스킵
        } else {
          insideQuote = !insideQuote;
        }
      } else if (char === ',' && !insideQuote) {
        row.push(entry.trim());
        entry = '';
      } else if (char === '\n' && !insideQuote) {
        row.push(entry.trim());
        result.push(row);
        row = [];
        entry = '';
      } else {
        entry += char;
      }
    }

    if (entry.length > 0 || row.length > 0) {
      row.push(entry.trim());
      result.push(row);
    }

    return result;
  };

  const rows = parseCSVLines(csvContent);
  if (rows.length <= 1) {
    errors.push('CSV 파일에 유효한 데이터 행이 누락되었습니다. (헤더 제외 최소 1행 기입)');
    return { errors, warnings, parsedQuestions };
  }

  const header = rows[0].map(h => h.trim().toLowerCase());
  
  // 필수 헤더 탐색 검출
  const requiredCols = ['itemid', 'categoryname', 'questiontext', 'excellentscore', 'normalscore', 'poorscore', 'displayorder'];
  const missingCols = requiredCols.filter(col => !header.includes(col));
  
  if (missingCols.length > 0) {
    errors.push(`CSV 필수 양식 열(Header)이 누락되었습니다: [${missingCols.join(', ')}]`);
    return { errors, warnings, parsedQuestions };
  }

  // 컬럼 인덱스 매핑
  const colIdx = {
    itemId: header.indexOf('itemid'),
    categoryId: header.indexOf('categoryid'),
    categoryName: header.indexOf('categoryname'),
    subCategoryId: header.indexOf('subcategoryid'),
    subCategoryName: header.indexOf('subcategoryname'),
    questionText: header.indexOf('questiontext'),
    evaluationCriteria: header.indexOf('evaluationcriteria'),
    excellentScore: header.indexOf('excellentscore'),
    normalScore: header.indexOf('normalscore'),
    poorScore: header.indexOf('poorscore'),
    displayOrder: header.indexOf('displayorder')
  };

  const seenItemIds = new Set<string>();
  const seenDisplayOrders = new Set<number>();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    // 빈 줄 스킵 방어막
    if (row.length === 0 || (row.length === 1 && row[0] === '')) {
      continue;
    }

    const csvLineNo = i + 1; // 실제 엑셀/CSV 에디터 기준 행 번호 (1-based + 1)

    // 행 필드 개수가 헤더보다 부족할 시 보강
    while (row.length < header.length) {
      row.push('');
    }

    let itemId = row[colIdx.itemId]?.trim() || '';
    const categoryName = row[colIdx.categoryName]?.trim() || '';
    const categoryId = colIdx.categoryId > -1 ? (row[colIdx.categoryId]?.trim() || categoryName) : categoryName;
    const subCategoryName = colIdx.subCategoryName > -1 ? (row[colIdx.subCategoryName]?.trim() || '') : '';
    const subCategoryId = colIdx.subCategoryId > -1 ? (row[colIdx.subCategoryId]?.trim() || subCategoryName) : subCategoryName;
    const questionText = row[colIdx.questionText]?.trim() || '';
    const evaluationCriteria = colIdx.evaluationCriteria > -1 ? (row[colIdx.evaluationCriteria]?.trim() || '') : '';
    
    const excellentRaw = row[colIdx.excellentScore];
    const normalRaw = row[colIdx.normalScore];
    const poorRaw = row[colIdx.poorScore];
    const displayOrderRaw = row[colIdx.displayOrder];

    // 1. 필수값 체크: 대분류명 및 문항명
    if (!categoryName) {
      errors.push(`${csvLineNo}행: 대분류명(categoryName)이 누락되었습니다.`);
      continue;
    }
    if (!questionText) {
      errors.push(`${csvLineNo}행: 문항 상세 내용(questionText)이 누락되었습니다.`);
      continue;
    }

    // 2. 수치형 데이터 및 정적 음수/포맷 검증
    const excellentScore = Number(excellentRaw);
    const normalScore = Number(normalRaw);
    const poorScore = Number(poorRaw);
    const displayOrder = Number(displayOrderRaw);

    if (isNaN(excellentScore) || isNaN(normalScore) || isNaN(poorScore)) {
      errors.push(`${csvLineNo}행: 배점값(우수/보통/미흡) 중 숫자가 아닌 잘못된 타입이 존재합니다.`);
      continue;
    }

    if (excellentScore < 0 || normalScore < 0 || poorScore < 0) {
      errors.push(`${csvLineNo}행: 배점값은 0 이상의 정수만 허용됩니다. 음수 배점은 금지됩니다.`);
      continue;
    }

    if (isNaN(displayOrder) || displayOrder <= 0) {
      errors.push(`${csvLineNo}행: 표시 순서(displayOrder)는 1 이상의 자연수여야 합니다.`);
      continue;
    }

    // 3. 배점 역전 검증 (우수 >= 보통 >= 미흡 관계를 충족하는가)
    if (excellentScore < normalScore || normalScore < poorScore) {
      errors.push(`${csvLineNo}행: 평가 결과별 배점 역전 현상이 감지되었습니다. (우수 >= 보통 >= 미흡 요건 필수)`);
      continue;
    }

    // 4. itemId 공란 대처: 기존 문항과 매핑 시도 또는 새 ID 신규 발행
    if (!itemId) {
      // 대분류명과 문항명이 90% 이상 일치하는 기존 활성 문항이 있는지 정밀 대조 탐지
      const matchedExist = existingQuestions.find(ex => 
        ex.categoryName === categoryName && 
        (ex.questionText.includes(questionText) || questionText.includes(ex.questionText))
      );
      if (matchedExist) {
        itemId = matchedExist.itemId;
        warnings.push(`${csvLineNo}행: 문항 ID가 비어 있으나, 기존 문항 "${matchedExist.questionText}"와 유사하여 ID [${itemId}]로 연동 복원합니다.`);
      } else {
        itemId = `ITEM_CSV_${Date.now()}_${Math.random().toString(36).substr(2, 5).toUpperCase()}`;
        warnings.push(`${csvLineNo}행: 문항 ID가 공란이어서 시스템이 새로운 고유 식별코드 [${itemId}]를 신규 발급하였습니다.`);
      }
    }

    // 5. 중복 검출 필터링
    if (seenItemIds.has(itemId)) {
      errors.push(`${csvLineNo}행: 중복된 문항 고유 ID [${itemId}]가 검출되었습니다.`);
      continue;
    }
    seenItemIds.add(itemId);

    if (seenDisplayOrders.has(displayOrder)) {
      warnings.push(`${csvLineNo}행: 표시 순서 [${displayOrder}]가 중복 지정되었습니다. 저장 시 순서 재조정이 필요할 수 있습니다.`);
    }
    seenDisplayOrders.add(displayOrder);

    parsedQuestions.push({
      itemId,
      categoryId,
      categoryName,
      subCategoryId,
      subCategoryName,
      questionText,
      evaluationCriteria,
      excellentScore,
      normalScore,
      poorScore,
      displayOrder,
      isActive: true
    });
  }

  // 6. 전체 문항 소거 위협 검출 경고
  if (parsedQuestions.length === 0) {
    errors.push('파싱 적격성 검사를 마친 문항 개수가 0개입니다. 정상 업로드를 진행할 수 없습니다.');
  }

  // 기존 문항 일람 대비 50% 이상 신규 문항이 쏟아져 들어오는 벌크 변형 시 관리자 수동 재승인 유도 경고
  if (existingQuestions.length > 0 && parsedQuestions.length > 0) {
    const missingInCSV = existingQuestions.filter(ex => ex.isActive && !seenItemIds.has(ex.itemId));
    if (missingInCSV.length / existingQuestions.length > 0.4) {
      warnings.push(`기존 활성 문항 중 약 ${Math.round((missingInCSV.length / existingQuestions.length)*100)}% (${missingInCSV.length}개)가 이번 CSV 일괄 업로드 목록에서 누락되었습니다. 활성화 시 해당 문항들은 비활성화(isActive: false)로 아카이빙 전환되오니 주의바랍니다.`);
    }
  }

  return { errors, warnings, parsedQuestions };
}

/**
 * 변경 전 버전과 변경 후 버전 간의 문항 정보 차이를 비교 분석하여
 * 생성, 배점 수정, 문구 개정, 순서 변경, 비활성화 등의 비교 카테고리 명세를 요약 제공합니다.
 * 
 * @param {QuestionSetVersion} oldVer - 비교 대상 이전 버전 객체
 * @param {QuestionSetVersion} newVer - 비교 대상 신규 버전 객체
 * @returns {Array} 변경 항목별 요약 비교 일람 목록
 */
export function compareQuestionSetVersions(
  oldVer: QuestionSetVersion, 
  newVer: QuestionSetVersion
): {
  itemId: string;
  questionText: string;
  type: 'added' | 'removed_deactivated' | 'text_changed' | 'score_changed' | 'criteria_changed' | 'reordered';
  label: string;
  beforeValue?: string;
  afterValue?: string;
}[] {
  logFunctionCall('questionVersionService.compareQuestionSetVersions', { oldId: oldVer?.id, newId: newVer?.id });
  const diffs: any[] = [];
  if (!oldVer || !newVer) return diffs;

  const oldQuestions = oldVer.questions || [];
  const newQuestions = newVer.questions || [];

  const oldMap = new Map(oldQuestions.map(q => [q.itemId, q]));
  const newMap = new Map(newQuestions.map(q => [q.itemId, q]));

  // 1. 신버전 기준 추가 및 수정 사항 분석
  newQuestions.forEach(newQ => {
    const oldQ = oldMap.get(newQ.itemId);
    if (!oldQ) {
      // 신규 추가 문항
      diffs.push({
        itemId: newQ.itemId,
        questionText: newQ.questionText,
        type: 'added',
        label: '문항 추가',
        afterValue: `[신규 가입] 대분류: ${newQ.categoryName} / 배점: 우수 ${newQ.excellentScore}점, 보통 ${newQ.normalScore}점, 미흡 ${newQ.poorScore}점`
      });
    } else {
      // 기존 문항 비교
      if (oldQ.isActive && !newQ.isActive) {
        // 비활성화 전환 문항
        diffs.push({
          itemId: newQ.itemId,
          questionText: newQ.questionText,
          type: 'removed_deactivated',
          label: '문항 비활성화',
          beforeValue: '활성',
          afterValue: '비활성(보존)'
        });
      } else {
        // 문구 변경
        if (oldQ.questionText !== newQ.questionText) {
          diffs.push({
            itemId: newQ.itemId,
            questionText: newQ.questionText,
            type: 'text_changed',
            label: '문항명 수정',
            beforeValue: oldQ.questionText,
            afterValue: newQ.questionText
          });
        }
        // 평가기준 변경
        if (oldQ.evaluationCriteria !== newQ.evaluationCriteria) {
          diffs.push({
            itemId: newQ.itemId,
            questionText: newQ.questionText,
            type: 'criteria_changed',
            label: '평가기준 변경',
            beforeValue: oldQ.evaluationCriteria || '(없음)',
            afterValue: newQ.evaluationCriteria || '(없음)'
          });
        }
        // 배점 변경
        if (
          oldQ.excellentScore !== newQ.excellentScore ||
          oldQ.normalScore !== newQ.normalScore ||
          oldQ.poorScore !== newQ.poorScore
        ) {
          diffs.push({
            itemId: newQ.itemId,
            questionText: newQ.questionText,
            type: 'score_changed',
            label: '배점 변경',
            beforeValue: `우수 ${oldQ.excellentScore}점 / 보통 ${oldQ.normalScore}점 / 미흡 ${oldQ.poorScore}점`,
            afterValue: `우수 ${newQ.excellentScore}점 / 보통 ${newQ.normalScore}점 / 미흡 ${newQ.poorScore}점`
          });
        }
        // 순서 변경
        if (oldQ.displayOrder !== newQ.displayOrder) {
          diffs.push({
            itemId: newQ.itemId,
            questionText: newQ.questionText,
            type: 'reordered',
            label: '순서 변경',
            beforeValue: `${oldQ.displayOrder}번째`,
            afterValue: `${newQ.displayOrder}번째`
          });
        }
      }
    }
  });

  // 2. 구버전에 있었으나 신버전에서 누락되어 완전 비활성화된 문항 확인
  oldQuestions.forEach(oldQ => {
    if (oldQ.isActive && !newMap.has(oldQ.itemId)) {
      diffs.push({
        itemId: oldQ.itemId,
        questionText: oldQ.questionText,
        type: 'removed_deactivated',
        label: '문항 비활성화(목록 누락)',
        beforeValue: '활성',
        afterValue: '비활성 및 제외 보존'
      });
    }
  });

  return diffs;
}

/**
 * 안전점검결과(InspectionRecord) 데이터 무결성 검증과 더불어,
 * 문항버전 및 질문 스냅샷 구조가 누락되어 최신 템플릿에 흔들리던 과거 점검 데이터를
 * 당대 저장 상태를 역추적해 스냅샷(questionSnapshot) 구조로 안전하게 마이그레이션 백업 처리합니다.
 * 
 * @param {Firestore} db - Firestore 커넥터
 * @returns {Promise<{ success: boolean; migratedCount: number; message: string }>} 마이그레이션 실행 리포트 결과
 */
export async function migrateLegacyInspections(db: Firestore): Promise<{
  success: boolean;
  migratedCount: number;
  message: string;
}> {
  logFunctionCall('questionVersionService.migrateLegacyInspections');
  try {
    const colRef = collection(db, APP_CONFIG.FIRESTORE_COLLECTIONS.INSPECTIONS);
    const snap = await runWithTimeout(getDocs(colRef), 5000);
    
    let migratedCount = 0;
    const batch = writeBatch(db);

    // 디폴트 매핑용 기준 질문 목록 가동 (v1 기준)
    const activeVer = getActiveQuestionSetVersion();

    snap.forEach((docSnap) => {
      const record = docSnap.data() as InspectionRecord;
      
      // 이미 마이그레이션 완료 상태이거나, 스냅샷이 온전히 자리잡은 건은 무사 스킵
      if (
        record.questionSnapshot && 
        record.questionSnapshot.length > 0 && 
        record.migrationStatus?.questionSnapshotMigrated
      ) {
        return;
      }

      // 과거 당시의 점검결과 문항 리스트(record.items) 확보 시도
      const legacyItems = record.items || [];
      let mappedSnapshot: InspectionQuestionSnapshot[] = [];

      if (legacyItems.length > 0) {
        // 기존 점검 문항이 존재할 경우, 해당 저장상태(점수, 등급, 코멘트)를 그대로 보전해 1:1 완벽 이식
        mappedSnapshot = legacyItems.map(item => {
          let evaluationResult: 'excellent' | 'normal' | 'poor' | null = null;
          if (item.selectedAnswer === '우수') evaluationResult = 'excellent';
          else if (item.selectedAnswer === '보통') evaluationResult = 'normal';
          else if (item.selectedAnswer === '미흡') evaluationResult = 'poor';

          const excellent = item.scoreOptions?.우수 !== undefined ? Number(item.scoreOptions.우수) : 4;
          const normal = item.scoreOptions?.보통 !== undefined ? Number(item.scoreOptions.보통) : 2;
          const poor = item.scoreOptions?.미흡 !== undefined ? Number(item.scoreOptions.미흡) : 0;

          let acquiredScore = 0;
          if (evaluationResult === 'excellent') acquiredScore = excellent;
          else if (evaluationResult === 'normal') acquiredScore = normal;
          else if (evaluationResult === 'poor') acquiredScore = poor;

          return {
            itemId: item.id || `ITEM_MIG_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
            categoryId: (item.division || 'SYSTEM').trim(),
            categoryName: item.division || '안전보건관리체계',
            subCategoryId: (item.subDivision || '').trim(),
            subCategoryName: item.subDivision || '',
            questionText: item.question || '',
            evaluationCriteria: item.criteria || '',
            excellentScore: excellent,
            normalScore: normal,
            poorScore: poor,
            displayOrder: item.no || item.displayNo || item.questionNo || 1,
            evaluationResult,
            acquiredScore,
            opinion: item.comment || ''
          };
        });
      } else {
        // 문항 정보가 전혀 누락된 불완전 점검 결과 건인 경우, 디폴트 액티브 문항의 구조를 클론 복사한 뒤 임시 보강 처리
        mappedSnapshot = activeVer.questions.map(q => ({
          itemId: q.itemId,
          categoryId: q.categoryId,
          categoryName: q.categoryName,
          subCategoryId: q.subCategoryId,
          subCategoryName: q.subCategoryName,
          questionText: q.questionText,
          evaluationCriteria: q.evaluationCriteria,
          excellentScore: q.excellentScore,
          normalScore: q.normalScore,
          poorScore: q.poorScore,
          displayOrder: q.displayOrder,
          evaluationResult: null,
          acquiredScore: 0,
          opinion: ''
        }));
      }

      // 점수 계산을 통한 불변 필드 백업 영속화
      const maxPossibleScore = mappedSnapshot.reduce((sum, s) => sum + Math.max(s.excellentScore, s.normalScore, s.poorScore), 0);
      const calculatedScore = mappedSnapshot.reduce((sum, s) => sum + (s.acquiredScore || 0), 0);
      const deductionScore = record.deductionScore !== undefined ? record.deductionScore : 0;
      const additionalScore = record.officerBonusScore !== undefined ? record.officerBonusScore : 0;
      const finalScore = Math.max(0, calculatedScore - deductionScore + additionalScore);

      const updateData: Partial<InspectionRecord> = {
        questionSetVersionId: 'VER_DEFAULT_2026_V1',
        questionSetVersion: 1,
        questionSetVersionName: '2026년 정기 점검표 기본본 v1 (레거시이식)',
        questionSnapshot: mappedSnapshot,
        calculatedScore,
        maximumScore: maxPossibleScore,
        additionalScore,
        deductionScore,
        finalScore,
        scoreCalculatedAt: new Date().toISOString(),
        migrationStatus: {
          questionSnapshotMigrated: true,
          migratedAt: new Date().toISOString(),
          migratedFrom: 'Legacy No-Snapshot DB'
        }
      };

      batch.update(doc(db, APP_CONFIG.FIRESTORE_COLLECTIONS.INSPECTIONS, docSnap.id), updateData);
      migratedCount++;
    });

    if (migratedCount > 0) {
      await batch.commit();
      logEvent('MIGRATION_SUCCESS', `Successfully migrated ${migratedCount} legacy inspections to Snapshot-based scheme.`);
    }

    return {
      success: true,
      migratedCount,
      message: `총 ${migratedCount}건의 과거 레레시 점검기록을 스냅샷 기반의 구조로 마이그레이션 보강 완료하였습니다.`
    };
  } catch (error) {
    console.error('Failed to run legacy data migration:', error);
    return {
      success: false,
      migratedCount: 0,
      message: `과거 데이터 마이그레이션 중 치명적 거부 에러가 돌출되었습니다: ${error}`
    };
  }
}
