/**
 * CSV 取込。列: headword,pos,meaning,usage,example_en,example_ja
 * 同じ headword の複数行は 1 単語の複数語義になる。
 */
import { ALL_POS, type PartOfSpeech } from '../db/types';
import { autoMark } from './example';

/** RFC 4180 風の CSV パーサ（ダブルクォート、"" エスケープ、引用内改行、CRLF、BOM 対応） */
export function parseCsvRows(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && src[i + 1] === '\n') i++;
      i++;
    } else {
      field += ch;
      i++;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // 完全な空行は捨てる
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const POS_ALIASES: Record<string, PartOfSpeech> = {
  n: 'noun', noun: 'noun', 名: 'noun', 名詞: 'noun',
  v: 'verb', verb: 'verb', 動: 'verb', 動詞: 'verb',
  adj: 'adjective', a: 'adjective', adjective: 'adjective', 形: 'adjective', 形容詞: 'adjective',
  adv: 'adverb', adverb: 'adverb', 副: 'adverb', 副詞: 'adverb',
  prep: 'preposition', preposition: 'preposition', 前: 'preposition', 前置詞: 'preposition',
  conj: 'conjunction', conjunction: 'conjunction', 接: 'conjunction', 接続詞: 'conjunction',
  phrase: 'phrase', phr: 'phrase', 熟: 'phrase', 熟語: 'phrase',
};

export function parsePos(raw: string): PartOfSpeech | null {
  const k = raw.trim().toLowerCase().replace(/\.$/, '');
  if (k === '') return 'other';
  if (POS_ALIASES[k]) return POS_ALIASES[k];
  if ((ALL_POS as string[]).includes(k)) return k as PartOfSpeech;
  return null;
}

export interface CsvSense {
  pos: PartOfSpeech;
  meaning: string;
  usage?: string;
  exampleEn?: string;
  exampleJa?: string;
  /** 例文に対象語のマークを付けられなかった（cloze カードは作られない） */
  unmarked: boolean;
}

export interface CsvWord {
  headword: string;
  pos: PartOfSpeech;
  senses: CsvSense[];
}

export interface CsvError {
  line: number;
  message: string;
}

export interface CsvParseResult {
  words: CsvWord[];
  errors: CsvError[];
}

const HEADER = ['headword', 'pos', 'meaning', 'usage', 'example_en', 'example_ja'];

export function parseWordCsv(text: string): CsvParseResult {
  const rows = parseCsvRows(text);
  const errors: CsvError[] = [];
  const byKey = new Map<string, CsvWord>();
  const order: CsvWord[] = [];

  rows.forEach((r, idx) => {
    const line = idx + 1;
    const cells = r.map((c) => c.trim());
    if (idx === 0 && cells[0]?.toLowerCase() === HEADER[0]) return; // ヘッダ行
    const [headword = '', posRaw = '', meaning = '', usage = '', exEn = '', exJa = ''] = cells;
    if (!headword) {
      errors.push({ line, message: '見出し語が空です' });
      return;
    }
    if (!meaning) {
      errors.push({ line, message: `「${headword}」の意味が空です` });
      return;
    }
    const pos = parsePos(posRaw);
    if (!pos) {
      errors.push({ line, message: `品詞「${posRaw}」を解釈できません` });
      return;
    }
    const key = headword.toLowerCase();
    let word = byKey.get(key);
    if (!word) {
      word = { headword, pos, senses: [] };
      byKey.set(key, word);
      order.push(word);
    }
    if (word.senses.some((s) => s.meaning === meaning)) {
      errors.push({ line, message: `「${headword}」の意味「${meaning}」が重複しています（スキップ）` });
      return;
    }
    const exampleEn = exEn ? autoMark(exEn, headword) : undefined;
    word.senses.push({
      pos,
      meaning,
      usage: usage || undefined,
      exampleEn,
      exampleJa: exJa || undefined,
      unmarked: !!exampleEn && !/\{\{.+?\}\}/.test(exampleEn),
    });
  });

  return { words: order, errors };
}
