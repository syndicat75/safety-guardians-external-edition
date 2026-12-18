/**
 * @file budgetPdfExport.ts
 * @description 예산계획 및 예산실적 A3/A4 가로 PDF 고품질 생성 유틸리티.
 *              html2canvas와 jsPDF를 이용하여 캡처 시 발생할 수 있는
 *              Tailwind oklch 색상 오류, CORS/이미지 로딩 실패, Canvas 메모리 초과 등을 방지하고,
 *              단계별 오류 처리 및 자동 안전모드(Safe Mode) 재시도를 지원합니다.
 */

import jsPDF from 'jspdf';
import html2canvasPro from 'html2canvas-pro';

export type PdfGenerationStage =
  | 'prepare-source'
  | 'wait-fonts'
  | 'wait-images'
  | 'capture-canvas'
  | 'canvas-to-image'
  | 'create-pdf'
  | 'add-image'
  | 'save-file';

export class BudgetPdfGenerationError extends Error {
  stage: PdfGenerationStage;
  originalError?: unknown;

  constructor(stage: PdfGenerationStage, message: string, originalError?: unknown) {
    super(message);
    this.name = 'BudgetPdfGenerationError';
    this.stage = stage;
    this.originalError = originalError;
  }
}

export interface ExportBudgetPdfOptions {
  containerElement: HTMLElement;
  docTitle: string;
  paperSize: 'A3' | 'A4';
  forceSafeMode?: boolean;
  onProgress?: (statusText: string) => void;
}

/**
 * PDF 전용 HEX / RGB 색상 상수
 */
export const PDF_COLORS = {
  page: '#ffffff',
  text: '#0f172a',
  mutedText: '#475569',
  border: '#94a3b8',
  borderLight: '#cbd5e1',
  headerBackground: '#f1f5f9',
  subHeaderBackground: '#e2e8f0',
  summaryBackground: '#e0e7ff',
  totalBackground: '#c7d2fe',
  zebraBackground: '#f8fafc',
  increase: '#dc2626',
  decrease: '#2563eb',
  success: '#047857',
} as const;

/**
 * 캡처 대상 DOM의 oklch/oklab/color-mix 등 미지원 색상 잔존 여부 검사
 */
export function findUnsupportedPdfColors(root: HTMLElement) {
  const elements = [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))];
  const properties = [
    'color',
    'backgroundColor',
    'borderTopColor',
    'borderRightColor',
    'borderBottomColor',
    'borderLeftColor',
    'outlineColor',
    'textDecorationColor',
    'fill',
    'stroke',
  ] as const;

  const problems: Array<{
    tagName: string;
    className: string;
    property: string;
    value: string;
  }> = [];

  elements.forEach((element) => {
    try {
      const style = getComputedStyle(element);
      properties.forEach((property) => {
        const value = String(style[property] ?? '');
        if (/oklch|oklab|color-mix|lab\(|lch\(/i.test(value)) {
          problems.push({
            tagName: element.tagName,
            className: String(element.className ?? ''),
            property,
            value,
          });
        }
      });
    } catch (_) {
      // ignore
    }
  });

  return problems;
}

/**
 * 폰트 및 이미지 완료 대기 헬퍼
 */
async function waitForFontsAndImages(container: HTMLElement, isSafeMode: boolean): Promise<void> {
  // 1. 폰트 로드 대기
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  // 2. 이미지 로드 대기
  const images = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    images.map((img) => {
      if (img.complete && img.naturalWidth > 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        let isFinished = false;
        const finish = () => {
          if (!isFinished) {
            isFinished = true;
            resolve();
          }
        };

        img.addEventListener('load', finish, { once: true });
        img.addEventListener('error', () => {
          if (isSafeMode) {
            img.style.display = 'none';
          }
          finish();
        }, { once: true });

        window.setTimeout(finish, 8000);
      });
    })
  );
}

/**
 * html2canvas-pro 모듈 안전성 확인
 */
