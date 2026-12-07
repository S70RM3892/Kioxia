import { useEffect, useMemo, useState } from 'react';
import { ALL_POS, POS_LABELS, type PartOfSpeech, type Sense, type Word } from '../db/types';
import { deleteWord, getWordWithSenses, liveSenses, listWords, saveWord, type SenseDraft } from '../db/repo';
import { autoMark, hasMark } from '../lib/example';
import { noteIn, useNotes } from '../lib/notes';

interface Row {
  word: Word;
  meanings: string;
}

export default function Words({ onImport }: { onImport?: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | 'new' | null>(null);

  const reload = async () => {
    const [words, senses] = await Promise.all([listWords(), liveSenses()]);
    const byWord = new Map<string, Sense[]>();
    for (const s of senses) byWord.set(s.wordId, [...(byWord.get(s.wordId) ?? []), s]);
    setRows(
      words
        .map((w) => ({
          word: w,
          meanings: (byWord.get(w.id) ?? [])
            .sort((a, b) => a.order - b.order)
            .map((s) => s.meaning)
            .join(' / '),
        }))
        .sort((a, b) => a.word.headword.localeCompare(b.word.headword)),
    );
  };

  useEffect(() => {
    reload();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => r.word.headword.toLowerCase().includes(q) || r.meanings.includes(q));
  }, [rows, query]);

  if (editing) {
    return (
      <WordEditor
        wordId={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  }

  return (
    <div className="screen words">
      <div className="row">
        <h2 className="grow">単語一覧</h2>
        {onImport && (
          <button className="btn" onClick={onImport}>
            CSV 取込
          </button>
        )}
        <button className="btn primary" onClick={() => setEditing('new')}>
          ＋ 追加
        </button>
      </div>
      <input
        className="input"
        type="search"
        placeholder="英語・日本語で検索"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p className="muted small">{filtered.length} 語</p>
      <ul className="word-list">
        {filtered.map((r) => (
          <li key={r.word.id}>
            <button className="word-row" onClick={() => setEditing(r.word.id)}>
              <span className="word-row-head">
                {r.word.headword}
                {r.word.level && <span className="level-chip">{r.word.level}</span>}
              </span>
              <span className="word-row-meaning">{r.meanings}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface SenseForm extends SenseDraft {
  key: string;
}

let keySeq = 0;
const emptySense = (): SenseForm => ({ key: `k${keySeq++}`, meaning: '', usage: '', exampleEn: '', exampleJa: '' });

function WordEditor({ wordId, onDone }: { wordId: string | null; onDone: () => void }) {
  const [loaded, setLoaded] = useState(wordId === null);
  const [headword, setHeadword] = useState('');
  const [pos, setPos] = useState<PartOfSpeech>('noun');
  const [pronunciation, setPronunciation] = useState('');
  const [rank, setRank] = useState('');
  const [tags, setTags] = useState('');
  const [source, setSource] = useState<'builtin' | 'user'>('user');
  const [senses, setSenses] = useState<SenseForm[]>([emptySense()]);
  const [error, setError] = useState<string | null>(null);
  const notes = useNotes();
  /** 組み込み語の説明（読むだけ。編集はできない） */
  const note = source === 'builtin' ? noteIn(notes, headword) : undefined;

  useEffect(() => {
    if (!wordId) return;
    getWordWithSenses(wordId).then((r) => {
      if (!r) return onDone();
      setHeadword(r.word.headword);
      setPos(r.word.pos);
      setPronunciation(r.word.pronunciation ?? '');
      setRank(String(r.word.rank));
      setTags(r.word.tags.join(', '));
      setSource(r.word.source);
      setSenses(
        r.senses.map((s) => ({
          key: s.id,
          id: s.id,
          pos: s.pos ?? r.word.pos,
          meaning: s.meaning,
          usage: s.usage ?? '',
          exampleEn: s.exampleEn ?? '',
          exampleJa: s.exampleJa ?? '',
          basic: !!s.basic,
        })),
      );
      setLoaded(true);
    });
  }, [wordId]);

  const updateSense = (key: string, patch: Partial<SenseForm>) =>
    setSenses((ss) => ss.map((s) => (s.key === key ? { ...s, ...patch } : s)));

  const save = async () => {
    const hw = headword.trim();
    const valid = senses.filter((s) => s.meaning.trim());
    if (!hw) return setError('見出し語を入力してください');
    if (valid.length === 0) return setError('意味を 1 つ以上入力してください');
    const r = Number(rank);
    await saveWord(
      {
        id: wordId ?? undefined,
        headword: hw,
        pos,
        pronunciation,
        rank: rank.trim() && Number.isFinite(r) ? r : undefined,
        tags: tags
          .split(/[,、]/)
          .map((t) => t.trim())
          .filter(Boolean),
        source,
      },
      valid.map((s) => ({
        ...s,
        pos: s.pos ?? pos,
        exampleEn: s.exampleEn ? autoMark(s.exampleEn, hw) : s.exampleEn,
      })),
      { userEdited: true },
    );
    onDone();
  };

  const remove = async () => {
    if (!wordId) return;
    if (!confirm(`「${headword}」を削除しますか？（学習履歴は残ります）`)) return;
    await deleteWord(wordId);
    onDone();
  };

  if (!loaded) return <div className="screen">読み込み中…</div>;

  return (
    <div className="screen editor">
      <div className="row">
        <button className="btn ghost" onClick={onDone}>
          ← 戻る
        </button>
        <h2 className="grow">{wordId ? '単語を編集' : '単語を追加'}</h2>
      </div>
      <label className="field">
        <span>見出し語（熟語も可）</span>
        <input className="input" value={headword} onChange={(e) => setHeadword(e.target.value)} autoCapitalize="off" />
      </label>
      <div className="row gap">
        <label className="field grow">
          <span>品詞</span>
          <select className="input" value={pos} onChange={(e) => setPos(e.target.value as PartOfSpeech)}>
            {ALL_POS.map((p) => (
              <option key={p} value={p}>
                {POS_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="field grow">
          <span>頻度順位</span>
          <input className="input" inputMode="numeric" value={rank} placeholder="5000" onChange={(e) => setRank(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>発音（任意）</span>
        <input className="input" value={pronunciation} onChange={(e) => setPronunciation(e.target.value)} />
      </label>
      <label className="field">
        <span>タグ（カンマ区切り）</span>
        <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>

      {note && (
        <p className="word-note">
          <span className="word-note-label">説明</span>
          {note}
        </p>
      )}

      <h3>語義</h3>
      {senses.map((s, i) => {
        const marked = s.exampleEn ? hasMark(autoMark(s.exampleEn, headword)) : true;
        return (
          <fieldset key={s.key} className="sense-form">
            <legend>語義 {i + 1}</legend>
            <label className="toggle small">
              <input type="checkbox" checked={!!s.basic} onChange={(e) => updateSense(s.key, { basic: e.target.checked })} />
              <span>基本の語義（出題しない・参考として表示）</span>
            </label>
            <div className="row gap">
              <label className="field grow">
                <span>意味（日本語）</span>
                <input className="input" value={s.meaning} onChange={(e) => updateSense(s.key, { meaning: e.target.value })} />
              </label>
              <label className="field">
                <span>品詞</span>
                <select
                  className="input"
                  value={s.pos ?? pos}
                  onChange={(e) => updateSense(s.key, { pos: e.target.value as PartOfSpeech })}
                >
                  {ALL_POS.map((p) => (
                    <option key={p} value={p}>
                      {POS_LABELS[p]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field">
              <span>語法（任意・例: deprive A of B）</span>
              <input className="input" value={s.usage ?? ''} onChange={(e) => updateSense(s.key, { usage: e.target.value })} />
            </label>
            <label className="field">
              <span>例文（英語・対象語を {'{{ }}'} で囲む）</span>
              <textarea
                className="input"
                rows={2}
                value={s.exampleEn ?? ''}
                onChange={(e) => updateSense(s.key, { exampleEn: e.target.value })}
              />
            </label>
            {!marked && <p className="warn small">対象語が見つかりません。{'{{ }}'} で囲まないと穴埋めカードは作られません。</p>}
            <label className="field">
              <span>例文の訳</span>
              <textarea
                className="input"
                rows={2}
                value={s.exampleJa ?? ''}
                onChange={(e) => updateSense(s.key, { exampleJa: e.target.value })}
              />
            </label>
            {senses.length > 1 && (
              <button className="btn subtle danger" onClick={() => setSenses((ss) => ss.filter((x) => x.key !== s.key))}>
                この語義を削除
              </button>
            )}
          </fieldset>
        );
      })}
      <button className="btn subtle" onClick={() => setSenses((ss) => [...ss, { ...emptySense(), pos }])}>
        ＋ 語義を追加
      </button>
      {error && <p className="warn">{error}</p>}
      <div className="row gap sticky-actions">
        {wordId && (
          <button className="btn danger" onClick={remove}>
            削除
          </button>
        )}
        <button className="btn primary grow" onClick={save}>
          保存
        </button>
      </div>
    </div>
  );
}
