/**
 * @file BudgetManagementView.tsx
 * @description 8. 예산관리 총괄 뷰 컴포넌트로, 8-1. 예산계획수립 및 8-2. 예산실적관리 
 *              하위 탭 전환, 전사 최고관리자 통합 CSV 다운로드 기능을 통합 제공합니다.
 */

import { getCompanyFileLabel } from '../../config/companyBranding';
import React, { useState, useEffect } from 'react';
import { WorkplaceStatus, CurrentUser, Workplace, YearlyBudget, BudgetPlanItem, BudgetActualItem } from '../../types';
import { WORKPLACES } from '../../data/workplaces';
import { createInitialYearlyBudget } from '../../config/budgetConfig';
import BudgetPlanTab from './BudgetPlanTab';
import BudgetActualTab from './BudgetActualTab';
import { 
  exportSuperAdminCombinedPlanCSV, 
  exportSuperAdminCombinedActualCSV,
  generateSuperAdminPlanTemplateCSV,
  generateSuperAdminActualTemplateCSV
} from '../../utils/budgets/budgetCSVHandler';
import SuperAdminBudgetBatchUploadModal from './SuperAdminBudgetBatchUploadModal';
import ErrorBoundary from '../ErrorBoundary';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { FileSpreadsheet, Building2, Layers, Upload, Download, ChevronDown } from 'lucide-react';

interface BudgetManagementViewProps {
  status: WorkplaceStatus;
  onChange: (updatedStatus: WorkplaceStatus) => void;
  readOnly: boolean;
  selectedWpId: string;
  currentWorkplace: Workplace;
  currentUser: CurrentUser | null;
  onSave?: () => void;
}

/**
 * 8. 예산관리 통합 컴포넌트
 */
