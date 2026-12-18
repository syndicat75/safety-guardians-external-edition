/**
 * @file safetyDailyLogService.ts
 * @description 안전보건관리담당자 업무일지 관련 Firestore CRUD 및 결재 프로세스 트랜잭션을 전담 처리하는 서비스 모듈입니다.
 */

import { db } from './firebase';
import { 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  updateDoc, 
  query, 
  where, 
  orderBy, 
  limit, 
  startAfter, 
  writeBatch,
  runTransaction,
  increment
} from 'firebase/firestore';
import { SafetyDailyLog, SafetyDailyLogHistory, SafetyDailyLogSettings, SafetyDailyLogMonthlySummary, HazardActionRecord } from '../types';
import { normalizeSafetyDailyLog, cleanForFirestore } from './safetyDailyLogNormalizer';
import { generateLogContentHash } from './safetyDailyLogHash';
import { DEFAULT_SAFETY_DAILY_CHECK_ITEMS } from '../data/safetyDailyLogDefaultCheckItems';
import { 
  trackFirestoreRead, 
  trackCacheHit, 
  trackDedupedRequest 
} from './firestoreUsageTracker';

const LOGS_COLL = 'safety_manager_daily_logs';
const HISTORIES_COLL = 'safety_daily_log_histories';
const SETTINGS_COLL = 'safety_daily_log_settings';
const SUMMARIES_COLL = 'safety_daily_log_monthly_summaries';

// ==========================================
// 15분 TTL 메모리 캐시 & In-flight 디둡 레지스트리
// ==========================================
const SAFETY_DAILY_CACHE_TTL = 15 * 60 * 1000; // 15분

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

let logSettingsCache: CacheEntry<SafetyDailyLogSettings> | null = null;
const singleLogCache = new Map<string, CacheEntry<{ log: SafetyDailyLog; isNew: boolean }>>();
const annualHoursCache = new Map<string, CacheEntry<number>>();
const annualMonthlySummariesCache = new Map<string, CacheEntry<SafetyDailyLogMonthlySummary[]>>();
const hazardActionsCache = new Map<string, CacheEntry<{ record: HazardActionRecord; logId: string; siteName: string; workDate: string }[]>>();
const paginatedLogsCache = new Map<string, CacheEntry<{ logs: SafetyDailyLog[]; lastVisible: any; hasMore: boolean }>>();
const logHistoriesCache = new Map<string, CacheEntry<SafetyDailyLogHistory[]>>();

// In-flight 중복 비동기 요청 방지 맵
const inFlightPromises = new Map<string, Promise<any>>();

/**
 * 안전일지 캐시 무효화 헬퍼 (데이터 변경 시 호출)
 */
export function invalidateSafetyDailyLogCache(siteId?: string, logId?: string): void {
  if (logId) {
    singleLogCache.delete(logId);
    logHistoriesCache.delete(logId);
  } else {
    singleLogCache.clear();
    logHistoriesCache.clear();
  }
  if (siteId) {
    for (const key of annualHoursCache.keys()) {
      if (key.startsWith(siteId)) annualHoursCache.delete(key);
    }
    for (const key of annualMonthlySummariesCache.keys()) {
      if (key.startsWith(siteId)) annualMonthlySummariesCache.delete(key);
    }
    for (const key of hazardActionsCache.keys()) {
      if (key.startsWith(siteId)) hazardActionsCache.delete(key);
    }
  } else {
    annualHoursCache.clear();
    annualMonthlySummariesCache.clear();
    hazardActionsCache.clear();
  }
  paginatedLogsCache.clear();
}

/**
 * 기본 점검 문항 10개 정의
 */
export const DEFAULT_SAFETY_CHECK_ITEMS = [
  { itemId: 'check_01', order: 1, itemText: '개인보호구(안전모, 안전화 등) 착용 및 관리 상태' },
  { itemId: 'check_02', order: 2, itemText: '안전통로 확보 및 바닥 유해물 정리 상태' },
  { itemId: 'check_03', order: 3, itemText: '회전체 방호덮개 및 비상정지장치 작동 상태' },
  { itemId: 'check_04', order: 4, itemText: '기계·설비 안전락(Lock-out/Tag-out) 절차 준수 여부' },
  { itemId: 'check_05', order: 5, itemText: '소화기 비치, 통로 주변 가연물 격리 및 소방시설 상태' },
  { itemId: 'check_06', order: 6, itemText: '고소작업 시 안전대 체결 및 추락 방호조치 상태' },
  { itemId: 'check_07', order: 7, itemText: '전기 분전반 차단 및 누전차단기 작동 테스트 여부' },
  { itemId: 'check_08', order: 8, itemText: '화학물질 물질안전보건자료(MSDS) 경고표지 부착 여부' },
  { itemId: 'check_09', order: 9, itemText: '중량물 취급 시 무리한 인력 인양 및 크레인 줄걸이 상태' },
  { itemId: 'check_10', order: 10, itemText: '밀폐공간 작업 전 가스 측정 및 환기 상태' }
];

