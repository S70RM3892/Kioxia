-- 利用者からの意見（文句・要望・不具合）。サインインなしで送れる。送るだけで、読むことはできない。
-- 読むのは Supabase のダッシュボード（Table Editor → feedback）から。
create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null default 'other' check (kind in ('bug', 'hard', 'want', 'other')),
  message text not null check (char_length(message) between 1 and 2000),
  name text check (name is null or char_length(name) <= 40),
  screen text check (screen is null or char_length(screen) <= 40),
  context text check (context is null or char_length(context) <= 200),
  skin text check (skin is null or char_length(skin) <= 20),
  app_version text check (app_version is null or char_length(app_version) <= 40),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300)
);

alter table public.feedback enable row level security;
revoke all on public.feedback from public, anon, authenticated;
grant insert (kind, message, name, screen, context, skin, app_version, user_agent) on public.feedback to anon, authenticated;

create policy "anyone can send feedback" on public.feedback
  for insert to anon, authenticated
  with check (true);

-- 荒らし対策: 全体で 1 時間に 200 件まで
create function private.feedback_rate_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.feedback where created_at > now() - interval '1 hour') >= 200 then
    raise exception 'too many feedback messages, try again later' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function private.feedback_rate_limit() from public, anon, authenticated;

create trigger feedback_rate_limit before insert on public.feedback
  for each row execute function private.feedback_rate_limit();

create index feedback_created_at_idx on public.feedback (created_at desc);
