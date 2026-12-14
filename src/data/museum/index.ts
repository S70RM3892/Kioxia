/**
 * 語源博物館の展示（このフォルダの *.txt）。博物館を開いたとき・単語の項目を開いたときだけ読み込まれる。
 */
import { buildMuseum, type Museum, type MuseumError } from '../museumParse';

const files = import.meta.glob('./*.txt', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

let cache: Museum | null = null;

export function loadMuseum(): Museum {
  if (cache) return cache;
  const errors: MuseumError[] = [];
  cache = buildMuseum(files, errors);
  // 書式の誤りはテストで止める。画面では読めた展示だけ出す
  if (errors.length) console.warn('語源博物館のデータの誤り', errors);
  return cache;
}
