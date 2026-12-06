/**
 * 設定の「同期」欄。supabase-js を含むので遅延読み込みする。
 * サインインしなくてもアプリはすべて使える（データは端末内）。
 */
import { useEffect, useState } from 'react';
import { getSyncStatus, requestSync, setSyncAccount, subscribeSync, type SyncStatus } from '../sync/controller';
import { currentUser, signIn, signOut, signUp } from '../sync/supabase';

function fmt(t: number | null): string {
  if (!t) return 'まだ同期していません';
  const d = new Date(t);
  const today = new Date();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === today.toDateString() ? `今日 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export default function SyncPanel() {
  const [status, setStatus] = useState<SyncStatus>(getSyncStatus());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [user, setUser] = useState<string | null | undefined>(undefined);

  useEffect(() => subscribeSync(setStatus), []);
  useEffect(() => {
    currentUser()
      .then((u) => setUser(u?.email ?? null))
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

  const valid = /.+@.+\..+/.test(email) && password.length >= 8;
  return (
    <form className="sync-panel" onSubmit={(e) => e.preventDefault()}>
      <p className="muted small">
        サインインすると、学習記録・自分で追加した単語・設定を複数の端末で同期します。サインインしなくても、すべての機能をこの端末だけで使えます。
      </p>
      <label className="field">
        <span>メールアドレス</span>
        <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="field">
        <span>パスワード（8 文字以上）</span>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <div className="row gap">
        <button
          className="btn primary"
          type="submit"
          disabled={busy || !valid}
          onClick={() =>
            run(async () => {
              const u = await signIn(email.trim(), password);
              setUser(u.email ?? email);
              setSyncAccount(u.email ?? email);
              setPassword('');
              await requestSync('sign-in');
            })
          }
        >
          サインイン
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy || !valid}
          onClick={() =>
            run(async () => {
              const r = await signUp(email.trim(), password);
              if (r.needsConfirmation) {
                setMsg('確認メールを送りました。メールのリンクを開いてから、ここでサインインしてください。');
              } else {
                const u = await currentUser();
                setUser(u?.email ?? email);
                setSyncAccount(u?.email ?? email);
                await requestSync('sign-up');
              }
            })
          }
        >
          新規登録
        </button>
      </div>
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="error">{err}</p>}
    </form>
  );
}
