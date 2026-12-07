import { describe, expect, it } from 'vitest';
import type { Sense, Word } from '../src/db/types';
import {
  buildPlaylist,
  countWords,
  DEFAULT_LISTEN_OPTIONS,
  explanationFor,
  normalizeOptions,
  resumeIndex,
  selectWords,
  shuffled,
  speakableEn,
  speakableJa,
  stepsFor,
  wordStart,
  type ListenContext,
} from '../src/lib/listen';

function word(id: string, headword: string, rank: number, level: Word['level'], tags: string[] = []): Word {
  return { id, headword, rank, level, tags, pos: 'verb', source: 'builtin', createdAt: 0, updatedAt: 0, deleted: 0 };
}
function sense(id: string, wordId: string, order: number, meaning: string, extra: Partial<Sense> = {}): Sense {
  return { id, wordId, order, meaning, exampleEn: `The {{${id}}} example.`, exampleJa: `${meaning}の例`, updatedAt: 0, deleted: 0, ...extra };
}

const words = [
  word('w1', 'postpone', 300, 'B1', ['京大']),
  word('w2', 'address', 100, 'B1', ['予想']),
  word('w3', 'scrutiny', 900, 'C1', ['京大', '予想']),
  word('w4', 'still', 50, 'A1'),
  word('w5', 'mitigate', 700, 'B2'),
];
const senses = new Map<string, Sense[]>([
  ['w1', [sense('s1', 'w1', 0, '～を遅らせる、延期する')]],
  ['w2', [sense('s2b', 'w2', 1, '〈問題など〉に取り組む'), sense('s2a', 'w2', 0, '住所')]],
  ['w3', [sense('s3', 'w3', 0, '精査')]],
  ['w4', [sense('s4a', 'w4', 0, 'まだ', { basic: 1 }), sense('s4b', 'w4', 1, 'それでも')]],
  ['w5', [sense('s5', 'w5', 0, '～を和らげる')]],
]);
const ctx = (over: Partial<ListenContext> = {}): ListenContext => ({
  learnedWordIds: new Set(['w2']),
  todaySenseIds: new Set(),
  weakSenseIds: new Set(),
  starredWordIds: new Set(),
  ...over,
});

