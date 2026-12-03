import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assemblePendingImportMatch, isAppSyncMatchPayload } from "../lib/app-sync/assemble-pending-import";
import {
  applyApkReviewAnnotationForm, deleteApkReviewEvent, insertApkReviewEventAfter, updateApkReviewEvent
} from "../lib/app-sync/review-working-copy";
import type { AppSyncMatchPayload } from "../lib/app-sync/types";
import { applyFinalisedMatchToCareerStats } from "../lib/career-store";
import { isIndoorXPEnabled } from "../lib/indoor-xp-config";
import {
  getWebsiteIndoorScoringError, hasSameSavedIndoorDeliveries, replayIndoorWebsiteFinalisation
} from "../lib/indoor-match-finalisation";
import { getIndoorOverQualityXP, getIndoorStrikeRateXP, getIndoorXPEvidence } from "../lib/indoor-xp";
import { getMonthlyBeastCategoryXp, getMonthlyBeastStandings } from "../lib/monthly-beasts";
import { applyPlayerOfMatchCorrectionToFinalisedMatch, getPlayerOfMatchRecommendation } from "../lib/player-of-match";
import {
  calculatePlayerMatchXP, calculatePrePomPerformanceScore, calculateSharedPlayerMatchXP, withAuthoritativeXPBreakdowns
} from "../lib/progression";
import { deriveQuickScoringInnings, undoLastQuickScoringEvent } from "../lib/quick-scoring";
import { SupabaseApkImportError, SupabaseApkImportRepository } from "../lib/supabase/apk-import-repository";
import { buildFinalisationPlan } from "../lib/supabase/match-finalisation-plan";
import type { SupabaseCareerStatsRow } from "../lib/supabase/read-repositories";
import type { BowlingOver, MatchRecord, PlayerMatchPerformance, QuickScoringEvent, TeamId } from "../lib/types/match";

const date = "2026-12-03";
const timestamp = `${date}T14:00:00Z`;
const performance = (overrides: Partial<PlayerMatchPerformance> = {}): PlayerMatchPerformance => ({
  playerId: "aninda", teamId: "teamA", played: true, playerOfMatch: false,
  didBat: true, runs: 0, wasOut: false, wickets: 0, hatTricks: 0, catches: 0, runOuts: 0, ...overrides
});

const over = (runsConceded: number, legalBalls?: number): BowlingOver => ({
  id: "over", battingTeamId: "teamB", bowlingTeamId: "teamA",
  bowlerId: "aninda", overNumber: 1, legalBalls, runsConceded, wicketsTaken: 0, dismissals: [], maiden: runsConceded === 0
});

const evidence = (balls = 0, boundaryXP = 0, drops = 0) => ({
  batting: { teamA: new Map([["aninda", { balls, boundaryXP }]]), teamB: new Map() },
  droppedCatches: new Map([["aninda", drops]])
});

function event(sequence: number, team: TeamId = "teamA", eventOverrides: Partial<QuickScoringEvent> = {}): QuickScoringEvent {
  return {
    id: `${team}-${sequence}`, sequence, battingTeamId: team, bowlingTeamId: team === "teamA" ? "teamB" : "teamA",
    strikerId: team === "teamA" ? "aninda" : "atripan", nonStrikerId: "",
    bowlerId: team === "teamA" ? "atripan" : "arunabha",
    batterRuns: 0, extraType: null, extras: 0, legalDelivery: true, wicket: null, timestamp, ...eventOverrides
  };
}
const dropped = (fielderId: string): NonNullable<QuickScoringEvent["fieldingEvents"]> =>
  [{ type: "dropped_catch", fielderId }];

function payload(overrides: Partial<AppSyncMatchPayload> = {}): AppSyncMatchPayload {
  return {
    offlineMatchId: "dome-test", syncVersion: 1, isDemo: false, startedAt: timestamp, matchDate: date,
    matchName: "Dome test", venueId: "indoor-dome", indoorScoringVersion: 1, scheduledOversPerInnings: 1,
    battingMode: "single_batter", battingFirstTeamId: "teamA", teamAPlayerIds: ["aninda", "arunabha"],
    teamBPlayerIds: ["atripan", "biplab"],
    inningsAEvents: Array.from({ length: 6 }, (_, index) => event(index + 1, "teamA", { batterRuns: index === 0 ? 6 : 0 })),
    inningsBEvents: Array.from({ length: 6 }, (_, index) => event(index + 1, "teamB")),
    ...overrides
  };
}

function firstInningsWithDuck(dismissedPlayerId: string, newBatterId: string): QuickScoringEvent[] {
  return [
    ...Array.from({ length: 4 }, (_, index) => event(index + 1, "teamA", { strikerId: dismissedPlayerId })),
    event(5, "teamA", {
      strikerId: dismissedPlayerId,
      wicket: { type: "bowled", dismissedPlayerId, fielderId: null, newBatterId, completedRuns: 0 }
    }),
    event(6, "teamA", { strikerId: newBatterId, batterRuns: 6 })
  ];
}

function assemble(input = payload(), indoorEnabled = true, playerOfMatchId: string | null = null) {
  const result = assemblePendingImportMatch({ payload: input, indoorEnabled, playerOfMatchId });
  assert.ok(result.ok, JSON.stringify(result.validationResult.errors));
  return result.derivedMatch;
}

