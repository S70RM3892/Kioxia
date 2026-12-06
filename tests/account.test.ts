import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  authErrorMessage,
  MSG_BAD_LOGIN,
  MSG_NAME_TAKEN,
  MSG_NETWORK,
  MSG_SIGNUP_UNAVAILABLE,
  nameKey,
  nameProblem,
  nameToEmail,
  passphraseProblem,
} from '../src/sync/account';
import { NAME_EMAIL_DOMAIN } from '../src/sync/config';
import {
  hasRetentionColumns,
  isMissingColumnError,
  normalizeRow,
  rankingKeysFor,
  rankRows,
  retentionOf,
  RETENTION_MIN_REVIEWS,
  usableKey,
  type RankingRow,
} from '../src/lib/ranking';

describe('name → synthetic e-mail', () => {
  it('normalizes with trim, NFKC and lower case', async () => {
    expect(nameKey('Ｔａｒｏ ')).toBe('taro');
    const a = await nameToEmail('Ｔａｒｏ ');
    expect(await nameToEmail('taro')).toBe(a);
    expect(await nameToEmail('TARO')).toBe(a);
    expect(await nameToEmail('  taro\t')).toBe(a);
  });

  it('is n-<first 32 hex of SHA-256(key)>@domain', async () => {
    const hex = createHash('sha256').update('taro', 'utf8').digest('hex').slice(0, 32);
    expect(await nameToEmail('Taro')).toBe(`n-${hex}@${NAME_EMAIL_DOMAIN}`);
    expect(NAME_EMAIL_DOMAIN).toBe('users.tango-dojo.invalid');
  });

  it('works for Japanese names, and different names give different addresses', async () => {
    const jp = await nameToEmail('太郎');
    expect(jp).toMatch(new RegExp(`^n-[0-9a-f]{32}@${NAME_EMAIL_DOMAIN.replace(/\./g, '\\.')}$`));
    expect(jp).toBe(`n-${createHash('sha256').update('太郎', 'utf8').digest('hex').slice(0, 32)}@${NAME_EMAIL_DOMAIN}`);
    const all = await Promise.all(['太郎', '花子', 'taro', 'taro2', 'tar o'].map(nameToEmail));
    expect(new Set(all).size).toBe(5);
    // 半角カナと全角カナは NFKC で同じ
    expect(await nameToEmail('ﾀﾛｳ')).toBe(await nameToEmail('タロウ'));
  });

  it('validates name length (1–16 characters after trimming) and passphrase (6+ chars, ≤72 bytes)', () => {
    expect(nameProblem('   ')).not.toBeNull();
    expect(nameProblem('あ')).toBeNull();
    expect(nameProblem('一二三四五六七八九十一二三四五六')).toBeNull();
    expect(nameProblem('一二三四五六七八九十一二三四五六七')).not.toBeNull();
    expect(nameProblem('😀'.repeat(16))).toBeNull(); // 絵文字も 1 文字
    expect(passphraseProblem('12345')).not.toBeNull();
    expect(passphraseProblem('123456')).toBeNull();
    expect(passphraseProblem('a'.repeat(72))).toBeNull();
    expect(passphraseProblem('a'.repeat(73))).not.toBeNull();
    expect(passphraseProblem('あ'.repeat(25))).not.toBeNull(); // 75 バイト
  });

  it('maps Supabase auth errors to plain Japanese', () => {
    expect(authErrorMessage({ message: 'User already registered', code: 'user_already_exists' })).toBe(MSG_NAME_TAKEN);
    expect(authErrorMessage({ message: 'User already registered' })).toBe(MSG_NAME_TAKEN);
    expect(authErrorMessage({ message: 'Invalid login credentials' })).toBe(MSG_BAD_LOGIN);
    expect(authErrorMessage({ message: 'Email address "n-1@x.invalid" is invalid', code: 'email_address_invalid' })).toBe(MSG_SIGNUP_UNAVAILABLE);
    expect(authErrorMessage({ message: 'Email not confirmed' })).toBe(MSG_SIGNUP_UNAVAILABLE);
    expect(authErrorMessage(new TypeError('Failed to fetch'))).toBe(MSG_NETWORK);
    expect(authErrorMessage({ name: 'AuthRetryableFetchError', message: '{}', status: 0 })).toBe(MSG_NETWORK);
    expect(authErrorMessage({ message: 'something odd' })).toContain('something odd');
  });
});

