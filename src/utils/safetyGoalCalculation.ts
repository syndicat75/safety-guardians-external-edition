import { SafetyHealthGoal, MonthlyResult } from '../types';

/**
 * 1-12월 월별 결과에 근거해 목표별 연간 누적/특성 실적값 및 달성률, 그리고 추진상태를 계산합니다.
 */
export function calculateGoalStats(goal: SafetyHealthGoal, currentMonth: number = new Date().getMonth() + 1): {
  annualActualValue: number;
  achievementRate: number;
  progressStatus: string;
} {
  const method = goal.calculationMethod;
  const target = goal.targetValue || 0;
  
  // 유효한 월별 실적 필터링
  const activeMonthly = goal.monthlyResults || [];
  
  let annualActualValue = 0;
  let achievementRate = 0;
  let progressStatus = '미작성';

  // 1. 연간 실적값 계산
  switch (method) {
    case 'cumulative': {
      // 누적형: 전체 실적의 합
      annualActualValue = activeMonthly.reduce((sum, r) => sum + (r.actualValue !== null ? r.actualValue : 0), 0);
      break;
    }
    case 'threshold': {
      // 기준점수 달성형: 가장 최근 입력된 실적값 사용
      const validActuals = activeMonthly
        .filter(r => r.actualValue !== null)
        .sort((a, b) => b.month - a.month);
      annualActualValue = validActuals.length > 0 ? (validActuals[0].actualValue ?? 0) : 0;
      break;
    }
    case 'zeroTarget': {
      // 제로 목표: 누적 사고 건수
      annualActualValue = activeMonthly.reduce((sum, r) => sum + (r.actualValue !== null ? r.actualValue : 0), 0);
      break;
    }
    case 'completion': {
      // 완료 여부형: 가장 최근 입력된 진행률(0~100)
      const validActuals = activeMonthly
        .filter(r => r.actualValue !== null)
        .sort((a, b) => b.month - a.month);
      annualActualValue = validActuals.length > 0 ? (validActuals[0].actualValue ?? 0) : 0;
      break;
    }
    case 'percentage': {
      // 비율형: 가장 최근 입력된 실제 비율 또는 평균 비율
      const validActuals = activeMonthly.filter(r => r.actualValue !== null);
      if (validActuals.length > 0) {
        // 평균 비율로 처리
        const sum = validActuals.reduce((s, r) => s + (r.actualValue ?? 0), 0);
        annualActualValue = Number((sum / validActuals.length).toFixed(1));
      } else {
        annualActualValue = 0;
      }
      break;
    }
    case 'manual': {
      // 직접 입력: 가장 최근 입력된 값 혹은 달성률
      const validActuals = activeMonthly
        .filter(r => r.actualValue !== null)
        .sort((a, b) => b.month - a.month);
      annualActualValue = validActuals.length > 0 ? (validActuals[0].actualValue ?? 0) : 0;
      break;
    }
    default:
      annualActualValue = 0;
  }

  // 2. 달성률 계산
  if (method === 'zeroTarget') {
    // 0건이면 100%, 1건 이상이면 0%
    achievementRate = annualActualValue === 0 ? 100 : 0;
  } else if (method === 'threshold') {
    if (target <= 0) {
      achievementRate = annualActualValue > 0 ? 100 : 0;
    } else {
      achievementRate = annualActualValue >= target ? 100 : Number(((annualActualValue / target) * 100).toFixed(1));
    }
  } else if (method === 'completion') {
    // 완료 여부형: 실적값 자체가 진행률(0~100)
    achievementRate = Math.max(0, Math.min(100, annualActualValue));
  } else if (method === 'manual') {
    // 수동: 입력값 자체가 달성률
    achievementRate = Math.max(0, Math.min(100, annualActualValue));
  } else {
    // cumulative, percentage
    if (target <= 0) {
      achievementRate = annualActualValue > 0 ? 100 : 0;
    } else {
      achievementRate = Number(((annualActualValue / target) * 100).toFixed(1));
    }
  }

  // 방어 코드
  if (isNaN(achievementRate) || !isFinite(achievementRate)) {
    achievementRate = 0;
  }
  achievementRate = Math.max(0, achievementRate); // 음수 방지

  // 3. 추진상태 자동 판정
  // 계획 수립 여부 검토
  const hasPlan = activeMonthly.some(r => r.planValue !== null || (r.planText && r.planText.trim() !== ''));
  const hasActual = activeMonthly.some(r => r.actualValue !== null);

  if (!hasPlan && !hasActual) {
    progressStatus = '미작성';
  } else if (hasPlan && !hasActual) {
    progressStatus = '계획수립';
  } else {
    // 실적이 있는 경우
    if (achievementRate >= 100) {
      progressStatus = '목표달성';
    } else {
      // 지연 여부 체크 (현재 월까지의 누적계획 vs 누적실적)
      if (method === 'zeroTarget') {
        progressStatus = annualActualValue > 0 ? '목표미달' : '정상추진';
      } else if (method === 'completion') {
        progressStatus = '정상추진'; // 완료형은 지연 판단 생략하거나 100미만이면 정상추진
      } else {
        // 누적형 및 비율형 지연 검토
        let cumulativePlan = 0;
        let cumulativeActual = 0;
        
        for (let m = 1; m <= Math.min(12, currentMonth); m++) {
          const row = activeMonthly.find(x => x.month === m);
          if (row) {
            cumulativePlan += row.planValue !== null ? row.planValue : 0;
            cumulativeActual += row.actualValue !== null ? row.actualValue : 0;
          }
        }

        if (cumulativeActual < cumulativePlan) {
          progressStatus = '지연';
        } else {
          progressStatus = '정상추진';
        }
      }
    }
  }

  return {
    annualActualValue,
    achievementRate,
    progressStatus
  };
}

/**
 * 전 사업장 종합 달성률 가중평균 계산
 */
export function calculateOverallRate(goals: SafetyHealthGoal[]): {
  overallRate: number;
  totalWeight: number;
  isWeightValid: boolean;
} {
  if (!goals || goals.length === 0) {
    return { overallRate: 0, totalWeight: 0, isWeightValid: true };
  }

  const validGoals = goals.filter(g => g.weight !== undefined);
  const totalWeight = goals.reduce((sum, g) => sum + (g.weight || 0), 0);
  const isWeightValid = totalWeight === 100;

  let weightedSum = 0;
  
  if (totalWeight > 0) {
    goals.forEach(goal => {
      // 종합 달성률 계산 시 최대 100%로 캡핑 적용
      const cappedRate = Math.min(100, goal.achievementRate || 0);
      weightedSum += cappedRate * (goal.weight || 0);
    });
    
    const overallRate = Number((weightedSum / totalWeight).toFixed(1));
    return {
      overallRate: isNaN(overallRate) ? 0 : overallRate,
      totalWeight,
      isWeightValid
    };
  } else {
    // 가중치가 모두 0이거나 미입력인 경우 균등배분
    goals.forEach(goal => {
      const cappedRate = Math.min(100, goal.achievementRate || 0);
      weightedSum += cappedRate;
    });
    
    const overallRate = Number((weightedSum / goals.length).toFixed(1));
    return {
      overallRate: isNaN(overallRate) ? 0 : overallRate,
      totalWeight: 0,
      isWeightValid: true
    };
  }
}
