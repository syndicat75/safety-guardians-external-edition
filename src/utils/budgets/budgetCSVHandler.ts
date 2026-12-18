/**
 * @file budgetCSVHandler.ts
 * @description 예산계획수립 및 예산실적관리 CSV 파일의 브라우저 단 파싱, 검증, 화면 상태 적용 
 *              및 한글 엑셀 깨짐 방지 UTF-8 BOM CSV 내보내기를 전담하는 유틸리티 모듈입니다.
 */

import { getCompanyName } from '../../config/companyBranding';
import { BudgetPlanItem, BudgetActualItem, WorkplaceStatus, Workplace } from '../../types';
import { STANDARD_BUDGET_ITEMS, createEmptyMonthlyValues, createEmptyQ4Estimate } from '../../config/budgetConfig';
import { 
  calculatePlanItemTotal, 
  calculatePreviousYearTotalBudgetActual, 
  calculateYearOverYearChangeRate,
  calculateMonthlySum,
  calculateCumulativeUpToMonth,
  calculateCumulativeComparisonRate,
  getQ4AppliedValue
} from './budgetCalculations';
import { logFunctionCall } from '../logger';

/**
 * 전사 일괄 업로드 파싱/검증 오류 구조
 */
export interface BudgetImportValidationError {
  rowIndex: number; // 원본 CSV 라인 (1-based)
  year: string;
  workplaceCode: string;
  workplaceName: string;
  itemCode: string;
  itemName: string;
  errorField: string;
  errorType: 'HEADER' | 'FORMAT' | 'VALIDATION' | 'DUPLICATE' | 'FORMULA' | 'MISMATCH';
  errorMessage: string;
  guideMessage: string;
}

/**
 * 전사 예산계획 파싱 결과 단일 행
 */
export interface ParsedSuperAdminPlanRow {
  rowIndex: number;
  year: string;
  workplaceId: string; // W01 등 매핑된 사업장 ID
  workplaceName: string; // 마스터 사업장명
  itemCode: string; // facilityRepair 등
  itemName: string;
  previousYearJanToSepActual: number;
  previousYearOctEst: number;
  previousYearNovEst: number;
  previousYearDecEst: number;
  monthlyPlan: Record<string, number | null>;
  budgetBasis: string;
}

/**
 * 전사 예산실적 파싱 결과 단일 행
 */
export interface ParsedSuperAdminActualRow {
  rowIndex: number;
  year: string;
  workplaceId: string;
  workplaceName: string;
  itemCode: string;
  itemName: string;
  monthlyActual: Record<string, number | null>;
}

/**
 * 사업장별 예산 항목 변경 비교 내역
 */
export interface ItemDiffDetail {
  itemCode: string;
  itemName: string;
  fieldDiffs: Array<{
    fieldName: string; // e.g., "1월 계획", "예산근거", "3월 실적"
    oldValue: string | number | null;
    newValue: string | number | null;
    status: 'NEW' | 'UNCHANGED' | 'CHANGED' | 'BLANK_SKIPPED';
  }>;
}

/**
 * 사업장 단위 업로드 미리보기 정보
 */
export interface WorkplaceBudgetDiffSummary {
  workplaceId: string;
  workplaceCode: string;
  workplaceName: string;
  region: string;
  status: 'SUCCESS' | 'CHANGED' | 'NEW' | 'UNCHANGED' | 'ERROR';
  itemCount: number;
  changedFieldsCount: number;
  errorCount: number;
  errorMessages: string[];
  itemDiffs: ItemDiffDetail[];
  mergedItemsPlan?: BudgetPlanItem[];
  mergedItemsActual?: BudgetActualItem[];
  // 상세 검증 통계
  csvCellCount: number;
  csvNumericInputCount: number;
  csvBlankCount: number;
  csvZeroCount: number;
  unchangedCellCount: number;
  changedCellCount: number;
  basisChangedCount: number;
  prevEstChangedCount: number;
}

/**
 * 저장되거나 읽어온 금액 데이터를 안전하게 정규화합니다.
 */
export function normalizeStoredAmount(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(String(val).replace(/,/g, ''));
  return Number.isFinite(num) ? num : null;
}

/**
 * 안전한 숫자 파싱 함수: 빈 문자열이나 null, NaN은 null 반환, 쉼표 등 제거 후 정수/실수 변환
 * 
 * @param {unknown} val - 파싱할 원본 값
 * @returns {number | null} 파싱된 숫자 또는 null
 */
