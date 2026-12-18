/**
 * @file improvementSync.ts
 * @description 현장점검에서 발견된 미흡사항(개선필요사항)에 대한 개선조치(Action Item) 데이터 보존, 동기화 및 생성을 전담하는 모듈입니다.
 * 모든 원격 Firestore 트랜잭션에는 Quota 초과 및 지연방지를 고려한 타임아웃 래퍼가 기본 탑재됩니다.
 */

import { doc, getDoc, getDocs, getDocFromServer, runTransaction, setDoc, deleteDoc, collection, writeBatch, query, where, Firestore } from 'firebase/firestore';
import { runWithTimeout, isQuotaExceededError, db, auth } from './firebase';
import { clearQuotaExceeded, isQuotaCurrentlyExceeded, setQuotaExceeded } from './quotaManager';
import { trackFirestoreRead, trackFirestoreWrite, trackCacheHit, trackDedupedRequest } from './firestoreUsageTracker';
import { getCachedInspectionSchedules, getLocalInspectionSchedulesOnly } from '../services/inspectionRepository';
import { ImprovementAction, InspectionRecord, ChecklistItem, ImprovementStatus } from '../types';
import { logFunctionCall, logEvent } from './logger';
import { APP_CONFIG } from '../config';
import { 
  shouldCreateCorrectiveActionFromItem, 
  getActionRequiredText, 
  hasActionRequiredText, 
  extractActionRequiredItems, 
  hasActionRequired, 
  shouldShowImprovementRequest,
  getImprovementFindingText,
  isValidImprovementAction,
  deduplicateImprovementActions,
  validateImprovementActionBeforeSave,
  isClearlyEmptyImprovementAction,
  normalizeChecklistEvaluation,
  normalizeImprovementRequirement,
  resolveActionWorkplaceName,
  resolveCanonicalInspectionWorkplace,
  getCanonicalWorkplaceId,
  normalizeWorkplaceIdString,
  isCompletedActionStatus,
  isActionCompleted,
  normalizeWorkflowStatusString,
  getWorkflowStatusPriority
} from './correctiveActionUtils';
import { matchWorkplace } from './userImportMatcher';
import { WORKPLACES } from '../data/workplaces';
import { getPhotoDisplaySrc, dedupeChecklistPhotos, dedupeActionPhotos } from './photoUtils';
import { resolveCanonicalInspectionItems } from './inspectionScoring';

const IMPROVEMENT_ACTIONS_COLLECTION = 'improvement_actions';
const ACTIONS_LAST_FETCHED_KEY = APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS_LAST_FETCHED || 'safety_guardians_improvement_actions_last_fetched';

// In-flight request deduplication & TTL cache for improvement actions
// Requirement: 60 minutes TTL to prevent excessive reads during browsing
export const ACTIONS_TTL_MS = 60 * 60 * 1000; // 60 minutes TTL (1시간)

export interface OptimizationStatsLog {
  improvementActionsSource: 'memory' | 'persistent' | 'firestore';
  improvementActionsReads: number;
  schedulesSource: 'memory' | 'persistent' | 'local-only' | 'firestore';
  scheduleReads: number;
  userScope: string;
  cacheAgeMs: number;
}

export function logOptimizationStats(stats: OptimizationStatsLog): void {
  if (typeof console !== 'undefined' && console.table) {
    console.table({
      improvementActionsSource: stats.improvementActionsSource,
      improvementActionsReads: stats.improvementActionsReads,
      schedulesSource: stats.schedulesSource,
      scheduleReads: stats.scheduleReads,
      userScope: stats.userScope,
      cacheAgeMs: stats.cacheAgeMs
    });
  }
}

interface ActionsCacheState {
  scope: string;
  data: ImprovementAction[];
  remoteFetchedAt: number; // 오직 Firestore 원본 getDocs가 실제로 성공한 시각만 기록 (로컬 수정 시 유지)
  source: 'firestore' | 'local_edit';
}

export interface ScopedImprovementActionsPayload {
  scope: string;
  fetchedAt: number;
  count: number;
  source: 'firestore' | 'local_edit';
  version: number;
  /**
   * true이면 브라우저 용량 부족으로 목록 표시용 경량 캐시만 저장된 상태입니다.
   * 이 경우 TTL 캐시 적중으로 원격 조회를 생략하지 않고 Firestore 원본을 다시 보강 조회합니다.
   */
  partial?: boolean;
  actions: ImprovementAction[];
}

export interface LocalScopeCacheInfo {
  scope: string;
  key: string;
  count: number;
  fetchedAt: number;
  source: string;
  version: number;
  payloadScopeValid: boolean;
}

export interface LocalImprovementActionCacheSnapshot {
  migrationVersion: string | null;
  memoryCacheScopes: string[];
  adminAllCount: number;
  adminAllMeta: LocalScopeCacheInfo | null;
  workplaceCaches: LocalScopeCacheInfo[];
  legacyGlobalExists: boolean;
  legacyGlobalCount: number;
  otherScopeMismatchKeys: string[];
}

const IMPROVEMENT_CACHE_VERSION_KEY =
  APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS_CACHE_VERSION_KEY ||
  'safety_guardians_improvement_actions_cache_version';
const IMPROVEMENT_CACHE_VERSION =
  APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS_CACHE_VERSION || 'v2_scoped';
const ADMIN_ALL_SCOPE =
  APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS_ADMIN_SCOPE || 'admin_all';
const SCOPED_PAYLOAD_VERSION = 2;

// User-scoped in-memory cache and in-flight deduplication maps ONLY (글로벌 싱글톤 캐시/프라미스 전면 제거)
const memoryCacheMap = new Map<string, ActionsCacheState>();
const inFlightPromises = new Map<string, Promise<ImprovementAction[]>>();
const lastSyncErrorByScope = new Map<string, string>();

const PROTECTED_MIGRATION_KEY_PATTERNS = [
  'draft',
  'unsynced',
  'pending',
  'queue',
  'photo',
  'sig',
  'session',
  'auth',
  'firebase',
  'inspections',
  'template',
  'accident',
  'schedule',
  'monthly',
  'self_',
  'legal',
  'daily_logs',
  'summaries',
  'quarters',
  'user_accounts',
  'users_accounts',
  'profiles_cache',
  'workplace_status',
  'quota',
  'storage_cleanup',
  'site_address',
  'legacy_backup'
];

/**
 * 사용자 객체가 전사 관리자/전체조회 권한자인지 판정합니다.
 * - `site`/`site_user`/`site_manager`/`inspector`/`viewer` 역할은 절대 관리자로 판정하지 않습니다.
 * - 명시적인 `admin`/`super_admin`/`관리자`/`executive_viewer` 또는 `isAdmin === true` 계정은
 *   설령 `workplaceId`가 함께 존재하더라도 `admin_all` 전체 스코프를 사용합니다.
 *
 * @param {any} user - 검증 대상 사용자 객체
 * @returns {boolean} 전체 사업장 조회 권한(admin_all) 여부
 */
export function isImprovementAdminUser(user: any): boolean {
  logFunctionCall('improvementSync.isImprovementAdminUser', { userId: user?.id, role: user?.role });
  if (!user) return false;

  const idStr = String(user.id || user.loginId || user.accountId || '').toLowerCase().trim();
  const roleLower = String(user.role || '').toLowerCase().trim();

  // 명시적 사업장/점검원/뷰어 역할은 전사 관리자 불가
  void idStr;
  if (
    roleLower === 'site' ||
    roleLower === 'site_user' ||
    roleLower === 'site_manager' ||
    roleLower === 'inspector' ||
    roleLower === 'viewer'
  ) {
    return false;
  }

  return Boolean(
    roleLower === 'admin' ||
    roleLower === 'super_admin' ||
    roleLower === '관리자' ||
    roleLower === 'executive_viewer' ||
    user.isAdmin === true ||
    user.scope === 'all'
  );
}

/**
 * 로그인 사용자 객체를 기반으로 개선조치 캐시 및 조회 스코프를 결정합니다.
 * - 관리자/전체조회자: `'admin_all'` (`workplaceId` 유무와 무관)
 * - 사업장 사용자: `'workplace_W01'` ~ `'workplace_W29'`
 * - 미할당/미식별 사용자: `'workplace_unassigned'` (절대 `'admin_all'`로 fallback 금지)
 *
 * @param {any} user - 현재 사용자 세션 객체
 * @returns {string} 정규화된 스코프 키
 */
export function resolveImprovementActionScope(user: any): string {
  logFunctionCall('improvementSync.resolveImprovementActionScope', { userId: user?.id, role: user?.role });
  if (!user) return 'workplace_unassigned';
  if (isImprovementAdminUser(user)) {
    return ADMIN_ALL_SCOPE;
  }

  const canonical = getCanonicalWorkplaceId(user);
  if (canonical && /^\d+$/.test(canonical)) {
    return `workplace_W${canonical.padStart(2, '0')}`;
  }
  if (canonical) {
    return `workplace_${canonical}`;
  }

  const rawWp = String(
    user.workplaceId || user.siteId || user.assignedWorkplace || user.canonicalWorkplaceId || ''
  ).trim();
  if (rawWp) {
    return normalizeUserScope(rawWp);
  }
  return 'workplace_unassigned';
}

/**
 * 사용자 스코프 문자열을 표준화된 캐시 스코프 키로 정규화합니다.
 * 예: `'admin_all'`, `'workplace_W01'`, `'workplace_W18'`
 * - 빈 값/미지정 값은 절대 `'admin_all'`로 승격하지 않고 `'workplace_unassigned'`를 반환합니다.
 *
 * @param {string} [userScope] 사용자 사업장 ID 또는 스코프 문자열
 * @returns {string} 정규화된 스코프 키
 */
export function normalizeUserScope(userScope?: string): string {
  const raw = String(userScope || '').trim();
  if (!raw) {
    return 'workplace_unassigned';
  }
  if (raw === ADMIN_ALL_SCOPE || raw === 'admin' || raw === 'all') {
    return ADMIN_ALL_SCOPE;
  }

  const inner = raw.startsWith('workplace_') ? raw.slice('workplace_'.length).trim() : raw;
  if (!inner || inner === 'unassigned') {
    return 'workplace_unassigned';
  }

  const canonical = getCanonicalWorkplaceId(inner);
  if (canonical && /^\d+$/.test(canonical)) {
    return `workplace_W${canonical.padStart(2, '0')}`;
  }
  if (canonical) {
    return `workplace_${canonical}`;
  }
  return `workplace_${inner}`;
}

/**
 * 정규화된 스코프 문자열에 해당하는 localStorage 목록 캐시 키를 반환합니다.
 *
 * @param {string} normalizedScope - 정규화된 스코프 키
 * @returns {string} 스코프 전용 localStorage 키
 */
export function getScopedStorageKey(normalizedScope: string): string {
  return `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_${normalizedScope}`;
}

/**
 * 정규화된 스코프 문자열에 해당하는 localStorage 최종 조회 시각 키를 반환합니다.
 *
 * @param {string} normalizedScope - 정규화된 스코프 키
 * @returns {string} 스코프 전용 last_fetched localStorage 키
 */
export function getScopedLastFetchedKey(normalizedScope: string): string {
  return `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_${normalizedScope}_last_fetched`;
}

/**
 * 주어진 스코프의 최근 원격 동기화 오류 메시지를 반환합니다.
 *
 * @param {string} [userScope] - 사용자 스코프
 * @returns {string | null} 오류 메시지 또는 null
 */
export function getLastActionsSyncError(userScope?: string): string | null {
  logFunctionCall('improvementSync.getLastActionsSyncError', { userScope });
  const normalizedScope = normalizeUserScope(userScope);
  return lastSyncErrorByScope.get(normalizedScope) || null;
}

/**
 * 레거시 글로벌/미격리 개선조치 목록 캐시만 1회 안전하게 정리(마이그레이션)합니다.
 * - 초안(draft), 미동기화(unsynced/pending/queue), 사진 큐, 서명, 인증 세션, 타 모듈 캐시는 절대 건드리지 않습니다.
 * - localStorage.clear()를 절대 호출하지 않습니다.
 *
 * @returns {{ migrated: boolean; removedKeys: string[]; preservedProtectedKeys: string[] }} 마이그레이션 실행 결과
 */
export function migrateLegacyImprovementActionCachesOnce(): {
  migrated: boolean;
  removedKeys: string[];
  preservedProtectedKeys: string[];
} {
  logFunctionCall('improvementSync.migrateLegacyImprovementActionCachesOnce');
  if (typeof localStorage === 'undefined') {
    return { migrated: false, removedKeys: [], preservedProtectedKeys: [] };
  }

  try {
    if (localStorage.getItem(IMPROVEMENT_CACHE_VERSION_KEY) === IMPROVEMENT_CACHE_VERSION) {
      return { migrated: false, removedKeys: [], preservedProtectedKeys: [] };
    }

    const removedKeys: string[] = [];
    const preservedProtectedKeys: string[] = [];
    const prefix = `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_`;
    const keysToInspect: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keysToInspect.push(k);
    }

    for (const key of keysToInspect) {
      if (key === IMPROVEMENT_CACHE_VERSION_KEY) {
        preservedProtectedKeys.push(key);
        continue;
      }

      const lowerKey = key.toLowerCase();
      const isProtected = PROTECTED_MIGRATION_KEY_PATTERNS.some(pattern => lowerKey.includes(pattern));
      if (isProtected) {
        preservedProtectedKeys.push(key);
        continue;
      }

      const isLegacyGlobalList = key === APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS;
      const isLegacyGlobalTimestamp = key === ACTIONS_LAST_FETCHED_KEY;
      const isOldImprovementCacheKey = key.startsWith(prefix);

      if (!isLegacyGlobalList && !isLegacyGlobalTimestamp && !isOldImprovementCacheKey) {
        continue;
      }

      // 레거시 글로벌 개선조치 목록은 데이터 유실 방지를 위해 절대 삭제하지 않습니다.
      // 별도 백업 키에도 복제하여 스코프 마이그레이션 중 유일한 로컬 원본이 사라지는 사고를 차단합니다.
      if (isLegacyGlobalList) {
        const rawLegacy = localStorage.getItem(key);
        if (rawLegacy) {
          const backupKey = `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_legacy_backup_v1`;
          if (!localStorage.getItem(backupKey)) {
            localStorage.setItem(backupKey, rawLegacy);
          }
          preservedProtectedKeys.push(key);
          preservedProtectedKeys.push(backupKey);
        }
        continue;
      }

      // 구형 timestamp는 데이터 본문이 아니므로 제거 가능
      if (isLegacyGlobalTimestamp || key.includes('_last_fetched')) {
        localStorage.removeItem(key);
        removedKeys.push(key);
        continue;
      }

      let shouldRemoveOldScoped = true;
      try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : null;
        const expectedScope = key.slice(prefix.length);
        if (
          parsed &&
          !Array.isArray(parsed) &&
          parsed.version === SCOPED_PAYLOAD_VERSION &&
          parsed.scope === expectedScope &&
          Array.isArray(parsed.actions)
        ) {
          shouldRemoveOldScoped = false;
        }
      } catch {
        shouldRemoveOldScoped = true;
      }

      if (shouldRemoveOldScoped) {
        localStorage.removeItem(key);
        removedKeys.push(key);
      }
    }

    memoryCacheMap.clear();
    inFlightPromises.clear();
    lastSyncErrorByScope.clear();
    localStorage.setItem(IMPROVEMENT_CACHE_VERSION_KEY, IMPROVEMENT_CACHE_VERSION);

    console.info('[LEGACY_IMPROVEMENT_CACHE_MIGRATED]', {
      version: IMPROVEMENT_CACHE_VERSION,
      removedKeys,
      preservedCount: preservedProtectedKeys.length
    });
    logEvent('LEGACY_IMPROVEMENT_CACHE_MIGRATED', `Migrated ${removedKeys.length} legacy improvement list caches cleanly.`);

    return { migrated: true, removedKeys, preservedProtectedKeys };
  } catch (err) {
    console.warn('[LEGACY_IMPROVEMENT_CACHE_MIGRATION_WARN]', err);
    return { migrated: false, removedKeys: [], preservedProtectedKeys: [] };
  }
}