/**
 * 1. 업무일지 기준 설정 로드 및 자동 시딩 (15분 TTL 캐시 & 디둡)
 */
export async function getLogSettings(forceRefresh: boolean = false): Promise<SafetyDailyLogSettings> {
  const now = Date.now();
  if (!forceRefresh && logSettingsCache && (now - logSettingsCache.timestamp < SAFETY_DAILY_CACHE_TTL)) {
    trackCacheHit(SETTINGS_COLL, 1, 'safetyDailyLogService.getLogSettings.cache');
    return logSettingsCache.data;
  }

  const dedupKey = 'getLogSettings';
  if (inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(SETTINGS_COLL, 'safetyDailyLogService.getLogSettings');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const docRef = doc(db, SETTINGS_COLL, 'global');
      const snap = await getDoc(docRef);
      trackFirestoreRead(SETTINGS_COLL, 1, 'safetyDailyLogService.getLogSettings');
      
      let res: SafetyDailyLogSettings;
      if (snap.exists()) {
        const data = snap.data();
        res = {
          id: 'global',
          annualTargetSafetyWorkHours: Number(data.annualTargetSafetyWorkHours) || 702,
          pastWritingAllowedDays: data.pastWritingAllowedDays !== undefined ? Number(data.pastWritingAllowedDays) : 7,
          allowSameWriterAndApprover: !!data.allowSameWriterAndApprover,
          defaultCheckItems: Array.isArray(data.defaultCheckItems) ? data.defaultCheckItems : DEFAULT_SAFETY_CHECK_ITEMS,
          siteTargetHours: data.siteTargetHours || {},
          yearTargetHours: data.yearTargetHours || {},
          excludedDates: data.excludedDates || []
        };
      } else {
        // 없으면 기본값으로 최초 1회 저장(시딩)
        res = {
          id: 'global',
          annualTargetSafetyWorkHours: 702,
          pastWritingAllowedDays: 7,
          allowSameWriterAndApprover: false,
          defaultCheckItems: DEFAULT_SAFETY_CHECK_ITEMS,
          siteTargetHours: {},
          yearTargetHours: {},
          excludedDates: []
        };
        await setDoc(docRef, cleanForFirestore(res));
      }

      logSettingsCache = { data: res, timestamp: Date.now() };
      return res;
    } finally {
      inFlightPromises.delete(dedupKey);
    }
  })();

  inFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * 업무일지 기준 설정 업데이트
 */
export async function saveLogSettings(settings: SafetyDailyLogSettings): Promise<void> {
  const docRef = doc(db, SETTINGS_COLL, 'global');
  await setDoc(docRef, cleanForFirestore(settings));
  logSettingsCache = { data: settings, timestamp: Date.now() };
}

/**
 * 2. 특정 사업장 및 날짜의 업무일지 로드 (없을 시 신규 폼 기본값 반환, 15분 TTL 캐시 & 디둡)
 */
export async function getLog(siteId: string, workDate: string, siteName: string, forceRefresh: boolean = false): Promise<{ log: SafetyDailyLog; isNew: boolean }> {
  const logId = `${siteId}_${workDate}`;
  const now = Date.now();

  if (!forceRefresh) {
    const cached = singleLogCache.get(logId);
    if (cached && (now - cached.timestamp < SAFETY_DAILY_CACHE_TTL)) {
      trackCacheHit(LOGS_COLL, 1, 'safetyDailyLogService.getLog.cache');
      return cached.data;
    }
  }

  const dedupKey = `getLog_${logId}`;
  if (inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(LOGS_COLL, 'safetyDailyLogService.getLog');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const docRef = doc(db, LOGS_COLL, logId);
      const snap = await getDoc(docRef);
      trackFirestoreRead(LOGS_COLL, 1, 'safetyDailyLogService.getLog');

      if (snap.exists()) {
        const result = { log: normalizeSafetyDailyLog(snap.data()), isNew: false };
        singleLogCache.set(logId, { data: result, timestamp: Date.now() });
        return result;
      }

      // 일지가 존재하지 않는 경우 기본 스냅샷 빌드
      const settings = await getLogSettings();
      const year = new Date(workDate).getFullYear();
      const month = new Date(workDate).getMonth() + 1;
      const dayOfWeekNames = ['일', '월', '화', '수', '목', '금', '토'];
      const dayOfWeek = dayOfWeekNames[new Date(workDate).getDay()];

      // 특정 사업장 전용 연도 타겟 또는 기본값
      const siteTarget = settings.siteTargetHours?.[siteId] || settings.annualTargetSafetyWorkHours;

      const blankLog: SafetyDailyLog = {
        id: logId,
        siteId,
        siteName,
        workDate,
        year,
        month,
        dayOfWeek,
        status: 'draft',
        writerUid: '',
        writerName: '',
        writerPosition: '',
        writerOriginalPosition: '',
        writerOrganizationRole: '안전보건관리담당자',
        approverUid: '',
        approverName: '',
        approverPosition: '',
        approverOriginalPosition: '',
        approverOrganizationRole: '안전보건총괄책임자(공장장)',
        mainWorkContents: '',
        safetyInstructions: '',
        regularWorkerCount: 0,
        contractWorkerCount: 0,
        mtTransportOperatorCount: 0,
        totalWorkerCount: 0,
        employeeCount: 0,
        contractorCount: 0,
        dailySafetyWorkHours: 0,
        annualCumulativeSafetyWorkHours: 0,
        annualTargetSafetyWorkHours: siteTarget,
        checkItemsVersion: 'daily_safety_check_v2',
        safetyCheckItems: DEFAULT_SAFETY_DAILY_CHECK_ITEMS.map(i => ({
          itemId: i.itemId,
          order: i.order,
          itemText: i.itemText,
          status: '',
          actionText: '',
          remark: ''
        })),
        hasTraining: false,
        trainingRecords: [],
        hasAccident: false,
        accidentRecords: [],
        hasContractWork: false,
        contractWorkRecords: [],
        hasHazardAction: false,
        hazardActionRecords: [],
        writerConfirmation: null,
        approverConfirmation: null,
        submittedAt: null,
        returnedAt: null,
        returnReason: '',
        approvedAt: null,
        createdAt: new Date().toISOString(),
        createdByUid: '',
        updatedAt: new Date().toISOString(),
        updatedByUid: '',
        version: 1
      };

      const result = { log: blankLog, isNew: true };
      singleLogCache.set(logId, { data: result, timestamp: Date.now() });
      return result;
    } finally {
      inFlightPromises.delete(dedupKey);
    }
  })();

  inFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * 3. 연도별 누적 승인된 시간 계산 (월별 요약 컬렉션 safety_daily_log_monthly_summaries 우선 활용, 15분 TTL 캐시 & 디둡)
 * - 기존: 연간 전체 승인 일지 전수 조회 (수백 건 Read 발생 가능)
 * - 개선: 해당 연도 월별 요약 컬렉션 최대 12개 문서 우선 조회하여 합산 (최대 12 Reads)
 * - 요약문서가 누락된 월이 존재하는 경우에 한해 해당 월만 안전하게 타겟 fallback 조회
 */
