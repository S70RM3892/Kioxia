/**
 * Phase 3 の機能のデータ操作: スター、仕分け、セッションの種類（学習の流れ・スター・苦手・単語）、
 * テストモード、夜の区切り。
 */
import { getDb } from './db';
import type { Card, Settings, Stage, Star, TestKind, TestRun } from './types';
import { buildTodayQueue, cardInfoFor, loadStudyData, stageFilter, type StudyData } from './repo';
import { isNewCardUnlocked, spreadByWord } from '../lib/session';
import { newId } from '../lib/ids';

const DAY_MS = 24 * 3600 * 1000;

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

/**
 * normal: 終わりのない学習の流れ（足りなくなったら補充する）。
 * starred / weak / word: 決まった一覧（補充しない）。
 */
export type SessionKind = 'normal' | 'starred' | 'weak' | 'word';

export const CUSTOM_LIMIT = 20;

export interface SessionPlan {
  kind: SessionKind;
  wordId?: string;
}

/** 補充しながら続ける種類か */
export function isStreamPlan(plan: SessionPlan): boolean {
  return plan.kind === 'normal';
}

export interface QueueOptions {
  allowListen: boolean;
  now?: number;
  /** すでにキューにあるカード（学習の流れの補充で重複させない） */
  queued?: Card[];
}

const cardInfo = cardInfoFor;

async function liveCardsOfWords(wordIds: Iterable<string>, data: StudyData): Promise<Card[]> {
  const ids = [...wordIds];
  if (!ids.length) return [];
  const cards = await getDb().cards.where('wordId').anyOf(ids).toArray();
  return cards.filter((c) => !c.deleted && data.senses.has(c.senseId));
}

/**
 * セッションのカードを決める。normal は学習の流れの次のまとまり（呼び出し側が空になるたびに補充する）。
 * data.cards（今日の候補）にないカードも返すことがある（スター・苦手・単語）。
 */
export async function planQueue(plan: SessionPlan, data: StudyData, settings: Settings, opts: QueueOptions): Promise<Card[]> {
  const now = opts.now ?? Date.now();
  // 夜の区切り後は復習だけ（新しい語は明日に）
  const reviewsOnly = isPastNightCutoff(settings, now);
  const listenOk = (c: Card) => opts.allowListen || c.mode !== 'listen';
  const today = () => buildTodayQueue(data, settings, now, { allowListen: opts.allowListen, reviewsOnly, queued: opts.queued });

  switch (plan.kind) {
    case 'normal':
      return today();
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
      const weak = await weakestCards(CUSTOM_LIMIT, data, now);
      return spreadByWord(weak.map(({ misses: _m, ...c }) => c as Card).filter(listenOk));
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
/**
 * 苦手なカード: 直近 30 日の不正解の回数（＋FSRS の lapses）が多い順。
 * lapses は「復習段階で忘れた」回数なので、覚えはじめで何度も間違えた語も拾えるよう解答記録も数える。
 * 最後の解答で正解しているかに関係なく、間違えた回数で並べる（同数なら期日の近い順）。
 */
export async function weakestCards(limit: number, data?: StudyData, now = Date.now()): Promise<(Card & { misses: number })[]> {
  const d = data ?? (await loadStudyData(now));
  const db = getDb();
  const wrong = new Map<string, number>();
  const logs = await db.reviewLogs.where('reviewedAt').aboveOrEqual(now - 30 * DAY_MS).toArray();
  for (const l of logs) if (!l.correct && !l.deleted) wrong.set(l.cardId, (wrong.get(l.cardId) ?? 0) + 1);
  const ids = new Set(wrong.keys());
  const lapsed = await db.cards.where('lapses').above(0).toArray();
  for (const c of lapsed) ids.add(c.id);
  const cards = (await db.cards.bulkGet([...ids])).filter((c): c is Card => !!c && !c.deleted && d.senses.has(c.senseId));
  const score = (c: Card) => (wrong.get(c.id) ?? 0) + c.lapses;
  return cards
    .sort((a, b) => score(b) - score(a) || a.due - b.due)
    .slice(0, limit)
    .map((c) => ({ ...c, misses: score(c) }));
}

// ---------------- 仕分け（スワイプ） ----------------

export interface TriageItem {
  card: Card;
  headword: string;
  pos: string;
  level?: string;
  pronunciation?: string;
}

/**
 * 仕分けの候補: まだ学習していない単語の先頭の語義（新規 en2ja、仕分け前）。頻度順。
 * 新しい単語だけが対象（学習中の語は出さない）。
 */
export async function triageCandidates(limit = 30, stage?: Stage, data?: StudyData): Promise<TriageItem[]> {
  const d = data ?? (await loadStudyData());
  const inStage = stageFilter(d, stage);
  const studiedWords = new Set<string>();
  for (const sid of d.firstCorrect.keys()) {
    const s = d.senses.get(sid);
    if (s) studiedWords.add(s.wordId);
  }
  const out: TriageItem[] = [];
  const info = cardInfoFor(d);
  const cands = d.cards
    .filter((c) => c.mode === 'en2ja' && c.state === 0 && !c.triage && !studiedWords.has(c.wordId))
    .filter((c) => !inStage || inStage(c))
    .filter((c) => (d.sensesByWord.get(c.wordId) ?? []).find((s) => !s.basic)?.id === c.senseId)
    .sort((a, b) => {
      const ia = info(a);
      const ib = info(b);
      // 学習の流れと同じく頻度順（レベル順にしない: B1 を全部仕分けるまで B2 が出なくなる）
      // 推測語は必修の語の後
      return Number(!!ia.guess) - Number(!!ib.guess) || ia.rank - ib.rank || a.wordId.localeCompare(b.wordId);
    });
  for (const c of cands) {
    const w = d.words.get(c.wordId)!;
    out.push({ card: c, headword: w.headword, pos: w.pos, level: w.level, pronunciation: w.pronunciation });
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
  // 同じ語義の別形式は同じ記憶なので、1 回のテストでは 1 語義 1 問（形式は混ぜた順で先に来たもの）
  const seen = new Set<string>();
  return spreadByWord(cards.filter((c) => !seen.has(c.senseId) && !!seen.add(c.senseId)));
}

/**
 * テストで間違えた・時間切れになったカードを、ふだんの学習で今日確かめ直すように期日を前倒しする。
 * テスト（10 秒制限・ヒントなし）の結果そのものは記憶の記録にしない: 遅かっただけで「忘れた」扱いになり、
 * 何十日も育てた間隔が数日に戻ってしまうため。前倒しした先の、時間制限のない解答で判定する。
 */
export async function flagForRecheck(cardId: string, now = Date.now()): Promise<void> {
  const db = getDb();
  const c = await db.cards.get(cardId);
  if (!c || c.deleted || c.state !== 2 || c.due <= now) return;
  await db.cards.put({ ...c, due: now, updatedAt: now });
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
