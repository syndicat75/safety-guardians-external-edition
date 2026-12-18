/**
 * @file IntegrityIssueList.tsx
 * @description 진단 이슈 목록 테이블, 셀렉트 체크박스 및 일괄 복구 트리거 컴포넌트
 */

import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Info,
  ShieldAlert,
  Wrench,
  Eye,
  CheckCircle2,
  Download,
  CheckSquare,
  Square,
  Sparkles,
} from 'lucide-react';
import { IntegrityIssue } from '../types';

interface IntegrityIssueListProps {
  issues: IntegrityIssue[];
  onOpenDetailModal: (issue: IntegrityIssue) => void;
  onOpenRepairModal: (issue: IntegrityIssue) => void;
  onBulkRepairSelected: (selectedIssues: IntegrityIssue[]) => Promise<void>;
  isProcessingBulk: boolean;
}

export function IntegrityIssueList({
  issues,
  onOpenDetailModal,
  onOpenRepairModal,
  onBulkRepairSelected,
  isProcessingBulk,
}: IntegrityIssueListProps) {
  const [selectedIssueIds, setSelectedIssueIds] = useState<Set<string>>(new Set());

  const toggleSelectAll = () => {
    if (selectedIssueIds.size === issues.length) {
      setSelectedIssueIds(new Set());
    } else {
      setSelectedIssueIds(new Set(issues.map((i) => i.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    const next = new Set(selectedIssueIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedIssueIds(next);
  };

  const handleExportCSV = () => {
    if (issues.length === 0) return;

    const headers = [
      'ID',
      '유형(IssueType)',
      '심각도(Severity)',
      '사업장(Workplace)',
      '분기(QuarterKey)',
      '컬렉션(Collection)',
      '문서ID(DocId)',
      '제목(Title)',
      '요약(Summary)',
      '복구가능성(Repairability)',
      '상태(Status)',
      '감지일시(DetectedAt)',
    ];

    const rows = issues.map((i) => [
      i.id,
      i.issueType,
      i.severity,
      `"${(i.workplaceName || '').replace(/"/g, '""')}"`,
      i.quarterKey || '',
      i.sourceCollection,
      i.sourceDocumentId,
      `"${(i.title || '').replace(/"/g, '""')}"`,
      `"${(i.summary || '').replace(/"/g, '""')}"`,
      i.repairability,
      i.status,
      i.detectedAt,
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `integrity_diagnostic_issues_${new Date().toISOString().substring(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const getSeverityBadge = (severity: IntegrityIssue['severity']) => {
    switch (severity) {
      case 'critical':
        return (
          <span className="bg-rose-600 text-white font-black text-[10px] px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
            <ShieldAlert className="w-3 h-3" /> Critical
          </span>
        );
      case 'error':
        return (
          <span className="bg-rose-100 text-rose-800 font-extrabold text-[10px] px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
            <AlertCircle className="w-3 h-3" /> Error
          </span>
        );
      case 'warning':
        return (
          <span className="bg-amber-100 text-amber-800 font-extrabold text-[10px] px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
            <AlertTriangle className="w-3 h-3" /> Warning
          </span>
        );
      default:
        return (
          <span className="bg-slate-100 text-slate-700 font-bold text-[10px] px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
            <Info className="w-3 h-3" /> Info
          </span>
        );
    }
  };

  const selectedIssuesList = issues.filter((i) => selectedIssueIds.has(i.id));
  const autoRepairableSelected = selectedIssuesList.filter((i) => i.repairability === 'automatic' && i.status !== 'repaired');

  return (
    <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
      
      {/* 바 상단 컨트롤러 */}
      <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={toggleSelectAll}
            className="flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-slate-900 transition cursor-pointer select-none"
          >
            {selectedIssueIds.size === issues.length && issues.length > 0 ? (
              <CheckSquare className="w-4 h-4 text-indigo-600" />
            ) : (
              <Square className="w-4 h-4 text-slate-400" />
            )}
            <span>전체 선택 ({selectedIssueIds.size}/{issues.length})</span>
          </button>

          {selectedIssueIds.size > 0 && (
            <span className="text-[11px] text-indigo-600 font-bold bg-indigo-50 px-2.5 py-1 rounded-full border border-indigo-100">
              {autoRepairableSelected.length}개 자동 복구 가능 항목 포함됨
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {selectedIssueIds.size > 0 && autoRepairableSelected.length > 0 && (
            <button
              type="button"
              disabled={isProcessingBulk}
              onClick={() => onBulkRepairSelected(autoRepairableSelected)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-black text-xs rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>선택 {autoRepairableSelected.length}건 일괄 승인 복구</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportCSV}
            disabled={issues.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            <span>CSV 다운로드</span>
          </button>
        </div>
      </div>

      {/* 목록 레포지토리 */}
      <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
        {issues.length === 0 ? (
          <div className="p-12 text-center text-slate-400 space-y-2">
            <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500 animate-bounce" />
            <p className="text-sm font-black text-slate-700">진단된 데이터 불일치가 없습니다!</p>
            <p className="text-xs text-slate-400">모든 점검기록, 계획 및 대시보드 통계 정합성이 완벽하게 정상 유지되고 있습니다.</p>
          </div>
        ) : (
          issues.map((issue) => {
            const isSelected = selectedIssueIds.has(issue.id);
            const isRepaired = issue.status === 'repaired';

            return (
              <div
                key={issue.id}
                className={`p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 transition ${
                  isRepaired ? 'bg-slate-50/60 opacity-75' : isSelected ? 'bg-indigo-50/40' : 'hover:bg-slate-50/80'
                }`}
              >
                <div className="flex items-start gap-3 flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => toggleSelectOne(issue.id)}
                    className="mt-1 text-slate-400 hover:text-indigo-600 cursor-pointer"
                  >
                    {isSelected ? (
                      <CheckSquare className="w-4 h-4 text-indigo-600" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-300" />
                    )}
                  </button>

                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      {getSeverityBadge(issue.severity)}
                      <span className="font-mono text-[10.5px] font-extrabold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                        {issue.issueType}
                      </span>
                      <span className="text-xs font-black text-slate-800">
                        {issue.workplaceName || '전체 시스템'}
                      </span>
                      {issue.quarterKey && (
                        <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                          {issue.quarterKey}
                        </span>
                      )}
                      {isRepaired && (
                        <span className="bg-emerald-100 text-emerald-800 font-extrabold text-[10px] px-2 py-0.5 rounded-full flex items-center gap-0.5">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" /> 복구완료
                        </span>
                      )}
                    </div>

                    <h4 className="text-xs font-black text-slate-900 tracking-tight">{issue.title}</h4>
                    <p className="text-[11.5px] text-slate-600 font-medium leading-relaxed line-clamp-2">
                      {issue.summary}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
                  <button
                    type="button"
                    onClick={() => onOpenDetailModal(issue)}
                    className="p-2 bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 rounded-xl transition cursor-pointer"
                    title="상세 진단 정보 보기"
                  >
                    <Eye className="w-4 h-4" />
                  </button>

                  {!isRepaired && issue.repairability !== 'manualOnly' && (
                    <button
                      type="button"
                      onClick={() => onOpenRepairModal(issue)}
                      className="flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-extrabold text-xs rounded-xl shadow-xs transition cursor-pointer"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>복구 승인</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

    </div>
  );
}
