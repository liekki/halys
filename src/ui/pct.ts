/** Rounding in the solver can leave a hair below 0: shown as 0, not −0. */
export const pct = (p: number) => (Math.max(0, p) * 100).toFixed(p > 0.9995 || p < 0.0005 ? 2 : p > 0.995 || p < 0.005 ? 1 : 0) + '%';
