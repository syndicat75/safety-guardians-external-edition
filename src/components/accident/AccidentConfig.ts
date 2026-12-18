/**
 * @file AccidentConfig.ts
 * @description 재해사고 현황 웹 컴포넌트군에서 공통적으로 사용하는 한글/영문 코드셋, 
 *              상해 부위/분류, 재해발생 형태, 툴팁 도움말 정보 및 일관된 명칭 레이블을
 *              관리하는 통합 설정 구성 파일입니다.
 */

// 1. 피해자 구분 (Victim Types)
import { getCompanyName, getDocumentNumber } from '../../config/companyBranding';

export interface VictimTypeItem {
  code: 'employee' | 'daily_worker' | 'mt_transport_operator' | 'contractor_employee';
  label: string;
}

export const VICTIM_TYPES: VictimTypeItem[] = [
  { code: 'employee', label: '근로자' },
  { code: 'daily_worker', label: '일용직' },
  { code: 'mt_transport_operator', label: 'MT운송사업자' },
  { code: 'contractor_employee', label: '협력업체 직원' }
];

export const VICTIM_TYPE_LABELS: Record<string, string> = {
  employee: '근로자',
  daily_worker: '일용직',
  mt_transport_operator: 'MT운송사업자',
  contractor_employee: '협력업체 직원',
  // 하위 호환용 레거시 레이블 매핑
  '정규직': '근로자',
  '협력업체': '협력업체 직원',
  '기타': '근로자'
};

// 2. 상해 부위 (Injury Body Parts)
export const INJURY_BODY_PARTS = [
  '머리', '얼굴', '눈', '귀', '목', '어깨', '가슴', '등', '허리', '복부', 
  '골반', '팔', '팔꿈치', '손목', '손', '손가락', '다리', '무릎', '발목', 
  '발', '발가락', '전신', '기타'
];

export const SIDE_TYPES = [
  { code: 'none', label: '해당 없음' },
  { code: 'left', label: '좌측' },
  { code: 'right', label: '우측' },
  { code: 'both', label: '양측' }
];

export const SIDE_LABELS: Record<string, string> = {
  none: '해당 없음',
  left: '좌측',
  right: '우측',
  both: '양측'
};

// 3. 상해 분류 (Injury Classifications)
export interface InjuryClassificationItem {
  code: string;
  label: string;
  tooltip: string;
}

export const INJURY_CLASSIFICATIONS: InjuryClassificationItem[] = [
  { code: 'fracture', label: '골절', tooltip: '뼈가 부러지거나 금이 간 상태' },
  { code: 'frostbite', label: '동상', tooltip: '저온에 노출되어 피부 및 피하조직이 얼어 상한 상태' },
  { code: 'swelling', label: '부종', tooltip: '체액이 체조직에 고여 부어오른 상태' },
  { code: 'puncture', label: '찔림(자상)', tooltip: '칼, 못 등 날카로운 물체에 찔린 상태' },
  { code: 'contusion', label: '타박상(좌상)', tooltip: '둔탁한 물체에 부딪쳐 피부 속 출혈 및 멍이 든 상태' },
  { code: 'cut', label: '절상(베임)', tooltip: '칼날 등 날카로운 면에 베여 상처가 난 상태' },
  { code: 'poisoning_suffocation', label: '중독·질식', tooltip: '유독가스나 독성 물질 흡입 또는 공기 결핍으로 질식·중독된 상태' },
  { code: 'abrasion', label: '찰과상', tooltip: '마찰이나 긁힘에 의해 피부 표면이 벗겨진 상태' },
  { code: 'wound', label: '창상', tooltip: '외력으로 인해 피부나 조직의 연속성이 손상된 모든 상처' },
  { code: 'burn', label: '화상', tooltip: '열, 화학물질, 방사선, 전기 등으로 피부조직이 손상된 상태' },
  { code: 'hearing_impairment', label: '청력장애', tooltip: '지속적인 소음 등으로 귀에 일시적/영구적 장애가 발생한 상태' },
  { code: 'visual_impairment', label: '시력장애', tooltip: '비산물 접촉, 유해광선 등으로 시력에 일시적/영구적 손상을 가한 상태' },
  { code: 'sprain', label: '염좌', tooltip: '관절을 지지하는 인대가 외부 충격 등에 의해 늘어나거나 일부 찢어진 상태' },
  { code: 'skin_disease', label: '피부병', tooltip: '유해 화학 유기물질 노출 등으로 피부염이나 질병이 초래된 상태' },
  { code: 'other', label: '기타', tooltip: '그 외에 명시되지 않은 기타 상해 분류 및 복합 장해' }
];

export const INJURY_CLASSIFICATION_LABELS: Record<string, string> = {
  ...INJURY_CLASSIFICATIONS.reduce((acc, item) => {
    acc[item.code] = item.label;
    return acc;
  }, {} as Record<string, string>),
  drowning: '익사 (기존 등록자료)'
};

// 4. 재해발생 형태 (Accident Types)
export interface AccidentTypeItem {
  code: string;
  label: string;
  tooltip: string;
}

