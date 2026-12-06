/**
 * データ操作。すべての書き込みは updatedAt を更新し、削除は墓石（deleted=true）で行う。
 */
import { getDb, SYNC_TABLES, type SyncTable } from './db';
import {
  ALL_MODES,
  DEFAULT_SETTINGS,
  SETTINGS_ID,
  type Card,
  type CardMode,
  type PartOfSpeech,
  type RatingValue,
  type ReviewLog,
  type Sense,
  type Settings,
  type Word,
} from './types';
import { newId, builtinSenseId, builtinWordId, cardId } from '../lib/ids';
import { hasMark } from '../lib/example';
import { applyReview, newCard, outcomeToRating, type RatingOverride } from '../lib/scheduler';
import { buildQueue, dayStart } from '../lib/session';
import type { CsvWord } from '../lib/csv';

export const DEFAULT_USER_RANK = 5000;

// ---------------- 設定 ----------------

export async function getSettings(): Promise<Settings> {
  const s = await getDb().settings.get(SETTINGS_ID);
  return { ...DEFAULT_SETTINGS, updatedAt: 0, ...s };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const cur = await getSettings();
  const next: Settings = { ...cur, ...patch, id: SETTINGS_ID, updatedAt: Date.now() };
  await getDb().settings.put(next);
  return next;
}

// ---------------- 単語・語義・カード ----------------

export interface SenseDraft {
  id?: string;
  pos?: PartOfSpeech;
  meaning: string;
  usage?: string;
  exampleEn?: string;
  exampleJa?: string;
}

export interface WordDraft {
  id?: string;
  headword: string;
  pos: PartOfSpeech;
  pronunciation?: string;
  rank?: number;
  tags?: string[];
  source?: 'builtin' | 'user';
}

/** その語義に必要なカードの向き */
export function modesForSense(sense: Pick<Sense, 'exampleEn'>): CardMode[] {
  return ALL_MODES.filter((m) => m !== 'cloze' || hasMark(sense.exampleEn));
}

function clean(s: string | undefined): string | undefined {
  const t = s?.trim();
  return t ? t : undefined;
}

/**
 * 単語と語義をまとめて保存し、カードを同期する。
 * senses に含まれない既存語義は墓石化、不要になったカードも墓石化する。
 * カードの ID は (senseId, mode) から決定的に作るので、再作成しても FSRS 状態は引き継がれる。
 */
export async function saveWord(
  draft: WordDraft,
  senses: SenseDraft[],
  opts: { senseIds?: (index: number, wordId: string) => string } = {},
): Promise<string> {
  const db = getDb();
  const now = Date.now();
  return db.transaction('rw', db.words, db.senses, db.cards, async () => {
    const wordId = draft.id ?? newId();
    const existing = await db.words.get(wordId);
    const word: Word = {
      id: wordId,
      headword: draft.headword.trim(),
      pos: draft.pos,
      pronunciation: clean(draft.pronunciation),
      rank: draft.rank ?? existing?.rank ?? DEFAULT_USER_RANK,
      tags: draft.tags ?? existing?.tags ?? [],
      source: draft.source ?? existing?.source ?? 'user',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: false,
    };
    await db.words.put(word);

    const oldSenses = await db.senses.where('wordId').equals(wordId).toArray();
    const oldCards = await db.cards.where('wordId').equals(wordId).toArray();
    const keepSenseIds = new Set<string>();
    const wantCardIds = new Set<string>();

    for (let i = 0; i < senses.length; i++) {
      const d = senses[i];
      const id = d.id ?? opts.senseIds?.(i, wordId) ?? newId();
      keepSenseIds.add(id);
      const sense: Sense = {
        id,
        wordId,
        order: i,
        pos: d.pos && d.pos !== word.pos ? d.pos : undefined,
        meaning: d.meaning.trim(),
        usage: clean(d.usage),
        exampleEn: clean(d.exampleEn),
        exampleJa: clean(d.exampleJa),
        updatedAt: now,
        deleted: false,
      };
      await db.senses.put(sense);
      for (const mode of modesForSense(sense)) {
        const cid = cardId(id, mode);
        wantCardIds.add(cid);
        const old = oldCards.find((c) => c.id === cid) ?? (await db.cards.get(cid));
        if (!old) {
          await db.cards.put(newCard(id, wordId, mode, now));
        } else if (old.deleted) {
          await db.cards.put({ ...old, deleted: false, updatedAt: now });
        }
      }
    }
    for (const s of oldSenses) {
      if (!keepSenseIds.has(s.id) && !s.deleted) {
        await db.senses.put({ ...s, deleted: true, updatedAt: now });
      }
    }
    for (const c of oldCards) {
      if (!wantCardIds.has(c.id) && !c.deleted) {
        await db.cards.put({ ...c, deleted: true, updatedAt: now });
      }
    }
    return wordId;
  });
}

