/**
 * 聞き流し（音声だけで流して復習する）の組み立て。画面や音声 API には触れない純粋な部分:
 * どの語を流すか（セット・範囲・順番）、1 語義ごとに何をどの言語で読むか、読み上げ用の文の整え方。
 */
import { STAGE_LEVELS, type Sense, type Stage, type Word } from '../db/types';
import type { CoreEntry } from '../data/parse';
import { plainExample } from './example';

// ---------------- セット ----------------

export type ListenSetId = 'all' | 'kyotsu' | 'niji' | 'sainankan' | 'kyodai' | 'yosou' | 'today' | 'weak' | 'starred';
export type ListenSetGroup = 'level' | 'tag' | 'review';

export interface ListenSetDef {
  id: ListenSetId;
  label: string;
  group: ListenSetGroup;
  /** レベルのセット: 学習段階 */
  stage?: Stage;
  /** タグのセット: タグ */
  tag?: string;
}

export const LISTEN_SETS: ListenSetDef[] = [
  { id: 'all', label: '全部', group: 'level', stage: 'all' },
  { id: 'kyotsu', label: '共テ（A1〜B1）', group: 'level', stage: 'kyotsu' },
  { id: 'niji', label: '二次・難関（B2）', group: 'level', stage: 'niji' },
  { id: 'sainankan', label: '最難関（C1・C2）', group: 'level', stage: 'sainankan' },
  { id: 'kyodai', label: '京大に出た語', group: 'tag', tag: '京大' },
  { id: 'yosou', label: '予想', group: 'tag', tag: '予想' },
  { id: 'today', label: '今日やった語', group: 'review' },
  { id: 'weak', label: '苦手な語', group: 'review' },
  { id: 'starred', label: 'スター付き', group: 'review' },
];

export function listenSet(id: ListenSetId): ListenSetDef {
  return LISTEN_SETS.find((s) => s.id === id) ?? LISTEN_SETS[0];
}

/** 範囲（レベル・タグのセットだけ） */
export type ListenScope = 'all' | 'learned' | 'unlearned';
export const SCOPE_LABELS: Record<ListenScope, string> = { all: 'すべて', learned: '学習済みだけ', unlearned: 'まだの語だけ' };

export type ListenOrder = 'rank' | 'shuffle';
export const ORDER_LABELS: Record<ListenOrder, string> = { rank: '出題順', shuffle: 'シャッフル' };

// ---------------- 読む順番・設定 ----------------

/** 1 語義の中で読むもの（この順で読む） */
export type StepKind = 'head' | 'meaning' | 'head2' | 'example' | 'exampleJa' | 'note';
export const STEP_ORDER: StepKind[] = ['head', 'meaning', 'head2', 'example', 'exampleJa', 'note'];
export const STEP_LABELS: Record<StepKind, string> = {
  head: '見出し語',
  meaning: '意味',
  head2: '見出し語（もう一度）',
  example: '例文',
  exampleJa: '例文の訳',
  note: '説明',
};

export type PauseLength = 'short' | 'normal' | 'long';
export const PAUSE_LABELS: Record<PauseLength, string> = { short: '短い', normal: '普通', long: '長い' };
/** 間（ms）: step = 読むものの間、item = 語義・単語の間（少し長め） */
export const PAUSE_MS: Record<PauseLength, { step: number; item: number }> = {
  short: { step: 300, item: 800 },
  normal: { step: 650, item: 1500 },
  long: { step: 1100, item: 2500 },
};

export const LISTEN_RATES = [0.8, 1, 1.2] as const;
export type ListenRate = (typeof LISTEN_RATES)[number];

export interface ListenOptions {
  steps: Record<StepKind, boolean>;
  pause: PauseLength;
  /** 英語の読み上げの速さ（日本語は 1.0 で読む） */
  rate: ListenRate;
  scope: ListenScope;
  order: ListenOrder;
}

export const DEFAULT_LISTEN_OPTIONS: ListenOptions = {
  steps: { head: true, meaning: true, head2: true, example: true, exampleJa: false, note: false },
  pause: 'normal',
  rate: 1,
  scope: 'all',
  order: 'rank',
};

