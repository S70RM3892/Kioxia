/**
 * カードから出題内容（問題文と 4 択）を組み立てる。
 */
import { confusableWith } from '../data/confusable';
import { coreFor, type CoreMap } from './cores';
import type { AnswerStyle, Card, QuestionVariant, Sense, Word } from '../db/types';
import {
  buildChoices,
  choiceText,
  looksSynonymous,
  meaningsOverlap,
  selectContextDistractors,
  selectDistractors,
  type Candidate,
} from './distractors';
import { hasMark, senseExamples } from './example';
import { hashString, rotate, rotateFor, splitGlosses } from './glosses';

export interface Question {
  card: Card;
  word: Word;
  sense: Sense;
  variant: QuestionVariant;
  /** en2ja で例文（訳なし）を添えるか */
  showExample: boolean;
  /** 回答方式 */
  style: AnswerStyle;
  /** 表示する選択肢（自己判定は空） */
  choices: string[];
  /** 正解の位置（自己判定は -1） */
  answerIndex: number;
  /** 成立判定で見せる文（{{ }} 付き。本物の例文か誤用の文） */
  sentence?: string;
  /** 自己判定が続いたので選択式で確かめている */
  forced?: boolean;
  /** 問題に使う例文（語義の例文から順番に 1 つ。英→日の例文・文脈問題・穴埋め・判定の本物側） */
  example?: { en: string; ja: string };
  /** つづりを隠して音だけで出す（リスニング、または英→日の「発音のみ」） */
  audioOnly: boolean;
  /** 核のイメージ（文脈で選ぶ問題のヒントに出す。核から、この文での意味を考えさせる） */
  core?: string;
}

/** 語義の頭に付く句の但し書き（「（back and forth で）」など、英字を含む「〜で」） */
const PHRASE_NOTE = /（[^）]*[A-Za-z][^）]*で）/;
const plainPools = new WeakMap<Candidate[], Candidate[]>();
function plainPoolOf(pool: Candidate[]): Candidate[] {
  let p = plainPools.get(pool);
  if (!p) plainPools.set(pool, (p = pool.filter((c) => !PHRASE_NOTE.test(c.meaning))));
  return p;
}

