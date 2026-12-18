/**
 * @file monthlyChecklistCrypto.ts
 * @description 월별 점검표 전자확인 및 연간대장 전자승인을 위한 SHA-256 해시 생성, 
 *              안정적 직렬화(stableStringify), 문서확인번호(verificationCode) 생성 및 무결성 검증 유틸리티 파일입니다.
 */

import { MonthlyChecklistAnnualRecord, MonthlyInspectionData, InspectorAccountApproval, GeneralManagerAccountApproval } from '../../types/monthlyChecklist';
import { logFunctionCall, logEvent } from '../logger';

/**
 * @function stableStringify
 * @description 객체 및 배열의 키를 알파벳 순으로 정렬하여 결정론적(deterministic)인 JSON 문자열을 생성합니다.
 *              Timestamp, Date 및 커스텀 객체는 표준 ISO 문자열로 정규화합니다.
 * @param {unknown} value - 직렬화할 데이터
 * @returns {string} 정렬된 JSON 문자열
 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }

  // Date 또는 Firestore Timestamp 객체 정규화
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  const obj = value as Record<string, unknown>;
  if (typeof obj.toDate === 'function') {
    try {
      return JSON.stringify((obj.toDate() as Date).toISOString());
    } catch {
      // fallback
    }
  }

  if (typeof obj.seconds === 'number') {
    return JSON.stringify(new Date(obj.seconds * 1000).toISOString());
  }

  if (Array.isArray(value)) {
    return '[' + value.map((item) => stableStringify(item)).join(',') + ']';
  }

  const keys = Object.keys(obj).sort();
  return (
    '{' +
    keys
      .map((key) => JSON.stringify(key) + ':' + stableStringify(obj[key]))
      .join(',') +
    '}'
  );
}

/**
 * @function createSha256Hash
 * @description Web Crypto API(crypto.subtle.digest)를 사용하여 대상 데이터의 SHA-256 헥사(Hex) 해시 문자열을 생성합니다.
 * @param {unknown} payload - 해시를 계산할 페이로드 데이터
 * @returns {Promise<string>} 64자리 16진수 해시 문자열
 */
export async function createSha256Hash(payload: unknown): Promise<string> {
  logFunctionCall('monthlyChecklistCrypto.createSha256Hash');
  const jsonString = stableStringify(payload);
  const encoder = new TextEncoder();
  const data = encoder.encode(jsonString);

  if (!crypto || !crypto.subtle) {
    throw new Error('현재 브라우저 환경에서 Web Crypto API를 지원하지 않습니다.');
  }

  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  
  logEvent('CRYPTO', `Generated SHA-256 hash: ${hashHex.substring(0, 12)}...`);
  return hashHex;
}

/**
 * @function createVerificationCode
 * @description SHA-256 해시 문자열의 앞 12자리를 대문자로 변환하고 4자리 단위 하이픈으로 구분하여 짧은 문서확인번호를 생성합니다.
 *              예: "7b8f2b914a62..." -> "7B8F-2B91-4A62"
 * @param {string} hashHex - 64자리 SHA-256 해시 문자열
 * @returns {string} 문서확인번호 (e.g. "7B8F-2B91-4A62")
 */
export function createVerificationCode(hashHex: string): string {
  logFunctionCall('monthlyChecklistCrypto.createVerificationCode', { hashHexPrefix: hashHex.substring(0, 8) });
  if (!hashHex || hashHex.length < 12) {
    return '0000-0000-0000';
  }
  const cleanHex = hashHex.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  const part1 = cleanHex.substring(0, 4).padStart(4, '0');
  const part2 = cleanHex.substring(4, 8).padStart(4, '0');
  const part3 = cleanHex.substring(8, 12).padStart(4, '0');
  return `${part1}-${part2}-${part3}`;
}

/**
 * @function buildMonthlyChecklistHashPayload
 * @description 월별 점검표 전자확인 해시 생성용 정규화 페이로드 객체를 생성합니다.
 *              변경 가능한 시간(updatedAt)이나 UI 상태를 제외하고 점검 결과의 핵심 내용만 포함합니다.
 * @param {object} params - 페이로드 구성 파라미터
 * @returns {object} 정규화된 페이로드 객체
 */
