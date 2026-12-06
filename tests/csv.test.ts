import { describe, expect, it } from 'vitest';
import { parseCsvRows, parseWordCsv } from '../src/lib/csv';
import { autoMark, splitExample } from '../src/lib/example';

describe('parseCsvRows', () => {
  it('handles quotes, escaped quotes, commas and newlines inside quotes, CRLF and BOM', () => {
    const text = '﻿a,"b, c","say ""hi"""\r\n"multi\nline",x,\r\n\r\n';
    expect(parseCsvRows(text)).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['multi\nline', 'x', ''],
    ]);
  });
  it('handles a last line without newline', () => {
    expect(parseCsvRows('a,b\nc,d')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });
});

describe('parseWordCsv', () => {
  const csv = [
    'headword,pos,meaning,usage,example_en,example_ja',
    'address,v,〈問題〉に取り組む,,"We must address the issue now.",今すぐその問題に取り組まねばならない。',
    'address,v,演説する,,The president addressed the nation.,大統領は国民に向けて演説した。',
    'Address,n,住所,,,',
    'deprive,動詞,奪う,deprive A of B,"War {{deprived}} them of their homes.",戦争は彼らから家を奪った。',
    'bear,v,耐える,,She could not stand it; she bore it.,',
    'make sense,熟語,筋が通る,,"That story makes sense to me.",',
    ',v,空,,,',
    'foo,xyz,意味,,,',
    'bar,n,,,,',
  ].join('\n');
  const { words, errors } = parseWordCsv(csv);

  it('skips the header and groups rows with the same headword (case-insensitive) into senses', () => {
    expect(words.map((w) => w.headword)).toEqual(['address', 'deprive', 'bear', 'make sense']);
    const address = words[0];
    expect(address.senses.map((s) => s.meaning)).toEqual(['〈問題〉に取り組む', '演説する', '住所']);
    expect(address.pos).toBe('verb');
    expect(address.senses[2].pos).toBe('noun');
  });

  it('maps POS aliases including Japanese', () => {
    expect(words[1].pos).toBe('verb');
    expect(words[3].pos).toBe('phrase');
  });

  it('keeps usage and examples, auto-marking the target word (inflections, phrases)', () => {
    expect(words[0].senses[0].exampleEn).toBe('We must {{address}} the issue now.');
    expect(words[0].senses[1].exampleEn).toBe('The president {{addressed}} the nation.');
    expect(words[1].senses[0].usage).toBe('deprive A of B');
    expect(words[1].senses[0].exampleEn).toBe('War {{deprived}} them of their homes.'); // 既存マークは保持
    expect(words[3].senses[0].exampleEn).toBe('That story {{makes sense}} to me.');
  });

  it('flags examples where the target could not be found (irregular forms)', () => {
    expect(words[2].senses[0].unmarked).toBe(true);
    expect(words[0].senses[0].unmarked).toBe(false);
  });

  it('reports errors with line numbers', () => {
    expect(errors.map((e) => e.line)).toEqual([8, 9, 10]);
  });

  it('works without a header row', () => {
    const r = parseWordCsv('yield,v,生む,,,\nyield,n,収穫高,,,');
    expect(r.words).toHaveLength(1);
    expect(r.words[0].senses).toHaveLength(2);
  });
});

describe('example marking', () => {
  it('splits a marked span (which may be multiple words)', () => {
    expect(splitExample('The police are {{looking into}} it.')).toEqual({
      before: 'The police are ',
      target: 'looking into',
      after: ' it.',
    });
    expect(splitExample('no mark')).toBeNull();
  });
  it('autoMark handles -ies forms and does not match inside other words', () => {
    expect(autoMark('She studies hard.', 'study')).toBe('She {{studies}} hard.');
    expect(autoMark('The readdress failed.', 'address')).toBe('The readdress failed.');
  });
});
