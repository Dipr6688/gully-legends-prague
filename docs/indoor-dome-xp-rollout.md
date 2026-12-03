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
text, or unqualified APK upload activates the indoor policy. Untagged matches at
The Dome keep the existing date-based XP policy. Once stored, official awards
and raw category points do not depend on the flag.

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

Apply the prepared `20261203120000_guard_indoor_apk_finalisation.sql` migration
to staging before enabling indoor APK finalisation. Its new Admin-only wrapper
checks the exact expected review/sync versions under the import row lock and
delegates to the unchanged official RPC. Verify a newer upload or review save
arriving during finalisation is rejected in staging.

No table or column changes are needed: the metadata and XP breakdown are
optional fields in existing JSONB. Keep previous match applications,
crown snapshots and the November batting adjustment untouched. After staging
and device parity, enable only for future opted-in matches, verify the first
official awards against the ledger, and then release the compatible APK.
