import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { players } from "../lib/data/players";
import { getLeaderboardEntries } from "../lib/leaderboard";
import { applyFinalisedMatchToCareerStats, createEmptyCareerProgressionState } from "../lib/career-store";
import { calculateRawBattingPoints } from "../lib/progression";
import {
  createCrownedMonthlyBeasts,
  formatMonthlyBeastAdjustment,
  formatMonthlyBeastPoints,
  getCrownedMonthlyBeasts,
  getFinalisedMatchesForMonth,
  getMonthlyBeastDashboardPreview,
  getMonthlyBeastStandings,
  getMonthlyBeastSummary,
  getMonthlyBeastCategoryXp,
  getWinnersForCategory,
  isFutureMonthKey,
  monthlyBeastAdjustmentKey,
  type MonthlyBeastAdjustment
} from "../lib/monthly-beasts";
import {
  LocalMonthlyBeastCrownRepository,
  MONTHLY_BEASTS_STORAGE_KEY
} from "../lib/monthly-beasts-store";
import type {
  BowlingOver,
  FinalisedPlayerMatchRecord,
  MatchRecord,
  MatchStatus,
  PlayerMatchXPBreakdown,
  TeamId
} from "../lib/types/match";

const monthlyFeatureSource = () =>
  readFileSync("components/monthly-beasts/MonthlyBeastsFeature.tsx", "utf8");
const dashboardMonthlySource = () =>
  readFileSync("components/dashboard/MonthlyBeastsPanel.tsx", "utf8");
const formulaRoomSource = () =>
  readFileSync("components/stats/FormulaRoom.tsx", "utf8");
const monthlyStoreSource = () =>
  readFileSync("lib/monthly-beasts-store.ts", "utf8");
const matchEntrySource = () =>
  readFileSync("components/matches/MockMatchEntryForm.tsx", "utf8");
const cssSource = () => readFileSync("app/globals.css", "utf8");
const packageSource = () => readFileSync("package.json", "utf8");

function withMockWindow(run: () => void) {
  const previousWindow = (globalThis as { window?: unknown }).window;
  const storage = new Map<string, string>();

  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    },
    dispatchEvent: () => undefined
  };

  try {
    run();
  } finally {
    (globalThis as { window?: unknown }).window = previousWindow;
  }
}

function xpBreakdown(
  overrides: Partial<PlayerMatchXPBreakdown> = {}
): PlayerMatchXPBreakdown {
  const base = {
    participationXP: 0,
    winBonusXP: 0,
    playerOfMatchXP: 0,
    battingRunsXP: 0,
    battingMilestoneXP: 0,
    duckPenaltyXP: 0,
    wicketXP: 0,
    hatTrickXP: 0,
    maidenXP: 0,
    expensiveOverPenaltyXP: 0,
    fieldingXP: 0,
    rawTotalXP: 0,
    awardedXP: 0
  };
  const next = { ...base, ...overrides };

  return {
    ...next,
    rawTotalXP: overrides.rawTotalXP ?? next.awardedXP,
    awardedXP: overrides.awardedXP ?? next.awardedXP
  };
}

function record({
  playerId,
  teamId = "teamA",
  runs = 0,
  didBat = runs > 0,
  wickets = 0,
  catches = 0,
  runOuts = 0,
  stumpings = 0,
  breakdown = xpBreakdown()
}: {
  playerId: string;
  teamId?: TeamId;
  runs?: number;
  didBat?: boolean;
  wickets?: number;
  catches?: number;
  runOuts?: number;
  stumpings?: number;
  breakdown?: PlayerMatchXPBreakdown;
}): FinalisedPlayerMatchRecord {
  return {
    playerId,
    teamId,
    played: true,
    playerOfMatch: false,
    didBat,
    runs,
    wasOut: false,
    wickets,
    hatTricks: 0,
    catches,
    runOuts,
    stumpings,
    xpBreakdown: breakdown
  };
}

function matchRecord({
  id,
  matchDate,
  status = "finalised",
  records,
  bowlingOvers = []
}: {
  id: string;
  matchDate: string;
  status?: MatchStatus;
  records: FinalisedPlayerMatchRecord[];
  bowlingOvers?: BowlingOver[];
}): MatchRecord {
  return {
    id,
    matchDate,
    matchName: "Gully Match",
    venue: "CZU Gully Arena",
    status,
    scheduledOversPerInnings: 4,
    battingFirstTeamId: "teamA",
    chasingTeamId: "teamB",
    teams: {
      teamA: {
        teamId: "teamA",
        teamName: "Team A",
        playerIds: records
          .filter((performance) => performance.teamId === "teamA")
          .map((performance) => performance.playerId),
        playerPerformances: records.filter(
          (performance) => performance.teamId === "teamA"
        ),
        bowlingOvers,
        totalRuns: 0,
        completedBowlingOvers: bowlingOvers.length
      },
      teamB: {
        teamId: "teamB",
        teamName: "Team B",
        playerIds: records
          .filter((performance) => performance.teamId === "teamB")
          .map((performance) => performance.playerId),
        playerPerformances: records.filter(
          (performance) => performance.teamId === "teamB"
        ),
        bowlingOvers: [],
        totalRuns: 0,
        completedBowlingOvers: 0
      }
    },
    innings: {
      first: {
        battingTeamId: "teamA",
        bowlingTeamId: "teamB",
        runs: 0,
        wicketsLost: 0,
        extras: 0,
        playerCount: 2,
        completedOvers: 4,
        battingPerformances: records,
        bowlingOvers: []
      },
      second: {
        battingTeamId: "teamB",
        bowlingTeamId: "teamA",
        runs: 0,
        wicketsLost: 0,
        extras: 0,
        playerCount: 2,
        completedOvers: 4,
        battingPerformances: [],
        bowlingOvers
      }
    },
    result: { type: "tie" },
    finalisedPlayerRecords: records,
    progressionAppliedAt: "2026-08-05T12:00:00.000Z",
    appliedFinalisationVersion: 1
  };
}

