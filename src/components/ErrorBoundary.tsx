/**
 * @file ErrorBoundary.tsx
 * @description 애플리케이션 하위 트리에서 발생하는 모든 예기치 못한 렌더링 오류를 포착하여,
 *             흰색 빈 화면(White Screen of Death) 대신 유려한 디자인의 에러 복구 페이지를 표시합니다.
 */

import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';
import { logFunctionCall, logEvent } from '../utils/logger';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * 리액트 표준 컴포넌트 에러 바운더리 클래스입니다.
 * 
 * @class ErrorBoundary
 * @extends {Component<Props, State>}
 */
export default class ErrorBoundary extends React.Component<Props, State> {
  public props!: Props;
  public state: State = {
    hasError: false,
    error: null
  };

  /**
   * 하위 컴포넌트 트리에서 예외가 던져졌을 때 에러 상태로 상태 변환을 단행합니다.
   * @static
   * @param {Error} error - 발생된 자바스크립트 런타임 에러
   * @returns {State} 새 에러 상태
   */
  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  /**
   * 에러 포착 로그를 로거에 기입합니다.
   * @param {Error} error - 던져진 에러
   * @param {ErrorInfo} errorInfo - 리액트 컴포넌트 트리 에러 메타 정보
   */
  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("ErrorBoundary caught an unhandled rendering crash:", error, errorInfo);
    logEvent('RENDER_CRASH', `Error: ${error.message}. Stack: ${errorInfo.componentStack}`);
  }

  /**
   * 새로고침 버튼 핸들러
   */
  private handleRetry = () => {
    logFunctionCall('ErrorBoundary.handleRetry');
    window.location.reload();
  };

  /**
   * 로컬 스토리지 초기화 후 리셋 핸들러
   */
  private handleResetSession = () => {
    logFunctionCall('ErrorBoundary.handleResetSession');
    localStorage.clear();
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6 text-white" id="error-boundary-fallback">
          <div className="absolute top-[-10%] left-[-10%] w-[50%] h-[50%] rounded-full bg-rose-500/10 blur-[120px] pointer-events-none" />
          
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-8 shadow-2xl text-center space-y-6 animate-scale-in">
            {/* 경고 아이콘 */}
            <div className="mx-auto w-16 h-16 bg-rose-500/10 border border-rose-500/30 rounded-2xl flex items-center justify-center text-rose-500">
              <AlertTriangle className="w-8 h-8 animate-bounce" />
            </div>

            <div className="space-y-2">
              <h1 className="text-xl font-black tracking-tight text-white">화면을 불러오지 못했습니다</h1>
              <p className="text-xs text-slate-400 font-medium leading-relaxed">
                렌더링 또는 인증 정보를 분석하는 도중 동기화 오류가 발생했습니다.<br />
                아래 버튼을 눌러 상태를 복구하거나 다시 로그인해 주십시오.
              </p>
            </div>

            {/* 에러 디버그 메세지 (개발 및 관리자 확인용) */}
            {this.state.error && (
              <div className="p-3.5 bg-rose-500/5 border border-rose-500/10 rounded-xl text-left font-mono text-[10.5px] text-rose-300 max-h-32 overflow-y-auto whitespace-pre-wrap select-all">
                <strong>Error:</strong> {this.state.error.message}
              </div>
            )}

            {/* 조치 액션 버튼 라인 */}
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={this.handleRetry}
                className="py-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition-all shadow-md flex items-center justify-center gap-1.5 cursor-pointer h-11"
              >
                <RotateCcw className="w-4 h-4" />
                새로고침 시도
              </button>
              <button
                type="button"
                onClick={this.handleResetSession}
                className="py-3 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 hover:border-slate-600 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer h-11"
              >
                <Home className="w-4 h-4" />
                초기화 후 홈으로
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
