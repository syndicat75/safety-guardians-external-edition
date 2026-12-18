/**
 * @file workplaceStatusHelper.ts
 * @description 사업장 현황 내 상주 근무 인원 현황(3. 상주 근무 인원 현황)의
 *              데이터 규격화, 안전 정수 파싱, 10개 표준 카테고리 정규화,
 *              합계 계산, 하위 호환 및 CSV 내보내기를 담당하는 전용 헬퍼 모듈입니다.
 */

import { WorkerStatus, WorkplaceStatus } from '../types';

/**
 * 임의의 값을 0 이상의 안전한 정수로 파싱합니다.
 * null, undefined, 빈 문자열, 음수, NaN, 소수점은 모두 0 이상 정수로 안전 정제합니다.
 * 
 * @param {unknown} value 검증 대상 값
 * @returns {number} 0 이상의 정수
 */
export function safeCount(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9]/g, '');
    if (!cleaned) return 0;
    const parsed = parseInt(cleaned, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return 0;
}

/**
 * 3. 상주 근무 인원 현황 표준 10개 카테고리 및 매핑 메타 데이터 정의
 */
export const STANDARD_WORKER_CATEGORIES = [
  { 
    category: '상시근로자', 
    keyComp: 'regularWorkerCompanyName', 
    keyCount: 'regularWorkerCount', 
    aliases: ['상시근로자', '상시 근로자', '본사 직원', '본사 직원 수'] 
  },
  { 
    category: 'MT운송사업자', 
    keyComp: 'mtTransportCompanyName', 
    keyCount: 'mtTransportWorkerCount', 
    aliases: ['MT운송사업자', 'MT 운송사업자', 'MT운송', 'MT운송사업자 수'] 
  },
  { 
    category: 'W/L', 
    keyComp: 'wheelLoaderCompanyName', 
    keyCount: 'wheelLoaderWorkerCount', 
    aliases: ['W/L', 'WL', '휠로더'] 
  },
  { 
    category: '굴삭기', 
    keyComp: 'excavatorCompanyName', 
    keyCount: 'excavatorWorkerCount', 
    aliases: ['굴삭기', '포크레인', '굴착기'] 
  },
  { 
    category: '덤프', 
    keyComp: 'dumpTruckCompanyName', 
    keyCount: 'dumpTruckWorkerCount', 
    aliases: ['덤프', '덤프트럭'] 
  },
  { 
    category: '천공기', 
    keyComp: 'drillingMachineCompanyName', 
    keyCount: 'drillingMachineWorkerCount', 
    aliases: ['천공기'] 
  },
  { 
    category: '경비/미화', 
    keyComp: 'securityCleaningCompanyName', 
    keyCount: 'securityCleaningWorkerCount', 
    legacyKeyComp: 'maintenanceCleaningCompanyName',
    legacyKeyCount: 'maintenanceCleaningWorkerCount',
    aliases: [
      '경비/미화', '경비·미화', '경비미화', '경비/미화 소속업체명', '경비/미화 인원수', '경비·미화 소속업체명', '경비·미화 인원수',
      '정비/미화', '정비·미화', '정비미화', '정비/미화 소속업체명', '정비/미화 인원수', '정비·미화 소속업체명', '정비·미화 인원수',
      'security_cleaning', 'maintenance_cleaning', '경비/미화 등', '정비/미화 등'
    ] 
  },
  { 
    category: '급식소', 
    keyComp: 'cafeteriaCompanyName', 
    keyCount: 'cafeteriaWorkerCount', 
    aliases: ['급식소', '식당'] 
  },
  { 
    category: '물차', 
    keyComp: 'waterTruckCompanyName', 
    keyCount: 'waterTruckWorkerCount', 
    aliases: ['물차', '살수차'] 
  },
  { 
    category: '기타', 
    keyComp: 'otherCompanyName', 
    keyCount: 'otherWorkerCount', 
    aliases: ['기타', '기타 근로자'] 
  },
] as const;

/**
 * 기존 및 신규 WorkplaceStatus 데이터를 10개 표준 순서 카테고리 배열로 보정/복원합니다.
 * 누락된 카테고리는 기본값(빈 문자열 / '0')으로 안전하게 보완하며 기존 데이터는 100% 보존합니다.
 * 
 * @param {WorkerStatus[]} [rawWorkers] 기존 workers 배열
 * @param {Partial<WorkplaceStatus>} [statusObj] 최상위 WorkplaceStatus 객체
 * @returns {WorkerStatus[]} 10개 정규화 카테고리 배열
 */
