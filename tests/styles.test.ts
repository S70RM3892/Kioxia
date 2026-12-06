import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppDB, getDb, setDb } from '../src/db/db';
import { amendReview, ensureSeed, loadStudyData, recordReview, type SeedFile } from '../src/db/repo';
import type { AnswerStyle, Card, ReviewLog, Sense, Word } from '../src/db/types';
import { builtinSenseId, builtinWordId, cardId } from '../src/lib/ids';
import { hashString, rotate, rotateFor, splitGlosses } from '../src/lib/glosses';
import { buildCandidatePool, buildQuestion, styleOrder } from '../src/lib/question';
import { meaningsOverlap } from '../src/lib/distractors';
import { newCard } from '../src/lib/scheduler';
import { computeStats } from '../src/lib/stats';
import { attachExtras, parseDataFile, parseExtrasFile, type DataError } from '../src/data/parse';

const DAY = 24 * 3600 * 1000;
let n = 0;
beforeEach(() => setDb(new AppDB(`st-${n++}`)));

function seeded(k = 1) {
  let x = k;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

describe('gloss splitting and rotation', () => {
  it('splits a meaning into glosses, keeping the leading object pattern and parenthesised notes attached', () => {
    expect(splitGlosses('～を維持する、保つ')).toEqual(['～を維持する', '～を保つ']);
    expect(splitGlosses('〈問題など〉に取り組む、対処する')).toEqual(['〈問題など〉に取り組む', '〈問題など〉に対処する']);
    expect(splitGlosses('（account for で）～の割合を占める')).toEqual(['（account for で）～の割合を占める']);
    expect(splitGlosses('（複数形で）間柄、関係')).toEqual(['（複数形で）間柄', '（複数形で）関係']);
    expect(splitGlosses('反対、逆（の立場）')).toEqual(['反対（の立場）', '逆（の立場）']);
    // 括弧の中の「、」では切らない
    expect(splitGlosses('（知識、感情などの）深み')).toEqual(['（知識、感情などの）深み']);
    expect(splitGlosses('〈食事・睡眠など〉を急いでとる、〈機会〉に飛びつく')).toEqual([
      '〈食事・睡眠など〉を急いでとる',
      '〈機会〉に飛びつく',
    ]);
  });

  it('never shows the same variant twice in a row, covers every variant, and is the same on every device', () => {
    const vs = ['a', 'b', 'c'];
    const shown = Array.from({ length: 9 }, (_, i) => rotate(vs, i));
    for (let i = 1; i < shown.length; i++) expect(shown[i]).not.toBe(shown[i - 1]);
    expect(new Set(shown.slice(0, 3))).toEqual(new Set(vs));
    // 決定的: 同じ表示回数なら同じ（端末・乱数に依存しない）
    expect(Array.from({ length: 9 }, (_, i) => rotate(vs, i))).toEqual(shown);
    // 誤答側も同じ性質（ずれは語義 id から決まる）
    const ds = Array.from({ length: 6 }, (_, i) => rotateFor(['x', 'y'], i, 'sense-1'));
    for (let i = 1; i < ds.length; i++) expect(ds[i]).not.toBe(ds[i - 1]);
    expect(rotateFor(['x', 'y'], 3, 'sense-1')).toBe(rotateFor(['x', 'y'], 3, 'sense-1'));
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(rotate(['only'], 5)).toBe('only');
  });
});

// ---- 出題の組み立て ----
const W = (id: string, headword: string, rank: number, pos: Word['pos'] = 'verb'): Word => ({
  id, headword, rank, pos, tags: [], source: 'builtin', createdAt: 0, updatedAt: 0, deleted: 0,
});
const S = (id: string, wordId: string, meaning: string, extra: Partial<Sense> = {}): Sense => ({
  id, wordId, order: 0, meaning, exampleEn: `We {{${wordId}}} it.`, exampleJa: '訳', updatedAt: 0, deleted: 0, ...extra,
});

function fixture() {
  const words = [
    W('maintain', 'maintain', 100),
    W('reject', 'reject', 101),
    W('obtain', 'obtain', 102),
    W('reduce', 'reduce', 103),
    W('admire', 'admire', 104),
    W('mine', 'mine', 105), // 自分で追加した語（補助データなし）
    W('trust', 'trust', 106),
  ];
  const senses = [
    S('m0', 'maintain', '～を維持する、保つ', { core: ['維持', '保持'], contrast: ['放置'], paraphrase: ['keep', 'keep going'], misuse: 'She {{maintained}} the glass into pieces.', emoji: '🔧' }),
    S('m1', 'maintain', '～と主張する', { order: 1, core: ['主張'], paraphrase: ['say firmly'] }),
    S('r0', 'reject', '～を拒む、断る', { core: ['拒否'], paraphrase: ['say no to'], emoji: '🙅' }),
    S('o0', 'obtain', '～を得る、手に入れる', { core: ['獲得'], paraphrase: ['get'], emoji: '🎁' }),
    S('d0', 'reduce', '～を減らす', { core: ['削減'], paraphrase: ['make smaller'], emoji: '📉' }),
    S('a0', 'admire', '～に感心する、称賛する', { core: ['称賛'], paraphrase: ['think highly of'], emoji: '👏' }),
    S('t0', 'trust', '～を信頼する', { core: ['信頼', '主張'], paraphrase: ['believe in'] }),
    S('u0', 'mine', '自分のもの'),
  ];
  const data = {
    words: new Map(words.map((w) => [w.id, w])),
    senses: new Map(senses.map((s) => [s.id, s])),
    sensesByWord: new Map<string, Sense[]>(),
  };
  for (const s of senses) data.sensesByWord.set(s.wordId, [...(data.sensesByWord.get(s.wordId) ?? []), s]);
  const pool = buildCandidatePool(data.words, data.senses.values());
  return { data, pool };
}
const cardFor = (senseId: string, wordId: string, extra: Partial<Card> = {}): Card => ({ ...newCard(senseId, wordId, 'en2ja', 0), ...extra });

describe('answer style selection', () => {
  it('rotates among the enabled styles that apply to the card, one per review', () => {
    const { data } = fixture();
    const sense = data.senses.get('m0')!;
    const styles: AnswerStyle[] = ['ja4', 'kanji', 'paraphrase'];
    const firsts = Array.from({ length: 6 }, (_, reps) => styleOrder(cardFor('m0', 'maintain', { reps }), sense, { styles }).order[0]);
    expect(new Set(firsts)).toEqual(new Set(styles));
    for (let i = 1; i < firsts.length; i++) expect(firsts[i]).not.toBe(firsts[i - 1]);
  });

  it('falls back gracefully: words without side data, other card directions and the test all use the Japanese 4-choice style', () => {
    const { data, pool } = fixture();
    const all: AnswerStyle[] = ['kanji', 'binary', 'paraphrase', 'judge', 'emoji'];
    const mine = cardFor('u0', 'mine');
    expect(styleOrder(mine, data.senses.get('u0')!, { styles: all }).order).toEqual(['ja4']);
    const q = buildQuestion(mine, data, pool, seeded(1), { styles: all })!;
    expect(q.style).toBe('ja4');
    expect(q.choices).toHaveLength(4);
    const ja2en = { ...cardFor('m0', 'maintain'), mode: 'ja2en' as const };
    expect(styleOrder(ja2en, data.senses.get('m0')!, { styles: all }).order).toEqual(['ja4']);
    expect(styleOrder(cardFor('m0', 'maintain'), data.senses.get('m0')!, { styles: all, noHints: true }).order).toEqual(['ja4']);
  });

  it('uses the coarse two-choice style only for new and young cards, and never for 仕分け verification', () => {
    const { data } = fixture();
    const sense = data.senses.get('m0')!;
    const o = (extra: Partial<Card>) => styleOrder(cardFor('m0', 'maintain', extra), sense, { styles: ['binary', 'kanji'] }).order;
    expect(o({ state: 0 })).toContain('binary');
    expect(o({ state: 2, scheduledDays: 10 })).toContain('binary');
    expect(o({ state: 2, scheduledDays: 40 })).not.toContain('binary');
    expect(o({ state: 0, triage: 'known' })).not.toContain('binary');
  });

  it('kanji labels: never the answer label, never a label of another sense of the same word, all distinct', () => {
    const { data, pool } = fixture();
    for (let reps = 0; reps < 6; reps++) {
      const q = buildQuestion(cardFor('m0', 'maintain', { reps }), data, pool, seeded(reps + 1), { styles: ['kanji'] })!;
      expect(q.style).toBe('kanji');
      const answer = q.choices[q.answerIndex];
      expect(['維持', '保持']).toContain(answer);
      const others = q.choices.filter((_, i) => i !== q.answerIndex);
      expect(others).toHaveLength(3);
      expect(new Set(q.choices).size).toBe(4);
      for (const c of others) {
        expect(['維持', '保持', '主張']).not.toContain(c); // 主張 は同じ単語の別語義（trust の核にもある）
      }
    }
    // 表示する核は回るが、同じ回数なら同じ
    const a = (reps: number) => {
      const q = buildQuestion(cardFor('m0', 'maintain', { reps }), data, pool, seeded(9), { styles: ['kanji'] })!;
      return q.choices[q.answerIndex];
    };
    expect(a(0)).not.toBe(a(1));
    expect(a(2)).toBe(a(0));
  });

  it('paraphrase, emoji, two-choice and ○× questions are built from the side data', () => {
    const { data, pool } = fixture();
    const p = buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(2), { styles: ['paraphrase'] })!;
    expect(p.style).toBe('paraphrase');
    expect(['keep', 'keep going']).toContain(p.choices[p.answerIndex]);
    expect(p.choices.filter((c) => c === 'say firmly')).toEqual([]); // 同じ単語の別語義は使わない
    const e = buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(3), { styles: ['emoji'] })!;
    expect(e.style).toBe('emoji');
    expect(e.choices[e.answerIndex]).toBe('🔧');
    expect(new Set(e.choices).size).toBe(4);
    const b = buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(4), { styles: ['binary'] })!;
    expect(b.choices).toHaveLength(2);
    expect(['維持', '保持']).toContain(b.choices[b.answerIndex]);
    expect(b.choices[1 - b.answerIndex]).toBe('放置');
    const kinds = new Set<string>();
    for (let k = 1; k < 30; k++) {
      const j = buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(k), { styles: ['judge'] })!;
      expect(j.choices).toEqual(['○', '×']);
      kinds.add(`${j.sentence === data.senses.get('m0')!.misuse}-${j.answerIndex}`);
    }
    expect(kinds).toEqual(new Set(['true-1', 'false-0']));
  });

  it('emoji falls back to another enabled style when there are too few emoji distractors', () => {
    const { data, pool } = fixture();
    const fewPool = pool.filter((c) => !['a0', 'd0'].includes(c.senseId));
    const q = buildQuestion(cardFor('m0', 'maintain'), data, fewPool, seeded(1), { styles: ['emoji'] })!;
    expect(q.style).toBe('ja4');
  });

  it('Japanese 4-choice shows one gloss at a time, rotating, with uniqueness decided on the full meanings', () => {
    const { data, pool } = fixture();
    const shown = (reps: number) => {
      const q = buildQuestion(cardFor('m0', 'maintain', { reps }), data, pool, seeded(5), { styles: ['ja4'], rotateGlosses: true })!;
      for (const c of q.choices.filter((_, i) => i !== q.answerIndex)) {
        // 誤答の訳語は 1 つだけで、その語義の意味全体が正解語のどの語義とも重ならない
        expect(c.includes('、')).toBe(false);
        const owner = [...data.senses.values()].find((s) => splitGlosses(s.meaning).includes(c))!;
        expect(meaningsOverlap(owner.meaning, '～を維持する、保つ')).toBe(false);
      }
      return q.choices[q.answerIndex];
    };
    expect(shown(0)).toBe('～を維持する');
    expect(shown(1)).toBe('～を保つ');
    expect(shown(2)).toBe('～を維持する');
    const off = buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(5), { styles: ['ja4'], rotateGlosses: false })!;
    expect(off.choices[off.answerIndex]).toBe('～を維持する、保つ');
  });
});

