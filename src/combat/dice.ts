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
  const out: { counts: number[]; p: number }[] = [];
  const counts = new Array(k).fill(0);
  const logFact = logFactorials(n);
  const rec = (i: number, left: number) => {
    if (i === k - 1) {
      counts[i] = left;
      let logp = logFact[n];
      for (let j = 0; j < k; j++) {
        if (counts[j] === 0) continue;
        if (probs[j] === 0) return;
        logp += counts[j] * Math.log(probs[j]) - logFact[counts[j]];
      }
      out.push({ counts: counts.slice(), p: Math.exp(logp) });
      return;
    }
    for (let c = 0; c <= left; c++) {
      counts[i] = c;
      rec(i + 1, left - c);
    }
  };
  if (k === 0) return [{ counts: [], p: 1 }];
  rec(0, n);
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
