/**
 * @file InspectionList.tsx
 * @description 점검 목록을 확인하고, 신규 점검 생성, 기존 점검 이력 조회, 
 *             필터링(사업장명, 평가분기, 진행상태), 보기 및 삭제 등 핵심 상호작용 화면을 구성합니다.
 */

import React, { useState, useMemo } from 'react';
import { InspectionRecord, CurrentUser } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { WORKPLACES } from '../data/workplaces';
import { calculateDynamicMaxScore } from '../utils/scoreHelper';
import { computeFullInspectionScoring, isLightweightRecord } from '../utils/inspectionScoring';
import { APP_CONFIG, formatQuarterToDisplay, formatQuarterToInternal } from '../config';
import {
  normalizeInspectionScore,
  normalizeInspectionGrade,
  resolveWorkplaceInspectionGrade,
  isUnresolvedCriticalFinding,
  getWorkplaceGradeLabel
} from '../utils/inspectionGrade';
import { Trash2, Eye, Plus, Search, Calendar, CheckCircle, FileSpreadsheet, Trash, AlertCircle, Lock, Camera, Edit3, RefreshCw, History } from 'lucide-react';
import { isInspectionLocked } from '../utils/postCompletionUtils';
import PostCompletionEditModal from './PostCompletionEditModal';

interface InspectionListProps {
  inspections: InspectionRecord[];
  onSelectInspection: (record: InspectionRecord) => void;
  onNewInspection: () => void;
  onEditInspection: (id: string) => void;
  onDeleteInspection: (id: string) => void;
  currentUser?: CurrentUser | null;
  onRecordUpdated?: (record: InspectionRecord) => void;
}

/**
 * 점검 대장의 데스크톱 테이블 및 모바일 카드에서 사용할 최종점수 / 원점수 / 가점 / 감점 / 등급 정보를 안전하고 일관되게 추출합니다.
 * 점수 필드 우선순위:
 * 1) insp.finalScore (권위 있는 최종 저장 점수)
 * 2) scoring.rawFinalScore / scoring.finalScore (공식 scoring helper 결과)
 * 3) scoring.earnedScore / insp.earnedScore / insp.itemScore (레거시 fallback)
 */
function resolveInspectionDisplayScores(insp: InspectionRecord) {
  const scoring = computeFullInspectionScoring(insp);
  const isUnreliable = (insp as any).scoreReliable === false || (!scoring.isReliable && (insp as any).scoreReliable !== true);

  const normScore = scoring.normalizedScore !== null ? Math.round(scoring.normalizedScore) : 0;
  const rawGrade = insp.finalGrade || (insp as any).grade || scoring.finalGrade || (insp as any).scoreGrade || 'normal';
  const gradeVal = normalizeInspectionGrade(rawGrade) || 'normal';
  const gradeLabel = (insp as any).gradeLabel || scoring.gradeLabel || getWorkplaceGradeLabel(gradeVal);

  const finalScoreVal = (insp.finalScore !== undefined && insp.finalScore !== null)
    ? Number(insp.finalScore)
    : (scoring.rawFinalScore !== undefined && scoring.rawFinalScore !== null)
    ? Number(scoring.rawFinalScore)
    : (scoring.finalScore !== undefined && scoring.finalScore !== null)
    ? Number(scoring.finalScore)
    : Number(scoring.earnedScore ?? (insp as any).earnedScore ?? (insp as any).itemScore ?? 0);

  const rawScoreVal = scoring.earnedScore ?? (insp as any).earnedScore ?? (insp as any).itemScore ?? 0;
  const maxScoreVal = scoring.applicableMaxScore || (insp as any).applicableMaxScore || 400;

  const bonusScore = Number(insp.officerBonusScore ?? 0);
  const deductionScore = Number(insp.deductionScore ?? 0);
  const hasBonusOrDeduction = bonusScore > 0 || deductionScore > 0 || (finalScoreVal !== rawScoreVal);

  return {
    scoring,
    isUnreliable,
    normScore,
    gradeVal,
    gradeLabel,
    finalScoreVal,
    rawScoreVal,
    maxScoreVal,
    bonusScore,
    deductionScore,
    hasBonusOrDeduction
  };
}