/**
 * 현재 브라우저(localStorage 및 memoryCacheMap)에 저장된 개선조치 캐시 현황을 100% READ-ONLY로 점검합니다.
 * 관리자 진단 화면에서 Firestore 실원본과 PC 캐시 건수를 비교할 때 사용합니다.
 *
 * @returns {LocalImprovementActionCacheSnapshot} PC 로컬 캐시 진단 스냅샷
 */

/**
 * 레거시 글로벌 개선조치 캐시 또는 보존 백업에서 복구 후보를 읽습니다.
 * 스코프 캐시의 일반 조회에는 사용하지 않으며 관리자 복구 절차에서만 명시적으로 사용합니다.
 */
export function getLegacyImprovementActionsForRecovery(): ImprovementAction[] {
  if (typeof localStorage === 'undefined') return [];

  const keys = [
    APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS,
    `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_legacy_backup_v1`
  ];

  let best: ImprovementAction[] = [];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      const normalized = deduplicateImprovementActions(
        parsed
          .filter(Boolean)
          .map((action: ImprovementAction) => normalizeActionStatus(action))
      );
      if (normalized.length > best.length) {
        best = normalized;
      }
    } catch (err) {
      console.warn('[LEGACY_IMPROVEMENT_RECOVERY_PARSE_WARN]', { key, err });
    }
  }
  return best;
}

export interface LegacyImprovementRecoveryReport {
  legacyCount: number;
  validLegacyCount: number;
  remoteCountBefore: number;
  createdMissing: number;
  restoredAutoDeleted: number;
  skippedExisting: number;
  skippedManualDeleted: number;
  invalidLegacy: number;
}

/**
 * 관리자 확인 후 레거시 로컬 캐시를 Firestore 원본과 비교하여 안전하게 복구합니다.
 * - Firestore에 없는 문서만 신규 생성
 * - 시스템 자동 orphan cleanup 사유로 소프트삭제된 문서만 복원
 * - 정상 원격 문서 및 사용자가 수동 삭제한 문서는 절대 덮어쓰지 않음
 */
export async function recoverLegacyImprovementActionsToCloud(
  firestoreDb: Firestore,
  recoveredBy: string
): Promise<LegacyImprovementRecoveryReport> {
  logFunctionCall('improvementSync.recoverLegacyImprovementActionsToCloud', { recoveredBy });

  const legacyAll = getLegacyImprovementActionsForRecovery();
  const validLegacy = legacyAll.filter(action => isValidImprovementAction({
    ...action,
    isDeleted: false,
    deletedAt: null
  } as ImprovementAction));

  const snap = await runWithTimeout(
    getDocs(collection(firestoreDb, IMPROVEMENT_ACTIONS_COLLECTION)),
    10000
  );
  trackFirestoreRead(
    IMPROVEMENT_ACTIONS_COLLECTION,
    snap.size,
    'improvementSync.recoverLegacyImprovementActionsToCloud'
  );

  const remoteMap = new Map<string, ImprovementAction>();
  snap.forEach((docSnap: any) => {
    const data = docSnap.data() as ImprovementAction;
    remoteMap.set(String((data as any).id || docSnap.id), {
      ...data,
      id: String((data as any).id || docSnap.id)
    } as ImprovementAction);
  });

  const report: LegacyImprovementRecoveryReport = {
    legacyCount: legacyAll.length,
    validLegacyCount: validLegacy.length,
    remoteCountBefore: snap.size,
    createdMissing: 0,
    restoredAutoDeleted: 0,
    skippedExisting: 0,
    skippedManualDeleted: 0,
    invalidLegacy: Math.max(0, legacyAll.length - validLegacy.length)
  };

  const stripHeavyPhotoFields = (photo: any): any => {
    if (!photo) return null;
    if (typeof photo === 'string') {
      return photo.startsWith('data:') ? null : photo;
    }
    const {
      dataUrl,
      imageData,
      base64,
      base64Image,
      blob,
      file,
      rawImage,
      canvasData,
      ...rest
    } = photo;
    return rest;
  };

  const sanitizeForRecovery = (raw: ImprovementAction): ImprovementAction => {
    const action: any = {
      ...raw,
      isDeleted: false,
      isActive: true,
      deletedAt: null,
      deletedBy: null,
      deleteReason: null,
      deleteType: null,
      recoverySource: 'legacy_local_cache',
      recoveredAt: new Date().toISOString(),
      recoveredBy,
      updatedAt: raw.updatedAt || new Date().toISOString()
    };

    for (const field of ['completionPhotos', 'inspectionPhotos']) {
      if (Array.isArray(action[field])) {
        action[field] = action[field].map(stripHeavyPhotoFields).filter(Boolean);
      }
    }
    if (action.inspectionPhoto) {
      action.inspectionPhoto = stripHeavyPhotoFields(action.inspectionPhoto);
    }

    // 중복 legacy 대용량 사진 필드는 클라우드 복구 시 제외
    action.afterPhotos = [];
    action.actionCompletionPhotos = [];
    action.resultPhotos = [];
    action.completedPhotos = [];
    action.evidenceAfterPhotos = [];
    action.actionPhotos = [];

    delete action.derivedOverdue;
    delete action.workflowStatus;
    return action as ImprovementAction;
  };

  const writes: Array<{ id: string; data: ImprovementAction }> = [];
  const automaticDeleteMarker = '자동 필터링: 현장점검기록 수정 시 해당 문항 개선요구 해제';

  for (const legacy of validLegacy) {
    const id = String(legacy.id || '').trim();
    if (!id) continue;

    const remote = remoteMap.get(id);
    if (!remote) {
      writes.push({ id, data: sanitizeForRecovery(legacy) });
      report.createdMissing++;
      continue;
    }

    const remoteStatus = String(remote.status || '').toLowerCase();
    const remoteDeleted =
      remote.isDeleted === true ||
      Boolean(remote.deletedAt) ||
      remoteStatus === 'deleted';

    if (!remoteDeleted) {
      report.skippedExisting++;
      continue;
    }

    const isSystemAutoDeleted =
      String((remote as any).deleteReason || '').includes(automaticDeleteMarker);

    if (!isSystemAutoDeleted) {
      report.skippedManualDeleted++;
      continue;
    }

    writes.push({
      id,
      data: sanitizeForRecovery({
        ...remote,
        ...legacy,
        previousStatus: (remote as any).previousStatus || (legacy as any).previousStatus || legacy.status
      } as ImprovementAction)
    });
    report.restoredAutoDeleted++;
  }

  const chunkSize = 350;
  for (let i = 0; i < writes.length; i += chunkSize) {
    const chunk = writes.slice(i, i + chunkSize);
    const batch = writeBatch(firestoreDb);
    for (const entry of chunk) {
      batch.set(doc(firestoreDb, IMPROVEMENT_ACTIONS_COLLECTION, entry.id), entry.data, { merge: true });
    }
    await runWithTimeout(batch.commit(), 15000);
    trackFirestoreWrite(
      IMPROVEMENT_ACTIONS_COLLECTION,
      chunk.length,
      'improvementSync.recoverLegacyImprovementActionsToCloud'
    );
  }

  invalidateActionsCache();
  logEvent(
    'LEGACY_IMPROVEMENT_RECOVERY',
    `Recovered ${report.createdMissing} missing and ${report.restoredAutoDeleted} auto-deleted improvement actions from legacy local cache.`
  );

  return report;
}

export function inspectLocalImprovementActionCaches(): LocalImprovementActionCacheSnapshot {
  logFunctionCall('improvementSync.inspectLocalImprovementActionCaches');
  const memoryCacheScopes = Array.from(memoryCacheMap.keys());

  if (typeof localStorage === 'undefined') {
    return {
      migrationVersion: null,
      memoryCacheScopes,
      adminAllCount: 0,
      adminAllMeta: null,
      workplaceCaches: [],
      legacyGlobalExists: false,
      legacyGlobalCount: 0,
      otherScopeMismatchKeys: []
    };
  }

  const migrationVersion = localStorage.getItem(IMPROVEMENT_CACHE_VERSION_KEY);
  const prefix = `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_`;
  const adminKey = getScopedStorageKey(ADMIN_ALL_SCOPE);

  let adminAllMeta: LocalScopeCacheInfo | null = null;
  const workplaceCaches: LocalScopeCacheInfo[] = [];
  const otherScopeMismatchKeys: string[] = [];

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    if (key === IMPROVEMENT_CACHE_VERSION_KEY || key.endsWith('_last_fetched') || key.startsWith(`${ACTIONS_LAST_FETCHED_KEY}_`)) {
      continue;
    }

    const expectedScope = key.slice(prefix.length);
    const raw = localStorage.getItem(key);
    let count = 0;
    let fetchedAt = 0;
    let source = 'legacy_array';
    let version = 1;
    let payloadScopeValid = false;

    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        count = parsed.length;
        payloadScopeValid = false;
      } else if (parsed && typeof parsed === 'object') {
        count = Array.isArray(parsed.actions) ? parsed.actions.length : (Number(parsed.count) || 0);
        fetchedAt = Number(parsed.fetchedAt) || 0;
        source = String(parsed.source || 'unknown');
        version = Number(parsed.version) || 1;
        payloadScopeValid = parsed.version === SCOPED_PAYLOAD_VERSION && parsed.scope === expectedScope && Array.isArray(parsed.actions);
      }
    } catch {
      payloadScopeValid = false;
    }

    if (!payloadScopeValid) {
      otherScopeMismatchKeys.push(key);
    }

    const info: LocalScopeCacheInfo = {
      scope: expectedScope,
      key,
      count,
      fetchedAt,
      source,
      version,
      payloadScopeValid
    };

    if (key === adminKey) {
      adminAllMeta = info;
    } else if (expectedScope.startsWith('workplace_')) {
      workplaceCaches.push(info);
    }
  }

  workplaceCaches.sort((a, b) => a.scope.localeCompare(b.scope));

  let legacyGlobalExists = false;
  let legacyGlobalCount = 0;
  const legacyRaw = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS);
  if (legacyRaw !== null) {
    legacyGlobalExists = true;
    try {
      const parsedLegacy = JSON.parse(legacyRaw);
      legacyGlobalCount = Array.isArray(parsedLegacy)
        ? parsedLegacy.length
        : (Array.isArray(parsedLegacy?.actions) ? parsedLegacy.actions.length : 0);
    } catch {
      legacyGlobalCount = 0;
    }
  }

  return {
    migrationVersion,
    memoryCacheScopes,
    adminAllCount: adminAllMeta?.count ?? 0,
    adminAllMeta,
    workplaceCaches,
    legacyGlobalExists,
    legacyGlobalCount,
    otherScopeMismatchKeys
  };
}

/**
 * 사업장 스코프(`workplace_Wxx`)에서 대상 표준 숫자 ID를 추출합니다.
 */
function extractCanonicalNumFromScope(normalizedScope: string): string {
  if (!normalizedScope.startsWith('workplace_') || normalizedScope === 'workplace_unassigned') {
    return '';
  }
  return getCanonicalWorkplaceId(normalizedScope.replace('workplace_', ''));
}

/**
 * 특정 개선조치 배열이 해당 스코프에 속하는지 검증/필터링합니다.
 */
function filterActionsForScope(actions: ImprovementAction[], normalizedScope: string): ImprovementAction[] {
  if (normalizedScope === ADMIN_ALL_SCOPE) {
    return actions;
  }
  const canonicalTarget = extractCanonicalNumFromScope(normalizedScope);
  if (!canonicalTarget) {
    return [];
  }
  return actions.filter(a => {
    const wpId = getCanonicalWorkplaceId(a);
    return wpId === canonicalTarget;
  });
}

export interface ImprovementActionsAuditResult {
  totalDocs: number;
  validActionCount: number;
  canonicalIdStoredCount: number;
  workplaceIdStoredCount: number;
  siteIdStoredCount: number;
  businessIdStoredCount: number;
  plantIdStoredCount: number;
  nameOnlyLegacyCount: number;
  numberTypeCount: number;
  stringTypeCount: number;
  canApplyWorkplaceQuery: boolean;
  disqualificationReasons: string[];
}

/**
 * Firestore에서 가져온 원본 개선조치 문서들의 정합성/타입을 진단하여
 * 사업장별 where query 적용 가능 여부 및 누락 위험을 정밀 판정합니다.
 */
export function auditRawImprovementActions(rawDocs: any[]): ImprovementActionsAuditResult {
  let validActionCount = 0;
  let canonicalIdStoredCount = 0;
  let workplaceIdStoredCount = 0;
  let siteIdStoredCount = 0;
  let businessIdStoredCount = 0;
  let plantIdStoredCount = 0;
  let nameOnlyLegacyCount = 0;
  let numberTypeCount = 0;
  let stringTypeCount = 0;
  const disqualificationReasons: string[] = [];

  rawDocs.forEach(doc => {
    if (!isValidImprovementAction(doc)) {
      return;
    }
    validActionCount++;

    const rawWpId = doc.workplaceId;
    const rawSiteId = doc.siteId;
    const rawBizId = doc.businessId;
    const rawPlantId = doc.plantId;
    const rawName = doc.workplaceName;

    let hasExplicitId = false;

    if (rawWpId !== undefined && rawWpId !== null && String(rawWpId).trim() !== '') {
      workplaceIdStoredCount++;
      hasExplicitId = true;
      if (typeof rawWpId === 'number') {
        numberTypeCount++;
      } else if (typeof rawWpId === 'string') {
        stringTypeCount++;
      }
    }

    if (rawSiteId !== undefined && rawSiteId !== null && String(rawSiteId).trim() !== '') {
      siteIdStoredCount++;
      hasExplicitId = true;
    }

    if (rawBizId !== undefined && rawBizId !== null && String(rawBizId).trim() !== '') {
      businessIdStoredCount++;
      hasExplicitId = true;
    }

    if (rawPlantId !== undefined && rawPlantId !== null && String(rawPlantId).trim() !== '') {
      plantIdStoredCount++;
      hasExplicitId = true;
    }

    // canonical ID 저장 여부 확인 (표준화된 사업장 ID가 필드로 보존되어 있는지)
    const canonicalId = doc.canonicalWorkplaceId || rawWpId || rawSiteId || rawBizId || rawPlantId;
    if (canonicalId !== undefined && canonicalId !== null && String(canonicalId).trim() !== '') {
      const normalized = normalizeWorkplaceIdString(canonicalId);
      if (normalized) {
        canonicalIdStoredCount++;
      }
    }

    // ID 필드가 전무하고 오직 workplaceName만 존재하는 레거시 문서
    if (!hasExplicitId && rawName && String(rawName).trim() !== '') {
      nameOnlyLegacyCount++;
    }
  });

  if (validActionCount > 0 && canonicalIdStoredCount < validActionCount) {
    disqualificationReasons.push(`canonical ID 미저장/누락 (${canonicalIdStoredCount}/${validActionCount}건)`);
  }
  if (nameOnlyLegacyCount > 0) {
    disqualificationReasons.push(`ID 부재 및 이름 전용 레거시 문서 존재 (${nameOnlyLegacyCount}건)`);
  }
  if (numberTypeCount > 0 && stringTypeCount > 0) {
    disqualificationReasons.push(`workplaceId 타입 혼재 (number: ${numberTypeCount}, string: ${stringTypeCount})`);
  }
  if (workplaceIdStoredCount < validActionCount) {
    disqualificationReasons.push(`workplaceId 필드 누락 문서 존재 (${validActionCount - workplaceIdStoredCount}건)`);
  }

  const canApplyWorkplaceQuery = disqualificationReasons.length === 0 && canonicalIdStoredCount === validActionCount && validActionCount > 0;

  return {
    totalDocs: rawDocs.length,
    validActionCount,
    canonicalIdStoredCount,
    workplaceIdStoredCount,
    siteIdStoredCount,
    businessIdStoredCount,
    plantIdStoredCount,
    nameOnlyLegacyCount,
    numberTypeCount,
    stringTypeCount,
    canApplyWorkplaceQuery,
    disqualificationReasons
  };
}

