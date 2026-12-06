/**
 * Supabase との通信（認証と同期の Transport）。supabase-js ごと遅延読み込みされる。
 */
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { AUTH_STORAGE_KEY, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';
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

export async function signUp(email: string, password: string): Promise<{ needsConfirmation: boolean }> {
  const { data, error } = await getClient().auth.signUp({
    email,
    password,
    options: { emailRedirectTo: location.origin + location.pathname },
  });
  fail('登録', error);
  return { needsConfirmation: !data.session };
}

export async function signIn(email: string, password: string): Promise<User> {
  const { data, error } = await getClient().auth.signInWithPassword({ email, password });
  fail('サインイン', error);
  return data.user!;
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
