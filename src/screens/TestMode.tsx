/**
 * テストモード: これまでに学習した語から出題。ヒントなし（例文・先に思い出す無し）、1 問 10 秒。
 * - サドンデス: 1 問でも間違えたら終了
 * - 20 問: 20 問解いて正解数を競う
 * 解答は FSRS には記録しない（外したカードだけ、ふだんの学習で今日確かめ直す）。テスト結果（自己ベストの履歴）は保存する。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Settings, TestKind, TestRun } from '../db/types';
import { MODE_LABELS, quizModesOf } from '../db/types';
import { loadStudyData, type StudyData } from '../db/repo';
import { flagForRecheck, personalBest, saveTestRun, TEST_SECONDS, TEST_SIZE, testHistory, testPool } from '../db/extras';
import { buildCandidatePool, buildQuestion, type Question } from '../lib/question';
import { speak, speechSupported } from '../lib/speech';
import { ExampleText } from '../components/ExampleText';

const KIND_LABELS: Record<TestKind, string> = {
  'sudden-death': 'サドンデス（1 問ミスで終了）',
  twenty: `${TEST_SIZE} 問`,
};

function fmtDate(t: number) {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function TestMode({ settings, onExit }: { settings: Settings; onExit: () => void }) {
  const [kind, setKind] = useState<TestKind | null>(null);
  const [data, setData] = useState<StudyData | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [idx, setIdx] = useState(0);
  const [score, setScore] = useState(0);
  const [question, setQuestion] = useState<Question | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [timeUp, setTimeUp] = useState(false);
  const [done, setDone] = useState<TestRun | null>(null);
  const [history, setHistory] = useState<Record<TestKind, TestRun[]>>({ 'sudden-death': [], twenty: [] });
  const [available, setAvailable] = useState<number | null>(null);
  const startedAt = useRef(0);
  const timer = useRef<number | null>(null);
  const rate = settings.speechRate ?? 1;

  const refreshHistory = useCallback(async () => {
    setHistory({ 'sudden-death': await testHistory('sudden-death'), twenty: await testHistory('twenty') });
  }, []);

  useEffect(() => {
    void refreshHistory();
    (async () => {
      const d = await loadStudyData();
      setData(d);
      setAvailable((await testPool(d, speechSupported() && quizModesOf(settings).includes('listen'))).length);
    })();
  }, [refreshHistory]);

  const pool = useMemo(() => (data ? buildCandidatePool(data.words, data.senses.values()) : []), [data]);

  const start = async (k: TestKind) => {
    if (!data) return;
    const all = await testPool(data, speechSupported() && quizModesOf(settings).includes('listen'));
    setCards(k === 'twenty' ? all.slice(0, TEST_SIZE) : all);
    setKind(k);
    setIdx(0);
    setScore(0);
    setDone(null);
    startedAt.current = Date.now();
  };

  const total = kind === 'twenty' ? cards.length : cards.length;

  const finish = useCallback(
    async (finalScore: number, answeredCount: number) => {
      if (!kind) return;
      const run = await saveTestRun({
        kind,
        startedAt: startedAt.current,
        finishedAt: Date.now(),
        score: finalScore,
        total: kind === 'twenty' ? cards.length : answeredCount,
      });
      setDone(run);
      await refreshHistory();
    },
    [kind, cards.length, refreshHistory],
  );

  // 出題
  useEffect(() => {
    if (!kind || !data || done) return;
    const card = cards[idx];
    if (!card) {
      void finish(score, idx);
      return;
    }
    // 設定で選んだ出題形式だけで出す（作れない形式なら元の形式で）
    const modes = quizModesOf(settings).filter((m) => m !== 'listen' || speechSupported());
    const shown = modes.length && !modes.includes(card.mode) ? { ...card, mode: modes[idx % modes.length] } : card;
    const q = buildQuestion(shown, data, pool, Math.random, { noHints: true, rotateGlosses: settings.rotateGlosses, audioOnly: settings.audioOnly && speechSupported() })
      ?? buildQuestion(card, data, pool, Math.random, { noHints: true, rotateGlosses: settings.rotateGlosses, audioOnly: settings.audioOnly && speechSupported() });
    setQuestion(q);
    setChosen(null);
    setTimeUp(false);
        if (q && (q.audioOnly || (settings.autoPlay && q.card.mode === 'en2ja'))) speak(q.word.headword, rate);
    timer.current = window.setTimeout(() => setTimeUp(true), TEST_SECONDS * 1000);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, idx, data, done]);

  const answer = useCallback(
    async (i: number | null) => {
      if (!question || chosen !== null || done) return;
      if (timer.current !== null) window.clearTimeout(timer.current);
      const correct = i !== null && i === question.answerIndex;
      setChosen(i ?? -1);
      // テストの解答は記憶の記録にしない。外したカードだけ、ふだんの学習で確かめ直す
      if (!correct) await flagForRecheck(question.card.id);
      const nextScore = score + (correct ? 1 : 0);
      setScore(nextScore);
      const over = (!correct && kind === 'sudden-death') || idx + 1 >= cards.length;
      window.setTimeout(
        () => {
          if (over) void finish(nextScore, idx + 1);
          else setIdx(idx + 1);
        },
        correct ? 350 : 1400,
      );
    },
    [question, chosen, done, score, kind, idx, cards.length, finish],
  );

  useEffect(() => {
    if (timeUp && chosen === null) void answer(null);
  }, [timeUp, chosen, answer]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (question && chosen === null && /^[1-4]$/.test(e.key)) void answer(Number(e.key) - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [question, chosen, answer]);

  // ---- 開始画面・結果画面 ----
  if (!kind || done) {
    return (
      <div className="study">
        <header className="study-bar">
          <button className="btn ghost" onClick={onExit} aria-label="テストをやめる">
            ✕
          </button>
          <span className="mode-chip">テスト</span>
        </header>
        <div className="screen test-home">
          {done && (
            <section className="test-result" aria-live="polite">
              <div className="stat-num">
                {done.score}
                <span className="muted small"> / {done.total}</span>
              </div>
              <div>{KIND_LABELS[done.kind]}</div>
              {personalBest(history[done.kind])?.id === done.id && done.score > 0 && <p className="ok">自己ベスト更新</p>}
            </section>
          )}
          <p className="muted small">
            これまでに学習した語から出題します。ヒントなし、1 問 {TEST_SECONDS} 秒。外した語は、ふだんの学習でもう一度確かめます。
          </p>
          {available === 0 && <p className="warn">まだ学習した語がありません。先に学習してください。</p>}
          {(['sudden-death', 'twenty'] as TestKind[]).map((k) => {
            const best = personalBest(history[k]);
            return (
              <div key={k} className="test-kind">
                <button className="btn primary big" disabled={!available} onClick={() => void start(k)}>
                  {done?.kind === k ? 'もう一度: ' : ''}
                  {KIND_LABELS[k]}
                </button>
                <p className="muted small">
                  自己ベスト {best ? `${best.score} 問（${fmtDate(best.finishedAt)}）` : 'なし'}
                </p>
                {history[k].length > 0 && (
                  <ol className="test-history">
                    {history[k].slice(0, 5).map((r) => (
                      <li key={r.id}>
                        {fmtDate(r.finishedAt)}: {r.score} / {r.total}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (!question) return <div className="boot">準備中…</div>;
  const { card, word, sense } = question;
  const answered = chosen !== null;

  return (
    <div className="study">
      <header className="study-bar">
        <button className="btn ghost" onClick={() => void finish(score, idx)} aria-label="テストをやめる">
          ✕
        </button>
        <span className="mode-chip">{MODE_LABELS[card.mode]}</span>
        <span className="muted small">
          {kind === 'twenty' ? `${idx + 1} / ${total}` : `${score} 問連続`}
        </span>
      </header>
      <div className="timer" key={`${idx}`}>
        <div className="timer-bar" style={{ animationDuration: `${TEST_SECONDS}s` }} />
      </div>
      <div className="study-main">
        <section className="prompt">
          {card.mode === 'en2ja' && (!question.audioOnly || answered) && <div className="prompt-word">{word.headword}</div>}
          {question.audioOnly && !answered && (
            <button className="listen-btn" onClick={() => speak(word.headword, rate)} aria-label="もう一度聞く">
              ♪
            </button>
          )}
          {card.mode === 'ja2en' && <div className="prompt-meaning">{sense.meaning}</div>}
          {card.mode === 'cloze' && question.example && (
            <p className="prompt-example cloze">
              <ExampleText text={question.example.en} blank={!answered} />
            </p>
          )}
          {answered && (
            <div className={chosen === question.answerIndex ? 'verdict ok' : 'verdict ng'}>
              {chosen === question.answerIndex ? '正解' : chosen === -1 ? `時間切れ — ${word.headword}` : `不正解 — ${word.headword}`}
            </div>
          )}
        </section>
      </div>
      <div className="dock">
        <div className={`choices style-ja4 layout-${settings.choiceLayout ?? 'auto'}`}>
          {question.choices.map((c, i) => {
            let cls = 'choice';
            if (answered) cls += i === question.answerIndex ? ' right' : i === chosen ? ' wrong' : ' dim';
            return (
              <button key={i} className={cls} disabled={answered} onClick={() => void answer(i)}>
                <span className="choice-num">{i + 1}</span>
                <span>{c}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