describe('ranking sort and filter', () => {
  const row = (id: string, answers: number, correct: number, today = 0, days = 1): RankingRow => ({
    user_id: id,
    name: id,
    answers,
    correct,
    answers_today: today,
    active_days: days,
  });
  const rows = [row('a', 100, 50, 0), row('b', 40, 38, 30), row('c', 40, 20, 5), row('d', 10, 10, 10), row('e', 0, 0, 0, 0)];

  it('weekly answers: descending with shared ranks for ties', () => {
    const { list, pinned } = rankRows(rows, 'week', 'c');
    expect(list.map((r) => [r.user_id, r.rank])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 2],
      ['d', 4],
      ['e', 5],
    ]);
    expect(pinned).toBeNull();
    expect(list.find((r) => r.user_id === 'e')!.accuracy).toBeNull();
  });

  it("today's answers", () => {
    expect(rankRows(rows, 'today', null).list.map((r) => r.user_id)).toEqual(['b', 'd', 'c', 'a', 'e']);
  });

  it('accuracy: only users with at least 30 answers this week; own row pinned unranked when filtered out', () => {
    const { list, pinned } = rankRows(rows, 'accuracy', 'd');
    expect(list.map((r) => r.user_id)).toEqual(['b', 'a', 'c']);
    expect(list[0].accuracy).toBeCloseTo(0.95);
    expect(pinned).toMatchObject({ user_id: 'd', rank: null });
  });

  it('own row outside the visible list is pinned with its real rank', () => {
    const many = Array.from({ length: 120 }, (_, i) => row(`u${i}`, 500 - i, 0));
    const own = row('me', 1, 1);
    const { list, pinned } = rankRows(many.slice(0, 100), 'week', 'me', own, 100);
    expect(list).toHaveLength(100);
    expect(list.some((r) => r.user_id === 'me')).toBe(false);
    expect(pinned).toMatchObject({ user_id: 'me', rank: 101 });
  });
});

describe('ranking by correct answers and retention', () => {
  const row = (id: string, answers: number, correct: number, reviews?: number, reviewCorrect?: number): RankingRow => ({
    user_id: id,
    name: id,
    answers,
    correct,
    answers_today: 0,
    active_days: 1,
    ...(reviews === undefined ? {} : { review_answers: reviews, review_correct: reviewCorrect ?? 0 }),
  });
  // spam: 解答数は多いが、復習の正答率は低い
  const rows = [row('spam', 500, 200, 100, 40), row('steady', 120, 100, 80, 76), row('fresh', 60, 55, 10, 10), row('mid', 200, 150, 50, 45)];

  it('correct answers: descending', () => {
    expect(rankRows(rows, 'correct', null).list.map((r) => r.user_id)).toEqual(['spam', 'mid', 'steady', 'fresh']);
  });

  it(`retention: review accuracy, only users with at least ${RETENTION_MIN_REVIEWS} reviews; the rest are pinned unranked`, () => {
    const { list, pinned } = rankRows(rows, 'retention', 'fresh');
    expect(list.map((r) => [r.user_id, r.rank])).toEqual([
      ['steady', 1],
      ['mid', 2],
      ['spam', 3],
    ]);
    expect(list[0].retention).toBeCloseTo(0.95);
    expect(pinned).toMatchObject({ user_id: 'fresh', rank: null, retention: 1 });
  });

  it('retention ties: more reviews first, sharing the rank', () => {
    const tied = [row('a', 10, 10, 20, 18), row('b', 10, 10, 40, 36)];
    expect(rankRows(tied, 'retention', null).list.map((r) => [r.user_id, r.rank])).toEqual([
      ['b', 1],
      ['a', 1],
    ]);
  });

  it('retentionOf handles missing or zero reviews', () => {
    expect(retentionOf({})).toBeNull();
    expect(retentionOf({ review_answers: 0, review_correct: 0 })).toBeNull();
    expect(retentionOf({ review_answers: 4, review_correct: 3 })).toBe(0.75);
  });

  it('old server without the review columns falls back to the previous keys and columns', () => {
    const old = [normalizeRow({ user_id: 'x', name: 'x', answers: '40', correct: '30', answers_today: 1, active_days: 2 })];
    expect(old[0].review_answers).toBeUndefined();
    expect(hasRetentionColumns(old)).toBe(false);
    expect(rankingKeysFor(false).map((k) => k.key)).toEqual(['week', 'today', 'accuracy']);
    expect(usableKey('retention', false)).toBe('week');
    expect(usableKey('accuracy', false)).toBe('accuracy');
    expect(rankRows(old, 'week', 'x').list[0]).toMatchObject({ rank: 1, retention: null, accuracy: 0.75 });

    const fresh = [normalizeRow({ user_id: 'y', name: 'y', answers: 1, correct: 1, answers_today: 1, active_days: 1, review_answers: '0', review_correct: null })];
    expect(fresh[0]).toMatchObject({ review_answers: 0, review_correct: 0 });
    expect(hasRetentionColumns(fresh)).toBe(true);
    expect(rankingKeysFor(true).map((k) => k.key)).toEqual(['week', 'today', 'correct', 'retention']);
    expect(usableKey('accuracy', true)).toBe('week');
  });

  it('detects the missing-column error from PostgREST', () => {
    expect(isMissingColumnError({ code: '42703', message: 'column ranking_7d.review_answers does not exist' })).toBe(true);
    expect(isMissingColumnError({ message: 'column ranking_7d.review_answers does not exist' })).toBe(true);
    expect(isMissingColumnError({ code: '42501', message: 'permission denied for view ranking_7d' })).toBe(false);
    expect(isMissingColumnError(null)).toBe(false);
  });
});