export async function deleteWord(wordId: string): Promise<void> {
  const db = getDb();
  const now = Date.now();
  await db.transaction('rw', db.words, db.senses, db.cards, async () => {
    const w = await db.words.get(wordId);
    if (w) await db.words.put({ ...w, deleted: true, updatedAt: now });
    await db.senses
      .where('wordId')
      .equals(wordId)
      .modify((s) => {
        s.deleted = true;
        s.updatedAt = now;
      });
    await db.cards
      .where('wordId')
      .equals(wordId)
      .modify((c) => {
        c.deleted = true;
        c.updatedAt = now;
      });
  });
}

export async function listWords(): Promise<Word[]> {
  const all = await getDb().words.toArray();
  return all.filter((w) => !w.deleted);
}

export async function getWordWithSenses(wordId: string): Promise<{ word: Word; senses: Sense[] } | null> {
  const db = getDb();
  const word = await db.words.get(wordId);
  if (!word || word.deleted) return null;
  const senses = (await db.senses.where('wordId').equals(wordId).toArray())
    .filter((s) => !s.deleted)
    .sort((a, b) => a.order - b.order);
  return { word, senses };
}

export async function liveSenses(): Promise<Sense[]> {
  return (await getDb().senses.toArray()).filter((s) => !s.deleted);
}

// ---------------- CSV 取込 ----------------

export interface ImportSummary {
  newWords: number;
  mergedWords: number;
  addedSenses: number;
  skippedSenses: number;
}

/** CSV の単語を取り込む。同じ見出しの既存語があれば、意味が重複しない語義だけ追加する。 */
export async function importCsvWords(words: CsvWord[]): Promise<ImportSummary> {
  const summary: ImportSummary = { newWords: 0, mergedWords: 0, addedSenses: 0, skippedSenses: 0 };
  const existing = await listWords();
  const byHead = new Map(existing.map((w) => [w.headword.toLowerCase(), w]));
  for (const w of words) {
    const found = byHead.get(w.headword.toLowerCase());
    if (found) {
      const cur = await getWordWithSenses(found.id);
      if (!cur) continue;
      const drafts: SenseDraft[] = cur.senses.map((s) => ({ ...s, pos: s.pos ?? cur.word.pos }));
      let added = 0;
      for (const s of w.senses) {
        if (drafts.some((d) => d.meaning === s.meaning)) {
          summary.skippedSenses++;
          continue;
        }
        drafts.push(s);
        added++;
      }
      if (added > 0) {
        await saveWord({ ...cur.word }, drafts);
        summary.mergedWords++;
        summary.addedSenses += added;
      }
    } else {
      const id = await saveWord({ headword: w.headword, pos: w.pos, source: 'user' }, w.senses);
      summary.newWords++;
      summary.addedSenses += w.senses.length;
      byHead.set(w.headword.toLowerCase(), { id } as Word);
    }
  }
  return summary;
}

