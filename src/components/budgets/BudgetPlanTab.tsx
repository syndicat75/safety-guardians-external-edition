/**
 * @file BudgetPlanTab.tsx
 * @description 사업장별/연도별 안전보건 예산계획 수립(8-1. 예산계획수립) 그리드 및 
 *              자동계산, 전년대비 증감률, 1~12월 계획 직접 입력, 전년도 Q4 추정 모달,
 *              예산근거 입력, CSV 업로드 미리보기 및 저장 연동 UI 컴포넌트입니다.
 */

import React, { useRef, useState } from 'react';
import { BudgetPlanItem, BudgetActualItem, YearlyBudget } from '../../types';
import { STANDARD_BUDGET_ITEMS } from '../../config/budgetConfig';
import { 
  calculatePlanItemTotal, 
  calculateYearOverYearChangeRate,
  calculateQ4AppliedTotal
} from '../../utils/budgets/budgetCalculations';
import { 
  parseBudgetPlanCSV, 
  exportBudgetPlanToCSV, 
  generateBudgetPlanTemplateCSV 
} from '../../utils/budgets/budgetCSVHandler';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { Upload, Download, Info, FileSpreadsheet, Save, X, Check, Edit3, Printer } from 'lucide-react';
import BudgetPrintPreviewModal from './print/BudgetPrintPreviewModal';

interface BudgetPlanTabProps {
  selectedYear: string;
  onYearChange: (year: string) => void;
  yearlyBudget: YearlyBudget;
  onPlanChange: (updatedPlanItems: BudgetPlanItem[]) => void;
  readOnly: boolean;
  workplaceName: string;
  workplaceId?: string;
  isSuperAdmin?: boolean;
  onSave?: () => void;
}

/**
 * 숫자를 천단위 쉼표 포맷 문자열로 변환 (입력칸 표시용)
 */
function formatAmountForInput(val: number | null | undefined): string {
  if (val === null || val === undefined) return '';
  return val.toLocaleString();
}

/**
 * 쉼표가 포함된 입력 문자열을 숫자(number) 또는 null로 변환
 */
