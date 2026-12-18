/**
 * @file AccidentFilter.tsx
 * @description 재해사고 현황에서 다차원 검색 및 조건 필터링 기능을 담당하는 서브 컴포넌트입니다.
 *              연도, 상세 날짜 범위, 사업장, 피해자 구분, 상해 부위/분류, 재해발생 형태, 중대성,
 *              가해물/기인물, 처리상태 및 키워드 통합 검색을 지원하며 UI 최적화를 위해 접기/펼치기를 지원합니다.
 */

import React, { useState } from 'react';
import { logFunctionCall } from '../../utils/logger';
import { 
  VICTIM_TYPES, 
  INJURY_BODY_PARTS, 
  INJURY_CLASSIFICATIONS, 
  ACCIDENT_TYPES, 
  STATUS_TYPES 
} from './AccidentConfig';
import { Search, Filter, ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';

export interface FilterState {
  year: string;
  startDate: string;
  endDate: string;
  siteId: string;
  victimType: string;
  injuryBodyPart: string;
  injuryClassification: string;
  primaryAccidentType: string;
  seriousAccidentStatus: string;
  absenceType: string;
  harmAgent: string;
  rootAgent: string;
  status: string;
  victimName: string;
  keyword: string;
}

interface AccidentFilterProps {
  filters: FilterState;
  setFilters: React.Dispatch<React.SetStateAction<FilterState>>;
  workplaces: any[];
  onReset: () => void;
}

/**
 * 다중 검색 필터링 패널 컴포넌트
 * @function AccidentFilter
 * @param {AccidentFilterProps} props - 컴포넌트 props
 */
export const AccidentFilter: React.FC<AccidentFilterProps> = ({
  filters,
  setFilters,
  workplaces,
  onReset
}) => {
  logFunctionCall('AccidentFilter.render', { filterState: filters });

  const [isExpanded, setIsExpanded] = useState(false);

  // 개별 필터 필드 체인지 핸들러
  const handleFieldChange = (key: keyof FilterState, value: string) => {
    logFunctionCall('AccidentFilter.handleFieldChange', { key, value });
    setFilters(prev => ({
      ...prev,
      [key]: value
    }));
  };

  // 연도 목록 생성 (현재년도 기준 최근 10개년)
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => String(currentYear - i));

  return (
    <div id="accident-filter-card" className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-3xs space-y-3">
      
      {/* 1. 상단 기본 퀵 검색바 및 액션 */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        {/* 키워드 검색 (통합 사고 경위/대책) */}
        <div className="md:col-span-4 relative">
          <input
            type="text"
            placeholder="사고 경위, 예방 대책, 비고 검색어..."
            value={filters.keyword}
            onChange={(e) => handleFieldChange('keyword', e.target.value)}
            className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 pl-9 bg-slate-50/50 hover:bg-slate-50 transition font-bold"
          />
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
        </div>

        {/* 피해자 성명 검색 */}
        <div className="md:col-span-3 relative">
          <input
            type="text"
            placeholder="피해 성명 검색..."
            value={filters.victimName}
            onChange={(e) => handleFieldChange('victimName', e.target.value)}
            className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 pl-9 bg-slate-50/50 hover:bg-slate-50 transition font-bold"
          />
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
        </div>

        {/* 연도 빠른 선별 */}
        <div className="md:col-span-2">
          <select
            value={filters.year}
            onChange={(e) => handleFieldChange('year', e.target.value)}
            className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white cursor-pointer font-bold"
          >
            <option value="전체">전체 연도</option>
            {years.map(y => (
              <option key={y} value={y}>{y}년</option>
            ))}
          </select>
        </div>

        {/* 액션 버튼 */}
        <div className="md:col-span-3 flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex items-center gap-1 px-3 py-2.5 text-xs font-bold text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 border border-slate-200 rounded-xl transition cursor-pointer"
          >
            <Filter className="w-3.5 h-3.5" />
            상세 필터
            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onReset}
            className="flex items-center gap-1 px-3 py-2.5 text-xs font-bold text-slate-500 hover:text-red-600 hover:bg-red-50 border border-slate-200 rounded-xl transition cursor-pointer"
            title="검색 조건 초기화"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            초기화
          </button>
        </div>
      </div>

      {/* 2. 하단 상세 필터 (Collapse 패널) */}
      {isExpanded && (
        <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-3 text-xs">
          
          {/* 사업장 필터 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">사업장 선택</label>
            <select
              value={filters.siteId}
              onChange={(e) => handleFieldChange('siteId', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 사업장</option>
              {workplaces.map(wp => (
                <option key={wp.id} value={wp.id}>{wp.name}</option>
              ))}
            </select>
          </div>

          {/* 기간 필터: 시작일 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">검색 시작일</label>
            <input
              type="date"
              value={filters.startDate}
              onChange={(e) => handleFieldChange('startDate', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-mono font-bold"
            />
          </div>

          {/* 기간 필터: 종료일 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">검색 종료일</label>
            <input
              type="date"
              value={filters.endDate}
              onChange={(e) => handleFieldChange('endDate', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-mono font-bold"
            />
          </div>

          {/* 피해자 구분 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">피해자 구분</label>
            <select
              value={filters.victimType}
              onChange={(e) => handleFieldChange('victimType', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 구분</option>
              {VICTIM_TYPES.map(vt => (
                <option key={vt.code} value={vt.code}>{vt.label}</option>
              ))}
            </select>
          </div>

          {/* 상해 부위 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">상해 부위</label>
            <select
              value={filters.injuryBodyPart}
              onChange={(e) => handleFieldChange('injuryBodyPart', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 부위</option>
              {INJURY_BODY_PARTS.map(part => (
                <option key={part} value={part}>{part}</option>
              ))}
            </select>
          </div>

          {/* 상해 분류 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">상해 분류</label>
            <select
              value={filters.injuryClassification}
              onChange={(e) => handleFieldChange('injuryClassification', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 분류</option>
              {INJURY_CLASSIFICATIONS.map(ic => (
                <option key={ic.code} value={ic.code}>{ic.label}</option>
              ))}
            </select>
          </div>

          {/* 재해발생 형태 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">재해발생 형태</label>
            <select
              value={filters.primaryAccidentType}
              onChange={(e) => handleFieldChange('primaryAccidentType', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 형태</option>
              {ACCIDENT_TYPES.map(at => (
                <option key={at.code} value={at.code}>{at.label}</option>
              ))}
            </select>
          </div>

          {/* 중대재해 여부 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">중대재해 여부</label>
            <select
              value={filters.seriousAccidentStatus}
              onChange={(e) => handleFieldChange('seriousAccidentStatus', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 여부</option>
              <option value="yes">중대재해</option>
              <option value="no">일반재해</option>
            </select>
          </div>

          {/* 휴업 및 사망 구분 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">휴업·사망 구분</label>
            <select
              value={filters.absenceType}
              onChange={(e) => handleFieldChange('absenceType', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 구분</option>
              <option value="none">무장해</option>
              <option value="lost_time">휴업재해 (휴업 4일 이상)</option>
              <option value="lost_time_30_plus">휴업재해(휴업 30일 이상)</option>
              <option value="fatal">사망사고</option>
            </select>
          </div>

          {/* 가해물 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">가해물</label>
            <input
              type="text"
              placeholder="가해물 입력..."
              value={filters.harmAgent}
              onChange={(e) => handleFieldChange('harmAgent', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold"
            />
          </div>

          {/* 기인물 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">기인물</label>
            <input
              type="text"
              placeholder="기인물 입력..."
              value={filters.rootAgent}
              onChange={(e) => handleFieldChange('rootAgent', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold"
            />
          </div>

          {/* 처리 상태 */}
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">처리 상태</label>
            <select
              value={filters.status}
              onChange={(e) => handleFieldChange('status', e.target.value)}
              className="w-full p-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white font-bold cursor-pointer"
            >
              <option value="전체">전체 상태</option>
              {STATUS_TYPES.map(st => (
                <option key={st.code} value={st.code}>{st.label}</option>
              ))}
            </select>
          </div>

        </div>
      )}

    </div>
  );
};
