import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { skinOf, type Settings } from './db/types';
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
import { setFlamesEnabled } from './components/Flame';
import { FeedbackSheet } from './components/FeedbackSheet';
import { flushFeedback } from './lib/feedback';
import { installSyncTriggers, onSyncApplied, requestSync } from './sync/controller';

// 統計・テスト・ランキングは開いたときに読み込む
const StatsScreen = lazy(() => import('./screens/Stats'));
const RankingScreen = lazy(() => import('./screens/Ranking'));
const TestMode = lazy(() => import('./screens/TestMode'));
// 長文読解（本文データごと、開いたときに読み込む）
const Reading = lazy(() => import('./screens/Reading'));
// 聞き流し
const Listen = lazy(() => import('./screens/Listen'));
// 語源博物館（展示データごと、開いたときに読み込む）
const Museum = lazy(() => import('./screens/Museum'));

export type Screen = 'home' | 'study' | 'words' | 'stats' | 'ranking' | 'import' | 'settings' | 'triage' | 'test' | 'reading' | 'listen' | 'museum';

/** タブのアイコン（24px の線画。色は currentColor） */
const ICON_PATHS: Record<string, string[]> = {
  home: ['M4 11.5 12 5l8 6.5', 'M6.5 10v8.5h11V10'],
  words: ['M5 5.5h6.5a2 2 0 0 1 2 2V19a2 2 0 0 0-2-2H5z', 'M19 5.5h-3.5a2 2 0 0 0-2 2V19a2 2 0 0 1 2-2H19z'],
  stats: ['M6 19v-6', 'M12 19V6', 'M18 19v-9'],
  // 表彰台
  ranking: ['M9 19V9.5h6V19', 'M4 19v-5.5h5', 'M15 15.5h5V19', 'M3 19h18', 'M12 4.5v2.5'],
  settings: ['M5 8h9', 'M18 8h1', 'M5 16h1', 'M10 16h9', 'M16 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z', 'M8 13.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z'],
};
function TabIcon({ id }: { id: string }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {(ICON_PATHS[id] ?? []).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

const TABS: { id: Screen; label: string }[] = [
  { id: 'home', label: 'ホーム' },
  { id: 'words', label: '単語' },
  { id: 'stats', label: '統計' },
  { id: 'ranking', label: 'ランキング' },
  { id: 'settings', label: '設定' },
];

/** 再読み込みで戻れる画面（取込はタブにないが #/import で開ける） */
const TAB_SCREENS: Screen[] = ['home', 'words', 'stats', 'ranking', 'import', 'settings'];
/** タブにない画面は、どのタブの中にあるか */
const TAB_OF: Partial<Record<Screen, Screen>> = { import: 'words' };

/** URL のハッシュ（#/settings など）と画面を対応させる。GitHub Pages のサブパスでも再読み込みで同じ画面に戻れる */
function screenFromHash(): Screen {
  const h = location.hash.replace(/^#\/?/, '') as Screen;
  // 学習・仕分け・テストの途中で再読み込みしたらホームから（学習は解いた分がすべて記録済みなので、はじめるとそのまま続きから）
  return TAB_SCREENS.includes(h) ? h : 'home';
}

export default function App() {
  const [screen, setScreenState] = useState<Screen>(screenFromHash);
  const [plan, setPlan] = useState<SessionPlan>({ kind: 'normal' });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 意見を送るシート（どの画面から・どの問題について） */
  const [feedback, setFeedback] = useState<{ screen: string; context?: string } | null>(null);
  const feedbackSheet = feedback && <FeedbackSheet screen={feedback.screen} context={feedback.context} onClose={() => setFeedback(null)} />;
  useEffect(() => {
    void flushFeedback();
  }, []);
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
  // 読み直しの間に手元で変えた設定を、古い読み込み結果で上書きしない
  useEffect(
    () => onSyncApplied(() => void getSettings().then((s) => setSettings((prev) => (!prev || s.updatedAt >= prev.updatedAt ? s : prev)))),
    [],
  );

  useEffect(() => {
    if (!settings) return;
    const skin = skinOf(settings);
    document.documentElement.dataset.skin = skin;
    document.documentElement.dataset.theme = skin === 'bento' ? 'light' : 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', skin === 'bento' ? '#f2f2f7' : skin === 'glass' ? '#0b0b14' : '#000000');
  }, [settings?.skin, settings?.theme]);

  useEffect(() => {
    if (settings) setFlamesEnabled(settings.flames !== false);
  }, [settings?.flames]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const saved = await saveSettings(patch);
    setSettings((prev) => (!prev || saved.updatedAt >= prev.updatedAt ? saved : prev));
  }, []);

  /**
   * 画面の切り替えの演出。押した位置から幕が広がり（cover）、画面を入れ替えてから幕が引く（reveal）。
   * 見た目はスキンごとに CSS で変える。「動きを減らす」設定ではすぐ切り替える。
   */
  const [curtain, setCurtain] = useState<{ kind: 'start' | 'exit'; phase: 'cover' | 'reveal'; x: number; y: number } | null>(null);
  const pointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight * 0.8 });
  const busy = useRef(false);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      // 押した位置を要素に伝える（グラスの波紋など）
      const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.choice, .btn, .seg, .tab, .reveal-btn, .kind, .skin-opt');
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--rx', `${e.clientX - r.left}px`);
      el.style.setProperty('--ry', `${e.clientY - r.top}px`);
      el.removeAttribute('data-ripple');
      void el.offsetWidth;
      el.setAttribute('data-ripple', '');
    };
    window.addEventListener('pointerdown', onDown, { passive: true });
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);
  const withCurtain = useCallback((kind: 'start' | 'exit', swap: () => void) => {
    if (busy.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      swap();
      return;
    }
    busy.current = true;
    const { x, y } = pointer.current;
    const cover = kind === 'start' ? 300 : 200;
    setCurtain({ kind, phase: 'cover', x, y });
    window.setTimeout(() => {
      swap();
      setCurtain({ kind, phase: 'reveal', x, y });
      window.setTimeout(() => {
        setCurtain(null);
        busy.current = false;
      }, 380);
    }, cover);
  }, []);
  const curtainEl = curtain && (
    <div
      className={`curtain ${curtain.kind} ${curtain.phase}`}
      style={{ '--lx': `${curtain.x}px`, '--ly': `${curtain.y}px` } as CSSProperties}
      aria-hidden="true"
    />
  );

  const startStudy = useCallback(
    (p: SessionPlan) => {
      withCurtain('start', () => {
        setPlan(p);
        setScreen('study');
      });
    },
    [setScreen, withCurtain],
  );
  /** 長文読解を開く（学習の開始と同じ幕） */
  const openReading = useCallback(() => {
    withCurtain('start', () => setScreen('reading'));
  }, [setScreen, withCurtain]);
  /** 設定の「同期」欄を開く */
  const openSync = useCallback(() => {
    setScreen('settings');
    requestAnimationFrame(() => document.getElementById('sync')?.scrollIntoView({ block: 'start' }));
  }, [setScreen]);
  const backHome = useCallback(() => {
    withCurtain('exit', () => {
      setScreen('home');
      void requestSync('session-end');
    });
  }, [setScreen, withCurtain]);

  if (error) return <div className="boot">データベースを開けませんでした: {error}</div>;
  if (!settings) return <div className="boot">読み込み中…</div>;

  if (onboarding) {
    return (
      <Onboarding
        settings={settings}
        onPreset={updateSettings}
        onDone={() => {
          setOnboarding(false);
          void getDb().meta.put({ key: 'onboarded', value: Date.now() });
        }}
      />
    );
  }

  if (seeding && seeding.done === 0) return <div className="boot">単語データを準備中…</div>;

  if (screen === 'study')
    return (
      <>
        <Study key={JSON.stringify(plan)} settings={settings} plan={plan} onExit={backHome} onFeedback={(context) => setFeedback({ screen: 'study', context })} />
        {feedbackSheet}
        {curtainEl}
      </>
    );
  if (screen === 'triage')
    return (
      <>
        <Triage settings={settings} onExit={backHome} onStudy={() => startStudy({ kind: 'normal' })} />
        {curtainEl}
      </>
    );
  if (screen === 'reading')
    return (
      <>
        <Suspense fallback={<div className="boot">読み込み中…</div>}>
          <Reading settings={settings} onExit={backHome} onStudyWord={(wordId) => startStudy({ kind: 'word', wordId })} />
        </Suspense>
        {curtainEl}
      </>
    );
  if (screen === 'museum')
    return (
      <>
        <Suspense fallback={<div className="boot">読み込み中…</div>}>
          <Museum settings={settings} onExit={backHome} onStudyWord={(wordId) => startStudy({ kind: 'word', wordId })} />
        </Suspense>
        {curtainEl}
      </>
    );
  if (screen === 'listen')
    return (
      <>
        <Suspense fallback={<div className="boot">読み込み中…</div>}>
          <Listen onExit={backHome} />
        </Suspense>
        {curtainEl}
      </>
    );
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
            onReading={openReading}
            onListen={() => withCurtain('start', () => setScreen('listen'))}
            onMuseum={() => withCurtain('start', () => setScreen('museum'))}
            onFeedback={() => setFeedback({ screen: 'home' })}
          />
        )}
        {screen === 'words' && <Words onImport={() => setScreen('import')} />}
        {screen === 'stats' && (
          <Suspense fallback={<div className="boot">読み込み中…</div>}>
            <StatsScreen onStudyWeak={() => startStudy({ kind: 'weak' })} />
          </Suspense>
        )}
        {screen === 'ranking' && (
          <Suspense fallback={<div className="boot">読み込み中…</div>}>
            <RankingScreen onOpenSync={openSync} />
          </Suspense>
        )}
        {screen === 'import' && <Import />}
        {screen === 'settings' && (
          <SettingsScreen settings={settings} onChange={updateSettings} onShowOnboarding={() => setOnboarding(true)} onFeedback={() => setFeedback({ screen: 'settings' })} />
        )}
      </main>
      <nav className="tabbar" aria-label="メニュー">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={(TAB_OF[screen] ?? screen) === t.id ? 'tab active' : 'tab'}
            onClick={() => setScreen(t.id)}
            aria-current={(TAB_OF[screen] ?? screen) === t.id ? 'page' : undefined}
          >
            <span className="tab-icon">
              <TabIcon id={t.id} />
            </span>
            <span className="tab-label">{t.label}</span>
          </button>
        ))}
      </nav>
      {feedbackSheet}
      {curtainEl}
    </div>
  );
}
