/**
 * 統計画面（遅延読み込み）。
 */
import { useEffect, useMemo, useState } from 'react';
import { getDb } from '../db/db';
import { getSettings, loadStudyData } from '../db/repo';
import { measuredRetention, modelCurve, type RetentionBucket } from '../lib/curve';
import { weakestCards } from '../db/extras';
import { computeStats, MATURE_DAYS, RETENTION_LABELS, type PeriodStats, type RetentionKey, type Stats } from '../lib/stats';
import { ALL_STYLES, MODE_LABELS, STYLE_LABELS, type Card, type Sense, type Word } from '../db/types';
import { Columns, ForgettingCurve, Heatmap, Legend, Line, Meters, Ring, Stack } from '../components/Charts';
import type { AnswerStyle } from '../db/types';
import { SignatureObject } from '../components/SignatureObject';
import { signatureParams, type SignatureParams } from '../lib/signature';
import { effectiveLogs } from '../lib/logs';

const pct = (p: PeriodStats) => (p.accuracy === null ? '–' : `${Math.round(p.accuracy * 100)}%`);
const md = (t: number) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/** 当て推量で当たる割合（縦線で示す） */
const CHANCE: Partial<Record<AnswerStyle, number>> = { ja4: 0.25, kanji: 0.25, paraphrase: 0.25, emoji: 0.25, binary: 0.5, judge: 0.5 };

interface Weak {
  card: Card;
  word: Word;
  sense: Sense;
  misses: number;
}

