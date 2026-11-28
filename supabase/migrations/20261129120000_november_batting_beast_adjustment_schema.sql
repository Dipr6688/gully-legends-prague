-- Schema only. Apply separately before deploying the adjustment-aware website.
-- This migration does not activate the November exception.
begin;

create table public.monthly_beast_adjustments (
  month_key text not null,
  category text not null,
  player_id text not null references public.players(id),
  adjustment_points integer not null,
  reason text not null,
  source_match_id text not null references public.matches(id),
  created_at timestamptz not null default now(),
  created_by text not null default coalesce(auth.uid()::text, session_user::text),
  primary key (month_key, category, player_id),
  constraint monthly_beast_adjustments_one_approved_exception check (
    month_key = '2026-11' and category = 'batting' and player_id = 'dipanjan'
    and adjustment_points = 8
    and reason = 'One-time November Batting Beast exception'
    and source_match_id = 'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944'
  )
);

alter table public.monthly_beast_adjustments enable row level security;
revoke all on public.monthly_beast_adjustments from public, anon, authenticated;
grant select (month_key, category, player_id, adjustment_points, reason, source_match_id)
  on public.monthly_beast_adjustments to anon, authenticated;
create policy "Public can read Monthly Beast competition adjustments"
  on public.monthly_beast_adjustments for select to anon, authenticated using (true);

-- The existing crown RPC inserts its full snapshot while holding this month lock.
-- A trigger rejects old plans without changing that RPC or any existing crown.
create function public.check_november_batting_adjustment_on_crown()
returns trigger language plpgsql set search_path = '' as $guard$
declare
  expected jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('gully-legends-monthly-beasts'), pg_catalog.hashtext(new.month_key)
  );
  select jsonb_build_object(
    'monthKey', a.month_key, 'category', a.category, 'playerId', a.player_id,
    'points', a.adjustment_points, 'reason', a.reason, 'sourceMatchId', a.source_match_id
  ) into expected
  from public.monthly_beast_adjustments a
  where a.month_key = new.month_key and a.category = 'batting';

  if nullif(new.batting->'adjustment', 'null'::jsonb) is distinct from expected then
    raise exception 'monthly_beast_adjustment_changed';
  end if;
  return new;
end;
$guard$;
revoke all on function public.check_november_batting_adjustment_on_crown()
  from public, anon, authenticated;

create trigger check_november_batting_adjustment_on_crown
before insert on public.monthly_beast_crowns
for each row when (new.month_key = '2026-11')
execute function public.check_november_batting_adjustment_on_crown();

