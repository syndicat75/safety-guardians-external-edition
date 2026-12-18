import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { SelfInspectionRecord, SelfInspectionAction } from "../../types";
import { 
  SelfInspectionReportType, 
  SelfInspectionPrintOrientation, 
  getRecommendedPrintFilename, 
  formatKstDate 
} from "../../utils/selfInspectionPrintUtils";
import SelfInspectionPrintDocument from "./SelfInspectionPrintDocument";
import { Printer, X, FileText, AlertTriangle, Layers, Info, CheckCircle2 } from "lucide-react";

export interface SelfInspectionPrintPageProps {
  record: SelfInspectionRecord | null;
  actions?: SelfInspectionAction[];
  initialReportType?: SelfInspectionReportType;
  autoPrint?: boolean;
  onClose: () => void;
  isLoading?: boolean;
  errorMessage?: string | null;
}

export default function SelfInspectionPrintPage({
  record,
  actions = [],
  initialReportType = "full",
  autoPrint = false,
  onClose,
  isLoading = false,
  errorMessage = null,
}: SelfInspectionPrintPageProps) {
  const [reportType, setReportType] = useState<SelfInspectionReportType>(initialReportType);
  const [orientation, setOrientation] = useState<SelfInspectionPrintOrientation>("portrait");
  const [onlyDeficientInFull, setOnlyDeficientInFull] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  // 출력일시 (한국시간 기준)
  const [printedAt, setPrintedAt] = useState<string>("");

  useEffect(() => {
    setPrintedAt(formatKstDate(new Date(), true));
  }, []);

  // 데이터 정상화 및 검증
  const responses = record && Array.isArray(record.responses) ? record.responses : [];
  const hasResponses = responses.length > 0;

  // 인쇄 실행 핸들러 (DOM 및 렌더링 완료 보장)
  const handleTriggerPrint = async () => {
    if (!record || !hasResponses) {
      setPrintError("출력할 점검 문항이 존재하지 않습니다.");
      return;
    }

    setPrintError(null);
    setIsPrinting(true);

    try {
      // 1. 인쇄 문서 DOM 존재 여부 검증
      const printRoot = document.getElementById("self-inspection-print-document");
      if (!printRoot) {
        throw new Error("인쇄용 DOM 문서가 정상적으로 생성되지 않았습니다.");
      }

      // 2. 폰트 및 이미지 로딩 완료 대기
      await document.fonts.ready;

      // 이미지 로딩 대기 헬퍼
      const images = Array.from(printRoot.querySelectorAll("img"));
      if (images.length > 0) {
        await Promise.all(
          images.map((img) => {
            if (img.complete && img.naturalHeight !== 0) return Promise.resolve();
            return new Promise<void>((resolve) => {
              let done = false;
              const finish = () => {
                if (!done) {
                  done = true;
                  resolve();
                }
              };
              img.onload = finish;
              img.onerror = finish;
              setTimeout(finish, 1500); // 타임아웃 1.5초
            });
          })
        );
      }

      // 3. 브라우저 레이아웃 계산 완료 대기 (2 프레임)
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));

      // 4. 본문 텍스트 및 높이 검증 (빈 페이지 인쇄 원천 차단)
      const printableText = printRoot.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (printableText.length < 30) {
        throw new Error("인쇄할 본문 데이터가 비어 있습니다. 출력 자료를 다시 확인해 주세요.");
      }
      if (printRoot.scrollHeight <= 0) {
        throw new Error("인쇄 문서의 크기(Height)를 계산할 수 없습니다.");
      }

      // 콘솔 개발 검증 로그 (비인감/비개인식별 검증 지표)
      console.log("[SelfInspectionPrint] Verification metrics:", {
        recordId: record.id,
        responsesCount: responses.length,
        textLength: printableText.length,
        scrollHeight: printRoot.scrollHeight,
        reportType,
        orientation,
      });

      // 5. 문서 제목 및 인쇄 모드 바디 클래스 적용
      const originalTitle = document.title;
      const recommendedFileName = getRecommendedPrintFilename(record);
      document.title = recommendedFileName;

      document.body.classList.add("print-modal-open");
      document.body.classList.remove("print-portrait", "print-landscape");
      document.body.classList.add(`print-${orientation}`);

      // 6. 브라우저 표준 인쇄 대화상자 호출
      window.print();

      // 7. 인쇄 종료 후 상태 복원
      setTimeout(() => {
        document.title = originalTitle;
        document.body.classList.remove("print-modal-open", "print-portrait", "print-landscape");
        setIsPrinting(false);
      }, 500);

    } catch (err: any) {
      console.error("[SelfInspectionPrint] Print Trigger Failed:", err);
      setPrintError(err.message || "인쇄 처리 중 오류가 발생했습니다.");
      setIsPrinting(false);
      document.body.classList.remove("print-modal-open", "print-portrait", "print-landscape");
    }
  };

  // 자동 인쇄 옵션이 활성화된 경우 최초 진입 시 자동 실행
  useEffect(() => {
    if (autoPrint && record && hasResponses && !isLoading && !errorMessage) {
      const timer = setTimeout(() => {
        handleTriggerPrint();
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [autoPrint, record, isLoading, errorMessage]);

  // 키보드 ESC로 닫기
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // 포탈 타겟 고정
  const portalTarget = document.getElementById("print-root") || document.body;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex flex-col overflow-hidden">
      {/* ================================================================= */}
      {/* 화면 상단 인쇄 제어 툴바 (screen-only, 인쇄 시 숨김) */}
      {/* ================================================================= */}
      <header className="bg-slate-900 border-b border-slate-800 px-6 py-3 flex items-center justify-between text-white shrink-0 no-print z-20">
        <div className="flex items-center gap-3">
          <div className="bg-indigo-600 p-2 rounded-lg text-white shadow-sm">
            <Printer className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold tracking-tight text-white flex items-center gap-2">
              <span>자체점검 결과 인쇄 / PDF 저장 미리보기</span>
              {record && (
                <span className="text-[11px] font-mono bg-slate-800 text-slate-300 px-2 py-0.5 rounded border border-slate-700">
                  {record.siteName}
                </span>
              )}
            </h2>
            <p className="text-[11px] text-slate-400">
              보고서 유형 및 출력 설정을 선택하신 후 [인쇄 / PDF 저장] 버튼을 누르세요.
            </p>
          </div>
        </div>

        {/* 오른쪽 설정 및 액션 버튼들 */}
        <div className="flex items-center gap-3">
          {/* 1. 보고서 종류 선택 */}
          <div className="flex items-center bg-slate-800 p-1 rounded-lg border border-slate-700">
            <button
              onClick={() => setReportType("full")}
              className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${
                reportType === "full"
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>전체 보고서</span>
            </button>
            <button
              onClick={() => setReportType("deficiencies")}
              className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${
                reportType === "deficiencies"
                  ? "bg-rose-600 text-white shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>미흡사항 보고서</span>
            </button>
            <button
              onClick={() => setReportType("both")}
              className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${
                reportType === "both"
                  ? "bg-purple-600 text-white shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>전체 + 미흡사항</span>
            </button>
          </div>

          {/* 2. 용지 방향 선택 */}
          <div className="flex items-center bg-slate-800 p-1 rounded-lg border border-slate-700">
            <button
              onClick={() => setOrientation("portrait")}
              className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all ${
                orientation === "portrait"
                  ? "bg-slate-700 text-white shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              세로 (Portrait)
            </button>
            <button
              onClick={() => setOrientation("landscape")}
              className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all ${
                orientation === "landscape"
                  ? "bg-slate-700 text-white shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              가로 (Landscape)
            </button>
          </div>

          {/* 3. 인쇄 실행 버튼 */}
          <button
            onClick={handleTriggerPrint}
            disabled={!hasResponses || isLoading || isPrinting}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 text-white font-bold text-xs rounded-lg transition-all flex items-center gap-2 shadow-md cursor-pointer disabled:cursor-not-allowed"
          >
            <Printer className="w-4 h-4" />
            <span>{isPrinting ? "인쇄용 문서 준비 중..." : "인쇄 / PDF 저장"}</span>
          </button>

          {/* 닫기 버튼 */}
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-all cursor-pointer"
            title="미리보기 닫기 (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* 안내 및 서브 필터 옵션 바 */}
      <div className="bg-slate-800/90 border-b border-slate-700/80 px-6 py-2 flex items-center justify-between text-xs text-slate-300 shrink-0 no-print">
        <div className="flex items-center gap-2">
          <Info className="w-4 h-4 text-indigo-400 shrink-0" />
          <span>
            <strong>PDF 파일 저장 안내:</strong> 인쇄 창이 열리면 대상을 <strong className="text-emerald-400">'PDF로 저장'</strong>으로 선택하시고, [배경 그래픽] 옵션을 체크해 주세요.
          </span>
        </div>

        {reportType === "full" && (
          <label className="flex items-center gap-2 text-slate-300 font-bold cursor-pointer hover:text-white select-none">
            <input
              type="checkbox"
              checked={onlyDeficientInFull}
              onChange={(e) => setOnlyDeficientInFull(e.target.checked)}
              className="rounded text-indigo-600 focus:ring-indigo-500 bg-slate-700 border-slate-600 w-3.5 h-3.5"
            />
            <span>전체 보고서에서 미흡 문항만 보기</span>
          </label>
        )}
      </div>

      {/* 에러 경고 메시지 바 */}
      {printError && (
        <div className="bg-rose-900/90 text-rose-100 border-b border-rose-700 px-6 py-2 text-xs font-bold flex items-center gap-2 shrink-0 no-print">
          <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0" />
          <span>{printError}</span>
        </div>
      )}

      {/* ================================================================= */}
      {/* 화면상 중앙 인쇄 미리보기 스크롤 영역 (Screen-only Visual Preview) */}
      {/* ================================================================= */}
      <div className="flex-1 overflow-y-auto p-8 bg-slate-950 flex justify-center no-print">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center p-12 text-slate-400 space-y-3">
            <div className="w-8 h-8 border-3 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
            <p className="text-sm font-bold">출력할 자체점검 데이터를 준비하고 있습니다...</p>
          </div>
        ) : errorMessage ? (
          <div className="bg-rose-950/80 border border-rose-800 p-8 rounded-2xl max-w-md text-center space-y-3 text-rose-200">
            <AlertTriangle className="w-10 h-10 text-rose-500 mx-auto" />
            <h3 className="text-base font-bold">출력 오류 발생</h3>
            <p className="text-xs text-rose-300">{errorMessage}</p>
            <button
              onClick={onClose}
              className="px-4 py-2 bg-rose-800 hover:bg-rose-700 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              닫기
            </button>
          </div>
        ) : !record ? (
          <div className="bg-slate-900 border border-slate-800 p-8 rounded-2xl max-w-md text-center space-y-3 text-slate-300">
            <FileText className="w-10 h-10 text-slate-500 mx-auto" />
            <h3 className="text-base font-bold">점검 기록을 찾을 수 없습니다</h3>
            <p className="text-xs text-slate-400">선택하신 자체점검 기록의 데이터를 불러올 수 없습니다.</p>
            <button
              onClick={onClose}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              닫기
            </button>
          </div>
        ) : !hasResponses ? (
          <div className="bg-amber-950/80 border border-amber-800 p-8 rounded-2xl max-w-md text-center space-y-3 text-amber-200">
            <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
            <h3 className="text-base font-bold">출력할 점검 문항이 없습니다</h3>
            <p className="text-xs text-amber-300">본 자체점검 기록에는 저장된 문항 응답 데이터가 없습니다.</p>
            <button
              onClick={onClose}
              className="px-4 py-2 bg-amber-800 hover:bg-amber-700 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              닫기
            </button>
          </div>
        ) : (
          /* 화면용 종이 시뮬레이션 컨테이너 */
          <div className="shadow-2xl rounded-sm transition-all duration-200 my-auto">
            <SelfInspectionPrintDocument
              record={record}
              reportType={reportType}
              actions={actions}
              printedAt={printedAt}
              onlyDeficientInFull={onlyDeficientInFull}
            />
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* 2. 실제 브라우저 인쇄용 독립 DOM 포탈 (Portal to #print-root) */}
      {/* ================================================================= */}
      {record && hasResponses && createPortal(
        <SelfInspectionPrintDocument
          record={record}
          reportType={reportType}
          actions={actions}
          printedAt={printedAt}
          onlyDeficientInFull={onlyDeficientInFull}
        />,
        portalTarget
      )}
    </div>
  );
}
