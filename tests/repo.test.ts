import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import {
  amendReview,
  buildTodayQueue,
  STREAM_BATCH,
  computeStreak,
  deleteWord,
  ensureSeed,
  exportAll,
  getHomeStats,
  getSettings,
  importAll,
  importCsvWords,
  loadStudyData,
  recordReview,
  saveWord,
  type SeedFile,
} from '../src/db/repo';
import { parseWordCsv } from '../src/lib/csv';
import { DEFAULT_SETTINGS } from '../src/db/types';
import { builtinSenseId, builtinWordId, cardId } from '../src/lib/ids';
import { effectiveLogs } from '../src/lib/logs';
import seedV1 from './fixtures/seed-v1.json';
import builtin from '../src/data/builtin.json';

let n = 0;
beforeEach(() => {
  setDb(new AppDB(`test-${n++}`));
});

const DAY = 24 * 3600 * 1000;

describe('saveWord card sync', () => {
  it('creates en2ja/ja2en for every sense and cloze only when the example is marked', async () => {
    const id = await saveWord({ headword: 'yield', pos: 'verb' }, [
      { meaning: '生む', exampleEn: 'It {{yielded}} results.' },
      { meaning: '屈する' },
    ]);
    const cards = await getDb().cards.where('wordId').equals(id).toArray();
    expect(cards.map((c) => c.mode).sort()).toEqual(['cloze', 'en2ja', 'en2ja', 'ja2en', 'ja2en', 'listen', 'listen']);
    expect(cards.every((c) => c.deleted === 0 && c.correctCount === 0)).toBe(true);
  });

  it('tombstones removed senses and their cards instead of deleting', async () => {
    const id = await saveWord({ headword: 'yield', pos: 'verb' }, [{ meaning: '生む' }, { meaning: '屈する' }]);
    const data = await loadStudyData();
    const keep = data.sensesByWord.get(id)![0];
    await saveWord({ id, headword: 'yield', pos: 'verb' }, [{ id: keep.id, meaning: '生む' }]);
    const senses = await getDb().senses.where('wordId').equals(id).toArray();
    expect(senses).toHaveLength(2);
    expect(senses.filter((s) => s.deleted === 1)).toHaveLength(1);
    const live = await getDb().cards.where('deleted').equals(0).toArray();
    expect(live).toHaveLength(3); // en2ja・ja2en・listen
    await deleteWord(id);
    expect((await loadStudyData()).cards).toHaveLength(0);
    expect(await getDb().words.count()).toBe(1); // 墓石は残る
  });
});

describe('seed', () => {
  it('loads seed with deterministic ids and does not duplicate or resurrect on re-run', async () => {
    const r = await ensureSeed(seedV1 as SeedFile);
    expect(r.added).toBe((seedV1 as SeedFile).words.length);
    const w = await getDb().words.get(builtinWordId('address'));
    expect(w?.headword).toBe('address');
    await deleteWord(w!.id);
    await getDb().meta.clear();
    expect((await ensureSeed(seedV1 as SeedFile)).added).toBe(0);
    expect((await getDb().words.get(w!.id))?.deleted).toBe(1);
  });

  it('an existing user gets the new built-in words on update without losing progress', async () => {
    await ensureSeed(seedV1 as SeedFile);
    // v1 の単語で学習する
    const addressSense0 = builtinSenseId(builtinWordId('address'), 0);
    const card = (await getDb().cards.get(cardId(addressSense0, 'en2ja')))!;
    const r = await recordReview({ card, correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9 });
    // ユーザーが編集した組み込み語
    const subject = builtinWordId('subject');
    await saveWord({ id: subject, headword: 'subject', pos: 'noun' }, [{ id: builtinSenseId(subject, 0), meaning: '自分で書いた意味' }], { userEdited: true });
    const before = await getDb().words.count();

    const v2 = builtin as SeedFile;
    expect(v2.version).toBeGreaterThan((seedV1 as SeedFile).version);
    const res = await ensureSeed(v2);
    expect(res.added).toBe(v2.words.length - (seedV1 as SeedFile).words.length);
    expect(await getDb().words.count()).toBe(before + res.added);

    // 進み具合はそのまま
    const after = (await getDb().cards.get(card.id))!;
    expect(after.reps).toBe(1);
    expect(after.firstCorrectAt).toBe(r.card.firstCorrectAt);
    expect(after.due).toBe(r.card.due);
    // 同じ ID の語義は同じ意味のまま（語義の順番を変えていない）
    const sense = (await getDb().senses.get(addressSense0))!;
    expect(sense.meaning).toBe((seedV1 as SeedFile).words.find((w) => w.headword === 'address')!.senses[0].meaning);
    // 編集した組み込み語は上書きしない
    expect((await getDb().senses.get(builtinSenseId(subject, 0)))?.meaning).toBe('自分で書いた意味');
    // もう一度走らせても何もしない
    expect(await ensureSeed(v2)).toEqual({ added: 0, updated: 0 });
  });
});

