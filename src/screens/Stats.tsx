/**
 * 統計画面（遅延読み込み）。
 */
import { useEffect, useState } from 'react';
import { getDb } from '../db/db';
import { loadStudyData } from '../db/repo';
import { weakestCards } from '../db/extras';
import { computeStats, MATURE_DAYS, RETENTION_LABELS, type PeriodStats, type RetentionKey, type Stats } from '../lib/stats';
import { ALL_STYLES, MODE_LABELS, STYLE_LABELS, type Card, type Sense, type Word } from '../db/types';
import { BarChart } from '../components/BarChart';

const pct = (p: PeriodStats) => (p.accuracy === null ? '–' : `${Math.round(p.accuracy * 100)}%`);
const md = (t: number) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

interface Weak {
  card: Card;
  word: Word;
  sense: Sense;
  misses: number;
}

export default function StatsScreen({ onStudyWeak }: { onStudyWeak: () => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [weak, setWeak] = useState<Weak[]>([]);
  const [table, setTable] = useState(false);

  useEffect(() => {
    (async () => {
      const db = getDb();
      const [logs, cards, data] = await Promise.all([db.reviewLogs.toArray(), db.cards.toArray(), loadStudyData()]);
      setStats(computeStats(logs, cards));
      const w: Weak[] = [];
      const seen = new Set<string>();
      for (const c of await weakestCards(50, data)) {
        if (seen.has(c.senseId)) continue;
        seen.add(c.senseId);
        const word = data.words.get(c.wordId);
        const sense = data.senses.get(c.senseId);
        if (word && sense) w.push({ card: c, word, sense, misses: c.misses });
        if (w.length >= 10) break;
      }
      setWeak(w);
    })();
  }, []);

  if (!stats) return <div className="screen">読み込み中…</div>;
  const m = stats.maturity;
  const totalSenses = m.new + m.learning + m.young + m.mature;

  return (
    <div className="screen stats">
      <h2>統計</h2>

      <div className="stat-grid">
        {(
          [
            ['今日', stats.today],
            ['7 日', stats.week],
            ['30 日', stats.month],
          ] as const
        ).map(([label, p]) => (
          <div className="stat" key={label}>
            <div className="stat-num">{p.reviews}</div>
            <div className="stat-label">{label}の解答</div>
            <div className="stat-sub">正答率 {pct(p)}</div>
          </div>
        ))}
      </div>

      <section>
        <h3>1 日ごとの解答数（過去 30 日）</h3>
        <BarChart
          yLabel="解答数（回）"
          xLabel="日付"
          bars={stats.daily.map((d, i) => ({
            label: md(d.day),
            tick: i % 7 === 2 || i === 29,
            value: d.reviews,
            title: `${md(d.day)}: ${d.reviews} 回（正解 ${d.correct}）`,
          }))}
        />
      </section>

      <section>
        <h3>今後 14 日の復習予定</h3>
        <BarChart
          yLabel="期日が来るカード（枚）"
          xLabel="日付（左端は今日、期日超過分を含む）"
          bars={stats.forecast.map((f, i) => ({
            label: i === 0 ? '今日' : md(f.day),
            tick: i === 0 || i % 4 === 0 || i === 13,
            value: f.due,
            title: `${i === 0 ? '今日' : md(f.day)}: ${f.due} 枚`,
          }))}
        />
        <button className="btn ghost small" onClick={() => setTable((v) => !v)}>
          {table ? '表を閉じる' : '数値を表で見る'}
        </button>
        {table && (
          <table className="data-table">
            <thead>
              <tr>
                <th>日付</th>
                <th>復習予定</th>
              </tr>
            </thead>
            <tbody>
              {stats.forecast.map((f, i) => (
                <tr key={f.day}>
                  <td>{i === 0 ? '今日' : md(f.day)}</td>
                  <td>{f.due}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h3>形式ごとの定着率（過去 30 日の復習）</h3>
        <table className="data-table">
          <thead>
            <tr>
              <th>形式</th>
              <th>復習</th>
              <th>正答率</th>
            </tr>
          </thead>
          <tbody>
            {(Object.keys(RETENTION_LABELS) as RetentionKey[]).map((k) => (
              <tr key={k}>
                <td>{RETENTION_LABELS[k]}</td>
                <td>{stats.retention[k].reviews}</td>
                <td>{pct(stats.retention[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h3>回答方式ごとの正答率（英→日、過去 30 日）</h3>
        <table className="data-table">
          <thead>
            <tr>
              <th>回答方式</th>
              <th>解答</th>
              <th>正答率</th>
            </tr>
          </thead>
          <tbody>
            {ALL_STYLES.filter((st) => stats.byStyle[st].reviews > 0 || st === 'ja4').map((st) => (
              <tr key={st}>
                <td>{STYLE_LABELS[st]}</td>
                <td>{stats.byStyle[st].reviews}</td>
                <td>{pct(stats.byStyle[st])}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">二択・○× は当て推量でも半分は当たります。自己判定は自分でつけた結果です。</p>
      </section>

      <section>
        <h3>語義の状態（英→日）</h3>
        <div className="maturity" role="img" aria-label={`未学習 ${m.new}、学習中 ${m.learning}、若い ${m.young}、定着 ${m.mature}`}>
          {(
            [
              ['未学習', m.new, 'm-new'],
              ['学習中', m.learning, 'm-learning'],
              ['若い', m.young, 'm-young'],
              ['定着', m.mature, 'm-mature'],
            ] as const
          ).map(([label, n, cls]) => (
            <div key={label} className="maturity-row">
              <span className="maturity-label">{label}</span>
              <span className="maturity-track">
                <span className={`maturity-bar ${cls}`} style={{ width: `${totalSenses ? (n / totalSenses) * 100 : 0}%` }} />
              </span>
              <span className="maturity-num">{n}</span>
            </div>
          ))}
        </div>
        <p className="muted small">若い: 復習間隔 {MATURE_DAYS} 日未満、定着: {MATURE_DAYS} 日以上</p>
      </section>

      <section>
        <h3>苦手な語義（忘れた回数が多い順）</h3>
        {weak.length === 0 ? (
          <p className="muted small">まだありません。</p>
        ) : (
          <>
            <ol className="weak-list">
              {weak.map((w) => (
                <li key={w.sense.id}>
                  <strong>{w.word.headword}</strong> {w.sense.meaning}
                  <span className="muted small">
                    {' '}
                    — {MODE_LABELS[w.card.mode]}で {w.misses} 回まちがい
                  </span>
                </li>
              ))}
            </ol>
            <button className="btn primary" onClick={onStudyWeak}>
              苦手だけ復習
            </button>
          </>
        )}
      </section>
    </div>
  );
}
