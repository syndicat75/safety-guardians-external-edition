/**
 * @file NoticeTaskDetail.tsx
 * @description 사업장 담당자가 본사의 업무요청에 대한 이행 세부내용, 주요 결과, 향후 계획, 첨부 링크를 작성하고 제출하는 모달 컴포넌트입니다.
 */

import React, { useState } from 'react';
import { Notice, NoticeTask, NoticeTaskLink, NOTICE_TASK_STATUS_MAP } from '../../types/notice';
import { updateNoticeTaskStatus } from '../../utils/noticeService';
import { validateNoticeTaskSubmission } from '../../utils/noticeValidation';
import {
  X,
  ClipboardList,
  Send,
  Plus,
  Trash2,
  ExternalLink,
  AlertTriangle,
  CheckCircle,
  FileText
} from 'lucide-react';
import { logFunctionCall, logEvent } from '../../utils/logger';
import { CurrentUser } from '../../types';

interface NoticeTaskDetailProps {
  notice: Notice;
  existingTask: NoticeTask | null;
  currentUser: CurrentUser;
  onClose: () => void;
  onOpenSelfInspection?: (templateId: string) => void;
  showToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export default function NoticeTaskDetail({
  notice,
  existingTask,
  currentUser,
  onClose,
  onOpenSelfInspection,
  showToast
}: NoticeTaskDetailProps): React.JSX.Element {
  logFunctionCall('NoticeTaskDetail.Render', { noticeId: notice.id, taskId: existingTask?.id });

  const [executorName, setExecutorName] = useState<string>(
    existingTask?.executorName || currentUser.name || ''
  );
  const [executionContent, setExecutionContent] = useState<string>(existingTask?.executionContent || '');
  const [majorResults, setMajorResults] = useState<string>(existingTask?.majorResults || '');
  const [pendingItems, setPendingItems] = useState<string>(existingTask?.pendingItems || '');
  const [futurePlans, setFuturePlans] = useState<string>(existingTask?.futurePlans || '');
  const [submissionComment, setSubmissionComment] = useState<string>(existingTask?.submissionComment || '');

  const [taskLinks, setTaskLinks] = useState<NoticeTaskLink[]>(existingTask?.taskLinks || []);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const handleAddTaskLink = () => {
    logFunctionCall('NoticeTaskDetail.handleAddTaskLink');
    if (taskLinks.length >= 5) {
      showToast('관련 증빙 링크는 최대 5개까지 추가 가능합니다.', 'error');
      return;
    }
    setTaskLinks([...taskLinks, { title: '', url: '', remark: '' }]);
  };

  const handleRemoveTaskLink = (idx: number) => {
    logFunctionCall('NoticeTaskDetail.handleRemoveTaskLink', { idx });
    setTaskLinks(taskLinks.filter((_, i) => i !== idx));
  };

  const handleTaskLinkChange = (idx: number, field: keyof NoticeTaskLink, value: string) => {
    setTaskLinks(
      taskLinks.map((link, i) => (i === idx ? { ...link, [field]: value } : link))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('NoticeTaskDetail.handleSubmit');

    if (!currentUser.siteId) {
      showToast('사업장 계정만 업무요청 이행결과를 제출할 수 있습니다.', 'error');
      return;
    }

    const payload = {
      executionContent,
      majorResults,
      pendingItems,
      futurePlans,
      submissionComment,
      taskLinks
    };

    const validation = validateNoticeTaskSubmission(payload);
    if (!validation.isValid) {
      showToast(validation.errors[0], 'error');
      return;
    }

    setIsSubmitting(true);
    const taskId = existingTask?.id || `${notice.id}_${currentUser.siteId}`;

    try {
      await updateNoticeTaskStatus(
        taskId,
        'submitted',
        {
          noticeId: notice.id,
          noticeVersion: notice.version,
          noticeTitle: notice.title,
          siteId: currentUser.siteId,
          siteName: currentUser.siteName || '',
          executorName: executorName.trim(),
          executionContent: executionContent.trim(),
          majorResults: majorResults.trim(),
          pendingItems: pendingItems.trim(),
          futurePlans: futurePlans.trim(),
          submissionComment: submissionComment.trim(),
          taskLinks: taskLinks.filter(l => l.url.trim() !== ''),
          submittedAt: new Date().toISOString(),
          submitterUid: currentUser.authUid || currentUser.id,
          submitterName: currentUser.name || '사업장 담당자',
          taskDueAt: notice.taskDueAt || null,
          contentHash: notice.contentHash
        },
        currentUser,
        '사업장 업무요청 수행결과 작성 및 제출'
      );

      logEvent('NOTICE_TASK_SUBMITTED', `Task ${taskId} submitted by site ${currentUser.siteId}`);
      showToast('업무요청 수행결과가 성공적으로 본사로 제출되었습니다.', 'success');
      onClose();
    } catch (err: any) {
      showToast('제출 중 오류 발생: ' + (err.message || err), 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const statusInfo = existingTask
    ? NOTICE_TASK_STATUS_MAP[existingTask.status]
    : NOTICE_TASK_STATUS_MAP.unread;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden animate-fade-in">
        {/* 헤더 */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 bg-indigo-500/20 rounded-xl border border-indigo-400/30 shrink-0">
              <ClipboardList className="w-5 h-5 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-bold text-indigo-200 mb-0.5">
                <span>업무요청 이행결과 작성</span>
                <span>•</span>
                <span className={`px-2 py-0.5 rounded-md font-bold ${statusInfo.badgeColor}`}>
                  {statusInfo.label}
                </span>
              </div>
              <h3 className="text-base font-black tracking-tight truncate">{notice.title}</h3>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-white/10 rounded-xl transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 폼 바디 */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {/* 반려 이력이 있는 경우 사유 알림 */}
          {existingTask?.status === 'returned' && existingTask.returnReason && (
            <div className="bg-rose-50 border border-rose-200 p-4 rounded-2xl flex items-start gap-3 text-xs text-rose-900">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h4 className="font-black text-rose-900">본사 반려 사유 안내</h4>
                <p className="font-medium leading-relaxed">{existingTask.returnReason}</p>
              </div>
            </div>
          )}

          {/* 수행자 정보 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
            <div>
              <label className="text-xs font-black text-slate-700 block mb-1">사업장 명칭</label>
              <input
                type="text"
                value={currentUser.siteName || '사업장'}
                disabled
                className="w-full p-2 text-xs font-bold bg-slate-200 border border-slate-300 rounded-xl text-slate-600"
              />
            </div>
            <div>
              <label className="text-xs font-black text-slate-700 block mb-1">
                이행 수행 담당자 성명 <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={executorName}
                onChange={e => setExecutorName(e.target.value)}
                placeholder="홍길동 과장"
                className="w-full p-2 text-xs font-bold bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500"
                required
              />
            </div>
          </div>

          {/* 이행 내용 및 주요 결과 */}
          <div className="space-y-4">
            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">
                1. 세부 이행 수행 내용 <span className="text-rose-500">*</span>
              </label>
              <textarea
                value={executionContent}
                onChange={e => setExecutionContent(e.target.value)}
                rows={4}
                placeholder="요청된 안전 조치 사항의 구체적 이행 내용 및 현장 조치 상태를 서술하세요."
                className="w-full p-3 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 font-sans leading-relaxed"
                maxLength={5000}
                required
              />
            </div>

            <div>
              <label className="text-xs font-black text-slate-800 block mb-1">2. 주요 조치 결과 및 성과</label>
              <textarea
                value={majorResults}
                onChange={e => setMajorResults(e.target.value)}
                rows={3}
                placeholder="조치 완료 결과, 개선된 위험 요인 및 교육 이수 결과 등을 기술하세요."
                className="w-full p-3 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 font-sans leading-relaxed"
                maxLength={5000}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-black text-slate-800 block mb-1">3. 미완료 보완 필요사항 (선택)</label>
                <textarea
                  value={pendingItems}
                  onChange={e => setPendingItems(e.target.value)}
                  rows={2}
                  placeholder="예산 반영, 자재 수급 대기 등의 사유 기술"
                  className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500"
                  maxLength={3000}
                />
              </div>

              <div>
                <label className="text-xs font-black text-slate-800 block mb-1">4. 향후 유지관리 계획 (선택)</label>
                <textarea
                  value={futurePlans}
                  onChange={e => setFuturePlans(e.target.value)}
                  rows={2}
                  placeholder="정기 재점검 및 지속 모니터링 계획"
                  className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500"
                  maxLength={3000}
                />
              </div>
            </div>
          </div>

          {/* 증빙 링크 (Firebase Storage 미사용 구동) */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                <ExternalLink className="w-4 h-4 text-indigo-600" />
                <span>증빙 사진 및 제출 서류 외부 공유 링크 (최대 5개)</span>
              </label>
              <button
                type="button"
                onClick={handleAddTaskLink}
                className="flex items-center gap-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>링크 추가</span>
              </button>
            </div>

            {taskLinks.length === 0 ? (
              <p className="text-[11px] text-slate-400 font-medium py-1">
                등록된 링크가 없습니다. 구글 드라이브, 사진 공유 URL, 그룹웨어 결재 URL 등을 등록해 주세요.
              </p>
            ) : (
              <div className="space-y-2">
                {taskLinks.map((link, idx) => (
                  <div key={idx} className="flex items-center gap-2 bg-white p-2 rounded-xl border border-slate-200">
                    <input
                      type="text"
                      value={link.title}
                      onChange={e => handleTaskLinkChange(idx, 'title', e.target.value)}
                      placeholder="증빙 명칭 (예: [사진] 현장 조치 전후)"
                      className="w-1/3 p-1.5 text-xs border border-slate-200 rounded-lg"
                    />
                    <input
                      type="url"
                      value={link.url}
                      onChange={e => handleTaskLinkChange(idx, 'url', e.target.value)}
                      placeholder="https://drive.google.com/..."
                      className="flex-1 p-1.5 text-xs border border-slate-200 rounded-lg font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveTaskLink(idx)}
                      className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </form>

        {/* 푸터 */}
        <div className="p-4 bg-slate-100 border-t border-slate-200 flex items-center justify-between shrink-0">
          <span className="text-[10px] text-slate-400 font-mono">Notice ID: {notice.id}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-bold text-slate-600 bg-white hover:bg-slate-200 rounded-xl border border-slate-300 transition cursor-pointer"
            >
              취소
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="flex items-center gap-1.5 px-5 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md transition cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>
                {existingTask?.status === 'submitted' || existingTask?.status === 'completed'
                  ? '업무요청 결과 재제출'
                  : '업무요청 결과 제출'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
