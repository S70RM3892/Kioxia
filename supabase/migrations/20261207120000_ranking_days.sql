-- ランキングに「日ごとの内訳」を足す（その人の正誤の形から 3D の物体を作るのに使う）。
-- 直近 7 日の日別の数だけ（[日付, 解答, 正解, 復習, 復習の正解] の配列、日付順）。
-- 個々の解答や単語は出さない。すでに出している 7 日合計を日別に分けただけの集計値。
-- 列は末尾に足すだけ（既存の列の並びは変えない）
create or replace view public.ranking_7d with (security_invoker = true) as
select
  p.user_id,
  p.name,
  coalesce(sum(d.answers), 0)::integer as answers,
  coalesce(sum(d.correct), 0)::integer as correct,
  coalesce(sum(d.answers) filter (where d.day = (now() at time zone 'Asia/Tokyo')::date), 0)::integer as answers_today,
  count(d.day)::integer as active_days,
  coalesce(sum(d.review_answers), 0)::integer as review_answers,
  coalesce(sum(d.review_correct), 0)::integer as review_correct,
  coalesce(
    jsonb_agg(jsonb_build_array(d.day, d.answers, d.correct, d.review_answers, d.review_correct) order by d.day)
      filter (where d.day is not null),
    '[]'::jsonb
  ) as days
from public.profiles p
left join public.daily_stats d
  on d.user_id = p.user_id
 and d.day > (now() at time zone 'Asia/Tokyo')::date - 7
group by p.user_id, p.name;
revoke all on public.ranking_7d from public, anon, authenticated;
grant select on public.ranking_7d to authenticated;