/**
 * 해당 스코프 전용의 Firestore 마지막 성공 조회 시각(ms)을 반환합니다.
 * 글로벌 키 fallback을 절대 사용하지 않아 계정 간 TTL 오염을 차단합니다.
 *
 * @param {string} [userScope] - 사용자 스코프
 * @returns {number} 마지막 조회 시각(ms) 또는 0
 */
export function getLastFetchedTimestamp(userScope?: string): number {
  logFunctionCall('improvementSync.getLastFetchedTimestamp', { userScope });
  if (typeof localStorage === 'undefined') return 0;
  try {
    const normalizedScope = normalizeUserScope(userScope);
    if (normalizedScope === 'workplace_unassigned') return 0;
    const scopedRaw = localStorage.getItem(getScopedLastFetchedKey(normalizedScope));
    if (!scopedRaw) return 0;
    const parsed = parseInt(scopedRaw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/**
 * Firestore 원본 개선조치 조회 성공 시각을 스코프 전용 키에만 영속화합니다.
 *
 * @param {number} timestamp - 조회 성공 시각(ms)
 * @param {string} [userScope] - 사용자 스코프
 */
export function setLastFetchedTimestamp(timestamp: number, userScope?: string): void {
  logFunctionCall('improvementSync.setLastFetchedTimestamp', { timestamp, userScope });
  if (typeof localStorage === 'undefined') return;
  try {
    const normalizedScope = normalizeUserScope(userScope);
    if (normalizedScope === 'workplace_unassigned') return;
    localStorage.setItem(getScopedLastFetchedKey(normalizedScope), String(timestamp));
  } catch (e) {
    console.error('Failed to save last_fetched timestamp to localStorage:', e);
  }
}

/**
 * 개선조치 캐시를 스코프 단위로 또는 전체 일괄 무효화합니다.
 * (초안 및 타 모듈 데이터는 건드리지 않습니다.)
 *
 * @param {string} [userScope] - 무효화할 특정 스코프 (생략 시 모든 개선조치 캐시 스코프 무효화)
 */
export function invalidateActionsCache(userScope?: string): void {
  logFunctionCall('improvementSync.invalidateActionsCache', { userScope });
  if (userScope) {
    const normalizedScope = normalizeUserScope(userScope);
    memoryCacheMap.delete(normalizedScope);
    lastSyncErrorByScope.delete(normalizedScope);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(getScopedLastFetchedKey(normalizedScope));
        localStorage.removeItem(getScopedStorageKey(normalizedScope));
      } catch {
        // ignore
      }
    }
  } else {
    memoryCacheMap.clear();
    lastSyncErrorByScope.clear();
    if (typeof localStorage !== 'undefined') {
      try {
        const prefix = `${APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS}_`;
        const toRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          if (
            k === APP_CONFIG.STORAGE_KEYS.IMPROVEMENT_ACTIONS ||
            k === ACTIONS_LAST_FETCHED_KEY ||
            (k.startsWith(prefix) && k !== IMPROVEMENT_CACHE_VERSION_KEY)
          ) {
            toRemove.push(k);
          }
        }
        toRemove.forEach(k => localStorage.removeItem(k));
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 스코프 전용 localStorage 캐시 페이로드를 파싱하고 scope/version/소속 사업장 무결성을 검증합니다.
 */
function readScopedPayloadFromStorage(normalizedScope: string): ScopedImprovementActionsPayload | null {
  if (typeof localStorage === 'undefined' || normalizedScope === 'workplace_unassigned') {
    return null;
  }

  const key = getScopedStorageKey(normalizedScope);
  const stored = localStorage.getItem(key);
  if (!stored) {
    return null;
  }

  try {
    const parsed = JSON.parse(stored);

    // 레거시 배열 또는 버전 불일치 페이로드 거부 및 손상 캐시 제거
    if (!parsed || Array.isArray(parsed) || parsed.version !== SCOPED_PAYLOAD_VERSION || !Array.isArray(parsed.actions)) {
      console.warn('[CACHE_SCOPE_INVALID_FORMAT_REJECTED]', { normalizedScope, key });
      try {
        localStorage.removeItem(key);
        localStorage.removeItem(getScopedLastFetchedKey(normalizedScope));
      } catch {
        // ignore
      }
      return null;
    }

    // 스코프 메타데이터 불일치 거부 (다른 계정/사업장 캐시 오염 차단 및 손상 캐시 제거)
    if (parsed.scope !== normalizedScope) {
      console.error('[CACHE_SCOPE_CORRUPTION_REJECTED]', {
        expectedScope: normalizedScope,
        actualPayloadScope: parsed.scope,
        key
      });
      try {
        localStorage.removeItem(key);
        localStorage.removeItem(getScopedLastFetchedKey(normalizedScope));
      } catch {
        // ignore
      }
      return null;
    }

    // 사업장 스코프인 경우 타 사업장 레코드 혼입 여부 교차 검증
    if (normalizedScope.startsWith('workplace_W')) {
      const canonicalTarget = extractCanonicalNumFromScope(normalizedScope);
      const hasForeignAction = parsed.actions.some((a: any) => {
        const wpId = getCanonicalWorkplaceId(a);
        return wpId && canonicalTarget && wpId !== canonicalTarget;
      });
      if (hasForeignAction) {
        console.error('[WORKPLACE_CACHE_CONTAMINATION_REJECTED]', {
          normalizedScope,
          canonicalTarget,
          key
        });
        try {
          localStorage.removeItem(key);
          localStorage.removeItem(getScopedLastFetchedKey(normalizedScope));
        } catch {
          // ignore
        }
        return null;
      }
    }

    return parsed as ScopedImprovementActionsPayload;
  } catch (e) {
    console.error('Failed to parse scoped improvement actions payload:', e);
    return null;
  }
}

/**
 * 로컬 브라우저 저장소(LocalStorage)에서 해당 스코프 전용 개선조치 목록만 안전하게 로드합니다.
 * - 레거시 글로벌 키(`safety_guardians_improvement_actions`)는 절대 fallback으로 읽지 않습니다.
 * - 캐시 내부 메타데이터 `scope`가 요청 스코프와 불일치할 경우 즉시 폐기하고 `[]`를 반환합니다.
 *
 * @param {string} [userScope] 사용자 스코프 (`'admin_all'` 또는 `'workplace_Wxx'`)
 * @returns {ImprovementAction[]} 검증된 스코프 전용 개선조치 리스트
 */
export function getSavedActions(userScope?: string): ImprovementAction[] {
  logFunctionCall('improvementSync.getSavedActions', { userScope });
  if (typeof localStorage === 'undefined') {
    return [];
  }

  migrateLegacyImprovementActionCachesOnce();

  const normalizedScope = normalizeUserScope(userScope);
  if (normalizedScope === 'workplace_unassigned') {
    return [];
  }

  const payload = readScopedPayloadFromStorage(normalizedScope);
  if (!payload) {
    return [];
  }

  const normalized = payload.actions.map(action => normalizeActionStatus(action));
  const healedPhotos = healContaminatedActionPhotoMetadata(normalized);
  const deduplicated = deduplicateImprovementActions(healedPhotos);
  return filterActionsForScope(deduplicated, normalizedScope);
}


/**
 * LocalStorage 용량 초과 방지를 위해 이미지의 base64/blob 계열 대용량 필드만 제거합니다.
 * 원격 URL/Drive ID/사진 메타데이터는 유지하여 일반적인 사진 조회 기능은 보존합니다.
 */
function compactPhotoForLocalCache(photo: any): any {
  if (!photo) return null;
  if (typeof photo === 'string') {
    return photo.startsWith('data:') ? null : photo;
  }
  const {
    dataUrl,
    imageData,
    base64,
    base64Image,
    blob,
    file,
    rawImage,
    canvasData,
    ...rest
  } = photo;
  return rest;
}

/**
 * 개선조치 한 건을 LocalStorage 저장에 적합한 경량 형태로 변환합니다.
 * 메모리/Firestore 원본 객체는 변경하지 않습니다.
 */
function compactActionForLocalCache(action: ImprovementAction): ImprovementAction {
  const next: any = { ...action };

  const photoArrayFields = [
    'completionPhotos',
    'inspectionPhotos',
    'afterPhotos',
    'actionCompletionPhotos',
    'resultPhotos',
    'completedPhotos',
    'evidenceAfterPhotos',
    'actionPhotos'
  ];

  for (const field of photoArrayFields) {
    if (Array.isArray(next[field])) {
      next[field] = next[field].map(compactPhotoForLocalCache).filter(Boolean);
    }
  }

  if (next.inspectionPhoto) {
    next.inspectionPhoto = compactPhotoForLocalCache(next.inspectionPhoto);
  }

  // 런타임 파생 필드는 캐시에 영속할 필요가 없습니다.
  delete next.derivedOverdue;
  delete next.workflowStatus;

  return next as ImprovementAction;
}

/**
 * 1차 경량화 후에도 브라우저 저장공간이 부족할 때 사용하는 목록 표시 전용 최소 캐시입니다.
 * 상세 사진/대형 부가 데이터는 제외하되, 목록/필터/복원 판단에 필요한 핵심 필드는 보존합니다.
 */
function createMinimalActionCacheRecord(action: ImprovementAction): ImprovementAction {
  const a: any = action || {};
  return {
    id: a.id,
    improvementActionId: a.improvementActionId,
    actionId: a.actionId,
    inspectionId: a.inspectionId,
    sourceInspectionId: a.sourceInspectionId,
    checklistRecordId: a.checklistRecordId,
    itemId: a.itemId,
    checklistItemId: a.checklistItemId,
    sourceChecklistItemId: a.sourceChecklistItemId,
    questionId: a.questionId,
    sourceKey: a.sourceKey,
    sourceType: a.sourceType,
    monthlySourceMonth: a.monthlySourceMonth,
    monthlySourceGrade: a.monthlySourceGrade,
    monthlySourceHash: a.monthlySourceHash,
    monthlySourceCell: a.monthlySourceCell,
    workplaceId: a.workplaceId,
    canonicalWorkplaceId: a.canonicalWorkplaceId,
    siteId: a.siteId,
    businessId: a.businessId,
    plantId: a.plantId,
    workplaceName: a.workplaceName,
    canonicalWorkplaceName: a.canonicalWorkplaceName,
    displayWorkplaceName: a.displayWorkplaceName,
    quarter: a.quarter,
    division: a.division,
    subDivision: a.subDivision,
    question: a.question,
    questionText: a.questionText,
    checklistQuestion: a.checklistQuestion,
    requirement: a.requirement,
    actionRequired: a.actionRequired,
    actionRequiredText: a.actionRequiredText,
    status: a.status,
    previousStatus: a.previousStatus,
    priority: a.priority,
    department: a.department,
    assignee: a.assignee,
    assigneeDepartment: a.assigneeDepartment,
    dueDate: a.dueDate,
    actionContent: a.actionContent,
    remarks: a.remarks,
    memo: a.memo,
    reviewComment: a.reviewComment,
    inspector: a.inspector,
    actionUser: a.actionUser,
    actionCompletedDate: a.actionCompletedDate,
    finalCompletedDate: a.finalCompletedDate,
    completedAt: a.completedAt,
    reviewedAt: a.reviewedAt,
    approvedAt: a.approvedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    createdBy: a.createdBy,
    updatedBy: a.updatedBy,
    isDeleted: a.isDeleted,
    isActive: a.isActive,
    deletedAt: a.deletedAt,
    deletedBy: a.deletedBy,
    deleteReason: a.deleteReason,
    deleteType: a.deleteType,
    restoredAt: a.restoredAt,
    restoredBy: a.restoredBy,
    restoreReason: a.restoreReason
  } as ImprovementAction;
}

/**
 * 로컬 브라우저 저장소(LocalStorage)에 해당 스코프 전용 개선조치 목록과 메타데이터를 격리 저장합니다.
 * - 글로벌 레거시 키(`safety_guardians_improvement_actions`)에는 절대 쓰지 않습니다.
 *
 * @param {ImprovementAction[]} actions - 저장할 개선조치 목록
 * @param {string} [userScope] - 저장할 대상 스코프 (`'admin_all'` 또는 `'workplace_Wxx'`)
 * @param {{ fetchedAt?: number; source?: 'firestore' | 'local_edit' }} [options] - 메타데이터 저장 옵션
 */
export function saveActions(
  actions: ImprovementAction[],
  userScope?: string,
  options?: { fetchedAt?: number; source?: 'firestore' | 'local_edit' }
): void {
  logFunctionCall('improvementSync.saveActions', { actionCount: actions.length, userScope });
  if (typeof localStorage === 'undefined') {
    return;
  }

  migrateLegacyImprovementActionCachesOnce();

  const normalizedScope = normalizeUserScope(userScope);
  if (normalizedScope === 'workplace_unassigned') {
    console.warn('[SAVE_ACTIONS_SKIPPED_UNASSIGNED_SCOPE]', { count: actions.length });
    return;
  }

  const normalized = actions.map(action => normalizeActionStatus(action));
  const scopedActions = filterActionsForScope(normalized, normalizedScope);
  const deduplicated = deduplicateImprovementActions(scopedActions);
  const fetchedAt = options?.fetchedAt ?? getLastFetchedTimestamp(normalizedScope);
  const source = options?.source ?? 'local_edit';

  // 중요: 브라우저 LocalStorage 저장 성공 여부와 무관하게 현재 세션 메모리에는 전체 원본을 먼저 보존합니다.
  // 따라서 quota 초과가 발생해도 UI가 0건으로 떨어지지 않습니다.
  memoryCacheMap.set(normalizedScope, {
    scope: normalizedScope,
    data: deduplicated,
    remoteFetchedAt: fetchedAt,
    source
  });

  const key = getScopedStorageKey(normalizedScope);

  const writePayload = (payload: ScopedImprovementActionsPayload): void => {
    localStorage.setItem(key, JSON.stringify(payload));
  };

  // 1차: 사진 base64/blob만 제거한 경량 캐시 저장
  try {
    const compactActions = deduplicated.map(compactActionForLocalCache);
    writePayload({
      scope: normalizedScope,
      fetchedAt,
      count: compactActions.length,
      source,
      version: SCOPED_PAYLOAD_VERSION,
      partial: false,
      actions: compactActions
    });
    return;
  } catch (e: any) {
    console.warn('[IMPROVEMENT_CACHE_COMPACT_WRITE_FAILED]', {
      scope: normalizedScope,
      count: deduplicated.length,
      name: e?.name,
      message: e?.message
    });
  }

  // 2차: 저장공간이 매우 부족하면 목록/필터용 최소 캐시만 저장합니다.
  // partial=true이므로 다음 진입 시 TTL을 신뢰하지 않고 Firestore 원본을 자동 재조회합니다.
  try {
    const minimalActions = deduplicated.map(createMinimalActionCacheRecord);
    writePayload({
      scope: normalizedScope,
      fetchedAt: 0,
      count: minimalActions.length,
      source,
      version: SCOPED_PAYLOAD_VERSION,
      partial: true,
      actions: minimalActions
    });
    try {
      localStorage.removeItem(getScopedLastFetchedKey(normalizedScope));
    } catch {
      // ignore
    }
    console.warn('[IMPROVEMENT_CACHE_MINIMAL_FALLBACK_SAVED]', {
      scope: normalizedScope,
      count: minimalActions.length
    });
  } catch (e: any) {
    // 최종적으로 LocalStorage 저장이 불가능해도 메모리 캐시는 이미 전체 원본으로 유지되어 현재 화면은 정상 동작합니다.
    console.error('[IMPROVEMENT_CACHE_STORAGE_EXHAUSTED_MEMORY_ONLY]', {
      scope: normalizedScope,
      count: deduplicated.length,
      name: e?.name,
      message: e?.message
    });
    try {
      localStorage.removeItem(key);
      localStorage.removeItem(getScopedLastFetchedKey(normalizedScope));
    } catch {
      // ignore
    }
  }
}

/**
 * 개선조치의 영속 워크플로 상태(status)를 안전하게 정규화합니다.
 * - [중요 방어 원칙] dueDate가 지났다는 이유로 persisted status 자체를 '기한초과'로 변형하지 않습니다.
 *   ('기한초과'/'기한경과'는 화면 및 통계 렌더링 시점의 파생 상태로만 계산합니다.)
 * - '검토중', '조치중', '반려', '접수' 및 기존 DB의 raw '기한초과' 상태값을 임의로 덮어쓰지 않고 보존합니다.
 * - 레거시 완료 계열 문자열('최종완료', '조치완료', '완료', 'completed', 'done', 'closed', 'approved', '결재완료')만 완료로 인식합니다.
 * - actionCompletedDate / completionPhotos / actionContent 존재만으로 '최종완료'로 자동 승격하지 않습니다.
 *
 * @param {ImprovementAction} action - 정규화 대상 원본 개선조치 엔티티
 * @returns {ImprovementAction} 워크플로 상태가 안전하게 보존된 개선조치 엔티티
 */
export function normalizeActionStatus(action: ImprovementAction): ImprovementAction {
  logFunctionCall('improvementSync.normalizeActionStatus', { actionId: action?.id, status: action?.status });
  if (!action) return action;

  const rawStatus = String(action.status ?? '').trim();
  const sLower = rawStatus.toLowerCase();

  let nextStatus: ImprovementStatus;
  if (rawStatus === '조치완료') {
    nextStatus = '조치완료';
  } else if (isCompletedActionStatus(rawStatus)) {
    nextStatus = '최종완료';
  } else if (rawStatus === '검토중' || sLower === 'reviewing' || sLower === 'review') {
    nextStatus = '검토중';
  } else if (rawStatus === '반려' || rawStatus === '보완' || sLower === 'returned' || sLower === 'rejected') {
    nextStatus = '반려';
  } else if (rawStatus === '조치중' || sLower === 'in_progress' || sLower === 'progress' || rawStatus === '진행중') {
    nextStatus = '조치중';
  } else if (rawStatus === '기한초과' || sLower === 'overdue') {
    nextStatus = '기한초과';
  } else if (rawStatus === '접수' || sLower === 'received' || sLower === 'open' || sLower === 'pending') {
    nextStatus = '접수';
  } else {
    nextStatus = action.status || '접수';
  }

  if (nextStatus === action.status) {
    return action;
  }

  return {
    ...action,
    status: nextStatus
  };
}

/**
 * 원격 Cloud Firestore 데이터베이스로부터 사용자 스코프에 부합하는 개선조치를 당겨온 후,
 * 스코프 전용 메모리/로컬 캐시를 안전하게 동기화합니다.
 * - 글로벌 싱글톤 캐시/프라미스를 사용하지 않으며 스코프 간 완전 격리를 보장합니다.
 * - Firestore 조회 실패 시 빈 배열을 캐시에 쓰거나 `last_fetched`를 덮어쓰지 않고 기존 유효 캐시를 유지한 채 에러를 전파합니다.
 *
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {boolean} [forceRefresh=false] - 캐시를 무시하고 원격에서 강제 갱신할지 여부
 * @param {string} [userScope] - 사용자 스코프 (`'admin_all'` 또는 `'workplace_Wxx'`)
 * @returns {Promise<ImprovementAction[]>} 동기화 완료된 스코프 개선조치 목록
 */
export async function syncActionsFromRemote(
  db: Firestore,
  forceRefresh: boolean = false,
  userScope?: string
): Promise<ImprovementAction[]> {
  logFunctionCall('improvementSync.syncActionsFromRemote', { forceRefresh, userScope });

  migrateLegacyImprovementActionCachesOnce();

  const normalizedScope = normalizeUserScope(userScope);
  if (normalizedScope === 'workplace_unassigned') {
    return [];
  }

  const now = Date.now();
  const lastFetched = getLastFetchedTimestamp(normalizedScope);

  // (1) 스코프 전용 TTL 메모리 캐시 확인 (scope 메타 일치 필수)
  const scopedMem = memoryCacheMap.get(normalizedScope);
  if (
    !forceRefresh &&
    scopedMem &&
    scopedMem.scope === normalizedScope &&
    scopedMem.remoteFetchedAt > 0 &&
    (now - scopedMem.remoteFetchedAt < ACTIONS_TTL_MS)
  ) {
    trackCacheHit(IMPROVEMENT_ACTIONS_COLLECTION, scopedMem.data.length, `improvementSync.actionsCache.memory.${normalizedScope}`);
    logOptimizationStats({
      improvementActionsSource: 'memory',
      improvementActionsReads: 0,
      schedulesSource: 'local-only',
      scheduleReads: 0,
      userScope: normalizedScope,
      cacheAgeMs: now - scopedMem.remoteFetchedAt
    });
    return scopedMem.data;
  }

  // (2) 스코프 전용 Persistent LocalStorage TTL 캐시 확인 (scope/version 검증 및 F5 유지)
  if (!forceRefresh && lastFetched > 0 && (now - lastFetched < ACTIONS_TTL_MS)) {
    const payload = readScopedPayloadFromStorage(normalizedScope);
    if (payload && payload.scope === normalizedScope && payload.partial !== true) {
      const localData = getSavedActions(normalizedScope);
      memoryCacheMap.set(normalizedScope, {
        scope: normalizedScope,
        data: localData,
        remoteFetchedAt: lastFetched,
        source: payload.source
      });
      trackCacheHit(IMPROVEMENT_ACTIONS_COLLECTION, localData.length, `improvementSync.actionsCache.persistent.${normalizedScope}`);
      logOptimizationStats({
        improvementActionsSource: 'persistent',
        improvementActionsReads: 0,
        schedulesSource: 'local-only',
        scheduleReads: 0,
        userScope: normalizedScope,
        cacheAgeMs: now - lastFetched
      });
      return localData;
    }
  }

  // quota 플래그가 남아 있어도 캐시가 비었거나 사용자가 강제 새로고침을 요청한 경우에는
  // 실제 Firestore를 1회 시도하여 stale quota lock인지 검증합니다.
  // 캐시가 정상적으로 존재하는 일반 탐색에서는 기존 캐시를 유지해 불필요한 READ를 막습니다.
  const cachedFallback = getSavedActions(normalizedScope);
  const quotaWasLocked = isQuotaCurrentlyExceeded();
  if (quotaWasLocked && !forceRefresh && cachedFallback.length > 0) {
    const msg = 'Firestore 사용량 한도 상태로 인해 캐시된 개선조치 목록을 표시합니다.';
    lastSyncErrorByScope.set(normalizedScope, msg);
    console.warn('[IMPROVEMENT_SYNC_QUOTA_CACHE_FALLBACK]', {
      scope: normalizedScope,
      cachedCount: cachedFallback.length
    });
    return cachedFallback;
  }

  if (quotaWasLocked) {
    console.warn('[IMPROVEMENT_SYNC_QUOTA_RECOVERY_PROBE]', {
      scope: normalizedScope,
      forceRefresh,
      cachedCount: cachedFallback.length
    });
  }

  // (3) 스코프별 In-flight Promise 중복 호출 방지
  if (inFlightPromises.has(normalizedScope)) {
    trackDedupedRequest(IMPROVEMENT_ACTIONS_COLLECTION, `improvementSync.pendingActions.${normalizedScope}`);
    return inFlightPromises.get(normalizedScope)!;
  }

  const fetchPromise = (async () => {
    try {
      const colRef = collection(db, IMPROVEMENT_ACTIONS_COLLECTION);
      // mixed workplaceId format('W18' / '18' / 18 / name-only legacy) 누락 방지를 위해
      // 원격 컬렉션을 조회한 뒤 canonical workplace ID 기준으로 정확히 스코프 필터링합니다.
      const snap = await runWithTimeout(getDocs(colRef), 8000);
      trackFirestoreRead(IMPROVEMENT_ACTIONS_COLLECTION, snap.size, 'improvementSync.syncActionsFromRemote');

      // quota 플래그가 켜진 상태에서도 실제 원격 READ가 성공했다면 해당 플래그는 stale 상태입니다.
      // 성공한 원격 응답을 근거로만 안전하게 잠금을 해제합니다.
      if (quotaWasLocked) {
        clearQuotaExceeded();
        console.info('[IMPROVEMENT_SYNC_QUOTA_LOCK_CLEARED_AFTER_SUCCESS]', { scope: normalizedScope });
      }

      const remoteList: ImprovementAction[] = [];
      snap.forEach((docSnap: any) => {
        const data = docSnap.data() as ImprovementAction;
        remoteList.push({
          ...data,
          id: data?.id || docSnap.id
        });
      });

      const auditResult = auditRawImprovementActions(remoteList);
      console.log('[IMPROVEMENT_ACTIONS_FIRESTORE_AUDIT]', {
        scope: normalizedScope,
        ...auditResult
      });

      // 1. 로컬 inspections & inspection_schedules 맵 구축 (0-Read 사업장 명칭 정합성 보완)
      const inspectionMap = new Map<string, any>();
      try {
        const localStored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
        if (localStored) {
          const list = JSON.parse(localStored);
          if (Array.isArray(list) && list.length > 0) {
            list.forEach((raw: any) => {
              const normalized = { ...raw, id: raw.id };
              if (raw.id) inspectionMap.set(raw.id, normalized);
            });
            trackCacheHit('inspections', list.length, 'improvementSync.localStorageInspections');
          }
        }
      } catch (e) {
        console.warn('[SYNC_LOCAL_INSPECTIONS_WARN]', e);
      }

      const scheduleMap = new Map<string, any>();
      try {
        const cachedSchedules = getLocalInspectionSchedulesOnly();
        cachedSchedules.forEach((raw: any) => {
          const normalized = {
            ...raw,
            id: raw.id
          };
          scheduleMap.set(raw.id, normalized);
        });
      } catch (schedErr) {
        console.warn('[SYNC_LOCAL_SCHEDULES_WARN] Failed to read local inspection_schedules:', schedErr);
      }

      const normalizedList = remoteList.map(a => normalizeActionStatus(a));
      const healedPhotoList = healContaminatedActionPhotoMetadata(normalizedList);
      const healedAllList = healActionWorkplaceData(healedPhotoList, inspectionMap, scheduleMap);

      // 스코프별 엄격 데이터 필터링 (admin_all = 전체, workplace_Wxx = 해당 사업장만)
      const scopedRemoteList = filterActionsForScope(healedAllList, normalizedScope);

      // SAFE MERGE (동일 스코프 캐시만 대상으로 병합)
      const localList = getSavedActions(normalizedScope);
      const localMap = new Map<string, ImprovementAction>();
      localList.forEach(a => localMap.set(a.id, a));

      const mergedList: ImprovementAction[] = [];

      scopedRemoteList.forEach(remote => {
        const local = localMap.get(remote.id);

        const sourceId = remote.sourceInspectionId || remote.inspectionId;
        const sourceInsp = sourceId ? inspectionMap.get(sourceId) : null;
        const canonical = sourceInsp ? resolveCanonicalInspectionWorkplace(sourceInsp, scheduleMap) : null;
        const canonicalName = resolveActionWorkplaceName(remote, inspectionMap, scheduleMap);
        const canonicalWpId = canonical?.workplaceId || (remote as any).workplaceId || (remote as any).siteId || '';
        const canonicalWpName = canonical?.workplaceName || canonicalName || remote.workplaceName;

        if (!local) {
          mergedList.push({
            ...remote,
            workplaceId: canonicalWpId,
            siteId: canonicalWpId,
            businessId: canonicalWpId,
            workplaceName: canonicalWpName,
            sourceInspectionId: sourceId || remote.inspectionId,
            inspectionId: remote.inspectionId || sourceId
          });
        } else {
          const remoteTime = remote.updatedAt ? new Date(remote.updatedAt).getTime() : 0;
          const localTime = local.updatedAt ? new Date(local.updatedAt).getTime() : 0;

          const isLocalNewer = localTime > remoteTime;
          const localStatusScore = getWorkflowStatusPriority(local.status);
          const remoteStatusScore = getWorkflowStatusPriority(remote.status);

          const isLocalWeakOrOverdue = localStatusScore <= 1;
          const isRemoteCompleted = isActionCompleted(remote);
          const isLocalCompleted = isActionCompleted(local);
          const isStaleReviewVsNewerReject =
            normalizeWorkflowStatusString(local.status) === '검토중' &&
            normalizeWorkflowStatusString(remote.status) === '반려' &&
            remoteTime > localTime;

          const protectRemote =
            (isRemoteCompleted && !isLocalCompleted) ||
            (isLocalWeakOrOverdue && remoteStatusScore > localStatusScore) ||
            isStaleReviewVsNewerReject;

          const isLocalStatusAdvanced = !protectRemote && localStatusScore > remoteStatusScore;
          const shouldKeepLocal =
            !protectRemote &&
            (isLocalStatusAdvanced || (isLocalNewer && localStatusScore >= remoteStatusScore));

          let mergedBase: ImprovementAction;
          if (shouldKeepLocal) {
            console.log(`[SAFE_MERGE_KEEP_LOCAL] Keeping local user edits over remote for: ${local.id}`);
            mergedBase = {
              ...remote,
              ...local,
              completionPhotos: dedupeActionPhotos([
                ...(Array.isArray(remote.completionPhotos) ? remote.completionPhotos : []),
                ...(Array.isArray(local.completionPhotos) ? local.completionPhotos : []),
              ])
            };
          } else {
            mergedBase = {
              ...local,
              ...remote,
              completionPhotos: dedupeActionPhotos([
                ...(Array.isArray(remote.completionPhotos) ? remote.completionPhotos : []),
                ...(Array.isArray(local.completionPhotos) ? local.completionPhotos : []),
              ])
            };
          }

          const finalMerged: ImprovementAction = {
            ...mergedBase,
            workplaceId: canonicalWpId,
            siteId: canonicalWpId,
            businessId: canonicalWpId,
            workplaceName: canonicalWpName,
            sourceInspectionId: sourceId || remote.inspectionId,
            inspectionId: remote.inspectionId || sourceId
          };

          mergedList.push(finalMerged);
          localMap.delete(remote.id);
        }
      });

      // 미동기화 오프라인 로컬 전용 레코드 보존 (해당 스코프 소속만 유지)
      const scopedRemainingLocal = filterActionsForScope(Array.from(localMap.values()), normalizedScope);
      scopedRemainingLocal.forEach(localOnlyAction => {
        console.log(`[SAFE_MERGE_OFFLINE_LOCAL] Preserving local-only offline action: ${localOnlyAction.id}`);
        mergedList.push(localOnlyAction);
      });

      // ★ 오직 Firestore 원본 실제 조회 성공 시에만 스코프 캐시 및 remoteFetchedAt 갱신
      const fetchSuccessTime = Date.now();
      setLastFetchedTimestamp(fetchSuccessTime, normalizedScope);
      saveActions(mergedList, normalizedScope, { fetchedAt: fetchSuccessTime, source: 'firestore' });
      lastSyncErrorByScope.delete(normalizedScope);

      logOptimizationStats({
        improvementActionsSource: 'firestore',
        improvementActionsReads: snap.size,
        schedulesSource: 'local-only',
        scheduleReads: 0,
        userScope: normalizedScope,
        cacheAgeMs: 0
      });

      logEvent('IMPROVEMENT_SYNC', `Successfully fetched and safe-merged ${mergedList.length} actions for scope [${normalizedScope}].`);
      // LocalStorage quota/직렬화 실패와 화면 렌더링을 분리합니다.
      // 원격 조회에 성공한 현재 세션에서는 Firestore 병합 결과를 직접 반환해야 UI가 0건으로 떨어지지 않습니다.
      return mergedList;
    } catch (error: any) {
      if (isQuotaExceededError(error)) {
        setQuotaExceeded('read', error);
        console.warn('Firestore quota limits exceeded during syncActionsFromRemote. Preserving existing local actions.');
      } else {
        console.error('Failed to sync actions from remote Firestore:', error);
      }

      const errorMsg = '클라우드 개선조치 데이터를 불러오지 못했습니다. 기존 데이터는 유지됩니다.';
      lastSyncErrorByScope.set(normalizedScope, errorMsg);
      const wrappedError: any = new Error(errorMsg);
      wrappedError.cause = error;
      wrappedError.code = error?.code;
      wrappedError.fallbackActions = getSavedActions(normalizedScope);
      // 기존 valid cache 및 last_fetched는 절대 덮어쓰지 않음!
      throw wrappedError;
    } finally {
      inFlightPromises.delete(normalizedScope);
    }
  })();

  inFlightPromises.set(normalizedScope, fetchPromise);
  return fetchPromise;
}

/**
 * 단건 저장/삭제/복원 시 기존에 존재하는 스코프 캐시들만 안전하게 갱신합니다.
 * - 부분 데이터로 새로운 `admin_all` 캐시를 생성하지 않습니다.
 */
function updateExistingScopedCachesAfterMutation(
  mutatedAction: ImprovementAction,
  mode: 'upsert' | 'remove',
  callerScope?: string
): void {
  const scopesToCheck = new Set<string>();
  if (callerScope) {
    const normCaller = normalizeUserScope(callerScope);
    if (normCaller !== 'workplace_unassigned') {
      scopesToCheck.add(normCaller);
    }
  }
  const wpId = getCanonicalWorkplaceId(mutatedAction);
  if (wpId && /^\d+$/.test(wpId)) {
    scopesToCheck.add(`workplace_W${wpId.padStart(2, '0')}`);
  }
  scopesToCheck.add(ADMIN_ALL_SCOPE);

  for (const scope of scopesToCheck) {
    const existingPayload = readScopedPayloadFromStorage(scope);
    const hasMemory = memoryCacheMap.has(scope);
    // 아직 admin_all 캐시가 생성되지 않은 상태에서 사업장/점검 단건 저장이 1건짜리 admin_all 캐시를 만들지 않도록 방어
    if (!existingPayload && !hasMemory) {
      continue;
    }

    const currentList = existingPayload ? getSavedActions(scope) : (memoryCacheMap.get(scope)?.data || []);
    let nextList: ImprovementAction[];
    if (mode === 'remove') {
      nextList = currentList.filter(a => a.id !== mutatedAction.id);
    } else {
      const idx = currentList.findIndex(a => a.id === mutatedAction.id);
      if (idx > -1) {
        nextList = currentList.map((a, i) => (i === idx ? mutatedAction : a));
      } else {
        nextList = [...currentList, mutatedAction];
      }
    }

    const preservedFetchedAt = existingPayload?.fetchedAt ?? getLastFetchedTimestamp(scope);
    saveActions(nextList, scope, {
      fetchedAt: preservedFetchedAt,
      source: 'local_edit'
    });
  }
}

/**
 * 단일 개선조치 레코드를 원격 Cloud Firestore 및 해당 스코프 로컬 캐시에 병행 영속화합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {ImprovementAction} action - 저장 대상 개선조치 데이터 객체
 * @param {string} [userScope] - 호출자 스코프 (선택사항)
 * @returns {Promise<void>}
 */
// Only call after a server-confirmed create; never modify existing remote workflow states.
export function cacheConfirmedMonthlyImprovement(action: ImprovementAction, userScope?: string): void {
  try { updateExistingScopedCachesAfterMutation(action, 'upsert', userScope); }
  catch (error) { console.warn('Monthly improvement cache refresh failed', error); }
}

// Workflow transitions must never be reported as complete until Firestore acknowledges them.
export function cleanWorkflowValue(value: any): any {
  if (Array.isArray(value)) return value.filter(v => v !== undefined).map(cleanWorkflowValue);
  if (value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.fromEntries(Object.entries(value).filter(([,v]) => v !== undefined).map(([k,v]) => [k,cleanWorkflowValue(v)]));
  }
  return value;
}

function workflowValuesEqual(a:any,b:any):boolean {
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
  if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>workflowValuesEqual(v,b[i]));
  if(typeof a.isEqual==='function')return a.isEqual(b);
  if(a instanceof Date)return b instanceof Date&&a.getTime()===b.getTime();
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&workflowValuesEqual(a[k],b[k]));
}

export function describeImprovementWorkflowError(error: any): string {
  const code = String(error?.code || '').replace(/^firestore\//,'');
  const message = String(error?.message || error || '알 수 없는 오류');
  if (code === 'permission-denied') return 'Firebase 접근 권한이 없습니다. Google 로그인 및 계정 권한을 확인해 주세요. (permission-denied)';
  if (code === 'unauthenticated') return '로그인 인증이 만료되었습니다. 다시 로그인해 주세요.';
  if (code === 'resource-exhausted' || isQuotaExceededError(error)) return 'Firebase 저장 할당량을 초과했습니다. 서버 저장은 확인되지 않았습니다.';
  if (code === 'unavailable' || code === 'deadline-exceeded' || /timeout/i.test(message)) return '서버 응답 지연 또는 연결 오류입니다. 저장 결과가 불확실하므로 서버 상태를 확인한 후 다시 시도해 주세요.';
  return message + (code ? ' ('+code+')' : '');
}

export async function fetchImprovementWorkflowOriginal(db:Firestore,id:string,userScope?:string):Promise<ImprovementAction> {
  const uid=auth.currentUser?.uid;
  if(!uid || !id) throw new Error('로그인 또는 개선조치 정보를 확인해 주세요.');
  const snap=await runWithTimeout(getDocFromServer(doc(db,IMPROVEMENT_ACTIONS_COLLECTION,id)),10000);
  if(auth.currentUser?.uid!==uid || !snap.exists()) throw new Error('서버 원본을 확인할 수 없습니다.');
  const live={...snap.data(),id:snap.id} as ImprovementAction;
  try {updateExistingScopedCachesAfterMutation(live,'upsert',userScope);} catch(e){console.warn('Original cache refresh failed',e);}
  return live;
}

export async function saveImprovementWorkflowToServer(
  db: Firestore, previous: ImprovementAction, next: ImprovementAction,
  userScope?: string
): Promise<ImprovementAction> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Google 로그인 인증을 확인해 주세요.');
  if (!previous.id || previous.id !== next.id) throw new Error('개선조치 식별 정보가 일치하지 않습니다.');
  const ref = doc(db, IMPROVEMENT_ACTIONS_COLLECTION, next.id);
  const status = next.status;
  if (!['검토중','최종완료','반려'].includes(status)) throw new Error('지원하지 않는 결재 상태입니다.');
  const patch: any = {status, updatedAt:next.updatedAt, updatedBy:next.updatedBy};
  if (status === '검토중') {
    if (!next.actionContent?.trim()) throw new Error('조치내용을 입력해 주세요.');
    const photos = next.completionPhotos || [];
    patch.completionPhotos = photos.map((p:any) => {
      if (typeof p === 'string') return p;
      const {blob,file,rawImage,canvasData,...metadata} = p;
      // Keep inline legacy evidence if no remote source is available. Never discard the only copy.
      if (metadata.driveFileId || metadata.proxyUrl || metadata.remoteUrl || metadata.downloadURL) {
        delete metadata.dataUrl; delete metadata.imageData; delete metadata.base64; delete metadata.base64Image;
      }
      return metadata;
    });
    Object.assign(patch,{actionContent:next.actionContent,actionCompletedDate:next.actionCompletedDate,actionUser:next.actionUser});
    // Do not erase legacy alias evidence which may not be visible in the current form.
  } else {
    Object.assign(patch,{reviewer:next.reviewer,reviewComment:next.reviewComment});
    if (status === '최종완료') patch.finalCompletedDate=next.finalCompletedDate;
  }
  const clean=cleanWorkflowValue(patch);
  let saved: ImprovementAction;
  try {
    saved=await runWithTimeout(runTransaction(db,async tx=>{
      const snap=await tx.get(ref);
      if(auth.currentUser?.uid!==uid) throw new Error('로그인 계정이 변경되었습니다.');
      if(!snap.exists()) throw new Error('서버에 원본 개선조치가 없습니다. 서버 동기화 후 확인해 주세요.');
      const live={...snap.data(),id:snap.id} as ImprovementAction;
      if(live.isDeleted || live.deletedAt) throw new Error('삭제된 개선조치입니다.');
      if (isActionCompleted(live) && !(normalizeActionStatus(live).status === '조치완료' && status !== '검토중')) throw new Error('이미 완료된 개선조치입니다. 서버 상태를 확인해 주세요.');
      if (normalizeActionStatus(live).status!==normalizeActionStatus(previous).status || String(live.updatedAt||'')!==String(previous.updatedAt||'')) {
        throw new Error('서버 개선조치가 변경되었습니다. 작성 내용을 복사해 보존한 후 새로고침하여 확인해 주세요.');
      }
      if (status !== '검토중' && !['검토중','조치완료'].includes(normalizeActionStatus(live).status)) throw new Error('먼저 조치 완료 상신을 진행한 후 승인 또는 반려해 주세요.');
      tx.update(ref,clean);
      return {...live,...clean,id:snap.id};
    }),15000);
  } catch(error:any) {
    // A timed-out write can still commit; only report success after a matching server read.
    if (auth.currentUser?.uid===uid && /timeout/i.test(String(error?.message||''))) {
      try {
        const check=await runWithTimeout(getDocFromServer(ref),8000);
        const live=check.data();
        if (check.exists() && live?.status===clean.status && live?.updatedAt===clean.updatedAt && live?.updatedBy===clean.updatedBy && Object.keys(clean).every(key=>workflowValuesEqual(live?.[key],clean[key]))) {
          saved={...live,id:check.id} as ImprovementAction;
        } else throw error;
      } catch {throw error;}
    } else { if(isQuotaExceededError(error)) setQuotaExceeded('write',error); throw error; }
  }
  if(auth.currentUser?.uid!==uid) throw new Error('로그인 계정이 변경되었습니다. 서버 상태를 다시 확인해 주세요.');
  try {updateExistingScopedCachesAfterMutation(saved,'upsert',userScope);} catch(e){console.warn('Confirmed workflow cache refresh failed',e);}
  trackFirestoreWrite(IMPROVEMENT_ACTIONS_COLLECTION,1,'improvementSync.saveImprovementWorkflowToServer');
  return saved;
}

export async function saveActionToRemote(
  db: Firestore,
  action: ImprovementAction,
  userScope?: string
): Promise<void> {
  logFunctionCall('improvementSync.saveActionToRemote', { actionId: action.id, status: action.status, userScope });

  // 0. 저장 직전 엄격 유효성 검증 (오류 발견 시 로컬/원격 저장 차단 및 생략)
  const validationErrors = validateImprovementActionBeforeSave(action);
  if (validationErrors.length > 0) {
    console.warn(`[SAVE_ACTION_BLOCKED] Skipped saving invalid/empty improvement action ${action.id || 'unknown'}:`, validationErrors);
    return;
  }

  const normalizedAction = normalizeActionStatus(action);

  // 1. 기존에 활성화된 해당 스코프 캐시 안전 갱신 (글로벌 레거시 키 및 미생성 admin_all 캐시 오염 차단)
  updateExistingScopedCachesAfterMutation(normalizedAction, 'upsert', userScope);

  if (isQuotaCurrentlyExceeded()) {
    console.warn(`Firestore quota limit exceeded during saving action ${action.id}. Kept locally.`);
    return;
  }

  // 2. 원격 Firestore 기입 시도
  try {
    const docRef = doc(db, IMPROVEMENT_ACTIONS_COLLECTION, action.id);

    const { derivedOverdue: _ignoredOverdue, workflowStatus: _ignoredWorkflow, ...sanitizedAction } = normalizedAction as any;
    if (sanitizedAction.completionPhotos && Array.isArray(sanitizedAction.completionPhotos)) {
      sanitizedAction.completionPhotos = sanitizedAction.completionPhotos.map((p: any) => {
        if (typeof p === 'string') {
          if (p.startsWith('data:')) return null;
          return p;
        }
        const { dataUrl, imageData, base64, blob, file, rawImage, canvasData, base64Image, ...rest } = p;
        return rest;
      }).filter(Boolean);
    }

    sanitizedAction.afterPhotos = [];
    sanitizedAction.actionCompletionPhotos = [];
    sanitizedAction.resultPhotos = [];
    sanitizedAction.completedPhotos = [];
    sanitizedAction.evidenceAfterPhotos = [];
    sanitizedAction.actionPhotos = [];

    await runWithTimeout(setDoc(docRef, sanitizedAction, { merge: true }), 2000);
    trackFirestoreWrite(IMPROVEMENT_ACTIONS_COLLECTION, 1, 'improvementSync.saveActionToRemote');
    logEvent('IMPROVEMENT_SAVE', `Successfully uploaded action ${action.id} to Cloud Firestore.`);
  } catch (error: any) {
    if (isQuotaExceededError(error)) {
      setQuotaExceeded('write', error);
      console.warn(`Firestore quota limit exceeded during saving action ${action.id}. Kept locally.`);
    } else {
      console.error(`Failed to save action ${action.id} to remote Firestore:`, error);
      throw error;
    }
  }
}

/**
 * 단일 개선조치 레코드를 소프트 삭제 또는 영구 하드 삭제 처리합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {string} actionId - 삭제 대상 개선조치 고유 식별값
 * @param {string} deletedBy - 삭제 작업을 수행한 사용자 ID
 * @param {string} deleteReason - 삭제 처리 사유
 * @param {'soft' | 'hard'} deleteType - 삭제 유형 (소프트 삭제 또는 영구 하드 삭제)
 * @param {string} previousStatus - 삭제 전 상태
 * @param {string} [userScope] - 호출자 스코프 (선택사항)
 * @returns {Promise<void>}
 */
export async function deleteActionFromRemote(
  db: Firestore,
  actionId: string,
  deletedBy: string,
  deleteReason: string,
  deleteType: 'soft' | 'hard' = 'soft',
  previousStatus: string = '접수',
  userScope?: string
): Promise<void> {
  logFunctionCall('improvementSync.deleteActionFromRemote', { actionId, deleteType, userScope });

  const normalizedScope = userScope ? normalizeUserScope(userScope) : ADMIN_ALL_SCOPE;
  const targetFromScope = getSavedActions(normalizedScope).find(a => a.id === actionId);
  const targetFromAdmin = targetFromScope || getSavedActions(ADMIN_ALL_SCOPE).find(a => a.id === actionId);
  const baseTarget = targetFromAdmin || ({ id: actionId, status: previousStatus } as ImprovementAction);

  if (deleteType === 'hard') {
    updateExistingScopedCachesAfterMutation(baseTarget, 'remove', userScope);

    try {
      const docRef = doc(db, IMPROVEMENT_ACTIONS_COLLECTION, actionId);
      await runWithTimeout(deleteDoc(docRef), 2000);
      logEvent('IMPROVEMENT_HARD_DELETE', `Successfully deleted action ${actionId} from Cloud Firestore permanently.`);
    } catch (error) {
      if (isQuotaExceededError(error)) {
        console.warn(`Firestore quota limit exceeded during hard deleting action ${actionId}. Deleted locally.`);
      } else {
        console.error(`Failed to hard delete action ${actionId} from remote Firestore:`, error);
        throw error;
      }
    }
  } else {
    const softDeletedAction: ImprovementAction = {
      ...baseTarget,
      isDeleted: true,
      isActive: false,
      status: 'deleted' as any,
      deletedAt: new Date().toISOString(),
      deletedBy,
      deleteReason,
      deleteType: 'soft' as const,
      previousStatus: previousStatus as ImprovementStatus,
      updatedAt: new Date().toISOString(),
      updatedBy: deletedBy
    } as ImprovementAction;

    updateExistingScopedCachesAfterMutation(softDeletedAction, 'upsert', userScope);

    try {
      const docRef = doc(db, IMPROVEMENT_ACTIONS_COLLECTION, actionId);
      await runWithTimeout(setDoc(docRef, softDeletedAction, { merge: true }), 2000);
      logEvent('IMPROVEMENT_SOFT_DELETE', `Successfully soft-deleted action ${actionId} in Cloud Firestore.`);
    } catch (error) {
      if (isQuotaExceededError(error)) {
        console.warn(`Firestore quota limit exceeded during soft deleting action ${actionId}. Deleted locally.`);
      } else {
        console.error(`Failed to soft delete action ${actionId} from remote Firestore:`, error);
        throw error;
      }
    }
  }
}

/**
 * 소프트 삭제된 단일 개선조치 레코드를 원격 Cloud Firestore 및 로컬 캐시에서 복원 처리합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {string} actionId - 복원 대상 개선조치 고유 식별값
 * @param {string} restoredBy - 복원 작업을 수행한 사용자 ID
 * @param {string} restoreReason - 복원 처리 사유
 * @param {string} [userScope] - 호출자 스코프 (선택사항)
 * @returns {Promise<void>}
 */
export async function restoreActionFromRemote(
  db: Firestore,
  actionId: string,
  restoredBy: string,
  restoreReason: string,
  userScope?: string
): Promise<void> {
  logFunctionCall('improvementSync.restoreActionFromRemote', { actionId, userScope });

  const normalizedScope = userScope ? normalizeUserScope(userScope) : ADMIN_ALL_SCOPE;
  const targetFromScope = getSavedActions(normalizedScope).find(a => a.id === actionId);
  const baseTarget = targetFromScope || getSavedActions(ADMIN_ALL_SCOPE).find(a => a.id === actionId);

  const restoredAction: ImprovementAction = {
    ...(baseTarget || ({ id: actionId } as ImprovementAction)),
    isDeleted: false,
    isActive: true,
    deletedAt: null as any,
    deletedBy: null as any,
    deleteReason: null as any,
    deleteType: null as any,
    restoredAt: new Date().toISOString(),
    restoredBy,
    restoreReason,
    status: baseTarget?.previousStatus || '접수',
    updatedAt: new Date().toISOString(),
    updatedBy: restoredBy
  } as ImprovementAction;

  if (baseTarget) {
    updateExistingScopedCachesAfterMutation(restoredAction, 'upsert', userScope);
  }

  try {
    const docRef = doc(db, IMPROVEMENT_ACTIONS_COLLECTION, actionId);
    await runWithTimeout(setDoc(docRef, restoredAction, { merge: true }), 2000);
    logEvent('IMPROVEMENT_RESTORE', `Successfully restored action ${actionId} in Cloud Firestore.`);
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn(`Firestore quota limit exceeded during restoring action ${actionId}. Restored locally.`);
    } else {
      console.error(`Failed to restore action ${actionId} from remote Firestore:`, error);
      throw error;
    }
  }
}

/**
 * 자동 orphan cleanup을 수행해도 되는 완전한 점검 원본인지 판정합니다.
 * 경량 summary, 일부 문항만 로드된 record, items가 비어 있는 record에서는 기존 개선조치를
 * '요구사항 해제'로 오판하여 삭제할 수 있으므로 cleanup을 절대 허용하지 않습니다.
 */
function canSafelyRunOrphanCleanup(inspection: any): boolean {
  if (!inspection) return false;
  if (
    inspection.isLightweight === true ||
    inspection.__isLightweight === true ||
    inspection.__isSummary === true ||
    inspection.hasFullData === false
  ) {
    return false;
  }

  const items = Array.isArray(inspection.items) ? inspection.items : [];
  if (items.length === 0) return false;

  const declaredCounts = [
    Number(inspection.totalCount || 0),
    Array.isArray(inspection.checklistSnapshot) ? inspection.checklistSnapshot.length : 0,
    Array.isArray(inspection.questionSnapshot) ? inspection.questionSnapshot.length : 0,
    inspection.answers && typeof inspection.answers === 'object' ? Object.keys(inspection.answers).length : 0
  ].filter(n => Number.isFinite(n) && n > 0);

  const expectedCount = declaredCounts.length > 0 ? Math.max(...declaredCounts) : 0;
  if (expectedCount > 0 && items.length < expectedCount) {
    return false;
  }

  return true;
}

/**
 * @function syncImprovementActionsFromInspection
 * @description 점검기록 저장 완료 혹은 수정완료 후 호출되며, 해당 점검에 종속된 모든 개선요구 문항을
 *              'improvement_actions' 컬렉션 및 로컬 저장소에 upsert(저장/갱신) 처리합니다.
 *              또한, 기존에 개선조치가 존재했다가 수정으로 인해 개선요구사항이 삭제된 경우,
 *              진행상태에 따라 자동 삭제(isDeleted: true) 또는 표시 상태 전환 처리를 수행합니다.
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {any} inspection - 점검기록 객체
 * @param {string} currentUserId - 작업을 수행 중인 사용자 로그인 아이디
 * @returns {Promise<number>} 신규 생성된 개선조치 건수
 */
export interface SyncInspectionActionsOptions {
  /** 테스트 또는 선조회 결과 주입용 원격 개선조치 목록 (주입 시 Firestore 쿼리를 대체하거나 보완) */
  remoteActionsForInspection?: ImprovementAction[];
  /** 원격 Firestore 조회 생략 여부 (기본값 false) */
  skipRemoteLookup?: boolean;
  /**
   * true이면 이미 존재하는 개선조치는 수정/삭제하지 않고 누락 문서 생성만 수행합니다.
   * 과거 점검 누락분 안전 백필(backfill)에서 사용합니다.
   */
  createMissingOnly?: boolean;
}

/**
 * 해당 점검(inspectionId)과 연관된 기존 개선조치 문서를 Firestore 및 로컬 캐시에서 모두 조회하여 병합합니다.
 * localStorage가 비어 있는 새 PC/브라우저 환경에서도 기존 완료/진행중 문서를 정확히 식별해 중복 생성/덮어쓰기를 차단합니다.
 *
 * @param {Firestore} db - Firestore 데이터베이스 인스턴스
 * @param {string} inspectionId - 조회 대상 점검 기록 ID
 * @param {string[]} candidateActionIds - 문항별 표준 actionId 목록 (`IMP_${inspectionId}_${itemId}`)
 * @param {SyncInspectionActionsOptions} [options] - 조회 옵션
 * @returns {Promise<{ actions: ImprovementAction[]; remoteLookupSucceeded: boolean }>} 병합된 기존 조치 목록과 원격 조회 성공 여부
 */
export async function fetchExistingActionsForInspection(
  db: Firestore,
  inspectionId: string,
  candidateActionIds: string[] = [],
  options?: SyncInspectionActionsOptions
): Promise<{ actions: ImprovementAction[]; remoteLookupSucceeded: boolean }> {
  logFunctionCall('improvementSync.fetchExistingActionsForInspection', {
    inspectionId,
    candidateCount: candidateActionIds.length
  });

  const candidateLocalActions: ImprovementAction[] = [];
  const seenLocalIds = new Set<string>();
  const cacheSnapshot = inspectLocalImprovementActionCaches();
  const scopesToRead = [
    ADMIN_ALL_SCOPE,
    ...cacheSnapshot.workplaceCaches.map(c => c.scope)
  ];
  for (const s of scopesToRead) {
    const scopedList = getSavedActions(s);
    for (const a of scopedList) {
      if (!a || !a.id || seenLocalIds.has(a.id)) continue;
      const aInsp = a?.inspectionId || a?.sourceInspectionId || (a as any)?.checklistRecordId;
      if (aInsp === inspectionId || candidateActionIds.includes(a.id)) {
        seenLocalIds.add(a.id);
        candidateLocalActions.push(a);
      }
    }
  }
  const localActions = candidateLocalActions;

  const remoteActions: ImprovementAction[] = [];
  let remoteLookupSucceeded = false;

  if (options?.remoteActionsForInspection) {
    remoteActions.push(...options.remoteActionsForInspection);
    remoteLookupSucceeded = true;
  } else if (!options?.skipRemoteLookup && db && !isQuotaCurrentlyExceeded()) {
    try {
      const colRef = collection(db, IMPROVEMENT_ACTIONS_COLLECTION);
      const [snapByInsp, snapBySource] = await Promise.all([
        runWithTimeout(getDocs(query(colRef, where('inspectionId', '==', inspectionId))), 5000),
        runWithTimeout(getDocs(query(colRef, where('sourceInspectionId', '==', inspectionId))), 5000)
      ]);

      const seenDocIds = new Set<string>();
      const pushSnap = (snap: any) => {
        if (!snap || typeof snap.forEach !== 'function') return;
        snap.forEach((docSnap: any) => {
          const data = typeof docSnap.data === 'function' ? docSnap.data() : docSnap;
          const docId = docSnap.id || data?.id;
          if (!docId || seenDocIds.has(docId)) return;
          seenDocIds.add(docId);
          remoteActions.push({ ...(data as ImprovementAction), id: data?.id || docId });
        });
      };

      pushSnap(snapByInsp);
      pushSnap(snapBySource);
      trackFirestoreRead(IMPROVEMENT_ACTIONS_COLLECTION, seenDocIds.size || 1, 'improvementSync.fetchExistingActionsForInspection.query');

      // 결정적 문서 ID 직접 조회 Fallback (inspectionId 필드가 누락된 레거시 문서 대응)
      const missingDirectIds = candidateActionIds.filter(id => id && !seenDocIds.has(id));
      for (const directId of missingDirectIds) {
        try {
          const directSnap = await runWithTimeout(getDoc(doc(db, IMPROVEMENT_ACTIONS_COLLECTION, directId)), 3000);
          trackFirestoreRead(IMPROVEMENT_ACTIONS_COLLECTION, 1, 'improvementSync.fetchExistingActionsForInspection.getDoc');
          if (directSnap && directSnap.exists()) {
            const data = directSnap.data() as ImprovementAction;
            seenDocIds.add(directId);
            remoteActions.push({ ...data, id: data?.id || directId });
          }
        } catch (directErr) {
          console.warn('[IMPROVEMENT_DIRECT_GETDOC_WARN]', directId, directErr);
        }
      }

      remoteLookupSucceeded = true;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setQuotaExceeded('read', err);
      }
      console.warn('[IMPROVEMENT_REMOTE_LOOKUP_WARN] Falling back to local actions:', err);
      remoteLookupSucceeded = false;
    }
  }

  // ID 기준으로 로컬 + 원격 병합 (완료/진행 우선 보호)
  const mergedById = new Map<string, ImprovementAction>();
  const upsertBetter = (candidate: ImprovementAction) => {
    if (!candidate || !candidate.id) return;
    const prev = mergedById.get(candidate.id);
    if (!prev) {
      mergedById.set(candidate.id, candidate);
      return;
    }
    const prevPrio = getWorkflowStatusPriority(prev.status);
    const candPrio = getWorkflowStatusPriority(candidate.status);
    if (candPrio > prevPrio) {
      mergedById.set(candidate.id, candidate);
      return;
    }
    if (candPrio < prevPrio) return;
    const prevTime = new Date(prev.updatedAt ?? prev.createdAt ?? 0).getTime() || 0;
    const candTime = new Date(candidate.updatedAt ?? candidate.createdAt ?? 0).getTime() || 0;
    if (candTime >= prevTime) {
      mergedById.set(candidate.id, candidate);
    }
  };

  localActions.forEach(upsertBetter);
  remoteActions.forEach(upsertBetter);

  return {
    actions: [...mergedById.values()],
    remoteLookupSucceeded
  };
}

