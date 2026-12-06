/**
 * 統計（純粋関数）。解答記録は訂正を除いた有効な行だけを数える。
 */
import { ALL_STYLES, type AnswerStyle, type Card, type CardMode, type ReviewLog } from '../db/types';
import { effectiveLogs } from './logs';
import { dayStart } from './session';

const DAY = 24 * 3600 * 1000;

export interface PeriodStats {
  reviews: number;
  correct: number;
  /** 正答率（0〜1、解答なしは null） */
  accuracy: number | null;
}

export type RetentionKey = CardMode | 'context';

export const RETENTION_LABELS: Record<RetentionKey, string> = {
  en2ja: '英→日',
  ja2en: '日→英',
  cloze: '穴埋め',
  listen: 'リスニング',
  context: '文脈で選ぶ',
};

export interface MaturityCounts {
  new: number;
  learning: number;
  young: number;
  mature: number;
}

/** 復習間隔がこれ以上なら「定着」 */
export const MATURE_DAYS = 21;

export interface Stats {
  today: PeriodStats;
  week: PeriodStats;
  month: PeriodStats;
  /** 過去 30 日（古い順）の 1 日ごとの解答数と正答数 */
  daily: { day: number; reviews: number; correct: number }[];
  /** 形式ごとの定着率: 復習（新規以外）での正答率、過去 30 日 */
  retention: Record<RetentionKey, PeriodStats>;
  /** 回答方式ごとの正答率（英→日、過去 30 日、新規を含む） */
  byStyle: Record<AnswerStyle, PeriodStats>;
  /** 語義ごとの状態（英→日カードで数える） */
  maturity: MaturityCounts;
  /** 今日から 14 日の期日予報（今日は期日超過分を含む） */
  forecast: { day: number; due: number }[];
}

function period(logs: ReviewLog[]): PeriodStats {
  const correct = logs.filter((l) => l.correct).length;
  return { reviews: logs.length, correct, accuracy: logs.length ? correct / logs.length : null };
}

export function computeStats(rawLogs: ReviewLog[], cards: Card[], now = Date.now()): Stats {
  const logs = effectiveLogs(rawLogs);
  const today = dayStart(now);
  const since = (days: number) => today - (days - 1) * DAY;
  const inRange = (from: number) => logs.filter((l) => l.reviewedAt >= from);

  const daily: Stats['daily'] = [];
  const byDay = new Map<number, ReviewLog[]>();
  for (const l of inRange(since(30))) {
    const d = dayStart(l.reviewedAt);
    const arr = byDay.get(d) ?? [];
    arr.push(l);
    byDay.set(d, arr);
  }
  for (let i = 29; i >= 0; i--) {
    // 夏時間のない地域でも安全に、日の区切りは dayStart で求め直す
    const d = dayStart(today - i * DAY + DAY / 2);
    const arr = byDay.get(d) ?? [];
    daily.push({ day: d, reviews: arr.length, correct: arr.filter((l) => l.correct).length });
  }

  const recentReviews = inRange(since(30)).filter((l) => l.stateBefore !== 0);
  const retention = {} as Record<RetentionKey, PeriodStats>;
  for (const k of Object.keys(RETENTION_LABELS) as RetentionKey[]) {
    retention[k] = period(
      recentReviews.filter((l) => (k === 'context' ? l.variant === 'context' : l.mode === k && l.variant !== 'context')),
    );
  }

  const byStyle = {} as Record<AnswerStyle, PeriodStats>;
  const en2ja30 = inRange(since(30)).filter((l) => l.mode === 'en2ja');
  for (const st of ALL_STYLES) byStyle[st] = period(en2ja30.filter((l) => (l.style ?? 'ja4') === st));

  const maturity: MaturityCounts = { new: 0, learning: 0, young: 0, mature: 0 };
  for (const c of cards) {
    if (c.deleted || c.mode !== 'en2ja') continue;
    if (c.state === 0) maturity.new++;
    else if (c.state === 1 || c.state === 3) maturity.learning++;
    else if (c.scheduledDays >= MATURE_DAYS) maturity.mature++;
    else maturity.young++;
  }

  const forecast: Stats['forecast'] = [];
  for (let i = 0; i < 14; i++) forecast.push({ day: dayStart(today + i * DAY + DAY / 2), due: 0 });
  const end = forecast[13].day + DAY;
  for (const c of cards) {
    if (c.deleted || c.state === 0 || c.due >= end) continue;
    const d = c.due < today ? today : dayStart(c.due);
    const slot = forecast.find((f) => f.day === d);
    if (slot) slot.due++;
  }

  return {
    today: period(inRange(today)),
    week: period(inRange(since(7))),
    month: period(inRange(since(30))),
    daily,
    retention,
    byStyle,
    maturity,
    forecast,
  };
}