function award(match: MatchRecord, id: string) {
  const record = match.finalisedPlayerRecords?.find((row) => row.playerId === id);
  assert.ok(record);
  return record.xpBreakdown;
}

test("Dome activation fails closed; explicit saved contract is required independently of date and venue label", () => {
  const previous = process.env.INDOOR_DOME_XP_ENABLED;
  try {
    delete process.env.INDOOR_DOME_XP_ENABLED;
    assert.equal(isIndoorXPEnabled(), false);
    process.env.INDOOR_DOME_XP_ENABLED = "1";
    assert.equal(isIndoorXPEnabled(), false);
    process.env.INDOOR_DOME_XP_ENABLED = "true";
    assert.equal(isIndoorXPEnabled(), true);
  } finally {
    if (previous === undefined) delete process.env.INDOOR_DOME_XP_ENABLED;
    else process.env.INDOOR_DOME_XP_ENABLED = previous;
  }
  const legacy = assemble(payload({ venueId: undefined, venue: "The Dome", indoorScoringVersion: undefined }));
  const untagged = assemble(payload({ indoorScoringVersion: undefined }));
  const disabled = assemble(payload(), false);
  const indoor = assemble();
  assert.equal(legacy.venueId, "open-field");
  assert.equal(untagged.venueId, "indoor-dome");
  assert.deepEqual(award(legacy, "aninda"), award(untagged, "aninda"));
  assert.deepEqual(award(legacy, "aninda"), award(disabled, "aninda"));
  assert.equal(award(indoor, "aninda").xpPolicy, "indoor-dome");
  assert.equal(award(disabled, "aninda").xpPolicy, undefined);
  assert.equal(getIndoorXPEvidence({ ...indoor, venueId: "open-field" }, true), undefined);
  assert.match(getWebsiteIndoorScoringError(indoor, false)!, /not active/);
});

test("Open Field v2 keeps its actual milestone, run cap, duck, bowling, fielding and POM behavior", () => {
  const context = { matchDate: date, overs: [over(0, 6), over(10, 6)], teamWon: true };
  const stats = performance({ runs: 200, wickets: 3, hatTricks: 1, catches: 10, playerOfMatch: true });
  const breakdown = calculatePlayerMatchXP(stats, context);
  assert.deepEqual([
    breakdown.battingRunsXP, breakdown.battingMilestoneXP, breakdown.rawBattingPoints,
    breakdown.overQualityXP, breakdown.hatTrickXP, breakdown.fieldingXP, breakdown.awardedXP
  ], [50, 40, 105, 10, 25, 40, 160]);
  assert.equal(calculatePlayerMatchXP(performance({ wasOut: true }), context).duckPenaltyXP, -8);
  assert.equal(calculatePrePomPerformanceScore(stats, context), 255);
});

test("Dome batting earns cumulative milestones per innings, keeps bonuses beyond the career run cap and no new milestone above 100", () => {
  for (const [runs, expected] of [[5, 5], [10, 10], [15, 15], [20, 20], [25, 30], [50, 65], [75, 105], [100, 150], [107, 157]]) {
    assert.equal(calculatePlayerMatchXP(performance({ runs }), { indoorEvidence: evidence() }).rawBattingPoints, expected);
  }
  const example = calculatePlayerMatchXP(performance({ runs: 90 }), { indoorEvidence: evidence(60, 4) });
  assert.equal(example.rawBattingPoints, 129);
  assert.equal(example.battingRunsXP, 75);
  assert.equal(example.rawTotalXP - example.participationXP, 114);
  const shared = calculateSharedPlayerMatchXP(
    [performance({ runs: 40, playerOfMatch: true }), performance({ teamId: "teamB", runs: 40 })],
    { teamWon: true, indoorEvidence: { ...evidence(40), batting: {
      teamA: evidence(40).batting.teamA, teamB: evidence(20, 2).batting.teamA
    } } }
  );
  assert.deepEqual([shared.battingRunsXP, shared.battingMilestoneXP, shared.battingStrikeRateXP, shared.battingBoundaryXP], [75, 10, 5, 2]);
  assert.deepEqual([shared.rawBattingPoints, shared.winBonusXP, shared.participationXP, shared.playerOfMatchXP], [97, 0, 20, 15]);
});

test("Dome strike-rate thresholds are exact and require five balls", () => {
  for (const [rate100, expected] of [[4999, -4], [5000, -2], [6999, -2], [7000, 0], [11999, 0], [12000, 3], [14999, 3], [15000, 5]]) {
    assert.equal(getIndoorStrikeRateXP(rate100, 10000), expected);
  }
  assert.equal(getIndoorStrikeRateXP(8, 4), 0);
  assert.equal(getIndoorStrikeRateXP(8, 5), 5);
});

