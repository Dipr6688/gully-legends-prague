export function readApkReviewRevision(form: FormData) {
  const sync = form.get("expectedSyncVersion");
  const review = form.get("expectedReviewVersion");
  if (typeof sync !== "string" || !/^[1-9]\d*$/.test(sync) ||
      typeof review !== "string" || !/^(?:0|[1-9]\d*)$/.test(review)) return null;
  const syncVersion = Number(sync);
  const reviewVersion = Number(review);
  if (syncVersion > 2147483647 || reviewVersion > 2147483647) return null;
  return { syncVersion, reviewVersion };
}

export function matchesApkReviewRevision(
  current: { syncVersion: number; reviewVersion?: number | null },
  expected: NonNullable<ReturnType<typeof readApkReviewRevision>>
) {
  return current.syncVersion === expected.syncVersion &&
    (current.reviewVersion ?? 0) === expected.reviewVersion;
}

export const APK_REVIEW_CONFLICT =
  "A newer APK or Admin review revision exists. Reload the match and review it again.";