export default function BudgetManagementView({
  status,
  onChange,
  readOnly,
  selectedWpId,
  currentWorkplace,
  currentUser,
  onSave,
}: BudgetManagementViewProps) {
  logFunctionCall('BudgetManagementView.render', { selectedWpId, readOnly, role: currentUser?.role });

  const [activeSubTab, setActiveSubTab] = useState<'plan' | 'actual'>('plan');
  const [selectedYear, setSelectedYear] = useState<string>('2026');

  // 최고관리자 전사 일괄 업로드 모달 상태
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [batchModalType, setBatchModalType] = useState<'PLAN' | 'ACTUAL'>('PLAN');
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);

  // 최고관리자 여부 판단
  const isSuperAdmin = 
    currentUser?.role === 'admin' || 
    currentUser?.isAdmin === true || 
    currentUser?.scope === 'all';

  // 현재 연도의 예산 데이터 파싱 또는 초기화
  const currentBudgetMgmt = status.budgetManagement || { schemaVersion: 1, years: {} };
  const yearlyBudget: YearlyBudget = currentBudgetMgmt.years?.[selectedYear] || createInitialYearlyBudget(currentUser?.id || '');

  // 최신 statusMap 수집 유틸
  const getLatestStatusMap = (): Record<string, WorkplaceStatus> => {
    const storedMap = localStorage.getItem('safety_guardians_workplace_status_map');
    let statusMap: Record<string, WorkplaceStatus> = {};
    if (storedMap) {
      try {
        statusMap = JSON.parse(storedMap);
      } catch {
        statusMap = {};
      }
    }
    statusMap[selectedWpId] = status;
    return statusMap;
  };

  /**
   * 일괄 업로드 모달 오픈
   */
  const handleOpenBatchModal = (type: 'PLAN' | 'ACTUAL') => {
    logFunctionCall('BudgetManagementView.handleOpenBatchModal', { type });
    setBatchModalType(type);
    setIsBatchModalOpen(true);
    setIsDropdownOpen(false);
  };

  /**
   * 일괄 업로드 성공 시 후속 처리
   */
  const handleBatchUploadSuccess = (updatedWpIds: string[]) => {
    logFunctionCall('BudgetManagementView.handleBatchUploadSuccess', { updatedCount: updatedWpIds.length });

    const statusMap = getLatestStatusMap();
    if (statusMap[selectedWpId]) {
      onChange(statusMap[selectedWpId]);
    }

    if (onSave) {
      onSave();
    }
  };

  /**
   * 예산계획 변동 반영 콜백
   */
  const handlePlanChange = (updatedPlanItems: BudgetPlanItem[]) => {
    logFunctionCall('BudgetManagementView.handlePlanChange', { selectedYear });

    const updatedYearlyBudget: YearlyBudget = {
      ...yearlyBudget,
      plan: {
        items: updatedPlanItems,
        updatedAt: new Date().toISOString(),
        updatedByAccountId: currentUser?.id || '',
      },
    };

    const updatedMgmt = {
      schemaVersion: 1,
      years: {
        ...(currentBudgetMgmt.years || {}),
        [selectedYear]: updatedYearlyBudget,
      },
    };

    onChange({
      ...status,
      budgetManagement: updatedMgmt,
    });
  };

  /**
   * 예산실적 변동 반영 콜백
   */
  const handleActualChange = (updatedActualItems: BudgetActualItem[]) => {
    logFunctionCall('BudgetManagementView.handleActualChange', { selectedYear });

    const updatedYearlyBudget: YearlyBudget = {
      ...yearlyBudget,
      actual: {
        items: updatedActualItems,
        updatedAt: new Date().toISOString(),
        updatedByAccountId: currentUser?.id || '',
      },
    };

    const updatedMgmt = {
      schemaVersion: 1,
      years: {
        ...(currentBudgetMgmt.years || {}),
        [selectedYear]: updatedYearlyBudget,
      },
    };

    onChange({
      ...status,
      budgetManagement: updatedMgmt,
    });
  };

  /**
   * 최고관리자 전사 양식 다운로드 (계획)
   */
  const handleDownloadSuperAdminPlanTemplate = () => {
    logFunctionCall('BudgetManagementView.handleDownloadSuperAdminPlanTemplate', { selectedYear });
    const csvContent = generateSuperAdminPlanTemplateCSV(selectedYear, WORKPLACES);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${selectedYear}년_전사업장_예산계획수립_업로드양식.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setIsDropdownOpen(false);
  };

  /**
   * 최고관리자 전사 양식 다운로드 (실적)
   */
  const handleDownloadSuperAdminActualTemplate = () => {
    logFunctionCall('BudgetManagementView.handleDownloadSuperAdminActualTemplate', { selectedYear });
    const csvContent = generateSuperAdminActualTemplateCSV(selectedYear, WORKPLACES);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${selectedYear}년_전사업장_예산실적관리_업로드양식.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setIsDropdownOpen(false);
  };

  /**
   * 최고관리자 전사 통합 계획 CSV 다운로드
   */
  const handleSuperAdminDownloadCombinedPlan = () => {
    logFunctionCall('BudgetManagementView.handleSuperAdminDownloadCombinedPlan', { selectedYear });
    const statusMap = getLatestStatusMap();
    const csvContent = exportSuperAdminCombinedPlanCSV(statusMap, selectedYear, WORKPLACES);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${getCompanyFileLabel()}_전사업장_${selectedYear}년_예산계획수립_통합.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logEvent('SUPER_ADMIN_DOWNLOAD', `Downloaded all-workplace plan CSV for year ${selectedYear}`);
    setIsDropdownOpen(false);
  };

  /**
   * 최고관리자 전사 통합 실적 CSV 다운로드
   */
  const handleSuperAdminDownloadCombinedActual = () => {
    logFunctionCall('BudgetManagementView.handleSuperAdminDownloadCombinedActual', { selectedYear });
    const statusMap = getLatestStatusMap();
    const csvContent = exportSuperAdminCombinedActualCSV(statusMap, selectedYear, WORKPLACES);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${getCompanyFileLabel()}_전사업장_${selectedYear}년_예산실적관리_통합.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logEvent('SUPER_ADMIN_DOWNLOAD', `Downloaded all-workplace actual CSV for year ${selectedYear}`);
    setIsDropdownOpen(false);
  };

  return (
    <div className="space-y-4">
      {/* 8. 예산관리 서브 탭 셀렉터 */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSubTab('plan')}
            className={`px-4 py-2 text-xs font-black rounded-xl transition cursor-pointer flex items-center gap-1.5 ${
              activeSubTab === 'plan'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            8-1. 예산계획수립
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('actual')}
            className={`px-4 py-2 text-xs font-black rounded-xl transition cursor-pointer flex items-center gap-1.5 ${
              activeSubTab === 'actual'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            8-2. 예산실적관리
          </button>
        </div>

        {/* 최고관리자 전사 CSV 관리 드롭다운 메뉴 */}
        {isSuperAdmin && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsDropdownOpen(!isDropdownOpen)}
              className="px-3.5 py-2 text-xs font-black bg-gray-900 text-white hover:bg-gray-800 rounded-xl shadow-xs transition flex items-center gap-2 cursor-pointer"
            >
              <Building2 className="w-3.5 h-3.5 text-blue-400" />
              <span>전사 CSV 일괄관리 (29개소)</span>
              <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
            </button>

            {isDropdownOpen && (
              <div 
                className="absolute right-0 mt-2 w-72 bg-white rounded-xl shadow-2xl border border-gray-200 p-2 z-40 divide-y divide-gray-100 text-xs"
                onMouseLeave={() => setIsDropdownOpen(false)}
              >
                {/* 1. 예산 계획 섹션 */}
                <div className="py-1 space-y-1">
                  <div className="px-2 py-1 text-[11px] font-bold text-indigo-600 flex items-center gap-1">
                    <Layers className="w-3 h-3" />
                    <span>전사 예산계획 일괄 기능</span>
                  </div>
                  <button
                    onClick={handleDownloadSuperAdminPlanTemplate}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded-lg font-medium text-gray-700 flex items-center justify-between"
                  >
                    <span>1. 전사 계획 CSV 양식</span>
                    <Download className="w-3.5 h-3.5 text-gray-400" />
                  </button>
                  <button
                    onClick={() => handleOpenBatchModal('PLAN')}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-blue-50 text-blue-700 font-bold rounded-lg flex items-center justify-between"
                  >
                    <span>2. 전사 계획 CSV 일괄 업로드</span>
                    <Upload className="w-3.5 h-3.5 text-blue-600" />
                  </button>
                  <button
                    onClick={handleSuperAdminDownloadCombinedPlan}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded-lg font-medium text-gray-700 flex items-center justify-between"
                  >
                    <span>3. 전사 통합계획 CSV</span>
                    <Download className="w-3.5 h-3.5 text-gray-400" />
                  </button>
                </div>

                {/* 2. 예산 실적 섹션 */}
                <div className="pt-2 py-1 space-y-1">
                  <div className="px-2 py-1 text-[11px] font-bold text-emerald-600 flex items-center gap-1">
                    <FileSpreadsheet className="w-3 h-3" />
                    <span>전사 예산실적 일괄 기능</span>
                  </div>
                  <button
                    onClick={handleDownloadSuperAdminActualTemplate}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded-lg font-medium text-gray-700 flex items-center justify-between"
                  >
                    <span>4. 전사 실적 CSV 양식</span>
                    <Download className="w-3.5 h-3.5 text-gray-400" />
                  </button>
                  <button
                    onClick={() => handleOpenBatchModal('ACTUAL')}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-emerald-50 text-emerald-700 font-bold rounded-lg flex items-center justify-between"
                  >
                    <span>5. 전사 실적 CSV 일괄 업로드</span>
                    <Upload className="w-3.5 h-3.5 text-emerald-600" />
                  </button>
                  <button
                    onClick={handleSuperAdminDownloadCombinedActual}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded-lg font-medium text-gray-700 flex items-center justify-between"
                  >
                    <span>6. 전사 통합실적 CSV</span>
                    <Download className="w-3.5 h-3.5 text-gray-400" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 선택된 하위 탭 컴포넌트 마운트 */}
      {activeSubTab === 'plan' ? (
        <BudgetPlanTab
          selectedYear={selectedYear}
          onYearChange={setSelectedYear}
          yearlyBudget={yearlyBudget}
          onPlanChange={handlePlanChange}
          readOnly={readOnly}
          workplaceName={currentWorkplace.name}
          workplaceId={selectedWpId}
          isSuperAdmin={isSuperAdmin}
          onSave={onSave}
        />
      ) : (
        <BudgetActualTab
          selectedYear={selectedYear}
          onYearChange={setSelectedYear}
          yearlyBudget={yearlyBudget}
          onActualChange={handleActualChange}
          readOnly={readOnly}
          workplaceName={currentWorkplace.name}
          workplaceId={selectedWpId}
          isSuperAdmin={isSuperAdmin}
          onSave={onSave}
        />
      )}

      {/* 최고관리자 전사 CSV 일괄 업로드 모달 */}
      <ErrorBoundary>
        <SuperAdminBudgetBatchUploadModal
          isOpen={isBatchModalOpen}
          onClose={() => setIsBatchModalOpen(false)}
          type={batchModalType}
          selectedYear={selectedYear}
          currentUser={currentUser}
          statusMap={getLatestStatusMap()}
          onSuccess={handleBatchUploadSuccess}
        />
      </ErrorBoundary>
    </div>
  );
}
