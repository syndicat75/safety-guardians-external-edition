/**
 * @file NoticeManagement.tsx
 * @description 안전보건 공지사항 및 업무요청 관리 독립 모듈의 최상위 메인 통합 관제 상위 컴포넌트입니다.
 *              사용자 권한(admin, site, viewer, inspector)에 따라 최적화된 탭 네비게이션 및 모달 제어를 수행합니다.
 */

import React, { useState, useEffect } from 'react';
import { Notice, NoticeTask } from '../types/notice';
import { fetchNotices, saveNotice, findDuplicateNotices, archiveDuplicateNotice } from '../utils/noticeService';
import NoticeList from './notices/NoticeList';
import NoticeDetailModal from './notices/NoticeDetailModal';
import NoticeEditor from './notices/NoticeEditor';
import NoticeTaskDashboard from './notices/NoticeTaskDashboard';
import NoticeTaskDetail from './notices/NoticeTaskDetail';
import NoticeDashboard from './notices/NoticeDashboard';
import NoticePrintView from './notices/NoticePrintView';
import { runNoticeDepartmentMigration } from '../utils/noticeMigration';
import {
  Megaphone,
  Bell,
  ClipboardCheck,
  BarChart3,
  Plus,
  RefreshCw,
  FileSpreadsheet
} from 'lucide-react';
import { logFunctionCall, logEvent } from '../utils/logger';
import { CurrentUser } from '../types';
import { canManageNotices } from '../utils/noticePermissions';

