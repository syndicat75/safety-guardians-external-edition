/**
 * @file RepairHistoryModal.tsx
 * @description 복구 감사 및 스냅샷 이력 조회 팝업 모달
 */

import React, { useEffect, useState } from 'react';
import { History, X, CheckCircle2, AlertCircle, RefreshCw, Database } from 'lucide-react';
import { IntegrityRepairLog } from '../types';
import { getRepairHistoryLogs } from '../services/integrityRepairService';

interface RepairHistoryModalProps {
  onClose: () => void;
}

export function RepairHistoryModal({ onClose }: RepairHistoryModalProps) {
  const [logs, setLogs] = useState<IntegrityRepairLog[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    getRepairHistoryLogs(30)
      .then((data) => {
        if (isMounted) {
          setLogs(data);
          setIsLoading(false);
        }
      })
      .catch((e) => {
        if (isMounted) setIsLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
      <div className="bg-white rounded-3xl max-w-3xl w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up">
        
        {/* 헤더 */}
        <div className="px-6 py-5 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-indigo-400" />
            <h3 className="text-sm font-black text-white">데이터 복구 감사 이력 및 스냅샷 대장</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 본문 목록 */}
        <div className="p-6 overflow-y-auto space-y-3 min-h-[300px]">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-400 space-y-2">
              <RefreshCw className="w-6 h-6 animate-spin text-indigo-600" />
              <p className="text-xs font-bold">복구 감사 이력을 불러오는 중입니다...</p>
            </div>
          ) : logs.length === 0 ? (
            <div className="text-center py-12 text-slate-400 space-y-1">
              <Database className="w-8 h-8 mx-auto text-slate-300" />
              <p className="text-xs font-bold text-slate-600">최근 실행된 복구 이력이 없습니다.</p>
              <p className="text-[11px] text-slate-400">진단 센터에서 복구를 승인하면 이곳에 감사 로그와 스냅샷 ID가 기록됩니다.</p>
            </div>
          ) : (
            logs.map((log) => (
              <div
                key={log.id}
                className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 hover:border-slate-300 transition text-xs"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {log.result === 'success' ? (
                      <span className="bg-emerald-100 text-emerald-800 font-bold text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" /> 성공
                      </span>
                    ) : (
                      <span className="bg-rose-100 text-rose-800 font-bold text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 text-rose-600" /> 실패
                      </span>
                    )}
                    <span className="font-mono text-indigo-700 font-bold">{log.issueType}</span>
                    <span className="text-slate-400">·</span>
                    <span className="font-bold text-slate-800">{log.workplaceName || '전체 시스템'}</span>
                  </div>
                  <span className="text-[10.5px] font-mono text-slate-400">
                    {new Date(log.performedAt).toLocaleString('ko-KR')}
                  </span>
                </div>

                <p className="text-slate-700 font-medium">
                  작업: {log.action} (문서: <code className="font-mono bg-white px-1 border rounded text-[10.5px]">{log.sourceCollection}/{log.sourceDocumentId}</code>)
                </p>

                {log.snapshotId && (
                  <div className="flex items-center justify-between bg-white p-2 rounded-xl border border-slate-200 text-[10.5px]">
                    <span className="text-slate-500 font-bold">Pre-repair Snapshot ID:</span>
                    <code className="font-mono text-indigo-600 font-bold">{log.snapshotId}</code>
                  </div>
                )}

                <div className="flex items-center justify-between text-[10.5px] text-slate-500 pt-1 border-t border-slate-200/60">
                  <span>실행자: {log.performedByName} ({log.performedByUid})</span>
                  <span>Job ID: {log.repairJobId}</span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* 푸터 */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200 rounded-xl transition cursor-pointer"
          >
            닫기
          </button>
        </div>

      </div>
    </div>
  );
}