-- Private, SELECT-only evidence shared by the activation and its diagnostics.
create view public.dipanjan_november_batting_exception_evidence
with (security_invoker = true) as
with approved(game_number, match_id, runs, awarded_xp, points) as (
  values
    (1, 'apk-match-63751190-d187-4dcb-9667-f91d00449a10', 4, 25, 2),
    (2, 'apk-match-5b82e012-788d-47ca-a3e0-91f948e647b6', 24, 55, 12),
    (3, 'apk-match-07573f04-08d4-48b6-a79a-0ca3727360c3', 10, 28, 5),
    (4, 'apk-match-3552b2c9-df8c-4441-9ee9-6ba5e5a9d2a9', 8, 52, 4),
    (5, 'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944', 2, 26, 1),
    (6, 'apk-match-3ebc25b3-3c24-4427-83d7-fc9d77c67eb0', 33, 39, 16),
    (7, 'apk-match-f0926a98-a12e-446a-9ae1-0d01aaaefec8', 6, 31, 3)
), november as (
  select * from public.matches
  where match_date >= date '2026-11-01' and match_date < date '2026-12-01'
    and status = 'finalised' and not is_demo and deleted_at is null
    and payload #>> '{result,type}' in ('tie', 'win_by_runs', 'win_by_wickets')
), performances as (
  select n.id, n.match_date, n.match_sequence, p.rec, p.rec->>'playerId' as player_id
  from november n cross join lateral jsonb_array_elements(
    coalesce(nullif(n.payload->'finalisedPlayerRecords', 'null'::jsonb),
      (n.payload #> '{teams,teamA,playerPerformances}') || (n.payload #> '{teams,teamB,playerPerformances}'))
  ) p(rec)
  where p.rec->'played' = 'true'::jsonb
), transfer_checks as (
  select a.game_number, coalesce(
    n.match_date = date '2026-11-28' and n.match_sequence = a.game_number
    and n.finalised_at is not null and n.stats_applied_at is not null
    and strpos(n.payload::text, '"player-slot-3"') = 0
    and p.rec->'runs' = to_jsonb(a.runs)
    and p.rec #> '{xpBreakdown,rawBattingPoints}' = to_jsonb(a.points)
    and p.rec #>> '{xpBreakdown,xpRuleVersion}' = 'v2'
    and p.rec->'playerOfMatch' = to_jsonb(a.game_number = 2)
    and l.xp_breakdown = p.rec->'xpBreakdown'
    and l.xp_breakdown->'awardedXP' = to_jsonb(a.awarded_xp)
    and l.xp_breakdown->'playerOfMatchXP' = to_jsonb(case when a.game_number = 2 then 15 else 0 end)
    and l.idempotency_key = a.match_id || ':chaitanya-2'
    and not exists (select 1 from public.match_stat_applications old
      where (old.match_id = a.match_id and old.player_id = 'player-slot-3')
        or old.idempotency_key = a.match_id || ':player-slot-3'),
    false
  ) as passed
  from approved a left join november n on n.id = a.match_id
  left join performances p on p.id = a.match_id and p.player_id = 'chaitanya-2'
  left join public.match_stat_applications l on l.match_id = a.match_id and l.player_id = 'chaitanya-2'
), base_batting as (
  select player_id,
    sum(case when rec #>> '{xpBreakdown,rawBattingPoints}' ~ '^-?[0-9]+$'
      then (rec #>> '{xpBreakdown,rawBattingPoints}')::numeric end) as points,
    bool_and(coalesce(rec #>> '{xpBreakdown,xpRuleVersion}' = 'v2'
      and rec #>> '{xpBreakdown,rawBattingPoints}' ~ '^-?[0-9]+$', false)) as complete
  from performances group by player_id
)
select
  (select count(*) = 2 from public.players where is_active and id in ('dipanjan', 'chaitanya-2')) as players_ok,
  (select count(*) = 7 and bool_and(passed) from transfer_checks) as transfer_ok,
  coalesce((select jsonb_agg(game_number order by game_number) from transfer_checks where not passed),
    '[]'::jsonb) as transfer_failed_games,
  (select count(*) = 1 and bool_and(coalesce(
    p.rec->'didBat' = 'true'::jsonb and p.rec->'wasOut' = 'true'::jsonb and p.rec->'runs' = '0'::jsonb
    and p.rec #>> '{xpBreakdown,xpRuleVersion}' = 'v2'
    and p.rec #> '{xpBreakdown,duckPenaltyXP}' = '-8'::jsonb
    and n.finalised_at is not null and n.stats_applied_at is not null
    and jsonb_path_exists(n.payload, '$.quickScoring.*[*] ? (@.wicket.dismissedPlayerId == "dipanjan")'),
    false
  )) from performances p join november n on n.id = p.id
    where p.id = 'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944'
      and p.match_date = date '2026-11-28' and p.match_sequence = 5 and p.player_id = 'dipanjan'
  ) as reference_duck_ok,
  (select points from base_batting where player_id = 'dipanjan') as dipanjan_base_points,
  (select points from base_batting where player_id = 'chaitanya-2') as chaitanya_base_points,
  (select coalesce(bool_and(complete), false) from base_batting) and not exists (
    select 1 from public.matches where match_date >= date '2026-11-01' and match_date < date '2026-12-01'
      and status = 'finalised' and is_demo and deleted_at is null
      and payload #>> '{result,type}' in ('tie', 'win_by_runs', 'win_by_wickets')
  ) as standings_evidence_ok,
  (select max(points) from base_batting where player_id <> 'dipanjan') as highest_other_batting_points,
  exists (select 1 from public.monthly_beast_crowns where month_key = '2026-11' and status = 'active')
    as active_crown;

revoke all on public.dipanjan_november_batting_exception_evidence from public, anon, authenticated;
commit;