/**
 * 개선조치 엔티티에 진행 또는 완료 증적이 존재하는지 판별합니다.
 *
 * @param {ImprovementAction} action - 검증 대상 개선조치 객체
 * @returns {boolean} 진행/완료 상태 또는 이행 증적 보유 여부
 */
function hasProgressOrCompletionEvidence(action: ImprovementAction): boolean {
  if (!action) return false;
  if (isActionCompleted(action)) return true;

  const normStatus = normalizeWorkflowStatusString(action.status);
  if (normStatus === '조치중' || normStatus === '검토중' || normStatus === '반려' || normStatus === '기한초과') {
    return true;
  }

  return Boolean(
    (action.assignee && action.assignee.trim()) ||
    (action.actionContent && action.actionContent.trim()) ||
    action.actionCompletedDate ||
    action.finalCompletedDate ||
    action.completedAt ||
    action.closedAt ||
    (action as any).approvedAt ||
    (Array.isArray(action.completionPhotos) && action.completionPhotos.length > 0) ||
    (Array.isArray(action.actionPhotos) && action.actionPhotos.length > 0)
  );
}

/**
 * @function syncImprovementActionsFromInspection
 * @description 점검기록 저장 완료 혹은 수정완료 후 호출되며, 해당 점검에 종속된 모든 개선요구 문항을
 *              'improvement_actions' 컬렉션 및 로컬 저장소에 안전하게 동기화합니다.
 *              - localStorage뿐만 아니라 Firestore 원격 기존 문서를 먼저 조회해 중복 생성 및 '접수' 덮어쓰기를 원천 차단합니다.
 *              - 이미 완료/조치중/검토중/반려/소프트삭제 상태인 문서는 절대 '접수'로 되돌리거나 자동 삭제(status: 'deleted')하지 않습니다.
 *
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {any} inspection - 점검기록 객체
 * @param {string} currentUserId - 작업을 수행 중인 사용자 로그인 아이디
 * @param {SyncInspectionActionsOptions} [options] - 원격 조회 테스트/제어 옵션
 * @returns {Promise<number>} 신규 생성된 개선조치 건수
 */
