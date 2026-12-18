/**
 * @file TemplateManager.tsx
 * @description 월별 점검표 마스터 템플릿 등록, 복제, 점검 문항/기준 편집 및 관리자 템플릿 설정 모달 컴포넌트입니다.
 */

import React, { useState } from 'react';
import { 
  FileCode2, 
  Plus, 
  Copy, 
  Trash2, 
  Save, 
  X, 
  ListChecks, 
  Check, 
  AlertCircle 
} from 'lucide-react';
import { MonthlyChecklistTemplate, ChecklistCriterion } from '../../types/monthlyChecklist';
import { saveMonthlyChecklistTemplate } from '../../services/monthlyChecklistService';
import { logFunctionCall, logEvent } from '../../utils/logger';

interface TemplateManagerProps {
  templates: MonthlyChecklistTemplate[];
  userUid: string;
  onTemplateUpdated: () => Promise<void>;
  onClose: () => void;
}

/**
 * @function TemplateManager
 * @description 점검표 템플릿 생성, 복제 및 공통 점검 문항 관리 컴포넌트입니다.
 */
export const TemplateManager: React.FC<TemplateManagerProps> = ({
  templates,
  userUid,
  onTemplateUpdated,
  onClose,
}) => {
  logFunctionCall('TemplateManager', { count: templates.length });

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(templates[0]?.id || '');
  const selectedTemplate = templates.find((t) => t.id === selectedTemplateId) || templates[0];

  const [editingTitle, setEditingTitle] = useState(selectedTemplate?.title || '');
  const [editingDesc, setEditingDesc] = useState(selectedTemplate?.description || '');
  const [editingCriteria, setEditingCriteria] = useState<ChecklistCriterion[]>(
    selectedTemplate?.commonCriteria || []
  );
  const [saving, setSaving] = useState(false);

  const handleSelectTemplate = (t: MonthlyChecklistTemplate) => {
    logFunctionCall('TemplateManager.handleSelectTemplate', { templateId: t.id });
    setSelectedTemplateId(t.id);
    setEditingTitle(t.title);
    setEditingDesc(t.description);
    setEditingCriteria(t.commonCriteria || []);
  };

  const handleAddCriterion = () => {
    logFunctionCall('TemplateManager.handleAddCriterion');
    const newCriterion: ChecklistCriterion = {
      id: `CRIT_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      order: editingCriteria.length + 1,
      criterionText: '신규 점검 기준 문구를 입력하세요.',
      guidance: '점검 방법 및 주의사항 세부 세부지침',
      required: true,
    };
    setEditingCriteria([...editingCriteria, newCriterion]);
  };

  const handleRemoveCriterion = (critId: string) => {
    logFunctionCall('TemplateManager.handleRemoveCriterion', { critId });
    const updated = editingCriteria
      .filter((c) => c.id !== critId)
      .map((c, idx) => ({ ...c, order: idx + 1 }));
    setEditingCriteria(updated);
  };

  const handleUpdateCriterion = (critId: string, field: keyof ChecklistCriterion, value: any) => {
    setEditingCriteria((prev) =>
      prev.map((c) => (c.id === critId ? { ...c, [field]: value } : c))
    );
  };

  const handleCloneTemplate = async () => {
    logFunctionCall('TemplateManager.handleCloneTemplate', { sourceId: selectedTemplate.id });
    const clonedId = `CUSTOM_${Date.now()}`;
    const newTemplate: MonthlyChecklistTemplate = {
      ...selectedTemplate,
      id: clonedId,
      title: `${selectedTemplate.title} (사본)`,
      status: 'active',
      version: 1,
      createdAt: new Date().toISOString(),
      createdByUid: userUid,
      updatedAt: new Date().toISOString(),
      updatedByUid: userUid,
    };

    setSaving(true);
    try {
      await saveMonthlyChecklistTemplate(newTemplate);
      await onTemplateUpdated();
      handleSelectTemplate(newTemplate);
      alert('템플릿이 성공적으로 복제되었습니다.');
      logEvent('TEMPLATE', `Cloned template to ${clonedId}`);
    } catch (e: any) {
      alert(`템플릿 복제 실패: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCurrentTemplate = async () => {
    logFunctionCall('TemplateManager.handleSaveCurrentTemplate', { templateId: selectedTemplate.id });
    if (!editingTitle.trim()) {
      alert('템플릿 명칭을 입력해주세요.');
      return;
    }

    const updatedTemplate: MonthlyChecklistTemplate = {
      ...selectedTemplate,
      title: editingTitle.trim(),
      description: editingDesc.trim(),
      commonCriteria: editingCriteria,
      updatedAt: new Date().toISOString(),
      updatedByUid: userUid,
    };

    setSaving(true);
    try {
      await saveMonthlyChecklistTemplate(updatedTemplate);
      await onTemplateUpdated();
      alert('점검표 템플릿 설정이 저장되었습니다.');
      logEvent('TEMPLATE', `Updated template ${updatedTemplate.id}`);
    } catch (e: any) {
      alert(`템플릿 저장 실패: ${e.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
        {/* 헤더 */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-600 rounded-lg">
              <ListChecks className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="font-bold text-lg">점검표 마스터 템플릿 관리</h3>
              <p className="text-xs text-slate-300">
                난방설비, 휴게시설, 소화기 및 맞춤형 커스텀 점검표의 평가 항목을 설정합니다.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white">
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* 템플릿 선택 탭 및 바디 컨텐츠 */}
        <div className="flex-1 flex overflow-hidden">
          {/* 좌측 템플릿 사이드바 */}
          <div className="w-64 border-r border-slate-200 bg-slate-50 p-4 space-y-2 overflow-y-auto shrink-0">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">템플릿 목록</span>
              <button
                onClick={handleCloneTemplate}
                className="p-1 bg-white hover:bg-slate-200 border border-slate-300 rounded text-xs font-semibold text-slate-700 flex items-center gap-1 shadow-sm"
                title="선택한 템플릿 복제"
              >
                <Copy className="w-3 h-3 text-slate-500" />
                복제
              </button>
            </div>

            {templates.map((t) => (
              <button
                key={t.id}
                onClick={() => handleSelectTemplate(t)}
                className={`w-full text-left p-3 rounded-xl border text-xs font-medium transition flex flex-col gap-1 ${
                  selectedTemplateId === t.id
                    ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                    : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-200'
                }`}
              >
                <div className="font-bold text-sm truncate">{t.title}</div>
                <div className={`text-[11px] truncate ${selectedTemplateId === t.id ? 'text-blue-100' : 'text-slate-500'}`}>
                  항목 {t.commonCriteria?.length || 0}개 | {t.printOrientation === 'landscape' ? '가로인쇄' : '세로인쇄'}
                </div>
              </button>
            ))}
          </div>

          {/* 우측 템플릿 세부 편집 영역 */}
          {selectedTemplate && (
            <div className="flex-1 p-6 overflow-y-auto space-y-5 bg-white">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">점검표 명칭</label>
                  <input
                    type="text"
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    className="w-full text-sm border border-slate-300 rounded-lg p-2.5 font-bold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">인쇄 방향 설정</label>
                  <input
                    type="text"
                    disabled
                    value={selectedTemplate.printOrientation === 'landscape' ? '가로 방향 (Landscape)' : '세로 방향 (Portrait)'}
                    className="w-full text-sm border border-slate-200 bg-slate-100 rounded-lg p-2.5 text-slate-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">점검표 설명 및 법적 가이드라인</label>
                <input
                  type="text"
                  value={editingDesc}
                  onChange={(e) => setEditingDesc(e.target.value)}
                  className="w-full text-xs border border-slate-300 rounded-lg p-2 text-slate-700"
                />
              </div>

              {/* 점검 문항 목록 편집 테이블 */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h4 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                    <span>공통 점검 평가 문항 ({editingCriteria.length}건)</span>
                  </h4>
                  <button
                    onClick={handleAddCriterion}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg shadow transition flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    문항 추가
                  </button>
                </div>

                <div className="space-y-3">
                  {editingCriteria.map((crit, index) => (
                    <div key={crit.id} className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs text-blue-600 shrink-0">문항 {index + 1}</span>
                        <input
                          type="text"
                          value={crit.criterionText}
                          onChange={(e) => handleUpdateCriterion(crit.id, 'criterionText', e.target.value)}
                          placeholder="점검 항목 문구를 입력하세요"
                          className="flex-1 text-xs font-semibold border border-slate-300 rounded-lg p-2 bg-white"
                        />
                        <button
                          onClick={() => handleRemoveCriterion(crit.id)}
                          className="p-1 text-rose-500 hover:bg-rose-50 rounded"
                          title="문항 삭제"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="pl-6">
                        <input
                          type="text"
                          value={crit.guidance || ''}
                          onChange={(e) => handleUpdateCriterion(crit.id, 'guidance', e.target.value)}
                          placeholder="세부 지침 및 가이드 (예: 주변 가연물 제거, 밸브 상태 등)"
                          className="w-full text-xs text-slate-600 border border-slate-200 rounded-lg p-1.5 bg-white"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 푸터 모달 버튼 */}
        <div className="px-6 py-4 bg-slate-100 border-t border-slate-200 flex items-center justify-end gap-3 shrink-0">
          <button onClick={onClose} className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl">
            취소
          </button>
          <button
            disabled={saving}
            onClick={handleSaveCurrentTemplate}
            className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow transition flex items-center gap-1.5"
          >
            <Save className="w-4 h-4" />
            {saving ? '저장중...' : '템플릿 설정 변경사항 저장'}
          </button>
        </div>
      </div>
    </div>
  );
};
