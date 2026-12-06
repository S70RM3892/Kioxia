/**
 * 同期エンジン（通信部分は Transport として注入する。テストでは偽サーバーを使う）。
 *
 * 1 回の同期:
 *   1. push: 前回の push 以降に手元で変わった行のうち、送るべきもの（下記）をまとめて upsert する。
 *      サーバーのトリガーが競合規則を強制するので、古い行を送っても新しい状態は上書きされない。
 *   2. pull: サーバーが返すカーソル（未完了トランザクションの最小 txid）を先に受け取り、
 *      前回のカーソル以上の txid を持つ行を (txid, id) 順にページ単位で取得し、競合規則でマージする。
 *      全部読めたら、先に受け取ったカーソルを保存する（端末の時計には頼らない）。
 *   3. 受け取った語義に合わせてカードを作る／墓石化する、単語の墓石を語義・カードに伝える。
 *
 * 送るもの: 利用者が作った語・編集した組み込み語（とその語義）・削除した組み込み語の墓石、
 *   学習済み（または仕分け済み）のカード、すべての解答記録・設定・スター・テスト結果。
 *   組み込み語の未編集データと未学習のカードは送らない（どの端末でも同じものが作られる）。
 */
import { getDb, SYNC_TABLES, type SyncTable } from '../db/db';
import type { Card, Sense, SyncFields, Word } from '../db/types';
import { modesForSense } from '../db/repo';
import { newCard } from '../lib/scheduler';
import { cardId } from '../lib/ids';
import { APPEND_ONLY, shouldReplace } from './merge';

/** サーバー上の表名 */
export const REMOTE_TABLE: Record<SyncTable, string> = {
  words: 'words',
  senses: 'senses',
  cards: 'cards',
  reviewLogs: 'review_logs',
  settings: 'settings',
  stars: 'stars',
  testRuns: 'test_runs',
};

export interface RemoteRow {
  id: string;
  updated_at: number;
  deleted: 0 | 1;
  data: Record<string, unknown>;
  last_review?: number | null;
  /** 取得時のみ */
  txid?: number;
}

export interface PageKey {
  txid: number;
  id: string;
}

export interface Transport {
  /** これより小さい txid のトランザクションはすべて完了している、という値 */
  cursor(): Promise<number>;
  /** txid >= since の行を (txid, id) 順に、after より後から最大 limit 件 */
  pull(table: string, since: number, after: PageKey | null, limit: number): Promise<RemoteRow[]>;
  /** 行を送る。appendOnly なら既存の id は無視 */
  push(table: string, rows: RemoteRow[], appendOnly: boolean): Promise<void>;
}

export const PUSH_BATCH = 500;
export const PULL_PAGE = 1000;

const META = {
  user: 'sync.userId',
  cursor: 'sync.cursor',
  pushedAt: 'sync.lastPushAt',
  syncedAt: 'sync.lastSyncedAt',
} as const;

async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await getDb().meta.get(key))?.value as T | undefined;
}
async function setMeta(key: string, value: unknown): Promise<void> {
  await getDb().meta.put({ key, value });
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  applied: number;
  at: number;
}

export function toRemote(table: SyncTable, r: SyncFields): RemoteRow {
  const row: RemoteRow = { id: r.id, updated_at: r.updatedAt, deleted: r.deleted ? 1 : 0, data: { ...r } };
  if (table === 'cards') row.last_review = (r as unknown as Card).lastReview ?? null;
  return row;
}

export function fromRemote(row: RemoteRow): SyncFields {
  return { ...(row.data as object), id: row.id, updatedAt: Number(row.updated_at), deleted: row.deleted ? 1 : 0 } as SyncFields;
}

function wordIsPushable(w: Word | undefined): boolean {
  if (!w) return false;
  return w.source === 'user' || !!w.userEdited || w.deleted === 1;
}

/** 手元の変更のうち送るものを選ぶ */
async function changedRows(table: SyncTable, since: number): Promise<SyncFields[]> {
  const db = getDb();
  const rows = (await db.table(table).where('updatedAt').aboveOrEqual(since).toArray()) as SyncFields[];
  if (table === 'words') return rows.filter((w) => wordIsPushable(w as Word));
  if (table === 'senses') {
    const words = await db.words.bulkGet([...new Set(rows.map((s) => (s as Sense).wordId))]);
    const ok = new Set(words.filter((w) => w && (w.source === 'user' || w.userEdited)).map((w) => w!.id));
    return rows.filter((s) => ok.has((s as Sense).wordId));
  }
  if (table === 'cards') return rows.filter((c) => (c as Card).lastReview != null || (c as Card).triage != null);
  return rows;
}

async function push(t: Transport, since: number): Promise<number> {
  let n = 0;
  for (const table of SYNC_TABLES) {
    const rows = await changedRows(table, since);
    for (let i = 0; i < rows.length; i += PUSH_BATCH) {
      const batch = rows.slice(i, i + PUSH_BATCH).map((r) => toRemote(table, r));
      await t.push(REMOTE_TABLE[table], batch, APPEND_ONLY.has(table));
      n += batch.length;
    }
  }
  return n;
}