function getHtml2CanvasProFn(): typeof html2canvasPro {
  const fn = (html2canvasPro as any)?.default || html2canvasPro;
  if (typeof fn !== 'function') {
    throw new BudgetPdfGenerationError(
      'capture-canvas',
      'html2canvas-pro 화면 캡처 모듈을 불러오지 못했습니다.'
    );
  }
  return fn;
}

function getJsPdfConstructor(): typeof jsPDF {
  const ctor = (jsPDF as any)?.default || jsPDF;
  if (typeof ctor !== 'function') {
    throw new BudgetPdfGenerationError(
      'create-pdf',
      'jsPDF 생성자 모듈을 불러오지 못했습니다.'
    );
  }
  return ctor;
}

/**
 * html2canvas-pro 캡처 시 oklch 등 비표준 색상 및 필터 제거 스타일 주입
 */
function injectCaptureSafeStyles(clonedDoc: Document, isSafeMode: boolean) {
  const styleEl = clonedDoc.createElement('style');
  styleEl.setAttribute('id', 'budget-pdf-safe-style');
  styleEl.textContent = `
    .budget-pdf-capture-safe,
    .budget-pdf-capture-safe * {
      box-sizing: border-box !important;
      text-shadow: none !important;
      filter: none !important;
      backdrop-filter: none !important;
      box-shadow: none !important;
      mix-blend-mode: normal !important;
      font-family: 'Malgun Gothic', '맑은 고딕', 'Apple SD Gothic Neo', sans-serif !important;
    }
    .budget-pdf-capture-safe {
      background-color: #ffffff !important;
      color: #0f172a !important;
    }
    .budget-pdf-capture-safe table {
      border-collapse: collapse !important;
      background-color: #ffffff !important;
      border-color: #94a3b8 !important;
      width: 100% !important;
    }
    .budget-pdf-capture-safe th {
      border-color: #94a3b8 !important;
      background-color: #f1f5f9 !important;
      color: #0f172a !important;
    }
    .budget-pdf-capture-safe td {
      border-color: #cbd5e1 !important;
      color: #0f172a !important;
    }
    .budget-pdf-capture-safe tr:nth-child(even) td {
      background-color: #f8fafc !important;
    }
    ${
      isSafeMode
        ? `
      .budget-pdf-capture-safe img {
        display: none !important;
      }
    `
        : ''
    }
  `;
  clonedDoc.head.appendChild(styleEl);

  const pdfSources = clonedDoc.querySelectorAll('[data-budget-pdf-source="true"], .pdf-page-block');
  pdfSources.forEach((el) => {
    el.classList.add('budget-pdf-capture-safe');
  });
}

/**
 * 단일 PDF 생성 시도 내부 함수
 */
