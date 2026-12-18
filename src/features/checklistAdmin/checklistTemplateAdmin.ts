/**
 * @file checklistTemplateAdmin.ts
 * @description 평가표(checklist_templates) 관리 공용 로직.
 *  「문항 관리」 화면(ChecklistManager)과 「현장 점검기록」 화면(ChecklistInput)이 같은 코드를 사용합니다.
 *  - CSV 평가항목 해석·검증 (표준 양식: no, majorCategory, subCategory, item, criteria,
 *    excellentScore, normalScore, poorScore, maxScore, required, useYn)
 *  - CSV 행 → ChecklistItem 변환
 *  - 분기 코드 계산 (2026-Q4 → 2027-Q1)
 *  - 신규 점검(분기) 생성: 원본 분기 평가항목 복사 + global_quarters 갱신
 *  - 분기·업종 평가표 저장: checklist_templates/{분기_업종}
 *  쓰기 권한은 Firestore 보안 규칙(checklist_templates: isAdmin())이 서버에서 검증합니다.
 */
import { doc, getDoc, setDoc, Firestore } from 'firebase/firestore';
import { runWithTimeout } from '../../utils/firebase';
import { ChecklistItem } from '../../types';
import { normalizeChecklistOrder } from '../../utils/checklistSyncHelper';
import { formatQuarterToInternal } from '../../config';
import { saveChecklistTemplateToIndexedDB } from '../../utils/checklistTemplateStorage';

