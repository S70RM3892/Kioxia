/**
 * Supabase との通信（認証と同期の Transport）。supabase-js ごと遅延読み込みされる。
 */
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { AUTH_STORAGE_KEY, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';
import { authErrorMessage, MSG_SIGNUP_UNAVAILABLE, nameToEmail } from './account';
import { isMissingColumnError, normalizeRow, RANKING_LIMIT, type RankingRow } from '../lib/ranking';
import { syncOnce, resetSyncState, type PageKey, type RemoteRow, type SyncResult, type Transport } from './engine';

let client: SupabaseClient | null = null;

export function getClient(): SupabaseClient {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: AUTH_STORAGE_KEY, detectSessionInUrl: true },
    });
  }
  return client;
}

function fail(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`${what}: ${error.message}`);
}

export function supabaseTransport(sb: SupabaseClient, userId: string): Transport {
  return {
    async cursor() {
      const { data, error } = await sb.rpc('sync_cursor');
      fail('カーソル取得', error);
      return Number(data);
    },
    async pull(table: string, since: number, after: PageKey | null, limit: number) {
      let q = sb
        .from(table)
        .select(table === 'cards' ? 'id,updated_at,deleted,data,txid,last_review' : 'id,updated_at,deleted,data,txid')
        .eq('user_id', userId)
        .gte('txid', since);
      if (after) q = q.or(`txid.gt.${after.txid},and(txid.eq.${after.txid},id.gt."${after.id.replace(/"/g, '')}")`);
      const { data, error } = await q.order('txid', { ascending: true }).order('id', { ascending: true }).limit(limit);
      fail(`${table} の取得`, error);
      return (data ?? []) as unknown as RemoteRow[];
    },
    async push(table: string, rows: RemoteRow[], appendOnly: boolean) {
      const payload = rows.map((r) => ({ ...r, user_id: userId }));
      const { error } = await sb.from(table).upsert(payload, { onConflict: 'user_id,id', ignoreDuplicates: appendOnly });
      fail(`${table} の送信`, error);
    },
  };
}

export async function currentUser(): Promise<User | null> {
  const { data } = await getClient().auth.getSession();
  return data.session?.user ?? null;
}

/** サインイン中の利用者の名前（登録時の user_metadata.name） */
export function displayName(user: User | null): string | null {
  if (!user) return null;
  const n = (user.user_metadata as { name?: unknown } | undefined)?.name;
  return typeof n === 'string' && n ? n : '（名前なし）';
}

/** 認証の失敗を利用者向けの日本語で投げる */
class AuthUiError extends Error {}

/** はじめて（登録）: 名前 → 合成メール、合言葉 → パスワード。メールの確認が要る設定だとセッションが返らない */
export async function signUp(name: string, passphrase: string): Promise<User> {
  let res;
  try {
    res = await getClient().auth.signUp({
      email: await nameToEmail(name),
      password: passphrase,
      options: { data: { name: name.trim() } },
    });
  } catch (e) {
    throw new AuthUiError(authErrorMessage(e));
  }
  if (res.error) throw new AuthUiError(authErrorMessage(res.error));
  if (!res.data.session || !res.data.user) throw new AuthUiError(MSG_SIGNUP_UNAVAILABLE);
  return res.data.user;
}

/** つづきから（サインイン） */
export async function signIn(name: string, passphrase: string): Promise<User> {
  let res;
  try {
    res = await getClient().auth.signInWithPassword({ email: await nameToEmail(name), password: passphrase });
  } catch (e) {
    throw new AuthUiError(authErrorMessage(e));
  }
  if (res.error) throw new AuthUiError(authErrorMessage(res.error));
  return res.data.user!;
}

export async function signOut(): Promise<void> {
  await getClient().auth.signOut({ scope: 'local' });
  await resetSyncState();
}

export async function runSync(): Promise<SyncResult | null> {
  const user = await currentUser();
  if (!user) return null;
  return syncOnce(supabaseTransport(getClient(), user.id), user.id);
}

/**
 * ランキング（直近 7 日）を読む: 解答数の多い順に RANKING_LIMIT 件と、自分の行（一覧の外でも固定表示するため）。
 * サインインしていなければ null。
 */
export async function fetchRanking(): Promise<{ rows: RankingRow[]; own: RankingRow | null; ownId: string } | null> {
  const user = await currentUser();
  if (!user) return null;
  const sb = getClient();
  const base = 'user_id,name,answers,correct,answers_today,active_days';
  const read = (cols: string) =>
    Promise.all([
      sb.from('ranking_7d').select(cols).order('answers', { ascending: false }).limit(RANKING_LIMIT),
      sb.from('ranking_7d').select(cols).eq('user_id', user.id).maybeSingle(),
    ]);
  // 新しい列から順に試す: 日別の内訳（シグネチャー物体用）→ 定着率 → 従来の列だけ。
  // 列が無い（マイグレーション前の）サーバーでは、その分だけ画面が従来表示になる
  let [top, mine] = await read(`${base},review_answers,review_correct,days`);
  if (isMissingColumnError(top.error) || isMissingColumnError(mine.error)) [top, mine] = await read(`${base},review_answers,review_correct`);
  if (isMissingColumnError(top.error) || isMissingColumnError(mine.error)) [top, mine] = await read(base);
  fail('ランキングの取得', top.error);
  fail('ランキングの取得', mine.error);
  return {
    rows: (top.data ?? []).map((r) => normalizeRow(r as unknown as Record<string, unknown>)),
    own: mine.data ? normalizeRow(mine.data as unknown as Record<string, unknown>) : null,
    ownId: user.id,
  };
}