export async function calculateAnnualCumulativeHours(siteId: string, year: number, forceRefresh: boolean = false): Promise<number> {
  const cacheKey = `${siteId}_${year}`;
  const now = Date.now();

  if (!forceRefresh) {
    const cached = annualHoursCache.get(cacheKey);
    if (cached && (now - cached.timestamp < SAFETY_DAILY_CACHE_TTL)) {
      trackCacheHit(SUMMARIES_COLL, 1, 'safetyDailyLogService.calculateAnnualCumulativeHours.cache');
      return cached.data;
    }
  }

  const dedupKey = `calculateAnnualCumulativeHours_${cacheKey}`;
  if (inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(SUMMARIES_COLL, 'safetyDailyLogService.calculateAnnualCumulativeHours');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      // 1. 월별 집계 컬렉션(safety_daily_log_monthly_summaries) 우선 조회
      const sumQuery = query(
        collection(db, SUMMARIES_COLL),
        where('siteId', '==', siteId),
        where('year', '==', year)
      );
      const sumSnap = await getDocs(sumQuery);
      trackFirestoreRead(SUMMARIES_COLL, sumSnap.size, 'safetyDailyLogService.calculateAnnualCumulativeHours');

      // A. 월별 요약 문서가 아예 없는 경우 (레거시 사업장/과거 연도 fallback)
      if (sumSnap.empty) {
        const fallbackQuery = query(
          collection(db, LOGS_COLL),
          where('siteId', '==', siteId),
          where('year', '==', year),
          where('status', '==', 'approved')
        );
        const snap = await getDocs(fallbackQuery);
        trackFirestoreRead(LOGS_COLL, snap.size, 'safetyDailyLogService.calculateAnnualCumulativeHours.fallback');
        let fallbackTotal = 0;
        snap.forEach(docSnap => {
          const data = docSnap.data();
          fallbackTotal += Number(data.dailySafetyWorkHours) || 0;
        });
        annualHoursCache.set(cacheKey, { data: fallbackTotal, timestamp: Date.now() });
        return fallbackTotal;
      }

      // B. 월별 요약 문서 데이터 합산
      let total = 0;
      const presentMonths = new Set<number>();
      sumSnap.forEach(d => {
        const data = d.data() as SafetyDailyLogMonthlySummary;
        const m = Number(data.month);
        if (m && m >= 1 && m <= 12) {
          presentMonths.add(m);
        }
        total += Number(data.totalSafetyWorkHours ?? (data as any).totalHours ?? (data as any).approvedHours ?? 0) || 0;
      });

      // C. 요약이 누락된 월 범위 확인 (전체 연간 조회가 아닌 누락된 월만 한정 조회)
      const dateObj = new Date();
      const currentYear = dateObj.getFullYear();
      const maxMonthToCheck = year === currentYear ? dateObj.getMonth() + 1 : (year < currentYear ? 12 : 0);

      const missingMonths: number[] = [];
      for (let m = 1; m <= maxMonthToCheck; m++) {
        if (!presentMonths.has(m)) {
          missingMonths.push(m);
        }
      }

      if (missingMonths.length > 0) {
        for (const missingMonth of missingMonths) {
          try {
            const missingQuery = query(
              collection(db, LOGS_COLL),
              where('siteId', '==', siteId),
              where('year', '==', year),
              where('month', '==', missingMonth),
              where('status', '==', 'approved')
            );
            const missingSnap = await getDocs(missingQuery);
            trackFirestoreRead(LOGS_COLL, missingSnap.size, `safetyDailyLogService.calculateAnnualCumulativeHours.month_${missingMonth}`);
            missingSnap.forEach(d => {
              total += Number(d.data().dailySafetyWorkHours) || 0;
            });
          } catch (err) {
            console.warn(`[HOURS_FALLBACK_MONTH_${missingMonth}_WARN]`, err);
          }
        }
      }

      annualHoursCache.set(cacheKey, { data: total, timestamp: Date.now() });
      return total;
    } finally {
      inFlightPromises.delete(dedupKey);
    }
  })();

  inFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * 4. 업무일지 임시저장 (draft)
 */
