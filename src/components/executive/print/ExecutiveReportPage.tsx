import React from 'react';

interface ExecutiveReportPageProps {
  /** 현재 페이지 번호 (1-indexed) */
  pageNumber: number;
  /** 전체 페이지 수 */
  totalPages: number;
  /** 조회 및 보고 대상 분기 (예: '2026년 3분기') */
  quarter: string;
  /** 출력 일시 스트링 */
  printDateTime: string;
  /** 페이지 내부 콘텐츠 */
  children: React.ReactNode;
}

/**
 * 경영진 보고서 개별 A4 가로 규격(297mm x 210mm) 페이지 래퍼 컴포넌트입니다.
 * 모든 페이지 상단에는 표준 헤더, 하단에는 표준 푸터와 페이지 번호가 고정 탑재됩니다.
 */
export const ExecutiveReportPage: React.FC<ExecutiveReportPageProps> = ({
  pageNumber,
  totalPages,
  quarter,
  printDateTime,
  children
}) => {
  return (
    <div className="executive-report-page w-[297mm] h-[210mm] min-h-[210mm] max-h-[210mm] bg-white text-slate-900 p-[10mm_12mm_12mm_12mm] box-border relative flex flex-col justify-between overflow-hidden break-after-page print:break-after-page select-none">
      {/* 1. 상단 공통 헤더 */}
      <div className="border-b-2 border-slate-900 pb-2 flex items-center justify-between shrink-0 mb-3">
        <div className="flex items-center gap-2">
          <span className="font-black text-xs tracking-wider text-slate-900 bg-slate-100 border border-slate-300 px-2 py-0.5 rounded">
            SAFETY GUARDIANS
          </span>
          <span className="text-[11px] font-bold text-slate-500">
            C-Level Executive Safety Briefing
          </span>
        </div>

        <h2 className="text-sm font-black text-slate-900 tracking-tight">
          전국 사업장 안전보건 경영진 보고서
        </h2>

        <div className="text-[11px] font-bold text-slate-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded">
          {quarter}
        </div>
      </div>

      {/* 2. 페이지 본문 가변 영억 (210mm 내 상한 고정) */}
      <div className="flex-1 flex flex-col justify-between overflow-hidden py-1 space-y-3">
        {children}
      </div>

      {/* 3. 하단 공통 푸터 */}
      <div className="border-t border-slate-300 pt-2 flex items-center justify-between text-[9.5pt] text-slate-600 shrink-0 mt-3 font-medium">
        <div className="font-bold text-slate-700 flex items-center gap-1.5">
          <span>SAFETY GUARDIANS</span>
          <span className="text-slate-300">•</span>
          <span className="text-slate-500 text-[9pt]">안전보건 점검 자동화 시스템</span>
        </div>

        <div className="text-[9pt] text-slate-500">
          출력일시: {printDateTime}
        </div>

        <div className="font-black text-slate-900 bg-slate-100 px-2 py-0.5 rounded text-[9pt]">
          {pageNumber} / {totalPages}
        </div>
      </div>
    </div>
  );
};
