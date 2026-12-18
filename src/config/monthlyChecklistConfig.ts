/**
 * @file monthlyChecklistConfig.ts
 * @description 월별 점검표(난방설비, 휴게시설, 소화기) 기본 마스터 템플릿, 점검 항목 및 초기화 가이드라인 설정 모듈입니다.
 */

import { MonthlyChecklistTemplate, WorkplaceAssetItem } from '../types/monthlyChecklist';
import { logFunctionCall, logEvent } from '../utils/logger';

/**
 * 기본 3종 점검표 마스터 식별자 상수
 */
export const MONTHLY_CHECKLIST_TEMPLATE_IDS = {
  HEATING_EQUIPMENT: 'HEATING_EQUIPMENT_DEFAULT',
  REST_FACILITY: 'REST_FACILITY_DEFAULT',
  FIRE_EXTINGUISHER: 'FIRE_EXTINGUISHER_DEFAULT',
} as const;

/**
 * 1. 난방설비 및 기구 점검표 기본 마스터 템플릿
 */
export const DEFAULT_HEATING_EQUIPMENT_TEMPLATE: MonthlyChecklistTemplate = {
  id: MONTHLY_CHECKLIST_TEMPLATE_IDS.HEATING_EQUIPMENT,
  typeCode: 'HEATING_EQUIPMENT',
  title: '난방설비 및 기구 점검표',
  description: '동절기 난방기구(보일러, 난로, 온풍기 등) 화재 예방 및 전기·가스 안전 관리를 위한 월별 점검표',
  commonCriteria: [
    {
      id: 'HE_C1',
      order: 1,
      criterionText: '난방설비(보일러, 난로 등) 주변에 가연성 물질이 방치되어 있지 아니한가?',
      guidance: '주변 1m 이내 박스, 종이, 유류 등 가연물 제거',
      required: true,
    },
    {
      id: 'HE_C2',
      order: 2,
      criterionText: '가스 및 기름 누출 여부와 배관 및 밸브 연결 부위의 상태는 양호한가?',
      guidance: '누출 가스 냄새, 배관 균열 및 밸브 결속 상태 점검',
      required: true,
    },
    {
      id: 'HE_C3',
      order: 3,
      criterionText: '난방기구의 전선 피복 손상, 누전차단기 동작 상태 및 접지 연결 상태는 정상인가?',
      guidance: '전선 단선/피복 피로, 누전차단기 시험버튼 동작 점검',
      required: true,
    },
    {
      id: 'HE_C4',
      order: 4,
      criterionText: '환기 설비가 적절히 설치되어 있고 작동 상태가 양호한가?',
      guidance: '밀폐공간 일산화탄소 중독 방지 환기팬/창문 상태',
      required: true,
    },
    {
      id: 'HE_C5',
      order: 5,
      criterionText: '난방기구 전도 방지 장치 및 소화설비(소화기 등)가 인근에 비치되어 있는가?',
      guidance: '전도 센서 작동 및 소화기 정상 비치 확인',
      required: true,
    },
    {
      id: 'HE_C6',
      order: 6,
      criterionText: '사용 후 소화 확인 및 퇴근 시 전원 차단 조치가 철저히 이행되고 있는가?',
      guidance: '일일 마감점검 및 타이머/전원 차단 확인',
      required: true,
    },
  ],
  assetFieldHeaders: [
    { key: 'order', label: '구분', required: true },
    { key: 'location', label: '설치구역', required: true },
    { key: 'assetName', label: '설비명', required: true },
    { key: 'categoryOrType', label: '종류', required: false },
    { key: 'fuelOrQuantity', label: '사용연료', required: false },
    { key: 'usageStatus', label: '사용여부', required: false },
    { key: 'remarks', label: '비고', required: false },
  ],
  printOrientation: 'landscape',
  status: 'active',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdByUid: 'system_admin',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedByUid: 'system_admin',
};

/**
 * 2. 휴게시설 관리대장 기본 마스터 템플릿
 */
