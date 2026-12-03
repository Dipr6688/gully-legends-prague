import type { QuickScoringEvent } from "./types/match";

export function hasDeliveryAnnotations(event: Pick<QuickScoringEvent, "boundary" | "fieldingEvents">): boolean {
  return event.boundary !== undefined || event.fieldingEvents !== undefined;
}

export function getDeliveryAnnotationError(event: QuickScoringEvent): string | null {
  if (event.boundary !== undefined && !(
    event.extraType !== "wide" && !event.wicket &&
    ((event.boundary === "four" && event.batterRuns === 4) ||
      (event.boundary === "six" && event.batterRuns === 6))
  )) return "A confirmed boundary must match the batter runs on a non-wide delivery without a wicket.";

  if (event.fieldingEvents === undefined) return null;
  const entries = event.fieldingEvents;
  if (!Array.isArray(entries) || entries.length > 1 || !entries.every((entry) =>
    entry && typeof entry === "object" && entry.type === "dropped_catch" &&
    typeof entry.fielderId === "string" && entry.fielderId.trim() === entry.fielderId &&
    entry.fielderId.length > 0
  )) return "Unsupported fielding metadata. Confirm at most one dropped catch per delivery.";

  return null;
}
