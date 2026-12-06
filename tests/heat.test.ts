import { describe, expect, it } from 'vitest';
import { HEAT_MIN, NO_HEAT, nextHeat, type Heat } from '../src/lib/heat';

const run = (answers: boolean[], target = 0.9, from: Heat = NO_HEAT) => answers.reduce((h, a) => nextHeat(h, a, target), from);

describe('炎の強さ', () => {
  it('解答が少ないうちは点かない', () => {
    expect(run(Array(HEAT_MIN - 1).fill(true)).level).toBe(0);
    expect(run(Array(HEAT_MIN).fill(true)).level).toBe(1);
  });
  it('正解で 1 段階ずつ強まり、3 で止まる', () => {
    expect(run(Array(HEAT_MIN + 1).fill(true)).level).toBe(2);
    expect(run(Array(30).fill(true)).level).toBe(3);
  });
  it('まちがえても正答率が目標以上なら 1 段階弱まるだけで消えない', () => {
    const h = run([...Array(20).fill(true), false]);
    expect(h.level).toBe(2);
    expect(h.streak).toBe(0);
    // 直近 20 問で 2 問まちがい = 90%。まだ点いている（弱火）
    expect(run([...Array(20).fill(true), false, false]).level).toBe(1);
  });
  it('正答率が目標を下回ると消える', () => {
    expect(run([...Array(20).fill(true), false, false, false]).level).toBe(0);
  });
  it('序盤のまちがいでも消えずに弱まる', () => {
    expect(run([true, true, true, true, true, true, true, false]).level).toBe(2);
  });
  it('目標が低ければ粘る', () => {
    expect(run([...Array(20).fill(true), false, false, false], 0.8).level).toBe(1);
  });
  it('消えたあと、正答率が戻れば弱火から点き直す', () => {
    const out = run([...Array(20).fill(true), false, false, false]);
    expect(run(Array(20).fill(true), 0.9, out).level).toBe(3);
    let h = out;
    let first = 0;
    for (let i = 1; i <= 20 && !first; i++) {
      h = nextHeat(h, true, 0.9);
      if (h.level > 0) first = h.level;
    }
    expect(first).toBe(1);
  });
});
