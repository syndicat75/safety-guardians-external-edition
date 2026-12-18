/**
 * @file PrintDocumentFooter.tsx
 * @description 재해사고 조사대장 및 각종 종합보고서 인쇄/PDF 저장 시 지면 하단에 고정 표시되는
 *              표준 규격문서 정보(문서번호, 회사명(관리자 설정), 용지규격)를 출력하는 공통 컴포넌트입니다.
 *              이 컴포넌트는 오직 인쇄 모드(@media print)에서만 활성화되도록 제어됩니다.
 */

import React from 'react';
import { logFunctionCall } from '../utils/logger';

export interface PrintDocumentFooterProps {
  documentNumber: string;
  companyName: string;
  paperSize: string;
}

/**
 * 인쇄 및 PDF 출력 시 각 페이지의 맨 하단 여백 내에 완벽하게 정렬되어 출력되는 공통 푸터 컴포넌트입니다.
 * @function PrintDocumentFooter
 * @param {PrintDocumentFooterProps} props - 컴포넌트 입력 프로퍼티
 * @returns {React.ReactElement} 인쇄 전용 푸터 엘리먼트
 */
export function PrintDocumentFooter({
  documentNumber,
  companyName,
  paperSize
}: PrintDocumentFooterProps): React.ReactElement {
  logFunctionCall('PrintDocumentFooter.render', { documentNumber, companyName, paperSize });

  return (
    <div id="print-document-footer-element" className="print-document-footer no-print-inside">
      <span className="print-footer-left">
        {documentNumber}
      </span>

      <span className="print-footer-center">
        {companyName}
      </span>

      <span className="print-footer-right">
        {paperSize}
      </span>
    </div>
  );
}
