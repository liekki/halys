// Blueprint -> stats, validation, and the combat profile the solver consumes.
import { DIE_COLOURS, noDice, type CombatProfile, type DiceCounts } from '../combat/types';
import { templateFor } from '../data/blueprints';
import { getPart } from '../data/parts';
import { SHIP_SIZE, SHIP_TYPE_NAMES, type Blueprint, type BlueprintTemplate, type ShipPart } from '../data/types';

export interface BlueprintStats {
  initiative: number;
  computer: number;
  shield: number;
  hull: number;
  /** Damage removed after each engagement round. */
  repair: number;
  movement: number;
  energyProduced: number;
  energyUsed: number;
  cannons: DiceCounts;
  missiles: DiceCounts;
  /** Rift dice. */
  rift: number;
}

export function partsOf(bp: Blueprint, template: BlueprintTemplate): ShipPart[] {
  return [...bp.slots, ...template.extras, ...bp.outside].filter((x): x is string => !!x).map(getPart);
}

export function requireTemplate(bp: Blueprint): BlueprintTemplate {
  const t = templateFor(bp.species, bp.shipType);
  if (!t) throw new Error(`No ${bp.shipType} blueprint for species ${bp.species}`);
  return t;
}

export function computeStats(bp: Blueprint): BlueprintStats {
  const template = requireTemplate(bp);
  const parts = partsOf(bp, template);
  const s: BlueprintStats = {
    initiative: template.base.initiative,
    computer: template.base.computer ?? 0,
    shield: 0,
    hull: template.base.hull ?? 0,
    repair: 0,
    movement: 0,
    energyProduced: template.base.energy ?? 0,
    energyUsed: 0,
    cannons: noDice(),
    missiles: noDice(),
    rift: 0,
  };
  for (const p of parts) {
    s.initiative += p.initiative;
    s.computer += p.computer;
    s.shield += p.shield;
    s.hull += p.hull;
    s.repair = Math.max(s.repair, p.repair ?? 0); // one Damage Cube per ship, however many parts
    s.movement += p.drive;
    if (p.energy > 0) s.energyProduced += p.energy;
    else s.energyUsed -= p.energy;
    s.rift += p.rift ?? 0;
    for (const d of p.dice) (d.kind === 'cannon' ? s.cannons : s.missiles)[d.colour] += d.count;
  }
  return s;
}

export const isShortOfEnergy = (s: BlueprintStats) => s.energyUsed > s.energyProduced;

/** Whether a part uses energy the ship wouldn't have with that part in the given slot. */
export function lacksEnergyFor(bp: Blueprint, slot: number, id: string): boolean {
  if (getPart(id).energy >= 0) return false;
  return isShortOfEnergy(computeStats({ ...bp, slots: bp.slots.map((x, i) => (i === slot ? id : x)) }));
}

export function validate(bp: Blueprint): string[] {
  const template = requireTemplate(bp);
  const errors: string[] = [];
  const stats = computeStats(bp);
  if (bp.slots.length !== template.slots.length) {
    errors.push(`${SHIP_TYPE_NAMES[bp.shipType]} has ${template.slots.length} slots, blueprint uses ${bp.slots.length}.`);
  }
  if (isShortOfEnergy(stats)) {
    errors.push(`Energy: uses ${stats.energyUsed} but produces only ${stats.energyProduced}.`);
  }
  const parts = partsOf(bp, template);
  const drives = parts.filter((p) => p.isDrive);
  if (!template.allowsDrives && drives.length > 0) {
    errors.push(`${SHIP_TYPE_NAMES[bp.shipType]} cannot take Drive parts.`);
  }
  if (template.requiresDrive && drives.length === 0) {
    errors.push(`${SHIP_TYPE_NAMES[bp.shipType]} needs at least one Drive.`);
  }
  const misplaced = bp.outside.filter((id) => id !== 'muon_source');
  if (misplaced.length > 0) errors.push('Only Muon Source may be placed outside the grid.');
  return errors;
}

export function toProfile(bp: Blueprint): CombatProfile {
  const s = computeStats(bp);
  return {
    label: bp.name,
    size: SHIP_SIZE[bp.shipType],
    hull: s.hull,
    shield: s.shield,
    computer: s.computer,
    initiative: s.initiative,
    cannons: s.cannons,
    missiles: s.missiles,
    ...(s.rift ? { rift: s.rift } : {}),
    ...(s.repair ? { repair: s.repair } : {}),
  };
}

export function newBlueprint(species: string, shipType: Blueprint['shipType'], name?: string): Blueprint {
  const t = templateFor(species, shipType);
  if (!t) throw new Error(`No ${shipType} blueprint for species ${species}`);
  return {
    id: Math.random().toString(36).slice(2, 10),
    name: name ?? SHIP_TYPE_NAMES[shipType],
    species,
    shipType,
    slots: t.slots.slice(),
    outside: [],
  };
}

export function describeDice(d: DiceCounts): string {
  return DIE_COLOURS.filter((c) => d[c] > 0)
    .map((c) => `${d[c]}× ${c}`)
    .join(', ');
}
