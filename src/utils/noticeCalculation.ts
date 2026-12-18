/**
 * @file noticeCalculation.ts
 * @description 공지사항 확인율, 업무요청 완료율, 기한 초과 여부 계산 유틸리티입니다.
 *              NaN% 또는 Infinity% 발생을 완전 차단합니다.
 */

import { Notice, NoticeReceipt, NoticeTask } from '../types/notice';
import { safeNumber } from './noticeNormalizer';
import { logFunctionCall } from './logger';

export interface NoticeKPIStats {
  totalTargetSites: number;
  confirmedCount: number;
  unconfirmedCount: number;
  confirmationRate: number; // 0-100
  overdueReceiptCount: number;
  totalTasks: number;
  pendingTasks: number;
  inProgressTasks: number;
  submittedTasks: number;
  returnedTasks: number;
  completedTasks: number;
  completionRate: number; // 0-100
  overdueTaskCount: number;
}

/**
 * @function isDateOverdue
 * @description 지정된 일시(ISO)가 현재 시각보다 이전인지 판별합니다.
 * @param {string | null} dueAt - 마감일시 ISO 문자열
 * @returns {boolean} 기한 초과 여부
 */
export function isDateOverdue(dueAt: string | null): boolean {
  logFunctionCall('isDateOverdue', { dueAt });
  if (!dueAt) return false;
  try {
    const dueTime = new Date(dueAt).getTime();
    if (isNaN(dueTime)) return false;
    return Date.now() > dueTime;
  } catch (_) {
    return false;
  }
}

/**
 * @function calculatePercentage
 * @description 안전하게 백분율을 산출합니다 (0 ~ 100%).
 * @param {number} numerator - 분자
 * @param {number} denominator - 분모
 * @returns {number} 반올림된 소수점 1자리 수치
 */
export function calculatePercentage(numerator: number, denominator: number): number {
  logFunctionCall('calculatePercentage', { numerator, denominator });
  const num = safeNumber(numerator, 0);
  const den = safeNumber(denominator, 0);
  if (den <= 0) return 0;
  const pct = (num / den) * 100;
  if (isNaN(pct) || !isFinite(pct)) return 0;
  return Math.round(pct * 10) / 10;
}

/**
 * @function calculateReceiptStats
 * @description 공지 확인 수용체 목록으로부터 KPI 통계 수치를 집계합니다.
 */
export function calculateReceiptStats(receipts: NoticeReceipt[]): {
  totalTargetSites: number;
  confirmedCount: number;
  unconfirmedCount: number;
  confirmationRate: number;
  overdueReceiptCount: number;
} {
  logFunctionCall('calculateReceiptStats', { receiptsLength: receipts.length });
  const totalTargetSites = receipts.length;
  let confirmedCount = 0;
  let overdueReceiptCount = 0;

  receipts.forEach(r => {
    if (r.status === 'confirmed') {
      confirmedCount++;
    }
    if (r.isOverdue || (r.status === 'pending' && isDateOverdue(r.dueAt))) {
      overdueReceiptCount++;
    }
  });

  const unconfirmedCount = totalTargetSites - confirmedCount;
  const confirmationRate = calculatePercentage(confirmedCount, totalTargetSites);

  return {
    totalTargetSites,
    confirmedCount,
    unconfirmedCount,
    confirmationRate,
    overdueReceiptCount
  };
}

/**
 * @function calculateTaskStats
 * @description 업무요청 목록으로부터 KPI 집계 수치를 계산합니다.
 */
export function calculateTaskStats(tasks: NoticeTask[]): {
  totalTasks: number;
  unreadTasks: number;
  confirmedTasks: number;
  inProgressTasks: number;
  submittedTasks: number;
  returnedTasks: number;
  completedTasks: number;
  overdueTaskCount: number;
  completionRate: number;
} {
  logFunctionCall('calculateTaskStats', { tasksLength: tasks.length });
  const totalTasks = tasks.length;
  let unreadTasks = 0;
  let confirmedTasks = 0;
  let inProgressTasks = 0;
  let submittedTasks = 0;
  let returnedTasks = 0;
  let completedTasks = 0;
  let overdueTaskCount = 0;

  tasks.forEach(t => {
    if (t.status === 'unread') unreadTasks++;
    else if (t.status === 'confirmed') confirmedTasks++;
    else if (t.status === 'inProgress') inProgressTasks++;
    else if (t.status === 'submitted') submittedTasks++;
    else if (t.status === 'returned') returnedTasks++;
    else if (t.status === 'completed') completedTasks++;

    if (t.isOverdue || (t.status !== 'completed' && isDateOverdue(t.taskDueAt))) {
      overdueTaskCount++;
    }
  });

  const completionRate = calculatePercentage(completedTasks, totalTasks);

  return {
    totalTasks,
    unreadTasks,
    confirmedTasks,
    inProgressTasks,
    submittedTasks,
    returnedTasks,
    completedTasks,
    overdueTaskCount,
    completionRate
  };
}
