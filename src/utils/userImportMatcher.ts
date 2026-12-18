import { Workplace, UserAccount } from '../types';
import { ParsedUserImportRow, UserImportStats, UserImportOptions } from '../types/userImport';
import { WORKPLACES } from '../data/workplaces';
import { normalizeSafetyDutyRole } from '../constants/safetyDutyRoles';
import { logFunctionCall } from './logger';

/**
 * 엑셀 A열 사업장 문자열을 WORKPLACES 데이터셋의 사업장 정보와 최적으로 매칭합니다.
 */
export function matchWorkplace(rawWorkplaceName: string, workplaceList: Workplace[] = WORKPLACES): Workplace | null {
  if (!rawWorkplaceName) return null;

  const cleanRaw = rawWorkplaceName.trim();

  // 1순위: 사업장명 정확히 일치 (예: "1 제1사업장")
  const exactMatch = workplaceList.find(w => w.name.trim() === cleanRaw);
  if (exactMatch) return exactMatch;

  // 2순위: 공백 제거 후 일치
  const rawNoSpace = cleanRaw.replace(/\s+/g, '');
  const noSpaceMatch = workplaceList.find(w => w.name.replace(/\s+/g, '') === rawNoSpace);
  if (noSpaceMatch) return noSpaceMatch;

  // 3순위: 앞쪽 숫자 접두어 제거 후 비교 (예: "1 제1사업장" -> "제1사업장")
  const rawWithoutLeadingNum = cleanRaw.replace(/^[0-9]+\s*/, '').trim();
  if (rawWithoutLeadingNum) {
    const numTrimmedMatch = workplaceList.find(w => {
      const wWithoutNum = w.name.replace(/^[0-9]+\s*/, '').trim();
      return wWithoutNum === rawWithoutLeadingNum || w.name.includes(rawWithoutLeadingNum);
    });
    if (numTrimmedMatch) return numTrimmedMatch;
  }

  return null;
}

/**
 * 파싱된 엑셀 행 데이터를 기존 Firestore 사용자 계정 및 사업장 목록과 매칭 및 검증합니다.
 */
