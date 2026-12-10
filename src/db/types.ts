/**
 * データモデル。
 *
 * 同期対応のための共通規約（Phase 3 で Supabase 同期を追加する前提）:
 * - すべての同期対象レコードは UUID 文字列の `id`、最終更新時刻 `updatedAt`（ms）、
 *   論理削除フラグ `deleted` を持つ。物理削除はしない（墓石を残す）。
 * - 競合は `updatedAt` による Last-Write-Wins で解決できる形にしてある。
 * - ReviewLog は追記専用（更新・削除しない）。
 */

export type PartOfSpeech =
  | 'noun'
  | 'verb'
  | 'adjective'
  | 'adverb'
  | 'preposition'
  | 'conjunction'
  | 'phrase'
  | 'other';

export const POS_LABELS: Record<PartOfSpeech, string> = {
  noun: '名詞',
  verb: '動詞',
  adjective: '形容詞',
  adverb: '副詞',
  preposition: '前置詞',
  conjunction: '接続詞',
  phrase: '熟語',
  other: 'その他',
};

export const ALL_POS = Object.keys(POS_LABELS) as PartOfSpeech[];

/** CEFR レベル（CEFR-J Vocabulary Profile 1.5 / Octanove C1・C2 に基づく。リストにない語は推定） */
export type CefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
export const CEFR_LEVELS: CefrLevel[] = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

/** 学習段階（ホームで選ぶ新しい語の範囲） */
export type Stage = 'all' | 'kyotsu' | 'niji' | 'sainankan';
export const STAGE_LABELS: Record<Stage, string> = {
  all: 'すべて',
  kyotsu: '共テ',
  niji: '二次・難関',
  sainankan: '最難関',
};
/** その段階に含まれるレベル */
export const STAGE_LEVELS: Record<Stage, CefrLevel[] | null> = {
  all: null,
  kyotsu: ['A1', 'A2', 'B1'],
  niji: ['B2'],
  sainankan: ['C1', 'C2'],
};

/** 論理削除フラグ。IndexedDB は boolean を索引できないので 0/1 で持つ（v2 から）。 */
export type Tombstone = 0 | 1;

export interface SyncFields {
  id: string;
  updatedAt: number;
  deleted: Tombstone;
}

export interface Word extends SyncFields {
  /** 見出し。1 語とは限らない（熟語 "account for" など）。 */
  headword: string;
  /** 代表品詞。Sense 側に pos があればそちらを優先する。 */
  pos: PartOfSpeech;
  pronunciation?: string;
  /** 頻度順位（小さいほど高頻度）。誤答選択肢の近さ判定に使う。 */
  rank: number;
  /** CEFR レベル（組み込み語のみ。自分で追加した語は無し） */
  level?: CefrLevel;
  tags: string[];
  source: 'builtin' | 'user';
  /** 組み込み語をユーザーが編集したら 1。組み込みデータ更新時に上書きしない。 */
  userEdited?: 1;
  createdAt: number;
}

export interface Sense extends SyncFields {
  wordId: string;
  /** 単語内での表示順 */
  order: number;
  /** 品詞が単語の代表品詞と異なる場合のみ設定（例: sound の「健全な」は形容詞） */
  pos?: PartOfSpeech;
  /** 日本語の意味（1 つの語義） */
  meaning: string;
  /** 語法（例: deprive A of B） */
  usage?: string;
  /** 英語例文。対象語は {{ }} で囲む（例: "She {{addressed}} the audience."） */
  exampleEn?: string;
  exampleJa?: string;
  /** 基本の語義（高校 1 年生なら誰でも知っている）。出題せず、全語義表示で参考として出す */
  basic?: 1;
  /** 入試で問われにくい語義（well の「井戸」など）。出題はするが、ほかの語義を一巡した後に回す */
  late?: 1;
  // --- 回答方式のための補助データ（組み込み語のみ。src/data/extras/）。無ければその方式は使わない ---
  /** 意味の核を表す 1〜3 文字の漢字ラベル（1〜3 通り） */
  core?: string[];
  /** 核と対になる語（概念の二択の相手、1〜2 通り） */
  contrast?: string[];
  /** やさしい英語での言い換え（1〜2 通り） */
  paraphrase?: string[];
  /** 意味が通らない誤用の例文（対象語を {{ }} で囲む） */
  misuse?: string;
  /** 意味を表す絵文字 */
  emoji?: string;
  /**
   * 組み込み語の追加の例文（src/data/examples/）。exampleEn / exampleJa が 1 つ目で、これは 2 つ目以降。
   * 出題のたびに順番に別の例文を見せる。自分で追加した語は持たない（例文は exampleEn だけ）。
   */
  moreExamples?: { en: string; ja: string }[];
}