const novemberAdjustment: MonthlyBeastAdjustment = {
  monthKey: "2026-11",
  category: "batting",
  playerId: "dipanjan",
  points: 8,
  reason: "One-time November Batting Beast exception",
  sourceMatchId: "apk-match-63843f88-c3fc-4e53-9d37-703d68e12944"
};

function novemberAdjustmentFixture() {
  const duck = {
    ...record({
      playerId: "dipanjan", didBat: true,
      breakdown: xpBreakdown({ xpRuleVersion: "v2", duckPenaltyXP: -8, rawBattingPoints: -8, awardedXP: 12 })
    }),
    wasOut: true
  };
  const dipanjanRuns = record({
    playerId: "dipanjan", runs: 116, wickets: 2, catches: 1,
    breakdown: xpBreakdown({ xpRuleVersion: "v2", rawBattingPoints: 84, rawBowlingPoints: 20, rawFieldingPoints: 6, awardedXP: 100 })
  });
  const other = record({
    playerId: "chaitanya-2", runs: 104,
    breakdown: xpBreakdown({ xpRuleVersion: "v2", rawBattingPoints: 81, rawBowlingPoints: 10, awardedXP: 101 })
  });
  return {
    duck,
    matches: [
      matchRecord({ id: novemberAdjustment.sourceMatchId, matchDate: "2026-11-28", records: [duck] }),
      matchRecord({ id: "november-leaders", matchDate: "2026-11-14", records: [dipanjanRuns, other] }),
      matchRecord({ id: "december-control", matchDate: "2026-12-05", records: [dipanjanRuns, other] })
    ]
  };
}

test("the November credit changes only Dipanjan's competition rank, not match or career data", () => {
  const { matches, duck } = novemberAdjustmentFixture();
  const before = structuredClone(matches);
  const replay = () => matches.reduce((state, match) =>
    applyFinalisedMatchToCareerStats(match, state, match.progressionAppliedAt),
    createEmptyCareerProgressionState());
  const totals = replay();
  const hall = () => getLeaderboardEntries({
    players, matches, category: "runs", period: "current-month", now: new Date(2026, 10, 29)
  });
  const beforeHall = hall();
  const november = { matches, monthKey: "2026-11", category: "batting" as const };
  assert.deepEqual(getMonthlyBeastStandings(november).map((s) => [s.playerId, s.categoryXp]),
    [["chaitanya-2", 81], ["dipanjan", 76]]);
  const adjusted = getMonthlyBeastStandings({ ...november, adjustments: [novemberAdjustment, novemberAdjustment] });
  assert.deepEqual(adjusted.map((s) => [s.playerId, s.categoryXp]), [["dipanjan", 84], ["chaitanya-2", 81]]);
  assert.equal(adjusted[1].adjustment, undefined);
  for (const options of [
    { ...november, category: "bowling" as const },
    { ...november, category: "fielding" as const },
    { ...november, monthKey: "2026-12" }
  ]) {
    assert.deepEqual(getMonthlyBeastStandings({ ...options, adjustments: [novemberAdjustment] }),
      getMonthlyBeastStandings(options));
  }
  assert.throws(() => getMonthlyBeastStandings({
    ...november, adjustments: [novemberAdjustment, { ...novemberAdjustment, points: 9 }]
  }), /Conflicting Monthly Beast batting adjustments/);
  assert.equal(calculateRawBattingPoints(duck), -8);
  assert.equal(duck.xpBreakdown.duckPenaltyXP, -8);
  assert.deepEqual(matches, before);
  assert.deepEqual(hall(), beforeHall);
  assert.deepEqual(replay(), totals);
});