export function senseCandidate(word: Word, sense: Sense): Candidate {
  return {
    wordId: word.id,
    senseId: sense.id,
    headword: word.headword,
    pos: sense.pos ?? word.pos,
    rank: word.rank,
    meaning: sense.meaning,
    ...(sense.core?.length ? { core: sense.core } : {}),
    ...(sense.paraphrase?.length ? { paraphrase: sense.paraphrase } : {}),
    ...(sense.emoji ? { emoji: sense.emoji } : {}),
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
export function isContextVariant(card: Card, sense: Sense, wordSenseCount: number, hasCore = false): boolean {
  return (
    card.mode === 'en2ja' &&
    wordSenseCount >= 2 &&
    hasMark(sense.exampleEn) &&
    // 核のある語は最初から: 訳語を見つける問題ではなく、核からこの文での意味を考える問題にする
    (hasCore || (card.correctCount ?? 0) >= CONTEXT_MIN_CORRECT)
  );
}

export interface QuestionOptions {
  /** テスト: 例文・文脈問題なし、回答方式は日本語の 4 択だけ */
  noHints?: boolean;
  /** 「文脈で選ぶ」問題（同じ単語の別の意味を誤答に並べる）を出さない */
  noContext?: boolean;
  /** 使う回答方式（en2ja だけに効く）。省略時は日本語の 4 択 */
  styles?: AnswerStyle[];
  /** 自己判定で続けて「覚えてた」とできる回数 */
  selfGradeLimit?: number;
  /** 4 択の訳語を 1 つずつ順番に見せる */
  rotateGlosses?: boolean;
  /** 英→日を「発音のみ」で出す（音声が使える端末のときだけ true を渡す） */
  audioOnly?: boolean;
  /** 核のイメージの表（読み込み済みなら渡す）。核のある多義語は、文脈で選ぶ問題にして核をヒントに出す */
  cores?: CoreMap | null;
}

type Data = { words: Map<string, Word>; senses: Map<string, Sense>; sensesByWord: Map<string, Sense[]> };

/** 成熟（復習間隔 21 日以上）していないか */
export const MATURE_DAYS = 21;
const isYoung = (c: Card) => c.state !== 2 || c.scheduledDays < MATURE_DAYS;

/** 補助データの有無などから、そのカードで使える回答方式か（誤答が足りるかは組み立てるときに確かめる） */
export function styleApplies(style: AnswerStyle, card: Card, sense: Sense): boolean {
  switch (style) {
    case 'ja4':
    case 'self':
      return true;
    case 'kanji':
      return !!sense.core?.length;
    case 'binary':
      // 粗い二択なので覚えはじめ・若いカードだけ。仕分けの確認問題（知ってる）には使わない
      return !!sense.core?.length && !!sense.contrast?.length && isYoung(card) && card.triage !== 'known';
    case 'paraphrase':
      return !!sense.paraphrase?.length;
    case 'judge':
      return !!sense.misuse && hasMark(sense.exampleEn) && card.triage !== 'known';
    case 'emoji':
      return !!sense.emoji;
  }
}

/**
 * 出題する回答方式の候補を、試す順に返す。
 * - en2ja 以外の向き・テストは日本語の 4 択だけ
 * - 有効な方式のうちカードに使えるものを、表示回数（reps）に応じて順番に回す
 * - 自己判定が規定回数続いたら、次は選択式（漢字ラベルが有効ならそれ、なければ日本語の 4 択）で確かめる
 * - 何も使えなければ日本語の 4 択
 */
export function styleOrder(card: Card, sense: Sense, opts: QuestionOptions): { order: AnswerStyle[]; forced: boolean } {
  const enabled = opts.styles?.length ? opts.styles : (['ja4'] as AnswerStyle[]);
  if (card.mode !== 'en2ja' || opts.noHints) return { order: ['ja4'], forced: false };
  const limit = opts.selfGradeLimit ?? 3;
  if (enabled.includes('self') && (card.selfStreak ?? 0) >= limit) {
    const order: AnswerStyle[] = enabled.includes('kanji') && styleApplies('kanji', card, sense) ? ['kanji', 'ja4'] : ['ja4'];
    return { order, forced: true };
  }
  const usable = enabled.filter((st) => styleApplies(st, card, sense));
  if (usable.length === 0) return { order: ['ja4'], forced: false };
  const start = (card.reps + (hashString(card.id) % 7)) % usable.length;
  const order = [...usable.slice(start), ...usable.slice(0, start)];
  if (!order.includes('ja4')) order.push('ja4');
  return { order, forced: false };
}

// 補助データを持つ候補だけのプール（プールごとに 1 回だけ作る。誤答選びの索引もこの配列ごとに作られる）
const fieldPools = new WeakMap<Candidate[], { core: Candidate[]; paraphrase: Candidate[]; emoji: Candidate[] }>();
function poolsOf(pool: Candidate[]) {
  let p = fieldPools.get(pool);
  if (!p) {
    p = {
      core: pool.filter((c) => c.core?.length),
      paraphrase: pool.filter((c) => c.paraphrase?.length),
      emoji: pool.filter((c) => c.emoji),
    };
    fieldPools.set(pool, p);
  }
  return p;
}

const intersects = (a: readonly string[] = [], b: readonly string[] = []) => a.some((x) => b.includes(x));

/** 候補から、表示が重ならない count 個を取る */
function uniqueByDisplay(cands: Candidate[], show: (c: Candidate) => string, taken: string[], count: number) {
  const out: { c: Candidate; text: string }[] = [];
  const seen = new Set(taken);
  for (const c of cands) {
    const t = show(c);
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ c, text: t });
    if (out.length >= count) break;
  }
  return out;
}

function shuffleWithAnswer(answer: string, others: string[], rng: () => number): { choices: string[]; answerIndex: number } {
  const all = [answer, ...others];
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return { choices: all, answerIndex: all.indexOf(answer) };
}

export function buildQuestion(
  card: Card,
  data: Data,
  pool: Candidate[],
  rng: () => number = Math.random,
  opts: QuestionOptions = {},
): Question | null {
  const word = data.words.get(card.wordId);
  const sense = data.senses.get(card.senseId);
  if (!word || !sense) return null;
  const { order, forced } = styleOrder(card, sense, opts);
  for (const style of order) {
    const q = buildWithStyle(style, card, word, sense, data, pool, rng, opts);
    if (q) return forced ? { ...q, forced } : q;
  }
  return null;
}

