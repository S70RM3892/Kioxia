import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { ensureSeed, getSettings, loadStudyData, recordReview, type SeedFile } from '../src/db/repo';
import {
  clearSessionState,
  getSavedSession,
  isPastNightCutoff,
  personalBest,
  planQueue,
  saveSessionState,
  saveTestRun,
  setTriage,
  testHistory,
  testPool,
  toggleStar,
  triageCandidates,
  QUICK_SIZE,
} from '../src/db/extras';
import { builtinSenseId, builtinWordId, cardId } from '../src/lib/ids';
import { searchWords } from '../src/lib/search';
import { computeStats } from '../src/lib/stats';
import { pickVoice, rankVoice } from '../src/lib/speech';
import { buildCandidatePool, buildQuestion } from '../src/lib/question';
import type { Card, ReviewLog, Settings, Word } from '../src/db/types';

const DAY = 24 * 3600 * 1000;
let n = 0;
beforeEach(() => setDb(new AppDB(`p3-${n++}`)));

const word = (headword: string, rank: number, meanings: string[], level: 'B1' | 'B2' = 'B1') => ({
  headword,
  pos: 'noun' as const,
  level,
  rank,
  senses: meanings.map((m) => ({ meaning: m, exampleEn: `A {{${headword}}} here.`, exampleJa: '訳' })),
});
const SEED: SeedFile = {
  version: 1,
  words: Array.from({ length: 30 }, (_, i) => word(`word${String(i).padStart(2, '0')}`, 100 + i, [`意味${i}`, `別の意味${i}`])),
};
const wid = (i: number) => builtinWordId(`word${String(i).padStart(2, '0')}`);
const en2ja = (i: number, s = 0) => cardId(builtinSenseId(wid(i), s), 'en2ja');

async function answer(id: string, correct: boolean, at: number): Promise<Card> {
  const card = (await getDb().cards.get(id))!;
  return (await recordReview({ card, correct, chosen: 'x', responseMs: 800, desiredRetention: 0.9, now: at })).card;
}

describe('triage (swipe sort)', () => {
  it('"知ってる" is verified next session outside the new-card limit; a correct answer graduates with Easy', async () => {
    await ensureSeed(SEED, 0);
    const t0 = 10 * DAY;
    const cands = await triageCandidates(5);
    expect(cands.map((c) => c.headword)).toEqual(['word00', 'word01', 'word02', 'word03', 'word04']);
    await setTriage(cands[0].card.id, 'known');
    await setTriage(cands[1].card.id, 'known');
    // 仕分け済みは候補から消える
    expect((await triageCandidates(5)).map((c) => c.headword)).not.toContain('word00');

    const settings: Settings = { ...(await getSettings()), dailyNewLimit: 0 };
    const data = await loadStudyData(t0);
    const q = await planQueue({ kind: 'normal' }, data, settings, { allowListen: true, now: t0 });
    expect(q.map((c) => c.id).sort()).toEqual([en2ja(0), en2ja(1)].sort());

    const verified = await answer(en2ja(0), true, t0);
    const normal = await (async () => {
      await getDb().cards.update(en2ja(5), {});
      return answer(en2ja(5), true, t0);
    })();
    expect(verified.triage).toBeUndefined();
    expect(verified.scheduledDays).toBeGreaterThan(normal.scheduledDays);
    const logs = await getDb().reviewLogs.where('cardId').equals(en2ja(0)).toArray();
    expect(logs[0].rating).toBe(4);

    // 間違えたら通常の学習（Again）
    const failed = await answer(en2ja(1), false, t0);
    expect(failed.triage).toBeUndefined();
    expect(failed.state).not.toBe(2);
  });

  it('"知らない" words are introduced first among new words', async () => {
    await ensureSeed(SEED, 0);
    await setTriage(en2ja(20), 'unknown');
    const settings: Settings = { ...(await getSettings()), dailyNewLimit: 3 };
    const data = await loadStudyData(DAY);
    const q = await planQueue({ kind: 'normal' }, data, settings, { allowListen: true, now: DAY });
    expect(q.map((c) => c.id)).toContain(en2ja(20));
    expect(q).toHaveLength(3);
  });
});

