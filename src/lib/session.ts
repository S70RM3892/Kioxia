/**
 * 学習セッションのキュー。純粋関数のみ。
 *
 * - 期日の来た復習カード（due 昇順）→ 新規カード（newRemaining 枚まで。学習の流れでは 1 回の補充分）の順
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

const DAY_MS = 24 * 3600 * 1000;

/**
 * 期日が来ているか。
 * 復習段階のカードは「日」単位: 期日が今日（午前 4 時区切り）のうちなら、時刻を待たずに出す。
 * 時刻で比べると、前回より早い時間に勉強した日は出ず翌日に回り、2 日の間隔が 3 日に延びてしまう。
 * 覚え始め・覚え直しの途中（1 分・10 分の段階）は時刻どおり。
 */
export function isDue(card: Pick<Card, 'state' | 'due'>, now: number): boolean {
  if (card.state === 0) return false;
  return card.state === 2 ? card.due < dayStart(now) + DAY_MS : card.due <= now;
}

/** 段階の時刻より、これ以上早い解答は記録しない（1 分の段階を数十秒早く答えるのは許す） */
export const EARLY_STEP_TOLERANCE_MS = 60_000;

/**
 * 記録しない「確認だけ」の解答か。
 * 間違えたカードは数枚後にもう一度出すが、覚え直しの段階（10 分後）より前の正解は短期記憶の産物で、
 * これを復習として記録すると 10 分の確認を飛ばして数日先へ進んでしまう。
 * その場合は答え合わせだけして、本番の確認は時刻が来てから出す。
 */
export function isPracticeAnswer(card: Pick<Card, 'state' | 'due'>, now: number): boolean {
  return (card.state === 1 || card.state === 3) && card.due - now > EARLY_STEP_TOLERANCE_MS;
}

export interface CardInfo {
  /** 単語の頻度順位 */
  rank: number;
  /** 単語内での語義の順番 */
  senseOrder: number;
  /** 同じ単語で 1 つ前の（生きている、出題する）語義の id。先頭の語義なら null */
  prevSenseId: string | null;
  /** CEFR レベルの順位（A1=0 … C2=5）。自分で追加した語は無し（レベル順では先頭に置く） */
  level?: number;
  /** 入試で問われにくい語義。新しい語義の順番で、ほかのすべての後に回す */
  late?: boolean;
}

/** やさしい語（A1 = 0, A2 = 1）とみなすレベルの上限と、新しい語義の枠に占める割合の上限 */
export const EASY_MAX_LEVEL = 1;
export const EASY_SHARE = 0.25;

const MODE_ORDER: Record<CardMode, number> = { en2ja: 0, ja2en: 1, cloze: 2, listen: 3 };

export interface QueueInput {
  /**
   * 候補カード: 期日の来た復習カードと新規カード（削除済みは呼び出し側で除外）。
   * 期日前の復習カードが混ざっていても除外される。
   */
  cards: Card[];
  /** 語義 id → その語義の en2ja カードに初めて正解した時刻（未正解なら無し） */
  firstCorrect: Map<string, number>;
  info: (card: Card) => CardInfo;
  now: number;
  /** このまとまりで導入する新しい語義（新規 en2ja）の最大枚数 */
  newRemaining: number;
  /** このまとまりで解放する新規 ja2en / cloze / listen の最大枚数 */
  unlockRemaining: number;
  /** 今日すでに新しい語義を導入した単語 */
  introducedWordsToday?: Set<string>;
  /** 今日すでに解答した語義 id → 解答したカード id。同じ語義を同じ日に別の形式で出さない */
  answeredSensesToday?: Map<string, Set<string>>;
  /** 語義 id → 期日前のきょうだいカード（復習段階）。期日の来た語義を、いちばん長く出していない形式で出す */
  rotation?: Map<string, Card[]>;
  /** すでにこの回の列にある語義（別の形式を重ねない） */
  queuedSenses?: Set<string>;
  /** リスニング問題を出せるか（音声合成が使えるか）。既定 true */
  allowListen?: boolean;
  /** 新しい語義として出してよいか（学習段階の絞り込み）。既定はすべて可 */
  inStage?: (card: Card) => boolean;
}

function correctBeforeToday(firstCorrect: Map<string, number>, senseId: string, now: number): boolean {
  const t = firstCorrect.get(senseId);
  return t !== undefined && t < dayStart(now);
}

/**
 * 新規カードが今導入できるか（解放ルール）。
 * - en2ja: その単語の 1 つ前の語義の en2ja に前日以前に正解していること（先頭の語義は常に可）。
 *   これで 1 単語につき 1 日 1 語義までになる。
 * - ja2en / cloze: その語義の en2ja に前日以前に正解していること。
 */
export function isNewCardUnlocked(
  card: Card,
  firstCorrect: Map<string, number>,
  info: CardInfo,
  now: number,
): boolean {
  if (card.mode === 'en2ja') {
    return info.prevSenseId === null || correctBeforeToday(firstCorrect, info.prevSenseId, now);
  }
  return correctBeforeToday(firstCorrect, card.senseId, now);
}

