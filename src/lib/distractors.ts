/**
 * 誤答選択肢（ディストラクタ）の選択。純粋関数。
 *
 * 規則:
 * - 正解と同じ単語の別語義は使わない（多義語の別の意味が「正解」に見えてしまうため）
 * - 同じ品詞を優先し、足りないときだけ他品詞で補う
 * - 頻度順位が近いものを優先（近い候補群からランダムに選ぶ）
 * - 表示文字列が正解と重複するもの、意味が正解語のいずれかの語義と重なるもの
 *   （＝実質的に正解になってしまう同義語）は使わない
 * - 訳語の語幹が同じもの（広範囲にわたる / 広範囲の）、概念ラベルが同じものも同義語として使わない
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
  /** 回答方式の補助データ（あれば） */
  core?: string[];
  paraphrase?: string[];
  emoji?: string;
}

export interface DistractorInput {
  /** 正解の語義 */
  answer: Candidate;
  /** 正解の単語の全語義の意味（同義語チェック用） */
  answerWordMeanings: string[];
  /** 正解の単語の全語義の概念ラベル（同じラベルを持つ語は同義語とみなして誤答にしない）。無ければ正解の語義のものだけ使う */
  answerWordCores?: string[];
  /** 誤答にしない見出し語（意味が近いと報告された組） */
  avoidHeadwords?: Set<string>;
  /** 候補プール（全語義）。正解自身が含まれていてもよい */
  pool: Candidate[];
  mode: CardMode;
  count?: number;
  /** 0 以上 1 未満を返す乱数（テストで固定するため注入可能） */
  rng?: () => number;
  /** 近い順にこの数までの候補からランダムに選ぶ */
  nearWindow?: number;
  /** 追加の条件（漢字ラベルが正解と同じものを除く、など） */
  accept?: (c: Candidate) => boolean;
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
// 意味の断片は何度も使うので文字列ごとに覚えておく（数千語のプールで毎回正規表現を回さない）
const partsCache = new Map<string, Set<string>>();
function partsOf(meaning: string): Set<string> {
  let p = partsCache.get(meaning);
  if (!p) {
    if (partsCache.size > 50_000) partsCache.clear();
    p = new Set(meaningParts(meaning));
    partsCache.set(meaning, p);
  }
  return p;
}

/**
 * 訳語の語幹: 先頭の漢字・カタカナの連なり（2 字以上）。
 * 「広範囲にわたる」と「広範囲の」のように、語尾だけが違う同義の訳語を見つけるために使う。
 */
export function stemOf(part: string): string | null {
  const m = part.match(/^[\p{Script=Han}\p{Script=Katakana}ー々]{2,}/u);
  return m ? m[0] : null;
}

const stemsCache = new Map<string, Set<string>>();
function stemsOf(meaning: string): Set<string> {
  let p = stemsCache.get(meaning);
  if (!p) {
    if (stemsCache.size > 50_000) stemsCache.clear();
    p = new Set([...partsOf(meaning)].map(stemOf).filter((x): x is string => x !== null));
    stemsCache.set(meaning, p);
  }
  return p;
}

export function meaningsOverlap(a: string, b: string): boolean {
  if (normalizeText(a) === normalizeText(b)) return true;
  const pa = partsOf(a);
  const pb = partsOf(b);
  for (const p of pa) if (pb.has(p)) return true;
  return false;
}

/**
 * 別の単語どうしが同義に見えるか: 訳語が重なるか、語尾だけ違う（広範囲にわたる / 広範囲の）。
 * 同じ単語の語義どうし（減少 / 減少する）には使わない。
 */
export function looksSynonymous(a: string, b: string): boolean {
  if (meaningsOverlap(a, b)) return true;
  const sa = stemsOf(a);
  const sb = stemsOf(b);
  for (const p of sa) if (sb.has(p)) return true;
  return false;
}

/** other の訳語がどれも answer の訳語と語幹まで同じ（＝見分ける手がかりが語尾しかない）か */
export function whollyConfusable(answer: string, other: string): boolean {
  const parts = [...partsOf(other)];
  return parts.length > 0 && parts.every((p) => looksSynonymous(p, answer));
}

// プールを頻度順に並べたもの（プールの配列ごとに 1 回だけ作る）
const sortedPools = new WeakMap<Candidate[], Candidate[]>();
function byRank(pool: Candidate[]): Candidate[] {
  let s = sortedPools.get(pool);
  if (!s) {
    s = [...pool].sort((a, b) => a.rank - b.rank || a.senseId.localeCompare(b.senseId));
    sortedPools.set(pool, s);
  }
  return s;
}

/**
 * 頻度が answerRank に近い順に、条件を満たす候補を返す（全件を並べ替えず、近いところから外へ広げる）。
 * 同じ距離の候補は senseId 順。
 */
function* nearest(sorted: Candidate[], answerRank: number, ok: (c: Candidate) => boolean): Generator<Candidate> {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].rank < answerRank) lo = mid + 1;
    else hi = mid;
  }
  let l = lo - 1;
  let r = lo;
  while (l >= 0 || r < sorted.length) {
    const dl = l >= 0 ? answerRank - sorted[l].rank : Infinity;
    const dr = r < sorted.length ? sorted[r].rank - answerRank : Infinity;
    const d = Math.min(dl, dr);
    // 同じ距離の候補をまとめて取り出し、senseId 順に並べる
    const group: Candidate[] = [];
    while (l >= 0 && answerRank - sorted[l].rank === d) group.push(sorted[l--]);
    while (r < sorted.length && sorted[r].rank - answerRank === d) group.push(sorted[r++]);
    group.sort((a, b) => a.senseId.localeCompare(b.senseId));
    for (const c of group) if (ok(c)) yield c;
  }
}

