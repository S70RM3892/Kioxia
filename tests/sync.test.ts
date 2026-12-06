import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { deleteWord, ensureSeed, recordReview, saveSettings, saveWord, type SeedFile } from '../src/db/repo';
import type { Card, ReviewLog, SyncFields } from '../src/db/types';
import { cardIsNewer, mergeRows, shouldReplace } from '../src/sync/merge';
import { PULL_PAGE, REMOTE_TABLE, syncOnce, type PageKey, type RemoteRow, type Transport } from '../src/sync/engine';
import { builtinSenseId, builtinWordId, cardId } from '../src/lib/ids';

/**
 * サーバーの振る舞いを再現する偽サーバー:
 * - (user, table, id) ごとに 1 行。push 1 回 = 1 トランザクション（txid を 1 つ進める）
 * - 競合規則はマイグレーションのトリガーと同じ（merge.ts の shouldReplace を使う）
 * - cursor() は「未完了トランザクションの最小 txid」。inFlight で未完了を再現できる
 */
class FakeServer {
  rows = new Map<string, Map<string, RemoteRow & { txid: number }>>();
  txid = 100;
  /** 未完了のトランザクション（コミット順の入れ替わりの再現用） */
  inFlight: { txid: number; table: string; rows: RemoteRow[] }[] = [];
  pushes = 0;

  private table(user: string, t: string) {
    const k = `${user}/${t}`;
    if (!this.rows.has(k)) this.rows.set(k, new Map());
    return this.rows.get(k)!;
  }

  private localName(t: string) {
    return (Object.entries(REMOTE_TABLE).find(([, v]) => v === t)![0]) as keyof typeof REMOTE_TABLE;
  }

  write(user: string, t: string, rows: RemoteRow[], txid: number) {
    const tbl = this.table(user, t);
    const local = this.localName(t);
    for (const r of rows) {
      const cur = tbl.get(r.id);
      const asFields = (x: RemoteRow) =>
        ({ id: x.id, updatedAt: x.updated_at, deleted: x.deleted, lastReview: x.last_review ?? null }) as unknown as SyncFields;
      if (!cur || shouldReplace(local, asFields(cur), asFields(r))) tbl.set(r.id, { ...structuredClone(r), txid });
    }
  }

  transport(user: string): Transport {
    return {
      cursor: async () => Math.min(this.txid + 1, ...this.inFlight.map((f) => f.txid)),
      pull: async (t: string, since: number, after: PageKey | null, limit: number) => {
        const rows = [...this.table(user, t).values()]
          .filter((r) => r.txid >= since)
          .filter((r) => !after || r.txid > after.txid || (r.txid === after.txid && r.id > after.id))
          .sort((a, b) => a.txid - b.txid || (a.id < b.id ? -1 : 1));
        return structuredClone(rows.slice(0, limit));
      },
      push: async (t: string, rows: RemoteRow[]) => {
        this.pushes++;
        this.write(user, t, rows, ++this.txid);
      },
    };
  }

  /** 別端末の遅いトランザクションを始める（まだ見えない） */
  begin(t: string, rows: RemoteRow[]) {
    this.inFlight.push({ txid: ++this.txid, table: t, rows });
  }
  commitAll(user: string) {
    for (const f of this.inFlight) this.write(user, f.table, f.rows, f.txid);
    this.inFlight = [];
  }
}

const DAY = 24 * 3600 * 1000;
let n = 0;
let server: FakeServer;
const A = () => new AppDB(`sync-a-${n}`);
const B = () => new AppDB(`sync-b-${n}`);
let devA: AppDB;
let devB: AppDB;

beforeEach(() => {
  n++;
  server = new FakeServer();
  devA = A();
  devB = B();
});

async function on<T>(db: AppDB, fn: () => Promise<T>): Promise<T> {
  setDb(db);
  return fn();
}
const sync = (db: AppDB, user = 'u1') => on(db, () => syncOnce(server.transport(user), user));

