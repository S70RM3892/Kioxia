import { useEffect, useState } from 'react';
import { STAGE_LABELS, type Settings, type Stage } from '../db/types';
import { getHomeStats, type HomeStats } from '../db/repo';

export default function Home({
  settings,
  onStart,
  onSettings,
}: {
  settings: Settings;
  onStart: () => void;
  onSettings: (patch: Partial<Settings>) => void;
}) {
  const [stats, setStats] = useState<HomeStats | null>(null);

  useEffect(() => {
    getHomeStats(settings).then(setStats);
  }, [settings]);

  const total = stats ? stats.due + stats.newCount + stats.unlockCount : 0;

  return (
    <div className="screen home">
      <h1 className="app-title">単語道場</h1>
      <div className="stat-grid">
        <div className="stat">
          <div className="stat-num">{stats?.due ?? '–'}</div>
          <div className="stat-label">復習</div>
        </div>
        <div className="stat">
          <div className="stat-num">{stats?.newCount ?? '–'}</div>
          <div className="stat-label">新しい語義</div>
          {stats && stats.unlockCount > 0 && <div className="stat-sub">＋新形式 {stats.unlockCount}</div>}
        </div>
        <div className="stat">
          <div className="stat-num">{stats?.streak ?? '–'}</div>
          <div className="stat-label">連続日数</div>
        </div>
      </div>
      <div className="segmented" role="radiogroup" aria-label="新しい語の範囲">
        {(Object.keys(STAGE_LABELS) as Stage[]).map((st) => (
          <button
            key={st}
            role="radio"
            aria-checked={(settings.stage ?? 'all') === st}
            className={(settings.stage ?? 'all') === st ? 'seg on' : 'seg'}
            onClick={() => onSettings({ stage: st })}
          >
            {STAGE_LABELS[st]}
          </button>
        ))}
      </div>
      <button className="btn primary big" onClick={onStart} disabled={!stats || total === 0}>
        {stats && total === 0 ? '今日の学習は完了' : '学習をはじめる'}
      </button>
      {stats && (
        <p className="muted center small">
          登録語数 {stats.words}・今日の解答 {stats.reviewedToday} 回・新しい語義 {settings.dailyNewLimit}/日・新形式 {settings.dailyUnlockLimit}/日
        </p>
      )}
    </div>
  );
}
