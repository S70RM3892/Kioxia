/**
 * データ操作。すべての書き込みは updatedAt を更新し、削除は墓石（deleted=1）で行う。
 */
import Dexie from 'dexie';
import { getDb, SYNC_TABLES, type SyncTable } from './db';
import {
  ALL_MODES,
  BINARY_STYLES,
  CEFR_LEVELS,
  DEFAULT_SETTINGS,
  STAGE_LEVELS,
  type Stage,
  SETTINGS_ID,
  type AnswerStyle,
  type Card,
  type CardMode,
  type CefrLevel,
  type PartOfSpeech,
  type QuestionVariant,
  type RatingValue,
  type ReviewLog,
  type Sense,
  type Settings,
  type Word,
  quizModesOf,
} from './types';
import { newId, builtinSenseId, builtinWordId, cardId } from '../lib/ids';
import { hasMark } from '../lib/example';
import { applyReview, newCard, mirrorReview, outcomeToRating, type RatingOverride } from '../lib/scheduler';
import { buildQueue, dayStart, GUESS_TAG, selectDue, type CardInfo, type QueueInput } from '../lib/session';

const DAY_MS = 24 * 3600 * 1000;
import { countToday, effectiveLogs, type TodayCounts } from '../lib/logs';
import type { CsvWord } from '../lib/csv';
import { BUILTIN_DATA_VERSION } from '../data/version';

export const DEFAULT_USER_RANK = 5000;

// ---------------- 設定 ----------------

export async function getSettings(): Promise<Settings> {
  const s = await getDb().settings.get(SETTINGS_ID);
  return { ...DEFAULT_SETTINGS, updatedAt: 0, ...s };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const db = getDb();
  // 読んで書くまでを 1 つのトランザクションに（続けて変えたとき、先の変更を後の保存で消さない）。
  // updatedAt は手元の行より必ず新しくする: 時計の進んだ別の端末から受け取った設定があっても、
  // ここで変えた内容が同期で古い側として捨てられ、元に戻ってしまわないように
  return db.transaction('rw', db.settings, async () => {
    const cur = await getSettings();
    const next: Settings = { ...cur, ...patch, id: SETTINGS_ID, updatedAt: Math.max(Date.now(), (cur.updatedAt ?? 0) + 1) };
    await db.settings.put(next);
    return next;
  });
}

// ---------------- 単語・語義・カード ----------------

export interface SenseDraft {
  id?: string;
  pos?: PartOfSpeech;
  meaning: string;
  usage?: string;
  exampleEn?: string;
  exampleJa?: string;
  /** 基本の語義（出題しない） */
  basic?: boolean | 1;
  /** 入試で問われにくい語義（後回し） */
  late?: boolean | 1;
  core?: string[];
  contrast?: string[];
  paraphrase?: string[];
  misuse?: string;
  emoji?: string;
  moreExamples?: { en: string; ja: string }[];
}

const EXTRA_KEYS = ['core', 'contrast', 'paraphrase', 'misuse', 'emoji', 'moreExamples'] as const;
/** 回答方式の補助データだけを取り出す（空のものは付けない） */
function extrasOf(s: SenseDraft | Sense): Partial<Pick<Sense, (typeof EXTRA_KEYS)[number]>> {
  const o: Record<string, unknown> = {};
  for (const k of EXTRA_KEYS) {
    const v = s[k];
    if (Array.isArray(v) ? v.length : v) o[k] = v;
  }
  return o;
}
const sameExtras = (a: Sense, b: Sense) => JSON.stringify(extrasOf(a)) === JSON.stringify(extrasOf(b));

export interface WordDraft {
  id?: string;
  headword: string;
  pos: PartOfSpeech;
  pronunciation?: string;
  rank?: number;
  tags?: string[];
  source?: 'builtin' | 'user';
}

