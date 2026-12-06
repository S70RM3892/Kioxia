/**
 * レビューログの集計用ヘルパー（純粋関数）。
 * 評価の訂正は「元の行を残し、supersedes 付きの行を追加」で表すので、
 * 集計では置き換えられた行を除いた「有効な行」だけを数える。
 */
import type { ReviewLog } from '../db/types';

export function effectiveLogs<T extends Pick<ReviewLog, 'id' | 'supersedes'>>(logs: T[]): T[] {
  const superseded = new Set<string>();
  for (const l of logs) if (l.supersedes) superseded.add(l.supersedes);
  return logs.filter((l) => !superseded.has(l.id));
}

export interface TodayCounts {
  /** 今日導入した新しい語義（新規 en2ja カード）の数 */
  newSenses: number;
  /** 今日解放した新規 ja2en / cloze の数 */
  unlocked: number;
  /** 今日新しい語義を導入した単語 */
  introducedWords: Set<string>;
  /** 今日の解答数（訂正は数えない） */
  answers: number;
  /** 今日解答した語義 id → 解答したカード id（同じ語義を 1 日に別の形式で出さないために使う） */
  answeredSenses: Map<string, Set<string>>;
}

export function countToday(todayLogs: ReviewLog[]): TodayCounts {
  const logs = effectiveLogs(todayLogs);
  const newCards = new Map<string, ReviewLog>();
  for (const l of logs) if (l.wasNew && !newCards.has(l.cardId)) newCards.set(l.cardId, l);
  let newSenses = 0;
  let unlocked = 0;
  const introducedWords = new Set<string>();
  for (const l of newCards.values()) {
    if (l.mode === 'en2ja') {
      newSenses++;
      introducedWords.add(l.wordId);
    } else unlocked++;
  }
  const answeredSenses = new Map<string, Set<string>>();
  for (const l of logs) {
    const set = answeredSenses.get(l.senseId) ?? new Set<string>();
    set.add(l.cardId);
    answeredSenses.set(l.senseId, set);
  }
  return { newSenses, unlocked, introducedWords, answers: logs.length, answeredSenses };
}
