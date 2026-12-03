import "server-only";

import { createClient } from "@supabase/supabase-js";
import { requireSupabasePublicEnv } from "./env";

export function createIndoorFinalisationClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Trusted Dome finalisation is not configured.");
  return createClient(requireSupabasePublicEnv().url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}
