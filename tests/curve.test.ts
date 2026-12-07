import { describe, expect, it } from 'vitest';
import { measuredRetention, modelCurve } from '../src/lib/curve';
import type { ReviewLog } from '../src/db/types';

const DAY = 24 * 3600 * 1000;

describe('modelCurve', () => {
  it('復習の直後は 100%、次の復習の時点で目標定着率まで落ち、間隔は毎回延びる', () => {
    const m = modelCurve(0.9, 60);
    expect(m.segments.length).toBeGreaterThanOrEqual(3);
    for (const s of m.segments) {
      expect(s.points[0].r).toBeCloseTo(1, 5);
      if (s.to - s.from === s.interval) {
        const end = s.points[s.points.length - 1].r;
        expect(end).toBeGreaterThan(0.86);
        expect(end).toBeLessThan(0.94);
      }
    }
    const iv = m.segments.map((s) => s.interval);
    for (let i = 1; i < iv.length; i++) expect(iv[i]).toBeGreaterThan(iv[i - 1]);
    expect(m.segments[m.segments.length - 1].to).toBe(60);
    // 復習しないと下がり続ける
    const nr = m.noReview;
    expect(nr[0].r).toBeCloseTo(1, 5);
    expect(nr[nr.length - 1].r).toBeLessThan(0.7);
    for (let i = 1; i < nr.length; i++) expect(nr[i].r).toBeLessThan(nr[i - 1].r);
  });
  it('目標定着率を下げると間隔が延びる', () => {
    expect(modelCurve(0.85).segments[1].interval).toBeGreaterThan(modelCurve(0.93).segments[1].interval);
  });
});

describe('measuredRetention', () => {
  const log = (id: string, cardId: string, at: number, correct: boolean, stateBefore = 2, extra: Partial<ReviewLog> = {}) =>
    ({ id, cardId, reviewedAt: at, correct, stateBefore, deleted: 0, ...extra }) as ReviewLog;
  it('前回からの日数ごとに、復習段階の解答だけを数える', () => {
    const logs = [
      log('1', 'a', 0, true, 0), // 新規: 数えない（基準になるだけ）
      log('2', 'a', 600_000, true, 1), // 学習中: 数えない
      log('3', 'a', 2 * DAY, true), // 2 日
      log('4', 'a', 12 * DAY, false), // 10 日
      log('5', 'b', 0, true, 0),
      log('6', 'b', 3 * DAY, true),
      log('7', 'b', 3 * DAY + 60_000, true), // 同じ日の解き直し: 数えない
      log('8', 'b', 3 * DAY, false, 2, { supersedes: '6' }), // 6 の訂正: 6 の代わりに数える
    ];
    const r = measuredRetention(logs);
    const by = Object.fromEntries(r.map((b) => [b.label, b]));
    expect(by['2〜3 日']).toMatchObject({ reviews: 2, correct: 1 });
    expect(by['8〜14 日']).toMatchObject({ reviews: 1, correct: 0, accuracy: 0 });
    expect(by['1 日'].accuracy).toBeNull();
  });
});
