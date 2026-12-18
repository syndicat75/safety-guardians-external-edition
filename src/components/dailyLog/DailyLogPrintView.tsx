import React from "react";
import { SafetyDailyLog } from "../../types";
import {
  formatKstDate,
  getDailyLogWatermarkInfo,
  formatContentHash,
} from "../../utils/dailyLogPrintUtils";
import { CheckCircle2, AlertTriangle, MinusCircle, FileText, ShieldAlert, CheckSquare } from "lucide-react";

interface DailyLogPrintViewProps {
  log: SafetyDailyLog;
  printedAt: string;
}

export default function DailyLogPrintView({ log, printedAt }: DailyLogPrintViewProps) {
  const watermark = getDailyLogWatermarkInfo(log.status);

  // 작성자 정보
  const writerName = log.writerName || "담당자";
  const writerPosition = log.writerPosition || log.writerOrganizationRole || "안전보건관리담당자";
  const writerAccountId = log.writerAccountId || log.writerUid || "-";

  // 결재자 정보
  const approverName = log.approverName || "안전보건총괄책임자";
  const approverPosition = log.approverPosition || log.approverOrganizationRole || "안전보건총괄책임자(공장장)";
  const approverAccountId = log.approverAccountId || log.approverUid || "-";

  // 전자확인/결재 처리 현황 (허위 표시 원천 차단)
  const isApproved = log.status === "approved";
  const writerConfirmed = log.writerConfirmation?.confirmed || !!log.writerConfirmation;
  const writerConfirmedAt = log.writerConfirmation?.confirmedAt
    ? formatKstDate(log.writerConfirmation.confirmedAt, true)
    : log.submittedAt
    ? formatKstDate(log.submittedAt, true)
    : "-";

  const approverConfirmedAt = isApproved && log.approverConfirmation?.approvedAt
    ? formatKstDate(log.approverConfirmation.approvedAt, true)
    : log.approvedAt
    ? formatKstDate(log.approvedAt, true)
    : "-";

  const contentHash = formatContentHash(
    log.approverConfirmation?.contentHash || log.writerConfirmation?.contentHash
  );

  // 근로자 인원 수 계산
  const regularCount = log.regularWorkerCount ?? log.employeeCount ?? 0;
  const contractCount = log.contractWorkerCount ?? log.contractorCount ?? 0;
  const mtCount = log.mtTransportOperatorCount ?? 0;
  const totalWorkerCount = log.totalWorkerCount ?? (regularCount + contractCount + mtCount);

  // 안전보건 업무시간 달성률
  const targetHours = log.annualTargetSafetyWorkHours || 702;
  const cumulativeHours = log.annualCumulativeSafetyWorkHours || 0;
  const achievementRate = targetHours > 0 ? Math.round((cumulativeHours / targetHours) * 100) : 0;

  return (
    <div
      id="printable-daily-log-area"
      className="daily-log-print-document w-full max-w-[190mm] mx-auto bg-white text-slate-900 font-sans p-6 text-[11px] leading-normal select-text relative"
    >
      {/* 상태 워터마크 표시 (결재 완료 전/대기/반려 문서 배경에 명확히 각인) */}
      <div className="absolute top-10 right-10 pointer-events-none opacity-20 border-4 border-dashed rounded-3xl p-4 rotate-[-12deg] z-0 select-none no-print-inside">
        <span className={`text-3xl font-black uppercase tracking-widest ${watermark.color}`}>
          {watermark.label}
        </span>
      </div>

      {/* ================================================================= */}
      {/* 1. 보고서 메인 헤더 */}
      {/* ================================================================= */}
      <div className="border-b-2 border-slate-900 pb-3 mb-4 flex items-end justify-between relative z-10">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className={`text-[10px] font-black px-2 py-0.5 rounded-md border ${watermark.bg}`}>
              {watermark.badgeLabel}
            </span>
            <span className="text-[10px] text-slate-500 font-mono font-bold">
              문서번호: {log.id}
            </span>
          </div>
          <h1 className="text-xl font-black tracking-tight text-slate-900 font-sans">
            안전보건관리담당자 업무일지
          </h1>
          <p className="text-xs text-slate-600 font-bold mt-1">
            법정 보건안전 관리규정 이행 및 당일 안전업무 수행 기록
          </p>
        </div>

        <div className="text-right text-[9.5px] text-slate-500 font-bold space-y-0.5 shrink-0">
          <div>출력일시: <span className="font-mono text-slate-800">{printedAt}</span></div>
          <div>소속사업장: <span className="text-slate-800 font-black">{log.siteName}</span></div>
          <div>근무일자: <span className="font-mono text-slate-900 font-black">{log.workDate} ({log.dayOfWeek || "일"})</span></div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* 2. 결재 및 전자확인 표 (진짜 상태만 정확히 출력) */}
      {/* ================================================================= */}
      <div className="mb-4 space-y-1.5 avoid-break relative z-10">
        <h3 className="text-[11.5px] font-black text-slate-800 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-3.5 bg-blue-600 inline-block rounded-xs"></span>
            <span>1. 전자확인 및 결재선 현황</span>
          </span>
          <span className="text-[9.5px] font-mono text-slate-500 font-bold">
            {isApproved ? `보안 해시: ${contentHash}` : "※ 결재 미완료 문서 (참고 및 종이보관용)"}
          </span>
        </h3>

        <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
          <thead>
            <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300">
              <th className="p-1.5 border-r border-slate-200 w-[16%]">구분</th>
              <th className="p-1.5 border-r border-slate-200 w-[42%]">작성자 (안전보건관리담당자)</th>
              <th className="p-1.5 w-[42%]">결재자 (안전보건총괄책임자)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 font-bold text-slate-800">
            <tr>
              <th className="bg-slate-50 p-1.5 border-r border-slate-200 font-black text-slate-700">성명 / 직책</th>
              <td className="p-1.5 border-r border-slate-200 font-black text-slate-900">
                {writerName} ({writerPosition})
              </td>
              <td className="p-1.5 font-black text-slate-900">
                {approverName} ({approverPosition})
              </td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-1.5 border-r border-slate-200 font-black text-slate-700">로그인 계정 ID</th>
              <td className="p-1.5 border-r border-slate-200 font-mono text-slate-700">{writerAccountId}</td>
              <td className="p-1.5 font-mono text-slate-700">{approverAccountId}</td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-1.5 border-r border-slate-200 font-black text-slate-700">처리 일시</th>
              <td className="p-1.5 border-r border-slate-200 font-mono text-slate-800">{writerConfirmedAt}</td>
              <td className="p-1.5 font-mono text-slate-800">
                {isApproved ? approverConfirmedAt : "-"}
              </td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-1.5 border-r border-slate-200 font-black text-slate-700">처리 상태</th>
              <td className="p-1.5 border-r border-slate-200 align-middle">
                {writerConfirmed ? (
                  <span className="inline-block bg-blue-100 text-blue-900 font-black px-2 py-0.5 rounded border border-blue-300 text-[9.5px]">
                    작성 및 상신 완료
                  </span>
                ) : (
                  <span className="inline-block bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded border border-slate-300 text-[9.5px]">
                    작성 진행 중
                  </span>
                )}
              </td>
              <td className="p-1.5 align-middle">
                {isApproved ? (
                  <span className="inline-block bg-emerald-100 text-emerald-900 font-black px-2 py-0.5 rounded border border-emerald-300 text-[9.5px]">
                    승인 완료 (결재)
                  </span>
                ) : log.status === "submitted" ? (
                  <span className="inline-block bg-blue-100 text-blue-900 font-black px-2 py-0.5 rounded border border-blue-300 text-[9.5px]">
                    결재 대기 중
                  </span>
                ) : log.status === "returned" ? (
                  <span className="inline-block bg-rose-100 text-rose-900 font-black px-2 py-0.5 rounded border border-rose-300 text-[9.5px]">
                    반려 (보완 지시)
                  </span>
                ) : (
                  <span className="inline-block bg-amber-100 text-amber-900 font-bold px-2 py-0.5 rounded border border-amber-300 text-[9.5px]">
                    결재 미요청 (작성 중)
                  </span>
                )}
              </td>
            </tr>
            {/* 결재 반려 사유 또는 승인 의견이 있을 때 */}
            {(log.status === "returned" || (isApproved && log.approverConfirmation?.approvalComment)) && (
              <tr>
                <th className="bg-slate-50 p-1.5 border-r border-slate-200 font-black text-slate-700">결재 의견 / 사유</th>
                <td colSpan={2} className="p-2 text-left font-bold text-slate-800">
                  {log.status === "returned" ? (
                    <span className="text-rose-800">
                      <strong>[반려 사유]:</strong> {log.returnReason || "일지 수정 보완 필요"}
                    </span>
                  ) : (
                    <span className="text-emerald-900">
                      <strong>[승인 의견]:</strong> {log.approverConfirmation?.approvalComment || "이상 없음 (승인)"}
                    </span>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* ================================================================= */}
      {/* 3. 사업장 인원 현황 및 안전보건 업무시간 */}
      {/* ================================================================= */}
      <div className="mb-4 space-y-1.5 avoid-break relative z-10">
        <h3 className="text-[11.5px] font-black text-slate-800 flex items-center gap-1.5">
          <span className="w-1.5 h-3.5 bg-blue-600 inline-block rounded-xs"></span>
          <span>2. 근무 인원 현황 및 안전보건 업무 수행시간</span>
        </h3>

        <div className="grid grid-cols-2 gap-3">
          {/* 근로자 인원 현황 표 */}
          <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
            <thead>
              <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300">
                <th className="p-1.5 border-r border-slate-200">구분</th>
                <th className="p-1.5 border-r border-slate-200">인원 수</th>
                <th className="p-1.5">비율</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-bold text-slate-800">
              <tr>
                <td className="p-1.5 border-r border-slate-200 bg-slate-50 font-bold">상시 근로자</td>
                <td className="p-1.5 border-r border-slate-200 font-mono">{regularCount} 명</td>
                <td className="p-1.5 font-mono text-slate-500">
                  {totalWorkerCount > 0 ? Math.round((regularCount / totalWorkerCount) * 100) : 0}%
                </td>
              </tr>
              <tr>
                <td className="p-1.5 border-r border-slate-200 bg-slate-50 font-bold">외주 / 수급 근로자</td>
                <td className="p-1.5 border-r border-slate-200 font-mono">{contractCount} 명</td>
                <td className="p-1.5 font-mono text-slate-500">
                  {totalWorkerCount > 0 ? Math.round((contractCount / totalWorkerCount) * 100) : 0}%
                </td>
              </tr>
              <tr>
                <td className="p-1.5 border-r border-slate-200 bg-slate-50 font-bold">MT 운송사업자</td>
                <td className="p-1.5 border-r border-slate-200 font-mono">{mtCount} 명</td>
                <td className="p-1.5 font-mono text-slate-500">
                  {totalWorkerCount > 0 ? Math.round((mtCount / totalWorkerCount) * 100) : 0}%
                </td>
              </tr>
              <tr className="bg-blue-50/60 font-black text-blue-900 border-t border-slate-300">
                <td className="p-1.5 border-r border-slate-200">총 근무 인원</td>
                <td className="p-1.5 border-r border-slate-200 font-mono text-xs">{totalWorkerCount} 명</td>
                <td className="p-1.5 font-mono">100%</td>
              </tr>
            </tbody>
          </table>

          {/* 안전보건 업무 수행시간 표 */}
          <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
            <thead>
              <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300">
                <th className="p-1.5 border-r border-slate-200">업무시간 구분</th>
                <th className="p-1.5">수행 실적</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-bold text-slate-800">
              <tr>
                <td className="p-1.5 border-r border-slate-200 bg-slate-50 font-bold">금일 안전보건 업무시간</td>
                <td className="p-1.5 font-mono font-black text-blue-700">{log.dailySafetyWorkHours || 0} 시간</td>
              </tr>
              <tr>
                <td className="p-1.5 border-r border-slate-200 bg-slate-50 font-bold">연간 누계 안전업무시간</td>
                <td className="p-1.5 font-mono font-black text-slate-900">{cumulativeHours} 시간</td>
              </tr>
              <tr>
                <td className="p-1.5 border-r border-slate-200 bg-slate-50 font-bold">연간 법정 목표시간</td>
                <td className="p-1.5 font-mono text-slate-700">{targetHours} 시간</td>
              </tr>
              <tr className="bg-emerald-50/60 font-black text-emerald-900 border-t border-slate-300">
                <td className="p-1.5 border-r border-slate-200">목표 대비 달성률</td>
                <td className="p-1.5 font-mono text-xs text-emerald-800">{achievementRate}% 달성</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* ================================================================= */}
      {/* 4. 금일 주요 업무내용 및 보건안전 지시사항 */}
      {/* ================================================================= */}
      <div className="mb-4 space-y-1.5 avoid-break relative z-10">
        <h3 className="text-[11.5px] font-black text-slate-800 flex items-center gap-1.5">
          <span className="w-1.5 h-3.5 bg-blue-600 inline-block rounded-xs"></span>
          <span>3. 주요 업무내용 및 안전보건 지시사항</span>
        </h3>

        <table className="w-full border-collapse border border-slate-300 text-left text-[10.5px]">
          <tbody>
            <tr className="border-b border-slate-200">
              <th className="bg-slate-100 p-2 font-black text-slate-700 w-[20%] border-r border-slate-200 align-top">
                금일 주요 안전보건<br />업무 수행내용
              </th>
              <td className="p-2.5 font-bold text-slate-900 leading-relaxed whitespace-pre-wrap">
                {log.mainWorkContents || "금일 주요 업무내용 미기재"}
              </td>
            </tr>
            <tr>
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200 align-top">
                안전보건 지시 및<br />교육 전달사항
              </th>
              <td className="p-2.5 font-bold text-slate-900 leading-relaxed whitespace-pre-wrap">
                {log.safetyInstructions || "특이 지시사항 없음"}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ================================================================= */}
      {/* 5. 보건안전 10대 기본 항목 일일 점검표 */}
      {/* ================================================================= */}
      <div className="mb-4 space-y-1.5 avoid-break relative z-10">
        <h3 className="text-[11.5px] font-black text-slate-800 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-3.5 bg-blue-600 inline-block rounded-xs"></span>
            <span>4. 보건안전 10대 기본 항목 일일 점검표 ({log.safetyCheckItems?.length || 0}문항)</span>
          </span>
          <span className="text-[9.5px] font-bold text-slate-500">
            당일 현장 순회 점검 결과
          </span>
        </h3>

        {!log.safetyCheckItems || log.safetyCheckItems.length === 0 ? (
          <div className="p-4 text-center text-slate-400 font-bold border border-dashed border-slate-300 rounded-lg text-xs">
            점검 항목 데이터가 존재하지 않습니다.
          </div>
        ) : (
          <table className="w-full border-collapse border border-slate-300 text-left text-[10px]">
            <thead>
              <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300 text-center">
                <th className="p-1.5 border-r border-slate-200 w-[6%]">NO</th>
                <th className="p-1.5 border-r border-slate-200 w-[44%] text-left">점검 항목 및 평가 내용</th>
                <th className="p-1.5 border-r border-slate-200 w-[14%]">점검결과</th>
                <th className="p-1.5 border-r border-slate-200 w-[24%] text-left">미흡내용 및 조치계획</th>
                <th className="p-1.5 w-[12%] text-left">비고</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {log.safetyCheckItems.map((item, idx) => {
                const isNormal = item.status === "normal";
                const isDeficient = item.status === "deficient";
                const isNa = item.status === "na";

                return (
                  <tr key={item.itemId || idx} className={isDeficient ? "bg-rose-50/50" : ""}>
                    <td className="p-1.5 border-r border-slate-200 text-center font-mono font-bold text-slate-600">
                      {item.order || idx + 1}
                    </td>
                    <td className="p-1.5 border-r border-slate-200 font-bold text-slate-900 leading-snug">
                      {item.itemText}
                    </td>
                    <td className="p-1.5 border-r border-slate-200 text-center align-middle">
                      {isNormal && (
                        <span className="inline-flex items-center gap-1 font-black text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300 text-[9.5px]">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                          <span>양호</span>
                        </span>
                      )}
                      {isDeficient && (
                        <span className="inline-flex items-center gap-1 font-black text-rose-900 bg-rose-100 px-2 py-0.5 rounded border border-rose-300 text-[9.5px]">
                          <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                          <span>미흡</span>
                        </span>
                      )}
                      {isNa && (
                        <span className="inline-flex items-center gap-1 font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded border border-slate-300 text-[9.5px]">
                          <MinusCircle className="w-3 h-3 text-slate-400 shrink-0" />
                          <span>비해당</span>
                        </span>
                      )}
                      {!isNormal && !isDeficient && !isNa && (
                        <span className="font-bold text-slate-400">미점검</span>
                      )}
                    </td>
                    <td className="p-1.5 border-r border-slate-200 font-medium text-slate-800">
                      {item.actionText || (isDeficient ? "조치계획 작성 필요" : "-")}
                    </td>
                    <td className="p-1.5 font-medium text-slate-600">
                      {item.remark || "-"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ================================================================= */}
      {/* 6. 교육 / 사고 / 외주공사 / 개선조치 동적 섹션들 */}
      {/* ================================================================= */}
      <div className="space-y-3 mb-4">
        {/* A. 법정 보건안전교육 */}
        <div className="avoid-break relative z-10">
          <h4 className="text-[11px] font-black text-slate-800 mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-3 bg-slate-700 inline-block rounded-xs"></span>
              <span>가. 보건안전 교육 실시 현황</span>
            </span>
            <span className="text-[9.5px] font-bold text-slate-500">
              {log.hasTraining ? `실시함 (${log.trainingRecords?.length || 0}건)` : "실시 사항 없음"}
            </span>
          </h4>

          {log.hasTraining && log.trainingRecords && log.trainingRecords.length > 0 ? (
            <table className="w-full border-collapse border border-slate-300 text-left text-[10px]">
              <thead>
                <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300 text-center">
                  <th className="p-1.5 border-r border-slate-200 w-[20%]">교육 구분</th>
                  <th className="p-1.5 border-r border-slate-200 w-[12%]">참석인원</th>
                  <th className="p-1.5 border-r border-slate-200 w-[25%]">시간 및 장소</th>
                  <th className="p-1.5 text-left">주요 교육 내용</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-bold text-slate-800">
                {log.trainingRecords.map((t, tIdx) => (
                  <tr key={t.id || tIdx}>
                    <td className="p-1.5 border-r border-slate-200 font-black text-slate-900 text-center">{t.trainingType}</td>
                    <td className="p-1.5 border-r border-slate-200 font-mono text-center">{t.participantCount} 명</td>
                    <td className="p-1.5 border-r border-slate-200 text-slate-700">{t.timeAndPlace || "-"}</td>
                    <td className="p-1.5 text-slate-900 font-medium">{t.content || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-2 text-center text-slate-500 bg-slate-50 border border-slate-200 rounded font-bold text-[10px]">
              당일 보건안전교육 실시 사항이 없습니다.
            </div>
          )}
        </div>

        {/* B. 안전사고 발생 현황 */}
        <div className="avoid-break relative z-10">
          <h4 className="text-[11px] font-black text-slate-800 mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-3 bg-rose-600 inline-block rounded-xs"></span>
              <span>나. 안전사고 및 재해 발생 현황</span>
            </span>
            <span className="text-[9.5px] font-bold text-slate-500">
              {log.hasAccident ? `사고 발생 (${log.accidentRecords?.length || 0}건)` : "발생 사항 없음 (무재해)"}
            </span>
          </h4>

          {log.hasAccident && log.accidentRecords && log.accidentRecords.length > 0 ? (
            <table className="w-full border-collapse border border-slate-300 text-left text-[10px]">
              <thead>
                <tr className="bg-rose-100 font-black text-rose-900 border-b border-slate-300 text-center">
                  <th className="p-1.5 border-r border-slate-200 w-[18%]">소속 및 성명</th>
                  <th className="p-1.5 border-r border-slate-200 w-[15%]">발생 일시</th>
                  <th className="p-1.5 border-r border-slate-200 w-[20%]">발생 장소</th>
                  <th className="p-1.5 text-left">재해 정도 및 사고 개요</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-bold text-rose-950">
                {log.accidentRecords.map((a, aIdx) => (
                  <tr key={a.id || aIdx} className="bg-rose-50/40">
                    <td className="p-1.5 border-r border-slate-200 font-black text-center">{a.affiliationAndName}</td>
                    <td className="p-1.5 border-r border-slate-200 font-mono text-center">{a.occurredAt}</td>
                    <td className="p-1.5 border-r border-slate-200">{a.location}</td>
                    <td className="p-1.5 text-rose-900 font-bold">{a.severityAndDescription}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-2 text-center text-emerald-800 bg-emerald-50/60 border border-emerald-200 rounded font-bold text-[10px]">
              당일 안전사고 및 재해 발생 사항이 없습니다. (무재해 유지)
            </div>
          )}
        </div>

        {/* C. 도급/외주 공사 안전관리 */}
        <div className="avoid-break relative z-10">
          <h4 className="text-[11px] font-black text-slate-800 mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-3 bg-indigo-600 inline-block rounded-xs"></span>
              <span>다. 도급 및 외주공사 안전관리 현황</span>
            </span>
            <span className="text-[9.5px] font-bold text-slate-500">
              {log.hasContractWork ? `작업 진행 (${log.contractWorkRecords?.length || 0}건)` : "외주 공사 없음"}
            </span>
          </h4>

          {log.hasContractWork && log.contractWorkRecords && log.contractWorkRecords.length > 0 ? (
            <table className="w-full border-collapse border border-slate-300 text-left text-[10px]">
              <thead>
                <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300 text-center">
                  <th className="p-1.5 border-r border-slate-200 w-[18%]">수급 업체명</th>
                  <th className="p-1.5 border-r border-slate-200 w-[22%]">공사 기간</th>
                  <th className="p-1.5 border-r border-slate-200 w-[28%] text-left">작업 내용</th>
                  <th className="p-1.5 text-left">위험요인 및 안전대책</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-bold text-slate-800">
                {log.contractWorkRecords.map((c, cIdx) => (
                  <tr key={c.id || cIdx}>
                    <td className="p-1.5 border-r border-slate-200 font-black text-center">{c.contractorName}</td>
                    <td className="p-1.5 border-r border-slate-200 font-mono text-center text-[9px]">
                      {c.startDate} ~ {c.endDate}
                    </td>
                    <td className="p-1.5 border-r border-slate-200 text-slate-900">{c.workDescription}</td>
                    <td className="p-1.5 text-slate-800 font-medium">{c.hazardsAndControls}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-2 text-center text-slate-500 bg-slate-50 border border-slate-200 rounded font-bold text-[10px]">
              당일 도급 및 외주공사 작업 내역이 없습니다.
            </div>
          )}
        </div>

        {/* D. 유해·위험요인 발굴 및 개선조치 현황 */}
        <div className="avoid-break relative z-10">
          <h4 className="text-[11px] font-black text-slate-800 mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1">
              <span className="w-1.5 h-3 bg-amber-600 inline-block rounded-xs"></span>
              <span>라. 유해·위험요인 발굴 및 개선조치 현황</span>
            </span>
            <span className="text-[9.5px] font-bold text-slate-500">
              {log.hasHazardAction ? `발굴 내역 (${log.hazardActionRecords?.length || 0}건)` : "발굴 사항 없음"}
            </span>
          </h4>

          {log.hasHazardAction && log.hazardActionRecords && log.hazardActionRecords.length > 0 ? (
            <table className="w-full border-collapse border border-slate-300 text-left text-[10px]">
              <thead>
                <tr className="bg-amber-50 font-black text-amber-900 border-b border-slate-300 text-center">
                  <th className="p-1.5 border-r border-slate-200 w-[24%] text-left">발견 위치 및 위험요인</th>
                  <th className="p-1.5 border-r border-slate-200 w-[30%] text-left">개선 조치 내용</th>
                  <th className="p-1.5 border-r border-slate-200 w-[14%]">조치 기한</th>
                  <th className="p-1.5 border-r border-slate-200 w-[14%]">조치 상태</th>
                  <th className="p-1.5 text-left">비고</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-bold text-slate-800">
                {log.hazardActionRecords.map((h, hIdx) => (
                  <tr key={h.id || hIdx}>
                    <td className="p-1.5 border-r border-slate-200 text-slate-900">
                      <div className="font-black text-amber-950">[{h.location || "현장"}]</div>
                      <div className="font-medium text-slate-800">{h.hazardDescription}</div>
                    </td>
                    <td className="p-1.5 border-r border-slate-200 text-slate-900 font-medium">{h.correctiveAction}</td>
                    <td className="p-1.5 border-r border-slate-200 font-mono text-center">{h.dueDate || "-"}</td>
                    <td className="p-1.5 border-r border-slate-200 text-center">
                      {h.status === "completed" ? (
                        <span className="text-emerald-800 bg-emerald-100 px-1.5 py-0.5 rounded border border-emerald-300 text-[9px] font-black">
                          ✅ 완료
                        </span>
                      ) : (
                        <span className="text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded border border-amber-300 text-[9px] font-black">
                          ⏳ 진행 중
                        </span>
                      )}
                    </td>
                    <td className="p-1.5 text-slate-600 font-medium">{h.remark || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-2 text-center text-slate-500 bg-slate-50 border border-slate-200 rounded font-bold text-[10px]">
              당일 유해·위험요인 지적 및 개선조치 발굴 내역이 없습니다.
            </div>
          )}
        </div>
      </div>

      {/* ================================================================= */}
      {/* 7. 디지털 검증 및 하단 안내 문구 */}
      {/* ================================================================= */}
      <div className="mt-6 avoid-break relative z-10 border-t border-slate-300 pt-3 text-center text-[9px] text-slate-500 font-bold space-y-1">
        <p className="flex items-center justify-center gap-1">
          <ShieldAlert className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <span>본 업무일지는 SAFETY GUARDIANS 계정 기반 작성 및 안전보건관리 규정에 따라 디지털 관리되는 정식 문서입니다.</span>
        </p>
        <p className="font-mono text-slate-400">
          [문서 무결성 SHA-256]: {contentHash} | 출력시스템: SAFETY GUARDIANS v2.0
        </p>
      </div>
    </div>
  );
}
