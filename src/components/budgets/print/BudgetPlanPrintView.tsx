/**
 * @file BudgetPlanPrintView.tsx
 * @description 예산계획수립(8-1. 예산계획수립) 인쇄/PDF 전용 정밀 출력 컴포넌트입니다.
 *              A3 가로(단일 광폭 테이블) 및 A4 가로(2구간 분할 테이블) 레이아웃을 지원하며,
 *              전사 전체 사업장 일괄 인쇄 기능 및 Q4 상세 표 표시 옵션을 지원합니다.
 */

import React from 'react';
import { BudgetPlanItem } from '../../../types';
import { STANDARD_BUDGET_ITEMS } from '../../../config/budgetConfig';
import {
  calculatePlanItemTotal,
  calculateQ4AppliedTotal,
  calculateYearOverYearChangeRate,
  formatBudgetAmount,
  buildPreviousYearQ4Details,
} from '../../../utils/budgets/budgetCalculations';
import BudgetPrintHeader from './BudgetPrintHeader';
import BudgetPrintFooter from './BudgetPrintFooter';

export interface SingleWorkplacePlanPrintData {
  workplaceId: string;
  workplaceName: string;
  region?: string;
  planItems: BudgetPlanItem[];
  updatedAt?: string;
  hasData: boolean;
}

interface BudgetPlanPrintViewProps {
  selectedYear: string;
  dataList: SingleWorkplacePlanPrintData[];
  paperSize: 'A3' | 'A4';
  includeQ4Details: boolean;
  dataStatus: string;
  printTimestamp: string;
}

