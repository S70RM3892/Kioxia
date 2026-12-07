// 組み込み単語データを検証して src/data/builtin.json を生成する。
// 検証に失敗したら終了コード 1（npm run build の前に実行される）。
// 使い方: node scripts/build-data.ts [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_DATA_VERSION as DATA_VERSION } from '../src/data/version.ts';
import { loadAllData, loadCores } from './data-files.ts';
import { toSeedWords } from '../src/data/parse.ts';


const root = new URL('..', import.meta.url).pathname;
const { words, errors: wordErrors, extrasFiles, exampleFiles } = loadAllData(join(root, 'src/data'));
const coreData = loadCores(join(root, 'src/data'), words);
const errors = [...wordErrors, ...coreData.errors];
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
// 核のイメージは別ファイル（端末のデータベースには入れず、画面が必要なときに読む）
const coresOut = JSON.stringify(coreData.cores, null, 0) + '\n';
const coresTarget = join(root, 'src/data/cores.json');
if (process.argv.includes('--check')) {
  if (readFileSync(coresTarget, 'utf8') !== coresOut) {
    console.error('cores.json が核のデータと一致しません。node scripts/build-data.ts を実行してください');
    process.exit(1);
  }
} else {
  writeFileSync(coresTarget, coresOut);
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
const withCore = words.reduce((n, w) => n + w.senses.filter((s) => s.core).length, 0);
const withEmoji = words.reduce((n, w) => n + w.senses.filter((s) => s.emoji).length, 0);
const withMisuse = words.reduce((n, w) => n + w.senses.filter((s) => s.misuse).length, 0);
const moreEx = words.reduce((n, w) => n + w.senses.reduce((m, s) => m + (s.moreExamples?.length ?? 0), 0), 0);
console.log(`追加の例文: ${exampleFiles} ファイル・${moreEx} 文`);
console.log(`補助データ: ${extrasFiles} ファイル・核のある語義 ${withCore}・誤用例文 ${withMisuse}・絵文字 ${withEmoji}`);
console.log(`核のイメージ: ${coreData.files} ファイル・${Object.keys(coreData.cores).length} 語`);
