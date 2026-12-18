/**
 * @file SafetyDailyLogManagement.tsx
 * @description 안전보건관리담당자 업무일지 독립 신규 모듈의 전역 오케스트레이션 코디네이터 뷰 컴포넌트입니다.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { CurrentUser } from '../types';
import SafetyDailyLogList from './SafetyDailyLogList';
import SafetyDailyLogDashboard from './SafetyDailyLogDashboard';
import SafetyDailyLogForm from './SafetyDailyLogForm';
import SafetyDailyLogSettingsComp from './SafetyDailyLogSettingsComp';
import YearSettingsTab from './YearSettingsTab';
import { getLogSettings } from '../utils/safetyDailyLogService';
import { WORKPLACES } from '../data/workplaces';
import { 
  FileText, BarChart3, Settings, Calendar, ShieldAlert, PlusCircle, 
  HelpCircle, Clock, Info, CheckCircle 
} from 'lucide-react';

interface SafetyDailyLogManagementProps {
  currentUser: CurrentUser | null;
}

export default function SafetyDailyLogManagement({ currentUser }: SafetyDailyLogManagementProps) {
  // 1. 세션 파싱 및 기본 상태 선언
  const userRole = useMemo(() => {
    if (!currentUser) return 'viewer';
    if (currentUser.role === 'admin') return 'admin';
    
    // 이메일이나 이름 정보 기반으로 추가 권한 보정
    if (currentUser.role === 'site') {
      // 일반 담당자(writer) 역할
      return 'writer';
    }
    return 'viewer';
  }, [currentUser]);

  // 소속 사업장 매핑
  const siteId = currentUser?.workplaceId || currentUser?.siteId || '';
  const siteName = currentUser?.workplaceName || currentUser?.siteName || '';

  // 2. 관리 활성 서브탭 ('dashboard' | 'list' | 'settings' | 'yearSettings')
  const [activeSubTab, setActiveSubTab] = useState<'dashboard' | 'list' | 'settings' | 'yearSettings'>('dashboard');
  
  // 3. 선택된 일지 (에디터 모드 전이용)
  const [selectedLogKey, setSelectedLogKey] = useState<{ siteId: string; workDate: string; siteName: string } | null>(null);

  // 시스템 오늘 날짜 기정화
  const todayDateStr = useMemo(() => new Date().toISOString().slice(0, 10), []);

  // 4. 안전보건 기준 설정 캐싱 로드
  const [deadlineDays, setDeadlineDays] = useState<number>(7);
  const [excludedDates, setExcludedDates] = useState<string[]>([]);

  useEffect(() => {
    async function loadConfig() {
      try {
        const settings = await getLogSettings();
        setDeadlineDays(settings.pastWritingAllowedDays ?? 7);
        setExcludedDates(settings.excludedDates || []);
      } catch (error) {
        console.warn('Failed to load global writing constraints:', error);
      }
    }
    loadConfig();
  }, [activeSubTab, selectedLogKey]);

  // 5. 신규 오늘 일지 작성 트리거 핸들러
  const handleCreateTodayLog = () => {
    if (userRole !== 'writer' && userRole !== 'admin') {
      alert('업무일지 신규 작성 권한이 없습니다.');
      return;
    }

    if (!siteId && userRole === 'writer') {
      alert('소속 사업장이 지정되어 있지 않아 일지를 개설할 수 없습니다. 관리자에게 프로필 수정을 요청하십시오.');
      return;
    }

    // 어드민인 경우 첫 번째 사업장을 기본 타겟으로 설정
    const targetSiteId = siteId || WORKPLACES[0].id;
    const targetSiteName = siteName || WORKPLACES[0].name;

    setSelectedLogKey({
      siteId: targetSiteId,
      workDate: todayDateStr,
      siteName: targetSiteName
    });
  };

  // 목록에서 일지 선택 시 에디터 열기 처리
  const handleSelectLog = (sId: string, wDate: string) => {
    const sName = WORKPLACES.find(wp => wp.id === sId)?.name || sId;
    setSelectedLogKey({
      siteId: sId,
      workDate: wDate,
      siteName: sName
    });
  };

  // 에디터 폼 저장/제출 성공 후 콜백
  const handleFormSavedOrSubmitted = () => {
    setSelectedLogKey(null);
    setActiveSubTab('list');
  };

  return (
    <div id="safety-daily-log-workspace" className="space-y-6">
      
      {/* A. 전체 타이틀 앤 퀵배너 */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-gradient-to-r from-blue-900 via-indigo-950 to-slate-950 p-6 rounded-3xl text-white shadow-md">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="bg-blue-500/20 text-blue-300 text-xs font-bold px-2.5 py-1 rounded-full border border-blue-500/30">
              신규 법정 독립 모듈
            </span>
            <span className="bg-slate-800 text-slate-300 text-[10px] font-mono px-2 py-0.5 rounded border border-slate-700/50">
              HASH INTEGRITY SAFE
            </span>
          </div>
          <h2 className="text-xl md:text-2xl font-black tracking-tight flex items-center gap-2">
            <FileText className="w-6 h-6 text-blue-400" />
            안전보건관리담당자 업무일지 관리 모듈
          </h2>
          <p className="text-xs text-slate-300 font-medium leading-relaxed max-w-2xl">
            산업안전보건법에 근거하여 사업장 내 안전보건관리담당자의 일일 활동 및 조치내역을 영속 보존합니다.
            기존 현장점검과 달리, 안전수행시간의 연간 목표 관리와 SHA-256 전자증적 검증체계를 원용합니다.
          </p>
        </div>

        {/* 오늘 일지 작성 버튼 (권한 부합 시 우선 노출) */}
        {(userRole === 'writer' || userRole === 'admin') && !selectedLogKey && (
          <button
            onClick={handleCreateTodayLog}
            className="shrink-0 inline-flex items-center justify-center gap-1.5 px-5 py-3 bg-blue-500 hover:bg-blue-600 active:bg-blue-700 text-white rounded-xl text-sm font-bold shadow-lg shadow-blue-500/20 active:scale-95 transition-all select-none"
          >
            <PlusCircle className="w-5 h-5" />
            금일 업무일지 즉시 작성 ({todayDateStr})
          </button>
        )}
      </div>

      {/* B. 상세 서식 에디터 상태 분기 */}
      {selectedLogKey ? (
        <div className="bg-white rounded-3xl border border-gray-100 shadow-xs p-6">
          <SafetyDailyLogForm
            siteId={selectedLogKey.siteId}
            workDate={selectedLogKey.workDate}
            siteName={selectedLogKey.siteName}
            currentUser={{
              uid: currentUser?.id || 'anonymous',
              name: currentUser?.name || '담당자',
              position: currentUser?.role === 'admin' ? '최고관리자' : '안전보건관리담당',
              role: currentUser?.role || 'site',
              workplaceId: siteId || undefined
            }}
            onBack={() => setSelectedLogKey(null)}
            onSaved={handleFormSavedOrSubmitted}
          />
        </div>
      ) : (
        /* C. 대시보드 / 목록 / 설정 탭 통제 레이아웃 */
        <div className="space-y-6">
          
          {/* 가로형 서브 탭 컨트롤러 */}
          <div id="sub-navigation-tabs" className="border-b border-gray-200">
            <div className="flex gap-4">
              {/* 대시보드 */}
              <button
                onClick={() => setActiveSubTab('dashboard')}
                className={`py-3 px-4 text-xs font-bold border-b-2 flex items-center gap-1.5 transition-all focus:outline-none ${
                  activeSubTab === 'dashboard'
                    ? 'border-blue-600 text-blue-600 font-extrabold'
                    : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'
                }`}
              >
                <BarChart3 className="w-4 h-4" />
                업무일지 통합현황판 (대시보드)
              </button>

              {/* 목록 조회 */}
              <button
                onClick={() => setActiveSubTab('list')}
                className={`py-3 px-4 text-xs font-bold border-b-2 flex items-center gap-1.5 transition-all focus:outline-none ${
                  activeSubTab === 'list'
                    ? 'border-blue-600 text-blue-600 font-extrabold'
                    : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'
                }`}
              >
                <FileText className="w-4 h-4" />
                일지 대장 기록부 (목록조회)
              </button>

              {/* 기준설정 (어드민만) */}
              {userRole === 'admin' && (
                <>
                  <button
                    onClick={() => setActiveSubTab('settings')}
                    className={`py-3 px-4 text-xs font-bold border-b-2 flex items-center gap-1.5 transition-all focus:outline-none ${
                      activeSubTab === 'settings'
                        ? 'border-blue-600 text-blue-600 font-extrabold'
                        : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'
                    }`}
                  >
                    <Settings className="w-4 h-4" />
                    일지 기준설정 및 문항통제
                  </button>

                  <button
                    onClick={() => setActiveSubTab('yearSettings')}
                    className={`py-3 px-4 text-xs font-bold border-b-2 flex items-center gap-1.5 transition-all focus:outline-none ${
                      activeSubTab === 'yearSettings'
                        ? 'border-blue-600 text-blue-600 font-extrabold'
                        : 'border-transparent text-gray-500 hover:text-gray-900 hover:border-gray-300'
                    }`}
                  >
                    <Calendar className="w-4 h-4 text-indigo-500" />
                    회계연도 통합 통제실
                  </button>
                </>
              )}
            </div>
          </div>

          {/* 서브 탭 활성 컴포넌트 마운팅 */}
          <div id="active-subtab-container" className="animate-fade-in">
            {activeSubTab === 'dashboard' && (
              <SafetyDailyLogDashboard
                userRole={userRole as any}
                userSiteId={siteId}
                onSelectLog={handleSelectLog}
              />
            )}

            {activeSubTab === 'list' && (
              <SafetyDailyLogList
                userRole={userRole as any}
                userSiteId={siteId}
                onSelectLog={handleSelectLog}
              />
            )}

            {activeSubTab === 'settings' && userRole === 'admin' && (
              <SafetyDailyLogSettingsComp />
            )}

            {activeSubTab === 'yearSettings' && userRole === 'admin' && (
              <YearSettingsTab />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
