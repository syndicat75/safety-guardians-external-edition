/**
 * @file BudgetActualTab.tsx
 * @description 사업장별/연도별 안전보건 예산실적관리(8-2. 예산실적관리) 화면 및 
 *              월별 실적 직접 입력, 실적누계, 누계 대비 집행률 자동계산, CSV 업로드 미리보기 UI 컴포넌트입니다.
 */

import React, { useRef, useState } from 'react';
import { BudgetPlanItem, BudgetActualItem, YearlyBudget } from '../../types';
import { STANDARD_BUDGET_ITEMS } from '../../config/budgetConfig';
import { 
  calculatePlanItemTotal, 
  calculateMonthlySum, 
  calculateCumulativeUpToMonth, 
  calculateCumulativeComparisonRate 
} from '../../utils/budgets/budgetCalculations';
import { 
  parseBudgetActualCSV, 
  exportBudgetActualToCSV, 
  generateBudgetActualTemplateCSV 
} from '../../utils/budgets/budgetCSVHandler';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { Upload, Download, Info, FileSpreadsheet, Save, X, Printer } from 'lucide-react';
import BudgetPrintPreviewModal from './print/BudgetPrintPreviewModal';

interface BudgetActualTabProps {
  selectedYear: string;
  onYearChange: (year: string) => void;
  yearlyBudget: YearlyBudget;
  onActualChange: (updatedActualItems: BudgetActualItem[]) => void;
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
 * 8-2. 예산실적관리 화면 컴포넌트
 */
export default function BudgetActualTab({
  selectedYear,
  onYearChange,
  yearlyBudget,
  onActualChange,
  readOnly,
  workplaceName,
  workplaceId,
  isSuperAdmin,
  onSave,
}: BudgetActualTabProps) {
  logFunctionCall('BudgetActualTab.render', { selectedYear, workplaceName, readOnly });

  const fileInputRef = useRef<HTMLInputElement>(null);

  // 인쇄 및 PDF 저장 모달 상태
  const [isPrintModalOpen, setIsPrintModalOpen] = useState<boolean>(false);

  // CSV 업로드 미리보기 모달 상태
  const [previewModalData, setPreviewModalData] = useState<{
    fileName: string;
    parsedItems: BudgetActualItem[];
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
    return planItemsMap[def.itemCode] || {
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

  const fullActualItems: BudgetActualItem[] = STANDARD_BUDGET_ITEMS.map((def) => {
    return actualItemsMap[def.itemCode] || {
      itemCode: def.itemCode,
      monthlyActual: {
        '01': null, '02': null, '03': null, '04': null, '05': null, '06': null,
        '07': null, '08': null, '09': null, '10': null, '11': null, '12': null,
      },
    };
  });

  /**
   * 월별 실제 집행 실적 금액 직접 입력 핸들러
   */
  const handleMonthlyActualChange = (itemCode: string, monthKey: string, rawVal: string) => {
    logFunctionCall('BudgetActualTab.handleMonthlyActualChange', { itemCode, monthKey, rawVal });

    const parsedVal = parseAmountFromInput(rawVal);

    const updated = fullActualItems.map((item) => {
      if (item.itemCode === itemCode) {
        return {
          ...item,
          monthlyActual: {
            ...item.monthlyActual,
            [monthKey]: parsedVal,
          },
        };
      }
      return item;
    });

    onActualChange(updated);
  };

  /**
   * CSV 파일 업로드 및 미리보기 모달 생성
   */
  const handleCSVUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('BudgetActualTab.handleCSVUploadFile');
    const file = e.target.files?.[0];
    if (!file) return;

    const fileName = file.name;
    const reader = new FileReader();
    reader.onload = (event) => {
      const csvText = event.target?.result as string;
      const result = parseBudgetActualCSV(csvText);

      if (!result.success) {
        alert(result.error || 'CSV 실적 파일 해석에 실패했습니다.');
        return;
      }

      if (result.items && result.items.length > 0) {
        let grandTotal = 0;
        result.items.forEach((item) => {
          grandTotal += calculateMonthlySum(item.monthlyActual);
        });

        setPreviewModalData({
          fileName,
          parsedItems: result.items,
          grandTotal,
        });
        logEvent('CSV_PARSED', `Parsed actual CSV file [${fileName}] for preview`);
      }
    };
    reader.readAsText(file, 'UTF-8');

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  /**
   * CSV 미리보기 데이터를 실제 표에 반영
   */
  const handleApplyCSVPreviewToTable = () => {
    if (!previewModalData) return;
    onActualChange(previewModalData.parsedItems);
    setPreviewModalData(null);
    logEvent('CSV_APPLIED', `Applied actual CSV data to UI table for [${workplaceName}]`);
    alert('CSV 실적 데이터가 화면 표에 반영되었습니다.\n최종 저장을 위해 우측의 [예산 변경사항 저장] 버튼을 누르십시오.');
  };

  /**
   * 실적 양식 CSV 다운로드
   */
  const handleDownloadTemplateCSV = () => {
    logFunctionCall('BudgetActualTab.handleDownloadTemplateCSV');
    const csvContent = generateBudgetActualTemplateCSV(selectedYear, workplaceName);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${workplaceName}_${selectedYear}년_예산실적관리_작성양식.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logEvent('CSV_TEMPLATE_DOWNLOAD', `Downloaded actual template CSV for [${workplaceName}]`);
  };

  /**
   * 입력자료 CSV 다운로드
   */
  const handleDownloadDataCSV = () => {
    logFunctionCall('BudgetActualTab.handleDownloadDataCSV');
    const csvContent = exportBudgetActualToCSV(fullPlanItems, fullActualItems, selectedYear, workplaceName);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${workplaceName}_${selectedYear}년_예산실적관리_입력자료.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logEvent('CSV_DATA_DOWNLOAD', `Downloaded actual data CSV for [${workplaceName}] year ${selectedYear}`);
  };

  return (
    <div className="space-y-4">
      {/* 1. 상단 툴바 (연도 셀렉터 & 4개 필수 액션 버튼) */}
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
            실적 CSV 양식 다운로드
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
            실적 CSV 업로드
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

      {/* 2. 사용 가이드 */}
      <div className="flex items-start gap-2 bg-indigo-50/80 border border-indigo-200 p-3 rounded-2xl text-[11px] text-indigo-900">
        <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-bold">예산실적관리 입력 및 집행률 자동계산 안내:</p>
          <p>- <strong>계획 행</strong>은 &#39;8-1. 예산계획수립&#39;에서 작성된 예산 금액이 자동 표시됩니다 (읽기 전용).</p>
          <p>- <strong>실적 행</strong>에 1월~12월 실제 발생 집행 금액을 천원 단위로 직접 입력하세요.</p>
          <p>- <strong>실적누계</strong> 및 <strong>누계 대비 집행률(%)</strong>은 입력된 값에 따라 자동 계산됩니다.</p>
        </div>
      </div>

      {/* 3. 메인 예산실적 그리드 테이블 */}
      <div className="overflow-x-auto border border-slate-200 rounded-2xl shadow-2xs bg-white">
        <table className="w-full text-xs text-left border-collapse min-w-[1250px]">
          <thead>
            <tr className="bg-slate-100 text-slate-700 font-extrabold border-b border-slate-200">
              <th className="p-2.5 text-center border-r border-slate-200 w-28">구분</th>
              <th className="p-2.5 text-center border-r border-slate-200 w-24">세부구분</th>
              <th className="p-2.5 text-center border-r border-slate-200 bg-slate-200/60 w-28">합계</th>
              {Array.from({ length: 12 }, (_, i) => (
                <th key={i} className="p-1.5 text-center border-r border-slate-200 w-20">
                  {i + 1}월
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-slate-800">
            {STANDARD_BUDGET_ITEMS.map((def) => {
              const plan = fullPlanItems.find((p) => p.itemCode === def.itemCode) || fullPlanItems[0];
              const actual = fullActualItems.find((a) => a.itemCode === def.itemCode) || fullActualItems[0];

              const planTotal = calculatePlanItemTotal(plan);
              const actualTotal = calculateMonthlySum(actual.monthlyActual);
              const totalCompRate = planTotal > 0 ? (actualTotal / planTotal) * 100 : null;

              return (
                <React.Fragment key={def.itemCode}>
                  {/* 1. 계획 행 (읽기 전용) */}
                  <tr className="bg-slate-50/40">
                    <td rowSpan={4} className="p-2.5 font-black text-slate-900 border-r border-slate-200 align-middle bg-slate-50">
                      {def.itemName}
                    </td>
                    <td className="p-2 text-center font-bold text-slate-600 border-r border-slate-200">
                      계획
                    </td>
                    <td className="p-2 text-right font-black text-slate-800 border-r border-slate-200 bg-slate-100/60">
                      {planTotal.toLocaleString()}
                    </td>
                    {Array.from({ length: 12 }, (_, i) => {
                      const mKey = String(i + 1).padStart(2, '0');
                      const v = plan.monthlyPlan[mKey];
                      return (
                        <td key={mKey} className="p-1.5 text-right border-r border-slate-200 text-slate-600 font-semibold">
                          {v !== null && v !== undefined ? v.toLocaleString() : '-'}
                        </td>
                      );
                    })}
                  </tr>

                  {/* 2. 실적 행 (직접 숫자 입력 가능) */}
                  <tr className="bg-white">
                    <td className="p-2 text-center font-extrabold text-indigo-700 border-r border-slate-200 bg-indigo-50/30">
                      실적
                    </td>
                    <td className="p-2 text-right font-black text-indigo-900 border-r border-slate-200 bg-indigo-50/60">
                      {actualTotal.toLocaleString()}
                    </td>
                    {Array.from({ length: 12 }, (_, i) => {
                      const mKey = String(i + 1).padStart(2, '0');
                      const v = actual.monthlyActual[mKey];
                      return (
                        <td key={mKey} className="p-1 text-center border-r border-slate-200">
                          <input
                            type="text"
                            inputMode="numeric"
                            value={formatAmountForInput(v)}
                            onChange={(e) => handleMonthlyActualChange(def.itemCode, mKey, e.target.value)}
                            placeholder="천원"
                            className="w-full text-right px-1.5 py-1 bg-white border border-slate-300 rounded-lg text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                          />
                        </td>
                      );
                    })}
                  </tr>

                  {/* 3. 실적누계 행 (자동계산) */}
                  <tr className="bg-slate-50/30">
                    <td className="p-2 text-center font-bold text-slate-600 border-r border-slate-200">
                      실적누계
                    </td>
                    <td className="p-2 text-right font-extrabold text-slate-800 border-r border-slate-200 bg-slate-100/40">
                      {actualTotal.toLocaleString()}
                    </td>
                    {Array.from({ length: 12 }, (_, i) => {
                      const mKey = String(i + 1).padStart(2, '0');
                      const cumAct = calculateCumulativeUpToMonth(actual.monthlyActual, mKey);
                      return (
                        <td key={mKey} className="p-2 text-right border-r border-slate-200 font-bold text-slate-700">
                          {cumAct > 0 ? cumAct.toLocaleString() : '-'}
                        </td>
                      );
                    })}
                  </tr>

                  {/* 4. 누계 대비 집행률 행 (자동계산) */}
                  <tr className="border-b-2 border-slate-200 bg-slate-50/60">
                    <td className="p-2 text-center font-bold text-slate-600 border-r border-slate-200">
                      누계 대비(%)
                    </td>
                    <td className={`p-2 text-right font-black border-r border-slate-200 ${
                      totalCompRate !== null && totalCompRate > 100
                        ? 'text-rose-600'
                        : totalCompRate !== null && totalCompRate >= 80
                        ? 'text-emerald-600'
                        : 'text-slate-700'
                    }`}>
                      {totalCompRate !== null ? `${totalCompRate.toFixed(1)}%` : '-'}
                    </td>
                    {Array.from({ length: 12 }, (_, i) => {
                      const mKey = String(i + 1).padStart(2, '0');
                      const cAct = calculateCumulativeUpToMonth(actual.monthlyActual, mKey);
                      const cPlan = calculateCumulativeUpToMonth(plan.monthlyPlan, mKey);
                      const rate = calculateCumulativeComparisonRate(cAct, cPlan);

                      return (
                        <td key={mKey} className={`p-2 text-right border-r border-slate-200 font-bold ${
                          rate !== null && rate > 100
                            ? 'text-rose-600'
                            : rate !== null && rate >= 80
                            ? 'text-emerald-600'
                            : 'text-slate-600'
                        }`}>
                          {rate !== null ? `${rate.toFixed(1)}%` : '-'}
                        </td>
                      );
                    })}
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* 4. CSV 업로드 미리보기 모달 */}
      {previewModalData && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[90vh] flex flex-col animate-in fade-in zoom-in duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                <h3 className="text-base font-black text-slate-900">
                  예산실적 CSV 업로드 미리보기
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
                <span className="text-slate-400 font-bold block text-[10px]">전체 실적 합계</span>
                <strong className="text-emerald-700 font-black">{previewModalData.grandTotal.toLocaleString()} 천원</strong>
              </div>
            </div>

            <div className="overflow-y-auto space-y-2 border border-slate-200 rounded-2xl p-3 bg-slate-50/50 grow">
              <span className="text-xs font-extrabold text-slate-800 block mb-2">파싱된 항목별 집행 실적:</span>
              {previewModalData.parsedItems.map((item) => {
                const total = calculateMonthlySum(item.monthlyActual);
                const stdDef = STANDARD_BUDGET_ITEMS.find((s) => s.itemCode === item.itemCode);
                return (
                  <div key={item.itemCode} className="p-3 bg-white rounded-xl border border-slate-200 text-xs flex items-center justify-between">
                    <span className="font-extrabold text-slate-900">{stdDef?.itemName || item.itemCode}</span>
                    <span className="font-black text-indigo-700">집행 실적: {total.toLocaleString()} 천원</span>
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
          docType="actual"
          selectedYear={selectedYear}
          workplaceName={workplaceName}
          workplaceId={workplaceId || ''}
          isSuperAdmin={isSuperAdmin || false}
          currentPlanItems={(yearlyBudget?.plan?.items || [])}
          currentActualItems={fullActualItems}
          savedYearlyBudget={yearlyBudget}
          onClose={() => setIsPrintModalOpen(false)}
        />
      )}
    </div>
  );
}
