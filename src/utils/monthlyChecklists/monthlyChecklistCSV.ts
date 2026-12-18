/**
 * @file monthlyChecklistCSV.ts
 * @description 월별 점검표 템플릿, 설비목록, 월별 점검기록의 CSV 업로드/파싱 및 Excel용 UTF-8 BOM CSV 생성/다운로드 유틸리티입니다.
 */

import { WorkplaceAssetItem, MonthlyChecklistTemplate, MonthlyChecklistAnnualRecord } from '../../types/monthlyChecklist';
import { logFunctionCall, logEvent } from '../logger';

/**
 * @function generateAssetsCSV
 * @description 사업장 설비 목록을 Excel에서 깨짐 없이 열 수 있는 UTF-8 BOM CSV 문자열로 생성합니다.
 * @param {WorkplaceAssetItem[]} assets - 설비/자산 목록
 * @param {string} templateTypeCode - 템플릿 유형
 * @returns {string} CSV 문자열 (UTF-8 BOM 포함)
 */
export function generateAssetsCSV(assets: WorkplaceAssetItem[], templateTypeCode: string): string {
  logFunctionCall('monthlyChecklistCSV.generateAssetsCSV', { count: assets.length, templateTypeCode });

  let headers = ['순번', '관리번호', '설비명_휴게시설명', '위치_비치구역', '종류_용량', '사용연료_수량', '유효기간_제조일', '사용여부', '비고'];
  let csvContent = '\uFEFF' + headers.join(',') + '\n';

  assets.forEach((asset, idx) => {
    const row = [
      String(idx + 1),
      `"${(asset.managementNo || '').replace(/"/g, '""')}"`,
      `"${(asset.assetName || '').replace(/"/g, '""')}"`,
      `"${(asset.location || '').replace(/"/g, '""')}"`,
      `"${(asset.categoryOrType || '').replace(/"/g, '""')}"`,
      `"${(asset.fuelOrQuantity || '').replace(/"/g, '""')}"`,
      `"${(asset.validityOrMfgDate || '').replace(/"/g, '""')}"`,
      `"${(asset.usageStatus || '사용').replace(/"/g, '""')}"`,
      `"${(asset.remarks || '').replace(/"/g, '""')}"`,
    ];
    csvContent += row.join(',') + '\n';
  });

  logEvent('CSV', `Generated assets CSV (${assets.length} items).`);
  return csvContent;
}

/**
 * @function parseAssetsCSV
 * @description 사용자가 업로드한 CSV 파일 텍스트를 파싱하여 WorkplaceAssetItem 배열로 변환합니다.
 * @param {string} csvText - 업로드된 CSV 파일 텍스트
 * @returns {WorkplaceAssetItem[]} 파싱된 설비 목록
 */
export function parseAssetsCSV(csvText: string): WorkplaceAssetItem[] {
  logFunctionCall('monthlyChecklistCSV.parseAssetsCSV', { textLength: csvText.length });

  // BOM 제거 및 라인 단위 분리
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).filter((line) => line.trim().length > 0);

  if (lines.length <= 1) {
    throw new Error('CSV 파일에 헤더 외에 데이터 행이 존재하지 않습니다.');
  }

  const assets: WorkplaceAssetItem[] = [];

  // 1번째 줄은 헤더, 2번째 줄부터 데이터 파싱
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    // 간이 CSV 콤마 분리 (큰따옴표 감싸기 대응)
    const cols = line.match(/(?:[^\",]+|\"[^\"]*\")+/g)?.map((col) => col.replace(/^\"|\"$/g, '').trim()) || line.split(',');

    if (cols.length < 3) continue;

    const assetItem: WorkplaceAssetItem = {
      id: `IMPORTED_A_${Date.now()}_${i}`,
      order: i,
      managementNo: cols[1] || '',
      assetName: cols[2] || `설비_${i}`,
      location: cols[3] || '사업장 지정구역',
      categoryOrType: cols[4] || '',
      fuelOrQuantity: cols[5] || '',
      validityOrMfgDate: cols[6] || '',
      usageStatus: cols[7] || '사용',
      remarks: cols[8] || '',
      isActive: true,
    };

    assets.push(assetItem);
  }

  logEvent('CSV', `Successfully parsed ${assets.length} assets from CSV.`);
  return assets;
}

/**
 * @function generateAnnualRecordCSV
 * @description 연간 1~12월 점검 결과를 엑셀 분석용 전체 그리드 CSV로 내보냅니다.
 * @param {MonthlyChecklistAnnualRecord} record - 연간 대장 레코드
 * @param {WorkplaceAssetItem[]} assets - 설비 목록
 * @param {MonthlyChecklistTemplate} template - 템플릿 정보
 * @returns {string} UTF-8 BOM CSV 문자열
 */
export function generateAnnualRecordCSV(
  record: MonthlyChecklistAnnualRecord,
  assets: WorkplaceAssetItem[],
  template: MonthlyChecklistTemplate
): string {
  logFunctionCall('monthlyChecklistCSV.generateAnnualRecordCSV', { recordId: record.id, year: record.year });

  let csvContent = '\uFEFF';
  csvContent += `"[안전보건 점검표] ${template.title}",,사업장명: "${record.workplaceName}",,점검연도: "${record.year}년"\n\n`;

  // 헤더: 순번, 설비명, 비치위치, 점검항목, 1월, 2월, 3월, 4월, 5월, 6월, 7월, 8월, 9월, 10월, 11월, 12월
  const headers = ['순번', '설비명', '위치', '점검항목'];
  for (let m = 1; m <= 12; m++) {
    headers.push(`${m}월`);
  }
  csvContent += headers.join(',') + '\n';

  const criteria = template.commonCriteria || [];

  assets.forEach((asset, aIdx) => {
    criteria.forEach((crit, cIdx) => {
      const row = [
        String(aIdx + 1),
        `"${(asset.assetName || '').replace(/"/g, '""')}"`,
        `"${(asset.location || '').replace(/"/g, '""')}"`,
        `"${crit.order}. ${(crit.criterionText || '').replace(/"/g, '""')}"`,
      ];

      for (let m = 1; m <= 12; m++) {
        const mData = record.monthlyData?.[String(m)];
        const key = `${asset.id}_${crit.id}`;
        const resultVal = mData?.results?.[key]?.result || '-';
        row.push(`"${resultVal}"`);
      }

      csvContent += row.join(',') + '\n';
    });
  });

  // 점검자 서명 정보 행 추가
  csvContent += '\n"월별 점검자 서명",,,';
  for (let m = 1; m <= 12; m++) {
    const sig = record.monthlyData?.[String(m)]?.inspectorSignature;
    const sigText = sig ? `${sig.signerName}(${sig.signerPosition || '점검자'})` : '미서명';
    csvContent += `"${sigText}",`;
  }
  csvContent += '\n';

  logEvent('CSV', `Generated annual record CSV for ${record.workplaceName} (${record.year}).`);
  return csvContent;
}

/**
 * @function downloadCSVFile
 * @description 브라우저 파일 다운로드를 트리거합니다.
 * @param {string} filename - 파일명
 * @param {string} csvContent - CSV 문자열
 */
export function downloadCSVFile(filename: string, csvContent: string): void {
  logFunctionCall('monthlyChecklistCSV.downloadCSVFile', { filename });
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  logEvent('DOWNLOAD', `Triggered CSV download: ${filename}`);
}
