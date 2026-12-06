import { useEffect, useState } from 'react';
import { POS_LABELS } from '../db/types';
import { importCsvWords, listWords, type ImportSummary } from '../db/repo';
import { parseWordCsv, type CsvParseResult } from '../lib/csv';

const SAMPLE = `headword,pos,meaning,usage,example_en,example_ja
grant,v,〈許可・願いなど〉を与える,grant A B,The school granted him permission to leave early.,学校は彼に早退の許可を与えた。
grant,n,補助金、助成金,,She received a grant to study marine plants.,彼女は海洋植物を研究するための助成金を受けた。
take A for granted,phrase,A を当然のことと思う,,We often take clean water for granted.,私たちはきれいな水を当然のものと思いがちだ。`;

export default function Import() {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<CsvParseResult | null>(null);
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listWords().then((ws) => setExisting(new Set(ws.map((w) => w.headword.toLowerCase()))));
  }, [result]);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setText(await f.text());
    setPreview(null);
    setResult(null);
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      setResult(await importCsvWords(preview.words));
      setPreview(null);
      setText('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen">
      <h2>CSV 取込</h2>
      <p className="muted small">
        列: headword,pos,meaning,usage,example_en,example_ja（1 行目の見出しは省略可）。同じ見出し語の行は 1 つの単語の複数の語義になります。例文の対象語は自動で探しますが、不規則変化は{' '}
        {'{{bore}}'} のように囲んでください。
      </p>
      <label className="btn subtle file-btn">
        ファイルを選択
        <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => onFile(e.target.files?.[0])} hidden />
      </label>
      <textarea
        className="input mono"
        rows={7}
        placeholder={SAMPLE}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setPreview(null);
          setResult(null);
        }}
      />
      <div className="row gap">
        <button className="btn" onClick={() => setPreview(parseWordCsv(text))} disabled={!text.trim()}>
          プレビュー
        </button>
        <button className="btn subtle" onClick={() => setText(SAMPLE)}>
          サンプルを入れる
        </button>
      </div>

      {preview && (
        <section className="preview">
          <h3>
            プレビュー: {preview.words.length} 語・{preview.words.reduce((n, w) => n + w.senses.length, 0)} 語義
          </h3>
          {preview.errors.length > 0 && (
            <ul className="warn small">
              {preview.errors.map((e, i) => (
                <li key={i}>
                  {e.line} 行目: {e.message}
                </li>
              ))}
            </ul>
          )}
          <ul className="preview-list">
            {preview.words.map((w) => (
              <li key={w.headword}>
                <div>
                  <strong>{w.headword}</strong> <span className="muted small">{POS_LABELS[w.pos]}</span>{' '}
                  {existing.has(w.headword.toLowerCase()) ? (
                    <span className="chip">既存の語に追加</span>
                  ) : (
                    <span className="chip new">新規</span>
                  )}
                </div>
                <ol>
                  {w.senses.map((s, i) => (
                    <li key={i}>
                      {s.meaning}
                      {s.usage && <span className="muted"> ／ {s.usage}</span>}
                      {s.unmarked && <span className="warn small"> （例文中に対象語が見つからず穴埋めなし）</span>}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
          <button className="btn primary big" onClick={commit} disabled={busy || preview.words.length === 0}>
            {preview.words.length} 語を取り込む
          </button>
        </section>
      )}

      {result && (
        <p className="ok">
          取り込み完了: 新規 {result.newWords} 語、既存 {result.mergedWords} 語に追加、語義 {result.addedSenses} 件追加
          {result.skippedSenses > 0 && `（重複 ${result.skippedSenses} 件はスキップ）`}
        </p>
      )}
    </div>
  );
}
