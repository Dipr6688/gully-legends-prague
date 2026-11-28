-- Run as the same SQL Editor role/time zone immediately after approved activation
-- and before crowning. Paste the saved precheck "baseline" JSON as a quoted
-- JSONB literal in saved_baseline instead of null::jsonb.
with visibility as (
  select bool_and(not row_security_active(table_name::regclass)) as complete
  from (values ('public.matches'), ('public.players'), ('public.player_career_stats'),
    ('public.match_stat_applications'), ('public.monthly_beast_crowns'), ('public.apk_match_imports'),
    ('public.match_stories'), ('public.monthly_beast_adjustments')) scopes(table_name)
), fingerprints(label, digest) as (
  -- Hash authoritative inputs, including rows not visible to the public reader.
  select 'matches', md5(coalesce(string_agg(md5(to_jsonb(m)::text), ',' order by m.id), '')) from public.matches m
  union all
  select 'player_profiles', md5(coalesce(string_agg(md5(to_jsonb(p)::text), ',' order by p.id), '')) from public.players p
  union all
  select 'careers', md5(coalesce(string_agg(md5(to_jsonb(c)::text), ',' order by c.player_id), '')) from public.player_career_stats c
  union all
  select 'xp_ledger', md5(coalesce(string_agg(md5(to_jsonb(l)::text), ',' order by l.idempotency_key), '')) from public.match_stat_applications l
  union all
  select 'crowns', md5(coalesce(string_agg(md5(to_jsonb(c)::text), ',' order by c.id), '')) from public.monthly_beast_crowns c
  union all
  select 'apk_imports', md5(coalesce(string_agg(md5(to_jsonb(a)::text), ',' order by a.id), '')) from public.apk_match_imports a
  union all
  select 'match_stories', md5(coalesce(string_agg(md5(to_jsonb(s)::text), ',' order by s.match_id), '')) from public.match_stories s
), baseline as (
  select jsonb_build_object('role', current_user, 'timeZone', current_setting('TimeZone'),
    'fingerprints', (select jsonb_object_agg(label, digest) from fingerprints)) as value
), adjustment as (
  select count(*) as count, coalesce(sum(adjustment_points), 0) as points,
    coalesce(bool_and(month_key = '2026-11' and category = 'batting' and player_id = 'dipanjan'
      and adjustment_points = 8 and reason = 'One-time November Batting Beast exception'
      and source_match_id = 'apk-match-63843f88-c3fc-4e53-9d37-703d68e12944'), false) as exact,
    coalesce(jsonb_agg(to_jsonb(a) order by month_key, category, player_id), '[]'::jsonb) as rows
  from public.monthly_beast_adjustments a
), evidence as (
  select e.*, a.count as adjustment_count, a.points as adjustment_points, a.exact as adjustment_exact,
    a.rows as adjustment_records, v.complete as full_visibility,
    e.dipanjan_base_points + a.points as dipanjan_effective_points,
    (select to_jsonb(c) from public.player_career_stats c where c.player_id = 'dipanjan') as dipanjan_career
  from public.dipanjan_november_batting_exception_evidence e cross join adjustment a cross join visibility v
), saved_baseline(value) as (
  values (null::jsonb) -- Replace only this value; this remains SELECT-only.
), fingerprint_checks as (
  select current_hash.key, saved.value #>> array['fingerprints', current_hash.key] as before_hash,
    current_hash.value as after_hash,
    coalesce(saved.value #>> array['fingerprints', current_hash.key] = current_hash.value, false) as unchanged
  from baseline b cross join saved_baseline saved
  cross join lateral jsonb_each_text(b.value->'fingerprints') current_hash
), checks as (
  select c.label, c.passed
  from evidence e cross join baseline b cross join saved_baseline saved
  cross join lateral (values
    ('Full visibility for protected tables', e.full_visibility),
    ('Dipanjan and Chaitanya-2 are active', e.players_ok),
    ('All seven matches and existing awards belong to Chaitanya-2', e.transfer_ok),
    ('Official Game 5 dismissal for zero and original V2 -8 duck are intact', e.reference_duck_ok),
    ('Complete November points evidence: Dipanjan 76 and Chaitanya-2 81 base points',
      e.standings_evidence_ok and e.dipanjan_base_points = 76
        and e.chaitanya_base_points = 81 and e.highest_other_batting_points = 81),
    ('Dipanjan career baseline available', e.dipanjan_career is not null),
    ('No active November crown (including demo)', not e.active_crown),
    ('Exactly one approved +8 credit and effective 84, with Chaitanya-2 at 81',
      e.adjustment_count = 1 and e.adjustment_exact and e.adjustment_points = 8
        and e.dipanjan_effective_points = 84 and e.chaitanya_base_points = 81),
    ('Saved baseline provided under the same role and time zone',
      saved.value->>'role' = b.value->>'role' and saved.value->>'timeZone' = b.value->>'timeZone'),
    ('Career XP, stats and Hall inputs unchanged',
      (select bool_and(unchanged) from fingerprint_checks where key in ('careers', 'player_profiles', 'matches'))),
    ('XP ledger, bowling/fielding, other months and original scoring unchanged',
      (select bool_and(unchanged) from fingerprint_checks where key in ('matches', 'xp_ledger'))),
    ('No unrelated changes to crowns, APK imports, or stories',
      (select bool_and(unchanged) from fingerprint_checks where key in ('crowns', 'apk_imports', 'match_stories')))
  ) c(label, passed)
)
select
  case when (select bool_and(coalesce(passed, false)) from checks) then 'PASS' else 'FAIL' end as result,
  (select jsonb_object_agg(label, case when passed then 'PASS' else 'FAIL' end) from checks) as checks,
  case when saved.value is null then 'Missing pre-activation baseline. Preservation is not verified.' end as warning,
  e.*, b.value as current_fingerprints,
  (select jsonb_object_agg(key, to_jsonb(f) - 'key') from fingerprint_checks f) as fingerprint_comparison
from evidence e cross join baseline b cross join saved_baseline saved;
