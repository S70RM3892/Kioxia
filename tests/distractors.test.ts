import { selectContextDistractors } from '../src/lib/distractors';
import { isContextVariant, CONTEXT_MIN_CORRECT } from '../src/lib/question';
import { newCard } from '../src/lib/scheduler';
import type { Sense } from '../src/db/types';
import { describe, expect, it } from 'vitest';
import {
  buildChoices,
  meaningParts,
  meaningsOverlap,
  selectDistractors,
  type Candidate,
} from '../src/lib/distractors';
import seed from '../src/data/builtin.json';
import type { PartOfSpeech } from '../src/db/types';

function cand(
  wordId: string,
  headword: string,
  pos: PartOfSpeech,
  rank: number,
  meaning: string,
  senseId = `${wordId}-${meaning}`,
): Candidate {
  return { wordId, senseId, headword, pos, rank, meaning };
}

/** 決定的な疑似乱数 */
function seeded(n = 1) {
  let x = n;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

const address1 = cand('address', 'address', 'verb', 1200, '〈問題など〉に取り組む、対処する');
const address2 = cand('address', 'address', 'verb', 1200, '〈聴衆など〉に演説する、話しかける');

const pool: Candidate[] = [
  address1,
  address2,
  cand('abandon', 'abandon', 'verb', 3500, '～を捨てる、断念する'),
  cand('acquire', 'acquire', 'verb', 3000, '〈知識・技能など〉を身につける、獲得する'),
  cand('maintain', 'maintain', 'verb', 1500, '～を維持する、保つ'),
  cand('intend', 'intend', 'verb', 2300, '～するつもりである、意図する'),
  cand('alter', 'alter', 'verb', 4300, '～を変える、改める'),
  cand('deprive', 'deprive', 'verb', 6000, '〈人〉から～を奪う'),
  cand('tackle', 'tackle', 'verb', 4000, '～に取り組む'), // address1 と同義
  cand('speak', 'speak', 'verb', 300, '演説する'), // address2 と同義
  cand('address-dup', 'Address', 'verb', 1200, '別の意味'), // 見出しの重複
  cand('ancestor', 'ancestor', 'noun', 5600, '祖先'),
  cand('notion', 'notion', 'noun', 3800, '概念、考え'),
];

describe('meaningParts / meaningsOverlap', () => {
  it('splits on Japanese punctuation and strips ～ and leading particles', () => {
    expect(meaningParts('～に取り組む、対処する')).toEqual(['取り組む', '対処する']);
    expect(meaningParts('（よくない）結果、影響')).toEqual(['結果', '影響']);
  });
  it('detects overlap of any fragment', () => {
    expect(meaningsOverlap('取り組む、対処する', '～に取り組む')).toBe(true);
    expect(meaningsOverlap('祖先', '概念、考え')).toBe(false);
  });
});

describe('selectDistractors', () => {
  const base = {
    answer: address1,
    answerWordMeanings: [address1.meaning, address2.meaning],
    pool,
  };

  it('returns 3 distractors', () => {
    const d = selectDistractors({ ...base, mode: 'en2ja', rng: seeded(1) });
    expect(d).toHaveLength(3);
  });

  it('never uses another sense of the same word, nor the same headword string', () => {
    for (let s = 1; s < 50; s++) {
      const d = selectDistractors({ ...base, mode: 'ja2en', rng: seeded(s) });
      expect(d.every((c) => c.wordId !== 'address')).toBe(true);
      expect(d.every((c) => c.headword.toLowerCase() !== 'address')).toBe(true);
    }
  });

  it('never uses a candidate whose meaning overlaps any sense of the answer word (synonym duplicates)', () => {
    for (let s = 1; s < 50; s++) {
      for (const mode of ['en2ja', 'ja2en', 'cloze'] as const) {
        const d = selectDistractors({ ...base, mode, rng: seeded(s) });
        const ids = d.map((c) => c.wordId);
        expect(ids).not.toContain('tackle');
        expect(ids).not.toContain('speak');
      }
    }
  });

  it('prefers the same part of speech', () => {
    for (let s = 1; s < 30; s++) {
      const d = selectDistractors({ ...base, mode: 'en2ja', rng: seeded(s) });
      expect(d.every((c) => c.pos === 'verb')).toBe(true);
    }
  });

  it('prefers near frequency rank (nearWindow)', () => {
    const d = selectDistractors({ ...base, mode: 'en2ja', rng: seeded(3), nearWindow: 3 });
    // address(1200) に近い動詞 3 つ: maintain(1500), intend(2300), acquire(3000)
    expect(d.map((c) => c.wordId).sort()).toEqual(['acquire', 'intend', 'maintain']);
  });

  it('falls back to other parts of speech when the same POS runs out', () => {
    const small = [address1, address2, cand('abandon', 'abandon', 'verb', 3500, '～を捨てる'), ...pool.filter((c) => c.pos === 'noun')];
    const d = selectDistractors({ ...base, pool: small, mode: 'en2ja', rng: seeded(2) });
    expect(d).toHaveLength(3);
    expect(d[0].pos).toBe('verb');
    expect(d.slice(1).every((c) => c.pos === 'noun')).toBe(true);
  });

  it('does not return two choices with the same display text or the same word', () => {
    const dupPool = [
      ...pool,
      cand('w1', 'gather', 'verb', 1300, '集める'),
      cand('w2', 'collect', 'verb', 1300, '集める'),
      cand('w3', 'gather', 'verb', 1300, '寄せ集める'),
    ];
    for (let s = 1; s < 50; s++) {
      const d = selectDistractors({ ...base, pool: dupPool, mode: 'en2ja', rng: seeded(s), nearWindow: 20 });
      const texts = d.map((c) => c.meaning);
      expect(new Set(texts).size).toBe(texts.length);
      const heads = selectDistractors({ ...base, pool: dupPool, mode: 'ja2en', rng: seeded(s), nearWindow: 20 }).map((c) => c.headword);
      expect(new Set(heads).size).toBe(heads.length);
    }
  });

  it('works with multi-word headwords', () => {
    const p = [
      cand('ms', 'make sense', 'phrase', 1600, '意味をなす、筋が通る'),
      cand('li', 'look into', 'phrase', 2700, '～を調べる、調査する'),
      cand('cf', 'come up with', 'phrase', 2000, '～を思いつく'),
      cand('gu', 'give up', 'phrase', 900, '～をあきらめる'),
    ];
    const d = selectDistractors({ answer: p[0], answerWordMeanings: [p[0].meaning], pool: p, mode: 'ja2en', rng: seeded(1) });
    expect(d.map((c) => c.headword).sort()).toEqual(['come up with', 'give up', 'look into']);
  });

  it('produces valid distractors for every sense in the seed data', () => {
    type SeedW = { headword: string; pos: PartOfSpeech; rank: number; senses: { pos?: PartOfSpeech; meaning: string }[] };
    const words = (seed as { words: SeedW[] }).words;
    const all: Candidate[] = words.flatMap((w) =>
      w.senses.map((s, i) => cand(w.headword, w.headword, s.pos ?? w.pos, w.rank, s.meaning, `${w.headword}#${i}`)),
    );
    for (const w of words) {
      const meanings = w.senses.map((s) => s.meaning);
      for (const a of all.filter((c) => c.wordId === w.headword)) {
        for (const mode of ['en2ja', 'ja2en'] as const) {
          const d = selectDistractors({ answer: a, answerWordMeanings: meanings, pool: all, mode, rng: seeded(7) });
          expect(d).toHaveLength(3);
          for (const c of d) {
            expect(c.wordId).not.toBe(w.headword);
            expect(meanings.some((m) => meaningsOverlap(m, c.meaning))).toBe(false);
          }
        }
      }
    }
  }, 60_000);
});

describe('buildChoices', () => {
  it('contains the answer exactly once among 4 choices', () => {
    const d = selectDistractors({ answer: address1, answerWordMeanings: [address1.meaning], pool, mode: 'en2ja', rng: seeded(5) });
    const choices = buildChoices(address1, d, seeded(9));
    expect(choices).toHaveLength(4);
    expect(choices.filter((c) => c === address1)).toHaveLength(1);
  });
});


describe('context variant (choose the sense that fits the sentence)', () => {
  const term = [
    cand('term', 'term', 'noun', 800, '用語、専門語', 't0'),
    cand('term', 'term', 'noun', 800, '期間、任期、学期', 't1'),
    cand('term', 'term', 'noun', 800, '（複数形で）間柄、関係', 't2'),
  ];
  const content = [cand('content', 'content', 'noun', 2000, '中身、内容', 'c0'), cand('content', 'content', 'adjective', 2000, '満足している', 'c1')];
  const fullPool = [...pool, ...term, ...content];

  it('uses the other senses of the same word as distractors', () => {
    for (let s = 1; s < 20; s++) {
      const d = selectContextDistractors({
        answer: term[1],
        siblings: term,
        answerWordMeanings: term.map((t) => t.meaning),
        pool: fullPool,
        rng: seeded(s),
      });
      expect(d).toHaveLength(3);
      expect(d.filter((c) => c.wordId === 'term').map((c) => c.senseId).sort()).toEqual(['t0', 't2']);
      expect(d.some((c) => c.senseId === 't1')).toBe(false);
      // 補充は通常の誤答（別の単語、正解語の語義と重ならない）
      const pad = d.filter((c) => c.wordId !== 'term');
      expect(pad).toHaveLength(1);
    }
  });

  it('pads up to 3 with ordinary distractors when the word has only 2 senses', () => {
    const d = selectContextDistractors({
      answer: content[0],
      siblings: content,
      answerWordMeanings: content.map((c) => c.meaning),
      pool: fullPool,
      rng: seeded(4),
    });
    expect(d).toHaveLength(3);
    expect(d.filter((c) => c.wordId === 'content').map((c) => c.senseId)).toEqual(['c1']);
    expect(new Set(d.map((c) => c.meaning)).size).toBe(3);
  });

  it('caps sibling distractors at 3 for words with many senses', () => {
    const many = ['走る', '経営する', '流れる', '立候補する', '作動する'].map((m, i) => cand('run', 'run', 'verb', 300, m, `r${i}`));
    const d = selectContextDistractors({ answer: many[0], siblings: many, answerWordMeanings: many.map((m) => m.meaning), pool, rng: seeded(2) });
    expect(d).toHaveLength(3);
    expect(d.every((c) => c.wordId === 'run' && c.senseId !== 'r0')).toBe(true);
  });

  it('is used only for en2ja of a polysemous word with an example, after 2 correct answers', () => {
    const sense = { id: 's', wordId: 'w', order: 0, meaning: 'm', exampleEn: 'a {{word}} b', updatedAt: 0, deleted: 0 } as Sense;
    const c = { ...newCard('s', 'w', 'en2ja', 0), correctCount: CONTEXT_MIN_CORRECT };
    expect(isContextVariant(c, sense, 2)).toBe(true);
    expect(isContextVariant({ ...c, correctCount: 1 }, sense, 2)).toBe(false);
    expect(isContextVariant(c, sense, 1)).toBe(false);
    expect(isContextVariant({ ...c, mode: 'ja2en' }, sense, 2)).toBe(false);
    expect(isContextVariant(c, { ...sense, exampleEn: undefined }, 2)).toBe(false);
  });
});