describe('session kinds', () => {
  beforeEach(async () => {
    await ensureSeed(SEED, 0);
  });

  it('10問だけ takes at most 10 cards, reviews first', async () => {
    for (let i = 0; i < 12; i++) await answer(en2ja(i), true, DAY);
    const later = 40 * DAY;
    const data = await loadStudyData(later);
    const q = await planQueue({ kind: 'quick' }, data, await getSettings(), { allowListen: true, now: later });
    expect(q).toHaveLength(QUICK_SIZE);
    expect(q.every((c) => c.state !== 0)).toBe(true);
  });

  it('スター付きだけ returns only starred words, including ones not due', async () => {
    await answer(en2ja(3), true, DAY);
    await toggleStar(wid(3));
    await toggleStar(wid(7));
    await toggleStar(wid(9));
    await toggleStar(wid(9)); // 外す
    const data = await loadStudyData(DAY + 1000);
    const q = await planQueue({ kind: 'starred' }, data, await getSettings(), { allowListen: true, now: DAY + 1000 });
    expect(new Set(q.map((c) => c.wordId))).toEqual(new Set([wid(3), wid(7)]));
  });

  it('苦手だけ returns cards with lapses, most lapses first', async () => {
    let t = DAY;
    for (const [i, misses] of [
      [1, 1],
      [2, 3],
    ] as const) {
      await answer(en2ja(i), true, t);
      for (let k = 0; k < misses; k++) {
        t += 5 * DAY;
        await answer(en2ja(i), true, t);
        t += 5 * DAY;
        await answer(en2ja(i), false, t);
      }
    }
    const data = await loadStudyData(t);
    const q = await planQueue({ kind: 'weak' }, data, await getSettings(), { allowListen: true, now: t });
    expect(q[0].id).toBe(en2ja(2));
    expect(q.map((c) => c.id)).toContain(en2ja(1));
  });

  it('苦手だけ also includes senses missed while still being learned (no lapses yet)', async () => {
    const t = DAY;
    await answer(en2ja(4), false, t);
    await answer(en2ja(4), false, t + 60_000);
    await answer(en2ja(5), false, t + 120_000);
    await answer(en2ja(6), true, t + 180_000);
    expect((await getDb().cards.get(en2ja(4)))!.lapses).toBe(0);
    const data = await loadStudyData(t + DAY);
    const q = await planQueue({ kind: 'weak' }, data, await getSettings(), { allowListen: true, now: t + DAY });
    expect(q.map((c) => c.id)).toEqual([en2ja(4), en2ja(5)]);
  });

  it('リスニングは音声が使えない端末では出ない', async () => {
    await answer(en2ja(0), true, DAY);
    const t = 3 * DAY;
    const data = await loadStudyData(t);
    const s = await getSettings();
    const withAudio = await planQueue({ kind: 'normal' }, data, s, { allowListen: true, now: t });
    const without = await planQueue({ kind: 'normal' }, data, s, { allowListen: false, now: t });
    expect(withAudio.some((c) => c.mode === 'listen')).toBe(true);
    expect(without.some((c) => c.mode === 'listen')).toBe(false);
  });

  it('an interrupted session can be resumed the same day only', async () => {
    await saveSessionState({ kind: 'quick', queue: [en2ja(4), en2ja(5)], answered: 3, wrong: 1, savedAt: 5 * DAY + 6 * 3600e3 });
    expect((await getSavedSession(5 * DAY + 8 * 3600e3))?.queue).toEqual([en2ja(4), en2ja(5)]);
    expect(await getSavedSession(7 * DAY)).toBeNull();
    const data = await loadStudyData(5 * DAY);
    const saved = (await getSavedSession(5 * DAY + 8 * 3600e3))!;
    const q = await planQueue({ kind: saved.kind, resume: saved }, data, await getSettings(), { allowListen: true });
    expect(q.map((c) => c.id)).toEqual([en2ja(4), en2ja(5)]);
    await clearSessionState();
    expect(await getSavedSession(5 * DAY + 8 * 3600e3)).toBeNull();
  });

  it('night cutoff: after the cutoff, no new cards are offered but reviews still are', async () => {
    await answer(en2ja(0), true, DAY);
    const late = new Date(2026, 0, 20, 23, 30).getTime();
    const s: Settings = { ...(await getSettings()), nightCutoff: '23:00' };
    const data = await loadStudyData(late);
    const q = await planQueue({ kind: 'normal' }, data, s, { allowListen: true, now: late });
    expect(q.length).toBeGreaterThan(0);
    expect(q.every((c) => c.state !== 0)).toBe(true);
  });
});

