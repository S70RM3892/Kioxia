import type { Sense, Word } from '../db/types';
import { POS_LABELS } from '../db/types';
import { ExampleText } from './ExampleText';
import { SpeakButton } from './SpeakButton';
import { StarButton } from './StarButton';

/** 単語の全語義（解答後・検索結果の表示に使う） */
export function SenseDetail({
  word,
  senses,
  currentId,
  rate = 1,
}: {
  word: Word;
  senses: Sense[];
  currentId?: string;
  rate?: number;
}) {
  return (
    <section className="detail" aria-label="語義の詳細">
      <div className="detail-head">
        <span className="detail-word">{word.headword}</span>
        <SpeakButton text={word.headword} rate={rate} label={`${word.headword} を読み上げ`} />
        {word.pronunciation && <span className="muted"> {word.pronunciation}</span>}
        <span className="pos-chip">{POS_LABELS[word.pos]}</span>
        {word.level && <span className="level-chip">{word.level}</span>}
        <StarButton wordId={word.id} />
      </div>
      <ol className="sense-list">
        {senses.map((s) => (
          <li key={s.id} className={['sense', s.id === currentId && 'current', s.basic && 'basic'].filter(Boolean).join(' ')}>
            <div className="sense-meaning">
              {s.basic && <span className="basic-chip">基本</span>}
              {s.pos && s.pos !== word.pos && <span className="pos-chip small">{POS_LABELS[s.pos]}</span>}
              {s.meaning}
            </div>
            {s.usage && <div className="sense-usage">語法: {s.usage}</div>}
            {s.exampleEn && (
              <div className="sense-example">
                <ExampleText text={s.exampleEn} />
                <SpeakButton text={s.exampleEn} rate={rate} label="例文を読み上げ" />
                {s.exampleJa && <div className="muted">{s.exampleJa}</div>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