export function normalizeWorkplaceWorkers(
  rawWorkers?: WorkerStatus[],
  statusObj?: Partial<WorkplaceStatus>
): WorkerStatus[] {
  const inputWorkers = Array.isArray(rawWorkers) ? rawWorkers : [];

  return STANDARD_WORKER_CATEGORIES.map((def) => {
    // 1. 기존 rawWorkers 배열에서 동일 카테고리 또는 별칭 매칭 탐색
    const matched = inputWorkers.find((w) =>
      def.aliases.some((alias) => w?.category?.trim() === alias)
    );

    let companyName = matched?.companyName ?? '';
    let count = matched?.count ?? '';

    // 2. 단독 최상위 필드가 존재하고 matched에 데이터가 비어있는 경우 보완 (신규 필드 우선, 레거시 필드 보완)
    if ((!companyName || companyName.trim() === '') && statusObj) {
      const topComp = (statusObj as any)[def.keyComp] ?? ((def as any).legacyKeyComp ? (statusObj as any)[(def as any).legacyKeyComp] : undefined);
      if (typeof topComp === 'string' && topComp.trim() !== '') {
        companyName = topComp;
      }
    }

    if ((count === '' || count === undefined || count === null) && statusObj) {
      const topCount = (statusObj as any)[def.keyCount] ?? ((def as any).legacyKeyCount ? (statusObj as any)[(def as any).legacyKeyCount] : undefined);
      if (typeof topCount === 'number' && Number.isFinite(topCount)) {
        count = String(topCount);
      }
    }

    return {
      category: def.category,
      companyName: typeof companyName === 'string' ? companyName.trim() : '',
      count: count !== undefined && count !== null ? String(count) : '',
    };
  });
}

/**
 * 상주 근무 인원 10개 항목의 인원수 합계를 파싱하여 계산합니다.
 * 
 * @param {WorkerStatus[]} workers 인원현황 배열
 * @returns {number} 총 상주 인원 합계
 */
export function calculateTotalResidentWorkers(workers: WorkerStatus[]): number {
  if (!Array.isArray(workers)) return 0;
  return workers.reduce((sum, w) => sum + safeCount(w?.count), 0);
}

/**
 * WorkplaceStatus 객체의 workers 배열과 단독 최상위 필드들(excavatorCompanyName, securityCleaningCompanyName 등) 및
 * totalResidentWorkerCount를 정교하게 동기화한 완결 객체를 생성합니다.
 * 
 * @param {WorkplaceStatus} status 원본 WorkplaceStatus 객체
 * @returns {WorkplaceStatus} 최신 동기화 완료 객체
 */
export function syncWorkplaceStatusFields(status: WorkplaceStatus): WorkplaceStatus {
  const normalizedWorkers = normalizeWorkplaceWorkers(status.workers, status);
  const totalResidentWorkerCount = calculateTotalResidentWorkers(normalizedWorkers);

  const updated: WorkplaceStatus = {
    ...status,
    workers: normalizedWorkers,
    totalResidentWorkerCount,
  };

  // 10개 표준 카테고리의 단독 최상위 필드 동시 미러링 (신규 표준 필드 및 하위 호환 레거시 필드 동시 보존)
  STANDARD_WORKER_CATEGORIES.forEach((def) => {
    const item = normalizedWorkers.find((w) => w.category === def.category);
    const comp = item?.companyName || '';
    const cnt = safeCount(item?.count);
    (updated as any)[def.keyComp] = comp;
    (updated as any)[def.keyCount] = cnt;

    if ((def as any).legacyKeyComp) {
      (updated as any)[(def as any).legacyKeyComp] = comp;
      (updated as any)[(def as any).legacyKeyCount] = cnt;
    }
  });

  return updated;
}

/**
 * 굴삭기, 덤프, 천공기 등 협력업체 인원수 입력 시 업체명 누락 여부를 정밀 검증합니다.
 * 
 * @param {WorkerStatus[]} workers 검증 대상 인원현황 배열
 * @returns {{ isValid: boolean; warningMessage?: string }} 검증 결과
 */