function parseAmountFromInput(inputStr: string): number | null {
  if (!inputStr) return null;
  const cleaned = inputStr.replace(/,/g, '').trim();
  if (cleaned === '' || cleaned === '-') return null;
  const parsed = parseInt(cleaned, 10);
  if (isNaN(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * 8-1. 예산계획수립 화면 컴포넌트
 */
export default function BudgetPlanTab({
  selectedYear,
  onYearChange,
  yearlyBudget,
  onPlanChange,
  readOnly,
  workplaceName,
  workplaceId,
  isSuperAdmin,
  onSave,
}: BudgetPlanTabProps) {
  logFunctionCall('BudgetPlanTab.render', { selectedYear, workplaceName, readOnly });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevYear = String(parseInt(selectedYear, 10) - 1);

  // 인쇄 및 PDF 저장 모달 상태
  const [isPrintModalOpen, setIsPrintModalOpen] = useState<boolean>(false);

  // Q4 추정액 입력 모달 상태
  const [q4ModalItem, setQ4ModalItem] = useState<{
    itemCode: string;
    itemName: string;
    q4Estimate: { '10': number | null; '11': number | null; '12': number | null };
  } | null>(null);

  // CSV 업로드 미리보기 모달 상태
  const [previewModalData, setPreviewModalData] = useState<{
    fileName: string;
    parsedItems: BudgetPlanItem[];
    grandTotal: number;
  } | null>(null);

  // 6개 표준 항목 매핑 및 누락 보완
  const planItemsMap: Record<string, BudgetPlanItem> = {};
  (yearlyBudget?.plan?.items || []).forEach((item) => {
    planItemsMap[item.itemCode] = item;
  });

  const actualItemsMap: Record<string, BudgetActualItem> = {};
  (yearlyBudget?.actual?.items || []).forEach((item) => {
    actualItemsMap[item.itemCode] = item;
  });

  const fullPlanItems: BudgetPlanItem[] = STANDARD_BUDGET_ITEMS.map((def) => {
    const existing = planItemsMap[def.itemCode];
    return existing || {
      itemCode: def.itemCode,
      itemName: def.itemName,
      previousYearJanToSepActual: 0,
      previousYearQ4Estimate: { '10': null, '11': null, '12': null },
      monthlyPlan: {
        '01': null, '02': null, '03': null, '04': null, '05': null, '06': null,
        '07': null, '08': null, '09': null, '10': null, '11': null, '12': null,
      },
      budgetBasis: '',
    };
  });

  /**
   * 단일 필드 변경 핸들러
   */
  const handleItemFieldChange = (
    itemCode: string,
    field: 'previousYearJanToSepActual' | 'budgetBasis',
    value: any
  ) => {
    logFunctionCall('BudgetPlanTab.handleItemFieldChange', { itemCode, field, value });

    const updated = fullPlanItems.map((item) => {
      if (item.itemCode === itemCode) {
        return {
          ...item,
          [field]: field === 'previousYearJanToSepActual' ? Math.max(0, Number(value) || 0) : String(value || ''),
        };
      }
      return item;
    });

    onPlanChange(updated);
  };

  /**
   * 월별 계획 금액 변경 핸들러 (쉼표 자동 처리)
   */
  const handleMonthlyPlanChange = (itemCode: string, monthKey: string, rawVal: string) => {
    logFunctionCall('BudgetPlanTab.handleMonthlyPlanChange', { itemCode, monthKey, rawVal });

    const parsedVal = parseAmountFromInput(rawVal);

    const updated = fullPlanItems.map((item) => {
      if (item.itemCode === itemCode) {
        return {
          ...item,
          monthlyPlan: {
            ...item.monthlyPlan,
            [monthKey]: parsedVal,
          },
        };
      }
      return item;
    });

    onPlanChange(updated);
  };

  /**
   * 전년도 Q4 추정액 모달 오픈
   */
  const handleOpenQ4Modal = (itemCode: string, itemName: string) => {
    const target = fullPlanItems.find((i) => i.itemCode === itemCode);
    const q4 = target?.previousYearQ4Estimate || { '10': null, '11': null, '12': null };
    setQ4ModalItem({
      itemCode,
      itemName,
      q4Estimate: { ...q4 },
    });
  };

  /**
   * 전년도 Q4 추정액 저장 적용
   */
  const handleSaveQ4Modal = () => {
    if (!q4ModalItem) return;

    const updated = fullPlanItems.map((item) => {
      if (item.itemCode === q4ModalItem.itemCode) {
        return {
          ...item,
          previousYearQ4Estimate: { ...q4ModalItem.q4Estimate },
        };
      }
      return item;
    });

    onPlanChange(updated);
    setQ4ModalItem(null);
  };

  /**
   * CSV 파일 선택 핸들러 (파싱 후 미리보기 모달 띄우기)
   */
  const handleCSVUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('BudgetPlanTab.handleCSVUploadFile');
    const file = e.target.files?.[0];
    if (!file) return;

    const fileName = file.name;
    const reader = new FileReader();
    reader.onload = (event) => {
      const csvText = event.target?.result as string;
      const result = parseBudgetPlanCSV(csvText, workplaceName);

      if (!result.success) {
        alert(result.error || 'CSV 파일 검증에 실패했습니다.');
        return;
      }

      if (result.items && result.items.length > 0) {
        let total = 0;
        result.items.forEach((item) => {
          total += calculatePlanItemTotal(item);
        });

        // 즉시 Firestore 저장하지 않고 미리보기 모달에 먼저 표시
        setPreviewModalData({
          fileName,
          parsedItems: result.items,
          grandTotal: total,
        });
        logEvent('CSV_PARSED', `Parsed plan CSV file [${fileName}] for preview`);
      }
    };
    reader.readAsText(file, 'UTF-8');

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  /**
   * CSV 미리보기 데이터를 실제 표(state)에 반영
   */
  const handleApplyCSVPreviewToTable = () => {
    if (!previewModalData) return;
    onPlanChange(previewModalData.parsedItems);
    setPreviewModalData(null);
    logEvent('CSV_APPLIED', `Applied plan CSV data to UI table for [${workplaceName}]`);
    alert('CSV 예산계획 데이터가 화면 표에 반영되었습니다.\n저장을 원하시면 우측의 [예산 변경사항 저장] 버튼을 누르십시오.');
  };

  /**
   * CSV 양식 다운로드
   */
  const handleDownloadTemplateCSV = () => {
    logFunctionCall('BudgetPlanTab.handleDownloadTemplateCSV');
    const csvContent = generateBudgetPlanTemplateCSV(selectedYear, workplaceName);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${workplaceName}_${selectedYear}년_예산계획수립_작성양식.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logEvent('CSV_TEMPLATE_DOWNLOAD', `Downloaded template CSV for [${workplaceName}]`);
  };

  /**
   * 입력자료 CSV 다운로드
   */
  const handleDownloadDataCSV = () => {
    logFunctionCall('BudgetPlanTab.handleDownloadDataCSV');
    const csvContent = exportBudgetPlanToCSV(fullPlanItems, selectedYear, workplaceName);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${workplaceName}_${selectedYear}년_예산계획수립_입력자료.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logEvent('CSV_DATA_DOWNLOAD', `Downloaded data CSV for [${workplaceName}] year ${selectedYear}`);
  };

  // 총계 누적 계산
  let grandJanToSep = 0;
  let grandQ4Total = 0;
  let grandPrevYearBudgetActual = 0;
  let grandCurrentPlanTotal = 0;
  const monthlyTotals: Record<string, number> = {};
  for (let m = 1; m <= 12; m++) {
    monthlyTotals[String(m).padStart(2, '0')] = 0;
  }

  fullPlanItems.forEach((item) => {
    const actItem = actualItemsMap[item.itemCode];
    const itemJanToSep = item.previousYearJanToSepActual || 0;
    const itemQ4Applied = calculateQ4AppliedTotal(item.previousYearQ4Estimate, actItem?.monthlyActual);
    const itemPrevYearBudgetActual = itemJanToSep + itemQ4Applied;
    const itemPlanTotal = calculatePlanItemTotal(item);

    grandJanToSep += itemJanToSep;
    grandQ4Total += itemQ4Applied;
    grandPrevYearBudgetActual += itemPrevYearBudgetActual;
    grandCurrentPlanTotal += itemPlanTotal;

    for (let m = 1; m <= 12; m++) {
      const mKey = String(m).padStart(2, '0');
      const val = item.monthlyPlan[mKey];
      if (typeof val === 'number' && Number.isFinite(val)) {
        monthlyTotals[mKey] += val;
      }
    }
  });

  const grandChangeRate = calculateYearOverYearChangeRate(grandCurrentPlanTotal, grandPrevYearBudgetActual);

  return (
    <div className="space-y-4">
      {/* 1. 상단 툴바 (연도 셀렉터 & 4개 주요 액션 버튼) */}
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80 shadow-3xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <label className="text-xs font-bold text-slate-700">조회연도:</label>
            <select
              value={selectedYear}
              onChange={(e) => onYearChange(e.target.value)}
              className="px-3 py-1.5 text-xs font-black bg-white border border-slate-300 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              <option value="2025">2025년</option>
              <option value="2026">2026년</option>
              <option value="2027">2027년</option>
              <option value="2028">2028년</option>
            </select>
          </div>
          <span className="text-[11px] font-extrabold text-indigo-800 bg-indigo-50 border border-indigo-200/80 px-3 py-1 rounded-xl">
            단위: 천원 (KRW_THOUSAND)
          </span>
        </div>

        {/* 필수 4개 버튼 영역 */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleDownloadTemplateCSV}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition cursor-pointer shadow-3xs"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" />
            CSV 양식 다운로드
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleCSVUploadFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition cursor-pointer shadow-3xs"
          >
            <Upload className="w-3.5 h-3.5 text-emerald-600" />
            CSV 업로드
          </button>

          <button
            type="button"
            onClick={handleDownloadDataCSV}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-xl transition cursor-pointer shadow-3xs"
          >
            <Download className="w-3.5 h-3.5 text-indigo-600" />
            입력자료 CSV 다운로드
          </button>

          <button
            type="button"
            onClick={() => setIsPrintModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded-xl transition cursor-pointer shadow-3xs"
          >
            <Printer className="w-3.5 h-3.5 text-amber-700" />
            인쇄/PDF 저장
          </button>

          {onSave && (
            <button
              type="button"
              onClick={onSave}
              className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition cursor-pointer shadow-sm hover:scale-[1.01]"
            >
              <Save className="w-3.5 h-3.5" />
              예산 변경사항 저장
            </button>
          )}
        </div>
      </div>

      {/* 2. 이용 가이드라인 (요구사항 19번 반영) */}
      <div className="bg-amber-50/80 border border-amber-200 p-3.5 rounded-2xl text-[11px] text-amber-900 space-y-2">
        <div className="flex items-center gap-1.5 font-bold text-xs text-amber-950">
          <Info className="w-4 h-4 text-amber-600 shrink-0" />
          <span>안전보건 예산계획수립 사용 가이드</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 border-t border-amber-200/60">
          <div>
            <span className="font-extrabold text-amber-950 block mb-0.5">[직접 입력 사용순서]</span>
            <ol className="list-decimal list-inside space-y-0.5 text-slate-700">
              <li>월별 금액 직접 입력 (천원 단위, 숫자/쉼표 입력 가능)</li>
              <li>전년도 10~12월 셀 클릭 후 추정액 입력</li>
              <li>우측 예산근거 입력</li>
              <li>우측 상단 <strong>[예산 변경사항 저장]</strong> 클릭</li>
            </ol>
          </div>
          <div>
            <span className="font-extrabold text-amber-950 block mb-0.5">[CSV 파일 일괄 입력]</span>
            <ol className="list-decimal list-inside space-y-0.5 text-slate-700">
              <li><strong>CSV 양식 다운로드</strong> 클릭하여 표준 양식 수령</li>
              <li>엑셀/한글에서 월별 금액 및 근거 작성 후 CSV 저장</li>
              <li><strong>CSV 업로드</strong> 클릭하여 미리보기 검토</li>
              <li><strong>[표에 반영]</strong> 후 <strong>[예산 변경사항 저장]</strong> 클릭</li>
            </ol>
          </div>
        </div>
      </div>

      {/* 3. 메인 예산계획 그리드 테이블 */}
      <div className="overflow-x-auto border border-slate-200 rounded-2xl shadow-2xs bg-white">
        <table className="w-full text-xs text-left border-collapse min-w-[1300px]">
          <thead>
            <tr className="bg-slate-100 text-slate-700 font-extrabold border-b border-slate-200">
              <th className="p-2.5 text-center border-r border-slate-200 w-24">사업장</th>
              <th className="p-2.5 text-center border-r border-slate-200 w-28">항목</th>
              <th className="p-2.5 text-center border-r border-slate-200 w-20">전년대비</th>
              <th className="p-2.5 text-center border-r border-slate-200 w-28">{prevYear}년 1~9월 실적</th>
              <th className="p-2.5 text-center border-r border-slate-200 w-32">{prevYear}년 10~12월 실적·추정</th>
              <th className="p-2.5 text-center border-r border-slate-200 w-28">{prevYear}년 예산실적</th>
              <th className="p-2.5 text-center border-r border-slate-200 bg-indigo-100/70 text-indigo-900 w-32">
                {selectedYear}년 예산계획 합계
              </th>
              {Array.from({ length: 12 }, (_, i) => (
                <th key={i} className="p-1.5 text-center border-r border-slate-200 w-20">
                  {i + 1}월
                </th>
              ))}
              <th className="p-2.5 text-center w-52">예산근거</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-slate-800">
            {fullPlanItems.map((item, idx) => {
              const actItem = actualItemsMap[item.itemCode];
              const janToSep = item.previousYearJanToSepActual || 0;
              const q4Applied = calculateQ4AppliedTotal(item.previousYearQ4Estimate, actItem?.monthlyActual);
              const prevBudgetActual = janToSep + q4Applied;
              const currentPlanTotal = calculatePlanItemTotal(item);
              const changeRate = calculateYearOverYearChangeRate(currentPlanTotal, prevBudgetActual);

              return (
                <tr key={item.itemCode} className="hover:bg-slate-50/80 transition">
                  {idx === 0 && (
                    <td
                      rowSpan={fullPlanItems.length + 1}
                      className="p-2 text-center font-bold text-slate-900 bg-slate-50/50 border-r border-slate-200 align-middle"
                    >
                      {workplaceName}
                    </td>
                  )}
                  <td className="p-2.5 font-extrabold text-slate-900 border-r border-slate-200 bg-slate-50/30">
                    {item.itemName}
                  </td>
                  <td className={`p-2.5 text-center font-bold border-r border-slate-200 ${
                    changeRate !== null && changeRate > 0
                      ? 'text-rose-600'
                      : changeRate !== null && changeRate < 0
                      ? 'text-blue-600'
                      : 'text-slate-500'
                  }`}>
                    {changeRate !== null ? `${changeRate.toFixed(1)}%` : '-'}
                  </td>

                  {/* 전년도 1~9월 실적 */}
                  <td className="p-1.5 text-right border-r border-slate-200">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formatAmountForInput(item.previousYearJanToSepActual)}
                      onChange={(e) => handleItemFieldChange(item.itemCode, 'previousYearJanToSepActual', parseAmountFromInput(e.target.value) || 0)}
                      placeholder="0"
                      className="w-full text-right px-2 py-1 bg-white border border-slate-300 rounded-lg text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    />
                  </td>

                  {/* 전년도 10~12월 실적·추정 (클릭 시 모달 오픈) */}
                  <td className="p-1.5 text-right border-r border-slate-200 bg-slate-50/30">
                    <button
                      type="button"
                      onClick={() => handleOpenQ4Modal(item.itemCode, item.itemName)}
                      className="w-full text-right px-2 py-1 bg-indigo-50/60 hover:bg-indigo-100 border border-indigo-200 rounded-lg text-xs font-extrabold text-indigo-900 transition flex items-center justify-end gap-1 cursor-pointer"
                      title="클릭하여 10~12월 월별 추정액 수정"
                    >
                      <span>{q4Applied.toLocaleString()}</span>
                      <Edit3 className="w-3 h-3 text-indigo-600 shrink-0" />
                    </button>
                  </td>

                  {/* 전년도 예산실적 (자동계산) */}
                  <td className="p-2.5 text-right border-r border-slate-200 font-bold text-slate-800 bg-slate-50/50">
                    {prevBudgetActual.toLocaleString()}
                  </td>

                  {/* 당해연도 예산계획 합계 (자동계산) */}
                  <td className="p-2.5 text-right border-r border-slate-200 font-black text-indigo-900 bg-indigo-50/60 text-sm">
                    {currentPlanTotal.toLocaleString()}
                  </td>

                  {/* 1월~12월 계획 직접 입력 */}
                  {Array.from({ length: 12 }, (_, i) => {
                    const monthKey = String(i + 1).padStart(2, '0');
                    const val = item.monthlyPlan[monthKey];

                    return (
                      <td key={monthKey} className="p-1 text-center border-r border-slate-200">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={formatAmountForInput(val)}
                          onChange={(e) => handleMonthlyPlanChange(item.itemCode, monthKey, e.target.value)}
                          placeholder="천원"
                          className="w-full text-right px-1.5 py-1 bg-white border border-slate-300 rounded-lg text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                      </td>
                    );
                  })}

                  {/* 예산근거 (여러 줄 입력 지원) */}
                  <td className="p-1.5">
                    <textarea
                      rows={2}
                      value={item.budgetBasis || ''}
                      onChange={(e) => handleItemFieldChange(item.itemCode, 'budgetBasis', e.target.value)}
                      placeholder="예산 산출 및 편성 근거를 입력하세요"
                      className="w-full px-2 py-1 bg-white border border-slate-300 rounded-lg text-xs font-normal focus:outline-hidden focus:ring-2 focus:ring-indigo-500 resize-y min-h-[42px]"
                    />
                  </td>
                </tr>
              );
            })}

            {/* 총계 행 */}
            <tr className="bg-slate-100/90 font-black text-slate-900 border-t-2 border-slate-300">
              <td className="p-2.5 text-center border-r border-slate-200 bg-slate-200/60">
                합계
              </td>
              <td className={`p-2.5 text-center border-r border-slate-200 ${
                grandChangeRate !== null && grandChangeRate > 0
                  ? 'text-rose-600'
                  : grandChangeRate !== null && grandChangeRate < 0
                  ? 'text-blue-600'
                  : 'text-slate-700'
              }`}>
                {grandChangeRate !== null ? `${grandChangeRate.toFixed(1)}%` : '-'}
              </td>
              <td className="p-2.5 text-right border-r border-slate-200">
                {grandJanToSep.toLocaleString()}
              </td>
              <td className="p-2.5 text-right border-r border-slate-200">
                {grandQ4Total.toLocaleString()}
              </td>
              <td className="p-2.5 text-right border-r border-slate-200">
                {grandPrevYearBudgetActual.toLocaleString()}
              </td>
              <td className="p-2.5 text-right border-r border-slate-200 text-indigo-900 bg-indigo-100/80 text-sm">
                {grandCurrentPlanTotal.toLocaleString()}
              </td>
              {Array.from({ length: 12 }, (_, i) => {
                const mKey = String(i + 1).padStart(2, '0');
                const mTotal = monthlyTotals[mKey] || 0;
                return (
                  <td key={mKey} className="p-2 text-right border-r border-slate-200">
                    {mTotal > 0 ? mTotal.toLocaleString() : '-'}
                  </td>
                );
              })}
              <td className="p-2.5 text-center text-slate-500 text-[11px]">
                전체 항목 계획 총 합계
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* 4. 전년도 Q4 추정액 입력 모달 */}
      {q4ModalItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 animate-in fade-in zoom-in duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Edit3 className="w-5 h-5 text-indigo-600" />
                {prevYear}년 10~12월 실적·추정 입력
              </h3>
              <button
                type="button"
                onClick={() => setQ4ModalItem(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="bg-indigo-50/70 p-3 rounded-2xl border border-indigo-100">
                <span className="text-xs font-black text-indigo-950 block">항목: {q4ModalItem.itemName}</span>
                <span className="text-[11px] text-indigo-700">단위: 천원 (실제 실적이 존재하면 실적값이 우선 적용됩니다)</span>
              </div>

              {(['10', '11', '12'] as const).map((mKey) => {
                const actVal = actualItemsMap[q4ModalItem.itemCode]?.monthlyActual?.[mKey];
                const hasActual = actVal !== null && actVal !== undefined;
                const currentEstVal = q4ModalItem.q4Estimate[mKey];

                return (
                  <div key={mKey} className="flex items-center justify-between gap-3 p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                    <label className="text-xs font-bold text-slate-800">{mKey}월 추정액:</label>
                    <div className="flex items-center gap-2">
                      {hasActual ? (
                        <span className="text-xs font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                          실적 {actVal.toLocaleString()} 천원 (적용됨)
                        </span>
                      ) : (
                        <input
                          type="text"
                          inputMode="numeric"
                          value={formatAmountForInput(currentEstVal)}
                          onChange={(e) => {
                            const pVal = parseAmountFromInput(e.target.value);
                            setQ4ModalItem({
                              ...q4ModalItem,
                              q4Estimate: {
                                ...q4ModalItem.q4Estimate,
                                [mKey]: pVal,
                              },
                            });
                          }}
                          placeholder="0 천원"
                          className="w-32 text-right px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-black focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setQ4ModalItem(null)}
                className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleSaveQ4Modal}
                className="px-4 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition shadow-sm"
              >
                적용하기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. CSV 업로드 미리보기 모달 (요구사항 13번) */}
      {previewModalData && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[90vh] flex flex-col animate-in fade-in zoom-in duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                <h3 className="text-base font-black text-slate-900">
                  예산계획 CSV 업로드 미리보기
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModalData(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 기본 정보 카드 */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80 text-xs shrink-0">
              <div>
                <span className="text-slate-400 font-bold block text-[10px]">파일명</span>
                <strong className="text-slate-800 font-black truncate block">{previewModalData.fileName}</strong>
              </div>
              <div>
                <span className="text-slate-400 font-bold block text-[10px]">사업장</span>
                <strong className="text-indigo-700 font-black">{workplaceName}</strong>
              </div>
              <div>
                <span className="text-slate-400 font-bold block text-[10px]">조회연도</span>
                <strong className="text-slate-800 font-black">{selectedYear}년</strong>
              </div>
              <div>
                <span className="text-slate-400 font-bold block text-[10px]">전체 계획 합계</span>
                <strong className="text-emerald-700 font-black">{previewModalData.grandTotal.toLocaleString()} 천원</strong>
              </div>
            </div>

            {/* 항목별 파싱 요약 리스트 */}
            <div className="overflow-y-auto space-y-2 border border-slate-200 rounded-2xl p-3 bg-slate-50/50 grow">
              <span className="text-xs font-extrabold text-slate-800 block mb-2">파싱된 6개 표준 예산 항목 내역:</span>
              {previewModalData.parsedItems.map((item) => {
                const total = calculatePlanItemTotal(item);
                return (
                  <div key={item.itemCode} className="p-3 bg-white rounded-xl border border-slate-200 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-extrabold text-slate-900">{item.itemName}</span>
                      <span className="font-black text-indigo-700">합계: {total.toLocaleString()} 천원</span>
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      <strong>예산근거:</strong> {item.budgetBasis || '없음'}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100 shrink-0">
              <span className="text-[11px] text-slate-500">
                ※ &#39;표에 반영&#39;을 누르면 화면에 채워집니다. 최종 저장은 [예산 변경사항 저장]을 눌러주십시오.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewModalData(null)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleApplyCSVPreviewToTable}
                  className="px-5 py-2 text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition shadow-sm cursor-pointer"
                >
                  표에 반영
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 인쇄/PDF 저장 모달 */}
      {isPrintModalOpen && (
        <BudgetPrintPreviewModal
          docType="plan"
          selectedYear={selectedYear}
          workplaceName={workplaceName}
          workplaceId={workplaceId || ''}
          isSuperAdmin={isSuperAdmin || false}
          currentPlanItems={fullPlanItems}
          currentActualItems={(yearlyBudget?.actual?.items || [])}
          savedYearlyBudget={yearlyBudget}
          onClose={() => setIsPrintModalOpen(false)}
        />
      )}
    </div>
  );
}
