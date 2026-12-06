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
const info = (c: Card) => ({ rank: ranks[c.wordId] ?? 1000, senseOrder: Number(c.senseId.split('/')[1]) });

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
    const q = buildQueue({ cards, info, now: NOW, newRemaining: 20 });
    expect(q.map((c) => c.wordId)).toEqual(['c', 'b', 'a']);
  });

  it('limits new cards to the remaining daily allowance, by frequency rank', () => {
    const cards = ['e', 'd', 'c', 'b', 'a'].map((w) => card(w, '0', 'en2ja'));
    const q = buildQueue({ cards, info, now: NOW, newRemaining: 2 });
    expect(q.map((c) => c.wordId)).toEqual(['a', 'b']);
    expect(buildQueue({ cards, info, now: NOW, newRemaining: 0 })).toHaveLength(0);
  });

  it('only introduces en2ja for a fresh sense; ja2en/cloze stay locked', () => {
    const cards = [card('a', '0', 'en2ja'), card('a', '0', 'ja2en'), card('a', '0', 'cloze')];
    const q = buildQueue({ cards, info, now: NOW, newRemaining: 20 });
    expect(q.map((c) => c.mode)).toEqual(['en2ja']);
  });

  it('unlocks ja2en/cloze only after en2ja was answered correctly on an earlier day', () => {
    const today = dayStart(NOW);
    const en2jaToday = card('a', '0', 'en2ja', { state: 1, due: NOW + DAY, firstCorrectAt: today + 1000 });
    const lockedToday = [en2jaToday, card('a', '0', 'ja2en'), card('a', '0', 'cloze')];
    expect(buildQueue({ cards: lockedToday, info, now: NOW, newRemaining: 20 })).toHaveLength(0);

    const en2jaYesterday = { ...en2jaToday, firstCorrectAt: today - 1000 };
    const unlocked = [en2jaYesterday, card('a', '0', 'ja2en'), card('a', '0', 'cloze')];
    expect(buildQueue({ cards: unlocked, info, now: NOW, newRemaining: 20 }).map((c) => c.mode)).toEqual([
      'ja2en',
      'cloze',
    ]);

    // 不正解だけ（firstCorrectAt なし）なら解放されない
    const wrongOnly = [{ ...en2jaYesterday, firstCorrectAt: null }, card('a', '0', 'ja2en')];
    expect(buildQueue({ cards: wrongOnly, info, now: NOW, newRemaining: 20 })).toHaveLength(0);
  });

  it('unlock is per sense, not per word', () => {
    const en = new Map([['a/0', review('a', '0', 'en2ja', NOW + DAY)]]);
    expect(isNewCardUnlocked(card('a', '0', 'ja2en'), en, NOW)).toBe(true);
    expect(isNewCardUnlocked(card('a', '1', 'ja2en'), en, NOW)).toBe(false);
  });

  it('never places two cards of the same word back to back when avoidable', () => {
    const cards = [
      review('a', '0', 'en2ja', NOW - 3000),
      review('a', '0', 'ja2en', NOW - 2000),
      review('a', '1', 'en2ja', NOW - 1000),
      review('b', '0', 'en2ja', NOW - 900),
      review('c', '0', 'en2ja', NOW - 800),
    ];
    const q = buildQueue({ cards, info, now: NOW, newRemaining: 0 });
    expect(q).toHaveLength(5);
    for (let i = 1; i < q.length; i++) expect(q[i].wordId).not.toBe(q[i - 1].wordId);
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
