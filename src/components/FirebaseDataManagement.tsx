/**
 * @file FirebaseDataManagement.tsx
 * @description SAFETY GUARDIANS의 관리자 전용 Firebase 데이터 삭제 및 초기화 제어 장치 컴포넌트입니다.
 *             Firestore 컬렉션 데이터의 삭제, 백업 다운로드, 삭제 전 시뮬레이션 및 다중 검증 잠금 장치를 탑재하여
 *             실수 유발 또는 오작동으로 인한 데이터 영구 소실을 철저히 방어합니다.
 */

import { authorizedFetch } from '../utils/authorizedFetch';
import React, { useState, useEffect, useMemo } from 'react';
import { 
  db, 
  auth, 
  runWithTimeout, 
  isQuotaExceededError 
} from '../utils/firebase';
import { 
  collection, 
  getDocs, 
  writeBatch, 
  doc, 
  setDoc, 
  getCountFromServer,
  query,
  where,
  limit
} from 'firebase/firestore';
import { getStorage, ref, deleteObject } from 'firebase/storage';
import { logFunctionCall, logEvent } from '../utils/logger';
import { CurrentUser } from '../types';
import { RotateCcw } from 'lucide-react';
import InspectionAnswerRecoveryModal from './InspectionAnswerRecoveryModal';
import { WORKPLACES } from '../data/workplaces';
import { getInitialWorkplaceStatus } from './WorkplaceStatusTab';
import { APP_CONFIG } from '../config';
import { clearQuotaExceeded } from '../utils/quotaManager';
import { syncImprovementActionsFromInspection, reconcileImprovementActionWorkplaces, syncActionsFromRemote, invalidateActionsCache } from '../utils/improvementSync';
import { rebuildInspectionSummariesBatch, RebuildProgress } from '../utils/inspectionSummaryHelper';
import { 
  Database, 
  Trash2, 
  ShieldAlert, 
  Download, 
  RefreshCw, 
  Calendar, 
  Building2, 
  CheckCircle2, 
  AlertTriangle, 
  FileText, 
  Check, 
  X, 
  Loader2,
  Lock,
  History,
  HardDrive,
  Sparkles,
  Cloud,
  ExternalLink,
  Activity,
  XCircle,
  TrendingDown,
  Gauge,
  Zap,
  BarChart3,
  PieChart,
  Server
} from 'lucide-react';
import { checkPostgresStatus } from '../utils/postgresClient';
import { 
  subscribeFirestoreUsage, 
  getFirestoreUsageStats, 
  resetFirestoreUsageStats, 
  FirestoreUsageSummary,
  trackFirestoreRead
} from '../utils/firestoreUsageTracker';
import { getQuotaExceededState, resetQuotaState } from '../utils/quotaManager';

// 삭제 범위 타입 선언
export type DeletionScope = 
  | 'ALL'          // 전체 앱 데이터 삭제
  | 'MIGRATION'    // 마이그레이션 데이터만 삭제
  | 'INSPECTIONS'  // 점검기록만 삭제
  | 'TEMPLATES'    // 문항관리 데이터만 삭제
  | 'WORKPLACES'   // 사업장 데이터만 삭제
  | 'IMPROVEMENTS' // 개선조치 데이터만 삭제
  | 'PHOTOS'       // 사진 파일만 삭제
  | 'PERIOD'       // 특정 기간 데이터 삭제
  | 'WORKPLACE';   // 특정 사업장 데이터 삭제

// localStorage 정리 방식
export type LocalStorageClearOption =
  | 'FIREBASE_ONLY'
  | 'BOTH'
  | 'LOCAL_ONLY';

// 이력 로그 타입
interface DeletionLog {
  id: string;
  executedBy: string;
  executedAt: string;
  deleteScope: DeletionScope;
  targetCollections: string[];
  targetWorkplaceId: string | null;
  targetDateRange: { start: string; end: string } | null;
  deletedDocumentCount: number;
  deletedStorageFileCount: number;
  failedDocumentCount: number;
  failedStorageFileCount: number;
  backupFileName: string;
  status: 'SUCCESS' | 'PARTIAL_FAILED' | 'FAILED';
  errorMessage: string | null;
}

interface FirebaseDataManagementProps {
  currentUser: CurrentUser | null;
  onClose: () => void;
}

/**
 * @function FirebaseDataManagement
 * @description Firebase 원격 데이터 및 로컬 스토리지 데이터 관리를 위한 종합 관리자 전용 제어 콘솔 컴포넌트입니다.
 */
