/**
 * @file accidentService.ts
 * @description 재해사고 데이터 수집, 가공, 유효성 정밀 검증 및 Cloud Firestore 데이터베이스 양방향 동기화를 전담하는 통합 서비스 모듈입니다.
 *              모든 함수 호출 시 상세 디버그 로그를 남기며, 트랜잭션 오류 발생 시 정성적인 다중 분기 오류 피드백을 지원합니다.
 */

import { doc, getDocs, setDoc, getDoc, collection, Firestore, updateDoc } from 'firebase/firestore';
import { runWithTimeout, isQuotaExceededError, db, ensureAccidentCloudWriteReady } from './firebase';
import { AccidentRecord, InspectionRecord } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { APP_CONFIG } from '../config';
import { getAuth, getIdToken, signInAnonymously } from 'firebase/auth';
import { removeUndefinedDeep } from './firestoreSanitizer';
import { getCurrentSession } from './authHelper';
import { trackFirestoreRead, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';

const ACCIDENTS_COLLECTION = APP_CONFIG.FIRESTORE_COLLECTIONS.ACCIDENTS;
const STORAGE_KEY_ACCIDENTS = APP_CONFIG.STORAGE_KEYS.ACCIDENTS;
const ACCIDENTS_LAST_FETCHED_KEY = 'safety_guardians_accidents_last_fetched';
const ACCIDENTS_TTL_MS = 60 * 60 * 1000; // 60분 (1시간)

let memoryAccidentsCache: { data: AccidentRecord[]; timestamp: number } | null = null;
let pendingAccidentsPromise: Promise<AccidentRecord[]> | null = null;
let bridgeDeductionsExecutedSession = false;

/**
 * 로컬 브라우저 저장소(LocalStorage)에 캐시된 재해사고 이력 목록을 조회합니다.
 * @function getSavedAccidents
 * @returns {AccidentRecord[]} 로컬 캐싱된 사고 이력 목록
 */
export function getSavedAccidents(): AccidentRecord[] {
  logFunctionCall('accidentService.getSavedAccidents');
  const stored = localStorage.getItem(STORAGE_KEY_ACCIDENTS);
  if (!stored) {
    return [];
  }
  try {
    return JSON.parse(stored) as AccidentRecord[];
  } catch (e) {
    console.error('Failed to parse accidents from localStorage:', e);
    return [];
  }
}

/**
 * 로컬 브라우저 저장소(LocalStorage)에 재해사고 이력 목록을 영속화하여 저장합니다.
 * @function saveAccidents
 * @param {AccidentRecord[]} accidents - 영속화 저장할 사고 이력 목록
 * @returns {void}
 */
export function saveAccidents(accidents: AccidentRecord[]): void {
  logFunctionCall('accidentService.saveAccidents', { count: accidents.length });
  try {
    localStorage.setItem(STORAGE_KEY_ACCIDENTS, JSON.stringify(accidents));
  } catch (e) {
    console.error('Failed to save accidents to localStorage:', e);
  }
}

/**
 * 날짜 문자열을 YYYY-MM-DD 포맷으로 정규화합니다.
 * @function normalizeDate
 * @param {string | undefined} dateStr - 정규화할 날짜 문자열
 * @returns {string | undefined} 정규화된 날짜 문자열 또는 undefined
 */
export function normalizeDate(dateStr: string | undefined): string | undefined {
  logFunctionCall('accidentService.normalizeDate', { dateStr });
  if (!dateStr) return undefined;
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  } catch {
    return dateStr;
  }
}

/**
 * Date 객체를 YYYY-MM-DD 형식의 문자열로 변환합니다.
 * UTC 시차로 인해 날짜가 밀리는 현상을 방지하기 위해 로컬 시간을 기준으로 변환합니다.
 * @function formatDateAsInputValue
 * @param {Date} date - 변환 대상 Date 객체
 * @returns {string} YYYY-MM-DD 포맷의 날짜 문자열
 */
