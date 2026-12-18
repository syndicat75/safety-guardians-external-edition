import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, FileText } from 'lucide-react';
import { ExecutiveReportPage } from './ExecutiveReportPage';
import { ExecutiveReportCoverPage } from './ExecutiveReportCoverPage';
import { ExecutiveReportOverviewPage } from './ExecutiveReportOverviewPage';
import { ExecutiveReportRiskPage } from './ExecutiveReportRiskPage';
import { ExecutiveReportRepeatPage } from './ExecutiveReportRepeatPage';
import { ExecutiveReportAccidentPage } from './ExecutiveReportAccidentPage';
import { logFunctionCall, logEvent } from '../../../utils/logger';

interface ExecutiveReportPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  quarter: string;
  selectedRegion: string;
  selectedIndustry: string;
  metrics: any;
  inspections: any[];
  accidents: any[];
  aiSummary?: string;
}

/**
 * 경영진 안전보건 보고서 A4 가로 인쇄 및 PDF 저장 전용 모달 컴포넌트입니다.
 */
export const ExecutiveReportPrintModal: React.FC<ExecutiveReportPrintModalProps> = ({
  isOpen,
  onClose,
  quarter,
  selectedRegion,
  selectedIndustry,
  metrics,
  inspections,
  accidents,
  aiSummary
}) => {
  const [printDateTime, setPrintDateTime] = React.useState<string>('');

  useEffect(() => {
    if (isOpen) {
      logFunctionCall('ExecutiveReportPrintModal.open', { quarter, selectedRegion, selectedIndustry });
      logEvent('PRINT', `Opened Executive Report Print Preview for ${quarter}`);
      
      const now = new Date();
      const formatted = `${now.getFullYear()}. ${String(now.getMonth() + 1).padStart(2, '0')}. ${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      setPrintDateTime(formatted);

      document.body.classList.add('print-modal-open');
    }

    return () => {
      document.body.classList.remove('print-modal-open');
      document.body.classList.remove('print-executive-mode');
    };
  }, [isOpen, quarter, selectedRegion, selectedIndustry]);

  if (!isOpen) return null;

  const handlePrint = () => {
    logFunctionCall('ExecutiveReportPrintModal.handlePrint');
    
    const originalTitle = document.title;
    const cleanQuarter = quarter.replace(/\s+/g, '_');
    const cleanRegion = selectedRegion === '전체' ? '전국' : selectedRegion;
    document.title = `${cleanQuarter}_${cleanRegion}_안전보건_경영진보고서`;

    document.body.classList.add('print-executive-mode');

    // 차트 및 DOM 레이아웃 안정화 대기
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.print();
        
        // 인쇄 종료 후 타이틀 복원
        setTimeout(() => {
          document.title = originalTitle;
          document.body.classList.remove('print-executive-mode');
        }, 1000);
      });
    });
  };

  const totalPages = 5;

  const printableContent = (
    <div
      id="executive-report-print-root"
      className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex flex-col items-center justify-start overflow-y-auto p-4 sm:p-6 print:p-0 print:bg-white print:static print:inset-auto"
    >
      {/* 화면용 인쇄 컨트롤 툴바 (실제 종이 인쇄 시 print:hidden으로 완전 가려짐) */}
      <div className="w-full max-w-[297mm] bg-slate-900 text-white rounded-xl p-3.5 mb-4 flex items-center justify-between shrink-0 shadow-2xl border border-slate-800 print:hidden">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-indigo-600/30 rounded-lg text-indigo-400 border border-indigo-500/30">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-black text-sm tracking-tight text-white flex items-center gap-2">
              {quarter} 전국 사업장 안전보건 경영진 보고서 미리보기
              <span className="text-[10px] bg-indigo-500/30 text-indigo-300 font-bold px-2 py-0.5 rounded-full border border-indigo-400/30">
                총 {totalPages}페이지 • A4 가로
              </span>
            </h3>
            <p className="text-xs text-slate-400 font-medium mt-0.5">
              각 페이지가 210mm 규격에 명시적으로 배치되어 차트 cut-off 없이 완결된 경영진 보고서로 출력됩니다.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handlePrint}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-bold text-xs rounded-lg shadow-md flex items-center gap-1.5 transition"
          >
            <Printer className="w-4 h-4" />
            보고서 인쇄 (PDF 저장)
          </button>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white transition"
            title="닫기"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* A4 가로 인쇄 종이 5페이지 컨테이너 */}
      <div className="space-y-6 print:space-y-0 flex flex-col items-center">
        {/* Page 1 */}
        <ExecutiveReportPage
          pageNumber={1}
          totalPages={totalPages}
          quarter={quarter}
          printDateTime={printDateTime}
        >
          <ExecutiveReportCoverPage
            quarter={quarter}
            selectedRegion={selectedRegion}
            selectedIndustry={selectedIndustry}
            metrics={metrics}
            aiSummary={aiSummary}
            printDateTime={printDateTime}
          />
        </ExecutiveReportPage>

        {/* Page 2 */}
        <ExecutiveReportPage
          pageNumber={2}
          totalPages={totalPages}
          quarter={quarter}
          printDateTime={printDateTime}
        >
          <ExecutiveReportOverviewPage
            quarter={quarter}
            metrics={metrics}
            inspections={inspections}
          />
        </ExecutiveReportPage>

        {/* Page 3 */}
        <ExecutiveReportPage
          pageNumber={3}
          totalPages={totalPages}
          quarter={quarter}
          printDateTime={printDateTime}
        >
          <ExecutiveReportRiskPage
            quarter={quarter}
            metrics={metrics}
          />
        </ExecutiveReportPage>

        {/* Page 4 */}
        <ExecutiveReportPage
          pageNumber={4}
          totalPages={totalPages}
          quarter={quarter}
          printDateTime={printDateTime}
        >
          <ExecutiveReportRepeatPage
            quarter={quarter}
            metrics={metrics}
          />
        </ExecutiveReportPage>

        {/* Page 5 */}
        <ExecutiveReportPage
          pageNumber={5}
          totalPages={totalPages}
          quarter={quarter}
          printDateTime={printDateTime}
        >
          <ExecutiveReportAccidentPage
            quarter={quarter}
            metrics={metrics}
            accidents={accidents}
          />
        </ExecutiveReportPage>
      </div>
    </div>
  );

  return createPortal(printableContent, document.body);
};