export async function saveLogDraft(log: SafetyDailyLog, user: { uid: string; name: string; position: string }): Promise<void> {
  const docRef = doc(db, LOGS_COLL, log.id);
  
  const updatedLog: SafetyDailyLog = {
    ...log,
    status: 'draft',
    writerUid: log.writerUid || user.uid,
    writerName: log.writerName || user.name,
    writerPosition: log.writerPosition || user.position,
    updatedAt: new Date().toISOString(),
    updatedByUid: user.uid,
    version: log.version + 1
  };

  await setDoc(docRef, cleanForFirestore(updatedLog));
  invalidateSafetyDailyLogCache(log.siteId, log.id);
  singleLogCache.set(log.id, { data: { log: updatedLog, isNew: false }, timestamp: Date.now() });
}

/**
 * 5. 업무일지 결재 요청 (제출 - submitted)
 */
export async function submitLogForApproval(
  log: SafetyDailyLog, 
  user: { uid: string; name: string; position: string }, 
  isResubmit: boolean
): Promise<void> {
  const docRef = doc(db, LOGS_COLL, log.id);
  
  const contentHash = await generateLogContentHash(log);

  const writerConfirmation = {
    confirmed: true,
    confirmerUid: user.uid,
    confirmerName: user.name,
    confirmerPosition: user.position,
    siteId: log.siteId,
    confirmedAt: new Date().toISOString(),
    contentHash
  };

  const updatedLog: SafetyDailyLog = {
    ...log,
    status: 'submitted',
    writerUid: log.writerUid || user.uid,
    writerName: log.writerName || user.name,
    writerPosition: log.writerPosition || user.position,
    writerConfirmation,
    submittedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updatedByUid: user.uid,
    version: log.version + 1
  };

  // 1회 트랜잭션 또는 배치로 일지 상태 변경 및 이력 생성
  const batch = writeBatch(db);
  batch.set(docRef, cleanForFirestore(updatedLog));

  const historyId = `${log.id}_submit_${Date.now()}`;
  const historyRef = doc(db, HISTORIES_COLL, historyId);
  const history: SafetyDailyLogHistory = {
    id: historyId,
    logId: log.id,
    siteId: log.siteId,
    workDate: log.workDate,
    action: isResubmit ? 'resubmit' : 'submit',
    previousStatus: log.status,
    nextStatus: 'submitted',
    actorUid: user.uid,
    actorName: user.name,
    actorRole: 'writer',
    comment: isResubmit ? '일지 내용 보완 후 재제출합니다.' : '업무일지 작성을 완료하여 결재를 요청합니다.',
    contentHash,
    changedAt: new Date().toISOString()
  };
  batch.set(historyRef, cleanForFirestore(history));

  await batch.commit();
  invalidateSafetyDailyLogCache(log.siteId, log.id);
  singleLogCache.set(log.id, { data: { log: updatedLog, isNew: false }, timestamp: Date.now() });
}

/**
 * 6. 업무일지 반려 (returned) 및 월 요약 가감 트랜잭션
 */