async function attemptPdfGeneration(
  { containerElement, docTitle, paperSize, onProgress }: ExportBudgetPdfOptions,
  isSafeMode: boolean
): Promise<void> {
  // Stage 1: prepare-source
  if (!containerElement) {
    throw new BudgetPdfGenerationError(
      'prepare-source',
      'PDF 생성 대상 컨테이너 DOM 요소를 찾을 수 없습니다.'
    );
  }

  // oklch 잔존 검사
  const colorProblems = findUnsupportedPdfColors(containerElement);
  if (colorProblems.length > 0) {
    console.warn('[BUDGET_PDF_UNSUPPORTED_COLORS]', {
      count: colorProblems.length,
      firstProblem: colorProblems[0],
      problems: colorProblems,
    });
  } else {
    console.log('[BUDGET_PDF_COLOR_CHECK_PASSED]', 'oklch 잔존검사 0건');
  }

  // Stage 2 & 3: wait-fonts / wait-images
  try {
    onProgress?.('폰트 및 이미지 로딩 확인 중...');
    await waitForFontsAndImages(containerElement, isSafeMode);
  } catch (err) {
    throw new BudgetPdfGenerationError(
      'wait-images',
      '문서 폰트 또는 이미지 로딩 중 오류가 발생했습니다.',
      err
    );
  }

  // 대상 블록 분할 확인 (.pdf-page-block)
  const pageBlocks = Array.from(
    containerElement.querySelectorAll<HTMLElement>('.pdf-page-block')
  );
  const blocksToProcess = pageBlocks.length > 0 ? pageBlocks : [containerElement];

  // Stage 4: create-pdf (jsPDF 초기화)
  const JsPdfConstructor = getJsPdfConstructor();
  const orientation = 'landscape';
  const unit = 'mm';
  const format = paperSize.toLowerCase() as 'a3' | 'a4';

  let pdf: jsPDF;
  try {
    pdf = new JsPdfConstructor({
      orientation,
      unit,
      format,
      compress: true,
      putOnlyUsedFonts: true,
    });
  } catch (err) {
    throw new BudgetPdfGenerationError(
      'create-pdf',
      `${paperSize} 가로 PDF 문서를 생성하지 못했습니다.`,
      err
    );
  }

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();

  const expectedWidth = paperSize === 'A3' ? 420 : 297;
  const expectedHeight = paperSize === 'A3' ? 297 : 210;

  const isDimensionValid =
    Math.abs(pageWidth - expectedWidth) < 3 && Math.abs(pageHeight - expectedHeight) < 3;

  if (!isDimensionValid) {
    throw new BudgetPdfGenerationError(
      'create-pdf',
      `${paperSize} 가로 규격(기대: ${expectedWidth}x${expectedHeight}mm)이 아닙니다. (현재: ${pageWidth.toFixed(
        1
      )}x${pageHeight.toFixed(1)}mm)`
    );
  }

  const margin = 8; // 상하좌우 8mm 여백
  const availableWidth = pageWidth - margin * 2;
  const availableHeight = pageHeight - margin * 2;

  const html2canvasProFn = getHtml2CanvasProFn();

  console.log('[BUDGET_PDF_CAPTURE_ENGINE]', {
    engine: 'html2canvas-pro',
    documentType: docTitle,
    paperSize,
    orientation,
    isSafeMode,
  });

  // 캡처 스케일 계산 (기본 1.5, 안전모드 1.25)
  const baseScale = isSafeMode
    ? 1.25
    : Math.min(2, Math.max(1.25, window.devicePixelRatio || 1.5));

  for (let i = 0; i < blocksToProcess.length; i++) {
    const block = blocksToProcess[i];
    onProgress?.(`표 렌더링 중... (${i + 1}/${blocksToProcess.length} 페이지)`);

    let canvas: HTMLCanvasElement;
    try {
      canvas = await html2canvasProFn(block, {
        scale: baseScale,
        backgroundColor: '#ffffff',
        useCORS: true,
        allowTaint: false,
        logging: typeof process !== 'undefined' && process.env.NODE_ENV !== 'production',
        imageTimeout: 10000,
        removeContainer: true,
        windowWidth: block.scrollWidth || (paperSize === 'A3' ? 1600 : 1200),
        onclone: (clonedDoc: Document) => {
          injectCaptureSafeStyles(clonedDoc, isSafeMode);
        },
      });
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      throw new BudgetPdfGenerationError(
        'capture-canvas',
        `화면 캡처(html2canvas-pro)에 실패했습니다. (${errMsg})`,
        err
      );
    }

    if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
      throw new BudgetPdfGenerationError(
        'capture-canvas',
        'PDF 화면 캡처 결과 Canvas 크기가 올바르지 않습니다.'
      );
    }

    // 픽셀 수 검사
    const pixelCount = canvas.width * canvas.height;
    if (pixelCount > 40_000_000) {
      console.warn('[BUDGET_PDF] Canvas pixel count exceeds 40M, retrying with scale 1.0', {
        width: canvas.width,
        height: canvas.height,
        pixelCount,
      });

      try {
        canvas = await html2canvasProFn(block, {
          scale: 1.0,
          backgroundColor: '#ffffff',
          useCORS: true,
          allowTaint: false,
          logging: false,
          imageTimeout: 10000,
          onclone: (clonedDoc: Document) => {
            injectCaptureSafeStyles(clonedDoc, true);
          },
        });
      } catch (err: any) {
        throw new BudgetPdfGenerationError(
          'capture-canvas',
          '고해상도 Canvas 캡처 메모리 경계 초과로 축소 캡처에 실패했습니다.',
          err
        );
      }
    }

    // Stage 5: canvas-to-image
    let imageData: string;
    try {
      imageData = canvas.toDataURL('image/jpeg', 0.92);
    } catch (err) {
      throw new BudgetPdfGenerationError(
        'canvas-to-image',
        'Canvas 데이터를 PDF 이미지(JPEG)로 변환하는 데 실패했습니다.',
        err
      );
    }

    if (!imageData || !imageData.startsWith('data:image/')) {
      throw new BudgetPdfGenerationError(
        'canvas-to-image',
        '생성된 PDF 이미지 데이터 포맷이 올바르지 않습니다.'
      );
    }

    // Stage 6: add-image (비율 보존하여 PDF 페이지 배치)
    const canvasRatio = canvas.width / canvas.height;
    let imageWidth = availableWidth;
    let imageHeight = imageWidth / canvasRatio;

    if (imageHeight > availableHeight) {
      imageHeight = availableHeight;
      imageWidth = imageHeight * canvasRatio;
    }

    const offsetX = margin + (availableWidth - imageWidth) / 2;
    const offsetY = margin + (availableHeight - imageHeight) / 2;

    if (i > 0) {
      pdf.addPage(format, orientation);
    }

    try {
      pdf.addImage(
        imageData,
        'JPEG',
        offsetX,
        offsetY,
        imageWidth,
        imageHeight,
        undefined,
        'FAST'
      );
    } catch (err) {
      throw new BudgetPdfGenerationError(
        'add-image',
        '예산표 이미지를 PDF 페이지에 배치하는 도중 오류가 발생했습니다.',
        err
      );
    }

    canvas.width = 1;
    canvas.height = 1;
  }

  // Stage 7: save-file
  onProgress?.('파일 저장 중...');
  try {
    const fileName = `${docTitle}_${paperSize}가로.pdf`;
    pdf.save(fileName);
  } catch (err) {
    throw new BudgetPdfGenerationError(
      'save-file',
      'PDF 파일 생성 후 다운로드 저장에 실패했습니다.',
      err
    );
  }
}

