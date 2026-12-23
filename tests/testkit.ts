import { noDice, type BattleResult, type CombatProfile, type DiceCounts, type SampledMeta } from '../src/combat/types';

export function ship(p: Partial<Omit<CombatProfile, 'cannons' | 'missiles'>> & {
  cannons?: Partial<DiceCounts>;
  missiles?: Partial<DiceCounts>;
}): CombatProfile {
  return {
    label: p.label ?? 'ship',
    size: p.size ?? 2,
    hull: p.hull ?? 0,
    shield: p.shield ?? 0,
    computer: p.computer ?? 0,
    initiative: p.initiative ?? 0,
    cannons: { ...noDice(), ...(p.cannons ?? {}) },
    missiles: { ...noDice(), ...(p.missiles ?? {}) },
  };
}

export const ion = (extra: Parameters<typeof ship>[0] = {}) => ship({ cannons: { yellow: 1 }, ...extra });

/** How a sampled result was sampled. */
export function sampled(r: BattleResult): SampledMeta {
  if (r.approximate?.method !== 'sampled') throw new Error('Not sampled');
  return r.approximate;
}