/** checklist_templates 문서 ID 규칙 (ChecklistManager / checklistTemplateResolver 와 동일) */
export function encodeTemplateSafeId(str: string): string {
  return str
    .trim()
    .replace(/[\/\\\.?#\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// ---------------------------------------------------------------------------
// 분기 코드
// ---------------------------------------------------------------------------

/** "2026-Q4" → { year: 2026, q: 4 } (형식이 다르면 null) */
export function parseQuarterCode(code: string): { year: number; q: number } | null {
  const m = formatQuarterToInternal(code || '').match(/^(\d{4})-Q([1-4])$/i);
  return m ? { year: Number(m[1]), q: Number(m[2]) } : null;
}
/** 등록된 분기 중 가장 최근 분기 (형식이 맞는 코드만 비교) */
export function latestQuarterCode(list: string[]): string {
  return list.map(c => ({ c, p: parseQuarterCode(c) })).filter(x => x.p)
    .sort((a, b) => (b.p!.year - a.p!.year) || (b.p!.q - a.p!.q))[0]?.c || list[0] || '';
}
/** 다음 분기 코드 (2026-Q4 → 2027-Q1) */
export function nextQuarterCode(code: string): string {
  const p = parseQuarterCode(code);
  const now = new Date();
  if (!p) return `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
  return p.q === 4 ? `${p.year + 1}-Q1` : `${p.year}-Q${p.q + 1}`;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** CSV 행 미리보기 레코드 */
export interface CSVRowPreview {
  csvLineNo: number;
  itemNo: number;
  majorCategory: string;
  subCategory: string;
  item: string;
  criteria: string;
  excellentScore: number;
  normalScore: number;
  poorScore: number;
  maxScore: number;
  required: string;
  useYn: string;
  error?: string;
}

export interface ParsedChecklistCsv {
  rows: CSVRowPreview[];
  stats: { total: number; valid: number; invalid: number };
}

/** 큰따옴표 안의 쉼표·줄바꿈을 지원하는 CSV 행렬 파서 */
export function parseCsvMatrix(csv: string): string[][] {
  const result: string[][] = [];
  let currentRow: string[] = [];
  let currentVal = '';
  let inQuotes = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    const nextChar = csv[i + 1];
    if (char === '"') {
      if (inQuotes && nextChar === '"') { currentVal += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      currentRow.push(currentVal.trim()); currentVal = '';
    } else if (char === '\n' && !inQuotes) {
      currentRow.push(currentVal.trim()); result.push(currentRow); currentRow = []; currentVal = '';
    } else if (char === '\r') {
      if (inQuotes) currentVal += char;
    } else {
      currentVal += char;
    }
  }
  if (currentRow.length > 0 || currentVal.length > 0) {
    currentRow.push(currentVal.trim());
    result.push(currentRow);
  }
  return result;
}

/**
 * 평가항목 CSV 를 해석·검증합니다. 헤더 행은 있어도 되고 없어도 됩니다.
 * 데이터 행이 없으면 Error 를 던집니다.
 */
export function parseChecklistCsv(rawText: string): ParsedChecklistCsv {
  const rows = parseCsvMatrix(rawText || '');
  if (rows.length <= 1) {
    throw new Error('CSV 파일에 유효한 정보 행이 누락되었습니다. 헤더 외 데이터를 1줄 이상 기재해 주십시오.');
  }
  const firstRow = rows[0].map(cell => cell.toLowerCase().trim());
  const hasHeader = firstRow.some(cell =>
    cell.includes('majorcategory') || cell.includes('subcategory') || cell.includes('item') || cell.includes('criteria'));
  const startIndex = hasHeader ? 1 : 0;
  const parsed: CSVRowPreview[] = [];
  let valid = 0;
  let invalid = 0;

  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i];
    if (row.length === 0 || (row.length === 1 && !row[0])) continue;

    const majorCategory = (row[1] || '').trim();
    const subCategory = (row[2] || '').trim();
    const item = (row[3] || '').trim();
    const criteria = (row[4] || '').trim();
    const rawExc = (row[5] || '').trim();
    const rawAvg = (row[6] || '').trim();
    const rawPoor = (row[7] || '').trim();
    const rawMax = (row[8] || '').trim();
    const required = (row[9] || 'Y').trim();
    const useYn = (row[10] || 'Y').trim();
    const parsedNo = parseInt((row[0] || '').trim(), 10);
    const itemNo = Number.isFinite(parsedNo) && parsedNo > 0 ? parsedNo : i - startIndex + 1;

    let errMsg = '';
    if (!majorCategory) errMsg += '대분류(majorCategory)는 필수값입니다. ';
    if (!subCategory) errMsg += '소분류(subCategory)는 필수값입니다. ';
    if (!item) errMsg += '평가항목(item)은 필수값입니다. ';
    if (!criteria) errMsg += '평가기준(criteria)은 필수값입니다. ';
    if (rawExc === '') errMsg += '우수 점수(excellentScore)는 필수값입니다. ';
    if (rawAvg === '') errMsg += '보통 점수(normalScore)는 필수값입니다. ';
    if (rawPoor === '') errMsg += '미흡 점수(poorScore)는 필수값입니다. ';

    const excellentScore = parseInt(rawExc, 10);
    const normalScore = parseInt(rawAvg, 10);
    const poorScore = parseInt(rawPoor, 10);
    let maxScore = parseInt(rawMax, 10);
    if (isNaN(excellentScore)) errMsg += '우수 점수는 유효한 숫자여야 합니다. ';
    if (isNaN(normalScore)) errMsg += '보통 점수는 유효한 숫자여야 합니다. ';
    if (isNaN(poorScore)) errMsg += '미흡 점수는 유효한 숫자여야 합니다. ';
    if (!isNaN(excellentScore) && !isNaN(normalScore) && !isNaN(poorScore)) {
      if (excellentScore < normalScore) errMsg += `우수 점수(${excellentScore})는 보통 점수(${normalScore})보다 크거나 같아야 합니다. `;
      if (normalScore < poorScore) errMsg += `보통 점수(${normalScore})는 미흡 점수(${poorScore})보다 크거나 같아야 합니다. `;
      if (poorScore < 0) errMsg += `미흡 점수(${poorScore})는 0 이상이어야 합니다. `;
    }
    if (rawMax === '' || isNaN(maxScore)) maxScore = isNaN(excellentScore) ? 4 : excellentScore;

    if (errMsg) invalid++; else valid++;
    parsed.push({
      csvLineNo: i + 1,
      itemNo,
      majorCategory,
      subCategory,
      item,
      criteria,
      excellentScore: isNaN(excellentScore) ? 0 : excellentScore,
      normalScore: isNaN(normalScore) ? 0 : normalScore,
      poorScore: isNaN(poorScore) ? 0 : poorScore,
      maxScore,
      required,
      useYn,
      error: errMsg ? errMsg.trim() : undefined,
    });
  }
  return { rows: parsed, stats: { total: parsed.length, valid, invalid } };
}

/** CSV 대분류 표기를 앱 표준 대분류로 맞춥니다. */
function normalizeMajorCategory(raw: string): string {
  const clean = raw.replace(/\s+/g, '');
  if (clean.includes('관리체계')) return '안전보건관리체계';
  if (clean.includes('위험요인')) return '위험요인 파악 및 통제';
  if (clean.includes('직책자') || clean.includes('임원') || clean.includes('책임자')) return '안전보건직책자평가';
  if (clean.includes('재해') || clean.includes('감점')) return '재해현황';
  return raw;
}

/** CSV 미리보기 행 → ChecklistItem (orderOffset 은 기존 문항 뒤에 추가할 때 사용) */
export function csvRowsToChecklistItems(rows: CSVRowPreview[], orderOffset = 0): ChecklistItem[] {
  const stamp = Date.now();
  return rows.map((r, rIdx) => {
    const orderValue = orderOffset + (r.itemNo || rIdx + 1);
    return {
      id: `USR-CSV-${stamp}-${rIdx}`,
      division: normalizeMajorCategory(r.majorCategory),
      subDivision: r.subCategory,
      detailDivision: r.item,
      question: r.item,
      criteria: r.criteria,
      maxScore: r.maxScore,
      scoreOptions: { 우수: r.excellentScore, 보통: r.normalScore, 미흡: r.poorScore },
      selectedAnswer: null,
      comment: '',
      requirement: '',
      no: orderValue,
      displayNo: orderValue,
      questionNo: orderValue,
      sortOrder: orderValue,
      order: orderValue,
      required: r.required === 'Y' || r.required === 'true',
      useYn: r.useYn === 'Y' || r.useYn === 'true',
    } as ChecklistItem;
  });
}

/** CSV 행의 최대 배점 합계 (사용 여부 N 제외) */
export function sumCsvMaxScore(rows: CSVRowPreview[]): number {
  return rows.filter(r => !(r.useYn === 'N' || r.useYn === 'false')).reduce((s, r) => s + (r.maxScore || 0), 0);
}

// ---------------------------------------------------------------------------
// Firestore 쓰기
// ---------------------------------------------------------------------------

/** global_quarters 를 서버에서 다시 읽어 target 을 맨 앞에 합친 뒤 저장합니다. 저장된 목록을 반환합니다. */
export async function addQuarterToGlobalList(db: Firestore, target: string, localQuarters: string[]): Promise<string[]> {
  let serverQuarters: string[] = [];
  try {
    const gq = await runWithTimeout(getDoc(doc(db, 'checklist_templates', 'global_quarters')), 5000);
    if (gq.exists() && Array.isArray(gq.data()?.quarters)) {
      serverQuarters = gq.data()!.quarters.map((q: string) => formatQuarterToInternal(q));
    }
  } catch (_) { /* 로컬 목록으로 진행 */ }
  const updated = Array.from(new Set([target, ...serverQuarters, ...localQuarters])).filter(Boolean);
  await runWithTimeout(setDoc(doc(db, 'checklist_templates', 'global_quarters'), {
    id: 'global_quarters', quarters: updated, updatedAt: new Date().toISOString(),
  }), 5000);
  return updated;
}

export interface CreateNextInspectionResult {
  target: string;
  created: string[];
  skipped: string[];
  missing: string[];
  failed: string[];
  /** 분기 목록이 갱신되었으면 새 목록, 아무것도 만들지 못했으면 null */
  quarters: string[] | null;
}

/**
 * 신규 점검 분기를 생성합니다.
 * - 선택 업종마다 원본 분기의 checklist_templates 평가항목을 복사합니다.
 * - 대상 분기에 이미 평가항목이 있는 업종은 덮어쓰지 않습니다(skipped).
 * - 원본 분기에 평가항목이 없는 업종은 만들지 않습니다(missing).
 * - 하나라도 생성/유지되면 global_quarters 맨 앞에 대상 분기를 추가합니다.
 */
export async function createNextInspection(params: {
  db: Firestore;
  target: string;
  sourceQuarter: string;
  industries: string[];
  actor: string;
  localQuarters: string[];
}): Promise<CreateNextInspectionResult> {
  const { db, target, sourceQuarter, industries, actor, localQuarters } = params;
  const created: string[] = []; const skipped: string[] = []; const missing: string[] = []; const failed: string[] = [];
  for (const industry of industries) {
    try {
      const targetId = encodeTemplateSafeId(`${target}_${industry}`);
      const targetRef = doc(db, 'checklist_templates', targetId);
      const existing = await runWithTimeout(getDoc(targetRef), 5000);
      if (existing.exists() && Array.isArray(existing.data()?.items) && existing.data()!.items.length) { skipped.push(industry); continue; }
      const sourceSnap = await runWithTimeout(getDoc(doc(db, 'checklist_templates', encodeTemplateSafeId(`${sourceQuarter}_${industry}`))), 5000);
      const source = sourceSnap.exists() ? sourceSnap.data() : null;
      if (!source || !Array.isArray(source.items) || !source.items.length) { missing.push(industry); continue; }
      const copiedItems = normalizeChecklistOrder(source.items as ChecklistItem[]);
      const now = new Date().toISOString();
      await runWithTimeout(setDoc(targetRef, {
        id: targetId, quarter: target, industry, items: copiedItems,
        useOfficerBonus: source.useOfficerBonus !== undefined ? source.useOfficerBonus : true,
        useDisasterDeduction: source.useDisasterDeduction !== undefined ? source.useDisasterDeduction : true,
        copiedFromQuarter: sourceQuarter,
        createdAt: now, updatedAt: now, createdBy: actor, updatedBy: actor,
      }), 8000);
      saveChecklistTemplateToIndexedDB({ key: `${target}_${industry}`, safeId: targetId, quarter: target, industry, items: copiedItems, itemCount: copiedItems.length, updatedAt: now }).catch(() => {});
      created.push(`${industry}(${copiedItems.length}문항)`);
    } catch (err) {
      console.error('[NEXT_INSPECTION] industry failed', industry, err);
      failed.push(industry);
    }
  }
  if (!created.length && !skipped.length) return { target, created, skipped, missing, failed, quarters: null };
  const quarters = await addQuarterToGlobalList(db, target, localQuarters);
  return { target, created, skipped, missing, failed, quarters };
}

/**
 * 분기·업종 평가표를 저장합니다 (checklist_templates/{분기_업종}).
 * 기존 문서가 있으면 createdAt·createdBy 와 가점/감점 사용 설정을 유지합니다.
 */
export async function saveQuarterIndustryTemplate(params: {
  db: Firestore;
  quarter: string;
  industry: string;
  items: ChecklistItem[];
  actor: string;
  source?: string;
}): Promise<{ safeId: string; itemCount: number; replacedItemCount: number }> {
  const { db, quarter, industry, actor, source } = params;
  const items = normalizeChecklistOrder(params.items);
  const safeId = encodeTemplateSafeId(`${quarter}_${industry}`);
  const ref = doc(db, 'checklist_templates', safeId);
  const prev = await runWithTimeout(getDoc(ref), 5000);
  const prevData = prev.exists() ? prev.data() : null;
  const now = new Date().toISOString();
  await runWithTimeout(setDoc(ref, {
    id: safeId,
    quarter,
    industry,
    items,
    useOfficerBonus: prevData?.useOfficerBonus !== undefined ? prevData.useOfficerBonus : true,
    useDisasterDeduction: prevData?.useDisasterDeduction !== undefined ? prevData.useDisasterDeduction : true,
    createdAt: prevData?.createdAt || now,
    createdBy: prevData?.createdBy || actor,
    updatedAt: now,
    updatedBy: actor,
    ...(source ? { uploadSource: source } : {}),
  }), 8000);
  saveChecklistTemplateToIndexedDB({ key: `${quarter}_${industry}`, safeId, quarter, industry, items, itemCount: items.length, updatedAt: now }).catch(() => {});
  return { safeId, itemCount: items.length, replacedItemCount: Array.isArray(prevData?.items) ? prevData!.items.length : 0 };
}

/** 대상 분기·업종 평가표 문서에 저장된 문항 수 (없으면 0) */
export async function getQuarterIndustryTemplateCount(db: Firestore, quarter: string, industry: string): Promise<number> {
  const snap = await runWithTimeout(getDoc(doc(db, 'checklist_templates', encodeTemplateSafeId(`${quarter}_${industry}`))), 5000);
  return snap.exists() && Array.isArray(snap.data()?.items) ? snap.data()!.items.length : 0;
}
