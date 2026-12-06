import { useState } from 'react';
import type { Settings } from '../db/types';
import { exportAll, importAll } from '../db/repo';

export default function SettingsScreen({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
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
        <span>1 日の新規カード上限</span>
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

      <label className="toggle">
        <input
          type="checkbox"
          checked={settings.theme === 'light'}
          onChange={(e) => onChange({ theme: e.target.checked ? 'light' : 'dark' })}
        />
        <span>ライトテーマ</span>
      </label>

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
    </div>
  );
}
