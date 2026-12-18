/**
 * @file MonthlyChecklistMainView.tsx
 * @description 월별 점검표(난방설비 및 기구 점검표, 휴게시설 관리대장, 소화기 점검표 등) 통합 메인 컴포넌트입니다.
 *              사업장 선택, 1~12월 점검표 셀 단위 작성(○, △, X, N/A), 점검자 전자서명, 설비자산 관리, 템플릿 관리,
 *              연간 완성도 대시보드 및 안전보건총괄책임자 최종 결재 승인/반려/잠금/개정이력 관리를 제공합니다.
 */

import React, { useState, useEffect } from 'react';
import { 
  Calendar, 
  Building2, 
  CheckSquare, 
  Flame, 
  Coffee, 
  Shield, 
  ShieldCheck,
  Sparkles, 
  Printer, 
  Settings, 
  Plus, 
  CheckCircle,
  CheckCircle2, 
  AlertTriangle, 
  XCircle, 
  HelpCircle, 
  Save, 
  User, 
  Check, 
  ChevronRight,
  BarChart3,
  ListFilter
} from 'lucide-react';
import { 
  MonthlyChecklistTemplate, 
  WorkplaceChecklistConfig, 
  MonthlyChecklistAnnualRecord, 
  MonthlyInspectionData, 
  MonthlyCellResult, 
  InspectionResultGrade 
} from '../../types/monthlyChecklist';
import { 
  fetchMonthlyChecklistTemplates, 
  fetchWorkplaceChecklistConfig, 
  fetchAnnualChecklistRecord, 
  saveWorkplaceChecklistConfig, 
  updateMonthlyInspectionInAnnualRecord, 
  submitAnnualRecordForApproval, 
  approveAnnualRecordByGeneralManager, 
  approveMonthlyInspectionWithAccount,
  approveAnnualRecordByGeneralManagerAccount,
  returnAnnualRecord, 
  requestAnnualRecordRevision,
  fetchAllAnnualRecordsForAdmin,
  syncMonthlyFollowupActions, fetchMonthlyManagementStart, monthlyChecklistSite, canManageMonthlyApproval, isMonthlyHeadOffice, isMonthlyNamedAdmin, canSubmitMonthlyApproval, isMonthlyRecordLocalOnly, recoverMonthlyRecord, fetchMonthlyPendingApprovals, readMonthlyRecoveryBackup
} from '../../services/monthlyChecklistService';
import { 
  calculateMonthlyProgressStats, 
  calculateOverallAnnualProgress, 
  validateAnnualRecordForApproval 
} from '../../utils/monthlyChecklists/monthlyChecklistCalculations';
import { WORKPLACES } from '../../data/workplaces';
import MonthlyFollowupPanel from './MonthlyFollowupPanel';
import { monthlyDefects, hasMonthlyVerification } from '../../utils/monthlyChecklists/monthlyFollowup';
import { isMonthOutsideManagement, managementMonths, isManagementPeriodMarker } from '../../utils/monthlyChecklists/monthlyManagementPeriod';
import { SignaturePad } from '../SignaturePad';
import { AnnualApprovalBox } from './AnnualApprovalBox';
import { WorkplaceAssetManager } from './WorkplaceAssetManager';
import { ChecklistConfigManager } from './ChecklistConfigManager';
import { TemplateManager } from './TemplateManager';
import { MonthlyChecklistPrintView } from './MonthlyChecklistPrintView';
import { logFunctionCall, logEvent } from '../../utils/logger';

interface MonthlyChecklistMainViewProps {
  currentUser: any;
  selectedWorkplaceId?: string;
  onSelectWorkplace?: (workplaceId: string) => void;
  initialYear?: number;
  initialTemplateId?: string;
  initialMonth?: number;
  onOpenImprovement?: () => void;
}

/**
 * @function MonthlyChecklistMainView
 * @description 월별 점검표 전체 메인 대시보드 컴포넌트입니다.
 */
