/**
 * @file SignaturePad.tsx
 * @description 마우스 및 터치 드래그를 지원하는 공통 전자 서명 캔버스 컴포넌트입니다.
 * PC에서는 마우스 드래그를, 모바일/태블릿 기기에서는 터치 기반 서명을 지원하며 이미지 데이터를 Base64 형식으로 저장합니다.
 */

import React, { useRef, useState, useEffect } from 'react';
import { Sparkles, Trash2, CheckCircle2, RotateCcw, User } from 'lucide-react';

export interface SignaturePadProps {
  /** 서명 영역 상단에 표시될 제목 */
  title: string;
  /** 서명 주체 역할 구분자 (예: 'inspectorPrimary') */
  signerType: string;
  /** 초기 서명자 성명 */
  signerName: string;
  /** 필수 서명 여부 */
  required?: boolean;
  /** 로컬스토리지 또는 기존 레코드로부터 탑재할 Base64 이미지 URL */
  value?: string;
  /** 서명 일시 (있는 경우 표시) */
  signedAt?: string;
  /** 서명 완료 시 부모컴포넌트로 데이터 전송 */
  onSave: (signerName: string, signatureImage: string, signedAt: string) => void;
  /** 서명 삭제 시 호출될 콜백 */
  onClear: () => void;
  /** 보기만 가능한 모드인지 여부 */
  readOnly?: boolean;
}

/**
 * @function SignaturePad
 * @description 전자 서명을 받고 관리하는 캔버스 컴포넌트입니다.
 * @param {SignaturePadProps} props - 컴포넌트 Props
 * @returns {JSX.Element} 전자서명 컴포넌트 UI
 */
