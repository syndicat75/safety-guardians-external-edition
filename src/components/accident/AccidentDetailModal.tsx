/**
 * @file AccidentDetailModal.tsx
 * @description 단일 재해사고 이력의 원문 세부정보를 모달 팝업 형식으로 출력해주는 컴포넌트입니다.
 *              피해자 기본 정보, 재해 발생 상황, 다중 선택 상해 정보 및 유형, 사고 원인 경위 및
 *              수립된 구체적 재발방지대책을 카드 격자 형태로 일목요연하게 렌더링합니다.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { AccidentRecord, AccidentApprovalData } from '../../types';
import { logFunctionCall } from '../../utils/logger';
import { 
  VICTIM_TYPE_LABELS, 
  INJURY_CLASSIFICATION_LABELS, 
  ACCIDENT_TYPE_LABELS, 
  SIDE_LABELS,
  STATUS_LABELS,
  DOCUMENT_INFO
} from './AccidentConfig';
import { X, ShieldAlert, User, Clock, Heart, Zap, FileText, Image as ImageIcon, ZoomIn, Printer } from 'lucide-react';
import PhotoImage from '../PhotoImage';
import { AccidentApprovalSection } from './AccidentApprovalSection';
import { PrintDocumentFooter } from '../PrintDocumentFooter';
import { AccidentInvestigationPrintDocument } from './AccidentInvestigationPrintDocument';


interface AccidentDetailModalProps {
  record: AccidentRecord | null;
  isOpen: boolean;
  onClose: () => void;
  currentUser: any;
  onSave?: (record: AccidentRecord) => Promise<void>;
}

/**
 * 재해사고 상세 정보 팝업 모달 컴포넌트
 * @function AccidentDetailModal
 * @param {AccidentDetailModalProps} props - 컴포넌트 props
 */
