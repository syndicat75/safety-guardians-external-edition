/**
 * @file ChecklistVersionManager.tsx
 * @description 안전점검 웹앱의 평가문항 세트를 버전별(draft, active, archived)로 관리하고,
 *              관리자가 문항의 추가/수정/삭제/순서조정 및 CSV 일괄 업로드(오류 검증 및 미리보기 지원)를 수행할 수 있게 하며,
 *              버전 간의 정밀 비교 분석(Diff) 및 감사 로그(Audit Trail)를 실시간 모니터링하는 종합 어드민 컴포넌트입니다.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  Plus, 
  Trash2, 
  Edit, 
  Copy, 
  Check, 
  RotateCcw, 
  ShieldAlert, 
  FileCode, 
  CheckCircle2, 
  RefreshCw, 
  ListFilter, 
  AlertCircle,
  History,
  Sparkles,
  Layers,
  Database,
  Save,
  Trash,
  ArrowUpDown,
  FileSpreadsheet,
  ArrowRightLeft,
  X,
  FileText,
  Info,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { db } from '../utils/firebase';
import { collection, getDocs, doc, deleteDoc } from 'firebase/firestore';
import { 
  QuestionSetVersion, 
  QuestionDefinition, 
  QuestionChangeLog, 
  CurrentUser 
} from '../types';
import { APP_CONFIG } from '../config';
import { 
  getSavedQuestionSetVersions, 
  saveQuestionSetVersionToRemote, 
  syncQuestionSetVersionsFromRemote, 
  getActiveQuestionSetVersion, 
  createNewVersionDraft, 
  activateDraftVersion, 
  getQuestionChangeLogs, 
  recordQuestionChangeLog, 
  syncQuestionChangeLogsFromRemote, 
  validateCSVQuestions, 
  compareQuestionSetVersions,
  migrateLegacyInspections
} from '../utils/questionVersionService';
import PastTemplateRecoveryModal from './PastTemplateRecoveryModal';
import { RestoreTemplateResult } from '../utils/templateRecoveryService';
import { ChecklistItem } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { 
  trackFirestoreRead, 
  trackCacheHit, 
  trackDedupedRequest 
} from '../utils/firestoreUsageTracker';

// 점검에서 사용된 문항 ID 메모리 캐시 (15분 TTL & In-flight 디둡)
let usedQuestionIdsCache: Set<string> | null = null;
let lastQuestionUsageScanTime = 0;
const QUESTION_USAGE_CACHE_TTL = 15 * 60 * 1000; // 15분
let inFlightQuestionUsageScanPromise: Promise<Set<string>> | null = null;

interface ChecklistVersionManagerProps {
  currentUser: CurrentUser | null;
}

/**
 * 평가문항 버전 관리 메인 어드민 컴포넌트입니다.
 * 
 * @param {ChecklistVersionManagerProps} props - 컴포넌트 유저 정보 속성
 * @returns {React.JSX.Element} 버전 및 문항 관리 대시보드 마크업
 */
