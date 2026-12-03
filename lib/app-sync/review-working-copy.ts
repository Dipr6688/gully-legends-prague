import {
  assemblePendingImportMatch,
  type AppSyncAssemblyResult
} from "./assemble-pending-import";
import type { ApkMatchImport, AppSyncMatchPayload } from "./types";
import {
  inningsIndexForTeam,
  normalizeReviewRosterBoundaries,
  resolveRosterTransitions
} from "./roster-transitions";
import { activePlayers } from "../data/players";
import { getEligibleFieldingPlayerIds } from "../match-records";
import { getDeliveryAnnotationError } from "../delivery-annotations";
import { isIndoorScoringContract } from "../indoor-xp";
import type {
  QuickScoringDismissalType,
  QuickScoringEvent
} from "../types/match";

export type ApkReviewEventRow = {
  inningsKey: "inningsAEvents" | "inningsBEvents";
  event: QuickScoringEvent;
  eventIndex: number;
  overNumber: number;
  legalBallInOver: number | null;
  label: string;
};

export function getApkReviewPayload(importRecord: ApkMatchImport): AppSyncMatchPayload {
  return importRecord.reviewPayload ?? importRecord.rawPayload;
}

export function getApkReviewDerivedMatch(importRecord: ApkMatchImport) {
  return importRecord.reviewDerivedMatch ?? importRecord.derivedMatch;
}

export function getApkReviewValidationResult(importRecord: ApkMatchImport) {
  return importRecord.reviewValidationResult ?? importRecord.validationResult;
}

export function isApkReviewWorkingCopyStale(importRecord: ApkMatchImport): boolean {
  return Boolean(
    importRecord.reviewPayload &&
      importRecord.reviewSourceSyncVersion !== null &&
      importRecord.reviewSourceSyncVersion !== undefined &&
      importRecord.syncVersion > importRecord.reviewSourceSyncVersion
  ) || importRecord.reviewIsStale === true;
}

export function assembleApkReviewWorkingCopy({
  importRecord,
  payload = getApkReviewPayload(importRecord),
  matchDate = importRecord.matchDate,
  playerOfMatchId = null,
  matchId,
  indoorEnabled = false
}: {
  importRecord: ApkMatchImport;
  payload?: AppSyncMatchPayload;
  matchDate?: string | null;
  playerOfMatchId?: string | null;
  matchId?: string;
  indoorEnabled?: boolean;
}): AppSyncAssemblyResult {
  return assemblePendingImportMatch({
    payload,
    matchId,
    matchDate: matchDate ?? undefined,
    matchNumber: null,
    playerOfMatchId,
    indoorEnabled
  });
}

export function groupApkReviewEventsByOver(
  inningsKey: "inningsAEvents" | "inningsBEvents",
  events: QuickScoringEvent[]
): ApkReviewEventRow[] {
  let legalBalls = 0;

  return [...events]
    .map((event, eventIndex) => ({ event, eventIndex }))
    .sort((left, right) => left.event.sequence - right.event.sequence)
    .map(({ event, eventIndex }) => {
      const overNumber = Math.floor(legalBalls / 6) + 1;
      const legalBallInOver = event.legalDelivery ? (legalBalls % 6) + 1 : null;

      if (event.legalDelivery) {
        legalBalls += 1;
      }

      return {
        inningsKey,
        event,
        eventIndex,
        overNumber,
        legalBallInOver,
        label: formatApkReviewEventLabel(event)
      };
    });
}

export function formatApkReviewEventLabel(event: QuickScoringEvent): string {
  if (event.wicket) return "W";
  if (event.extraType === "wide") return "WD";
  if (event.extraType === "no_ball") {
    return event.batterRuns > 0 ? `NB+${event.batterRuns}` : "NB";
  }
  return String(event.batterRuns);
}

export function getApkEventFielders(
  payload: AppSyncMatchPayload,
  inningsKey: ApkReviewEventRow["inningsKey"],
  event: QuickScoringEvent,
  roster = resolveRosterTransitions(payload, new Set(activePlayers.map((player) => player.id)))
): string[] {
  const index = [...payload[inningsKey]].sort((a, b) => a.sequence - b.sequence)
    .findIndex((candidate) => candidate.id === event.id);
  if (index < 0 || roster.errors.length > 0) return [];
  const snapshot = roster.getSnapshot(inningsIndexForTeam(payload, event.battingTeamId), index);
  return getEligibleFieldingPlayerIds({
    bowlingPlayerIds: roster.getTeamPlayerIds(snapshot, event.bowlingTeamId),
    fieldingHelperIds: snapshot.fieldingHelperIds
  }).filter((id) => id !== event.strikerId && id !== event.nonStrikerId);
}

