/**
 * @file SafetyDailyLogList.tsx
 * @description 업무일지 목록 조회, 필터링, 검색 및 페이지네이션을 지원하는 목록 그리드 컴포넌트입니다.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { SafetyDailyLog } from '../types';
import { getPaginatedLogs } from '../utils/safetyDailyLogService';
import { WORKPLACES } from '../data/workplaces';
import { 
  Search, Calendar, Filter, FileText, ChevronLeft, ChevronRight, 
  RefreshCw, CheckCircle, Clock, AlertTriangle, HelpCircle, Edit3 
} from 'lucide-react';

interface SafetyDailyLogListProps {
  userRole: 'admin' | 'writer' | 'approver' | 'viewer';
  userSiteId?: string;
  onSelectLog: (siteId: string, workDate: string) => void;
  statusFilterDefault?: string;
}

export default function SafetyDailyLogList({ 
  userRole, 
  userSiteId, 
  onSelectLog,
  statusFilterDefault = ''
}: SafetyDailyLogListProps) {
  // 1. 상태 선언
  const [logs, setLogs] = useState<SafetyDailyLog[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [siteId, setSiteId] = useState<string>(userRole === 'admin' || userRole === 'viewer' ? '' : userSiteId || '');
  const [status, setStatus] = useState<string>(statusFilterDefault);
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  
  // 페이지네이션용 커서 목록
  const [lastDocs, setLastDocs] = useState<any[]>([]);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [currentCursor, setCurrentCursor] = useState<any>(null);

  // 2. 목록 로드 함수
  const loadLogs = async (direction: 'init' | 'next' | 'prev' = 'init') => {
    setLoading(true);
    try {
      let cursor = null;
      let targetPage = currentPage;

      if (direction === 'init') {
        cursor = null;
        setLastDocs([]);
        targetPage = 1;
        setCurrentPage(1);
      } else if (direction === 'next') {
        cursor = currentCursor;
        targetPage = currentPage + 1;
        setCurrentPage(targetPage);
      } else if (direction === 'prev') {
        const prevDocs = [...lastDocs];
        prevDocs.pop(); // 현재 페이지 제거
        cursor = prevDocs[prevDocs.length - 1] || null;
        setLastDocs(prevDocs);
        targetPage = Math.max(1, currentPage - 1);
        setCurrentPage(targetPage);
      }

      const filters = {
        siteId: siteId || undefined,
        status: status || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        limitSize: 10,
        lastDoc: cursor
      };

      const result = await getPaginatedLogs(filters);
      setLogs(result.logs);
      setHasMore(result.hasMore);
      
      if (result.lastVisible) {
        setCurrentCursor(result.lastVisible);
        if (direction === 'init') {
          setLastDocs([result.lastVisible]);
        } else if (direction === 'next') {
          setLastDocs([...lastDocs, result.lastVisible]);
        }
      }
    } catch (error) {
      console.error('Failed to load daily logs:', error);
      alert('일지 목록을 불러오는 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  // 초기 로드 및 필터 변경 시 리셋 로드
  useEffect(() => {
    loadLogs('init');
  }, [siteId, status, startDate, endDate, statusFilterDefault]);

  // 3. 상태별 뱃지 스타일 맵
  const getStatusBadge = (logStatus: SafetyDailyLog['status']) => {
    switch (logStatus) {
      case 'draft':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-800 border border-gray-200">
            <Clock className="w-3.5 h-3.5" />
            작성중
          </span>
        );
      case 'submitted':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200">
            <Clock className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
            결재대기
          </span>
        );
      case 'returned':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-rose-50 text-rose-800 border border-rose-200">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
            반려됨
          </span>
        );
      case 'approved':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
            <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
            결재완료
          </span>
        );
      case 'reopened':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-sky-50 text-sky-800 border border-sky-200">
            <Edit3 className="w-3.5 h-3.5 text-sky-500" />
            회수수정
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-50 text-gray-500 border border-gray-200">
            취소됨
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-50 text-gray-500 border border-gray-200">
            <HelpCircle className="w-3.5 h-3.5" />
            미상
          </span>
        );
    }
  };

  // 사업장 이름 반환 매핑
  const getSiteName = (sId: string) => {
    return WORKPLACES.find(wp => wp.id === sId)?.name || sId;
  };

  // CSV 데이터 다운로드 핸들러
  const handleExcelDownload = () => {
    if (logs.length === 0) {
      alert('다운로드할 일지 데이터가 존재하지 않습니다.');
      return;
    }

    const headers = [
      '일자', '요일', '사업장명', '상태', '작성자', '안전보건총괄책임자',
      '상시근로자수', '도급근로자수', 'MT운송사업자 수', '총 근로자수',
      '안전보건 업무 수행시간', '연간 누적 시간', '주요업무사항', '안전지시사항', '최종수정시간'
    ];
    const rows = logs.map(l => {
      const regular = l.regularWorkerCount ?? l.employeeCount ?? 0;
      const contract = l.contractWorkerCount ?? l.contractorCount ?? 0;
      const mt = l.mtTransportOperatorCount ?? 0;
      const total = l.totalWorkerCount ?? (regular + contract + mt);

      return [
        l.workDate,
        l.dayOfWeek,
        l.siteName,
        l.status === 'draft' ? '작성중' : l.status === 'submitted' ? '결재대기' : l.status === 'returned' ? '반려됨' : l.status === 'approved' ? '결재완료' : '기타',
        `${l.writerName} (${l.writerPosition || '담당'})`,
        `${l.approverName} (${l.approverPosition || '책임자'})`,
        regular,
        contract,
        mt,
        total,
        l.dailySafetyWorkHours,
        `${l.annualCumulativeSafetyWorkHours}H / ${l.annualTargetSafetyWorkHours}H`,
        l.mainWorkContents.replace(/\n/g, ' '),
        l.safetyInstructions.replace(/\n/g, ' '),
        l.updatedAt
      ];
    });

    const csvContent = "\uFEFF" + [headers.join(','), ...rows.map(e => e.map(val => `"${String(val).replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `안전보건관리업무일지_목록_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div id="safety-log-list-container" className="space-y-4">
      {/* 필터 세션 영역 */}
      <div id="safety-log-filters" className="p-4 bg-white rounded-xl shadow-xs border border-gray-100 flex flex-wrap gap-4 items-end">
        {/* 사업장 필터 (어드민 / 뷰어 전용) */}
        {(userRole === 'admin' || userRole === 'viewer') && (
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-medium text-gray-500 mb-1">사업장(공장) 선택</label>
            <div className="relative">
              <select
                value={siteId}
                onChange={(e) => setSiteId(e.target.value)}
                className="w-full pl-3 pr-10 py-2 border border-gray-200 rounded-lg bg-gray-50 hover:bg-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm appearance-none transition-colors"
              >
                <option value="">전체 사업장</option>
                {WORKPLACES.map(wp => (
                  <option key={wp.id} value={wp.id}>{wp.name}</option>
                ))}
              </select>
              <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-gray-400">
                <ChevronRight className="w-4 h-4 rotate-90" />
              </div>
            </div>
          </div>
        )}

        {/* 진행상황 상태 필터 */}
        <div className="w-[150px]">
          <label className="block text-xs font-medium text-gray-500 mb-1">결재 진행상태</label>
          <div className="relative">
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full pl-3 pr-10 py-2 border border-gray-200 rounded-lg bg-gray-50 hover:bg-gray-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm appearance-none transition-colors"
            >
              <option value="">전체 상태</option>
              <option value="draft">작성중 (임시저장)</option>
              <option value="submitted">결재대기 (제출)</option>
              <option value="returned">반려됨</option>
              <option value="approved">결재완료 (승인)</option>
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-gray-400">
              <ChevronRight className="w-4 h-4 rotate-90" />
            </div>
          </div>
        </div>

        {/* 시작일 필터 */}
        <div className="w-[150px]">
          <label className="block text-xs font-medium text-gray-500 mb-1">검색 시작일자</label>
          <div className="relative">
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full pl-3 pr-3 py-1.5 border border-gray-200 rounded-lg bg-gray-50 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
          </div>
        </div>

        {/* 종료일 필터 */}
        <div className="w-[150px]">
          <label className="block text-xs font-medium text-gray-500 mb-1">검색 종료일자</label>
          <div className="relative">
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full pl-3 pr-3 py-1.5 border border-gray-200 rounded-lg bg-gray-50 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
          </div>
        </div>

        {/* 새로고침 및 엑셀 다운로드 */}
        <div className="flex gap-2">
          <button
            onClick={() => loadLogs('init')}
            disabled={loading}
            className="p-2 border border-gray-200 rounded-lg hover:bg-gray-50 text-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500 active:scale-95 transition-all disabled:opacity-50"
            title="새로고침"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          
          <button
            onClick={handleExcelDownload}
            disabled={loading || logs.length === 0}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 active:scale-95 transition-all disabled:opacity-50 flex items-center gap-1.5"
          >
            <FileText className="w-4 h-4" />
            목록 저장 (CSV)
          </button>
        </div>
      </div>

      {/* 테이블 그리드 영역 */}
      <div id="safety-log-grid" className="bg-white rounded-xl shadow-xs border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100 text-xs font-semibold text-gray-500 tracking-wider">
                <th className="py-3.5 px-4 w-[120px]">작성일자</th>
                <th className="py-3.5 px-4 w-[60px]">요일</th>
                <th className="py-3.5 px-4">소속 사업장</th>
                <th className="py-3.5 px-4 w-[110px]">작성자</th>
                <th className="py-3.5 px-4 w-[110px]">총괄책임자</th>
                <th className="py-3.5 px-4 text-center w-[100px]">안전수행시간</th>
                <th className="py-3.5 px-4 text-center w-[90px]">미흡(조치)</th>
                <th className="py-3.5 px-4 w-[100px]">상태</th>
                <th className="py-3.5 px-4 text-right w-[110px]">액션</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 text-sm text-gray-700">
              {loading && logs.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-gray-400">
                    <div className="flex flex-col items-center gap-2">
                      <RefreshCw className="w-6 h-6 animate-spin text-blue-500" />
                      데이터를 불러오는 중입니다...
                    </div>
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-gray-400">
                    <div className="flex flex-col items-center gap-2">
                      <FileText className="w-8 h-8 text-gray-300" />
                      조건에 일치하는 안전보건 업무일지가 존재하지 않습니다.
                    </div>
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const deficientCount = log.safetyCheckItems?.filter(i => i.status === 'deficient').length || 0;
                  
                  return (
                    <tr 
                      key={log.id} 
                      className="hover:bg-gray-50/50 transition-colors cursor-pointer group"
                      onClick={() => onSelectLog(log.siteId, log.workDate)}
                    >
                      <td className="py-3.5 px-4 font-mono font-medium text-gray-900 flex items-center gap-1.5">
                        <Calendar className="w-4 h-4 text-gray-400" />
                        {log.workDate}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`text-xs px-1.5 py-0.5 rounded-sm font-semibold ${
                          log.dayOfWeek === '토' ? 'text-blue-600 bg-blue-50' : 
                          log.dayOfWeek === '일' ? 'text-rose-600 bg-rose-50' : 'text-gray-500'
                        }`}>
                          {log.dayOfWeek}요일
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-medium text-gray-900">
                        {log.siteName}
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        <div className="font-semibold text-gray-900">{log.writerName || '-'}</div>
                        <div className="text-gray-400">{log.writerPosition || '담당'}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        <div className="font-semibold text-gray-900">{log.approverName || '-'}</div>
                        <div className="text-gray-400">{log.approverPosition || '총괄책임자'}</div>
                      </td>
                      <td className="py-3.5 px-4 text-center font-mono font-medium">
                        {log.dailySafetyWorkHours}시간
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        {deficientCount > 0 ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-100">
                            <AlertTriangle className="w-3 h-3" />
                            {deficientCount}건
                          </span>
                        ) : (
                          <span className="text-xs text-gray-400 font-medium">양호</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {getStatusBadge(log.status)}
                      </td>
                      <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => onSelectLog(log.siteId, log.workDate)}
                          className="px-3 py-1.5 bg-gray-50 hover:bg-blue-50 text-gray-600 hover:text-blue-600 rounded-lg text-xs font-semibold border border-gray-200 hover:border-blue-200 focus:outline-none transition-colors active:scale-95"
                        >
                          {userRole === 'approver' && log.status === 'submitted' ? '결재검토' : 
                           userRole === 'writer' && (log.status === 'draft' || log.status === 'returned') ? '수정하기' : '상세조회'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 페이지네이션 조작 컨트롤러 */}
        {logs.length > 0 && (
          <div id="safety-log-pagination" className="py-3.5 px-4 border-t border-gray-100 flex items-center justify-between bg-gray-50/50">
            <span className="text-xs text-gray-500 font-medium">
              현재 <strong className="text-gray-900 font-semibold">{currentPage}</strong> 페이지
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => loadLogs('prev')}
                disabled={currentPage === 1 || loading}
                className="p-1.5 border border-gray-200 rounded-lg hover:bg-white text-gray-600 hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:hover:bg-transparent transition-all flex items-center gap-1 text-xs font-semibold"
              >
                <ChevronLeft className="w-4 h-4" />
                이전
              </button>
              <button
                onClick={() => loadLogs('next')}
                disabled={!hasMore || loading}
                className="p-1.5 border border-gray-200 rounded-lg hover:bg-white text-gray-600 hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:hover:bg-transparent transition-all flex items-center gap-1 text-xs font-semibold"
              >
                다음
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
