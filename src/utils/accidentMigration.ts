/**
 * @file accidentMigration.ts
 * @description 기존 재해사고 데이터셋의 피해자 구분, 상해 부위/분류, 재해발생 형태 필드를
 *              새로운 상세 데이터 스펙으로 자동 마이그레이션해주는 서비스 모듈입니다.
 *              마이그레이션 완료 여부를 기록하여 중복 수행을 차단하며 원본 데이터를 영구 백업 보존합니다.
 */

import { AccidentRecord, InjuryBodyPart } from '../types';
import { logFunctionCall } from './logger';

/**
 * 기존 상해유형 텍스트를 새로운 상해 분류(injuryClassifications) 영문 코드 및 직접입력 값으로 매핑합니다.
 * @function mapLegacyInjuryToClassification
 * @param {string} legacyInjury - 레거시 상해 종류 문자열
 * @returns {{ classifications: string[]; other?: string }} 매핑 완료된 상해 분류 데이터
 */
export function mapLegacyInjuryToClassification(legacyInjury: string): { classifications: string[]; other?: string } {
  logFunctionCall('accidentMigration.mapLegacyInjuryToClassification', { legacyInjury });
  if (!legacyInjury) {
    return { classifications: [] };
  }

  const normalized = legacyInjury.trim();
  const classifications: string[] = [];
  let other: string | undefined = undefined;

  const mapping: Record<string, string> = {
    '골절': 'fracture',
    '동상': 'frostbite',
    '부종': 'swelling',
    '자상': 'puncture',
    '찔림': 'puncture',
    '찔림(자상)': 'puncture',
    '타박상': 'contusion',
    '좌상': 'contusion',
    '타박상(좌상)': 'contusion',
    '절상': 'cut',
    '베임': 'cut',
    '절상(베임)': 'cut',
    '중독': 'poisoning_suffocation',
    '질식': 'poisoning_suffocation',
    '중독·질식': 'poisoning_suffocation',
    '중독/질식': 'poisoning_suffocation',
    '찰과상': 'abrasion',
    '창상': 'wound',
    '화상': 'burn',
    '청력장애': 'hearing_impairment',
    '시력장애': 'visual_impairment',
    '익사': 'drowning',
    '염좌': 'sprain',
    '피부병': 'skin_disease',
  };

  // 일치하는 매핑 찾기
  let matched = false;
  for (const [key, val] of Object.entries(mapping)) {
    if (normalized.includes(key)) {
      if (!classifications.includes(val)) {
        classifications.push(val);
      }
      matched = true;
    }
  }

  if (!matched) {
    classifications.push('other');
    other = normalized;
  }

  return { classifications, other };
}

/**
 * 기존 재해발생 형태/사고유형 텍스트를 새로운 재해유형(primaryAccidentType) 영문 코드로 안전하게 매핑합니다.
 * @function mapLegacyAccidentType
 * @param {string} legacyType - 레거시 재해발생형태 문자열
 * @returns {{ primary: string; other?: string }} 매핑 완료된 기본 재해유형 데이터
 */
export function mapLegacyAccidentType(legacyType: string): { primary: string; other?: string } {
  logFunctionCall('accidentMigration.mapLegacyAccidentType', { legacyType });
  if (!legacyType) {
    return { primary: 'other', other: '미지정' };
  }

  const normalized = legacyType.trim();

  const mapping: Record<string, string> = {
    '끼임': 'caught_in_between',
    '협착': 'caught_in_between',
    '추락': 'fall_from_height',
    '떨어짐': 'fall_from_height',
    '전도': 'fall_same_level',
    '넘어짐': 'fall_same_level',
    '충돌': 'collision',
    '부딪힘': 'collision',
    '낙하': 'struck_by_falling_object',
    '비래': 'struck_by_flying_object',
    '날아옴': 'struck_by_flying_object',
    '붕괴': 'collapse',
    '도괴': 'collapse',
    '붕괴·도괴': 'collapse',
    '붕괴/도괴': 'collapse',
    '감전': 'electric_shock',
    '폭발': 'explosion',
    '파열': 'rupture',
    '화재': 'fire',
    '무리한동작': 'overexertion',
    '무리한 동작': 'overexertion',
    '이상온도': 'extreme_temperature_contact',
    '이상온도 접촉': 'extreme_temperature_contact',
    '이상온도접촉': 'extreme_temperature_contact',
    '유해물': 'harmful_substance_contact',
    '유해물 접촉': 'harmful_substance_contact',
    '유해물접촉': 'harmful_substance_contact',
  };

  for (const [key, val] of Object.entries(mapping)) {
    if (normalized.includes(key)) {
      return { primary: val };
    }
  }

  return { primary: 'other', other: normalized };
}