/**
 * 예산 문서를 A3/A4 Landscape PDF로 변환하여 다운로드합니다.
 * (1차 일반 생성 실패 시 자동 2차 Safe Mode 재시도 지원)
 */
export async function generateBudgetPdf(options: ExportBudgetPdfOptions): Promise<void> {
  const isForceSafe = options.forceSafeMode === true;

  try {
    await attemptPdfGeneration(options, isForceSafe);
  } catch (firstErr: any) {
    if (isForceSafe) {
      console.error('[BUDGET_PDF_GENERATION_FAILED_IN_SAFE_MODE]', {
        stage: firstErr?.stage || 'unknown',
        errorName: firstErr?.name || 'Error',
        errorMessage: firstErr?.message || String(firstErr),
        paperSize: options.paperSize,
      });
      throw firstErr;
    }

    console.warn('[BUDGET_PDF_AUTO_RETRY_SAFE_MODE]', {
      reason: firstErr?.message || String(firstErr),
      stage: firstErr?.stage,
    });

    options.onProgress?.('안전모드(Safe Mode)로 PDF 재생성 중...');

    try {
      await attemptPdfGeneration(options, true);
    } catch (safeErr: any) {
      console.error('[BUDGET_PDF_GENERATION_FAILED]', {
        stage: safeErr?.stage || firstErr?.stage || 'unknown',
        errorName: safeErr?.name || firstErr?.name || 'Error',
        errorMessage: safeErr?.message || firstErr?.message || String(safeErr),
        stack: safeErr?.stack,
        paperSize: options.paperSize,
        orientation: 'landscape',
        sourceWidth: options.containerElement?.offsetWidth,
        sourceHeight: options.containerElement?.offsetHeight,
      });

      if (safeErr instanceof BudgetPdfGenerationError) {
        throw safeErr;
      } else {
        throw new BudgetPdfGenerationError(
          firstErr?.stage || 'capture-canvas',
          safeErr?.message || firstErr?.message || 'PDF 생성 도중 오류가 발생했습니다.',
          safeErr
        );
      }
    }
  }
}