export async function returnLogToWriter(
  log: SafetyDailyLog,
  user: { uid: string; name: string; position: string },
  returnReason: string
): Promise<void> {
  const logRef = doc(db, LOGS_COLL, log.id);
  const summaryRef = doc(db, SUMMARIES_COLL, `${log.siteId}_${log.year}_${log.month}`);

  await runTransaction(db, async (transaction) => {
    // 1. 일지 로드 및 상태 검사
    const logSnap = await transaction.get(logRef);
    if (!logSnap.exists()) {
      throw new Error('반려할 업무일지 문서가 존재하지 않습니다.');
    }
    const currentLog = normalizeSafetyDailyLog(logSnap.data());
    const prevStatus = currentLog.status;

    if (prevStatus !== 'submitted' && prevStatus !== 'approved') {
      throw new Error(`결재요청 또는 승인 상태에서만 반려할 수 있습니다. (현재 상태: ${prevStatus})`);
    }

    const contentHash = await generateLogContentHash(currentLog);

    // 2. 일지 반려 정보 최신화
    const updatedLog: Partial<SafetyDailyLog> = {
      status: 'returned',
      returnedAt: new Date().toISOString(),
      returnReason: returnReason.trim(),
      updatedAt: new Date().toISOString(),
      updatedByUid: user.uid,
      version: currentLog.version + 1,
      approverConfirmation: {
        status: 'returned',
        approverUid: user.uid,
        approverName: user.name,
        approverPosition: user.position,
        siteId: currentLog.siteId,
        approvedAt: new Date().toISOString(),
        approvalComment: returnReason.trim(),
        contentHash
      }
    };

    transaction.update(logRef, cleanForFirestore(updatedLog));

    // 3. 결재 이력 도큐먼트 추가
    const historyId = `${currentLog.id}_return_${Date.now()}`;
    const historyRef = doc(db, HISTORIES_COLL, historyId);
    const history: SafetyDailyLogHistory = {
      id: historyId,
      logId: currentLog.id,
      siteId: currentLog.siteId,
      workDate: currentLog.workDate,
      action: 'return',
      previousStatus: prevStatus,
      nextStatus: 'returned',
      actorUid: user.uid,
      actorName: user.name,
      actorRole: 'approver',
      comment: returnReason.trim(),
      contentHash,
      changedAt: new Date().toISOString()
    };
    transaction.set(historyRef, cleanForFirestore(history));

    // 4. 월간 요약 지표 가감 처리 (기존 승인 상태였다가 반려된 경우에만 대폭 차감)
    const summarySnap = await transaction.get(summaryRef);
    if (summarySnap.exists()) {
      const isPrevApproved = prevStatus === 'approved';
      
      const hoursDec = isPrevApproved ? -currentLog.dailySafetyWorkHours : 0;
      const appCountDec = isPrevApproved ? -1 : 0;
      const subCountDec = prevStatus === 'submitted' ? -1 : 0;

      transaction.update(summaryRef, {
        approvedLogCount: increment(appCountDec),
        submittedLogCount: increment(subCountDec),
        returnedLogCount: increment(1),
        totalSafetyWorkHours: increment(hoursDec),
        deficientCheckCount: increment(isPrevApproved ? -(currentLog.safetyCheckItems.filter(i => i.status === 'deficient').length) : 0),
        trainingCount: increment(isPrevApproved && currentLog.hasTraining ? -(currentLog.trainingRecords.length) : 0),
        accidentCount: increment(isPrevApproved && currentLog.hasAccident ? -(currentLog.accidentRecords.length) : 0),
        contractWorkCount: increment(isPrevApproved && currentLog.hasContractWork ? -(currentLog.contractWorkRecords.length) : 0),
        updatedAt: new Date().toISOString()
      });
    }
  });

  invalidateSafetyDailyLogCache(log.siteId, log.id);
}

/**
 * 7. 업무일지 승인 (approved) 및 연도 누적 누산 + 월 요약 통계 트랜잭션
 */
