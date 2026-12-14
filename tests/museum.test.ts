import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import builtin from '../src/data/builtin.json';
import {
  buildMuseum,
  formatBreakdown,
  linkedExhibit,
  parseMuseumFile,
  searchExhibits,
  type Museum,
  type MuseumError,
} from '../src/data/museumParse';

const DIR = join(__dirname, '../src/data/museum');

function loadAll(): { museum: Museum; errors: MuseumError[] } {
  const files: Record<string, string> = {};
  for (const f of readdirSync(DIR).filter((f) => f.endsWith('.txt'))) files[`./${f}`] = readFileSync(join(DIR, f), 'utf8');
  const errors: MuseumError[] = [];
  return { museum: buildMuseum(files, errors), errors };
}

/** 例語の、指定した部分のリンク先 */
function linkOf(m: Museum, word: string, part: string): string | undefined {
  for (const { exhibit, example } of m.byWord.get(word) ?? []) {
    const i = example.parts.findIndex((p) => p.text === part);
    if (i >= 0) return linkedExhibit(m, exhibit, example, i)?.id;
  }
  throw new Error(`${word} の ${part} が展示にない`);
}

describe('語源博物館のデータ', () => {
  const { museum, errors } = loadAll();

  it('書式の誤りがない', () => {
    expect(errors).toEqual([]);
  });

  it('接頭辞・語根・接尾辞の 3 部屋に、例語つきの展示がそろっている', () => {
    expect(museum.rooms.map((r) => r.id)).toEqual(['prefix', 'root', 'suffix']);
    for (const r of museum.rooms) expect(r.galleries.length).toBeGreaterThanOrEqual(4);
    expect(museum.exhibits.length).toBeGreaterThanOrEqual(200);
    for (const e of museum.exhibits) {
      expect(e.examples.length, e.id).toBeGreaterThan(0);
      expect(e.origin, e.id).not.toBe('');
    }
    const ids = museum.exhibits.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('例語の大半は単語道場の収録語', () => {
    const heads = new Set((builtin as { words: { headword: string }[] }).words.map((w) => w.headword.toLowerCase()));
    const words = [...museum.byWord.keys()];
    const inData = words.filter((w) => heads.has(w));
    expect(inData.length / words.length).toBeGreaterThan(0.85);
  });

  it('例語の部分から、同じ形の別の展示へつなぐ', () => {
    expect(linkOf(museum, 'predict', 'dict')).toBe('root:dict');
    expect(linkOf(museum, 'transport', 'port')).toBe('root:port');
  });

  it('語頭の接尾辞・語末の接頭辞、別語源の印（~）はつながない', () => {
    // civil の il は否定の il- ではない
    expect(linkOf(museum, 'civil', 'il')).toBeUndefined();
    // absent の sent は「感じる」の sent ではない
    expect(linkOf(museum, 'absent', 'sent')).toBeUndefined();
    // diminish の ish は「〜っぽい」の -ish ではない
    expect(linkOf(museum, 'diminish', 'ish')).toBeUndefined();
  });

  it('形・例語・意味でさがせる', () => {
    expect(searchExhibits(museum, 'spect')[0].id).toBe('root:spect-spic');
    expect(searchExhibits(museum, 'inspect')[0].id).toBe('root:spect-spic');
    expect(searchExhibits(museum, '見る').map((e) => e.id)).toContain('root:vis-vise-vid');
    expect(searchExhibits(museum, '  ')).toEqual([]);
  });

  it('分解を 1 行にする（単語の項目に添える形）', () => {
    expect(formatBreakdown(museum.byWord.get('predict')![0].example)).toBe('pre（前もって） ＋ dict（言う）');
  });
});

describe('展示ファイルの検証', () => {
  const head = '# 部屋: prefix | 接頭辞の部屋 | 説明\n## 否定\n';

  it('部分をつなげて例語にならないものは誤り', () => {
    const errors: MuseumError[] = [];
    parseMuseumFile('x.txt', `${head}@ un | 〜でない | 古英語\n- unhappy | un=でない + hapy=幸せ | 不幸な\n`, errors);
    expect(errors.filter((e) => e.line === 4).length).toBe(1);
  });

  it('展示の形を含まない例語は誤り', () => {
    const errors: MuseumError[] = [];
    parseMuseumFile('x.txt', `${head}@ un | 〜でない | 古英語\n- disagree | dis=反対 + agree=同意する | 反対する\n`, errors);
    expect(errors.filter((e) => e.line === 4).length).toBe(1);
  });

  it('例語のない展示は誤り', () => {
    const errors: MuseumError[] = [];
    parseMuseumFile('x.txt', `${head}@ un | 〜でない | 古英語\n`, errors);
    expect(errors.length).toBe(1);
  });
});