export async function syncImprovementActionsFromInspection(
  db: Firestore,
  inspection: any,
  currentUserId: string,
  options?: SyncInspectionActionsOptions
): Promise<number> {
  logFunctionCall('improvementSync.syncImprovementActionsFromInspection', { inspectionId: inspection?.id });

  if (!inspection || !inspection.id) return 0;

  // 실제 유효한 개선요구사항이 있는 문항들만 추출
  const actionRequiredItems = extractActionRequiredItems(inspection).filter(item => hasActionRequired(item));
  const candidateIds = actionRequiredItems.map(item => `IMP_${inspection.id}_${item.itemId}`);

  // 1. Firestore + localStorage 통합 조회 (새 PC / 캐시 초기화 상태에서도 기존 완료/진행 문서 정확 탐지)
  const { actions: existingActions, remoteLookupSucceeded } = await fetchExistingActionsForInspection(
    db,
    inspection.id,
    candidateIds,
    options
  );

  // 원격 기존 문서를 확인하지 못한 상태에서는 신규 생성/자동삭제를 수행하지 않습니다.
  // 캐시 초기화, quota, Auth 오류 시 기존 완료 건을 찾지 못해 '접수' 중복을 만드는 사고를 차단합니다.
  if (!remoteLookupSucceeded && !options?.skipRemoteLookup && !options?.remoteActionsForInspection) {
    console.warn('[IMPROVEMENT_SYNC_ABORTED_REMOTE_LOOKUP_UNAVAILABLE]', {
      inspectionId: inspection.id,
      localCandidateCount: existingActions.length,
      actionRequiredCount: actionRequiredItems.length
    });
    return 0;
  }

  let newlyCreatedCount = 0;
  const activeIdsInThisInspection = new Set<string>();
  const activeItemIdsInThisInspection = new Set<string>();

  for (const item of actionRequiredItems) {
    const actionId = `IMP_${inspection.id}_${item.itemId}`;
    const itemIdCandidates = [
      item.itemId,
      item.id,
      item.checklistItemId,
      item.sourceChecklistItemId,
      item.questionId
    ].filter(Boolean).map(v => String(v).trim());

    activeIdsInThisInspection.add(actionId);
    itemIdCandidates.forEach(cid => activeItemIdsInThisInspection.add(cid));

    // 매칭 우선순위:
    // (1) 정확 ID (`IMP_${inspectionId}_${itemId}`) 또는 `sourceKey` 일치
    // (2) `(inspectionId | sourceInspectionId | checklistRecordId)` + `(itemId | checklistItemId | sourceChecklistItemId | questionId)` Fallback 매칭
    const existingAction = existingActions.find(a => {
      if (!a) return false;
      if (a.id === actionId || a.sourceKey === `${inspection.id}_${item.itemId}`) {
        return true;
      }
      const aInspId = String(a.inspectionId || a.sourceInspectionId || (a as any).checklistRecordId || '').trim();
      if (aInspId !== inspection.id) return false;
      const aItemCandidates = [
        a.itemId,
        (a as any).checklistItemId,
        a.sourceChecklistItemId,
        (a as any).questionId
      ].filter(Boolean).map(v => String(v).trim());
      return aItemCandidates.some(idVal => itemIdCandidates.includes(idVal));
    }) || null;

    if (existingAction) {
      activeIdsInThisInspection.add(existingAction.id);

      // 백필 모드에서는 기존 원격 문서를 어떤 상태이든 절대 수정하지 않습니다.
      if (options?.createMissingOnly) {
        console.info('[IMPROVEMENT_BACKFILL_EXISTING_SKIP]', {
          inspectionId: inspection.id,
          checklistItemId: item.itemId,
          existingActionId: existingAction.id,
          status: existingAction.status
        });
        continue;
      }

      // 소프트 삭제되었거나, 완료/조치중/검토중/반려 등 진행 이력이 있는 문서는 절대 덮어쓰지 않고 보존
      if (existingAction.isDeleted || hasProgressOrCompletionEvidence(existingAction)) {
        console.info('[IMPROVEMENT_REQUEST_PROTECTED_SKIP]', {
          inspectionId: inspection.id,
          checklistItemId: item.itemId,
          existingActionId: existingAction.id,
          status: existingAction.status,
          isDeleted: Boolean(existingAction.isDeleted)
        });
        continue;
      }

      // 미배정 '접수' 상태라도 지적사항/문항 제목 변경이 전혀 없으면 불필요한 Firestore 쓰기 생략
      const nextRequirement = item.actionRequired || item.requirement || '';
      const nextQuestion = item.question || item.questionText || '평가 항목 내용 없음';
      if (
        existingAction.requirement === nextRequirement &&
        existingAction.question === nextQuestion
      ) {
        console.info('[IMPROVEMENT_REQUEST_REUSED_NOOP]', {
          sourceKey: `${inspection.id}_${item.itemId}`,
          existingImprovementRequestId: existingAction.id
        });
        continue;
      }

      // 미배정 '접수' 문서의 점검 문구만 변경된 경우에 한해 상태/기존 필드 유지 업데이트
      const updatedReceptionOnly: ImprovementAction = {
        ...existingAction,
        question: nextQuestion,
        checklistQuestion: nextQuestion,
        requirement: nextRequirement,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUserId
      };
      await saveActionToRemote(db, updatedReceptionOnly);
      continue;
    }

    // 신규 생성 대상인 경우: 원천 점검기록으로부터 canonical workplace 산출
    const canonicalWp = resolveCanonicalInspectionWorkplace(inspection);
    const resolvedWorkplaceName = canonicalWp.workplaceName;
    const workplaceId = canonicalWp.workplaceId;
    const actionKey = `${inspection.id}_${workplaceId || resolvedWorkplaceName}_${inspection.quarter}_${item.itemId}`;

    let photoData = item.improvementPhoto || '';
    let photoList = photoData ? [photoData] : [];
    if (item.riskControlPhotos && item.riskControlPhotos.length > 0) {
      photoList = item.riskControlPhotos.map((p: any) => getPhotoDisplaySrc(p)).filter(Boolean);
      photoData = photoList[0] || '';
    }

    const inspectorNames = [inspection.inspectorPrimary, inspection.inspectorSecondary]
      .filter(Boolean)
      .join(', ') || inspection.createdBy || '점검자';

    const normEval = normalizeChecklistEvaluation(item.rating || item.selectedAnswer || item.evaluation);
    const evalLabel = item.rating || item.selectedAnswer || (normEval === 'poor' ? '미흡' : normEval === 'normal' ? '보통' : '양호');
    const creationReason: 'poorEvaluation' | 'normalWithImprovementRequirement' = normEval === 'poor' ? 'poorEvaluation' : 'normalWithImprovementRequirement';
    const sourceKey = `${inspection.id}_${item.itemId}`;

    newlyCreatedCount++;
    console.info('[IMPROVEMENT_REQUEST_CREATED]', {
      inspectionId: inspection.id,
      checklistItemId: item.itemId,
      improvementRequestId: actionId,
      creationReason
    });

    const newAction: ImprovementAction = {
      id: actionId,
      inspectionId: inspection.id,
      itemId: item.itemId,

      workplaceName: resolvedWorkplaceName,
      inspectionDate: inspection.date || new Date().toISOString().split('T')[0],
      quarter: inspection.quarter || APP_CONFIG.DEFAULT_QUARTER,

      division: item.category || item.division || '기타',
      subDivision: item.subDivision || item.detailDivision || '미분류',
      question: item.question || item.questionText || '평가 항목 내용 없음',
      selectedAnswer: (item.rating === '미흡' || item.rating === '우수' || item.rating === '보통' || item.rating === '불량' || item.rating === '양호') ? item.rating : null,
      requirement: item.actionRequired || item.requirement || '',
      inspector: inspectorNames,

      inspectionPhoto: photoData,
      inspectionPhotos: photoList,

      status: '접수',
      department: '',
      assignee: '',
      remarks: '',
      actionContent: '',
      actionPhotos: [],
      completionPhotos: [],

      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: currentUserId,
      updatedBy: currentUserId,

      creationReason,
      evaluationLabel: evalLabel,
      sourceKey,
      sourceType: 'fieldChecklist',
      sourceInspectionId: inspection.id,
      sourceChecklistItemId: item.itemId,
      checklistQuestion: item.question || item.questionText || '평가 항목 내용 없음',
      isDeleted: false
    };

    (newAction as any).workplaceId = workplaceId;
    (newAction as any).businessId = workplaceId;
    (newAction as any).siteId = workplaceId;
    (newAction as any).isActive = true;
    (newAction as any).priority = normEval === 'poor' ? '높음' : '보통';
    (newAction as any).actionKey = actionKey;
    (newAction as any).sourceMenu = '현장점검기록';
    (newAction as any).assigneeDepartment = '';
    (newAction as any).dueDate = '';
    (newAction as any).memo = '';
    (newAction as any).completionComment = '';
    if (options?.createMissingOnly) {
      (newAction as any).backfillGenerated = true;
      (newAction as any).backfillGeneratedAt = new Date().toISOString();
    }

    await saveActionToRemote(db, newAction);
  }

  // 6. 개선요구사항 해제 시 고아 문서 정리
  // 원격 조회 성공 + 완전한 점검 원본이 확인된 경우에만 수행합니다.
  // 경량/부분 record에서는 actionRequiredItems가 0건처럼 보일 수 있으므로 자동삭제를 절대 실행하지 않습니다.
  const orphanCleanupSafe =
    !options?.createMissingOnly &&
    remoteLookupSucceeded &&
    canSafelyRunOrphanCleanup(inspection);
  if (orphanCleanupSafe) {
    const relatedActions = existingActions.filter(a => {
      if (!a || a.isDeleted) return false;
      const aInspId = String(a.inspectionId || a.sourceInspectionId || (a as any).checklistRecordId || '').trim();
      return aInspId === inspection.id;
    });

    for (const action of relatedActions) {
      const actionItemIds = [
        action.itemId,
        (action as any).checklistItemId,
        action.sourceChecklistItemId,
        (action as any).questionId
      ].filter(Boolean).map(v => String(v).trim());

      const isStillActive =
        activeIdsInThisInspection.has(action.id) ||
        actionItemIds.some(aid => activeItemIdsInThisInspection.has(aid));

      if (isStillActive) continue;

      // 이미 완료되었거나 조치중/검토중/반려 등 진행 증적이 있는 문서는 절대 status='deleted' 또는 소프트 삭제하지 않음
      if (hasProgressOrCompletionEvidence(action)) {
        console.info('[IMPROVEMENT_ORPHAN_SKIP_PROTECTED]', {
          actionId: action.id,
          status: action.status
        });
        continue;
      }

      // 미배정 '접수' 초기 상태이고 아무 진행 이력이 없는 경우에만 소프트 삭제
      if (normalizeWorkflowStatusString(action.status) === '접수') {
        await deleteActionFromRemote(
          db,
          action.id,
          currentUserId,
          '자동 필터링: 현장점검기록 수정 시 해당 문항 개선요구 해제',
          'soft',
          action.status
        );
      }
    }
  } else if (remoteLookupSucceeded) {
    console.warn('[IMPROVEMENT_ORPHAN_CLEANUP_SKIPPED_INCOMPLETE_INSPECTION]', {
      inspectionId: inspection.id,
      itemCount: Array.isArray(inspection.items) ? inspection.items.length : 0,
      totalCount: Number(inspection.totalCount || 0),
      isLightweight: Boolean(inspection.isLightweight || inspection.__isLightweight || inspection.__isSummary || inspection.hasFullData === false)
    });
  }

  console.log('[IMPROVEMENT_SYNC_FROM_INSPECTION]', {
    inspectionId: inspection.id,
    workplaceName: inspection.workplaceName || inspection.siteName,
    quarter: inspection.quarter,
    remoteLookupSucceeded,
    actionRequiredCount: actionRequiredItems.length,
    newlyCreatedCount
  });

  return newlyCreatedCount;
}