export async function approveLog(
  log: SafetyDailyLog,
  user: { uid: string; name: string; position: string },
  approvalComment: string
): Promise<void> {
  const logRef = doc(db, LOGS_COLL, log.id);
  const summaryId = `${log.siteId}_${log.year}_${log.month}`;
  const summaryRef = doc(db, SUMMARIES_COLL, summaryId);

  await runTransaction(db, async (transaction) => {
    // 1. 일지 최신 스냅샷 획득
    const logSnap = await transaction.get(logRef);
    if (!logSnap.exists()) {
      throw new Error('승인할 업무일지 문서가 존재하지 않습니다.');
    }
    const currentLog = normalizeSafetyDailyLog(logSnap.data());
    const prevStatus = currentLog.status;

    if (prevStatus !== 'submitted' && prevStatus !== 'returned' && prevStatus !== 'draft') {
      // 다중 클릭 또는 상태 위변조 대응
      throw new Error(`제출 또는 반려 상태의 일지만 결재 승인할 수 있습니다. (현재 상태: ${prevStatus})`);
    }

    // 2. 당해 연도 승인 시간 총합 조회하여 현재 기재 문서의 누적시간 계산
    // 참고: 트랜잭션 내부에서 일괄 쿼리 수행
    const yearLogsQuery = query(
      collection(db, LOGS_COLL),
      where('siteId', '==', currentLog.siteId),
      where('year', '==', currentLog.year),
      where('status', '==', 'approved')
    );
    const yearLogsSnap = await getDocs(yearLogsQuery);
    trackFirestoreRead(LOGS_COLL, yearLogsSnap.size, 'safetyDailyLogService.approveLog.calcAnnualHours');

    let annualHoursSum = 0;
    yearLogsSnap.forEach(d => {
      if (d.id !== currentLog.id) {
        annualHoursSum += (d.data().dailySafetyWorkHours || 0);
      }
    });
    const cumulativeHours = annualHoursSum + currentLog.dailySafetyWorkHours;

    const contentHash = await generateLogContentHash(currentLog);

    // 3. 일지 승인 정보 기입
    const updatedLog: Partial<SafetyDailyLog> = {
      status: 'approved',
      approvedAt: new Date().toISOString(),
      annualCumulativeSafetyWorkHours: cumulativeHours,
      updatedAt: new Date().toISOString(),
      updatedByUid: user.uid,
      version: currentLog.version + 1,
      approverConfirmation: {
        status: 'approved',
        approverUid: user.uid,
        approverName: user.name,
        approverPosition: user.position,
        siteId: currentLog.siteId,
        approvedAt: new Date().toISOString(),
        approvalComment: approvalComment.trim() || '승인 완료하였습니다.',
        contentHash
      }
    };
    transaction.update(logRef, cleanForFirestore(updatedLog));

    // 4. 결재 이력 데이터 추가
    const historyId = `${currentLog.id}_approve_${Date.now()}`;
    const historyRef = doc(db, HISTORIES_COLL, historyId);
    const history: SafetyDailyLogHistory = {
      id: historyId,
      logId: currentLog.id,
      siteId: currentLog.siteId,
      workDate: currentLog.workDate,
      action: 'approve',
      previousStatus: prevStatus,
      nextStatus: 'approved',
      actorUid: user.uid,
      actorName: user.name,
      actorRole: 'approver',
      comment: approvalComment.trim() || '승인 처리되었습니다.',
      contentHash,
      changedAt: new Date().toISOString()
    };
    transaction.set(historyRef, cleanForFirestore(history));

    // 5. 월간 집계 요약 문서 갱신 (트랜잭션 안전 쓰기)
    const summarySnap = await transaction.get(summaryRef);
    
    const deficientCount = currentLog.safetyCheckItems.filter(i => i.status === 'deficient').length;
    const trainingCount = currentLog.hasTraining ? currentLog.trainingRecords.length : 0;
    const trainParticipants = currentLog.hasTraining 
      ? currentLog.trainingRecords.reduce((sum, r) => sum + r.participantCount, 0) 
      : 0;
    const accidentCount = currentLog.hasAccident ? currentLog.accidentRecords.length : 0;
    const contractCount = currentLog.hasContractWork ? currentLog.contractWorkRecords.length : 0;

    const submittedDiff = prevStatus === 'submitted' ? -1 : 0;
    const returnedDiff = prevStatus === 'returned' ? -1 : 0;

    if (!summarySnap.exists()) {
      // 최초 월간 요약인 경우 생성
      const newSummary: SafetyDailyLogMonthlySummary = {
        id: summaryId,
        siteId: currentLog.siteId,
        siteName: currentLog.siteName,
        year: currentLog.year,
        month: currentLog.month,
        approvedLogCount: 1,
        submittedLogCount: prevStatus === 'submitted' ? 0 : 0, 
        returnedLogCount: prevStatus === 'returned' ? 0 : 0,
        totalSafetyWorkHours: currentLog.dailySafetyWorkHours,
        deficientCheckCount: deficientCount,
        trainingCount: trainingCount,
        trainingParticipants: trainParticipants,
        accidentCount: accidentCount,
        contractWorkCount: contractCount,
        openHazardActionCount: currentLog.hazardActionRecords.filter(h => h.status !== 'completed').length,
        overdueHazardActionCount: currentLog.hazardActionRecords.filter(h => h.status === 'overdue').length,
        updatedAt: new Date().toISOString()
      };
      transaction.set(summaryRef, cleanForFirestore(newSummary));
    } else {
      // 기존 요약문서 점진 업데이트
      transaction.update(summaryRef, {
        approvedLogCount: increment(1),
        submittedLogCount: increment(submittedDiff),
        returnedLogCount: increment(returnedDiff),
        totalSafetyWorkHours: increment(currentLog.dailySafetyWorkHours),
        deficientCheckCount: increment(deficientCount),
        trainingCount: increment(trainingCount),
        trainingParticipants: increment(trainParticipants),
        accidentCount: increment(accidentCount),
        contractWorkCount: increment(contractCount),
        openHazardActionCount: increment(currentLog.hazardActionRecords.filter(h => h.status !== 'completed').length),
        overdueHazardActionCount: increment(currentLog.hazardActionRecords.filter(h => h.status === 'overdue').length),
        updatedAt: new Date().toISOString()
      });
    }
  });

  invalidateSafetyDailyLogCache(log.siteId, log.id);
}

/**
 * 8. 페이지 기반 업무일지 목록 조회 (15분 TTL 캐시 & 디둡, 1페이지 한정 캐싱)
 */
