/**
 * 学習の「炎」の強さ（純粋関数）。
 * - 直近 HEAT_WINDOW 問の正答率が目標正答率以上のあいだだけ点く（目標 90% なら、20 問中のまちがいは 2 問まで）。
 * - 正解で 1 段階強まり、まちがいで 1 段階弱まる（0 には戻さない。弱火でねばる）。
 * - 正答率が目標を下回ったら消える。
 * - 解答が少なすぎるうち（HEAT_MIN 問未満）は点けない（1 問正解 = 100% で点くのを避ける）。
 */
export const HEAT_WINDOW = 20;
export const HEAT_MIN = 5;
export const HEAT_MAX = 3;

export interface Heat {
  /** 直近の正誤（古い順、最大 HEAT_WINDOW 件） */
  recent: boolean[];
  /** 炎の強さ 0〜3（0 = 消えている） */
  level: number;
  /** 連続正解数 */
  streak: number;
}

export const NO_HEAT: Heat = { recent: [], level: 0, streak: 0 };

export function nextHeat(h: Heat, correct: boolean, target: number): Heat {
  const recent = [...h.recent, correct].slice(-HEAT_WINDOW);
  const streak = correct ? h.streak + 1 : 0;
  // まだ HEAT_WINDOW 問に満たないうちは、足りない分を正解として数える
  // （序盤の 1 問のまちがいで「正答率 87%」となって即消えるのを避け、弱まるだけにする）
  const accuracy = 1 - recent.filter((a) => !a).length / HEAT_WINDOW;
  if (recent.length < HEAT_MIN || accuracy < target) return { recent, level: 0, streak };
  const level = correct ? Math.min(HEAT_MAX, h.level + 1) : Math.max(1, h.level - 1);
  return { recent, level, streak };
}
