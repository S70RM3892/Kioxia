import { describe, expect, it } from 'vitest';
import {
  advanceSession,
  buildQueue,
  dayStart,
  isNewCardUnlocked,
  spreadByWord,
  startSession,
  REQUEUE_MAX,
  REQUEUE_MIN,
  requeueGap,
  selectDue,
} from '../src/lib/session';
import { newCard } from '../src/lib/scheduler';
import type { Card, CardMode } from '../src/db/types';

const NOW = new Date(2026, 11, 6, 21, 0, 0).getTime(); // 21:00
const DAY = 24 * 3600 * 1000;

function card(word: string, sense: string, mode: CardMode, patch: Partial<Card> = {}): Card {
  return { ...newCard(`${word}/${sense}`, word, mode, NOW - 10 * DAY), ...patch };
}
function review(word: string, sense: string, mode: CardMode, due: number, patch: Partial<Card> = {}): Card {
  return card(word, sense, mode, { state: 2, due, reps: 3, firstCorrectAt: NOW - 5 * DAY, ...patch });
}

const ranks: Record<string, number> = { a: 100, b: 200, c: 300, d: 400, e: 500 };
/** senseId は "word/order"。1 つ前の語義は "word/(order-1)" */
const info = (c: Card) => {
  const [w, o] = c.senseId.split('/');
  const order = Number(o);
  return { rank: ranks[c.wordId] ?? 1000, senseOrder: order, prevSenseId: order > 0 ? `${w}/${order - 1}` : null };
};
const YESTERDAY = dayStart(NOW) - 1000;
const TODAY = dayStart(NOW) + 1000;
/** 次の語義が出せるだけ前（NEXT_SENSE_GAP_DAYS = 3 日の区切りより前） */
const THREE_DAYS_AGO = dayStart(NOW) - 2 * DAY - 1000;

function q(cards: Card[], opts: Partial<{ firstCorrect: Map<string, number>; newRemaining: number; unlockRemaining: number; introduced: Set<string>; answeredSensesToday: Map<string, Set<string>>; queuedSenses: Set<string> }> = {}) {
  return buildQueue({
    cards,
    info,
    now: NOW,
    firstCorrect: opts.firstCorrect ?? new Map(),
    newRemaining: opts.newRemaining ?? 20,
    unlockRemaining: opts.unlockRemaining ?? 20,
    introducedWordsToday: opts.introduced,
    answeredSensesToday: opts.answeredSensesToday,
    queuedSenses: opts.queuedSenses,
  });
}

describe('dayStart', () => {
  it('uses a 4am day boundary', () => {
    const at2am = new Date(2026, 11, 7, 2, 0).getTime();
    expect(dayStart(at2am)).toBe(new Date(2026, 11, 6, 4, 0).getTime());
    expect(dayStart(NOW)).toBe(new Date(2026, 11, 6, 4, 0).getTime());
  });
});

