// One side's positions, sorted into classes that differ only in damage that can be repaired. A block of the
// repair solver is a class of each side.
import { buildFlatGroup, SideCodec, type FlatGroup, type SideIdx } from './state';
import type { CombatProfile, Side } from './types';

export interface SideParts {
  codec: SideCodec;
  /** Every change that can't be repaired leads to an earlier class. */
  classes: number[][];
  classOf: Int32Array;
  /** Index of a position within its class. */
  place: Int32Array;
  /** The position after every living ship has repaired. */
  healed: Int32Array;
}

/** One side's groups. At most `maxDamaged` ships of each are damaged. */
export function repairGroups(
  side: Side,
  s: SideIdx,
  damagesTo: (s: SideIdx, p: CombatProfile) => number[],
  repairOf: (p: CombatProfile) => number,
  maxDamaged = Infinity,
  withDominance = true,
): FlatGroup[] {
  return side.groups.flatMap((g, i) =>
    g.count > 0 ? [buildFlatGroup(s, i, g.profile, g.count, damagesTo(s, g.profile), repairOf(g.profile), maxDamaged, withDominance)] : [],
  );
}

export function partSide(
  side: Side,
  s: SideIdx,
  damagesTo: (s: SideIdx, p: CombatProfile) => number[],
  repairOf: (p: CombatProfile) => number,
  maxDamaged = Infinity,
): SideParts {
  const groups = repairGroups(side, s, damagesTo, repairOf, maxDamaged);
  const codec = new SideCodec(groups);
  const healedRank = groups.map((g) => {
    const repair = repairOf(g.profile);
    return g.multisets.map((ships, r) => (repair === 0 ? r : g.rank.get(ships.map((d) => Math.max(0, d - repair)).join(','))!));
  });

  const healed = new Int32Array(codec.size);
  const byKey = new Map<string, { members: number[]; hp: number }>();
  for (let idx = 0; idx < codec.size; idx++) {
    let to = 0;
    // Hit points left, counting ships that repair as whole: they only lose them for good when destroyed.
    let hp = 0;
    const key: number[] = [];
    groups.forEach((g, i) => {
      const r = codec.rankOf(idx, i);
      to += healedRank[i][r] * codec.radix[i];
      const repairs = repairOf(g.profile) > 0;
      key.push(repairs ? g.rankAlive[r] : r);
      hp += g.rankAlive[r] * (g.profile.hull + 1) - (repairs ? 0 : g.rankDmgSum[r]);
    });
    healed[idx] = to;
    const k = key.join(',');
    const c = byKey.get(k);
    if (c) c.members.push(idx);
    else byKey.set(k, { members: [idx], hp });
  }
  const classes = [...byKey.values()].sort((a, b) => a.hp - b.hp).map((c) => c.members);
  const classOf = new Int32Array(codec.size);
  const place = new Int32Array(codec.size);
  classes.forEach((members, c) =>
    members.forEach((idx, i) => {
      classOf[idx] = c;
      place[idx] = i;
    }),
  );
  return { codec, classes, classOf, place, healed };
}
