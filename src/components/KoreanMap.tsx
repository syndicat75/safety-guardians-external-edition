/**
 * @file KoreanMap.tsx
 * @description 등록된 전국 사업장을 경인권역, 북부권역, 중부권역, 남부권역으로 구조화하여 분류하고,
 *             사업장 목록과 안전 등급 현황을 통일된 점수 환산/중대위험 강등 규격에 따라 표출하는 인터랙티브 보드입니다.
 */

import { getCompanyName } from '../config/companyBranding';
import React, { useState, useMemo, useEffect } from 'react';
import { WORKPLACES } from '../data/workplaces';
import { InspectionRecord } from '../types';
import { calculateDynamicMaxScore } from '../utils/scoreHelper';
import { computeFullInspectionScoring, isLightweightRecord } from '../utils/inspectionScoring';
import { logFunctionCall, logEvent } from '../utils/logger';
import {
  resolveWorkplaceInspectionGrade,
  normalizeInspectionScore,
  normalizeInspectionGrade,
  isInspectionCompletedStatus,
  resolveUnifiedWorkplaceGrade,
  isUnresolvedCriticalFinding,
  getWorkplaceGradeReason,
  getWorkplaceGradeBadgeStyle,
  getWorkplaceGradeLabel,
  WorkplaceInspectionGrade,
  logWorkplaceGradeDiagnosis,
  logRegionalGradeSummary,
  INSPECTION_GRADE_POLICY
} from '../utils/inspectionGrade';
import {
  MapPin,
  Phone,
  FileText,
  CheckCircle2,
  ShieldAlert,
  BadgeInfo,
  LayoutGrid,
  Award,
  RefreshCw,
  AlertTriangle,
  ShieldCheck,
  Check,
  X
} from 'lucide-react';

interface KoreanMapProps {
  /**
   * 전체 사업장의 안전 보건 점검 이력 대장 기록 집합입니다.
   */
  inspections: InspectionRecord[];
  /**
   * 지도 및 목록에서 보고서 출력을 원할 시 상위 스크린으로 인계 연동하는 액션 리스너입니다.
   */
  onSelectInspection: (record: InspectionRecord) => void;
  /**
   * 등급 재계산 후 상위 state 업데이트 콜백 (옵션)
   */
  onUpdateInspectionGrade?: (updatedRecords: InspectionRecord[]) => void;
}

/**
 * 29개 사업장의 실물 대장과 상태별 등급 카드를 4대 권역(경인, 북부, 중부, 남부)별 리스트 패널 구조로
 * 시각화하여 사업장 일체 분석과 연동 출력을 신속 지원하는 인터랙티브 가속화 보드입니다.
 */
