import type { SupabaseClient } from "@supabase/supabase-js";
import type { MonthlyBeastAdjustment } from "@/lib/monthly-beasts";
import { createSupabaseAnonymousReadClient } from "@/lib/supabase/read-repositories";

export function readMonthlyBeastAdjustment(value: unknown): MonthlyBeastAdjustment {
  const row = value as Record<string, unknown> | null;
  if (!row || typeof row.monthKey !== "string" || row.category !== "batting" ||
      typeof row.playerId !== "string" || typeof row.points !== "number" ||
      !Number.isSafeInteger(row.points) || row.points <= 0 ||
      typeof row.reason !== "string" || typeof row.sourceMatchId !== "string") {
    throw new Error("Invalid Monthly Beast adjustment.");
  }
  return {
    monthKey: row.monthKey, category: row.category, playerId: row.playerId,
    points: row.points, reason: row.reason, sourceMatchId: row.sourceMatchId
  };
}

export async function loadMonthlyBeastAdjustments(
  client: SupabaseClient = createSupabaseAnonymousReadClient()
): Promise<MonthlyBeastAdjustment[]> {
  const { data, error } = await client.from("monthly_beast_adjustments")
    .select("monthKey:month_key, category, playerId:player_id, points:adjustment_points, reason, sourceMatchId:source_match_id");
  if (error) throw new Error("Could not read Monthly Beast adjustments.");
  return (data ?? []).map(readMonthlyBeastAdjustment);
}
