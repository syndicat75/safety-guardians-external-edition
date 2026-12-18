/**
 * @file NoticeTemplateSelectModal.tsx
 * @description 공지사항 작성 및 수정 시 연계할 자체점검표 템플릿을 검색하고 선택하는 모달 컴포넌트입니다.
 */

import React, { useState, useMemo } from 'react';
import { InspectionTemplateSummaryItem } from '../../utils/noticeLinkedInspectionService';
import { HAZARD_CATEGORIES } from '../selfInspection/SelectTemplateModal';
import {
  X,
  Search,
  ClipboardCheck,
  Info,
  Check,
  Star,
  FileCheck2,
  Calendar,
  Layers,
  HelpCircle
} from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';

interface NoticeTemplateSelectModalProps {
  isOpen: boolean;
  onClose: () => void;
  templates: InspectionTemplateSummaryItem[];
  selectedTemplateId: string | null;
  onSelectTemplate: (template: InspectionTemplateSummaryItem) => void;
}

/**
 * @function NoticeTemplateSelectModal
 * @description 공지사항 연계용 자체점검표 템플릿 목록 조회, 검색 및 선택 모달
 */
export default function NoticeTemplateSelectModal({
  isOpen,
  onClose,
  templates,
  selectedTemplateId,
  onSelectTemplate
}: NoticeTemplateSelectModalProps): React.JSX.Element | null {
  logFunctionCall('NoticeTemplateSelectModal.Render', { isOpen, count: templates.length, selectedTemplateId });

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState<string>('published_only');
  const [latestOnly, setLatestOnly] = useState<boolean>(true);

  // 1. 필터링 로직
  const filteredTemplates = useMemo(() => {
    return templates.filter(tmpl => {
      // 키워드 검색
      const matchesSearch =
        tmpl.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        tmpl.templateCode.toLowerCase().includes(searchQuery.toLowerCase()) ||
        tmpl.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        tmpl.sourceOrganization.toLowerCase().includes(searchQuery.toLowerCase());

      // 분류 필터
      const matchesCategory =
        selectedCategory === 'all' || tmpl.hazardCategory === selectedCategory;

      // 상태 필터 (기본값: 사용 중(published)만 보기)
      const matchesStatus =
        selectedStatusFilter === 'all'
          ? true
          : selectedStatusFilter === 'published_only'
          ? tmpl.status === 'published'
          : tmpl.status !== 'published';

      return matchesSearch && matchesCategory && matchesStatus;
    });
  }, [templates, searchQuery, selectedCategory, selectedStatusFilter]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 animate-fade-in">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden text-left">
        {/* 모달 헤더 */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-5 sm:p-6 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-500/20 rounded-2xl border border-indigo-400/30 text-indigo-300">
              <ClipboardCheck className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
                <span>자체점검표 선택</span>
                <span className="text-xs font-bold text-indigo-300 bg-indigo-900/60 px-2.5 py-0.5 rounded-full border border-indigo-700/50">
                  공지사항 연결용
                </span>
              </h3>
              <p className="text-xs text-slate-300 font-medium mt-0.5">
                공지사항 수신 사업장이 즉시 작성할 자체점검표 양식을 목록에서 선택하세요.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-white/10 rounded-xl transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 검색 및 필터 컨트롤 바 */}
        <div className="p-4 sm:p-5 bg-slate-50/80 border-b border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-3 shrink-0">
          {/* 텍스트 검색 */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="점검표 제목, 템플릿 코드, 기관 검색..."
              className="w-full bg-white border border-slate-300 rounded-xl pl-9 pr-3 py-2 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
            />
          </div>

          {/* 분야별 필터 */}
          <div>
            <select
              value={selectedCategory}
              onChange={e => setSelectedCategory(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
            >
              <option value="all">모든 분야 (전체)</option>
              {Object.entries(HAZARD_CATEGORIES).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          {/* 상태 필터 및 옵션 */}
          <div className="flex items-center gap-2">
            <select
              value={selectedStatusFilter}
              onChange={e => setSelectedStatusFilter(e.target.value)}
              className="flex-1 bg-white border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
            >
              <option value="published_only">사용 중 (게시 상태만)</option>
              <option value="all">전체 상태 (초안 포함)</option>
            </select>

            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 bg-white border border-slate-300 px-2.5 py-2 rounded-xl cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={latestOnly}
                onChange={e => setLatestOnly(e.target.checked)}
                className="w-3.5 h-3.5 text-indigo-600 rounded-xs"
              />
              <span>최신버전</span>
            </label>
          </div>
        </div>

        {/* 템플릿 카드 목록 영역 */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-3.5">
          {filteredTemplates.length === 0 ? (
            <div className="text-center py-12 px-4 space-y-3 bg-slate-50/50 rounded-2xl border border-dashed border-slate-200">
              <Info className="w-10 h-10 text-slate-400 mx-auto" />
              <div className="space-y-1">
                <p className="text-xs sm:text-sm font-black text-slate-700">
                  사용 가능한 자체점검표가 없습니다.
                </p>
                <p className="text-xs text-slate-500 font-medium">
                  먼저 자체점검 메뉴에서 점검표를 등록하거나 게시해 주세요.
                </p>
              </div>
            </div>
          ) : (
            filteredTemplates.map(tmpl => {
              const isSelected = selectedTemplateId === tmpl.id;

              return (
                <div
                  key={tmpl.id}
                  className={`p-4 sm:p-5 rounded-2xl border transition-all flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                    isSelected
                      ? 'bg-indigo-50/70 border-indigo-500 shadow-md ring-2 ring-indigo-500/20'
                      : 'bg-white border-slate-200 hover:border-indigo-300 hover:bg-slate-50/80 shadow-xs'
                  }`}
                >
                  <div className="space-y-2 flex-1">
                    {/* 배지 세트 */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {tmpl.isDefaultTemplate && (
                        <span className="bg-amber-100 text-amber-800 border border-amber-300 px-2.5 py-0.5 rounded-md text-[10px] font-black flex items-center gap-1">
                          <Star className="w-3 h-3 text-amber-600 fill-amber-500" />
                          기본 점검표
                        </span>
                      )}
                      <span className="bg-indigo-100 text-indigo-800 border border-indigo-200 px-2.5 py-0.5 rounded-md text-[10px] font-black">
                        {tmpl.hazardCategoryName}
                      </span>
                      <span className="bg-slate-100 text-slate-700 border border-slate-200 px-2.5 py-0.5 rounded-md text-[10px] font-bold">
                        버전: {tmpl.versionString}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                          tmpl.status === 'published'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
                      >
                        {tmpl.status === 'published' ? '사용 중' : '초안'}
                      </span>
                    </div>

                    {/* 제목 및 설명 */}
                    <div>
                      <h4 className="text-sm sm:text-base font-black text-slate-900 leading-snug">
                        {tmpl.title}
                      </h4>
                      {tmpl.description && (
                        <p className="text-xs text-slate-500 font-medium line-clamp-2 mt-1">
                          {tmpl.description}
                        </p>
                      )}
                    </div>

                    {/* 상세 속성 칩 정보 */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] font-medium text-slate-600 pt-1 border-t border-slate-100">
                      <span className="flex items-center gap-1">
                        <FileCheck2 className="w-3.5 h-3.5 text-indigo-600" />
                        템플릿 코드: <code className="font-mono font-bold text-slate-800 bg-slate-100 px-1.5 py-0.5 rounded">{tmpl.templateCode}</code>
                      </span>
                      <span className="flex items-center gap-1">
                        <Layers className="w-3.5 h-3.5 text-slate-400" />
                        문항 수: <strong className="font-bold text-slate-800">{tmpl.questionCount}개</strong>
                      </span>
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        수정일: <span className="text-slate-600">{new Date(tmpl.updatedAt).toLocaleDateString('ko-KR')}</span>
                      </span>
                    </div>
                  </div>

                  {/* 선택 버튼 */}
                  <div className="shrink-0 flex items-center md:self-center">
                    <button
                      type="button"
                      onClick={() => {
                        logFunctionCall('NoticeTemplateSelectModal.onSelect', { id: tmpl.id, title: tmpl.title });
                        onSelectTemplate(tmpl);
                        onClose();
                      }}
                      className={`px-4 py-2.5 rounded-xl text-xs font-black transition shadow-xs flex items-center gap-1.5 cursor-pointer ${
                        isSelected
                          ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                          : 'bg-slate-900 text-white hover:bg-indigo-600'
                      }`}
                    >
                      {isSelected ? (
                        <>
                          <Check className="w-4 h-4" />
                          <span>선택됨</span>
                        </>
                      ) : (
                        <>
                          <ClipboardCheck className="w-4 h-4" />
                          <span>이 점검표 연결</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 모달 푸터 */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500 font-medium px-6 shrink-0">
          <div className="flex items-center gap-1.5">
            <HelpCircle className="w-4 h-4 text-slate-400 shrink-0" />
            <span>선택한 점검표의 템플릿 ID 및 버전 정보가 공지사항에 자동 연결됩니다.</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-100 transition cursor-pointer text-xs font-bold"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
