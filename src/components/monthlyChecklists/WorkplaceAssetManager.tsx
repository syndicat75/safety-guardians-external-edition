/**
 * @file WorkplaceAssetManager.tsx
 * @description 사업장별 맞춤 설비/자산(난방기구, 휴게시설, 소화기) 목록 관리, 추가/수정/소프트삭제 및 CSV 업로드/다운로드 모달 컴포넌트입니다.
 */

import React, { useState } from 'react';
import { 
  Plus, 
  Trash2, 
  Edit2, 
  FileSpreadsheet, 
  Download, 
  Upload, 
  CheckCircle2, 
  X, 
  Building2, 
  Save,
  RotateCcw
} from 'lucide-react';
import { WorkplaceAssetItem, WorkplaceChecklistConfig, MonthlyChecklistTemplate } from '../../types/monthlyChecklist';
import { generateAssetsCSV, parseAssetsCSV, downloadCSVFile } from '../../utils/monthlyChecklists/monthlyChecklistCSV';
import { logFunctionCall, logEvent } from '../../utils/logger';

interface WorkplaceAssetManagerProps {
  config: WorkplaceChecklistConfig;
  template: MonthlyChecklistTemplate;
  onSaveConfig: (updatedConfig: WorkplaceChecklistConfig) => Promise<void>;
  onClose: () => void;
}

/**
 * @function WorkplaceAssetManager
 * @description 사업장 설비 자산 관리 모달 컴포넌트입니다.
 */
