/**
 * @file WorkplaceStatusManagement.tsx
 * @description 전국 사업장별 법정 기계설비 명세, 안전보건관리 선임 상태, 상주 근로 인력 현황, 
 *              위험성평가 취득내역을 사업장별로 분할하여 작성/저장/수정할 수 있도록 제공하는 총괄 통제 화면 컴포넌트입니다.
 *              각 기능 및 상태 관리는 개개 사업장 고유 ID에 매핑되는 딕셔너리 데이터 구조로 로컬 스토리지에 영속화됩니다.
 *              관리자 계정은 신규 사업장 등록 및 비활성화/일시중지/운영종료 등의 행정 제어 기능을 추가로 영위합니다.
 */

import { getDefaultIndustry, getIndustries } from '../config/companyBranding';
import React, { useState, useEffect, useMemo } from 'react';
import { WorkplaceStatus, CurrentUser, Workplace } from '../types';
import { APP_CONFIG } from '../config';
import { WORKPLACES } from '../data/workplaces';
import { normalizeManagementStart, resolveManagementStart } from '../utils/monthlyChecklists/monthlyManagementPeriod';
import { logFunctionCall, logEvent } from '../utils/logger';
import { db } from '../utils/firebase';
import { saveWorkplaceStatusToRemote, saveWorkplaceToCloud } from '../utils/firebaseSync';
import { validateWorkerInputs } from '../utils/workplaceStatusHelper';
import { isUserAdmin } from '../utils/authHelper';
import { getCanonicalWorkplaceId } from '../utils/correctiveActionUtils';
import WorkplaceStatusTab, { getInitialWorkplaceStatus } from './WorkplaceStatusTab';
import AccidentStatusTab from './AccidentStatusTab';
import LegalComplianceTab from './LegalComplianceTab';
import SafetyHealthGoalsTab from './SafetyHealthGoalsTab';
import BudgetManagementView from './budgets/BudgetManagementView';
import { 
  Check, Edit2, Save, X, Shield, Lock, Unlock, HelpCircle, 
  RefreshCw, Landmark, AlertTriangle, Phone, User, MapPin, 
  FileText, Briefcase, Calendar, ChevronDown 
} from 'lucide-react';

interface WorkplaceStatusManagementProps {
  /**
   * 사업장 현황 데이터가 최종 저장/커밋 완료되어 영속화되었음을 상위 App이나 타 탭에 전파 통보하는 알림 콜백 함수입니다.
   * 
   * @param updatedStatus 영속 저장 완료된 해당 사업장의 현황 정보 개체
   */
  onSaveNotification?: (updatedStatus: WorkplaceStatus) => void;
  currentUser: CurrentUser | null;
  onAdminReauth: () => Promise<CurrentUser>;
}

/**
 * 사업장별 개별 현황 및 마스터 데이터 등록/종료/중단 상태 조율을 관리하는 독립형 대시보드 화면 정의입니다.
 */
