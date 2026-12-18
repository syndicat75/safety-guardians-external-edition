/**
 * @file PhotoImage.tsx
 * @description 점검 및 개선조치 사진 출력을 위한 지능형 복구 및 로딩 보정 탑재 공통 이미지 컴포넌트입니다.
 *             다중 이미지 후보(Base64, Direct URL, Drive Proxy 등) 순차 자동 복구 및 상세 진단 UI를 지원합니다.
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { getPhotoDisplaySrcCandidates, hasUsablePhotoSource, debugPhotoSource } from '../utils/photoUtils';
import { logFunctionCall } from '../utils/logger';
import { isPdfAttachment, pdfAttachmentUrl, pdfAttachmentName } from '../utils/evidenceAttachments';
import { AlertCircle, RefreshCw, Copy, Check, ImageOff } from 'lucide-react';

export interface PhotoImageProps {
  /** 사진 데이터 객체 또는 URL 문자열 */
  photo?: any;
  /** 레거시 src prop 지원 */
  src?: any;
  /** 이미지 대체 설명 */
  alt?: string;
  /** Tailwind 스타일 시트 클래스 */
  className?: string;
  /** 클릭 핸들러 */
  onClick?: (e?: any) => void;
  /** 진단용 컨텍스트 식별자 */
  context?: string;
}

interface ErrorDetails {
  errorCode?: string;
  message?: string;
  httpStatus?: number;
  requestId?: string;
}

type PhotoLoadStatus = 'IDLE' | 'LOADING' | 'SUCCESS' | 'ERROR';

// In-memory cache for successfully fetched proxy image Blob URLs
const proxyBlobCache = new Map<string, string>();

export default function PhotoImage(props: PhotoImageProps) {
  const value = props.photo ?? props.src;
  if (!isPdfAttachment(value)) return <ImageAttachment {...props} />;
  const url = pdfAttachmentUrl(value);
  const name = pdfAttachmentName(value);
  return <div className={`flex min-h-[64px] w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border border-slate-200 bg-white p-2 text-center text-xs text-slate-700 ${props.className || ''}`}>
    <span className="font-extrabold text-red-600">PDF</span>
    <span className="max-w-full truncate text-[10px]" title={name}>{name}</span>
    {url ? <div className="flex flex-wrap justify-center gap-1 print:hidden">
      <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" onClick={e => e.stopPropagation()} className="font-bold text-[10px] text-indigo-700 underline">열기</a>
      <a href={url + '&download=1'} referrerPolicy="no-referrer" onClick={e => e.stopPropagation()} className="font-bold text-[10px] text-indigo-700 underline">다운로드</a>
    </div> : <span className="text-slate-500">첨부 링크 없음</span>}
  </div>;
}