describe('buildQueue', () => {
  it('puts due review cards first (oldest due first), then new cards', () => {
    const cards = [
      card('a', '0', 'en2ja'),
      review('b', '0', 'en2ja', NOW - 1000),
      review('c', '0', 'en2ja', NOW - 5000),
      review('d', '0', 'en2ja', NOW + DAY), // まだ期日でない
    ];
    expect(q(cards).map((c) => c.wordId)).toEqual(['c', 'b', 'a']);
  });

  it('limits new senses to the remaining daily allowance, by frequency rank', () => {
    const cards = ['e', 'd', 'c', 'b', 'a'].map((w) => card(w, '0', 'en2ja'));
    expect(q(cards, { newRemaining: 2 }).map((c) => c.wordId)).toEqual(['a', 'b']);
    expect(q(cards, { newRemaining: 0 })).toHaveLength(0);
  });

  it('only introduces en2ja for a fresh sense; ja2en/cloze stay locked', () => {
    const cards = [card('a', '0', 'en2ja'), card('a', '0', 'ja2en'), card('a', '0', 'cloze')];
    expect(q(cards).map((c) => c.mode)).toEqual(['en2ja']);
  });

  it('ja2en/cloze/listen are never queued as new cards, even after en2ja was answered correctly on an earlier day', () => {
    // 別の形式は「新規」としては導入しない: 英→日が復習段階に入ったとき同じ日程に乗り、復習のたびに持ち回る
    const cards = [card('a', '0', 'ja2en'), card('a', '0', 'cloze'), card('a', '0', 'listen')];
    expect(q(cards, { firstCorrect: new Map([['a/0', TODAY]]) })).toHaveLength(0);
    expect(q(cards, { firstCorrect: new Map([['a/0', YESTERDAY]]) })).toHaveLength(0);
    expect(q(cards, { firstCorrect: new Map([['a/0', THREE_DAYS_AGO]]), unlockRemaining: 100 })).toHaveLength(0);
    expect(q(cards)).toHaveLength(0);
  });

  it('isNewCardUnlocked is per sense', () => {
    const fc = new Map([['a/0', YESTERDAY]]);
    const c0 = card('a', '0', 'ja2en');
    const c1 = card('a', '1', 'ja2en');
    expect(isNewCardUnlocked(c0, fc, info(c0), NOW)).toBe(true);
    expect(isNewCardUnlocked(c1, fc, info(c1), NOW)).toBe(false);
  });

  it('introduces at most one new sense per word per day; the next sense waits 3 days after the first correct answer', () => {
    const senses = [card('a', '0', 'en2ja'), card('a', '1', 'en2ja'), card('a', '2', 'en2ja')];
    // 何も学んでいない: 先頭の語義だけ
    expect(q(senses).map((c) => c.senseId)).toEqual(['a/0']);
    // 語義 0 に今日正解: 語義 1 はまだ
    const rest = senses.slice(1);
    expect(q(rest, { firstCorrect: new Map([['a/0', TODAY]]) })).toHaveLength(0);
    // 語義 0 に昨日・おととい正解: まだ間を空ける（同じ単語が毎日出てこないように）
    expect(q(rest, { firstCorrect: new Map([['a/0', YESTERDAY]]) })).toHaveLength(0);
    expect(q(rest, { firstCorrect: new Map([['a/0', dayStart(NOW) - DAY - 1000]]) })).toHaveLength(0);
    // 3 日前の区切りより前に正解: 語義 1 だけ（語義 2 は語義 1 待ち）
    expect(q(rest, { firstCorrect: new Map([['a/0', THREE_DAYS_AGO]]) }).map((c) => c.senseId)).toEqual(['a/1']);
    // 今日すでにこの単語の新しい語義を導入済みなら出さない
    expect(q(rest, { firstCorrect: new Map([['a/0', THREE_DAYS_AGO]]), introduced: new Set(['a']) })).toHaveLength(0);
  });

  it('even with inconsistent data, never queues two new senses of one word', () => {
    // 前の語義の条件を満たした語義が 2 つある（語義の削除などで起こりうる）
    const fc = new Map([['a/0', THREE_DAYS_AGO], ['a/1', THREE_DAYS_AGO]]);
    const out = q([card('a', '1', 'en2ja'), card('a', '2', 'en2ja')], { firstCorrect: fc });
    expect(out).toHaveLength(1);
  });

  it('the batch size limits new senses only; other formats never take or add slots', () => {
    const fc = new Map(['b', 'c', 'd'].map((w) => [`${w}/0`, THREE_DAYS_AGO] as [string, number]));
    const cards = [
      card('a', '0', 'en2ja'),
      card('e', '0', 'en2ja'),
      ...['b', 'c', 'd'].flatMap((w) => [card(w, '0', 'ja2en'), card(w, '0', 'cloze')]),
    ];
    const out = q(cards, { firstCorrect: fc, newRemaining: 1, unlockRemaining: 2 });
    expect(out.map((c) => `${c.wordId}:${c.mode}`)).toEqual(['a:en2ja']);
    // 解放枠（旧仕様）は無視される: 別の形式は新規としては出ない
    const out2 = q(cards, { firstCorrect: fc, newRemaining: 2, unlockRemaining: 100 });
    expect(out2.map((c) => `${c.wordId}:${c.mode}`).sort()).toEqual(['a:en2ja', 'e:en2ja']);
  });

  it('never places two cards of the same word back to back when avoidable', () => {
    const cards = [
      review('a', '0', 'en2ja', NOW - 3000),
      review('a', '0', 'ja2en', NOW - 2000),
      review('a', '1', 'en2ja', NOW - 1000),
      review('b', '0', 'en2ja', NOW - 900),
      review('c', '0', 'en2ja', NOW - 800),
    ];
    const out = q(cards, { newRemaining: 0 });
    // a/0 の 2 形式は同じ日に重ねない（期日が早い方だけ）
    expect(out).toHaveLength(4);
    expect(out.filter((c) => c.senseId === 'a/0').map((c) => c.mode)).toEqual(['en2ja']);
    for (let i = 1; i < out.length; i++) expect(out[i].wordId).not.toBe(out[i - 1].wordId);
  });

  it('同じ語義の別形式は 1 日 1 つ: 今日ほかの形式に答えたら復習は翌日以降、学習ステップ中は例外', () => {
    const answered = new Map([['a/0', new Set(['a/0:en2ja'])]]);
    const sib = review('a', '0', 'ja2en', NOW - 2000);
    expect(q([sib], { newRemaining: 0, answeredSensesToday: answered })).toHaveLength(0);
    // 自分自身に答えただけなら止めない
    expect(q([sib], { newRemaining: 0, answeredSensesToday: new Map([['a/0', new Set([sib.id])]]) })).toHaveLength(1);
    // 学習ステップ中（10 分後の再出題など）は止めない
    expect(q([{ ...sib, state: 1 }], { newRemaining: 0, answeredSensesToday: answered })).toHaveLength(1);
    // 手元の束にすでに同じ語義があるときも重ねない
    expect(q([sib], { newRemaining: 0, queuedSenses: new Set(['a/0']) })).toHaveLength(0);
  });
});

