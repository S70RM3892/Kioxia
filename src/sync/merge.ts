/**
 * 同期の競合規則（純粋関数）。サーバー側のトリガー（supabase/migrations）と同じ規則を端末側でも使う。
 *
 * - words / senses / settings / stars: updatedAt が新しい方（Last-Write-Wins）
 * - cards: 削除状態が異なれば updatedAt が新しい方（削除・復活は明示的な編集）。
 *          同じなら lastReview が新しい方（どちらの端末でも復習していれば、後で復習した方の状態）。
 *          lastReview も同じなら updatedAt が新しい方。
 *          → 古い端末が後から同期しても、カードの状態は後戻りしない。
 * - reviewLogs / testRuns: 追記専用。同じ id は既にある方を残す（消えない・重複しない）。
 */
import type { SyncTable } from '../db/db';
import type { Card, SyncFields } from '../db/types';

export const APPEND_ONLY: ReadonlySet<SyncTable> = new Set<SyncTable>(['reviewLogs', 'testRuns']);

export function cardIsNewer(a: Pick<Card, 'deleted' | 'updatedAt' | 'lastReview'>, b: Pick<Card, 'deleted' | 'updatedAt' | 'lastReview'>): boolean {
  if (a.deleted !== b.deleted) return a.updatedAt > b.updatedAt;
  const ra = a.lastReview ?? 0;
  const rb = b.lastReview ?? 0;
  if (ra !== rb) return ra > rb;
  return a.updatedAt > b.updatedAt;
}

/** 受け取った行 incoming で、手元の行 current を置き換えるべきか */
export function shouldReplace<T extends SyncFields>(table: SyncTable, current: T | undefined, incoming: T): boolean {
  if (!current) return true;
  if (APPEND_ONLY.has(table)) return false;
  if (table === 'cards') return cardIsNewer(incoming as unknown as Card, current as unknown as Card);
  return incoming.updatedAt > current.updatedAt;
}

/** 2 つの行集合のマージ（テスト・検証用）。結果は id → 勝った行 */
export function mergeRows<T extends SyncFields>(table: SyncTable, a: T[], b: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of [...a, ...b]) {
    if (shouldReplace(table, out.get(r.id), r)) out.set(r.id, r);
  }
  return out;
}
