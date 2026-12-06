/**
 * ランキング（直近 7 日、日本時間）。名前と合言葉で入っている人どうしで見せ合う。
 * 数は同期済みの解答記録からサーバーで数えるので、読む前に同期する。自動で読み直さない。
 * supabase-js はサインイン済みで読むときだけ読み込む。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { hasStoredSession, requestSync } from '../sync/controller';
import { rankRows, RANKING_KEYS, type RankedRow, type RankingKey, type RankingRow } from '../lib/ranking';

type Loaded = { rows: RankingRow[]; own: RankingRow | null; ownId: string; at: number };

function hm(t: number): string {
  const d = new Date(t);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function pct(r: RankedRow): string {
  return r.accuracy === null ? '–' : `${Math.round(r.accuracy * 100)}%`;
}

function Row({ r, own }: { r: RankedRow; own: boolean }) {
  return (
    <tr className={own ? 'own' : undefined} aria-current={own ? 'true' : undefined}>
      <td className="num">{r.rank ?? '–'}</td>
      <td>{r.name}</td>
      <td className="num">{r.answers}</td>
      <td className="num">{pct(r)}</td>
      <td className="num">{r.answers_today}</td>
      <td className="num">{r.active_days}/7</td>
    </tr>
  );
}

export default function Ranking({ onOpenSync }: { onOpenSync: () => void }) {
  const signedIn = hasStoredSession();
  const [key, setKey] = useState<RankingKey>('week');
  const [data, setData] = useState<Loaded | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error' | 'signed-out'>(signedIn ? 'loading' : 'signed-out');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!hasStoredSession()) {
      setState('signed-out');
      return;
    }
    setState('loading');
    setError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError('オフラインです');
      setState('error');
      return;
    }
    try {
      // 手元の解答をサーバーに送ってから数える（同期の失敗は状態に残るだけで投げない）
      await requestSync('ranking');
      const { fetchRanking } = await import('../sync/supabase');
      const res = await fetchRanking();
      if (!res) {
        setState('signed-out');
        return;
      }
      setData({ ...res, at: Date.now() });
      setState('idle');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/failed to fetch|network|load failed/i.test(msg) ? '通信できませんでした' : msg);
      setState('error');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ranked = useMemo(() => (data ? rankRows(data.rows, key, data.ownId, data.own) : null), [data, key]);

  if (state === 'signed-out') {
    return (
      <div className="screen ranking">
        <h2>ランキング</h2>
        <p>ランキングは、名前と合言葉で入っている人どうしの直近 7 日の解答数です。</p>
        <p className="muted">設定の「同期」で名前と合言葉を決めると参加できます。</p>
        <button className="btn primary" onClick={onOpenSync}>
          名前と合言葉を決める
        </button>
      </div>
    );
  }

  return (
    <div className="screen ranking">
      <h2>ランキング</h2>
      <div className="segmented" role="radiogroup" aria-label="並べ方">
        {RANKING_KEYS.map((k) => (
          <button key={k.key} role="radio" aria-checked={key === k.key} className={key === k.key ? 'seg on' : 'seg'} onClick={() => setKey(k.key)}>
            {k.label}
          </button>
        ))}
      </div>
      <p className="muted small">直近 7 日（日本時間、今日を含む）。数は同期した解答から数えるので、同期のあとに更新されます。</p>

      {state === 'error' && (
        <div className="group" role="alert">
          <p className="error">ランキングを読めませんでした（{error}）。</p>
          <button className="btn" onClick={() => void load()}>
            もう一度
          </button>
        </div>
      )}

      {state === 'loading' && !data && <p className="muted">読み込み中…</p>}

      {ranked && (
        <>
          {ranked.list.length === 0 ? (
            <p className="muted">まだ誰もいません。</p>
          ) : (
            <table className="data-table ranking-table">
              <thead>
                <tr>
                  <th className="num">順位</th>
                  <th>名前</th>
                  <th className="num">今週</th>
                  <th className="num">正答率</th>
                  <th className="num">今日</th>
                  <th className="num">日数</th>
                </tr>
              </thead>
              <tbody>
                {ranked.list.map((r) => (
                  <Row key={r.user_id} r={r} own={r.user_id === data!.ownId} />
                ))}
              </tbody>
              {ranked.pinned && (
                <tfoot className="ranking-own">
                  <Row r={ranked.pinned} own />
                </tfoot>
              )}
            </table>
          )}
          {key === 'accuracy' && ranked.pinned && ranked.pinned.rank === null && (
            <p className="muted small">今週 30 問以上で正答率の順位が付きます。</p>
          )}
        </>
      )}

      <div className="row gap ranking-foot">
        {data && <span className="muted small">{hm(data.at)} に読み込み</span>}
        <button className="btn subtle" disabled={state === 'loading'} onClick={() => void load()}>
          {state === 'loading' && data ? '読み込み中…' : 'もう一度読み込む'}
        </button>
      </div>
    </div>
  );
}
