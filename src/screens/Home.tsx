import { useEffect, useMemo, useRef, useState } from 'react';
import { STAGE_LABELS, type Sense, type Settings, type Stage, type Word } from '../db/types';
import { getHomeStats, listWords, liveSenses, type HomeStats } from '../db/repo';
import { getSavedSession, isPastNightCutoff, liveStarIds, pendingVerificationCount, type SavedSession, type SessionPlan } from '../db/extras';
import { searchWords } from '../lib/search';
import { WordEntry } from '../components/WordEntry';

export default function Home({
  settings,
  onStart,
  onSettings,
  onTriage,
  onTest,
  seeding = null,
}: {
  seeding?: { done: number; total: number } | null;
  settings: Settings;
  onStart: (plan: SessionPlan) => void;
  onSettings: (patch: Partial<Settings>) => void;
  onTriage: () => void;
  onTest: () => void;
}) {
  const [stats, setStats] = useState<HomeStats | null>(null);
  const [saved, setSaved] = useState<SavedSession | null>(null);
  const [stars, setStars] = useState(0);
  const [verify, setVerify] = useState(0);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<{ words: Word[]; byWord: Map<string, Sense[]> } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const night = isPastNightCutoff(settings);

  useEffect(() => {
    const eff = night ? { ...settings, dailyNewLimit: 0, dailyUnlockLimit: 0 } : settings;
    getHomeStats(eff).then(setStats);
    getSavedSession().then(setSaved);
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

  const total = stats ? stats.due + stats.newCount + stats.unlockCount : 0;
  const stage = settings.stage ?? 'all';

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

      {(() => {
        const doneToday = stats?.reviewedToday ?? 0;
        const frac = stats ? doneToday / Math.max(1, doneToday + total) : 0;
        const R = 88;
        const C = 2 * Math.PI * R;
        return (
          <section className="hero" aria-label="今日の学習">
            <div className="hero-ring">
              <svg viewBox="0 0 200 200" aria-hidden="true">
                <circle className="ring-track" cx="100" cy="100" r={R} />
                <circle className="ring-fill" cx="100" cy="100" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - frac)} />
              </svg>
              <div className="hero-center">
                <div className="hero-num">{stats ? total : '–'}</div>
                <div className="hero-label">{stats && total === 0 ? '今日は完了' : '今日の残り'}</div>
              </div>
            </div>
            <dl className="hero-break">
              <div>
                <dt>復習</dt>
                <dd>{stats?.due ?? '–'}</dd>
              </div>
              <div>
                <dt>新しい語義</dt>
                <dd>
                  {stats?.newCount ?? '–'}
                  {stats && stats.unlockCount > 0 && <span className="hero-plus">＋新形式 {stats.unlockCount}</span>}
                  {verify > 0 && <span className="hero-plus">＋確認 {verify}</span>}
                </dd>
              </div>
              <div>
                <dt>解答済み</dt>
                <dd>{stats?.reviewedToday ?? '–'}</dd>
              </div>
            </dl>
          </section>
        );
      })()}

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
          登録語数 {stats.words}・新しい語義 {settings.dailyNewLimit}/日・新形式 {settings.dailyUnlockLimit}/日
        </p>
      )}

      <div className="home-actions">
        {saved && (
          <button className="btn big resume" onClick={() => onStart({ kind: saved.kind, wordId: saved.wordId, resume: saved })}>
            続きから（残り {saved.queue.length}）
          </button>
        )}
        <div className="cta-row">
          <button className="btn primary cta" onClick={() => onStart({ kind: 'normal' })} disabled={!stats || total === 0}>
            <span className="cta-label">{stats && total === 0 ? '今日の学習は完了' : night ? '復習だけする' : '学習をはじめる'}</span>
            {stats && total > 0 && <span className="cta-sub">{total} 問</span>}
          </button>
          <button className="btn quick" onClick={() => onStart({ kind: 'quick' })} disabled={!stats || total === 0}>
            <span className="cta-label">10問</span>
            <span className="cta-sub">だけ</span>
          </button>
        </div>
        <div className="tile-row">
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
        </div>
      </div>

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