// ---- FSRS への記録（二択の規則、自己判定の歯止め） ----
const SEED: SeedFile = {
  version: 1,
  words: [
    {
      headword: 'maintain',
      pos: 'verb',
      level: 'B1',
      rank: 100,
      senses: [{ meaning: '～を維持する、保つ', exampleEn: 'We {{maintain}} it.', exampleJa: '訳', core: ['維持'], contrast: ['放置'], misuse: 'We {{maintain}} it into dust.' }],
    },
  ],
};
const CID = cardId(builtinSenseId(builtinWordId('maintain'), 0), 'en2ja');

async function review(style: AnswerStyle, correct: boolean, at: number) {
  const card = (await getDb().cards.get(CID))!;
  return recordReview({ card, correct, chosen: 'x', responseMs: 500, desiredRetention: 0.9, style, now: at });
}

describe('binary styles cannot graduate a card on their own', () => {
  it('keeps a new card in learning however many two-choice answers are right, until a non-binary correct answer', async () => {
    await ensureSeed(SEED, 0);
    let t = DAY;
    for (const style of ['binary', 'judge', 'binary', 'judge', 'binary'] as const) {
      const r = await review(style, true, t);
      expect(r.card.state).not.toBe(2);
      expect(r.log.rating).toBe(2); // Good の代わりに Hard（学習段階にとどまる）
      expect(r.log.style).toBe(style);
      // 「簡単」で訂正しても卒業しない
      const amended = await amendReview(r, 'easy', 0.9, t);
      expect(amended.card.state).not.toBe(2);
      t = Math.max(t + 60_000, r.card.due);
    }
    expect((await getDb().cards.get(CID))!.firm).toBeUndefined();
    // 二択以外で正解すると、その後は普通に進む
    const firm = await review('ja4', true, t);
    expect(firm.card.firm).toBe(1);
    let c = firm.card;
    for (let i = 0; i < 4 && c.state !== 2; i++) {
      t = Math.max(t + 60_000, c.due);
      c = (await review('binary', true, t)).card;
    }
    expect(c.state).toBe(2);
  });
});

