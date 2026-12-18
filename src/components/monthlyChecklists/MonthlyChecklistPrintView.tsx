/**
 * @file MonthlyChecklistPrintView.tsx
 * @description 월별 점검표(난방설비, 휴게시설, 소화기) A4 가로/세로 출력용 인쇄 및 PDF 저장 모달 컴포넌트입니다.
 *              전자 서명 이미지 및 안전보건총괄책임자 결재 직인을 고화질 결재란 양식으로 출력합니다.
 */

import React, { useRef } from 'react';
import { Printer, X, Download, ShieldCheck, CheckCircle2 } from 'lucide-react';
import { MonthlyChecklistAnnualRecord, WorkplaceAssetItem, MonthlyChecklistTemplate } from '../../types/monthlyChecklist';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { isMonthOutsideManagement, managementMonths } from '../../utils/monthlyChecklists/monthlyManagementPeriod';

interface MonthlyChecklistPrintViewProps {
  record: MonthlyChecklistAnnualRecord;
  assets: WorkplaceAssetItem[];
  template: MonthlyChecklistTemplate;
  managementStart?: string;
  selectedMonth?: number; // 특정 월(1~12)만 선택 인쇄할 경우, 지정 안 하면 연간 전체
  onClose: () => void;
}

/**
 * @function MonthlyChecklistPrintView
 * @description A4 규격 점검표 인쇄 전용 레이아웃입니다.
 */
