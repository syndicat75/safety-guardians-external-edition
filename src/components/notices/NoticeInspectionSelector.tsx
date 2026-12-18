/**
 * @file NoticeInspectionSelector.tsx
 * @description 공지사항 작성 및 편집 화면에서 자체점검표 연결을 설정하고, 드롭다운/모달을 통해 선택된 템플릿 정보를 읽기 전용으로 표시하는 컨트롤러 컴포넌트입니다.
 */

import React, { useState, useEffect } from 'react';
import { InspectionTemplateSummaryItem, fetchAvailableInspectionTemplates } from '../../utils/noticeLinkedInspectionService';
import NoticeTemplateSelectModal from './NoticeTemplateSelectModal';
import {
  FileText,
  Search,
  CheckCircle,
  AlertCircle,
  RefreshCw,
  X,
  FileCheck2,
  Layers,
  HelpCircle,
  Eye
} from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';

export interface LinkedInspectionConfigState {
  enabled: boolean;
  templateId: string;
  templateCode: string;
  templateVersionId: string;
  templateVersion: string;
  templateTitle: string;
  category: string;
  questionCount: number;
  instructionText: string;
}

interface NoticeInspectionSelectorProps {
  enabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  config: LinkedInspectionConfigState;
  onChangeConfig: (config: LinkedInspectionConfigState) => void;
  showToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

/**
 * @function NoticeInspectionSelector
 * @description 공지사항 연계 자체점검표 설정 및 읽기 전용 정보 관리 컴포넌트
 */
export default function NoticeInspectionSelector({
  enabled,
  onToggleEnabled,
  config,
  onChangeConfig,
  showToast
}: NoticeInspectionSelectorProps): React.JSX.Element {
  logFunctionCall('NoticeInspectionSelector.Render', { enabled, templateId: config.templateId });

  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [templates, setTemplates] = useState<InspectionTemplateSummaryItem[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState<boolean>(false);
  const [showAdminDetails, setShowAdminDetails] = useState<boolean>(false);

  // 1. 템플릿 목록 로드
  const loadTemplates = async () => {
    logFunctionCall('NoticeInspectionSelector.loadTemplates');
    setIsLoadingTemplates(true);
    try {
      const items = await fetchAvailableInspectionTemplates();
      setTemplates(items);
    } catch (err) {
      console.error('[NoticeInspectionSelector loadTemplates Error]', err);
      showToast('자체점검표 목록을 불러오는 중 오류가 발생했습니다.', 'error');
    } finally {
      setIsLoadingTemplates(false);
    }
  };

  useEffect(() => {
    if (enabled) {
      loadTemplates();
    }
  }, [enabled]);

  // 템플릿 선택 시 핸들러
  const handleSelectTemplate = (item: InspectionTemplateSummaryItem) => {
    logFunctionCall('NoticeInspectionSelector.handleSelectTemplate', { id: item.id, title: item.title });

    const newConfig: LinkedInspectionConfigState = {
      enabled: true,
      templateId: item.id,
      templateCode: item.templateCode,
      templateVersionId: item.versionId,
      templateVersion: item.versionString,
      templateTitle: item.title,
      category: item.hazardCategoryName,
      questionCount: item.questionCount,
      instructionText: config.instructionText || `${item.title}에 따라 정기/수시 자체점검을 이행하여 주시기 바랍니다.`
    };

    onChangeConfig(newConfig);
    showToast(`'${item.title}' 점검표가 성공적으로 연결되었습니다.`, 'success');
  };

  return (
    <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-3.5 shadow-xs">
      {/* 1. 기능 활성화 체크박스 */}
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs font-black text-slate-800 cursor-pointer">
          <input
            type="checkbox"
            checked={enabled}
            onChange={e => {
              const isChecked = e.target.checked;
              onToggleEnabled(isChecked);
              if (isChecked && !config.templateId) {
                setIsModalOpen(true);
              }
            }}
            className="w-4 h-4 text-indigo-600 rounded-sm border-slate-300 focus:ring-indigo-500"
          />
          <span className="flex items-center gap-1.5">
            <FileText className="w-4 h-4 text-indigo-600" />
            <span>자체점검표 연결 (사업장에서 바로 점검 시작)</span>
          </span>
        </label>

        {enabled && (
          <button
            type="button"
            onClick={loadTemplates}
            disabled={isLoadingTemplates}
            className="text-[11px] font-bold text-slate-500 hover:text-indigo-600 flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingTemplates ? 'animate-spin' : ''}`} />
            <span>목록 새로고침</span>
          </button>
        )}
      </div>

      {/* 2. 연결 옵션 상세 박스 */}
      {enabled && (
        <div className="space-y-3 pt-1 border-t border-slate-100">
          {config.templateId ? (
            /* 선택된 템플릿 카드 */
            <div className="bg-gradient-to-r from-indigo-50/80 via-slate-50 to-indigo-50/50 p-4 rounded-2xl border border-indigo-200/80 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="bg-indigo-600 text-white px-2.5 py-0.5 rounded-md text-[10px] font-black">
                      연결됨
                    </span>
                    <span className="bg-white border border-indigo-200 text-indigo-800 px-2.5 py-0.5 rounded-md text-[10px] font-bold">
                      {config.category || '기타'}
                    </span>
                    <span className="bg-white border border-slate-200 text-slate-700 px-2.5 py-0.5 rounded-md text-[10px] font-bold">
                      버전: {config.templateVersion || 'v1'}
                    </span>
                  </div>
                  <h4 className="text-sm font-black text-slate-900 pt-0.5">
                    {config.templateTitle}
                  </h4>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(true)}
                    className="px-3 py-1.5 bg-white border border-indigo-300 text-indigo-700 hover:bg-indigo-50 text-xs font-bold rounded-xl transition cursor-pointer flex items-center gap-1"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>점검표 변경</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeConfig({
                        ...config,
                        templateId: '',
                        templateCode: '',
                        templateVersionId: '',
                        templateVersion: '',
                        templateTitle: '',
                        category: '',
                        questionCount: 0
                      });
                      showToast('점검표 연결이 해제되었습니다.', 'info');
                    }}
                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition cursor-pointer"
                    title="연결 해제"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* 관리자용 보조 정보 (읽기 전용 표시 - 입력 불가) */}
              <div className="bg-white/80 p-3 rounded-xl border border-slate-200/80 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div>
                  <span className="text-slate-400 font-bold block text-[10px]">점검표 코드</span>
                  <code className="font-mono font-bold text-slate-800">{config.templateCode || 'fire_explosion'}</code>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block text-[10px]">템플릿 ID</span>
                  <code className="font-mono font-bold text-indigo-700">{config.templateId}</code>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block text-[10px]">문항 수</span>
                  <span className="font-black text-slate-800">{config.questionCount || 24}개 문항</span>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block text-[10px]">사용 상태</span>
                  <span className="font-bold text-emerald-600 flex items-center gap-1">
                    <CheckCircle className="w-3 h-3" />
                    사용 중
                  </span>
                </div>
              </div>

              {/* 공지용 점검 안내문 입력 */}
              <div>
                <label className="text-[11px] font-bold text-slate-700 block mb-1">
                  점검표 이행 안내문 (사업장 표시용)
                </label>
                <input
                  type="text"
                  value={config.instructionText}
                  onChange={e => onChangeConfig({ ...config, instructionText: e.target.value })}
                  placeholder="예: 동절기 화재·폭발 예방 수칙에 따라 위 점검표를 즉시 이행하세요."
                  className="w-full p-2 text-xs border border-slate-300 rounded-xl bg-white font-medium text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>
            </div>
          ) : (
            /* 선택되지 않았을 때의 미선택 안내 카드 */
            <div className="bg-slate-50 p-5 rounded-2xl border border-dashed border-slate-300 text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="space-y-1">
                <p className="text-xs font-black text-slate-700">연결된 자체점검표가 없습니다.</p>
                <p className="text-[11px] text-slate-500 font-medium">
                  아래 버튼을 눌러 등록된 자체점검표 목록에서 연결할 양식을 선택하세요.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(true)}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black rounded-xl transition shadow-xs cursor-pointer inline-flex items-center gap-1.5"
              >
                <Search className="w-4 h-4" />
                <span>목록에서 점검표 선택하기</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* 선택 모달 */}
      <NoticeTemplateSelectModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        templates={templates}
        selectedTemplateId={config.templateId || null}
        onSelectTemplate={handleSelectTemplate}
      />
    </div>
  );
}