describe('self-grading safeguard', () => {
  it('after N self-graded passes the next review is a choice question; a miss there is Again and resets the streak', async () => {
    await ensureSeed(SEED, 0);
    let t = DAY;
    for (let i = 1; i <= 3; i++) {
      const r = await review('self', true, t);
      expect(r.card.selfStreak).toBe(i);
      t = Math.max(t + 60_000, r.card.due);
    }
    const data = await loadStudyData(t);
    const pool = buildCandidatePool(data.words, data.senses.values());
    const card = (await getDb().cards.get(CID))!;
    const sense = data.senses.get(card.senseId)!;
    expect(styleOrder(card, sense, { styles: ['self'], selfGradeLimit: 3 })).toEqual({ order: ['ja4'], forced: true });
    expect(styleOrder(card, sense, { styles: ['self', 'kanji'], selfGradeLimit: 3 }).order[0]).toBe('kanji');
    expect(styleOrder(card, sense, { styles: ['self'], selfGradeLimit: 4 }).forced).toBe(false);
    const q = buildQuestion(card, data, pool, seeded(1), { styles: ['self'], selfGradeLimit: 3 });
    expect(q?.forced).toBe(true);
    expect(q?.style).toBe('ja4');
    const miss = await review('ja4', false, t);
    expect(miss.log.rating).toBe(1);
    expect(miss.card.selfStreak).toBeUndefined();
    expect(styleOrder(miss.card, sense, { styles: ['self'], selfGradeLimit: 3 }).order[0]).toBe('self');
    // 自己判定の「忘れてた」も Again で、連続回数は 0 に戻る
    t += 60_000;
    const s1 = await review('self', true, t);
    expect(s1.card.selfStreak).toBe(1);
    const forgot = await review('self', false, t + 60_000);
    expect(forgot.log.rating).toBe(1);
    expect(forgot.card.selfStreak).toBeUndefined();
  });
});

