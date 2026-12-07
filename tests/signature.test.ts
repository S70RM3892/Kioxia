import { describe, expect, it } from 'vitest';
import { buildMesh, daysOf, radiusAt, seedOf, signatureParams } from '../src/lib/signature';

const row = (id: string, answers: number, correct: number) => ({ user_id: id, answers, correct, review_answers: 40, review_correct: 30 });
const week = (n: number[], acc = 1) => n.map((a) => ({ answers: a, correct: Math.round(a * acc) }));

describe('signature object', () => {
  it('同じ人・同じ成績なら同じ形、人が違えば違う形', () => {
    const d = week([10, 20, 0, 40, 5, 30, 60], 0.8);
    const a = buildMesh(signatureParams(row('user-a', 165, 132), d));
    const a2 = buildMesh(signatureParams(row('user-a', 165, 132), d));
    const b = buildMesh(signatureParams(row('user-b', 165, 132), d));
    expect(Array.from(a.positions)).toEqual(Array.from(a2.positions));
    let diff = 0;
    for (let i = 0; i < a.positions.length; i++) diff += Math.abs(a.positions[i] - b.positions[i]);
    expect(diff).toBeGreaterThan(5);
    expect(seedOf('user-a')).not.toEqual(seedOf('user-b'));
    for (const v of seedOf('user-a')) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThan(1);
  });

  it('間違いが多いほど表面が荒れる（半径のばらつきが大きい）', () => {
    const spread = (acc: number) => {
      const p = signatureParams(row('u', 700, 700 * acc), week([100, 100, 100, 100, 100, 100, 100], acc));
      // 近い方向どうしの半径の差（細かい凹凸）
      let s = 0;
      for (let i = 0; i < 400; i++) {
        const t = i * 0.37, u = i * 0.11;
        const x = Math.sin(u) * Math.cos(t), y = Math.cos(u), z = Math.sin(u) * Math.sin(t);
        const e = 0.03;
        const x2 = Math.sin(u + e) * Math.cos(t + e), y2 = Math.cos(u + e), z2 = Math.sin(u + e) * Math.sin(t + e);
        s += Math.abs(radiusAt(p, x, y, z) - radiusAt(p, x2, y2, z2));
      }
      return s;
    };
    expect(spread(0.5)).toBeGreaterThan(spread(1) * 2);
  });

  it('解いた日は突起、解いていない日はへこむ。面の数と値は有限', () => {
    const p = signatureParams(row('u', 300, 300), week([0, 0, 0, 300, 0, 0, 0]));
    expect(p.lobes).toEqual([0, 0, 0, 1, 0, 0, 0]);
    const m = buildMesh(p, 12, 16);
    expect(m.indices.length).toBe(12 * 16 * 6);
    expect(Array.from(m.positions).every(Number.isFinite)).toBe(true);
    const rs: number[] = [];
    for (let i = 0; i < m.positions.length; i += 3) rs.push(Math.hypot(m.positions[i], m.positions[i + 1], m.positions[i + 2]));
    expect(Math.max(...rs)).toBeGreaterThan(Math.min(...rs) * 1.8);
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
