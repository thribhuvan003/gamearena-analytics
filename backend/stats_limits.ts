// stats_limits.ts: the limits of the /stats preview (experimental), with no imports so client components can read them; LOW_FPS and MAX_GAP_SECONDS must match proposals/stats_rules/stats.py (LOW_FPS, MAX_GAP_MS), which counts them into the preview table.

export const LOW_FPS = 30;              // a reading below this is low
export const MAX_GAP_SECONDS = 2;       // a longer pause between readings is a gap
export const MIN_READINGS = 30;         // fewer readings say nothing about a connection
export const LOW_SHARE = 0.25;          // low FPS when this share of its readings are low...
export const LOW_RUN = 30;              // ...or this many come in a row
export const MIN_GROUP = 30;            // a group or week with fewer connections is not shown: 3 of 5 is 60% and says nothing
export const ENDS_EARLY_SECONDS = 15;   // stats that stop this long before the disconnect miss the end

// Where the mean-FPS ranges start; a steady 60 FPS stream averages about 59.7, so the top range starts at 55.
export const FPS_EDGES = [20, 30, 45, 55];
export type FpsRange = `fps_${string}`;
export const FPS_RANGES = [undefined, ...FPS_EDGES].map((low, i) => {
  const high = FPS_EDGES.at(i);
  return { fact: (low === undefined ? `fps_under_${high}` : `fps_${low}_${high ?? "up"}`) as FpsRange, low, high };
});
