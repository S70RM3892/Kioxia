import Dexie, { type Table, type Transaction } from 'dexie';
import type { Card, Meta, ReadingRun, ReviewLog, Sense, Settings, Star, TestRun, Word } from './types';

export const SYNC_TABLES = ['words', 'senses', 'cards', 'reviewLogs', 'settings', 'stars', 'testRuns'] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

export class AppDB extends Dexie {
  words!: Table<Word, string>;
  senses!: Table<Sense, string>;
  cards!: Table<Card, string>;
  reviewLogs!: Table<ReviewLog, string>;
  settings!: Table<Settings, string>;
  stars!: Table<Star, string>;
  testRuns!: Table<TestRun, string>;
  /** 端末ローカルのメタ情報（同期しない） */
  meta!: Table<Meta, string>;
  /** 長文読解の記録（端末ローカル。同期しない） */
  readingRuns!: Table<ReadingRun, string>;

  constructor(name = 'tango-dojo') {
    super(name);
    // v1（Phase 1）: deleted は boolean
    this.version(1).stores({
      words: 'id, headword, updatedAt',
      senses: 'id, wordId, updatedAt',
      cards: 'id, senseId, wordId, due, updatedAt',
      reviewLogs: 'id, cardId, reviewedAt, updatedAt',
      settings: 'id, updatedAt',
      meta: 'key',
    });
    // v2: deleted を 0/1 にして索引、セッション用の複合索引を追加。
    // updatedAt 索引は Phase 3 の差分同期（updatedAt > lastSyncedAt）用。
    this.version(2)
      .stores({
        words: 'id, headword, deleted, updatedAt',
        senses: 'id, wordId, deleted, updatedAt',
        // [state+due]: 期日の来た復習カード、[state+mode]: 新規 en2ja、firstCorrectAt: 解放判定
        cards: 'id, senseId, wordId, due, [state+due], [state+mode], firstCorrectAt, deleted, updatedAt',
        reviewLogs: 'id, cardId, reviewedAt, supersedes, updatedAt',
        settings: 'id, updatedAt',
        meta: 'key',
      })
      .upgrade(migrateToV2);
    // v3（Phase 3）: スター・テスト結果、カードの仕分け・苦手（lapses）索引
    this.version(3).stores({
      cards:
        'id, senseId, wordId, due, [state+due], [state+mode], firstCorrectAt, deleted, updatedAt, triage, lapses',
      stars: 'id, deleted, updatedAt',
      testRuns: 'id, kind, finishedAt, updatedAt',
    });
    // v4: 長文読解の記録（新しい表を足すだけ。既存の表は変えないので移行処理は不要）
    this.version(4).stores({
      readingRuns: 'id, passageId, finishedAt',
    });
  }
}

/** v1 → v2 のデータ移行（テストから直接呼べるよう export） */
export async function migrateToV2(tx: Transaction): Promise<void> {
  for (const t of ['words', 'senses', 'cards', 'reviewLogs', 'settings']) {
    await tx
      .table(t)
      .toCollection()
      .modify((r: { deleted: unknown }) => {
        r.deleted = r.deleted ? 1 : 0;
      });
  }
  // 正解回数をログから復元
  const counts = new Map<string, number>();
  await tx
    .table('reviewLogs')
    .toCollection()
    .modify((l: ReviewLog) => {
      if (!l.variant) l.variant = 'standard';
      if (l.correct) counts.set(l.cardId, (counts.get(l.cardId) ?? 0) + 1);
    });
  await tx
    .table('cards')
    .toCollection()
    .modify((c: Card) => {
      c.correctCount = counts.get(c.id) ?? 0;
    });
  await tx
    .table('settings')
    .toCollection()
    .modify((s: Settings) => {
      if (s.dailyUnlockLimit === undefined) s.dailyUnlockLimit = 20;
    });
}

let instance: AppDB | null = null;

export function getDb(): AppDB {
  if (!instance) instance = new AppDB();
  return instance;
}

/** テスト用: 別名の DB に差し替える */
export function setDb(db: AppDB): void {
  instance = db;
}
