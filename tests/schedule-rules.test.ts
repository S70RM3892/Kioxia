import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { amendReview, buildTodayQueue, countDue, ensureSeed, getHomeStats, getSettings, loadStudyData, recordReview, saveSettings, type SeedFile } from '../src/db/repo';
import { countToday } from '../src/lib/logs';
import { flagForRecheck } from '../src/db/extras';
import { builtinSenseId, builtinWordId, cardId } from '../src/lib/ids';
import { dayStart, isDue, isPracticeAnswer } from '../src/lib/session';
import type { Card, CardMode } from '../src/db/types';

const DAY = 24 * 3600 * 1000;
const MIN = 60_000;
let n = 0;
beforeEach(() => setDb(new AppDB(`rules-${n++}`)));

const SEED: SeedFile = {
  version: 1,
  words: ['alpha', 'beta', 'gamma'].map((headword, i) => ({
    headword,
    pos: 'noun' as const,
    level: 'B1' as const,
    rank: 100 + i,
    senses: [{ meaning: `意味${i}`, exampleEn: `A {{${headword}}} here.`, exampleJa: '訳' }],
  })),
};
const sense = (w: string) => builtinSenseId(builtinWordId(w), 0);
const cid = (w: string, mode: CardMode) => cardId(sense(w), mode);
const get = async (id: string) => (await getDb().cards.get(id))!;
async function answer(id: string, correct: boolean, at: number): Promise<Card> {
  return (await recordReview({ card: await get(id), correct, chosen: 'x', responseMs: 500, desiredRetention: 0.9, now: at })).card;
}
/** 一発正解で復習段階へ（Easy。10 分後の確認は無い） */
async function graduate(id: string, at: number): Promise<Card> {
  const c = await answer(id, true, at);
  expect(c.state).toBe(2);
  return c;
}
const MODES: CardMode[] = ['en2ja', 'ja2en', 'cloze', 'listen'];
const formats = async (w: string) => Promise.all(MODES.map((m) => get(cid(w, m))));

describe('期日は日単位（復習段階）', () => {
  const evening = new Date(2026, 5, 10, 21, 0).getTime();
  it('今日のうちに期日が来る復習カードは、時刻を待たずに出る', () => {
    const morning = new Date(2026, 5, 10, 7, 0).getTime();
    expect(isDue({ state: 2, due: evening }, morning)).toBe(true);
    // 明日（午前 4 時以降）の期日は出ない。午前 4 時より前は今日の続き
    expect(isDue({ state: 2, due: new Date(2026, 5, 11, 3, 59).getTime() }, morning)).toBe(true);
    expect(isDue({ state: 2, due: new Date(2026, 5, 11, 4, 0).getTime() }, morning)).toBe(false);
    expect(isDue({ state: 0, due: 0 }, morning)).toBe(false);
  });
  it('覚え始め・覚え直しの段階は時刻どおり', () => {
    const now = evening - 5 * MIN;
    expect(isDue({ state: 1, due: evening }, now)).toBe(false);
    expect(isDue({ state: 3, due: evening }, now)).toBe(false);
    expect(isDue({ state: 3, due: evening }, evening)).toBe(true);
  });
  it('夜に解いたカードが、2 日後の朝の学習に出る', async () => {
    const t0 = new Date(2026, 5, 10, 21, 0).getTime();
    await ensureSeed(SEED, 0);
    const c = await graduate(cid('alpha', 'en2ja'), t0);
    expect(c.state).toBe(2);
    const dueDayMorning = dayStart(c.due) + 3 * 3600 * 1000; // 期日の日の朝 7 時
    expect(dueDayMorning).toBeLessThan(c.due);
    const s = await getSettings();
    // 出る形式は持ち回りなので、語義で確かめる
    const reviewOf = (q: Card[]) => q.filter((x) => x.senseId === c.senseId && x.state === 2);
    expect(reviewOf(buildTodayQueue(await loadStudyData(dueDayMorning), s, dueDayMorning))).toHaveLength(1);
    const dayBefore = dueDayMorning - DAY;
    expect(reviewOf(buildTodayQueue(await loadStudyData(dayBefore), s, dayBefore))).toHaveLength(0);
  });
});

