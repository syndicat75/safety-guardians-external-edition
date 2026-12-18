import React, {useEffect,useState,useRef} from 'react';
import {AlertTriangle,Calendar,RefreshCw} from 'lucide-react';
import {fetchMonthlyFollowupSummary} from '../../services/monthlyChecklistService';
import type {MonthlyFollowupSummary,MonthlyFollowupRow} from '../../utils/monthlyChecklists/monthlyFollowup';

export default function MonthlyFollowupPanel({siteId,year,identity,compact=false,onOpen,refreshToken=0}:{siteId:string;year:number;identity:string;compact?:boolean;onOpen?:(row?:MonthlyFollowupRow)=>void;refreshToken?:number}) {
  const [summary,setSummary]=useState<MonthlyFollowupSummary|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [expanded,setExpanded]=useState(!compact);
  const refreshRef=useRef<()=>void>(()=>{});
  useEffect(()=>{
    let active=true,inflight=false,last=0;
    setSummary(null);setError('');
    const refresh=async(force=false)=>{
      if (!active||inflight||!siteId||!identity||(!force&&(document.hidden||Date.now()-last<60000))) return;
      inflight=true;last=Date.now();setBusy(true);
      try {
        const next=await fetchMonthlyFollowupSummary(siteId,year);
        if(active){setSummary(next);setError('');}
      } catch(e:any) { if(active){setSummary(null);setError(e?.message||'서버 조회 실패');} }
      finally{inflight=false;if(active)setBusy(false);}
    };
    refreshRef.current=()=>void refresh(true);
    void refresh(true);
    const focus=()=>void refresh();
    const interval=window.setInterval(focus,300000);
    window.addEventListener('focus',focus);
    return()=>{active=false;window.clearInterval(interval);window.removeEventListener('focus',focus);};
  },[siteId,year,identity,refreshToken]);
  if(!siteId||!identity)return null;
  const rows=summary?.rows||[];
  const current=rows.filter(r=>r.current);
  const historic=year!==Number(new Intl.DateTimeFormat('en',{timeZone:'Asia/Seoul',year:'numeric'}).format(new Date()));
  const scopedDone=rows.filter(r=>r.status==='completed'||r.status==='not_applicable').length;
  const overdue=rows.filter(r=>r.overdue);
  const defects=rows.filter(r=>r.defects>0);
  const issueCount=defects.reduce((n,r)=>n+r.defects,0);
  const currentDone=current.filter(r=>r.status==='completed'||r.status==='not_applicable').length;
  return <section className="bg-white border border-slate-200 rounded-xl p-4 mb-3 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-black text-slate-800"><Calendar className="w-4 h-4 text-indigo-600"/>월별 점검 실시 현황 및 자동 알림</h3>
      <div className="flex gap-2">
        {compact&&<button type="button" onClick={()=>setExpanded(x=>!x)} className="text-xs font-bold text-indigo-700">{expanded?'접기':'상세 현황'}</button>}
        {compact&&onOpen&&<button type="button" onClick={()=>onOpen()} className="text-xs font-bold text-indigo-700">월별 점검표</button>}
        <button type="button" disabled={busy} onClick={()=>refreshRef.current()} aria-label="점검 현황 새로고침" className="text-xs font-bold text-indigo-700 flex items-center gap-1"><RefreshCw className={'w-3 h-3 '+(busy?'animate-spin':'')}/>새로고침</button>
      </div>
    </div>
    {error?<p className="text-xs text-rose-700">현황 조회 실패: {error}. 미작성 여부는 확인되지 않았습니다.</p>:!summary?<p className="text-xs text-slate-500">서버 현황 확인 중…</p>:<>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
        <div className="rounded-lg bg-indigo-50 p-3 text-indigo-900 font-semibold">{year}년 {historic?'연간':summary.month+'월'} 실시 현황 {historic?(rows.length?scopedDone+' / '+rows.length+'건':'대상 기간 없음'):(current.length?currentDone+' / '+current.length+'건':'대상 기간 없음')}</div>
        <div className={'rounded-lg p-3 font-semibold '+(overdue.length?'bg-amber-50 text-amber-900':'bg-slate-50 text-slate-600')} >지난 관리월 미작성·전자확인 누락 {overdue.length}건</div>
        <div className={'rounded-lg p-3 font-semibold '+(issueCount?'bg-rose-50 text-rose-900':'bg-slate-50 text-slate-600')}>△·X 발견 이력 {issueCount}항목</div>
      </div>
      {issueCount>0&&<p className="text-xs text-rose-700 flex gap-1 items-center"><AlertTriangle className="w-4 h-4 shrink-0"/>이상사항이 있습니다. 즉시 필요한 안전조치 및 책임자 보고를 진행하고 개선조치 이행 여부를 확인하세요. 발견 건수는 조치 미완료 건수와 다릅니다.</p>}
      {expanded&&<div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
        {rows.filter(r=>r.current||r.overdue||r.defects>0).sort((a,b)=>b.month-a.month).map(r=><div key={r.templateId+'_'+r.month} className="flex items-center justify-between gap-2 py-2 text-xs">
          <div className="min-w-0"><span className="font-bold">{r.month}월 · {r.title}</span> <span className={r.status==='missing'?'text-amber-700':'text-emerald-700'}>{r.status==='completed'?'전자확인 완료':r.status==='not_applicable'?'해당없음':r.overdue?'미작성/확인 누락':'당월 작성 대기'}</span>{r.defects>0&&<span className="ml-2 text-rose-700 font-bold">X {r.x} / △ {r.defects-r.x}</span>}</div>
          {onOpen&&<button type="button" onClick={()=>onOpen(r)} className="shrink-0 text-indigo-700 font-bold underline">보기</button>}
        </div>)}
        {!rows.length&&<p className="py-2 text-xs text-slate-500">해당 관리기간에 조회할 점검표가 없습니다.</p>}
      </div>}
      <p className="text-[11px] text-slate-500">앱 접속 중 자동 갱신 · 지난달까지 미완료인 건만 지연으로 분류 · 서버 확인 {new Date(summary.checkedAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}</p>
    </>}
  </section>;
}
