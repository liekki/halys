import { noDice, type CombatProfile } from '../combat/types';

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
