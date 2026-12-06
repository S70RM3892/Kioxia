/**
 * 訳語・ラベルの出し分け。
 *
 * 1 つの単語と 1 つの訳語が「文字の形」で結びついてしまわないよう、同じ語義でも見せる訳語を毎回少し変える。
 * - 「～を維持する、保つ」のような意味は「、」で区切った訳語の並び。1 回に 1 つだけ見せる。
 *   先頭の〈 〉（目的語の型）や ～ と助詞、先頭・末尾の（ ）注記は、どの訳語を見せるときも付けたままにする。
 * - どれを見せるかは「そのカードを何回出したか」（FSRS の reps。同期される）で決める。
 *   reps は解答ごとに 1 ずつ増えるので、順番に回り、同じものが続けて出ることはなく、どの端末でも同じになる。
 */

/** 括弧の外にある「、」で区切る */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if ('（(〈「'.includes(ch)) depth++;
    else if ('）)〉」'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === '、' || ch === '，')) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

const LEAD_PAREN = /^([（(][^）)]*[）)])\s*/;
const TRAIL_PAREN = /\s*([（(][^）)]*[）)])$/;
/** 先頭の目的語の型: 〈…〉 や ～ に続く助詞（「〈問題など〉に」「～を」など） */
const LEAD_PATTERN = /^((?:〈[^〉]*〉|[～〜~])+(?:から|より|まで|[をにがでとへの])?)/;

/**
 * 意味を訳語の候補に分ける。1 つしかなければ元の意味だけを返す。
 * 例: 「〈問題など〉に取り組む、対処する」→ ["〈問題など〉に取り組む", "〈問題など〉に対処する"]
 */
export function splitGlosses(meaning: string): string[] {
  let body = meaning.trim();
  let lead = '';
  let trail = '';
  const lp = body.match(LEAD_PAREN);
  if (lp) {
    lead = lp[1];
    body = body.slice(lp[0].length);
  }
  const parts0 = splitTopLevel(body);
  if (parts0.length <= 1) return [meaning.trim()];
  // 末尾の（ ）注記は最後の訳語だけでなく全体にかかるものとして扱う
  const last = parts0[parts0.length - 1];
  const tp = last.match(TRAIL_PAREN);
  const parts = [...parts0];
  if (tp && last.length > tp[0].length) {
    trail = tp[1];
    parts[parts.length - 1] = last.slice(0, last.length - tp[0].length);
  }
  const pat = parts[0].match(LEAD_PATTERN)?.[1] ?? '';
  const glosses = parts.map((p, i) => {
    let g = p;
    if (i > 0 && pat && !LEAD_PATTERN.test(g)) g = pat + g;
    return `${lead}${g}${trail}`;
  });
  return [...new Set(glosses)];
}

/** 文字列から決定的な小さな数（端末によらず同じ） */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 何回目の表示かから、見せる候補を選ぶ（n 回目 → n mod 件数）。
 * 連続する n では必ず別の候補になり、件数回で全部を一巡する。
 */
export function rotate<T>(variants: readonly T[], n: number): T {
  if (variants.length === 0) throw new Error('no variants');
  const k = variants.length;
  return variants[((n % k) + k) % k];
}

/**
 * 誤答に使う他の語義の候補を選ぶ。出題中のカードの表示回数に、その語義ごとのずれを足して回す。
 * 同じカードで同じ誤答が続けて出ても、前回とは別の候補になる。
 */
export function rotateFor<T>(variants: readonly T[], shownCount: number, salt: string): T {
  return rotate(variants, shownCount + (hashString(salt) % 97));
}
