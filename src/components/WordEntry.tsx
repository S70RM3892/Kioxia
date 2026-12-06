/**
 * 単語の全項目（検索から開く）。読み上げ・スター・今すぐ復習。
 */
import { useEffect, useState } from 'react';
import { getWordWithSenses } from '../db/repo';
import type { Sense, Word } from '../db/types';
import { SenseDetail } from './SenseDetail';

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