export interface MissingImprovementActionBackfillReport {
  targetQuarter: string;
  inspectionsScanned: number;
  inspectionsInTargetQuarter: number;
  inspectionsWithCanonicalItems: number;
  inspectionsWithImprovementTargets: number;
  createdMissingActions: number;
  affectedInspectionIds: string[];
  affectedWorkplaces: string[];
  skippedOtherQuarter: number;
  skippedNoDetail: number;
  skippedNoImprovementTarget: number;
}

/**
 * Firestore inspections 원본과 improvement_actions 전체를 한 번씩만 읽어,
 * 원본 점검에는 존재하지만 개선조치 컬렉션에는 없는 문서만 생성합니다.
 *
 * 안전 원칙:
 * - 기존 improvement_actions 문서 수정 금지
 * - 기존 완료/검토/접수/삭제 문서 상태 변경 금지
 * - orphan cleanup 금지
 * - items가 비어 있어도 answers/checklistSnapshot/questionSnapshot에서 canonical items 복원
 */
export async function backfillMissingImprovementActionsFromInspections(
  firestoreDb: Firestore,
  currentUserId: string,
  targetQuarter?: string
): Promise<MissingImprovementActionBackfillReport> {
  const now = new Date();
  const runtimeQuarter = `${now.getFullYear()}-Q${Math.ceil((now.getMonth() + 1) / 3)}`;

  const normalizeQuarterKey = (value: unknown): string => {
    const raw = String(value || '').trim();
    const ko = raw.match(/(20\d{2})\s*년?\s*([1-4])\s*분기/);
    if (ko) return `${ko[1]}-Q${ko[2]}`;
    const q = raw.toUpperCase().match(/(20\d{2})\s*[-_/]?\s*Q([1-4])/);
    if (q) return `${q[1]}-Q${q[2]}`;
    return raw.toUpperCase().replace(/\s+/g, '');
  };

  const effectiveTargetQuarter = normalizeQuarterKey(targetQuarter || runtimeQuarter);

  logFunctionCall('improvementSync.backfillMissingImprovementActionsFromInspections', {
    currentUserId,
    targetQuarter: effectiveTargetQuarter
  });

  const report: MissingImprovementActionBackfillReport = {
    targetQuarter: effectiveTargetQuarter,
    inspectionsScanned: 0,
    inspectionsInTargetQuarter: 0,
    inspectionsWithCanonicalItems: 0,
    inspectionsWithImprovementTargets: 0,
    createdMissingActions: 0,
    affectedInspectionIds: [],
    affectedWorkplaces: [],
    skippedOtherQuarter: 0,
    skippedNoDetail: 0,
    skippedNoImprovementTarget: 0
  };

  const [inspectionSnap, actionSnap] = await Promise.all([
    runWithTimeout(getDocs(collection(firestoreDb, 'inspections')), 12000),
    runWithTimeout(getDocs(collection(firestoreDb, IMPROVEMENT_ACTIONS_COLLECTION)), 12000)
  ]);

  trackFirestoreRead('inspections', inspectionSnap.size, 'improvementSync.backfillMissingImprovementActionsFromInspections.inspections');
  trackFirestoreRead(IMPROVEMENT_ACTIONS_COLLECTION, actionSnap.size, 'improvementSync.backfillMissingImprovementActionsFromInspections.actions');

  const allRemoteActions: ImprovementAction[] = [];
  actionSnap.forEach((docSnap: any) => {
    const data = docSnap.data() as ImprovementAction;
    allRemoteActions.push({
      ...data,
      id: data?.id || docSnap.id
    } as ImprovementAction);
  });

  const remoteByInspection = new Map<string, ImprovementAction[]>();
  for (const action of allRemoteActions) {
    const ids = [
      action.inspectionId,
      action.sourceInspectionId,
      (action as any).checklistRecordId
    ].filter(Boolean).map(v => String(v).trim());
    for (const inspectionId of ids) {
      const list = remoteByInspection.get(inspectionId) || [];
      list.push(action);
      remoteByInspection.set(inspectionId, list);
    }
  }

  const affectedWorkplaceSet = new Set<string>();

  for (const docSnap of inspectionSnap.docs) {
    const raw = docSnap.data() as any;
    const inspectionId = String(raw?.id || docSnap.id || '').trim();
    if (!inspectionId) continue;

    report.inspectionsScanned++;

    const inspectionQuarter = normalizeQuarterKey(raw?.quarter || raw?.periodId || raw?.quarterKey || '');
    if (inspectionQuarter !== effectiveTargetQuarter) {
      report.skippedOtherQuarter++;
      continue;
    }

    report.inspectionsInTargetQuarter++;

    const canonicalItems = resolveCanonicalInspectionItems({
      ...raw,
      id: inspectionId
    } as any);

    if (!Array.isArray(canonicalItems) || canonicalItems.length === 0) {
      report.skippedNoDetail++;
      continue;
    }

    report.inspectionsWithCanonicalItems++;

    const hydratedInspection = {
      ...raw,
      id: inspectionId,
      items: canonicalItems,
      isLightweight: false,
      __isLightweight: false,
      __isSummary: false,
      hasFullData: true
    };

    const targetCount = extractActionRequiredItems(hydratedInspection).filter(item => hasActionRequired(item)).length;
    if (targetCount === 0) {
      report.skippedNoImprovementTarget++;
      continue;
    }

    report.inspectionsWithImprovementTargets++;

    const beforeIds = new Set(
      (remoteByInspection.get(inspectionId) || []).map(a => String(a.id || '').trim()).filter(Boolean)
    );

    const created = await syncImprovementActionsFromInspection(
      firestoreDb,
      hydratedInspection,
      currentUserId,
      {
        remoteActionsForInspection: remoteByInspection.get(inspectionId) || [],
        createMissingOnly: true
      }
    );

    if (created > 0) {
      report.createdMissingActions += created;
      report.affectedInspectionIds.push(inspectionId);
      const wpName = String(
        hydratedInspection.workplaceName ||
        hydratedInspection.siteName ||
        resolveCanonicalInspectionWorkplace(hydratedInspection).workplaceName ||
        ''
      ).trim();
      if (wpName) affectedWorkplaceSet.add(wpName);

      // 이번 루프에서 생성된 결정적 actionId를 메모리 그룹에도 반영해 동일 실행 중 중복 생성을 방지합니다.
      const targetItems = extractActionRequiredItems(hydratedInspection).filter(item => hasActionRequired(item));
      const currentList = remoteByInspection.get(inspectionId) || [];
      for (const item of targetItems) {
        const actionId = `IMP_${inspectionId}_${item.itemId}`;
        if (beforeIds.has(actionId) || currentList.some(a => a.id === actionId)) continue;
        currentList.push({
          id: actionId,
          inspectionId,
          sourceInspectionId: inspectionId,
          itemId: item.itemId,
          sourceChecklistItemId: item.itemId,
          requirement: item.actionRequired || item.requirement || '',
          status: '접수'
        } as ImprovementAction);
      }
      remoteByInspection.set(inspectionId, currentList);
    }
  }

  report.affectedWorkplaces = [...affectedWorkplaceSet];
  invalidateActionsCache(ADMIN_ALL_SCOPE);

  console.info('[IMPROVEMENT_BACKFILL_COMPLETE]', report);
  logEvent(
    'IMPROVEMENT_BACKFILL',
    `Scanned ${report.inspectionsScanned} inspections, target quarter ${report.targetQuarter}, and created ${report.createdMissingActions} missing improvement actions.`
  );

  return report;
}