/**
 * 기존 피해자 근무구분 텍스트를 신규 피해자 구분(victimType) 영문 코드로 매핑합니다.
 * @function mapLegacyVictimType
 * @param {string} legacyType - 레거시 피해자 구분 문자열
 * @returns {"employee" | "daily_worker" | "mt_transport_operator" | "contractor_employee"} 매핑 완료된 피해자 구분
 */
export function mapLegacyVictimType(legacyType: string): "employee" | "daily_worker" | "mt_transport_operator" | "contractor_employee" {
  logFunctionCall('accidentMigration.mapLegacyVictimType', { legacyType });
  if (!legacyType) {
    return 'employee';
  }

  const normalized = legacyType.trim().toLowerCase();

  // 일용직 검출
  if (
    normalized.includes('일용') ||
    normalized.includes('daily_worker') ||
    normalized.includes('daily')
  ) {
    return 'daily_worker';
  }

  // MT 운송사업자 검출
  if (
    normalized.includes('mt') ||
    normalized.includes('믹서트럭') ||
    normalized.includes('운송사업') ||
    normalized.includes('운송 사업') ||
    normalized.includes('사업자') ||
    normalized.includes('operator')
  ) {
    return 'mt_transport_operator';
  }

  // 협력업체 직원 검출
  if (
    normalized.includes('협력') ||
    normalized.includes('외주') ||
    normalized.includes('contractor') ||
    normalized.includes('employee_contractor')
  ) {
    return 'contractor_employee';
  }

  // 기본적으로 근로자(정규직 등)로 분류
  return 'employee';
}

/**
 * 단일 레코드를 새로운 규격으로 마이그레이션합니다. 중복 처리를 안전하게 방지합니다.
 * @function migrateAccidentRecord
 * @param {AccidentRecord} acc - 원본 사고 이력 객체
 * @returns {AccidentRecord} 마이그레이션 완료된 신규 사고 이력 객체
 */
