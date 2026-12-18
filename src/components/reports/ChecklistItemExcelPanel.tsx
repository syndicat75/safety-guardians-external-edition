import { getIndustries } from '../../config/companyBranding';
import React, { useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, RefreshCw, X } from 'lucide-react';
import { collection, doc, getDocFromServer, getDocsFromServer } from 'firebase/firestore';
import { db, auth, runWithTimeout } from '../../utils/firebase';
import { CurrentUser, InspectionRecord } from '../../types';
import { WORKPLACES } from '../../data/workplaces';
import { isUserAdmin } from '../../utils/authHelper';
import { resolveCanonicalInspectionItems, isResultApplicable, normalizeQuestionMaxScore, normalizeEarnedQuestionScore } from '../../utils/inspectionScoring';

type Row = {
  key: string; id: string; workplace: string; siteId: string; date: string;
  division: string; subDivision: string; detailDivision: string; question: string;
  criteria: string; itemId: string; grade: string; maxScore: number; score: number | null;
  sourceFields: string[]; order: number; industry: string;
  comment: string; requirement: string; inspector: string; version: string;
  finalScore: number | null; bonus: number | null; deduction: number | null;
};
const GRADES = ['우수', '보통', '미흡', '미입력', '해당없음'];
// Score-matrix columns are the checklist's own 중분류 (subCategory) as saved with each
// inspection, e.g. '안전보건계획 및 교육', '사이로(상부)'. Columns follow the checklist order
// (대분류 → 문항 번호), so every evaluated item lands in exactly one column.
const DIVISION_RANK = ['안전보건관리체계', '위험요인 파악 및 통제', '안전보건직책자평가', '재해현황'];
const normalizeLabel = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
function resolveField(r: Row): { field: string; basis: string } {
  const sub = normalizeLabel(r.subDivision);
  if (sub) return { field: sub, basis: '중분류' };
  const historical = normalizeLabel(r.sourceFields[0] || '');
  if (historical) return { field: historical, basis: '점검 당시 저장된 중분류' };
  const detail = normalizeLabel(r.detailDivision);
  if (detail) return { field: detail, basis: '소분류(중분류 없음)' };
  return { field: '분류 확인 필요', basis: '중분류 없음' };
}
const fieldName = (r: Row) => resolveField(r).field;
const divisionRank = (division: string) => {
  const d = normalizeLabel(division).replace(/\s/g, '');
  const i = DIVISION_RANK.findIndex(x => x.replace(/\s/g, '') === d);
  return i < 0 ? DIVISION_RANK.length : i;
};
// Common 관리체계 columns first; site-specific hazard columns grouped by industry.
// 업종 정렬 순서 = 회사 설정 업종 목록 순서
const industryRank = (industry: string) => { const order = getIndustries(); const i = order.indexOf(industry); return i < 0 ? order.length : i; };
const compareKeys = (x: number[], y: number[]) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
function orderedFields(rows: Row[]): string[] {
  const meta = new Map<string, number[]>();
  rows.forEach(r => {
    const f = fieldName(r); const rank = divisionRank(r.division);
    const key = [rank, rank === 0 ? 0 : industryRank(r.industry), r.order];
    const cur = meta.get(f);
    if (!cur || compareKeys(key, cur) < 0) meta.set(f, key);
  });
  return Array.from(meta.entries())
    .sort((a, b) => compareKeys(a[1], b[1]) || a[0].localeCompare(b[0], 'ko'))
    .map(([f]) => f);
}
function sourceLabels(record: InspectionRecord) {
  const index = new Map<string, any[]>();
  const add = (obj: any, extraId?: string) => {
    if (!obj || typeof obj !== 'object') return;
    const ids = [obj.id, obj.itemId, obj.questionId, obj.checklistItemId, extraId]
      .filter(v=>v!==undefined && v!==null && String(v).trim()).map(v=>String(v).trim());
    for (const id of new Set(ids)) {
      const list=index.get(id) || []; list.push(obj); index.set(id,list);
    }
  };
  // Historical definitions, not the current editable template, are authoritative.
  for (const list of [record.items, record.checklistSnapshot, record.questionSnapshot]) {
    if (Array.isArray(list)) list.forEach(obj=>add(obj));
  }
  const answers = record.answers;
  if (Array.isArray(answers)) answers.forEach(obj=>add(obj));
  else if (answers && typeof answers==='object') Object.entries(answers).forEach(([id,obj])=>add(obj,id));
  return index;
}
const textLabel = (...values: unknown[]) => values.find((v): v is string => typeof v==='string' && !!v.trim())?.trim() || '';
function historicalFields(item: any, sources: any[]) {
  const all = [item,...sources];
  const middle = all.map(x=>textLabel(x.subDivision,x.middleCategory,x.subCategoryName,x.subCategory,x.subCategoryId)).filter(Boolean);
  const detail = all.map(x=>textLabel(x.detailDivision,x.smallCategory,x.detailCategoryName)).filter(Boolean);
  return {subDivision: middle[0] || '', detailDivision: detail[0] || '', sourceFields: Array.from(new Set([...middle,...detail]))};
}
const finite = (v: unknown) => v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
// Prefer explicitly stored evaluation period; never infer the current year for unknown records.
function matchesPeriod(record: any, year: number, quarter: number) {
  const label = String(record.quarter || '');
  const date = String(record.date || record.inspectionDate || '').match(/^(\d{4})-(\d{2})/);
  const labelYear = label.match(/(?:19|20)\d{2}/);
  const labelQuarter = label.match(/([1-4])\s*분기/) || label.match(/[Qq]\s*([1-4])/) || label.match(/^\s*([1-4])\s*$/);
  const y = Number(record.inspectionYear || labelYear?.[0] || date?.[1]);
  const q = Number(record.inspectionQuarter || labelQuarter?.[1] || (date ? Math.ceil(Number(date[2])/3) : NaN));
  return y === year && q === quarter;
}
function siteKey(record: any) {
  const id = String(record.workplaceId || '').trim();
  const name = String(record.workplaceName || '').trim();
  const site = WORKPLACES.find(w => w.id === id) || WORKPLACES.find(w => w.name === name);
  return site?.id || id || name || '';
}
function itemRows(record: InspectionRecord): Row[] {
  const sources = sourceLabels(record);
  return resolveCanonicalInspectionItems(record).filter(Boolean).map((item, index) => {
    const id = String(item.itemId || item.id || index + 1);
    const division = String(item.division || '');
    const {subDivision, detailDivision, sourceFields} = historicalFields(item, sources.get(id) || []);
    const question = String(item.question || item.itemText || item.title || '');
    const applicable = isResultApplicable(item);
    const grade = !applicable ? '해당없음' : GRADES.slice(0,3).includes(String(item.selectedAnswer)) ? String(item.selectedAnswer) : '미입력';
    return {
      key: JSON.stringify([id, division, subDivision, detailDivision, question]),
      id: record.id, workplace: record.workplaceName || siteKey(record), siteId: siteKey(record),
      industry: String(WORKPLACES.find(w => w.id === siteKey(record))?.industry || (record as any).industry || ''),
      date: record.date || '', division, subDivision, detailDivision, sourceFields, question,
      criteria: item.criteria || '', itemId: id, grade,
      order: finite((item as any).no ?? (item as any).displayNo ?? (item as any).questionNo ?? (item as any).order) ?? index + 1,
      maxScore: normalizeQuestionMaxScore(item),
      score: applicable && grade !== '미입력' ? normalizeEarnedQuestionScore(item) : null,
      comment: item.comment || '', requirement: item.requirement || '',
      inspector: [record.inspectorPrimary, record.inspectorSecondary].filter(Boolean).join(', '),
      version: String(record.questionSetVersionName || record.questionSetVersionId || record.questionSetVersion || ''),
      finalScore: finite(record.finalScore),
      bonus: record.useOfficerBonus === false ? 0 : finite(record.officerBonusScore),
      deduction: record.useDisasterDeduction === false ? 0 : finite(record.deductionScore)
    };
  });
}
export default function ChecklistItemExcelPanel({ currentUser, inspections, year, quarter, onClose }: {
  currentUser: CurrentUser | null; inspections: InspectionRecord[]; year: number; quarter: number; onClose: () => void;
}) {
  const [sites, setSites] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [grades, setGrades] = useState<string[]>([...GRADES]);
  const [search, setSearch] = useState('');
  const [division, setDivision] = useState('');
  const [recordCount, setRecordCount] = useState(0);
  const pending = useRef(false);
  const allowed = Boolean(currentUser && currentUser.isActive !== false && isUserAdmin(currentUser) && currentUser.role !== 'executive_viewer');
  const options = useMemo(() => {
    const map = new Map<string, string>(WORKPLACES.map(w => [w.id, w.name]));
    inspections.filter(r => matchesPeriod(r, year, quarter)).forEach(r => {
      const id = siteKey(r); if (id && !map.has(id)) map.set(id, r.workplaceName || id);
    });
    return Array.from(map, ([id, name]) => ({ id, name }));
  }, [inspections, year, quarter]);
  // Empty sites array means all sites. A separate flag permits an explicit empty selection.
  const [allSites, setAllSites] = useState(true);
  const chosenSites = allSites ? options.map(s => s.id) : sites;
  const questionOptions = useMemo(() => Array.from(new Map(rows.map(r => [r.key, r])).values())
    .sort((a,b) => (a.division + a.subDivision + a.question).localeCompare(b.division + b.subDivision + b.question, 'ko')), [rows]);
  const divisions = useMemo(() => Array.from(new Set(questionOptions.map(r => r.division))).filter(Boolean), [questionOptions]);
  const visibleQuestions = questionOptions.filter(r => (!division || r.division === division) &&
    (r.division + ' ' + r.subDivision + ' ' + r.detailDivision + ' ' + r.question).toLowerCase().includes(search.toLowerCase().trim()));
  const selectedSet = new Set(selected);
  const filtered = rows.filter(r => selectedSet.has(r.key) && grades.includes(r.grade));
  function reset() { setLoaded(false); setRows([]); setSelected([]); setRecordCount(0); setError(''); setDivision(''); setSearch(''); }
  const toggleSite = (id: string) => {
    const list = chosenSites.includes(id) ? chosenSites.filter(x => x !== id) : [...chosenSites, id];
    setAllSites(false); setSites(list); reset();
  };
  const load = async () => {
    if (!allowed || pending.current || !chosenSites.length) return;
    const uid = auth.currentUser?.uid;
    if (!uid || auth.currentUser?.isAnonymous) { setError('Google 로그인 후 다시 조회해 주세요.'); return; }
    pending.current = true; setBusy(true); reset();
    try {
      const checkIdentity = () => { if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다. 다시 조회해 주세요.'); };
      // Only summaries are listed; full documents are read for the requested quarter and sites.
      const summaries = await runWithTimeout(getDocsFromServer(collection(db, 'inspection_summaries')), 15000);
      checkIdentity();
      const selectedSites = new Set(chosenSites);
      const candidates = new Map<string, any>();
      summaries.forEach(snap => {
        const r: any = { ...snap.data(), id: snap.id };
        if (r.status === '완료' && !r.isDeleted && !r.deletedAt && matchesPeriod(r, year, quarter) && (allSites || selectedSites.has(siteKey(r)))) {
          candidates.set(snap.id, r);
        }
      });
      // Include completed legacy records already present in the app list, even if the summary has not been created.
      inspections.forEach(r => {
        if (r.id && r.status === '완료' && !(r as any).isDeleted && matchesPeriod(r, year, quarter) &&
            (allSites || selectedSites.has(siteKey(r))) && !candidates.has(r.id)) candidates.set(r.id, r);
      });
      const entries = Array.from(candidates.entries());
      const output: Row[] = []; const failures: string[] = [];
      let count = 0;
      for (let start = 0; start < entries.length; start += 4) {
        checkIdentity();
        const batch = entries.slice(start, start + 4);
        const results = await Promise.all(batch.map(async ([id, summary]) => {
          try {
            const snap = await runWithTimeout(getDocFromServer(doc(db, 'inspections', id)), 12000);
            checkIdentity();
            if (!snap.exists()) throw new Error('원본 없음');
            const record = { ...snap.data(), id: snap.id } as InspectionRecord;
            if (record.status !== '완료' || (record as any).isDeleted || (record as any).deletedAt ||
                !matchesPeriod(record, year, quarter) || (!allSites && !selectedSites.has(siteKey(record)))) return { data: [] as Row[], skipped: true };
            const data = itemRows(record);
            if (!data.length) throw new Error('평가 문항 원본 없음');
            return { data, skipped: false };
          } catch (e) { return { error: String(summary.workplaceName || id) + ' (' + String(summary.date || id) + ')' }; }
        }));
        checkIdentity();
        for (const r of results) {
          if ('error' in r) failures.push(String(r.error));
          else if (!r.skipped) { output.push(...r.data); count++; }
        }
      }
      if (failures.length) throw new Error('상세 원본 조회 실패 ' + failures.length + '건: ' + failures.join(', ') + '. 누락 방지를 위해 다운로드를 중단했습니다. 다시 조회해 주세요.');
      output.sort((a,b) => a.workplace.localeCompare(b.workplace,'ko') || a.date.localeCompare(b.date));
      setRows(output); setSelected(Array.from(new Set(output.map(r => r.key)))); setRecordCount(count); setLoaded(true);
    } catch (e: any) { setError(e?.message || '평가 원본 조회에 실패했습니다.'); }
    finally { pending.current = false; setBusy(false); }
  };
  const exportExcel = async () => {
    if (!allowed || !loaded || busy || pending.current || !rows.length) return;
    const uid = auth.currentUser?.uid;
    if (!uid || auth.currentUser?.isAnonymous) { setError('다시 로그인해 주세요.'); return; }
    pending.current = true; setBusy(true); setError('');
    try {
      const XLSX = await import('xlsx');
      if (auth.currentUser?.uid !== uid) throw new Error('로그인 계정이 변경되었습니다.');
      const wb = XLSX.utils.book_new();
      const details = [
        ['연도','분기','사업장','사업장 ID','점검일','점검 ID','점검자','문항 ID','대분류','중분류','소분류','평가항목','평가기준','평가결과','최대배점','획득점수','평가의견','개선요구사항','문항 버전'],
        ...filtered.map(r => [year,quarter,r.workplace,r.siteId,r.date,r.id,r.inspector,r.itemId,r.division,r.subDivision,r.detailDivision,r.question,r.criteria,r.grade,r.maxScore,r.score,r.comment,r.requirement,r.version])
      ];
      const group = new Map<string, Row[]>();
      filtered.forEach(r => { const list = group.get(r.key) || []; list.push(r); group.set(r.key, list); });
      const summary = [
        ['문항 ID','대분류','중분류','소분류','평가항목','평가건수','우수','보통','미흡','미입력','해당없음','평가된 문항 배점 합계','획득점수 합계','획득률(%)'],
        ...Array.from(group.values()).map(list => {
          const r = list[0]; const rated = list.filter(x => x.score !== null);
          const max = rated.reduce((n,x) => n+x.maxScore,0); const score = rated.reduce((n,x) => n+(x.score ?? 0),0);
          return [r.itemId,r.division,r.subDivision,r.detailDivision,r.question,list.length,...GRADES.map(g => list.filter(x => x.grade===g).length),max,score,max ? Number((score/max*100).toFixed(2)) : null];
        })
      ];
      const meta = [
        ['분기별 체크리스트 문항 평가 결과',''],
        ['대상 연도',year],['대상 분기',quarter],['대상 사업장',allSites ? '전체' : options.filter(s => chosenSites.includes(s.id)).map(s => s.name).join(', ')],
        ['대상 상태','완료 점검 원본 (동일 사업장 복수 기록도 구분)'],['선택 등급',grades.join(', ')],
        ['조회 원본 수',recordCount],['출력 기록 수',new Set(filtered.map(r=>r.id)).size],['출력 문항 행 수',filtered.length],
        ['기준','점검 당시 저장된 문항 및 답변 기준. 미입력/해당없음은 획득점수 공란. 항목별 획득률은 평가된 문항만 집계.'],
        ['출력 일시',new Date().toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})]
      ];
      const addSheet = (name: string, data: any[][], widths: number[], filter = true) => {
        const ws = XLSX.utils.aoa_to_sheet(data);
        ws['!cols'] = widths.map(wch => ({ wch }));
        if (filter && ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] };
        XLSX.utils.book_append_sheet(wb, ws, name);
      };
      // Matrix: workplaces down, checklist 중분류 across.
      // One completed inspection per row (multiple records at a site are not silently combined).
      // Complete matrix is independent of question/grade filters used for detail sheets.
      const chosen = rows;
      const fields = orderedFields(chosen);
      const records = new Map<string, Row[]>();
      chosen.forEach(r => { const list = records.get(r.id) || []; list.push(r); records.set(r.id,list); });
      const blocks = Array.from(records.values()).sort((a,b)=>industryRank(a[0].industry)-industryRank(b[0].industry) || a[0].workplace.localeCompare(b[0].workplace,'ko',{numeric:true}) || a[0].date.localeCompare(b[0].date) || a[0].id.localeCompare(b[0].id));
      const valuesFor = (list: Row[], field: string, isMax: boolean) => {
        const eligible = list.filter(r => fieldName(r) === field && r.grade !== '해당없음');
        if (!eligible.length) return null;
        if (isMax) return eligible.reduce((n,r)=>n+r.maxScore,0);
        const rated = eligible.filter(r=>r.score !== null);
        return rated.length ? rated.reduce((n,r)=>n+(r.score ?? 0),0) : null;
      };
      const maxRows = blocks.map(list=>fields.map(f=>valuesFor(list,f,true)));
      const maxSummary = fields.map((_,i)=>{
        const values = maxRows.map(row=>row[i]).filter((v):v is number=>v !== null);
        const distinct = Array.from(new Set(values)).sort((a,b)=>a-b);
        return distinct.length === 0 ? null : distinct.length === 1 ? distinct[0] : distinct[0]+'~'+distinct[distinct.length-1];
      });
      const scoreHeaders = ['사업장','점검일',...fields.map((f,i)=>(i+1)+'. '+f),'전체 문항 총계','직책자 가점(참고)','재해 감점(참고)','저장 최종점수(참고)','점검 ID'];
      const maxHeaders = ['사업장','점검일',...fields.map((f,i)=>(i+1)+'. '+f),'적용 배점 총계','점검 ID'];
      const scoreMatrix: any[][] = [scoreHeaders,['만점기준',null,...maxSummary,null,null,null,null,null]];
      const maxMatrix: any[][] = [maxHeaders,['만점기준',null,...maxSummary,null,null]];
      blocks.forEach((list,i)=>{
        const rec=list[0], scores=fields.map(f=>valuesFor(list,f,false)), maxima=maxRows[i];
        scoreMatrix.push([rec.workplace,rec.date,...scores,scores.some(x=>x!==null)?scores.reduce<number>((n,x)=>n+(x??0),0):null,rec.bonus,rec.deduction,rec.finalScore,rec.id]);
        maxMatrix.push([rec.workplace,rec.date,...maxima,maxima.some(x=>x!==null)?maxima.reduce<number>((n,x)=>n+(x??0),0):null,rec.id]);
      });
      const makeMatrix = (name: string, data: any[][], tailWidths: number[]) => {
        const ws = XLSX.utils.aoa_to_sheet(data);
        ws['!cols'] = [ {wch:22},{wch:13},...fields.map(f=>({wch:Math.min(40,Math.max(17,f.length*2+5))})),...tailWidths.map(wch=>({wch})) ];
        // Keep the date cell blank; no merged cell that can shift columns during copy/paste.
        // Include cached numeric totals and Excel formulas referencing only this sheet.
        const totalCol = fields.length+2;
        const end = XLSX.utils.encode_col(totalCol-1);
        for (let row=2;row<data.length;row++) {
          const address=XLSX.utils.encode_cell({r:row,c:totalCol});
          if (typeof data[row][totalCol] === 'number') ws[address]={t:'n',v:data[row][totalCol],f:'SUM(C'+(row+1)+':'+end+(row+1)+')'};
        }
        XLSX.utils.book_append_sheet(wb,ws,name);
      };
      makeMatrix('분야별 점수집계',scoreMatrix,[18,19,19,21,27]);
      makeMatrix('사업장별 만점기준',maxMatrix,[18,27]);
      meta.push(['분야별 집계','전체 평가 원본을 사용합니다. 문항·등급 선택과 무관하게 점검표의 실제 중분류를 모두 열로 표시합니다(대분류·문항 순서). 해당 사업장 점검표에 없는 중분류는 공란입니다. 문항·등급 필터는 상세 및 문항별 집계 시트에만 적용됩니다.']);
      meta.push(['만점기준','전체 문항 중 해당없음을 제외한 원본 배점. 사업장별 상이하면 범위로 표시하며 상세 기준은 사업장별 만점기준 시트를 참조합니다.']);
      meta.push(['분야별 점수','전체 평가등급의 실제 획득점수를 합산. 미입력·해당없음 또는 평가가 없는 분야는 공란. 저장 최종점수와 가·감점은 전체 원본 참고값으로 문항 총계에는 합산하지 않습니다.']);
      // Trace actual category labels to their output columns for transparent reconciliation.
      const mapping = new Map<string, Row[]>();
      rows.forEach(r=>{const key=JSON.stringify([r.division,r.subDivision,r.detailDivision,r.sourceFields,fieldName(r),resolveField(r).basis]);const list=mapping.get(key)||[];list.push(r);mapping.set(key,list);});
      addSheet('분류 매핑 확인', [['원본 대분류','원본 중분류','원본 소분류','추가 원본 분류명','문항 ID(예)','집계 열','매칭 근거','문항 행 수','획득점수 합계'],...Array.from(mapping.values()).map(list=>{const r=list[0];return [r.division,r.subDivision,r.detailDivision,r.sourceFields.join(' / '),r.itemId,fieldName(r),resolveField(r).basis,list.length,list.some(x=>x.score!==null)?list.reduce((n,x)=>n+(x.score??0),0):null];})],[22,28,28,50,18,40,40,14,15]);
      addSheet('항목별 평가내역',details,[9,7,22,13,13,25,20,15,22,22,22,55,55,12,12,12,50,50,18]);
      addSheet('문항별 집계',summary,[15,22,22,22,55,12,10,10,10,10,12,22,18,15]);
      addSheet('조회조건',meta,[27,95],false);
      XLSX.writeFile(wb, year+'년_'+quarter+'분기_체크리스트_항목별평가.xlsx');
    } catch(e:any) { setError(e?.message || '엑셀 생성에 실패했습니다.'); }
    finally { pending.current = false; setBusy(false); }
  };
  if (!allowed) return null;
  return <section className="bg-white border border-emerald-200 rounded-2xl p-5 space-y-4 print:hidden">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h3 className="font-black text-slate-900 flex items-center gap-2"><FileSpreadsheet className="w-5 h-5 text-emerald-600"/> 체크리스트 항목별 엑셀 다운로드</h3>
        <p className="text-xs text-slate-500 mt-1">{year}년 {quarter}분기 · 완료된 정기점검의 실제 평가 원본을 조회합니다. 연도·분기는 상단에서 변경하세요.</p></div>
      <button type="button" disabled={busy} onClick={onClose} className="p-2 border rounded-lg" aria-label="닫기"><X className="w-4 h-4"/></button>
    </div>
    <div className="border rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap gap-2 items-center text-xs font-bold"><span>사업장 선택 ({allSites ? '전체' : chosenSites.length+'개'})</span>
        <button type="button" disabled={busy} onClick={()=>{setAllSites(true);setSites([]);reset();}} className="px-2 py-1 border rounded">전체 선택</button>
        <button type="button" disabled={busy} onClick={()=>{setAllSites(false);setSites([]);reset();}} className="px-2 py-1 border rounded">전체 해제</button></div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 max-h-48 overflow-y-auto text-xs">
        {options.map(s=><label key={s.id} className="flex gap-1.5 items-center"><input type="checkbox" checked={allSites || sites.includes(s.id)} disabled={busy} onChange={()=>toggleSite(s.id)}/>{s.name}</label>)}
      </div>
      <button type="button" disabled={busy || !chosenSites.length} onClick={load} className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold disabled:opacity-50 flex items-center gap-2"><RefreshCw className={'w-4 h-4 '+(busy?'animate-spin':'')}/>{busy?'처리 중…':'평가 문항 조회'}</button>
    </div>
    {error && <p role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">{error}</p>}
    {loaded && <div className="space-y-3">
      <p className="text-xs font-bold text-slate-700">조회 완료: 점검 {recordCount}건 · 문항별 평가 {rows.length}행 · 고유 문항 {questionOptions.length}개</p>
      {rows.length === 0 ? <p className="text-sm text-slate-500">선택한 조건에 완료된 평가 기록이 없습니다.</p> : <>
      <div className="flex flex-wrap items-center gap-3 text-xs"><span className="font-bold">평가결과</span>{GRADES.map(g=><label key={g} className="flex items-center gap-1"><input type="checkbox" disabled={busy} checked={grades.includes(g)} onChange={()=>setGrades(prev=>prev.includes(g)?prev.filter(x=>x!==g):[...prev,g])}/>{g}</label>)}</div>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="대분류" disabled={busy} value={division} onChange={e=>setDivision(e.target.value)} className="border rounded-lg px-2 py-2 text-xs"><option value="">전체 대분류</option>{divisions.map(d=><option key={d} value={d}>{d}</option>)}</select>
        <input aria-label="문항 검색" disabled={busy} placeholder="문항 또는 분류 검색" value={search} onChange={e=>setSearch(e.target.value)} className="border rounded-lg px-3 py-2 text-xs flex-1 min-w-32"/>
        <button type="button" disabled={busy} onClick={()=>setSelected(prev=>Array.from(new Set([...prev,...visibleQuestions.map(r=>r.key)])))} className="px-2 py-2 border rounded-lg text-xs">검색결과 전체 선택</button>
        <button type="button" disabled={busy} onClick={()=>setSelected([])} className="px-2 py-2 border rounded-lg text-xs">전체 해제</button>
      </div>
      <div className="border rounded-xl max-h-72 overflow-y-auto divide-y">
        {visibleQuestions.map(r=><label key={r.key} className="flex gap-2 items-start p-2 text-xs cursor-pointer"><input type="checkbox" disabled={busy} checked={selectedSet.has(r.key)} onChange={()=>setSelected(prev=>prev.includes(r.key)?prev.filter(k=>k!==r.key):[...prev,r.key])}/><span><span className="text-slate-500">{[r.division,r.subDivision,r.detailDivision].filter(Boolean).join(' / ')}</span><br/><strong>{r.question || r.itemId}</strong></span></label>)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-bold text-slate-700">상세 선택 문항 {selected.length}개 · 상세 {filtered.length}행 · 분야별 점수집계는 전체 항목 출력</p>
      <button type="button" disabled={busy || !rows.length} onClick={exportExcel} className="bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-black px-4 py-2 rounded-xl disabled:opacity-50 flex items-center gap-2"><FileSpreadsheet className="w-4 h-4"/> 엑셀(.xlsx) 다운로드 · 전체 분야 점수집계</button></div>
      </>}
    </div>}
  </section>;
}
