/**
 * @file logger.ts
 * @description 애플리케이션 내의 모든 주요 함수 호출 및 이벤트를 모니터링하기 위한 통합 로깅 유틸리티입니다.
 */

/**
 * 함수 호출 및 주요 비즈니스 로직 이벤트를 표준화된 형식으로 콘솔에 로깅합니다.
 * 
 * @param functionName 호출된 함수의 이름
 * @param params 함수에 전달된 파라미터 (보안상 민감하지 않은 정보만 포함)
 * @param meta 추가적인 메타데이터 정보
 */
export function logFunctionCall(functionName: string, params?: Record<string, any>, meta?: any): void {
  const timestamp = new Date().toISOString();
  console.log(
    `[${timestamp}] 🚀 [CALL] function: "${functionName}"`,
    params ? `| Params: ${JSON.stringify(params)}` : '',
    meta ? `| Meta: ${JSON.stringify(meta)}` : ''
  );
}

/**
 * 인스펙션 상태 변경 등의 비즈니스 로그를 남깁니다.
 * 
 * @param category 로그 분류
 * @param message 상세 메시지
 * @param data 추가 데이터
 */
export function logEvent(category: string, message: string, data?: any): void {
  const timestamp = new Date().toISOString();
  console.log(
    `[${timestamp}] 📌 [EVENT] [${category}] ${message}`,
    data ? `| Data: ${JSON.stringify(data)}` : ''
  );
}
