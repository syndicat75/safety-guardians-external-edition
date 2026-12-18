/**
 * @file AccidentTable.tsx
 * @description 재해사고 현황 목록 데이터를 테이블 격자 형식으로 렌더링해주는 프레젠테이셔널 컴포넌트입니다.
 *              다중 선택된 상해 부위 및 분류 필드를 요구사항 조건("우측 손가락 외 1개", "골절, 타박상" 등)에 맞추어
 *              가독성 있게 요약해 주며, 이름 및 생년월일의 마스킹 보안 마감, 처리 상태별 비주얼 뱃지를 포함합니다.
 */

import React from 'react';
import { AccidentRecord } from '../../types';
import { logFunctionCall } from '../../utils/logger';
import { 
  VICTIM_TYPE_LABELS, 
  INJURY_CLASSIFICATION_LABELS, 
  ACCIDENT_TYPE_LABELS, 
  STATUS_LABELS,
  SIDE_LABELS
} from './AccidentConfig';
import { Edit2, Trash2, Eye, FileText } from 'lucide-react';

interface AccidentTableProps {
  accidents: AccidentRecord[];
  onView: (record: AccidentRecord) => void;
  onEdit: (record: AccidentRecord) => void;
  onDelete: (id: string) => void;
  currentUserId: string;
  currentUserRole: string;
}

/**
 * 성명 마스킹 처리 (홍*동)
 * @function maskName
 * @param {string} name - 원본 성명
 * @returns {string} 마스킹된 성명
 */
export function maskName(name: string): string {
  logFunctionCall('AccidentTable.maskName', { nameLength: name?.length });
  if (!name) return '';
  if (name.length <= 2) {
    return name.charAt(0) + '*';
  }
  return name.charAt(0) + '*'.repeat(name.length - 2) + name.charAt(name.length - 1);
}

/**
 * 생년월일 마스킹 처리 (881020 -> 8810**)
 * @function maskBirthdate
 * @param {string} birthdate - 원본 생년월일 또는 날짜 문자열
 * @returns {string} 마스킹된 생년월일
 */
export function maskBirthdate(birthdate: string): string {
  logFunctionCall('AccidentTable.maskBirthdate', { birthdate });
  if (!birthdate) return '';
  // 만약 YYYY-MM-DD 형식이라면 앞자리 연도와 월만 보존
  const cleaned = birthdate.replace(/[^0-9]/g, '');
  if (cleaned.length >= 6) {
    // YYMMDD 형태
    const yy = cleaned.substring(2, 4);
    const mm = cleaned.substring(4, 6);
    return `${yy}년 ${mm}월 **일`;
  }
  return birthdate;
}

/**
 * 상해 부위 요약 문자열 출력 ("우측 손가락 외 1개" 등)
 * @function summarizeInjuryBodyParts
 * @param {any[]} parts - 상해 부위 리스트
 * @returns {string} 요약된 한글 텍스트
 */
export function summarizeInjuryBodyParts(parts: any[]): string {
  logFunctionCall('AccidentTable.summarizeInjuryBodyParts', { count: parts?.length });
  if (!parts || parts.length === 0) {
    return '미등록';
  }

  const first = parts[0];
  const partName = first.part || '기타';
  const sideName = first.side && first.side !== 'none' ? SIDE_LABELS[first.side] + ' ' : '';
  const detailSuffix = first.detail ? `(${first.detail})` : '';
  const firstSummary = `${sideName}${partName}${detailSuffix}`;

  if (parts.length === 1) {
    return firstSummary;
  }
  return `${firstSummary} 외 ${parts.length - 1}개`;
}

/**
 * 상해 분류 요약 문자열 출력 ("골절, 타박상(좌상)")
 * @function summarizeInjuryClassifications
 * @param {string[]} codes - 상해 분류 코드 리스트
 * @param {string} otherText - 기타 입력값
 * @returns {string} 요약된 한글 텍스트
 */
export function summarizeInjuryClassifications(codes: string[], otherText?: string): string {
  logFunctionCall('AccidentTable.summarizeInjuryClassifications', { count: codes?.length });
  if (!codes || codes.length === 0) {
    return '미등록';
  }

  const labels = codes.map(code => {
    if (code === 'other') {
      return otherText ? `기타(${otherText})` : '기타';
    }
    return INJURY_CLASSIFICATION_LABELS[code] || code;
  });

  return labels.join(', ');
}

/**
 * 재해사고 내역 격자 조회 테이블 컴포넌트
 * @function AccidentTable
 * @param {AccidentTableProps} props - 컴포넌트 props
 */