export const AccidentDetailModal: React.FC<AccidentDetailModalProps> = ({
  record,
  isOpen,
  onClose,
  currentUser,
  onSave
}) => {
  logFunctionCall('AccidentDetailModal.render', { isOpen, recordId: record?.id });

  const [activePhotoIndex, setActivePhotoIndex] = React.useState<number | null>(null);
  const [localApproval, setLocalApproval] = React.useState<AccidentApprovalData | undefined>(undefined);
  const [maskPersonalInfo, setMaskPersonalInfo] = React.useState<boolean>(
    currentUser?.role !== 'admin'
  );

  React.useEffect(() => {
    if (record) {
      setLocalApproval(record.approval);
    }
  }, [record, isOpen]);

  React.useEffect(() => {
    if (isOpen && record) {
      document.body.classList.add('print-modal-open');
    } else {
      document.body.classList.remove('print-modal-open');
    }
    return () => {
      document.body.classList.remove('print-modal-open');
    };
  }, [isOpen, record]);

  if (!isOpen || !record) return null;

  /**
   * @function handlePrint
   * @description 재해사고 상세 조사 대장 보고서를 출력/PDF 저장하는 다이얼로그를 기동합니다.
   *              비동기 레이아웃 갱신(waitForNextPaint)을 보장하기 위해 requestAnimationFrame 및
   *              setTimeout을 조합하여 화면 렌더링 완료 후 window.print()를 안전하게 실행합니다.
   */
  const handlePrint = () => {
    logFunctionCall('AccidentDetailModal.handlePrint', { recordId: record.id });
    
    // UI 페인팅 지연 시간 확보 및 프린트 다이얼로그 안전한 기동 보장
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(() => {
          window.print();
        }, 100);
      });
    });
  };

  const handleApprovalChange = async (newApproval: AccidentApprovalData) => {
    logFunctionCall('AccidentDetailModal.handleApprovalChange', { recordId: record.id, status: newApproval.workflowStatus });
    setLocalApproval(newApproval);
    if (onSave) {
      const updatedRecord: AccidentRecord = {
        ...record,
        approval: newApproval
      };
      await onSave(updatedRecord);
    }
  };

  return createPortal(
    <div id="accident-detail-overlay" className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-3xl shadow-xl border border-slate-100 max-w-3xl w-full overflow-hidden flex flex-col max-h-[90vh]">
        
        {/* 모달 헤더 */}
        <div className="bg-gradient-to-r from-slate-800 to-slate-900 px-6 py-4 flex items-center justify-between text-white flex-shrink-0">
          <h3 className="font-black text-sm flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-indigo-400" />
            재해사고 상세 조사 대장 (ID: {record.id})
          </h3>
          <div className="flex items-center gap-3 no-print">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-white/90 cursor-pointer hover:text-white transition">
              <input
                type="checkbox"
                checked={maskPersonalInfo}
                onChange={(e) => {
                  logFunctionCall('AccidentDetailModal.toggleMasking', { checked: e.target.checked });
                  setMaskPersonalInfo(e.target.checked);
                }}
                className="rounded border-white/20 bg-white/10 text-indigo-500 focus:ring-indigo-500 focus:ring-offset-slate-900 w-3.5 h-3.5"
              />
              <span>개인정보 마스킹</span>
            </label>
            <button
              type="button"
              onClick={handlePrint}
              className="text-xs font-bold text-white hover:bg-white/10 px-3 py-1.5 rounded-xl border border-white/20 flex items-center gap-1.5 transition cursor-pointer"
              title="대장 상세내역 인쇄 / PDF 다운로드"
            >
              <Printer className="w-3.5 h-3.5" />
              인쇄 (PDF)
            </button>
            <button 
              type="button" 
              onClick={onClose}
              className="text-white/80 hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 모달 바디 (스크롤 가능) */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs text-slate-700">
          
          {/* 상태 배너 */}
          <div className="bg-slate-50 border border-slate-200/80 p-3 rounded-2xl flex items-center justify-between">
            <span className="font-bold text-slate-400">조사 진행 상태</span>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-1 rounded bg-slate-200 text-slate-700 font-bold text-[10px]">
                {STATUS_LABELS[record.status || 'registered']}
              </span>
              {record.seriousAccidentStatus === 'yes' && (
                <span className="px-2.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 font-black text-[10px] animate-pulse">
                  중대재해 대상 사업장
                </span>
              )}
            </div>
          </div>

          {/* 1. 피해자 인적 사항 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
              <User className="w-4 h-4 text-indigo-500" />
              <h4 className="font-black text-xs text-slate-800">1. 피해 대상자 인적 사항</h4>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">소속 사업장</span>
                <span className="font-bold text-slate-800">{record.siteName}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">피해자 구분</span>
                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-bold text-[10px]">
                  {VICTIM_TYPE_LABELS[record.victimType || ''] || record.victimType}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">피해 성명</span>
                <span className="font-black text-slate-800">{record.victimName}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">부서 및 직위</span>
                <span className="font-bold text-slate-800">
                  {record.victimDepartment || '미지정'}{record.victimPosition ? ` / ${record.victimPosition}` : ''}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">생년월일</span>
                <span className="font-mono font-bold text-slate-800">{record.victimBirthdate || '-'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">입사(계약) 일자</span>
                <span className="font-mono font-bold text-slate-800">
                  {record.hireDate 
                    ?? record.victimHireDate 
                    ?? (record as any).employmentDate 
                    ?? (record as any).joinDate 
                    ?? (record as any).entryDate 
                    ?? '-'}
                </span>
              </div>
            </div>
          </div>

          {/* 2. 재해 발생 경위 및 장소 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
              <Clock className="w-4 h-4 text-amber-500" />
              <h4 className="font-black text-xs text-slate-800">2. 재해 사고 발생 시간 및 장소</h4>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">재해 발생일자</span>
                <span className="font-mono font-bold text-slate-800">{record.accidentDate}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">발생 시각</span>
                <span className="font-mono font-bold text-slate-800">{record.accidentTime || '-'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">발생 장소 / 공정</span>
                <span className="font-bold text-slate-800">{record.accidentLocation}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">휴업 및 사망 분류</span>
                <span className="font-bold text-slate-800">
                  {record.absenceType === 'fatal' ? (
                    <span className="text-red-600 font-black">사망 재해</span>
                  ) : record.absenceType === 'lost_time_30_plus' ? (
                    <span className="text-rose-600 font-black">휴업재해(휴업 30일 이상) (일수: {record.lostWorkDays || 0}일)</span>
                  ) : record.absenceType === 'lost_time' ? (
                    <span className="text-rose-600 font-bold">휴업재해 (일수: {record.lostWorkDays || 0}일)</span>
                  ) : '무장해'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">중대재해 등급</span>
                <span className="font-bold text-slate-800">{record.seriousAccidentStatus === 'yes' ? '중대재해 대상' : '일반 요인 재해'}</span>
              </div>
            </div>
          </div>

          {/* 3. 정밀 상해 정보 (다중선택 분석) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
              <Heart className="w-4 h-4 text-rose-500" />
              <h4 className="font-black text-xs text-slate-800">3. 상해 부위 및 상해 분류 현황</h4>
            </div>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* 상해 부위 목록 */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60 space-y-2">
                <span className="text-[10px] text-indigo-600 font-black uppercase">상해 부위 내역</span>
                <div className="flex flex-wrap gap-1.5">
                  {record.injuryBodyParts && record.injuryBodyParts.length > 0 ? (
                    record.injuryBodyParts.map((ib, idx) => (
                      <span key={idx} className="px-2 py-1 bg-white border border-slate-200 rounded-lg text-slate-800 font-bold shadow-3xs text-[10px]">
                        {ib.side && ib.side !== 'none' ? `[${SIDE_LABELS[ib.side]}] ` : ''}{ib.part}
                        {ib.detail ? ` (${ib.detail})` : ''}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-400 font-bold">미입력 (이전 데이터)</span>
                  )}
                </div>
              </div>

              {/* 상해 분류 목록 */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/60 space-y-2">
                <span className="text-[10px] text-rose-600 font-black uppercase">상해 분류 내역</span>
                <div className="flex flex-wrap gap-1.5">
                  {record.injuryClassifications && record.injuryClassifications.length > 0 ? (
                    record.injuryClassifications.map((ic, idx) => (
                      <span key={idx} className="px-2 py-1 bg-white border border-slate-200 rounded-lg text-slate-800 font-bold shadow-3xs text-[10px]">
                        {ic === 'other' && record.injuryClassificationOther ? `기타 (${record.injuryClassificationOther})` : (INJURY_CLASSIFICATION_LABELS[ic] || ic)}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-400 font-bold">미입력 (이전 데이터)</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 4. 재해 발생 유형 및 물적 기인 요인 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
              <Zap className="w-4 h-4 text-amber-500" />
              <h4 className="font-black text-xs text-slate-800">4. 재해 유형 및 인과 기인 물질</h4>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">주 재해유형 (형태)</span>
                <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-100 font-bold text-[10px]">
                  {ACCIDENT_TYPE_LABELS[record.primaryAccidentType || ''] || record.accidentTypeOther || '기타'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">가해물 (직접 접촉 물질)</span>
                <span className="font-bold text-slate-800">{record.harmAgent || '-'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block font-bold uppercase">기인물 (사고 유발 설비/환경)</span>
                <span className="font-bold text-slate-800">{record.rootAgent || '-'}</span>
              </div>
              {record.secondaryAccidentTypes && record.secondaryAccidentTypes.length > 0 && (
                <div className="col-span-1 sm:col-span-2">
                  <span className="text-[10px] text-slate-400 block font-bold uppercase">보조 재해유형 (복합 발생)</span>
                  <div className="flex gap-1 mt-1">
                    {record.secondaryAccidentTypes.map((sat, sIdx) => (
                      <span key={sIdx} className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[9.5px] font-semibold">
                        {ACCIDENT_TYPE_LABELS[sat] || sat}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 5. 세부 사고 조사 경위 및 예방 조치 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-slate-50 border border-slate-200 p-4 rounded-2xl space-y-2">
              <span className="font-black text-slate-800 text-[11px] flex items-center gap-1">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                사고 발생 정밀 경위
              </span>
              <p className="text-[11px] leading-relaxed text-slate-600 bg-white p-3 rounded-xl border border-slate-150 whitespace-pre-wrap font-medium">
                {record.accidentDescription}
              </p>
            </div>

            <div className="bg-emerald-50/40 border border-emerald-100 p-4 rounded-2xl space-y-2">
              <span className="font-black text-emerald-800 text-[11px] flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5 text-emerald-600" />
                수립된 재발방지대책 및 조치사항
              </span>
              <p className="text-[11px] leading-relaxed text-emerald-700 bg-white p-3 rounded-xl border border-emerald-150 whitespace-pre-wrap font-bold">
                {record.recurrencePreventionMeasures || '수립 진행 중'}
              </p>
            </div>
          </div>

          {/* 6. 재해현장 사진 자료 */}
          {record.accidentScenePhotos && record.accidentScenePhotos.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-1.5 border-b border-slate-100 pb-2">
                <ImageIcon className="w-4 h-4 text-indigo-500" />
                <h4 className="font-black text-xs text-slate-800">6. 재해사고 현장 기록 사진 ({record.accidentScenePhotos.length}장)</h4>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200/60">
                {record.accidentScenePhotos.map((photo, idx) => (
                  <div key={photo.id} className="relative group rounded-xl overflow-hidden aspect-square bg-slate-200 border border-slate-200 flex flex-col justify-between shadow-3xs transition hover:shadow-2xs">
                    <div className="w-full h-full relative overflow-hidden">
                      <PhotoImage
                        photo={photo}
                        alt={photo.fileName}
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <button
                          type="button"
                          onClick={() => setActivePhotoIndex(idx)}
                          className="p-1.5 rounded-lg bg-white/90 hover:bg-white text-slate-800 transition shadow-sm cursor-pointer flex items-center gap-1 text-[10px] font-black"
                        >
                          <ZoomIn className="h-3.5 w-3.5" />
                          <span>확대</span>
                        </button>
                      </div>
                    </div>
                    <div className="bg-white/90 p-1 px-1.5 border-t border-slate-100 text-[9px] text-slate-500 truncate font-semibold text-center">
                      {photo.fileName}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 등록 및 수정 일시 메타 정보 */}
          <div className="text-[9.5px] text-slate-400 font-semibold text-right pt-2 border-t border-slate-100">
            등록일시: {record.createdAt ? new Date(record.createdAt).toLocaleString() : '-'} | 
            최종수정: {record.updatedAt ? new Date(record.updatedAt).toLocaleString() : '-'}
          </div>

          {/* 결재 정보 단락 */}
          <AccidentApprovalSection
            approval={localApproval}
            onChange={handleApprovalChange}
            currentUser={currentUser}
            siteId={record.siteId}
          />

        </div>

        {/* 닫기 액션 */}
        <div className="bg-slate-50 border-t border-slate-100 px-6 py-3 flex justify-end flex-shrink-0 no-print">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl shadow-xs transition cursor-pointer"
          >
            대장 닫기
          </button>
        </div>

        <PrintDocumentFooter
          documentNumber={DOCUMENT_INFO.accidentReport.documentNumber}
          companyName={DOCUMENT_INFO.accidentReport.companyName}
          paperSize={DOCUMENT_INFO.accidentReport.paperSize}
        />

        {/* 인쇄 전용 A4 고해상도 보고서 컴포넌트 */}
        <AccidentInvestigationPrintDocument
          accident={record}
          approval={localApproval}
          maskPersonalInfo={maskPersonalInfo}
        />

      </div>

      {/* 사진 확대 모달 */}
      {activePhotoIndex !== null && record.accidentScenePhotos && record.accidentScenePhotos[activePhotoIndex] && (
        <div className="fixed inset-0 bg-slate-950/90 backdrop-blur-md flex items-center justify-center z-[100] p-4">
          <div className="relative max-w-4xl w-full flex flex-col items-center">
            {/* 닫기 버튼 */}
            <button
              type="button"
              onClick={() => setActivePhotoIndex(null)}
              className="absolute -top-12 right-0 p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition cursor-pointer"
              title="닫기"
            >
              <X className="h-5 w-5" />
            </button>

            {/* 이미지 */}
            <div className="w-full aspect-video bg-black/40 rounded-3xl overflow-hidden border border-white/10 flex items-center justify-center">
              <PhotoImage
                photo={record.accidentScenePhotos[activePhotoIndex]}
                alt="확대된 현장 사진"
                className="max-w-full max-h-[70vh] object-contain"
              />
            </div>

            {/* 메타데이터 */}
            <div className="text-white text-xs mt-4 text-center space-y-1">
              <p className="font-bold text-sm">
                {record.accidentScenePhotos[activePhotoIndex]?.fileName}
              </p>
              <p className="text-slate-400">
                업로드: {record.accidentScenePhotos[activePhotoIndex]?.uploadedByNameSnapshot} ({new Date(record.accidentScenePhotos[activePhotoIndex]?.uploadedAt).toLocaleString()})
              </p>
            </div>

            {/* 네비게이션 */}
            <div className="flex items-center gap-6 mt-6">
              <button
                type="button"
                disabled={activePhotoIndex === 0}
                onClick={() => setActivePhotoIndex(prev => prev !== null ? prev - 1 : null)}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition disabled:opacity-30 cursor-pointer"
              >
                이전 사진
              </button>
              <button
                type="button"
                disabled={activePhotoIndex === record.accidentScenePhotos.length - 1}
                onClick={() => setActivePhotoIndex(prev => prev !== null ? prev + 1 : null)}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition disabled:opacity-30 cursor-pointer"
              >
                다음 사진
              </button>
            </div>
          </div>
        </div>
      )}

    </div>,
    document.getElementById('print-root')!
  );
};
