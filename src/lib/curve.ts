/**
 * 忘却曲線（統計画面の図のための純粋関数）。
 * - modelCurve: いまの目標定着率で、覚えた語が復習のたびにどう忘れにくくなるか（FSRS の式そのもの）
 * - measuredRetention: 実際の解答記録から、前回からの日数ごとの正答率
 */
import { createEmptyCard, fsrs, forgetting_curve, generatorParameters, Rating, type Card as FsrsCard } from 'ts-fsrs';
import type { ReviewLog } from '../db/types';
import { effectiveLogs } from './logs';

const DAY = 24 * 3600 * 1000;

export interface CurveSegment {
  /** この区間のはじまり（復習した日。0 = 覚えた日） */
  from: number;
  /** 次の復習の日（図の右端で切れる場合はそこまで） */
  to: number;
  /** 次の復習までの間隔（日） */
  interval: number;
  /** 記憶の安定度（日）: 思い出せる確率が 90% に落ちるまでの日数 */
  stability: number;
  /** 区間内の点（day は覚えた日からの日数、r は思い出せる確率 0〜1） */
  points: { day: number; r: number }[];
}

export interface ModelCurve {
  /** 復習するたびの区間（のこぎり形） */
  segments: CurveSegment[];
  /** 一度覚えたきり復習しなかった場合 */
  noReview: { day: number; r: number }[];
  days: number;
}

/** 連続で正解し続けた場合の、覚えてから days 日間の忘却曲線 */
export function modelCurve(retention: number, days = 60): ModelCurve {
  const params = generatorParameters({ request_retention: retention, enable_fuzz: false });
  const f = fsrs(params);
  const R = (t: number, s: number) => forgetting_curve(params.w, t, s);
  const sample = (from: number, to: number, s: number, offset = 0) => {
    const n = Math.max(2, Math.min(40, Math.ceil((to - from) * 2)));
    return Array.from({ length: n + 1 }, (_, i) => {
      const day = from + ((to - from) * i) / n;
      return { day, r: R(day - from + offset, s) };
    });
  };
  // 覚えた日: 正解 → 10 分後にもう一度正解して復習段階へ
  let card: FsrsCard = f.next(createEmptyCard(new Date(0)), new Date(0), Rating.Good).card;
  card = f.next(card, new Date(10 * 60_000), Rating.Good).card;
  const first = card.stability;
  const segments: CurveSegment[] = [];
  let at = 0;
  while (at < days) {
    const interval = Math.max(1, card.scheduled_days);
    const to = Math.min(days, at + interval);
    segments.push({ from: at, to, interval, stability: card.stability, points: sample(at, to, card.stability) });
    at += interval;
    if (at >= days) break;
    card = f.next(card, new Date(at * DAY), Rating.Good).card;
  }
  return { segments, noReview: sample(0, days, first), days };
}

export interface RetentionBucket {
  label: string;
  /** 前回の解答からの日数（以上・未満） */
  from: number;
  to: number;
  reviews: number;
  correct: number;
  accuracy: number | null;
}

const BUCKETS: [string, number, number][] = [
  ['1 日', 0.5, 1.5],
  ['2〜3 日', 1.5, 3.5],
  ['4〜7 日', 3.5, 7.5],
  ['8〜14 日', 7.5, 14.5],
  ['15〜30 日', 14.5, 30.5],
  ['31〜90 日', 30.5, 90.5],
  ['91 日〜', 90.5, Infinity],
];

/**
 * 実測の忘却: 復習段階のカードへの解答を、同じカードの前回の解答からの日数で分けた正答率。
 * 半日未満（同じ日の解き直し）は数えない。
 */
export function measuredRetention(rawLogs: ReviewLog[]): RetentionBucket[] {
  const logs = effectiveLogs(rawLogs)
    .filter((l) => !l.deleted)
    .sort((a, b) => a.reviewedAt - b.reviewedAt);
  const out: RetentionBucket[] = BUCKETS.map(([label, from, to]) => ({ label, from, to, reviews: 0, correct: 0, accuracy: null }));
  const last = new Map<string, number>();
  for (const l of logs) {
    const prev = last.get(l.cardId);
    last.set(l.cardId, l.reviewedAt);
    if (prev === undefined || l.stateBefore !== 2) continue;
    const days = (l.reviewedAt - prev) / DAY;
    const b = out.find((x) => days >= x.from && days < x.to);
    if (!b) continue;
    b.reviews++;
    if (l.correct) b.correct++;
  }
  for (const b of out) b.accuracy = b.reviews ? b.correct / b.reviews : null;
  return out;
}
