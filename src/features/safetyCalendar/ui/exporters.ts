/**
 * 안전보건캘린더 출력·내보내기 (16항): 인쇄, PDF, Excel, ICS
 * 대용량 라이브러리는 필요한 시점에만 동적으로 불러옵니다.
 */
import { CalendarItem, CATEGORY_LABELS, STATUS_LABELS, PRIORITY_LABELS, LINKED_SOURCE_LABELS } from '../core/types';
import { kstToUtcMs } from '../core/kst';

function esc(s: string) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

function rows(items: CalendarItem[]) {
  return [...items].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.siteName.localeCompare(b.siteName)).map(i => ({
    기간: i.startDate === i.endDate ? i.startDate : `${i.startDate} ~ ${i.endDate}`,
    시간: i.allDay ? '종일' : `${i.startTime || ''}${i.endTime ? '-' + i.endTime : ''}`,
    유형: CATEGORY_LABELS[i.category],
    일정명: i.title,
    사업장: i.siteName,
    상태: STATUS_LABELS[i.status],
    중요도: PRIORITY_LABELS[i.priority] + (i.mandatory ? '·필수' : ''),
    구분: i.origin === 'linked' ? `자동연동(${LINKED_SOURCE_LABELS[i.sourceType!]})` : i.scope === 'company' ? '전사 공통' : i.scope === 'personal' ? '개인' : '사업장',
    담당: [i.department, i.assigneeName].filter(Boolean).join(' '),
    관련법령: i.legalReference || '',
  }));
}

function tableHtml(title: string, subtitle: string, items: CalendarItem[]) {
  const data = rows(items);
  const head = data.length ? Object.keys(data[0]) : ['기간', '유형', '일정명', '사업장', '상태'];
  return `<h1 style="font-size:18px;margin:0 0 4px">${esc(title)}</h1><p style="font-size:11px;color:#555;margin:0 0 10px">${esc(subtitle)}</p>
  <table style="border-collapse:collapse;width:100%;font-size:11px">
  <thead><tr>${head.map(h => `<th style="border:1px solid #999;background:#eef2ff;padding:4px">${h}</th>`).join('')}</tr></thead>
  <tbody>${data.map(r => `<tr>${head.map(h => `<td style="border:1px solid #bbb;padding:3px 4px">${esc((r as any)[h])}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${head.length}" style="padding:12px;text-align:center">일정 없음</td></tr>`}</tbody></table>`;
}

export function printSchedule(title: string, subtitle: string, items: CalendarItem[]) {
  const w = window.open('', '_blank');
  if (!w) throw new Error('팝업이 차단되었습니다. 브라우저에서 팝업을 허용해 주세요.');
  w.document.write(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>body{font-family:"Noto Sans KR","Malgun Gothic",sans-serif;padding:16px}@page{size:A4 landscape;margin:10mm}</style></head>
  <body>${tableHtml(title, subtitle, items)}<script>window.onload=function(){window.print();}<\/script></body></html>`);
  w.document.close();
}

export async function exportPdf(title: string, subtitle: string, items: CalendarItem[]) {
  const [{ default: jsPDF }, { default: html2canvas }] = await Promise.all([import('jspdf'), import('html2canvas-pro')]);
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-10000px;top:0;width:1100px;background:#fff;padding:16px;font-family:"Noto Sans KR",sans-serif';
  box.innerHTML = tableHtml(title, subtitle, items);
  document.body.appendChild(box);
  try {
    const canvas = await html2canvas(box, { scale: 2, backgroundColor: '#ffffff' });
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageW = pdf.internal.pageSize.getWidth() - 20;
    const pageH = pdf.internal.pageSize.getHeight() - 20;
    const pxPerMm = canvas.width / pageW;
    const sliceH = Math.floor(pageH * pxPerMm);
    for (let y = 0, page = 0; y < canvas.height; y += sliceH, page++) {
      const part = document.createElement('canvas');
      part.width = canvas.width;
      part.height = Math.min(sliceH, canvas.height - y);
      part.getContext('2d')!.drawImage(canvas, 0, y, canvas.width, part.height, 0, 0, canvas.width, part.height);
      if (page) pdf.addPage();
      pdf.addImage(part.toDataURL('image/png'), 'PNG', 10, 10, pageW, part.height / pxPerMm);
    }
    pdf.save(`${title}.pdf`);
  } finally { box.remove(); }
}

export async function exportExcel(title: string, items: CalendarItem[]) {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.json_to_sheet(rows(items));
  ws['!cols'] = [{ wch: 24 }, { wch: 12 }, { wch: 16 }, { wch: 40 }, { wch: 16 }, { wch: 8 }, { wch: 10 }, { wch: 22 }, { wch: 14 }, { wch: 24 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '안전보건일정');
  XLSX.writeFile(wb, `${title}.xlsx`);
}

function icsDate(ms: number) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
function icsText(s: string) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** ICS 내보내기 (단방향). 외부 캘린더 양방향 동기화는 별도 확장 대상입니다. */
export function exportIcs(title: string, items: CalendarItem[]) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SAFETY GUARDIANS//Safety Calendar//KO', 'CALSCALE:GREGORIAN', 'X-WR-TIMEZONE:Asia/Seoul', `X-WR-CALNAME:${icsText(title)}`];
  const stamp = icsDate(Date.now());
  for (const i of items) {
    if (i.status === 'cancelled') continue;
    lines.push('BEGIN:VEVENT', `UID:${icsText(i.key)}@safety-guardians`, `DTSTAMP:${stamp}`);
    if (i.allDay) {
      const next = new Date(kstToUtcMs(i.endDate) + 86400000 + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
      lines.push(`DTSTART;VALUE=DATE:${i.startDate.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${next}`);
    } else {
      lines.push(`DTSTART:${icsDate(kstToUtcMs(i.startDate, i.startTime || '00:00'))}`, `DTEND:${icsDate(kstToUtcMs(i.endDate, i.endTime || i.startTime || '00:00'))}`);
    }
    lines.push(`SUMMARY:${icsText(`[${CATEGORY_LABELS[i.category]}] ${i.title}`)}`, `LOCATION:${icsText(i.location || i.siteName)}`,
      `DESCRIPTION:${icsText([i.siteName, STATUS_LABELS[i.status], i.legalReference, i.description].filter(Boolean).join('\n'))}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
