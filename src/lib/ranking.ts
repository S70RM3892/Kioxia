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
}

export type RankingKey = 'week' | 'today' | 'accuracy';

export const RANKING_KEYS: { key: RankingKey; label: string }[] = [
  { key: 'week', label: '今週の解答数' },
  { key: 'today', label: '今日の解答数' },
  { key: 'accuracy', label: '正答率（今週 30 問以上のみ）' },
];

/** 正答率で並べるときに必要な今週の解答数 */
export const ACCURACY_MIN_ANSWERS = 30;
export const RANKING_LIMIT = 100;

export interface RankedRow extends RankingRow {
  /** 順位（同じ値は同じ順位: 1, 1, 3）。並べる対象外なら null */
  rank: number | null;
  /** 正答率（0〜1）。解答 0 なら null */
  accuracy: number | null;
}

export function accuracyOf(r: Pick<RankingRow, 'answers' | 'correct'>): number | null {
  return r.answers > 0 ? r.correct / r.answers : null;
}

function valueOf(r: RankingRow, key: RankingKey): number {
  if (key === 'today') return r.answers_today;
  if (key === 'accuracy') return accuracyOf(r) ?? -1;
  return r.answers;
}

function eligible(r: RankingRow, key: RankingKey): boolean {
  return key !== 'accuracy' || r.answers >= ACCURACY_MIN_ANSWERS;
}

/** 数値の列が文字列で届いても扱えるように揃える */
export function normalizeRow(r: Record<string, unknown>): RankingRow {
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return {
    user_id: String(r.user_id),
    name: String(r.name ?? ''),
    answers: n(r.answers),
    correct: n(r.correct),
    answers_today: n(r.answers_today),
    active_days: n(r.active_days),
  };
}

/**
 * 並べ替えて順位を付ける。自分の行が一覧に入らなければ pinned に入れて返す（一覧の下に固定表示）。
 * 同点は今週の解答数 → 名前の順。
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
    .sort((a, b) => valueOf(b, key) - valueOf(a, key) || b.answers - a.answers || a.name.localeCompare(b.name));
  const ranked: RankedRow[] = [];
  sorted.forEach((r, i) => {
    const prev = ranked[i - 1];
    const rank = prev && valueOf(sorted[i - 1], key) === valueOf(r, key) ? prev.rank : i + 1;
    ranked.push({ ...r, rank, accuracy: accuracyOf(r) });
  });
  const list = ranked.slice(0, limit);
  let pinned: RankedRow | null = null;
  if (ownId && !list.some((r) => r.user_id === ownId)) {
    const inRanked = ranked.find((r) => r.user_id === ownId);
    const own = byId.get(ownId);
    if (inRanked) pinned = inRanked;
    else if (own) pinned = { ...own, rank: null, accuracy: accuracyOf(own) };
  }
  return { list, pinned };
}
