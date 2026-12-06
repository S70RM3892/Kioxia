/**
 * 学習セッションのキュー。純粋関数のみ。
 *
 * - 期日の来た復習カード（due 昇順）→ 新規カード（1 日の上限まで）の順
 * - 新規カードは語義ごとに en2ja から。ja2en / cloze は、その語義の en2ja に
 *   「前日以前に」一度正解してから解放する（同じセッション内で向き同士が
 *   答えを教え合わないようにするため、解放は翌日以降）
 * - 同じ単語のカードを連続させない
 * - 間違えたカードはセッション内で少し後に再出題
 */
import type { Card, CardMode } from '../db/types';

/** 1 日の区切り（午前 4 時）。夜更かしの学習が「前日」扱いにならないように。 */
export const DAY_START_HOUR = 4;

export function dayStart(now: number): number {
  const d = new Date(now);
  if (d.getHours() < DAY_START_HOUR) d.setDate(d.getDate() - 1);
  d.setHours(DAY_START_HOUR, 0, 0, 0);
  return d.getTime();
}

export interface CardInfo {
  /** 単語の頻度順位 */
  rank: number;
  /** 単語内での語義の順番 */
  senseOrder: number;
}

const MODE_ORDER: Record<CardMode, number> = { en2ja: 0, ja2en: 1, cloze: 2 };

export interface QueueInput {
  /** 対象カード（削除済み・対象外デッキは呼び出し側で除外しておく） */
  cards: Card[];
  info: (card: Card) => CardInfo;
  now: number;
  /** 今日まだ導入できる新規カード枚数 */
  newRemaining: number;
}

/** 新規カードが今導入できるか（解放ルール） */
export function isNewCardUnlocked(card: Card, en2jaBySense: Map<string, Card>, now: number): boolean {
  if (card.mode === 'en2ja') return true;
  const base = en2jaBySense.get(card.senseId);
  if (!base || base.firstCorrectAt == null) return false;
  return base.firstCorrectAt < dayStart(now);
}

export function buildQueue(input: QueueInput): Card[] {
  const { cards, info, now } = input;
  const en2jaBySense = new Map<string, Card>();
  for (const c of cards) if (c.mode === 'en2ja') en2jaBySense.set(c.senseId, c);

  const due = cards
    .filter((c) => c.state !== 0 && c.due <= now)
    .sort((a, b) => a.due - b.due || a.id.localeCompare(b.id));

  const fresh = cards
    .filter((c) => c.state === 0 && isNewCardUnlocked(c, en2jaBySense, now))
    .sort((a, b) => {
      const ia = info(a);
      const ib = info(b);
      return (
        ia.rank - ib.rank ||
        a.wordId.localeCompare(b.wordId) ||
        ia.senseOrder - ib.senseOrder ||
        MODE_ORDER[a.mode] - MODE_ORDER[b.mode]
      );
    })
    .slice(0, Math.max(0, input.newRemaining));

  return spreadByWord([...due, ...fresh]);
}

/** 同じ単語のカードの間に最低何枚はさむか（可能な範囲で） */
export const SPREAD_WINDOW = 3;

/**
 * 同じ単語のカードが近くに並ばないように並べ替える（貪欲法、元の順序をなるべく保つ）。
 * 直前 window 枚に同じ単語がないカードを優先する。広い window で隣接が生じてしまう場合は
 * window を狭めてやり直し、最低でも「避けられる隣接は避ける」ことを保証する。
 */
export function spreadByWord<T extends { wordId: string }>(items: T[], window = SPREAD_WINDOW): T[] {
  const adjacent = (xs: T[]) => xs.filter((x, i) => i > 0 && xs[i - 1].wordId === x.wordId).length;
  let best: T[] | null = null;
  for (let w = Math.max(1, window); w >= 1; w--) {
    const out = greedySpread(items, w);
    if (!best || adjacent(out) < adjacent(best)) best = out;
    if (adjacent(out) === 0) return out;
  }
  return best ?? [];
}

function greedySpread<T extends { wordId: string }>(items: T[], window: number): T[] {
  const rest = [...items];
  const out: T[] = [];
  while (rest.length > 0) {
    const recent = new Set(out.slice(-window).map((c) => c.wordId));
    const last = out[out.length - 1];
    let idx = rest.findIndex((c) => !recent.has(c.wordId));
    if (idx < 0) idx = rest.findIndex((c) => !last || c.wordId !== last.wordId);
    if (idx < 0) idx = 0;
    out.push(rest.splice(idx, 1)[0]);
  }
  return out;
}

/** 間違えたカードを何枚後に再出題するか */
export const REQUEUE_GAP = 4;

export interface SessionState {
  /** 残りのカード ID（先頭が現在のカード） */
  queue: string[];
  answered: number;
  wrong: number;
}

export function startSession(cards: Card[]): SessionState {
  return { queue: cards.map((c) => c.id), answered: 0, wrong: 0 };
}

/**
 * 現在のカード（queue[0]）に解答したあとの状態を返す。
 * 不正解なら REQUEUE_GAP 枚後（同じ単語の隣は避ける）に差し戻す。
 */
export function advanceSession(
  state: SessionState,
  correct: boolean,
  wordIdOf: (cardId: string) => string,
): SessionState {
  const [current, ...rest] = state.queue;
  if (current === undefined) return state;
  if (correct) {
    return { queue: rest, answered: state.answered + 1, wrong: state.wrong };
  }
  const w = wordIdOf(current);
  let pos = Math.min(REQUEUE_GAP, rest.length);
  // 前後が同じ単語にならない位置を後ろ方向に探す
  const ok = (p: number) =>
    (p === 0 || wordIdOf(rest[p - 1]) !== w) && (p >= rest.length || wordIdOf(rest[p]) !== w);
  let p = pos;
  while (p <= rest.length && !ok(p)) p++;
  if (p <= rest.length) pos = p;
  const queue = [...rest.slice(0, pos), current, ...rest.slice(pos)];
  return { queue, answered: state.answered + 1, wrong: state.wrong + 1 };
}
