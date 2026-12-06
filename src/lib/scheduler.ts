/**
 * FSRS（ts-fsrs）との橋渡し。
 */
import { createEmptyCard, fsrs, Rating, type Card as FsrsCard, type Grade } from 'ts-fsrs';
import type { Card, CardMode, FsrsState, RatingValue } from '../db/types';
import { cardId } from './ids';

/** 正誤とユーザーの上書き評価から FSRS の評価を決める */
export type RatingOverride = 'hard' | 'good' | 'easy';

export function outcomeToRating(correct: boolean, override?: RatingOverride): RatingValue {
  if (!correct) return Rating.Again as RatingValue; // 不正解は常に Again（上書き不可）
  switch (override) {
    case 'hard':
      return Rating.Hard as RatingValue;
    case 'easy':
      return Rating.Easy as RatingValue;
    default:
      return Rating.Good as RatingValue;
  }
}

export function newCard(senseId: string, wordId: string, mode: CardMode, now: number): Card {
  const c = createEmptyCard(new Date(now));
  return {
    id: cardId(senseId, mode),
    senseId,
    wordId,
    mode,
    due: c.due.getTime(),
    stability: c.stability,
    difficulty: c.difficulty,
    elapsedDays: c.elapsed_days,
    scheduledDays: c.scheduled_days,
    learningSteps: c.learning_steps,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state as FsrsState,
    lastReview: null,
    firstCorrectAt: null,
    correctCount: 0,
    updatedAt: now,
    deleted: 0,
  };
}

function toFsrs(card: Card): FsrsCard {
  return {
    due: new Date(card.due),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: card.elapsedDays,
    scheduled_days: card.scheduledDays,
    learning_steps: card.learningSteps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    last_review: card.lastReview == null ? undefined : new Date(card.lastReview),
  };
}

export interface ReviewResult {
  card: Card;
  stateBefore: FsrsState;
  scheduledDays: number;
}

export function applyReview(
  card: Card,
  rating: RatingValue,
  now: number,
  desiredRetention: number,
  correct: boolean,
): ReviewResult {
  const scheduler = fsrs({ request_retention: desiredRetention, enable_fuzz: true });
  const { card: next, log } = scheduler.next(toFsrs(card), new Date(now), rating as Grade);
  return {
    stateBefore: card.state,
    scheduledDays: log.scheduled_days,
    card: {
      ...card,
      due: next.due.getTime(),
      stability: next.stability,
      difficulty: next.difficulty,
      elapsedDays: next.elapsed_days,
      scheduledDays: next.scheduled_days,
      learningSteps: next.learning_steps,
      reps: next.reps,
      lapses: next.lapses,
      state: next.state as FsrsState,
      lastReview: next.last_review ? next.last_review.getTime() : now,
      firstCorrectAt: card.firstCorrectAt ?? (correct ? now : null),
      correctCount: (card.correctCount ?? 0) + (correct ? 1 : 0),
      updatedAt: now,
    },
  };
}

/**
 * 同じ語義の別形式（きょうだいカード）に、同じ復習を映す。
 * 4 つの形式は同じ記憶を確かめているのに別々の日程を持つので、放っておくと 1 語義の復習が約 4 倍になる。
 * 復習段階のカードに正解したら、復習段階にいるきょうだいにも同じ評価の復習を適用して日程をそろえ、
 * 次に期日が来たときは「いちばん長く出していない形式」で出す（session.ts の出題形式の持ち回り）。
 * 映すのは記憶の状態と期日だけ。正解回数・出題した時刻は、実際に出したカードだけが持つ。
 * その形式で間違えたまま（recheck）のカードには映さない: 自分自身で確かめ直すまで日程を進めない。
 */
export function mirrorReview(sibling: Card, rating: RatingValue, now: number, desiredRetention: number): Card | null {
  if (sibling.state !== 2 || sibling.recheck || sibling.deleted) return null;
  const next = applyReview(sibling, rating, now, desiredRetention, true).card;
  return { ...next, correctCount: sibling.correctCount, firstCorrectAt: sibling.firstCorrectAt };
}