describe('night cutoff time window', () => {
  const at = (h: number, m = 0) => new Date(2026, 0, 20, h, m).getTime();
  it('covers cutoff → 4am, and is off when empty', () => {
    expect(isPastNightCutoff({ nightCutoff: '23:00' }, at(22, 59))).toBe(false);
    expect(isPastNightCutoff({ nightCutoff: '23:00' }, at(23, 0))).toBe(true);
    expect(isPastNightCutoff({ nightCutoff: '23:00' }, at(2, 0))).toBe(true);
    expect(isPastNightCutoff({ nightCutoff: '23:00' }, at(4, 0))).toBe(false);
    expect(isPastNightCutoff({ nightCutoff: '01:30' }, at(23, 0))).toBe(false);
    expect(isPastNightCutoff({ nightCutoff: '01:30' }, at(1, 45))).toBe(true);
    expect(isPastNightCutoff({ nightCutoff: '' }, at(2, 0))).toBe(false);
  });
});

describe('test mode', () => {
  it('draws only learned cards, and keeps a personal best per kind', async () => {
    await ensureSeed(SEED, 0);
    await answer(en2ja(0), true, DAY);
    await answer(en2ja(1), false, DAY);
    const data = await loadStudyData(DAY);
    const pool = await testPool(data, true);
    expect(pool.map((c) => c.id).sort()).toEqual([en2ja(0), en2ja(1)].sort());
    await saveTestRun({ kind: 'sudden-death', startedAt: 1, finishedAt: 2, score: 7, total: 8 });
    await saveTestRun({ kind: 'sudden-death', startedAt: 3, finishedAt: 4, score: 12, total: 13 });
    await saveTestRun({ kind: 'twenty', startedAt: 5, finishedAt: 6, score: 18, total: 20 });
    const sd = await testHistory('sudden-death');
    expect(sd.map((r) => r.score)).toEqual([12, 7]);
    expect(personalBest(sd)!.score).toBe(12);
  });

  it('questions without hints: no example sentence, no context variant', async () => {
    await ensureSeed(SEED, 0);
    const card = { ...(await getDb().cards.get(en2ja(0)))!, correctCount: 5 };
    const data = await loadStudyData(DAY);
    const pool = buildCandidatePool(data.words, data.senses.values());
    expect(buildQuestion(card, data, pool)!.variant).toBe('context');
    const q = buildQuestion(card, data, pool, Math.random, { noHints: true })!;
    expect(q.variant).toBe('standard');
    expect(q.showExample).toBe(false);
  });
});

describe('search', () => {
  it('ranks exact and prefix matches first and also finds Japanese meanings', async () => {
    const W = (id: string, headword: string, rank: number): Word => ({
      id, headword, rank, pos: 'verb', tags: [], source: 'builtin', createdAt: 0, updatedAt: 0, deleted: 0,
    });
    const words = [W('1', 'account for', 500), W('2', 'account', 900), W('3', 'accountant', 3000), W('4', 'count', 100)];
    const senses = new Map([['4', [{ id: 's', wordId: '4', order: 0, meaning: '数える', updatedAt: 0, deleted: 0 as const }]]]);
    expect(searchWords('account', [...words], senses).map((h) => h.word.headword)).toEqual([
      'account',
      'account for',
      'accountant',
    ]);
    expect(searchWords('数え', [...words], senses).map((h) => h.word.headword)).toEqual(['count']);
    expect(searchWords('  ', [...words], senses)).toEqual([]);
  });
});