export function parseNumberOrNull(val: unknown): number | null {
  logFunctionCall('budgetCSVHandler.parseNumberOrNull');
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim().replace(/,/g, '');
    if (trimmed === '' || trimmed === '-' || trimmed === 'null') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * CSV 행 배열을 쉼표 및 큰따옴표 규격에 맞게 분할합니다.
 * 
 * @param {string} line - CSV 단일 라인 문자열
 * @returns {string[]} 분할된 셀 배열
 */
export function splitCSVLine(line: string): string[] {
  logFunctionCall('budgetCSVHandler.splitCSVLine');
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * 예산계획수립 CSV 파싱 및 검증
 * 
 * @param {string} csvText - 읽은 CSV 텍스트
 * @param {string} currentWpName - 현재 선택된 사업장명
 * @returns {{ success: boolean; items?: BudgetPlanItem[]; error?: string; warning?: string }} 파싱 결과
 */
export function parseBudgetPlanCSV(
  csvText: string,
  currentWpName: string
): { success: boolean; items?: BudgetPlanItem[]; error?: string; warning?: string } {
  logFunctionCall('budgetCSVHandler.parseBudgetPlanCSV', { currentWpName });

  if (!csvText || typeof csvText !== 'string' || csvText.trim() === '') {
    return { success: false, error: '선택한 CSV 파일이 비어 있습니다.' };
  }

  // BOM 제거 및 라인 분할
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const rawLines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (rawLines.length === 0) {
    return { success: false, error: '유효한 라인이 존재하지 않는 CSV 파일입니다.' };
  }

  // 헤더 행 자동 탐색 (사업장, 항목, 1월, 12월, 예산근거 탐색)
  let headerIndex = -1;
  let headers: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const cells = splitCSVLine(rawLines[i]);
    const hasWorkplace = cells.some((c) => c.includes('사업장'));
    const hasItem = cells.some((c) => c.includes('항목') || c.includes('구분'));
    const hasJan = cells.some((c) => c.includes('1월'));
    const hasDec = cells.some((c) => c.includes('12월'));

    if (hasWorkplace && hasItem && hasJan && hasDec) {
      headerIndex = i;
      headers = cells;
      break;
    }
  }

  if (headerIndex === -1) {
    return { 
      success: false, 
      error: 'CSV 내에서 표준 헤더(사업장, 항목, 1월, 12월, 예산근거)를 찾지 못했습니다. 첨부 양식을 확인해 주십시오.' 
    };
  }

  // 인덱스 매핑
  const wpColIdx = headers.findIndex((h) => h.includes('사업장'));
  const itemColIdx = headers.findIndex((h) => h.includes('항목') || h.includes('구분'));
  const janToSepColIdx = headers.findIndex((h) => h.includes('1~9월') || h.includes('1-9월'));
  const q4ColIdx = headers.findIndex((h) => h.includes('10~12월') || h.includes('10-12월') || h.includes('추정'));
  const basisColIdx = headers.findIndex((h) => h.includes('예산근거') || h.includes('근거'));

  // 월별 컬렉터 인덱스 (1월~12월)
  const monthColIndices: Record<string, number> = {};
  for (let m = 1; m <= 12; m++) {
    const monthStr = `${m}월`;
    const monthKey = String(m).padStart(2, '0');
    const idx = headers.findIndex((h) => h === monthStr || h.startsWith(monthStr));
    if (idx !== -1) {
      monthColIndices[monthKey] = idx;
    }
  }

  // 기본 항목별로 파싱 데이터 매핑 준비
  const parsedMap: Record<string, BudgetPlanItem> = {};
  STANDARD_BUDGET_ITEMS.forEach((def) => {
    parsedMap[def.itemCode] = {
      itemCode: def.itemCode,
      itemName: def.itemName,
      previousYearJanToSepActual: 0,
      previousYearQ4Estimate: createEmptyQ4Estimate(),
      monthlyPlan: createEmptyMonthlyValues(),
      budgetBasis: '',
    };
  });

  let detectedWorkplaceWarnings: string[] = [];

  // 데이터 행 순회
  for (let i = headerIndex + 1; i < rawLines.length; i++) {
    const rowCells = splitCSVLine(rawLines[i]);
    if (rowCells.length <= itemColIdx) continue;

    const rowWpName = wpColIdx !== -1 ? rowCells[wpColIdx] : '';
    const rowItemName = rowCells[itemColIdx]?.replace(/\s+/g, '') || '';

    if (!rowItemName) continue;

    // 사업장 검증
    if (rowWpName && currentWpName && !rowWpName.includes(currentWpName) && !currentWpName.includes(rowWpName)) {
      if (!detectedWorkplaceWarnings.includes(rowWpName)) {
        detectedWorkplaceWarnings.push(rowWpName);
      }
    }

    // 항목 매핑
    const matchedStd = STANDARD_BUDGET_ITEMS.find(
      (s) => s.itemName.replace(/\s+/g, '') === rowItemName || rowItemName.includes(s.itemName.replace(/\s+/g, ''))
    );

    if (matchedStd) {
      const target = parsedMap[matchedStd.itemCode];

      // 전년도 1~9월 실적
      if (janToSepColIdx !== -1) {
        const val = parseNumberOrNull(rowCells[janToSepColIdx]);
        target.previousYearJanToSepActual = val !== null ? Math.max(0, val) : 0;
      }

      // 1월~12월 월별 계획
      for (let m = 1; m <= 12; m++) {
        const monthKey = String(m).padStart(2, '0');
        const colIdx = monthColIndices[monthKey];
        if (colIdx !== undefined && colIdx < rowCells.length) {
          const val = parseNumberOrNull(rowCells[colIdx]);
          target.monthlyPlan[monthKey] = val !== null ? Math.max(0, val) : null;
        }
      }

      // 예산 근거
      if (basisColIdx !== -1 && basisColIdx < rowCells.length) {
        target.budgetBasis = rowCells[basisColIdx] || '';
      }
    }
  }

  // 사업장 불일치 시 차단
  if (detectedWorkplaceWarnings.length > 0) {
    return {
      success: false,
      error: `현재 사업장과 CSV의 사업장이 일치하지 않습니다.\n(CSV 내 사업장: ${detectedWorkplaceWarnings.join(', ')}, 현재 선택된 사업장: ${currentWpName})`,
    };
  }

  const resultItems = Object.values(parsedMap);

  return {
    success: true,
    items: resultItems,
  };
}

/**
 * 예산실적관리 CSV 파싱 및 검증
 * 
 * @param {string} csvText - 읽은 CSV 텍스트
 * @returns {{ success: boolean; items?: BudgetActualItem[]; error?: string }} 파싱 결과
 */
export function parseBudgetActualCSV(
  csvText: string
): { success: boolean; items?: BudgetActualItem[]; error?: string } {
  logFunctionCall('budgetCSVHandler.parseBudgetActualCSV');

  if (!csvText || typeof csvText !== 'string' || csvText.trim() === '') {
    return { success: false, error: '선택한 CSV 파일이 비어 있습니다.' };
  }

  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const rawLines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (rawLines.length === 0) {
    return { success: false, error: '유효한 라인이 존재하지 않는 CSV 파일입니다.' };
  }

  // 헤더 행 탐색 (구분, 합계, 1월, 12월)
  let headerIndex = -1;
  let headers: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const cells = splitCSVLine(rawLines[i]);
    const hasCategory = cells.some((c) => c.includes('구분') || c.includes('항목'));
    const hasSum = cells.some((c) => c.includes('합계') || c.includes('누계'));
    const hasJan = cells.some((c) => c.includes('1월'));
    const hasDec = cells.some((c) => c.includes('12월'));

    if (hasCategory && hasJan && hasDec) {
      headerIndex = i;
      headers = cells;
      break;
    }
  }

  if (headerIndex === -1) {
    return { 
      success: false, 
      error: 'CSV 내에서 표준 실적 헤더(구분, 1월, 12월 등)를 찾지 못했습니다.' 
    };
  }

  const categoryColIdx = headers.findIndex((h) => h.includes('구분') || h.includes('항목'));
  const subCategoryColIdx = headers.findIndex((h) => h.includes('세부') || h.includes('구분2') || h === '');

  // 월별 컬렉터 인덱스
  const monthColIndices: Record<string, number> = {};
  for (let m = 1; m <= 12; m++) {
    const monthStr = `${m}월`;
    const monthKey = String(m).padStart(2, '0');
    const idx = headers.findIndex((h) => h === monthStr || h.startsWith(monthStr));
    if (idx !== -1) {
      monthColIndices[monthKey] = idx;
    }
  }

  const parsedActualMap: Record<string, BudgetActualItem> = {};
  STANDARD_BUDGET_ITEMS.forEach((def) => {
    parsedActualMap[def.itemCode] = {
      itemCode: def.itemCode,
      monthlyActual: createEmptyMonthlyValues(),
    };
  });

  let currentCategoryItemCode: string | null = null;

  for (let i = headerIndex + 1; i < rawLines.length; i++) {
    const rowCells = splitCSVLine(rawLines[i]);
    if (rowCells.length <= categoryColIdx) continue;

    const catText = rowCells[categoryColIdx]?.replace(/\s+/g, '') || '';
    const subText = subCategoryColIdx !== -1 && subCategoryColIdx < rowCells.length ? rowCells[subCategoryColIdx]?.replace(/\s+/g, '') : '';

    // 카테고리 매핑 탐색
    const matchedStd = STANDARD_BUDGET_ITEMS.find(
      (s) => s.itemName.replace(/\s+/g, '') === catText || catText.includes(s.itemName.replace(/\s+/g, ''))
    );

    if (matchedStd) {
      currentCategoryItemCode = matchedStd.itemCode;
    }

    // 행 구분이 "실적"인 행만 추출 (계획, 실적누계, 누계대비 제외)
    const isActualRow = subText === '실적' || catText === '실적' || (rowCells.some((c) => c === '실적'));
    const isCalculatedRow = subText.includes('계획') || subText.includes('누계') || subText.includes('대비') || catText.includes('전체');

    if (currentCategoryItemCode && isActualRow && !isCalculatedRow) {
      const target = parsedActualMap[currentCategoryItemCode];

      for (let m = 1; m <= 12; m++) {
        const monthKey = String(m).padStart(2, '0');
        const colIdx = monthColIndices[monthKey];
        if (colIdx !== undefined && colIdx < rowCells.length) {
          const val = parseNumberOrNull(rowCells[colIdx]);
          target.monthlyActual[monthKey] = val !== null ? Math.max(0, val) : null;
        }
      }
    }
  }

  return {
    success: true,
    items: Object.values(parsedActualMap),
  };
}

/**
 * 단일 사업장 예산계획 CSV 다운로드 파일 생성
 * 
 * @param {BudgetPlanItem[]} items - 계획 항목 배열
 * @param {string} selectedYear - 조회 연도 (예: "2026")
 * @param {string} workplaceName - 사업장명
 * @returns {string} UTF-8 BOM 포함 CSV 문자열
 */
