/**
 * @file safetyDailyLogDefaultCheckItems.ts
 * @description 안전보건관리담당자 업무일지 신규 법정 기본 점검 문항 10선 정의 (daily_safety_check_v2)
 */

export interface SafetyDefaultCheckItem {
  itemId: string;
  order: number;
  itemText: string;
  active: boolean;
}

export const DEFAULT_SAFETY_DAILY_CHECK_ITEMS: SafetyDefaultCheckItem[] = [
  {
    itemId: "daily_check_01",
    order: 1,
    itemText: "작업 전·후 안전교육 실시",
    active: true
  },
  {
    itemId: "daily_check_02",
    order: 2,
    itemText: "작업환경(정리정돈) 이상 유무",
    active: true
  },
  {
    itemId: "daily_check_03",
    order: 3,
    itemText: "안전통로 확보 및 위험(낙하/비래) 유무",
    active: true
  },
  {
    itemId: "daily_check_04",
    order: 4,
    itemText: "개인안전장구 착용상태 이상 유무",
    active: true
  },
  {
    itemId: "daily_check_05",
    order: 5,
    itemText: "가설물 및 전기설비의 안정성",
    active: true
  },
  {
    itemId: "daily_check_06",
    order: 6,
    itemText: "기계류의 안전방호장치 설치 및 사용여부",
    active: true
  },
  {
    itemId: "daily_check_07",
    order: 7,
    itemText: "안전표지판 부착상태 등의 이상 유무",
    active: true
  },
  {
    itemId: "daily_check_08",
    order: 8,
    itemText: "추락위험부위 안전시설 설치상태",
    active: true
  },
  {
    itemId: "daily_check_09",
    order: 9,
    itemText: "작업안전수칙의 이행 여부",
    active: true
  },
  {
    itemId: "daily_check_10",
    order: 10,
    itemText: "기타사항",
    active: true
  }
];

// 레거시 v1 문항 텍스트 정보 (출력물이나 과거데이터 렌더링 검증 호환용)
export const LEGACY_SAFETY_DAILY_CHECK_ITEMS_TEXTS = [
  "개인보호구(안전모, 안전화 등) 착용 및 관리 상태",
  "안전통로 확보 및 바닥 유해물 정리 상태",
  "회전체 방호덮개 및 비상정지장치 작동 상태",
  "기계·설비 안전원(Lock-out/Tag-out) 절차 준수 여부",
  "소화기 비치, 통로 주변 가연물 격리 및 소방시설 상태",
  "고소작업 시 안전대 체결 및 추락 방호조치 상태",
  "전기 분전반 차단 및 누전차단기 작동 테스트 여부",
  "화학물질 물질안전보건자료(MSDS) 경고표지 부착 여부",
  "중량물 취급 시 무리한 인력 인양 및 크레인 줄걸이 상태",
  "밀폐공간 작업 전 가스 측정 및 환기 상태"
];
