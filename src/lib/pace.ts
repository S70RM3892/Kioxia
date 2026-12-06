/**
 * 入試日から逆算した学習ペースの提案（純粋関数）。
 *
 * 考え方（単純で説明できることを優先）:
 * 1. 新しい語義: 入試の FINISH_BEFORE_DAYS 日前までに、未学習の語義をすべて 1 回は学習し終える。
 *    1 日の目安 = ceil(未学習の語義数 ÷ その日までの日数)。残りの期間（直前期）は新しい語義を止めて復習だけにする。
 *    直前期に新しく入れた語は、入試までに間隔を空けた復習を数回しか受けられず定着しにくいため。
 * 2. 目標定着率（FSRS の request_retention）: 入試が遠いほど低め、近いほど高め。
 *    - 遠い（LONG_RANGE_DAYS 日より先）: 0.85。復習の量を抑えて新しい語を入れる余力を作る
 *      （FSRS の忘却曲線では、目標を 0.9 → 0.85 に下げると次の間隔がおおむね 1.5〜2 倍に延びる。
 *      忘れて解き直す回数は増えるが、全体の復習の回数は減る）。
 *    - 中間: 0.90（ts-fsrs の既定と同じ）。
 *    - 直前期（FINISH_BEFORE_DAYS 日以内）: 0.93。新しい語を止めた分の時間で、入試の日に思い出せる割合を上げる。
 * 3. 負荷: 1 日の解答数の見込み = 現在の 1 日の復習数 + 新しい語義 × NEW_SENSE_COST。
 *    見込みが HEAVY_ANSWERS を超えるときは、直前期以外なら目標定着率を 1 段下げる（復習を減らして新規の余地を作る）。
 *
 * 限界:
 * - 新しい語義 1 つあたりの解答数（NEW_SENSE_COST）は粗い定数。学習段階の繰り返し・日→英などの解放・忘れたときの
 *   やり直しを平均した目安で、人や語によって大きく違う。実際の復習量は FSRS の間隔と正答率で決まる。
 * - 未学習の語義は「いまの範囲（学習段階）の新しい英→日カードの数」で、入試に必要な語とは限らない。
 * - 目標定着率を変えて効くのは、次に解答したカードの次の間隔から。すでに決まった期日は動かない。
 * - 日数は端末の暦の日付で数える（学習日の区切り時刻は考えない）。
 */

export const FINISH_BEFORE_DAYS = 30;
export const LONG_RANGE_DAYS = 180;
export const NEW_SENSE_COST = 6;
export const HEAVY_ANSWERS = 300;
/** 設定画面の上限と同じ */
export const MAX_DAILY_NEW = 200;

export const RETENTION_LONG = 0.85;
export const RETENTION_MID = 0.9;
export const RETENTION_FINAL = 0.93;
export const RETENTION_FLOOR = 0.8;
export const RETENTION_STEP = 0.03;

export type PacePhase = 'long' | 'mid' | 'final';

export const PHASE_LABELS: Record<PacePhase, string> = {
  long: '長期',
  mid: '中期',
  final: '直前期',
};

export interface PaceInput {
  /** 入試日（YYYY-MM-DD） */
  examDate: string;
  /** 未学習の語義の数 */
  unlearned: number;
  /** 現在の 1 日あたりの復習の解答数（直近の平均） */
  reviewsPerDay: number;
  /** いま（ms）。日付は端末の暦で数える */
  now: number;
}

export interface PaceSuggestion {
  /** 入試まであと何日（今日が入試日なら 0） */
  daysLeft: number;
  phase: PacePhase;
  /** 1 日の新しい語義の目安 */
  dailyNew: number;
  /** 目標定着率（0〜1） */
  retention: number;
  /** 1 日の解答数の見込み */
  estimatedAnswers: number;
  /** 見込みが多いので目標定着率を下げた */
  heavy: boolean;
  /** 新しい語義を学習し終える目標日までの日数（直前期なら 0） */
  daysToFinish: number;
}

/** YYYY-MM-DD を端末の暦の日付として読む。形が違う・存在しない日付なら null */
export function parseExamDate(s: string | undefined | null): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((s ?? '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return { y, m: mo, d };
}

/** 入試まであと何日（端末の暦の日付で数える。今日なら 0、過ぎていれば負）。日付が読めなければ null */
export function daysUntilExam(examDate: string | undefined | null, now: number): number | null {
  const p = parseExamDate(examDate);
  if (!p) return null;
  const t = new Date(now);
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  const exam = new Date(p.y, p.m - 1, p.d);
  // 夏時間で 1 日が 23/25 時間になっても丸めで吸収する
  return Math.round((exam.getTime() - today.getTime()) / 86_400_000);
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * 入試日・未学習の語義数・現在の復習負荷から、1 日の新しい語義の目安と目標定着率を提案する。
 * 入試日が読めない・過ぎているなら null。
 */
export function suggestPace(input: PaceInput): PaceSuggestion | null {
  const daysLeft = daysUntilExam(input.examDate, input.now);
  if (daysLeft === null || daysLeft < 0) return null;
  const unlearned = Math.max(0, Math.floor(input.unlearned));
  const reviews = Math.max(0, input.reviewsPerDay);

  const daysToFinish = Math.max(0, daysLeft - FINISH_BEFORE_DAYS);
  const phase: PacePhase = daysToFinish === 0 ? 'final' : daysLeft > LONG_RANGE_DAYS ? 'long' : 'mid';
  const dailyNew = phase === 'final' || unlearned === 0 ? 0 : Math.min(MAX_DAILY_NEW, Math.ceil(unlearned / daysToFinish));

  let retention = phase === 'final' ? RETENTION_FINAL : phase === 'long' ? RETENTION_LONG : RETENTION_MID;
  const estimatedAnswers = Math.round(reviews + dailyNew * NEW_SENSE_COST);
  const heavy = phase !== 'final' && estimatedAnswers > HEAVY_ANSWERS;
  if (heavy) retention = Math.max(RETENTION_FLOOR, retention - RETENTION_STEP);

  return { daysLeft, phase, dailyNew, retention: round2(retention), estimatedAnswers, heavy, daysToFinish };
}
