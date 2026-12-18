/**
 * @file BudgetActualPrintView.tsx
 * @description 예산실적관리(8-2. 예산실적관리) 인쇄/PDF 전용 정밀 출력 컴포넌트입니다.
 *              구분, 세부구분(계획/실적/실적누계/누계 대비), 월별 집행실적 및 집행률 자동계산을
 *              1~12월 한눈에 볼 수 있도록 출력용 라벨 및 정밀 서식으로 렌더링합니다.
 */

import React from 'react';
import { BudgetPlanItem, BudgetActualItem } from '../../../types';
import { STANDARD_BUDGET_ITEMS } from '../../../config/budgetConfig';
import {
  calculatePlanItemTotal,
  calculateMonthlySum,
  calculateCumulativeUpToMonth,
  calculateCumulativeComparisonRate,
  formatBudgetAmount,
} from '../../../utils/budgets/budgetCalculations';
import BudgetPrintHeader from './BudgetPrintHeader';
import BudgetPrintFooter from './BudgetPrintFooter';

export interface SingleWorkplaceActualPrintData {
  workplaceId: string;
  workplaceName: string;
  region?: string;
  planItems: BudgetPlanItem[];
  actualItems: BudgetActualItem[];
  updatedAt?: string;
  hasData: boolean;
}

interface BudgetActualPrintViewProps {
  selectedYear: string;
  dataList: SingleWorkplaceActualPrintData[];
  dataStatus: string;
  printTimestamp: string;
}

