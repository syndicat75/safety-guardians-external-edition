import type { MonthlyChecklistAnnualRecord, MonthlyChecklistTemplate, MonthlyInspectionData } from '../../types/monthlyChecklist';
import type { ImprovementAction } from '../../types';
import { isMonthOutsideManagement, isManagementPeriodMarker } from './monthlyManagementPeriod';
import { hasActionRequiredText } from '../correctiveActionUtils';

export const monthlySourcePrefix = 'monthly:';
export function monthlySourceRef(record: MonthlyChecklistAnnualRecord, month: number): string {
  return [monthlySourcePrefix.slice(0,-1), encodeURIComponent(record.workplaceId), record.year, encodeURIComponent(record.templateId), month].join(':');
}
export function parseMonthlySourceRef(value: string): {workplaceId:string; year:number; templateId:string; month:number} | null {
  if (!value.startsWith(monthlySourcePrefix)) return null;
  const parts = value.split(':');
  if (parts.length !== 5) return null;
  try {
    const year = Number(parts[2]), month = Number(parts[4]);
    const workplaceId = decodeURIComponent(parts[1]), templateId = decodeURIComponent(parts[3]);
    return workplaceId && templateId && Number.isInteger(year) && year >= 2000 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12 ? {workplaceId,year,templateId,month} : null;
  } catch { return null; }
}

export function hasMonthlyVerification(data?: MonthlyInspectionData): boolean {
  return !!data && data.status === 'completed' && !!((data.inspectorApproval?.status === 'approved' && data.inspectorApproval.signedRecordHash) || data.inspectorSignature?.signatureDataUrl);
}
export function monthlyDefects(data?: MonthlyInspectionData) {
  return Object.entries(data?.results || {}).filter(([,cell]) => cell?.result === 'X' || cell?.result === '△');
}
export function missingMonthlyDefectRemarks(data?: MonthlyInspectionData): boolean {
  return monthlyDefects(data).some(([,cell]) => !hasActionRequiredText(cell.remarks));
}
export type MonthlyFollowupAction = ImprovementAction & { monthlySourceMonth:string; monthlySourceGrade:'X'|'△'; monthlySourceHash:string; monthlySourceCell:string };

export function buildMonthlyFollowupActions(record: MonthlyChecklistAnnualRecord, month: number, actor: string, now: string): MonthlyFollowupAction[] {
  const data = record.monthlyData?.[String(month)];
  if (!data || !hasMonthlyVerification(data) || !monthlyDefects(data).length) return [];
  if(data.inspectorApproval?.status !== 'approved' || !data.inspectorApproval.signedRecordHash) throw new Error('과거 이미지 서명 자료의 자동 연결은 지원하지 않습니다. 기존 기록을 유지하고 개선사항을 별도로 확인해 주세요.');
  const approval=data.inspectorApproval;
  if (missingMonthlyDefectRemarks(data)) throw new Error('△ 또는 X 항목의 실제 지적사항을 입력해 주세요.');
  return monthlyDefects(data).map(([key,cell]) => {
    const sourceKey = record.id + '_' + month + '_' + key;
    const id = 'MC_' + sourceKey;
    if (id.includes('/') || id.length > 350 || !key) throw new Error('개선조치 연결용 점검 식별자가 올바르지 않습니다.');
    const asset = data.assetSnapshots?.find(a => key.startsWith(a.assetId + '_') || key === a.assetId);
    const criterion = data.criteriaSnapshots?.find(c => key.endsWith('_' + c.criterionId) || key === c.criterionId);
    const question = [asset?.assetName, criterion?.criterionText].filter(Boolean).join(' · ') || key;
    const grade = cell.result as 'X'|'△';
    const wpId = record.workplaceId;
    const quarter = Math.ceil(month / 3);
    return {
      id, inspectionId: monthlySourceRef(record, month), itemId:key, workplaceId:wpId, siteId:wpId, businessId:wpId,
      workplaceName:record.workplaceName, canonicalWorkplaceName:record.workplaceName,
      inspectionDate:data.inspectionDate || data.completedAt?.slice(0,10) || '',
      quarter:record.year + '년 ' + quarter + '분기', division:'월별 점검표', subDivision:record.templateTitle,
      question, checklistQuestion:question, selectedAnswer:grade === 'X' ? '미흡' : '보통',
      evaluationLabel:grade === 'X' ? '미흡' : '개선 필요', requirement:cell.remarks!,
      inspector:approval.signerName, status:'접수', creationReason:grade === 'X' ? 'poorEvaluation' : 'normalWithImprovementRequirement',
      sourceKey, sourceType:'monthlyChecklist', sourceInspectionType:'monthlyChecklist', sourceInspectionId:record.id,
      sourceChecklistItemId:key, monthlySourceMonth:String(month), monthlySourceGrade:grade,
      monthlySourceHash:approval.signedRecordHash, monthlySourceCell:key,
      createdAt:now, updatedAt:now, createdBy:actor, updatedBy:actor
    };
  });
}
export type MonthlyFollowupRow = {templateId:string; title:string; month:number; status:'completed'|'not_applicable'|'missing'; defects:number; x:number; current:boolean; overdue:boolean};
export type MonthlyFollowupSummary = { year:number; siteId:string; month:number; rows:MonthlyFollowupRow[]; checkedAt:string };
export function buildMonthlyFollowupSummary(siteId:string, year:number, records:MonthlyChecklistAnnualRecord[], templates:Pick<MonthlyChecklistTemplate,'id'|'title'|'status'>[], start:string, todayYear:number, todayMonth:number, checkedAt:string):MonthlyFollowupSummary {
  const limit = year < todayYear ? 12 : year === todayYear ? todayMonth : 0;
  const rows:MonthlyFollowupRow[] = [];
  for (const template of templates.filter(t=>t.status === 'active')) {
    const record = records.find(r=>r.templateId===template.id && r.year===year && r.workplaceId===siteId);
    for (let month=1;month<=limit;month++) {
      const ym = year+'-'+String(month).padStart(2,'0');
      if (record ? isMonthOutsideManagement(record,month,start) : !!start && ym < start) continue;
      const data = record?.monthlyData?.[String(month)];
      const verified = hasMonthlyVerification(data);
      const status = verified ? 'completed' : data?.status === 'not_applicable' && !isManagementPeriodMarker(data) ? 'not_applicable' : 'missing';
      const defects = verified ? monthlyDefects(data) : [];
      rows.push({templateId:template.id,title:template.title,month,status,defects:defects.length,x:defects.filter(([,cell])=>cell.result==='X').length,current:year===todayYear&&month===todayMonth,overdue:status==='missing'&&(year<todayYear||month<todayMonth)});
    }
  }
  return {year,siteId,month:todayMonth,rows,checkedAt};
}
