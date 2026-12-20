// Enumerating every distinct way to assign hitting dice to target ships.

/** Living ships of one group: damage values sorted descending. */
export type GroupDamage = number[];

export interface TargetGroup {
  hull: number;
  shield: number;
  size: number;
}

export interface Hit {
  damage: number;
  /** Highest target shield this die beats. */
  maxShield: number;
}

/**
 * Returns all distinct enemy states reachable by assigning each hit to a target it can hit.
 * A hit that has no possible target is wasted. Hits are never wasted when a target exists:
 * more damage on the enemy is never worse for the shooter.
 */
export function enumerateAssignments(
  targets: TargetGroup[],
  start: GroupDamage[],
  hits: Hit[],
): GroupDamage[][] {
  const sorted = hits.slice().sort((a, b) => b.damage - a.damage || a.maxShield - b.maxShield);
  const results = new Map<string, GroupDamage[]>();
  const seen = new Set<string>();

  const rec = (i: number, state: GroupDamage[]) => {
    const key = keyOf(state);
    if (i === sorted.length) {
      if (!results.has(key)) results.set(key, state);
      return;
    }
    const memoKey = i + '#' + key;
    if (seen.has(memoKey)) return;
    seen.add(memoKey);

    const hit = sorted[i];
    let assigned = false;
    for (let g = 0; g < targets.length; g++) {
      if (targets[g].shield > hit.maxShield) continue;
      const ships = state[g];
      let prev = -1;
      for (let s = 0; s < ships.length; s++) {
        if (ships[s] === prev) continue; // identical ships are interchangeable
        prev = ships[s];
        assigned = true;
        rec(i + 1, applyDamage(state, g, s, hit.damage, targets[g].hull));
      }
    }
    if (!assigned) rec(i + 1, state);
  };

  rec(0, start.map((g) => g.slice()));
  return [...results.values()];
}

export function applyDamage(
  state: GroupDamage[],
  group: number,
  shipIndex: number,
  damage: number,
  hull: number,
): GroupDamage[] {
  const next = state.slice();
  const ships = state[group].slice();
  const d = ships[shipIndex] + damage;
  ships.splice(shipIndex, 1);
  if (d <= hull) {
    let k = 0;
    while (k < ships.length && ships[k] >= d) k++;
    ships.splice(k, 0, d);
  }
  next[group] = ships;
  return next;
}

export function keyOf(state: GroupDamage[]): string {
  return state.map((g) => g.join(',')).join('/');
}

/**
 * Neutral targeting rule (rulebook p. 19): destroy ships from largest to smallest; if none can
 * be destroyed, inflict as much damage as possible, largest to smallest. Returns the results
 * that rank best under that rule (ties are broken later by the caller).
 */
export function neutralBest(
  targets: TargetGroup[],
  start: GroupDamage[],
  results: GroupDamage[][],
): GroupDamage[][] {
  const sizes = [...new Set(targets.map((t) => t.size))].sort((a, b) => b - a);
  const score = (state: GroupDamage[]): number[] => {
    const kills = sizes.map(() => 0);
    const damage = sizes.map(() => 0);
    targets.forEach((t, g) => {
      const si = sizes.indexOf(t.size);
      kills[si] += start[g].length - state[g].length;
      damage[si] += state[g].reduce((a, b) => a + b, 0);
    });
    return [...kills, ...damage];
  };
  let best: GroupDamage[][] = [];
  let bestScore: number[] | null = null;
  for (const r of results) {
    const s = score(r);
    const cmp = bestScore ? compareLex(s, bestScore) : 1;
    if (cmp > 0) {
      best = [r];
      bestScore = s;
    } else if (cmp === 0) {
      best.push(r);
    }
  }
  return best;
}

function compareLex(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
