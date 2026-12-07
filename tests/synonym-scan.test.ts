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

import { selectContextDistractors, whollyConfusable } from '../src/lib/distractors';

describe('文脈で選ぶ問題を間違い探しにしない', () => {
  it('品詞だけ違う同じ内容の語義は誤答にしない（逮捕 / ～を逮捕する、集中 / 集中すること）', () => {
    expect(whollyConfusable('逮捕', '～を逮捕する')).toBe(true);
    expect(whollyConfusable('集中、集中力', '集中すること')).toBe(true);
    expect(whollyConfusable('集中、集中力', '濃度、集中すること')).toBe(false);
    expect(whollyConfusable('取り組む', '住所')).toBe(false);
    for (const w of words) {
      if (w.senses.length < 2) continue;
      const mine = pool.filter((c) => c.wordId === w.headword);
      for (const answer of mine) {
        const ds = selectContextDistractors({ answer, siblings: mine, answerWordMeanings: mine.map((c) => c.meaning), pool, rng: () => 0.42 });
        expect(ds, w.headword).toHaveLength(3);
        for (const d of ds) expect(whollyConfusable(answer.meaning, d.meaning), `${w.headword}: ${answer.meaning} × ${d.meaning}`).toBe(false);
      }
    }
  });
});

import cores from '../src/data/cores.json';

describe('近い語義の表', () => {
  it('品詞だけ違う同じ内容の語義は近い組に入り、はっきり別の語義は入らない', () => {
    const c = cores as unknown as Record<string, { near?: number[] }>;
    // critic（批評家 / 批判する人）は訳を取り違えると誤訳になるので、近い組にしない
    expect(c.critic.near).toBeUndefined();
    expect(c.address.near).toBeUndefined();
    for (const e of Object.values(c)) {
      if (!e.near) continue;
      // 組は 2 つ以上の語義からなる
      const count = new Map<number, number>();
      for (const g of e.near) if (g) count.set(g, (count.get(g) ?? 0) + 1);
      for (const n of count.values()) expect(n).toBeGreaterThanOrEqual(2);
    }
  });
});

import { confusableWith } from '../src/data/confusable';
import { preferNonKatakana } from '../src/lib/question';

describe('利用者の報告から足した直し', () => {
  it('意味が近いと報告された組は互いの誤答にしない（exact に identical を出さない）', () => {
    const answer = pool.find((c) => c.headword === 'exact')!;
    for (let seed = 1; seed <= 200; seed++) {
      let s = seed;
      const rng = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
      const ds = selectDistractors({ answer, answerWordMeanings: [answer.meaning], avoidHeadwords: confusableWith('exact'), pool, mode: 'en2ja', rng, nearWindow: 400 });
      expect(ds.map((d) => d.headword)).not.toContain('identical');
    }
    expect(confusableWith('identical')?.has('exact')).toBe(true);
  });

  it('カタカナだけの訳語は、ほかの訳語があれば見せない', () => {
    expect(preferNonKatakana(['戸棚', 'キャビネット'])).toEqual(['戸棚']);
    expect(preferNonKatakana(['アイロン'])).toEqual(['アイロン']);
    expect(preferNonKatakana(['頂点', '最高点', 'ピーク'])).toEqual(['頂点', '最高点']);
  });

  it('報告のあった語は近い語義の組に入っている', () => {
    const c = cores as unknown as Record<string, { near?: number[] }>;
    for (const h of ['disturbance', 'cheat', 'emotional', 'discomfort', 'dirt']) expect(c[h].near, h).toEqual([1, 1]);
  });
});
