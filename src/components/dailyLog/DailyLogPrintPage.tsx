import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { SafetyDailyLog } from "../../types";
import DailyLogPrintView from "./DailyLogPrintView";
import {
  getDailyLogPrintFilename,
  getDailyLogWatermarkInfo,
  formatKstDate,
} from "../../utils/dailyLogPrintUtils";
import { Printer, X, FileText, CheckCircle2, ShieldAlert, RotateCw } from "lucide-react";

interface DailyLogPrintPageProps {
  log: SafetyDailyLog;
  onClose: () => void;
}

export default function DailyLogPrintPage({ log, onClose }: DailyLogPrintPageProps) {
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [printedAt, setPrintedAt] = useState<string>("");

  const watermark = getDailyLogWatermarkInfo(log.status);

  useEffect(() => {
    // 출력 시각 세팅
    const nowStr = formatKstDate(new Date(), true);
    setPrintedAt(nowStr);

    // 문서 제목 변경 (PDF 인쇄 저장 시 파일명으로 자동 추천)
    const originalTitle = document.title;
    const recommendFilename = getDailyLogPrintFilename(log);
    document.title = recommendFilename;

    // Body 클래스 추가
    document.body.classList.add("print-modal-open");
    if (orientation === "landscape") {
      document.body.classList.add("print-landscape");
    } else {
      document.body.classList.remove("print-landscape");
    }

    return () => {
      document.title = originalTitle;
      document.body.classList.remove("print-modal-open");
      document.body.classList.remove("print-landscape");
    };
  }, [log, orientation]);

  // 브라우저 인쇄 다이얼로그 호출
  const handleTriggerPrint = () => {
    window.print();
  };

  const printRoot = document.getElementById("print-root");

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex flex-col overflow-hidden animate-in fade-in duration-200">
      {/* ================================================================= */}
      {/* 1. 상단 인쇄 컨트롤 헤더 (화면 출력 전용, 인쇄시 숨김 no-print) */}
      {/* ================================================================= */}
      <div className="bg-slate-900 border-b border-slate-800 text-white px-4 py-3 flex items-center justify-between shrink-0 shadow-lg no-print">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-black text-slate-100">
                업무일지 인쇄 / PDF 저장 미리보기
              </h2>
              <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded border ${watermark.bg}`}>
                {watermark.label}
              </span>
            </div>
            <p className="text-xs text-slate-400 font-medium">
              A4 서식 규격 | {log.siteName} ({log.workDate})
            </p>
          </div>
        </div>

        {/* 우측 인쇄 설정 및 제어 버튼 */}
        <div className="flex items-center gap-2">
          {/* 용지 방향 설정 */}
          <div className="bg-slate-800 p-1 rounded-xl flex text-xs font-bold border border-slate-700/60 mr-2">
            <button
              type="button"
              onClick={() => setOrientation("portrait")}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                orientation === "portrait"
                  ? "bg-blue-600 text-white font-black shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              세로 (Portrait)
            </button>
            <button
              type="button"
              onClick={() => setOrientation("landscape")}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                orientation === "landscape"
                  ? "bg-blue-600 text-white font-black shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              가로 (Landscape)
            </button>
          </div>

          {/* 인쇄 및 PDF 저장 실행 버튼 */}
          <button
            type="button"
            onClick={handleTriggerPrint}
            className="inline-flex items-center gap-2 px-5 py-2 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white rounded-xl text-xs font-black shadow-lg shadow-emerald-900/30 transition-all cursor-pointer active:scale-95"
          >
            <Printer className="w-4 h-4" />
            <span>인쇄 / PDF 저장</span>
          </button>

          {/* 닫기 버튼 */}
          <button
            type="button"
            onClick={onClose}
            className="p-2 hover:bg-slate-800 text-slate-400 hover:text-white rounded-xl transition-colors cursor-pointer ml-1"
            title="미리보기 창 닫기"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* 2. 화면용 문서 미리보기 뷰어 (no-print) */}
      {/* ================================================================= */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-8 bg-slate-950/60 flex justify-center no-print">
        <div className="w-full max-w-[210mm] bg-white rounded-2xl shadow-2xl overflow-hidden my-auto border border-slate-200/80">
          <DailyLogPrintView log={log} printedAt={printedAt} />
        </div>
      </div>

      {/* ================================================================= */}
      {/* 3. 실제 인쇄 다이얼로그용 Portal (#print-root) */}
      {/* ================================================================= */}
      {printRoot &&
        createPortal(
          <div className="print-portal-wrapper">
            <DailyLogPrintView log={log} printedAt={printedAt} />
          </div>,
          printRoot
        )}
    </div>
  );
}
