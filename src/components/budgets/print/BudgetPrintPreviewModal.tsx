/**
 * @file BudgetPrintPreviewModal.tsx
 * @description 예산계획 및 예산실적 인쇄 / A3·A4 PDF 저장 모달 컴포넌트입니다.
 *              [A3 가로 PDF 다운로드]와 [브라우저 인쇄] 기능을 분리하고,
 *              단계별 상세 오류 정보 및 안전모드(Safe Mode) 재시도 및 오류 복사 기능을 지원합니다.
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { BudgetPlanItem, BudgetActualItem, YearlyBudget } from '../../../types';
import { WORKPLACES, getWorkplaceById } from '../../../data/workplaces';
import BudgetPlanPrintView, { SingleWorkplacePlanPrintData } from './BudgetPlanPrintView';
import BudgetActualPrintView, { SingleWorkplaceActualPrintData } from './BudgetActualPrintView';
import {
  Printer,
  Eye,
  X,
  AlertTriangle,
  FileDown,
  CheckCircle2,
  Sliders,
  Loader2,
  HelpCircle,
  Copy,
  ShieldAlert,
  RefreshCw,
} from 'lucide-react';
import { logFunctionCall, logEvent } from '../../../utils/logger';
import {
  generateBudgetPdf,
  BudgetPdfGenerationError,
  PdfGenerationStage,
} from '../../../utils/budgets/budgetPdfExport';

interface BudgetPrintPreviewModalProps {
  docType: 'plan' | 'actual';
  selectedYear: string;
  workplaceName: string;
  workplaceId: string;
  isSuperAdmin: boolean;
  currentPlanItems: BudgetPlanItem[];
  currentActualItems: BudgetActualItem[];
  savedYearlyBudget: YearlyBudget;
  onClose: () => void;
}

interface PdfErrorInfo {
  stage: PdfGenerationStage;
  stageLabel: string;
  message: string;
  originalErrorMsg?: string;
}

const STAGE_LABELS: Record<PdfGenerationStage, string> = {
  'prepare-source': 'PDF 레이아웃 준비 (prepare-source)',
  'wait-fonts': '폰트 로딩 대기 (wait-fonts)',
  'wait-images': '이미지 및 로고 로딩 (wait-images)',
  'capture-canvas': '화면 캡처 및 그래픽 처리 (capture-canvas)',
  'canvas-to-image': 'PDF 이미지 데이터 변환 (canvas-to-image)',
  'create-pdf': 'PDF 문서 규격 초기화 (create-pdf)',
  'add-image': 'PDF 페이지 내 표 배치 (add-image)',
  'save-file': 'PDF 파일 다운로드 저장 (save-file)',
};

export const BudgetPrintPreviewModal: React.FC<BudgetPrintPreviewModalProps> = ({
  docType,
  selectedYear,
  workplaceName,
  workplaceId,
  isSuperAdmin,
  currentPlanItems,
  currentActualItems,
  savedYearlyBudget,
  onClose,
}) => {
  logFunctionCall('BudgetPrintPreviewModal.render', { docType, selectedYear, workplaceName, isSuperAdmin });

  // 1. 상태 설정
  const [printScope, setPrintScope] = useState<'single' | 'all'>('single');
  const [includeEmptyWorkplaces, setIncludeEmptyWorkplaces] = useState<boolean>(false);
  const [paperSize, setPaperSize] = useState<'A3' | 'A4'>('A3');
  const [includeQ4Details, setIncludeQ4Details] = useState<boolean>(false);

  // PDF 생성 중 상태 및 상세 오류 상태
  const [isGeneratingPdf, setIsGeneratingPdf] = useState<boolean>(false);
  const [pdfProgressText, setPdfProgressText] = useState<string>('');
  const [pdfErrorMessage, setPdfErrorMessage] = useState<string | null>(null);
  const [pdfErrorInfo, setPdfErrorInfo] = useState<PdfErrorInfo | null>(null);

  // 미저장 데이터 비교
  const savedPlanItems = savedYearlyBudget?.plan?.items || [];
  const savedActualItems = savedYearlyBudget?.actual?.items || [];

  const isPlanDirty = JSON.stringify(currentPlanItems) !== JSON.stringify(savedPlanItems);
  const isActualDirty = JSON.stringify(currentActualItems) !== JSON.stringify(savedActualItems);
  const hasUnsavedChanges = docType === 'plan' ? isPlanDirty : isActualDirty;

  const [useCurrentScreenData, setUseCurrentScreenData] = useState<boolean>(true);

  const currentWpInfo = getWorkplaceById(workplaceId);
  const printTimestamp = new Date().toLocaleString('ko-KR', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // 데이터 상태 라벨
  const dataStatus =
    hasUnsavedChanges && useCurrentScreenData
      ? '임시 화면값 기준 출력'
      : '저장 완료';

  // 2. 전체 사업장 데이터 빌드
  const buildPlanDataList = (): SingleWorkplacePlanPrintData[] => {
    if (printScope === 'single') {
      const activePlanItems =
        hasUnsavedChanges && useCurrentScreenData ? currentPlanItems : savedPlanItems;

      return [
        {
          workplaceId,
          workplaceName,
          region: currentWpInfo?.region || '',
          planItems: activePlanItems,
          updatedAt: savedYearlyBudget?.plan?.updatedAt,
          hasData: activePlanItems.length > 0,
        },
      ];
    }

    // 전사 전체 사업장 출력 모드
    const storedMapRaw = localStorage.getItem('safety_guardians_workplace_status_map');
    let statusMap: Record<string, any> = {};
    if (storedMapRaw) {
      try {
        statusMap = JSON.parse(storedMapRaw);
      } catch (_) {
        statusMap = {};
      }
    }

    const list: SingleWorkplacePlanPrintData[] = [];

    WORKPLACES.forEach((wp) => {
      if (wp.id === workplaceId) {
        const activePlanItems =
          hasUnsavedChanges && useCurrentScreenData ? currentPlanItems : savedPlanItems;
        list.push({
          workplaceId: wp.id,
          workplaceName: wp.name,
          region: wp.region,
          planItems: activePlanItems,
          updatedAt: savedYearlyBudget?.plan?.updatedAt,
          hasData: activePlanItems.length > 0,
        });
      } else {
        const wpStatus = statusMap[wp.id] || {};
        const yearly = wpStatus.budgetManagement?.years?.[selectedYear] || {};
        const pItems: BudgetPlanItem[] = yearly.plan?.items || [];
        const hasData = pItems.some(
          (item) =>
            Object.values(item.monthlyPlan || {}).some((v) => v !== null && v > 0) ||
            item.budgetBasis?.trim() !== ''
        );

        if (hasData || includeEmptyWorkplaces) {
          list.push({
            workplaceId: wp.id,
            workplaceName: wp.name,
            region: wp.region,
            planItems: pItems,
            updatedAt: yearly.plan?.updatedAt,
            hasData,
          });
        }
      }
    });

    return list;
  };

  const buildActualDataList = (): SingleWorkplaceActualPrintData[] => {
    if (printScope === 'single') {
      const activePlanItems = currentPlanItems.length > 0 ? currentPlanItems : savedPlanItems;
      const activeActualItems =
        hasUnsavedChanges && useCurrentScreenData ? currentActualItems : savedActualItems;

      return [
        {
          workplaceId,
          workplaceName,
          region: currentWpInfo?.region || '',
          planItems: activePlanItems,
          actualItems: activeActualItems,
          updatedAt: savedYearlyBudget?.actual?.updatedAt,
          hasData: activeActualItems.length > 0,
        },
      ];
    }

    // 전사 전체 사업장 출력 모드
    const storedMapRaw = localStorage.getItem('safety_guardians_workplace_status_map');
    let statusMap: Record<string, any> = {};
    if (storedMapRaw) {
      try {
        statusMap = JSON.parse(storedMapRaw);
      } catch (_) {
        statusMap = {};
      }
    }

    const list: SingleWorkplaceActualPrintData[] = [];

    WORKPLACES.forEach((wp) => {
      if (wp.id === workplaceId) {
        const activePlanItems = currentPlanItems.length > 0 ? currentPlanItems : savedPlanItems;
        const activeActualItems =
          hasUnsavedChanges && useCurrentScreenData ? currentActualItems : savedActualItems;
        list.push({
          workplaceId: wp.id,
          workplaceName: wp.name,
          region: wp.region,
          planItems: activePlanItems,
          actualItems: activeActualItems,
          updatedAt: savedYearlyBudget?.actual?.updatedAt,
          hasData: activeActualItems.length > 0,
        });
      } else {
        const wpStatus = statusMap[wp.id] || {};
        const yearly = wpStatus.budgetManagement?.years?.[selectedYear] || {};
        const pItems: BudgetPlanItem[] = yearly.plan?.items || [];
        const aItems: BudgetActualItem[] = yearly.actual?.items || [];
        const hasData = aItems.some((item) =>
          Object.values(item.monthlyActual || {}).some((v) => v !== null && v > 0)
        );

        if (hasData || includeEmptyWorkplaces) {
          list.push({
            workplaceId: wp.id,
            workplaceName: wp.name,
            region: wp.region,
            planItems: pItems,
            actualItems: aItems,
            updatedAt: yearly.actual?.updatedAt,
            hasData,
          });
        }
      }
    });

    return list;
  };

  const planDataList = buildPlanDataList();
  const actualDataList = buildActualDataList();

  // 제목 태그 빌드
  const docTitleBase =
    docType === 'plan'
      ? printScope === 'all'
        ? `${selectedYear}년_전사업장_예산계획`
        : `${selectedYear}년_${workplaceName}_예산계획`
      : printScope === 'all'
      ? `${selectedYear}년_전사업장_예산실적`
      : `${selectedYear}년_${workplaceName}_예산실적`;

  // 3. 브라우저 인쇄 실행
  const handleExecutePrint = () => {
    logFunctionCall('BudgetPrintPreviewModal.handleExecutePrint');
    setPdfErrorMessage(null);
    setPdfErrorInfo(null);

    const originalTitle = document.title;
    document.title = `${docTitleBase}_인쇄`;

    document.body.classList.add('print-modal-open');
    if (paperSize === 'A3') {
      document.body.classList.add('print-a3-landscape');
    } else {
      document.body.classList.add('print-landscape');
    }

    logEvent('PRINT_STARTED', `Started printing [${docTitleBase}]`);

    window.print();

    const cleanup = () => {
      document.title = originalTitle;
      document.body.classList.remove('print-modal-open', 'print-a3-landscape', 'print-landscape');
    };

    window.addEventListener('afterprint', cleanup, { once: true });
    setTimeout(cleanup, 1500);
  };

  // 4. 고정 규격 A3/A4 Landscape PDF 다운로드 실행
  const handleDownloadPdf = async (forceSafe: boolean = false) => {
    logFunctionCall('BudgetPrintPreviewModal.handleDownloadPdf', { forceSafe });
    if (isGeneratingPdf) return;

    setIsGeneratingPdf(true);
    setPdfErrorMessage(null);
    setPdfErrorInfo(null);
    setPdfProgressText(forceSafe ? '안전모드로 PDF 준비 중...' : 'PDF 문서 준비 중...');

    try {
      const pdfContainer = document.getElementById('budget-pdf-container');
      if (!pdfContainer) {
        throw new BudgetPdfGenerationError(
          'prepare-source',
          'PDF 생성용 컨테이너 DOM 요소를 찾을 수 없습니다.'
        );
      }

      await generateBudgetPdf({
        containerElement: pdfContainer,
        docTitle: docTitleBase,
        paperSize: paperSize,
        forceSafeMode: forceSafe,
        onProgress: (statusText) => setPdfProgressText(statusText),
      });

      logEvent('PDF_DOWNLOAD_SUCCESS', `Downloaded PDF [${docTitleBase}]`);
    } catch (err: any) {
      console.error('PDF 다운로드 처리 실패:', err);

      const stage: PdfGenerationStage =
        err instanceof BudgetPdfGenerationError ? err.stage : 'capture-canvas';
      const stageLabel = STAGE_LABELS[stage] || stage;
      const message = err?.message || `${paperSize} 가로 PDF 파일 생성에 실패했습니다.`;
      const originalMsg =
        err?.originalError instanceof Error
          ? err.originalError.message
          : err?.originalError
          ? String(err.originalError)
          : undefined;

      setPdfErrorInfo({
        stage,
        stageLabel,
        message,
        originalErrorMsg: originalMsg,
      });
      setPdfErrorMessage(`${paperSize} 가로 PDF 파일 생성 실패 (단계: ${stageLabel})`);

      logEvent('PDF_DOWNLOAD_FAILED', `${stage}: ${message}`);
    } finally {
      setIsGeneratingPdf(false);
      setPdfProgressText('');
    }
  };

  // 오류 상세 정보 클립보드 복사
  const handleCopyErrorDetails = () => {
    if (!pdfErrorInfo) return;
    const errorText = `[SAFETY GUARDIANS - A3/A4 가로 PDF 생성 오류 상세 정보]
- 일시: ${new Date().toLocaleString()}
- 문서 종류: ${docType === 'plan' ? '예산계획수립' : '예산실적관리'}
- 규격: ${paperSize} 가로 (Landscape)
- 사업장: ${workplaceName}
- 연도: ${selectedYear}년
- 실패 단계: ${pdfErrorInfo.stageLabel}
- 오류 원인: ${pdfErrorInfo.message}
${pdfErrorInfo.originalErrorMsg ? `- 원본 기술 상세: ${pdfErrorInfo.originalErrorMsg}` : ''}
- 브라우저 환경: ${navigator.userAgent}
`;

    navigator.clipboard.writeText(errorText).then(
      () => alert('오류 상세 정보가 클립보드에 복사되었습니다.'),
      () => alert('클립보드 복사에 실패했습니다.')
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto print:hidden">
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-6xl w-full flex flex-col max-h-[92vh] overflow-hidden animate-in fade-in zoom-in duration-150">
        {/* 모달 상단 헤더 */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-600 rounded-xl">
              <Printer className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="text-base font-black tracking-tight">
                {docType === 'plan' ? '예산계획수립' : '예산실적관리'} 인쇄 및 PDF 저장
              </h3>
              <p className="text-xs text-slate-400">
                A3 가로 PDF를 직접 다운로드하거나 브라우저 인쇄 옵션을 지정하여 출력합니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isGeneratingPdf}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 모달 메인 그리드 */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 overflow-hidden">
          {/* 좌측: 인쇄 및 PDF 설정 패널 (4 cols) */}
          <div className="lg:col-span-4 p-5 bg-slate-50 border-r border-slate-200 space-y-4 overflow-y-auto">
            <div className="flex items-center gap-1.5 text-xs font-black text-slate-800 border-b border-slate-200 pb-2">
              <Sliders className="w-4 h-4 text-indigo-600" />
              문서 및 출력 옵션 설정
            </div>

            {/* 1. 기본 문서 정보 */}
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">문서 종류:</span>
                <span className="font-extrabold text-slate-900">
                  {docType === 'plan' ? '예산계획수립' : '예산실적관리'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">조회 연도:</span>
                <span className="font-extrabold text-indigo-700">{selectedYear}년</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">사업장:</span>
                <span className="font-extrabold text-slate-900">
                  {workplaceName} ({currentWpInfo?.region})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-bold">표시 단위:</span>
                <span className="font-extrabold text-emerald-800">단위: 천원</span>
              </div>
            </div>

            {/* 2. 미저장 변경사항 안내 및 선택 */}
            {hasUnsavedChanges && (
              <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-2xl space-y-2.5 text-xs text-amber-950">
                <div className="flex items-center gap-1.5 font-black text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>저장되지 않은 화면 수정값이 있습니다.</span>
                </div>
                <p className="text-[11px] text-amber-800 leading-snug">
                  현재 작성 중인 임시 변경사항을 출력물에 포함할지 선택해 주세요.
                </p>
                <div className="space-y-1.5 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer font-bold">
                    <input
                      type="radio"
                      name="unsavedDataChoice"
                      checked={useCurrentScreenData === true}
                      onChange={() => setUseCurrentScreenData(true)}
                      className="text-amber-600 focus:ring-amber-500"
                    />
                    <span>현재 화면값으로 출력 (임시)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer font-bold">
                    <input
                      type="radio"
                      name="unsavedDataChoice"
                      checked={useCurrentScreenData === false}
                      onChange={() => setUseCurrentScreenData(false)}
                      className="text-amber-600 focus:ring-amber-500"
                    />
                    <span>마지막 저장값으로 출력</span>
                  </label>
                </div>
              </div>
            )}

            {/* 3. 출력 범위 설정 */}
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200 space-y-2 text-xs">
              <label className="font-extrabold text-slate-800 block mb-1">
                출력 대상 범위:
              </label>

              <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800">
                <input
                  type="radio"
                  name="printScope"
                  value="single"
                  checked={printScope === 'single'}
                  onChange={() => setPrintScope('single')}
                  className="text-indigo-600 focus:ring-indigo-500"
                />
                <span>현재 사업장만 출력 ({workplaceName})</span>
              </label>

              {isSuperAdmin ? (
                <div className="space-y-1.5 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-indigo-900">
                    <input
                      type="radio"
                      name="printScope"
                      value="all"
                      checked={printScope === 'all'}
                      onChange={() => setPrintScope('all')}
                      className="text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>전사 전체 사업장 일괄 출력 (29개소)</span>
                  </label>

                  {printScope === 'all' && (
                    <label className="flex items-center gap-2 pl-6 cursor-pointer text-[11px] text-slate-600">
                      <input
                        type="checkbox"
                        checked={includeEmptyWorkplaces}
                        onChange={(e) => setIncludeEmptyWorkplaces(e.target.checked)}
                        className="rounded text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>데이터가 없는 사업장도 포함하여 생성</span>
                    </label>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-slate-400 italic pl-6">
                  ※ 최고관리자 계정 로그인 시 전사 29개 사업장 일괄 출력 옵션이 활성화됩니다.
                </p>
              )}
            </div>

            {/* 4. 용지 크기 및 PDF 규격 설정 */}
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200 space-y-2 text-xs">
              <label className="font-extrabold text-slate-800 block mb-1">
                용지 규격 선택:
              </label>

              <label className="flex items-start gap-2 cursor-pointer font-bold text-slate-800">
                <input
                  type="radio"
                  name="paperSize"
                  value="A3"
                  checked={paperSize === 'A3'}
                  onChange={() => setPaperSize('A3')}
                  className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                />
                <div>
                  <span className="block font-bold">A3 가로 (420mm × 297mm 추천)</span>
                  <span className="text-[10px] text-slate-500 font-normal leading-tight block mt-0.5">
                    1월~12월 전체 열이 1페이지 폭에 잘림 없이 정확히 수록됩니다.
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-2 cursor-pointer font-bold text-slate-800">
                <input
                  type="radio"
                  name="paperSize"
                  value="A4"
                  checked={paperSize === 'A4'}
                  onChange={() => setPaperSize('A4')}
                  className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                />
                <div>
                  <span className="block font-bold">A4 가로 (297mm × 210mm)</span>
                  <span className="text-[10px] text-slate-500 font-normal leading-tight block mt-0.5">
                    {docType === 'plan'
                      ? '표를 2개 구간(1~6월 / 7~12월)으로 자동 분할하여 출력합니다.'
                      : '표가 A4 가로 너비에 맞춰 자동 조절되어 출력됩니다.'}
                  </span>
                </div>
              </label>
            </div>

            {/* 5. 추가 옵션 */}
            {docType === 'plan' && (
              <div className="bg-white p-3.5 rounded-2xl border border-slate-200 text-xs">
                <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={includeQ4Details}
                    onChange={(e) => setIncludeQ4Details(e.target.checked)}
                    className="rounded text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>전년도 4분기(10~12월) 상세 추정표 포함</span>
                </label>
              </div>
            )}

            {/* 6. 중요 브라우저 인쇄 안내 상자 */}
            <div className="p-3 bg-blue-50/80 border border-blue-200 rounded-2xl text-[11px] text-blue-900 space-y-1.5">
              <div className="flex items-center gap-1.5 font-extrabold text-blue-950">
                <HelpCircle className="w-4 h-4 text-blue-600 shrink-0" />
                <span>브라우저 인쇄 시 필수 안내</span>
              </div>
              <p className="text-slate-700 leading-snug">
                웹브라우저는 실제 프린터의 용지 크기와 방향을 자동으로 강제할 수 없습니다.
              </p>
              <p className="text-slate-600 leading-snug font-medium">
                인쇄창에서 <strong className="text-blue-900">용지 크기(A3/A4)</strong>와{' '}
                <strong className="text-blue-900">가로 방향</strong>을 직접 선택해 주세요.
              </p>
              <div className="text-[10px] text-slate-500 pt-1 border-t border-blue-100">
                ※ 가로 방향 항목이 보이지 않는 경우, [시스템 인쇄 대화상자] 또는 [프린터 속성 / 기본 설정]에서 A3 가로를 지정해 주세요.
              </div>
            </div>
          </div>

          {/* 우측: 미리보기 화면 (8 cols) */}
          <div className="lg:col-span-8 p-5 bg-slate-200/60 overflow-y-auto flex flex-col">
            <div className="flex items-center justify-between mb-3 shrink-0">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-indigo-600" />
                <span className="text-xs font-black text-slate-900">
                  실시간 미리보기 ({paperSize === 'A3' ? 'A3 가로 420mm × 297mm' : 'A4 가로'})
                </span>
                <span className="text-[10px] bg-indigo-100 text-indigo-800 font-extrabold px-2 py-0.5 rounded-full">
                  {printScope === 'all' ? `전사 ${planDataList.length}개 사업장` : '단일 사업장'}
                </span>
              </div>
              <span className="text-[11px] text-slate-500 font-semibold">
                ※ PDF 다운로드 시 이 규격 그대로 저장이 완료됩니다.
              </span>
            </div>

            {/* 상세 오류 안내 박스 */}
            {pdfErrorInfo && (
              <div className="mb-4 p-4 bg-rose-50 border-2 border-rose-300 rounded-2xl text-xs space-y-3 animate-in fade-in">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-rose-900 font-black text-sm">
                    <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0" />
                    <span>{paperSize} 가로 PDF 생성 오류</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPdfErrorInfo(null);
                      setPdfErrorMessage(null);
                    }}
                    className="p-1 text-rose-500 hover:text-rose-900 rounded-lg hover:bg-rose-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="bg-white p-3 rounded-xl border border-rose-200 space-y-1.5 text-slate-800">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-500 w-16 shrink-0">실패 단계:</span>
                    <span className="font-extrabold text-rose-700 bg-rose-100 px-2 py-0.5 rounded-md">
                      {pdfErrorInfo.stageLabel}
                    </span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-slate-500 w-16 shrink-0">오류 내용:</span>
                    <span className="font-bold text-slate-900">{pdfErrorInfo.message}</span>
                  </div>
                  {pdfErrorInfo.originalErrorMsg && (
                    <div className="flex items-start gap-2 text-[11px] text-slate-600 pt-1 border-t border-rose-100">
                      <span className="font-bold text-slate-400 w-16 shrink-0">기술 상세:</span>
                      <span className="font-mono text-slate-700">{pdfErrorInfo.originalErrorMsg}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf(true)}
                    disabled={isGeneratingPdf}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold text-xs transition cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>안전모드(Safe Mode)로 재시도</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyErrorDetails}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg font-bold text-xs transition cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>오류 상세 정보 복사</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExecutePrint}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 rounded-lg font-bold text-xs transition cursor-pointer ml-auto"
                  >
                    <Printer className="w-3.5 h-3.5 text-indigo-600" />
                    <span>브라우저 인쇄 사용</span>
                  </button>
                </div>
              </div>
            )}

            {/* 일반 오류 토스트 메시지 */}
            {pdfErrorMessage && !pdfErrorInfo && (
              <div className="mb-3 p-3 bg-rose-50 border border-rose-300 rounded-xl text-xs font-bold text-rose-800 flex items-center justify-between animate-in fade-in">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{pdfErrorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPdfErrorMessage(null)}
                  className="text-rose-500 hover:text-rose-900 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* 미리보기 캔버스 (A3 가로 비율 안내) */}
            <div className="grow overflow-y-auto bg-white rounded-2xl border border-slate-300 shadow-inner p-4 max-h-[580px]">
              {docType === 'plan' ? (
                <BudgetPlanPrintView
                  selectedYear={selectedYear}
                  dataList={planDataList}
                  paperSize={paperSize}
                  includeQ4Details={includeQ4Details}
                  dataStatus={dataStatus}
                  printTimestamp={printTimestamp}
                />
              ) : (
                <BudgetActualPrintView
                  selectedYear={selectedYear}
                  dataList={actualDataList}
                  dataStatus={dataStatus}
                  printTimestamp={printTimestamp}
                />
              )}
            </div>
          </div>
        </div>

        {/* 모달 하단 분리된 버튼 액션 */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              [A3 가로 PDF 다운로드]를 누르면 실제 420mm × 297mm 정규 규격의 PDF 파일이 생성됩니다.
            </span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={onClose}
              disabled={isGeneratingPdf}
              className="px-4 py-2.5 text-xs font-bold text-slate-600 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition cursor-pointer disabled:opacity-50"
            >
              취소 / 닫기
            </button>

            {/* 버튼 1: 브라우저 인쇄 */}
            <button
              type="button"
              onClick={handleExecutePrint}
              disabled={isGeneratingPdf}
              className="flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold text-slate-800 bg-slate-200 hover:bg-slate-300 rounded-xl transition cursor-pointer disabled:opacity-50"
              title="브라우저 인쇄창을 엽니다 (용지 및 방향 수동 선택 필요)"
            >
              <Printer className="w-4 h-4 text-slate-700" />
              <span>브라우저 인쇄</span>
            </button>

            {/* 버튼 2: A3/A4 가로 PDF 다운로드 (기본 권장) */}
            <button
              type="button"
              onClick={() => handleDownloadPdf(false)}
              disabled={isGeneratingPdf}
              className="flex items-center gap-2 px-6 py-2.5 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition shadow-md hover:scale-[1.01] cursor-pointer disabled:opacity-75"
            >
              {isGeneratingPdf ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                  <span>{pdfProgressText || 'PDF 생성 중...'}</span>
                </>
              ) : (
                <>
                  <FileDown className="w-4 h-4 text-white" />
                  <span>{paperSize} 가로 PDF 다운로드</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* 인쇄 전용 백그라운드 렌더링 노드 (DOM 인쇄 출력 영역) */}
      {createPortal(
        <div id="budget-print-root" className="print-only">
          {docType === 'plan' ? (
            <BudgetPlanPrintView
              selectedYear={selectedYear}
              dataList={planDataList}
              paperSize={paperSize}
              includeQ4Details={includeQ4Details}
              dataStatus={dataStatus}
              printTimestamp={printTimestamp}
            />
          ) : (
            <BudgetActualPrintView
              selectedYear={selectedYear}
              dataList={actualDataList}
              dataStatus={dataStatus}
              printTimestamp={printTimestamp}
            />
          )}
        </div>,
        document.body
      )}

      {/* PDF 생성을 위한 고정 규격 Offscreen DOM (화면 보이지 않음) */}
      {createPortal(
        <div
          id="budget-pdf-container"
          data-budget-pdf-source="true"
          style={{
            position: 'fixed',
            left: '-10000px',
            top: 0,
            width: paperSize === 'A3' ? '404mm' : '281mm',
            backgroundColor: '#ffffff',
            color: '#0f172a',
            zIndex: -9999,
            pointerEvents: 'none',
          }}
        >
          {docType === 'plan' ? (
            <BudgetPlanPrintView
              selectedYear={selectedYear}
              dataList={planDataList}
              paperSize={paperSize}
              includeQ4Details={includeQ4Details}
              dataStatus={dataStatus}
              printTimestamp={printTimestamp}
            />
          ) : (
            <BudgetActualPrintView
              selectedYear={selectedYear}
              dataList={actualDataList}
              dataStatus={dataStatus}
              printTimestamp={printTimestamp}
            />
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

export default BudgetPrintPreviewModal;