export function buildMonthlyChecklistHashPayload(params: {
  workplaceId: string;
  templateId: string;
  templateVersion?: number;
  workplaceConfigVersion?: number;
  year: number;
  month: number;
  inspectionDate?: string;
  assetSnapshots?: any[];
  criteriaSnapshots?: any[];
  results?: Record<string, any>;
  monthlyRemarks?: string;
  recordVersion?: number;
}): Record<string, unknown> {
  logFunctionCall('monthlyChecklistCrypto.buildMonthlyChecklistHashPayload', {
    workplaceId: params.workplaceId,
    month: params.month,
  });

  // results 정규화 (셀별 result, remarks만 추출)
  const normalizedResults: Record<string, { result: string; remarks: string }> = {};
  if (params.results) {
    Object.keys(params.results)
      .sort()
      .forEach((key) => {
        const cell = params.results![key];
        if (cell && cell.result) {
          normalizedResults[key] = {
            result: String(cell.result).trim(),
            remarks: String(cell.remarks || '').trim(),
          };
        }
      });
  }

  // 자산 스냅샷 정규화
  const normalizedAssets = (params.assetSnapshots || []).map((a) => ({
    assetId: String(a.assetId || a.id || ''),
    assetName: String(a.assetName || '').trim(),
    location: String(a.location || '').trim(),
    quantity: Number(a.quantity) || 1,
  }));

  // 점검항목 스냅샷 정규화
  const normalizedCriteria = (params.criteriaSnapshots || []).map((c) => ({
    criterionId: String(c.criterionId || c.id || ''),
    criterionText: String(c.criterionText || '').trim(),
    required: c.required !== false,
  }));

  return {
    workplaceId: String(params.workplaceId || '').trim(),
    templateId: String(params.templateId || '').trim(),
    templateVersion: Number(params.templateVersion) || 1,
    workplaceConfigVersion: Number(params.workplaceConfigVersion) || 1,
    year: Number(params.year),
    month: Number(params.month),
    inspectionDate: String(params.inspectionDate || '').trim(),
    assetSnapshots: normalizedAssets,
    criteriaSnapshots: normalizedCriteria,
    results: normalizedResults,
    monthlyRemarks: String(params.monthlyRemarks || '').trim(),
    recordVersion: Number(params.recordVersion) || 1,
  };
}

/**
 * @function buildAnnualChecklistHashPayload
 * @description 연간 점검대장 안전보건총괄책임자 전자승인 해시 생성용 정규화 페이로드 객체를 생성합니다.
 * @param {object} params - 연간 대장 해시 파라미터
 * @returns {object} 정규화된 연간 페이로드 객체
 */
export function buildAnnualChecklistHashPayload(params: {
  workplaceId: string;
  templateId: string;
  year: number;
  monthlySnapshots: Array<{
    month: number;
    recordVersion?: number;
    signedRecordHash?: string;
    verificationCode?: string;
    status: string;
    managementPeriodExcludedFrom?: string;
  }>;
  annualSummaryRemarks?: string;
  revisionNumber?: number;
}): Record<string, unknown> {
  logFunctionCall('monthlyChecklistCrypto.buildAnnualChecklistHashPayload', {
    workplaceId: params.workplaceId,
    year: params.year,
  });

  const sortedMonthlySnapshots = (params.monthlySnapshots || [])
    .map((m) => ({
      month: Number(m.month),
      recordVersion: Number(m.recordVersion) || 1,
      signedRecordHash: String(m.signedRecordHash || ''),
      verificationCode: String(m.verificationCode || ''),
      status: String(m.status || ''),
      ...(m.managementPeriodExcludedFrom ? { managementPeriodExcludedFrom: String(m.managementPeriodExcludedFrom) } : {}),
    }))
    .sort((a, b) => a.month - b.month);

  return {
    workplaceId: String(params.workplaceId || '').trim(),
    templateId: String(params.templateId || '').trim(),
    year: Number(params.year),
    monthlySnapshots: sortedMonthlySnapshots,
    annualSummaryRemarks: String(params.annualSummaryRemarks || '').trim(),
    revisionNumber: Number(params.revisionNumber) || 0,
  };
}

