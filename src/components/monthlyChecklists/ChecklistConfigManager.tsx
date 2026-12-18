/**
 * @file ChecklistConfigManager.tsx
 * @description 월별 점검표(소화기, 난방설비, 휴게시설)의 사업장별 설비/자산 및 점검항목을 관리하는 통합 [점검표 구성 관리] 모달 컴포넌트입니다.
 *              설비/자산 추가·수정·복제·소프트삭제(사용중지)·순서변경, 소화기 수량(정수) 입력/검증,
 *              점검항목 및 평가기준 추가·수정·복제·소프트삭제·순서변경, 적용시점 선택 및 스냅샷 호환을 지원합니다.
 */

import React, { useState, useEffect } from 'react';
import { 
  Building2, 
  CheckSquare, 
  Plus, 
  Trash2, 
  Edit2, 
  Copy, 
  ArrowUp, 
  ArrowDown, 
  Search, 
  Save, 
  X, 
  AlertTriangle, 
  RotateCcw,
  Shield,
  Flame,
  Coffee,
  CheckCircle2,
  Info
} from 'lucide-react';
import { 
  WorkplaceChecklistConfig, 
  MonthlyChecklistTemplate, 
  WorkplaceAssetItem, 
  ChecklistCriterion,
  MonthlyChecklistAnnualRecord,
  MonthlyInspectionData
} from '../../types/monthlyChecklist';
import { 
  normalizeConfigText, 
  normalizeSearchText, 
  normalizeWorkplaceAssetItem, 
  normalizeChecklistCriterion 
} from '../../services/monthlyChecklistService';
import { logFunctionCall, logEvent } from '../../utils/logger';

interface ChecklistConfigManagerProps {
  config: WorkplaceChecklistConfig;
  template: MonthlyChecklistTemplate;
  annualRecord: MonthlyChecklistAnnualRecord | null;
  onSaveConfig: (updatedConfig: WorkplaceChecklistConfig) => Promise<void>;
  onClose: () => void;
}

/**
 * @function ChecklistConfigManager
 * @description 점검표 구성 관리 통합 모달 컴포넌트입니다.
 *              데이터에 누락된 자산명/위치/점검문구가 있어도 예외 없이 안전하게 정규화하여 렌더링합니다.
 */
