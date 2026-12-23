// The solver's input. It knows nothing about ship parts, species or blueprints.

export type DieColour = 'yellow' | 'orange' | 'blue' | 'red';
export const DIE_COLOURS: DieColour[] = ['yellow', 'orange', 'blue', 'red'];
export const DIE_DAMAGE: Record<DieColour, number> = { yellow: 1, orange: 2, blue: 3, red: 4 };

export type DiceCounts = Record<DieColour, number>;
export const noDice = (): DiceCounts => ({ yellow: 0, orange: 0, blue: 0, red: 0 });

export interface CombatProfile {
  label: string;
  /** Targeting rank used by neutral ships: larger = bigger ship. */
  size: number;
  /** A ship is destroyed when its damage exceeds its hull. */
  hull: number;
  shield: number;
  computer: number;
  initiative: number;
  /** Dice per ship. */
  cannons: DiceCounts;
  missiles: DiceCounts;
  /** Rift dice per ship (Rift Cannon expansion): fired with the cannons, ignoring computers and shields. */
  rift?: number;
  /** Damage each living ship removes after every engagement round (Morph Shield). */
  repair?: number;
}

export interface Group {
  profile: CombatProfile;
  count: number;
}

export interface Side {
  groups: Group[];
  /** Neutral ships (Ancients, Guardians, GCDS) assign hits by the fixed rulebook rule. */
  isNeutral: boolean;
  /** Antimatter Splitter: red-die damage may be split freely over targets. */
  antimatterSplitter?: boolean;
  /** Enlightened of Lyra: unused Colony Ships, each may reroll one own die. */
  rerolls?: number;
}

export interface Battle {
  attacker: Side;
  defender: Side;
}

export interface SurvivorOutcome {
  /** 'draw': both fleets destroyed (possible with Rift weapons). */
  winner: 'attacker' | 'defender' | 'draw';
  /** Surviving ship count per group, in the same order as the side's groups. */
  survivors: number[];
  probability: number;
}

export interface ApproximateMeta {
  /** Number of Monte Carlo trials evaluated. */
  samples: number;
  /** Half-width of the 95% confidence interval on attackerWin (probability units, 0..1). */
  margin95: number;
  /** Number of exact states pre-solved in the Rao-Blackwellized endgame table. */
  exactEndgameStates: number;
}

/** One group in the activation order: its side (0 = attacker) and its index in that side's group list. */
export interface GroupSlot {
  side: 0 | 1;
  index: number;
}

export interface ActivationOrder {
  missiles: GroupSlot[];
  cannons: GroupSlot[];
}

export interface BattleResult {
  attackerWin: number;
  defenderWin: number;
  outcomes: SurvivorOutcome[];
  states: number;
  /** Order of activation used (labels), engagement rounds. */
  firingOrder: string[];
  /** The same order as data, missiles included. Absent on estimates. */
  order?: ActivationOrder;
  /** Present when the battle exceeded the exact state limit and used the hybrid MC fallback. */
  approximate?: ApproximateMeta;
}

export class TooLargeError extends Error {
  constructor(limit: number) {
    super(`Battle too large to solve exactly (more than ${limit.toLocaleString()} states).`);
  }
}
