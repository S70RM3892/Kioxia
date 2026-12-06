import { describe, expect, it } from 'vitest';
import {
  advanceSession,
  buildQueue,
  dayStart,
  isNewCardUnlocked,
  spreadByWord,
  startSession,
  REQUEUE_GAP,
} from '../src/lib/session';
import { newCard } from '../src/lib/scheduler';
import type { Card, CardMode } from '../src/db/types';

const NOW = new Date(2026, 11, 6, 21, 0, 0).getTime(); // 21:00
const DAY = 24 * 3600 * 1000;

function card(word: string, sense: string, mode: CardMode, patch: Partial<Card> = {}): Card {
  return { ...newCard(`${word}/${sense}`, word, mode, NOW - 10 * DAY), ...patch };
}
function review(word: string, sense: string, mode: CardMode, due: number, patch: Partial<Card> = {}): Card {
  return card(word, sense, mode, { state: 2, due, reps: 3, firstCorrectAt: NOW - 5 * DAY, ...patch });
}

const ranks: Record<string, number> = { a: 100, b: 200, c: 300, d: 400, e: 500 };
/** senseId は "word/order"。1 つ前の語義は "word/(order-1)" */
const info = (c: Card) => {
  const [w, o] = c.senseId.split('/');
  const order = Number(o);
  return { rank: ranks[c.wordId] ?? 1000, senseOrder: order, prevSenseId: order > 0 ? `${w}/${order - 1}` : null };
};
const YESTERDAY = dayStart(NOW) - 1000;
const TODAY = dayStart(NOW) + 1000;

function q(cards: Card[], opts: Partial<{ firstCorrect: Map<string, number>; newRemaining: number; unlockRemaining: number; introduced: Set<string>; answeredSensesToday: Map<string, Set<string>>; queuedSenses: Set<string> }> = {}) {
  return buildQueue({
    cards,
    info,
    now: NOW,
    firstCorrect: opts.firstCorrect ?? new Map(),
    newRemaining: opts.newRemaining ?? 20,
    unlockRemaining: opts.unlockRemaining ?? 20,
    introducedWordsToday: opts.introduced,
    answeredSensesToday: opts.answeredSensesToday,
    queuedSenses: opts.queuedSenses,
  });
}

describe('dayStart', () => {
  it('uses a 4am day boundary', () => {
    const at2am = new Date(2026, 11, 7, 2, 0).getTime();
    expect(dayStart(at2am)).toBe(new Date(2026, 11, 6, 4, 0).getTime());
    expect(dayStart(NOW)).toBe(new Date(2026, 11, 6, 4, 0).getTime());
  });
});

