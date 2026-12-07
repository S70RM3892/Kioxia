import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { ensureSeed, getHomeStats, getSettings, isReviewsOnlyLimit, loadStudyData, recordReview, refreshStudyData, STREAM_BATCH, type SeedFile, type StudyData } from '../src/db/repo';
import {
  isPastNightCutoff,
  personalBest,
  planQueue,
  saveTestRun,
  setTriage,
  testHistory,
  testPool,
  toggleStar,
  triageCandidates,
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
  it('"知ってる" is verified first in the next stream, ahead of new senses; a correct answer graduates with Easy', async () => {
    await ensureSeed(SEED, 0);
    const t0 = 10 * DAY;
    const cands = await triageCandidates(5);
    expect(cands.map((c) => c.headword)).toEqual(['word00', 'word01', 'word02', 'word03', 'word04']);
    await setTriage(cands[0].card.id, 'known');
    await setTriage(cands[1].card.id, 'known');
    // 仕分け済みは候補から消える
    expect((await triageCandidates(5)).map((c) => c.headword)).not.toContain('word00');

    // 目安 1 でも 1 回の補充分が出る（目安は止めない）。確認問題が新しい語義より先、確認する語の新しい語義は重ねない
    // （目安 0 は「復習だけ」の意味なので別のテスト）
    const settings: Settings = { ...(await getSettings()), dailyNewLimit: 1 };
    const data = await loadStudyData(t0);
    const q = await planQueue({ kind: 'normal' }, data, settings, { allowListen: true, now: t0 });
    expect(q.slice(0, 2).map((c) => c.id).sort()).toEqual([en2ja(0), en2ja(1)].sort());
    expect(q.slice(2)).toHaveLength(STREAM_BATCH);
    expect(q.slice(2).some((c) => c.wordId === wid(0) || c.wordId === wid(1))).toBe(false);

    const verified = await answer(en2ja(0), true, t0);
    const normal = await (async () => {
      await getDb().cards.update(en2ja(5), {});
      return answer(en2ja(5), true, t0);
    })();
    expect(verified.triage).toBeUndefined();
    // 確認問題に正解 → Easy で復習段階へ。仕分けていない語も、一発正解なら同じ扱い（知っている語に時間を使わない）
    expect(verified.state).toBe(2);
    expect(verified.scheduledDays).toBeGreaterThanOrEqual(5);
    expect(normal.state).toBe(2);
    expect(normal.scheduledDays).toBeGreaterThanOrEqual(5);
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
    expect(q.map((c) => c.id)).toContain(en2ja(20)); // 頻度順では 10 番目に入らない語
    // 目安（3）ではなく、1 回の補充分が出る
    expect(q).toHaveLength(STREAM_BATCH);
  });
});

describe('daily new limit 0 = reviews only', () => {
  it('stops new senses but keeps due reviews (one question per sense); any other limit gives a full batch', async () => {
    await ensureSeed(SEED, 0);
    for (let i = 0; i < 3; i++) await answer(en2ja(i), true, DAY);
    const later = 40 * DAY;
    const data = await loadStudyData(later);
    const base = await getSettings();
    const zero = await planQueue({ kind: 'normal' }, data, { ...base, dailyNewLimit: 0 }, { allowListen: true, now: later });
    expect(zero.length).toBeGreaterThan(0);
    expect(zero.every((c) => c.state !== 0)).toBe(true);
    // 復習は 1 語義 1 問。形式は持ち回りなので、英→日とは限らない
    expect(zero.map((c) => c.senseId).sort()).toEqual([0, 1, 2].map((i) => builtinSenseId(wid(i), 0)).sort());
    expect(isReviewsOnlyLimit({ dailyNewLimit: 0 })).toBe(true);
    expect(isReviewsOnlyLimit({ dailyNewLimit: 1 })).toBe(false);

    const one = await planQueue({ kind: 'normal' }, data, { ...base, dailyNewLimit: 1 }, { allowListen: true, now: later });
    expect(one.filter((c) => c.state === 0 && c.mode === 'en2ja')).toHaveLength(STREAM_BATCH);
  });

  it('nothing to study when there are no due reviews (home shows no study button)', async () => {
    await ensureSeed(SEED, 0);
    const settings: Settings = { ...(await getSettings()), dailyNewLimit: 0 };
    expect((await getHomeStats(settings, DAY)).canStudy).toBe(false);
    expect((await getHomeStats({ ...settings, dailyNewLimit: 5 }, DAY)).canStudy).toBe(true);
  });
});