export async function getPaginatedLogs(filters: {
  siteId?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  limitSize?: number;
  lastDoc?: any;
}, forceRefresh: boolean = false) {
  const limitVal = filters.limitSize || 15;
  const isFirstPage = !filters.lastDoc;
  const cacheKey = isFirstPage ? `paginated_${filters.siteId || 'all'}_${filters.status || 'all'}_${filters.startDate || ''}_${filters.endDate || ''}_${limitVal}` : '';
  const now = Date.now();

  if (isFirstPage && !forceRefresh) {
    const cached = paginatedLogsCache.get(cacheKey);
    if (cached && (now - cached.timestamp < SAFETY_DAILY_CACHE_TTL)) {
      trackCacheHit(LOGS_COLL, cached.data.logs.length, 'safetyDailyLogService.getPaginatedLogs.cache');
      return cached.data;
    }
  }

  const dedupKey = isFirstPage ? `getPaginatedLogs_${cacheKey}` : '';
  if (dedupKey && inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(LOGS_COLL, 'safetyDailyLogService.getPaginatedLogs');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const constraints: any[] = [];

      if (filters.siteId) {
        constraints.push(where('siteId', '==', filters.siteId));
      }
      if (filters.status) {
        constraints.push(where('status', '==', filters.status));
      }
      if (filters.startDate) {
        constraints.push(where('workDate', '>=', filters.startDate));
      }
      if (filters.endDate) {
        constraints.push(where('workDate', '<=', filters.endDate));
      }

      // 기본 일자 역순 정렬
      constraints.push(orderBy('workDate', 'desc'));

      if (filters.lastDoc) {
        constraints.push(startAfter(filters.lastDoc));
      }

      constraints.push(limit(limitVal));

      const q = query(collection(db, LOGS_COLL), ...constraints);
      const snap = await getDocs(q);
      trackFirestoreRead(LOGS_COLL, snap.size, 'safetyDailyLogService.getPaginatedLogs');

      const logs: SafetyDailyLog[] = [];
      snap.forEach(docSnap => {
        logs.push(normalizeSafetyDailyLog(docSnap.data()));
      });

      const result = {
        logs,
        lastVisible: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
        hasMore: snap.docs.length === limitVal
      };

      if (isFirstPage) {
        paginatedLogsCache.set(cacheKey, { data: result, timestamp: Date.now() });
      }

      return result;
    } finally {
      if (dedupKey) inFlightPromises.delete(dedupKey);
    }
  })();

  if (dedupKey) inFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * 9. 개별 일지의 전체 이력 조회 (15분 TTL 캐시 & 디둡)
 */
export async function getLogHistories(logId: string, forceRefresh: boolean = false): Promise<SafetyDailyLogHistory[]> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = logHistoriesCache.get(logId);
    if (cached && (now - cached.timestamp < SAFETY_DAILY_CACHE_TTL)) {
      trackCacheHit(HISTORIES_COLL, cached.data.length, 'safetyDailyLogService.getLogHistories.cache');
      return cached.data;
    }
  }

  const dedupKey = `getLogHistories_${logId}`;
  if (inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(HISTORIES_COLL, 'safetyDailyLogService.getLogHistories');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const q = query(
        collection(db, HISTORIES_COLL),
        where('logId', '==', logId),
        orderBy('changedAt', 'desc')
      );
      const snap = await getDocs(q);
      trackFirestoreRead(HISTORIES_COLL, snap.size, 'safetyDailyLogService.getLogHistories');

      const list: SafetyDailyLogHistory[] = [];
      snap.forEach(d => {
        list.push(d.data() as SafetyDailyLogHistory);
      });

      logHistoriesCache.set(logId, { data: list, timestamp: Date.now() });
      return list;
    } finally {
      inFlightPromises.delete(dedupKey);
    }
  })();

  inFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * 10. 유해·위험요인 개선조치 전역 현황 조회 (15분 TTL 캐시 & 디둡)
 */
export async function getHazardActionRecords(siteId?: string, status?: string, forceRefresh: boolean = false): Promise<{ record: HazardActionRecord; logId: string; siteName: string; workDate: string }[]> {
  const cacheKey = `${siteId || 'all'}_${status || 'all'}`;
  const now = Date.now();

  if (!forceRefresh) {
    const cached = hazardActionsCache.get(cacheKey);
    if (cached && (now - cached.timestamp < SAFETY_DAILY_CACHE_TTL)) {
      trackCacheHit(LOGS_COLL, cached.data.length, 'safetyDailyLogService.getHazardActionRecords.cache');
      return cached.data;
    }
  }

  const dedupKey = `getHazardActionRecords_${cacheKey}`;
  if (inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(LOGS_COLL, 'safetyDailyLogService.getHazardActionRecords');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const constraints: any[] = [];
      if (siteId) {
        constraints.push(where('siteId', '==', siteId));
      }
      
      // 모든 일지를 효율적으로 조회 (최대 100건 제한 - 성능 튜닝)
      const q = query(
        collection(db, LOGS_COLL),
        ...constraints,
        orderBy('workDate', 'desc'),
        limit(100)
      );

      const snap = await getDocs(q);
      trackFirestoreRead(LOGS_COLL, snap.size, 'safetyDailyLogService.getHazardActionRecords');

      const results: { record: HazardActionRecord; logId: string; siteName: string; workDate: string }[] = [];

      snap.forEach(dSnap => {
        const log = normalizeSafetyDailyLog(dSnap.data());
        if (log.hasHazardAction && log.hazardActionRecords) {
          log.hazardActionRecords.forEach(rec => {
            if (!status || rec.status === status) {
              results.push({
                record: rec,
                logId: log.id,
                siteName: log.siteName,
                workDate: log.workDate
              });
            }
          });
        }
      });

      hazardActionsCache.set(cacheKey, { data: results, timestamp: Date.now() });
      return results;
    } finally {
      inFlightPromises.delete(dedupKey);
    }
  })();

  inFlightPromises.set(dedupKey, promise);
  return promise;
}