export default function InspectionList({
  inspections,
  onSelectInspection,
  onNewInspection,
  onEditInspection,
  onDeleteInspection,
  currentUser,
  onRecordUpdated
}: InspectionListProps) {
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedQuarter, setSelectedQuarter] = useState<string>('전체');
  const [selectedStatus, setSelectedStatus] = useState<string>('전체');
  const [postEditRecord, setPostEditRecord] = useState<InspectionRecord | null>(null);

  // 컴포넌트 마운트 및 주요 필터 변경에 대응하는 로깅 진행
  React.useEffect(() => {
    logEvent('LIST', 'InspectionList component initiated/rendered', {
      searchTerm,
      selectedQuarter,
      selectedStatus
    });
  }, [searchTerm, selectedQuarter, selectedStatus]);

  // 등급 통계치 수치 계산
  const stats = useMemo(() => {
    logFunctionCall('statsCalculation');
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    const total = safeInspections.length;
    const writing = safeInspections.filter(i => i && i.status === '작성중').length;
    const completed = safeInspections.filter(i => i && i.status === '완료').length;
    const rejected = safeInspections.filter(i => i && i.status === '반려').length;

    return { total, writing, completed, rejected };
  }, [inspections]);

  // 대수 분기 필터링 목록 동적 추출
  const availableQuarters = useMemo(() => {
    logFunctionCall('extractAvailableQuarters');
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    const qs = safeInspections.map(i => i && i.quarter).filter(Boolean);
    return ['전체', ...Array.from(new Set(qs))];
  }, [inspections]);

  // 실 필터링 수용
  const filteredInspections = useMemo(() => {
    logFunctionCall('filterInspectionsList');
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    return safeInspections.filter(insp => {
      if (!insp) return false;
      // 1. 사업장명 서치
      const matchesSearch = (insp.workplaceName || '')
        .toLowerCase()
        .includes(searchTerm.toLowerCase());
        
      // 2. 분기 매칭
      const matchesQuarter =
        selectedQuarter === '전체' ||
        insp.quarter === selectedQuarter ||
        formatQuarterToDisplay(insp.quarter) === formatQuarterToDisplay(selectedQuarter) ||
        formatQuarterToInternal(insp.quarter) === formatQuarterToInternal(selectedQuarter);
        
      // 3. 상태 대조
      const matchesStatus =
        selectedStatus === '전체' || insp.status === selectedStatus;

      return matchesSearch && matchesQuarter && matchesStatus;
    });
  }, [inspections, searchTerm, selectedQuarter, selectedStatus]);

  return (
    <div id="inspections-list-view" className="space-y-6 no-print">
      
      {/* 4분할 시각통계 현황 배지 */}
      <div id="stats-dashboard-cards" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        
        {/* 전체 */}
        <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-100 flex items-center justify-between transition-all hover:scale-101 hover:shadow-md">
          <div>
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-widest block">전체 점검건수</span>
            <strong className="text-2xl font-black text-slate-800 font-mono mt-1 block">
              {stats.total}<span className="text-sm font-normal text-slate-400"> 건</span>
            </strong>
          </div>
          <div className="w-11 h-11 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center">
            <Search className="w-5 h-5 text-slate-600 block" />
          </div>
        </div>

        {/* 작성중 */}
        <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-100 flex items-center justify-between transition-all hover:scale-101 hover:shadow-md">
          <div>
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-widest block">작성중</span>
            <strong className="text-2xl font-black text-amber-500 font-mono mt-1 block">
              {stats.writing}<span className="text-sm font-normal text-slate-400"> 건</span>
            </strong>
          </div>
          <div className="w-11 h-11 bg-amber-50 border border-amber-100 rounded-xl flex items-center justify-center">
            <Calendar className="w-5 h-5 text-amber-500" />
          </div>
        </div>

        {/* 완료 */}
        <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-100 flex items-center justify-between transition-all hover:scale-101 hover:shadow-md">
          <div>
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-widest block">완료 건수</span>
            <strong className="text-2xl font-black text-emerald-500 font-mono mt-1 block">
              {stats.completed}<span className="text-sm font-normal text-slate-400"> 건</span>
            </strong>
          </div>
          <div className="w-11 h-11 bg-emerald-50 border border-emerald-100 rounded-xl flex items-center justify-center">
            <CheckCircle className="w-5 h-5 text-emerald-500" />
          </div>
        </div>

        {/* 반려 */}
        <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-100 flex items-center justify-between transition-all hover:scale-101 hover:shadow-md">
          <div>
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-widest block">반려 건수</span>
            <strong className="text-2xl font-black text-rose-500 font-mono mt-1 block">
              {stats.rejected}<span className="text-sm font-normal text-slate-400"> 건</span>
            </strong>
          </div>
          <div className="w-11 h-11 bg-rose-50 border border-rose-100 rounded-xl flex items-center justify-center">
            <AlertCircle className="w-5 h-5 text-rose-500" />
          </div>
        </div>

      </div>

      {/* 조작 및 서치 가이트 */}
      <div className="flex flex-col md:flex-row gap-4 items-center justify-between bg-white p-4 rounded-2xl border border-slate-100 shadow-sm">
        
        {/* 필터 세트 */}
        <div className="flex flex-wrap gap-3 items-center w-full md:w-auto">
          {/* 검색어 */}
          <div className="relative w-full sm:w-56">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              id="input-search-workplace"
              type="text"
              placeholder="사업장명 입력..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-medium"
            />
          </div>

          {/* 분기 셀렉트 */}
          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs text-slate-400 whitespace-nowrap">분기:</span>
            <select
              id="select-filter-quarter"
              value={selectedQuarter}
              onChange={(e) => setSelectedQuarter(e.target.value)}
              className="py-2 px-3 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-medium min-w-[120px]"
            >
              {availableQuarters.map(q => (
                <option key={q} value={q}>{q === '전체' ? '전체' : formatQuarterToDisplay(q)}</option>
              ))}
            </select>
          </div>

          {/* 상태 셀렉트 */}
          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs text-slate-400 whitespace-nowrap">상태:</span>
            <select
              id="select-filter-status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="py-2 px-3 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-indigo-600 transition-all font-medium min-w-[100px]"
            >
              <option value="전체">전체 상태</option>
              <option value="작성중">작성중</option>
              <option value="완료">완료</option>
              <option value="반려">반려</option>
            </select>
          </div>
        </div>

        {/* 신규 생성 대리 타격 (site 권한인 경우 비표시) */}
        {currentUser?.role !== 'site' && (
          <button
            id="btn-trigger-new-inspection"
            onClick={onNewInspection}
            className="w-full md:w-auto py-2.5 px-4.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold tracking-tight transition-all flex items-center justify-center gap-2 shadow-sm uppercase cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            신규 점검 생성
          </button>
        )}

      </div>

      {/* 리스트 테이블 */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        {/* 데스크톱 전용 테이블 구조 */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-slate-600 text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[10px] text-slate-400 uppercase font-black tracking-wider">
                <th className="py-4.5 px-5">사업장명</th>
                <th className="py-4.5 px-3">점검일자</th>
                <th className="py-4.5 px-3">평가분기</th>
                <th className="py-4.5 px-3">점검자(정)</th>
                <th className="py-4.5 px-3">최종점수 / 등급</th>
                <th className="py-4.5 px-3">진행상태</th>
                <th className="py-4.5 px-5 text-right">상세조작</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredInspections.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-16 text-center text-slate-400 font-medium">
                    <p className="text-sm">부하되는 점검 이력이 전무합니다.</p>
                    <p className="text-[11px] text-slate-400 mt-1">검색 조건 또는 분기 설정을 확인하거나 새로운 인스펙션을 발족하십시오.</p>
                  </td>
                </tr>
              ) : (
                filteredInspections.map(insp => {
                  return (
                    <tr
                      id={`row-inspection-${insp.id}`}
                      key={insp.id}
                      className="hover:bg-slate-50/50 transition-colors"
                    >
                      <td className="py-4 px-5 font-bold text-slate-800">{insp.workplaceName}</td>
                      <td className="py-4 px-3 font-mono text-slate-500 font-medium">{insp.date}</td>
                      <td className="py-4 px-3 text-slate-500 font-semibold">{formatQuarterToDisplay(insp.quarter)}</td>
                      <td className="py-4 px-3 text-slate-700 font-medium">{insp.inspectorPrimary}</td>
                      <td className="py-4 px-3 font-bold text-slate-800">
                        {insp.status === '작성중' ? (
                          <span className="text-slate-400 font-medium italic">작성중...</span>
                        ) : (
                          (() => {
                            const {
                              isUnreliable,
                              normScore,
                              gradeVal,
                              gradeLabel,
                              finalScoreVal,
                              rawScoreVal,
                              maxScoreVal,
                              bonusScore,
                              deductionScore,
                              hasBonusOrDeduction
                            } = resolveInspectionDisplayScores(insp);

                            if (isUnreliable) {
                              return (
                                <span className="text-slate-400 font-medium italic text-xs">
                                  점수 확인 필요
                                </span>
                              );
                            }

                            return (
                              <div className="flex flex-col gap-0.5">
                                <span className={`font-bold ${
                                  gradeVal === 'excellent' ? 'text-emerald-600' : gradeVal === 'normal' ? 'text-amber-500' : 'text-rose-600'
                                }`}>
                                  환산 {normScore}점 ({gradeLabel})
                                </span>
                                {maxScoreVal > 0 && (
                                  <div className="flex flex-col">
                                    <span className="text-[11px] font-semibold text-slate-700 font-mono">
                                      {hasBonusOrDeduction ? `최종 ${finalScoreVal} / ${maxScoreVal}점` : `점수 ${finalScoreVal} / ${maxScoreVal}점`}
                                    </span>
                                    {hasBonusOrDeduction && (
                                      <span
                                        className="text-[10px] text-slate-400 font-mono tracking-tight"
                                        title={`체크리스트 원점수 ${rawScoreVal}점${bonusScore > 0 ? ` · 직책자 가점 +${bonusScore}점` : ''}${deductionScore > 0 ? ` · 재해 감점 -${deductionScore}점` : ''}`}
                                      >
                                        원점수 {rawScoreVal}점{bonusScore > 0 ? ` (+${bonusScore})` : ''}{deductionScore > 0 ? ` (-${deductionScore})` : ''}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })()
                        )}
                      </td>
                      <td className="py-4 px-3">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                          insp.status === '완료'
                            ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                            : insp.status === '반려'
                            ? 'text-rose-700 bg-rose-50 border-rose-200'
                            : 'text-amber-700 bg-amber-50 border-amber-200'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            insp.status === '완료' ? 'bg-emerald-500' : insp.status === '반려' ? 'bg-rose-500' : 'bg-amber-500'
                          }`}></span>
                          {insp.status}
                        </span>
                      </td>
                      <td className="py-4 px-5 text-right flex items-center justify-end gap-2.5">
                        
                        {/* 뷰 보고서 */}
                        <button
                          id={`btn-list-view-${insp.id}`}
                          onClick={() => onSelectInspection(insp)}
                          className="p-1 px-2 hover:bg-indigo-50 hover:text-indigo-600 text-slate-400 rounded-lg border border-slate-200/80 hover:border-indigo-100 transition-all font-medium text-[11px] flex items-center gap-1 cursor-pointer"
                          title="보고서 인쇄"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          인쇄
                        </button>

                        {/* 완료기록 사후보완 또는 일반 편집 */}
                        {isInspectionLocked(insp) ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              id={`btn-list-postedit-${insp.id}`}
                              onClick={() => setPostEditRecord(insp)}
                              className="p-1 px-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg border border-indigo-200 transition-all text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                              title="완료기록 사후보완 (사업장 변경, 사진, 오탈자, 개정)"
                            >
                              <Lock className="w-3.5 h-3.5 text-indigo-600" />
                              사후보완
                            </button>
                            <button
                              id={`btn-list-edit-direct-${insp.id}`}
                              onClick={() => onEditInspection(insp.id)}
                              className="p-1 px-1.5 hover:bg-slate-100 text-slate-600 rounded-lg border border-slate-200 transition-all text-[11px] font-medium cursor-pointer"
                              title="점검표 상세 열기"
                            >
                              열기
                            </button>
                          </div>
                        ) : (
                          <button
                            id={`btn-list-edit-${insp.id}`}
                            onClick={() => onEditInspection(insp.id)}
                            className="p-1 px-2 hover:bg-slate-100 text-slate-600 rounded-lg border border-slate-200 transition-all text-[11px] font-medium cursor-pointer"
                          >
                            {currentUser?.role === 'site' ? '조회' : '편집'}
                          </button>
                        )}

                        {/* 소거 삭제 (site 권한인 경우 비표시) */}
                        {currentUser?.role !== 'site' && (
                          <button
                            id={`btn-list-delete-${insp.id}`}
                            onClick={() => {
                              if (confirm(`${insp.workplaceName}의 점검 기록을 영구히 소거하시겠습니까?`)) {
                                onDeleteInspection(insp.id);
                              }
                            }}
                            className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg hover:border-rose-100 border border-transparent transition-all cursor-pointer"
                            title="기록 소거"
                          >
                            <Trash className="w-3.5 h-3.5" />
                          </button>
                        )}

                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 모바일 전용 카드형 리스트 구조 */}
        <div className="block md:hidden divide-y divide-slate-100">
          {filteredInspections.length === 0 ? (
            <div className="py-16 px-4 text-center text-slate-400 font-medium">
              <AlertCircle className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-bold text-slate-700">부하되는 점검 이력이 전무합니다.</p>
              <p className="text-[11px] text-slate-400 mt-1">검색 조건 또는 분기 설정을 확인하거나 새로운 인스펙션을 발족하십시오.</p>
            </div>
          ) : (
            filteredInspections.map(insp => {
              const scoring = computeFullInspectionScoring(insp);
              const displayScore = scoring.normalizedScore !== null ? Math.round(scoring.normalizedScore) : 0;

              return (
                <div 
                  key={insp.id} 
                  id={`card-inspection-${insp.id}`}
                  className="p-4 hover:bg-slate-50/50 transition-colors flex flex-col gap-2.5 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-[13px] text-slate-800 font-black truncate">{insp.workplaceName}</strong>
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border shrink-0 ${
                      insp.status === '완료'
                        ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                        : insp.status === '반려'
                        ? 'text-rose-700 bg-rose-50 border-rose-200'
                        : 'text-amber-700 bg-amber-50 border-amber-200'
                    }`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${
                        insp.status === '완료' ? 'bg-emerald-500' : insp.status === '반려' ? 'bg-rose-500' : 'bg-amber-500'
                      }`}></span>
                      {insp.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px] text-slate-500 font-medium font-sans border-t border-slate-50 pt-2">
                    <div>
                      <span className="text-slate-400 mr-1.5">점검일자:</span>
                      <span className="font-mono text-slate-700 font-bold">{insp.date}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 mr-1.5">평가분기:</span>
                      <span className="text-slate-700 font-bold">{formatQuarterToDisplay(insp.quarter)}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 mr-1.5">점검자(정):</span>
                      <span className="text-slate-700 font-bold">{insp.inspectorPrimary}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 mr-1.5">점수/등급:</span>
                      <span>
                        {insp.status === '작성중' ? (
                          <span className="text-slate-400 font-medium italic">작성중...</span>
                        ) : (() => {
                          const {
                            isUnreliable,
                            normScore,
                            gradeVal,
                            gradeLabel,
                            finalScoreVal,
                            rawScoreVal,
                            maxScoreVal,
                            bonusScore,
                            deductionScore,
                            hasBonusOrDeduction
                          } = resolveInspectionDisplayScores(insp);

                          if (isUnreliable) {
                            return (
                              <span className="text-slate-400 font-medium italic text-xs">
                                점수 확인 필요
                              </span>
                            );
                          }

                          return (
                            <span className="inline-flex flex-col align-top">
                              <span className={`font-bold ${
                                gradeVal === 'excellent' ? 'text-emerald-600' : gradeVal === 'normal' ? 'text-amber-500' : 'text-rose-600'
                              }`}>
                                환산 {normScore}점 ({gradeLabel})
                              </span>
                              {maxScoreVal > 0 && (
                                <span className="text-[10px] text-slate-500 font-mono mt-0.5">
                                  <span className="font-semibold text-slate-700">
                                    {hasBonusOrDeduction ? `최종 ${finalScoreVal}/${maxScoreVal}점` : `점수 ${finalScoreVal}/${maxScoreVal}점`}
                                  </span>
                                  {hasBonusOrDeduction && (
                                    <span className="text-slate-400 ml-1">
                                      (원점수 {rawScoreVal}점{bonusScore > 0 ? ` +${bonusScore}` : ''}{deductionScore > 0 ? ` -${deductionScore}` : ''})
                                    </span>
                                  )}
                                </span>
                              )}
                            </span>
                          );
                        })()}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 mt-1">
                    <button
                      type="button"
                      onClick={() => onSelectInspection(insp)}
                      className="flex-1 max-w-[100px] h-9 hover:bg-indigo-50 hover:text-indigo-600 text-slate-500 rounded-xl border border-slate-200 hover:border-indigo-100 transition-all font-bold text-[11px] flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      인쇄
                    </button>
                    {isInspectionLocked(insp) ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setPostEditRecord(insp)}
                          className="flex-1 max-w-[90px] h-9 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl border border-indigo-200 transition-all text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer"
                          title="완료기록 사후보완"
                        >
                          <Lock className="w-3.5 h-3.5 text-indigo-600" />
                          사후보완
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditInspection(insp.id)}
                          className="flex-1 max-w-[65px] h-9 hover:bg-slate-100 text-slate-600 rounded-xl border border-slate-200 transition-all text-[11px] font-bold flex items-center justify-center cursor-pointer"
                          title="점검표 상세 열기"
                        >
                          열기
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onEditInspection(insp.id)}
                        className="flex-1 max-w-[100px] h-9 hover:bg-slate-100 text-slate-600 rounded-xl border border-slate-200 transition-all text-[11px] font-bold flex items-center justify-center cursor-pointer"
                      >
                        {currentUser?.role === 'site' ? '조회' : '편집'}
                      </button>
                    )}
                    {currentUser?.role !== 'site' && (
                      <button
                        type="button"
                        onClick={() => {
                          if (confirm(`${insp.workplaceName}의 점검 기록을 영구히 소거하시겠습니까?`)) {
                            onDeleteInspection(insp.id);
                          }
                        }}
                        className="w-9 h-9 flex items-center justify-center text-rose-500 hover:bg-rose-50 rounded-xl border border-transparent hover:border-rose-100 transition-all cursor-pointer"
                        title="기록 소거"
                      >
                        <Trash className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 페이지네이션 또는 총합계 표식 하단정보 바 */}
        <div className="bg-slate-50/50 px-5 py-3.5 border-t border-slate-100 flex justify-between items-center text-slate-400 text-[11px]">
          <span>전체 필터된 내역계: <strong>{filteredInspections.length}</strong> / <strong>{inspections.length}</strong> 건</span>
          <span>오프라인 스토리지 동기화 라이브: standard localStorage persistent</span>
        </div>

      </div>

      {/* 완료기록 사후보완 모달 */}
      {postEditRecord && (
        <PostCompletionEditModal
          isOpen={Boolean(postEditRecord)}
          onClose={() => setPostEditRecord(null)}
          record={postEditRecord}
          currentUser={{
            uid: currentUser?.id || 'user',
            name: currentUser?.name || '안전관리자',
            role: currentUser?.role
          }}
          onRecordUpdated={updated => {
            if (onRecordUpdated) onRecordUpdated(updated);
            setPostEditRecord(updated);
          }}
          onOpenFullEditor={recordToEdit => {
            if (onRecordUpdated) onRecordUpdated(recordToEdit);
            onEditInspection(recordToEdit.id);
          }}
        />
      )}
    </div>
  );
}
