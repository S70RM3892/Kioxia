/**
 * 単語の全項目（検索から開く）。読み上げ・スター・今すぐ復習。
 */
import { useEffect, useState } from 'react';
import { getWordWithSenses } from '../db/repo';
import type { Sense, Word } from '../db/types';
import { SenseDetail } from './SenseDetail';
import { formatBreakdown } from '../data/museumParse';

export function WordEntry({
  wordId,
  rate,
  onClose,
  onReview,
}: {
  wordId: string;
  rate: number;
  onClose: () => void;
  onReview: (wordId: string) => void;
}) {
  const [entry, setEntry] = useState<{ word: Word; senses: Sense[] } | null>(null);
  useEffect(() => {
    getWordWithSenses(wordId).then(setEntry);
  }, [wordId]);
  // 語源博物館に例語として出ている語なら、その分解を 1 行添える（展示データは開いたときに読む）
  const headword = entry?.word.headword;
  const [etym, setEtym] = useState<{ word: string; text: string } | null>(null);
  useEffect(() => {
    if (!headword) return;
    let live = true;
    import('../data/museum').then(({ loadMuseum }) => {
      const hit = loadMuseum().byWord.get(headword.toLowerCase())?.[0];
      if (live && hit) setEtym({ word: headword, text: formatBreakdown(hit.example) });
    });
    return () => {
      live = false;
    };
  }, [headword]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (!entry) return null;
  const quizzable = entry.senses.some((s) => !s.basic);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={entry.word.headword} onClick={(e) => e.stopPropagation()}>
        <SenseDetail word={entry.word} senses={entry.senses} rate={rate} />
        {etym && etym.word === entry.word.headword && <p className="muted small word-etym">語源: {etym.text}</p>}
        <div className="row gap sheet-actions">
          <button className="btn" onClick={onClose}>
            閉じる
          </button>
          {quizzable && (
            <button className="btn primary grow" onClick={() => onReview(entry.word.id)}>
              今すぐ復習
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
