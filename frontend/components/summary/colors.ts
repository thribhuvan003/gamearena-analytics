// colors.ts: the summary page's chart colours: soft steel blue for all data, one meaning each. Used by the summary cards and TrendChart.tsx.
// The selected tab's blue is --accent in globals.css, the good and bad colours are --ok-bar and --bad-bar.

export const ERROR = "#dc6464";       // only in Overview: with an error and no video
export const CURVE = "#7499b8";       // the curve in Daily errors
export const BAR = "#547fa5";         // the biggest duration group; in Overview: the error came after video started
export const BAR_LIGHT = "#91b0cc";   // the other duration groups; in Overview: the error came before video started

// The heatmaps (Daily errors, Affected devices), from few errors to the most. color = the text on it, readable on each.
export const BLUES = [
  { background: "#edf3f8", color: "#1d1d1f" }, { background: "#dfeaf2", color: "#1d1d1f" }, { background: "#c3d5e5", color: "#1d1d1f" },
  { background: "#acc5d9", color: "#1d1d1f" }, { background: "#91b0cc", color: "#1d1d1f" }, { background: "#7499b8", color: "#1d1d1f" },
  { background: "#547fa5", color: "#000" },   // black reads better on it than white
];

export function blueFor(value: number, highest: number, steps: number[]) {   // The blue of a value above 0; steps = up to which share of the highest value each of BLUES goes. Called by DailyErrors.tsx and ErrorMatrix.tsx
  return BLUES[steps.findIndex((step) => value / highest <= step)];
}
