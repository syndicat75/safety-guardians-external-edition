/**
 * @file safetyDailyLogHash.ts
 * @description 업무일지 무결성 검증을 위한 SHA-256 해시 생성 유틸리티입니다.
 */

import { SafetyDailyLog } from '../types';

/**
 * 주어진 문자열 데이터의 SHA-256 해시를 생성합니다.
 */
export async function generateSHA256(message: string): Promise<string> {
  try {
    const msgBuffer = new TextEncoder().encode(message);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (error) {
    console.error('Failed to generate SHA-256 hash', error);
    // fallback hash in case of environment limitation
    let hash = 0;
    for (let i = 0; i < message.length; i++) {
      const char = message.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash |= 0; // Convert to 32bit integer
    }
    return 'fallback_' + Math.abs(hash).toString(16) + '_' + message.length;
  }
}

/**
 * 일지 내용의 특정 검증 대상 필드만 추출하여 해시 대상이 되는 안정적 문자열로 정규화 직렬화합니다.
 */
export function serializeLogForHashing(log: Partial<SafetyDailyLog>): string {
  const target = {
    id: log.id || '',
    siteId: log.siteId || '',
    workDate: log.workDate || '',
    mainWorkContents: (log.mainWorkContents || '').trim(),
    safetyInstructions: (log.safetyInstructions || '').trim(),
    regularWorkerCount: log.regularWorkerCount ?? log.employeeCount ?? 0,
    contractWorkerCount: log.contractWorkerCount ?? log.contractorCount ?? 0,
    mtTransportOperatorCount: log.mtTransportOperatorCount ?? 0,
    totalWorkerCount: log.totalWorkerCount || 0,
    dailySafetyWorkHours: log.dailySafetyWorkHours || 0,
    safetyCheckItems: (log.safetyCheckItems || []).map(i => ({
      itemId: i.itemId,
      status: i.status,
      actionText: (i.actionText || '').trim(),
      remark: (i.remark || '').trim(),
    })),
    trainingRecords: (log.trainingRecords || []).map(r => ({
      trainingType: r.trainingType,
      participantCount: r.participantCount,
      timeAndPlace: r.timeAndPlace,
      content: r.content,
    })),
    accidentRecords: (log.accidentRecords || []).map(a => ({
      affiliationAndName: a.affiliationAndName,
      occurredAt: a.occurredAt,
      location: a.location,
      severityAndDescription: a.severityAndDescription,
    })),
    contractWorkRecords: (log.contractWorkRecords || []).map(c => ({
      contractorName: c.contractorName,
      startDate: c.startDate,
      endDate: c.endDate,
      workDescription: c.workDescription,
      hazardsAndControls: c.hazardsAndControls,
    })),
    hazardActionRecords: (log.hazardActionRecords || []).map(h => ({
      hazardDescription: h.hazardDescription,
      location: h.location,
      correctiveAction: h.correctiveAction,
      dueDate: h.dueDate,
    })),
  };

  return JSON.stringify(target);
}

/**
 * 업무일지의 전체 해시값을 생성합니다.
 */
export async function generateLogContentHash(log: Partial<SafetyDailyLog>): Promise<string> {
  const serialized = serializeLogForHashing(log);
  return await generateSHA256(serialized);
}
