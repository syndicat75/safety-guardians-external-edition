/**
 * @file NoticePrintView.tsx
 * @description 안전보건 공지사항 및 업무요청 서류를 표준 인쇄 및 PDF로 출력하기 위한 전용 컴포넌트입니다.
 */

import React, { useEffect } from 'react';
import { Notice, NoticeReceipt, NoticeTask, NOTICE_CATEGORY_MAP, NOTICE_PRIORITY_MAP } from '../../types/notice';
import { X, Printer, ShieldCheck } from 'lucide-react';
import { logFunctionCall } from '../../utils/logger';
import { normalizeDepartmentName } from '../../config/organizationConfig';

interface NoticePrintViewProps {
  notice: Notice;
  receipt?: NoticeReceipt | null;
  task?: NoticeTask | null;
  onClose: () => void;
}

export default function NoticePrintView({ notice, receipt, task, onClose }: NoticePrintViewProps): React.JSX.Element {
  logFunctionCall('NoticePrintView.Render', { noticeId: notice.id });

  const handleTriggerPrint = () => {
    logFunctionCall('NoticePrintView.handleTriggerPrint');
    window.print();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto print:p-0 print:bg-white print:static print:inset-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl p-6 sm:p-8 space-y-6 print:shadow-none print:border-none print:p-0">
        {/* 화면용 인쇄 조작 헤더 (인쇄 시 숨김) */}
        <div className="flex items-center justify-between border-b border-slate-200 pb-4 print:hidden">
          <div className="flex items-center gap-2">
            <Printer className="w-5 h-5 text-indigo-600" />
            <h3 className="text-sm font-black text-slate-800">공지사항 및 확인 서류 인쇄 / PDF 저장</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTriggerPrint}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-black text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-md cursor-pointer transition"
            >
              <Printer className="w-4 h-4" />
              <span>인쇄하기 (PDF)</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-800 rounded-xl"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 실제 출력물 컨텐츠 영역 */}
        <div className="space-y-6 font-sans text-slate-900">
          {/* 타이틀 헤더 */}
          <div className="border-b-2 border-slate-900 pb-4 text-center space-y-2">
            <span className="text-[10px] font-black tracking-widest text-slate-500 uppercase">
              SAFETY GUARDIANS OFFICIAL NOTICE DOCUMENT
            </span>
            <h1 className="text-xl font-black text-slate-900 tracking-tight">{notice.title}</h1>
            <div className="flex items-center justify-center gap-4 text-xs font-bold text-slate-600 pt-1">
              <span>구분: {NOTICE_CATEGORY_MAP[notice.category] || notice.category}</span>
              <span>•</span>
              <span>발행부서: {normalizeDepartmentName(notice.department)} ({notice.authorName})</span>
              <span>•</span>
              <span>버전: v{notice.version}</span>
            </div>
          </div>

          {/* 주요 서문 */}
          {notice.subtitle && (
            <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs font-bold text-slate-800">
              {notice.subtitle}
            </div>
          )}

          {/* 본문 내용 */}
          <div className="text-xs leading-relaxed whitespace-pre-wrap p-2 min-h-[200px]">
            {notice.content}
          </div>

          {/* 수신확인 감사 서명 블록 */}
          {receipt && receipt.status === 'confirmed' && (
            <div className="border-t-2 border-slate-200 pt-4 space-y-2">
              <h4 className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>사업장 수신확인 및 원자적 타임스탬프 기록</span>
              </h4>
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 grid grid-cols-2 gap-2 text-[11px]">
                <div>확인 사업장: <strong>{receipt.siteName}</strong></div>
                <div>확인자 성명: <strong>{receipt.confirmerName} ({receipt.confirmerPosition || '담당자'})</strong></div>
                <div>확인 일시: <strong>{new Date(receipt.confirmedAt || '').toLocaleString('ko-KR')}</strong></div>
                <div>SHA-256 해시: <span className="font-mono text-[9px] truncate block">{receipt.contentHash}</span></div>
              </div>
            </div>
          )}

          {/* 푸터 워터마크 */}
          <div className="border-t border-slate-200 pt-3 flex items-center justify-between text-[10px] text-slate-400 font-mono">
            <span>Safety Guardians Health & Safety Management System</span>
            <span>Document ID: {notice.id}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
