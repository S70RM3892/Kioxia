/**
 * Phase 3 の機能のデータ操作: スター、仕分け、セッションの種類（10 問だけ・スター・苦手・単語）、
 * 中断したセッションの再開、テストモード、夜の区切り。
 */
import { getDb } from './db';
import type { Card, Settings, Star, TestKind, TestRun } from './types';
import { buildTodayQueue, DEFAULT_USER_RANK, loadStudyData, type StudyData } from './repo';
import { dayStart, isNewCardUnlocked, spreadByWord } from '../lib/session';
import { newId } from '../lib/ids';

// ---------------- スター ----------------

export async function liveStarIds(): Promise<Set<string>> {
  const stars = await getDb().stars.where('deleted').equals(0).toArray();
  return new Set(stars.map((s) => s.id));
}

export async function isStarred(wordId: string): Promise<boolean> {
  const s = await getDb().stars.get(wordId);
  return !!s && !s.deleted;
}

/** スターを付け外しする。付いた状態を返す */
export async function toggleStar(wordId: string, now = Date.now()): Promise<boolean> {
  const db = getDb();
  const cur = await db.stars.get(wordId);
  const on = !cur || cur.deleted === 1;
  const star: Star = { id: wordId, createdAt: cur?.createdAt ?? now, updatedAt: now, deleted: on ? 0 : 1 };
  await db.stars.put(star);
  return on;
}

// ---------------- 夜の区切り ----------------

/** 夜の区切りを過ぎているか（区切り〜翌朝 4 時の区切りまで） */
export function isPastNightCutoff(settings: Pick<Settings, 'nightCutoff'>, now = Date.now()): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(settings.nightCutoff ?? '');
  if (!m) return false;
  const d = new Date(now);
  const mins = d.getHours() * 60 + d.getMinutes();
  const cut = Number(m[1]) * 60 + Number(m[2]);
  const dayStartMin = 4 * 60; // 1 日の区切り（午前 4 時）
  if (cut >= dayStartMin) return mins >= cut || mins < dayStartMin;
  return mins >= cut && mins < dayStartMin;
}

// ---------------- セッションの種類 ----------------

export type SessionKind = 'normal' | 'quick' | 'starred' | 'weak' | 'word';

export const QUICK_SIZE = 10;
export const CUSTOM_LIMIT = 20;

export interface SessionPlan {
  kind: SessionKind;
  wordId?: string;
  /** 中断したセッションを再開するとき */
  resume?: SavedSession;
}

export interface QueueOptions {
  allowListen: boolean;
  now?: number;
}

function cardInfo(data: StudyData) {
  return (c: Card) => {
    const siblings = data.sensesByWord.get(c.wordId) ?? [];
    const idx = siblings.findIndex((s) => s.id === c.senseId);
    return {
      rank: data.words.get(c.wordId)?.rank ?? DEFAULT_USER_RANK,
      senseOrder: data.senses.get(c.senseId)?.order ?? 0,
      prevSenseId: idx > 0 ? siblings[idx - 1].id : null,
    };
  };
}

async function liveCardsOfWords(wordIds: Iterable<string>, data: StudyData): Promise<Card[]> {
  const ids = [...wordIds];
  if (!ids.length) return [];
  const cards = await getDb().cards.where('wordId').anyOf(ids).toArray();
  return cards.filter((c) => !c.deleted && data.senses.has(c.senseId));
}

/**
 * セッションのカードを決める。data.cards（今日の候補）にないカードも返すことがある（スター・苦手・単語）。
 */
export async function planQueue(plan: SessionPlan, data: StudyData, settings: Settings, opts: QueueOptions): Promise<Card[]> {
  const now = opts.now ?? Date.now();
  const night = isPastNightCutoff(settings, now);
  const eff: Settings = night ? { ...settings, dailyNewLimit: 0, dailyUnlockLimit: 0 } : settings;
  const listenOk = (c: Card) => opts.allowListen || c.mode !== 'listen';
  const today = () => buildTodayQueue(data, eff, now).filter(listenOk);

  if (plan.resume) {
    const cards = (await getDb().cards.bulkGet(plan.resume.queue)).filter(
      (c): c is Card => !!c && !c.deleted && data.senses.has(c.senseId),
    );
    return cards.filter(listenOk);
  }
  switch (plan.kind) {
    case 'normal':
      return today();
    case 'quick':
      return today().slice(0, QUICK_SIZE);
    case 'starred': {
      const stars = await liveStarIds();
      const fromToday = today().filter((c) => stars.has(c.wordId));
      const taken = new Set(fromToday.map((c) => c.id));
      const info = cardInfo(data);
      const extra = (await liveCardsOfWords(stars, data))
        .filter((c) => !taken.has(c.id) && listenOk(c))
        .filter((c) => c.state !== 0 || isNewCardUnlocked(c, data.firstCorrect, info(c), now))
        .sort((a, b) => (a.state === 0 ? 1 : 0) - (b.state === 0 ? 1 : 0) || a.due - b.due);
      return spreadByWord([...fromToday, ...extra].slice(0, Math.max(CUSTOM_LIMIT, fromToday.length)));
    }
    case 'weak': {
      const weak = await weakestCards(CUSTOM_LIMIT, data);
      return spreadByWord(weak.filter(listenOk));
    }
    case 'word': {
      if (!plan.wordId) return [];
      const info = cardInfo(data);
      const order = { en2ja: 0, ja2en: 1, cloze: 2, listen: 3 } as const;
      return (await liveCardsOfWords([plan.wordId], data))
        .filter(listenOk)
        .filter((c) => c.state !== 0 || (c.mode === 'en2ja' && isNewCardUnlocked(c, data.firstCorrect, info(c), now)))
        .sort((a, b) => info(a).senseOrder - info(b).senseOrder || order[a.mode] - order[b.mode]);
    }
  }
}