// ---------------- 組み込みデータ ----------------

export interface SeedSense extends Omit<SenseDraft, 'id'> {}
export interface SeedWord {
  headword: string;
  pos: PartOfSpeech;
  pronunciation?: string;
  rank: number;
  tags?: string[];
  senses: SeedSense[];
}
export interface SeedFile {
  version: number;
  words: SeedWord[];
}

/**
 * 組み込みデータを投入する。ID は見出しから決定的に作るので、複数端末で投入しても同じ ID になる。
 * すでに存在する（ユーザーが編集・削除したものを含む）単語は上書きしない。
 */
export async function ensureSeed(seed: SeedFile): Promise<number> {
  const db = getDb();
  const done = (await db.meta.get('seedVersion'))?.value as number | undefined;
  if (done !== undefined && done >= seed.version) return 0;
  let added = 0;
  for (const w of seed.words) {
    const id = builtinWordId(w.headword);
    if (await db.words.get(id)) continue;
    await saveWord(
      { ...w, id, source: 'builtin' },
      w.senses,
      { senseIds: (i, wordId) => builtinSenseId(wordId, i) },
    );
    added++;
  }
  await db.meta.put({ key: 'seedVersion', value: seed.version });
  return added;
}

// ---------------- 学習 ----------------

export interface StudyData {
  words: Map<string, Word>;
  senses: Map<string, Sense>;
  /** 単語ごとの語義（order 順） */
  sensesByWord: Map<string, Sense[]>;
  cards: Card[];
}

export async function loadStudyData(): Promise<StudyData> {
  const db = getDb();
  const [words, senses, cards] = await Promise.all([db.words.toArray(), db.senses.toArray(), db.cards.toArray()]);
  const wordMap = new Map(words.filter((w) => !w.deleted).map((w) => [w.id, w]));
  const senseMap = new Map(senses.filter((s) => !s.deleted && wordMap.has(s.wordId)).map((s) => [s.id, s]));
  const sensesByWord = new Map<string, Sense[]>();
  for (const s of senseMap.values()) {
    const arr = sensesByWord.get(s.wordId) ?? [];
    arr.push(s);
    sensesByWord.set(s.wordId, arr);
  }
  for (const arr of sensesByWord.values()) arr.sort((a, b) => a.order - b.order);
  return {
    words: wordMap,
    senses: senseMap,
    sensesByWord,
    cards: cards.filter((c) => !c.deleted && senseMap.has(c.senseId)),
  };
}

export async function newIntroducedToday(now = Date.now()): Promise<number> {
  const start = dayStart(now);
  return getDb()
    .reviewLogs.where('reviewedAt')
    .aboveOrEqual(start)
    .filter((l) => l.wasNew)
    .count();
}

export async function recordReview(params: {
  card: Card;
  correct: boolean;
  override?: RatingOverride;
  chosen: string;
  responseMs: number;
  desiredRetention: number;
  now?: number;
}): Promise<Card> {
  const db = getDb();
  const now = params.now ?? Date.now();
  const rating: RatingValue = outcomeToRating(params.correct, params.override);
  const res = applyReview(params.card, rating, now, params.desiredRetention, params.correct);
  const log: ReviewLog = {
    id: newId(),
    cardId: params.card.id,
    senseId: params.card.senseId,
    wordId: params.card.wordId,
    mode: params.card.mode,
    reviewedAt: now,
    rating,
    responseMs: Math.round(params.responseMs),
    chosen: params.chosen,
    correct: params.correct,
    wasNew: params.card.state === 0,
    stateBefore: res.stateBefore,
    stabilityAfter: res.card.stability,
    difficultyAfter: res.card.difficulty,
    scheduledDays: res.scheduledDays,
    updatedAt: now,
    deleted: false,
  };
  await db.transaction('rw', db.cards, db.reviewLogs, async () => {
    await db.cards.put(res.card);
    await db.reviewLogs.add(log);
  });
  return res.card;
}

