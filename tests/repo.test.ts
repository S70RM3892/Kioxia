import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import {
  computeStreak,
  deleteWord,
  ensureSeed,
  exportAll,
  importAll,
  importCsvWords,
  loadStudyData,
  recordReview,
  saveWord,
  type SeedFile,
} from '../src/db/repo';
import { parseWordCsv } from '../src/lib/csv';
import { builtinWordId } from '../src/lib/ids';
import seed from '../src/data/seed.json';

let n = 0;
beforeEach(() => {
  setDb(new AppDB(`test-${n++}`));
});

describe('saveWord card sync', () => {
  it('creates en2ja/ja2en for every sense and cloze only when the example is marked', async () => {
    const id = await saveWord({ headword: 'yield', pos: 'verb' }, [
      { meaning: '生む', exampleEn: 'It {{yielded}} results.' },
      { meaning: '屈する' },
    ]);
    const cards = await getDb().cards.where('wordId').equals(id).toArray();
    expect(cards.map((c) => c.mode).sort()).toEqual(['cloze', 'en2ja', 'en2ja', 'ja2en', 'ja2en']);
  });

  it('tombstones removed senses and their cards instead of deleting', async () => {
    const id = await saveWord({ headword: 'yield', pos: 'verb' }, [{ meaning: '生む' }, { meaning: '屈する' }]);
    const data = await loadStudyData();
    const keep = data.sensesByWord.get(id)![0];
    await saveWord({ id, headword: 'yield', pos: 'verb' }, [{ id: keep.id, meaning: '生む' }]);
    const senses = await getDb().senses.where('wordId').equals(id).toArray();
    expect(senses).toHaveLength(2);
    expect(senses.filter((s) => s.deleted)).toHaveLength(1);
    const live = (await getDb().cards.where('wordId').equals(id).toArray()).filter((c) => !c.deleted);
    expect(live).toHaveLength(2);
    await deleteWord(id);
    expect((await loadStudyData()).cards).toHaveLength(0);
    expect(await getDb().words.count()).toBe(1); // 墓石は残る
  });
});

describe('seed', () => {
  it('loads seed with deterministic ids and does not duplicate or resurrect on re-run', async () => {
    const added = await ensureSeed(seed as SeedFile);
    expect(added).toBe((seed as SeedFile).words.length);
    const w = await getDb().words.get(builtinWordId('address'));
    expect(w?.headword).toBe('address');
    await deleteWord(w!.id);
    await getDb().meta.clear();
    expect(await ensureSeed(seed as SeedFile)).toBe(0);
    expect((await getDb().words.get(w!.id))?.deleted).toBe(true);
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

describe('reviews and export/import', () => {
  it('appends review logs and round-trips data with LWW merge', async () => {
    await saveWord({ headword: 'alter', pos: 'verb' }, [{ meaning: '変える' }]);
    const data = await loadStudyData();
    const en = data.cards.find((c) => c.mode === 'en2ja')!;
    const updated = await recordReview({ card: en, correct: true, chosen: '変える', responseMs: 1234, desiredRetention: 0.9 });
    expect(updated.firstCorrectAt).not.toBeNull();
    const logs = await getDb().reviewLogs.toArray();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ correct: true, rating: 3, wasNew: true, mode: 'en2ja', responseMs: 1234 });

    const file = await exportAll();
    setDb(new AppDB(`test-${n++}`));
    await importAll(file);
    expect(await getDb().reviewLogs.count()).toBe(1);
    expect((await getDb().cards.get(en.id))?.reps).toBe(1);
    // 古いデータで上書きしない
    const stale = JSON.parse(JSON.stringify(file));
    stale.data.cards = stale.data.cards.map((c: { updatedAt: number }) => ({ ...c, reps: 99, updatedAt: 1 }));
    await importAll(stale);
    expect((await getDb().cards.get(en.id))?.reps).toBe(1);
  });
});

describe('computeStreak', () => {
  it('counts consecutive study days (4am boundary), allowing today to be empty', () => {
    const now = new Date(2026, 11, 6, 21).getTime();
    const d = (day: number, h = 12) => new Date(2026, 11, day, h).getTime();
    expect(computeStreak([d(6), d(5), d(4)], now)).toBe(3);
    expect(computeStreak([d(5), d(4)], now)).toBe(2);
    expect(computeStreak([d(6), d(4)], now)).toBe(1);
    expect(computeStreak([d(7, 2), d(6)], new Date(2026, 11, 7, 3).getTime())).toBe(1); // 深夜 2 時は前日扱い
    expect(computeStreak([], now)).toBe(0);
  });
});

describe('next-day unlock through the repository', () => {
  it('queues ja2en/cloze for a sense whose en2ja was answered correctly the previous day', async () => {
    await ensureSeed(seed as SeedFile);
    const { buildTodayQueue, getSettings } = await import('../src/db/repo');
    const s = await getSettings();
    const t0 = new Date(2026, 11, 6, 21).getTime();
    let data = await loadStudyData();
    const first = (await buildTodayQueue(data, s, t0))[0];
    expect(first.mode).toBe('en2ja');
    await recordReview({ card: first, correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: t0 });
    // 同じ日には解放されない
    data = await loadStudyData();
    const sameDay = await buildTodayQueue(data, s, t0 + 60_000);
    expect(sameDay.some((c) => c.senseId === first.senseId && c.mode !== 'en2ja')).toBe(false);
    // 翌日は解放される
    const nextDay = await buildTodayQueue(data, s, t0 + 30 * 3600_000);
    const modes = nextDay.filter((c) => c.senseId === first.senseId).map((c) => c.mode);
    expect(modes).toContain('ja2en');
    expect(modes).toContain('cloze');
  });
});
