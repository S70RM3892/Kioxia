/**
 * 学習画面。片手で使えるように、選択肢と操作ボタンは画面の下半分に固定し、
 * 問題と解答後の詳細は上のスクロール領域に出す（問題→解答でボタンの位置が動かない）。
 *
 * 操作: 選択肢をタップ（キーボード 1〜4）→ 正解なら少し待って自動で次へ（設定）。
 * 解答後は カードを左スワイプ = 難しかった、右スワイプ = 簡単、タップ = 次へ。
 * キーボード: Space/Enter = 表示・次へ、← = 難しかった、→ = 簡単、R = もう一度読み上げ。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Settings } from '../db/types';
import { MODE_LABELS, POS_LABELS } from '../db/types';
import { amendReview, loadStudyData, recordReview, type RecordedReview, type StudyData } from '../db/repo';
import { clearSessionState, planQueue, saveSessionState, type SessionPlan } from '../db/extras';
import { advanceSession, startSession, type SessionState } from '../lib/session';
import { buildCandidatePool, buildQuestion, type Question } from '../lib/question';
import type { RatingOverride } from '../lib/scheduler';
import { speak, speechSupported, stopSpeaking } from '../lib/speech';
import { useSwipe } from '../lib/useSwipe';
import { ExampleText } from '../components/ExampleText';
import { SenseDetail } from '../components/SenseDetail';
import { SpeakButton } from '../components/SpeakButton';

type Phase = 'prompt' | 'choices' | 'answered';

const PLAN_TITLES: Record<SessionPlan['kind'], string> = {
  normal: '',
  quick: '10問だけ',
  starred: 'スター付き',
  weak: '苦手だけ',
  word: 'この単語',
};

export default function Study({
  settings,
  plan,
  onExit,
}: {
  settings: Settings;
  plan: SessionPlan;
  onExit: () => void;
}) {
  const [data, setData] = useState<StudyData | null>(null);
  const cardsRef = useRef<Map<string, Card>>(new Map());
  const [session, setSession] = useState<SessionState | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [phase, setPhase] = useState<Phase>('prompt');
  const [chosen, setChosen] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoNext, setAutoNext] = useState(false);
  const recorded = useRef<RecordedReview | null>(null);
  const pendingNext = useRef<{ override?: RatingOverride } | null>(null);
  const shownAt = useRef(0);
  const autoTimer = useRef<number | null>(null);
  const rate = settings.speechRate ?? 1;
  const canSpeak = speechSupported();

  // セッション開始（中断したものの再開を含む）
  useEffect(() => {
    (async () => {
      const d = await loadStudyData();
      const cards = await planQueue(plan, d, settings, { allowListen: canSpeak });
      cardsRef.current = new Map([...d.cards, ...cards].map((c) => [c.id, c]));
      setData(d);
      const s = plan.resume
        ? { queue: cards.map((c) => c.id), answered: plan.resume.answered, wrong: plan.resume.wrong }
        : startSession(cards);
      setSession(s);
    })();
    return () => stopSpeaking();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 中断に備えて進み具合を保存（終わったら消す）
  useEffect(() => {
    if (!session) return;
    if (session.queue.length === 0) void clearSessionState();
    else
      void saveSessionState({
        kind: plan.kind,
        wordId: plan.wordId,
        queue: session.queue,
        answered: session.answered,
        wrong: session.wrong,
        savedAt: Date.now(),
      });
  }, [session, plan.kind, plan.wordId]);

  const pool = useMemo(() => (data ? buildCandidatePool(data.words, data.senses.values()) : []), [data]);
  const currentId = session?.queue[0];

  // 出題の組み立て
  useEffect(() => {
    if (!data || !currentId) {
      setQuestion(null);
      return;
    }
    const card = cardsRef.current.get(currentId);
    const q = card ? buildQuestion(card, data, pool) : null;
    setQuestion(q);
    setChosen(null);
    // リスニングは「先に思い出す」を使わない（音を聞いてすぐ選ぶ）
    setPhase(settings.recallFirst && card?.mode !== 'listen' ? 'prompt' : 'choices');
    shownAt.current = performance.now();
    if (q && (q.card.mode === 'listen' || (settings.autoPlay && q.card.mode === 'en2ja'))) speak(q.word.headword, rate);
  }, [data, pool, currentId, session?.answered, settings.recallFirst, settings.autoPlay, rate]);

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
      if (correct && override) {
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

  // 選んだ瞬間に保存する（不正解 → Again、正解 → Good）。途中で閉じても失われない。
  const choose = useCallback(
    async (i: number) => {
      if (phase !== 'choices' || !question || saving) return;
      const responseMs = performance.now() - shownAt.current;
      setChosen(i);
      setPhase('answered');
      pendingNext.current = null;
      setSaving(true);
      const correct = i === question.answerIndex;
      try {
        const r = await recordReview({
          card: question.card,
          correct,
          chosen: question.choices[i],
          responseMs,
          desiredRetention: settings.desiredRetention,
          variant: question.variant,
        });
        recorded.current = r;
        cardsRef.current.set(r.card.id, r.card);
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
      if (settings.autoPlay && question.card.mode !== 'en2ja' && question.card.mode !== 'listen') speak(question.word.headword, rate);
      if (correct && settings.autoAdvanceMs > 0) {
        setAutoNext(true);
        autoTimer.current = window.setTimeout(() => {
          autoTimer.current = null;
          setAutoNext(false);
          void nextRef.current();
        }, settings.autoAdvanceMs);
      }
    },
    [phase, question, saving, settings.desiredRetention, settings.autoPlay, settings.autoAdvanceMs, rate],
  );

  useEffect(() => cancelAuto, [cancelAuto]);

  const answeredCorrect = phase === 'answered' && chosen !== null && chosen === question?.answerIndex;
  const swipe = useSwipe({
    enabled: phase === 'answered',
    onLeft: () => void next(answeredCorrect ? 'hard' : undefined),
    onRight: () => void next(answeredCorrect ? 'easy' : undefined),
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
        setPhase('choices');
      } else if (phase === 'choices' && /^[1-4]$/.test(e.key)) {
        void choose(Number(e.key) - 1);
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

  if (!data || !session) return <div className="boot">準備中…</div>;

  const remaining = session.queue.length;

  if (!currentId || !question) {
    return (
      <div className="study">
        <div className="screen done">
          <h2>おつかれさまでした</h2>
          <p>
            解答 {session.answered} 回（うち不正解 {session.wrong} 回）
          </p>
          {session.answered === 0 && <p className="muted">いま出せるカードはありません。</p>}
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
  const answered = phase === 'answered';
  const dx = swipe.dx;
  const swipeHint = answered && Math.abs(dx) > 20 ? (dx < 0 ? (answeredCorrect ? '難しかった' : '次へ') : answeredCorrect ? '簡単' : '次へ') : null;

  return (
    <div className="study" onPointerDown={cancelAuto}>
      <header className="study-bar">
        <button className="btn ghost" onClick={onExit} aria-label="学習をやめる">
          ✕
        </button>
        <span className="mode-chip">{question.variant === 'context' ? '文脈で選ぶ' : MODE_LABELS[card.mode]}</span>
        {word.level && <span className="level-chip">{word.level}</span>}
        {PLAN_TITLES[plan.kind] && <span className="chip">{PLAN_TITLES[plan.kind]}</span>}
        <span className="muted small">残り {remaining}</span>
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
        <section className="prompt" aria-live="polite">
          {card.mode === 'en2ja' && (
            <>
              <div className="prompt-word">
                {word.headword}
                <SpeakButton text={word.headword} rate={rate} label="読み上げ" />
              </div>
              <div className="muted">{POS_LABELS[sense.pos ?? word.pos]}</div>
              {question.variant === 'context' && <div className="muted small">この文での意味は？</div>}
              {(question.showExample || question.variant === 'context') && sense.exampleEn && (
                <p className="prompt-example">
                  <ExampleText text={sense.exampleEn} />
                </p>
              )}
            </>
          )}
          {isListen && (
            <>
              <button className="listen-btn" onClick={() => speak(word.headword, rate)} aria-label="もう一度聞く">
                <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
                  <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
                  <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" />
                </svg>
              </button>
              <div className="muted small">{answered ? word.headword : '聞こえた語の意味は？（タップでもう一度）'}</div>
            </>
          )}
          {card.mode === 'ja2en' && (
            <>
              <div className="prompt-meaning">{sense.meaning}</div>
              <div className="muted">{POS_LABELS[sense.pos ?? word.pos]}・英語は？</div>
            </>
          )}
          {isCloze && sense.exampleEn && (
            <>
              <p className="prompt-example cloze">
                <ExampleText text={sense.exampleEn} blank={!answered} />
              </p>
              {sense.exampleJa && <p className="muted">{sense.exampleJa}</p>}
              <p className="muted small">選択肢は原形で表示</p>
            </>
          )}
        </section>

        {answered && (
          <>
            <div className={answeredCorrect ? 'verdict ok' : 'verdict ng'}>
              {answeredCorrect ? '正解' : '不正解 — あとでもう一度出ます'}
            </div>
            <SenseDetail word={word} senses={data.sensesByWord.get(word.id) ?? [sense]} currentId={sense.id} rate={rate} />
          </>
        )}
      </div>

      <div className="dock">
        {/* 選択肢は常に描画し、思い出す段階では上に「選択肢を表示」を重ねる（押した後も高さ・位置が変わらない） */}
        <div className="choices-wrap">
          <div className="choices" aria-hidden={phase === 'prompt'} style={phase === 'prompt' ? { visibility: 'hidden' } : undefined}>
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
        <div className={answered ? 'next-bar' : 'next-bar placeholder'} aria-hidden={!answered}>
          {answered && autoNext && <div className="auto-bar" style={{ animationDuration: `${settings.autoAdvanceMs}ms` }} />}
          {answeredCorrect ? (
            <button className="btn subtle" onClick={() => void next('hard')} disabled={!answered || saving} tabIndex={answered ? 0 : -1}>
              ← 難しかった
            </button>
          ) : null}
          <button className="btn primary grow" onClick={() => void next()} disabled={!answered || saving} tabIndex={answered ? 0 : -1}>
            {autoNext ? '次へ（触れると止まる）' : '次へ'}
          </button>
          {answeredCorrect ? (
            <button className="btn subtle" onClick={() => void next('easy')} disabled={!answered || saving} tabIndex={answered ? 0 : -1}>
              簡単 →
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