describe('basic senses and stages', () => {
  const W = (senses: { meaning: string; basic?: boolean }[], level: 'A1' | 'A2' | 'B2' | 'C1' = 'A2', headword = 'still') => ({
    headword,
    pos: 'adverb' as const,
    level,
    rank: 100,
    senses: senses.map((s) => ({ ...s, exampleEn: `x {{${headword}}} y`, exampleJa: '訳' })),
  });

  it('existing cards of a sense that becomes basic are tombstoned on update; progress elsewhere is kept', async () => {
    const v1: SeedFile = { version: 1, words: [W([{ meaning: 'まだ' }, { meaning: 'さらに' }])] };
    await ensureSeed(v1, 1000);
    const wid = builtinWordId('still');
    const s0 = builtinSenseId(wid, 0);
    const s1 = builtinSenseId(wid, 1);
    const c0 = (await getDb().cards.get(cardId(s0, 'en2ja')))!;
    await recordReview({ card: c0, correct: true, chosen: 'まだ', responseMs: 900, desiredRetention: 0.9, now: 2000 });
    const v2: SeedFile = { version: 2, words: [W([{ meaning: 'まだ', basic: true }, { meaning: 'さらに' }])] };
    await ensureSeed(v2, 3000);
    const cards = await getDb().cards.where('wordId').equals(wid).toArray();
    expect(cards.filter((c) => c.senseId === s0).every((c) => c.deleted === 1)).toBe(true);
    expect(cards.filter((c) => c.senseId === s1 && !c.deleted).map((c) => c.mode).sort()).toEqual([
      'cloze',
      'en2ja',
      'ja2en',
      'listen',
    ]);
    // 記録（ログ）は消えない、語義は参考として残る
    expect(await getDb().reviewLogs.count()).toBe(1);
    expect((await getDb().senses.get(s0))!.basic).toBe(1);
    // 基本の語義を飛ばして、次の語義が出せる（「前の語義に正解」の条件は出題する語義だけで見る）
    const later = 2 * DAY;
    const data = await loadStudyData(later);
    const q = buildTodayQueue(data, await getSettings(), later);
    expect(q.map((c) => c.id)).toContain(cardId(s1, 'en2ja'));
  });

  it('a word whose every sense is basic is never quizzed', async () => {
    await ensureSeed({ version: 1, words: [W([{ meaning: 'テーブル', basic: true }], 'A1', 'table')] }, 1000);
    expect(await getDb().cards.count()).toBe(0);
    const data = await loadStudyData(2000);
    expect(buildTodayQueue(data, await getSettings(), 2000)).toHaveLength(0);
    expect(data.words.size).toBe(1); // 単語一覧・検索には残る
  });

  it('stage filter limits new words by level; order is level then rank', async () => {
    await ensureSeed(
      {
        version: 1,
        words: [
          { ...W([{ meaning: '奇妙な' }], 'C1', 'odd'), rank: 10 },
          { ...W([{ meaning: '維持する' }], 'B2', 'maintain'), rank: 900 },
          { ...W([{ meaning: '保つ' }], 'A2', 'keep'), rank: 5000 },
        ],
      },
      1000,
    );
    const data = await loadStudyData(2000);
    const heads = (stage: 'all' | 'kyotsu' | 'niji' | 'sainankan') =>
      buildTodayQueue(data, { ...DEFAULT_SETTINGS, updatedAt: 0, stage }, 2000).map((c) => data.words.get(c.wordId)!.headword);
    expect(heads('all')).toEqual(['keep', 'maintain', 'odd']);
    expect(heads('kyotsu')).toEqual(['keep']);
    expect(heads('niji')).toEqual(['maintain']);
    expect(heads('sainankan')).toEqual(['odd']);
  });
});

