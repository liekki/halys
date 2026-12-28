/** Certain either way, give or take the solver's rounding, which can also leave a hair below 0. */
const HAIR = 1e-9;

/** Decimals only near the ends, where they tell a long shot from none: a plain 0% or 100% is certain, 0.00% only nearly so. */
export const pct = (p: number) => {
  if (p < HAIR) return '0%';
  if (p > 1 - HAIR) return '100%';
  return (p * 100).toFixed(p > 0.9995 || p < 0.0005 ? 2 : p > 0.995 || p < 0.005 ? 1 : 0) + '%';
};
