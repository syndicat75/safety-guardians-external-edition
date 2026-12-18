/**
 * @file mockInspections.ts
 * @description (External Edition) 시뮬레이션 점검 데이터를 생성하지 않습니다.
 *             generateMockInspections()는 항상 빈 배열을 반환하며, 모든 점검 데이터는 실제 입력값만 사용합니다.
 */

import { InspectionRecord, ChecklistItem } from '../types';
import { WORKPLACES } from './workplaces';
import { APP_CONFIG } from '../config';
import { calculateDynamicMaxScore } from '../utils/scoreHelper';
import { logFunctionCall, logEvent } from '../utils/logger';

/**
 * 모바일 전국 지도 상황판 및 집계 대시보드가 정상 기능하도록 지원하는 고성능 모의용 안전보건 체크리스트 데이터셋입니다.
 * 유저 체크리스트 데이터가 비어있어도 정기점검 시뮬레이션 데이터가 온전히 시각화되도록 보장합니다.
 */
const LOCAL_MOCK_BASE_CHECKLIST: ChecklistItem[] = [
  {
    id: 'MOCK-SYS-01',
    division: '안전보건관리체계',
    subDivision: '안전보건계획',
    detailDivision: '안전보건 목표',
    question: '안전보건 목표 설정 및 성과분석 현황 관리',
    criteria: '안전보건 목표 달성률(연간 성과분석 현황) - 매월 달성률 실적 관리 진행',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-SYS-02',
    division: '안전보건관리체계',
    subDivision: '안전보건계획',
    detailDivision: '안전보건 위원회',
    question: '안전보건 책임자 선임 및 적정성 활동',
    criteria: '책임자 자격요건 충족 및 정기 위원회 구성/이행 현황',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-SYS-03',
    division: '안전보건관리체계',
    subDivision: '안전보건계획',
    detailDivision: '안전보건 교육',
    question: '근로자 정기 안전보건교육 및 특별안전교육 실시 현황',
    criteria: '매월 근로자 정기 교육 8시간 이행 및 작업내용 변경 시 2시간 이수 확인',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-HAZ-01',
    division: '안전보건관리체계',
    subDivision: '위험성평가',
    detailDivision: '위험성평가 수립',
    question: '정기 및 수시 위험성평가서 작성 및 수립 관리',
    criteria: '유해 및 위험요인 사전 파악 및 유효한 감소대응 방안 마련',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-HAZ-02',
    division: '위험요인 파악 및 통제',
    subDivision: '원재료 관리설비',
    detailDivision: 'B/P(계량층)',
    question: 'B/P 계량층 및 믹서 입구 동력 전달부 방호 장치',
    criteria: '모터, 감속기, 구동체인 부 가드레일 및 긴급 수시 비상정지 스위치 상태',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-HAZ-03',
    division: '위험요인 파악 및 통제',
    subDivision: '수송 및 적재설비',
    detailDivision: '벨트 컨베이어',
    question: '벨트 컨베이어 긴급 비상정지 라인(풀코드 스위치) 동작',
    criteria: '컨베이어 풀리 꼬임 오작동 대비 방호 덮개 및 비상정지 와이어 정상 텐션 여부',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-HAZ-04',
    division: '위험요인 파악 및 통제',
    subDivision: '원재료 관리설비',
    detailDivision: '사이로 관리',
    question: '사이로 분진 흡입 장치 및 환경안전 점검',
    criteria: '안전 가이드 레벨 상한 감지 및 과진입 경보벨 작동 유지 비율',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  },
  {
    id: 'MOCK-OTH-01',
    division: '비상대비 및 대응',
    subDivision: '비상구조 체계',
    detailDivision: '비상대비 훈련',
    question: '분기별 가상 긴급 시나리오 소방 및 재해 합동 대피 훈련',
    criteria: '최근 1년 내 협력업체 정직원 포함 비상 훈련 이수 여부 증빙 관리',
    maxScore: 4,
    scoreOptions: { 우수: 4, 보통: 2, 미흡: 0 },
    selectedAnswer: null,
    comment: '',
    requirement: ''
  }
];

/**
 * 모의 데이터 전용 로컬 체크리스트 깊은 복사본을 리턴합니다.
 * 
 * @returns {ChecklistItem[]} 모의 세트 어레이
 */
function getLocalMockChecklist(): ChecklistItem[] {
  logFunctionCall('getLocalMockChecklist');
  return JSON.parse(JSON.stringify(LOCAL_MOCK_BASE_CHECKLIST));
}

