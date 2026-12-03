import { deliveryCountsAsBallFaced } from "./advanced-cricket-stats";
import { sanitizeRuns } from "./match-records";
import type { MatchRecord, QuickScoringEvent, TeamId } from "./types/match";

export const INDOOR_SCORING_VERSION = 1;

export const INDOOR_XP_RULES = {
  pointsPerRun: 1,
  milestones: [[25, 5], [50, 10], [75, 15], [100, 20]],
  minimumBallsForStrikeRate: 5,
  strikeRates: [[0, -4], [50, -2], [70, 0], [120, 3], [150, 5]],
  boundaries: { four: 1, six: 2 },
  duck: -3,
  regularBattingCap: 75,
  wicket: 10,
  hatTrick: 15,
  overQuality: [
    [0, 5], [1, 3], [4, 1], [7, 0], [10, -1], [13, -2],
    [16, -4], [19, -6], [22, -8], [25, -11], [30, -15]
  ],
  positiveOverQualityCap: 30,
  negativeOverQualityFloor: -20,
  catch: 6,
  runOut: 8,
  stumping: 8,
  droppedCatch: -3,
  positiveFieldingCap: 40
} as const;

export function isIndoorScoringContract(venueId: unknown, version: unknown): boolean {
  return venueId === "indoor-dome" && version === INDOOR_SCORING_VERSION;
}

export function getIndoorStrikeRateXP(runs: number, balls: number): number {
  if (balls < INDOOR_XP_RULES.minimumBallsForStrikeRate) return 0;

  return INDOOR_XP_RULES.strikeRates.findLast(([minimum]) => runs * 100 >= minimum * balls)?.[1] ?? 0;
}

export function getIndoorOverQualityXP(runs: number): number {
  return INDOOR_XP_RULES.overQuality.findLast(([minimum]) => sanitizeRuns(runs) >= minimum)?.[1] ?? 0;
}

type IndoorBattingEvidence = { balls: number; boundaryXP: number };
export type IndoorXPEvidence = {
  batting: Record<TeamId, Map<string, IndoorBattingEvidence>>;
  droppedCatches: Map<string, number>;
};

export function getIndoorXPEvidence(
  match: Pick<MatchRecord, "venueId" | "quickScoring">,
  enabled: boolean
): IndoorXPEvidence | undefined {
  const { quickScoring } = match;
  if (!enabled || !quickScoring ||
    !isIndoorScoringContract(match.venueId, quickScoring.indoorScoringVersion)) return undefined;

  const batting: IndoorXPEvidence["batting"] = { teamA: new Map(), teamB: new Map() };
  const droppedCatches = new Map<string, number>();
  const collect = (events: QuickScoringEvent[], teamId: TeamId) => {
    for (const event of events) {
      const evidence = batting[teamId].get(event.strikerId) ?? { balls: 0, boundaryXP: 0 };
      if (deliveryCountsAsBallFaced(event)) evidence.balls += 1;
      if (event.boundary) evidence.boundaryXP += INDOOR_XP_RULES.boundaries[event.boundary];
      batting[teamId].set(event.strikerId, evidence);
      for (const fieldingEvent of event.fieldingEvents ?? []) {
        const id = fieldingEvent.fielderId;
        droppedCatches.set(id, (droppedCatches.get(id) ?? 0) + 1);
      }
    }
  };
  collect(quickScoring.inningsAEvents, "teamA");
  collect(quickScoring.inningsBEvents, "teamB");
  return { batting, droppedCatches };
}