export default function StatsScreen({ onStudyWeak }: { onStudyWeak: () => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [weak, setWeak] = useState<Weak[]>([]);
  const [measured, setMeasured] = useState<RetentionBucket[]>([]);
  const [target, setTarget] = useState(0.9);
  const [sig, setSig] = useState<SignatureParams | null>(null);
  const curve = useMemo(() => modelCurve(target, 60), [target]);

  useEffect(() => {
    (async () => {
      const db = getDb();
      const [logs, cards, data] = await Promise.all([db.reviewLogs.toArray(), db.cards.toArray(), loadStudyData()]);
      const st = computeStats(logs, cards);
      setStats(st);
      // 自分の形: ランキングと同じ作り（直近 7 日の日ごとの解答と正解、復習の正答率、固有の種）
      const week = st.daily.slice(-7);
      const since = week[0].day;
      const rv = effectiveLogs(logs).filter((l) => l.reviewedAt >= since && l.stateBefore !== 0);
      const sigOf = (seedId: string) =>
        signatureParams(
          { user_id: seedId, answers: st.week.reviews, correct: st.week.correct, review_answers: rv.length, review_correct: rv.filter((l) => l.correct).length },
          week.map((d) => ({ answers: d.reviews, correct: d.correct })),
        );
      setSig(sigOf('この端末'));
      // 同期している人は、ランキングで見えるのと同じ種（利用者 ID）に差し替える。待たずに進める
      void import('../sync/supabase')
        .then((m) => m.currentUser())
        .then((u) => u && setSig(sigOf(u.id)))
        .catch(() => undefined);
      setMeasured(measuredRetention(logs));
      setTarget((await getSettings()).desiredRetention);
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

  const acc = (p: PeriodStats) => (p.accuracy === null ? '–' : `${Math.round(p.accuracy * 100)}%`);
  const active = stats.calendar.filter((d) => d.reviews > 0).length;
  const peakHour = stats.byHour.reduce((best, h, i) => (h.reviews > stats.byHour[best].reviews ? i : best), 0);
  const lateNight = stats.byHour.reduce((a, h, i) => (i >= 23 || i < 5 ? a + h.reviews : a), 0);
  const dueSoon = stats.forecast.reduce((a, f) => a + f.due, 0);
  const lastLearned = stats.learned[stats.learned.length - 1];
  const gained = lastLearned.total - (stats.learned[0].total - stats.learned[0].added);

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
            <div className="stat-label">{label}</div>
            <div className="stat-num">{p.reviews}</div>
            <div className="stat-ring">
              <Ring ratio={p.accuracy} size={30} />
              <span>正答 {acc(p)}</span>
            </div>
          </div>
        ))}
      </div>

      {sig && stats.week.reviews > 0 && (
        <section className="my-signature">
          <div className="my-signature-stage">
            <SignatureObject params={sig} size={150} />
          </div>
          <div>
            <h3>自分の形</h3>
            <p className="chart-sub">直近 7 日の正誤から決まる。ランキングで他の人に見えるのと同じ形</p>
            <p className="muted small">太いトゲ＝日ごとの量、細いトゲ＝7 日の量、曲がり＝誤答、鮮やかさ＝定着率。回せる。</p>
          </div>
        </section>
      )}

      <section>
        <h3>毎日の解答</h3>
        <p className="chart-sub">過去 30 日・1 日ごとの回数</p>
        <Legend
          items={[
            { cls: 'k-main', label: '正解' },
            { cls: 'k-alt', label: '不正解' },
          ]}
        />
        <Columns
          label="過去 30 日の 1 日ごとの解答数（正解と不正解の積み上げ）"
          hint={`30 日で ${stats.month.reviews} 回。棒を押すとその日の数`}
          cols={stats.daily.map((d, i) => ({
            label: i === 29 ? '今日' : md(d.day),
            tick: i % 7 === 1 || i === 29,
            value: d.correct,
            extra: d.reviews - d.correct,
            mark: i === 29,
            readout: `${md(d.day)}　${d.reviews} 回（正解 ${d.correct}・不正解 ${d.reviews - d.correct}）`,
          }))}
        />
      </section>

      <section>
        <h3>正答率の動き</h3>
        <p className="chart-sub">過去 30 日・解答した日だけ</p>
        <Line
          label="過去 30 日の 1 日ごとの正答率"
          hint={`30 日の正答率 ${acc(stats.month)}。点を押すとその日の値`}
          yMax={100}
          unit="%"
          points={stats.daily.map((d, i) => ({
            label: i === 29 ? '今日' : md(d.day),
            tick: i % 7 === 1 || i === 29,
            value: d.reviews ? Math.round((d.correct / d.reviews) * 100) : null,
            readout: d.reviews ? `${md(d.day)}　${Math.round((d.correct / d.reviews) * 100)}%（${d.correct} / ${d.reviews}）` : `${md(d.day)}　解答なし`,
          }))}
        />
      </section>

      <section className="forgetting">
        <h3>忘却曲線</h3>
        <p className="chart-sub">覚えた語を思い出せる確率・正解し続けた場合（目標定着率 {Math.round(target * 100)}%）</p>
        <ForgettingCurve
          label="忘却曲線: 復習するたびに忘れにくくなる"
          hint={`復習は ${curve.segments.slice(1).map((s) => `${s.from} 日目`).join('・')}。点を押すと間隔`}
          segments={curve.segments}
          noReview={curve.noReview}
          days={curve.days}
          target={target}
        />
        <Legend
          items={[
            { cls: 'line', label: '復習した場合' },
            { cls: 'line ghost', label: '復習しなかった場合' },
          ]}
        />
        <h4 className="chart-h4">実際の記録</h4>
        <p className="chart-sub">前回の解答からの日数ごとの正答率。縦線は目標</p>
        {measured.some((b) => b.reviews > 0) ? (
          <Meters
            rows={measured
              .filter((b) => b.reviews > 0)
              .map((b) => ({
                label: b.label,
                ratio: b.accuracy,
                value: `${Math.round((b.accuracy ?? 0) * 100)}%`,
                sub: `${b.reviews} 回`,
                chance: target,
                chanceTitle: '目標定着率',
              }))}
          />
        ) : (
          <p className="muted small">復習の記録がまだありません。2 日目以降の復習から出ます。</p>
        )}
        <p className="muted small">
          棒が縦線の近くなら、予定どおりに覚えている。大きく下回る日数があれば、目標定着率を上げるか新しい語を減らす。
        </p>
      </section>

      <section>
        <h3>学習を始めた語義の累計</h3>
        <p className="chart-sub">過去 30 日・英→日で初めて解いた語義</p>
        <Line
          label="学習を始めた語義の累計（過去 30 日）"
          hint={`いま ${lastLearned.total} 語義。30 日で +${gained}`}
          area
          points={stats.learned.map((d, i) => ({
            label: i === 29 ? '今日' : md(d.day),
            tick: i % 7 === 1 || i === 29,
            value: d.total,
            readout: `${md(d.day)}　累計 ${d.total} 語義（この日 +${d.added}）`,
          }))}
        />
      </section>

      <section>
        <h3>続けた日</h3>
        <p className="chart-sub">過去 12 週・濃いほど解答が多い</p>
        <Heatmap
          hint={`${stats.calendar.length} 日のうち ${active} 日学習。マスを押すとその日の数`}
          days={stats.calendar.map((d) => ({ label: md(d.day), value: d.reviews, readout: `${md(d.day)}　${d.reviews} 回` }))}
        />
      </section>

      <section className="hours">
        <h3>学習した時刻</h3>
        <p className="chart-sub">過去 30 日・時刻ごとの解答数</p>
        <Columns
          height={130}
          label="時刻ごとの解答数（過去 30 日）"
          hint={
            stats.month.reviews === 0
              ? 'まだ記録がありません'
              : `いちばん多いのは ${peakHour} 時台${lateNight > 0 ? `。23〜5 時に ${lateNight} 回（睡眠を削っている）` : ''}`
          }
          cols={stats.byHour.map((h, i) => ({
            label: `${i}時`,
            tick: i % 6 === 0 || i === 23,
            value: h.reviews,
            mark: i >= 23 || i < 5,
            readout: `${i} 時台　${h.reviews} 回${h.reviews ? `（正答 ${Math.round((h.correct / h.reviews) * 100)}%）` : ''}`,
          }))}
        />
        <p className="muted small">色の違う棒は 23〜5 時。寝る直前に覚えた内容は残りやすいが、睡眠を削ると定着そのものが落ちる。</p>
      </section>

      <section>
        <h3>これからの復習</h3>
        <p className="chart-sub">今後 14 日・期日が来るカード（今日は超過分を含む）</p>
        <Columns
          height={130}
          label="今後 14 日の復習予定"
          hint={`14 日で ${dueSoon} 枚。今日は ${stats.forecast[0].due} 枚`}
          cols={stats.forecast.map((f, i) => ({
            label: i === 0 ? '今日' : md(f.day),
            tick: i % 4 === 0,
            value: f.due,
            mark: i === 0,
            readout: `${i === 0 ? '今日' : md(f.day)}　${f.due} 枚`,
          }))}
        />
      </section>

      <section>
        <h3>語義の状態</h3>
        <p className="chart-sub">英→日・全 {totalSenses} 語義</p>
        <Stack
          parts={[
            { label: '定着', value: m.mature, cls: 's4' },
            { label: '若い', value: m.young, cls: 's3' },
            { label: '学習中', value: m.learning, cls: 's2' },
            { label: '未学習', value: m.new, cls: 's1' },
          ]}
        />
        <p className="muted small">若い: 復習間隔 {MATURE_DAYS} 日未満、定着: {MATURE_DAYS} 日以上</p>
      </section>

      <section>
        <h3>形式ごとの定着率</h3>
        <p className="chart-sub">過去 30 日・復習での正答率</p>
        <Meters
          rows={(Object.keys(RETENTION_LABELS) as RetentionKey[]).map((k) => ({
            label: RETENTION_LABELS[k],
            ratio: stats.retention[k].accuracy,
            value: pct(stats.retention[k]),
            sub: `${stats.retention[k].reviews} 回`,
          }))}
        />
      </section>

      <section>
        <h3>回答方式ごとの正答率</h3>
        <p className="chart-sub">過去 30 日・英→日。縦線は当て推量で当たる割合</p>
        <Meters
          rows={ALL_STYLES.filter((st) => stats.byStyle[st].reviews > 0 || st === 'ja4').map((st) => ({
            label: STYLE_LABELS[st],
            ratio: stats.byStyle[st].accuracy,
            value: pct(stats.byStyle[st]),
            sub: `${stats.byStyle[st].reviews} 回`,
            chance: CHANCE[st],
          }))}
        />
        <p className="muted small">自己判定は自分でつけた結果なので、他と単純には比べられない。</p>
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
                  <span className="weak-text">
                    <strong>{w.word.headword}</strong> {w.sense.meaning}
                    <span className="muted small"> — {MODE_LABELS[w.card.mode]}</span>
                  </span>
                  <span className="weak-bar" aria-hidden>
                    <b style={{ width: `${(w.misses / Math.max(1, weak[0].misses)) * 100}%` }} />
                  </span>
                  <span className="weak-num">{w.misses} 回</span>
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
