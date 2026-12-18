/**
 * @file initialChecklist.ts
 * @description 사용자 요청에 따라 정기 안전점검표에서 상용되는 고품질 표준 안전보건 체크리스트 마스터 템플릿 선언 파일입니다.
 */

import { ChecklistItem } from '../types';
import { logFunctionCall } from '../utils/logger';

/**
 * 초기 마스터 체크리스트 데이터셋입니다.
 * 첨부파일 형상 및 안전경영 기준에 보합하는 표준 항목을 기본 세팅합니다.
 */
export const INITIAL_CHECKLIST: ChecklistItem[] = [
  {
    id: 'C1',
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
    id: 'C2',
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
    id: 'C3',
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
    id: 'C4',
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
    id: 'C5',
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
    id: 'C6',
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
    id: 'C7',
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
    id: 'C8',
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
 * 표준 평가 체크리스트 양식 배열을 반환합니다. 
 * 깊은 복사(Deep Copy)를 통해 인스턴스 간 참조 꼬임을 사전 예방합니다.
 * 
 * @returns {ChecklistItem[]} 초기 표준 문항세트 복사본
 */
export function getInitialChecklist(): ChecklistItem[] {
  logFunctionCall('getInitialChecklist');
  return JSON.parse(JSON.stringify(INITIAL_CHECKLIST));
}
