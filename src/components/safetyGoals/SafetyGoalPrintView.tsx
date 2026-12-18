import React from 'react';
import { SafetyHealthGoalPlan } from '../../types';

interface SafetyGoalPrintViewProps {
  plan: SafetyHealthGoalPlan;
  onClose: () => void;
}

export default function SafetyGoalPrintView({ plan, onClose }: SafetyGoalPrintViewProps) {
  const printDate = new Date().toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'draft': return '작성 중 (DRAFT)';
      case 'submitted': return '결재대기 (SUBMITTED)';
      case 'returned': return '반려됨 (RETURNED)';
      case 'approved': return '목표승인 (APPROVED)';
      case 'closed': return '연도마감 (CLOSED)';
      default: return status;
    }
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4 overflow-y-auto print:static print:bg-white print:p-0 print:m-0">
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-2xl max-w-5xl w-full flex flex-col max-h-[90vh] overflow-hidden print:shadow-none print:border-none print:max-h-none print:overflow-visible">
        
        {/* Header - Hidden in Print */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-100 flex items-center justify-between print:hidden">
          <div>
            <h3 className="text-sm font-black text-slate-800">안전보건목표 인쇄 미리보기 (Print Preview)</h3>
            <p className="text-[11px] text-slate-400">브라우저 인쇄 창에서 가로 방향(Landscape)으로 설정하여 PDF 저장 혹은 출력을 진행해 주세요.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handlePrint}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-sm transition cursor-pointer"
            >
              인쇄 및 PDF 저장
            </button>
            <button
              onClick={onClose}
              className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold rounded-xl transition cursor-pointer"
            >
              닫기
            </button>
          </div>
        </div>

        {/* Content Sheet */}
        <div className="p-8 overflow-y-auto flex-1 print:p-0 print:overflow-visible" id="print-sheet">
          <style dangerouslySetInnerHTML={{ __html: `
            @media print {
              body {
                background: white;
                color: black;
                font-family: 'Inter', sans-serif;
              }
              .print-hide { display: none !important; }
              @page {
                size: A4 landscape;
                margin: 15mm;
              }
              table {
                page-break-inside: auto;
              }
              tr {
                page-break-inside: avoid;
                page-break-after: auto;
              }
              thead {
                display: table-header-group;
              }
              tfoot {
                display: table-footer-group;
              }
            }
          `}} />

          {/* Document Header */}
          <div className="text-center mb-8 relative border-b-2 border-slate-900 pb-4">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              {plan.year}년도 {plan.siteName} 안전보건목표 실적 현황
            </h1>
            <div className="flex justify-between items-center mt-4 text-xs text-slate-500 font-bold">
              <span>출력 일자: {printDate}</span>
              <div className="flex gap-4">
                <span>작성상태: <strong className="text-indigo-600">{getStatusLabel(plan.workflowStatus)}</strong></span>
                <span>종합 달성률: <strong className="text-emerald-600">{plan.overallAchievementRate}%</strong></span>
              </div>
            </div>
          </div>

          {/* 1. 연간 요약표 */}
          <div className="mb-10">
            <h2 className="text-xs font-black text-slate-900 mb-2 uppercase tracking-wide border-l-4 border-slate-900 pl-2">
              1. 안전보건목표 연간 요약표 (Annual Summary Table)
            </h2>
            <table className="w-full border-collapse border border-slate-300 text-xs text-left">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-300 font-black text-slate-800 text-center">
                  <th className="border border-slate-300 py-2 px-2 w-[40px]">순번</th>
                  <th className="border border-slate-300 py-2 px-3 text-left">안전보건목표</th>
                  <th className="border border-slate-300 py-2 px-3 text-left">관리지표</th>
                  <th className="border border-slate-300 py-2 px-2 w-[80px]">단위</th>
                  <th className="border border-slate-300 py-2 px-2 w-[80px]">연간 목표값</th>
                  <th className="border border-slate-300 py-2 px-2 w-[80px]">연간 실적값</th>
                  <th className="border border-slate-300 py-2 px-2 w-[60px]">가중치</th>
                  <th className="border border-slate-300 py-2 px-2 w-[70px]">달성률</th>
                  <th className="border border-slate-300 py-2 px-2 w-[80px]">추진상태</th>
                </tr>
              </thead>
              <tbody className="text-slate-700">
                {plan.goals.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="border border-slate-300 text-center py-4 text-slate-400">등록된 안전보건목표가 없습니다.</td>
                  </tr>
                ) : (
                  plan.goals.map((goal, idx) => (
                    <tr key={goal.id} className="hover:bg-slate-50/50">
                      <td className="border border-slate-300 text-center py-2 font-mono font-bold">{goal.order || (idx + 1)}</td>
                      <td className="border border-slate-300 py-2 px-3 font-semibold text-slate-900">{goal.goalText}</td>
                      <td className="border border-slate-300 py-2 px-3">{goal.metricName || '-'}</td>
                      <td className="border border-slate-300 text-center py-2">{goal.unit || '-'}</td>
                      <td className="border border-slate-300 text-center py-2 font-mono font-bold">{goal.targetValue}</td>
                      <td className="border border-slate-300 text-center py-2 font-mono font-bold text-slate-800">{goal.annualActualValue !== null ? goal.annualActualValue : '-'}</td>
                      <td className="border border-slate-300 text-center py-2 font-mono">{goal.weight ? `${goal.weight}%` : '-'}</td>
                      <td className="border border-slate-300 text-center py-2 font-mono font-black text-indigo-600">{goal.achievementRate}%</td>
                      <td className="border border-slate-300 text-center py-2 font-bold">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                          goal.progressStatus === '목표달성' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' :
                          goal.progressStatus === '지연' ? 'bg-amber-50 text-amber-700 border border-amber-100' :
                          'bg-slate-50 text-slate-600'
                        }`}>
                          {goal.progressStatus}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
                {plan.goals.length > 0 && (
                  <tr className="bg-slate-50 font-black text-slate-900 text-center">
                    <td colSpan={6} className="border border-slate-300 text-right py-2 px-4">종합 가중평균 달성률:</td>
                    <td colSpan={3} className="border border-slate-300 text-left py-2 px-4 text-emerald-600 text-sm">
                      {plan.overallAchievementRate}%
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* 2. 월별 상세표 */}
          <div className="page-break-before">
            <h2 className="text-xs font-black text-slate-900 mb-3 uppercase tracking-wide border-l-4 border-slate-900 pl-2">
              2. 목표별 월간 상세 계획 및 실적 표 (Monthly Details & Progress)
            </h2>

            {plan.goals.map((goal, idx) => (
              <div key={goal.id} className="mb-8 border border-slate-300 rounded-xl p-4 avoid-break">
                <div className="flex justify-between items-center border-b border-slate-200 pb-2 mb-3">
                  <h3 className="text-xs font-black text-slate-800">
                    목표 {goal.order || (idx + 1)}. {goal.goalText}
                  </h3>
                  <div className="text-[11px] text-slate-500 font-bold flex gap-4">
                    <span>지표: <strong className="text-slate-800">{goal.metricName} ({goal.unit})</strong></span>
                    <span>가중치: <strong className="text-slate-800">{goal.weight}%</strong></span>
                    <span>달성률: <strong className="text-indigo-600">{goal.achievementRate}%</strong></span>
                  </div>
                </div>

                {/* 1월부터 12월까지 계획 vs 실적 테이블 */}
                <table className="w-full border-collapse border border-slate-200 text-[10px] text-center mb-3">
                  <thead>
                    <tr className="bg-slate-50 font-bold text-slate-700">
                      <th className="border border-slate-200 py-1.5 w-[70px]">구분</th>
                      {Array.from({ length: 12 }, (_, i) => (
                        <th key={i} className="border border-slate-200 py-1.5 w-[65px]">{i + 1}월</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="border border-slate-200 bg-slate-50/50 font-bold text-slate-600 py-1.5">계획 (Plan)</td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const m = goal.monthlyResults?.find(r => r.month === i + 1);
                        return (
                          <td key={i} className="border border-slate-200 font-mono py-1.5">
                            {m?.planValue !== null && m?.planValue !== undefined ? m.planValue : '-'}
                          </td>
                        );
                      })}
                    </tr>
                    <tr>
                      <td className="border border-slate-200 bg-slate-50/50 font-bold text-slate-600 py-1.5">실적 (Actual)</td>
                      {Array.from({ length: 12 }, (_, i) => {
                        const m = goal.monthlyResults?.find(r => r.month === i + 1);
                        return (
                          <td key={i} className="border border-slate-200 font-mono font-bold text-indigo-600 py-1.5">
                            {m?.actualValue !== null && m?.actualValue !== undefined ? m.actualValue : '-'}
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>

                {/* 월별 주요 추진내용 및 증빙자료 요약 */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[10px] text-slate-600 mt-2">
                  <div>
                    <strong className="block text-slate-800 font-bold mb-1">■ 세부수행과제</strong>
                    {goal.detailedTasks && goal.detailedTasks.length > 0 ? (
                      <ul className="list-disc pl-4 space-y-0.5">
                        {goal.detailedTasks.map(t => (
                          <li key={t.id}>{t.taskText}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-slate-400 italic">등록된 세부과제가 없습니다.</p>
                    )}
                  </div>
                  <div>
                    <strong className="block text-slate-800 font-bold mb-1">■ 목표 설명 및 비고</strong>
                    <p className="text-slate-700 whitespace-pre-line leading-relaxed">
                      {goal.remarks || '특이 비고 사항 없음'}
                    </p>
                  </div>
                </div>

                {/* 월별 진행 실적 비고들 중 의미있는 추진 내용 기재된 부분 인쇄 */}
                {goal.monthlyResults && goal.monthlyResults.some(r => r.progressNote?.trim()) && (
                  <div className="mt-3 bg-slate-50/50 rounded-lg p-2 border border-slate-100 text-[10px]">
                    <strong className="block text-slate-700 font-black mb-1">■ 월간 주요 추진 내역 & 비고</strong>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-slate-600">
                      {goal.monthlyResults.filter(r => r.progressNote?.trim()).map(r => (
                        <div key={r.month} className="border-b border-slate-100 pb-0.5 last:border-b-0">
                          <strong className="text-slate-800">{r.month}월:</strong> {r.progressNote}
                          {r.evidenceName && (
                            <span className="text-[9px] text-indigo-500 font-bold ml-1">
                              ({r.evidenceName})
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Footer - Signatures */}
          <div className="mt-16 flex justify-end gap-16 text-xs text-slate-700 avoid-break">
            <div className="border border-slate-300 p-4 rounded-xl flex gap-8">
              <div className="text-center w-[100px] border-r border-slate-200 pr-6">
                <p className="text-[10px] text-slate-400 font-bold mb-6">작성자</p>
                <p className="font-black text-slate-800">{plan.createdByName || '소속 관리자'}</p>
                <p className="text-[9px] text-slate-400 mt-1">{plan.createdAt ? plan.createdAt.split('T')[0] : ''}</p>
              </div>
              <div className="text-center w-[100px]">
                <p className="text-[10px] text-slate-400 font-bold mb-6">승인자</p>
                <p className="font-black text-slate-800">{plan.approvedByName || (plan.workflowStatus === 'approved' || plan.workflowStatus === 'closed' ? '최종 승인 완료' : '미승인')}</p>
                <p className="text-[9px] text-slate-400 mt-1">{plan.approvedAt ? plan.approvedAt.split('T')[0] : ''}</p>
              </div>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
