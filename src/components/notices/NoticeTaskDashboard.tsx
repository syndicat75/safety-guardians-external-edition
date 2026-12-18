/**
 * @file NoticeTaskDashboard.tsx
 * @description 본사 안전부서에서 사업장별 업무요청 수행결과를 모니터링하고 제출서류 검토, 반려, 최종 완료 승인을 처리하는 종합 관리자 컴포넌트입니다.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { Notice, NoticeTask, NOTICE_TASK_STATUS_MAP } from '../../types/notice';
import { fetchNoticeTasks, updateNoticeTaskStatus } from '../../utils/noticeService';
import { calculateTaskStats } from '../../utils/noticeCalculation';
import { exportTasksToCSV } from '../../utils/noticeExport';
import {
  ClipboardCheck,
  Search,
  CheckCircle2,
  XCircle,
  FileSpreadsheet,
  ExternalLink,
  Clock,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  CheckSquare
} from 'lucide-react';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { CurrentUser } from '../../types';

interface NoticeTaskDashboardProps {
  notices: Notice[];
  allSites: Array<{ id: string; name: string }>;
  currentUser: CurrentUser;
  showToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export default function NoticeTaskDashboard({
  notices,
  allSites,
  currentUser,
  showToast
}: NoticeTaskDashboardProps): React.JSX.Element {
  logFunctionCall('NoticeTaskDashboard.Render');

  const taskNotices = useMemo(() => {
    return notices.filter(n => n.noticeType === 'task');
  }, [notices]);

  const [selectedNoticeId, setSelectedNoticeId] = useState<string>(
    taskNotices.length > 0 ? taskNotices[0].id : ''
  );

  const [tasks, setTasks] = useState<NoticeTask[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // 반려 처리 모달 상태
  const [returnModalTask, setReturnModalTask] = useState<NoticeTask | null>(null);
  const [returnReason, setReturnReason] = useState<string>('');

  useEffect(() => {
    if (selectedNoticeId) {
      loadTasks(selectedNoticeId);
    }
  }, [selectedNoticeId]);

  const loadTasks = async (noticeId: string) => {
    logFunctionCall('NoticeTaskDashboard.loadTasks', { noticeId });
    setIsLoading(true);
    try {
      const list = await fetchNoticeTasks(noticeId);
      setTasks(list);
    } catch (err: any) {
      showToast('업무요청 조회 실패: ' + (err.message || err), 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const selectedNotice = useMemo(() => {
    return notices.find(n => n.id === selectedNoticeId);
  }, [notices, selectedNoticeId]);

  const stats = useMemo(() => {
    return calculateTaskStats(tasks);
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    return tasks.filter(t => {
      if (statusFilter !== 'all' && t.status !== statusFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const queryStr = searchQuery.trim().toLowerCase();
        const matchSite = t.siteName.toLowerCase().includes(queryStr);
        const matchExec = (t.executorName || '').toLowerCase().includes(queryStr);
        if (!matchSite && !matchExec) return false;
      }
      return true;
    });
  }, [tasks, statusFilter, searchQuery]);

  const handleApproveCompletion = async (task: NoticeTask) => {
    logFunctionCall('NoticeTaskDashboard.handleApproveCompletion', { taskId: task.id });
    try {
      await updateNoticeTaskStatus(
        task.id,
        'completed',
        {
          completedAt: new Date().toISOString(),
          completedByUid: currentUser.authUid || currentUser.id,
          completedByName: currentUser.name || '관리자',
          completionComment: '본사 안전부서 검토 후 완료 승인됨'
        },
        currentUser,
        '업무요청 완료 승인'
      );
      showToast(`${task.siteName}의 업무요청 완료를 승인했습니다.`, 'success');
      loadTasks(selectedNoticeId);
    } catch (err: any) {
      showToast('완료 승인 중 오류가 발생했습니다: ' + (err.message || err), 'error');
    }
  };

  const handleReturnSubmit = async () => {
    logFunctionCall('NoticeTaskDashboard.handleReturnSubmit');
    if (!returnModalTask) return;
    if (!returnReason.trim()) {
      showToast('반려 사유를 서술해 주세요.', 'error');
      return;
    }

    try {
      await updateNoticeTaskStatus(
        returnModalTask.id,
        'returned',
        {
          returnedAt: new Date().toISOString(),
          returnedByUid: currentUser.authUid || currentUser.id,
          returnedByName: currentUser.name || '관리자',
          returnReason: returnReason.trim()
        },
        currentUser,
        `업무요청 반려: ${returnReason.trim()}`
      );

      showToast(`${returnModalTask.siteName}의 제출건이 반려되었습니다.`, 'info');
      setReturnModalTask(null);
      setReturnReason('');
      loadTasks(selectedNoticeId);
    } catch (err: any) {
      showToast('반려 처리 중 오류가 발생했습니다: ' + (err.message || err), 'error');
    }
  };

  const handleExportCSV = () => {
    logFunctionCall('NoticeTaskDashboard.handleExportCSV');
    logEvent('NOTICE_TASKS_EXPORT_CSV', `Exported tasks for notice ${selectedNoticeId}`);
    exportTasksToCSV(tasks, selectedNotice?.title || '업무요청 이행 현황');
    showToast('업무요청 이행 현황 CSV 파일 다운로드가 시작되었습니다.', 'success');
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 컨트롤 패널 */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="flex-1 min-w-0">
            <label className="text-xs font-black text-slate-800 block mb-1">이행 점검 대상 업무요청 선택</label>
            <select
              value={selectedNoticeId}
              onChange={e => setSelectedNoticeId(e.target.value)}
              className="w-full p-2.5 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            >
              {taskNotices.map(n => (
                <option key={n.id} value={n.id}>
                  [{n.category}] {n.title} (v{n.version})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-end md:self-auto">
            <button
              type="button"
              onClick={() => selectedNoticeId && loadTasks(selectedNoticeId)}
              className="p-2.5 text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
              title="새로고침"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={handleExportCSV}
              disabled={tasks.length === 0}
              className="flex items-center gap-1.5 px-4 py-2.5 text-xs font-black text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>CSV 다운로드</span>
            </button>
          </div>
        </div>

        {/* KPI 대시보드 */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2">
          <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
            <span className="text-[11px] font-bold text-slate-500 block">전체 지정 사업장</span>
            <span className="text-lg font-black text-slate-800 font-mono mt-0.5 block">{stats.totalTasks}개소</span>
          </div>

          <div className="bg-amber-50 p-3.5 rounded-xl border border-amber-200">
            <span className="text-[11px] font-bold text-amber-700 block">제출 검토 대기</span>
            <span className="text-lg font-black text-amber-900 font-mono mt-0.5 block">{stats.submittedTasks}개소</span>
          </div>

          <div className="bg-emerald-50 p-3.5 rounded-xl border border-emerald-200">
            <span className="text-[11px] font-bold text-emerald-700 block">완료 승인</span>
            <span className="text-lg font-black text-emerald-900 font-mono mt-0.5 block">
              {stats.completedTasks}개소 ({stats.completionRate}%)
            </span>
          </div>

          <div className="bg-rose-50 p-3.5 rounded-xl border border-rose-200">
            <span className="text-[11px] font-bold text-rose-700 block">반려됨</span>
            <span className="text-lg font-black text-rose-900 font-mono mt-0.5 block">{stats.returnedTasks}개소</span>
          </div>

          <div className="bg-indigo-50 p-3.5 rounded-xl border border-indigo-200">
            <span className="text-[11px] font-bold text-indigo-700 block">진행 중/미제출</span>
            <span className="text-lg font-black text-indigo-900 font-mono mt-0.5 block">
              {stats.inProgressTasks + stats.unreadTasks + stats.confirmedTasks}개소
            </span>
          </div>
        </div>
      </div>

      {/* 테이블 패널 */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="사업장명, 제출자 이름으로 검색..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-500"
            />
          </div>

          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="p-1.5 text-xs font-bold bg-white border border-slate-200 rounded-lg"
          >
            <option value="all">전체 상태</option>
            <option value="submitted">제출됨 (검토 필요)</option>
            <option value="completed">완료 승인</option>
            <option value="returned">반려됨</option>
            <option value="inProgress">진행 중</option>
            <option value="unread">미확인</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700 border-collapse">
            <thead className="bg-slate-100 text-slate-700 font-black border-b border-slate-200">
              <tr>
                <th className="p-3">사업장명</th>
                <th className="p-3">이행 상태</th>
                <th className="p-3">수행자 / 제출자</th>
                <th className="p-3">수행 내용 요약</th>
                <th className="p-3">제출 일시</th>
                <th className="p-3 text-right">검토 / 승인 처리</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTasks.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-400 font-bold">
                    표시할 업무요청 제출 기록이 없습니다.
                  </td>
                </tr>
              ) : (
                filteredTasks.map(t => {
                  const statusInfo = NOTICE_TASK_STATUS_MAP[t.status] || NOTICE_TASK_STATUS_MAP.unread;
                  return (
                    <tr key={t.id} className="hover:bg-slate-50 transition">
                      <td className="p-3 font-bold text-slate-900">{t.siteName}</td>
                      <td className="p-3">
                        <span className={`px-2 py-0.5 rounded-md font-bold text-[11px] border ${statusInfo.badgeColor}`}>
                          {statusInfo.label}
                        </span>
                      </td>
                      <td className="p-3 font-medium">{t.executorName || t.submitterName || '-'}</td>
                      <td className="p-3 text-slate-600 truncate max-w-xs">{t.executionContent || t.submissionComment || '-'}</td>
                      <td className="p-3 font-mono text-[11px] text-slate-500">
                        {t.submittedAt ? new Date(t.submittedAt).toLocaleString('ko-KR') : '-'}
                      </td>
                      <td className="p-3 text-right space-x-1.5">
                        {t.status === 'submitted' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleApproveCompletion(t)}
                              className="px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs transition cursor-pointer"
                            >
                              완료 승인
                            </button>
                            <button
                              type="button"
                              onClick={() => setReturnModalTask(t)}
                              className="px-2.5 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition cursor-pointer"
                            >
                              반려
                            </button>
                          </>
                        )}
                        {t.status === 'completed' && (
                          <span className="text-[11px] font-bold text-emerald-700 flex items-center justify-end gap-1">
                            <CheckSquare className="w-3.5 h-3.5" />
                            <span>승인 완료</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 반려 사유 작성 모달 */}
      {returnModalTask && (
        <div className="fixed inset-0 z-60 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl border border-slate-200 animate-fade-in">
            <div className="flex items-center gap-2.5 text-rose-600">
              <div className="p-2 bg-rose-100 rounded-xl">
                <RotateCcw className="w-5 h-5" />
              </div>
              <h4 className="text-base font-black text-slate-900">업무요청 수행결과 반려</h4>
            </div>

            <p className="text-xs text-slate-600 font-medium">
              <strong>{returnModalTask.siteName}</strong>의 수행 제출건을 반려합니다. 보완이 필요한 사유를 명확히 기술해 주세요.
            </p>

            <textarea
              value={returnReason}
              onChange={e => setReturnReason(e.target.value)}
              rows={4}
              placeholder="예: 안전교육 실시 증빙 서류 링크가 첨부되지 않았습니다. 사진 및 서명부를 보완해 재제출해 주세요."
              className="w-full p-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-rose-500 font-sans"
              maxLength={1000}
            />

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setReturnModalTask(null);
                  setReturnReason('');
                }}
                className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleReturnSubmit}
                className="px-4 py-2 text-xs font-black text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-md transition cursor-pointer"
              >
                반려 확정
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
