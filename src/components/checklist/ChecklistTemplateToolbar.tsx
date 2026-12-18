/**
 * @file ChecklistTemplateToolbar.tsx
 * @description 「현장 점검기록」 화면의 관리자용 평가표 도구.
 *  - 신규 점검 생성 (예: 2027년 1분기) : 원본 분기 평가항목을 업종별로 복사하고 분기 목록 맨 앞에 추가
 *  - 업종별 표준 CSV 양식 다운로드 / 빈 양식 다운로드
 *  - 평가표 CSV 업로드 (또는 표준 양식 바로 등록) → 미리보기·검증 → checklist_templates/{분기_업종} 저장
 *  로직은 「문항 관리」 화면과 같은 공용 모듈(features/checklistAdmin)을 사용하며,
 *  저장 권한은 Firestore 보안 규칙(checklist_templates 쓰기: 관리자)이 서버에서 다시 검증합니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Download, Upload, Plus, X, FileCheck, AlertTriangle, RefreshCw } from 'lucide-react';
import { db } from '../../utils/firebase';
import { APP_CONFIG, formatQuarterToDisplay } from '../../config';
import { getCurrentSession } from '../../utils/authHelper';
import { logEvent } from '../../utils/logger';
import { resolveChecklistTemplate } from '../../utils/checklistTemplateResolver';
import { STANDARD_CSV_HEADER, decodeCsvBuffer, findStandardTemplate } from '../../config/standardChecklistTemplates';
import {
  CSVRowPreview, parseChecklistCsv, csvRowsToChecklistItems, sumCsvMaxScore,
  parseQuarterCode, latestQuarterCode, nextQuarterCode, createNextInspection,
  saveQuarterIndustryTemplate, getQuarterIndustryTemplateCount,
} from '../../features/checklistAdmin/checklistTemplateAdmin';

interface Props {
  quartersList: string[];
  /** 현재 화면에서 선택된 점검 분기 (CSV 저장 대상) */
  quarter: string;
  /** 현재 선택된 사업장의 업종 (없으면 첫 업종) */
  defaultIndustry?: string;
  /** 새 분기 목록이 저장되었을 때 (createdQuarter: 새로 만든 분기) */
  onQuartersChanged: (quarters: string[], createdQuarter: string) => void;
  /** 분기·업종 평가표가 저장되었을 때 */
  onTemplateSaved: (quarter: string, industry: string) => void;
}

interface CsvPreviewState {
  fileName: string;
  quarter: string;
  industry: string;
  rows: CSVRowPreview[];
  stats: { total: number; valid: number; invalid: number };
  existingCount: number | null;
}

const btn = 'h-9 px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 border transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer';

