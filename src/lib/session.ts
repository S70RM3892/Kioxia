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
  /** 推測語（京大では語形・文脈から推測すれば足りる語）。新しい語義の順番で、必修の語をすべて出し終えた後に回す */
  guess?: boolean;
}

/** やさしい語（A1 = 0, A2 = 1）とみなすレベルの上限と、新しい語義の枠に占める割合の上限 */
/** 推測語の印（単語データのタグ） */
export const GUESS_TAG = '推測';
export const EASY_MAX_LEVEL = 1;
export const EASY_SHARE = 0.2;
/** B1 を「標準」、B2 以上を「発展」として、新しい語義の枠を分け合う（標準の割合。残りが発展） */
export const MID_LEVEL = 2;
export const MID_SHARE = 0.4;
/** 仕分けで「知ってる」とした語の確認問題を、1 回のまとまりに出す数 */
export const VERIFY_BATCH = 10;
/** 同じ単語の次の語義は、前の語義に初めて正解してからこの日数は空ける */
export const NEXT_SENSE_GAP_DAYS = 3;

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
  /**
   * 期日の来た復習を 1 回のまとまりで何語義まで出すか（未指定 = すべて）。
   * 覚え始め・覚え直しの途中（10 分後の再確認など）は数えず、必ず出す
   */
  dueLimit?: number;
  /** 新しい語義を復習の後ろに回さず、交互にはさむ（新単語寄り） */
  interleaveNew?: boolean;
  /** このまとまりで解放する新規 ja2en / cloze / listen の最大枚数 */
  unlockRemaining: number;
  /** 今日すでに新しい語義を導入した単語 */
  introducedWordsToday?: Set<string>;
  /** 今日すでに解答した語義 id → 解答したカード id。同じ語義を同じ日に別の形式で出さない */
  answeredSensesToday?: Map<string, Set<string>>;
  /**
   * 旧: 語義 id → 期日前のきょうだいカード。いまは使わない（持ち回りは期日の来たきょうだいの中だけで行う。
   * 正解すれば期日の来たきょうだいは一緒に進み、期日もそろうので、次もそろって期日が来る）
   */
  rotation?: Map<string, Card[]>;
  /**
   * 復習段階のカードとして出してよい形式か（設定で選んでいない形式は出さない）。既定はすべて可。
   * 覚え始め・覚え直しの途中のカードと新しい語義（英→日）には使わない（画面側で選んだ形式に置き換えて出す）
   */
  modeOk?: (card: Card) => boolean;
  /** すでにこの回の列にある語義（別の形式を重ねない） */
  queuedSenses?: Set<string>;
  /** リスニング問題を出せるか（音声合成が使えるか）。既定 true */
  allowListen?: boolean;
  /** 新しい語義として出してよいか（学習段階の絞り込み）。既定はすべて可 */
  inStage?: (card: Card) => boolean;
}

function correctBeforeToday(firstCorrect: Map<string, number>, senseId: string, now: number, gapDays = 1): boolean {
  const t = firstCorrect.get(senseId);
  return t !== undefined && t < dayStart(now) - (gapDays - 1) * DAY_MS;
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
    return info.prevSenseId === null || correctBeforeToday(firstCorrect, info.prevSenseId, now, NEXT_SENSE_GAP_DAYS);
  }
  return correctBeforeToday(firstCorrect, card.senseId, now);
}

/**
 * 期日の来た出題（buildQueue の復習部分。ホームの「復習 n」もこれで数える）。
 * - 覚え始め・覚え直しの途中（state 1/3）のカードはすべて出す（そのカード自身の続き）。その語義の復習段階のカードは出さない
 * - 復習段階（state 2）は 1 語義 1 問: 期日の来たきょうだい（出してよい形式）のうち、
 *   いちばん長く出していない形式（shownAt が古い順、同じなら英→日・日→英・穴埋め・リスニングの順）を 1 枚。
 *   その形式で間違えたまま（recheck）のカードがあれば、それ自身を出す
 * - 今日すでにほかの形式に答えた語義・すでに列にある語義は出さない
 * 並びは期日順（語義の中でいちばん早い期日）。dueLimit は適用しない
 */