function ImageAttachment({ photo, src, alt, className, onClick, context }: PhotoImageProps) {
  // photo 또는 src prop 정규화
  const photoInput = photo ?? src ?? null;
  const usable = hasUsablePhotoSource(photoInput);

  // photoInput 객체가 렌더링마다 새로 생성되어도 동일 내용이면 candidateKey가 동일
  const candidateKey = useMemo(() => {
    if (!usable || !photoInput) return '';
    const candList = getPhotoDisplaySrcCandidates(photoInput);
    return candList.join('|');
  }, [photoInput, usable]);

  const candidates = useMemo(() => {
    return candidateKey ? candidateKey.split('|') : [];
  }, [candidateKey]);

  logFunctionCall('PhotoImage', {
    photoId: photoInput?.photoId || photoInput?.id || (typeof photoInput === 'string' ? 'string_url' : undefined),
    usable,
    candidateCount: candidates.length,
    context: context || 'UNKNOWN',
  });

  const [status, setStatus] = useState<PhotoLoadStatus>('IDLE');
  const [sourceIndex, setSourceIndex] = useState(0);
  const [displayUrl, setDisplayUrl] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<ErrorDetails | null>(null);
  const [copied, setCopied] = useState(false);
  const [manualRetryToken, setManualRetryToken] = useState(0);

  const lastRequestedKeyRef = useRef<string | null>(null);
  const autoAttemptCountMapRef = useRef<Map<string, number>>(new Map());
  const activeObjectUrlRef = useRef<string | null>(null);

  // candidateKey가 변경될 때만 상태 초기화
  useEffect(() => {
    setSourceIndex(0);
    setStatus('IDLE');
    setErrorDetails(null);
    setDisplayUrl(null);
    lastRequestedKeyRef.current = null;
  }, [candidateKey]);

  // 후보 소스 순차 로딩 및 프록시 처리
  useEffect(() => {
    if (!usable || candidates.length === 0) {
      setStatus('IDLE');
      setDisplayUrl(null);
      return;
    }

    if (sourceIndex >= candidates.length) {
      setStatus('ERROR');
      if (!errorDetails) {
        setErrorDetails({
          errorCode: 'NO_VALID_CANDIDATE',
          message: '가용한 사진 소스가 없습니다.',
        });
      }
      return;
    }

    const currentCandidate = candidates[sourceIndex];
    if (!currentCandidate) return;

    debugPhotoSource(`PhotoImage[candidate_${sourceIndex}]`, photoInput, currentCandidate);

    // 1. Base64 또는 일반 HTTP/HTTPS/blob URL인 경우 즉시 사용
    if (!currentCandidate.startsWith('/api/')) {
      setDisplayUrl(currentCandidate);
      setStatus('SUCCESS');
      return;
    }

    // 2. /api/ 프록시 요청인 경우 인메모리 Blob 캐시 확인
    if (proxyBlobCache.has(currentCandidate)) {
      setDisplayUrl(proxyBlobCache.get(currentCandidate)!);
      setStatus('SUCCESS');
      return;
    }

    const requestKey = `${currentCandidate}#token_${manualRetryToken}`;

    // 이전과 동일한 요청키가 이미 오류로 끝난 경우 추가 재요청 차단
    if (lastRequestedKeyRef.current === requestKey && status === 'ERROR') {
      return;
    }

    const baseCandidateKey = currentCandidate;
    const currentAttempts = autoAttemptCountMapRef.current.get(baseCandidateKey) || 0;
    const MAX_AUTOMATIC_ATTEMPTS = 1;

    // 수동 재시도가 아닌 경우 자동 요청 횟수 제한 (무한루프 방지)
    if (manualRetryToken === 0 && currentAttempts >= MAX_AUTOMATIC_ATTEMPTS) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn('[PHOTO_REQUEST_LOOP_BLOCKED]', {
          requestKeySuffix: currentCandidate.slice(-25),
          attemptCount: currentAttempts,
          lastStatus: status,
        });
      }
      setStatus('ERROR');
      return;
    }

    lastRequestedKeyRef.current = requestKey;
    autoAttemptCountMapRef.current.set(baseCandidateKey, currentAttempts + 1);
    setStatus('LOADING');

    let isMounted = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    fetch(currentCandidate, { signal: controller.signal })
      .then(async (res) => {
        clearTimeout(timeoutId);
        if (!isMounted) return;

        if (res.ok) {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.startsWith('image/') || contentType.startsWith('application/octet-stream')) {
            const blob = await res.blob();
            if (!isMounted) return;

            const objectUrl = URL.createObjectURL(blob);
            if (activeObjectUrlRef.current && activeObjectUrlRef.current.startsWith('blob:')) {
              URL.revokeObjectURL(activeObjectUrlRef.current);
            }
            activeObjectUrlRef.current = objectUrl;

            proxyBlobCache.set(currentCandidate, objectUrl);
            setDisplayUrl(objectUrl);
            setStatus('SUCCESS');
            setErrorDetails(null);
            return;
          }
        }

        // 응답 실패 파싱 (JSON 또는 TEXT)
        let errJson: ErrorDetails = {};
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          try {
            errJson = await res.json();
          } catch {
            errJson = { message: `HTTP ${res.status} 응답` };
          }
        } else {
          try {
            const text = await res.text();
            errJson = { message: text.slice(0, 100) || `HTTP ${res.status} 응답` };
          } catch {
            errJson = { message: `HTTP ${res.status} 응답` };
          }
        }

        const newError: ErrorDetails = {
          errorCode: errJson.errorCode || (res.status === 400 ? 'INVALID_FILE_ID' : `HTTP_${res.status}`),
          message: errJson.message || `HTTP ${res.status} 응답`,
          httpStatus: res.status,
          requestId: errJson.requestId,
        };

        setErrorDetails(newError);

        // 400, 401, 403, 404 등 클라이언트/권한 오류는 자동 재시도 없이 즉시 ERROR 상태 전환
        if ([400, 401, 403, 404].includes(res.status)) {
          setStatus('ERROR');
          return;
        }

        // 408, 429, 500+ 일시 오류는 다른 후보가 존재할 때만 1회 전환
        if (sourceIndex < candidates.length - 1) {
          setSourceIndex((prev) => prev + 1);
        } else {
          setStatus('ERROR');
        }
      })
      .catch((err) => {
        clearTimeout(timeoutId);
        if (!isMounted) return;

        if (err?.name === 'AbortError') {
          return;
        }

        setErrorDetails({
          errorCode: 'NETWORK_ERROR',
          message: '네트워크 연결이 원활하지 않습니다.',
        });

        if (sourceIndex < candidates.length - 1) {
          setSourceIndex((prev) => prev + 1);
        } else {
          setStatus('ERROR');
        }
      });

    return () => {
      isMounted = false;
      controller.abort();
      clearTimeout(timeoutId);
    };
  }, [usable, candidates, sourceIndex, manualRetryToken]);

  const handleRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    lastRequestedKeyRef.current = null;
    autoAttemptCountMapRef.current.clear();
    setSourceIndex(0);
    setErrorDetails(null);
    setStatus('LOADING');
    setManualRetryToken((prev) => prev + 1);
  };

  const handleCopyErrorDetails = (e: React.MouseEvent) => {
    e.stopPropagation();
    const details = `[PHOTO_ERROR_DIAGNOSTIC]
FileIdSuffix: ${typeof photoInput === 'object' && photoInput?.driveFileId ? String(photoInput.driveFileId).slice(-6) : 'N/A'}
ErrorCode: ${errorDetails?.errorCode || 'UNKNOWN'}
HttpStatus: ${errorDetails?.httpStatus || 'N/A'}
Message: ${errorDetails?.message || 'N/A'}
RequestId: ${errorDetails?.requestId || 'N/A'}
CandidatesCount: ${candidates.length}
Context: ${context || 'UNKNOWN'}`;

    navigator.clipboard.writeText(details).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  // A. 등록된 사진 연결정보 자체가 없거나 유효 소스가 없는 경우
  if (!usable || candidates.length === 0) {
    return (
      <div className="flex h-full min-h-[90px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-3 text-center text-xs text-slate-400 select-none">
        <ImageOff className="w-5 h-5 text-slate-300 mb-1" />
        <span className="font-semibold text-[11px] text-slate-500">사진 연결정보 없음</span>
        <span className="text-[9px] text-slate-400 mt-0.5">등록된 사진 데이터가 존재하지 않습니다.</span>
      </div>
    );
  }

  // B. 로딩 중 UI
  if (status === 'LOADING' && !displayUrl) {
    return (
      <div className="flex h-full min-h-[90px] w-full flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-3 text-center text-xs text-slate-400 animate-pulse select-none">
        <RefreshCw className="w-4 h-4 animate-spin text-slate-400 mb-1" />
        <span className="text-[10px] font-medium text-slate-500">사진 로딩 중...</span>
      </div>
    );
  }

  // C. 최종 실패 및 오류 안내 카드 UI
  if (status === 'ERROR' || (!displayUrl && status !== 'LOADING')) {
    let title = '사진 로딩 실패';
    let message = errorDetails?.message || '사진을 불러오지 못했습니다.';

    if (errorDetails?.errorCode === 'MISSING_FILE_ID') {
      title = '요청정보 누락';
      message = '사진 파일 ID가 전달되지 않았습니다.';
    } else if (errorDetails?.errorCode === 'INVALID_FILE_ID' || errorDetails?.httpStatus === 400) {
      title = '요청정보 오류';
      message = '사진 요청정보(fileId)가 올바르지 않습니다.';
    } else if (errorDetails?.errorCode === 'GOOGLE_DRIVE_FILE_NOT_FOUND' || errorDetails?.httpStatus === 404) {
      title = '파일 미존재';
      message = 'Google Drive에서 해당 사진 파일을 찾을 수 없습니다.';
    } else if (errorDetails?.errorCode === 'GOOGLE_DRIVE_FILE_FORBIDDEN' || errorDetails?.httpStatus === 403) {
      title = '접근 권한 없음';
      message = '현재 Google Drive 연결계정에 사진 접근권한이 없습니다.';
    } else if (
      errorDetails?.errorCode === 'GOOGLE_DRIVE_CONFIG_MISSING' ||
      errorDetails?.errorCode === 'GOOGLE_REFRESH_TOKEN_INVALID'
    ) {
      title = '설정 오류';
      message = 'Google Drive 연결설정을 확인해 주세요.';
    }

    return (
      <div className="flex h-full min-h-[110px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-rose-200 bg-rose-50/40 p-3 text-center text-xs text-slate-600 space-y-1.5 select-none">
        <AlertCircle className="w-4 h-4 text-rose-500" />
        <div className="space-y-0.5">
          <p className="font-bold text-[11px] text-rose-700">{title}</p>
          <p className="text-[10px] text-slate-500 leading-tight max-w-[200px]">{message}</p>
          {errorDetails?.errorCode && (
            <p className="text-[9px] text-rose-500 font-mono">코드: {errorDetails.errorCode}</p>
          )}
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-slate-300 rounded-md text-[10px] font-extrabold text-slate-700 hover:bg-slate-50 shadow-xs transition cursor-pointer"
          >
            <RefreshCw className="w-2.5 h-2.5" />
            다시 불러오기
          </button>
          <button
            type="button"
            onClick={handleCopyErrorDetails}
            className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-slate-300 rounded-md text-[10px] font-bold text-slate-600 hover:bg-slate-50 shadow-xs transition cursor-pointer"
            title="상세 오류 정보 복사"
          >
            {copied ? <Check className="w-2.5 h-2.5 text-emerald-600" /> : <Copy className="w-2.5 h-2.5" />}
            {copied ? '복사됨' : '진단복사'}
          </button>
        </div>
      </div>
    );
  }

  // D. 정상 이미지 출력
  return (
    <img
      src={displayUrl}
      alt={alt || photoInput?.caption || photoInput?.fileName || '현장 사진'}
      className={className}
      referrerPolicy="no-referrer"
      onClick={onClick}
      onError={() => {
        if (sourceIndex < candidates.length - 1) {
          setSourceIndex((prev) => prev + 1);
        } else {
          setStatus('ERROR');
        }
      }}
    />
  );
}
