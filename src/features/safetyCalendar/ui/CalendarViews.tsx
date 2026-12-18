import React from 'react';
import { AlertTriangle, Lock, Repeat, Star } from 'lucide-react';
import { CalendarItem, STATUS_LABELS } from '../core/types';
import { addDays, daysInMonth, endOfMonth, formatDateKo, kstDateKey, startOfMonth, startOfWeek, weekday } from '../core/kst';
import { CATEGORY_THEME, STATUS_STYLE } from './theme';
import { displayStart, overlapsRange } from './alerts';

export type ViewMode = 'month' | 'week' | 'day' | 'year' | 'list';
const WEEK_LABELS = ['월', '화', '수', '목', '금', '토', '일'];

function itemsOn(items: CalendarItem[], date: string) {
  return items
    .filter(i => overlapsRange(i, date, date))
    .sort((a, b) => Number(b.status === 'overdue') - Number(a.status === 'overdue')
      || Number(b.priority !== 'normal') - Number(a.priority !== 'normal')
      || Number(!a.allDay) - Number(!b.allDay) || (a.startTime || '').localeCompare(b.startTime || '') || a.title.localeCompare(b.title));
}

export function StatusBadge({ status }: { status: CalendarItem['status'] }) {
  return <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap ${STATUS_STYLE[status]}`}>{STATUS_LABELS[status]}</span>;
}

export function CategoryBadge({ item }: { item: Pick<CalendarItem, 'category'> }) {
  const t = CATEGORY_THEME[item.category];
  const Icon = t.icon;
  return <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap ${t.chip}`}><Icon className="w-3 h-3" aria-hidden />{t.label}</span>;
}

export function ItemChip({ item, onClick, compact }: { item: CalendarItem; onClick: (i: CalendarItem) => void; compact?: boolean }) {
  const t = CATEGORY_THEME[item.category];
  const Icon = t.icon;
  const overdue = item.status === 'overdue';
  const done = item.status === 'completed' || item.status === 'cancelled';
  return (
    <button type="button" onClick={e => { e.stopPropagation(); onClick(item); }}
      title={`[${t.label}] ${item.title} · ${item.siteName} · ${STATUS_LABELS[item.status]}`}
      className={`w-full text-left flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] leading-tight truncate transition hover:brightness-95
        ${t.chip} ${overdue ? 'ring-2 ring-red-500' : ''} ${done ? 'opacity-60' : ''} ${item.priority !== 'normal' ? 'font-bold' : 'font-medium'}`}>
      <Icon className="w-3 h-3 shrink-0" aria-label={t.label} />
      {item.priority !== 'normal' && <Star className="w-3 h-3 shrink-0 fill-amber-400 text-amber-500" aria-label="중요" />}
      {overdue && <AlertTriangle className="w-3 h-3 shrink-0 text-red-600" aria-label="기한초과" />}
      {!item.allDay && item.startTime && !compact && <span className="shrink-0 font-mono">{item.startTime}</span>}
      <span className={`truncate ${item.status === 'cancelled' ? 'line-through' : ''}`}>{item.title}</span>
    </button>
  );
}

interface ViewProps {
  items: CalendarItem[];
  cursor: string;
  onSelect: (i: CalendarItem) => void;
  onPickDate: (date: string, view?: ViewMode) => void;
  onCreate?: (date: string) => void;
}