export const WorkplaceAssetManager: React.FC<WorkplaceAssetManagerProps> = ({
  config,
  template,
  onSaveConfig,
  onClose,
}) => {
  logFunctionCall('WorkplaceAssetManager', { configId: config.id, templateId: template.id });

  const [assets, setAssets] = useState<WorkplaceAssetItem[]>(config.assets || []);
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 단일 항목 신규/수정 폼 입력 상태
  const [formData, setFormData] = useState<Partial<WorkplaceAssetItem>>({
    managementNo: '',
    assetName: '',
    location: '',
    categoryOrType: '',
    fuelOrQuantity: '',
    validityOrMfgDate: '',
    usageStatus: '사용',
    remarks: '',
  });

  const handleStartEdit = (asset: WorkplaceAssetItem) => {
    logFunctionCall('WorkplaceAssetManager.handleStartEdit', { assetId: asset.id });
    setEditingAssetId(asset.id);
    setFormData({ ...asset });
  };

  const handleCancelEdit = () => {
    setEditingAssetId(null);
    setFormData({
      managementNo: '',
      assetName: '',
      location: '',
      categoryOrType: '',
      fuelOrQuantity: '',
      validityOrMfgDate: '',
      usageStatus: '사용',
      remarks: '',
    });
  };

  const handleAddOrUpdateAsset = () => {
    logFunctionCall('WorkplaceAssetManager.handleAddOrUpdateAsset', { editingAssetId });

    if (!formData.assetName?.trim()) {
      alert('설비명(자산명)을 입력해주세요.');
      return;
    }
    if (!formData.location?.trim()) {
      alert('설치구역/비치위치를 입력해주세요.');
      return;
    }

    let updatedList: WorkplaceAssetItem[];

    if (editingAssetId) {
      updatedList = assets.map((item) => {
        if (item.id === editingAssetId) {
          return {
            ...item,
            ...formData,
            assetName: formData.assetName!.trim(),
            location: formData.location!.trim(),
          } as WorkplaceAssetItem;
        }
        return item;
      });
    } else {
      const newAsset: WorkplaceAssetItem = {
        id: `ASSET_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        order: assets.length + 1,
        managementNo: formData.managementNo || '',
        assetName: formData.assetName!.trim(),
        location: formData.location!.trim(),
        categoryOrType: formData.categoryOrType || '',
        fuelOrQuantity: formData.fuelOrQuantity || '',
        validityOrMfgDate: formData.validityOrMfgDate || '',
        usageStatus: formData.usageStatus || '사용',
        remarks: formData.remarks || '',
        isActive: true,
      };
      updatedList = [...assets, newAsset];
    }

    setAssets(updatedList);
    handleCancelEdit();
  };

  const handleSoftDelete = (assetId: string) => {
    logFunctionCall('WorkplaceAssetManager.handleSoftDelete', { assetId });
    if (confirm('해당 설비를 삭제(비활성화) 처리하시겠습니까? 기존 점검 기록의 이력은 유지됩니다.')) {
      const updated = assets.map((a) => (a.id === assetId ? { ...a, isActive: false } : a));
      setAssets(updated);
    }
  };

  const handleRestoreAsset = (assetId: string) => {
    logFunctionCall('WorkplaceAssetManager.handleRestoreAsset', { assetId });
    const updated = assets.map((a) => (a.id === assetId ? { ...a, isActive: true } : a));
    setAssets(updated);
  };

  const handleExportCSV = () => {
    logFunctionCall('WorkplaceAssetManager.handleExportCSV');
    const csvStr = generateAssetsCSV(assets, template.typeCode);
    const filename = `${config.workplaceName}_${template.title}_설비목록_${new Date().toISOString().slice(0, 10)}.csv`;
    downloadCSVFile(filename, csvStr);
  };

  const handleImportCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('WorkplaceAssetManager.handleImportCSV');
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const importedAssets = parseAssetsCSV(text);
        if (confirm(`총 ${importedAssets.length}건의 설비/자산 항목을 가져왔습니다. 기존 목록에 추가하시겠습니까?`)) {
          setAssets((prev) => [...prev, ...importedAssets]);
          logEvent('CSV', `Bulk imported ${importedAssets.length} assets.`);
        }
      } catch (err: any) {
        alert(`CSV 파싱 실패: ${err.message}`);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleSaveAll = async () => {
    logFunctionCall('WorkplaceAssetManager.handleSaveAll');
    setSaving(true);
    try {
      await onSaveConfig({
        ...config,
        assets,
      });
      alert('설비 자산 목록이 성공적으로 저장되었습니다.');
      onClose();
    } catch (e: any) {
      alert(`저장 실패: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const activeAssets = assets.filter((a) => a.isActive !== false);
  const inactiveAssets = assets.filter((a) => a.isActive === false);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
        {/* 헤더 */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-600 rounded-lg">
              <Building2 className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="font-bold text-lg">{config.workplaceName} - 설비/자산 관리</h3>
              <p className="text-xs text-slate-300">
                점검표({template.title})에 사용할 개별 설비 및 위치 항목을 구성합니다.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white">
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* 바디 컨텐츠 */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {/* CSV 가져오기 / 내보내기 툴바 */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-blue-50/50 border border-blue-100 rounded-xl">
            <div className="text-xs text-blue-900 font-medium">
              💡 엑셀 CSV로 대량 편집 및 일괄 업로드가 가능합니다.
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleExportCSV}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs border border-slate-300 rounded-lg flex items-center gap-1.5 shadow-sm transition"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                CSV 내보내기
              </button>
              <label className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-lg flex items-center gap-1.5 shadow-sm cursor-pointer transition">
                <Upload className="w-3.5 h-3.5" />
                CSV 일괄 가져오기
                <input type="file" accept=".csv" onChange={handleImportCSV} className="hidden" />
              </label>
            </div>
          </div>

          {/* 항목 추가/수정 입력 폼 카드 */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <h4 className="font-bold text-sm text-slate-800 flex items-center gap-2">
              {editingAssetId ? <Edit2 className="w-4 h-4 text-amber-600" /> : <Plus className="w-4 h-4 text-blue-600" />}
              {editingAssetId ? '설비 항목 수정' : '신규 설비 항목 추가'}
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  설비/자산명 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={formData.assetName || ''}
                  onChange={(e) => setFormData({ ...formData, assetName: e.target.value })}
                  placeholder="예: 1층 온풍기 / 소화기-01"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  설치/비치위치 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={formData.location || ''}
                  onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                  placeholder="예: 본관 사무실 출입구"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">종류 / 규격 / 용량</label>
                <input
                  type="text"
                  value={formData.categoryOrType || ''}
                  onChange={(e) => setFormData({ ...formData, categoryOrType: e.target.value })}
                  placeholder="예: ABC분말 3.3kg / 전기"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">사용연료 / 수량</label>
                <input
                  type="text"
                  value={formData.fuelOrQuantity || ''}
                  onChange={(e) => setFormData({ ...formData, fuelOrQuantity: e.target.value })}
                  placeholder="예: 등유 / 1개"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">관리번호</label>
                <input
                  type="text"
                  value={formData.managementNo || ''}
                  onChange={(e) => setFormData({ ...formData, managementNo: e.target.value })}
                  placeholder="예: FE-2026-001"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">유효기간 / 제조일자</label>
                <input
                  type="text"
                  value={formData.validityOrMfgDate || ''}
                  onChange={(e) => setFormData({ ...formData, validityOrMfgDate: e.target.value })}
                  placeholder="예: 2030-05-10"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">사용여부</label>
                <select
                  value={formData.usageStatus || '사용'}
                  onChange={(e) => setFormData({ ...formData, usageStatus: e.target.value })}
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                >
                  <option value="사용">사용</option>
                  <option value="미사용">미사용</option>
                  <option value="점검중">점검중</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">비고</label>
                <input
                  type="text"
                  value={formData.remarks || ''}
                  onChange={(e) => setFormData({ ...formData, remarks: e.target.value })}
                  placeholder="특이사항 입력"
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              {editingAssetId && (
                <button
                  onClick={handleCancelEdit}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-200 rounded-lg"
                >
                  수정 취소
                </button>
              )}
              <button
                onClick={handleAddOrUpdateAsset}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg shadow transition flex items-center gap-1"
              >
                {editingAssetId ? '항목 수정 완료' : '목록에 추가'}
              </button>
            </div>
          </div>

          {/* 등록된 설비 자산 테이블 */}
          <div>
            <h4 className="font-bold text-sm text-slate-900 mb-2 flex items-center justify-between">
              <span>현재 등록된 설비 목록 ({activeAssets.length}건)</span>
            </h4>

            <div className="border border-slate-200 rounded-xl overflow-hidden shadow-sm">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 font-bold">
                    <th className="p-2.5 w-12 text-center">순번</th>
                    <th className="p-2.5">설비/자산명</th>
                    <th className="p-2.5">설치/비치구역</th>
                    <th className="p-2.5">종류/용량</th>
                    <th className="p-2.5">사용연료/수량</th>
                    <th className="p-2.5">상태</th>
                    <th className="p-2.5 text-center w-24">관리</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {activeAssets.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-400">
                        등록된 설비 항목이 없습니다. 상단 폼에서 항목을 추가해주세요.
                      </td>
                    </tr>
                  ) : (
                    activeAssets.map((asset, idx) => (
                      <tr key={asset.id} className="hover:bg-slate-50">
                        <td className="p-2.5 text-center font-semibold text-slate-500">{idx + 1}</td>
                        <td className="p-2.5 font-bold text-slate-900">{asset.assetName}</td>
                        <td className="p-2.5 text-slate-700">{asset.location}</td>
                        <td className="p-2.5 text-slate-600">{asset.categoryOrType || '-'}</td>
                        <td className="p-2.5 text-slate-600">{asset.fuelOrQuantity || '-'}</td>
                        <td className="p-2.5">
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            {asset.usageStatus || '사용'}
                          </span>
                        </td>
                        <td className="p-2.5 text-center space-x-1">
                          <button
                            onClick={() => handleStartEdit(asset)}
                            className="p-1 hover:bg-slate-100 text-slate-600 rounded"
                            title="수정"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleSoftDelete(asset.id)}
                            className="p-1 hover:bg-rose-50 text-rose-600 rounded"
                            title="삭제"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 삭제(비활성화) 처리된 항목 이력 접기 */}
          {inactiveAssets.length > 0 && (
            <div className="pt-2">
              <details className="group border border-slate-200 rounded-xl bg-slate-50/50 p-3">
                <summary className="cursor-pointer text-xs font-bold text-slate-500 hover:text-slate-700 flex items-center justify-between">
                  <span>삭제(비활성화)된 설비 항목 ({inactiveAssets.length}건)</span>
                  <span className="text-[10px] text-slate-400">복구하려면 클릭</span>
                </summary>
                <div className="mt-3 space-y-1">
                  {inactiveAssets.map((item) => (
                    <div key={item.id} className="flex items-center justify-between text-xs p-2 bg-white rounded border border-slate-200">
                      <span className="line-through text-slate-400">{item.assetName} ({item.location})</span>
                      <button
                        onClick={() => handleRestoreAsset(item.id)}
                        className="px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        복구
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          )}
        </div>

        {/* 푸터 모달 버튼 */}
        <div className="px-6 py-4 bg-slate-100 border-t border-slate-200 flex items-center justify-end gap-3 shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition"
          >
            취소
          </button>
          <button
            disabled={saving}
            onClick={handleSaveAll}
            className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow transition flex items-center gap-1.5"
          >
            <Save className="w-4 h-4" />
            {saving ? '저장중...' : '설비 자산 목록 최종 저장'}
          </button>
        </div>
      </div>
    </div>
  );
};
