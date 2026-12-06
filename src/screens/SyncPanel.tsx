/**
 * 設定の「同期」欄（名前 + 合言葉）。supabase-js を含むので遅延読み込みする。
 * サインインしなくてもアプリはすべて使える（データは端末内）。
 */
import { useEffect, useState } from 'react';
import { getSyncStatus, requestSync, setSyncAccount, subscribeSync, type SyncStatus } from '../sync/controller';
import { currentUser, displayName, signIn, signOut, signUp } from '../sync/supabase';
import { NAME_MAX, nameProblem, passphraseProblem } from '../sync/account';

function fmt(t: number | null): string {
  if (!t) return 'まだ同期していません';
  const d = new Date(t);
  const today = new Date();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === today.toDateString() ? `今日 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export default function SyncPanel() {
  const [status, setStatus] = useState<SyncStatus>(getSyncStatus());
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [show, setShow] = useState(false);
  /** パスワード管理の自動入力の種類（はじめて = new-password、つづきから = current-password） */
  const [mode, setMode] = useState<'new' | 'existing'>('existing');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [user, setUser] = useState<string | null | undefined>(undefined);

  useEffect(() => subscribeSync(setStatus), []);
  useEffect(() => {
    currentUser()
      .then((u) => setUser(displayName(u)))
      .catch(() => setUser(null));
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (user === undefined) return <p className="muted small">読み込み中…</p>;

  if (user) {
    return (
      <div className="sync-panel">
        <p>
          <strong>{user}</strong> でサインイン中
        </p>
        <p className="muted small" aria-live="polite">
          {status.phase === 'syncing' ? '同期しています…' : `最終同期: ${fmt(status.lastSyncedAt)}`}
        </p>
        {status.error && <p className="error">同期できませんでした: {status.error}</p>}
        <div className="row gap">
          <button className="btn" disabled={busy || status.phase === 'syncing'} onClick={() => void requestSync('manual')}>
            今すぐ同期
          </button>
          <button
            className="btn subtle"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await signOut();
                setSyncAccount(null);
                setUser(null);
                setMsg('サインアウトしました。この端末のデータはそのまま残ります。');
              })
            }
          >
            サインアウト
          </button>
        </div>
        {msg && <p className="ok">{msg}</p>}
        {err && <p className="error">{err}</p>}
      </div>
    );
  }

  const problem = nameProblem(name) ?? passphraseProblem(passphrase);
  const touched = name !== '' || passphrase !== '';
  const enter = (fn: (n: string, p: string) => Promise<import('@supabase/supabase-js').User>) =>
    run(async () => {
      const u = await fn(name, passphrase);
      const shown = displayName(u);
      setUser(shown);
      setSyncAccount(shown);
      setPassphrase('');
      await requestSync('sign-in');
    });
  return (
    <form className="sync-panel" onSubmit={(e) => e.preventDefault()}>
      <p className="muted small">
        名前と合言葉で入ると、学習記録・自分で追加した単語・設定を複数の端末で同期し、ランキングに参加できます。入らなくても、すべての機能をこの端末だけで使えます。
      </p>
      <label className="field">
        <span>名前（{NAME_MAX} 文字まで）</span>
        <input
          className="input"
          type="text"
          name="username"
          autoComplete="username"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={NAME_MAX * 2}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        <span>合言葉（6 文字以上）</span>
        <span className="row gap">
          <input
            className="input grow"
            type={show ? 'text' : 'password'}
            name="password"
            autoComplete={mode === 'new' ? 'new-password' : 'current-password'}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
          />
          <button className="btn subtle pass-toggle" type="button" aria-pressed={show} onClick={() => setShow((v) => !v)}>
            {show ? '隠す' : '表示'}
          </button>
        </span>
      </label>
      {touched && problem && <p className="muted small">{problem}</p>}
      <p className="muted small">
        合言葉を忘れると元に戻せません（メールを使わないので再発行できません）。名前はランキングでほかの人に表示されます。
      </p>
      <div className="row gap">
        <button
          className="btn primary"
          type="button"
          disabled={busy || !!problem}
          onFocus={() => setMode('new')}
          onPointerDown={() => setMode('new')}
          onClick={() => enter(signUp)}
        >
          はじめて（登録）
        </button>
        <button
          className="btn"
          type="submit"
          disabled={busy || !!problem}
          onFocus={() => setMode('existing')}
          onPointerDown={() => setMode('existing')}
          onClick={() => enter(signIn)}
        >
          つづきから（サインイン）
        </button>
      </div>
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </form>
  );
}
