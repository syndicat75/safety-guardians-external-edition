/**
 * @file SafetyDailyLogDashboard.tsx
 * @description 업무일지 시스템 승인 정보, 월간 통계, 개선 조치사항 현황판을 종합 시각화하는 대시보드 컴포넌트입니다.
 */

import React, { useState, useEffect } from 'react';
import { getCurrentYear, getSelectableYears } from '../utils/yearUtils';
import { 
  getAnnualMonthlySummaries, 
  getHazardActionRecords, 
  updateHazardActionStatus, 
  getLogSettings 
} from '../utils/safetyDailyLogService';
import { WORKPLACES, getWorkplacesForYear } from '../data/workplaces';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
  PieChart, Pie, Cell
} from 'recharts';
import { 
  Shield, Clock, AlertTriangle, Users, BookOpen, HardHat, 
  CheckCircle, FileText, Calendar, TrendingUp, Edit3 
} from 'lucide-react';

interface DashboardProps {
  userRole: 'admin' | 'writer' | 'approver' | 'viewer';
  userSiteId?: string;
  onSelectLog: (siteId: string, workDate: string) => void;
}

export default function SafetyDailyLogDashboard({ userRole, userSiteId, onSelectLog }: DashboardProps) {
  // 1. 상태 선언
  const [siteId, setSiteId] = useState<string>(userRole === 'admin' || userRole === 'viewer' ? 'all_sites' : userSiteId || '');
  const [year, setYear] = useState<number>(getCurrentYear());
  const yearWorkplaces = getWorkplacesForYear(year);
  const [summaries, setSummaries] = useState<any[]>([]);
  const [pendingActions, setPendingActions] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [targetHours, setTargetHours] = useState<number>(702);

  // 개선조치 처리 임시 모달 상태
  const [selectedAction, setSelectedAction] = useState<any | null>(null);
  const [completedDate, setCompletedDate] = useState<string>(new Date().toISOString().slice(0, 10));
  const [actionRemark, setActionRemark] = useState<string>('');
  const [actionStatus, setActionStatus] = useState<'completed' | 'inProgress'>('completed');
  const [submittingAction, setSubmittingAction] = useState<boolean>(false);

  // 2. 대시보드 종합 데이터 로드
  const loadDashboardData = async () => {
    setLoading(true);
    try {
      const settings = await getLogSettings();
      // 특정 사이트 목표시간 설정 로드
      const currentTarget = (siteId !== 'all_sites' && settings.siteTargetHours?.[siteId]) 
        ? settings.siteTargetHours[siteId] 
        : settings.annualTargetSafetyWorkHours;
      setTargetHours(currentTarget);

      // 월간 집계 정보 획득
      let rawSummaries: any[] = [];
      if (siteId === 'all_sites') {
        // 모든 사업장의 월간 데이터를 취합
        const allSummariesPromises = yearWorkplaces.map(wp => getAnnualMonthlySummaries(wp.id, year));
        const allResults = await Promise.all(allSummariesPromises);
        
        // 1월 ~ 12월 배열 병합 처리
        const combinedMonthly: { [month: number]: any } = {};
        for (let m = 1; m <= 12; m++) {
          combinedMonthly[m] = {
            month: `${m}월`,
            approvedLogCount: 0,
            submittedLogCount: 0,
            returnedLogCount: 0,
            totalSafetyWorkHours: 0,
            deficientCheckCount: 0,
            trainingCount: 0,
            trainingParticipants: 0,
            accidentCount: 0,
            contractWorkCount: 0
          };
        }

        allResults.flat().forEach(s => {
          if (combinedMonthly[s.month]) {
            combinedMonthly[s.month].approvedLogCount += s.approvedLogCount || 0;
            combinedMonthly[s.month].submittedLogCount += s.submittedLogCount || 0;
            combinedMonthly[s.month].returnedLogCount += s.returnedLogCount || 0;
            combinedMonthly[s.month].totalSafetyWorkHours += s.totalSafetyWorkHours || 0;
            combinedMonthly[s.month].deficientCheckCount += s.deficientCheckCount || 0;
            combinedMonthly[s.month].trainingCount += s.trainingCount || 0;
            combinedMonthly[s.month].trainingParticipants += s.trainingParticipants || 0;
            combinedMonthly[s.month].accidentCount += s.accidentCount || 0;
            combinedMonthly[s.month].contractWorkCount += s.contractWorkCount || 0;
          }
        });

        rawSummaries = Object.values(combinedMonthly);
      } else {
        // 단일 사업장 데이터 로드
        const singleResult = await getAnnualMonthlySummaries(siteId, year);
        const mapped: { [m: number]: any } = {};
        for (let m = 1; m <= 12; m++) {
          mapped[m] = {
            month: `${m}월`,
            approvedLogCount: 0,
            submittedLogCount: 0,
            returnedLogCount: 0,
            totalSafetyWorkHours: 0,
            deficientCheckCount: 0,
            trainingCount: 0,
            trainingParticipants: 0,
            accidentCount: 0,
            contractWorkCount: 0
          };
        }
        singleResult.forEach(s => {
          if (mapped[s.month]) {
            mapped[s.month] = {
              ...mapped[s.month],
              ...s,
              month: `${s.month}월`
            };
          }
        });
        rawSummaries = Object.values(mapped);
      }

      setSummaries(rawSummaries);

      // 유해·위험요인 미결 조치내역 로드 (open, inProgress 상태인 것만)
      const actions = await getHazardActionRecords(siteId === 'all_sites' ? undefined : siteId);
      // 미결 건만 필터
      const unresolved = actions.filter(a => a.record.status !== 'completed');
      setPendingActions(unresolved);

    } catch (error) {
      console.error('Failed to load dashboard data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (siteId !== 'all_sites' && !yearWorkplaces.some(w => w.id === siteId)) {
      setSiteId('all_sites');
      return;
    }
    loadDashboardData();
  }, [siteId, year]);

  // 3. 지표 데이터 누적 합산 연산
  const stats = React.useMemo(() => {
    return summaries.reduce((acc, curr) => ({
      approvedCount: acc.approvedCount + (curr.approvedLogCount || 0),
      totalHours: acc.totalHours + (curr.totalSafetyWorkHours || 0),
      deficientCount: acc.deficientCount + (curr.deficientCheckCount || 0),
      trainingCount: acc.trainingCount + (curr.trainingCount || 0),
      participants: acc.participants + (curr.trainingParticipants || 0),
      accidentCount: acc.accidentCount + (curr.accidentCount || 0),
      contractCount: acc.contractCount + (curr.contractWorkCount || 0)
    }), {
      approvedCount: 0,
      totalHours: 0,
      deficientCount: 0,
      trainingCount: 0,
      participants: 0,
      accidentCount: 0,
      contractCount: 0
    });
  }, [summaries]);

  // 연간 목표 도달율 계산
  const targetAchievementPercent = Math.min(100, Math.round((stats.totalHours / (targetHours || 1)) * 100));

  // 개선조치 처리 제출 핸들러
  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAction) return;

    setSubmittingAction(true);
    try {
      const updateFields = {
        status: actionStatus as any,
        completedDate: actionStatus === 'completed' ? completedDate : null,
        completedByUid: actionStatus === 'completed' ? 'system' : null,
        completedByName: actionStatus === 'completed' ? '점검자확인' : null,
        remark: actionRemark.trim(),
        verifiedAt: actionStatus === 'completed' ? new Date().toISOString() : null
      };

      await updateHazardActionStatus(selectedAction.logId, selectedAction.record.id, updateFields);
      alert('개선조치 사항 조치결과가 정상 업데이트 되었습니다.');
      setSelectedAction(null);
      setActionRemark('');
      loadDashboardData(); // 대시보드 리로드
    } catch (error) {
      console.error('Failed to update action:', error);
      alert('조치결과 기록 중 오류가 발생했습니다.');
    } finally {
      setSubmittingAction(false);
    }
  };

  // 파이차트 데이터 세팅
  const statusPieData = [
    { name: '승인일지', value: stats.approvedCount, color: '#10b981' },
    { name: '미흡사항', value: stats.deficientCount, color: '#f59e0b' },
    { name: '사고현황', value: stats.accidentCount, color: '#ef4444' }
  ];

  return (
    <div id="safety-log-dashboard" className="space-y-6">
      {/* 1. 필터바 영역 */}
      <div id="dashboard-filters" className="p-4 bg-white rounded-xl border border-gray-100 shadow-xs flex flex-wrap gap-4 items-center justify-between">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-blue-500" />
          <h2 className="text-base font-bold text-gray-900">안전보건 업무성과 및 집계 모니터링</h2>
        </div>

        <div className="flex items-center gap-3">
          {/* 사업장 필터 */}
          {(userRole === 'admin' || userRole === 'viewer') && (
            <select
              value={siteId}
              onChange={(e) => setSiteId(e.target.value)}
              className="pl-3 pr-10 py-1.5 border border-gray-200 rounded-lg text-xs bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 font-semibold"
            >
              <option value="all_sites">전체 사업장 통합</option>
              {yearWorkplaces.map(wp => (
                <option key={wp.id} value={wp.id}>{wp.name}</option>
              ))}
            </select>
          )}

          {/* 연도 필터 */}
          <select
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            className="pl-3 pr-8 py-1.5 border border-gray-200 rounded-lg text-xs bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono font-bold"
          >
            {getSelectableYears().map(y => (
              <option key={y} value={y}>{y}년도</option>
            ))}
          </select>
        </div>
      </div>

      {/* 2. 핵심 지표 요약 카드 영역 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* 누적 업무 시간 카드 */}
        <div className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs flex items-center gap-4 group">
          <div className="p-3.5 bg-blue-50 text-blue-600 rounded-xl group-hover:bg-blue-600 group-hover:text-white transition-all">
            <Clock className="w-6 h-6" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold text-gray-400">누적 안전보건업무 수행시간</div>
            <div className="text-2xl font-bold text-gray-900 font-mono mt-0.5">{stats.totalHours}시간</div>
            <div className="mt-1.5">
              <div className="flex items-center justify-between text-[10px] font-bold text-gray-400 mb-0.5">
                <span>연간 목표: {targetHours}시간</span>
                <span className="text-blue-600">{targetAchievementPercent}%</span>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-1.5">
                <div 
                  className="bg-blue-600 h-1.5 rounded-full transition-all duration-500" 
                  style={{ width: `${targetAchievementPercent}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* 법정 안전교육 진행 카드 */}
        <div className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs flex items-center gap-4 group">
          <div className="p-3.5 bg-emerald-50 text-emerald-600 rounded-xl group-hover:bg-emerald-600 group-hover:text-white transition-all">
            <BookOpen className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-gray-400">법정 안전보건교육 진행</div>
            <div className="text-2xl font-bold text-gray-900 font-mono mt-0.5">{stats.trainingCount}회 실시</div>
            <div className="text-xs text-gray-400 mt-1 flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-emerald-500" />
              누적 교육인원: <strong className="text-gray-900 font-semibold">{stats.participants}명</strong>
            </div>
          </div>
        </div>

        {/* 중대재해 / 중대사고 카드 (0건 유지 목포 에센셜 강조!) */}
        <div className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs flex items-center gap-4 group">
          <div className={`p-3.5 rounded-xl transition-all ${
            stats.accidentCount > 0 
              ? 'bg-rose-50 text-rose-600 group-hover:bg-rose-600 group-hover:text-white' 
              : 'bg-gray-50 text-gray-400 group-hover:bg-gray-800 group-hover:text-white'
          }`}>
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-gray-400">산업안전 재해/안전사고 건수</div>
            <div className={`text-2xl font-bold font-mono mt-0.5 ${stats.accidentCount > 0 ? 'text-rose-600 animate-pulse' : 'text-gray-900'}`}>
              {stats.accidentCount}건
            </div>
            <div className="text-xs text-gray-400 mt-1">
              {stats.accidentCount > 0 ? (
                <span className="text-rose-500 font-semibold flex items-center gap-0.5">● 긴급 경고조치 필요</span>
              ) : (
                <span className="text-emerald-500 font-semibold flex items-center gap-0.5">✔ 무재해 영업 달성 중</span>
              )}
            </div>
          </div>
        </div>

        {/* 도급외주업체 안전작업 카드 */}
        <div className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs flex items-center gap-4 group">
          <div className="p-3.5 bg-amber-50 text-amber-600 rounded-xl group-hover:bg-amber-600 group-hover:text-white transition-all">
            <HardHat className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-gray-400">도급 외주공사 안전관리</div>
            <div className="text-2xl font-bold text-gray-900 font-mono mt-0.5">{stats.contractCount}건 등록</div>
            <div className="text-xs text-gray-400 mt-1 flex items-center gap-1">
              <Shield className="w-3.5 h-3.5 text-amber-500" />
              도급 수칙 및 방지대책 수행
            </div>
          </div>
        </div>
      </div>

      {/* 3. 차트 영역 (2열 격자 배치) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* 월별 업무 수행시간 바 차트 (2/3 너비 차지) */}
        <div className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs lg:col-span-2 space-y-4">
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-blue-500" />
            월별 누적 안전보건업무 수행시간 추이
          </h3>
          
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summaries} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
                <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#6b7280' }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#6b7280' }} />
                <Tooltip 
                  cursor={{ fill: '#f3f4f6', opacity: 0.5 }}
                  contentStyle={{ background: '#111827', border: 'none', borderRadius: '8px', color: '#fff', fontSize: '12px' }} 
                />
                <Bar dataKey="totalSafetyWorkHours" name="수행시간(H)" fill="#3b82f6" radius={[4, 4, 0, 0]} barSize={25} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* 결재 일지 상태 정보 파이차트 */}
        <div className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs space-y-4 flex flex-col justify-between">
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
            <Shield className="w-4 h-4 text-emerald-500" />
            시스템 상태 구성비
          </h3>

          <div className="h-[200px] flex items-center justify-center relative">
            {stats.approvedCount === 0 && stats.deficientCount === 0 && stats.accidentCount === 0 ? (
              <div className="text-xs text-gray-400">데이터가 없습니다.</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={statusPieData}
                    innerRadius={55}
                    outerRadius={75}
                    paddingAngle={4}
                    dataKey="value"
                  >
                    {statusPieData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={{ fontSize: '11px', borderRadius: '6px' }} />
                </PieChart>
              </ResponsiveContainer>
            )}
            <div className="absolute flex flex-col items-center">
              <span className="text-[10px] font-semibold text-gray-400">결재완료 일지</span>
              <span className="text-xl font-bold text-gray-900 font-mono">{stats.approvedCount}건</span>
            </div>
          </div>

          <div className="space-y-1.5 text-xs">
            {statusPieData.map((item, idx) => (
              <div key={idx} className="flex items-center justify-between border-b border-gray-50 pb-1">
                <div className="flex items-center gap-2">
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                  <span className="text-gray-500 font-medium">{item.name}</span>
                </div>
                <span className="font-semibold text-gray-900 font-mono">{item.value}건</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 4. 유해·위험요인 미결 조치내역 관리 (워크스페이스 연동형) */}
      <div id="unresolved-action-items" className="p-5 bg-white rounded-2xl border border-gray-100 shadow-xs space-y-4">
        <div className="flex items-center justify-between border-b border-gray-50 pb-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-500 animate-pulse" />
            <div>
              <h3 className="text-sm font-bold text-gray-900">현장 발굴 유해·위험요인 조치처리 워크스페이스</h3>
              <p className="text-xs text-gray-400 mt-0.5">업무일지 작성 중 현장에서 식별하여 등록된 개선조치사항 중 아직 조치가 완료되지 않은 실시간 미결 리스트입니다.</p>
            </div>
          </div>
          <span className="bg-amber-50 text-amber-800 text-xs font-bold px-2.5 py-1 rounded-full border border-amber-100">
            조치 필요 {pendingActions.length}건
          </span>
        </div>

        {pendingActions.length === 0 ? (
          <div className="py-12 text-center text-gray-400 text-xs flex flex-col items-center gap-2">
            <CheckCircle className="w-8 h-8 text-emerald-500" />
            현장 내 미해결된 유해·위험요인이 전혀 존재하지 않습니다. 아주 안전합니다!
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {pendingActions.map((item, idx) => {
              const isOverdue = new Date(item.record.dueDate) < new Date();
              return (
                <div 
                  key={item.record.id} 
                  className={`p-4 rounded-xl border flex flex-col justify-between space-y-3 hover:shadow-xs transition-all ${
                    isOverdue 
                      ? 'border-rose-100 bg-rose-50/10' 
                      : 'border-gray-100 bg-gray-50/30'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono text-gray-400 font-semibold flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5" />
                        일지작성일: {item.workDate} ({item.siteName})
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                        isOverdue 
                          ? 'bg-rose-100 text-rose-800 border border-rose-200 animate-pulse' 
                          : item.record.status === 'inProgress' 
                          ? 'bg-amber-100 text-amber-800 border border-amber-200' 
                          : 'bg-blue-100 text-blue-800 border border-blue-200'
                      }`}>
                        {isOverdue ? '기한초과!' : item.record.status === 'inProgress' ? '조치중' : '접수됨'}
                      </span>
                    </div>

                    <div className="text-sm font-bold text-gray-900 group-hover:text-blue-600">
                      [{item.record.location}] {item.record.hazardDescription}
                    </div>
                    <div className="text-xs text-gray-500 bg-white/70 p-2 rounded border border-gray-100 font-medium">
                      <strong className="text-gray-700 block mb-0.5">개선 조치 요구사항:</strong>
                      {item.record.correctiveAction}
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-gray-50 pt-2 text-xs">
                    <span className="text-gray-400 font-mono">
                      조치 기한: <strong className={isOverdue ? 'text-rose-600 font-bold' : 'text-gray-700 font-semibold'}>{item.record.dueDate}</strong>
                    </span>
                    
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => onSelectLog(item.siteId, item.workDate)}
                        className="px-2.5 py-1 text-[11px] font-semibold border border-gray-200 rounded bg-white hover:bg-gray-50 text-gray-600 transition-colors"
                      >
                        원문일지
                      </button>
                      
                      {userRole !== 'viewer' && (
                        <button
                          onClick={() => {
                            setSelectedAction(item);
                            setActionStatus('completed');
                          }}
                          className="px-2.5 py-1 text-[11px] font-bold bg-blue-600 hover:bg-blue-700 text-white rounded shadow-xs active:scale-95 transition-all"
                        >
                          조치완료 처리
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. 조치완료 수립 임시 모달 팝업 */}
      {selectedAction && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleActionSubmit} className="bg-white rounded-2xl border border-gray-100 shadow-xl max-w-md w-full overflow-hidden flex flex-col">
            <div className="p-5 bg-gray-50 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-2 text-blue-600">
                <CheckCircle className="w-5 h-5" />
                <h4 className="font-bold text-gray-900">현장 유해위험 개선조치 기록</h4>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAction(null)}
                className="text-gray-400 hover:text-gray-600 text-xl font-medium focus:outline-none"
              >
                &times;
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="text-xs text-gray-500 bg-gray-50 p-3 rounded-lg border border-gray-100">
                <div className="mb-1"><strong className="text-gray-700 font-semibold">발생 위치:</strong> {selectedAction.record.location}</div>
                <div className="mb-1"><strong className="text-gray-700 font-semibold">유해 요인:</strong> {selectedAction.record.hazardDescription}</div>
                <div><strong className="text-gray-700 font-semibold">조치 사항:</strong> {selectedAction.record.correctiveAction}</div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-1">진행 상황 상태 변경</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setActionStatus('completed')}
                    className={`py-2 text-xs font-bold border rounded-lg focus:outline-none ${
                      actionStatus === 'completed'
                        ? 'bg-blue-50 text-blue-600 border-blue-500 ring-2 ring-blue-100'
                        : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    조치 완료 (completed)
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionStatus('inProgress')}
                    className={`py-2 text-xs font-bold border rounded-lg focus:outline-none ${
                      actionStatus === 'inProgress'
                        ? 'bg-amber-50 text-amber-600 border-amber-500 ring-2 ring-amber-100'
                        : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    진행 중 (inProgress)
                  </button>
                </div>
              </div>

              {actionStatus === 'completed' && (
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">실제 조치 완료일자</label>
                  <input
                    type="date"
                    required
                    value={completedDate}
                    onChange={(e) => setCompletedDate(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-1">조치 세부 계획 및 비고 사항</label>
                <textarea
                  placeholder="예: 안전 가드 보완 설치 완료 및 점검 작동 확인"
                  value={actionRemark}
                  onChange={(e) => setActionRemark(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 h-[80px]"
                />
              </div>
            </div>

            <div className="p-4 bg-gray-50 border-t border-gray-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedAction(null)}
                className="px-3.5 py-1.5 border border-gray-200 hover:bg-white text-gray-600 rounded text-xs font-bold transition-all"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={submittingAction}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-bold transition-all active:scale-95 disabled:opacity-50"
              >
                {submittingAction ? '저장 중...' : '확인 저장'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