export const BudgetActualPrintView: React.FC<BudgetActualPrintViewProps> = ({
  selectedYear,
  dataList,
  dataStatus,
  printTimestamp,
}) => {
  return (
    <div className="w-full bg-white text-slate-900 font-sans print-root-budget p-4 sm:p-8">
      {dataList.map((wpData, wpIdx) => {
        const { workplaceName, region, planItems, actualItems, updatedAt, hasData } = wpData;

        // 6개 표준 항목 매핑 및 누락 보완
        const planMap: Record<string, BudgetPlanItem> = {};
        (planItems || []).forEach((item) => {
          planMap[item.itemCode] = item;
        });

        const actualMap: Record<string, BudgetActualItem> = {};
        (actualItems || []).forEach((item) => {
          actualMap[item.itemCode] = item;
        });

        const fullPlanItems: BudgetPlanItem[] = STANDARD_BUDGET_ITEMS.map((def) => {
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

        const fullActualItems: BudgetActualItem[] = STANDARD_BUDGET_ITEMS.map((def) => {
          return (
            actualMap[def.itemCode] || {
              itemCode: def.itemCode,
              monthlyActual: {
                '01': null, '02': null, '03': null, '04': null, '05': null, '06': null,
                '07': null, '08': null, '09': null, '10': null, '11': null, '12': null,
              },
            }
          );
        });

        // 전사 종합 합계 계산
        let grandPlanTotal = 0;
        let grandActualTotal = 0;
        const grandMonthlyPlan: Record<string, number> = {};
        const grandMonthlyActual: Record<string, number | null> = {};

        for (let i = 1; i <= 12; i++) {
          const mKey = String(i).padStart(2, '0');
          grandMonthlyPlan[mKey] = 0;
          grandMonthlyActual[mKey] = null;
        }

        fullPlanItems.forEach((plan) => {
          grandPlanTotal += calculatePlanItemTotal(plan);
          for (let i = 1; i <= 12; i++) {
            const mKey = String(i).padStart(2, '0');
            grandMonthlyPlan[mKey] += plan.monthlyPlan[mKey] || 0;
          }
        });

        fullActualItems.forEach((actual) => {
          grandActualTotal += calculateMonthlySum(actual.monthlyActual);
          for (let i = 1; i <= 12; i++) {
            const mKey = String(i).padStart(2, '0');
            const val = actual.monthlyActual[mKey];
            if (val !== null && val !== undefined) {
              grandMonthlyActual[mKey] = (grandMonthlyActual[mKey] || 0) + val;
            }
          }
        });

        const grandOverallRate =
          grandPlanTotal > 0 ? (grandActualTotal / grandPlanTotal) * 100 : null;

        return (
          <div
            key={wpData.workplaceId || wpIdx}
            className={`w-full pdf-page-block ${wpIdx > 0 ? 'page-break-before mt-8 pt-6 border-t-2 border-slate-300' : ''}`}
          >
            {/* 공통 헤더 */}
            <BudgetPrintHeader
              docType="actual"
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
                ※ {selectedYear}년도 등록된 예산실적 데이터가 없습니다. (기본 0원 표시)
              </div>
            )}

            {/* 메인 예산실적 표 */}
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
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '6.5%' }} />
                  <col style={{ width: '7.5%' }} />
                  {Array.from({ length: 12 }, (_, i) => (
                    <col key={i} style={{ width: '6.5%' }} />
                  ))}
                </colgroup>
                <thead>
                  <tr style={{ backgroundColor: '#f1f5f9', color: '#0f172a', fontWeight: 800 }}>
                    <th style={{ border: '1px solid #94a3b8', padding: '8px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>구분</th>
                    <th style={{ border: '1px solid #94a3b8', padding: '8px 4px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>세부구분</th>
                    <th style={{ border: '1px solid #94a3b8', padding: '8px 4px', backgroundColor: '#e2e8f0', whiteSpace: 'nowrap' }}>합계</th>
                    {Array.from({ length: 12 }, (_, i) => (
                      <th key={i} style={{ border: '1px solid #94a3b8', padding: '6px 2px', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                        {i + 1}월
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody style={{ color: '#0f172a' }}>
                  {STANDARD_BUDGET_ITEMS.map((def) => {
                    const plan =
                      fullPlanItems.find((p) => p.itemCode === def.itemCode) || fullPlanItems[0];
                    const actual =
                      fullActualItems.find((a) => a.itemCode === def.itemCode) || fullActualItems[0];

                    const planTotal = calculatePlanItemTotal(plan);
                    const actualTotal = calculateMonthlySum(actual.monthlyActual);
                    const totalCompRate = planTotal > 0 ? (actualTotal / planTotal) * 100 : null;

                    return (
                      <React.Fragment key={def.itemCode}>
                        {/* 1. 계획 행 */}
                        <tr style={{ backgroundColor: '#f8fafc' }} className="avoid-break">
                          <td
                            rowSpan={4}
                            style={{
                              border: '1px solid #94a3b8',
                              padding: '8px 4px',
                              fontWeight: 900,
                              color: '#0f172a',
                              backgroundColor: '#f8fafc',
                              verticalAlign: 'middle',
                              fontSize: '11px',
                              wordBreak: 'keep-all',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {def.itemName}
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', fontWeight: 700, color: '#475569', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                            계획
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(planTotal)}
                          </td>
                          {Array.from({ length: 12 }, (_, i) => {
                            const mKey = String(i + 1).padStart(2, '0');
                            const v = plan.monthlyPlan[mKey];
                            return (
                              <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', color: '#334155', whiteSpace: 'nowrap' }}>
                                {formatBudgetAmount(v)}
                              </td>
                            );
                          })}
                        </tr>

                        {/* 2. 실적 행 */}
                        <tr style={{ backgroundColor: '#ffffff' }} className="avoid-break">
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', fontWeight: 800, color: '#1e1b4b', backgroundColor: '#e0e7ff', whiteSpace: 'nowrap' }}>
                            실적
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 900, color: '#1e1b4b', backgroundColor: '#e0e7ff', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(actualTotal)}
                          </td>
                          {Array.from({ length: 12 }, (_, i) => {
                            const mKey = String(i + 1).padStart(2, '0');
                            const v = actual.monthlyActual[mKey];
                            return (
                              <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>
                                {formatBudgetAmount(v)}
                              </td>
                            );
                          })}
                        </tr>

                        {/* 3. 실적누계 행 */}
                        <tr style={{ backgroundColor: '#f8fafc' }} className="avoid-break">
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', fontWeight: 700, color: '#334155', whiteSpace: 'nowrap' }}>
                            실적누계
                          </td>
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 800, color: '#0f172a', backgroundColor: '#f1f5f9', whiteSpace: 'nowrap' }}>
                            {formatBudgetAmount(actualTotal)}
                          </td>
                          {Array.from({ length: 12 }, (_, i) => {
                            const mKey = String(i + 1).padStart(2, '0');
                            const cumAct = calculateCumulativeUpToMonth(actual.monthlyActual, mKey);
                            return (
                              <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                {formatBudgetAmount(cumAct)}
                              </td>
                            );
                          })}
                        </tr>

                        {/* 4. 누계 대비 집행률 행 */}
                        <tr style={{ backgroundColor: '#f1f5f9' }} className="avoid-break">
                          <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', fontWeight: 700, color: '#334155', whiteSpace: 'nowrap' }}>
                            누계 대비(%)
                          </td>
                          <td
                            style={{
                              border: '1px solid #94a3b8',
                              padding: '6px 4px',
                              textAlign: 'right',
                              fontFamily: 'monospace',
                              fontWeight: 900,
                              whiteSpace: 'nowrap',
                              color:
                                totalCompRate !== null && totalCompRate > 100
                                  ? '#dc2626'
                                  : totalCompRate !== null && totalCompRate >= 80
                                  ? '#047857'
                                  : '#1e293b',
                            }}
                          >
                            {totalCompRate !== null
                              ? `${totalCompRate.toFixed(1)}%${totalCompRate > 100 ? ' [초과]' : ''}`
                              : '-'}
                          </td>
                          {Array.from({ length: 12 }, (_, i) => {
                            const mKey = String(i + 1).padStart(2, '0');
                            const cAct = calculateCumulativeUpToMonth(actual.monthlyActual, mKey);
                            const cPlan = calculateCumulativeUpToMonth(plan.monthlyPlan, mKey);
                            const rate = calculateCumulativeComparisonRate(cAct, cPlan);

                            return (
                              <td
                                key={mKey}
                                style={{
                                  border: '1px solid #94a3b8',
                                  padding: '4px 2px',
                                  textAlign: 'right',
                                  fontFamily: 'monospace',
                                  fontWeight: 700,
                                  whiteSpace: 'nowrap',
                                  color:
                                    rate !== null && rate > 100
                                      ? '#dc2626'
                                      : rate !== null && rate >= 80
                                      ? '#047857'
                                      : '#334155',
                                }}
                              >
                                {rate !== null ? `${rate.toFixed(1)}%` : '-'}
                              </td>
                            );
                          })}
                        </tr>
                      </React.Fragment>
                    );
                  })}

                  {/* 전체 예산 총계 섹션 */}
                  <React.Fragment>
                    <tr style={{ backgroundColor: '#e2e8f0', fontWeight: 900, color: '#0f172a' }} className="avoid-break">
                      <td rowSpan={4} style={{ border: '1px solid #94a3b8', padding: '8px 4px', fontWeight: 900, color: '#0f172a', backgroundColor: '#cbd5e1', verticalAlign: 'middle', fontSize: '11px' }}>
                        전체 예산 합계
                      </td>
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'center', fontWeight: 700, backgroundColor: '#e2e8f0' }}>계획 총계</td>
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', color: '#1e1b4b', backgroundColor: '#c7d2fe' }}>
                        {formatBudgetAmount(grandPlanTotal, '0')}
                      </td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const mKey = String(i + 1).padStart(2, '0');
                        const pVal = grandMonthlyPlan[mKey];
                        return (
                          <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', backgroundColor: '#e2e8f0' }}>
                            {formatBudgetAmount(pVal)}
                          </td>
                        );
                      })}
                    </tr>
                    <tr style={{ backgroundColor: '#e2e8f0', fontWeight: 900, color: '#0f172a' }} className="avoid-break">
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'center', fontWeight: 800, color: '#1e1b4b', backgroundColor: '#e2e8f0' }}>실적 총계</td>
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', color: '#1e1b4b', backgroundColor: '#a5b4fc' }}>
                        {formatBudgetAmount(grandActualTotal, '0')}
                      </td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const mKey = String(i + 1).padStart(2, '0');
                        const aVal = grandMonthlyActual[mKey];
                        return (
                          <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', backgroundColor: '#e2e8f0' }}>
                            {formatBudgetAmount(aVal)}
                          </td>
                        );
                      })}
                    </tr>
                    <tr style={{ backgroundColor: '#e2e8f0', fontWeight: 900, color: '#0f172a' }} className="avoid-break">
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'center', fontWeight: 700, backgroundColor: '#e2e8f0' }}>실적 누계</td>
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'right', fontFamily: 'monospace', backgroundColor: '#e2e8f0' }}>
                        {formatBudgetAmount(grandActualTotal, '0')}
                      </td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const mKey = String(i + 1).padStart(2, '0');
                        const cAct = calculateCumulativeUpToMonth(grandMonthlyActual, mKey);
                        return (
                          <td key={mKey} style={{ border: '1px solid #94a3b8', padding: '4px 2px', textAlign: 'right', fontFamily: 'monospace', backgroundColor: '#e2e8f0' }}>
                            {formatBudgetAmount(cAct)}
                          </td>
                        );
                      })}
                    </tr>
                    <tr style={{ backgroundColor: '#cbd5e1', fontWeight: 900, color: '#0f172a' }} className="avoid-break">
                      <td style={{ border: '1px solid #94a3b8', padding: '6px 4px', textAlign: 'center', fontWeight: 700, backgroundColor: '#cbd5e1' }}>누계 집행률(%)</td>
                      <td
                        style={{
                          border: '1px solid #94a3b8',
                          padding: '6px 4px',
                          textAlign: 'right',
                          fontFamily: 'monospace',
                          fontSize: '12px',
                          backgroundColor: '#cbd5e1',
                          color: grandOverallRate !== null && grandOverallRate > 100 ? '#991b1b' : '#1e1b4b',
                        }}
                      >
                        {grandOverallRate !== null ? `${grandOverallRate.toFixed(1)}%` : '-'}
                      </td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const mKey = String(i + 1).padStart(2, '0');
                        const cAct = calculateCumulativeUpToMonth(grandMonthlyActual, mKey);
                        const cPlan = calculateCumulativeUpToMonth(grandMonthlyPlan, mKey);
                        const rate = calculateCumulativeComparisonRate(cAct, cPlan);

                        return (
                          <td
                            key={mKey}
                            style={{
                              border: '1px solid #94a3b8',
                              padding: '4px 2px',
                              textAlign: 'right',
                              fontFamily: 'monospace',
                              fontWeight: 900,
                              backgroundColor: '#cbd5e1',
                              color:
                                rate !== null && rate > 100
                                  ? '#dc2626'
                                  : rate !== null && rate >= 80
                                  ? '#047857'
                                  : '#0f172a',
                            }}
                          >
                            {rate !== null ? `${rate.toFixed(1)}%` : '-'}
                          </td>
                        );
                      })}
                    </tr>
                  </React.Fragment>
                </tbody>
              </table>
            </div>

            {/* 공통 푸터 */}
            <BudgetPrintFooter
              workplaceName={workplaceName}
              selectedYear={selectedYear}
              docType="actual"
              printTimestamp={printTimestamp}
            />
          </div>
        );
      })}
    </div>
  );
};

export default BudgetActualPrintView;
