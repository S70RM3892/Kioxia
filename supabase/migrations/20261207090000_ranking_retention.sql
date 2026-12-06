-- ランキングに「定着率」を足す。
-- 定着率 = 直近 7 日の復習（解答した時点でカードが New でなかった解答）の正答率。
-- 解答数だけだと連打した人が勝つので、覚えたものを覚えているかを並べる指標として使う。
--
-- review_logs の行は data(jsonb) に ReviewLog をそのまま持つ（20261206000000_sync_schema.sql）。
-- 解答前のカードの状態は data ->> 'stateBefore'（0=New, 1=Learning, 2=Review, 3=Relearning）。

-- 集計中に記録が届いて数え漏れ・二重数えにならないよう、このマイグレーションの間だけ書き込みを止める
lock table public.review_logs in share mode;

alter table public.daily_stats
  add column review_answers integer not null default 0,
  add column review_correct integer not null default 0;

-- 解答の記録が届くたびに日別の数を足す（日付は日本時間）。
-- 「難しかった／簡単」の付け直しの行（supersedes あり）は数えない。
-- stateBefore が 1〜3（New 以外）の解答は復習としても数える。
create or replace function private.count_review_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ms bigint;
  at timestamptz;
  ok integer;
  rv integer;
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
  ok := case when (new.data ->> 'correct') = 'true' then 1 else 0 end;
  -- 文字列で比べる（数値に変換できない値でも失敗しない）
  rv := case when (new.data ->> 'stateBefore') in ('1', '2', '3') then 1 else 0 end;
  insert into public.daily_stats (user_id, day, answers, correct, review_answers, review_correct)
  values (new.user_id, (at at time zone 'Asia/Tokyo')::date, 1, ok, rv, ok * rv)
  on conflict (user_id, day) do update
    set answers = public.daily_stats.answers + 1,
        correct = public.daily_stats.correct + excluded.correct,
        review_answers = public.daily_stats.review_answers + excluded.review_answers,
        review_correct = public.daily_stats.review_correct + excluded.review_correct;
  return new;
end $$;
revoke all on function private.count_review_log() from public, anon, authenticated;

-- 既存の行に復習の数を埋める。
-- トリガーと同じ条件（日本時間の日付、supersedes 行は除く、削除済みは除く、未来・60 日より前の時刻は除く）で
-- review_logs から数え直し、すでにある daily_stats の行だけを更新する。
-- daily_stats に行の無い日（トリガーで数えられていない解答）は、解答数と食い違わないよう足さない。
-- 念のため解答数・正答数を超えないように抑える。
with logs as (
  select
    l.user_id,
    -- case で包む: 条件の評価順は保証されないので、数字でない値を変換しようとして失敗しないように
    case when (l.data ->> 'reviewedAt') ~ '^[0-9]{1,15}$'
      then to_timestamp((l.data ->> 'reviewedAt')::bigint / 1000.0) end as at,
    (l.data ->> 'correct') = 'true' as ok,
    (l.data ->> 'stateBefore') in ('1', '2', '3') as rv
  from public.review_logs l
  where l.deleted = 0
    and not (l.data ? 'supersedes' and l.data ->> 'supersedes' is not null)
    and (l.data ->> 'reviewedAt') ~ '^[0-9]{1,15}$'
),
agg as (
  select
    user_id,
    (at at time zone 'Asia/Tokyo')::date as day,
    count(*) filter (where rv)::integer as review_answers,
    count(*) filter (where rv and ok)::integer as review_correct
  from logs
  where at <= now() + interval '1 day'
    and at >= now() - interval '60 days'
  group by 1, 2
)
update public.daily_stats d
set review_answers = least(a.review_answers, d.answers),
    review_correct = least(a.review_correct, d.correct, a.review_answers, d.answers)
from agg a
where d.user_id = a.user_id
  and d.day = a.day;

-- 直近 7 日（今日を含む、日本時間）のランキング。列は末尾に足すだけ（既存の列の並びは変えない）
create or replace view public.ranking_7d with (security_invoker = true) as
select
  p.user_id,
  p.name,
  coalesce(sum(d.answers), 0)::integer as answers,
  coalesce(sum(d.correct), 0)::integer as correct,
  coalesce(sum(d.answers) filter (where d.day = (now() at time zone 'Asia/Tokyo')::date), 0)::integer as answers_today,
  count(d.day)::integer as active_days,
  coalesce(sum(d.review_answers), 0)::integer as review_answers,
  coalesce(sum(d.review_correct), 0)::integer as review_correct
from public.profiles p
left join public.daily_stats d
  on d.user_id = p.user_id
 and d.day > (now() at time zone 'Asia/Tokyo')::date - 7
group by p.user_id, p.name;
revoke all on public.ranking_7d from public, anon, authenticated;
grant select on public.ranking_7d to authenticated;
