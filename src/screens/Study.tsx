import { createPortal } from 'react-dom';
/**
 * 学習画面。片手で使えるように、選択肢と操作ボタンは画面の下半分に固定し、
 * 問題と解答後の詳細は上のスクロール領域に出す（問題→解答でボタンの位置が動かない）。
 *
 * 操作: 選択肢をタップ（キーボード 1〜4）→ 正解なら少し待って自動で次へ（設定）。
 * 解答後は カードを左スワイプ = 難しかった、右スワイプ = 簡単、タップ = 次へ。
 * キーボード: Space/Enter = 表示・次へ、← = 難しかった、→ = 簡単、R = もう一度読み上げ。
 *
 * 「学習をはじめる」は終わりのない流れ: キューが残り少なくなったら次のまとまりを補充して続ける。
 * 終わるのは出せるカードが本当になくなったときだけ（夜の区切り後は復習がなくなったとき）。
 */
import { quizModesOf, skinOf } from '../db/types';
import { playSfx } from '../lib/sfx';
import { Flame } from '../components/Flame';
import { CONTEXT_SEP } from '../lib/feedback';
import { NO_HEAT, nextHeat, type Heat } from '../lib/heat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AnswerStyle, Card, CardMode, Settings } from '../db/types';
import { MODE_LABELS, POS_LABELS, STYLE_LABELS } from '../db/types';
import { amendReview, loadStudyData, recordReview, refreshStudyData, type RecordedReview, type StudyData } from '../db/repo';
import { isPastNightCutoff, isStreamPlan, planQueue, type SessionPlan } from '../db/extras';
import { advanceSession, isPracticeAnswer, startSession, type SessionState } from '../lib/session';
import { buildCandidatePool, buildQuestion, type Question } from '../lib/question';
import type { RatingOverride } from '../lib/scheduler';
import { speak, speechSupported, stopSpeaking } from '../lib/speech';
import { useSwipe } from '../lib/useSwipe';
import { ExampleText } from '../components/ExampleText';
import { SenseDetail } from '../components/SenseDetail';
import { useCores } from '../lib/cores';
import { SpeakButton } from '../components/SpeakButton';

/** prompt: 思い出す段階 / choices: 選ぶ段階 / reveal: 自己判定で答えを見た段階 / answered: 解答後 */
type Phase = 'prompt' | 'choices' | 'reveal' | 'answered';

/** 先に思い出してから選択肢を出す方式（二択・判定はすぐ選ぶ） */
const RECALL_STYLES: AnswerStyle[] = ['ja4', 'kanji', 'paraphrase', 'emoji'];

/** キューの残りがこの枚数以下になったら次のまとまりを補充する（読み込みの間も止まらないように） */
const REFILL_AT = 2;
/** 1 日の目安を超えた知らせを出しておく時間 */
const PACE_NOTE_MS = 6000;

const PLAN_TITLES: Record<SessionPlan['kind'], string> = {
  normal: '',
  starred: 'スター付き',
  weak: '苦手だけ',
  word: 'この単語',
};

/** 炎の状態。学習画面を出入りしても続くよう、画面の外に置く */
let heatMemo: Heat = NO_HEAT;

