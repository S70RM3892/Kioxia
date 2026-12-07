/**
 * ランキング（直近 7 日、日本時間）。名前と合言葉で入っている人どうしで見せ合う。
 * 数は同期済みの解答記録からサーバーで数えるので、読む前に同期する。自動で読み直さない。
 * supabase-js はサインイン済みで読むときだけ読み込む。
 */
import { Flame } from '../components/Flame';
import { SignatureObject } from '../components/SignatureObject';
import { daysOf, signatureParams } from '../lib/signature';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { hasStoredSession, requestSync } from '../sync/controller';
import {
  hasRetentionColumns,
  rankingKeysFor,
  rankRows,
  RETENTION_MIN_REVIEWS,
  usableKey,
  type RankedRow,
  type RankingKey,
  type RankingRow,
} from '../lib/ranking';

type Loaded = { rows: RankingRow[]; own: RankingRow | null; ownId: string; at: number };

function hm(t: number): string {
  const d = new Date(t);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function pct(v: number | null): string {
  return v === null ? '–' : `${Math.round(v * 100)}%`;
}

/** retention: 定着率の列があるサーバー（正答率の代わりに正解数と定着率を出す） */
function Row({ r, own, retention, onOpen }: { r: RankedRow; own: boolean; retention: boolean; onOpen: (r: RankedRow) => void }) {
  return (
    <tr
      className={`tappable ${own ? 'own' : ''}${r.rank && r.rank <= 3 ? ' top' : ''}`}
      aria-current={own ? 'true' : undefined}
      tabIndex={0}
      role="button"
      aria-label={`${r.name} の形を見る`}
      onClick={() => onOpen(r)}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen(r))}
    >
      <td className="num">{r.rank ?? '–'}</td>
      <td>
        {/* いまの並び順の上位 3 人は名前が燃える（1 位 = 強、2 位 = 中、3 位 = 弱） */}
        <Flame level={r.rank && r.rank <= 3 ? 4 - r.rank : 0}>{r.name}</Flame>
      </td>
      <td className="num">{r.answers}</td>
      {retention ? (
        <>
          <td className="num">{r.correct}</td>
          <td className="num" title={`復習 ${r.review_answers ?? 0} 問`}>
            {pct(r.retention)}
          </td>
        </>
      ) : (
        <td className="num">{pct(r.accuracy)}</td>
      )}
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
  const [opened, setOpened] = useState<RankedRow | null>(null);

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

  // 定着率の列が無い（マイグレーション前の）サーバーなら従来の並べ方・列に落とす
  const hasRetention = useMemo(() => (data ? hasRetentionColumns(data.own ? [...data.rows, data.own] : data.rows) : true), [data]);
  const keys = rankingKeysFor(hasRetention);
  const sortKey = usableKey(key, hasRetention);
  const ranked = useMemo(() => (data ? rankRows(data.rows, sortKey, data.ownId, data.own) : null), [data, sortKey]);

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
        {keys.map((k) => (
          <button key={k.key} role="radio" aria-checked={sortKey === k.key} className={sortKey === k.key ? 'seg on' : 'seg'} onClick={() => setKey(k.key)}>
            {k.label}
          </button>
        ))}
      </div>
      <p className="muted small">直近 7 日（日本時間、今日を含む）。数は同期した解答から数えるので、同期のあとに更新されます。</p>
      {hasRetention && (
        <p className="muted small">
          定着率: 復習（2 回目以降の出題）での正答率。覚えた語を覚えているかの目安です。今週の復習が {RETENTION_MIN_REVIEWS} 問以上の人だけ順位が付きます。
        </p>
      )}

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
            <p className="muted">{sortKey === 'retention' || sortKey === 'accuracy' ? '順位が付く人はまだいません。' : 'まだ誰もいません。'}</p>
          ) : (
            <table className="data-table ranking-table">
              <thead>
                <tr>
                  <th className="num">順位</th>
                  <th>名前</th>
                  <th className="num">今週</th>
                  {hasRetention ? (
                    <>
                      <th className="num">正解</th>
                      <th className="num">定着率</th>
                    </>
                  ) : (
                    <th className="num">正答率</th>
                  )}
                  <th className="num">今日</th>
                  <th className="num">日数</th>
                </tr>
              </thead>
              <tbody>
                {ranked.list.map((r) => (
                  <Row onOpen={setOpened} key={r.user_id} r={r} own={r.user_id === data!.ownId} retention={hasRetention} />
                ))}
              </tbody>
              {ranked.pinned && (
                <tfoot className="ranking-own">
                  <Row onOpen={setOpened} r={ranked.pinned} own retention={hasRetention} />
                </tfoot>
              )}
            </table>
          )}
          {sortKey === 'accuracy' && ranked.pinned && ranked.pinned.rank === null && (
            <p className="muted small">今週 30 問以上で正答率の順位が付きます。</p>
          )}
          {sortKey === 'retention' && ranked.pinned && ranked.pinned.rank === null && (
            <p className="muted small">
              今週の復習が {RETENTION_MIN_REVIEWS} 問以上で定着率の順位が付きます（いま {ranked.pinned.review_answers ?? 0} 問）。
            </p>
          )}
        </>
      )}

      <div className="row gap ranking-foot">
        {data && <span className="muted small">{hm(data.at)} に読み込み</span>}
        <button className="btn subtle" disabled={state === 'loading'} onClick={() => void load()}>
          {state === 'loading' && data ? '読み込み中…' : 'もう一度読み込む'}
        </button>
      </div>
      {opened && <SignatureSheet row={opened} onClose={() => setOpened(null)} />}
    </div>
  );
}