export default function WorkplaceStatusManagement({ onSaveNotification, currentUser, onAdminReauth }: WorkplaceStatusManagementProps) {
  
  // 1. 전국 사업장 개별 상태 관리를 위한 코어 상태 변수 선언
  const [selectedWpId, setSelectedWpId] = useState<string>('W01'); // 기본값: 제1사업장 (W01)
  const [currentSubTab, setCurrentSubTab] = useState<'equipment' | 'officer' | 'worker' | 'risk' | 'accident' | 'legal' | 'safetyGoals' | 'budget'>('equipment');
  const [filterRegion, setFilterRegion] = useState<string>('전체');  // 권역 필터 상태
  const [filterStatus, setFilterStatus] = useState<string>('active'); // 사업장 상태 필터 추가 (기본값: 운영중 'active')

  // --- 모달 제어 상태 ---
  const [isRegisterModalOpen, setIsRegisterModalOpen] = useState<boolean>(false);
  const [isEditMetaModalOpen, setIsEditMetaModalOpen] = useState<boolean>(false);
  const [isCloseModalOpen, setIsCloseModalOpen] = useState<boolean>(false);
  const [isPauseModalOpen, setIsPauseModalOpen] = useState<boolean>(false);

  // --- 신규 사업장 등록 폼 상태 ---
  const [regWpName, setRegWpName] = useState<string>('');
  const [regWpCode, setRegWpCode] = useState<string>('');
  const [regRegion, setRegRegion] = useState<string>('경인권역');
  const [regIndustry, setRegIndustry] = useState<string>(getDefaultIndustry());
  const [regAddress, setRegAddress] = useState<string>('');
  const [regPhone, setRegPhone] = useState<string>('');
  const [regRepresentative, setRegRepresentative] = useState<string>('');
  const [regManagerName, setRegManagerName] = useState<string>('');
  const [regManagerPhone, setRegManagerPhone] = useState<string>('');
  const [regOpenedAt, setRegOpenedAt] = useState<string>(new Date().toISOString().split('T')[0]);
  const [regMemo, setRegMemo] = useState<string>('');
  const [regMonthlyStart, setRegMonthlyStart] = useState('');

  // --- 정보 수정 폼 상태 ---
  const [editAddress, setEditAddress] = useState<string>('');
  const [editPhone, setEditPhone] = useState<string>('');
  const [editRepresentative, setEditRepresentative] = useState<string>('');
  const [editManagerName, setEditManagerName] = useState<string>('');
  const [editManagerPhone, setEditManagerPhone] = useState<string>('');
  const [editIndustry, setEditIndustry] = useState<string>('');
  const [editRegion, setEditRegion] = useState<string>('');
  const [editMemo, setEditMemo] = useState<string>('');
  const [editMonthlyStart, setEditMonthlyStart] = useState('');

  // --- 운영 종료 폼 상태 ---
  const [closeDate, setCloseDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [closeReason, setCloseReason] = useState<string>('');
  const [closeMemo, setCloseMemo] = useState<string>('');

  // --- 점검 중지 폼 상태 ---
  const [pauseDate, setPauseDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [pauseReason, setPauseReason] = useState<string>('');
  const [pauseMemo, setPauseMemo] = useState<string>('');
  
  // 사업장 계정인 경우, 대조용 사업장 매칭 유도
  const matchedUserWp = useMemo(() => {
    if (currentUser && !isUserAdmin(currentUser)) {
      const canonicalId = getCanonicalWorkplaceId(currentUser);
      if (canonicalId) {
        return WORKPLACES.find(w => getCanonicalWorkplaceId(w) === canonicalId) || null;
      }
      if (currentUser.siteName) {
        return WORKPLACES.find(w => w.name === currentUser.siteName) || null;
      }
    }
    return null;
  }, [currentUser]);

  // 사업장 사용자 소속 매칭 자동 고정 처리
  useEffect(() => {
    if (matchedUserWp) {
      setSelectedWpId(matchedUserWp.id);
    }
  }, [matchedUserWp]);

  const [status, setStatus] = useState<WorkplaceStatus>(() => getInitialWorkplaceStatus());
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState<string | null>(null);

  // 2. 현재 선택된 사업장의 상세 메타 데이터 탐색 (주소, 번호 등)
  const currentWorkplace = useMemo(() => {
    return WORKPLACES.find(w => w.id === selectedWpId) || WORKPLACES[0] || {
      id: 'W01',
      name: '제1사업장',
      region: '경인권역',
      industry: getDefaultIndustry(),
      address: '',
      phone: ''
    };
  }, [selectedWpId]);

  // 행정 권한 검증 (관리자 권한 보유 여부)
  const canManageWorkplaces = useMemo(() => {
    if (!currentUser) return false;
    return (
      currentUser.role === 'admin' ||
      currentUser.isAdmin === true ||
      currentUser.scope === 'all' ||
      currentUser.permissions?.includes('all')
    );
  }, [currentUser]);

  // 정보 수정 폼 초기 채우기
  useEffect(() => {
    if (currentWorkplace) {
      setEditAddress(currentWorkplace.address || '');
      setEditPhone(currentWorkplace.phone || '');
      setEditRepresentative(currentWorkplace.representative || '');
      setEditManagerName(currentWorkplace.managerName || '');
      setEditManagerPhone(currentWorkplace.managerPhone || '');
      setEditIndustry(currentWorkplace.industry || getDefaultIndustry());
      setEditRegion(currentWorkplace.region || '경인권역');
      setEditMemo(currentWorkplace.memo || '');
      setEditMonthlyStart(resolveManagementStart(currentWorkplace));
    }
  }, [selectedWpId, currentWorkplace]);

  /**
   * 컴포넌트 기동 및 사업장 ID 변경 시마다 해당 사업장만을 위한 영속 데이터를 조회해 가용 상태로 바인딩합니다.
   */
  useEffect(() => {
    logFunctionCall('WorkplaceStatusManagement.loadSelectedWorkplaceStatus', { selectedWpId });
    setIsEditing(false); // 사업장 교체 시 안전을 위해 편집 비활성화 리셋
    setSaveSuccessMessage(null);

    // 1. 사업장별 데이터 맵 로드 시도
    const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
    let loadedStatus: WorkplaceStatus | null = null;

    if (storedMap) {
      try {
        const map = JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
        if (map[selectedWpId]) {
          loadedStatus = map[selectedWpId];
        }
      } catch (err) {
        console.error('Workplace status map parsing failure:', err);
      }
    }

    // 2. 개별 데이터 맵이 존재하면 즉각 주입 반영
    if (loadedStatus) {
      setStatus(loadedStatus);
      logEvent('DATA', `Loaded specific workplace status for [${selectedWpId}] successfully.`);
    } else {
      // 3. 만약 개별 데이터가 없고 레거시 글로벌 데이터가 존재할 시, 해당 글로벌 값으로 승계 이양
      const storedGlobal = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.WORKPLACE_STATUS || 'safety_guardians_global_workplace_status');
      if (storedGlobal) {
        try {
          const parsedGlobal = JSON.parse(storedGlobal) as WorkplaceStatus;
          setStatus(parsedGlobal);
          logEvent('DATA', `Copied initial global fallback template for [${selectedWpId}].`);
        } catch (e) {
          setStatus(getInitialWorkplaceStatus());
        }
      } else {
        // 완벽히 비어 있는 경우 수동 초기 씨드 배포
        setStatus(getInitialWorkplaceStatus());
      }
    }
  }, [selectedWpId]);

  /**
   * 하위 세부 탭을 안전하고 입체적으로 변경 및 영속 데이터 상태 전환을 주재합니다.
   * 
   * @param tab 변경 타겟 탭 명칭
   */
  const handleSubTabChange = (tab: 'equipment' | 'officer' | 'worker' | 'risk' | 'accident' | 'legal' | 'safetyGoals') => {
    logFunctionCall('WorkplaceStatusManagement.handleSubTabChange', { tab });
    if (isEditing && (tab === 'accident' || tab === 'legal')) {
      alert('현재 기초자료 수정 모드입니다. 기재 사항 편집 완료(저장 또는 취소) 후 해당 탭을 조회할 수 있습니다.');
      return;
    }
    setCurrentSubTab(tab);
    logEvent('SUBTAB_SWITCH', `Switched subtab to ${tab}`);
  };

  /**
   * 해당 사업장 전용 입력 가이드 영역을 활성화하고 편집 세션 모드로 상태를 전환합니다.
   */
  const handleEnableEditing = (): void => {
    logFunctionCall('WorkplaceStatusManagement.handleEnableEditing');
    setIsEditing(true);
    setSaveSuccessMessage(null);
  };

  /**
   * 현재 입력 중이던 모든 미저장 내용을 폐기하고 원본 영속 저장되어 있던 데이터를 다시 역하이드레이션하여 원복 조치합니다.
   */
  const handleCancelEditing = (): void => {
    logFunctionCall('WorkplaceStatusManagement.handleCancelEditing');
    setIsEditing(false);
    
    const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
    if (storedMap) {
      try {
        const map = JSON.parse(storedMap) as Record<string, WorkplaceStatus>;
        if (map[selectedWpId]) {
          setStatus(map[selectedWpId]);
          return;
        }
      } catch (err) {
        console.error('Cancel-restore mapping extraction failure:', err);
      }
    }

    const storedGlobal = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.WORKPLACE_STATUS || 'safety_guardians_global_workplace_status');
    if (storedGlobal) {
      try {
        setStatus(JSON.parse(storedGlobal) as WorkplaceStatus);
      } catch (err) {
        setStatus(getInitialWorkplaceStatus());
      }
    } else {
      setStatus(getInitialWorkplaceStatus());
    }
  };

  /**
   * 편집 완료된 특정 사업장의 종합 상태 내역을 로컬 스토리지 및 Cloud Firestore 에 커밋 보관합니다.
   */
  const handleSaveData = async (): Promise<void> => {
    logFunctionCall('WorkplaceStatusManagement.handleSaveData', { workplaceId: selectedWpId });
    
    if (!currentUser) {
      alert("로그인 세션이 유효하지 않습니다. 다시 시도해 주세요.");
      return;
    }

    if (currentUser.role === 'site' && currentWorkplace.name !== currentUser.siteName) {
      alert("소속 사업장의 기본 설정 현황 이외는 수정할 수 있는 권한이 없습니다.");
      return;
    }

    // 상주 인원 세부 검증 (굴삭기, 덤프, 천공기 인원 입력 시 업체명 필히 검증)
    const workerValidation = validateWorkerInputs(status.workers);
    if (!workerValidation.isValid) {
      alert(workerValidation.warningMessage);
      return;
    }

    try {
      const currentUserId = currentUser.id;
      await saveWorkplaceStatusToRemote(db, selectedWpId, currentWorkplace.name, status, currentUserId);

      setIsEditing(false);
      alert("저장되었습니다. 다른 PC에서도 동일 계정으로 로그인하면 변경사항을 확인할 수 있습니다.");

      setSaveSuccessMessage(`[${currentWorkplace.name}] 사업장의 법정 설비·인원 현황이 원격 데이터베이스에 영구 동조 저장되었습니다!`);
      setTimeout(() => {
        setSaveSuccessMessage(null);
      }, 4000);

      if (onSaveNotification) {
        onSaveNotification(status);
      }
      logEvent('SAVE', `Saved specific workplace status mapping for workplace ID: ${selectedWpId}`);
    } catch (error: any) {
      console.error('Firestore Workplace Status Save Raw Error:', error);
      if (error.message?.includes('permission') || error.message?.includes('Permission')) {
        alert("저장 권한이 없습니다. 관리자에게 문의해 주세요.");
      } else {
        alert("원격 데이터베이스 저장에 실패했습니다. 네트워크 또는 권한 설정을 확인해 주세요.");
      }
    }
  };

  /**
   * 기재 사본 초기화 템플릿 환원
   */
  const handleResetToFactoryTemplate = (): void => {
    logFunctionCall('WorkplaceStatusManagement.handleResetToFactoryTemplate');
    const isConfirmed = window.confirm(`정말로 [${currentWorkplace.name}] 사업장의 현황 기재 사항을 본사 배포 표준 무기명 규격 템플릿으로 전격 초기화하시겠습니까?`);
    if (isConfirmed) {
      setStatus(getInitialWorkplaceStatus());
      logEvent('RESET', `Reverted [${selectedWpId}] form fields to empty standard template.`);
    }
  };

  // --- ID 생성 헬퍼 ---
  const createWorkplaceId = (workplaceName: string, code?: string) => {
    const base = code?.trim() || workplaceName.trim();
    const safe = base
      .replace(/[\/.#$[\]]/g, '_')
      .replace(/\s+/g, '_');
    return `WP_${safe}_${Date.now()}`;
  };

  // --- 신규 사업장 저장 제출 ---
  const handleRegisterWorkplace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regWpName.trim() || !regRegion.trim() || !regAddress.trim() || !regIndustry.trim()) {
      alert("사업장명, 권역, 주소, 업종(산업분류)은 필수 입력 항목입니다.");
      return;
    }

    try {
      const generatedId = createWorkplaceId(regWpName, regWpCode);
      
      if (WORKPLACES.some(w => w.id === generatedId)) {
        alert("동일한 사업장 코드가 이미 존재합니다. 다른 코드를 사용해 주세요.");
        return;
      }

      const newWp: Workplace = {
        id: generatedId,
        workplaceId: generatedId,
        workplaceCode: regWpCode.trim() || generatedId,
        name: regWpName.trim(),
        region: regRegion,
        industry: regIndustry,
        address: regAddress.trim(),
        phone: regPhone.trim() || regManagerPhone.trim() || '',
        representative: regRepresentative.trim(),
        managerName: regManagerName.trim(),
        managerPhone: regManagerPhone.trim(),
        zip: '',
        lat: 37.5,
        lng: 126.9,
        status: 'active',
        statusLabel: '운영중',
        isActive: true,
        isDeleted: false,
        openedAt: regOpenedAt || new Date().toISOString().split('T')[0],
        monthlyChecklistStartMonth: normalizeManagementStart(regMonthlyStart || regOpenedAt.slice(0,7)),
        memo: regMemo.trim(),
        createdAt: new Date().toISOString(),
        createdBy: currentUser?.id || 'system_admin'
      };

      await saveWorkplaceToCloud(db, newWp, currentUser?.id || 'system_admin', 'create', '신규 사업장 등록');

      alert("신규 사업장이 등록되었습니다.\n점검계획 및 현장 점검기록 생성 시 선택할 수 있습니다.");
      
      setRegWpName('');
      setRegWpCode('');
      setRegAddress('');
      setRegPhone('');
      setRegRepresentative('');
      setRegManagerName('');
      setRegManagerPhone('');
      setRegMemo('');
      setRegMonthlyStart('');
      
      setIsRegisterModalOpen(false);
      setSelectedWpId(generatedId);
    } catch (err) {
      console.error("Failed to register workplace:", err);
      alert("신규 사업장 등록 중 오류가 발생했습니다: " + err);
    }
  };

  // --- 정보 수정 제출 ---
  const handleUpdateMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editAddress.trim()) {
      alert("주소는 필수 입력 사항입니다.");
      return;
    }

    try {
      const beforeState = { ...currentWorkplace };
      const updatedWp: Workplace = {
        ...currentWorkplace,
        address: editAddress.trim(),
        phone: editPhone.trim(),
        representative: editRepresentative.trim(),
        managerName: editManagerName.trim(),
        managerPhone: editManagerPhone.trim(),
        industry: editIndustry.trim(),
        region: editRegion.trim(),
        memo: editMemo.trim(),
        ...(currentUser?.id === 'admin' ? { monthlyChecklistStartMonth: normalizeManagementStart(editMonthlyStart) } : {}),
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser?.id || 'system_admin'
      };

      await saveWorkplaceToCloud(db, updatedWp, currentUser?.id || 'system_admin', 'update', '사업장 정보 수정', beforeState);

      alert("사업장 정보가 수정되었습니다.");
      setIsEditMetaModalOpen(false);
    } catch (err) {
      console.error("Failed to update workplace basic info:", err);
      alert("사업장 정보 수정 중 오류가 발생했습니다: " + err);
    }
  };

  // --- 운영 종료 처리 제출 ---
  const handleCloseWorkplace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closeDate) {
      alert("종료일을 지정해 주십시오.");
      return;
    }

    try {
      const beforeState = { ...currentWorkplace };
      const updatedWp: Workplace = {
        ...currentWorkplace,
        status: 'closed',
        statusLabel: '운영종료',
        isActive: false,
        closedAt: closeDate,
        closeReason: closeReason.trim() || '운영 종료',
        memo: closeMemo.trim() || currentWorkplace.memo || '',
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser?.id || 'system_admin'
      };

      await saveWorkplaceToCloud(db, updatedWp, currentUser?.id || 'system_admin', 'close', closeReason.trim() || '운영 종료', beforeState);

      alert("사업장이 운영 종료 처리되었습니다.\n기존 점검기록과 보고서는 보존되며, 신규 점검 대상에서는 제외됩니다.");
      
      setCloseReason('');
      setCloseMemo('');
      setIsCloseModalOpen(false);
    } catch (err) {
      console.error("Failed to close workplace:", err);
      alert("사업장 운영 종료 처리 중 오류가 발생했습니다: " + err);
    }
  };

  // --- 점검 중지 처리 제출 ---
  const handlePauseWorkplace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pauseDate) {
      alert("일시 중지 시작일을 입력해 주십시오.");
      return;
    }

    try {
      const beforeState = { ...currentWorkplace };
      const updatedWp: Workplace = {
        ...currentWorkplace,
        status: 'paused',
        statusLabel: '점검중지',
        isActive: false,
        pausedAt: pauseDate,
        pauseReason: pauseReason.trim() || '점검 중지',
        memo: pauseMemo.trim() || currentWorkplace.memo || '',
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser?.id || 'system_admin'
      };

      await saveWorkplaceToCloud(db, updatedWp, currentUser?.id || 'system_admin', 'pause', pauseReason.trim() || '점검 중지', beforeState);

      alert("사업장이 점검중지 상태로 변경되었습니다.\n필터에서 점검중지 사업장을 포함해 조회할 수 있습니다.");
      
      setPauseReason('');
      setPauseMemo('');
      setIsPauseModalOpen(false);
    } catch (err) {
      console.error("Failed to pause workplace:", err);
      alert("사업장 점검중지 처리 중 오류가 발생했습니다: " + err);
    }
  };

  // --- 운영 재개 제출 ---
  const handleResumeWorkplace = async () => {
    const isClosed = currentWorkplace.status === 'closed';
    const confirmMessage = isClosed 
      ? `정말로 운영종료 상태인 [${currentWorkplace.name}] 사업장의 운영종료를 취소하고 운영 재개 처리하시겠습니까?\n기존 점검 연동 기재 데이터가 다시 정상 활성화됩니다.`
      : `[${currentWorkplace.name}] 사업장의 점검 일시 중지를 취소하고 정상 운영 상태로 재개하시겠습니까?`;
    
    if (!window.confirm(confirmMessage)) {
      return;
    }

    try {
      const beforeState = { ...currentWorkplace };
      const updatedWp: Workplace = {
        ...currentWorkplace,
        status: 'active',
        statusLabel: '운영중',
        isActive: true,
        resumedAt: new Date().toISOString().split('T')[0],
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser?.id || 'system_admin'
      };

      await saveWorkplaceToCloud(
        db, 
        updatedWp, 
        currentUser?.id || 'system_admin', 
        isClosed ? 'update' : 'resume', 
        isClosed ? '운영종료 취소 재개' : '점검중지 해제 운영 재개', 
        beforeState
      );

      alert("사업장이 운영중 상태로 변경되었습니다.\n신규 점검 대상에 다시 포함됩니다.");
    } catch (err) {
      console.error("Failed to resume workplace:", err);
      alert("사업장 운영 재개 처리 중 오류가 발생했습니다: " + err);
    }
  };

  // --- 숨김 설정 토글 ---
  const handleToggleHide = async (isDeleted: boolean) => {
    const confirmMessage = isDeleted 
      ? `[${currentWorkplace.name}] 사업장을 목록에서 완전히 숨김(soft-delete) 처리하시겠습니까?\n기존 점검 내역은 안전히 보존됩니다.`
      : `[${currentWorkplace.name}] 사업장의 숨김 처리를 해제하시겠습니까?`;
    
    if (!window.confirm(confirmMessage)) {
      return;
    }

    try {
      const beforeState = { ...currentWorkplace };
      const updatedWp: Workplace = {
        ...currentWorkplace,
        isDeleted,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser?.id || 'system_admin'
      };

      await saveWorkplaceToCloud(
        db, 
        updatedWp, 
        currentUser?.id || 'system_admin', 
        'update', 
        isDeleted ? '사업장 숨김 처리' : '사업장 숨김 해제', 
        beforeState
      );

      alert(isDeleted ? "사업장이 숨김 처리되었습니다." : "사업장 숨김이 해제되었습니다.");
      
      if (isDeleted) {
        const remaining = WORKPLACES.filter(w => !w.isDeleted);
        if (remaining.length > 0) {
          setSelectedWpId(remaining[0].id);
        }
      }
    } catch (err) {
      console.error("Failed to toggle workplace hide:", err);
      alert("숨김 상태 처리 중 오류가 발생했습니다: " + err);
    }
  };

  return (
    <div id="workplace-status-mgmt-root" className="space-y-6 max-w-7xl mx-auto px-1">
      
      {/* 1. 소개 인트로 및 종합 가이드라인 */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-3xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="p-1 px-2.5 bg-indigo-50 text-indigo-600 font-extrabold text-[10px] rounded-lg tracking-wider uppercase">
                사업장 현황 통제소
              </span>
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            </div>
            <h2 className="text-xl font-black text-slate-900 tracking-tight leading-none flex items-center gap-2">
              <Landmark className="w-5 h-5 text-indigo-600" />
              전국 사업장 현황 및 라이프사이클 관리
            </h2>
            <p className="text-xs text-slate-500 max-w-3xl leading-relaxed">
              공장별 기계설비 명세, 안전보건 선임 명부 및 위험성평가 이력을 관리합니다. 
              {canManageWorkplaces && <strong className="text-indigo-600"> 관리자 권한이 활성화되어 신규 사업장 등록 및 비활성화 기능이 제공됩니다.</strong>}
            </p>
          </div>

          {/* 제어 패널 액션 영역 */}
          <div className="flex items-center gap-2 self-start md:self-center">
            {canManageWorkplaces && !isEditing && (
              <button
                type="button"
                onClick={() => setIsRegisterModalOpen(true)}
                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-sm hover:scale-[1.01] active:scale-100"
              >
                <Landmark className="w-3.5 h-3.5" />
                + 신규 사업장 등록
              </button>
            )}

            {isEditing ? (
              <>
                <button
                  type="button"
                  onClick={handleResetToFactoryTemplate}
                  className="px-3.5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 font-black text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer border border-rose-100"
                  title="기본 공백 템플릿으로 초기화"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  템플릿 초기화
                </button>
                <button
                  type="button"
                  onClick={handleCancelEditing}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-black text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleSaveData}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-sm shadow-indigo-150"
                >
                  <Save className="w-3.5 h-3.5" />
                  변경사항 저장하기
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleEnableEditing}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-sm shadow-indigo-150"
              >
                <Edit2 className="w-3.5 h-3.5" />
                정보 수정하기
              </button>
            )}
          </div>
        </div>

        {/* 2. 사업장 선택 전용 컨트롤 유닛 바 */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 p-4 bg-slate-50 rounded-2xl border border-slate-200/80 items-stretch">
          
          <div className="md:col-span-2 space-y-1">
            <label htmlFor="region-filter-select" className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">영역 권역 필터</label>
            <select
              id="region-filter-select"
              value={filterRegion}
              disabled={currentUser?.role === 'site'}
              onChange={(e) => {
                const reg = e.target.value;
                setFilterRegion(reg);
                const filtered = WORKPLACES.filter(w => 
                  (reg === '전체' || w.region === reg) &&
                  (filterStatus === '전체' || w.status === filterStatus) &&
                  !w.isDeleted
                );
                if (filtered.length > 0) {
                  setSelectedWpId(filtered[0].id);
                }
              }}
              className="w-full text-xs font-black p-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer"
            >
              <option value="전체">전체 권역</option>
              <option value="경인권역">경인권역</option>
              <option value="북부권역">북부권역</option>
              <option value="중부권역">중부권역</option>
              <option value="남부권역">남부권역</option>
            </select>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label htmlFor="status-filter-select" className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">사업장 상태 필터</label>
            <select
              id="status-filter-select"
              value={filterStatus}
              disabled={currentUser?.role === 'site'}
              onChange={(e) => {
                const stat = e.target.value;
                setFilterStatus(stat);
                const filtered = WORKPLACES.filter(w => 
                  (filterRegion === '전체' || w.region === filterRegion) &&
                  (stat === '전체' || w.status === stat) &&
                  !w.isDeleted
                );
                if (filtered.length > 0) {
                  setSelectedWpId(filtered[0].id);
                }
              }}
              className="w-full text-xs font-black p-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer"
            >
              <option value="전체">전체 상태</option>
              <option value="active">운영중</option>
              <option value="paused">점검중지</option>
              <option value="closed">운영종료</option>
            </select>
          </div>

          <div className="md:col-span-3 space-y-1">
            <label htmlFor="workplace-target-select" className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block flex items-center gap-1.5">
              선택 관리 사업장
              {currentUser?.role === 'site' && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[8px] font-black uppercase">
                  <Lock className="w-2 h-2" /> 소속 고정
                </span>
              )}
            </label>
            <select
              id="workplace-target-select"
              value={selectedWpId}
              disabled={currentUser?.role === 'site'}
              onChange={(e) => setSelectedWpId(e.target.value)}
              className="w-full text-xs font-black p-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-indigo-950 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer"
            >
              {WORKPLACES.filter(w => 
                (filterRegion === '전체' || w.region === filterRegion) &&
                (filterStatus === '전체' || w.status === filterStatus) &&
                !w.isDeleted
              ).length === 0 ? (
                <option value="">해당 조건 사업장 없음</option>
              ) : (
                WORKPLACES.filter(w => 
                  (filterRegion === '전체' || w.region === filterRegion) &&
                  (filterStatus === '전체' || w.status === filterStatus) &&
                  !w.isDeleted
                ).map(wp => (
                  <option key={wp.id} value={wp.id}>
                    {wp.name} ({wp.industry} / {wp.region})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="md:col-span-5 flex flex-col justify-center bg-white p-3 rounded-xl border border-slate-200 text-[11px] leading-snug text-slate-600">
            <div>
              <strong className="text-slate-800 font-black">소재지 주소:</strong> {currentWorkplace.address}
            </div>
            <div className="mt-1 flex items-center gap-4 flex-wrap">
              <div>
                <strong className="text-slate-800 font-black">대표 전화:</strong> {currentWorkplace.phone || '없음'} 
              </div>
              <div>
                <strong className="text-slate-800 font-black">업종 카테고리:</strong> {currentWorkplace.industry}
              </div>
              <div className="flex items-center gap-1.5">
                <strong className="text-slate-800 font-black">상태:</strong>
                {currentWorkplace.status === 'closed' ? (
                  <span className="px-2 py-0.5 text-[9.5px] font-bold rounded-md bg-slate-100 text-slate-600 border border-slate-250">운영종료</span>
                ) : currentWorkplace.status === 'paused' ? (
                  <span className="px-2 py-0.5 text-[9.5px] font-bold rounded-md bg-amber-50 text-amber-700 border border-amber-200">점검중지</span>
                ) : (
                  <span className="px-2 py-0.5 text-[9.5px] font-bold rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">운영중</span>
                )}
              </div>
            </div>
          </div>

        </div>

        {/* 2-2. 관리자 전용 사업장 수명 관리 패널 */}
        {canManageWorkplaces && (
          <div className="flex flex-wrap items-center gap-2 p-3.5 bg-indigo-50/50 rounded-2xl border border-indigo-100/60 text-xs">
            <span className="font-bold text-indigo-950 mr-2 flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-indigo-600" />
              [ {currentWorkplace.name} ] 라이프사이클 행정 관리:
            </span>

            <button
              type="button"
              onClick={() => setIsEditMetaModalOpen(true)}
              className="px-3.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 font-bold rounded-lg border border-slate-200 shadow-3xs transition flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3 text-slate-500" />
              기본 정보 수정
            </button>

            {currentWorkplace.status !== 'closed' && (
              <button
                type="button"
                onClick={() => setIsCloseModalOpen(true)}
                className="px-3.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-lg border border-rose-150 shadow-3xs transition flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3 h-3 text-rose-500" />
                운영 종료 처리
              </button>
            )}

            {currentWorkplace.status !== 'paused' && currentWorkplace.status !== 'closed' && (
              <button
                type="button"
                onClick={() => setIsPauseModalOpen(true)}
                className="px-3.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 font-bold rounded-lg border border-amber-200 shadow-3xs transition flex items-center gap-1 cursor-pointer"
              >
                <AlertTriangle className="w-3 h-3 text-amber-500" />
                점검 중지(비활성화)
              </button>
            )}

            {(currentWorkplace.status === 'paused' || currentWorkplace.status === 'closed') && (
              <button
                type="button"
                onClick={handleResumeWorkplace}
                className="px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold rounded-lg border border-emerald-200 shadow-3xs transition flex items-center gap-1 cursor-pointer animate-pulse"
              >
                <Check className="w-3 h-3 text-emerald-500" />
                {currentWorkplace.status === 'closed' ? '운영종료 취소 및 운영재개' : '점검 재개'}
              </button>
            )}

            {currentWorkplace.isDeleted ? (
              <button
                type="button"
                onClick={() => handleToggleHide(false)}
                className="px-3.5 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold rounded-lg border border-slate-300 shadow-3xs transition flex items-center gap-1 cursor-pointer ml-auto"
              >
                목록 숨김 해제
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleToggleHide(true)}
                className="px-3.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-500 font-bold rounded-lg border border-slate-200 shadow-3xs transition flex items-center gap-1 cursor-pointer ml-auto"
                title="목록에서 소프트 삭제 숨김을 유인합니다."
              >
                사업장 숨김 처리
              </button>
            )}
          </div>
        )}

        {/* 3. 자율 상태 라벨 및 가이드 브리핑 */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 pt-2 border-t border-slate-100">
          
          <div className="flex items-center gap-3 bg-slate-50 p-3 rounded-2xl border border-slate-150">
            <div className={`p-2 rounded-xl flex items-center justify-center ${
              isEditing ? 'bg-amber-100 text-amber-600' : 'bg-emerald-100 text-emerald-600'
            }`}>
              {isEditing ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            </div>
            <div>
              <span className="text-[9px] text-slate-400 block font-bold uppercase">설비 수정 권한</span>
              <strong className={`text-xs font-black block ${
                isEditing ? 'text-amber-700 animate-pulse' : 'text-emerald-700'
              }`}>
                {isEditing ? '수정 편집모드 활성' : '조회용 잠금 모드'}
              </strong>
            </div>
          </div>

          <div className="flex items-center gap-3 bg-slate-50 p-3 rounded-2xl border border-slate-150">
            <div className="p-2 bg-indigo-100 text-indigo-600 rounded-xl flex items-center justify-center">
              <Shield className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[9px] text-slate-400 block font-bold uppercase">클라우드 원격 보장</span>
              <strong className="text-xs font-black text-indigo-950 block">실시간 자동 싱크</strong>
            </div>
          </div>

          <div className="md:col-span-2 flex items-center bg-indigo-50/40 p-3 rounded-2xl border border-indigo-100/60 text-indigo-950">
            <HelpCircle className="w-4.5 h-4.5 text-indigo-600 mr-2 flex-shrink-0" />
            <span className="text-[10.5px] leading-relaxed font-semibold">
              사업장을 운영 중지하거나 종료 처리해도 이전의 누적 점검 이력과 결재 서명 문서 및 개선조치 목록은 전혀 훼손되지 않고 원본 그대로 보존됩니다.
            </span>
          </div>

        </div>

        {/* 로컬 저장 성공 통지 배너 */}
        {saveSuccessMessage && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs px-4 py-3 rounded-2xl font-bold flex items-center gap-2 animate-pulse shadow-2xs">
            <Check className="w-4 h-4 text-emerald-600" />
            <span>{saveSuccessMessage}</span>
          </div>
        )}

      </div>

      {/* 4. 세부 현황 입력 패널 */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-3xs">
        <div className="mb-4 flex flex-col md:flex-row md:items-center justify-between border-b border-slate-100 pb-3 gap-2">
          <h3 className="text-xs font-black text-slate-500 uppercase tracking-wider flex flex-wrap items-center gap-2">
            [ {currentWorkplace.name} ] 기재 항목 및 점검 기초자료
            {currentWorkplace.status !== 'active' && (
              <span className="bg-rose-100 text-rose-800 border border-rose-200 text-[10px] font-extrabold px-2 py-0.5 rounded-lg">
                비활성 사업장 (점검 제외 대상)
              </span>
            )}
          </h3>
          <span className="text-[11px] text-slate-400 font-medium">※ 수정 시 반드시 상단 우측의 &#39;변경사항 저장하기&#39; 버튼을 눌러주십시오.</span>
        </div>

        {/* 8개 서브 탭 셀렉터 버튼 리스트 */}
        <div className="flex flex-wrap gap-1.5 border-b border-slate-100 pb-3 mb-4">
          {[
            { id: 'equipment', label: '1. 설비현황' },
            { id: 'officer', label: '2. 안전보건 조직도 및 법정 담당자 선임 현황' },
            { id: 'worker', label: '3. 상주 근무 인원 현황' },
            { id: 'legal', label: '4. 법정검사·교육 관리' },
            { id: 'risk', label: '5. 위험성평가 인정 현황' },
            { id: 'accident', label: '6. 재해사고 현황' },
            { id: 'safetyGoals', label: '7. 안전보건목표 관리' },
            { id: 'budget', label: '8. 예산관리' }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleSubTabChange(tab.id as any)}
              className={`px-3 py-1.5 text-xs font-black rounded-xl transition cursor-pointer ${
                currentSubTab === tab.id
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/60'
              } ${isEditing && (tab.id === 'accident' || tab.id === 'legal') ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 선택된 서브 탭별 컨텐츠 렌더링 피드백 */}
        {currentSubTab === 'budget' ? (
          <BudgetManagementView
            status={status}
            onChange={setStatus}
            readOnly={false}
            selectedWpId={selectedWpId}
            currentWorkplace={currentWorkplace}
            currentUser={currentUser}
            onSave={handleSaveData}
          />
        ) : currentSubTab === 'safetyGoals' ? (
          <SafetyHealthGoalsTab
            selectedWpId={selectedWpId}
            currentWorkplace={currentWorkplace}
            currentUser={currentUser}
          />
        ) : currentSubTab === 'accident' ? (
          <AccidentStatusTab 
            selectedWpId={selectedWpId}
            currentWorkplace={currentWorkplace}
            currentUser={currentUser}
            onAdminReauth={onAdminReauth}
          />
        ) : currentSubTab === 'legal' ? (
          <LegalComplianceTab
            selectedWpId={selectedWpId}
            currentWorkplace={currentWorkplace}
            currentUser={currentUser}
            db={db}
          />
        ) : (
          <WorkplaceStatusTab 
            status={status} 
            onChange={setStatus} 
            readOnly={!isEditing} 
            activeSection={currentSubTab as any}
          />
        )}
      </div>

      {/* 5. 신규 사업장 등록 모달 */}
      {isRegisterModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-lg w-full overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-gradient-to-r from-emerald-600 to-emerald-700 px-6 py-4 flex items-center justify-between text-white flex-shrink-0">
              <h3 className="font-black text-base flex items-center gap-2">
                <Landmark className="w-5 h-5" />
                신규 사업장 등록
              </h3>
              <button 
                type="button" 
                onClick={() => setIsRegisterModalOpen(false)}
                className="text-white/80 hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <form onSubmit={handleRegisterWorkplace} className="p-6 overflow-y-auto space-y-4 flex-1">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">사업장명 <span className="text-rose-500">*</span></label>
                  <input
                    type="text"
                    required
                    placeholder="예: 경기공장"
                    value={regWpName}
                    onChange={(e) => setRegWpName(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">사업장 코드 (선택)</label>
                  <input
                    type="text"
                    placeholder="미입력 시 자동 생성"
                    value={regWpCode}
                    onChange={(e) => setRegWpCode(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">권역 구분 <span className="text-rose-500">*</span></label>
                  <select
                    value={regRegion}
                    onChange={(e) => setRegRegion(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition cursor-pointer"
                  >
                    <option value="경인권역">경인권역</option>
                    <option value="북부권역">북부권역</option>
                    <option value="중부권역">중부권역</option>
                    <option value="남부권역">남부권역</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">산업분류 / 업종 <span className="text-rose-500">*</span></label>
                  <select
                    value={regIndustry}
                    onChange={(e) => setRegIndustry(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition cursor-pointer"
                  >
                    {getIndustries().map(ind => <option key={ind} value={ind}>{ind}</option>)}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">소재지 주소 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="도로명 주소 입력"
                  value={regAddress}
                  onChange={(e) => setRegAddress(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">대표전화</label>
                  <input
                    type="text"
                    placeholder="예: 031-123-4567"
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">대표이사명</label>
                  <input
                    type="text"
                    placeholder="대표이사 성함"
                    value={regRepresentative}
                    onChange={(e) => setRegRepresentative(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">현장 안전담당자명</label>
                  <input
                    type="text"
                    placeholder="담당자 성함"
                    value={regManagerName}
                    onChange={(e) => setRegManagerName(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">안전담당자 연락처</label>
                  <input
                    type="text"
                    placeholder="담당자 휴대전화 번호"
                    value={regManagerPhone}
                    onChange={(e) => setRegManagerPhone(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">설립 / 개설일</label>
                  <input
                    type="date"
                    value={regOpenedAt}
                    onChange={(e) => setRegOpenedAt(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">월별점검표 관리 시작 연월</label>
                <input type="month" value={regMonthlyStart || regOpenedAt.slice(0,7)} onChange={e => setRegMonthlyStart(e.target.value)} className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50" />
                <p className="text-[11px] text-slate-500">기본값은 설립/개설월이며 필요하면 실제 점검 관리 개시월로 변경하세요.</p>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">비고 (메모)</label>
                <textarea
                  placeholder="사업장 특이사항 기재"
                  value={regMemo}
                  onChange={(e) => setRegMemo(e.target.value)}
                  rows={2}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 bg-slate-50 focus:bg-white outline-none transition resize-none"
                />
              </div>

              <div className="flex gap-2 pt-4 border-t border-slate-100 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsRegisterModalOpen(false)}
                  className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black rounded-xl transition"
                >
                  취소
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl transition shadow-md"
                >
                  새 사업장 등록
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. 사업장 기본 정보 수정 모달 */}
      {isEditMetaModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-lg w-full overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-gradient-to-r from-indigo-600 to-indigo-700 px-6 py-4 flex items-center justify-between text-white flex-shrink-0">
              <h3 className="font-black text-base flex items-center gap-2">
                <Edit2 className="w-5 h-5" />
                [ {currentWorkplace.name} ] 정보 수정
              </h3>
              <button 
                type="button" 
                onClick={() => setIsEditMetaModalOpen(false)}
                className="text-white/80 hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <form onSubmit={handleUpdateMeta} className="p-6 overflow-y-auto space-y-4 flex-1">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">권역 변경</label>
                  <select
                    value={editRegion}
                    onChange={(e) => setEditRegion(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-slate-50 outline-none cursor-pointer"
                  >
                    <option value="경인권역">경인권역</option>
                    <option value="북부권역">북부권역</option>
                    <option value="중부권역">중부권역</option>
                    <option value="남부권역">남부권역</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">산업 카테고리</label>
                  <select
                    value={editIndustry}
                    onChange={(e) => setEditIndustry(e.target.value)}
                    className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-200 bg-slate-50 outline-none cursor-pointer"
                  >
                    {getIndustries().map(ind => <option key={ind} value={ind}>{ind}</option>)}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">소재지 주소 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  value={editAddress}
                  onChange={(e) => setEditAddress(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">대표전화</label>
                  <input
                    type="text"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white outline-none font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">대표자명</label>
                  <input
                    type="text"
                    value={editRepresentative}
                    onChange={(e) => setEditRepresentative(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">현장 안전담당자</label>
                  <input
                    type="text"
                    value={editManagerName}
                    onChange={(e) => setEditManagerName(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-500 block">담당자 휴대전화</label>
                  <input
                    type="text"
                    value={editManagerPhone}
                    onChange={(e) => setEditManagerPhone(e.target.value)}
                    className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white outline-none font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">월별점검표 관리 시작 연월</label>
                <input type="month" value={editMonthlyStart} disabled={currentUser?.id !== 'admin'} onChange={e => setEditMonthlyStart(e.target.value)} className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50" />
                <p className="text-[11px] text-slate-500">최고관리자(admin) 설정. 기존 결재 이력은 유지됩니다. 기존 공장은 미설정 시 연간 전체, 본사(마포)는 기본 2026-12입니다.</p>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">비고 (메모)</label>
                <textarea
                  value={editMemo}
                  onChange={(e) => setEditMemo(e.target.value)}
                  rows={2}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white outline-none resize-none"
                />
              </div>

              <div className="flex gap-2 pt-4 border-t border-slate-100 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsEditMetaModalOpen(false)}
                  className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black rounded-xl transition"
                >
                  취소
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition shadow-md"
                >
                  저장하기
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 7. 사업장 운영 종료 모달 */}
      {isCloseModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-md w-full overflow-hidden flex flex-col">
            <div className="bg-gradient-to-r from-rose-600 to-rose-700 px-6 py-4 flex items-center justify-between text-white">
              <h3 className="font-black text-base flex items-center gap-2">
                <X className="w-5 h-5" />
                사업장 운영 종료 처리
              </h3>
              <button 
                type="button" 
                onClick={() => setIsCloseModalOpen(false)}
                className="text-white/80 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <form onSubmit={handleCloseWorkplace} className="p-6 space-y-4">
              <div className="bg-rose-50 border border-rose-100 p-3 rounded-2xl text-[11px] leading-relaxed text-rose-800 font-medium">
                <p className="font-bold mb-1">⚠️ 주의사항:</p>
                <p>1. 이 사업장을 운영 종료 처리하면 신규 점검계획 및 현장 점검기록 생성 대상에서 즉각 제외됩니다.</p>
                <p>2. 기존의 안전점검 결과서, 지적사항, 부과된 개선 조치는 삭제되지 않고 온전히 영구 소급 보존됩니다.</p>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">운영 종료일자 <span className="text-rose-500">*</span></label>
                <input
                  type="date"
                  required
                  value={closeDate}
                  onChange={(e) => setCloseDate(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 outline-none font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">종료 사유 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="예: 공장 폐쇄, 매각 또는 임시 영구 휴지 등"
                  value={closeReason}
                  onChange={(e) => setCloseReason(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">상세 사유 및 메모</label>
                <textarea
                  placeholder="상세 내역 기재"
                  value={closeMemo}
                  onChange={(e) => setCloseMemo(e.target.value)}
                  rows={2}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 outline-none resize-none"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCloseModalOpen(false)}
                  className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black rounded-xl transition"
                >
                  취소
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-black rounded-xl transition shadow-md"
                >
                  운영 종료 확정
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 8. 사업장 점검 중지 모달 */}
      {isPauseModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-md w-full overflow-hidden flex flex-col">
            <div className="bg-gradient-to-r from-amber-500 to-amber-600 px-6 py-4 flex items-center justify-between text-white">
              <h3 className="font-black text-base flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" />
                사업장 점검 중지(비활성화) 처리
              </h3>
              <button 
                type="button" 
                onClick={() => setIsPauseModalOpen(false)}
                className="text-white/80 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <form onSubmit={handlePauseWorkplace} className="p-6 space-y-4">
              <div className="bg-amber-50 border border-amber-100 p-3 rounded-2xl text-[11px] leading-relaxed text-amber-800 font-medium">
                <p className="font-bold mb-1">⚠️ 주의사항:</p>
                <p>1. 이 사업장을 점검 중지 처리하면 신규 점검계획 및 현장 점검기록 생성 대상에서 점시 제외됩니다.</p>
                <p>2. 추후 다시 운영을 시작할 때 언제든지 안전히 중지를 해제하고 복구할 수 있습니다.</p>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">점검 중지 시작일 <span className="text-rose-500">*</span></label>
                <input
                  type="date"
                  required
                  value={pauseDate}
                  onChange={(e) => setPauseDate(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 outline-none font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">점검 중지 사유 <span className="text-rose-500">*</span></label>
                <input
                  type="text"
                  required
                  placeholder="예: 리모델링 공사, 임시 정비, 비수기 휴무 등"
                  value={pauseReason}
                  onChange={(e) => setPauseReason(e.target.value)}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-500 block">상세 사유 및 메모</label>
                <textarea
                  placeholder="중지 상세 사유 및 비고 기재"
                  value={pauseMemo}
                  onChange={(e) => setPauseMemo(e.target.value)}
                  rows={2}
                  className="w-full text-xs font-semibold p-2.5 rounded-xl border border-slate-200 outline-none resize-none"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsPauseModalOpen(false)}
                  className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black rounded-xl transition"
                >
                  취소
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-black rounded-xl transition shadow-md"
                >
                  점검 중지 확정
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