export function selectDistractors(input: DistractorInput): Candidate[] {
  const { answer, answerWordMeanings, pool, mode } = input;
  const count = input.count ?? 3;
  const rng = input.rng ?? Math.random;
  const nearWindow = input.nearWindow ?? 8;

  const answerText = normalizeText(choiceText(answer, mode));
  const answerHead = normalizeText(answer.headword);
  const meanings = [answer.meaning, ...answerWordMeanings];

  const cores = new Set([...(answer.core ?? []), ...(input.answerWordCores ?? [])]);

  const usable = (c: Candidate) => {
    if (c.wordId === answer.wordId) return false;
    if (normalizeText(c.headword) === answerHead) return false;
    if (input.avoidHeadwords?.has(c.headword)) return false;
    if (normalizeText(choiceText(c, mode)) === answerText) return false;
    // 意味が正解語のどれかの語義と重なる → 正解が 2 つになるので除外
    if (meanings.some((m) => looksSynonymous(m, c.meaning))) return false;
    // 概念ラベルが 1 つでも同じ（extensive と widespread はどちらも「広範」）→ 同義語なので除外
    if (c.core?.some((k) => cores.has(k))) return false;
    if (input.accept && !input.accept(c)) return false;
    return true;
  };
  const sorted = byRank(pool);
  const tiers = [(c: Candidate) => c.pos === answer.pos && usable(c), (c: Candidate) => c.pos !== answer.pos && usable(c)];

  const chosen: Candidate[] = [];
  const usedTexts = new Set<string>([answerText]);
  const usedWords = new Set<string>([answer.wordId]);

  const pickFrom = (ok: (c: Candidate) => boolean) => {
    // 頻度の近い順に、重複を除いて nearWindow 件まで集め、その中からランダムに選ぶ
    const size = Math.max(nearWindow, count);
    const window: Candidate[] = [];
    const seenText = new Set(usedTexts);
    const seenWord = new Set(usedWords);
    for (const c of nearest(sorted, answer.rank, ok)) {
      const t = normalizeText(choiceText(c, mode));
      if (seenText.has(t) || seenWord.has(c.wordId)) continue;
      seenText.add(t);
      seenWord.add(c.wordId);
      window.push(c);
      if (window.length >= size) break;
    }
    while (chosen.length < count && window.length > 0) {
      const i = Math.floor(rng() * window.length);
      const [c] = window.splice(i, 1);
      // 選択肢同士の意味重なりも避ける（en2ja で同義の選択肢が 2 つ並ばないように）
      if (chosen.some((x) => looksSynonymous(x.meaning, c.meaning) || (x.core && c.core?.some((k) => x.core!.includes(k))))) continue;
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
  answerWordCores?: string[];
  avoidHeadwords?: Set<string>;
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
  // 品詞だけ違う同じ内容の語義（逮捕 / ～を逮捕する）は、文脈で選ぶ意味がない間違い探しになるので誤答にしない
  const sibs = input.siblings.filter(
    (s) => s.senseId !== input.answer.senseId && !meaningsOverlap(s.meaning, input.answer.meaning) && !whollyConfusable(input.answer.meaning, s.meaning),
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
        answerWordCores: input.answerWordCores,
        avoidHeadwords: input.avoidHeadwords,
        pool: input.pool,
        mode: 'en2ja',
        count: count - chosen.length,
        rng,
      }),
    );
  }
  return chosen;
}