function downloadHref(href: string, name: string) {
  const a = document.createElement('a');
  a.href = href;
  a.setAttribute('download', name);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export default function ChecklistTemplateToolbar({ quartersList, quarter, defaultIndustry, onQuartersChanged, onTemplateSaved }: Props) {
  const industries = APP_CONFIG.INDUSTRIES as readonly string[];
  const [industry, setIndustry] = useState<string>(defaultIndustry && industries.includes(defaultIndustry) ? defaultIndustry : industries[0]);
  useEffect(() => {
    if (defaultIndustry && industries.includes(defaultIndustry)) setIndustry(defaultIndustry);
  }, [defaultIndustry]);

  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<CsvPreviewState | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // 신규 점검 생성
  const [showNext, setShowNext] = useState(false);
  const [nextYear, setNextYear] = useState<number>(new Date().getFullYear());
  const [nextQ, setNextQ] = useState<number>(1);
  const [nextSource, setNextSource] = useState<string>('');
  const [nextIndustries, setNextIndustries] = useState<string[]>([...industries]);
  const [isCreating, setIsCreating] = useState(false);

  const actor = () => getCurrentSession()?.id || 'unknown';
  const std = findStandardTemplate(industry);

  // ------------------------------------------------------------------ 양식
  const handleDownloadStandard = () => {
    if (std) downloadHref(std.path, std.downloadName);
  };
  const handleDownloadBlank = () => {
    const blob = new Blob(['﻿' + STANDARD_CSV_HEADER + '\n'], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    downloadHref(url, '평가항목_업로드_양식.csv');
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ------------------------------------------------------------------ CSV
  const openPreview = async (text: string, fileName: string) => {
    if (!quarter) { alert('먼저 평가 점검 분기를 선택해 주세요.'); return; }
    let parsed;
    try {
      parsed = parseChecklistCsv(text);
    } catch (err: any) {
      alert(`CSV 파일을 해석하지 못했습니다:\n${err?.message || err}`);
      return;
    }
    setPreview({ fileName, quarter, industry, rows: parsed.rows, stats: parsed.stats, existingCount: null });
    try {
      const count = await getQuarterIndustryTemplateCount(db, quarter, industry);
      setPreview(p => (p && p.quarter === quarter && p.industry === industry ? { ...p, existingCount: count } : p));
    } catch (_) {
      setPreview(p => (p ? { ...p, existingCount: -1 } : p));
    }
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => openPreview(decodeCsvBuffer(ev.target?.result as ArrayBuffer), file.name);
    reader.readAsArrayBuffer(file);
  };

  const handleLoadStandard = async () => {
    if (!std) return;
    try {
      const res = await fetch(std.path, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await openPreview(decodeCsvBuffer(await res.arrayBuffer()), std.downloadName);
    } catch (err: any) {
      alert(`표준 양식을 불러오지 못했습니다: ${err?.message || err}`);
    }
  };

  const handleSaveCsv = async () => {
    if (!preview) return;
    if (preview.stats.invalid > 0) { alert('오류가 있는 행이 있습니다. CSV를 수정한 뒤 다시 업로드해 주세요.'); return; }
    if (!preview.rows.length) { alert('저장할 문항이 없습니다.'); return; }
    const label = `${formatQuarterToDisplay(preview.quarter)} · ${preview.industry}`;
    const replaceMsg = preview.existingCount && preview.existingCount > 0
      ? `\n\n이미 저장된 평가표(${preview.existingCount}문항)를 이 CSV(${preview.rows.length}문항)로 교체합니다.\n이미 작성된 점검기록은 작성 당시 문항으로 고정되어 있어 바뀌지 않습니다.`
      : '';
    if (!window.confirm(`${label} 평가표를 저장합니다.${replaceMsg}\n\n계속하시겠습니까?`)) return;

    setIsSaving(true);
    try {
      const items = csvRowsToChecklistItems(preview.rows);
      const result = await saveQuarterIndustryTemplate({
        db, quarter: preview.quarter, industry: preview.industry, items, actor: actor(), source: `csv:${preview.fileName}`,
      });
      logEvent('TEMPLATE', `CSV template saved from INPUT: ${result.safeId} (${result.itemCount} items)`);

      // 실제 현장 점검에 적용되는 평가표를 다시 확인 (활성 문항 버전이 있으면 그것이 우선)
      let note = '';
      try {
        const resolved = await resolveChecklistTemplate({ db, quarter: preview.quarter, industry: preview.industry, forceRefresh: true, allowInitialFallback: false });
        if (resolved.source === 'scoped_question_version') {
          note = `\n\n주의: 이 분기·업종에는 「문항 버전관리」의 활성 버전(${resolved.templateName}, ${resolved.itemCount}문항)이 있어 현장 점검에는 그 버전이 우선 적용됩니다.`;
        } else {
          note = `\n\n현장 점검 적용 평가표: ${resolved.itemCount}문항`;
        }
      } catch (_) { /* 확인 실패는 저장 결과에 영향 없음 */ }

      alert(`${label} 평가표가 저장되었습니다. (${result.itemCount}문항, 최대 ${sumCsvMaxScore(preview.rows)}점)${note}`);
      const saved = { quarter: preview.quarter, industry: preview.industry };
      setPreview(null);
      onTemplateSaved(saved.quarter, saved.industry);
    } catch (err: any) {
      const msg = String(err?.code || err?.message || err);
      alert(msg.includes('permission')
        ? '저장 권한이 없습니다. 관리자 계정으로 로그인했는지 확인해 주세요.'
        : `평가표 저장에 실패했습니다: ${err?.message || err}`);
    } finally {
      setIsSaving(false);
    }
  };

  // ------------------------------------------------------------------ 신규 점검
  const openNext = () => {
    const latest = latestQuarterCode(quartersList);
    const next = parseQuarterCode(nextQuarterCode(latest));
    if (next) { setNextYear(next.year); setNextQ(next.q); }
    setNextSource(latest);
    setNextIndustries([...industries]);
    setShowNext(true);
  };

  const handleCreateNext = async () => {
    const target = `${nextYear}-Q${nextQ}`;
    const targetLabel = formatQuarterToDisplay(target);
    if (!nextSource) { alert('평가항목을 복사할 원본 분기를 선택해 주세요.'); return; }
    if (!nextIndustries.length) { alert('업종을 1개 이상 선택해 주세요.'); return; }
    if (quartersList.includes(target)) { alert(`이미 등록된 점검 분기입니다. (${targetLabel})`); return; }
    if (!window.confirm(`${targetLabel} 신규 점검을 생성합니다.\n\n원본: ${formatQuarterToDisplay(nextSource)}\n업종: ${nextIndustries.join(', ')}\n\n생성 후 ${targetLabel}이(가) 현장 점검의 기본 분기가 됩니다. 계속하시겠습니까?`)) return;
    setIsCreating(true);
    try {
      const r = await createNextInspection({ db, target, sourceQuarter: nextSource, industries: nextIndustries, actor: actor(), localQuarters: quartersList });
      if (!r.quarters) {
        alert(`${targetLabel} 신규 점검을 만들지 못했습니다.\n\n원본 분기에 평가항목 없음: ${r.missing.join(', ') || '-'}\n저장 실패: ${r.failed.join(', ') || '-'}\n\n분기 목록은 변경하지 않았습니다.`);
        return;
      }
      logEvent('TEMPLATE', `Created next inspection quarter ${target} from INPUT: created=${r.created.join(',')} skipped=${r.skipped.join(',')} missing=${r.missing.join(',')}`);
      setShowNext(false);
      onQuartersChanged(r.quarters, target);
      alert(`${targetLabel} 신규 점검이 생성되었습니다.\n\n생성: ${r.created.join(', ') || '-'}\n이미 있어 유지: ${r.skipped.join(', ') || '-'}\n원본 없음(미생성): ${r.missing.join(', ') || '-'}${r.failed.length ? '\n저장 실패: ' + r.failed.join(', ') : ''}${r.missing.length ? '\n\n원본이 없는 업종은 이 화면의 「평가표 CSV 업로드」 또는 「표준 양식 등록」으로 평가표를 저장하세요.' : ''}`);
    } catch (err: any) {
      const msg = String(err?.code || err?.message || err);
      alert(msg.includes('permission')
        ? '신규 점검 생성 권한이 없습니다. 관리자 계정으로 로그인했는지 확인해 주세요.'
        : `신규 점검 생성 중 오류가 발생했습니다: ${err?.message || err}`);
    } finally {
      setIsCreating(false);
    }
  };

  const years = Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 1 + i);
  const errorRows = preview ? preview.rows.filter(r => r.error) : [];

  return (
    <div id="checklist-template-toolbar" className="border border-indigo-200 bg-indigo-50/40 rounded-xl p-4 space-y-3">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
        <div>
          <span className="text-[10px] font-black text-indigo-600 uppercase tracking-wider block">관리자 · 평가표 관리</span>
          <p className="text-[12px] text-slate-600 font-medium">
            신규 점검(분기)을 만들거나, <strong>{formatQuarterToDisplay(quarter) || '선택 분기'}</strong> 평가표를 업종별 CSV로 등록합니다.
          </p>
        </div>
        <button id="btn-input-create-next-inspection" type="button" onClick={openNext} disabled={isCreating}
          className={`${btn} bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700`}>
          <Plus className="w-3.5 h-3.5" /> 신규 점검 생성
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="select-template-industry" className="text-xs font-bold text-slate-600">업종</label>
        <select id="select-template-industry" value={industry} onChange={e => setIndustry(e.target.value)}
          className="h-9 px-2 border border-slate-200 rounded-lg bg-white text-xs font-bold text-slate-800">
          {industries.map(i => <option key={i} value={i}>{i}</option>)}
        </select>
        <button id="btn-input-download-standard-csv" type="button" onClick={handleDownloadStandard} disabled={!std}
          title={std ? `${std.basis} 기준 ${std.itemCount}문항 · ${std.totalMaxScore}점` : '이 업종은 등록된 표준 양식이 없습니다'}
          className={`${btn} bg-white border-slate-200 text-slate-700 hover:bg-slate-50`}>
          <Download className="w-3.5 h-3.5" /> 표준 양식 다운로드
        </button>
        <button id="btn-input-download-blank-csv" type="button" onClick={handleDownloadBlank}
          className={`${btn} bg-white border-slate-200 text-slate-700 hover:bg-slate-50`}>
          <Download className="w-3.5 h-3.5" /> 빈 양식
        </button>
        <button id="btn-input-upload-csv" type="button" onClick={() => fileRef.current?.click()} disabled={!quarter}
          className={`${btn} bg-white border-indigo-300 text-indigo-700 hover:bg-indigo-50`}>
          <Upload className="w-3.5 h-3.5" /> 평가표 CSV 업로드
        </button>
        <button id="btn-input-load-standard-csv" type="button" onClick={handleLoadStandard} disabled={!std || !quarter}
          className={`${btn} bg-white border-indigo-300 text-indigo-700 hover:bg-indigo-50`}>
          <FileCheck className="w-3.5 h-3.5" /> 표준 양식 등록
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={handleFile} />
        {!std && <span className="text-[11px] text-amber-700 font-bold">{industry}: 등록된 표준 양식 없음 (빈 양식 사용)</span>}
      </div>

      {/* CSV 미리보기 */}
      {preview && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="input-csv-preview-title">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
            <div className="p-4 border-b flex items-start justify-between gap-3">
              <div>
                <h3 id="input-csv-preview-title" className="font-extrabold text-slate-900">평가표 CSV 미리보기</h3>
                <p className="text-xs text-slate-500 mt-0.5">{preview.fileName}</p>
              </div>
              <button type="button" onClick={() => setPreview(null)} className="p-1.5 rounded hover:bg-slate-100" aria-label="닫기"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-4 space-y-3 overflow-auto text-sm">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                <div className="bg-slate-50 rounded-lg p-2"><span className="text-slate-500 block">저장 대상</span><strong>{formatQuarterToDisplay(preview.quarter)} · {preview.industry}</strong></div>
                <div className="bg-slate-50 rounded-lg p-2"><span className="text-slate-500 block">문항</span><strong>{preview.stats.total}개 (오류 {preview.stats.invalid})</strong></div>
                <div className="bg-slate-50 rounded-lg p-2"><span className="text-slate-500 block">최대 배점 합계</span><strong>{sumCsvMaxScore(preview.rows)}점</strong></div>
                <div className="bg-slate-50 rounded-lg p-2"><span className="text-slate-500 block">기존 저장 평가표</span>
                  <strong>{preview.existingCount === null ? '확인 중…' : preview.existingCount < 0 ? '확인 실패' : preview.existingCount === 0 ? '없음' : `${preview.existingCount}문항 (교체됨)`}</strong></div>
              </div>
              {errorRows.length > 0 && (
                <div className="border border-rose-200 bg-rose-50 rounded-lg p-3 text-xs text-rose-800 space-y-1">
                  <strong className="flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> 오류 행 {errorRows.length}개 — 수정 후 다시 업로드해 주세요.</strong>
                  {errorRows.slice(0, 20).map(r => <div key={r.csvLineNo}>{r.csvLineNo}행: {r.error}</div>)}
                </div>
              )}
              <div className="overflow-auto border rounded-lg">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr><th className="p-1.5 text-left">no</th><th className="p-1.5 text-left">대분류</th><th className="p-1.5 text-left">중분류</th><th className="p-1.5 text-left">평가항목</th><th className="p-1.5">우수/보통/미흡</th><th className="p-1.5">배점</th></tr>
                  </thead>
                  <tbody>
                    {preview.rows.slice(0, 50).map(r => (
                      <tr key={r.csvLineNo} className={`border-t ${r.error ? 'bg-rose-50' : ''}`}>
                        <td className="p-1.5">{r.itemNo}</td><td className="p-1.5">{r.majorCategory}</td><td className="p-1.5">{r.subCategory}</td>
                        <td className="p-1.5">{r.item}</td><td className="p-1.5 text-center">{r.excellentScore}/{r.normalScore}/{r.poorScore}</td><td className="p-1.5 text-center">{r.maxScore}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {preview.rows.length > 50 && <p className="p-2 text-[11px] text-slate-500">… 외 {preview.rows.length - 50}개 문항</p>}
              </div>
            </div>
            <div className="p-4 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setPreview(null)} className={`${btn} bg-white border-slate-200 text-slate-700`}>취소</button>
              <button id="btn-input-save-csv-template" type="button" onClick={handleSaveCsv}
                disabled={isSaving || preview.stats.invalid > 0 || preview.existingCount === null}
                className={`${btn} bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700`}>
                {isSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileCheck className="w-3.5 h-3.5" />} 평가표 저장
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 신규 점검 생성 */}
      {showNext && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="input-next-inspection-title">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md">
            <div className="p-4 border-b flex items-start justify-between">
              <div>
                <h3 id="input-next-inspection-title" className="font-extrabold text-slate-900">신규 점검 생성</h3>
                <p className="text-xs text-slate-500 mt-0.5">원본 분기 평가항목을 업종별로 복사해 새 점검 분기를 만듭니다.</p>
              </div>
              <button type="button" onClick={() => setShowNext(false)} className="p-1.5 rounded hover:bg-slate-100" aria-label="닫기"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-4 space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs font-bold text-slate-600">연도
                  <select id="select-input-next-year" value={nextYear} onChange={e => setNextYear(Number(e.target.value))} className="mt-1 w-full h-9 border rounded-lg px-2">
                    {years.map(y => <option key={y} value={y}>{y}년</option>)}
                  </select>
                </label>
                <label className="text-xs font-bold text-slate-600">분기
                  <select id="select-input-next-quarter" value={nextQ} onChange={e => setNextQ(Number(e.target.value))} className="mt-1 w-full h-9 border rounded-lg px-2">
                    {[1, 2, 3, 4].map(q => <option key={q} value={q}>{q}분기</option>)}
                  </select>
                </label>
              </div>
              <label className="block text-xs font-bold text-slate-600">평가항목 원본 분기
                <select id="select-input-next-source" value={nextSource} onChange={e => setNextSource(e.target.value)} className="mt-1 w-full h-9 border rounded-lg px-2">
                  {quartersList.map(q => <option key={q} value={q}>{formatQuarterToDisplay(q)}</option>)}
                </select>
              </label>
              <div>
                <span className="text-xs font-bold text-slate-600">업종</span>
                <div className="mt-1 flex flex-wrap gap-3">
                  {industries.map(i => (
                    <label key={i} className="text-xs flex items-center gap-1">
                      <input type="checkbox" checked={nextIndustries.includes(i)}
                        onChange={e => setNextIndustries(prev => e.target.checked ? industries.filter(x => x === i || prev.includes(x)) : prev.filter(x => x !== i))} />
                      {i}
                    </label>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-slate-500">대상 분기에 이미 평가표가 있는 업종은 덮어쓰지 않습니다. 원본에 평가표가 없는 업종은 생성 후 CSV로 등록하세요.</p>
            </div>
            <div className="p-4 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNext(false)} className={`${btn} bg-white border-slate-200 text-slate-700`}>취소</button>
              <button id="btn-input-confirm-next-inspection" type="button" onClick={handleCreateNext} disabled={isCreating}
                className={`${btn} bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700`}>
                {isCreating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} {formatQuarterToDisplay(`${nextYear}-Q${nextQ}`)} 생성
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
