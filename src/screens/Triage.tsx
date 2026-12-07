/**
 * 仕分け: まだ学習していない新しい語だけを、右スワイプ「知ってる」／左スワイプ「知らない」で素早く分ける。
 * 「知ってる」はうのみにせず、次の学習で確認問題（英→日）を出す。正解したら長めの間隔で復習に回し、
 * 間違えたら通常どおり学習する。「知らない」は通常の学習に入る（新しい語の中で先に出す）。
 */
import { useCallback, useEffect, useState } from 'react';
import type { Settings } from '../db/types';
import { POS_LABELS, type PartOfSpeech } from '../db/types';
import { setTriage, triageCandidates, type TriageItem } from '../db/extras';
import { VERIFY_BATCH } from '../lib/session';
import { speak } from '../lib/speech';
import { useSwipe } from '../lib/useSwipe';
import { SpeakButton } from '../components/SpeakButton';

/** 1 回に読む候補の数（終わるたびに次を読む） */
const BATCH = 40;

export default function Triage({
  settings,
  onExit,
  onStudy,
}: {
  settings: Settings;
  onExit: () => void;
  onStudy: () => void;
}) {
  const [items, setItems] = useState<TriageItem[] | null>(null);
  const [i, setI] = useState(0);
  const [counts, setCounts] = useState({ known: 0, unknown: 0 });
  const [leaving, setLeaving] = useState<'left' | 'right' | null>(null);
  const rate = settings.speechRate ?? 1;

  const [loadingMore, setLoadingMore] = useState(false);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    triageCandidates(BATCH, settings.stage).then(setItems);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 手元の分を仕分け終えたら、次のまとまりを読む（仕分け済みは候補から外れる）。新しい語がなくなるまで続けられる
  useEffect(() => {
    if (!items || i < items.length || items.length === 0 || loadingMore || stopped) return;
    setLoadingMore(true);
    triageCandidates(BATCH, settings.stage)
      .then((more) => {
        if (more.length === 0) setStopped(true);
        else {
          setItems(more);
          setI(0);
        }
      })
      .finally(() => setLoadingMore(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, i, loadingMore, stopped]);

  const item = stopped ? undefined : items?.[i];
  const total = counts.known + counts.unknown;

  useEffect(() => {
    if (item && settings.autoPlay) speak(item.headword, rate);
  }, [item, settings.autoPlay, rate]);

  const decide = useCallback(
    async (known: boolean) => {
      if (!item || leaving) return;
      setLeaving(known ? 'right' : 'left');
      await setTriage(item.card.id, known ? 'known' : 'unknown');
      setCounts((c) => (known ? { ...c, known: c.known + 1 } : { ...c, unknown: c.unknown + 1 }));
      window.setTimeout(() => {
        setLeaving(null);
        setI((x) => x + 1);
      }, 160);
    },
    [item, leaving],
  );

  const swipe = useSwipe({ enabled: !!item, onLeft: () => void decide(false), onRight: () => void decide(true) });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') void decide(true);
      else if (e.key === 'ArrowLeft') void decide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [decide]);

  if (!items) return <div className="boot">準備中…</div>;

  return (
    <div className="study triage">
      <header className="study-bar">
        <button className="btn ghost" onClick={onExit} aria-label="仕分けをやめる">
          ✕
        </button>
        <span className="mode-chip">仕分け</span>
        <span className="muted small">
          {total} 語を仕分け
        </span>
      </header>
      <p className="muted small center triage-note">
        「知ってる」は次の学習で確認問題が出ます。正解すれば長めの間隔で復習に回ります。
      </p>

      {!item && !stopped && items.length > 0 ? (
        <div className="boot">次の語を読み込み中…</div>
      ) : item ? (
        <>
          <div className="study-main triage-area" {...swipe.handlers}>
            <div
              className={`triage-card${leaving ? ` leave-${leaving}` : ''}`}
              style={swipe.dx ? { transform: `translateX(${swipe.dx}px) rotate(${swipe.dx * 0.04}deg)` } : undefined}
            >
              {Math.abs(swipe.dx) > 20 && (
                <div className={swipe.dx > 0 ? 'swipe-hint right' : 'swipe-hint left'}>{swipe.dx > 0 ? '知ってる' : '知らない'}</div>
              )}
              <div className="prompt-word">
                {item.headword}
                <SpeakButton text={item.headword} rate={rate} label="読み上げ" />
              </div>
              <div className="muted">
                {POS_LABELS[item.pos as PartOfSpeech]}
                {item.level && <span className="level-chip">{item.level}</span>}
              </div>
            </div>
          </div>
          <div className="dock">
            <div className="triage-buttons">
              <button className="btn big" onClick={() => void decide(false)}>
                ← 知らない
              </button>
              <button className="btn primary big" onClick={() => void decide(true)}>
                知ってる →
              </button>
            </div>
            <button className="btn ghost triage-stop" onClick={() => setStopped(true)}>
              ここまでにする
            </button>
          </div>
        </>
      ) : (
        <div className="screen done">
          <h2>{items.length === 0 || total === 0 ? '仕分け完了' : `${total} 語を仕分けた`}</h2>
          <p>
            知ってる {counts.known}・知らない {counts.unknown}
          </p>
          {items.length === 0 && <p className="muted">仕分けできる新しい語はありません。</p>}
          {counts.known > 0 && <p className="muted small">「知ってる」にした語は、学習の中で {VERIFY_BATCH} 語ずつ確認問題が出ます。</p>}
          <button className="btn primary big" onClick={onStudy}>
            学習をはじめる
          </button>
          <button className="btn" onClick={onExit}>
            ホームへ戻る
          </button>
        </div>
      )}
    </div>
  );
}