describe('stats per answer style', () => {
  it('counts en2ja answers per style (missing style = Japanese 4-choice)', () => {
    const now = 40 * DAY;
    const log = (style: AnswerStyle | undefined, correct: boolean): ReviewLog => ({
      id: `${Math.random()}`, cardId: 'c', senseId: 's', wordId: 'w', mode: 'en2ja', reviewedAt: now - 1000, rating: correct ? 3 : 1,
      responseMs: 1, chosen: '', correct, wasNew: false, variant: 'standard', ...(style ? { style } : {}),
      stateBefore: 2, stabilityAfter: 1, difficultyAfter: 1, scheduledDays: 1, updatedAt: 0, deleted: 0,
    });
    const st = computeStats([log(undefined, true), log('ja4', false), log('kanji', true), log('self', true), log('self', false)], [], now);
    expect(st.byStyle.ja4).toMatchObject({ reviews: 2, correct: 1 });
    expect(st.byStyle.kanji).toMatchObject({ reviews: 1, correct: 1 });
    expect(st.byStyle.self).toMatchObject({ reviews: 2, correct: 1 });
    expect(st.byStyle.emoji.reviews).toBe(0);
  });
});

describe('side-data files', () => {
  const words = `@ maintain | verb | 100 | B1
- | ～を維持する、保つ | | We {{maintain}} it. | 訳
- | ～と主張する | | He {{maintains}} that it is true. | 訳
@ reject | verb | 101 | B1
- | ～を拒む | | They {{rejected}} it. | 訳
`;
  it('parses variants and attaches them to the matching senses', () => {
    const errors: DataError[] = [];
    const ws = parseDataFile('w.txt', words, errors);
    const xs = parseExtrasFile('x.txt', `@ maintain
- 維持・保持 | 放置 | keep / keep going | She {{maintained}} the glass into pieces. | 🔧
- 主張 | 否定 | say firmly | He {{maintains}} the river. |
@ reject
- 拒否 |  | say no to |  |
`, errors);
    attachExtras('x.txt', ws, xs, errors);
    expect(errors).toEqual([]);
    expect(ws[0].senses[0]).toMatchObject({ core: ['維持', '保持'], contrast: ['放置'], paraphrase: ['keep', 'keep going'], emoji: '🔧' });
    expect(ws[0].senses[1].emoji).toBeUndefined();
    expect(ws[1].senses[0].contrast).toBeUndefined();
    expect(ws[1].senses[0].misuse).toBeUndefined();
  });

  it('reports misalignment with the words file and malformed fields', () => {
    const check = (extras: string) => {
      const errors: DataError[] = [];
      const ws = parseDataFile('w.txt', words, errors);
      attachExtras('x.txt', ws, parseExtrasFile('x.txt', extras, errors), errors);
      return errors.map((e) => e.message).join('\n');
    };
    expect(check('@ maintain\n- 維持 | 放置 | keep | We {{maintain}} x. |\n- 主張 | 否定 | say | He {{maintains}} y. |\n@ rejects\n- 拒否 | | no | |\n')).toMatch(/見出しが単語ファイルと違う/);
    expect(check('@ maintain\n- 維持 | 放置 | keep | We {{maintain}} x. |\n@ reject\n- 拒否 | | no | |\n')).toMatch(/語義の数/);
    expect(check('@ maintain\n- 維持 | 放置 | keep | We {{maintain}} x. |\n- 主張 | 否定 | say | He {{maintains}} y. |\n')).toMatch(/語の数/);
    expect(check('@ maintain\n- 維持する事 | 放置 | 保つ | We {{keep}} x. |\n- 主張 | 否定 | say | He {{maintains}} y. |\n@ reject\n- 拒否 | | no | |\n')).toMatch(
      /1〜3 文字[\s\S]*日本語が混ざっている[\s\S]*見出し語の形が含まれない/,
    );
  });
});

