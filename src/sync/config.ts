/** Supabase の接続先（公開鍵はブラウザに配る前提のもの。サービスロール鍵は使わない） */
export const SUPABASE_URL = 'https://dhvwxjurzjrsdrfgoduh.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_invV2tq-rlxeyx-HGj2o4Q_94U4_cUs';
/** supabase-js がセッションを保存する localStorage のキー（読み込まずにサインイン済みか判定するため） */
export const AUTH_STORAGE_KEY = 'sb-dhvwxjurzjrsdrfgoduh-auth-token';
/**
 * 名前 + 合言葉のサインインで、名前から作る合成メールアドレスのドメイン。
 * 仮の値（ホスト側の Supabase がどのドメインを受け付けるか確認中）。変えるときはこの 1 行だけ。
 */
export const NAME_EMAIL_DOMAIN = 'users.tango-dojo.invalid';