test("live Dashboard and public crown totals show ordinary batting points without adjustment wording", () => {
  const { matches } = novemberAdjustmentFixture();
  const monthKey = "2026-11";
  const adjustments = [novemberAdjustment];
  const snapshot = createCrownedMonthlyBeasts({ matches, monthKey, adjustments });
  const original = createCrownedMonthlyBeasts({ matches, monthKey });
  const score = getMonthlyBeastSummary({ matches, monthKey, category: "batting", adjustments }).leaders[0];
  assert.equal(score.playerId, "dipanjan");
  assert.equal(formatMonthlyBeastPoints("batting", score.categoryXp), "84 BATTING POINTS");
  assert.deepEqual(snapshot.batting, { playerIds: ["dipanjan"], xp: 84, adjustment: novemberAdjustment });
  assert.deepEqual(snapshot.bowling, original.bowling);
  assert.deepEqual(snapshot.fielding, original.fielding);
  assert.notEqual(monthlyBeastAdjustmentKey(snapshot.batting.adjustment),
    monthlyBeastAdjustmentKey(original.batting.adjustment));
  for (const crownedAwards of [[], [snapshot]]) {
    const preview = getMonthlyBeastDashboardPreview({
      matches, monthKey, crownedAwards, playerNames: { dipanjan: "Dipanjan" }, adjustments
    }).find((entry) => entry.category === "batting");
    assert.equal(preview?.primaryText, "Dipanjan");
    assert.equal(preview?.pointsLabel, "84 BATTING POINTS");
    assert.doesNotMatch(JSON.stringify(preview), /ADJUSTMENT|76 BASE/i);
  }
  const unadjusted = getMonthlyBeastDashboardPreview({
    matches, monthKey, crownedAwards: [], playerNames: {}
  }).find((entry) => entry.category === "batting");
  assert.equal(unadjusted?.pointsLabel, "81 BATTING POINTS");
  const winners = getWinnersForCategory(snapshot, "batting");
  assert.deepEqual(winners,
    [{ playerId: "dipanjan", categoryXp: 84, adjustment: novemberAdjustment }]);
  assert.equal(formatMonthlyBeastPoints("batting", winners[0].categoryXp), "84 BATTING POINTS");
  assert.equal(formatMonthlyBeastAdjustment(winners[0]), "76 BASE + 8 ONE-TIME ADJUSTMENT");
});