export function validateWorkerInputs(workers: WorkerStatus[]): { isValid: boolean; warningMessage?: string } {
  const targetCategories = ['굴삭기', '덤프', '천공기'];
  for (const cat of targetCategories) {
    const item = workers.find((w) => w.category === cat);
    if (item && safeCount(item.count) > 0 && (!item.companyName || item.companyName.trim() === '')) {
      return {
        isValid: false,
        warningMessage: `${cat} 인원수가 입력되어 있으나 소속업체명이 입력되지 않았습니다.`,
      };
    }
  }
  return { isValid: true };
}

/**
 * 사업장 현황(상주 근무 인원 현황 포함)을 CSV 표준 규격 텍스트로 생성/추출합니다.
 * 
 * @param {Record<string, WorkplaceStatus> | WorkplaceStatus[] | WorkplaceStatus} data 사업장 데이터
 * @returns {string} UTF-8 BOM 포함 CSV 문자열
 */
export function exportWorkplaceStatusesToCSV(
  data: Record<string, WorkplaceStatus> | WorkplaceStatus[] | WorkplaceStatus
): string {
  let list: WorkplaceStatus[] = [];
  if (Array.isArray(data)) {
    list = data;
  } else if (data && typeof data === 'object' && 'workers' in data) {
    list = [data as WorkplaceStatus];
  } else if (data && typeof data === 'object') {
    list = Object.values(data as Record<string, WorkplaceStatus>);
  }

  let csv = '\uFEFF'; // 한글 깨짐 방지 UTF-8 BOM
  const headers = [
    '사업장명',
    '상시근로자 소속업체명',
    '상시근로자 인원수',
    'MT운송사업자 소속업체명',
    'MT운송사업자 인원수',
    'W/L 소속업체명',
    'W/L 인원수',
    '굴삭기 소속업체명',
    '굴삭기 인원수',
    '덤프 소속업체명',
    '덤프 인원수',
    '천공기 소속업체명',
    '천공기 인원수',
    '경비/미화 소속업체명',
    '경비/미화 인원수',
    '급식소 소속업체명',
    '급식소 인원수',
    '물차 소속업체명',
    '물차 인원수',
    '기타 소속업체명',
    '기타 인원수',
    '총 상주 인력',
  ];
  csv += headers.join(',') + '\n';

  list.forEach((st) => {
    const normalized = normalizeWorkplaceWorkers(st.workers, st);
    const total = calculateTotalResidentWorkers(normalized);

    const row = [
      `"${st.siteName || st.siteId || '전체'}"`,
      ...STANDARD_WORKER_CATEGORIES.flatMap((def) => {
        const item = normalized.find((w) => w.category === def.category);
        const comp = item?.companyName || '';
        const cnt = safeCount(item?.count);
        return [`"${comp.replace(/"/g, '""')}"`, cnt];
      }),
      total,
    ];
    csv += row.join(',') + '\n';
  });

  return csv;
}

/**
 * CSV 텍스트 원본을 파싱하여 경비/미화 및 레거시(정비/미화) 항목을 안전하게 정규화한 WorkerStatus 배열로 변환합니다.
 * 
 * @param {string} csvText 입력받은 CSV 텍스트
 * @returns {WorkerStatus[]} 10개 카테고리 정규화된 상주인원 현황
 */
export function parseWorkplaceStatusCSV(csvText: string): WorkerStatus[] {
  if (!csvText || typeof csvText !== 'string') return normalizeWorkplaceWorkers([]);

  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const lines = cleanText.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length < 2) return normalizeWorkplaceWorkers([]);

  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  const values = lines[1].split(',').map(v => v.trim().replace(/^"|"$/g, ''));

  const rawWorkers: WorkerStatus[] = [];

  STANDARD_WORKER_CATEGORIES.forEach((def) => {
    let matchedComp = '';
    let matchedCount = '';

    // 헤더에서 카테고리 별칭 매칭
    headers.forEach((h, idx) => {
      if (def.aliases.some(alias => h.includes(alias))) {
        const val = values[idx] || '';
        if (h.includes('인원') || h.includes('수') || !isNaN(Number(val))) {
          matchedCount = val;
        } else {
          matchedComp = val;
        }
      }
    });

    if (matchedComp || matchedCount) {
      rawWorkers.push({
        category: def.category,
        companyName: matchedComp,
        count: matchedCount,
      });
    }
  });

  return normalizeWorkplaceWorkers(rawWorkers);
}