export const ACCIDENT_TYPES: AccidentTypeItem[] = [
  { code: 'fall_from_height', label: '추락', tooltip: '높은 장소에서 추락하여 아래로 떨어진 형태 (높이차 존재)' },
  { code: 'fall_same_level', label: '전도', tooltip: '사람이 동일 평면상에서 평형을 잃고 미끄러지거나 넘어진 형태' },
  { code: 'collision', label: '충돌', tooltip: '사람이 정지물이나 움직이는 시설 등에 부딪친 형태' },
  { code: 'struck_by_falling_object', label: '낙하', tooltip: '물건이 중력에 의해 높은 곳에서 아래로 떨어진 것에 맞은 형태' },
  { code: 'struck_by_flying_object', label: '비래', tooltip: '회전체나 기계 등 투사체 형태로 물건이 고속으로 비산해 와서 맞은 형태' },
  { code: 'collapse', label: '붕괴·도괴', tooltip: '건축물, 쌓여진 화물, 성토 등의 자재가 무너지거나 무너져 내린 형태' },
  { code: 'caught_in_between', label: '협착', tooltip: '기계의 움직이는 부분과 고정 부분 사이에 몸이나 손이 끼이거나 감긴 형태 (끼임)' },
  { code: 'electric_shock', label: '감전', tooltip: '충전부 전선 등 전류가 흐르는 도전체에 신체가 접촉하여 전기 충격을 입은 형태' },
  { code: 'explosion', label: '폭발', tooltip: '압력의 급격한 상승이나 화학반응으로 급격한 팽창음과 가스팽창을 동반한 형태' },
  { code: 'rupture', label: '파열', tooltip: '용기 또는 배관 등이 압력 등으로 터져 깨진 형태 (폭음이 동반될 수 있음)' },
  { code: 'fire', label: '화재', tooltip: '연소 물질에 가연성이 부여되어 무단 발화하거나 타오르는 불에 닿은 형태' },
  { code: 'overexertion', label: '무리한 동작', tooltip: '과도한 하중을 들거나, 불합리한 자세로 반복 행위를 가해 근골격계 피해를 입은 형태' },
  { code: 'extreme_temperature_contact', label: '이상온도 접촉', tooltip: '고온체(스팀, 화염 등)나 극저온 물질에 직접 접촉하여 동상/화상을 초래한 형태' },
  { code: 'harmful_substance_contact', label: '유해물 접촉', tooltip: '유해 화학물질, 방사선 노출, 분진 가스 흡입 등으로 독성 자극 피해를 입은 형태' },
  { code: 'other', label: '기타', tooltip: '분류되지 않은 기타 돌발사고, 교통재해, 비정형 특수 환경 재해 형태' }
];

export const ACCIDENT_TYPE_LABELS: Record<string, string> = ACCIDENT_TYPES.reduce((acc, item) => {
  acc[item.code] = item.label;
  return acc;
}, {} as Record<string, string>);

// 4.5 휴업·사망 구분 (Absence Types)
export interface AbsenceTypeItem {
  code: 'none' | 'lost_time' | 'lost_time_30_plus' | 'fatal' | 'under_review';
  label: string;
}

export const ABSENCE_TYPES: AbsenceTypeItem[] = [
  { code: 'none', label: '해당없음' },
  { code: 'lost_time', label: '휴업재해' },
  { code: 'lost_time_30_plus', label: '휴업재해(휴업 30일 이상)' },
  { code: 'fatal', label: '사망' },
  { code: 'under_review', label: '검토중' }
];

export const ABSENCE_TYPE_LABELS: Record<string, string> = {
  none: '해당없음',
  lost_time: '휴업재해',
  lost_time_30_plus: '휴업재해(휴업 30일 이상)',
  fatal: '사망',
  under_review: '검토중'
};

// 5. 처리 상태 (Processing Status)
export interface StatusItem {
  code: 'draft' | 'registered' | 'under_review' | 'closed';
  label: string;
}

export const STATUS_TYPES: StatusItem[] = [
  { code: 'draft', label: '임시저장' },
  { code: 'registered', label: '등록완료' },
  { code: 'under_review', label: '검토진행' },
  { code: 'closed', label: '조치종결' }
];

export const STATUS_LABELS: Record<string, string> = {
  draft: '임시저장',
  registered: '등록완료',
  under_review: '검토진행',
  closed: '조치종결'
};

// 6. 재해현장 사진 관련 설정 상수의 중앙 집중화
export const MAX_ACCIDENT_PHOTO_COUNT = 10;
export const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp"
];

// 7. 인쇄/PDF 저장용 문서 공통 메타 정보 (회사명·문서번호 접두어는 관리자 [회사 정보 설정] 값 사용)
export const ACCIDENT_REPORT_TITLE = "사고경위서 및 재발방지계획서";

export const DOCUMENT_INFO = {
  accidentReport: {
    get documentNumber() { return getDocumentNumber("1002-01(0)"); },
    get companyName() { return getCompanyName(''); },
    paperSize: "A4(210mm×297mm)"
  }
};