test("Dome dismissed ducks stack with low strike rate from five balls; not-out zeros get only strike rate", () => {
  for (const [wasOut, ballsFaced] of [[true, [1, 3, 4, 5, 6, 10]], [false, [3, 4, 5, 6, 10]]] as const) {
    for (const balls of ballsFaced) {
      const context = { indoorEvidence: evidence(balls) };
      const player = performance({ wasOut });
      const duckPenalty = wasOut ? -3 : 0;
      const strikeRatePenalty = balls < 5 ? 0 : -4;
      const battingXP = duckPenalty + strikeRatePenalty;
      const xp = calculatePlayerMatchXP(player, context);
      assert.deepEqual(
        [xp.duckPenaltyXP, xp.battingStrikeRateXP, xp.rawBattingPoints, xp.awardedXP],
        [duckPenalty, strikeRatePenalty, battingXP, 20 + battingXP],
        `0 ${wasOut ? "dismissed" : "not out"} from ${balls} balls`
      );
    }
  }
  const dnb = calculatePlayerMatchXP(performance({ didBat: false }), { indoorEvidence: evidence(6) });
  assert.deepEqual([dnb.duckPenaltyXP, dnb.battingStrikeRateXP, dnb.rawBattingPoints, dnb.awardedXP], [0, 0, 0, 20]);
});

test("five-ball dismissed duck flows into raw POM, Monthly Beast and career XP; Open Field and legacy imports still get -8", () => {
  const input = payload({ inningsAEvents: firstInningsWithDuck("aninda", "arunabha") });
  const match = assemble(input);
  const duck = match.finalisedPlayerRecords!.find(({ playerId }) => playerId === "aninda")!;
  const indoorEvidence = getIndoorXPEvidence(match, true);
  assert.equal(indoorEvidence?.batting.teamA.get(duck.playerId)?.balls, 5);
  assert.equal(calculatePrePomPerformanceScore(duck, { result: match.result, indoorEvidence }), 18);
  assert.equal(getMonthlyBeastCategoryXp({ match, performance: duck, category: "batting" }), -7);
  const applied = applyFinalisedMatchToCareerStats(match);
  assert.equal(applied.appliedProgressions[`${match.id}:aninda`].xpBreakdown.rawBattingPoints, -7);
  assert.equal(applied.playerCareers.aninda.totalXP, 18);

  for (const openFieldVenue of ["open-field", undefined]) {
    const outdoor = assemble({ ...input, indoorScoringVersion: undefined, venueId: openFieldVenue });
    const xp = award(outdoor, "aninda");
    assert.equal(outdoor.venueId, "open-field");
    assert.deepEqual([xp.duckPenaltyXP, xp.battingStrikeRateXP, xp.rawBattingPoints, xp.awardedXP], [-8, undefined, -8, 17]);
  }
});

test("every Dome over bracket, incomplete-over exclusion and separate quality career caps", () => {
  const expected = [5, 3, 3, 3, 1, 1, 1, 0, 0, 0, -1, -1, -1, -2, -2, -2, -4, -4, -4, -6, -6, -6, -8, -8, -8, -11, -11, -11, -11, -11, -15, -15];
  assert.deepEqual(expected.map((_, runs) => getIndoorOverQualityXP(runs)), expected);
  const overs = [...Array(8).fill(over(0, 6)), ...Array(3).fill(over(30, 6)), over(0, 5), over(30)];
  const bowling = calculatePlayerMatchXP(performance({ wickets: 4, hatTricks: 1 }), { overs, indoorEvidence: evidence() });
  assert.deepEqual([
    bowling.wicketXP, bowling.hatTrickXP, bowling.maidenXP, bowling.rawPositiveOverQualityPoints,
    bowling.rawNegativeOverQualityPoints, bowling.overQualityXP, bowling.rawBowlingPoints
  ], [40, 15, 0, 40, -45, 10, 50]);
  assert.equal(calculatePlayerMatchXP(performance({ wickets: 4 }), { overs: Array(4).fill(over(0, 6)), indoorEvidence: evidence() }).rawBowlingPoints, 60);
});

test("fielding caps positive rewards first, never caps the drop penalty, and the career total clamps last", () => {
  for (const [stats, drops, raw] of [
    [{ catches: 1 }, 1, 3], [{ runOuts: 1 }, 1, 5], [{ stumpings: 1 }, 0, 8], [{}, 3, -9]
  ] as const) {
    assert.equal(calculatePlayerMatchXP(performance(stats), { indoorEvidence: evidence(0, 0, drops) }).rawFieldingPoints, raw);
  }
  const fielding = calculatePlayerMatchXP(performance({ catches: 8 }), { indoorEvidence: evidence(0, 0, 4) });
  assert.equal(fielding.rawFieldingPoints, 36);
  assert.equal(fielding.fieldingXP, 28);
  const atFloor = calculatePlayerMatchXP(performance({ wasOut: true }), { indoorEvidence: evidence(10, 0, 10) });
  assert.deepEqual([atFloor.rawBattingPoints, atFloor.rawTotalXP, atFloor.awardedXP], [-7, -17, -15]);
  assert.equal(calculatePlayerMatchXP(performance({ runs: 100, wickets: 10 }), { indoorEvidence: evidence(30) }).awardedXP, 160);
});

