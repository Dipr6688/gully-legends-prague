# Dome XP rollout

The site remains the official scoring authority. Do not set
`INDOOR_DOME_XP_ENABLED=true` in Production until the rule review and website/APK
parity checks are complete. Unset (or any value other than `true`) disables
official indoor scoring. The Formula Room selector is read-only and shows
inactive rules as a preview. QA should use local data or a dedicated staging
database, never a Preview deployment wired to Production writes.

The website opts in an explicitly saved Dome match on Start Match. The server
requires the saved match and submitted deliveries to agree before replaying the
deliveries and preparing the atomic award. No global venue setting, date, free
text, or unqualified APK upload activates the indoor policy. Existing official
awards and raw category points do not depend on the flag. New official Dome
matches require an active flag and scoring contract version 1.

## Future APK contract

- Add a venue selector and persist the chosen `venueId` and indoor contract
  version with the match, including offline creation, resume, editing, and sync.
  Keep using `open-field` for legacy matches without a recorded venue.
- Send `venueId: "indoor-dome"` and `indoorScoringVersion: 1` together for
  supported Dome recordings. Do not attach this marker to an old recording by
  inferring its venue or from the current website venue. The marker declares
  format support; it does not activate server awards.
- Confirm genuine boundaries explicitly using `boundary: "four"` or
  `"six"` on the original delivery. Omit the field for running, untracked or
  uncertain boundaries. Actual batter runs and extras remain separate.
- Attach at most one explicitly confirmed drop to a recorded delivery as
  `fieldingEvents: [{ type: "dropped_catch", fielderId: "stable-player-id" }]`.
  Omit for an uncertain/difficult attempt. Use the event-time fielding side,
  Shared Player and helper roster. Do not create a delivery or change its runs.
- Preserve `wicket` independently. For a run-out send the actual fielder,
  dismissed and incoming batter IDs, runs completed, and resulting batter
  positions when explicitly chosen. The run-out fielder may also be the
  dropped-catch fielder. Maintain the existing extras and legal-ball fields.
- Undo, replay, correction and resync must keep annotations with their
  delivery and preserve roster boundaries, offline ID and sync version.
  Admin annotation edits use only the review working copy; raw uploads remain
  available for provenance.
- Implement a local indoor estimate from the reviewed policy and test it
  against the website on shared fixtures: milestone/strike-rate edges, extras,
  shared innings, complete overs and both caps, a drop plus run-out, and POM
  ties. Continue sending recommendations only, never authoritative XP.

## Before activation

The final duck rule stacks the -3 dismissal penalty with the -4 low-strike-rate
penalty from five balls faced. A scoreless not-out innings gets only the -4
strike-rate penalty from five balls faced. The approved boundary bonuses are
+1 batting XP for a genuine four and +2 for a genuine six. Count only an
explicitly confirmed boundary on the delivery. Bonuses accumulate outside
the +75 regular batting cap; the overall match XP cap still applies. The
current policy caps positive fielding rewards first, then subtracts every
confirmed drop without a fielding-only floor. There is no retroactive
evidence for past genuine boundaries or drops.

Use `20261203123000_bind_reviewed_match_finalisation.sql` followed by
`20261203130000_lock_scored_match_venue.sql` in isolated staging, before running
the updated website. The first preserves the legacy Open Field RPC signatures, revokes the first Dome
wrapper if present, and makes new Dome awards require trusted, server-only
RPCs. Configure the staging project's `SUPABASE_SERVICE_ROLE_KEY` server-side.
The website checks the flag and replays deliveries; PostgreSQL verifies the
displayed revision under row lock and writes through the existing award engine.

The second adds the database-owned `matches.scoring_venue_locked` flag. Either
innings' first saved delivery sets it; Undo cannot clear it. An already-live row
with recorded deliveries is protected on its next write. If all deliveries were
removed before this guard existed, the previous schema has no reliable evidence
that scoring had ever begun. Persist any venue or policy changes separately
before saving a delivery. No historical rows are backfilled.

An earlier pending import continues to hold same-day numbering. Keep an
earlier disabled Dome import for later, or explicitly reject it before
finalising a later Open Field game. Resync cannot reopen that rejected Dome
import. This policy does not renumber official matches.

Delivery metadata and XP breakdowns remain in existing JSONB. Keep previous match applications,
crown snapshots and the November batting adjustment untouched. After staging
and device parity, enable only for future opted-in matches, verify the first
official awards against the ledger, and then release the compatible APK.

## Isolated verification

The ordered allowlist is in
[`tools/test-dome-finalisation-db.mjs`](../tools/test-dome-finalisation-db.mjs).
Do not include the historical transfers, adjustment activation, or deferred
POM correction. Run `npm.cmd run test`, point `PGLITE_MODULE` to an extracted
PGlite `dist/index.js` entry (verified with 0.6.1), and run
`node tools/test-dome-finalisation-db.mjs`. Its fresh in-memory PostgreSQL
database uses dummy data, one session, and an auth shim; it cannot connect to
Production.

Before any activation, repeat in a disposable Supabase stack using its actual
auth roles and PostgREST and two independent sessions:

1. With the flag off, verify Dome finalisation is unavailable and cannot award
   via old RPCs. Reject a held earlier Dome import, resync it, then finalise the
   later Open Field game without changing any existing numbers.
2. With the flag on locally, start a finalisation or review save at a known
   revision. Race a higher sync or review revision in the other session in
   both lock orders. If the edit wins, the old award must fail. If finalisation
   wins, a later upload must remain correction pending with the official link.
3. Submit the same finalisation twice concurrently. Verify one award and one
   idempotent retry, one official match, and one ledger row per player.
   Repeat with distinct same-day Dome and Open Field imports to verify that
   the earlier pending rule and numbering hold.
4. Race a first-delivery save and a pre-delivery venue change in separate
   sessions. Once the delivery commits, direct updates and finalisation with a
   different venue or scoring version must fail, including after Undo.
