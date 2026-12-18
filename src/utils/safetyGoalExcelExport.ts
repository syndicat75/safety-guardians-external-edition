/**
 * @file safetyGoalExcelExport.ts
 * @description 전 사업장 안전보건목표 Excel(.xlsx) 다중 시트 다운로드 생성 유틸리티 모듈입니다.
 * 
 * 시트 구성:
 * 1. Sheet 1: "전체 현황" (상단 핵심 KPI 요약 + 사업장별 현황 마스터 테이블)
 * 2. Sheet 2: "전체 목표" (29개 사업장의 전체 목표 통합 테이블)
 * 3. Sheet 3~31: 사업장별 개별 Sheet (01_제1사업장 ~ NN_제N사업장, 마스터 코드 순서)
 */

import * as XLSX from 'xlsx';
import { SafetyHealthGoalPlan, Workplace } from '../types';
import { WORKPLACES, isWorkplaceAvailableForYear } from '../data/workplaces';

export interface ExportSafetyGoalsOptions {
  year: number;
  plans: SafetyHealthGoalPlan[];
  workplaces?: Workplace[];
}

/**
 * 엑셀 시트 이름 유효성 검사 및 정규화
 * 엑셀 시트명은 31자 이하이며 : \ / ? * [ ] 문자를 사용할 수 없습니다.
 */
export function getSafeSheetName(wp: Workplace): string {
  const cleanName = (wp.name || '')
    .replace(/^\d+\s*/, '') // 앞자리 번호 제거 (예: "1 제1사업장" -> "제1사업장")
    .replace(/[:\\/?*\[\]]/g, '')
    .trim();

  // W01 -> 01, W29 -> 29
  const numPart = wp.id.replace(/^W0?/, '').padStart(2, '0');
  const candidate = `${numPart}_${cleanName}`.substring(0, 31);
  return candidate || wp.id;
}

/**
 * 작성 단계 레이블 변환
 */
export function getWorkflowStatusLabel(status: string | undefined): string {
  switch (status) {
    case 'draft': return '임시저장';
    case 'submitted': return '결재대기';
    case 'returned': return '반려됨';
    case 'approved': return '목표승인';
    case 'closed': return '연도마감';
    default: return '미등록';
  }
}

/**
 * 사업장 종합 추진상태 판정 (화면 SafetyGoalDashboard와 100% 동일)
 */
export function getPlanProgressStatus(plan: SafetyHealthGoalPlan | null | undefined): string {
  if (!plan || !plan.goals || plan.goals.length === 0) {
    return '미등록';
  }
  const goalStats = plan.goals.map(g => g.progressStatus);
  if (goalStats.includes('지연')) {
    return '지연';
  }
  if (goalStats.length > 0 && goalStats.every(s => s === '목표달성')) {
    return '목표달성';
  }
  return '정상추진';
}

/**
 * 29개 사업장 안전보건목표 Excel(.xlsx) 다중 시트 통합 생성 및 브라우저 다운로드
 */
