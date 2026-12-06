-- 単語道場: 端末間同期のためのスキーマ
--
-- 方針
-- - 端末ローカル（IndexedDB）が正本。サーバーは利用者ごとの差分の受け渡し場所。
-- - 組み込み語は配布物に含まれるのでアップロードしない（利用者が作成・編集・削除した語と学習記録だけ）。
-- - 端末のレコード ID は利用者間で同じになりうる（決定的 ID）ので、主キーは (user_id, id)。
-- - 各行の本体は data(jsonb) に端末の形のまま持ち、比較・絞り込みに使う列だけを取り出す。
-- - txid: 行を書いたトランザクションの ID（サーバーが付与、単調増加）。差分取得のカーソルに使う。
--   端末の時計は使わない。sync_cursor() が返す「未完了トランザクションの最小 ID」以上を次回取り直すので、
--   コミット順が前後しても取りこぼさない（重複は端末側のマージで無害）。
-- - 競合規則はトリガーで強制する（古い端末が後から送っても新しい状態を上書きしない）:
--     words / senses / settings / stars : updated_at が新しい方（LWW）
--     cards : 削除状態が異なれば updated_at が新しい方、同じなら last_review が新しい方（同じなら updated_at）
--     review_logs / test_runs : 追記専用。同じ id は無視（更新ポリシーなし）

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- txid を付ける（INSERT / UPDATE 共通）
create or replace function private.stamp_txid()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.txid := pg_catalog.pg_current_xact_id()::text::bigint;
  return new;
end;
$$;

-- LWW: 受け取った行が既存より新しくなければ更新しない
create or replace function private.lww_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end;
$$;

-- カード: 状態が後戻りしないようにする
create or replace function private.card_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.deleted <> old.deleted then
    if new.updated_at <= old.updated_at then
      return null;
    end if;
    return new;
  end if;
  if coalesce(new.last_review, 0) < coalesce(old.last_review, 0) then
    return null;
  end if;
  if coalesce(new.last_review, 0) = coalesce(old.last_review, 0) and new.updated_at <= old.updated_at then
    return null;
  end if;
  return new;
end;
$$;

-- 追記専用の表は更新させない（ポリシーでも禁止しているが念のため）
create or replace function private.append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  return null;
end;
$$;

-- 共通の列を持つ表を作る
do $$
declare
  t text;
begin
  foreach t in array array['words', 'senses', 'cards', 'review_logs', 'settings', 'stars', 'test_runs'] loop
    execute format($f$
      create table public.%1$I (
        user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
        id text not null,
        updated_at bigint not null,
        deleted smallint not null default 0 check (deleted in (0, 1)),
        data jsonb not null,
        txid bigint not null default 0,
        primary key (user_id, id)
      )$f$, t);
    -- 差分取得: where user_id = ? and txid >= ? order by txid, id
    execute format('create index %1$I on public.%2$I (user_id, txid, id)', t || '_user_txid_idx', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format(
      'create trigger stamp_txid before insert or update on public.%I for each row execute function private.stamp_txid()',
      t);
    execute format(
      'create policy "own rows: select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
      t);
    execute format(
      'create policy "own rows: insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
      t);
  end loop;

  -- 更新できる表（LWW / カード）
  foreach t in array array['words', 'senses', 'cards', 'settings', 'stars'] loop
    execute format('grant select, insert, update on public.%I to authenticated', t);
    execute format(
      'create policy "own rows: update" on public.%I for update to authenticated '
      'using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
      t);
  end loop;
  -- 追記専用の表
  foreach t in array array['review_logs', 'test_runs'] loop
    execute format('grant select, insert on public.%I to authenticated', t);
    execute format(
      'create trigger append_only before update on public.%I for each row execute function private.append_only()',
      t);
  end loop;
  foreach t in array array['words', 'senses', 'settings', 'stars'] loop
    execute format(
      'create trigger lww_guard before update on public.%I for each row execute function private.lww_guard()',
      t);
  end loop;
end;
$$;

alter table public.cards add column last_review bigint;
create trigger card_guard before update on public.cards for each row execute function private.card_guard();

-- 差分取得のカーソル: これより小さい txid のトランザクションはすべて完了している
create or replace function public.sync_cursor()
returns bigint
language sql
volatile
security invoker
set search_path = ''
as $$
  select pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text::bigint;
$$;

revoke execute on function public.sync_cursor() from public, anon;
grant execute on function public.sync_cursor() to authenticated;
