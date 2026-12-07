import { describe, expect, it } from 'vitest';
import { buildNotes, NOTE_MAX_LENGTH, parseNotesFile, type DataError } from '../src/data/parse';
import { noteIn } from '../src/lib/notes';

const words = [{ headword: 'far-fetched' }, { headword: 'Hindsight' }, { headword: 'account for' }];

describe('notes file parsing', () => {
  it('reads "headword | note" lines, skipping comments and blank lines', () => {
    const errors: DataError[] = [];
    const out = parseNotesFile(
      'notes/a.txt',
      ['# comment', '', 'far-fetched | 語形: far + fetch + -ed', '  account   for  |  for の後ろに割合 | 区切りも本文  '].join('\n'),
      errors,
    );
    expect(errors).toEqual([]);
    expect(out).toEqual([
      { headword: 'far-fetched', note: '語形: far + fetch + -ed', file: 'notes/a.txt', line: 3 },
      { headword: 'account for', note: 'for の後ろに割合 | 区切りも本文', file: 'notes/a.txt', line: 4 },
    ]);
  });

  it('reports malformed lines as errors', () => {
    const errors: DataError[] = [];
    const long = 'あ'.repeat(NOTE_MAX_LENGTH + 1);
    const ok = 'い'.repeat(NOTE_MAX_LENGTH);
    const out = parseNotesFile('n.txt', ['no separator here', ' | note without headword', 'hindsight |   ', `hindsight | ${long}`, `hindsight | ${ok}`].join('\n'), errors);
    expect(errors.map((e) => e.line)).toEqual([1, 2, 3, 4]);
    expect(errors[3].message).toMatch(/長い/);
    expect(out).toHaveLength(1);
    expect(out[0].note).toBe(ok);
  });
});

describe('notes table', () => {
  it('matches headwords case-insensitively and keys by lowercase headword', () => {
    const errors: DataError[] = [];
    const parsed = parseNotesFile('n.txt', 'HINDSIGHT | 後から見る\nfar-fetched | 無理に持ってきた', errors);
    const warnings: DataError[] = [];
    expect(buildNotes(parsed, words, warnings)).toEqual({ hindsight: '後から見る', 'far-fetched': '無理に持ってきた' });
    expect(warnings).toEqual([]);
  });

  it('warns (without failing) on unknown headwords and later duplicates, keeping the first', () => {
    const errors: DataError[] = [];
    const parsed = [
      ...parseNotesFile('a.txt', 'hindsight | 一つ目\nnot-a-word | ない語', errors),
      ...parseNotesFile('b.txt', 'Hindsight | 二つ目', errors),
    ];
    const warnings: DataError[] = [];
    const table = buildNotes(parsed, words, warnings);
    expect(errors).toEqual([]);
    expect(table).toEqual({ hindsight: '一つ目' });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({ file: 'a.txt', line: 2 });
    expect(warnings[0].message).toMatch(/単語データにない/);
    expect(warnings[1]).toMatchObject({ file: 'b.txt', line: 1 });
    expect(warnings[1].message).toMatch(/a\.txt:1/);
  });

  it('looks notes up by headword regardless of case', () => {
    const table = { hindsight: '後から見る' };
    expect(noteIn(table, 'Hindsight')).toBe('後から見る');
    expect(noteIn(table, 'foresight')).toBeUndefined();
    expect(noteIn(null, 'hindsight')).toBeUndefined();
  });
});