test("only explicit boundaries earn bonuses; wides and no-balls use canonical balls faced", () => {
  const events = [
    event(1, "teamA", { batterRuns: 4, fieldingEvents: dropped("biplab") }),
    event(2, "teamA", { batterRuns: 4, boundary: "four", fieldingEvents: dropped("biplab") }),
    event(3, "teamA", { batterRuns: 6, boundary: "six", fieldingEvents: dropped("biplab") }),
    event(4, "teamA", { batterRuns: 4, boundary: "four", extraType: "no_ball", extras: 1, legalDelivery: false }),
    event(5, "teamA", { extraType: "wide", extras: 1, legalDelivery: false, fieldingEvents: dropped("biplab") }),
    event(6), event(7), event(8)
  ];
  const match = assemble(payload({ inningsAEvents: events }));
  const batting = award(match, "aninda");
  assert.deepEqual([match.innings.first.runs, match.innings.first.extras, match.innings.first.completedOvers], [20, 2, 1]);
  assert.deepEqual([batting.battingRunsXP, batting.battingBoundaryXP, batting.battingStrikeRateXP], [18, 4, 5]);
  assert.equal(getIndoorXPEvidence(match, true)?.batting.teamA.get("aninda")?.balls, 7);
  assert.equal(award(match, "biplab").droppedCatchXP, -12);
});

test("one genuine Dome four earns five batting points and one genuine six earns eight", () => {
  for (const [batterRuns, boundary, bonus] of [[4, "four", 1], [6, "six", 2]] as const) {
    for (const confirmed of [false, true]) {
      const input = payload({ inningsBEvents: [event(1, "teamB", {
        batterRuns, boundary: confirmed ? boundary : undefined
      })] });
      input.inningsAEvents[0].batterRuns = 1;
      const xp = award(assemble(input), "atripan");
      assert.equal(xp.battingRunsXP, batterRuns);
      assert.equal(xp.battingBoundaryXP, confirmed ? bonus : 0);
      assert.equal(xp.battingStrikeRateXP, 0);
      assert.equal(xp.rawBattingPoints, batterRuns + (confirmed ? bonus : 0));
    }
  }
});

test("extras alone give no boundary XP, and unsupported boundary evidence is rejected", () => {
  const extraOnly = payload({ inningsBEvents: [
    event(1, "teamB", { extraType: "wide", extras: 4, legalDelivery: false }),
    event(2, "teamB", { extraType: "no_ball", extras: 6, legalDelivery: false })
  ] });
  const xp = award(assemble(extraOnly), "atripan");
  assert.deepEqual([xp.battingRunsXP, xp.battingBoundaryXP, xp.rawBattingPoints], [0, 0, 0]);

  for (const invalid of [
    { ...extraOnly.inningsBEvents[0], boundary: "four" },
    { ...extraOnly.inningsBEvents[1], boundary: "six" },
    { ...event(1, "teamB", { batterRuns: 4 }), boundary: "unknown" }
  ]) {
    assert.equal(isAppSyncMatchPayload({ ...extraOnly, inningsBEvents: [invalid] }), false);
  }
});

test("duplicate Dome deliveries are rejected and repeating a confirmation does not add another bonus", () => {
  const input = payload();
  const form = new FormData();
  form.set("boundary", "six");
  for (let attempt = 0; attempt < 2; attempt++) {
    const delivery = input.inningsAEvents[0];
    input.inningsAEvents = updateApkReviewEvent(
      input, "inningsAEvents", delivery.id, applyApkReviewAnnotationForm(input, "inningsAEvents", delivery, form)
    ).inningsAEvents;
    assert.equal(input.inningsAEvents.length, 6);
    assert.equal(award(assemble(input), "aninda").battingBoundaryXP, 2);
  }
  const delivery = input.inningsAEvents[0];
  for (const repeated of [{ ...delivery, sequence: 7 }, { ...delivery, id: "another-id" }]) {
    const duplicate = { ...input, inningsAEvents: [...input.inningsAEvents, repeated] };
    const imported = assemblePendingImportMatch({ payload: duplicate, indoorEnabled: true });
    assert.equal(imported.ok, false);
    if (imported.ok) throw new Error("Duplicate delivery must not enter official scoring");
    assert.match(imported.errors.join(" "), /Invalid Dome delivery/);
    const match = assemble(input);
    match.quickScoring!.inningsAEvents = duplicate.inningsAEvents;
    assert.equal(replayIndoorWebsiteFinalisation(match).ok, false);
  }
});

