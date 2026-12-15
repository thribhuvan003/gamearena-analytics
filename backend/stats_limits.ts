// stats_limits.ts: every limit of the /stats preview (experimental), in one place and with no imports so client components can read them; LOW_FPS must match proposals/stats_rules/stats.py, which counts it into the preview table.

export const LOW_FPS = 30;              // a reading below this is low
export const MIN_READINGS = 30;         // a connection is judged with this many FPS readings: about one a second, so 30 s of video
export const LOW_SHARE = 0.25;          // low FPS when this share of its readings are low...
export const LOW_RUN = 30;              // ...or this many come in a row
export const MIN_GROUP = 30;            // a day, pair or period with fewer judged connections is greyed: 3 of 5 is 60% and says nothing
export const PERIOD_DAYS = 21;          // the default period: the latest 3 weeks with data, compared with the 3 weeks before
export const WORST = 0.1;               // "worst 10%": the 10th percentile of FPS, the 90th of latency
export const CONFIDENCE_Z = 1.96;       // a pair is "above average" when even the low end of its 95% range is above the overall rate

// Where the mean-FPS ranges start; a steady 60 FPS stream averages about 59.7, so the top range starts at 55.
export const FPS_EDGES = [20, 30, 45, 55];
export type FpsRange = `fps_${string}`;
export const FPS_RANGES = [undefined, ...FPS_EDGES].map((low, i) => {
  const high = FPS_EDGES.at(i);
  return { fact: (low === undefined ? `fps_under_${high}` : `fps_${low}_${high ?? "up"}`) as FpsRange, low, high };
});
