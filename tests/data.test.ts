import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDataFile, spanHasHeadword, toSeedWords, validateWords, type DataError, type ParsedWord } from '../src/data/parse';
import { BUILTIN_DATA_VERSION } from '../src/data/version';
import builtin from '../src/data/builtin.json';
import { listDataFiles } from '../scripts/data-files';

const dir = join(__dirname, '../src/data/words');

function loadAll() {
  const errors: DataError[] = [];
  const words: ParsedWord[] = [];
  for (const f of listDataFiles(dir)) {
    words.push(...parseDataFile(f, readFileSync(join(dir, f), 'utf8'), errors));
  }
  return { words, errors: [...errors, ...validateWords(words)] };
}

describe('built-in word data', () => {
  const { words, errors } = loadAll();
  it('passes validation', () => {
    expect(errors.map((e) => `${e.file}:${e.line} ${e.message}`)).toEqual([]);
  });
  it('builtin.json is in sync with the source files', () => {
    expect(builtin).toEqual({ version: BUILTIN_DATA_VERSION, words: toSeedWords(words) });
  });
});

describe('validator', () => {
  it('detects missing marks, wrong spans, overlapping senses and duplicate headwords', () => {
    const errors: DataError[] = [];
    const words = parseDataFile(
      't.txt',
      [
        '@ bear | verb | 100',
        '- | 耐える | | She could not {{bear}} it. | 彼女は耐えられなかった。',
        '- | ～に耐える、我慢する | | He {{bore}} the pain. | 彼は痛みに耐えた。',
        '- | 負う | | No mark here. | 訳',
        '- | 産む | | She {{gave}} birth. | 出産した。',
        '- |  | | A {{bear}}. | ',
        '@ Bear | noun | 1',
        '- | 熊 | | A {{bear}} appeared. | 熊が現れた。',
        '@ x | noun',
      ].join('\n'),
      errors,
    );
    const all = [...errors, ...validateWords(words)].map((e) => e.message).join('\n');
    expect(all).toContain('語義 1 と 2 の意味が重なる');
    expect(all).toContain('例文の {{ }} が 0 個');
    expect(all).toContain('{{gave}} に見出し語の形が含まれない');
    expect(all).toContain('意味が空');
    expect(all).toContain('訳が空');
    expect(all).toContain('見出しの重複');
    expect(all).toContain('頻度順位が不正');
  });
  it('matches inflections, irregular forms and phrases', () => {
    expect(spanHasHeadword('addressed', 'address')).toBe(true);
    expect(spanHasHeadword('studies', 'study')).toBe(true);
    expect(spanHasHeadword('planned', 'plan')).toBe(true);
    expect(spanHasHeadword('bore', 'bear')).toBe(true);
    expect(spanHasHeadword('took it for granted', 'take A for granted')).toBe(true);
    expect(spanHasHeadword('let alone', 'let alone')).toBe(true);
    expect(spanHasHeadword('alone', 'let alone')).toBe(false);
    expect(spanHasHeadword('very', 'very')).toBe(true);
    expect(spanHasHeadword('given', 'given')).toBe(true);
    expect(spanHasHeadword('walk', 'talk')).toBe(false);
  });
});

describe('levels and basic senses', () => {
  it('requires exactly one CEFR level tag and accepts only "basic" in the 6th column', () => {
    const errors: DataError[] = [];
    const words = parseDataFile(
      't.txt',
      [
        '@ still | adverb | 100 | 多義語,A2',
        '- | まだ | | It is {{still}} raining. | まだ雨が降っている。 | basic',
        '- | さらに | | It got {{still}} worse. | さらに悪くなった。',
        '@ odd | adjective | 100 | B2,C1',
        '- | 奇妙な | | An {{odd}} man. | 変な人。 | maybe',
        '@ none | noun | 100',
        '- | 無 | | {{None}} came. | 誰も来なかった。',
      ].join('\n'),
      errors,
    );
    const all = errors.map((e) => e.message).join('\n');
    expect(all).toContain('CEFR レベル（A1〜C2）がちょうど 1 つ必要 (2 個)');
    expect(all).toContain('CEFR レベル（A1〜C2）がちょうど 1 つ必要 (0 個)');
    expect(all).toContain('6 列目は basic のみ');
    expect(words[0].level).toBe('A2');
    expect(words[0].tags).toEqual(['多義語']);
    expect(toSeedWords(words)[0].senses.map((s) => !!s.basic)).toEqual([true, false]);
  });

  it('every built-in word has a level, and middle-school senses are marked basic', () => {
    const { words } = loadAll();
    expect(words.every((w) => !!w.level)).toBe(true);
    const sense = (h: string, i: number) => words.find((w) => w.headword === h)!.senses[i];
    expect(sense('still', 0).basic).toBe(true); // まだ
    expect(sense('still', 2).basic).toBeUndefined(); // さらに（比較級の強調）は出題する
    expect(sense('table', 0).basic).toBe(true);
    expect(sense('sound', 0).basic).toBe(true);
    expect(sense('right', 2).basic).toBe(true);
    expect(sense('hard', 1).basic).toBe(true);
  });
});
