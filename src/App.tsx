import { useCallback, useEffect, useState } from 'react';
import type { Settings } from './db/types';
import { ensureSeed, getSettings, saveSettings, type SeedFile } from './db/repo';
import seed from './data/seed.json';
import Home from './screens/Home';
import Study from './screens/Study';
import Words from './screens/Words';
import Import from './screens/Import';
import SettingsScreen from './screens/Settings';

export type Screen = 'home' | 'study' | 'words' | 'import' | 'settings';

const TABS: { id: Screen; label: string; icon: string }[] = [
  { id: 'home', label: 'ホーム', icon: '⌂' },
  { id: 'words', label: '単語一覧', icon: '≡' },
  { id: 'import', label: '取込', icon: '⇩' },
  { id: 'settings', label: '設定', icon: '⚙' },
];

export default function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        await ensureSeed(seed as SeedFile);
        setSettings(await getSettings());
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  useEffect(() => {
    if (settings) document.documentElement.dataset.theme = settings.theme;
  }, [settings?.theme]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    setSettings(await saveSettings(patch));
  }, []);

  if (error) return <div className="boot">データベースを開けませんでした: {error}</div>;
  if (!settings) return <div className="boot">読み込み中…</div>;

  if (screen === 'study') {
    return <Study settings={settings} onExit={() => setScreen('home')} />;
  }

  return (
    <div className="app">
      <main className="main">
        {screen === 'home' && <Home settings={settings} onStart={() => setScreen('study')} />}
        {screen === 'words' && <Words />}
        {screen === 'import' && <Import />}
        {screen === 'settings' && <SettingsScreen settings={settings} onChange={updateSettings} />}
      </main>
      <nav className="tabbar" aria-label="メニュー">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={screen === t.id ? 'tab active' : 'tab'}
            onClick={() => setScreen(t.id)}
            aria-current={screen === t.id ? 'page' : undefined}
          >
            <span className="tab-icon" aria-hidden>
              {t.icon}
            </span>
            <span className="tab-label">{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