/** 苦手なカード（忘れた回数が多い順） */
export async function weakestCards(limit: number, data?: StudyData): Promise<Card[]> {
  const d = data ?? (await loadStudyData());
  const cards = await getDb().cards.where('lapses').above(0).toArray();
  return cards
    .filter((c) => !c.deleted && d.senses.has(c.senseId))
    .sort((a, b) => b.lapses - a.lapses || a.due - b.due)
    .slice(0, limit);
}

// ---------------- 中断したセッション ----------------

export interface SavedSession {
  kind: SessionKind;
  wordId?: string;
  queue: string[];
  answered: number;
  wrong: number;
  savedAt: number;
}

const SAVED_KEY = 'session.current';

export async function saveSessionState(s: SavedSession): Promise<void> {
  await getDb().meta.put({ key: SAVED_KEY, value: s });
}

export async function clearSessionState(): Promise<void> {
  await getDb().meta.delete(SAVED_KEY);
}

/** 今日（4 時区切り）中断したセッションがあれば返す */
export async function getSavedSession(now = Date.now()): Promise<SavedSession | null> {
  const v = (await getDb().meta.get(SAVED_KEY))?.value as SavedSession | undefined;
  if (!v || !v.queue?.length || dayStart(v.savedAt) !== dayStart(now)) return null;
  return v;
}

// ---------------- 仕分け（スワイプ） ----------------

export interface TriageItem {
  card: Card;
  headword: string;
  pos: string;
  pronunciation?: string;
}

/**
 * 仕分けの候補: まだ学習していない単語の先頭の語義（新規 en2ja、仕分け前）。頻度順。
 * 新しい単語だけが対象（学習中の語は出さない）。
 */
export async function triageCandidates(limit = 30, data?: StudyData): Promise<TriageItem[]> {
  const d = data ?? (await loadStudyData());
  const studiedWords = new Set<string>();
  for (const sid of d.firstCorrect.keys()) {
    const s = d.senses.get(sid);
    if (s) studiedWords.add(s.wordId);
  }
  const out: TriageItem[] = [];
  const cands = d.cards
    .filter((c) => c.mode === 'en2ja' && c.state === 0 && !c.triage && !studiedWords.has(c.wordId))
    .filter((c) => (d.sensesByWord.get(c.wordId) ?? [])[0]?.id === c.senseId)
    .sort((a, b) => (d.words.get(a.wordId)?.rank ?? 0) - (d.words.get(b.wordId)?.rank ?? 0));
  for (const c of cands) {
    const w = d.words.get(c.wordId)!;
    out.push({ card: c, headword: w.headword, pos: w.pos, pronunciation: w.pronunciation });
    if (out.length >= limit) break;
  }
  return out;
}

export async function setTriage(cardId: string, triage: 'known' | 'unknown', now = Date.now()): Promise<void> {
  const db = getDb();
  const c = await db.cards.get(cardId);
  if (!c || c.state !== 0) return;
  await db.cards.put({ ...c, triage, updatedAt: now });
}

/** 確認待ち（「知ってる」と申告した）の数 */
export async function pendingVerificationCount(): Promise<number> {
  return getDb()
    .cards.where('triage')
    .equals('known')
    .filter((c) => !c.deleted && c.state === 0)
    .count();
}

// ---------------- テストモード ----------------

export const TEST_SIZE = 20;
/** 1 問の制限時間 */
export const TEST_SECONDS = 10;

/** テストの出題候補: これまでに学習したカード（新規以外）からランダムに */
export async function testPool(data: StudyData, allowListen: boolean, rng: () => number = Math.random): Promise<Card[]> {
  const db = getDb();
  const cards = (await db.cards.where('state').anyOf(1, 2, 3).toArray()).filter(
    (c) => !c.deleted && data.senses.has(c.senseId) && (allowListen || c.mode !== 'listen'),
  );
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return spreadByWord(cards);
}

export async function saveTestRun(run: Omit<TestRun, 'id' | 'updatedAt' | 'deleted'>): Promise<TestRun> {
  const r: TestRun = { ...run, id: newId(), updatedAt: run.finishedAt, deleted: 0 };
  await getDb().testRuns.add(r);
  return r;
}

export async function testHistory(kind: TestKind): Promise<TestRun[]> {
  const runs = await getDb().testRuns.where('kind').equals(kind).toArray();
  return runs.filter((r) => !r.deleted).sort((a, b) => b.finishedAt - a.finishedAt);
}

export function personalBest(runs: TestRun[]): TestRun | null {
  let best: TestRun | null = null;
  for (const r of runs) if (!best || r.score > best.score || (r.score === best.score && r.finishedAt < best.finishedAt)) best = r;
  return best;
}