/** 受け取った行を手元に反映する。反映した行数を返す */
async function apply(table: SyncTable, incoming: SyncFields[], touchedSenses: Set<string>, deletedWords: Map<string, number>): Promise<number> {
  const db = getDb();
  const tbl = db.table(table);
  let applied = 0;
  await db.transaction('rw', tbl, async () => {
    const current = (await tbl.bulkGet(incoming.map((r) => r.id))) as (SyncFields | undefined)[];
    const put: SyncFields[] = [];
    incoming.forEach((r, i) => {
      if (shouldReplace(table, current[i], r)) put.push(r);
    });
    if (put.length) await tbl.bulkPut(put);
    applied = put.length;
    for (const r of put) {
      if (table === 'senses') touchedSenses.add(r.id);
      if (table === 'words' && r.deleted) deletedWords.set(r.id, r.updatedAt);
    }
  });
  return applied;
}

/** 墓石になった単語の語義・カードも墓石にする */
async function cascadeWordTombstones(deletedWords: Map<string, number>): Promise<void> {
  if (!deletedWords.size) return;
  const db = getDb();
  await db.transaction('rw', db.senses, db.cards, async () => {
    for (const [wordId, at] of deletedWords) {
      for (const tbl of [db.senses, db.cards] as const) {
        await (tbl as typeof db.senses)
          .where('wordId')
          .equals(wordId)
          .modify((r) => {
            if (!r.deleted) {
              r.deleted = 1;
              r.updatedAt = Math.max(r.updatedAt, at);
            }
          });
      }
    }
  });
}

/** 受け取った語義に合わせてカードを用意する（無い向きは作る、不要な向き・削除された語義のカードは墓石） */
export async function reconcileCards(senseIds: Iterable<string>, now = Date.now()): Promise<void> {
  const ids = [...senseIds];
  if (!ids.length) return;
  const db = getDb();
  await db.transaction('rw', db.senses, db.words, db.cards, async () => {
    const senses = (await db.senses.bulkGet(ids)).filter((s): s is Sense => !!s);
    for (const s of senses) {
      const word = await db.words.get(s.wordId);
      const alive = !s.deleted && !!word && !word.deleted;
      const want = new Set(alive ? modesForSense(s) : []);
      const existing = await db.cards.where('senseId').equals(s.id).toArray();
      for (const c of existing) {
        if (!want.has(c.mode) && !c.deleted) await db.cards.put({ ...c, deleted: 1, updatedAt: Math.max(c.updatedAt, s.updatedAt) });
        if (want.has(c.mode) && c.deleted && c.updatedAt <= s.updatedAt)
          await db.cards.put({ ...c, deleted: 0, updatedAt: s.updatedAt });
      }
      for (const mode of want) {
        if (!existing.some((c) => c.mode === mode) && !(await db.cards.get(cardId(s.id, mode)))) {
          await db.cards.put(newCard(s.id, s.wordId, mode, now));
        }
      }
    }
  });
}

async function pull(t: Transport): Promise<{ pulled: number; applied: number }> {
  const since = (await getMeta<number>(META.cursor)) ?? 0;
  const next = await t.cursor();
  let pulled = 0;
  let applied = 0;
  const touchedSenses = new Set<string>();
  const deletedWords = new Map<string, number>();
  for (const table of SYNC_TABLES) {
    let after: PageKey | null = null;
    for (;;) {
      const page = await t.pull(REMOTE_TABLE[table], since, after, PULL_PAGE);
      pulled += page.length;
      applied += await apply(table, page.map(fromRemote), touchedSenses, deletedWords);
      if (page.length < PULL_PAGE) break;
      const last = page[page.length - 1];
      after = { txid: Number(last.txid), id: last.id };
    }
    if (table === 'words') await cascadeWordTombstones(deletedWords);
  }
  await reconcileCards(touchedSenses);
  await setMeta(META.cursor, next);
  return { pulled, applied };
}

let running: Promise<SyncResult> | null = null;

/**
 * 1 回同期する。userId が前回と違えば（別アカウント）、カーソルと push 済み時刻をリセットして全部送り直す。
 * 同時に呼ばれたら実行中のものを待つ。
 */
export function syncOnce(t: Transport, userId: string, now: () => number = Date.now): Promise<SyncResult> {
  if (running) return running;
  running = (async () => {
    try {
      if ((await getMeta<string>(META.user)) !== userId) {
        await setMeta(META.user, userId);
        await setMeta(META.cursor, 0);
        await setMeta(META.pushedAt, 0);
      }
      const pushStart = now();
      const pushed = await push(t, (await getMeta<number>(META.pushedAt)) ?? 0);
      await setMeta(META.pushedAt, pushStart);
      const { pulled, applied } = await pull(t);
      const at = now();
      await setMeta(META.syncedAt, at);
      return { pushed, pulled, applied, at };
    } finally {
      running = null;
    }
  })();
  return running;
}

export async function lastSyncedAt(): Promise<number | null> {
  return (await getMeta<number>(META.syncedAt)) ?? null;
}

/** サインアウト時: 次に誰かがサインインしたら全部送り直す */
export async function resetSyncState(): Promise<void> {
  const db = getDb();
  await db.meta.bulkDelete(Object.values(META));
}
