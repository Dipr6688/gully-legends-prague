begin;

create schema dome_finalisation_private;
revoke all on schema dome_finalisation_private from public, anon, authenticated, service_role;

-- Keep the existing award, idempotency, numbering and crown implementations.
alter function public.finalize_match_atomic(jsonb)
  set schema dome_finalisation_private;
alter function public.finalize_apk_import_atomic(uuid, jsonb)
  set schema dome_finalisation_private;
revoke all on function dome_finalisation_private.finalize_match_atomic(jsonb)
  from public, anon, authenticated, service_role;
revoke all on function dome_finalisation_private.finalize_apk_import_atomic(uuid, jsonb)
  from public, anon, authenticated, service_role;
do $$
begin
  if pg_catalog.to_regprocedure('public.finalize_indoor_apk_import_atomic(uuid,jsonb,integer,integer)') is not null then
    revoke all on function public.finalize_indoor_apk_import_atomic(uuid, jsonb, integer, integer)
      from public, anon, authenticated, service_role;
  end if;
end;
$$;

create function dome_finalisation_private.is_dome(payload jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    payload->>'venueId' = 'indoor-dome'
    or payload ? 'indoorScoringVersion'
    or payload #> '{quickScoring,indoorScoringVersion}' is not null
    or pg_catalog.jsonb_path_exists(payload, '$.finalisedPlayerRecords[*].xpBreakdown ? (@.xpPolicy == "indoor-dome")'),
    false
  );
$$;