export default function Study({
  settings,
  plan,
  onExit, onFeedback }: {
  settings: Settings;
  plan: SessionPlan;
  onExit: () => void;
  onFeedback?: (context: string) => void;
}) {
  const [data, setData] = useState<StudyData | null>(null);
  const cardsRef = useRef<Map<string, Card>>(new Map());
  const [session, setSession] = useState<SessionState | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [phase, setPhase] = useState<Phase>('prompt');
  const [chosen, setChosen] = useState<number | null>(null);
  const [lastCorrect, setLastCorrect] = useState(false);
  const [heat, setHeat] = useState<Heat>(heatMemo);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoNext, setAutoNext] = useState(false);
  const recorded = useRef<RecordedReview | null>(null);
  const pendingNext = useRef<{ override?: RatingOverride } | null>(null);
  const shownAt = useRef(0);
  const autoTimer = useRef<number | null>(null);
  const rate = settings.speechRate ?? 1;
  const canSpeak = speechSupported();
  // 「発音のみ」の間は英→日がすべて音声で出るので、リスニング問題は別に出さない
  // 設定で選んだ出題形式（音声が使えない・「発音のみ」ならリスニングは外す）
  const quizModes = useMemo(() => {
    const m = quizModesOf(settings).filter((x) => x !== 'listen' || (canSpeak && !settings.audioOnly));
    return m.length ? m : (['en2ja'] as CardMode[]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.quizModes, settings.noListen, settings.audioOnly, canSpeak]);
  const allowListen = quizModes.includes('listen');
  const stream = isStreamPlan(plan);
  /** 今日の解答数・新しい語義の数（開始時の記録＋このセッション） */
  const [today, setToday] = useState<{ answers: number; newSenses: number } | null>(null);
  const [paceNote, setPaceNote] = useState(false);
  const [refilling, setRefilling] = useState(false);
  /** 最後に補充を試みたときの解答数（同じ時点で何度も試さない。空振りなら流れの終わり） */
  const refillTriedAt = useRef(-1);
  /** 補充の読み込み中に解答したカード（読み込みが保存より先なら新規に見えるので除く） */
  const answeredDuringRefill = useRef<Set<string> | null>(null);
  const sessionRef = useRef<SessionState | null>(null);
  sessionRef.current = session;

  // セッション開始
  useEffect(() => {
    (async () => {
      const d = await loadStudyData();
      const cards = await planQueue(plan, d, settings, { allowListen });
      cardsRef.current = new Map([...d.cards, ...cards].map((c) => [c.id, c]));
      setData(d);
      setToday({ answers: d.today.answers, newSenses: d.today.newSenses });
      refillTriedAt.current = 0; // 最初の読み込みも 1 回の補充とみなす
      setSession(startSession(cards));
    })();
    return () => stopSpeaking();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 学習の流れ: 残り少なくなったら次のまとまりを補充する。直前の解答の保存が終わってから読む。
  useEffect(() => {
    if (!stream || !data || !session || refilling || saving) return;
    if (session.queue.length > REFILL_AT || refillTriedAt.current === session.answered) return;
    refillTriedAt.current = session.answered;
    answeredDuringRefill.current = new Set();
    setRefilling(true);
    (async () => {
      const now = Date.now();
      const fresh = await refreshStudyData(data, now);
      const queued = (sessionRef.current?.queue ?? []).map((id) => cardsRef.current.get(id)).filter((c): c is Card => !!c);
      const more = await planQueue(plan, fresh, settings, { allowListen, now, queued });
      const skip = answeredDuringRefill.current ?? new Set<string>();
      const add = more.filter((c) => !skip.has(c.id));
      for (const c of add) cardsRef.current.set(c.id, c);
      if (add.length) {
        setSession((cur) => {
          if (!cur) return cur;
          const inQueue = new Set(cur.queue);
          return { ...cur, queue: [...cur.queue, ...add.filter((c) => !inQueue.has(c.id)).map((c) => c.id)] };
        });
      }
    })()
      .catch((e) => console.error('次の問題を読み込めませんでした', e))
      .finally(() => {
        answeredDuringRefill.current = null;
        setRefilling(false);
      });
  }, [stream, data, session, refilling, saving, plan, settings, allowListen]);

  useEffect(() => {
    if (!paceNote) return;
    const t = window.setTimeout(() => setPaceNote(false), PACE_NOTE_MS);
    return () => window.clearTimeout(t);
  }, [paceNote]);

  const cores = useCores();
  const pool = useMemo(() => (data ? buildCandidatePool(data.words, data.senses.values()) : []), [data]);
  const currentId = session?.queue[0];

  // 出題の組み立て
  useEffect(() => {
    // 核の表が読めてから組み立てる（途中で届いて選択肢が並び変わらないように）
    if (!data || !currentId || !cores) {
      setQuestion(null);
      return;
    }
    const card = cardsRef.current.get(currentId);
    const qOpts = {
      styles: settings.answerStyles,
      selfGradeLimit: settings.selfGradeLimit,
      rotateGlosses: settings.rotateGlosses,
      noContext: settings.contextQuestions !== true,
      audioOnly: settings.audioOnly && canSpeak,
      cores,
    };
    // カードの形式が設定で選ばれていなければ、選ばれた形式で出す（記録はこのカードに付く。
    // 同じ語義の形式は 1 つの日程を共有しているので、どの形式で確かめても同じ復習）。
    // 選ばれた形式の中では解答回数で順番に回し、その語義で作れない形式（例文のない穴埋めなど）は飛ばす
    let q: Question | null = null;
    if (card) {
      const start = quizModes.includes(card.mode) ? quizModes.indexOf(card.mode) : card.reps % quizModes.length;
      const order = [...quizModes.slice(start), ...quizModes.slice(0, start)];
      for (const m of order) {
        q = buildQuestion(m === card.mode ? card : { ...card, mode: m }, data, pool, Math.random, qOpts);
        if (q) break;
      }
      q ??= buildQuestion(card, data, pool, Math.random, qOpts);
    }
    setQuestion(q);
    setChosen(null);
    setSaveError(null);
    // 自己判定は必ず思い出す段階から。リスニング・二択・判定は「先に思い出す」を使わない（すぐ選ぶ）
    const recall = q?.style === 'self' || (settings.recallFirst && card?.mode !== 'listen' && !!q && RECALL_STYLES.includes(q.style));
    setPhase(recall ? 'prompt' : 'choices');
    shownAt.current = performance.now();
    if (q && (q.audioOnly || (settings.autoPlay && q.card.mode === 'en2ja'))) speak(q.word.headword, rate);
  }, [data, pool, currentId, session?.answered, settings.recallFirst, settings.autoPlay, settings.answerStyles, settings.selfGradeLimit, settings.rotateGlosses, settings.contextQuestions, settings.audioOnly, canSpeak, rate, quizModes, cores]);

  const cancelAuto = useCallback(() => {
    if (autoTimer.current !== null) window.clearTimeout(autoTimer.current);
    autoTimer.current = null;
    setAutoNext(false);
  }, []);

  // 次へ。「難しかった」「簡単」なら保存済みのレビューの評価を訂正してから進む。
  const next = useCallback(
    async (override?: RatingOverride) => {
      cancelAuto();
      if (phase !== 'answered' || !question || chosen === null || !session) return;
      const r = recorded.current;
      if (!r) {
        // 保存が終わる前の操作（すばやいキー・スワイプ）は捨てずに、保存後に実行する
        pendingNext.current = { override };
        return;
      }
      recorded.current = null; // 二重に進まない
      const correct = r.log.correct;
      if (correct && override && r.log.id) {
        setSaving(true);
        try {
          const amended = await amendReview(r, override, settings.desiredRetention);
          cardsRef.current.set(amended.card.id, amended.card);
        } finally {
          setSaving(false);
        }
      }
      setSession(advanceSession(session, correct, (id) => cardsRef.current.get(id)?.wordId ?? ''));
    },
    [phase, question, chosen, session, settings.desiredRetention, cancelAuto],
  );
  const nextRef = useRef(next);
  nextRef.current = next;
  // 「正解したらすぐ次へ」: 解答の画面が描かれた（phase が answered になった）あとで進む
  const [instant, setInstant] = useState(false);
  useEffect(() => {
    if (!instant || phase !== 'answered') return;
    setInstant(false);
    void next();
  }, [instant, phase, next]);

  // 選んだ瞬間に保存する（不正解 → Again、正解 → Good）。途中で閉じても失われない。
  const choose = useCallback(
    async (i: number) => {
      if (!question || saving) return;
      const self = question.style === 'self';
      if (self ? phase !== 'reveal' : phase !== 'choices') return;
      const responseMs = performance.now() - shownAt.current;
      // 自己判定: 0 = 覚えてた、1 = 忘れてた
      const correct = self ? i === 0 : i === question.answerIndex;
      if (settings.soundEffects) playSfx(correct ? 'correct' : 'wrong', skinOf(settings), settings.soundVolume ?? 0.6);
      heatMemo = nextHeat(heatMemo, correct, settings.desiredRetention);
      setHeat(heatMemo);
      setChosen(i);
      setLastCorrect(correct);
      setPhase('answered');
      pendingNext.current = null;
      answeredDuringRefill.current?.add(question.card.id);
      // 新しい語義を導入した数（目安を超えたら一度だけ知らせる。止めはしない）
      // 記録は実際のカードに（出題は別の形式で見せていることがある）
      const real = cardsRef.current.get(question.card.id) ?? question.card;
      const introduces = real.state === 0 && real.mode === 'en2ja';
      // 間違えた直後の出し直し（覚え直しの時刻より前）は確認だけ。記録すると 10 分後の確認を飛ばしてしまう
      if (isPracticeAnswer(real, Date.now())) {
        recorded.current = { card: real, before: real, log: { correct } as RecordedReview['log'] };
        if (!(correct && settings.instantNext) && settings.autoPlay && question.card.mode !== 'en2ja' && question.card.mode !== 'listen') speak(question.word.headword, rate);
        if (correct && settings.instantNext) {
          setInstant(true);
        } else if (correct && settings.autoAdvanceMs > 0) {
          setAutoNext(true);
          autoTimer.current = window.setTimeout(() => {
            autoTimer.current = null;
            setAutoNext(false);
            void nextRef.current();
          }, settings.autoAdvanceMs);
        }
        return;
      }
      setToday((t) => {
        if (!t) return t;
        const newSenses = t.newSenses + (introduces ? 1 : 0);
        if (introduces && t.newSenses <= settings.dailyNewLimit && newSenses > settings.dailyNewLimit) setPaceNote(true);
        return { answers: t.answers + 1, newSenses };
      });
      setSaving(true);
      try {
        const r = await recordReview({
          card: real,
          shownMode: question.card.mode,
          correct,
          chosen: self ? (correct ? '（覚えてた）' : '（忘れてた）') : question.choices[i],
          responseMs,
          desiredRetention: settings.desiredRetention,
          variant: question.variant,
          style: question.style,
        });
        recorded.current = r;
        cardsRef.current.set(r.card.id, r.card);
      } catch (e) {
        // 保存に失敗しても学習は止めない（記録されなかった旨を出し、次へ進めるようにする）
        console.error('解答を保存できませんでした', e);
        setSaveError(String(e));
        recorded.current = { card: real, before: real, log: { correct } as RecordedReview['log'] };
      } finally {
        setSaving(false);
      }
      // 保存中に「次へ」が押されていたら（await の間に書き換わるので型の絞り込みを外して読む）
      const p = pendingNext.current as { override?: RatingOverride } | null;
      if (p) {
        pendingNext.current = null;
        void nextRef.current(p.override);
        return;
      }
      if (!(correct && settings.instantNext) && settings.autoPlay && question.card.mode !== 'en2ja' && question.card.mode !== 'listen') speak(question.word.headword, rate);
      if (correct && settings.instantNext) {
        setInstant(true);
      } else if (correct && settings.autoAdvanceMs > 0) {
        setAutoNext(true);
        autoTimer.current = window.setTimeout(() => {
          autoTimer.current = null;
          setAutoNext(false);
          void nextRef.current();
        }, settings.autoAdvanceMs);
      }
    },
    [phase, question, saving, settings.desiredRetention, settings.soundEffects, settings.soundVolume, settings.skin, settings.theme, settings.autoPlay, settings.autoAdvanceMs, settings.instantNext, settings.dailyNewLimit, rate],
  );

  useEffect(() => cancelAuto, [cancelAuto]);

  const answeredCorrect = phase === 'answered' && chosen !== null && lastCorrect;
  // 解答後: 左 = 難しかった、右 = 簡単。自己判定で答えを見た後: 左 = 忘れてた、右 = 覚えてた
  const swipe = useSwipe({
    enabled: phase === 'answered' || phase === 'reveal',
    onLeft: () => void (phase === 'reveal' ? choose(1) : next(answeredCorrect ? 'hard' : undefined)),
    onRight: () => void (phase === 'reveal' ? choose(0) : next(answeredCorrect ? 'easy' : undefined)),
  });

  // キーボード操作
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'r' || e.key === 'R') {
        if (question) speak(question.word.headword, rate);
        return;
      }
      if (phase === 'prompt' && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        setPhase(question?.style === 'self' ? 'reveal' : 'choices');
      } else if (phase === 'choices' && /^[1-4]$/.test(e.key) && Number(e.key) <= (question?.choices.length ?? 0)) {
        void choose(Number(e.key) - 1);
      } else if (phase === 'reveal') {
        if (e.key === 'ArrowRight' || e.key === '1') void choose(0);
        else if (e.key === 'ArrowLeft' || e.key === '2') void choose(1);
      } else if (phase === 'answered') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          void next();
        } else if (e.key === 'ArrowLeft') void next(answeredCorrect ? 'hard' : undefined);
        else if (e.key === 'ArrowRight') void next(answeredCorrect ? 'easy' : undefined);
        else cancelAuto();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, choose, next, question, rate, answeredCorrect, cancelAuto]);

  if (!data || !session) return <div className="boot late">準備中…</div>;

  // 補充の途中（または補充をまだ試していない）なら、終わりではなく読み込み中
  const streamEnded = !stream || (!refilling && refillTriedAt.current === session.answered);
  if (!currentId && !streamEnded) return <div className="boot late">次の問題を準備中…</div>;

  if (!currentId || !question) {
    const night = stream && isPastNightCutoff(settings);
    return (
      <div className="study">
        <div className="screen done">
          <h2>{session.answered === 0 ? 'いま出せる問題はありません' : 'いま出せる問題はすべて解きました'}</h2>
          {session.answered > 0 && (
            <p>
              解答 {session.answered} 回（うち不正解 {session.wrong} 回）
            </p>
          )}
          {stream && (
            <p className="muted">
              {night ? '夜の区切りを過ぎたので、新しい語は明日に。復習の期日が来たらまた出ます。' : '復習の期日が来たら、また出ます。'}
            </p>
          )}
          <button className="btn primary big" onClick={onExit}>
            ホームへ戻る
          </button>
        </div>
      </div>
    );
  }

  const { card, word, sense } = question;
  const isCloze = card.mode === 'cloze';
  const isListen = card.mode === 'listen';
  const hide = question.audioOnly && phase !== 'answered';
  const answered = phase === 'answered';
  const dx = swipe.dx;
  const swipeHint = answered && Math.abs(dx) > 20 ? (dx < 0 ? (answeredCorrect ? '難しかった' : '次へ') : answeredCorrect ? '簡単' : '次へ') : null;

  return (
    <div className="study duo" onPointerDown={cancelAuto}>
      <header className="study-bar">
        <button className="btn ghost" onClick={onExit} aria-label="学習をやめる">
          ✕
        </button>
        <span className="mode-chip">
          {question.variant === 'context' ? '文脈で選ぶ' : MODE_LABELS[card.mode]}
          {card.mode === 'en2ja' && question.audioOnly ? '（発音のみ）' : ''}
        </span>
        {question.style !== 'ja4' && <span className="style-chip">{STYLE_LABELS[question.style]}</span>}
        {question.forced && <span className="chip">確認</span>}
        {/* やさしい語の難しい語義では、語のレベル（A1 など）を出すと誤解を招くので「多義」とする */}
        {word.level && <span className="level-chip">{word.level === 'A1' || word.level === 'A2' ? '多義' : word.level}</span>}
        {word.tags?.includes('推測') && <span className="level-chip">推測語</span>}
        {PLAN_TITLES[plan.kind] && <span className="chip">{PLAN_TITLES[plan.kind]}</span>}
        {paceNote && (
          <span className="chip pace-chip" role="status">
            今日の目安 {settings.dailyNewLimit} 語を超えました
          </span>
        )}
        {heat.level > 0 ? (
          <span className="small today-count heat-count" role="status">
            <Flame level={heat.level} short>{heat.streak > 1 ? `${heat.streak} 連続` : `今日 ${today?.answers ?? 0}`}</Flame>
          </span>
        ) : (
          today && <span className="muted small today-count">今日 {today.answers}</span>
        )}
        {onFeedback && (
          <button
            className="btn ghost flag-btn"
            aria-label="この問題について意見を送る"
            onClick={() =>
              onFeedback(
                `${word.headword} / ${sense.meaning} / ${question.variant === 'context' ? '文脈で選ぶ' : MODE_LABELS[card.mode]}・${STYLE_LABELS[question.style]}` +
                  (question.choices.length
                    ? `${CONTEXT_SEP}選択肢: ${question.choices.map((c, i) => `${i + 1}.${c}`).join(' ')} / 正解: ${question.answerIndex + 1}` +
                      (question.showExample && question.example ? ` / 例文: ${question.example.en.replace(/[{}]/g, '')}` : '')
                    : ''),
              )
            }
          >
            ⚑
          </button>
        )}
      </header>

      <div
        className={answered ? 'study-main swipeable' : 'study-main'}
        {...swipe.handlers}
        onClick={(e) => {
          if (!answered || swipe.wasSwipe()) return;
          if ((e.target as HTMLElement).closest('button, a, input')) return;
          void next();
        }}
        style={dx ? { transform: `translateX(${dx * 0.6}px) rotate(${dx * 0.02}deg)` } : undefined}
      >
        {swipeHint && <div className={dx < 0 ? 'swipe-hint left' : 'swipe-hint right'}>{swipeHint}</div>}
        <section className="prompt" aria-live="polite" key={`${currentId}:${session.answered}`}>
          {(card.mode === 'en2ja' || isListen) && (
            <>
              {/* つづりを隠すとき（リスニング・発音のみ）は再生ボタン。解答後につづりを見せる */}
              {hide ? (
                <>
                  <button className="listen-btn" onClick={() => speak(word.headword, rate)} aria-label="もう一度聞く">
                    <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
                      <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
                      <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" />
                    </svg>
                  </button>
                  <div className="muted small">{isListen ? '聞こえた語の意味は？（タップでもう一度）' : '発音のみ（タップでもう一度）'}</div>
                </>
              ) : (
                <div className="prompt-word">
                  {word.headword}
                  <SpeakButton text={word.headword} rate={rate} label="読み上げ" />
                </div>
              )}
              {/* 英語で言い換え: 問題側に日本語を出さない */}
              {!isListen && question.style !== 'paraphrase' && <div className="muted">{POS_LABELS[sense.pos ?? word.pos]}</div>}
              {question.variant === 'context' && <div className="muted small">この文での意味は？</div>}
              {question.core && (
                <div className="prompt-core">
                  <span className="core-label">核</span>
                  <strong>{question.core}</strong>
                </div>
              )}
              {question.style !== 'judge' && (question.showExample || question.variant === 'context') && question.example && (
                <p className="prompt-example">
                  <ExampleText text={question.example.en} mask={hide} />
                </p>
              )}
              {question.style === 'judge' && question.sentence && (
                <>
                  <p className="prompt-example judge-sentence">
                    <ExampleText text={question.sentence} mask={hide} />
                  </p>
                  <div className="prompt-question">意味が通る？</div>
                </>
              )}
              {question.style === 'binary' && <div className="prompt-question">意味の核はどっち？</div>}
              {question.style === 'self' && (phase === 'reveal' || answered) && <div className="self-answer">{sense.meaning}</div>}
              {question.style === 'judge' && answered && question.answerIndex === 1 && question.example && (
                <p className="muted small">
                  正しい使い方: <ExampleText text={question.example.en} />
                </p>
              )}
            </>
          )}
          {card.mode === 'ja2en' && (
            <>
              <div className="prompt-meaning">{sense.meaning}</div>
              <div className="muted">{POS_LABELS[sense.pos ?? word.pos]}・英語は？</div>
            </>
          )}
          {isCloze && question.example && (
            <>
              <p className="prompt-example cloze">
                <ExampleText text={question.example.en} blank={!answered} />
              </p>
              {question.example.ja && <p className="muted">{question.example.ja}</p>}
              <p className="muted small">選択肢は原形で表示</p>
            </>
          )}
        </section>

        {answered && (
          <>
            {!answeredCorrect &&
              settings.wrongFlash !== false &&
              createPortal(
                <div key={`flash:${currentId}:${session.answered}`} className="wrong-flash" aria-hidden="true">
                  <span>{question.style === 'self' ? '忘れてた' : '不正解'}</span>
                </div>,
                document.body,
              )}
            <div className={answeredCorrect ? 'verdict ok' : 'verdict ng'} role="status">
              {question.style === 'self'
                ? answeredCorrect
                  ? '覚えてた'
                  : '忘れてた — あとでもう一度出ます'
                : answeredCorrect
                  ? '正解'
                  : '不正解 — あとでもう一度出ます'}
            </div>
            {saveError && <p className="error">この解答は記録できませんでした: {saveError}</p>}
            <SenseDetail
              word={word}
              senses={data.sensesByWord.get(word.id) ?? [sense]}
              currentId={sense.id}
              askedExample={question.example?.en}
              rate={rate}
            />
          </>
        )}
      </div>

      <div className="dock">
        {/* 選択肢は常に描画し、思い出す段階では上に「選択肢を表示」を重ねる（押した後も高さ・位置が変わらない） */}
        {question.style === 'self' ? (
          <div className="self-grade">
            {phase === 'prompt' && (
              <button className="reveal-btn self" onClick={() => setPhase('reveal')}>
                <span>答えを見る</span>
                <span className="muted small">意味を思い出してから</span>
              </button>
            )}
            {phase !== 'prompt' && (
              <div className="self-buttons">
                <button className="btn big self-forgot" onClick={() => void choose(1)} disabled={phase !== 'reveal'}>
                  ← 忘れてた
                </button>
                <button className="btn primary big self-remembered" onClick={() => void choose(0)} disabled={phase !== 'reveal'}>
                  覚えてた →
                </button>
              </div>
            )}
          </div>
        ) : (
        <div className="choices-wrap">
          <div key={`${currentId}:${session.answered}`} className={`choices style-${question.style} layout-${settings.choiceLayout ?? 'auto'}${phase === 'prompt' ? '' : ' revealed'}${answered && (!answeredCorrect || !autoNext) ? ' reviewing' : ''}`} aria-hidden={phase === 'prompt'} style={phase === 'prompt' ? { visibility: 'hidden' } : undefined}>
            {question.choices.map((c, i) => {
              let cls = 'choice';
              if (answered) {
                if (i === question.answerIndex) cls += ' right';
                else if (i === chosen) cls += ' wrong';
                else cls += ' dim';
              }
              return (
                <button key={i} className={cls} onClick={() => void choose(i)} disabled={answered || phase === 'prompt'}>
                  <span className="choice-num">{i + 1}</span>
                  <span>{c}</span>
                </button>
              );
            })}
          </div>
          {phase === 'prompt' && (
            <button className="reveal-btn" onClick={() => setPhase('choices')}>
              <span>選択肢を表示</span>
              <span className="muted small">まず頭の中で答えを思い出してから</span>
            </button>
          )}
        </div>
        )}
        <div className={answered ? 'next-bar' : 'next-bar placeholder'} aria-hidden={!answered}>
          {answered && autoNext && <div className="auto-bar" style={{ animationDuration: `${settings.autoAdvanceMs}ms` }} />}
          {answeredCorrect ? (
            <button className="btn subtle" onClick={() => void next('hard')} disabled={!answered} tabIndex={answered ? 0 : -1}>
              ← 難しかった
            </button>
          ) : null}
          <button className="btn primary grow" onClick={() => void next()} disabled={!answered} tabIndex={answered ? 0 : -1}>
            {/* 文言を変えるとボタンの幅が変わり、押した瞬間に位置がずれてタップが外れるので固定 */}
            次へ
          </button>
          {answeredCorrect ? (
            <button className="btn subtle" onClick={() => void next('easy')} disabled={!answered} tabIndex={answered ? 0 : -1}>
              簡単 →
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
