import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { Settings } from './db/types';
import { ensureSeedIfNeeded, getSettings, saveSettings } from './db/repo';
import { getDb } from './db/db';
import type { SessionPlan } from './db/extras';
import Home from './screens/Home';
import Study from './screens/Study';
import Words from './screens/Words';
import Import from './screens/Import';
import SettingsScreen from './screens/Settings';
import Triage from './screens/Triage';
import Onboarding from './screens/Onboarding';
import { installSyncTriggers, onSyncApplied, requestSync } from './sync/controller';

// 統計とテストは開いたときに読み込む
const StatsScreen = lazy(() => import('./screens/Stats'));
const TestMode = lazy(() => import('./screens/TestMode'));

export type Screen = 'home' | 'study' | 'words' | 'stats' | 'import' | 'settings' | 'triage' | 'test';

const TABS: { id: Screen; label: string; icon: string }[] = [
  { id: 'home', label: 'ホーム', icon: '⌂' },
  { id: 'words', label: '単語一覧', icon: '≡' },
  { id: 'stats', label: '統計', icon: '▤' },
  { id: 'import', label: '取込', icon: '⇩' },
  { id: 'settings', label: '設定', icon: '⚙' },
];

const TAB_SCREENS: Screen[] = ['home', 'words', 'stats', 'import', 'settings'];

/** URL のハッシュ（#/settings など）と画面を対応させる。GitHub Pages のサブパスでも再読み込みで同じ画面に戻れる */
function screenFromHash(): Screen {
  const h = location.hash.replace(/^#\/?/, '') as Screen;
  // 学習・仕分け・テストの途中で再読み込みしたらホームから（中断した学習は「続きから」で再開できる）
  return TAB_SCREENS.includes(h) ? h : 'home';
}

export default function App() {
  const [screen, setScreenState] = useState<Screen>(screenFromHash);
  const [plan, setPlan] = useState<SessionPlan>({ kind: 'normal' });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 組み込みデータの投入状況。null = 完了。最初の区切りが済むまでは学習画面を出さない */
  const [seeding, setSeeding] = useState<{ done: number; total: number } | null>({ done: 0, total: 0 });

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

  useEffect(() => {
    (async () => {
      try {
        setSettings(await getSettings());
        setOnboarding(!(await getDb().meta.get('onboarded')));
        // 初回は数千語を投入するので裏で区切りながら進める（はじめにの画面はその間に見られる）
        await ensureSeedIfNeeded((done, total) => setSeeding({ done, total }));
        setSeeding(null);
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

  const startStudy = useCallback(
    (p: SessionPlan) => {
      setPlan(p);
      setScreen('study');
    },
    [setScreen],
  );
  const backHome = useCallback(() => {
    setScreen('home');
    void requestSync('session-end');
  }, [setScreen]);

  if (error) return <div className="boot">データベースを開けませんでした: {error}</div>;
  if (!settings) return <div className="boot">読み込み中…</div>;

  if (onboarding) {
    return (
      <Onboarding
        onDone={() => {
          setOnboarding(false);
          void getDb().meta.put({ key: 'onboarded', value: Date.now() });
        }}
      />
    );
  }

  if (seeding && seeding.done === 0) return <div className="boot">単語データを準備中…</div>;

  if (screen === 'study') return <Study key={JSON.stringify(plan)} settings={settings} plan={plan} onExit={backHome} />;
  if (screen === 'triage') return <Triage settings={settings} onExit={backHome} onStudy={() => startStudy({ kind: 'normal' })} />;
  if (screen === 'test')
    return (
      <Suspense fallback={<div className="boot">読み込み中…</div>}>
        <TestMode settings={settings} onExit={backHome} />
      </Suspense>
    );

  return (
    <div className="app">
      <main className="main">
        {screen === 'home' && (
          <Home
            key={seeding ? 'seeding' : 'ready'}
            seeding={seeding}
            settings={settings}
            onStart={startStudy}
            onSettings={updateSettings}
            onTriage={() => setScreen('triage')}
            onTest={() => setScreen('test')}
          />
        )}
        {screen === 'words' && <Words />}
        {screen === 'stats' && (
          <Suspense fallback={<div className="boot">読み込み中…</div>}>
            <StatsScreen onStudyWeak={() => startStudy({ kind: 'weak' })} />
          </Suspense>
        )}
        {screen === 'import' && <Import />}
        {screen === 'settings' && (
          <SettingsScreen settings={settings} onChange={updateSettings} onShowOnboarding={() => setOnboarding(true)} />
        )}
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