/**
 * 개선조치 상태 업데이트 (조치 완료 및 점검자 확인 처리)
 */
export async function updateHazardActionStatus(
  logId: string,
  actionId: string,
  updateFields: {
    status: 'open' | 'inProgress' | 'completed' | 'overdue';
    completedDate?: string | null;
    completedByUid?: string | null;
    completedByName?: string | null;
    verifiedAt?: string | null;
    remark?: string;
  }
): Promise<void> {
  const logRef = doc(db, LOGS_COLL, logId);
  let affectedSiteId = '';
  
  await runTransaction(db, async (transaction) => {
    const logSnap = await transaction.get(logRef);
    if (!logSnap.exists()) {
      throw new Error('대상 일지가 존재하지 않습니다.');
    }
    const log = normalizeSafetyDailyLog(logSnap.data());
    affectedSiteId = log.siteId;
    
    const updatedRecords = log.hazardActionRecords.map(h => {
      if (h.id === actionId) {
        return {
          ...h,
          ...updateFields,
          updatedAt: new Date().toISOString()
        };
      }
      return h;
    });

    const isAnyChange = JSON.stringify(log.hazardActionRecords) !== JSON.stringify(updatedRecords);
    if (isAnyChange) {
      const openCount = updatedRecords.filter(h => h.status !== 'completed').length;
      const overdueCount = updatedRecords.filter(h => h.status === 'overdue').length;

      transaction.update(logRef, {
        hazardActionRecords: cleanForFirestore(updatedRecords),
        openHazardActionCount: openCount,
        overdueHazardActionCount: overdueCount,
        updatedAt: new Date().toISOString()
      });

      // 요약 정보 문서 존재 시 같이 보완 처리
      const summaryRef = doc(db, SUMMARIES_COLL, `${log.siteId}_${log.year}_${log.month}`);
      const summarySnap = await transaction.get(summaryRef);
      if (summarySnap.exists()) {
        const prevOpen = log.hazardActionRecords.filter(h => h.status !== 'completed').length;
        const prevOverdue = log.hazardActionRecords.filter(h => h.status === 'overdue').length;

        transaction.update(summaryRef, {
          openHazardActionCount: increment(openCount - prevOpen),
          overdueHazardActionCount: increment(overdueCount - prevOverdue),
          updatedAt: new Date().toISOString()
        });
      }
    }
  });

  invalidateSafetyDailyLogCache(affectedSiteId, logId);
}

/**
 * 11. 연도별 월간 집계 목록 로드 (15분 TTL 캐시 & 디둡)
 */
export async function getAnnualMonthlySummaries(siteId: string, year: number, forceRefresh: boolean = false): Promise<SafetyDailyLogMonthlySummary[]> {
  const cacheKey = `${siteId}_${year}`;
  const now = Date.now();

  if (!forceRefresh) {
    const cached = annualMonthlySummariesCache.get(cacheKey);
    if (cached && (now - cached.timestamp < SAFETY_DAILY_CACHE_TTL)) {
      trackCacheHit(SUMMARIES_COLL, cached.data.length, 'safetyDailyLogService.getAnnualMonthlySummaries.cache');
      return cached.data;
    }
  }

  const dedupKey = `getAnnualMonthlySummaries_${cacheKey}`;
  if (inFlightPromises.has(dedupKey)) {
    trackDedupedRequest(SUMMARIES_COLL, 'safetyDailyLogService.getAnnualMonthlySummaries');
    return inFlightPromises.get(dedupKey)!;
  }

  const promise = (async () => {
    try {
      const q = query(
        collection(db, SUMMARIES_COLL),
        where('siteId', '==', siteId),
        where('year', '==', year),
        orderBy('month', 'asc')
      );
      const snap = await getDocs(q);
      trackFirestoreRead(SUMMARIES_COLL, snap.size, 'safetyDailyLogService.getAnnualMonthlySummaries');

      const summaries: SafetyDailyLogMonthlySummary[] = [];
      snap.forEach(d => {
        summaries.push(d.data() as SafetyDailyLogMonthlySummary);
      });

      annualMonthlySummariesCache.set(cacheKey, { data: summaries, timestamp: Date.now() });
      return summaries;
    } finally {
      inFlightPromises.delete(dedupKey);
    }
  })();

  inFlightPromises.set(dedupKey, promise);
  return promise;
}
