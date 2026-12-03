import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assemblePendingImportMatch, buildApkOfficialMatchId } from "../.test-build/lib/app-sync/assemble-pending-import.js";
import { buildFinalisationPlan } from "../.test-build/lib/supabase/match-finalisation-plan.js";

// This runner only constructs a fresh in-memory PostgreSQL database. It has no
// connection-string input. Build the TS fixtures with npm run test first.
assert.ok(process.env.PGLITE_MODULE, "Set PGLITE_MODULE to the extracted PGlite dist/index.js");
const { PGlite } = await import(pathToFileURL(resolve(process.env.PGLITE_MODULE)).href);
const db = new PGlite();
const migrations = [
  "20260807090000_admin_users.sql",
  "20260807093000_phase_2a_core_schema.sql",
  "20260807103000_atomic_match_finalisation.sql",
  "20260819120000_apk_pending_imports.sql",
  "20260820120000_apk_review_working_copy.sql",
  "20261104120000_venue_system.sql",
  "20261203120000_guard_indoor_apk_finalisation.sql",
  "20261203123000_bind_reviewed_match_finalisation.sql",
  "20261203130000_lock_scored_match_venue.sql"
];
const admin = "aaaaaaaa-0000-4000-8000-000000000001";
const nonAdmin = "aaaaaaaa-0000-4000-8000-000000000002";
const date = "2030-01-02";
const ids = ["aninda", "arunabha", "atripan", "biplab"];
let checks = 0;
const pass = (description) => { checks += 1; console.log("PASS " + description); };
const scalar = async (tx, sql, args) => Object.values((await tx.query(sql, args)).rows[0])[0];
const asRole = (role, callback, userId = admin) => db.transaction(async (tx) => {
  assert.ok(["authenticated", "anon", "service_role"].includes(role));
  await tx.exec("set local role " + role);
  await tx.query("select set_config('request.jwt.claims', $1, true)",
    [JSON.stringify({ role, ...(role === "authenticated" ? { sub: userId } : {}) })]);
  return callback(tx);
});
const rpc = (role, name, args, userId) => asRole(role, (tx) => {
  assert.match(name, /^[a-z_]+$/);
  const placeholders = args.map((_, i) => "$" + (i + 1)).join(", ");
  return scalar(tx, "select public." + name + "(" + placeholders + ")", args);
}, userId);

function fixture(offlineMatchId, order, dome, version = 1, matchDate = date) {
  const timestamp = matchDate + "T" + (10 + order) + ":00:00Z";
  function innings(team) {
    return Array.from({ length: 6 }, (_, index) => {
      const battingA = team === "teamA";
      const four = index === 0 && battingA;
      return {
        id: team + "-" + index, sequence: index + 1, battingTeamId: team,
        bowlingTeamId: battingA ? "teamB" : "teamA", strikerId: battingA ? "aninda" : "atripan",
        bowlerId: battingA ? "atripan" : "arunabha", nonStrikerId: "", batterRuns: four ? 4 : 0,
        extras: 0, extraType: null, legalDelivery: true, wicket: null, timestamp,
        ...(dome && four ? { boundary: "four", fieldingEvents: [{ type: "dropped_catch", fielderId: "atripan" }] } : {})
      };
    });
  }
  return {
    offlineMatchId, syncVersion: version, isDemo: false, startedAt: timestamp, matchDate,
    matchName: offlineMatchId, venueId: dome ? "indoor-dome" : "open-field",
    ...(dome ? { indoorScoringVersion: 1 } : {}),
    scheduledOversPerInnings: 1, battingMode: "single_batter", battingFirstTeamId: "teamA",
    teamAPlayerIds: ids.slice(0, 2), teamBPlayerIds: ids.slice(2),
    inningsAEvents: innings("teamA"), inningsBEvents: innings("teamB")
  };
}
async function upload(payload) {
  return rpc("authenticated", "upsert_apk_match_import_atomic",
    [payload, null, { ok: true }, payload.matchDate, "apk"]);
}
async function planFor(row, indoorEnabled, matchId = buildApkOfficialMatchId(row.id)) {
  const assembly = assemblePendingImportMatch({
    payload: row.review_payload ?? row.raw_payload, matchId,
    indoorEnabled, playerOfMatchId: "aninda"
  });
  assert.ok(assembly.ok, JSON.stringify(assembly.validationResult));
  const careerRows = (await db.query("select * from public.player_career_stats")).rows;
  return buildFinalisationPlan({
    finalMatch: assembly.derivedMatch, careerRows, existingApplications: [], indoorEnabled
  });
}
const reviewed = (id, plan, sync = 1, review = 0) =>
  rpc("authenticated", "finalize_reviewed_apk_import", [id, plan, sync, review]);