describe('spreadByWord', () => {
  it('keeps order when there is no conflict and falls back when unavoidable', () => {
    expect(spreadByWord([{ wordId: 'a' }, { wordId: 'b' }]).map((x) => x.wordId)).toEqual(['a', 'b']);
    expect(spreadByWord([{ wordId: 'a' }, { wordId: 'a' }]).map((x) => x.wordId)).toEqual(['a', 'a']);
    expect(spreadByWord([{ wordId: 'a' }, { wordId: 'a' }, { wordId: 'b' }]).map((x) => x.wordId)).toEqual([
      'a',
      'b',
      'a',
    ]);
  });
});

describe('advanceSession', () => {
  const words: Record<string, string> = { c1: 'a', c2: 'b', c3: 'c', c4: 'd', c5: 'e', c6: 'f', c7: 'a' };
  const wordOf = (id: string) => words[id];
  const ids = (q: string[]) => q;

  it('removes a correctly answered card', () => {
    const s = advanceSession({ queue: ['c1', 'c2'], answered: 0, wrong: 0 }, true, wordOf);
    expect(ids(s.queue)).toEqual(['c2']);
    expect(s.answered).toBe(1);
  });

  it('re-inserts a wrong card a few positions later', () => {
    const s = advanceSession({ queue: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], answered: 0, wrong: 0 }, false, wordOf, 4);
    expect(s.queue.indexOf('c1')).toBe(4);
    expect(s.queue).toHaveLength(6);
    expect(s.wrong).toBe(1);
  });

  it('re-queue distance varies within the range instead of a fixed position', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) seen.add(requeueGap(() => i / 60));
    expect(Math.min(...seen)).toBe(REQUEUE_MIN);
    expect(Math.max(...seen)).toBe(REQUEUE_MAX);
    expect(seen.size).toBe(REQUEUE_MAX - REQUEUE_MIN + 1);
    expect(requeueGap(() => 0.999999)).toBe(REQUEUE_MAX);
    const q = Array.from({ length: 12 }, (_, i) => `x${i}`);
    const pos = new Set<number>();
    for (let i = 0; i < 200; i++) pos.add(advanceSession({ queue: q, answered: 0, wrong: 0 }, false, (id) => id).queue.indexOf('x0'));
    expect(pos.size).toBeGreaterThan(2);
    for (const p of pos) expect(p).toBeGreaterThanOrEqual(REQUEUE_MIN), expect(p).toBeLessThanOrEqual(REQUEUE_MAX);
  });

  it('re-inserts at the end when the queue is short', () => {
    const s = advanceSession({ queue: ['c1', 'c2'], answered: 0, wrong: 0 }, false, wordOf);
    expect(s.queue).toEqual(['c2', 'c1']);
  });

  it('avoids placing the re-queued card next to another card of the same word', () => {
    // c7 も単語 a。GAP 位置の隣に c7 があるときは後ろにずらす
    const s = advanceSession({ queue: ['c1', 'c2', 'c3', 'c4', 'c7', 'c5', 'c6'], answered: 0, wrong: 0 }, false, wordOf, 4);
    const i = s.queue.indexOf('c1');
    expect(wordOf(s.queue[i - 1])).not.toBe('a');
    if (i + 1 < s.queue.length) expect(wordOf(s.queue[i + 1])).not.toBe('a');
  });

  it('startSession keeps queue order', () => {
    const cards = [card('a', '0', 'en2ja'), card('b', '0', 'en2ja')];
    expect(startSession(cards).queue).toEqual(cards.map((c) => c.id));
  });
});

