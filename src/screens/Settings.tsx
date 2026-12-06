import { lazy, Suspense, useState } from 'react';
import type { Settings } from '../db/types';
import { exportAll, importAll } from '../db/repo';
import { speak, speechSupported } from '../lib/speech';

const SyncPanel = lazy(() => import('./SyncPanel'));

export default function SettingsScreen({
  settings,
  onChange,
  onShowOnboarding,
}: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onShowOnboarding: () => void;
}) {
  const [msg, setMsg] = useState<string | null>(null);

  const doExport = async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    const d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `tango-dojo-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setMsg('書き出しました');
  };

  const doImport = async (f: File | undefined) => {
    if (!f) return;
    try {
      const r = await importAll(JSON.parse(await f.text()));
      setMsg(`読み込みました（${r.upserted} 件を更新）。再読み込みで反映されます。`);
    } catch (e) {
      setMsg(`読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="screen settings">
      <h2>設定</h2>

      <label className="field">
        <span>
          目標正答率（定着率）: <strong>{Math.round(settings.desiredRetention * 100)}%</strong>
        </span>
        <input
          type="range"
          min={0.8}
          max={0.97}
          step={0.01}
          value={settings.desiredRetention}
          onChange={(e) => onChange({ desiredRetention: Number(e.target.value) })}
        />
        <span className="muted small">高いほど復習が増えます（既定 90%）</span>
      </label>

      <label className="field">
        <span>1 日の新しい語義の上限（英→日の新規カード）</span>
        <input
          className="input"
          type="number"
          min={0}
          max={200}
          value={settings.dailyNewLimit}
          onChange={(e) => {
            const n = Math.max(0, Math.min(200, Math.floor(Number(e.target.value) || 0)));
            onChange({ dailyNewLimit: n });
          }}
        />
      </label>

      <label className="field">
        <span>1 日の新しい出題形式の上限（日→英・穴埋めの新規カード）</span>
        <input
          className="input"
          type="number"
          min={0}
          max={200}
          value={settings.dailyUnlockLimit}
          onChange={(e) => {
            const n = Math.max(0, Math.min(200, Math.floor(Number(e.target.value) || 0)));
            onChange({ dailyUnlockLimit: n });
          }}
        />
        <span className="muted small">英→日に正解した語義は、翌日以降に日→英・穴埋めでも出ます。この枠は新しい語義の枠とは別です</span>
      </label>

      <label className="toggle">
        <input
          type="checkbox"
          checked={settings.recallFirst}
          onChange={(e) => onChange({ recallFirst: e.target.checked })}
        />
        <span>
          先に思い出す
          <span className="muted small block">選択肢を見る前に、まず自力で思い出す</span>
        </span>
      </label>

      <h3>音声</h3>
      {speechSupported() ? (
        <>
          <label className="toggle">
            <input type="checkbox" checked={settings.autoPlay} onChange={(e) => onChange({ autoPlay: e.target.checked })} />
            <span>
              自動で読み上げる
              <span className="muted small block">英→日は出題時に、ほかの形式は解答後に見出し語を読み上げます</span>
            </span>
          </label>
          <label className="field">
            <span>
              読み上げの速さ: <strong>{settings.speechRate.toFixed(1)}</strong>
            </span>
            <input
              type="range"
              min={0.6}
              max={1.4}
              step={0.1}
              value={settings.speechRate}
              onChange={(e) => onChange({ speechRate: Number(e.target.value) })}
            />
          </label>
          <div className="row gap">
            <button className="btn" onClick={() => speak('The quick brown fox jumps over the lazy dog.', settings.speechRate)}>
              試しに聞く
            </button>
          </div>
        </>
      ) : (
        <p className="muted small">この端末・ブラウザでは読み上げが使えません（リスニング問題は出ません）。</p>
      )}

      <h3>操作</h3>
      <label className="field">
        <span>正解したら自動で次へ</span>
        <select
          className="input"
          value={settings.autoAdvanceMs}
          onChange={(e) => onChange({ autoAdvanceMs: Number(e.target.value) })}
        >
          <option value={0}>しない</option>
          <option value={600}>0.6 秒後</option>
          <option value={900}>0.9 秒後</option>
          <option value={1500}>1.5 秒後</option>
          <option value={2500}>2.5 秒後</option>
        </select>
        <span className="muted small">画面に触れると止まり、「難しかった」「簡単」を選べます</span>
      </label>

      <h3>夜</h3>
      <label className="field">
        <span>夜の区切り</span>
        <input
          className="input"
          type="time"
          value={settings.nightCutoff}
          onChange={(e) => onChange({ nightCutoff: e.target.value })}
        />
        <span className="muted small">
          この時刻を過ぎたら、ホームは新しい語を勧めず「今日はここまで」と表示します（復習はできます）。空欄で無効。
        </span>
      </label>
      {settings.nightCutoff && (
        <button className="btn ghost small" onClick={() => onChange({ nightCutoff: '' })}>
          夜の区切りを無効にする
        </button>
      )}

      <label className="toggle">
        <input
          type="checkbox"
          checked={settings.theme === 'light'}
          onChange={(e) => onChange({ theme: e.target.checked ? 'light' : 'dark' })}
        />
        <span>ライトテーマ</span>
      </label>

      <button className="btn ghost small" onClick={onShowOnboarding}>
        はじめにの案内をもう一度見る
      </button>

      <h3>同期</h3>
      <Suspense fallback={<p className="muted small">読み込み中…</p>}>
        <SyncPanel />
      </Suspense>

      <h3>データ</h3>
      <div className="row gap">
        <button className="btn" onClick={doExport}>
          JSON で書き出し
        </button>
        <label className="btn file-btn">
          JSON を読み込み
          <input type="file" accept="application/json,.json" hidden onChange={(e) => doImport(e.target.files?.[0])} />
        </label>
      </div>
      <p className="muted small">読み込みは更新日時の新しい方を残してマージします（上書き消去はしません）。</p>
      {msg && <p className="ok">{msg}</p>}

      <h3>クレジット</h3>
      <dl className="credits">
        <dt>組み込み単語データ</dt>
        <dd>
          日本語の意味・語法・例文・訳は、すべてこのアプリのために書き下ろしたものです。
          市販の単語集・辞書からの転載はありません。頻度順位はおおよその目安です。
        </dd>
        <dt>単語のレベル（CEFR）</dt>
        <dd>
          The CEFR-J Wordlist Version 1.5. Compiled by Yukio Tono, Tokyo University of Foreign Studies. Retrieved from
          http://www.cefr-j.org/download.html（東京外国語大学 投野由紀夫研究室）
        </dd>
        <dd>
          Octanove Vocabulary Profile for C1/C2 levels, version 1.0（Octanove Labs、CC BY-SA 4.0
          https://creativecommons.org/licenses/by-sa/4.0/）
        </dd>
        <dd>
          各語のレベルは上記の語彙表を参照して付けたものです（どちらにも載っていない熟語などは推定）。語彙表そのものは収録していません。
        </dd>
        <dt>ソフトウェア</dt>
        <dd>React（MIT）、Dexie.js（Apache-2.0）、ts-fsrs（MIT）、Vite・vite-plugin-pwa（MIT）、Workbox（MIT）</dd>
      </dl>
    </div>
  );
}