test("confirmed boundaries stack with milestones and SR outside the run cap, feeding raw POM and Batting Beast points", () => {
  const input = payload({
    scheduledOversPerInnings: 4,
    teamAPlayerIds: ["aninda", "arunabha", "gaurav"],
    teamBPlayerIds: ["atripan", "biplab", "rohit"],
    inningsAEvents: Array.from({ length: 24 }, (_, index) => event(index + 1, "teamA", {
      bowlerId: index % 12 < 6 ? "atripan" : "biplab",
      batterRuns: index < 13 ? 6 : 0,
      boundary: index < 13 ? "six" : undefined
    })),
    inningsBEvents: Array.from({ length: 24 }, (_, index) => event(index + 1, "teamB", {
      bowlerId: index % 12 < 6 ? "arunabha" : "gaurav"
    }))
  });
  const confirmed = assemblePendingImportMatch({ payload: input, indoorEnabled: true });
  assert.ok(confirmed.ok);
  const xp = award(confirmed.derivedMatch, "aninda");
  assert.deepEqual([
    xp.battingRunsXP, xp.battingMilestoneXP, xp.battingBoundaryXP, xp.battingStrikeRateXP,
    xp.rawBattingPoints, xp.rawTotalXP, xp.awardedXP
  ], [75, 30, 26, 5, 139, 161, 160]);
  assert.equal(confirmed.pomRecommendation.recommendedPlayerId, "aninda");
  assert.equal(confirmed.pomRecommendation.leaders[0]?.prePomXP, 164);
  const [leader] = getMonthlyBeastStandings({ monthKey: "2026-12", matches: [confirmed.derivedMatch], category: "batting" });
  assert.deepEqual([leader.playerId, leader.categoryXp], ["aninda", 139]);

  const unconfirmed = { ...input, inningsAEvents: input.inningsAEvents.map((e) => ({ ...e, boundary: undefined })) };
  assert.equal(award(assemble(unconfirmed), "aninda").rawBattingPoints, 113);
  const openField = award(assemble({ ...unconfirmed, venueId: "open-field", indoorScoringVersion: undefined }), "aninda");
  assert.deepEqual([openField.battingBoundaryXP, openField.rawBattingPoints, openField.awardedXP], [undefined, 49, 74]);
});

test("Shared Player gets genuine boundary points in both innings but only one match award", () => {
  const input = payload({
    sharedPlayerId: "rohit",
    inningsAEvents: Array.from({ length: 6 }, (_, index) => event(index + 1, "teamA", {
      strikerId: "rohit",
      batterRuns: index === 0 ? 6 : 0,
      boundary: index === 0 ? "six" : undefined
    })),
    inningsBEvents: Array.from({ length: 6 }, (_, index) => event(index + 1, "teamB", {
      strikerId: "rohit",
      batterRuns: index === 0 || index === 5 ? 4 : 0,
      boundary: index === 0 || index === 5 ? "four" : undefined
    }))
  });
  const match = assemble(input);
  const tracked = getIndoorXPEvidence(match, true);
  assert.deepEqual(tracked?.batting.teamA.get("rohit"), { balls: 6, boundaryXP: 2 });
  assert.deepEqual(tracked?.batting.teamB.get("rohit"), { balls: 6, boundaryXP: 2 });
  const xp = award(match, "rohit");
  assert.deepEqual([xp.battingBoundaryXP, xp.rawBattingPoints, xp.participationXP, xp.winBonusXP, xp.awardedXP], [4, 21, 20, 0, 41]);
  const career = applyFinalisedMatchToCareerStats(match);
  assert.equal(career.playerCareers.rohit.matches, 1);
  assert.equal(career.playerCareers.rohit.totalXP, 41);
});

test("drop plus dot, one or two runs preserves the delivery result exactly", () => {
  for (const batterRuns of [0, 1, 2]) {
    const base = payload();
    base.inningsAEvents[2] = event(3, "teamA", { batterRuns });
    const ordinary = assemble(base);
    const annotation = assemble({ ...base, inningsAEvents: base.inningsAEvents.map((e, i) =>
      i === 2 ? { ...e, fieldingEvents: dropped("atripan") } : e
    ) });
    assert.deepEqual(annotation.innings, ordinary.innings);
    assert.deepEqual(annotation.result, ordinary.result);
    assert.equal(award(annotation, "atripan").rawFieldingPoints, -3);
  }
});

test("striker and non-striker run-outs rotate correctly with an independent drop on the same delivery", () => {
  for (const dismissedPlayerId of ["aninda", "arunabha"]) {
    const e = event(1, "teamA", {
      nonStrikerId: "arunabha", batterRuns: 1, fieldingEvents: dropped("biplab"),
      wicket: { type: "run_out", dismissedPlayerId, fielderId: "atripan", newBatterId: "chaitanya-2", completedRuns: 1 }
    });
    const options = {
      battingTeamId: "teamA" as const, bowlingTeamId: "teamB" as const,
      battingPlayerIds: ["aninda", "arunabha", "chaitanya-2"], bowlingPlayerIds: ["atripan", "biplab"],
      events: [e], battingMode: "two_batter" as const
    };
    const innings = deriveQuickScoringInnings(options);
    assert.deepEqual(innings.missingInformation, []);
    assert.deepEqual([innings.runs, innings.legalBalls, innings.wicketsLost], [1, 1, 1]);
    assert.deepEqual([innings.currentStrikerId, innings.currentNonStrikerId],
      dismissedPlayerId === "aninda" ? ["arunabha", "chaitanya-2"] : ["chaitanya-2", "aninda"]);
    assert.equal(innings.bowlingOvers[0].dismissals[0].creditedBowlerId, null);
    assert.equal(innings.bowlingOvers[0].dismissals[0].fielderId, "atripan");
    const explicit = { ...e, wicket: { ...e.wicket!, nextStrikerId: innings.currentNonStrikerId, nextNonStrikerId: innings.currentStrikerId } };
    assert.equal(deriveQuickScoringInnings({ ...options, events: [explicit] }).currentStrikerId, innings.currentNonStrikerId);
  }
});