/** 連続学習日数（午前 4 時区切り）。今日まだなら昨日までの連続を数える。 */
export function computeStreak(reviewTimes: number[], now = Date.now()): number {
  const days = new Set(reviewTimes.map((t) => dayStart(t)));
  const DAY = 24 * 3600 * 1000;
  let cursor = dayStart(now);
  if (!days.has(cursor)) cursor = dayStart(cursor - DAY / 2);
  let streak = 0;
  // DST をまたいでも dayStart で丸め直す
  while (days.has(cursor)) {
    streak++;
    cursor = dayStart(cursor - DAY / 2);
  }
  return streak;
}

export async function getStreak(now = Date.now()): Promise<number> {
  const since = dayStart(now) - 400 * 24 * 3600 * 1000;
  const logs = await getDb().reviewLogs.where('reviewedAt').aboveOrEqual(since).toArray();
  return computeStreak(
    logs.map((l) => l.reviewedAt),
    now,
  );
}

// ---------------- エクスポート / インポート ----------------

export interface ExportFile {
  app: 'tango-dojo';
  schema: 1;
  exportedAt: number;
  data: Record<SyncTable, unknown[]>;
}

export async function exportAll(): Promise<ExportFile> {
  const db = getDb();
  const data = {} as Record<SyncTable, unknown[]>;
  for (const t of SYNC_TABLES) data[t] = await db.table(t).toArray();
  return { app: 'tango-dojo', schema: 1, exportedAt: Date.now(), data };
}

/**
 * インポートは同期と同じ規則でマージする: 同じ id は updatedAt が新しい方を採用（LWW）。
 * ReviewLog は追記専用なので、無い id だけ追加する。
 */
export async function importAll(file: ExportFile): Promise<{ upserted: number }> {
  if (file?.app !== 'tango-dojo' || !file.data) throw new Error('単語道場のバックアップファイルではありません');
  const db = getDb();
  let upserted = 0;
  await db.transaction('rw', SYNC_TABLES.map((t) => db.table(t)), async () => {
    for (const t of SYNC_TABLES) {
      const rows = (file.data[t] ?? []) as { id: string; updatedAt: number }[];
      const table = db.table(t);
      for (const r of rows) {
        if (!r || typeof r.id !== 'string') continue;
        const cur = (await table.get(r.id)) as { updatedAt: number } | undefined;
        if (t === 'reviewLogs' ? !cur : !cur || (r.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
          await table.put(r);
          upserted++;
        }
      }
    }
  });
  return { upserted };
}

// ---------------- セッション組み立て ----------------

/** 今日のセッションのキューを作る（期日カード → 新規カード） */
export async function buildTodayQueue(
  data: StudyData,
  settings: Settings,
  now = Date.now(),
): Promise<Card[]> {
  const introduced = await newIntroducedToday(now);
  return buildQueue({
    cards: data.cards,
    info: (c) => ({ rank: data.words.get(c.wordId)?.rank ?? DEFAULT_USER_RANK, senseOrder: data.senses.get(c.senseId)?.order ?? 0 }),
    now,
    newRemaining: settings.dailyNewLimit - introduced,
  });
}

export interface HomeStats {
  due: number;
  newCount: number;
  streak: number;
  words: number;
  reviewedToday: number;
}

export async function getHomeStats(settings: Settings, now = Date.now()): Promise<HomeStats> {
  const data = await loadStudyData();
  const queue = await buildTodayQueue(data, settings, now);
  const reviewedToday = await getDb().reviewLogs.where('reviewedAt').aboveOrEqual(dayStart(now)).count();
  return {
    due: queue.filter((c) => c.state !== 0).length,
    newCount: queue.filter((c) => c.state === 0).length,
    streak: await getStreak(now),
    words: data.words.size,
    reviewedToday,
  };
}
