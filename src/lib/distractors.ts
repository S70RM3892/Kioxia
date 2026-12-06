/**
 * 誤答選択肢（ディストラクタ）の選択。純粋関数。
 *
 * 規則:
 * - 正解と同じ単語の別語義は使わない（多義語の別の意味が「正解」に見えてしまうため）
 * - 同じ品詞を優先し、足りないときだけ他品詞で補う
 * - 頻度順位が近いものを優先（近い候補群からランダムに選ぶ）
 * - 表示文字列が正解と重複するもの、意味が正解語のいずれかの語義と重なるもの
 *   （＝実質的に正解になってしまう同義語）は使わない
 * - 選択肢同士も重複させない
 */
import type { CardMode, PartOfSpeech } from '../db/types';

export interface Candidate {
  wordId: string;
  senseId: string;
  headword: string;
  pos: PartOfSpeech;
  rank: number;
  meaning: string;
}

export interface DistractorInput {
  /** 正解の語義 */
  answer: Candidate;
  /** 正解の単語の全語義の意味（同義語チェック用） */
  answerWordMeanings: string[];
  /** 候補プール（全語義）。正解自身が含まれていてもよい */
  pool: Candidate[];
  mode: CardMode;
  count?: number;
  /** 0 以上 1 未満を返す乱数（テストで固定するため注入可能） */
  rng?: () => number;
  /** 近い順にこの数までの候補からランダムに選ぶ */
  nearWindow?: number;
}

/** 選択肢として表示する文字列 */
export function choiceText(c: Candidate, mode: CardMode): string {
  return mode === 'en2ja' || mode === 'listen' ? c.meaning : c.headword;
}

/** 意味の文字列を比較用の断片に分ける（「、」「；」「/」区切り、～ や括弧注記を除去） */
export function meaningParts(meaning: string): string[] {
  return meaning
    .replace(/[（(][^）)]*[）)]/g, '')
    // 〈人〉〈問題など〉のような目的語の注記は ～ と同じ扱い（後ろの助詞ごと落とす）
    .replace(/〈[^〉]*〉/g, '～')
    .split(/[、，,；;／/・]/)
    .map((p) => normalizeJa(p))
    .filter((p) => p.length > 0);
}

function normalizeJa(s: string): string {
  return s
    .trim()
    .replace(/^[～〜~][をにがでとのへはもよりだ]{0,2}/u, '')
    .replace(/[～〜~]/g, '')
    .replace(/[をにがでとのへはも]$/u, '')
    .replace(/\s+/g, '')
    .trim();
}

export function normalizeText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** 2 つの意味が重なるか（断片が 1 つでも一致すれば重なりとみなす） */
export function meaningsOverlap(a: string, b: string): boolean {
  const pa = meaningParts(a);
  const pb = new Set(meaningParts(b));
  if (normalizeText(a) === normalizeText(b)) return true;
  return pa.some((p) => pb.has(p));
}

export function selectDistractors(input: DistractorInput): Candidate[] {
  const { answer, answerWordMeanings, pool, mode } = input;
  const count = input.count ?? 3;
  const rng = input.rng ?? Math.random;
  const nearWindow = input.nearWindow ?? 8;

  const answerText = normalizeText(choiceText(answer, mode));
  const answerHead = normalizeText(answer.headword);
  const meanings = [answer.meaning, ...answerWordMeanings];

  const usable = pool.filter((c) => {
    if (c.wordId === answer.wordId) return false;
    if (normalizeText(c.headword) === answerHead) return false;
    if (normalizeText(choiceText(c, mode)) === answerText) return false;
    // 意味が正解語のどれかの語義と重なる → 正解が 2 つになるので除外
    if (meanings.some((m) => meaningsOverlap(m, c.meaning))) return false;
    return true;
  });

  const tiers = [usable.filter((c) => c.pos === answer.pos), usable.filter((c) => c.pos !== answer.pos)];

  const chosen: Candidate[] = [];
  const usedTexts = new Set<string>([answerText]);
  const usedWords = new Set<string>([answer.wordId]);

  const pickFrom = (group: Candidate[]) => {
    // 頻度の近い順
    const sorted = [...group].sort(
      (a, b) =>
        Math.abs(a.rank - answer.rank) - Math.abs(b.rank - answer.rank) ||
        a.senseId.localeCompare(b.senseId),
    );
    // 重複を除いた上で、近い nearWindow 件からランダムに選ぶ
    const deduped: Candidate[] = [];
    const seenText = new Set(usedTexts);
    const seenWord = new Set(usedWords);
    for (const c of sorted) {
      const t = normalizeText(choiceText(c, mode));
      if (seenText.has(t) || seenWord.has(c.wordId)) continue;
      seenText.add(t);
      seenWord.add(c.wordId);
      deduped.push(c);
    }
    const window = deduped.slice(0, Math.max(nearWindow, count));
    while (chosen.length < count && window.length > 0) {
      const i = Math.floor(rng() * window.length);
      const [c] = window.splice(i, 1);
      // 選択肢同士の意味重なりも避ける（en2ja で同義の選択肢が 2 つ並ばないように）
      if (chosen.some((x) => meaningsOverlap(x.meaning, c.meaning))) continue;
      chosen.push(c);
      usedTexts.add(normalizeText(choiceText(c, mode)));
      usedWords.add(c.wordId);
    }
  };

  for (const tier of tiers) {
    if (chosen.length >= count) break;
    pickFrom(tier);
  }
  return chosen;
}

/** 正解と誤答を混ぜてシャッフルした選択肢を作る */
export function buildChoices(
  answer: Candidate,
  distractors: Candidate[],
  rng: () => number = Math.random,
): Candidate[] {
  const all = [answer, ...distractors];
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all;
}

export interface ContextInput {
  /** 正解の語義 */
  answer: Candidate;
  /** 同じ単語の他の語義 */
  siblings: Candidate[];
  /** 正解の単語の全語義の意味 */
  answerWordMeanings: string[];
  pool: Candidate[];
  count?: number;
  rng?: () => number;
}

/**
 * 「文脈で選ぶ」問題の誤答。同じ単語の他の語義を誤答にし（最大 count 個）、
 * 足りない分は通常の誤答で補う。正解と意味が重なる語義は使わない。
 */
export function selectContextDistractors(input: ContextInput): Candidate[] {
  const count = input.count ?? 3;
  const rng = input.rng ?? Math.random;
  const sibs = input.siblings.filter(
    (s) => s.senseId !== input.answer.senseId && !meaningsOverlap(s.meaning, input.answer.meaning),
  );
  // シャッフルして count 個まで
  for (let i = sibs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [sibs[i], sibs[j]] = [sibs[j], sibs[i]];
  }
  const chosen = sibs.slice(0, count);
  if (chosen.length < count) {
    chosen.push(
      ...selectDistractors({
        answer: input.answer,
        answerWordMeanings: input.answerWordMeanings,
        pool: input.pool,
        mode: 'en2ja',
        count: count - chosen.length,
        rng,
      }),
    );
  }
  return chosen;
}
