/** ランキングの並べ替え（純粋関数） */

export interface RankingRow {
  user_id: string;
  name: string;
  /** 直近 7 日（日本時間、今日を含む）の解答数 */
  answers: number;
  correct: number;
  answers_today: number;
  /** 直近 7 日のうち解答した日数 */
  active_days: number;
  /**
   * 直近 7 日の復習（解答した時点でカードが New でなかった解答）の数と正答数。
   * 定着率のマイグレーション（20261207090000_ranking_retention）を当てる前のサーバーでは無い（undefined）。
   */
  review_answers?: number;
  review_correct?: number;
  /** 直近 7 日の日別の数（[日付, 解答, 正解, 復習, 復習の正解] の配列）。対応していないサーバーでは無い */
  days?: unknown;
}

export type RankingKey = 'week' | 'today' | 'correct' | 'accuracy' | 'retention';

/** 定着率の列が読めるサーバー用の並べ方 */
export const RANKING_KEYS: { key: RankingKey; label: string }[] = [
  { key: 'week', label: '解答数' },
  { key: 'today', label: '今日' },
  { key: 'correct', label: '正解数' },
  { key: 'retention', label: '定着率' },
];

/** 定着率の列が無い（古い）サーバー用の並べ方（従来どおり） */
export const LEGACY_RANKING_KEYS: { key: RankingKey; label: string }[] = [
  { key: 'week', label: '今週の解答数' },
  { key: 'today', label: '今日の解答数' },
  { key: 'accuracy', label: '正答率（今週 30 問以上のみ）' },
];

/** 使える並べ方。読んだ行に定着率の列があるかで決める */
export function rankingKeysFor(hasRetention: boolean): { key: RankingKey; label: string }[] {
  return hasRetention ? RANKING_KEYS : LEGACY_RANKING_KEYS;
}

/** 選んでいた並べ方が使えなければ、解答数に戻す */
export function usableKey(key: RankingKey, hasRetention: boolean): RankingKey {
  return rankingKeysFor(hasRetention).some((k) => k.key === key) ? key : 'week';
}

/** 正答率で並べるときに必要な今週の解答数 */
export const ACCURACY_MIN_ANSWERS = 30;
/**
 * 定着率で並べるときに必要な今週の復習の数。
 * これより少ないと数問の当たり外れで大きく動くので、順位を付けない（対象外として表示）。
 */
export const RETENTION_MIN_REVIEWS = 20;
export const RANKING_LIMIT = 100;

export interface RankedRow extends RankingRow {
  /** 順位（同じ値は同じ順位: 1, 1, 3）。並べる対象外なら null */
  rank: number | null;
  /** 正答率（0〜1）。解答 0 なら null */
  accuracy: number | null;
  /** 定着率（0〜1）。復習 0 か、サーバーに列が無ければ null */
  retention: number | null;
}

export function accuracyOf(r: Pick<RankingRow, 'answers' | 'correct'>): number | null {
  return r.answers > 0 ? r.correct / r.answers : null;
}

/** 定着率 = 直近 7 日の復習の正答率 */
export function retentionOf(r: Pick<RankingRow, 'review_answers' | 'review_correct'>): number | null {
  const n = r.review_answers ?? 0;
  return n > 0 ? Math.min(1, (r.review_correct ?? 0) / n) : null;
}

/** 読んだ行のどれかに定着率の列があるか（無ければ古いサーバーとみなして従来表示） */
export function hasRetentionColumns(rows: RankingRow[]): boolean {
  return rows.some((r) => r.review_answers !== undefined);
}

function valueOf(r: RankingRow, key: RankingKey): number {
  switch (key) {
    case 'today':
      return r.answers_today;
    case 'correct':
      return r.correct;
    case 'accuracy':
      return accuracyOf(r) ?? -1;
    case 'retention':
      return retentionOf(r) ?? -1;
    default:
      return r.answers;
  }
}

/** 同点のときの次の比べ方（定着率は復習の多い順、それ以外は今週の解答数） */
function tieBreak(r: RankingRow, key: RankingKey): number {
  return key === 'retention' ? (r.review_answers ?? 0) : r.answers;
}

export function eligible(r: RankingRow, key: RankingKey): boolean {
  if (key === 'accuracy') return r.answers >= ACCURACY_MIN_ANSWERS;
  if (key === 'retention') return (r.review_answers ?? 0) >= RETENTION_MIN_REVIEWS;
  return true;
}

/** 数値の列が文字列で届いても扱えるように揃える。復習の列は届いたときだけ持つ */
export function normalizeRow(r: Record<string, unknown>): RankingRow {
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const row: RankingRow = {
    user_id: String(r.user_id),
    name: String(r.name ?? ''),
    answers: n(r.answers),
    correct: n(r.correct),
    answers_today: n(r.answers_today),
    active_days: n(r.active_days),
  };
  if ('review_answers' in r) {
    row.review_answers = n(r.review_answers);
    row.review_correct = n(r.review_correct);
  }
  if ('days' in r) row.days = r.days;
  return row;
}

function ranked(r: RankingRow, rank: number | null): RankedRow {
  return { ...r, rank, accuracy: accuracyOf(r), retention: retentionOf(r) };
}

/**
 * 並べ替えて順位を付ける。自分の行が一覧に入らなければ pinned に入れて返す（一覧の下に固定表示）。
 * 同点は（定着率なら復習の数、それ以外は今週の解答数）→ 名前の順。
 * 正答率・定着率は数が少ない人を対象外にする（一覧に出さない。自分なら順位なしで固定表示）。
 */
export function rankRows(
  rows: RankingRow[],
  key: RankingKey,
  ownId: string | null,
  ownRow?: RankingRow | null,
  limit = RANKING_LIMIT,
): { list: RankedRow[]; pinned: RankedRow | null } {
  const byId = new Map<string, RankingRow>();
  for (const r of rows) byId.set(r.user_id, r);
  if (ownRow) byId.set(ownRow.user_id, ownRow);
  const all = [...byId.values()];
  const sorted = all
    .filter((r) => eligible(r, key))
    .sort(
      (a, b) =>
        valueOf(b, key) - valueOf(a, key) || tieBreak(b, key) - tieBreak(a, key) || a.name.localeCompare(b.name),
    );
  const out: RankedRow[] = [];
  sorted.forEach((r, i) => {
    const prev = out[i - 1];
    const rank = prev && valueOf(sorted[i - 1], key) === valueOf(r, key) ? prev.rank : i + 1;
    out.push(ranked(r, rank));
  });
  const list = out.slice(0, limit);
  let pinned: RankedRow | null = null;
  if (ownId && !list.some((r) => r.user_id === ownId)) {
    const inRanked = out.find((r) => r.user_id === ownId);
    const own = byId.get(ownId);
    if (inRanked) pinned = inRanked;
    else if (own) pinned = ranked(own, null);
  }
  return { list, pinned };
}

/** 列が無いときのエラーか（定着率のマイグレーションを当てる前のサーバー）。PostgREST は 42703 を返す */
export function isMissingColumnError(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  return e.code === '42703' || e.code === 'PGRST204' || /column .*(does not exist|not found)/i.test(e.message ?? '');
}
