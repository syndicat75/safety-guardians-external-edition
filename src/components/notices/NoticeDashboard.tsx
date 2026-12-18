/**
 * @file NoticeDashboard.tsx
 * @description 안전보건 공지사항 및 업무요청의 전체 현황 및 지표 통계를 종합하여 그래픽 차트 및 통계 카드로 시각화하는 컴포넌트입니다.
 */

import React, { useMemo } from 'react';
import { Notice } from '../../types/notice';
import {
  Megaphone,
  Bell,
  ClipboardCheck,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  BarChart3,
  Clock,
  PieChart
} from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';
import { CurrentUser } from '../../types';

interface NoticeDashboardProps {
  notices: Notice[];
  currentUser: CurrentUser;
}

export default function NoticeDashboard({ notices, currentUser }: NoticeDashboardProps): React.JSX.Element {
  logFunctionCall('NoticeDashboard.Render', { noticesCount: notices.length });

  const totalNotices = notices.length;
  const generalCount = notices.filter(n => n.noticeType === 'general').length;
  const importantCount = notices.filter(n => n.noticeType === 'important').length;
  const taskCount = notices.filter(n => n.noticeType === 'task').length;
  const urgentCount = notices.filter(n => n.priority === 'urgent').length;

  const categoryBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    notices.forEach(n => {
      map[n.category] = (map[n.category] || 0) + 1;
    });
    return map;
  }, [notices]);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 4대 주요 지표 카드 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-xl">
            <Megaphone className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-slate-500 block">전체 공지·업무</span>
            <span className="text-xl font-black text-slate-900 font-mono">{totalNotices}건</span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
            <Bell className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-slate-500 block">중요 공지 (수신확인)</span>
            <span className="text-xl font-black text-amber-900 font-mono">{importantCount}건</span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl">
            <ClipboardCheck className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-slate-500 block">업무요청 (이행제출)</span>
            <span className="text-xl font-black text-emerald-900 font-mono">{taskCount}건</span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-3">
          <div className="p-3 bg-rose-50 text-rose-600 rounded-xl">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-slate-500 block">긴급 공지사항</span>
            <span className="text-xl font-black text-rose-900 font-mono">{urgentCount}건</span>
          </div>
        </div>
      </div>

      {/* 카테고리별 분포 */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
          <BarChart3 className="w-4 h-4 text-indigo-600" />
          <span>안전보건 공지 카테고리별 발행 분포</span>
        </h4>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Object.entries(categoryBreakdown).map(([cat, count]) => (
            <div key={cat} className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-1">
              <span className="text-[11px] font-bold text-slate-600 block">{cat}</span>
              <span className="text-base font-black text-indigo-900 font-mono">{count}건</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