describe('間違えた直後の出し直しは記録しない', () => {
  it('覚え直しの時刻より 1 分以上早い解答は確認だけ', async () => {
    const t0 = 100 * DAY;
    await ensureSeed(SEED, 0);
    const id = cid('alpha', 'en2ja');
    const mature = await graduate(id, t0);
    const lapsed = await answer(id, false, mature.due);
    expect(lapsed.state).toBe(3);
    expect(isPracticeAnswer(lapsed, mature.due + 30_000)).toBe(true); // 30 秒後の出し直し
    expect(isPracticeAnswer(lapsed, lapsed.due)).toBe(false); // 10 分後は本番
    expect(isPracticeAnswer(lapsed, lapsed.due - 30_000)).toBe(false);
  });
  it('新規で間違えたカード（1 分の段階）の出し直しは今までどおり記録する', async () => {
    await ensureSeed(SEED, 0);
    const wrong = await answer(cid('alpha', 'en2ja'), false, 100 * DAY);
    expect(wrong.state).toBe(1);
    expect(isPracticeAnswer(wrong, 100 * DAY + 20_000)).toBe(false);
    expect(isPracticeAnswer({ state: 2, due: 200 * DAY }, 100 * DAY)).toBe(false);
  });
});

describe('同じ語義の別形式は 1 つの日程で持ち回り', () => {
  it('一発正解で復習段階に入ると、まだ始めていない形式にも同じ記憶の状態が写る', async () => {
    const t0 = 100 * DAY + 12 * 3600 * 1000;
    await ensureSeed(SEED, 0);
    const untouched = await formats('beta');
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    expect((await getDb().reviewLogs.toArray()).map((l) => l.rating)).toEqual([4]);
    for (const c of await formats('alpha')) {
      expect([c.state, c.due, c.stability, c.difficulty, c.lastReview]).toEqual([2, a.due, a.stability, a.difficulty, t0]);
    }
    // 正解回数・出した時刻・初めて正解した時刻は、実際に出したカードだけ
    const sibs = (await formats('alpha')).filter((c) => c.mode !== 'en2ja');
    expect(sibs.map((c) => [c.correctCount, c.firstCorrectAt, c.shownAt])).toEqual(sibs.map(() => [0, null, undefined]));
    expect([a.correctCount, a.firstCorrectAt, a.shownAt]).toEqual([1, t0, t0]);
    expect(await formats('beta')).toEqual(untouched); // ほかの語は関係ない
  });

  it('間違えてから覚えたカードは、復習段階に入った時点できょうだいに写る（それまでは写らない）', async () => {
    const t0 = 100 * DAY;
    await ensureSeed(SEED, 0);
    const id = cid('alpha', 'en2ja');
    const wrong = await answer(id, false, t0);
    expect(wrong.state).toBe(1);
    expect((await get(cid('alpha', 'ja2en'))).state).toBe(0);
    // 覚え始めの手順は 1 段: 間違えたあと 1 回正解すれば復習段階へ（10 分後の再確認はない）
    const c = await answer(id, true, t0 + MIN);
    expect(c.state).toBe(2);
    expect(c.due - (t0 + MIN)).toBeGreaterThanOrEqual(DAY - 1000);
    expect((await get(cid('alpha', 'ja2en'))).due).toBe(c.due);
    expect((await get(cid('alpha', 'ja2en'))).state).toBe(2);
  });

  it('復習段階のカードに正解すると、復習段階のきょうだいにも同じ復習が映る（記録・正解回数は増えない）', async () => {
    const t0 = 100 * DAY + 12 * 3600 * 1000;
    await ensureSeed(SEED, 0);
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    const other = await graduate(cid('beta', 'en2ja'), t0);
    const before = await get(cid('alpha', 'ja2en'));
    const logs = await getDb().reviewLogs.count();
    const t = a.due;
    const a1 = await answer(a.id, true, t);
    const b1 = await get(cid('alpha', 'ja2en'));
    expect(b1.lastReview).toBe(t);
    expect(b1.stability).toBeGreaterThan(before.stability);
    expect(b1.due).toBeGreaterThan(t + 5 * DAY);
    expect(b1.correctCount).toBe(0);
    expect(b1.shownAt).toBeUndefined(); // 実際に出したのは英→日だけ
    expect(a1.shownAt).toBe(t);
    expect(await getDb().reviewLogs.count()).toBe(logs + 1);
    expect(await get(other.id)).toEqual(other); // ほかの語は関係ない
  });

  it('間違えた形式はそれ自身で確かめ直すまで、きょうだいの正解では進まない。戻ったらきょうだいの期日をそろえる', async () => {
    const t0 = 100 * DAY + 12 * 3600 * 1000;
    await ensureSeed(SEED, 0);
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    const bId = cid('alpha', 'ja2en');
    const t = a.due;
    const lapsed = await answer(bId, false, t);
    expect(lapsed.recheck).toBe(1);
    expect(lapsed.state).toBe(3);
    expect(await get(a.id)).toEqual(a); // 不正解は映さない
    // 印がついている間は、きょうだいの正解が映らない
    const frozen = await get(bId);
    const a1 = await answer(a.id, true, t + 1000);
    expect(await get(bId)).toEqual(frozen);
    // 自分で正解して復習段階に戻る → 印が外れる。きょうだいは記憶の強さはそのまま、期日が戻ったカードより前にならない
    const early = { ...(await get(cid('alpha', 'cloze'))), due: t + 2000 };
    await getDb().cards.put(early);
    const back = await answer(bId, true, lapsed.due);
    expect(back.state).toBe(2);
    expect(back.recheck).toBeUndefined();
    const cloze = await get(cid('alpha', 'cloze'));
    expect(cloze.due).toBe(back.due);
    expect([cloze.stability, cloze.lastReview]).toEqual([early.stability, early.lastReview]);
    expect((await get(a.id)).due).toBe(a1.due); // すでに先のきょうだいは動かさない
    expect(a1.due).toBeGreaterThan(back.due);
  });

  it('期日が来た語義は 1 問だけ、いちばん長く出していない形式で出る（4 回で全形式を一巡）', async () => {
    const t0 = new Date(2026, 5, 10, 12).getTime();
    await ensureSeed(SEED, 0);
    const s = await getSettings();
    await graduate(cid('alpha', 'en2ja'), t0);
    const seen: CardMode[] = ['en2ja'];
    for (let round = 0; round < 4; round++) {
      const now = Math.min(...(await formats('alpha')).map((c) => c.due));
      const q = buildTodayQueue(await loadStudyData(now), s, now).filter((c) => c.senseId === sense('alpha'));
      expect(q).toHaveLength(1);
      // 音声が使えない端末では、リスニングを代わりに立てない（語義は別の形式で出る）
      const silent = buildTodayQueue(await loadStudyData(now), s, now, { allowListen: false }).filter((c) => c.senseId === sense('alpha'));
      expect(silent).toHaveLength(1);
      expect(silent[0].mode).not.toBe('listen');
      seen.push(q[0].mode);
      await answer(q[0].id, true, now);
    }
    expect([...seen.slice(0, 4)].sort()).toEqual([...MODES].sort()); // 4 回で 4 形式
    expect(seen[4]).toBe('en2ja'); // 5 回目は最初の形式に戻る
  });
});