describe('Dexie v1 → v4 migration', () => {
  it('converts boolean tombstones to 0/1, rebuilds correctCount, and keeps data', async () => {
    const name = `migrate-${n++}`;
    const old = new Dexie(name);
    old.version(1).stores({
      words: 'id, headword, updatedAt',
      senses: 'id, wordId, updatedAt',
      cards: 'id, senseId, wordId, due, updatedAt',
      reviewLogs: 'id, cardId, reviewedAt, updatedAt',
      settings: 'id, updatedAt',
      meta: 'key',
    });
    await old.open();
    await old.table('words').bulkPut([
      { id: 'w1', headword: 'a', pos: 'noun', rank: 1, tags: [], source: 'user', createdAt: 1, updatedAt: 1, deleted: false },
      { id: 'w2', headword: 'b', pos: 'noun', rank: 1, tags: [], source: 'user', createdAt: 1, updatedAt: 1, deleted: true },
    ]);
    await old.table('cards').put({ id: 'c1', senseId: 's1', wordId: 'w1', mode: 'en2ja', due: 5, state: 2, stability: 1, difficulty: 5, elapsedDays: 0, scheduledDays: 1, learningSteps: 0, reps: 3, lapses: 0, lastReview: 1, firstCorrectAt: 1, updatedAt: 1, deleted: false });
    await old.table('reviewLogs').bulkPut([
      { id: 'l1', cardId: 'c1', reviewedAt: 1, correct: true, updatedAt: 1, deleted: false },
      { id: 'l2', cardId: 'c1', reviewedAt: 2, correct: false, updatedAt: 2, deleted: false },
      { id: 'l3', cardId: 'c1', reviewedAt: 3, correct: true, updatedAt: 3, deleted: false },
    ]);
    await old.table('settings').put({ id: 'settings', desiredRetention: 0.85, dailyNewLimit: 10, recallFirst: false, theme: 'light', updatedAt: 1, deleted: false });
    old.close();

    const db = new AppDB(name);
    setDb(db);
    await db.open();
    expect(db.verno).toBe(4); // v1 → v2 → v3 → v4 と順に移行される
    expect(await db.readingRuns.count()).toBe(0); // v4 で足した長文読解の記録（空で作られる）
    expect((await db.words.get('w1'))?.deleted).toBe(0);
    expect((await db.words.get('w2'))?.deleted).toBe(1);
    expect(await db.words.where('deleted').equals(0).count()).toBe(1);
    const c = (await db.cards.get('c1'))!;
    expect(c.correctCount).toBe(2);
    expect(c.reps).toBe(3);
    expect(await db.cards.where('[state+due]').between([2, Dexie.minKey], [2, 10]).count()).toBe(1);
    expect((await db.reviewLogs.get('l1'))?.variant).toBe('standard');
    const s = await getSettings();
    expect(s).toMatchObject({ desiredRetention: 0.85, dailyNewLimit: 10, dailyUnlockLimit: 20, deleted: 0 });
  });
});

describe('CSV import', () => {
  it('merges senses into an existing word and skips duplicates', async () => {
    await saveWord({ headword: 'bear', pos: 'verb' }, [{ meaning: '耐える' }]);
    const { words } = parseWordCsv('bear,v,耐える,,,\nbear,v,負う,,,\nnewword,n,新語,,,');
    const s = await importCsvWords(words);
    expect(s).toEqual({ newWords: 1, mergedWords: 1, addedSenses: 2, skippedSenses: 1 });
    const data = await loadStudyData();
    expect(data.words.size).toBe(2);
    expect(data.senses.size).toBe(3);
  });
});

