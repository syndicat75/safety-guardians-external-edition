/**
 * @file ActionPlanReport.tsx
 * @description 정기 안전보건 인스펙션 결과에서 작성된 '현장 개선요구사항(Action Required)'을 자동으로 끌어와
 *             각 지적 사안별 증빙 사진을 개별 매칭 첨부하고, 이를 정식 '현장 개선요청서' 양식으로 인쇄/PDF 출력하는 기구 컴포넌트입니다.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { InspectionRecord, ChecklistItem, CurrentUser } from '../types';
import { logFunctionCall, logEvent } from '../utils/logger';
import { Camera, Image as ImageIcon, Trash2, Printer, ChevronRight, FileSpreadsheet, CheckCircle2, FileCheck, X } from 'lucide-react';
import { compressImageUnder100KB } from '../utils/imageCompressor';
import { isPdfFile, uploadPdfAttachment, EVIDENCE_ACCEPT } from '../utils/evidenceAttachments';
import { SignaturePad } from './SignaturePad';
import { loadFullRecordFromIndexedDB } from '../utils/inspectionDraftStorage';
import { db } from '../utils/firebase';
import { doc, getDoc } from 'firebase/firestore';
import { normalizePhoto, dedupePhotos } from '../utils/reportPhotoUtils';
import { hydrateInspectionForReport, collectPhotosFromAnySource } from '../utils/photoUtils';
import PhotoImage from './PhotoImage';
import { getSavedActions, syncActionsFromRemote, resolveImprovementActionScope } from '../utils/improvementSync';
import { hasActionRequiredText, getActionRequiredText, shouldCreateCorrectiveActionFromItem, extractActionRequiredItems, hasActionRequired, shouldShowImprovementRequest } from '../utils/correctiveActionUtils';

interface ActionPlanReportProps {
  inspections: InspectionRecord[];
  onSave: (record: InspectionRecord) => void;
  currentUser?: CurrentUser | null;
}

export default function ActionPlanReport({ inspections, onSave, currentUser }: ActionPlanReportProps) {
  // 1. 선택된 점검기록 ID 상태
  const [selectedRecordId, setSelectedRecordId] = useState<string>('');
  // 확대보기할 사진 데이터 상태
  const [activeEnlargedPhoto, setActiveEnlargedPhoto] = useState<string | null>(null);

  /**
   * @function healAndGetOnSitePhotos
   * @description 특정 문항의 "현장 점검사진"을 5가지 우선순위 기준으로 자동 조회하고 중복 제거를 보장하여 치유합니다.
   */
  const healAndGetOnSitePhotos = (item: ChecklistItem): any[] => {
    let rawPhotos: any[] = [];
    const itemAny = item as any;
    const itemId = itemAny.id || itemAny.itemId || itemAny.questionId || itemAny.no || '';

    // 1. item.riskControlPhotos
    if (Array.isArray(itemAny.riskControlPhotos) && itemAny.riskControlPhotos.length > 0) {
      rawPhotos = itemAny.riskControlPhotos;
    }
    // 2. item.photos
    else if (Array.isArray(itemAny.photos) && itemAny.photos.length > 0) {
      rawPhotos = itemAny.photos;
    }
    // 3. item.inspectionPhotos
    else if (Array.isArray(itemAny.inspectionPhotos) && itemAny.inspectionPhotos.length > 0) {
      rawPhotos = itemAny.inspectionPhotos;
    }

    // 4 & 5. improvement_actions 중 같은 inspectionId + itemId의 inspectionPhotos 및 inspectionPhoto
    if (rawPhotos.length === 0 && selectedRecord) {
      const inspectionId = selectedRecord.id;
      try {
        const actionScope = resolveImprovementActionScope(currentUser);
        const localActions = getSavedActions(actionScope);
        const matchedAction = localActions.find(a => {
          if (a.inspectionId !== inspectionId) return false;
          const aItemId = a.itemId || a.id || '';
          return (
            aItemId === itemId || 
            aItemId === itemAny.id || 
            aItemId === `${inspectionId}_${itemAny.id}` ||
            a.id === `${inspectionId}_${itemAny.id}`
          );
        });

        if (matchedAction) {
          const actAny = matchedAction as any;
          const actPhotos = Array.isArray(actAny.inspectionPhotos)
            ? actAny.inspectionPhotos
            : actAny.inspectionPhoto
              ? [actAny.inspectionPhoto]
              : [];
          if (actPhotos.length > 0) {
            rawPhotos = actPhotos.map((src, index) => ({
              photoId: `${actAny.id || actAny.itemId}_inspection_${index}`,
              imageData: src,
              dataUrl: src,
              src,
              caption: actAny.evaluationItem || actAny.itemTitle || '점검 당시 현장사진',
              uploadedAt: actAny.photoUpdatedAt || actAny.updatedAt || '',
              provider: 'improvement_actions',
              sourceField: 'inspectionPhotos'
            }));
          }
        }
      } catch (err) {
        console.error('[HEAL_PHOTOS_ACTION_SCAN_ERR]', err);
      }
    }

    // Fallback: collectPhotosFromAnySource
    if (rawPhotos.length === 0) {
      rawPhotos = collectPhotosFromAnySource(item);
    }

    // 수집된 모든 사진에 대한 규격화 및 중복배제 처리
    const normalizedPhotos = rawPhotos.map(p => {
      const norm = normalizePhoto(p);
      const finalCaption = 
        norm.caption?.trim() || 
        item.question?.trim() || 
        '현장 점검 증빙';
      return {
        ...p,
        photoId: norm.photoId || p.photoId || p.id || norm.src,
        imageData: norm.imageData || p.imageData || norm.src,
        caption: finalCaption,
      };
    });

    return dedupePhotos(normalizedPhotos);
  };

  /**
   * 개선요청서 화면의 디지털 서명을 저장하고 스토리지 및 App 상태와 안전하게 동기화합니다.
   * @param {string} role - 서명인의 역할 직책 키 (예: 'inspectorPrimary')
   * @param {string} name - 서명자 성명
   * @param {string} image - 서명 PNG 원본 Base64 데이터 스트림
   * @param {string} time - 서명 완료한 로컬 타임스탬프 일시
   */
  const handleSaveSignature = (role: string, name: string, image: string, time: string) => {
    logFunctionCall('ActionPlanReport.handleSaveSignature', { role, name, time });
    if (!selectedRecord) return;

    const updatedSignatures = {
      ...(selectedRecord.signatures || {}),
      [role]: {
        signerName: name,
        signatureImage: image,
        signedAt: time
      }
    };

    const updatedRecord: InspectionRecord = {
      ...selectedRecord,
      signatures: updatedSignatures
    };

    onSave(updatedRecord);
  };

  /**
   * 등록된 특정 직책의 디지털 서명을 지우고 초기화하여 동기화합니다.
   * @param {string} role - 서명을 소거할 직책 역할 키
   */
  const handleClearSignature = (role: string) => {
    logFunctionCall('ActionPlanReport.handleClearSignature', { role });
    if (!selectedRecord) return;

    const updatedSignatures = { ...(selectedRecord.signatures || {}) };
    delete updatedSignatures[role as any];

    const updatedRecord: InspectionRecord = {
      ...selectedRecord,
      signatures: updatedSignatures
    };

    onSave(updatedRecord);
  };

  // 기동 시 사용자 역할에 부합하는 레코드만 여과 필터링
  const filteredInspections = useMemo(() => {
    const safeInspections = Array.isArray(inspections) ? inspections : [];
    if (currentUser?.role === 'site' && currentUser?.siteName) {
      return safeInspections.filter(r => r && r.workplaceName === currentUser.siteName);
    }
    return safeInspections;
  }, [inspections, currentUser]);

  /**
   * 컴포넌트 마운트 및 점검 데이터 적재에 따른 기본 선택 분기
   * @constructor
   */
  useEffect(() => {
    logFunctionCall('ActionPlanReport.useEffect[filteredInspections]');
    if (filteredInspections.length > 0 && !selectedRecordId) {
      // 가장 최근 완료/작성중 기록을 우선 바인딩
      setSelectedRecordId(filteredInspections[0].id);
    }
  }, [filteredInspections, selectedRecordId]);

  // 2. 현재 선택된 원본 요약 레코드 도출
  const [selectedRecord, setSelectedRecord] = useState<InspectionRecord | null>(null);
  const [syncTrigger, setSyncTrigger] = useState<number>(0);

  // 선택된 레코드의 메타 식별자 도출 (배열 전체 참조 변화로 인한 불필요한 재-하이드레이션 방지)
  const targetRecordSummary = useMemo(() => {
    if (!selectedRecordId) return null;
    return filteredInspections.find(r => r.id === selectedRecordId) || null;
  }, [selectedRecordId, filteredInspections]);

  const targetRecordUpdatedAt = targetRecordSummary?.updatedAt || '';
  const targetRecordRevision = (targetRecordSummary as any)?.revision || (targetRecordSummary as any)?.revisionNumber || 0;
  const targetRecordCompletedAt = (targetRecordSummary as any)?.completedAt || '';
  const targetRecordFinalizedAt = (targetRecordSummary as any)?.finalizedAt || '';

  // 마운트 및 사용자/스코프 변경 시 원격 Firestore 개선조치 최신본 동기화
  const actionScope = resolveImprovementActionScope(currentUser);
  useEffect(() => {
    logFunctionCall('ActionPlanReport.syncActionsFromRemoteMountEffect', { actionScope });
    let isCurrent = true;
    const runSync = async () => {
      try {
        await syncActionsFromRemote(db, false, actionScope);
        if (isCurrent) {
          setSyncTrigger(prev => prev + 1);
        }
      } catch (err) {
        console.warn('Failed to sync actions in ActionPlanReport:', err);
      }
    };
    runSync();
    return () => {
      isCurrent = false;
    };
  }, [currentUser?.id, actionScope]);

  useEffect(() => {
    logFunctionCall('ActionPlanReport.loadFullRecordEffect', { selectedRecordId });
    if (!selectedRecordId) {
      setSelectedRecord(null);
      return;
    }

    let isCurrent = true;
    const loadFull = async () => {
      try {
        const parentRecord = targetRecordSummary || filteredInspections.find(r => r.id === selectedRecordId);

        // (1) Try common hydration utility first with parentRecord fallback
        let record = await hydrateInspectionForReport(db, selectedRecordId, parentRecord);

        // (2) Fallback to IndexedDB
        if (!record) {
          record = await loadFullRecordFromIndexedDB(selectedRecordId);
        }
        
        // (3) If not in IndexedDB, look up in filteredInspections from parent
        if (!record) {
          if (parentRecord) {
            // Check if parent record has items (is full record or lightweight)
            if (parentRecord.items && parentRecord.items.length > 0) {
              record = parentRecord;
            } else {
              // Try loading from Firestore if online/auth is available
              try {
                const docRef = doc(db, 'inspections', selectedRecordId);
                const docSnap = await getDoc(docRef);
                if (docSnap.exists()) {
                  record = docSnap.data() as any;
                }
              } catch (fsErr) {
                console.warn('Firestore load for ActionPlanReport failed:', fsErr);
              }
            }
          }
        }

        // (4) Fallback to parent lightweight record if all else fails
        if (!record) {
          record = parentRecord || null;
        }

        if (isCurrent) {
          setSelectedRecord(record);
        }
      } catch (err) {
        console.error('Error loading full record in ActionPlanReport:', err);
        if (isCurrent) {
          const fallback = targetRecordSummary || filteredInspections.find(r => r.id === selectedRecordId) || null;
          setSelectedRecord(fallback);
        }
      }
    };

    loadFull();

    return () => {
      isCurrent = false;
    };
  }, [selectedRecordId, targetRecordUpdatedAt, targetRecordRevision, targetRecordCompletedAt, targetRecordFinalizedAt]);

  // 3. 사진을 첨부할 개선 요구 기입이 유효한 평가항목만 여과
  const defectiveItems = useMemo(() => {
    logFunctionCall('ActionPlanReport.useMemo[defectiveItems]', { recordId: selectedRecordId, syncTrigger });
    if (!selectedRecord) return [];
    
    // 공통 기준 유틸 및 데이터상 개선조치 필터 조건을 전격 적용하여 정확하게 정렬/노출합니다.
    const rawItems = extractActionRequiredItems(selectedRecord);
    const actions = getSavedActions(actionScope);

    return rawItems.filter(item => {
      const actionId = `IMP_${selectedRecord.id}_${item.itemId || item.id}`;
      const matchedAction = actions.find(a => a.id === actionId);

      if (matchedAction) {
        return shouldShowImprovementRequest(matchedAction);
      }
      return hasActionRequired(item);
    });
  }, [selectedRecord, selectedRecordId, syncTrigger, actionScope]);

  /**
   * 특정 점검문항에 대한 개선 요구 사진을 파일로 업로드받아 자동으로 100KB 미만으로 가공/압축해 Base64 형태로 저장하는 비동기 컨트롤러
   * @param {string} itemId - 체크리스트 문항 고유 ID
   * @param {React.ChangeEvent<HTMLInputElement>} e - 파일 변경 이벤트 객체
   */
  const handleImprovementPhotoUpload = async (itemId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    logFunctionCall('ActionPlanReport.handleImprovementPhotoUpload', { itemId });
    const file = e.target.files?.[0];
    if (!file || !selectedRecord) return;

    try {
      // 자동으로 100KB 미만 기구 압축 가공 실행
      const base64Str = isPdfFile(file) ? await uploadPdfAttachment(file, {
        inspectionId: selectedRecord.id, itemId, quarter: selectedRecord.quarter || '분기 미지정',
        workplaceName: selectedRecord.workplaceName || selectedRecord.workplaceId || '사업장 미지정'
      }) : await compressImageUnder100KB(file);
      
      // 원본 레코드 복사 후 특정 문항의 improvementPhoto 필드 타깃 갱신
      const updatedItems = selectedRecord.items.map(item => {
        if (item.id === itemId) {
          return {
            ...item,
            improvementPhoto: base64Str
          };
        }
        return item;
      });

      const updatedRecord: InspectionRecord = {
        ...selectedRecord,
        items: updatedItems
      };

      logEvent('UPDATE', `Added compressed improvement photo (<100KB) for itemId: ${itemId} in record: ${selectedRecord.id}`);
      onSave(updatedRecord);
    } catch (err) {
      console.error('Image compression and registration failed:', err);
      alert('첨부파일 등록에 실패했습니다. 파일 형식·용량과 연결 상태를 확인해 주세요.');
    }
  };

  /**
   * 지정된 문항의 개선 요구 사진을 즉각 소거
   * @param {string} itemId - 체크리스트 문항 고유 ID
   */
  const handleRemoveImprovementPhoto = (itemId: string) => {
    logFunctionCall('ActionPlanReport.handleRemoveImprovementPhoto', { itemId });
    if (!selectedRecord) return;

    const updatedItems = selectedRecord.items.map(item => {
      if (item.id === itemId) {
        const { improvementPhoto, ...rest } = item;
        return rest as any; // improvementPhoto 필드만 속속 제거
      }
      return item;
    });

    const updatedRecord: InspectionRecord = {
      ...selectedRecord,
      items: updatedItems
    };

    logEvent('DELETE', `Removed improvement photo for itemId: ${itemId} in record: ${selectedRecord.id}`);
    onSave(updatedRecord);
  };

  /**
   * OS 기본 인쇄 모드 호출을 통해 수려한 레이아웃 그대로 PDF 추출 및 용지 인쇄 실행
   */
  const handleTriggerPrint = () => {
    logFunctionCall('ActionPlanReport.handleTriggerPrint');
    window.print();
  };

  return (
    <div id="action-plan-main-container" className="space-y-6">
      
      {/* ⚠️ 인쇄 가공 시 화면 요소는 미소멸시키고 보고서 양식만 출력하게 가꾸는 특수 임베디드 반응형 CSS */}
      <style>{`
        @media print {
          /* 1. 용지 규격 정의 (A4 세로, 상단12mm, 하단12mm, 좌측10mm, 우측10mm) */
          @page {
            size: A4 portrait;
            margin: 12mm 10mm 12mm 10mm;
          }

          /* 2. 대화상자 인쇄 시 화면 전용 엘리먼트 가림막 (부모가 아닌 형제 노드들만 은닉) */
          header, button, .no-print, .print-hidden, [class*="no-print"] {
            display: none !important;
            height: 0 !important;
            width: 0 !important;
            overflow: hidden !important;
            margin: 0 !important;
            padding: 0 !important;
          }

          /* 3. html, body 리셋 - 스크롤창 및 전체 여백 소거 */
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            height: auto !important;
            min-height: auto !important;
            background: #ffffff !important;
            overflow: visible !important;
          }

          body {
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }

          /* 4. 모든 부모 태그 Flex/Centering/Fixed/Grid 무력화 (빈 공간 방지) */
          #root, .app-container, .main-layout, main,
          #action-plan-main-container,
          .grid, .lg\:col-span-8,
          #printable-action-plan-container {
            display: block !important;
            position: static !important;
            width: 100% !important;
            height: auto !important;
            min-height: auto !important;
            max-height: none !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: visible !important;
            transform: none !important;
            scale: none !important;
            border: none !important;
            box-shadow: none !important;
            border-radius: 0 !important;
            background: transparent !important;
          }

          /* 5. 필수 프린트 영역 고정 흐름 지정 및 불필요 오프셋 소거 */
          #printable-action-plan-area {
            position: relative !important;
            display: block !important;
            margin: 0 auto !important;
            padding: 0 !important;
            width: 190mm !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            border: none !important;
            background: #ffffff !important;
            overflow: visible !important;
          }

          /* 6. 화면 전용 숨김 요소 완벽 대처 */
          .print\:hidden, .print-hidden, .no-print, [class*="no-print"], #guide-banner-icon, #guide-banner-icon-action {
            display: none !important;
            height: 0 !important;
            width: 0 !important;
            overflow: hidden !important;
            margin: 0 !important;
            padding: 0 !important;
          }

          /* 6. 페이지 나누기 처리 */
          .print-break, .page-break {
            page-break-after: always;
            break-after: page;
            height: 0 !important;
            display: block !important;
          }

          .avoid-break {
            page-break-inside: avoid;
            break-inside: avoid;
          }

          /* 7. 표와 열 영역 페이지 분할 개선 */
          table {
            page-break-inside: auto;
            border-collapse: collapse;
            width: 100% !important;
          }

          tr, td, th {
            page-break-inside: avoid;
            break-inside: avoid;
          }

          thead {
            display: table-header-group;
          }

          /* 테이블 테두리 선명화 기명 처리 */
          .action-plan-table th, .action-plan-table td {
            border: 2px solid #000000 !important;
            color: #000000 !important;
            font-size: 11px !important;
          }

          /* 사진 영역 출력 최적화 */
          .photo-box {
            page-break-inside: avoid;
            break-inside: avoid;
            width: 100%;
            min-height: 45mm;
            max-height: 55mm;
            overflow: hidden;
            border: 1px solid #000000 !important;
          }

          .photo-box img {
            width: 100%;
            height: 100%;
            object-fit: contain;
          }
        }
      `}</style>

      {/* 1. 상단 정보 선택기 (화면모드 전용) */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs no-print">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
              📋 현장 개선요청서 자동 수립기
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              정기 점검 시 <strong>"현장 개선요구사항"</strong>에 조치의견을 명기한 문항들이 자동으로 동기화됩니다. 개별 사진을 첨부한 뒤 정식 지면 보고서로 완성하십시오.
            </p>
          </div>

          <div className="flex flex-wrap gap-3 items-center">
            <span className="text-xs font-semibold text-slate-600 shrink-0">대상 점검 선택 :</span>
            <select
              id="select-improvement-record"
              value={selectedRecordId}
              onChange={(e) => {
                logFunctionCall('ActionPlanReport.changeRecord', { id: e.target.value });
                setSelectedRecordId(e.target.value);
              }}
              className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-indigo-500 text-slate-800"
            >
              {filteredInspections.length === 0 ? (
                <option value="">등록된 안전점검 이력이 없습니다.</option>
              ) : (
                filteredInspections.map((insp) => (
                  <option key={insp.id} value={insp.id}>
                    {insp.workplaceName} · {insp.date} ({insp.quarter})
                  </option>
                ))
              )}
            </select>

            {defectiveItems.length > 0 && (
              <button
                id="btn-print-action-plan"
                onClick={handleTriggerPrint}
                className="py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                title="인쇄 및 PDF 다운로드"
              >
                <Printer className="w-4 h-4" />
                인쇄 / PDF 출력
              </button>
            )}
          </div>
        </div>

        {/* 선택한 점검 레코드의 간편 메타 정보 안내 */}
        {selectedRecord && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-5 pt-5 border-t border-slate-100 text-xs">
              <div className="bg-slate-50 p-3 rounded-2xl">
                <span className="text-[10px] text-slate-400 font-bold block uppercase">사업장 본원</span>
                <strong className="text-slate-800 font-extrabold mt-0.5 block">{selectedRecord.workplaceName}</strong>
              </div>
              <div className="bg-slate-50 p-3 rounded-2xl">
                <span className="text-[10px] text-slate-400 font-bold block uppercase">점검 지휘부</span>
                <strong className="text-slate-800 font-semibold mt-0.5 block">안전보건팀장: {selectedRecord.inspectorTeamLeader}</strong>
              </div>
              <div className="bg-slate-50 p-3 rounded-2xl">
                <span className="text-[10px] text-slate-400 font-bold block uppercase">현장 점검자</span>
                <strong className="text-slate-800 font-semibold mt-0.5 block">점검자(정): {selectedRecord.inspectorPrimary} / 점검자(부): {selectedRecord.inspectorSecondary || '-'}</strong>
              </div>
              <div className="bg-slate-50 p-3 rounded-2xl">
                <span className="text-[10px] text-slate-400 font-bold block uppercase">조치의무 대상</span>
                <strong className="text-indigo-600 font-black mt-0.5 block">총 {defectiveItems.length}건 발굴</strong>
              </div>
            </div>

            {/* 인쇄 권장설정 가이드 배너 */}
            <div className="mt-5 pt-5 border-t border-slate-150 bg-amber-50/60 rounded-2xl p-4 flex items-start gap-3 text-xs text-amber-900">
              <span className="text-base select-none shrink-0 mt-0.5" id="guide-banner-icon-action">💡</span>
              <div>
                <strong className="font-extrabold text-amber-955 block mb-1">현장 개선요청서 인쇄 및 PDF 대화창 최적화 가이드</strong>
                <p className="leading-relaxed opacity-90 text-[10.5px]">
                  최상의 지면 정돈 및 출력 비율 정합을 위해 인쇄 대화상자(Ctrl+P)에서 다음 옵션을 반드시 점검해주십시오:
                </p>
                <div className="flex flex-wrap gap-1.5 mt-2 text-[10px] font-semibold">
                  <span className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-950">용지 크기: A4</span>
                  <span className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-950">방향: 세로</span>
                  <span className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-950">배율: 기본값 (100%)</span>
                  <span className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-950">여백: 기본값 또는 없음</span>
                  <span className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-950">배경 그래픽 사용 : 필수 (체크)</span>
                  <span className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-950">머리글/바닥글 : 해제 (체크 풀기)</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* 2. 메인 수립 편집 영역 및 출력 양식 물리 바인딩 */}
      {selectedRecord ? (
        defectiveItems.length === 0 ? (
          <div className="bg-white rounded-3xl p-12 text-center border border-dashed border-slate-200 shadow-xs no-print">
            <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto mb-3" />
            <h3 className="text-sm font-bold text-slate-800">현장 조치 개선 요구사항이 없습니다.</h3>
            <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto leading-relaxed">
              해당 공장의 이번 점검 회차에는 안전보건 미진으로 인한 개선 요구 지적(미흡/보통 조치의견)이 단 한 건도 기록되지 않았습니다. 훌륭한 자율 안전 준수를 실현하고 있습니다!
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            
            {/* [화면 작업 전용 편집 영역] */}
            <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs no-print">
              <h3 className="text-xs uppercase font-extrabold tracking-wider text-slate-400 mb-4">개선 조치 증빙 사진 첨부 관리</h3>
              
              <div className="grid grid-cols-1 gap-6">
                {defectiveItems.map((item, index) => (
                  <div key={item.id} className="p-4.5 bg-slate-50/50 rounded-2xl border border-slate-200/60 text-xs flex flex-col md:flex-row gap-5 items-start">
                    
                    {/* 지적 상세 명세 */}
                    <div className="flex-1 space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-black text-white bg-slate-900 px-2 py-0.5 rounded">
                          No. {index + 1}
                        </span>
                        <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50/70 px-2 py-0.5 rounded border border-indigo-100">
                          {item.division} &gt; {item.subDivision}
                        </span>
                      </div>
                      
                      <div className="text-[10.5px] font-bold text-slate-500">소분류: {item.detailDivision || '전반 공정'}</div>
                      <h4 className="text-xs font-extrabold text-slate-800 leading-normal">
                        평가문항: {item.question}
                      </h4>
                      
                      <div className="bg-rose-50/60 p-2.5 rounded-xl border border-rose-100 text-rose-950">
                        <span className="text-[9.5px] font-bold block text-rose-500">현장 지적의견</span>
                        <p className="font-medium mt-1 leading-snug">{item.comment || '지적 세부의견이 등록되어 있지 않습니다.'}</p>
                      </div>

                      <div className="bg-indigo-50/40 p-2.5 rounded-xl border border-indigo-100 text-indigo-950">
                        <span className="text-[9.5px] font-bold block text-indigo-500">개선요구 조치사항 (Action Required)</span>
                        <p className="font-bold mt-1 leading-snug">{item.requirement}</p>
                      </div>
                    </div>

                    {/* 사진 관리 영역 */}
                    <div className="w-full md:w-80 shrink-0 space-y-3">
                      {/* 1. 현장 점검사진 */}
                      <div className="bg-white border border-slate-200/80 rounded-2xl p-3 space-y-2">
                        {(() => {
                          const onSitePhotos = healAndGetOnSitePhotos(item);
                          return (
                            <>
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] font-black text-rose-600 flex items-center gap-1">
                                  📷 점검 당시 현장사진
                                </span>
                                {onSitePhotos.length > 0 && (
                                  <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-100">
                                    자동 연동됨
                                  </span>
                                )}
                              </div>

                              {onSitePhotos.length > 0 ? (
                                <div className={`grid ${onSitePhotos.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} gap-1.5`}>
                                  {onSitePhotos.map((photo, pIdx) => (
                                    <div
                                      key={photo.photoId || pIdx}
                                      className="relative h-20 bg-slate-50 border border-slate-100 rounded-xl overflow-hidden cursor-zoom-in group"
                                      onClick={() => setActiveEnlargedPhoto(photo.imageData)}
                                    >
                                      <PhotoImage
                                        photo={photo}
                                        alt={`Before Img ${pIdx}`}
                                        className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                                      />
                                      {photo.caption && (
                                        <div className="absolute bottom-0 inset-x-0 bg-black/60 text-[7px] text-white px-1 py-0.5 truncate text-center">
                                          {photo.caption}
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <div className="border border-dashed border-slate-200 rounded-xl py-4 text-center text-slate-400 text-[10px] font-semibold bg-slate-50/50">
                                  현장 점검기록에 첨부된 사진이 없습니다.
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>

                      {/* 2. 조치완료사진 */}
                      <div className="bg-white border border-slate-200/80 rounded-2xl p-3 space-y-2">
                        <span className="text-[10px] font-black text-emerald-600 block">
                          ✅ 조치완료사진 (선택)
                        </span>

                        {item.improvementPhoto ? (
                          <div className="relative h-24 bg-slate-50 border border-slate-100 rounded-xl overflow-hidden group">
                            <PhotoImage
                              photo={item.improvementPhoto}
                              alt={`Improvement Proof ${item.id}`}
                              className="w-full h-full object-cover cursor-zoom-in"
                              onClick={() => setActiveEnlargedPhoto(item.improvementPhoto)}
                            />
                            <div className="absolute inset-0 bg-slate-950/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1.5 rounded-xl">
                              <button
                                onClick={() => handleRemoveImprovementPhoto(item.id)}
                                className="p-1 px-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[9px] font-black flex items-center gap-0.5 shadow transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-2.5 h-2.5" />
                                삭제
                              </button>
                              <label className="p-1 px-2 bg-slate-800 hover:bg-slate-950 text-white rounded-lg text-[9px] font-black flex items-center gap-0.5 shadow transition-colors cursor-pointer">
                                <Camera className="w-2.5 h-2.5" />
                                변경
                                <input
                                  type="file"
                                  accept={EVIDENCE_ACCEPT}
                                  onChange={(e) => handleImprovementPhotoUpload(item.id, e)}
                                  className="hidden"
                                />
                              </label>
                            </div>
                          </div>
                        ) : (
                          <label className="flex flex-col items-center justify-center h-16 border border-dashed border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/30 rounded-xl cursor-pointer transition-colors">
                            <Camera className="w-4 h-4 text-slate-400 mb-1" />
                            <span className="text-[9px] font-black text-slate-500 hover:text-emerald-600">추가 조치사진 등록</span>
                            <input
                              type="file"
                              accept={EVIDENCE_ACCEPT}
                              onChange={(e) => handleImprovementPhotoUpload(item.id, e)}
                              className="hidden"
                            />
                          </label>
                        )}
                      </div>
                    </div>

                  </div>
                ))}
              </div>
            </div>

            {/* ========================================== */}
            {/* [모바일/PC 디지털 전자서명 6종 입력란] */}
            {/* ========================================== */}
            {selectedRecord && (
              <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-md mb-8 no-print space-y-4">
                <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
                  <FileCheck className="w-5 h-5 text-indigo-600" />
                  <div>
                    <h3 className="text-sm font-black text-slate-800">현장 개선요청서 디지털 전자서명</h3>
                    <p className="text-[10px] text-slate-400 mt-0.5">상단의 현장 점검 개선요청서 상의 결재 도장 라인에 대입할 서명을 날인합니다. (결재 도장칸을 눌러 이 위치로 바로 포커스할 수 있습니다)</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div id="sig-pad-action-inspectorSecondary">
                    <SignaturePad
                      title="① 점검자(부) 서명"
                      signerType="inspectorSecondary"
                      signerName={selectedRecord.inspectorSecondary || ''}
                      value={selectedRecord.signatures?.inspectorSecondary?.signatureImage}
                      signedAt={selectedRecord.signatures?.inspectorSecondary?.signedAt}
                      onSave={(name, img, time) => handleSaveSignature('inspectorSecondary', name, img, time)}
                      onClear={() => handleClearSignature('inspectorSecondary')}
                    />
                  </div>
                  <div id="sig-pad-action-inspectorPrimary">
                    <SignaturePad
                      title="② 점검자(정) 서명"
                      signerType="inspectorPrimary"
                      signerName={selectedRecord.inspectorPrimary || ''}
                      value={selectedRecord.signatures?.inspectorPrimary?.signatureImage}
                      signedAt={selectedRecord.signatures?.inspectorPrimary?.signedAt}
                      onSave={(name, img, time) => handleSaveSignature('inspectorPrimary', name, img, time)}
                      onClear={() => handleClearSignature('inspectorPrimary')}
                    />
                  </div>
                  <div id="sig-pad-action-inspectorTeamLeader">
                    <SignaturePad
                      title="③ 안전보건팀장 서명"
                      signerType="inspectorTeamLeader"
                      signerName={selectedRecord.inspectorTeamLeader || ''}
                      value={selectedRecord.signatures?.inspectorTeamLeader?.signatureImage}
                      signedAt={selectedRecord.signatures?.inspectorTeamLeader?.signedAt}
                      onSave={(name, img, time) => handleSaveSignature('inspectorTeamLeader', name, img, time)}
                      onClear={() => handleClearSignature('inspectorTeamLeader')}
                    />
                  </div>
                  <div id="sig-pad-action-auditedSupervisor">
                    <SignaturePad
                      title="④ 관리감독자 서명"
                      signerType="auditedSupervisor"
                      signerName={selectedRecord.auditedSupervisor || ''}
                      value={selectedRecord.signatures?.auditedSupervisor?.signatureImage}
                      signedAt={selectedRecord.signatures?.auditedSupervisor?.signedAt}
                      onSave={(name, img, time) => handleSaveSignature('auditedSupervisor', name, img, time)}
                      onClear={() => handleClearSignature('auditedSupervisor')}
                    />
                  </div>
                  <div id="sig-pad-action-auditedSafetyOfficer">
                    <SignaturePad
                      title="⑤ 안전보건관리담당자 서명"
                      signerType="auditedSafetyOfficer"
                      signerName={selectedRecord.auditedSafetyOfficer || ''}
                      value={selectedRecord.signatures?.auditedSafetyOfficer?.signatureImage}
                      signedAt={selectedRecord.signatures?.auditedSafetyOfficer?.signedAt}
                      onSave={(name, img, time) => handleSaveSignature('auditedSafetyOfficer', name, img, time)}
                      onClear={() => handleClearSignature('auditedSafetyOfficer')}
                    />
                  </div>
                  <div id="sig-pad-action-auditedGeneralManager">
                    <SignaturePad
                      title="⑥ 안전보건총괄책임자 서명"
                      signerType="auditedGeneralManager"
                      signerName={selectedRecord.auditedGeneralManager || ''}
                      value={selectedRecord.signatures?.auditedGeneralManager?.signatureImage}
                      signedAt={selectedRecord.signatures?.auditedGeneralManager?.signedAt}
                      onSave={(name, img, time) => handleSaveSignature('auditedGeneralManager', name, img, time)}
                      onClear={() => handleClearSignature('auditedGeneralManager')}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* ========================================== */}
            {/* [인쇄/PDF 출력 물리 원장 템플릿] */}
            {/* ========================================== */}
            <div
              id="printable-action-plan-area"
              className="bg-white rounded-3xl p-8 border border-slate-200/80 shadow-md text-black mx-auto max-w-[210mm] leading-normal font-sans"
            >
              {/* 원장 헤더 명판 */}
              <div className="text-center pb-6">
                <span className="text-xs uppercase tracking-widest font-black text-slate-400 block no-print">[현장 안전개선 종합 실무서식]</span>
                <h1 className="text-2xl font-extrabold tracking-tight text-black border-b-4 border-black pb-3 mt-1 uppercase decoration-solid">
                  현 장 개 선 요 청 서 (Action Required)
                </h1>
              </div>

              {/* 메타데이터 및 결재칸 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4 border-b-2 border-black pb-5">
                {/* 메타 명판 */}
                <table className="w-full text-xs text-left border-collapse border border-black text-black">
                  <tbody>
                    <tr>
                      <th className="border border-black bg-slate-100 p-2 font-bold w-24 text-center">점검 공장</th>
                      <td className="border border-black p-2 font-semibold">{selectedRecord.workplaceName}</td>
                    </tr>
                    <tr>
                      <th className="border border-black bg-slate-100 p-2 font-bold w-24 text-center">점검 일자</th>
                      <td className="border border-black p-2 font-mono">{selectedRecord.date} ({selectedRecord.quarter})</td>
                    </tr>
                    <tr>
                      <th className="border border-black bg-slate-100 p-2 font-bold w-24 text-center">인스펙터</th>
                      <td className="border border-black p-2 font-semibold">점검자(정): {selectedRecord.inspectorPrimary} (안전보건팀장: {selectedRecord.inspectorTeamLeader})</td>
                    </tr>
                  </tbody>
                </table>

                {/* 결재 도장 라인 */}
                <div className="flex justify-end h-full">
                  <table className="border-collapse border border-black text-[10px] w-full max-w-[420px] text-center bg-white shadow-sm overflow-hidden">
                    <tbody>
                      {/* Row 1: 점검자 타이틀 */}
                      <tr className="border-b border-black">
                        <td rowSpan={2} className="border-r border-black w-10 font-bold bg-slate-50 text-[10px] py-2 text-center align-middle whitespace-pre-wrap">
                          {"점\n검\n자"}
                        </td>
                        <td className="border-r border-black bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800 w-[120px]">
                          점검자(부)
                        </td>
                        <td className="border-r border-black bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800 w-[120px]">
                          점검자(정)
                        </td>
                        <td className="bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800 w-[120px]">
                          안전보건팀장
                        </td>
                      </tr>
                      {/* Row 2: 점검자 이름 */}
                      <tr className="border-b border-black">
                        <td 
                          className="border-r border-black h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative cursor-pointer hover:bg-indigo-50/50 transition-colors"
                          title="클릭하여 하단 서명란으로 이동"
                          onClick={() => document.getElementById('sig-pad-action-inspectorSecondary')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          {selectedRecord.signatures?.inspectorSecondary?.signatureImage ? (
                            <div className="flex flex-col items-center justify-center p-0.5">
                              <span className="text-[10px] font-extrabold text-slate-500 block leading-none">{selectedRecord.inspectorSecondary}</span>
                              <img
                                src={selectedRecord.signatures.inspectorSecondary.signatureImage}
                                alt="서명"
                                className="h-10 max-w-[80px] object-contain mix-blend-multiply mx-auto"
                                referrerPolicy="no-referrer"
                              />
                              <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none">{selectedRecord.signatures.inspectorSecondary.signedAt.split(' ')[0]}</span>
                            </div>
                          ) : selectedRecord.inspectorSecondary ? (
                            <>
                              <span className="text-sm font-black text-indigo-950">{selectedRecord.inspectorSecondary}</span>
                              <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5">(인)</span>
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                        <td 
                          className="border-r border-black h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative cursor-pointer hover:bg-indigo-50/50 transition-colors"
                          title="클릭하여 하단 서명란으로 이동"
                          onClick={() => document.getElementById('sig-pad-action-inspectorPrimary')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          {selectedRecord.signatures?.inspectorPrimary?.signatureImage ? (
                            <div className="flex flex-col items-center justify-center p-0.5">
                              <span className="text-[10px] font-extrabold text-slate-500 block leading-none">{selectedRecord.inspectorPrimary}</span>
                              <img
                                src={selectedRecord.signatures.inspectorPrimary.signatureImage}
                                alt="서명"
                                className="h-10 max-w-[80px] object-contain mix-blend-multiply mx-auto"
                                referrerPolicy="no-referrer"
                              />
                              <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none">{selectedRecord.signatures.inspectorPrimary.signedAt.split(' ')[0]}</span>
                            </div>
                          ) : selectedRecord.inspectorPrimary ? (
                            <>
                              <span className="text-sm font-black text-indigo-950">{selectedRecord.inspectorPrimary}</span>
                              <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5">(인)</span>
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                        <td 
                          className="h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative cursor-pointer hover:bg-indigo-50/50 transition-colors"
                          title="클릭하여 하단 서명란으로 이동"
                          onClick={() => document.getElementById('sig-pad-action-inspectorTeamLeader')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          {selectedRecord.signatures?.inspectorTeamLeader?.signatureImage ? (
                            <div className="flex flex-col items-center justify-center p-0.5">
                              <span className="text-[10px] font-extrabold text-slate-500 block leading-none">{selectedRecord.inspectorTeamLeader}</span>
                              <img
                                src={selectedRecord.signatures.inspectorTeamLeader.signatureImage}
                                alt="서명"
                                className="h-10 max-w-[80px] object-contain mix-blend-multiply mx-auto"
                                referrerPolicy="no-referrer"
                              />
                              <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none">{selectedRecord.signatures.inspectorTeamLeader.signedAt.split(' ')[0]}</span>
                            </div>
                          ) : selectedRecord.inspectorTeamLeader ? (
                            <>
                              <span className="text-sm font-black text-indigo-950">{selectedRecord.inspectorTeamLeader}</span>
                              <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5">(결재)</span>
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                      </tr>

                      {/* Row 3: 수검자 타이틀 */}
                      <tr className="border-b border-black">
                        <td rowSpan={2} className="border-r border-black w-10 font-bold bg-slate-50 text-[10px] py-2 text-center align-middle whitespace-pre-wrap">
                          {"수\n검\n자"}
                        </td>
                        <td className="border-r border-black bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800">
                          관리감독자
                        </td>
                        <td className="border-r border-black bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800">
                          안전보건관리담당자
                        </td>
                        <td className="bg-slate-50 py-1.5 px-1 font-extrabold text-slate-800">
                          안전보건총괄책임자
                        </td>
                      </tr>
                      {/* Row 4: 수검자 이름 */}
                      <tr>
                        <td 
                          className="border-r border-black h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative cursor-pointer hover:bg-indigo-50/50 transition-colors"
                          title="클릭하여 하단 서명란으로 이동"
                          onClick={() => document.getElementById('sig-pad-action-auditedSupervisor')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          {selectedRecord.signatures?.auditedSupervisor?.signatureImage ? (
                            <div className="flex flex-col items-center justify-center p-0.5">
                              <span className="text-[10px] font-extrabold text-slate-500 block leading-none">{selectedRecord.auditedSupervisor}</span>
                              <img
                                src={selectedRecord.signatures.auditedSupervisor.signatureImage}
                                alt="서명"
                                className="h-10 max-w-[80px] object-contain mix-blend-multiply mx-auto"
                                referrerPolicy="no-referrer"
                              />
                              <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none">{selectedRecord.signatures.auditedSupervisor.signedAt.split(' ')[0]}</span>
                            </div>
                          ) : selectedRecord.auditedSupervisor ? (
                            <>
                              <span className="text-sm font-black text-indigo-950">{selectedRecord.auditedSupervisor}</span>
                              <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5">(인)</span>
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                        <td 
                          className="border-r border-black h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative cursor-pointer hover:bg-indigo-50/50 transition-colors"
                          title="클릭하여 하단 서명란으로 이동"
                          onClick={() => document.getElementById('sig-pad-action-auditedSafetyOfficer')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          {selectedRecord.signatures?.auditedSafetyOfficer?.signatureImage ? (
                            <div className="flex flex-col items-center justify-center p-0.5">
                              <span className="text-[10px] font-extrabold text-slate-500 block leading-none">{selectedRecord.auditedSafetyOfficer}</span>
                              <img
                                src={selectedRecord.signatures.auditedSafetyOfficer.signatureImage}
                                alt="서명"
                                className="h-10 max-w-[80px] object-contain mix-blend-multiply mx-auto"
                                referrerPolicy="no-referrer"
                              />
                              <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none">{selectedRecord.signatures.auditedSafetyOfficer.signedAt.split(' ')[0]}</span>
                            </div>
                          ) : selectedRecord.auditedSafetyOfficer ? (
                            <>
                              <span className="text-sm font-black text-indigo-950">{selectedRecord.auditedSafetyOfficer}</span>
                              <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5">(인)</span>
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                        <td 
                          className="h-14 text-center align-middle font-semibold px-1 text-slate-900 bg-white relative cursor-pointer hover:bg-indigo-50/50 transition-colors"
                          title="클릭하여 하단 서명란으로 이동"
                          onClick={() => document.getElementById('sig-pad-action-auditedGeneralManager')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          {selectedRecord.signatures?.auditedGeneralManager?.signatureImage ? (
                            <div className="flex flex-col items-center justify-center p-0.5">
                              <span className="text-[10px] font-extrabold text-slate-500 block leading-none">{selectedRecord.auditedGeneralManager}</span>
                              <img
                                src={selectedRecord.signatures.auditedGeneralManager.signatureImage}
                                alt="서명"
                                className="h-10 max-w-[80px] object-contain mix-blend-multiply mx-auto"
                                referrerPolicy="no-referrer"
                              />
                              <span className="text-[7px] text-slate-400 font-mono scale-90 leading-none">{selectedRecord.signatures.auditedGeneralManager.signedAt.split(' ')[0]}</span>
                            </div>
                          ) : selectedRecord.auditedGeneralManager ? (
                            <>
                              <span className="text-sm font-black text-indigo-950">{selectedRecord.auditedGeneralManager}</span>
                              <span className="text-[10px] text-slate-500 font-extrabold block mt-0.5">(인)</span>
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 인쇄 메인 테이블 */}
              <div className="mt-6">
                <table className="action-plan-table w-full text-left border-collapse border-2 border-black text-xs bg-white text-black">
                  <thead className="bg-slate-100">
                    <tr className="text-center font-bold">
                      <th className="border-2 border-black p-2.5 w-12 text-center">No</th>
                      <th className="border-2 border-black p-2.5 text-center">현 장 개 선 요 구 사 항</th>
                      <th className="border-2 border-black p-2.5 w-80 text-center">사 진 (현장 점검사진 vs 조치완료사진)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {defectiveItems.map((item, index) => (
                      <tr key={item.id}>
                        {/* No */}
                        <td className="border-2 border-black p-3 text-center font-bold font-mono align-middle w-12">
                          {index + 1}
                        </td>
                        
                        {/* 현장 개선 요구사항 */}
                        <td className="border-2 border-black p-3 align-top space-y-2 leading-relaxed">
                          <div className="text-[10px] uppercase font-bold text-indigo-700 bg-slate-50 p-1.5 border border-slate-200 inline-block rounded">
                            {item.division} &gt; {item.subDivision}
                          </div>
                          <div className="text-[10.5px] font-bold text-slate-500 pt-1">소분류: {item.detailDivision || '전반 공정'}</div>
                          <div className="font-bold text-black border-b border-dashed border-slate-200 pb-1.5 mt-1 text-[11.5px]">
                            평가문항: {item.question}
                          </div>
                          
                          <div className="pt-1.5">
                            <span className="text-[9px] font-bold text-rose-600 block">[점검의견 - 부적합 사유]</span>
                            <p className="text-slate-800 leading-snug font-medium mt-0.5 text-[10.5px]">
                              {item.comment || '지적 세부의견이 기록되지 않았습니다.'}
                            </p>
                          </div>
                          
                          <div className="pt-2">
                            <span className="text-[9px] font-bold text-indigo-600 block">[개선요구사항 - 권고사항]</span>
                            <p className="text-black leading-normal font-bold text-[11.5px] mt-0.5 whitespace-pre-line bg-indigo-50/25 p-2 border border-indigo-150/50 rounded">
                              {item.requirement}
                            </p>
                          </div>
                        </td>
                        
                        {/* 사진 */}
                        <td className="border-2 border-black p-1.5 align-top text-center w-80">
                          <div className="space-y-2">
                            {/* 1. 현장 점검사진 (당초 지적) */}
                            <div>
                              <div className="text-[9px] font-bold text-rose-600 mb-1 text-left border-b border-rose-100 pb-0.5">[점검 당시 현장사진]</div>
                              {(() => {
                                const onSitePhotos = healAndGetOnSitePhotos(item);
                                if (onSitePhotos.length > 0) {
                                  return (
                                    <div className={`grid ${onSitePhotos.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} gap-1`}>
                                      {onSitePhotos.map((photo, pIdx) => (
                                        <div key={photo.photoId || pIdx} className="border border-slate-300 rounded overflow-hidden bg-slate-50 relative flex items-center justify-center h-28 max-h-28">
                                          <PhotoImage
                                            photo={photo}
                                            alt={`Before Img ${pIdx}`}
                                            className="w-full h-full max-w-full max-h-28 object-contain"
                                          />
                                          {photo.caption && (
                                            <div className="absolute bottom-0 inset-x-0 bg-black/60 text-[7px] text-white px-1 py-0.5 truncate text-center leading-none">
                                              {photo.caption}
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  );
                                } else {
                                  return (
                                    <div className="border border-dashed border-slate-200 rounded py-2 flex items-center justify-center text-slate-400 bg-slate-50/10 text-[9px] font-semibold">
                                      점검 당시 사진 없음
                                    </div>
                                  );
                                }
                              })()}
                            </div>

                            {/* 2. 조치완료사진 (이행 증빙) */}
                            <div>
                              <div className="text-[9px] font-bold text-emerald-600 mb-1 text-left border-b border-emerald-100 pb-0.5">[개선 조치완료사진]</div>
                              {item.improvementPhoto ? (
                                <div className="border border-slate-300 rounded overflow-hidden bg-slate-50 flex items-center justify-center h-28 max-h-28">
                                  <PhotoImage
                                    photo={item.improvementPhoto}
                                    alt={`After Img ${item.id}`}
                                    className="w-full h-full max-w-full max-h-28 object-contain"
                                  />
                                </div>
                              ) : (
                                <div className="border border-dashed border-slate-200 rounded py-2 flex items-center justify-center text-slate-400 bg-slate-50/10 text-[9px] font-semibold">
                                  조치완료 사진 없음
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 하단 요람 및 문명 */}
              <div className="mt-8 pt-4 border-t border-black text-center text-[10px] text-slate-500 font-medium">
                <p className="leading-relaxed">
                  위와 같이 정기 안전보건 점검 결과에 따른 조치요청사항을 통보하오니, 각 관리 책임자는 규정 기한 내에 개선을 이행하고 증빙자료를 구비하여 보고하여 주시기 바랍니다.
                </p>
                <div className="text-right mt-4 text-[9px] font-mono text-slate-400">
                  <p>Issue Key: {selectedRecord.id}-{selectedRecord.workplaceId}</p>
                </div>
              </div>

            </div>

          </div>
        )
      ) : (
        <div className="bg-white rounded-3xl p-12 text-center border border-slate-200">
          <span className="text-xs text-slate-400 block font-semibold">점검 기록을 로딩 중입니다...</span>
        </div>
      )}

      {/* 4. 이미지 고화질 전면 돋보기 모달 팝업 */}
      {activeEnlargedPhoto && (
        <div 
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-xs flex items-center justify-center p-4 no-print cursor-zoom-out"
          onClick={() => setActiveEnlargedPhoto(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center">
            <button
              onClick={() => setActiveEnlargedPhoto(null)}
              className="absolute -top-12 right-0 p-2 text-white/80 hover:text-white transition-colors bg-white/10 hover:bg-white/20 rounded-full cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <PhotoImage 
              photo={activeEnlargedPhoto} 
              alt="Enlarged Visual" 
              className="max-w-full max-h-[80vh] object-contain rounded-2xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}

    </div>
  );
}