export const MonthlyChecklistPrintView: React.FC<MonthlyChecklistPrintViewProps> = ({
  record,
  assets,
  template,
  selectedMonth,
  managementStart,
  onClose,
}) => {
  logFunctionCall('MonthlyChecklistPrintView', { recordId: record.id, templateId: template.id, selectedMonth });

  const activeAssets = assets.filter((a) => a.isActive !== false);
  const criteria = template.commonCriteria || [];
  const outside = (m: number) => isMonthOutsideManagement(record, m, managementStart);
  const excluded = Array.from({length:12}, (_,i)=>i+1).filter(outside);

  const handleTriggerPrint = () => {
    logFunctionCall('MonthlyChecklistPrintView.handleTriggerPrint');
    window.print();
    logEvent('PRINT', `Triggered print for ${record.workplaceName} - ${template.title}`);
  };

  const isFireExtinguisher = template.typeCode === 'FIRE_EXTINGUISHER';

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex flex-col items-center justify-start overflow-y-auto p-4 print:p-0 print:bg-white print:static print:inset-auto">
      {/* 화면상 출력 제어 툴바 (인쇄 시 숨김) */}
      <div className="w-full max-w-5xl bg-slate-900 text-white rounded-xl p-4 mb-4 flex items-center justify-between shrink-0 shadow-2xl print:hidden">
        <div className="flex items-center gap-3">
          <Printer className="w-5 h-5 text-blue-400" />
          <div>
            <h3 className="font-bold text-sm">{record.workplaceName} - {template.title} 인쇄 미리보기</h3>
            <p className="text-xs text-slate-300">
              A4 {template.printOrientation === 'landscape' ? '가로' : '세로'} 방향 인쇄에 최적화된 양식입니다.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={handleTriggerPrint}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg shadow flex items-center gap-1.5 transition"
          >
            <Printer className="w-4 h-4" />
            인쇄 / PDF 저장
          </button>
          <button onClick={onClose} className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white">
            <X className="w-6 h-6" />
          </button>
        </div>
      </div>

      {/* A4 인쇄 가늠 종이 컨테이너 */}
      <div className="bg-white text-slate-900 p-8 shadow-2xl rounded-none w-full max-w-[1100px] print:shadow-none print:w-full print:p-0 print:m-0 border border-slate-300 print:border-none">
        {/* 점검표 상단 제목 및 결재란 테이블 */}
        <div className="flex items-start justify-between border-b-2 border-slate-900 pb-4 mb-4">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">{template.title}</h1>
            <p className="text-xs text-slate-600 mt-1">
              사업장명: <span className="font-bold">{record.workplaceName}</span> | 점검연도: <span className="font-bold">{record.year}년</span> | 관리 대상: {managementMonths(record, managementStart).length}개월
            </p>
          </div>

          {/* 결재 도장 직인란 테이블 */}
          <div className="border border-slate-900 text-xs text-center border-collapse shrink-0">
            <div className="grid grid-cols-2 divide-x divide-slate-900 border-b border-slate-900 bg-slate-100 font-bold py-1">
              <span className="w-20">점검자</span>
              <span className="w-24">총괄책임자</span>
            </div>
            <div className="grid grid-cols-2 divide-x divide-slate-900 h-16 items-center">
              {/* 점검자 서명/전자승인 */}
              <div className="w-20 px-1 flex flex-col items-center justify-center text-[10px]">
                {(() => {
                  // 가장 최근 작성 완료된 월 데이터 찾기 (12월 -> 1월 순)
                  const latestApprovedMonth = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].find(
                    (m) => record.monthlyData?.[String(m)]?.inspectorApproval || record.monthlyData?.[String(m)]?.inspectorSignature
                  );
                  const latestData = latestApprovedMonth ? record.monthlyData?.[String(latestApprovedMonth)] : null;

                  if (latestData?.inspectorApproval) {
                    return (
                      <div className="text-center leading-tight">
                        <span className="font-bold text-slate-900">{latestData.inspectorApproval.signerName}</span>
                        <div className="text-[9px] text-emerald-800 font-semibold">(전자승인)</div>
                        <div className="text-[8px] font-mono text-slate-500">{latestData.inspectorApproval.verificationCode}</div>
                      </div>
                    );
                  } else if (latestData?.inspectorSignature?.signatureDataUrl) {
                    return (
                      <img
                        src={latestData.inspectorSignature.signatureDataUrl}
                        alt="점검자 서명"
                        className="max-h-12 max-w-full object-contain"
                      />
                    );
                  }
                  return <span className="text-[10px] text-slate-400">미확인</span>;
                })()}
              </div>
              {/* 총괄책임자 결재 직인/전자승인 */}
              <div className="w-24 px-1 flex flex-col items-center justify-center text-[10px]">
                {record.generalManagerAccountApproval ? (
                  <div className="text-center leading-tight">
                    <span className="font-bold text-slate-900">{record.generalManagerAccountApproval.approverName}</span>
                    <div className="text-[9px] text-emerald-800 font-semibold">(전자승인 필)</div>
                    <div className="text-[8px] font-mono text-slate-500">{record.generalManagerAccountApproval.verificationCode}</div>
                  </div>
                ) : record.generalManagerApproval?.signatureDataUrl ? (
                  <img
                    src={record.generalManagerApproval.signatureDataUrl}
                    alt="총괄책임자 직인"
                    className="max-h-12 max-w-full object-contain"
                  />
                ) : (
                  <span className="text-[10px] text-slate-400">미결재</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 법정 지침 설명 */}
        <div className="text-[11px] text-slate-600 mb-4 bg-slate-50 p-2 border border-slate-200 rounded">
          * 평가등급 표기: <span className="font-bold text-emerald-700">○ (양호)</span>, <span className="font-bold text-amber-700">△ (정비필요)</span>, <span className="font-bold text-rose-700">X (불량)</span>, <span className="font-bold text-slate-500">N/A (해당없음)</span>
        </div>

        {/* 연간 1월~12월 대장 메인 점검 표 */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[11px] border border-slate-900">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-900 font-bold text-slate-900 text-center">
                <th className="border-r border-slate-900 p-1.5 w-8">순번</th>
                <th className="border-r border-slate-900 p-1.5 w-28">설비/자산명</th>
                <th className="border-r border-slate-900 p-1.5 w-24">위치</th>
                {isFireExtinguisher && <th className="border-r border-slate-900 p-1.5 w-14">수량</th>}
                <th className="border-r border-slate-900 p-1.5">점검 항목 기준</th>
                {selectedMonth ? (
                  <th className="p-1.5 w-16">{selectedMonth}월</th>
                ) : (
                  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => (
                    <th key={m} className="border-r border-slate-900 p-1.5 w-8">{m}월</th>
                  ))
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-400">
              {activeAssets.flatMap((asset, aIdx) => {
                const qtyVal = Number.isInteger(asset.quantity) && (asset.quantity as number) > 0 ? asset.quantity : 1;

                return criteria.map((crit, cIdx) => (
                  <tr key={`${asset.id}_${crit.id}`} className="hover:bg-slate-50">
                    {cIdx === 0 && (
                      <>
                        <td
                          rowSpan={criteria.length}
                          className="border-r border-slate-900 p-1.5 text-center font-bold bg-slate-50 align-middle"
                        >
                          {aIdx + 1}
                        </td>
                        <td
                          rowSpan={criteria.length}
                          className="border-r border-slate-900 p-1.5 font-bold align-middle"
                        >
                          {asset.assetName}
                        </td>
                        <td
                          rowSpan={criteria.length}
                          className="border-r border-slate-900 p-1.5 text-slate-700 align-middle"
                        >
                          {asset.location}
                        </td>
                        {isFireExtinguisher && (
                          <td
                            rowSpan={criteria.length}
                            className="border-r border-slate-900 p-1.5 text-center font-extrabold text-blue-900 align-middle"
                          >
                            {qtyVal}대
                          </td>
                        )}
                      </>
                    )}
                    <td className="border-r border-slate-900 p-1.5 text-slate-800">
                      <span className="font-semibold text-slate-500 mr-1">{crit.order}.</span>
                      {crit.criterionText}
                    </td>

                    {selectedMonth ? (
                      <td className="p-1.5 text-center font-bold align-middle">
                        {outside(selectedMonth) ? '관리 전' : (record.monthlyData?.[String(selectedMonth)]?.results?.[`${asset.id}_${crit.id}`]?.result || '-')}
                      </td>
                    ) : (
                      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => {
                        const cellVal =
                          outside(m) ? '—' : (record.monthlyData?.[String(m)]?.results?.[`${asset.id}_${crit.id}`]?.result || '-');
                        return (
                          <td
                            key={m}
                            className={`border-r border-slate-900 p-1 text-center font-bold align-middle ${
                              cellVal === 'X' ? 'text-rose-600 bg-rose-50' : cellVal === '△' ? 'text-amber-600' : ''
                            }`}
                          >
                            {cellVal}
                          </td>
                        );
                      })
                    )}
                  </tr>
                ));
              })}
            </tbody>
          </table>
        </div>

        {excluded.length > 0 && <p className="mt-2 text-xs font-semibold text-slate-600">관리 시작 전 제외 월: {excluded.join(', ')}월 (— 표시, 실제 점검 및 전자확인 미실시)</p>}
        {/* 월별 서명자/전자확인 요약 하단 표 */}
        <div className="mt-4 pt-3 border-t border-slate-900">
          <h4 className="font-bold text-xs text-slate-900 mb-2">월별 점검자 로그인 계정 전자확인 이력</h4>
          <div className="grid grid-cols-6 md:grid-cols-12 gap-1 text-[10px] text-center">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => {
              const mData = record.monthlyData?.[String(m)];
              const appr = mData?.inspectorApproval;
              const sig = mData?.inspectorSignature;

              return (
                <div key={m} className="border border-slate-400 p-1 rounded bg-slate-50">
                  <div className="font-bold border-b border-slate-300 pb-0.5">{m}월</div>
                  {outside(m) ? <div className="mt-1 text-slate-500">관리기간 이전</div> : appr ? (
                    <div className="mt-1 leading-tight">
                      <div className="font-bold text-slate-900 truncate">{appr.signerName}</div>
                      <div className="text-[8px] font-mono text-emerald-800">{appr.verificationCode}</div>
                    </div>
                  ) : sig ? (
                    <div className="mt-1 font-semibold text-slate-800 truncate">
                      {sig.signerName} (서명)
                    </div>
                  ) : (
                    <div className="mt-1 text-slate-400">미확인</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
