begin;

-- Setup can be locked before any delivery. Conversely, Undo can remove every
-- delivery. Neither setupLocked nor an empty event array can unlock this flag.
alter table public.matches
  add column scoring_venue_locked boolean not null default false;

create function dome_finalisation_private.lock_scored_match_venue()
returns trigger language plpgsql set search_path = '' as $$
declare
  was_locked boolean;
  has_delivery boolean;
  team_a_first_delivery constant jsonpath := 'strict $.quickScoring.inningsAEvents[0]';
  team_b_first_delivery constant jsonpath := 'strict $.quickScoring.inningsBEvents[0]';
begin
  if tg_op <> 'DELETE' then
    has_delivery :=
      coalesce(pg_catalog.jsonb_path_exists(new.payload, team_a_first_delivery, '{}'::jsonb, true), false)
      or coalesce(pg_catalog.jsonb_path_exists(new.payload, team_b_first_delivery, '{}'::jsonb, true), false);
  end if;
  if tg_op = 'INSERT' then
    new.scoring_venue_locked := has_delivery;
    return new;
  end if;

  -- Recognise deliveries on older active rows without rewriting history or
  -- changing updated_at on matches that have not been opened since migration.
  was_locked := old.scoring_venue_locked or (old.status <> 'finalised' and (
    coalesce(pg_catalog.jsonb_path_exists(old.payload, team_a_first_delivery, '{}'::jsonb, true), false)
    or coalesce(pg_catalog.jsonb_path_exists(old.payload, team_b_first_delivery, '{}'::jsonb, true), false)
  ));

  if tg_op = 'DELETE' then
    if was_locked and current_user in ('authenticated', 'anon') then
      raise exception 'match_scoring_venue_locked';
    end if;
    return old;
  end if;

  -- The first delivery locks the already-saved setup, not a replacement
  -- venue submitted together with that delivery by a stale tab.
  if (was_locked or (old.status <> 'finalised' and has_delivery)) and (
    new.id is distinct from old.id
    or new.venue_id is distinct from old.venue_id
    or (new.payload ? 'venueId' and new.payload->>'venueId' is distinct from old.venue_id)
    or (old.payload ? 'venueId' and new.payload->>'venueId' is distinct from old.payload->>'venueId')
    or new.payload #> '{quickScoring,indoorScoringVersion}'
      is distinct from old.payload #> '{quickScoring,indoorScoringVersion}'
  ) then
    raise exception 'match_scoring_venue_locked';
  end if;

  new.scoring_venue_locked := was_locked or (old.status <> 'finalised' and has_delivery);
  return new;
end;
$$;

-- Runs before sync_matches_venue_id so we can inspect attempts to change
-- either the typed venue column or the venue in the incoming payload.
create trigger lock_scored_match_venue
before insert or update or delete on public.matches
for each row execute function dome_finalisation_private.lock_scored_match_venue();

revoke all on function dome_finalisation_private.lock_scored_match_venue()
  from public, anon, authenticated, service_role;

commit;
