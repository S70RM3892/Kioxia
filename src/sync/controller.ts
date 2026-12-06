/**
 * 同期の起動と状態の通知。supabase-js は読み込まない（サインイン済みのときだけ遅延読み込み）。
 * 学習は同期を待たない: 同期はすべて裏で走り、失敗しても手元のデータはそのまま使える。
 */
import { AUTH_STORAGE_KEY } from './config';

export type SyncPhase = 'idle' | 'syncing' | 'error';

export interface SyncStatus {
  phase: SyncPhase;
  lastSyncedAt: number | null;
  error: string | null;
  /** サインイン中の名前 */
  account: string | null;
}

let status: SyncStatus = { phase: 'idle', lastSyncedAt: null, error: null, account: null };
const listeners = new Set<(s: SyncStatus) => void>();
const appliedListeners = new Set<() => void>();

function set(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const l of listeners) l(status);
}

export function getSyncStatus(): SyncStatus {
  return status;
}

export function subscribeSync(fn: (s: SyncStatus) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 同期で手元のデータが変わったとき（設定の読み直しなど） */
export function onSyncApplied(fn: () => void): () => void {
  appliedListeners.add(fn);
  return () => appliedListeners.delete(fn);
}

/** サインイン済みのセッションが保存されているか（supabase-js を読まずに判定） */
export function hasStoredSession(): boolean {
  try {
    return !!localStorage.getItem(AUTH_STORAGE_KEY);
  } catch {
    return false;
  }
}

/** 同期を要求する。サインインしていなければ何もしない。失敗は状態に記録するだけで投げない */
export async function requestSync(_reason: string): Promise<void> {
  if (!hasStoredSession()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    set({ phase: 'error', error: 'オフラインのため同期を保留しています（オンラインに戻ると自動で同期します）' });
    return;
  }
  set({ phase: 'syncing' });
  try {
    const mod = await import('./supabase');
    const user = await mod.currentUser();
    set({ account: mod.displayName(user) });
    const res = await mod.runSync();
    set({ phase: 'idle', error: null, lastSyncedAt: res?.at ?? status.lastSyncedAt });
    if (res && res.applied > 0) for (const l of appliedListeners) l();
  } catch (e) {
    set({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

let installed = false;

/** アプリ起動時に 1 回呼ぶ: 起動時の同期と、オンライン復帰時の同期 */
export function installSyncTriggers(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('online', () => void requestSync('online'));
  void (async () => {
    const { lastSyncedAt } = await import('./engine');
    set({ lastSyncedAt: await lastSyncedAt() });
    await requestSync('start');
  })();
}

export function setSyncAccount(name: string | null): void {
  set({ account: name, error: null, phase: 'idle', ...(name ? {} : { lastSyncedAt: null }) });
}
