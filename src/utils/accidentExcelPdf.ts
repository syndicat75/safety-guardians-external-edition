/**
 * @file accidentExcelPdf.ts
 * @description 재해사고 현황에서 수집 및 필터링된 데이터 목록을 엑셀(CSV) 형식의 대장 파일로 내보내거나,
 *              인쇄(PDF) 표준 양식을 준비해주는 연동 유틸리티 모듈입니다.
 *              엑셀 전용 한글 인코딩 깨짐을 완벽 방지하기 위해 UTF-8 BOM 바이트 마커를 주입합니다.
 */

import { AccidentRecord } from '../types';
import { logFunctionCall } from './logger';
import { 
  VICTIM_TYPE_LABELS, 
  INJURY_CLASSIFICATION_LABELS, 
  ACCIDENT_TYPE_LABELS,
  STATUS_LABELS
} from '../components/accident/AccidentConfig';
import { 
  summarizeInjuryBodyParts, 
  summarizeInjuryClassifications 
} from '../components/accident/AccidentTable';

/**
 * 필터링된 재해사고 내역 목록을 한글 깨짐 없는 엑셀 호환형 CSV 파일로 다운로드 내보내기 처리합니다.
 * @function exportAccidentsToCSV
 * @param {AccidentRecord[]} list - 출력 타겟이 되는 재해사고 배열
 * @param {string} workplaceName - 현재 조회의 대상 사업장명 (파일명 접두사로 사용)
 * @returns {void}
 */
export function exportAccidentsToCSV(list: AccidentRecord[], workplaceName: string): void {
  logFunctionCall('accidentExcelPdf.exportAccidentsToCSV', { count: list.length, workplaceName });

  if (!list || list.length === 0) {
    alert('출력할 데이터 내역이 비어있습니다.');
    return;
  }

  // 1. 헤더 칼럼 선언 (요구사항 14번 필드 분리 충실히 준수)
  const headers = [
    '등록ID',
    '발생일자',
    '발생시각',
    '사업장명',
    '피해자구분',
    '피해자성명',
    '소속부서',
    '직위',
    '생년월일',
    '입사(계약) 일자',
    '재해발생장소',
    '중대재해여부',
    '휴업및사망구분',
    '휴업일수',
    '상해부위(요약)',
    '상해분류(요약)',
    '재해발생형태(기본)',
    '가해물',
    '기인물',
    '사고발생경위',
    '재발방지대책',
    '조사진행상태'
  ];

  // 2. CSV 행 데이터 빌드
  const rows = list.map(acc => {
    // 한글명 치환 처리
    const victimTypeKo = VICTIM_TYPE_LABELS[acc.victimType || ''] || acc.victimType;
    const isSeriousKo = acc.seriousAccidentStatus === 'yes' ? '중대재해' : '일반재해';
    
    let absenceKo = '무장해';
    if (acc.absenceType === 'fatal') absenceKo = '사망';
    else if (acc.absenceType === 'lost_time_30_plus') absenceKo = '휴업재해(휴업 30일 이상)';
    else if (acc.absenceType === 'lost_time') absenceKo = '휴업재해';

    const bodyPartsKo = summarizeInjuryBodyParts(acc.injuryBodyParts || []);
    const classificationKo = summarizeInjuryClassifications(acc.injuryClassifications || [], acc.injuryClassificationOther);
    const accidentTypeKo = ACCIDENT_TYPE_LABELS[acc.primaryAccidentType || ''] || acc.accidentTypeOther || '기타';
    const statusKo = STATUS_LABELS[acc.status || 'registered'] || acc.status;

    const values = [
      acc.id,
      acc.accidentDate,
      acc.accidentTime || '',
      acc.siteName,
      victimTypeKo,
      acc.victimName,
      acc.victimDepartment || '',
      acc.victimPosition || '',
      acc.birthDate || acc.victimBirthdate || '',
      acc.hireDate || '',
      acc.accidentLocation,
      isSeriousKo,
      absenceKo,
      acc.lostWorkDays !== undefined && acc.lostWorkDays !== null ? String(acc.lostWorkDays) : '',
      bodyPartsKo,
      classificationKo,
      accidentTypeKo,
      acc.harmfulObject || '',
      acc.causalObject || '',
      acc.accidentDescription,
      acc.recurrencePreventionMeasures || '',
      statusKo
    ];

    // 큰따옴표 이스케이프 처리 및 콤마 분리
    return values.map(val => {
      const cleaned = String(val || '').replace(/"/g, '""');
      return `"${cleaned}"`;
    }).join(',');
  });

  // 3. UTF-8 BOM (\uFEFF) 주입하여 엑셀 직접 열람 한글 깨짐 무결 해결
  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  
  const link = document.createElement('a');
  link.setAttribute('href', url);
  
  const dateStr = new Date().toISOString().split('T')[0];
  link.setAttribute('download', `재해사고조사대장_${workplaceName}_${dateStr}.csv`);
  link.style.visibility = 'hidden';
  
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  logFunctionCall('accidentExcelPdf.exportAccidentsToCSV.completed');
};

/**
 * 브라우저 인쇄 모듈(window.print)을 안전하게 작동하게 트리거합니다.
 * @function triggerPrint
 * @returns {void}
 */
export function triggerPrint(): void {
  logFunctionCall('accidentExcelPdf.triggerPrint');
  try {
    window.print();
  } catch (err) {
    console.error('Failed to open browser print dialog:', err);
    alert('인쇄 모듈 로드 중 오류가 발생하였습니다.');
  }
}