export const SignaturePad: React.FC<SignaturePadProps> = ({
  title,
  signerType,
  signerName: initialSignerName,
  required = false,
  value,
  signedAt,
  onSave,
  onClear,
  readOnly = false,
}) => {
  // Silenced repetitive render initialized log to prevent console clutter

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [signerName, setSignerName] = useState(initialSignerName || '');
  const [savedSignature, setSavedSignature] = useState<string | undefined>(value);
  const [savedTime, setSavedTime] = useState<string | undefined>(signedAt);
  const [isCanvasBlank, setIsCanvasBlank] = useState(true);
  const [imageRenderError, setImageRenderError] = useState(false);

  // 이미지 유효성 사전에 검사하는 헬퍼
  const isImageValid = React.useMemo(() => {
    if (!savedSignature || typeof savedSignature !== 'string') return false;
    const trimmed = savedSignature.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const u = new URL(trimmed);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch {
        return false;
      }
    }
    return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(trimmed);
  }, [savedSignature]);

  // 초기 value 또는 이름 전달 시 상태 동기화
  useEffect(() => {
    // Silenced sync parameters log
    setSavedSignature(value);
    setSavedTime(signedAt);
    setImageRenderError(false);
    if (initialSignerName) {
      setSignerName(initialSignerName);
    }
  }, [value, signedAt, initialSignerName]);

  // 터치 이벤트 발생시 모바일 스크롤 처우 제어 및 드로잉 구현
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || readOnly || savedSignature) return;

    /**
     * @function preventDefaultBehavior
     * @description 터치 움직임 발생시 브라우저 디폴트 스크롤 이벤트를 방지합니다.
     * @param {TouchEvent} e - 터치 이벤트 객체
     */
    const preventDefaultBehavior = (e: TouchEvent) => {
      console.log(`[SignaturePad] Prevent mobile scroll behaviour during touchscreen signatures`);
      e.preventDefault();
    };

    // 타겟 캔버스에 직접 passive가 아닌 터치 이벤트 리스너를 바인딩하여 줌/스크롤 튕김을 전면 방지
    canvas.addEventListener('touchstart', preventDefaultBehavior, { passive: false });
    canvas.addEventListener('touchmove', preventDefaultBehavior, { passive: false });

    return () => {
      canvas.removeEventListener('touchstart', preventDefaultBehavior);
      canvas.removeEventListener('touchmove', preventDefaultBehavior);
    };
  }, [readOnly, savedSignature]);

  // 화면 크기 변동 시 캔버스 스케일링 대응
  useEffect(() => {
    const handleResize = () => {
      console.log(`[SignaturePad] Resize event detected. Re-scaling signature canvas.`);
      resizeCanvas();
    };
    window.addEventListener('resize', handleResize);
    resizeCanvas();

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [savedSignature, readOnly]);

  /**
   * @function resizeCanvas
   * @description 부모 요소 너비에 맞게 HTML5 Canvas의 픽셀 해상도를 맞춥니다.
   */
  const resizeCanvas = () => {
    console.log(`[SignaturePad] resizeCanvas invoked`);
    const canvas = canvasRef.current;
    if (!canvas) return;

    // 이미 저장된 서명이 등록된 경우에는 캔버스를 건드리지 않고 원본 이미지로 표시 처리
    if (savedSignature) return;

    const rect = canvas.parentElement?.getBoundingClientRect();
    if (rect) {
      canvas.width = rect.width;
      canvas.height = 150; // 고정 모바일/PC 대응 높이
      // 컨텍스트 환경설정 복구 (선 스타일 지정)
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.strokeStyle = '#0f172a'; // Slate-900 딥 블랙 잉크색상
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }
    }
  };

  /**
   * @function getCoordinates
   * @description 마우스 혹은 터치 이벤트로부터 캔버스 좌표를 반환합니다.
   * @param {React.MouseEvent | React.TouchEvent} e - 마우스/터치 리액트 합성 이벤트
   */
  const getCoordinates = (e: React.MouseEvent | React.TouchEvent) => {
    console.log(`[SignaturePad] getCoordinates executed for type: ${e.type}`);
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };

    const rect = canvas.getBoundingClientRect();
    
    if ('touches' in e) {
      if (e.touches.length === 0) return { x: 0, y: 0 };
      const touch = e.touches[0];
      return {
        x: touch.clientX - rect.left,
        y: touch.clientY - rect.top,
      };
    } else {
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
    }
  };

  /**
   * @function startDrawing
   * @description 캔버스 위에 그리기를 시작합니다.
   * @param {React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>} e - 이벤트 객체
   */
  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    console.log(`[SignaturePad] startDrawing invoked`);
    if (readOnly || savedSignature) return;

    const { x, y } = getCoordinates(e);
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawing(true);
    setIsCanvasBlank(false);
  };

  /**
   * @function draw
   * @description 마우스/터치 위치 이동에 따라 선을 계속 그립니다.
   * @param {React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>} e - 이벤트 객체
   */
  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing || readOnly || savedSignature) return;

    const { x, y } = getCoordinates(e);
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.lineTo(x, y);
    ctx.stroke();
  };

  /**
   * @function stopDrawing
   * @description 마우스/터치 조작 해제 시 선그리기를 완전 종료합니다.
   */
  const stopDrawing = () => {
    console.log(`[SignaturePad] stopDrawing invoked`);
    if (isDrawing) {
      setIsDrawing(false);
    }
  };

  /**
   * @function handleClearCanvas
   * @description 현재 서명 패드 내 그리기 내용을 초기화합니다.
   */
  const handleClearCanvas = () => {
    console.log(`[SignaturePad] handleClearCanvas invoked`);
    
    // 이미 저장된 서명이 존재하는 경우 검증 경고 후 삭제
    if (savedSignature) {
      const confirmClear = window.confirm('작성한 서명을 지우시겠습니까?');
      if (!confirmClear) {
        console.log(`[SignaturePad] Clear canvas cancelled by user`);
        return;
      }
      setSavedSignature(undefined);
      setSavedTime(undefined);
      setIsCanvasBlank(true);
      onClear();
      // 다이어그램 리사이즈 비동기 스택 배치
      setTimeout(() => resizeCanvas(), 100);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setIsCanvasBlank(true);
    console.log(`[SignaturePad] Canvas drawing cleared completely`);
  };

  /**
   * @function handleSaveSignature
   * @description 서명 패드 내용을 Base64 PNG 이미지로 로컬화하고 패킹하여 저장 콜백으로 보냅니다.
   */
  const handleSaveSignature = () => {
    console.log(`[SignaturePad] handleSaveSignature invoked. Signer name input: ${signerName}`);
    
    if (!signerName.trim()) {
      alert('서명자의 성명을 구체적으로 기재해주십시오.');
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    if (isCanvasBlank) {
      alert('서명란에 직접 마우스 혹은 손가락으로 서명을 남겨주십시오.');
      return;
    }

    // Canvas 디바이스 해상도 데이터 획득 (PNG 파일 인코딩)
    const dataUrl = canvas.toDataURL('image/png');
    const formattedTime = new Date().toLocaleString('ko-KR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });

    console.log(`[SignaturePad] Signature Base64 generated. Length: ${dataUrl.length}`);
    
    setSavedSignature(dataUrl);
    setSavedTime(formattedTime);
    onSave(signerName, dataUrl, formattedTime);
    
    alert('서명이 성공적으로 저장되었습니다.');
  };

  /**
   * @function handleReSign
   * @description 기존 서명 데이터를 폐기하고 서명란을 재활성화합니다.
   */
  const handleReSign = () => {
    console.log(`[SignaturePad] handleReSign invoked`);
    const confirmRe = window.confirm('기존 서명을 삭제하고 다시 서명하시겠습니까?');
    if (!confirmRe) {
      console.log(`[SignaturePad] Resign process cancelled`);
      return;
    }

    setSavedSignature(undefined);
    setSavedTime(undefined);
    setIsCanvasBlank(true);
    onClear();
    
    // 비동기 복원으로 캔버스 초기화 유도
    setTimeout(() => {
      resizeCanvas();
    }, 100);
  };

  return (
    <div 
      className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-sm flex flex-col gap-3 relative transition-all hover:border-slate-300"
      ref={containerRef}
    >
      {/* 서명 제목 및 이름 수집 인풋 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-black text-slate-800 flex items-center gap-1">
            {title}
            {required && <span className="text-red-500 font-extrabold">*</span>}
          </span>
          {savedSignature && (
            <span className="bg-emerald-50 text-[9px] text-emerald-600 font-extrabold px-1.5 py-0.5 rounded-full flex items-center gap-0.5 animate-pulse">
              <CheckCircle2 className="w-3 h-3" />
              서명 완료
            </span>
          )}
        </div>

        {/* 서명자 이름 입력 */}
        {!readOnly && !savedSignature ? (
          <div className="flex items-center gap-1.5">
            <User className="w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              placeholder="서명자 성명"
              value={signerName}
              onChange={(e) => setSignerName(e.target.value)}
              className="py-1 px-2.5 border border-slate-200 rounded-lg text-xs w-28 bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500 font-black text-slate-800"
            />
          </div>
        ) : (
          <div className="text-[11px] font-bold text-slate-800 flex items-center gap-1">
            <span className="text-slate-400 font-medium">성명:</span>
            <span>{signerName || '-'}</span>
          </div>
        )}
      </div>

      {/* 캔버스 또는 이미지 출력 디렉터리 */}
      <div className="relative bg-slate-50 border border-dashed border-slate-200 rounded-xl overflow-hidden h-[150px] flex items-center justify-center">
        {savedSignature ? (
          <div className="w-full h-full flex flex-col items-center justify-center p-2 bg-gradient-to-b from-white to-slate-50">
            {isImageValid && !imageRenderError ? (
              <img
                src={savedSignature}
                alt={`${signerName} 서명`}
                className="h-24 max-w-full object-contain mix-blend-multiply"
                referrerPolicy="no-referrer"
                onError={() => {
                  console.warn('[SignaturePad] Failed to render signature image:', savedSignature);
                  setImageRenderError(true);
                }}
              />
            ) : (
              <div className="flex flex-col items-center justify-center text-center p-2 text-rose-600 gap-1">
                <span className="text-[11px] font-extrabold leading-snug">
                  저장된 서명 이미지 형식이 올바르지 않습니다.
                </span>
                <span className="text-[9.5px] text-slate-500 font-medium">
                  기존 서명을 삭제하고 다시 서명해 주세요.
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={handleReSign}
                    className="mt-1 text-[10px] bg-rose-100 hover:bg-rose-200 text-rose-700 px-2.5 py-1 rounded-md font-bold transition cursor-pointer"
                  >
                    서명 초기화 및 다시 서명
                  </button>
                )}
              </div>
            )}
            {savedTime && (
              <span className="text-[9px] font-mono text-slate-400 mt-1">
                서명일시: {savedTime}
              </span>
            )}
          </div>
        ) : (
          <>
            {/* 안내 레이어 */}
            {isCanvasBlank && (
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none select-none text-slate-400 gap-1.5">
                <Sparkles className="w-5 h-5 text-indigo-400/70" />
                <span className="text-[11px] font-bold tracking-tight">이곳에 서명해 주세요</span>
                <span className="text-[9px] text-slate-400/80">마우스 드래그 또는 터치 입력</span>
              </div>
            )}
            
            <canvas
              ref={canvasRef}
              onMouseDown={startDrawing}
              onMouseMove={draw}
              onMouseUp={stopDrawing}
              onMouseLeave={stopDrawing}
              onTouchStart={startDrawing}
              onTouchMove={draw}
              onTouchEnd={stopDrawing}
              className={`w-full h-full block cursor-crosshair bg-white ${readOnly ? 'pointer-events-none opacity-50' : ''}`}
            />
          </>
        )}
      </div>

      {/* 조작 액션 바 */}
      {!readOnly && (
        <div className="flex items-center justify-between mt-1 pt-2 border-t border-slate-50">
          <div>
            {!savedSignature && !isCanvasBlank && (
              <button
                type="button"
                onClick={handleClearCanvas}
                className="inline-flex items-center gap-1 text-[10px] text-rose-500 font-bold hover:text-rose-600 border border-rose-100 hover:border-rose-200 bg-rose-50/50 hover:bg-rose-50 px-2 py-1 rounded-lg transition-all"
              >
                <Trash2 className="w-3 h-3" />
                지우기
              </button>
            )}
          </div>

          <div className="flex gap-2">
            {savedSignature ? (
              <button
                type="button"
                onClick={handleReSign}
                className="inline-flex items-center gap-1 text-[10px] text-slate-600 font-extrabold hover:text-slate-800 border border-slate-200 hover:border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 rounded-lg shadow-2xs transition-all"
              >
                <RotateCcw className="w-3 h-3" />
                다시 서명
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSaveSignature}
                disabled={isCanvasBlank}
                className={`inline-flex items-center gap-1.5 text-[10px] font-black px-3 py-1.5 rounded-lg shadow-sm transition-all ${
                  isCanvasBlank
                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-100'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer hover:shadow-md'
                }`}
              >
                <CheckCircle2 className="w-3 h-3" />
                서명 저장
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