test("the re-derived match credits a drop and run-out to the same or different fielders", () => {
  for (const dropFielder of ["biplab", "atripan"]) {
    const input = payload();
    input.inningsAEvents[5] = event(6, "teamA", {
      batterRuns: 1, fieldingEvents: dropped(dropFielder),
      wicket: { type: "run_out", dismissedPlayerId: "aninda", fielderId: "atripan", newBatterId: "arunabha", completedRuns: 1 }
    });
    const match = assemble(input);
    assert.equal(match.innings.first.runs, 7);
    assert.equal(match.innings.first.wicketsLost, 1);
    assert.equal(award(match, "atripan").wicketXP, 0);
    assert.equal(award(match, "atripan").rawFieldingPoints, dropFielder === "atripan" ? 5 : 8);
    assert.equal(award(match, "biplab").rawFieldingPoints, dropFielder === "biplab" ? -3 : 0);
  }
});

test("late arrivals, Shared and Fielding Helper use the event-time roster, not the final roster", () => {
  const late = payload({
    teamAPlayerIds: ["aninda", "arunabha", "chaitanya-2"], teamBPlayerIds: ["atripan", "biplab", "gaurav"],
    sharedPlayerId: "rohit", fieldingHelperIds: ["arunabha"],
    rosterTransitions: [
      { inningsIndex: 0, eventIndex: 0, teamAPlayerIds: ["aninda", "arunabha"], teamBPlayerIds: ["atripan", "biplab"],
        sharedPlayerId: "rohit", fieldingHelperIds: [], appliedAt: null },
      { inningsIndex: 0, eventIndex: 1, teamAPlayerIds: ["aninda", "arunabha", "chaitanya-2"], teamBPlayerIds: ["atripan", "biplab", "gaurav"],
        sharedPlayerId: "rohit", fieldingHelperIds: ["arunabha"], appliedAt: null }
    ]
  });
  late.inningsAEvents[0].fieldingEvents = dropped("rohit");
  late.inningsAEvents[1].fieldingEvents = dropped("gaurav");
  late.inningsAEvents[2].fieldingEvents = dropped("arunabha");
  const match = assemble(late);
  for (const id of ["rohit", "gaurav", "arunabha"]) assert.equal(award(match, id).droppedCatchXP, -3);
  for (const ineligible of ["gaurav", "arunabha", "aninda"]) {
    const invalid = structuredClone(late);
    invalid.inningsAEvents[0].fieldingEvents = dropped(ineligible);
    assert.equal(assemblePendingImportMatch({ payload: invalid, indoorEnabled: true }).ok, false);
  }
  const helperBowler = structuredClone(late);
  helperBowler.inningsAEvents.forEach((delivery) => { delivery.bowlerId = "arunabha"; });
  assert.equal(assemblePendingImportMatch({ payload: helperBowler, indoorEnabled: true }).ok, false);
});

test("malformed annotations and contract mismatches cannot enter scoring", () => {
  for (const input of [
    { fieldingEvents: [{ type: "missed", fielderId: "atripan" }] },
    { fieldingEvents: [{ type: "dropped_catch", fielderId: "" }] },
    { fieldingEvents: null },
    { fieldingEvents: [...dropped("atripan"), ...dropped("biplab")] },
    { boundary: "four", batterRuns: 6 }
  ]) {
    const malformed = payload();
    Object.assign(malformed.inningsAEvents[0], input);
    assert.equal(isAppSyncMatchPayload(malformed), false);
  }
  const input = payload();
  input.inningsAEvents[0].fieldingEvents = dropped("atripan");
  assert.equal(isAppSyncMatchPayload({ ...input, venueId: "open-field" }), false);
  assert.equal(assemblePendingImportMatch({ payload: { ...input, indoorScoringVersion: undefined } }).ok, false);
});

test("working-copy annotations do not alter the raw event, score, wicket, or incoming batter; Undo removes annotations", () => {
  const raw = payload();
  const delivery = event(6, "teamA", {
    batterRuns: 1,
    wicket: { type: "run_out", dismissedPlayerId: "aninda", fielderId: "atripan", newBatterId: "arunabha", completedRuns: 1 }
  });
  raw.inningsAEvents[5] = delivery;
  const baseline = structuredClone(raw);
  const form = new FormData();
  form.set("droppedCatchFielderId", "biplab");
  const corrected = applyApkReviewAnnotationForm(raw, "inningsAEvents", delivery, form);
  const copy = updateApkReviewEvent(raw, "inningsAEvents", delivery.id, corrected);
  assert.deepEqual(raw, baseline);
  assert.deepEqual(assemble(copy).innings, assemble(raw).innings);
  assert.equal(award(assemble(copy), "biplab").rawFieldingPoints, -3);
  const deleted = deleteApkReviewEvent(copy, "inningsAEvents", corrected.id);
  assert.ok(deleted.inningsAEvents.every((item) => !item.fieldingEvents));
  const inserted = insertApkReviewEventAfter(copy, "inningsAEvents", corrected.id);
  assert.equal(inserted.inningsAEvents.filter((item) => item.fieldingEvents).length, 1);
  const md = assemble(copy).quickScoring!;
  assert.equal(undoLastQuickScoringEvent(md, "teamA").inningsAEvents.some((item) => item.fieldingEvents), false);
  form.set("droppedCatchFielderId", "aninda");
  assert.throws(() => applyApkReviewAnnotationForm(raw, "inningsAEvents", delivery, form), /not eligible/);
});