describe('reviews: save on answer, amend, export/import', () => {
  it('saves at the moment of answering and an amendment supersedes without double counting', async () => {
    await saveWord({ headword: 'alter', pos: 'verb' }, [{ meaning: '変える' }]);
    const data = await loadStudyData();
    const en = data.cards.find((c) => c.mode === 'en2ja')!;
    const t = Date.now();
    const r = await recordReview({ card: en, correct: true, chosen: '変える', responseMs: 1234, desiredRetention: 0.9, now: t });
    expect(r.log).toMatchObject({ correct: true, rating: 3, wasNew: true, mode: 'en2ja', responseMs: 1234, variant: 'standard' });
    expect((await getDb().cards.get(en.id))?.reps).toBe(1);

    const easy = await amendReview(r, 'easy', 0.9, t + 5000);
    expect(easy.log.supersedes).toBe(r.log.id);
    expect(easy.log.rating).toBe(4);
    const stored = (await getDb().cards.get(en.id))!;
    expect(stored.reps).toBe(1); // 2 回分にならない
    expect(stored.correctCount).toBe(1);
    expect(stored.due).toBeGreaterThanOrEqual(r.card.due);
    const logs = await getDb().reviewLogs.toArray();
    expect(logs).toHaveLength(2); // 元の行は残る（追記のみ）
    expect(effectiveLogs(logs).map((l) => l.id)).toEqual([easy.log.id]);
    const stats = await getHomeStats(await getSettings(), t + 6000);
    expect(stats.answeredToday).toBe(1);
    expect(stats.newToday).toBe(1);

    // 不正解は訂正できない
    const card2 = (await getDb().cards.get(en.id))!;
    const wrong = await recordReview({ card: card2, correct: false, chosen: 'x', responseMs: 1, desiredRetention: 0.9 });
    expect(await amendReview(wrong, 'easy', 0.9)).toBe(wrong);
  });

  it('round-trips data with LWW merge', async () => {
    await saveWord({ headword: 'alter', pos: 'verb' }, [{ meaning: '変える' }]);
    const en = (await loadStudyData()).cards.find((c) => c.mode === 'en2ja')!;
    await recordReview({ card: en, correct: true, chosen: '変える', responseMs: 1, desiredRetention: 0.9 });
    const file = await exportAll();
    setDb(new AppDB(`test-${n++}`));
    await importAll(file);
    expect(await getDb().reviewLogs.count()).toBe(1);
    expect((await getDb().cards.get(en.id))?.reps).toBe(1);
    const stale = JSON.parse(JSON.stringify(file));
    stale.data.cards = stale.data.cards.map((c: { updatedAt: number }) => ({ ...c, reps: 99, updatedAt: 1 }));
    await importAll(stale);
    expect((await getDb().cards.get(en.id))?.reps).toBe(1);
  });
});

describe('session through the repository', () => {
  it('next day: unlocks ja2en/cloze and the next sense of the word, one new sense per word per day', async () => {
    await ensureSeed(seedV1 as SeedFile);
    const s = await getSettings();
    const t0 = new Date(2026, 11, 6, 21).getTime();
    let data = await loadStudyData(t0);
    const q0 = buildTodayQueue(data, s, t0);
    expect(q0.every((c) => c.mode === 'en2ja')).toBe(true);
    expect(new Set(q0.map((c) => c.wordId)).size).toBe(q0.length); // 1 単語 1 語義
    expect(q0).toHaveLength(STREAM_BATCH); // 1 回の補充分（1 日の目安ではない）
    const first = q0[0];
    await recordReview({ card: first, correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: t0 });

    data = await loadStudyData(t0 + 60_000);
    expect(data.today.newSenses).toBe(1);
    const sameDay = buildTodayQueue(data, s, t0 + 60_000);
    expect(sameDay.some((c) => c.wordId === first.wordId && c.state === 0)).toBe(false);
    // 導入した分だけ減るのではなく、次のまとまりがまた満杯で出る
    expect(sameDay.filter((c) => c.state === 0)).toHaveLength(STREAM_BATCH);

    const t1 = t0 + DAY;
    data = await loadStudyData(t1);
    const nextDay = buildTodayQueue(data, s, t1);
    const mine = nextDay.filter((c) => c.wordId === first.wordId);
    const sense1 = data.sensesByWord.get(first.wordId)![1];
    expect(mine.map((c) => `${c.senseId === first.senseId ? 's0' : c.senseId === sense1?.id ? 's1' : '?'}:${c.mode}`).sort()).toEqual(
      // s0:en2ja は復習（学習中カードの期日）、s0 の ja2en / cloze と s1 の en2ja が新規
      ['s0:cloze', 's0:en2ja', 's0:ja2en', 's0:listen', 's1:en2ja'].filter((x) => sense1 || !x.startsWith('s1')),
    );
  });

  it('loads only due and candidate cards, not the whole table', async () => {
    await ensureSeed(seedV1 as SeedFile);
    const all = await getDb().cards.count();
    const data = await loadStudyData();
    expect(data.cards.length).toBeLessThan(all);
    expect(data.cards.every((c) => c.mode === 'en2ja' && c.state === 0)).toBe(true);
  });
});

describe('computeStreak', () => {
  it('counts consecutive study days (4am boundary), allowing today to be empty', () => {
    const now = new Date(2026, 11, 6, 21).getTime();
    const d = (day: number, h = 12) => new Date(2026, 11, day, h).getTime();
    expect(computeStreak([d(6), d(5), d(4)], now)).toBe(3);
    expect(computeStreak([d(5), d(4)], now)).toBe(2);
    expect(computeStreak([d(6), d(4)], now)).toBe(1);
    expect(computeStreak([d(7, 2), d(6)], new Date(2026, 11, 7, 3).getTime())).toBe(1);
    expect(computeStreak([], now)).toBe(0);
  });
});
