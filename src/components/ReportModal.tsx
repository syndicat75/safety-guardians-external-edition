/**
 * @file ReportModal.tsx
 * @description 점검이 완료되었거나 작성중인 사업장 보고서를 지면에 최적화된 형식으로 포매팅하고,
 *             브라우저 인쇄 모듈(@media print)을 호출하여 실제 종이 보고서 출력을 보장하는 컴포넌트입니다.
 *             모든 주요 동작에 상세 실행 로그를 탑재하고 모든 함수는 구체적인 docstring으로 규정합니다.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { InspectionRecord } from '../types';
import { getGradeInfo } from '../config';
import {
  normalizeInspectionScore,
  resolveWorkplaceInspectionGrade,
  isUnresolvedCriticalFinding,
  getWorkplaceGradeLabel,
  getWorkplaceGradeBadgeStyle,
  getWorkplaceGradeReason
} from '../utils/inspectionGrade';
import { calculateDynamicMaxScore, calculateDynamicDivisionScores, calculateUnifiedInspectionScores } from '../utils/scoreHelper';
import { resolveCanonicalInspectionItems, resolveInspectionScore } from '../utils/inspectionScoring';
import { logFunctionCall, logEvent } from '../utils/logger';
import { X, Printer, ShieldCheck, AlertOctagon, CheckSquare, Lock } from 'lucide-react';
import { collectReportPhotos, chunkArray } from '../utils/reportPhotoUtils';
import { shouldCreateCorrectiveActionFromItem } from '../utils/correctiveActionUtils';
import { normalizeWorkplaceWorkers, calculateTotalResidentWorkers } from '../utils/workplaceStatusHelper';
import PhotoImage from './PhotoImage';
import { isInspectionLocked } from '../utils/postCompletionUtils';
import PostCompletionEditModal from './PostCompletionEditModal';

interface ReportModalProps {
  /** 점검 완료 또는 작성중인 세부 이력 레코드 객체 */
  record: InspectionRecord | null;
  /** 보고서 모달 레이어를 닫고 목록 화면으로 회귀하는 제어 함수 */
  onClose: () => void;
  currentUser?: { uid: string; name: string; role?: string } | null;
  onRecordUpdated?: (updatedRecord: InspectionRecord) => void;
}

/**
 * 사업장 정기점검 및 종합 인스펙션 통합 보고서 모달 콤포넌트입니다.
 * 
 * @param {ReportModalProps} props - 점검 대상 이력 레코드 및 닫기 콜백
 * @returns {React.JSX.Element | null} 통합 지면 스타일 모달 프레임
 */
