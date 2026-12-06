/**
 * 長文読解の記録と、わからなかった語の収録語さがし。
 * 記録（readingRuns）は端末ローカルのみで、クラウド同期の対象外（SYNC_TABLES に含めない）。
 */
import { getDb } from './db';
import type { ReadingRun, Word } from './types';
import { newId } from '../lib/ids';
import { lemmaCandidates, normalizeToken } from '../lib/reading';

export async function saveReadingRun(run: Omit<ReadingRun, 'id'>): Promise<ReadingRun> {
  const r: ReadingRun = { ...run, id: newId() };
  await getDb().readingRuns.add(r);
  return r;
}

export interface PassageRecord {
  /** 流し読みを読み終えたことがある */
  read: boolean;
  /** 前回（最新）の流し読みの速さ */
  lastWpm?: number;
  lastQuiz?: { correct: number; total: number };
  /** 前回（最新）の分解の点数 */
  lastParse?: number;
  /** 何かしら手を付けたことがある（夜の注意の判定に使う） */
  started: boolean;
  lastAt?: number;
}

/** 本ごとの記録のまとめ */
export async function readingRecords(): Promise<Map<string, PassageRecord>> {
  const runs = await getDb().readingRuns.orderBy('finishedAt').toArray();
  const out = new Map<string, PassageRecord>();
  for (const r of runs) {
    const cur = out.get(r.passageId) ?? { read: false, started: false };
    cur.started = true;
    cur.lastAt = r.finishedAt;
    if (r.kind === 'flow') {
      cur.read = true;
      cur.lastWpm = r.wpm;
      if (r.quizTotal) cur.lastQuiz = { correct: r.quizCorrect ?? 0, total: r.quizTotal };
    } else if (r.parseScore !== undefined) {
      cur.lastParse = r.parseScore;
    }
    out.set(r.passageId, cur);
  }
  return out;
}

export interface UnknownWord {
  /** 本文のままの形 */
  surface: string;
  /** 収録語（見出し語が見つかったとき） */
  word?: Word;
}

/**
 * わからなかった語を収録語に当てる。見出し語の索引（headword）を原形の候補で引く。
 * 同じ見出しになる語は 1 つにまとめる。
 */
export async function matchUnknownWords(surfaces: string[]): Promise<UnknownWord[]> {
  const db = getDb();
  const cands = new Map<string, string[]>();
  for (const s of surfaces) cands.set(s, lemmaCandidates(s));
  const all = [...new Set([...cands.values()].flat())];
  const words = all.length ? await db.words.where('headword').anyOf(all).toArray() : [];
  const byHead = new Map<string, Word>();
  for (const w of words) if (!w.deleted && !byHead.has(w.headword)) byHead.set(w.headword, w);
  const out: UnknownWord[] = [];
  const seen = new Set<string>();
  for (const s of surfaces) {
    const hit = (cands.get(s) ?? []).map((c) => byHead.get(c)).find(Boolean);
    const key = hit ? `w:${hit.id}` : `s:${normalizeToken(s)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ surface: s, word: hit });
  }
  return out;
}
