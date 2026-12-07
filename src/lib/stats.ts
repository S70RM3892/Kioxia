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
  /** 過去 12 週（月曜はじまり、古い順、今日まで）の 1 日ごとの解答数 */
  calendar: { day: number; reviews: number }[];
  /** 時刻（0〜23 時）ごとの解答数と正答数、過去 30 日 */
  byHour: { reviews: number; correct: number }[];
  /** 過去 30 日（古い順）の、その日までに学習を始めた語義の累計（英→日） */
  learned: { day: number; total: number; added: number }[];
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
  // 同じ語義の別形式は 1 つの日程で持ち回るので、語義ごとに「いちばん早い期日」の 1 問として数える
  const firstDue = new Map<string, number>();
  for (const c of cards) {
    if (c.deleted || c.state === 0) continue;
    const prev = firstDue.get(c.senseId);
    if (prev === undefined || c.due < prev) firstDue.set(c.senseId, c.due);
  }
  for (const due of firstDue.values()) {
    if (due >= end) continue;
    const d = due < today ? today : dayStart(due);
    const slot = forecast.find((f) => f.day === d);
    if (slot) slot.due++;
  }

  // 12 週のカレンダー: 11 週前の月曜から今日まで
  const mondayOffset = (new Date(today).getDay() + 6) % 7;
  const calDays = 11 * 7 + mondayOffset + 1;
  const calCount = new Map<number, number>();
  for (const l of inRange(dayStart(today - (calDays - 1) * DAY + DAY / 2))) {
    const d = dayStart(l.reviewedAt);
    calCount.set(d, (calCount.get(d) ?? 0) + 1);
  }
  const calendar: Stats['calendar'] = [];
  for (let i = calDays - 1; i >= 0; i--) {
    const d = dayStart(today - i * DAY + DAY / 2);
    calendar.push({ day: d, reviews: calCount.get(d) ?? 0 });
  }

  const byHour: Stats['byHour'] = Array.from({ length: 24 }, () => ({ reviews: 0, correct: 0 }));
  for (const l of inRange(since(30))) {
    const h = byHour[new Date(l.reviewedAt).getHours()];
    h.reviews++;
    if (l.correct) h.correct++;
  }

  const firsts = logs.filter((l) => l.wasNew && l.mode === 'en2ja');
  const from30 = daily[0].day;
  let total = firsts.filter((l) => l.reviewedAt < from30).length;
  const learned: Stats['learned'] = daily.map((d) => {
    const added = firsts.filter((l) => dayStart(l.reviewedAt) === d.day).length;
    total += added;
    return { day: d.day, total, added };
  });

  return {
    calendar,
    byHour,
    learned,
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