describe('buildQueue', () => {
  it('puts due review cards first (oldest due first), then new cards', () => {
    const cards = [
      card('a', '0', 'en2ja'),
      review('b', '0', 'en2ja', NOW - 1000),
      review('c', '0', 'en2ja', NOW - 5000),
      review('d', '0', 'en2ja', NOW + DAY), // まだ期日でない
    ];
    expect(q(cards).map((c) => c.wordId)).toEqual(['c', 'b', 'a']);
  });

  it('limits new senses to the remaining daily allowance, by frequency rank', () => {
    const cards = ['e', 'd', 'c', 'b', 'a'].map((w) => card(w, '0', 'en2ja'));
    expect(q(cards, { newRemaining: 2 }).map((c) => c.wordId)).toEqual(['a', 'b']);
    expect(q(cards, { newRemaining: 0 })).toHaveLength(0);
  });

  it('only introduces en2ja for a fresh sense; ja2en/cloze stay locked', () => {
    const cards = [card('a', '0', 'en2ja'), card('a', '0', 'ja2en'), card('a', '0', 'cloze')];
    expect(q(cards).map((c) => c.mode)).toEqual(['en2ja']);
  });

  it('unlocks ja2en/cloze only after en2ja was answered correctly on an earlier day, one format per day', () => {
    const cards = [card('a', '0', 'ja2en'), card('a', '0', 'cloze')];
    expect(q(cards, { firstCorrect: new Map([['a/0', TODAY]]) })).toHaveLength(0);
    // 同じ語義は 1 日 1 形式まで: 2 つ同時には解放しない
    expect(q(cards, { firstCorrect: new Map([['a/0', YESTERDAY]]) }).map((c) => c.mode)).toEqual(['ja2en']);
    // 今日すでに別の形式に答えた語義は、新しい形式を解放しない
    expect(
      q(cards, { firstCorrect: new Map([['a/0', YESTERDAY]]), answeredSensesToday: new Map([['a/0', new Set(['a/0:en2ja'])]]) }),
    ).toHaveLength(0);
    expect(q(cards)).toHaveLength(0);
  });

  it('isNewCardUnlocked is per sense', () => {
    const fc = new Map([['a/0', YESTERDAY]]);
    const c0 = card('a', '0', 'ja2en');
    const c1 = card('a', '1', 'ja2en');
    expect(isNewCardUnlocked(c0, fc, info(c0), NOW)).toBe(true);
    expect(isNewCardUnlocked(c1, fc, info(c1), NOW)).toBe(false);
  });

  it('introduces at most one new sense per word per day; the next sense waits for a correct answer on an earlier day', () => {
    const senses = [card('a', '0', 'en2ja'), card('a', '1', 'en2ja'), card('a', '2', 'en2ja')];
    // 何も学んでいない: 先頭の語義だけ
    expect(q(senses).map((c) => c.senseId)).toEqual(['a/0']);
    // 語義 0 に今日正解: 語義 1 はまだ
    const rest = senses.slice(1);
    expect(q(rest, { firstCorrect: new Map([['a/0', TODAY]]) })).toHaveLength(0);
    // 語義 0 に昨日正解: 語義 1 だけ（語義 2 は語義 1 待ち）
    expect(q(rest, { firstCorrect: new Map([['a/0', YESTERDAY]]) }).map((c) => c.senseId)).toEqual(['a/1']);
    // 今日すでにこの単語の新しい語義を導入済みなら出さない
    expect(q(rest, { firstCorrect: new Map([['a/0', YESTERDAY]]), introduced: new Set(['a']) })).toHaveLength(0);
  });

  it('even with inconsistent data, never queues two new senses of one word', () => {
    // 前の語義の条件を満たした語義が 2 つある（語義の削除などで起こりうる）
    const fc = new Map([['a/0', YESTERDAY], ['a/1', YESTERDAY]]);
    const out = q([card('a', '1', 'en2ja'), card('a', '2', 'en2ja')], { firstCorrect: fc });
    expect(out).toHaveLength(1);
  });

  it('uses separate budgets for new senses and newly unlocked modes', () => {
    const fc = new Map(['b', 'c', 'd'].map((w) => [`${w}/0`, YESTERDAY] as [string, number]));
    const cards = [
      card('a', '0', 'en2ja'),
      card('e', '0', 'en2ja'),
      ...['b', 'c', 'd'].flatMap((w) => [card(w, '0', 'ja2en'), card(w, '0', 'cloze')]),
    ];
    const out = q(cards, { firstCorrect: fc, newRemaining: 1, unlockRemaining: 2 });
    expect(out.filter((c) => c.mode === 'en2ja').map((c) => c.wordId)).toEqual(['a']);
    expect(out.filter((c) => c.mode !== 'en2ja')).toHaveLength(2);
    // 解放枠が大きくても新しい語義の枠は食わない
    const out2 = q(cards, { firstCorrect: fc, newRemaining: 2, unlockRemaining: 100 });
    expect(out2.filter((c) => c.mode === 'en2ja')).toHaveLength(2);
    expect(out2.filter((c) => c.mode !== 'en2ja')).toHaveLength(3); // 1 語義 1 形式
  });

  it('never places two cards of the same word back to back when avoidable', () => {
    const cards = [
      review('a', '0', 'en2ja', NOW - 3000),
      review('a', '0', 'ja2en', NOW - 2000),
      review('a', '1', 'en2ja', NOW - 1000),
      review('b', '0', 'en2ja', NOW - 900),
      review('c', '0', 'en2ja', NOW - 800),
    ];
    const out = q(cards, { newRemaining: 0 });
    // a/0 の 2 形式は同じ日に重ねない（期日が早い方だけ）
    expect(out).toHaveLength(4);
    expect(out.filter((c) => c.senseId === 'a/0').map((c) => c.mode)).toEqual(['en2ja']);
    for (let i = 1; i < out.length; i++) expect(out[i].wordId).not.toBe(out[i - 1].wordId);
  });

  it('同じ語義の別形式は 1 日 1 つ: 今日ほかの形式に答えたら復習は翌日以降、学習ステップ中は例外', () => {
    const answered = new Map([['a/0', new Set(['a/0:en2ja'])]]);
    const sib = review('a', '0', 'ja2en', NOW - 2000);
    expect(q([sib], { newRemaining: 0, answeredSensesToday: answered })).toHaveLength(0);
    // 自分自身に答えただけなら止めない
    expect(q([sib], { newRemaining: 0, answeredSensesToday: new Map([['a/0', new Set([sib.id])]]) })).toHaveLength(1);
    // 学習ステップ中（10 分後の再出題など）は止めない
    expect(q([{ ...sib, state: 1 }], { newRemaining: 0, answeredSensesToday: answered })).toHaveLength(1);
    // 手元の束にすでに同じ語義があるときも重ねない
    expect(q([sib], { newRemaining: 0, queuedSenses: new Set(['a/0']) })).toHaveLength(0);
  });
});

