import { isDeepStrictEqual } from "node:util";
import { assemblePendingImportMatch, isAppSyncMatchPayload } from "./app-sync/assemble-pending-import";
import { getApkEventFielders } from "./app-sync/review-working-copy";
import { INDOOR_SCORING_VERSION, isIndoorScoringContract } from "./indoor-xp";
import { getDeliveryAnnotationError, hasDeliveryAnnotations } from "./delivery-annotations";
import type { MatchRecord } from "./types/match";

export function getWebsiteIndoorScoringError(match: MatchRecord, enabled: boolean): string | null {
  const quick = match.quickScoring;
  if (!quick) return null;
  const version = quick.indoorScoringVersion;
  const events = [
    ...(Array.isArray(quick.inningsAEvents) ? quick.inningsAEvents : []),
    ...(Array.isArray(quick.inningsBEvents) ? quick.inningsBEvents : [])
  ];
  if (version === undefined && !events.some((event) => event && hasDeliveryAnnotations(event))) return null;
  if (!isIndoorScoringContract(match.venueId, version)) return "Dome delivery metadata requires the Dome venue and scoring version.";
  if (!enabled) return "Dome XP is not active.";
  if (!Array.isArray(quick.inningsAEvents) || !Array.isArray(quick.inningsBEvents)) return "Invalid Dome delivery lists.";
  for (const event of events) {
    if (!event) return "Invalid Dome delivery.";
    const error = getDeliveryAnnotationError(event);
    if (error) return error;
  }
  const payload = buildIndoorReplayPayload(match);
  if (!isAppSyncMatchPayload(payload)) return "Invalid Dome delivery metadata or match setup.";
  for (const key of ["inningsAEvents", "inningsBEvents"] as const) {
    for (const event of payload[key]) {
      if (event.fieldingEvents?.length && event.fieldingEvents.some(({ fielderId }) =>
        !getApkEventFielders(payload, key, event).includes(fielderId)
      )) return `Event ${event.sequence} has an ineligible dropped-catch fielder.`;
    }
  }
  return null;
}

export function hasSameSavedIndoorDeliveries(saved: MatchRecord, submission: MatchRecord): boolean {
  return isDeepStrictEqual(saved.quickScoring?.inningsAEvents, submission.quickScoring?.inningsAEvents) &&
    isDeepStrictEqual(saved.quickScoring?.inningsBEvents, submission.quickScoring?.inningsBEvents);
}

function buildIndoorReplayPayload(match: MatchRecord) {
  const { quickScoring, sharedPlayerId } = match;
  if (!quickScoring || !isIndoorScoringContract(match.venueId, quickScoring.indoorScoringVersion)) {
    return null;
  }
  return {
    offlineMatchId: match.id,
    syncVersion: 1,
    isDemo: Boolean(match.isDemo || match.isDemoTestMatch),
    matchName: match.matchName,
    matchDate: match.matchDate,
    startedAt: `${match.matchDate}T12:00:00Z`,
    venueId: match.venueId,
    indoorScoringVersion: INDOOR_SCORING_VERSION,
    battingMode: match.battingMode ?? quickScoring.battingMode,
    battingFirstTeamId: match.battingFirstTeamId,
    scheduledOversPerInnings: match.scheduledOversPerInnings,
    teamAName: match.teams.teamA.teamName,
    teamBName: match.teams.teamB.teamName,
    teamAPlayerIds: match.teams.teamA.playerIds.filter((id) => id !== sharedPlayerId),
    teamBPlayerIds: match.teams.teamB.playerIds.filter((id) => id !== sharedPlayerId),
    fieldingHelperIds: match.fieldingHelperIds,
    sharedPlayerId,
    rosterTransitions: match.rosterTransitions,
    inningsAEvents: quickScoring.inningsAEvents,
    inningsBEvents: quickScoring.inningsBEvents
  };
}

// Use the same delivery replay and event-time validation for both official paths.
export function replayIndoorWebsiteFinalisation(match: MatchRecord) {
  const payload = buildIndoorReplayPayload(match);
  if (!isAppSyncMatchPayload(payload)) {
    return { ok: false as const, error: "Invalid Dome delivery metadata or match setup." };
  }
  const playerOfMatchId = match.finalisedPlayerRecords?.find((record) => record.playerOfMatch)?.playerId;
  const replay = assemblePendingImportMatch({
    payload,
    matchId: match.id,
    matchNumber: match.matchNumber,
    playerOfMatchId,
    indoorEnabled: true
  });
  if (!replay.ok) return { ok: false as const, error: replay.errors[0] ?? "Invalid Dome deliveries." };
  const { teams, innings, finalisedPlayerRecords, result } = replay.derivedMatch;
  return {
    ok: true as const,
    match: { ...match, teams, innings, finalisedPlayerRecords, result }
  };
}