test("POM uses raw performance, rewards all-round play, and ignores selected POM XP and ties", () => {
  const bowl = performance({ playerId: "biplab", teamId: "teamB", didBat: false, wickets: 2, playerOfMatch: true });
  const recommend = (batting: PlayerMatchPerformance, extra = evidence(), allBowlingOvers: BowlingOver[] = []) =>
    getPlayerOfMatchRecommendation({
      performances: [batting, bowl], allBowlingOvers, result: { type: "tie" }, sharedPlayerId: null,
      matchDate: date, indoorEvidence: extra
    });
  assert.equal(recommend(performance({ runs: 20 })).isTie, true);
  assert.equal(recommend(performance({ runs: 25 }), evidence(12, 4)).leaders[0].prePomXP, 59);
  assert.equal(recommend(performance({ runs: 12, wickets: 1, catches: 1, runOuts: 1 }), evidence(0, 0, 1)).leaders[0].prePomXP, 53);
  assert.equal(recommend(performance({ runs: 25 }), evidence(), [over(30, 6)]).recommendedPlayerId, "biplab");
  assert.equal(calculatePrePomPerformanceScore(performance({ runs: 107 }), { indoorEvidence: evidence() }), 177);
});

test("official replay and stored XP agree, careers apply once, and POM correction preserves raw indoor points", () => {
  const match = assemble(payload(), true, "aninda");
  const replay = replayIndoorWebsiteFinalisation(match);
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  const finalised = withAuthoritativeXPBreakdowns(replay.match, true);
  assert.deepEqual(award(finalised, "aninda"), award(match, "aninda"));
  const first = applyFinalisedMatchToCareerStats(finalised);
  assert.deepEqual(applyFinalisedMatchToCareerStats(finalised, first), first);
  assert.equal(Object.keys(first.appliedProgressions).length, 4);
  const correction = applyPlayerOfMatchCorrectionToFinalisedMatch({
    match: finalised, currentState: first, nextPlayerOfMatchId: "biplab"
  });
  assert.equal(award(correction.match, "aninda").playerOfMatchXP, 0);
  assert.equal(award(correction.match, "biplab").playerOfMatchXP, 15);
  assert.equal(award(correction.match, "aninda").rawBattingPoints, award(match, "aninda").rawBattingPoints);
  assert.equal(award(correction.match, "aninda").xpPolicy, "indoor-dome");
  assert.deepEqual(applyFinalisedMatchToCareerStats({ ...finalised, isDemo: true }).appliedProgressions, {});
});

test("the atomic plan applies a Shared Player duck in its own innings, persists one award, and retries use the stored award", () => {
  const date = timestamp;
  const match = assemble(payload({
    sharedPlayerId: "rohit",
    inningsAEvents: firstInningsWithDuck("rohit", "aninda"),
    inningsBEvents: Array.from({ length: 6 }, (_, index) => event(index + 1, "teamB", {
      strikerId: "rohit", batterRuns: index === 0 ? 6 : index === 5 ? 2 : 0
    }))
  }), true, "rohit");
  const careerRows: SupabaseCareerStatsRow[] = match.finalisedPlayerRecords!.map(({ playerId }) => ({
    player_id: playerId, matches: 0, innings_batted: 0, runs: 0, fifties: 0, centuries: 0,
    dismissed_ducks: 0, wickets: 0, catches: 0, run_outs: 0, stumpings: 0, hat_tricks: 0,
    three_wicket_hauls: 0, matches_bowled: 0, completed_overs: 0, total_runs_conceded: 0,
    total_xp: 0, level: 0, stats_payload: {}, updated_at: date
  }));
  const first = buildFinalisationPlan({ finalMatch: match, careerRows, existingApplications: [], indoorEnabled: true });
  assert.equal(first.applications.length, 5);
  const sharedXP = award(first.finalMatch, "rohit");
  assert.deepEqual(
    [sharedXP.duckPenaltyXP, sharedXP.battingStrikeRateXP, sharedXP.rawBattingPoints,
      sharedXP.participationXP, sharedXP.winBonusXP, sharedXP.playerOfMatchXP, sharedXP.awardedXP],
    [-3, -1, 4, 20, 0, 15, 39]
  );
  assert.equal(first.applications.filter(({ playerId }) => playerId === "rohit").length, 1);
  for (const teamId of ["teamA", "teamB"] as const) {
    const shared = first.finalMatch.teams[teamId].playerPerformances.find((record) => record.playerId === "rohit");
    assert.ok(shared && "xpBreakdown" in shared);
    assert.deepEqual(shared.xpBreakdown, award(first.finalMatch, "rohit"));
  }
  for (const application of first.applications) {
    assert.deepEqual(application.progression.xpBreakdown, award(first.finalMatch, application.playerId));
    assert.equal(application.nextCareer.matches, 1);
    assert.equal(application.nextCareer.totalXP, application.progression.xpBreakdown.awardedXP);
  }
  const replayRows = careerRows.map((row) => ({
    ...row, matches: 1, total_xp: award(first.finalMatch, row.player_id).awardedXP
  }));
  const retry = buildFinalisationPlan({
    finalMatch: first.finalMatch, careerRows: replayRows, indoorEnabled: false, preserveAppliedIndoor: true,
    existingApplications: first.applications.map(({ playerId, progression }) => ({
      match_id: match.id, player_id: playerId, idempotency_key: progression.idempotencyKey,
      xp_breakdown: progression.xpBreakdown, applied_at: progression.progressionAppliedAt, finalisation_version: 1
    }))
  });
  assert.deepEqual(retry.finalMatch, first.finalMatch);
  assert.deepEqual(retry.applications.map(({ nextCareer }) => nextCareer.matches), [1, 1, 1, 1, 1]);
});