/**
 * 400점 만점 기준의 체크리스트 데이터에 랜덤 점수를 마킹하여 점검내역을 생산합니다.
 * 
 * @param targetScore 목표 백분율 점수 (0 ~ 100)
 * @returns ChecklistItem[] 점수가 채워진 문항 리스트
 */
function generateRandomlyScoredItems(targetScore: number): ChecklistItem[] {
  logFunctionCall('generateRandomlyScoredItems', { targetScore });
  const items = getLocalMockChecklist();
  
  items.forEach(item => {
    const rand = Math.random() * 100;
    // targetScore 수준에 맞추어 점수 배정 확률 조정
    if (rand < targetScore - 15) {
      item.selectedAnswer = '우수';
    } else if (rand < targetScore + 15) {
      item.selectedAnswer = '보통';
      item.comment = '안전 조치 상태 일부분 보강 필요.';
      item.requirement = '조속히 설비 점검 후 피드백 및 보호 울타리 볼트 밀착 요망.';
    } else {
      item.selectedAnswer = '미흡';
      item.comment = '방호 기능 누락 또는 규격 불일치 지적.';
      item.requirement = '계단 시트 손상부 10m 구역 즉시 논슬립 마감 패드 신축 교체 요망.';
    }
  });

  return items;
}

/**
 * 외부 배포판(External Edition): 예시(가상) 점검 데이터를 생성하지 않습니다.
 * 도입 회사의 실제 점검 기록만 표시되도록 빈 목록을 반환합니다.
 */
export function generateMockInspections(): InspectionRecord[] {
  return [];
}

/**
 * 로컬 스토리지에서 점검 기록 목록을 로집하고, 없으면 mock 데이터를 Seeding 하여 보관합니다.
 * 백업 및 의도적 공백 상태 삭제 유지 규격에 맞춰 inspection_seed_completed 플래그를 체크하여 재생성을 원천 원봉 차단합니다.
 * 
 * @returns {InspectionRecord[]} 로컬에서 적재된 전체 점검 이력 리스트
 */
export function getStoredInspections(): InspectionRecord[] {
  logFunctionCall('getStoredInspections');
  const seedCompleted = localStorage.getItem('inspection_seed_completed') === 'true';
  const stored = localStorage.getItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS);
  
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as InspectionRecord[];
      logEvent('DATA', `Loaded ${parsed.length} items from localStorage.`);
      return parsed;
    } catch (e) {
      console.error('Failed to parse stored inspections', e);
    }
  }
  
  if (seedCompleted) {
    logEvent('DATA', 'Seeding bypassed because inspection_seed_completed is true.');
    return [];
  }
  
  // 최초 구동 시 시드 생성 및 로컬 저장
  const seeded = generateMockInspections();
  localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(seeded));
  localStorage.setItem('inspection_seed_completed', 'true');
  logEvent('DATA', `Seeded ${seeded.length} mock items to localStorage.`);
  return seeded;
}

/**
 * 새로운 점검 데이터 일체를 로컬 스토리지에 추가하거나 기존 데이터를 업데이트합니다.
 * 
 * @param record 변경되었거나 신규로 유입된 단 한건의 점검 일전 기록
 */
export function saveInspectionRecord(record: InspectionRecord): void {
  logFunctionCall('saveInspectionRecord', { id: record.id, workplaceName: record.workplaceName });
  const allRecords = getStoredInspections();
  const index = allRecords.findIndex(r => r.id === record.id);
  
  if (index >= 0) {
    allRecords[index] = record;
  } else {
    allRecords.unshift(record); // 최신 등록 건을 맨 상위에 추가
  }
  
  localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(allRecords));
  logEvent('DATA', `Saved inspection: ${record.id}`);
}

/**
 * 특정 점검 정보를 로컬 스토리지 목록에서 삭제제거합니다.
 * 
 * @param id 삭제 대상 기록의 고유 고유 ID값
 */
export function deleteInspectionRecord(id: string): void {
  logFunctionCall('deleteInspectionRecord', { id });
  const allRecords = getStoredInspections();
  const filtered = allRecords.filter(r => r.id !== id);
  localStorage.setItem(APP_CONFIG.STORAGE_KEYS.INPECTIONS, JSON.stringify(filtered));
  logEvent('DATA', `Deleted inspection: ${id}`);
}

/**
 * 로컬 스토리지가 비었을 경우 기정 정의된 28개 지점의 수감 기록을 Seeding 로딩하는 마운트용 함수입니다.
 */
export function seedInitialMockDataIfEmpty(): void {
  logFunctionCall('seedInitialMockDataIfEmpty');
  getStoredInspections();
}

