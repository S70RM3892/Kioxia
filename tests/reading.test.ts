import 'fake-indexeddb/auto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chunkBoundaries,
  countWords,
  parsePassageFile,
  passageSentences,
  passageWordCount,
  roleParts,
  ROLE_NAMES,
  tokenize,
  type Passage,
  type PassageError,
} from '../src/data/passageParse';
import { AppDB, getDb, setDb } from '../src/db/db';
import { matchUnknownWords, readingRecords, saveReadingRun } from '../src/db/reading';
import { chunkDurationMs, lemmaCandidates, normalizeToken, scoreSegmentation, wordsPerMinute } from '../src/lib/reading';

const DIR = join(__dirname, '../src/data/passages');

function loadAll(): { passages: Passage[]; errors: PassageError[] } {
  const errors: PassageError[] = [];
  const passages: Passage[] = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.txt')).sort()) {
    const p = parsePassageFile(f, readFileSync(join(DIR, f), 'utf8'), errors);
    if (p) passages.push(p);
  }
  return { passages, errors };
}

describe('長文データの整合性', () => {
  const { passages, errors } = loadAll();

  it('書式の誤りがない', () => {
    expect(errors.map((e) => `${e.file}:${e.line} ${e.message}`)).toEqual([]);
  });

  it('12 本、難度ごとに 4 本、id は重複しない', () => {
    expect(passages).toHaveLength(12);
    for (const lv of [1, 2, 3] as const) expect(passages.filter((p) => p.level === lv)).toHaveLength(4);
    expect(new Set(passages.map((p) => p.id)).size).toBe(passages.length);
  });

  it('語数は 180〜320 語', () => {
    for (const p of passages) {
      const n = passageWordCount(p);
      expect(n, `${p.id} ${p.title}`).toBeGreaterThanOrEqual(180);
      expect(n, `${p.id} ${p.title}`).toBeLessThanOrEqual(320);
    }
  });

  it('各文: かたまりを連結すると原文に一致し、訳と役割が埋まっている', () => {
    for (const p of passages) {
      expect(p.paragraphs.length, p.id).toBeGreaterThanOrEqual(2);
      for (const s of passageSentences(p)) {
        expect(s.chunks.map((c) => c.en).join(' '), p.id).toBe(s.en);
        expect(s.chunks.flatMap((c) => tokenize(c.en))).toEqual(tokenize(s.en));
        expect(s.ja.trim(), s.en).not.toBe('');
        for (const c of s.chunks) {
          expect(c.ja.trim(), c.en).not.toBe('');
          expect(roleParts(c.role).length, c.en).toBeGreaterThan(0);
          for (const r of roleParts(c.role)) expect(ROLE_NAMES[r], `${c.role} ${c.en}`).toBeDefined();
        }
        // 切れ目は語の間にある
        const b = chunkBoundaries(s);
        const n = tokenize(s.en).length;
        expect(b.every((i) => i >= 1 && i < n)).toBe(true);
      }
    }
  });

  it('確認問題は 3 問、合う・合わないの両方を含み、解説がある', () => {
    for (const p of passages) {
      expect(p.quiz, p.id).toHaveLength(3);
      expect(new Set(p.quiz.map((q) => q.answer)).size, p.id).toBe(2);
      for (const q of p.quiz) {
        expect(q.statement).not.toBe('');
        expect(q.explanation).not.toBe('');
      }
    }
  });

  it('最難関は一文が長い（平均語数が共テより多い）', () => {
    const avg = (lv: number) => {
      const ss = passages.filter((p) => p.level === lv).flatMap(passageSentences);
      return ss.reduce((n, s) => n + countWords(s.en), 0) / ss.length;
    };
    expect(avg(3)).toBeGreaterThan(avg(2));
    expect(avg(2)).toBeGreaterThan(avg(1));
  });
});

describe('書式のパーサ', () => {
  const ok = `id: x
title: t
field: f
level: 2
> A b c.
S | A | エー
VO | b c. | ビー
= 訳
--
> D.
S | D. | ディー
= 訳
? T | 合う | 解説
`;
  it('段落・文・問題を読む', () => {
    const errors: PassageError[] = [];
    const p = parsePassageFile('x.txt', ok, errors)!;
    expect(errors).toEqual([]);
    expect(p.paragraphs).toHaveLength(2);
    expect(chunkBoundaries(p.paragraphs[0].sentences[0])).toEqual([1]);
    expect(p.quiz[0]).toEqual({ answer: true, statement: '合う', explanation: '解説' });
  });
  it('連結の不一致・役割の誤り・訳の欠落を報告する', () => {
    const errors: PassageError[] = [];
    parsePassageFile('x.txt', ok.replace('VO | b c. |', 'XO | b d. |').replace('= 訳\n--', '--'), errors);
    const msg = errors.map((e) => e.message).join('\n');
    expect(msg).toMatch(/原文と一致しない/);
    expect(msg).toMatch(/役割が不正/);
    expect(msg).toMatch(/訳（= の行）がない/);
  });
});