const SEED: SeedFile = {
  version: 1,
  words: [
    {
      headword: 'run',
      pos: 'verb',
      rank: 100,
      tags: [],
      senses: [
        { meaning: '走る', exampleEn: 'He {{ran}} home.', exampleJa: '彼は家まで走った。' },
        { meaning: '経営する', exampleEn: 'She {{runs}} a shop.', exampleJa: '彼女は店を経営している。' },
      ],
    },
    { headword: 'apple', pos: 'noun', rank: 200, tags: [], senses: [{ meaning: 'りんご' }] },
  ],
};

const runId = builtinWordId('run');
const run0 = builtinSenseId(runId, 0);

async function review(db: AppDB, id: string, correct: boolean, at: number): Promise<Card> {
  return on(db, async () => {
    const card = (await getDb().cards.get(id))!;
    return (await recordReview({ card, correct, chosen: 'x', responseMs: 1000, desiredRetention: 0.9, now: at })).card;
  });
}

describe('merge rules', () => {
  const card = (p: Partial<Card>) => ({ deleted: 0, updatedAt: 0, lastReview: null, ...p }) as Card;
  it('cards: later last review wins even when the other copy was written later', () => {
    expect(cardIsNewer(card({ lastReview: 20, updatedAt: 20 }), card({ lastReview: 10, updatedAt: 99 }))).toBe(true);
    expect(cardIsNewer(card({ lastReview: 10, updatedAt: 99 }), card({ lastReview: 20, updatedAt: 20 }))).toBe(false);
  });
  it('cards: delete / restore follows updatedAt', () => {
    expect(cardIsNewer(card({ deleted: 1, updatedAt: 30, lastReview: 10 }), card({ lastReview: 20, updatedAt: 20 }))).toBe(true);
    expect(cardIsNewer(card({ deleted: 1, updatedAt: 10, lastReview: 10 }), card({ lastReview: 20, updatedAt: 20 }))).toBe(false);
  });
  it('cards: equal last review falls back to updatedAt; identical rows do not replace', () => {
    expect(cardIsNewer(card({ lastReview: 5, updatedAt: 9 }), card({ lastReview: 5, updatedAt: 8 }))).toBe(true);
    expect(cardIsNewer(card({ lastReview: 5, updatedAt: 8 }), card({ lastReview: 5, updatedAt: 8 }))).toBe(false);
  });
  it('words: last write wins; append-only tables keep the first copy', () => {
    const w = (u: number) => ({ id: 'w', updatedAt: u, deleted: 0 }) as SyncFields;
    expect(shouldReplace('words', w(1), w(2))).toBe(true);
    expect(shouldReplace('words', w(2), w(1))).toBe(false);
    expect(shouldReplace('reviewLogs', w(1), w(2))).toBe(false);
    expect(shouldReplace('reviewLogs', undefined, w(2))).toBe(true);
  });
  it('mergeRows: duplicate log ids collapse to one row', () => {
    const l = (id: string, u: number) => ({ id, updatedAt: u, deleted: 0 }) as SyncFields;
    const m = mergeRows('reviewLogs', [l('a', 1), l('b', 1)], [l('a', 5), l('c', 1)]);
    expect([...m.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(m.get('a')!.updatedAt).toBe(1);
  });
});

describe('two-device sync', () => {
  beforeEach(async () => {
    await on(devA, () => ensureSeed(SEED, 1000));
    await on(devB, () => ensureSeed(SEED, 1000));
  });

  it('does not upload untouched built-in words or unstudied cards', async () => {
    const r = await sync(devA);
    // 設定行もまだ無い（既定値のまま）ので何も送らない
    expect(r.pushed).toBe(0);
    expect(server.pushes).toBe(0);
  });

  it('長文読解の記録は端末内だけ: 同期しても送らず、同期は壊れない', async () => {
    const { saveReadingRun } = await import('../src/db/reading');
    await on(devA, () => saveReadingRun({ passageId: 'p01', kind: 'flow', startedAt: 1, finishedAt: 2, wpm: 120, quizCorrect: 3, quizTotal: 3 }));
    await review(devA, cardId(run0, 'en2ja'), true, 10 * DAY);
    const r = await sync(devA);
    expect(r.pushed).toBeGreaterThan(0);
    expect([...server.rows.keys()].some((k) => k.includes('reading'))).toBe(false);
    await sync(devB);
    expect(await on(devB, () => getDb().readingRuns.count())).toBe(0);
    expect(await on(devB, () => getDb().reviewLogs.count())).toBe(1);
    expect(await on(devA, () => getDb().readingRuns.count())).toBe(1);
  });

  it('a review on A reaches B with its log; B does not double the log after syncing back', async () => {
    const t = 10 * DAY;
    await review(devA, cardId(run0, 'en2ja'), true, t);
    await sync(devA);
    await sync(devB);
    const cb = await on(devB, () => getDb().cards.get(cardId(run0, 'en2ja')));
    expect(cb!.lastReview).toBe(t);
    expect(cb!.reps).toBe(1);
    expect(await on(devB, () => getDb().reviewLogs.count())).toBe(1);
    await sync(devB);
    await sync(devA);
    expect(await on(devA, () => getDb().reviewLogs.count())).toBe(1);
    expect(await on(devB, () => getDb().reviewLogs.count())).toBe(1);
  });

  it('both devices review offline: the later review wins on both, all logs kept', async () => {
    const id = cardId(run0, 'en2ja');
    await review(devA, id, true, 10 * DAY);
    await review(devA, id, true, 12 * DAY); // A: 2 回
    await review(devB, id, false, 11 * DAY); // B: 1 回（A の 2 回目より前）
    // B が後から同期しても A の新しい状態は戻らない
    await sync(devA);
    await sync(devB);
    await sync(devA);
    for (const db of [devA, devB]) {
      const c = await on(db, () => getDb().cards.get(id));
      expect(c!.lastReview).toBe(12 * DAY);
      expect(await on(db, () => getDb().reviewLogs.count())).toBe(3);
    }
  });

  it('an older device syncing late does not move a card backwards (server-side guard)', async () => {
    const id = cardId(run0, 'en2ja');
    await review(devB, id, true, 5 * DAY);
    await review(devA, id, true, 9 * DAY);
    await sync(devA); // サーバーには 9 日目の状態
    await sync(devB); // 5 日目の状態を送るが無視される
    const remote = [...server.rows.get('u1/cards')!.values()].find((r) => r.id === id)!;
    expect(remote.last_review).toBe(9 * DAY);
    expect((await on(devB, () => getDb().cards.get(id)))!.lastReview).toBe(9 * DAY);
  });

  it('user words, edits on both sides offline: last write wins per record, cards created on the other device', async () => {
    const wid = await on(devA, () =>
      saveWord({ headword: 'harbor', pos: 'noun' }, [{ meaning: '港', exampleEn: 'The {{harbor}} was busy.' }]),
    );
    await sync(devA);
    await sync(devB);
    const senseB = await on(devB, () => getDb().senses.where('wordId').equals(wid).first());
    expect(senseB!.meaning).toBe('港');
    const cardsB = await on(devB, () => getDb().cards.where('wordId').equals(wid).toArray());
    expect(cardsB.map((c) => c.mode).sort()).toEqual(['cloze', 'en2ja', 'ja2en', 'listen']);

    // 両方オフラインで編集（B の方が後）
    await new Promise((r) => setTimeout(r, 5));
    await on(devA, () => saveWord({ id: wid, headword: 'harbor', pos: 'noun' }, [{ id: senseB!.id, meaning: '港（A）' }]));
    await new Promise((r) => setTimeout(r, 5));
    await on(devB, () =>
      saveWord({ id: wid, headword: 'harbour', pos: 'noun' }, [{ id: senseB!.id, meaning: '港（B）', exampleEn: 'The {{harbour}} was busy.' }]),
    );
    await sync(devA);
    await sync(devB);
    await sync(devA);
    for (const db of [devA, devB]) {
      const w = await on(db, () => getDb().words.get(wid));
      const s = await on(db, () => getDb().senses.get(senseB!.id));
      expect(w!.headword).toBe('harbour');
      expect(s!.meaning).toBe('港（B）');
      const live = await on(db, () => getDb().cards.where('wordId').equals(wid).filter((c) => !c.deleted).toArray());
      expect(live.map((c) => c.mode).sort()).toEqual(['cloze', 'en2ja', 'ja2en', 'listen']);
    }
  });

  it('tombstones propagate: a word deleted on A disappears on B with its senses and cards', async () => {
    const wid = await on(devA, () => saveWord({ headword: 'lean', pos: 'verb' }, [{ meaning: '傾く' }]));
    await sync(devA);
    await sync(devB);
    expect((await on(devB, () => getDb().words.get(wid)))!.deleted).toBe(0);
    await new Promise((r) => setTimeout(r, 5));
    await on(devA, () => deleteWord(wid));
    await sync(devA);
    await sync(devB);
    expect((await on(devB, () => getDb().words.get(wid)))!.deleted).toBe(1);
    const live = await on(devB, () => getDb().cards.where('wordId').equals(wid).filter((c) => !c.deleted).count());
    expect(live).toBe(0);
  });

  it('deleting a built-in word propagates; the seed does not resurrect it', async () => {
    await on(devA, () => deleteWord(builtinWordId('apple')));
    await sync(devA);
    await sync(devB);
    expect((await on(devB, () => getDb().words.get(builtinWordId('apple'))))!.deleted).toBe(1);
    await on(devB, () => ensureSeed({ ...SEED, version: 2 }, 5000));
    expect((await on(devB, () => getDb().words.get(builtinWordId('apple'))))!.deleted).toBe(1);
  });

  it('settings: last write wins', async () => {
    await on(devA, () => saveSettings({ dailyNewLimit: 5 }));
    await new Promise((r) => setTimeout(r, 5));
    await on(devB, () => saveSettings({ dailyNewLimit: 30 }));
    await sync(devA);
    await sync(devB);
    await sync(devA);
    expect((await on(devA, () => getDb().settings.get('settings')))!.dailyNewLimit).toBe(30);
  });

  it('a log id already present (e.g. restored from a backup) is never duplicated or overwritten', async () => {
    await review(devA, cardId(run0, 'en2ja'), true, 10 * DAY);
    const log = (await on(devA, () => getDb().reviewLogs.toArray()))[0];
    await on(devB, () => getDb().reviewLogs.add({ ...log, chosen: 'B copy' } as ReviewLog));
    await sync(devB);
    await sync(devA);
    await sync(devB);
    for (const db of [devA, devB]) {
      const logs = await on(db, () => getDb().reviewLogs.toArray());
      expect(logs).toHaveLength(1);
    }
    expect((await on(devA, () => getDb().reviewLogs.toArray()))[0].chosen).toBe('x');
  });

  it('a transaction that commits after a pull is still picked up next time (cursor is not the max seen txid)', async () => {
    // 別端末の遅いトランザクションが始まる（txid は小さい）
    const lateLog = { id: 'late', updated_at: 1, deleted: 0 as const, data: { id: 'late', cardId: 'c', reviewedAt: 1, updatedAt: 1, deleted: 0 } };
    server.begin(REMOTE_TABLE.reviewLogs, [lateLog]);
    // その後に別の書き込みがコミットされる（txid は大きい）
    await review(devA, cardId(run0, 'en2ja'), true, 10 * DAY);
    await sync(devA);
    await sync(devB);
    expect(await on(devB, () => getDb().reviewLogs.get('late'))).toBeUndefined();
    server.commitAll('u1');
    await sync(devB);
    expect(await on(devB, () => getDb().reviewLogs.get('late'))).toBeDefined();
  });

  it('pages through more rows than one pull page', async () => {
    const rows: RemoteRow[] = Array.from({ length: PULL_PAGE + 7 }, (_, i) => ({
      id: `l${String(i).padStart(5, '0')}`,
      updated_at: i,
      deleted: 0,
      data: { cardId: 'c', reviewedAt: i },
    }));
    await server.transport('u1').push(REMOTE_TABLE.reviewLogs, rows, true);
    await sync(devB);
    expect(await on(devB, () => getDb().reviewLogs.count())).toBe(PULL_PAGE + 7);
  });

  it('another account on the same device starts from scratch and never sees the first account', async () => {
    await review(devA, cardId(run0, 'en2ja'), true, 10 * DAY);
    await sync(devA, 'u1');
    await sync(devB, 'u2');
    expect(await on(devB, () => getDb().reviewLogs.count())).toBe(0);
    // devA を u2 でサインインし直すと、手元の記録を u2 に全部送る
    await sync(devA, 'u2');
    expect(server.rows.get('u2/review_logs')!.size).toBe(1);
  });
});
