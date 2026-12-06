/**
 * 長文読解の本文（このフォルダの *.txt）。読解画面を開いたときだけ読み込まれる（画面ごと遅延読み込み）。
 * builtin.json（単語データ）とは別のチャンクになる。
 */
import { parsePassageFile, type Passage, type PassageError } from '../passageParse';

const files = import.meta.glob('./*.txt', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

let cache: Passage[] | null = null;

export function loadPassages(): Passage[] {
  if (cache) return cache;
  const errors: PassageError[] = [];
  const out: Passage[] = [];
  for (const name of Object.keys(files).sort()) {
    const p = parsePassageFile(name, files[name], errors);
    if (p) out.push(p);
  }
  // 書式の誤りはテストで止める。画面では読めた本だけ出す
  if (errors.length) console.warn('長文データの誤り', errors);
  cache = out;
  return out;
}
