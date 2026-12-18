/**
 * @file ExecutiveDashboard.tsx
 * @description 경영진을 위한 안전보건 의사결정 지원 핵심 대시보드 컴포넌트입니다.
 *             실시간 위험지수 산정, 지연조치 추적, 고위험/반복 지적사항, 사고 연관성 교차 대조,
 *             자동 생성식 AI 요약 리포트(AI API 연동) 및 다차원 드릴다운 조회를 완벽하게 원스톱으로 지원합니다.
 *             모든 기능 호출 및 상호작용 단계에서 정밀 로그를 기록하며, Excel 추출 및 출력 전용 CSS(PDF)를 지원합니다.
 */

import { getCompanyName, getCompanyFileLabel } from '../config/companyBranding';
import React, { useMemo, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  ShieldAlert, TrendingUp, AlertTriangle, CheckCircle, Clock, Activity, 
  FileSpreadsheet, FileText, Sparkles, RefreshCw, Sliders, Wrench, 
  Layers, Search, Building2, User, PlusCircle, Trash2, Calendar, Download, Printer, ArrowUpDown, X,
  BarChart2, AlertCircle
} from 'lucide-react';
import { InspectionRecord, ImprovementAction, AccidentRecord, CurrentUser, ExecutiveRiskScore } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { AccidentAnalyticsPanel } from './accident/AccidentAnalyticsPanel';
import { ExecutiveReportPrintModal } from './executive/print/ExecutiveReportPrintModal';
import { APP_CONFIG, getGradeInfo, formatQuarterToDisplay } from '../config';
import { getSelectableQuarters } from '../utils/yearUtils';
import { getWorkplaces, isWorkplaceAvailableForYear } from '../data/workplaces';
import { getDefaultOperationQuarterStr, isSameQuarter } from '../utils/quarterUtils';
import { getSavedActions, saveActions, saveActionToRemote, syncActionsFromRemote, resolveImprovementActionScope } from '../utils/improvementSync';
import {
  isValidImprovementAction,
  getValidImprovementActions,
  isActionCompleted,
  isActionOverdue,
  formatActionStatusWithOverdue
} from '../utils/correctiveActionUtils';
import { getSavedAccidents, saveAccidentToRemote, bridgeLegacyAccidentDeductions } from '../utils/accidentService';
import { deduplicateAccidentsById, isCountableAccident } from '../utils/accidentUtils';
import { 
  calculateInspectionCompletionRate, 
  calculateOpenActionCount, 
  calculateOverdueActionCount, 
  calculateHighRiskDeficiencyCount, 
  calculateActionCompletionRate, 
  calculateAverageActionDays, 
  calculateRepeatDeficiencyRate, 
  calculateQuarterScoreChange, 
  calculateAccidentInspectionRelation, 
  calculateExecutiveRiskScore,
  extractEquipmentFromText
} from '../utils/executiveStats';
import {
  resolveInspectionScope,
  isQuestionApplicable,
  calculateApplicableQuarterScore,
  calculateSectionScoresByScope
} from '../utils/inspectionScope';
import { db, auth } from '../utils/firebase';
import { collection, getDocs, deleteDoc, doc } from 'firebase/firestore';
import WorkplaceScoreBarChart from './reports/WorkplaceScoreBarChart';
import { extractWorkplaceScores, calculateWorkplaceScoreStats } from '../utils/workplaceScoreUtils';

interface ExecutiveDashboardProps {
  currentUser: CurrentUser;
  inspections: InspectionRecord[];
}

/**
 * 경영진 대시보드는 현재 운영 대상 사업장만 KPI 집계에 포함합니다.
 * 운영종료/점검중지/숨김 사업장은 과거 기록은 보존하되 현재 KPI 분모/분자/필터에서 제외합니다.
 */
const isDashboardActiveWorkplace = (workplace: any, year: number): boolean => {
  if (!workplace) return true; // 레거시 미매칭 데이터는 기존 동작 보존
  return isWorkplaceAvailableForYear(workplace, year);
};

const findDashboardWorkplace = (siteId?: string, siteName?: string) =>
  getWorkplaces().find(w =>
    (siteId && w.id === siteId) ||
    (siteName && w.name === siteName)
  );

const isDashboardActiveSite = (siteId: string | undefined, siteName: string | undefined, year: number): boolean =>
  isDashboardActiveWorkplace(findDashboardWorkplace(siteId, siteName), year);