/** 行を押すと出る: その人の直近 7 日の正誤から作った 3D の物体 */
function SignatureSheet({ row, onClose }: { row: RankedRow; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const days = useMemo(() => daysOf(row.days), [row.days]);
  const params = useMemo(() => signatureParams(row, days), [row, days]);
  const max = Math.max(1, ...days.map((d) => d.answers));
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet signature" role="dialog" aria-modal="true" aria-label={`${row.name} の形`} onClick={(e) => e.stopPropagation()}>
        <h3 className="signature-name">{row.name}</h3>
        <p className="muted small center">直近 7 日の正誤から作った形。ドラッグで回せます</p>
        <div className="signature-stage">
          <SignatureObject params={params} />
        </div>
        <div className="signature-days" aria-label="日ごとの解答数と正答">
          {days.map((d, i) => (
            <span key={i} className="signature-day" title={`${d.answers} 問・正解 ${d.correct}`}>
              <i style={{ height: `${Math.max(4, (d.answers / max) * 100)}%` }}>
                <b style={{ height: d.answers ? `${(d.correct / d.answers) * 100}%` : 0 }} />
              </i>
              <em>{i === 6 ? '今日' : `${6 - i}日前`}</em>
            </span>
          ))}
        </div>
        <dl className="signature-legend">
          <dt>太いトゲ</dt>
          <dd>日ごとの解答数（7 本。解かなかった日は切り株）</dd>
          <dt>細いトゲ</dt>
          <dd>7 日の解答数（多いほど密に生える）</dd>
          <dt>曲がり</dt>
          <dd>正答率 {pct(row.accuracy)}（正確ならまっすぐ鋭く、誤答が多い日は曲がって不ぞろい）</dd>
          <dt>鮮やかさ</dt>
          <dd>定着率 {pct(row.retention ?? row.accuracy)}（低いほどくすむ）</dd>
          <dt>体つき</dt>
          <dd>色あい・トゲの角数と太さ・並び方・渦はその人固有</dd>
        </dl>
        <button className="btn big" onClick={onClose}>
          閉じる
        </button>
      </div>
    </div>
  );
}
