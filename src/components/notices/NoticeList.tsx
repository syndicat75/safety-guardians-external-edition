/**
 * @file NoticeList.tsx
 * @description 안전보건 공지사항 및 업무요청 목록을 필터링, 검색, 고정핀과 함께 카드 뷰로 표시하는 컴포넌트입니다.
 */

import React, { useState, useMemo } from 'react';
import {
  Notice,
  NOTICE_CATEGORY_MAP,
  NOTICE_PRIORITY_MAP,
  NOTICE_TYPE_MAP,
  NOTICE_STATUS_MAP
} from '../../types/notice';
import {
  Search,
  Pin,
  Calendar,
  Clock,
  Megaphone,
  ArrowRight,
  User,
  Paperclip,
  CheckCircle2
} from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';
import { CurrentUser } from '../../types';
import { normalizeDepartmentName } from '../../config/organizationConfig';
import { canManageNotices } from '../../utils/noticePermissions';

interface NoticeListProps {
  notices: Notice[];
  currentUser: CurrentUser;
  onSelectNotice: (notice: Notice) => void;
  onNewNotice?: () => void;
}

export default function NoticeList({
  notices,
  currentUser,
  onSelectNotice,
  onNewNotice
}: NoticeListProps): React.JSX.Element {
  logFunctionCall('NoticeList.Render', { totalNotices: notices.length });

  // 공지 상태 탭: 'published' (게시 중) | 'scheduled' (게시 예정) | 'closed' (게시 종료) | 'all' (전체)
  const [statusTab, setStatusTab] = useState<'published' | 'scheduled' | 'closed' | 'all'>('published');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedPriority, setSelectedPriority] = useState<string>('all');

  const now = useMemo(() => new Date(), []);

  const filteredNotices = useMemo(() => {
    return notices.filter(notice => {
      const pubDate = new Date(notice.publishAt);
      const expDate = notice.expireAt ? new Date(notice.expireAt) : null;

      // 1. 상태 탭 필터
      if (statusTab === 'published') {
        const isPublishedStatus = notice.status === 'published' || notice.status === 'draft';
        const isTimePublished = pubDate <= now && (!expDate || expDate >= now);
        if (!isPublishedStatus || !isTimePublished) {
          if (notice.status !== 'published') return false;
        }
      } else if (statusTab === 'scheduled') {
        const isScheduled = notice.status === 'scheduled' || pubDate > now;
        if (!isScheduled) return false;
      } else if (statusTab === 'closed') {
        const isClosed = notice.status === 'closed' || notice.status === 'archived' || (expDate && expDate < now);
        if (!isClosed) return false;
      }

      // 2. 카테고리 필터
      if (selectedCategory !== 'all' && notice.category !== selectedCategory) {
        return false;
      }

      // 3. 중요도 필터
      if (selectedPriority !== 'all' && notice.priority !== selectedPriority) {
        return false;
      }

      // 4. 검색어
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const matchTitle = notice.title.toLowerCase().includes(query);
        const matchContent = notice.content.toLowerCase().includes(query);
        const matchAuthor = notice.authorName.toLowerCase().includes(query);
        const matchDept = normalizeDepartmentName(notice.department).toLowerCase().includes(query) || notice.department.toLowerCase().includes(query);
        if (!matchTitle && !matchContent && !matchAuthor && !matchDept) {
          return false;
        }
      }

      return true;
    });
  }, [notices, statusTab, selectedCategory, selectedPriority, searchQuery, now]);

  // 상단 고정공지와 일반 목록 분리
  const pinnedNotices = useMemo(() => {
    return filteredNotices.filter(n => n.isPinned).sort((a, b) => a.pinnedOrder - b.pinnedOrder);
  }, [filteredNotices]);

  const regularNotices = useMemo(() => {
    return filteredNotices.filter(n => !n.isPinned).sort((a, b) => new Date(b.publishAt).getTime() - new Date(a.publishAt).getTime());
  }, [filteredNotices]);

  return (
    <div className="space-y-5 animate-fade-in">
      {/* 서브 탭 및 검색 바 */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        {/* 상단 게시상태 탭 */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl shrink-0 overflow-x-auto">
            <button
              type="button"
              onClick={() => {
                logFunctionCall('NoticeList.setTab', { tab: 'published' });
                setStatusTab('published');
              }}
              className={`px-3.5 py-1.5 text-xs font-black rounded-lg transition cursor-pointer whitespace-nowrap ${
                statusTab === 'published' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              게시 중
            </button>
            <button
              type="button"
              onClick={() => {
                logFunctionCall('NoticeList.setTab', { tab: 'scheduled' });
                setStatusTab('scheduled');
              }}
              className={`px-3.5 py-1.5 text-xs font-black rounded-lg transition cursor-pointer whitespace-nowrap ${
                statusTab === 'scheduled' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              게시 예정
            </button>
            <button
              type="button"
              onClick={() => {
                logFunctionCall('NoticeList.setTab', { tab: 'closed' });
                setStatusTab('closed');
              }}
              className={`px-3.5 py-1.5 text-xs font-black rounded-lg transition cursor-pointer whitespace-nowrap ${
                statusTab === 'closed' ? 'bg-white text-slate-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              게시 종료
            </button>
            <button
              type="button"
              onClick={() => {
                logFunctionCall('NoticeList.setTab', { tab: 'all' });
                setStatusTab('all');
              }}
              className={`px-3.5 py-1.5 text-xs font-black rounded-lg transition cursor-pointer whitespace-nowrap ${
                statusTab === 'all' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              전체 ({notices.length})
            </button>
          </div>

          {canManageNotices(currentUser) && onNewNotice && (
            <button
              type="button"
              onClick={onNewNotice}
              className="flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md transition cursor-pointer shrink-0"
            >
              <Megaphone className="w-4 h-4" />
              <span>신규 공지 작성</span>
            </button>
          )}
        </div>

        {/* 검색 및 필터 옵션 */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="공지 제목, 본문, 작성자, 부서명으로 검색..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <select
              value={selectedCategory}
              onChange={e => setSelectedCategory(e.target.value)}
              className="p-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            >
              <option value="all">전체 카테고리</option>
              {Object.entries(NOTICE_CATEGORY_MAP).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>

            <select
              value={selectedPriority}
              onChange={e => setSelectedPriority(e.target.value)}
              className="p-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
            >
              <option value="all">전체 중요도</option>
              <option value="normal">일반</option>
              <option value="important">중요</option>
              <option value="urgent">긴급</option>
            </select>
          </div>
        </div>
      </div>

      {/* 상단 고정 공지 목록 */}
      {pinnedNotices.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-black text-amber-900 flex items-center gap-1.5 px-1">
            <Pin className="w-4 h-4 text-amber-600 fill-amber-500" />
            <span>상단 고정 주요 공지사항</span>
          </h4>
          <div className="grid grid-cols-1 gap-2.5">
            {pinnedNotices.map(notice => (
              <NoticeCard
                key={notice.id}
                notice={notice}
                onSelect={() => onSelectNotice(notice)}
                isPinnedView
              />
            ))}
          </div>
        </div>
      )}

      {/* 일반 공지 목록 */}
      <div className="space-y-2">
        {pinnedNotices.length > 0 && (
          <h4 className="text-xs font-black text-slate-700 px-1 pt-2">전체 공지사항 목록</h4>
        )}

        {regularNotices.length === 0 && pinnedNotices.length === 0 ? (
          <div className="bg-white rounded-2xl p-12 text-center border border-slate-200 space-y-3">
            <Megaphone className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-xs font-bold text-slate-500">등록된 공지사항이 없거나 조건에 일치하는 공지가 없습니다.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {regularNotices.map(notice => (
              <NoticeCard
                key={notice.id}
                notice={notice}
                onSelect={() => onSelectNotice(notice)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface NoticeCardProps {
  key?: string | number;
  notice: Notice;
  onSelect: () => void;
  isPinnedView?: boolean;
}

function NoticeCard({ notice, onSelect, isPinnedView }: NoticeCardProps): React.JSX.Element {
  const priorityInfo = NOTICE_PRIORITY_MAP[notice.priority] || NOTICE_PRIORITY_MAP.normal;
  const statusInfo = NOTICE_STATUS_MAP[notice.status] || { label: '게시 중', badgeColor: 'bg-emerald-100 text-emerald-800' };

  const hasAttachmentsOrLinks = (notice.links && notice.links.length > 0) || notice.linkedSelfInspection?.enabled;

  return (
    <div
      onClick={onSelect}
      className={`group relative bg-white rounded-2xl border p-4 sm:p-5 transition-all duration-200 cursor-pointer hover:shadow-md hover:border-indigo-300 ${
        isPinnedView ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-2 flex-1 min-w-0">
          {/* 배지 행 */}
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {notice.isPinned && (
              <span className="flex items-center gap-1 font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md border border-amber-300">
                <Pin className="w-3 h-3 fill-amber-600 text-amber-700" />
                <span>고정공지</span>
              </span>
            )}

            <span className={`px-2 py-0.5 rounded-md font-bold border ${priorityInfo.badgeColor}`}>
              {NOTICE_TYPE_MAP[notice.noticeType]}
            </span>

            <span className="px-2 py-0.5 rounded-md font-bold bg-slate-100 text-slate-700 border border-slate-200">
              {NOTICE_CATEGORY_MAP[notice.category] || notice.category}
            </span>

            <span className={`px-2 py-0.5 rounded-md font-bold ${statusInfo.badgeColor}`}>
              {statusInfo.label}
            </span>

            {hasAttachmentsOrLinks && (
              <span className="flex items-center gap-1 font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200" title="첨부파일/링크 있음">
                <Paperclip className="w-3 h-3 text-slate-500" />
                <span>첨부</span>
              </span>
            )}

            <span className="text-slate-400 font-mono text-[10px]">v{notice.version}</span>
          </div>

          {/* 제목 */}
          <h3 className="text-sm sm:text-base font-black tracking-tight text-slate-900 truncate">
            {notice.title}
          </h3>

          {/* 서문 또는 본문 일부 */}
          {notice.subtitle && (
            <p className="text-xs text-slate-500 line-clamp-1 font-medium">{notice.subtitle}</p>
          )}

          {/* 메타 정보 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 font-medium pt-1">
            <span className="flex items-center gap-1">
              <User className="w-3.5 h-3.5 text-slate-400" />
              <span>{normalizeDepartmentName(notice.department)} · {notice.authorName}</span>
            </span>

            <span className="flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <span>게시일: {new Date(notice.publishAt).toLocaleDateString('ko-KR')}</span>
            </span>

            {notice.expireAt && (
              <span className="flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                <span>게시종료: {new Date(notice.expireAt).toLocaleDateString('ko-KR')}</span>
              </span>
            )}

            {notice.taskDueAt && (
              <span className="flex items-center gap-1 font-bold text-indigo-700">
                <Clock className="w-3.5 h-3.5 text-indigo-600" />
                <span>수행마감: {new Date(notice.taskDueAt).toLocaleDateString('ko-KR')}</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0 border-t sm:border-t-0 pt-2 sm:pt-0">
          <button
            type="button"
            className="flex items-center gap-1 text-xs font-bold text-indigo-600 group-hover:text-indigo-800 bg-indigo-50 group-hover:bg-indigo-100 px-3 py-2 rounded-xl transition"
          >
            <span>상세보기</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