interface NoticeManagementProps {
  currentUser: CurrentUser;
  allSites?: Array<{ id: string; name: string; region?: string }>;
  onOpenSelfInspection?: (templateId: string) => void;
  showToast?: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export default function NoticeManagement({
  currentUser,
  allSites = [],
  onOpenSelfInspection,
  showToast = (msg) => console.log(msg)
}: NoticeManagementProps): React.JSX.Element {
  logFunctionCall('NoticeManagement.Render', { role: currentUser.role });

  const isAdmin = canManageNotices(currentUser);

  // 관리자 서브탭: noticeList | taskStatus | stats
  // 사업장/조회 서브탭: noticeList | myTasks
  const [activeSubTab, setActiveSubTab] = useState<string>('noticeList');

  const [notices, setNotices] = useState<Notice[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // 모달 제어 상태들
  const [selectedNotice, setSelectedNotice] = useState<Notice | null>(null);
  const [editingNotice, setEditingNotice] = useState<Notice | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);

  // 업무요청 작성 모달
  const [taskSubmissionNotice, setTaskSubmissionNotice] = useState<Notice | null>(null);
  const [taskSubmissionExisting, setTaskSubmissionExisting] = useState<NoticeTask | null>(null);

  // 인쇄 전용 메인 모달
  const [printNotice, setPrintNotice] = useState<Notice | null>(null);

  // 중복 공지 관리 모달 상태
  const [duplicateGroups, setDuplicateGroups] = useState<Array<{ original: Notice; duplicates: Notice[] }>>([]);
  const [isDuplicateModalOpen, setIsDuplicateModalOpen] = useState<boolean>(false);
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState<boolean>(false);

  useEffect(() => {
    loadNoticesData();
    if (isAdmin) {
      runNoticeDepartmentMigration(currentUser.name || '최고관리자', false)
        .then(res => {
          if (res.updatedCount > 0) {
            loadNoticesData();
          }
        })
        .catch(err => console.warn('Department migration background check:', err));
    }
  }, [currentUser, isAdmin]);

  const handleRunDepartmentMigration = async () => {
    logFunctionCall('NoticeManagement.handleRunDepartmentMigration');
    const confirmMsg = "Firestore에 저장된 공식 부서명\n표기가 다른 부서명('안전보건팀', '본사안전보건팀' 등)을 '본사 안전보건팀'으로 통일합니다.\n사용자가 작성한 자유문장과 결재정보는 변경하지 않습니다.\n계속하시겠습니까?";
    if (!window.confirm(confirmMsg)) return;

    try {
      const res = await runNoticeDepartmentMigration(currentUser.name || '최고관리자', true);
      showToast(res.message, res.success ? 'success' : 'error');
      if (res.updatedCount > 0) {
        loadNoticesData();
      }
    } catch (err: any) {
      showToast('마이그레이션 실패: ' + (err.message || err), 'error');
    }
  };

  const loadNoticesData = async (forceRefresh: boolean = false) => {
    logFunctionCall('NoticeManagement.loadNoticesData', { forceRefresh });
    setIsLoading(true);
    try {
      const list = await fetchNotices(currentUser, forceRefresh);
      // Ensure deduplication by notice id
      const uniqueList = Array.from(new Map(list.map(item => [item.id, item])).values());
      setNotices(uniqueList);
    } catch (err: any) {
      showToast('공지사항 데이터를 불러오지 못했습니다: ' + (err.message || err), 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCheckDuplicates = async () => {
    setIsCheckingDuplicates(true);
    try {
      const res = await findDuplicateNotices();
      setDuplicateGroups(res);
      setIsDuplicateModalOpen(true);
      if (res.length === 0) {
        showToast('중복 생성된 공지사항이 없습니다.', 'info');
      } else {
        showToast(`중복 공지 ${res.length}건이 발견되었습니다.`, 'info');
      }
    } catch (err: any) {
      showToast('중복 공지 조회 실패: ' + (err.message || err), 'error');
    } finally {
      setIsCheckingDuplicates(false);
    }
  };

  const handleArchiveDuplicate = async (duplicateId: string) => {
    try {
      await archiveDuplicateNotice(duplicateId, currentUser);
      showToast('중복 공지가 보관(Archived) 처리되었습니다.', 'success');
      setDuplicateGroups(prev =>
        prev
          .map(group => ({
            ...group,
            duplicates: group.duplicates.filter(d => d.id !== duplicateId)
          }))
          .filter(group => group.duplicates.length > 0)
      );
      loadNoticesData();
    } catch (err: any) {
      showToast('보관 처리 실패: ' + (err.message || err), 'error');
    }
  };

  const handleSaveNotice = async (noticeData: Partial<Notice>, isCoreContentChanged: boolean): Promise<Notice> => {
    logFunctionCall('NoticeManagement.handleSaveNotice', { isCoreContentChanged });
    try {
      const saved = await saveNotice(noticeData, allSites, currentUser, isCoreContentChanged);
      setNotices(prev => {
        const exists = prev.some(n => n.id === saved.id);
        if (exists) {
          return prev.map(n => (n.id === saved.id ? saved : n));
        } else {
          return [saved, ...prev];
        }
      });
      loadNoticesData();
      return saved;
    } catch (err: any) {
      showToast('저장 실패: ' + (err.message || err), 'error');
      throw err;
    }
  };

  const handleOpenTaskSubmission = (notice: Notice, task: NoticeTask | null) => {
    logFunctionCall('NoticeManagement.handleOpenTaskSubmission', { noticeId: notice.id });
    setTaskSubmissionNotice(notice);
    setTaskSubmissionExisting(task);
  };

  return (
    <div className="space-y-6 animate-fade-in w-full pb-10">
      {/* 헤더 섹션 */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-3xl p-6 sm:p-7 text-white shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4 border border-slate-800">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-indigo-500/20 rounded-2xl border border-indigo-400/30 text-indigo-300 shrink-0">
            <Megaphone className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[10px] font-black uppercase tracking-wider text-indigo-300 bg-indigo-500/20 px-2.5 py-0.5 rounded-full border border-indigo-400/30">
                SAFETY GUARDIANS NOTICES & TASKS
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black tracking-tight">안전보건 공지사항 및 업무요청 관리</h2>
            <p className="text-xs text-indigo-200/80 font-medium mt-1">
              본사 안전 방침 배포, 중요 공지 수신 확인 및 사업장별 업무요청 제출 상태를 통합 관리합니다.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => loadNoticesData(true)}
            className="p-2.5 text-indigo-200 hover:text-white bg-white/10 hover:bg-white/20 rounded-xl transition cursor-pointer"
            title="새로고침"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>

          {isAdmin && (
            <>
              <button
                type="button"
                onClick={handleCheckDuplicates}
                disabled={isCheckingDuplicates}
                className="px-3.5 py-2.5 text-xs font-bold text-rose-200 hover:text-white bg-rose-500/20 hover:bg-rose-500/30 rounded-xl transition cursor-pointer border border-rose-400/30 disabled:opacity-50"
                title="편집 중 복제 생성된 중복 공지사항 검사 및 정리"
              >
                {isCheckingDuplicates ? '중복 검사 중...' : '중복 공지 정리'}
              </button>

              <button
                type="button"
                onClick={handleRunDepartmentMigration}
                className="px-3.5 py-2.5 text-xs font-bold text-amber-200 hover:text-white bg-amber-500/20 hover:bg-amber-500/30 rounded-xl transition cursor-pointer border border-amber-400/30"
                title="부서명 마이그레이션 수동 실행"
              >
                부서명 마이그레이션
              </button>

              <button
                type="button"
                onClick={() => {
                  logFunctionCall('NoticeManagement.openNewNoticeEditor');
                  setEditingNotice(null);
                  setIsEditorOpen(true);
                }}
                className="flex items-center gap-1.5 px-4 py-2.5 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl shadow-md transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>신규 공지 배포</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* 서브 탭 네비게이션 */}
      <div className="flex items-center gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-sm overflow-x-auto scrollbar-thin">
        <button
          type="button"
          onClick={() => setActiveSubTab('noticeList')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-black rounded-xl transition cursor-pointer whitespace-nowrap ${
            activeSubTab === 'noticeList'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Megaphone className="w-4 h-4" />
          <span>공지사항</span>
        </button>

        {isAdmin ? (
          <>
            <button
              type="button"
              onClick={() => setActiveSubTab('taskStatus')}
              className={`flex items-center gap-2 px-4 py-2 text-xs font-black rounded-xl transition cursor-pointer whitespace-nowrap ${
                activeSubTab === 'taskStatus'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              <span>업무요청 이행현황</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('stats')}
              className={`flex items-center gap-2 px-4 py-2 text-xs font-black rounded-xl transition cursor-pointer whitespace-nowrap ${
                activeSubTab === 'stats'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span>공지 통계</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setActiveSubTab('myTasks')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-black rounded-xl transition cursor-pointer whitespace-nowrap ${
              activeSubTab === 'myTasks'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <ClipboardCheck className="w-4 h-4" />
            <span>나의 업무요청 이행</span>
          </button>
        )}
      </div>

      {/* 서브탭별 주 콘텐츠 렌더링 */}
      {activeSubTab === 'noticeList' && (
        <NoticeList
          notices={notices}
          currentUser={currentUser}
          onSelectNotice={notice => setSelectedNotice(notice)}
          onNewNotice={() => {
            setEditingNotice(null);
            setIsEditorOpen(true);
          }}
        />
      )}

      {activeSubTab === 'taskStatus' && (
        <NoticeTaskDashboard
          notices={notices}
          allSites={allSites}
          currentUser={currentUser}
          showToast={showToast}
        />
      )}

      {activeSubTab === 'stats' && (
        <NoticeDashboard notices={notices} currentUser={currentUser} />
      )}

      {/* 사업장 전용 탭: 나의 업무요청 */}
      {activeSubTab === 'myTasks' && (
        <NoticeList
          notices={notices.filter(n => n.noticeType === 'task')}
          currentUser={currentUser}
          onSelectNotice={notice => setSelectedNotice(notice)}
        />
      )}

      {/* 공지 세부 모달 */}
      {selectedNotice && (
        <NoticeDetailModal
          notice={selectedNotice}
          currentUser={currentUser}
          onClose={() => setSelectedNotice(null)}
          onEditNotice={notice => {
            setSelectedNotice(null);
            setEditingNotice(notice);
            setIsEditorOpen(true);
          }}
          onOpenTaskSubmission={(notice, task) => {
            setSelectedNotice(null);
            handleOpenTaskSubmission(notice, task);
          }}
          onOpenSelfInspection={onOpenSelfInspection}
          onOpenPrintView={notice => {
            setSelectedNotice(null);
            setPrintNotice(notice);
          }}
          showToast={showToast}
        />
      )}

      {/* 공지 작성/수정 모달 */}
      {isEditorOpen && (
        <NoticeEditor
          initialNotice={editingNotice}
          allSites={allSites}
          currentUser={currentUser}
          onSave={handleSaveNotice}
          onClose={() => {
            setIsEditorOpen(false);
            setEditingNotice(null);
          }}
          showToast={showToast}
        />
      )}

      {/* 업무요청 이행 작성 모달 */}
      {taskSubmissionNotice && (
        <NoticeTaskDetail
          notice={taskSubmissionNotice}
          existingTask={taskSubmissionExisting}
          currentUser={currentUser}
          onClose={() => {
            setTaskSubmissionNotice(null);
            setTaskSubmissionExisting(null);
          }}
          onOpenSelfInspection={onOpenSelfInspection}
          showToast={showToast}
        />
      )}

      {/* 인쇄 전용 모달 */}
      {printNotice && (
        <NoticePrintView
          notice={printNotice}
          onClose={() => setPrintNotice(null)}
        />
      )}

      {/* 중복 공지사항 정리 모달 */}
      {isDuplicateModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[85vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-fade-in">
            <div className="p-4 sm:p-5 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-rose-500/20 rounded-xl border border-rose-400/30 text-rose-300">
                  <Megaphone className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black">편집 중 복제 생성된 중복 공지사항 정리</h3>
                  <p className="text-xs text-slate-300">동일한 제목과 내용을 가진 공지사항 중 복제 생성된 항목을 보관(Archived) 처리합니다.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsDuplicateModalOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto space-y-6 flex-1">
              {duplicateGroups.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <p className="text-sm font-bold text-slate-700">발견된 중복 공지사항이 없습니다.</p>
                  <p className="text-xs text-slate-500">모든 공지사항이 고유한 문서 ID로 정상 유지되고 있습니다.</p>
                </div>
              ) : (
                duplicateGroups.map((group, groupIdx) => (
                  <div key={groupIdx} className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                    <div className="border-b border-slate-200 pb-2">
                      <span className="text-[10px] font-black uppercase text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">
                        중복 그룹 #{groupIdx + 1}
                      </span>
                      <h4 className="text-sm font-black text-slate-900 mt-1">{group.original.title}</h4>
                    </div>

                    <div className="space-y-2">
                      <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs">
                        <div className="flex items-center justify-between font-bold text-emerald-900 mb-1">
                          <span>[원본 공지사항] (보존)</span>
                          <span className="font-mono text-[11px] text-emerald-700">{group.original.id}</span>
                        </div>
                        <div className="text-slate-600 space-y-0.5 text-[11px]">
                          <p>최초 게시일: {group.original.publishAt ? group.original.publishAt.slice(0, 10) : '미지정'}</p>
                          <p>생성 일시: {group.original.createdAt ? new Date(group.original.createdAt).toLocaleString() : '미지정'}</p>
                        </div>
                      </div>

                      {group.duplicates.map((dupNotice, dupIdx) => (
                        <div key={dupIdx} className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-0.5 text-[11px]">
                            <div className="flex items-center gap-2 font-bold text-rose-900">
                              <span>[편집 중 생성된 복제 공지 #{dupIdx + 1}]</span>
                              <span className="font-mono text-[11px] text-rose-700">{dupNotice.id}</span>
                            </div>
                            <p className="text-slate-600">게시일: {dupNotice.publishAt ? dupNotice.publishAt.slice(0, 10) : '미지정'}</p>
                            <p className="text-slate-600">생성 일시: {dupNotice.createdAt ? new Date(dupNotice.createdAt).toLocaleString() : '미지정'}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleArchiveDuplicate(dupNotice.id)}
                            className="px-3.5 py-2 text-xs font-black text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-xs transition cursor-pointer shrink-0"
                          >
                            복제본 보관(Archived) 처리
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 bg-slate-100 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => setIsDuplicateModalOpen(false)}
                className="px-5 py-2 text-xs font-bold text-slate-700 bg-white hover:bg-slate-200 border border-slate-300 rounded-xl transition cursor-pointer"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