export const MonthlyChecklistMainView: React.FC<MonthlyChecklistMainViewProps> = ({
  currentUser,
  selectedWorkplaceId: propWorkplaceId,
  onSelectWorkplace,
  initialYear, initialTemplateId, initialMonth, onOpenImprovement,
}) => {
  logFunctionCall('MonthlyChecklistMainView', { userId: currentUser?.id, propWorkplaceId });

  // 1. 상태 변수 정의
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin' || currentUser?.isAdmin || currentUser?.scope === 'all';

  // 현재 대상 사업장 선택 (일반 사용자는 본인 사업장 고정)
  const defaultWorkplaceId = isAdmin ? (propWorkplaceId || (isMonthlyNamedAdmin(currentUser, 'admin01') ? WORKPLACES.find(w => isMonthlyHeadOffice(w.id))?.id : undefined) || WORKPLACES[0]?.id || '') : monthlyChecklistSite(currentUser);
  const [currentWorkplaceId, setCurrentWorkplaceId] = useState<string>(defaultWorkplaceId);
  const currentWorkplace = WORKPLACES.find((w) => w.id === currentWorkplaceId);
  const loadRequest = React.useRef(0);

  // 연도 선택 (기본 2026년)
  const [selectedYear, setSelectedYear] = useState<number>(initialYear || new Date().getFullYear());

  // 템플릿 목록 및 현재 선택된 템플릿
  const [templates, setTemplates] = useState<MonthlyChecklistTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(initialTemplateId || '');

  // 현재 사업장 설비/자산 구성 및 연간 점검 대장
  const [currentConfig, setCurrentConfig] = useState<WorkplaceChecklistConfig | null>(null);
  const [annualRecord, setAnnualRecord] = useState<MonthlyChecklistAnnualRecord | null>(null);
  const [managementStart, setManagementStart] = useState('');

  // 현재 선택된 점검 대상 월 (1~12)
  const [activeMonth, setActiveMonth] = useState<number>(initialMonth || new Date().getMonth() + 1);

  // 모달 상태
  const [showConfigManager, setShowConfigManager] = useState(false);
  const [showAssetManager, setShowAssetManager] = useState(false);
  const [showTemplateManager, setShowTemplateManager] = useState(false);
  const [showPrintView, setShowPrintView] = useState(false);

  // 관리자 전용 전체 대시보드 데이터
  const [adminAllRecords, setAdminAllRecords] = useState<MonthlyChecklistAnnualRecord[]>([]);

  // 로딩 상태
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState('');
  const [pendingError, setPendingError] = useState('');
  const [pendingRecords, setPendingRecords] = useState<MonthlyChecklistAnnualRecord[]>([]);
  const [recovering, setRecovering] = useState(false);
  const [followupBusy,setFollowupBusy] = useState(false);
  const [followupMessage,setFollowupMessage] = useState('');
  const [followupRefresh,setFollowupRefresh] = useState(0);
  const [savingMonth, setSavingMonth] = useState<boolean>(false);

  // 점검 작성용 임시 로컬 셀 결과 상태 및 전자확인 상태
  const [editingResults, setEditingResults] = useState<Record<string, MonthlyCellResult>>({});
  const [monthlySummaryRemarks, setMonthlySummaryRemarks] = useState<string>('');
  const [inspectorName, setInspectorName] = useState<string>(currentUser?.name || '안전점검자');
  const [inspectorPosition, setInspectorPosition] = useState<string>(currentUser?.position || '안전관리자');
  const [inspectorSignatureUrl, setInspectorSignatureUrl] = useState<string>('');
  const [isConfirmedByAccount, setIsConfirmedByAccount] = useState<boolean>(false);

  // 2. 초기 템플릿 및 데이터 로드
  const loadData = async () => {
    logFunctionCall('MonthlyChecklistMainView.loadData');
    const request = ++loadRequest.current;
    setLoading(true);
    setLoadError(''); setPendingError('');
    setPendingRecords([]);
    setAnnualRecord(null);
    try {
      if (!currentWorkplace || (!isAdmin && currentWorkplace.id !== monthlyChecklistSite(currentUser))) throw new Error('현재 계정의 사업장 정보를 확인할 수 없습니다. 다시 로그인해 주세요.');
      // A. 템플릿 목록 로드
      const tList = await fetchMonthlyChecklistTemplates();
      if (request !== loadRequest.current) return;
      setTemplates(tList);

      const targetTemplate = tList.find((t) => t.id === selectedTemplateId) || tList[0];
      if (targetTemplate && targetTemplate.id !== selectedTemplateId) {
        setSelectedTemplateId(targetTemplate.id);
      }

      if (targetTemplate) {
        // B. 사업장 설비 구성 로드
        const config = await fetchWorkplaceChecklistConfig(
          currentWorkplace.id,
          currentWorkplace.name,
          targetTemplate,
          currentUser?.id || 'user'
        );
        if (request !== loadRequest.current) return;
        setCurrentConfig(config);

        // C. 연간 대장 로드
        const record = await fetchAnnualChecklistRecord(
          currentWorkplace.id,
          currentWorkplace.name,
          targetTemplate,
          selectedYear,
          currentUser?.id || 'user'
        );
        if (request !== loadRequest.current) return;
        const start = await fetchMonthlyManagementStart(currentWorkplace.id);
        if (request !== loadRequest.current) return;
        setManagementStart(start);
        setAnnualRecord(record);

        // D. 현재 선택월의 작성 데이터 임시 편집 상태로 세팅
        const months = managementMonths(record, start);
        const month = months.includes(activeMonth) ? activeMonth : (months[0] || activeMonth);
        if (month !== activeMonth) setActiveMonth(month);
        hydrateActiveMonthData(record, month);
      }

      // E. 최고관리자 전 사업장 종합현황 로드
      try {
        const pending = await fetchMonthlyPendingApprovals(selectedYear, isAdmin && !isMonthlyNamedAdmin(currentUser, 'admin01') ? undefined : currentWorkplace.id);
        if (request === loadRequest.current) setPendingRecords(pending);
      } catch (e: any) { if (request === loadRequest.current) setPendingError(e?.message || '결재 대기 목록 조회 실패'); }
    } catch (e: any) {
      if (request === loadRequest.current) setLoadError(e?.message || '서버 조회 실패');
      console.error('Failed to load monthly checklist data:', e);
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    return () => { loadRequest.current++; };
  }, [currentWorkplaceId, selectedYear, selectedTemplateId, currentUser?.id, currentUser?.activeMembershipSiteId]);
  useEffect(() => { if (!isAdmin) setCurrentWorkplaceId(monthlyChecklistSite(currentUser)); }, [isAdmin, currentUser?.id, currentUser?.activeMembershipSiteId, currentUser?.siteId]);

  // 선택 월이 변경되었을 때 임시 상태 동기화
  const hydrateActiveMonthData = (record: MonthlyChecklistAnnualRecord, month: number) => {
    logFunctionCall('MonthlyChecklistMainView.hydrateActiveMonthData', { month });
    const monthData = record.monthlyData?.[String(month)];
    if (monthData) {
      setEditingResults(monthData.results || {});
      setMonthlySummaryRemarks(monthData.monthlySummaryRemarks || '');
      if (monthData.inspectorApproval) {
        setInspectorName(monthData.inspectorApproval.signerName || currentUser?.name || '안전점검자');
        setInspectorPosition(monthData.inspectorApproval.signerPosition || '안전관리자');
        setIsConfirmedByAccount(monthData.inspectorApproval.status === 'approved');
      } else if (monthData.inspectorSignature) {
        setInspectorName(monthData.inspectorSignature.signerName || currentUser?.name || '안전점검자');
        setInspectorPosition(monthData.inspectorSignature.signerPosition || '안전관리자');
        setInspectorSignatureUrl(monthData.inspectorSignature.signatureDataUrl || '');
        setIsConfirmedByAccount(true);
      } else {
        setInspectorName(currentUser?.name || '안전점검자');
        setInspectorPosition(currentUser?.position || '안전관리자');
        setInspectorSignatureUrl('');
        setIsConfirmedByAccount(false);
      }
    } else {
      setEditingResults({});
      setMonthlySummaryRemarks('');
      setInspectorSignatureUrl('');
      setIsConfirmedByAccount(false);
    }
  };

  const handleMonthChange = (month: number) => {
    logFunctionCall('MonthlyChecklistMainView.handleMonthChange', { month });
    setActiveMonth(month);
    if (annualRecord) {
      hydrateActiveMonthData(annualRecord, month);
    }
  };

  // 3. 셀 단위 점검 평가 결과 변경 (○, △, X, N/A)
  const handleCellResultChange = (assetId: string, critId: string, grade: InspectionResultGrade) => {
    logFunctionCall('MonthlyChecklistMainView.handleCellResultChange', { assetId, critId, grade });
    const key = `${assetId}_${critId}`;
    setEditingResults((prev) => ({
      ...prev,
      [key]: {
        assetOrCriterionId: key,
        result: grade,
        remarks: prev[key]?.remarks || '',
      },
    }));
  };

  const handleCellRemarksChange = (assetId: string, critId: string, remarks: string) => {
    const key = `${assetId}_${critId}`;
    setEditingResults((prev) => ({
      ...prev,
      [key]: {
        assetOrCriterionId: key,
        result: prev[key]?.result || '',
        remarks,
      },
    }));
  };

  // 스마트 '○ (양호)' 미입력 항목 일괄 채우기 헬퍼
  const handleFillAllGood = () => {
    logFunctionCall('MonthlyChecklistMainView.handleFillAllGood');
    if (!currentConfig || !selectedTemplate) return;

    const activeAssets = currentConfig.assets.filter((a) => a.isActive !== false);
    const criteria = currentConfig.customCriteria && currentConfig.customCriteria.length > 0
      ? currentConfig.customCriteria.filter((c) => c.isActive !== false)
      : (selectedTemplate.commonCriteria || []);

    const newResults: Record<string, MonthlyCellResult> = { ...editingResults };
    let filledCount = 0;

    activeAssets.forEach((asset) => {
      criteria.forEach((crit) => {
        const key = `${asset.id}_${crit.id}`;
        // 미입력인 항목에 대해서만 '○' 채우기
        if (!newResults[key] || !newResults[key].result) {
          newResults[key] = {
            assetOrCriterionId: key,
            result: '○',
            remarks: newResults[key]?.remarks || '',
          };
          filledCount++;
        }
      });
    });

    setEditingResults(newResults);
    logEvent('CHECKLIST', `Filled ${filledCount} uncompleted cells with '○'`);
  };

  // 4. 월별 점검표 작성 완료 및 로그인 계정 전자확인 승인 저장
  const handleSaveMonthData = async () => {
    logFunctionCall('MonthlyChecklistMainView.handleSaveMonthData', { month: activeMonth });

    if (!annualRecord || loading || loadError) return;
    if (isMonthOutsideManagement(annualRecord, activeMonth, managementStart)) { alert('관리 시작 전 월은 점검 작성 대상이 아닙니다.'); return; }
    if (isMonthlyHeadOffice(annualRecord.workplaceId) && !canSubmitMonthlyApproval(currentUser, annualRecord.workplaceId)) { alert('본사 월별 점검 작성·저장은 admin01 계정으로 진행해 주세요.'); return; }
    if (annualRecord.isLocked || annualRecord.approvalStatus === 'pending_approval') {
      alert('이 대장은 최종 결재 승인되어 잠금 상태입니다. 개정 신청 후에만 수정이 가능합니다.');
      return;
    }

    const currentMonthData = annualRecord.monthlyData?.[String(activeMonth)];
    const existingApproval = currentMonthData?.inspectorApproval;

    if (!isConfirmedByAccount && (!existingApproval || existingApproval.status !== 'approved')) {
      alert(`${activeMonth}월 점검표 전자확인 동의 체크박스에 동의해 주세요.`);
      return;
    }

    setSavingMonth(true);

    try {
      const activeAssets = currentConfig?.assets?.filter((a) => a.isActive !== false) || [];
      const activeCriteria = currentConfig?.customCriteria && currentConfig.customCriteria.length > 0
        ? currentConfig.customCriteria.filter((c) => c.isActive !== false)
        : (selectedTemplate?.commonCriteria || []);

      // 당시 작성 시점의 자산 및 점검항목 스냅샷 생성
      const assetSnapshots = activeAssets.map((a) => ({
        assetId: a.id,
        assetName: a.assetName,
        location: a.location,
        quantity: Number.isInteger(a.quantity) && (a.quantity as number) > 0 ? a.quantity : 1,
        categoryOrType: a.categoryOrType || '',
        order: a.order,
      }));

      const criteriaSnapshots = activeCriteria.map((c) => ({
        criterionId: c.id,
        criterionText: c.criterionText,
        required: c.required !== false,
        order: c.order,
      }));

      const monthDataToSave: MonthlyInspectionData = {
        month: activeMonth,
        status: 'completed',
        results: editingResults,
        assetSnapshots,
        criteriaSnapshots,
        configVersion: currentConfig?.configVersion || 1,
        monthlySummaryRemarks,
        inspectorSignature: currentMonthData?.inspectorSignature || null, // 기존 서명 이미지 보존
        inspectionDate: currentMonthData?.inspectionDate || new Date().toISOString().split('T')[0],
        recordVersion: (currentMonthData?.recordVersion || 1),
      };

      const approvalResult = await approveMonthlyInspectionWithAccount({
        recordId: annualRecord.id,
        month: activeMonth,
        monthData: monthDataToSave,
        user: {
          ...currentUser,
          name: currentUser?.name || currentUser?.displayName,
          position: currentUser?.position || inspectorPosition,
        },
      });

      let followup = '';
      try {
        if (monthlyDefects(monthDataToSave).length) {
        const count=await syncMonthlyFollowupActions(annualRecord.id,activeMonth,currentUser);
        if(count.created||count.existing||count.conflicts) followup='\n개선조치 신규 '+count.created+'건, 기존 '+count.existing+'건, 확인 필요 '+count.conflicts+'건.';
        }
      } catch(e:any) {
        followup='\n전자확인은 서버에 저장되었지만 개선조치 연결에 실패했습니다: '+(e?.message||e)+'\n아래 개선조치 재연결 버튼으로 다시 시도하세요.';
      }
      setFollowupMessage(followup.trim());
      setFollowupRefresh(x=>x+1);
      await loadData();

      alert(`${activeMonth}월 점검표 계정 전자확인이 성공적으로 완료되었습니다.\n[확인코드: ${approvalResult.verificationCode}]${followup}`);
      logEvent('CHECKLIST', `Saved month ${activeMonth} account approval for record ${annualRecord.id}`);
    } catch (e: any) {
      alert(`전자확인 저장 실패: ${e.message}`);
    } finally {
      setSavingMonth(false);
    }
  };

  const selectedTemplate = templates.find((t) => t.id === selectedTemplateId) || templates[0];
  const isFireExtinguisher = selectedTemplate?.typeCode === 'FIRE_EXTINGUISHER';
  const activeAssets = currentConfig?.assets?.filter((a) => a.isActive !== false) || [];
  const criteria = (currentConfig?.customCriteria && currentConfig.customCriteria.length > 0)
    ? currentConfig.customCriteria.filter((c) => c.isActive !== false)
    : (selectedTemplate?.commonCriteria || []);

  // 통계 계산
  const currentMonthData = annualRecord?.monthlyData?.[String(activeMonth)];
  const monthProgressStats = calculateMonthlyProgressStats(
    currentMonthData,
    activeAssets.length,
    criteria.length
  );

  const annualOverallStats = annualRecord
    ? calculateOverallAnnualProgress(annualRecord, activeAssets.length, criteria.length, managementStart)
    : { completedMonthsCount: 0, requiredMonthsCount: 12, annualCompletionRatePercent: 0, isReadyForSubmission: false, validationErrors: [] };

  if (!currentWorkplace) return <div className="p-5 text-sm text-rose-700">계정의 소속 사업장을 확인할 수 없습니다. 사용자관리에서 지정 정보를 확인 후 다시 로그인해 주세요.</div>;

  const localOnly = !!annualRecord && isMonthlyRecordLocalOnly(annualRecord.id);
  const legacyLocal = localOnly && !!annualRecord && (annualRecord.approvalStatus !== 'draft' || Object.values(annualRecord.monthlyData || {}).some(m => m.status !== 'unwritten'));
  const backup = annualRecord ? readMonthlyRecoveryBackup(annualRecord.id) : null;
  const downloadRecovery = () => {
    if (!backup) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = backup.id + '_local_backup.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="space-y-6 pb-12">
      {/* ----------------------------------------------------------------- */}
      {/* 상단 통합 컨트롤 바 (사업장, 연도, 템플릿, 액션 툴바) */}
      {/* ----------------------------------------------------------------- */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-blue-600 text-white rounded-xl shadow-md">
              <CheckSquare className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-extrabold text-slate-900 tracking-tight">월별 점검표 및 연간 대장 관리</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                동절기 난방설비, 근로자 휴게시설, 소화기 점검표 작성 및 안전보건총괄책임자 연간 승인 대장
              </p>
            </div>
          </div>

          {/* 우측 퀵 액션 버튼 모음 */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setShowConfigManager(true)}
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs rounded-xl transition flex items-center gap-1.5 shadow-md"
            >
              <Settings className="w-4 h-4 text-amber-400" />
              점검표 구성 관리
            </button>

            <button
              onClick={() => setShowAssetManager(true)}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition flex items-center gap-1.5 border border-slate-300 shadow-sm"
            >
              <Building2 className="w-4 h-4 text-slate-500" />
              설비/자산 관리
            </button>

            {isAdmin && (
              <button
                onClick={() => setShowTemplateManager(true)}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition flex items-center gap-1.5 border border-slate-300 shadow-sm"
              >
                <Settings className="w-4 h-4 text-slate-500" />
                마스터 템플릿 관리
              </button>
            )}

            <button
              onClick={() => setShowPrintView(true)}
              className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl transition flex items-center gap-1.5 shadow-sm"
            >
              <Printer className="w-4 h-4" />
              A4 인쇄 / PDF 저장
            </button>
          </div>
        </div>

        {/* 필터 세션: 사업장 선택, 연도 선택 */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
          {/* 사업장 셀렉터 */}
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">점검 대상 사업장</label>
            <select
              value={currentWorkplaceId}
              onChange={(e) => {
                setCurrentWorkplaceId(e.target.value);
                if (onSelectWorkplace) onSelectWorkplace(e.target.value);
              }}
              disabled={!isAdmin}
              className="w-full text-sm font-bold text-slate-900 border border-slate-300 rounded-xl p-2.5 bg-slate-50 disabled:bg-slate-100"
            >
              {WORKPLACES.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.region})
                </option>
              ))}
            </select>
          </div>

          {/* 연도 셀렉터 */}
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">점검 연도</label>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="w-full text-sm font-bold text-slate-900 border border-slate-300 rounded-xl p-2.5 bg-slate-50"
            >
              <option value={2026}>2026년도</option>
              <option value={2027}>2027년도</option>
              <option value={2025}>2025년도</option>
            </select>
          </div>

          {/* 템플릿 정보 카드 요약 */}
          {selectedTemplate && (
            <div className="bg-blue-50/60 border border-blue-100 rounded-xl p-3 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-bold text-blue-600 uppercase tracking-wider">선택된 점검표</span>
                <p className="text-sm font-extrabold text-blue-950 mt-0.5">{selectedTemplate.title}</p>
              </div>
              <span className="text-xs px-2.5 py-1 bg-white text-blue-700 font-bold rounded-lg border border-blue-200">
                등록 설비 {activeAssets.length}개
              </span>
            </div>
          )}
        </div>

        {/* 템플릿 탭 (1. 난방설비, 2. 휴게시설, 3. 소화기 등) */}
        <div className="flex items-center gap-2 overflow-x-auto pt-2 border-t border-slate-100">
          {templates.map((t) => {
            const isSelected = t.id === selectedTemplateId;
            let IconComp = CheckSquare;
            if (t.typeCode === 'HEATING_EQUIPMENT') IconComp = Flame;
            else if (t.typeCode === 'REST_FACILITY') IconComp = Coffee;
            else if (t.typeCode === 'FIRE_EXTINGUISHER') IconComp = Shield;

            return (
              <button
                key={t.id}
                onClick={() => setSelectedTemplateId(t.id)}
                className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition shrink-0 ${
                  isSelected
                    ? 'bg-slate-900 text-white shadow-md'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <IconComp className={`w-4 h-4 ${isSelected ? 'text-amber-400' : 'text-slate-500'}`} />
                {t.title}
              </button>
            );
          })}
        </div>
      </div>

      {/* ----------------------------------------------------------------- */}
      <MonthlyFollowupPanel key={currentWorkplace.id+'_'+selectedYear} siteId={currentWorkplace.id} year={selectedYear}
        identity={currentUser?.authUid || ''} refreshToken={followupRefresh}
        onOpen={row=>{if(!row)return;if(row.templateId===selectedTemplateId)handleMonthChange(row.month);else{setActiveMonth(row.month);setSelectedTemplateId(row.templateId);}}}/>
      {annualRecord && !loading && !loadError && !localOnly && hasMonthlyVerification(annualRecord.monthlyData?.[String(activeMonth)]) && monthlyDefects(annualRecord.monthlyData?.[String(activeMonth)]).length>0 && <section className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2 text-xs">
        <p className="font-bold text-amber-900">{activeMonth}월 △·X 발견 항목 {monthlyDefects(annualRecord.monthlyData?.[String(activeMonth)]).length}건 · 개선조치 이행 확인 필요</p>
        <p className="text-slate-700">같은 월의 같은 항목은 중복 등록하지 않습니다. 기존 조치 이력은 유지되며, 변경·삭제된 원천은 수동 확인이 필요합니다.</p>
        <div className="flex flex-wrap gap-2">
          {canSubmitMonthlyApproval(currentUser,currentWorkplace.id)&&<button type="button" disabled={followupBusy} className="bg-indigo-700 text-white font-bold px-3 py-2 rounded-lg" onClick={async()=>{
            setFollowupBusy(true);try {const c=await syncMonthlyFollowupActions(annualRecord.id,activeMonth,currentUser);setFollowupMessage('개선조치 신규 '+c.created+'건 / 기존 '+c.existing+'건 / 확인 필요 '+c.conflicts+'건');}catch(e:any){setFollowupMessage('개선조치 연결 실패: '+(e?.message||e));}finally{setFollowupBusy(false);}}}>개선조치 재연결</button>}
          {onOpenImprovement&&<button type="button" onClick={onOpenImprovement} className="border border-indigo-200 text-indigo-700 font-bold px-3 py-2 rounded-lg">개선조치 관리 열기</button>}
        </div>
        {followupMessage&&<p className="text-amber-900 whitespace-pre-line">{followupMessage}</p>}
      </section>}
      {/* 서버 기준 결재함 */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold text-slate-900">연간 점검표 결재 대기 {loading ? '조회 중' : pendingError || loadError ? '조회 실패' : pendingRecords.length + '건'}</h3>
          <button type="button" disabled={loading} onClick={() => void loadData()} className="text-xs font-bold text-blue-700 border rounded-lg px-3 py-2">서버 새로고침</button>
        </div>
        {loadError && <p className="text-sm text-rose-700">서버 점검표 조회 실패: {loadError}. Firebase 월별점검표 보안 규칙 및 연결 상태를 확인해 주세요. 기기 원본은 삭제하지 않았습니다.</p>}
        {pendingError && <p className="text-xs text-rose-700">결재 목록 조회 실패: {pendingError}</p>}
        {!loading && !pendingError && !loadError && pendingRecords.length === 0 && <p className="text-xs text-slate-500">서버에 상신된 결재 대기 대장이 없습니다.</p>}
        {pendingRecords.map(rec => <div key={rec.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm">
          <div><p className="font-bold">{rec.workplaceName} · {rec.templateTitle}</p><p className="text-xs text-slate-500">{rec.year}년 · {rec.submittedAt ? new Date(rec.submittedAt).toLocaleDateString('ko-KR') : ''} 상신</p></div>
          <button type="button" onClick={() => { if(isAdmin) setCurrentWorkplaceId(rec.workplaceId); setSelectedTemplateId(rec.templateId); setSelectedYear(rec.year); setTimeout(() => document.getElementById('annual-approval-area')?.scrollIntoView({behavior:'smooth'}), 600); }} className="text-xs font-bold text-blue-700 border rounded px-3 py-2">{canManageMonthlyApproval(currentUser, rec.workplaceId) ? '결재 열기' : '대장 보기'}</button>
        </div>)}
        {legacyLocal && <div className="bg-amber-50 border border-amber-200 p-3 rounded text-xs space-y-2">
          <p className="font-bold text-amber-900">이 기기에만 기존 점검 자료가 있습니다. 아직 서버 상신된 상태가 아닙니다.</p>
          <p>기기 원본을 서버에 초안으로 복구한 후 내용을 확인하고 결재 상신을 다시 진행하세요. 서버에 기존 대장이 있으면 복구가 중단됩니다.</p>
          <button type="button" disabled={recovering || loading} className="bg-indigo-700 text-white rounded px-3 py-2" onClick={async () => {
            if (!annualRecord || !confirm('기기 점검자료를 서버에 초안으로 복구하시겠습니까?')) return;
            setRecovering(true); try { await recoverMonthlyRecord(annualRecord, currentUser); await loadData(); alert('서버 초안 복구 완료. 내용을 확인 후 다시 상신해 주세요.'); } catch(e: any) { alert('복구 실패: ' + (e?.message || e)); } finally { setRecovering(false); }
          }}>기기 자료 서버 복구</button>
        </div>}
        {backup && <div className="text-xs text-amber-800">서버와 다른 기기 자료를 별도 보관했습니다. 자동 덮어쓰기는 하지 않습니다. <button type="button" onClick={downloadRecovery} className="underline font-bold">기기 원본 백업 내려받기</button></div>}
      </section>

      {/* 연간 작성 진척도 및 1~12월 선택 탭 그리드 */}
      {/* ----------------------------------------------------------------- */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-base text-slate-900 flex items-center gap-2">
            <Calendar className="w-5 h-5 text-blue-600" />
            {selectedYear}년 연간 월별 점검 상태 ({annualOverallStats.completedMonthsCount} / {annualOverallStats.requiredMonthsCount} 대상 월 완료)
          </h3>
          <span className="text-sm font-extrabold text-blue-600">
            진척률: {annualOverallStats.annualCompletionRatePercent}%
          </span>
        </div>

        {managementStart && <p className="text-xs text-slate-600">관리 시작 연월: {managementStart} · 관리 시작 전 미작성 월은 대상 제외 (기존 작성 자료 및 확정된 결재 범위는 유지)</p>}
        {/* 프로그레스 바 */}
        <div className="w-full bg-slate-100 h-3 rounded-full overflow-hidden border border-slate-200">
          <div
            className="bg-blue-600 h-full transition-all duration-500 rounded-full"
            style={{ width: `${annualOverallStats.annualCompletionRatePercent}%` }}
          />
        </div>

        {/* 1월 ~ 12월 카드 그리드 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-12 gap-2 pt-2">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => {
            const mData = annualRecord?.monthlyData?.[String(m)];
            const isActive = activeMonth === m;
            const isCompleted = mData?.status === 'completed';
            const outside = !!annualRecord && isMonthOutsideManagement(annualRecord, m, managementStart);
            const isNotApplicable = mData?.status === 'not_applicable' && !isManagementPeriodMarker(mData);

            return (
              <button
                key={m}
                disabled={outside}
                onClick={() => handleMonthChange(m)}
                className={`p-3 rounded-xl border text-center transition flex flex-col items-center justify-between gap-1.5 ${
                  outside ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed' : isActive
                    ? 'bg-blue-600 text-white border-blue-600 shadow-md ring-2 ring-blue-300'
                    : isCompleted
                    ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <span className="font-extrabold text-sm">{m}월</span>

                {outside ? <span className="text-[10px] font-semibold text-slate-500">관리기간 이전</span> : isCompleted ? (
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                      isActive ? 'bg-white text-blue-700' : 'bg-emerald-200 text-emerald-900'
                    }`}
                  >
                    완료
                  </span>
                ) : isNotApplicable ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-600 font-medium">
                    해당없음
                  </span>
                ) : (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                      isActive ? 'bg-blue-500 text-white' : 'bg-slate-100 text-slate-400'
                    }`}
                  >
                    미작성
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* 선택 월 점검표 작성 영역 (Cell 단위 점검 및 서명) */}
      {/* ----------------------------------------------------------------- */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 bg-blue-100 text-blue-800 font-extrabold text-sm rounded-lg">
                {activeMonth}월 점검표 작성
              </span>
              <h3 className="text-lg font-bold text-slate-900">{selectedTemplate?.title}</h3>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              각 설비별 점검 기준에 따라 평가 등급(○, △, X, N/A)을 선택하고 지적사항 발생 시 사유를 기재하세요.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleFillAllGood}
              className="px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 font-bold text-xs rounded-xl transition flex items-center gap-1.5 shadow-sm"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              모두 '○ (양호)' 일괄입력
            </button>
          </div>
        </div>

        {/* 점검 그리드 테이블 */}
        <div className="border border-slate-200 rounded-xl overflow-x-auto shadow-sm">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-200 text-slate-800 font-bold">
                <th className="p-3 w-12 text-center">순번</th>
                <th className="p-3 w-36">설비/자산명</th>
                <th className="p-3 w-32">위치</th>
                {isFireExtinguisher && <th className="p-3 w-20 text-center">수량</th>}
                <th className="p-3">점검 항목 및 평가 기준</th>
                <th className="p-3 w-48 text-center">평가 결과 (○ / △ / X / N/A)</th>
                <th className="p-3 w-48">특기사항 / 지적사유</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {activeAssets.length === 0 ? (
                <tr>
                  <td colSpan={isFireExtinguisher ? 7 : 6} className="p-8 text-center text-slate-400">
                    등록된 설비 항목이 없습니다. 상단 '[점검표 구성 관리]' 버튼을 눌러 설비를 먼저 등록해주세요.
                  </td>
                </tr>
              ) : (
                activeAssets.flatMap((asset, aIdx) => {
                  const qtyDisplay = Number.isInteger(asset.quantity) && (asset.quantity as number) > 0 ? asset.quantity : 1;

                  return criteria.map((crit, cIdx) => {
                    const key = `${asset.id}_${crit.id}`;
                    const currentGrade = editingResults[key]?.result || '';
                    const currentRemarks = editingResults[key]?.remarks || '';

                    return (
                      <tr key={key} className="hover:bg-slate-50/80">
                        {cIdx === 0 && (
                          <>
                            <td
                              rowSpan={criteria.length}
                              className="p-3 text-center font-bold text-slate-500 bg-slate-50/50 align-top border-r border-slate-200"
                            >
                              {aIdx + 1}
                            </td>
                            <td
                              rowSpan={criteria.length}
                              className="p-3 font-bold text-slate-900 bg-slate-50/30 align-top border-r border-slate-200"
                            >
                              {asset.assetName}
                            </td>
                            <td
                              rowSpan={criteria.length}
                              className="p-3 text-slate-600 bg-slate-50/30 align-top border-r border-slate-200"
                            >
                              {asset.location}
                            </td>
                            {isFireExtinguisher && (
                              <td
                                rowSpan={criteria.length}
                                className="p-3 text-center font-extrabold text-blue-700 bg-slate-50/30 align-top border-r border-slate-200"
                              >
                                {qtyDisplay}대
                              </td>
                            )}
                          </>
                        )}

                        <td className="p-3 text-slate-800">
                          <span className="font-bold text-slate-500 mr-1.5">{crit.order}.</span>
                          {crit.criterionText}
                        </td>

                        {/* 평가 결과 선택 버튼 4종 */}
                        <td className="p-2 text-center align-middle">
                          <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200">
                            <button
                              type="button"
                              onClick={() => handleCellResultChange(asset.id, crit.id, '○')}
                              className={`px-2.5 py-1 rounded font-extrabold text-xs transition ${
                                currentGrade === '○'
                                  ? 'bg-emerald-600 text-white shadow-sm'
                                  : 'text-slate-600 hover:bg-slate-200'
                              }`}
                            >
                              ○
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCellResultChange(asset.id, crit.id, '△')}
                              className={`px-2.5 py-1 rounded font-extrabold text-xs transition ${
                                currentGrade === '△'
                                  ? 'bg-amber-500 text-white shadow-sm'
                                  : 'text-slate-600 hover:bg-slate-200'
                              }`}
                            >
                              △
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCellResultChange(asset.id, crit.id, 'X')}
                              className={`px-2.5 py-1 rounded font-extrabold text-xs transition ${
                                currentGrade === 'X'
                                  ? 'bg-rose-600 text-white shadow-sm'
                                  : 'text-slate-600 hover:bg-slate-200'
                              }`}
                            >
                              X
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCellResultChange(asset.id, crit.id, 'N/A')}
                              className={`px-2.5 py-1 rounded font-semibold text-xs transition ${
                                currentGrade === 'N/A'
                                  ? 'bg-slate-700 text-white shadow-sm'
                                  : 'text-slate-500 hover:bg-slate-200'
                              }`}
                            >
                              N/A
                            </button>
                          </div>
                        </td>

                        {/* 특기사항 입력 */}
                        <td className="p-2">
                          <input
                            type="text"
                            value={currentRemarks}
                            onChange={(e) => handleCellRemarksChange(asset.id, crit.id, e.target.value)}
                            placeholder={currentGrade === 'X' || currentGrade === '△' ? '사유 필수 입력' : '비고'}
                            className={`w-full text-xs p-1.5 border rounded-lg ${
                              (currentGrade === 'X' || currentGrade === '△') && !currentRemarks
                                ? 'border-rose-400 bg-rose-50/50'
                                : 'border-slate-300'
                            }`}
                          />
                        </td>
                      </tr>
                    );
                  });
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 월별 점검 종합 특기사항 및 점검자 전자서명 박스 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
          {/* 종합 특기사항 */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-700">
              {activeMonth}월 종합 특기사항 및 지적사항 요약
            </label>
            <textarea
              rows={5}
              value={monthlySummaryRemarks}
              onChange={(e) => setMonthlySummaryRemarks(e.target.value)}
              placeholder="예: 2층 온풍기 필터 청소 실시, 소화기 1개 축압불량에 따른 교체 요청 등"
              className="w-full text-xs border border-slate-300 rounded-xl p-3 focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* 점검자 로그인 계정 기반 전자확인 박스 */}
          <div className="space-y-3 bg-slate-50/70 p-4 rounded-xl border border-slate-200">
            <div className="flex items-center justify-between pb-2 border-b border-slate-200">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                {activeMonth}월 점검자 전자확인 (로그인 계정 승인)
              </span>
              {currentMonthData?.inspectorApproval?.status === 'approved' && (
                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[11px] font-bold rounded-full border border-emerald-300">
                  전자확인 승인완료
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">점검자 성명</label>
                <input
                  type="text"
                  value={inspectorName}
                  onChange={(e) => setInspectorName(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 font-semibold bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">직위/직책</label>
                <input
                  type="text"
                  value={inspectorPosition}
                  onChange={(e) => setInspectorPosition(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 font-semibold bg-white"
                />
              </div>
            </div>

            {/* 현재 로그인 계정 정보 표시 */}
            <div className="p-2.5 bg-blue-50/60 border border-blue-200/80 rounded-lg text-xs space-y-1">
              <div className="flex items-center justify-between text-slate-700">
                <span className="text-slate-500">인증 계정:</span>
                <span className="font-bold text-slate-900">{currentUser?.accountId || currentUser?.id || currentUser?.email || 'user'}</span>
              </div>
              <div className="flex items-center justify-between text-slate-700">
                <span className="text-slate-500">점검 사업장:</span>
                <span className="font-bold text-slate-900">{currentWorkplace.name}</span>
              </div>
            </div>

            {/* 승인 완료 상태 상세 표시 또는 전자승인 동의 체크박스 */}
            {currentMonthData?.inspectorApproval?.status === 'approved' ? (
              <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs space-y-1 text-slate-800">
                <div className="font-bold text-emerald-900 flex items-center gap-1">
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                  본인 확인 전자승인 필
                </div>
                <div className="text-[11px] text-slate-600">
                  승인일시: {new Date(currentMonthData.inspectorApproval.approvedAt).toLocaleString('ko-KR')}
                </div>
                <div className="text-[11px] font-mono text-emerald-800">
                  확인코드: {currentMonthData.inspectorApproval.verificationCode}
                </div>
                {currentMonthData.inspectorSignature?.signatureDataUrl && (
                  <div className="mt-2 pt-2 border-t border-emerald-200 flex items-center gap-2">
                    <span className="text-[10px] text-slate-500">보존된 기존 서명:</span>
                    <img
                      src={currentMonthData.inspectorSignature.signatureDataUrl}
                      alt="기존 서명"
                      className="h-6 max-w-[80px] object-contain border rounded bg-white"
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 border border-slate-300 rounded-lg bg-white space-y-2">
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  본인은 <strong className="text-slate-900">{currentWorkplace.name}</strong>의 <strong className="text-slate-900">{selectedTemplate?.title}</strong> {activeMonth}월 점검 항목 및 결과를 실제 점검하였으며, 위 로그인 계정으로 전자 확인합니다.
                </p>
                <label className="flex items-center gap-2 cursor-pointer pt-1 border-t border-slate-100">
                  <input
                    type="checkbox"
                    checked={isConfirmedByAccount}
                    onChange={(e) => setIsConfirmedByAccount(e.target.checked)}
                    className="w-4 h-4 text-blue-600 rounded focus:ring-blue-500"
                  />
                  <span className="text-xs font-bold text-slate-800">
                    위 점검 결과를 확인하였으며 로그인 계정으로 전자승인합니다.
                  </span>
                </label>
              </div>
            )}
          </div>
        </div>

        {/* 저장 버튼 바 */}
        <div className="flex items-center justify-end pt-4 border-t border-slate-200">
          <button
            disabled={savingMonth || loading || !!loadError || legacyLocal || !annualRecord || (!!annualRecord && isMonthOutsideManagement(annualRecord, activeMonth, managementStart)) || annualRecord?.isLocked || annualRecord?.approvalStatus === 'pending_approval' || (isMonthlyHeadOffice(currentWorkplace.id) && !canSubmitMonthlyApproval(currentUser, currentWorkplace.id))}
            onClick={handleSaveMonthData}
            className={`px-6 py-3 rounded-xl font-extrabold text-sm shadow-md transition flex items-center gap-2 ${
              annualRecord?.isLocked
                ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                : 'bg-blue-600 hover:bg-blue-700 text-white'
            }`}
          >
            <Save className="w-5 h-5" />
            {savingMonth ? '월별 점검표 저장중...' : `${activeMonth}월 점검표 완료 및 저장`}
          </button>
        </div>
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* 연간 결재 워크플로우 및 총괄책임자 결재 서명함 */}
      {/* ----------------------------------------------------------------- */}
      {annualRecord && !loading && !loadError && (
        <div id="annual-approval-area"><AnnualApprovalBox
          key={annualRecord.id}
          record={annualRecord}
          serverConfirmed={!localOnly}
          currentUser={currentUser}
          isReadyForSubmission={annualOverallStats.isReadyForSubmission}
          validationErrors={annualOverallStats.validationErrors}
          requiredMonthsCount={annualOverallStats.requiredMonthsCount}
          onSubmitForApproval={async (userName) => {
            await submitAnnualRecordForApproval(annualRecord.id, currentUser?.id || 'user', userName, currentUser);
            await loadData();
          }}
          onApproveByGeneralManager={async (approverInfo) => {
            await approveAnnualRecordByGeneralManagerAccount(
              annualRecord.id,
              {
                ...currentUser,
              },
              approverInfo.approvalComment
            );
            await loadData();
          }}
          onReturnRecord={async (reason) => {
            await returnAnnualRecord(annualRecord.id, currentUser?.id || 'user', reason, currentUser);
            await loadData();
          }}
          onRequestRevision={async (reason) => {
            await requestAnnualRecordRevision(annualRecord.id, currentUser?.id || 'user', currentUser?.name || '사용자', reason);
            await loadData();
          }}
        /></div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* 모달 레이어 들 */}
      {/* ----------------------------------------------------------------- */}

      {/* A. 통합 점검표 구성 관리 (설비 및 점검항목) 모달 */}
      {showConfigManager && currentConfig && selectedTemplate && (
        <ChecklistConfigManager
          config={currentConfig}
          template={selectedTemplate}
          annualRecord={annualRecord}
          onSaveConfig={async (updatedConfig) => {
            await saveWorkplaceChecklistConfig(updatedConfig);
            setCurrentConfig(updatedConfig);
            await loadData();
          }}
          onClose={() => setShowConfigManager(false)}
        />
      )}

      {/* B. 설비/자산 관리 모달 */}
      {showAssetManager && currentConfig && selectedTemplate && (
        <WorkplaceAssetManager
          config={currentConfig}
          template={selectedTemplate}
          onSaveConfig={async (updatedConfig) => {
            await saveWorkplaceChecklistConfig(updatedConfig);
            setCurrentConfig(updatedConfig);
          }}
          onClose={() => setShowAssetManager(false)}
        />
      )}

      {/* B. 마스터 템플릿 관리 모달 */}
      {showTemplateManager && (
        <TemplateManager
          templates={templates}
          userUid={currentUser?.id || 'admin'}
          onTemplateUpdated={loadData}
          onClose={() => setShowTemplateManager(false)}
        />
      )}

      {/* C. A4 인쇄 미리보기 모달 */}
      {showPrintView && annualRecord && selectedTemplate && (
        <MonthlyChecklistPrintView
          record={annualRecord}
          assets={activeAssets}
          template={selectedTemplate}
          managementStart={managementStart}
          onClose={() => setShowPrintView(false)}
        />
      )}
    </div>
  );
};