export function applyApkReviewAnnotationForm(
  payload: AppSyncMatchPayload,
  inningsKey: ApkReviewEventRow["inningsKey"],
  event: QuickScoringEvent,
  form: FormData
): QuickScoringEvent {
  if (!isIndoorScoringContract(payload.venueId, payload.indoorScoringVersion)) {
    throw new Error("Delivery annotations require the explicit Dome scoring contract.");
  }
  const boundary = form.get("boundary");
  if (boundary !== null && boundary !== "" && boundary !== "four" && boundary !== "six") {
    throw new Error("Unsupported boundary annotation.");
  }
  const fielderId = String(form.get("droppedCatchFielderId") ?? "");
  if (fielderId && !getApkEventFielders(payload, inningsKey, event).includes(fielderId)) {
    throw new Error("The dropped-catch fielder was not eligible on this ball.");
  }
  const next: QuickScoringEvent = {
    ...event,
    boundary: boundary || undefined,
    fieldingEvents: fielderId ? [{ type: "dropped_catch", fielderId }] : undefined
  };
  const error = getDeliveryAnnotationError(next);
  if (error) throw new Error(error);
  return next;
}

export function updateApkReviewEvent(
  payload: AppSyncMatchPayload,
  inningsKey: "inningsAEvents" | "inningsBEvents",
  eventId: string,
  nextEvent: QuickScoringEvent
): AppSyncMatchPayload {
  return {
    ...payload,
    [inningsKey]: payload[inningsKey].map((event) =>
      event.id === eventId ? nextEvent : event
    )
  };
}

export function deleteApkReviewEvent(
  payload: AppSyncMatchPayload,
  inningsKey: "inningsAEvents" | "inningsBEvents",
  eventId: string
): AppSyncMatchPayload {
  const knownPlayerIds = new Set(activePlayers.map((player) => player.id));
  const canShiftRosterBoundaries =
    resolveRosterTransitions(payload, knownPlayerIds).errors.length === 0;
  const normalized = canShiftRosterBoundaries
    ? normalizeReviewRosterBoundaries(payload, knownPlayerIds)
    : payload;
  const deletedIndex = normalized[inningsKey].findIndex(
    (event) => event.id === eventId
  );
  const inningsIndex = inningsIndexForTeam(
    normalized,
    inningsKey === "inningsAEvents" ? "teamA" : "teamB"
  );

  return {
    ...normalized,
    [inningsKey]: resequenceQuickEvents(
      normalized[inningsKey].filter((event) => event.id !== eventId)
    ),
    rosterTransitions: canShiftRosterBoundaries
      ? normalized.rosterTransitions?.map((transition) => ({
          ...transition,
          eventIndex:
            deletedIndex >= 0 &&
            transition.inningsIndex === inningsIndex &&
            transition.eventIndex > deletedIndex
              ? transition.eventIndex - 1
              : transition.eventIndex
        }))
      : normalized.rosterTransitions
  };
}

export function insertApkReviewEventAfter(
  payload: AppSyncMatchPayload,
  inningsKey: "inningsAEvents" | "inningsBEvents",
  eventId: string
): AppSyncMatchPayload {
  const knownPlayerIds = new Set(activePlayers.map((player) => player.id));
  const canShiftRosterBoundaries =
    resolveRosterTransitions(payload, knownPlayerIds).errors.length === 0;
  const normalized = canShiftRosterBoundaries
    ? normalizeReviewRosterBoundaries(payload, knownPlayerIds)
    : payload;
  const events = normalized[inningsKey];
  const index = events.findIndex((event) => event.id === eventId);
  const anchor = index >= 0 ? events[index] : events[events.length - 1];
  const inserted: QuickScoringEvent = anchor
    ? {
        ...anchor,
        id: `review-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        sequence: anchor.sequence + 0.5,
        batterRuns: 0,
        extraType: null,
        extras: 0,
        legalDelivery: true,
        wicket: null,
        boundary: undefined,
        fieldingEvents: undefined,
        timestamp: new Date().toISOString()
      }
    : {
        id: `review-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        sequence: 1,
        battingTeamId: inningsKey === "inningsAEvents" ? "teamA" : "teamB",
        bowlingTeamId: inningsKey === "inningsAEvents" ? "teamB" : "teamA",
        strikerId: "",
        nonStrikerId: "",
        bowlerId: "",
        batterRuns: 0,
        extraType: null,
        extras: 0,
        legalDelivery: true,
        wicket: null,
        timestamp: new Date().toISOString()
      };
  const nextEvents =
    index >= 0
      ? [...events.slice(0, index + 1), inserted, ...events.slice(index + 1)]
      : [...events, inserted];
  const insertionIndex = index >= 0 ? index + 1 : events.length;
  const inningsIndex = inningsIndexForTeam(
    normalized,
    inningsKey === "inningsAEvents" ? "teamA" : "teamB"
  );

  return {
    ...normalized,
    [inningsKey]: resequenceQuickEvents(nextEvents),
    rosterTransitions: canShiftRosterBoundaries
      ? normalized.rosterTransitions?.map((transition) => ({
          ...transition,
          eventIndex:
            events.length > 0 &&
            transition.inningsIndex === inningsIndex &&
            transition.eventIndex >= insertionIndex
              ? transition.eventIndex + 1
              : transition.eventIndex
        }))
      : normalized.rosterTransitions
  };
}

