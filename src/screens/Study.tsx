import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Settings } from '../db/types';
import { MODE_LABELS, POS_LABELS } from '../db/types';
import { amendReview, buildTodayQueue, loadStudyData, recordReview, type RecordedReview, type StudyData } from '../db/repo';
import { advanceSession, startSession, type SessionState } from '../lib/session';
import { buildCandidatePool, buildQuestion, type Question } from '../lib/question';
import type { RatingOverride } from '../lib/scheduler';
import { ExampleText } from '../components/ExampleText';
import { SenseDetail } from '../components/SenseDetail';

type Phase = 'prompt' | 'choices' | 'answered';

export default function Study({ settings, onExit }: { settings: Settings; onExit: () => void }) {
  const [data, setData] = useState<StudyData | null>(null);
  const cardsRef = useRef<Map<string, Card>>(new Map());
  const [session, setSession] = useState<SessionState | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [phase, setPhase] = useState<Phase>('prompt');
  const [chosen, setChosen] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  /** 解答時に保存したレビュー（評価の訂正用） */
  const recorded = useRef<RecordedReview | null>(null);
  const shownAt = useRef(0);
  const answerMs = useRef(0);

  // セッション開始
  useEffect(() => {
    (async () => {
      const d = await loadStudyData();
      const queue = buildTodayQueue(d, settings);
      cardsRef.current = new Map(d.cards.map((c) => [c.id, c]));
      setData(d);
      setSession(startSession(queue));
    })();
    // 設定変更でセッションを作り直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    setPhase(settings.recallFirst ? 'prompt' : 'choices');
    shownAt.current = performance.now();
    // 同じカードが続けて出たとき（残り 1 枚で不正解）も作り直すため answered を依存に含める
  }, [data, pool, currentId, session?.answered, settings.recallFirst]);

  // 選んだ瞬間に保存する（不正解 → Again、正解 → Good）。途中で閉じても失われない。
  const choose = useCallback(
    async (i: number) => {
      if (phase !== 'choices' || !question || saving) return;
      answerMs.current = performance.now() - shownAt.current;
      setChosen(i);
      setPhase('answered');
      setSaving(true);
      try {
        const correct = i === question.answerIndex;
        const r = await recordReview({
          card: question.card,
          correct,
          chosen: question.choices[i],
          responseMs: answerMs.current,
          desiredRetention: settings.desiredRetention,
          variant: question.variant,
        });
        recorded.current = r;
        cardsRef.current.set(r.card.id, r.card);
      } finally {
        setSaving(false);
      }
    },
    [phase, question, saving, settings.desiredRetention],
  );

  // 次へ。「難しかった」「簡単」なら保存済みのレビューの評価を訂正してから進む。
  const next = useCallback(
    async (override?: RatingOverride) => {
      const r = recorded.current;
      if (phase !== 'answered' || !question || chosen === null || !session || saving || !r) return;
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
      recorded.current = null;
      setSession(advanceSession(session, correct, (id) => cardsRef.current.get(id)?.wordId ?? ''));
    },
    [phase, question, chosen, session, saving, settings.desiredRetention],
  );

  // キーボード操作（1〜4 で選択、Space/Enter で表示・次へ）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (phase === 'prompt' && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        setPhase('choices');
      } else if (phase === 'choices' && /^[1-4]$/.test(e.key)) {
        choose(Number(e.key) - 1);
      } else if (phase === 'answered' && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, choose, next]);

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
          <button className="btn primary big" onClick={onExit}>
            ホームへ戻る
          </button>
        </div>
      </div>
    );
  }

  const { card, word, sense } = question;
  const correct = chosen !== null && chosen === question.answerIndex;
  const isCloze = card.mode === 'cloze';

  return (
    <div className="study">
      <header className="study-bar">
        <button className="btn ghost" onClick={onExit} aria-label="学習をやめる">
          ✕
        </button>
        <span className="mode-chip">{question.variant === 'context' ? '文脈で選ぶ' : MODE_LABELS[card.mode]}</span>
        {word.level && <span className="level-chip">{word.level}</span>}
        <span className="muted small">残り {remaining}</span>
      </header>

      <section className="prompt" aria-live="polite">
        {card.mode === 'en2ja' && (
          <>
            <div className="prompt-word">{word.headword}</div>
            <div className="muted">{POS_LABELS[sense.pos ?? word.pos]}</div>
            {question.variant === 'context' && <div className="muted small">この文での意味は？</div>}
            {(question.showExample || question.variant === 'context') && sense.exampleEn && (
              <p className="prompt-example">
                <ExampleText text={sense.exampleEn} />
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
        {isCloze && sense.exampleEn && (
          <>
            <p className="prompt-example cloze">
              <ExampleText text={sense.exampleEn} blank={phase !== 'answered'} />
            </p>
            {sense.exampleJa && <p className="muted">{sense.exampleJa}</p>}
            <p className="muted small">選択肢は原形で表示</p>
          </>
        )}
      </section>

      {phase === 'prompt' ? (
        <div className="reveal-area">
          <p className="muted small center">まず頭の中で答えを思い出してから</p>
          <button className="btn primary big" onClick={() => setPhase('choices')}>
            選択肢を表示
          </button>
        </div>
      ) : (
        <div className="choices">
          {question.choices.map((c, i) => {
            let cls = 'choice';
            if (phase === 'answered') {
              if (i === question.answerIndex) cls += ' right';
              else if (i === chosen) cls += ' wrong';
              else cls += ' dim';
            }
            return (
              <button key={i} className={cls} onClick={() => choose(i)} disabled={phase === 'answered'}>
                <span className="choice-num">{i + 1}</span>
                <span>{c}</span>
              </button>
            );
          })}
        </div>
      )}

      {phase === 'answered' && (
        <>
          <div className={correct ? 'verdict ok' : 'verdict ng'}>{correct ? '正解' : '不正解 — あとでもう一度出ます'}</div>
          <SenseDetail word={word} senses={data.sensesByWord.get(word.id) ?? [sense]} currentId={sense.id} />
          <div className="next-bar">
            {correct && (
              <button className="btn subtle" onClick={() => next('hard')} disabled={saving}>
                難しかった
              </button>
            )}
            <button className="btn primary grow" onClick={() => next()} disabled={saving}>
              次へ
            </button>
            {correct && (
              <button className="btn subtle" onClick={() => next('easy')} disabled={saving}>
                簡単
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
