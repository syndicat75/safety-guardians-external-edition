/**
 * @file SafetyDailyLogSettingsComp.tsx
 * @description 업무일지 시스템 기준 설정(목표시간, 기한제한, 점검 기본 문항 등)을 제어하는 관리자 전용 컴포넌트입니다.
 */

import React, { useState, useEffect } from 'react';
import { SafetyDailyLogSettings } from '../types';
import { getLogSettings, saveLogSettings } from '../utils/safetyDailyLogService';
import { WORKPLACES } from '../data/workplaces';
import { 
  Settings, Save, Plus, Trash2, Calendar, AlertTriangle, 
  HelpCircle, Check, Info, Lock, ChevronDown, Clock, ShieldAlert 
} from 'lucide-react';
import { runDailyLogWorkerCountMigrationV2, MigrationResult } from '../utils/dailyLogMigrationV2';

export default function SafetyDailyLogSettingsComp() {
  // 1. 상태 선언
  const [settings, setSettings] = useState<SafetyDailyLogSettings | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  
  // 기본 문항 임시 추가 폼
  const [newItemText, setNewItemText] = useState<string>('');

  // 휴무일 임시 추가용 날짜
  const [newExcludedDate, setNewExcludedDate] = useState<string>('');

  // 마이그레이션 상태
  const [migrating, setMigrating] = useState<boolean>(false);
  const [migResult, setMigResult] = useState<MigrationResult | null>(null);

  const handleRunMigration = async () => {
    if (!confirm('업무일지 인원 스키마 V2 일괄 마이그레이션을 기동하시겠습니까?\n이 작업은 기존 모든 승인/반려/임시저장 상태 일지의 레거시 인원값을 변환하여 보존 및 동기화합니다.')) {
      return;
    }
    setMigrating(true);
    setMigResult(null);
    try {
      const res = await runDailyLogWorkerCountMigrationV2();
      setMigResult(res);
      if (res.success) {
        alert(res.message);
      } else {
        alert('마이그레이션 도중 실패가 감지되었습니다. 상세 메시지를 확인하십시오.');
      }
    } catch (err: any) {
      console.error(err);
      setMigResult({
        success: false,
        totalCount: 0,
        migratedCount: 0,
        message: err?.message || String(err)
      });
      alert('마이그레이션 중 예외가 발생했습니다.');
    } finally {
      setMigrating(false);
    }
  };

  // 2. 초기 로드
  useEffect(() => {
    async function load() {
      try {
        const loaded = await getLogSettings();
        setSettings(loaded);
      } catch (error) {
        console.error('Failed to load settings:', error);
        alert('설정을 로드하는 중 오류가 발생했습니다.');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  // 3. 설정 변경 처리기
  const handleInputChange = (field: keyof SafetyDailyLogSettings, value: any) => {
    if (!settings) return;
    setSettings({
      ...settings,
      [field]: value
    });
  };

  // 사업장별 목표시간 수정 처리기
  const handleSiteTargetChange = (siteId: string, hours: number) => {
    if (!settings) return;
    const currentSiteTarget = { ...(settings.siteTargetHours || {}) };
    if (hours <= 0) {
      delete currentSiteTarget[siteId];
    } else {
      currentSiteTarget[siteId] = hours;
    }
    setSettings({
      ...settings,
      siteTargetHours: currentSiteTarget
    });
  };

  // 기본 점검항목 문항 추가
  const handleAddCheckItem = () => {
    if (!settings) return;
    if (!newItemText.trim()) {
      alert('추가할 점검 문항 텍스트를 기입해 주십시오.');
      return;
    }

    const nextOrder = settings.defaultCheckItems.length + 1;
    const nextItemId = `check_custom_${Date.now()}`;
    const updatedItems = [
      ...settings.defaultCheckItems,
      { itemId: nextItemId, order: nextOrder, itemText: newItemText.trim() }
    ];

    setSettings({
      ...settings,
      defaultCheckItems: updatedItems
    });
    setNewItemText('');
  };

  // 기본 점검항목 문항 삭제
  const handleRemoveCheckItem = (itemId: string) => {
    if (!settings) return;
    if (settings.defaultCheckItems.length <= 10) {
      alert('기본 안전점검 문항은 법정 안전관리를 위해 최소 10개 이상 유지되어야 합니다.');
      return;
    }

    const filtered = settings.defaultCheckItems.filter(i => i.itemId !== itemId);
    // order 재배열
    const reordered = filtered.map((item, idx) => ({
      ...item,
      order: idx + 1
    }));

    setSettings({
      ...settings,
      defaultCheckItems: reordered
    });
  };

  // 휴무일 추가
  const handleAddExcludedDate = () => {
    if (!settings) return;
    if (!newExcludedDate) {
      alert('추가할 제외 날짜를 지정해 주십시오.');
      return;
    }

    const currentDates = settings.excludedDates || [];
    if (currentDates.includes(newExcludedDate)) {
      alert('이미 기등록된 제외 날짜입니다.');
      return;
    }

    const updated = [...currentDates, newExcludedDate].sort();
    setSettings({
      ...settings,
      excludedDates: updated
    });
    setNewExcludedDate('');
  };

  // 휴무일 삭제
  const handleRemoveExcludedDate = (dateStr: string) => {
    if (!settings) return;
    const updated = (settings.excludedDates || []).filter(d => d !== dateStr);
    setSettings({
      ...settings,
      excludedDates: updated
    });
  };

  // 4. 세이브 처리기
  const handleSave = async () => {
    if (!settings) return;
    if (settings.defaultCheckItems.length < 10) {
      alert('안전보건 점검을 위해 기본 안전점검 문항은 반드시 10개 이상 지정해야 합니다.');
      return;
    }

    setSaving(true);
    try {
      await saveLogSettings(settings);
      alert('안전보건 업무일지 기준 설정이 성공적으로 저장되었습니다.');
    } catch (error) {
      console.error('Failed to save settings:', error);
      alert('설정 저장 중 오류가 발생했습니다.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-gray-500">
        <Clock className="w-8 h-8 animate-spin mx-auto text-blue-500 mb-2" />
        시스템 설정을 로딩 중입니다...
      </div>
    );
  }

  if (!settings) return null;

  return (
    <div id="safety-log-settings" className="space-y-6 max-w-4xl mx-auto pb-12">
      <div className="flex items-center justify-between border-b border-gray-100 pb-4">
        <div className="flex items-center gap-2">
          <Settings className="w-6 h-6 text-gray-700" />
          <h2 className="text-xl font-bold text-gray-900">일지 기준설정 및 관리자 통제</h2>
        </div>
        
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 active:scale-95 transition-all disabled:opacity-50 shadow-sm"
        >
          <Save className="w-4 h-4" />
          {saving ? '저장 중...' : '설정 저장'}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* 왼쪽 섹션: 전역 설정 및 데드라인 */}
        <div className="space-y-6">
          <div className="p-5 bg-white rounded-xl border border-gray-100 shadow-xs space-y-4">
            <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5 border-b border-gray-50 pb-2">
              <Clock className="w-4 h-4 text-gray-400" />
              업무일지 기본 규칙 및 기한 통제
            </h3>

            {/* 연간 기본 목표 수행 시간 */}
            <div>
              <label className="block text-xs font-semibold text-gray-500 mb-1">연간 기본 목표 수행 시간 (시간)</label>
              <input
                type="number"
                value={settings.annualTargetSafetyWorkHours}
                onChange={(e) => handleInputChange('annualTargetSafetyWorkHours', Math.max(0, Number(e.target.value)))}
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                min={0}
              />
              <p className="text-xs text-gray-400 mt-1">사업장 개별 설정이 없는 경우 적용되는 전역 목표 시간입니다. (기본: 702시간)</p>
            </div>

            {/* 과거 작성 제한 일수 */}
            <div>
              <label className="block text-xs font-semibold text-gray-500 mb-1">과거 일지 소급 작성 제한 (일수)</label>
              <div className="relative">
                <input
                  type="number"
                  value={settings.pastWritingAllowedDays}
                  onChange={(e) => handleInputChange('pastWritingAllowedDays', Math.min(31, Math.max(0, Number(e.target.value))))}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 pr-10"
                  min={0}
                  max={31}
                />
                <span className="absolute inset-y-0 right-0 flex items-center pr-3 text-sm text-gray-400 font-medium">일 전까지</span>
              </div>
              <p className="text-xs text-gray-400 mt-1">오늘 날짜 기준으로 소급 작성이 가능한 최대 일수입니다. 0으로 설정 시 당일 작성만 허용됩니다. (최대 31일 제한)</p>
            </div>

            {/* 동일인 결재 허용 여부 */}
            <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
              <div>
                <label className="block text-xs font-bold text-gray-800">동일인 자체 결재 승인 허용</label>
                <p className="text-xs text-gray-400">작성자와 총괄책임자가 같은 경우 자가 결재 승인을 허용할지 여부입니다.</p>
              </div>
              <input
                type="checkbox"
                checked={settings.allowSameWriterAndApprover}
                onChange={(e) => handleInputChange('allowSameWriterAndApprover', e.target.checked)}
                className="w-4 h-4 rounded text-blue-600 border-gray-300 focus:ring-blue-500"
              />
            </div>
          </div>

          {/* 사업장별 목표시간 개별 설정 */}
          <div className="p-5 bg-white rounded-xl border border-gray-100 shadow-xs space-y-4">
            <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5 border-b border-gray-50 pb-2">
              <Settings className="w-4 h-4 text-gray-400" />
              사업장별 연간 개별 목표시간 (선택사항)
            </h3>
            <p className="text-xs text-gray-400">특정 사업장의 연간 목표시간을 기본값 외에 개별 설정하고 싶은 경우 기입합니다. 미기입 시 위의 기본 목표시간이 적용됩니다.</p>
            
            <div className="max-h-[220px] overflow-y-auto space-y-2 pr-1.5">
              {WORKPLACES.map(wp => {
                const val = settings.siteTargetHours?.[wp.id] || '';
                return (
                  <div key={wp.id} className="flex items-center justify-between border-b border-gray-50 pb-1 text-sm">
                    <span className="font-medium text-gray-700">{wp.name}</span>
                    <div className="relative w-[110px]">
                      <input
                        type="number"
                        placeholder="기본값 적용"
                        value={val}
                        onChange={(e) => handleSiteTargetChange(wp.id, Number(e.target.value))}
                        className="w-full pl-3 pr-8 py-1 border border-gray-200 rounded-md text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 text-right"
                      />
                      <span className="absolute inset-y-0 right-0 flex items-center pr-2 text-[10px] text-gray-400">H</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* 오른쪽 섹션: 휴무일/작성제외일 지정 */}
        <div className="space-y-6">
          <div className="p-5 bg-white rounded-xl border border-gray-100 shadow-xs space-y-4">
            <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5 border-b border-gray-50 pb-2">
              <Calendar className="w-4 h-4 text-gray-400" />
              휴무일 및 작성제외일 설정
            </h3>
            <p className="text-xs text-gray-400">일요일, 법정공휴일 또는 기타 사유로 작성 의무가 면제되는 일자를 추가합니다. 작성대비 제출률 연산 시 통계 분모에서 제외됩니다.</p>

            <div className="flex gap-2">
              <input
                type="date"
                value={newExcludedDate}
                onChange={(e) => setNewExcludedDate(e.target.value)}
                className="flex-1 px-3 py-1.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={handleAddExcludedDate}
                className="px-3.5 py-1.5 bg-gray-900 hover:bg-gray-800 text-white rounded-lg text-sm font-semibold focus:outline-none active:scale-95 transition-all flex items-center gap-1"
              >
                <Plus className="w-4 h-4" />
                추가
              </button>
            </div>

            <div className="border border-gray-100 rounded-lg p-3 bg-gray-5/30 max-h-[160px] overflow-y-auto">
              {!(settings.excludedDates || []).length ? (
                <div className="text-xs text-center text-gray-400 py-6">등록된 제외 날짜가 없습니다.</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {(settings.excludedDates || []).map(dateStr => (
                    <span key={dateStr} className="inline-flex items-center gap-1 bg-gray-100 border border-gray-200 rounded px-2 py-0.5 text-xs text-gray-800 font-mono">
                      {dateStr}
                      <button
                        type="button"
                        onClick={() => handleRemoveExcludedDate(dateStr)}
                        className="text-gray-400 hover:text-rose-500 transition-colors focus:outline-none"
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 하단 섹션: 기본 10개 점검 문항 */}
      <div className="p-5 bg-white rounded-xl border border-gray-100 shadow-xs space-y-4">
        <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5 border-b border-gray-50 pb-2">
          <Settings className="w-4 h-4 text-blue-500" />
          업무일지 기본 안전보건점검 10대 문항 설정
        </h3>
        <p className="text-xs text-gray-400">일지를 최초 개설 및 로드할 때 제공되는 체크리스트 마스터 문항입니다. 법정 보건안전 관리를 위해 <strong className="text-gray-900 font-semibold">반드시 10개 문항 이상이 유지</strong>되어야 합니다.</p>

        {/* 문항 추가 */}
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="새로운 안전보건 점검 사항 문항을 입력해 주십시오."
            value={newItemText}
            onChange={(e) => setNewItemText(e.target.value)}
            className="flex-1 px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="button"
            onClick={handleAddCheckItem}
            className="px-4 py-2 bg-gray-900 hover:bg-gray-800 text-white rounded-lg text-sm font-semibold focus:outline-none active:scale-95 transition-all flex items-center gap-1"
          >
            <Plus className="w-4 h-4" />
            문항 추가
          </button>
        </div>

        {/* 문항 리스트 */}
        <div className="border border-gray-100 rounded-lg overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100 text-xs font-semibold text-gray-500">
                <th className="py-2.5 px-4 w-[60px] text-center">번호</th>
                <th className="py-2.5 px-4">점검사항 질문(마스터 내용)</th>
                <th className="py-2.5 px-4 w-[60px] text-center">작업</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {settings.defaultCheckItems.map((item, idx) => (
                <tr key={item.itemId} className="hover:bg-gray-5/20 transition-colors">
                  <td className="py-2.5 px-4 text-center font-mono text-xs text-gray-400 font-semibold">{idx + 1}</td>
                  <td className="py-2.5 px-4 text-gray-800 font-medium">{item.itemText}</td>
                  <td className="py-2.5 px-4 text-center">
                    <button
                      type="button"
                      onClick={() => handleRemoveCheckItem(item.itemId)}
                      className="p-1 text-gray-400 hover:text-rose-500 hover:bg-rose-50 rounded transition-all focus:outline-none"
                      title="문항 삭제"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 마이그레이션 도구 (어드민 전용) */}
      <div className="p-5 bg-amber-50/50 border border-amber-200/60 rounded-xl shadow-xs space-y-4">
        <div className="flex items-center gap-1.5 border-b border-amber-200 pb-2">
          <AlertTriangle className="w-4 h-4 text-amber-600" />
          <h3 className="text-sm font-bold text-amber-900">
            데이터 일관성 및 스키마 V2 마이그레이션 통제 도구
          </h3>
        </div>
        <p className="text-xs text-amber-800 leading-relaxed">
          <strong>안전보건관리담당자 업무일지 인원 수 스키마 V2 개정</strong>에 맞춰, 기존의 레거시 문서(본사 직원 수, 도급 근로자 수) 데이터를 신규 표준 데이터 형식(상시근로자수, 도급근로자수, MT운송사업자 수, 총 근로자수)으로 안전하게 변환하고 DB 무결성을 정밀 일괄 검증 및 가공 업데이트합니다.
        </p>

        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 bg-white border border-amber-200/50 rounded-lg">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 text-[10px] font-black px-2 py-0.5 rounded-full">
              ADMIN CONTROL
            </span>
            <p className="text-xs text-gray-500">
              이미 완료된 경우에도 무중단으로 신규 레거시 문서를 동기화하여 추가 보정 처리가 가능합니다.
            </p>
          </div>

          <button
            type="button"
            onClick={handleRunMigration}
            disabled={migrating}
            className="w-full sm:w-auto shrink-0 px-4 py-2 bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 focus:outline-none transition-all disabled:opacity-50 shadow-sm"
          >
            <ShieldAlert className="w-4 h-4" />
            {migrating ? '마이그레이션 진행 중...' : '스키마 V2 일괄 마이그레이션 기동'}
          </button>
        </div>

        {migResult && (
          <div className={`p-4 rounded-lg text-xs ${migResult.success ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' : 'bg-rose-50 border border-rose-200 text-rose-800'}`}>
            <strong className="block font-black mb-1">{migResult.success ? '✓ 마이그레이션 완료 (SUCCESS)' : '✗ 마이그레이션 오류 (FAILED)'}</strong>
            <p className="leading-relaxed">{migResult.message}</p>
            {migResult.success && migResult.migratedCount >= 0 && (
              <p className="mt-1 text-[10px] text-emerald-600 font-semibold font-mono">
                전체 대상: {migResult.totalCount}건 | 실제 업데이트: {migResult.migratedCount}건
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
