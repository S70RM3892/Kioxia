import { useEffect, useRef } from 'react';
import type { Sense, Word } from '../db/types';
import { POS_LABELS } from '../db/types';
import { ExampleText } from './ExampleText';
import { senseExamples } from '../lib/example';
import { coreFor, useCores } from '../lib/cores';
import { CoreImage } from './CoreImage';
import { noteIn, useNotes } from '../lib/notes';

/** 語義の例文。問題に使った例文があれば先頭に */
function orderedExamples(s: Sense, first?: string) {
  const all = senseExamples(s);
  if (!all.length && s.exampleEn) all.push({ en: s.exampleEn, ja: s.exampleJa ?? '' });
  if (!first) return all;
  return [...all.filter((x) => x.en === first), ...all.filter((x) => x.en !== first)];
}
import { SpeakButton } from './SpeakButton';
import { StarButton } from './StarButton';

/** 単語の全語義（解答後・検索結果の表示に使う） */
export function SenseDetail({
  word,
  senses,
  currentId,
  askedExample,
  rate = 1,
}: {
  word: Word;
  senses: Sense[];
  currentId?: string;
  /** 問題に使った例文（いま答えた語義ではこれを先頭に、ほかの例文をその下に出す） */
  askedExample?: string;
  rate?: number;
}) {
  // いま答えた語義が画面外にあれば見える位置へ
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.querySelector('.sense.current')?.scrollIntoView?.({ block: 'nearest' });
  }, [currentId]);
  const core = coreFor(useCores(), word, senses);
  const note = noteIn(useNotes(), word.headword);
  return (
    <section className="detail" aria-label="語義の詳細" ref={ref}>
      <div className="detail-head">
        <span className="detail-word">{word.headword}</span>
        <SpeakButton text={word.headword} rate={rate} label={`${word.headword} を読み上げ`} />
        {word.pronunciation && <span className="muted"> {word.pronunciation}</span>}
        <span className="pos-chip">{POS_LABELS[word.pos]}</span>
        {word.level && <span className="level-chip">{word.level}</span>}
        {word.tags?.includes('推測') && <span className="level-chip" title="京大では語形・文脈から推測すれば足りる語">推測語</span>}
        <StarButton wordId={word.id} />
      </div>
      {core && <CoreImage entry={core} />}
      {note && (
        <p className="word-note">
          <span className="word-note-label">説明</span>
          {note}
        </p>
      )}
      <ol className="sense-list">
        {senses.map((s, si) => (
          <li key={s.id} className={['sense', s.id === currentId && 'current', s.basic && 'basic'].filter(Boolean).join(' ')}>
            <div className="sense-meaning">
              {s.basic && <span className="basic-chip">基本</span>}
              {s.pos && s.pos !== word.pos && <span className="pos-chip small">{POS_LABELS[s.pos]}</span>}
              {s.meaning}
            </div>
            {core && (
              <div className={core.branches[si].unrelated ? 'sense-branch unrelated' : 'sense-branch'}>
                {core.branches[si].unrelated ? '別の語（核とは無関係）' : core.branches[si].text}
              </div>
            )}
            {s.usage && <div className="sense-usage">語法: {s.usage}</div>}
            {orderedExamples(s, s.id === currentId ? askedExample : undefined).map((ex) => (
              <div key={ex.en} className="sense-example">
                <ExampleText text={ex.en} />
                <SpeakButton text={ex.en} rate={rate} label="例文を読み上げ" />
                {ex.ja && <div className="muted">{ex.ja}</div>}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
