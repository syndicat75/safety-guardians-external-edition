/**
 * @file WorkplaceStatusTab.tsx
 * @description 점검 대상 사업장의 설비현황, 안전보건조직 현황, 근무인원 현황을 
 *             종합적으로 입력하고 관리하는 서브 탭 컴포넌트입니다.
 *             사용자가 직접 기계 품목을 추가, 수정, 삭제할 수 있도록 입체적인 설비 추가/삭제 메뉴 및
 *             벨트컨베이어 퀵 원클릭 생성 기능을 제공하여 뛰어난 사용성을 갖추었습니다.
 */

import React, { useMemo } from 'react';
import { WorkplaceStatus, EquipmentItem, SafetyOfficer, WorkerStatus, RiskAssessment } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { HardHat, Settings, Users, Server, Award, ClipboardCheck, Plus, Trash2, ArrowUp, ArrowDown, Copy, ShieldCheck, Download } from 'lucide-react';
import { 
  getAllUsers, 
  formatUserOptionLabel, 
  getUserDisplayName, 
  getUniqueUsers,
  formatUserDisplayWithId,
  sortUsersForSelection 
} from '../utils/authHelper';
import { getStepCandidates, getWorkplaceApprovalLine } from '../utils/accidentApproval';
import { 
  normalizeWorkplaceWorkers, 
  calculateTotalResidentWorkers, 
  syncWorkplaceStatusFields, 
  exportWorkplaceStatusesToCSV 
} from '../utils/workplaceStatusHelper';

interface WorkplaceStatusTabProps {
  status: WorkplaceStatus;
  onChange: (status: WorkplaceStatus) => void;
  readOnly?: boolean;
  activeSection?: 'all' | 'equipment' | 'officer' | 'worker' | 'risk';
}

/**
 * 사업장현황 탭이 비어있을 시 제공되는 표준 기본 초기값 템플릿입니다.
 * 3. 상주 근무 인원 현황 10개 표준 카테고리(상시근로자, MT운송사업자, W/L, 굴삭기, 덤프, 천공기, 경비/미화, 급식소, 물차, 기타)가 완벽 반영됩니다.
 * 
 * @returns {WorkplaceStatus} 초기화된 빈 사업장현황 객체
 */
export function getInitialWorkplaceStatus(): WorkplaceStatus {
  // Silenced repetitive log to prevent rendering lag
  
  const equipments: EquipmentItem[] = [
    { name: '사이로', category: '일반 기계기구', specUnit: 'ton', specValue: '', quantity: '', validUntil: '' },
    { name: '벨트컨베이어', category: '안전검사 대상 기계·기구', specUnit: 'm', specValue: '', quantity: '', validUntil: '' },
    { name: 'P3탱크', category: '안전검사 대상 기계·기구', specUnit: 'ton', specValue: '', quantity: '', validUntil: '' },
    { name: '혼화제 탱크', category: '안전검사 대상 기계·기구', specUnit: 'ton', specValue: '', quantity: '', validUntil: '' },
    { name: '압력용기', category: '안전검사 대상 기계·기구', specUnit: '㎥', specValue: '', quantity: '', validUntil: '' },
    { name: '믹서', category: '안전검사 대상 기계·기구', specUnit: '㎥/hr', specValue: '', quantity: '', validUntil: '' },
    { name: '호이스트', category: '안전검사 대상 기계·기구', specUnit: 'ton', specValue: '', quantity: '', validUntil: '' },
  ];

  const otherOfficers: SafetyOfficer[] = [
    { role: '위험물안전관리자(정)', name: '', appointedDate: '', trainedDate: '' },
    { role: '위험물안전관리자(부)', name: '', appointedDate: '', trainedDate: '' },
    { role: '소방안전관리자', name: '', appointedDate: '', trainedDate: '' },
    { role: '냉동제조시설안전관리자', name: '', appointedDate: '', trainedDate: '' },
    { role: '가스사용시설안전관리자', name: '', appointedDate: '', trainedDate: '' },
    { role: '방사선안전관리자', name: '', appointedDate: '', trainedDate: '' },
    { role: '화약류관리기사', name: '', appointedDate: '', trainedDate: '' },
    { role: '전기안전관리담당자', name: '', appointedDate: '', trainedDate: '' },
  ];

  const workers: WorkerStatus[] = normalizeWorkplaceWorkers([]);

  return {
    equipments,
    generalManager: { name: '', appointedDate: '', trainedDate: '' },
    safetyManager: { name: '', appointedDate: '', trainedDate: '' },
    riskAssessor: { name1: '', trainedDate1: '', name2: '', trainedDate2: '' },
    supervisor: { name: '', appointedDate: '', trainedDate: '' },
    otherOfficers,
    workers,
    riskAssessment: {
      acquiredDate: '',
      expiryDate: '',
      afterReviewDate: '',
      score: ''
    },
    reviewerUserId: null,
    reviewerUserName: null,
    reviewerUserPosition: null,
    approverUserId: null,
    approverUserName: null,
    approverUserPosition: null
  };
}

