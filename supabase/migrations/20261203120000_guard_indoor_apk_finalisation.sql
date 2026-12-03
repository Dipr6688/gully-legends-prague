-- Bind an opted-in Dome award to the exact import revision used by the website
-- to replay and validate the deliveries. Leave the existing RPC unchanged.
create or replace function public.finalize_indoor_apk_import_atomic(
  apk_import_id uuid,
  finalisation_plan jsonb,
  expected_sync_version integer,
  expected_review_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_import public.apk_match_imports%rowtype;
  v_review jsonb;
begin
  if public.is_admin() is distinct from true then
    raise exception 'not_admin';
  end if;

  select *
    into v_import
    from public.apk_match_imports
   where id = apk_import_id
     for update;

  if not found then
    raise exception 'apk_import_not_found';
  end if;

  if v_import.is_demo then
    raise exception 'demo_apk_import_not_allowed';
  end if;

  -- The original RPC validates the linked official match on exact retries.
  if v_import.review_status = 'finalised' then
    return public.finalize_apk_import_atomic(apk_import_id, finalisation_plan);
  end if;

  if v_import.review_status is distinct from 'pending_review' then
    raise exception 'apk_import_not_pending_review';
  end if;

  if v_import.sync_version is distinct from expected_sync_version
     or v_import.review_version is distinct from expected_review_version
     or v_import.review_is_stale
     or (v_import.review_payload is not null and
         v_import.review_source_sync_version is distinct from v_import.sync_version) then
    raise exception 'stale_indoor_apk_review';
  end if;

  v_review := coalesce(v_import.review_payload, v_import.raw_payload);
  if v_review->>'venueId' is distinct from 'indoor-dome'
     or v_review->'indoorScoringVersion' is distinct from '1'::jsonb
     or finalisation_plan #>> '{finalMatch,venueId}' is distinct from 'indoor-dome'
     or finalisation_plan #> '{finalMatch,quickScoring,indoorScoringVersion}' is distinct from '1'::jsonb then
    raise exception 'invalid_indoor_apk_contract';
  end if;

  return public.finalize_apk_import_atomic(apk_import_id, finalisation_plan);
end;
$$;

revoke all on function public.finalize_indoor_apk_import_atomic(uuid, jsonb, integer, integer) from public;
revoke all on function public.finalize_indoor_apk_import_atomic(uuid, jsonb, integer, integer) from anon;
grant execute on function public.finalize_indoor_apk_import_atomic(uuid, jsonb, integer, integer) to authenticated;
