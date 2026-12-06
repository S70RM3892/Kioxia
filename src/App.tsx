import { useCallback, useEffect, useState } from 'react';
import type { Settings } from './db/types';
import { ensureSeedIfNeeded, getSettings, saveSettings } from './db/repo';
import Home from './screens/Home';
import Study from './screens/Study';
import Words from './screens/Words';
import Import from './screens/Import';
import SettingsScreen from './screens/Settings';
import { installSyncTriggers, onSyncApplied, requestSync } from './sync/controller';

export type Screen = 'home' | 'study' | 'words' | 'import' | 'settings';

const TABS: { id: Screen; label: string; icon: string }[] = [
  { id: 'home', label: 'ホーム', icon: '⌂' },
  { id: 'words', label: '単語一覧', icon: '≡' },
  { id: 'import', label: '取込', icon: '⇩' },
  { id: 'settings', label: '設定', icon: '⚙' },
];

const SCREENS: Screen[] = ['home', 'study', 'words', 'import', 'settings'];

/** URL のハッシュ（#/settings など）と画面を対応させる。GitHub Pages のサブパスでも再読み込みで同じ画面に戻れる */
function screenFromHash(): Screen {
  const h = location.hash.replace(/^#\/?/, '') as Screen;
  // 学習途中の再読み込みはホームから（中断した学習は「続きから」で再開できる）
  return SCREENS.includes(h) && h !== 'study' ? h : 'home';
}

export default function App() {
  const [screen, setScreenState] = useState<Screen>(screenFromHash);
  const setScreen = useCallback((s: Screen) => {
    setScreenState(s);
    const hash = s === 'home' ? '' : `#/${s}`;
    if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname + location.search);
  }, []);
  useEffect(() => {
    const onHash = () => setScreenState(screenFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        await ensureSeedIfNeeded();
        setSettings(await getSettings());
        installSyncTriggers();
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  // 同期で設定が変わったら読み直す
  useEffect(() => onSyncApplied(() => void getSettings().then(setSettings)), []);

  useEffect(() => {
    if (settings) document.documentElement.dataset.theme = settings.theme;
  }, [settings?.theme]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    setSettings(await saveSettings(patch));
  }, []);

  if (error) return <div className="boot">データベースを開けませんでした: {error}</div>;
  if (!settings) return <div className="boot">読み込み中…</div>;

  if (screen === 'study') {
    return <Study
        settings={settings}
        onExit={() => {
          setScreen('home');
          void requestSync('session-end');
        }}
      />;
  }

  return (
    <div className="app">
      <main className="main">
        {screen === 'home' && <Home settings={settings} onStart={() => setScreen('study')} onSettings={updateSettings} />}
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