/** その語義に必要なカードの向き（基本の語義は出題しないのでカードなし） */
export function modesForSense(sense: Pick<Sense, 'exampleEn' | 'basic'>): CardMode[] {
  if (sense.basic) return [];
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
 * userEdited: 画面から編集した場合 true（組み込み語なら、以後の組み込みデータ更新で上書きしない）。
 */
export async function saveWord(
  draft: WordDraft,
  senses: SenseDraft[],
  opts: { userEdited?: boolean } = {},
): Promise<string> {
  const db = getDb();
  const now = Date.now();
  return db.transaction('rw', db.words, db.senses, db.cards, async () => {
    const wordId = draft.id ?? newId();
    const existing = await db.words.get(wordId);
    const source = draft.source ?? existing?.source ?? 'user';
    const word: Word = {
      id: wordId,
      headword: draft.headword.trim(),
      pos: draft.pos,
      pronunciation: clean(draft.pronunciation),
      rank: draft.rank ?? existing?.rank ?? DEFAULT_USER_RANK,
      tags: draft.tags ?? existing?.tags ?? [],
      source,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deleted: 0,
    };
    if (existing?.level) word.level = existing.level;
    if (existing?.userEdited || (opts.userEdited && source === 'builtin')) word.userEdited = 1;
    await db.words.put(word);

    const oldSenses = await db.senses.where('wordId').equals(wordId).toArray();
    const oldCards = await db.cards.where('wordId').equals(wordId).toArray();
    const keepSenseIds = new Set<string>();
    const wantCardIds = new Set<string>();

    for (let i = 0; i < senses.length; i++) {
      const d = senses[i];
      const id = d.id ?? newId();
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
        deleted: 0,
      };
      if (d.basic) sense.basic = 1;
      if (d.late) sense.late = 1;
      // 編集しても意味が同じなら回答方式の補助データは引き継ぐ（意味を変えたら合わなくなるので外す）
      const before = d.id ? await db.senses.get(d.id) : undefined;
      Object.assign(sense, before && before.meaning === sense.meaning ? extrasOf(before) : extrasOf(d));
      await db.senses.put(sense);
      for (const mode of modesForSense(sense)) {
        const cid = cardId(id, mode);
        wantCardIds.add(cid);
        const old = oldCards.find((c) => c.id === cid) ?? (await db.cards.get(cid));
        if (!old) {
          await db.cards.put(newCard(id, wordId, mode, now));
        } else if (old.deleted) {
          await db.cards.put({ ...old, deleted: 0, updatedAt: now });
        }
      }
    }
    for (const s of oldSenses) {
      if (!keepSenseIds.has(s.id) && !s.deleted) {
        await db.senses.put({ ...s, deleted: 1, updatedAt: now });
      }
    }
    for (const c of oldCards) {
      if (!wantCardIds.has(c.id) && !c.deleted) {
        await db.cards.put({ ...c, deleted: 1, updatedAt: now });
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
    if (w) await db.words.put({ ...w, deleted: 1, updatedAt: now });
    await db.senses
      .where('wordId')
      .equals(wordId)
      .modify((s) => {
        s.deleted = 1;
        s.updatedAt = now;
      });
    await db.cards
      .where('wordId')
      .equals(wordId)
      .modify((c) => {
        c.deleted = 1;
        c.updatedAt = now;
      });
  });
}

export async function listWords(): Promise<Word[]> {
  return getDb().words.where('deleted').equals(0).toArray();
}

export async function liveSenses(): Promise<Sense[]> {
  return getDb().senses.where('deleted').equals(0).toArray();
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
        await saveWord({ ...cur.word }, drafts, { userEdited: true });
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
  level?: CefrLevel;
  pronunciation?: string;
  rank: number;
  tags?: string[];
  senses: SeedSense[];
}
export interface SeedFile {
  version: number;
  words: SeedWord[];
}

/** 組み込みデータが古ければ（初回・アプリ更新後）投入・更新する */
/** 組み込みデータの投入が必要か（必要なら投入する）。onProgress は区切りごとに (済み語数, 全語数) を受け取る */
export async function ensureSeedIfNeeded(onProgress?: SeedProgress): Promise<void> {
  const done = (await getDb().meta.get('seedVersion'))?.value as number | undefined;
  if (done !== undefined && done >= BUILTIN_DATA_VERSION) return;
  await ensureSeed(await loadBuiltinSeed(), Date.now(), { onProgress });
}

export type SeedProgress = (done: number, total: number) => void;

/** 一度に投入する語数。1 回のトランザクションを短くして、投入中も画面の読み込みを待たせない */
export const SEED_CHUNK = 400;

const LEVEL_ORDER: Record<string, number> = { A1: 0, A2: 1, B1: 2, B2: 3, C1: 4, C2: 5 };

/** 組み込みデータを読み込む（別チャンクなので必要なときだけ取得される） */
export async function loadBuiltinSeed(): Promise<SeedFile> {
  const mod = await import('../data/builtin.json');
  return (mod.default ?? mod) as SeedFile;
}

function sameSense(a: Sense, b: Sense): boolean {
  return (
    a.order === b.order &&
    a.pos === b.pos &&
    a.meaning === b.meaning &&
    a.usage === b.usage &&
    a.exampleEn === b.exampleEn &&
    a.exampleJa === b.exampleJa &&
    !!a.basic === !!b.basic &&
    !!a.late === !!b.late &&
    sameExtras(a, b) &&
    !a.deleted
  );
}

function sameWord(a: Word, b: Word): boolean {
  return (
    a.headword === b.headword &&
    a.pos === b.pos &&
    a.pronunciation === b.pronunciation &&
    a.rank === b.rank &&
    a.level === b.level &&
    a.tags.join(',') === b.tags.join(',') &&
    !a.deleted
  );
}

/**
 * 組み込みデータを投入・更新する（seed.version が上がったときだけ動く）。
 * - ID は見出し・語義の位置から決定的に作るので、複数端末で投入しても同じ ID になり、
 *   既存のカード（学習の進み具合）はそのまま引き継がれる。
 * - ユーザーが削除した組み込み語、編集した組み込み語（userEdited）は触らない。
 * - 内容が変わった行だけ書き込む（同期の無駄な差分を出さない）。
 * - データから消えた語義は墓石化する。語義の順番は変えない前提（変えると進み具合が別の語義に付く）。
 */
export async function ensureSeed(
  seed: SeedFile,
  now = Date.now(),
  opts: { onProgress?: SeedProgress; chunk?: number } = {},
): Promise<{ added: number; updated: number }> {
  const db = getDb();
  const done = (await db.meta.get('seedVersion'))?.value as number | undefined;
  if (done !== undefined && done >= seed.version) return { added: 0, updated: 0 };
  // 新しく出す順（レベル → 頻度）に投入する。最初の区切りが終われば学習を始められる。
  // 処理はすべて語単位なので、区切って別々のトランザクションにしても結果は同じ（途中で閉じても次回やり直せる）。
  const ordered = [...seed.words].sort(
    (a, b) => (LEVEL_ORDER[a.level ?? ''] ?? 9) - (LEVEL_ORDER[b.level ?? ''] ?? 9) || a.rank - b.rank,
  );
  const size = opts.chunk ?? SEED_CHUNK;
  let added = 0;
  let updated = 0;
  for (let i = 0; i < ordered.length; i += size) {
    const r = await seedChunk(ordered.slice(i, i + size), now);
    added += r.added;
    updated += r.updated;
    opts.onProgress?.(Math.min(i + size, ordered.length), ordered.length);
  }
  await db.meta.put({ key: 'seedVersion', value: seed.version });
  return { added, updated };
}

async function seedChunk(seedWords: SeedFile['words'], now: number): Promise<{ added: number; updated: number }> {
  const db = getDb();
  let added = 0;
  let updated = 0;
  await db.transaction('rw', [db.words, db.senses, db.cards], async () => {
    const wordIds = seedWords.map((w) => builtinWordId(w.headword));
    const existingWords = await db.words.bulkGet(wordIds);
    const putWords: Word[] = [];
    const putSenses: Sense[] = [];
    const wantCards: Card[] = [];
    const tombstoneCardIds: string[] = [];
    const senseIds: string[] = [];
    const seedSenses: Sense[] = [];

    seedWords.forEach((w, wi) => {
      const id = wordIds[wi];
      const ex = existingWords[wi];
      if (ex && (ex.deleted || ex.userEdited)) return;
      const word: Word = {
        id,
        headword: w.headword,
        pos: w.pos,
        pronunciation: clean(w.pronunciation),
        rank: w.rank,
        tags: w.tags ?? [],
        source: 'builtin',
        ...(w.level ? { level: w.level } : {}),
        createdAt: ex?.createdAt ?? now,
        updatedAt: now,
        deleted: 0,
      };
      if (!ex) {
        putWords.push(word);
        added++;
      } else if (!sameWord(ex, word)) {
        putWords.push(word);
        updated++;
      }
      w.senses.forEach((s, si) => {
        const sid = builtinSenseId(id, si);
        senseIds.push(sid);
        seedSenses.push({
          ...(s.basic ? { basic: 1 as const } : {}),
          ...(s.late ? { late: 1 as const } : {}),
          ...extrasOf(s),
          id: sid,
          wordId: id,
          order: si,
          pos: s.pos && s.pos !== w.pos ? s.pos : undefined,
          meaning: s.meaning.trim(),
          usage: clean(s.usage),
          exampleEn: clean(s.exampleEn),
          exampleJa: clean(s.exampleJa),
          updatedAt: now,
          deleted: 0,
        });
      });
    });

    const existingSenses = await db.senses.bulkGet(senseIds);
    seedSenses.forEach((s, i) => {
      const ex = existingSenses[i];
      if (!ex || !sameSense(ex, s)) putSenses.push(s);
      for (const mode of ALL_MODES) {
        const want = modesForSense(s).includes(mode);
        if (want) wantCards.push(newCard(s.id, s.wordId, mode, now));
        else tombstoneCardIds.push(cardId(s.id, mode));
      }
    });

    // 既存の組み込み語で、データから消えた語義を墓石化
    const seedSenseIds = new Set(senseIds);
    const touchedWordIds = wordIds.filter((_, i) => existingWords[i] && !existingWords[i]!.deleted && !existingWords[i]!.userEdited);
    if (touchedWordIds.length) {
      const old = await db.senses.where('wordId').anyOf(touchedWordIds).toArray();
      for (const s of old) {
        if (!seedSenseIds.has(s.id) && !s.deleted) {
          putSenses.push({ ...s, deleted: 1, updatedAt: now });
          for (const m of ALL_MODES) tombstoneCardIds.push(cardId(s.id, m));
        }
      }
    }

    // カード: 無ければ作る、墓石なら戻す、既存の進み具合は保持
    const existingCards = await db.cards.bulkGet(wantCards.map((c) => c.id));
    const putCards: Card[] = [];
    wantCards.forEach((c, i) => {
      const ex = existingCards[i];
      if (!ex) putCards.push(c);
      else if (ex.deleted) putCards.push({ ...ex, deleted: 0, updatedAt: now });
    });
    const toTomb = await db.cards.bulkGet(tombstoneCardIds);
    for (const c of toTomb) if (c && !c.deleted) putCards.push({ ...c, deleted: 1, updatedAt: now });

    await db.words.bulkPut(putWords);
    await db.senses.bulkPut(putSenses);
    await db.cards.bulkPut(putCards);
  });
  return { added, updated };
}

// ---------------- 学習 ----------------

export interface StudyData {
  words: Map<string, Word>;
  senses: Map<string, Sense>;
  /** 単語ごとの語義（order 順） */
  sensesByWord: Map<string, Sense[]>;
  /** セッション候補: 期日の来た復習カード ＋ 新規カード候補 */
  cards: Card[];
  /** 語義 id → en2ja に初めて正解した時刻 */
  firstCorrect: Map<string, number>;
  today: TodayCounts;
}

async function todayLogs(now: number): Promise<ReviewLog[]> {
  return getDb().reviewLogs.where('reviewedAt').aboveOrEqual(dayStart(now)).toArray();
}

/**
 * セッションに必要なデータだけを索引で読む。
 * カード全件は読まない: 期日の来た復習カード（[state+due]）、新規 en2ja（[state+mode]）、
 * 解放済み語義の ja2en / cloze（決定的 ID で直接取得）のみ。
 */
export async function loadStudyData(now = Date.now()): Promise<StudyData> {
  const [words, senses] = await Promise.all([listWords(), liveSenses()]);
  const wordMap = new Map(words.map((w) => [w.id, w]));
  const senseMap = new Map(senses.filter((s) => wordMap.has(s.wordId)).map((s) => [s.id, s]));
  const sensesByWord = new Map<string, Sense[]>();
  for (const s of senseMap.values()) {
    const arr = sensesByWord.get(s.wordId) ?? [];
    arr.push(s);
    sensesByWord.set(s.wordId, arr);
  }
  for (const arr of sensesByWord.values()) arr.sort((a, b) => a.order - b.order);
  return refreshStudyData({ words: wordMap, senses: senseMap, sensesByWord }, now);
}

/**
 * 単語・語義はそのままで、カードの候補と今日の記録だけを読み直す（学習の流れの補充に使う。
 * 単語・語義の読み込みは重いので、学習中は読み直さない）。
 */
export async function refreshStudyData(
  base: Pick<StudyData, 'words' | 'senses' | 'sensesByWord'>,
  now = Date.now(),
): Promise<StudyData> {
  const db = getDb();
  const [dueCards, newEn2ja, studied] = await Promise.all([
    Promise.all(
      [1, 2, 3].map((st) =>
        // 復習段階（2）は日単位: 今日のうちに期日が来るものまで（isDue と同じ規則）
        db.cards.where('[state+due]').between([st, Dexie.minKey], [st, st === 2 ? dayStart(now) + DAY_MS - 1 : now], true, true).toArray(),
      ),
    ).then((xs) => xs.flat()),
    db.cards.where('[state+mode]').equals([0, 'en2ja']).toArray(),
    db.cards.where('firstCorrectAt').above(0).toArray(),
  ]);
  const firstCorrect = new Map<string, number>();
  for (const c of studied) {
    if (c.mode === 'en2ja' && !c.deleted && c.firstCorrectAt != null) firstCorrect.set(c.senseId, c.firstCorrectAt);
  }
  const start = dayStart(now);
  const unlockIds: string[] = [];
  for (const [sid, t] of firstCorrect) {
    if (t < start) unlockIds.push(cardId(sid, 'ja2en'), cardId(sid, 'cloze'), cardId(sid, 'listen'));
  }
  const unlockCards = (await db.cards.bulkGet(unlockIds)).filter((c): c is Card => !!c && c.state === 0);

  const cards = [...dueCards, ...newEn2ja, ...unlockCards].filter((c) => !c.deleted && base.senses.has(c.senseId));
  return {
    words: base.words,
    senses: base.senses,
    sensesByWord: base.sensesByWord,
    cards,
    firstCorrect,
    today: countToday(await todayLogs(now)),
  };
}

/**
 * 出題する語義（基本の語義を除く）の中で、1 つ前の語義の id。
 * 後回しの語義（late）は順番の最後に回す: 後回しの語義が、その後ろの大事な語義の導入を止めないように。
 */
export function prevQuizSenseId(siblings: Sense[], senseId: string): string | null {
  const live = siblings.filter((s) => !s.basic);
  const quiz = [...live.filter((s) => !s.late), ...live.filter((s) => s.late)];
  const idx = quiz.findIndex((s) => s.id === senseId);
  return idx > 0 ? quiz[idx - 1].id : null;
}

/** カードの並べ順・解放判定に使う情報 */
export function cardInfoFor(data: StudyData): (c: Card) => CardInfo {
  return (c) => {
    const word = data.words.get(c.wordId);
    return {
      rank: word?.rank ?? DEFAULT_USER_RANK,
      senseOrder: data.senses.get(c.senseId)?.order ?? 0,
      prevSenseId: prevQuizSenseId(data.sensesByWord.get(c.wordId) ?? [], c.senseId),
      level: word?.level ? CEFR_LEVELS.indexOf(word.level) : undefined,
      late: !!data.senses.get(c.senseId)?.late,
      guess: !!word?.tags?.includes(GUESS_TAG),
    };
  };
}

/** 学習段階に含まれる語か（自分で追加した語はいつも含む） */
export function stageFilter(data: StudyData, stage: Stage | undefined): ((c: Card) => boolean) | undefined {
  const levels = STAGE_LEVELS[stage ?? 'all'];
  if (!levels) return undefined;
  return (c) => {
    const level = data.words.get(c.wordId)?.level;
    return !level || levels.includes(level);
  };
}

/** 学習の流れで、1 回の補充で出す新しい語義・新しい出題形式の枚数 */
export const STREAM_BATCH = 10;
/** 復習寄りのとき、1 回の補充で出す新しい語義の数 */
export const REVIEW_HEAVY_NEW = 3;

/** 1 日の目安を 0 にした＝復習だけ */
export function isReviewsOnlyLimit(settings: Pick<Settings, 'dailyNewLimit'>): boolean {
  return settings.dailyNewLimit <= 0;
}

export interface StreamOptions {
  /** 音声合成が使えてリスニング問題を出せるか（既定 true） */
  allowListen?: boolean;
  /** 夜の区切り後: 新しい語義・新しい出題形式は出さず、復習だけ */
  reviewsOnly?: boolean;
  /** すでにキューにあるカード（重複させない。新規 en2ja の単語は「今日導入済み」とみなす） */
  queued?: Card[];
}

/**
 * 学習の流れの次のまとまり: 期日の来た復習カード（すべて）→ 新しい語義・新しい出題形式（各 STREAM_BATCH 枚まで）。
 * 1 日の目安（dailyNewLimit など）では止めない。止まるのは出せるカードが本当になくなったときだけ。
 * ただし dailyNewLimit が 0 なら「復習だけ」（夜の区切り後と同じ: 新しい語義・新しい出題形式を出さない）。
 * 解放の規則（1 単語 1 日 1 語義、日→英・穴埋めは翌日以降）はそのまま。
 */
/**
 * 復習段階のカードとして出してよい形式か: 設定で選んだ出題形式（音声が使えなければリスニングを除く）。
 * 選んだ形式のカードが 1 つもない語義（例文のない語義で穴埋めだけを選んだ など）は、その語義のどの形式でもよい
 * （画面側が選んだ形式で作れなければ、カード自身の形式で出す）
 */
export function modeFilter(data: Pick<StudyData, 'senses'>, settings: Settings, allowListen: boolean): (c: Card) => boolean {
  const modes = quizModesOf(settings).filter((m) => m !== 'listen' || allowListen);
  const enabled = modes.length ? modes : (['en2ja'] as CardMode[]);
  return (c) => {
    if (enabled.includes(c.mode)) return true;
    const sense = data.senses.get(c.senseId);
    return !!sense && !modesForSense(sense).some((m) => enabled.includes(m));
  };
}

/** 期日の来た出題を選ぶ条件（学習の流れとホームの「復習 n」で同じものを使う） */
function dueInput(data: StudyData, settings: Settings, now: number, opts: StreamOptions) {
  const queued = new Set((opts.queued ?? []).map((c) => c.id));
  const allowListen = opts.allowListen ?? true;
  return {
    cards: queued.size ? data.cards.filter((c) => !queued.has(c.id)) : data.cards,
    now,
    answeredSensesToday: data.today.answeredSenses,
    queuedSenses: new Set((opts.queued ?? []).map((c) => c.senseId)),
    allowListen,
    modeOk: modeFilter(data, settings, allowListen),
  } satisfies Partial<QueueInput>;
}

export function buildTodayQueue(data: StudyData, settings: Settings, now = Date.now(), opts: StreamOptions = {}): Card[] {
  const introduced = new Set(data.today.introducedWords);
  for (const c of opts.queued ?? []) if (c.state === 0 && c.mode === 'en2ja') introduced.add(c.wordId);
  const mix = settings.studyMix ?? 'balanced';
  const reviewsOnly = opts.reviewsOnly || isReviewsOnlyLimit(settings);
  const batch = reviewsOnly ? 0 : mix === 'review' ? REVIEW_HEAVY_NEW : STREAM_BATCH;
  // 新単語寄り: 復習は 1 回のまとまりで新しい語義と同じ数まで、交互に出す（復習だけの日・夜の区切り後は全部出す）
  const newHeavy = mix === 'new' && !reviewsOnly;
  return buildQueue({
    ...dueInput(data, settings, now, opts),
    firstCorrect: data.firstCorrect,
    info: cardInfoFor(data),
    newRemaining: batch,
    unlockRemaining: batch,
    ...(newHeavy ? { dueLimit: STREAM_BATCH, interleaveNew: true } : {}),
    introducedWordsToday: introduced,
    inStage: stageFilter(data, settings.stage),
  });
}

/** 今日これから出る復習の数（1 語義 1 問。覚え始め・覚え直しの途中のカードは 1 枚ずつ）。ホームの「復習 n」 */
export function countDue(data: StudyData, settings: Settings, now = Date.now(), opts: StreamOptions = {}): number {
  return selectDue(dueInput(data, settings, now, opts)).length;
}

export interface RecordedReview {
  card: Card;
  log: ReviewLog;
  /** レビュー前のカード（評価の訂正に使う） */
  before: Card;
  /** 同じ語義の別形式の、レビュー前の状態（評価の訂正で、きょうだいに映した復習も付け直す） */
  siblingsBefore?: Card[];
}

/** きょうだいに映す復習を計算する（記録は書かない）。sourceBefore はレビュー前の解答したカード */
function siblingUpdates(
  siblings: (Card | undefined)[],
  source: Card,
  sourceBefore: Card,
  rating: RatingValue,
  now: number,
  desiredRetention: number,
  updatedAt = now,
): Card[] {
  const out: Card[] = [];
  for (const sib of siblings) {
    const next = sib && mirrorReview(sib, source, sourceBefore.state === 2 ? rating : null, now, desiredRetention);
    if (next) out.push({ ...next, updatedAt });
  }
  return out;
}

/**
 * 二択（当て推量で 50%）の正解だけでは、まだ長い間隔に進めない。
 * 二択以外で一度も正解していない（firm でない）学習前・学習中のカードは、正解でも Hard（学習段階にとどまる）にする。
 */
export function capBinaryRating(before: Card, style: AnswerStyle | undefined, rating: RatingValue): RatingValue {
  if (!style || !BINARY_STYLES.includes(style)) return rating;
  if (before.firm || before.state === 2) return rating;
  return rating > 2 ? 2 : rating;
}

/** 回答方式ごとの記録（自己判定の連続回数、二択以外での正解） */
function withStyleFields(card: Card, before: Card, style: AnswerStyle | undefined, correct: boolean): Card {
  const c: Card = { ...card };
  if (correct && !(style && BINARY_STYLES.includes(style))) c.firm = 1;
  else if (before.firm) c.firm = 1;
  if (style === 'self' && correct) c.selfStreak = (before.selfStreak ?? 0) + 1;
  else delete c.selfStreak;
  // 出題形式の持ち回り用: 実際に出した時刻と、この形式で間違えたまま（自分で確かめ直す）の印
  c.shownAt = card.lastReview ?? card.updatedAt;
  if (correct) delete c.recheck;
  else c.recheck = 1;
  return c;
}

/** 解答した時点で保存する（不正解 → Again、正解 → Good） */
export async function recordReview(params: {
  card: Card;
  correct: boolean;
  chosen: string;
  responseMs: number;
  desiredRetention: number;
  variant?: QuestionVariant;
  style?: AnswerStyle;
  /** 実際に見せた出題形式（設定で形式を絞っていると、カードの形式と違うことがある）。記録の集計に使う */
  shownMode?: CardMode;
  now?: number;
}): Promise<RecordedReview> {
  const db = getDb();
  const now = params.now ?? Date.now();
  // 初めて見た語義に一発で正解したら Easy（10 分後の確認を省き、長めの初回間隔）で復習段階へ。
  // すでに知っている語に何度も時間を使わず、知らない語（間違えた語）だけを繰り返すため。
  // まぐれ当たりは次の復習（別の形式で出る）で落ちて、そこから覚え直しに入る
  const verified = params.correct && params.card.state === 0;
  const rating = capBinaryRating(params.card, params.style, outcomeToRating(params.correct, verified ? 'easy' : undefined));
  const res = applyReview(params.card, rating, now, params.desiredRetention, params.correct);
  res.card = withStyleFields(res.card, params.card, params.style, params.correct);
  if (res.card.triage) delete res.card.triage;
  const log: ReviewLog = {
    id: newId(),
    cardId: params.card.id,
    senseId: params.card.senseId,
    wordId: params.card.wordId,
    mode: params.shownMode ?? params.card.mode,
    reviewedAt: now,
    rating,
    responseMs: Math.round(params.responseMs),
    chosen: params.chosen,
    correct: params.correct,
    wasNew: params.card.state === 0,
    variant: params.variant ?? 'standard',
    ...(params.style && params.style !== 'ja4' ? { style: params.style } : {}),
    stateBefore: res.stateBefore,
    stabilityAfter: res.card.stability,
    difficultyAfter: res.card.difficulty,
    scheduledDays: res.scheduledDays,
    updatedAt: now,
    deleted: 0,
  };
  // 復習段階のカードに正解したら、同じ語義の別形式で期日の近いものにも同じ復習を映す（1 語義 1 つの日程にそろえる）。
  // 映した分は記録（reviewLogs）を書かない: 解答数・正答率・連続日数・ランキングには数えない。updatedAt は進むので同期される。
  // 不正解ならきょうだいには触れない（今日はその語義の別の形式も出さない: session.ts の answeredSensesToday）
  const mirror = params.correct && res.card.state === 2;
  let siblingsBefore: Card[] | undefined;
  await db.transaction('rw', db.cards, db.reviewLogs, async () => {
    await db.cards.put(res.card);
    await db.reviewLogs.add(log);
    if (!mirror) return;
    const ids = ALL_MODES.filter((m) => m !== params.card.mode).map((m) => cardId(params.card.senseId, m));
    siblingsBefore = (await db.cards.bulkGet(ids)).filter((c): c is Card => !!c);
    const updates = siblingUpdates(siblingsBefore, res.card, params.card, rating, now, params.desiredRetention);
    if (updates.length) await db.cards.bulkPut(updates);
  });
  return { card: res.card, log, before: params.card, ...(siblingsBefore ? { siblingsBefore } : {}) };
}

/**
 * 正解した直後に「難しかった」「簡単」で評価を変える。
 * レビュー前のカードから同じ時刻で計算し直し、元のログを置き換える行（supersedes）を追加する。
 */
export async function amendReview(
  prev: RecordedReview,
  override: RatingOverride,
  desiredRetention: number,
  now = Date.now(),
): Promise<RecordedReview> {
  if (!prev.log.correct) return prev; // 不正解は Again のまま
  const db = getDb();
  const rating = capBinaryRating(prev.before, prev.log.style, outcomeToRating(true, override));
  if (rating === prev.log.rating) return prev;
  const at = prev.log.reviewedAt;
  const res = applyReview(prev.before, rating, at, desiredRetention, true);
  const card = { ...withStyleFields(res.card, prev.before, prev.log.style, true), updatedAt: now };
  const log: ReviewLog = {
    ...prev.log,
    id: newId(),
    rating,
    supersedes: prev.log.id,
    stabilityAfter: res.card.stability,
    difficultyAfter: res.card.difficulty,
    scheduledDays: res.scheduledDays,
    updatedAt: now,
  };
  await db.transaction('rw', db.cards, db.reviewLogs, async () => {
    await db.cards.put(card);
    await db.reviewLogs.add(log);
    // きょうだいに映した復習も、訂正した評価で付け直す（レビュー前の状態から同じ時刻で）
    if (prev.siblingsBefore?.length) {
      const updates = siblingUpdates(prev.siblingsBefore, card, prev.before, rating, at, desiredRetention, now);
      if (updates.length) await db.cards.bulkPut(updates);
    }
  });
  return { card, log, before: prev.before, ...(prev.siblingsBefore ? { siblingsBefore: prev.siblingsBefore } : {}) };
}

/** 連続学習日数（午前 4 時区切り）。今日まだなら昨日までの連続を数える。 */
export function computeStreak(reviewTimes: number[], now = Date.now()): number {
  const days = new Set(reviewTimes.map((t) => dayStart(t)));
  const DAY = 24 * 3600 * 1000;
  let cursor = dayStart(now);
  if (!days.has(cursor)) cursor = dayStart(cursor - DAY / 2);
  let streak = 0;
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
    effectiveLogs(logs).map((l) => l.reviewedAt),
    now,
  );
}

export interface HomeStats {
  /** 今日これから出る復習（1 語義 1 問として数える） */
  due: number;
  /** 今日導入した新しい語義 */
  newToday: number;
  /** 今日解放した新しい出題形式 */
  unlockedToday: number;
  /** いま学習をはじめて出せるカードがあるか */
  canStudy: boolean;
  streak: number;
  words: number;
  answeredToday: number;
}

export async function getHomeStats(settings: Settings, now = Date.now(), opts: StreamOptions = {}): Promise<HomeStats> {
  const data = await loadStudyData(now);
  const allowListen = opts.allowListen ?? true;
  return {
    // 実際に出る数: 復習段階は 1 語義 1 問（形式は持ち回り）、選んでいない形式・今日ほかの形式に答えた語義は数えない
    due: countDue(data, settings, now, { ...opts, allowListen }),
    newToday: data.today.newSenses,
    unlockedToday: data.today.unlocked,
    canStudy: buildTodayQueue(data, settings, now, opts).length > 0,
    streak: await getStreak(now),
    words: data.words.size,
    answeredToday: data.today.answers,
  };
}

export interface PaceInputs {
  /** 未学習の語義（いまの学習段階の新しい英→日カード）の数 */
  unlearned: number;
  /** 直近 7 日（今日を除く）の 1 日あたりの復習の解答数 */
  reviewsPerDay: number;
}

/** 入試日からのペース提案（lib/pace.ts）に渡す数を読む */
export async function getPaceInputs(stage: Stage | undefined, now = Date.now()): Promise<PaceInputs> {
  const db = getDb();
  const start = dayStart(now);
  const days = 7;
  const [fresh, words, logs] = await Promise.all([
    db.cards.where('[state+mode]').equals([0, 'en2ja']).toArray(),
    listWords(),
    db.reviewLogs.where('reviewedAt').between(start - days * 86_400_000, start, true, false).toArray(),
  ]);
  const levels = STAGE_LEVELS[stage ?? 'all'];
  const levelOf = new Map(words.map((w) => [w.id, w.level]));
  const unlearned = fresh.filter((c) => {
    if (c.deleted || !levelOf.has(c.wordId)) return false; // 削除済みの語は数えない
    const lv = levelOf.get(c.wordId);
    // 自分で追加した語（レベルなし）はいつも含む（stageFilter と同じ）
    return !levels || !lv || levels.includes(lv);
  }).length;
  // 付け直しの行（supersedes）は同じ解答なので数えない
  const reviews = logs.filter((l) => !l.wasNew && !l.supersedes).length;
  return { unlearned, reviewsPerDay: reviews / days };
}

// ---------------- エクスポート / インポート ----------------

export interface ExportFile {
  app: 'tango-dojo';
  schema: 1 | 2 | 3;
  exportedAt: number;
  data: Record<SyncTable, unknown[]>;
}

export async function exportAll(): Promise<ExportFile> {
  const db = getDb();
  const data = {} as Record<SyncTable, unknown[]>;
  for (const t of SYNC_TABLES) data[t] = await db.table(t).toArray();
  return { app: 'tango-dojo', schema: 3, exportedAt: Date.now(), data };
}

/**
 * インポートは同期と同じ規則でマージする: 同じ id は updatedAt が新しい方を採用（LWW）。
 * ReviewLog は追記専用なので、無い id だけ追加する。schema 1（deleted が boolean）も受け付ける。
 */
export async function importAll(file: ExportFile): Promise<{ upserted: number }> {
  if (file?.app !== 'tango-dojo' || !file.data) throw new Error('単語道場のバックアップファイルではありません');
  const db = getDb();
  let upserted = 0;
  await db.transaction('rw', SYNC_TABLES.map((t) => db.table(t)), async () => {
    for (const t of SYNC_TABLES) {
      const rows = (file.data[t] ?? []) as { id: string; updatedAt: number; deleted?: unknown }[];
      const table = db.table(t);
      for (const raw of rows) {
        if (!raw || typeof raw.id !== 'string') continue;
        const r: Record<string, unknown> = { ...raw, deleted: raw.deleted ? 1 : 0 };
        if (t === 'cards' && typeof r.correctCount !== 'number') r.correctCount = 0;
        if (t === 'reviewLogs' && !r.variant) r.variant = 'standard';
        const cur = (await table.get(raw.id)) as { updatedAt: number } | undefined;
        if (t === 'reviewLogs' || t === 'testRuns' ? !cur : !cur || (raw.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
          await table.put(r);
          upserted++;
        }
      }
    }
  });
  return { upserted };
}
