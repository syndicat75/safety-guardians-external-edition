/**
 * @file accidentIntegrity.ts
 * @description 재해사고 조사대장 전자확인/전자승인 문서 위변조 방지 및 SHA-256 해시 검증 유틸리티입니다.
 *              Web Crypto API(crypto.subtle.digest)를 활용하여 외부 패키지 설치 없이 100% 무결성을 보장합니다.
 */

/**
 * 객체의 키를 정렬하여 결정론적(Deterministic) JSON 문자열을 생성합니다.
 */
export function stableStringify(obj: any): string {
  if (obj === null || obj === undefined) {
    return 'null';
  }
  if (typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map(item => stableStringify(item)).join(',') + ']';
  }
  const keys = Object.keys(obj).sort();
  const pairs = keys.map(key => `${JSON.stringify(key)}:${stableStringify(obj[key])}`);
  return '{' + pairs.join(',') + '}';
}

/**
 * 사고 원장의 주요 핵심 필드들을 정규화(Normalize)하여 해싱용 페이로드를 생성합니다.
 */
export function normalizeIncidentRecordForHash(
  accidentRecord: any,
  siteId: string,
  approvalLineSnapshot?: any[],
  documentVersion: number = 1
) {
  return {
    id: accidentRecord?.id || '',
    siteId: siteId || accidentRecord?.siteId || accidentRecord?.workplaceId || '',
    siteName: accidentRecord?.siteName || accidentRecord?.workplaceName || '',
    accidentDate: accidentRecord?.accidentDate || '',
    accidentTime: accidentRecord?.accidentTime || '',
    accidentLocation: accidentRecord?.accidentLocation || '',
    victimName: accidentRecord?.victimName || '',
    victimBirthdate: accidentRecord?.victimBirthdate || accidentRecord?.birthDate || '',
    victimPosition: accidentRecord?.victimPosition || '',
    victimDepartment: accidentRecord?.victimDepartment || '',
    victimType: accidentRecord?.victimType || '',
    primaryAccidentType: accidentRecord?.primaryAccidentType || '',
    absenceType: accidentRecord?.absenceType || '',
    seriousAccidentStatus: accidentRecord?.seriousAccidentStatus || '',
    accidentDescription: accidentRecord?.accidentDescription || '',
    recurrencePreventionMeasures: accidentRecord?.recurrencePreventionMeasures || '',
    directCause: accidentRecord?.directCause || '',
    indirectCause: accidentRecord?.indirectCause || '',
    harmAgent: accidentRecord?.harmAgent || accidentRecord?.harmfulObject || '',
    rootAgent: accidentRecord?.rootAgent || accidentRecord?.causalObject || '',
    approvalLineSnapshot: (approvalLineSnapshot || []).map((s: any) => ({
      stepOrder: s.stepOrder,
      role: s.role,
      assignedUserUid: s.assignedUserUid,
      assignedUserNameSnapshot: s.assignedUserNameSnapshot
    })),
    documentVersion
  };
}

/**
 * Web Crypto API (crypto.subtle.digest)를 이용해 SHA-256 해시값(64자리 Hex)을 생성합니다.
 */
export async function createSha256Hash(payloadString: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(payloadString);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * SHA-256 해시값의 앞 12자리를 4자리씩 하이픈(-)으로 구분하여 검증 코드(Verification Code)를 생성합니다.
 * 예: 11fe72bb3cd8... -> 11FE-72BB-3CD8
 */
export function createVerificationCode(sha256Hex: string): string {
  if (!sha256Hex || sha256Hex.length < 12) return '0000-0000-0000';
  const sub = sha256Hex.substring(0, 12).toUpperCase();
  return `${sub.substring(0, 4)}-${sub.substring(4, 8)}-${sub.substring(8, 12)}`;
}

/**
 * 문서 데이터와 승인 단계의 해시 무결성을 검증합니다.
 */
export async function verifyIncidentApprovalIntegrity(
  accidentRecord: any,
  step: any,
  documentVersion: number = 1
): Promise<{ isValid: boolean; computedHash: string; savedHash: string }> {
  if (!step?.signedRecordHash) {
    return { isValid: false, computedHash: '', savedHash: '' };
  }
  const normalizedPayload = normalizeIncidentRecordForHash(
    accidentRecord,
    accidentRecord?.siteId || '',
    step?.approvalLineSnapshot || [],
    documentVersion
  );
  const payloadStr = stableStringify(normalizedPayload);
  const computedHash = await createSha256Hash(payloadStr);
  return {
    isValid: computedHash === step.signedRecordHash,
    computedHash,
    savedHash: step.signedRecordHash
  };
}