describe('spreadByWord window', () => {
  it('keeps cards of the same word at least SPREAD_WINDOW apart when possible', () => {
    const items = ['a', 'a', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].map((wordId) => ({ wordId }));
    const out = spreadByWord(items, 3).map((x) => x.wordId);
    const pos = out.flatMap((w, i) => (w === 'a' ? [i] : []));
    expect(pos[1] - pos[0]).toBeGreaterThan(3);
    expect(pos[2] - pos[1]).toBeGreaterThan(3);
  });
});

describe('新しい語義の枠: やさしい語（A1・A2）・標準（B1）・発展（B2 以上）で分け合う', () => {
  // e = A1（やさしい語の多義）、m = B1、h = B2、u = 自分で追加した語（レベルなし）。数字が頻度順位
  const LEVEL: Record<string, number | undefined> = { e: 0, m: 2, h: 3, u: undefined };
  const lv = (c: Card) => ({ rank: Number(c.wordId.slice(1)), senseOrder: 0, prevSenseId: null, level: LEVEL[c.wordId[0]] });
  const mk = (prefix: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => card(`${prefix}${from + i}`, '0', 'en2ja'));
  const easy = mk('e', 10);
  const main = mk('m', 20);
  const high = mk('h', 20, 100); // 頻度順位はどれも B1 より後ろ
  const run = (cards: Card[], newRemaining: number) =>
    buildQueue({ cards, info: lv, now: NOW, firstCorrect: new Map(), newRemaining, unlockRemaining: 0 });
  const count = (out: Card[], p: string) => out.filter((c) => c.wordId[0] === p).length;

  it('やさしい語は枠の 5 分の 1 まで。残りは上のレベルから取る', () => {
    const out = run([...easy, ...main], 20);
    expect(out).toHaveLength(20);
    expect(count(out, 'e')).toBe(4);
  });
  it('発展（B2 以上）は、標準（B1）が残っていても最初の枠から出る', () => {
    const out = run([...easy, ...main, ...high], 10);
    expect(out).toHaveLength(10);
    expect([count(out, 'e'), count(out, 'm'), count(out, 'h')]).toEqual([2, 4, 4]);
    // 帯の中は頻度順（上から）
    expect(out.filter((c) => c.wordId[0] === 'h').map((c) => c.wordId).sort()).toEqual(['h100', 'h101', 'h102', 'h103']);
    expect(out.filter((c) => c.wordId[0] === 'm').map((c) => c.wordId).sort()).toEqual(['m0', 'm1', 'm2', 'm3']);
  });
  it('自分で追加した語は帯に関係なく最優先', () => {
    const out = run([...easy, ...main, ...high, ...mk('u', 3, 9000)], 10);
    expect(count(out, 'u')).toBe(3);
    expect(out).toHaveLength(10);
  });
  it('並びはレベル順ではなく頻度順（後回しの語義は最後）', () => {
    const info = (c: Card) => ({ ...lv(c), late: c.wordId === 'm0' });
    const cards = [card('h5', '0', 'en2ja'), card('m0', '0', 'en2ja'), card('m9', '0', 'en2ja'), card('e7', '0', 'en2ja')];
    const out = buildQueue({ cards, info, now: NOW, firstCorrect: new Map(), newRemaining: 10, unlockRemaining: 0 });
    expect(out.map((c) => c.wordId)).toEqual(['h5', 'e7', 'm9', 'm0']);
  });
  it('推測語は、必修の語がどの帯にも残っていないときだけ出る', () => {
    const info = (c: Card) => ({ ...lv(c), guess: c.wordId[0] === 'h' });
    // 発展の帯が推測語だけでも、標準・やさしい語が残っていれば推測語は出ない
    const some = buildQueue({ cards: [...easy, ...main, ...high], info, now: NOW, firstCorrect: new Map(), newRemaining: 10, unlockRemaining: 0 });
    expect(count(some, 'h')).toBe(0);
    expect(some).toHaveLength(10);
    // 必修が尽きたら、余った枠に頻度順で出る
    const rest = buildQueue({ cards: [...mk('m', 3), ...high], info, now: NOW, firstCorrect: new Map(), newRemaining: 10, unlockRemaining: 0 });
    expect(rest.map((c) => c.wordId)).toEqual(['m0', 'm1', 'm2', 'h100', 'h101', 'h102', 'h103', 'h104', 'h105', 'h106']);
  });
  it('上のレベルが足りなければ、やさしい語で埋める', () => {
    const out = run([...easy, ...main.slice(0, 3)], 10);
    expect(out).toHaveLength(10);
    expect(count(out, 'm')).toBe(3);
  });
  it('やさしい語しか無ければ、そのまま枠いっぱい出す', () => {
    expect(run(easy, 8)).toHaveLength(8);
  });
});

