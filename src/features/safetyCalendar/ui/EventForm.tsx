/**
 * 일정 등록·수정 양식 (7항 입력 항목 전체)
 * - 권한별 등록 가능 범위: 관리자(전사 공통·사업장·개인) / 사업장 작성 권한자(자기 사업장·개인) / 일반 사용자(개인)
 * - 화면 제한과 별도로 Firestore 보안 규칙이 서버에서 다시 검증합니다.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { Loader2, Paperclip, Trash2, X } from 'lucide-react';
import { storage } from '../../../utils/firebase';
import { SAFETY_DUTY_ROLES } from '../../../constants/safetyDutyRoles';
import {
  CALENDAR_CATEGORIES, CalendarEventDoc, CalendarPriority, COMPANY_TARGET_LABELS, CompanyTargetType, PRIORITY_LABELS,
  RecurrenceRule, SENSITIVE_SUBTYPES, SITE_SUBTYPES, SUBTYPE_DEFAULT_CATEGORY,
} from '../core/types';
import { DEFAULT_OVERDUE_REPEAT_DAYS, DEFAULT_REMINDER_OFFSETS, DAY_MINUTES, REMINDER_PRESETS, defaultKeyFor, reminderLabel } from '../core/reminders';
import { describeRecurrence } from '../core/recurrence';
import { weekdayLabel, weekdayOrdinal, weekday } from '../core/kst';
import {
  CalendarIdentity, RecurringEditMode, activeWorkplaces, loadAccountsForTargeting, resolveTargetSiteIds, saveEvent, saveRecurringEdit, siteNameOf,
} from '../calendarService';
import { CATEGORY_THEME, FONT_STYLE } from './theme';

const MAX_FILE_BYTES = 10 * 1024 * 1024;

interface Props {
  identity: CalendarIdentity;
  initial: CalendarEventDoc;
  previous: CalendarEventDoc | null;
  occurrenceDate?: string;
  onClose: () => void;
  onSaved: (ev: CalendarEventDoc, message: string) => void;
}

const field = 'w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white';
const label = 'block text-xs font-bold text-slate-600 mb-1';

export default function EventForm({ identity, initial, previous, occurrenceDate, onClose, onSaved }: Props) {
  const [ev, setEv] = useState<CalendarEventDoc>(initial);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askMode, setAskMode] = useState(false);
  const [customReminder, setCustomReminder] = useState({ value: 2, unit: 'day' as 'day' | 'hour' | 'minute' });
  const [accounts, setAccounts] = useState<{ id: string; name: string; siteName: string; role: string; dutyRole: string }[]>([]);
  const [accountQuery, setAccountQuery] = useState('');
  const workplaces = useMemo(() => activeWorkplaces(), []);
  const regions = useMemo(() => [...new Set(workplaces.map(w => String(w.region || '')).filter(Boolean))], [workplaces]);
  const set = <K extends keyof CalendarEventDoc>(k: K, v: CalendarEventDoc[K]) => setEv(p => ({ ...p, [k]: v }));
  const isEdit = !!previous;
  const scopes: CalendarEventDoc['scope'][] = identity.isAdmin ? ['company', 'site', 'personal'] : identity.canWriteSite ? ['site', 'personal'] : ['personal'];

  useEffect(() => {
    if (identity.isAdmin && (ev.scope === 'company' || ev.notify.accountIds.length)) loadAccountsForTargeting().then(setAccounts).catch(() => setAccounts([]));
  }, [identity.isAdmin, ev.scope, ev.notify.accountIds.length]);

  const targetSites = ev.scope === 'company' ? resolveTargetSiteIds(ev.targetType || 'all', ev.targetRegions, ev.targetSiteIds) : [];
  const legalNote = ev.category === 'legal_inspection' || (ev.category === 'training' && /법정/.test(ev.title));

  const applyCategoryDefaults = (category: CalendarEventDoc['category']) => {
    const key = defaultKeyFor(category, category === 'legal_inspection' || /법정/.test(ev.title));
    setEv(p => ({ ...p, category, reminderOffsets: [...DEFAULT_REMINDER_OFFSETS[key]], overdueRepeatDays: category === 'legal_inspection' ? DEFAULT_OVERDUE_REPEAT_DAYS : p.overdueRepeatDays }));
  };

  const toggleOffset = (m: number) => set('reminderOffsets', ev.reminderOffsets.includes(m) ? ev.reminderOffsets.filter(x => x !== m) : [...ev.reminderOffsets, m].sort((a, b) => b - a));

  const setRule = (patch: Partial<RecurrenceRule> | null) => {
    if (patch === null) return set('recurrence', null);
    set('recurrence', { freq: 'weekly', interval: 1, ...(ev.recurrence || {}), ...patch } as RecurrenceRule);
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true); setError(null);
    try {
      const added = [];
      for (const f of Array.from(files)) {
        if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name}: 10MB 이하 파일만 첨부할 수 있습니다.`);
        const path = `safety-calendar/${ev.siteId || 'company'}/${ev.id}/${Date.now()}_${f.name.replace(/[^\w.\-가-힣]/g, '_')}`;
        const r = ref(storage, path);
        await uploadBytes(r, f, { contentType: f.type || 'application/octet-stream' });
        added.push({ name: f.name, url: await getDownloadURL(r), size: f.size, contentType: f.type, storagePath: path, uploadedAt: new Date().toISOString() });
      }
      set('attachments', [...ev.attachments, ...added]);
    } catch (e: any) {
      setError(`첨부 업로드 실패: ${e?.code === 'storage/unauthorized' ? '저장소 업로드 권한이 없습니다.' : e?.message || e}`);
    } finally { setUploading(false); }
  };

  const validate = (): string | null => {
    if (!ev.title.trim()) return '일정명을 입력해 주세요.';
    if (!ev.startDate) return '시작일을 입력해 주세요.';
    if (ev.endDate && ev.endDate < ev.startDate) return '종료일은 시작일보다 빠를 수 없습니다.';
    if (!ev.allDay && ev.startDate === ev.endDate && ev.endTime && ev.startTime && ev.endTime < ev.startTime) return '종료 시간은 시작 시간보다 빠를 수 없습니다.';
    if (ev.scope === 'site' && !ev.siteId) return '대상 사업장을 선택해 주세요.';
    if (ev.scope === 'company') {
      if (ev.targetType === 'users' ? !(ev.targetAccountIds || []).length && !(ev.targetDutyRoles || []).length : !targetSites.length) return '적용 대상(사업장·권역·사용자)을 선택해 주세요.';
      if (ev.targetType === 'users' && !(ev.targetAccountIds || []).length && (ev.targetDutyRoles || []).length && !(ev.targetSiteIds || []).length) {
        return '직무 담당자 대상은 적용 사업장을 함께 선택해 주세요 (또는 특정 사용자를 지정).';
      }
    }
    if (ev.recurrence && ev.recurrence.until && ev.recurrence.until < ev.startDate) return '반복 종료일이 시작일보다 빠릅니다.';
    if (!identity.googleLinked && ev.scope !== 'personal' && identity.isAdmin) return '관리자 일정 등록은 Google 계정 인증이 필요합니다. 상단 「클라우드 동기화」로 Google 인증 후 다시 시도해 주세요.';
    return null;
  };

  const doSave = async (mode?: RecurringEditMode) => {
    const msg = validate();
    if (msg) { setError(msg); return; }
    setSaving(true); setError(null);
    try {
      const prepared: CalendarEventDoc = {
        ...ev,
        title: ev.title.trim(),
        siteName: ev.scope === 'company' ? '' : siteNameOf(ev.siteId, ev.siteName),
        endDate: ev.endDate || ev.startDate,
        targetSiteIds: ev.scope === 'company' && ev.targetType !== 'users' ? targetSites : (ev.targetSiteIds || []),
      };
      let saved: CalendarEventDoc;
      if (previous && previous.recurrence && occurrenceDate && mode) saved = await saveRecurringEdit(mode, previous, occurrenceDate, prepared, identity);
      else saved = await saveEvent(prepared, identity, previous, previous ? '일정 수정' : '일정 등록');
      onSaved(saved, previous ? '일정이 수정되었습니다.' : '일정이 등록되었습니다.');
    } catch (e: any) {
      console.error('[SAFETY_CALENDAR_SAVE_FAILED]', e);
      setError(e?.code === 'permission-denied'
        ? '저장 권한이 없습니다. 관리자는 Google 인증 상태를, 사업장 사용자는 소속 사업장과 직무 권한(안전보건관리담당자 등)을 확인해 주세요.'
        : `저장하지 못했습니다: ${e?.message || e}`);
    } finally { setSaving(false); setAskMode(false); }
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (previous?.recurrence && occurrenceDate) { const msg = validate(); if (msg) { setError(msg); return; } setAskMode(true); return; }
    void doSave();
  };

  const filteredAccounts = accounts.filter(a => !accountQuery || `${a.id} ${a.name} ${a.siteName}`.toLowerCase().includes(accountQuery.toLowerCase())).slice(0, 50);
  const rule = ev.recurrence;
  const wdStart = weekday(ev.startDate);

  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/50 flex items-end md:items-center justify-center" role="dialog" aria-modal="true" aria-label="일정 등록" style={FONT_STYLE}>
      <form onSubmit={onSubmit} className="bg-white w-full md:max-w-3xl max-h-[95vh] md:max-h-[90vh] rounded-t-2xl md:rounded-2xl shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <h2 className="text-base font-black text-slate-800">{isEdit ? '일정 수정' : '일정 등록'}</h2>
          <button type="button" onClick={onClose} aria-label="닫기" className="p-1.5 rounded-lg hover:bg-slate-100"><X className="w-5 h-5" /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4 space-y-4">
          {/* 기본 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2"><label className={label}>일정명 *</label><input className={field} value={ev.title} maxLength={120} onChange={e => set('title', e.target.value)} placeholder="예: 3분기 정기 안전점검" /></div>
            <div>
              <label className={label}>등록 범위</label>
              <select className={field} value={ev.scope} disabled={isEdit} onChange={e => {
                const scope = e.target.value as CalendarEventDoc['scope'];
                setEv(p => ({ ...p, scope, siteId: scope === 'company' ? '' : (p.siteId || identity.siteId), category: scope === 'company' ? 'company' : p.category === 'company' ? 'site_self' : p.category, targetType: scope === 'company' ? (p.targetType || 'all') : undefined, notify: { ...p.notify, admins: scope === 'company' } }));
              }}>
                {scopes.map(s => <option key={s} value={s}>{s === 'company' ? '전사 공통 일정 (관리자)' : s === 'site' ? '사업장 일정' : '개인 일정 (본인만)'}</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className={label}>일정 유형 *</label>
              <select className={field} value={ev.category} onChange={e => applyCategoryDefaults(e.target.value as any)}>
                {CALENDAR_CATEGORIES.filter(c => c !== 'improvement_due' || ev.category === c).filter(c => ev.scope === 'company' || c !== 'company').map(c => <option key={c} value={c}>{CATEGORY_THEME[c].label}</option>)}
              </select>
            </div>
            {ev.scope !== 'company' && (
              <div>
                <label className={label}>세부 업무</label>
                <select className={field} value={ev.subType || ''} onChange={e => { const st = e.target.value; set('subType', st); if (st && SUBTYPE_DEFAULT_CATEGORY[st]) applyCategoryDefaults(SUBTYPE_DEFAULT_CATEGORY[st]); }}>
                  <option value="">선택 안 함</option>
                  {SITE_SUBTYPES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            )}
            {ev.scope === 'site' && (
              <div>
                <label className={label}>대상 사업장 *</label>
                {identity.isAdmin && !isEdit ? (
                  <select className={field} value={ev.siteId} onChange={e => setEv(p => ({ ...p, siteId: e.target.value, siteName: siteNameOf(e.target.value) }))}>
                    <option value="">사업장 선택</option>
                    {workplaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                ) : <input className={field} value={siteNameOf(ev.siteId, ev.siteName)} disabled />}
              </div>
            )}
          </div>
          {ev.subType && SENSITIVE_SUBTYPES.includes(ev.subType) && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">개인 건강·측정 관련 일정입니다. 잠금화면 푸시에는 일정명·세부내용이 표시되지 않습니다. 개인정보는 첨부·상세내용에 입력하지 마세요.</p>
          )}

          {/* 전사 공통 대상 */}
          {ev.scope === 'company' && (
            <fieldset className="border border-purple-200 bg-purple-50/40 rounded-xl p-3 space-y-2">
              <legend className="text-xs font-black text-purple-800 px-1">적용 대상</legend>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(COMPANY_TARGET_LABELS) as CompanyTargetType[]).map(t => (
                  <button type="button" key={t} onClick={() => set('targetType', t)}
                    className={`px-2.5 py-1 rounded-full text-xs font-bold border ${ev.targetType === t ? 'bg-purple-600 text-white border-purple-600' : 'bg-white text-purple-800 border-purple-200'}`}>{COMPANY_TARGET_LABELS[t]}</button>
                ))}
              </div>
              {ev.targetType === 'region' && (
                <div className="flex flex-wrap gap-2">{regions.map(r => (
                  <label key={r} className="text-xs flex items-center gap-1"><input type="checkbox" checked={(ev.targetRegions || []).includes(r)} onChange={e => set('targetRegions', e.target.checked ? [...(ev.targetRegions || []), r] : (ev.targetRegions || []).filter(x => x !== r))} />{r}</label>
                ))}</div>
              )}
              {(ev.targetType === 'site' || ev.targetType === 'multi' || ev.targetType === 'users') && (
                <div className="max-h-36 overflow-y-auto grid grid-cols-2 md:grid-cols-3 gap-1 bg-white rounded-lg border border-slate-200 p-2">
                  {workplaces.map(w => (
                    <label key={w.id} className="text-xs flex items-center gap-1">
                      <input type={ev.targetType === 'site' ? 'radio' : 'checkbox'} name="target-site" checked={(ev.targetSiteIds || []).includes(w.id)}
                        onChange={e => set('targetSiteIds', ev.targetType === 'site' ? [w.id] : e.target.checked ? [...(ev.targetSiteIds || []), w.id] : (ev.targetSiteIds || []).filter(x => x !== w.id))} />
                      {w.name}
                    </label>
                  ))}
                </div>
              )}
              {ev.targetType === 'users' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <div>
                    <p className={label}>직무 담당자 (선택한 사업장의 해당 직무)</p>
                    <div className="flex flex-wrap gap-2">{SAFETY_DUTY_ROLES.filter(r => r.value !== 'generalUser').map(r => (
                      <label key={r.value} className="text-xs flex items-center gap-1"><input type="checkbox" checked={(ev.targetDutyRoles || []).includes(r.value)} onChange={e => set('targetDutyRoles', e.target.checked ? [...(ev.targetDutyRoles || []), r.value] : (ev.targetDutyRoles || []).filter(x => x !== r.value))} />{r.label}</label>
                    ))}</div>
                  </div>
                  <div>
                    <p className={label}>특정 사용자</p>
                    <input className={field} placeholder="아이디·이름·사업장 검색" value={accountQuery} onChange={e => setAccountQuery(e.target.value)} />
                    <div className="max-h-28 overflow-y-auto mt-1 bg-white border border-slate-200 rounded-lg p-1">
                      {filteredAccounts.map(a => (
                        <label key={a.id} className="text-xs flex items-center gap-1 py-0.5"><input type="checkbox" checked={(ev.targetAccountIds || []).includes(a.id)} onChange={e => set('targetAccountIds', e.target.checked ? [...(ev.targetAccountIds || []), a.id] : (ev.targetAccountIds || []).filter(x => x !== a.id))} />{a.name} ({a.id}) · {a.siteName}</label>
                      ))}
                      {!accounts.length && <p className="text-[11px] text-slate-400 p-1">사용자 목록을 불러오는 중이거나 조회 권한이 없습니다.</p>}
                    </div>
                  </div>
                </div>
              )}
              <p className="text-[11px] text-purple-900">
                {ev.targetType === 'users' ? `지정 사용자 ${(ev.targetAccountIds || []).length}명` : `적용 사업장 ${targetSites.length}곳`} · 사업장별 확인·완료 현황은 각각 관리되며, 한 사업장의 완료가 다른 사업장에 영향을 주지 않습니다.
              </p>
            </fieldset>
          )}

          {/* 일시 */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 items-end">
            <label className="col-span-2 md:col-span-1 text-xs font-bold text-slate-600 flex items-center gap-1.5 pb-2"><input type="checkbox" checked={ev.allDay} onChange={e => set('allDay', e.target.checked)} />종일 일정</label>
            <div><label className={label}>시작일 *</label><input type="date" className={field} value={ev.startDate} onChange={e => setEv(p => ({ ...p, startDate: e.target.value, endDate: !p.endDate || p.endDate < e.target.value ? e.target.value : p.endDate }))} /></div>
            {!ev.allDay && <div><label className={label}>시작 시간</label><input type="time" className={field} value={ev.startTime} onChange={e => set('startTime', e.target.value)} /></div>}
            <div><label className={label}>종료일</label><input type="date" className={field} value={ev.endDate} min={ev.startDate} onChange={e => set('endDate', e.target.value)} /></div>
            {!ev.allDay && <div><label className={label}>종료 시간</label><input type="time" className={field} value={ev.endTime} onChange={e => set('endTime', e.target.value)} /></div>}
          </div>

          {/* 상세 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div><label className={label}>담당 부서</label><input className={field} value={ev.department || ''} onChange={e => set('department', e.target.value)} /></div>
            <div><label className={label}>담당자</label><input className={field} value={ev.assigneeName || ''} onChange={e => set('assigneeName', e.target.value)} /></div>
            <div><label className={label}>장소</label><input className={field} value={ev.location || ''} onChange={e => set('location', e.target.value)} /></div>
          </div>
          <div><label className={label}>세부 내용</label><textarea className={field} rows={3} value={ev.description || ''} onChange={e => set('description', e.target.value)} /></div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2"><label className={label}>관련 법령</label><input className={field} value={ev.legalReference || ''} onChange={e => set('legalReference', e.target.value)} placeholder="예: 산업안전보건법 제29조" /></div>
            <div><label className={label}>중요도</label>
              <select className={field} value={ev.priority} onChange={e => set('priority', e.target.value as CalendarPriority)}>
                {(Object.keys(PRIORITY_LABELS) as CalendarPriority[]).map(p => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5"><input type="checkbox" checked={ev.mandatory} onChange={e => set('mandatory', e.target.checked)} />필수 이행 일정</label>
            {isEdit && (
              <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">진행 상태
                <select className="border border-slate-300 rounded px-1.5 py-0.5" value={ev.status === 'cancelled' ? 'scheduled' : ev.status} onChange={e => set('status', e.target.value as any)}>
                  <option value="scheduled">예정</option><option value="in_progress">진행중</option>
                  {ev.scope !== 'company' && <option value="completed">완료</option>}
                </select>
              </label>
            )}
          </div>
          {legalNote && <p className="text-[11px] text-orange-900 bg-orange-50 border border-orange-200 rounded-lg px-3 py-2">법정 안전검사·법정교육의 실제 주기는 「사업장 현황 › 법정 안전검사·교육」에 등록된 원본 데이터를 기준으로 자동 표시됩니다. 이 화면에서는 법정 주기를 자동 생성하지 않으니, 필요한 경우 원본 업무에 등록해 주세요.</p>}

          {/* 반복 */}
          <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2">
            <legend className="text-xs font-black text-slate-700 px-1">반복</legend>
            <div className="flex flex-wrap gap-2 items-center">
              <select className="border border-slate-300 rounded-lg px-2 py-1 text-sm" value={rule ? rule.freq : 'none'} onChange={e => e.target.value === 'none' ? setRule(null) : setRule({ freq: e.target.value as any, interval: 1, byWeekday: e.target.value === 'weekly' ? [wdStart] : undefined, monthlyMode: 'dayOfMonth' })}>
                <option value="none">반복 안 함</option><option value="daily">매일</option><option value="weekly">매주 (요일 지정)</option><option value="monthly">매월</option>
                <option value="quarterly">분기별</option><option value="semiannual">반기별</option><option value="yearly">매년</option><option value="custom">사용자 지정</option>
              </select>
              {rule?.freq === 'custom' && (<>
                <input type="number" min={1} max={366} className="w-16 border border-slate-300 rounded-lg px-2 py-1 text-sm" value={rule.interval} onChange={e => setRule({ interval: Math.max(1, Number(e.target.value) || 1) })} />
                <select className="border border-slate-300 rounded-lg px-2 py-1 text-sm" value={rule.customUnit || 'day'} onChange={e => setRule({ customUnit: e.target.value as any })}>
                  <option value="day">일마다</option><option value="week">주마다</option><option value="month">개월마다</option><option value="year">년마다</option>
                </select>
              </>)}
            </div>
            {rule && (rule.freq === 'weekly' || (rule.freq === 'custom' && rule.customUnit === 'week')) && (
              <div className="flex gap-1">{[1, 2, 3, 4, 5, 6, 0].map(d => (
                <button type="button" key={d} onClick={() => { const cur = rule.byWeekday || []; setRule({ byWeekday: cur.includes(d) ? cur.filter(x => x !== d) : [...cur, d] }); }}
                  className={`w-8 h-8 rounded-full text-xs font-bold border ${(rule.byWeekday || []).includes(d) ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white border-slate-300'}`}>{weekdayLabel(d)}</button>
              ))}</div>
            )}
            {rule && ['monthly', 'quarterly', 'semiannual', 'yearly'].includes(rule.freq) && (
              <div className="flex flex-wrap gap-3 text-xs">
                <label className="flex items-center gap-1"><input type="radio" checked={rule.monthlyMode !== 'nthWeekday'} onChange={() => setRule({ monthlyMode: 'dayOfMonth' })} />매 {Number(ev.startDate.slice(8))}일 (말일 초과 시 말일)</label>
                <label className="flex items-center gap-1"><input type="radio" checked={rule.monthlyMode === 'nthWeekday'} onChange={() => setRule({ monthlyMode: 'nthWeekday', nthWeek: weekdayOrdinal(ev.startDate) > 4 ? -1 : weekdayOrdinal(ev.startDate), nthWeekday: wdStart })} />n번째 요일</label>
                {rule.monthlyMode === 'nthWeekday' && (<>
                  <select className="border border-slate-300 rounded px-1" value={rule.nthWeek ?? 1} onChange={e => setRule({ nthWeek: Number(e.target.value) })}>
                    {[1, 2, 3, 4, -1].map(n => <option key={n} value={n}>{n === -1 ? '마지막' : `${n}번째`}</option>)}
                  </select>
                  <select className="border border-slate-300 rounded px-1" value={rule.nthWeekday ?? wdStart} onChange={e => setRule({ nthWeekday: Number(e.target.value) })}>
                    {[1, 2, 3, 4, 5, 6, 0].map(d => <option key={d} value={d}>{weekdayLabel(d)}요일</option>)}
                  </select>
                </>)}
              </div>
            )}
            {rule && (
              <div className="flex flex-wrap gap-3 text-xs items-center">
                <label className="flex items-center gap-1">종료일 <input type="date" className="border border-slate-300 rounded px-1 py-0.5" value={rule.until || ''} min={ev.startDate} onChange={e => setRule({ until: e.target.value || null, count: e.target.value ? null : rule.count })} /></label>
                <label className="flex items-center gap-1">또는 반복 횟수 <input type="number" min={1} max={500} className="w-16 border border-slate-300 rounded px-1 py-0.5" value={rule.count || ''} onChange={e => setRule({ count: Number(e.target.value) || null, until: Number(e.target.value) ? null : rule.until })} />회</label>
                <span className="text-slate-500">→ {describeRecurrence(rule, ev.startDate)}</span>
              </div>
            )}
          </fieldset>

          {/* 알림 */}
          <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2">
            <legend className="text-xs font-black text-slate-700 px-1">알림 (복수 선택)</legend>
            <div className="flex flex-wrap gap-1.5">
              {REMINDER_PRESETS.map(p => {
                const disabled = p.minutes > 0 && p.minutes < DAY_MINUTES && ev.allDay;
                return (
                  <button type="button" key={p.minutes} disabled={disabled} onClick={() => toggleOffset(p.minutes)} title={disabled ? '시간 지정 일정에서만 사용할 수 있습니다' : ''}
                    className={`px-2 py-1 rounded-full text-[11px] font-bold border disabled:opacity-30 ${ev.reminderOffsets.includes(p.minutes) ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-300'}`}>{p.label}</button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              사용자 지정
              <input type="number" min={1} max={365} className="w-16 border border-slate-300 rounded px-1 py-0.5" value={customReminder.value} onChange={e => setCustomReminder(c => ({ ...c, value: Math.max(1, Number(e.target.value) || 1) }))} />
              <select className="border border-slate-300 rounded px-1 py-0.5" value={customReminder.unit} onChange={e => setCustomReminder(c => ({ ...c, unit: e.target.value as any }))}>
                <option value="day">일 전</option><option value="hour">시간 전</option><option value="minute">분 전</option>
              </select>
              <button type="button" className="px-2 py-0.5 rounded bg-slate-100 font-bold" onClick={() => {
                const m = customReminder.unit === 'day' ? customReminder.value * DAY_MINUTES : customReminder.unit === 'hour' ? customReminder.value * 60 : customReminder.value;
                if (!ev.reminderOffsets.includes(m)) set('reminderOffsets', [...ev.reminderOffsets, m].sort((a, b) => b - a));
              }}>추가</button>
              <span className="text-slate-500">선택됨: {ev.reminderOffsets.map(reminderLabel).join(', ') || '없음'}</span>
            </div>
            <p className="text-[11px] text-slate-500">일 단위 알림은 해당일 오전 8시(한국시간) 이후 발송됩니다. 시간 단위(1시간·30분·10분 전) 알림은 서버 발송 주기 설정에 따라 지연되거나 생략될 수 있습니다.</p>
            {(ev.mandatory || ev.category === 'legal_inspection') && (
              <label className="text-xs flex items-center gap-1.5">기한초과 시
                <select className="border border-slate-300 rounded px-1 py-0.5" value={ev.overdueRepeatDays} onChange={e => set('overdueRepeatDays', Number(e.target.value))}>
                  <option value={0}>재알림 안 함</option><option value={1}>매일</option><option value={3}>3일마다</option><option value={7}>7일마다</option>
                </select> 재알림 (완료 처리 시 자동 중지)
              </label>
            )}
            {ev.scope !== 'personal' && (
              <div className="flex flex-wrap gap-3 text-xs pt-1 border-t border-slate-100">
                <span className="font-bold text-slate-600">알림 대상</span>
                <label className="flex items-center gap-1"><input type="checkbox" checked={ev.notify.siteUsers} onChange={e => set('notify', { ...ev.notify, siteUsers: e.target.checked })} />대상 사업장 사용자</label>
                {identity.isAdmin && <label className="flex items-center gap-1"><input type="checkbox" checked={ev.notify.admins} onChange={e => set('notify', { ...ev.notify, admins: e.target.checked })} />전사 관리자</label>}
                <span className="text-slate-500">직무 제한:</span>
                {SAFETY_DUTY_ROLES.filter(r => r.value !== 'generalUser').map(r => (
                  <label key={r.value} className="flex items-center gap-1"><input type="checkbox" checked={ev.notify.dutyRoles.includes(r.value)} onChange={e => set('notify', { ...ev.notify, dutyRoles: e.target.checked ? [...ev.notify.dutyRoles, r.value] : ev.notify.dutyRoles.filter(x => x !== r.value) })} />{r.label}</label>
                ))}
              </div>
            )}
          </fieldset>

          {/* 첨부 */}
          <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2">
            <legend className="text-xs font-black text-slate-700 px-1">첨부파일</legend>
            <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer ${uploading ? 'opacity-50' : 'hover:bg-slate-50'}`}>
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Paperclip className="w-3.5 h-3.5" />}{uploading ? '업로드 중…' : '파일 선택 (10MB 이하)'}
              <input type="file" multiple className="hidden" disabled={uploading} onChange={e => { void upload(e.target.files); e.target.value = ''; }} />
            </label>
            {ev.attachments.map((a, i) => (
              <div key={a.url + i} className="flex items-center gap-2 text-xs">
                <a href={a.url} target="_blank" rel="noreferrer" className="text-indigo-700 underline truncate">{a.name}</a>
                <button type="button" aria-label={`${a.name} 첨부 제거`} onClick={() => set('attachments', ev.attachments.filter((_, k) => k !== i))}><Trash2 className="w-3.5 h-3.5 text-slate-400 hover:text-red-600" /></button>
              </div>
            ))}
          </fieldset>

          {isEdit && previous && (
            <p className="text-[11px] text-slate-500">등록: {previous.createdByName} · {previous.createdAt?.slice(0, 16).replace('T', ' ')} / 최종 수정: {previous.updatedByName} · {previous.updatedAt?.slice(0, 16).replace('T', ' ')} (UTC)</p>
          )}
          {error && <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-200">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-bold bg-slate-100 hover:bg-slate-200">닫기</button>
          <button type="submit" disabled={saving || uploading} className="px-4 py-2 rounded-lg text-sm font-bold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 inline-flex items-center gap-1.5">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}{saving ? '저장 중…' : '저장'}
          </button>
        </div>
      </form>
      {askMode && (
        <div className="fixed inset-0 z-[70] bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-sm space-y-3 shadow-2xl" style={FONT_STYLE}>
            <h3 className="font-black text-slate-800">반복 일정 수정 범위</h3>
            <p className="text-xs text-slate-500">{occurrenceDate} 회차를 수정합니다.</p>
            {([['this', '이 일정만 수정'], ['following', '이 일정 및 이후 전체 수정'], ['all', '전체 반복 일정 수정']] as [RecurringEditMode, string][]).map(([m, l]) => (
              <button key={m} type="button" disabled={saving} onClick={() => void doSave(m)} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-bold hover:bg-indigo-50 text-left">{l}</button>
            ))}
            <button type="button" onClick={() => setAskMode(false)} className="w-full text-xs text-slate-500 py-1">취소</button>
          </div>
        </div>
      )}
    </div>
  );
}