/** 保存しておいた設定を読む（壊れていても既定値で補う） */
export function normalizeOptions(raw: unknown): ListenOptions {
  const d = DEFAULT_LISTEN_OPTIONS;
  if (!raw || typeof raw !== 'object') return { ...d, steps: { ...d.steps } };
  const r = raw as Partial<Record<keyof ListenOptions, unknown>>;
  const steps = { ...d.steps };
  if (r.steps && typeof r.steps === 'object') {
    for (const k of STEP_ORDER) {
      const v = (r.steps as Record<string, unknown>)[k];
      if (typeof v === 'boolean') steps[k] = v;
    }
  }
  return {
    steps,
    pause: r.pause === 'short' || r.pause === 'normal' || r.pause === 'long' ? r.pause : d.pause,
    rate: (LISTEN_RATES as readonly unknown[]).includes(r.rate) ? (r.rate as ListenRate) : d.rate,
    scope: r.scope === 'all' || r.scope === 'learned' || r.scope === 'unlearned' ? r.scope : d.scope,
    order: r.order === 'rank' || r.order === 'shuffle' ? r.order : d.order,
  };
}

// ---------------- 流す語の一覧 ----------------

/** 学習の記録から作る、セットの絞り込みに使う集合 */
export interface ListenContext {
  /** 学習したことのある語（カードが New でない語義がある） */
  learnedWordIds: Set<string>;
  /** 今日解答した語義 */
  todaySenseIds: Set<string>;
  /** 苦手な語義（忘れたことがある・最近間違えた） */
  weakSenseIds: Set<string>;
  /** スター付きの語 */
  starredWordIds: Set<string>;
}

export interface ListenItem {
  wordId: string;
  senseId: string;
  headword: string;
  meaning: string;
  exampleEn?: string;
  exampleJa?: string;
  /** 単語の説明（説明データ、無ければ核のイメージ）。読むのは単語の最後の語義のあと */
  explanation?: string;
  /** 単語の中での語義の番号（1 始まり）と、流す語義の数 */
  senseNo: number;
  senseCount: number;
  /** その単語の最後の語義 */
  lastOfWord: boolean;
}

/** 説明: 説明データがあればそれ、無ければ核のイメージ、どちらも無ければ無し */
export function explanationFor(note: string | undefined, core: Pick<CoreEntry, 'core'> | null | undefined): string | undefined {
  if (note?.trim()) return note.trim();
  if (core?.core?.trim()) return `核のイメージは、${core.core.trim()}`;
  return undefined;
}