export default function KoreanMap({ inspections, onSelectInspection, onUpdateInspectionGrade }: KoreanMapProps) {
  logFunctionCall('KoreanMap.render');

  // 1. 상태 변수 정의
  const [selectedRegion, setSelectedRegion] = useState<string>('전체');
  const [selectedGrade, setSelectedGrade] = useState<string>('전체');
  const [selectedWpId, setSelectedWpId] = useState<string | null>(null);

  // 등급 재계산 모달 상태
  const [isRecalcModalOpen, setIsRecalcModalOpen] = useState<boolean>(false);
  const [recalcSuccessMsg, setRecalcSuccessMsg] = useState<string | null>(null);

  /**
   * 가용 사업장별 최종 기재 완료 상태와 등급 마킹용 구조 정보 결합 메모 라이저입니다.
   */
  const workplaceStatusMap = useMemo(() => {
    logFunctionCall('KoreanMap.workplaceStatusMap');
    const mapping: Record<string, {
      latestItem: InspectionRecord | null;
      grade: WorkplaceInspectionGrade;
      gradeLabel: string;
      score: number | null;
      earnedScore: number;
      finalScore: number;
      applicableMaxScore: number;
      isCompleted: boolean;
      isExcluded: boolean;
      hasUnresolvedCritical: boolean;
      unresolvedCriticalCount: number;
      isDowngraded: boolean;
      downgradeReason: string | null;
      badgeStyle: any;
    }> = {};

    WORKPLACES.forEach(wp => {
      const wpInsps = (inspections || [])
        .filter(i => i && (i.workplaceId === wp.id || i.siteId === wp.id))
        .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

      const completedInsps = wpInsps.filter(i => isInspectionCompletedStatus(i?.status));
      const latestCompleted = completedInsps[0] || null;
      const latestAny = wpInsps[0] || null;

      if (latestCompleted) {
        const scoring = computeFullInspectionScoring(latestCompleted);
        const unified = resolveUnifiedWorkplaceGrade(latestCompleted);

        const normScore = scoring.normalizedScore !== null && scoring.normalizedScore !== undefined
          ? scoring.normalizedScore
          : unified.normalizedScore;

        const grade = (normalizeInspectionGrade(scoring.finalGrade) || unified.grade || 'normal') as WorkplaceInspectionGrade;
        const gradeLabel = scoring.gradeLabel || unified.gradeLabel || getWorkplaceGradeLabel(grade);
        const badgeStyle = getWorkplaceGradeBadgeStyle(grade);

        const unresolvedCriticalCount = scoring.unresolvedCriticalFindingCount > 0 
          ? scoring.unresolvedCriticalFindingCount 
          : (unified.isDowngraded ? 1 : 0);
        const hasUnresolvedCritical = unresolvedCriticalCount > 0;

        const finalScoreVal = scoring.rawFinalScore ?? (latestCompleted.finalScore !== undefined ? Number(latestCompleted.finalScore) : scoring.earnedScore);

        logWorkplaceGradeDiagnosis({
          workplaceId: wp.id,
          inspectionId: latestCompleted.id,
          quarterKey: latestCompleted.quarter,
          isCompleted: true,
          score: normScore,
          unresolvedCriticalFindingCount: unresolvedCriticalCount
        });

        mapping[wp.id] = {
          latestItem: latestCompleted,
          grade,
          gradeLabel,
          score: normScore,
          earnedScore: scoring.earnedScore,
          finalScore: finalScoreVal,
          applicableMaxScore: scoring.applicableMaxScore,
          isCompleted: true,
          isExcluded: false,
          hasUnresolvedCritical,
          unresolvedCriticalCount,
          isDowngraded: scoring.criticalOverrideApplied || unified.isDowngraded,
          downgradeReason: scoring.criticalOverrideReason || unified.downgradeReason,
          badgeStyle
        };
      } else {
        const isExcluded = (latestAny?.status as string) === '점검제외' || (latestAny?.status as string) === 'excluded';
        const grade: WorkplaceInspectionGrade = isExcluded ? 'excluded' : 'notInspected';
        const badgeStyle = getWorkplaceGradeBadgeStyle(grade);

        mapping[wp.id] = {
          latestItem: latestAny,
          grade,
          gradeLabel: getWorkplaceGradeLabel(grade),
          score: null,
          earnedScore: 0,
          finalScore: 0,
          applicableMaxScore: 0,
          isCompleted: false,
          isExcluded,
          hasUnresolvedCritical: false,
          unresolvedCriticalCount: 0,
          isDowngraded: false,
          downgradeReason: null,
          badgeStyle
        };
      }
    });

    return mapping;
  }, [inspections]);

  /**
   * 필터링(권역 및 점검 등급)에 부합하는 사업장 목록 추출
   */
  const filteredWorkplaces = useMemo(() => {
    logFunctionCall('KoreanMap.filteredWorkplaces');
    return WORKPLACES.filter(wp => {
      // 1. 권역 범위 필터
      if (selectedRegion !== '전체' && wp.region !== selectedRegion) return false;

      // 2. 등급 일치 필터
      if (selectedGrade !== '전체') {
        const info = workplaceStatusMap[wp.id];
        if (!info) return false;

        if (selectedGrade === '우수' && info.grade !== 'excellent') return false;
        if (selectedGrade === '보통' && info.grade !== 'normal') return false;
        if (selectedGrade === '미흡' && info.grade !== 'poor') return false;
        if (selectedGrade === '미점검' && info.grade !== 'notInspected') return false;
        if (selectedGrade === '점검 제외' && info.grade !== 'excluded') return false;
      }

      return true;
    });
  }, [selectedRegion, selectedGrade, workplaceStatusMap]);

  // 선택된 사업장 정보
  const activeWorkplace = useMemo(() => {
    if (!selectedWpId) return null;
    return WORKPLACES.find(w => w.id === selectedWpId) || null;
  }, [selectedWpId]);

  const activeStatusInfo = useMemo(() => {
    if (!selectedWpId) return null;
    return workplaceStatusMap[selectedWpId] || null;
  }, [selectedWpId, workplaceStatusMap]);

  const REGION_KEYS = ['경인권역', '북부권역', '중부권역', '남부권역'];

  /**
   * 권역 내의 공장들이 가진 평균 점수 및 등급별 분포 집계
   */
  const getRegionBriefStats = (regionName: string) => {
    logFunctionCall('KoreanMap.getRegionBriefStats', { regionName });
    const matchWps = WORKPLACES.filter(w => w.region === regionName);
    let completedCount = 0;
    let totalScore = 0;
    let excellentCount = 0;
    let normalCount = 0;
    let poorCount = 0;
    let notInspectedCount = 0;
    let excludedCount = 0;

    matchWps.forEach(wp => {
      const info = workplaceStatusMap[wp.id];
      if (info) {
        if (info.grade === 'excellent') excellentCount++;
        else if (info.grade === 'normal') normalCount++;
        else if (info.grade === 'poor') poorCount++;
        else if (info.grade === 'excluded') excludedCount++;
        else notInspectedCount++;

        if (info.isCompleted && info.score !== null) {
          completedCount++;
          totalScore += info.score;
        }
      }
    });

    const avg = completedCount > 0 ? Math.round(totalScore / completedCount) : null;

    logRegionalGradeSummary({
      regionId: regionName,
      completedCount,
      excellentCount,
      normalCount,
      poorCount,
      notInspectedCount,
      excludedCount,
      averageScore: avg
    });

    return {
      total: matchWps.length,
      inspected: completedCount,
      avgScore: avg,
      excellentCount,
      normalCount,
      poorCount,
      notInspectedCount,
      excludedCount
    };
  };

  const getRegionThemeClasses = (regionName: string) => {
    switch (regionName) {
      case '경인권역':
        return { text: 'text-emerald-700', bg: 'bg-emerald-50 border-emerald-100', dot: 'bg-emerald-500' };
      case '북부권역':
        return { text: 'text-blue-700', bg: 'bg-blue-50 border-blue-100', dot: 'bg-blue-500' };
      case '중부권역':
        return { text: 'text-amber-700', bg: 'bg-amber-50 border-amber-100', dot: 'bg-amber-500' };
      case '남부권역':
        return { text: 'text-rose-700', bg: 'bg-rose-50 border-rose-100', dot: 'bg-rose-500' };
      default:
        return { text: 'text-slate-700', bg: 'bg-slate-50 border-slate-200', dot: 'bg-slate-500' };
    }
  };

  // 등급 재계산 데이터 집계
  const recalcPreviewList = useMemo(() => {
    return WORKPLACES.map(wp => {
      const info = workplaceStatusMap[wp.id];
      const rec = info?.latestItem;
      const currentSavedGrade = rec?.finalGrade || 'N/A';
      const resolvedGradeLabel = info?.gradeLabel || '미점검';

      return {
        wpId: wp.id,
        name: wp.name,
        region: wp.region,
        score: info?.score ?? null,
        currentSavedGrade,
        newGrade: resolvedGradeLabel,
        isChanged: currentSavedGrade !== resolvedGradeLabel && info?.isCompleted,
        isDowngraded: info?.isDowngraded || false,
        downgradeReason: info?.downgradeReason || null,
        isCompleted: info?.isCompleted || false
      };
    });
  }, [workplaceStatusMap]);

  // 재계산 확정 실행
  const handleConfirmRecalculation = () => {
    logEvent('ADMIN_GRADE_RECALCULATE', 'Admin confirmed workplace grade recalculation');
    
    // 만약 상위 handler 전달되었으면 호출
    if (onUpdateInspectionGrade && Array.isArray(inspections)) {
      const updated = inspections.map(rec => {
        if (rec.status === '완료') {
          const computedMax = calculateDynamicMaxScore(rec.items);
          const normScore = normalizeInspectionScore(rec.finalScore, computedMax);
          const hasUnresolvedCritical = (rec.items || []).some(isUnresolvedCriticalFinding);
          const newGrade = resolveWorkplaceInspectionGrade({
            score: normScore,
            isCompleted: true,
            isExcluded: false,
            hasUnresolvedCriticalFinding: hasUnresolvedCritical
          });

          return {
            ...rec,
            finalScore: normScore ?? rec.finalScore,
            finalGrade: getWorkplaceGradeLabel(newGrade)
          };
        }
        return rec;
      });
      onUpdateInspectionGrade(updated);
    }

    setIsRecalcModalOpen(false);
    setRecalcSuccessMsg('전국 사업장 종합등급 재계산 및 정규화가 완료되었습니다.');
    setTimeout(() => setRecalcSuccessMsg(null), 4000);
  };

  useEffect(() => {
    logEvent('REGIONAL_LIST_VIEW', 'KoreanMap loaded', { selectedRegion, selectedGrade });
  }, [selectedRegion, selectedGrade]);

  return (
    <div id="gis-list-view" className="grid grid-cols-1 lg:grid-cols-12 gap-6 w-full">
      
      {recalcSuccessMsg && (
        <div className="lg:col-span-12 bg-emerald-500 text-white font-bold p-4 rounded-2xl shadow-md flex items-center justify-between animate-fade-in">
          <div className="flex items-center gap-2">
            <Check className="w-5 h-5" />
            <span>{recalcSuccessMsg}</span>
          </div>
          <button onClick={() => setRecalcSuccessMsg(null)} className="hover:opacity-80">
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* 1. 좌측 영역: 필터 및 사업장 프로필 카드 */}
      <div className="lg:col-span-4 flex flex-col gap-6 bg-white p-6 rounded-3xl shadow-sm border border-slate-200/80">
        <div className="flex justify-between items-start">
          <div>
            <h3 className="text-xl md:text-2xl font-bold text-slate-800 tracking-tight flex items-center gap-2">
              <span className="w-2.5 h-5 bg-indigo-600 rounded-full inline-block"></span>
              사업장 안전 현황판
            </h3>
            <p className="text-[13px] md:text-[14px] text-slate-500 mt-1.5 leading-relaxed">
              100점 환산 점수 및 미조치 중대위험 항목 반영 통일 등급 체계 적용
            </p>
          </div>

          {/* 등급 재계산 버튼 (관리자용) */}
          <button
            id="btn-admin-recalc-grades"
            onClick={() => setIsRecalcModalOpen(true)}
            title="통일 등급 산정 기준에 따라 점수 및 등급을 재계산합니다"
            className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs rounded-xl transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-indigo-600" />
            <span>등급 재계산</span>
          </button>
        </div>

        {/* 필터 구조 */}
        <div className="space-y-5">
          <div>
            <label className="text-[13.5px] font-bold text-slate-700 block mb-2">권역 필터</label>
            <div className="flex flex-wrap gap-2">
              {['전체', '경인권역', '북부권역', '중부권역', '남부권역'].map(reg => (
                <button
                  id={`btn-filter-reg-${reg}`}
                  key={reg}
                  onClick={() => { setSelectedRegion(reg); setSelectedWpId(null); }}
                  className={`flex-1 min-w-[58px] text-[13.5px] md:text-[14.5px] font-semibold h-[42px] rounded-xl border text-center transition-all duration-200 cursor-pointer ${
                    selectedRegion === reg
                      ? 'bg-indigo-600 border-indigo-600 text-white font-bold shadow-sm'
                      : 'border-slate-200 text-slate-700 bg-white hover:bg-slate-50'
                  }`}
                >
                  {reg.substring(0, 2)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="text-[13.5px] font-bold text-slate-700 block mb-2">점검 등급 필터</label>
            <div className="grid grid-cols-3 gap-2">
              {['전체', '우수', '보통', '미흡', '미점검', '점검 제외'].map(grd => (
                <button
                  id={`btn-filter-grd-${grd}`}
                  key={grd}
                  onClick={() => { setSelectedGrade(grd); setSelectedWpId(null); }}
                  className={`text-[12.5px] md:text-[13.5px] font-semibold h-[38px] rounded-xl border transition-all duration-200 cursor-pointer ${
                    selectedGrade === grd
                      ? 'bg-indigo-600 border-indigo-600 text-white font-bold shadow-sm'
                      : 'border-slate-200 text-slate-700 bg-white hover:bg-slate-50'
                  }`}
                >
                  {grd}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 심볼 등급 범례 패널 */}
        <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 space-y-2">
          <div className="text-[12px] font-bold text-slate-500 mb-1">통일 평가 등급 산정 기준</div>
          <div className="grid grid-cols-2 gap-2 text-[12px]">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span>
              <span className="font-bold text-slate-700">우수 (90점 이상)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block"></span>
              <span className="font-bold text-slate-700">보통 (80~89점)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block"></span>
              <span className="font-bold text-slate-700">미흡 (80점 미만)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
              <span className="font-semibold text-rose-700">중대위험 강등</span>
            </div>
          </div>
        </div>

        {/* 개별 선택 사업장 요약 정보 타일 */}
        {activeWorkplace ? (
          <div className="mt-auto transition-all duration-300 p-5 bg-indigo-50/40 rounded-2xl border border-indigo-100/70 relative">
            <div className="flex justify-between items-start gap-2">
              <div>
                <span className="text-[12px] font-extrabold uppercase tracking-wider text-indigo-700 bg-indigo-100/80 px-2.5 py-1 rounded-md">
                  {activeWorkplace.region}
                </span>
                <h4 className="text-lg font-bold text-slate-900 mt-2">{activeWorkplace.name}</h4>
              </div>

              {activeStatusInfo ? (
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <span className={`text-[13px] md:text-[14px] font-bold px-3 py-1.5 rounded-full border ${activeStatusInfo.badgeStyle.borderColor} ${activeStatusInfo.badgeStyle.textColor} ${activeStatusInfo.badgeStyle.bgColor}`}>
                    {activeStatusInfo.gradeLabel}
                    {activeStatusInfo.score !== null ? ` (환산 ${activeStatusInfo.score}점)` : ''}
                  </span>
                  {activeStatusInfo.score !== null && activeStatusInfo.applicableMaxScore > 0 && (
                    <span className="text-[11px] font-semibold text-slate-500 font-mono">
                      {activeStatusInfo.finalScore !== undefined && activeStatusInfo.finalScore !== activeStatusInfo.earnedScore
                        ? `원점수: ${activeStatusInfo.earnedScore}점 (최종 ${activeStatusInfo.finalScore} / ${activeStatusInfo.applicableMaxScore}점)`
                        : `원점수: ${activeStatusInfo.earnedScore} / ${activeStatusInfo.applicableMaxScore}점`}
                    </span>
                  )}

                  {activeStatusInfo.isDowngraded && (
                    <span className="flex items-center gap-1 text-[11px] font-bold text-rose-600 bg-rose-50 px-2 py-0.5 rounded-md border border-rose-200">
                      <AlertTriangle className="w-3 h-3 text-rose-500 shrink-0" />
                      <span>{activeStatusInfo.downgradeReason}</span>
                    </span>
                  )}
                </div>
              ) : (
                <span className="text-[13px] md:text-[14px] font-bold px-3 py-1.5 rounded-full border border-slate-200 bg-slate-100 text-slate-500 shrink-0">
                  미점검
                </span>
              )}
            </div>

            <div className="text-[13.5px] text-slate-600 space-y-2 mt-4.5 border-t border-slate-200/60 pt-3.5">
              <p className="flex items-center gap-2">
                <span className="text-slate-500 font-bold shrink-0">주소:</span>
                <span className="font-medium text-slate-800 truncate block max-w-[200px]" title={activeWorkplace.address}>{activeWorkplace.address}</span>
              </p>
              <p className="flex items-center gap-2">
                <Phone className="w-[15px] h-[15px] text-slate-400 shrink-0" />
                <span className="text-slate-800 font-semibold font-mono tabular-nums">{activeWorkplace.phone}</span>
              </p>
              {activeStatusInfo?.latestItem ? (
                <p className="flex items-center gap-2 text-slate-600">
                  <CheckCircle2 className="w-[15px] h-[15px] text-emerald-500 shrink-0" />
                  <span>최근 점검일: <strong className="font-semibold font-mono tabular-nums text-slate-800">{activeStatusInfo.latestItem.date}</strong> ({activeStatusInfo.latestItem.quarter})</span>
                </p>
              ) : null}
            </div>

            {/* 인쇄 및 세부 결재 출력 링크 */}
            {activeStatusInfo?.latestItem ? (
              <div className="mt-4.5 grid grid-cols-2 gap-3">
                <button
                  id={`btn-map-report-${activeWorkplace.id}`}
                  onClick={() => onSelectInspection(activeStatusInfo.latestItem!)}
                  className="w-full text-[13px] md:text-[14px] font-semibold py-2.5 px-4 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 focus:outline-none transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                >
                  <FileText className="w-[15px] h-[15px]" />
                  보고서 출력
                </button>
                <div className="text-[12px] text-slate-500 flex flex-col justify-center leading-tight">
                  <span className="font-bold text-slate-800">100점 환산점수: {activeStatusInfo.score ?? 'N/A'}점</span>
                  <span className="text-slate-500 text-[11px]">산출 등급: {activeStatusInfo.gradeLabel}</span>
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-slate-500 mt-3.5 text-center italic font-medium">점검 이력이 아직 등록되지 않았습니다.</p>
            )}
          </div>
        ) : (
          <div className="mt-auto p-6 rounded-2xl border border-dashed border-slate-200 flex flex-col items-center justify-center text-center">
            <LayoutGrid className="w-9 h-9 text-indigo-400 mb-2.5 animate-pulse" />
            <span className="text-[13px] md:text-[14px] text-slate-500 leading-relaxed font-semibold">
              우측 권역 리스트에서 사업장을 선택하시면 안전 보고 상세 지표가 즉각 정렬됩니다.
            </span>
          </div>
        )}
      </div>

      {/* 2. 우측 영역: 4대 권역 분할 리스트 */}
      <div className="lg:col-span-8 flex flex-col gap-6">
        
        {/* 권역별 Kanban 스플릿 리스트 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {REGION_KEYS.map(regionName => {
            const regionWorkplaces = filteredWorkplaces.filter(wp => wp.region === regionName);
            const totalInRegion = WORKPLACES.filter(wp => wp.region === regionName).length;
            const stats = getRegionBriefStats(regionName);
            const theme = getRegionThemeClasses(regionName);

            const isFaded = selectedRegion !== '전체' && selectedRegion !== regionName;

            return (
              <div
                id={`region-board-${regionName}`}
                key={regionName}
                className={`bg-white rounded-3xl p-5 border border-slate-200 flex flex-col transition-all duration-300 shadow-sm ${
                  isFaded ? 'opacity-40 hover:opacity-100 pointer-events-none hover:pointer-events-auto' : ''
                }`}
              >
                {/* 권역 서브 헤더 */}
                <div className="flex justify-between items-center pb-3 border-b border-slate-100 mb-3.5">
                  <div className="flex items-center gap-2">
                    <span className={`w-3 h-3 rounded-full ${theme.dot} animate-ring`}></span>
                    <h4 className="font-bold text-slate-800 text-base md:text-lg tracking-tight">{regionName}</h4>
                    <span className="text-[12px] md:text-[13px] px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold">
                      {regionWorkplaces.length} / {totalInRegion}
                    </span>
                  </div>
                  
                  {stats.avgScore !== null ? (
                    <div className="flex items-center gap-1.5 text-[12.5px] md:text-[13.5px]">
                      <Award className="w-[15px] h-[15px] text-indigo-600" />
                      <span className="text-slate-500 font-medium">평균:</span>
                      <strong className="text-indigo-600 font-bold font-mono tabular-nums">{stats.avgScore}점</strong>
                    </div>
                  ) : (
                    <span className="text-[12px] text-slate-400 italic font-medium">점검 완료 없음</span>
                  )}
                </div>

                {/* 해당 권역 사업장 목록 */}
                <div className="space-y-2.5 md:space-y-3 max-h-[310px] overflow-y-auto pr-1 scrollbar-thin scrollbar-thumb-slate-200">
                  {regionWorkplaces.length > 0 ? (
                    regionWorkplaces.map(wp => {
                      const info = workplaceStatusMap[wp.id];
                      const isSelected = selectedWpId === wp.id;
                      
                      const gradeLabel = info?.gradeLabel || '미점검';
                      const scoreLabel = info?.score !== null ? `${info?.score}점` : '';
                      const badgeClass = info?.badgeStyle
                        ? `${info.badgeStyle.bgColor} ${info.badgeStyle.borderColor} ${info.badgeStyle.textColor}`
                        : 'bg-slate-50 border-slate-200 text-slate-500';
                      const pointColor = info?.badgeStyle?.hexColor || '#9ca3af';

                      return (
                        <div
                          id={`wp-row-${wp.id}`}
                          key={wp.id}
                          onClick={() => {
                            logFunctionCall('KoreanMap.selectWorkplaceFromList', { wpId: wp.id, name: wp.name });
                            setSelectedWpId(wp.id);
                          }}
                          className={`group w-full text-left p-3.5 rounded-[14px] border transition-all duration-200 cursor-pointer flex justify-between items-center ${
                            isSelected
                              ? 'bg-indigo-50 border-indigo-400 shadow-sm ring-1 ring-indigo-400'
                              : 'border-slate-100 bg-white hover:bg-slate-50/70 hover:border-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span 
                              className="w-2.5 h-2.5 rounded-full shrink-0" 
                              style={{ backgroundColor: pointColor }}
                            ></span>
                            <div className="truncate">
                              <h5 className="text-[15px] md:text-[16px] font-bold text-slate-800 tracking-tight group-hover:text-indigo-600 transition-colors flex items-center gap-1.5">
                                <span>{wp.name.split(' ').slice(1).join(' ') || wp.name}</span>
                                {info?.isDowngraded && (
                                  <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0 inline" title={info.downgradeReason || '미조치 고위험 항목으로 인한 미흡 강등'} />
                                )}
                              </h5>
                              <span className="text-[12px] md:text-[13px] text-slate-500 font-medium block truncate max-w-[140px] sm:max-w-[180px] md:max-w-xs mt-0.5">
                                {wp.address}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 ml-2">
                            {scoreLabel && (
                              <span className="text-[13px] md:text-[14px] font-semibold font-mono tabular-nums text-slate-600">
                                {scoreLabel}
                              </span>
                            )}
                            <span className={`text-[12px] md:text-[13px] font-semibold px-2.5 py-1 min-h-[26px] flex items-center justify-center rounded-full border ${badgeClass}`}>
                              {gradeLabel}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div className="py-8 text-center text-[13px] text-slate-500 border border-dashed border-slate-100 rounded-2xl flex flex-col items-center justify-center">
                      <BadgeInfo className="w-5 h-5 text-slate-400 mb-1" />
                      <span>조건에 맞는 사업장이 없습니다.</span>
                    </div>
                  )}
                </div>

                {/* 권역 하단 요약 */}
                <div className="mt-auto pt-3 border-t border-slate-50 flex justify-between text-[12px] md:text-[13px] text-slate-500 font-semibold">
                  <span>총 {stats.total}개 중 {stats.inspected}개 완료</span>
                  <div className="flex gap-2">
                    {stats.excellentCount > 0 && <span className="text-emerald-600">우수 {stats.excellentCount}</span>}
                    {stats.normalCount > 0 && <span className="text-amber-600">보통 {stats.normalCount}</span>}
                    {stats.poorCount > 0 && <span className="text-rose-600">미흡 {stats.poorCount}</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 하단 집계 보고 요약 */}
        <div className="p-4 rounded-2xl text-xs flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 border bg-white border-slate-200/80 text-slate-600 shadow-sm">
          <span>전체 통합 결과: 필터 적용 <strong>{filteredWorkplaces.length}</strong> / 29개 사업장 목록 표출됨</span>
          <span className="text-slate-400 font-mono font-bold text-[10px]">
            {getCompanyName('SAFETY GUARDIANS')} 통일 등급 산정 엔진
          </span>
        </div>

      </div>

      {/* 등급 재계산 모달 */}
      {isRecalcModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-3xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden border border-slate-200 animate-scale-in">
            <div className="p-6 bg-slate-900 text-white flex justify-between items-center">
              <div>
                <h3 className="text-xl font-bold flex items-center gap-2">
                  <RefreshCw className="w-5 h-5 text-indigo-400" />
                  전국 사업장 종합등급 재계산 (통일 산정 기준)
                </h3>
                <p className="text-xs text-slate-300 mt-1">
                  100점 환산 점수(우수≥90, 보통≥80, 미흡&lt;80) 및 미조치 고위험 항목 강등 법칙을 적용합니다.
                </p>
              </div>
              <button
                onClick={() => setIsRecalcModalOpen(false)}
                className="text-slate-400 hover:text-white transition p-1"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl text-xs text-amber-900 space-y-1">
                <p className="font-bold flex items-center gap-1.5 text-amber-800">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  재계산 정책 확인
                </p>
                <p>1. 일반 미흡 문항이 존재한다는 이유만으로 사업장 전체를 미흡으로 강등하지 않습니다.</p>
                <p>2. 미조치 중대위험/고위험 항목이 있는 경우 점수와 관계없이 미흡으로 처리합니다.</p>
                <p>3. 기존 점수 및 점검 이력 데이터는 훼손되지 않으며 등급 표출 및 저장 필드만 보정됩니다.</p>
              </div>

              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-4">권역</th>
                      <th className="py-3 px-4">사업장명</th>
                      <th className="py-3 px-4 text-center">환산 점수</th>
                      <th className="py-3 px-4 text-center">기존 저장 등급</th>
                      <th className="py-3 px-4 text-center">재계산 산출 등급</th>
                      <th className="py-3 px-4">강등 사유 / 특이사항</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {recalcPreviewList.map(item => (
                      <tr key={item.wpId} className={item.isChanged ? 'bg-indigo-50/50 font-semibold' : ''}>
                        <td className="py-2.5 px-4 text-slate-500">{item.region}</td>
                        <td className="py-2.5 px-4 font-bold text-slate-900">{item.name}</td>
                        <td className="py-2.5 px-4 text-center font-mono font-bold">
                          {item.score !== null ? `${item.score}점` : '-'}
                        </td>
                        <td className="py-2.5 px-4 text-center">
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px]">
                            {item.currentSavedGrade}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-center">
                          <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                            item.newGrade === '우수' ? 'bg-emerald-100 text-emerald-800' :
                            item.newGrade === '보통' ? 'bg-amber-100 text-amber-800' :
                            item.newGrade === '미흡' ? 'bg-rose-100 text-rose-800' : 'bg-slate-100 text-slate-600'
                          }`}>
                            {item.newGrade}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-[11px]">
                          {item.isDowngraded ? (
                            <span className="text-rose-600 font-bold flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              {item.downgradeReason}
                            </span>
                          ) : item.isChanged ? (
                            <span className="text-indigo-600 font-bold">등급 보정 반영 대상</span>
                          ) : (
                            <span className="text-slate-400">정상 일치</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="p-5 bg-slate-50 border-t border-slate-200 flex justify-end gap-3">
              <button
                onClick={() => setIsRecalcModalOpen(false)}
                className="px-5 py-2.5 rounded-xl border border-slate-300 font-bold text-slate-700 text-xs hover:bg-slate-100 transition cursor-pointer"
              >
                취소
              </button>
              <button
                onClick={handleConfirmRecalculation}
                className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md transition cursor-pointer flex items-center gap-2"
              >
                <Check className="w-4 h-4" />
                <span>재계산 확정 및 저장</span>
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