describe('rotating example sentences and 発音のみ', () => {
  const more = [
    { en: 'They {{maintain}} the old road.', ja: '彼らは古い道を維持している。' },
    { en: 'Try to {{maintain}} a steady pace.', ja: '一定のペースを保つようにしなさい。' },
  ];
  function withExamples() {
    const f = fixture();
    const m0 = { ...f.data.senses.get('m0')!, moreExamples: more };
    f.data.senses.set('m0', m0);
    f.data.sensesByWord.set('maintain', [m0, f.data.senses.get('m1')!]);
    return f;
  }

  it('shows a different example each time (original first), for en2ja, cloze and the real side of ○×', () => {
    const { data, pool } = withExamples();
    const shown = (mode: Card['mode'], reps: number) =>
      buildQuestion({ ...cardFor('m0', 'maintain', { reps }), mode }, data, pool, seeded(1), { styles: ['ja4'] })!.example!.en;
    expect([0, 1, 2, 3].map((r) => shown('en2ja', r))).toEqual([
      'We {{maintain}} it.',
      more[0].en,
      more[1].en,
      'We {{maintain}} it.',
    ]);
    expect(shown('cloze', 1)).toBe(more[0].en);
    for (let k = 1; k < 20; k++) {
      const j = buildQuestion(cardFor('m0', 'maintain', { reps: 2 }), data, pool, seeded(k), { styles: ['judge'] })!;
      if (j.answerIndex === 0) expect(j.sentence).toBe(more[1].en);
    }
  });

  it('works for user words with one example or none', () => {
    const { data, pool } = fixture();
    const noEx = { ...data.senses.get('u0')!, exampleEn: undefined, exampleJa: undefined };
    data.senses.set('u0', noEx);
    data.sensesByWord.set('mine', [noEx]);
    const q = buildQuestion(cardFor('u0', 'mine', { reps: 3 }), data, pool, seeded(1), { styles: ['ja4', 'judge'] })!;
    expect(q.example).toBeUndefined();
    expect(q.style).toBe('ja4');
    const one = buildQuestion(cardFor('r0', 'reject', { reps: 5 }), data, pool, seeded(1))!;
    expect(one.example!.en).toBe('We {{reject}} it.');
  });

  it('hides the spelling for en2ja in every style when 発音のみ is on, never for ja2en or cloze', () => {
    const { data, pool } = fixture();
    for (const st of ['ja4', 'self', 'kanji', 'judge'] as AnswerStyle[]) {
      expect(buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(1), { styles: [st], audioOnly: true })!.audioOnly).toBe(true);
    }
    expect(buildQuestion(cardFor('m0', 'maintain'), data, pool, seeded(1), { audioOnly: false })!.audioOnly).toBe(false);
    for (const mode of ['ja2en', 'cloze'] as const) {
      expect(buildQuestion({ ...cardFor('m0', 'maintain'), mode }, data, pool, seeded(1), { audioOnly: true })!.audioOnly).toBe(false);
    }
    expect(buildQuestion({ ...cardFor('m0', 'maintain'), mode: 'listen' }, data, pool, seeded(1))!.audioOnly).toBe(true);
  });

  it('parses the examples file, accepts "-" for no extra examples, and checks alignment and markup', async () => {
    const { parseExamplesFile, attachExamples } = await import('../src/data/parse');
    const words = `@ maintain | verb | 100 | B1
- | ～を維持する、保つ | | We {{maintain}} it. | 訳
- | ～と主張する | | He {{maintains}} that it is true. | 訳 | basic
`;
    const errors: DataError[] = [];
    const ws = parseDataFile('w.txt', words, errors);
    attachExamples('e.txt', ws, parseExamplesFile('e.txt', `@ maintain
- They {{maintain}} the road. | 彼らは道を維持する。 | Try to {{maintain}} a pace. | ペースを保て。
-
`, errors), errors);
    expect(errors).toEqual([]);
    expect(ws[0].senses[0].moreExamples).toHaveLength(2);
    expect(ws[0].senses[1].moreExamples).toBeUndefined();
    const bad: DataError[] = [];
    const ws2 = parseDataFile('w.txt', words, bad);
    attachExamples('e.txt', ws2, parseExamplesFile('e.txt', `@ maintain
- They keep the road. | 訳 | We {{maintain}} it. | 訳
- He {{says}} so. | 訳
`, bad), bad);
    expect(bad.map((e) => e.message).join('\n')).toMatch(/\{\{ \}\} が 0 個[\s\S]*重複[\s\S]*見出し語の形が含まれない/);
  });
});

