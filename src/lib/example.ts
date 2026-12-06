/**
 * 例文中の対象語マーク {{...}} の扱い。
 * 例: "The mayor {{addressed}} the crowd."
 */

const MARK_RE = /\{\{(.+?)\}\}/;

export interface ExampleParts {
  before: string;
  target: string;
  after: string;
}

/** マークを分解する。マークがなければ null */
export function splitExample(example: string): ExampleParts | null {
  const m = MARK_RE.exec(example);
  if (!m) return null;
  return {
    before: example.slice(0, m.index),
    target: m[1],
    after: example.slice(m.index + m[0].length),
  };
}

export function hasMark(example: string | undefined): boolean {
  return !!example && MARK_RE.test(example);
}

/** マークを取り除いた素の文 */
export function plainExample(example: string): string {
  return example.replace(/\{\{(.+?)\}\}/g, '$1');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * マークがない例文に対して、見出し語（の活用形）を探して {{ }} で囲む。
 * 見つからなければ元の文を返す（その語義の cloze カードは作られない）。
 * 不規則変化（bear→bore 等）や分離した熟語（take A into account）は自動では拾えないので、
 * 手で {{ }} を付けてもらう。cloze の空所は常にこの明示されたマーク範囲。
 */
export function autoMark(example: string, headword: string): string {
  if (!example || hasMark(example)) return example;
  const hw = headword.trim();
  if (!hw) return example;
  // 見出しは 1 語とは限らない（"account for" など）。各語の間は空白 1 つ以上を許し、
  // 先頭語だけ活用形（末尾の e / y を落とした語幹 + 0〜4 文字）を許す。
  const tokens = hw.split(/\s+/);
  const first = tokens[0];
  let stem = first;
  if (/^[a-z]+$/i.test(stem) && stem.length > 3 && /[ey]$/i.test(stem)) stem = stem.slice(0, -1);
  const head = /^[a-z]+$/i.test(first) ? `${escapeRe(stem)}[a-z]{0,4}` : escapeRe(first);
  const tail = tokens.slice(1).map((t) => `\\s+${escapeRe(t)}`).join('');
  const re = new RegExp(`\\b${head}${tail}\\b`, 'i');
  const m = re.exec(example);
  if (!m) return example;
  return example.slice(0, m.index) + `{{${m[0]}}}` + example.slice(m.index + m[0].length);
}

/** 語義の全例文（最初が元の例文、続いて追加の例文）。対象語の印 {{ }} がない例文は除く */
export function senseExamples(sense: { exampleEn?: string; exampleJa?: string; moreExamples?: { en: string; ja: string }[] }): {
  en: string;
  ja: string;
}[] {
  const out: { en: string; ja: string }[] = [];
  if (sense.exampleEn && hasMark(sense.exampleEn)) out.push({ en: sense.exampleEn, ja: sense.exampleJa ?? '' });
  for (const x of sense.moreExamples ?? []) if (hasMark(x.en)) out.push(x);
  return out;
}
