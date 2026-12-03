-- One-time identity correction. Do not re-finalise the matches or run earlier migrations again.
begin;

-- Fail fast rather than wait on a finalisation, sync, reset, or crowning operation.
do $locks$
begin
  if not pg_try_advisory_xact_lock(hashtext('gully-legends-player-identity-transfer'),
      hashtext('2026-11-28-player-slot-3-chaitanya-2'))
    or not pg_try_advisory_xact_lock(hashtext('gully-legends-reset-demo-data'), 0)
    or not pg_try_advisory_xact_lock(hashtext('gully-legends-monthly-beasts'), hashtext('2026-11'))
  then
    raise exception 'November 28 transfer: another scoring or maintenance operation is active';
  end if;
end;
$locks$;
lock table public.matches, public.match_stat_applications, public.player_career_stats,
  public.players, public.apk_match_imports, public.match_stories, public.monthly_beast_crowns
  in share row exclusive mode nowait;

-- Keep the same key whitelist as the November 14 transfer. Preserve JSON array order.
create function pg_temp.nov28_replace_player(doc jsonb, old_id text, new_id text)
returns jsonb language plpgsql immutable strict set search_path = '' as $helper$
begin
  if jsonb_typeof(doc) = 'object' then
    return (
      select coalesce(jsonb_object_agg(e.key, case
        when e.key in (
          'playerId', 'sharedPlayerId', 'strikerId', 'nonStrikerId', 'bowlerId',
          'dismissedPlayerId', 'fielderId', 'assistingFielderId', 'newBatterId',
          'nextStrikerId', 'nextNonStrikerId', 'dismissedBatterId', 'creditedBowlerId',
          'pomRecommendationPlayerId', 'selectedPlayerOfMatchId'
        ) and e.value = to_jsonb(old_id) then to_jsonb(new_id)
        when e.key in ('playerIds', 'teamAPlayerIds', 'teamBPlayerIds',
          'everSharedPlayerIds', 'fieldingHelperIds') and jsonb_typeof(e.value) = 'array' then (
          select coalesce(jsonb_agg(case when a.value = to_jsonb(old_id) then to_jsonb(new_id)
            else a.value end order by a.position), '[]'::jsonb)
          from jsonb_array_elements(e.value) with ordinality as a(value, position)
        )
        else pg_temp.nov28_replace_player(e.value, old_id, new_id)
      end), '{}'::jsonb)
      from jsonb_each(doc) e
    );
  elsif jsonb_typeof(doc) = 'array' then
    return (
      select coalesce(jsonb_agg(pg_temp.nov28_replace_player(a.value, old_id, new_id)
        order by a.position), '[]'::jsonb)
      from jsonb_array_elements(doc) with ordinality as a(value, position)
    );
  end if;
  return doc;
end;
$helper$;