describe('学習の配分（新単語寄り）', () => {
  const words = ['a', 'b', 'c', 'd', 'e'];
  const dues = words.map((w, i) => review(`r${w}`, `r${w}/0`, 'en2ja', NOW - (10 - i) * DAY));
  const news = words.map((w) => card(w, `${w}/0`, 'en2ja'));
  const build = (extra: Partial<Parameters<typeof buildQueue>[0]>) =>
    buildQueue({ cards: [...dues, ...news], info, now: NOW, firstCorrect: new Map(), newRemaining: 3, unlockRemaining: 3, ...extra });

  it('既定は復習を全部出してから新しい語義', () => {
    const out = build({});
    expect(out.slice(0, 5).every((c) => c.state === 2)).toBe(true);
    expect(out.slice(5).map((c) => c.state)).toEqual([0, 0, 0]);
  });

  it('新単語寄りは新しい語義から始めて交互に出し、復習は古い順に上限まで', () => {
    const out = build({ dueLimit: 3, interleaveNew: true });
    expect(out.map((c) => c.state)).toEqual([0, 2, 0, 2, 0, 2]);
    // 期日の古い 3 つだけ（残り 2 つは次のまとまり）
    expect(out.filter((c) => c.state === 2).map((c) => c.wordId)).toEqual(['ra', 'rb', 'rc']);
  });

  it('覚え直しの途中のカードは上限に数えず必ず出す', () => {
    const relearn = card('z', 'z/0', 'en2ja', { state: 3, due: NOW - 1000, reps: 4 });
    const out = buildQueue({ cards: [...dues, relearn], info, now: NOW, firstCorrect: new Map(), newRemaining: 0, unlockRemaining: 0, dueLimit: 1 });
    expect(out.map((c) => c.wordId).sort()).toEqual(['ra', 'z']);
  });
});

