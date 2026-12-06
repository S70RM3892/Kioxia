// 単語データのファイル一覧。src/data/words/.wip に書いた接頭辞のファイルは
// 執筆中なので読み込まない（1 行に 1 つ。例: "1" で 10〜19 の全ファイルを除外）。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