create function pg_temp.nov28_proof(owner_id text, other_id text)
returns jsonb language sql stable set search_path = '' as $proof$
with approved(game_number, match_id, runs, awarded_xp, raw_batting_points) as (
  values
    (1, 'apk-match-63751190-d187-4dcb-9667-f91d00449a10', 4, 25, 2),
    (2, 'apk-match-5b82e012-788d-47ca-a3e0-91f948e647b6', 24, 55, 12),
    (3, 'apk-match-07573f04-08d4-48b6-a79a-0ca3727360c3', 10, 28, 5),
    (4, 'apk-match-3552b2c9-df8c-4441-9ee9-6ba5e5a9d2a9', 8, 52, 4),
    (5, 'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944', 2, 26, 1),
    (6, 'apk-match-3ebc25b3-3c24-4427-83d7-fc9d77c67eb0', 33, 39, 16),
    (7, 'apk-match-f0926a98-a12e-446a-9ae1-0d01aaaefec8', 6, 31, 3)
), protected(match_id, match_date, player_id) as (
  values
    ('apk-match-bb11ff68-faab-4fde-b41a-17f026642e71', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-f6017372-c6a3-40ee-b389-250545188b17', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-c085e45f-d735-45c2-af78-b91e3221419b', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-0536c6ad-d9ab-450e-b0a1-6f820c64944a', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-1d01a86f-cda4-42fa-9950-364981ed5d14', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-a67f35b8-bf7b-4da3-b3d6-385de8b24c0d', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-b9b53880-1ae7-472b-8624-4eb39a3a7bc9', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-cf138376-f06a-4f20-b860-c2b70f85a7f9', date '2026-11-14', 'chaitanya-2'),
    ('apk-match-56bf9697-2dd4-4f39-8710-47d7a47fcfff', date '2026-10-28', 'player-slot-3'),
    ('apk-match-2e62a6c9-8269-43df-96ef-0d490feef676', date '2026-10-28', 'player-slot-3'),
    ('apk-match-827d6036-eb7d-4c2b-9379-a78a20bcf20f', date '2026-10-28', 'player-slot-3')
),
identities as (select owner_id, other_id),
game_proof as (
  select a.game_number, a.match_id,
    coalesce(
      m.status = 'finalised' and not m.is_demo and m.deleted_at is null
      and m.match_date = date '2026-11-28' and m.match_sequence = a.game_number
      and m.finalised_at is not null and m.stats_applied_at is not null
      and m.payload->>'id' = m.id and m.payload->>'status' = m.status
      and m.payload->>'matchDate' = m.match_date::text
      and m.payload #>> '{result,type}' in ('tie', 'win_by_runs', 'win_by_wickets'),
      false
    ) as official_game_ok,
    r.owner_count = 1 and r.original_count = 1 and r.other_count = 0 as records_ok,
    coalesce(strpos(m.payload::text, to_jsonb(other_id)::text) = 0, false) as no_other_id,
    coalesce((r.owner_record->>'runs')::numeric = a.runs and r.owner_record->'didBat' = 'true'::jsonb
      and r.owner_record #>> '{xpBreakdown,xpRuleVersion}' = 'v2'
      and (r.owner_record #>> '{xpBreakdown,rawBattingPoints}')::numeric = a.raw_batting_points,
      false) as batting_ok,
    coalesce(
      l.idempotency_key = a.match_id || ':' || owner_id
      and l.xp_breakdown = r.owner_record->'xpBreakdown'
      and (l.xp_breakdown->>'awardedXP')::numeric = a.awarded_xp
      and not exists (
        select 1 from public.match_stat_applications conflict
        where (conflict.match_id = a.match_id and conflict.player_id = other_id)
          or conflict.idempotency_key = a.match_id || ':' || other_id
      ), false) as ledger_ok,
    coalesce(r.owner_record->'playerOfMatch' = to_jsonb(a.game_number = 2)
      and (case when a.game_number = 2 then r.pom_count = 1 else true end)
      and (l.xp_breakdown->>'playerOfMatchXP')::numeric =
        case when a.game_number = 2 then 15 else 0 end, false) as pom_ok,
    r.owner_record->'runs' as runs,
    l.xp_breakdown->'awardedXP' as awarded_xp,
    r.owner_record #> '{xpBreakdown,rawBattingPoints}' as raw_batting_points,
    (select count(*) = 1 and bool_and(
      i.source = 'apk' and not i.is_demo and i.review_status = 'finalised'
      and i.match_date = date '2026-11-28'
      and a.match_id = 'apk-match-' || i.id::text
      and strpos(i.raw_payload::text, '"player-slot-3"') <> 0
    ) from public.apk_match_imports i where i.finalised_match_id = a.match_id) as apk_link_ok
  from approved a cross join identities
  left join public.matches m on m.id = a.match_id
  left join public.match_stat_applications l on l.match_id = a.match_id and l.player_id = owner_id
  cross join lateral (
    select count(*) filter (where rec->>'playerId' = owner_id and rec->'played' = 'true'::jsonb) as owner_count,
      count(*) filter (where rec->>'playerId' = 'chaitanya' and rec->'played' = 'true'::jsonb) as original_count,
      count(*) filter (where rec->>'playerId' = other_id) as other_count,
      count(*) filter (where rec->'playerOfMatch' = 'true'::jsonb) as pom_count,
      (jsonb_agg(rec) filter (where rec->>'playerId' = owner_id and rec->'played' = 'true'::jsonb))->0 as owner_record
    from jsonb_array_elements(m.payload->'finalisedPlayerRecords') as entries(rec)
  ) r
), protected_proof as (
  select p.match_id, p.match_date,
    coalesce(m.match_date = p.match_date and m.status = 'finalised' and not m.is_demo
      and m.deleted_at is null and m.stats_applied_at is not null
      and jsonb_path_exists(m.payload, '$.finalisedPlayerRecords[*] ? (@.playerId == $id && @.played == true)',
        jsonb_build_object('id', p.player_id))
      and not jsonb_path_exists(m.payload, '$.finalisedPlayerRecords[*] ? (@.playerId == $id)',
        jsonb_build_object('id', case p.player_id when 'chaitanya-2' then 'player-slot-3' else 'chaitanya-2' end))
      and exists (select 1 from public.match_stat_applications l
        where l.match_id = p.match_id and l.player_id = p.player_id
          and l.idempotency_key = p.match_id || ':' || p.player_id),
      false) as ownership_ok
  from protected p left join public.matches m on m.id = p.match_id
),
fingerprints(label, fingerprint) as (
  select 'protected_nov14_matches_and_ledger', md5(coalesce(string_agg(digest, ',' order by digest), ''))
  from (
    select md5(to_jsonb(m)::text) from public.matches m join protected p on p.match_id = m.id
      where p.match_date = date '2026-11-14'
    union all
    select md5(to_jsonb(l)::text) from public.match_stat_applications l join protected p using (match_id)
      where p.match_date = date '2026-11-14'
  ) as row_hashes(digest)
  union all
  select 'protected_oct28_matches_and_ledger', md5(coalesce(string_agg(digest, ',' order by digest), ''))
  from (
    select md5(to_jsonb(m)::text) from public.matches m join protected p on p.match_id = m.id
      where p.match_date = date '2026-10-28'
    union all
    select md5(to_jsonb(l)::text) from public.match_stat_applications l join protected p using (match_id)
      where p.match_date = date '2026-10-28'
  ) as row_hashes(digest)
  union all
  select 'non_target_matches', md5(coalesce(string_agg(md5(to_jsonb(m)::text), ',' order by m.id), ''))
  from public.matches m where not exists (select 1 from approved a where a.match_id = m.id)
  union all
  select 'unrelated_ledger', md5(coalesce(string_agg(md5(to_jsonb(l)::text), ',' order by l.idempotency_key), ''))
  from public.match_stat_applications l
  where not exists (select 1 from approved a where a.match_id = l.match_id)
    or l.player_id not in ('player-slot-3', 'chaitanya-2')
  union all
  select 'other_careers_including_original_chaitanya',
    md5(coalesce(string_agg(md5(to_jsonb(c)::text), ',' order by c.player_id), ''))
  from public.player_career_stats c where c.player_id not in ('player-slot-3', 'chaitanya-2')
  union all
  select 'player_profiles', md5(coalesce(string_agg(md5(to_jsonb(p)::text), ',' order by p.id), ''))
  from public.players p
  union all
  select 'apk_imports_including_raw_review_and_versions',
    md5(coalesce(string_agg(md5(to_jsonb(i)::text), ',' order by i.id), ''))
  from public.apk_match_imports i
  union all
  select 'match_stories', md5(coalesce(string_agg(md5(to_jsonb(s)::text), ',' order by s.match_id), ''))
  from public.match_stories s
  union all
  select 'beast_crowns', md5(coalesce(string_agg(md5(to_jsonb(c)::text), ',' order by c.id), ''))
  from public.monthly_beast_crowns c
)
select jsonb_build_object(
  'target_ids', (select jsonb_agg(match_id order by game_number) from approved),
  'games_ok', (select count(*) = 7 and bool_and(
    official_game_ok and records_ok and no_other_id and batting_ok and ledger_ok and pom_ok and apk_link_ok
  ) and sum((runs #>> '{}')::numeric) = 87 and sum((awarded_xp #>> '{}')::numeric) = 256
    and sum((raw_batting_points #>> '{}')::numeric) = 43 from game_proof),
  'protected_ok', (select count(*) = 11 and bool_and(ownership_ok) from protected_proof),
  'fingerprints', (select jsonb_object_agg(label, fingerprint) from fingerprints)
);
$proof$;

-- Mirrors career-store.ts and progression.ts, using recorded awards and the level floor.
create function pg_temp.nov28_careers()
returns table(player_id text, complete boolean, totals jsonb)
language sql stable set search_path = '' as $career$
with recursive career_players(player_id) as (
  values ('player-slot-3'), ('chaitanya-2')
), official as (
  select id, payload,
    coalesce(nullif(payload->'finalisedPlayerRecords', 'null'::jsonb),
      (payload #> '{teams,teamA,playerPerformances}') ||
      (payload #> '{teams,teamB,playerPerformances}')) as records,
    coalesce(payload #> '{teams,teamA,bowlingOvers}', '[]'::jsonb) ||
      coalesce(payload #> '{teams,teamB,bowlingOvers}', '[]'::jsonb) as overs
  from public.matches
  where status = 'finalised' and not is_demo and deleted_at is null
    and payload #>> '{result,type}' <> 'no_result'
), canonical as (
  select m.id as match_id, c.player_id, r.rec, m.overs
  from official m
  cross join lateral jsonb_array_elements(m.records) as r(rec)
  join career_players c on c.player_id = r.rec->>'playerId'
  where r.rec->'played' = 'true'::jsonb
), awards as (
  select a.*
  from public.match_stat_applications a
  join official m on m.id = a.match_id
  join career_players c on c.player_id = a.player_id
), career_inputs as (
  select c.player_id, c.match_id, c.rec, a.applied_at,
    coalesce(nullif(c.rec->>'runs', '')::bigint, 0) as runs,
    coalesce((c.rec->>'wickets')::bigint, 0) as wickets,
    c.rec->'didBat' = 'true'::jsonb as did_bat,
    c.rec->'wasOut' = 'true'::jsonb as was_out,
    b.over_count, b.conceded,
    case when a.xp_breakdown->>'awardedXP' ~ '^-?[0-9]+$'
      then (a.xp_breakdown->>'awardedXP')::bigint end as awarded_xp,
    coalesce(a.idempotency_key = c.match_id || ':' || c.player_id, false)
      and (jsonb_typeof(c.rec->'xpBreakdown') is distinct from 'object'
        or c.rec->'xpBreakdown' = a.xp_breakdown) as ledger_matches,
    row_number() over (partition by c.player_id order by a.applied_at, c.match_id) as step
  from canonical c
  left join awards a using (match_id, player_id)
  cross join lateral (
    select count(*) as over_count,
      coalesce(sum(nullif(o.over->>'runsConceded', '')::bigint), 0) as conceded
    from jsonb_array_elements(c.overs) as o(over)
    where o.over->>'bowlerId' = c.player_id
  ) b
), progression_limit as (
  select coalesce(sum(greatest(awarded_xp, 0)), 0) as max_xp from career_inputs
), levels(level_number, xp_floor) as (
  select 0, 0::bigint
  union all
  select level_number + 1, xp_floor + 150 + 50::bigint * level_number + 10::bigint * level_number * level_number
  from levels, progression_limit where xp_floor <= max_xp
), xp_replay(player_id, step, total_xp, level_number) as (
  select player_id, 0::bigint, 0::bigint, 0 from career_players
  union all
  select r.player_id, i.step, next.xp, next_level.level_number
  from xp_replay r
  join career_inputs i on i.player_id = r.player_id and i.step = r.step + 1
  join levels current_level on current_level.level_number = r.level_number
  cross join lateral (values (greatest(current_level.xp_floor, r.total_xp + coalesce(i.awarded_xp, 0)))) next(xp)
  cross join lateral (
    select level_number from levels where xp_floor <= next.xp order by level_number desc limit 1
  ) next_level
), cricket_totals as (
  select player_id, count(*) as matches, count(*) filter (where did_bat) as innings_batted,
    sum(case when did_bat then runs else 0 end) as runs,
    count(*) filter (where did_bat and runs between 50 and 99) as fifties,
    count(*) filter (where did_bat and runs >= 100) as centuries,
    count(*) filter (where did_bat and was_out and runs = 0) as dismissed_ducks,
    sum(wickets) as wickets,
    sum(coalesce((rec->>'catches')::bigint, 0)) as catches,
    sum(coalesce((rec->>'runOuts')::bigint, 0)) as run_outs,
    sum(coalesce((rec->>'stumpings')::bigint, 0)) as stumpings,
    sum(coalesce((rec->>'hatTricks')::bigint, 0)) as hat_tricks,
    count(*) filter (where wickets >= 3) as three_wicket_hauls,
    count(*) filter (where over_count > 0) as matches_bowled,
    sum(over_count) as completed_overs,
    sum(conceded) as total_runs_conceded
  from career_inputs group by player_id
), rebuilt as (
  select p.player_id,
    not exists (
      select 1 from career_inputs i where i.player_id = p.player_id
      group by match_id having count(*) <> 1 or not bool_and(ledger_matches and awarded_xp is not null)
    ) and not exists (
      select 1 from awards a where a.player_id = p.player_id
        and not exists (select 1 from canonical c where c.player_id = a.player_id and c.match_id = a.match_id)
    ) as complete,
    jsonb_build_object(
      'matches', coalesce(t.matches, 0), 'innings_batted', coalesce(t.innings_batted, 0),
      'runs', coalesce(t.runs, 0), 'fifties', coalesce(t.fifties, 0),
      'centuries', coalesce(t.centuries, 0), 'dismissed_ducks', coalesce(t.dismissed_ducks, 0),
      'wickets', coalesce(t.wickets, 0), 'catches', coalesce(t.catches, 0),
      'run_outs', coalesce(t.run_outs, 0), 'stumpings', coalesce(t.stumpings, 0),
      'hat_tricks', coalesce(t.hat_tricks, 0), 'three_wicket_hauls', coalesce(t.three_wicket_hauls, 0),
      'matches_bowled', coalesce(t.matches_bowled, 0), 'completed_overs', coalesce(t.completed_overs, 0),
      'total_runs_conceded', coalesce(t.total_runs_conceded, 0),
      'total_xp', xp.total_xp, 'level', xp.level_number
    ) as totals
  from career_players p
  left join cricket_totals t using (player_id)
  cross join lateral (
    select total_xp, level_number from xp_replay r
    where r.player_id = p.player_id order by step desc limit 1
  ) xp
)
select rebuilt.player_id, rebuilt.complete, rebuilt.totals from rebuilt;
$career$;

do $transfer$
declare
  old_id constant text := 'player-slot-3';
  new_id constant text := 'chaitanya-2';
  pre jsonb;
  post jsonb;
  target_ids text[];
  match_before jsonb;
  ledger_before jsonb;
  match_rec record;
  expected_payload jsonb;
  changed integer;
begin
  if (select count(*) from public.players
      where (id = 'chaitanya' and display_name = 'Chaitanya' and upper(card_title) = 'STEADY STORM')
        or (id = new_id and display_name = 'Chaitanya' and upper(card_title) = 'TRIPLE THREAT' and is_active)
        or (id = old_id and display_name = 'MAVERICK' and upper(card_title) = 'THE CHALLENGER' and is_active)) <> 3
    or not exists (select 1 from public.player_career_stats where player_id = 'chaitanya')
  then
    raise exception 'November 28 transfer: required player profile or original career missing';
  end if;

  pre := pg_temp.nov28_proof(old_id, new_id);
  if pre->'protected_ok' is distinct from 'true'::jsonb then
    raise exception 'November 28 transfer: protected November 14 or October 28 history failed validation';
  end if;
  if exists (
    select 1 from pg_temp.nov28_careers() r
    left join public.player_career_stats c using (player_id)
    where not r.complete or r.totals is distinct from
      (to_jsonb(c) - array['player_id', 'updated_at', 'stats_payload'])
  ) then
    raise exception 'November 28 transfer: stored careers do not reconcile with existing official history and ledger';
  end if;

  if pre->'games_ok' is distinct from 'true'::jsonb then
    post := pg_temp.nov28_proof(new_id, old_id);
    if post->'games_ok' = 'true'::jsonb then
      raise notice 'November 28 transfer: all seven games and ledgers are already transferred';
      return;
    end if;
    raise exception 'November 28 transfer: official game, identity, per-game totals, POM, ledger, or APK link mismatch';
  end if;

  if exists (
    select 1 from public.monthly_beast_crowns where month_key = '2026-11' and status = 'active'
  ) then
    raise exception 'November 28 transfer: active November crown requires separate review';
  end if;

  target_ids := array(select jsonb_array_elements_text(pre->'target_ids'));
  for match_rec in select id, payload from public.matches where id = any(target_ids)
  loop
    expected_payload := pg_temp.nov28_replace_player(match_rec.payload, old_id, new_id);
    if expected_payload = match_rec.payload
      or strpos(expected_payload::text, to_jsonb(old_id)::text) <> 0
      or pg_temp.nov28_replace_player(expected_payload, new_id, old_id) <> match_rec.payload
    then
      raise exception 'November 28 transfer: unknown player-ID location or irreversible mapping in %', match_rec.id;
    end if;
  end loop;

  select jsonb_object_agg(m.id, to_jsonb(m) - 'updated_at') into match_before
    from public.matches m where m.id = any(target_ids);
  select jsonb_object_agg(l.match_id, to_jsonb(l)) into ledger_before
    from public.match_stat_applications l where l.match_id = any(target_ids) and l.player_id = old_id;

  update public.matches m
    set payload = pg_temp.nov28_replace_player(m.payload, old_id, new_id)
    where m.id = any(target_ids);
  get diagnostics changed = row_count;
  if changed <> 7 then raise exception 'November 28 transfer: expected exactly seven match writes'; end if;

  update public.match_stat_applications l
    set player_id = new_id, idempotency_key = l.match_id || ':' || new_id
    where l.match_id = any(target_ids) and l.player_id = old_id;
  get diagnostics changed = row_count;
  if changed <> 7 then raise exception 'November 28 transfer: expected exactly seven ledger moves'; end if;

  if exists (
    select 1 from pg_temp.nov28_careers() r where not r.complete
  ) then
    raise exception 'November 28 transfer: incomplete ledger history after moving ownership';
  end if;

  update public.player_career_stats c set
    matches = v.matches, innings_batted = v.innings_batted, runs = v.runs,
    fifties = v.fifties, centuries = v.centuries, dismissed_ducks = v.dismissed_ducks,
    wickets = v.wickets, catches = v.catches, run_outs = v.run_outs, stumpings = v.stumpings,
    hat_tricks = v.hat_tricks, three_wicket_hauls = v.three_wicket_hauls,
    matches_bowled = v.matches_bowled, completed_overs = v.completed_overs,
    total_runs_conceded = v.total_runs_conceded, total_xp = v.total_xp, level = v.level
  from pg_temp.nov28_careers() r
  cross join lateral jsonb_populate_record(null::public.player_career_stats, r.totals) v
  where c.player_id = r.player_id;
  get diagnostics changed = row_count;
  if changed <> 2 then raise exception 'November 28 transfer: expected exactly two career writes'; end if;

  post := pg_temp.nov28_proof(new_id, old_id);
  if post->'games_ok' is distinct from 'true'::jsonb
    or post->'protected_ok' is distinct from 'true'::jsonb
    or post->'fingerprints' is distinct from pre->'fingerprints'
    or exists (
      select 1 from public.matches m where m.id = any(target_ids)
        and (to_jsonb(m) - 'updated_at') is distinct from
          jsonb_set(match_before->m.id, '{payload}',
            pg_temp.nov28_replace_player(match_before->m.id->'payload', old_id, new_id))
    )
    or exists (
      select 1 from public.match_stat_applications l
      where l.match_id = any(target_ids) and l.player_id = new_id
        and to_jsonb(l) is distinct from ((ledger_before->l.match_id) ||
          jsonb_build_object('player_id', new_id, 'idempotency_key', l.match_id || ':' || new_id))
    )
    or exists (
      select 1 from pg_temp.nov28_careers() r
      left join public.player_career_stats c using (player_id)
      where not r.complete or r.totals is distinct from
        (to_jsonb(c) - array['player_id', 'updated_at', 'stats_payload'])
    )
  then
    raise exception 'November 28 transfer: post-transfer conservation or protected-data check failed';
  end if;
end;
$transfer$;

drop function pg_temp.nov28_careers();
drop function pg_temp.nov28_proof(text, text);
drop function pg_temp.nov28_replace_player(jsonb, text, text);

commit;
