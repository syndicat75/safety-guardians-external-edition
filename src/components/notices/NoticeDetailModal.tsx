/**
 * @file NoticeDetailModal.tsx
 * @description 상단 공지사항 및 공지목록에서 공지 제목 클릭 시 화면 중앙에 노출되는 독립 모달 팝업 컴포넌트입니다.
 *              PC/모바일 반응형 레이아웃을 지원하며, 넓고 쾌적한 팝업 내에서 긴 공지 본문, 첨부파일, 외부 링크, 연계 기능 등을
 *              편안하게 읽고 사용할 수 있도록 제공합니다.
 *              열람 여부/Receipt 기록 등의 Firestore 추가 쓰기를 전혀 발생시키지 않고 순수 클라이언트 뷰어 모달로 작동합니다.
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Notice,
  NoticeTask,
  NOTICE_CATEGORY_MAP,
  NOTICE_PRIORITY_MAP,
  NOTICE_TYPE_MAP
} from '../../types/notice';
import { fetchNoticeTasks, deleteNotice } from '../../utils/noticeService';
import {
  X,
  Megaphone,
  Printer,
  Edit,
  Trash2,
  ExternalLink,
  FileText,
  ClipboardList,
  Clock,
  CheckSquare,
  Paperclip,
  Download,
  AlertTriangle
} from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';
import { CurrentUser } from '../../types';
import { getSiteInspectionRecordStatusForNotice } from '../../utils/noticeLinkedInspectionService';
import { normalizeDepartmentName } from '../../config/organizationConfig';
import { canEditNotice, canManageNotices } from '../../utils/noticePermissions';

export interface NoticeDetailModalProps {
  /** 조회 대상 공지사항 객체 */
  notice: Notice | null;
  /** 모달 오픈 상태 (미지정 시 notice가 존재할 때 열림) */
  isOpen?: boolean;
  /** 모달 닫기 콜백 */
  onClose: () => void;
  /** 현재 로그인 사용자 객체 */
  currentUser?: CurrentUser | null;
  /** 공지사항 수정 콜백 (권한 있을 시) */
  onEditNotice?: (notice: Notice) => void;
  /** 공지사항 삭제 콜백 (권한 있을 시) */
  onDeleteNotice?: (noticeId: string) => void;
  /** 업무요청 수행 작성/조회 바로가기 콜백 */
  onOpenTaskSubmission?: (notice: Notice, task: NoticeTask | null) => void;
  /** 연계 자체점검표 작성 바로가기 콜백 */
  onOpenSelfInspection?: (templateId: string) => void;
  /** 인쇄/PDF 보기 콜백 */
  onOpenPrintView?: (notice: Notice) => void;
  /** 알림 토스트 함수 */
  showToast?: (msg: string, type: 'success' | 'error' | 'info') => void;
}

/**
 * @function parseDateStr
 * @description 날짜 표기를 YYYY.MM.DD HH:mm 문자열 형식으로 표준화합니다.
 */
