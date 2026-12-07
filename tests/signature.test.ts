import { describe, expect, it } from 'vitest';
import { buildMesh, daysOf, seedOf, signatureParams, traitsOf } from '../src/lib/signature';

const row = (id: string, answers: number, correct: number) => ({ user_id: id, answers, correct, review_answers: 40, review_correct: 30 });
const week = (n: number[], acc = 1) => n.map((a) => ({ answers: a, correct: Math.round(a * acc) }));

describe('signature object', () => {
  it('同じ人・同じ成績なら同じ形、人が違えば体つきが違う', () => {
    const d = week([10, 20, 0, 40, 5, 30, 60], 0.8);
    const a = buildMesh(signatureParams(row('user-a', 165, 132), d));
    const a2 = buildMesh(signatureParams(row('user-a', 165, 132), d));
    expect(Array.from(a.positions)).toEqual(Array.from(a2.positions));
    expect(seedOf('user-a')).not.toEqual(seedOf('user-b'));
    for (const v of seedOf('user-a')) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThan(1);
    // 100 人ぶんで、角数は 3〜6 の全種類、色あいと並び方は広くばらける
    const ts = Array.from({ length: 100 }, (_, i) => traitsOf(seedOf(`user-${i}-x`)));
    expect(new Set(ts.map((t) => t.sides)).size).toBe(4);
    expect(new Set(ts.map((t) => Math.floor(t.hue / 60))).size).toBe(6);
    expect(Math.min(...ts.map((t) => t.flat))).toBeLessThan(0.5);
    expect(Math.max(...ts.map((t) => t.flat))).toBeGreaterThan(2);
  });

  it('誤答が多いほどトゲが曲がる（先端が軸からずれる）', () => {
    const off = (acc: number) => {
      const p = signatureParams(row('u', 700, 700 * acc), week([100, 100, 100, 100, 100, 100, 100], acc));
      const straight = buildMesh({ ...p, rough: p.rough.map(() => 0) }).tips;
      return buildMesh(p).tips.reduce((s, t, i) => s + Math.hypot(t[0] - straight[i][0], t[1] - straight[i][1], t[2] - straight[i][2]), 0);
    };
    expect(off(1)).toBe(0);
    expect(off(0.5)).toBeGreaterThan(off(0.9) * 2);
  });

  it('解いた日は長いトゲ、解いていない日は切り株。値は有限で面と明るさの数が合う', () => {
    const p = signatureParams(row('u', 300, 300), week([0, 0, 0, 300, 0, 0, 0]));
    expect(p.lobes).toEqual([0, 0, 0, 1, 0, 0, 0]);
    const m = buildMesh(p);
    expect(m.tones.length).toBe(m.indices.length / 3);
    expect(Array.from(m.positions).every(Number.isFinite)).toBe(true);
    const len = m.tips.map((t) => Math.hypot(t[0], t[1], t[2]));
    expect(len[3]).toBeGreaterThan(Math.max(...len.filter((_, i) => i !== 3)) * 2);
    expect(Math.max(...len)).toBeLessThan(1.25);
  });

  it('days 列を今日までの 7 日に並べる（無い日は 0、壊れた値は無視）', () => {
    const today = new Date('2026-12-07T03:00:00Z'); // 日本時間 12/7 正午
    const d = daysOf([['2026-12-07', 30, 20, 5, 4], ['2026-12-05', '12', '99'], 'x', ['2026-11-01', 9, 9]], today);
    expect(d).toHaveLength(7);
    expect(d[6]).toEqual({ answers: 30, correct: 20 });
    expect(d[4]).toEqual({ answers: 12, correct: 12 });
    expect(d[5]).toEqual({ answers: 0, correct: 0 });
    expect(daysOf(undefined, today).every((x) => x.answers === 0)).toBe(true);
    // 日別が無いときは合計を均して形を作る
    expect(signatureParams(row('u', 70, 35), daysOf(undefined, today)).lobes).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });
});
