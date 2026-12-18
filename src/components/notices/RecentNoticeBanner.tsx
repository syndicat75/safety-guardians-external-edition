/**
 * @file RecentNoticeBanner.tsx
 * @description 등록일로부터 최근 7일 이내의 공지사항 목록을 로그인 사용자 화면 상단에 노출하는 상단 배너 독립 컴포넌트입니다.
 *              열람/미확인 체크 없이 모든 등록된 공지사항 중 7일 이내 항목을 정렬하여 보여주며,
 *              조회 실패 시 전체 애플리케이션의 렌더링에 영향을 주지 않도록 try-catch로 안전하게 처리합니다.
 */

import React, { useState, useEffect } from 'react';
import { Notice } from '../../types/notice';
import { CurrentUser } from '../../types';
import NoticeDetailModal from './NoticeDetailModal';
import { Megaphone, ChevronRight, Paperclip, FileText, ExternalLink } from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';
import { normalizeDepartmentName } from '../../config/organizationConfig';
import {
  fetchRecentBannerNotices,
  getRecentBannerNoticesSync,
  parseNoticeDate,
  isRecent7Days
} from '../../utils/noticeService';

export { parseNoticeDate, isRecent7Days };

interface RecentNoticeBannerProps {
  /** 현재 로그인한 사용자 객체 */
  currentUser: CurrentUser | null;
  /** 공지사항 게시판 전체보기 클릭 핸들러 */
  onViewAllNotices?: () => void;
  /** 토스트 메시지 알림 함수 */
  showToast?: (msg: string, type: 'success' | 'error' | 'info') => void;
}

/**
 * @component RecentNoticeBanner
 * @description 로그인 사용자 상단 공지사항 배너
 *              - 15분 Persistent LocalStorage TTL 캐시 적용
 *              - In-flight 중복 Promise 단일화 적용
 *              - limit(20) 바운딩 쿼리 적용 (과도한 Firestore Read 완벽 차단)
 */
export default function RecentNoticeBanner({
  currentUser,
  onViewAllNotices,
  showToast = () => {}
}: RecentNoticeBannerProps): React.JSX.Element | null {
  logFunctionCall('RecentNoticeBanner.Render', { userId: currentUser?.id });

  // 15분 Persistent 캐시로부터 0ms 즉시 동기적 초기화
  const [recentNotices, setRecentNotices] = useState<Notice[]>(() => {
    if (!currentUser) return [];
    return getRecentBannerNoticesSync();
  });
  const [selectedNotice, setSelectedNotice] = useState<Notice | null>(null);

  useEffect(() => {
    let isMounted = true;

    async function loadRecentNotices() {
      if (!currentUser) {
        if (isMounted) {
          setRecentNotices([]);
        }
        return;
      }

      try {
        // 15분 Persistent TTL 및 in-flight 중복제거 캐시 적용된 서비스 호출
        const fetched = await fetchRecentBannerNotices(false);
        if (isMounted) {
          setRecentNotices(fetched);
        }
      } catch (err) {
        console.error('[RECENT_NOTICE_BANNER_FETCH_ERROR]', err);
        if (isMounted && recentNotices.length === 0) {
          setRecentNotices([]);
        }
      }
    }

    loadRecentNotices();

    return () => {
      isMounted = false;
    };
  }, [currentUser]);

  // 로그인하지 않았거나 7일 이내 공지사항이 없으면 배너 숨김
  if (!currentUser || recentNotices.length === 0) {
    return null;
  }

  return (
    <div className="w-full mb-4 animate-fade-in">
      <div className="bg-gradient-to-r from-indigo-900 via-slate-900 to-indigo-950 rounded-2xl p-3 sm:p-4 border border-indigo-700/40 shadow-md text-white">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* 좌측 타이틀 & 뱃지 */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="p-2 bg-indigo-500/20 rounded-xl border border-indigo-400/30 text-indigo-300">
              <Megaphone className="w-4 h-4 animate-bounce text-indigo-300" />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-black tracking-tight text-indigo-200">최근 공지사항</span>
              <span className="text-[10px] font-bold bg-indigo-500/30 text-indigo-200 px-2 py-0.5 rounded-full border border-indigo-400/30">
                최근 7일 ({recentNotices.length}건)
              </span>
            </div>
          </div>

          {/* 중앙 최근 공지목록 스크롤 영역 */}
          <div className="flex-1 min-w-0 overflow-x-auto py-0.5 scrollbar-thin">
            <div className="flex items-center gap-2">
              {recentNotices.map((notice) => {
                const noticeDate = parseNoticeDate(notice.createdAt) || parseNoticeDate(notice.publishAt);
                const dateStr = noticeDate
                  ? `${noticeDate.getFullYear()}.${String(noticeDate.getMonth() + 1).padStart(2, '0')}.${String(noticeDate.getDate()).padStart(2, '0')}`
                  : '';
                const deptName = normalizeDepartmentName(notice.department);
                const hasAttachments = (notice.links && notice.links.length > 0) || (notice as any).attachments?.length > 0;

                return (
                  <button
                    key={notice.id}
                    type="button"
                    onClick={() => setSelectedNotice(notice)}
                    className="flex items-center gap-2 bg-white/10 hover:bg-white/20 active:bg-white/30 text-slate-100 hover:text-white px-3 py-1.5 rounded-xl border border-white/10 transition text-xs font-semibold shrink-0 cursor-pointer text-left max-w-xs sm:max-w-md truncate group"
                    title="클릭하여 공지사항 상세 팝업 열람"
                  >
                    {notice.priority === 'urgent' && (
                      <span className="text-[10px] font-black bg-rose-500 text-white px-1.5 py-0.2 rounded shrink-0">
                        긴급
                      </span>
                    )}
                    {notice.priority === 'important' && (
                      <span className="text-[10px] font-black bg-amber-500 text-slate-950 px-1.5 py-0.2 rounded shrink-0">
                        중요
                      </span>
                    )}

                    <span className="truncate">{notice.title}</span>

                    {deptName && (
                      <span className="text-[10px] text-indigo-200/70 font-medium shrink-0 hidden md:inline">
                        · {deptName}
                      </span>
                    )}

                    {dateStr && (
                      <span className="text-[10px] text-indigo-300/80 font-mono shrink-0">
                        ({dateStr})
                      </span>
                    )}

                    {hasAttachments && (
                      <Paperclip className="w-3 h-3 text-indigo-300 shrink-0" title="첨부파일 있음" />
                    )}

                    <span className="text-[10px] text-indigo-300 group-hover:text-white font-bold underline shrink-0 ml-1">
                      자세히
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 우측 공지사항 게시판 이동 버튼 */}
          {onViewAllNotices && (
            <button
              type="button"
              onClick={onViewAllNotices}
              className="flex items-center gap-1 text-xs font-bold text-indigo-200 hover:text-white bg-indigo-500/20 hover:bg-indigo-500/40 px-3 py-1.5 rounded-xl border border-indigo-400/30 transition shrink-0 cursor-pointer"
            >
              <span>게시판 전체보기</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 중앙 공지 상세 모달 */}
      {selectedNotice && (
        <NoticeDetailModal
          notice={selectedNotice}
          currentUser={currentUser}
          onClose={() => setSelectedNotice(null)}
          showToast={showToast}
        />
      )}
    </div>
  );
}