/**
 * @function verifyMonthlyChecklistIntegrity
 * @description 점검 데이터로 해시를 재계산하여 저장된 전자확인 해시와 일치하는지 무결성을 검증합니다.
 * @param {MonthlyInspectionData} monthData - 해당 월의 점검 데이터
 * @param {object} meta - 점검표 메타 정보 (workplaceId, templateId, year)
 * @returns {Promise<{ isValid: boolean; computedHash: string; storedHash: string }>} 무결성 검증 결과
 */
export async function verifyMonthlyChecklistIntegrity(
  monthData: MonthlyInspectionData,
  meta: { workplaceId: string; templateId: string; year: number }
): Promise<{ isValid: boolean; computedHash: string; storedHash: string }> {
  logFunctionCall('monthlyChecklistCrypto.verifyMonthlyChecklistIntegrity', { month: monthData.month });

  const approval = monthData.inspectorApproval;
  if (!approval || !approval.signedRecordHash) {
    return { isValid: false, computedHash: '', storedHash: '' };
  }

  const payload = buildMonthlyChecklistHashPayload({
    workplaceId: meta.workplaceId,
    templateId: meta.templateId,
    workplaceConfigVersion: monthData.configVersion || 1,
    year: meta.year,
    month: monthData.month,
    inspectionDate: monthData.inspectionDate || monthData.completedAt || '',
    assetSnapshots: monthData.assetSnapshots,
    criteriaSnapshots: monthData.criteriaSnapshots,
    results: monthData.results,
    monthlyRemarks: monthData.monthlySummaryRemarks,
    recordVersion: approval.recordVersion || monthData.recordVersion || 1,
  });

  const computedHash = await createSha256Hash(payload);
  const isValid = computedHash === approval.signedRecordHash;

  logEvent('INTEGRITY', `Monthly checklist ${monthData.month}m integrity check: ${isValid ? 'VALID' : 'INVALID'}`);
  return {
    isValid,
    computedHash,
    storedHash: approval.signedRecordHash,
  };
}

/**
 * @function verifyAnnualChecklistIntegrity
 * @description 연간 대장의 안전보건총괄책임자 전자승인 해시 무결성을 재검증합니다.
 * @param {MonthlyChecklistAnnualRecord} annualRecord - 연간 대장 레코드
 * @returns {Promise<{ isValid: boolean; computedHash: string; storedHash: string }>} 무결성 검증 결과
 */
export async function verifyAnnualChecklistIntegrity(
  annualRecord: MonthlyChecklistAnnualRecord
): Promise<{ isValid: boolean; computedHash: string; storedHash: string }> {
  logFunctionCall('monthlyChecklistCrypto.verifyAnnualChecklistIntegrity', { recordId: annualRecord.id });

  const approval = annualRecord.generalManagerAccountApproval;
  if (!approval || !approval.annualRecordHash) {
    return { isValid: false, computedHash: '', storedHash: '' };
  }

  const monthlySnapshots = Object.keys(annualRecord.monthlyData || {}).map((mKey) => {
    const mData = annualRecord.monthlyData[mKey];
    return {
      month: Number(mKey),
      recordVersion: mData?.inspectorApproval?.recordVersion || mData?.recordVersion || 1,
      signedRecordHash: mData?.inspectorApproval?.signedRecordHash || '',
      verificationCode: mData?.inspectorApproval?.verificationCode || '',
      status: mData?.status || '',
      managementPeriodExcludedFrom: mData?.managementPeriodExcludedFrom,
    };
  });

  const payload = buildAnnualChecklistHashPayload({
    workplaceId: annualRecord.workplaceId,
    templateId: annualRecord.templateId,
    year: annualRecord.year,
    monthlySnapshots,
    revisionNumber: annualRecord.revisionNumber || 0,
  });

  const computedHash = await createSha256Hash(payload);
  const isValid = computedHash === approval.annualRecordHash;

  logEvent('INTEGRITY', `Annual record ${annualRecord.id} integrity check: ${isValid ? 'VALID' : 'INVALID'}`);
  return {
    isValid,
    computedHash,
    storedHash: approval.annualRecordHash,
  };
}