export const DEFAULT_REST_FACILITY_TEMPLATE: MonthlyChecklistTemplate = {
  id: MONTHLY_CHECKLIST_TEMPLATE_IDS.REST_FACILITY,
  typeCode: 'REST_FACILITY',
  title: '휴게시설 관리대장',
  description: '근로자 휴게시설 법정 설치·관리 기준(온·습도, 조명, 소음, 비품, 위생) 이행 점검표',
  commonCriteria: [
    {
      id: 'RF_C1',
      order: 1,
      criterionText: '온·습도: 적정온도 유지(여름 20~28℃, 겨울 18~22℃) / 적정습도 유지(50~55%) / 냉난방 및 환기 설비 정상 작동 유무',
      guidance: '냉난방기, 제습기, 가습기, 환기팬 정상 작동 상태',
      required: true,
    },
    {
      id: 'RF_C2',
      order: 2,
      criterionText: '조명: 적정 수준 조명 유지(100~200-Lux)',
      guidance: '휴게실 내 등기구 점등 상태 및 조도 적정성',
      required: true,
    },
    {
      id: 'RF_C3',
      order: 3,
      criterionText: '소음: 적정 수준 소음 유지(50dB 이하)',
      guidance: '인근 작업장 차음 상태 및 소음 발생 여부',
      required: true,
    },
    {
      id: 'RF_C4',
      order: 4,
      criterionText: '비품: 책상, 쇼파, 의자 상태 / 냉장고, 정수기 등 생활가전 상태 / 휴게시설 표지 부착',
      guidance: '휴게 비품 파손 여부, 식수대 위생, 표지판 부착',
      required: true,
    },
    {
      id: 'RF_C5',
      order: 5,
      criterionText: '위생: 휴게실 내 청소, 소독 및 청결 관리 상태',
      guidance: '바닥 청소, 쓰레기 분리배출, 악취 및 위생 상태',
      required: true,
    },
  ],
  assetFieldHeaders: [
    { key: 'order', label: '구분', required: true },
    { key: 'assetName', label: '휴게시설명', required: true },
    { key: 'location', label: '위치', required: true },
    { key: 'remarks', label: '비고', required: false },
  ],
  printOrientation: 'landscape',
  status: 'active',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdByUid: 'system_admin',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedByUid: 'system_admin',
};

/**
 * 3. 소화기 점검표 기본 마스터 템플릿
 */
export const DEFAULT_FIRE_EXTINGUISHER_TEMPLATE: MonthlyChecklistTemplate = {
  id: MONTHLY_CHECKLIST_TEMPLATE_IDS.FIRE_EXTINGUISHER,
  typeCode: 'FIRE_EXTINGUISHER',
  title: '소화기 점검표',
  description: '사업장 내 배치된 소화기 외관, 약제 압력, 안전핀 및 월 1회 약제 침전 방지 점검표',
  commonCriteria: [
    {
      id: 'FE_C1',
      order: 1,
      criterionText: '소화기가 지정된 장소에 비치되어 있고 장애물에 의해 가려져 있지 아니한가?',
      guidance: '접근성 확보, 표지판 부착 상태 확인',
      required: true,
    },
    {
      id: 'FE_C2',
      order: 2,
      criterionText: '지시압력계의 바늘이 녹색 범위를 가리키고 있는가? (축압식 소화기 압력 상태)',
      guidance: '압력 정상 지시 여부(녹색 지대 이탈 시 교체/충전)',
      required: true,
    },
    {
      id: 'FE_C3',
      order: 3,
      criterionText: '소화기 용기 및 밸브의 부식, 균열, 변형 등 외관 상태가 양호한가?',
      guidance: '본체 용기 변형, 녹 발생 유무 점검',
      required: true,
    },
    {
      id: 'FE_C4',
      order: 4,
      criterionText: '호스의 균열, 탈락, 막힘 여부가 없으며 노즐 부위가 정상인가?',
      guidance: '호스 노후화, 이물질 막힘 점검',
      required: true,
    },
    {
      id: 'FE_C5',
      order: 5,
      criterionText: '안전핀이 견고하게 고정되어 있고 봉인 상태가 유지되고 있는가?',
      guidance: '안전핀 이탈 여부 및 봉인줄 탈락 확인',
      required: true,
    },
    {
      id: 'FE_C6',
      order: 6,
      criterionText: '월 1회 이상 약제 침전 방지를 위한 흔들어주기 및 점검표 기록을 이행하였는가?',
      guidance: '분말 약제 응고 방지 거꾸로 흔들기 실시',
      required: true,
    },
  ],
  assetFieldHeaders: [
    { key: 'order', label: '순번', required: true },
    { key: 'managementNo', label: '관리번호', required: false },
    { key: 'location', label: '비치구역', required: true },
    { key: 'categoryOrType', label: '용량', required: true },
    { key: 'fuelOrQuantity', label: '수량', required: true },
    { key: 'validityOrMfgDate', label: '유효기간/제조일', required: false },
    { key: 'remarks', label: '비고', required: false },
  ],
  printOrientation: 'landscape',
  status: 'active',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdByUid: 'system_admin',
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedByUid: 'system_admin',
};

/**
 * 사업장 기본 초기 샘플 자산목록 생성 헬퍼
 */