describe('テストで外したカード', () => {
  it('記憶の状態は変えず、期日だけ今に前倒しする', async () => {
    const t0 = 100 * DAY;
    await ensureSeed(SEED, 0);
    const c = await graduate(cid('alpha', 'en2ja'), t0);
    const now = t0 + 3600 * 1000;
    await flagForRecheck(c.id, now);
    const after = await get(c.id);
    expect(after.due).toBe(now);
    expect([after.state, after.stability, after.lapses, after.reps]).toEqual([c.state, c.stability, c.lapses, c.reps]);
    expect(await getDb().reviewLogs.count()).toBe(1);
    // 新規カードには何もしない
    const fresh = await get(cid('gamma', 'en2ja'));
    await flagForRecheck(fresh.id, now);
    expect(await get(fresh.id)).toEqual(fresh);
  });
});

describe('正解で期日の近いきょうだいも進める（クレジット）', () => {
  const t0 = new Date(2026, 5, 10, 12).getTime();
  async function setup() {
    await ensureSeed(SEED, 0);
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    return { a, at: a.due };
  }

  it('正解: 期日が来ている・近いきょうだいは同じ評価で進み、期日がそろう。記録は 1 件だけ（解答数に数えない）', async () => {
    const { a, at } = await setup();
    const far = { ...(await get(cid('alpha', 'listen'))), due: at + 10 * DAY };
    await getDb().cards.put(far);
    const before = await get(cid('alpha', 'ja2en'));
    const logs = await getDb().reviewLogs.count();
    const r = await recordReview({ card: await get(a.id), correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: at });
    const ja = await get(cid('alpha', 'ja2en'));
    const cloze = await get(cid('alpha', 'cloze'));
    for (const c of [ja, cloze]) {
      expect([c.lastReview, c.due, c.updatedAt]).toEqual([at, r.card.due, at]);
      expect(c.stability).toBeGreaterThan(before.stability);
      expect([c.correctCount, c.shownAt]).toEqual([0, undefined]);
    }
    // 期日の遠いきょうだいは記憶の状態を変えない
    const listen = await get(far.id);
    expect([listen.stability, listen.lastReview, listen.reps]).toEqual([far.stability, far.lastReview, far.reps]);
    expect(await getDb().reviewLogs.count()).toBe(logs + 1);
    const today = countToday(await getDb().reviewLogs.where('reviewedAt').aboveOrEqual(at - 1).toArray());
    expect(today.answers).toBe(1);
    expect([...(today.answeredSenses.get(sense('alpha')) ?? [])]).toEqual([a.id]);
    // 次の期日まで、この語義は出ない
    const s = await getSettings();
    const next = at + DAY;
    expect(buildTodayQueue(await loadStudyData(next), s, next).filter((c) => c.senseId === sense('alpha'))).toHaveLength(0);
  });

  it('不正解: きょうだいの日程には触れず、今日はほかの形式も出さない', async () => {
    const { a, at } = await setup();
    const sibs = await Promise.all((['ja2en', 'cloze', 'listen'] as CardMode[]).map((m) => get(cid('alpha', m))));
    await answer(a.id, false, at);
    for (const c of sibs) expect(await get(c.id)).toEqual(c);
    const s = await getSettings();
    const later = at + 30 * MIN;
    const q = buildTodayQueue(await loadStudyData(later), s, later).filter((c) => c.senseId === sense('alpha'));
    // 出るのは覚え直し中の英→日だけ
    expect(q.map((c) => [c.mode, c.state])).toEqual([['en2ja', 3]]);
  });

  it('評価を「簡単」に訂正すると、きょうだいに映した復習も付け直す', async () => {
    const { a, at } = await setup();
    const r = await recordReview({ card: await get(a.id), correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: at });
    const good = await get(cid('alpha', 'ja2en'));
    const amended = await amendReview(r, 'easy', 0.9, at + 5000);
    const easy = await get(cid('alpha', 'ja2en'));
    expect(amended.card.due).toBeGreaterThan(r.card.due);
    expect(easy.due).toBe(amended.card.due);
    expect(easy.stability).toBeGreaterThan(good.stability);
    expect(easy.updatedAt).toBe(at + 5000);
  });

  it('選んでいない形式は出さない。ホームの「復習 n」は出る数（語義の数）と同じ', async () => {
    await ensureSeed(SEED, 0);
    await saveSettings({ quizModes: ['en2ja', 'ja2en'] });
    const s = await getSettings();
    for (const w of ['alpha', 'beta', 'gamma']) await graduate(cid(w, 'en2ja'), t0);
    const seen: CardMode[] = [];
    for (let round = 0; round < 4; round++) {
      const now = Math.min(...(await formats('alpha')).map((c) => c.due));
      const data = await loadStudyData(now);
      const q = buildTodayQueue(data, { ...s, studyMix: 'review' }, now).filter((c) => c.state !== 0);
      expect(q).toHaveLength(3); // 3 語義 × 1 問（4 形式あっても）
      expect(countDue(data, s, now)).toBe(3);
      expect((await getHomeStats(s, now)).due).toBe(3);
      for (const c of q) {
        expect(['en2ja', 'ja2en']).toContain(c.mode);
        if (c.senseId === sense('alpha')) seen.push(c.mode);
        await answer(c.id, true, now);
      }
      // 答えたあとは、今日はもう出ない
      expect(countDue(await loadStudyData(now + 1000), s, now + 1000)).toBe(0);
    }
    expect(seen).toEqual(['ja2en', 'en2ja', 'ja2en', 'en2ja']); // 選んだ 2 形式を交互に
  });
});