describe('spreadByWord', () => {
  it('keeps order when there is no conflict and falls back when unavoidable', () => {
    expect(spreadByWord([{ wordId: 'a' }, { wordId: 'b' }]).map((x) => x.wordId)).toEqual(['a', 'b']);
    expect(spreadByWord([{ wordId: 'a' }, { wordId: 'a' }]).map((x) => x.wordId)).toEqual(['a', 'a']);
    expect(spreadByWord([{ wordId: 'a' }, { wordId: 'a' }, { wordId: 'b' }]).map((x) => x.wordId)).toEqual([
      'a',
      'b',
      'a',
    ]);
  });
});

describe('advanceSession', () => {
  const words: Record<string, string> = { c1: 'a', c2: 'b', c3: 'c', c4: 'd', c5: 'e', c6: 'f', c7: 'a' };
  const wordOf = (id: string) => words[id];
  const ids = (q: string[]) => q;

  it('removes a correctly answered card', () => {
    const s = advanceSession({ queue: ['c1', 'c2'], answered: 0, wrong: 0 }, true, wordOf);
    expect(ids(s.queue)).toEqual(['c2']);
    expect(s.answered).toBe(1);
  });

  it('re-inserts a wrong card a few positions later', () => {
    const s = advanceSession({ queue: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], answered: 0, wrong: 0 }, false, wordOf);
    expect(s.queue.indexOf('c1')).toBe(REQUEUE_GAP);
    expect(s.queue).toHaveLength(6);
    expect(s.wrong).toBe(1);
  });

  it('re-inserts at the end when the queue is short', () => {
    const s = advanceSession({ queue: ['c1', 'c2'], answered: 0, wrong: 0 }, false, wordOf);
    expect(s.queue).toEqual(['c2', 'c1']);
  });

  it('avoids placing the re-queued card next to another card of the same word', () => {
    // c7 も単語 a。GAP 位置の隣に c7 があるときは後ろにずらす
    const s = advanceSession({ queue: ['c1', 'c2', 'c3', 'c4', 'c7', 'c5', 'c6'], answered: 0, wrong: 0 }, false, wordOf);
    const i = s.queue.indexOf('c1');
    expect(wordOf(s.queue[i - 1])).not.toBe('a');
    if (i + 1 < s.queue.length) expect(wordOf(s.queue[i + 1])).not.toBe('a');
  });

  it('startSession keeps queue order', () => {
    const cards = [card('a', '0', 'en2ja'), card('b', '0', 'en2ja')];
    expect(startSession(cards).queue).toEqual(cards.map((c) => c.id));
  });
});

describe('spreadByWord window', () => {
  it('keeps cards of the same word at least SPREAD_WINDOW apart when possible', () => {
    const items = ['a', 'a', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].map((wordId) => ({ wordId }));
    const out = spreadByWord(items, 3).map((x) => x.wordId);
    const pos = out.flatMap((w, i) => (w === 'a' ? [i] : []));
    expect(pos[1] - pos[0]).toBeGreaterThan(3);
    expect(pos[2] - pos[1]).toBeGreaterThan(3);
  });
});

describe('新しい語義の枠: やさしい語（A1・A2）の割合', () => {
  // e0〜e9 = A1（やさしい語の多義）、m0〜m19 = B1
  const lv = (c: Card) => ({ rank: Number(c.wordId.slice(1)), senseOrder: 0, prevSenseId: null, level: c.wordId[0] === 'e' ? 0 : 2 });
  const easy = Array.from({ length: 10 }, (_, i) => card(`e${i}`, '0', 'en2ja'));
  const main = Array.from({ length: 20 }, (_, i) => card(`m${i}`, '0', 'en2ja'));
  const run = (cards: Card[], newRemaining: number) =>
    buildQueue({ cards, info: lv, now: NOW, firstCorrect: new Map(), newRemaining, unlockRemaining: 0 });

  it('やさしい語は枠の 4 分の 1 まで。残りは上のレベルから取る', () => {
    const out = run([...easy, ...main], 20);
    expect(out).toHaveLength(20);
    expect(out.filter((c) => c.wordId[0] === 'e')).toHaveLength(5);
  });
  it('上のレベルが足りなければ、やさしい語で埋める', () => {
    const out = run([...easy, ...main.slice(0, 3)], 10);
    expect(out).toHaveLength(10);
    expect(out.filter((c) => c.wordId[0] === 'm')).toHaveLength(3);
  });
  it('やさしい語しか無ければ、そのまま枠いっぱい出す', () => {
    expect(run(easy, 8)).toHaveLength(8);
  });
});
