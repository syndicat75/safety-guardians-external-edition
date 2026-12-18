import type { CurrentUser } from '../types';

const KEY = 'safety_guardians_active_session';
// undefined means no in-memory override; null means explicitly signed out.
let memorySession: string | null | undefined;

function read(storage: 'localStorage' | 'sessionStorage'): string | null {
  try { return window[storage].getItem(KEY); } catch { return null; }
}
function remove(storage: 'localStorage' | 'sessionStorage'): void {
  try { window[storage].removeItem(KEY); } catch { /* storage unavailable */ }
}
function write(storage: 'localStorage' | 'sessionStorage', value: string): boolean {
  try { window[storage].setItem(KEY, value); return true; } catch { return false; }
}

/** Cache a verified app session; storage failure must not invalidate authentication. */
export function storeActiveSession(session: CurrentUser | null): 'local' | 'session' | 'memory' | 'cleared' {
  if (!session) {
    memorySession = null;
    remove('localStorage');
    remove('sessionStorage');
    return 'cleared';
  }
  const value = JSON.stringify(session);
  if (write('localStorage', value)) {
    remove('sessionStorage');
    memorySession = undefined;
    return 'local';
  }
  // Remove only the old session, never inspection drafts, caches or Firebase credentials.
  remove('localStorage');
  if (write('sessionStorage', value)) {
    memorySession = value;
    return 'session';
  }
  remove('sessionStorage');
  memorySession = value;
  return 'memory';
}

export function readActiveSession(): string | null {
  if (memorySession !== undefined) return memorySession;
  return read('sessionStorage') || read('localStorage');
}

/** Nonessential remote account cache writes must not turn a successful query into a failed query. */
export function cacheRemoteAccounts(accounts: unknown[]): void {
  try { localStorage.setItem('safety_guardians_user_accounts_cache', JSON.stringify(accounts)); }
  catch { console.warn('[ACCOUNT_CACHE_STORAGE_UNAVAILABLE] Remote account data retained in current request.'); }
}

export function isSessionStorageError(error: any): boolean {
  const message = String(error?.message || error || '').toLowerCase();
  return error?.name === 'QuotaExceededError' || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    message.includes('exceeded the quota') || (message.includes('storage') && message.includes('quota'));
}
