/**
 * 長文読解。AI が文章を前から順に組み上げるのとは逆向きに、人間が文を読み解く練習。
 * - 流し読み: 完成した英文が意味のかたまり（チャンク）ごとに前から現れる。文の途中では戻れない。
 * - 分解: 1 文を自分で意味のかたまりに切り、模範と照合して、役割・かたまりごとの訳・全文訳を確かめる。
 * 本文は src/data/passages/（この画面を開いたときに読み込む）。記録は端末内のみ（同期しない）。
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from 'react';
import type { Settings } from '../db/types';
import { isPastNightCutoff } from '../db/extras';
import { matchUnknownWords, readingRecords, saveReadingRun, type PassageRecord, type UnknownWord } from '../db/reading';
import { loadPassages } from '../data/passages';
import {
  chunkBoundaries,
  countWords,
  passageSentences,
  passageWordCount,
  PASSAGE_LEVEL_LABELS,
  roleParts,
  ROLE_NAMES,
  tokenize,
  type Chunk,
  type Passage,
  type PassageLevel,
} from '../data/passageParse';
import { chunkDurationMs, scoreSegmentation, WPM_DEFAULT, WPM_MAX, WPM_MIN, wordsPerMinute, type GapMark, type SegmentationScore } from '../lib/reading';
import { StarButton } from '../components/StarButton';

type View = { kind: 'list' } | { kind: 'flow'; passage: Passage } | { kind: 'parse'; passage: Passage };

export default function Reading({
  settings,
  onExit,
  onStudyWord,
}: {
  settings: Settings;
  onExit: () => void;
  /** わからなかった語（収録語）をすぐ学習する */
  onStudyWord: (wordId: string) => void;
}) {
  const passages = useMemo(() => loadPassages(), []);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [records, setRecords] = useState<Map<string, PassageRecord>>(new Map());
  const refresh = useCallback(() => void readingRecords().then(setRecords), []);
  useEffect(refresh, [refresh]);

  const back = () => {
    refresh();
    setView({ kind: 'list' });
  };

  if (view.kind === 'flow')
    return <FlowReader key={view.passage.id} passage={view.passage} onBack={back} onParse={() => setView({ kind: 'parse', passage: view.passage })} onStudyWord={onStudyWord} />;
  if (view.kind === 'parse')
    return <ParseTrainer key={view.passage.id} passage={view.passage} onBack={back} onFlow={() => setView({ kind: 'flow', passage: view.passage })} />;
  return <PassageList passages={passages} records={records} settings={settings} onExit={onExit} onOpen={(passage, kind) => setView({ kind, passage })} />;
}

// ---------------- 一覧 ----------------

type LevelFilter = 'all' | PassageLevel;
const LEVEL_FILTERS: { id: LevelFilter; label: string }[] = [
  { id: 'all', label: 'すべて' },
  { id: 1, label: PASSAGE_LEVEL_LABELS[1] },
  { id: 2, label: PASSAGE_LEVEL_LABELS[2] },
  { id: 3, label: PASSAGE_LEVEL_LABELS[3] },
];
/** 一覧の絞り込みは画面を出入りしても覚えておく */
let lastFilter: LevelFilter = 'all';

