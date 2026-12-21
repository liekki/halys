import type { BlueprintTemplate, ShipType, Species } from './types';

// Species list and species modifiers: Rules pp. 26-27, Outcasts and Seekers species pack rules.
// Slot layouts are only printed on the species boards. The Terran, Eridani and Planta boards are
// checked against scans of the printed boards (TTS mod art, resources/reference/tts-eclipse/art/
// player_board_{0,1,2}.jpg); the other species use the standard layout plus their rules modifiers.

export const SPECIES: Species[] = [
  { id: 'terran', name: 'Terrans', expansion: 'base', source: 'Terran species board (scan)' },
  { id: 'eridani', name: 'Eridani Empire', expansion: 'base', note: '+1 energy on Interceptor, Cruiser, Dreadnought.', source: 'Rules p. 26' },
  { id: 'hydran', name: 'Hydran Progress', expansion: 'base', source: 'Rules p. 26' },
  { id: 'planta', name: 'Planta', expansion: 'base', note: 'Extra computer and energy, one fewer slot, reduced initiative.', source: 'Planta species board (scan)' },
  { id: 'draco', name: 'Descendants of Draco', expansion: 'base', source: 'Rules p. 27' },
  { id: 'mechanema', name: 'Mechanema', expansion: 'base', source: 'Rules p. 27' },
  { id: 'orion', name: 'Orion Hegemony', expansion: 'base', note: '+1 initiative on every ship; +1/+2/+3 energy on Interceptor/Cruiser/Dreadnought.', source: 'Rules p. 27 (modifiers); initiative values unverified' },
  { id: 'exiles', name: 'The Exiles', expansion: 'outcasts', note: 'Orbitals with Exiles population are ships. No Starbases.', source: 'Outcasts rules p. 1' },
  { id: 'rho_indi', name: 'Rho Indi Syndicate', expansion: 'outcasts', note: 'Built-in Gauss Shield; no Dreadnoughts; higher Interceptor/Cruiser initiative.', source: 'Outcasts rules p. 2' },
  { id: 'magellan', name: 'Wardens of Magellan', expansion: 'seekers', source: 'Seekers rules p. 1' },
  { id: 'lyra', name: 'Enlightened of Lyra', expansion: 'seekers', note: 'May flip unused Colony Ships to reroll own dice (set rerolls in battle setup).', source: 'Seekers rules p. 2' },
];

/** No blueprint changes in the species rules: the standard blueprints (as on the Terran board scan). */
const STD_RULES = (where: string) => `${where}: no blueprint changes; standard blueprints (Terran board scan)`;
const BOARD_SCAN = (who: string) => `${who} species board (scan)`;

interface Mods {
  initiative?: Partial<Record<ShipType, number>>;
  energy?: Partial<Record<ShipType, number>>;
  computer?: Partial<Record<ShipType, number>>;
  extras?: Partial<Record<ShipType, string[]>>;
  /** Per ship, the slot the species board lacks: the empty one (null) or the part printed in it. */
  drop?: Partial<Record<ShipType, string | null>>;
  /** Per ship, the part the species board prints in the standard empty slot. */
  fill?: Partial<Record<ShipType, string>>;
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
    const fill = mods.fill?.[shipType];
    if (fill) slots[slots.indexOf(null)] = fill;
    const drop = mods.drop?.[shipType];
    if (drop !== undefined) {
      const i = slots.indexOf(drop);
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
      source: mods.source ?? 'unverified (standard board layout)',
    });
  }
  if (mods.orbital) {
    out.push({
      species,
      shipType: 'orbital',
      slots: ['hull', 'ion_turret_exile', 'electron_computer'],
      extras: [],
      base: { initiative: 0, energy: 4, hull: 2 },
      allowsDrives: false,
      requiresDrive: false,
      source: 'Outcasts rules p. 1 (Orbital blueprint)',
    });
  }
  return out;
}

export const TEMPLATES: BlueprintTemplate[] = [
  ...build('terran', { source: BOARD_SCAN('Terran') }),
  ...build('eridani', { energy: { interceptor: 1, cruiser: 1, dreadnought: 1 }, source: BOARD_SCAN('Eridani') }),
  ...build('hydran', { source: STD_RULES('Rules p. 26') }),
  ...build('planta', {
    drop: { interceptor: null, cruiser: 'electron_computer', dreadnought: 'electron_computer', starbase: null },
    computer: { interceptor: 1, cruiser: 1, dreadnought: 1, starbase: 1 },
    energy: { interceptor: 2, cruiser: 2, dreadnought: 2, starbase: 5 },
    initiative: { interceptor: 0, cruiser: 0, dreadnought: 0, starbase: 2 },
    source: BOARD_SCAN('Planta'),
  }),
  ...build('draco', { source: STD_RULES('Rules p. 27') }),
  ...build('mechanema', { source: STD_RULES('Rules p. 27') }),
  ...build('orion', {
    initiative: { interceptor: 3, cruiser: 2, dreadnought: 1, starbase: 5 },
    energy: { interceptor: 1, cruiser: 2, dreadnought: 3 },
    source: 'Rules p. 27 (energy; "increased Initiative Bonuses"); values +1 per ship from Luminary, not seen on a board: unverified',
  }),
  ...build('exiles', {
    without: ['starbase'],
    orbital: true,
    fill: { interceptor: 'electron_computer', cruiser: 'electron_computer', dreadnought: 'electron_computer' },
    source: 'Outcasts rules p. 1 (species board picture: Electron Computer in the usual empty slot; agrees with Luminary)',
  }),
  ...build('rho_indi', {
    without: ['dreadnought'],
    initiative: { interceptor: 3, cruiser: 2 },
    extras: { interceptor: ['gauss_shield'], cruiser: ['gauss_shield'], starbase: ['gauss_shield'] },
    source: 'Outcasts rules p. 2 (Gauss Shields; "increased Initiative Bonuses"); initiative 3/2 from Luminary, not readable in the rules picture: unverified',
  }),
  ...build('magellan', { source: STD_RULES('Seekers rules p. 1') }),
  ...build('lyra', { source: STD_RULES('Seekers rules p. 2') }),
];

export function templateFor(species: string, shipType: ShipType): BlueprintTemplate | undefined {
  return TEMPLATES.find((t) => t.species === species && t.shipType === shipType);
}