export function exportBudgetPlanToCSV(
  items: BudgetPlanItem[],
  selectedYear: string,
  workplaceName: string
): string {
  logFunctionCall('budgetCSVHandler.exportBudgetPlanToCSV', { selectedYear, workplaceName });

  const prevYear = String(parseInt(selectedYear, 10) - 1);
  let csv = '\uFEFF';

  // 제목 행
  csv += `"[${workplaceName}] ${selectedYear}년 안전보건 예산계획수립"\n\n`;

  // 헤더 행
  const headers = [
    '사업장',
    '항목',
    '전년대비(%)',
    `${prevYear}년 1~9월 실적`,
    `${prevYear}년 10~12월 실적·추정`,
    `${prevYear}년 예산실적`,
    `${selectedYear}년 예산계획 합계`,
    '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월',
    '예산근거'
  ];
  csv += headers.join(',') + '\n';

  // 항목별 데이터 행
  items.forEach((item) => {
    const currentTotal = calculatePlanItemTotal(item);
    const prevYearBudgetActual = calculatePreviousYearTotalBudgetActual(
      item.previousYearJanToSepActual,
      item.previousYearQ4Estimate,
      undefined
    );
    const changeRate = calculateYearOverYearChangeRate(currentTotal, prevYearBudgetActual);
    const changeRateText = changeRate !== null ? `${changeRate.toFixed(1)}%` : '-';

    const row = [
      `"${workplaceName}"`,
      `"${item.itemName}"`,
      `"${changeRateText}"`,
      item.previousYearJanToSepActual,
      calculateMonthlySum(item.previousYearQ4Estimate),
      prevYearBudgetActual,
      currentTotal,
      ...Array.from({ length: 12 }, (_, i) => {
        const mKey = String(i + 1).padStart(2, '0');
        const val = item.monthlyPlan[mKey];
        return val !== null && val !== undefined ? val : '';
      }),
      `"${(item.budgetBasis || '').replace(/"/g, '""')}"`
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}

/**
 * 단일 사업장 예산실적 CSV 다운로드 파일 생성
 * 
 * @param {BudgetPlanItem[]} planItems - 계획 항목 배열
 * @param {BudgetActualItem[]} actualItems - 실적 항목 배열
 * @param {string} selectedYear - 조회 연도
 * @param {string} workplaceName - 사업장명
 * @returns {string} UTF-8 BOM 포함 CSV 문자열
 */
export function exportBudgetActualToCSV(
  planItems: BudgetPlanItem[],
  actualItems: BudgetActualItem[],
  selectedYear: string,
  workplaceName: string
): string {
  logFunctionCall('budgetCSVHandler.exportBudgetActualToCSV', { selectedYear, workplaceName });

  let csv = '\uFEFF';
  csv += `"[${workplaceName}] ${selectedYear}년 안전보건 예산실적관리 (단위: 천원)"\n\n`;

  const headers = ['구분', '세부구분', '합계', '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];
  csv += headers.join(',') + '\n';

  // 항목별 4개 행 (계획, 실적, 실적누계, 누계대비) 생성
  STANDARD_BUDGET_ITEMS.forEach((def) => {
    const plan = planItems.find((p) => p.itemCode === def.itemCode) || {
      itemCode: def.itemCode,
      itemName: def.itemName,
      previousYearJanToSepActual: 0,
      previousYearQ4Estimate: createEmptyQ4Estimate(),
      monthlyPlan: createEmptyMonthlyValues(),
      budgetBasis: '',
    };
    const actual = actualItems.find((a) => a.itemCode === def.itemCode) || {
      itemCode: def.itemCode,
      monthlyActual: createEmptyMonthlyValues(),
    };

    const planTotal = calculatePlanItemTotal(plan);
    const actualTotal = calculateMonthlySum(actual.monthlyActual);

    // 1. 계획 행
    const planRow = [
      `"${def.itemName}"`,
      '"계획"',
      planTotal,
      ...Array.from({ length: 12 }, (_, i) => {
        const mKey = String(i + 1).padStart(2, '0');
        const v = plan.monthlyPlan[mKey];
        return v !== null && v !== undefined ? v : '';
      })
    ];

    // 2. 실적 행
    const actualRow = [
      `"${def.itemName}"`,
      '"실적"',
      actualTotal,
      ...Array.from({ length: 12 }, (_, i) => {
        const mKey = String(i + 1).padStart(2, '0');
        const v = actual.monthlyActual[mKey];
        return v !== null && v !== undefined ? v : '';
      })
    ];

    // 3. 실적누계 행
    const cumActualRow = [
      `"${def.itemName}"`,
      '"실적누계"',
      actualTotal,
      ...Array.from({ length: 12 }, (_, i) => {
        const mKey = String(i + 1).padStart(2, '0');
        return calculateCumulativeUpToMonth(actual.monthlyActual, mKey);
      })
    ];

    // 4. 누계대비 행
    const compRow = [
      `"${def.itemName}"`,
      '"누계 대비(%)"',
      planTotal > 0 ? `${((actualTotal / planTotal) * 100).toFixed(1)}%` : '-',
      ...Array.from({ length: 12 }, (_, i) => {
        const mKey = String(i + 1).padStart(2, '0');
        const cAct = calculateCumulativeUpToMonth(actual.monthlyActual, mKey);
        const cPlan = calculateCumulativeUpToMonth(plan.monthlyPlan, mKey);
        const rate = calculateCumulativeComparisonRate(cAct, cPlan);
        return rate !== null ? `${rate.toFixed(1)}%` : '-';
      })
    ];

    csv += planRow.join(',') + '\n';
    csv += actualRow.join(',') + '\n';
    csv += cumActualRow.join(',') + '\n';
    csv += compRow.join(',') + '\n';
  });

  return csv;
}

/**
 * 최고관리자 전 사업장 통합 예산계획 CSV 내보내기
 * 
 * @param {Record<string, WorkplaceStatus>} statusMap - 전체 사업장 현황 맵
 * @param {string} selectedYear - 조회 연도
 * @param {Array<{ id: string; name: string; region: string }>} workplacesList - 사업장 정보 마스터
 * @returns {string} UTF-8 BOM 포함 통합 CSV
 */
export function exportSuperAdminCombinedPlanCSV(
  statusMap: Record<string, WorkplaceStatus>,
  selectedYear: string,
  workplacesList: Array<{ id: string; name: string; region?: string }>
): string {
  logFunctionCall('budgetCSVHandler.exportSuperAdminCombinedPlanCSV', { selectedYear });

  const prevYear = String(parseInt(selectedYear, 10) - 1);
  let csv = '\uFEFF';
  csv += `"전사 ${getCompanyName()} 안전보건 ${selectedYear}년 예산계획수립 통합 현황"\n\n`;

  const headers = [
    '연도',
    '권역',
    '사업장명',
    '항목',
    `${prevYear}년 예산실적`,
    `${selectedYear}년 예산계획 합계`,
    '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월',
    '예산근거'
  ];
  csv += headers.join(',') + '\n';

  workplacesList.forEach((wp) => {
    const st = statusMap[wp.id];
    const yearBudget = st?.budgetManagement?.years?.[selectedYear];
    const planItems = yearBudget?.plan?.items || STANDARD_BUDGET_ITEMS.map((def) => ({
      itemCode: def.itemCode,
      itemName: def.itemName,
      previousYearJanToSepActual: 0,
      previousYearQ4Estimate: createEmptyQ4Estimate(),
      monthlyPlan: createEmptyMonthlyValues(),
      budgetBasis: '',
    }));

    planItems.forEach((item) => {
      const planTotal = calculatePlanItemTotal(item);
      const prevBudgetActual = calculatePreviousYearTotalBudgetActual(
        item.previousYearJanToSepActual,
        item.previousYearQ4Estimate,
        yearBudget?.actual?.items?.find((a) => a.itemCode === item.itemCode)?.monthlyActual
      );

      const row = [
        selectedYear,
        `"${wp.region || '전국'}"`,
        `"${wp.name}"`,
        `"${item.itemName}"`,
        prevBudgetActual,
        planTotal,
        ...Array.from({ length: 12 }, (_, i) => {
          const mKey = String(i + 1).padStart(2, '0');
          const v = item.monthlyPlan[mKey];
          return v !== null && v !== undefined ? v : '';
        }),
        `"${(item.budgetBasis || '').replace(/"/g, '""')}"`
      ];
      csv += row.join(',') + '\n';
    });
  });

  return csv;
}

/**
 * 최고관리자 전 사업장 통합 예산실적 CSV 내보내기
 * 
 * @param {Record<string, WorkplaceStatus>} statusMap - 전체 사업장 현황 맵
 * @param {string} selectedYear - 조회 연도
 * @param {Array<{ id: string; name: string; region: string }>} workplacesList - 사업장 정보 마스터
 * @returns {string} UTF-8 BOM 포함 통합 CSV
 */
export function exportSuperAdminCombinedActualCSV(
  statusMap: Record<string, WorkplaceStatus>,
  selectedYear: string,
  workplacesList: Array<{ id: string; name: string; region?: string }>
): string {
  logFunctionCall('budgetCSVHandler.exportSuperAdminCombinedActualCSV', { selectedYear });

  let csv = '\uFEFF';
  csv += `"전사 ${getCompanyName()} 안전보건 ${selectedYear}년 예산실적관리 통합 현황 (단위: 천원)"\n\n`;

  const headers = [
    '연도',
    '권역',
    '사업장명',
    '항목',
    '계획 합계',
    '실적 합계',
    '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월',
    '연간 집행률(%)'
  ];
  csv += headers.join(',') + '\n';

  workplacesList.forEach((wp) => {
    const st = statusMap[wp.id];
    const yearBudget = st?.budgetManagement?.years?.[selectedYear];
    const planItems = yearBudget?.plan?.items || [];
    const actualItems = yearBudget?.actual?.items || [];

    STANDARD_BUDGET_ITEMS.forEach((def) => {
      const plan = planItems.find((p) => p.itemCode === def.itemCode);
      const actual = actualItems.find((a) => a.itemCode === def.itemCode);

      const planTotal = plan ? calculatePlanItemTotal(plan) : 0;
      const actualTotal = actual ? calculateMonthlySum(actual.monthlyActual) : 0;
      const rateText = planTotal > 0 ? `${((actualTotal / planTotal) * 100).toFixed(1)}%` : '-';

      const row = [
        selectedYear,
        `"${wp.region || '전국'}"`,
        `"${wp.name}"`,
        `"${def.itemName}"`,
        planTotal,
        actualTotal,
        ...Array.from({ length: 12 }, (_, i) => {
          const mKey = String(i + 1).padStart(2, '0');
          const v = actual?.monthlyActual?.[mKey];
          return v !== null && v !== undefined ? v : '';
        }),
        `"${rateText}"`
      ];
      csv += row.join(',') + '\n';
    });
  });

  return csv;
}

/**
 * 예산계획수립 작성용 빈 CSV 양식 다운로드 생성
 */
export function generateBudgetPlanTemplateCSV(
  selectedYear: string,
  workplaceName: string
): string {
  logFunctionCall('budgetCSVHandler.generateBudgetPlanTemplateCSV', { selectedYear, workplaceName });

  const prevYear = String(parseInt(selectedYear, 10) - 1);
  let csv = '\uFEFF';

  csv += `"[${workplaceName}] ${selectedYear}년 안전보건 예산계획수립 양식 (단위: 천원)"\n\n`;

  const headers = [
    '사업장',
    '항목',
    `${prevYear}년 1~9월 실적`,
    '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월',
    '예산근거'
  ];
  csv += headers.join(',') + '\n';

  STANDARD_BUDGET_ITEMS.forEach((def) => {
    const row = [
      `"${workplaceName}"`,
      `"${def.itemName}"`,
      '0',
      '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0',
      '"예산 산출 근거 작성"'
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}

/**
 * 예산실적관리 작성용 빈 CSV 양식 다운로드 생성
 */
export function generateBudgetActualTemplateCSV(
  selectedYear: string,
  workplaceName: string
): string {
  logFunctionCall('budgetCSVHandler.generateBudgetActualTemplateCSV', { selectedYear, workplaceName });

  let csv = '\uFEFF';
  csv += `"[${workplaceName}] ${selectedYear}년 안전보건 예산실적관리 작성 양식 (단위: 천원)"\n\n`;

  const headers = ['구분', '세부구분', '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];
  csv += headers.join(',') + '\n';

  STANDARD_BUDGET_ITEMS.forEach((def) => {
    const actualRow = [
      `"${def.itemName}"`,
      '"실적"',
      '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0'
    ];
    csv += actualRow.join(',') + '\n';
  });

  return csv;
}

/**
 * ============================================================================
 * 최고관리자 전사 일괄 업로드 (Plan / Actual) 양식 생성, 파싱, 검증, Diff & CSV 유틸리티
 * ============================================================================
 */

export const SUPER_ADMIN_PLAN_HEADER_VERSION = 'BUDGET_PLAN_ALL_WORKPLACES_V1';
export const SUPER_ADMIN_ACTUAL_HEADER_VERSION = 'BUDGET_ACTUAL_ALL_WORKPLACES_V1';

/**
 * 전사 예산계획 CSV 양식 다운로드 생성 (전체 사업장 마스터 x 6개 표준 항목 = 174행)
 */
export function generateSuperAdminPlanTemplateCSV(
  selectedYear: string,
  workplacesList: Workplace[]
): string {
  logFunctionCall('budgetCSVHandler.generateSuperAdminPlanTemplateCSV', { selectedYear, count: workplacesList.length });

  const prevYear = String(parseInt(selectedYear, 10) - 1);
  let csv = '\uFEFF';

  // 헤더 행
  const headers = [
    '양식버전',
    '연도',
    '단위',
    '사업장코드',
    '사업장명',
    '권역',
    '항목코드',
    '항목명',
    `${prevYear}년 1~9월 실적`,
    `${prevYear}년 10월 실적 추정`,
    `${prevYear}년 11월 실적 추정`,
    `${prevYear}년 12월 실적 추정`,
    '1월 계획', '2월 계획', '3월 계획', '4월 계획', '5월 계획', '6월 계획',
    '7월 계획', '8월 계획', '9월 계획', '10월 계획', '11월 계획', '12월 계획',
    '예산근거'
  ];
  csv += headers.join(',') + '\n';

  workplacesList.forEach((wp) => {
    STANDARD_BUDGET_ITEMS.forEach((def) => {
      const row = [
        SUPER_ADMIN_PLAN_HEADER_VERSION,
        selectedYear,
        '천원',
        `"${wp.id}"`,
        `"${wp.name}"`,
        `"${wp.region || '전국'}"`,
        `"${def.itemCode}"`,
        `"${def.itemName}"`,
        '0',
        '0',
        '0',
        '0',
        '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0',
        '"예산 산출 근거 작성"'
      ];
      csv += row.join(',') + '\n';
    });
  });

  return csv;
}

/**
 * 전사 예산실적 CSV 양식 다운로드 생성 (전체 사업장 마스터 x 6개 표준 항목 = 174행)
 */
export function generateSuperAdminActualTemplateCSV(
  selectedYear: string,
  workplacesList: Workplace[]
): string {
  logFunctionCall('budgetCSVHandler.generateSuperAdminActualTemplateCSV', { selectedYear, count: workplacesList.length });

  let csv = '\uFEFF';

  const headers = [
    '양식버전',
    '연도',
    '단위',
    '사업장코드',
    '사업장명',
    '권역',
    '항목코드',
    '항목명',
    '1월 실적', '2월 실적', '3월 실적', '4월 실적', '5월 실적', '6월 실적',
    '7월 실적', '8월 실적', '9월 실적', '10월 실적', '11월 실적', '12월 실적'
  ];
  csv += headers.join(',') + '\n';

  workplacesList.forEach((wp) => {
    STANDARD_BUDGET_ITEMS.forEach((def) => {
      const row = [
        SUPER_ADMIN_ACTUAL_HEADER_VERSION,
        selectedYear,
        '천원',
        `"${wp.id}"`,
        `"${wp.name}"`,
        `"${wp.region || '전국'}"`,
        `"${def.itemCode}"`,
        `"${def.itemName}"`,
        '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0'
      ];
      csv += row.join(',') + '\n';
    });
  });

  return csv;
}

/**
 * 사업장명 정규화 (권역 접두어 및 공백 제거)
 */
export function normalizeWorkplaceName(name: string): string {
  if (!name) return '';
  return name
    .trim()
    .replace(/^\[.*?\]\s*/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * 사업장코드/사업장명 매칭
 */
export function matchWorkplace(
  code: string,
  name: string,
  workplacesList: Workplace[]
): { workplace?: Workplace; error?: string } {
  const trimmedCode = code?.trim().toUpperCase();
  const trimmedName = name?.trim();

  if (trimmedCode) {
    const matchedByCode = workplacesList.find((w) => w.id.toUpperCase() === trimmedCode);
    if (matchedByCode) return { workplace: matchedByCode };
  }

  if (trimmedName) {
    const matchedByName = workplacesList.find((w) => w.name.trim() === trimmedName);
    if (matchedByName) return { workplace: matchedByName };

    const normTarget = normalizeWorkplaceName(trimmedName);
    const matchedNormList = workplacesList.filter(
      (w) => normalizeWorkplaceName(w.name) === normTarget
    );
    if (matchedNormList.length === 1) {
      return { workplace: matchedNormList[0] };
    }
    if (matchedNormList.length > 1) {
      return { error: `사업장명 '${trimmedName}'이(가) 여러 사업장(${matchedNormList.map(w => w.name).join(', ')})과 중복 매칭됩니다.` };
    }
  }

  return { error: `사업장코드 '${code}' 또는 사업장명 '${name}'에 일치하는 사업장을 찾지 못했습니다.` };
}

/**
 * 항목코드/항목명 매칭
 */
export function matchBudgetItem(
  code: string,
  name: string
): { itemDef?: typeof STANDARD_BUDGET_ITEMS[0]; error?: string } {
  const trimmedCode = code?.trim();
  const trimmedName = name?.trim().replace(/\s+/g, '');

  if (trimmedCode) {
    const stdByCode = STANDARD_BUDGET_ITEMS.find((s) => s.itemCode === trimmedCode);
    if (stdByCode) {
      if (trimmedName && !trimmedName.includes(stdByCode.itemName.replace(/\s+/g, '')) && !stdByCode.itemName.replace(/\s+/g, '').includes(trimmedName)) {
        return { error: `항목코드 '${trimmedCode}'(${stdByCode.itemName})와 항목명 '${name}'이(가) 일치하지 않습니다.` };
      }
      return { itemDef: stdByCode };
    }
  }

  if (trimmedName) {
    const stdByName = STANDARD_BUDGET_ITEMS.find(
      (s) => s.itemName.replace(/\s+/g, '') === trimmedName || trimmedName.includes(s.itemName.replace(/\s+/g, ''))
    );
    if (stdByName) return { itemDef: stdByName };
  }

  return { error: `항목코드 '${code}' 또는 항목명 '${name}'이(가) 표준 예산 6개 항목에 해당하지 않습니다.` };
}

/**
 * 수식 Injection 및 안전성 검사
 */
export function containsFormulaInjection(val: string): boolean {
  if (!val || typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.startsWith('=') || trimmed.startsWith('@')) return true;
  if (trimmed.startsWith('+') || trimmed.startsWith('-')) {
    const numPart = trimmed.replace(/,/g, '');
    if (isNaN(Number(numPart))) return true;
  }
  return false;
}

/**
 * 전사 예산계획 CSV 파싱 & 검증 & Diff 산출
 */
export function parseSuperAdminBudgetPlanCSV(
  csvText: string,
  expectedYear: string,
  workplacesList: Workplace[],
  statusMap: Record<string, WorkplaceStatus>,
  mergeMode: 'OVERWRITE' | 'BLANK_ONLY' = 'BLANK_ONLY'
): {
  success: boolean;
  errors: BudgetImportValidationError[];
  summaries: WorkplaceBudgetDiffSummary[];
  totalRowsCount: number;
  parsedYear: string;
} {
  logFunctionCall('budgetCSVHandler.parseSuperAdminBudgetPlanCSV', { expectedYear, mergeMode });

  const errors: BudgetImportValidationError[] = [];
  if (!csvText || csvText.trim() === '') {
    return {
      success: false,
      errors: [{
        rowIndex: 0,
        year: expectedYear,
        workplaceCode: '',
        workplaceName: '',
        itemCode: '',
        itemName: '',
        errorField: '파일',
        errorType: 'HEADER',
        errorMessage: '업로드한 CSV 파일이 비어 있습니다.',
        guideMessage: '내용이 포함된 정상 양식 CSV 파일을 선택해 주세요.'
      }],
      summaries: [],
      totalRowsCount: 0,
      parsedYear: expectedYear,
    };
  }

  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const rawLines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (rawLines.length === 0) {
    return {
      success: false,
      errors: [{
        rowIndex: 0,
        year: expectedYear,
        workplaceCode: '',
        workplaceName: '',
        itemCode: '',
        itemName: '',
        errorField: '파일',
        errorType: 'HEADER',
        errorMessage: 'CSV 파일 내에 유효한 라인이 없습니다.',
        guideMessage: '양식을 재다운로드하여 다시 시도해 주세요.'
      }],
      summaries: [],
      totalRowsCount: 0,
      parsedYear: expectedYear,
    };
  }

  // 헤더 위치 검색 (연도, 사업장, 항목, 1월 등)
  let headerIndex = -1;
  let headers: string[] = [];

  for (let i = 0; i < Math.min(10, rawLines.length); i++) {
    const cells = splitCSVLine(rawLines[i]);
    const hasWp = cells.some((c) => c.includes('사업장'));
    const hasItem = cells.some((c) => c.includes('항목'));
    const hasJan = cells.some((c) => c.includes('1월'));

    if (hasWp && hasItem && hasJan) {
      headerIndex = i;
      headers = cells;
      break;
    }
  }

  if (headerIndex === -1) {
    return {
      success: false,
      errors: [{
        rowIndex: 1,
        year: expectedYear,
        workplaceCode: '',
        workplaceName: '',
        itemCode: '',
        itemName: '',
        errorField: '헤더',
        errorType: 'HEADER',
        errorMessage: 'CSV 내에서 전사 예산계획 헤더(사업장, 항목, 1월 등)를 찾을 수 없습니다.',
        guideMessage: '전사 예산계획 CSV 양식을 새로 다운로드하여 작성해 주세요.'
      }],
      summaries: [],
      totalRowsCount: rawLines.length,
      parsedYear: expectedYear,
    };
  }

  // 컬럼 인덱스 매핑
  const versionIdx = headers.findIndex((h) => h.includes('양식버전'));
  const yearIdx = headers.findIndex((h) => h.includes('연도'));
  const unitIdx = headers.findIndex((h) => h.includes('단위'));
  const wpCodeIdx = headers.findIndex((h) => h.includes('사업장코드') || h === '코드');
  const wpNameIdx = headers.findIndex((h) => h.includes('사업장명') || (h.includes('사업장') && !h.includes('코드')));
  const itemCodeIdx = headers.findIndex((h) => h.includes('항목코드'));
  const itemNameIdx = headers.findIndex((h) => h.includes('항목명') || (h.includes('항목') && !h.includes('코드')));
  const prevJanSepIdx = headers.findIndex((h) => h.includes('1~9월') || h.includes('1-9월'));
  const prevOctIdx = headers.findIndex((h) => h.includes('10월') && h.includes('추정'));
  const prevNovIdx = headers.findIndex((h) => h.includes('11월') && h.includes('추정'));
  const prevDecIdx = headers.findIndex((h) => h.includes('12월') && h.includes('추정'));
  const basisIdx = headers.findIndex((h) => h.includes('예산근거') || h.includes('근거'));

  const monthIndices: Record<string, number> = {};
  for (let m = 1; m <= 12; m++) {
    const monthStr = `${m}월`;
    const mKey = String(m).padStart(2, '0');
    const idx = headers.findIndex((h) => (h === monthStr || h.startsWith(monthStr)) && !h.includes('실적') && !h.includes('추정'));
    if (idx !== -1) monthIndices[mKey] = idx;
  }

  // 중복 행 검증 셋: key = `${year}_${workplaceId}_${itemCode}`
  const seenRowKeys = new Map<string, number>();

  // 사업장별 파싱된 행 그룹화: Map<workplaceId, ParsedSuperAdminPlanRow[]>
  const wpParsedRowsMap = new Map<string, ParsedSuperAdminPlanRow[]>();

  let parsedYear = expectedYear;

  for (let r = headerIndex + 1; r < rawLines.length; r++) {
    const line = rawLines[r];
    if (!line.trim()) continue;

    const cells = splitCSVLine(line);
    const rowNum = r + 1; // 1-based line number

    const rowVersion = versionIdx !== -1 && versionIdx < cells.length ? cells[versionIdx].trim() : '';
    const rowYear = yearIdx !== -1 && yearIdx < cells.length ? cells[yearIdx].trim() : expectedYear;
    const rowUnit = unitIdx !== -1 && unitIdx < cells.length ? cells[unitIdx].trim() : '천원';
    const rowWpCode = wpCodeIdx !== -1 && wpCodeIdx < cells.length ? cells[wpCodeIdx].trim() : '';
    const rowWpName = wpNameIdx !== -1 && wpNameIdx < cells.length ? cells[wpNameIdx].trim() : '';
    const rowItemCode = itemCodeIdx !== -1 && itemCodeIdx < cells.length ? cells[itemCodeIdx].trim() : '';
    const rowItemName = itemNameIdx !== -1 && itemNameIdx < cells.length ? cells[itemNameIdx].trim() : '';

    if (rowYear && rowYear !== expectedYear) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '연도',
        errorType: 'MISMATCH',
        errorMessage: `CSV 연도(${rowYear})가 선택한 조회 연도(${expectedYear})와 다릅니다.`,
        guideMessage: `조회 연도인 ${expectedYear}년 데이터만 업로드 가능합니다.`
      });
    } else if (rowYear) {
      parsedYear = rowYear;
    }

    if (rowUnit && rowUnit !== '천원' && rowUnit !== 'KRW_THOUSAND') {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '단위',
        errorType: 'VALIDATION',
        errorMessage: `CSV 금액 단위가 '${rowUnit}'입니다. 시스템 기준 단위인 '천원'만 지원됩니다.`,
        guideMessage: "단위 셀을 '천원'으로 작성해 주십시오."
      });
    }

    // 사업장 매핑
    const wpMatch = matchWorkplace(rowWpCode, rowWpName, workplacesList);
    if (wpMatch.error || !wpMatch.workplace) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '사업장',
        errorType: 'VALIDATION',
        errorMessage: wpMatch.error || '사업장 연결 실패',
        guideMessage: '유효한 사업장코드 또는 사업장명을 입력하세요.'
      });
      continue;
    }

    const matchedWp = wpMatch.workplace;

    // 항목 매핑
    const itemMatch = matchBudgetItem(rowItemCode, rowItemName);
    if (itemMatch.error || !itemMatch.itemDef) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '항목',
        errorType: 'VALIDATION',
        errorMessage: itemMatch.error || '항목 연결 실패',
        guideMessage: '설비보수, 안전용품, 수수료, 교육, 작업환경측정, 특수건강검진 6개 항목 중 선택하세요.'
      });
      continue;
    }

    const matchedItemDef = itemMatch.itemDef;

    // 중복행 검증
    const dupKey = `${rowYear}_${matchedWp.id}_${matchedItemDef.itemCode}`;
    if (seenRowKeys.has(dupKey)) {
      const prevRowNum = seenRowKeys.get(dupKey)!;
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '중복행',
        errorType: 'DUPLICATE',
        errorMessage: `동일 사업장 및 항목(${matchedWp.name} - ${matchedItemDef.itemName})이 ${prevRowNum}행과 ${rowNum}행에 중복 존재합니다.`,
        guideMessage: '중복된 행을 하나로 통합하세요.'
      });
      continue;
    }
    seenRowKeys.set(dupKey, rowNum);

    // 수식 injection & 숫자 검증
    let hasFormula = false;
    cells.forEach((cellVal) => {
      if (containsFormulaInjection(cellVal)) {
        hasFormula = true;
      }
    });

    if (hasFormula) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '수식',
        errorType: 'FORMULA',
        errorMessage: 'CSV 셀에 수식(=, +, @ 등)이 포함되어 있어 보안상 업로드가 금지됩니다.',
        guideMessage: '엑셀에서 수식을 일반 숫자로 값 붙여넣기 한 후 CSV로 저장해 주세요.'
      });
      continue;
    }

    // 값 파싱
    const prevJanSep = prevJanSepIdx !== -1 && prevJanSepIdx < cells.length ? parseNumberOrNull(cells[prevJanSepIdx]) : 0;
    const prevOct = prevOctIdx !== -1 && prevOctIdx < cells.length ? parseNumberOrNull(cells[prevOctIdx]) : 0;
    const prevNov = prevNovIdx !== -1 && prevNovIdx < cells.length ? parseNumberOrNull(cells[prevNovIdx]) : 0;
    const prevDec = prevDecIdx !== -1 && prevDecIdx < cells.length ? parseNumberOrNull(cells[prevDecIdx]) : 0;

    // 음수 차단
    if ((prevJanSep !== null && prevJanSep < 0) || (prevOct !== null && prevOct < 0) || (prevNov !== null && prevNov < 0) || (prevDec !== null && prevDec < 0)) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '금액',
        errorType: 'FORMAT',
        errorMessage: '예산 금액에 음수(-)를 입력할 수 없습니다.',
        guideMessage: '0 이상의 양수만 입력해 주십시오.'
      });
      continue;
    }

    const monthlyPlanParsed: Record<string, number | null> = {};
    let monthNegativeErr = false;

    for (let m = 1; m <= 12; m++) {
      const mKey = String(m).padStart(2, '0');
      const colIdx = monthIndices[mKey];
      if (colIdx !== undefined && colIdx < cells.length) {
        const parsedVal = parseNumberOrNull(cells[colIdx]);
        if (parsedVal !== null && parsedVal < 0) {
          monthNegativeErr = true;
        }
        monthlyPlanParsed[mKey] = parsedVal;
      } else {
        monthlyPlanParsed[mKey] = null;
      }
    }

    if (monthNegativeErr) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '월별계획',
        errorType: 'FORMAT',
        errorMessage: '월별 계획 금액에 음수(-)가 포함되어 있습니다.',
        guideMessage: '월별 금액은 0 이상만 허용됩니다.'
      });
      continue;
    }

    const basisText = basisIdx !== -1 && basisIdx < cells.length ? cells[basisIdx]?.trim() || '' : '';

    const parsedRowObj: ParsedSuperAdminPlanRow = {
      rowIndex: rowNum,
      year: rowYear,
      workplaceId: matchedWp.id,
      workplaceName: matchedWp.name,
      itemCode: matchedItemDef.itemCode,
      itemName: matchedItemDef.itemName,
      previousYearJanToSepActual: prevJanSep !== null ? prevJanSep : 0,
      previousYearOctEst: prevOct !== null ? prevOct : 0,
      previousYearNovEst: prevNov !== null ? prevNov : 0,
      previousYearDecEst: prevDec !== null ? prevDec : 0,
      monthlyPlan: monthlyPlanParsed,
      budgetBasis: basisText,
    };

    if (!wpParsedRowsMap.has(matchedWp.id)) {
      wpParsedRowsMap.set(matchedWp.id, []);
    }
    wpParsedRowsMap.get(matchedWp.id)!.push(parsedRowObj);
  }

  // 사업장별 Diff 요약 산출
  const summaries: WorkplaceBudgetDiffSummary[] = [];

  workplacesList.forEach((wp) => {
    const rows = wpParsedRowsMap.get(wp.id) || [];
    const existingStatus = statusMap[wp.id];
    const existingYearBudget = existingStatus?.budgetManagement?.years?.[expectedYear];
    const existingPlanItems: BudgetPlanItem[] = existingYearBudget?.plan?.items || [];

    const itemDiffs: ItemDiffDetail[] = [];
    let changedFieldsCount = 0;
    let csvCellCount = 0;
    let csvNumericInputCount = 0;
    let csvBlankCount = 0;
    let csvZeroCount = 0;
    let unchangedCellCount = 0;
    let changedCellCount = 0;
    let basisChangedCount = 0;
    let prevEstChangedCount = 0;

    const wpErrors: string[] = errors.filter((e) => e.workplaceCode === wp.id).map((e) => e.errorMessage);

    // 6개 표준 항목별 머지 생성
    const mergedPlanItems: BudgetPlanItem[] = STANDARD_BUDGET_ITEMS.map((std) => {
      const existingItem = existingPlanItems.find((p) => p.itemCode === std.itemCode) || {
        itemCode: std.itemCode,
        itemName: std.itemName,
        previousYearJanToSepActual: 0,
        previousYearQ4Estimate: createEmptyQ4Estimate(),
        monthlyPlan: createEmptyMonthlyValues(),
        budgetBasis: '',
      };

      const csvRow = rows.find((r) => r.itemCode === std.itemCode);

      if (!csvRow) {
        // CSV에 이 사업장/항목이 없으면 기존 데이터 그대로 유지
        return { ...existingItem };
      }

      // 머지 처리
      const fieldDiffs: ItemDiffDetail['fieldDiffs'] = [];

      // 1. 전년도 1~9월
      const oldPrev = normalizeStoredAmount(existingItem.previousYearJanToSepActual);
      const newPrev = csvRow.previousYearJanToSepActual;
      let finalPrev = oldPrev ?? 0;
      if (newPrev !== null) {
        if (mergeMode === 'OVERWRITE' || oldPrev === null || oldPrev === 0) {
          if (oldPrev !== newPrev) {
            fieldDiffs.push({
              fieldName: '전년도 1~9월 실적',
              oldValue: oldPrev,
              newValue: newPrev,
              status: oldPrev === null || oldPrev === 0 ? 'NEW' : 'CHANGED',
            });
            changedFieldsCount++;
            prevEstChangedCount++;
            finalPrev = newPrev;
          }
        }
      }

      // 2. 월별 계획
      const mergedMonthlyPlan = { ...existingItem.monthlyPlan };
      for (let m = 1; m <= 12; m++) {
        const mKey = String(m).padStart(2, '0');
        const oldVal = normalizeStoredAmount(existingItem.monthlyPlan?.[mKey]);
        const newVal = csvRow.monthlyPlan[mKey];

        csvCellCount++;
        if (newVal !== null) {
          csvNumericInputCount++;
          if (newVal === 0) csvZeroCount++;
        } else {
          csvBlankCount++;
        }

        let isApplied = false;
        if (newVal !== null) {
          if (mergeMode === 'OVERWRITE') {
            if (oldVal !== newVal) {
              isApplied = true;
            }
          } else {
            // BLANK_ONLY 모드: 기존값이 null이거나 0인 경우 새 유효 숫자로 적용
            if ((oldVal === null || oldVal === 0) && oldVal !== newVal) {
              isApplied = true;
            }
          }
        }

        if (isApplied) {
          fieldDiffs.push({
            fieldName: `${m}월 계획`,
            oldValue: oldVal,
            newValue: newVal,
            status: oldVal === null || oldVal === 0 ? 'NEW' : 'CHANGED',
          });
          changedFieldsCount++;
          changedCellCount++;
          mergedMonthlyPlan[mKey] = newVal;
        } else {
          if (newVal !== null && oldVal === newVal) {
            unchangedCellCount++;
          }
        }
      }

      // 3. 예산 근거
      const oldBasis = (existingItem.budgetBasis || '').trim();
      const newBasis = (csvRow.budgetBasis || '').trim();
      let mergedBasis = oldBasis;
      if (newBasis !== '') {
        if (mergeMode === 'OVERWRITE' || !oldBasis) {
          if (oldBasis !== newBasis) {
            fieldDiffs.push({
              fieldName: '예산근거',
              oldValue: oldBasis || '(빈값)',
              newValue: newBasis,
              status: !oldBasis ? 'NEW' : 'CHANGED',
            });
            changedFieldsCount++;
            basisChangedCount++;
            mergedBasis = newBasis;
          }
        }
      }

      itemDiffs.push({
        itemCode: std.itemCode,
        itemName: std.itemName,
        fieldDiffs,
      });

      return {
        ...existingItem,
        previousYearJanToSepActual: finalPrev,
        previousYearQ4Estimate: {
          october: csvRow.previousYearOctEst || existingItem.previousYearQ4Estimate?.october || 0,
          november: csvRow.previousYearNovEst || existingItem.previousYearQ4Estimate?.november || 0,
          december: csvRow.previousYearDecEst || existingItem.previousYearQ4Estimate?.december || 0,
        },
        monthlyPlan: mergedMonthlyPlan,
        budgetBasis: mergedBasis,
      };
    });

    let wpStatus: WorkplaceBudgetDiffSummary['status'] = 'UNCHANGED';
    if (wpErrors.length > 0) {
      wpStatus = 'ERROR';
    } else if (changedFieldsCount > 0) {
      wpStatus = existingPlanItems.length === 0 ? 'NEW' : 'CHANGED';
    }

    summaries.push({
      workplaceId: wp.id,
      workplaceCode: wp.id,
      workplaceName: wp.name,
      region: wp.region || '전국',
      status: wpStatus,
      itemCount: rows.length,
      changedFieldsCount,
      errorCount: wpErrors.length,
      errorMessages: wpErrors,
      itemDiffs,
      mergedItemsPlan: mergedPlanItems,
      csvCellCount,
      csvNumericInputCount,
      csvBlankCount,
      csvZeroCount,
      unchangedCellCount,
      changedCellCount,
      basisChangedCount,
      prevEstChangedCount,
    });
  });

  return {
    success: errors.length === 0,
    errors,
    summaries,
    totalRowsCount: rawLines.length - headerIndex - 1,
    parsedYear,
  };
}

