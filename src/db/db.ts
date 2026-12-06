import Dexie, { type Table } from 'dexie';
import type { Card, Meta, ReviewLog, Sense, Settings, Word } from './types';

export class AppDB extends Dexie {
  words!: Table<Word, string>;
  senses!: Table<Sense, string>;
  cards!: Table<Card, string>;
  reviewLogs!: Table<ReviewLog, string>;
  settings!: Table<Settings, string>;
  /** 端末ローカルのメタ情報（同期しない） */
  meta!: Table<Meta, string>;

  constructor(name = 'tango-dojo') {
    super(name);
    // updatedAt インデックスは Phase 3 の差分同期（updatedAt > lastSyncedAt）用
    this.version(1).stores({
      words: 'id, headword, updatedAt',
      senses: 'id, wordId, updatedAt',
      cards: 'id, senseId, wordId, due, updatedAt',
      reviewLogs: 'id, cardId, reviewedAt, updatedAt',
      settings: 'id, updatedAt',
      meta: 'key',
    });
  }
}

export const SYNC_TABLES = ['words', 'senses', 'cards', 'reviewLogs', 'settings'] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

let instance: AppDB | null = null;

export function getDb(): AppDB {
  if (!instance) instance = new AppDB();
  return instance;
}

/** テスト用: 別名の DB に差し替える */
export function setDb(db: AppDB): void {
  instance = db;
}