describe('answer styles on the full built-in data', () => {
  it('label, paraphrase and emoji questions never share a variant with the answer and show distinct choices', async () => {
    const seed = (await import('../src/data/builtin.json')).default as unknown as SeedFile;
    const words = new Map<string, Word>();
    const senses = new Map<string, Sense>();
    const sensesByWord = new Map<string, Sense[]>();
    seed.words.forEach((w, wi) => {
      const id = `w${wi}`;
      words.set(id, W(id, w.headword, w.rank, w.pos));
      const ss = w.senses.map((s, si) => ({ ...S(`${id}-${si}`, id, s.meaning, { order: si }), ...s, basic: s.basic ? (1 as const) : undefined, id: `${id}-${si}`, wordId: id }) as Sense);
      ss.forEach((s) => senses.set(s.id, s));
      sensesByWord.set(id, ss);
    });
    const data = { words, senses, sensesByWord };
    const pool = buildCandidatePool(words, senses.values());
    const counts: Record<string, number> = {};
    for (const s of senses.values()) {
      if (s.basic) continue;
      for (const style of ['kanji', 'paraphrase', 'emoji'] as AnswerStyle[]) {
        const q = buildQuestion(cardFor(s.id, s.wordId, { reps: 1 }), data, pool, seeded(3), { styles: [style] })!;
        counts[`${style}->${q.style}`] = (counts[`${style}->${q.style}`] ?? 0) + 1;
        if (q.style !== style) continue;
        expect(new Set(q.choices).size).toBe(q.choices.length);
        const others = q.choices.filter((_, i) => i !== q.answerIndex);
        const mine = style === 'kanji' ? s.core! : style === 'paraphrase' ? s.paraphrase! : [s.emoji!];
        for (const o of others) expect(mine).not.toContain(o);
      }
    }
    // 絵文字は語義の一部にしかないので、多くは他の方式（ここでは日本語の4択）に回る
    expect(counts['emoji->emoji']).toBeGreaterThan(200);
    expect(counts['kanji->kanji']).toBeGreaterThan(5000);
    expect(counts['paraphrase->paraphrase']).toBeGreaterThan(5000);
  }, 120_000);
});
