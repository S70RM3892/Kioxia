import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { ensureSeed, getPaceInputs, recordReview, type SeedFile } from '../src/db/repo';
import { builtinSenseId, builtinWordId, cardId } from '../src/lib/ids';
import {
  daysUntilExam,
  FINISH_BEFORE_DAYS,
  HEAVY_ANSWERS,
  MAX_DAILY_NEW,
  NEW_SENSE_COST,
  parseExamDate,
  RETENTION_FINAL,
  RETENTION_LONG,
  RETENTION_MID,
  suggestPace,
} from '../src/lib/pace';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

describe('exam date', () => {
  it('parses YYYY-MM-DD as a calendar date and rejects others', () => {
    expect(parseExamDate('2027-02-25')).toEqual({ y: 2027, m: 2, d: 25 });
    expect(parseExamDate('2027-02-30')).toBeNull();
    expect(parseExamDate('2027/02/25')).toBeNull();
    expect(parseExamDate('')).toBeNull();
    expect(parseExamDate(undefined)).toBeNull();
  });

  it('counts calendar days from today (0 on the day, negative after), regardless of the hour', () => {
    expect(daysUntilExam('2026-12-07', at(2026, 12, 6, 23))).toBe(1);
    expect(daysUntilExam('2026-12-07', at(2026, 12, 6, 0))).toBe(1);
    expect(daysUntilExam('2027-01-16', at(2026, 12, 6))).toBe(41);
    expect(daysUntilExam('2026-12-06', at(2026, 12, 6))).toBe(0);
    expect(daysUntilExam('2026-12-05', at(2026, 12, 6))).toBe(-1);
    expect(daysUntilExam('', at(2026, 12, 6))).toBeNull();
  });
});

describe('suggestPace', () => {
  const now = at(2026, 12, 6);

  it('mid range: finish the unlearned senses 30 days before the exam, retention 0.90', () => {
    // 入試まで 100 日 → 70 日で 700 語義 → 10 / 日
    const s = suggestPace({ examDate: '2027-03-16', unlearned: 700, reviewsPerDay: 50, now })!;
    expect(s.daysLeft).toBe(100);
    expect(s.daysToFinish).toBe(100 - FINISH_BEFORE_DAYS);
    expect(s.phase).toBe('mid');
    expect(s.dailyNew).toBe(10);
    expect(s.retention).toBe(RETENTION_MID);
    expect(s.estimatedAnswers).toBe(50 + 10 * NEW_SENSE_COST);
    expect(s.heavy).toBe(false);
  });

  it('rounds the daily amount up so the deadline is met', () => {
    expect(suggestPace({ examDate: '2027-03-16', unlearned: 701, reviewsPerDay: 0, now })!.dailyNew).toBe(11);
  });

  it('far away: lower retention (0.85) to leave room for new senses', () => {
    const s = suggestPace({ examDate: '2027-12-06', unlearned: 3000, reviewsPerDay: 20, now })!;
    expect(s.phase).toBe('long');
    expect(s.retention).toBe(RETENTION_LONG);
    expect(s.dailyNew).toBe(Math.ceil(3000 / (s.daysLeft - FINISH_BEFORE_DAYS)));
  });

  it('final phase (within 30 days): no new senses, higher retention, even with a heavy review load', () => {
    for (const examDate of ['2027-01-05', '2026-12-06']) {
      const s = suggestPace({ examDate, unlearned: 2000, reviewsPerDay: 500, now })!;
      expect(s.phase).toBe('final');
      expect(s.dailyNew).toBe(0);
      expect(s.retention).toBe(RETENTION_FINAL);
      expect(s.heavy).toBe(false);
    }
  });

  it('heavy load lowers the retention one step (not below 0.80)', () => {
    const s = suggestPace({ examDate: '2027-03-16', unlearned: 700, reviewsPerDay: HEAVY_ANSWERS, now })!;
    expect(s.heavy).toBe(true);
    expect(s.retention).toBe(0.87);
    const far = suggestPace({ examDate: '2027-12-06', unlearned: 30000, reviewsPerDay: 0, now })!;
    expect(far.heavy).toBe(true);
    expect(far.retention).toBe(0.82);
  });

  it('caps the daily amount, gives 0 when nothing is left, and returns null after the exam or for a bad date', () => {
    expect(suggestPace({ examDate: '2027-01-15', unlearned: 99999, reviewsPerDay: 0, now })!.dailyNew).toBe(MAX_DAILY_NEW);
    expect(suggestPace({ examDate: '2027-03-16', unlearned: 0, reviewsPerDay: 10, now })!.dailyNew).toBe(0);
    expect(suggestPace({ examDate: '2026-12-01', unlearned: 10, reviewsPerDay: 10, now })).toBeNull();
    expect(suggestPace({ examDate: 'someday', unlearned: 10, reviewsPerDay: 10, now })).toBeNull();
  });
});

describe('getPaceInputs', () => {
  let n = 0;
  beforeEach(() => setDb(new AppDB(`pace-${n++}`)));
  const DAY = 24 * 3600 * 1000;
  const word = (headword: string, rank: number, level: 'B1' | 'B2') => ({
    headword,
    level,
    rank,
    senses: [{ meaning: `意味${rank}`, exampleEn: `A {{${headword}}} here.`, exampleJa: '訳' }],
  });
  const SEED = {
    version: 1,
    words: [word('alpha', 1, 'B1'), word('beta', 2, 'B1'), word('gamma', 3, 'B2'), word('delta', 4, 'B2')],
  } as unknown as SeedFile;
  const en = (h: string) => cardId(builtinSenseId(builtinWordId(h), 0), 'en2ja');

  it('counts unlearned senses in the stage and recent reviews per day (excluding new answers and amendments)', async () => {
    await ensureSeed(SEED, 0);
    const t0 = at(2026, 12, 1);
    const card = (await getDb().cards.get(en('alpha')))!;
    const first = await recordReview({ card, correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: t0 });
    // 復習 2 回（新規ではない解答）
    const r1 = await recordReview({ card: first.card, correct: true, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: t0 + DAY });
    await recordReview({ card: r1.card, correct: false, chosen: 'x', responseMs: 1, desiredRetention: 0.9, now: t0 + 2 * DAY });

    const now = at(2026, 12, 6);
    const all = await getPaceInputs('all', now);
    expect(all.unlearned).toBe(3);
    expect(all.reviewsPerDay).toBeCloseTo(2 / 7);
    expect((await getPaceInputs('kyotsu', now)).unlearned).toBe(1);
    expect((await getPaceInputs('niji', now)).unlearned).toBe(2);
  });
});
