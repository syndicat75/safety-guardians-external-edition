/**
 * @file api/executive-summary.ts
 * @description Vercel Serverless Function for generating real-time executive C-Level safety briefing report using the configured AI gateway (AI_API_BASE_URL / AI_API_KEY).
 */

import { authorizeAI, generateAITF, AiError, failAI, aiConfigured } from '../server/bizrouter.js';

/**
 * 안전한 요청 본문 파싱 헬퍼
 */
function parseRequestBody(req: any): any {
  if (!req?.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  if (typeof req.body === 'object') {
    return req.body;
  }
  return {};
}

export default async function handler(req: any, res: any): Promise<void> {
  const requestedAt = new Date().toISOString();
  const hasApiKey = aiConfigured();
  const body = parseRequestBody(req);
  const payloadSize = body ? JSON.stringify(body).length : 0;

  console.log('[EXECUTIVE_SUMMARY_API_REQUEST]', {
    method: req.method,
    hasApiKey,
    payloadSize,
    requestedAt,
  });

  // CORS 헤더 설정
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. HTTP 메서드 검증 (POST 전용)
  if (req.method !== 'POST') {
    return res.status(405).json({
      ok: false,
      code: 'METHOD_NOT_ALLOWED',
      message: 'POST 요청만 허용됩니다.',
    });
  }

  try { await authorizeAI(req, true); } catch (error) { failAI(res, error); return; }

  // 3. 요청 바디 데이터 검증
  if (!body || typeof body !== 'object' || !body.stats) {
    console.error('[EXECUTIVE_SUMMARY_API_ERROR] Invalid request payload or missing stats.');
    return res.status(400).json({
      ok: false,
      code: 'INVALID_REQUEST_BODY',
      message: '요약에 필요한 집계 통계 데이터가 누락되었거나 요청 형식이 올바르지 않습니다.',
    });
  }

  if (payloadSize > 200000) { failAI(res, new AiError(400, 'INVALID_REQUEST_BODY', '요약 데이터가 너무 큽니다.')); return; }
  const { stats, filterInfo } = body;

  // 4. AI 프롬프트 구성 (회사명은 관리자 설정값을 클라이언트가 전달, 길이 제한)
  const companyName = String(body?.companyName || filterInfo?.companyName || '').replace(/[\r\n`$]/g, ' ').trim().slice(0, 60) || '당사';
  const promptText = `
${companyName} 안전보건 경영진 핵심 대시보드의 점검 및 개선조치 집계 데이터입니다.
경영진(CEO 및 C-Level)이 즉각적으로 위험 상황을 파악하고 예산 배정 및 설비 투자 우선순위를 결정할 수 있도록, 4~5개의 명확한 문단으로 구성된 격조 높고 전문적인 한국어 보고서를 작성해 주십시오.

[필터 범위 정보]
- 기간: ${filterInfo?.quarter || '전체 분기'}
- 권역: ${filterInfo?.region || '전체 권역'}
- 업종: ${filterInfo?.industry || '전체 업종'}

[집계 데이터 개요]
1. 전체 점검대상 사업장 완료율: ${stats.completionRate ?? 0}% (완료 ${stats.completedSitesCount ?? 0}개소 / 대상 ${stats.totalSitesCount ?? 0}개소)
2. 미조치(Open) 개선조치 건수: ${stats.openActionsCount ?? 0}건
3. 기한초과(Overdue) 건수: ${stats.overdueCount ?? 0}건 (7일이하 지연: ${stats.delayWithin7 ?? 0}건, 8~30일: ${stats.delay8To30 ?? 0}건, 31일이상 장기지연: ${stats.delay31Plus ?? 0}건)
4. 고위험(High-Risk) 지적사항: 전체 ${stats.totalHighRisk ?? 0}건 중 미조치 상태 ${stats.openHighRisk ?? 0}건
5. 개선조치 평균 소요일수: ${stats.averageActionDays ?? 0}일
6. 반복 지적 미흡률: ${stats.repeatRate ?? 0}% (전체 미흡 건수 중 동일 문항 연속 미흡 건수 비율)
7. 위험지수(Risk Index) 상위 취약 공장 목록:
${JSON.stringify(stats.topRiskSites || [])}
8. 취약 설비 및 위험 분야 (빈도 높은 순):
${JSON.stringify(stats.vulnerableEquipments || [])}
9. 재해사고 연관성 분석:
- 사고 발생 공장 평균 점검 점수: ${stats.avgAccidentSiteScore ?? '기록 없음'}점
- 무사고 공장 평균 점검 점수: ${stats.avgSafeSiteScore ?? '기록 없음'}점
- 분석 요약: ${stats.accidentCorrelationSummary || '데이터 부족'}

작성 요구사항:
- **어투**: 절대 가볍지 않고 단호하며 비즈니스적인 전문 보고서 서술체(~음, ~함, ~임 또는 정중한 평서체)를 사용하십시오. 이모지는 완전히 배제하십시오.
- **포커스**: 단순 현황 나열을 금지하고, '어느 공장이 현재 가장 위험하며 우선 조치해야 하는가?', '어느 핵심설비(예: 믹서, 집진기, 사일로 등)의 미흡이 집중적으로 발견되고 있는가?', '기한 초과된 지연건이 장기 지연으로 이어지는 고리는 어떻게 끊을 것인가?'에 초점을 맞추어 구체적인 타깃 투자 방안 및 인사이트를 제언하십시오.
- **구조**:
  1. [종합 안전보건 경영 총평] (전반적인 안전 위험 수준 판독 및 분기 흐름 요약)
  2. [최우선 위험 관리 및 우선 통제 공장] (위험지수 상위 공장들에 대한 즉각적 개입 지시)
  3. [설비 취약성 및 핵심 투자 제언] (집진기, 믹서, 컨베이어 등 집중 결함 장비에 대한 예산 배정 필요성)
  4. [조치 지연 원인 분석 및 이행 제고 방안] (기한초과 건수, 소요일 지연 극복을 위한 관리책임 공조 요구)
`;

  try {
    const result = await generateAITF({ prompt: promptText, system: 'You are an elite Senior Executive Safety Director. Write rigorous, strategic executive briefings based on dry hard statistics.' });
    return res.status(200).json({
      ok: true,
      summary: result.text,
      report: { executiveSummary: result.text, generatedAt: new Date().toISOString(), model: result.model },
    });
  } catch (error) { failAI(res, error); return; }
}
