// 組み込み単語データを検証して src/data/builtin.json を生成する。
// 検証に失敗したら終了コード 1（npm run build の前に実行される）。
// 使い方: node scripts/build-data.ts [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_DATA_VERSION as DATA_VERSION } from '../src/data/version.ts';
import { listDataFiles } from './data-files.ts';
import { parseDataFile, toSeedWords, validateWords, type DataError, type ParsedWord } from '../src/data/parse.ts';


const root = new URL('..', import.meta.url).pathname;
const dir = join(root, 'src/data/words');
const errors: DataError[] = [];
const words: ParsedWord[] = [];
for (const f of listDataFiles(dir)) {
  words.push(...parseDataFile(f, readFileSync(join(dir, f), 'utf8'), errors));
}
errors.push(...validateWords(words));
if (errors.length) {
  for (const e of errors) console.error(`${e.file}:${e.line}: ${e.message}`);
  console.error(`\n${errors.length} 件のエラー`);
  process.exit(1);
}
const out = JSON.stringify({ version: DATA_VERSION, words: toSeedWords(words) }, null, 0) + '\n';
const target = join(root, 'src/data/builtin.json');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== out) {
    console.error('builtin.json が単語データと一致しません。node scripts/build-data.ts を実行してください');
    process.exit(1);
  }
} else {
  writeFileSync(target, out);
}
const senses = words.reduce((n, w) => n + w.senses.length, 0);
const poly = words.filter((w) => w.senses.length > 1).length;
const basic = words.reduce((n, w) => n + w.senses.filter((s) => s.basic).length, 0);
const allBasic = words.filter((w) => w.senses.every((s) => s.basic)).length;
const byLevel = new Map<string, number>();
for (const w of words) byLevel.set(w.level, (byLevel.get(w.level) ?? 0) + 1);
const levels = [...byLevel].sort().map(([l, n]) => `${l} ${n}`).join('・');
console.log(`単語 ${words.length}・語義 ${senses}・多義語 ${poly}`);
console.log(`基本語義（出題しない）${basic}・全語義が基本で出題しない単語 ${allBasic}・出題する単語 ${words.length - allBasic}`);
console.log(`レベル: ${levels}`);
