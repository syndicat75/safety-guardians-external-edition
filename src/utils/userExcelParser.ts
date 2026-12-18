import * as XLSX from 'xlsx';
import { SafetyDutyRole, normalizeSafetyDutyRole, parseSafetyDutyRole, getSafetyDutyRoleLabel } from '../constants/safetyDutyRoles';
import { ParsedUserImportRow, UserImportStats } from '../types/userImport';
import { logFunctionCall, logEvent } from './logger';

/**
 * 엑셀 D열 한글 직무명을 SafetyDutyRole 코드로 내장 변환합니다.
 */
export function mapDutyRoleLabelToCode(rawLabel: string): SafetyDutyRole {
  const parsed = parseSafetyDutyRole(rawLabel);
  if (parsed) return parsed;

  const cleanLabel = (rawLabel || '').trim().replace(/\s+/g, '');

  if (cleanLabel.includes('총괄') || cleanLabel.includes('generalManager')) {
    return 'generalManager';
  }
  if (cleanLabel.includes('안전보건관리') || cleanLabel.includes('관리담당자') || cleanLabel.includes('safetyHealthManager')) {
    return 'safetyHealthManager';
  }
  if (cleanLabel.includes('관리감독자') || cleanLabel.includes('supervisor')) {
    return 'supervisor';
  }
  if (cleanLabel.includes('위험성평가') || cleanLabel.includes('riskAssessmentManager')) {
    return 'riskAssessmentManager';
  }
  if (cleanLabel.includes('일반') || cleanLabel.includes('generalUser')) {
    return 'generalUser';
  }

  return normalizeSafetyDutyRole(cleanLabel);
}

/**
 * B열 성명 및 직급 문자열을 분리합니다.
 * 예: "김우열 차장" -> { name: "김우열", position: "차장" }
 */
export function parseNameAndPosition(rawNameWithPosition: string): { name: string; position: string } {
  const trimmed = (rawNameWithPosition || '').trim();
  if (!trimmed) {
    return { name: '미지정', position: '' };
  }

  const lastSpaceIdx = trimmed.lastIndexOf(' ');
  if (lastSpaceIdx <= 0) {
    return { name: trimmed, position: '' };
  }

  const name = trimmed.substring(0, lastSpaceIdx).trim();
  const position = trimmed.substring(lastSpaceIdx + 1).trim();

  return { name, position };
}

/**
 * 사업장 사용자계정 엑셀 버퍼를 파싱하여 개별 행 데이터와 통계치를 생성합니다.
 */
export function parseUserExcelBuffer(arrayBuffer: ArrayBuffer): {
  rows: ParsedUserImportRow[];
  stats: UserImportStats;
} {
  logFunctionCall('userExcelParser.parseUserExcelBuffer');

  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('엑셀 파일에 시트가 존재하지 않습니다.');
  }

  const sheet = workbook.Sheets[sheetName];
  // header: 1로 읽어 첫 번째 행부터 배열 형태로 반환받음
  const rawRows: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

  const rows: ParsedUserImportRow[] = [];
  const workplacesSet = new Set<string>();
  const userIdsSet = new Set<string>();
  const emailsSet = new Set<string>();

  let duplicateUserIdCount = 0;
  let duplicateEmailCount = 0;

  let generalManagerCount = 0;
  let safetyHealthManagerCount = 0;
  let supervisorCount = 0;
  let riskAssessmentManagerCount = 0;
  let generalUserCount = 0;

  let rowCounter = 0;

  for (let idx = 0; idx < rawRows.length; idx++) {
    const row = rawRows[idx] || [];
    // A열: 사업장, B열: 성명 직급, C열: 웹앱 ID, D열: 담당 역할, E열: 구글 이메일
    const rawWorkplace = String(row[0] || '').trim();
    const rawNameWithPosition = String(row[1] || '').trim();
    const rawUserId = String(row[2] || '').trim();
    const rawDutyRoleLabel = String(row[3] || '').trim();
    const rawEmail = String(row[4] || '').trim().toLowerCase();

    // A열과 C열이 모두 비어 있으면 유효 행이 아님 (G:J열 구분 참고자료 등 무시)
    if (!rawWorkplace && !rawUserId) {
      continue;
    }

    rowCounter++;

    // 중복 ID / 이메일 검사
    if (rawUserId) {
      if (userIdsSet.has(rawUserId)) {
        duplicateUserIdCount++;
      } else {
        userIdsSet.add(rawUserId);
      }
    }

    if (rawEmail) {
      if (emailsSet.has(rawEmail)) {
        duplicateEmailCount++;
      } else {
        emailsSet.add(rawEmail);
      }
    }

    if (rawWorkplace) {
      workplacesSet.add(rawWorkplace);
    }

    // 담당 역할 파싱
    const parsedDutyRole = mapDutyRoleLabelToCode(rawDutyRoleLabel);
    const parsedDutyRoleLabel = getSafetyDutyRoleLabel(parsedDutyRole);

    switch (parsedDutyRole) {
      case 'generalManager':
        generalManagerCount++;
        break;
      case 'safetyHealthManager':
        safetyHealthManagerCount++;
        break;
      case 'supervisor':
        supervisorCount++;
        break;
      case 'riskAssessmentManager':
        riskAssessmentManagerCount++;
        break;
      case 'generalUser':
        generalUserCount++;
        break;
    }

    const { name: parsedName, position: parsedPosition } = parseNameAndPosition(rawNameWithPosition);

    rows.push({
      rowIndex: rowCounter,
      rawWorkplace,
      rawNameWithPosition,
      rawUserId,
      rawDutyRoleLabel,
      rawEmail,

      parsedName,
      parsedPosition,
      parsedDutyRole,
      parsedDutyRoleLabel,
      parsedEmail: rawEmail,

      status: 'NO_CHANGE',
      statusMessage: '분석 대기',
      isSelectableForImport: true,
      isSelected: true
    });
  }

  const stats: UserImportStats = {
    totalRows: rows.length,
    validRows: rows.length,
    workplaceCount: workplacesSet.size,
    generalManagerCount,
    safetyHealthManagerCount,
    supervisorCount,
    riskAssessmentManagerCount,
    generalUserCount,
    duplicateUserIdCount,
    duplicateEmailCount,
    updateCount: 0,
    createCandidateCount: 0,
    noChangeCount: 0,
    conflictCount: 0,
    errorCount: 0
  };

  logEvent('EXCEL_PARSER', `Parsed ${rows.length} rows across ${stats.workplaceCount} workplaces.`);

  return { rows, stats };
}