const trusted = (id, plan, sync, review, enabled = true, userId = admin) =>
  rpc("service_role", "finalize_trusted_indoor_apk_import", [id, plan, sync, review, userId, enabled]);

async function applyMigration(migration) {
  await db.exec(await readFile(new URL("../supabase/migrations/" + migration, import.meta.url), "utf8"));
}

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
    $$;
    create function auth.role() returns text language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role'
    $$;
    grant usage on schema auth to public;
  `);
  for (const migration of migrations.slice(0, -1)) await applyMigration(migration);
  pass("explicit finalisation migration allowlist applied in memory; no historical corrections");
  await db.query("insert into auth.users values ($1), ($2)", [admin, nonAdmin]);
  await db.query("insert into public.admin_users (user_id) values ($1)", [admin]);
  await db.query(`insert into public.players (id, slug, display_name, card_title, role, card_image)
    select id, id, id, id, 'test', '/test.png' from unnest($1::text[]) as id`, [ids]);
  await db.exec("insert into public.player_career_stats (player_id) select id from public.players");

  const dome = (await upload(fixture("dome", 0, true))).import_record;
  const dome2 = (await upload(fixture("dome2", 1, true))).import_record;
  const open = (await upload(fixture("open", 2, false))).import_record;
  const open2 = (await upload(fixture("open2", 3, false))).import_record;
  const domePlan = await planFor(dome, true);
  await assert.rejects(upload(fixture("dome", 0, false, 2)), /apk_dome_venue_changed/);
  await assert.rejects(rpc("authenticated", "finalize_apk_import_atomic", [dome.id, domePlan]), /trusted_indoor_finalisation_required/);
  await assert.rejects(reviewed(dome.id, domePlan), /trusted_indoor_finalisation_required/);
  await assert.rejects(rpc("authenticated", "finalize_indoor_apk_import_atomic", [dome.id, domePlan, 1, 0]), /permission denied/);
  await assert.rejects(rpc("authenticated", "finalize_trusted_indoor_apk_import", [dome.id, domePlan, 1, 0, admin, true]), /permission denied/);
  await assert.rejects(rpc("authenticated", "finalize_match_atomic", [domePlan]), /trusted_indoor_finalisation_required/);
  await assert.rejects(rpc("anon", "finalize_reviewed_apk_import", [dome.id, domePlan, 1, 0]), /permission denied/);
  await assert.rejects(trusted(dome.id, domePlan, 1, 0, true, nonAdmin), /not_admin/);
  await assert.rejects(trusted(dome.id, domePlan, 1, 0, false), /indoor_xp_not_active/);
  const tampered = structuredClone(domePlan);
  tampered.finalMatch.quickScoring.inningsAEvents[0].boundary = "six";
  await assert.rejects(trusted(dome.id, tampered, 1, 0), /invalid_indoor_apk_contract/);
  const mismatched = structuredClone(domePlan);
  mismatched.finalMatch.quickScoring.inningsAEvents[0].boundary = "six";
  await assert.rejects(trusted(dome.id, mismatched, 1, 0), /invalid_indoor_apk_contract/);
  await assert.rejects(asRole("authenticated", (tx) => tx.exec("update public.player_career_stats set total_xp = 99")), /permission denied/);
  await assert.rejects(asRole("authenticated", (tx) => tx.query("update public.apk_match_imports set raw_payload = '{}' where id = $1", [dome.id])), /permission denied/);
  assert.equal(await scalar(db, "select count(*)::int from public.match_stat_applications"), 0);
  pass("real ACLs block legacy and trusted RPC bypass, unapproved Admin and disabled awards");

  await assert.rejects(reviewed(open.id, await planFor(open, false)), /same_day_pending/);
  await assert.rejects(trusted(dome2.id, await planFor(dome2, true), 1, 0), /same_day_pending/);
  await asRole("authenticated", (tx) => tx.query("update public.apk_match_imports set review_status = 'rejected' where id = $1", [dome.id]));
  assert.equal((await upload(fixture("dome", 0, true, 2))).import_record.review_status, "rejected");
  await assert.rejects(reviewed(open.id, await planFor(open, false)), /same_day_pending/);
  const domeResult = await trusted(dome2.id, await planFor(dome2, true), 1, 0);
  const openResult = await reviewed(open.id, await planFor(open, false));
  const open2Result = await rpc("authenticated", "finalize_apk_import_atomic", [open2.id, await planFor(open2, false)]);
  assert.deepEqual([domeResult.match_number, openResult.match_number, open2Result.match_number], [1, 2, 3]);
  assert.equal(await scalar(db, "select count(*)::int from public.matches where status = 'finalised'"), 3);
  const bowlingAward = await scalar(db, "select xp_breakdown from public.match_stat_applications where match_id = $1 and player_id = 'atripan'", [domeResult.match_id]);
  assert.deepEqual([bowlingAward.xpPolicy, bowlingAward.droppedCatchXP], ["indoor-dome", -3]);
  pass("explicit rejection, repeated rejected upload, activation, real awards and chronological numbering");

  const retryPlan = await planFor(dome2, true);
  assert.equal((await reviewed(dome2.id, retryPlan)).already_applied, true);
  const before = await scalar(db, "select count(*)::int from public.match_stat_applications");
  for (const version of [2, 2, 3]) {
    const result = await upload(fixture("dome2", 1, true, version));
    assert.equal(result.import_record.review_status, "correction_pending");
    assert.equal(result.import_record.finalised_match_id, domeResult.match_id);
  }
  await assert.rejects(reviewed(dome2.id, retryPlan, 1, 0), /stale_apk_review/);
  await assert.rejects(trusted(dome2.id, retryPlan, 3, 0), /apk_import_not_pending_review/);
  assert.equal(await scalar(db, "select count(*)::int from public.match_stat_applications"), before);
  pass("idempotent retry and repeated correction uploads preserve official link and award count");

  const live = (await upload(fixture("revision", 0, true, 1, "2030-01-03"))).import_record;
  const stalePlan = await planFor(live, true);
  const newer = (await upload(fixture("revision", 0, true, 2, "2030-01-03"))).import_record;
  await assert.rejects(trusted(live.id, stalePlan, 1, 0), /stale_apk_review/);
  const save = (sync, review, body) => asRole("authenticated", (tx) => tx.query(`
    update public.apk_match_imports
      set review_payload = $1, review_source_sync_version = $2, review_version = $3::integer + 1
      where id = $4 and sync_version = $2 and review_version = $3 and review_status = 'pending_review'
      returning review_version`, [body, sync, review, live.id]));
  assert.equal((await save(1, 0, live.raw_payload)).rows.length, 0);
  assert.equal((await save(2, 0, newer.raw_payload)).rows.length, 1);
  assert.equal((await save(2, 0, newer.raw_payload)).rows.length, 0);
  await assert.rejects(trusted(live.id, stalePlan, 2, 0), /stale_apk_review/);
  const newest = (await upload(fixture("revision", 0, true, 3, "2030-01-03"))).import_record;
  assert.equal(newest.review_is_stale, true);
  assert.deepEqual(newest.review_payload, newer.raw_payload);
  await assert.rejects(trusted(live.id, stalePlan, 3, 1), /stale_apk_review/);
  pass("new upload after confirmation, stale sync/review saves and official award attempts");

  const websiteId = "website-dome-test";
  const nextPlan = await planFor({ raw_payload: fixture("website-dome", 0, true, 1, "2030-01-04") }, true, websiteId);
  await asRole("authenticated", (tx) => tx.query(`
    insert into public.matches (id, name, match_date, status, payload)
    values ($1, 'Website Dome', '2030-01-04', 'in_progress', $2::jsonb)
  `, [websiteId, { ...nextPlan.finalMatch, status: "in_progress" }]));
  const historicalSnapshot = async () => ({
    matches: (await db.query(`select to_jsonb(m) - 'scoring_venue_locked' as row
      from public.matches m where status = 'finalised' order by id`)).rows,
    ledger: (await db.query("select * from public.match_stat_applications order by match_id, player_id")).rows
  });
  const historical = await historicalSnapshot();
  await applyMigration(migrations.at(-1));
  assert.deepEqual(await historicalSnapshot(), historical);
  assert.equal(await scalar(db, "select scoring_venue_locked from public.matches where id = $1", [websiteId]), false);
  await assert.rejects(asRole("authenticated", (tx) => tx.query(`
    update public.matches set payload = payload || '{"venueId":"open-field"}' where id = $1
  `, [websiteId])), /match_scoring_venue_locked/);
  pass("venue lock migration leaves official records unchanged and recognises already-recorded live deliveries");

  await assert.rejects(rpc("authenticated", "finalize_match_atomic", [nextPlan]), /trusted_indoor_finalisation_required/);
  await assert.rejects(asRole("authenticated", (tx) => tx.query(
    "update public.matches set status = 'finalised' where id = $1", [websiteId]
  )), /row-level security/);
  await assert.rejects(rpc("service_role", "finalize_trusted_indoor_match", [nextPlan, admin]), /stale_match/);
  nextPlan.expectedMatchUpdatedAt = await scalar(db, "select updated_at::text from public.matches where id = $1", [websiteId]);
  const savedWebsite = await rpc("service_role", "finalize_trusted_indoor_match", [nextPlan, admin]);
  assert.equal(savedWebsite.match_id, websiteId);
  assert.equal(await scalar(db, "select updated_by::text from public.matches where id = $1", [websiteId]), admin);
  pass("website scoring draft writes still work; only trusted replay of the saved revision can award Dome XP");

  const dateForVenueTest = "2030-01-05";
  const stagedDomeId = "website-venue-dome";
  const stagedOpenId = "website-venue-open";
  const stagedDome = await planFor({ raw_payload: fixture("website-venue-dome", 0, true, 1, dateForVenueTest) }, true, stagedDomeId);
  const stagedOpen = await planFor({ raw_payload: fixture("website-venue-open", 1, false, 1, dateForVenueTest) }, false, stagedOpenId);
  const policyPayload = (plan, venueId, hasEvent = false) => {
    const { finalMatch } = plan;
    return {
      ...finalMatch, venueId, status: "in_progress",
      quickScoring: {
        ...finalMatch.quickScoring,
        ...(venueId === "indoor-dome" ? { indoorScoringVersion: 1 } : { indoorScoringVersion: undefined }),
        inningsAEvents: hasEvent ? finalMatch.quickScoring.inningsAEvents.slice(0, 1) : [],
        inningsBEvents: []
      }
    };
  };
  const venueState = async (id) => (await db.query(
    "select venue_id, scoring_venue_locked, payload, updated_at::text from public.matches where id = $1",
    [id]
  )).rows[0];
  const saveVenueFixture = (id, status, payload) => asRole("authenticated", (tx) => tx.query(
    "update public.matches set payload = $1, status = $2 where id = $3", [{ ...payload, status }, status, id]
  ));
  for (const [plan, startVenue] of [[stagedDome, "open-field"], [stagedOpen, "indoor-dome"]]) {
    await asRole("authenticated", (tx) => tx.query(
      "insert into public.matches (id, name, match_date, status, payload) values ($1, $1, $2, 'draft', $3)",
      [plan.matchId, dateForVenueTest, { ...policyPayload(plan, startVenue), status: "draft" }]
    ));
    await saveVenueFixture(plan.matchId, "draft", policyPayload(plan, plan.finalMatch.venueId));
    assert.equal((await venueState(plan.matchId)).venue_id, plan.finalMatch.venueId);
    await saveVenueFixture(plan.matchId, "in_progress", policyPayload(plan, startVenue));
    assert.equal((await venueState(plan.matchId)).scoring_venue_locked, false);
    await saveVenueFixture(plan.matchId, "in_progress", policyPayload(plan, plan.finalMatch.venueId));
    assert.equal((await venueState(plan.matchId)).venue_id, plan.finalMatch.venueId);
  }
  pass("draft venue switches in both directions and pre-delivery edits remain allowed");

  for (const [plan, wrongVenue] of [[stagedDome, "open-field"], [stagedOpen, "indoor-dome"]]) {
    const id = plan.matchId;
    await assert.rejects(saveVenueFixture(id, "in_progress", policyPayload(plan, wrongVenue, true)), /match_scoring_venue_locked/);
    await saveVenueFixture(id, "in_progress", policyPayload(plan, plan.finalMatch.venueId, true));
    const resumed = await venueState(id);
    assert.equal(resumed.scoring_venue_locked, true);
    await assert.rejects(saveVenueFixture(id, "in_progress", { ...resumed.payload, venueId: wrongVenue }), /match_scoring_venue_locked/);
    await assert.rejects(asRole("authenticated", (tx) => tx.query(
      "update public.matches set venue_id = $1 where id = $2", [wrongVenue, id]
    )), /match_scoring_venue_locked/);
    await assert.rejects(saveVenueFixture(id, "in_progress", {
      ...resumed.payload,
      quickScoring: { ...resumed.payload.quickScoring, indoorScoringVersion: wrongVenue === "indoor-dome" ? 1 : undefined }
    }), /match_scoring_venue_locked/);
    await saveVenueFixture(id, "in_progress", policyPayload(plan, plan.finalMatch.venueId));
    await asRole("authenticated", (tx) => tx.query(
      "update public.matches set scoring_venue_locked = false where id = $1", [id]
    ));
    assert.equal((await venueState(id)).scoring_venue_locked, true);
    await assert.rejects(saveVenueFixture(id, "draft", policyPayload(plan, wrongVenue)), /match_scoring_venue_locked/);
    await assert.rejects(asRole("authenticated", (tx) => tx.query("delete from public.matches where id = $1", [id])),
      /match_scoring_venue_locked/);
    const corrected = policyPayload(plan, plan.finalMatch.venueId, true);
    corrected.quickScoring.inningsAEvents[0] = {
      ...corrected.quickScoring.inningsAEvents[0], batterRuns: 0, boundary: undefined,
      wicket: { type: "bowled", dismissedPlayerId: "aninda", fielderId: null, newBatterId: "arunabha", completedRuns: 0 }
    };
    await saveVenueFixture(id, "in_progress", corrected);
    const updated = (await venueState(id)).payload.quickScoring.inningsAEvents[0];
    assert.deepEqual([updated.batterRuns, updated.wicket.type], [0, "bowled"]);
    await saveVenueFixture(id, "in_progress", plan.finalMatch);
  }
  pass("first delivery, resume and Undo preserve venue/version; ordinary run and wicket corrections still work");

  const forged = await planFor({ raw_payload: fixture("forged-open", 0, false, 1, dateForVenueTest) }, false, stagedDomeId);
  const beforeForged = await historicalSnapshot();
  await assert.rejects(rpc("authenticated", "finalize_match_atomic", [forged]), /trusted_indoor_finalisation_required/);
  await assert.rejects(rpc("service_role", "finalize_trusted_indoor_match", [forged, admin]), /invalid_indoor_contract/);
  assert.deepEqual(await historicalSnapshot(), beforeForged);
  const officialOpen = await planFor({ raw_payload: fixture("website-venue-open", 1, false, 1, dateForVenueTest) }, false, stagedOpenId);
  officialOpen.expectedMatchUpdatedAt = (await venueState(stagedOpenId)).updated_at;
  assert.equal((await rpc("authenticated", "finalize_match_atomic", [officialOpen])).match_id, stagedOpenId);
  assert.equal(await scalar(db, "select venue_id from public.matches where id = $1", [stagedOpenId]), "open-field");
  pass("forged Open Field finalisation rejected, legitimate Open Field finalisation and historical ledgers preserved");
  console.log(checks + " PostgreSQL fixture groups passed (single session; no parallel lock scheduling).");
} finally {
  await db.close();
}
