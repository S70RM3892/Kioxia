import { describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { applyReview, newCard, outcomeToRating } from '../src/lib/scheduler';

describe('outcomeToRating', () => {
  it('maps wrong answers to Again regardless of override', () => {
    expect(outcomeToRating(false)).toBe(Rating.Again);
    expect(outcomeToRating(false, 'easy')).toBe(Rating.Again);
    expect(outcomeToRating(false, 'hard')).toBe(Rating.Again);
  });
  it('maps correct answers to Good by default, Hard/Easy when overridden', () => {
    expect(outcomeToRating(true)).toBe(Rating.Good);
    expect(outcomeToRating(true, 'good')).toBe(Rating.Good);
    expect(outcomeToRating(true, 'hard')).toBe(Rating.Hard);
    expect(outcomeToRating(true, 'easy')).toBe(Rating.Easy);
  });
});

describe('applyReview', () => {
  const now = Date.UTC(2026, 11, 6, 12);
  it('moves a new card out of New and records first correct time', () => {
    const c = newCard('s1', 'w1', 'en2ja', now);
    expect(c.state).toBe(0);
    const r = applyReview(c, outcomeToRating(true), now, 0.9, true);
    expect(r.card.state).not.toBe(0);
    expect(r.card.reps).toBe(1);
    expect(r.card.due).toBeGreaterThan(now);
    expect(r.card.firstCorrectAt).toBe(now);
    expect(r.stateBefore).toBe(0);
  });
  it('does not set firstCorrectAt on a wrong answer, and keeps the first one later', () => {
    const c = newCard('s1', 'w1', 'en2ja', now);
    const wrong = applyReview(c, outcomeToRating(false), now, 0.9, false);
    expect(wrong.card.firstCorrectAt).toBeNull();
    const right = applyReview(wrong.card, outcomeToRating(true), now + 60_000, 0.9, true);
    expect(right.card.firstCorrectAt).toBe(now + 60_000);
    const again = applyReview(right.card, outcomeToRating(true), now + 120_000, 0.9, true);
    expect(again.card.firstCorrectAt).toBe(now + 60_000);
  });
  it('Easy schedules further out than Again; higher retention gives shorter review intervals', () => {
    let c = newCard('s1', 'w1', 'en2ja', now);
    c = applyReview(c, Rating.Easy as 4, now, 0.9, true).card; // Review 状態へ
    const t = now + 10 * 86400_000;
    const again = applyReview(c, 1, t, 0.9, false).card;
    const easy = applyReview(c, 4, t, 0.9, true).card;
    expect(easy.due).toBeGreaterThan(again.due);
    const hi = applyReview(c, 3, t, 0.97, true).card;
    const lo = applyReview(c, 3, t, 0.8, true).card;
    expect(hi.scheduledDays).toBeLessThan(lo.scheduledDays);
  });
  it('card ids are deterministic per (sense, mode)', () => {
    expect(newCard('s1', 'w1', 'en2ja', now).id).toBe(newCard('s1', 'w1', 'en2ja', now + 5).id);
    expect(newCard('s1', 'w1', 'en2ja', now).id).not.toBe(newCard('s1', 'w1', 'ja2en', now).id);
  });
});
