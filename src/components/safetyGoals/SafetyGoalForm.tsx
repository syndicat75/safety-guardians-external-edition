import React, { useState, useMemo } from 'react';
import { SafetyHealthGoalPlan, SafetyHealthGoal, DetailedTask, MonthlyResult, CurrentUser } from '../../types';
import { Plus, Trash, ChevronDown, ChevronUp, Copy, Lock, Unlock, HelpCircle, Save, CheckCircle, ArrowLeftRight } from 'lucide-react';

interface SafetyGoalFormProps {
  plan: SafetyHealthGoalPlan;
  onChange: (updatedPlan: SafetyHealthGoalPlan) => void;
  currentUser: CurrentUser | null;
  readOnly: boolean;
}

export default function SafetyGoalForm({ plan, onChange, currentUser, readOnly }: SafetyGoalFormProps) {
  const [activeGoalId, setActiveGoalId] = useState<string | null>(null);
  const [mobileSelectedMonth, setMobileSelectedMonth] = useState<number>(1);

  const isApproved = plan.workflowStatus === 'approved';
  const isClosed = plan.workflowStatus === 'closed';

  // 가중치 합산 체크
  const weightSum = useMemo(() => {
    return (plan.goals || []).reduce((sum, g) => sum + (g.weight || 0), 0);
  }, [plan.goals]);

  // 1. 새 목표 추가
  const handleAddGoal = () => {
    if (readOnly || isApproved || isClosed) return;

    const newId = `goal_${Date.now()}`;
    const initialMonthlyResults: MonthlyResult[] = Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      planValue: null,
      actualValue: null,
      planText: '',
      actualText: '',
      progressNote: '',
      evidenceName: '',
      evidenceUrl: '',
      updatedAt: null,
      updatedByUid: null
    }));

    const newGoal: SafetyHealthGoal = {
      id: newId,
      order: (plan.goals || []).length + 1,
      goalText: '신규 안전보건목표',
      detailedTasks: [],
      metricName: '관리지표명',
      unit: '건',
      targetValue: 10,
      calculationMethod: 'cumulative',
      weight: 10,
      managerName: '',
      startMonth: 1,
      endMonth: 12,
      monthlyResults: initialMonthlyResults,
      annualActualValue: 0,
      achievementRate: 0,
      progressStatus: '미작성',
      remarks: ''
    };

    const updatedGoals = [...(plan.goals || []), newGoal];
    onChange({
      ...plan,
      goals: updatedGoals,
      totalGoalCount: updatedGoals.length
    });
    setActiveGoalId(newId);
  };

  // 2. 목표 삭제
  const handleDeleteGoal = (goalId: string) => {
    if (readOnly || isApproved || isClosed) return;
    if (!confirm('해당 안전보건목표를 삭제하시겠습니까?\n작성된 월별 계획 및 실적 자료도 함께 삭제됩니다.')) return;

    const filtered = (plan.goals || []).filter(g => g.id !== goalId);
    // 순서 정렬 순번 재정렬
    const reordered = filtered.map((g, idx) => ({
      ...g,
      order: idx + 1
    }));

    onChange({
      ...plan,
      goals: reordered,
      totalGoalCount: reordered.length
    });

    if (activeGoalId === goalId) {
      setActiveGoalId(null);
    }
  };

  // 3. 목표별 입력 필드 수정 제어
  const handleUpdateGoalField = (goalId: string, field: keyof SafetyHealthGoal, value: any) => {
    const updatedGoals = (plan.goals || []).map(g => {
      if (g.id !== goalId) return g;

      // 제로 목표는 정의상 연간 목표값이 반드시 0건입니다.
      // 산정방식 변경 순간 즉시 0으로 정규화하고, 이후 targetValue 직접 변경도 차단합니다.
      if (field === 'calculationMethod') {
        return {
          ...g,
          calculationMethod: value,
          targetValue: value === 'zeroTarget' ? 0 : g.targetValue
        };
      }

      if (field === 'targetValue' && g.calculationMethod === 'zeroTarget') {
        return { ...g, targetValue: 0 };
      }

      return { ...g, [field]: value };
    });
    onChange({ ...plan, goals: updatedGoals });
  };

  // 4. 세부과제 추가
  const handleAddDetailedTask = (goalId: string) => {
    if (readOnly || isApproved || isClosed) return;
    const taskText = prompt('추가할 세부수행과제 내용을 입력하세요:');
    if (!taskText || !taskText.trim()) return;

    const updatedGoals = (plan.goals || []).map(g => {
      if (g.id === goalId) {
        const tasks = g.detailedTasks || [];
        return {
          ...g,
          detailedTasks: [...tasks, { id: `task_${Date.now()}`, taskText: taskText.trim() }]
        };
      }
      return g;
    });
    onChange({ ...plan, goals: updatedGoals });
  };

  // 5. 세부과제 삭제
  const handleDeleteDetailedTask = (goalId: string, taskId: string) => {
    if (readOnly || isApproved || isClosed) return;
    const updatedGoals = (plan.goals || []).map(g => {
      if (g.id === goalId) {
        return {
          ...g,
          detailedTasks: (g.detailedTasks || []).filter(t => t.id !== taskId)
        };
      }
      return g;
    });
    onChange({ ...plan, goals: updatedGoals });
  };

  // 6. 월간 계획/실적 테이블 셀 업데이트
  const handleUpdateMonthlyCell = (
    goalId: string,
    monthNum: number,
    field: keyof MonthlyResult,
    value: any
  ) => {
    const updatedGoals = (plan.goals || []).map(g => {
      if (g.id === goalId) {
        const results = (g.monthlyResults || []).map(r => {
          if (r.month === monthNum) {
            return {
              ...r,
              [field]: value,
              updatedAt: new Date().toISOString(),
              updatedByUid: currentUser?.id || 'system'
            };
          }
          return r;
        });
        return { ...g, monthlyResults: results };
      }
      return g;
    });
    onChange({ ...plan, goals: updatedGoals });
  };

  // 순서 변경 위아래 지원
  const handleMoveGoal = (index: number, direction: 'up' | 'down') => {
    if (readOnly || isApproved || isClosed) return;
    const newGoals = [...(plan.goals || [])];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= newGoals.length) return;

    // 스왑
    const temp = newGoals[index];
    newGoals[index] = newGoals[targetIndex];
    newGoals[targetIndex] = temp;

    // order 필드 갱신
    const finalGoals = newGoals.map((g, idx) => ({
      ...g,
      order: idx + 1
    }));

    onChange({ ...plan, goals: finalGoals });
  };

  return (
    <div className="space-y-6" id="safety-goals-form">
      
      {/* 가중치 합계 및 정책 잠금 안내 배너 */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200/80">
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-xl text-xs font-black ${weightSum === 100 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800 animate-pulse'}`}>
            가중치 합계: {weightSum}%
          </div>
          {weightSum !== 100 && (
            <p className="text-[11px] text-amber-600 font-bold">
              ※ 각 목표의 가중치 합계가 100%가 되도록 조정해 주십시오. (현재 합: {weightSum}%)
            </p>
          )}
        </div>
        <div className="text-[11px] text-slate-500 font-medium flex items-center gap-1.5">
          {isApproved ? (
            <span className="flex items-center gap-1 bg-indigo-50 border border-indigo-100 px-2 py-1 rounded-lg text-indigo-700 font-black">
              <Lock className="w-3.5 h-3.5" />
              목표 및 계획 입력 잠금 (승인 상태이나 월별 실적, 증빙 및 추진내용 작성은 상시 오픈)
            </span>
          ) : isClosed ? (
            <span className="flex items-center gap-1 bg-rose-50 border border-rose-100 px-2 py-1 rounded-lg text-rose-700 font-black">
              <Lock className="w-3.5 h-3.5" />
              연도 마감 (전체 읽기 전용)
            </span>
          ) : (
            <span className="flex items-center gap-1 bg-emerald-50 border border-emerald-100 px-2 py-1 rounded-lg text-emerald-700 font-bold">
              <Unlock className="w-3.5 h-3.5" />
              목표 수립 및 계획 수정 가능
            </span>
          )}
        </div>
      </div>

      {/* 목표 리스트 (아코디언 형태 카드 목록) */}
      <div className="space-y-4">
        {(plan.goals || []).length === 0 ? (
          <div className="py-16 text-center border-2 border-dashed border-slate-200 rounded-3xl text-slate-400 font-bold">
            수립된 안전보건목표가 존재하지 않습니다. 상단 우측 혹은 하단에 있는 '목표 추가' 버튼을 눌러 목표 수립을 시작해 주세요.
          </div>
        ) : (
          plan.goals.map((goal, idx) => {
            const isOpen = activeGoalId === goal.id;
            
            // 승인 후 수정 불가 잠금 대상인가?
            const isTargetPlanLocked = isApproved || isClosed || readOnly;
            const isActualEditable = !isClosed && !readOnly; // 마감 전이거나 조회자가 아니면 상시 실적 기재 오픈

            return (
              <div 
                key={goal.id} 
                className={`border rounded-2xl bg-white shadow-3xs overflow-hidden transition-all ${
                  isOpen ? 'border-indigo-600 ring-1 ring-indigo-500/20' : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                {/* 카드 상단 헤더 영역 */}
                <div 
                  onClick={() => setActiveGoalId(isOpen ? null : goal.id)}
                  className="p-4 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50 cursor-pointer select-none"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-6 h-6 rounded-lg bg-slate-800 text-white font-mono font-black text-xs flex items-center justify-center shrink-0">
                      {goal.order}
                    </span>
                    <div>
                      <h4 className="text-xs font-black text-slate-900 leading-tight">
                        {goal.goalText || '안전보건목표명을 입력해주세요.'}
                      </h4>
                      <p className="text-[10.5px] text-slate-400 font-semibold mt-0.5">
                        지표: <strong className="text-slate-600">{goal.metricName || '관리지표'} ({goal.unit || '단위'})</strong> | 
                        목표값: <strong className="text-slate-600">{goal.calculationMethod === 'zeroTarget' ? 0 : goal.targetValue}</strong> | 
                        가중치: <strong className="text-slate-600">{goal.weight}%</strong> | 
                        달성률: <strong className="text-indigo-600">{goal.achievementRate}%</strong>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {/* 순서 변경 */}
                    {!isTargetPlanLocked && (
                      <div className="flex items-center gap-1 print:hidden" onClick={e => e.stopPropagation()}>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveGoal(idx, 'up')}
                          className="p-1 hover:bg-slate-200/80 rounded-sm disabled:opacity-30 text-slate-500 cursor-pointer"
                          title="위로 이동"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          disabled={idx === plan.goals.length - 1}
                          onClick={() => handleMoveGoal(idx, 'down')}
                          className="p-1 hover:bg-slate-200/80 rounded-sm disabled:opacity-30 text-slate-500 cursor-pointer"
                          title="아래로 이동"
                        >
                          ▼
                        </button>
                      </div>
                    )}

                    <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-black ${
                      goal.progressStatus === '목표달성' ? 'bg-emerald-50 text-emerald-700' :
                      goal.progressStatus === '지연' ? 'bg-amber-50 text-amber-700' :
                      'bg-slate-100 text-slate-600'
                    }`}>
                      {goal.progressStatus}
                    </span>

                    {!isTargetPlanLocked && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteGoal(goal.id);
                        }}
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition cursor-pointer"
                        title="안전목표 삭제"
                      >
                        <Trash className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {isOpen ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                  </div>
                </div>

                {/* 아코디언 바디 (목표 세부 편집 영역) */}
                {isOpen && (
                  <div className="p-5 border-t border-slate-100 space-y-6">
                    
                    {/* 기본 설정 메타 */}
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                      {/* 목표 문구 */}
                      <div className="md:col-span-2 space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">안전보건목표명</label>
                        <input
                          type="text"
                          value={goal.goalText}
                          disabled={isTargetPlanLocked}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'goalText', e.target.value)}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl font-bold disabled:bg-slate-50 disabled:text-slate-500 focus:outline-hidden focus:border-indigo-500"
                        />
                      </div>

                      {/* 관리지표 */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">관리지표명</label>
                        <input
                          type="text"
                          value={goal.metricName}
                          disabled={isTargetPlanLocked}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'metricName', e.target.value)}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl font-semibold disabled:bg-slate-50 disabled:text-slate-500 focus:outline-hidden focus:border-indigo-500"
                        />
                      </div>

                      {/* 단위 */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">측정단위</label>
                        <input
                          type="text"
                          value={goal.unit}
                          disabled={isTargetPlanLocked}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'unit', e.target.value)}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl font-medium focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-50"
                        />
                      </div>

                      {/* 산정 방식 */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">측정/산정방식 (Calculation)</label>
                        <select
                          value={goal.calculationMethod}
                          disabled={isTargetPlanLocked}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'calculationMethod', e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-xl font-bold focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-50"
                        >
                          <option value="cumulative">누적형 (교육/건수 점검 누계)</option>
                          <option value="threshold">기준점수 달성형 (목표값 이상시 100%)</option>
                          <option value="zeroTarget">제로 목표 (발생시 0%, 미발생 100%)</option>
                          <option value="completion">완료 여부형 (수행진행도 %)</option>
                          <option value="percentage">비율형 (참석율/이수율 비율)</option>
                          <option value="manual">정성적 수동 입력 (사유 필수)</option>
                        </select>
                      </div>

                      {/* 목표값 */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">연간 목표값 (정수)</label>
                        <input
                          type="number"
                          min={0}
                          value={goal.calculationMethod === 'zeroTarget' ? 0 : (goal.targetValue ?? 0)}
                          disabled={isTargetPlanLocked || goal.calculationMethod === 'zeroTarget'}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'targetValue', Math.max(0, parseInt(e.target.value) || 0))}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl font-mono font-bold focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-50"
                        />
                        {goal.calculationMethod === 'zeroTarget' && (
                          <p className="text-[9px] font-bold text-emerald-600">
                            제로 목표는 연간 목표값이 0으로 자동 고정됩니다.
                          </p>
                        )}
                      </div>

                      {/* 가중치 */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">가중치 (%)</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={goal.weight ?? 0}
                          disabled={isTargetPlanLocked}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'weight', Math.max(0, Math.min(100, parseInt(e.target.value) || 0)))}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl font-mono font-bold focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-50"
                        />
                      </div>

                      {/* 담당자 */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-slate-400 block">담당자</label>
                        <input
                          type="text"
                          placeholder="성명 기재"
                          value={goal.managerName || ''}
                          disabled={isClosed || readOnly}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'managerName', e.target.value)}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-xl font-semibold focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-50"
                        />
                      </div>
                    </div>

                    {/* 정성수동입력시 사유 */}
                    {goal.calculationMethod === 'manual' && (
                      <div className="p-3 bg-rose-50/50 rounded-xl border border-rose-100 space-y-1.5">
                        <label className="text-[10px] font-black text-rose-800 flex items-center gap-1">
                          <HelpCircle className="w-3.5 h-3.5" />
                          정성목표 수동 배점 사유 (필수기재)
                        </label>
                        <textarea
                          placeholder="수동 배점 계산식 적용 사유와 판단 근거를 상세히 기록해 주십시오."
                          value={goal.manualRateReason || ''}
                          disabled={isClosed || readOnly}
                          onChange={(e) => handleUpdateGoalField(goal.id, 'manualRateReason', e.target.value)}
                          rows={2}
                          className="w-full p-2.5 text-xs border border-slate-200 rounded-xl font-medium focus:outline-hidden bg-white focus:border-rose-500"
                        />
                      </div>
                    )}

                    {/* 세부 수행 과제 서브 항목 관리 */}
                    <div className="p-4 rounded-2xl border border-slate-100 bg-slate-50/30 space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                        <h5 className="text-[10.5px] font-black text-slate-600 uppercase tracking-wide">
                          ■ 세부수행과제 리스트 (상세 수행 단계)
                        </h5>
                        {!isTargetPlanLocked && (
                          <button
                            type="button"
                            onClick={() => handleAddDetailedTask(goal.id)}
                            className="text-[10px] font-black text-indigo-600 hover:text-indigo-800 flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            과제 단계 추가
                          </button>
                        )}
                      </div>

                      {(goal.detailedTasks || []).length === 0 ? (
                        <p className="text-[11px] text-slate-400 italic">등록된 세부과제가 아직 없습니다. 과제를 추가하여 목표 이행 단계를 명확히 해 주세요.</p>
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {(goal.detailedTasks || []).map((task) => (
                            <div key={task.id} className="flex items-center justify-between gap-2 p-2 bg-white rounded-xl border border-slate-100 shadow-3xs">
                              <span className="text-xs text-slate-700 font-semibold truncate select-none pl-1">
                                • {task.taskText}
                              </span>
                              {!isTargetPlanLocked && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteDetailedTask(goal.id, task.id)}
                                  className="p-1 hover:bg-slate-100 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer"
                                >
                                  <Trash className="w-3" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 월별 수립 및 실적 입력표 (가로 스크롤 가능형) */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h5 className="text-[10.5px] font-black text-slate-600 uppercase tracking-wide flex items-center gap-1">
                          <ArrowLeftRight className="w-3.5 h-3.5" />
                          ■ 월별 추진 일정 계획 및 실적 상세 표 (가로 스크롤 허용)
                        </h5>
                        <p className="text-[9px] text-slate-400 font-semibold hidden md:block">
                          ※ 계획(Plan)과 실적(Actual)은 숫자(정수)만 기재할 수 있습니다.
                        </p>
                      </div>

                      {/* PC 가로테이블 */}
                      <div className="hidden md:block overflow-x-auto border border-slate-200/60 rounded-xl shadow-3xs bg-white">
                        <table className="w-full text-center border-collapse text-xs min-w-[1200px]">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 font-bold text-slate-500">
                              <th className="py-2.5 px-3 w-[110px] border-r border-slate-200 bg-slate-50/80 sticky left-0 font-black z-10">구분</th>
                              {Array.from({ length: 12 }, (_, i) => (
                                <th key={i} className="py-2.5 px-2 border-r border-slate-200">{i + 1}월</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {/* 계획값 Row */}
                            <tr>
                              <td className="py-2 px-3 border-r border-slate-200 font-black bg-slate-50/50 text-slate-600 sticky left-0 z-10">
                                계획값 (Plan)
                              </td>
                              {Array.from({ length: 12 }, (_, i) => {
                                const m = i + 1;
                                const row = (goal.monthlyResults || []).find(r => r.month === m) || { planValue: null };
                                return (
                                  <td key={i} className="py-2 px-1 border-r border-slate-200 bg-white">
                                    <input
                                      type="number"
                                      min={0}
                                      value={row.planValue !== null && row.planValue !== undefined ? row.planValue : ''}
                                      disabled={isTargetPlanLocked}
                                      onChange={(e) => {
                                        const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value) || 0);
                                        handleUpdateMonthlyCell(goal.id, m, 'planValue', v);
                                      }}
                                      placeholder="-"
                                      className="w-full px-1 py-1 text-center font-mono font-bold border border-slate-100 rounded-md focus:outline-hidden focus:border-indigo-500 bg-slate-50/20 disabled:bg-slate-100 disabled:text-slate-400 text-slate-800"
                                    />
                                  </td>
                                );
                              })}
                            </tr>

                            {/* 실적값 Row */}
                            <tr>
                              <td className="py-2 px-3 border-r border-slate-200 font-black bg-slate-50/50 text-indigo-700 sticky left-0 z-10">
                                실적값 (Actual)
                              </td>
                              {Array.from({ length: 12 }, (_, i) => {
                                const m = i + 1;
                                const row = (goal.monthlyResults || []).find(r => r.month === m) || { actualValue: null };
                                return (
                                  <td key={i} className="py-2 px-1 border-r border-slate-200 bg-white">
                                    <input
                                      type="number"
                                      min={0}
                                      value={row.actualValue !== null && row.actualValue !== undefined ? row.actualValue : ''}
                                      disabled={!isActualEditable}
                                      onChange={(e) => {
                                        const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value) || 0);
                                        handleUpdateMonthlyCell(goal.id, m, 'actualValue', v);
                                      }}
                                      placeholder="-"
                                      className="w-full px-1 py-1 text-center font-mono font-black border border-slate-100 rounded-md focus:outline-hidden focus:border-indigo-500 bg-indigo-50/5 disabled:bg-slate-100 disabled:text-slate-400 text-indigo-600"
                                    />
                                  </td>
                                );
                              })}
                            </tr>

                            {/* 추진내용 및 비고 Row */}
                            <tr>
                              <td className="py-2 px-3 border-r border-slate-200 font-bold bg-slate-50/30 text-slate-500 sticky left-0 z-10">
                                추진내용 / 비고
                              </td>
                              {Array.from({ length: 12 }, (_, i) => {
                                const m = i + 1;
                                const row = (goal.monthlyResults || []).find(r => r.month === m) || { progressNote: '' };
                                return (
                                  <td key={i} className="py-1 px-1 border-r border-slate-200 bg-white">
                                    <input
                                      type="text"
                                      placeholder="비고 입력"
                                      value={row.progressNote || ''}
                                      disabled={!isActualEditable}
                                      onChange={(e) => handleUpdateMonthlyCell(goal.id, m, 'progressNote', e.target.value)}
                                      className="w-full px-1.5 py-1 text-[11px] text-slate-600 font-medium border border-slate-100 rounded-md focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-100"
                                    />
                                  </td>
                                );
                              })}
                            </tr>

                            {/* 증빙링크/명 Row */}
                            <tr>
                              <td className="py-2 px-3 border-r border-slate-200 font-bold bg-slate-50/30 text-slate-500 sticky left-0 z-10">
                                증빙자료명 / 링크
                              </td>
                              {Array.from({ length: 12 }, (_, i) => {
                                const m = i + 1;
                                const row = (goal.monthlyResults || []).find(r => r.month === m) || { evidenceName: '', evidenceUrl: '' };
                                return (
                                  <td key={i} className="py-1 px-1 border-r border-slate-200 bg-white space-y-1">
                                    <input
                                      type="text"
                                      placeholder="증빙 자료명"
                                      value={row.evidenceName || ''}
                                      disabled={!isActualEditable}
                                      onChange={(e) => handleUpdateMonthlyCell(goal.id, m, 'evidenceName', e.target.value)}
                                      className="w-full px-1.5 py-0.5 text-[10px] border border-slate-100 rounded-md focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-100"
                                    />
                                    <input
                                      type="text"
                                      placeholder="증빙 URL"
                                      value={row.evidenceUrl || ''}
                                      disabled={!isActualEditable}
                                      onChange={(e) => handleUpdateMonthlyCell(goal.id, m, 'evidenceUrl', e.target.value)}
                                      className="w-full px-1.5 py-0.5 text-[9px] border border-slate-100 rounded-md focus:outline-hidden focus:border-indigo-500 disabled:bg-slate-100 font-mono"
                                    />
                                  </td>
                                );
                              })}
                            </tr>
                          </tbody>
                        </table>
                      </div>

                      {/* 모바일 화면 아코디언 / 단일 월 제어 */}
                      <div className="md:hidden bg-slate-50/80 rounded-2xl p-4 border border-slate-200/60 space-y-3 print:hidden">
                        <div className="flex items-center justify-between">
                          <label className="text-[10.5px] font-black text-slate-500">조회 및 기재할 월 선택:</label>
                          <select
                            value={mobileSelectedMonth}
                            onChange={(e) => setMobileSelectedMonth(parseInt(e.target.value))}
                            className="bg-white border border-slate-200 rounded-lg py-1 px-2 text-xs font-bold focus:outline-hidden"
                          >
                            {Array.from({ length: 12 }, (_, i) => (
                              <option key={i} value={i + 1}>{i + 1}월 정보 입력</option>
                            ))}
                          </select>
                        </div>

                        {/* 선택된 월 카드 */}
                        {(() => {
                          const mRow = (goal.monthlyResults || []).find(r => r.month === mobileSelectedMonth) || {
                            planValue: null,
                            actualValue: null,
                            progressNote: '',
                            evidenceName: '',
                            evidenceUrl: ''
                          };

                          return (
                            <div className="bg-white rounded-xl p-3 border border-slate-100 shadow-3xs space-y-3">
                              <h6 className="text-xs font-black text-indigo-600 border-b border-slate-100 pb-1.5">{mobileSelectedMonth}월 세부 기재란</h6>
                              
                              <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400">계획값</label>
                                  <input
                                    type="number"
                                    min={0}
                                    value={mRow.planValue !== null && mRow.planValue !== undefined ? mRow.planValue : ''}
                                    disabled={isTargetPlanLocked}
                                    onChange={(e) => {
                                      const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value) || 0);
                                      handleUpdateMonthlyCell(goal.id, mobileSelectedMonth, 'planValue', v);
                                    }}
                                    placeholder="-"
                                    className="w-full px-2 py-1 text-center font-mono font-bold border border-slate-200 rounded-lg text-xs"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400">실적값</label>
                                  <input
                                    type="number"
                                    min={0}
                                    value={mRow.actualValue !== null && mRow.actualValue !== undefined ? mRow.actualValue : ''}
                                    disabled={!isActualEditable}
                                    onChange={(e) => {
                                      const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value) || 0);
                                      handleUpdateMonthlyCell(goal.id, mobileSelectedMonth, 'actualValue', v);
                                    }}
                                    placeholder="-"
                                    className="w-full px-2 py-1 text-center font-mono font-bold border border-slate-200 rounded-lg text-xs text-indigo-600"
                                  />
                                </div>
                              </div>

                              <div className="space-y-1">
                                <label className="text-[10px] font-bold text-slate-400">추진내용 및 비고</label>
                                <input
                                  type="text"
                                  placeholder="추진내역 간단 요약"
                                  value={mRow.progressNote || ''}
                                  disabled={!isActualEditable}
                                  onChange={(e) => handleUpdateMonthlyCell(goal.id, mobileSelectedMonth, 'progressNote', e.target.value)}
                                  className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-lg"
                                />
                              </div>

                              <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400">증빙자료명</label>
                                  <input
                                    type="text"
                                    placeholder="예: 수료증 사진"
                                    value={mRow.evidenceName || ''}
                                    disabled={!isActualEditable}
                                    onChange={(e) => handleUpdateMonthlyCell(goal.id, mobileSelectedMonth, 'evidenceName', e.target.value)}
                                    className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-lg"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400">증빙자료 URL</label>
                                  <input
                                    type="text"
                                    placeholder="https://..."
                                    value={mRow.evidenceUrl || ''}
                                    disabled={!isActualEditable}
                                    onChange={(e) => handleUpdateMonthlyCell(goal.id, mobileSelectedMonth, 'evidenceUrl', e.target.value)}
                                    className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-lg font-mono text-[10px]"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                    </div>

                    {/* 목표 추가 비고 */}
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-400 block">목표별 전체 추진대책 및 비고 요약</label>
                      <textarea
                        placeholder="이 목표를 달성하기 위한 구체적인 수립 방법, 현장 리소스 확보 대책 등을 요약해 주세요."
                        value={goal.remarks || ''}
                        disabled={isClosed || readOnly}
                        onChange={(e) => handleUpdateGoalField(goal.id, 'remarks', e.target.value)}
                        rows={2}
                        className="w-full p-2.5 text-xs border border-slate-200 rounded-xl font-medium focus:outline-hidden focus:border-indigo-500"
                      />
                    </div>

                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 새 목표 추가 퀵 버튼 */}
      {!readOnly && !isApproved && !isClosed && (
        <button
          type="button"
          onClick={handleAddGoal}
          className="w-full py-3.5 border-2 border-dashed border-indigo-200 hover:border-indigo-400 text-indigo-600 hover:text-indigo-800 rounded-2xl text-xs font-black flex items-center justify-center gap-1.5 transition cursor-pointer bg-indigo-50/10"
        >
          <Plus className="w-4 h-4" />
          신규 안전보건목표 수립 추가하기
        </button>
      )}

    </div>
  );
}