export function updateApkReviewOverBowler(
  payload: AppSyncMatchPayload,
  inningsKey: "inningsAEvents" | "inningsBEvents",
  overNumber: number,
  bowlerId: string
): AppSyncMatchPayload {
  const rows = groupApkReviewEventsByOver(inningsKey, payload[inningsKey]);
  const idsInOver = new Set(
    rows.filter((row) => row.overNumber === overNumber).map((row) => row.event.id)
  );

  return {
    ...payload,
    [inningsKey]: payload[inningsKey].map((event) =>
      idsInOver.has(event.id) ? { ...event, bowlerId } : event
    )
  };
}

export function applyApkReviewEventForm(
  event: QuickScoringEvent,
  form: FormData,
  indoorContract = false
): QuickScoringEvent {
  const eventType = String(form.get("eventType") ?? "runs");
  const batterRuns = sanitizeEventRuns(form.get("batterRuns"));
  const noBallRuns = sanitizeEventRuns(form.get("noBallRuns"));
  const wicketType = String(form.get("wicketType") ?? "") as QuickScoringDismissalType;
  const dismissedPlayerId = String(form.get("dismissedPlayerId") ?? event.strikerId);
  const fielderId = String(form.get("fielderId") ?? "").trim() || null;
  const newBatterId = String(form.get("newBatterId") ?? "").trim() || null;

  if (eventType === "wide") {
    return {
      ...event,
      batterRuns: 0,
      boundary: undefined,
      extraType: "wide",
      extras: 1,
      legalDelivery: false,
      wicket: null
    };
  }

  if (eventType === "no_ball") {
    return {
      ...event,
      batterRuns: noBallRuns,
      boundary: noBallRuns === event.batterRuns ? event.boundary : undefined,
      extraType: "no_ball",
      extras: 1,
      legalDelivery: false,
      wicket: null
    };
  }

  if (eventType === "wicket") {
    const type: QuickScoringDismissalType =
      wicketType === "caught" ||
      wicketType === "stumped" ||
      wicketType === "run_out" ||
      wicketType === "other_bowler_wicket"
        ? wicketType
        : "bowled";

    return {
      ...event,
      batterRuns: indoorContract && type === "run_out" ? batterRuns : 0,
      boundary: undefined,
      extraType: indoorContract && type === "run_out" ? event.extraType : null,
      extras: indoorContract && type === "run_out" ? event.extras : 0,
      legalDelivery: indoorContract && type === "run_out" ? event.legalDelivery : true,
      wicket: {
        type,
        dismissedPlayerId,
        fielderId:
          type === "caught" || type === "stumped" || type === "run_out"
            ? fielderId
            : null,
        assistingFielderId: null,
        newBatterId,
        completedRuns: indoorContract && type === "run_out" ? batterRuns : 0,
        nextStrikerId: event.wicket?.nextStrikerId ?? null,
        nextNonStrikerId: event.wicket?.nextNonStrikerId ?? null
      }
    };
  }

  return {
    ...event,
    batterRuns,
    boundary: batterRuns === event.batterRuns ? event.boundary : undefined,
    extraType: null,
    extras: 0,
    legalDelivery: true,
    wicket: null
  };
}

function resequenceQuickEvents(events: QuickScoringEvent[]): QuickScoringEvent[] {
  return [...events]
    .sort((left, right) => left.sequence - right.sequence)
    .map((event, index) => ({ ...event, sequence: index + 1 }));
}

function sanitizeEventRuns(value: FormDataEntryValue | null): number {
  const parsed = Number.parseInt(String(value ?? "0"), 10);

  if (!Number.isFinite(parsed)) return 0;

  return Math.max(0, Math.min(6, parsed));
}
