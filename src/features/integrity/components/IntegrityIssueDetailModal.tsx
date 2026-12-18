/**
 * @file IntegrityIssueDetailModal.tsx
 * @description 진단 이슈 상세 정보 및 연관 문서 추적 팝업
 */

import React from 'react';
import { AlertCircle, AlertTriangle, Info, ShieldAlert, X, Link, ArrowUpRight, CheckCircle2 } from 'lucide-react';
import { IntegrityIssue } from '../types';

interface IntegrityIssueDetailModalProps {
  issue: IntegrityIssue;
  onOpenRepairModal: (issue: IntegrityIssue) => void;
  onClose: () => void;
}

export function IntegrityIssueDetailModal({
  issue,
  onOpenRepairModal,
  onClose,
}: IntegrityIssueDetailModalProps) {
  const getSeverityBadge = (severity: IntegrityIssue['severity']) => {
    switch (severity) {
      case 'critical':
        return <span className="bg-rose-600 text-white font-black text-[10px] px-2.5 py-0.5 rounded-full flex items-center gap-1"><ShieldAlert className="w-3 h-3" /> Critical</span>;
      case 'error':
        return <span className="bg-rose-100 text-rose-800 font-bold text-[10px] px-2.5 py-0.5 rounded-full flex items-center gap-1"><AlertCircle className="w-3 h-3" /> Error</span>;
      case 'warning':
        return <span className="bg-amber-100 text-amber-800 font-bold text-[10px] px-2.5 py-0.5 rounded-full flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> Warning</span>;
      default:
        return <span className="bg-slate-100 text-slate-700 font-bold text-[10px] px-2.5 py-0.5 rounded-full flex items-center gap-1"><Info className="w-3 h-3" /> Info</span>;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-3xl max-w-2xl w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up">
        
        {/* 헤더 */}
        <div className="px-6 py-5 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div>
              <div className="flex items-center gap-2 mb-1">
                {getSeverityBadge(issue.severity)}
                <span className="text-[11px] font-mono text-slate-400">{issue.issueType}</span>
              </div>
              <h3 className="text-sm font-black text-white">{issue.title}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 본문 */}
        <div className="p-6 overflow-y-auto space-y-4 text-xs text-slate-700 leading-relaxed">
          
          {/* 사업장 및 연도/분기 메타 */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 bg-slate-50 p-3 rounded-2xl border border-slate-200 text-[11px]">
            <div>
              <span className="text-slate-400 font-bold block">사업장</span>
              <strong className="text-slate-800 font-black">{issue.workplaceName || '전체 시스템'}</strong>
            </div>
            <div>
              <span className="text-slate-400 font-bold block">적용 분기</span>
              <strong className="text-slate-800 font-black">{issue.quarterKey || 'N/A'}</strong>
            </div>
            <div>
              <span className="text-slate-400 font-bold block">원본 컬렉션</span>
              <strong className="text-indigo-600 font-mono font-bold">{issue.sourceCollection}</strong>
            </div>
            <div>
              <span className="text-slate-400 font-bold block">복구 가능성</span>
              <strong className="text-emerald-700 font-bold uppercase">{issue.repairability}</strong>
            </div>
          </div>

          {/* 문제 요약 */}
          <div className="space-y-1">
            <h4 className="text-xs font-black text-slate-900">현상 요약</h4>
            <p className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-medium leading-relaxed">
              {issue.summary}
            </p>
          </div>

          {/* 진단된 원인 */}
          <div className="space-y-1">
            <h4 className="text-xs font-black text-slate-900">시스템 원인 분석</h4>
            <p className="p-3 bg-amber-50/60 border border-amber-200 text-amber-900 rounded-xl font-medium leading-relaxed">
              {issue.detectedCause}
            </p>
          </div>

          {/* 영향을 받는 기능 목록 */}
          {issue.affectedFeatures && issue.affectedFeatures.length > 0 && (
            <div className="space-y-1">
              <h4 className="text-xs font-black text-slate-900">영향을 받는 시스템 기능</h4>
              <div className="flex gap-1.5 flex-wrap">
                {issue.affectedFeatures.map((f, idx) => (
                  <span key={idx} className="bg-indigo-50 border border-indigo-100 text-indigo-800 text-[10.5px] font-bold px-2.5 py-1 rounded-lg">
                    · {f}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 연관 문서 리스트 */}
          {issue.relatedDocuments && issue.relatedDocuments.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-black text-slate-900 flex items-center gap-1">
                <Link className="w-3.5 h-3.5 text-indigo-600" />
                <span>연관 문서 구조체</span>
              </h4>
              <div className="space-y-1">
                {issue.relatedDocuments.map((doc, idx) => (
                  <div key={idx} className="flex items-center justify-between bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-[11px]">
                    <span className="font-mono text-indigo-700 font-bold">{doc.collection} / {doc.documentId}</span>
                    <span className="bg-slate-200 text-slate-700 px-2 py-0.5 rounded text-[10px] font-bold">{doc.relationship}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 권장 조치 가이드 */}
          <div className="bg-slate-900 text-slate-200 p-4 rounded-2xl space-y-1">
            <strong className="text-xs font-black text-indigo-300 block">권장 보정 조치</strong>
            <p className="text-[11.5px] text-slate-300 leading-relaxed">{issue.recommendedAction}</p>
          </div>

        </div>

        {/* 푸터 */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
          <span className="text-[10.5px] font-mono text-slate-400">ID: {issue.id}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition cursor-pointer"
            >
              닫기
            </button>
            {issue.status !== 'repaired' && issue.repairability !== 'manualOnly' && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenRepairModal(issue);
                }}
                className="px-4 py-2 text-xs font-black bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl shadow-xs transition flex items-center gap-1 cursor-pointer"
              >
                <span>복구 미리보기 및 실행</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
