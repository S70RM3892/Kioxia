import type { Settings } from '../db/types';
import { PRESETS, matchesPreset } from '../lib/presets';

/** 「こんな人用」の設定をまとめて選ぶ */
export function PresetPicker({ settings, onPick }: { settings: Partial<Settings>; onPick: (patch: Partial<Settings>) => void }) {
  return (
    <div className="presets" role="radiogroup" aria-label="おすすめ設定">
      {PRESETS.map((p) => {
        const on = matchesPreset(settings, p);
        return (
          <button key={p.id} type="button" role="radio" aria-checked={on} className={on ? 'preset on' : 'preset'} onClick={() => onPick(p.patch)}>
            <span className="preset-label">{p.label}</span>
            <span className="preset-who">{p.who}</span>
            <span className="preset-what">{p.what}</span>
          </button>
        );
      })}
    </div>
  );
}