/** カタカナだけの訳語を外す（それしか無ければそのまま） */
export function preferNonKatakana(glosses: string[]): string[] {
  const rest = glosses.filter((g) => !/^[\p{Script=Katakana}ー・]+$/u.test(g.trim()));
  return rest.length ? rest : glosses;
}

function buildWithStyle(
  style: AnswerStyle,
  card: Card,
  word: Word,
  sense: Sense,
  data: Data,
  pool: Candidate[],
  rng: () => number,
  opts: QuestionOptions,
): Question | null {
  const answer = senseCandidate(word, sense);
  const wordSenses = data.sensesByWord.get(word.id) ?? [sense];
  const answerWordMeanings = wordSenses.map((s) => s.meaning);
  const answerWordCores = wordSenses.flatMap((s) => s.core ?? []);
  const avoidHeadwords = confusableWith(word.headword);
  const n = card.reps; // このカードを何回出したか（訳語・ラベルの出し分けに使う）
  const coreEntry = opts.noHints ? null : coreFor(opts.cores ?? null, word, wordSenses);
  // 同綴異義（核とは無関係）の語義には、核をヒントにしない
  const core = coreEntry && !coreEntry.branches[wordSenses.indexOf(sense)]?.unrelated ? coreEntry.core : undefined;
  // ニュアンス違いにすぎない語義（discomfort の「不快感」と「居心地の悪さ」）は、文脈で選ばせても間違い探しになる。
  // 誤答にせず、はっきり別の語義が 1 つも無い単語は文脈問題にしない
  const nearOf = coreEntry?.near;
  const myGroup = nearOf?.[wordSenses.indexOf(sense)] ?? 0;
  // 「（the former で）前者」のような句の但し書きは、例文にその句があれば答えを教え、無ければ消去できてしまう。
  // 但し書きのある語義は文脈問題の正解にも誤答にもしない
  const distinct = wordSenses.filter(
    (s, i) => s.id !== sense.id && !(myGroup !== 0 && nearOf?.[i] === myGroup) && !PHRASE_NOTE.test(s.meaning),
  );
  const context =
    !PHRASE_NOTE.test(sense.meaning) &&
    !opts.noHints && !opts.noContext && (style === 'ja4' || style === 'kanji') && distinct.length > 0 && isContextVariant(card, sense, wordSenses.length, !!core);
  const variant: QuestionVariant = context ? 'context' : 'standard';
  // 多義語は例文（訳なし）を添えて、どの語義を問うているか分かるようにする（判定問題は文そのものを見せる）
  const showExample =
    !opts.noHints && card.mode === 'en2ja' && style !== 'judge' && hasMark(sense.exampleEn) && wordSenses.length > 1;
  // 例文は出すたびに別のものを（表示回数で順番に）
  const exs = senseExamples(sense);
  const example = exs.length ? rotate(exs, n) : undefined;
  const audioOnly = card.mode === 'listen' || (card.mode === 'en2ja' && !!opts.audioOnly);
  const base = { card, word, sense, variant, showExample, style, example, audioOnly, ...(context && core ? { core } : {}) };
  // 「（point out で）～を指摘する」のような句の但し書きつきの訳は、他の語の誤答に混ぜると一目で外せる
  const plain = PHRASE_NOTE.test(sense.meaning) ? pool : plainPoolOf(pool);
  const siblings = distinct.map((s) => senseCandidate(word, s));

  switch (style) {
    case 'ja4': {
      const distractors = context
        ? selectContextDistractors({ answer, siblings, answerWordMeanings, answerWordCores, avoidHeadwords, pool: plain, rng })
        : selectDistractors({ answer, answerWordMeanings, answerWordCores, avoidHeadwords, pool: plain, mode: card.mode, rng });
      const glossMode = card.mode !== 'ja2en' && card.mode !== 'cloze' && opts.rotateGlosses;
      if (!glossMode) {
        const choices = buildChoices(answer, distractors, rng);
        return { ...base, choices: choices.map((c) => choiceText(c, card.mode)), answerIndex: choices.indexOf(answer) };
      }
      // 訳語を 1 つずつ見せる。重なりの判定は意味全体で済んでいるので、ここでは表示の重複だけ避ける
      // カタカナだけの訳語（キャビネット）は見出し語の音そのままで答えが透けるので、ほかの訳語があればそちらを見せる
      const shown = rotate(preferNonKatakana(splitGlosses(answer.meaning)), n);
      // 同じ単語の別の語義を誤答にするとき、正解と紛らわしい訳語（「集中」に対する「集中すること」）は 1 つだけでは見せない
      const clean = (c: Candidate) => {
        const gs = preferNonKatakana(splitGlosses(c.meaning));
        const ok = gs.filter((g) => !looksSynonymous(g, answer.meaning));
        return ok.length ? ok : gs;
      };
      const others = distractors.map((c) => rotateFor(clean(c), n, c.senseId));
      const seen = new Set([shown]);
      const texts = others.map((t, i) => {
        const full = distractors[i].meaning;
        const pick = seen.has(t) ? full : t;
        seen.add(pick);
        return pick;
      });
      return { ...base, ...shuffleWithAnswer(shown, texts, rng) };
    }
    case 'kanji': {
      const mine = sense.core ?? [];
      if (!mine.length) return null;
      const sibCores = wordSenses.filter((s) => s.id !== sense.id).flatMap((s) => s.core ?? []);
      const shown = rotate(mine, n);
      const showC = (c: Candidate) => rotateFor(c.core!, n, c.senseId);
      let picks: { c: Candidate; text: string }[] = [];
      if (context) {
        const sibs = siblings.filter((c) => c.core?.length && !intersects(c.core, mine) && !meaningsOverlap(c.meaning, sense.meaning));
        picks = uniqueByDisplay(shuffle(sibs, rng), showC, [shown], 3);
      }
      if (picks.length < 3) {
        const more = selectDistractors({
          answer,
          answerWordMeanings,
          answerWordCores,
          avoidHeadwords,
          pool: poolsOf(pool).core,
          mode: 'en2ja',
          rng,
          count: 6,
          accept: (c) => !intersects(c.core, mine) && !intersects(c.core, sibCores),
        });
        picks = [...picks, ...uniqueByDisplay(more, showC, [shown, ...picks.map((p) => p.text)], 3 - picks.length)];
      }
      if (picks.length < 3) return null;
      return { ...base, ...shuffleWithAnswer(shown, picks.map((p) => p.text), rng) };
    }
    case 'paraphrase': {
      const mine = sense.paraphrase ?? [];
      if (!mine.length) return null;
      const shown = rotate(mine, n);
      const more = selectDistractors({
        answer,
        answerWordMeanings,
        answerWordCores,
        avoidHeadwords,
        pool: poolsOf(pool).paraphrase,
        mode: 'en2ja',
        rng,
        count: 6,
        accept: (c) => !intersects(c.paraphrase, mine),
      });
      const picks = uniqueByDisplay(more, (c) => rotateFor(c.paraphrase!, n, c.senseId), [shown], 3);
      if (picks.length < 3) return null;
      return { ...base, ...shuffleWithAnswer(shown, picks.map((p) => p.text), rng) };
    }
    case 'emoji': {
      if (!sense.emoji) return null;
      const more = selectDistractors({
        answer,
        answerWordMeanings,
        answerWordCores,
        avoidHeadwords,
        pool: poolsOf(pool).emoji,
        mode: 'en2ja',
        rng,
        count: 6,
        accept: (c) => c.emoji !== sense.emoji,
      });
      const picks = uniqueByDisplay(more, (c) => c.emoji!, [sense.emoji], 3);
      if (picks.length < 3) return null;
      return { ...base, ...shuffleWithAnswer(sense.emoji, picks.map((p) => p.text), rng) };
    }
    case 'binary': {
      if (!sense.core?.length || !sense.contrast?.length) return null;
      const right = rotate(sense.core, n);
      const wrong = rotate(sense.contrast, n);
      return { ...base, ...shuffleWithAnswer(right, [wrong], rng) };
    }
    case 'judge': {
      if (!sense.misuse || !example) return null;
      const misuse = rng() < 0.5;
      return { ...base, sentence: misuse ? sense.misuse : example.en, choices: ['○', '×'], answerIndex: misuse ? 1 : 0 };
    }
    case 'self':
      return { ...base, choices: [], answerIndex: -1 };
  }
}

function shuffle<T>(xs: T[], rng: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
