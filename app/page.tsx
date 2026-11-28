import { GullyRulesCard } from "@/components/dashboard/GullyRulesCard";
import { HeroSection } from "@/components/dashboard/HeroSection";
import { MonthlyBeastsPanel } from "@/components/dashboard/MonthlyBeastsPanel";
import { PlayerBrowserSection } from "@/components/dashboard/PlayerBrowserSection";
import { RecentMatchesPanel } from "@/components/dashboard/RecentMatchesPanel";
import { TopPerformersPanel } from "@/components/dashboard/TopPerformersPanel";
import { activePlayers } from "@/lib/data/players";
import { isSupabaseDataSource } from "@/lib/data-source";
import { loadPublicSupabaseReadData } from "@/lib/supabase/public-read-data";
import { loadMonthlyBeastAdjustments } from "@/lib/supabase/monthly-beast-adjustments";
import { getWeekendWeatherViewModel } from "@/lib/weekend-weather-server";
import Image from "next/image";
import type { CSSProperties } from "react";
import { DEFAULT_VENUE_ID, getVenueDefinition } from "@/lib/venues";
import { loadPublicCurrentVenueId } from "@/lib/supabase/venue-settings-repository";

export const dynamic = "force-dynamic";
export const revalidate = 30;

function PublicReadError() {
  return (
    <section className="mx-auto max-w-4xl px-4 py-10 lg:px-6">
      <div className="gaming-panel card-grit p-5">
        <p className="text-xs font-black uppercase text-neon-cyan">Shared data unavailable</p>
        <h1 className="font-display text-4xl uppercase comic-title">Try Again Soon</h1>
        <p className="mt-3 text-stone-300">
          We could not load the shared Supabase data right now. Please refresh the page.
        </p>
      </div>
    </section>
  );
}

export default async function DashboardPage() {
  const supabaseMode = isSupabaseDataSource();
  const [data, currentVenueId, beastAdjustments] = supabaseMode
    ? await Promise.all([
        loadPublicSupabaseReadData().catch(() => null),
        loadPublicCurrentVenueId(),
        loadMonthlyBeastAdjustments().catch(() => null)
      ])
    : [null, DEFAULT_VENUE_ID, []];

  if (supabaseMode && !data) return <PublicReadError />;

  const players = data?.careerPlayers ?? activePlayers;
  const matches = data?.matches;
  const crownedAwards = data?.crownedAwards;
  const weekendWeather = await getWeekendWeatherViewModel();
  const currentVenue = getVenueDefinition(currentVenueId);

  return (
    <>
      <HeroSection
        players={players}
        matches={matches}
        weather={weekendWeather}
        currentVenueId={currentVenueId}
      />
      <section
        className="lower-dashboard-bg"
        data-venue-theme={currentVenue.theme}
        style={
          {
            "--dashboard-venue-background": `url("${currentVenue.backgroundAsset}")`
          } as CSSProperties
        }
      >
        <div className="relative mx-auto max-w-[1680px] px-4 py-7 lg:px-6">
          <div className="dashboard-layout">
            <aside className="dashboard-sidebar">
              <div className="dashboard-monthly">
                {beastAdjustments ? (
                  <MonthlyBeastsPanel
                    players={players}
                    matches={matches}
                    crownedAwards={crownedAwards}
                    adjustments={beastAdjustments}
                  />
                ) : <p className="text-sm text-stone-300">Monthly Beasts standings unavailable.</p>}
              </div>
              <div className="play-hard-wrapper">
                <Image
                  src="/ui/play-hard-laugh-harder.png"
                  alt="Play hard but laugh harder"
                  width={1536}
                  height={1024}
                  className="play-hard-artwork"
                />
              </div>
              <div className="next-ball-friends-wrapper">
                <Image
                  src="/ui/decorations/next-ball-best-friends.png"
                  alt="Next ball, best friends"
                  width={867}
                  height={943}
                  className="next-ball-friends-artwork"
                />
              </div>
            </aside>

            <main className="dashboard-main-content">
              <div className="dashboard-upper-row">
                <PlayerBrowserSection players={players} careerResolved={Boolean(data)} />

                <aside className="dashboard-rules">
                  <GullyRulesCard />
                </aside>
              </div>

              <div className="dashboard-lower-row">
                <section className="dashboard-recent">
                  <RecentMatchesPanel players={players} matches={matches} />
                </section>
                <section className="dashboard-top-performers">
                  <TopPerformersPanel
                    players={players}
                    matches={matches}
                    careerResolved={Boolean(data)}
                  />
                </section>
              </div>

              <p className="dashboard-note rounded-md border border-white/12 bg-black/45 px-4 py-3 text-base text-stone-300">
                Note: All players start from Level 0. Levels and ratings update
                only after a match is finalised.
              </p>
            </main>
          </div>
        </div>
      </section>
    </>
  );
}
