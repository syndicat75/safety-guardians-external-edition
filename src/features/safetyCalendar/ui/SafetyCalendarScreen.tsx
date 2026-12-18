/**
 * 안전보건캘린더 메인 화면
 * 월간·주간·일간·연간·목록 보기, 현황 카드, 필터·검색, 일정 등록·상세, 관리자 현황, 출력·내보내기
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, BarChart3, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, Download, FileSpreadsheet, FileText,
  Filter, Loader2, Plus, Printer, RefreshCw, Scale, Search, Star, X,
} from 'lucide-react';
import { auth } from '../../../utils/firebase';
import { CurrentUser } from '../../../types';
import { CALENDAR_CATEGORIES, CalendarCategory, CalendarDisplayStatus, CalendarEventDoc, CalendarItem, STATUS_LABELS } from '../core/types';
import { addDays, addMonths, endOfMonth, formatDateKo, kstDateKey, startOfMonth, startOfWeek } from '../core/kst';
import { activeWorkplaces, emptyEvent, resolveIdentity } from '../calendarService';
import { CalendarData, notifyCalendarChanged, summaryRange, useCalendarData } from './useCalendarData';
import { SUMMARY_LABELS, SummaryKey, overlapsRange, summaryPredicate } from './alerts';
import { useCalendarAlerts } from './NotificationCenter';
import { DayView, ListView, MonthView, ViewMode, WeekView, YearView } from './CalendarViews';
import EventForm from './EventForm';
import EventDetail from './EventDetail';
import AdminDashboard from './AdminDashboard';
import { exportExcel, exportIcs, exportPdf, printSchedule } from './exporters';
import { CATEGORY_THEME, FONT_STYLE } from './theme';

export const DEEPLINK_KEY = 'sg_calendar_deeplink';
export const OPEN_EVENT = 'sg-calendar-open';

interface Props {
  currentUser: CurrentUser;
  onOpenSource: (item: CalendarItem) => void;
}

type ScopeFilter = 'all' | 'company' | 'site' | 'personal' | 'linked';

function viewRange(view: ViewMode, cursor: string): [string, string] {
  switch (view) {
    case 'month': { const s = startOfWeek(startOfMonth(cursor)); return [s, addDays(s, 41)]; }
    case 'week': { const s = startOfWeek(cursor); return [s, addDays(s, 6)]; }
    case 'day': return [cursor, cursor];
    case 'year': return [`${cursor.slice(0, 4)}-01-01`, `${cursor.slice(0, 4)}-12-31`];
    case 'list': return [startOfMonth(cursor), endOfMonth(cursor)];
  }
}

const SUMMARY_ICONS: Record<SummaryKey, React.ComponentType<{ className?: string }>> = {
  today: CalendarDays, week: CalendarDays, month: CalendarDays, due7: Clock, legal30: Scale, overdue: AlertTriangle, completed: CheckCircle2, unread: Star,
};

export default function SafetyCalendarScreen({ currentUser, onOpenSource }: Props) {
  const fbUid = auth.currentUser?.uid || '';
  const identity = useMemo(() => resolveIdentity(currentUser), [fbUid, currentUser?.id, currentUser?.siteId, (currentUser as any)?.activeMembershipSiteId, currentUser?.role, (currentUser as any)?.safetyDutyRole]);
  const today = kstDateKey();
  const [view, setView] = useState<ViewMode>(() => (typeof window !== 'undefined' && window.innerWidth < 768 ? 'list' : 'month'));
  const [tab, setTab] = useState<'calendar' | 'admin'>('calendar');
  const [cursor, setCursor] = useState(today);
  const [search, setSearch] = useState('');
  const [siteFilter, setSiteFilter] = useState('');
  const [regionFilter, setRegionFilter] = useState('');
  const [industryFilter, setIndustryFilter] = useState('');
  const [categories, setCategories] = useState<CalendarCategory[]>([]);
  const [statusFilter, setStatusFilter] = useState<CalendarDisplayStatus | ''>('');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [summaryFilter, setSummaryFilter] = useState<SummaryKey | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [selected, setSelected] = useState<CalendarItem | null>(null);
  const [form, setForm] = useState<{ initial: CalendarEventDoc; previous: CalendarEventDoc | null; occurrenceDate?: string } | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [vs, ve] = viewRange(view, cursor);
  const [ss, se] = summaryRange(today);
  const rangeStart = vs < ss ? vs : ss;
  const rangeEnd = ve > se ? ve : se;
  const { data, loading, error, reload } = useCalendarData(identity, currentUser, rangeStart, rangeEnd);
  const alertState = useCalendarAlerts(currentUser);

  const workplaces = useMemo(() => activeWorkplaces(), []);
  const regions = useMemo(() => [...new Set(workplaces.map(w => String(w.region || '')).filter(Boolean))], [workplaces]);
  const industries = useMemo(() => [...new Set(workplaces.map(w => String(w.industry || '')).filter(Boolean))], [workplaces]);
  const wpById = useMemo(() => new Map(workplaces.map(w => [w.id, w])), [workplaces]);

  // 딥링크 (푸시 알림 클릭·알림센터)
  const consumeDeeplink = useCallback(() => {
    try {
      const raw = sessionStorage.getItem(DEEPLINK_KEY);
      if (!raw) return;
      sessionStorage.removeItem(DEEPLINK_KEY);
      const d = JSON.parse(raw);
      if (d?.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) setCursor(d.date);
      if (d?.item) { setPendingKey(String(d.item)); setTab('calendar'); }
    } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    consumeDeeplink();
    window.addEventListener(OPEN_EVENT, consumeDeeplink);
    return () => window.removeEventListener(OPEN_EVENT, consumeDeeplink);
  }, [consumeDeeplink]);
  useEffect(() => {
    if (!pendingKey || !data) return;
    const hit = data.items.find(i => i.key === pendingKey);
    if (hit) { setSelected(hit); setPendingKey(null); }
    else if (!loading) { setToast({ ok: false, text: '알림의 일정을 찾을 수 없습니다. 완료·취소되었거나 조회 권한이 없을 수 있습니다.' }); setPendingKey(null); }
  }, [pendingKey, data, loading]);

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t); }, [toast]);

  const matchesSite = useCallback((i: CalendarItem, ev?: CalendarEventDoc) => {
    if (!siteFilter && !regionFilter && !industryFilter) return true;
    const sites = i.scope === 'company' && !i.targetId && ev ? (ev.targetSiteIds || []) : [i.siteId];
    return sites.some(s => {
      if (siteFilter && s !== siteFilter) return false;
      const w = wpById.get(s);
      if (regionFilter && String(w?.region || '') !== regionFilter) return false;
      if (industryFilter && String(w?.industry || '') !== industryFilter) return false;
      return true;
    });
  }, [siteFilter, regionFilter, industryFilter, wpById]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const sp = summaryFilter && summaryFilter !== 'unread' ? summaryPredicate(summaryFilter) : null;
    const unreadKeys = summaryFilter === 'unread' ? new Set(alertState.unreadImportant.map(a => a.item?.key).filter(Boolean)) : null;
    return data.items.filter(i => {
      const ev = i.eventId ? data.events.get(i.eventId) : undefined;
      if (!matchesSite(i, ev)) return false;
      if (categories.length && !categories.includes(i.category)) return false;
      if (statusFilter && i.status !== statusFilter) return false;
      if (scopeFilter !== 'all') {
        if (scopeFilter === 'linked' ? i.origin !== 'linked' : i.origin !== 'manual' || i.scope !== scopeFilter) return false;
      }
      if (sp && !sp(i)) return false;
      if (unreadKeys && !unreadKeys.has(i.key)) return false;
      if (q && !`${i.title} ${i.siteName} ${i.description || ''} ${i.location || ''} ${i.assigneeName || ''} ${i.legalReference || ''} ${i.subType || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data, search, matchesSite, categories, statusFilter, scopeFilter, summaryFilter, alertState.unreadImportant]);

  const summaryCounts = useMemo(() => {
    const base = (data?.items || []).filter(i => matchesSite(i, i.eventId ? data?.events.get(i.eventId) : undefined));
    const out = {} as Record<SummaryKey, number>;
    (Object.keys(SUMMARY_LABELS) as SummaryKey[]).forEach(k => { out[k] = k === 'unread' ? alertState.unreadImportant.length : base.filter(summaryPredicate(k)).length; });
    return out;
  }, [data, matchesSite, alertState.unreadImportant.length]);

  if (!identity) return null;
  if (!identity.uid) {
    return <div className="p-6 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl" style={FONT_STYLE}>클라우드 인증이 확인되지 않아 안전보건캘린더를 불러올 수 없습니다. 상단의 「클라우드 동기화」로 인증한 뒤 다시 열어 주세요.</div>;
  }

  const move = (dir: -1 | 1) => setCursor(c => view === 'month' || view === 'list' ? addMonths(c, dir) : view === 'week' ? addDays(c, dir * 7) : view === 'day' ? addDays(c, dir) : addMonths(c, dir * 12));
  const title = view === 'year' ? `${cursor.slice(0, 4)}년` : view === 'day' ? formatDateKo(cursor) : view === 'week' ? `${startOfWeek(cursor).replace(/-/g, '.')} ~ ${addDays(startOfWeek(cursor), 6).slice(5).replace('-', '.')}` : `${cursor.slice(0, 4)}년 ${Number(cursor.slice(5, 7))}월`;
  const visibleItems = filtered.filter(i => overlapsRange(i, vs, ve) || (summaryFilter !== null));
  const companyStrip = filtered.filter(i => i.origin === 'manual' && i.scope === 'company' && i.startDate <= ve && i.endDate >= vs && i.status !== 'cancelled');

  const openCreate = (date = cursor) => {
    const scope = identity.canWriteSite && !identity.isAdmin ? 'site' : identity.isAdmin ? 'company' : 'personal';
    setForm({ initial: emptyEvent(identity, scope, date < today ? today : date), previous: null });
  };
  const onChanged = (text: string) => { setToast({ ok: true, text }); setSelected(null); notifyCalendarChanged(); };
  const exportTitle = `안전보건일정_${siteFilter ? wpById.get(siteFilter)?.name || siteFilter : identity.isAdmin ? '전사' : identity.siteName}_${view === 'year' ? cursor.slice(0, 4) : cursor.slice(0, 7)}`;
  const exportItems = () => filtered.filter(i => overlapsRange(i, vs, ve));
  const doExport = async (kind: 'print' | 'pdf' | 'xlsx' | 'ics') => {
    setExporting(true);
    try {
      const items = exportItems();
      const subtitle = `조회 기간 ${vs} ~ ${ve} · ${items.length}건 · 출력 ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`;
      if (kind === 'print') printSchedule(exportTitle, subtitle, items);
      else if (kind === 'pdf') await exportPdf(exportTitle, subtitle, items);
      else if (kind === 'xlsx') await exportExcel(exportTitle, items);
      else exportIcs(exportTitle, items);
    } catch (e: any) { setToast({ ok: false, text: `내보내기 실패: ${e?.message || e}` }); } finally { setExporting(false); }
  };

  const sel = 'border border-slate-300 rounded-lg px-2 py-1.5 text-xs bg-white';
  const activeFilterCount = [siteFilter, regionFilter, industryFilter, statusFilter, scopeFilter !== 'all' ? scopeFilter : ''].filter(Boolean).length + categories.length;

  return (
    <div className="space-y-3 pb-10" style={FONT_STYLE}>
      {/* 상단 도구 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-slate-300 overflow-hidden bg-white">
          {([['month', '월간'], ['week', '주간'], ['day', '일간'], ['year', '연간'], ['list', '목록']] as [ViewMode, string][]).map(([v, l]) => (
            <button key={v} type="button" onClick={() => { setView(v); setTab('calendar'); }} className={`px-2.5 md:px-3 py-1.5 text-xs font-bold ${view === v && tab === 'calendar' ? 'bg-indigo-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>{l}</button>
          ))}
        </div>
        <button type="button" onClick={() => setCursor(kstDateKey())} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">오늘</button>
        <div className="flex items-center">
          <button type="button" onClick={() => move(-1)} aria-label="이전" className="p-1.5 rounded-lg hover:bg-slate-100"><ChevronLeft className="w-5 h-5" /></button>
          <span className="text-sm md:text-base font-black text-slate-800 min-w-[120px] text-center">{title}</span>
          <button type="button" onClick={() => move(1)} aria-label="다음" className="p-1.5 rounded-lg hover:bg-slate-100"><ChevronRight className="w-5 h-5" /></button>
        </div>
        <input type="month" aria-label="연월 선택" className={sel} value={cursor.slice(0, 7)} onChange={e => e.target.value && setCursor(`${e.target.value}-01`)} />
        <input type="date" aria-label="날짜 선택" className={sel} value={cursor} onChange={e => e.target.value && setCursor(e.target.value)} />
        <div className="relative flex-1 min-w-[160px]">
          <Search className="w-4 h-4 absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className="w-full border border-slate-300 rounded-lg pl-8 pr-2 py-1.5 text-xs" placeholder="일정명·사업장·담당자·법령 검색" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <button type="button" onClick={() => setShowFilters(s => !s)} className={`px-3 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 ${activeFilterCount ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-300 bg-white'}`}><Filter className="w-3.5 h-3.5" />필터{activeFilterCount ? ` ${activeFilterCount}` : ''}</button>
        <button type="button" onClick={() => void reload(true)} aria-label="새로고침" className="p-1.5 rounded-lg border border-slate-300 bg-white"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
        <details className="relative">
          <summary className="list-none cursor-pointer px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold inline-flex items-center gap-1">{exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}출력</summary>
          <div className="absolute right-0 mt-1 z-30 bg-white border border-slate-200 rounded-xl shadow-xl p-1 w-44">
            <button type="button" onClick={() => void doExport('print')} className="w-full text-left px-2 py-1.5 text-xs hover:bg-slate-50 rounded inline-flex items-center gap-1.5"><Printer className="w-3.5 h-3.5" />인쇄</button>
            <button type="button" onClick={() => void doExport('pdf')} className="w-full text-left px-2 py-1.5 text-xs hover:bg-slate-50 rounded inline-flex items-center gap-1.5"><FileText className="w-3.5 h-3.5" />PDF 저장</button>
            <button type="button" onClick={() => void doExport('xlsx')} className="w-full text-left px-2 py-1.5 text-xs hover:bg-slate-50 rounded inline-flex items-center gap-1.5"><FileSpreadsheet className="w-3.5 h-3.5" />Excel 다운로드</button>
            <button type="button" onClick={() => void doExport('ics')} className="w-full text-left px-2 py-1.5 text-xs hover:bg-slate-50 rounded inline-flex items-center gap-1.5"><CalendarDays className="w-3.5 h-3.5" />ICS (외부 캘린더)</button>
            <p className="px-2 pt-1 text-[10px] text-slate-400">현재 보기 기간·필터 기준</p>
          </div>
        </details>
        {identity.isAdmin && <button type="button" onClick={() => setTab(t => t === 'admin' ? 'calendar' : 'admin')} className={`px-3 py-1.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 ${tab === 'admin' ? 'bg-purple-600 text-white border-purple-600' : 'border-purple-300 text-purple-800 bg-white'}`}><BarChart3 className="w-3.5 h-3.5" />관리자 현황</button>}
        <button type="button" onClick={() => openCreate()} className="ml-auto px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold inline-flex items-center gap-1 hover:bg-indigo-700"><Plus className="w-4 h-4" />일정 등록</button>
      </div>

      {showFilters && (
        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="flex flex-wrap gap-2 items-center">
            {identity.isAdmin ? (<>
              <select className={sel} value={siteFilter} onChange={e => setSiteFilter(e.target.value)} aria-label="사업장">
                <option value="">전체 사업장</option>{workplaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              <select className={sel} value={regionFilter} onChange={e => setRegionFilter(e.target.value)} aria-label="권역"><option value="">전체 권역</option>{regions.map(r => <option key={r}>{r}</option>)}</select>
              <select className={sel} value={industryFilter} onChange={e => setIndustryFilter(e.target.value)} aria-label="업종"><option value="">전체 업종</option>{industries.map(r => <option key={r}>{r}</option>)}</select>
            </>) : <span className="text-xs font-bold text-slate-600">사업장: {identity.siteName}</span>}
            <select className={sel} value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)} aria-label="상태"><option value="">전체 상태</option>{(Object.keys(STATUS_LABELS) as CalendarDisplayStatus[]).map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}</select>
            <select className={sel} value={scopeFilter} onChange={e => setScopeFilter(e.target.value as ScopeFilter)} aria-label="구분">
              <option value="all">전체 구분</option><option value="company">전사 공통 일정</option><option value="site">사업장 일정</option><option value="personal">개인 일정</option><option value="linked">기존 업무 자동 연동</option>
            </select>
            <button type="button" onClick={() => { setSiteFilter(''); setRegionFilter(''); setIndustryFilter(''); setStatusFilter(''); setScopeFilter('all'); setCategories([]); setSummaryFilter(null); setSearch(''); }} className="text-xs font-bold text-slate-500 hover:text-slate-800">필터 초기화</button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {CALENDAR_CATEGORIES.map(c => {
              const t = CATEGORY_THEME[c]; const Icon = t.icon; const on = categories.includes(c);
              return <button key={c} type="button" onClick={() => setCategories(cs => on ? cs.filter(x => x !== c) : [...cs, c])} className={`inline-flex items-center gap-1 px-2 py-1 rounded-full border text-[11px] font-bold ${on ? t.chip + ' ring-2 ring-offset-1 ring-indigo-400' : 'bg-white border-slate-200 text-slate-600'}`}><span className={`w-2 h-2 rounded-full ${t.dot}`} /><Icon className="w-3 h-3" />{t.label}</button>;
            })}
          </div>
        </div>
      )}

      {/* 현황 카드 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2">
        {(Object.keys(SUMMARY_LABELS) as SummaryKey[]).map(k => {
          const Icon = SUMMARY_ICONS[k]; const on = summaryFilter === k;
          const danger = (k === 'overdue' || k === 'unread') && summaryCounts[k] > 0;
          return (
            <button key={k} type="button" onClick={() => { setSummaryFilter(on ? null : k); if (!on) { setView('list'); setTab('calendar'); } }}
              className={`text-left rounded-xl border p-2.5 transition ${on ? 'border-indigo-500 ring-2 ring-indigo-300 bg-indigo-50' : danger ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
              <p className="text-[11px] font-bold text-slate-500 flex items-center gap-1"><Icon className="w-3.5 h-3.5" />{SUMMARY_LABELS[k]}</p>
              <p className={`text-xl font-black ${danger ? 'text-red-700' : 'text-slate-800'}`}>{data ? summaryCounts[k] : '–'}</p>
            </button>
          );
        })}
      </div>
      {summaryFilter && (
        <div className="flex items-center gap-2 text-xs font-bold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-1.5">
          「{SUMMARY_LABELS[summaryFilter]}」 {filtered.length}건 표시 중
          <button type="button" onClick={() => setSummaryFilter(null)} className="ml-auto inline-flex items-center gap-0.5"><X className="w-3.5 h-3.5" />해제</button>
        </div>
      )}

      {(error || !!data?.errors.length) && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <p className="font-bold">일부 일정을 불러오지 못했습니다. 나머지 일정은 정상 표시됩니다.</p>
          {error && <p>{error}</p>}
          {data?.errors.map(e => <p key={e}>· {e}</p>)}
        </div>
      )}

      {tab === 'admin' && identity.isAdmin && data ? (
        <AdminDashboard data={data as CalendarData} onDrillDown={(siteId, status) => { setSiteFilter(siteId); setStatusFilter((status as any) || ''); setShowFilters(true); setView('list'); setTab('calendar'); }} />
      ) : (
        <>
          {companyStrip.length > 0 && view !== 'year' && !summaryFilter && (
            <div className="rounded-xl border border-purple-200 bg-purple-50/50 px-3 py-2">
              <p className="text-[11px] font-black text-purple-900 mb-1">전사 공통 일정 ({companyStrip.length})</p>
              <div className="flex flex-wrap gap-1.5">{companyStrip.slice(0, 12).map(i => (
                <button key={i.key} type="button" onClick={() => setSelected(i)} className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white border border-purple-200 text-purple-900 hover:bg-purple-100">{i.startDate.slice(5).replace('-', '.')} {i.title}</button>
              ))}</div>
            </div>
          )}
          {!data && loading ? (
            <div className="flex items-center justify-center gap-2 py-20 text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin" />일정을 불러오는 중…</div>
          ) : summaryFilter || view === 'list' ? (
            <ListView items={summaryFilter ? filtered : visibleItems} onSelect={setSelected} />
          ) : view === 'month' ? (
            <MonthView items={visibleItems} cursor={cursor} onSelect={setSelected} onPickDate={(d, v) => { setCursor(d); if (v) setView(v); }} onCreate={openCreate} />
          ) : view === 'week' ? (
            <WeekView items={visibleItems} cursor={cursor} onSelect={setSelected} onPickDate={(d, v) => { setCursor(d); if (v) setView(v); }} onCreate={openCreate} />
          ) : view === 'day' ? (
            <DayView items={visibleItems} cursor={cursor} onSelect={setSelected} onPickDate={setCursor} />
          ) : (
            <YearView items={visibleItems} cursor={cursor} onSelect={setSelected} onPickDate={(d, v) => { setCursor(d); if (v) setView(v); }} />
          )}
          <div className="flex flex-wrap gap-2 text-[11px] text-slate-500">
            {CALENDAR_CATEGORIES.map(c => { const t = CATEGORY_THEME[c]; const Icon = t.icon; return <span key={c} className="inline-flex items-center gap-1"><span className={`w-2.5 h-2.5 rounded-full ${t.dot}`} /><Icon className="w-3 h-3" />{t.label}</span>; })}
            <span className="inline-flex items-center gap-1"><AlertTriangle className="w-3 h-3 text-red-600" />기한초과</span>
            <span className="inline-flex items-center gap-1"><Star className="w-3 h-3 fill-amber-400 text-amber-500" />중요</span>
          </div>
        </>
      )}

      {selected && (
        <EventDetail
          item={selected}
          event={selected.eventId ? data?.events.get(selected.eventId) || null : null}
          identity={identity}
          onClose={() => setSelected(null)}
          onEdit={(ev, occ) => { setSelected(null); setForm({ initial: { ...ev }, previous: ev, occurrenceDate: occ }); }}
          onOpenSource={item => { setSelected(null); onOpenSource(item); }}
          onChanged={onChanged}
        />
      )}
      {form && (
        <EventForm identity={identity} initial={form.initial} previous={form.previous} occurrenceDate={form.occurrenceDate}
          onClose={() => setForm(null)} onSaved={(_ev, text) => { setForm(null); onChanged(text); }} />
      )}
      {toast && (
        <div role="status" className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] px-4 py-2.5 rounded-xl shadow-xl text-sm font-bold ${toast.ok ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}>{toast.text}</div>
      )}
    </div>
  );
}
