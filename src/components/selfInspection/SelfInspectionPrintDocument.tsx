import { isPdfAttachment, pdfAttachmentName } from "../../utils/evidenceAttachments";
import React from "react";
import { SelfInspectionRecord, SelfInspectionAction } from "../../types";
import { 
  SelfInspectionReportType,
  calculatePrintSummary, 
  groupResponsesByCategory, 
  getWatermarkInfo, 
  formatKstDate, 
  formatContentHash 
} from "../../utils/selfInspectionPrintUtils";
import { CheckCircle2, AlertTriangle, MinusCircle } from "lucide-react";

export interface SelfInspectionPrintDocumentProps {
  record: SelfInspectionRecord;
  reportType: SelfInspectionReportType;
  actions?: SelfInspectionAction[];
  printedAt: string;
  onlyDeficientInFull?: boolean;
}

export default function SelfInspectionPrintDocument({
  record,
  reportType,
  actions = [],
  printedAt,
  onlyDeficientInFull = false,
}: SelfInspectionPrintDocumentProps) {
  const summary = calculatePrintSummary(record, actions);
  const responses = Array.isArray(record.responses) ? record.responses : [];
  const categoryGroups = groupResponsesByCategory(responses);
  const watermark = getWatermarkInfo(record.status);

  // 전자확인 & 결재 정보 추출
  const inspAppr = record.inspectorApproval;
  const gmAppr = record.generalManagerApproval;

  // 전자확인 정보
  const inspectorName = inspAppr?.signerName || record.inspectorName || "담당자";
  const inspectorPosition = inspAppr?.signerPosition || "점검자";
  const inspectorRole = inspAppr?.signerOrganizationRole || "점검 수행자";
  const inspectorAccountId = inspAppr?.signerAccountId || inspAppr?.signerUid || "inspector";
  const inspectorSignedAt = inspAppr?.signedAt ? formatKstDate(inspAppr.signedAt, true) : (record.createdAt ? formatKstDate(record.createdAt, true) : "-");
  const inspectorStatus = inspAppr?.status === "signed" || record.status !== "draft" ? "계정 기반 전자확인 완료" : "작성 중";

  // 전자결재 정보
  const managerName = gmAppr?.approverName || record.managerName || "-";
  const managerPosition = gmAppr?.approverPosition || "안전보건총괄책임자";
  const managerRole = gmAppr?.approverOrganizationRole || "최종 결재권자";
  const managerAccountId = gmAppr?.approverAccountId || gmAppr?.approverUid || "-";
  const managerApprovedAt = gmAppr?.approvedAt ? formatKstDate(gmAppr.approvedAt, true) : (record.confirmedAt ? formatKstDate(record.confirmedAt, true) : "-");
  const managerStatus = gmAppr?.status === "approved" || record.status === "confirmed" || record.status === "closed"
    ? "계정 기반 전자결재 완료" 
    : record.status === "submitted" ? "전자결재 대기 중" : record.status === "rejected" ? "반려/보완 지시" : "결재 미완료";

  const contentHash = formatContentHash(record.signedContentHash || inspAppr?.contentHash || gmAppr?.contentHash);

  // 미흡 문항들 추출
  const deficientResponses = responses.filter(r => r.selectedAnswer === "deficient");

  return (
    <main 
      id="self-inspection-print-document" 
      className="self-inspection-print-document w-full max-w-[190mm] mx-auto bg-white text-slate-900 font-sans p-6 text-[11px] leading-normal select-text relative box-border"
    >
      {/* 상태 워터마크 표시 (인쇄/PDF 저장 시 흐리게 배경에 각인) */}
      <div className="absolute top-10 right-10 pointer-events-none opacity-20 border-4 border-dashed rounded-3xl p-4 rotate-[-12deg] z-0 select-none no-print">
        <span className={`text-3xl font-black uppercase tracking-widest ${watermark.color}`}>
          {watermark.label}
        </span>
      </div>

      {/* ================================================================= */}
      {/* 1. 보고서 메인 헤더 */}
      {/* ================================================================= */}
      <div className="border-b-2 border-slate-900 pb-3 mb-5 flex items-end justify-between relative z-10">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className={`text-[10px] font-black px-2 py-0.5 rounded-md border ${watermark.bg}`}>
              {watermark.label}
            </span>
            <span className="text-[10px] text-slate-500 font-mono font-bold">
              문서번호: {record.id}
            </span>
          </div>
          <h1 className="text-xl font-black tracking-tight text-slate-900 font-sans">
            {reportType === "deficiencies" 
              ? "사업장 자체점검 미흡사항 및 개선조치 현황" 
              : "사업장 자체점검 결과보고서"}
          </h1>
          <p className="text-xs text-slate-600 font-bold mt-1">
            점검표명: {record.templateTitle || "화재·폭발 예방 자체점검 체크리스트"}
          </p>
        </div>

        <div className="text-right text-[9.5px] text-slate-500 font-bold space-y-0.5 shrink-0">
          <div>출력일시: <span className="font-mono text-slate-800">{printedAt}</span></div>
          <div>소속사업장: <span className="text-slate-800 font-black">{record.siteName}</span></div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* 2. 상단 기본정보 표 */}
      {/* ================================================================= */}
      <div className="mb-5 space-y-1.5 avoid-break relative z-10">
        <h3 className="text-[11.5px] font-black text-slate-800 flex items-center gap-1.5">
          <span className="w-1.5 h-3.5 bg-indigo-600 inline-block rounded-xs"></span>
          <span>1. 점검 기본정보</span>
        </h3>
        
        <table className="w-full border-collapse border border-slate-300 text-left text-[10.5px]">
          <tbody>
            <tr className="border-b border-slate-200">
              <th className="bg-slate-100 p-2 font-black text-slate-700 w-[15%] border-r border-slate-200">사업장명</th>
              <td className="p-2 font-bold text-slate-900 w-[35%] border-r border-slate-200">{record.siteName}</td>
              <th className="bg-slate-100 p-2 font-black text-slate-700 w-[15%] border-r border-slate-200">사업장 ID</th>
              <td className="p-2 font-mono font-bold text-slate-800 w-[35%]">{record.siteId || "-"}</td>
            </tr>
            <tr className="border-b border-slate-200">
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검표명</th>
              <td className="p-2 font-black text-slate-900 border-r border-slate-200">{record.templateTitle}</td>
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검표 버전</th>
              <td className="p-2 font-bold text-slate-800">
                {record.templateVersionId ? record.templateVersionId : `v${record.version || 1}`}
              </td>
            </tr>
            <tr className="border-b border-slate-200">
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검 유형</th>
              <td className="p-2 font-bold text-slate-800 border-r border-slate-200">
                {record.assignmentId ? "정기 배포점검" : "자율 수시점검"}
              </td>
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검일</th>
              <td className="p-2 font-mono font-bold text-slate-900">{formatKstDate(record.inspectionDate)}</td>
            </tr>
            <tr className="border-b border-slate-200">
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검 장소</th>
              <td className="p-2 font-bold text-slate-800 border-r border-slate-200">
                {record.inspectionLocation || record.siteName || "사업장 전 구역"}
              </td>
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검 목적</th>
              <td className="p-2 font-medium text-slate-700">현장 위험요인 발굴 및 안전보건 준수 상태 점검</td>
            </tr>
            <tr>
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">점검 수행자</th>
              <td className="p-2 font-bold text-slate-800 border-r border-slate-200">
                {inspectorName} ({inspectorPosition})
              </td>
              <th className="bg-slate-100 p-2 font-black text-slate-700 border-r border-slate-200">총괄책임자</th>
              <td className="p-2 font-bold text-slate-800">
                {managerName !== "-" ? `${managerName} (${managerPosition})` : "미지정"}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ================================================================= */}
      {/* 3. 종합결과 요약표 */}
      {/* ================================================================= */}
      <div className="mb-5 space-y-1.5 avoid-break relative z-10">
        <h3 className="text-[11.5px] font-black text-slate-800 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-3.5 bg-indigo-600 inline-block rounded-xs"></span>
            <span>2. 점검결과 종합 요약</span>
          </span>
          <span className="text-[10px] text-indigo-700 font-bold">
            종합점수: <strong className="text-xs font-black">{summary.overallScore}점</strong> | 문항 준수율: <strong className="text-xs font-black text-emerald-700">{summary.complianceRate}%</strong>
          </span>
        </h3>

        <table className="w-full border-collapse border border-slate-300 text-center text-[10px]">
          <thead>
            <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300">
              <th className="p-2 border-r border-slate-200">전체 문항</th>
              <th className="p-2 border-r border-slate-200">평가대상</th>
              <th className="p-2 border-r border-slate-200 text-emerald-700">양호 (정상)</th>
              <th className="p-2 border-r border-slate-200 text-rose-700">미흡 (부적합)</th>
              <th className="p-2 border-r border-slate-200 text-slate-500">비해당</th>
              <th className="p-2 border-r border-slate-200">미응답</th>
              <th className="p-2 border-r border-slate-200">문항 준수율</th>
              <th className="p-2 border-r border-slate-200">종합점수</th>
              <th className="p-2 border-r border-slate-200 text-rose-700">중대 미흡</th>
              <th className="p-2">개선 진행 / 완료</th>
            </tr>
          </thead>
          <tbody className="font-bold text-slate-800">
            <tr>
              <td className="p-2.5 border-r border-slate-200 font-mono">{summary.totalCount}건</td>
              <td className="p-2.5 border-r border-slate-200 font-mono">{summary.applicableCount}건</td>
              <td className="p-2.5 border-r border-slate-200 font-mono text-emerald-700 font-black bg-emerald-50/50">{summary.normalCount}건</td>
              <td className="p-2.5 border-r border-slate-200 font-mono text-rose-700 font-black bg-rose-50/50">{summary.deficientCount}건</td>
              <td className="p-2.5 border-r border-slate-200 font-mono text-slate-500">{summary.naCount}건</td>
              <td className="p-2.5 border-r border-slate-200 font-mono text-slate-400">{summary.unansweredCount}건</td>
              <td className="p-2.5 border-r border-slate-200 font-mono font-black text-emerald-700">{summary.complianceRate}%</td>
              <td className="p-2.5 border-r border-slate-200 font-mono font-black text-indigo-700">{summary.overallScore}점</td>
              <td className="p-2.5 border-r border-slate-200 font-mono font-black text-rose-700">{summary.criticalDeficiencyCount}건</td>
              <td className="p-2.5 font-mono text-slate-700">
                {summary.actionInProgressCount}건 / <strong className="text-emerald-700">{summary.actionCompletedCount}건</strong>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ================================================================= */}
      {/* 4. 세부 문항별 결과표 (전체 점검결과 보고서) */}
      {/* ================================================================= */}
      {(reportType === "full" || reportType === "both") && (
        <div className="mb-6 space-y-4 relative z-10">
          <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
            <h3 className="text-[11.5px] font-black text-slate-800 flex items-center gap-1.5">
              <span className="w-1.5 h-3.5 bg-indigo-600 inline-block rounded-xs"></span>
              <span>3. 세부 점검 분야 및 문항별 결과표 ({responses.length}문항)</span>
            </h3>
            {onlyDeficientInFull && (
              <span className="text-[10px] text-rose-600 font-bold bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                ※ 미흡 항목만 필터링하여 출력 중
              </span>
            )}
          </div>

          {categoryGroups.length === 0 ? (
            <div className="p-8 text-center text-slate-400 font-bold border border-dashed border-slate-300 rounded-xl">
              출력할 점검 문항 데이터가 존재하지 않습니다.
            </div>
          ) : (
            categoryGroups.map((catGroup, cIdx) => {
              const displayItems = onlyDeficientInFull 
                ? catGroup.items.filter(i => i.selectedAnswer === "deficient")
                : catGroup.items;

              if (onlyDeficientInFull && displayItems.length === 0) return null;

              return (
                <div key={cIdx} className="space-y-1.5 print-section avoid-break">
                  {/* 분야 구분 헤더 */}
                  <div className="bg-slate-800 text-white p-2 rounded-t-md flex items-center justify-between text-[11px] font-black">
                    <span>
                      {cIdx + 1}. {catGroup.categoryName}
                    </span>
                    <span className="text-[9.5px] font-normal text-slate-300">
                      총 {catGroup.totalCount}문항 (양호: {catGroup.normalCount} | 미흡: {catGroup.deficientCount} | 비해당: {catGroup.naCount}) • 준수율: {catGroup.complianceRate}%
                    </span>
                  </div>

                  <table className="w-full border-collapse border border-slate-300 text-left text-[10px]">
                    <thead>
                      <tr className="bg-slate-100 font-black text-slate-700 border-b border-slate-300 text-center">
                        <th className="p-1.5 border-r border-slate-200 w-[5%]">NO</th>
                        <th className="p-1.5 border-r border-slate-200 w-[15%]">점검 분야</th>
                        <th className="p-1.5 border-r border-slate-200 w-[42%] text-left">점검 문항 및 내용</th>
                        <th className="p-1.5 border-r border-slate-200 w-[12%]">평가결과</th>
                        <th className="p-1.5 w-[26%] text-left">점검의견 / 미흡내용 및 조치계획</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {displayItems.map((item) => {
                        const isNormal = item.selectedAnswer === "normal";
                        const isDeficient = item.selectedAnswer === "deficient";
                        const isNa = item.selectedAnswer === "na";

                        return (
                          <tr key={item.displayIndex} className={isDeficient ? "bg-rose-50/40" : ""}>
                            {/* 순번 */}
                            <td className="p-2 border-r border-slate-200 text-center font-mono font-bold text-slate-600">
                              {item.displayIndex}
                            </td>

                            {/* 점검 분야 */}
                            <td className="p-2 border-r border-slate-200 text-center font-bold text-slate-800">
                              {item.categoryName || catGroup.categoryName}
                            </td>

                            {/* 점검 문항 */}
                            <td className="p-2 border-r border-slate-200 font-bold text-slate-900 leading-snug">
                              {item.questionText}
                            </td>

                            {/* 평가결과 (흑백 인쇄 대응 명확 텍스트 + 테두리 + 아이콘) */}
                            <td className="p-2 border-r border-slate-200 text-center align-middle">
                              {isNormal && (
                                <span className="inline-flex items-center gap-1 font-black text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded border border-emerald-300 text-[10px]">
                                  <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                                  <span>양호</span>
                                </span>
                              )}
                              {isDeficient && (
                                <span className="inline-flex items-center gap-1 font-black text-rose-900 bg-rose-100 px-2 py-0.5 rounded border border-rose-400 text-[10px]">
                                  <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                                  <span>미흡</span>
                                </span>
                              )}
                              {isNa && (
                                <span className="inline-flex items-center gap-1 font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded border border-slate-300 text-[10px]">
                                  <MinusCircle className="w-3 h-3 text-slate-400 shrink-0" />
                                  <span>비해당</span>
                                </span>
                              )}
                              {!isNormal && !isDeficient && !isNa && (
                                <span className="font-bold text-slate-400">미응답</span>
                              )}
                            </td>

                            {/* 점검의견 / 미흡 및 조치계획 */}
                            <td className="p-2 text-slate-800 leading-relaxed">
                              {isNormal && (
                                <span className="text-slate-600 font-medium">{item.opinion || "특이사항 없음 (양호)"}</span>
                              )}
                              {isDeficient && (
                                <div className="space-y-1 font-bold text-[9.5px]">
                                  {item.deficientDescription && (
                                    <p className="text-rose-900">
                                      <strong className="text-rose-700">[미흡현상]:</strong> {item.deficientDescription}
                                    </p>
                                  )}
                                  {item.location && (
                                    <p className="text-slate-700">
                                      <strong className="text-slate-600">[발견위치]:</strong> {item.location}
                                    </p>
                                  )}
                                  {item.immediateAction && (
                                    <p className="text-slate-800">
                                      <strong className="text-slate-700">[즉시조치]:</strong> {item.immediateAction}
                                    </p>
                                  )}
                                  {item.correctiveActionPlan && (
                                    <p className="text-indigo-900">
                                      <strong className="text-indigo-700">[개선계획]:</strong> {item.correctiveActionPlan}
                                    </p>
                                  )}
                                  {item.dueDate && (
                                    <p className="text-slate-600 font-mono">
                                      [조치기한]: {item.dueDate}
                                    </p>
                                  )}
                                </div>
                              )}
                              {isNa && (
                                <span className="text-slate-500 font-medium">
                                  {item.naReason ? `비해당 사유: ${item.naReason}` : "해당 없음"}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* 5. 미흡사항 및 개선조치 보고서 전용 영역 */}
      {/* ================================================================= */}
      {(reportType === "deficiencies" || reportType === "both") && (
        <div className={`mb-6 space-y-3 relative z-10 ${reportType === "both" ? "pt-6 border-t-2 border-slate-900 page-break" : ""}`}>
          <h3 className="text-[11.5px] font-black text-slate-900 flex items-center justify-between border-b border-slate-200 pb-1.5">
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-3.5 bg-rose-600 inline-block rounded-xs"></span>
              <span>4. 미흡사항 및 개선조치 이행 현황 ({deficientResponses.length}건)</span>
            </span>
            <span className="text-[10px] text-slate-500 font-bold">
              지적 현황 및 대책 관리 보고
            </span>
          </h3>

          {deficientResponses.length === 0 ? (
            <div className="p-[15px] text-center bg-emerald-50/60 border border-emerald-200 rounded-xl my-4">
              <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto mb-1.5" />
              <h4 className="text-xs font-black text-emerald-900">본 점검에서는 미흡사항이 확인되지 않았습니다.</h4>
              <p className="text-[10.5px] text-emerald-700 font-bold mt-0.5">모든 점검 항목이 안전보건 기준을 준수하고 있습니다.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {deficientResponses.map((def, dIdx) => {
                const matchedAction = actions.find(a => a.questionText === def.questionText || a.questionId === def.questionId);

                return (
                  <div key={dIdx} className="border border-slate-300 rounded-lg p-3.5 space-y-2.5 bg-white avoid-break shadow-2xs">
                    {/* 상단 헤더 */}
                    <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                      <div className="flex items-center gap-2">
                        <span className="bg-rose-600 text-white text-[10px] font-black px-2 py-0.5 rounded-md font-mono">
                          미흡 #{dIdx + 1}
                        </span>
                        <span className="bg-slate-100 text-slate-700 text-[9.5px] font-black px-2 py-0.5 rounded-md">
                          {def.categoryName}
                        </span>
                        <span className="text-[9.5px] font-bold text-rose-700">
                          위험도: <strong className="uppercase">{def.riskLevel || "medium"}</strong>
                        </span>
                      </div>

                      <div className="text-[10px] font-bold text-slate-600">
                        조치기한: <span className="font-mono text-slate-900 font-black">{def.dueDate || matchedAction?.dueDate || "미지정"}</span>
                      </div>
                    </div>

                    {/* 문항 내용 */}
                    <div>
                      <span className="text-[9.5px] font-black text-slate-500 block">점검 문항</span>
                      <p className="text-xs font-black text-slate-900 mt-0.5 leading-snug">{def.questionText}</p>
                    </div>

                    {/* 미흡 및 조치 내역 상세 표 */}
                    <table className="w-full border-collapse border border-slate-200 text-left text-[10px]">
                      <tbody>
                        <tr className="border-b border-slate-200">
                          <th className="bg-slate-50 p-2 font-black text-slate-700 w-[18%] border-r border-slate-200">미흡 현상 설명</th>
                          <td className="p-2 font-bold text-rose-950 w-[32%] border-r border-slate-200">{def.deficientDescription || "미기재"}</td>
                          <th className="bg-slate-50 p-2 font-black text-slate-700 w-[18%] border-r border-slate-200">발생 위치</th>
                          <td className="p-2 font-bold text-slate-800 w-[32%]">{def.location || "사업장 내"}</td>
                        </tr>
                        <tr className="border-b border-slate-200">
                          <th className="bg-slate-50 p-2 font-black text-slate-700 border-r border-slate-200">즉시 조치사항</th>
                          <td className="p-2 font-bold text-slate-800 border-r border-slate-200">{def.immediateAction || "없음"}</td>
                          <th className="bg-slate-50 p-2 font-black text-indigo-900 border-r border-slate-200">근본 대책 및 개선계획</th>
                          <td className="p-2 font-bold text-indigo-950">{def.correctiveActionPlan || matchedAction?.completionDescription || "개선 계획 수립 중"}</td>
                        </tr>
                        <tr>
                          <th className="bg-slate-50 p-2 font-black text-slate-700 border-r border-slate-200">개선 담당자</th>
                          <td className="p-2 font-bold text-slate-800 border-r border-slate-200">
                            {def.actionOwnerName || matchedAction?.actionOwnerName || record.inspectorName || "안전담당자"}
                          </td>
                          <th className="bg-slate-50 p-2 font-black text-slate-700 border-r border-slate-200">조치 상태</th>
                          <td className="p-2 font-black text-slate-800">
                            {matchedAction?.status === "completed" ? "✅ 완료됨" : matchedAction?.status === "inProgress" ? "⏳ 조치 진행 중" : "🚨 조치 요청"}
                          </td>
                        </tr>
                      </tbody>
                    </table>

                    {/* 사진 증빙 정보 (기존 사진 URL이 존재하는 경우 출력) */}
                    {def.photos && def.photos.length > 0 && (
                      <div className="pt-2 border-t border-slate-100">
                        <span className="text-[9.5px] font-black text-slate-600 block mb-1">
                          현장 미흡 사진 증빙 ({def.photos.length}장)
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {def.photos.map((photo, pIdx) => (
                            <div key={pIdx} className="border border-slate-300 rounded p-1 bg-slate-50">
                              {isPdfAttachment(photo) ? <p className="text-xs font-bold">PDF 첨부: {pdfAttachmentName(photo)}</p> : <img
                                src={photo.downloadUrl}
                                alt="미흡 현장 사진"
                                referrerPolicy="no-referrer"
                                className="h-24 w-auto max-w-[180px] object-cover rounded border border-slate-200"
                                onError={(e) => {
                                  (e.target as HTMLElement).style.display = 'none';
                                  const parent = (e.target as HTMLElement).parentElement;
                                  if (parent) {
                                    parent.innerHTML = '<div class="p-2 text-[9px] text-slate-400 font-bold flex items-center gap-1"><span class="w-3 h-3 text-slate-400 inline-block">⚠️</span>이미지를 불러올 수 없음</div>';
                                  }
                                }}
                              />}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* 6. 계정 기반 전자확인 · 전자결재 서명란 */}
      {/* ================================================================= */}
      <div className="mt-8 mb-4 avoid-break relative z-10 border-t-2 border-slate-900 pt-4">
        <h3 className="text-[11.5px] font-black text-slate-900 mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-3.5 bg-indigo-600 inline-block rounded-xs"></span>
            <span>5. 전자확인 및 전자결재 (계정 승인 규격)</span>
          </span>
          <span className="text-[9.5px] font-mono text-slate-500 font-bold">
            보안 해시: {contentHash}
          </span>
        </h3>

        <table className="w-full border-collapse border border-slate-400 text-center text-[10px]">
          <thead>
            <tr className="bg-slate-100 font-black text-slate-800 border-b border-slate-400">
              <th className="p-2 border-r border-slate-300 w-[16%]">구분</th>
              <th className="p-2 border-r border-slate-300 w-[42%]">1단계 점검 수행자</th>
              <th className="p-2 w-[42%]">2단계 안전보건총괄책임자</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-300 font-bold text-slate-900">
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">성명</th>
              <td className="p-2 border-r border-slate-300 font-black text-slate-900">{inspectorName}</td>
              <td className="p-2 font-black text-slate-900">{managerName}</td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">직책 / 역할</th>
              <td className="p-2 border-r border-slate-300 text-slate-800">{inspectorPosition} ({inspectorRole})</td>
              <td className="p-2 text-slate-800">{managerPosition} ({managerRole})</td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">로그인 계정 ID</th>
              <td className="p-2 border-r border-slate-300 font-mono text-slate-700">{inspectorAccountId}</td>
              <td className="p-2 font-mono text-slate-700">{managerAccountId}</td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">소속 사업장</th>
              <td className="p-2 border-r border-slate-300 text-slate-800">{record.siteName}</td>
              <td className="p-2 text-slate-800">{record.siteName}</td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">처리일시</th>
              <td className="p-2 border-r border-slate-300 font-mono text-slate-800">{inspectorSignedAt}</td>
              <td className="p-2 font-mono text-slate-800">{managerApprovedAt}</td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">처리상태</th>
              <td className="p-2 border-r border-slate-300 align-middle">
                {inspAppr?.confirmationType === "legacy_image" && inspAppr?.signatureImageUrl ? (
                  <div className="space-y-1">
                    <img src={inspAppr.signatureImageUrl} alt="기존 서명" className="h-8 mx-auto object-contain signature-image" />
                    <span className="text-[8.5px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded border border-amber-300 font-black">
                      기존 이미지 서명
                    </span>
                  </div>
                ) : (
                  <span className="inline-block bg-emerald-100 text-emerald-900 font-black px-2 py-0.5 rounded border border-emerald-300 text-[9.5px]">
                    {inspectorStatus}
                  </span>
                )}
              </td>
              <td className="p-2 align-middle">
                {gmAppr?.confirmationType === "legacy_image" && gmAppr?.signatureImageUrl ? (
                  <div className="space-y-1">
                    <img src={gmAppr.signatureImageUrl} alt="기존 서명" className="h-8 mx-auto object-contain signature-image" />
                    <span className="text-[8.5px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded border border-amber-300 font-black">
                      기존 이미지 서명
                    </span>
                  </div>
                ) : (
                  <span className={`inline-block font-black px-2 py-0.5 rounded border text-[9.5px] ${
                    managerStatus.includes("완료") 
                      ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                      : "bg-slate-100 text-slate-700 border-slate-300"
                  }`}>
                    {managerStatus}
                  </span>
                )}
              </td>
            </tr>
            <tr>
              <th className="bg-slate-50 p-2 border-r border-slate-300 font-black text-slate-700">내용 해시 (SHA-256)</th>
              <td className="p-2 border-r border-slate-300 font-mono text-[9.5px] text-slate-600">{contentHash}</td>
              <td className="p-2 font-mono text-[9.5px] text-slate-600">{contentHash}</td>
            </tr>
          </tbody>
        </table>

        <div className="mt-2 text-center text-[9.5px] text-slate-500 font-bold bg-slate-50 p-2 rounded border border-slate-200">
          본 문서는 로그인 계정, 처리시각 및 SHA-256 내용 해시를 기반으로 전자확인된 문서입니다.
        </div>
      </div>
    </main>
  );
}
