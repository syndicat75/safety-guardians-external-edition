/**
 * @file BudgetPrintHeader.tsx
 * @description 예산계획 및 예산실적 인쇄/PDF 출력용 공통 헤더 컴포넌트입니다.
 *              회사 로고, 문서 제목, 사업장명, 권역, 대상연도, 단위, 출력일시, 데이터 상태 등을 표시합니다.
 */

import { getCompanyName } from '../../../config/companyBranding';
import React from 'react';
import { Shield } from 'lucide-react';

interface BudgetPrintHeaderProps {
  docType: 'plan' | 'actual';
  selectedYear: string;
  workplaceName: string;
  region?: string;
  unit?: string;
  dataStatus: '저장 완료' | '임시 화면값 기준 출력' | string;
  updatedAt?: string;
  authorName?: string;
  printTimestamp: string;
}

export const BudgetPrintHeader: React.FC<BudgetPrintHeaderProps> = ({
  docType,
  selectedYear,
  workplaceName,
  region,
  unit = '단위: 천원',
  dataStatus,
  updatedAt,
  authorName,
  printTimestamp,
}) => {
  const docTitle =
    docType === 'plan'
      ? `${selectedYear}년 안전보건 예산계획`
      : `${selectedYear}년 안전보건 예산계획 대비 집행실적`;

  return (
    <div
      className="w-full mb-4 pb-3"
      style={{
        borderBottom: '2px solid #0f172a',
        backgroundColor: '#ffffff',
        color: '#0f172a',
      }}
    >
      {/* 상단: 브랜딩 및 문서 제목 */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div
            className="p-1.5 rounded-lg flex items-center justify-center"
            style={{ backgroundColor: '#1e1b4b', color: '#ffffff' }}
          >
            <Shield className="w-5 h-5" style={{ color: '#ffffff' }} />
          </div>
          <div>
            <span
              className="text-xs font-black tracking-wider block uppercase"
              style={{ color: '#1e293b' }}
            >
              {getCompanyName('')} SAFETY GUARDIANS
            </span>
            <span className="text-[10px] font-bold" style={{ color: '#64748b' }}>
              안전보건 통합관리시스템
            </span>
          </div>
        </div>

        <div className="text-right">
          <h1 className="text-xl font-black tracking-tight" style={{ color: '#0f172a' }}>
            {docTitle}
          </h1>
        </div>
      </div>

      {/* 메타 정보 요약 표 */}
      <table
        className="w-full text-xs border-collapse text-left"
        style={{
          borderColor: '#cbd5e1',
          borderStyle: 'solid',
          borderWidth: '1px',
          backgroundColor: '#ffffff',
        }}
      >
        <tbody>
          <tr style={{ backgroundColor: '#f8fafc' }}>
            <th
              className="px-2.5 py-1.5 font-bold text-center w-20"
              style={{
                border: '1px solid #cbd5e1',
                backgroundColor: '#f1f5f9',
                color: '#334155',
              }}
            >
              사업장명
            </th>
            <td
              className="px-2.5 py-1.5 font-black"
              style={{ border: '1px solid #cbd5e1', color: '#0f172a' }}
            >
              {workplaceName} {region ? `(${region})` : ''}
            </td>

            <th
              className="px-2.5 py-1.5 font-bold text-center w-20"
              style={{
                border: '1px solid #cbd5e1',
                backgroundColor: '#f1f5f9',
                color: '#334155',
              }}
            >
              대상연도
            </th>
            <td
              className="px-2.5 py-1.5 font-black w-28 text-center"
              style={{ border: '1px solid #cbd5e1', color: '#0f172a' }}
            >
              {selectedYear}년
            </td>

            <th
              className="px-2.5 py-1.5 font-bold text-center w-20"
              style={{
                border: '1px solid #cbd5e1',
                backgroundColor: '#f1f5f9',
                color: '#334155',
              }}
            >
              금액단위
            </th>
            <td
              className="px-2.5 py-1.5 font-black w-28 text-center"
              style={{ border: '1px solid #cbd5e1', color: '#3730a3' }}
            >
              {unit}
            </td>
          </tr>
          <tr>
            <th
              className="px-2.5 py-1.5 font-bold text-center"
              style={{
                border: '1px solid #cbd5e1',
                backgroundColor: '#f1f5f9',
                color: '#334155',
              }}
            >
              데이터상태
            </th>
            <td
              className="px-2.5 py-1.5 font-bold"
              style={{ border: '1px solid #cbd5e1' }}
            >
              <span
                style={{
                  color: dataStatus.includes('임시') ? '#b45309' : '#047857',
                  fontWeight: 900,
                }}
              >
                ● {dataStatus}
              </span>
            </td>

            <th
              className="px-2.5 py-1.5 font-bold text-center"
              style={{
                border: '1px solid #cbd5e1',
                backgroundColor: '#f1f5f9',
                color: '#334155',
              }}
            >
              출력일시
            </th>
            <td
              className="px-2.5 py-1.5 font-semibold text-center"
              style={{ border: '1px solid #cbd5e1', color: '#334155' }}
              colSpan={3}
            >
              {printTimestamp}
              {updatedAt && (
                <span
                  className="text-[11px] ml-3"
                  style={{ color: '#64748b' }}
                >
                  (최종 수정: {updatedAt.split('T')[0]})
                </span>
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};

export default BudgetPrintHeader;