export const ChecklistConfigManager: React.FC<ChecklistConfigManagerProps> = ({
  config,
  template,
  annualRecord,
  onSaveConfig,
  onClose,
}) => {
  logFunctionCall('ChecklistConfigManager', { configId: config.id, templateTypeCode: template.typeCode });

  const isFireExtinguisher = template.typeCode === 'FIRE_EXTINGUISHER';
  const isHeatingEquipment = template.typeCode === 'HEATING_EQUIPMENT';
  const isRestFacility = template.typeCode === 'REST_FACILITY';

  // 탭 상태: 'assets' (설비·자산 관리) | 'criteria' (점검항목 관리)
  const [activeTab, setActiveTab] = useState<'assets' | 'criteria'>('assets');

  // 로컬 편집 상태
  const [assets, setAssets] = useState<WorkplaceAssetItem[]>([]);
  const [criteria, setCriteria] = useState<ChecklistCriterion[]>([]);
  const [configVersion, setConfigVersion] = useState<number>(config.configVersion || 1);

  // 적용 시점 선택: 'current' (현재 작성 중 월부터) | 'next_month' (다음 미작성 월부터)
  const [applyTiming, setApplyTiming] = useState<'current' | 'next_month'>('current');

  // 검색어 및 필터
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [showInactive, setShowInactive] = useState<boolean>(false);

  // 미저장 플래그
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  // -------------------------------------------------------------
  // A. 자산(설비) 편집 폼 상태
  // -------------------------------------------------------------
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [assetForm, setAssetForm] = useState<{
    assetName: string;
    location: string;
    quantity: number | string;
    managementNo: string;
    categoryOrType: string;
    remarks: string;
  }>({
    assetName: '',
    location: '',
    quantity: 1,
    managementNo: '',
    categoryOrType: '',
    remarks: '',
  });

  // -------------------------------------------------------------
  // B. 점검항목 편집 폼 상태
  // -------------------------------------------------------------
  const [editingCriterionId, setEditingCriterionId] = useState<string | null>(null);
  const [criterionForm, setCriterionForm] = useState<{
    criterionText: string;
    guidance: string;
    required: boolean;
  }>({
    criterionText: '',
    guidance: '',
    required: true,
  });

  // 사용중지 사유 입력 모달 상태
  const [archivingTarget, setArchivingTarget] = useState<{
    type: 'asset' | 'criterion';
    id: string;
    title: string;
  } | null>(null);
  const [archiveReason, setArchiveReason] = useState<string>('');

  // 초기화 및 정규화
  useEffect(() => {
    // 1. 자산 안전 정규화 초기화
    const rawAssetsList = Array.isArray(config.assets) ? config.assets : [];
    const initialAssets = rawAssetsList
      .filter(Boolean)
      .map((rawA, idx) => normalizeWorkplaceAssetItem(rawA, idx, isFireExtinguisher));

    setAssets(initialAssets);

    // 2. 점검기준 안전 정규화 초기화 (사업장 맞춤 기준이 없으면 템플릿 commonCriteria)
    const sourceCriteria = (Array.isArray(config.customCriteria) && config.customCriteria.length > 0)
      ? config.customCriteria
      : (Array.isArray(template.commonCriteria) ? template.commonCriteria : []);

    const initialCriteria = sourceCriteria
      .filter(Boolean)
      .map((rawC, idx) => normalizeChecklistCriterion(rawC, idx));

    setCriteria(initialCriteria);

    // 3. 개발 진단 로그 (누락 데이터가 있을 경우 콘솔 기록)
    if (process.env.NODE_ENV !== 'production') {
      const missingAssetNameIndexes = initialAssets
        .map((a, i) => (!a.assetName ? i + 1 : -1))
        .filter((i) => i > 0);
      const missingLocationIndexes = initialAssets
        .map((a, i) => (!a.location ? i + 1 : -1))
        .filter((i) => i > 0);
      const missingCriterionIndexes = initialCriteria
        .map((c, i) => (!c.criterionText ? i + 1 : -1))
        .filter((i) => i > 0);

      if (
        missingAssetNameIndexes.length > 0 ||
        missingLocationIndexes.length > 0 ||
        missingCriterionIndexes.length > 0
      ) {
        console.warn('[MONTHLY_CHECKLIST_CONFIG_INVALID]', {
          configId: config.id,
          templateId: template.id,
          workplaceId: config.workplaceId,
          missingAssetNameIndexes,
          missingLocationIndexes,
          missingCriterionIndexes,
        });
      }
    }
  }, [config, template, isFireExtinguisher]);

  // -------------------------------------------------------------
  // [1] 자산 CRUD 및 순서 변경 함수들
  // -------------------------------------------------------------

  const handleStartEditAsset = (asset: WorkplaceAssetItem) => {
    logFunctionCall('ChecklistConfigManager.handleStartEditAsset', { assetId: asset.id });
    setEditingAssetId(asset.id);
    setAssetForm({
      assetName: normalizeConfigText(asset.assetName),
      location: normalizeConfigText(asset.location),
      quantity: Number.isInteger(asset.quantity) && (asset.quantity as number) > 0 ? asset.quantity! : 1,
      managementNo: normalizeConfigText(asset.managementNo),
      categoryOrType: normalizeConfigText(asset.categoryOrType),
      remarks: normalizeConfigText(asset.remarks),
    });
  };

  const handleCancelAssetForm = () => {
    setEditingAssetId(null);
    setAssetForm({
      assetName: '',
      location: '',
      quantity: 1,
      managementNo: '',
      categoryOrType: '',
      remarks: '',
    });
  };

  const handleSaveAsset = () => {
    logFunctionCall('ChecklistConfigManager.handleSaveAsset', { editingAssetId });

    const trimmedName = normalizeConfigText(assetForm.assetName);
    const trimmedLocation = normalizeConfigText(assetForm.location);

    if (!trimmedName) {
      alert('설비/자산명을 입력해 주세요.');
      return;
    }
    if (!trimmedLocation) {
      alert('위치를 입력해 주세요.');
      return;
    }

    let parsedQuantity: number = 1;
    if (isFireExtinguisher) {
      const qNum = Number(assetForm.quantity);
      if (isNaN(qNum) || !Number.isInteger(qNum) || qNum < 1) {
        alert('수량은 1 이상의 정수로 입력해 주세요.');
        return;
      }
      parsedQuantity = qNum;
    }

    // 중복 체크
    const isDuplicate = assets.some(
      (a) =>
        a.id !== editingAssetId &&
        a.isActive &&
        normalizeConfigText(a.assetName) === trimmedName &&
        normalizeConfigText(a.location) === trimmedLocation &&
        (isFireExtinguisher ? a.quantity === parsedQuantity : true)
    );

    if (isDuplicate) {
      if (!confirm('동일한 이름, 위치, 수량을 가진 설비/자산이 이미 존재합니다. 그래도 등록하시겠습니까?')) {
        return;
      }
    }

    if (editingAssetId) {
      // 수정
      setAssets((prev) =>
        prev.map((a) =>
          a.id === editingAssetId
            ? {
                ...a,
                assetName: trimmedName,
                location: trimmedLocation,
                quantity: isFireExtinguisher ? parsedQuantity : a.quantity,
                fuelOrQuantity: isFireExtinguisher ? `${parsedQuantity}대` : a.fuelOrQuantity,
                managementNo: normalizeConfigText(assetForm.managementNo),
                categoryOrType: normalizeConfigText(assetForm.categoryOrType),
                remarks: normalizeConfigText(assetForm.remarks),
              }
            : a
        )
      );
    } else {
      // 신규 추가
      const newAsset: WorkplaceAssetItem = {
        id: `asset_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        order: assets.length + 1,
        assetName: trimmedName,
        location: trimmedLocation,
        quantity: isFireExtinguisher ? parsedQuantity : undefined,
        fuelOrQuantity: isFireExtinguisher ? `${parsedQuantity}대` : '',
        managementNo: normalizeConfigText(assetForm.managementNo),
        categoryOrType: normalizeConfigText(assetForm.categoryOrType),
        remarks: normalizeConfigText(assetForm.remarks),
        isActive: true,
      };
      setAssets((prev) => [...prev, newAsset]);
    }

    setIsDirty(true);
    handleCancelAssetForm();
  };

  const handleDuplicateAsset = (asset: WorkplaceAssetItem) => {
    logFunctionCall('ChecklistConfigManager.handleDuplicateAsset', { assetId: asset.id });
    const newAsset: WorkplaceAssetItem = {
      ...asset,
      id: `asset_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      order: assets.length + 1,
      assetName: `${normalizeConfigText(asset.assetName)} (복사본)`,
      isActive: true,
    };
    setAssets((prev) => [...prev, newAsset]);
    setIsDirty(true);
  };

  const handleMoveAssetOrder = (index: number, direction: 'up' | 'down') => {
    logFunctionCall('ChecklistConfigManager.handleMoveAssetOrder', { index, direction });
    const newIndex = direction === 'up' ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= assets.length) return;

    const updated = [...assets];
    const temp = updated[index];
    updated[index] = updated[newIndex];
    updated[newIndex] = temp;

    // 순번 재부여
    const reordered = updated.map((item, i) => ({ ...item, order: i + 1 }));
    setAssets(reordered);
    setIsDirty(true);
  };

  // 자산 삭제 or 사용중지 판단
  const handleRequestDeleteAsset = (asset: WorkplaceAssetItem) => {
    logFunctionCall('ChecklistConfigManager.handleRequestDeleteAsset', { assetId: asset.id });

    // 연간대장 기록에서 해당 자산 ID가 단 한 번이라도 사용되었는지 확인
    let isUsedInRecords = false;
    if (annualRecord?.monthlyData) {
      Object.values(annualRecord.monthlyData).forEach((m: MonthlyInspectionData) => {
        if (m && m.results) {
          Object.keys(m.results).forEach((k) => {
            if (k.startsWith(`${asset.id}_`)) {
              isUsedInRecords = true;
            }
          });
        }
      });
    }

    if (!isUsedInRecords) {
      // 물리 삭제 가능
      if (confirm(`'${asset.assetName}' 설비/자산은 과거 점검기록이 없으므로 영구 삭제됩니다. 진행하시겠습니까?`)) {
        setAssets((prev) => prev.filter((a) => a.id !== asset.id));
        setIsDirty(true);
      }
    } else {
      // 기록 존재 -> 사용중지 처리
      setArchivingTarget({
        type: 'asset',
        id: asset.id,
        title: `${asset.assetName} (${asset.location})`,
      });
      setArchiveReason('해당 위치 설비/소화기 철거 및 변경');
    }
  };

  // -------------------------------------------------------------
  // [2] 점검항목 CRUD 및 순서 변경 함수들
  // -------------------------------------------------------------

  const handleStartEditCriterion = (crit: ChecklistCriterion) => {
    logFunctionCall('ChecklistConfigManager.handleStartEditCriterion', { critId: crit.id });
    setEditingCriterionId(crit.id);
    setCriterionForm({
      criterionText: normalizeConfigText(crit.criterionText),
      guidance: normalizeConfigText(crit.guidance),
      required: crit.required !== false,
    });
  };

  const handleCancelCriterionForm = () => {
    setEditingCriterionId(null);
    setCriterionForm({
      criterionText: '',
      guidance: '',
      required: true,
    });
  };

  const handleSaveCriterion = () => {
    logFunctionCall('ChecklistConfigManager.handleSaveCriterion', { editingCriterionId });

    const trimmedText = normalizeConfigText(criterionForm.criterionText);

    if (!trimmedText) {
      alert('점검항목 및 평가기준을 입력해 주세요.');
      return;
    }

    const normCompareText = trimmedText.replace(/\s+/g, '').toLocaleLowerCase('ko-KR');

    // 유사 문항 경고
    const isDuplicate = criteria.some(
      (c) =>
        c.id !== editingCriterionId &&
        c.isActive !== false &&
        normalizeConfigText(c.criterionText).replace(/\s+/g, '').toLocaleLowerCase('ko-KR') === normCompareText
    );

    if (isDuplicate) {
      if (!confirm('동일하거나 매우 유사한 점검항목이 이미 존재합니다. 그래도 등록하시겠습니까?')) {
        return;
      }
    }

    if (editingCriterionId) {
      setCriteria((prev) =>
        prev.map((c) =>
          c.id === editingCriterionId
            ? {
                ...c,
                criterionText: trimmedText,
                guidance: normalizeConfigText(criterionForm.guidance),
                required: criterionForm.required,
              }
            : c
        )
      );
    } else {
      const newCrit: ChecklistCriterion = {
        id: `crit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        order: criteria.length + 1,
        criterionText: trimmedText,
        guidance: normalizeConfigText(criterionForm.guidance),
        required: criterionForm.required,
        isActive: true,
      };
      setCriteria((prev) => [...prev, newCrit]);
    }

    setIsDirty(true);
    handleCancelCriterionForm();
  };

  const handleDuplicateCriterion = (crit: ChecklistCriterion) => {
    logFunctionCall('ChecklistConfigManager.handleDuplicateCriterion', { critId: crit.id });
    const newCrit: ChecklistCriterion = {
      ...crit,
      id: `crit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      order: criteria.length + 1,
      criterionText: `${normalizeConfigText(crit.criterionText)} (복사본)`,
      isActive: true,
    };
    setCriteria((prev) => [...prev, newCrit]);
    setIsDirty(true);
  };

  const handleMoveCriterionOrder = (index: number, direction: 'up' | 'down') => {
    logFunctionCall('ChecklistConfigManager.handleMoveCriterionOrder', { index, direction });
    const newIndex = direction === 'up' ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= criteria.length) return;

    const updated = [...criteria];
    const temp = updated[index];
    updated[index] = updated[newIndex];
    updated[newIndex] = temp;

    const reordered = updated.map((item, i) => ({ ...item, order: i + 1 }));
    setCriteria(reordered);
    setIsDirty(true);
  };

  const handleRequestDeleteCriterion = (crit: ChecklistCriterion) => {
    logFunctionCall('ChecklistConfigManager.handleRequestDeleteCriterion', { critId: crit.id });

    let isUsedInRecords = false;
    if (annualRecord?.monthlyData) {
      Object.values(annualRecord.monthlyData).forEach((m: MonthlyInspectionData) => {
        if (m && m.results) {
          Object.keys(m.results).forEach((k) => {
            if (k.endsWith(`_${crit.id}`)) {
              isUsedInRecords = true;
            }
          });
        }
      });
    }

    if (!isUsedInRecords) {
      if (confirm(`'${crit.criterionText}' 점검항목은 작성된 점검기록이 없으므로 영구 삭제됩니다. 진행하시겠습니까?`)) {
        setCriteria((prev) => prev.filter((c) => c.id !== crit.id));
        setIsDirty(true);
      }
    } else {
      setArchivingTarget({
        type: 'criterion',
        id: crit.id,
        title: crit.criterionText,
      });
      setArchiveReason('법정 기준 개정 및 사용 중단');
    }
  };

  // 사용중지 최종 확정
  const handleConfirmArchive = () => {
    if (!archivingTarget) return;

    if (archivingTarget.type === 'asset') {
      setAssets((prev) =>
        prev.map((a) =>
          a.id === archivingTarget.id
            ? {
                ...a,
                isActive: false,
                archivedAt: new Date().toISOString(),
                archivedReason: archiveReason.trim() || '사용 중단',
              }
            : a
        )
      );
    } else {
      setCriteria((prev) =>
        prev.map((c) =>
          c.id === archivingTarget.id
            ? {
                ...c,
                isActive: false,
                archivedAt: new Date().toISOString(),
                archivedReason: archiveReason.trim() || '사용 중단',
              }
            : c
        )
      );
    }

    setIsDirty(true);
    setArchivingTarget(null);
    setArchiveReason('');
  };

  // 사용중지 항목 복원
  const handleRestoreItem = (type: 'asset' | 'criterion', id: string) => {
    logFunctionCall('ChecklistConfigManager.handleRestoreItem', { type, id });
    if (type === 'asset') {
      setAssets((prev) => prev.map((a) => (a.id === id ? { ...a, isActive: true, archivedAt: undefined, archivedReason: undefined } : a)));
    } else {
      setCriteria((prev) => prev.map((c) => (c.id === id ? { ...c, isActive: true, archivedAt: undefined, archivedReason: undefined } : c)));
    }
    setIsDirty(true);
  };

  // -------------------------------------------------------------
  // [3] 최종 구성 저장
  // -------------------------------------------------------------
  const handleSaveAll = async () => {
    logFunctionCall('ChecklistConfigManager.handleSaveAll');

    // 1. 활성 자산 / 점검항목 개수 체크
    const activeAssets = assets.filter((a) => a && a.isActive !== false);
    if (activeAssets.length === 0) {
      alert('최소 1개 이상의 활성화된 설비/자산 항목이 존재해야 합니다.');
      return;
    }

    const activeCriteria = criteria.filter((c) => c && c.isActive !== false);
    if (activeCriteria.length === 0) {
      alert('최소 1개 이상의 활성화된 점검항목이 존재해야 합니다.');
      return;
    }

    // 2. 자산 필수값 검증 (자산명, 위치, 소화기 수량)
    const invalidAssetErrors: string[] = [];
    activeAssets.forEach((a, i) => {
      const name = normalizeConfigText(a.assetName);
      const loc = normalizeConfigText(a.location);
      if (!name) {
        invalidAssetErrors.push(`${i + 1}번 항목: 설비/자산명 미입력`);
      }
      if (!loc) {
        invalidAssetErrors.push(`${i + 1}번 항목: 설치위치 미입력`);
      }
      if (isFireExtinguisher) {
        const qNum = Number(a.quantity);
        if (isNaN(qNum) || !Number.isInteger(qNum) || qNum < 1) {
          invalidAssetErrors.push(`${i + 1}번 소화기: 수량(1개 이상 정수) 미입력 또는 오류`);
        }
      }
    });

    if (invalidAssetErrors.length > 0) {
      setActiveTab('assets');
      alert(`점검표 구성을 저장할 수 없습니다.\n\n[설비·자산 수정 필요 항목]:\n- ${invalidAssetErrors.join('\n- ')}`);
      return;
    }

    // 3. 점검항목 필수값 검증 (점검문구)
    const invalidCriteriaErrors: string[] = [];
    activeCriteria.forEach((c, i) => {
      const text = normalizeConfigText(c.criterionText);
      if (!text) {
        invalidCriteriaErrors.push(`점검항목 ${i + 1}번: 평가기준 문구 미입력`);
      }
    });

    if (invalidCriteriaErrors.length > 0) {
      setActiveTab('criteria');
      alert(`점검표 구성을 저장할 수 없습니다.\n\n[점검항목 수정 필요 항목]:\n- ${invalidCriteriaErrors.join('\n- ')}`);
      return;
    }

    setSaving(true);
    try {
      const nextVersion = configVersion + 1;
      const updatedConfig: WorkplaceChecklistConfig = {
        ...config,
        assets,
        customCriteria: criteria,
        configVersion: nextVersion,
        updatedAt: new Date().toISOString(),
      };

      await onSaveConfig(updatedConfig);
      setConfigVersion(nextVersion);
      setIsDirty(false);

      alert(`점검표 구성이 성공적으로 저장되었습니다.\n(설정 버전: v${nextVersion}, 적용 시점: ${applyTiming === 'current' ? '현재 작성 월부터' : '다음 미작성 월부터'})`);
      logEvent('CONFIG', `Saved checklist config v${nextVersion} for ${config.workplaceName}`);
      onClose();
    } catch (e: any) {
      alert(`저장 중 오류 발생: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCloseCheck = () => {
    if (isDirty) {
      if (confirm('저장되지 않은 점검표 구성 변경사항이 있습니다. 변경사항을 취소하고 닫으시겠습니까?')) {
        onClose();
      }
    } else {
      onClose();
    }
  };

  // 안전 검색어
  const normalizedSearch = normalizeSearchText(searchTerm);

  // 필터링된 자산 목록
  const filteredAssets = assets.filter((a) => {
    if (!a) return false;
    const matchesSearch =
      normalizedSearch.length === 0 ||
      normalizeSearchText(a.assetName).includes(normalizedSearch) ||
      normalizeSearchText(a.location).includes(normalizedSearch) ||
      normalizeSearchText(a.managementNo).includes(normalizedSearch) ||
      normalizeSearchText(a.categoryOrType).includes(normalizedSearch) ||
      normalizeSearchText(a.remarks).includes(normalizedSearch);
    const matchesActive = showInactive ? true : a.isActive !== false;
    return matchesSearch && matchesActive;
  });

  // 필터링된 점검기준 목록
  const filteredCriteria = criteria.filter((c) => {
    if (!c) return false;
    const matchesSearch =
      normalizedSearch.length === 0 ||
      normalizeSearchText(c.criterionText).includes(normalizedSearch) ||
      normalizeSearchText(c.guidance).includes(normalizedSearch);
    const matchesActive = showInactive ? true : c.isActive !== false;
    return matchesSearch && matchesActive;
  });

  // 탭 타이틀 명칭
  const assetTabLabel = isFireExtinguisher
    ? '소화기 관리'
    : isHeatingEquipment
    ? '난방설비 관리'
    : isRestFacility
    ? '휴게시설 관리'
    : '설비·자산 관리';

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
        
        {/* 모달 상단 헤더 */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-600 rounded-xl shadow-md">
              <CheckSquare className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-extrabold text-lg text-white">{config.workplaceName} — 점검표 구성 관리</h3>
                <span className="px-2 py-0.5 bg-blue-500/30 text-blue-200 text-[11px] font-bold rounded border border-blue-400/40">
                  v{configVersion}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                {template.title}의 사업장 맞춤 관리대상 설비, 수량, 비치위치 및 점검항목을 설정합니다.
              </p>
            </div>
          </div>
          <button
            onClick={handleCloseCheck}
            className="p-1.5 hover:bg-slate-800 rounded-xl text-slate-400 hover:text-white transition"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* 메인 탭 선택 및 필터 툴바 */}
        <div className="px-6 py-3 bg-slate-100/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1.5 bg-slate-200/80 p-1 rounded-xl">
            <button
              onClick={() => setActiveTab('assets')}
              className={`px-4 py-2 rounded-lg font-extrabold text-xs transition flex items-center gap-2 ${
                activeTab === 'assets'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Building2 className="w-4 h-4 text-blue-600" />
              1. {assetTabLabel} ({assets.filter((a) => a.isActive !== false).length})
            </button>
            <button
              onClick={() => setActiveTab('criteria')}
              className={`px-4 py-2 rounded-lg font-extrabold text-xs transition flex items-center gap-2 ${
                activeTab === 'criteria'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CheckSquare className="w-4 h-4 text-amber-600" />
              2. 점검항목 관리 ({criteria.filter((c) => c.isActive !== false).length})
            </button>
          </div>

          {/* 검색 및 필터 옵션 */}
          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                placeholder="명칭 / 위치 검색..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white w-40 sm:w-48 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              사용중지 포함
            </label>
          </div>
        </div>

        {/* ----------------------------------------------------------------- */}
        {/* 모달 바디 스크롤 영역 */}
        {/* ----------------------------------------------------------------- */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          
          {/* TAB 1: 설비·자산 관리 (소화기 / 난방설비 / 휴게시설) */}
          {activeTab === 'assets' && (
            <div className="space-y-6">
              
              {/* 자산 입력/수정 카트 폼 */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h4 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                    {editingAssetId ? <Edit2 className="w-4 h-4 text-amber-600" /> : <Plus className="w-4 h-4 text-blue-600" />}
                    {editingAssetId ? '설비/자산 항목 수정' : `신규 ${assetTabLabel} 추가`}
                  </h4>
                  {editingAssetId && (
                    <button
                      onClick={handleCancelAssetForm}
                      className="text-xs text-slate-500 hover:text-slate-800 underline"
                    >
                      수정 취소
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      설비/자산명 <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={assetForm.assetName}
                      onChange={(e) => setAssetForm({ ...assetForm, assetName: e.target.value })}
                      placeholder={isFireExtinguisher ? '예: 분말소화기 3.3kg' : '예: 근로자 휴게실 / 전기히터'}
                      className="w-full text-xs font-semibold border border-slate-300 rounded-xl p-2.5 bg-white focus:ring-2 focus:ring-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      설치구역/위치 <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={assetForm.location}
                      onChange={(e) => setAssetForm({ ...assetForm, location: e.target.value })}
                      placeholder="예: 사무동 출입구 / 정비실"
                      className="w-full text-xs font-semibold border border-slate-300 rounded-xl p-2.5 bg-white focus:ring-2 focus:ring-blue-500"
                    />
                  </div>

                  {/* 소화기 전용 수량 입력란 (정수 1 이상) */}
                  {isFireExtinguisher && (
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        비치 수량(대) <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={assetForm.quantity}
                        onChange={(e) => setAssetForm({ ...assetForm, quantity: e.target.value })}
                        placeholder="예: 2"
                        className="w-full text-xs font-extrabold text-blue-900 border border-slate-300 rounded-xl p-2.5 bg-white focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {isFireExtinguisher ? '용량/규격' : '종류/사양'}
                    </label>
                    <input
                      type="text"
                      value={assetForm.categoryOrType}
                      onChange={(e) => setAssetForm({ ...assetForm, categoryOrType: e.target.value })}
                      placeholder={isFireExtinguisher ? '예: ABC 축압식' : '예: 전기온풍기 / 1실'}
                      className="w-full text-xs border border-slate-300 rounded-xl p-2.5 bg-white"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-2">
                  <input
                    type="text"
                    value={assetForm.remarks}
                    onChange={(e) => setAssetForm({ ...assetForm, remarks: e.target.value })}
                    placeholder="비고 / 특기사항 메모 (선택)"
                    className="flex-1 text-xs border border-slate-300 rounded-xl p-2.5 bg-white"
                  />

                  <button
                    onClick={handleSaveAsset}
                    className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-xl transition flex items-center gap-1.5 shadow-sm shrink-0"
                  >
                    {editingAssetId ? <Save className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                    {editingAssetId ? '수정 적용' : '설비 추가'}
                  </button>
                </div>
              </div>

              {/* 자산 목록 테이블 */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-xs">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 border-b border-slate-200 font-extrabold">
                      <th className="py-2.5 px-3 text-center w-12">순번</th>
                      <th className="py-2.5 px-3 text-left">설비/자산명</th>
                      <th className="py-2.5 px-3 text-left">설치위치</th>
                      {isFireExtinguisher && <th className="py-2.5 px-3 text-center w-20">수량</th>}
                      <th className="py-2.5 px-3 text-center w-20">상태</th>
                      <th className="py-2.5 px-3 text-center w-28">순서 변경</th>
                      <th className="py-2.5 px-3 text-center w-32">관리</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredAssets.length === 0 ? (
                      <tr>
                        <td colSpan={isFireExtinguisher ? 7 : 6} className="py-8 text-center text-slate-400">
                          등록된 설비/자산 항목이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      filteredAssets.map((item, idx) => {
                        const isInactive = item.isActive === false;
                        const normName = normalizeConfigText(item.assetName);
                        const normLoc = normalizeConfigText(item.location);
                        const normCat = normalizeConfigText(item.categoryOrType);
                        const qtyDisplay = Number.isInteger(item.quantity) && (item.quantity as number) > 0 ? item.quantity : 1;
                        const hasAssetError = !normName || !normLoc;

                        return (
                          <tr
                            key={item.id}
                            className={`hover:bg-slate-50 transition ${isInactive ? 'bg-slate-100/80 text-slate-400' : ''}`}
                          >
                            <td className="py-2.5 px-3 text-center font-bold text-slate-500">{idx + 1}</td>
                            <td className="py-2.5 px-3 font-extrabold text-slate-900">
                              {normName ? (
                                <span>{normName}</span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-extrabold bg-rose-100 text-rose-800 border border-rose-200">
                                  설비/자산명 미입력 (수정 필요)
                                </span>
                              )}
                              {normCat && <span className="ml-1.5 text-[11px] font-normal text-slate-500">({normCat})</span>}
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-700">
                              {normLoc ? (
                                <span>{normLoc}</span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-extrabold bg-rose-100 text-rose-800 border border-rose-200">
                                  위치 미입력 (수정 필요)
                                </span>
                              )}
                            </td>

                            {isFireExtinguisher && (
                              <td className="py-2.5 px-3 text-center font-black text-blue-700">
                                {qtyDisplay}대
                              </td>
                            )}

                            <td className="py-2.5 px-3 text-center">
                              {isInactive ? (
                                <span className="px-2 py-0.5 bg-rose-100 text-rose-700 font-bold rounded-md text-[10px]">
                                  사용중지
                                </span>
                              ) : hasAssetError ? (
                                <span className="px-2 py-0.5 bg-amber-100 text-amber-800 font-bold rounded-md text-[10px] border border-amber-300">
                                  수정 필요
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 font-bold rounded-md text-[10px]">
                                  사용 중
                                </span>
                              )}
                            </td>

                            {/* 순서 변경 */}
                            <td className="py-2.5 px-3 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  onClick={() => handleMoveAssetOrder(idx, 'up')}
                                  disabled={idx === 0}
                                  className="p-1 hover:bg-slate-200 rounded disabled:opacity-30"
                                  title="위로"
                                >
                                  <ArrowUp className="w-3.5 h-3.5 text-slate-600" />
                                </button>
                                <button
                                  onClick={() => handleMoveAssetOrder(idx, 'down')}
                                  disabled={idx === filteredAssets.length - 1}
                                  className="p-1 hover:bg-slate-200 rounded disabled:opacity-30"
                                  title="아래로"
                                >
                                  <ArrowDown className="w-3.5 h-3.5 text-slate-600" />
                                </button>
                              </div>
                            </td>

                            {/* 액션 버튼들 */}
                            <td className="py-2.5 px-3 text-center">
                              <div className="flex items-center justify-center gap-1">
                                {!isInactive ? (
                                  <>
                                    <button
                                      onClick={() => handleStartEditAsset(item)}
                                      className="p-1.5 text-slate-600 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition"
                                      title="수정"
                                    >
                                      <Edit2 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() => handleDuplicateAsset(item)}
                                      className="p-1.5 text-slate-600 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition"
                                      title="복제"
                                    >
                                      <Copy className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() => handleRequestDeleteAsset(item)}
                                      className="p-1.5 text-slate-600 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                                      title="삭제/사용중지"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    onClick={() => handleRestoreItem('asset', item.id)}
                                    className="px-2 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-[11px] rounded-md transition flex items-center gap-1"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    복원
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: 점검항목 관리 (Checklist Criteria) */}
          {activeTab === 'criteria' && (
            <div className="space-y-6">
              
              {/* 점검항목 추가/수정 폼 */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h4 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                    {editingCriterionId ? <Edit2 className="w-4 h-4 text-amber-600" /> : <Plus className="w-4 h-4 text-amber-600" />}
                    {editingCriterionId ? '점검항목 수정' : '신규 점검항목 추가'}
                  </h4>
                  {editingCriterionId && (
                    <button
                      onClick={handleCancelCriterionForm}
                      className="text-xs text-slate-500 hover:text-slate-800 underline"
                    >
                      수정 취소
                    </button>
                  )}
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      점검항목 및 평가기준 문구 <span className="text-rose-500">*</span>
                    </label>
                    <textarea
                      rows={2}
                      value={criterionForm.criterionText}
                      onChange={(e) => setCriterionForm({ ...criterionForm, criterionText: e.target.value })}
                      placeholder="예: 소화기가 지정된 장소에 비치되어 있고 장애물에 의해 가려져 있지 아니한가?"
                      className="w-full text-xs font-semibold border border-slate-300 rounded-xl p-2.5 bg-white focus:ring-2 focus:ring-amber-500"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-bold text-slate-700 mb-1">세부 점검 지침 / 점검 방법 (선택)</label>
                      <input
                        type="text"
                        value={criterionForm.guidance}
                        onChange={(e) => setCriterionForm({ ...criterionForm, guidance: e.target.value })}
                        placeholder="예: 압력계 바늘 녹색 범위 확인, 외관 상태 수시 점검"
                        className="w-full text-xs border border-slate-300 rounded-xl p-2.5 bg-white"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-4 sm:pt-0">
                      <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={criterionForm.required}
                          onChange={(e) => setCriterionForm({ ...criterionForm, required: e.target.checked })}
                          className="rounded border-slate-300 text-amber-600 focus:ring-amber-500 w-4 h-4"
                        />
                        필수 점검 항목
                      </label>

                      <button
                        onClick={handleSaveCriterion}
                        className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-xs rounded-xl transition flex items-center gap-1.5 shadow-sm"
                      >
                        {editingCriterionId ? <Save className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                        {editingCriterionId ? '항목 수정' : '항목 추가'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* 점검항목 목록 테이블 */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-xs">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 border-b border-slate-200 font-extrabold">
                      <th className="py-2.5 px-3 text-center w-12">순번</th>
                      <th className="py-2.5 px-3 text-left">점검항목 및 평가기준 문구</th>
                      <th className="py-2.5 px-3 text-center w-20">필수</th>
                      <th className="py-2.5 px-3 text-center w-20">상태</th>
                      <th className="py-2.5 px-3 text-center w-28">순서 변경</th>
                      <th className="py-2.5 px-3 text-center w-32">관리</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredCriteria.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          등록된 점검항목이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      filteredCriteria.map((item, idx) => {
                        const isInactive = item.isActive === false;
                        const normText = normalizeConfigText(item.criterionText);
                        const normGuidance = normalizeConfigText(item.guidance);
                        const hasCriterionError = !normText;

                        return (
                          <tr
                            key={item.id}
                            className={`hover:bg-slate-50 transition ${isInactive ? 'bg-slate-100/80 text-slate-400' : ''}`}
                          >
                            <td className="py-2.5 px-3 text-center font-bold text-slate-500">{idx + 1}</td>
                            <td className="py-2.5 px-3">
                              {normText ? (
                                <p className="font-extrabold text-slate-900 leading-snug">{normText}</p>
                              ) : (
                                <p className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-extrabold bg-rose-100 text-rose-800 border border-rose-200">
                                  점검항목 문구 미입력 (수정 필요)
                                </p>
                              )}
                              {normGuidance && <p className="text-[11px] text-slate-500 mt-0.5">💡 {normGuidance}</p>}
                            </td>

                            <td className="py-2.5 px-3 text-center font-bold">
                              {item.required ? (
                                <span className="text-amber-600">필수</span>
                              ) : (
                                <span className="text-slate-400">선택</span>
                              )}
                            </td>

                            <td className="py-2.5 px-3 text-center">
                              {isInactive ? (
                                <span className="px-2 py-0.5 bg-rose-100 text-rose-700 font-bold rounded-md text-[10px]">
                                  사용중지
                                </span>
                              ) : hasCriterionError ? (
                                <span className="px-2 py-0.5 bg-amber-100 text-amber-800 font-bold rounded-md text-[10px] border border-amber-300">
                                  수정 필요
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 font-bold rounded-md text-[10px]">
                                  사용 중
                                </span>
                              )}
                            </td>

                            <td className="py-2.5 px-3 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  onClick={() => handleMoveCriterionOrder(idx, 'up')}
                                  disabled={idx === 0}
                                  className="p-1 hover:bg-slate-200 rounded disabled:opacity-30"
                                >
                                  <ArrowUp className="w-3.5 h-3.5 text-slate-600" />
                                </button>
                                <button
                                  onClick={() => handleMoveCriterionOrder(idx, 'down')}
                                  disabled={idx === filteredCriteria.length - 1}
                                  className="p-1 hover:bg-slate-200 rounded disabled:opacity-30"
                                >
                                  <ArrowDown className="w-3.5 h-3.5 text-slate-600" />
                                </button>
                              </div>
                            </td>

                            <td className="py-2.5 px-3 text-center">
                              <div className="flex items-center justify-center gap-1">
                                {!isInactive ? (
                                  <>
                                    <button
                                      onClick={() => handleStartEditCriterion(item)}
                                      className="p-1.5 text-slate-600 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition"
                                      title="수정"
                                    >
                                      <Edit2 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() => handleDuplicateCriterion(item)}
                                      className="p-1.5 text-slate-600 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition"
                                      title="복제"
                                    >
                                      <Copy className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() => handleRequestDeleteCriterion(item)}
                                      className="p-1.5 text-slate-600 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                                      title="삭제/사용중지"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    onClick={() => handleRestoreItem('criterion', item.id)}
                                    className="px-2 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-[11px] rounded-md transition flex items-center gap-1"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    복원
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 적용 시점 안내 박스 */}
          <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-950">
            <div className="flex items-start gap-2.5">
              <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-extrabold text-sm">구성 변경 적용 시점 설정</p>
                <p className="text-slate-600 mt-0.5">
                  이미 완료된 과거 월의 점검 기록에는 소급 변경되지 않으며, 지정한 월부터 새 구성이 적용됩니다.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 font-bold bg-white px-3 py-1.5 rounded-xl border border-blue-200">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="applyTiming"
                  value="current"
                  checked={applyTiming === 'current'}
                  onChange={() => setApplyTiming('current')}
                  className="text-blue-600 focus:ring-blue-500"
                />
                현재 작성 중 월부터
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="applyTiming"
                  value="next_month"
                  checked={applyTiming === 'next_month'}
                  onChange={() => setApplyTiming('next_month')}
                  className="text-blue-600 focus:ring-blue-500"
                />
                다음 달부터 적용
              </label>
            </div>
          </div>

        </div>

        {/* 모달 하단 푸터 버튼 바 */}
        <div className="px-6 py-4 bg-slate-100 border-t border-slate-200 flex items-center justify-between shrink-0">
          <div className="text-xs text-slate-500 font-medium">
            {isDirty && <span className="text-amber-600 font-bold">⚠️ 저장되지 않은 변경사항이 있습니다.</span>}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleCloseCheck}
              className="px-4 py-2.5 bg-white hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl border border-slate-300 transition"
            >
              취소 / 닫기
            </button>
            <button
              onClick={handleSaveAll}
              disabled={saving}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-xl shadow-md transition flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {saving ? '저장 중...' : '점검표 구성 최종 저장'}
            </button>
          </div>
        </div>

      </div>

      {/* ----------------------------------------------------------------- */}
      {/* 사용중지 사유 입력용 모달 */}
      {/* ----------------------------------------------------------------- */}
      {archivingTarget && (
        <div className="fixed inset-0 z-60 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3 text-amber-600">
              <AlertTriangle className="w-6 h-6" />
              <h4 className="font-extrabold text-base text-slate-900">사용중지(보관) 처리 안내</h4>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              <strong>[{archivingTarget.title}]</strong> 항목은 과거 작성된 점검기록 보존을 위하여
              <span className="text-rose-600 font-bold"> 영구 삭제 대신 사용중지</span> 처리됩니다.
              미래 월별 점검표에서만 제외됩니다.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">사용중지 사유 기재 <span className="text-rose-500">*</span></label>
              <input
                type="text"
                value={archiveReason}
                onChange={(e) => setArchiveReason(e.target.value)}
                placeholder="예: 소화기 철거 / 설비 교체 / 법령 개정"
                className="w-full text-xs border border-slate-300 rounded-xl p-2.5 bg-white focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setArchivingTarget(null)}
                className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl"
              >
                취소
              </button>
              <button
                onClick={handleConfirmArchive}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-xs rounded-xl shadow-sm"
              >
                사용중지 확정
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