export type CardMode = 'en2ja' | 'ja2en' | 'cloze' | 'listen';

export const MODE_LABELS: Record<CardMode, string> = {
  en2ja: '英→日',
  ja2en: '日→英',
  cloze: '穴埋め',
  listen: 'リスニング',
};

/**
 * 語義ごとに作るカードの向き（cloze は例文にマークがあるときだけ）。
 * listen: 音声だけを聞いて意味を選ぶ。音声合成が使えない端末では出題しない。
 * en2ja 以外は、その語義の en2ja に正解した翌日以降に解放する。
 */
export const ALL_MODES: CardMode[] = ['en2ja', 'ja2en', 'cloze', 'listen'];

/** FSRS の State に対応（0=New,1=Learning,2=Review,3=Relearning） */
export type FsrsState = 0 | 1 | 2 | 3;

export interface Card extends SyncFields {
  senseId: string;
  wordId: string;
  mode: CardMode;
  // --- FSRS 状態（ts-fsrs の Card を平坦化し、日時は ms で保持） ---
  due: number;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: FsrsState;
  lastReview: number | null;
  /** 初めて正解した時刻。en2ja のこれが ja2en / cloze と次の語義の解放条件になる。 */
  firstCorrectAt: number | null;
  /** 正解回数（文脈で選ぶ問題の出題条件に使う） */
  correctCount: number;
  /**
   * 仕分け（スワイプ）の結果。新しい en2ja カードにだけ付く。
   * known: 「知ってる」と申告 → 確認問題に正解するまで信用しない（正解で長めの初回間隔）
   * unknown: 「知らない」と申告 → 通常の学習に入る（新規の中で優先）
   */
  triage?: 'known' | 'unknown';
  /** 自己判定で続けて「覚えてた」とした回数（規定回数に達したら次は選択式で確かめる） */
  selfStreak?: number;
  /** 二択以外の方式で正解したことがある（二択の正解だけでは長い間隔に進めない） */
  firm?: 1;
  /** 実際に出題して解答した最後の時刻（きょうだいから映した復習では変わらない）。出題形式の持ち回りに使う */
  shownAt?: number;
  /** この形式で間違えたまま。自分自身に正解するまで、きょうだいの復習を映さず、持ち回りでも代わりを立てない */
  recheck?: 1;
}

/**
 * 回答方式（en2ja カードの出し方）。どれも同じ en2ja カードの別の見せ方で、カードは増えない。
 * - ja4: 日本語の 4 択（従来）
 * - self: 自己判定（思い出して答えを見て、覚えてた／忘れてた）
 * - kanji: 漢字ラベルの 4 択
 * - binary: 概念の二択（核 vs 対）
 * - paraphrase: 英語の言い換えの 4 択
 * - judge: 成立判定 ○×（本物の例文か誤用か）
 * - emoji: 絵文字の 4 択
 */
export type AnswerStyle = 'ja4' | 'self' | 'kanji' | 'binary' | 'paraphrase' | 'judge' | 'emoji';
export const ALL_STYLES: AnswerStyle[] = ['ja4', 'self', 'kanji', 'binary', 'paraphrase', 'judge', 'emoji'];
export const STYLE_LABELS: Record<AnswerStyle, string> = {
  ja4: '日本語の4択',
  self: '自己判定',
  kanji: '漢字ラベル4択',
  binary: '概念の二択',
  paraphrase: '英語で言い換え',
  judge: '成立判定 ○×',
  emoji: '絵文字4択',
};
/** 当て推量で 50% 当たる方式 */
export const BINARY_STYLES: AnswerStyle[] = ['binary', 'judge'];

/** 1=Again 2=Hard 3=Good 4=Easy（ts-fsrs の Rating と同じ値） */
export type RatingValue = 1 | 2 | 3 | 4;

/**
 * 出題の種類。
 * - standard: 通常の 4 択
 * - context: 多義語の en2ja で、例文を見せ、同じ単語の他の語義を誤答に混ぜる「文脈で選ぶ」問題
 */
