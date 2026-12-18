/**
 * @file ChecklistManager.tsx
 * @description 사업장 안전보건점검의 핵심 체크리스트 평가문항을 관리·편집할 수 있는 고밀도 표준 정비 콘솔입니다.
 *              관리자(ADMIN, MANAGER) 권한 전용으로 제어되며, 가변적 분기/업종별 표준 문항을 수동 추가·수정·삭제하고
 *              CSV 템플릿 다운로드 및 업로드(상세 오류 검증 및 미리보기 모달 지원) 기능을 원 스톱 제공합니다.
 *              모든 정비 및 업로드 내역은 Firebase Firestore('checklist_templates' 컬렉션)에 동시 싱킹되어 PC 간 공유됩니다.
 */

import { getDefaultIndustry } from '../config/companyBranding';
import React, { useState, useEffect, useRef } from 'react';
import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, syncUserProfile, runWithTimeout } from '../utils/firebase';
import { ChecklistItem, InspectionRecord } from '../types';
import { getInitialChecklist } from '../data/initialChecklist';
import { normalizeChecklistOrder, getStableOrderValue } from '../utils/checklistSyncHelper';
import { APP_CONFIG, getSavedQuarters, saveQuarters, formatQuarterToDisplay, formatQuarterToInternal } from '../config';
import { logFunctionCall, logEvent } from '../utils/logger';
import { STANDARD_CSV_HEADER, StandardChecklistTemplate, decodeCsvBuffer, findStandardTemplate } from '../config/standardChecklistTemplates';
import { getCurrentSession, isUserAdmin } from '../utils/authHelper';
import { CSVRowPreview, parseChecklistCsv, csvRowsToChecklistItems, parseQuarterCode, latestQuarterCode, nextQuarterCode, createNextInspection } from '../features/checklistAdmin/checklistTemplateAdmin';
import { useFirebase } from './FirebaseProvider';
import PastTemplateRecoveryModal from './PastTemplateRecoveryModal';
import { RestoreTemplateResult } from '../utils/templateRecoveryService';
import { 
  saveChecklistTemplateToIndexedDB, 
  getChecklistTemplateFromIndexedDB, 
  deleteChecklistTemplateFromIndexedDB,
  saveChecklistTemplateMetadataToLocalStorage,
  measureTemplateSize,
  analyzeLocalStorageUsage,
  cleanupLegacyChecklistTemplateCache
} from '../utils/checklistTemplateStorage';
import { 
  Plus, 
  Trash2, 
  Save, 
  Layers, 
  X, 
  Upload, 
  AlertCircle, 
  FileCheck, 
  BookOpen, 
  CheckCircle,
  RefreshCcw,
  Download,
  FileSpreadsheet,
  Lock,
  ArrowRight,
  ChevronRight,
  Sparkles,
  History,
  ShieldAlert
} from 'lucide-react';

/**
 * 한글, 특수문자, 공백이 포함된 체크리스트 타이틀을 Firestore 문서 ID로 사용할 수 있도록 안전하게 가공합니다.
 * - 공백은 언더스코어(_)로 통합
 * - 경로 탐색 위험 문자(/) 등 안전하지 않은 문자 제거
 * - 연속된 언더스코어 통합 및 앞뒤 공백 트리밍
 * 
 * 예시: "2026년 2분기_레미콘" => "2026년_2분기_레미콘"
 * 
 * @param {string} str - 원본 분기 및 업종 결합 키 문자열
 * @returns {string} 안전하게 변환된 정제 식별자 ID
 */
