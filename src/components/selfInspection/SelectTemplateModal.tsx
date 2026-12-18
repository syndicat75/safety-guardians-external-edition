import React, { useState, useMemo } from "react";
import { SelfInspectionTemplate, CurrentUser } from "../../types";
import { X, Search, Filter, ClipboardCheck, Info } from "lucide-react";

export const HAZARD_CATEGORIES: Record<string, string> = {
  fireExplosion: "화재·폭발 예방",
  coldWork: "한랭작업 안전",
  heavyRainFlood: "강우·폭우·침수",
  confinedSpace: "밀폐공간·질식 예방",
  heatIllness: "온열질환 예방",
  typhoonStrongWind: "태풍·강풍 대비",
  winterSafety: "동절기 안전",
  electricalSafety: "전기안전",
  machinerySafety: "기계·설비 안전",
  fallPrevention: "추락 재해예방",
  caughtInBetween: "끼임 재해예방",
  chemicalSafety: "화학물질 취급안전",
  generalSafety: "종합 안전점검",
  other: "기타 자체점검"
};

const SOURCE_TYPE_LABELS: Record<string, string> = {
  labor: "고용노동부 가이드라인",
  safety: "안전보건공단 가이드라인",
  headOffice: "본사 지침",
  external: "외부 유관기관",
  self: "사업장 자체 규격",
  other: "기타 지침"
};

const INSPECTION_TYPE_LABELS: Record<string, string> = {
  regular: "정기점검",
  adHoc: "수시점검",
  special: "특별점검",
  legal: "법정점검",
  headOfficeRequest: "본사 요청 점검",
  other: "기타점검"
};

interface SelectTemplateModalProps {
  isOpen: boolean;
  onClose: () => void;
  templates: SelfInspectionTemplate[];
  onSelect: (templateId: string, versionId: string) => void;
  currentUser: CurrentUser;
}

export default function SelectTemplateModal({
  isOpen,
  onClose,
  templates,
  onSelect,
  currentUser
}: SelectTemplateModalProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [selectedSourceType, setSelectedSourceType] = useState<string>("all");

  // 수시 점검 허용이고 게시된(published) 상태인 점검표만 노출
  const availableTemplates = useMemo(() => {
    return templates.filter(t => t.status === "published" && t.allowAdHocInspection === true);
  }, [templates]);

  // 검색 및 필터 적용
  const filteredTemplates = useMemo(() => {
    return availableTemplates.filter(t => {
      const matchesSearch = 
        t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.sourceOrganization.toLowerCase().includes(searchQuery.toLowerCase());

      const tCat = t.hazardCategory || "other";
      const matchesCategory = selectedCategory === "all" || tCat === selectedCategory;

      const matchesSourceType = selectedSourceType === "all" || t.sourceType === selectedSourceType;

      return matchesSearch && matchesCategory && matchesSourceType;
    });
  }, [availableTemplates, searchQuery, selectedCategory, selectedSourceType]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in">
      <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[85vh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden text-left">
        {/* 헤더 */}
        <div className="p-6 border-b border-slate-100 flex items-center justify-between">
          <div className="space-y-1">
            <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
              <ClipboardCheck className="w-5 h-5 text-indigo-600" />
              자체점검표 선택 (수시점검 시작)
            </h3>
            <p className="text-xs text-slate-400 font-bold">
              원하는 수시 자체점검표 양식을 선택하여 즉시 점검을 시작합니다.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-slate-100 rounded-xl transition text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 필터 세트 */}
        <div className="p-5 bg-slate-50 border-b border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* 텍스트 검색 */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="점검표명, 제공기관 검색..."
              className="w-full bg-white border border-slate-200 rounded-2xl pl-9 pr-4 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold text-slate-700"
            />
          </div>

          {/* 분야별 필터 */}
          <div>
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-2xl px-3 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold text-slate-600"
            >
              <option value="all">모든 분야 (전체)</option>
              {Object.entries(HAZARD_CATEGORIES).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </div>

          {/* 제공 구분 필터 */}
          <div>
            <select
              value={selectedSourceType}
              onChange={(e) => setSelectedSourceType(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-2xl px-3 py-2 text-xs focus:ring-2 focus:ring-indigo-500/20 outline-none font-bold text-slate-600"
            >
              <option value="all">제공 지침 구분 (전체)</option>
              {Object.entries(SOURCE_TYPE_LABELS).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </div>
        </div>

        {/* 템플릿 목록 */}
        <div className="p-6 overflow-y-auto flex-1 space-y-4 max-h-[50vh]">
          {filteredTemplates.length === 0 ? (
            <div className="text-center py-12 space-y-2">
              <Info className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-xs font-bold text-slate-500">일치하는 자체점검표 양식이 존재하지 않습니다.</p>
              <p className="text-[10px] text-slate-400 font-bold">검색어 혹은 필터 선택을 다시 한 번 확인해 주십시오.</p>
            </div>
          ) : (
            filteredTemplates.map(t => {
              const catLabel = HAZARD_CATEGORIES[t.hazardCategory || "other"] || "기타";
              return (
                <div
                  key={t.id}
                  className="border border-slate-200/80 hover:border-indigo-300 hover:bg-indigo-50/5 rounded-2xl p-5 transition flex flex-col md:flex-row md:items-center justify-between gap-4 group"
                >
                  <div className="space-y-2 flex-1">
                    <div className="flex flex-wrap gap-1.5 items-center">
                      <span className="bg-indigo-50 border border-indigo-100 text-indigo-600 px-2 py-0.5 rounded-md text-[9px] font-black">
                        {catLabel}
                      </span>
                      <span className="bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md text-[9px] font-black">
                        {SOURCE_TYPE_LABELS[t.sourceType] || "기타"}
                      </span>
                      <span className="bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md text-[9px] font-black">
                        {INSPECTION_TYPE_LABELS[t.inspectionType] || "수시점검"}
                      </span>
                    </div>

                    <h4 className="text-sm font-black text-slate-800 leading-snug group-hover:text-indigo-600 transition">
                      {t.title}
                    </h4>
                    <p className="text-[11px] text-slate-400 font-bold leading-relaxed">
                      {t.description}
                    </p>

                    <div className="text-[10px] text-slate-500 font-bold flex flex-wrap gap-x-4 gap-y-1">
                      <span>제공기관: <strong className="text-slate-700">{t.sourceOrganization}</strong></span>
                      <span>최신버전: <strong className="text-slate-700">v{t.currentVersion}</strong></span>
                    </div>
                  </div>

                  <button
                    onClick={() => onSelect(t.id, `${t.id}_v${t.currentVersion}`)}
                    className="bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white text-[11px] font-black px-4.5 py-2.5 rounded-xl transition shadow-xs self-start md:self-center shrink-0 cursor-pointer flex items-center gap-1.5"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" />
                    <span>자체점검 시작</span>
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* 푸터 */}
        <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-400 font-bold px-6">
          <span>* 본인의 안전보건총괄책임자 지정 여부에 따라 점검 후 최종 결재를 요청할 수 있습니다.</span>
          <button
            onClick={onClose}
            className="bg-white border border-slate-200 text-slate-500 hover:bg-slate-100 px-4 py-2 rounded-xl text-[10.5px] transition cursor-pointer"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
