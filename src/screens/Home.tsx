import { useEffect, useMemo, useRef, useState } from 'react';
import { quizModesOf, STAGE_LABELS, type Sense, type Settings, type Stage, type Word } from '../db/types';
import { getHomeStats, isReviewsOnlyLimit, listWords, liveSenses, type HomeStats } from '../db/repo';
import { daysUntilExam } from '../lib/pace';
import { isPastNightCutoff, liveStarIds, pendingVerificationCount, type SessionPlan } from '../db/extras';
import { speechSupported } from '../lib/speech';
import { searchWords } from '../lib/search';
import { WordEntry } from '../components/WordEntry';

/** 前に見せた「今日の解答」。学習から戻ったとき、増えた分を数え上げて見せる */
let lastShownAnswered: number | null = null;
/** 前に読んだ集計。戻ってきた瞬間に「–」へ戻さず、前の数字から続ける */
let lastStats: HomeStats | null = null;

function useCountUp(target: number | null): { value: number | null; bumped: boolean } {
  const [value, setValue] = useState<number | null>(target);
  const [bumped, setBumped] = useState(false);
  useEffect(() => {
    if (target === null) return;
    const from = lastShownAnswered ?? target;
    lastShownAnswered = target;
    if (from >= target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setValue(target);
      return;
    }
    setBumped(true);
    const t0 = performance.now();
    const dur = Math.min(900, 350 + (target - from) * 12);
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      setValue(Math.round(from + (target - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const off = window.setTimeout(() => setBumped(false), dur + 400);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(off);
    };
  }, [target]);
  return { value, bumped };
}

export default function Home({
  settings,
  onStart,
  onSettings,
  onTriage,
  onTest,
  onReading,
  onListen,
  onMuseum,
  onFeedback,
  seeding = null,
}: {
  seeding?: { done: number; total: number } | null;
  settings: Settings;
  onStart: (plan: SessionPlan) => void;
  onSettings: (patch: Partial<Settings>) => void;
  onTriage: () => void;
  onTest: () => void;
  onReading: () => void;
  onListen: () => void;
  onMuseum: () => void;
  onFeedback: () => void;
}) {
  const [stats, setStats] = useState<HomeStats | null>(lastStats);
  const [stars, setStars] = useState(0);
  const [verify, setVerify] = useState(0);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<{ words: Word[]; byWord: Map<string, Sense[]> } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const night = isPastNightCutoff(settings);

  useEffect(() => {
    getHomeStats(settings, Date.now(), { reviewsOnly: night, allowListen: speechSupported() && !settings.audioOnly && quizModesOf(settings).includes('listen') }).then((st) => {
      lastStats = st;
      setStats(st);
    });
    liveStarIds().then((s) => setStars(s.size));
    pendingVerificationCount().then(setVerify);
  }, [settings, night]);

  // 検索の索引は最初に入力したときに読む
  const loadIndex = async () => {
    if (index) return;
    const [words, senses] = await Promise.all([listWords(), liveSenses()]);
    const byWord = new Map<string, Sense[]>();
    for (const s of senses) {
      const a = byWord.get(s.wordId) ?? [];
      a.push(s);
      byWord.set(s.wordId, a);
    }
    for (const a of byWord.values()) a.sort((x, y) => x.order - y.order);
    setIndex({ words, byWord });
  };
  const hits = useMemo(() => (index && query.trim() ? searchWords(query, index.words, index.byWord, 12) : []), [index, query]);

  // どこからでも検索: "/" で検索欄へ
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const guide = settings.dailyNewLimit;
  // 1 日の目安 0 ＝復習だけ
  const reviewsOnly = night || isReviewsOnlyLimit(settings);
  const examDays = daysUntilExam(settings.examDate, Date.now());
  const stage = settings.stage ?? 'all';

  const count = useCountUp(stats ? stats.answeredToday : null);

  return (
    <div className="screen home">
      <div className="search">
        <input
          ref={searchRef}
          className="input search-input"
          type="search"
          inputMode="search"
          placeholder="単語をさがす（英語・日本語）"
          aria-label="単語をさがす"
          value={query}
          onFocus={() => void loadIndex()}
          onChange={(e) => {
            void loadIndex();
            setQuery(e.target.value);
          }}
        />
        {hits.length > 0 && (
          <ul className="search-results" role="listbox">
            {hits.map((h) => (
              <li key={h.word.id}>
                <button className="search-hit" onClick={() => setOpenId(h.word.id)}>
                  <span className="word-row-head">
                    {h.word.headword}
                    {h.word.level && <span className="level-chip">{h.word.level}</span>}
                  </span>
                  <span className="word-row-meaning">{h.meaning}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {index && query.trim() && hits.length === 0 && <p className="muted small">見つかりません</p>}
      </div>

      {night ? (
        <div className="night-note" role="note">
          <strong>今日はここまで</strong>
          <span className="muted small">夜の区切り（{settings.nightCutoff}）を過ぎました。新しい語は明日に。復習だけならできます。</span>
        </div>
      ) : null}

      {seeding && (
        <p className="seeding-note muted small" role="status">
          単語データを準備中（{seeding.done} / {seeding.total} 語）。準備できた語から学習できます。
        </p>
      )}

      <section className="hero" aria-label="今日の学習">
        <div className="hero-main">
          <div className="hero-label">今日の解答</div>
          <div className={count.bumped ? 'hero-num bump' : 'hero-num'}>{count.value ?? '–'}</div>
          {/* 今日の新しい語義 / 1 日の目安（目安を超えても満杯で止める） */}
          <div className="hero-bar" aria-hidden="true">
            <b style={{ transform: `scaleX(${stats ? Math.min(1, stats.newToday / Math.max(1, guide)) : 0})` }} />
          </div>
        </div>
        <dl className="hero-break">
          <div>
            <dt>復習</dt>
            <dd>{stats?.due ?? '–'}</dd>
          </div>
          <div>
            <dt>今日の新しい語義</dt>
            <dd>
              {stats ? `${stats.newToday} / ${guide}` : '–'}
              {verify > 0 && <span className="hero-plus">＋確認 {verify}</span>}
            </dd>
          </div>
          {stats && stats.streak > 0 && (
            <div>
              <dt>連続日数</dt>
              <dd>{stats.streak}</dd>
            </div>
          )}
        </dl>
      </section>

      <div className="segmented" role="radiogroup" aria-label="新しい語の範囲">
        {(Object.keys(STAGE_LABELS) as Stage[]).map((st) => (
          <button
            key={st}
            role="radio"
            aria-checked={stage === st}
            className={stage === st ? 'seg on' : 'seg'}
            onClick={() => onSettings({ stage: st })}
          >
            {STAGE_LABELS[st]}
          </button>
        ))}
      </div>

      {stats && (
        <p className="muted center small home-note">
          {/* 入試日を決めていれば残り日数を先頭に（過ぎたら出さない） */}
          {examDays !== null && examDays >= 0 && <strong>{examDays === 0 ? '今日が入試・' : `入試まであと ${examDays} 日・`}</strong>}
          登録語数 {stats.words}・1 日の目安:{' '}
          {isReviewsOnlyLimit(settings)
            ? '復習だけ'
            : `新しい語義 ${settings.dailyNewLimit}`}
        </p>
      )}

      <div className="home-actions">
        <div className="cta-row">
          <button className="btn primary cta" onClick={() => onStart({ kind: 'normal' })} disabled={!stats || !stats.canStudy}>
            <span className="cta-label">{stats && !stats.canStudy ? 'いま出せる問題はありません' : reviewsOnly ? '復習だけする' : '学習をはじめる'}</span>
            {stats && stats.canStudy && stats.due > 0 && <span className="cta-sub">復習 {stats.due}</span>}
          </button>
        </div>
        <div className="tile-row tiles-6">
          <button className="btn tile" onClick={() => onStart({ kind: 'starred' })} disabled={stars === 0}>
            <span className="tile-icon" aria-hidden>★</span>
            <span>スター{stars ? ` ${stars}` : ''}</span>
          </button>
          <button className="btn tile" onClick={onTriage} disabled={night}>
            <span className="tile-icon" aria-hidden>⇄</span>
            <span>仕分け</span>
          </button>
          <button className="btn tile" onClick={onTest}>
            <span className="tile-icon" aria-hidden>✓</span>
            <span>テスト</span>
          </button>
          <button className="btn tile" onClick={onReading}>
            <span className="tile-icon" aria-hidden>¶</span>
            <span>長文</span>
          </button>
          <button className="btn tile" onClick={onListen}>
            <span className="tile-icon" aria-hidden>♪</span>
            <span>聞き流し</span>
          </button>
          <button className="btn tile" onClick={onMuseum}>
            <span className="tile-icon" aria-hidden>√</span>
            <span>語源</span>
          </button>
        </div>
      </div>

      <button className="feedback-link" onClick={onFeedback}>
        意見・文句を送る
      </button>

      {openId && (
        <WordEntry
          wordId={openId}
          rate={settings.speechRate ?? 1}
          onClose={() => setOpenId(null)}
          onReview={(id) => {
            setOpenId(null);
            onStart({ kind: 'word', wordId: id });
          }}
        />
      )}
    </div>
  );
}
