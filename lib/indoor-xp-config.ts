// Read on the server only. Never infer activation from a submitted payload.
export function isIndoorXPEnabled(): boolean {
  return process.env.INDOOR_DOME_XP_ENABLED === "true";
}