describe('stats', () => {
  const log = (p: Partial<ReviewLog>): ReviewLog =>
    ({
      id: Math.random().toString(36),
      cardId: 'c',
      senseId: 's',
      wordId: 'w',
      mode: 'en2ja',
      reviewedAt: 0,
      rating: 3,
      responseMs: 1,
      chosen: '',
      correct: true,
      wasNew: false,
      variant: 'standard',
      stateBefore: 2,
      stabilityAfter: 1,
      difficultyAfter: 1,
      scheduledDays: 1,
      updatedAt: 0,
      deleted: 0,
      ...p,
    }) as ReviewLog;

  it('counts periods, retention by mode, maturity and the due forecast without double counting amendments', () => {
    const now = new Date(2026, 5, 10, 12).getTime();
    const a = log({ reviewedAt: now - 1000, correct: true });
    const amended = log({ reviewedAt: now - 1000, correct: true, rating: 4, supersedes: a.id });
    const logs = [
      a,
      amended,
      log({ reviewedAt: now - 2 * DAY, correct: false, mode: 'ja2en' }),
      log({ reviewedAt: now - 2 * DAY, correct: true, mode: 'listen' }),
      log({ reviewedAt: now - 3 * DAY, correct: true, variant: 'context' }),
      log({ reviewedAt: now - 20 * DAY, correct: true, stateBefore: 0, wasNew: true }),
      log({ reviewedAt: now - 60 * DAY, correct: true }),
    ];
    const card = (p: Partial<Card>) => ({ mode: 'en2ja', state: 2, scheduledDays: 5, due: now, deleted: 0, ...p }) as Card;
    const cards = [
      card({ state: 0 }),
      card({ state: 1 }),
      card({ state: 2, scheduledDays: 3, due: now - 5 * DAY }),
      card({ state: 2, scheduledDays: 40, due: now + 3 * DAY }),
      card({ mode: 'ja2en', state: 2, due: now + 30 * DAY }),
    ];
    const s = computeStats(logs, cards, now);
    expect(s.today.reviews).toBe(1);
    expect(s.week.reviews).toBe(4);
    expect(s.week.accuracy).toBeCloseTo(3 / 4);
    expect(s.month.reviews).toBe(5);
    expect(s.daily).toHaveLength(30);
    expect(s.daily[29].reviews).toBe(1);
    expect(s.retention.ja2en.accuracy).toBe(0);
    expect(s.retention.listen.accuracy).toBe(1);
    expect(s.retention.context.reviews).toBe(1);
    expect(s.retention.en2ja.reviews).toBe(1); // 新規（stateBefore 0）と文脈は別
    expect(s.maturity).toEqual({ new: 1, learning: 1, young: 1, mature: 1 });
    expect(s.forecast).toHaveLength(14);
    // 今日: 期日超過 1 + 今日 1（学習中）+ 新規以外の今日期日
    expect(s.forecast[0].due).toBe(2);
    expect(s.forecast[3].due).toBe(1);
  });
});

describe('voice choice', () => {
  it('prefers en-US and higher quality voices, never non-English', () => {
    const v = (name: string, lang: string, localService = true) => ({ name, lang, localService, default: false, voiceURI: name }) as SpeechSynthesisVoice;
    expect(rankVoice(v('Kyoko', 'ja-JP'))).toBe(-1);
    const best = pickVoice([v('Kyoko', 'ja-JP'), v('Daniel', 'en-GB'), v('Fred', 'en-US'), v('Google US English', 'en-US', false)]);
    expect(best?.name).toBe('Google US English');
    expect(pickVoice([v('Kyoko', 'ja-JP')])).toBeNull();
  });
});

describe('chunked first-run seeding', () => {
  it('seeds in level-then-rank order chunk by chunk, marks the version only at the end, and resumes after an interruption', async () => {
    const mixed: SeedFile = {
      version: 1,
      words: [word('late', 5, ['遅い'], 'B2'), ...SEED.words.slice(0, 5), word('early', 999, ['早い'], 'B1')],
    };
    const progress: number[] = [];
    const firstChunkWords: string[][] = [];
    await ensureSeed(mixed, 0, {
      chunk: 3,
      onProgress: (done) => {
        progress.push(done);
        if (progress.length === 1) void getDb().words.toArray().then((ws) => firstChunkWords.push(ws.map((w) => w.headword).sort()));
      },
    });
    expect(progress).toEqual([3, 6, 7]);
    // B1 が先（頻度順）、B2 の late は最後の区切り
    expect(firstChunkWords[0]).toEqual(['word00', 'word01', 'word02']);
    expect((await getDb().meta.get('seedVersion'))?.value).toBe(1);
    const counts = async () => [await getDb().words.count(), await getDb().senses.count(), await getDb().cards.count()];
    const chunked = await counts();

    // 一括で入れた場合と同じ結果
    setDb(new AppDB(`p3-${n++}`));
    await ensureSeed(mixed, 0, { chunk: 1000 });
    expect(await counts()).toEqual(chunked);

    // 途中で止まった（版が記録されていない）→ 次回の起動でやり直して完成する。学習記録は保たれる
    setDb(new AppDB(`p3-${n++}`));
    await ensureSeed({ ...mixed, words: mixed.words.slice(0, 2) }, 0, { chunk: 1 });
    await getDb().meta.delete('seedVersion');
    const studied = await answer(cardId(builtinSenseId(builtinWordId('word00'), 0), 'en2ja'), true, DAY);
    await ensureSeed(mixed, 0, { chunk: 3 });
    expect(await counts()).toEqual(chunked);
    expect((await getDb().cards.get(studied.id))!.lastReview).toBe(studied.lastReview);
  });
});
