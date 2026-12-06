import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { buildTodayQueue, ensureSeed, getSettings, loadStudyData, recordReview, type SeedFile } from '../src/db/repo';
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
/** 2 回正解して復習段階へ */
async function graduate(id: string, at: number): Promise<Card> {
  await answer(id, true, at);
  return answer(id, true, at + 11 * MIN);
}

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
    const q = buildTodayQueue(await loadStudyData(dueDayMorning), s, dueDayMorning);
    expect(q.some((x) => x.id === c.id)).toBe(true);
    const dayBefore = dueDayMorning - DAY;
    expect(buildTodayQueue(await loadStudyData(dayBefore), s, dayBefore).some((x) => x.id === c.id)).toBe(false);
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
  it('復習段階のカードに正解すると、復習段階のきょうだいにも同じ復習が映る（記録・正解回数は増えない）', async () => {
    const t0 = 100 * DAY + 12 * 3600 * 1000;
    await ensureSeed(SEED, 0);
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    const b = await graduate(cid('alpha', 'ja2en'), t0 + DAY);
    const other = await graduate(cid('beta', 'en2ja'), t0);
    const logs = await getDb().reviewLogs.count();
    const t = Math.max(a.due, b.due);
    const a1 = await answer(a.id, true, t);
    const b1 = await get(b.id);
    expect(b1.lastReview).toBe(t);
    expect(b1.stability).toBeGreaterThan(b.stability);
    expect(b1.due).toBeGreaterThan(t + 5 * DAY);
    expect(b1.correctCount).toBe(b.correctCount);
    expect(b1.shownAt).toBe(b.shownAt); // 実際に出したのは英→日だけ
    expect(a1.shownAt).toBe(t);
    expect(await getDb().reviewLogs.count()).toBe(logs + 1);
    expect(await get(other.id)).toEqual(other); // ほかの語は関係ない
    expect((await get(cid('alpha', 'cloze'))).state).toBe(0); // まだ始めていない形式には映さない
  });

  it('間違えた形式はそれ自身で確かめ直すまで、きょうだいの正解では進まない', async () => {
    const t0 = 100 * DAY + 12 * 3600 * 1000;
    await ensureSeed(SEED, 0);
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    const b = await graduate(cid('alpha', 'ja2en'), t0 + DAY);
    const t = Math.max(a.due, b.due);
    const lapsed = await answer(b.id, false, t);
    expect(lapsed.recheck).toBe(1);
    expect((await get(a.id)).due).toBe(a.due); // 不正解は映さない
    const back = await answer(b.id, true, lapsed.due); // 覚え直し → 復習段階に戻るが、まだ印つき… ではなく自分で正解したので外れる
    expect(back.recheck).toBeUndefined();
    // 印がついている間は映らない
    const lapsed2 = await answer(b.id, false, back.due);
    const frozen = await get(b.id);
    await answer(a.id, true, back.due + 1000);
    expect(await get(b.id)).toEqual(frozen);
    expect(lapsed2.recheck).toBe(1);
  });

  it('期日が来た語義は、いちばん長く出していない形式で出る', async () => {
    const t0 = new Date(2026, 5, 10, 12).getTime();
    await ensureSeed(SEED, 0);
    const s = await getSettings();
    const a = await graduate(cid('alpha', 'en2ja'), t0);
    const b = await graduate(cid('alpha', 'ja2en'), t0 + DAY);
    const mine = async (now: number) => buildTodayQueue(await loadStudyData(now), s, now).filter((c) => c.senseId === sense('alpha') && c.state === 2);
    // 1 回目: 期日が先に来る英→日（出した時刻も古い）
    let now = a.due;
    let q = await mine(now);
    expect(q.map((c) => c.mode)).toEqual(['en2ja']);
    await answer(q[0].id, true, now);
    // 2 回目: どちらの期日が先でも、前回出していない日→英
    now = Math.min((await get(a.id)).due, (await get(b.id)).due);
    q = await mine(now);
    expect(q.map((c) => c.mode)).toEqual(['ja2en']);
    await answer(q[0].id, true, now);
    // 3 回目: 英→日に戻る
    now = Math.min((await get(a.id)).due, (await get(b.id)).due);
    q = await mine(now);
    expect(q.map((c) => c.mode)).toEqual(['en2ja']);
    // 音声が使えない端末では、リスニングを代わりに立てない
    expect(q).toHaveLength(1);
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
    expect(await getDb().reviewLogs.count()).toBe(2);
    // 新規カードには何もしない
    const fresh = await get(cid('gamma', 'en2ja'));
    await flagForRecheck(fresh.id, now);
    expect(await get(fresh.id)).toEqual(fresh);
  });
});
