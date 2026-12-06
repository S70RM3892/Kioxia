/**
 * カードから出題内容（問題文と 4 択）を組み立てる。
 */
import type { Card, QuestionVariant, Sense, Word } from '../db/types';
import { buildChoices, choiceText, selectContextDistractors, selectDistractors, type Candidate } from './distractors';
import { hasMark } from './example';

export interface Question {
  card: Card;
  word: Word;
  sense: Sense;
  variant: QuestionVariant;
  /** en2ja で例文（訳なし）を添えるか */
  showExample: boolean;
  choices: string[];
  answerIndex: number;
}

export function senseCandidate(word: Word, sense: Sense): Candidate {
  return {
    wordId: word.id,
    senseId: sense.id,
    headword: word.headword,
    pos: sense.pos ?? word.pos,
    rank: word.rank,
    meaning: sense.meaning,
  };
}

export function buildCandidatePool(words: Map<string, Word>, senses: Iterable<Sense>): Candidate[] {
  const pool: Candidate[] = [];
  for (const s of senses) {
    const w = words.get(s.wordId);
    if (w) pool.push(senseCandidate(w, s));
  }
  return pool;
}

/** 「文脈で選ぶ」問題にするのに必要な正解回数 */
export const CONTEXT_MIN_CORRECT = 2;

/**
 * 多義語の en2ja で、例文があり、その語義に 2 回以上正解していれば「文脈で選ぶ」問題にする。
 */
export function isContextVariant(card: Card, sense: Sense, wordSenseCount: number): boolean {
  return (
    card.mode === 'en2ja' &&
    wordSenseCount >= 2 &&
    hasMark(sense.exampleEn) &&
    (card.correctCount ?? 0) >= CONTEXT_MIN_CORRECT
  );
}

export function buildQuestion(
  card: Card,
  data: { words: Map<string, Word>; senses: Map<string, Sense>; sensesByWord: Map<string, Sense[]> },
  pool: Candidate[],
  rng: () => number = Math.random,
  opts: { noHints?: boolean } = {},
): Question | null {
  const word = data.words.get(card.wordId);
  const sense = data.senses.get(card.senseId);
  if (!word || !sense) return null;
  const answer = senseCandidate(word, sense);
  const wordSenses = data.sensesByWord.get(word.id) ?? [sense];
  const answerWordMeanings = wordSenses.map((s) => s.meaning);
  const variant: QuestionVariant =
    !opts.noHints && isContextVariant(card, sense, wordSenses.length) ? 'context' : 'standard';
  const distractors =
    variant === 'context'
      ? selectContextDistractors({
          answer,
          siblings: wordSenses.filter((s) => s.id !== sense.id).map((s) => senseCandidate(word, s)),
          answerWordMeanings,
          pool,
          rng,
        })
      : selectDistractors({ answer, answerWordMeanings, pool, mode: card.mode, rng });
  const choices = buildChoices(answer, distractors, rng);
  // 多義語は例文（訳なし）を添えて、どの語義を問うているか分かるようにする
  const showExample = !opts.noHints && card.mode === 'en2ja' && hasMark(sense.exampleEn) && wordSenses.length > 1;
  return {
    card,
    word,
    sense,
    variant,
    showExample,
    choices: choices.map((c) => choiceText(c, card.mode)),
    answerIndex: choices.indexOf(answer),
  };
}
