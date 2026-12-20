// Exact dice maths.
//
// A die result only matters through which targets it can hit. A face of 1 always misses, a 6
// always hits, and faces 2-5 hit a target with shield s when face + computer - s >= 6.
// Given the distinct shield values of the living targets, every die collapses to a
// "category": the index of the largest shield threshold it can beat (or MISS).

export const MISS = -1;

/**
 * Probability of each category for one die.
 * `thresholds` are the distinct target shields, ascending. Category i means the die beats
 * thresholds[0..i]. Returns an array of length thresholds.length + 1 where index 0 is MISS
 * and index i+1 is category i.
 */
export function categoryProbabilities(computer: number, thresholds: number[]): number[] {
  const probs = new Array(thresholds.length + 1).fill(0);
  for (let face = 1; face <= 6; face++) {
    probs[faceCategory(face, computer, thresholds) + 1] += 1 / 6;
  }
  return probs;
}

export function faceCategory(face: number, computer: number, thresholds: number[]): number {
  if (face === 1) return MISS;
  let best = MISS;
  for (let i = 0; i < thresholds.length; i++) {
    if (face === 6 || face + computer - thresholds[i] >= 6) best = i;
  }
  return best;
}

/** All ways to put n identical dice into k categories, with their multinomial probability. */
export function compositions(n: number, probs: number[]): { counts: number[]; p: number }[] {
  const k = probs.length;
  if (k === 0) return [{ counts: [], p: 1 }];
  const logFact = logFactorials(n);
  if (k === 2) {
    const p0 = probs[0];
    const p1 = probs[1];
    if (p0 === 0) return p1 > 0 ? [{ counts: [0, n], p: 1 }] : [];
    if (p1 === 0) return [{ counts: [n, 0], p: 1 }];
    const lp0 = Math.log(p0);
    const lp1 = Math.log(p1);
    const lfN = logFact[n];
    const out: { counts: number[]; p: number }[] = new Array(n + 1);
    for (let c = 0; c <= n; c++) {
      const r = n - c;
      out[c] = { counts: [c, r], p: Math.exp(lfN - logFact[c] - logFact[r] + c * lp0 + r * lp1) };
    }
    return out;
  }
  const logProbs = new Float64Array(k);
  for (let j = 0; j < k; j++) logProbs[j] = probs[j] > 0 ? Math.log(probs[j]) : -Infinity;
  const out: { counts: number[]; p: number }[] = [];
  const counts = new Array(k).fill(0);
  const rec = (i: number, left: number, logp: number) => {
    if (i === k - 1) {
      if (left > 0 && probs[i] === 0) return;
      counts[i] = left;
      const lp = left > 0 ? logp + left * logProbs[i] - logFact[left] : logp;
      out.push({ counts: counts.slice(), p: Math.exp(lp) });
      return;
    }
    if (probs[i] === 0) {
      counts[i] = 0;
      rec(i + 1, left, logp);
      return;
    }
    const lpi = logProbs[i];
    for (let c = 0; c <= left; c++) {
      counts[i] = c;
      rec(i + 1, left - c, c > 0 ? logp + c * lpi - logFact[c] : logp);
    }
  };
  rec(0, n, logFact[n]);
  return out;
}

const factCache: number[] = [0];
function logFactorials(n: number): number[] {
  while (factCache.length <= n) {
    const i = factCache.length;
    factCache.push(factCache[i - 1] + Math.log(i));
  }
  return factCache;
}