export function selectDue(
  input: Pick<QueueInput, 'cards' | 'now' | 'answeredSensesToday' | 'queuedSenses' | 'allowListen' | 'modeOk'>,
): Card[] {
  const { now } = input;
  const cards = input.allowListen === false ? input.cards.filter((c) => c.mode !== 'listen') : input.cards;
  const answeredToday = input.answeredSensesToday ?? new Map<string, Set<string>>();
  const claimed = new Set(input.queuedSenses ?? []);
  const siblingDoneToday = (c: Card) => {
    const set = answeredToday.get(c.senseId);
    if (!set) return false;
    for (const id of set) if (id !== c.id) return true;
    return false;
  };
  const due = cards.filter((c) => isDue(c, now));
  const byDue = (a: Card, b: Card) => a.due - b.due || a.id.localeCompare(b.id);
  const out: { card: Card; key: number }[] = [];
  // 覚え始め・覚え直しの途中は必ず出す（10 分後の再確認など）。その語義はこの回の復習を出さない
  for (const c of due.filter(midStep).sort(byDue)) {
    claimed.add(c.senseId);
    out.push({ card: c, key: c.due });
  }
  const groups = new Map<string, Card[]>();
  for (const c of due) {
    if (c.state !== 2 || claimed.has(c.senseId)) continue;
    if (input.modeOk && !input.modeOk(c)) continue;
    const g = groups.get(c.senseId);
    if (g) g.push(c);
    else groups.set(c.senseId, [c]);
  }
  for (const g of groups.values()) {
    const pick = pickRotation(g);
    if (siblingDoneToday(pick)) continue;
    out.push({ card: pick, key: Math.min(...g.map((c) => c.due)) });
  }
  return out.sort((a, b) => a.key - b.key || a.card.id.localeCompare(b.card.id)).map((x) => x.card);
}

const midStep = (c: Card) => c.state === 1 || c.state === 3;

/**
 * 期日の来た同じ語義の復習カードから、出す 1 枚を選ぶ（出題形式の持ち回り）。
 * 間違えたまま（recheck）のカードがあればそれ。なければ実際に出した時刻（shownAt）がいちばん古いもの。
 * lastReview は使わない: 正解のたびにきょうだいへ同じ復習を映す（lastReview が一斉に新しくなる）ため、持ち回りの手がかりにならない
 */
export function pickRotation(group: Card[]): Card {
  const recheck = group.filter((c) => c.recheck).sort((a, b) => a.due - b.due || MODE_ORDER[a.mode] - MODE_ORDER[b.mode]);
  if (recheck.length) return recheck[0];
  return [...group].sort((a, b) => (a.shownAt ?? 0) - (b.shownAt ?? 0) || MODE_ORDER[a.mode] - MODE_ORDER[b.mode])[0];
}

