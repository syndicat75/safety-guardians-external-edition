/**
 * @file voiceInputManager.ts
 * @description 애플리케이션 전체에서 단 하나의 음성인식 인스턴스만 활성화되도록 제어하는 싱글톤 관리자 파일입니다.
 *              서로 다른 평가문항 간 마이크 충돌을 배제하고, 안전하게 상태를 전이 및 정리합니다.
 */

import { logFunctionCall, logEvent } from './logger';

/**
 * 음성인식 세션 인터페이스
 */
export interface VoiceSession {
  /** 세션 고유 식별자 (예: siteId_inspectionId_itemId_fieldName) */
  id: string;
  /** 음성인식을 안전하게 종료하고 확정하는 함수 */
  stop: () => void;
  /** 음성인식을 즉각 강제 취소하는 함수 */
  abort: () => void;
}

/**
 * @class VoiceInputManager
 * @description 동시 다발적인 마이크 가동을 방지하는 상호 배제(Mutual Exclusion) 음성인식 관리자 클래스입니다.
 */
class VoiceInputManager {
  private activeSession: VoiceSession | null = null;

  /**
   * @constructor
   */
  constructor() {
    // 싱글톤 초기화 로그
    logFunctionCall('VoiceInputManager.constructor', {});
  }

  /**
   * @function registerSession
   * @description 현재 활성화된 마이크 세션을 등록합니다. 이미 실행 중인 세션이 있다면 안전하게 종료시킵니다.
   * @param {VoiceSession} session - 새로 시작되는 음성인식 세션 객체
   */
  public registerSession(session: VoiceSession): void {
    logFunctionCall('VoiceInputManager.registerSession', { newSessionId: session.id });

    if (this.activeSession && this.activeSession.id !== session.id) {
      logEvent('VOICE_MUTEX_TRIGGERED', `Stopping previous active session: ${this.activeSession.id}`);
      try {
        // 기존 세션을 중지하여 확정 텍스트가 정상 반영되도록 함
        this.activeSession.stop();
      } catch (err) {
        console.error('[VoiceInputManager] Failed to stop existing session:', err);
      }
    }

    this.activeSession = session;
  }

  /**
   * @function unregisterSession
   * @description 특정 세션의 등록을 해제합니다.
   * @param {string} sessionId - 해제할 세션의 ID
   */
  public unregisterSession(sessionId: string): void {
    logFunctionCall('VoiceInputManager.unregisterSession', { sessionId });
    if (this.activeSession && this.activeSession.id === sessionId) {
      this.activeSession = null;
    }
  }

  /**
   * @function getActiveSessionId
   * @description 현재 가동 중인 마이크 세션의 ID를 반환합니다.
   * @returns {string | null} 활성 세션 ID 또는 null
   */
  public getActiveSessionId(): string | null {
    return this.activeSession ? this.activeSession.id : null;
  }

  /**
   * @function stopActiveSession
   * @description 현재 가동 중인 마이크 세션을 안전하게 정지합니다.
   */
  public stopActiveSession(): void {
    logFunctionCall('VoiceInputManager.stopActiveSession', {});
    if (this.activeSession) {
      try {
        this.activeSession.stop();
      } catch (err) {
        console.error('[VoiceInputManager] Failed to stop active session:', err);
      }
      this.activeSession = null;
    }
  }

  /**
   * @function abortActiveSession
   * @description 현재 가동 중인 마이크 세션을 즉시 강제 파괴(abort)합니다.
   */
  public abortActiveSession(): void {
    logFunctionCall('VoiceInputManager.abortActiveSession', {});
    if (this.activeSession) {
      try {
        this.activeSession.abort();
      } catch (err) {
        console.error('[VoiceInputManager] Failed to abort active session:', err);
      }
      this.activeSession = null;
    }
  }
}

// 애플리케이션 유일의 싱글톤 인스턴스 수출
export const voiceInputManager = new VoiceInputManager();
