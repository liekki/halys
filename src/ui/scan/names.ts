// How the scanner's messages name a species' blueprint.
import { SPECIES } from '../../data/blueprints';

const SHORT: Record<string, string> = { terran: 'Terran', eridani: 'Eridani', hydran: 'Hydran', draco: 'Draco', exiles: 'Exiles', rho_indi: 'Rho Indi', magellan: 'Magellan', lyra: 'Lyra' };
export const shortName = (id: string) => SHORT[id] ?? SPECIES.find((s) => s.id === id)?.name ?? id;
export const article = (name: string) => (/^[AEIOU]/.test(name) ? 'an' : 'a');
/** "an Orion Hegemony blueprint" */
export const aBlueprintOf = (id: string) => `${article(shortName(id))} ${shortName(id)} blueprint`;
export const capital = (s: string) => s[0].toUpperCase() + s.slice(1);