export function MonthView({ items, cursor, onSelect, onPickDate, onCreate }: ViewProps) {
  const today = kstDateKey();
  const first = startOfWeek(startOfMonth(cursor));
  const last = endOfMonth(cursor);
  const weeks = Math.ceil((Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1) / 7);
  const month = cursor.slice(0, 7);
  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
      <div className="grid grid-cols-7 bg-slate-50 border-b border-slate-200">
        {WEEK_LABELS.map((w, i) => <div key={w} className={`text-center text-xs font-bold py-2 ${i === 5 ? 'text-blue-600' : i === 6 ? 'text-red-600' : 'text-slate-600'}`}>{w}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: weeks * 7 }, (_, idx) => {
          const date = addDays(first, idx);
          const list = itemsOn(items, date);
          const inMonth = date.slice(0, 7) === month;
          const shown = list.slice(0, 3);
          return (
            <div key={date} onDoubleClick={() => onCreate?.(date)}
              className={`min-h-[96px] md:min-h-[112px] border-b border-r border-slate-100 p-1 flex flex-col gap-0.5 ${inMonth ? 'bg-white' : 'bg-slate-50/70'} ${date === today ? 'bg-indigo-50/60' : ''}`}>
              <button type="button" onClick={() => onPickDate(date, 'day')}
                className={`self-start text-xs font-bold rounded-full w-6 h-6 flex items-center justify-center ${date === today ? 'bg-indigo-600 text-white' : inMonth ? 'text-slate-700 hover:bg-slate-100' : 'text-slate-400'}`}
                aria-label={`${formatDateKo(date)} 일정 보기`}>{Number(date.slice(8))}</button>
              {shown.map(i => <React.Fragment key={i.key + date}><ItemChip item={i} onClick={onSelect} compact /></React.Fragment>)}
              {list.length > shown.length && (
                <button type="button" onClick={() => onPickDate(date, 'day')} className="text-[10px] font-bold text-indigo-600 hover:underline text-left px-1">+{list.length - shown.length}건 더보기</button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function WeekView({ items, cursor, onSelect, onPickDate, onCreate }: ViewProps) {
  const today = kstDateKey();
  const start = startOfWeek(cursor);
  return (
    <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
      {Array.from({ length: 7 }, (_, i) => {
        const date = addDays(start, i);
        const list = itemsOn(items, date);
        return (
          <div key={date} className={`rounded-xl border p-2 min-h-[140px] flex flex-col gap-1 ${date === today ? 'border-indigo-400 bg-indigo-50/50' : 'border-slate-200 bg-white'}`}>
            <div className="flex items-center justify-between">
              <button type="button" onClick={() => onPickDate(date, 'day')} className={`text-xs font-black ${i === 5 ? 'text-blue-600' : i === 6 ? 'text-red-600' : 'text-slate-700'}`}>{WEEK_LABELS[i]} {date.slice(5).replace('-', '.')}</button>
              {onCreate && <button type="button" onClick={() => onCreate(date)} className="text-[10px] text-indigo-600 font-bold" aria-label={`${date} 일정 등록`}>+ 등록</button>}
            </div>
            {list.length === 0 && <p className="text-[11px] text-slate-400">일정 없음</p>}
            {list.map(it => <React.Fragment key={it.key + date}><ItemChip item={it} onClick={onSelect} /></React.Fragment>)}
          </div>
        );
      })}
    </div>
  );
}

export function DayView({ items, cursor, onSelect }: ViewProps) {
  const list = itemsOn(items, cursor);
  return (
    <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
      <div className="px-4 py-2 text-sm font-black text-slate-700 bg-slate-50 rounded-t-xl">{formatDateKo(cursor)} · {list.length}건</div>
      {list.length === 0 && <p className="p-6 text-center text-sm text-slate-400">등록된 일정이 없습니다.</p>}
      {list.map(i => <React.Fragment key={i.key}><ListRow item={i} onSelect={onSelect} /></React.Fragment>)}
    </div>
  );
}

export function ListRow({ item, onSelect }: { item: CalendarItem; onSelect: (i: CalendarItem) => void }) {
  return (
    <button type="button" onClick={() => onSelect(item)}
      className={`w-full text-left px-3 md:px-4 py-2.5 flex flex-col md:flex-row md:items-center gap-1 md:gap-3 hover:bg-slate-50 ${item.status === 'overdue' ? 'bg-red-50/60' : ''}`}>
      <div className="flex items-center gap-1.5 md:w-56 shrink-0 flex-wrap">
        <CategoryBadge item={item} />
        <StatusBadge status={item.status} />
        {item.priority !== 'normal' && <span className="text-[10px] font-bold text-amber-700 inline-flex items-center gap-0.5"><Star className="w-3 h-3 fill-amber-400 text-amber-500" />중요</span>}
        {item.mandatory && <span className="text-[10px] font-bold text-rose-700">필수</span>}
      </div>
      <div className="flex-1 min-w-0">
        <p className={`text-sm font-bold text-slate-800 truncate ${item.status === 'cancelled' ? 'line-through' : ''}`}>{item.title}</p>
        <p className="text-[11px] text-slate-500 truncate">
          {item.siteName}
          {item.origin === 'linked' && <span className="ml-1 inline-flex items-center gap-0.5 text-slate-400"><Lock className="w-3 h-3" />자동연동</span>}
          {item.recurring && <span className="ml-1 inline-flex items-center gap-0.5 text-slate-400"><Repeat className="w-3 h-3" />반복</span>}
        </p>
      </div>
      <div className="text-[11px] font-mono text-slate-600 shrink-0">
        {item.startDate === item.endDate ? item.startDate : `${item.startDate} ~ ${item.endDate}`}
        {!item.allDay && item.startTime ? ` ${item.startTime}${item.endTime ? '-' + item.endTime : ''}` : ''}
      </div>
    </button>
  );
}

export function ListView({ items, onSelect }: { items: CalendarItem[]; onSelect: (i: CalendarItem) => void }) {
  const groups = new Map<string, CalendarItem[]>();
  for (const i of [...items].sort((a, b) => displayStart(a).localeCompare(displayStart(b)) || (a.startTime || '').localeCompare(b.startTime || ''))) {
    const list = groups.get(displayStart(i)) || [];
    list.push(i);
    groups.set(displayStart(i), list);
  }
  if (!items.length) return <p className="p-8 text-center text-sm text-slate-400 bg-white rounded-xl border border-slate-200">조건에 맞는 일정이 없습니다.</p>;
  return (
    <div className="space-y-3">
      {[...groups.entries()].map(([date, list]) => (
        <div key={date} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className={`px-4 py-1.5 text-xs font-black ${date === kstDateKey() ? 'bg-indigo-600 text-white' : 'bg-slate-50 text-slate-700'}`}>{formatDateKo(date)} · {list.length}건</div>
          <div className="divide-y divide-slate-100">{list.map(i => <React.Fragment key={i.key}><ListRow item={i} onSelect={onSelect} /></React.Fragment>)}</div>
        </div>
      ))}
    </div>
  );
}

export function YearView({ items, cursor, onPickDate }: ViewProps) {
  const year = Number(cursor.slice(0, 4));
  const today = kstDateKey();
  const counts = new Map<string, { n: number; overdue: boolean; legal: boolean }>();
  for (const i of items) {
    if (i.status === 'cancelled') continue;
    const c = counts.get(displayStart(i)) || { n: 0, overdue: false, legal: false };
    c.n++; c.overdue ||= i.status === 'overdue'; c.legal ||= i.isLegal;
    counts.set(displayStart(i), c);
  }
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
      {Array.from({ length: 12 }, (_, m) => {
        const first = `${year}-${String(m + 1).padStart(2, '0')}-01`;
        const lead = (weekday(first) + 6) % 7;
        const total = daysInMonth(year, m + 1);
        const monthCount = [...counts.entries()].filter(([d]) => d.startsWith(first.slice(0, 7))).reduce((s, [, c]) => s + c.n, 0);
        return (
          <div key={m} className="rounded-xl border border-slate-200 bg-white p-2">
            <button type="button" onClick={() => onPickDate(first, 'month')} className="w-full flex justify-between text-sm font-black text-slate-700 mb-1 hover:text-indigo-700">
              <span>{m + 1}월</span><span className="text-[11px] font-bold text-slate-500">{monthCount}건</span>
            </button>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {WEEK_LABELS.map(w => <span key={w} className="text-[9px] text-slate-400">{w}</span>)}
              {Array.from({ length: lead }, (_, k) => <span key={'b' + k} />)}
              {Array.from({ length: total }, (_, d) => {
                const date = addDays(first, d);
                const c = counts.get(date);
                return (
                  <button key={date} type="button" onClick={() => onPickDate(date, 'day')} title={c ? `${c.n}건` : ''}
                    className={`text-[10px] rounded h-5 ${date === today ? 'ring-1 ring-indigo-500 font-black' : ''}
                      ${c ? (c.overdue ? 'bg-red-500 text-white' : c.legal ? 'bg-orange-200 text-orange-900' : 'bg-indigo-100 text-indigo-900') : 'text-slate-600 hover:bg-slate-100'}`}>
                    {d + 1}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="col-span-full flex gap-3 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-indigo-100" />일정</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-orange-200" />법정 업무 포함</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-500" />기한초과 포함</span>
      </div>
    </div>
  );
}