function parseDateStr(val?: string | Date | null): string {
  if (!val) return '';
  try {
    const d = new Date(val);
    if (isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const h = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${y}.${m}.${day} ${h}:${min}`;
  } catch (_) {
    return '';
  }
}

/**
 * @component NoticeDetailModal
 * @description 공지사항 세부 내용을 중앙 팝업 모달 형태로 제공하는 화면 컴포넌트
 */
export default function NoticeDetailModal({
  notice,
  isOpen = true,
  onClose,
  currentUser = null,
  onEditNotice,
  onDeleteNotice,
  onOpenTaskSubmission,
  onOpenSelfInspection,
  onOpenPrintView,
  showToast = () => {}
}: NoticeDetailModalProps): React.JSX.Element | null {
  const isOpened = notice !== null && isOpen;

  // 비동기 연계 업무요청 및 점검 기록 상태
  const [task, setTask] = useState<NoticeTask | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [inspectionRecordState, setInspectionRecordState] = useState<{
    status: 'none' | 'in_progress' | 'completed';
    recordId?: string;
  }>({ status: 'none' });

  // 1. 배경 스크롤 잠금 (modal open 시 body overflow hidden)
  useEffect(() => {
    if (!isOpened) return;

    logFunctionCall('NoticeDetailModal.Open', { noticeId: notice?.id });

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpened, notice?.id]);

  // 2. 키보드 ESC 키 이벤트 수신기
  useEffect(() => {
    if (!isOpened) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpened, onClose]);

  // 3. 연계 업무요청 및 연계 점검표 비동기 데이터 조회 (읽기 전용, 쓰기 없음)
  useEffect(() => {
    if (!isOpened || !notice) return;

    let isMounted = true;

    // 업무요청 공지일 때 관련 업무 task 정보 로드
    if (notice.noticeType === 'task' && currentUser?.siteId) {
      fetchNoticeTasks(notice.id, currentUser.siteId)
        .then(tasks => {
          if (isMounted && tasks.length > 0) {
            setTask(tasks[0]);
          }
        })
        .catch(err => console.warn('[LOAD_NOTICE_TASK_FAILED]', err));
    }

    // 연계 자체점검 상태 검증
    if (notice.linkedSelfInspection?.enabled && currentUser && (currentUser.siteId || currentUser.id)) {
      getSiteInspectionRecordStatusForNotice(
        currentUser.siteId || currentUser.id,
        notice.linkedSelfInspection.templateId
      ).then(res => {
        if (isMounted) setInspectionRecordState(res);
      });
    }

    return () => {
      isMounted = false;
    };
  }, [isOpened, notice, currentUser]);

  if (!isOpened || !notice || typeof document === 'undefined') {
    return null;
  }

  // 삭제 처리
  const handleDeleteNoticeClick = async () => {
    if (!currentUser) return;
    if (!window.confirm(`'${notice.title}' 공지사항을 삭제하시겠습니까?\n삭제된 공지사항은 복구할 수 없습니다.`)) {
      return;
    }

    setIsDeleting(true);
    try {
      await deleteNotice(notice.id, currentUser);
      showToast('공지사항이 정상적으로 삭제되었습니다.', 'success');
      if (onDeleteNotice) onDeleteNotice(notice.id);
      onClose();
    } catch (err: any) {
      showToast('공지사항 삭제 실패: ' + (err.message || err), 'error');
    } finally {
      setIsDeleting(false);
    }
  };

  const priorityInfo = NOTICE_PRIORITY_MAP[notice.priority] || NOTICE_PRIORITY_MAP.normal;
  const publishDateStr = parseDateStr(notice.publishAt);
  const expireDateStr = parseDateStr(notice.expireAt);

  return createPortal(
    <div
      className="notice-modal-backdrop fixed inset-0 z-[100000] bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-hidden"
      onClick={onClose}
      role="presentation"
    >
      {/* 팝업 컨테이너: Portal 기반 최상위 독립 모달 (PC max-w 920px, 모바일 반응형 100dvh) */}
      <section
        className="notice-modal-panel relative z-[100001] bg-white rounded-2xl shadow-2xl border border-slate-200 w-[calc(100vw-24px)] sm:w-full max-w-[920px] max-h-[calc(100dvh-24px)] sm:max-h-[calc(100dvh-64px)] flex flex-col overflow-hidden animate-fade-in my-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notice-modal-title"
        onClick={e => e.stopPropagation()}
      >
        {/* 모달 상단 헤더 */}
        <header className="notice-modal-header bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0 border-b border-indigo-900/40">
          <div className="flex items-center gap-3 min-w-0 pr-2">
            <div className="p-2.5 bg-indigo-500/20 rounded-xl border border-indigo-400/30 shrink-0">
              <Megaphone className="w-5 h-5 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-indigo-200 mb-0.5">
                <span className="bg-indigo-500/30 px-2 py-0.5 rounded-md border border-indigo-400/30">
                  {NOTICE_TYPE_MAP[notice.noticeType] || '일반공지'}
                </span>
                <span>•</span>
                <span>{NOTICE_CATEGORY_MAP[notice.category] || notice.category}</span>
                <span>•</span>
                <span className="font-mono">v{notice.version}</span>
              </div>
              <h3
                id="notice-modal-title"
                className="text-base sm:text-lg font-black tracking-tight text-white line-clamp-2 sm:truncate"
              >
                {notice.title}
              </h3>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {currentUser && canEditNotice(notice, currentUser) && onEditNotice && (
              <button
                type="button"
                onClick={() => onEditNotice(notice)}
                className="flex items-center gap-1.5 text-xs font-black bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white px-3 py-2 rounded-xl shadow-xs transition cursor-pointer"
                title="공지사항 수정"
              >
                <Edit className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">수정</span>
              </button>
            )}

            {currentUser && canManageNotices(currentUser) && (
              <button
                type="button"
                onClick={handleDeleteNoticeClick}
                disabled={isDeleting}
                className="flex items-center gap-1.5 text-xs font-black bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white px-3 py-2 rounded-xl shadow-xs transition cursor-pointer"
                title="공지사항 삭제"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">삭제</span>
              </button>
            )}

            {onOpenPrintView && (
              <button
                type="button"
                onClick={() => onOpenPrintView(notice)}
                className="flex items-center gap-1 text-xs font-bold bg-white/10 hover:bg-white/20 text-white px-3 py-2 rounded-xl transition cursor-pointer"
                title="인쇄 및 PDF 저장"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">인쇄</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="공지사항 닫기"
              className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-300 hover:text-white hover:bg-white/10 rounded-xl transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* 모달 중앙 본문 스크롤 영역 */}
        <main className="notice-modal-body flex-1 min-h-0 overflow-y-auto p-4 sm:p-7 space-y-5 bg-slate-50/50">
          {/* 게시 요약 메타 바 */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`px-2.5 py-1 rounded-lg font-bold border ${priorityInfo.badgeColor}`}>
                중요도: {priorityInfo.label}
              </span>
              <span className="font-bold text-slate-700 bg-slate-100 px-2.5 py-1 rounded-lg border border-slate-200">
                게시부서: {normalizeDepartmentName(notice.department)}
              </span>
              {notice.authorName && (
                <span className="font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg border border-slate-200">
                  작성자: {notice.authorName}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-slate-500 font-medium text-[11px] sm:text-xs">
              {publishDateStr && <span>게시일: {publishDateStr}</span>}
              {expireDateStr ? (
                <span>게시기간: {publishDateStr} ~ {expireDateStr}</span>
              ) : (
                <span>게시기간: 상시 게시</span>
              )}
              {notice.contactInfo && <span>문의: {notice.contactInfo}</span>}
            </div>
          </div>

          {/* 부제목 */}
          {notice.subtitle && (
            <div className="bg-indigo-50/80 p-3.5 rounded-xl border border-indigo-100 text-xs sm:text-sm font-bold text-indigo-900 leading-relaxed">
              💡 {notice.subtitle}
            </div>
          )}

          {/* 공지사항 본문 전체 (넓고 읽기 편함, 가로 넘침 방지) */}
          <div className="bg-white p-5 sm:p-8 rounded-2xl border border-slate-200/90 shadow-xs text-slate-800 font-sans max-w-full">
            <div className="whitespace-pre-wrap [word-break:keep-all] [overflow-wrap:anywhere] leading-[1.75] text-[15px] sm:text-[16px] text-slate-800 [&_img]:max-w-full [&_img]:h-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto">
              {notice.content}
            </div>
          </div>

          {/* 연결된 첨부파일 및 외부 링크 목록 */}
          {notice.links && notice.links.length > 0 && (
            <div className="space-y-2 bg-white p-4.5 rounded-2xl border border-slate-200/90 shadow-xs">
              <h4 className="text-xs sm:text-sm font-black text-slate-800 flex items-center gap-2">
                <Paperclip className="w-4 h-4 text-indigo-600" />
                <span>첨부파일 및 외부 참고자료 ({notice.links.length}건)</span>
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                {notice.links.map((link, idx) => (
                  <a
                    key={link.id || idx}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={e => e.stopPropagation()}
                    className="flex items-center justify-between p-3 bg-slate-50 hover:bg-indigo-50/60 active:bg-indigo-100/60 rounded-xl border border-slate-200 hover:border-indigo-300 transition text-xs sm:text-sm group"
                  >
                    <div className="flex items-center gap-2 min-w-0 pr-2">
                      <FileText className="w-4 h-4 text-indigo-500 shrink-0" />
                      <span className="font-bold text-slate-800 truncate group-hover:text-indigo-900">
                        {link.title || link.url}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 text-indigo-600 font-bold shrink-0">
                      <span className="text-[11px] hidden sm:inline">보기/다운로드</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* 연계된 자체점검표 카드 */}
          {notice.linkedSelfInspection?.enabled && onOpenSelfInspection && (
            <div className="bg-gradient-to-r from-emerald-50/90 via-teal-50/80 to-emerald-50/90 p-4 sm:p-5 rounded-2xl border border-emerald-200/90 space-y-3">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 bg-emerald-100/90 text-emerald-800 rounded-xl shrink-0 mt-0.5">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                      <span className="bg-emerald-600 text-white px-2 py-0.5 rounded-md font-black">
                        자체점검표 연계
                      </span>
                      {notice.linkedSelfInspection.category && (
                        <span className="bg-white border border-emerald-200 text-emerald-800 px-2 py-0.5 rounded-md">
                          {notice.linkedSelfInspection.category}
                        </span>
                      )}
                      <span className="bg-white border border-slate-200 text-slate-700 px-2 py-0.5 rounded-md">
                        버전: {notice.linkedSelfInspection.templateVersion || 'v1'}
                      </span>
                    </div>
                    <h4 className="text-xs sm:text-sm font-black text-emerald-950">
                      {notice.linkedSelfInspection.templateTitle || '연계 자체점검표'}
                    </h4>
                    {notice.linkedSelfInspection.instructionText && (
                      <p className="text-xs text-emerald-800 font-medium leading-relaxed">
                        {notice.linkedSelfInspection.instructionText}
                      </p>
                    )}
                  </div>
                </div>

                <div className="shrink-0 self-stretch sm:self-center flex flex-col items-end gap-1.5">
                  {(currentUser?.role === 'viewer' || (currentUser?.role as string) === 'VIEWER') ? (
                    <span className="text-xs font-bold text-slate-400 bg-slate-100 px-3 py-1.5 rounded-xl border border-slate-200">
                      조회 전용 권한
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenSelfInspection(notice.linkedSelfInspection!.templateId);
                      }}
                      className={`w-full sm:w-auto px-4 py-2.5 min-h-[44px] text-xs font-black rounded-xl shadow-xs transition cursor-pointer flex items-center justify-center gap-1.5 ${
                        inspectionRecordState.status === 'completed'
                          ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                          : inspectionRecordState.status === 'in_progress'
                          ? 'bg-amber-600 hover:bg-amber-700 text-white'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      }`}
                    >
                      <CheckSquare className="w-4 h-4" />
                      <span>
                        {inspectionRecordState.status === 'completed'
                          ? '제출된 점검결과 보기'
                          : inspectionRecordState.status === 'in_progress'
                          ? '작성 중인 점검 계속'
                          : '자체점검 시작'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 업무요청 수행 결과 바로가기 */}
          {notice.noticeType === 'task' && currentUser?.siteId && onOpenTaskSubmission && (
            <div className="bg-indigo-50/60 p-4 sm:p-5 rounded-2xl border border-indigo-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-black text-indigo-900">
                  <ClipboardList className="w-5 h-5 text-indigo-600" />
                  <span>업무요청 수행 결과 작성 및 제출</span>
                </div>
                <p className="text-[11px] text-indigo-700 font-medium">
                  요청된 안전보건 조치 이행 결과를 작성하고 본사 안전부서로 제출하세요.
                </p>
              </div>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenTaskSubmission(notice, task);
                }}
                className="px-5 py-2.5 min-h-[44px] text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md transition cursor-pointer shrink-0 flex items-center justify-center"
              >
                {task?.status === 'submitted' || task?.status === 'completed'
                  ? '수행 결과 조회 / 수정'
                  : '수행 결과 작성'}
              </button>
            </div>
          )}
        </main>

        {/* 모달 하단 푸터 (고정 버튼) */}
        <footer className="notice-modal-footer p-3.5 sm:p-4 bg-slate-100 border-t border-slate-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">공지 ID: {notice.id}</span>
          </div>

          <div className="flex items-center gap-2">
            {currentUser && canEditNotice(notice, currentUser) && onEditNotice && (
              <button
                type="button"
                onClick={() => onEditNotice(notice)}
                className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] text-xs sm:text-sm font-black text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-xl transition cursor-pointer"
              >
                <Edit className="w-4 h-4" />
                <span>수정</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="px-6 py-2.5 min-h-[44px] text-xs sm:text-sm font-bold text-slate-700 bg-white hover:bg-slate-200 active:bg-slate-300 rounded-xl border border-slate-300 transition cursor-pointer shadow-xs flex items-center justify-center"
            >
              닫기
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body
  );
}
