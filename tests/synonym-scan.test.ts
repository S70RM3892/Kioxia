import { describe, expect, it } from 'vitest';
import data from '../src/data/builtin.json';
import { looksSynonymous, meaningsOverlap, selectDistractors, stemOf, type Candidate } from '../src/lib/distractors';

type W = { headword: string; pos: Candidate['pos']; rank: number; senses: { meaning: string; core?: string[] }[] };
const words = (data as unknown as { words: W[] }).words;
const pool: Candidate[] = words.flatMap((w) =>
  w.senses.map((s, i) => ({ wordId: w.headword, senseId: `${w.headword}#${i}`, headword: w.headword, pos: w.pos, rank: w.rank, meaning: s.meaning, core: s.core })),
);

describe('誤答に同義語を混ぜない', () => {
  it('語尾だけ違う訳語は同じ意味とみなす', () => {
    expect(stemOf('広範囲にわたる')).toBe('広範囲');
    expect(looksSynonymous('広範囲にわたる、大規模な', '広く行き渡った、広範囲の')).toBe(true);
    expect(looksSynonymous('走る', '歩く')).toBe(false);
    expect(looksSynonymous('重要な', '重大な')).toBe(false);
    // 同じ単語の語義どうし（名詞と動詞）の検査は厳密な一致のまま
    expect(meaningsOverlap('減少', '減少する')).toBe(false);
  });

  it('全語義で 3 つの誤答がそろい、概念ラベルや語幹が正解と重ならない（extensive に widespread を出さない）', () => {
    let seed = 1;
    const rng = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (const w of words) {
      const mine = pool.filter((c) => c.wordId === w.headword);
      const cores = new Set(mine.flatMap((c) => c.core ?? []));
      for (const answer of mine) {
        for (const mode of ['en2ja', 'ja2en'] as const) {
          const ds = selectDistractors({ answer, answerWordMeanings: mine.map((c) => c.meaning), answerWordCores: [...cores], pool, mode, rng });
          expect(ds, w.headword).toHaveLength(3);
          for (const d of ds) {
            expect(d.core?.some((k) => cores.has(k)) ?? false, `${w.headword} × ${d.headword}`).toBe(false);
            expect(mine.some((m) => looksSynonymous(m.meaning, d.meaning)), `${w.headword} × ${d.headword}`).toBe(false);
          }
        }
      }
    }
  });
});