/** 種から決まる乱数（シャッフルの順番を、続きから再開しても同じにする） */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(arr: T[], seed: number): T[] {
  const out = arr.slice();
  const rnd = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** セットに入る語（頻度順）。範囲はレベル・タグのセットにだけ効く */
export function selectWords(setId: ListenSetId, words: Word[], ctx: ListenContext, scope: ListenScope = 'all'): Word[] {
  const def = listenSet(setId);
  let pick: (w: Word) => boolean;
  if (def.group === 'level') {
    // 「全部」は段階 all（レベルの絞り込みなし。自分で追加した語も含む）
    const levels = STAGE_LEVELS[def.stage!];
    pick = levels ? (w) => !!w.level && levels.includes(w.level) : () => true;
  } else if (def.group === 'tag') {
    pick = (w) => w.tags.includes(def.tag!);
  } else if (setId === 'starred') {
    pick = (w) => ctx.starredWordIds.has(w.id);
  } else {
    // 今日・苦手は語義単位。語を選ぶのはその語義を持つ語（語義の絞り込みは buildPlaylist で）
    pick = () => true;
  }
  let out = words.filter((w) => !w.deleted && pick(w));
  if (def.group !== 'review' && scope !== 'all') {
    out = out.filter((w) => ctx.learnedWordIds.has(w.id) === (scope === 'learned'));
  }
  return out.sort((a, b) => a.rank - b.rank || a.headword.localeCompare(b.headword));
}

/** 語義ごとに流す一覧（語の順 → 語の中は語義の順） */
export function buildPlaylist(
  setId: ListenSetId,
  words: Word[],
  sensesByWord: Map<string, Sense[]>,
  ctx: ListenContext,
  opts: { scope?: ListenScope; order?: ListenOrder; seed?: number } = {},
  explain?: (word: Word, senses: Sense[]) => string | undefined,
): ListenItem[] {
  const senseFilter = setId === 'today' ? ctx.todaySenseIds : setId === 'weak' ? ctx.weakSenseIds : null;
  let chosen = selectWords(setId, words, ctx, opts.scope ?? 'all');
  if (opts.order === 'shuffle') chosen = shuffled(chosen, opts.seed ?? 1);
  const out: ListenItem[] = [];
  for (const w of chosen) {
    const all = (sensesByWord.get(w.id) ?? []).filter((s) => !s.deleted).sort((a, b) => a.order - b.order);
    let senses: Sense[];
    if (senseFilter) senses = all.filter((s) => senseFilter.has(s.id));
    else {
      // 基本の語義（誰でも知っている「まだ」など）は、ほかに語義がある語では流さない
      const main = all.filter((s) => !s.basic);
      senses = main.length ? main : all;
    }
    if (!senses.length) continue;
    const explanation = explain?.(w, all);
    senses.forEach((s, i) => {
      out.push({
        wordId: w.id,
        senseId: s.id,
        headword: w.headword,
        meaning: s.meaning,
        exampleEn: s.exampleEn || undefined,
        exampleJa: s.exampleJa || undefined,
        explanation,
        senseNo: i + 1,
        senseCount: senses.length,
        lastOfWord: i === senses.length - 1,
      });
    });
  }
  return out;
}

/** 語の数（同じ語の語義は 1 語と数える） */
export function countWords(items: Pick<ListenItem, 'wordId'>[]): number {
  return new Set(items.map((i) => i.wordId)).size;
}

// ---------------- 読み上げる文 ----------------

/**
 * 日本語の意味・説明を読み上げ向けに整える。
 * 先頭の ～ は落とし、途中の ～ も消す。〈 〉（ ）［ ］などの括弧は外して中身は読む。
 */
export function speakableJa(text: string): string {
  return text
    .replace(/[～〜~]/g, ' ')
    .replace(/[〈《「『【［\[｛{]/g, ' ')
    .replace(/[〉》」』】］\]｝}]/g, ' ')
    .replace(/[（(]/g, '、')
    .replace(/[）)]/g, '、')
    .replace(/[\/／|｜]/g, '、')
    .replace(/\s*\+\s*/g, '、')
    .replace(/\s*[=＝→⇒]\s*/g, '、')
    .replace(/\s+/g, ' ')
    .replace(/\s*、\s*/g, '、')
    .replace(/、{2,}/g, '、')
    .replace(/、([。！？])/g, '$1')
    .replace(/^[\s、。・：:,，]+/, '')
    .replace(/[\s、・：:,，]+$/, '')
    .trim();
}

/** 英語の例文・見出しを読み上げ向けに整える（{{ }} の印を外し、空白を詰める） */
export function speakableEn(text: string): string {
  return plainExample(text).replace(/\{\{|\}\}/g, '').replace(/\s+/g, ' ').trim();
}

export interface ListenStep {
  kind: StepKind;
  text: string;
  lang: 'en-US' | 'ja-JP';
}

/** 1 語義で読むもの（選んだものだけ。読めるものが無いものは飛ばす） */
export function stepsFor(item: ListenItem, on: Record<StepKind, boolean>): ListenStep[] {
  const out: ListenStep[] = [];
  const add = (kind: StepKind, raw: string | undefined, lang: ListenStep['lang']) => {
    if (!on[kind] || !raw) return;
    const text = lang === 'ja-JP' ? speakableJa(raw) : speakableEn(raw);
    if (text) out.push({ kind, text, lang });
  };
  add('head', item.headword, 'en-US');
  add('meaning', item.meaning, 'ja-JP');
  add('head2', item.headword, 'en-US');
  add('example', item.exampleEn, 'en-US');
  add('exampleJa', item.exampleJa, 'ja-JP');
  // 説明は単語に 1 つなので、最後の語義のあとに 1 回だけ読む
  if (item.lastOfWord) add('note', item.explanation, 'ja-JP');
  return out;
}

// ---------------- 続きから ----------------

export interface ListenPosition {
  /** 次に流す語義 */
  senseId?: string;
  index?: number;
  /** シャッフルの種（同じ順番で続きから） */
  seed?: number;
}

/** 保存した位置から再開する番号（その語義が一覧から消えていれば番号で、範囲外なら 0） */
export function resumeIndex(items: Pick<ListenItem, 'senseId'>[], pos: ListenPosition | null | undefined): number {
  if (!pos || !items.length) return 0;
  if (pos.senseId) {
    const i = items.findIndex((x) => x.senseId === pos.senseId);
    if (i >= 0) return i;
  }
  const n = pos.index ?? 0;
  return Number.isInteger(n) && n > 0 && n < items.length ? n : 0;
}

/** 前・次の単語の先頭の番号（同じ単語の語義は飛ばす） */
export function wordStart(items: Pick<ListenItem, 'wordId'>[], index: number, dir: -1 | 1): number {
  if (!items.length) return 0;
  const i = Math.min(Math.max(index, 0), items.length - 1);
  const start = (k: number) => {
    let j = k;
    while (j > 0 && items[j - 1].wordId === items[k].wordId) j--;
    return j;
  };
  if (dir === 1) {
    let j = i;
    while (j < items.length && items[j].wordId === items[i].wordId) j++;
    return Math.min(j, items.length);
  }
  const cur = start(i);
  // 単語の途中なら、その単語の先頭へ戻る
  if (cur < i) return cur;
  return cur > 0 ? start(cur - 1) : 0;
}