describe('分解の採点', () => {
  it('模範どおりなら 100 点', () => {
    const r = scoreSegmentation([3, 7], [3, 7], 10);
    expect(r).toMatchObject({ score: 100, precision: 1, recall: 1, hits: 2, extras: 0, misses: 0 });
    expect(r.gaps[3]).toBe('hit');
    expect(r.gaps[5]).toBe('none');
  });
  it('細かく切りすぎても大きくは減らない。足りないほうが重い', () => {
    const model = [2, 5, 9, 12, 15];
    expect(scoreSegmentation([...model, 7], model, 20).score).toBe(95);
    expect(scoreSegmentation([2, 5, 9, 12], model, 20).score).toBe(80);
    const extra = scoreSegmentation([...model, 7], model, 20);
    expect(extra.gaps[7]).toBe('extra');
    expect(extra.precision).toBeCloseTo(5 / 6);
    const miss = scoreSegmentation([2, 5, 9, 12], model, 20);
    expect(miss.gaps[15]).toBe('missed');
    expect(miss.recall).toBeCloseTo(0.8);
  });
  it('全部の隙間で切ると低い。何も切らなければ 0 点', () => {
    const model = [2, 5, 9, 12, 15];
    const all = Array.from({ length: 19 }, (_, i) => i + 1);
    expect(scoreSegmentation(all, model, 20).score).toBe(30);
    expect(scoreSegmentation([], model, 20).score).toBe(0);
  });
  it('模範に切れ目がない文、範囲外の切れ目', () => {
    expect(scoreSegmentation([], [], 4).score).toBe(100);
    expect(scoreSegmentation([2], [], 4).score).toBe(75);
    expect(scoreSegmentation([0, 4, 9], [2], 4)).toMatchObject({ score: 0, extras: 0, misses: 1 });
  });
});

describe('流し読みの計算', () => {
  it('表示時間は語数に比例し、短いかたまりにも最低時間がある', () => {
    expect(chunkDurationMs(4, 120)).toBe(2000);
    expect(chunkDurationMs(8, 120)).toBe(4000);
    expect(chunkDurationMs(1, 120)).toBe(750);
    expect(chunkDurationMs(4, 240)).toBe(1000);
  });
  it('語/分', () => {
    expect(wordsPerMinute(200, 120_000)).toBe(100);
    expect(wordsPerMinute(200, 0)).toBe(0);
  });
});

describe('わからなかった語の原形候補', () => {
  it('句読点を落とし、規則変化・不規則変化の候補を出す', () => {
    expect(normalizeToken('Forgetting,')).toBe('forgetting');
    expect(normalizeToken('researcher’s')).toBe('researcher');
    expect(lemmaCandidates('studies')).toContain('study');
    expect(lemmaCandidates('stopped')).toContain('stop');
    expect(lemmaCandidates('making')).toContain('make');
    expect(lemmaCandidates('argued')).toContain('argue');
    expect(lemmaCandidates('larger')).toContain('large');
    expect(lemmaCandidates('foreseen')).toContain('foresee');
    expect(lemmaCandidates('deliberately')).toContain('deliberate');
    expect(lemmaCandidates('Omissions')[0]).toBe('omissions');
    expect(lemmaCandidates('Omissions')).toContain('omission');
    expect(lemmaCandidates('—')).toEqual([]);
  });
});

describe('長文読解の記録と収録語の照合（端末内の DB）', () => {
  it('本ごとに最新の速さ・問題・分解の点数をまとめ、わからなかった語を見出し語に当てる', async () => {
    setDb(new AppDB('reading-test'));
    await saveReadingRun({ passageId: 'p01', kind: 'flow', startedAt: 1, finishedAt: 10, wpm: 100, quizCorrect: 2, quizTotal: 3 });
    await saveReadingRun({ passageId: 'p01', kind: 'flow', startedAt: 20, finishedAt: 30, wpm: 130, quizCorrect: 3, quizTotal: 3 });
    await saveReadingRun({ passageId: 'p02', kind: 'parse', startedAt: 1, finishedAt: 5, sentences: 4, parseScore: 72 });
    const rec = await readingRecords();
    expect(rec.get('p01')).toMatchObject({ read: true, started: true, lastWpm: 130, lastQuiz: { correct: 3, total: 3 } });
    expect(rec.get('p02')).toMatchObject({ read: false, started: true, lastParse: 72 });
    expect(rec.has('p03')).toBe(false);

    const w = (id: string, headword: string, deleted: 0 | 1 = 0) => ({
      id, headword, pos: 'verb' as const, rank: 1, tags: [], source: 'builtin' as const, createdAt: 0, updatedAt: 0, deleted,
    });
    await getDb().words.bulkPut([w('w1', 'omission'), w('w2', 'foresee'), w('w3', 'gone', 1)]);
    const m = await matchUnknownWords(['omissions,', 'foreseen.', 'Omission', 'zzzz']);
    expect(m.map((u) => [u.surface, u.word?.headword])).toEqual([
      ['omissions,', 'omission'],
      ['foreseen.', 'foresee'],
      ['zzzz', undefined],
    ]);
  });
});