export function buildQueue(input: QueueInput): Card[] {
  const { info, now, firstCorrect } = input;
  const introduced = input.introducedWordsToday ?? new Set<string>();
  const cards = input.allowListen === false ? input.cards.filter((c) => c.mode !== 'listen') : input.cards;

  // 同じ語義は 1 日に 1 つの形式だけ。
  // 英→日・日→英・穴埋め・リスニングは同じ記憶を確かめているのに、形式ごとに別々の復習日程を持つ。
  // 重ねて出すと、忘却曲線が求める回数の何倍も同じ語を見ることになる（Anki が「きょうだいカード」を翌日に回すのと同じ考え）。
  // 例外: 覚え始め・覚え直しの途中（10 分後の再確認など）は、そのカード自身の続きなので出す
  const answeredToday = input.answeredSensesToday ?? new Map<string, Set<string>>();
  const claimed = new Set(input.queuedSenses ?? []);
  const midStep = (c: Card) => c.state === 1 || c.state === 3;
  const siblingDoneToday = (c: Card) => {
    const set = answeredToday.get(c.senseId);
    if (!set) return false;
    for (const id of set) if (id !== c.id) return true;
    return false;
  };
  const allDue = cards
    .filter((c) => isDue(c, now))
    .sort((a, b) => Number(midStep(b)) - Number(midStep(a)) || a.due - b.due || a.id.localeCompare(b.id));
  // 出題形式の持ち回り: 期日の来た語義は、復習段階のきょうだいのうちいちばん長く出していない形式で確かめる
  // （正解すれば全形式に同じ復習が映る）。この形式で間違えたままのカードは、必ずそれ自身で確かめる
  const rotate = (c: Card): Card => {
    if (c.state !== 2 || c.recheck) return c;
    const sibs = [...allDue.filter((x) => x.senseId === c.senseId && x.id !== c.id), ...(input.rotation?.get(c.senseId) ?? [])].filter(
      (x) => x.state === 2 && !x.recheck && (input.allowListen !== false || x.mode !== 'listen'),
    );
    let best = c;
    for (const x of sibs) if ((x.shownAt ?? 0) < (best.shownAt ?? 0)) best = x;
    // 並び順と「期日が来ている」扱いは元のカードの期日で
    return best === c ? c : { ...best, due: Math.min(best.due, c.due) };
  };
  const due: Card[] = [];
  for (const c of allDue) {
    if (!midStep(c) && (siblingDoneToday(c) || claimed.has(c.senseId))) continue;
    claimed.add(c.senseId);
    due.push(rotate(c));
  }
  due.sort((a, b) => a.due - b.due || a.id.localeCompare(b.id));

  const byRank = (a: Card, b: Card) => {
    const ia = info(a);
    const ib = info(b);
    return (
      Number(!!ia.late) - Number(!!ib.late) ||
      (ia.level ?? -1) - (ib.level ?? -1) ||
      ia.rank - ib.rank ||
      a.wordId.localeCompare(b.wordId) ||
      ia.senseOrder - ib.senseOrder ||
      MODE_ORDER[a.mode] - MODE_ORDER[b.mode]
    );
  };
  // 仕分けで「知らない」とした語を先に
  const byTriage = (a: Card, b: Card) =>
    (a.triage === 'unknown' ? 0 : 1) - (b.triage === 'unknown' ? 0 : 1) || byRank(a, b);
  const fresh = cards.filter((c) => c.state === 0 && isNewCardUnlocked(c, firstCorrect, info(c), now)).sort(byTriage);

  // 仕分けで「知ってる」とした語の確認問題: 新規の枚数とは別に、次のまとまりで必ず出す
  const verify = fresh.filter((c) => c.mode === 'en2ja' && c.triage === 'known');
  const wordsTaken = new Set(introduced);
  for (const c of verify) wordsTaken.add(c.wordId);

  // 新しい語義: 1 単語 1 日 1 語義まで。
  // やさしい語（A1・A2）の難しい語義は、1 回の枠の EASY_SHARE までにする。
  // レベル順に上から詰めるだけだと、最初の何日も very・run・work… のような基本語の多義ばかりになるため。
  // 残りはその上のレベル（と自分で追加した語）から取り、足りなければやさしい語で埋める
  const candidates = fresh.filter((c) => c.mode === 'en2ja' && c.triage !== 'known' && (!input.inStage || input.inStage(c)));
  const isEasy = (c: Card) => {
    const l = info(c).level;
    return l !== undefined && l <= EASY_MAX_LEVEL;
  };
  const easyCap = Math.ceil(input.newRemaining * EASY_SHARE);
  const newSenses: Card[] = [];
  let easy = 0;
  for (const capped of [true, false]) {
    for (const c of candidates) {
      if (newSenses.length >= input.newRemaining) break;
      if (wordsTaken.has(c.wordId)) continue;
      if (capped && isEasy(c) && easy >= easyCap) continue;
      if (isEasy(c)) easy++;
      wordsTaken.add(c.wordId);
      newSenses.push(c);
    }
  }
  // 新しい出題形式（別枠）
  const unlocked: Card[] = [];
  for (const c of fresh) {
    if (c.mode === 'en2ja') continue;
    if (unlocked.length >= Math.max(0, input.unlockRemaining)) break;
    if (claimed.has(c.senseId) || answeredToday.has(c.senseId)) continue;
    claimed.add(c.senseId);
    unlocked.push(c);
  }

  return spreadByWord([...due, ...verify, ...[...newSenses, ...unlocked].sort(byRank)]);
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