describe('復習は 1 語義 1 問（形式は持ち回り）', () => {
  const all = (sense: string, due: number, patch: (m: CardMode) => Partial<Card> = () => ({})) =>
    (['en2ja', 'ja2en', 'cloze', 'listen'] as CardMode[]).map((m) => review('a', sense, m, due, patch(m)));

  it('期日の来た同じ語義の 4 枚からは 1 枚だけ', () => {
    const out = q([...all('0', NOW - 1000), ...all('1', NOW - 2000)], { newRemaining: 0 });
    expect(out).toHaveLength(2);
    expect(new Set(out.map((c) => c.senseId)).size).toBe(2);
    expect(selectDue({ cards: all('0', NOW - 1000), now: NOW })).toHaveLength(1);
  });

  it('いちばん長く出していない形式（shownAt が古い）を選ぶ。同じなら英→日・日→英・穴埋め・リスニングの順', () => {
    const shown: Record<CardMode, number | undefined> = { en2ja: NOW - DAY, ja2en: NOW - 3 * DAY, cloze: NOW - 2 * DAY, listen: NOW - 4 * DAY + 1 };
    expect(q(all('0', NOW - 1000, (m) => ({ shownAt: shown[m] })), { newRemaining: 0 }).map((c) => c.mode)).toEqual(['listen']);
    // listen を出した後: 次は ja2en
    shown.listen = NOW;
    expect(q(all('0', NOW - 1000, (m) => ({ shownAt: shown[m] })), { newRemaining: 0 }).map((c) => c.mode)).toEqual(['ja2en']);
    // 一度も出していない形式が並べば、形式の順番
    expect(q(all('0', NOW - 1000), { newRemaining: 0 }).map((c) => c.mode)).toEqual(['en2ja']);
    expect(q(all('0', NOW - 1000, (m) => (m === 'en2ja' ? { shownAt: NOW - DAY } : {})), { newRemaining: 0 }).map((c) => c.mode)).toEqual(['ja2en']);
    // 間違えたまま（recheck）の形式があれば、それ自身で確かめる
    expect(q(all('0', NOW - 1000, (m) => (m === 'cloze' ? { recheck: 1, shownAt: NOW - 1000 } : {})), { newRemaining: 0 }).map((c) => c.mode)).toEqual(['cloze']);
  });

  it('期日前のきょうだいは持ち回りの候補にしない（期日の来たカードの中から選ぶ）', () => {
    const cards = [review('a', '0', 'en2ja', NOW - 1000, { shownAt: NOW - DAY }), review('a', '0', 'ja2en', NOW + 5 * DAY)];
    expect(q(cards, { newRemaining: 0 }).map((c) => c.mode)).toEqual(['en2ja']);
  });

  it('設定で選んでいない形式は、新規でも期日でも出さない（modeOk）', () => {
    const enabled = new Set<CardMode>(['en2ja', 'ja2en']);
    const modeOk = (c: Card) => enabled.has(c.mode);
    const cards = [
      ...all('0', NOW - 1000, (m) => ({ shownAt: m === 'cloze' || m === 'listen' ? undefined : NOW - DAY })),
      review('b', '0', 'cloze', NOW - 1000),
      review('c', '0', 'listen', NOW - 1000),
      card('d', '0', 'ja2en'),
      card('d', '0', 'cloze'),
    ];
    const out = buildQueue({ cards, info, now: NOW, firstCorrect: new Map([['d/0', THREE_DAYS_AGO]]), newRemaining: 10, unlockRemaining: 10, modeOk });
    expect(out.map((c) => `${c.senseId}:${c.mode}`)).toEqual(['a/0:en2ja']);
    expect(selectDue({ cards, now: NOW, modeOk })).toHaveLength(1);
  });

  it('覚え始め・覚え直しの途中のカードがある語義は、復習のカードを別に出さない', () => {
    const relearn = review('a', '0', 'ja2en', NOW - 60_000, { state: 3 });
    const cards = [relearn, review('a', '0', 'en2ja', NOW - DAY), review('a', '0', 'cloze', NOW - DAY)];
    expect(q(cards, { newRemaining: 0 }).map((c) => c.id)).toEqual([relearn.id]);
  });

  it('今日その語義のどれかの形式に答えた（間違えた）なら、ほかの形式は今日は出さない', () => {
    const answered = new Map([['a/0', new Set(['a/0:ja2en'])]]);
    expect(q(all('0', NOW - 1000), { newRemaining: 0, answeredSensesToday: answered })).toHaveLength(0);
    expect(selectDue({ cards: all('0', NOW - 1000), now: NOW, answeredSensesToday: answered })).toHaveLength(0);
  });
});