/**
 * 완료 처리된 현장점검기록(InspectionRecord) 데이터셋을 점검 기입 완료 시점에 분석하여,
 * 등급이 "미흡"인 문항 혹은 지적 개선사항(requirement)이 입력된 문항에 대응하는 개선조치(Action Item)를 
 * 완전 자동 생성 및 하이드레이션하여 DB에 기입 전파합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @param {InspectionRecord} record - 분석 대상 점검기록 스냅샷
 * @param {string} currentUserId - 작업을 수행 중인 사용자 로그인 아이디
 * @returns {Promise<number>} 신규 자동 생성된 개선조치 건수
 */
export async function generateActionsFromInspection(
  db: Firestore, 
  record: InspectionRecord, 
  currentUserId: string
): Promise<number> {
  logFunctionCall('improvementSync.generateActionsFromInspection', { inspectionId: record.id });
  return syncImprovementActionsFromInspection(db, record, currentUserId);
}

/**
 * @function healContaminatedActionPhotoMetadata
 * @description 과거 오염되었거나 오기입된 개선조치 완료사진의 메타데이터를 일괄 치유하여 복구합니다.
 * @param {ImprovementAction[]} actions 치유 대상 개선조치 배열
 * @returns {ImprovementAction[]} 치유가 완료된 개선조치 배열
 */