export default function ReportModal({ record, onClose, currentUser, onRecordUpdated }: ReportModalProps) {
  const [isPostEditOpen, setIsPostEditOpen] = React.useState<boolean>(false);
  React.useEffect(() => {
    logFunctionCall('ReportModal.useEffect[record]', { recordId: record?.id });
    if (record) {
      logEvent('REPORT', `Opened report for: ${record.workplaceName}`, { id: record.id });
      document.body.classList.add('print-modal-open');
    }
    return () => {
      logFunctionCall('ReportModal.useEffect.cleanup[record]');
      document.body.classList.remove('print-modal-open');
    };
  }, [record]);

  if (!record) return null;

  /**
   * @function handlePrint
   * @description 브라우저 기본 인쇄 및 PDF 저장 대화 상자를 안전하게 실행합니다.
   *              실행 시점 및 진행 로그를 실시간 추적합니다.
   */
  const handlePrint = () => {
    logFunctionCall('ReportModal.handlePrint', { id: record.id, workplace: record.workplaceName });
    logEvent('PRINT', `Triggered print window for: ${record.workplaceName}`);
    window.print();
  };

  const canonicalItems = resolveCanonicalInspectionItems(record);
  const safeItems = canonicalItems.length > 0 ? canonicalItems : (Array.isArray(record.items) ? record.items : []);

  if (safeItems.length === 0) {
    logEvent('WARNING', `Report opened with empty items list for record: ${record.id}`);
    return (
      <div id="report-modal-backdrop" className="fixed inset-0 bg-slate-950/60 flex items-center justify-center p-4 z-50 overflow-y-auto backdrop-blur-xs">
        <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-100 p-6 text-center">
          <div className="text-rose-600 font-bold mb-4 text-base">점검 상세 문항 데이터를 찾을 수 없습니다.</div>
          <p className="text-slate-600 text-xs mb-6 leading-relaxed">
            기존 기록은 변경되지 않았습니다.<br />
            관리자 데이터 진단을 통해 원본 데이터를 확인해 주세요.
          </p>
          <button
            onClick={onClose}
            className="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-medium text-xs transition-all cursor-pointer"
          >
            닫기
          </button>
        </div>
      </div>
    );
  }

  // 통일된 고품격 점수 산출 유틸리티 가동
  const unifiedScores = calculateUnifiedInspectionScores(record);
  const {
    checklistScore,
    checklistMaxScore,
    disasterDeductionScore,
    officerBonusScore,
    finalAdjustedScore,
    finalPercent,
    categoryScores
  } = unifiedScores;

  const maxPossibleScore = checklistMaxScore;
  const normScore = normalizeInspectionScore(finalAdjustedScore, checklistMaxScore) ?? finalPercent;
  const unresolvedCriticalCount = safeItems.filter(isUnresolvedCriticalFinding).length;
  const hasUnresolvedCritical = unresolvedCriticalCount > 0;
  const resolvedGrade = resolveWorkplaceInspectionGrade({
    score: normScore,
    isCompleted: record.status === '완료',
    isExcluded: (record.status as string) === '점검제외' || (record.status as string) === 'excluded',
    hasUnresolvedCriticalFinding: hasUnresolvedCritical
  });
  const gradeLabel = getWorkplaceGradeLabel(resolvedGrade);
  const gradeReasonInfo = getWorkplaceGradeReason({
    score: normScore,
    isCompleted: record.status === '완료',
    isExcluded: (record.status as string) === '점검제외' || (record.status as string) === 'excluded',
    hasUnresolvedCriticalFinding: hasUnresolvedCritical,
    unresolvedCriticalCount
  });
  const gradeInfo = {
    grade: gradeLabel,
    score: normScore,
    isDowngraded: gradeReasonInfo.isDowngraded,
    downgradeReason: gradeReasonInfo.reason,
    ...getGradeInfo(normScore)
  };

  // 등급별 문항 수 정밀 집계
  const countExcellent = safeItems.filter(item => item && item.selectedAnswer === '우수').length;
  const countAverage = safeItems.filter(item => item && item.selectedAnswer === '보통').length;
  const countPoor = safeItems.filter(item => item && item.selectedAnswer === '미흡').length;

  // 통합 유틸을 통해 중복 제거 및 캡션 매칭이 보장된 모든 실물 사진들을 수집합니다.
  const galleryPhotos = collectReportPhotos(record);

  // 실제 개선요구사항이 기입된 실질 미흡 및 조치 필요 항목만 여과
  const defectiveItems = safeItems.filter(item => {
    if (!item) return false;
    return shouldCreateCorrectiveActionFromItem(item);
  });

  // 대분류 및 소분류 세그먼트 셀 병합(rowspan) 계산 헬퍼 함수
  const calculateRowSpans = (items: typeof safeItems) => {
    logFunctionCall('calculateRowSpans', { itemsCount: items.length });
    const spans = items.map(() => ({ divisionSpan: 1, subDivisionSpan: 1 }));
    
    let currentDivisionIndex = 0;
    let currentSubDivisionIndex = 0;
 
    for (let i = 1; i < items.length; i++) {
      // 대분류 병합 처리
      if (items[i].division === items[currentDivisionIndex].division) {
        spans[currentDivisionIndex].divisionSpan += 1;
        spans[i].divisionSpan = 0;
      } else {
        currentDivisionIndex = i;
      }
 
      // 소분류(여기서는 subDivision) 병합 처리. (대분류도 같이 일치하는 경우에만 병합)
      if (
        items[i].subDivision === items[currentSubDivisionIndex].subDivision &&
        items[i].division === items[currentSubDivisionIndex].division
      ) {
        spans[currentSubDivisionIndex].subDivisionSpan += 1;
        spans[i].subDivisionSpan = 0;
      } else {
        currentSubDivisionIndex = i;
      }
    }
 
    return spans;
  };
 
  const rowSpans = calculateRowSpans(safeItems);

  return createPortal(
    <div id="report-modal-backdrop" className="fixed inset-0 bg-slate-950/60 flex items-center justify-center p-4 z-50 overflow-y-auto backdrop-blur-xs">
      <div className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden transition-all scale-100 border border-slate-100">
        
        {/* 상단 액션 바 (화면 기준용, 인쇄 배제) */}
        <div className="flex justify-between items-center px-6 py-4 border-b border-slate-200/80 bg-slate-50 print:hidden">
          <div className="flex items-center gap-2">
            <CheckSquare className="w-5 h-5 text-indigo-600" />
            <div>
              <h2 className="text-lg font-bold text-slate-800">사업장 정기점검 결과 보고서</h2>
              {isInspectionLocked(record) && (
                <div className="flex items-center gap-1.5 text-[11px] text-indigo-700 font-bold mt-0.5">
                  <Lock className="w-3 h-3 text-indigo-600" />
                  <span>완료 잠김 문서 (개정 {record.revisionNumber || 1})</span>
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            {isInspectionLocked(record) && (
              <button
                type="button"
                onClick={() => setIsPostEditOpen(true)}
                className="py-2 px-3.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center gap-1.5 transition-all border border-indigo-200 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5 text-indigo-600" />
                <span>사후보완 작업</span>
              </button>
            )}
            <button
              id="btn-report-print"
              onClick={handlePrint}
              className="py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs flex items-center gap-2 transition-all shadow-sm cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              보고서 인쇄 / PDF 출력
            </button>
            <button
              id="btn-report-close"
              onClick={onClose}
              className="p-2 hover:bg-slate-200 rounded-lg text-slate-400 hover:text-slate-600 transition-all border border-slate-200"
              title="닫기"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 인쇄 권장설정 가이드 배너 (인쇄 시 자동 숨김) */}
        <div className="px-6 py-3 bg-amber-50 border-b border-amber-250 flex items-start gap-2.5 text-xs text-amber-900 print:hidden no-print">
          <span className="text-base select-none shrink-0 mt-0.5" id="guide-banner-icon">💡</span>
          <div>
            <strong className="font-extrabold text-amber-950 block mb-0.5">인쇄 및 PDF 다운로드 최적 권장 설정</strong>
            <p className="leading-relaxed opacity-90 text-[10.5px]">
              최선의 레이아웃을 위해 출력대화창(Ctrl+P)에서 다음 사항을 권장합니다: <span className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-950 font-bold">용지 크기: A4</span>, <span className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-950 font-bold">방향: 세로</span>, <span className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-950 font-bold">배율: 기본값(100%)</span>, <span className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-950 font-bold">여백: 기본값 또는 없음</span>, <span className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-950 font-bold">옵션: 배경 그래픽 사용 (체크 권장)</span>, <span className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-950 font-bold">머리글/바닥글 해제 (권장)</span>.
            </p>
          </div>
        </div>

        {/* 실 출력 내용 영역 */}
        <div id="printable-report-area" className="flex-1 overflow-y-auto p-8 print:p-0 print:overflow-visible my-3 report-container">
          
          {/* 인쇄 스타일 가두기 위한 스타일 태그 인젝션 */}
          <style dangerouslySetInnerHTML={{ __html: `
            @media print {
              /* 1. 용지 규격 정의 (A4 세로, 상단12mm, 하단12mm, 좌측10mm, 우측10mm) */
              @page {
                size: A4 portrait;
                margin: 12mm 10mm 12mm 10mm;
              }

              /* 2. 대화상자 인쇄 시 화면 전용 엘리먼트 가림막 (부모가 아닌 형제 노드들만 은닉) */
              header, main, button, .no-print, .print-hidden, [class*="no-print"] {
                display: none !important;
                height: 0 !important;
                width: 0 !important;
                overflow: hidden !important;
                margin: 0 !important;
                padding: 0 !important;
              }

              /* 3. html, body 리셋 - 스크롤창 및 전체 여백 소거 */
              html, body {
                margin: 0 !important;
                padding: 0 !important;
                width: 100% !important;
                height: auto !important;
                min-height: auto !important;
                background: #ffffff !important;
                overflow: visible !important;
              }

              body {
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
              }

              /* 4. 모달 배경 및 모든 부모 태그 Flex/Centering/Fixed 무력화 */
              #root, .app-container, .main-layout,
              #report-modal-backdrop,
              #report-modal-backdrop > div {
                display: block !important;
                position: static !important;
                width: 100% !important;
                height: auto !important;
                min-height: auto !important;
                max-height: none !important;
                margin: 0 !important;
                padding: 0 !important;
                overflow: visible !important;
                transform: none !important;
                scale: none !important;
                border: none !important;
                box-shadow: none !important;
                border-radius: 0 !important;
                background: transparent !important;
              }

              /* 5. 필수 프린트 영역 고정 흐름 지정 및 불필요 오프셋 소거 */
              #printable-report-area {
                position: relative !important;
                display: block !important;
                width: 190mm !important;
                margin: 0 auto !important;
                padding: 0 !important;
                border-radius: 0 !important;
                box-shadow: none !important;
                background: #ffffff !important;
                overflow: visible !important;
              }

              /* 6. 화면 전용 숨김 요소 완벽 대처 */
              .print\:hidden, .print-hidden, .no-print, [class*="no-print"], #guide-banner-icon {
                display: none !important;
                height: 0 !important;
                width: 0 !important;
                overflow: hidden !important;
                margin: 0 !important;
                padding: 0 !important;
              }

              /* 6. 페이지 나누기 처리 */
              .print-break, .page-break {
                page-break-after: always;
                break-after: page;
                height: 0 !important;
                display: block !important;
              }

              .avoid-break {
                page-break-inside: avoid;
                break-inside: avoid;
              }

              /* 7. 표와 열 영역 페이지 분할 개선 */
              table {
                page-break-inside: auto;
                border-collapse: collapse;
                width: 100% !important;
              }

              tr, td, th {
                page-break-inside: avoid;
                break-inside: avoid;
              }

              thead {
                display: table-header-group;
              }

              /* 테이블 테두리 선명화 기명 처리 */
              table, th, td {
                border-color: #000000 !important;
                color: #000000 !important;
              }

              /* 사진 영역 출력 최적화 */
              .photo-box {
                page-break-inside: avoid;
                break-inside: avoid;
                width: 100%;
                min-height: 45mm;
                max-height: 65mm;
                overflow: hidden;
                border: 1px solid #000000 !important;
              }

              .photo-box img {
                width: 100%;
                height: 100%;
                object-fit: contain;
              }
            }
          `}} />

          {/* 보고서 대제목 */}
          <div className="text-center pb-8 border-b-2 border-double border-slate-300">
            <span className="text-xs uppercase tracking-widest text-slate-500 font-bold font-mono">Safety Guardians Audit Record</span>
            <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight mt-1.5">{record.quarter} 정기점검 점검결과표</h1>
            <p className="text-xs text-indigo-600 font-semibold mt-1">사업장: {record.workplaceName} (최종 점검일: {record.date})</p>
          </div>

          {/* 보고서 결재란 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-8">
            {/* 기본 개요 정보 */}
            <table className="w-full text-xs text-slate-700 border-collapse">
              <tbody>
                <tr className="border-b border-slate-200">
                  <td className="font-bold py-2 text-slate-500 w-24">사업장명</td>
                  <td className="py-2 text-slate-800 font-semibold">{record.workplaceName}</td>
                </tr>
                <tr className="border-b border-slate-200">
                  <td className="font-bold py-2 text-slate-500">평가분기</td>
                  <td className="py-2 text-slate-800 font-semibold">{record.quarter}</td>
                </tr>
                <tr className="border-b border-slate-200">
                  <td className="font-bold py-2 text-slate-500">점검일자</td>
                  <td className="py-2 text-slate-800 font-semibold font-mono">{record.date}</td>
                </tr>
                <tr className="border-b border-slate-200">
                  <td className="font-bold py-2 text-slate-500">점검대상상태</td>
                  <td className="py-2">
                    <span className={`text-xs px-2 py-0.5 rounded-full font-bold border border-slate-200 ${
                      record.status === '완료' ? 'text-emerald-700 bg-emerald-50' : record.status === '반려' ? 'text-rose-700 bg-rose-50' : 'text-amber-700 bg-amber-50'
                    }`}>
                      {record.status}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>

            {/* 결재 도장 박스 */}
            <div className="flex justify-end print:block">
              <table className="border-collapse border border-slate-400 w-full max-w-[420px] text-center text-[10px] leading-tight font-sans text-slate-900 bg-white shadow-sm rounded-lg overflow-hidden">
                <tbody>
                  {/* Row 1: 점검자 타이틀 */}
                  <tr className="border-b border-slate-400">
                    <td rowSpan={2} className="border-r border-slate-400 w-10 font-bold bg-slate-50 text-[10px] py-2 text-center align-middle whitespace-pre-wrap">
                      {"점\n검\n자"}
                    </td>
                    <td className="border-r border-slate-400 bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800 w-[120px]">
                      점검자(부)
                    </td>
                    <td className="border-r border-slate-400 bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800 w-[120px]">
                      점검자(정)
                    </td>
                    <td className="bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800 w-[120px]">
                      안전보건팀장
                    </td>
                  </tr>
                  {/* Row 2: 점검자 이름 */}
                  <tr className="border-b border-slate-400">
                    <td className="border-r border-slate-400 h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative signature-cell">
                      {record.signatures?.inspectorSecondary?.signatureImage ? (
                        <div className="signature-image-wrap p-0.5">
                          <span className="text-[10px] font-extrabold text-slate-500 block leading-none signature-name mb-0.5">{record.inspectorSecondary}</span>
                          <img
                            src={record.signatures.inspectorSecondary.signatureImage}
                            alt="서명"
                            className="h-10 max-w-[80px] object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                          <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none signature-date mt-0.5">{record.signatures.inspectorSecondary.signedAt.split(' ')[0]}</span>
                        </div>
                      ) : record.inspectorSecondary ? (
                        <div className="signature-image-wrap">
                          <span className="text-sm font-black text-indigo-950 signature-name">{record.inspectorSecondary}</span>
                          <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5 signature-empty">(인)</span>
                        </div>
                      ) : (
                        <span className="text-slate-300 signature-empty">-</span>
                      )}
                    </td>
                    <td className="border-r border-slate-400 h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative signature-cell">
                      {record.signatures?.inspectorPrimary?.signatureImage ? (
                        <div className="signature-image-wrap p-0.5">
                          <span className="text-[10px] font-extrabold text-slate-500 block leading-none signature-name mb-0.5">{record.inspectorPrimary}</span>
                          <img
                            src={record.signatures.inspectorPrimary.signatureImage}
                            alt="서명"
                            className="h-10 max-w-[80px] object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                          <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none signature-date mt-0.5">{record.signatures.inspectorPrimary.signedAt.split(' ')[0]}</span>
                        </div>
                      ) : record.inspectorPrimary ? (
                        <div className="signature-image-wrap">
                          <span className="text-sm font-black text-indigo-950 signature-name">{record.inspectorPrimary}</span>
                          <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5 signature-empty">(인)</span>
                        </div>
                      ) : (
                        <span className="text-slate-300 signature-empty">-</span>
                      )}
                    </td>
                    <td className="h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative signature-cell">
                      {record.signatures?.inspectorTeamLeader?.signatureImage ? (
                        <div className="signature-image-wrap p-0.5">
                          <span className="text-[10px] font-extrabold text-slate-500 block leading-none signature-name mb-0.5">{record.inspectorTeamLeader}</span>
                          <img
                            src={record.signatures.inspectorTeamLeader.signatureImage}
                            alt="서명"
                            className="h-10 max-w-[80px] object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                          <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none signature-date mt-0.5">{record.signatures.inspectorTeamLeader.signedAt.split(' ')[0]}</span>
                        </div>
                      ) : record.inspectorTeamLeader ? (
                        <div className="signature-image-wrap">
                          <span className="text-sm font-black text-indigo-950 signature-name">{record.inspectorTeamLeader}</span>
                          <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5 signature-empty">(결재)</span>
                        </div>
                      ) : (
                        <span className="text-slate-300 signature-empty">-</span>
                      )}
                    </td>
                  </tr>

                  {/* Row 3: 수검자 타이틀 */}
                  <tr className="border-b border-slate-400">
                    <td rowSpan={2} className="border-r border-slate-400 w-10 font-bold bg-slate-50 text-[10px] py-2 text-center align-middle whitespace-pre-wrap">
                      {"수\n검\n자"}
                    </td>
                    <td className="border-r border-slate-400 bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800">
                      관리감독자
                    </td>
                    <td className="border-r border-slate-400 bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800">
                      안전보건관리담당자
                    </td>
                    <td className="bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800">
                      안전보건총괄책임자
                    </td>
                  </tr>
                  {/* Row 4: 수검자 이름 */}
                  <tr>
                    <td className="border-r border-slate-400 h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative signature-cell">
                      {record.signatures?.auditedSupervisor?.signatureImage ? (
                        <div className="signature-image-wrap p-0.5">
                          <span className="text-[10px] font-extrabold text-slate-500 block leading-none signature-name mb-0.5">{record.auditedSupervisor}</span>
                          <img
                            src={record.signatures.auditedSupervisor.signatureImage}
                            alt="서명"
                            className="h-10 max-w-[80px] object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                          <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none signature-date mt-0.5">{record.signatures.auditedSupervisor.signedAt.split(' ')[0]}</span>
                        </div>
                      ) : record.auditedSupervisor ? (
                        <div className="signature-image-wrap">
                          <span className="text-sm font-black text-indigo-950 signature-name">{record.auditedSupervisor}</span>
                          <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5 signature-empty">(인)</span>
                        </div>
                      ) : (
                        <span className="text-slate-300 signature-empty">-</span>
                      )}
                    </td>
                    <td className="border-r border-slate-400 h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative signature-cell">
                      {record.signatures?.auditedSafetyOfficer?.signatureImage ? (
                        <div className="signature-image-wrap p-0.5">
                          <span className="text-[10px] font-extrabold text-slate-500 block leading-none signature-name mb-0.5">{record.auditedSafetyOfficer}</span>
                          <img
                            src={record.signatures.auditedSafetyOfficer.signatureImage}
                            alt="서명"
                            className="h-10 max-w-[80px] object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                          <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none signature-date mt-0.5">{record.signatures.auditedSafetyOfficer.signedAt.split(' ')[0]}</span>
                        </div>
                      ) : record.auditedSafetyOfficer ? (
                        <div className="signature-image-wrap">
                          <span className="text-sm font-black text-indigo-950 signature-name">{record.auditedSafetyOfficer}</span>
                          <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5 signature-empty">(인)</span>
                        </div>
                      ) : (
                        <span className="text-slate-300 signature-empty">-</span>
                      )}
                    </td>
                    <td className="h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative signature-cell">
                      {record.signatures?.auditedGeneralManager?.signatureImage ? (
                        <div className="signature-image-wrap p-0.5">
                          <span className="text-[10px] font-extrabold text-slate-500 block leading-none signature-name mb-0.5">{record.auditedGeneralManager}</span>
                          <img
                            src={record.signatures.auditedGeneralManager.signatureImage}
                            alt="서명"
                            className="h-10 max-w-[80px] object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                          <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none signature-date mt-0.5">{record.signatures.auditedGeneralManager.signedAt.split(' ')[0]}</span>
                        </div>
                      ) : record.auditedGeneralManager ? (
                        <div className="signature-image-wrap">
                          <span className="text-sm font-black text-indigo-950 signature-name">{record.auditedGeneralManager}</span>
                          <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5 signature-empty">(인)</span>
                        </div>
                      ) : (
                        <span className="text-slate-300 signature-empty">-</span>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* 종합 종합 요약 평가지표 */}
          <div className="mt-8 bg-indigo-50/40 print:bg-white p-6 rounded-2xl border border-indigo-200/80">
            <h4 className="text-xs uppercase font-extrabold tracking-wider text-indigo-800 mb-3 block">최종 평가 요약</h4>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-center">
              <div className="flex flex-col justify-center bg-white p-4 rounded-xl border border-slate-100 shadow-3xs">
                <span className="text-xs text-slate-500 font-bold">최종 환산등급</span>
                <span className={`text-2xl font-black ${gradeInfo.textColor} mt-1`}>
                  {gradeInfo.grade}
                </span>
              </div>
              <div className="flex flex-col justify-center bg-white p-4 rounded-xl border border-slate-100 shadow-3xs">
                <span className="text-xs text-slate-500 font-bold">최종 환산점수</span>
                <span className="text-2xl font-black text-indigo-950 mt-1">
                  {finalAdjustedScore} <span className="text-xs font-normal text-slate-400">/ {maxPossibleScore}점</span>
                </span>
              </div>
              <div className="flex flex-col justify-center bg-white p-4 rounded-xl border border-slate-100 shadow-3xs">
                <span className="text-xs text-slate-500 font-bold">환산 점수율</span>
                <span className="text-2xl font-black text-indigo-600 mt-1">
                  {finalPercent}점
                </span>
              </div>
              <div className="flex flex-col justify-center bg-white p-4 rounded-xl border border-slate-100 shadow-3xs">
                <span className="text-xs text-slate-500 font-bold">체크리스트 원점수</span>
                <span className="text-xl font-extrabold text-slate-700 mt-1">
                  {checklistScore} <span className="text-xs font-normal text-slate-400">/ {maxPossibleScore}점</span>
                </span>
              </div>
            </div>

            {/* 정교한 산식 표시 */}
            <div className="mt-4 bg-white p-3.5 rounded-xl border border-indigo-100 text-xs text-slate-700 font-medium text-center shadow-3xs">
              <span className="text-indigo-600 font-bold block mb-1 text-[11px]">점수 산출 공식 및 가감산 명세</span>
              체크리스트 원점수 <strong className="text-slate-900 font-extrabold">{checklistScore}점</strong> - 
              재해 감점 <strong className="text-rose-600 font-extrabold">{disasterDeductionScore}점</strong> + 
              직책자 가점 <strong className="text-indigo-600 font-extrabold">{officerBonusScore}점</strong> = 
              최종 환산점수 <strong className="text-indigo-950 font-black">{finalAdjustedScore}점</strong>
            </div>
          </div>

          {/* 평가 등급 문항 구성비 (종합보고서 핵심 기능 통합) */}
          <div className="mt-4 grid grid-cols-3 gap-3 text-center text-xs avoid-break">
            <div className="bg-emerald-50/50 border border-emerald-100 p-2.5 rounded-xl">
              <span className="text-[10px] text-emerald-600 font-bold block">우수 등급 문항</span>
              <strong className="text-base font-black text-emerald-950 mt-1 block">{countExcellent}건</strong>
            </div>
            <div className="bg-amber-50/50 border border-amber-100 p-2.5 rounded-xl">
              <span className="text-[10px] text-amber-600 font-bold block">보통 등급 문항</span>
              <strong className="text-base font-black text-amber-950 mt-1 block">{countAverage}건</strong>
            </div>
            <div className="bg-rose-50/50 border border-rose-100 p-2.5 rounded-xl">
              <span className="text-[10px] text-rose-600 font-bold block">미흡 등급 문항</span>
              <strong className="text-base font-black text-rose-950 mt-1 block">{countPoor}건</strong>
            </div>
          </div>

          {/* 조직 및 인원 실적 정보 */}
          <div className="mt-8">
            <h3 className="text-sm font-bold text-slate-800 mb-3 border-l-4 border-indigo-600 pl-2">세부 조직구성 및 입회 임직원</h3>
            <div className="space-y-4">
              {/* Row 1: 점검자 라인 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div className="bg-slate-50/60 p-3 rounded-lg border border-slate-200/60">
                  <span className="text-slate-450 block mb-0.5 font-bold">안전보건팀장</span>
                  <strong className="text-slate-700">{record.inspectorTeamLeader || '미지정'}</strong>
                </div>
                <div className="bg-slate-50/60 p-3 rounded-lg border border-slate-200/60">
                  <span className="text-slate-450 block mb-0.5 font-bold">점검자(정)</span>
                  <strong className="text-slate-700">{record.inspectorPrimary || '미지정'}</strong>
                </div>
                <div className="bg-slate-50/60 p-3 rounded-lg border border-slate-200/60">
                  <span className="text-slate-450 block mb-0.5 font-bold">점검자(부)</span>
                  <strong className="text-slate-700">{record.inspectorSecondary || '미지정'}</strong>
                </div>
              </div>

              {/* Row 2: 피점검자(수검자) 라인 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div className="bg-slate-50/60 p-3 rounded-lg border border-slate-200/60">
                  <span className="text-slate-450 block mb-0.5 font-bold">안전보건총괄책임자</span>
                  <strong className="text-slate-700">{record.auditedGeneralManager || '미지정'}</strong>
                </div>
                <div className="bg-slate-50/60 p-3 rounded-lg border border-slate-200/60">
                  <span className="text-slate-450 block mb-0.5 font-bold">안전보건관리담당자</span>
                  <strong className="text-slate-700">{record.auditedSafetyOfficer || '미지정'}</strong>
                </div>
                <div className="bg-slate-50/60 p-3 rounded-lg border border-slate-200/60">
                  <span className="text-slate-450 block mb-0.5 font-bold">관리감독자</span>
                  <strong className="text-slate-700">{record.auditedSupervisor || '미지정'}</strong>
                </div>
              </div>
            </div>
          </div>

          {/* 사업장현황 (설비, 인원, 위험성평가 종합 상세) */}
          {record.workplaceStatus && (
            <div className="mt-8">
              <h3 className="text-sm font-bold text-slate-800 mb-4 border-l-4 border-indigo-600 pl-2">
                사업장현황 (설비·인원·위험성평가 상세 이력)
              </h3>
              
              <div className="space-y-6">
                {/* 1. 설비현황 & 인원현황 (2열 배치) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* 설비현황 */}
                  <div className="space-y-2">
                    <span className="text-[11px] font-bold text-slate-500 block">■ 주요 기계기구 및 안전검사 대상 보유 현황</span>
                    <div className="border border-slate-200 rounded-lg overflow-hidden text-[11px]">
                      <table className="w-full text-left">
                        <thead className="bg-slate-50 font-bold border-b border-slate-200">
                          <tr>
                            <th className="p-2 text-slate-700">설비명</th>
                            <th className="p-2 text-slate-700">구분</th>
                            <th className="p-2 text-slate-700">사양 및 수량</th>
                            <th className="p-2 text-slate-700">차기검사일</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {record.workplaceStatus.equipments && record.workplaceStatus.equipments.length > 0 ? (
                            record.workplaceStatus.equipments.map((eq, i) => (
                              <tr key={i}>
                                <td className="p-2 font-bold text-slate-800">{eq.name}</td>
                                <td className="p-2 text-slate-500 text-[10px]">{eq.category === '안전검사 대상 기계·기구' ? '안전검사 대상' : '일반 기구'}</td>
                                <td className="p-2 text-slate-600 font-medium">
                                  {eq.specValue || '-'}{eq.specUnit} / <strong className="text-indigo-650">{eq.quantity || '0'}대</strong>
                                </td>
                                <td className="p-2 font-mono text-slate-500">{eq.validUntil || '-'}</td>
                              </tr>
                            ))
                          ) : (
                            <tr>
                              <td colSpan={4} className="p-3 text-center text-slate-400">등록된 설비 내역이 없습니다.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* 인원현황 */}
                  <div className="space-y-2">
                    <span className="text-[11px] font-bold text-slate-500 block">■ 상시 근로자 및 외주 협력사 상주 인원현황</span>
                    <div className="border border-slate-200 rounded-lg overflow-hidden text-[11px]">
                      <table className="w-full text-left">
                        <thead className="bg-slate-50 font-bold border-b border-slate-200">
                          <tr>
                            <th className="p-2 text-slate-700">구분</th>
                            <th className="p-2 text-slate-700">소속 업체명</th>
                            <th className="p-2 text-slate-700 text-right">인원수</th>
                          </tr>
                        </thead>
                        {(() => {
                          const normalized = normalizeWorkplaceWorkers(
                            record.workplaceStatus?.workers,
                            record.workplaceStatus
                          );
                          const totalCount = calculateTotalResidentWorkers(normalized);
                          return (
                            <tbody className="divide-y divide-slate-100 bg-white">
                              {normalized.map((w, i) => (
                                <tr key={i}>
                                  <td className="p-2 font-bold text-slate-850">{w.category}</td>
                                  <td className="p-2 text-slate-500">{w.companyName || '-'}</td>
                                  <td className="p-2 text-right font-bold text-indigo-950 font-mono">{w.count || '0'}명</td>
                                </tr>
                              ))}
                              <tr className="bg-slate-50 font-bold border-t border-slate-200 text-slate-800">
                                <td colSpan={2} className="p-2 text-right">총 상주 인력:</td>
                                <td className="p-2 text-right text-indigo-700 font-black font-mono">{totalCount}명</td>
                              </tr>
                            </tbody>
                          );
                        })()}
                      </table>
                    </div>
                  </div>
                </div>

                {/* 2. 안전보건 전담자 명세 & 위험성평가 인증현황 (2열 배치) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* 전담자 명세 */}
                  <div className="space-y-2">
                    <span className="text-[11px] font-bold text-slate-500 block">■ 법정 전용 안전보건인력 및 추가 선임 현황</span>
                    <div className="border border-slate-200 rounded-lg overflow-hidden text-[11px]">
                      <table className="w-full text-left">
                        <thead className="bg-slate-50 font-bold border-b border-slate-200">
                          <tr>
                            <th className="p-2 text-slate-700">담당 역할 분장</th>
                            <th className="p-2 text-slate-700">성명</th>
                            <th className="p-2 text-slate-700">선임일자</th>
                            <th className="p-2 text-slate-700">최종 교육일</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {/* 위험성평가 담당 인원 */}
                          {record.workplaceStatus.riskAssessor && (
                            <>
                              {record.workplaceStatus.riskAssessor.name1 && (
                                <tr>
                                  <td className="p-2 font-medium text-slate-600">위험성평가담당 1</td>
                                  <td className="p-2 font-bold text-slate-800">{record.workplaceStatus.riskAssessor.name1}</td>
                                  <td className="p-2 text-slate-400 font-mono">-</td>
                                  <td className="p-2 text-slate-650 font-mono">{record.workplaceStatus.riskAssessor.trainedDate1 || '-'}</td>
                                </tr>
                              )}
                              {record.workplaceStatus.riskAssessor.name2 && (
                                <tr>
                                  <td className="p-2 font-medium text-slate-600">위험성평가담당 2</td>
                                  <td className="p-2 font-bold text-slate-800">{record.workplaceStatus.riskAssessor.name2}</td>
                                  <td className="p-2 text-slate-400 font-mono">-</td>
                                  <td className="p-2 text-slate-650 font-mono">{record.workplaceStatus.riskAssessor.trainedDate2 || '-'}</td>
                                </tr>
                              )}
                            </>
                          )}
                          {/* 기타 전용 담당 인력 */}
                          {record.workplaceStatus.otherOfficers && record.workplaceStatus.otherOfficers.length > 0 ? (
                            record.workplaceStatus.otherOfficers.map((o, i) => (
                              <tr key={i}>
                                <td className="p-2 font-medium text-slate-600">{o.role}</td>
                                <td className="p-2 font-bold text-slate-800">{o.name || '-'}</td>
                                <td className="p-2 text-slate-500 font-mono">{o.appointedDate || '-'}</td>
                                <td className="p-2 text-slate-500 font-mono">{o.trainedDate || '-'}</td>
                              </tr>
                            ))
                          ) : null}
                          {(!record.workplaceStatus.otherOfficers || record.workplaceStatus.otherOfficers.length === 0) &&
                            (!record.workplaceStatus.riskAssessor || (!record.workplaceStatus.riskAssessor.name1 && !record.workplaceStatus.riskAssessor.name2)) && (
                              <tr>
                                <td colSpan={4} className="p-3 text-center text-slate-400">명시 등록된 전문전담 보직자가 없습니다.</td>
                              </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* 4. 위험성평가 인증 및 등급 점수 */}
                  <div className="space-y-2">
                    <span className="text-[11px] font-bold text-slate-500 block">■ 위험성평가 인증 취득 및 사후심사 실적 현황</span>
                    <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/50 text-[11px] h-[calc(100%-24px)] flex flex-col justify-between">
                      {record.workplaceStatus.riskAssessment ? (
                        <div className="grid grid-cols-2 gap-3">
                          <div className="bg-white p-2 rounded border border-slate-200">
                            <span className="text-slate-400 block text-[10px] font-bold">인증 취득일</span>
                            <strong className="text-slate-700 font-mono text-xs">{record.workplaceStatus.riskAssessment.acquiredDate || '미기재'}</strong>
                          </div>
                          <div className="bg-white p-2 rounded border border-slate-200">
                            <span className="text-slate-400 block text-[10px] font-bold">인증 만료일</span>
                            <strong className="text-slate-700 font-mono text-xs">{record.workplaceStatus.riskAssessment.expiryDate || '미기재'}</strong>
                          </div>
                          <div className="bg-white p-2 rounded border border-slate-200">
                            <span className="text-slate-400 block text-[10px] font-bold">사후심사일</span>
                            <strong className="text-slate-700 font-mono text-xs">{record.workplaceStatus.riskAssessment.afterReviewDate || '미기재'}</strong>
                          </div>
                          <div className="bg-indigo-50/30 p-2 rounded border border-indigo-200/80">
                            <span className="text-indigo-600 block text-[10px] font-bold">위험성평가 점수</span>
                            <strong className="text-indigo-950 font-mono text-xs font-black">{record.workplaceStatus.riskAssessment.score ? `${record.workplaceStatus.riskAssessment.score}점` : '미취득'}</strong>
                          </div>
                        </div>
                      ) : (
                        <div className="text-center py-6 text-slate-400 my-auto">
                          등록된 위험성평가 전용 심사 인증 내역이 없습니다.
                        </div>
                      )}
                      <p className="text-[10px] text-slate-450 leading-relaxed mt-2.5">
                        ※ 사업장은 주기적으로 위험성평가를 수급하여 대내외 산업안전 인정을 취득 및 보수 보완해 나갑니다.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 대분류별 세부 득점표 */}
          <div className="mt-8">
            <h3 className="text-sm font-bold text-slate-800 mb-3 border-l-4 border-indigo-600 pl-2">대분류별 세부 소분류 배정득점표</h3>
            <div className="border border-slate-200 rounded-xl overflow-hidden text-xs shadow-3xs">
              <table className="w-full text-left">
                <thead className="bg-slate-50 font-bold border-b border-slate-200">
                  <tr>
                    <th className="p-3">대분류 명칭</th>
                    <th className="p-3">배점 기준 한도</th>
                    <th className="p-3">실제 획득 점수</th>
                    <th className="p-3">득점률 (Percentage)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  <tr>
                    <td className="p-3 font-semibold text-slate-700">안전보건관리체계</td>
                    <td className="p-3 text-slate-400 font-mono">{categoryScores.system.maxScore}점</td>
                    <td className="p-3 text-slate-800 font-bold font-mono">{categoryScores.system.score}점</td>
                    <td className="p-3 font-mono text-slate-600 font-bold">{categoryScores.system.rate}%</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-semibold text-slate-700">위험요인 파악 및 통제</td>
                    <td className="p-3 text-slate-400 font-mono">{categoryScores.hazard.maxScore}점</td>
                    <td className="p-3 text-slate-800 font-bold font-mono">{categoryScores.hazard.score}점</td>
                    <td className="p-3 font-mono text-slate-600 font-bold">{categoryScores.hazard.rate}%</td>
                  </tr>
                  <tr>
                    <td className="p-3 font-semibold text-slate-700">안전보건직책자평가</td>
                    <td className="p-3 text-slate-400 font-mono">{categoryScores.officer.maxScore}점</td>
                    <td className="p-3 text-slate-800 font-bold font-mono">{categoryScores.officer.score}점</td>
                    <td className="p-3 font-mono text-slate-600 font-bold">{categoryScores.officer.rate}%</td>
                  </tr>
                  {categoryScores.unclassified && categoryScores.unclassified.maxScore > 0 && (
                    <tr className="bg-amber-50/40">
                      <td className="p-3 font-semibold text-amber-800">분류 확인 필요 (미분류)</td>
                      <td className="p-3 text-slate-400 font-mono">{categoryScores.unclassified.maxScore}점</td>
                      <td className="p-3 text-slate-800 font-bold font-mono">{categoryScores.unclassified.score}점</td>
                      <td className="p-3 font-mono text-slate-600 font-bold">{categoryScores.unclassified.rate}%</td>
                    </tr>
                  )}
                  <tr className="bg-indigo-50/40">
                    <td className="p-3 font-bold text-indigo-900">최종 원점수 합산 (총배점 {checklistMaxScore}점)</td>
                    <td className="p-3 font-bold text-slate-500 font-mono">{checklistMaxScore}점</td>
                    <td className="p-3 font-bold text-indigo-700 font-mono">{checklistScore}점</td>
                    <td className="p-3 font-bold text-indigo-700 font-mono">
                      {checklistMaxScore > 0 ? Math.round((checklistScore / checklistMaxScore) * 100) : 0}%
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* 종합 요약 보고서 본론 */}
          <div className="mt-8 bg-slate-50/40 p-5 rounded-2xl border border-slate-200/80">
            <h4 className="text-xs uppercase font-extrabold tracking-wider text-slate-400">안전소장 종합 점검결과 요약의견보고서</h4>
            <p className="text-xs text-slate-700 leading-relaxed mt-2 whitespace-pre-line font-medium">
              {record.generalRequirement || '지정된 종합 요인 지적 및 우수 보완 관련 건의 사항이 기입되지 않았습니다.'}
            </p>
          </div>

          {/* 재해사고 내역 표시 */}
          <div className="mt-8 shadow-3xs">
            <h3 className="text-sm font-bold text-slate-800 mb-2.5 border-l-4 border-indigo-600 pl-2">휴업재해 및 중대사고 발굴 감점내역</h3>
            <div className="bg-rose-50 text-rose-900 p-4 rounded-xl border border-rose-100 text-xs flex justify-between items-center">
              <div>
                <p>● 휴업재해 4일 이상 건수: <strong className="font-mono">{record.deduction.days4PaidLeaveCount}건</strong> (1건당 -5점 / 2건 이상 -10점)</p>
                <p className="mt-1">● 휴업재해 30일 이상 건수: <strong className="font-mono">{record.deduction.days30PaidLeaveCount}건</strong> (1건당 -10점 / 22건 이상 -20점)</p>
                <p className="mt-1">● 중대재해 발생 건수 여부: <strong className="font-semibold text-rose-600">{record.deduction.majorAccidentExist ? '발생 (-30점 감산)' : '없음 (0점)'}</strong></p>
              </div>
              <div className="text-right">
                <span className="text-[10px] text-rose-400 uppercase tracking-widest block font-bold leading-none">Accident Penalty</span>
                <span className="text-xl font-black text-rose-700 leading-none block mt-1">-{record.deductionScore}점</span>
              </div>
            </div>
          </div>

          {/* 안전보건직책자 가점내역 표시 */}
          <div className="mt-6 shadow-3xs avoid-break">
            <h3 className="text-sm font-bold text-slate-800 mb-2.5 border-l-4 border-indigo-600 pl-2">안전보건직책자 자격증명 가점내역</h3>
            <div className="bg-indigo-50/60 text-indigo-950 p-4 rounded-xl border border-indigo-100 text-xs flex justify-between items-center">
              <div className="flex-1 space-y-1.5">
                <p>
                  ● <strong className="text-slate-800">안전보건총괄책임자 가점:</strong> <strong className="font-mono text-indigo-700">{record.officerBonus?.generalManagerBonus || 0}점</strong>{' '}
                  <span className="text-slate-500">{record.officerBonus?.generalManagerCert ? `(자격증: ${record.officerBonus.generalManagerCert})` : '(자격 기입 무)'}</span>
                </p>
                <p>
                  ● <strong className="text-slate-800">안전보건관리담당자 가점:</strong> <strong className="font-mono text-indigo-700">{record.officerBonus?.safetyManagerBonus || 0}점</strong>{' '}
                  <span className="text-slate-500">{record.officerBonus?.safetyManagerCert ? `(자격증: ${record.officerBonus.safetyManagerCert})` : '(자격 기입 무)'}</span>
                </p>
                <p>
                  ● <strong className="text-slate-800">관리감독자 가점:</strong> <strong className="font-mono text-indigo-700">{record.officerBonus?.supervisorBonus || 0}점</strong>{' '}
                  <span className="text-slate-500">{record.officerBonus?.supervisorCert ? `(자격증: ${record.officerBonus.supervisorCert})` : '(자격 기입 무)'}</span>
                </p>
              </div>
              <div className="text-right ml-4">
                <span className="text-[10px] text-indigo-400 uppercase tracking-widest block font-bold leading-none">Officer Bonus</span>
                <span className="text-xl font-black text-indigo-700 leading-none block mt-1">+{record.officerBonusScore || 0}점</span>
              </div>
            </div>
          </div>

          <div className="print-break"></div>

          {/* 주요 미흡조치 요구서 (Action Plan - 인쇄 시 강제 다음 면 전이를 위한 break) */}
          <div className="mt-8">
            <h3 className="text-sm font-bold text-slate-800 mb-3 border-l-4 border-indigo-600 pl-2">
              미흡 및 조치 필요 항목 ({defectiveItems.length}건)
            </h3>
            {defectiveItems.length === 0 ? (
              <div className="p-8 border border-dashed border-slate-200 rounded-xl text-center text-xs text-slate-400">
                기록 관리 대상이 될 부적합 지적 사항(미흡 또는 개선요구사항이 있는 보통 항목)이 존재하지 않아, 해당 공장은 자율적 안전 수칙을 우수하게 수행하고 있습니다.
              </div>
            ) : (
              <div className="space-y-4">
                {defectiveItems.map((item, dIdx) => (
                  <div id={`defective-card-${item.id || dIdx}`} key={item.id || dIdx} className="p-4.5 bg-slate-50/50 rounded-xl border border-slate-200 text-xs">
                    <div className="flex justify-between items-start border-b border-slate-200/60 pb-2 mb-2.5">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-indigo-600 bg-indigo-50 px-2 py-1 rounded-md border border-indigo-100">
                          문항 {item.id || dIdx + 1} | {item.division} &gt; {item.subDivision}
                        </span>
                        <h4 className="text-xs font-bold text-slate-800 mt-1">{item.question}</h4>
                      </div>
                      <span className={`text-[10px] uppercase font-black px-2 py-0.5 rounded-md border ${
                        item.selectedAnswer === '미흡' ? 'text-rose-700 bg-rose-50 border-rose-200' : 'text-amber-700 bg-amber-50 border-amber-200'
                      }`}>
                        등급: {item.selectedAnswer}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                      <div className="bg-white p-2.5 rounded-lg border border-slate-200/60">
                        <span className="text-slate-500 text-[10px] font-bold block mb-1">■ 지적 상세 사유 (Audit Opinion)</span>
                        <p className="text-slate-700 leading-normal font-medium">{item.comment || '상세 지적 사유 없음'}</p>
                      </div>
                      <div className="bg-indigo-50/25 p-2.5 rounded-lg border border-indigo-100/60">
                        <span className="text-indigo-600 text-[10px] font-bold block mb-1">■ 개선 조치 가이드 / 개선요구사항</span>
                        <p className="text-slate-750 leading-normal font-semibold text-indigo-950">{item.requirement || '개선 가이드 미기재'}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 전체 체크리스트 점검 내역 상세 */}
          <div className="print-break"></div>
          <div className="mt-8">
            <h3 className="text-sm font-bold text-slate-800 mb-3 border-l-4 border-indigo-600 pl-2">
              전체 체크리스트 평가 문항 내역
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left table-fixed border-collapse border-2 border-black text-[11px] bg-white">
                <thead className="bg-slate-100 font-bold border-b-2 border-black text-black">
                  <tr className="text-center">
                    <th className="border border-black p-2 w-[65px] text-center select-none font-bold text-[10.5px]">대분류</th>
                    <th className="border border-black p-2 w-[85px] text-center select-none font-bold text-[10.5px]">소분류</th>
                    <th className="border border-black p-2 text-center font-bold">평가항목 (안전 점검 기준)</th>
                    <th className="border border-black p-2 w-[80px] text-center select-none font-bold text-[10.5px]">배점 (선택)</th>
                    <th className="border border-black p-2 w-[145px] text-center select-none font-bold text-[10.5px]">지적 / 평가의견</th>
                    <th className="border border-black p-2 w-[145px] text-center select-none font-bold text-[10.5px]">현장 개선요구사항</th>
                  </tr>
                </thead>
                <tbody className="text-black">
                  {safeItems.map((item, idx) => {
                    const spans = rowSpans[idx];
                    return (
                      <tr key={item.id || idx} className="hover:bg-slate-50/50">
                        {/* 대분류 (셀 병합 적용) */}
                        {spans.divisionSpan > 0 && (
                          <td
                            className="border border-black p-2 text-center font-bold align-middle bg-white w-[65px] leading-snug break-all text-[10.5px] text-slate-800"
                            rowSpan={spans.divisionSpan}
                          >
                            {item.division}
                          </td>
                        )}
                        {/* 소분류 (셀 병합 적용) */}
                        {spans.subDivisionSpan > 0 && (
                          <td
                            className="border border-black p-2 text-center font-semibold align-middle bg-white w-[85px] leading-snug break-all text-[10.5px] text-slate-700"
                            rowSpan={spans.subDivisionSpan}
                          >
                            {item.subDivision}
                          </td>
                        )}
                        {/* 평가항목 */}
                        <td className="border border-black p-2.5 text-left align-top bg-white leading-relaxed">
                          <div className="font-bold text-slate-900 leading-normal text-[11.5px]">{item.question}</div>
                          {item.criteria && (
                            <div className="text-[10px] text-slate-500 mt-1.5 leading-snug bg-slate-50 p-1 border border-slate-100 rounded">
                              ※ 권장기준: {item.criteria}
                            </div>
                          )}
                        </td>
                        {/* 배점 */}
                        <td className="border border-black p-1 text-center align-middle bg-white w-[80px]">
                          <div className="flex flex-col gap-1 items-center justify-center font-mono text-[9.5px] leading-none">
                            <span className={`inline-block px-1 py-0.5 rounded-sm whitespace-nowrap ${
                              item.selectedAnswer === '우수'
                                ? 'font-black text-black border border-black bg-slate-150 print:bg-slate-200'
                                : 'text-slate-400 font-normal'
                            }`}>
                              우수 : {item.scoreOptions?.우수 ?? item.maxScore}
                            </span>
                            <span className={`inline-block px-1 py-0.5 rounded-sm whitespace-nowrap ${
                              item.selectedAnswer === '보통'
                                ? 'font-black text-black border border-black bg-slate-150 print:bg-slate-200'
                                : 'text-slate-400 font-normal'
                            }`}>
                              보통 : {item.scoreOptions?.보통 ?? Math.round(item.maxScore / 2)}
                            </span>
                            <span className={`inline-block px-1 py-0.5 rounded-sm whitespace-nowrap ${
                              item.selectedAnswer === '미흡'
                                ? 'font-black text-black border border-black bg-slate-150 print:bg-slate-200'
                                : 'text-slate-400 font-normal'
                            }`}>
                              미흡 : {item.scoreOptions?.미흡 ?? 0}
                            </span>
                          </div>
                        </td>
                        {/* 지적/평가의견 */}
                        <td className="border border-black p-2 text-left align-top text-[10.5px] bg-white text-slate-800 leading-relaxed break-words">
                          {item.comment ? (
                            <div className="font-medium whitespace-pre-wrap">{item.comment}</div>
                          ) : (
                            <span className="text-slate-350">-</span>
                          )}
                        </td>
                        {/* 현장 개선요구사항 */}
                        <td className="border border-black p-2 text-left align-top text-[10.5px] bg-white text-slate-900 leading-relaxed font-medium break-words">
                          {item.requirement ? (
                            <div className="font-semibold text-slate-950 whitespace-pre-wrap">{item.requirement}</div>
                          ) : (
                            <span className="text-slate-350">-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 사진 첨부 이력 - 화면 미리보기용 (인쇄 모드에서는 숨김) */}
          <div className="mt-8 no-print avoid-break">
            <h3 className="text-sm font-bold text-slate-800 mb-3 border-l-4 border-indigo-600 pl-2">📷 점검 현장 실물 증빙 도판 (Photo Gallery)</h3>
            {galleryPhotos.length > 0 ? (
              <div className="photo-screen-gallery gap-4">
                {galleryPhotos.map((photo, idx) => (
                  <div key={photo.photoId || `screen-photo-${idx}`} className="photo-box aspect-video bg-slate-50 p-1.5 rounded-xl border border-slate-200 flex flex-col justify-between">
                    <div className="w-full h-24 bg-slate-900 rounded-lg overflow-hidden flex items-center justify-center">
                      <PhotoImage photo={photo} alt={photo.caption || 'Photo'} className="w-full h-full object-contain" />
                    </div>
                    <p className="text-[9px] font-bold text-slate-600 truncate px-1 mt-1 text-center">{photo.caption || '점검 현장 사진'}</p>
                  </div>
                ))}
              </div>
            ) : (
              <div className="border border-dashed border-slate-200 rounded-xl py-6 text-center text-slate-400 text-[11px] font-semibold bg-slate-50/50">
                등록된 현장 증빙 사진이 없습니다.
              </div>
            )}
          </div>

          {/* 사진 첨부 이력 - 인쇄/PDF 전용 (2열 x 3행, 페이지당 최대 6장 분할 출력, 사진 미존재 시 완전 생략) */}
          {galleryPhotos.length > 0 && (
            <div className="print-only">
              {chunkArray(galleryPhotos, 6).map((pagePhotos, pageIndex) => (
                <section
                  key={`photo-print-page-${pageIndex}`}
                  className="photo-gallery-print-page"
                >
                  <h2 className="section-title">점검 현장 실물 증빙 도판 (Photo Gallery) - Page {pageIndex + 1}</h2>
                  <div className="photo-print-grid">
                    {pagePhotos.map((photo, pIdx) => (
                      <figure className="photo-print-card" key={photo.photoId || `print-page-${pageIndex}-photo-${pIdx}`}>
                        <div className="photo-print-image-wrap">
                          <PhotoImage 
                            photo={photo} 
                            alt={photo.caption || '점검 현장 사진'} 
                          />
                        </div>
                        <figcaption>{photo.caption || '점검 현장 사진'}</figcaption>
                      </figure>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* 전자서명 이력 검증 대장 */}
          <div className="mt-8 page-break-inside-avoid">
            <h3 className="text-sm font-bold text-slate-800 mb-3 border-l-4 border-indigo-600 pl-2">
              ■ 전자서명 날인 및 이행 검증 이력 (e-Signature Verification Ledger)
            </h3>
            <div className="border border-slate-300 rounded-xl overflow-hidden text-xs bg-white shadow-sm">
              <table className="w-full text-center border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-900 border-b border-slate-200 font-extrabold text-[11px]">
                    <th className="py-2.5 px-3 border-r border-slate-200">구분 (Role)</th>
                    <th className="py-2.5 px-3 border-r border-slate-200">성명 (Name)</th>
                    <th className="py-2.5 px-3 border-r border-slate-200">서명 날인 (Signature / Stamp)</th>
                    <th className="py-2.5 px-3">날인 일시 (Timestamp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-[11px] font-medium text-slate-700">
                  {/* Row 1: 점검자(부) */}
                  <tr className="signature-row">
                    <td className="py-2 px-3 border-r border-slate-250 bg-slate-50/50 font-bold signature-role">점검자(부)</td>
                    <td className="py-2 px-3 border-r border-slate-250 font-extrabold text-slate-800 signature-name">{record.inspectorSecondary || '-'}</td>
                    <td className="py-2 px-3 border-r border-slate-250 text-center signature-cell">
                      <div className="signature-image-wrap">
                        {record.signatures?.inspectorSecondary?.signatureImage ? (
                          <img
                            src={record.signatures.inspectorSecondary.signatureImage}
                            alt="점검자(부) 서명"
                            className="h-8 max-h-8 object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="text-rose-500 font-black text-[10px] signature-empty">미서명 (Unsigned)</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 text-[10px] signature-date">{record.signatures?.inspectorSecondary?.signedAt || '-'}</td>
                  </tr>
                  
                  {/* Row 2: 점검자(정) */}
                  <tr className="signature-row">
                    <td className="py-2 px-3 border-r border-slate-250 bg-slate-50/50 font-bold signature-role">점검자(정)</td>
                    <td className="py-2 px-3 border-r border-slate-250 font-extrabold text-slate-800 signature-name">{record.inspectorPrimary || '-'}</td>
                    <td className="py-2 px-3 border-r border-slate-250 text-center signature-cell">
                      <div className="signature-image-wrap">
                        {record.signatures?.inspectorPrimary?.signatureImage ? (
                          <img
                            src={record.signatures.inspectorPrimary.signatureImage}
                            alt="점검자(정) 서명"
                            className="h-8 max-h-8 object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="text-rose-500 font-black text-[10px] signature-empty">미서명 (Unsigned)</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 text-[10px] signature-date">{record.signatures?.inspectorPrimary?.signedAt || '-'}</td>
                  </tr>

                  {/* Row 3: 안전보건팀장 */}
                  <tr className="signature-row">
                    <td className="py-2 px-3 border-r border-slate-250 bg-slate-50/50 font-bold signature-role">안전보건팀장</td>
                    <td className="py-2 px-3 border-r border-slate-250 font-extrabold text-slate-800 signature-name">{record.inspectorTeamLeader || '-'}</td>
                    <td className="py-2 px-3 border-r border-slate-250 text-center signature-cell">
                      <div className="signature-image-wrap">
                        {record.signatures?.inspectorTeamLeader?.signatureImage ? (
                          <img
                            src={record.signatures.inspectorTeamLeader.signatureImage}
                            alt="안전보건팀장 서명"
                            className="h-8 max-h-8 object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="text-rose-500 font-black text-[10px] signature-empty">미서명 (Unsigned)</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 text-[10px] signature-date">{record.signatures?.inspectorTeamLeader?.signedAt || '-'}</td>
                  </tr>

                  {/* Row 4: 관리감독자 */}
                  <tr className="signature-row">
                    <td className="py-2 px-3 border-r border-slate-250 bg-slate-50/50 font-bold signature-role">관리감독자</td>
                    <td className="py-2 px-3 border-r border-slate-250 font-extrabold text-slate-800 signature-name">{record.auditedSupervisor || '-'}</td>
                    <td className="py-2 px-3 border-r border-slate-250 text-center signature-cell">
                      <div className="signature-image-wrap">
                        {record.signatures?.auditedSupervisor?.signatureImage ? (
                          <img
                            src={record.signatures.auditedSupervisor.signatureImage}
                            alt="관리감독자 서명"
                            className="h-8 max-h-8 object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="text-rose-500 font-black text-[10px] signature-empty">미서명 (Unsigned)</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 text-[10px] signature-date">{record.signatures?.auditedSupervisor?.signedAt || '-'}</td>
                  </tr>

                  {/* Row 5: 안전보건관리담당자 */}
                  <tr className="signature-row">
                    <td className="py-2 px-3 border-r border-slate-250 bg-slate-50/50 font-bold signature-role">안전보건관리담당자</td>
                    <td className="py-2 px-3 border-r border-slate-250 font-extrabold text-slate-800 signature-name">{record.auditedSafetyOfficer || '-'}</td>
                    <td className="py-2 px-3 border-r border-slate-250 text-center signature-cell">
                      <div className="signature-image-wrap">
                        {record.signatures?.auditedSafetyOfficer?.signatureImage ? (
                          <img
                            src={record.signatures.auditedSafetyOfficer.signatureImage}
                            alt="안전보건관리담당자 서명"
                            className="h-8 max-h-8 object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="text-rose-500 font-black text-[10px] signature-empty">미서명 (Unsigned)</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 text-[10px] signature-date">{record.signatures?.auditedSafetyOfficer?.signedAt || '-'}</td>
                  </tr>

                  {/* Row 6: 안전보건총괄책임자 */}
                  <tr className="signature-row">
                    <td className="py-2 px-3 border-r border-slate-250 bg-slate-50/50 font-bold signature-role">안전보건총괄책임자</td>
                    <td className="py-2 px-3 border-r border-slate-250 font-extrabold text-slate-800 signature-name">{record.auditedGeneralManager || '-'}</td>
                    <td className="py-2 px-3 border-r border-slate-250 text-center signature-cell">
                      <div className="signature-image-wrap">
                        {record.signatures?.auditedGeneralManager?.signatureImage ? (
                          <img
                            src={record.signatures.auditedGeneralManager.signatureImage}
                            alt="안전보건총괄책임자 서명"
                            className="h-8 max-h-8 object-contain mix-blend-multiply signature-image"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="text-rose-500 font-black text-[10px] signature-empty">미서명 (Unsigned)</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 text-[10px] signature-date">{record.signatures?.auditedGeneralManager?.signedAt || '-'}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* 최하단 지면 공신력 문구 */}
          <div className="text-center text-[10px] text-slate-400 mt-16 pt-4 border-t border-slate-200">
            <p>본 서류는 Safety Guardians 안전 보건 자동화 시스템에 의해 정식 승인되어 기록 보정 처리된 지면 보고서입니다.</p>
            <p className="mt-1 font-mono">System Audit Token: {record.id.substring(0, 13).toUpperCase()}-GIS-PROJECT</p>
          </div>

        </div>

      </div>

      {/* 사후보완 대화상자 */}
      {isPostEditOpen && record && (
        <PostCompletionEditModal
          isOpen={isPostEditOpen}
          onClose={() => setIsPostEditOpen(false)}
          record={record}
          currentUser={{
            uid: currentUser?.uid || 'user',
            name: currentUser?.name || '안전관리자',
            role: currentUser?.role
          }}
          onRecordUpdated={updated => {
            if (onRecordUpdated) onRecordUpdated(updated);
          }}
        />
      )}
    </div>,
    document.getElementById('print-root')!
  );
}