export function buildQueue(input: QueueInput): Card[] {
  const { info, now, firstCorrect } = input;
  const introduced = input.introducedWordsToday ?? new Set<string>();
  const cards = input.allowListen === false ? input.cards.filter((c) => c.mode !== 'listen') : input.cards;

  // 同じ語義は 1 日に 1 つの形式だけ。
  // 英→日・日→英・穴埋め・リスニングは同じ記憶を確かめている。形式ごとに出すと、忘却曲線が求める回数の何倍も同じ語を見ることになる。
  // 正解すれば、期日の来たきょうだいにも同じ復習が映る（scheduler.ts の mirrorReview）
  const due = selectDue(input);
  // 新単語寄り: 復習は期日の古い順に dueLimit 語義まで（残りは次のまとまりで出る）
  if (input.dueLimit !== undefined) {
    let kept = 0;
    const limited = due.filter((c) => midStep(c) || kept++ < input.dueLimit!);
    due.length = 0;
    due.push(...limited);
  }

  const byRank = (a: Card, b: Card) => {
    const ia = info(a);
    const ib = info(b);
    // レベル順にはしない: B1 を全部終えるまで B2（compensate など入試の標準語）が 1 語も出なくなるため
    return (
      Number(!!ia.guess) - Number(!!ib.guess) ||
      Number(!!ia.late) - Number(!!ib.late) ||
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
  // 仕分けは何百語でも続けられるので、確認問題は 1 回のまとまりに VERIFY_BATCH 語まで（残りは次のまとまりで）
  const allVerify = fresh.filter((c) => c.mode === 'en2ja' && c.triage === 'known');
  const verify = allVerify.slice(0, VERIFY_BATCH);
  const wordsTaken = new Set(introduced);
  for (const c of allVerify) wordsTaken.add(c.wordId);

  // 新しい語義: 1 単語 1 日 1 語義まで。
  // 枠を 3 つの帯で分け合う: やさしい語（A1・A2）の難しい語義 / 標準（B1）/ 発展（B2 以上）。
  // どれか 1 つの帯を終えるまで次へ進まない並べ方だと、何百問解いても入試の標準語に届かない。
  // 自分で追加した語（レベルなし）は帯に関係なく最優先。帯の中は頻度順、後回しの語義は最後
  const candidates = fresh.filter((c) => c.mode === 'en2ja' && c.triage !== 'known' && (!input.inStage || input.inStage(c)));
  // 推測語（帯 4）は枠を持たない: 必修の語がどの帯にも残っていないときだけ、余った枠に出す
  const band = (c: Card) => {
    const i = info(c);
    if (i.guess) return 4;
    const l = i.level;
    return l === undefined ? 0 : l <= EASY_MAX_LEVEL ? 1 : l <= MID_LEVEL ? 2 : 3;
  };
  const n = Math.max(0, input.newRemaining);
  const quota = [n, Math.ceil(n * EASY_SHARE), Math.ceil(n * MID_SHARE), n, 0];
  const taken = [0, 0, 0, 0, 0];
  const newSenses: Card[] = [];
  // 1 巡目は帯ごとの上限を守り、2 巡目で余った枠を頻度順に埋める。発展（3）から先に取って枠を確保する
  for (const capped of [true, false]) {
    for (const b of [0, 3, 2, 1, 4]) {
      for (const c of candidates) {
        if (newSenses.length >= n) break;
        if (band(c) !== b || wordsTaken.has(c.wordId)) continue;
        if (capped && (taken[b] >= quota[b] || (b === 3 && taken[3] >= n - quota[1] - quota[2]))) break;
        taken[b]++;
        wordsTaken.add(c.wordId);
        newSenses.push(c);
      }
    }
  }

  // 日→英・穴埋め・リスニングは「新規」としては出さない: 英→日が復習段階に入った時点で同じ日程に乗り、
  // 復習のたびに形式を持ち回る（scheduler.ts の mirrorReview）
  newSenses.sort(byRank);
  if (input.interleaveNew) {
    // 新しい語義から始めて、復習と 1 枚ずつ交互に
    const mixed: Card[] = [];
    for (let i = 0; i < Math.max(newSenses.length, due.length); i++) {
      if (i < newSenses.length) mixed.push(newSenses[i]);
      if (i < due.length) mixed.push(due[i]);
    }
    return spreadByWord([...verify, ...mixed]);
  }
  return spreadByWord([...due, ...verify, ...newSenses]);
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

/** 間違えたカードを何枚後に再出題するか（この幅の中で毎回変える。決まった位置だと「4 問後に来る」と身構えて答えられてしまう） */
export const REQUEUE_MIN = 3;
export const REQUEUE_MAX = 8;
export function requeueGap(rand: () => number = Math.random): number {
  return REQUEUE_MIN + Math.min(REQUEUE_MAX - REQUEUE_MIN, Math.floor(rand() * (REQUEUE_MAX - REQUEUE_MIN + 1)));
}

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
 * 不正解なら gap 枚後（既定は REQUEUE_MIN〜REQUEUE_MAX のどこか。同じ単語の隣は避ける）に差し戻す。
 */
export function advanceSession(
  state: SessionState,
  correct: boolean,
  wordIdOf: (cardId: string) => string,
  gap: number = requeueGap(),
): SessionState {
  const [current, ...rest] = state.queue;
  if (current === undefined) return state;
  if (correct) {
    return { queue: rest, answered: state.answered + 1, wrong: state.wrong };
  }
  const w = wordIdOf(current);
  let pos = Math.min(gap, rest.length);
  // 前後が同じ単語にならない位置を後ろ方向に探す
  const ok = (p: number) =>
    (p === 0 || wordIdOf(rest[p - 1]) !== w) && (p >= rest.length || wordIdOf(rest[p]) !== w);
  let p = pos;
  while (p <= rest.length && !ok(p)) p++;
  if (p <= rest.length) pos = p;
  const queue = [...rest.slice(0, pos), current, ...rest.slice(pos)];
  return { queue, answered: state.answered + 1, wrong: state.wrong + 1 };
}
