/**
 * @file NoticeMainWidget.tsx
 * @description 대시보드 및 사업장 메인 화면에 미확인 중요 공지 및 미완료 업무요청 건수를 실시간 알림 카드로 표출하는 위젯 컴포넌트입니다.
 */

import React from 'react';
import { Notice, NoticeTask, NoticeReceipt } from '../../types/notice';
import { Bell, ClipboardCheck, ArrowRight, AlertOctagon } from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';
import { CurrentUser } from '../../types';

interface NoticeMainWidgetProps {
  unconfirmedReceiptsCount: number;
  pendingTasksCount: number;
  urgentNotices: Notice[];
  currentUser: CurrentUser;
  onNavigateToNotices: () => void;
}

export default function NoticeMainWidget({
  unconfirmedReceiptsCount,
  pendingTasksCount,
  urgentNotices,
  currentUser,
  onNavigateToNotices
}: NoticeMainWidgetProps): React.JSX.Element {
  logFunctionCall('NoticeMainWidget.Render', { unconfirmedReceiptsCount, pendingTasksCount });

  const totalPendingActionCount = unconfirmedReceiptsCount + pendingTasksCount;

  if (totalPendingActionCount === 0 && urgentNotices.length === 0) {
    return (
      <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-2xl p-4 flex items-center justify-between border border-slate-800 shadow-md">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-emerald-500/20 rounded-xl text-emerald-400 border border-emerald-500/30">
            <Bell className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-xs font-black text-white">모든 중요 공지 확인 및 업무 제출 완료!</h4>
            <p className="text-[11px] text-indigo-200/80 font-medium">현재 조치 또는 제출이 필요한 미완료 안전 공지가 없습니다.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onNavigateToNotices}
          className="flex items-center gap-1 text-xs font-bold bg-white/10 hover:bg-white/20 text-white px-3.5 py-2 rounded-xl transition cursor-pointer shrink-0"
        >
          <span>공지사항 보기</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="bg-gradient-to-r from-amber-500/10 via-rose-500/10 to-indigo-500/10 border border-amber-300 rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="p-2.5 bg-amber-500 text-white rounded-xl shadow-xs shrink-0 mt-0.5">
          <Bell className="w-5 h-5 animate-bounce" />
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h4 className="text-xs sm:text-sm font-black text-slate-900">
              안전보건 수신확인 및 업무요청 이행 조치 필요 ({totalPendingActionCount}건)
            </h4>
            {urgentNotices.length > 0 && (
              <span className="text-[10px] font-black text-rose-800 bg-rose-100 px-2 py-0.5 rounded-full border border-rose-300 flex items-center gap-1 animate-pulse">
                <AlertOctagon className="w-3 h-3 text-rose-600" />
                <span>긴급 공지 포함</span>
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-600 font-medium leading-relaxed">
            {unconfirmedReceiptsCount > 0 && `· 미확인 중요 공지사항: ${unconfirmedReceiptsCount}건 `}
            {pendingTasksCount > 0 && `· 미완료 업무요청 제출: ${pendingTasksCount}건`}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={onNavigateToNotices}
        className="flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-black text-white bg-amber-600 hover:bg-amber-700 active:bg-amber-800 rounded-xl shadow-md transition cursor-pointer shrink-0"
      >
        <span>지금 바로 확인 및 조치하기</span>
        <ArrowRight className="w-4 h-4" />
      </button>
    </div>
  );
}