export default function ChecklistVersionManager({
  currentUser
}: ChecklistVersionManagerProps): React.JSX.Element {
  logFunctionCall('ChecklistVersionManager.Render');

  const isAdmin = currentUser?.role === 'admin';

  // --- 핵심 상태 관리 ---
  const [versions, setVersions] = useState<QuestionSetVersion[]>([]);
  const [activeVersionId, setActiveVersionId] = useState<string>('');
  const [changeLogs, setChangeLogs] = useState<QuestionChangeLog[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'questions' | 'compare' | 'logs' | 'migration'>('questions');

  // --- 마이그레이션 실행 상태 ---
  const [migrating, setMigrating] = useState<boolean>(false);
  const [migrationResult, setMigrationResult] = useState<{ success: boolean; migratedCount: number; message: string } | null>(null);

  // --- 조회 필터 상태 ---
  const [selectedCategory, setSelectedCategory] = useState<string>('');

  // --- 모달 제어 상태 ---
  const [isDraftModalOpen, setIsDraftModalOpen] = useState<boolean>(false);
  const [draftReason, setDraftReason] = useState<string>('');
  
  const [isPublishModalOpen, setIsPublishModalOpen] = useState<boolean>(false);
  const [publishReason, setPublishReason] = useState<string>('');

  const [isItemModalOpen, setIsItemModalOpen] = useState<boolean>(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionDefinition | null>(null);

  // 문항 편집 입력 필드
  const [formItemId, setFormItemId] = useState<string>('');
  const [formCategoryName, setFormCategoryName] = useState<string>('안전보건관리체계');
  const [formSubCategoryName, setFormSubCategoryName] = useState<string>('');
  const [formQuestionText, setFormQuestionText] = useState<string>('');
  const [formCriteria, setFormCriteria] = useState<string>('');
  const [formExcellentScore, setFormExcellentScore] = useState<number>(4);
  const [formNormalScore, setFormNormalScore] = useState<number>(2);
  const [formPoorScore, setFormPoorScore] = useState<number>(0);
  const [formDisplayOrder, setFormDisplayOrder] = useState<number>(1);

  // --- CSV 업로드 모달 관련 상태 ---
  const [isCSVModalOpen, setIsCSVModalOpen] = useState<boolean>(false);
  const [csvFileName, setCSVFileName] = useState<string>('');
  const [csvErrors, setCSVErrors] = useState<string[]>([]);
  const [csvWarnings, setCSVWarnings] = useState<string[]>([]);
  const [csvParsedList, setCSVParsedList] = useState<QuestionDefinition[]>([]);
  const [csvFileContent, setCSVFileContent] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // --- 버전 비교 탭 상태 ---
  const [compareSourceId, setCompareSourceId] = useState<string>('');
  const [compareTargetId, setCompareTargetId] = useState<string>('');
  const [compareDiffs, setCompareDiffs] = useState<any[]>([]);

  // --- 과거 50문항 평가표 복원 모달 상태 ---
  const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState<boolean>(false);

  /**
   * @function handleRecoveryComplete
   * @description 과거 50문항 복구 완료 시 최신 버전을 다시 불러옵니다.
   */
  const handleRecoveryComplete = async (result: RestoreTemplateResult, recoveredItems: ChecklistItem[]) => {
    logFunctionCall('ChecklistVersionManager.handleRecoveryComplete', { result, count: recoveredItems.length });
    setIsSyncing(true);
    try {
      const syncedVersions = await syncQuestionSetVersionsFromRemote(db);
      if (syncedVersions.length > 0) {
        setVersions(syncedVersions);
        if (result.versionId) {
          setActiveVersionId(result.versionId);
        } else {
          const activeVer = syncedVersions.find(v => v.status === 'active') || syncedVersions[0];
          setActiveVersionId(activeVer.id);
        }
      }
      const syncedLogs = await syncQuestionChangeLogsFromRemote(db);
      setChangeLogs(syncedLogs);
    } catch (e) {
      console.error(e);
    } finally {
      setIsSyncing(false);
    }
  };

  // --- 생애주기 최초 적재 ---
  useEffect(() => {
    logFunctionCall('ChecklistVersionManager.InitialLoadEffect');
    let active = true;

    const loadData = async () => {
      // 1. 로컬 버전 & 감사 로그 선행 로드
      const localVersions = getSavedQuestionSetVersions();
      const localLogs = getQuestionChangeLogs();

      if (active) {
        setVersions(localVersions);
        setChangeLogs(localLogs);
        if (localVersions.length > 0) {
          const activeVer = localVersions.find(v => v.status === 'active') || localVersions[0];
          setActiveVersionId(activeVer.id);
        }
      }

      // 2. 백엔드 Firestore 실시간 싱크다운
      setIsSyncing(true);
      try {
        const syncedVersions = await syncQuestionSetVersionsFromRemote(db);
        const syncedLogs = await syncQuestionChangeLogsFromRemote(db);

        if (active) {
          if (syncedVersions.length > 0) {
            setVersions(syncedVersions);
            const activeVer = syncedVersions.find(v => v.status === 'active') || syncedVersions[0];
            
            // 기존 선택 중인 아이디가 유효하다면 보존, 없으면 활성본 바인딩
            if (!activeVersionId || !syncedVersions.some(v => v.id === activeVersionId)) {
              setActiveVersionId(activeVer.id);
            }
          }
          if (syncedLogs.length > 0) {
            setChangeLogs(syncedLogs);
          }
        }
      } catch (err) {
        console.error('Failed to sync master checklists/logs from cloud:', err);
      } finally {
        if (active) setIsSyncing(false);
      }
    };

    loadData();

    return () => {
      active = false;
    };
  }, []);

  // --- 계산된 유즈메모 슬롯 ---
  const selectedVersion = useMemo(() => {
    return versions.find(v => v.id === activeVersionId) || null;
  }, [versions, activeVersionId]);

  const categories = useMemo(() => {
    if (!selectedVersion) return [];
    const set = new Set(selectedVersion.questions.map(q => q.categoryName));
    return Array.from(set);
  }, [selectedVersion]);

  const sortedQuestions = useMemo(() => {
    if (!selectedVersion) return [];
    let list = [...selectedVersion.questions];

    // 필터링
    if (selectedCategory) {
      list = list.filter(q => q.categoryName === selectedCategory);
    }

    // 순서 정렬 (displayOrder 오름차순)
    return list.sort((a, b) => a.displayOrder - b.displayOrder);
  }, [selectedVersion, selectedCategory]);

  // --- 이벤트 핸들러 대장 ---

  /**
   * 새로운 편집 초안(draft) 버전을 개설합니다.
   */
  const handleCreateDraft = async () => {
    logFunctionCall('ChecklistVersionManager.handleCreateDraft');
    if (!isAdmin) {
      alert('관리자 등급 계정만 개정 초안을 개설할 수 있습니다.');
      return;
    }
    if (!draftReason.trim()) {
      alert('개정 개설 사유를 명확히 기재해 주십시오.');
      return;
    }

    setIsSyncing(true);
    try {
      const draft = await createNewVersionDraft(
        db, 
        activeVersionId, 
        currentUser?.id || 'admin', 
        draftReason
      );

      // 리프레시 동반
      const synced = await syncQuestionSetVersionsFromRemote(db);
      setVersions(synced);
      setActiveVersionId(draft.id);
      setIsDraftModalOpen(false);
      setDraftReason('');
      alert(`성공적으로 새로운 개정 초안 [v${draft.version}] 이 작성되었습니다. 수정 사항을 반영한 뒤 게시해 주십시오.`);
    } catch (e) {
      console.error(e);
      alert('초안을 준비하는 도중 오류가 발생하였습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 준비된 초안을 정식 활성화('active') 배포하고 이전 활성 버전을 보관('archived') 전환합니다.
   */
  const handlePublishDraft = async () => {
    logFunctionCall('ChecklistVersionManager.handlePublishDraft');
    if (!selectedVersion || selectedVersion.status !== 'draft') {
      alert('오직 편집 완료된 [초안(draft)] 버전만 게시 활성화할 수 있습니다.');
      return;
    }
    if (!publishReason.trim()) {
      alert('정식 공표 및 적용 사유를 명확히 입력해 주십시오.');
      return;
    }

    setIsSyncing(true);
    try {
      await activateDraftVersion(
        db, 
        selectedVersion.id, 
        currentUser?.id || 'admin', 
        publishReason
      );

      const syncedVersions = await syncQuestionSetVersionsFromRemote(db);
      const syncedLogs = await syncQuestionChangeLogsFromRemote(db);
      
      setVersions(syncedVersions);
      setChangeLogs(syncedLogs);
      setIsPublishModalOpen(false);
      setPublishReason('');
      
      alert('성공적으로 새로운 평가문항 세트가 액티브 배포되었습니다. 이제 새로 생성되는 안전점검은 본 버전을 고정 적용합니다.');
    } catch (e) {
      console.error(e);
      alert('정식 게시 공표 중 시스템 오류가 발생했습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 해당 질문 문항이 과거 완료된 점검결과(Snapshot) 상에서 실질적으로 사용 중인 질문인지를 확인합니다.
   * 사용 중인 문항이면 DB 하드 삭제를 전면 불허하고, 논리적 비활성(isActive=false) 조치를 처방합니다.
   * 
   * [Firestore 읽기 최적화]:
   *  1. 로컬스토리지 점검 캐시 우선 탐색 (0 Read Fast-path)
   *  2. 15분 TTL 메모리 Set 캐시 적중 시 즉시 반환 (0 Read)
   *  3. In-flight 비동기 요청 중복 제거 (Deduplication)
   *  4. 불가피한 원격 조회 시에도 무제한 전수 Scan 대신 limit(60) 바운딩 쿼리 및 읽기량 추적
   */
  const checkIsQuestionUsedInInspections = async (itemId: string): Promise<boolean> => {
    logFunctionCall('ChecklistVersionManager.checkIsQuestionUsedInInspections', { itemId });
    
    // 1. 로컬스토리지 점검 캐시 우선 탐색 (0-Read Fast-path)
    try {
      const localInspectionsRaw = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
      if (localInspectionsRaw) {
        const localList = JSON.parse(localInspectionsRaw);
        if (Array.isArray(localList)) {
          const usedLocally = localList.some((rec: any) => {
            if (Array.isArray(rec.questionSnapshot) && rec.questionSnapshot.some((itm: any) => itm.itemId === itemId)) {
              return true;
            }
            if (Array.isArray(rec.items) && rec.items.some((itm: any) => itm.id === itemId)) {
              return true;
            }
            return false;
          });
          if (usedLocally) {
            trackCacheHit('inspections', 1, 'ChecklistVersionManager.checkIsQuestionUsedInInspections.localStorage');
            return true;
          }
        }
      }
    } catch (e) {
      console.warn('[ChecklistVersionManager] Failed to read local inspections cache:', e);
    }

    // 2. 15분 TTL 인메모리 캐시 확인
    const now = Date.now();
    if (usedQuestionIdsCache && (now - lastQuestionUsageScanTime < QUESTION_USAGE_CACHE_TTL)) {
      trackCacheHit('inspections', 1, 'ChecklistVersionManager.checkIsQuestionUsedInInspections.memoryCache');
      return usedQuestionIdsCache.has(itemId);
    }

    // 3. In-flight 요청 중복 방지 (Deduplication)
    if (inFlightQuestionUsageScanPromise) {
      trackDedupedRequest('inspections', 'ChecklistVersionManager.checkIsQuestionUsedInInspections');
      const set = await inFlightQuestionUsageScanPromise;
      return set.has(itemId);
    }

    // 4. 원격 바운딩 쿼리 실행 (전체 무제한 전수 스캔 차단)
    inFlightQuestionUsageScanPromise = (async () => {
      const set = new Set<string>();
      try {
        const { query, limit, orderBy } = await import('firebase/firestore');
        let snap;
        try {
          // 최근 생성된 60건으로 바운딩하여 전체 컬렉션 스캔 방지
          const q = query(
            collection(db, APP_CONFIG.FIRESTORE_COLLECTIONS.INSPECTIONS),
            orderBy('createdAt', 'desc'),
            limit(60)
          );
          snap = await getDocs(q);
        } catch {
          // 인덱스 부재 시 fallback limit(60) 바운딩 쿼리
          const fallbackQ = query(
            collection(db, APP_CONFIG.FIRESTORE_COLLECTIONS.INSPECTIONS),
            limit(60)
          );
          snap = await getDocs(fallbackQ);
        }

        trackFirestoreRead('inspections', snap.size, 'ChecklistVersionManager.checkIsQuestionUsedInInspections.bounded');

        snap.forEach(docSnap => {
          const rec = docSnap.data();
          if (Array.isArray(rec.questionSnapshot)) {
            rec.questionSnapshot.forEach((itm: any) => {
              if (itm?.itemId) set.add(itm.itemId);
            });
          }
          if (Array.isArray(rec.items)) {
            rec.items.forEach((itm: any) => {
              if (itm?.id) set.add(itm.id);
            });
          }
        });

        usedQuestionIdsCache = set;
        lastQuestionUsageScanTime = Date.now();
        return set;
      } catch (err) {
        console.error('Failed to query inspection references:', err);
        return set;
      } finally {
        inFlightQuestionUsageScanPromise = null;
      }
    })();

    const resultIds = await inFlightQuestionUsageScanPromise;
    return resultIds.has(itemId);
  };

  /**
   * 단일 문항을 삭제 또는 비활성화 처리합니다.
   * 
   * @param {string} itemId - 타겟 문항 ID
   */
  const handleDeleteQuestion = async (itemId: string) => {
    logFunctionCall('ChecklistVersionManager.handleDeleteQuestion', { itemId });
    if (!selectedVersion || selectedVersion.status !== 'draft') {
      alert('문항 편집 및 삭제는 오직 [초안(draft)] 상태인 버전에서만 수행 가능합니다.');
      return;
    }

    const confirmFirst = window.confirm('정말로 이 문항을 삭제하시겠습니까?');
    if (!confirmFirst) return;

    setIsSyncing(true);
    try {
      const isUsed = await checkIsQuestionUsedInInspections(itemId);
      const updatedQuestions = selectedVersion.questions.map(q => {
        if (q.itemId === itemId) {
          if (isUsed) {
            // 과거 이력 보존을 위해 soft deactivate
            logEvent('QUESTION_SOFT_DEACTIVE', `Deactivated itemId ${itemId} due to historical dependency`);
            alert('안내: 해당 문항은 과거 완료된 안전점검 대장에서 사용 이력이 조회되었습니다. 무결성 보존을 위해 완전 소거 대신 비활성(isActive: false) 처리를 부과합니다.');
            return { ...q, isActive: false };
          } else {
            // 미사용 문항은 하드웨어 제거
            return null;
          }
        }
        return q;
      }).filter(Boolean) as QuestionDefinition[];

      // displayOrder 가 중간에 빌 수 있으므로 오름차순으로 재조정 전산화
      const resortedQuestions = updatedQuestions
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .map((q, idx) => ({ ...q, displayOrder: idx + 1 }));

      const nextVersion: QuestionSetVersion = {
        ...selectedVersion,
        questions: resortedQuestions,
        createdAt: new Date().toISOString()
      };

      await saveQuestionSetVersionToRemote(db, nextVersion);
      
      const log: QuestionChangeLog = {
        id: `CHG_LOG_${Date.now()}`,
        questionSetVersionId: selectedVersion.id,
        itemId,
        action: 'deactivated',
        changedAt: new Date().toISOString(),
        changedBy: currentUser?.id || 'admin',
        changeReason: '개별 문항 삭제 또는 비활성 조치 단행'
      };
      await recordQuestionChangeLog(db, log);

      // 로컬 렌더링 강제 주입 리프레시
      setVersions(prev => prev.map(v => v.id === selectedVersion.id ? nextVersion : v));
      
      // 싱크
      const synced = await syncQuestionSetVersionsFromRemote(db);
      setVersions(synced);
    } catch (e) {
      console.error(e);
      alert('문항 처리 도중 예기치 못한 에러가 도출되었습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 단일 문항을 신규 등록하거나 기존 문서를 수정하기 위한 편집창을 띄웁니다.
   */
  const handleOpenItemModal = (q: QuestionDefinition | null = null) => {
    logFunctionCall('ChecklistVersionManager.handleOpenItemModal');
    if (!selectedVersion || selectedVersion.status !== 'draft') {
      alert('문항 세세 조정은 오직 [초안(draft)] 상태인 버전에서만 허용됩니다.');
      return;
    }
    setEditingQuestion(q);
    if (q) {
      setFormItemId(q.itemId);
      setFormCategoryName(q.categoryName);
      setFormSubCategoryName(q.subCategoryName || '');
      setFormQuestionText(q.questionText);
      setFormCriteria(q.evaluationCriteria || '');
      setFormExcellentScore(q.excellentScore);
      setFormNormalScore(q.normalScore);
      setFormPoorScore(q.poorScore);
      setFormDisplayOrder(q.displayOrder);
    } else {
      setFormItemId('');
      setFormCategoryName('안전보건관리체계');
      setFormSubCategoryName('');
      setFormQuestionText('');
      setFormCriteria('');
      setFormExcellentScore(4);
      setFormNormalScore(2);
      setFormPoorScore(0);
      setFormDisplayOrder(selectedVersion.questions.length + 1);
    }
    setIsItemModalOpen(true);
  };

  /**
   * 문항의 단일 저장/수정을 제출 적용합니다.
   */
  const handleSaveQuestion = async () => {
    logFunctionCall('ChecklistVersionManager.handleSaveQuestion');
    if (!formCategoryName.trim() || !formQuestionText.trim()) {
      alert('대분류명 및 문항 질문 내용은 비어 있을 수 없습니다.');
      return;
    }

    if (formExcellentScore < formNormalScore || formNormalScore < formPoorScore) {
      alert('점수 위계 배점 요건 위배: [우수] 배점은 [보통] 배점 이상이어야 하고, [보통] 배점은 [미흡] 배점 이상이어야 합니다.');
      return;
    }

    setIsSyncing(true);
    try {
      const isNew = !formItemId;
      const finalItemId = formItemId || `ITEM_GEN_${Date.now()}`;
      
      const targetQ: QuestionDefinition = {
        itemId: finalItemId,
        categoryId: formCategoryName.trim(),
        categoryName: formCategoryName.trim(),
        subCategoryId: formSubCategoryName.trim(),
        subCategoryName: formSubCategoryName.trim(),
        questionText: formQuestionText.trim(),
        evaluationCriteria: formCriteria.trim(),
        excellentScore: Number(formExcellentScore),
        normalScore: Number(formNormalScore),
        poorScore: Number(formPoorScore),
        displayOrder: Number(formDisplayOrder),
        isActive: true
      };

      let nextQuestions = [...selectedVersion!.questions];
      if (isNew) {
        nextQuestions.push(targetQ);
      } else {
        nextQuestions = nextQuestions.map(item => item.itemId === finalItemId ? targetQ : item);
      }

      // 순서 중복 발생 시 displayOrder 밀기 조율
      nextQuestions.sort((a, b) => {
        if (a.itemId === finalItemId) return -0.5; // 본인 기준 가중 우선순위 임시 할당
        return a.displayOrder - b.displayOrder;
      });

      // 재조정 시리얼라이즈 순번 부여
      const finalResorted = nextQuestions.map((item, idx) => ({
        ...item,
        displayOrder: idx + 1
      }));

      const updatedVer: QuestionSetVersion = {
        ...selectedVersion!,
        questions: finalResorted,
        createdAt: new Date().toISOString()
      };

      await saveQuestionSetVersionToRemote(db, updatedVer);

      const log: QuestionChangeLog = {
        id: `CHG_LOG_${Date.now()}`,
        questionSetVersionId: selectedVersion!.id,
        itemId: finalItemId,
        action: isNew ? 'created' : 'updated',
        changedAt: new Date().toISOString(),
        changedBy: currentUser?.id || 'admin',
        changeReason: isNew ? '신규 안전점검 개별 문항 직주입 추가' : '기존 개별 문항 문구/배점 상세 교정'
      };
      await recordQuestionChangeLog(db, log);

      setVersions(prev => prev.map(v => v.id === selectedVersion!.id ? updatedVer : v));
      setIsItemModalOpen(false);
      alert('문항 설정 변경이 정상 반영 보존되었습니다.');
    } catch (err) {
      console.error(err);
      alert('문항 개별 저장 처리 도중 오류가 발생했습니다.');
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 문항의 노출 순서를 한 단계 상승 또는 하락시킵니다.
   */
  const handleShiftOrder = async (itemId: string, direction: 'up' | 'down') => {
    logFunctionCall('ChecklistVersionManager.handleShiftOrder', { itemId, direction });
    if (!selectedVersion || selectedVersion.status !== 'draft') return;

    const list = [...selectedVersion.questions].sort((a, b) => a.displayOrder - b.displayOrder);
    const idx = list.findIndex(q => q.itemId === itemId);
    if (idx === -1) return;

    if (direction === 'up' && idx === 0) return;
    if (direction === 'down' && idx === list.length - 1) return;

    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    
    // 순서 스왑
    const temp = list[idx].displayOrder;
    list[idx].displayOrder = list[swapIdx].displayOrder;
    list[swapIdx].displayOrder = temp;

    // 최종 정렬 복원성 보정
    const updatedList = list.sort((a, b) => a.displayOrder - b.displayOrder).map((q, i) => ({
      ...q,
      displayOrder: i + 1
    }));

    const updatedVer: QuestionSetVersion = {
      ...selectedVersion,
      questions: updatedList,
      createdAt: new Date().toISOString()
    };

    setVersions(prev => prev.map(v => v.id === selectedVersion.id ? updatedVer : v));
    await saveQuestionSetVersionToRemote(db, updatedVer);
  };

  // --- CSV 가동 핸들러 ---

  /**
   * 파일 드랍/셀렉트 시 로우 내용을 읽어 파싱 검증 세션으로 보냅니다.
   */
  const handleCSVFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('ChecklistVersionManager.handleCSVFileChange');
    const file = e.target.files?.[0];
    if (!file) return;

    setCSVFileName(file.name);
    
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      setCSVFileContent(text);
      
      const { errors, warnings, parsedQuestions } = validateCSVQuestions(text, selectedVersion?.questions || []);
      setCSVErrors(errors);
      setCSVWarnings(warnings);
      setCSVParsedList(parsedQuestions);
    };
    reader.readAsText(file, 'EUC-KR'); // 한글 인코딩 폴백 지원 대비
  };

  /**
   * 파싱을 마친 CSV 검증 완료 문항 세트를 해당 초안 버전의 최종 문항으로 완벽 전환 탑재합니다.
   */
  const handleImportCSVFinal = async () => {
    logFunctionCall('ChecklistVersionManager.handleImportCSVFinal');
    if (!selectedVersion || selectedVersion.status !== 'draft') {
      alert('CSV 문항 일괄 이식은 초안(draft) 상태에서만 가능합니다.');
      return;
    }
    if (csvParsedList.length === 0) {
      alert('가져올 문항이 전혀 식별되지 않습니다.');
      return;
    }

    const confirmSave = window.confirm(`파싱 완결된 총 ${csvParsedList.length}개의 정제 문항을 이번 초안 버전에 교체 덮어쓰기 형태로 최종 탑재하시겠습니까? (이전 문항들은 전면 갱신됩니다)`);
    if (!confirmSave) return;

    setIsSyncing(true);
    try {
      // displayOrder 가혹 연속성 정리 정제
      const cleanedList = csvParsedList.map((q, idx) => ({
        ...q,
        displayOrder: idx + 1
      }));

      const updatedVer: QuestionSetVersion = {
        ...selectedVersion,
        questions: cleanedList,
        sourceFileName: csvFileName,
        createdAt: new Date().toISOString()
      };

      await saveQuestionSetVersionToRemote(db, updatedVer);

      const log: QuestionChangeLog = {
        id: `CHG_LOG_${Date.now()}`,
        questionSetVersionId: selectedVersion.id,
        action: 'imported',
        changedAt: new Date().toISOString(),
        changedBy: currentUser?.id || 'admin',
        changeReason: `CSV 벌크 파싱 파일 [${csvFileName}] 일괄 대량 이식 완료 (총 ${cleanedList.length}개 항목 탑재)`
      };
      await recordQuestionChangeLog(db, log);

      setVersions(prev => prev.map(v => v.id === selectedVersion.id ? updatedVer : v));
      setIsCSVModalOpen(false);
      alert('CSV 문항이 초안에 정상 반영되었습니다.\n\n아직 신규 점검에는 적용되지 않습니다.\n[현재 초안 활성화 게시]를 실행해야 신규 점검에 적용됩니다.');
    } catch (err: any) {
      console.error(err);
      alert(`CSV 벌크 적재 도중 오류가 발생했습니다: ${err?.message || err}`);
    } finally {
      setIsSyncing(false);
    }
  };

  // --- 버전 비교 론처 ---
  const handleExecuteComparison = () => {
    logFunctionCall('ChecklistVersionManager.handleExecuteComparison');
    const oldV = versions.find(v => v.id === compareSourceId);
    const newV = versions.find(v => v.id === compareTargetId);

    if (!oldV || !newV) {
      alert('비교를 실행할 원본 버전과 대조 버전을 각각 명확히 설정하십시오.');
      return;
    }

    const diffResults = compareQuestionSetVersions(oldV, newV);
    setCompareDiffs(diffResults);
  };

  // --- 과거 점검기록 스냅샷 일괄 마이그레이션 론처 ---
  /**
   * @function handleRunMigration
   * @description 데이터베이스의 모든 과거 레거시 점검 이력을 탐색하여, 해당 시점의 문항/평가기준/배점을 
   *              고밀도 스냅샷 필드(questionSnapshot) 형태로 구조 보강 마이그레이션 처리를 단행합니다.
   */
  const handleRunMigration = async () => {
    logFunctionCall('ChecklistVersionManager.handleRunMigration');
    
    if (!window.confirm('과거 점검 데이터 일괄 마이그레이션을 실행하시겠습니까?\n\n이 작업은 데이터 원격지(Firestore)의 모든 과거 점검 결과를 탐색하며, 스냅샷 필드가 누락된 항목들에 한해 당시 기입된 문항 정보를 기반으로 독립된 snapshot 데이터를 강제 이식합니다. 실행 중 브라우저 창을 닫지 마십시오.')) {
      return;
    }

    setMigrating(true);
    setMigrationResult(null);

    try {
      // firestore 인스턴스를 인계하여 마이그레이션 비동기 기동
      const { db: firestoreDB } = await import('../utils/firebase');
      const result = await migrateLegacyInspections(firestoreDB);
      
      setMigrationResult(result);
      logEvent('MIGRATION_COMPLETED', `Success: ${result.success}, Migrated: ${result.migratedCount} documents.`);

      if (result.success) {
        alert(result.message);
      } else {
        alert(`마이그레이션 수행 중 알림: ${result.message}`);
      }
    } catch (err: any) {
      console.error('Migration failed with exception:', err);
      setMigrationResult({
        success: false,
        migratedCount: 0,
        message: `마이그레이션 중 예외가 발생하였습니다: ${err.message || err}`
      });
      alert(`마이그레이션 실패: ${err.message || err}`);
    } finally {
      setMigrating(false);
    }
  };

  return (
    <div className="space-y-6" id="checklist-version-admin-container">
      
      {/* 상단 액션 히어로 웰컴 영역 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 p-6 rounded-2xl text-white shadow-md border border-slate-700/30">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Layers className="w-5 h-5 text-indigo-400" />
            <h1 className="text-xl font-black tracking-tight">평가문항 체계 버전관리</h1>
          </div>
          <p className="text-xs text-slate-300">
            실시간 체크리스트 마스터 원본이 함부로 훼손되지 않도록 스냅샷 불변 기술로 정교하게 보호하고, 사후 감사를 위한 Audit Trail을 실시간 추적합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin && (
            <button
              id="btn-version-mgr-recover-50"
              onClick={() => {
                logFunctionCall('ChecklistVersionManager.openPastRecoveryModal');
                setIsRecoveryModalOpen(true);
              }}
              className="py-2.5 px-4 bg-gradient-to-r from-amber-500 to-indigo-600 hover:from-amber-600 hover:to-indigo-700 text-white text-xs font-black rounded-xl shadow-md flex items-center gap-1.5 transition-all cursor-pointer transform hover:-translate-y-0.5"
              title="과거 완료점검에서 50문항 평가표 스냅샷을 진단하여 버전 관리 및 템플릿으로 복원합니다."
            >
              <Sparkles className="w-4 h-4" />
              과거 50문항 평가표 찾기
            </button>
          )}

          {isAdmin && (
            <button
              onClick={() => {
                logFunctionCall('ChecklistVersionManager.openDraftModal');
                setDraftReason('');
                setIsDraftModalOpen(true);
              }}
              className="py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-md flex items-center gap-1.5 transition-all cursor-pointer transform hover:-translate-y-0.5"
            >
              <Plus className="w-4 h-4" />
              새로운 개정 초안 개설
            </button>
          )}

          <button
            onClick={async () => {
              logFunctionCall('ChecklistVersionManager.refreshManual');
              setIsSyncing(true);
              const synced = await syncQuestionSetVersionsFromRemote(db);
              setVersions(synced);
              setIsSyncing(false);
            }}
            disabled={isSyncing}
            className="p-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-300 hover:text-white rounded-xl border border-slate-700 transition-colors cursor-pointer"
            title="실시간 원격 클라우드 양방향 재동기화"
          >
            <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* --- 메인 가동 레이아웃 (좌우 이단 bento 스택) --- */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-6">
        
        {/* [왼쪽 가로형 카드: 버전 대장 트리 리스트] */}
        <div className="space-y-6 xl:col-span-1">
          
          <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm space-y-4">
            <span className="text-[10px] font-extrabold text-indigo-600 uppercase tracking-wider block">편수 버전 대장 목록</span>
            
            <div className="space-y-2 max-h-[350px] overflow-y-auto pr-1">
              {versions.map((ver) => {
                const isSelected = ver.id === activeVersionId;
                const statusColor = 
                  ver.status === 'active' 
                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200' 
                    : ver.status === 'draft'
                      ? 'text-amber-700 bg-amber-50 border-amber-200 animate-pulse'
                      : 'text-slate-500 bg-slate-50 border-slate-150';
                
                const statusLabel = 
                  ver.status === 'active' ? '활성' : ver.status === 'draft' ? '초안' : '보존';

                return (
                  <button
                    key={ver.id}
                    onClick={() => {
                      logFunctionCall('ChecklistVersionManager.selectVersionId', { id: ver.id });
                      setActiveVersionId(ver.id);
                    }}
                    className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between gap-2 cursor-pointer ${
                      isSelected 
                        ? 'bg-indigo-50/40 border-indigo-200 ring-2 ring-indigo-500/5 shadow-3xs' 
                        : 'bg-white border-slate-100 hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <strong className="text-xs text-slate-800 block truncate">{ver.versionName}</strong>
                      <span className="text-[9.5px] text-slate-400 block mt-0.5 font-mono">
                        버전 {ver.version} · 문항 {ver.questions?.length || 0}개
                      </span>
                    </div>

                    <span className={`text-[8.5px] font-black px-1.5 py-0.5 rounded-full border shrink-0 ${statusColor}`}>
                      {statusLabel}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 현재 포커싱된 버전의 메타 정보 카드 */}
            {selectedVersion && (
              <div className="bg-slate-50/80 p-3.5 rounded-xl border border-slate-100 space-y-2">
                <div className="flex items-center gap-1 text-[10px] font-black text-slate-400">
                  <Info className="w-3.5 h-3.5 text-indigo-500" />
                  <span>버전 상세 메타</span>
                </div>
                
                <div className="text-[11px] text-slate-600 space-y-1 font-mono">
                  <div><strong className="text-slate-700">관리번호:</strong> {selectedVersion.id}</div>
                  <div><strong className="text-slate-700">상태여건:</strong> {selectedVersion.status.toUpperCase()}</div>
                  <div><strong className="text-slate-700">효력시작:</strong> {selectedVersion.effectiveFrom}</div>
                  <div><strong className="text-slate-700">효력종료:</strong> {selectedVersion.effectiveTo || '계속적용'}</div>
                  <div><strong className="text-slate-700">개설간사:</strong> {selectedVersion.createdBy}</div>
                  <div className="pt-1.5 border-t border-slate-200/50 text-[10px] text-slate-500">
                    <strong className="text-slate-600 block mb-0.5">개정/복제 사유:</strong>
                    <p className="not-italic leading-relaxed">{selectedVersion.changeReason}</p>
                  </div>
                </div>

                {/* 초안 게시 공표 버튼 */}
                {selectedVersion.status === 'draft' && isAdmin && (
                  <button
                    onClick={() => {
                      logFunctionCall('ChecklistVersionManager.openPublishModal');
                      setPublishReason('');
                      setIsPublishModalOpen(true);
                    }}
                    className="w-full mt-2 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black rounded-lg transition-colors flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    현재 초안 활성화 게시
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* [오른쪽 메인: 상세 탭뷰 패널 영역] */}
        <div className="xl:col-span-3 space-y-6">
          
          {/* 가로형 정적 메뉴 탭 */}
          <div className="flex border-b border-slate-200 gap-6">
            <button
              onClick={() => setActiveTab('questions')}
              className={`pb-3 text-xs font-black flex items-center gap-1.5 transition-all relative cursor-pointer ${
                activeTab === 'questions' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'
              }`}
            >
              <Layers className="w-4 h-4" />
              세부 문항 상세 목록 ({selectedVersion?.questions?.length || 0})
              {activeTab === 'questions' && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 rounded-full" />}
            </button>
            
            <button
              onClick={() => {
                setActiveTab('compare');
                // 초기 비교 버전 디폴트 셋업
                if (versions.length > 1) {
                  setCompareSourceId(versions[0].id);
                  setCompareTargetId(versions[versions.length - 1].id);
                }
              }}
              className={`pb-3 text-xs font-black flex items-center gap-1.5 transition-all relative cursor-pointer ${
                activeTab === 'compare' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'
              }`}
            >
              <ArrowRightLeft className="w-4 h-4" />
              버전 개정 사항 교차 분석
              {activeTab === 'compare' && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 rounded-full" />}
            </button>

            <button
              onClick={() => setActiveTab('logs')}
              className={`pb-3 text-xs font-black flex items-center gap-1.5 transition-all relative cursor-pointer ${
                activeTab === 'logs' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'
              }`}
            >
              <History className="w-4 h-4" />
              문항 변경이력 감사 로그 ({changeLogs.length})
              {activeTab === 'logs' && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 rounded-full" />}
            </button>

            {currentUser?.role === 'admin' && (
              <button
                onClick={() => setActiveTab('migration')}
                className={`pb-3 text-xs font-black flex items-center gap-1.5 transition-all relative cursor-pointer ${
                  activeTab === 'migration' ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'
                }`}
              >
                <Database className="w-4 h-4" />
                과거 기록 데이터 스냅샷 마이그레이션
                {activeTab === 'migration' && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-600 rounded-full" />}
              </button>
            )}
          </div>

          {/* 탭컨텐츠 A: 문항 리스트 */}
          {activeTab === 'questions' && selectedVersion && (
            <div className="space-y-4">
              
              {/* 목록 필터바 및 액션 */}
              <div className="bg-white p-4 rounded-xl border border-slate-100 shadow-3xs flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider">대분류 여과:</span>
                  <button
                    onClick={() => setSelectedCategory('')}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                      selectedCategory === '' ? 'bg-slate-900 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    전체 보기
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      onClick={() => setSelectedCategory(cat)}
                      className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                        selectedCategory === cat ? 'bg-indigo-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                {selectedVersion.status === 'draft' && isAdmin && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handleOpenItemModal(null)}
                      className="py-1.5 px-3 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-black rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      개별 추가
                    </button>

                    <button
                      onClick={() => {
                        logFunctionCall('ChecklistVersionManager.openCSVModal');
                        setCSVFileName('');
                        setCSVErrors([]);
                        setCSVWarnings([]);
                        setCSVParsedList([]);
                        setCSVFileContent('');
                        setIsCSVModalOpen(true);
                      }}
                      className="py-1.5 px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-black rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      CSV 일괄 업로드
                    </button>
                  </div>
                )}
              </div>

              {/* 편집 잠금 상태 알림 */}
              {selectedVersion.status !== 'draft' && (
                <div className="p-3 bg-slate-50 border border-slate-200 text-slate-500 rounded-xl flex items-center gap-2 text-xs">
                  <ShieldAlert className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    본 버전은 <strong>{selectedVersion.status === 'active' ? '공표 활성' : '아카이브 보존'}</strong> 상태이므로 문항을 직접 추가하거나 훼손 편집할 수 없습니다. 개정이 필요할 시 상단 우측의 <strong>'새로운 개정 초안 개설'</strong> 버튼을 눌러 새 초안을 만드십시오.
                  </span>
                </div>
              )}

              {/* 문항 본문 테이블 */}
              <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse" id="question-list-table">
                    <thead>
                      <tr className="bg-slate-50/75 border-b border-slate-100 text-[10px] font-extrabold text-slate-400 tracking-wider">
                        <th className="py-3 px-4 w-12 text-center">순서</th>
                        <th className="py-3 px-4 w-32">고유 ID</th>
                        <th className="py-3 px-4 w-36">대분류/중분류</th>
                        <th className="py-3 px-4">평가 문항 내용</th>
                        <th className="py-3 px-4 w-40 text-center">배점 (우수/보통/미흡)</th>
                        <th className="py-3 px-4 w-16 text-center">상태</th>
                        {selectedVersion.status === 'draft' && isAdmin && <th className="py-3 px-4 w-28 text-center">조정</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50 text-xs text-slate-700">
                      {sortedQuestions.length === 0 ? (
                        <tr>
                          <td colSpan={selectedVersion.status === 'draft' && isAdmin ? 7 : 6} className="py-12 text-center text-slate-400 font-medium">
                            조건에 부합하는 질문 문항이 배정되어 있지 않습니다.
                          </td>
                        </tr>
                      ) : (
                        sortedQuestions.map((q) => (
                          <tr key={q.itemId} className={`hover:bg-slate-50/50 transition-colors ${!q.isActive ? 'opacity-45 bg-slate-50/20' : ''}`}>
                            <td className="py-3.5 px-4 font-mono font-bold text-center text-slate-400">{q.displayOrder}</td>
                            <td className="py-3.5 px-4 font-mono text-[10.5px] text-slate-400 truncate max-w-[120px]" title={q.itemId}>{q.itemId}</td>
                            <td className="py-3.5 px-4">
                              <span className="font-extrabold text-slate-800 block text-[11.5px]">{q.categoryName}</span>
                              {q.subCategoryName && <span className="text-[10px] text-slate-400 block mt-0.5">{q.subCategoryName}</span>}
                            </td>
                            <td className="py-3.5 px-4 space-y-1 pr-6">
                              <p className="font-medium text-slate-800 leading-relaxed text-[11.5px]">{q.questionText}</p>
                              {q.evaluationCriteria && (
                                <div className="text-[10px] text-indigo-600/85 bg-indigo-50/25 px-2 py-0.5 rounded border border-indigo-500/5 leading-relaxed">
                                  <strong>판정조건:</strong> {q.evaluationCriteria}
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-4 text-center">
                              <span className="inline-flex items-center gap-1 bg-slate-100 px-2 py-1 rounded-md font-mono text-[11px] font-extrabold text-slate-600">
                                <span className="text-emerald-600">{q.excellentScore}</span>
                                <span className="text-slate-300">/</span>
                                <span className="text-amber-600">{q.normalScore}</span>
                                <span className="text-slate-300">/</span>
                                <span className="text-rose-600">{q.poorScore}</span>
                              </span>
                            </td>
                            <td className="py-3.5 px-4 text-center">
                              <span className={`text-[9px] font-black px-1.5 py-0.5 rounded-full ${
                                q.isActive ? 'text-emerald-600 bg-emerald-50' : 'text-slate-400 bg-slate-100'
                              }`}>
                                {q.isActive ? '활성' : '비활성'}
                              </span>
                            </td>
                            {selectedVersion.status === 'draft' && isAdmin && (
                              <td className="py-3.5 px-4 text-center">
                                <div className="flex items-center justify-center gap-1.5">
                                  {/* 순서 올리기/내리기 */}
                                  <button
                                    onClick={() => handleShiftOrder(q.itemId, 'up')}
                                    className="p-1 text-slate-400 hover:text-slate-800 bg-slate-50 hover:bg-slate-100 rounded border border-slate-200 cursor-pointer"
                                    title="순서 올리기"
                                  >
                                    <ChevronUp className="w-3 h-3" />
                                  </button>
                                  <button
                                    onClick={() => handleShiftOrder(q.itemId, 'down')}
                                    className="p-1 text-slate-400 hover:text-slate-800 bg-slate-50 hover:bg-slate-100 rounded border border-slate-200 cursor-pointer"
                                    title="순서 내리기"
                                  >
                                    <ChevronDown className="w-3 h-3" />
                                  </button>

                                  <button
                                    onClick={() => handleOpenItemModal(q)}
                                    className="p-1 text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 rounded border border-indigo-200 cursor-pointer"
                                    title="상세 수정"
                                  >
                                    <Edit className="w-3 h-3" />
                                  </button>
                                  
                                  <button
                                    onClick={() => handleDeleteQuestion(q.itemId)}
                                    className="p-1 text-rose-600 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 rounded border border-rose-200 cursor-pointer"
                                    title="비활성 또는 완전 삭제"
                                  >
                                    <Trash className="w-3 h-3" />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 탭컨텐츠 B: 버전 비교 분석 */}
          {activeTab === 'compare' && (
            <div className="space-y-6">
              
              {/* 버전 대조 선택 및 연산 개시 바 */}
              <div className="bg-white p-4 rounded-xl border border-slate-100 shadow-3xs flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-600">대조 원본 (과거):</span>
                  <select
                    value={compareSourceId}
                    onChange={(e) => setCompareSourceId(e.target.value)}
                    className="p-2 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-indigo-500/20 bg-white"
                  >
                    <option value="">-- 과거 버전 선택 --</option>
                    {versions.map(v => (
                      <option key={v.id} value={v.id}>{v.versionName} ({v.status.toUpperCase()})</option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-600">비교 대상 (신규):</span>
                  <select
                    value={compareTargetId}
                    onChange={(e) => setCompareTargetId(e.target.value)}
                    className="p-2 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-indigo-500/20 bg-white"
                  >
                    <option value="">-- 신규 버전 선택 --</option>
                    {versions.map(v => (
                      <option key={v.id} value={v.id}>{v.versionName} ({v.status.toUpperCase()})</option>
                    ))}
                  </select>
                </div>

                <button
                  onClick={handleExecuteComparison}
                  className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all flex items-center gap-1 cursor-pointer"
                >
                  <ArrowRightLeft className="w-4 h-4" />
                  구조 차이 분석(Diff) 실행
                </button>
              </div>

              {/* 비교 리포트 결과 디스플레이 */}
              <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm space-y-4">
                <span className="text-xs font-extrabold text-slate-400 block uppercase tracking-wider">문항 분석 교차 리포트 명세</span>

                {compareDiffs.length === 0 ? (
                  <div className="py-12 text-center text-slate-400 text-xs">
                    비교를 원하시는 버전 한 쌍을 상단에서 지정한 뒤 <strong>[구조 차이 분석 실행]</strong> 버튼을 가동해 주십시오. (변경점이 전혀 없다면 리스트는 비어 나옵니다)
                  </div>
                ) : (
                  <div className="space-y-3">
                    {compareDiffs.map((diff, index) => {
                      let typeBadge = 'text-slate-600 bg-slate-100';
                      if (diff.type === 'added') typeBadge = 'text-emerald-700 bg-emerald-50 border border-emerald-100';
                      else if (diff.type === 'removed_deactivated') typeBadge = 'text-rose-700 bg-rose-50 border border-rose-100';
                      else if (diff.type === 'score_changed') typeBadge = 'text-amber-700 bg-amber-50 border border-amber-100';
                      else if (diff.type === 'text_changed') typeBadge = 'text-indigo-700 bg-indigo-50 border border-indigo-100';

                      return (
                        <div key={index} className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs leading-relaxed">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className={`text-[9.5px] font-black px-2 py-0.5 rounded ${typeBadge}`}>
                                {diff.label}
                              </span>
                              <span className="font-mono text-[10.5px] text-slate-400">ID: {diff.itemId}</span>
                            </div>
                            <p className="font-semibold text-slate-700">{diff.questionText}</p>
                          </div>

                          <div className="md:text-right shrink-0">
                            {diff.beforeValue && (
                              <div className="text-[11px] text-slate-400 line-through">이전: {diff.beforeValue}</div>
                            )}
                            <div className="text-[11px] font-bold text-slate-800">이후: {diff.afterValue}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 탭컨텐츠 C: 감사 변경 로그 목록 */}
          {activeTab === 'logs' && (
            <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm space-y-4">
              <span className="text-xs font-extrabold text-slate-400 block uppercase tracking-wider">안전보건 점검표 Audit Trail (변경 이력 로그)</span>
              
              <div className="flow-root">
                <ul className="-mb-8">
                  {changeLogs.length === 0 ? (
                    <li className="py-12 text-center text-slate-400 text-xs">
                      기록된 이력 로그가 부재합니다.
                    </li>
                  ) : (
                    changeLogs.map((log, logIdx) => (
                      <li key={log.id}>
                        <div className="relative pb-8">
                          {logIdx !== changeLogs.length - 1 ? (
                            <span className="absolute top-4 left-4 -ml-px h-full w-0.5 bg-slate-200" aria-hidden="true" />
                          ) : null}
                          <div className="relative flex space-x-3">
                            <div>
                              <span className={`h-8 w-8 rounded-full flex items-center justify-center ring-8 ring-white ${
                                log.action === 'activated' 
                                  ? 'bg-emerald-500 text-white' 
                                  : log.action === 'created'
                                    ? 'bg-indigo-500 text-white'
                                    : 'bg-amber-500 text-white'
                              }`}>
                                <History className="w-4 h-4" />
                              </span>
                            </div>
                            <div className="flex-1 min-w-0 pt-1.5 flex justify-between space-x-4">
                              <div className="text-xs text-slate-500">
                                <span className="font-black text-slate-800">{log.changedBy}</span>
                                {'님이 '}
                                <span className="font-bold text-indigo-600">{log.action.toUpperCase()}</span>
                                {' 작업을 단행함 · '}
                                <strong className="text-slate-700">사유: {log.changeReason}</strong>
                                {log.itemId && <span className="block text-[10px] text-slate-400 mt-1">대상 문항 ID: {log.itemId}</span>}
                              </div>
                              <div className="text-right text-[10px] whitespace-nowrap font-mono text-slate-400">
                                {new Date(log.changedAt).toLocaleString()}
                              </div>
                            </div>
                          </div>
                        </div>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          )}

          {/* 탭컨텐츠 D: 과거 데이터 스냅샷 마이그레이션 */}
          {activeTab === 'migration' && (
            <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm space-y-6">
              <div className="space-y-2">
                <span className="text-xs font-extrabold text-slate-400 block uppercase tracking-wider">데이터 안정성 보존 센터</span>
                <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
                  <Database className="w-5 h-5 text-indigo-650" />
                  과거 점검 데이터 스냅샷 마이그레이션 시스템
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed">
                  본 기능은 과거 점검 당시 저장되지 않았던 <strong>평가기준, 문항 텍스트, 최고배점</strong> 정보를 
                  해당 점검 레코드 내부에 고밀도 개별 문항 스냅샷(<code>questionSnapshot</code>) 구조로 일괄 보강하는 시스템입니다.
                  이 과정을 거치면 향후 관리자가 마스터 평가문항을 새로 업로드하거나 수정하더라도, 이미 최종 완료된 과거의 점검결과표 및 산출 점수가 영구히 변치 않고 보존됩니다.
                </p>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex gap-3 text-amber-800">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" />
                <div className="text-xs space-y-1">
                  <strong className="font-bold">실행 전 주의사항 및 보안 가이드</strong>
                  <ul className="list-disc pl-4 space-y-1 text-slate-600 font-medium">
                    <li>이 작업은 원격 Firestore 클라우드 데이터베이스의 모든 점검 목록을 비동기 스캔합니다.</li>
                    <li>이미 고밀도 스냅샷이 탑재된 점검 레코드는 건너뛰므로 중복 실행하셔도 안전합니다.</li>
                    <li>수백 건 이상의 레코드가 있을 시 네트워크 전송 사정에 따라 약 5~10초 가량 소요될 수 있습니다.</li>
                    <li>마이그레이션 기동 중에는 브라우저 탭을 닫거나 강제 새로고침하지 마십시오.</li>
                  </ul>
                </div>
              </div>

              <div className="pt-2">
                <button
                  disabled={migrating}
                  onClick={handleRunMigration}
                  className="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer shadow-md"
                >
                  {migrating ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      마이그레이션 배치 분석 및 클라우드 무결성 개정 처리 중...
                    </>
                  ) : (
                    <>
                      <Database className="w-4 h-4" />
                      과거 점검 데이터 스냅샷 일괄 마이그레이션 실행하기
                    </>
                  )}
                </button>
              </div>

              {migrationResult && (
                <div className={`p-5 rounded-xl border ${
                  migrationResult.success 
                    ? 'bg-emerald-50 border-emerald-150 text-emerald-850' 
                    : 'bg-rose-50 border-rose-150 text-rose-850'
                } space-y-3 animate-in fade-in slide-in-from-bottom-2`}>
                  <div className="flex items-center gap-2 font-bold text-xs">
                    {migrationResult.success ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-600" />
                    )}
                    마이그레이션 실행 결과서
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                    {migrationResult.message}
                  </p>
                  <div className="grid grid-cols-2 gap-4 pt-2 border-t border-slate-200/50 text-[10px] font-mono text-slate-500">
                    <div>
                      <span>처리 상태</span>
                      <strong className="block text-slate-800 text-xs font-black">{migrationResult.success ? '성공 (SUCCESS)' : '실패 (FAILED)'}</strong>
                    </div>
                    <div>
                      <span>스냅샷 보강 건수</span>
                      <strong className="block text-indigo-600 text-xs font-black">{migrationResult.migratedCount}건 완료</strong>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

        </div>

      </div>

      {/* ==================== A. 신규 초안 개설 모달 ==================== */}
      {isDraftModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-100 animate-in fade-in zoom-in-95 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-150">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-indigo-600 animate-spin-slow" />
                <h3 className="text-sm font-black text-slate-900">새로운 평가문항 개정 초안 발급</h3>
              </div>
              <button 
                onClick={() => setIsDraftModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="bg-amber-50 border border-amber-150 p-3 rounded-xl text-amber-800 leading-relaxed">
                현재 활성화된 버전인 <strong>{selectedVersion?.versionName}</strong>의 모든 문항 체계와 설정을 온전히 본뜬 새로운 <strong>임시 초안(draft)</strong> 버전을 생성합니다. 초안 편집본은 활성화 게시하기 전까지 현장점검에 전혀 영향을 미치지 않습니다.
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 block">개정 개설 사유 입력 (필수)</label>
                <textarea
                  value={draftReason}
                  onChange={(e) => setDraftReason(e.target.value)}
                  placeholder="예: 2026년 하반기 석산 업종 배점 가혹도 조절 및 신종 안전 규정 문구 3개 추가에 따른 개정"
                  className="w-full p-2.5 border border-slate-200 rounded-xl h-20 text-xs focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-150">
              <button
                onClick={() => setIsDraftModalOpen(false)}
                className="py-2 px-3 border border-slate-200 text-slate-600 font-bold rounded-xl text-xs hover:bg-slate-50 cursor-pointer"
              >
                닫기
              </button>
              <button
                onClick={handleCreateDraft}
                className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-xs shadow-sm transition-all cursor-pointer"
              >
                새로운 초안 개설
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== B. 초안 버전 정식 게시 활성화 모달 ==================== */}
      {isPublishModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-100 animate-in fade-in zoom-in-95 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-150">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                <h3 className="text-sm font-black text-slate-900">현 초안 버전의 정식 게시 및 즉시 발효</h3>
              </div>
              <button 
                onClick={() => setIsPublishModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="bg-emerald-50 border border-emerald-150 p-3 rounded-xl text-emerald-800 leading-relaxed">
                현재 가동 중인 초안 [<strong>{selectedVersion?.versionName}</strong>] 버전을 정식 적용 버전(active)으로 승격합니다.<br/>
                발효 즉시, <strong>모든 새로 생성되는 안전보건 점검</strong>은 이 마스터 문항 세트와 점수 규격을 원천 적용하게 됩니다. 기존에 이미 작동되어 보존 완료된 과거 점검 이력은 영향을 받지 않고 이중 고정 보호됩니다.
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 block">정식 게시 승인 의견 (필수)</label>
                <textarea
                  value={publishReason}
                  onChange={(e) => setPublishReason(e.target.value)}
                  placeholder="예: 최종 사내 안전보건 총책임자 승인 및 2026년 현장 가점 한도 반영 최종본 가동"
                  className="w-full p-2.5 border border-slate-200 rounded-xl h-20 text-xs focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-150">
              <button
                onClick={() => setIsPublishModalOpen(false)}
                className="py-2 px-3 border border-slate-200 text-slate-600 font-bold rounded-xl text-xs hover:bg-slate-50 cursor-pointer"
              >
                취소
              </button>
              <button
                onClick={handlePublishDraft}
                className="py-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs shadow-sm transition-all cursor-pointer"
              >
                검증 완료 게시발효
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== C. 문항 수동 개별 추가/수정 모달 ==================== */}
      {isItemModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-slate-100 animate-in fade-in zoom-in-95 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-150">
              <div className="flex items-center gap-2">
                <Layers className="w-5 h-5 text-indigo-600" />
                <h3 className="text-sm font-black text-slate-900">
                  {editingQuestion ? '기존 평가 문항 수정 상세' : '신규 마스터 평가 문항 직주입'}
                </h3>
              </div>
              <button 
                onClick={() => setIsItemModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-600">대분류 분류명</label>
                  <select
                    value={formCategoryName}
                    onChange={(e) => setFormCategoryName(e.target.value)}
                    className="w-full p-2.5 border border-slate-200 rounded-xl"
                  >
                    <option value="안전보건관리체계">안전보건관리체계 (SYSTEM)</option>
                    <option value="위험요인 파악 및 통제">위험요인 파악 및 통제 (HAZARD)</option>
                    <option value="기타">기타 (안전보건 직책자 평가 등)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-600">중분류 명칭 (선택)</label>
                  <input
                    type="text"
                    value={formSubCategoryName}
                    onChange={(e) => setFormSubCategoryName(e.target.value)}
                    placeholder="예: 원재료 관리설비 또는 안전 교육"
                    className="w-full p-2.5 border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-600">평가문항 내용 (필수)</label>
                <textarea
                  value={formQuestionText}
                  onChange={(e) => setFormQuestionText(e.target.value)}
                  placeholder="예: 주요 구동 회전체 부위에 접근 차단용 방호망 또는 비상정지 장치가 제대로 장착되어 작동하는가?"
                  className="w-full p-2.5 border border-slate-200 rounded-xl h-16"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-600">공인 평가기준(적합성 판정조건) 명세</label>
                <textarea
                  value={formCriteria}
                  onChange={(e) => setFormCriteria(e.target.value)}
                  placeholder="예: 방호덮개 안전핀 체결 유무 및 비상스위치 2.5초 이내 급제동 구동 확인"
                  className="w-full p-2.5 border border-slate-200 rounded-xl h-16 text-[11px]"
                />
              </div>

              <div className="grid grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-600">우수 득점</label>
                  <input
                    type="number"
                    value={formExcellentScore}
                    onChange={(e) => setFormExcellentScore(Number(e.target.value))}
                    className="w-full p-2.5 border border-slate-200 rounded-xl font-mono text-center font-bold text-emerald-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600">보통 득점</label>
                  <input
                    type="number"
                    value={formNormalScore}
                    onChange={(e) => setFormNormalScore(Number(e.target.value))}
                    className="w-full p-2.5 border border-slate-200 rounded-xl font-mono text-center font-bold text-amber-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600">미흡 득점</label>
                  <input
                    type="number"
                    value={formPoorScore}
                    onChange={(e) => setFormPoorScore(Number(e.target.value))}
                    className="w-full p-2.5 border border-slate-200 rounded-xl font-mono text-center font-bold text-rose-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600">노출 순서 (순번)</label>
                  <input
                    type="number"
                    value={formDisplayOrder}
                    onChange={(e) => setFormDisplayOrder(Number(e.target.value))}
                    className="w-full p-2.5 border border-slate-200 rounded-xl font-mono text-center"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-150">
              <button
                onClick={() => setIsItemModalOpen(false)}
                className="py-2 px-3 border border-slate-200 text-slate-600 font-bold rounded-xl text-xs hover:bg-slate-50 cursor-pointer"
              >
                취소
              </button>
              <button
                onClick={handleSaveQuestion}
                className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-xs shadow-sm cursor-pointer"
              >
                저장 적용
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== D. CSV 벌크 일괄 대용량 업로드 및 정밀 검증 모달 ==================== */}
      {isCSVModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-xl border border-slate-100 animate-in fade-in zoom-in-95 space-y-4 max-h-[92vh] flex flex-col">
            
            <div className="flex items-center justify-between pb-3 border-b border-slate-150 shrink-0">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                <h3 className="text-sm font-black text-slate-900">CSV 벌크 일괄 평가문항 전입 및 탑재기구</h3>
              </div>
              <button 
                onClick={() => setIsCSVModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 메인 파일 업로드 존 및 에러/경고 모니터 (스크롤 가능구역) */}
            <div className="space-y-4 text-xs overflow-y-auto flex-1 pr-1">
              
              {/* 업로드 설명 및 가이드 */}
              <div className="p-3 bg-indigo-50/50 border border-indigo-100 rounded-xl text-indigo-900/80 leading-relaxed">
                평가문항 대장을 엑셀 등에서 편집한 뒤 <strong>CSV(쉼표로 구분)</strong> 파일 형태로 출력하여 일괄 로드할 수 있습니다.<br/>
                양식 헤더 필수 규격: <strong>itemId, categoryName, subCategoryName, questionText, evaluationCriteria, excellentScore, normalScore, poorScore, displayOrder</strong>
              </div>

              {/* 드래그앤드랍 / 파일셀렉트 박스 */}
              <div 
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-200 hover:border-indigo-400 transition-colors bg-slate-50/35 p-6 rounded-xl text-center cursor-pointer space-y-2 group"
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleCSVFileChange}
                  accept=".csv"
                  className="hidden"
                />
                <FileText className="w-8 h-8 text-slate-400 mx-auto group-hover:scale-110 transition-transform" />
                <div className="text-slate-600 font-bold">
                  {csvFileName ? (
                    <span className="text-indigo-600 font-black underline">{csvFileName}</span>
                  ) : (
                    '여기를 누르시거나 CSV 파일을 마우스로 끌어 오십시오.'
                  )}
                </div>
                <p className="text-[10px] text-slate-400">CSV(쉼표 분할), 최대 5MB, EUC-KR/UTF-8 한글 지원 가능</p>
              </div>

              {/* [검증 1] 에러 박스 (적색) */}
              {csvErrors.length > 0 && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl space-y-1.5 text-rose-800">
                  <div className="flex items-center gap-1.5 font-extrabold text-[12px]">
                    <ShieldAlert className="w-4 h-4 text-rose-600" />
                    <span>문법 양식 및 데이터 적격성 위협 오류 ({csvErrors.length}건 감지)</span>
                  </div>
                  <p className="text-[10.5px] text-rose-600 pb-1">치명적 요류가 감지되어 아래 내용을 해결하기 전까지 문항 벌크 적재 기능이 완벽 통제 차단됩니다.</p>
                  <ul className="list-disc list-inside space-y-1 font-mono text-[10px] max-h-24 overflow-y-auto bg-white/40 p-2 rounded">
                    {csvErrors.map((err, i) => <li key={i}>{err}</li>)}
                  </ul>
                </div>
              )}

              {/* [검증 2] 경고 박스 (황색) */}
              {csvWarnings.length > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-1.5 text-amber-800">
                  <div className="flex items-center gap-1.5 font-extrabold text-[12px]">
                    <AlertCircle className="w-4 h-4 text-amber-600" />
                    <span>주의 및 가독 권고 사항 ({csvWarnings.length}건 안내)</span>
                  </div>
                  <p className="text-[10.5px] text-amber-600 pb-1">치명적인 오류는 아니며 최종 진행이 가능하지만, 구조의 결합 무결성 검증을 위해 확인을 강권합니다.</p>
                  <ul className="list-disc list-inside space-y-1 font-mono text-[10px] max-h-24 overflow-y-auto bg-white/40 p-2 rounded">
                    {csvWarnings.map((warn, i) => <li key={i}>{warn}</li>)}
                  </ul>
                </div>
              )}

              {/* [미리보기] 검사 합격 파싱 문항 일람 */}
              {csvParsedList.length > 0 && (
                <div className="space-y-2">
                  <span className="font-extrabold text-slate-700 block text-[11.5px]">이식 예정 임시 미리보기 (총 {csvParsedList.length}개 문항 합격)</span>
                  <div className="border border-slate-150 rounded-xl overflow-hidden max-h-[220px] overflow-y-auto shadow-inner bg-slate-50/20">
                    <table className="w-full text-left text-[10.5px]">
                      <thead className="bg-slate-100 text-slate-500 font-extrabold sticky top-0">
                        <tr>
                          <th className="p-2 text-center w-12">순서</th>
                          <th className="p-2 w-28">고유 ID</th>
                          <th className="p-2 w-28">대분류</th>
                          <th className="p-2">문항 내용</th>
                          <th className="p-2 text-center w-24">배점</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-medium">
                        {csvParsedList.map((q) => (
                          <tr key={q.itemId} className="hover:bg-slate-100/40">
                            <td className="p-2 text-center font-mono font-bold text-slate-400">{q.displayOrder}</td>
                            <td className="p-2 font-mono text-[10px] text-slate-500">{q.itemId}</td>
                            <td className="p-2 font-extrabold text-slate-700">{q.categoryName}</td>
                            <td className="p-2 text-slate-600 truncate max-w-sm" title={q.questionText}>{q.questionText}</td>
                            <td className="p-2 text-center font-mono font-bold text-indigo-600">
                              {q.excellentScore}/{q.normalScore}/{q.poorScore}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-150 shrink-0">
              <button
                onClick={() => setIsCSVModalOpen(false)}
                className="py-2 px-3 border border-slate-200 text-slate-600 font-bold rounded-xl text-xs hover:bg-slate-50 cursor-pointer"
              >
                닫기
              </button>
              <button
                onClick={handleImportCSVFinal}
                disabled={csvParsedList.length === 0 || csvErrors.length > 0 || isSyncing}
                className="py-2 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold rounded-xl text-xs shadow-sm transition-all cursor-pointer"
              >
                최종 문항 이식 저장
              </button>
            </div>

          </div>
        </div>
      )}

      {/* 과거 완료점검 50문항 평가표 복원 모달 */}
      <PastTemplateRecoveryModal
        isOpen={isRecoveryModalOpen}
        onClose={() => setIsRecoveryModalOpen(false)}
        currentUser={currentUser}
        onRecoveryComplete={handleRecoveryComplete}
        showToast={(msg, type) => {
          if (type === 'error') alert(`[오류] ${msg}`);
          else if (type === 'success') alert(`[완료] ${msg}`);
        }}
      />

    </div>
  );
}
