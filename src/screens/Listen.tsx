/**
 * 聞き流し: 見出し語 → 意味 → 見出し語 → 例文 … を音声だけで流し続ける復習。
 * 画面を見なくても進む（画面の消灯を防ぎ、ロック画面・イヤホンのボタンでも操作できるようにする）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Dexie from 'dexie';
import { getDb } from '../db/db';
import { listWords, liveSenses } from '../db/repo';
import { liveStarIds } from '../db/extras';
import type { Sense, Word } from '../db/types';
import { ExampleText } from '../components/ExampleText';
import { coreFor, loadCores } from '../lib/cores';
import { loadNotes, noteIn } from '../lib/notes';
import { dayStart } from '../lib/session';
import { cancelSpeech, speakAsync, speechSupported } from '../lib/speech';
import {
  buildPlaylist,
  countWords,
  explanationFor,
  LISTEN_RATES,
  LISTEN_SETS,
  listenSet,
  normalizeOptions,
  ORDER_LABELS,
  PAUSE_LABELS,
  PAUSE_MS,
  resumeIndex,
  SCOPE_LABELS,
  STEP_LABELS,
  STEP_ORDER,
  stepsFor,
  wordStart,
  type ListenContext,
  type ListenItem,
  type ListenOptions,
  type ListenOrder,
  type ListenPosition,
  type ListenScope,
  type ListenSetId,
  type PauseLength,
  type StepKind,
} from '../lib/listen';

const DAY_MS = 24 * 3600 * 1000;
const OPTIONS_KEY = 'listen-options';
const SET_KEY = 'listen-set';
const posKey = (id: ListenSetId) => `listen-pos-${id}`;

function readJson(key: string): unknown {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}
function writeJson(key: string, v: unknown): void {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* 保存できなくても流せる */
  }
}
function readPos(id: ListenSetId): ListenPosition {
  const v = readJson(posKey(id));
  return v && typeof v === 'object' ? (v as ListenPosition) : {};
}
function readSet(): ListenSetId {
  const v = readJson(SET_KEY);
  return LISTEN_SETS.some((s) => s.id === v) ? (v as ListenSetId) : 'kyotsu';
}

interface ListenData {
  words: Word[];
  sensesByWord: Map<string, Sense[]>;
  ctx: ListenContext;
  explain: (w: Word, senses: Sense[]) => string | undefined;
}

/** 単語・語義と、セットの絞り込みに使う学習の記録を読む */
async function loadListenData(now = Date.now()): Promise<ListenData> {
  const db = getDb();
  const [words, senses, starredWordIds, learnedCards, todayLogs, recentLogs, lapsed, notes, cores] = await Promise.all([
    listWords(),
    liveSenses(),
    liveStarIds(),
    db.cards.where('[state+due]').between([1, Dexie.minKey], [3, Dexie.maxKey], true, true).toArray(),
    db.reviewLogs.where('reviewedAt').aboveOrEqual(dayStart(now)).toArray(),
    db.reviewLogs.where('reviewedAt').aboveOrEqual(now - 30 * DAY_MS).toArray(),
    db.cards.where('lapses').above(0).toArray(),
    loadNotes().catch(() => null),
    loadCores().catch(() => null),
  ]);
  const sensesByWord = new Map<string, Sense[]>();
  for (const s of senses) {
    const a = sensesByWord.get(s.wordId) ?? [];
    a.push(s);
    sensesByWord.set(s.wordId, a);
  }
  for (const a of sensesByWord.values()) a.sort((x, y) => x.order - y.order);
  const ctx: ListenContext = {
    learnedWordIds: new Set(learnedCards.filter((c) => !c.deleted).map((c) => c.wordId)),
    todaySenseIds: new Set(todayLogs.filter((l) => !l.deleted).map((l) => l.senseId)),
    // 苦手: 忘れたことがある（lapses）か、この 30 日に間違えた語義
    weakSenseIds: new Set([...recentLogs.filter((l) => !l.deleted && !l.correct).map((l) => l.senseId), ...lapsed.filter((c) => !c.deleted).map((c) => c.senseId)]),
    starredWordIds,
  };
  const explain = (w: Word, ss: Sense[]) => explanationFor(noteIn(notes, w.headword), coreFor(cores, w, ss));
  return { words, sensesByWord, ctx, explain };
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, Math.max(0, ms)));
}