export const AccidentTable: React.FC<AccidentTableProps> = ({
  accidents,
  onView,
  onEdit,
  onDelete,
  currentUserId,
  currentUserRole
}) => {
  logFunctionCall('AccidentTable.render', { count: accidents.length });

  return (
    <div id="accident-records-grid" className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-3xs">
      <table className="w-full text-left border-collapse min-w-[1300px] text-xs">
        <thead>
          <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-bold uppercase tracking-wider">
            <th className="py-3 px-4 w-[100px]">발생일자</th>
            <th className="py-3 px-4 w-[130px]">사업장</th>
            <th className="py-3 px-4 w-[100px]">피해자 구분</th>
            <th className="py-3 px-4 w-[90px]">피해 성명</th>
            <th className="py-3 px-4 w-[120px]">부서 / 직위</th>
            <th className="py-3 px-4 w-[180px]">상해 부위</th>
            <th className="py-3 px-4 w-[180px]">상해 분류</th>
            <th className="py-3 px-4 w-[110px]">재해발생 형태</th>
            <th className="py-3 px-4 w-[100px] text-center">중대재해 여부</th>
            <th className="py-3 px-4 w-[110px]">휴업일수·사망</th>
            <th className="py-3 px-4 w-[130px]">재해발생 장소</th>
            <th className="py-3 px-4 w-[90px] text-center">처리 상태</th>
            <th className="py-3 px-4 w-[110px] text-center">작업</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-700">
          {accidents.map((acc) => {
            // 처리 상태 색상 테마 배정
            let statusBadge = 'bg-slate-50 text-slate-500 border border-slate-200';
            if (acc.status === 'draft') statusBadge = 'bg-slate-100 text-slate-600 border border-slate-200 font-semibold';
            else if (acc.status === 'registered') statusBadge = 'bg-indigo-50 text-indigo-700 border border-indigo-100 font-bold';
            else if (acc.status === 'under_review') statusBadge = 'bg-amber-50 text-amber-700 border border-amber-100 font-bold';
            else if (acc.status === 'closed') statusBadge = 'bg-emerald-50 text-emerald-700 border border-emerald-100 font-bold';

            // 중대재해 여부 마감
            const isSerious = acc.seriousAccidentStatus === 'yes';

            // 휴업 및 사망 한글 라벨
            let lostTimeLabel = '무장해';
            if (acc.absenceType === 'fatal') {
              lostTimeLabel = '사망 사고';
            } else if (acc.absenceType === 'lost_time_30_plus') {
              lostTimeLabel = acc.lostWorkDays ? `휴업재해(휴업 ${acc.lostWorkDays}일)` : '휴업재해(휴업 30일 이상)';
            } else if (acc.absenceType === 'lost_time') {
              lostTimeLabel = acc.lostWorkDays ? `휴업 ${acc.lostWorkDays}일` : '휴업 4일 이상';
            }

            return (
              <tr key={acc.id} className="hover:bg-slate-50/40 transition-colors">
                {/* 발생일자 */}
                <td className="py-3 px-4 font-mono font-bold text-slate-900">{acc.accidentDate}</td>
                
                {/* 사업장 */}
                <td className="py-3 px-4 font-bold text-slate-800 truncate max-w-[130px]">{acc.siteName}</td>
                
                {/* 피해자 구분 */}
                <td className="py-3 px-4">
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-bold text-[10.5px]">
                    {VICTIM_TYPE_LABELS[acc.victimType || ''] || acc.victimType}
                  </span>
                </td>
                
                {/* 피해 성명 (마스킹) */}
                <td className="py-3 px-4 font-black text-slate-800">{maskName(acc.victimName || '')}</td>
                
                {/* 부서 / 직위 */}
                <td className="py-3 px-4 text-slate-500 truncate max-w-[120px]">
                  {acc.victimDepartment || '-'}{acc.victimPosition ? ` / ${acc.victimPosition}` : ''}
                </td>
                
                {/* 상해 부위 (다중 요약) */}
                <td className="py-3 px-4 font-bold text-slate-800 truncate max-w-[180px]" title={summarizeInjuryBodyParts(acc.injuryBodyParts || [])}>
                  {summarizeInjuryBodyParts(acc.injuryBodyParts || [])}
                </td>
                
                {/* 상해 분류 (다중 요약) */}
                <td className="py-3 px-4 font-semibold text-slate-700 truncate max-w-[180px]" title={summarizeInjuryClassifications(acc.injuryClassifications || [], acc.injuryClassificationOther)}>
                  {summarizeInjuryClassifications(acc.injuryClassifications || [], acc.injuryClassificationOther)}
                </td>
                
                {/* 재해발생 형태 */}
                <td className="py-3 px-4">
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-100 text-[10px] font-bold">
                    {ACCIDENT_TYPE_LABELS[acc.primaryAccidentType || ''] || acc.accidentTypeOther || '기타'}
                  </span>
                </td>
                
                {/* 중대재해 여부 */}
                <td className="py-3 px-4 text-center">
                  {isSerious ? (
                    <span className="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-rose-700 font-black text-[10px] animate-pulse">
                      중대재해
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-400 font-semibold text-[10px]">
                      일반재해
                    </span>
                  )}
                </td>
                
                {/* 휴업일수·사망 */}
                <td className="py-3 px-4">
                  <span className={`font-bold ${
                    acc.absenceType === 'fatal' ? 'text-red-600 font-black' : (acc.absenceType === 'lost_time' || acc.absenceType === 'lost_time_30_plus') ? 'text-rose-600' : 'text-slate-500'
                  }`}>
                    {lostTimeLabel}
                  </span>
                </td>
                
                {/* 재해발생 장소 */}
                <td className="py-3 px-4 text-slate-500 truncate max-w-[130px]" title={acc.accidentLocation}>{acc.accidentLocation || '-'}</td>
                
                {/* 처리 상태 */}
                <td className="py-3 px-4 text-center">
                  <span className={`px-2 py-0.5 rounded-md text-[10px] uppercase tracking-wide ${statusBadge}`}>
                    {STATUS_LABELS[acc.status || 'registered'] || acc.status}
                  </span>
                </td>
                
                {/* 관리 액션 */}
                <td className="py-3 px-4">
                  <div className="flex items-center justify-center gap-1">
                    <button
                      type="button"
                      onClick={() => onView(acc)}
                      className="p-1 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                      title="상세 보기"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                    
                    {/* 작성자 본인 혹은 관리자 등 권한이 있는 경우에만 수정/삭제 노출 */}
                    {(currentUserRole === 'admin' || acc.createdBy === currentUserId) && (
                      <>
                        <button
                          type="button"
                          onClick={() => onEdit(acc)}
                          className="p-1 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                          title="기록 수정"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(acc.id)}
                          className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                          title="기록 삭제"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