export default function ExecutiveDashboard({ currentUser, inspections }: ExecutiveDashboardProps) {
  // 1. 상태 선언 및 초기화
  const availableQuarters = useMemo(() => getSelectableQuarters(), []);
  const [selectedQuarter, setSelectedQuarter] = useState<string>(() => getDefaultOperationQuarterStr());
  const selectedDashboardYear = Number(selectedQuarter.match(/\d{4}/)?.[0] || new Date().getFullYear());
  const [selectedRegion, setSelectedRegion] = useState<string>('전체');
  const [selectedIndustry, setSelectedIndustry] = useState<string>('전체');
  const [selectedWorkplace, setSelectedWorkplace] = useState<string>('전체');
  
  // 데이터 동기화 관리
  const [actions, setActions] = useState<ImprovementAction[]>([]);
  const [accidents, setAccidents] = useState<AccidentRecord[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  
  // AI 요약 관련 상태
  const [aiSummary, setAiSummary] = useState<string>('');
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string>('');
  
  // 인쇄 전용 보고서 모달 상태
  const [isPrintModalOpen, setIsPrintModalOpen] = useState<boolean>(false);

  // 드릴다운 상세 조회 모달 상태
  const [drilldownData, setDrilldownData] = useState<{
    isOpen: boolean;
    title: string;
    siteName?: string;
    category?: string;
    items: any[];
  }>({ isOpen: false, title: '', items: [] });

  // 사고 등록용 모달 및 폼 상태 (관리자용)
  const [isAccidentModalOpen, setIsAccidentModalOpen] = useState<boolean>(false);
  const [newAccident, setNewAccident] = useState({
    siteId: '',
    accidentDate: new Date().toISOString().split('T')[0],
    accidentType: '끼임',
    severity: 'lostTime' as any,
    summary: '',
    injuryDescription: '',
    equipmentName: '',
  });

  // 테스트 데이터 활성화 여부 계산
  const isTestDataActive = useMemo(() => {
    return (
      actions.some(a => a.isTestData || a.dataSource === 'test' || a.id.startsWith('IMP_DEMO') || a.id.startsWith('OVD_')) ||
      accidents.some(a => a.isTestData || a.dataSource === 'test' || a.id.startsWith('ACC_DEMO'))
    );
  }, [actions, accidents]);

  // 테스트 데이터 소거 처리 함수
  const handleClearTestData = async () => {
    setIsSyncing(true);
    try {
      // Firestore DB에서 테스트 데이터 삭제 진행
      const actionsColl = collection(db, 'improvement_actions');
      const accidentsColl = collection(db, 'accidents');

      const actionsSnap = await getDocs(actionsColl);
      const accidentsSnap = await getDocs(accidentsColl);

      for (const d of actionsSnap.docs) {
        const data = d.data();
        if (data.isTestData || data.dataSource === 'test' || d.id.startsWith('IMP_DEMO') || d.id.startsWith('OVD_')) {
          await deleteDoc(doc(db, 'improvement_actions', d.id));
        }
      }

      for (const d of accidentsSnap.docs) {
        const data = d.data();
        if (data.isTestData || data.dataSource === 'test' || d.id.startsWith('ACC_DEMO')) {
          await deleteDoc(doc(db, 'accidents', d.id));
        }
      }

      // 로컬 스토리지 캐시 필터링 클렌징
      const rawAccidents = localStorage.getItem('safety_guardians_accident_records');
      if (rawAccidents) {
        const parsed = JSON.parse(rawAccidents);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter((a: any) => !a.isTestData && a.dataSource !== 'test' && !String(a.id).startsWith('ACC_DEMO'));
          localStorage.setItem('safety_guardians_accident_records', JSON.stringify(filtered));
        }
      }

      const scope = resolveImprovementActionScope(currentUser);
      const savedScopedActions = getSavedActions(scope);
      if (savedScopedActions.length > 0) {
        const filtered = savedScopedActions.filter((a: any) => !a.isTestData && a.dataSource !== 'test' && !String(a.id).startsWith('IMP_DEMO') && !String(a.id).startsWith('OVD_'));
        if (filtered.length !== savedScopedActions.length) {
          saveActions(filtered, scope);
        }
      }

      await loadLocalAndRemoteData();
      alert('테스트 시나리오 데이터가 완전히 소거되었습니다.');
    } catch (e) {
      console.error('Failed to clear test data:', e);
      alert('테스트 데이터 삭제 중 오류 발생: ' + e);
    } finally {
      setIsSyncing(false);
    }
  };

  const actionScope = resolveImprovementActionScope(currentUser);

  // 컴포넌트 마운트 시 운영 환경인 경우 테스트 데이터를 자동 소거 및 정제
  useEffect(() => {
    if (!(import.meta as any).env.DEV) {
      let changed = false;

      // 1. accidents 로컬 캐시 정제
      try {
        const rawAccidents = localStorage.getItem('safety_guardians_accident_records');
        if (rawAccidents) {
          const parsed = JSON.parse(rawAccidents);
          if (Array.isArray(parsed)) {
            const filtered = parsed.filter((a: any) => !a.isTestData && a.dataSource !== 'test' && !String(a.id).startsWith('ACC_DEMO'));
            if (filtered.length !== parsed.length) {
              localStorage.setItem('safety_guardians_accident_records', JSON.stringify(filtered));
              changed = true;
            }
          }
        }
      } catch (e) {
        console.error('Failed to sanitize accidents cache:', e);
      }

      // 2. actions 스코프 로컬 캐시 정제
      try {
        const currentScoped = getSavedActions(actionScope);
        if (currentScoped.length > 0) {
          const filtered = currentScoped.filter((a: any) => !a.isTestData && a.dataSource !== 'test' && !String(a.id).startsWith('IMP_DEMO') && !String(a.id).startsWith('OVD_'));
          if (filtered.length !== currentScoped.length) {
            saveActions(filtered, actionScope);
            changed = true;
          }
        }
      } catch (e) {
        console.error('Failed to sanitize actions cache:', e);
      }

      if (changed) {
        loadLocalAndRemoteData();
      }
    }
  }, [actionScope]);

  // 2. 마운트 및 사용자/스코프 변경 시 데이터 로드 및 브릿징 동기화
  useEffect(() => {
    logEvent('EXECUTIVE_DASHBOARD', 'Executive dashboard initialized.', { userId: currentUser.id, role: currentUser.role, actionScope });
    setActions([]);
    loadLocalAndRemoteData();
  }, [inspections, currentUser?.id, currentUser?.role, actionScope]);

  // 권한 기반 필터 통제 규칙 적용 (사업장 사용자 격리)
  const isSiteRole = currentUser.role === 'site';
  const assignedSiteName = currentUser.siteName || currentUser.workplaceName || '';

  useEffect(() => {
    if (isSiteRole && assignedSiteName) {
      logEvent('EXECUTIVE_DASHBOARD_SECURITY', 'Forcing workplace scope isolation for site user.', { assignedSiteName });
      setSelectedWorkplace(assignedSiteName);
      setSelectedRegion('전체');
      setSelectedIndustry('전체');
    }
  }, [isSiteRole, assignedSiteName]);

  // 관리자 화면에서 이미 선택된 사업장이 운영종료/점검중지/숨김 상태가 되면
  // 해당 사업장을 KPI 대상으로 유지하지 않고 자동으로 '전체'로 복귀시킵니다.
  useEffect(() => {
    if (isSiteRole || selectedWorkplace === '전체') return;
    const selected = getWorkplaces().find(w => w.name === selectedWorkplace || w.id === selectedWorkplace);
    if (selected && !isDashboardActiveWorkplace(selected, selectedDashboardYear)) {
      logEvent('EXECUTIVE_DASHBOARD_FILTER', 'Inactive workplace removed from dashboard selection.', {
        workplaceId: selected.id,
        workplaceName: selected.name,
        status: selected.status
      });
      setSelectedWorkplace('전체');
    }
  }, [isSiteRole, selectedWorkplace, inspections, selectedDashboardYear]);

  /**
   * 로컬 및 원격 데이터베이스의 개선조치 및 사고 정보를 읽어들입니다.
   */
  const loadLocalAndRemoteData = async () => {
    logFunctionCall('ExecutiveDashboard.loadLocalAndRemoteData', { actionScope });
    setIsSyncing(true);
    try {
      // 개선조치 로드 (스코프 전용 로컬 즉시 표시 후 원격 동기화 및 SSOT 정제)
      const localNormalized = getValidImprovementActions(getSavedActions(actionScope));
      setActions(localNormalized);
      try {
        const syncedActions = await syncActionsFromRemote(db, false, actionScope);
        setActions(getValidImprovementActions(syncedActions));
      } catch (actionSyncErr) {
        console.warn('ExecutiveDashboard remote action sync failed, using local SSOT:', actionSyncErr);
      }
      
      // 사고 기록 로드 및 레거시 점검 감점과의 자동 가교(Bridge) 진행
      const savedAccidents = getSavedAccidents();
      setAccidents(savedAccidents);
      
      if (inspections.length > 0) {
        await bridgeLegacyAccidentDeductions(db, inspections, currentUser.id);
        const refreshedAccidents = getSavedAccidents();
        setAccidents(refreshedAccidents);
      }
    } catch (e) {
      console.error('Failed to load dashboard supporting datasets:', e);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 데모 데이터 자동 생성 (테스트 시나리오 1 ~ 10 일괄 탑재)
   * 이 작업은 기존 데이터를 지우지 않고, 테스트 검증이 가능하도록 정합성 높은 시나리오 데이터를 신규 기입해줍니다.
   */
  const handleSeedScenarioData = async () => {
    logFunctionCall('ExecutiveDashboard.handleSeedScenarioData');
    if (!(import.meta as any).env.DEV) {
      alert('테스트 데이터 생성은 개발 환경(Development)에서만 허용됩니다.');
      return;
    }
    setIsSyncing(true);
    try {
      // 1. 테스트 시나리오용 신규 가상 사고 기록 생성
      const mockAccident1: AccidentRecord = {
        id: 'ACC_DEMO_01',
        siteId: 'W01',
        siteName: '1 제1사업장',
        accidentDate: '2026-04-15',
        accidentType: '끼임',
        severity: 'lostTime',
        summary: '컨베이어 벨트 구동부 회전축 손끼임 사고 발생',
        injuryDescription: '검지 골절 및 전치 4주 치료 요망',
        equipmentName: '벨트 컨베이어 (Conveyor)',
        createdAt: new Date().toISOString(),
        createdBy: currentUser.id,
        isTestData: true,
        dataSource: 'test'
      };

      const mockAccident2: AccidentRecord = {
        id: 'ACC_DEMO_02',
        siteId: 'W04',
        siteName: '4 제4사업장',
        accidentDate: '2026-05-10',
        accidentType: '추락',
        severity: 'fatal',
        summary: '시멘트 사일로 상부 점검 중 추락사고 (중대재해 발생)',
        injuryDescription: '고도 추락으로 인한 중대 사상 발생',
        equipmentName: '시멘트 사일로 (Silo)',
        createdAt: new Date().toISOString(),
        createdBy: currentUser.id,
        isTestData: true,
        dataSource: 'test'
      };

      // 2. 테스트 시나리오용 개선조치(Action Item) 9건 생성 (완료 5, 미조치 4, 취소 1)
      const mockActions: ImprovementAction[] = ([
        // 완료 5건
        {
          id: 'IMP_DEMO_01', inspectionId: 'INSP_DEMO', itemId: 'C01', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '안전보건관리체계', subDivision: '안전보건계획',
          question: '믹서 내부 청소 시 전원 차단 장치 설치 상태', selectedAnswer: '미흡',
          requirement: '믹서 잠금장치 키 보관함 개선 필요', status: '최종완료',
          assignee: '홍길동', dueDate: '2026-04-20', actionCompletedDate: '2026-04-18', finalCompletedDate: '2026-04-19',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        {
          id: 'IMP_DEMO_02', inspectionId: 'INSP_DEMO', itemId: 'C02', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '위험요인 파악 및 통제', subDivision: '동력전달시설',
          question: '컨베이어 롤러 안전 덮개 방호 가드 설치 유무', selectedAnswer: '미흡',
          requirement: '안전 가드 고정 볼트 유실 복구', status: '최종완료',
          assignee: '홍길동', dueDate: '2026-04-15', actionCompletedDate: '2026-04-12', finalCompletedDate: '2026-04-13',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        {
          id: 'IMP_DEMO_03', inspectionId: 'INSP_DEMO', itemId: 'C03', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '위험요인 파악 및 통제', subDivision: '하역 및 기계장비',
          question: '로더 안전벨트 정상 작동 및 감지 센서 정상화', selectedAnswer: '미흡',
          requirement: '센서 배선 단선 수리', status: '최종완료',
          assignee: '임꺽정', dueDate: '2026-04-10', actionCompletedDate: '2026-04-09', finalCompletedDate: '2026-04-09',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        {
          id: 'IMP_DEMO_04', inspectionId: 'INSP_DEMO', itemId: 'C04', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '안전보건관리체계', subDivision: '안전보건 교육',
          question: '신규 근로자 채용 시 특별안전 보건교육 이행 현황', selectedAnswer: '미흡',
          requirement: '누락 교육 이수증 첨부 등록', status: '최종완료',
          assignee: '유관순', dueDate: '2026-04-25', actionCompletedDate: '2026-04-20', finalCompletedDate: '2026-04-21',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        {
          id: 'IMP_DEMO_05', inspectionId: 'INSP_DEMO', itemId: 'C05', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '기타', subDivision: '안전관리자 업무',
          question: '안전 관리비 분기별 집행 현황 영수증 대조', selectedAnswer: '미흡',
          requirement: '집행 명세 조율 제출', status: '최종완료',
          assignee: '장보고', dueDate: '2026-04-30', actionCompletedDate: '2026-04-28', finalCompletedDate: '2026-04-29',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        // 미조치 4건
        {
          id: 'IMP_DEMO_06', inspectionId: 'INSP_DEMO', itemId: 'C06', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '위험요인 파악 및 통제', subDivision: '집진시설',
          question: '백필터 탈진 장비 차압 전압 측정 상태 및 분진 유출 여부', selectedAnswer: '미흡',
          requirement: '차압계 신품 교체 및 백필터 여과포 전면 보수 요구', status: '조치중',
          assignee: '홍길동', dueDate: '2026-05-30',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        {
          id: 'IMP_DEMO_07', inspectionId: 'INSP_DEMO', itemId: 'C07', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '위험요인 파악 및 통제', subDivision: '동력전달시설',
          question: '벨트 컴베이어 비상정지 스위치 풀코드선 텐션 이상 여부', selectedAnswer: '미흡',
          requirement: '풀코드 작동 인장선 전면 재포설', status: '접수',
          assignee: '', dueDate: '2026-06-15',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        // 기한초과 미조치 건 2건 (7일이하, 31일 이상)
        {
          id: 'IMP_DEMO_08', inspectionId: 'INSP_DEMO', itemId: 'C08', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '위험요인 파악 및 통제', subDivision: '저장 설비',
          question: '시멘트 사일로 벤트 필터 상단 과압 안전밸브 밀폐 확인', selectedAnswer: '미흡',
          requirement: '밸브 고착 제거 및 방청 크리닝', status: '기한초과',
          assignee: '홍길동', dueDate: '2026-07-07', // 7일 이하 지연 가정
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        {
          id: 'IMP_DEMO_09', inspectionId: 'INSP_DEMO', itemId: 'C09', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '위험요인 파악 및 통제', subDivision: '전기시설',
          question: '특고압 변전실 배전반 문 잠금 장치 시건 유무', selectedAnswer: '미흡',
          requirement: '접지선 부식 교체 및 이중 잠금장치 볼트화', status: '기한초과',
          assignee: '임꺽정', dueDate: '2026-05-15', // 31일 이상 장기 지연 가정
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        },
        // 취소 1건 (완전 계산 제외 대상)
        {
          id: 'IMP_DEMO_10', inspectionId: 'INSP_DEMO', itemId: 'C10', workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-05', quarter: '2026년 2분기', division: '기타', subDivision: '기타 시설',
          question: '야외 휴게소 지붕 비가림막 고정 여부', selectedAnswer: '미흡',
          requirement: '태풍 대비 로프 고정', status: '취소' as any,
          assignee: '장보고', dueDate: '2026-04-30',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: currentUser.id, updatedBy: currentUser.id,
          inspector: '안전보건 점검단'
        }
      ] as any[]).map(act => ({ ...act, isTestData: true, dataSource: 'test' }));

      // 기한초과 테스트 시나리오용 10건 세트 추가 (7일이하 2, 8~30일 5, 31일이상 3)
      const overdueScenarios: ImprovementAction[] = ([
        { id: 'OVD_01', dueDate: '2026-07-06', status: '기한초과', name: '7일이하 지연 1' },
        { id: 'OVD_02', dueDate: '2026-07-08', status: '기한초과', name: '7일이하 지연 2' },
        { id: 'OVD_03', dueDate: '2026-06-25', status: '기한초과', name: '8~30일 지연 1' },
        { id: 'OVD_04', dueDate: '2026-06-20', status: '기한초과', name: '8~30일 지연 2' },
        { id: 'OVD_05', dueDate: '2026-06-18', status: '기한초과', name: '8~30일 지연 3' },
        { id: 'OVD_06', dueDate: '2026-06-15', status: '기한초과', name: '8~30일 지연 4' },
        { id: 'OVD_07', dueDate: '2026-06-11', status: '기한초과', name: '8~30일 지연 5' },
        { id: 'OVD_08', dueDate: '2026-05-10', status: '기한초과', name: '31일이상 장기지연 1' },
        { id: 'OVD_09', dueDate: '2026-05-01', status: '기한초과', name: '31일이상 장기지연 2' },
        { id: 'OVD_10', dueDate: '2026-04-20', status: '기한초과', name: '31일이상 장기지연 3' },
      ] as any[]).map((ov, index) => {
        return {
          id: ov.id,
          inspectionId: 'INSP_OVD_STATION',
          itemId: `OVD_ITEM_${index}`,
          workplaceName: '1 제1사업장',
          inspectionDate: '2026-04-10',
          quarter: '2026년 2분기',
          division: '위험요인 파악 및 통제',
          subDivision: '동력설비',
          question: `지연 분석용 가상 결함 문항 (${ov.name})`,
          selectedAnswer: '미흡' as any,
          requirement: '즉각 개선 가이드 조치 요구',
          inspector: '안전부',
          status: ov.status as any,
          dueDate: ov.dueDate,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          createdBy: currentUser.id,
          updatedBy: currentUser.id,
          isTestData: true,
          dataSource: 'test'
        };
      }) as any[];

      // 원격 및 로컬 기입 연쇄 전개
      await saveAccidentToRemote(db, mockAccident1);
      await saveAccidentToRemote(db, mockAccident2);

      for (const act of [...mockActions, ...overdueScenarios]) {
        await saveActionToRemote(db, act, actionScope);
      }

      logEvent('EXECUTIVE_SEED', 'Successfully seeded all scenario evaluation datasets.');
      await loadLocalAndRemoteData();
      alert('테스트 시나리오용 10대 핵심 검증 데이터셋(사고 2건, 완료 5/미조치 4/취소 1 액션아이템, 구간별 지연 10건 등)이 성공적으로 복원/영속화되었습니다!');
    } catch (e) {
      console.error('Failed to seed testing data:', e);
      alert('데모 데이터 생성 중 에러 발생: ' + e);
    } finally {
      setIsSyncing(false);
    }
  };

  /**
   * 신규 사고 기록 수동 등록 처리 (관리자 특권)
   */
  const handleCreateAccident = async (e: React.FormEvent) => {
    e.preventDefault();
    logFunctionCall('ExecutiveDashboard.handleCreateAccident');
    if (!newAccident.siteId || !newAccident.summary) {
      alert('사업장 정보와 사고 요약 본문은 필수 입력입니다.');
      return;
    }

    const matchedWp = getWorkplaces().find(w => w.id === newAccident.siteId);
    
    // 신규 고유 ID 및 공통 유효성 통과용 기본값 탑재 (요구사항 9번, 12번 준수)
    const recordId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `acc_${Math.random().toString(36).substring(2, 15)}`;
    const record: AccidentRecord = {
      id: recordId,
      siteId: newAccident.siteId,
      siteName: matchedWp?.name || '미지정 공장',
      accidentDate: newAccident.accidentDate,
      accidentType: newAccident.accidentType,
      severity: newAccident.severity,
      summary: newAccident.summary,
      injuryDescription: newAccident.injuryDescription || '수동 간이 등록',
      equipmentName: newAccident.equipmentName || extractEquipmentFromText(newAccident.summary) || '공정 범용시설',
      createdAt: new Date().toISOString(),
      createdBy: currentUser.id,
      
      // 공통 검증 및 컬렉션 정합성 유지를 위한 필드값 매핑
      victimType: 'employee',
      victimName: '수동 등록 재해자',
      accidentLocation: '공장 작업 구역',
      seriousAccidentStatus: newAccident.severity === 'serious' || newAccident.severity === 'fatal' ? 'yes' : 'no',
      absenceType: newAccident.severity === 'fatal' ? 'fatal' : newAccident.severity === 'serious' ? 'lost_time_30_plus' : newAccident.severity === 'lostTime' ? 'lost_time' : 'none',
      lostWorkDays: newAccident.severity === 'fatal' ? 30 : newAccident.severity === 'serious' ? 30 : newAccident.severity === 'lostTime' ? 4 : undefined,
      injuryBodyParts: [{ part: '손가락', side: 'none', detail: '간이 연동' }],
      injuryClassifications: ['other'],
      injuryClassificationOther: '수동 등록'
    };

    setIsSyncing(true);
    try {
      await saveAccidentToRemote(db, record);
      setIsAccidentModalOpen(false);
      setNewAccident({
        siteId: '',
        accidentDate: new Date().toISOString().split('T')[0],
        accidentType: '끼임',
        severity: 'lostTime',
        summary: '',
        injuryDescription: '',
        equipmentName: '',
      });
      await loadLocalAndRemoteData();
      logEvent('ACCIDENT_MANUAL_CREATE', 'Manual accident created successfully.', { recordId: record.id });
    } catch (error: any) {
      console.error('Manual accident creation failed:', error);
      const errMsg = error instanceof Error ? error.message : String(error);
      alert(`[대시보드 사고등록 실패] ${errMsg}\n\n입력한 사고 내용을 보존하고 있으니 네트워크 상태 확인 후 다시 시도해 주십시오.`);
    } finally {
      setIsSyncing(false);
    }
  };

  // 3. 필터링 로직 정의
  const filteredInspections = useMemo(() => {
    logFunctionCall('ExecutiveDashboard.filteredInspections');
    let list = Array.isArray(inspections) ? inspections : [];

    // 현재 운영 대상이 아닌 사업장의 과거 기록은 KPI 계산에서 제외
    list = list.filter(i => isDashboardActiveSite(i.workplaceId, i.workplaceName, selectedDashboardYear));
    
    // 분기 필터링
    if (selectedQuarter !== '전체') {
      list = list.filter(i => isSameQuarter(i.quarter, selectedQuarter));
    }
    
    // 권역 필터링
    if (selectedRegion !== '전체') {
      list = list.filter(i => {
        const wp = getWorkplaces().find(w => w.id === i.workplaceId || w.name === i.workplaceName);
        return wp?.region === selectedRegion;
      });
    }

    // 업종 필터링
    if (selectedIndustry !== '전체') {
      list = list.filter(i => {
        const wp = getWorkplaces().find(w => w.id === i.workplaceId || w.name === i.workplaceName);
        return wp?.industry === selectedIndustry;
      });
    }

    // 사업장 필터링
    if (selectedWorkplace !== '전체') {
      list = list.filter(i => i.workplaceName === selectedWorkplace || i.workplaceId === selectedWorkplace);
    }

    return list;
  }, [inspections, selectedQuarter, selectedRegion, selectedIndustry, selectedWorkplace]);

  const filteredActions = useMemo(() => {
    logFunctionCall('ExecutiveDashboard.filteredActions');
    let list = Array.isArray(actions) ? actions : [];

    // 현재 운영 대상이 아닌 사업장의 개선조치는 경영진 KPI에서 제외
    list = list.filter(a =>
      isDashboardActiveSite((a as any).workplaceId, a.workplaceName || a.canonicalWorkplaceName, selectedDashboardYear)
    );
    
    // 운영 환경(production, import.meta.env.DEV 가 false인 경우)에서는 테스트 데이터를 원천 필터링 차단
    if (!(import.meta as any).env.DEV) {
      list = list.filter(a => !a.isTestData && a.dataSource !== 'test' && !a.id.startsWith('IMP_DEMO') && !a.id.startsWith('OVD_'));
    }

    // 분기 필터링
    if (selectedQuarter !== '전체') {
      list = list.filter(a => isSameQuarter(a.quarter, selectedQuarter));
    }

    // 권역 필터링
    if (selectedRegion !== '전체') {
      list = list.filter(a => {
        const wp = getWorkplaces().find(w => w.name === a.workplaceName || w.id === (a as any).workplaceId);
        return wp?.region === selectedRegion;
      });
    }

    // 업종 필터링
    if (selectedIndustry !== '전체') {
      list = list.filter(a => {
        const wp = getWorkplaces().find(w => w.name === a.workplaceName || w.id === (a as any).workplaceId);
        return wp?.industry === selectedIndustry;
      });
    }

    // 사업장 필터링
    if (selectedWorkplace !== '전체') {
      list = list.filter(
        a =>
          a.workplaceName === selectedWorkplace ||
          a.canonicalWorkplaceName === selectedWorkplace ||
          (a as any).workplaceId === selectedWorkplace
      );
    }

    return list;
  }, [actions, selectedQuarter, selectedRegion, selectedIndustry, selectedWorkplace]);

  const filteredAccidents = useMemo(() => {
    logFunctionCall('ExecutiveDashboard.filteredAccidents');
    let list = Array.isArray(accidents) ? accidents : [];

    // 현재 운영 대상이 아닌 사업장의 사고 이력은 보존하되 현재 경영진 KPI에서는 제외
    list = list.filter(a => isDashboardActiveSite(a.siteId, a.siteName, selectedDashboardYear));

    // 운영 환경(production, import.meta.env.DEV 가 false인 경우)에서는 테스트 데이터를 원천 필터링 차단
    if (!(import.meta as any).env.DEV) {
      list = list.filter(a => !a.isTestData && a.dataSource !== 'test' && !a.id.startsWith('ACC_DEMO'));
    }

    // 중복 제거 및 가산 대상 필터링 적용 (공통 유틸리티)
    list = deduplicateAccidentsById(list).filter(isCountableAccident);

    // 분기별 필터링 (사고 발생일 기준 매핑)
    if (selectedQuarter !== '전체') {
      const match = selectedQuarter.match(/^(\d{4})년\s*(\d)분기$/);
      if (match) {
        const year = parseInt(match[1]);
        const qtr = parseInt(match[2]);
        const startMonth = (qtr - 1) * 3 + 1;
        const endMonth = qtr * 3;
        
        list = list.filter(a => {
          const dateObj = new Date(a.accidentDate);
          if (isNaN(dateObj.getTime())) return false;
          const y = dateObj.getFullYear();
          const m = dateObj.getMonth() + 1;
          return y === year && m >= startMonth && m <= endMonth;
        });
      }
    }

    // 권역 필터링
    if (selectedRegion !== '전체') {
      list = list.filter(a => {
        const wp = getWorkplaces().find(w => w.id === a.siteId || w.name === a.siteName);
        return wp?.region === selectedRegion;
      });
    }

    // 업종 필터링
    if (selectedIndustry !== '전체') {
      list = list.filter(a => {
        const wp = getWorkplaces().find(w => w.id === a.siteId || w.name === a.siteName);
        return wp?.industry === selectedIndustry;
      });
    }

    // 사업장 필터링
    if (selectedWorkplace !== '전체') {
      list = list.filter(a => a.siteName === selectedWorkplace || a.siteId === selectedWorkplace);
    }

    return list;
  }, [accidents, selectedQuarter, selectedRegion, selectedIndustry, selectedWorkplace]);

  // 4. 연산 및 메트릭스 도출
  const metrics = useMemo(() => {
    logFunctionCall('ExecutiveDashboard.metricsCalculation');
    
    // 0. 선택된 분기 적용 Scope 동적 해결
    const currentScope = resolveInspectionScope(selectedQuarter, inspections);

    if ((import.meta as any).env?.DEV || typeof window !== 'undefined') {
      console.log('[DASHBOARD_RESULTS_FILTERED]', {
        selectedQuarter,
        selectedRegion,
        selectedIndustry,
        filteredInspectionsCount: filteredInspections.length,
        filteredActionsCount: filteredActions.length,
        filteredAccidentsCount: filteredAccidents.length
      });
      console.log('[DASHBOARD_ROLE_GRAPH_VISIBILITY]', {
        quarter: selectedQuarter,
        hasRoleBasedQuestions: currentScope.hasRoleBasedQuestions,
        applicableSectionIds: currentScope.applicableSectionIds
      });
    }

    // 대상 필터 내 현재 운영중인 유니크 사업장 수 구하기
    // 운영종료/점검중지/숨김 사업장은 완료율 분모에서 제외합니다.
    let targetSites = getWorkplaces().filter(w => isDashboardActiveWorkplace(w, selectedDashboardYear));
    if (selectedRegion !== '전체') targetSites = targetSites.filter(w => w.region === selectedRegion);
    if (selectedIndustry !== '전체') targetSites = targetSites.filter(w => w.industry === selectedIndustry);
    if (selectedWorkplace !== '전체') targetSites = targetSites.filter(w => w.name === selectedWorkplace || w.id === selectedWorkplace);
    
    const totalSitesCount = targetSites.length;

    // 점검 완료 사업장 수
    const completedInspections = filteredInspections.filter(i => i.status === '완료');
    const completedSitesCount = new Set(completedInspections.map(i => i.workplaceId)).size;

    // 1. 점검 완료율
    const completionRate = calculateInspectionCompletionRate(filteredInspections, totalSitesCount);

    // 2. 미조치 건수
    const openActionsCount = calculateOpenActionCount(filteredActions);

    // 3. 기한초과 세부 현황
    const overdueDetails = calculateOverdueActionCount(filteredActions);

    // 4. 고위험 지적 건수
    const highRiskDetails = calculateHighRiskDeficiencyCount(filteredInspections, filteredActions);

    // 5. 조치 완료율
    const actionCompletionRate = calculateActionCompletionRate(filteredActions);

    // 6. 평균 조치 소요일
    const averageActionDays = calculateAverageActionDays(filteredActions);

    // 7. 반복 미흡 지적률 및 건수
    const repeatDetails = calculateRepeatDeficiencyRate(filteredInspections);

    // 8. 사고 현황
    const accidentSitesCount = new Set(filteredAccidents.map(a => a.siteId)).size;
    const accidentsTotalCount = filteredAccidents.length;

    // 9. 사업장별 위험지수 랭킹 매트릭스 도출 (Scope 고려 동적 점수 적용)
    const siteRiskScores: ExecutiveRiskScore[] = [];
    completedInspections.forEach(ins => {
      // 해당 사업장의 조치목록 및 사고 추출
      const siteActions = filteredActions.filter(a => a.workplaceName === ins.workplaceName);
      const siteAccidents = filteredAccidents.filter(a => a.siteId === ins.workplaceId);
      
      const appScoreInfo = calculateApplicableQuarterScore(ins, currentScope);
      const adjustedIns = {
        ...ins,
        finalScore: appScoreInfo.score,
        maxPossibleScore: appScoreInfo.maxScore
      };

      const scoreObj = calculateExecutiveRiskScore(adjustedIns, siteActions, siteAccidents);
      siteRiskScores.push(scoreObj);
    });

    // 랭킹 오름/내림차순 정렬 (위험지수가 높은 순)
    const sortedRiskScores = [...siteRiskScores].sort((a, b) => b.totalRiskScore - a.totalRiskScore);

    // 10. 취약 설비/분야 집계
    const equipmentDefectCounts: Record<string, { total: number; open: number }> = {};

    filteredActions.forEach(a => {
      const eqName = extractEquipmentFromText(a.question) || extractEquipmentFromText(a.requirement) || '공정 일반요인';
      const stats = equipmentDefectCounts[eqName] || { total: 0, open: 0 };
      stats.total++;
      if (!isActionCompleted(a)) {
        stats.open++;
      }
      equipmentDefectCounts[eqName] = stats;
    });

    const vulnerableEquipments = Object.entries(equipmentDefectCounts)
      .map(([name, stat]) => ({ name, total: stat.total, open: stat.open }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);

    // 11. 전분기 비교 증감 분석
    const activeInspectionsForComparison = (Array.isArray(inspections) ? inspections : [])
      .filter(i => isDashboardActiveSite(i.workplaceId, i.workplaceName, selectedDashboardYear));
    const quarterComparison = calculateQuarterScoreChange(activeInspectionsForComparison, selectedQuarter);

    // 12. 사고-점검 상관 분석
    const accidentRelation = calculateAccidentInspectionRelation(filteredInspections, filteredActions);

    // 13. 평가영역별 점수 집계 (Scope 기반)
    const categoryTotals = {
      hazard: { totalScore: 0, totalMaxScore: 0, count: 0, isExcluded: !currentScope.applicableSectionIds.includes('hazardIdentificationAndControl') },
      system: { totalScore: 0, totalMaxScore: 0, count: 0, isExcluded: !currentScope.applicableSectionIds.includes('safetyManagementSystem') },
      officer: { totalScore: 0, totalMaxScore: 0, count: 0, isExcluded: !currentScope.applicableSectionIds.includes('safetyPolicyEvaluation') }
    };

    completedInspections.forEach(ins => {
      const secScores = calculateSectionScoresByScope(ins, currentScope);
      if (secScores.hazardIdentificationAndControl.score !== null) {
        categoryTotals.hazard.totalScore += secScores.hazardIdentificationAndControl.score;
        categoryTotals.hazard.totalMaxScore += secScores.hazardIdentificationAndControl.maxScore;
        categoryTotals.hazard.count++;
      }
      if (secScores.safetyManagementSystem.score !== null) {
        categoryTotals.system.totalScore += secScores.safetyManagementSystem.score;
        categoryTotals.system.totalMaxScore += secScores.safetyManagementSystem.maxScore;
        categoryTotals.system.count++;
      }
      if (secScores.safetyPolicyEvaluation.score !== null) {
        categoryTotals.officer.totalScore += secScores.safetyPolicyEvaluation.score;
        categoryTotals.officer.totalMaxScore += secScores.safetyPolicyEvaluation.maxScore;
        categoryTotals.officer.count++;
      }
    });

    const categoryAverages = {
      hazard: categoryTotals.hazard.isExcluded || categoryTotals.hazard.totalMaxScore === 0
        ? null
        : Math.round((categoryTotals.hazard.totalScore / categoryTotals.hazard.totalMaxScore) * 100 * 10) / 10,
      system: categoryTotals.system.isExcluded || categoryTotals.system.totalMaxScore === 0
        ? null
        : Math.round((categoryTotals.system.totalScore / categoryTotals.system.totalMaxScore) * 100 * 10) / 10,
      officer: categoryTotals.officer.isExcluded || categoryTotals.officer.totalMaxScore === 0
        ? null
        : Math.round((categoryTotals.officer.totalScore / categoryTotals.officer.totalMaxScore) * 100 * 10) / 10
    };

    // 사업장별 점검점수 내림차순 정렬 데이터 및 통계 산출
    const workplaceScores = extractWorkplaceScores(filteredInspections, selectedQuarter);
    const scoreStats = calculateWorkplaceScoreStats(workplaceScores);

    if ((import.meta as any).env?.DEV || typeof window !== 'undefined') {
      console.log('[DASHBOARD_CATEGORY_CALCULATED]', {
        quarter: selectedQuarter,
        categoryAverages,
        categoryTotals
      });
    }

    return {
      currentScope,
      workplaceScores,
      scoreStats,
      totalSitesCount,
      completedSitesCount,
      completionRate,
      openActionsCount,
      overdueCount: overdueDetails.totalOverdue,
      delayWithin7: overdueDetails.delayWithin7Days,
      delay8To30: overdueDetails.delay8To30Days,
      delay31Plus: overdueDetails.delay31PlusDays,
      totalHighRisk: highRiskDetails.totalHighRisk,
      openHighRisk: highRiskDetails.openHighRisk,
      actionCompletionRate,
      averageActionDays,
      repeatRate: repeatDetails.repeatRate,
      totalRepeatDeficiencies: repeatDetails.totalRepeatDeficiencies,
      repeatDeficienciesList: repeatDetails.repeatDeficienciesList,
      accidentSitesCount,
      accidentsTotalCount,
      sortedRiskScores,
      vulnerableEquipments,
      quarterComparison,
      accidentRelation,
      categoryAverages
    };
  }, [filteredInspections, filteredActions, filteredAccidents, selectedQuarter, selectedRegion, selectedIndustry, selectedWorkplace, inspections]);

  /**
   * AI API 연동을 통한 실시간 지능형 경영진 리포트(Executive Safety Briefing)를 비동기 인출합니다.
   */
  const handleGenerateAiSummary = async () => {
    logFunctionCall('ExecutiveDashboard.handleGenerateAiSummary');
    setIsAiLoading(true);
    setAiError('');
    setAiSummary('');

    // 백엔드 전달용 집계 스키마 포장
    const statsPayload = {
      completionRate: metrics.completionRate,
      completedSitesCount: metrics.completedSitesCount,
      totalSitesCount: metrics.totalSitesCount,
      openActionsCount: metrics.openActionsCount,
      overdueCount: metrics.overdueCount,
      delayWithin7: metrics.delayWithin7,
      delay8To30: metrics.delay8To30,
      delay31Plus: metrics.delay31Plus,
      totalHighRisk: metrics.totalHighRisk,
      openHighRisk: metrics.openHighRisk,
      averageActionDays: metrics.averageActionDays,
      repeatRate: metrics.repeatRate,
      topRiskSites: metrics.sortedRiskScores.slice(0, 5).map(s => ({
        siteName: s.siteName,
        riskScore: s.totalRiskScore,
        riskLevel: s.riskLevel
      })),
      vulnerableEquipments: metrics.vulnerableEquipments.slice(0, 5),
      avgAccidentSiteScore: metrics.accidentRelation.avgAccidentSiteScore,
      avgSafeSiteScore: metrics.accidentRelation.avgSafeSiteScore,
      accidentCorrelationSummary: metrics.accidentRelation.correlationSummary
    };

    const filterInfoPayload = {
      quarter: selectedQuarter,
      region: selectedRegion,
      industry: selectedIndustry
    };

    try {
      if (!auth.currentUser || auth.currentUser.isAnonymous) throw new Error('Google 계정으로 로그인한 후 AI 보고서를 생성해 주세요.');
      const token = await auth.currentUser.getIdToken();
      const response = await fetch('/api/executive-summary', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token
        },
        body: JSON.stringify({ stats: statsPayload, filterInfo: filterInfoPayload, companyName: getCompanyName('') })
      });

      const contentType = response.headers.get('content-type') || '';
      let data: any = null;

      if (contentType.includes('application/json')) {
        try {
          data = await response.json();
        } catch {
          data = null;
        }
      } else {
        const textBody = await response.text();
        if (response.status === 404) {
          throw new Error('AI 보고서 생성 API가 배포되지 않았습니다. (/api/executive-summary 404)');
        }
        throw new Error(`API 응답 형식 오류 (HTTP ${response.status}): ${textBody.slice(0, 100)}`);
      }

      if (!response.ok) {
        if (response.status === 404) {
          if (data?.code === 'AI_MODEL_ERROR' || data?.message?.includes('model')) {
            throw new Error('설정된 AI 모델을 찾을 수 없습니다.');
          }
          throw new Error('AI 보고서 생성 API가 배포되지 않았습니다.');
        } else if (response.status === 400) {
          throw new Error(data?.message || data?.error || '보고서 생성 요청 데이터가 올바르지 않습니다.');
        } else if (response.status === 401) {
          throw new Error(data?.message || data?.error || 'AI 인증정보가 유효하지 않습니다.');
        } else if (response.status === 403) {
          throw new Error(data?.message || data?.error || '현재 API 키에 AI 사용권한이 없습니다.');
        } else if (response.status === 429) {
          throw new Error(data?.message || data?.error || 'AI API 사용량 제한에 도달했습니다.');
        } else if (response.status === 503 && data?.code === 'AI_NOT_CONFIGURED') {
          throw new Error(data?.message || 'AI 기능이 설정되지 않았습니다. (AI_API_BASE_URL / AI_API_KEY 미설정)');
        } else if (response.status === 502 && data?.code === 'AI_MODEL_ERROR') {
          throw new Error('설정된 AI 모델을 찾을 수 없습니다.');
        } else {
          throw new Error(data?.message || data?.error || `서버 오류가 발생했습니다. (상태 코드: ${response.status})`);
        }
      }

      if (data?.error) {
        throw new Error(data.error);
      }
      if (data?.ok === false) {
        throw new Error(data.message || '경영진 요약을 도출하지 못했습니다.');
      }

      const generatedSummary = data?.summary || data?.report?.executiveSummary;
      if (!generatedSummary) {
        throw new Error('경영진 요약을 도출하지 못했습니다.');
      }

      setAiSummary(generatedSummary);
      logEvent('AI_SUMMARY_GENERATED', 'AI executive summary generated successfully.');
    } catch (err: any) {
      console.error('Failed to generate C-Level AI summary:', err);
      setAiError(err.message || '인식 장애 및 쿼터 부족으로 인하여 AI 브리핑을 완성하지 못했습니다.');
    } finally {
      setIsAiLoading(false);
    }
  };

  /**
   * C-Level 의사결정 대시보드 통계치를 파일 규격으로 다운로드합니다. (CSV 포맷)
   */
  const handleExportCsv = () => {
    logFunctionCall('ExecutiveDashboard.handleExportCsv');
    try {
      let csvContent = '\uFEFF'; // MS Excel 한글 깨짐 방지용 BOM 주입
      csvContent += '경영진 안전보건 의사결정 핵심 리포트\n';
      csvContent += `기간: ,${selectedQuarter}, 권역: ,${selectedRegion}, 업종: ,${selectedIndustry}\n\n`;
      
      csvContent += '1. 핵심 의사결정 지표 (KPI)\n';
      csvContent += '지표명,수치,비고\n';
      csvContent += `점검 완료율,${metrics.completionRate}%,(${metrics.completedSitesCount}/${metrics.totalSitesCount} 개소)\n`;
      csvContent += `미조치 개선 건수,${metrics.openActionsCount} 건,조치 이행 중\n`;
      csvContent += `기한 초과 건수,${metrics.overdueCount} 건,(7일이하: ${metrics.delayWithin7} | 8~30일: ${metrics.delay8To30} | 31일이상 장기지연: ${metrics.delay31Plus})\n`;
      csvContent += `고위험 미조치 건수,${metrics.openHighRisk} 건,(전체 고위험 지적: ${metrics.totalHighRisk} 건)\n`;
      csvContent += `개선조치 완료율,${metrics.actionCompletionRate}%,종결 및 제외분 반영\n`;
      csvContent += `평균 조치 소요일,${metrics.averageActionDays} 일,점검일 기준\n`;
      csvContent += `반복 지적 미흡률,${metrics.repeatRate}%,연속 미흡 발생 문항\n`;
      csvContent += `재해사고 통계,${metrics.accidentsTotalCount} 건,(발생 공장수: ${metrics.accidentSitesCount} 개소)\n\n`;

      csvContent += '2. 사업장별 종합 위험지수(Risk Index) 랭킹\n';
      csvContent += '순위,사업장명,고위험미조치점수,기한초과점수,반복미흡점수,점검점수위험도,완료율위험도,사고점수,평균소요일위험도,종합위험지수,위험등급\n';
      metrics.sortedRiskScores.forEach((s, idx) => {
        csvContent += `${idx + 1},${s.siteName},${s.highRiskOpenScore},${s.overdueScore},${s.repeatDeficiencyScore},${s.inspectionScoreRisk},${s.completionRateRisk},${s.accidentScore},${s.actionDurationScore},${s.totalRiskScore},${s.riskLevel.toUpperCase()}\n`;
      });

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${getCompanyFileLabel()}_경영진_안전보건_대시보드_${selectedQuarter}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      logEvent('EXECUTIVE_CSV_DOWNLOAD', 'Successfully downloaded dashboard CSV briefing.');
    } catch (e) {
      console.error('Failed to export dashboard CSV:', e);
    }
  };

  /**
   * 드릴다운 헬퍼: 사용자가 특정 데이터 셀 클릭 시 관련된 모든 세부 조치 문항을 모달 형식으로 즉각 도출합니다.
   */
  const handleOpenDrilldown = (title: string, items: any[], siteName?: string, category?: string) => {
    logFunctionCall('ExecutiveDashboard.handleOpenDrilldown', { title, count: items?.length });
    setDrilldownData({
      isOpen: true,
      title,
      siteName,
      category,
      items: items || []
    });
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 print:p-0" id="executive-dashboard-container">
      {isTestDataActive && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2.5 text-amber-900 font-black text-xs">
            <span className="flex h-2 w-2 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
            </span>
            <span>테스트 데이터 활성화됨(운영 통계 제외)</span>
          </div>
          {(import.meta as any).env.DEV && (
            <button
              onClick={handleClearTestData}
              disabled={isSyncing}
              className="text-[11px] bg-amber-100 text-amber-900 font-bold px-3 py-1.5 rounded-lg border border-amber-300 hover:bg-amber-200 transition duration-150 cursor-pointer disabled:opacity-50"
            >
              테스트 데이터 전면 소거
            </button>
          )}
        </div>
      )}

      {/* A. 상단 타이틀 헤더 및 출력 도구 레일 */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between border-b border-slate-200 pb-5 gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-slate-900 flex items-center gap-2">
            <ShieldAlert className="w-7 h-7 text-indigo-600 animate-pulse" />
            경영진 안전보건 핵심 대시보드
            <span className="text-xs bg-indigo-100 text-indigo-700 font-bold px-2 py-0.5 rounded-full">C-Level Control</span>
          </h1>
          <p className="text-xs text-slate-500 font-medium mt-1">
            실시간 사업장 위험지수, 연속 결함 추적, 재해사고 연관 분석 및 지능형 의사결정 브리핑 수립
          </p>
        </div>
        
        {/* 인플레이스 도구 배너 */}
        <div className="flex items-center gap-2 self-start md:self-center">
          {(import.meta as any).env.DEV && currentUser.role === 'admin' && (
            <button
              onClick={handleSeedScenarioData}
              className="flex items-center gap-1 text-[11px] bg-indigo-50 text-indigo-700 font-bold px-3 py-2 rounded-lg border border-indigo-200 hover:bg-indigo-100 transition duration-150"
              title="테스트 검증 1~10대 시나리오 자동 구축"
            >
              <RefreshCw className="w-3.5 h-3.5 animate-spin-slow" />
              데모 데이터 생성 (Seeding)
            </button>
          )}

          <button
            onClick={handleExportCsv}
            className="flex items-center gap-1 text-[11px] bg-emerald-50 text-emerald-700 font-bold px-3 py-2 rounded-lg border border-emerald-200 hover:bg-emerald-100 transition duration-150"
          >
            <Download className="w-3.5 h-3.5" />
            엑셀 출력 (CSV)
          </button>

          <button
            onClick={() => setIsPrintModalOpen(true)}
            className="flex items-center gap-1 text-[11px] bg-slate-100 text-slate-700 font-bold px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-200 transition duration-150"
          >
            <Printer className="w-3.5 h-3.5" />
            보고서 인쇄 (PDF)
          </button>
        </div>
      </div>

      {/* B. 다차원 통계 필터 컨트롤 패널 */}
      <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4" id="dashboard-filter-panel">
        <div className="flex items-center gap-2 mb-3 border-b border-slate-100 pb-2">
          <Sliders className="w-4 h-4 text-indigo-600" />
          <h2 className="text-xs font-black text-slate-800 tracking-tight">다차원 실시간 의사결정 필터링</h2>
        </div>
        
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          {/* 1. 분기 필터 */}
          <div className="space-y-1">
            <label className="font-semibold text-slate-500">점검 평가 시기(분기)</label>
            <select
              value={selectedQuarter}
              onChange={(e) => setSelectedQuarter(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium text-slate-800 focus:outline-none focus:border-indigo-500"
            >
              <option value="전체">전체 분기</option>
              {availableQuarters.map(qOpt => (
                <option key={qOpt} value={qOpt}>{qOpt}</option>
              ))}
            </select>
          </div>

          {/* 2. 권역 필터 */}
          <div className="space-y-1">
            <label className="font-semibold text-slate-500">사업장 소속 권역</label>
            <select
              value={selectedRegion}
              disabled={isSiteRole}
              onChange={(e) => setSelectedRegion(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium text-slate-800 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
            >
              <option value="전체">전체 권역</option>
              <option value="경인권역">경인권역</option>
              <option value="북부권역">북부권역</option>
              <option value="중부권역">중부권역</option>
              <option value="남부권역">남부권역</option>
            </select>
          </div>

          {/* 3. 업종 필터 */}
          <div className="space-y-1">
            <label className="font-semibold text-slate-500">세부 평가 업종</label>
            <select
              value={selectedIndustry}
              disabled={isSiteRole}
              onChange={(e) => setSelectedIndustry(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium text-slate-800 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
            >
              <option value="전체">전체 업종</option>
              {APP_CONFIG.INDUSTRIES.map(ind => (
                <option key={ind} value={ind}>{ind}</option>
              ))}
            </select>
          </div>

          {/* 4. 사업장 필터 */}
          <div className="space-y-1">
            <label className="font-semibold text-slate-500">단일 대상 사업장</label>
            <select
              value={selectedWorkplace}
              disabled={isSiteRole}
              onChange={(e) => setSelectedWorkplace(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium text-slate-800 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
            >
              <option value="전체">전체 사업장 ({getWorkplaces().filter(w => isDashboardActiveWorkplace(w, selectedDashboardYear)).length}개소)</option>
              {getWorkplaces()
                .filter(w => isDashboardActiveWorkplace(w, selectedDashboardYear))
                .filter(w => selectedRegion === '전체' || w.region === selectedRegion)
                .filter(w => selectedIndustry === '전체' || w.industry === selectedIndustry)
                .map(w => (
                  <option key={w.id} value={w.name}>{w.name}</option>
                ))}
            </select>
          </div>
        </div>
      </div>

      {/* C. 8대 핵심 KPI 계량 보드 (Bento Grid) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4" id="kpi-cards-grid">
        {/* KPI 1. 점검 완료율 */}
        <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">점검 완료율</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.completionRate}%</h3>
            </div>
            <div className="p-2 bg-indigo-50 rounded-lg text-indigo-600">
              <CheckCircle className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">완료 사업장 수</span>
            <span className="font-bold text-slate-800">{metrics.completedSitesCount} / {metrics.totalSitesCount} 개소</span>
          </div>
        </div>

        {/* KPI 2. 미조치 건수 */}
        <div 
          onClick={() => handleOpenDrilldown('전체 미조치 액션아이템 상세', filteredActions.filter(a => !isActionCompleted(a)))}
          className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden cursor-pointer hover:border-indigo-300 hover:shadow-sm transition"
        >
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">미조치 개선 건수</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.openActionsCount}건</h3>
            </div>
            <div className="p-2 bg-amber-50 rounded-lg text-amber-600">
              <Activity className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">조치 이행 중인 지적수</span>
            <span className="font-bold text-amber-600">추적 관리 중</span>
          </div>
        </div>

        {/* KPI 3. 기한초과 건수 (세부 지연구간 브레이크다운 적용) */}
        <div 
          onClick={() => handleOpenDrilldown('기한 초과 지연 액션아이템', filteredActions.filter(a => isActionOverdue(a)))}
          className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden cursor-pointer hover:border-rose-300 hover:shadow-sm transition col-span-2 lg:col-span-1"
        >
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">조치 기한초과</span>
              <div className="flex items-baseline gap-1.5">
                <h3 className="text-2xl font-black tracking-tight text-rose-600">{metrics.overdueCount}건</h3>
                {metrics.overdueCount > 0 && (
                  <span className="text-[10px] bg-rose-50 text-rose-700 font-bold px-1.5 py-0.5 rounded-full">지연 수립</span>
                )}
              </div>
            </div>
            <div className="p-2 bg-rose-50 rounded-lg text-rose-600">
              <Clock className="w-5 h-5" />
            </div>
          </div>
          
          <div className="mt-2.5 pt-2 border-t border-slate-100 grid grid-cols-3 gap-1 text-[9.5px] text-center">
            <div className="bg-slate-50 rounded-md py-1 border border-slate-100">
              <p className="text-slate-400 font-medium">≤7일 지연</p>
              <p className="font-black text-slate-800 mt-0.5">{metrics.delayWithin7}건</p>
            </div>
            <div className="bg-amber-50/50 rounded-md py-1 border border-amber-100">
              <p className="text-amber-600 font-medium">8~30일</p>
              <p className="font-black text-amber-700 mt-0.5">{metrics.delay8To30}건</p>
            </div>
            <div className="bg-rose-50/60 rounded-md py-1 border border-rose-100">
              <p className="text-rose-600 font-medium">≥31일 장기</p>
              <p className="font-black text-rose-700 mt-0.5">{metrics.delay31Plus}건</p>
            </div>
          </div>
        </div>

        {/* KPI 4. 고위험 미조치 건수 */}
        <div 
          onClick={() => handleOpenDrilldown('고위험 미조치 결함 상세', filteredActions.filter(a => !isActionCompleted(a) && (a.division === '위험요인 파악 및 통제' || ['추락','끼임','감전','질식','붕괴','화재','폭발'].some(k => a.question.includes(k)))))}
          className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden cursor-pointer hover:border-rose-300 hover:shadow-sm transition"
        >
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">고위험 미조치 건수</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.openHighRisk}건</h3>
            </div>
            <div className="p-2 bg-red-50 rounded-lg text-red-600">
              <ShieldAlert className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">전체 발생 고위험</span>
            <span className="font-bold text-slate-800">{metrics.totalHighRisk} 건 발견</span>
          </div>
        </div>

        {/* KPI 5. 개선조치 완료율 */}
        <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">개선조치 완료율</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.actionCompletionRate}%</h3>
            </div>
            <div className="p-2 bg-emerald-50 rounded-lg text-emerald-600">
              <TrendingUp className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">취소/중복건 제외</span>
            <span className="font-bold text-emerald-600">우수 이행 중</span>
          </div>
        </div>

        {/* KPI 6. 평균 조치 소요일 */}
        <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">평균 조치 소요일</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.averageActionDays}일</h3>
            </div>
            <div className="p-2 bg-slate-100 rounded-lg text-slate-600">
              <Calendar className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">점검 발생일 기준</span>
            <span className="font-bold text-slate-800">C-Level 권장 5일</span>
          </div>
        </div>

        {/* KPI 7. 반복 지적 미흡률 */}
        <div 
          onClick={() => handleOpenDrilldown('연속 반복 미흡 지적 목록', metrics.repeatDeficienciesList)}
          className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden cursor-pointer hover:border-orange-300 hover:shadow-sm transition"
        >
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">반복 지적 미흡률</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.repeatRate}%</h3>
            </div>
            <div className="p-2 bg-orange-50 rounded-lg text-orange-600">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">연속 2회 이상 미흡</span>
            <span className="font-bold text-orange-600">{metrics.totalRepeatDeficiencies} 건 포착</span>
          </div>
        </div>

        {/* KPI 8. 사고 발생 현황 */}
        <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-4 relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10.5px] font-bold text-slate-400 block tracking-tight uppercase">사고 발생 현황</span>
              <h3 className="text-2xl font-black tracking-tight text-slate-800">{metrics.accidentsTotalCount}건</h3>
            </div>
            <div className="p-2 bg-slate-50 rounded-lg text-slate-600 flex gap-1">
              {currentUser.role === 'admin' && (
                <button 
                  onClick={() => setIsAccidentModalOpen(true)}
                  className="p-1 hover:bg-slate-200 rounded text-slate-600 transition"
                  title="신규 재해사고 수동 등록"
                >
                  <PlusCircle className="w-4 h-4 text-indigo-600" />
                </button>
              )}
            </div>
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 flex justify-between items-center text-[10.5px]">
            <span className="text-slate-500">재해 발생 사업장 수</span>
            <span className="font-bold text-red-600">{metrics.accidentSitesCount} 개소</span>
          </div>
        </div>
      </div>

      {/* D. 경영진 핵심 요약 브리핑 Panel (AI AI Agent) */}
      <div className="bg-slate-900 text-white rounded-2xl shadow-md p-5 border border-slate-800 relative overflow-hidden" id="ai-briefing-section">
        {/* 장식용 은은한 그라디언트 라이트 */}
        <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-600/10 rounded-full filter blur-3xl pointer-events-none"></div>
        
        <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-400 animate-pulse" />
            <h2 className="text-sm font-black tracking-tight">AI 실시간 의사결정 전략 안전 리포트 (AI)</h2>
          </div>
          
          <button
            onClick={handleGenerateAiSummary}
            disabled={isAiLoading}
            className="flex items-center gap-1.5 text-xs bg-indigo-600 text-white font-bold px-3 py-1.5 rounded-lg hover:bg-indigo-500 active:bg-indigo-700 transition disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isAiLoading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {isAiLoading ? '브리핑 작성 중...' : '보고서 자동 작성'}
          </button>
        </div>

        {/* 보고서 출력부 */}
        <div className="text-slate-300 text-xs leading-relaxed space-y-3 min-h-[100px] flex flex-col justify-center">
          {isAiLoading ? (
            <div className="flex flex-col items-center justify-center py-6 gap-2">
              <div className="w-8 h-8 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin"></div>
              <p className="text-[11px] text-indigo-300 font-semibold animate-pulse">
                AI가 실시간 점검통계 및 취약설비 결함을 정밀 분석하여 중대재해 예방 보고서를 작성하는 중입니다...
              </p>
            </div>
          ) : aiError ? (
            <div className="bg-red-950/40 border border-red-900/60 rounded-xl p-3 text-red-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">보고서 생성 장애 발생</p>
                <p className="text-[10.5px] text-red-400 mt-1">{aiError}</p>
                <p className="text-[10px] text-slate-400 mt-2">※ 서버 환경변수 AI_API_BASE_URL / AI_API_KEY / AI_MODEL 설정을 확인해 주십시오. (AI는 선택 기능이며 미설정 시 다른 기능은 정상 동작합니다)</p>
              </div>
            </div>
          ) : aiSummary ? (
            <div className="bg-slate-950/60 rounded-xl p-4 border border-slate-800/80 font-medium text-slate-200 space-y-4 max-h-[350px] overflow-y-auto whitespace-pre-line leading-relaxed">
              {aiSummary}
            </div>
          ) : (
            <div className="text-center py-6 space-y-2">
              <p className="text-slate-400 font-medium">아직 수립된 실시간 AI 경영 안전 브리핑이 없습니다.</p>
              <p className="text-[10.5px] text-slate-500">우측 상단의 &apos;보고서 자동 작성&apos; 버튼을 터치하여 실시간 지능형 요약 리포트를 열람하십시오.</p>
            </div>
          )}
        </div>
      </div>

      {/* E. 사업장별 점검점수 현황 막대그래프 & 집계표 */}
      <WorkplaceScoreBarChart
        items={metrics.workplaceScores}
        stats={metrics.scoreStats}
        periodTitle={`${selectedQuarter} 정기 안전점검`}
        title="사업장별 점검점수 현황"
        subtitle="사업장 막대는 점수가 가장 높은 순(왼쪽→오른쪽)으로 정렬되며, 등급별 색상(우수/보통/미흡) 및 전분기 대비 점수 증감이 함께 표기됩니다."
        showTable={true}
        isPrintMode={false}
        onSelectWorkplace={(workplaceId) => {
          const matched = filteredActions.filter(a => a.workplaceId === workplaceId || a.workplaceName === workplaceId);
          const targetSite = getWorkplaces().find(w => w.id === workplaceId);
          handleOpenDrilldown(`[${targetSite?.name || workplaceId}] 사업장 개선조치 및 점검 상세`, matched, targetSite?.name || workplaceId);
        }}
      />

      {/* F. 통계 분석 섹션 - 이중 열 레이아웃 (bento grid) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* 좌측 7개 칼럼: 사업장별 위험지수 랭킹 및 반복미흡 */}
        <div className="lg:col-span-7 space-y-6">
          
          {/* 사업장 위험지수 랭킹 보드 */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Building2 className="w-5 h-5 text-indigo-600" />
                <h2 className="text-sm font-black text-slate-800 tracking-tight">전국 사업장 위험지수 (Risk Index) 평가 순위</h2>
              </div>
              <span className="text-[10.5px] text-slate-400 font-semibold">위험도가 높은 취약 공장 우선 도열</span>
            </div>

            {/* 테이블형 랭킹 */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="bg-slate-50 text-slate-400 font-bold border-b border-slate-100">
                    <th className="p-2.5 text-center">순위</th>
                    <th className="p-2.5">사업장명</th>
                    <th className="p-2.5 text-center">위험 지수</th>
                    <th className="p-2.5">등급 위험수준</th>
                    <th className="p-2.5 text-right">상세진단</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {metrics.sortedRiskScores.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-slate-400">
                        필터 조건에 부합하는 완료된 안전점검 기록이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    metrics.sortedRiskScores.map((s, idx) => {
                      let levelColor = 'bg-slate-100 text-slate-600';
                      let barColor = 'bg-slate-200';
                      if (s.riskLevel === 'critical') {
                        levelColor = 'bg-red-100 text-red-700 font-black';
                        barColor = 'bg-red-500';
                      } else if (s.riskLevel === 'high') {
                        levelColor = 'bg-orange-100 text-orange-700 font-bold';
                        barColor = 'bg-orange-500';
                      } else if (s.riskLevel === 'medium') {
                        levelColor = 'bg-amber-100 text-amber-700';
                        barColor = 'bg-amber-500';
                      } else {
                        levelColor = 'bg-emerald-100 text-emerald-700';
                        barColor = 'bg-emerald-500';
                      }

                      return (
                        <tr key={s.siteId} className="hover:bg-slate-50/50 transition">
                          <td className="p-2.5 text-center font-bold text-slate-400">{idx + 1}</td>
                          <td className="p-2.5 font-bold text-slate-700">{s.siteName}</td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-2">
                              <span className="font-bold text-slate-800 w-8">{s.totalRiskScore}</span>
                              <div className="w-16 bg-slate-100 h-1.5 rounded-full overflow-hidden hidden sm:block">
                                <div className={`h-full ${barColor}`} style={{ width: `${s.totalRiskScore}%` }}></div>
                              </div>
                            </div>
                          </td>
                          <td className="p-2.5">
                            <span className={`px-2 py-0.5 rounded text-[10px] uppercase ${levelColor}`}>
                              {s.riskLevel === 'critical' ? '매우 높음' : s.riskLevel === 'high' ? '높음' : s.riskLevel === 'medium' ? '보통' : '낮음'}
                            </span>
                          </td>
                          <td className="p-2.5 text-right">
                            <button
                              onClick={() => {
                                const siteActions = filteredActions.filter(a => a.workplaceName === s.siteName);
                                handleOpenDrilldown(`[${s.siteName}] 안전 개선 과제 드릴다운`, siteActions, s.siteName);
                              }}
                              className="text-[10px] text-indigo-600 hover:underline font-bold"
                            >
                              진단하기 &rarr;
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            
            <div className="mt-3 bg-slate-50 rounded-lg p-3 text-[10.5px] text-slate-500 leading-normal border border-slate-100">
              <p className="font-bold text-slate-700 mb-1">※ 경영진 위험지수(Risk Index) 산출 기준</p>
              고위험 미조치 건수(25%) + 기한초과 지연건수(20%) + 반복 미흡 지적률(15%) + 평가 점검성적 역산 위험도(15%) + 조치 미이행 완료율(10%) + 재해사고 강도(10%) + 평균 소요일 지연성(5%)을 다차원 종합 가중평가하여 도출합니다.
            </div>
          </div>

          {/* 반복 지적 미흡 항목 현황 */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Layers className="w-5 h-5 text-orange-600" />
                <h2 className="text-sm font-black text-slate-800 tracking-tight">고질적 반복 지적 미흡 리스트</h2>
              </div>
              <span className="text-[10px] bg-orange-50 text-orange-700 font-bold px-2 py-0.5 rounded-full">연속 미흡 추적</span>
            </div>

            <div className="max-h-[250px] overflow-y-auto space-y-2 text-xs">
              {metrics.repeatDeficienciesList.length === 0 ? (
                <div className="text-center py-6 text-slate-400">
                  동일 문항 연속 2회 연속 &apos;미흡&apos;이 발생한 사업장 결함이 없습니다. (안전 상태 양호)
                </div>
              ) : (
                metrics.repeatDeficienciesList.map((item) => (
                  <div key={item.id} className="bg-orange-50/40 rounded-lg p-3 border border-orange-100/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 hover:bg-orange-50 transition">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-orange-800 text-[10px] bg-orange-100 px-1.5 py-0.2 rounded">
                          {item.continuousCount}회 연속 미흡
                        </span>
                        <span className="font-bold text-slate-800">{item.siteName}</span>
                        <span className="text-slate-400">|</span>
                        <span className="text-slate-500 font-medium">{item.division} - {item.subDivision}</span>
                      </div>
                      <p className="text-slate-700 font-semibold">{item.question}</p>
                      <p className="text-[10px] text-slate-400">
                        기준 점검일: {item.currentDate} ({item.currentQuarter}) ↔ 직전 점검일: {item.prevDate} ({item.prevQuarter})
                      </p>
                    </div>
                    <span className="text-[10.5px] font-bold text-slate-500 bg-white border border-slate-200 px-2.5 py-1 rounded-md self-start sm:self-center">
                      설비: {item.equipmentName}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* 우측 5개 칼럼: 평가영역 득점율 현황, 취약 설비 및 분기Trend, 사고상관관계 */}
        <div className="lg:col-span-5 space-y-6">
          
          {/* 선택 분기 적용 평가영역 득점률 현황 카드 */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <BarChart2 className="w-5 h-5 text-indigo-600" />
                <h2 className="text-sm font-black text-slate-800 tracking-tight">적용 평가영역별 평균 득점률 ({selectedQuarter})</h2>
              </div>
              <span className="text-[10px] bg-indigo-50 text-indigo-700 font-bold px-2 py-0.5 rounded-full">
                적용 영역 {metrics.currentScope.applicableSectionIds.length}개
              </span>
            </div>

            <div className="space-y-4 text-xs">
              {/* 1. 위험요인 파악 및 통제 */}
              <div className="space-y-1">
                <div className="flex justify-between font-semibold">
                  <span className="text-slate-700 font-bold">1. 위험요인 파악 및 통제</span>
                  {metrics.categoryAverages.hazard !== null ? (
                    <span className="font-mono font-bold text-emerald-600">{metrics.categoryAverages.hazard}%</span>
                  ) : (
                    <span className="font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded text-[10px]">점검 제외</span>
                  )}
                </div>
                <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div 
                    className="h-full bg-emerald-500 rounded-full" 
                    style={{ width: `${metrics.categoryAverages.hazard || 0}%` }}
                  ></div>
                </div>
              </div>

              {/* 2. 안전보건관리체계 */}
              <div className="space-y-1">
                <div className="flex justify-between font-semibold">
                  <span className="text-slate-700 font-bold">2. 안전보건관리체계</span>
                  {metrics.categoryAverages.system !== null ? (
                    <span className="font-mono font-bold text-indigo-600">{metrics.categoryAverages.system}%</span>
                  ) : (
                    <span className="font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded text-[10px]">점검 제외</span>
                  )}
                </div>
                <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div 
                    className="h-full bg-indigo-500 rounded-full" 
                    style={{ width: `${metrics.categoryAverages.system || 0}%` }}
                  ></div>
                </div>
              </div>

              {/* 3. 직책자별 평가항목 / 안전보건방침 평가 */}
              <div className="space-y-1">
                <div className="flex justify-between font-semibold">
                  <span className="text-slate-700 font-bold">3. 직책자별 평가항목 (안전보건방침)</span>
                  {metrics.categoryAverages.officer !== null ? (
                    <span className="font-mono font-bold text-amber-600">{metrics.categoryAverages.officer}%</span>
                  ) : (
                    <span className="font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded text-[10px]">점검 제외</span>
                  )}
                </div>
                <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div 
                    className="h-full bg-amber-500 rounded-full" 
                    style={{ width: `${metrics.categoryAverages.officer || 0}%` }}
                  ></div>
                </div>
              </div>

              {/* 직책자 평가항목 미포함 안내 메시지 */}
              {!metrics.currentScope.hasRoleBasedQuestions && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] text-slate-600 flex items-start gap-2 mt-2">
                  <AlertCircle className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-slate-800">이번 분기 점검에는 직책자별 평가항목이 없습니다.</p>
                    <p className="text-[10px] text-slate-500 mt-0.5">
                      {selectedQuarter} 정기점검 계획 기준, 직책자 관련 그래프 및 평가 점수는 집계에서 제외되었습니다.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
          
          {/* 취약 설비 및 위험 공정 분야 분석 */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <Wrench className="w-5 h-5 text-indigo-600" />
                <h2 className="text-sm font-black text-slate-800 tracking-tight">취약 설비 및 위험 분야 분석</h2>
              </div>
            </div>

            {/* 수평 막대 그래프 그리기 (SVG 기법으로 우수한 렌더링 속도 보장) */}
            <div className="space-y-3 text-xs">
              {metrics.vulnerableEquipments.length === 0 ? (
                <div className="text-center py-6 text-slate-400">
                  개선 조치 지적사항 내역이 비어있어 설비 분석이 불가합니다.
                </div>
              ) : (
                metrics.vulnerableEquipments.map((eq, idx) => {
                  const maxVal = Math.max(...metrics.vulnerableEquipments.map(e => e.total));
                  const pct = maxVal > 0 ? (eq.total / maxVal) * 100 : 0;

                  return (
                    <div key={eq.name} className="space-y-1">
                      <div className="flex justify-between font-semibold text-slate-600">
                        <span>{idx + 1}. {eq.name}</span>
                        <span className="font-bold text-slate-800">
                          {eq.total}건 지적 <span className="text-amber-600">({eq.open}건 진행중)</span>
                        </span>
                      </div>
                      <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden relative">
                        <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${pct}%` }}></div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 분기별 경영 점검점수 추이 (Quarter Comparison Table) */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-5 h-5 text-indigo-600" />
                <h2 className="text-sm font-black text-slate-800 tracking-tight">분기별 점검점수 등락 현황 (전분기 대비)</h2>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[220px] overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="bg-slate-50 text-slate-400 font-bold border-b border-slate-100">
                    <th className="p-2">사업장명</th>
                    <th className="p-2 text-center">직전 점수</th>
                    <th className="p-2 text-center">이번 점수</th>
                    <th className="p-2 text-center">증감치</th>
                    <th className="p-2 text-center">추세</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {metrics.quarterComparison.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-slate-400">
                        대조 비교 가능한 전기 점검점수가 누락되었습니다.
                      </td>
                    </tr>
                  ) : (
                    metrics.quarterComparison.map((comp) => {
                      let statusBadge = 'bg-slate-100 text-slate-600';
                      let trendText = '유지';
                      if (comp.status === '개선') {
                        statusBadge = 'bg-emerald-50 text-emerald-700 font-bold border border-emerald-100';
                        trendText = '▲ 개선';
                      } else if (comp.status === '악화') {
                        statusBadge = 'bg-rose-50 text-rose-700 font-bold border border-rose-100';
                        trendText = '▼ 악화';
                      }

                      return (
                        <tr key={comp.siteId} className="hover:bg-slate-50/50">
                          <td className="p-2 font-bold text-slate-700">{comp.siteName}</td>
                          <td className="p-2 text-center text-slate-500 font-medium">{comp.prevScore ?? '-'}점</td>
                          <td className="p-2 text-center text-slate-800 font-bold">{comp.currentScore}점</td>
                          <td className={`p-2 text-center font-black ${comp.variance > 0 ? 'text-emerald-600' : comp.variance < 0 ? 'text-rose-600' : 'text-slate-500'}`}>
                            {comp.variance > 0 ? `+${comp.variance}` : comp.variance}
                          </td>
                          <td className="p-2 text-center">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] ${statusBadge}`}>
                              {trendText}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 재해사고와 점검 결과 상관관계 분석 */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200/80 p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-red-600" />
                <h2 className="text-sm font-black text-slate-800 tracking-tight">재해사고 및 점검 결과 상관도 교차 분석</h2>
              </div>
            </div>

            {/* 비교 막대 (SVG 형태 시각화) */}
            <div className="space-y-4 text-xs font-medium">
              <p className="text-slate-500 text-[11px] leading-relaxed">
                {metrics.accidentRelation.correlationSummary}
              </p>

              <div className="grid grid-cols-2 gap-4 text-center">
                <div className="bg-red-50/40 rounded-xl p-3 border border-red-100">
                  <p className="text-red-700 font-bold text-[10.5px]">재해 사고 공장</p>
                  <p className="text-lg font-black text-red-700 mt-1">
                    {metrics.accidentRelation.avgAccidentSiteScore ? `${metrics.accidentRelation.avgAccidentSiteScore}점` : '자료 없음'}
                  </p>
                  <p className="text-[9px] text-slate-400 mt-0.5">점검 종합 평균</p>
                </div>
                
                <div className="bg-emerald-50/40 rounded-xl p-3 border border-emerald-100">
                  <p className="text-emerald-700 font-bold text-[10.5px]">무사고 보건공장</p>
                  <p className="text-lg font-black text-emerald-700 mt-1">
                    {metrics.accidentRelation.avgSafeSiteScore ? `${metrics.accidentRelation.avgSafeSiteScore}점` : '자료 없음'}
                  </p>
                  <p className="text-[9px] text-slate-400 mt-0.5">점검 종합 평균</p>
                </div>
              </div>
            </div>
          </div>

        </div>
      </div>

      {/* H. 재해사고 다차원 입체 통계 분석 패널 (Bento Grid) */}
      <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 p-5 mt-6">
        <AccidentAnalyticsPanel accidents={accidents} inspections={inspections} />
      </div>

      {/* F. 드릴다운 상세조회 모달 (AnimatePresence 컴포넌트 탑재) */}
      <AnimatePresence>
        {drilldownData.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden shadow-2xl border border-slate-100"
            >
              <div className="bg-slate-900 text-white p-4 flex justify-between items-center">
                <h3 className="font-black text-sm tracking-tight flex items-center gap-2">
                  <Search className="w-5 h-5 text-indigo-400" />
                  {drilldownData.title}
                  <span className="text-xs bg-slate-800 text-indigo-300 font-bold px-2 py-0.5 rounded-full">
                    {drilldownData.items.length}건
                  </span>
                </h3>
                <button 
                  onClick={() => setDrilldownData({ isOpen: false, title: '', items: [] })}
                  className="p-1 hover:bg-slate-800 rounded transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* 모달 본문 리스트 */}
              <div className="p-5 overflow-y-auto flex-1 space-y-3 text-xs">
                {drilldownData.items.length === 0 ? (
                  <p className="text-center py-12 text-slate-400 font-medium">조회된 세부 개선 사항이 없습니다.</p>
                ) : (
                  drilldownData.items.map((item, idx) => {
                    const completed = isActionCompleted(item);
                    const overdue = isActionOverdue(item);
                    const badgeLabel = formatActionStatusWithOverdue(item.status, overdue);

                    let statusColor = 'bg-slate-100 text-slate-700';
                    if (completed) statusColor = 'bg-emerald-100 text-emerald-800 font-semibold';
                    else if (item.status === '검토중' && overdue) statusColor = 'bg-amber-100 text-rose-800 border border-rose-300 font-bold';
                    else if (overdue || item.status === '기한초과') statusColor = 'bg-red-100 text-red-800 font-bold animate-pulse';
                    else if (item.status === '조치중') statusColor = 'bg-indigo-100 text-indigo-800';
                    else if (item.status === '검토중') statusColor = 'bg-amber-100 text-amber-800';

                    return (
                      <div key={item.id || idx} className="border border-slate-150 rounded-xl p-3.5 space-y-2 hover:bg-slate-50 transition">
                        <div className="flex justify-between items-center flex-wrap gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-slate-400">#{idx + 1}</span>
                            <span className="font-black text-slate-700">{item.workplaceName || item.siteName}</span>
                            <span className="text-slate-300">|</span>
                            <span className="text-slate-500 font-medium">{item.division} - {item.subDivision}</span>
                          </div>
                          <span className={`px-2 py-0.5 rounded text-[10px] ${statusColor}`}>
                            {badgeLabel}
                          </span>
                        </div>
                        <p className="text-slate-800 font-bold text-[12px]">{item.question}</p>
                        <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-100 text-slate-600">
                          <p className="font-bold text-slate-500 text-[10px]">■ 지적 및 요구사항</p>
                          <p className="mt-0.5 leading-relaxed">{item.requirement || '상세 내역 없음'}</p>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px] text-slate-500 pt-1">
                          <div>
                            <span className="font-semibold text-slate-400">담당자:</span> {item.assignee || '미지정'}
                          </div>
                          <div>
                            <span className="font-semibold text-slate-400">조치기한:</span> {item.dueDate || '미지정'}
                          </div>
                          <div>
                            <span className="font-semibold text-slate-400">소요기간:</span> {item.actionCompletedDate ? `${item.actionCompletedDate}` : '진행중'}
                          </div>
                          <div>
                            <span className="font-semibold text-slate-400">점검시기:</span> {item.quarter}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* G. 사고 기록 수동 등록 모달 */}
      <AnimatePresence>
        {isAccidentModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl border border-slate-100"
            >
              <div className="bg-slate-900 text-white p-4 flex justify-between items-center">
                <h3 className="font-black text-sm flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-indigo-400" />
                  재해사고 이력 신규 등록
                </h3>
                <button 
                  onClick={() => setIsAccidentModalOpen(false)}
                  className="p-1 hover:bg-slate-800 rounded transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleCreateAccident} className="p-5 space-y-4 text-xs">
                {/* 1. 사업장 선택 */}
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 block">사업장 선별</label>
                  <select
                    value={newAccident.siteId}
                    onChange={(e) => setNewAccident({ ...newAccident, siteId: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium"
                    required
                  >
                    <option value="">사업장을 선택해주십시오</option>
                    {getWorkplaces().map(w => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {/* 2. 발생 일자 */}
                  <div className="space-y-1">
                    <label className="font-bold text-slate-600 block">사고 발생 일자</label>
                    <input
                      type="date"
                      value={newAccident.accidentDate}
                      onChange={(e) => setNewAccident({ ...newAccident, accidentDate: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium"
                      required
                    />
                  </div>

                  {/* 3. 사고 유형 */}
                  <div className="space-y-1">
                    <label className="font-bold text-slate-600 block">사고 유형</label>
                    <select
                      value={newAccident.accidentType}
                      onChange={(e) => setNewAccident({ ...newAccident, accidentType: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium"
                    >
                      <option value="끼임">끼임 (협착)</option>
                      <option value="추락">추락 (떨어짐)</option>
                      <option value="감전">감전</option>
                      <option value="질식">질식/가스중독</option>
                      <option value="붕괴">붕괴/무너짐</option>
                      <option value="화재·폭발">화재·폭발</option>
                      <option value="기타">기타 산업재해</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {/* 4. 중대성 등급 */}
                  <div className="space-y-1">
                    <label className="font-bold text-slate-600 block">사고 중대성 등급</label>
                    <select
                      value={newAccident.severity}
                      onChange={(e) => setNewAccident({ ...newAccident, severity: e.target.value as any })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium"
                    >
                      <option value="minor">경미 사고 (Deduction 0)</option>
                      <option value="lostTime">휴업재해 4일 이상</option>
                      <option value="serious">휴업재해 30일 이상 (중대)</option>
                      <option value="fatal">중대 사상/사망 재해</option>
                    </select>
                  </div>

                  {/* 5. 핵심 연관 설비 */}
                  <div className="space-y-1">
                    <label className="font-bold text-slate-600 block">핵심 기인 설비</label>
                    <select
                      value={newAccident.equipmentName}
                      onChange={(e) => setNewAccident({ ...newAccident, equipmentName: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium"
                    >
                      <option value="">설비 자동 분석 사용</option>
                      <option value="믹서 (Mixer)">믹서 (Mixer)</option>
                      <option value="벨트 컨베이어 (Conveyor)">벨트 컨베이어 (Conveyor)</option>
                      <option value="시멘트 사일로 (Silo)">시멘트 사일로 (Silo)</option>
                      <option value="백필터/집진기 (Bag Filter)">백필터/집진기 (Bag Filter)</option>
                      <option value="골재 호퍼/수조 (Hopper)">골재 호퍼/수조 (Hopper)</option>
                    </select>
                  </div>
                </div>

                {/* 6. 사고 개요 */}
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 block">사고 발생 개요</label>
                  <input
                    type="text"
                    value={newAccident.summary}
                    onChange={(e) => setNewAccident({ ...newAccident, summary: e.target.value })}
                    placeholder="예: 믹서 하부 고무 패드 수리 중 가동 오작동에 의한 충돌"
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium"
                    required
                  />
                </div>

                {/* 7. 상해 내용 */}
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 block">상해 및 손상 내용</label>
                  <textarea
                    value={newAccident.injuryDescription}
                    onChange={(e) => setNewAccident({ ...newAccident, injuryDescription: e.target.value })}
                    placeholder="구체적인 가료 기간 및 재산적 손실 내역 기입"
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 font-medium h-16"
                  />
                </div>

                {/* 버튼 레일 */}
                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsAccidentModalOpen(false)}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold rounded-lg"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-lg"
                  >
                    등록 완료
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* H. 인쇄 전용 경영진 보고서 미리보기 모달 */}
      <ExecutiveReportPrintModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        quarter={selectedQuarter}
        selectedRegion={selectedRegion}
        selectedIndustry={selectedIndustry}
        metrics={metrics}
        inspections={filteredInspections}
        accidents={filteredAccidents}
        aiSummary={aiSummary}
      />
    </div>
  );
}