/**
 * @function getDefaultWorkplaceAssets
 * @description 템플릿 유형별 사업장 초기 기본 설비 샘플 목록을 생성합니다.
 * @param {string} templateTypeCode - 템플릿 유형 코드
 * @returns {WorkplaceAssetItem[]} 기본 설비/자산 목록
 */
export function getDefaultWorkplaceAssets(templateTypeCode: string): WorkplaceAssetItem[] {
  logFunctionCall('monthlyChecklistConfig.getDefaultWorkplaceAssets', { templateTypeCode });
  
  if (templateTypeCode === 'HEATING_EQUIPMENT') {
    const assets: WorkplaceAssetItem[] = [
      { id: 'HE_A1', order: 1, assetName: '사무실 대형 온풍기', location: '본관 1층 사무실', categoryOrType: '전기온풍기', fuelOrQuantity: '전기', usageStatus: '사용', remarks: '정상 작동', isActive: true },
      { id: 'HE_A2', order: 2, assetName: '출하동 원유 난로', location: '출하 컨트롤룸', categoryOrType: '등유난로', fuelOrQuantity: '등유', usageStatus: '사용', remarks: '전도방지 스위치 장착', isActive: true },
      { id: 'HE_A3', order: 3, assetName: '정비동 열풍기', location: '자재 정비동', categoryOrType: '산업용 열풍기', fuelOrQuantity: '등유', usageStatus: '사용', remarks: '환기시설 연동', isActive: true },
    ];
    logEvent('CONFIG', `Generated ${assets.length} default heating equipment assets.`);
    return assets;
  }

  if (templateTypeCode === 'REST_FACILITY') {
    const assets: WorkplaceAssetItem[] = [
      { id: 'RF_A1', order: 1, assetName: '남성근로자 휴게실', location: '복지동 1층', categoryOrType: '남성용', fuelOrQuantity: '1실', remarks: '냉난방기, 냉장고, 정수기 완비', isActive: true },
      { id: 'RF_A2', order: 2, assetName: '여성근로자 휴게실', location: '복지동 2층', categoryOrType: '여성용', fuelOrQuantity: '1실', remarks: '수면 소파, 공기청정기 배치', isActive: true },
      { id: 'RF_A3', order: 3, assetName: '운송사업자(믹서) 휴게실', location: '출하 대기동 1층', categoryOrType: '외주/운송원', fuelOrQuantity: '1실', remarks: '탁구대, 소파, 자판기', isActive: true },
    ];
    logEvent('CONFIG', `Generated ${assets.length} default rest facility assets.`);
    return assets;
  }

  if (templateTypeCode === 'FIRE_EXTINGUISHER') {
    const assets: WorkplaceAssetItem[] = [
      { id: 'FE_A1', order: 1, managementNo: 'FE-001', assetName: '분말소화기 3.3kg', location: '사무동 출입구', categoryOrType: 'ABC 분말 3.3kg', quantity: 2, fuelOrQuantity: '2개', validityOrMfgDate: '2030-05-10', remarks: '축압식', isActive: true },
      { id: 'FE_A2', order: 2, managementNo: 'FE-002', assetName: '분말소화기 3.3kg', location: '출하실 조종관', categoryOrType: 'ABC 분말 3.3kg', quantity: 1, fuelOrQuantity: '1개', validityOrMfgDate: '2030-05-10', remarks: '축압식', isActive: true },
      { id: 'FE_A3', order: 3, managementNo: 'FE-003', assetName: 'CO2 소화기 4.5kg', location: '배전반실 전면', categoryOrType: 'CO2 소화기 4.5kg', quantity: 1, fuelOrQuantity: '1개', validityOrMfgDate: '2031-10-15', remarks: '전기화재용', isActive: true },
      { id: 'FE_A4', order: 4, managementNo: 'FE-004', assetName: '분말소화기 3.3kg', location: '자재창고 내부', categoryOrType: 'ABC 분말 3.3kg', quantity: 2, fuelOrQuantity: '2개', validityOrMfgDate: '2029-12-01', remarks: '축압식', isActive: true },
    ];
    logEvent('CONFIG', `Generated ${assets.length} default fire extinguisher assets.`);
    return assets;
  }

  return [];
}

/**
 * 모든 기본 마스터 템플릿 목록 반환
 */
export function getAllDefaultTemplates(): MonthlyChecklistTemplate[] {
  logFunctionCall('monthlyChecklistConfig.getAllDefaultTemplates');
  return [
    DEFAULT_HEATING_EQUIPMENT_TEMPLATE,
    DEFAULT_REST_FACILITY_TEMPLATE,
    DEFAULT_FIRE_EXTINGUISHER_TEMPLATE,
  ];
}