function PassageList({
  passages,
  records,
  settings,
  onExit,
  onOpen,
}: {
  passages: Passage[];
  records: Map<string, PassageRecord>;
  settings: Settings;
  onExit: () => void;
  onOpen: (p: Passage, kind: 'flow' | 'parse') => void;
}) {
  const [filter, setFilterState] = useState<LevelFilter>(lastFilter);
  const setFilter = (f: LevelFilter) => {
    lastFilter = f;
    setFilterState(f);
  };
  const [confirm, setConfirm] = useState<{ passage: Passage; kind: 'flow' | 'parse' } | null>(null);
  const night = isPastNightCutoff(settings);
  const shown = passages.filter((p) => filter === 'all' || p.level === filter);

  const open = (passage: Passage, kind: 'flow' | 'parse') => {
    // 夜の区切りを過ぎていたら、新しい本を始める前に一言だけ注意する（止めはしない）
    if (night && !records.get(passage.id)?.started) setConfirm({ passage, kind });
    else onOpen(passage, kind);
  };

  return (
    <div className="study rd">
      <header className="study-bar">
        <button className="btn ghost" onClick={onExit} aria-label="長文読解を閉じる">
          ✕
        </button>
        <span className="mode-chip">長文</span>
      </header>
      <div className="rd-scroll screen">
        <div className="segmented" role="radiogroup" aria-label="難度">
          {LEVEL_FILTERS.map((f) => (
            <button key={f.id} role="radio" aria-checked={filter === f.id} className={filter === f.id ? 'seg on' : 'seg'} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <p className="muted small rd-lead">流し読み: かたまりごとに前から読む。分解: 1 文を自分で切って構造をつかむ。</p>
        <ul className="rd-list">
          {shown.map((p) => {
            const r = records.get(p.id);
            return (
              <li key={p.id} className="group rd-item">
                <div className="rd-item-head">
                  <strong className="rd-item-title">{p.title}</strong>
                  <span className="chip rd-level">{PASSAGE_LEVEL_LABELS[p.level]}</span>
                </div>
                <div className="muted small">
                  {p.field}・{passageWordCount(p)} 語
                </div>
                <div className="small rd-item-rec">
                  {r?.read ? <span className="ok">✓ 読了</span> : <span className="muted">未読</span>}
                  {r?.lastWpm !== undefined && <span>前回 {r.lastWpm} 語/分</span>}
                  {r?.lastQuiz && (
                    <span>
                      問題 {r.lastQuiz.correct}/{r.lastQuiz.total}
                    </span>
                  )}
                  {r?.lastParse !== undefined && <span>分解 {r.lastParse} 点</span>}
                </div>
                <div className="rd-item-actions">
                  <button className="btn primary" onClick={() => open(p, 'flow')}>
                    流し読み
                  </button>
                  <button className="btn" onClick={() => open(p, 'parse')}>
                    分解
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {confirm && (
        <div className="sheet-backdrop" onClick={() => setConfirm(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="夜の区切り" onClick={(e) => e.stopPropagation()}>
            <p>
              <strong>夜の区切り（{settings.nightCutoff}）を過ぎています</strong>
            </p>
            <p className="muted small">新しい本は明日にしてもかまいません。読むなら、疲れない範囲で。</p>
            <div className="sheet-actions rd-actions">
              <button className="btn" onClick={() => setConfirm(null)}>
                やめておく
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  const c = confirm;
                  setConfirm(null);
                  onOpen(c.passage, c.kind);
                }}
              >
                それでも読む
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- 流し読み ----------------

interface FlowChunk {
  chunk: Chunk;
  tokens: string[];
  words: number;
}

const WPM_KEY = 'reading-wpm';
const MODE_KEY = 'reading-advance';
const LONG_PRESS_MS = 450;

function readNumber(key: string, fallback: number): number {
  const v = Number(localStorage.getItem(key));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

type FlowPhase = 'ready' | 'reading' | 'paraEnd' | 'reread' | 'result' | 'quiz' | 'review';

function FlowReader({
  passage,
  onBack,
  onParse,
  onStudyWord,
}: {
  passage: Passage;
  onBack: () => void;
  onParse: () => void;
  onStudyWord: (wordId: string) => void;
}) {
  const paras = useMemo<FlowChunk[][]>(
    () =>
      passage.paragraphs.map((para) =>
        para.sentences.flatMap((s) => s.chunks.map((chunk) => ({ chunk, tokens: tokenize(chunk.en), words: countWords(chunk.en) }))),
      ),
    [passage],
  );
  const totalWords = useMemo(() => passageWordCount(passage), [passage]);
  const [phase, setPhase] = useState<FlowPhase>('ready');
  const [para, setPara] = useState(0);
  /** 今の段落で出ているかたまりの数（1〜） */
  const [pos, setPos] = useState(1);
  const [auto, setAuto] = useState(() => localStorage.getItem(MODE_KEY) === 'auto');
  const [wpm, setWpm] = useState(() => Math.min(WPM_MAX, Math.max(WPM_MIN, readNumber(WPM_KEY, WPM_DEFAULT))));
  const [paused, setPaused] = useState(false);
  /** わからなかった語: 「段落-かたまり-語」→ 本文の形 */
  const [unknown, setUnknown] = useState<Map<string, string>>(new Map());
  const [matched, setMatched] = useState<UnknownWord[] | null>(null);
  const [quizIdx, setQuizIdx] = useState(0);
  const [answers, setAnswers] = useState<boolean[]>([]);
  const [resultWpm, setResultWpm] = useState(0);

  // 読んでいる時間だけを測る（段落の終わり・読み返し・一時停止は数えない）
  const activeMs = useRef(0);
  const runningSince = useRef<number | null>(null);
  const startedAt = useRef(0);
  const startClock = () => {
    if (runningSince.current === null) runningSince.current = performance.now();
  };
  const stopClock = () => {
    if (runningSince.current !== null) activeMs.current += performance.now() - runningSince.current;
    runningSince.current = null;
  };

  useEffect(() => localStorage.setItem(WPM_KEY, String(wpm)), [wpm]);
  useEffect(() => localStorage.setItem(MODE_KEY, auto ? 'auto' : 'tap'), [auto]);

  const chunks = paras[para] ?? [];

  const advance = useCallback(() => {
    if (phase !== 'reading') return;
    if (pos < chunks.length) setPos(pos + 1);
    else {
      stopClock();
      setPhase('paraEnd');
    }
  }, [phase, pos, chunks.length]);

  // 自動: かたまりの語数に比例した時間で次へ
  useEffect(() => {
    if (phase !== 'reading' || !auto || paused) return;
    const t = window.setTimeout(advance, chunkDurationMs(chunks[pos - 1]?.words ?? 1, wpm));
    return () => window.clearTimeout(t);
  }, [phase, auto, paused, pos, wpm, chunks, advance]);

  // 一時停止中は時間を数えない
  useEffect(() => {
    if (phase !== 'reading') return;
    if (auto && paused) stopClock();
    else startClock();
  }, [phase, auto, paused]);

  // キーボード（PC で試すとき）: スペース・Enter・→ で次へ
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (phase === 'reading' && !auto && [' ', 'Enter', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        advance();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, auto, advance]);

  const start = () => {
    startedAt.current = Date.now();
    activeMs.current = 0;
    setPara(0);
    setPos(1);
    setPaused(false);
    setPhase('reading');
  };

  const nextPara = () => {
    if (para + 1 < paras.length) {
      setPara(para + 1);
      setPos(1);
      setPhase('reading');
    } else finishReading();
  };

  const finishReading = () => {
    stopClock();
    setResultWpm(wordsPerMinute(totalWords, activeMs.current));
    setPhase('result');
    void matchUnknownWords([...unknown.values()]).then(setMatched);
  };

  // ---- 長押しで「わからなかった語」に印 ----
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const toggleUnknown = (key: string, surface: string) => {
    setUnknown((m) => {
      const n = new Map(m);
      if (n.has(key)) n.delete(key);
      else n.set(key, surface);
      return n;
    });
    navigator.vibrate?.(12);
  };
  const wordHandlers = (key: string, surface: string) => ({
    onPointerDown: (e: RPointerEvent) => {
      suppressClick.current = false;
      const timer = window.setTimeout(() => {
        press.current = null;
        suppressClick.current = true;
        toggleUnknown(key, surface);
      }, LONG_PRESS_MS);
      press.current = { timer, x: e.clientX, y: e.clientY };
    },
    onPointerMove: (e: RPointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) {
        window.clearTimeout(p.timer);
        press.current = null;
      }
    },
    onPointerUp: () => {
      if (press.current) window.clearTimeout(press.current.timer);
      press.current = null;
    },
    onPointerCancel: () => {
      if (press.current) window.clearTimeout(press.current.timer);
      press.current = null;
    },
    onContextMenu: (e: RMouseEvent) => e.preventDefault(),
  });

  const onMainClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (!auto) advance();
  };

  const renderChunks = (list: FlowChunk[], shownCount: number, current: number | null) =>
    list.slice(0, shownCount).map((c, ci) => (
      <Fragment key={ci}>
        {ci > 0 && ' '}
        <span className={ci === current ? 'rd-chunk now' : current === null ? 'rd-chunk' : 'rd-chunk past'}>
          {c.tokens.map((t, ti) => {
            const key = `${para}-${ci}-${ti}`;
            return (
              <Fragment key={ti}>
                {ti > 0 && ' '}
                <span className={unknown.has(key) ? 'rd-w marked' : 'rd-w'} {...wordHandlers(key, t)}>
                  {t}
                </span>
              </Fragment>
            );
          })}
        </span>
      </Fragment>
    ));

  // ---- 読む前 ----
  if (phase === 'ready') {
    return (
      <div className="study rd">
        <FlowBar onBack={onBack} label="流し読み" />
        <div className="rd-scroll screen">
          <h2 className="rd-title">{passage.title}</h2>
          <p className="muted small">
            {passage.field}・{PASSAGE_LEVEL_LABELS[passage.level]}・{totalWords} 語
          </p>
          <ul className="rd-howto small">
            <li>英文が意味のかたまりごとに前から出てきます。文の途中では戻れません。</li>
            <li>段落の終わりで、その段落だけ読み返せます。</li>
            <li>わからない語は長押しで印を付けます（もう一度長押しで外す）。</li>
          </ul>
          <AdvanceControls auto={auto} setAuto={setAuto} wpm={wpm} setWpm={setWpm} />
        </div>
        <div className="dock rd-dock">
          <button className="btn primary big" onClick={start}>
            読みはじめる
          </button>
        </div>
      </div>
    );
  }

  // ---- 読んでいる・段落の終わり・読み返し ----
  if (phase === 'reading' || phase === 'paraEnd' || phase === 'reread') {
    const isLast = para + 1 >= paras.length;
    return (
      <div className="study rd">
        <FlowBar onBack={onBack} label="流し読み" note={`段落 ${para + 1} / ${paras.length}`} />
        <div
          className={phase === 'reading' && !auto ? 'rd-stage tappable' : 'rd-stage'}
          onClick={phase === 'reading' ? onMainClick : undefined}
          onPointerDown={(e) => {
            // 長押しのあとに click が来ない端末でも、次のタップを飲み込まない
            if (!(e.target as HTMLElement).closest('.rd-w')) suppressClick.current = false;
          }}
          aria-live={phase === 'reading' ? 'polite' : undefined}
        >
          <p className={phase === 'reread' ? 'rd-text reread' : 'rd-text'}>
            {phase === 'reading' ? renderChunks(chunks, pos, pos - 1) : renderChunks(chunks, chunks.length, phase === 'reread' ? null : -1)}
          </p>
          {unknown.size > 0 && <p className="muted small rd-marked-count">印 {unknown.size} 語</p>}
        </div>
        <div className="dock rd-dock">
          {phase === 'reading' &&
            (auto ? (
              <div className="rd-auto-row">
                <button className="btn" onClick={() => setPaused(!paused)} aria-pressed={paused}>
                  {paused ? '▶ 再開' : 'Ⅱ 一時停止'}
                </button>
                <WpmStepper wpm={wpm} setWpm={setWpm} />
              </div>
            ) : (
              <button className="btn primary big" onClick={advance}>
                次へ
              </button>
            ))}
          {phase === 'paraEnd' && (
            <div className="rd-actions">
              <button className="btn" onClick={() => setPhase('reread')}>
                この段落を読み返す
              </button>
              <button className="btn primary" onClick={nextPara}>
                {isLast ? '読み終えた' : '次の段落へ'}
              </button>
            </div>
          )}
          {phase === 'reread' && (
            <button className="btn primary big" onClick={nextPara}>
              {isLast ? '読み終えた' : '次の段落へ'}
            </button>
          )}
        </div>
      </div>
    );
  }

  // ---- 読み終わり: 速さとわからなかった語 ----
  if (phase === 'result') {
    return (
      <div className="study rd">
        <FlowBar onBack={onBack} label="流し読み" />
        <div className="rd-scroll screen">
          <section className="rd-result" aria-live="polite">
            <div className="rd-big">
              {resultWpm}
              <span className="muted small"> 語/分</span>
            </div>
            <p className="muted small">
              {totalWords} 語・{fmtDuration(activeMs.current)}（段落の終わりと一時停止の時間は除く）
            </p>
          </section>
          <UnknownList items={matched} count={unknown.size} />
        </div>
        <div className="dock rd-dock">
          <button className="btn primary big" onClick={() => setPhase('quiz')}>
            確認問題へ（{passage.quiz.length} 問）
          </button>
        </div>
      </div>
    );
  }

  // ---- 確認問題 ----
  if (phase === 'quiz') {
    const q = passage.quiz[quizIdx];
    const answered = answers.length > quizIdx;
    const chosen = answers[quizIdx];
    const answer = (v: boolean) => {
      if (answered) return;
      setAnswers([...answers, v]);
    };
    const next = () => {
      if (quizIdx + 1 < passage.quiz.length) setQuizIdx(quizIdx + 1);
      else {
        const correct = passage.quiz.filter((qq, i) => answers[i] === qq.answer).length;
        void saveReadingRun({
          passageId: passage.id,
          kind: 'flow',
          startedAt: startedAt.current,
          finishedAt: Date.now(),
          words: totalWords,
          wpm: resultWpm,
          quizCorrect: correct,
          quizTotal: passage.quiz.length,
          unknownWords: [...new Set(unknown.values())],
        });
        setPhase('review');
      }
    };
    return (
      <div className="study rd">
        <FlowBar onBack={onBack} label="確認問題" note={`${quizIdx + 1} / ${passage.quiz.length}`} />
        <div className="rd-scroll screen">
          <p className="muted small">本文の内容に合っているか。</p>
          <p className="rd-quiz-q">{q.statement}</p>
          {answered && (
            <div className={chosen === q.answer ? 'rd-verdict ok' : 'rd-verdict ng'} role="status">
              <strong>{chosen === q.answer ? '○ 正解' : '× 不正解'}</strong>（正しくは「{q.answer ? '合う' : '合わない'}」）
              <div className="small">{q.explanation}</div>
            </div>
          )}
        </div>
        <div className="dock rd-dock">
          {answered ? (
            <button className="btn primary big" onClick={next}>
              {quizIdx + 1 < passage.quiz.length ? '次の問題' : '文ごとの訳を見る'}
            </button>
          ) : (
            <div className="rd-actions">
              <button className="btn big" onClick={() => answer(true)}>
                合う
              </button>
              <button className="btn big" onClick={() => answer(false)}>
                合わない
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---- 文ごとの訳 ----
  const correct = passage.quiz.filter((q, i) => answers[i] === q.answer).length;
  return (
    <div className="study rd">
      <FlowBar onBack={onBack} label="流し読み" />
      <div className="rd-scroll screen">
        <p className="small">
          {resultWpm} 語/分・確認問題 {correct}/{passage.quiz.length}
        </p>
        {passage.paragraphs.map((p, pi) => (
          <section key={pi} className="group rd-review-para" aria-label={`段落 ${pi + 1}`}>
            {p.sentences.map((s, si) => (
              <div key={si} className="rd-review-s">
                <p className="rd-review-en">{s.en}</p>
                <p className="muted small">{s.ja}</p>
              </div>
            ))}
          </section>
        ))}
        <UnknownList items={matched} count={unknown.size} onStudyWord={onStudyWord} />
      </div>
      <div className="dock rd-dock">
        <div className="rd-actions">
          <button className="btn" onClick={onBack}>
            一覧へ
          </button>
          <button className="btn primary" onClick={onParse}>
            この本を分解する
          </button>
        </div>
      </div>
    </div>
  );
}

function FlowBar({ onBack, label, note }: { onBack: () => void; label: string; note?: string }) {
  return (
    <header className="study-bar">
      <button className="btn ghost" onClick={onBack} aria-label="一覧へ戻る">
        ✕
      </button>
      <span className="mode-chip">{label}</span>
      {note && <span className="muted small">{note}</span>}
    </header>
  );
}

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

function WpmStepper({ wpm, setWpm }: { wpm: number; setWpm: (n: number) => void }) {
  return (
    <div className="rd-wpm" role="group" aria-label="自動の速さ">
      <button className="btn" onClick={() => setWpm(Math.max(WPM_MIN, wpm - 10))} aria-label="遅くする" disabled={wpm <= WPM_MIN}>
        −
      </button>
      <span className="rd-wpm-num">
        {wpm}
        <span className="muted small"> 語/分</span>
      </span>
      <button className="btn" onClick={() => setWpm(Math.min(WPM_MAX, wpm + 10))} aria-label="速くする" disabled={wpm >= WPM_MAX}>
        ＋
      </button>
    </div>
  );
}

function AdvanceControls({ auto, setAuto, wpm, setWpm }: { auto: boolean; setAuto: (v: boolean) => void; wpm: number; setWpm: (n: number) => void }) {
  return (
    <div className="group rd-advance">
      <div className="segmented rd-seg2" role="radiogroup" aria-label="進め方">
        <button role="radio" aria-checked={!auto} className={!auto ? 'seg on' : 'seg'} onClick={() => setAuto(false)}>
          タップで次へ
        </button>
        <button role="radio" aria-checked={auto} className={auto ? 'seg on' : 'seg'} onClick={() => setAuto(true)}>
          自動
        </button>
      </div>
      {auto ? (
        <>
          <WpmStepper wpm={wpm} setWpm={setWpm} />
          <p className="muted small">かたまりの語数に比例した時間で次に進みます。</p>
        </>
      ) : (
        <p className="muted small">画面か「次へ」をタップすると、次のかたまりが出ます。</p>
      )}
    </div>
  );
}

function UnknownList({ items, count, onStudyWord }: { items: UnknownWord[] | null; count: number; onStudyWord?: (wordId: string) => void }) {
  if (count === 0) return <p className="muted small">わからなかった語の印はありません。</p>;
  return (
    <section className="group rd-unknown" aria-label="わからなかった語">
      <h3>わからなかった語</h3>
      {!items ? (
        <p className="muted small">照合中…</p>
      ) : (
        <ul className="rd-unknown-list">
          {items.map((u) => (
            <li key={u.word?.id ?? u.surface}>
              <span className="rd-unknown-surface">{u.surface.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '')}</span>
              {u.word ? (
                <>
                  <span className="muted small">{u.word.headword}</span>
                  <span className="rd-unknown-ops">
                    <StarButton wordId={u.word.id} />
                    {onStudyWord && (
                      <button className="btn subtle" onClick={() => onStudyWord(u.word!.id)}>
                        学習
                      </button>
                    )}
                  </span>
                </>
              ) : (
                <span className="muted small">収録語にありません</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">★ を付けた語は、ホームの「スター」で復習できます。</p>
    </section>
  );
}

// ---------------- 分解 ----------------

type ParsePhase = 'cut' | 'checked' | 'revealed' | 'done';
type SelfGrade = 'good' | 'close' | 'miss';
const SELF_LABELS: Record<SelfGrade, string> = { good: 'できた', close: '惜しい', miss: 'できなかった' };
const GAP_SYMBOL: Record<GapMark, string> = { hit: '✓', extra: '×', missed: '＋', none: '' };

/** 役割の表示（"接sv" → "接 s v"） */
function roleLabel(role: string): string {
  return roleParts(role).join(' ');
}
function roleTitle(role: string): string {
  return roleParts(role)
    .map((r) => `${ROLE_NAMES[r]}${r !== '接' && r === r.toLowerCase() ? '（節の中）' : ''}`)
    .join('・');
}

function ParseTrainer({ passage, onBack, onFlow }: { passage: Passage; onBack: () => void; onFlow: () => void }) {
  const sentences = useMemo(() => passageSentences(passage), [passage]);
  const [idx, setIdx] = useState(0);
  const [cuts, setCuts] = useState<Set<number>>(new Set());
  const [phase, setPhase] = useState<ParsePhase>('cut');
  const [result, setResult] = useState<SegmentationScore | null>(null);
  const [done, setDone] = useState<{ score: number; grade: SelfGrade }[]>([]);
  const startedAt = useRef(Date.now());
  const saved = useRef(false);

  const s = sentences[idx];
  const tokens = useMemo(() => tokenize(s.en), [s]);
  const model = useMemo(() => chunkBoundaries(s), [s]);

  const toggle = (i: number) => {
    if (phase !== 'cut') return;
    setCuts((c) => {
      const n = new Set(c);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  };

  const check = () => {
    setResult(scoreSegmentation(cuts, model, tokens.length));
    setPhase('checked');
  };

  const finish = (list: { score: number; grade: SelfGrade }[]) => {
    if (!saved.current && list.length) {
      saved.current = true;
      const count = (g: SelfGrade) => list.filter((d) => d.grade === g).length;
      void saveReadingRun({
        passageId: passage.id,
        kind: 'parse',
        startedAt: startedAt.current,
        finishedAt: Date.now(),
        sentences: list.length,
        parseScore: Math.round(list.reduce((n, d) => n + d.score, 0) / list.length),
        selfGrades: { good: count('good'), close: count('close'), miss: count('miss') },
      });
    }
    setPhase('done');
  };

  const grade = (g: SelfGrade) => {
    const list = [...done, { score: result?.score ?? 0, grade: g }];
    setDone(list);
    if (idx + 1 < sentences.length) {
      setIdx(idx + 1);
      setCuts(new Set());
      setResult(null);
      setPhase('cut');
    } else finish(list);
  };

  if (phase === 'done') {
    const avg = done.length ? Math.round(done.reduce((n, d) => n + d.score, 0) / done.length) : 0;
    const count = (g: SelfGrade) => done.filter((d) => d.grade === g).length;
    return (
      <div className="study rd">
        <FlowBar onBack={onBack} label="分解" />
        <div className="rd-scroll screen">
          <section className="rd-result" aria-live="polite">
            <div className="rd-big">
              {avg}
              <span className="muted small"> 点</span>
            </div>
            <p className="muted small">
              {done.length} 文（全 {sentences.length} 文）の切り方の平均
            </p>
          </section>
          <div className="group">
            <h3>全文訳の自己採点</h3>
            <p>
              {(Object.keys(SELF_LABELS) as SelfGrade[]).map((g) => (
                <span key={g} className="chip rd-grade-chip">
                  {SELF_LABELS[g]} {count(g)}
                </span>
              ))}
            </p>
          </div>
        </div>
        <div className="dock rd-dock">
          <div className="rd-actions">
            <button className="btn" onClick={onBack}>
              一覧へ
            </button>
            <button className="btn primary" onClick={onFlow}>
              流し読みする
            </button>
          </div>
        </div>
      </div>
    );
  }

  const gapState = (i: number): GapMark => (result ? result.gaps[i] : cuts.has(i) ? 'hit' : 'none');
  return (
    <div className="study rd">
      <FlowBar onBack={onBack} label="分解" note={`文 ${idx + 1} / ${sentences.length}`} />
      <div className="rd-scroll screen">
        <p className="muted small">
          {phase === 'cut' ? '単語と単語の間をタップして、意味のかたまりごとに「/」を入れる。' : '✓ 合っている　× 余計　＋ 足りない（ここで切る）'}
        </p>
        <div className={result ? 'rd-parse checked' : 'rd-parse'}>
          {tokens.map((t, i) => (
            <Fragment key={i}>
              {i > 0 && (
                <button
                  type="button"
                  className={`rd-gap ${result ? gapState(i) : cuts.has(i) ? 'on' : ''}`}
                  aria-pressed={phase === 'cut' ? cuts.has(i) : undefined}
                  aria-label={
                    result
                      ? `${tokens[i - 1]} と ${t} の間: ${{ hit: '合っている', extra: '余計', missed: '足りない', none: '切らない' }[gapState(i)]}`
                      : `${tokens[i - 1]} と ${t} の間で切る`
                  }
                  disabled={phase !== 'cut'}
                  onClick={() => toggle(i)}
                >
                  <span className="rd-slash" aria-hidden="true">
                    {result ? (gapState(i) === 'none' ? '' : '/') : cuts.has(i) ? '/' : '·'}
                  </span>
                  {result && gapState(i) !== 'none' && (
                    <span className="rd-gap-mark" aria-hidden="true">
                      {GAP_SYMBOL[gapState(i)]}
                    </span>
                  )}
                </button>
              )}
              <span className="rd-tok">{t}</span>
            </Fragment>
          ))}
        </div>

        {result && (
          <>
            <div className="rd-score" role="status">
              <strong>{result.score} 点</strong>
              <span className="muted small">
                模範 {model.length} か所中 {result.hits} か所・余計 {result.extras}・足りない {result.misses}
              </span>
            </div>
            <ol className="rd-chunks">
              {s.chunks.map((c, ci) => (
                <li key={ci} style={{ animationDelay: `${ci * 90}ms` }}>
                  <span className="rd-role" title={roleTitle(c.role)}>
                    {roleLabel(c.role)}
                  </span>
                  <span className="rd-chunk-en">{c.en}</span>
                  <span className="rd-chunk-ja">{c.ja}</span>
                </li>
              ))}
            </ol>
            <p className="muted small rd-legend">S 主語・V 動詞・O 目的語・C 補語・M 修飾・接 接続（小文字は節の中）</p>
            {phase === 'revealed' && (
              <div className="group rd-full-ja">
                <h3>全文訳</h3>
                <p>{s.ja}</p>
              </div>
            )}
          </>
        )}
      </div>
      <div className="dock rd-dock">
        {phase === 'cut' && (
          <div className="rd-actions">
            {done.length > 0 ? (
              <button className="btn subtle" onClick={() => finish(done)}>
                ここで終える
              </button>
            ) : (
              <button className="btn subtle" onClick={() => setCuts(new Set())} disabled={cuts.size === 0}>
                全部消す
              </button>
            )}
            <button className="btn primary" onClick={check}>
              答え合わせ
            </button>
          </div>
        )}
        {phase === 'checked' && (
          <button className="btn primary big" onClick={() => setPhase('revealed')}>
            頭の中で訳してから、全文訳を見る
          </button>
        )}
        {phase === 'revealed' && (
          <div className="rd-actions three">
            {(Object.keys(SELF_LABELS) as SelfGrade[]).map((g) => (
              <button key={g} className={g === 'good' ? 'btn primary' : 'btn'} onClick={() => grade(g)}>
                {SELF_LABELS[g]}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