/** 声が無くて読み上げがすぐ失敗しても、読んだくらいの時間は表示を止めておく */
function fallbackMs(text: string, lang: string): number {
  return Math.min(3000, 500 + [...text].length * (lang === 'ja-JP' ? 90 : 45));
}

type WakeLockSentinelLike = { release: () => Promise<void> };

export default function Listen({ onExit }: { onExit: () => void }) {
  const supported = speechSupported();
  const [data, setData] = useState<ListenData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setId, setSetId] = useState<ListenSetId>(readSet);
  const [opts, setOpts] = useState<ListenOptions>(() => normalizeOptions(readJson(OPTIONS_KEY)));
  const [seed, setSeed] = useState<number>(() => readPos(readSet()).seed ?? 1);
  const [view, setView] = useState<'setup' | 'player'>('setup');
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState<StepKind | null>(null);
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    if (!supported) return;
    loadListenData().then(setData, (e) => setError(String(e)));
  }, [supported]);

  useEffect(() => writeJson(OPTIONS_KEY, opts), [opts]);
  useEffect(() => writeJson(SET_KEY, setId), [setId]);

  const makeItems = useCallback(
    (id: ListenSetId, o: ListenOptions, sd: number): ListenItem[] =>
      data ? buildPlaylist(id, data.words, data.sensesByWord, data.ctx, { scope: o.scope, order: o.order, seed: sd }, data.explain) : [],
    [data],
  );
  const items = useMemo(() => makeItems(setId, opts, seed), [makeItems, setId, opts.scope, opts.order, seed]);

  /** セットごとの語数（選ぶ前に見せる） */
  const counts = useMemo(() => {
    const m = new Map<ListenSetId, number>();
    if (!data) return m;
    for (const s of LISTEN_SETS) m.set(s.id, countWords(buildPlaylist(s.id, data.words, data.sensesByWord, data.ctx, { scope: opts.scope })));
    return m;
  }, [data, opts.scope]);

  // 再生の流れ（非同期のループ）。run の番号が変わったら古いループは止まる
  const runRef = useRef(0);
  const itemsRef = useRef<ListenItem[]>(items);
  const optsRef = useRef(opts);
  const setIdRef = useRef(setId);
  const seedRef = useRef(seed);
  const indexRef = useRef(index);
  const playingRef = useRef(false);
  itemsRef.current = items;
  optsRef.current = opts;
  setIdRef.current = setId;
  seedRef.current = seed;
  indexRef.current = index;

  const savePos = useCallback((i: number) => {
    const list = itemsRef.current;
    writeJson(posKey(setIdRef.current), { senseId: list[i]?.senseId, index: i, seed: seedRef.current } satisfies ListenPosition);
  }, []);

  const halt = useCallback(() => {
    runRef.current++;
    cancelSpeech();
    playingRef.current = false;
    setPlaying(false);
    setStep(null);
  }, []);

  const run = useCallback(
    async (start: number) => {
      const my = ++runRef.current;
      const alive = () => runRef.current === my;
      playingRef.current = true;
      setPlaying(true);
      setFinished(false);
      for (let i = start; i < itemsRef.current.length; i++) {
        const item = itemsRef.current[i];
        setIndex(i);
        indexRef.current = i;
        savePos(i);
        for (const st of stepsFor(item, optsRef.current.steps)) {
          if (!alive()) return;
          setStep(st.kind);
          const t0 = Date.now();
          const r = await speakAsync(st.text, { lang: st.lang, rate: st.lang === 'en-US' ? optsRef.current.rate : 1 });
          if (!alive()) return;
          if (r === 'error') await wait(fallbackMs(st.text, st.lang) - (Date.now() - t0));
          if (!alive()) return;
          await wait(PAUSE_MS[optsRef.current.pause].step);
        }
        if (!alive()) return;
        setStep(null);
        const p = PAUSE_MS[optsRef.current.pause];
        await wait(p.item - p.step);
      }
      if (!alive()) return;
      // 最後まで流した: 次はセットの先頭から
      playingRef.current = false;
      setPlaying(false);
      setStep(null);
      setFinished(true);
      writeJson(posKey(setIdRef.current), { seed: seedRef.current } satisfies ListenPosition);
    },
    [savePos],
  );

  // 画面を離れたら必ず止める
  useEffect(
    () => () => {
      runRef.current++;
      cancelSpeech();
    },
    [],
  );

  const start = (fromBeginning: boolean) => {
    let list = items;
    let at = fromBeginning ? 0 : resumeIndex(items, readPos(setId));
    if (fromBeginning && opts.order === 'shuffle') {
      // はじめから流すシャッフルは新しい順番で（押した操作の中で読み上げを始めるため、ここで作る）
      const sd = Math.floor(Math.random() * 2 ** 31) + 1;
      list = makeItems(setId, opts, sd);
      seedRef.current = sd;
      setSeed(sd);
      at = 0;
    }
    itemsRef.current = list;
    setView('player');
    setIndex(at);
    void run(at);
  };

  const finishedRef = useRef(finished);
  finishedRef.current = finished;
  const togglePlay = useCallback(() => {
    if (playingRef.current) {
      halt();
      return;
    }
    const list = itemsRef.current;
    if (!list.length) return;
    const at = indexRef.current >= list.length ? 0 : indexRef.current;
    void run(finishedRef.current ? 0 : at);
  }, [halt, run]);

  const jump = useCallback(
    (dir: -1 | 1) => {
      const list = itemsRef.current;
      if (!list.length) return;
      const wasPlaying = playingRef.current;
      runRef.current++;
      cancelSpeech();
      setStep(null);
      const target = wordStart(list, indexRef.current, dir);
      if (target >= list.length) {
        playingRef.current = false;
        setPlaying(false);
        setFinished(true);
        return;
      }
      setFinished(false);
      setIndex(target);
      indexRef.current = target;
      savePos(target);
      if (wasPlaying) void run(target);
    },
    [run, savePos],
  );

  // 再生中は画面を消さない（使えるブラウザだけ）
  useEffect(() => {
    if (!playing) return;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } };
    if (!nav.wakeLock) return;
    let lock: WakeLockSentinelLike | null = null;
    let alive = true;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      nav.wakeLock!.request('screen').then(
        (l) => {
          if (alive) lock = l;
          else void l.release().catch(() => {});
        },
        () => {},
      );
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => {});
    };
  }, [playing]);

  // ロック画面・イヤホンのボタン（Media Session）
  const current = items[Math.min(index, Math.max(0, items.length - 1))];
  useEffect(() => {
    const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;
    if (!ms) return;
    const handlers: [MediaSessionAction, () => void][] = [
      ['play', () => !playingRef.current && togglePlay()],
      ['pause', () => playingRef.current && togglePlay()],
      ['previoustrack', () => jump(-1)],
      ['nexttrack', () => jump(1)],
    ];
    for (const [a, h] of handlers) {
      try {
        ms.setActionHandler(a, h);
      } catch {
        /* その操作に対応していない */
      }
    }
    return () => {
      for (const [a] of handlers) {
        try {
          ms.setActionHandler(a, null);
        } catch {
          /* noop */
        }
      }
      try {
        ms.metadata = null;
        ms.playbackState = 'none';
      } catch {
        /* noop */
      }
    };
  }, [togglePlay, jump]);
  useEffect(() => {
    const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;
    if (!ms || view !== 'player') return;
    try {
      if (current && typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({ title: current.headword, artist: current.meaning, album: `聞き流し・${listenSet(setId).label}` });
      }
      ms.playbackState = playing ? 'playing' : 'paused';
    } catch {
      /* noop */
    }
  }, [current, playing, view, setId]);

  const chooseSet = (id: ListenSetId) => {
    halt();
    setSetId(id);
    setSeed(readPos(id).seed ?? 1);
    setFinished(false);
  };
  const patch = (p: Partial<ListenOptions>) => {
    // 範囲・順番が変わると一覧が変わるので止める
    if (p.scope !== undefined || p.order !== undefined) halt();
    setOpts((o) => ({ ...o, ...p, steps: { ...o.steps, ...p.steps } }));
  };

  const header = (
    <header className="study-bar">
      <button className="btn ghost" onClick={onExit} aria-label="聞き流しを閉じる">
        ✕
      </button>
      <span className="mode-chip">聞き流し</span>
      {view === 'player' && (
        <button className="btn ghost small listen-back" onClick={() => (halt(), setView('setup'))}>
          セットを選ぶ
        </button>
      )}
    </header>
  );

  if (!supported) {
    return (
      <div className="study listen">
        {header}
        <div className="screen">
          <p className="warn">この端末・ブラウザでは音声の読み上げが使えないため、聞き流しはできません。</p>
          <p className="muted small">Safari・Chrome・Edge の新しい版で開いてください。</p>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="study listen">
        {header}
        <p className="error">読み込めませんでした: {error}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="study listen">
        {header}
        <div className="boot">読み込み中…</div>
      </div>
    );
  }

  const def = listenSet(setId);
  const words = countWords(items);
  const saved = readPos(setId);
  const resumeAt = resumeIndex(items, saved);

  const stepOptions = (
    <>
      <fieldset className="listen-opts">
        <legend className="small muted">読むもの</legend>
        {STEP_ORDER.map((k) => (
          <label key={k} className="toggle small">
            <input type="checkbox" checked={opts.steps[k]} onChange={(e) => patch({ steps: { [k]: e.target.checked } as Record<StepKind, boolean> })} />
            <span>
              {STEP_LABELS[k]}
              {k === 'note' && <span className="muted">（無ければ核のイメージ）</span>}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="listen-row">
        <span className="small muted">間</span>
        <div className="segmented" role="radiogroup" aria-label="間の長さ">
          {(Object.keys(PAUSE_LABELS) as PauseLength[]).map((p) => (
            <button key={p} role="radio" aria-checked={opts.pause === p} className={opts.pause === p ? 'seg on' : 'seg'} onClick={() => patch({ pause: p })}>
              {PAUSE_LABELS[p]}
            </button>
          ))}
        </div>
      </div>
      <div className="listen-row">
        <span className="small muted">英語の速さ</span>
        <div className="segmented" role="radiogroup" aria-label="英語の速さ">
          {LISTEN_RATES.map((r) => (
            <button key={r} role="radio" aria-checked={opts.rate === r} className={opts.rate === r ? 'seg on' : 'seg'} onClick={() => patch({ rate: r })}>
              {r.toFixed(1)}
            </button>
          ))}
        </div>
      </div>
    </>
  );

  if (view === 'setup') {
    return (
      <div className="study listen">
        {header}
        <div className="screen listen-setup">
          <p className="muted small">見出し語 → 意味 → 見出し語 → 例文 の順に読み上げて、自動で次の語へ進みます。画面を見なくても聞けます。</p>
          <div className="listen-sets" role="radiogroup" aria-label="セット">
            {LISTEN_SETS.map((s, i) => (
              <span key={s.id} className="listen-set-wrap">
                {i > 0 && LISTEN_SETS[i - 1].group !== s.group && <span className="listen-sep" aria-hidden="true" />}
                <button role="radio" aria-checked={setId === s.id} className={setId === s.id ? 'btn listen-set on' : 'btn listen-set'} onClick={() => chooseSet(s.id)}>
                  <span>{s.group === 'review' ? `まとめ: ${s.label}` : s.label}</span>
                  <span className="muted small">{counts.get(s.id) ?? 0} 語</span>
                </button>
              </span>
            ))}
          </div>
          {def.group !== 'review' && (
            <div className="listen-row">
              <span className="small muted">範囲</span>
              <div className="segmented" role="radiogroup" aria-label="範囲">
                {(Object.keys(SCOPE_LABELS) as ListenScope[]).map((sc) => (
                  <button key={sc} role="radio" aria-checked={opts.scope === sc} className={opts.scope === sc ? 'seg on' : 'seg'} onClick={() => patch({ scope: sc })}>
                    {SCOPE_LABELS[sc]}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="listen-row">
            <span className="small muted">順番</span>
            <div className="segmented" role="radiogroup" aria-label="順番">
              {(Object.keys(ORDER_LABELS) as ListenOrder[]).map((o) => (
                <button key={o} role="radio" aria-checked={opts.order === o} className={opts.order === o ? 'seg on' : 'seg'} onClick={() => patch({ order: o })}>
                  {ORDER_LABELS[o]}
                </button>
              ))}
            </div>
          </div>
          {stepOptions}
          <p className="listen-count" role="status">
            {def.label}: <strong>{words}</strong> 語（{items.length} 語義）
          </p>
          <div className="listen-start">
            {resumeAt > 0 && (
              <button className="btn primary big" onClick={() => start(false)}>
                続きから（{resumeAt + 1} / {items.length}）
              </button>
            )}
            <button className={resumeAt > 0 ? 'btn big' : 'btn primary big'} onClick={() => start(true)} disabled={!items.length}>
              {resumeAt > 0 ? 'はじめから' : '▶ 再生'}
            </button>
          </div>
          {!items.length && <p className="muted small">このセットにはまだ語がありません。</p>}
        </div>
      </div>
    );
  }

  const on = (k: StepKind | StepKind[]) => ((Array.isArray(k) ? k.includes(step as StepKind) : step === k) ? ' on' : '');
  return (
    <div className="study listen">
      {header}
      <div className="screen listen-player">
        <div className="listen-progress" aria-label="進み具合">
          <span>
            {Math.min(index + 1, items.length)} / {items.length}
          </span>
          <span className="muted small">{def.label}</span>
          <div className="hero-bar" aria-hidden="true">
            <b style={{ transform: `scaleX(${items.length ? Math.min(1, (index + (finished ? 1 : 0)) / items.length) : 0})` }} />
          </div>
        </div>
        {current && (
          <section className="listen-card" aria-live="polite">
            <div className={`listen-head${on(['head', 'head2'])}`}>{current.headword}</div>
            {current.senseCount > 1 && (
              <div className="muted small">
                語義 {current.senseNo} / {current.senseCount}
              </div>
            )}
            <div className={`listen-meaning${on('meaning')}`}>{current.meaning}</div>
            {current.exampleEn && (
              <div className={`listen-example${on('example')}`}>
                <ExampleText text={current.exampleEn} />
              </div>
            )}
            {current.exampleJa && opts.steps.exampleJa && <div className={`listen-example-ja muted${on('exampleJa')}`}>{current.exampleJa}</div>}
            {current.explanation && opts.steps.note && (
              <p className={`word-note${on('note')}`}>
                <span className="word-note-label">説明</span>
                {current.explanation}
              </p>
            )}
          </section>
        )}
        {finished && <p className="ok center" role="status">最後まで流しました</p>}
        <div className="listen-controls">
          <button className="btn big" onClick={() => jump(-1)} aria-label="前の語">
            ⏮
          </button>
          <button className="btn primary big listen-play" onClick={togglePlay} aria-label={playing ? '一時停止' : '再生'}>
            {playing ? '⏸' : '▶'}
          </button>
          <button className="btn big" onClick={() => jump(1)} aria-label="次の語">
            ⏭
          </button>
        </div>
        <details className="listen-more">
          <summary className="small muted">読むもの・間・速さ</summary>
          {stepOptions}
        </details>
      </div>
    </div>
  );
}