export default function WorkplaceStatusTab({ status, onChange, readOnly = false, activeSection = 'all' }: WorkplaceStatusTabProps) {
  
  // 로컬 에디팅 배열 상태 (한글 포커스 유실, IME 초성분리 근본 방지 솔루션)
  const [localEquipments, setLocalEquipments] = React.useState<Array<EquipmentItem & { _id: string }>>([]);

  // 구버전 및 임포트 시 유입되는 '경사 B/C', '수평 B/C', '폐레미콘 B/C' 등 파편화된 컨베이어를 '벨트컨베이어'로 명칭 변경 및 통일하는 가전 및 로컬 상태 동기화
  React.useEffect(() => {
    if (!status.equipments) return;

    let hasLegacy = false;
    const legacyNames = ['경사 B/C', '수평 B/C', '폐레미콘 B/C', '경사B/C', '수평B/C', '폐레미콘B/C'];
    
    const sanitizedEquipments = status.equipments.map(eq => {
      if (legacyNames.includes(eq.name.trim())) {
        hasLegacy = true;
        return { ...eq, name: '벨트컨베이어' };
      }
      return eq;
    });

    if (hasLegacy && !readOnly) {
      logEvent('LegacyBCEquipmentNormalized', 'Normalized legacy B/C items to 벨트컨베이어', { count: sanitizedEquipments.length });
      onChange({ ...status, equipments: sanitizedEquipments });
      return;
    }

    // 로컬 상태와 외부 상태간의 동치 정밀 검사
    const isDifferent = sanitizedEquipments.length !== localEquipments.length || 
      sanitizedEquipments.some((eq, i) => 
        eq.name !== localEquipments[i]?.name || 
        eq.quantity !== localEquipments[i]?.quantity || 
        eq.specValue !== localEquipments[i]?.specValue || 
        eq.category !== localEquipments[i]?.category || 
        eq.specUnit !== localEquipments[i]?.specUnit || 
        eq.validUntil !== localEquipments[i]?.validUntil
      );

    if (isDifferent) {
      setLocalEquipments(sanitizedEquipments.map((eq, i) => ({
        ...eq,
        _id: localEquipments[i]?._id || `eq-unique-${Math.random()}-${i}-${Date.now()}`
      })));
    }
  }, [status.equipments, readOnly, onChange]);

  /**
   * 로컬 상태 변경에 따른 정비용 일괄 갱신 전파 처리 함수
   */
  const updateEquipments = (newItems: Array<EquipmentItem & { _id: string }>) => {
    setLocalEquipments(newItems);
    const cleaned = newItems.map(({ _id, ...rest }) => rest);
    onChange({ ...status, equipments: cleaned });
  };

  // legacy 대응을 위한 안전한 위험성평가 정보 바인딩
  const riskAssessment = status.riskAssessment || { acquiredDate: '', expiryDate: '', afterReviewDate: '', score: '' };
  const safetyManager = status.safetyManager || { name: '', appointedDate: '', trainedDate: '' };
  
  /**
   * 위험성평가 인증현황 정보를 수정하여 부모 상태로 올립니다.
   * 
   * @param {keyof RiskAssessment} field 위험성평가 정보 내 수정대상 키
   * @param {string} value 신규 입력된 값
   */
  const handleRiskAssessmentChange = (field: keyof RiskAssessment, value: string) => {
    logFunctionCall('handleRiskAssessmentChange', { field, value });
    onChange({
      ...status,
      riskAssessment: {
        ...riskAssessment,
        [field]: value
      }
    });
  };

  /**
   * 특정 설비 항목의 개별 값을 동적으로 변경하여 부모에게 알립니다.
   * 
   * @param {number} index 변경할 설비 항목의 배열 내 인덱스
   * @param {keyof EquipmentItem} field 설비 아이템 내 수정 필드 키
   * @param {string} value 바뀔 신규 입력 텍스트
   */
  const handleEquipmentChange = (index: number, field: keyof EquipmentItem, value: string) => {
    logFunctionCall('handleEquipmentChange', { index, field, value });
    const updated = [...localEquipments];
    updated[index] = { ...updated[index], [field]: value };
    updateEquipments(updated);
  };

  /**
   * 사용자가 임의의 다른 설비를 추가할 수 있도록 목록에 빈 설비 템플릿 행을 추가합니다.
   * 
   * @param {string} defaultName 기본 표시 설비명
   * @param {'일반 기계기구' | '안전검사 대상 기계·기구'} category 설비 분류
   * @param {'ton' | 'm' | '㎥' | '㎥/hr'} specUnit 사양 단위
   */
  const handleAddCustomEquipment = (
    defaultName: string,
    category: '일반 기계기구' | '안전검사 대상 기계·기구',
    specUnit: 'ton' | 'm' | '㎥' | '㎥/hr'
  ) => {
    logFunctionCall('handleAddCustomEquipment', { defaultName, category, specUnit });
    const updated = [
      ...localEquipments,
      {
        _id: `eq-unique-${Math.random()}-${Date.now()}`,
        name: defaultName,
        category,
        specUnit,
        specValue: '',
        quantity: '1',
        validUntil: ''
      }
    ];
    updateEquipments(updated);
  };

  /**
   * 설비 목록에서 특정 순번의 설비 행을 삭제합니다.
   * 
   * @param {number} index 삭제 대상 설비 행의 인덱스
   */
  const handleRemoveEquipment = (index: number) => {
    logFunctionCall('handleRemoveEquipment', { index });
    const updated = localEquipments.filter((_, i) => i !== index);
    updateEquipments(updated);
  };

  /**
   * 특정 순번의 설비를 한 칸 위로 이동시킵니다.
   * 
   * @param {number} index 이동할 설비의 인덱스
   */
  const handleMoveUpEquipment = (index: number) => {
    logFunctionCall('handleMoveUpEquipment', { index });
    if (index === 0) return;
    const updated = [...localEquipments];
    const temp = updated[index];
    updated[index] = updated[index - 1];
    updated[index - 1] = temp;
    updateEquipments(updated);
  };

  /**
   * 특정 순번의 설비를 한 칸 아래로 이동시킵니다.
   * 
   * @param {number} index 이동할 설비의 인덱스
   */
  const handleMoveDownEquipment = (index: number) => {
    logFunctionCall('handleMoveDownEquipment', { index });
    if (index === localEquipments.length - 1) return;
    const updated = [...localEquipments];
    const temp = updated[index];
    updated[index] = updated[index + 1];
    updated[index + 1] = temp;
    updateEquipments(updated);
  };

  /**
   * 특정 설비 행을 딥 카피하여 해당 행 바로 아래 인덱스에 독립된 새 행으로 추가합니다.
   * 복사된 인덱스는 완전히 고유한 새 ID를 가지게 되며 기존 관계를 공유하지 않습니다.
   * 
   * @param {string} rowId 복사할 설비 항목의 고유 ID (_id)
   */
  const duplicateEquipmentRow = (rowId: string) => {
    logFunctionCall('duplicateEquipmentRow', { rowId });
    const index = localEquipments.findIndex(item => item._id === rowId);
    if (index === -1) return;

    const original = localEquipments[index];

    // JSON parse-stringify를 사용한 완전히 독립적인 딥 카피
    const copied = {
      ...JSON.parse(JSON.stringify(original)),
      _id: `eq-unique-${Math.random()}-${Date.now()}`
    };

    const updated = [
      ...localEquipments.slice(0, index + 1),
      copied,
      ...localEquipments.slice(index + 1)
    ];

    updateEquipments(updated);
    alert("설비가 복사되었습니다.");
  };

  /**
   * 재해사고 결재선 지정을 위한 모든 사용자 계정 캐시를 가져옵니다. (사업장 -> 성명 -> ID 정렬)
   */
  const usersOptions = useMemo(() => {
    try {
      const list = getAllUsers();
      const eligible = list.filter(u => u.isActive !== false);
      return sortUsersForSelection(eligible);
    } catch (e) {
      console.warn('Failed to load user accounts for approval setup', e);
      return [];
    }
  }, []);

  /**
   * 재해사고 검토자 지정을 처리합니다. (레거시 대응용 유지)
   */
  const handleReviewerChange = (userId: string) => {
    logFunctionCall('handleReviewerChange', { userId });
    const user = usersOptions.find(u => u.id === userId);
    onChange({
      ...status,
      reviewerUserId: userId || null,
      reviewerUserName: user ? formatUserDisplayWithId(user) : null,
      reviewerUserPosition: user ? (user.role === 'admin' ? '관리자' : '안전보건담당자') : null
    });
  };

  /**
   * 재해사고 최종 승인자 지정을 처리합니다. (레거시 대응용 유지)
   */
  const handleApproverChange = (userId: string) => {
    logFunctionCall('handleApproverChange', { userId });
    const user = usersOptions.find(u => u.id === userId);
    onChange({
      ...status,
      approverUserId: userId || null,
      approverUserName: user ? formatUserDisplayWithId(user) : null,
      approverUserPosition: user ? (user.role === 'admin' ? '최고관리자' : '공장장/사업책임자') : null
    });
  };

  /**
   * 재해사고 5단계 순차 결재선 지정을 정밀 제어합니다.
   * 구버전 호환성을 고려하여 기존 검토자(1단계 유사) 및 승인자(2단계 유사) 레거시 필드도 안전하게 동시 동기화해 줍니다.
   */
  const handleAccidentApprovalRouteChange = (
    role: "siteSafetyManager" | "siteGeneralSafetyManager" | "safetyImprovementStaff" | "safetyImprovementTeamLeader" | "responsibleExecutive",
    userId: string
  ) => {
    logFunctionCall('handleAccidentApprovalRouteChange', { role, userId });
    const user = usersOptions.find(u => u.id === userId);
    const userName = user ? formatUserDisplayWithId(user) : '';
    
    const currentRoute = status.accidentApprovalRoute || {
      siteSafetyManagerUid: '',
      siteSafetyManagerName: '',
      siteGeneralSafetyManagerUid: '',
      siteGeneralSafetyManagerName: '',
      safetyImprovementStaffUid: '',
      safetyImprovementStaffName: '',
      safetyImprovementTeamLeaderUid: '',
      safetyImprovementTeamLeaderName: '',
      responsibleExecutiveUid: '',
      responsibleExecutiveName: ''
    };

    const nextRoute = {
      ...currentRoute,
      [`${role}Uid`]: userId,
      [`${role}Name`]: userName
    };

    // 구버전 결재 필드 실시간 역동기화 처리
    let nextReviewerId = status.reviewerUserId;
    let nextReviewerName = status.reviewerUserName;
    let nextApproverId = status.approverUserId;
    let nextApproverName = status.approverUserName;

    if (role === 'siteSafetyManager') {
      nextReviewerId = userId || null;
      nextReviewerName = userName || null;
    } else if (role === 'siteGeneralSafetyManager') {
      nextApproverId = userId || null;
      nextApproverName = userName || null;
    }

    onChange({
      ...status,
      reviewerUserId: nextReviewerId,
      reviewerUserName: nextReviewerName,
      approverUserId: nextApproverId,
      approverUserName: nextApproverName,
      accidentApprovalRoute: nextRoute
    });
  };

  /**
   * 안전보건총괄책임자(총괄) 정보 변경을 감지하여 저장합니다.
   * 
   * @param {string} field 책임자 내 수정 필드 키
   * @param {string} value 바뀔 신규 입력 텍스트
   */
  const handleGeneralManagerChange = (field: 'name' | 'appointedDate' | 'trainedDate', value: string) => {
    logFunctionCall('handleGeneralManagerChange', { field, value });
    onChange({
      ...status,
      generalManager: { ...status.generalManager, [field]: value }
    });
  };

  /**
   * 안전보건관리담당자 정보 변경을 감지하여 저장합니다.
   * 
   * @param {string} field 담당자 내 수정 필드 키
   * @param {string} value 바뀔 신규 입력 텍스트
   */
  const handleSafetyManagerChange = (field: 'name' | 'appointedDate' | 'trainedDate', value: string) => {
    logFunctionCall('handleSafetyManagerChange', { field, value });
    onChange({
      ...status,
      safetyManager: { ...safetyManager, [field]: value }
    });
  };

  /**
   * 위험성평가담당자 정보 변경을 개별 대응 관리합니다.
   * 
   * @param {string} field 평가담당자 내 수정 필드 키
   * @param {string} value 바뀔 신규 입력 텍스트
   */
  const handleRiskAssessorChange = (field: 'name1' | 'trainedDate1' | 'name2' | 'trainedDate2', value: string) => {
    logFunctionCall('handleRiskAssessorChange', { field, value });
    onChange({
      ...status,
      riskAssessor: { ...status.riskAssessor, [field]: value }
    });
  };

  /**
   * 관리감독자 직위자 정보 변경을 주관하여 제어합니다.
   * 
   * @param {string} field 관리감독자 내 수정 필드 키
   * @param {string} value 바뀔 신규 입력 텍스트
   */
  const handleSupervisorChange = (field: 'name' | 'appointedDate' | 'trainedDate', value: string) => {
    logFunctionCall('handleSupervisorChange', { field, value });
    onChange({
      ...status,
      supervisor: { ...status.supervisor, [field]: value }
    });
  };

  /**
   * 기타 특수안전관리 전담자 목록 중 특정 담당자의 세부 사항을 수정합니다.
   * 
   * @param {number} index 변경할 담당자 오피서의 배열 인덱스
   * @param {keyof SafetyOfficer} field 수정 필드 키
   * @param {string} value 바뀔 신규 입력 텍스트
   */
  const handleOtherOfficerChange = (index: number, field: keyof SafetyOfficer, value: string) => {
    logFunctionCall('handleOtherOfficerChange', { index, field, value });
    const updatedOfficers = [...status.otherOfficers];
    updatedOfficers[index] = { ...updatedOfficers[index], [field]: value };
    onChange({ ...status, otherOfficers: updatedOfficers });
  };

  /**
   * 10개 표준 카테고리로 정규화된 상주 인원현황 목록
   */
  const normalizedWorkers = useMemo(() => {
    return normalizeWorkplaceWorkers(status.workers, status);
  }, [status]);

  /**
   * 사업장의 근무 인원 소속별 정보 및 수치를 갱신합니다.
   * 
   * @param {number} index 변경할 근무 카테고리의 배열 인덱스
   * @param {keyof WorkerStatus} field 수정 필드 키
   * @param {string} rawValue 바뀔 신규 입력 텍스트
   */
  const handleWorkerChange = (index: number, field: keyof WorkerStatus, rawValue: string) => {
    logFunctionCall('handleWorkerChange', { index, field, rawValue });
    let sanitizedValue = rawValue;
    if (field === 'count') {
      if (rawValue !== '') {
        const cleaned = rawValue.replace(/[^0-9]/g, '');
        if (cleaned === '') {
          sanitizedValue = '';
        } else {
          const parsed = parseInt(cleaned, 10);
          sanitizedValue = isNaN(parsed) || parsed < 0 ? '0' : String(Math.min(parsed, 99999));
        }
      }
    } else if (field === 'companyName') {
      if (rawValue.length > 100) {
        sanitizedValue = rawValue.slice(0, 100);
      }
    }

    const currentList = normalizeWorkplaceWorkers(status.workers, status);
    currentList[index] = { ...currentList[index], [field]: sanitizedValue };

    const updatedStatus = syncWorkplaceStatusFields({
      ...status,
      workers: currentList,
    });
    onChange(updatedStatus);
  };

  /**
   * 근무 인원들의 입력 값을 실시간 숫자로 합산 파싱하여 총계를 계산합니다.
   */
  const workersTotalCount = useMemo(() => {
    return calculateTotalResidentWorkers(normalizedWorkers);
  }, [normalizedWorkers]);

  /**
   * 상주 근무 인원 현황을 CSV 파일로 즉시 다운로드합니다.
   */
  const handleDownloadWorkerCSV = () => {
    logFunctionCall('handleDownloadWorkerCSV');
    const csvContent = exportWorkplaceStatusesToCSV(syncWorkplaceStatusFields(status));
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `상주근무인원현황_${status.siteName || status.siteId || '사업장'}.csv`;
    link.click();
  };

  return (
    <div id="workplace-status-tab" className={`${activeSection === 'all' ? 'space-y-8 p-6 border border-slate-100' : 'space-y-6 p-0 border-none'} text-xs font-semibold animate-fade-in bg-white rounded-b-2xl`}>
      
      {/* 1. 설비현황 세션 */}
      {(activeSection === 'all' || activeSection === 'equipment') && (
        <section className="space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
          <Server className="w-4.5 h-4.5 text-indigo-600" />
          <h3 className="text-sm font-black text-slate-800">1. 설비현황</h3>
        </div>
        
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse min-w-[800px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-bold">
                <th className="py-2.5 px-4 w-[180px]">대구분</th>
                <th className="py-2.5 px-4 w-[200px]">기계기구명</th>
                <th className="py-2.5 px-4 w-[180px]">사양 규격</th>
                <th className="py-2.5 px-4 w-[100px]">수량 (기)</th>
                <th className="py-2.5 px-4 w-[150px]">검사 유효기간</th>
                {!readOnly && <th className="py-2.5 px-4 w-[140px] text-center">순서 / 관리</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {localEquipments.map((eq, idx) => (
                <tr key={eq._id || `eq-${idx}`} className="hover:bg-slate-50/50">
                  <td className="py-2 px-4">
                    {readOnly ? (
                      <span className={`px-2 py-0.5 rounded-md font-bold text-[9.5px] ${
                        eq.category === '일반 기계기구' ? 'bg-slate-100 text-slate-600' : 'bg-red-50 text-red-600 border border-red-100'
                      }`}>
                        {eq.category}
                      </span>
                    ) : (
                      <select
                        value={eq.category}
                        onChange={(e) => handleEquipmentChange(idx, 'category', e.target.value as any)}
                        className={`py-1 px-1.5 border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 bg-white font-bold text-[10px] w-full ${
                          eq.category === '일반 기계기구' ? 'bg-slate-50 text-slate-600' : 'bg-red-50 text-red-600 border border-red-100'
                        }`}
                      >
                        <option value="일반 기계기구">일반 기계기구</option>
                        <option value="안전검사 대상 기계·기구">안전검사 대상 기계·기구</option>
                      </select>
                    )}
                  </td>
                  <td className="py-2 px-4 font-bold text-slate-900">
                    {readOnly ? (
                      <span>{eq.name}</span>
                    ) : (
                      <input
                        type="text"
                        value={eq.name}
                        placeholder="기계기구 명칭"
                        onChange={(e) => handleEquipmentChange(idx, 'name', e.target.value)}
                        className="py-1 px-2 border border-slate-200 rounded-lg w-full font-bold text-slate-950 focus:outline-none focus:border-indigo-500 bg-transparent text-xs"
                      />
                    )}
                  </td>
                  <td className="py-2 px-4">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={eq.specValue}
                        placeholder={readOnly ? '-' : '사양값'}
                        disabled={readOnly}
                        onChange={(e) => handleEquipmentChange(idx, 'specValue', e.target.value)}
                        className="py-1 px-2 border border-slate-200 rounded-lg w-full max-w-[80px] focus:outline-none focus:border-indigo-500 font-mono bg-slate-50/40 text-center disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs font-bold"
                      />
                      {readOnly ? (
                        <span className="font-bold text-slate-450">({eq.specUnit})</span>
                      ) : (
                        <select
                          value={eq.specUnit}
                          onChange={(e) => handleEquipmentChange(idx, 'specUnit', e.target.value as any)}
                          className="py-1 px-1.5 border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500 bg-white font-bold text-slate-550 text-xs"
                        >
                          <option value="ton">ton</option>
                          <option value="m">m</option>
                          <option value="㎥">㎥</option>
                          <option value="㎥/hr">㎥/hr</option>
                        </select>
                      )}
                    </div>
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="text"
                      placeholder={readOnly ? '-' : '대수'}
                      value={eq.quantity}
                      disabled={readOnly}
                      onChange={(e) => handleEquipmentChange(idx, 'quantity', e.target.value)}
                      className="py-1 px-2 border border-slate-200 rounded-lg w-full text-center focus:outline-none focus:border-indigo-500 font-mono font-bold bg-slate-50/40 disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                    />
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="date"
                      value={eq.validUntil}
                      disabled={readOnly}
                      onChange={(e) => handleEquipmentChange(idx, 'validUntil', e.target.value)}
                      className="py-1 px-2 border border-slate-200 rounded-lg w-full text-center focus:outline-none focus:border-indigo-500 font-mono bg-slate-50/40 disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                    />
                  </td>
                  {!readOnly && (
                    <td className="py-2 px-4 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveUpEquipment(idx)}
                          className="p-1 px-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-20 disabled:hover:bg-transparent rounded-lg transition-colors border border-transparent hover:border-slate-100"
                          title="위로 이동"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === localEquipments.length - 1}
                          onClick={() => handleMoveDownEquipment(idx)}
                          className="p-1 px-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-20 disabled:hover:bg-transparent rounded-lg transition-colors border border-transparent hover:border-slate-100"
                          title="아래로 이동"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => duplicateEquipmentRow(eq._id)}
                          className="p-1 px-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors border border-transparent hover:border-slate-100"
                          title="이 설비 복사"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveEquipment(idx)}
                          className="p-1 px-2 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors border border-transparent hover:border-red-100 ml-1.5"
                          title="설비 행 삭제"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline-block" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 설비 추가 및 수동 관리를 포괄적으로 제공하는 메뉴 바 */}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-3 bg-slate-50/70 p-3.5 rounded-xl border border-slate-200/60">
            <div className="text-slate-700 font-extrabold text-[11px] flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-indigo-600" />
              <span>설비 추가 메뉴:</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleAddCustomEquipment('새 기계기구', '일반 기계기구', 'ton')}
                className="px-3 py-1.5 bg-slate-600 hover:bg-slate-700 active:bg-slate-800 text-white rounded-lg font-bold shadow-xs flex items-center gap-1 transition-colors text-[11px]"
              >
                <Plus className="w-3.5 h-3.5" />
                일반기계기구 추가
              </button>
              <button
                type="button"
                onClick={() => handleAddCustomEquipment('새 안전검사 설비', '안전검사 대상 기계·기구', 'm')}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-lg font-bold shadow-xs flex items-center gap-1 transition-colors text-[11px]"
              >
                <Plus className="w-3.5 h-3.5" />
                안전검사 대상 추가
              </button>
            </div>
            <div className="text-[10px] text-slate-400 font-bold ml-auto pl-2">
              * 추가된 설비는 매 테이블 행에서 바로 이름, 구분, 단위, 수량, 유효기간 교정이 가능합니다.
            </div>
          </div>
        )}
      </section>
      )}

      {/* 2. 안전보건조직 세션 */}
      {(activeSection === 'all' || activeSection === 'officer') && (
        <section className="space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
          <HardHat className="w-4.5 h-4.5 text-indigo-600" />
          <h3 className="text-sm font-black text-slate-800">2. 안전보건 조직도 및 법정 담당자 선임 현황</h3>
        </div>

        {/* 대시보드 조직구조 형태 시각화 블록 */}
        <div className="grid grid-cols-1 gap-4 pb-2">
          
          {/* A. 안전보건총괄책임자 */}
          <div className="bg-indigo-50/30 p-4 rounded-2xl border border-indigo-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 md:w-1/4 shrink-0 border-b border-indigo-100/60 pb-2 md:border-b-0 md:pb-0">
              <Award className="w-5 h-5 text-indigo-600 shrink-0" />
              <span className="font-extrabold text-indigo-950 uppercase tracking-tight text-[13px]">안전보건총괄책임자 (공장장)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1 w-full">
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">책임 성명</label>
                <input
                  type="text"
                  placeholder={readOnly ? '-' : '성명 성함을 기입하십시오.'}
                  value={status.generalManager.name}
                  disabled={readOnly}
                  onChange={(e) => handleGeneralManagerChange('name', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs font-bold"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">선임일자</label>
                <input
                  type="date"
                  value={status.generalManager.appointedDate}
                  disabled={readOnly}
                  onChange={(e) => handleGeneralManagerChange('appointedDate', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">교육수료일</label>
                <input
                  type="date"
                  value={status.generalManager.trainedDate}
                  disabled={readOnly}
                  onChange={(e) => handleGeneralManagerChange('trainedDate', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
            </div>
          </div>

          {/* A_2. 안전보건관리담당자 */}
          <div className="bg-emerald-50/20 p-4 rounded-2xl border border-emerald-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 md:w-1/4 shrink-0 border-b border-emerald-100/60 pb-2 md:border-b-0 md:pb-0">
              <Award className="w-5 h-5 text-emerald-600 shrink-0" />
              <span className="font-extrabold text-emerald-950 uppercase tracking-tight text-[13px]">안전보건관리담당자</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1 w-full">
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">담당 성명</label>
                <input
                  type="text"
                  placeholder={readOnly ? '-' : '성명 성함을 기입하십시오.'}
                  value={safetyManager.name}
                  disabled={readOnly}
                  onChange={(e) => handleSafetyManagerChange('name', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs font-bold"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">선임일자</label>
                <input
                  type="date"
                  value={safetyManager.appointedDate}
                  disabled={readOnly}
                  onChange={(e) => handleSafetyManagerChange('appointedDate', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">교육수료일</label>
                <input
                  type="date"
                  value={safetyManager.trainedDate}
                  disabled={readOnly}
                  onChange={(e) => handleSafetyManagerChange('trainedDate', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
            </div>
          </div>

          {/* B. 위험성평가담당자 (최대 2명) */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 md:w-1/4 shrink-0 border-b border-slate-200 pb-2 md:border-b-0 md:pb-0">
              <Settings className="w-5 h-5 text-slate-500 shrink-0" />
              <span className="font-extrabold text-slate-800 uppercase tracking-tight text-[13px]">위험성평가담당자 (정/부)</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1 w-full">
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">담당 1 성명</label>
                <input
                  type="text"
                  placeholder={readOnly ? '-' : '성명'}
                  value={status.riskAssessor.name1}
                  disabled={readOnly}
                  onChange={(e) => handleRiskAssessorChange('name1', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs font-bold"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">교육수료일 (정)</label>
                <input
                  type="date"
                  value={status.riskAssessor.trainedDate1}
                  disabled={readOnly}
                  onChange={(e) => handleRiskAssessorChange('trainedDate1', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">담당 2 성명</label>
                <input
                  type="text"
                  placeholder={readOnly ? '-' : '성명 (옵션)'}
                  value={status.riskAssessor.name2}
                  disabled={readOnly}
                  onChange={(e) => handleRiskAssessorChange('name2', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs font-bold"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">교육수료일 (부)</label>
                <input
                  type="date"
                  value={status.riskAssessor.trainedDate2}
                  disabled={readOnly}
                  onChange={(e) => handleRiskAssessorChange('trainedDate2', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
            </div>
          </div>

          {/* C. 관리감독자 */}
          <div className="bg-amber-50/20 p-4 rounded-2xl border border-amber-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 md:w-1/4 shrink-0 border-b border-amber-100/60 pb-2 md:border-b-0 md:pb-0">
              <HardHat className="w-5 h-5 text-amber-500 shrink-0" />
              <span className="font-extrabold text-amber-950 uppercase tracking-tight text-[13px]">관리감독자</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1 w-full">
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">성명</label>
                <input
                  type="text"
                  placeholder={readOnly ? '-' : '성명 성함을 기입하십시오.'}
                  value={status.supervisor.name}
                  disabled={readOnly}
                  onChange={(e) => handleSupervisorChange('name', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs font-bold"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">선임일자</label>
                <input
                  type="date"
                  value={status.supervisor.appointedDate}
                  disabled={readOnly}
                  onChange={(e) => handleSupervisorChange('appointedDate', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
              <div>
                <label className="text-slate-500 block mb-1 text-[11px]">교육수료일</label>
                <input
                  type="date"
                  value={status.supervisor.trainedDate}
                  disabled={readOnly}
                  onChange={(e) => handleSupervisorChange('trainedDate', e.target.value)}
                  className="w-full bg-white py-1.5 px-3 border border-slate-200 rounded-lg focus:outline-none font-mono disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs"
                />
              </div>
            </div>
          </div>
          
          {/* 재해사고 결재선 지정 (5단계 순차 결재선 지정) */}
          {(() => {
            const currentSiteId = status.siteId || '';
            const candidatesStep1 = getStepCandidates(1, currentSiteId, usersOptions);
            const candidatesStep2 = getStepCandidates(2, currentSiteId, usersOptions);
            const candidatesStep3 = getStepCandidates(3, currentSiteId, usersOptions);
            const candidatesStep4 = getStepCandidates(4, currentSiteId, usersOptions);
            const candidatesStep5 = getStepCandidates(5, currentSiteId, usersOptions);

            const unresolvedReasons: string[] = [];
            if (candidatesStep1.length === 0) unresolvedReasons.push('1단계(안전보건관리담당자) 연결 자격 유저가 없습니다.');
            if (candidatesStep2.length === 0) unresolvedReasons.push('2단계(안전보건총괄책임자) 연결 자격 유저가 없습니다.');
            if (candidatesStep3.length === 0) unresolvedReasons.push('3단계(안전보건팀 담당자) 연결 자격 유저가 없습니다.');
            if (candidatesStep4.length === 0) unresolvedReasons.push('4단계(안전보건팀장) 연결 자격 유저가 없습니다.');
            if (candidatesStep5.length === 0) unresolvedReasons.push('5단계(담당임원) 연결 자격 유저가 없습니다.');

            const approvalLineStatus = { unresolvedReasons };

            return (
              <div className="bg-blue-50/20 p-5 rounded-2xl border border-blue-100 flex flex-col gap-4">
                <div className="flex items-center justify-between border-b border-blue-100 pb-3">
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck className="w-5.5 h-5.5 text-blue-600 shrink-0" />
                    <div className="flex flex-col">
                      <span className="font-extrabold text-blue-950 uppercase tracking-tight text-[14px]">재해사고 5단계 순차 결재선 설정 (사용자관리 연동)</span>
                      <span className="text-[10px] text-slate-400 font-bold">사용자관리에서 지정된 담당자가 자동 배정됩니다. 필요시 예외 조율이 가능합니다.</span>
                    </div>
                  </div>

                  {approvalLineStatus.unresolvedReasons.length === 0 ? (
                    <span className="text-xs font-bold px-2.5 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full flex items-center gap-1">
                      ✅ 결재자 연결 완료
                    </span>
                  ) : (
                    <span className="text-xs font-bold px-2.5 py-1 bg-amber-50 text-amber-700 border border-amber-200 rounded-full flex items-center gap-1">
                      ⚠️ 사용자관리 결재자 설정 필요 ({approvalLineStatus.unresolvedReasons.length}건)
                    </span>
                  )}
                </div>

                {approvalLineStatus.unresolvedReasons.length > 0 && (
                  <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-xl space-y-1">
                    <div className="text-xs font-bold text-amber-800 flex items-center gap-1.5">
                      <span>⚠️ 사용자관리 연결 상태 주의사항</span>
                    </div>
                    <ul className="list-disc list-inside text-[11px] text-amber-900 space-y-0.5">
                      {approvalLineStatus.unresolvedReasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                )}
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 w-full">
               {/* 작성부서 결재 영역 */}
              <div className="space-y-4 bg-white/60 p-4 rounded-xl border border-slate-100">
                <h4 className="text-[11px] font-bold text-blue-900 border-b border-blue-50 pb-1">발신부서 (작성 및 상신 라인)</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-500 block mb-1 text-[11px] font-semibold">1단계: 관리담당자</label>
                    {readOnly ? (
                      <div className="bg-slate-100/50 py-2 px-3 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 min-h-[32px] flex items-center">
                        {status.accidentApprovalRoute?.siteSafetyManagerName || '결재자 미지정'}
                      </div>
                    ) : (
                      <select
                        value={status.accidentApprovalRoute?.siteSafetyManagerUid || ''}
                        onChange={(e) => handleAccidentApprovalRouteChange('siteSafetyManager', e.target.value)}
                        className="w-full bg-white py-1.5 px-2.5 border border-slate-200 rounded-lg focus:outline-none text-xs font-bold text-slate-800 truncate"
                        title={status.accidentApprovalRoute?.siteSafetyManagerUid ? (usersOptions.find(u => u.id === status.accidentApprovalRoute?.siteSafetyManagerUid) ? formatUserOptionLabel(usersOptions.find(u => u.id === status.accidentApprovalRoute?.siteSafetyManagerUid)!) : `${status.accidentApprovalRoute?.siteSafetyManagerName || status.accidentApprovalRoute?.siteSafetyManagerUid} (지정됨)`) : '결재자 미지정'}
                      >
                        <option value="">-- 결재자 미지정 --</option>
                        {status.accidentApprovalRoute?.siteSafetyManagerUid && !usersOptions.some(u => u.id === status.accidentApprovalRoute?.siteSafetyManagerUid) && (
                          <option value={status.accidentApprovalRoute.siteSafetyManagerUid}>
                            {status.accidentApprovalRoute.siteSafetyManagerName || status.accidentApprovalRoute.siteSafetyManagerUid} (지정됨)
                          </option>
                        )}
                        {usersOptions.map(u => (
                          <option key={u.id} value={u.id}>
                            {formatUserOptionLabel(u)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="text-slate-500 block mb-1 text-[11px] font-semibold">2단계: 총괄책임자</label>
                    {readOnly ? (
                      <div className="bg-slate-100/50 py-2 px-3 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 min-h-[32px] flex items-center">
                        {status.accidentApprovalRoute?.siteGeneralSafetyManagerName || '결재자 미지정'}
                      </div>
                    ) : (
                      <select
                        value={status.accidentApprovalRoute?.siteGeneralSafetyManagerUid || ''}
                        onChange={(e) => handleAccidentApprovalRouteChange('siteGeneralSafetyManager', e.target.value)}
                        className="w-full bg-white py-1.5 px-2.5 border border-slate-200 rounded-lg focus:outline-none text-xs font-bold text-slate-800 truncate"
                        title={status.accidentApprovalRoute?.siteGeneralSafetyManagerUid ? (usersOptions.find(u => u.id === status.accidentApprovalRoute?.siteGeneralSafetyManagerUid) ? formatUserOptionLabel(usersOptions.find(u => u.id === status.accidentApprovalRoute?.siteGeneralSafetyManagerUid)!) : `${status.accidentApprovalRoute?.siteGeneralSafetyManagerName || status.accidentApprovalRoute?.siteGeneralSafetyManagerUid} (지정됨)`) : '결재자 미지정'}
                      >
                        <option value="">-- 결재자 미지정 --</option>
                        {status.accidentApprovalRoute?.siteGeneralSafetyManagerUid && !usersOptions.some(u => u.id === status.accidentApprovalRoute?.siteGeneralSafetyManagerUid) && (
                          <option value={status.accidentApprovalRoute.siteGeneralSafetyManagerUid}>
                            {status.accidentApprovalRoute.siteGeneralSafetyManagerName || status.accidentApprovalRoute.siteGeneralSafetyManagerUid} (지정됨)
                          </option>
                        )}
                        {usersOptions.map(u => (
                          <option key={u.id} value={u.id}>
                            {formatUserOptionLabel(u)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>

               {/* 수신부서 결재 영역 */}
              <div className="space-y-4 bg-white/60 p-4 rounded-xl border border-slate-100">
                <h4 className="text-[11px] font-bold text-blue-900 border-b border-blue-50 pb-1">수신부서 (안전보건팀 수신/승인 라인)</h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-slate-500 block mb-1 text-[11px] font-semibold">3단계: 개선팀 담당자</label>
                    {readOnly ? (
                      <div className="bg-slate-100/50 py-2 px-3 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 min-h-[32px] flex items-center">
                        {status.accidentApprovalRoute?.safetyImprovementStaffName || '결재자 미지정'}
                      </div>
                    ) : (
                      <select
                        value={status.accidentApprovalRoute?.safetyImprovementStaffUid || ''}
                        onChange={(e) => handleAccidentApprovalRouteChange('safetyImprovementStaff', e.target.value)}
                        className="w-full bg-white py-1.5 px-2.5 border border-slate-200 rounded-lg focus:outline-none text-xs font-bold text-slate-800 truncate"
                        title={status.accidentApprovalRoute?.safetyImprovementStaffUid ? (usersOptions.find(u => u.id === status.accidentApprovalRoute?.safetyImprovementStaffUid) ? formatUserOptionLabel(usersOptions.find(u => u.id === status.accidentApprovalRoute?.safetyImprovementStaffUid)!) : `${status.accidentApprovalRoute?.safetyImprovementStaffName || status.accidentApprovalRoute?.safetyImprovementStaffUid} (지정됨)`) : '결재자 미지정'}
                      >
                        <option value="">-- 결재자 미지정 --</option>
                        {status.accidentApprovalRoute?.safetyImprovementStaffUid && !usersOptions.some(u => u.id === status.accidentApprovalRoute?.safetyImprovementStaffUid) && (
                          <option value={status.accidentApprovalRoute.safetyImprovementStaffUid}>
                            {status.accidentApprovalRoute.safetyImprovementStaffName || status.accidentApprovalRoute.safetyImprovementStaffUid} (지정됨)
                          </option>
                        )}
                        {usersOptions.map(u => (
                          <option key={u.id} value={u.id}>
                            {formatUserOptionLabel(u)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="text-slate-500 block mb-1 text-[11px] font-semibold">4단계: 개선팀장</label>
                    {readOnly ? (
                      <div className="bg-slate-100/50 py-2 px-3 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 min-h-[32px] flex items-center">
                        {status.accidentApprovalRoute?.safetyImprovementTeamLeaderName || '결재자 미지정'}
                      </div>
                    ) : (
                      <select
                        value={status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid || ''}
                        onChange={(e) => handleAccidentApprovalRouteChange('safetyImprovementTeamLeader', e.target.value)}
                        className="w-full bg-white py-1.5 px-2.5 border border-slate-200 rounded-lg focus:outline-none text-xs font-bold text-slate-800 truncate"
                        title={status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid ? (usersOptions.find(u => u.id === status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid) ? formatUserOptionLabel(usersOptions.find(u => u.id === status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid)!) : `${status.accidentApprovalRoute?.safetyImprovementTeamLeaderName || status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid} (지정됨)`) : '결재자 미지정'}
                      >
                        <option value="">-- 결재자 미지정 --</option>
                        {status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid && !usersOptions.some(u => u.id === status.accidentApprovalRoute?.safetyImprovementTeamLeaderUid) && (
                          <option value={status.accidentApprovalRoute.safetyImprovementTeamLeaderUid}>
                            {status.accidentApprovalRoute.safetyImprovementTeamLeaderName || status.accidentApprovalRoute.safetyImprovementTeamLeaderUid} (지정됨)
                          </option>
                        )}
                        {usersOptions.map(u => (
                          <option key={u.id} value={u.id}>
                            {formatUserOptionLabel(u)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="text-slate-500 block mb-1 text-[11px] font-semibold">5단계: 담당임원</label>
                    {readOnly ? (
                      <div className="bg-slate-100/50 py-2 px-3 border border-slate-200 rounded-lg text-xs font-bold text-slate-700 min-h-[32px] flex items-center">
                        {status.accidentApprovalRoute?.responsibleExecutiveName || '결재자 미지정'}
                      </div>
                    ) : (
                      <select
                        value={status.accidentApprovalRoute?.responsibleExecutiveUid || ''}
                        onChange={(e) => handleAccidentApprovalRouteChange('responsibleExecutive', e.target.value)}
                        className="w-full bg-white py-1.5 px-2.5 border border-slate-200 rounded-lg focus:outline-none text-xs font-bold text-slate-800 truncate"
                        title={status.accidentApprovalRoute?.responsibleExecutiveUid ? (usersOptions.find(u => u.id === status.accidentApprovalRoute?.responsibleExecutiveUid) ? formatUserOptionLabel(usersOptions.find(u => u.id === status.accidentApprovalRoute?.responsibleExecutiveUid)!) : `${status.accidentApprovalRoute?.responsibleExecutiveName || status.accidentApprovalRoute?.responsibleExecutiveUid} (지정됨)`) : '결재자 미지정'}
                      >
                        <option value="">-- 결재자 미지정 --</option>
                        {status.accidentApprovalRoute?.responsibleExecutiveUid && !usersOptions.some(u => u.id === status.accidentApprovalRoute?.responsibleExecutiveUid) && (
                          <option value={status.accidentApprovalRoute.responsibleExecutiveUid}>
                            {status.accidentApprovalRoute.responsibleExecutiveName || status.accidentApprovalRoute.responsibleExecutiveUid} (지정됨)
                          </option>
                        )}
                        {usersOptions.map(u => (
                          <option key={u.id} value={u.id}>
                            {formatUserOptionLabel(u)}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
        </div>

        {/* 기타 특수 선임 명세 테이블 */}
        <div className="space-y-3 mt-4">
          <h4 className="text-xs font-black text-slate-800 uppercase tracking-tight">
            기타 안전 검정 및 특수 안전관리인력 명세
          </h4>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-bold">
                  <th className="py-2.5 px-4 w-[200px]">법정 자격 구분</th>
                  <th className="py-2.5 px-4">담당자</th>
                  <th className="py-1.5 px-4 w-[160px]">선임일자</th>
                  <th className="py-1.5 px-4 w-[160px]">교육수료일</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {status.otherOfficers.map((of, idx) => (
                  <tr key={of.role} className="hover:bg-slate-50/30">
                    <td className="py-1.5 px-4 font-bold text-slate-800">{of.role}</td>
                    <td className="py-1.5 px-4">
                      <input
                        type="text"
                        placeholder={readOnly ? '-' : '지정 성명'}
                        value={of.name}
                        disabled={readOnly}
                        onChange={(e) => handleOtherOfficerChange(idx, 'name', e.target.value)}
                        className="py-1 px-2.5 border border-slate-200 rounded-lg w-full max-w-[200px] bg-slate-50/30 focus:bg-white focus:outline-none disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed text-xs font-bold"
                      />
                    </td>
                    <td className="py-1.5 px-4">
                      <input
                        type="date"
                        value={of.appointedDate}
                        disabled={readOnly}
                        onChange={(e) => handleOtherOfficerChange(idx, 'appointedDate', e.target.value)}
                        className="py-1 px-2 border border-slate-200 rounded-lg w-full bg-slate-50/30 focus:bg-white focus:outline-none font-mono disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed text-[11px]"
                      />
                    </td>
                    <td className="py-1.5 px-4">
                      <input
                        type="date"
                        value={of.trainedDate}
                        disabled={readOnly}
                        onChange={(e) => handleOtherOfficerChange(idx, 'trainedDate', e.target.value)}
                        className="py-1 px-2 border border-slate-200 rounded-lg w-full bg-slate-50/30 focus:bg-white focus:outline-none font-mono disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed text-[11px]"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
      )}

      {/* 3. 근무인원현황 세션 */}
      {(activeSection === 'all' || activeSection === 'worker') && (
        <section className="grid grid-cols-1 md:grid-cols-12 gap-6 pt-2">
        
        {/* 설명 및 카드 위젯 */}
        <div className="md:col-span-4 space-y-4 flex flex-col justify-between">
          <div className="space-y-2">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <div className="flex items-center gap-2">
                <Users className="w-4.5 h-4.5 text-indigo-600" />
                <h3 className="text-sm font-black text-slate-800">3. 상주 근무 인원 현황</h3>
              </div>
              <button
                type="button"
                onClick={handleDownloadWorkerCSV}
                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg border border-slate-200 transition flex items-center gap-1 text-[10.5px] cursor-pointer"
                title="상주 근무 인원 현황 CSV 내보내기"
              >
                <Download className="w-3 h-3 text-slate-500" />
                <span>CSV</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed font-normal">
              상시근로자와 MT운송사업자 및 협력업체 기능(W/L, 굴삭기, 덤프, 천공기, 경비·미화, 급식소, 물차 등)에 해당하는 상주 근무자의 소속업체와 인원수를 등록합니다. 등록된 인원은 현재 입력된 상주 인력 합계에 반영됩니다.
            </p>
          </div>

          <div className="bg-slate-900 border border-slate-800 p-5 rounded-2xl text-center text-white shadow-xs">
            <span className="text-[10px] text-slate-400 block font-bold mb-1">현재 입력된 상주 인력 합계</span>
            <strong className="text-3xl font-black text-emerald-400 font-mono tracking-tight leading-none block">
              {workersTotalCount}
              <span className="text-sm font-bold text-slate-400 ml-1">명 상주 중</span>
            </strong>
          </div>
        </div>

        {/* 입력 테이블 */}
        <div className="md:col-span-8 overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse min-w-[400px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[10.5px] text-slate-500 font-bold">
                <th className="py-2.5 px-4 w-[130px]">구분</th>
                <th className="py-2.5 px-4">소속 업체명</th>
                <th className="py-2.5 px-4 w-[120px] text-center">인원수 (명)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {normalizedWorkers.map((w, idx) => (
                <tr key={w.category} className="hover:bg-slate-50/50 transition">
                  <td className="py-2 px-4 font-bold text-slate-800">
                    <span className={idx >= 2 ? 'text-slate-600 font-semibold pl-1.5 border-l-2 border-slate-300' : 'text-slate-900 font-black'}>
                      {w.category}
                    </span>
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="text"
                      placeholder={readOnly ? '-' : '회사/소속명 기입'}
                      value={w.companyName}
                      disabled={readOnly}
                      onChange={(e) => handleWorkerChange(idx, 'companyName', e.target.value)}
                      className="py-1 px-2.5 border border-slate-200 rounded-lg w-full bg-slate-50/40 focus:bg-white focus:outline-none disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 font-bold text-xs transition"
                    />
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      placeholder={readOnly ? '-' : '0'}
                      value={w.count}
                      disabled={readOnly}
                      onWheel={(e) => e.currentTarget.blur()}
                      onChange={(e) => handleWorkerChange(idx, 'count', e.target.value)}
                      className="py-1 px-2.5 border border-slate-200 rounded-lg w-full focus:outline-none focus:border-indigo-500 font-mono bg-slate-50/40 text-center disabled:opacity-75 disabled:bg-slate-100/50 disabled:cursor-not-allowed font-bold text-xs transition"
                    />
                  </td>
                </tr>
              ))}
              <tr className="bg-indigo-50/50 border-t-2 border-indigo-200">
                <td colSpan={2} className="py-3 px-4 font-black text-right text-indigo-950 text-xs">총 상주 인력 합계:</td>
                <td className="py-3 px-4 text-center font-mono font-black text-indigo-700 text-base">{workersTotalCount} 명</td>
              </tr>
            </tbody>
          </table>
        </div>

      </section>
      )}

      {/* 4. 위험성평가 인정 현황 */}
      {(activeSection === 'all' || activeSection === 'risk') && (
        <section className="grid grid-cols-1 md:grid-cols-12 gap-6 pt-4 border-t border-slate-100">
        
        {/* 설명 및 카드 위젯 */}
        <div className="md:col-span-4 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
              <ClipboardCheck className="w-4.5 h-4.5 text-indigo-600" />
              <h3 className="text-sm font-black text-slate-800">4. 위험성평가 인정 현황</h3>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed font-normal">
              사업장의 위험성평가 인정 취득 정보 및 사후 심사 이력을 관리합니다. 취득일, 만료일, 사후심사 성과 점수를 바탕으로 주기적 인정 연장 및 사업장 보건안전 개선에 참고합니다.
            </p>
          </div>
        </div>

        {/* 입력 입력 그리드 박스 */}
        <div className="md:col-span-8 bg-slate-50/50 p-6 rounded-2xl border border-slate-200">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 text-xs font-semibold">
            
            <div>
              <label className="text-slate-500 block mb-1.5 font-bold">인정 취득일 (최초/갱신)</label>
              <input
                type="date"
                value={riskAssessment.acquiredDate}
                disabled={readOnly}
                onChange={(e) => handleRiskAssessmentChange('acquiredDate', e.target.value)}
                className="w-full bg-white py-2 px-3 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-100 font-mono text-slate-700 shadow-3xs disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs"
              />
            </div>

            <div>
              <label className="text-slate-500 block mb-1.5 font-bold">인정 만료일</label>
              <input
                type="date"
                value={riskAssessment.expiryDate}
                disabled={readOnly}
                onChange={(e) => handleRiskAssessmentChange('expiryDate', e.target.value)}
                className="w-full bg-white py-2 px-3 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-100 font-mono text-slate-700 shadow-3xs disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs"
              />
            </div>

            <div>
              <label className="text-slate-500 block mb-1.5 font-bold">인정 사후심사일</label>
              <input
                type="date"
                value={riskAssessment.afterReviewDate}
                disabled={readOnly}
                onChange={(e) => handleRiskAssessmentChange('afterReviewDate', e.target.value)}
                className="w-full bg-white py-2 px-3 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-100 font-mono text-slate-700 shadow-3xs disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs"
              />
            </div>

            <div>
              <label className="text-slate-500 block mb-1.5 font-bold">위험성평가 인정점수</label>
              <div className="relative">
                <input
                  type="text"
                  placeholder={readOnly ? '-' : '예: 95 또는 95점'}
                  value={riskAssessment.score}
                  disabled={readOnly}
                  onChange={(e) => handleRiskAssessmentChange('score', e.target.value)}
                  className="w-full bg-white py-2 px-3 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-100 text-slate-700 font-bold shadow-3xs focus:border-indigo-500 pl-3 pr-10 disabled:bg-slate-100/50 disabled:cursor-not-allowed disabled:text-slate-500 text-xs"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[11px] text-slate-400 font-extrabold select-none">점수</span>
              </div>
            </div>

          </div>
        </div>

      </section>
      )}

    </div>
  );
}