export type QuestionVariant = 'standard' | 'context';

/**
 * 追記専用。deleted は常に 0。
 * 解答直後に保存し、「難しかった」「簡単」で評価を変えたときは
 * supersedes に元の行の id を持つ新しい行を追加する（元の行は残す）。
 * 集計では supersedes で参照された行を除外する（effectiveLogs）。
 */
export interface ReviewLog extends SyncFields {
  cardId: string;
  senseId: string;
  wordId: string;
  mode: CardMode;
  reviewedAt: number;
  rating: RatingValue;
  responseMs: number;
  /** 選んだ選択肢の文字列 */
  chosen: string;
  correct: boolean;
  /** このレビューの時点でカードが New だったか（1 日の新規枚数カウント用） */
  wasNew: boolean;
  variant: QuestionVariant;
  /** 回答方式（無ければ ja4。en2ja 以外の向きは ja4 扱い） */
  style?: AnswerStyle;
  /** この行が置き換える（訂正する）行の id */
  supersedes?: string;
  // FSRS ログのスナップショット（将来のパラメータ最適化・統計用）
  stateBefore: FsrsState;
  stabilityAfter: number;
  difficultyAfter: number;
  scheduledDays: number;
}

export type Theme = 'dark' | 'light';

/** 設定はシングルトン（id 固定）。同期対象。 */
export interface Settings extends SyncFields {
  desiredRetention: number;
  /** 1 日に導入する新しい語義（新規 en2ja カード）の目安。学習はこの数で止まらない */
  dailyNewLimit: number;
  /** 1 日に解放する新しい出題形式（ja2en / cloze の新規カード）の目安。表示だけで、学習は止まらない */
  dailyUnlockLimit: number;
  recallFirst: boolean;
  theme: Theme;
  /** 出題時に見出し語を自動で読み上げる */
  autoPlay: boolean;
  /** 正解・不正解の効果音（スキンごとに音色が変わる）。未設定は切 */
  soundEffects?: boolean;
  /** 効果音の音量 0〜1。未設定は 0.6 */
  soundVolume?: number;
  /** リスニング問題を出さない（旧設定。いまは quizModes で決める。未設定の端末のために残す） */
  noListen?: boolean;
  /** 出す出題形式（未設定 = すべて）。日→英だけ、なども選べる */
  quizModes?: CardMode[];
  /** 読み上げの速さ（0.6〜1.4） */
  speechRate: number;
  /** 正解したら自動で次へ進むまでの時間（ms、0 で無効） */
  autoAdvanceMs: number;
  /** 正解したら結果を見せずにすぐ次の問題へ（autoAdvanceMs より優先） */
  instantNext?: boolean;
  /** 夜の区切り（"23:00" など、空なら無効）。過ぎたら新しいカードを勧めない */
  nightCutoff: string;
  /** 新しい語を出す範囲 */
  stage: Stage;
  /** 使う回答方式（複数可。カードに使えるものの中で順番に出す） */
  answerStyles: AnswerStyle[];
  /** 自己判定で続けて「覚えてた」とできる回数。超えたら次は選択式で確かめる */
  selfGradeLimit: number;
  /** 4 択の訳語を毎回 1 つだけ、順番に変えて見せる */
  rotateGlosses: boolean;
  /**
   * 発音のみ: 英→日の問題（どの回答方式でも）で見出し語と例文の対象語のつづりを隠し、音だけで出す。
   * 解答後につづりを見せる。音声が使えない端末では効かない。ON の間はリスニング問題を別には出さない
   */
  audioOnly: boolean;
  /** 見た目（スキン）。未設定なら theme から決める */
  skin?: Skin;
  /** 選択肢の並べ方 */
  choiceLayout?: ChoiceLayout;
  /** 学習の配分（未設定 = バランス） */
  studyMix?: StudyMix;
  /** 炎のエフェクト（連続正解・ランキング上位）を出す。未設定は出す */
  flames?: boolean;
  /** 不正解のとき画面を赤く光らせて大きく表示する（未設定は入） */
  wrongFlash?: boolean;
  /** 多義語で、同じ単語の別の意味を選択肢に並べる「文脈で選ぶ」問題を出す（既定は出さない） */
  contextQuestions?: boolean;
  /** 入試日（YYYY-MM-DD、端末の暦の日付）。1 日の量と目標定着率の提案、ホームの残り日数に使う。空・未設定なら使わない */
  examDate?: string;
}