function encodeToSafeId(str: string): string {
  logFunctionCall('encodeToSafeId', { raw: str });
  return str
    .trim()
    .replace(/[\/\\\.?#\s]+/g, '_') // 슬래시, 역슬래시, 마침표, 물음표, 해시 및 공백을 언더스코어로 변환
    .replace(/_+/g, '_')            // 연속된 언더스코어를 단일 언더스코어로 통일
    .replace(/^_+|_+$/g, '');       // 앞뒤의 언더스코어 제거
}

interface ChecklistManagerProps {
  /**
   * 권한 거부 상태 등에서 대시보드로 복귀하기 위한 화면 전환 콜백 함수
   */
  onBackToDashboard?: () => void;
  /**
   * 1차 빠른 진단에 활용될 기 로드된 점검 기록 목록
   */
  inspections?: InspectionRecord[];
}

/**
 * 표준 가용 대분류 목록 선택지
 */
const DIVISION_PRESETS = [
  '안전보건관리체계',
  '위험요인 파악 및 통제',
  '안전보건직책자평가',
  '재해현황'
];

/**
 * 안전보건 표준 평가문항 관리 매니저 컴포넌트입니다.
 * 
 * @param {ChecklistManagerProps} props - 대시보드 복귀 및 점검 데이터 참조 프로퍼티
 * @returns {React.ReactElement} 문항 조작 및 CSV 업/다운로드 관리 샌드박스
 */
export default function ChecklistManager({ onBackToDashboard, inspections = [] }: ChecklistManagerProps) {
  logFunctionCall('ChecklistManager_Init');

  const { user, signInWithGoogle } = useFirebase();

  // 1. 유저 권한 제어 엔진 (실제 로그인 세션과 시뮬레이터 연동)
  const [currentUser] = useState(() => getCurrentSession());

  const [currentUserRole, setCurrentUserRole] = useState<string>(() => {
    const session = getCurrentSession();
    if (session) {
      return session.role === 'admin' ? 'ADMIN' : 'VIEWER';
    }
    return localStorage.getItem('safety_guardians_user_role') || 'ADMIN';
  });

  const isAdminUser = isUserAdmin(currentUser) || currentUserRole === 'ADMIN' || currentUserRole === 'MANAGER';

  // 1.1. 토스트 알림 상태 및 이펙트 설정
  const [notification, setNotification] = useState<{
    message: string;
    type: 'success' | 'error' | 'info' | 'warning';
  } | null>(null);

  /**
   * @function showToast
   * @description 화면 상단에 경고/알림 메세지를 아름다운 토스트 형식으로 출력하며, 일정 시간 후 자동으로 기화 소멸시킵니다.
   * @param {string} message - 노출시킬 메세지 본문
   * @param {'success' | 'error' | 'info' | 'warning'} type - 알림 종류
   */
  const showToast = (message: string, type: 'success' | 'error' | 'info' | 'warning' = 'info') => {
    logFunctionCall('showToast', { message, type });
    setNotification({ message, type });
  };

  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => {
        setNotification(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  const [selectedQuarter, setSelectedQuarter] = useState<string>('');
  const [quartersList, setQuartersList] = useState<string[]>([]);
  const [selectedIndustry, setSelectedIndustry] = useState<string>(getDefaultIndustry());
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [useOfficerBonus, setUseOfficerBonus] = useState<boolean>(true);
  const [useDisasterDeduction, setUseDisasterDeduction] = useState<boolean>(true);
  
  // 과거 50문항 평가표 복원 모달 제어 상태
  const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState<boolean>(false);

  // 신규 점검 시기(분기) 신규 생성용 모달 폼 제어 상태
  const [showNewQuarterForm, setShowNewQuarterForm] = useState<boolean>(false);
  const [newQuarterName, setNewQuarterName] = useState<string>('');
  const [copySourceQuarter, setCopySourceQuarter] = useState<string>('master');

  // 신규 점검(다음 분기) 생성: 모든 업종의 평가항목을 이전 분기에서 복사
  const [showNextInspectionForm, setShowNextInspectionForm] = useState<boolean>(false);
  const [nextYear, setNextYear] = useState<number>(new Date().getFullYear());
  const [nextQuarterNo, setNextQuarterNo] = useState<number>(1);
  const [nextSourceQuarter, setNextSourceQuarter] = useState<string>('');
  const [nextIndustries, setNextIndustries] = useState<string[]>([...APP_CONFIG.INDUSTRIES]);
  const [isCreatingNext, setIsCreatingNext] = useState<boolean>(false);

  // 신규 문항 임시 슬롯 (수동 직접 입력용)
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [newDivision, setNewDivision] = useState<string>('안전보건관리체계');
  const [newSubDivision, setNewSubDivision] = useState<string>('위험성평가');
  const [newQuestion, setNewQuestion] = useState<string>('');
  const [newCriteria, setNewCriteria] = useState<string>('');
  
  // 등급별 점수 직접 수동 기입을 위한 초기 셋 (디폴트: 우수 4, 보통 2, 미흡 0)
  const [newExcellentScore, setNewExcellentScore] = useState<number>(4);
  const [newAverageScore, setNewAverageScore] = useState<number>(2);
  const [newPoorScore, setNewPoorScore] = useState<number>(0);

  // CSV 일괄 업로드용 파일 입력 ref 및 상태값 관리
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [showCsvPreview, setShowCsvPreview] = useState<boolean>(false);
  const [csvFileName, setCsvFileName] = useState<string>('');
  const [csvRows, setCsvRows] = useState<CSVRowPreview[]>([]);
  const [csvImportMode, setCsvImportMode] = useState<'APPEND' | 'OVERWRITE'>('OVERWRITE');
  const [csvStats, setCsvStats] = useState({
    total: 0,
    valid: 0,
    invalid: 0
  });

  /**
   * @function handleRecoveryComplete
   * @description 과거 50문항 평가표 복원 모달에서 복구가 성공적으로 완료되었을 때 실행되는 후처리 핸들러입니다.
   * @param {RestoreTemplateResult} result - 복구 실행 결과
   * @param {ChecklistItem[]} recoveredItems - 복구된 50문항 배열
   */
  const handleRecoveryComplete = (result: RestoreTemplateResult, recoveredItems: ChecklistItem[]) => {
    logFunctionCall('handleRecoveryComplete', { result, count: recoveredItems.length });
    
    // 대상 분기 및 업종 화면 전환
    if (result.quarter) {
      setSelectedQuarter(result.quarter);
    }
    if (result.industry) {
      setSelectedIndustry(result.industry);
    }

    // 화면의 문항 목록을 복원된 50문항으로 즉시 갱신
    const normalized = normalizeChecklistOrder(recoveredItems);
    setItems(normalized);

    showToast(`과거 완료점검에서 50문항 평가표가 ${formatQuarterToDisplay(result.quarter)} ${result.industry} 양식으로 성공적으로 복구되었습니다!`, 'success');
  };

  /**
   * 컴포넌트 마운트 시 저장된 가용 분기 명칭 목록을 탑재합니다.
   */
  useEffect(() => {
    logFunctionCall('ChecklistManager_setupQuarters');
    
    const loadQuartersFromFirestore = async () => {
      try {
        const docRef = doc(db, 'checklist_templates', 'global_quarters');
        const docSnap = await runWithTimeout(getDoc(docRef), 2500);
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data && Array.isArray(data.quarters)) {
            const standardized = data.quarters.map((q: string) => formatQuarterToInternal(q));
            const uniqueQuarters = Array.from(new Set(standardized)) as string[];
            if (uniqueQuarters.length > 0) {
              setQuartersList(uniqueQuarters);
              saveQuarters(uniqueQuarters);
              setSelectedQuarter(uniqueQuarters[0]);
              logEvent('TEMPLATE_SYNC', `Loaded quarters list from Firestore: ${uniqueQuarters.join(', ')}`);
              return;
            }
          }
        }
      } catch (err) {
        console.warn('Failed to load quarters list from Firestore, falling back to local storage:', err);
      }
      
      const qs = getSavedQuarters();
      setQuartersList(qs);
      if (qs.length > 0) {
        setSelectedQuarter(qs[0]);
      } else {
        setSelectedQuarter(APP_CONFIG.DEFAULT_QUARTER);
      }
    };

    loadQuartersFromFirestore();
  }, []);

  /**
   * 분기나 수립 업종이 스위칭될 때마다 Firestore 및 로컬 스토리지로부터 커스텀 문항 템플릿을 호출합니다.
   */
  useEffect(() => {
    let active = true;
    if (!selectedQuarter || !selectedIndustry) return;

    /**
     * Firestore와 LocalStorage로부터 문항 목록을 원격 동기화 방식으로 안전하게 로드합니다.
     */
    const loadTemplateWithFirestore = async () => {
      logFunctionCall('loadTemplateWithFirestore', { selectedQuarter, selectedIndustry });
      setIsSyncing(true);
      const safeId = encodeToSafeId(`${selectedQuarter}_${selectedIndustry}`);
      const docRef = doc(db, 'checklist_templates', safeId);
      
      try {
        const docSnap = await runWithTimeout(getDoc(docRef), 2500);
        if (!active) return;

        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data && Array.isArray(data.items)) {
            const normalizedItems = normalizeChecklistOrder(data.items as ChecklistItem[]);
            setItems(normalizedItems);
            setUseOfficerBonus(data.useOfficerBonus !== undefined ? data.useOfficerBonus : true);
            setUseDisasterDeduction(data.useDisasterDeduction !== undefined ? data.useDisasterDeduction : true);
            logEvent('TEMPLATE_SYNC', `Successfully fetched ${normalizedItems.length} items from Firestore`);
            
            // 1) 대용량 문항 전체는 IndexedDB에 비동기 캐시 보존
            saveChecklistTemplateToIndexedDB({
              key: `${selectedQuarter}_${selectedIndustry}`,
              safeId,
              quarter: selectedQuarter,
              industry: selectedIndustry,
              items: normalizedItems,
              useOfficerBonus: data.useOfficerBonus !== undefined ? data.useOfficerBonus : true,
              useDisasterDeduction: data.useDisasterDeduction !== undefined ? data.useDisasterDeduction : true,
              itemCount: normalizedItems.length,
              updatedAt: data.updatedAt || new Date().toISOString()
            }).catch(e => console.warn('Failed to cache template in IndexedDB:', e));

            // 2) localStorage에는 오직 소형 메타데이터만 안전하게 보존 (QuotaExceededError 원천 방지)
            saveChecklistTemplateMetadataToLocalStorage({
              templateId: safeId,
              quarter: selectedQuarter,
              industry: selectedIndustry,
              itemCount: normalizedItems.length,
              useOfficerBonus: data.useOfficerBonus !== undefined ? data.useOfficerBonus : true,
              useDisasterDeduction: data.useDisasterDeduction !== undefined ? data.useDisasterDeduction : true,
              updatedAt: data.updatedAt || new Date().toISOString()
            });

            setIsSyncing(false);
            return;
          }
        }
      } catch (error) {
        console.warn('Firestore template load error, falling back to local cache:', error);
      }

      // 2. IndexedDB 캐시 우선 탐색 (대용량 로컬 캐시)
      try {
        const idbTemplate = await getChecklistTemplateFromIndexedDB(selectedQuarter, selectedIndustry);
        if (idbTemplate && Array.isArray(idbTemplate.items) && idbTemplate.items.length > 0) {
          const normalizedItems = normalizeChecklistOrder(idbTemplate.items);
          if (active) {
            setItems(normalizedItems);
            setUseOfficerBonus(idbTemplate.useOfficerBonus !== undefined ? idbTemplate.useOfficerBonus : true);
            setUseDisasterDeduction(idbTemplate.useDisasterDeduction !== undefined ? idbTemplate.useDisasterDeduction : true);
            logEvent('TEMPLATE_SYNC', `Template loaded from IndexedDB cache with ${normalizedItems.length} items`);
          }
          setIsSyncing(false);
          return;
        }
      } catch (idbErr) {
        console.warn('IndexedDB lookup failed, checking legacy local storage:', idbErr);
      }

      // 3. 레거시 로컬 스토리지 폴백 탐색 (기존 캐시 호환 및 IndexedDB 자동 승격)
      const key = `${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${selectedQuarter}_${selectedIndustry}`;
      let stored = localStorage.getItem(key);
      
      if (!stored && selectedIndustry === getDefaultIndustry()) {
        stored = localStorage.getItem(`${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${selectedQuarter}`);
      }
      
      if (stored) {
        try {
          const parsed = JSON.parse(stored) as ChecklistItem[];
          const normalizedItems = normalizeChecklistOrder(parsed);
          if (active) {
            setItems(normalizedItems);
            
            const localKey = !localStorage.getItem(key) && selectedIndustry === getDefaultIndustry() 
              ? `${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${selectedQuarter}`
              : key;
            const lBonus = localStorage.getItem(`${localKey}_useOfficerBonus`);
            const lDeduct = localStorage.getItem(`${localKey}_useDisasterDeduction`);
            const bVal = lBonus !== null ? (lBonus === 'true') : true;
            const dVal = lDeduct !== null ? (lDeduct === 'true') : true;
            setUseOfficerBonus(bVal);
            setUseDisasterDeduction(dVal);

            // IndexedDB로 자동 마이그레이션 승격 백업
            saveChecklistTemplateToIndexedDB({
              key: `${selectedQuarter}_${selectedIndustry}`,
              safeId,
              quarter: selectedQuarter,
              industry: selectedIndustry,
              items: normalizedItems,
              useOfficerBonus: bVal,
              useDisasterDeduction: dVal,
              itemCount: normalizedItems.length,
              updatedAt: new Date().toISOString()
            }).catch(() => {});

            logEvent('TEMPLATE_SYNC', `Template loaded from legacy local storage fallback with ${normalizedItems.length} items`);
          }
          setIsSyncing(false);
          return;
        } catch (e) {
          console.error('Failed to parse fallback templates', e);
        }
      }
      
      // 3. 마지막 폴백: getInitialChecklist() 장착 후 원격 백엔드 자동 승인 싱크
      if (active) {
        const initial = normalizeChecklistOrder(getInitialChecklist());
        setItems(initial);
        setUseOfficerBonus(true);
        setUseDisasterDeduction(true);
        logEvent('TEMPLATE_SYNC', `No remote/local template found. Initialized default with ${initial.length} items`);
        
        // 원격지에 백그라운드 최초 싱크 업로드
        try {
          await setDoc(docRef, {
            id: safeId,
            quarter: selectedQuarter,
            industry: selectedIndustry,
            items: initial,
            useOfficerBonus: true,
            useDisasterDeduction: true,
            updatedAt: new Date().toISOString()
          });
          logEvent('TEMPLATE_SYNC', `Automatically initialized default templates on Firestore for: ${selectedQuarter}_${selectedIndustry}`);
        } catch (err) {
          console.error('Failed to auto-sync initial template to Firestore', err);
        }
      }
      setIsSyncing(false);
    };

    loadTemplateWithFirestore();

    return () => {
      active = false;
    };
  }, [selectedQuarter, selectedIndustry]);

  /**
   * 사용자의 테스트 목적용 권한 전환을 매끄럽게 싱킹합니다.
   * 
   * @param {string} role 복사 부여할 역할명 (ADMIN | MANAGER | INSPECTOR | USER)
   */
  const handleRoleChange = (role: string) => {
    logFunctionCall('handleRoleChange', { role });
    setCurrentUserRole(role);
    localStorage.setItem('safety_guardians_user_role', role);
  };

  /**
   * CSV 파일 양식(Template) 다운로드를 수행합니다.
   * 이해를 돕기 위해 예시 문항 3종이 포함되어 출력됩니다.
   */
  const handleDownloadCsvTemplate = () => {
    logFunctionCall('handleDownloadCsvTemplate');
    const headers = STANDARD_CSV_HEADER + '\n';
    const sampleRows = [
      '1,안전보건관리체계,위험성평가,위험성평가 실시 여부,정기적으로 위험성평가를 실시하고 개선조치를 관리하고 있는가,4,2,0,4,Y,Y',
      '2,안전보건관리체계,교육훈련,정기 안전보건교육 실시 여부,근로자 정기 안전보건교육을 계획에 따라 실시하고 기록을 보관하고 있는가,4,2,0,4,Y,Y',
      '3,현장안전관리,보호구,보호구 착용 상태,작업자가 작업 특성에 맞는 보호구를 올바르게 착용하고 있는가,4,2,0,4,Y,Y'
    ].join('\n') + '\n';

    const csvContent = '\uFEFF' + headers + sampleRows; // UTF-8 BOM 삽입 (엑셀 안구 깨짐 방어)
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', '평가항목_업로드_양식.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    logEvent('TEMPLATE', 'Downloaded CSV upload template successfully');
  };

  /**
   * CSV 입력 창 첨부 및 정밀 검증 필터를 부과하는 미리보기 모달 트리거 과정입니다.
   * 
   * @param {React.ChangeEvent<HTMLInputElement>} e 파일 등록 이벤트 객체
   */
  const processCsvText = (rawText: string, fileName: string) => {
    setCsvFileName(fileName);
    if (!rawText) return;
    try {
      const { rows, stats } = parseChecklistCsv(rawText);
      setCsvRows(rows);
      setCsvStats(stats);
      setShowCsvPreview(true);
      logEvent('TEMPLATE', `CSV parsed with ${rows.length} items. Errors Count: ${stats.invalid}`);
    } catch (err: any) {
      alert(`CSV 파일 양식 해독에 실패했습니다:\n${err.message}`);
    }
  };

  const handleCSVAttachment = (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('handleCSVAttachment');
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    // UTF-8 / EUC-KR(엑셀 기본 CSV 저장) 모두 지원
    reader.onload = (event) => processCsvText(decodeCsvBuffer(event.target?.result as ArrayBuffer), file.name);
    reader.readAsArrayBuffer(file);
    e.target.value = ''; // 폼 초기화
  };

  /** 업종별 표준 평가항목 CSV 를 내려받습니다. */
  const handleDownloadStandardCsv = (tpl: StandardChecklistTemplate) => {
    logFunctionCall('handleDownloadStandardCsv', { industry: tpl.industry });
    const link = document.createElement('a');
    link.href = tpl.path;
    link.setAttribute('download', tpl.downloadName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  /** 업종별 표준 평가항목 CSV 를 불러와 기존 CSV 업로드와 같은 미리보기·검증 절차로 엽니다. */
  const handleLoadStandardCsv = async (tpl: StandardChecklistTemplate) => {
    logFunctionCall('handleLoadStandardCsv', { industry: tpl.industry, quarter: selectedQuarter });
    if (!selectedQuarter) { alert('먼저 대상 점검 분기를 선택해 주세요.'); return; }
    try {
      const res = await fetch(tpl.path, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = decodeCsvBuffer(await res.arrayBuffer());
      if (selectedIndustry !== tpl.industry) setSelectedIndustry(tpl.industry);
      setCsvImportMode('OVERWRITE');
      processCsvText(text, `${tpl.downloadName} (${formatQuarterToDisplay(selectedQuarter)} · ${tpl.industry} 적용 예정)`);
    } catch (err: any) {
      alert(`표준 양식을 불러오지 못했습니다: ${err?.message || err}`);
    }
  };

  /**
   * 이상이 없는 가독성 좋은 파싱 목록을 실제 평가항목 상태 리스트로 안전 장착 적용합니다.
   */
  const handleApplyCSVImport = () => {
    logFunctionCall('handleApplyCSVImport', { mode: csvImportMode, count: csvRows.length });
    if (isSyncing) {
      alert('선택한 분기·업종의 기존 문항을 불러오는 중입니다. 잠시 후 다시 눌러 주세요.');
      return;
    }
    if (csvStats.invalid > 0) {
      alert('빨간색 오류가 검출된 행이 포함되어 있습니다. 오류가 없는 정형화된 파일만 업로드 적용 가능합니다.');
      return;
    }

    if (csvImportMode === 'APPEND') {
      const confirmed = window.confirm(
        "현재 모드는 기존 문항을 삭제하지 않고 업로드 문항을 뒤에 추가합니다. 기존 문항이 앞에 남아 있어 업로드 순서와 다르게 보일 수 있습니다. 새 평가표로 교체하려면 ‘기존 항목 삭제 후 덮어쓰기’를 선택하세요. 계속 추가하시겠습니까?"
      );
      if (!confirmed) return;
    }

    const maxExistingOrder = items.reduce((max, item) => {
      const o = getStableOrderValue(item, 0);
      return o > max ? o : max;
    }, 0);

    const mappedItems: ChecklistItem[] = csvRowsToChecklistItems(csvRows, csvImportMode === 'APPEND' ? maxExistingOrder : 0);

    if (csvImportMode === 'OVERWRITE') {
      setItems(normalizeChecklistOrder(mappedItems));
    } else {
      setItems(prev => normalizeChecklistOrder([...prev, ...mappedItems]));
    }

    setShowCsvPreview(false);
    alert(`성공적으로 임시 장치에 등록되었습니다. 하단 우측의 '현 점검 템플릿 저장 확정하기' 단추를 마저 클릭해야 로컬 최종 영속화가 이뤄집니다.`);
  };

  /**
   * 신규 템플릿 점검 시기 분기를 생성 및 추가 복사본 탑재합니다.
   */
  const handleCreateNewQuarter = async () => {
    logFunctionCall('handleCreateNewQuarter', { newQuarterName, copySourceQuarter });
    const trimmed = newQuarterName.trim();
    if (!trimmed) {
      alert('신규 생성할 점검 시기 명칭을 기재해주십시오. (예: 2026년 3분기)');
      return;
    }
    
    // 내부 규격화된 코드 (예: "2026-Q3")
    const internalVal = formatQuarterToInternal(trimmed);
    const displayVal = formatQuarterToDisplay(internalVal);
    
    if (quartersList.includes(internalVal)) {
      alert(`이미 등록된 점검 시기입니다. (${displayVal})`);
      return;
    }

    let clonedItemsRaw: ChecklistItem[] = [];
    if (copySourceQuarter === 'master') {
      clonedItemsRaw = getInitialChecklist();
    } else {
      // 1. IndexedDB 대용량 캐시 우선 조회
      try {
        const idbSource = await getChecklistTemplateFromIndexedDB(copySourceQuarter, selectedIndustry);
        if (idbSource && Array.isArray(idbSource.items) && idbSource.items.length > 0) {
          clonedItemsRaw = idbSource.items;
        }
      } catch (_) {}

      // 2. 레거시 localStorage 폴백
      if (clonedItemsRaw.length === 0) {
        const sourceKey = `${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${copySourceQuarter}_${selectedIndustry}`;
        let stored = localStorage.getItem(sourceKey);
        if (!stored && selectedIndustry === getDefaultIndustry()) {
          stored = localStorage.getItem(`${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${copySourceQuarter}`);
        }
        if (stored) {
          try {
            clonedItemsRaw = JSON.parse(stored) as ChecklistItem[];
          } catch (e) {
            console.error('Failed to parse clone source items', e);
            clonedItemsRaw = getInitialChecklist();
          }
        } else {
          clonedItemsRaw = getInitialChecklist();
        }
      }
    }

    const clonedItems = normalizeChecklistOrder(clonedItemsRaw);
    const safeId = encodeToSafeId(`${internalVal}_${selectedIndustry}`);

    // IndexedDB에 대용량 문항 캐시 보존
    await saveChecklistTemplateToIndexedDB({
      key: `${internalVal}_${selectedIndustry}`,
      safeId,
      quarter: internalVal,
      industry: selectedIndustry,
      items: clonedItems,
      itemCount: clonedItems.length,
      updatedAt: new Date().toISOString()
    });

    // 소형 메타데이터만 localStorage에 안전 보존
    saveChecklistTemplateMetadataToLocalStorage({
      templateId: safeId,
      quarter: internalVal,
      industry: selectedIndustry,
      itemCount: clonedItems.length,
      useOfficerBonus: true,
      useDisasterDeduction: true,
      updatedAt: new Date().toISOString()
    });

    // Firestore에 신규 점검 시기 템플릿 즉각 전개 보존
    const docRef = doc(db, 'checklist_templates', safeId);
    
    setIsSyncing(true);
    let isCloudSyncSuccess = true;
    try {
      await runWithTimeout(setDoc(docRef, {
        id: safeId,
        quarter: internalVal,
        industry: selectedIndustry,
        items: clonedItems,
        updatedAt: new Date().toISOString()
      }), 2500);
      logEvent('TEMPLATE_SYNC', `Pre-initialized new cloned quarter templates on Firestore: /checklist_templates/${safeId}`);
    } catch (err: any) {
      isCloudSyncSuccess = false;
      console.error('Failed to pre-sync cloned quarter in Firestore', err);
    } finally {
      setIsSyncing(false);
    }

    const updatedQuarters = [internalVal, ...quartersList];
    setQuartersList(updatedQuarters);
    saveQuarters(updatedQuarters);

    // Firestore에 전체 가용 분기 목록 싱크 저장
    try {
      const globalQuartersRef = doc(db, 'checklist_templates', 'global_quarters');
      await runWithTimeout(setDoc(globalQuartersRef, {
        id: 'global_quarters',
        quarters: updatedQuarters,
        updatedAt: new Date().toISOString()
      }), 2500);
      logEvent('TEMPLATE_SYNC', `Successfully synchronized updated quarters list to Firestore: ${updatedQuarters.join(', ')}`);
    } catch (err) {
      isCloudSyncSuccess = false;
      console.warn('Failed to sync updated quarters list to Firestore', err);
    }

    setSelectedQuarter(internalVal);
    setItems(clonedItems);

    setNewQuarterName('');
    setCopySourceQuarter('master');
    setShowNewQuarterForm(false);
    
    if (isCloudSyncSuccess) {
      alert(`신규 점검 시기 '${displayVal}'가 완성되었습니다. 복사된 양식이 클라우드와 동일하게 동기화 완료되었습니다.`);
    } else {
      alert(`신규 점검 시기 '${displayVal}'가 로컬 장치에 안전하게 완성되었습니다.\n\n(안내: 현재 클라우드 저장 공간 할당량이 한시적으로 초과되어 기기 로컬 저장소에 우선 기록되었습니다. 무중단으로 점검을 작성하시고 조회하실 수 있습니다.)`);
    }
    logEvent('TEMPLATE', `Registered custom evaluation quarter: ${internalVal} (${displayVal}), cloned from: ${copySourceQuarter}`);
  };

  /** 「신규 점검 생성」 창을 엽니다. 기본값: 가장 최근 분기의 다음 분기, 원본은 가장 최근 분기. */
  const openNextInspectionForm = () => {
    const latest = latestQuarterCode(quartersList);
    const next = parseQuarterCode(nextQuarterCode(latest));
    if (next) { setNextYear(next.year); setNextQuarterNo(next.q); }
    setNextSourceQuarter(latest);
    setNextIndustries([...APP_CONFIG.INDUSTRIES]);
    setShowNextInspectionForm(true);
  };

  /**
   * 신규 점검 분기를 생성합니다.
   * - 선택한 업종마다 원본 분기의 Firestore 평가항목(checklist_templates)을 그대로 복사합니다.
   * - 대상 분기에 이미 평가항목이 있는 업종은 덮어쓰지 않고 건너뜁니다.
   * - 원본 분기에 평가항목이 없는 업종은 생성하지 않고 결과에 표시합니다.
   * - 새 분기를 전체 분기 목록(global_quarters) 맨 앞에 추가해 현장 점검의 기본 분기가 되게 합니다.
   */
  const handleCreateNextInspection = async () => {
    const target = `${nextYear}-Q${nextQuarterNo}`;
    const targetLabel = formatQuarterToDisplay(target);
    logFunctionCall('handleCreateNextInspection', { target, source: nextSourceQuarter, industries: nextIndustries });
    if (!isAdminUser) { alert('신규 점검은 관리자만 생성할 수 있습니다.'); return; }
    if (!nextSourceQuarter) { alert('평가항목을 복사할 원본 분기를 선택해 주세요.'); return; }
    if (!nextIndustries.length) { alert('업종을 1개 이상 선택해 주세요.'); return; }
    if (quartersList.includes(target)) { alert(`이미 등록된 점검 분기입니다. (${targetLabel})`); return; }
    if (!window.confirm(`${targetLabel} 신규 점검을 생성합니다.\n\n원본: ${formatQuarterToDisplay(nextSourceQuarter)}\n업종: ${nextIndustries.join(', ')}\n\n생성 후 ${targetLabel}이(가) 현장 점검의 기본 분기가 됩니다. 계속하시겠습니까?`)) return;

    setIsCreatingNext(true); setIsSyncing(true);
    const session = getCurrentSession();
    const actor = session ? session.id : 'unknown';
    try {
      const { created, skipped, missing, failed, quarters } = await createNextInspection({
        db, target, sourceQuarter: nextSourceQuarter, industries: nextIndustries, actor, localQuarters: quartersList,
      });
      if (!quarters) {
        alert(`${targetLabel} 신규 점검을 만들지 못했습니다.\n\n원본 분기에 평가항목 없음: ${missing.join(', ') || '-'}\n저장 실패: ${failed.join(', ') || '-'}\n\n분기 목록은 변경하지 않았습니다.`);
        return;
      }
      const updatedQuarters = quarters;
      setQuartersList(updatedQuarters);
      saveQuarters(updatedQuarters);
      setSelectedQuarter(target);
      setShowNextInspectionForm(false);
      logEvent('TEMPLATE', `Created next inspection quarter ${target} from ${nextSourceQuarter}: created=${created.join(',')} skipped=${skipped.join(',')} missing=${missing.join(',')} failed=${failed.join(',')}`);
      alert(`${targetLabel} 신규 점검이 생성되었습니다.\n\n생성: ${created.join(', ') || '-'}\n이미 있어 유지: ${skipped.join(', ') || '-'}\n원본 없음(미생성): ${missing.join(', ') || '-'}${failed.length ? '\n저장 실패: ' + failed.join(', ') : ''}\n\n원본이 없는 업종은 「업종별 평가항목 업로드」에서 불러오기 후 저장하세요.`);
    } catch (err: any) {
      alert(`신규 점검 생성 중 오류가 발생했습니다: ${err?.message || err}`);
    } finally {
      setIsCreatingNext(false); setIsSyncing(false);
    }
  };

  /**
   * @function handleDeleteQuarter
   * @description 현재 선택된 점검 시기(분기) 템플릿을 전체 업종에 대해 일괄 삭제합니다.
   *              작성 중이던 데이터 및 Firestore 클라우드의 각 industry 템플릿 문서를 영구 제거하고,
   *              로컬 스토리지 및 전역 가용 시기 목록에서도 영 속 제거합니다.
   *              최소 1개의 시기는 유지되어야 하므로, 1개뿐인 목록인 경우 조작이 차단됩니다.
   */
  const handleDeleteQuarter = async () => {
    logFunctionCall('handleDeleteQuarter', { targetQuarter: selectedQuarter });
    
    if (!isAdminUser) {
      alert('점검 시기(분기)를 삭제할 수 있는 권한이 없습니다. 관리자만 이용 가능합니다.');
      return;
    }

    const targetQuarter = selectedQuarter;
    if (!targetQuarter) {
      alert('삭제할 점검 시기가 존재하지 않습니다.');
      return;
    }

    if (quartersList.length <= 1) {
      alert('점검 시기는 최소 1가지 이상 존재해야 하므로 더 이상 삭제 제어가 불가합니다.');
      return;
    }

    const confirmMsg = `주의: [${targetQuarter}] 점검 시기 템플릿을 정말로 전면 삭제하시겠습니까?\n\n이 변경 사항은 Firestore 클라우드 원격지와 모든 업종별 문항 템플릿, 그리고 사용자 브라우저의 로컬 스토리지 백업 데이터까지 일괄 폐기합니다.\n(기존에 이미 완료 또는 임시 저장된 개별 작성 기록은 온전히 보존되나, 더 이상 신규 점검 작성 시 이 분기를 선택할 수 없게 되며 복구할 수 없습니다.)\n\n진행하시려면 '확인'을 눌러주십시오.`;
    
    if (!confirm(confirmMsg)) {
      logEvent('TEMPLATE_DELETE', `Canceled deleting quarter: ${targetQuarter}`);
      return;
    }

    setIsSyncing(true);

    const updatedQuarters = quartersList.filter(q => q !== targetQuarter);
    const nextQuarter = updatedQuarters[0] || '';

    // 1. 로컬 상태 먼저 삭제 확정
    setQuartersList(updatedQuarters);
    saveQuarters(updatedQuarters);
    setSelectedQuarter(nextQuarter);

    // 2. IndexedDB 및 localStorage 템플릿 삭제
    for (const industry of APP_CONFIG.INDUSTRIES) {
      deleteChecklistTemplateFromIndexedDB(targetQuarter, industry).catch(() => {});
      const key = `${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${targetQuarter}_${industry}`;
      localStorage.removeItem(key);
      localStorage.removeItem(`${key}_useOfficerBonus`);
      localStorage.removeItem(`${key}_useDisasterDeduction`);
      localStorage.removeItem(`safety_guardians_checklist_template_meta_${targetQuarter}_${industry}`);
    }

    const fallbackKey = `${APP_CONFIG.STORAGE_KEYS.CHECKLIST_TEMPLATES}_${targetQuarter}`;
    localStorage.removeItem(fallbackKey);
    localStorage.removeItem(`${fallbackKey}_useOfficerBonus`);
    localStorage.removeItem(`${fallbackKey}_useDisasterDeduction`);

    let isCloudError = false;

    try {
      // 3. Firestore 삭제는 allSettled
      const deleteResults = await Promise.allSettled(
        APP_CONFIG.INDUSTRIES.map(industry => {
          const safeId = encodeToSafeId(`${targetQuarter}_${industry}`);
          return deleteDoc(doc(db, 'checklist_templates', safeId));
        })
      );

      const hasFailure = deleteResults.some(r => r.status === 'rejected');
      if (hasFailure) {
        console.warn('[QUARTER_DELETE_FIREBASE_PARTIAL_FAILURE]', deleteResults);
        isCloudError = true;
      }

      // 4. global_quarters 갱신
      await setDoc(doc(db, 'checklist_templates', 'global_quarters'), {
        id: 'global_quarters',
        quarters: updatedQuarters,
        updatedAt: new Date().toISOString()
      });

      console.log('[QUARTER_DELETE_VERIFY]', {
        targetQuarter,
        updatedQuarters,
        deleteResults
      });
    } catch (err) {
      console.warn('[QUARTER_DELETE_FIREBASE_ERROR] Failed to update Firestore:', err);
      isCloudError = true;
    }

    if (isCloudError) {
      alert(`점검 시기 [${targetQuarter}]가 로컬 기기에서 완전히 삭제되었습니다.\n\n(참고: 클라우드 서버의 일부 데이터 삭제 과정에 오류가 발생했으나, 현재 기기의 삭제 상태는 안전하게 소거 및 유지됩니다.)`);
    } else {
      alert(`점검 시기 [${targetQuarter}]가 성공적으로 영구 삭제되었습니다.`);
    }

    setIsSyncing(false);
  };

  /**
   * 신규 단일 평가 문항을 화면상 목록 리스트에 직접 추가 삽입합니다.
   */
  const handleAddNewManualItem = () => {
    logFunctionCall('handleAddNewManualItem');
    if (!newQuestion.trim()) {
      alert('평가항목 내용을 정확히 상세 기술해 주시기 바랍니다.');
      return;
    }
    if (!newCriteria.trim()) {
      alert('평가기준(실무 가이드라인)을 입력해야 최종 등록이 가능합니다.');
      return;
    }

    const maxVal = newExcellentScore; // 최고 점수는 우수 점수 기준으로 강제 매핑 통일
    const nextNo = items.length > 0 ? Math.max(...items.map(itm => itm.no || 0)) + 1 : 1;

    const newItem: ChecklistItem = {
      id: `USR-${Date.now()}`,
      division: newDivision,
      subDivision: newSubDivision,
      detailDivision: newQuestion,
      question: newQuestion,
      criteria: newCriteria.trim(),
      maxScore: maxVal,
      scoreOptions: {
        우수: newExcellentScore,
        보통: newAverageScore,
        미흡: newPoorScore
      },
      selectedAnswer: null,
      comment: '',
      requirement: '',
      no: nextNo,
      displayNo: nextNo,
      questionNo: nextNo,
      sortOrder: nextNo,
      order: nextNo,
      required: true,
      useYn: true
    };

    setItems(prev => normalizeChecklistOrder([...prev, newItem]));
    setShowAddForm(false);
    
    // 폼 초기화
    setNewQuestion('');
    setNewCriteria('');
    logEvent('TEMPLATE', `Successfully added manual item: ${newItem.id}`);
  };

  /**
   * 특정 기존 문항의 텍스트 구성 요소들을 즉각 동적으로 수정 복원 관리합니다.
   * 
   * @param {string} itemId - 체크리스트 아이템 고유 ID
   * @param {'question'|'criteria'|'subDivision'} field - 변경할 필드 매칭 키 명칭
   * @param {string} value - 가변 대체될 문자열 값
   */
  const handleUpdateItemText = (itemId: string, field: 'question' | 'criteria' | 'subDivision', value: string) => {
    logFunctionCall('handleUpdateItemText', { itemId, field });
    setItems(prev =>
      prev.map(itm => {
        if (itm.id === itemId) {
          if (field === 'question') {
            return { ...itm, question: value, detailDivision: value };
          }
          return { ...itm, [field]: value };
        }
        return itm;
      })
    );
  };

  /**
   * 각 등급별(우수, 보통, 미흡) 점수 값을 화면 상에서 실시간으로 직접 수동 기입 변경합니다.
   * 이때 '최고 점수' 영역은 우수 점수의 크기와 일치하도록 완벽히 동조되어 릴리어링 수렴됩니다.
   * 
   * @param {string} itemId - 체크리스트 아이템 고유 ID
   * @param {'우수'|'보통'|'미흡'} scoreOption - 변경을 기할 지정 등급명칭
   * @param {string} valueString - 반영시킬 수치값 문자열
   */
  const handleUpdateItemScoreOption = (itemId: string, scoreOption: '우수' | '보통' | '미흡', valueString: string) => {
    logFunctionCall('handleUpdateItemScoreOption', { itemId, scoreOption, valueString });
    const parsed = parseInt(valueString, 10);
    const numericValue = isNaN(parsed) ? 0 : parsed;

    setItems(prev =>
      prev.map(itm => {
        if (itm.id === itemId) {
          const updatedOptions = { ...itm.scoreOptions, [scoreOption]: numericValue };
          // 법령 가이드: 우수 등급의 배점을 최고 점수로 실시간 강제 통일 지정 연동 처리
          const correctMax = updatedOptions.우수;
          return {
            ...itm,
            scoreOptions: updatedOptions,
            maxScore: correctMax
          };
        }
        return itm;
      })
    );
  };

  /**
   * 특정 안전보건 체크리스트 문항을 관리 목록에서 통째로 소거합니다.
   * 
   * @param {string} itemId - 문항 고유 ID
   */
  const handleDeleteItem = (itemId: string) => {
    logFunctionCall('handleDeleteItem', { itemId });
    if (confirm('해당 평가항목을 삭제하시겠습니까?')) {
      setItems(prev => normalizeChecklistOrder(prev.filter(itm => itm.id !== itemId), true));
      logEvent('TEMPLATE', `Removed item with id ${itemId}`);
    }
  };

  /**
   * 현재 점검 시기에 맞물린 체크리스트의 보전 구조물을 Firestore 및 로컬 영속화 스토리지에 확정 보존합니다.
   */
  const handleSaveWholeTemplate = async () => {
    console.log("[현 점검 템플릿 저장 클릭]");
    logFunctionCall('handleSaveWholeTemplate', { selectedQuarter, selectedIndustry, itemsCount: items.length });
    
    // 1단계: 사용자 권한 상태(role) 사전 검증
    if (!isAdminUser) {
      console.warn("[템플릿 저장 불허] 현재 사용자는 관리자 권한이 없어 저장이 불가능합니다.", currentUser);
      showToast("관리자 권한을 가졌을 때에만 평가 항목 템플릿을 저장할 수 있습니다.", "error");
      try {
        alert("저장 실패: 관리자만 평가항목을 저장할 수 있습니다.");
      } catch (_) {}
      return;
    }

    if (!items || items.length === 0) {
      showToast("저장할 문항이 존재하지 않습니다.", "error");
      try {
        alert("저장 실패: 저장할 문항이 없습니다.");
      } catch (_) {}
      return;
    }

    // 템플릿 저장 직전 정규화 적용 및 상태 업데이트
    const normalizedItems = normalizeChecklistOrder(items);
    setItems(normalizedItems);

    // 용량 측정 및 개발환경 진단 테이블
    const sizeInfo = measureTemplateSize(normalizedItems);
    const parsedYear = parseInt(selectedQuarter.split('-')[0], 10) || new Date().getFullYear();
    const parsedQuarterNum = selectedQuarter.split('-')[1] || 'Q4';

    if (process.env.NODE_ENV !== 'production' || (import.meta as any).env?.DEV) {
      console.table({
        year: parsedYear,
        quarter: selectedQuarter,
        category: selectedIndustry,
        itemCount: sizeInfo.itemCount,
        jsonSizeBytes: sizeInfo.jsonSizeBytes,
        jsonSizeKB: sizeInfo.jsonSizeKB,
        storageTarget: 'Firestore (Primary) + IndexedDB (Cache)'
      });
      // safety_guardians_* localStorage 사용량 키별 크기 진단
      analyzeLocalStorageUsage();
    }

    setIsSyncing(true);

    const safeId = encodeToSafeId(`${selectedQuarter}_${selectedIndustry}`);
    const docRef = doc(db, 'checklist_templates', safeId);
    const session = getCurrentSession();
    const currentUserId = session ? session.id : (currentUser?.id || 'anonymous');

    // 2단계: Firestore 원격 클라우드 저장 (Source of Truth - 마스터 원본)
    let isCloudSaveSuccess = false;
    let cloudSaveErrorMessage = '';

    if (user) {
      try {
        // 원격 Security Rules 호환 사용자 프로필 동기화 시도
        try {
          const activeUser = getCurrentSession();
          if (activeUser) {
            await syncUserProfile(activeUser);
          }
        } catch (syncErr) {
          console.warn('Pre-save profile synchronization warning:', syncErr);
        }

        // 기존 template의 생성 시점을 보존 전파
        let oldCreatedAt = new Date().toISOString();
        try {
          const oldDoc = await runWithTimeout(getDoc(docRef), 2000);
          if (oldDoc.exists()) {
            const data = oldDoc.data();
            if (data && data.createdAt) {
              oldCreatedAt = data.createdAt;
            }
          }
        } catch (e) {
          console.warn('Could not read past template for createdAt propagation:', e);
        }

        await runWithTimeout(setDoc(docRef, {
          id: safeId,
          quarter: selectedQuarter,
          industry: selectedIndustry,
          items: normalizedItems,
          useOfficerBonus: useOfficerBonus,
          useDisasterDeduction: useDisasterDeduction,
          createdAt: oldCreatedAt,
          updatedAt: new Date().toISOString(),
          createdBy: currentUserId,
          updatedBy: currentUserId,
        }), 3500);

        // 전체 가용 분기 목록도 함께 싱크 저장
        try {
          const globalQuartersRef = doc(db, 'checklist_templates', 'global_quarters');
          await runWithTimeout(setDoc(globalQuartersRef, {
            id: 'global_quarters',
            quarters: quartersList,
            updatedAt: new Date().toISOString()
          }), 2000);
          logEvent('TEMPLATE_SYNC', `Successfully synchronized quarters list to Firestore during template save: ${quartersList.join(', ')}`);
        } catch (gqErr) {
          console.warn('Failed to sync quarters list during template save', gqErr);
        }

        isCloudSaveSuccess = true;
        logEvent('TEMPLATE_SYNC', `Successfully synchronized ${items.length} items to Firestore path /checklist_templates/${safeId}`);
      } catch (cloudErr: any) {
        console.error('Firestore Template Save Error:', cloudErr);
        cloudSaveErrorMessage = cloudErr?.message || String(cloudErr);
      }
    } else {
      console.warn("[템플릿 클라우드 연동 건너뜀] 로그인이 되어 있지 않습니다. 로컬 저장만 반영합니다.");
    }

    // 3단계: IndexedDB 대용량 로컬 캐시 저장 (SafetyGuardiansInspectionDB -> checklistTemplates)
    let isIdbSaveSuccess = false;
    try {
      isIdbSaveSuccess = await saveChecklistTemplateToIndexedDB({
        key: `${selectedQuarter}_${selectedIndustry}`,
        safeId,
        quarter: selectedQuarter,
        year: parsedYear,
        quarterNum: parsedQuarterNum,
        industry: selectedIndustry,
        items: normalizedItems,
        useOfficerBonus: useOfficerBonus,
        useDisasterDeduction: useDisasterDeduction,
        itemCount: normalizedItems.length,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUserId
      });
      console.log(`[템플릿 IndexedDB 캐시 완료] Key: ${selectedQuarter}_${selectedIndustry} (${normalizedItems.length}문항)`);
    } catch (idbErr) {
      console.warn('[TEMPLATE_IDB_CACHE_WARN] IndexedDB cache save error:', idbErr);
    }

    // 4단계: localStorage 소형 메타데이터 저장 (대용량 questions[]는 배제하여 QuotaExceededError 원천 방지)
    let isLocalStorageMetaSuccess = false;
    try {
      isLocalStorageMetaSuccess = saveChecklistTemplateMetadataToLocalStorage({
        templateId: safeId,
        quarter: selectedQuarter,
        year: parsedYear,
        quarterNum: parsedQuarterNum,
        industry: selectedIndustry,
        itemCount: normalizedItems.length,
        useOfficerBonus,
        useDisasterDeduction,
        updatedAt: new Date().toISOString()
      });
    } catch (metaErr) {
      console.warn('[TEMPLATE_META_STORAGE_WARN]', metaErr);
    }

    // 5단계: 오래된 과거 분기 localStorage 대용량 레거시 캐시 안전 정리 (백그라운드 비동기)
    cleanupLegacyChecklistTemplateCache({
      currentQuarter: selectedQuarter,
      currentIndustry: selectedIndustry,
      protectedQuarters: ['2026-Q4', '2026-Q3']
    }).catch(cleanErr => console.warn('Background legacy template cleanup warning:', cleanErr));

    setIsSyncing(false);

    // 6단계: 사용자 피드백 안내 (클라우드 성공 여부를 최종 판정의 절대 기준으로 삼음)
    if (isCloudSaveSuccess) {
      if (!isIdbSaveSuccess && !isLocalStorageMetaSuccess) {
        showToast("체크리스트 양식이 원격 서버에 정상 저장되었습니다.", "success");
        try {
          alert("문항표는 서버에 정상 저장되었습니다.\n\n(안내: 기기 로컬 캐시 저장공간 부족으로 로컬 캐시는 생략되었으나, 클라우드 서버에 영구적으로 안전하게 저장되었습니다.)");
        } catch (_) {}
      } else {
        showToast("체크리스트 양식이 원격 클라우드에 영구 동기화 저장되었습니다!", "success");
        try {
          alert("체크리스트 양식이 정상적으로 저장되었습니다.");
        } catch (_) {}
      }
      return;
    }

    // 클라우드 저장이 진행되지 않은 경우 (오프라인 / 로그인 없음)
    if (!user) {
      if (isIdbSaveSuccess) {
        showToast("체크리스트 양식이 로컬 기기에 임시 보존되었습니다!", "success");
        try {
          alert("체크리스트 양식이 로컬 기기(IndexedDB)에 성공적으로 임시 완료/보존되었습니다.\n\n(※ 참고: 다른 관리자 및 사용자들과 원격 클라우드로도 실시간 공유·보존을 원하시면 우측 상단 '새 탭에서 열기' 링크를 클릭한 후, 구글 로그인 연동 상태로 최종 저장을 시도해 주십시오.)");
        } catch (_) {}
      } else {
        showToast("체크리스트 로컬 저장 실패", "error");
        try {
          alert("저장 실패: 로그인이 되어 있지 않으며 로컬 기기 저장에도 실패했습니다.");
        } catch (_) {}
      }
      return;
    }

    // 클라우드 저장 실패 처리
    const errStr = cloudSaveErrorMessage.toLowerCase();
    const isQuotaError = errStr.includes('resource-exhausted') || 
                         errStr.includes('quota-exceeded') || 
                         errStr.includes('quota limit exceeded') || 
                         errStr.includes('quota exceeded');

    if (isQuotaError && isIdbSaveSuccess) {
      logEvent('TEMPLATE_SYNC_QUOTA_BYPASS', 'Firestore quota exceeded, bypassed to successful local-only storage.');
      showToast("클라우드 할당량 제한으로 로컬 기기에 안전 보존되었습니다.", "success");
      try {
        alert("체크리스트 양식이 기기 로컬 저장소(IndexedDB)에 성공적으로 저장되었습니다.\n\n(안내: 클라우드 일일 사용량 한도로 인해 기기 로컬에 저장되었습니다. 점검 및 조회는 계속 무중단으로 이용하실 수 있습니다.)");
      } catch (_) {}
    } else {
      showToast("체크리스트 저장 중 오류가 발생했습니다.", "error");
      try {
        alert(`저장 실패: 원격 클라우드 동기화에 실패했습니다.\n\n이유: ${cloudSaveErrorMessage || '네트워크 연결 상태를 확인해 주십시오.'}`);
      } catch (_) {}
    }
  };

  // 2. 모든 로그인 사용자는 양식 조회 및 관람이 전면 허용됩니다.
  const isAuthorized = true;

  // 총점 계산용 누적
  const totalMaxScore = items.reduce((sum, itm) => sum + itm.maxScore, 0);

  return (
    <div id="templates-manager" className="space-y-6 max-w-7xl mx-auto px-1 animate-fade-in">
      
      {/* 화면 전체를 우대하는 토스트 성공/실패 경고 팝업창 연동 */}
      {notification && (
        <div 
          id="toast-notification-banner"
          className={`fixed top-5 right-5 z-[200] max-w-sm sm:max-w-md p-4 rounded-2xl shadow-2xl border flex items-start gap-3 transition-all duration-300 transform translate-y-0 scale-100 ${
            notification.type === 'success' 
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900 shadow-xl shadow-emerald-500/10'
              : notification.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900 shadow-xl shadow-rose-500/10'
              : notification.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-900 shadow-xl shadow-amber-500/10'
              : 'bg-indigo-50 border-indigo-200 text-indigo-900 shadow-xl shadow-indigo-500/10'
          }`}
        >
          {notification.type === 'success' ? (
            <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className={`w-5 h-5 shrink-0 mt-0.5 ${
              notification.type === 'error' 
                ? 'text-rose-600' 
                : notification.type === 'warning' 
                ? 'text-amber-500' 
                : 'text-indigo-500'
            }`} />
          )}
          <div className="flex-1 min-w-0 text-left">
            <strong className="text-[12px] font-black block mb-0.5">
              {notification.type === 'success' ? '정상 승인 완료' : notification.type === 'error' ? '작업 처리 오류' : '가이드 알림'}
            </strong>
            <p className="text-[11px] font-bold leading-relaxed">{notification.message}</p>
          </div>
          <button 
            type="button"
            onClick={() => setNotification(null)}
            className="text-slate-400 hover:text-slate-600 p-0.5 rounded-lg hover:bg-slate-200/50 transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      
      {/* 0. 대시보드 역할 간편 시뮬레이팅 패널 */}
      <div className="bg-gradient-to-r from-slate-800 to-indigo-950 p-3.5 rounded-2xl text-white flex flex-col md:flex-row justify-between items-center gap-3">
        <div className="flex items-center gap-2.5">
          <span className="p-1.5 bg-indigo-600/30 text-indigo-400 border border-indigo-500/20 rounded-lg">
            <Lock className="w-4 h-4" />
          </span>
          <div>
            <strong className="text-[11.5px] font-black block">관리자 전용 문항관리 콘솔 (ADMIN, MANAGER 허용 상태)</strong>
            <p className="text-[10px] text-slate-300">권한 통제 기준과 체크리스트 양식 제정 이력 가이드라인을 백엔드 연결성 있게 설계한 테스트 존입니다.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-300 whitespace-nowrap">권한 기어 변경:</span>
          <div className="flex gap-1">
            {['ADMIN', 'MANAGER', 'INSPECTOR', 'VIEWER', 'USER'].map(role => (
              <button
                key={role}
                onClick={() => handleRoleChange(role)}
                className={`py-1 px-2.5 text-[9.5px] rounded-lg font-extrabold border transition ${
                  currentUserRole === role
                    ? 'bg-white text-indigo-950 border-white font-black'
                    : 'bg-indigo-950/40 text-indigo-200 hover:bg-indigo-900/40 border-indigo-800/30'
                }`}
              >
                {role}
              </button>
            ))}
          </div>
        </div>
      </div>

      {isSyncing && (
        <div className="bg-indigo-50/70 border border-indigo-100 text-indigo-900 px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-[11px] font-bold shadow-sm animate-pulse">
          <div className="flex items-center gap-2">
            <RefreshCcw className="w-3.5 h-3.5 text-indigo-600 animate-spin" />
            <span>클라우드(Firebase) 실시간 동기화 완료 및 전송 중...</span>
          </div>
          <span className="text-[9.5px] bg-indigo-600 text-white rounded px-1.5 py-0.5 font-mono">ACTIVE SYNC ON</span>
        </div>
      )}

      {/* 1. 상단 인트로 바 및 선택 영역 */}
      <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
            <Layers className="w-5 h-5 text-indigo-600" />
            안전 표준 평가 문항 관리 및 점수 설계
          </h3>
          <p className="text-xs text-slate-500 mt-1">현장 안전 지침 개정에 적합하게 가변 체크리스트 문항을 수선하고, 등급별 배점을 커스텀 설계하여 동적으로 대지화합니다.</p>
        </div>

        {/* 상단 액션 단추 랙 및 시기/업종 필터 */}
        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500 whitespace-nowrap font-bold">점검 시기:</span>
            <select
              id="template-select-quarter"
              value={selectedQuarter}
              onChange={(e) => setSelectedQuarter(e.target.value)}
              className="py-2 px-3 border border-slate-200 rounded-lg font-bold focus:outline-none focus:border-indigo-600 bg-slate-50 text-slate-800 cursor-pointer text-xs"
            >
              {quartersList.map(q => (
                <option key={q} value={q}>{formatQuarterToDisplay(q)}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500 whitespace-nowrap font-bold">업종선택:</span>
            <select
              id="template-select-industry"
              value={selectedIndustry}
              onChange={(e) => setSelectedIndustry(e.target.value)}
              className="py-2 px-3 border border-slate-200 rounded-lg font-bold focus:outline-none focus:border-indigo-600 bg-slate-50 text-slate-800 cursor-pointer text-xs"
            >
              {APP_CONFIG.INDUSTRIES.map(ind => (
                <option key={ind} value={ind}>{ind}</option>
              ))}
            </select>
          </div>
          
          {isAdminUser && (
            <button
              id="btn-recover-past-50-questions"
              onClick={() => {
                logFunctionCall('triggerPastTemplateRecovery');
                setIsRecoveryModalOpen(true);
              }}
              className="py-2 px-3.5 bg-gradient-to-r from-amber-500 to-indigo-600 hover:from-amber-600 hover:to-indigo-700 text-white rounded-lg text-xs font-black transition flex items-center gap-1.5 cursor-pointer shadow-sm shadow-indigo-500/20"
              title="과거 완료점검에 보존된 50문항 스냅샷을 진단하여 신규 점검용 평가표로 안전 복원합니다."
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>과거 50문항 평가표 찾기</span>
            </button>
          )}

          {isAdminUser && (
            <button
              id="btn-create-next-inspection"
              onClick={openNextInspectionForm}
              disabled={isSyncing || isCreatingNext}
              className="py-2 px-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-black transition flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
              title="다음 분기 점검을 만들고 모든 업종의 평가항목을 이전 분기에서 복사합니다."
            >
              <Plus className="w-3.5 h-3.5" />
              <span>신규 점검 생성</span>
            </button>
          )}

          <button
            id="btn-create-new-quarter-trigger"
            onClick={() => { logFunctionCall('triggerNewQuarterForm'); setShowNewQuarterForm(true); }}
            className="py-2 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer ml-auto lg:ml-0 shadow-3xs"
          >
            <Plus className="w-3.5 h-3.5" />
            시기 추가
          </button>

          {isAdminUser && (
            <button
              id="btn-delete-current-quarter"
              onClick={handleDeleteQuarter}
              className="py-2 px-3 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer shadow-3xs"
              title="현재 선택된 점검 시기를 모든 업종 템플릿과 함께 영구 삭제합니다."
            >
              <Trash2 className="w-3.5 h-3.5" />
              시기 삭제
            </button>
          )}
        </div>
      </div>

      {/* 2. 신규 점검시기(분기) 생성 지면 모달 폼 */}
      {showNextInspectionForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="next-inspection-title">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 id="next-inspection-title" className="text-sm font-black text-slate-900 flex items-center gap-2"><Plus className="w-4 h-4 text-emerald-600" /> 신규 점검 생성</h3>
              <button type="button" aria-label="닫기" disabled={isCreatingNext} onClick={() => setShowNextInspectionForm(false)} className="p-1.5 rounded-lg hover:bg-slate-100"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 font-bold text-slate-600">점검 연도
                <select value={nextYear} disabled={isCreatingNext} onChange={e => setNextYear(Number(e.target.value))} className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 font-bold text-slate-800">
                  {Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 1 + i).map(y => <option key={y} value={y}>{y}년</option>)}
                </select>
              </label>
              <label className="space-y-1 font-bold text-slate-600">분기
                <select value={nextQuarterNo} disabled={isCreatingNext} onChange={e => setNextQuarterNo(Number(e.target.value))} className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 font-bold text-slate-800">
                  {[1, 2, 3, 4].map(q => <option key={q} value={q}>{q}분기</option>)}
                </select>
              </label>
            </div>
            <label className="block space-y-1 font-bold text-slate-600">평가항목 복사 원본
              <select value={nextSourceQuarter} disabled={isCreatingNext} onChange={e => setNextSourceQuarter(e.target.value)} className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 font-bold text-slate-800">
                {quartersList.map(q => <option key={q} value={q}>{formatQuarterToDisplay(q)}</option>)}
              </select>
            </label>
            <div className="space-y-1">
              <span className="font-bold text-slate-600">대상 업종</span>
              <div className="flex flex-wrap gap-3">
                {APP_CONFIG.INDUSTRIES.map(ind => (
                  <label key={ind} className="flex items-center gap-1.5 font-bold text-slate-700">
                    <input type="checkbox" disabled={isCreatingNext} checked={nextIndustries.includes(ind)}
                      onChange={() => setNextIndustries(prev => prev.includes(ind) ? prev.filter(x => x !== ind) : [...prev, ind])} />
                    {ind}
                  </label>
                ))}
              </div>
            </div>
            <ul className="bg-emerald-50 border border-emerald-100 rounded-xl p-3 space-y-1 text-[11px] text-slate-600 list-disc list-inside">
              <li><b>{formatQuarterToDisplay(`${nextYear}-Q${nextQuarterNo}`)}</b> 점검을 만들고, 선택한 업종의 평가항목을 <b>{nextSourceQuarter ? formatQuarterToDisplay(nextSourceQuarter) : '-'}</b>에서 그대로 복사합니다.</li>
              <li>생성한 분기가 현장 점검기록의 기본 분기가 됩니다. 기존 점검 기록은 변경되지 않습니다.</li>
              <li>이미 평가항목이 있는 업종은 덮어쓰지 않습니다. 원본이 없는 업종은 생성 후 「업종별 평가항목 업로드」로 등록하세요.</li>
            </ul>
            {quartersList.includes(`${nextYear}-Q${nextQuarterNo}`) && (
              <p className="text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2 font-bold">이미 등록된 분기입니다. 다른 분기를 선택하세요.</p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={isCreatingNext} onClick={() => setShowNextInspectionForm(false)} className="py-2 px-4 border border-slate-200 rounded-lg font-bold text-slate-600">취소</button>
              <button type="button" onClick={handleCreateNextInspection}
                disabled={isCreatingNext || !nextIndustries.length || !nextSourceQuarter || quartersList.includes(`${nextYear}-Q${nextQuarterNo}`)}
                className="py-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-black disabled:opacity-50 flex items-center gap-1.5">
                {isCreatingNext ? <RefreshCcw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                {isCreatingNext ? '생성 중…' : '신규 점검 생성'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showNewQuarterForm && (
        <div className="bg-white border border-indigo-200 p-5 rounded-2xl bg-indigo-50/10 space-y-4 shadow-sm animate-scale-up text-xs font-semibold">
          <div className="flex items-center justify-between border-b border-indigo-100 pb-2">
            <h4 className="font-extrabold text-indigo-950 text-[13px] flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-indigo-600" />
              새 점검 시기(분기) 창출 및 기초 양식 복제
            </h4>
            <button
              onClick={() => { logFunctionCall('closeNewQuarterForm'); setShowNewQuarterForm(false); }}
              className="p-1 hover:bg-slate-200 rounded-lg transition"
            >
              <X className="w-4 h-4 text-slate-400" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="input-new-quarter-name" className="text-slate-600 mb-1.5 block font-bold">점검 시기 한글 명칭</label>
              <input
                id="input-new-quarter-name"
                type="text"
                placeholder="예: 2026년 3분기"
                value={newQuarterName}
                onChange={(e) => setNewQuarterName(e.target.value)}
                className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-500 font-bold text-slate-800 text-xs"
              />
            </div>
            <div>
              <label htmlFor="select-clone-source" className="text-slate-600 mb-1.5 block font-bold">체크리스트 양식 연결복사 출처</label>
              <select
                id="select-clone-source"
                value={copySourceQuarter}
                onChange={(e) => setCopySourceQuarter(e.target.value)}
                className="w-full py-2.5 px-3 border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-500 text-xs text-slate-800 cursor-pointer"
              >
                <option value="master">안전보건 마스터 (빈 템플릿에서 새로 작성)</option>
                {quartersList.map(q => (
                  <option key={q} value={q}>{formatQuarterToDisplay(q)} 양식 내용 복제</option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              id="btn-cancel-new-quarter"
              onClick={() => { logFunctionCall('cancelNewQuarter'); setShowNewQuarterForm(false); }}
              className="py-1.5 px-3 border border-slate-200 hover:border-slate-300 text-slate-600 hover:bg-slate-100 transition rounded-lg cursor-pointer"
            >
              취소
            </button>
            <button
              id="btn-confirm-new-quarter"
              onClick={handleCreateNewQuarter}
              className="py-1.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition rounded-lg cursor-pointer"
            >
              점검표 양식 창건
            </button>
          </div>
        </div>
      )}

      {/* 2-1. 업종별 표준 평가항목 CSV 양식 */}
      <section id="standard-checklist-templates" className="bg-white p-5 rounded-2xl border border-emerald-200 space-y-3 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <strong className="text-slate-800 text-sm font-extrabold flex items-center gap-1.5">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              업종별 평가항목 업로드 (표준 CSV 양식)
            </strong>
            <p className="text-[11px] text-slate-500 leading-normal">
              업종 카드의 「불러오기」를 누르면 상단에서 선택한 <b>{selectedQuarter ? formatQuarterToDisplay(selectedQuarter) : '분기'}</b>의 해당 업종 평가항목으로 미리보기가 열립니다.
              미리보기에서 「적용」 후 반드시 <b>저장</b>해야 신규 점검에 반영됩니다. 수정한 CSV는 아래 「CSV 업로드」로 올리면 됩니다.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {APP_CONFIG.INDUSTRIES.map(industry => {
            const tpl = findStandardTemplate(industry);
            const active = industry === selectedIndustry;
            return (
              <div key={industry} className={`rounded-xl border p-3 flex flex-col gap-2 ${active ? 'border-emerald-500 bg-emerald-50/60' : 'border-slate-200 bg-slate-50/40'}`}>
                <div className="flex items-center justify-between">
                  <span className="font-black text-slate-800 text-sm">{industry}</span>
                  {active && <span className="text-[10px] font-bold text-emerald-700">현재 선택</span>}
                </div>
                {tpl ? (
                  <>
                    <span className="text-[11px] text-slate-500">{tpl.basis} 표준 · {tpl.itemCount}문항 · 만점 {tpl.totalMaxScore}점</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button type="button" onClick={() => handleDownloadStandardCsv(tpl)}
                        className="py-2 px-2 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg font-bold flex items-center justify-center gap-1 cursor-pointer">
                        <Download className="w-3.5 h-3.5" /> 양식
                      </button>
                      <button type="button" disabled={isSyncing} onClick={() => handleLoadStandardCsv(tpl)}
                        className="py-2 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50">
                        <Upload className="w-3.5 h-3.5" /> 불러오기
                      </button>
                    </div>
                  </>
                ) : (
                  <span className="text-[11px] text-slate-400">등록된 표준 양식이 없습니다. 빈 양식을 내려받아 작성 후 CSV 업로드를 이용하세요.</span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. CSV 엑셀 일괄 업로드 및 폼 다운로드 랙 */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-xs font-semibold">
        
        {/* CSV 전차 도우미 */}
        <div className="bg-gradient-to-br from-emerald-50 to-emerald-100/20 p-5 rounded-2xl border border-emerald-150 flex flex-col justify-between space-y-4">
          <div className="space-y-1">
            <strong className="text-slate-800 text-xs font-extrabold flex items-center gap-1.5">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              CSV 양식 파일 일괄 등록
            </strong>
            <p className="text-[11px] text-slate-500 leading-normal">
              표준 포맷 엑셀 양식인 CSV를 사용하여 수십여 개의 안전보건 규약 문항들을 단번에 밀어 넣어 점검을 진행할 수 있게 합니다.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* CSV 파일 양식 다운로드 단초 */}
            <button
              id="btn-download-csv-sample"
              onClick={handleDownloadCsvTemplate}
              className="py-2.5 px-3 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-xl font-bold transition flex items-center justify-center gap-1 cursor-pointer shadow-3xs"
            >
              <Download className="w-3.5 h-3.5" />
              빈 양식 다운로드
            </button>

            {/* CSV 파일 즉시 올리기 */}
            <input
              type="file"
              ref={csvInputRef}
              accept=".csv"
              onChange={handleCSVAttachment}
              className="hidden"
            />
            <button
              id="btn-trigger-csv-attachment"
              onClick={() => csvInputRef.current?.click()}
              className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition flex items-center justify-center gap-1 cursor-pointer shadow-sm"
            >
              <Upload className="w-3.5 h-3.5" />
              CSV 업로드
            </button>
          </div>
        </div>

        {/* 수성 통계 패널 기구 및 평가 범위 설정 */}
        <div className="bg-white p-5 rounded-2xl border border-slate-100 flex flex-col justify-between space-y-3">
          <div className="space-y-1">
            <strong className="text-slate-800 text-xs font-extrabold flex items-center gap-1.5">
              <FileCheck className="w-4 h-4 text-indigo-600" />
              템플릿 기본 배점 및 평가범위 지침
            </strong>
            <p className="text-[11px] text-slate-400 leading-normal">이번 분기 배점 스냅샷 및 추가 가/감점 항목 포함 여부를 제정합니다.</p>
          </div>
          <div className="grid grid-cols-2 gap-2 text-center pt-1.5">
            <div className="bg-slate-50 p-2 rounded-xl border border-slate-100">
              <span className="text-slate-400 text-[9px] font-bold block mb-0.5">총 문항 수</span>
              <strong className="text-xs font-black text-slate-900 font-mono">{items.length} 개</strong>
            </div>
            <div className="bg-slate-50 p-2 rounded-xl border border-slate-100">
              <span className="text-slate-400 text-[9px] font-bold block mb-0.5">기본 최고합점</span>
              <strong className="text-xs font-black text-indigo-600 font-mono">{totalMaxScore} 점</strong>
            </div>
          </div>
          <div className="space-y-2 pt-2 border-t border-slate-100 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-slate-600 font-bold flex items-center gap-1">🎖️ 직책가 가점 (+15 한도)</span>
              <button
                id="toggle-manager-officer-bonus"
                onClick={() => {
                  setUseOfficerBonus(!useOfficerBonus);
                  logEvent('TEMPLATE', 'Toggled useOfficerBonus in manager', { nextValue: !useOfficerBonus });
                }}
                className={`py-1 px-2 text-[10px] font-extrabold rounded-lg border transition cursor-pointer ${
                  useOfficerBonus
                    ? 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700'
                    : 'bg-slate-100 text-slate-400 border-slate-200 hover:bg-slate-200'
                }`}
              >
                {useOfficerBonus ? '포함(활성)' : '제외(비활성)'}
              </button>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-600 font-bold flex items-center gap-1">🏥 재해현황 감점 적용</span>
              <button
                id="toggle-manager-disaster-deduction"
                onClick={() => {
                  setUseDisasterDeduction(!useDisasterDeduction);
                  logEvent('TEMPLATE', 'Toggled useDisasterDeduction in manager', { nextValue: !useDisasterDeduction });
                }}
                className={`py-1 px-2 text-[10px] font-extrabold rounded-lg border transition cursor-pointer ${
                  useDisasterDeduction
                    ? 'bg-rose-600 text-white border-rose-600 hover:bg-rose-700'
                    : 'bg-slate-100 text-slate-400 border-slate-200 hover:bg-slate-200'
                }`}
              >
                {useDisasterDeduction ? '포함(활성)' : '제외(비활성)'}
              </button>
            </div>
          </div>
        </div>

        {/* 임시 조치 랙 */}
        <div className="bg-slate-900 text-slate-200 p-5 rounded-2xl border border-slate-800 flex flex-col justify-between space-y-3">
          <div>
            <span className="text-[10px] text-slate-400 block font-bold leading-none uppercase">Standard control board</span>
            <strong className="text-white text-xs font-black block mt-1.5">가용 템플릿 제어 수선</strong>
          </div>
          <div className="space-y-2">
            {isAdminUser && (
              <button
                id="btn-recover-past-50-questions-control-box"
                onClick={() => {
                  logFunctionCall('triggerPastTemplateRecoveryControlBox');
                  setIsRecoveryModalOpen(true);
                }}
                className="w-full py-2 px-3 bg-gradient-to-r from-amber-500 to-indigo-600 hover:from-amber-600 hover:to-indigo-700 text-white rounded-xl font-black text-[11px] transition flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>과거 50문항 평가표 찾기</span>
              </button>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                id="btn-clear-all-template-items"
                onClick={() => {
                  logFunctionCall('clearAllItems');
                  if (confirm('현재 점검 표준문항들을 목록에서 전부 소거하시겠습니까? 삭제 후 최종 저장 확정하기 단추를 눌러야 완정 삭제가 공표됩니다.')) {
                    setItems([]);
                  }
                }}
                className="py-2 px-2.5 bg-rose-950/40 border border-rose-900/50 hover:bg-rose-900/60 text-rose-300 rounded-xl text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                전체삭제
              </button>
              <button
                id="btn-reset-standard-checklist"
                onClick={() => {
                  if (confirm('가장 표준화된 마스터 가이드 세트를 기반으로 항목을 복원 충족하시겠습니까?')) {
                    setItems(getInitialChecklist());
                  }
                }}
                className="py-2 px-2.5 bg-slate-800 hover:bg-slate-750 text-slate-300 border border-slate-700 rounded-xl text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1"
              >
                <RefreshCcw className="w-3 h-3" />
                마스터 복구
              </button>
            </div>
          </div>
        </div>

      </div>

      {/* 8문항 감지 시 50문항 복원 권장 배너 */}
      {items.length <= 8 && isAdminUser && (
        <div 
          id="banner-recommend-50-recovery"
          className="bg-gradient-to-r from-amber-50 via-indigo-50 to-amber-50 border border-indigo-200/80 p-4 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3 text-xs shadow-xs animate-fade-in"
        >
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-amber-100 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <strong className="text-slate-900 block text-xs font-black">
                현재 기본 {items.length}문항이 등록되어 있습니다 (정규 50문항 평가표 미등록 상태)
              </strong>
              <p className="text-[11px] text-slate-600 font-medium mt-0.5">
                과거 실제 50문항으로 완료했던 점검 기록에서 문항 정의를 안전하게 추출하여 원본 50문항 평가표로 즉시 복원할 수 있습니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              logFunctionCall('triggerPastTemplateRecoveryFromBanner');
              setIsRecoveryModalOpen(true);
            }}
            className="shrink-0 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs rounded-xl shadow-xs transition flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>과거 50문항 평가표 찾기 및 복구</span>
          </button>
        </div>
      )}

      {/* 4. 현 수동 신규 점검문항 기입 폼 */}
      {showAddForm ? (
        <div className="bg-white p-5 rounded-2xl border-2 border-dashed border-indigo-200/80 space-y-4 animate-fade-in text-xs font-semibold">
          <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
            <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
              <BookOpen className="w-4 h-4 text-indigo-600" />
              안전 평가문항 직접 기술 (수동 추가)
            </h4>
            <button onClick={() => setShowAddForm(false)} className="text-slate-400 hover:text-slate-600">
              <X className="w-4 h-4" />
            </button>
          </div>
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <span className="text-slate-500 mb-1 block font-bold">대분류 분류지정</span>
              <select
                id="add-template-div"
                value={newDivision}
                onChange={(e) => {
                  setNewDivision(e.target.value);
                  let fallbackSub = '위험성평가';
                  if (e.target.value === '위험요인 파악 및 통제') {
                    fallbackSub = '현장안전관리';
                  } else if (e.target.value === '안전보건직책자평가') {
                    fallbackSub = '직책자 점검';
                  } else if (e.target.value === '재해현황') {
                    fallbackSub = '감점 검토';
                  }
                  setNewSubDivision(fallbackSub);
                }}
                className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 cursor-pointer"
              >
                {DIVISION_PRESETS.map(div => (
                  <option key={div} value={div}>{div}</option>
                ))}
              </select>
            </div>

            <div>
              <span className="text-slate-500 mb-1 block font-bold">소속 소분류명</span>
              <input
                id="add-template-sub"
                type="text"
                placeholder="예: 위험성평가, 보호구"
                value={newSubDivision}
                onChange={(e) => setNewSubDivision(e.target.value)}
                className="w-full py-2 px-3 border border-slate-250 rounded-lg bg-slate-50 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-100 pt-3">
            <div>
              <span className="text-indigo-600 mb-1 block font-extrabold">우수 등급 배점 (최고점 연동)</span>
              <input
                id="add-template-exc-score"
                type="number"
                value={newExcellentScore}
                onChange={(e) => {
                  const val = e.target.value;
                  const parsed = parseInt(val, 10);
                  setNewExcellentScore(isNaN(parsed) ? 0 : parsed);
                }}
                className="w-full py-1.5 px-3 border border-indigo-200 rounded-lg bg-white font-extrabold text-indigo-950 focus:outline-none"
              />
            </div>
            <div>
              <span className="text-amber-600 mb-1 block font-extrabold">보통 등급 배점</span>
              <input
                id="add-template-avg-score"
                type="number"
                value={newAverageScore}
                onChange={(e) => {
                  const val = e.target.value;
                  const parsed = parseInt(val, 10);
                  setNewAverageScore(isNaN(parsed) ? 0 : parsed);
                }}
                className="w-full py-1.5 px-3 border border-amber-200 rounded-lg bg-white font-extrabold text-amber-950 focus:outline-none"
              />
            </div>
            <div>
              <span className="text-rose-600 mb-1 block font-extrabold">미흡 등급 배점</span>
              <input
                id="add-template-poor-score"
                type="number"
                value={newPoorScore}
                onChange={(e) => {
                  const val = e.target.value;
                  const parsed = parseInt(val, 10);
                  setNewPoorScore(isNaN(parsed) ? 0 : parsed);
                }}
                className="w-full py-1.5 px-3 border border-rose-200 rounded-lg bg-white font-extrabold text-rose-950 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 pt-3">
            <div>
              <span className="text-slate-500 mb-1 block font-bold">평가항목 <span className="text-rose-500">*</span></span>
              <input
                id="add-template-question"
                type="text"
                placeholder="예: 위험성평가 실시 여부"
                value={newQuestion}
                onChange={(e) => setNewQuestion(e.target.value)}
                className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 text-xs"
              />
            </div>
            <div>
              <span className="text-slate-500 mb-1 block font-bold">평가기준 <span className="text-rose-500">*</span></span>
              <input
                id="add-template-criteria"
                type="text"
                placeholder="예: 정기적으로 위험성평가를 실시하고 개선조치를 보전 보관하는가"
                value={newCriteria}
                onChange={(e) => setNewCriteria(e.target.value)}
                className="w-full py-2 px-3 border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none text-slate-800 text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2.5">
            <button
              id="btn-cancel-add"
              onClick={() => setShowAddForm(false)}
              className="py-1.5 px-3 border border-slate-200 rounded-lg hover:bg-slate-50 transition"
            >
              닫기
            </button>
            <button
              id="btn-save-new-item"
              onClick={handleAddNewManualItem}
              className="py-1.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition flex items-center gap-1 cursor-pointer font-bold"
            >
              <CheckCircle className="w-3.5 h-3.5" />
              문항 확정 등록
            </button>
          </div>
        </div>
      ) : (
        <button
          id="btn-template-add-form"
          onClick={() => setShowAddForm(true)}
          className="w-full py-3.5 border-2 border-dashed border-indigo-250 text-indigo-600 hover:text-indigo-700 hover:border-indigo-400 bg-white rounded-2xl font-bold transition flex items-center justify-center gap-1.5 cursor-pointer text-xs"
        >
          <Plus className="w-4 h-4" />
          신규 안전 표준 평가문항 수동 기입 추가하기
        </button>
      )}

      {/* 5. 로드 목록 테이블 레이아웃 개선부 (요청: 대분류/소분류 경로, 굵은 평가항목, pill 점수박스 구성) */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden text-xs font-semibold">
        <div className="bg-slate-50 px-6 py-3 border-b border-slate-100 flex items-center justify-between">
          <span className="text-slate-700 font-extrabold flex items-center gap-1">
            <FileCheck className="w-4 h-4 text-indigo-600" />
            평가항목 상세목록 및 점수 배정 테이블
          </span>
          <span className="text-[10px] text-slate-400">※ 사용자가 우수 점수를 변경하면 최고 점수도 동일하게 자동 정합 변경됩니다.</span>
        </div>

        {items.length === 0 ? (
          <div className="p-12 text-center space-y-3 bg-white">
            <AlertCircle className="w-10 h-10 text-slate-200 mx-auto" />
            <div className="space-y-1">
              <strong className="text-slate-700 block text-sm">등록된 가이드 문항이 부재합니다</strong>
              <p className="text-slate-400 text-xs">상단의 [CSV 일괄 업로드] 혹은 수동 기입을 통해 분기 평가표 기틀을 완성해 주십시오.</p>
            </div>
          </div>
        ) : (
          <div className="overflow-y-auto divide-y divide-slate-100 px-6 max-h-[700px]">
            {items.map((item, idx) => (
              <div 
                id={`template-item-${item.id}`} 
                key={item.id} 
                className="py-5 flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 bg-white hover:bg-slate-50/20 px-3 rounded-xl transition duration-150"
              >
                
                {/* 문항 본문 상세 기입부 */}
                <div className="flex-1 w-full space-y-2">
                  
                  {/* 대분류 > 소분류 경로 디스플레이 */}
                  <div className="flex items-center gap-1 text-[11px] font-black text-indigo-700 bg-indigo-50/70 py-1 px-3.5 rounded-full inline-flex border border-indigo-100/50">
                    <span className="font-extrabold text-slate-400 mr-2 border-r border-indigo-200 pr-2 font-mono">No.{item.displayNo ?? item.no ?? item.order ?? (idx + 1)}</span>
                    <span>{item.division}</span>
                    <ChevronRight className="w-3.5 h-3.5 text-indigo-300" />
                    <input
                      type="text"
                      value={item.subDivision}
                      onChange={(e) => handleUpdateItemText(item.id, 'subDivision', e.target.value)}
                      className="font-black text-indigo-950 bg-transparent border-b border-transparent focus:border-indigo-400 focus:outline-none min-w-[80px]"
                      placeholder="소분류 명칭"
                    />
                  </div>
                  
                  {/* 굵고 크게 부합하는 평가항목 텍스트 박스 */}
                  <div className="w-full">
                    <input
                      id={`edit-question-${item.id}`}
                      type="text"
                      value={item.question}
                      onChange={(e) => handleUpdateItemText(item.id, 'question', e.target.value)}
                      className="w-full py-1 text-slate-900 font-extrabold text-[13px] tracking-tight leading-normal border-b border-transparent hover:border-slate-200 focus:border-indigo-500 focus:outline-none transition-all pl-0.5"
                      placeholder="평가항목을 굵고 정확히 명시해 주십시오"
                    />
                  </div>
                  
                  {/* 작은 회색 글씨의 평가 기준 설명지 */}
                  <div className="pl-0.5 w-full">
                    <input
                      id={`edit-criteria-${item.id}`}
                      type="text"
                      value={item.criteria}
                      onChange={(e) => handleUpdateItemText(item.id, 'criteria', e.target.value)}
                      className="w-full py-0.5 text-[11px] text-slate-400 font-medium placeholder-slate-350 focus:outline-none focus:border-indigo-400 border-b border-transparent bg-transparent leading-relaxed"
                      placeholder="회색 보조 기준 설명지를 서술해 주십시오"
                    />
                  </div>
                </div>

                {/* 우측 배점 조작 랙 (Pill 색상 구조화) */}
                <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto shrink-0 justify-end border-t xl:border-t-0 border-dashed border-slate-100 pt-3 xl:pt-0">
                  <div className="flex items-center gap-2">
                    
                    {/* 우수 Pill (파란색 계열) */}
                    <div className="flex items-center gap-1.5 bg-blue-100/50 px-3 py-1 rounded-full border border-blue-200 text-xs font-bold text-blue-700">
                      <span>우수:</span>
                      <input
                        id={`edit-score-excellent-${item.id}`}
                        type="number"
                        value={item.scoreOptions.우수}
                        onChange={(e) => handleUpdateItemScoreOption(item.id, '우수', e.target.value)}
                        className="w-10 text-center bg-white border border-blue-150 rounded-md py-0.5 text-blue-900 font-extrabold font-mono focus:outline-none focus:ring-2 focus:ring-blue-100 text-xs shadow-2xs"
                      />
                    </div>

                    {/* 보통 Pill (노란색/주황색 계열) */}
                    <div className="flex items-center gap-1.5 bg-amber-100/50 px-3 py-1 rounded-full border border-amber-200 text-xs font-bold text-amber-700">
                      <span>보통:</span>
                      <input
                        id={`edit-score-average-${item.id}`}
                        type="number"
                        value={item.scoreOptions.보통}
                        onChange={(e) => handleUpdateItemScoreOption(item.id, '보통', e.target.value)}
                        className="w-10 text-center bg-white border border-amber-150 rounded-md py-0.5 text-amber-900 font-extrabold font-mono focus:outline-none focus:ring-2 focus:ring-amber-100 text-xs shadow-2xs"
                      />
                    </div>

                    {/* 미흡 Pill (빨간색 계열) */}
                    <div className="flex items-center gap-1.5 bg-rose-100/50 px-3 py-1 rounded-full border border-rose-200 text-xs font-bold text-rose-700">
                      <span>미흡:</span>
                      <input
                        id={`edit-score-poor-${item.id}`}
                        type="number"
                        value={item.scoreOptions.미흡}
                        onChange={(e) => handleUpdateItemScoreOption(item.id, '미흡', e.target.value)}
                        className="w-10 text-center bg-white border border-rose-150 rounded-md py-0.5 text-rose-900 font-extrabold font-mono focus:outline-none focus:ring-2 focus:ring-rose-100 text-xs shadow-2xs"
                      />
                    </div>

                  </div>

                  {/* 최고 점수 중립 색상 Pill 연동 */}
                  <div className="bg-slate-100 text-slate-600 px-3.5 py-1.5 rounded-full border border-slate-200 font-mono text-[10.5px] font-black shadow-2xs shrink-0 select-none">
                    최고 {item.maxScore}점
                  </div>

                  {/* 단일 삭제 버튼 */}
                  <button
                    id={`btn-template-delete-${item.id}`}
                    onClick={() => handleDeleteItem(item.id)}
                    className="p-1.5 hover:bg-rose-50 text-slate-400 hover:text-rose-600 border border-slate-200 rounded-full transition cursor-pointer shrink-0"
                    title="해당 문항 제거"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

              </div>
            ))}
          </div>
        )}

        {/* 하단 최종 영속 보존 버튼바 */}
        <div className="bg-slate-50 px-6 py-4 flex flex-col sm:flex-row justify-between items-center border-t border-slate-100 gap-3">
          <span className="text-[11px] text-slate-450 font-medium">※ 입력 편집된 가이드 라인은 하단 저장 버튼을 클릭해야 사업장 실제 평점 시스템에 적용 완료됩니다.</span>
          <button
            id="btn-template-save-all"
            type="button"
            onClick={handleSaveWholeTemplate}
            className={`w-full sm:w-auto py-2.5 px-6 text-xs font-bold rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer ${
              isAdminUser 
                ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-600/10' 
                : 'bg-slate-200 hover:bg-slate-300 text-slate-500 opacity-75'
            }`}
            title={isAdminUser ? "전체 평가 문항을 클라우드에 최종 저장 확정합니다." : "조회 전용: 관리자 권한을 가졌을 시에만 저장할 수 있습니다."}
          >
            <Save className={`w-4 h-4 ${isAdminUser ? 'text-white' : 'text-slate-400'}`} />
            {isAdminUser ? "현 점검 템플릿 저장 확정하기" : "저장 불가 (조회 권한 전용)"}
          </button>
        </div>
      </div>

      {/* 6. CSV 일괄 업로드 정밀 검증 및 수렴 미리보기 모달창 */}
      {showCsvPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-3xs animate-fade-in text-xs font-semibold">
          <div className="bg-white rounded-3xl max-w-5xl w-full border border-slate-200 shadow-2xl flex flex-col max-h-[85vh] overflow-hidden animate-scale-up">
            
            {/* 모달 톱 바 */}
            <div className="px-6 py-4.5 bg-slate-50 border-b border-slate-150 flex items-center justify-between">
              <div className="flex items-center gap-2.5 text-emerald-700">
                <FileSpreadsheet className="w-5 h-5" />
                <h3 className="text-sm font-black uppercase tracking-tight">CSV 업로드 파일 분석 미리보기 및 적격 검증</h3>
              </div>
              <button
                onClick={() => setShowCsvPreview(false)}
                className="p-1 hover:bg-slate-200 rounded-lg transition"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* 모달 본문 지면 */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              
              {/* 파일 상태 정보 bento 카드 */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="bg-slate-50/70 p-3 rounded-xl border border-slate-100">
                  <span className="text-[10px] text-slate-400 block font-bold mb-0.5">업로드 파일명</span>
                  <strong className="text-slate-800 text-[11.5px] truncate block" title={csvFileName}>{csvFileName}</strong>
                </div>
                <div className="bg-slate-50/70 p-3 rounded-xl border border-slate-100 text-center">
                  <span className="text-[10px] text-slate-400 block font-bold mb-0.5">총 레코드 행 수</span>
                  <strong className="text-slate-800 text-sm font-black font-mono">{csvStats.total} 행</strong>
                </div>
                <div className="bg-emerald-50/35 p-3 rounded-xl border border-emerald-100 text-center">
                  <span className="text-[10px] text-emerald-500 block font-bold mb-0.5">정상 적격 항목</span>
                  <strong className="text-emerald-700 text-sm font-black font-mono">✓ {csvStats.valid} 건</strong>
                </div>
                <div className={`p-3 rounded-xl text-center ${csvStats.invalid > 0 ? 'bg-rose-50 border border-rose-150 animate-pulse' : 'bg-slate-50/70 border border-slate-100'}`}>
                  <span className={`text-[10px] block font-bold mb-0.5 ${csvStats.invalid > 0 ? 'text-rose-600' : 'text-slate-400'}`}>검증 오류 항목</span>
                  <strong className={`text-sm font-black font-mono ${csvStats.invalid > 0 ? 'text-rose-600' : 'text-slate-650'}`}>✗ {csvStats.invalid} 건</strong>
                </div>
              </div>

              {/* 업로드 방식 라우터 선택 (요청: 기존 항목 유지 후 추가 vs 기존 항목 삭제 후 덮어쓰기) */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5">
                <strong className="text-slate-700 block text-[11.5px]">데이터 적용 방식 선택</strong>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer text-xs">
                    <input
                      type="radio"
                      name="csvImportMode"
                      value="APPEND"
                      checked={csvImportMode === 'APPEND'}
                      onChange={() => setCsvImportMode('APPEND')}
                      className="w-4 h-4 text-indigo-600 border-slate-300 focus:ring-indigo-500"
                    />
                    <span>기존 항목 유지 후 추가 (기본값)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-xs">
                    <input
                      type="radio"
                      name="csvImportMode"
                      value="OVERWRITE"
                      checked={csvImportMode === 'OVERWRITE'}
                      onChange={() => setCsvImportMode('OVERWRITE')}
                      className="w-4 h-4 text-indigo-600 border-slate-300 focus:ring-indigo-500"
                    />
                    <span className="text-rose-600 font-bold">기존 항목 삭제 후 덮어쓰기 (Overwrite)</span>
                  </label>
                </div>
              </div>

              {/* 파싱 프리뷰 데이터 행 뷰어 */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
                <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 text-[10px] text-slate-500 font-bold">
                  파싱 데이터 테이블 미리보기
                </div>
                <div className="max-h-[300px] overflow-y-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-100/50 text-[10px] text-slate-500 font-extrabold border-b border-slate-200">
                        <th className="p-3">CSV 행번호</th>
                        <th className="p-3">문항번호</th>
                        <th className="p-3">대분류</th>
                        <th className="p-3">소분류</th>
                        <th className="p-3">평가항목</th>
                        <th className="p-3 text-center">우수</th>
                        <th className="p-3 text-center">보통</th>
                        <th className="p-3 text-center">미흡</th>
                        <th className="p-3 text-center">최고</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-[11px]">
                      {csvRows.map((row) => (
                        <React.Fragment key={row.csvLineNo}>
                          <tr className={`${row.error ? 'bg-rose-50/80 text-rose-950 font-bold' : 'text-slate-800'}`}>
                            <td className="p-3 font-mono text-slate-400"># {row.csvLineNo}</td>
                            <td className="p-3 font-mono text-slate-700 font-bold">No. {row.itemNo}</td>
                            <td className="p-3 font-bold">{row.majorCategory || '미입력'}</td>
                            <td className="p-3">{row.subCategory || '미입력'}</td>
                            <td className="p-3 max-w-xs truncate" title={row.item}>{row.item || '미입력'}</td>
                            <td className="p-3 text-center font-bold text-indigo-600">{row.excellentScore}</td>
                            <td className="p-3 text-center font-bold text-amber-600">{row.normalScore}</td>
                            <td className="p-3 text-center font-bold text-rose-600">{row.poorScore}</td>
                            <td className="p-3 text-center font-black text-slate-900">{row.maxScore}</td>
                          </tr>
                          {row.error && (
                            <tr className="bg-rose-50/50">
                              <td colSpan={9} className="p-2.5 px-6 border-b border-rose-150 text-[10px] text-rose-600 font-bold leading-normal">
                                <span className="inline-flex gap-1 items-center bg-white px-2 py-0.5 rounded border border-rose-200 shadow-3xs select-none">
                                  <AlertCircle className="w-3" />
                                  <span>{row.csvLineNo}행: {row.error}</span>
                                </span>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

            {/* 모달 풋 콘트롤 */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-150 flex items-center justify-between">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">CSV upload system</span>
              <div className="flex gap-2">
                <button
                  onClick={() => setShowCsvPreview(false)}
                  className="py-2 px-4 border border-slate-200 hover:border-slate-300 bg-white text-slate-600 rounded-xl transition hover:bg-slate-50 cursor-pointer"
                >
                  취소
                </button>
                <button
                  id="btn-apply-csv-confirm"
                  onClick={handleApplyCSVImport}
                  disabled={csvStats.invalid > 0}
                  className={`py-2 px-6 font-black rounded-xl transition shadow-sm cursor-pointer flex items-center gap-1.5 ${
                    csvStats.invalid > 0
                      ? 'bg-slate-300 text-slate-500 cursor-not-allowed border border-slate-200'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  }`}
                >
                  <CheckCircle className="w-4 h-4" />
                  업로드 적용
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* 7. 과거 완료점검 50문항 평가표 진단 및 복원 모달 */}
      <PastTemplateRecoveryModal
        isOpen={isRecoveryModalOpen}
        onClose={() => setIsRecoveryModalOpen(false)}
        currentUser={currentUser}
        currentQuarter={selectedQuarter}
        currentIndustry={selectedIndustry}
        inspections={inspections}
        onRecoveryComplete={handleRecoveryComplete}
        showToast={showToast}
      />

    </div>
  );
}
