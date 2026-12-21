import { DIE_COLOURS, noDice, type CombatProfile, type DieColour } from '../combat/types';
import { PART_BY_ID } from './parts';
import type { ShipPart } from './types';

// Neutral blueprint tiles: Rules p. 19 (tile images). Neutrals always defend.

export interface Neutral {
  id: string;
  name: string;
  profile: CombatProfile;
  source: string;
}

const SRC = 'Rules p. 19 (tile image)';

function neutral(id: string, name: string, size: number, p: Partial<CombatProfile>): Neutral {
  return {
    id,
    name,
    source: SRC,
    profile: {
      label: name,
      size,
      hull: 0,
      shield: 0,
      computer: 0,
      initiative: 0,
      cannons: noDice(),
      missiles: noDice(),
      ...p,
    },
  };
}

export const NEUTRALS: Neutral[] = [
  neutral('ancient', 'Ancient', 2, {
    cannons: { ...noDice(), yellow: 2 },
    computer: 1,
    hull: 1,
    initiative: 2,
  }),
  neutral('ancient_adv', 'Ancient (advanced)', 2, {
    cannons: { ...noDice(), orange: 1 },
    computer: 1,
    hull: 2,
    initiative: 1,
  }),
  neutral('guardian', 'Guardian', 4, {
    cannons: { ...noDice(), yellow: 3 },
    computer: 2,
    hull: 2,
    initiative: 3,
  }),
  neutral('guardian_adv', 'Guardian (advanced)', 4, {
    cannons: { ...noDice(), red: 1 },
    missiles: { ...noDice(), orange: 2 },
    computer: 1,
    hull: 3,
    initiative: 1,
  }),
  neutral('gcds', 'GCDS', 6, {
    cannons: { ...noDice(), yellow: 4 },
    computer: 2,
    hull: 7,
    initiative: 0,
  }),
  neutral('gcds_adv', 'GCDS (advanced)', 6, {
    cannons: { ...noDice(), red: 1 },
    missiles: { ...noDice(), yellow: 4 },
    computer: 2,
    hull: 3,
    initiative: 2,
  }),
];

const CANNON: Record<DieColour, string> = { yellow: 'ion_cannon', orange: 'plasma_cannon', blue: 'soliton_cannon', red: 'antimatter_cannon' };
const MISSILE: Partial<Record<DieColour, string>> = { orange: 'plasma_missile', yellow: 'flux_missile' };

/**
 * A neutral tile drawn as a blueprint: one cannon part per die (the matching player part), missiles
 * two dice to a tile, then one computer module and one hull module with the tile's totals. Neutrals
 * use no energy and their initiative is printed on the tile, so these parts carry neither.
 */
export function neutralParts(n: Neutral): ShipPart[] {
  const p = n.profile;
  const bare = (base: ShipPart, extra: Partial<ShipPart> = {}): ShipPart => ({ ...base, energy: 0, initiative: 0, tech: null, ...extra });
  const out: ShipPart[] = [];
  for (const c of DIE_COLOURS) for (let i = 0; i < p.cannons[c]; i++) out.push(bare(PART_BY_ID[CANNON[c]], { id: `${n.id}_cannon_${c}${i}` }));
  for (const c of DIE_COLOURS)
    for (let left = p.missiles[c], i = 0; left > 0; left -= 2, i++) {
      const base = PART_BY_ID[MISSILE[c] ?? 'plasma_missile'];
      out.push(bare(base, { id: `${n.id}_missile_${c}${i}`, name: 'Missiles', dice: [{ colour: c, count: Math.min(2, left), kind: 'missile' }] }));
    }
  const module = (key: string, name: string, extra: Partial<ShipPart>) => bare(PART_BY_ID.hull, { id: `${n.id}_${key}`, name, hull: 0, computer: 0, shield: 0, ...extra });
  if (p.computer) out.push(module('computer', 'Computer', { computer: p.computer }));
  if (p.shield) out.push(module('shield', 'Shield', { shield: p.shield }));
  if (p.hull) out.push(module('hull', 'Hull', { hull: p.hull }));
  return out;
}

/** Where each of `neutralParts`' tiles sits, in tile units: `x` may be fractional (rows are centred). */
export interface NeutralCell {
  part: ShipPart;
  x: number;
  y: number;
}

/**
 * The tile's printed arrangement (Ancient, Guardian and GCDS tile images): cannon dice in rows of
 * two; the computer joins the last dice row (between two dice, or beside a lone one), or gets its own
 * row under a single full row; the hull alone on a row at the bottom. Missiles (advanced tiles, no
 * printed reference) go on their own row on top. Rows are centred on the widest.
 */
export function neutralLayout(n: Neutral): NeutralCell[] {
  const parts = neutralParts(n);
  const kind = (p: ShipPart) => (p.dice.some((d) => d.kind === 'missile') ? 'missile' : p.dice.length ? 'cannon' : p.name);
  const missiles = parts.filter((p) => kind(p) === 'missile');
  const cannons = parts.filter((p) => kind(p) === 'cannon');
  const computer = parts.find((p) => p.name === 'Computer');
  const others = parts.filter((p) => kind(p) === 'Shield');
  const hull = parts.find((p) => p.name === 'Hull');
  const rows: ShipPart[][] = [];
  if (missiles.length) rows.push(missiles);
  const dice: ShipPart[][] = [];
  for (let i = 0; i < cannons.length; i += 2) dice.push(cannons.slice(i, i + 2));
  if (computer) {
    const last = dice[dice.length - 1];
    if (!last || (dice.length === 1 && last.length === 2)) dice.push([computer]);
    else if (last.length === 2) last.splice(1, 0, computer);
    else last.push(computer);
  }
  rows.push(...dice);
  if (others.length) rows.push(others);
  if (hull) rows.push([hull]);
  const wide = Math.max(...rows.map((r) => r.length));
  return rows.flatMap((r, y) => r.map((part, i) => ({ part, x: (wide - r.length) / 2 + i, y })));
}
