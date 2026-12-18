/**
 * @file BudgetPrintFooter.tsx
 * @description 예산계획 및 예산실적 인쇄/PDF 출력용 하단 공통 푸터 컴포넌트입니다.
 */

import { getCompanyName } from '../../../config/companyBranding';
import React from 'react';

interface BudgetPrintFooterProps {
  workplaceName: string;
  selectedYear: string;
  docType: 'plan' | 'actual';
  printTimestamp: string;
}

export const BudgetPrintFooter: React.FC<BudgetPrintFooterProps> = ({
  workplaceName,
  selectedYear,
  docType,
  printTimestamp,
}) => {
  const docTitle = docType === 'plan' ? '예산계획' : '예산실적';

  return (
    <div
      className="w-full mt-6 pt-3 flex items-center justify-between text-[11px] font-semibold print-footer-sticky"
      style={{
        borderTop: '1px solid #cbd5e1',
        color: '#475569',
        backgroundColor: '#ffffff',
      }}
    >
      <div>
        <span>SAFETY GUARDIANS · {getCompanyName()} 안전보건통합시스템</span>
      </div>
      <div>
        <span>
          {workplaceName} · {selectedYear}년 {docTitle}
        </span>
      </div>
      <div>
        <span>출력일시: {printTimestamp}</span>
      </div>
    </div>
  );
};

export default BudgetPrintFooter;