/**
 * 전사 예산실적 CSV 파싱 & 검증 & Diff 산출
 */
export function parseSuperAdminBudgetActualCSV(
  csvText: string,
  expectedYear: string,
  workplacesList: Workplace[],
  statusMap: Record<string, WorkplaceStatus>,
  mergeMode: 'OVERWRITE' | 'BLANK_ONLY' = 'BLANK_ONLY'
): {
  success: boolean;
  errors: BudgetImportValidationError[];
  summaries: WorkplaceBudgetDiffSummary[];
  totalRowsCount: number;
  parsedYear: string;
} {
  logFunctionCall('budgetCSVHandler.parseSuperAdminBudgetActualCSV', { expectedYear, mergeMode });

  const errors: BudgetImportValidationError[] = [];
  if (!csvText || csvText.trim() === '') {
    return {
      success: false,
      errors: [{
        rowIndex: 0,
        year: expectedYear,
        workplaceCode: '',
        workplaceName: '',
        itemCode: '',
        itemName: '',
        errorField: '파일',
        errorType: 'HEADER',
        errorMessage: '업로드한 CSV 파일이 비어 있습니다.',
        guideMessage: '정상 실적 CSV 파일을 선택해 주세요.'
      }],
      summaries: [],
      totalRowsCount: 0,
      parsedYear: expectedYear,
    };
  }

  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const rawLines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (rawLines.length === 0) {
    return {
      success: false,
      errors: [{
        rowIndex: 0,
        year: expectedYear,
        workplaceCode: '',
        workplaceName: '',
        itemCode: '',
        itemName: '',
        errorField: '파일',
        errorType: 'HEADER',
        errorMessage: 'CSV 내에 유효한 라인이 없습니다.',
        guideMessage: '양식을 재다운로드하여 시도해 주세요.'
      }],
      summaries: [],
      totalRowsCount: 0,
      parsedYear: expectedYear,
    };
  }

  // 헤더 탐색
  let headerIndex = -1;
  let headers: string[] = [];

  for (let i = 0; i < Math.min(10, rawLines.length); i++) {
    const cells = splitCSVLine(rawLines[i]);
    const hasWp = cells.some((c) => c.includes('사업장'));
    const hasItem = cells.some((c) => c.includes('항목') || c.includes('구분'));
    const hasJan = cells.some((c) => c.includes('1월'));

    if (hasWp && hasItem && hasJan) {
      headerIndex = i;
      headers = cells;
      break;
    }
  }

  if (headerIndex === -1) {
    return {
      success: false,
      errors: [{
        rowIndex: 1,
        year: expectedYear,
        workplaceCode: '',
        workplaceName: '',
        itemCode: '',
        itemName: '',
        errorField: '헤더',
        errorType: 'HEADER',
        errorMessage: 'CSV 내에서 전사 예산실적 헤더(사업장, 항목, 1월 실적 등)를 찾을 수 없습니다.',
        guideMessage: '전사 예산실적 CSV 양식을 새로 다운로드하여 작성해 주세요.'
      }],
      summaries: [],
      totalRowsCount: rawLines.length,
      parsedYear: expectedYear,
    };
  }

  const versionIdx = headers.findIndex((h) => h.includes('양식버전'));
  const yearIdx = headers.findIndex((h) => h.includes('연도'));
  const unitIdx = headers.findIndex((h) => h.includes('단위'));
  const wpCodeIdx = headers.findIndex((h) => h.includes('사업장코드') || h === '코드');
  const wpNameIdx = headers.findIndex((h) => h.includes('사업장명') || (h.includes('사업장') && !h.includes('코드')));
  const itemCodeIdx = headers.findIndex((h) => h.includes('항목코드'));
  const itemNameIdx = headers.findIndex((h) => h.includes('항목명') || (h.includes('항목') && !h.includes('코드')));

  const monthIndices: Record<string, number> = {};
  for (let m = 1; m <= 12; m++) {
    const monthStr = `${m}월`;
    const mKey = String(m).padStart(2, '0');
    const idx = headers.findIndex((h) => h.startsWith(monthStr));
    if (idx !== -1) monthIndices[mKey] = idx;
  }

  const seenRowKeys = new Map<string, number>();
  const wpParsedRowsMap = new Map<string, ParsedSuperAdminActualRow[]>();
  let parsedYear = expectedYear;

  for (let r = headerIndex + 1; r < rawLines.length; r++) {
    const line = rawLines[r];
    if (!line.trim()) continue;

    const cells = splitCSVLine(line);
    const rowNum = r + 1;

    const rowYear = yearIdx !== -1 && yearIdx < cells.length ? cells[yearIdx].trim() : expectedYear;
    const rowUnit = unitIdx !== -1 && unitIdx < cells.length ? cells[unitIdx].trim() : '천원';
    const rowWpCode = wpCodeIdx !== -1 && wpCodeIdx < cells.length ? cells[wpCodeIdx].trim() : '';
    const rowWpName = wpNameIdx !== -1 && wpNameIdx < cells.length ? cells[wpNameIdx].trim() : '';
    const rowItemCode = itemCodeIdx !== -1 && itemCodeIdx < cells.length ? cells[itemCodeIdx].trim() : '';
    const rowItemName = itemNameIdx !== -1 && itemNameIdx < cells.length ? cells[itemNameIdx].trim() : '';

    if (rowYear && rowYear !== expectedYear) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '연도',
        errorType: 'MISMATCH',
        errorMessage: `CSV 연도(${rowYear})가 선택한 연도(${expectedYear})와 다릅니다.`,
        guideMessage: `${expectedYear}년 실적 데이터만 업로드 가능합니다.`
      });
    } else if (rowYear) {
      parsedYear = rowYear;
    }

    if (rowUnit && rowUnit !== '천원' && rowUnit !== 'KRW_THOUSAND') {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '단위',
        errorType: 'VALIDATION',
        errorMessage: `CSV 금액 단위가 '${rowUnit}'입니다. 시스템 단위인 '천원'만 허용됩니다.`,
        guideMessage: "단위 셀을 '천원'으로 작성하세요."
      });
    }

    const wpMatch = matchWorkplace(rowWpCode, rowWpName, workplacesList);
    if (wpMatch.error || !wpMatch.workplace) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '사업장',
        errorType: 'VALIDATION',
        errorMessage: wpMatch.error || '사업장 연결 실패',
        guideMessage: '정확한 사업장코드 또는 사업장명을 사용해 주세요.'
      });
      continue;
    }

    const matchedWp = wpMatch.workplace;

    const itemMatch = matchBudgetItem(rowItemCode, rowItemName);
    if (itemMatch.error || !itemMatch.itemDef) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: rowWpCode,
        workplaceName: rowWpName,
        itemCode: rowItemCode,
        itemName: rowItemName,
        errorField: '항목',
        errorType: 'VALIDATION',
        errorMessage: itemMatch.error || '항목 연결 실패',
        guideMessage: '표준 6개 항목 코드/명칭을 사용해 주세요.'
      });
      continue;
    }

    const matchedItemDef = itemMatch.itemDef;

    const dupKey = `${rowYear}_${matchedWp.id}_${matchedItemDef.itemCode}`;
    if (seenRowKeys.has(dupKey)) {
      const prevRowNum = seenRowKeys.get(dupKey)!;
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '중복행',
        errorType: 'DUPLICATE',
        errorMessage: `${matchedWp.name}의 ${matchedItemDef.itemName} 행이 ${prevRowNum}행과 ${rowNum}행에 중복 존재합니다.`,
        guideMessage: '중복 행을 하나로 제거해 주세요.'
      });
      continue;
    }
    seenRowKeys.set(dupKey, rowNum);

    let hasFormula = false;
    cells.forEach((cellVal) => {
      if (containsFormulaInjection(cellVal)) {
        hasFormula = true;
      }
    });

    if (hasFormula) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '수식',
        errorType: 'FORMULA',
        errorMessage: 'CSV 셀에 수식(=, +, @ 등)이 포함되어 업로드가 차단됩니다.',
        guideMessage: '수식을 일반 숫자로 값 붙여넣기 한 후 다시 저장하세요.'
      });
      continue;
    }

    const monthlyActualParsed: Record<string, number | null> = {};
    let monthNegErr = false;

    for (let m = 1; m <= 12; m++) {
      const mKey = String(m).padStart(2, '0');
      const colIdx = monthIndices[mKey];
      if (colIdx !== undefined && colIdx < cells.length) {
        const val = parseNumberOrNull(cells[colIdx]);
        if (val !== null && val < 0) {
          monthNegErr = true;
        }
        monthlyActualParsed[mKey] = val;
      } else {
        monthlyActualParsed[mKey] = null;
      }
    }

    if (monthNegErr) {
      errors.push({
        rowIndex: rowNum,
        year: rowYear,
        workplaceCode: matchedWp.id,
        workplaceName: matchedWp.name,
        itemCode: matchedItemDef.itemCode,
        itemName: matchedItemDef.itemName,
        errorField: '월별실적',
        errorType: 'FORMAT',
        errorMessage: '월별 실적 금액에 음수(-)가 입력되었습니다.',
        guideMessage: '실적 금액은 0 이상 정수/실수만 입력해 주세요.'
      });
      continue;
    }

    const parsedRowObj: ParsedSuperAdminActualRow = {
      rowIndex: rowNum,
      year: rowYear,
      workplaceId: matchedWp.id,
      workplaceName: matchedWp.name,
      itemCode: matchedItemDef.itemCode,
      itemName: matchedItemDef.itemName,
      monthlyActual: monthlyActualParsed,
    };

    if (!wpParsedRowsMap.has(matchedWp.id)) {
      wpParsedRowsMap.set(matchedWp.id, []);
    }
    wpParsedRowsMap.get(matchedWp.id)!.push(parsedRowObj);
  }

  // 사업장별 Diff 산출
  const summaries: WorkplaceBudgetDiffSummary[] = [];

  workplacesList.forEach((wp) => {
    const rows = wpParsedRowsMap.get(wp.id) || [];
    const existingStatus = statusMap[wp.id];
    const existingYearBudget = existingStatus?.budgetManagement?.years?.[expectedYear];
    const existingActualItems: BudgetActualItem[] = existingYearBudget?.actual?.items || [];

    const itemDiffs: ItemDiffDetail[] = [];
    let changedFieldsCount = 0;
    let csvCellCount = 0;
    let csvNumericInputCount = 0;
    let csvBlankCount = 0;
    let csvZeroCount = 0;
    let unchangedCellCount = 0;
    let changedCellCount = 0;

    const wpErrors: string[] = errors.filter((e) => e.workplaceCode === wp.id).map((e) => e.errorMessage);

    const mergedActualItems: BudgetActualItem[] = STANDARD_BUDGET_ITEMS.map((std) => {
      const existingItem = existingActualItems.find((a) => a.itemCode === std.itemCode) || {
        itemCode: std.itemCode,
        monthlyActual: createEmptyMonthlyValues(),
      };

      const csvRow = rows.find((r) => r.itemCode === std.itemCode);

      if (!csvRow) {
        return { ...existingItem };
      }

      const fieldDiffs: ItemDiffDetail['fieldDiffs'] = [];
      const mergedMonthlyActual = { ...existingItem.monthlyActual };

      for (let m = 1; m <= 12; m++) {
        const mKey = String(m).padStart(2, '0');
        const oldVal = normalizeStoredAmount(existingItem.monthlyActual?.[mKey]);
        const newVal = csvRow.monthlyActual[mKey];

        csvCellCount++;
        if (newVal !== null) {
          csvNumericInputCount++;
          if (newVal === 0) csvZeroCount++;
        } else {
          csvBlankCount++;
        }

        let isApplied = false;
        if (newVal !== null) {
          if (mergeMode === 'OVERWRITE') {
            if (oldVal !== newVal) {
              isApplied = true;
            }
          } else {
            // BLANK_ONLY 모드: 기존값이 null이거나 0인 경우 새 유효 숫자로 적용
            if ((oldVal === null || oldVal === 0) && oldVal !== newVal) {
              isApplied = true;
            }
          }
        }

        if (isApplied) {
          fieldDiffs.push({
            fieldName: `${m}월 실적`,
            oldValue: oldVal,
            newValue: newVal,
            status: oldVal === null || oldVal === 0 ? 'NEW' : 'CHANGED',
          });
          changedFieldsCount++;
          changedCellCount++;
          mergedMonthlyActual[mKey] = newVal;
        } else {
          if (newVal !== null && oldVal === newVal) {
            unchangedCellCount++;
          }
        }
      }

      itemDiffs.push({
        itemCode: std.itemCode,
        itemName: std.itemName,
        fieldDiffs,
      });

      return {
        itemCode: std.itemCode,
        monthlyActual: mergedMonthlyActual,
      };
    });

    let wpStatus: WorkplaceBudgetDiffSummary['status'] = 'UNCHANGED';
    if (wpErrors.length > 0) {
      wpStatus = 'ERROR';
    } else if (changedFieldsCount > 0) {
      wpStatus = existingActualItems.length === 0 ? 'NEW' : 'CHANGED';
    }

    summaries.push({
      workplaceId: wp.id,
      workplaceCode: wp.id,
      workplaceName: wp.name,
      region: wp.region || '전국',
      status: wpStatus,
      itemCount: rows.length,
      changedFieldsCount,
      errorCount: wpErrors.length,
      errorMessages: wpErrors,
      itemDiffs,
      mergedItemsActual: mergedActualItems,
      csvCellCount,
      csvNumericInputCount,
      csvBlankCount,
      csvZeroCount,
      unchangedCellCount,
      changedCellCount,
      basisChangedCount: 0,
      prevEstChangedCount: 0,
    });
  });

  return {
    success: errors.length === 0,
    errors,
    summaries,
    totalRowsCount: rawLines.length - headerIndex - 1,
    parsedYear,
  };
}

