import type { Sense, Word } from '../db/types';
import { POS_LABELS } from '../db/types';
import { ExampleText } from './ExampleText';

/** 解答後に表示する、単語の全語義 */
export function SenseDetail({ word, senses, currentId }: { word: Word; senses: Sense[]; currentId: string }) {
  return (
    <section className="detail" aria-label="語義の詳細">
      <div className="detail-head">
        <span className="detail-word">{word.headword}</span>
        {word.pronunciation && <span className="muted"> {word.pronunciation}</span>}
        <span className="pos-chip">{POS_LABELS[word.pos]}</span>
      </div>
      <ol className="sense-list">
        {senses.map((s) => (
          <li key={s.id} className={s.id === currentId ? 'sense current' : 'sense'}>
            <div className="sense-meaning">
              {s.pos && s.pos !== word.pos && <span className="pos-chip small">{POS_LABELS[s.pos]}</span>}
              {s.meaning}
            </div>
            {s.usage && <div className="sense-usage">語法: {s.usage}</div>}
            {s.exampleEn && (
              <div className="sense-example">
                <ExampleText text={s.exampleEn} />
                {s.exampleJa && <div className="muted">{s.exampleJa}</div>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
