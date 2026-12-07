// 単語データのファイル一覧。src/data/words/.wip に書いた接頭辞のファイルは
// 執筆中なので読み込まない（1 行に 1 つ。例: "1" で 10〜19 の全ファイルを除外）。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  attachExamples,
  attachExtras,
  parseDataFile,
  parseExamplesFile,
  parseExtrasFile,
  parseCoresFile,
  parseNearFile,
  parseNotesFile,
  buildCores,
  buildNotes,
  type CoreEntry,
  validateWords,
  type DataError,
  type ParsedWord,
} from '../src/data/parse.ts';

export function listDataFiles(dir: string): string[] {
  const wipFile = join(dir, '.wip');
  const wip = existsSync(wipFile)
    ? readFileSync(wipFile, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
    : [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.txt') && !wip.some((p) => f.startsWith(p)))
    .sort();
}

/**
 * 単語データ一式を読み込んで検証する（src/data/words と、同名の extras・examples）。
 * extras / examples の .wip に書いた接頭辞のファイルは執筆中として読まない。
 */
export function loadAllData(dataDir: string): { words: ParsedWord[]; errors: DataError[]; extrasFiles: number; exampleFiles: number } {
  const dir = join(dataDir, 'words');
  const extrasDir = join(dataDir, 'extras');
  const examplesDir = join(dataDir, 'examples');
  const extrasFiles = new Set(existsSync(extrasDir) ? listDataFiles(extrasDir) : []);
  const exampleFiles = new Set(existsSync(examplesDir) ? listDataFiles(examplesDir) : []);
  const errors: DataError[] = [];
  const words: ParsedWord[] = [];
  for (const f of listDataFiles(dir)) {
    const ws = parseDataFile(f, readFileSync(join(dir, f), 'utf8'), errors);
    if (extrasFiles.has(f))
      attachExtras(`extras/${f}`, ws, parseExtrasFile(`extras/${f}`, readFileSync(join(extrasDir, f), 'utf8'), errors), errors);
    if (exampleFiles.has(f))
      attachExamples(`examples/${f}`, ws, parseExamplesFile(`examples/${f}`, readFileSync(join(examplesDir, f), 'utf8'), errors), errors);
    words.push(...ws);
  }
  for (const f of extrasFiles) if (!existsSync(join(dir, f))) errors.push({ file: `extras/${f}`, line: 0, message: '対応する単語ファイルがない' });
  for (const f of exampleFiles) if (!existsSync(join(dir, f))) errors.push({ file: `examples/${f}`, line: 0, message: '対応する単語ファイルがない' });
  errors.push(...validateWords(words));
  return { words, errors, extrasFiles: extrasFiles.size, exampleFiles: exampleFiles.size };
}

/** 核のイメージ（src/data/cores）を読み込んで単語と突き合わせる */
export function loadCores(dataDir: string, words: ParsedWord[]): { cores: Record<string, CoreEntry>; errors: DataError[]; files: number } {
  const dir = join(dataDir, 'cores');
  const errors: DataError[] = [];
  if (!existsSync(dir)) return { cores: {}, errors, files: 0 };
  const files = listDataFiles(dir);
  const parsed = files.flatMap((f) => parseCoresFile(`cores/${f}`, readFileSync(join(dir, f), 'utf8'), errors));
  // 近い語義の組（src/data/near）。核の表に載せて一緒に配る
  const nearDir = join(dataDir, 'near');
  const near = existsSync(nearDir) ? listDataFiles(nearDir).flatMap((f) => parseNearFile(`near/${f}`, readFileSync(join(nearDir, f), 'utf8'), errors)) : [];
  return { cores: buildCores(parsed, words, errors, near), errors, files: files.length };
}

/**
 * 説明（src/data/notes）を読み込んで単語と突き合わせる。
 * 書式の誤りは errors（ビルドを止める）、知らない見出し・重複は warnings（その行を飛ばすだけ）。
 */
export function loadNotes(dataDir: string, words: ParsedWord[]): { notes: Record<string, string>; errors: DataError[]; warnings: DataError[]; files: number } {
  const dir = join(dataDir, 'notes');
  const errors: DataError[] = [];
  const warnings: DataError[] = [];
  if (!existsSync(dir)) return { notes: {}, errors, warnings, files: 0 };
  const files = listDataFiles(dir);
  const parsed = files.flatMap((f) => parseNotesFile(`notes/${f}`, readFileSync(join(dir, f), 'utf8'), errors));
  return { notes: buildNotes(parsed, words, warnings), errors, warnings, files: files.length };
}
