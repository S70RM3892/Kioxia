import { describe, expect, it } from 'vitest';
import { computeStats } from '../src/lib/stats';
import type { ReviewLog } from '../src/db/types';

const now = new Date(2026, 11, 9, 15, 0).getTime(); // 水曜
const log = (id: string, at: number, correct: boolean, wasNew = false): ReviewLog =>
  ({ id, cardId: 'c', senseId: 's', wordId: 'w', mode: 'en2ja', reviewedAt: at, rating: 3, responseMs: 1, chosen: '', correct, wasNew, variant: 'plain', stateBefore: 0, stabilityAfter: 1, difficultyAfter: 1, scheduledDays: 1, updatedAt: at, deleted: false }) as unknown as ReviewLog;

describe('図のための集計', () => {
  const s = computeStats([log('a', now, true, true), log('b', now - 60_000, false), log('c', now - 40 * 864e5, true, true)], [], now);
  it('カレンダーは月曜はじまりで今日まで', () => {
    expect(new Date(s.calendar[0].day).getDay()).toBe(1);
    expect(s.calendar.length).toBe(11 * 7 + 3);
    expect(s.calendar[s.calendar.length - 1].reviews).toBe(2);
  });
  it('時刻ごとに数える', () => {
    expect(s.byHour[15]).toEqual({ reviews: 1, correct: 1 });
    expect(s.byHour[14]).toEqual({ reviews: 1, correct: 0 });
  });
  it('学習を始めた語義は 30 日より前の分を土台に積む', () => {
    expect(s.learned[0].total).toBe(1);
    expect(s.learned[29]).toMatchObject({ total: 2, added: 1 });
  });
});