describe('session kinds', () => {
  beforeEach(async () => {
    await ensureSeed(SEED, 0);
  });

  it('the stream starts with all due reviews, then one batch of new senses', async () => {
    for (let i = 0; i < 12; i++) await answer(en2ja(i), true, DAY);
    const later = 40 * DAY;
    const data = await loadStudyData(later);
    const q = await planQueue({ kind: 'normal' }, data, await getSettings(), { allowListen: true, now: later });
    // 復習が先（同じ単語が隣り合わないように並べ替える範囲で）
    expect(q[0].state).not.toBe(0);
    expect(q.slice(0, 10).every((c) => c.state !== 0)).toBe(true);
    expect(q.filter((c) => c.state !== 0)).toHaveLength(12);
    expect(q.filter((c) => c.state === 0 && c.mode === 'en2ja')).toHaveLength(STREAM_BATCH);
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

  it('リスニングは音声が使えない端末では出ない（復習の形式の持ち回りでも代わりに立てない）', async () => {
    const sense = builtinSenseId(wid(0), 0);
    const s = await getSettings();
    // 一発正解で全形式が同じ日程に乗る。以後、期日のたびに「いちばん長く出していない形式」で出る
    await answer(en2ja(0), true, DAY);
    const seen: string[] = [];
    for (let round = 0; round < 6 && !seen.includes('listen'); round++) {
      const mineCards = (await getDb().cards.where('senseId').equals(sense).toArray()).filter((c) => !c.deleted && c.state === 2);
      const t = Math.min(...mineCards.map((c) => c.due));
      const data = await loadStudyData(t);
      const withAudio = await planQueue({ kind: 'normal' }, data, s, { allowListen: true, now: t });
      const without = await planQueue({ kind: 'normal' }, data, s, { allowListen: false, now: t });
      expect(without.some((c) => c.mode === 'listen')).toBe(false);
      expect(without.filter((c) => c.senseId === sense)).toHaveLength(1); // 語義そのものは別の形式で出る
      const mine = withAudio.filter((c) => c.senseId === sense);
      expect(mine).toHaveLength(1);
      seen.push(mine[0].mode);
      await answer(mine[0].id, true, t);
    }
    expect(seen).toContain('listen');
    expect(new Set(seen).size).toBe(seen.length); // 同じ形式が続かない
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

/**
 * 学習の流れを最後まで回す（Study 画面と同じ手順: まとまりを解き、残り少なくなったら補充）。
 * 正解・不正解は answerOf で決める。不正解のカードはセッション内で後に出し直す。
 */
async function runStream(
  settings: Settings,
  start: number,
  answerOf: (c: Card, k: number) => boolean,
  maxAnswers = 500,
): Promise<{ shown: Card[]; refills: number; end: number }> {
  let now = start;
  const base: StudyData = await loadStudyData(now);
  let data = base;
  let queue: Card[] = await planQueue({ kind: 'normal' }, data, settings, { allowListen: true, now });
  const shown: Card[] = [];
  let refills = 0;
  while (shown.length < maxAnswers) {
    if (queue.length <= 2) {
      data = await refreshStudyData(base, now);
      const more = await planQueue({ kind: 'normal' }, data, settings, { allowListen: true, now, queued: queue });
      const ids = new Set(queue.map((c) => c.id));
      expect(more.some((c) => ids.has(c.id))).toBe(false); // 重複しない
      queue = [...queue, ...more];
      refills++;
      if (queue.length === 0) break; // 本当に何もない → 終わり
    }
    const cur = (await getDb().cards.get(queue[0].id))!;
    const ok = answerOf(cur, shown.length);
    shown.push(cur);
    await answer(cur.id, ok, now);
    queue = ok ? queue.slice(1) : [...queue.slice(1, 4), cur, ...queue.slice(4)];
    now += 1000;
  }
  return { shown, refills, end: now };
}

describe('endless study stream', () => {
  beforeEach(async () => {
    await ensureSeed(SEED, 0);
  });

  it('keeps introducing new senses past the daily guide, one new sense per word per day, then ends when nothing is left', async () => {
    const settings: Settings = { ...(await getSettings()), dailyNewLimit: 3 };
    const t0 = new Date(2026, 0, 20, 10).getTime();
    const { shown, refills } = await runStream(settings, t0, () => true);
    const introduced = shown.filter((c) => c.state === 0 && c.mode === 'en2ja');
    // 目安（3）で止まらず、今日導入できる 30 語すべて（1 単語 1 語義）まで続く
    expect(introduced).toHaveLength(30);
    expect(new Set(introduced.map((c) => c.wordId)).size).toBe(30);
    expect(introduced.every((c) => c.senseId === builtinSenseId(c.wordId, 0))).toBe(true);
    expect(refills).toBeGreaterThan(2);
    // 日→英などは翌日以降なので今日は出ない
    expect(shown.every((c) => c.mode === 'en2ja')).toBe(true);
  });

  it('wrong cards come back in the stream, and become due reviews in later refills', async () => {
    const settings = await getSettings();
    const t0 = new Date(2026, 0, 20, 10).getTime();
    // 最初に出た語だけ 1 回間違える
    let firstId: string | null = null;
    const { shown } = await runStream(settings, t0, (c) => {
      firstId ??= c.id;
      return !(c.id === firstId && c.state === 0);
    }, 60);
    expect(shown.filter((c) => c.id === firstId).length).toBeGreaterThanOrEqual(2);
  });

  it('second senses wait 3 days; other formats never appear as new cards', async () => {
    const settings = await getSettings();
    const t0 = new Date(2026, 0, 20, 10).getTime();
    await runStream(settings, t0, () => true);
    // 翌日・翌々日: 一発正解した語は復習がまだ先、次の語義も間を空けるので、何も出ない
    for (const d of [21, 22]) {
      const { shown } = await runStream(settings, new Date(2026, 0, d, 10).getTime(), () => true, 200);
      expect(shown).toHaveLength(0);
    }
    // 3 日後: 2 つ目の語義が出る
    const { shown } = await runStream(settings, new Date(2026, 0, 23, 10).getTime(), () => true, 200);
    const sensesByMode = new Map<string, Set<string>>();
    for (const c of shown) {
      if (!sensesByMode.has(c.senseId)) sensesByMode.set(c.senseId, new Set());
      sensesByMode.get(c.senseId)!.add(c.mode);
    }
    // 同じ語義を 1 日に 2 つ以上の形式では出さない
    expect([...sensesByMode.values()].every((m) => m.size === 1)).toBe(true);
    const newCards = shown.filter((c) => c.state === 0);
    expect(newCards.every((c) => c.mode === 'en2ja')).toBe(true); // 新規として出るのは英→日だけ
    expect(newCards.length).toBe(30);
    expect(newCards.every((c) => c.senseId === builtinSenseId(c.wordId, 1))).toBe(true);
  });

  it('after the night cutoff the stream offers reviews only and ends when they run out', async () => {
    for (let i = 0; i < 5; i++) await answer(en2ja(i), true, DAY);
    const late = new Date(2026, 0, 20, 23, 30).getTime();
    const settings: Settings = { ...(await getSettings()), nightCutoff: '23:00' };
    const { shown, refills } = await runStream(settings, late, () => true);
    expect(shown).toHaveLength(5);
    expect(shown.every((c) => c.state !== 0)).toBe(true);
    expect(refills).toBeGreaterThanOrEqual(1);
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
    // 正解した語義は全形式が同じ日程に乗るが、テストでは 1 語義 1 問。間違えた語義は英→日（学習中）
    const s0 = builtinSenseId(wid(0), 0);
    expect(pool.map((c) => c.senseId).sort()).toEqual([s0, builtinSenseId(wid(1), 0)].sort());
    expect((await testPool(data, false)).some((c) => c.mode === 'listen')).toBe(false);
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
    let k = 0;
    const card = (p: Partial<Card>) => ({ senseId: `s${k++}`, mode: 'en2ja', state: 2, scheduledDays: 5, due: now, deleted: 0, ...p }) as Card;
    const cards = [
      card({ state: 0 }),
      card({ state: 1 }),
      card({ state: 2, scheduledDays: 3, due: now - 5 * DAY }),
      card({ senseId: 'shared', state: 2, scheduledDays: 40, due: now + 3 * DAY }),
      card({ mode: 'ja2en', state: 2, due: now + 30 * DAY }),
      // 同じ語義の別形式は持ち回りで 1 問: 期日予報では早い方の 1 回だけ数える（語義の状態は英→日だけで数える）
      card({ senseId: 'shared', mode: 'cloze', state: 2, scheduledDays: 40, due: now + 3 * DAY }),
      card({ senseId: 'shared', mode: 'listen', state: 2, scheduledDays: 40, due: now + 5 * DAY }),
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
    expect(s.forecast[5].due).toBe(0);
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