describe('listen sets', () => {
  it('selects by stage levels and tags, ordered by rank', () => {
    expect(selectWords('kyotsu', words, ctx()).map((w) => w.id)).toEqual(['w4', 'w2', 'w1']);
    expect(selectWords('niji', words, ctx()).map((w) => w.id)).toEqual(['w5']);
    expect(selectWords('sainankan', words, ctx()).map((w) => w.id)).toEqual(['w3']);
    expect(selectWords('kyodai', words, ctx()).map((w) => w.id)).toEqual(['w1', 'w3']);
    expect(selectWords('yosou', words, ctx()).map((w) => w.id)).toEqual(['w2', 'w3']);
  });

  it('applies the learned / not-yet scope to level and tag sets', () => {
    expect(selectWords('kyotsu', words, ctx(), 'learned').map((w) => w.id)).toEqual(['w2']);
    expect(selectWords('kyotsu', words, ctx(), 'unlearned').map((w) => w.id)).toEqual(['w4', 'w1']);
  });

  it('builds the today / weak sets from sense ids and starred from word ids', () => {
    const c = ctx({ todaySenseIds: new Set(['s2b', 's5']), weakSenseIds: new Set(['s3']), starredWordIds: new Set(['w1']) });
    expect(buildPlaylist('today', words, senses, c).map((i) => i.senseId)).toEqual(['s2b', 's5']);
    expect(buildPlaylist('weak', words, senses, c).map((i) => i.senseId)).toEqual(['s3']);
    expect(buildPlaylist('starred', words, senses, c).map((i) => i.senseId)).toEqual(['s1']);
  });

  it('lists senses in word order, skipping basic senses when the word has others', () => {
    const items = buildPlaylist('kyotsu', words, senses, ctx());
    expect(items.map((i) => i.senseId)).toEqual(['s4b', 's2a', 's2b', 's1']);
    expect(items.map((i) => i.lastOfWord)).toEqual([true, false, true, true]);
    expect(items[2]).toMatchObject({ senseNo: 2, senseCount: 2, headword: 'address' });
    expect(countWords(items)).toBe(3);
  });

  it('shuffles words deterministically from a seed, keeping each word’s senses together', () => {
    const a = buildPlaylist('kyotsu', words, senses, ctx(), { order: 'shuffle', seed: 42 });
    const b = buildPlaylist('kyotsu', words, senses, ctx(), { order: 'shuffle', seed: 42 });
    expect(a.map((i) => i.senseId)).toEqual(b.map((i) => i.senseId));
    const idx = a.findIndex((i) => i.senseId === 's2a');
    expect(a[idx + 1].senseId).toBe('s2b');
    expect(shuffled([1, 2, 3, 4, 5, 6, 7, 8], 7).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('listen steps', () => {
  it('reads headword → meaning → headword → example by default, with cleaned text and languages', () => {
    const [item] = buildPlaylist('kyodai', words, senses, ctx());
    const steps = stepsFor(item, DEFAULT_LISTEN_OPTIONS.steps);
    expect(steps).toEqual([
      { kind: 'head', text: 'postpone', lang: 'en-US' },
      { kind: 'meaning', text: 'を遅らせる、延期する', lang: 'ja-JP' },
      { kind: 'head2', text: 'postpone', lang: 'en-US' },
      { kind: 'example', text: 'The s1 example.', lang: 'en-US' },
    ]);
  });

  it('adds the translation and explanation when switched on, explanation only after the last sense', () => {
    const items = buildPlaylist('yosou', words, senses, ctx(), {}, (w) => (w.id === 'w2' ? '核のイメージは、向ける' : undefined));
    const on = { ...DEFAULT_LISTEN_OPTIONS.steps, exampleJa: true, note: true, head2: false };
    expect(stepsFor(items[0], on).map((s) => s.kind)).toEqual(['head', 'meaning', 'example', 'exampleJa']);
    expect(stepsFor(items[1], on).map((s) => s.kind)).toEqual(['head', 'meaning', 'example', 'exampleJa', 'note']);
    // 説明の無い語は飛ばす
    expect(stepsFor(items[2], on).map((s) => s.kind)).not.toContain('note');
  });

  it('prefers the note over the core image for the explanation', () => {
    expect(explanationFor('語形: fore + sight', { core: '前を見る' })).toBe('語形: fore + sight');
    expect(explanationFor(undefined, { core: '前を見る' })).toBe('核のイメージは、前を見る');
    expect(explanationFor('  ', null)).toBeUndefined();
  });

  it('cleans Japanese for speech', () => {
    expect(speakableJa('～を遅らせる、延期する')).toBe('を遅らせる、延期する');
    expect(speakableJa('〈問題など〉に取り組む')).toBe('問題など に取り組む');
    expect(speakableJa('（複数形で）間柄、関係')).toBe('複数形で、間柄、関係');
    expect(speakableJa('反対、逆（の立場）')).toBe('反対、逆、の立場');
    expect(speakableJa('語形: far + fetch(取ってくる)+ -ed')).toBe('語形: far、fetch、取ってくる、-ed');
    expect(speakableJa('～')).toBe('');
  });

  it('removes example markers for English', () => {
    expect(speakableEn('She {{put off}} the  meeting.')).toBe('She put off the meeting.');
  });
});

describe('listen options and position', () => {
  it('normalizes stored options', () => {
    expect(normalizeOptions(null)).toEqual(DEFAULT_LISTEN_OPTIONS);
    const o = normalizeOptions({ steps: { note: true, head: 'x' }, pause: 'long', rate: 1.2, scope: 'nope', order: 'shuffle' });
    expect(o.steps.note).toBe(true);
    expect(o.steps.head).toBe(true);
    expect(o).toMatchObject({ pause: 'long', rate: 1.2, scope: 'all', order: 'shuffle' });
    expect(normalizeOptions({ rate: 3 }).rate).toBe(1);
  });

  it('resumes from the saved sense, falling back to the saved index', () => {
    const items = [{ senseId: 'a' }, { senseId: 'b' }, { senseId: 'c' }];
    expect(resumeIndex(items, { senseId: 'c', index: 0 })).toBe(2);
    expect(resumeIndex(items, { senseId: 'gone', index: 1 })).toBe(1);
    expect(resumeIndex(items, { index: 9 })).toBe(0);
    expect(resumeIndex(items, null)).toBe(0);
  });

  it('jumps between word starts', () => {
    const items = [{ wordId: 'x' }, { wordId: 'y' }, { wordId: 'y' }, { wordId: 'z' }];
    expect(wordStart(items, 0, 1)).toBe(1);
    expect(wordStart(items, 1, 1)).toBe(3);
    expect(wordStart(items, 3, 1)).toBe(4);
    expect(wordStart(items, 2, -1)).toBe(1);
    expect(wordStart(items, 1, -1)).toBe(0);
    expect(wordStart(items, 3, -1)).toBe(1);
    expect(wordStart(items, 0, -1)).toBe(0);
  });
});
