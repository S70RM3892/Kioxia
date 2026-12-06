/**
 * 長文読解の純粋な計算: 分解の採点、流し読みの表示時間・速さ、わからなかった語の原形候補。
 */

// ---------------- 分解の採点 ----------------

export type GapMark = 'hit' | 'extra' | 'missed' | 'none';

export interface SegmentationScore {
  /** 0〜100 の点数 */
  score: number;
  /** 適合率: 自分が入れた切れ目のうち模範と一致した割合（切れ目を入れなければ 1） */
  precision: number;
  /** 再現率: 模範の切れ目のうち自分が入れられた割合（模範に切れ目がなければ 1） */
  recall: number;
  hits: number;
  extras: number;
  misses: number;
  /** 切れ目ごとの判定（添字 i = i 番目の語の直後、1〜語数-1。0 は使わない） */
  gaps: GapMark[];
}

/** 余計な切れ目 1 つの重さ（足りない切れ目 1 つを 1 としたとき） */
export const EXTRA_WEIGHT = 0.25;

/**
 * 切り方の採点。
 *
 * 考え方:
 * - 模範の切れ目は「ここで切ると意味のかたまりが見える」代表的な位置で、唯一の正解ではない。
 *   前置詞句の前など、模範より細かく切るのも読み方としては十分ありうるので、余計な切れ目は軽く扱う。
 * - 一方、模範の切れ目を落とす（主語と動詞の境目が見えていない等）のは構文把握の失敗なので重く扱う。
 * - そこで点数は再現率 R を基本に、余計な切れ目 1 つにつき模範の切れ目 1/4 個分だけ引く:
 *     点数 = max(0, R − 0.25 × 余計の数 / 模範の数)
 *   適合率 P で書けば 余計の数 / 模範の数 = R × (1/P − 1) なので、点数 = R × (1 − 0.25 × (1/P − 1))。
 *   模範 5 か所の文で 1 か所余計 → 95 点、1 か所足りない → 80 点。
 *   すべての隙間で切る（考えずに切る）と余計が多くなり、大きく下がる（例: 20 語・模範 5 か所なら 30 点）。
 * - 模範に切れ目がない（1 かたまりの短い文）ときは、余計 1 つにつき 25 点引く。
 */
export function scoreSegmentation(user: Iterable<number>, model: Iterable<number>, tokenCount: number): SegmentationScore {
  const u = new Set([...user].filter((i) => i >= 1 && i < tokenCount));
  const m = new Set([...model].filter((i) => i >= 1 && i < tokenCount));
  const gaps: GapMark[] = Array.from({ length: Math.max(0, tokenCount) }, () => 'none');
  let hits = 0;
  let extras = 0;
  let misses = 0;
  for (let i = 1; i < tokenCount; i++) {
    const a = u.has(i);
    const b = m.has(i);
    if (a && b) {
      hits++;
      gaps[i] = 'hit';
    } else if (a) {
      extras++;
      gaps[i] = 'extra';
    } else if (b) {
      misses++;
      gaps[i] = 'missed';
    }
  }
  const precision = u.size ? hits / u.size : 1;
  const recall = m.size ? hits / m.size : 1;
  const raw = m.size ? recall - (EXTRA_WEIGHT * extras) / m.size : 1 - EXTRA_WEIGHT * extras;
  const score = Math.round(Math.max(0, Math.min(1, raw)) * 100);
  return { score, precision, recall, hits, extras, misses, gaps };
}

// ---------------- 流し読み ----------------

export const WPM_MIN = 60;
export const WPM_MAX = 300;
export const WPM_DEFAULT = 120;

/**
 * 自動で進めるときのかたまりの表示時間（ミリ秒）。語数に比例させる。
 * 1 語のかたまりでも読めるよう、最低 1 語半ぶんは出す。
 */
export function chunkDurationMs(words: number, wpm: number): number {
  const w = Math.max(1.5, words);
  return Math.round((w * 60_000) / Math.max(1, wpm));
}

/** 語/分（読んだ語数と、かかった時間から）。時間が 0 なら 0 */
export function wordsPerMinute(words: number, ms: number): number {
  if (ms <= 0) return 0;
  return Math.round((words * 60_000) / ms);
}

// ---------------- わからなかった語 ----------------

/** 本文のトークンから語の部分だけを取り出して小文字に（"Forgetting," → "forgetting"） */
export function normalizeToken(token: string): string {
  return token
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/^[^a-z]+|[^a-z]+$/g, '')
    .replace(/'s$/, '');
}

/** 不規則な変化のうち、本文に出やすいもの（原形化の補助） */
const IRREGULAR: Record<string, string> = {
  was: 'be', were: 'be', is: 'be', are: 'be', been: 'be', am: 'be',
  has: 'have', had: 'have', did: 'do', does: 'do', done: 'do',
  made: 'make', took: 'take', taken: 'take', gave: 'give', given: 'give',
  saw: 'see', seen: 'see', thought: 'think', brought: 'bring', felt: 'feel',
  left: 'leave', kept: 'keep', found: 'find', told: 'tell', said: 'say',
  went: 'go', gone: 'go', came: 'come', began: 'begin', begun: 'begin',
  grew: 'grow', grown: 'grow', knew: 'know', known: 'know', drew: 'draw', drawn: 'draw',
  bore: 'bear', borne: 'bear', sought: 'seek', taught: 'teach', meant: 'mean',
  stood: 'stand', understood: 'understand', foreseen: 'foresee', mistaken: 'mistake',
  children: 'child', people: 'person', lives: 'life', selves: 'self',
};

/**
 * 原形の候補（優先順）。収録語の見出しに当たったものを使う前提の、簡単な規則だけの原形化。
 * 例: studies → study, stopped → stop, making → make, larger → large
 */
export function lemmaCandidates(word: string): string[] {
  const w = normalizeToken(word);
  if (!w) return [];
  const out: string[] = [w];
  const add = (x: string) => {
    if (x.length >= 2 && !out.includes(x)) out.push(x);
  };
  if (IRREGULAR[w]) add(IRREGULAR[w]);
  const undouble = (stem: string) => (/([b-df-hj-np-tv-z])\1$/.test(stem) ? stem.slice(0, -1) : stem);
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('es')) add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1));
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('ed')) {
    const stem = w.slice(0, -2);
    add(stem + 'e');
    add(stem);
    add(undouble(stem));
  }
  if (w.endsWith('ing')) {
    const stem = w.slice(0, -3);
    add(stem);
    add(stem + 'e');
    add(undouble(stem));
  }
  if (w.endsWith('ier')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('iest')) add(w.slice(0, -4) + 'y');
  if (w.endsWith('er')) {
    add(w.slice(0, -2));
    add(w.slice(0, -1));
    add(undouble(w.slice(0, -2)));
  }
  if (w.endsWith('est')) {
    add(w.slice(0, -3));
    add(w.slice(0, -2));
  }
  if (w.endsWith('ily')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('ly')) add(w.slice(0, -2));
  return out;
}