function formatDateAsInputValue(date: Date): string {
  logFunctionCall('accidentService.formatDateAsInputValue', { date: date.toISOString() });
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 다양한 형태의 날짜 데이터(Date 객체, Timestamp, 포맷팅된 문자열 등)를 HTML date input과 호환되는 YYYY-MM-DD 문자열로 정규화합니다.
 * @function normalizeDateInputValue
 * @param {unknown} value - 정규화할 날짜 값
 * @returns {string} 정규화된 YYYY-MM-DD 날짜 문자열 또는 빈 문자열
 */
export function normalizeDateInputValue(value: unknown): string {
  logFunctionCall('accidentService.normalizeDateInputValue', { value });
  if (!value) {
    return "";
  }

  // Firestore Timestamp 형태 대응
  if (
    typeof value === "object" &&
    value !== null &&
    "toDate" in value &&
    typeof (value as { toDate?: unknown }).toDate === "function"
  ) {
    const date = (value as { toDate: () => Date }).toDate();
    return formatDateAsInputValue(date);
  }

  if (value instanceof Date) {
    return formatDateAsInputValue(value);
  }

  const raw = String(value).trim();

  const directMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (directMatch) {
    return `${directMatch[1]}-${directMatch[2]}-${directMatch[3]}`;
  }

  const numericMatch = raw.match(/^(\d{4})[./\s-]+(\d{1,2})[./\s-]+(\d{1,2})/);
  if (numericMatch) {
    const year = numericMatch[1];
    const month = numericMatch[2].padStart(2, "0");
    const day = numericMatch[3].padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    console.warn("[INVALID_HIRE_DATE]", { value });
    return "";
  }

  return formatDateAsInputValue(parsed);
}

/**
 * 재해사고 레코드 객체의 모든 날짜 필드를 정규화합니다.
 * @function normalizeAccidentDates
 * @param {AccidentRecord} record - 대상 재해사고 레코드 객체
 * @returns {AccidentRecord} 날짜가 정규화된 새 재해사고 레코드 객체
 */
export function normalizeAccidentDates(record: AccidentRecord): AccidentRecord {
  logFunctionCall('accidentService.normalizeAccidentDates', { recordId: record.id });
  
  const rawHireDate = 
    record.hireDate
    ?? (record as any).victimHireDate
    ?? (record as any).employmentDate
    ?? (record as any).joinDate
    ?? (record as any).entryDate
    ?? "";

  const normHireDate = normalizeDateInputValue(rawHireDate);

  return {
    ...record,
    accidentDate: normalizeDate(record.accidentDate) || new Date().toISOString().split('T')[0],
    birthDate: normalizeDate(record.birthDate || record.victimBirthdate),
    victimBirthdate: normalizeDate(record.victimBirthdate || record.birthDate),
    hireDate: normHireDate || null,
    victimHireDate: normHireDate || null,
  };
}

/**
 * 재해사고 레코드의 심각도를 보정합니다.
 * @function calculateAccidentSeverity
 * @param {AccidentRecord} record - 대상 재해사고 레코드 객체
 * @returns {AccidentRecord} 심각도가 보정된 새 재해사고 레코드 객체
 */
export function calculateAccidentSeverity(record: AccidentRecord): AccidentRecord {
  logFunctionCall('accidentService.calculateAccidentSeverity', { recordId: record.id });
  let severity = record.severity;
  if (record.absenceType === 'fatal') {
    severity = 'fatal';
  } else if (record.seriousAccidentStatus === 'yes') {
    severity = 'serious';
  } else if (record.absenceType === 'none') {
    severity = 'minor';
  } else {
    severity = 'lostTime';
  }
  return {
    ...record,
    severity
  };
}

/**
 * 저장 및 수정 요청 전 재해사고 이력의 유효성을 정밀 검증합니다.
 * @function validateAccidentForSave
 * @param {AccidentRecord} record - 검증할 재해사고 레코드 객체
 * @returns {{ isValid: boolean; errors: Record<string, string> }} 검증 결과 및 발견된 에러 메세지 맵
 */
export function validateAccidentForSave(record: AccidentRecord): { isValid: boolean; errors: Record<string, string> } {
  logFunctionCall('accidentService.validateAccidentForSave', { recordId: record.id });
  const errors: Record<string, string> = {};

  // 임시저장(초안, Draft) 상태인 경우, 필수 권한 필드에 대한 최소 검증만 수행하고 조기 반환
  if (record.status === 'draft') {
    if (!record.id) {
      errors.id = '임시저장을 위한 레코드 ID가 누락되었습니다.';
    }
    if (!record.siteId) {
      errors.siteId = '임시저장 시 사업장 선택은 필수입니다.';
    }
    return {
      isValid: Object.keys(errors).length === 0,
      errors
    };
  }

  if (!record.siteId) {
    errors.siteId = '사업장을 선택해 주십시오.';
  }
  if (!record.victimType) {
    errors.victimType = '피해자 구분은 필수 선택사항입니다.';
  }
  if (!record.victimName || !record.victimName.trim()) {
    errors.victimName = '피해자의 성명을 기입해 주십시오.';
  }
  if (!record.accidentDate) {
    errors.accidentDate = '재해일자를 지정해 주십시오.';
  }
  if (!record.accidentLocation || !record.accidentLocation.trim()) {
    errors.accidentLocation = '구체적인 재해 발생 장소를 입력해 주십시오.';
  }
  if (!record.seriousAccidentStatus) {
    errors.seriousAccidentStatus = '중대재해 등급 여부를 선별해 주십시오.';
  }
  if (!record.absenceType) {
    errors.absenceType = '휴업·사망 장해 구분을 선택해 주십시오.';
  }

  // 휴업일수 연동 검증
  if (record.absenceType === 'lost_time_30_plus') {
    if (record.lostWorkDays === undefined || record.lostWorkDays === null) {
      errors.lostWorkDays = '휴업일수를 입력해 주십시오.';
    } else {
      const days = Number(record.lostWorkDays);
      if (!Number.isInteger(days) || days < 30) {
        errors.lostWorkDays = '휴업재해(휴업 30일 이상)를 선택한 경우 휴업일수는 30일 이상이어야 합니다.';
      }
    }
  } else if (record.absenceType === 'lost_time') {
    if (record.lostWorkDays === undefined || record.lostWorkDays === null) {
      errors.lostWorkDays = '휴업일수를 입력해 주십시오.';
    } else {
      const days = Number(record.lostWorkDays);
      if (!Number.isInteger(days) || days < 4) {
        errors.lostWorkDays = '휴업일수는 4 이상의 정수만 가능합니다.';
      } else if (days >= 30) {
        errors.lostWorkDays = '휴업일수가 30일 이상인 경우 「휴업재해(휴업 30일 이상)」 구분을 선택해 주십시오.';
      }
    }
  }

  // 상해부위 최소 1개 이상 추가 의무 검증 (단, 수동 간이 입력 등의 레거시 연동 시에는 예외 적용 가능하도록 함)
  if (record.id && !record.id.startsWith('ACC_LEGACY_') && (!record.injuryBodyParts || record.injuryBodyParts.length === 0)) {
    errors.injuryBodyParts = '최소 한 개 이상의 상해 부위를 목록에 추가해 주십시오.';
  }

  // 상해분류 최소 1개 이상 선택 의무 검증
  if (record.id && !record.id.startsWith('ACC_LEGACY_') && (!record.injuryClassifications || record.injuryClassifications.length === 0)) {
    errors.injuryClassifications = '최소 한 개 이상의 상해 분류 유형을 체크해 주십시오.';
  } else if (record.injuryClassifications && record.injuryClassifications.includes('other') && (!record.injuryClassificationOther || !record.injuryClassificationOther.trim())) {
    errors.injuryClassificationOther = '기타 상해 분류에 대한 상세내용을 입력하십시오.';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors
  };
}

/**
 * 원격 Firestore 저장 페이로드 크기 최적화 및 보안 보장을 위해
 * 서명 이미지(Base64)를 제거하고 직렬화 구조만을 Firestore에 적재합니다.
 * @function stripSignaturesForFirestore
 * @param {any} cleanRecord - 원본 정제 완료된 레코드 객체
 * @returns {any} 서명 이미지가 제외된 Firestore 직렬화용 복제본
 */
function stripSignaturesForFirestore(cleanRecord: any): any {
  const payload = JSON.parse(JSON.stringify(cleanRecord));
  if (payload.approval && payload.approval.steps) {
    payload.approval.steps = payload.approval.steps.map((s: any) => ({
      ...s,
      signatureImageUrl: null
    }));
  }
  if (payload.approval && payload.approval.history) {
    payload.approval.history = payload.approval.history.map((h: any) => {
      if (h.steps) {
        h.steps = h.steps.map((s: any) => ({
          ...s,
          signatureImageUrl: null
        }));
      }
      return h;
    });
  }
  return payload;
}

/**
 * 신규 재해사고 이력을 원격 Firestore 및 로컬 캐시에 등록합니다.
 * @function createAccident
 * @param {AccidentRecord} record - 등록할 재해사고 이력 객체
 * @returns {Promise<void>}
 */
export async function createAccident(record: AccidentRecord): Promise<void> {
  logFunctionCall('accidentService.createAccident', { recordId: record.id });

  // 1. 세션 상태 선제 검증 (요구사항 4번)
  const authInstance = getAuth();
  if (!authInstance.currentUser) {
    try {
      await runWithTimeout(signInAnonymously(authInstance), 5000);
    } catch {
      throw new Error('UNAUTHENTICATED: 로그인이 필요합니다. 세션 정보를 찾을 수 없습니다.');
    }
  }

  // 클라우드 쓰기 준비성 확인 자가 보정 흐름 집행
  const session = getCurrentSession();
  if (session) {
    await ensureAccidentCloudWriteReady(session);
  }

  try {
    await getIdToken(authInstance.currentUser, true);
  } catch (err) {
    console.warn('Failed to refresh Firebase ID token:', err);
  }

  // 2. 날짜 정규화 및 심각도 보정 (요구사항 8번, 11번)
  let processed = normalizeAccidentDates(record);
  processed = calculateAccidentSeverity(processed);

  // 3. 정밀 필수값 유효성 검증 (요구사항 9번)
  const validation = validateAccidentForSave(processed);
  if (!validation.isValid) {
    const errMsg = Object.values(validation.errors).join(' | ');
    throw new Error(`VALIDATION_FAILED: ${errMsg}`);
  }

  // 4. 페이로드 정제 및 undefined 제거 (요구사항 7번)
  const clean = removeUndefinedDeep({
    ...processed,
    createdAt: processed.createdAt || new Date().toISOString(),
    createdBy: processed.createdBy || authInstance.currentUser.uid,
    createdByUid: processed.createdByUid || authInstance.currentUser.uid,
    updatedAt: new Date().toISOString(),
    updatedBy: authInstance.currentUser.uid,
    updatedByUid: authInstance.currentUser.uid
  });

  // 5. 원격 Firestore에 먼저 저장 시도 (요구사항 14번 준수 - 로컬은 보조수단)
  try {
    // 저장 직전 개발환경 로그 (피해자 성명, 생년월일, 사고경위 등 민감정보 비출력)
    console.info(
      "[ACCIDENT_HIRE_DATE_SAVE_CHECK]",
      {
        mode: "create",
        formHireDate: record.hireDate ?? null,
        existingHireDate: null,
        payloadHireDate: clean.hireDate ?? null
      }
    );

    const docRef = doc(db, ACCIDENTS_COLLECTION, clean.id);
    const firestorePayload = stripSignaturesForFirestore(clean);
    await runWithTimeout(setDoc(docRef, firestorePayload, { merge: true }), 5000); // 5초 타임아웃 부여
    logEvent('ACCIDENT_CREATE', `Successfully saved accident ${clean.id} to remote Firestore.`);
  } catch (err: any) {
    console.error('Remote save failed:', err);
    let userMsg = '사고 이력을 원격 데이터베이스에 저장하는 도중 오류가 발생하였습니다.';
    if (err.message?.includes('permission-denied') || err.code === 'permission-denied') {
      userMsg = 'PERMISSION_DENIED: 해당 사업장의 사고 기록 등록 권한이 없거나 차단되었습니다.';
    } else if (err.message?.includes('resource-exhausted') || err.code === 'resource-exhausted') {
      userMsg = 'RESOURCE_EXHAUSTED: 데이터베이스 일일 할당량(Quota)이 한계치에 도달했습니다. 내일 다시 시도해 주십시오.';
    } else if (err.message?.includes('timeout') || err.message?.includes('Timeout')) {
      userMsg = 'TIMEOUT: 네트워크 지연으로 인해 서버 연결이 타임아웃되었습니다. 잠시 후 다시 시도해 주십시오.';
    } else {
      userMsg = `DATABASE_ERROR: ${err.message || String(err)}`;
    }
    throw new Error(userMsg);
  }

  // 6. 원격 전송 성공 후에만 로컬 캐싱 업데이트 진행 (요구사항 14번)
  const localList = getSavedAccidents();
  const idx = localList.findIndex(a => a.id === clean.id);
  if (idx > -1) {
    localList[idx] = clean as AccidentRecord;
  } else {
    localList.push(clean as AccidentRecord);
  }
  localList.sort((a, b) => new Date(b.accidentDate).getTime() - new Date(a.accidentDate).getTime());
  saveAccidents(localList);
}

/**
 * 기존 재해사고 이력을 원격 Firestore 및 로컬 캐시에 수정 업데이트합니다.
 * @function updateAccident
 * @param {string} accidentId - 수정할 재해사고 ID
 * @param {Partial<AccidentRecord>} updates - 수정할 필드 목록
 * @returns {Promise<void>}
 */
export async function updateAccident(accidentId: string, updates: Partial<AccidentRecord>): Promise<void> {
  logFunctionCall('accidentService.updateAccident', { accidentId });

  // 1. 세션 상태 선제 검증
  const authInstance = getAuth();
  if (!authInstance.currentUser) {
    try {
      await runWithTimeout(signInAnonymously(authInstance), 5000);
    } catch {
      throw new Error('UNAUTHENTICATED: 로그인이 필요합니다. 세션 정보를 찾을 수 없습니다.');
    }
  }

  // 클라우드 쓰기 준비성 확인 자가 보정 흐름 집행
  const session = getCurrentSession();
  if (session) {
    await ensureAccidentCloudWriteReady(session);
  }

  // 1-2. 무조건 Firestore 원격 문서를 먼저 조회 (LocalStorage 우선 사용 제거)
  const documentRef = doc(db, ACCIDENTS_COLLECTION, accidentId);
  let remoteSnapshot;
  try {
    remoteSnapshot = await runWithTimeout(getDoc(documentRef), 5000);
  } catch (e: any) {
    throw new Error(`REMOTE_FETCH_FAILED: 원격 문서 조회 중 네트워크 오류가 발생했습니다. (${e.message || String(e)})`);
  }

  if (!remoteSnapshot.exists()) {
    throw new Error('REMOTE_ACCIDENT_NOT_FOUND');
  }

  const remoteRecord = {
    ...remoteSnapshot.data(),
    id: remoteSnapshot.id
  } as AccidentRecord;

  // 2. 수정 불가능 필드 강제 보존 병합 처리
  const mergedRecord = {
    ...remoteRecord,
    ...updates,
    id: remoteSnapshot.id,
    siteId: remoteRecord.siteId,
    createdAt: remoteRecord.createdAt,
    createdBy: remoteRecord.createdBy,
    createdByUid: remoteRecord.createdByUid,
  };

  // 날짜 정규화 및 심각도 보정
  let processed = normalizeAccidentDates(mergedRecord);
  processed = calculateAccidentSeverity(processed);

  // 최종 저장 페이로드 구성
  const finalRecord = {
    ...processed,
    id: remoteSnapshot.id,
    siteId: remoteRecord.siteId,
    createdAt: remoteRecord.createdAt,
    createdBy: remoteRecord.createdBy,
    createdByUid: remoteRecord.createdByUid,
    updatedAt: new Date().toISOString(),
    updatedBy: session?.id || authInstance.currentUser.uid,
    updatedByUid: authInstance.currentUser.uid
  };

  // 3. 정밀 필수값 유효성 검증
  const validation = validateAccidentForSave(finalRecord);
  if (!validation.isValid) {
    const errMsg = Object.values(validation.errors).join(' | ');
    throw new Error(`VALIDATION_FAILED: ${errMsg}`);
  }

  // 4. 저장 직전 Rules 조건 진단 출력
  console.info(
    "[ACCIDENT_UPDATE_RULE_CHECK]",
    {
      accidentId,
      pathAccidentId: remoteSnapshot.id,
      existingInternalId: remoteSnapshot.data()?.id ?? null,
      incomingId: finalRecord.id,
      existingSiteId: remoteRecord.siteId ?? null,
      incomingSiteId: finalRecord.siteId ?? null,
      firebaseUid: authInstance.currentUser?.uid ?? null,
      incomingUpdatedByUid: finalRecord.updatedByUid ?? null,
      idMatches: finalRecord.id === remoteSnapshot.id,
      siteIdMatches: finalRecord.siteId === remoteRecord.siteId,
      updatedByUidMatches: finalRecord.updatedByUid === authInstance.currentUser?.uid
    }
  );

  // 5. 원격 Firestore에 updateDoc으로 저장 시도 (setDoc merge 대신 updateDoc 사용)
  try {
    // 저장 직전 개발환경 로그 (피해자 성명, 생년월일, 사고경위 등 민감정보 비출력)
    console.info(
      "[ACCIDENT_HIRE_DATE_SAVE_CHECK]",
      {
        mode: "update",
        formHireDate: updates.hireDate ?? null,
        existingHireDate: remoteRecord.hireDate ?? null,
        payloadHireDate: finalRecord.hireDate ?? null
      }
    );

    const firestorePayload = stripSignaturesForFirestore(finalRecord);
    await runWithTimeout(
      updateDoc(
        documentRef,
        removeUndefinedDeep(firestorePayload)
      ),
      5000
    );
    logEvent('ACCIDENT_UPDATE', `Successfully updated accident ${accidentId} on remote Firestore.`);
  } catch (err: any) {
    console.error('Remote update failed:', err);
    let userMsg = '사고 이력을 원격 데이터베이스에 수정하는 도중 오류가 발생하였습니다.';
    
    const isPermissionDenied = 
      err.message?.includes('permission-denied') || 
      err.code === 'permission-denied' ||
      String(err).includes('permission-denied') ||
      String(err).includes('PERMISSION_DENIED') ||
      String(err).includes('Permission denied');

    if (isPermissionDenied) {
      // 규칙 진단값 재확인하여 에러 메세지 세분화
      const idMatches = finalRecord.id === remoteSnapshot.id;
      const siteIdMatches = finalRecord.siteId === remoteRecord.siteId;
      const updatedByUidMatches = finalRecord.updatedByUid === authInstance.currentUser?.uid;

      if (!siteIdMatches) {
        userMsg = 'ERR_RULE_SITE_ID_MISMATCH: 기존 재해사고의 사업장 식별자와 수정 요청의 식별자가 다릅니다.\n원본 사업장 식별자를 보존하여 다시 저장해주세요.';
      } else if (!idMatches) {
        userMsg = 'ERR_RULE_ID_MISMATCH: 재해사고 문서 ID와 내부 ID가 일치하지 않습니다.\n문서 경로 ID를 기준으로 보정해주세요.';
      } else if (!updatedByUidMatches) {
        userMsg = 'ERR_RULE_UPDATED_BY_UID_MISMATCH: 수정자 Firebase UID가 현재 로그인 사용자와 일치하지 않습니다.';
      } else {
        userMsg = 'ERR_RULE_ALL_MATCHES_BUT_DENIED: 수정 요청 데이터는 현재 코드의 Rules 조건과 일치하지만 운영 Firestore 보안규칙에서 거부되었습니다.\n\n운영 Rules가 프로젝트 of firestore.rules와 동일하게 배포되어 있는지 확인해야 합니다.';
      }
    } else if (err.message?.includes('resource-exhausted') || err.code === 'resource-exhausted') {
      userMsg = 'RESOURCE_EXHAUSTED: 데이터베이스 일일 할당량(Quota)이 한계치에 도달했습니다. 내일 다시 시도해 주십시오.';
    } else if (err.message?.includes('timeout') || err.message?.includes('Timeout')) {
      userMsg = 'TIMEOUT: 네트워크 지연으로 인해 서버 연결이 타임아웃되었습니다. 잠시 후 다시 시도해 주십시오.';
    } else {
      userMsg = `DATABASE_ERROR: ${err.message || String(err)}`;
    }
    throw new Error(userMsg);
  }

  // 6. 원격 성공 시에만 로컬 캐시 업데이트
  const localList = getSavedAccidents();
  const updatedTargetIndex = localList.findIndex(a => a.id === accidentId);
  if (updatedTargetIndex >= 0) {
    localList[updatedTargetIndex] = finalRecord as AccidentRecord;
  } else {
    localList.push(finalRecord as AccidentRecord);
  }
  localList.sort((a, b) => new Date(b.accidentDate).getTime() - new Date(a.accidentDate).getTime());
  saveAccidents(localList);
}

/**
 * 원격 Cloud Firestore의 'accident_records' 컬렉션으로부터 최신 재해사고 목록을 인출하여 로컬 캐시를 업데이트합니다.
 * 60분 TTL 캐시, 메모리 캐시 및 중복 요청 제거(Deduplication)를 적용하여 Firestore 읽기를 최소화합니다.
 * @function syncAccidentsFromRemote
 * @param {Firestore} dbInstance - Firestore 데이터베이스 인스턴스
 * @param {boolean} [forceRefresh=false] - 캐시 무시 여부
 * @returns {Promise<AccidentRecord[]>} 연동 완료된 최신 재해사고 이력 목록
 */
export async function syncAccidentsFromRemote(dbInstance: Firestore, forceRefresh: boolean = false): Promise<AccidentRecord[]> {
  logFunctionCall('accidentService.syncAccidentsFromRemote', { forceRefresh });
  const now = Date.now();

  // 1. 메모리 캐시 유효 시 즉시 반환 (0-Read)
  if (!forceRefresh && memoryAccidentsCache && (now - memoryAccidentsCache.timestamp < ACCIDENTS_TTL_MS)) {
    trackCacheHit(ACCIDENTS_COLLECTION, memoryAccidentsCache.data.length, 'accidentService.memoryCache');
    return memoryAccidentsCache.data;
  }

  // 2. Persistent LocalStorage 캐시 유효 시 반환 (0-Read)
  if (!forceRefresh) {
    try {
      const lastFetchedStr = localStorage.getItem(ACCIDENTS_LAST_FETCHED_KEY);
      const lastFetched = lastFetchedStr ? parseInt(lastFetchedStr, 10) : 0;
      if (lastFetched > 0 && (now - lastFetched < ACCIDENTS_TTL_MS)) {
        const localList = getSavedAccidents();
        if (localList.length > 0) {
          memoryAccidentsCache = { data: localList, timestamp: lastFetched };
          trackCacheHit(ACCIDENTS_COLLECTION, localList.length, 'accidentService.persistentCache');
          return localList;
        }
      }
    } catch (_) {}
  }

  // 3. In-flight Promise 중복 제거
  if (pendingAccidentsPromise) {
    trackDedupedRequest(ACCIDENTS_COLLECTION, 'accidentService.pendingAccidentsPromise');
    return pendingAccidentsPromise;
  }

  pendingAccidentsPromise = (async () => {
    try {
      const colRef = collection(dbInstance, ACCIDENTS_COLLECTION);
      const snap = await runWithTimeout(getDocs(colRef), 5000);
      trackFirestoreRead(ACCIDENTS_COLLECTION, snap.size, 'accidentService.syncAccidentsFromRemote');
      
      const remoteList: AccidentRecord[] = [];
      snap.forEach((docSnap) => {
        remoteList.push(docSnap.data() as AccidentRecord);
      });
      
      saveAccidents(remoteList);
      const fetchTime = Date.now();
      try {
        localStorage.setItem(ACCIDENTS_LAST_FETCHED_KEY, String(fetchTime));
      } catch (_) {}
      memoryAccidentsCache = { data: remoteList, timestamp: fetchTime };

      logEvent('ACCIDENT_SYNC', `Successfully synchronized ${remoteList.length} accidents from Firestore.`);
      return remoteList;
    } catch (error) {
      if (isQuotaExceededError(error)) {
        console.warn('Firestore quota limits exceeded during syncAccidentsFromRemote. Using cached data.');
      } else {
        console.error('Failed to sync accidents from remote Firestore:', error);
      }
      return getSavedAccidents();
    } finally {
      pendingAccidentsPromise = null;
    }
  })();

  return pendingAccidentsPromise;
}

/**
 * 단일 재해사고 이력을 원격 Cloud Firestore 및 로컬 캐시에 즉각 영속화 저장합니다.
 * @function saveAccidentToRemote
 * @param {Firestore} dbInstance - Firestore 데이터베이스 인스턴스
 * @param {AccidentRecord} accident - 저장 대상 재해사고 객체
 * @returns {Promise<void>}
 */
export async function saveAccidentToRemote(dbInstance: Firestore, accident: AccidentRecord): Promise<void> {
  logFunctionCall('accidentService.saveAccidentToRemote', { accidentId: accident.id });
  // 통합된 createAccident / updateAccident로 완벽한 리다이렉트 동조화 (요구사항 13번 준수)
  let exists = false;
  try {
    const docRef = doc(dbInstance, ACCIDENTS_COLLECTION, accident.id);
    const snap = await runWithTimeout(getDoc(docRef), 3000);
    exists = snap.exists();
  } catch (err) {
    console.warn('[saveAccidentToRemote] Firestore exists check failed, falling back to local check:', err);
    const localList = getSavedAccidents();
    exists = localList.some(a => a.id === accident.id);
  }

  if (exists) {
    await updateAccident(accident.id, accident);
  } else {
    await createAccident(accident);
  }
}

/**
 * 기존 점검 이력(InspectionRecord) 데이터셋의 '재해 감점(AccidentDeduction)' 기록을 자동으로 추적하여
 * 사고 이력 데이터셋('accident_records')과의 불일치를 교정하고 유실된 이력을 복원/보존 연계합니다.
 * 세션당 최대 1회만 동작하도록 제어하여 불필요한 중복 실행 및 Firestore 오버헤드를 원천 차단합니다.
 * @function bridgeLegacyAccidentDeductions
 * @param {Firestore} dbInstance - Firestore 데이터베이스 인스턴스
 * @param {InspectionRecord[]} inspections - 대조 및 연동을 수행할 원본 점검 목록
 * @param {string} userId - 시스템 일관성 갱신을 주도하는 유저 ID
 * @returns {Promise<void>}
 */
export async function bridgeLegacyAccidentDeductions(
  dbInstance: Firestore, 
  inspections: InspectionRecord[], 
  userId: string
): Promise<void> {
  logFunctionCall('accidentService.bridgeLegacyAccidentDeductions', { inspectionCount: inspections.length });
  
  if (bridgeDeductionsExecutedSession) {
    return;
  }
  try {
    const executed = sessionStorage.getItem('safety_guardians_bridge_accidents_done');
    if (executed === 'true') {
      bridgeDeductionsExecutedSession = true;
      return;
    }
  } catch (_) {}
  bridgeDeductionsExecutedSession = true;
  try {
    sessionStorage.setItem('safety_guardians_bridge_accidents_done', 'true');
  } catch (_) {}
  
  const currentAccidents = getSavedAccidents();
  const modifiedAccidents = [...currentAccidents];
  let updatedCount = 0;

  for (const inspection of inspections) {
    if (!inspection || !inspection.deduction) continue;
    
    const dec = inspection.deduction;
    const hasMajor = dec.majorAccidentExist === true;
    const hasPaidLeave4 = dec.days4PaidLeaveCount > 0;
    const hasPaidLeave30 = dec.days30PaidLeaveCount > 0;

    if (hasMajor || hasPaidLeave4 || hasPaidLeave30) {
      const relatedId = `ACC_LEGACY_${inspection.id}`;
      const exists = modifiedAccidents.some(a => a.id === relatedId || a.relatedInspectionId === inspection.id);
      
      if (!exists) {
        const accidentType = hasMajor ? '중대재해' : '휴업재해';
        const severity = hasMajor ? 'fatal' : hasPaidLeave30 ? 'serious' : 'lostTime';
        
        const legacyRecord: AccidentRecord = {
          id: relatedId,
          siteId: inspection.workplaceId || 'UNKNOWN',
          siteName: inspection.workplaceName || '레거시 수집 사업장',
          accidentDate: inspection.date || '2026-01-01',
          accidentType,
          severity,
          summary: `레거시 감점 데이터 연동 복원: ${accidentType} (${hasMajor ? '중대재해 발생' : `휴업 감점 건수 ${dec.days4PaidLeaveCount || 0}건 / 30일이상 ${dec.days30PaidLeaveCount || 0}건`})`,
          relatedInspectionId: inspection.id,
          createdAt: new Date().toISOString(),
          createdBy: userId,
          victimType: 'employee',
          victimName: '레거시 데이터 교정',
          accidentLocation: '공장 내부 작업장',
          seriousAccidentStatus: hasMajor ? 'yes' : 'no',
          absenceType: hasMajor ? 'fatal' : hasPaidLeave30 ? 'lost_time_30_plus' : 'lost_time',
          lostWorkDays: hasPaidLeave30 ? 30 : hasPaidLeave4 ? 4 : undefined,
          injuryBodyParts: [{ part: '손가락', side: 'none', detail: '레거시 데이터 복원' }],
          injuryClassifications: ['other'],
          injuryClassificationOther: '레거시 감점 연동'
        };
        
        modifiedAccidents.push(legacyRecord);
        await saveAccidentToRemote(dbInstance, legacyRecord).catch(e => {
          console.warn('Failed to auto-seed bridge legacy accident:', e);
        });
        updatedCount++;
      }
    }
  }

  if (updatedCount > 0) {
    saveAccidents(modifiedAccidents);
    logEvent('ACCIDENT_BRIDGE_SYNC', `Successfully bridged and synchronized ${updatedCount} legacy accident deductions.`);
  }
}
