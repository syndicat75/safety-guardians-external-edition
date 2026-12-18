/**
 * @file YearSettingsTab.tsx
 * @description 시스템의 회계연도 기준 정보(기준연도, 활성화 여부, 입력 허용 기간, 마감 여부)를 설정하는 관리자 전용 통제실 컴포넌트입니다.
 *              안전보건목표 및 업무일지 작성의 기간 검증과 작성 가능 여부를 원격 데이터베이스와 실시간 바인딩 통제합니다.
 */

import React, { useState, useEffect } from 'react';
import { db } from '../utils/firebase';
import { 
  SystemYearSetting, 
  getSystemYearSettings, 
  saveSystemYearSetting, 
  getCurrentYear 
} from '../utils/yearUtils';
import { logFunctionCall, logEvent } from '../utils/logger';
import { 
  Calendar, Save, Plus, ShieldCheck, Lock, Unlock, 
  AlertTriangle, RefreshCw, CheckCircle, Info, Star
} from 'lucide-react';

/**
 * 회계연도 통합 통제실 컴포넌트입니다.
 * 
 * @returns {React.JSX.Element} 연도별 기준 정보 설정 UI 컴포넌트
 */
export default function YearSettingsTab(): React.JSX.Element {
  logFunctionCall('YearSettingsTab.Render');

  const [settingsList, setSettingsList] = useState<SystemYearSetting[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // 현재 시스템 KST 연도
  const currentKstYear = getCurrentYear();

  /**
   * Firestore로부터 최신 연도 설정 목록을 로드하고 정렬 처리합니다.
   * 
   * @returns {Promise<void>} 로드 비동기 처리 약속
   */
  const loadYearSettings = async (): Promise<void> => {
    logFunctionCall('YearSettingsTab.loadYearSettings');
    setLoading(true);
    setError(null);
    try {
      const list = await getSystemYearSettings(db);
      setSettingsList(list);
      logEvent('YEAR_SETTINGS_LOAD_SUCCESS', `Loaded ${list.length} year settings`);
    } catch (err: any) {
      console.error('Failed to load year settings:', err);
      setError('회계연도 기준 설정을 불러오지 못했습니다. 네트워크 상황을 확인해 주세요.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadYearSettings();
  }, []);

  /**
   * 특정 연도의 설정 값을 로컬 상태에서 임시 업데이트합니다.
   * 
   * @param {number} year 업데이트 대상 회계연도
   * @param {Partial<SystemYearSetting>} updatedFields 부분 변경할 설정 항목들
   * @returns {void}
   */
  const handleLocalFieldChange = (year: number, updatedFields: Partial<SystemYearSetting>): void => {
    logFunctionCall('YearSettingsTab.handleLocalFieldChange', { year, updatedFields });
    setSettingsList(prev => prev.map(item => {
      if (item.year === year) {
        return { ...item, ...updatedFields };
      }
      return item;
    }));
  };

  /**
   * 개별 연도의 변경 사항을 Firestore 데이터베이스에 최종 저장 및 영속화합니다.
   * 
   * @param {SystemYearSetting} setting 영속 저장할 연도 설정 전체 객체
   * @returns {Promise<void>} 저장 비동기 처리 약속
   */
  const handleSaveIndividualSetting = async (setting: SystemYearSetting): Promise<void> => {
    logFunctionCall('YearSettingsTab.handleSaveIndividualSetting', { year: setting.year });
    setSaving(true);
    try {
      await saveSystemYearSetting(db, setting);
      alert(`${setting.year}년도 설정 정보가 정상적으로 영속 저장되었습니다.`);
      logEvent('YEAR_SETTING_SAVE_SUCCESS', `Saved year ${setting.year}`);
      await loadYearSettings(); // 리로드하여 타 연도 Default 배제 상태 동기화
    } catch (err: any) {
      alert(`설정 저장 중 오류가 발생했습니다: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  /**
   * 다음 연도의 기본 서식 틀을 계산하여 데이터베이스에 신규 생성 및 적치합니다. (다음 연도 준비)
   * 현재 등록된 최대 연도 + 1을 대상 연도로 지정하며, 중복 등록을 원천 차단합니다.
   * 
   * @returns {Promise<void>} 준비 비동기 처리 약속
   */
  const handlePrepareNextYear = async (): Promise<void> => {
    logFunctionCall('YearSettingsTab.handlePrepareNextYear');
    
    // 현재 등록된 설정 목록 중 가장 큰 연도 찾기
    const maxYearInConfig = settingsList.length > 0 
      ? Math.max(...settingsList.map(s => s.year)) 
      : currentKstYear;

    const nextYearNum = maxYearInConfig + 1;

    // 중복 검사
    if (settingsList.some(s => s.year === nextYearNum)) {
      alert(`이미 ${nextYearNum}년도 설정이 존재합니다.`);
      return;
    }

    if (!confirm(`${nextYearNum}년도 회계정보 기틀을 개설하고 다음 연도 준비 단계로 이관하시겠습니까?`)) {
      return;
    }

    setSaving(true);
    try {
      const newSetting: SystemYearSetting = {
        year: nextYearNum,
        safetyGoalEnabled: false, // 처음에는 미활성화
        dailyLogEnabled: false,
        safetyGoalClosed: false,
        dailyLogClosed: false,
        goalInputStartDate: `${nextYearNum - 1}-10-01`,
        goalInputEndDate: `${nextYearNum}-01-31`,
        dailyLogStartDate: `${nextYearNum}-01-01`,
        dailyLogEndDate: `${nextYearNum}-12-31`,
        isDefault: false,
        createdAt: new Date().toISOString(),
        createdByUid: 'admin',
        updatedAt: new Date().toISOString(),
        updatedByUid: 'admin'
      };

      await saveSystemYearSetting(db, newSetting);
      alert(`${nextYearNum}년도 회계연도 기준 틀이 성공적으로 개설되었습니다.\n사업장 작성을 허용하려면 아래 '목표/일지 작성 가능' 체크 및 저장을 완료해 주십시오.`);
      logEvent('YEAR_SETTING_PREPARE_SUCCESS', `Prepared next year ${nextYearNum}`);
      await loadYearSettings();
    } catch (err: any) {
      alert(`다음 연도 준비 중 오류가 발생했습니다: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  /**
   * 특정 연도를 전역 기본 연도(Default Year)로 즉시 임명 및 지정합니다.
   * 지정 완료 시 다른 모든 연도의 기본 선택 상태가 자동으로 해제됩니다.
   * 
   * @param {number} targetYear 기본값으로 임명할 회계 연도
   * @returns {Promise<void>} 지정 비동기 처리 약속
   */
  const handleAssignDefaultYear = async (targetYear: number): Promise<void> => {
    logFunctionCall('YearSettingsTab.handleAssignDefaultYear', { targetYear });
    const targetItem = settingsList.find(s => s.year === targetYear);
    if (!targetItem) return;

    if (!confirm(`${targetYear}년도를 전사 시스템 기본 활성 연도로 지정하시겠습니까?\n모든 사업장 접속 시 본 연도가 기본 활성화됩니다.`)) {
      return;
    }

    setSaving(true);
    try {
      const updatedItem = {
        ...targetItem,
        isDefault: true
      };
      await saveSystemYearSetting(db, updatedItem);
      alert(`${targetYear}년도가 기본 연도로 성공적으로 지정되었습니다.`);
      logEvent('YEAR_SETTING_ASSIGN_DEFAULT', `Assigned year ${targetYear} as default`);
      await loadYearSettings();
    } catch (err: any) {
      alert(`기본 연도 지정 중 오류가 발생했습니다: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  /**
   * 특정 연도의 작성 제한 상태(목표 수립, 업무일지)를 원버튼으로 즉시 활성화(작성 개시)합니다.
   * 
   * @param {number} targetYear 대상 연도
   * @returns {Promise<void>} 활성화 비동기 처리 약속
   */
  const handleActivateYear = async (targetYear: number): Promise<void> => {
    logFunctionCall('YearSettingsTab.handleActivateYear', { targetYear });
    const targetItem = settingsList.find(s => s.year === targetYear);
    if (!targetItem) return;

    if (!confirm(`${targetYear}년도 전사 안전보건목표 및 업무일지 수립 기능을 '즉시 활성화(ACTIVE)' 하시겠습니까?`)) {
      return;
    }

    setSaving(true);
    try {
      const updatedItem = {
        ...targetItem,
        safetyGoalEnabled: true,
        dailyLogEnabled: true,
        safetyGoalClosed: false,
        dailyLogClosed: false
      };
      await saveSystemYearSetting(db, updatedItem);
      alert(`${targetYear}년도 안전보건 행정 기능이 활성화되었습니다.`);
      logEvent('YEAR_SETTING_ACTIVATE_SUCCESS', `Activated year ${targetYear}`);
      await loadYearSettings();
    } catch (err: any) {
      alert(`연도 활성화 중 오류 발생: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  /**
   * 특정 연도를 전사 일제 마감 처리합니다. 마감 처리 시 사업장 수정이 전면 금지됩니다.
   * 
   * @param {number} targetYear 대상 연도
   * @returns {Promise<void>} 마감 비동기 처리 약속
   */
  const handleCloseYearAll = async (targetYear: number): Promise<void> => {
    logFunctionCall('YearSettingsTab.handleCloseYearAll', { targetYear });
    const targetItem = settingsList.find(s => s.year === targetYear);
    if (!targetItem) return;

    if (!confirm(`주의: ${targetYear}년도 실적 현황을 전사 '일괄 마감(CLOSED)' 처리하시겠습니까?\n마감 이후에는 모든 사업장의 안전보건목표 및 업무일지 쓰기 및 수정 권한이 완전히 봉인됩니다.`)) {
      return;
    }

    setSaving(true);
    try {
      const updatedItem = {
        ...targetItem,
        safetyGoalClosed: true,
        dailyLogClosed: true
      };
      await saveSystemYearSetting(db, updatedItem);
      alert(`${targetYear}년도 행정 실적이 성공적으로 봉인 마감되었습니다.`);
      logEvent('YEAR_SETTING_CLOSE_SUCCESS', `Closed year ${targetYear}`);
      await loadYearSettings();
    } catch (err: any) {
      alert(`연도 마감 중 오류 발생: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  /**
   * 특정 연도의 일제 마감 상태를 안전하게 해제(Re-open)합니다.
   * 
   * @param {number} targetYear 대상 연도
   * @returns {Promise<void>} 해제 비동기 처리 약속
   */
  const handleReopenYearAll = async (targetYear: number): Promise<void> => {
    logFunctionCall('YearSettingsTab.handleReopenYearAll', { targetYear });
    const targetItem = settingsList.find(s => s.year === targetYear);
    if (!targetItem) return;

    if (!confirm(`${targetYear}년도 전사 마감을 전격 해제(RE-OPEN)하여 사업장 실적 소급 기재를 다시 허용하시겠습니까?`)) {
      return;
    }

    setSaving(true);
    try {
      const updatedItem = {
        ...targetItem,
        safetyGoalClosed: false,
        dailyLogClosed: false
      };
      await saveSystemYearSetting(db, updatedItem);
      alert(`${targetYear}년도 봉인이 안전하게 해제되었습니다.`);
      logEvent('YEAR_SETTING_REOPEN_SUCCESS', `Reopened year ${targetYear}`);
      await loadYearSettings();
    } catch (err: any) {
      alert(`연도 마감 해제 중 오류 발생: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="py-24 flex flex-col items-center justify-center space-y-3" id="year-settings-loading">
        <RefreshCw className="w-10 h-10 text-indigo-500 animate-spin" />
        <p className="text-xs text-slate-400 font-bold">회계연도 기준 통제 정보를 Firestore 클라우드에서 영속 동기화 중입니다...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-12" id="year-settings-workspace">
      
      {/* 1. 헤더 컨트롤 배너 */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-6 shadow-3xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-black bg-slate-900 text-white font-mono">
              SYSTEM CONSTRAINTS
            </span>
            <span className="text-xs font-black text-indigo-600">본사 안전환경팀 전용 통제 패널</span>
          </div>
          <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
            <Calendar className="w-5 h-5 text-indigo-500" />
            전사 회계연도 통합 통제실 (Year Management)
          </h2>
          <p className="text-xs text-slate-400 font-medium">
            연도별 계획 수립 허용 여부, 소급 일수 및 시작/종료 한계를 실시간 설정합니다. 신규 연도 개설(2029년+)과 전사 마감은 본 통제실에서 원클릭으로 주도할 수 있습니다.
          </p>
        </div>

        <button
          onClick={handlePrepareNextYear}
          disabled={saving}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm hover:shadow-md transition cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          다음 회계연도 준비하기 (+1년 개설)
        </button>
      </div>

      {/* 에러 피드백 */}
      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-100 text-rose-800 text-xs flex items-center gap-2 font-bold animate-pulse">
          <AlertTriangle className="w-5 h-5 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* 2. 연도별 설정 그리드 카드 */}
      <div className="grid grid-cols-1 gap-6" id="year-settings-list">
        {settingsList.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-3xl p-12 text-center text-slate-400 text-xs font-bold">
            등록된 회계연도 설정이 없습니다. '다음 회계연도 준비하기' 버튼을 눌러 연도 기준정보를 신규 개설해 주십시오.
          </div>
        ) : (
          settingsList.map((item) => {
            const isCurrent = item.year === currentKstYear;
            const isFuture = item.year > currentKstYear;

            return (
              <div 
                key={item.year} 
                className={`bg-white border rounded-3xl p-6 shadow-3xs transition-all relative overflow-hidden ${
                  item.isDefault 
                    ? 'border-indigo-500 ring-2 ring-indigo-50/80 bg-indigo-50/5' 
                    : 'border-slate-200/80 hover:border-slate-300'
                }`}
              >
                {/* 현재 연도 장식 배지 */}
                {isCurrent && (
                  <div className="absolute right-0 top-0 bg-sky-500 text-white px-3 py-1 rounded-bl-xl text-[9px] font-black tracking-wider">
                    KST CURRENT YEAR
                  </div>
                )}
                {isFuture && (
                  <div className="absolute right-0 top-0 bg-amber-500 text-white px-3 py-1 rounded-bl-xl text-[9px] font-black tracking-wider">
                    PREPARING FUTURE
                  </div>
                )}

                <div className="flex flex-col lg:flex-row gap-6 justify-between">
                  
                  {/* 연도 핵심 메타 */}
                  <div className="space-y-4 lg:w-1/4">
                    <div className="flex items-center gap-2.5">
                      <span className="text-3xl font-black text-slate-900 font-mono tracking-tight">{item.year}</span>
                      <span className="text-sm font-bold text-slate-500">회계연도</span>
                      
                      {item.isDefault && (
                        <span className="bg-indigo-600 text-white p-1 rounded-md" title="시스템 기본 연도">
                          <Star className="w-3.5 h-3.5 fill-white" />
                        </span>
                      )}
                    </div>

                    {/* 상태 라벨 모음 */}
                    <div className="space-y-1.5 text-xs font-bold">
                      <div className="flex items-center justify-between p-2 bg-slate-50 rounded-xl">
                        <span className="text-slate-400">목표 수립 상태:</span>
                        {item.safetyGoalClosed ? (
                          <span className="text-rose-600 flex items-center gap-1">
                            <Lock className="w-3.5 h-3.5" /> 전사마감
                          </span>
                        ) : item.safetyGoalEnabled ? (
                          <span className="text-indigo-600 flex items-center gap-1">
                            <Unlock className="w-3.5 h-3.5" /> 작성가능
                          </span>
                        ) : (
                          <span className="text-slate-400 flex items-center gap-1">
                            비활성화
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between p-2 bg-slate-50 rounded-xl">
                        <span className="text-slate-400">업무일지 상태:</span>
                        {item.dailyLogClosed ? (
                          <span className="text-rose-600 flex items-center gap-1">
                            <Lock className="w-3.5 h-3.5" /> 전사마감
                          </span>
                        ) : item.dailyLogEnabled ? (
                          <span className="text-indigo-600 flex items-center gap-1">
                            <Unlock className="w-3.5 h-3.5" /> 작성가능
                          </span>
                        ) : (
                          <span className="text-slate-400 flex items-center gap-1">
                            비활성화
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 전용 상시 단축키 모음 */}
                    <div className="flex flex-wrap gap-1 pt-1">
                      {!item.safetyGoalEnabled && !item.dailyLogEnabled && (
                        <button
                          onClick={() => handleActivateYear(item.year)}
                          disabled={saving}
                          className="px-2.5 py-1 text-[10px] font-black bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg border border-indigo-100 cursor-pointer"
                        >
                          연도 활성화 (OPEN)
                        </button>
                      )}

                      {!item.isDefault && (
                        <button
                          onClick={() => handleAssignDefaultYear(item.year)}
                          disabled={saving}
                          className="px-2.5 py-1 text-[10px] font-black bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg border border-slate-200 cursor-pointer"
                        >
                          기본연도로 지정
                        </button>
                      )}

                      {(item.safetyGoalClosed || item.dailyLogClosed) ? (
                        <button
                          onClick={() => handleReopenYearAll(item.year)}
                          disabled={saving}
                          className="px-2.5 py-1 text-[10px] font-black bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg border border-emerald-100 cursor-pointer"
                        >
                          전체 마감 해제
                        </button>
                      ) : (
                        item.safetyGoalEnabled && (
                          <button
                            onClick={() => handleCloseYearAll(item.year)}
                            disabled={saving}
                            className="px-2.5 py-1 text-[10px] font-black bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg border border-rose-100 cursor-pointer"
                          >
                            전체 마감하기 (CLOSE)
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {/* 세부 파라미터 제어 영역 */}
                  <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-semibold">
                    {/* A. 안전보건목표 기간 및 활성 */}
                    <div className="bg-slate-50/50 p-4 border border-slate-100 rounded-2xl space-y-3.5">
                      <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                        <span className="font-black text-slate-700 text-xs">안전보건목표 계획 수립 통제</span>
                        <label className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={item.safetyGoalEnabled}
                            onChange={(e) => handleLocalFieldChange(item.year, { safetyGoalEnabled: e.target.checked })}
                            className="rounded-sm border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                          />
                          <span className="text-[11px] font-bold text-indigo-600">사업장 작성허용</span>
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-400 mb-1">목표수립 시작일</label>
                          <input
                            type="date"
                            value={item.goalInputStartDate}
                            onChange={(e) => handleLocalFieldChange(item.year, { goalInputStartDate: e.target.value })}
                            className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-700 font-medium focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-400 mb-1">목표수립 종료일</label>
                          <input
                            type="date"
                            value={item.goalInputEndDate}
                            onChange={(e) => handleLocalFieldChange(item.year, { goalInputEndDate: e.target.value })}
                            className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-700 font-medium focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={item.safetyGoalClosed}
                          onChange={(e) => handleLocalFieldChange(item.year, { safetyGoalClosed: e.target.checked })}
                          className="rounded-sm border-slate-300 text-rose-600 focus:ring-rose-500 w-3.5 h-3.5 cursor-pointer"
                        />
                        <span className="text-[11px] font-bold text-rose-600">계획 수립 최종 마감 (Closed)</span>
                      </div>
                    </div>

                    {/* B. 업무일지 기간 및 활성 */}
                    <div className="bg-slate-50/50 p-4 border border-slate-100 rounded-2xl space-y-3.5">
                      <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                        <span className="font-black text-slate-700 text-xs">안전보건관리담당 업무일지 통제</span>
                        <label className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={item.dailyLogEnabled}
                            onChange={(e) => handleLocalFieldChange(item.year, { dailyLogEnabled: e.target.checked })}
                            className="rounded-sm border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                          />
                          <span className="text-[11px] font-bold text-indigo-600">사업장 기재허용</span>
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-400 mb-1">일지작성 가동일 (시작)</label>
                          <input
                            type="date"
                            value={item.dailyLogStartDate}
                            onChange={(e) => handleLocalFieldChange(item.year, { dailyLogStartDate: e.target.value })}
                            className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-700 font-medium focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-400 mb-1">일지작성 기한 (종료)</label>
                          <input
                            type="date"
                            value={item.dailyLogEndDate}
                            onChange={(e) => handleLocalFieldChange(item.year, { dailyLogEndDate: e.target.value })}
                            className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-700 font-medium focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={item.dailyLogClosed}
                          onChange={(e) => handleLocalFieldChange(item.year, { dailyLogClosed: e.target.checked })}
                          className="rounded-sm border-slate-300 text-rose-600 focus:ring-rose-500 w-3.5 h-3.5 cursor-pointer"
                        />
                        <span className="text-[11px] font-bold text-rose-600">회계 연도 일지 최종 봉쇄 (Closed)</span>
                      </div>
                    </div>

                  </div>

                  {/* 세이브 단일 액션 */}
                  <div className="lg:w-[80px] flex items-center justify-center border-t lg:border-t-0 lg:border-l border-slate-100 pt-4 lg:pt-0 lg:pl-4 shrink-0">
                    <button
                      onClick={() => handleSaveIndividualSetting(item)}
                      disabled={saving}
                      className="w-full lg:w-auto px-4 py-3 bg-slate-900 hover:bg-slate-800 text-white rounded-2xl text-xs font-black flex flex-col items-center justify-center gap-1 cursor-pointer select-none transition"
                    >
                      <Save className="w-4 h-4 text-indigo-400" />
                      영속저장
                    </button>
                  </div>

                </div>

              </div>
            );
          })
        )}
      </div>

    </div>
  );
}