/** 新しい語義と復習の配分 */
export type StudyMix = 'review' | 'balanced' | 'new';
export const MIX_LABELS: Record<StudyMix, string> = { review: '復習寄り', balanced: 'バランス', new: '新単語寄り' };
export const MIX_HELP: Record<StudyMix, string> = {
  review: '期日の来た復習を全部出してから、新しい語義を少しだけ（1 回に 3 語）。定着を固めたいとき・入試直前向き',
  balanced: '期日の来た復習を全部出してから、新しい語義を 10 語ずつ',
  new: '新しい語義から始めて、復習と 1 問ずつ交互に出す。復習は古い順に少しずつ消化する。語数を早く増やしたいとき向き。復習が溜まると忘れる語が増える',
};

export type Skin = 'mono' | 'bento' | 'glass';
export const SKIN_LABELS: Record<Skin, string> = { mono: 'モノ', bento: 'ベントー', glass: 'グラス' };
export const SKIN_HELP: Record<Skin, string> = {
  mono: '真っ黒の地に大きな文字と線だけ。夜向き',
  bento: '明るい地に白い角丸カード',
  glass: '暗い地にぼかした光と半透明の面',
};
export type ChoiceLayout = 'auto' | 'list' | 'grid' | 'row';
export const LAYOUT_LABELS: Record<ChoiceLayout, string> = { auto: 'おまかせ', list: '縦', grid: '2×2', row: '横' };
export function skinOf(s: { skin?: Skin; theme?: string }): Skin {
  return s.skin ?? (s.theme === 'light' ? 'bento' : 'mono');
}

export const SETTINGS_ID = 'settings';

export const DEFAULT_SETTINGS: Omit<Settings, 'updatedAt'> = {
  id: SETTINGS_ID,
  deleted: 0,
  desiredRetention: 0.9,
  dailyNewLimit: 20,
  dailyUnlockLimit: 20,
  recallFirst: true,
  theme: 'dark',
  autoPlay: true,
  speechRate: 0.9,
  autoAdvanceMs: 900,
  nightCutoff: '',
  stage: 'all',
  answerStyles: ['ja4'],
  selfGradeLimit: 3,
  rotateGlosses: true,
  audioOnly: false,
};

/** スター（ブックマーク）。id は単語 id。外すと deleted=1。 */
export interface Star extends SyncFields {
  createdAt: number;
}

export type TestKind = 'sudden-death' | 'twenty';

/** テストモードの結果（追記専用） */
export interface TestRun extends SyncFields {
  kind: TestKind;
  startedAt: number;
  finishedAt: number;
  /** 正解数 */
  score: number;
  /** 出題数 */
  total: number;
}

/** 端末ローカルのみのメタ情報（同期しない） */
export interface Meta {
  key: string;
  value: unknown;
}

/**
 * 長文読解の記録（端末ローカルのみ。同期しない＝SYNC_TABLES に入れない）。
 * flow: 流し読みを読み終えた記録、parse: 分解の記録。どちらも 1 回ごとに 1 行。
 */
export interface ReadingRun {
  id: string;
  passageId: string;
  kind: 'flow' | 'parse';
  startedAt: number;
  finishedAt: number;
  // ---- flow ----
  /** 本文の語数 */
  words?: number;
  /** 語/分 */
  wpm?: number;
  quizCorrect?: number;
  quizTotal?: number;
  /** わからなかった語（本文のままの形） */
  unknownWords?: string[];
  // ---- parse ----
  /** 分解した文の数 */
  sentences?: number;
  /** 分解の点数（文ごとの平均、0〜100） */
  parseScore?: number;
  /** 全文訳の自己採点（できた・惜しい・できなかった の数） */
  selfGrades?: { good: number; close: number; miss: number };
}

/** 設定で選んだ出題形式（未設定ならすべて。旧設定の「リスニングを出さない」も反映）。空にはならない */
export function quizModesOf(settings: Pick<Settings, 'quizModes' | 'noListen'>): CardMode[] {
  const base = settings.quizModes?.length ? ALL_MODES.filter((m) => settings.quizModes!.includes(m)) : ALL_MODES;
  const modes = settings.noListen ? base.filter((m) => m !== 'listen') : base;
  return modes.length ? modes : ['en2ja'];
}
