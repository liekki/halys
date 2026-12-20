import type { BlueprintTemplate, ShipType, Species } from './types';

// Species list and species modifiers: Rules pp. 26-27, Outcasts and Seekers species pack rules.
// Exact slot layouts are not printed in any rules document (they are on the physical species
// boards). The standard layout below is consistent with the Rho Indi Syndicate boards printed in
// the Outcasts rules, but is otherwise from memory: verify against your boards.

export const SPECIES: Species[] = [
  { id: 'terran', name: 'Terrans', expansion: 'base', source: 'unverified (standard boards)' },
  { id: 'eridani', name: 'Eridani Empire', expansion: 'base', note: '+1 energy on Interceptor, Cruiser, Dreadnought.', source: 'Rules p. 26' },
  { id: 'hydran', name: 'Hydran Progress', expansion: 'base', source: 'Rules p. 26' },
  { id: 'planta', name: 'Planta', expansion: 'base', note: 'Extra computer and energy, one fewer slot, reduced initiative.', source: 'Rules p. 26 (modifiers); slot removed and initiative values unverified' },
  { id: 'draco', name: 'Descendants of Draco', expansion: 'base', source: 'Rules p. 27' },
  { id: 'mechanema', name: 'Mechanema', expansion: 'base', source: 'Rules p. 27' },
  { id: 'orion', name: 'Orion Hegemony', expansion: 'base', note: '+1 initiative on every ship; +1/+2/+3 energy on Interceptor/Cruiser/Dreadnought.', source: 'Rules p. 27 (modifiers); initiative values unverified' },
  { id: 'exiles', name: 'The Exiles', expansion: 'outcasts', note: 'Orbitals with Exiles population are ships. No Starbases.', source: 'Outcasts rules p. 1' },
  { id: 'rho_indi', name: 'Rho Indi Syndicate', expansion: 'outcasts', note: 'Built-in Gauss Shield; no Dreadnoughts; higher Interceptor/Cruiser initiative.', source: 'Outcasts rules p. 2' },
  { id: 'magellan', name: 'Wardens of Magellan', expansion: 'seekers', source: 'Seekers rules p. 1' },
  { id: 'lyra', name: 'Enlightened of Lyra', expansion: 'seekers', note: 'May flip unused Colony Ships to reroll own dice (set rerolls in battle setup).', source: 'Seekers rules p. 2' },
];

const STD = 'unverified (standard board layout)';

interface Mods {
  initiative?: Partial<Record<ShipType, number>>;
  energy?: Partial<Record<ShipType, number>>;
  computer?: Partial<Record<ShipType, number>>;
  extras?: Partial<Record<ShipType, string[]>>;
  dropEmptySlot?: boolean;
  without?: ShipType[];
  orbital?: boolean;
  source?: string;
}

const STANDARD: Record<Exclude<ShipType, 'orbital'>, { slots: (string | null)[]; initiative: number; energy?: number }> = {
  interceptor: { slots: ['ion_cannon', null, 'nuclear_source', 'nuclear_drive'], initiative: 2 },
  cruiser: { slots: ['ion_cannon', 'hull', null, 'nuclear_source', 'electron_computer', 'nuclear_drive'], initiative: 1 },
  dreadnought: {
    slots: ['ion_cannon', 'ion_cannon', 'hull', 'hull', null, 'nuclear_source', 'electron_computer', 'nuclear_drive'],
    initiative: 0,
  },
  starbase: { slots: ['ion_cannon', 'hull', 'hull', 'electron_computer', null], initiative: 4, energy: 3 },
};

function build(species: string, mods: Mods = {}): BlueprintTemplate[] {
  const out: BlueprintTemplate[] = [];
  for (const shipType of Object.keys(STANDARD) as (keyof typeof STANDARD)[]) {
    if (mods.without?.includes(shipType)) continue;
    const std = STANDARD[shipType];
    let slots = std.slots.slice();
    if (mods.dropEmptySlot) {
      const i = slots.indexOf(null);
      if (i >= 0) slots = [...slots.slice(0, i), ...slots.slice(i + 1)];
    }
    const isStarbase = shipType === 'starbase';
    out.push({
      species,
      shipType,
      slots,
      extras: mods.extras?.[shipType] ?? [],
      base: {
        initiative: mods.initiative?.[shipType] ?? std.initiative,
        energy: mods.energy?.[shipType] ?? std.energy,
        computer: mods.computer?.[shipType],
      },
      allowsDrives: !isStarbase,
      requiresDrive: !isStarbase,
      source: mods.source ?? STD,
    });
  }
  if (mods.orbital) {
    out.push({
      species,
      shipType: 'orbital',
      slots: [null, 'electron_computer', 'ion_turret', 'hull'],
      extras: [],
      base: { initiative: 0, energy: 4, hull: 2 },
      allowsDrives: false,
      requiresDrive: false,
      source: 'Outcasts p. 1 (image; the "2" outside the grid read as hull, verify)',
    });
  }
  return out;
}

export const TEMPLATES: BlueprintTemplate[] = [
  ...build('terran'),
  ...build('eridani', { energy: { interceptor: 1, cruiser: 1, dreadnought: 1 }, source: 'Rules p. 26 + ' + STD }),
  ...build('hydran'),
  ...build('planta', {
    dropEmptySlot: true,
    computer: { interceptor: 1, cruiser: 1, dreadnought: 1, starbase: 1 },
    energy: { interceptor: 2, cruiser: 2, dreadnought: 2, starbase: 5 },
    initiative: { interceptor: 1, cruiser: 0, dreadnought: 0, starbase: 3 },
    source: 'Rules p. 26 + unverified (which slot is removed; initiative values)',
  }),
  ...build('draco'),
  ...build('mechanema'),
  ...build('orion', {
    initiative: { interceptor: 3, cruiser: 2, dreadnought: 1, starbase: 5 },
    energy: { interceptor: 1, cruiser: 2, dreadnought: 3 },
    source: 'Rules p. 27 + unverified (initiative values)',
  }),
  ...build('exiles', { without: ['starbase'], orbital: true }),
  ...build('rho_indi', {
    without: ['dreadnought'],
    initiative: { interceptor: 3, cruiser: 2 },
    extras: { interceptor: ['gauss_shield'], cruiser: ['gauss_shield'], starbase: ['gauss_shield'] },
    source: 'Outcasts p. 2 (board image)',
  }),
  ...build('magellan'),
  ...build('lyra'),
];

export function templateFor(species: string, shipType: ShipType): BlueprintTemplate | undefined {
  return TEMPLATES.find((t) => t.species === species && t.shipType === shipType);
}