export default function FirebaseDataManagement({ currentUser, onClose }: FirebaseDataManagementProps) {
  logFunctionCall('FirebaseDataManagement.Render', { userId: currentUser?.id, role: currentUser?.role });

  // 1. 보안 권한 가드 검증
  const isAdminAuthorized = useMemo(() => {
    logFunctionCall('FirebaseDataManagement.isAdminAuthorized', { role: currentUser?.role, id: currentUser?.id });
    if (!currentUser) return false;
    // role이 admin이거나 계정 정보가 admin인 경우 허가
    return currentUser.role === 'admin' || currentUser.id === 'admin';
  }, [currentUser]);

  // 2. 상태 관리 정의
  const [connectionStatus, setConnectionStatus] = useState<'testing' | 'online' | 'offline'>('testing');
  const [postgresStatus, setPostgresStatus] = useState<'testing' | 'online' | 'offline'>('testing');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loadingCounts, setLoadingCounts] = useState<boolean>(false);

  // 대화상자 및 조건 입력 상태
  const [selectedScope, setSelectedScope] = useState<DeletionScope>('INSPECTIONS');
  const [localStorageOption, setLocalStorageOption] = useState<LocalStorageClearOption>('FIREBASE_ONLY');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [selectedWorkplaceId, setSelectedWorkplaceId] = useState<string>('');

  // 재검사 상태
  const [isRescanning, setIsRescanning] = useState<boolean>(false);
  const [rescanResultText, setRescanResultText] = useState<string | null>(null);

  // 4단계 보안 인증
  const [backupDownloaded, setBackupDownloaded] = useState<boolean>(false);
  const [backupVerified, setBackupVerified] = useState<boolean>(false);
  const [verificationText, setVerificationText] = useState<string>('');
  const [backupFileName, setBackupFileName] = useState<string>('');
  const [backupData, setBackupData] = useState<any>(null);

  // 실행 제어 및 에러 핸들링
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [currentStepText, setCurrentStepText] = useState<string>('');
  const [deletionProgress, setDeletionProgress] = useState<number>(0); // 0 ~ 100 %
  const [deletionLogsList, setDeletionLogsList] = useState<DeletionLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);

  // 모달 제어
  const [showConfirmModal, setShowConfirmModal] = useState<boolean>(false);
  const [showRecoveryModal, setShowRecoveryModal] = useState<boolean>(false);
  
  // 최종 결과 리포트
  const [deletionReport, setDeletionReport] = useState<{
    successDocs: number;
    failedDocs: number;
    successFiles: number;
    failedFiles: number;
    message: string | null;
    quotaExceeded: boolean;
  } | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isSeeding, setIsSeeding] = useState<boolean>(false);
  const [seedingResult, setSeedingResult] = useState<string | null>(null);

  // Google Drive 연동 진단용 상태
  const [gdriveDebugData, setGdriveDebugData] = useState<any>(null);
  const [gdriveTestResult, setGdriveTestResult] = useState<any>(null);
  const [loadingGdriveDebug, setLoadingGdriveDebug] = useState<boolean>(false);
  const [loadingGdriveTest, setLoadingGdriveTest] = useState<boolean>(false);

  // Firestore 일일 사용량 & 70~90% 절감 효율 실시간 모니터링 상태
  const [usageSummary, setUsageSummary] = useState<FirestoreUsageSummary>(getFirestoreUsageStats());
  const [quotaState, setQuotaState] = useState(getQuotaExceededState());

  useEffect(() => {
    const unsubscribe = subscribeFirestoreUsage((summary) => {
      setUsageSummary(summary);
      setQuotaState(getQuotaExceededState());
    });
    return () => unsubscribe();
  }, []);

  const handleResetUsageStats = () => {
    resetFirestoreUsageStats();
    setUsageSummary(getFirestoreUsageStats());
  };

  const handleResetQuotaLock = () => {
    resetQuotaState();
    setQuotaState(getQuotaExceededState());
  };

  // 점검 요약본(inspection_summaries) 재구축 상태
  const [summaryStats, setSummaryStats] = useState<{ inspectionsCount: number; summariesCount: number } | null>(null);
  const [loadingSummaryStats, setLoadingSummaryStats] = useState<boolean>(false);
  const [isRebuildingSummaries, setIsRebuildingSummaries] = useState<boolean>(false);
  const [rebuildProgress, setRebuildProgress] = useState<RebuildProgress | null>(null);
  const [rebuildResult, setRebuildResult] = useState<{ success: boolean; total: number; created: number; updated: number; failed: number; error?: string } | null>(null);

  const handleCheckSummaryStats = async () => {
    logFunctionCall('FirebaseDataManagement.handleCheckSummaryStats');
    setLoadingSummaryStats(true);
    try {
      // getCountFromServer를 사용하여 문서 내용 다운로드 없이 1 Billable Unit만 소모
      const inspectionsCountSnap = await runWithTimeout(getCountFromServer(collection(db, 'inspections')), 8000);
      const summariesCountSnap = await runWithTimeout(getCountFromServer(collection(db, 'inspection_summaries')), 8000);
      
      trackFirestoreRead('inspections', 1, 'FirebaseDataManagement.handleCheckSummaryStats(count)');
      trackFirestoreRead('inspection_summaries', 1, 'FirebaseDataManagement.handleCheckSummaryStats(count)');

      setSummaryStats({
        inspectionsCount: inspectionsCountSnap.data().count,
        summariesCount: summariesCountSnap.data().count
      });
    } catch (e: any) {
      console.error('Failed to check summary stats:', e);
      alert('현황 확인 실패: ' + (e.message || String(e)));
    } finally {
      setLoadingSummaryStats(false);
    }
  };

  const handleRunRebuildSummaries = async () => {
    logFunctionCall('FirebaseDataManagement.handleRunRebuildSummaries');
    if (!window.confirm('기존 원본 inspections 문서를 읽어 경량 요약본(inspection_summaries)을 일괄 생성/동기화합니다.\n원본 데이터는 100% 읽기 전용으로 안전하게 보존됩니다. 진행하시겠습니까?')) {
      return;
    }

    setIsRebuildingSummaries(true);
    setRebuildResult(null);
    setRebuildProgress({ processed: 0, total: 0, created: 0, updated: 0, failed: 0, isComplete: false });

    try {
      const res = await rebuildInspectionSummariesBatch(db, (prog) => {
        setRebuildProgress(prog);
      });
      setRebuildResult(res);
      await handleCheckSummaryStats();
    } catch (e: any) {
      console.error('Rebuild failed:', e);
      setRebuildResult({ success: false, total: 0, created: 0, updated: 0, failed: 0, error: e.message || String(e) });
    } finally {
      setIsRebuildingSummaries(false);
    }
  };

  /**
   * Google Drive 서버 환경변수 마운트 상태를 디버그 API로 확인합니다.
   */
  const runGdriveDebug = async () => {
    logFunctionCall('FirebaseDataManagement.runGdriveDebug');
    setLoadingGdriveDebug(true);
    try {
      const res = await authorizedFetch('/api/google-drive/debug');
      const data = await res.json();
      setGdriveDebugData(data);
    } catch (err: any) {
      setGdriveDebugData({ ok: false, message: err?.message || String(err) });
    } finally {
      setLoadingGdriveDebug(false);
    }
  };

  /**
   * Google Drive Refresh Token 갱신, 루트 폴더 접근권한 및 더미 파일 업로드 전체 진단을 실행합니다.
   */
  const runGdriveTestUpload = async () => {
    logFunctionCall('FirebaseDataManagement.runGdriveTestUpload');
    setLoadingGdriveTest(true);
    try {
      const res = await authorizedFetch('/api/google-drive/test-upload');
      const data = await res.json();
      setGdriveTestResult(data);
    } catch (err: any) {
      setGdriveTestResult({ ok: false, message: err?.message || String(err) });
    } finally {
      setLoadingGdriveTest(false);
    }
  };

  /**
   * @function handleRescanAllInspections
   * @description 기존에 저장된 모든 현장 점검기록을 전수 조사하여 누락된 개선요청서를 동기화하고,
   *              Firestore 원본 점검기록(inspections)을 Source of Truth로 하여
   *              개선요청사항(improvement_actions)의 사업장 데이터를 실제 DB 배치 업데이트로 복구합니다.
   */
  const handleRescanAllInspections = async () => {
    logFunctionCall('FirebaseDataManagement.handleRescanAllInspections');
    setIsRescanning(true);
    setRescanResultText(null);
    try {
      // 1. 점검기록 수집 (Firestore 원본 데이터 우선)
      const inspectionMap = new Map<string, any>();

      // A. localStorage inspections 선 할당 (fallback)
      const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS) || '[]';
      try {
        const localList = JSON.parse(stored);
        if (Array.isArray(localList)) {
          localList.forEach((item: any) => {
            if (item && item.id) {
              inspectionMap.set(item.id, item);
            }
          });
        }
      } catch (err) {
        console.warn('Failed to parse local inspections:', err);
      }

      // B. Firestore inspections 할당 (Firestore 원본이 최우선 Source of Truth)
      try {
        const snap = await getDocs(collection(db, 'inspections'));
        snap.forEach(d => {
          const raw = d.data();
          const normalized = {
            ...raw,
            id: raw.id || d.id
          };
          inspectionMap.set(d.id, normalized);
          if (raw.id) {
            inspectionMap.set(raw.id, normalized);
          }
        });
      } catch (err) {
        console.warn('Remote inspections fetch warning:', err);
      }

      const inspections = Array.from(new Set(inspectionMap.values()));

      let totalNewCreated = 0;
      let processedInspections = 0;

      // 2. 점검기록 기반 개선요청서 동기화
      for (const ins of inspections) {
        if (!ins || !ins.id) continue;
        const newCount = await syncImprovementActionsFromInspection(db, ins, currentUser?.id || 'admin');
        totalNewCreated += newCount;
        processedInspections++;
      }

      // 3. Firestore improvement_actions 사업장 데이터 실제 정합성 복구 (Batch Update)
      const reconcileReport = await reconcileImprovementActionWorkplaces(db);

      if (!reconcileReport.success) {
        const failMsg = `사업장 정합성 복구 실패: ${reconcileReport.errorMessage || '원격 데이터베이스 처리 중 오류가 발생했습니다.'}`;
        setRescanResultText(failMsg);
        alert(failMsg);
        return;
      }

      // 4. 로컬 캐시 스토리지 최신 원격 canonical 데이터로 완전 갱신
      await syncActionsFromRemote(db, true, 'admin_all');

      const msg = [
        `기존 점검 재검사 및 사업장 정합성 복구 완료!`,
        `- 검사 대상 점검기록: ${processedInspections}건`,
        `- 생성/갱신된 개선요청: ${totalNewCreated}건`,
        `- 사업장 복구 대상 조치: 총 ${reconcileReport.totalActions}건`,
        `  • 점검 연결: ${reconcileReport.linkedActions}건`,
        `  • 정정 완료: ${reconcileReport.correctedActions}건`,
        `  • 정상 보존: ${reconcileReport.unchangedActions}건`,
        `  • 원본점검 미확인: ${reconcileReport.sourceInspectionMissing}건`,
        `  • 사업장 정보 충돌 발견: ${reconcileReport.conflicts}건`
      ].join('\n');

      setRescanResultText(msg);
      alert(msg);
    } catch (err: any) {
      console.error('handleRescanAllInspections failed:', err);
      alert(`재검사 진행 중 오류가 발생했습니다: ${err?.message || String(err)}`);
    } finally {
      setIsRescanning(false);
    }
  };

  /**
   * @function handleManualSeeding
   * @description 최고관리자 지시 하에 기본 29개 사업장 및 사업장 상세현황 데이터를 일괄 Firestore로 배치 쓰기(batch write) 시딩 처리합니다.
   */
  const handleManualSeeding = async () => {
    logFunctionCall('FirebaseDataManagement.handleManualSeeding');
    if (!isAdminAuthorized) return;
    setIsSeeding(true);
    setSeedingResult(null);
    setErrorMessage(null);

    try {
      const workplacesBatch = writeBatch(db);
      
      // 1. 사업장 목록 배치 준비
      const seededWorkplaces = WORKPLACES.map(w => ({
        ...w,
        status: w.status || 'active',
        statusLabel: w.statusLabel || '운영중',
        isActive: w.isActive !== false,
        isDeleted: w.isDeleted || false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: currentUser?.id || 'admin_manual_seed',
        updatedBy: currentUser?.id || 'admin_manual_seed'
      }));

      for (const wp of seededWorkplaces) {
        const cleanWp = JSON.parse(JSON.stringify(wp));
        // undefined 속성 안전 제거
        Object.keys(cleanWp).forEach(key => cleanWp[key] === undefined && delete cleanWp[key]);
        const docRef = doc(db, 'workplaces', wp.id);
        workplacesBatch.set(docRef, cleanWp, { merge: true });
      }

      await runWithTimeout(workplacesBatch.commit(), 8000);
      logEvent('FIREBASE_MANUAL_SEED', 'Successfully seeded 29 workplaces in batch.');

      // 2. 사업장 현황(workplace_status) 배치 준비
      const statusBatch = writeBatch(db);
      for (const wp of WORKPLACES) {
        const item = {
          ...getInitialWorkplaceStatus(),
          siteId: wp.id,
          siteName: wp.name,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          createdBy: currentUser?.id || 'admin_manual_seed',
          updatedBy: currentUser?.id || 'admin_manual_seed'
        };
        const cleanItem = JSON.parse(JSON.stringify(item));
        Object.keys(cleanItem).forEach(key => cleanItem[key] === undefined && delete cleanItem[key]);
        const statusDocRef = doc(db, 'workplace_status', wp.id);
        statusBatch.set(statusDocRef, cleanItem, { merge: true });
      }

      await runWithTimeout(statusBatch.commit(), 8000);
      logEvent('FIREBASE_MANUAL_SEED', 'Successfully seeded 29 workplace statuses in batch.');

      setSeedingResult('성공적으로 29개 기본 사업장 정보 및 초기 현황 데이터 시딩(배치 커밋)을 클라우드 원격지에 안전하게 배치 처리 완료했습니다!');
    } catch (err: any) {
      console.error('Manual seeding failed:', err);
      setErrorMessage('수동 시딩 실행 중 에러가 발생했습니다: ' + (err?.message || err));
    } finally {
      setIsSeeding(false);
    }
  };

  // 3. 관리자 컬렉션 대상 정의 (실제 활용 컬렉션 및 레거시 대비 컬렉션 일체 포함)
  const allTargetCollections = useMemo(() => [
    'inspections',
    'improvement_actions',
    'user_accounts',
    'workplace_status',
    'checklist_templates',
    'users',
    'workplaces',
    'evaluationPeriods',
    'checklistTemplates',
    'checklistCategories',
    'checklistItems',
    'inspectionAnswers',
    'correctiveActions',
    'actionHistory',
    'riskControlPhotos',
    'correctiveActionPhotos',
    'migrationLogs'
  ], []);

  /**
   * @function checkFirebaseConnection
   * @description 파이어베이스 접속 감지 기능을 기동하여 온라인 여부를 확인합니다.
   */
  const checkFirebaseConnection = async () => {
    logFunctionCall('FirebaseDataManagement.checkFirebaseConnection');
    setConnectionStatus('testing');
    try {
      // 가벼운 읽기 테스트 진행
      const testCol = collection(db, 'user_accounts');
      await runWithTimeout(getDocs(query(testCol, limit(1))), 2000);
      setConnectionStatus('online');
      logEvent('FIREBASE_STATUS', 'Connection test succeeded.');
    } catch (e) {
      console.error('[CONNECTION_TEST] Failed:', e);
      setConnectionStatus('offline');
      logEvent('FIREBASE_STATUS', 'Connection test failed.', e);
    }
  };

  /**
   * @function checkPostgresConnection
   * @description PostgreSQL osh 스키마 원격 데이터베이스 연결 상태를 확인합니다.
   */
  const checkPostgresConnection = async () => {
    logFunctionCall('FirebaseDataManagement.checkPostgresConnection');
    setPostgresStatus('testing');
    try {
      const status = await checkPostgresStatus();
      setPostgresStatus(status.connected ? 'online' : 'offline');
    } catch (e) {
      console.error('[POSTGRES_HEALTH_CHECK] Failed:', e);
      setPostgresStatus('offline');
    }
  };

  /**
   * @function fetchCollectionCounts
   * @description 전체 타겟 컬렉션의 문서 건수를 Firestore count 쿼리(getCountFromServer)를 통해 최적화 조회합니다.
   */
  const fetchCollectionCounts = async () => {
    logFunctionCall('FirebaseDataManagement.fetchCollectionCounts');
    setLoadingCounts(true);
    setErrorMessage(null);
    const updatedCounts: Record<string, number> = {};

    try {
      for (const colName of allTargetCollections) {
        try {
          const colRef = collection(db, colName);
          const snapshot = await runWithTimeout(getCountFromServer(colRef), 2000);
          updatedCounts[colName] = snapshot.data().count;
        } catch (err: any) {
          // 컬렉션이 없거나 보안 규칙에 걸리면 0으로 간주하거나 권한에 따른 분기
          if (isQuotaExceededError(err)) {
            setErrorMessage('Firestore 사용량 한도를 초과하여 문서 개수를 불러오지 못했습니다.');
            updatedCounts[colName] = -2; // Quota Exceeded 표시용
          } else {
            console.warn(`Collection count skip or error for [${colName}]:`, err.message);
            updatedCounts[colName] = -1; // 미생성 혹은 권한 없음
          }
        }
      }
      setCounts(updatedCounts);
    } catch (e: any) {
      console.error('Counts fetch failed:', e);
    } finally {
      setLoadingCounts(false);
    }
  };

  /**
   * @function fetchDeletionLogs
   * @description 그간의 삭제 작업 이력 로그(adminDeletionLogs 컬렉션)를 조회합니다.
   */
  const fetchDeletionLogs = async () => {
    logFunctionCall('FirebaseDataManagement.fetchDeletionLogs');
    setLoadingLogs(true);
    try {
      const logsCol = collection(db, 'adminDeletionLogs');
      const snap = await runWithTimeout(getDocs(logsCol), 3000);
      const list: DeletionLog[] = [];
      snap.forEach(docSnap => {
        list.push({ id: docSnap.id, ...docSnap.data() } as DeletionLog);
      });
      // 최신순 정렬
      list.sort((a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime());
      setDeletionLogsList(list);
    } catch (err) {
      console.warn('Failed to load deletion logs (might not exist yet):', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  // 마운트 시 연결 확인 및 카운트 취합
  useEffect(() => {
    if (isAdminAuthorized) {
      checkFirebaseConnection();
      checkPostgresConnection();
      fetchCollectionCounts();
      fetchDeletionLogs();
    }
  }, [isAdminAuthorized]);

  /**
   * @description 선택한 삭제 범위에 포함될 구체적인 컬렉션 리스트 및 설명을 가이드합니다.
   */
  const scopeDetails = useMemo(() => {
    logFunctionCall('FirebaseDataManagement.scopeDetails', { selectedScope });
    switch (selectedScope) {
      case 'ALL':
        return {
          title: '전체 앱 데이터 초기화 및 삭제',
          collections: allTargetCollections.filter(c => c !== 'adminDeletionLogs'),
          description: '로그 및 백업 추적 컬렉션을 제외한 SAFETY GUARDIANS의 모든 Firestore 컬렉션 및 관련 첨부 파일이 영구 삭제됩니다. (시스템 초기 부팅 데이터 구축 전 상태로 회귀)',
          impact: '매우 높음 (모든 사용자 계정, 점검 이력, 사진 등 일체 소멸)'
        };
      case 'MIGRATION':
        return {
          title: '마이그레이션 이력 및 이관 데이터 삭제',
          collections: ['migrationLogs'],
          description: '외부 시스템 마이그레이션 연동 데이터, 또는 migratedAt 플래그나 migrationId를 소지하고 생성된 문서를 필터링하여 일선 삭제 처리합니다.',
          impact: '보통 (마이그레이션된 테스트 데이터 정리 목적)'
        };
      case 'INSPECTIONS':
        return {
          title: '점검 이력 기록만 전체 삭제',
          collections: ['inspections', 'inspectionAnswers', 'correctiveActions', 'actionHistory', 'riskControlPhotos', 'correctiveActionPhotos'],
          description: '현장에서 수집된 원격 안전 점검기록(inspections) 및 이에 소속된 하위 체크리스트 결과값, 피드백 일체를 제거합니다.',
          impact: '높음 (점검 보고서 및 모바일 결재 기록 전체 삭제)'
        };
      case 'TEMPLATES':
        return {
          title: '체크리스트 표준 평가 문항 마스터 데이터 삭제',
          collections: ['evaluationPeriods', 'checklistTemplates', 'checklistCategories', 'checklistItems', 'checklist_templates'],
          description: '점검 기준표 문항 설계 데이터 및 분기 관리 설정값을 초기화합니다. 삭제 시 화면에서 평가표를 로드할 수 없습니다.',
          impact: '높음 (기준표가 삭제되므로 점검 입력이 일시 중단됨)'
        };
      case 'WORKPLACES':
        return {
          title: '사업장 데이터 초기화',
          collections: ['workplaces', 'workplace_status'],
          description: '사업장 기초 정보 및 현장 인원 배치 현황 등의 셋업 문서를 클라우드에서 제거합니다.',
          impact: '보통 (사업장 현황 재업로드 필요)'
        };
      case 'IMPROVEMENTS':
        return {
          title: '개선조치 및 시정 피드백 데이터 삭제',
          collections: ['correctiveActions', 'actionHistory', 'correctiveActionPhotos', 'improvement_actions'],
          description: '지적사항 조치 지시서 및 점검 결과로 발행된 개선 조치 활동 기록만을 소거합니다.',
          impact: '보통 (개선 권고 및 조치 완료 이력 리셋)'
        };
      case 'PHOTOS':
        return {
          title: '원격 저장소 첨부사진 파일만 전체 삭제',
          collections: ['riskControlPhotos', 'correctiveActionPhotos'],
          description: '점검에 수반된 위해요인 사진 및 개선조치 첨부파일을 Firebase Storage 버킷 경로에서 일괄 제거하고 Firestore의 URL을 널링 처리합니다.',
          impact: '보통 (용량 정리 목적, 문서는 유지되나 사진 엑박 처리)'
        };
      case 'PERIOD':
        return {
          title: `특정 기간 내 데이터 선별 삭제 (${startDate || '미지정'} ~ ${endDate || '미지정'})`,
          collections: ['inspections', 'improvement_actions'],
          description: '지정한 시작일과 종료일자 사이에 등록 완료된 점검표 문서 및 관련 개선 사항들을 지정 소거합니다.',
          impact: '보통 (특정 분기 또는 과거 테스트 분기 데이터 클렌징)'
        };
      case 'WORKPLACE':
        const wpName = WORKPLACES.find(w => w.id === selectedWorkplaceId)?.name || '지정되지 않음';
        return {
          title: `특정 사업장 데이터 선별 삭제 (${wpName})`,
          collections: ['inspections', 'improvement_actions', 'workplace_status'],
          description: '선택한 특정 사업장과 연동되어 생성된 모든 점검 이력, 피드백, 인원 정보 데이터만을 정밀 추적하여 격리 삭제합니다.',
          impact: '보통 (지정 현장 데이터 리셋)'
        };
      default:
        return {
          title: '알 수 없는 삭제 유형',
          collections: [],
          description: '',
          impact: '없음'
        };
    }
  }, [selectedScope, startDate, endDate, selectedWorkplaceId, allTargetCollections]);

  /**
   * @function handleBackupDownload
   * @description 삭제 대상 컬렉션들의 문서를 일체 수집하여 클라이언트용 물리 JSON 파일 백업 다운로드를 단행합니다.
   *              백업을 받아야만 4단계 절차의 체크가 활성화되어 안전 저지선을 구축합니다.
   */
  const handleBackupDownload = async () => {
    logFunctionCall('FirebaseDataManagement.handleBackupDownload', { scope: selectedScope });
    setErrorMessage(null);
    setCurrentStepText('삭제 대상 데이터 백업 데이터 추출 중...');

    try {
      const backupPayload: Record<string, any> = {
        backupCreator: currentUser?.id || 'admin',
        backupCreatedAt: new Date().toISOString(),
        scope: selectedScope,
        targetCollections: scopeDetails.collections,
        details: {
          startDate: selectedScope === 'PERIOD' ? startDate : null,
          endDate: selectedScope === 'PERIOD' ? endDate : null,
          workplaceId: selectedScope === 'WORKPLACE' ? selectedWorkplaceId : null
        },
        data: {}
      };

      // 타겟 컬렉션별 순회 추출
      for (const colName of scopeDetails.collections) {
        try {
          const colRef = collection(db, colName);
          let qRef = query(colRef);

          // 기간 필터 조건 처리
          if (selectedScope === 'PERIOD' && (startDate || endDate)) {
            if (colName === 'inspections') {
              if (startDate) qRef = query(qRef, where('date', '>=', startDate));
              if (endDate) qRef = query(qRef, where('date', '<=', endDate));
            }
          }
          // 사업장 필터 조건 처리
          if (selectedScope === 'WORKPLACE' && selectedWorkplaceId) {
            const wpName = WORKPLACES.find(w => w.id === selectedWorkplaceId)?.name;
            if (colName === 'inspections') {
              qRef = query(qRef, where('workplaceId', '==', selectedWorkplaceId));
            } else if (colName === 'improvement_actions') {
              if (wpName) {
                qRef = query(qRef, where('workplaceName', '==', wpName));
              }
            } else if (colName === 'workplace_status') {
              qRef = query(qRef, where('id', '==', selectedWorkplaceId));
            }
          }

          const snapshot = await runWithTimeout(getDocs(qRef), 4000);
          const docList: any[] = [];
          snapshot.forEach(docSnap => {
            docList.push({
              _id: docSnap.id,
              ...docSnap.data()
            });
          });
          backupPayload.data[colName] = docList;
        } catch (colErr: any) {
          console.warn(`Backup read bypassed/failed for [${colName}]:`, colErr.message);
          backupPayload.data[colName] = { _error: colErr.message };
        }
      }

      // JSON 파일 로컬 다운로드 유도
      const jsonString = JSON.stringify(backupPayload, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      
      const now = new Date();
      const formatNum = (n: number) => String(n).padStart(2, '0');
      const timeStampStr = `${now.getFullYear()}${formatNum(now.getMonth() + 1)}${formatNum(now.getDate())}-${formatNum(now.getHours())}${formatNum(now.getMinutes())}${formatNum(now.getSeconds())}`;
      const fName = `safety-guardians-firebase-backup-${timeStampStr}.json`;

      const link = document.createElement('a');
      link.href = url;
      link.download = fName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setBackupFileName(fName);
      setBackupData(backupPayload);
      setBackupDownloaded(true);
      setCurrentStepText('');
      logEvent('ADMIN_BACKUP', `Database backup successfully exported: ${fName}`);
      alert(`백업 파일 다운로드가 시작되었습니다!\n파일명: ${fName}`);
    } catch (err: any) {
      console.error('Backup fail:', err);
      setErrorMessage(`백업 생성 중 오류가 발생했습니다: ${err.message}`);
      setCurrentStepText('');
    }
  };

  /**
   * @function executeDeletionProcedure
   * @description 다중 검증 관문을 통과한 실 삭제 시퀀스를 기동합니다.
   *              Batch 단위를 철저히 계산(최대 400건 단위 분할 커밋)하여 Firestore 자원 고갈 및 타임아웃을 안전하게 제어합니다.
   */
  const executeDeletionProcedure = async () => {
    logFunctionCall('FirebaseDataManagement.executeDeletionProcedure', {
      scope: selectedScope,
      localStorageOption
    });

    if (verificationText !== 'FIREBASE_DATA_DELETE' && verificationText !== 'FIREBASE 데이터 삭제') {
      alert('확인 문구를 정확히 입력해주십시오.');
      return;
    }

    setIsDeleting(true);
    setDeletionProgress(5);
    setCurrentStepText('원격 삭제 명령 검증 및 인증 상태 검사 중...');
    setErrorMessage(null);
    setDeletionReport(null);

    let successDocsCount = 0;
    let failedDocsCount = 0;
    let successFilesCount = 0;
    let failedFilesCount = 0;
    let hasQuotaError = false;

    try {
      // 1. Storage 사진 파일 제거 시도 (선택 범위가 ALL, INSPECTIONS, PHOTOS, PERIOD, WORKPLACE 인 경우)
      const needStorageDelete = ['ALL', 'INSPECTIONS', 'PHOTOS', 'PERIOD', 'WORKPLACE'].includes(selectedScope);
      if (needStorageDelete) {
        setCurrentStepText('1/3. Firebase Storage 관련 첨부파일 격리 제거 시도 중...');
        setDeletionProgress(15);
        
        try {
          // Firebase Storage가 활성화 되어 있다면 메타데이터에서 탐지된 경로 삭제 시도
          const storage = getAppStorage();
          if (storage) {
            // 백업 데이터에서 사진 경로들 수집
            const inspectionPhotosList: string[] = [];
            
            // inspections 데이터가 백업되어 있으면 수집
            const inspectionsList = backupData?.data?.inspections || [];
            if (Array.isArray(inspectionsList)) {
              inspectionsList.forEach((insp: any) => {
                if (insp.photos && Array.isArray(insp.photos)) {
                  insp.photos.forEach((p: any) => {
                    if (p.storagePath) inspectionPhotosList.push(p.storagePath);
                  });
                }
              });
            }

            // correctiveActions 수집
            const correctiveList = backupData?.data?.correctiveActions || backupData?.data?.improvement_actions || [];
            if (Array.isArray(correctiveList)) {
              correctiveList.forEach((act: any) => {
                if (act.photoPath) inspectionPhotosList.push(act.photoPath);
                if (act.actionPhotoPath) inspectionPhotosList.push(act.actionPhotoPath);
              });
            }

            const uniquePaths = Array.from(new Set(inspectionPhotosList));
            logEvent('STORAGE_CLEANUP', `Attempting to delete ${uniquePaths.length} photos from Storage bucket`);

            for (const sPath of uniquePaths) {
              try {
                const fileRef = ref(storage, sPath);
                await runWithTimeout(deleteObject(fileRef), 1500);
                successFilesCount++;
              } catch (stErr: any) {
                console.warn(`Storage file delete failed or bypassed for path [${sPath}]:`, stErr.message);
                failedFilesCount++;
              }
            }
          } else {
            console.log("[STORAGE] Firebase Storage is not configured. Bypassing bucket files purge.");
          }
        } catch (storageOuterErr) {
          console.warn("Storage cleanup process skipped: Storage SDK initialized error.", storageOuterErr);
        }
      }

      setDeletionProgress(35);
      setCurrentStepText('2/3. Firestore 문서 대상 안전 일괄 격리 삭제 (Batch Processing) 시작...');

      // 2. Firestore 컬렉션별 문서 삭제 처리
      // 컬렉션당 배치 삭제 진행 (한 배치당 최대 400개 단위 안전 분할)
      for (let i = 0; i < scopeDetails.collections.length; i++) {
        const colName = scopeDetails.collections[i];
        
        // 진행률 업데이트 계산
        const progressChunk = 35 + Math.floor((i / scopeDetails.collections.length) * 55);
        setDeletionProgress(progressChunk);
        setCurrentStepText(`Firestore [${colName}] 컬렉션 문서 격리 삭제 중... (${i + 1}/${scopeDetails.collections.length})`);

        try {
          const colRef = collection(db, colName);
          let qRef = query(colRef);

          // 기간 필터 조건 처리
          if (selectedScope === 'PERIOD' && (startDate || endDate)) {
            if (colName === 'inspections') {
              if (startDate) qRef = query(qRef, where('date', '>=', startDate));
              if (endDate) qRef = query(qRef, where('date', '<=', endDate));
            }
          }
          // 사업장 필터 조건 처리
          if (selectedScope === 'WORKPLACE' && selectedWorkplaceId) {
            if (colName === 'inspections') {
              qRef = query(qRef, where('workplaceId', '==', selectedWorkplaceId));
            } else if (colName === 'improvement_actions') {
              const wpName = WORKPLACES.find(w => w.id === selectedWorkplaceId)?.name;
              if (wpName) {
                qRef = query(qRef, where('workplaceName', '==', wpName));
              }
            } else if (colName === 'workplace_status') {
              qRef = query(qRef, where('id', '==', selectedWorkplaceId));
            }
          }

          const snapshot = await runWithTimeout(getDocs(qRef), 4000);
          
          if (snapshot.empty) {
            console.log(`[DELETE] Collection [${colName}] is already empty. Skipping.`);
            continue;
          }

          // 배치 처리를 위해 문서 청킹
          const docsArray = snapshot.docs;
          const chunkSize = 400; // 최대 400개씩 분할 처리
          
          for (let idx = 0; idx < docsArray.length; idx += chunkSize) {
            const chunk = docsArray.slice(idx, idx + chunkSize);
            let retryCount = 0;
            const maxRetries = 2;
            let successBatch = false;

            while (retryCount <= maxRetries && !successBatch) {
              try {
                const batch = writeBatch(db);
                chunk.forEach(docSnap => {
                  batch.delete(doc(db, colName, docSnap.id));
                });
                
                await runWithTimeout(batch.commit(), 3000);
                successDocsCount += chunk.length;
                successBatch = true;
              } catch (batchErr: any) {
                if (isQuotaExceededError(batchErr)) {
                  hasQuotaError = true;
                  throw batchErr; // 쿼터 에러는 즉시 중단 전파
                }
                retryCount++;
                console.warn(`[RETRY] Batch commit failed (attempt ${retryCount}/${maxRetries}) for [${colName}]:`, batchErr);
                if (retryCount > maxRetries) {
                  failedDocsCount += chunk.length;
                }
              }
            }
          }

        } catch (colDelErr: any) {
          console.error(`Error deleting collection [${colName}]:`, colDelErr);
          if (isQuotaExceededError(colDelErr)) {
            hasQuotaError = true;
            throw colDelErr;
          }
        }
      }

      setDeletionProgress(90);
      setCurrentStepText('3/3. 로컬 브라우저 디스크(localStorage) 캐시 동시 정리 중...');

      // 3. 로컬 스토리지 클렌징 처리 옵션 기동
      if (localStorageOption === 'BOTH' || localStorageOption === 'LOCAL_ONLY') {
        const keysToClean = [
          'safety_guardians_inspections',
          'safety_guardians_checklist_templates',
          'safety_guardians_global_workplace_status',
          'safety_guardians_improvement_actions',
          'safety_guardians_quarters',
          'safety_guardians_firestore_quota_state_v2',
          'firestore_quota_exceeded',
          'draft_key_inspections'
        ];
        keysToClean.forEach(k => {
          localStorage.removeItem(k);
        });
        invalidateActionsCache();
        clearQuotaExceeded();
        logEvent('LOCAL_CLEANUP', 'Cleared related local storage cache successfully.');
      }

      // 4. Deletion Audit Log 등록 (adminDeletionLogs)
      // 전체 초기화 시에도 삭제 기록은 추적 가능하도록 Firestore에 격리 단독 저장 시도
      try {
        const logsCol = collection(db, 'adminDeletionLogs');
        const logId = `DELLOG-${Date.now()}`;
        const newLog: DeletionLog = {
          id: logId,
          executedBy: auth.currentUser?.email || currentUser?.id || 'admin',
          executedAt: new Date().toISOString(),
          deleteScope: selectedScope,
          targetCollections: scopeDetails.collections,
          targetWorkplaceId: selectedScope === 'WORKPLACE' ? selectedWorkplaceId : null,
          targetDateRange: selectedScope === 'PERIOD' ? { start: startDate, end: endDate } : null,
          deletedDocumentCount: successDocsCount,
          deletedStorageFileCount: successFilesCount,
          failedDocumentCount: failedDocsCount,
          failedStorageFileCount: failedFilesCount,
          backupFileName: backupFileName || 'N/A',
          status: failedDocsCount > 0 ? 'PARTIAL_FAILED' : 'SUCCESS',
          errorMessage: null
        };

        // setDoc으로 안전 등록
        await runWithTimeout(setDoc(doc(db, 'adminDeletionLogs', logId), newLog), 2000);
        logEvent('ADMIN_LOG_WRITE', `Created audit log for deletion event [${logId}]`);
      } catch (logErr) {
        console.warn('Failed to commit deletion log to Firestore (highly likely offline or quota exhausted):', logErr);
      }

      setDeletionProgress(100);
      setCurrentStepText('완료');
      setDeletionReport({
        successDocs: successDocsCount,
        failedDocs: failedDocsCount,
        successFiles: successFilesCount,
        failedFiles: failedFilesCount,
        message: 'Firebase 데이터가 안전 요건에 부합하여 안전하게 소거되었습니다.',
        quotaExceeded: false
      });

      // 완료 후 카운트 새로고침 및 로그 새로고침
      fetchCollectionCounts();
      fetchDeletionLogs();

    } catch (err: any) {
      console.error('Core deletion runtime crash:', err);
      if (isQuotaExceededError(err) || hasQuotaError) {
        setDeletionReport({
          successDocs: successDocsCount,
          failedDocs: failedDocsCount,
          successFiles: successFilesCount,
          failedFiles: failedFilesCount,
          message: 'Firestore 사용량 한도를 초과하여 삭제를 중단했습니다. Firebase 사용량이 초기화된 후 다시 시도해주세요.',
          quotaExceeded: true
        });
        setErrorMessage('Firestore 사용량 한도 초과 (resource-exhausted). 자원 사용 한도가 리셋된 다음 날 기동해 주시기 바랍니다.');
      } else {
        setErrorMessage(`삭제 진행 도중 예외가 발생했습니다: ${err.message}`);
      }
    } finally {
      setIsDeleting(false);
      setShowConfirmModal(false);
      // 보안 폼 리셋
      setVerificationText('');
    }
  };

  /**
   * @function handleClearLocalOnly
   * @description 원격 DB는 건드리지 않고, 순수하게 현재 브라우저의 localStorage만 초기화하는 별도 통로입니다.
   */
  const handleClearLocalOnly = () => {
    logFunctionCall('FirebaseDataManagement.handleClearLocalOnly');
    const keysToClean = [
      'safety_guardians_inspections',
      'safety_guardians_checklist_templates',
      'safety_guardians_global_workplace_status',
      'safety_guardians_improvement_actions',
      'safety_guardians_quarters',
      'safety_guardians_firestore_quota_state_v2',
      'firestore_quota_exceeded'
    ];
    keysToClean.forEach(k => {
      localStorage.removeItem(k);
    });
    invalidateActionsCache();
    clearQuotaExceeded();
    alert('현재 브라우저의 SAFETY GUARDIANS 로컬 스토리지 캐시가 일체 정리되었습니다.\n새로고침 시 깨끗한 원본 데이터로 새로 시작합니다.');
    logEvent('LOCAL_ONLY_CLEAN', 'Local storage manually cleared.');
    window.location.reload();
  };

  /**
   * @function getAppStorage
   * @description Firebase Storage의 lazy initialization을 지원하여 무조건적인 충돌을 비껴갑니다.
   */
  const getAppStorage = () => {
    logFunctionCall('FirebaseDataManagement.getAppStorage');
    try {
      return getStorage();
    } catch (e) {
      console.warn("Storage is not configured or disabled in Firebase Project:", e);
      return null;
    }
  };

  // 비인가 사용자 진입 차단 가드 UI
  if (!isAdminAuthorized) {
    return (
      <div id="unauthorized-container" className="p-8 max-w-lg mx-auto mt-20 bg-rose-50 border border-rose-200 rounded-3xl text-center shadow-xl animate-fade-in">
        <ShieldAlert className="w-16 h-16 text-rose-500 mx-auto mb-4 animate-bounce" />
        <h2 className="text-xl font-bold text-rose-900 mb-2 font-sans">접근 제한 안내</h2>
        <p className="text-sm text-rose-700 leading-relaxed font-sans mb-6">
          관리자 권한이 필요한 메뉴입니다. <br />
          일반 사용자 또는 정해지지 않은 부서의 접근이 전면 차단되었습니다.
        </p>
        <button 
          id="unauthorized-back-btn"
          onClick={onClose}
          className="py-2 px-6 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-bold transition-all shadow-sm"
        >
          돌아가기
        </button>
      </div>
    );
  }

  return (
    <div id="firebase-management-container" className="max-w-7xl mx-auto p-4 sm:p-6 lg:p-8 animate-fade-in">
      
      {/* 1. 상단 타이틀 바 및 닫기 버튼 */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-slate-200 pb-5 mb-6 gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-rose-500/10 rounded-xl text-rose-600">
              <Database className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 font-sans tracking-tight">Firebase 데이터 관리 제어판</h1>
          </div>
          <p className="text-xs text-slate-500 mt-1.5 font-sans leading-relaxed">
            원격 Firestore 클라우드 및 Storage 스토리지의 정밀 비우기, 백업 처리, Quota 고갈 문제 해결을 위한 관리자 특별 권한 툴킷입니다.
          </p>
        </div>
        <button
          id="btn-close-panel"
          onClick={onClose}
          className="inline-flex items-center gap-1 py-2 px-4 border border-slate-300 hover:bg-slate-50 rounded-xl text-xs font-semibold text-slate-700 transition-all shadow-sm"
        >
          <X className="w-3.5 h-3.5" />
          닫기
        </button>
      </div>

      {/* 2. 클라우드 연결 인프라 실시간 상태 카드 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        
        {/* 카드 A: Firebase 상태 */}
        <div className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={`p-3 rounded-2xl ${
              connectionStatus === 'online' ? 'bg-emerald-50 text-emerald-600' :
              connectionStatus === 'offline' ? 'bg-rose-50 text-rose-600' : 'bg-amber-50 text-amber-600'
            }`}>
              <Database className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-bold block tracking-wider uppercase font-mono">Firebase Status</span>
              <span className="text-sm font-bold text-slate-800 font-sans block mt-0.5">
                {connectionStatus === 'online' ? 'Firestore 온라인' :
                 connectionStatus === 'offline' ? '오프라인 격리' : '접속 점검 중...'}
              </span>
            </div>
          </div>
          <div>
            <button
              id="btn-retest-connection"
              onClick={checkFirebaseConnection}
              className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-500 transition-colors cursor-pointer"
              title="연결 재시험"
            >
              <RefreshCw className="w-4 h-4 animate-spin-hover" />
            </button>
          </div>
        </div>

        {/* 카드 B: PostgreSQL 상태 */}
        <div className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={`p-3 rounded-2xl ${
              postgresStatus === 'online' ? 'bg-indigo-50 text-indigo-600' :
              postgresStatus === 'offline' ? 'bg-rose-50 text-rose-600' : 'bg-amber-50 text-amber-600'
            }`}>
              <Server className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-bold block tracking-wider uppercase font-mono">PostgreSQL Status</span>
              <span className="text-sm font-bold text-slate-800 font-sans block mt-0.5">
                {postgresStatus === 'online' ? 'osh 스키마 온라인' :
                 postgresStatus === 'offline' ? '서버 응답 없음' : '연결 확인 중...'}
              </span>
            </div>
          </div>
          <div>
            <button
              id="btn-retest-postgres"
              onClick={checkPostgresConnection}
              className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-500 transition-colors cursor-pointer"
              title="PostgreSQL 연결 재시험"
            >
              <RefreshCw className="w-4 h-4 animate-spin-hover" />
            </button>
          </div>
        </div>

        {/* 카드 C: 스토리지 미디어 상태 */}
        <div className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-violet-50 text-violet-600 rounded-2xl">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-bold block tracking-wider uppercase font-mono">Firebase Storage</span>
              <span className="text-sm font-bold text-slate-800 font-sans block mt-0.5">
                현장 사진 첨부 스토리지
              </span>
            </div>
          </div>
          <span className="text-xs px-2.5 py-1 font-bold text-indigo-700 bg-indigo-50 border border-indigo-200/50 rounded-full font-sans">
            연동 대기
          </span>
        </div>

        {/* 카드 D: 스피디 데이터 퍼지 경고 */}
        <div className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-rose-50 text-rose-600 rounded-2xl">
              <ShieldAlert className="w-5 h-5 text-rose-500" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 font-bold block tracking-wider uppercase font-mono">ADMIN PRIVILEGE</span>
              <span className="text-sm font-bold text-slate-800 font-sans block mt-0.5 text-rose-600">
                주의: 영구 격리 삭제
              </span>
            </div>
          </div>
        </div>

      </div>

      {/* 점검 답변 긴급 복구 콘솔 카드 */}
      <div className="bg-gradient-to-r from-emerald-900 to-teal-900 rounded-3xl p-6 shadow-md mb-8 text-white relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="p-3.5 bg-emerald-800/80 border border-emerald-700/60 text-emerald-300 rounded-2xl">
              <RotateCcw className="w-7 h-7" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-extrabold font-sans">
                  점검표 원본 답변 긴급 진단 및 복구 도구
                </h3>
                <span className="text-[10px] font-mono font-bold bg-emerald-500/30 text-emerald-300 border border-emerald-400/30 px-2 py-0.5 rounded-full">
                  READ-ONLY DIAGNOSTIC
                </span>
              </div>
              <p className="text-xs text-emerald-100/80 mt-1 font-sans">
                유실된 점검표의 평가등급(우수/보통/미흡) 원본 데이터를 Firestore, IndexedDB, Revision History에서 정밀 추적하고 무손실 복구합니다.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowRecoveryModal(true)}
            className="py-3 px-5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs rounded-xl shadow-lg shadow-emerald-950/40 transition-all flex items-center gap-2 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-4 h-4" />
            <span>점검 답변 긴급 복구 콘솔 열기</span>
          </button>
        </div>
      </div>

      {/* 점검 목록 Summary 컬렉션 구축 (Summary Rebuild Tool) 카드 */}
      <div className="bg-white border border-indigo-200/90 rounded-3xl p-6 shadow-sm mb-8 relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3.5">
            <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl border border-indigo-100">
              <Zap className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-extrabold text-slate-900 font-sans">
                  ⚡ 점검 목록 Summary 컬렉션 구축 (Summary Rebuild Tool)
                </h3>
                <span className="text-[10px] font-mono font-bold bg-indigo-100 text-indigo-800 px-2.5 py-0.5 rounded-full">
                  READS & LISTEN OPTIMIZER
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 font-sans">
                대용량 원본 <code className="text-indigo-600 font-bold">inspections</code>(문항/사진/서명)로부터 경량 요약본 <code className="text-indigo-600 font-bold">inspection_summaries</code>를 50건 단위 배치로 일괄 구축합니다. (원본 100% 읽기 전용 보존)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={handleCheckSummaryStats}
              disabled={loadingSummaryStats || isRebuildingSummaries}
              className="py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
            >
              {loadingSummaryStats ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5 text-slate-600" />}
              <span>현황 점검</span>
            </button>

            <button
              type="button"
              onClick={handleRunRebuildSummaries}
              disabled={isRebuildingSummaries}
              className="py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-extrabold rounded-xl flex items-center gap-1.5 shadow-md shadow-indigo-200 transition-all cursor-pointer disabled:opacity-50"
            >
              {isRebuildingSummaries ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-amber-300" />}
              <span>{isRebuildingSummaries ? 'Summary 구축 진행 중...' : 'Summary 일괄 생성 실행'}</span>
            </button>
          </div>
        </div>

        {/* 통계 및 진행 상태 영역 */}
        <div className="pt-4 space-y-4">
          {summaryStats && (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl">
                <span className="text-[11px] font-bold text-slate-500">원본 inspections 문서수</span>
                <p className="text-lg font-black text-slate-800 mt-0.5">{summaryStats.inspectionsCount} <span className="text-xs font-normal text-slate-400">건</span></p>
              </div>
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl">
                <span className="text-[11px] font-bold text-slate-500">경량 inspection_summaries 문서수</span>
                <p className="text-lg font-black text-indigo-600 mt-0.5">{summaryStats.summariesCount} <span className="text-xs font-normal text-slate-400">건</span></p>
              </div>
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl sm:col-span-2 md:col-span-1">
                <span className="text-[11px] font-bold text-slate-500">요약본 구축 일치율</span>
                <p className="text-lg font-black text-emerald-600 mt-0.5">
                  {summaryStats.inspectionsCount > 0 
                    ? `${Math.min(100, Math.round((summaryStats.summariesCount / summaryStats.inspectionsCount) * 100))}%` 
                    : '100%'}
                </p>
              </div>
            </div>
          )}

          {/* 프로그레스 바 */}
          {isRebuildingSummaries && rebuildProgress && (
            <div className="p-4 bg-indigo-50/80 border border-indigo-200 rounded-2xl space-y-2">
              <div className="flex justify-between text-xs font-bold text-indigo-900">
                <span>Summary 생성 진행 중 ({rebuildProgress.processed} / {rebuildProgress.total}건)</span>
                <span>{rebuildProgress.total > 0 ? Math.round((rebuildProgress.processed / rebuildProgress.total) * 100) : 0}%</span>
              </div>
              <div className="w-full h-2.5 bg-indigo-200/60 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-indigo-600 transition-all duration-300 rounded-full"
                  style={{ width: `${rebuildProgress.total > 0 ? (rebuildProgress.processed / rebuildProgress.total) * 100 : 0}%` }}
                />
              </div>
              {rebuildProgress.currentWorkplace && (
                <p className="text-[11px] text-indigo-700">현재 처리 중 사업장: {rebuildProgress.currentWorkplace}</p>
              )}
            </div>
          )}

          {/* 결과 안내 */}
          {rebuildResult && (
            <div className={`p-4 rounded-2xl border text-xs ${
              rebuildResult.success ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}>
              {rebuildResult.success ? (
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Summary 일괄 생성이 성공적으로 완료되었습니다! (총 {rebuildResult.total}건 처리, {rebuildResult.created}건 반영, {rebuildResult.failed}건 실패)</span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>Summary 생성 중 오류 발생: {rebuildResult.error}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Google Drive 클라우드 사진 업로드 연동 진단 콘솔 */}
      <div className="bg-white border border-indigo-200/80 rounded-3xl p-6 shadow-sm mb-8 relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-100">
              <Cloud className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 font-sans flex items-center gap-2">
                📁 Google Drive 연동 진단 및 제어 콘솔
                <span className="text-[10px] bg-emerald-100 text-emerald-800 font-mono font-bold px-2 py-0.5 rounded-full">
                  REST API v3
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                점검 사진 클라우드 업로드에 필요한 Google OAuth 2.0 및 루트 폴더 접근 권한을 단계별로 검증합니다.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={runGdriveDebug}
              disabled={loadingGdriveDebug}
              className="py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer"
            >
              {loadingGdriveDebug ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5 text-slate-600" />}
              <span>환경변수 점검</span>
            </button>

            <button
              type="button"
              onClick={runGdriveTestUpload}
              disabled={loadingGdriveTest}
              className="py-2 px-3.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              {loadingGdriveTest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              <span>연동 진단 실행</span>
            </button>

            <a
              href="/api/google-drive/oauth/start"
              target="_blank"
              rel="noreferrer"
              className="py-2 px-3 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-xs font-bold rounded-xl flex items-center gap-1 transition-all"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>OAuth 승인 재연결</span>
            </a>
          </div>
        </div>

        {/* 진단 결과 탭 및 영역 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-5">
          {/* 영역 1: 환경변수 설정 마운트 현황 */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-700 font-sans flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-indigo-500" />
                Vercel 환경변수 마운트 상태
              </span>
              {gdriveDebugData && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  gdriveDebugData.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                }`}>
                  {gdriveDebugData.ok ? '마운트 정상' : '설정 누락'}
                </span>
              )}
            </div>

            {gdriveDebugData ? (
              <div className="space-y-2 text-xs font-mono">
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2 bg-white rounded-xl border border-slate-200 flex justify-between items-center">
                    <span className="text-slate-500 font-sans">CLIENT_ID</span>
                    <span className={`font-bold ${gdriveDebugData.environment?.hasGoogleClientId ? 'text-emerald-600' : 'text-rose-500'}`}>
                      {gdriveDebugData.environment?.hasGoogleClientId ? '✓ OK' : '✗ MISSING'}
                    </span>
                  </div>
                  <div className="p-2 bg-white rounded-xl border border-slate-200 flex justify-between items-center">
                    <span className="text-slate-500 font-sans">CLIENT_SECRET</span>
                    <span className={`font-bold ${gdriveDebugData.environment?.hasGoogleClientSecret ? 'text-emerald-600' : 'text-rose-500'}`}>
                      {gdriveDebugData.environment?.hasGoogleClientSecret ? '✓ OK' : '✗ MISSING'}
                    </span>
                  </div>
                  <div className="p-2 bg-white rounded-xl border border-slate-200 flex justify-between items-center">
                    <span className="text-slate-500 font-sans">REFRESH_TOKEN</span>
                    <span className={`font-bold ${gdriveDebugData.environment?.hasGoogleRefreshToken ? 'text-emerald-600' : 'text-rose-500'}`}>
                      {gdriveDebugData.environment?.hasGoogleRefreshToken ? '✓ OK' : '✗ MISSING'}
                    </span>
                  </div>
                  <div className="p-2 bg-white rounded-xl border border-slate-200 flex justify-between items-center">
                    <span className="text-slate-500 font-sans">ROOT_FOLDER_ID</span>
                    <span className={`font-bold ${gdriveDebugData.environment?.hasGoogleDriveRootFolderId ? 'text-emerald-600' : 'text-rose-500'}`}>
                      {gdriveDebugData.environment?.hasGoogleDriveRootFolderId ? `✓ OK (${gdriveDebugData.values?.rootFolderIdLength || 0}자)` : '✗ MISSING'}
                    </span>
                  </div>
                </div>
                <div className="p-2 bg-white rounded-xl border border-slate-200 text-[11px] text-slate-600 truncate font-sans">
                  <strong>Redirect URI:</strong> {gdriveDebugData.values?.redirectUri || '기본값 적용 중'}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-400 font-sans">
                '환경변수 점검' 버튼을 누르면 서버 환경변수 마운트 여부를 안전하게 확인합니다.
              </p>
            )}
          </div>

          {/* 영역 2: 단계별 REST API 통신 및 업로드 진단 */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-700 font-sans flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-emerald-600" />
                Google Drive REST API 연동 및 업로드 진단
              </span>
              {gdriveTestResult && (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  gdriveTestResult.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                }`}>
                  {gdriveTestResult.ok ? '업로드 테스트 성공' : `실패: ${gdriveTestResult.failedStage || 'ERROR'}`}
                </span>
              )}
            </div>

            {gdriveTestResult ? (
              <div className="space-y-2 text-xs font-sans">
                {gdriveTestResult.ok ? (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2 text-emerald-900">
                    <div className="font-bold flex items-center gap-1.5 text-emerald-800 text-sm">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      Google Drive 진단 및 테스트 업로드 성공!
                    </div>
                    
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono bg-white/80 p-2.5 rounded-lg border border-emerald-100 text-slate-700">
                      <div>
                        <strong className="text-slate-500 font-sans block">연결된 Google 계정:</strong>
                        <span className="font-bold text-emerald-800">{gdriveTestResult.connectedAccount || gdriveTestResult.connectedUser?.emailAddress}</span>
                        {gdriveTestResult.connectedUser?.displayName && (
                          <span className="text-[10px] text-slate-500 ml-1 font-sans">({gdriveTestResult.connectedUser.displayName})</span>
                        )}
                      </div>
                      <div>
                        <strong className="text-slate-500 font-sans block">루트 폴더 이름/드라이브:</strong>
                        <span className="font-bold text-slate-800">{gdriveTestResult.rootFolder?.name || '루트 폴더'}</span>
                        <span className="text-[10px] ml-1 bg-indigo-50 text-indigo-700 px-1.5 py-0.2 rounded font-mono">
                          {gdriveTestResult.rootFolder?.isSharedDrive ? '공유 드라이브' : 'My Drive'}
                        </span>
                      </div>
                      <div>
                        <strong className="text-slate-500 font-sans block">루트 폴더 ID (접미사):</strong>
                        <span className="font-bold text-slate-700">...{gdriveTestResult.rootFolderIdSuffix || 'N/A'}</span>
                      </div>
                      <div>
                        <strong className="text-slate-500 font-sans block">접근 / 쓰기 권한:</strong>
                        <span className="font-bold text-emerald-700">✓ 정상 (canAddChildren)</span>
                      </div>
                    </div>

                    <div className="text-[10px] font-mono text-emerald-700 flex justify-between items-center pt-1 border-t border-emerald-100">
                      <span>테스트 파일 ID: {gdriveTestResult.testFileId || gdriveTestResult.fileId}</span>
                      <span>확인 시각: {new Date(gdriveTestResult.lastCheckedAt).toLocaleTimeString('ko-KR')}</span>
                    </div>
                  </div>
                ) : (
                  <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl space-y-2 text-rose-900">
                    <div className="font-bold flex items-center justify-between text-rose-800">
                      <div className="flex items-center gap-1.5">
                        <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>오류 코드: {gdriveTestResult.errorCode || '진단 실패'}</span>
                      </div>
                      <span className="text-[10px] bg-rose-100 text-rose-800 font-mono px-2 py-0.5 rounded-full font-bold">
                        단계: {gdriveTestResult.failedStage || 'UNKNOWN'}
                      </span>
                    </div>

                    <p className="text-xs text-rose-800 font-medium leading-relaxed bg-white/70 p-2.5 rounded-lg border border-rose-200">
                      {gdriveTestResult.message || '오류가 발생했습니다.'}
                    </p>

                    <div className="grid grid-cols-2 gap-2 text-[10px] font-mono text-rose-800">
                      <div>
                        <span className="text-rose-600 font-sans font-bold">연결 계정: </span>
                        <span>{gdriveTestResult.connectedAccount || '알 수 없음'}</span>
                      </div>
                      <div>
                        <span className="text-rose-600 font-sans font-bold">루트 폴더 ID (접미사): </span>
                        <span>...{gdriveTestResult.rootFolderIdSuffix || '????'}</span>
                      </div>
                    </div>

                    {gdriveTestResult.detail && (
                      <pre className="text-[10px] bg-rose-100/60 p-2 rounded-lg font-mono text-rose-900 max-h-24 overflow-y-auto whitespace-pre-wrap">
                        {typeof gdriveTestResult.detail === 'string' ? gdriveTestResult.detail : JSON.stringify(gdriveTestResult.detail, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-400 font-sans">
                '연동 진단 실행' 버튼을 누르면 Access Token 발급부터 루트 폴더 접근, _healthcheck 폴더 업로드까지 실시간 종합 점검합니다.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* 개선요청서 자동 생성 / 전수 재검사 제어 콘솔 */}
      <div className="bg-white border border-amber-200/80 rounded-3xl p-6 shadow-sm mb-8 relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-amber-50 text-amber-600 rounded-2xl border border-amber-100">
              <Sparkles className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 font-sans flex items-center gap-2">
                🔄 개선요청서 자동생성 및 전수 재검사 콘솔
                <span className="text-[10px] bg-amber-100 text-amber-800 font-mono font-bold px-2 py-0.5 rounded-full">
                  불량 / 보통+요구사항 자동판정
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                현장 점검기록 중 평가 결과가 "불량"이거나, "보통"이면서 "현장개선요구사항"이 작성된 문항을 분석하여 개선요청서를 동기화합니다.
              </p>
            </div>
          </div>

          <div>
            <button
              type="button"
              onClick={handleRescanAllInspections}
              disabled={isRescanning}
              className="py-2.5 px-4 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-extrabold rounded-xl flex items-center gap-2 shadow-sm transition-all cursor-pointer"
            >
              {isRescanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              <span>기존 점검 개선요청 대상 재검사</span>
            </button>
          </div>
        </div>

        {rescanResultText && (
          <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 font-medium">
            ✅ {rescanResultText}
          </div>
        )}
      </div>

      {/* 📊 Firestore 일일 사용량 및 70~90% 절감 효율 실시간 모니터링 카드 */}
      <div className="bg-white border border-sky-200/80 rounded-3xl p-6 shadow-sm mb-8 relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-sky-50 text-sky-600 rounded-2xl border border-sky-100">
              <Gauge className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 font-sans">
                  📊 Firestore 일일 사용량 및 최적화 절감 효율 실시간 모니터
                </h3>
                <span className="text-[10px] bg-sky-100 text-sky-800 font-mono font-bold px-2 py-0.5 rounded-full">
                  REALTIME USAGE TRACKER
                </span>
                {quotaState.isExceeded && (
                  <span className="text-[10px] bg-rose-100 text-rose-800 font-bold px-2 py-0.5 rounded-full border border-rose-200 animate-pulse">
                    ⚠️ 무료 Quota 한도 도달
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                TTL 캐싱, Promise Deduplication 및 Throttle 가드를 통해 실제 방어된 Read/Write 요청량과 절감율을 실시간으로 측정합니다.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {quotaState.isExceeded && (
              <button
                type="button"
                onClick={handleResetQuotaLock}
                className="py-2 px-3 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold rounded-xl border border-rose-200 flex items-center gap-1.5 transition-all cursor-pointer"
                title="수동으로 Quota 보호 락 해제"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Quota 잠금 해제</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleResetUsageStats}
              className="py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer"
              title="현재 세션의 측정 통계 초기화"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>통계 초기화</span>
            </button>
          </div>
        </div>

        {/* 4개 주요 지표 카드 */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-5">
          {/* 실제 Firestore Read */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4">
            <div className="flex items-center justify-between text-slate-500 text-xs font-semibold">
              <span>실제 Firestore Read</span>
              <Activity className="w-4 h-4 text-sky-500" />
            </div>
            <div className="text-2xl font-black text-slate-800 mt-2 font-mono">
              {usageSummary.totalReads.toLocaleString()} <span className="text-xs font-normal text-slate-400 font-sans">건</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 font-mono">
              무료 한도 (일 50,000건 중 {((usageSummary.totalReads / 50000) * 100).toFixed(1)}%)
            </div>
          </div>

          {/* 실제 Firestore Write */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4">
            <div className="flex items-center justify-between text-slate-500 text-xs font-semibold">
              <span>실제 Firestore Write</span>
              <Database className="w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-2xl font-black text-slate-800 mt-2 font-mono">
              {usageSummary.totalWrites.toLocaleString()} <span className="text-xs font-normal text-slate-400 font-sans">건</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 font-mono">
              무료 한도 (일 20,000건 중 {((usageSummary.totalWrites / 20000) * 100).toFixed(1)}%)
            </div>
          </div>

          {/* 캐시로 방어된 논리적 요청 */}
          <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-2xl p-4">
            <div className="flex items-center justify-between text-emerald-700 text-xs font-semibold">
              <span>캐시/Dedupe 방어량</span>
              <Zap className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-2xl font-black text-emerald-700 mt-2 font-mono">
              {(usageSummary.totalCacheHits + usageSummary.totalDedupedRequests).toLocaleString()} <span className="text-xs font-normal text-emerald-600 font-sans">건</span>
            </div>
            <div className="text-[11px] text-emerald-600 mt-1">
              캐시 히트 {usageSummary.totalCacheHits}건 + 중복제거 {usageSummary.totalDedupedRequests}건
            </div>
          </div>

          {/* 구조적 Read 절감율 */}
          <div className="bg-gradient-to-br from-sky-500 to-indigo-600 rounded-2xl p-4 text-white shadow-sm">
            <div className="flex items-center justify-between text-sky-100 text-xs font-semibold">
              <span>구조적 절감 효율</span>
              <TrendingDown className="w-4 h-4 text-white" />
            </div>
            <div className="text-2xl font-black mt-2 font-mono">
              {usageSummary.estimatedReductionRate}%
            </div>
            <div className="text-[11px] text-sky-100 mt-1 font-sans">
              최적화 전 예상 {usageSummary.totalLogicalRequests.toLocaleString()}건 대비
            </div>
          </div>
        </div>

        {/* 컬렉션별 세부 집계 테이블 */}
        <div className="mt-5 pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <BarChart3 className="w-3.5 h-3.5 text-slate-500" />
              컬렉션별 요청 내역 및 캐시 적중률
            </span>
            <span className="text-[11px] text-slate-400 font-mono">
              세션 시작: {new Date(usageSummary.sessionStartedAt).toLocaleTimeString('ko-KR')}
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                  <th className="py-2.5 px-3">컬렉션 / 리소스</th>
                  <th className="py-2.5 px-3 text-right">실제 Reads</th>
                  <th className="py-2.5 px-3 text-right">실제 Writes</th>
                  <th className="py-2.5 px-3 text-right">캐시 히트</th>
                  <th className="py-2.5 px-3 text-right">중복제거 방어</th>
                  <th className="py-2.5 px-3 text-right">절감 효율</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {Object.keys(usageSummary.byCollection).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-slate-400 text-xs">
                      현재 세션에서 아직 Firestore 호출 기록이 없습니다.
                    </td>
                  </tr>
                ) : (
                  Object.entries(usageSummary.byCollection || {}).map(([colName, colStat]: [string, any]) => {
                    const colLogical = (colStat?.reads || 0) + (colStat?.cacheHits || 0) + (colStat?.deduped || 0);
                    const colSavings = colLogical > 0 ? ((((colStat?.cacheHits || 0) + (colStat?.deduped || 0)) / colLogical) * 100).toFixed(1) : '0.0';
                    return (
                      <tr key={colName} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2 px-3 font-mono font-bold text-slate-800">
                          {colName}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-slate-700">
                          {(colStat?.reads || 0).toLocaleString()}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-slate-700">
                          {(colStat?.writes || 0).toLocaleString()}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-emerald-600 font-bold">
                          {(colStat?.cacheHits || 0).toLocaleString()}
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-indigo-600 font-bold">
                          {(colStat?.deduped || 0).toLocaleString()}
                        </td>
                        <td className="py-2 px-3 text-right font-mono">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            Number(colSavings) >= 70 ? 'bg-emerald-100 text-emerald-800' :
                            Number(colSavings) >= 30 ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-700'
                          }`}>
                            {colSavings}% 절감
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mb-8">
        
        {/* 3. 컬렉션별 원격지 카운트 상황 보드 (좌측 1칸) */}
        <div className="lg:col-span-1 bg-white border border-slate-200 rounded-3xl p-6 shadow-sm">
          <div className="flex justify-between items-center mb-4 pb-2 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-800 flex items-center gap-1.5 font-sans">
              <FileText className="w-4 h-4 text-indigo-500" />
              실시간 원격 Firestore 개수 상황
            </h3>
            <button
              id="btn-refresh-counts"
              disabled={loadingCounts}
              onClick={fetchCollectionCounts}
              className="text-xs text-indigo-600 hover:text-indigo-800 font-bold flex items-center gap-1"
            >
              {loadingCounts ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              갱신
            </button>
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed mb-4">
            Firestore 데이터 마스터 및 백업 테이블 목록입니다. 메타데이터 count API를 활용하여 쿼터를 안전하게 보호하며 집계했습니다.
          </p>

          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {allTargetCollections.map(colName => {
              const countVal = counts[colName];
              let isCore = ['inspections', 'improvement_actions', 'user_accounts', 'workplace_status', 'checklist_templates'].includes(colName);
              
              return (
                <div 
                  key={colName} 
                  className={`flex justify-between items-center p-2.5 rounded-xl text-xs transition-colors ${
                    isCore ? 'bg-indigo-50/40 border border-indigo-100/50' : 'bg-slate-50'
                  }`}
                >
                  <span className={`font-mono ${isCore ? 'font-bold text-slate-900' : 'text-slate-600'}`}>
                    {colName}
                    {isCore && <span className="ml-1 text-[9px] px-1 bg-indigo-100 text-indigo-700 rounded font-sans">핵심</span>}
                  </span>
                  <span className="font-bold text-right font-mono">
                    {loadingCounts ? (
                      <span className="text-slate-400">...</span>
                    ) : countVal === -1 ? (
                      <span className="text-slate-400">미생성</span>
                    ) : countVal === -2 ? (
                      <span className="text-rose-500">한도 초과</span>
                    ) : (
                      <span className="text-slate-800">{countVal}건</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="mt-5 p-3.5 bg-slate-50 border border-slate-200/60 rounded-2xl">
            <h4 className="text-[11px] font-bold text-slate-700 flex items-center gap-1 mb-1">
              <History className="w-3 h-3 text-slate-500" />
              이력 보존 안내
            </h4>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              <code className="bg-slate-200 px-1 rounded text-rose-600">adminDeletionLogs</code> 컬렉션은 지우기 작업 추적성 및 보안 규제 감사를 위하여 어떠한 전체 지우기 스코프에서도 보존 대상으로 존속합니다.
            </p>
          </div>
        </div>

        {/* 4. 본 제어 영역 및 다중 보안 확인 (우측 2칸) */}
        <div className="lg:col-span-2 space-y-6">
          
          {/* 영역 1: 데이터 삭제 범위 및 옵션 설계 */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm">
            <h3 className="text-base font-bold text-slate-900 mb-4 flex items-center gap-2 font-sans">
              <span className="w-1.5 h-4 bg-rose-500 rounded-full"></span>
              1단계: 삭제 또는 초기화 범위 선택
            </h3>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-5">
              {[
                { id: 'INSPECTIONS', label: '점검기록만 삭제', desc: '점검표 이력 전체' },
                { id: 'IMPROVEMENTS', label: '개선조치만 삭제', desc: '조치 지시서 및 내역' },
                { id: 'TEMPLATES', label: '평가문항만 삭제', desc: '체크리스트 표준안' },
                { id: 'WORKPLACES', label: '사업장 데이터만 삭제', desc: '사업소 셋업' },
                { id: 'MIGRATION', label: '이관 마이그레이션만 삭제', desc: '이관 테스트 리포트' },
                { id: 'PHOTOS', label: '사진 데이터만 삭제', desc: '저장소 첨부 미디어' },
                { id: 'PERIOD', label: '특정 기간만 삭제', desc: '날짜 지정 삭제' },
                { id: 'WORKPLACE', label: '특정 사업장만 삭제', desc: '현장 선별 정리' },
                { id: 'ALL', label: '전체 앱 데이터 삭제', desc: '마스터 리셋 (주의)' },
              ].map(opt => (
                <button
                  key={opt.id}
                  id={`scope-btn-${opt.id}`}
                  onClick={() => {
                    logFunctionCall('FirebaseDataManagement.selectScope', { id: opt.id });
                    setSelectedScope(opt.id as DeletionScope);
                    setBackupDownloaded(false); // 가변 범위 변경 시 백업 강제 재유도
                  }}
                  className={`p-3 rounded-2xl text-left border text-xs transition-all ${
                    selectedScope === opt.id
                      ? 'border-rose-500 bg-rose-50/50 ring-2 ring-rose-200 font-extrabold text-rose-900 shadow-sm'
                      : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50/50 text-slate-700'
                  }`}
                >
                  <span className="block font-bold">{opt.label}</span>
                  <span className="block text-[10px] text-slate-400 font-normal mt-0.5">{opt.desc}</span>
                </button>
              ))}
            </div>

            {/* 조건부 입력 양식: 기간 선택 */}
            {selectedScope === 'PERIOD' && (
              <div className="p-4 bg-amber-50/50 border border-amber-200/50 rounded-2xl flex flex-col sm:flex-row gap-4 items-center mb-5 animate-fade-in">
                <Calendar className="w-5 h-5 text-amber-500 shrink-0" />
                <div className="w-full grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 font-sans">시작일자</label>
                    <input 
                      type="date" 
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="w-full text-xs p-2 border border-slate-300 bg-white rounded-xl focus:ring-1 focus:ring-amber-400 outline-none font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1 font-sans">종료일자</label>
                    <input 
                      type="date" 
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-full text-xs p-2 border border-slate-300 bg-white rounded-xl focus:ring-1 focus:ring-amber-400 outline-none font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* 조건부 입력 양식: 사업장 선택 */}
            {selectedScope === 'WORKPLACE' && (
              <div className="p-4 bg-indigo-50/50 border border-indigo-200/50 rounded-2xl flex gap-4 items-center mb-5 animate-fade-in">
                <Building2 className="w-5 h-5 text-indigo-500 shrink-0" />
                <div className="w-full">
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 font-sans">정리 대상 사업장</label>
                  <select
                    value={selectedWorkplaceId}
                    onChange={(e) => setSelectedWorkplaceId(e.target.value)}
                    className="w-full text-xs p-2.5 border border-slate-300 bg-white rounded-xl outline-none focus:ring-1 focus:ring-indigo-400 font-sans"
                  >
                    <option value="">사업장을 선택해주세요...</option>
                    {WORKPLACES.map(wp => (
                      <option key={wp.id} value={wp.id}>{wp.name} ({wp.region})</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* 삭제 범위에 대한 정밀 미리보기 및 예상 영향 안내 */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4">
              <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5 mb-1.5 font-sans">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                삭제 실행 예상 미리보기 및 영향도 검토
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs mt-3">
                <div className="space-y-1.5">
                  <span className="text-[10px] text-slate-400 block font-sans">타겟 컬렉션 목록</span>
                  <div className="flex flex-wrap gap-1">
                    {scopeDetails.collections.map(c => (
                      <span key={c} className="px-1.5 py-0.5 bg-slate-200/80 rounded font-mono text-[9px] text-slate-700">
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <span className="text-[10px] text-slate-400 block font-sans">업무적 영향 등급</span>
                  <span className="font-bold text-rose-600 block">{scopeDetails.impact}</span>
                </div>
              </div>
              <p className="text-[10.5px] text-slate-500 mt-3.5 leading-relaxed font-sans bg-white p-2.5 border border-slate-200/60 rounded-xl">
                {scopeDetails.description}
              </p>
            </div>
          </div>

          {/* 영역 2: 브라우저 로컬 저장소 캐시 동시 정리 옵션 */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm">
            <h3 className="text-base font-bold text-slate-900 mb-4 flex items-center gap-2 font-sans">
              <span className="w-1.5 h-4 bg-rose-500 rounded-full"></span>
              2단계: 로컬 스토리지(localStorage) 정리 설계
            </h3>
            
            <p className="text-xs text-slate-500 leading-relaxed mb-4">
              원격지 Firebase 데이터를 소거하더라도 개별 브라우저 localCache에 예전 점검표가 잔존할 경우, 화면에 일시 재표기 되는 동기화 간섭을 일으킵니다. 이를 방지하는 추가 옵션입니다.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                { id: 'FIREBASE_ONLY', label: 'Firebase 원격만 삭제', desc: '로컬 장치 캐시는 그대로 보존' },
                { id: 'BOTH', label: 'Firebase + 로컬스토리지 정리', desc: '현재 기기의 캐시를 함께 완전 클렌징' },
                { id: 'LOCAL_ONLY', label: '현재 브라우저 캐시만 정리', desc: '원격은 건드리지 않고 브라우저만 리셋' }
              ].map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  id={`storage-opt-btn-${opt.id}`}
                  onClick={() => {
                    logFunctionCall('FirebaseDataManagement.selectLocalStorageOption', { id: opt.id });
                    setLocalStorageOption(opt.id as LocalStorageClearOption);
                  }}
                  className={`p-3 rounded-2xl text-left border text-xs transition-all ${
                    localStorageOption === opt.id
                      ? 'border-indigo-500 bg-indigo-50/50 ring-2 ring-indigo-100 font-extrabold text-indigo-900 shadow-sm'
                      : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50/50 text-slate-700'
                  }`}
                >
                  <span className="block font-bold">{opt.label}</span>
                  <span className="block text-[9.5px] text-slate-400 font-normal mt-0.5 leading-tight">{opt.desc}</span>
                </button>
              ))}
            </div>

            {localStorageOption === 'LOCAL_ONLY' && (
              <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 animate-fade-in">
                <p className="text-xs text-slate-500 leading-normal font-sans">
                  원격 Firestore를 안전하게 보호한 상태에서 현재 브라우저 기기에서 축적된 오프라인 데이터를 날리고 완전히 처음부터 시작하는 로컬 초기화 통로입니다.
                </p>
                <button
                  id="btn-clear-local-only"
                  onClick={handleClearLocalOnly}
                  className="py-2 px-4 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold shrink-0 transition-all shadow-sm"
                >
                  로컬 캐시 즉시 비우기
                </button>
              </div>
            )}
            
            <p className="text-[10px] text-slate-400 mt-2.5 font-sans">
              * 주의: 로컬스토리지 정리는 **현재 접속한 브라우저 기기 환경**에만 한정적으로 지워집니다.
            </p>
          </div>

          {/* 영역 2.5: 관리자 전용 기본 데이터 초기 구성 (시딩) */}
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 font-sans">
              <span className="w-1.5 h-4 bg-emerald-500 rounded-full"></span>
              2.5단계: 원격 기본 사업장 데이터 초기 시딩 (29개 사업장)
            </h3>
            <p className="text-xs text-slate-500 leading-normal font-sans">
              최초 시스템 런칭 또는 데이터 유실 시, 원격 Firestore 데이터베이스에 29개 표준 사업장 및 상세현황 포맷을 일괄 배치 전송(batch write)하여 구성합니다. 기존에 원격에 등록된 데이터는 손상되지 않고 보존됩니다.
            </p>
            
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 bg-slate-50 border border-slate-200 rounded-2xl">
              <div className="text-xs text-slate-600 font-sans">
                {seedingResult ? (
                  <span className="text-emerald-600 font-bold flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    {seedingResult}
                  </span>
                ) : (
                  <span>원격지에 기본 29개 사업장 및 현황 템플릿 정보를 일괄 시딩합니다.</span>
                )}
              </div>
              <button
                id="btn-manual-seed"
                type="button"
                onClick={handleManualSeeding}
                disabled={isSeeding || !isAdminAuthorized}
                className="py-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white disabled:bg-slate-300 rounded-xl text-xs font-bold shrink-0 transition-all shadow-sm flex items-center gap-1.5"
              >
                {isSeeding ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                기본 사업장 데이터 초기 구성
              </button>
            </div>
          </div>

          {/* 영역 3: 격리 삭제를 위한 다중 안전 확인 잠금 (Backups and Checks) */}
          {localStorageOption !== 'LOCAL_ONLY' && (
            <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-5">
              
              <h3 className="text-base font-bold text-slate-900 mb-2 flex items-center gap-2 font-sans">
                <span className="w-1.5 h-4 bg-rose-500 rounded-full"></span>
                3단계: 안전 소거를 위한 이중 잠금 검증
              </h3>

              {/* 자물쇠 1: 물리 백업 의무화 */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
                <div className="flex justify-between items-start">
                  <div className="flex items-start gap-3">
                    <div className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${
                      backupDownloaded ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                    }`}>
                      <Download className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 font-sans">안전 소거용 JSON 백업 파일 생성 및 저장</h4>
                      <p className="text-[10.5px] text-slate-500 mt-0.5 leading-normal font-sans">
                        실시간으로 컬렉션 내부 문서를 취합하여 다운로드합니다. 소실에 대비하여 외부에 안전하게 적재해 보관해 주십시오.
                      </p>
                    </div>
                  </div>
                  
                  <button
                    id="btn-download-backup"
                    onClick={handleBackupDownload}
                    className="py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-[11px] font-bold flex items-center gap-1 shrink-0 transition-all shadow-sm"
                  >
                    <Download className="w-3.5 h-3.5" />
                    백업 추출하기
                  </button>
                </div>

                {backupDownloaded && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-emerald-800 text-[11px] animate-fade-in font-sans">
                    <Check className="w-4 h-4 shrink-0" />
                    <div>
                      <span className="font-bold">백업 다운로드 인증 확인 완료!</span> <br />
                      파일명: <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-emerald-300 font-bold ml-1 text-[10px]">{backupFileName}</code>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="checkbox"
                    id="cb-backup-verify"
                    disabled={!backupDownloaded}
                    checked={backupVerified}
                    onChange={(e) => setBackupVerified(e.target.checked)}
                    className="w-4 h-4 rounded text-indigo-600 border-slate-300 focus:ring-indigo-400 cursor-pointer disabled:cursor-not-allowed"
                  />
                  <label 
                    htmlFor="cb-backup-verify"
                    className={`text-xs select-none font-sans cursor-pointer ${
                      backupDownloaded ? 'text-slate-700 font-bold' : 'text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    내려받은 백업 JSON 파일의 보관 안전성을 확인했으며 책임을 부담합니다. (백업 추출 시 체크 가능)
                  </label>
                </div>
              </div>

              {/* 자물쇠 2: 한글 인명 텍스트 서명 수기 입력 */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
                <div className="flex items-start gap-3">
                  <div className="p-1.5 bg-rose-100 text-rose-700 rounded-lg shrink-0 mt-0.5">
                    <Lock className="w-4 h-4" />
                  </div>
                  <div className="w-full">
                    <h4 className="text-xs font-bold text-slate-800 font-sans">실수 소거 방지용 승인 문자 직접 타이핑</h4>
                    <p className="text-[10.5px] text-slate-500 mt-0.5 leading-normal font-sans">
                      안전 지지선 해제를 위하여 아래 지정 문구를 빈칸 없이 완벽히 타이핑해 주십시오. (대소문자/띄어쓰기 엄수)
                    </p>
                    
                    <div className="mt-3 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                      <div className="bg-slate-200 text-slate-700 text-xs px-3 py-2 rounded-xl font-bold font-sans border border-slate-300">
                        FIREBASE 데이터 삭제
                      </div>
                      <input
                        type="text"
                        id="input-verification-text"
                        placeholder="이곳에 문구를 똑같이 입력해 주세요"
                        value={verificationText}
                        onChange={(e) => setVerificationText(e.target.value)}
                        className="flex-1 text-xs p-2.5 border border-slate-300 bg-white rounded-xl focus:ring-1 focus:ring-rose-400 outline-none font-sans font-bold"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* 격리 삭제 시동부 */}
              <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div className="text-xs text-slate-500 max-w-sm">
                  인증 잠금 검증 수칙이 모두 활성화되면 최종 소거 잠금이 기동되어 클라우드 리셋 명령 송출이 활성화됩니다.
                </div>
                
                <button
                  id="btn-trigger-deletion"
                  type="button"
                  disabled={!backupVerified || (verificationText !== 'FIREBASE 데이터 삭제' && verificationText !== 'FIREBASE_DATA_DELETE') || isDeleting}
                  onClick={() => {
                    logFunctionCall('FirebaseDataManagement.triggerDeletionConfirm');
                    setShowConfirmModal(true);
                  }}
                  className={`py-3 px-6 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-md ${
                    backupVerified && (verificationText === 'FIREBASE 데이터 삭제' || verificationText === 'FIREBASE_DATA_DELETE') && !isDeleting
                      ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-rose-200'
                      : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed shadow-none'
                  }`}
                >
                  <Trash2 className="w-4 h-4" />
                  선택한 원격 데이터 완전 소거 실행
                </button>
              </div>

            </div>
          )}

          {/* 삭제 실행 경과 실시간 시뮬레이터 및 프로그레스 뱃지 */}
          {(isDeleting || deletionProgress > 0) && (
            <div className="bg-slate-900 text-slate-100 rounded-3xl p-6 shadow-xl space-y-4 font-mono">
              <div className="flex justify-between items-center text-xs">
                <span className="text-rose-400 font-bold animate-pulse flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {isDeleting ? '원격 소거 트랜잭션 수동 폭격 진행 중...' : '클라우드 연쇄 삭제 트랙션 완료'}
                </span>
                <span className="font-bold text-amber-400">{deletionProgress}%</span>
              </div>

              {/* 진행 바 */}
              <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                <div 
                  className="bg-gradient-to-r from-rose-500 to-amber-500 h-full transition-all duration-300"
                  style={{ width: `${deletionProgress}%` }}
                ></div>
              </div>

              <div className="bg-slate-950 p-4 rounded-2xl text-[10.5px] leading-relaxed text-slate-300 space-y-1 max-h-48 overflow-y-auto">
                <p className="text-slate-500">[{new Date().toLocaleTimeString()}] 격리 캡슐 기동.</p>
                <p className="text-slate-400">&gt; Executing deletions for {selectedScope} ...</p>
                {currentStepText && <p className="text-amber-400 font-bold">&gt;&gt; {currentStepText}</p>}
                {deletionReport && (
                  <>
                    <p className="text-emerald-400 font-bold">&gt;&gt;&gt; {deletionReport.message}</p>
                    <p className="text-slate-400">&gt; Firestore 문서 삭제 수: <span className="text-white font-bold">{deletionReport.successDocs}건 성공</span> (실패: {deletionReport.failedDocs}건)</p>
                    <p className="text-slate-400">&gt; Storage 첨부사진 삭제 수: <span className="text-white font-bold">{deletionReport.successFiles}개 성공</span> (실패: {deletionReport.failedFiles}개)</p>
                  </>
                )}
                {errorMessage && <p className="text-rose-400 font-bold">&gt; Error: {errorMessage}</p>}
              </div>
            </div>
          )}

          {/* 최종 리포트 카드 결과 보드 */}
          {deletionReport && !isDeleting && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-3xl p-6 shadow-sm space-y-4 animate-fade-in font-sans">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-emerald-100 text-emerald-700 rounded-2xl">
                  <CheckCircle2 className="w-6 h-6 text-emerald-600" />
                </div>
                <div>
                  <h4 className="text-base font-bold text-emerald-950">초기화 및 완전 소거 프로세스 종결</h4>
                  <p className="text-xs text-emerald-700 mt-0.5">선택한 클라우드 영구 자산 삭제 및 인프라 정리가 최종 완료되었습니다.</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 bg-white/70 border border-emerald-200/50 p-4 rounded-2xl text-xs">
                <div>
                  <span className="text-slate-400 block font-sans">원격 문서 삭제 수량</span>
                  <span className="text-lg font-mono font-extrabold text-slate-900 block mt-0.5">{deletionReport.successDocs}건 성공</span>
                  {deletionReport.failedDocs > 0 && <span className="text-[10px] text-rose-500">({deletionReport.failedDocs}건 누락/실패)</span>}
                </div>
                <div>
                  <span className="text-slate-400 block font-sans">Storage 소거 완료 수량</span>
                  <span className="text-lg font-mono font-extrabold text-slate-900 block mt-0.5">{deletionReport.successFiles}개 완료</span>
                  {deletionReport.failedFiles > 0 && <span className="text-[10px] text-rose-500">({deletionReport.failedFiles}개 누락/실패)</span>}
                </div>
              </div>

              {deletionReport.quotaExceeded && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 leading-normal font-sans">
                  <span className="font-extrabold block mb-1">Firestore Quota 제한 감지 알림</span>
                  Firestore 일일 무료 쓰기 한도(20K Writes)가 모두 고갈되어 삭제 작업이 중도 보호 차단되었을 확률이 있습니다. 자세한 한도 복원은 익일 오전 09:00 이후 리셋됩니다.
                </div>
              )}

              <button
                id="btn-report-ok"
                onClick={() => setDeletionReport(null)}
                className="py-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm"
              >
                리포트 확인 완료
              </button>
            </div>
          )}

        </div>

      </div>

      {/* 5. 하단 이력 로그 테이블 (adminDeletionLogs 컬렉션 수집 데이터 시각화) */}
      <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm">
        <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2 mb-4 pb-2 border-b border-slate-100 font-sans">
          <History className="w-4 h-4 text-slate-600" />
          Firebase 완전 소거 및 초기화 작업 로그 이력 (Audit Logs)
        </h3>

        {loadingLogs ? (
          <div className="p-12 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
            삭제 이력 보드를 갱신 중...
          </div>
        ) : deletionLogsList.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-400 font-sans">
            기록된 삭제 실행 이력이 아직 존재하지 않습니다.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-400 font-bold bg-slate-50/50">
                  <th className="p-3 font-sans">작업 일자</th>
                  <th className="p-3 font-sans">실행 지휘자</th>
                  <th className="p-3 font-sans">삭제 범위</th>
                  <th className="p-3 font-sans">대상 컬렉션 목록</th>
                  <th className="p-3 font-sans text-right">문서 삭제수</th>
                  <th className="p-3 font-sans text-right">파일 삭제수</th>
                  <th className="p-3 font-sans">백업 증빙</th>
                  <th className="p-3 font-sans text-center">결과 상태</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deletionLogsList.map(item => (
                  <tr key={item.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="p-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(item.executedAt).toLocaleString()}
                    </td>
                    <td className="p-3 font-sans font-bold text-slate-700 whitespace-nowrap">
                      {item.executedBy}
                    </td>
                    <td className="p-3 font-sans">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                        {item.deleteScope}
                      </span>
                    </td>
                    <td className="p-3 font-mono text-[10px] text-slate-500 max-w-xs truncate" title={item.targetCollections.join(', ')}>
                      {item.targetCollections.join(', ')}
                    </td>
                    <td className="p-3 font-mono font-bold text-right text-slate-800 whitespace-nowrap">
                      {item.deletedDocumentCount}건
                      {item.failedDocumentCount > 0 && <span className="text-rose-500 block text-[9px] font-normal">({item.failedDocumentCount} 실패)</span>}
                    </td>
                    <td className="p-3 font-mono font-bold text-right text-slate-800 whitespace-nowrap">
                      {item.deletedStorageFileCount}개
                    </td>
                    <td className="p-3 font-sans text-[10px] text-slate-400 max-w-[120px] truncate" title={item.backupFileName}>
                      {item.backupFileName}
                    </td>
                    <td className="p-3 text-center whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                        item.status === 'SUCCESS' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'
                      }`}>
                        <span className={`w-1 h-1 rounded-full ${item.status === 'SUCCESS' ? 'bg-emerald-500' : 'bg-amber-500'}`}></span>
                        {item.status === 'SUCCESS' ? '이상 소거 완료' : '일부 실패 포함'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 6. 최종 팝업 확인용 이중 승인 모달 대화상자 */}
      {showConfirmModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-[9999] animate-fade-in">
          <div className="bg-white border border-slate-200 max-w-md w-full rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="p-2 bg-rose-50 rounded-2xl">
                <ShieldAlert className="w-6 h-6 text-rose-500 animate-bounce" />
              </div>
              <h4 className="text-base font-extrabold text-slate-900">클라우드 트랜잭션 최종 격침 확인</h4>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed font-sans">
              이 작업은 즉각적이며 되돌릴 수 없습니다. <br />
              선택하신 <span className="font-extrabold text-rose-600">[{selectedScope}]</span> 범위 내의 모든 Firebase 데이터가 클라우드 원격 저장소에서 즉시 영구 삭제처리됩니다. 정말 계속하시겠습니까?
            </p>

            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-[10.5px] leading-relaxed text-rose-800 font-sans">
              <span className="font-extrabold block mb-0.5">경고 문건</span>
              작성 중인 체크리스트, 최종 저장 보고서 문서, 미디어 사진 패널이 지워지며 타 기기 브라우저 사용자들도 해당 점검 정보 조회가 원천적으로 불가능해집니다.
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                id="btn-confirm-delete-cancel"
                onClick={() => setShowConfirmModal(false)}
                className="py-2 px-4 border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-all shadow-sm"
              >
                취소하기
              </button>
              <button
                id="btn-confirm-delete-execute"
                onClick={executeDeletionProcedure}
                className="py-2 px-5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-extrabold transition-all shadow-md shadow-rose-200"
              >
                영구 삭제 단행
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 점검 답변 긴급 복구 모달 */}
      {showRecoveryModal && (
        <InspectionAnswerRecoveryModal
          db={db}
          currentUser={currentUser}
          onClose={() => setShowRecoveryModal(false)}
          onRecoverySuccess={() => {
            fetchCollectionCounts();
          }}
        />
      )}

    </div>
  );
}