export const BudgetPlanPrintView: React.FC<BudgetPlanPrintViewProps> = ({
  selectedYear,
  dataList,
  paperSize,
  includeQ4Details,
  dataStatus,
  printTimestamp,
}) => {
  return (
    <div className="w-full bg-white text-slate-900 font-sans print-root-budget p-4 sm:p-8">
      {dataList.map((wpData, wpIdx) => {
        const { workplaceName, region, planItems, updatedAt, hasData } = wpData;

        // 6개 표준 항목 매핑 및 보완
        const planMap: Record<string, BudgetPlanItem> = {};
        (planItems || []).forEach((item) => {
          planMap[item.itemCode] = item;
        });

        const fullItems: BudgetPlanItem[] = STANDARD_BUDGET_ITEMS.map((def) => {
          return (
            planMap[def.itemCode] || {
              itemCode: def.itemCode,
              itemName: def.itemName,
              previousYearJanToSepActual: 0,
              previousYearQ4Estimate: { '10': null, '11': null, '12': null },
              monthlyPlan: {
                '01': null, '02': null, '03': null, '04': null, '05': null, '06': null,
                '07': null, '08': null, '09': null, '10': null, '11': null, '12': null,
              },
              budgetBasis: '',
            }
          );
        });

        // 합계 계산
        let grandPrevJanToSep = 0;
        let grandPrevQ4 = 0;
        let grandPrevTotal = 0;
        let grandCurrPlanTotal = 0;
        const monthlyGrandTotals: Record<string, number> = {};
        for (let i = 1; i <= 12; i++) {
          monthlyGrandTotals[String(i).padStart(2, '0')] = 0;
        }

        fullItems.forEach((item) => {
          const prevJanSep = item.previousYearJanToSepActual || 0;
          const prevQ4 = calculateQ4AppliedTotal(item.previousYearQ4Estimate, undefined);
          const prevTotal = prevJanSep + prevQ4;
          const currPlanTotal = calculatePlanItemTotal(item);

          grandPrevJanToSep += prevJanSep;
          grandPrevQ4 += prevQ4;
          grandPrevTotal += prevTotal;
          grandCurrPlanTotal += currPlanTotal;

          for (let i = 1; i <= 12; i++) {
            const mKey = String(i).padStart(2, '0');
            const val = item.monthlyPlan[mKey] || 0;
            monthlyGrandTotals[mKey] += val;
          }
        });

        const grandYoYRate = calculateYearOverYearChangeRate(grandCurrPlanTotal, grandPrevTotal);

        return (
          <div
            key={wpData.workplaceId || wpIdx}
            className={`w-full pdf-page-block ${wpIdx > 0 ? 'page-break-before mt-8 pt-6 border-t-2 border-slate-300' : ''}`}
          >
            {/* 공통 헤더 */}
            <BudgetPrintHeader
              docType="plan"
              selectedYear={selectedYear}
              workplaceName={workplaceName}
              region={region}
              unit="단위: 천원"
              dataStatus={dataStatus}
              updatedAt={updatedAt}
              printTimestamp={printTimestamp}
            />

            {!hasData && (
              <div className="my-4 p-3 bg-amber-50 border border-amber-300 rounded-xl text-center text-xs font-bold text-amber-800">
                ※ {selectedYear}년도 등록된 예산계획 데이터가 없습니다. (기본 0원 표시)
              </div>
            )}

            {/* 레이아웃 모드 1: A3 가로 (20열 단일 전체 표) */}
            {paperSize === 'A3' ? (
              <div className="overflow-x-auto my-4" style={{ backgroundColor: '#ffffff' }}>
                <table
                  className="w-full text-[11px] text-center"
                  style={{
                    tableLayout: 'fixed',
                    borderCollapse: 'collapse',
                    border: '1px solid #94a3b8',
                    backgroundColor: '#ffffff',
                    color: '#0f172a',
                  }}
                >
                  <colgroup>
                    <col style={{ width: '6%' }} />
                    <col style={{ width: '10%' }} />
                    <col style={{ width: '5.5%' }} />
                    <col style={{ width: '6%' }} />
                    <col style={{ width: '6%' }} />
                    <col style={{ width: '6.5%' }} />
                    <col style={{ width: '7%' }} />
                    {Array.from({ length: 12 }, (_, i) => (
                      <col key={i} style={{ width: '3.5%' }} />
                    ))}
                    <col style={{ width: '11%' }} />
                  </colgroup>
                  <thead>
                    <tr style={{ backgroundColor: '#f1f5f9', color: '#0f172a', fontWeight: 800 }}>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        사업장
                      </th>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        항목
                      </th>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        전년대비
                      </th>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        전년 1~9월
                      </th>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        전년 Q4추정
                      </th>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#e2e8f0', whiteSpace: 'nowrap' }}>
                        전년도 실적
                      </th>
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#e0e7ff', color: '#1e1b4b', fontWeight: 900, whiteSpace: 'nowrap' }}>
                        당해연도 합계
                      </th>
                      {Array.from({ length: 12 }, (_, i) => (
                        <th key={i} style={{ border: '1px solid #94a3b8', padding: '4px 2px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                          {i + 1}월
                        </th>
                      ))}
                      <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        예산근거
                      </th>
                    </tr>
                  </thead>
                  <tbody style={{ color: '#0f172a' }}>
                    {fullItems.map((item, idx) => {
                      const prevJanSep = item.previousYearJanToSepActual || 0;
                      const prevQ4 = calculateQ4AppliedTotal(item.previousYearQ4Estimate, undefined);
                      const prevTotal = prevJanSep + prevQ4;
                      const currPlanTotal = calculatePlanItemTotal(item);
                      const yoyRate = calculateYearOverYearChangeRate(currPlanTotal, prevTotal);

                      const rowBg = idx % 2 === 1 ? '#f8fafc' : '#ffffff';

                      return (
                        <tr key={item.itemCode} style={{ backgroundColor: rowBg }}>
                          {idx === 0 && (
                            <td
                              rowSpan={fullItems.length + 1}
                              style={{
                                border: '1px solid #94a3b8',
                                padding: '8px 4px',
                                fontWeight: 900,
                                color: '#0f172a',
                                backgroundColor: '#f8fafc',
                                verticalAlign: 'middle',
                                fontSize: '11px',
                                wordBreak: 'keep-all',
                              }}
                            >
                              {workplaceName}
                            </td>
                          )}
                          <td
                            style={{
                              border: '1px solid #94a3b8',
                              padding: '6px 6px',
                              fontWeight: 700,
                              textAlign: 'left',
                              wordBreak: 'keep-all',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {item.itemName}
                          </td>
                          <td
                            style={{
                              border: '1px solid #94a3b8',
                              padding: '6px 4px',
                              fontWeight: 800,
                              whiteSpace: 'nowrap',
                              color:
                                yoyRate !== null && yoyRate > 0
                                  ? '#dc2626'
                                  : yoyRate !== null && yoyRate < 0
                                  ? '#2563eb'
                                  : '#334155',
                            }}
                          >
                            {yoyRate !== null ? `${yoyRate.toFixed(1)}%` : '-'}
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(prevJanSep)}
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(prevQ4)}
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(prevTotal)}
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 900, color: '#1e1b4b', backgroundColor: '#e0e7ff', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(currPlanTotal)}
                          </td>
                          {Array.from({ length: 12 }, (_, i) => {
                            const mKey = String(i + 1).padStart(2, '0');
                            const val = item.monthlyPlan[mKey];
                            return (
                              <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                                {formatBudgetAmount(val)}
                              </td>
                            );
                          })}
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'left', fontSize: '10px', color: '#334155', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                            {item.budgetBasis || '-'}
                          </td>
                        </tr>
                      );
                    })}

                    {/* 합계 행 */}
                    <tr style={{ backgroundColor: '#cbd5e1', fontWeight: 900, color: '#0f172a' }}>
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'center', whiteSpace: 'nowrap', backgroundColor: '#e2e8f0' }}>합계</td>
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'center', fontWeight: 900, whiteSpace: 'nowrap', backgroundColor: '#e2e8f0', color: grandYoYRate !== null && grandYoYRate > 0 ? '#dc2626' : '#0f172a' }}>
                        {grandYoYRate !== null ? `${grandYoYRate.toFixed(1)}%` : '-'}
                      </td>
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap', backgroundColor: '#e2e8f0' }}>
                        {formatBudgetAmount(grandPrevJanToSep, '0')}
                      </td>
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap', backgroundColor: '#e2e8f0' }}>
                        {formatBudgetAmount(grandPrevQ4, '0')}
                      </td>
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap', backgroundColor: '#cbd5e1' }}>
                        {formatBudgetAmount(grandPrevTotal, '0')}
                      </td>
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'right', fontFamily: 'monospace', color: '#1e1b4b', backgroundColor: '#c7d2fe', whiteSpace: 'nowrap' }}>
                        {formatBudgetAmount(grandCurrPlanTotal, '0')}
                      </td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const mKey = String(i + 1).padStart(2, '0');
                        const sumVal = monthlyGrandTotals[mKey];
                        return (
                          <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '6px 2px', textAlign: 'right', fontFamily: 'monospace', whiteSpace: 'nowrap', backgroundColor: '#e2e8f0' }}>
                            {formatBudgetAmount(sumVal)}
                          </td>
                        );
                      })}
                      <td style={{ border: '1px solid #94a3b8', padding: '8px 4px', textAlign: 'center', fontSize: '10px', fontWeight: 400, fontStyle: 'italic', whiteSpace: 'nowrap', backgroundColor: '#e2e8f0' }}>
                        전체 항목 총계
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              /* 레이아웃 모드 2: A4 가로 (2개 분할 표) */
              <div className="space-y-6 my-4">
                {/* 구간 1: 전반기 (사업장, 항목, 요약, 1~6월) */}
                <div>
                  <h4 className="text-xs font-black text-slate-800 mb-1.5 flex items-center gap-1.5">
                    <span className="w-2 h-2 bg-indigo-600 rounded-full inline-block"></span>
                    구간 1: 전년도 실적·추정 및 당해연도 전반기(1~6월) 계획
                  </h4>
                  <table className="w-full text-[11px] border-collapse border border-slate-400 text-center">
                    <thead>
                      <tr className="bg-slate-100 font-extrabold text-slate-800 border-b border-slate-400">
                        <th className="border border-slate-400 p-1.5 w-20">사업장</th>
                        <th className="border border-slate-400 p-1.5 w-24">항목</th>
                        <th className="border border-slate-400 p-1.5 w-16">전년대비</th>
                        <th className="border border-slate-400 p-1.5 w-20">전년 1~9월</th>
                        <th className="border border-slate-400 p-1.5 w-20">전년 Q4추정</th>
                        <th className="border border-slate-400 p-1.5 w-20 bg-slate-200/70">전년도 실적</th>
                        <th className="border border-slate-400 p-1.5 w-22 bg-indigo-100/70 text-indigo-950 font-black">
                          당해연도 합계
                        </th>
                        {Array.from({ length: 6 }, (_, i) => (
                          <th key={i} className="border border-slate-400 p-1 w-14">
                            {i + 1}월
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-300 text-slate-900">
                      {fullItems.map((item, idx) => {
                        const prevJanSep = item.previousYearJanToSepActual || 0;
                        const prevQ4 = calculateQ4AppliedTotal(item.previousYearQ4Estimate, undefined);
                        const prevTotal = prevJanSep + prevQ4;
                        const currPlanTotal = calculatePlanItemTotal(item);
                        const yoyRate = calculateYearOverYearChangeRate(currPlanTotal, prevTotal);

                        return (
                          <tr key={item.itemCode}>
                            {idx === 0 && (
                              <td
                                rowSpan={fullItems.length + 1}
                                className="border border-slate-400 p-2 font-black text-slate-900 bg-slate-50 align-middle text-xs"
                              >
                                {workplaceName}
                              </td>
                            )}
                            <td className="border border-slate-400 p-1.5 font-bold text-left pl-2">
                              {item.itemName}
                            </td>
                            <td className="border border-slate-400 p-1.5 font-extrabold">
                              {yoyRate !== null ? `${yoyRate.toFixed(1)}%` : '-'}
                            </td>
                            <td className="border border-slate-400 p-1.5 text-right font-mono">
                              {formatBudgetAmount(prevJanSep)}
                            </td>
                            <td className="border border-slate-400 p-1.5 text-right font-mono">
                              {formatBudgetAmount(prevQ4)}
                            </td>
                            <td className="border border-slate-400 p-1.5 text-right font-mono font-bold bg-slate-100/50">
                              {formatBudgetAmount(prevTotal)}
                            </td>
                            <td className="border border-slate-400 p-1.5 text-right font-mono font-black text-indigo-900 bg-indigo-50/60">
                              {formatBudgetAmount(currPlanTotal)}
                            </td>
                            {Array.from({ length: 6 }, (_, i) => {
                              const mKey = String(i + 1).padStart(2, '0');
                              const val = item.monthlyPlan[mKey];
                              return (
                                <td key={mKey} className="border border-slate-400 p-1 text-right font-mono">
                                  {formatBudgetAmount(val)}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                      {/* 합계 행 */}
                      <tr className="bg-slate-200 font-black text-slate-900">
                        <td className="border border-slate-400 p-2 text-center">합계</td>
                        <td className="border border-slate-400 p-2 text-center font-black">
                          {grandYoYRate !== null ? `${grandYoYRate.toFixed(1)}%` : '-'}
                        </td>
                        <td className="border border-slate-400 p-2 text-right font-mono">
                          {formatBudgetAmount(grandPrevJanToSep, '0')}
                        </td>
                        <td className="border border-slate-400 p-2 text-right font-mono">
                          {formatBudgetAmount(grandPrevQ4, '0')}
                        </td>
                        <td className="border border-slate-400 p-2 text-right font-mono bg-slate-300/60">
                          {formatBudgetAmount(grandPrevTotal, '0')}
                        </td>
                        <td className="border border-slate-400 p-2 text-right font-mono text-indigo-950 bg-indigo-200/80">
                          {formatBudgetAmount(grandCurrPlanTotal, '0')}
                        </td>
                        {Array.from({ length: 6 }, (_, i) => {
                          const mKey = String(i + 1).padStart(2, '0');
                          const sumVal = monthlyGrandTotals[mKey];
                          return (
                            <td key={mKey} className="border border-slate-400 p-1.5 text-right font-mono">
                              {formatBudgetAmount(sumVal)}
                            </td>
                          );
                        })}
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* 구간 2: 후반기 (사업장, 항목, 당해연도 합계, 7~12월, 예산근거) */}
                <div className="page-break-before pt-4">
                  <h4 className="text-xs font-black text-slate-800 mb-1.5 flex items-center gap-1.5">
                    <span className="w-2 h-2 bg-indigo-600 rounded-full inline-block"></span>
                    구간 2: 당해연도 후반기(7~12월) 계획 및 예산 근거
                  </h4>
                  <table className="w-full text-[11px] border-collapse border border-slate-400 text-center">
                    <thead>
                      <tr className="bg-slate-100 font-extrabold text-slate-800 border-b border-slate-400">
                        <th className="border border-slate-400 p-1.5 w-20">사업장</th>
                        <th className="border border-slate-400 p-1.5 w-28">항목</th>
                        <th className="border border-slate-400 p-1.5 w-24 bg-indigo-100/70 text-indigo-950 font-black">
                          당해연도 합계
                        </th>
                        {Array.from({ length: 6 }, (_, i) => (
                          <th key={i} className="border border-slate-400 p-1 w-16">
                            {i + 7}월
                          </th>
                        ))}
                        <th className="border border-slate-400 p-1.5 min-w-[200px]">예산 산출 근거 및 설명</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-300 text-slate-900">
                      {fullItems.map((item, idx) => {
                        const currPlanTotal = calculatePlanItemTotal(item);
                        return (
                          <tr key={item.itemCode}>
                            {idx === 0 && (
                              <td
                                rowSpan={fullItems.length + 1}
                                className="border border-slate-400 p-2 font-black text-slate-900 bg-slate-50 align-middle text-xs"
                              >
                                {workplaceName}
                              </td>
                            )}
                            <td className="border border-slate-400 p-1.5 font-bold text-left pl-2">
                              {item.itemName}
                            </td>
                            <td className="border border-slate-400 p-1.5 text-right font-mono font-black text-indigo-900 bg-indigo-50/60">
                              {formatBudgetAmount(currPlanTotal)}
                            </td>
                            {Array.from({ length: 6 }, (_, i) => {
                              const mKey = String(i + 7).padStart(2, '0');
                              const val = item.monthlyPlan[mKey];
                              return (
                                <td key={mKey} className="border border-slate-400 p-1 text-right font-mono">
                                  {formatBudgetAmount(val)}
                                </td>
                              );
                            })}
                            <td className="border border-slate-400 p-2 text-left text-[10px] text-slate-700 whitespace-pre-wrap break-words">
                              {item.budgetBasis || '-'}
                            </td>
                          </tr>
                        );
                      })}
                      {/* 합계 행 */}
                      <tr className="bg-slate-200 font-black text-slate-900">
                        <td className="border border-slate-400 p-2 text-center">합계</td>
                        <td className="border border-slate-400 p-2 text-right font-mono text-indigo-950 bg-indigo-200/80">
                          {formatBudgetAmount(grandCurrPlanTotal, '0')}
                        </td>
                        {Array.from({ length: 6 }, (_, i) => {
                          const mKey = String(i + 7).padStart(2, '0');
                          const sumVal = monthlyGrandTotals[mKey];
                          return (
                            <td key={mKey} className="border border-slate-400 p-1.5 text-right font-mono">
                              {formatBudgetAmount(sumVal)}
                            </td>
                          );
                        })}
                        <td className="border border-slate-400 p-2 text-center text-[10px] font-normal italic">
                          후반기 합계
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* 옵션: Q4 (10~12월) 상세 추정표 */}
            {includeQ4Details && (() => {
              const q4Details = buildPreviousYearQ4Details(fullItems);
              const hasDetails = q4Details.length > 0;

              if (typeof process !== 'undefined' && process.env.NODE_ENV !== 'production') {
                let missingActualValueCount = 0;
                let missingEstimateValueCount = 0;
                q4Details.forEach((d) => {
                  d.months.forEach((m) => {
                    if (m.actual === null) missingActualValueCount++;
                    if (m.estimate === null) missingEstimateValueCount++;
                  });
                });
                console.log('[BUDGET_Q4_PRINT_DATA_NORMALIZED]', {
                  documentType: 'budgetPlan',
                  workplaceId: wpData.workplaceId,
                  year: selectedYear,
                  itemCount: fullItems.length,
                  missingActualValueCount,
                  missingEstimateValueCount,
                  invalidNumberCount: 0,
                });
              }

              return (
                <div
                  className="mt-6 p-3 rounded-xl avoid-break"
                  style={{
                    border: '1px solid #cbd5e1',
                    backgroundColor: '#f8fafc',
                    color: '#0f172a',
                  }}
                >
                  <h4
                    className="text-xs font-black mb-2 flex items-center justify-between"
                    style={{ color: '#0f172a' }}
                  >
                    <span>■ 참고: 전년도 4분기(10월~12월) 월별 실제/추정 상세 내역</span>
                    <span className="text-[10px] font-normal" style={{ color: '#64748b' }}>
                      ※ 실제값 우선 적용 (실적 미입력 시 추정값 반영)
                    </span>
                  </h4>

                  {!hasDetails ? (
                    <div className="py-4 text-center text-xs font-semibold" style={{ color: '#64748b' }}>
                      전년도 4분기 상세자료가 없습니다.
                    </div>
                  ) : (
                    <table
                      className="w-full text-[10px] text-center"
                      style={{
                        borderCollapse: 'collapse',
                        border: '1px solid #94a3b8',
                        backgroundColor: '#ffffff',
                        color: '#0f172a',
                      }}
                    >
                      <colgroup>
                        <col style={{ width: '16%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '9%' }} />
                        <col style={{ width: '18%' }} />
                      </colgroup>
                      <thead>
                        <tr style={{ backgroundColor: '#f1f5f9', color: '#0f172a', fontWeight: 800 }}>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9' }}>항목</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9' }}>10월 적용값</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#e2e8f0' }}>구분</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9' }}>11월 적용값</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#e2e8f0' }}>구분</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#f1f5f9' }}>12월 적용값</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#e2e8f0' }}>구분</th>
                          <th style={{ border: '1px solid #94a3b8', padding: '6px 4px', backgroundColor: '#e0e7ff', color: '#1e1b4b', fontWeight: 900 }}>4분기 합계</th>
                        </tr>
                      </thead>
                      <tbody>
                        {q4Details.map((qItem, idx) => {
                          const rowBg = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
                          const m10 = qItem.months.find((m) => m.month === '10') || { applied: null, valueType: '미입력' as const };
                          const m11 = qItem.months.find((m) => m.month === '11') || { applied: null, valueType: '미입력' as const };
                          const m12 = qItem.months.find((m) => m.month === '12') || { applied: null, valueType: '미입력' as const };

                          const getTypeBadgeColor = (type: '실제' | '추정' | '미입력') => {
                            if (type === '실제') return { bg: '#dcfce7', color: '#15803d' };
                            if (type === '추정') return { bg: '#e0f2fe', color: '#0369a1' };
                            return { bg: '#f1f5f9', color: '#64748b' };
                          };

                          const b10 = getTypeBadgeColor(m10.valueType);
                          const b11 = getTypeBadgeColor(m11.valueType);
                          const b12 = getTypeBadgeColor(m12.valueType);

                          return (
                            <tr key={qItem.itemCode || idx} style={{ backgroundColor: rowBg }}>
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 4px', fontWeight: 700, textAlign: 'left', paddingLeft: '8px' }}>
                                {qItem.itemName}
                              </td>
                              {/* 10월 */}
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 4px', textAlign: 'right', fontFamily: 'monospace' }}>
                                {formatBudgetAmount(m10.applied)}
                              </td>
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 2px', textAlign: 'center', backgroundColor: '#f8fafc' }}>
                                <span style={{ fontSize: '9px', fontWeight: 700, padding: '2px 4px', borderRadius: '4px', backgroundColor: b10.bg, color: b10.color }}>
                                  {m10.valueType}
                                </span>
                              </td>
                              {/* 11월 */}
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 4px', textAlign: 'right', fontFamily: 'monospace' }}>
                                {formatBudgetAmount(m11.applied)}
                              </td>
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 2px', textAlign: 'center', backgroundColor: '#f8fafc' }}>
                                <span style={{ fontSize: '9px', fontWeight: 700, padding: '2px 4px', borderRadius: '4px', backgroundColor: b11.bg, color: b11.color }}>
                                  {m11.valueType}
                                </span>
                              </td>
                              {/* 12월 */}
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 4px', textAlign: 'right', fontFamily: 'monospace' }}>
                                {formatBudgetAmount(m12.applied)}
                              </td>
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 2px', textAlign: 'center', backgroundColor: '#f8fafc' }}>
                                <span style={{ fontSize: '9px', fontWeight: 700, padding: '2px 4px', borderRadius: '4px', backgroundColor: b12.bg, color: b12.color }}>
                                  {m12.valueType}
                                </span>
                              </td>
                              {/* Q4 합계 */}
                              <td style={{ border: '1px solid #94a3b8', padding: '5px 4px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 900, color: '#1e1b4b', backgroundColor: '#e0e7ff' }}>
                                {formatBudgetAmount(qItem.appliedTotal, '0')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })()}

            {/* 공통 푸터 */}
            <BudgetPrintFooter
              workplaceName={workplaceName}
              selectedYear={selectedYear}
              docType="plan"
              printTimestamp={printTimestamp}
            />
          </div>
        );
      })}
    </div>
  );
};

export default BudgetPlanPrintView;
