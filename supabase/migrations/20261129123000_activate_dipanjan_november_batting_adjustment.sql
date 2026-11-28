-- Activate only after the separate November 28 transfer has passed verification,
-- the schema is live, and the adjustment-aware website has been deployed.
begin;

select pg_advisory_xact_lock(hashtext('gully-legends-monthly-beasts'), hashtext('2026-11'));
lock table public.monthly_beast_adjustments in share row exclusive mode nowait;
lock table public.matches, public.match_stat_applications, public.monthly_beast_crowns in share mode nowait;

do $activate$
declare
  existing public.monthly_beast_adjustments%rowtype;
  evidence record;
begin
  select * into existing from public.monthly_beast_adjustments
    where month_key = '2026-11' and category = 'batting' and player_id = 'dipanjan';

  if found then
    if existing.adjustment_points = 8 and existing.reason = 'One-time November Batting Beast exception'
      and existing.source_match_id = 'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944' then
      raise notice 'The identical one-time batting adjustment is already active.';
      return;
    end if;
    raise exception 'conflicting_november_batting_adjustment';
  end if;

  select * into strict evidence from public.dipanjan_november_batting_exception_evidence;
  if evidence.active_crown then raise exception 'active_november_crown_requires_review'; end if;
  if evidence.players_ok is not true then raise exception 'november_batting_adjustment_players_missing'; end if;
  if evidence.transfer_ok is not true then raise exception 'november_28_transfer_not_verified'; end if;
  if evidence.reference_duck_ok is not true then raise exception 'november_game_5_duck_not_verified'; end if;
  if evidence.standings_evidence_ok is not true
    or evidence.dipanjan_base_points is distinct from 76
    or evidence.chaitanya_base_points is distinct from 81
    or evidence.highest_other_batting_points is distinct from 81 then
    raise exception 'november_batting_baseline_changed';
  end if;

  insert into public.monthly_beast_adjustments
    (month_key, category, player_id, adjustment_points, reason, source_match_id)
  values ('2026-11', 'batting', 'dipanjan', 8, 'One-time November Batting Beast exception',
    'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944');
end;
$activate$;

commit;
