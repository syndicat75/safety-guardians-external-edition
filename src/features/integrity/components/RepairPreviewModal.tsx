/**
 * @file RepairPreviewModal.tsx
 * @description 데이터 복구 사전 검증 및 관리자 확인 승인 팝업 모달
 */

import React, { useState } from 'react';
import { ShieldCheck, AlertTriangle, ArrowRight, CheckCircle2, X, RefreshCw, Database, Lock } from 'lucide-react';
import { IntegrityIssue } from '../types';

interface RepairPreviewModalProps {
  issue: IntegrityIssue;
  onConfirmRepair: (issue: IntegrityIssue, note: string) => Promise<void>;
  onClose: () => void;
}

export function RepairPreviewModal({
  issue,
  onConfirmRepair,
  onClose,
}: RepairPreviewModalProps) {
  const [note, setNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const preview = issue.repairPreview;

  const handleExecute = async () => {
    setIsSubmitting(true);
    try {
      await onConfirmRepair(issue, note);
      onClose();
    } catch (err) {
      console.error('Repair execution failed in modal:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-3xl max-w-2xl w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up">
        
        {/* 헤더 */}
        <div className="px-6 py-5 bg-indigo-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-800 rounded-xl border border-indigo-700">
              <ShieldCheck className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-sm font-black tracking-tight text-white flex items-center gap-2">
                <span>데이터 안전 복구 사전 승인</span>
                <span className="text-[10px] bg-indigo-700/80 text-indigo-200 font-bold px-2 py-0.5 rounded-full border border-indigo-600">
                  {issue.repairability === 'automatic' ? '자동 복구' : '검토 필요'}
                </span>
              </h3>
              <p className="text-[11px] text-indigo-200 mt-0.5 font-medium">
                {issue.workplaceName || '전체 시스템'} · {issue.title}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-indigo-800 text-indigo-300 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 본문 */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs text-slate-700 leading-relaxed">
          
          {/* 안전 보장 안내 배너 */}
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-start gap-3 text-emerald-950">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <strong className="text-xs font-black text-emerald-900 block mb-0.5">
                원자적 스냅샷(Pre-repair Snapshot) 자동 생성
              </strong>
              <p className="text-[11px] text-emerald-800 leading-relaxed">
                복구 실행 즉시 원본 데이터 스냅샷이 <code className="font-mono bg-emerald-100 px-1 rounded">integrity_repair_snapshots</code> 컬렉션에 백업되며, 원본 데이터의 물리적 삭제나 덮어쓰기 없이 지정된 항목만 원자적으로 보정됩니다.
              </p>
            </div>
          </div>

          {/* 원인 및 문제 요약 */}
          <div className="bg-slate-50 border border-slate-200 p-4 rounded-2xl space-y-2">
            <div className="flex justify-between items-center text-[11px]">
              <span className="font-bold text-slate-500">감지된 불일치 원인:</span>
              <span className="font-mono text-slate-600">{issue.sourceCollection} / {issue.sourceDocumentId}</span>
            </div>
            <p className="font-bold text-slate-800 text-xs">{issue.summary}</p>
            <p className="text-[11px] text-slate-500">{issue.detectedCause}</p>
          </div>

          {/* 현재 값 VS 복구 예상 값 대조 */}
          <div className="space-y-2">
            <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 text-indigo-600" />
              <span>데이터 변경 대조 (Before vs After)</span>
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* 현재 상태 */}
              <div className="bg-rose-50/70 border border-rose-200 rounded-2xl p-3.5">
                <span className="text-[10px] font-black uppercase text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full inline-block mb-2">
                  Current (현재 불일치)
                </span>
                <pre className="text-[10.5px] font-mono text-rose-950 bg-white/80 p-2.5 rounded-xl border border-rose-100 overflow-x-auto max-h-36">
                  {JSON.stringify(issue.currentValue, null, 2)}
                </pre>
              </div>

              {/* 복구 후 예상 */}
              <div className="bg-indigo-50/70 border border-indigo-200 rounded-2xl p-3.5">
                <span className="text-[10px] font-black uppercase text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full inline-block mb-2">
                  Expected (복구 보정치)
                </span>
                <pre className="text-[10.5px] font-mono text-indigo-950 bg-white/80 p-2.5 rounded-xl border border-indigo-100 overflow-x-auto max-h-36">
                  {JSON.stringify(preview?.fieldsToUpdate || issue.expectedValue, null, 2)}
                </pre>
              </div>
            </div>
          </div>

          {/* 보존되는 필드 및 영향 범위 */}
          {preview?.fieldsToPreserve && preview.fieldsToPreserve.length > 0 && (
            <div className="bg-slate-50 border border-slate-200 p-3.5 rounded-2xl flex items-center justify-between text-[11px]">
              <span className="font-bold text-slate-600">보존되는 원본 데이터 (Keep Intact):</span>
              <div className="flex gap-1.5 flex-wrap">
                {preview.fieldsToPreserve.map((f) => (
                  <span key={f} className="bg-white border border-slate-300 font-mono text-slate-700 text-[10px] px-2 py-0.5 rounded-md font-bold">
                    {f}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 사유 기록 입력 */}
          <div>
            <label className="block text-xs font-black text-slate-700 mb-1">
              복구 사유 및 관리자 승인 메모 (선택사항)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="예: 정기 정합성 진단 후 불일치 항목 원자적 스냅샷 승인 보정"
              className="w-full text-xs p-3 bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:border-indigo-500 focus:outline-none transition"
            />
          </div>

        </div>

        {/* 푸터 컨트롤러 */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
          <span className="text-[11px] text-slate-500 font-bold flex items-center gap-1">
            <Lock className="w-3.5 h-3.5 text-slate-400" />
            관리자 최고 권한 트랜잭션
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-200 rounded-xl transition cursor-pointer"
            >
              취소
            </button>
            <button
              type="button"
              onClick={handleExecute}
              disabled={isSubmitting}
              className="px-5 py-2.5 text-xs font-black bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl shadow-md transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>스냅샷 및 복구 중...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>복구 승인 실행</span>
                </>
              )}
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}