test("public Monthly Beasts surfaces render scores only; the crown audit note stays Admin-only", () => {
  const page = monthlyFeatureSource();
  const dashboard = dashboardMonthlySource();
  const currentCard = page.slice(page.indexOf("function CategoryPanel("), page.indexOf("function CrownDialog("));
  const archive = page.slice(page.indexOf("function PastBeastsArchive("), page.indexOf("function CrownHistory("));
  assert.match(dashboard, /\{preview\.pointsLabel\}/);
  assert.match(currentCard, /formatMonthlyBeastPoints\(category, xpValue/);
  assert.match(archive, /formatMonthlyBeastPoints\(category, winners\[0\]\.categoryXp/);
  assert.doesNotMatch(dashboard + currentCard + archive,
    /formatMonthlyBeastAdjustment|ONE-TIME ADJUSTMENT|adjustmentLabel|\.adjustment\b/i);
  assert.match(page, /isAdmin && pendingSnapshot \? \(\s*<CrownDialog/);
});

test("the one-time credit uses private activation and rejects stale crown confirmations", () => {
  const migrations = "supabase/migrations/";
  const schema = readFileSync(migrations + "20261129120000_november_batting_beast_adjustment_schema.sql", "utf8");
  const activation = readFileSync(migrations + "20261129123000_activate_dipanjan_november_batting_adjustment.sql", "utf8");
  const route = readFileSync("app/api/admin/monthly-beasts/crown/route.ts", "utf8");
  const plan = readFileSync("lib/supabase/monthly-beast-write-plans.ts", "utf8");
  assert.match(schema, /primary key \(month_key, category, player_id\)/);
  assert.match(schema, /enable row level security/i);
  assert.match(schema, /before insert on public\.monthly_beast_crowns/i);
  assert.match(schema, /pg_advisory_xact_lock[\s\S]*gully-legends-monthly-beasts/);
  assert.match(schema, /is distinct from expected[\s\S]*monthly_beast_adjustment_changed/);
  assert.match(route, /expectedBattingAdjustment[\s\S]*monthlyBeastAdjustmentKey\(plan\.batting\.adjustment\)/);
  assert.match(plan, /createCrownedMonthlyBeasts\(\{[\s\S]*adjustments/);
  assert.match(activation, /already active[\s\S]*conflicting_november_batting_adjustment/);
  assert.match(activation, /active_november_crown_requires_review/);
  assert.match(activation, /november_28_transfer_not_verified/);
  assert.match(activation, /november_game_5_duck_not_verified/);
  assert.deepEqual([...activation.matchAll(/^\s*insert into public\.(\w+)/gim)].map((m) => m[1]),
    ["monthly_beast_adjustments"]);
  assert.doesNotMatch(activation, /^\s*(update|delete)\s/im);
});

test("Hall of Legends current month uses raw stats while Monthly Beasts uses category XP", () => {
  const matches = [
    matchRecord({
      id: "aug-main",
      matchDate: "2026-08-05",
      records: [
        record({
          playerId: "aninda",
          runs: 120,
          wickets: 4,
          catches: 3,
          breakdown: xpBreakdown({
            battingRunsXP: 30,
            battingMilestoneXP: 40,
            wicketXP: 20,
            fieldingXP: 18,
            awardedXP: 128
          })
        }),
        record({
          playerId: "arunabha",
          runs: 50,
          wickets: 3,
          catches: 2,
          runOuts: 1,
          breakdown: xpBreakdown({
            battingRunsXP: 25,
            battingMilestoneXP: 15,
            wicketXP: 35,
            fieldingXP: 20,
            awardedXP: 95
          })
        })
      ]
    }),
    matchRecord({
      id: "aug-extra-batting",
      matchDate: "2026-08-12",
      records: [
        record({
          playerId: "arunabha",
          runs: 50,
          breakdown: xpBreakdown({
            battingRunsXP: 25,
            battingMilestoneXP: 15,
            awardedXP: 40
          })
        })
      ]
    })
  ];
  const now = new Date(2026, 7, 18);

  assert.equal(
    getLeaderboardEntries({
      players,
      matches,
      category: "runs",
      period: "current-month",
      now
    })[0].player.id,
    "aninda"
  );
  assert.equal(
    getMonthlyBeastSummary({
      matches,
      monthKey: "2026-08",
      category: "batting"
    }).leaders[0].playerId,
    "arunabha"
  );

  assert.equal(
    getLeaderboardEntries({
      players,
      matches,
      category: "wickets",
      period: "current-month",
      now
    })[0].player.id,
    "aninda"
  );
  assert.equal(
    getMonthlyBeastSummary({
      matches,
      monthKey: "2026-08",
      category: "bowling"
    }).leaders[0].playerId,
    "arunabha"
  );

  assert.equal(
    getLeaderboardEntries({
      players,
      matches,
      category: "catches",
      period: "current-month",
      now
    })[0].player.id,
    "aninda"
  );
  assert.equal(
    getMonthlyBeastSummary({
      matches,
      monthKey: "2026-08",
      category: "fielding"
    }).leaders[0].playerId,
    "arunabha"
  );
});

test("Monthly Beast category XP excludes participation win and Player of the Match XP", () => {
  const match = matchRecord({
    id: "base-xp-only",
    matchDate: "2026-08-05",
    records: [
      record({
        playerId: "biplab",
        didBat: false,
        breakdown: xpBreakdown({
          participationXP: 20,
          winBonusXP: 5,
          playerOfMatchXP: 15,
          awardedXP: 40
        })
      })
    ]
  });

  assert.equal(
    getMonthlyBeastStandings({
      matches: [match],
      monthKey: "2026-08",
      category: "batting"
    }).length,
    0
  );
});

test("Monthly Beast calculations use finalised matchDate month only", () => {
  const matches = [
    matchRecord({
      id: "aug",
      matchDate: "2026-08-05",
      records: [
        record({
          playerId: "aninda",
          runs: 20,
          breakdown: xpBreakdown({ battingRunsXP: 10, awardedXP: 10 })
        })
      ]
    }),
    matchRecord({
      id: "jul",
      matchDate: "2026-07-28",
      records: [
        record({
          playerId: "arunabha",
          runs: 50,
          breakdown: xpBreakdown({ battingRunsXP: 25, battingMilestoneXP: 15 })
        })
      ]
    }),
    matchRecord({
      id: "draft",
      matchDate: "2026-08-18",
      status: "draft",
      records: [
        record({
          playerId: "atripan",
          runs: 100,
          breakdown: xpBreakdown({ battingRunsXP: 30, battingMilestoneXP: 40 })
        })
      ]
    })
  ];

  assert.equal(getFinalisedMatchesForMonth({ matches, monthKey: "2026-08" }).length, 1);
  assert.equal(
    getMonthlyBeastSummary({
      matches,
      monthKey: "2026-08",
      category: "batting"
    }).leaders[0].playerId,
    "aninda"
  );
  assert.equal(
    getMonthlyBeastSummary({
      matches,
      monthKey: "2026-07",
      category: "batting"
    }).leaders[0].playerId,
    "arunabha"
  );
  assert.equal(isFutureMonthKey("2026-09", new Date(2026, 7, 15)), true);
});

test("Bowling Beast includes wicket hat-trick maiden and expensive-over XP, but run-outs do not help bowling", () => {
  const match = matchRecord({
    id: "bowling-engine",
    matchDate: "2026-08-05",
    records: [
      record({
        playerId: "aninda",
        wickets: 2,
        breakdown: xpBreakdown({
          wicketXP: 20,
          hatTrickXP: 25,
          maidenXP: 5,
          expensiveOverPenaltyXP: -12
        })
      }),
      record({
        playerId: "arunabha",
        wickets: 0,
        runOuts: 2,
        breakdown: xpBreakdown({ fieldingXP: 16 })
      })
    ]
  });

  assert.equal(
    getMonthlyBeastSummary({
      matches: [match],
      monthKey: "2026-08",
      category: "bowling"
    }).leaders[0].categoryXp,
    38
  );
  assert.equal(
    getMonthlyBeastStandings({
      matches: [match],
      monthKey: "2026-08",
      category: "bowling"
    }).some((standing) => standing.playerId === "arunabha"),
    false
  );
});

test("Fielding Beast uses catches and run-outs, respects the cap, and ignores stumpings", () => {
  const match = matchRecord({
    id: "fielding-engine",
    matchDate: "2026-08-05",
    records: [
      record({
        playerId: "aninda",
        catches: 2,
        runOuts: 2,
        stumpings: 3,
        breakdown: xpBreakdown({ fieldingXP: 24 })
      }),
      record({
        playerId: "arunabha",
        catches: 0,
        runOuts: 0,
        stumpings: 3,
        breakdown: xpBreakdown({ fieldingXP: 24 })
      })
    ]
  });

  assert.equal(
    getMonthlyBeastCategoryXp({
      match,
      performance: match.finalisedPlayerRecords![0],
      category: "fielding"
    }),
    24
  );
  assert.equal(
    getMonthlyBeastCategoryXp({
      match,
      performance: match.finalisedPlayerRecords![1],
      category: "fielding"
    }),
    0
  );
});

test("September V2 Monthly Beasts use raw category points without general or career caps", () => {
  const match = matchRecord({
    id: "september-v2-raw",
    matchDate: "2026-09-01",
    records: [
      record({
        playerId: "aninda",
        runs: 160,
        catches: 8,
        stumpings: 1,
        breakdown: xpBreakdown({
          xpRuleVersion: "v2",
          participationXP: 20,
          winBonusXP: 5,
          playerOfMatchXP: 15,
          battingRunsXP: 50,
          battingMilestoneXP: 40,
          overQualityXP: 30,
          fieldingXP: 40,
          rawBattingPoints: 95,
          rawBowlingPoints: 40,
          rawFieldingPoints: 56,
          rawTotalXP: 200,
          awardedXP: 160
        })
      })
    ]
  });
  const performance = match.finalisedPlayerRecords![0];

  assert.equal(
    getMonthlyBeastCategoryXp({ match, performance, category: "batting" }),
    95
  );
  assert.equal(
    getMonthlyBeastCategoryXp({ match, performance, category: "bowling" }),
    40
  );
  assert.equal(
    getMonthlyBeastCategoryXp({ match, performance, category: "fielding" }),
    56
  );
});

test("September V2 raw points still support joint Monthly Beast winners", () => {
  const match = matchRecord({
    id: "september-v2-joint",
    matchDate: "2026-09-12",
    records: [
      record({
        playerId: "aninda",
        breakdown: xpBreakdown({
          xpRuleVersion: "v2",
          battingRunsXP: 50,
          rawBattingPoints: 60
        })
      }),
      record({
        playerId: "arunabha",
        breakdown: xpBreakdown({
          xpRuleVersion: "v2",
          battingRunsXP: 45,
          rawBattingPoints: 60
        })
      })
    ]
  });
  const summary = getMonthlyBeastSummary({
    matches: [match],
    monthKey: "2026-09",
    category: "batting"
  });

  assert.equal(summary.status, "joint-leaders");
  assert.deepEqual(
    summary.leaders.map((leader) => leader.playerId),
    ["aninda", "arunabha"]
  );
});

test("Joint leaders share rank one and crowned snapshots preserve all winners", () => {
  const matches = [
    matchRecord({
      id: "joint",
      matchDate: "2026-08-05",
      records: [
        record({
          playerId: "aninda",
          runs: 40,
          breakdown: xpBreakdown({ battingRunsXP: 20 })
        }),
        record({
          playerId: "arunabha",
          runs: 40,
          breakdown: xpBreakdown({ battingRunsXP: 20 })
        }),
        record({
          playerId: "atripan",
          runs: 20,
          breakdown: xpBreakdown({ battingRunsXP: 10 })
        })
      ]
    })
  ];
  const summary = getMonthlyBeastSummary({
    matches,
    monthKey: "2026-08",
    category: "batting"
  });
  const snapshot = createCrownedMonthlyBeasts({
    matches,
    monthKey: "2026-08",
    crownedAt: "2026-08-31T20:00:00.000Z"
  });

  assert.equal(summary.status, "joint-leaders");
  assert.deepEqual(
    summary.leaders.map((leader) => [leader.rank, leader.playerId]),
    [
      [1, "aninda"],
      [1, "arunabha"]
    ]
  );
  assert.deepEqual(
    snapshot.batting.playerIds,
    ["aninda", "arunabha"]
  );
  assert.equal(
    getCrownedMonthlyBeasts({
      crownedAwards: [snapshot],
      monthKey: "2026-08"
    })?.batting.playerIds.length,
    2
  );
});

test("Empty Monthly Beast races do not fill top-three rows with zero-XP players", () => {
  const match = matchRecord({
    id: "empty",
    matchDate: "2026-08-05",
    records: [
      record({
        playerId: "aninda",
        didBat: false,
        breakdown: xpBreakdown({ participationXP: 20, awardedXP: 20 })
      })
    ]
  });
  const summary = getMonthlyBeastSummary({
    matches: [match],
    monthKey: "2026-08",
    category: "batting"
  });

  assert.equal(summary.status, "race-not-started");
  assert.equal(summary.topThree.length, 0);
});

test("Monthly Beasts can include a new roster player after qualifying XP", () => {
  const matches = [
    matchRecord({
      id: "new-player-beast",
      matchDate: "2026-08-15",
      records: [
        record({
          playerId: "naim",
          runs: 34,
          breakdown: xpBreakdown({ battingRunsXP: 17, awardedXP: 37 })
        })
      ]
    })
  ];
  const summary = getMonthlyBeastSummary({
    matches,
    monthKey: "2026-08",
    category: "batting"
  });

  assert.equal(summary.leaders[0].playerId, "naim");
  assert.equal(summary.leaders[0].categoryXp, 17);
});

test("Dashboard preview switches from live leaders to crowned winners", () => {
  const matches = [
    matchRecord({
      id: "live",
      matchDate: "2026-08-05",
      records: [
        record({
          playerId: "aninda",
          runs: 20,
          breakdown: xpBreakdown({ battingRunsXP: 10 })
        })
      ]
    })
  ];
  const playerNames = Object.fromEntries(players.map((player) => [player.id, player.name]));
  const livePreview = getMonthlyBeastDashboardPreview({
    matches,
    crownedAwards: [],
    monthKey: "2026-08",
    playerNames
  });
  const snapshot = createCrownedMonthlyBeasts({
    matches,
    monthKey: "2026-08",
    crownedAt: "2026-08-31T20:00:00.000Z"
  });
  const crownedPreview = getMonthlyBeastDashboardPreview({
    matches: [],
    crownedAwards: [snapshot],
    monthKey: "2026-08",
    playerNames
  });

  assert.equal(livePreview[0].primaryText, "Aninda");
  assert.equal(livePreview[0].supportingText, "Leading the race");
  assert.equal(crownedPreview[0].primaryText, "Aninda");
  assert.equal(crownedPreview[0].supportingText, "AUGUST winner");
});

test("Monthly Beast crowns are active versioned snapshots with joint winners preserved", () => {
  withMockWindow(() => {
    const repository = new LocalMonthlyBeastCrownRepository();
    const matches = [
      matchRecord({
        id: "joint-crown",
        matchDate: "2026-08-05",
        records: [
          record({
            playerId: "dipanjan",
            runs: 60,
            breakdown: xpBreakdown({ battingRunsXP: 30 })
          }),
          record({
            playerId: "naim",
            runs: 60,
            breakdown: xpBreakdown({ battingRunsXP: 30 })
          }),
          record({
            playerId: "pritvi",
            wickets: 3,
            breakdown: xpBreakdown({ wicketXP: 30 })
          })
        ]
      })
    ];
    const crown = repository.crownMonth({
      monthKey: "2026-08",
      matches,
      crownedAt: "2026-08-31T20:00:00.000Z"
    });

    assert.equal(crown.version, 1);
    assert.equal(crown.status, "active");
    assert.deepEqual(crown.batting.playerIds, ["dipanjan", "naim"]);
    assert.equal(crown.batting.xp, 30);
    assert.equal(repository.getActiveCrown("2026-08")?.id, crown.id);
    assert.match(
      (globalThis as { window: { localStorage: { getItem: (key: string) => string | null } } }).window.localStorage.getItem(MONTHLY_BEASTS_STORAGE_KEY) ?? "",
      /"status":"active"/
    );
  });
});

test("Reopening revokes the active crown and recrowning creates version two", () => {
  withMockWindow(() => {
    const repository = new LocalMonthlyBeastCrownRepository();
    const matches = [
      matchRecord({
        id: "versioned-crown",
        matchDate: "2026-08-05",
        records: [
          record({
            playerId: "badhan",
            catches: 2,
            breakdown: xpBreakdown({ fieldingXP: 12 })
          })
        ]
      })
    ];
    const firstCrown = repository.crownMonth({
      monthKey: "2026-08",
      matches,
      crownedAt: "2026-08-31T20:00:00.000Z"
    });

    repository.reopenMonth("2026-08", "local-admin");

    assert.equal(repository.getActiveCrown("2026-08"), null);
    assert.equal(repository.listCrownHistory("2026-08")[0].status, "revoked");

    const secondCrown = repository.crownMonth({
      monthKey: "2026-08",
      matches,
      crownedAt: "2026-09-02T20:00:00.000Z"
    });
    const history = repository.listCrownHistory("2026-08");

    assert.equal(firstCrown.version, 1);
    assert.equal(secondCrown.version, 2);
    assert.equal(repository.getActiveCrown("2026-08")?.id, secondCrown.id);
    assert.deepEqual(
      history.map((crown) => [crown.version, crown.status]),
      [
        [2, "active"],
        [1, "revoked"]
      ]
    );
  });
});

test("Monthly Beasts UI replaces placeholder copy and links to Formula Room", () => {
  const feature = monthlyFeatureSource();
  const dashboard = dashboardMonthlySource();
  const formulaRoom = formulaRoomSource();
  const store = monthlyStoreSource();
  const matchEntry = matchEntrySource();
  const css = cssSource();
  const packageJson = packageSource();

  assert.match(feature, /MONTHLY BEASTS/);
  assert.match(feature, /Three battles\. Three crowns\. One month to become a Beast\./);
  assert.match(feature, /How are Beasts decided\?/);
  assert.match(feature, /href="\/stats#monthly-beasts"/);
  assert.match(feature, /role="dialog"/);
  assert.match(feature, /Crown Winners/);
  assert.match(feature, /I confirm that all matches/);
  assert.match(feature, /This month is still in progress/);
  assert.match(feature, /I understand and still want to crown this month/);
  assert.match(feature, /Reopen Month/);
  assert.match(feature, /Crown History/);
  assert.match(feature, /function ReopenMonthMenu/);
  assert.match(feature, /createPortal\(popover, document\.body\)/);
  assert.match(feature, /getBoundingClientRect\(\)/);
  assert.match(feature, /window\.innerHeight/);
  assert.match(feature, /shouldFlip/);
  assert.match(feature, /position:\s*"fixed"/);
  assert.match(feature, /document\.addEventListener\("pointerdown"/);
  assert.match(feature, /event\.key === "Escape"/);
  assert.match(feature, /setIsOpen\(\(current\) => !current\)/);
  assert.match(feature, /export function MonthlyBeastsFeature\(\{/);
  assert.match(feature, /initialMatches/);
  assert.match(feature, /supabaseReadMode/);
  assert.doesNotMatch(feature, /useLocalAdminMode/);
  assert.doesNotMatch(feature, /gully-legends-admin-mode/);
  assert.match(feature, /monthlyBeastCrownRepository\.crownMonth/);
  assert.match(feature, /monthlyBeastCrownRepository\.reopenMonth/);
  assert.match(feature, /crownSupabaseMonthlyBeasts/);
  assert.match(feature, /reopenSupabaseMonthlyBeasts/);
  assert.doesNotMatch(feature, /write phase is implemented/);
  assert.match(feature, /Past Beasts/);
  assert.doesNotMatch(feature, /Monthly awards are intentionally empty/i);
  assert.match(dashboard, /Fielding Beast/);
  assert.doesNotMatch(dashboard, /Catching Beast|Not decided yet/);
  assert.match(dashboard, /View Monthly Beasts/);
  assert.match(formulaRoom, /id="monthly-beasts"/);
  assert.match(formulaRoom, /Participation, win bonus\s+and Player of the Match XP do not count/);
  assert.match(store, /type MonthlyBeastCrownRepository/);
  assert.match(store, /status: "revoked"/);
  assert.match(store, /version/);
  assert.match(matchEntry, /has already been crowned/);
  assert.match(matchEntry, /skipMonthlyCrownGuard/);
  assert.match(matchEntry, /monthlyBeastCrownRepository\.getActiveCrown/);
  assert.match(css, /\.monthly-beasts-control-panel[\s\S]*?overflow:\s*hidden/);
  assert.match(css, /\.monthly-beasts-admin-popover\s*{/);
  assert.match(packageJson, /monthly-beasts\.test\.js/);
});

test("Past Beasts archive renders compact canonical player avatars from winner ids", () => {
  const feature = monthlyFeatureSource();
  const css = cssSource();

  assert.match(feature, /function PastBeastWinnerAvatars/);
  assert.match(feature, /MAX_VISIBLE_PAST_BEAST_AVATARS = 3/);
  assert.match(feature, /getPlayerById\(playerId\)/);
  assert.match(feature, /player\?\.avatar \|\| player\?\.cardImage/);
  assert.match(feature, /<PastBeastWinnerAvatars/);
  assert.match(feature, /winners=\{winners\}/);
  assert.match(feature, /categoryTitle=\{meta\.title\}/);
  assert.match(feature, /past-beast-winner-avatars/);
  assert.match(feature, /past-beast-winner-avatar-more/);
  assert.match(
    feature,
    /sizes="\(max-width: 560px\) 50px, \(max-width: 1023px\) 72px, 92px"/
  );
  assert.match(feature, /quality=\{90\}/);
  assert.match(feature, /getFallbackInitials\(winner\.playerId\)/);
  assert.match(feature, /joinPlayerNames\(winners\)/);
  assert.match(feature, /winners\[0\]\.categoryXp/);
  assert.doesNotMatch(feature, /\/player-cards\/[a-z0-9-]+\.png/);
  assert.doesNotMatch(feature, /displayName|winnerName|playerName.*===/);

  assert.match(
    css,
    /\.monthly-beasts-archive-card section\s*{[\s\S]*?grid-template-columns:\s*42px minmax\(0,\s*1fr\) auto/
  );
  assert.match(css, /\.monthly-beasts-archive-card section\s*{[\s\S]*?padding-right:\s*22px/);
  assert.match(
    feature,
    /className="monthly-beasts-archive-category-icon"[\s\S]*?<div className="monthly-beasts-archive-copy">[\s\S]*?<PastBeastWinnerAvatars/
  );
  assert.match(css, /\.monthly-beasts-archive-category-icon\s*{[\s\S]*?grid-row:\s*span 3/);
  assert.match(css, /\.past-beast-winner-avatars\s*{[\s\S]*?justify-self:\s*end/);
  assert.match(css, /\.past-beast-winner-avatar\s*{[\s\S]*?width:\s*50px/);
  assert.match(css, /\.past-beast-winner-avatar\s*{[\s\S]*?height:\s*50px/);
  assert.match(
    css,
    /@media \(min-width:\s*821px\)[\s\S]*?\.past-beast-winner-avatar\s*{[\s\S]*?width:\s*72px/
  );
  assert.match(
    css,
    /@media \(min-width:\s*1024px\)[\s\S]*?\.past-beast-winner-avatar\s*{[\s\S]*?width:\s*92px/
  );
  assert.match(css, /\.past-beast-winner-avatar-image\s*{[\s\S]*?object-fit:\s*cover/);
  assert.match(
    css,
    /@media \(max-width:\s*560px\)[\s\S]*?\.monthly-beasts-archive-card section\s*{[\s\S]*?padding-right:\s*8px/
  );
});

test("Current Monthly Beast portraits reuse true card-edge glow while archive avatars stay static", () => {
  const feature = monthlyFeatureSource();
  const css = cssSource();

  assert.match(feature, /monthlyBeastFrameModes\s*=\s*{/);
  assert.match(feature, /batting:\s*"battingBeast"/);
  assert.match(feature, /bowling:\s*"bowlingBeast"/);
  assert.match(feature, /fielding:\s*"fieldingBeast"/);
  assert.match(
    feature,
    /className="monthly-beast-portrait"[\s\S]*?getDynamicAvatarFrameClassName\(\s*monthlyBeastFrameModes\[category\],\s*"hall-card-edge-glow monthly-beast-card-edge-glow"\s*\)[\s\S]*?aria-hidden="true"[\s\S]*?<Image/
  );
  assert.match(feature, /leaderPlayers\.slice\(0, 2\)\.map/);
  assert.match(feature, /<LeaderPortraits category=\{category\} leaders=\{activeLeaders\} \/>/);
  assert.doesNotMatch(feature, /past-beast-winner-avatar[\s\S]{0,220}dynamic-avatar-frame/);

  assert.match(css, /\.dynamic-avatar-frame-batting-beast/);
  assert.match(css, /\.dynamic-avatar-frame-bowling-beast/);
  assert.match(css, /\.dynamic-avatar-frame-fielding-beast/);
  assert.match(css, /\.hall-card-edge-glow\s*{[\s\S]*?left:\s*var\(--hall-art-frame-inset-x\)/);
  assert.match(css, /\.monthly-beast-portrait\s*{[\s\S]*?overflow:\s*visible/);
  assert.match(css, /\.monthly-beast-portrait\s*{[\s\S]*?background:\s*transparent/);
  assert.match(css, /\.monthly-beast-portrait-image\s*{[\s\S]*?object-fit:\s*contain/);
  assert.doesNotMatch(css, /\.dynamic-avatar-frame-batting-beast::(before|after)/);
  assert.doesNotMatch(css, /\.dynamic-avatar-frame-bowling-beast::(before|after)/);
  assert.doesNotMatch(css, /\.dynamic-avatar-frame-fielding-beast::(before|after)/);
});

test("Monthly Beast Supabase writes use server calculation and protected RPCs", () => {
  const feature = monthlyFeatureSource();
  const monthlyPage = readFileSync("app/monthly-beasts/page.tsx", "utf8");
  const crownRoute = readFileSync("app/api/admin/monthly-beasts/crown/route.ts", "utf8");
  const reopenRoute = readFileSync("app/api/admin/monthly-beasts/reopen/route.ts", "utf8");
  const client = readFileSync("lib/admin-monthly-beasts-client.ts", "utf8");
  const plan = readFileSync("lib/supabase/monthly-beast-write-plans.ts", "utf8");
  const repository = readFileSync("lib/supabase/monthly-beast-write-repository.ts", "utf8");
  const migration = readFileSync(
    "supabase/migrations/20260807110000_monthly_beast_writes_and_demo_reset.sql",
    "utf8"
  );

  assert.match(feature, /CrownDialog/);
  assert.match(feature, /I confirm that all matches/);
  assert.match(feature, /This month is still in progress/);
  assert.match(feature, /crownSupabaseMonthlyBeasts\(\s*pendingSnapshot\.monthKey, monthlyBeastAdjustmentKey/);
  assert.match(feature, /reopenSupabaseMonthlyBeasts\(reopenMonthKey\)/);
  assert.match(monthlyPage, /loadSupabaseReadData/);
  assert.match(monthlyPage, /createSupabaseServerClient/);
  assert.match(crownRoute, /ADMIN LOGIN REQUIRED/);
  assert.match(crownRoute, /ADMIN ACCESS REQUIRED/);
  assert.match(crownRoute, /buildCrownMonthlyBeastsPlan/);
  assert.match(crownRoute, /SupabaseMatchRepository/);
  assert.match(crownRoute, /SupabaseMonthlyBeastCrownRepository/);
  assert.match(crownRoute, /crownMonth\(plan\)/);
  assert.match(reopenRoute, /ADMIN LOGIN REQUIRED/);
  assert.match(reopenRoute, /ADMIN ACCESS REQUIRED/);
  assert.match(reopenRoute, /reopenMonth\(body\.monthKey\)/);
  assert.match(client, /\/api\/admin\/monthly-beasts\/crown/);
  assert.match(client, /\/api\/admin\/monthly-beasts\/reopen/);
  assert.match(plan, /createCrownedMonthlyBeasts/);
  assert.match(plan, /getFinalisedMatchesForMonth/);
  assert.match(plan, /isDemo: rowsForMonth\.some/);
  assert.match(repository, /crown_monthly_beasts_atomic/);
  assert.match(repository, /reopen_monthly_beast_crown/);
  assert.match(migration, /create or replace function public\.crown_monthly_beasts_atomic/);
  assert.match(migration, /create or replace function public\.reopen_monthly_beast_crown/);
  assert.match(migration, /public\.is_admin\(\)/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /active_crown_exists/);
  assert.match(migration, /jsonb_typeof\(snapshot->'playerIds'\)/);
  assert.match(migration, /jsonb_array_length\(snapshot->'playerIds'\) = 0/);
  assert.match(migration, /count\(distinct player_id\.value\)/);
  assert.match(migration, /from public\.players/);
  assert.match(migration, /status = 'revoked'/);
  assert.match(migration, /coalesce\(max\(version\), 0\) \+ 1/);
});