test("website finalisation requires the saved delivery metadata and rejects ineligible annotations", () => {
  const saved = assemble();
  const changed = structuredClone(saved);
  changed.quickScoring!.inningsAEvents[0].fieldingEvents = dropped("aninda");
  assert.equal(hasSameSavedIndoorDeliveries(saved, structuredClone(saved)), true);
  assert.equal(hasSameSavedIndoorDeliveries(saved, changed), false);
  assert.match(getWebsiteIndoorScoringError(changed, true)!, /ineligible dropped-catch fielder/);
  assert.equal(replayIndoorWebsiteFinalisation(changed).ok, false);
});

test("APK awards pass both displayed revisions; Dome uses the trusted client (mocked RPC)", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return Promise.resolve(name === "finalize_trusted_indoor_apk_import"
        ? { data: null, error: { message: "stale_apk_review" } }
        : { data: { ok: true, match_id: "match-1" }, error: null });
    }
  } as unknown as ConstructorParameters<typeof SupabaseApkImportRepository>[0];
  const repository = new SupabaseApkImportRepository(client);
  const finalisationPlan: ReturnType<typeof buildFinalisationPlan> = {
    matchId: "match-1", finalMatch: assemble(), appliedAt: timestamp, finalisationVersion: 1,
    applications: [], expectedMatchUpdatedAt: null
  };
  const revision = { syncVersion: 3, reviewVersion: 7 };
  await repository.finalizeImportAtomically({ importId: "import-1", finalisationPlan, revision });
  await assert.rejects(repository.finalizeImportAtomically({
    importId: "import-1", finalisationPlan, revision, indoor: { client, adminUserId: "admin-1", allowNewAwards: true }
  }), (error) => error instanceof SupabaseApkImportError && error.code === "conflict");
  assert.deepEqual(calls.map(({ name }) => name), ["finalize_reviewed_apk_import", "finalize_trusted_indoor_apk_import"]);
  assert.equal(calls[0].args.expected_sync_version, 3);
  assert.equal(calls[0].args.expected_review_version, 7);
  assert.equal(calls[1].args.expected_sync_version, 3);
  assert.equal(calls[1].args.expected_review_version, 7);
  const migration = readFileSync("supabase/migrations/20261203123000_bind_reviewed_match_finalisation.sql", "utf8");
  assert.match(migration, /if public\.is_admin\(\) is distinct from true/);
  assert.match(migration, /for update;[\s\S]*import_row\.review_version is distinct from expected_review_version/);
  assert.match(migration, /from public, anon, authenticated, service_role/);
  assert.match(migration, /return dome_finalisation_private\.finalize_apk_import_atomic/);
  assert.doesNotMatch(migration, /\b(update|insert into|delete from) public\./i);
});

test("Monthly Beasts sum stored mixed-venue raw points and ignore live matches", () => {
  const indoor = assemble();
  const outdoor = assemble(payload({ offlineMatchId: "outdoor", venueId: "open-field", indoorScoringVersion: undefined }));
  const matches = [indoor, outdoor, { ...indoor, status: "in_progress" as const }];
  const [winner] = getMonthlyBeastStandings({ monthKey: "2026-12", matches, category: "batting" });
  assert.equal(winner.playerId, "aninda");
  assert.equal(winner.categoryXp, (award(indoor, "aninda").rawBattingPoints ?? 0) + (award(outdoor, "aninda").rawBattingPoints ?? 0));
});

test("Formula Room uses canonical policy values with a view-only venue control", () => {
  const src = readFileSync("components/stats/FormulaRoom.tsx", "utf8");
  assert.match(src, /const rules = INDOOR_XP_RULES/);
  assert.match(src, /rules\.overQuality\.map/);
  assert.match(src, /rules\.strikeRates\.map/);
  assert.match(src, /formatSignedXP\(rules\.duck \+ scorelessStrikeRateXP\)/);
  assert.match(src, /Genuine four<\/dt><dd[^>]*>\+\{rules\.boundaries\.four\} extra batting XP/);
  assert.match(src, /Genuine six<\/dt><dd[^>]*>\+\{rules\.boundaries\.six\} extra batting XP/);
  assert.doesNotMatch(src, /Genuine four.*provisional/i);
  assert.doesNotMatch(src, /no strike-rate penalty|pending approval/);
  assert.match(src, /onClick=\{\(\) => setVenue\(id\)\}/);
  assert.match(src, /Not active\. The Dome rules are shown for preview only/);
  assert.doesNotMatch(src, /current-venue|\/api\/admin|\.from\(/);
});