/**
 * 전사 CSV 검증 및 저장 오류 내역 CSV 내보내기
 */
export function exportSuperAdminErrorCSV(
  errors: BudgetImportValidationError[],
  selectedYear: string,
  type: 'PLAN' | 'ACTUAL'
): string {
  logFunctionCall('budgetCSVHandler.exportSuperAdminErrorCSV', { selectedYear, type, errorCount: errors.length });

  let csv = '\uFEFF';
  csv += `"${getCompanyName()} ${selectedYear}년 전사 예산 ${type === 'PLAN' ? '계획' : '실적'} 일괄 업로드 오류 내역"\n\n`;

  const headers = [
    '원본 행 번호',
    '연도',
    '사업장코드',
    '사업장명',
    '항목코드',
    '항목명',
    '오류 필드',
    '오류 유형',
    '오류 사유',
    '수정 안내'
  ];
  csv += headers.join(',') + '\n';

  errors.forEach((err) => {
    const row = [
      err.rowIndex > 0 ? err.rowIndex : '전체',
      err.year || selectedYear,
      `"${err.workplaceCode}"`,
      `"${err.workplaceName}"`,
      `"${err.itemCode}"`,
      `"${err.itemName}"`,
      `"${err.errorField}"`,
      `"${err.errorType}"`,
      `"${err.errorMessage.replace(/"/g, '""')}"`,
      `"${err.guideMessage.replace(/"/g, '""')}"`
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}
