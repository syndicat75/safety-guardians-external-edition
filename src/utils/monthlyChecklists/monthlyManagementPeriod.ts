import type { Workplace } from '../../types';
import type { MonthlyChecklistAnnualRecord, MonthlyInspectionData } from '../../types/monthlyChecklist';

export function normalizeManagementStart(value: unknown): string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : '';
}

export function resolveManagementStart(workplace?: Partial<Workplace> | null): string {
  const explicit = normalizeManagementStart(workplace?.monthlyChecklistStartMonth);
  if (explicit) return explicit;
  // Existing workplaces retain their historic 12-month requirement.
  // The existing Mapo HQ was added to this workflow in December 2026.
  return /^본사\s*[（(]\s*마포\s*[）)]$/.test(String(workplace?.name || '').trim()) ? '2026-12' : '';
}

export function isManagementPeriodMarker(data?: MonthlyInspectionData): boolean {
  return data?.status === 'not_applicable' && !!normalizeManagementStart(data.managementPeriodExcludedFrom)
    && !data.inspectorApproval && !data.inspectorSignature && !Object.keys(data.results || {}).length
    && !data.completedAt && !data.completedByUid && !data.approvalHistory?.length;
}

function hasExistingWork(data?: MonthlyInspectionData): boolean {
  if (!data || isManagementPeriodMarker(data)) return false;
  return data.status !== 'unwritten' || !!data.inspectorApproval || !!data.inspectorSignature ||
    !!data.completedAt || !!data.completedByUid || !!data.approvalHistory?.length ||
    !!data.monthlySummaryRemarks?.trim() || !!Object.keys(data.results || {}).length;
}

export function isMonthOutsideManagement(record: MonthlyChecklistAnnualRecord, month: number, start?: string): boolean {
  const data = record.monthlyData?.[String(month)];
  // Pending/approved records retain the scope captured at submission.
  if (record.approvalStatus === 'pending_approval' || record.approvalStatus === 'approved' || start === undefined) {
    return isManagementPeriodMarker(data) && `${record.year}-${String(month).padStart(2, '0')}` < data!.managementPeriodExcludedFrom!;
  }
  const boundary = normalizeManagementStart(start);
  return !!boundary && `${record.year}-${String(month).padStart(2, '0')}` < boundary && !hasExistingWork(data);
}

export function managementMonths(record: MonthlyChecklistAnnualRecord, start?: string): number[] {
  return Array.from({length:12}, (_,i) => i+1).filter(m => !isMonthOutsideManagement(record, m, start));
}

/** Save exclusions as explicit non-inspection markers, not as completed inspections. Never replace existing work. */
export function prepareManagementPeriod(record: MonthlyChecklistAnnualRecord, start: string): MonthlyChecklistAnnualRecord {
  const data = {...record.monthlyData};
  for (let month = 1; month <= 12; month++) {
    const key = String(month);
    const previous = data[key];
    if (isMonthOutsideManagement(record, month, start)) {
      data[key] = { ...(previous || {month, results:{}}), month, status:'not_applicable', results:{},
        managementPeriodExcludedFrom:start, monthlySummaryRemarks:'월별점검표 관리 시작 전 (실제 점검 미실시)',
        inspectorSignature:null, completedAt:null, completedByUid:null };
    } else if (isManagementPeriodMarker(previous)) {
      const {managementPeriodExcludedFrom, ...rest} = previous;
      data[key] = {...rest, status:'unwritten', monthlySummaryRemarks:''};
    }
  }
  return {...record, monthlyData:data};
}
