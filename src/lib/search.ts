/**
 * 単語の即時検索（純粋関数）。見出し語の前方一致を優先し、次に部分一致、日本語の意味の部分一致。
 */
import type { Sense, Word } from '../db/types';

export interface SearchHit {
  word: Word;
  meaning: string;
  score: number;
}

export function normalizeQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function searchWords(query: string, words: Word[], sensesByWord: Map<string, Sense[]>, limit = 20): SearchHit[] {
  const q = normalizeQuery(query);
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const w of words) {
    if (w.deleted) continue;
    const head = w.headword.toLowerCase();
    const senses = sensesByWord.get(w.id) ?? [];
    let score = -1;
    if (head === q) score = 100;
    else if (head.startsWith(q + ' ')) score = 85; // 熟語（account → account for）
    else if (head.startsWith(q)) score = 80 - Math.min(20, head.length - q.length);
    else if (head.split(/[\s-]/).some((t) => t.startsWith(q))) score = 50;
    else if (head.includes(q)) score = 40;
    else if (senses.some((s) => s.meaning.includes(query.trim()))) score = 30;
    if (score < 0) continue;
    hits.push({ word: w, meaning: senses.map((s) => s.meaning).join(' ／ '), score: score - w.rank / 100000 });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