export function exportSafetyGoalsToExcel({
  year,
  plans,
  workplaces = WORKPLACES
}: ExportSafetyGoalsOptions): { success: boolean; fileName: string; totalGoalsCount: number } {
  const yearWorkplaces = workplaces.filter(wp => isWorkplaceAvailableForYear(wp, year));

  // 1. 해당 연도 운영대상 사업장 기준으로 매핑 구조 생성
  const allStatusData = yearWorkplaces.map(wp => {
    const plan = plans.find(p => p.siteId === wp.id);
    const goalsCount = plan && plan.goals ? plan.goals.length : 0;
    const progressStatus = getPlanProgressStatus(plan);

    return {
      workplace: wp,
      plan: plan || null,
      goalsCount,
      workflowStatus: plan ? plan.workflowStatus : 'not_created',
      overallRate: plan ? plan.overallAchievementRate : 0,
      progressStatus,
      lastUpdated: plan ? plan.updatedAt : '',
      lastUpdatedName: plan ? plan.updatedByName : '-'
    };
  });

  // 2. 화면 상단 9가지 핵심 KPI 집계 (SafetyGoalDashboard.tsx의 kpis 계산 공식과 동일)
  const totalCount = yearWorkplaces.length;
  const registered = allStatusData.filter(d => d.goalsCount > 0);
  const registeredCount = registered.length;
  const unregisteredCount = totalCount - registeredCount;

  const submittedCount = allStatusData.filter(d => d.workflowStatus === 'submitted').length;
  const approvedCount = allStatusData.filter(d => d.workflowStatus === 'approved' || d.workflowStatus === 'closed').length;

  const rates = registered.map(d => d.overallRate);
  const avgRate = rates.length > 0 
    ? Number((rates.reduce((sum, r) => sum + r, 0) / rates.length).toFixed(1)) 
    : 0;

  const normalCount = allStatusData.filter(d => d.progressStatus === '정상추진').length;
  const delayedCount = allStatusData.filter(d => d.progressStatus === '지연').length;
  const achievedCount = allStatusData.filter(d => d.progressStatus === '목표달성').length;

  const now = new Date();
  const nowStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ` +
    `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  // ==========================================
  // [Sheet 1: 전체 현황]
  // ==========================================
  const overviewRows: any[][] = [
    [`[SAFETY GUARDIANS] ${year}년도 전국 사업장 안전보건목표 관리 현황`],
    [`회계연도: ${year}년도`, '', '', `출력일시: ${nowStr}`, '', '', '관리본부: 안전보건팀'],
    [],
    ['■ 핵심 현황 KPI 요약 지표'],
    [
      '전체 사업장', `${totalCount}개`,
      '목표 수립', `${registeredCount}개`,
      '목표 미수립', `${unregisteredCount}개`,
      '제출 완료', `${submittedCount}개`,
      '최종 승인', `${approvedCount}개`
    ],
    [
      '평균 달성률', `${avgRate}%`,
      '정상추진', `${normalCount}개`,
      '지연', `${delayedCount}개`,
      '목표달성', `${achievedCount}개`,
      '', ''
    ],
    [],
    [
      '사업장 코드',
      '사업장명',
      '권역',
      '회계연도',
      '목표 수',
      '작성 상태',
      '제출 상태',
      '추진 상태',
      '종합 달성률',
      '최종 수정자',
      '최종 수정일'
    ]
  ];

  allStatusData.forEach(d => {
    let submitLabel = '-';
    if (d.plan?.submittedAt || d.workflowStatus === 'submitted' || d.workflowStatus === 'approved' || d.workflowStatus === 'closed') {
      submitLabel = '제출완료';
    } else if (d.goalsCount > 0) {
      submitLabel = '미제출';
    }

    overviewRows.push([
      d.workplace.id,
      d.workplace.name,
      d.workplace.region,
      year,
      d.goalsCount > 0 ? d.goalsCount : 0,
      getWorkflowStatusLabel(d.workflowStatus),
      submitLabel,
      d.goalsCount > 0 ? d.progressStatus : '-',
      `${d.overallRate}%`,
      d.lastUpdatedName || '-',
      d.lastUpdated ? d.lastUpdated.substring(0, 10) : '-'
    ]);
  });

  const wsOverview = XLSX.utils.aoa_to_sheet(overviewRows);
  wsOverview['!autofilter'] = { ref: `A8:K${overviewRows.length}` };
  wsOverview['!views'] = [{ state: 'frozen', ySplit: 8 }];
  wsOverview['!cols'] = [
    { wch: 12 }, // 사업장 코드
    { wch: 18 }, // 사업장명
    { wch: 12 }, // 권역
    { wch: 10 }, // 회계연도
    { wch: 10 }, // 목표 수
    { wch: 14 }, // 작성 상태
    { wch: 12 }, // 제출 상태
    { wch: 12 }, // 추진 상태
    { wch: 14 }, // 종합 달성률
    { wch: 16 }, // 최종 수정자
    { wch: 14 }  // 최종 수정일
  ];

  // ==========================================
  // [Sheet 2: 전체 목표]
  // ==========================================
  const allGoalsRows: any[][] = [
    [
      '회계연도',
      '사업장 코드',
      '사업장명',
      '권역',
      '목표 순번',
      '안전보건 목표명',
      '지표명',
      '단위',
      '목표값',
      '현재 실적',
      '가중치(%)',
      '달성률(%)',
      '추진상태',
      '작성상태',
      '목표 수립일',
      '제출일',
      '승인일',
      '최종 수정자',
      '최종 수정일',
      '세부 추진계획',
      '실적/증빙 내용',
      '비고'
    ]
  ];

  let totalGoalsCounter = 0;

  yearWorkplaces.forEach(wp => {
    const plan = plans.find(p => p.siteId === wp.id);
    if (plan && plan.goals && plan.goals.length > 0) {
      // 사업장에서 설정한 순서(order) 보존
      const sortedGoals = [...plan.goals].sort((a, b) => (a.order || 0) - (b.order || 0));

      sortedGoals.forEach((goal, idx) => {
        totalGoalsCounter++;
        const tasksText = (goal.detailedTasks || [])
          .map(t => t.taskText)
          .filter(Boolean)
          .join('\n') || '-';

        const monthlyNotes = (goal.monthlyResults || [])
          .filter(m => m.actualValue !== null || m.progressNote || m.evidenceName)
          .map(m => {
            const parts = [];
            if (m.actualValue !== null) parts.push(`실적: ${m.actualValue}`);
            if (m.progressNote) parts.push(m.progressNote);
            if (m.evidenceName) parts.push(`증빙: ${m.evidenceName}`);
            return `${m.month}월 [${parts.join(', ')}]`;
          })
          .join('; ') || '-';

        allGoalsRows.push([
          year,
          wp.id,
          wp.name,
          wp.region,
          goal.order || (idx + 1),
          goal.goalText || '',
          goal.metricName || '',
          goal.unit || '',
          goal.targetValue ?? 0,
          goal.annualActualValue ?? 0,
          `${goal.weight ?? 0}%`,
          `${goal.achievementRate ?? 0}%`,
          goal.progressStatus || '정상추진',
          getWorkflowStatusLabel(plan.workflowStatus),
          plan.createdAt ? plan.createdAt.substring(0, 10) : '-',
          plan.submittedAt ? plan.submittedAt.substring(0, 10) : '-',
          plan.approvedAt ? plan.approvedAt.substring(0, 10) : '-',
          plan.updatedByName || '-',
          plan.updatedAt ? plan.updatedAt.substring(0, 10) : '-',
          tasksText,
          monthlyNotes,
          goal.remarks || goal.manualRateReason || '-'
        ]);
      });
    }
  });

  const wsAllGoals = XLSX.utils.aoa_to_sheet(allGoalsRows);
  if (allGoalsRows.length > 1) {
    wsAllGoals['!autofilter'] = { ref: `A1:V${allGoalsRows.length}` };
  }
  wsAllGoals['!views'] = [{ state: 'frozen', ySplit: 1 }];
  wsAllGoals['!cols'] = [
    { wch: 10 }, // 회계연도
    { wch: 12 }, // 사업장 코드
    { wch: 16 }, // 사업장명
    { wch: 12 }, // 권역
    { wch: 10 }, // 목표 순번
    { wch: 40 }, // 안전보건 목표명
    { wch: 25 }, // 지표명
    { wch: 10 }, // 단위
    { wch: 12 }, // 목표값
    { wch: 12 }, // 현재 실적
    { wch: 12 }, // 가중치(%)
    { wch: 12 }, // 달성률(%)
    { wch: 12 }, // 추진상태
    { wch: 12 }, // 작성상태
    { wch: 14 }, // 목표 수립일
    { wch: 14 }, // 제출일
    { wch: 14 }, // 승인일
    { wch: 14 }, // 최종 수정자
    { wch: 14 }, // 최종 수정일
    { wch: 45 }, // 세부 추진계획
    { wch: 40 }, // 실적/증빙 내용
    { wch: 25 }  // 비고
  ];

  // ==========================================
  // [Sheet 3~31: 사업장별 Sheet (29개)]
  // ==========================================
  const workplaceSheets: { name: string; sheet: XLSX.WorkSheet }[] = [];
  const usedSheetNames = new Set<string>();

  yearWorkplaces.forEach(wp => {
    let sheetName = getSafeSheetName(wp);
    if (usedSheetNames.has(sheetName)) {
      sheetName = `${sheetName}_${wp.id}`.substring(0, 31);
    }
    usedSheetNames.add(sheetName);

    const plan = plans.find(p => p.siteId === wp.id);
    const hasGoals = plan && plan.goals && plan.goals.length > 0;
    const weightSum = hasGoals ? plan.goals.reduce((s, g) => s + (g.weight || 0), 0) : 0;
    const weightSumLabel = hasGoals
      ? weightSum === 100
        ? '100%'
        : `${weightSum}% ⚠ (가중치 합계 불일치)`
      : '-';

    const siteRows: any[][] = [
      [`[${wp.name}] ${year}년도 안전보건목표 관리카드`],
      [
        '사업장 코드:', wp.id,
        '사업장명:', wp.name,
        '권역:', wp.region,
        '회계연도:', `${year}년도`
      ],
      [
        '작성 단계:', getWorkflowStatusLabel(plan?.workflowStatus),
        '종합 달성률:', `${plan?.overallAchievementRate ?? 0}%`,
        '가중치 합계:', weightSumLabel,
        '최종 수정일:', plan?.updatedAt ? plan.updatedAt.substring(0, 10) : '-'
      ],
      []
    ];

    if (!hasGoals) {
      siteRows.push([`${year}년도 안전보건목표 미등록 (등록된 목표가 없습니다)`]);
    } else {
      siteRows.push([
        '순번',
        '목표명',
        '지표',
        '단위',
        '목표값',
        '현재실적',
        '가중치',
        '달성률',
        '추진상태',
        '세부 추진계획',
        '실적/증빙',
        '비고'
      ]);

      const sorted = [...plan!.goals].sort((a, b) => (a.order || 0) - (b.order || 0));
      sorted.forEach((goal, idx) => {
        const tasks = (goal.detailedTasks || [])
          .map(t => t.taskText)
          .filter(Boolean)
          .join('\n') || '-';

        const monthlyNotes = (goal.monthlyResults || [])
          .filter(m => m.actualValue !== null || m.progressNote || m.evidenceName)
          .map(m => {
            const parts = [];
            if (m.actualValue !== null) parts.push(`실적: ${m.actualValue}`);
            if (m.progressNote) parts.push(m.progressNote);
            if (m.evidenceName) parts.push(`증빙: ${m.evidenceName}`);
            return `${m.month}월 [${parts.join(', ')}]`;
          })
          .join('; ') || '-';

        siteRows.push([
          goal.order || (idx + 1),
          goal.goalText || '',
          goal.metricName || '',
          goal.unit || '',
          goal.targetValue ?? 0,
          goal.annualActualValue ?? 0,
          `${goal.weight ?? 0}%`,
          `${goal.achievementRate ?? 0}%`,
          goal.progressStatus || '정상추진',
          tasks,
          monthlyNotes,
          goal.remarks || goal.manualRateReason || '-'
        ]);
      });

      // 합계 요약 행
      siteRows.push([
        '합계 / 종합평가',
        '-',
        '-',
        '-',
        '-',
        '-',
        `${weightSum}%`,
        `${plan!.overallAchievementRate ?? 0}%`,
        getPlanProgressStatus(plan),
        '-',
        '-',
        '-'
      ]);
    }

    const wsSite = XLSX.utils.aoa_to_sheet(siteRows);
    if (hasGoals) {
      wsSite['!views'] = [{ state: 'frozen', ySplit: 5 }];
    }
    wsSite['!cols'] = [
      { wch: 8 },  // 순번
      { wch: 38 }, // 목표명
      { wch: 22 }, // 지표
      { wch: 10 }, // 단위
      { wch: 12 }, // 목표값
      { wch: 12 }, // 현재실적
      { wch: 12 }, // 가중치
      { wch: 12 }, // 달성률
      { wch: 12 }, // 추진상태
      { wch: 40 }, // 세부 추진계획
      { wch: 35 }, // 실적/증빙
      { wch: 20 }  // 비고
    ];

    workplaceSheets.push({ name: sheetName, sheet: wsSite });
  });

  // ==========================================
  // [통합 Workbook 조립 및 파일 다운로드]
  // ==========================================
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsOverview, '전체 현황');
  XLSX.utils.book_append_sheet(wb, wsAllGoals, '전체 목표');
  workplaceSheets.forEach(({ name, sheet }) => {
    XLSX.utils.book_append_sheet(wb, sheet, name);
  });

  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([wbout], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  const fileName = `${year}_안전보건목표_전체사업장.xlsx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return {
    success: true,
    fileName,
    totalGoalsCount: totalGoalsCounter
  };
}
