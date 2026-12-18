/**
 * @file src/utils/postgresClient.ts
 * @description 외부 배포판(External Edition)에는 사내 PostgreSQL 연동이 포함되지 않습니다.
 *  모든 데이터는 도입 회사의 Firebase(Firestore)에 저장됩니다.
 *  기존 호출부와의 호환을 위해 같은 함수 이름을 유지하되, 네트워크 요청 없이 "연동 안 함" 결과를 돌려줍니다.
 */

import { UserAccount } from '../types';

export interface PgDbStatus {
  connected: boolean;
  host: string;
  port: number;
  database: string;
  schema: string;
  user: string;
  serverTime?: string;
  tableCount?: number;
  tables?: string[];
  userAccountCount?: number;
  error?: string;
  latencyMs?: number;
}

/** PostgreSQL 연동 상태: 외부 배포판에서는 항상 "사용 안 함" */
export async function checkPostgresStatus(): Promise<PgDbStatus> {
  return { connected: false, host: '', port: 0, database: '', schema: '', user: '', error: '외부 배포판은 PostgreSQL 연동을 사용하지 않습니다 (Firebase 전용).' };
}

export async function findUserAccountInPostgres(_criteria: { id?: string; email?: string; authUid?: string }): Promise<UserAccount | null> {
  return null;
}

export async function fetchAllUserAccountsFromPostgres(): Promise<UserAccount[]> {
  return [];
}

export async function linkGoogleUserInPostgres(_accountId: string, _authUid: string, _googleEmail?: string, _authEmail?: string): Promise<boolean> {
  return false;
}

export async function fetchTableFromPostgres<T = any>(_table: string, _params?: { workplaceId?: string; limit?: number; offset?: number }): Promise<T[]> {
  return [];
}

export async function saveRowToPostgres<T = any>(_table: string, _data: any): Promise<T | null> {
  return null;
}

export async function deleteRowFromPostgres(_table: string, _id: string): Promise<boolean> {
  return false;
}