export function matchAndValidateImportRows(
  rows: ParsedUserImportRow[],
  existingUsers: UserAccount[],
  workplaceList: Workplace[] = WORKPLACES,
  options?: UserImportOptions
): {
  matchedRows: ParsedUserImportRow[];
  stats: UserImportStats;
} {
  logFunctionCall('userImportMatcher.matchAndValidateImportRows', {
    rowCount: rows.length,
    userCount: existingUsers.length
  });

  const matchedRows: ParsedUserImportRow[] = [];

  let updateCount = 0;
  let createCandidateCount = 0;
  let noChangeCount = 0;
  let conflictCount = 0;
  let errorCount = 0;

  // 빠른 탐색을 위한 인덱스 Map 구성
  const userByIdMap = new Map<string, UserAccount>();
  const userByEmailMap = new Map<string, UserAccount>();

  existingUsers.forEach(u => {
    if (u.id) userByIdMap.set(u.id, u);
    if (u.loginId && u.loginId !== u.id) userByIdMap.set(u.loginId, u);

    const email = (u.email || u.googleEmail || u.authEmail || '').trim().toLowerCase();
    if (email) {
      userByEmailMap.set(email, u);
    }
  });

  rows.forEach(row => {
    const updatedRow: ParsedUserImportRow = { ...row };

    // 1. 사업장 매칭
    const wp = matchWorkplace(updatedRow.rawWorkplace, workplaceList);
    if (wp) {
      updatedRow.matchedSiteId = wp.id;
      updatedRow.matchedSiteName = wp.name;
      updatedRow.matchedWorkplaceId = wp.id;
      updatedRow.matchedWorkplaceName = wp.name;
    } else {
      updatedRow.status = 'UNMATCHED_WORKPLACE';
      updatedRow.statusMessage = `사업장 미일치 (${updatedRow.rawWorkplace})`;
      updatedRow.isSelectableForImport = false;
      updatedRow.isSelected = false;
      errorCount++;
      matchedRows.push(updatedRow);
      return;
    }

    // 2. 사용자 계정 매칭
    let matchedUser: UserAccount | undefined = undefined;
    let matchMethod: 'USER_ID' | 'EMAIL' | 'NAME_WORKPLACE' | 'NONE' = 'NONE';

    // 1순위: 사용자 ID 매칭
    if (updatedRow.rawUserId && userByIdMap.has(updatedRow.rawUserId)) {
      matchedUser = userByIdMap.get(updatedRow.rawUserId);
      matchMethod = 'USER_ID';
    } 
    // 2순위: Google 이메일 매칭
    else if (updatedRow.rawEmail && userByEmailMap.has(updatedRow.rawEmail)) {
      matchedUser = userByEmailMap.get(updatedRow.rawEmail);
      matchMethod = 'EMAIL';
    } 
    // 3순위: 사업장 + 이름 매칭 (자동 반영하지 않고 충돌 상태로 검토)
    else {
      const nameWpMatch = existingUsers.find(u => {
        const uName = (u.name || u.displayName || '').trim();
        const uSite = (u.siteName || u.workplaceName || '').trim();
        return uName === updatedRow.parsedName && (uSite.includes(wp.name) || wp.name.includes(uSite));
      });

      if (nameWpMatch) {
        matchedUser = nameWpMatch;
        matchMethod = 'NAME_WORKPLACE';
      }
    }

    updatedRow.matchedUser = matchedUser;
    updatedRow.matchMethod = matchMethod;

    // 3. 매칭 결과별 상태 판정
    if (!matchedUser) {
      // 매칭되는 계정 없음 -> 신규 생성 후보
      updatedRow.status = 'CREATE_CANDIDATE';
      updatedRow.statusMessage = '신규 계정 생성 후보';
      updatedRow.isSelectableForImport = true;
      updatedRow.isSelected = options?.createNewUsers ?? false;
      createCandidateCount++;
    } else if (matchMethod === 'NAME_WORKPLACE') {
      // 사업장+이름 매칭 -> 충돌 (관리자 확인 필요)
      updatedRow.status = 'CONFLICT';
      updatedRow.statusMessage = '관리자 확인 필요 (사업장+이름 추정 매칭)';
      updatedRow.isSelectableForImport = false;
      updatedRow.isSelected = false;
      conflictCount++;
    } else {
      // ID 또는 이메일 매칭 성공
      // 이메일 불일치 충돌 체크 (ID 매칭되었으나 원본에 authUid 연결된 계정이고 이메일이 다를 때)
      const existingEmail = (matchedUser.email || matchedUser.googleEmail || matchedUser.authEmail || '').toLowerCase();
      const hasAuthUid = !!matchedUser.authUid;

      if (hasAuthUid && existingEmail && updatedRow.parsedEmail && existingEmail !== updatedRow.parsedEmail) {
        updatedRow.status = 'CONFLICT';
        updatedRow.statusMessage = `Google 계정 불일치 (기존: ${existingEmail} / 엑셀: ${updatedRow.parsedEmail})`;
        updatedRow.isSelectableForImport = false;
        updatedRow.isSelected = false;
        conflictCount++;
      } else {
        // 기존 계정과 변경점 파악
        const existingDutyRole = normalizeSafetyDutyRole(matchedUser.safetyDutyRole);
        const hasDutyRoleChanged = existingDutyRole !== updatedRow.parsedDutyRole;
        const hasEmailChanged = !!updatedRow.parsedEmail && existingEmail !== updatedRow.parsedEmail;
        const hasWorkplaceChanged = !!wp && (matchedUser.siteId || matchedUser.workplaceId) !== wp.id;
        const hasNamePosChanged = (matchedUser.name || matchedUser.displayName) !== updatedRow.parsedName || matchedUser.position !== updatedRow.parsedPosition;

        const hasAnyChange = hasDutyRoleChanged || hasEmailChanged || hasWorkplaceChanged || hasNamePosChanged;

        if (hasAnyChange) {
          updatedRow.status = 'UPDATE';
          const changeLabels: string[] = [];
          if (hasDutyRoleChanged) changeLabels.push('담당역할');
          if (hasEmailChanged) changeLabels.push('이메일');
          if (hasWorkplaceChanged) changeLabels.push('사업장');
          if (hasNamePosChanged) changeLabels.push('성명·직급');

          updatedRow.statusMessage = `기존 계정 정보 수정 (${changeLabels.join(', ')})`;
          updatedRow.isSelectableForImport = true;
          updatedRow.isSelected = true;
          updateCount++;
        } else {
          updatedRow.status = 'NO_CHANGE';
          updatedRow.statusMessage = '변경 사항 없음 (기존 계정과 일치)';
          updatedRow.isSelectableForImport = true;
          updatedRow.isSelected = true;
          noChangeCount++;
        }
      }
    }

    matchedRows.push(updatedRow);
  });

  const stats: UserImportStats = {
    totalRows: rows.length,
    validRows: matchedRows.filter(r => r.status !== 'UNMATCHED_WORKPLACE' && r.status !== 'ERROR').length,
    workplaceCount: new Set(matchedRows.map(r => r.rawWorkplace)).size,
    generalManagerCount: matchedRows.filter(r => r.parsedDutyRole === 'generalManager').length,
    safetyHealthManagerCount: matchedRows.filter(r => r.parsedDutyRole === 'safetyHealthManager').length,
    supervisorCount: matchedRows.filter(r => r.parsedDutyRole === 'supervisor').length,
    riskAssessmentManagerCount: matchedRows.filter(r => r.parsedDutyRole === 'riskAssessmentManager').length,
    generalUserCount: matchedRows.filter(r => r.parsedDutyRole === 'generalUser').length,
    duplicateUserIdCount: 0,
    duplicateEmailCount: 0,
    updateCount,
    createCandidateCount,
    noChangeCount,
    conflictCount,
    errorCount
  };

  return { matchedRows, stats };
}