create function dome_finalisation_private.plan_is_dome(plan jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select dome_finalisation_private.is_dome(plan->'finalMatch')
    or coalesce(pg_catalog.jsonb_path_exists(plan, '$.applications[*].progression.xpBreakdown ? (@.xpPolicy == "indoor-dome")'), false);
$$;

-- PostgREST sets the SQL role from the authenticated JWT. Checking the SQL
-- role as well avoids treating a request claim alone as a privileged caller.
create function dome_finalisation_private.set_trusted_admin(admin_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if pg_catalog.current_setting('role', true) is distinct from 'service_role'
     or auth.role() is distinct from 'service_role' then
    raise exception 'trusted_indoor_finalisation_required';
  end if;
  if not exists (select 1 from public.admin_users where user_id = admin_user_id) then
    raise exception 'not_admin';
  end if;

  -- The existing atomic writers use auth.uid() for authorization and audit.
  perform pg_catalog.set_config('request.jwt.claim.sub', admin_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', admin_user_id, 'role', 'service_role')::text, true);
end;
$$;

create function public.finalize_match_atomic(finalisation_plan jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.matches%rowtype;
begin
  if public.is_admin() is distinct from true then raise exception 'not_admin'; end if;
  select * into saved from public.matches
    where id = finalisation_plan->>'matchId' for update;

  -- Read-only idempotent retries remain compatible even after deactivation.
  if not (saved.status is not distinct from 'finalised' and saved.stats_applied_at is not null)
     and (dome_finalisation_private.is_dome(saved.payload) or saved.venue_id = 'indoor-dome'
          or dome_finalisation_private.plan_is_dome(finalisation_plan))
     and (pg_catalog.current_setting('role', true) is distinct from 'service_role'
          or auth.role() is distinct from 'service_role') then
    raise exception 'trusted_indoor_finalisation_required';
  end if;
  return dome_finalisation_private.finalize_match_atomic(finalisation_plan);
end;
$$;

create function public.finalize_trusted_indoor_match(finalisation_plan jsonb, admin_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare saved public.matches%rowtype;
begin
  perform dome_finalisation_private.set_trusted_admin(admin_user_id);
  select * into saved from public.matches
    where id = finalisation_plan->>'matchId' for update;
  if saved.payload->>'venueId' is distinct from 'indoor-dome'
     or saved.payload #> '{quickScoring,indoorScoringVersion}' is distinct from '1'::jsonb
     or finalisation_plan #>> '{finalMatch,venueId}' is distinct from 'indoor-dome'
     or finalisation_plan #> '{finalMatch,quickScoring,indoorScoringVersion}' is distinct from '1'::jsonb then
    raise exception 'invalid_indoor_contract';
  end if;
  if nullif(finalisation_plan->>'expectedMatchUpdatedAt', '')::timestamptz is distinct from saved.updated_at
     or saved.payload #> '{quickScoring,inningsAEvents}' is distinct from finalisation_plan #> '{finalMatch,quickScoring,inningsAEvents}'
     or saved.payload #> '{quickScoring,inningsBEvents}' is distinct from finalisation_plan #> '{finalMatch,quickScoring,inningsBEvents}' then
    raise exception 'stale_match';
  end if;
  return dome_finalisation_private.finalize_match_atomic(finalisation_plan);
end;
$$;

create function dome_finalisation_private.finalize_reviewed_import(
  apk_import_id uuid, finalisation_plan jsonb, expected_sync_version integer,
  expected_review_version integer, allow_new_indoor boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
  import_row public.apk_match_imports%rowtype;
  reviewed jsonb;
begin
  if public.is_admin() is distinct from true then raise exception 'not_admin'; end if;
  select * into import_row from public.apk_match_imports where id = apk_import_id for update;
  if not found then raise exception 'apk_import_not_found'; end if;
  if import_row.is_demo then raise exception 'demo_apk_import_not_allowed'; end if;
  if import_row.sync_version is distinct from expected_sync_version
     or import_row.review_version is distinct from expected_review_version
     or import_row.review_is_stale
     or (import_row.review_payload is not null and
         import_row.review_source_sync_version is distinct from import_row.sync_version) then
    raise exception 'stale_apk_review';
  end if;

  if import_row.review_status = 'finalised' then
    -- The legacy function verifies the linked official row without awarding again.
    return dome_finalisation_private.finalize_apk_import_atomic(apk_import_id, finalisation_plan);
  end if;
  if import_row.review_status is distinct from 'pending_review' then
    raise exception 'apk_import_not_pending_review';
  end if;
  if finalisation_plan->>'matchId' is distinct from ('apk-match-' || apk_import_id::text) then
    raise exception 'invalid_apk_match_id';
  end if;

  reviewed := coalesce(import_row.review_payload, import_row.raw_payload);
  if allow_new_indoor then
    if import_row.raw_payload->>'venueId' is distinct from 'indoor-dome'
       or import_row.raw_payload->'indoorScoringVersion' is distinct from '1'::jsonb
       or reviewed->>'venueId' is distinct from 'indoor-dome'
       or reviewed->'indoorScoringVersion' is distinct from '1'::jsonb
       or finalisation_plan #>> '{finalMatch,venueId}' is distinct from 'indoor-dome'
       or finalisation_plan #> '{finalMatch,quickScoring,indoorScoringVersion}' is distinct from '1'::jsonb
       or finalisation_plan #> '{finalMatch,quickScoring,inningsAEvents}' is distinct from reviewed->'inningsAEvents'
       or finalisation_plan #> '{finalMatch,quickScoring,inningsBEvents}' is distinct from reviewed->'inningsBEvents' then
      raise exception 'invalid_indoor_apk_contract';
    end if;
  elsif dome_finalisation_private.is_dome(import_row.raw_payload)
     or dome_finalisation_private.is_dome(reviewed)
     or dome_finalisation_private.plan_is_dome(finalisation_plan) then
    raise exception 'trusted_indoor_finalisation_required';
  end if;

  return dome_finalisation_private.finalize_apk_import_atomic(apk_import_id, finalisation_plan);
end;
$$;

create function public.finalize_reviewed_apk_import(
  apk_import_id uuid, finalisation_plan jsonb, expected_sync_version integer, expected_review_version integer
) returns jsonb language sql security definer set search_path = '' as $$
  select dome_finalisation_private.finalize_reviewed_import(
    apk_import_id, finalisation_plan, expected_sync_version, expected_review_version, false);
$$;

create function public.finalize_trusted_indoor_apk_import(
  apk_import_id uuid, finalisation_plan jsonb, expected_sync_version integer,
  expected_review_version integer, admin_user_id uuid, allow_new_awards boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform dome_finalisation_private.set_trusted_admin(admin_user_id);
  if allow_new_awards is distinct from true then raise exception 'indoor_xp_not_active'; end if;
  return dome_finalisation_private.finalize_reviewed_import(
    apk_import_id, finalisation_plan, expected_sync_version, expected_review_version, true);
end;
$$;

-- Keep the old Open Field signature usable by the currently deployed website.
create function public.finalize_apk_import_atomic(apk_import_id uuid, finalisation_plan jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare import_row public.apk_match_imports%rowtype;
begin
  if public.is_admin() is distinct from true then raise exception 'not_admin'; end if;
  select * into import_row from public.apk_match_imports where id = apk_import_id for update;
  if not found then raise exception 'apk_import_not_found'; end if;
  if import_row.review_status is distinct from 'finalised' and (
    dome_finalisation_private.is_dome(import_row.raw_payload)
    or dome_finalisation_private.is_dome(import_row.review_payload)
    or dome_finalisation_private.plan_is_dome(finalisation_plan)
  ) then raise exception 'trusted_indoor_finalisation_required'; end if;
  return dome_finalisation_private.finalize_apk_import_atomic(apk_import_id, finalisation_plan);
end;
$$;

revoke all on function public.finalize_match_atomic(jsonb),
  public.finalize_apk_import_atomic(uuid, jsonb),
  public.finalize_reviewed_apk_import(uuid, jsonb, integer, integer),
  public.finalize_trusted_indoor_apk_import(uuid, jsonb, integer, integer, uuid, boolean),
  public.finalize_trusted_indoor_match(jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.finalize_match_atomic(jsonb),
  public.finalize_apk_import_atomic(uuid, jsonb),
  public.finalize_reviewed_apk_import(uuid, jsonb, integer, integer) to authenticated;
grant execute on function public.finalize_trusted_indoor_apk_import(uuid, jsonb, integer, integer, uuid, boolean),
  public.finalize_trusted_indoor_match(jsonb, uuid) to service_role;

-- No application client writes careers or award ledgers directly. The existing
-- SECURITY DEFINER finalisation, maintenance and crown RPCs retain their writes.
revoke insert, update, delete on public.player_career_stats, public.match_stat_applications
  from public, anon, authenticated;

create policy "Clients cannot insert official match results" on public.matches
  as restrictive for insert to authenticated
  with check (status <> 'finalised' and finalised_at is null and stats_applied_at is null);
create policy "Clients cannot update official match results" on public.matches
  as restrictive for update to authenticated
  using (status <> 'finalised' and finalised_at is null and stats_applied_at is null)
  with check (status <> 'finalised' and finalised_at is null and stats_applied_at is null);
create policy "Clients cannot delete official match results" on public.matches
  as restrictive for delete to authenticated
  using (status <> 'finalised' and finalised_at is null and stats_applied_at is null);

-- The APK upsert RPC owns the raw columns, sync version, and provenance link.
-- Authenticated Admin writes are limited to the work copy and rejection.
revoke insert, update, delete on public.apk_match_imports from public, anon, authenticated;
grant update (review_payload, review_derived_match_payload, review_validation_result,
  review_source_sync_version, review_version, review_updated_at, review_is_stale,
  review_status, match_date, updated_by) on public.apk_match_imports to authenticated;
create policy "Clients can only change pending unlinked imports" on public.apk_match_imports
  as restrictive for update to authenticated
  using (review_status = 'pending_review' and finalised_match_id is null)
  with check (review_status in ('pending_review', 'rejected') and finalised_match_id is null);

create function dome_finalisation_private.guard_apk_import_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.review_status = 'pending_review' and (
    new.review_version is distinct from old.review_version + 1
    or new.review_source_sync_version is distinct from old.sync_version
    or new.review_is_stale
    or new.review_payload->>'venueId' is distinct from old.raw_payload->>'venueId'
    or new.review_payload->'indoorScoringVersion' is distinct from old.raw_payload->'indoorScoringVersion'
  ) then raise exception 'stale_apk_review'; end if;

  if new.sync_version > old.sync_version then
    if dome_finalisation_private.is_dome(old.raw_payload)
       and new.raw_payload->>'venueId' is distinct from old.raw_payload->>'venueId' then
      raise exception 'apk_dome_venue_changed';
    end if;
    if old.finalised_match_id is not null or old.review_status in ('finalised', 'correction_pending') then
      new.review_status := 'correction_pending';
      new.finalised_match_id := old.finalised_match_id;
    elsif old.review_status = 'rejected' and dome_finalisation_private.is_dome(old.raw_payload) then
      -- An explicit rejection can unblock same-day Open Field numbering. A
      -- subsequent upload must not silently reopen that historical slot.
      new.review_status := 'rejected';
    end if;
  end if;
  return new;
end;
$$;

create trigger keep_linked_apk_corrections_pending
before update on public.apk_match_imports
for each row execute function dome_finalisation_private.guard_apk_import_update();

revoke execute on all functions in schema dome_finalisation_private from public, anon, authenticated, service_role;

commit;
