/**
 * 互いの誤答にしない単語の組（意味が近く、4 択に並ぶと正解が 2 つあるように見える）。
 * 概念ラベルや訳語の字面では機械的に見つけられない組を、利用者の報告から足していく。
 */
export const CONFUSABLE_PAIRS: [string, string][] = [
  ['exact', 'identical'],
  ['as it is', 'in the wild'],
  ['on the grounds that', 'by virtue of'],
  ['dim', 'bleak'],
  ['dim', 'dark'],
  ['minute', 'thorough'],
  ['minute', 'meticulous'],
  ['minute', 'close'],
  ['confirm', 'demonstrate'],
  ['sound', 'fine'],
  ['extensive', 'broad'],
  ['bust', 'crash'],
  ['bent on', 'be fascinated by'],
  ['bent on', 'devote to'],
  ['measure', 'policy'],
  ['appear', 'seem'],
  ['appear', 'sound'],
  ['seem', 'sound'],
  ['primary', 'vital'],
  ['primary', 'crucial'],
  ['primary', 'essential'],
  ['primary', 'main'],
  ['primary', 'chief'],
  ['primary', 'principal'],
  ['primary', 'major'],
  ['primary', 'fundamental'],
];

const map = new Map<string, Set<string>>();
for (const [a, b] of CONFUSABLE_PAIRS) {
  if (!map.has(a)) map.set(a, new Set());
  if (!map.has(b)) map.set(b, new Set());
  map.get(a)!.add(b);
  map.get(b)!.add(a);
}

/** その見出し語の誤答にしてはいけない見出し語 */
export function confusableWith(headword: string): Set<string> | undefined {
  return map.get(headword);
}
