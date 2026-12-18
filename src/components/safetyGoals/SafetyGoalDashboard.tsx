import React, { useMemo, useState } from 'react';
import { SafetyHealthGoalPlan, Workplace } from '../../types';
import { isWorkplaceAvailableForYear } from '../../data/workplaces';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { 
  BarChart2, Filter, ArrowUpDown, Layers, CheckCircle, 
  Clock, AlertTriangle, AlertCircle, FileText, Search, Grid, List
} from 'lucide-react';

interface SafetyGoalDashboardProps {
  plans: SafetyHealthGoalPlan[];
  workplaces: Workplace[];
  onSelectSite: (siteId: string) => void;
  year: number;
}

export default function SafetyGoalDashboard({ plans, workplaces, onSelectSite, year }: SafetyGoalDashboardProps) {
  // 부모가 전체 마스터를 넘겨도 연도 기준 종료 사업장이 재등장하지 않도록 방어적으로 재필터링
  const yearWorkplaces = workplaces.filter(wp => isWorkplaceAvailableForYear(wp, year));
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedRegion, setSelectedRegion] = useState('전체');
  const [selectedWorkflow, setSelectedWorkflow] = useState('전체');
  const [selectedProgress, setSelectedProgress] = useState('전체');
  const [rateRange, setRateRange] = useState('전체');
  const [onlyUnentered, setOnlyUnentered] = useState(false);
  const [sortBy, setSortBy] = useState<'rateDesc' | 'rateAsc' | 'recentUpdate' | 'siteId'>('siteId');
  const [viewType, setViewType] = useState<'grid' | 'chart'>('grid');

  // 1. 전국 29개 마스터 사업장 기준으로 매핑 구조 잡기
  const allStatusData = useMemo(() => {
    return yearWorkplaces.map(wp => {
      const plan = plans.find(p => p.siteId === wp.id);
      
      let progressStatus = '미등록';
      if (plan && plan.goals.length > 0) {
        const goalStats = plan.goals.map(g => g.progressStatus);
        if (goalStats.includes('지연')) {
          progressStatus = '지연';
        } else if (goalStats.every(s => s === '목표달성')) {
          progressStatus = '목표달성';
        } else {
          progressStatus = '정상추진';
        }
      }

      return {
        workplace: wp,
        plan: plan || null,
        goalsCount: plan ? plan.goals.length : 0,
        workflowStatus: plan ? plan.workflowStatus : 'not_created',
        overallRate: plan ? plan.overallAchievementRate : 0,
        progressStatus,
        lastUpdated: plan ? plan.updatedAt : '',
        lastUpdatedName: plan ? plan.updatedByName : '-'
      };
    });
  }, [plans, workplaces, year]);

  // 2. 상단 9가지 핵심 KPI 집계
  const kpis = useMemo(() => {
    const totalCount = yearWorkplaces.length;
    const registered = allStatusData.filter(d => d.goalsCount > 0);
    const registeredCount = registered.length;
    const unregisteredCount = totalCount - registeredCount;
    
    const submittedCount = allStatusData.filter(d => d.workflowStatus === 'submitted').length;
    const approvedCount = allStatusData.filter(d => d.workflowStatus === 'approved' || d.workflowStatus === 'closed').length;
    
    const rates = registered.map(d => d.overallRate);
    const avgRate = rates.length > 0 ? Number((rates.reduce((sum, r) => sum + r, 0) / rates.length).toFixed(1)) : 0;
    
    const normalCount = allStatusData.filter(d => d.progressStatus === '정상추진').length;
    const delayedCount = allStatusData.filter(d => d.progressStatus === '지연').length;
    const achievedCount = allStatusData.filter(d => d.progressStatus === '목표달성').length;

    return {
      totalCount,
      registeredCount,
      unregisteredCount,
      submittedCount,
      approvedCount,
      avgRate,
      normalCount,
      delayedCount,
      achievedCount
    };
  }, [allStatusData, workplaces, year]);

  // 3. 필터링 로직 구현
  const filteredData = useMemo(() => {
    let result = [...allStatusData];

    // 검색어 필터
    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase();
      result = result.filter(d => 
        d.workplace.name.toLowerCase().includes(term) || 
        d.workplace.id.toLowerCase().includes(term)
      );
    }

    // 권역 필터
    if (selectedRegion !== '전체') {
      result = result.filter(d => d.workplace.region === selectedRegion);
    }

    // 작성 단계 필터
    if (selectedWorkflow !== '전체') {
      result = result.filter(d => d.workflowStatus === selectedWorkflow);
    }

    // 추진 상태 필터
    if (selectedProgress !== '전체') {
      result = result.filter(d => d.progressStatus === selectedProgress);
    }

    // 달성률 필터
    if (rateRange !== '전체') {
      if (rateRange === 'high') {
        result = result.filter(d => d.overallRate >= 80);
      } else if (rateRange === 'mid') {
        result = result.filter(d => d.overallRate >= 50 && d.overallRate < 80);
      } else if (rateRange === 'low') {
        result = result.filter(d => d.overallRate < 50);
      }
    }

    // 미입력 사업장만 보기
    if (onlyUnentered) {
      result = result.filter(d => d.goalsCount === 0);
    }

    // 4. 정렬 로직 적용
    result.sort((a, b) => {
      if (sortBy === 'rateDesc') {
        return b.overallRate - a.overallRate;
      }
      if (sortBy === 'rateAsc') {
        return a.overallRate - b.overallRate;
      }
      if (sortBy === 'recentUpdate') {
        if (!a.lastUpdated) return 1;
        if (!b.lastUpdated) return -1;
        return new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime();
      }
      // siteId 기본 정렬
      return a.workplace.id.localeCompare(b.workplace.id);
    });

    return result;
  }, [allStatusData, searchTerm, selectedRegion, selectedWorkflow, selectedProgress, rateRange, onlyUnentered, sortBy]);

  // 차트 가시화용 데이터 가공 (등록된 곳만)
  const chartData = useMemo(() => {
    return filteredData
      .filter(d => d.goalsCount > 0)
      .map(d => ({
        name: d.workplace.name.replace('공장', '').replace('석산', ''),
        rate: d.overallRate
      }));
  }, [filteredData]);

  const uniqueRegions = useMemo(() => {
    const set = new Set(yearWorkplaces.map(w => w.region));
    return ['전체', ...Array.from(set)];
  }, [workplaces]);

  return (
    <div className="space-y-6" id="safety-goals-admin-dashboard">
      
      {/* 9 Grid 핵심 KPI 요약 타일 */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-9 gap-3">
        {[
          { label: '전체 사업장', value: `${kpis.totalCount}개`, color: 'text-slate-800 bg-slate-50 border-slate-100' },
          { label: '목표 수립', value: `${kpis.registeredCount}개`, color: 'text-indigo-700 bg-indigo-50 border-indigo-100' },
          { label: '목표 미수립', value: `${kpis.unregisteredCount}개`, color: 'text-rose-600 bg-rose-50 border-rose-100' },
          { label: '제출 완료', value: `${kpis.submittedCount}개`, color: 'text-amber-700 bg-amber-50/50 border-amber-100' },
          { label: '최종 승인', value: `${kpis.approvedCount}개`, color: 'text-emerald-700 bg-emerald-50 border-emerald-100' },
          { label: '평균 달성률', value: `${kpis.avgRate}%`, color: 'text-indigo-600 bg-slate-50 border-indigo-100 font-extrabold' },
          { label: '정상추진', value: `${kpis.normalCount}개`, color: 'text-sky-700 bg-sky-50 border-sky-100' },
          { label: '지연', value: `${kpis.delayedCount}개`, color: 'text-amber-600 bg-amber-50 border-amber-200' },
          { label: '목표달성', value: `${kpis.achievedCount}개`, color: 'text-emerald-600 bg-emerald-50 border-emerald-200' },
        ].map((k, i) => (
          <div key={i} className={`p-3 rounded-2xl border text-center flex flex-col justify-center shadow-3xs ${k.color}`}>
            <span className="text-[10px] font-bold text-slate-400 block truncate">{k.label}</span>
            <span className="text-sm font-black mt-0.5">{k.value}</span>
          </div>
        ))}
      </div>

      {/* 필터 툴바 */}
      <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/60 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3">
        {/* 검색 */}
        <div className="relative">
          <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder="사업장명 검색..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-indigo-500 font-medium"
          />
        </div>

        {/* 권역 */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-slate-400 shrink-0">권역</span>
          <select
            value={selectedRegion}
            onChange={(e) => setSelectedRegion(e.target.value)}
            className="w-full bg-white border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-semibold focus:outline-hidden"
          >
            {uniqueRegions.map(r => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>

        {/* 결재 단계 */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-slate-400 shrink-0">단계</span>
          <select
            value={selectedWorkflow}
            onChange={(e) => setSelectedWorkflow(e.target.value)}
            className="w-full bg-white border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-semibold focus:outline-hidden"
          >
            <option value="전체">전체 단계</option>
            <option value="not_created">미등록</option>
            <option value="draft">임시저장</option>
            <option value="submitted">결재제출</option>
            <option value="returned">반려됨</option>
            <option value="approved">목표승인</option>
            <option value="closed">연도마감</option>
          </select>
        </div>

        {/* 추진 상태 */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-slate-400 shrink-0">추진</span>
          <select
            value={selectedProgress}
            onChange={(e) => setSelectedProgress(e.target.value)}
            className="w-full bg-white border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-semibold focus:outline-hidden"
          >
            <option value="전체">전체 추진</option>
            <option value="미등록">미등록</option>
            <option value="정상추진">정상추진</option>
            <option value="지연">지연</option>
            <option value="목표달성">목표달성</option>
          </select>
        </div>

        {/* 달성률 구간 */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-slate-400 shrink-0">달성</span>
          <select
            value={rateRange}
            onChange={(e) => setRateRange(e.target.value)}
            className="w-full bg-white border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-semibold focus:outline-hidden"
          >
            <option value="전체">전체 달성률</option>
            <option value="high">80% 이상</option>
            <option value="mid">50% ~ 80%</option>
            <option value="low">50% 미만</option>
          </select>
        </div>

        {/* 정렬 셀렉트 */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-slate-400 shrink-0">정렬</span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="w-full bg-white border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-semibold focus:outline-hidden"
          >
            <option value="siteId">사업장 코드 순</option>
            <option value="rateDesc">달성률 높은 순</option>
            <option value="rateAsc">달성률 낮은 순</option>
            <option value="recentUpdate">최근 수정 순</option>
          </select>
        </div>
      </div>

      {/* 뷰 제어 툴바 및 서브체크박스 */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyUnentered}
              onChange={(e) => setOnlyUnentered(e.target.checked)}
              className="rounded-sm border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
            />
            <span>미입력 사업장만 조회</span>
          </label>
          <span className="text-xs font-semibold text-slate-400">
            조회 결과: <strong className="text-indigo-600">{filteredData.length}</strong> / {workplaces.length}개 사업장
          </span>
        </div>

        <div className="flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200/50">
          <button
            onClick={() => setViewType('grid')}
            className={`p-1.5 rounded-lg text-xs font-black flex items-center gap-1 transition cursor-pointer ${
              viewType === 'grid' ? 'bg-white text-indigo-600 shadow-3xs' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            현황 표 보기
          </button>
          <button
            onClick={() => setViewType('chart')}
            className={`p-1.5 rounded-lg text-xs font-black flex items-center gap-1 transition cursor-pointer ${
              viewType === 'chart' ? 'bg-white text-indigo-600 shadow-3xs' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            <BarChart2 className="w-3.5 h-3.5" />
            달성률 차트
          </button>
        </div>
      </div>

      {/* 뷰 전환 렌더링 */}
      {viewType === 'chart' ? (
        <div className="bg-white border border-slate-200/80 rounded-2xl p-6 shadow-3xs">
          <h3 className="text-xs font-black text-slate-500 mb-4 flex items-center gap-2">
            <BarChart2 className="w-4 h-4 text-indigo-500" />
            사업장별 안전보건 종합 달성률 (%) 비교 시각화 (목표 수립된 사업장 대상)
          </h3>
          {chartData.length === 0 ? (
            <div className="h-60 flex flex-col items-center justify-center text-slate-400 text-xs">
              시각화할 실적 목표 데이터가 없습니다.
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="name" tick={{ fill: '#64748b', fontSize: 10 }} interval={0} angle={-35} textAnchor="end" />
                  <YAxis domain={[0, 100]} tick={{ fill: '#64748b', fontSize: 10 }} />
                  <Tooltip 
                    contentStyle={{ backgroundColor: 'white', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '11px' }}
                    formatter={(value: any) => [`${value}%`, '종합 달성률']}
                  />
                  <Bar dataKey="rate" fill="#4f46e5" radius={[4, 4, 0, 0]} barSize={20} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-2xl shadow-3xs bg-white">
          <table className="w-full text-left border-collapse text-xs min-w-[950px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-bold uppercase tracking-wider">
                <th className="py-3 px-4 w-[80px] text-center">코드</th>
                <th className="py-3 px-4">사업장</th>
                <th className="py-3 px-4 w-[100px]">권역</th>
                <th className="py-3 px-4 w-[100px] text-center">목표 수</th>
                <th className="py-3 px-4 w-[130px] text-center">작성 상태</th>
                <th className="py-3 px-4 w-[130px] text-center">추진 상태</th>
                <th className="py-3 px-4 w-[110px] text-center">종합 달성률</th>
                <th className="py-3 px-4 w-[130px]">최종 수정자</th>
                <th className="py-3 px-4 w-[150px]">최종 수정일</th>
                <th className="py-3 px-4 w-[90px] text-center">동작</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {filteredData.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-400 font-bold">
                    검색 및 필터링 조건에 부합하는 사업장 현황 데이터가 없습니다.
                  </td>
                </tr>
              ) : (
                filteredData.map((d) => {
                  let badgeColor = "bg-slate-100 text-slate-600 border-slate-200";
                  let badgeLabel = "미등록";
                  
                  if (d.workflowStatus === 'draft') {
                    badgeColor = "bg-slate-50 text-slate-500 border-slate-200 font-semibold";
                    badgeLabel = "임시저장";
                  } else if (d.workflowStatus === 'submitted') {
                    badgeColor = "bg-amber-50 text-amber-700 border-amber-100 font-bold";
                    badgeLabel = "결재대기";
                  } else if (d.workflowStatus === 'returned') {
                    badgeColor = "bg-rose-50 text-rose-700 border-rose-100 font-bold animate-pulse";
                    badgeLabel = "반려됨";
                  } else if (d.workflowStatus === 'approved') {
                    badgeColor = "bg-indigo-50 text-indigo-700 border-indigo-100 font-bold";
                    badgeLabel = "목표승인";
                  } else if (d.workflowStatus === 'closed') {
                    badgeColor = "bg-emerald-50 text-emerald-700 border-emerald-100 font-bold";
                    badgeLabel = "연도마감";
                  }

                  let progressColor = "text-slate-400 bg-slate-50";
                  if (d.progressStatus === '정상추진') {
                    progressColor = "text-sky-700 bg-sky-50 border-sky-100 font-semibold";
                  } else if (d.progressStatus === '지연') {
                    progressColor = "text-amber-700 bg-amber-50 border-amber-200 font-bold animate-bounce";
                  } else if (d.progressStatus === '목표달성') {
                    progressColor = "text-emerald-700 bg-emerald-50 border-emerald-100 font-black";
                  }

                  return (
                    <tr key={d.workplace.id} className="hover:bg-slate-50/40 transition-colors">
                      <td className="py-3 px-4 font-mono font-bold text-slate-500 text-center">{d.workplace.id}</td>
                      <td className="py-3 px-4 font-black text-slate-900">{d.workplace.name}</td>
                      <td className="py-3 px-4 text-slate-500 font-medium">{d.workplace.region}</td>
                      <td className="py-3 px-4 font-bold text-slate-800 text-center">
                        {d.goalsCount > 0 ? `${d.goalsCount}개` : '-'}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className={`px-2 py-0.5 rounded-lg border text-[10.5px] ${badgeColor}`}>
                          {badgeLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className={`px-2 py-0.5 rounded-lg border text-[10.5px] ${progressColor}`}>
                          {d.progressStatus}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center font-mono font-black text-indigo-600">
                        {d.goalsCount > 0 ? `${d.overallRate}%` : '-'}
                      </td>
                      <td className="py-3 px-4 text-slate-500 truncate max-w-[120px]" title={d.lastUpdatedName}>
                        {d.lastUpdatedName}
                      </td>
                      <td className="py-3 px-4 text-slate-400 font-mono text-[11px]">
                        {d.lastUpdated ? d.lastUpdated.split('T')[0] : '-'}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <button
                          onClick={() => onSelectSite(d.workplace.id)}
                          className="px-2 py-1 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 border border-indigo-100 rounded-lg text-[10px] font-black transition cursor-pointer"
                        >
                          상세보기
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