export function migrateAccidentRecord(acc: AccidentRecord): AccidentRecord {
  logFunctionCall('accidentMigration.migrateAccidentRecord', { id: acc.id });

  // 이미 마이그레이션 완료된 레코드라면 추가 변환하지 않고 그대로 반환
  if (
    acc.migrationStatus &&
    acc.migrationStatus.injuryFieldsMigrated &&
    acc.migrationStatus.victimTypeMigrated &&
    acc.migrationStatus.accidentTypeMigrated
  ) {
    return acc;
  }

  // 1. 원본 데이터 백업 보존용 필드 동적 생성 (기존값 백업)
  const backupFields: any = {};
  if (!acc.migrationStatus) {
    backupFields.originalVictimType = acc.victimType || (acc as any).victimType;
    backupFields.originalInjuryTypes = acc.injuryTypes || [];
    backupFields.originalAccidentType = acc.accidentType || '';
  }

  // 2. 피해자 구분 (victimType) 마이그레이션
  let newVictimType = acc.victimType;
  let victimTypeMigrated = false;
  if (!acc.victimType || ['정규직', '일용직', '협력업체', '기타'].includes(acc.victimType as any)) {
    newVictimType = mapLegacyVictimType(String(acc.victimType || ''));
    victimTypeMigrated = true;
  } else {
    victimTypeMigrated = true; // 이미 영문 구분값이 박혀있는 경우
  }

  // 3. 상해 부위 (injuryBodyParts) 및 상해 분류 (injuryClassifications) 마이그레이션
  let newInjuryBodyParts = acc.injuryBodyParts || [];
  let newInjuryClassifications = acc.injuryClassifications || [];
  let newInjuryClassificationOther = acc.injuryClassificationOther || '';
  let injuryFieldsMigrated = false;

  if (!acc.injuryClassifications || acc.injuryClassifications.length === 0) {
    // 기존의 injuryTypes 또는 상해종류 파싱
    const legacyInjuries = acc.injuryTypes || [];
    const collectedClassifications: string[] = [];
    const collectedOthers: string[] = [];

    legacyInjuries.forEach(leg => {
      const { classifications, other } = mapLegacyInjuryToClassification(leg);
      classifications.forEach(c => {
        if (!collectedClassifications.includes(c)) {
          collectedClassifications.push(c);
        }
      });
      if (other) {
        collectedOthers.push(other);
      }
    });

    newInjuryClassifications = collectedClassifications.length > 0 ? collectedClassifications : ['other'];
    if (collectedOthers.length > 0) {
      newInjuryClassificationOther = collectedOthers.join(', ');
    }
    injuryFieldsMigrated = true;
  } else {
    injuryFieldsMigrated = true; // 이미 마이그레이션됨
  }

  // 상해 부위는 레거시 정보로부터 유추가 불가능하므로, 비어있는 경우 빈 배열 유지 (사용자 명세: 빈 배열 또는 미등록 처리)
  if (!newInjuryBodyParts || newInjuryBodyParts.length === 0) {
    newInjuryBodyParts = [];
  }

  // 4. 재해발생 형태 (primaryAccidentType, secondaryAccidentTypes) 마이그레이션
  let newPrimaryAccidentType = acc.primaryAccidentType;
  let newSecondaryAccidentTypes = acc.secondaryAccidentTypes || [];
  let newAccidentTypeOther = acc.accidentTypeOther || '';
  let accidentTypeMigrated = false;

  if (!acc.primaryAccidentType) {
    const legacyType = acc.accidentType || '';
    const { primary, other } = mapLegacyAccidentType(legacyType);
    newPrimaryAccidentType = primary;
    if (other) {
      newAccidentTypeOther = other;
    }
    accidentTypeMigrated = true;
  } else {
    accidentTypeMigrated = true; // 이미 마이그레이션됨
  }

  // 5. 기타 필수 필드 보강
  const victimName = acc.victimName || '미입력';
  const accidentLocation = acc.accidentLocation || '공장 사업장 내부';
  const seriousAccidentStatus = acc.seriousAccidentStatus || 
    (acc.severity === 'serious' || acc.severity === 'fatal' ? 'yes' : 'no');
  
  const absenceType = acc.absenceType || 
    (acc.severity === 'fatal' ? 'fatal' : acc.severity === 'serious' ? 'lost_time' : 'none');

  const status = acc.status || 'registered';

  const migratedRecord: AccidentRecord = {
    ...acc,
    ...backupFields,
    victimType: newVictimType as any,
    victimName,
    accidentLocation,
    seriousAccidentStatus: seriousAccidentStatus as any,
    absenceType: absenceType as any,
    injuryBodyParts: newInjuryBodyParts,
    injuryClassifications: newInjuryClassifications,
    injuryClassificationOther: newInjuryClassificationOther,
    primaryAccidentType: newPrimaryAccidentType,
    secondaryAccidentTypes: newSecondaryAccidentTypes,
    accidentTypeOther: newAccidentTypeOther,
    status: status as any,
    migrationStatus: {
      injuryFieldsMigrated: true,
      victimTypeMigrated: true,
      accidentTypeMigrated: true,
      migratedAt: new Date().toISOString()
    }
  };

  return migratedRecord;
}

/**
 * 전체 사고 기록 리스트를 일괄적으로 신형 포맷으로 안전 마이그레이션합니다.
 * @function migrateAccidentRecords
 * @param {AccidentRecord[]} list - 사고 기록 원본 리스트
 * @returns {AccidentRecord[]} 마이그레이션 처리 및 가공이 끝난 최신 리스트
 */
export function migrateAccidentRecords(list: AccidentRecord[]): AccidentRecord[] {
  logFunctionCall('accidentMigration.migrateAccidentRecords', { count: list.length });
  if (!list || list.length === 0) return [];
  return list.map(item => migrateAccidentRecord(item));
}
