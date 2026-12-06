/**
 * 名前 + 合言葉のサインイン（純粋関数。supabase-js は読まない）。
 * 下では Supabase Auth のメール + パスワードを使うが、メールは名前から作る合成アドレスで、利用者には見せない。
 */
import { NAME_EMAIL_DOMAIN } from './config';

export const NAME_MAX = 16;
export const PASSPHRASE_MIN = 6;
/** Supabase Auth（bcrypt）が扱えるパスワードの長さはバイト数で 72 まで */
export const PASSPHRASE_MAX_BYTES = 72;

/** 名前の照合キー: 前後の空白を除き、NFKC で正規化して小文字に（サーバーの name_key と同じ） */
export function nameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase();
}

/** 名前 → 合成メールアドレス（n-<SHA-256(キー) の先頭 32 桁>@ドメイン） */
export async function nameToEmail(name: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nameKey(name))));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `n-${hex.slice(0, 32)}@${NAME_EMAIL_DOMAIN}`;
}

/** 名前の問題点（なければ null）。文字数は前後の空白を除いた文字（コードポイント）で数える */
export function nameProblem(name: string): string | null {
  const n = [...name.trim()].length;
  if (n === 0) return '名前を入れてください';
  if (n > NAME_MAX) return `名前は ${NAME_MAX} 文字までです`;
  return null;
}

/** 合言葉の問題点（なければ null） */
export function passphraseProblem(pass: string): string | null {
  if ([...pass].length < PASSPHRASE_MIN) return `合言葉は ${PASSPHRASE_MIN} 文字以上にしてください`;
  if (new TextEncoder().encode(pass).length > PASSPHRASE_MAX_BYTES) return '合言葉が長すぎます（英数字なら 72 文字、日本語ならおよそ 24 文字まで）';
  return null;
}

export const MSG_NAME_TAKEN = 'その名前は使われています。合言葉が合っていれば『つづきから』で入れます';
export const MSG_BAD_LOGIN = '名前か合言葉が違います';
export const MSG_SIGNUP_UNAVAILABLE = '登録の設定がまだ有効になっていません（管理者側の設定待ち）';
export const MSG_NETWORK = '通信できませんでした';

/** Supabase Auth のエラーを利用者向けの日本語にする */
export function authErrorMessage(e: unknown): string {
  const err = e as { message?: string; code?: string; name?: string; status?: number } | null;
  const msg = err?.message ?? String(e);
  const code = err?.code ?? '';
  if (code === 'user_already_exists' || /already registered|already exists/i.test(msg)) return MSG_NAME_TAKEN;
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return MSG_BAD_LOGIN;
  if (
    code === 'email_address_invalid' ||
    code === 'email_not_confirmed' ||
    code === 'signup_disabled' ||
    code === 'email_provider_disabled' ||
    /email.*(invalid|not confirmed|not authorized)|signups? (are )?not allowed|signups? .*disabled/i.test(msg)
  )
    return MSG_SIGNUP_UNAVAILABLE;
  if (err?.name === 'AuthRetryableFetchError' || /failed to fetch|networkerror|network request failed|load failed/i.test(msg) || err?.status === 0)
    return MSG_NETWORK;
  return `うまくいきませんでした（${msg}）`;
}
