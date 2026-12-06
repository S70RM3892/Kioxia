-- 名前（合言葉制の登録名）とランキング用の日別集計。
-- 端末からは読むだけ。書くのはサーバー側のトリガーだけ。

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 16),
  name_key text not null unique,
  created_at timestamptz not null default now()
);

create table public.daily_stats (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  answers integer not null default 0,
  correct integer not null default 0,
  primary key (user_id, day)
);
create index daily_stats_day_idx on public.daily_stats (day);

alter table public.profiles enable row level security;
alter table public.daily_stats enable row level security;
revoke all on public.profiles, public.daily_stats from public, anon, authenticated;
grant select on public.profiles, public.daily_stats to authenticated;

-- ランキングは登録した人どうしで見せ合うもの: サインイン済みなら全員分を読める（名前と解答数だけ）
create policy "signed-in users can read names" on public.profiles
  for select to authenticated using (true);
create policy "signed-in users can read daily stats" on public.daily_stats
  for select to authenticated using (true);

-- 登録時に名前を控える（登録情報の name。無ければ何もしない＝ランキングに出ない）
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  n text := btrim(coalesce(new.raw_user_meta_data ->> 'name', ''));
begin
  if n = '' then
    return new;
  end if;
  insert into public.profiles (user_id, name, name_key)
  values (new.id, left(n, 16), lower(normalize(left(n, 16), NFKC)));
  return new;
end $$;
revoke all on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- 解答の記録が届くたびに日別の数を足す（日付は日本時間）。
-- 「難しかった／簡単」の付け直しの行（supersedes あり）は数えない。
create function private.count_review_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ms bigint;
  at timestamptz;
begin
  if new.deleted <> 0 or (new.data ? 'supersedes' and new.data ->> 'supersedes' is not null) then
    return new;
  end if;
  begin
    ms := (new.data ->> 'reviewedAt')::bigint;
  exception when others then
    return new;
  end;
  if ms is null then
    return new;
  end if;
  at := to_timestamp(ms / 1000.0);
  -- 端末の時計が大きくずれている記録は数えない
  if at > now() + interval '1 day' or at < now() - interval '60 days' then
    return new;
  end if;
  insert into public.daily_stats (user_id, day, answers, correct)
  values (new.user_id, (at at time zone 'Asia/Tokyo')::date, 1, case when (new.data ->> 'correct') = 'true' then 1 else 0 end)
  on conflict (user_id, day) do update
    set answers = public.daily_stats.answers + 1,
        correct = public.daily_stats.correct + excluded.correct;
  return new;
end $$;
revoke all on function private.count_review_log() from public, anon, authenticated;

create trigger review_logs_count after insert on public.review_logs
  for each row execute function private.count_review_log();

-- 直近 7 日（今日を含む、日本時間）のランキング
create view public.ranking_7d with (security_invoker = true) as
select
  p.user_id,
  p.name,
  coalesce(sum(d.answers), 0)::integer as answers,
  coalesce(sum(d.correct), 0)::integer as correct,
  coalesce(sum(d.answers) filter (where d.day = (now() at time zone 'Asia/Tokyo')::date), 0)::integer as answers_today,
  count(d.day)::integer as active_days
from public.profiles p
left join public.daily_stats d
  on d.user_id = p.user_id
 and d.day > (now() at time zone 'Asia/Tokyo')::date - 7
group by p.user_id, p.name;
revoke all on public.ranking_7d from public, anon, authenticated;
grant select on public.ranking_7d to authenticated;