export function healContaminatedActionPhotoMetadata(actions: ImprovementAction[]): ImprovementAction[] {
  logFunctionCall('improvementSync.healContaminatedActionPhotoMetadata', { count: actions?.length });
  if (!Array.isArray(actions)) return [];

  let healedCount = 0;

  const healedActions = actions.map(action => {
    let hasHealed = false;
    const rawPhotos = Array.isArray(action.completionPhotos) ? action.completionPhotos : [];

    const healedPhotos = rawPhotos.map((photo: any) => {
      if (!photo || typeof photo === 'string') return photo;

      let photoCopy = { ...photo };
      let updated = false;

      // 1. ownerType 교정
      if (photoCopy.ownerType !== 'improvement_action') {
        photoCopy.ownerType = 'improvement_action';
        updated = true;
      }

      // 2. photoType 교정
      if (photoCopy.photoType !== 'improvement_completion') {
        photoCopy.photoType = 'improvement_completion';
        updated = true;
      }

      // 3. actionId / improvementActionId 교정
      if (photoCopy.actionId !== action.id) {
        photoCopy.actionId = action.id;
        updated = true;
      }
      if (photoCopy.improvementActionId !== action.id) {
        photoCopy.improvementActionId = action.id;
        updated = true;
      }

      if (updated) {
        hasHealed = true;
      }

      return photoCopy;
    });

    if (hasHealed) {
      healedCount++;
      return {
        ...action,
        completionPhotos: healedPhotos
      };
    }

    return action;
  });

  if (healedCount > 0) {
    console.log(`[PHOTO_METADATA_HEAL] Successfully healed metadata for ${healedCount} actions.`);
  }

  return healedActions;
}

export interface ReconcileReport {
  success: boolean;
  errorMessage?: string;
  totalActions: number;
  linkedActions: number;
  correctedActions: number;
  unchangedActions: number;
  sourceInspectionMissing: number;
  conflicts: number;
}

/**
 * @function reconcileImprovementActionWorkplaces
 * @description Firestore의 원본 점검기록(inspections) 및 점검계획(inspection_schedules)을 Source of Truth로 하여,
 *              개선요청사항(improvement_actions)의 사업장 데이터(workplaceId, workplaceName, siteId, businessId)를
 *              실제로 Batch Update 방식으로 복구/정합성을 보장합니다.
 * 
 * @param {Firestore} db - Firestore 데이터베이스 커넥션 인스턴스
 * @returns {Promise<ReconcileReport>} 복구 결과 통계 리포트
 */
export async function reconcileImprovementActionWorkplaces(
  db: Firestore
): Promise<ReconcileReport> {
  logFunctionCall('improvementSync.reconcileImprovementActionWorkplaces');

  let totalActions = 0;
  let linkedActions = 0;
  let correctedActions = 0;
  let unchangedActions = 0;
  let sourceInspectionMissing = 0;
  let conflicts = 0;

  try {
    // 1. Firestore inspection_schedules 수집 (doc.id 및 raw.id 키 보장)
    const scheduleMap = new Map<string, any>();
    try {
      const schedColRef = collection(db, 'inspection_schedules');
      const schedSnap = await runWithTimeout(getDocs(schedColRef), 10000);
      schedSnap.forEach((docSnap) => {
        const raw = docSnap.data();
        const docId = docSnap.id;
        const normalized = {
          ...raw,
          id: raw.id || docId
        };
        scheduleMap.set(docId, normalized);
        if (raw.id) {
          scheduleMap.set(raw.id, normalized);
        }
      });
    } catch (schedErr) {
      console.warn('[RECONCILE_SCHEDULES_FETCH_WARN] Failed to fetch inspection_schedules:', schedErr);
    }

    // 2. Firestore inspections 전체 수집 (doc.id 및 raw.id 모두 키로 맵 구축, data.id 없는 구버전 포함)
    const inspectionMap = new Map<string, any>();
    const inspColRef = collection(db, 'inspections');
    const inspSnap = await runWithTimeout(getDocs(inspColRef), 10000);
    
    inspSnap.forEach((docSnap) => {
      const raw = docSnap.data();
      const docId = docSnap.id;
      const normalized = {
        ...raw,
        id: raw.id || docId
      };
      if (docId) inspectionMap.set(docId, normalized);
      if (raw.id) inspectionMap.set(raw.id, normalized);
    });

    // 3. Firestore improvement_actions 전체 수집
    const actionColRef = collection(db, IMPROVEMENT_ACTIONS_COLLECTION);
    const actionSnap = await runWithTimeout(getDocs(actionColRef), 10000);

    const actionsToUpdate: { docRef: any; actionId: string; updates: any }[] = [];

    actionSnap.forEach((docSnap) => {
      totalActions++;
      const action = docSnap.data() as ImprovementAction;
      const actionDocId = docSnap.id;

      const sourceId = action.sourceInspectionId || action.inspectionId;
      if (!sourceId || !inspectionMap.has(sourceId)) {
        sourceInspectionMissing++;
        return;
      }

      linkedActions++;
      const sourceInsp = inspectionMap.get(sourceId)!;

      // 4. 원본 점검기록 + 계획의 canonical workplace 산출
      const canonical = resolveCanonicalInspectionWorkplace(sourceInsp, scheduleMap);

      if (canonical.hasConflict) {
        conflicts++;
      }

      // action의 현재 사업장 정보
      const currentWpName = (action.workplaceName || '').trim();
      const currentWpId = (action.workplaceId || (action as any).siteId || '').trim();
      const currentSiteId = ((action as any).siteId || '').trim();
      const currentBusinessId = ((action as any).businessId || '').trim();

      const needsCorrection =
        currentWpName !== canonical.workplaceName ||
        currentWpId !== canonical.workplaceId ||
        currentSiteId !== canonical.workplaceId ||
        currentBusinessId !== canonical.workplaceId;

      const planId = (sourceInsp.inspectionPlanId || sourceInsp.scheduleId || '').trim();
      const sched = planId ? scheduleMap.get(planId) : null;

      // 자동 진단 로그 출력 (충돌 또는 보정이 필요한 레코드 대상)
      if (needsCorrection || canonical.hasConflict) {
        console.log('[WORKPLACE_RECONCILE_TRACE]', {
          actionId: actionDocId,
          sourceInspectionId: sourceId,

          actionWorkplaceId: currentWpId,
          actionWorkplaceName: currentWpName,

          inspectionPlanId: planId,

          inspectionWorkplaceId: (sourceInsp.workplaceId || '').trim(),
          inspectionSiteId: (sourceInsp.siteId || '').trim(),
          inspectionWorkplaceName: (sourceInsp.workplaceName || '').trim(),
          inspectionSiteName: (sourceInsp.siteName || '').trim(),

          scheduleWorkplaceId: (sched?.workplaceId || sched?.siteId || '').trim(),
          scheduleWorkplaceName: (sched?.workplaceName || sched?.siteName || '').trim(),

          canonicalWorkplaceId: canonical.workplaceId,
          canonicalWorkplaceName: canonical.workplaceName
        });
      }

      if (needsCorrection) {
        correctedActions++;

        actionsToUpdate.push({
          docRef: doc(db, IMPROVEMENT_ACTIONS_COLLECTION, actionDocId),
          actionId: action.id || actionDocId,
          updates: {
            workplaceId: canonical.workplaceId,
            workplaceName: canonical.workplaceName,
            siteId: canonical.workplaceId,
            businessId: canonical.workplaceId,
            sourceInspectionId: sourceId,
            updatedAt: new Date().toISOString(),
            updatedBy: "system_workplace_reconciliation"
          }
        });
      } else {
        unchangedActions++;
      }
    });

    // 5. writeBatch 단위 커밋 (400건 단위)
    if (actionsToUpdate.length > 0) {
      const BATCH_SIZE = 400;
      for (let i = 0; i < actionsToUpdate.length; i += BATCH_SIZE) {
        const chunk = actionsToUpdate.slice(i, i + BATCH_SIZE);
        const batch = writeBatch(db);
        chunk.forEach(item => {
          batch.update(item.docRef, item.updates);
        });
        await batch.commit();
        console.log(`[WORKPLACE_RECONCILE_BATCH_COMMITTED] Chunk ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(actionsToUpdate.length / BATCH_SIZE)} (${chunk.length} docs updated)`);
      }
    }

    console.log('[WORKPLACE_RECONCILIATION_COMPLETE]', {
      totalActions,
      linkedActions,
      correctedActions,
      unchangedActions,
      sourceInspectionMissing,
      conflicts
    });

    return {
      success: true,
      totalActions,
      linkedActions,
      correctedActions,
      unchangedActions,
      sourceInspectionMissing,
      conflicts
    };

  } catch (err: any) {
    console.error('[WORKPLACE_RECONCILIATION_ERROR]', err);
    return {
      success: false,
      errorMessage: err?.message || String(err),
      totalActions,
      linkedActions,
      correctedActions,
      unchangedActions,
      sourceInspectionMissing,
      conflicts
    };
  }
}

/**
 * @function healActionWorkplaceData
 * @description 순수 인메모리 상에서 개선요청사항의 사업장(workplaceId, workplaceName) 정보 정제 및 일치 처리를 수행합니다.
 * @param {ImprovementAction[]} actions 치유할 개선조치 목록
 * @param {Map<string, any>} [inspectionMap] 원본 점검기록 맵 (선택사항)
 * @param {Map<string, any>} [scheduleMap] 점검계획 맵 (선택사항)
 * @returns {ImprovementAction[]} 사업장 정보가 정제/복구된 개선조치 목록
 */
export function healActionWorkplaceData(
  actions: ImprovementAction[],
  inspectionMap?: Map<string, any>,
  scheduleMap?: Map<string, any>
): ImprovementAction[] {
  logFunctionCall('improvementSync.healActionWorkplaceData', { count: actions?.length });
  if (!Array.isArray(actions) || actions.length === 0) return actions || [];

  return actions.map(action => {
    if (!action) return action;

    const sourceId = action.sourceInspectionId || action.inspectionId;
    let canonical = { workplaceId: '', workplaceName: '' };

    if (sourceId && inspectionMap && inspectionMap.has(sourceId)) {
      const sourceInsp = inspectionMap.get(sourceId);
      canonical = resolveCanonicalInspectionWorkplace(sourceInsp, scheduleMap);
    }

    if (!canonical.workplaceName || canonical.workplaceName === '미확인 사업장') {
      const matched = matchWorkplace(action.workplaceName);
      if (matched) {
        canonical = { workplaceId: matched.id, workplaceName: matched.name };
      }
    }

    if (canonical.workplaceName && canonical.workplaceName !== '미확인 사업장') {
      const currentWpId = (action as any).workplaceId || (action as any).siteId || '';
      const needsFix = action.workplaceName !== canonical.workplaceName || (canonical.workplaceId && currentWpId !== canonical.workplaceId);
      if (needsFix) {
        return {
          ...action,
          workplaceName: canonical.workplaceName,
          workplaceId: canonical.workplaceId || (action as any).workplaceId,
          siteId: canonical.workplaceId || (action as any).siteId,
          businessId: canonical.workplaceId || (action as any).businessId,
          sourceInspectionId: sourceId || action.inspectionId,
        };
      }
    }

    return action;
  });
}

/**
 * @function syncImprovementRequestsFromInspection
 * @description 점검기록 저장 완료 혹은 수정 완료 후 호출되며, 해당 점검에 종속된 모든 개선요구 문항을
 *              'improvement_actions' 컬렉션 및 로컬 저장소에 upsert(저장/갱신) 처리합니다.
 * @param {any} inspectionRecord - 점검기록 객체
 * @returns {Promise<number>} 신규 생성된 개선조치 건수
 */
export async function syncImprovementRequestsFromInspection(
  inspectionRecord: any
): Promise<number> {
  logFunctionCall('improvementSync.syncImprovementRequestsFromInspection', { id: inspectionRecord?.id });
  return syncImprovementActionsFromInspection(db, inspectionRecord, auth.currentUser?.uid || 'anonymous');
}

