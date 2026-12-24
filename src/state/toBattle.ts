// BattleState -> the solver's input, plus what the UI shows for each group.
import { computeStats, isShortOfEnergy, toProfile } from '../blueprint/stats';
import type { Battle, CombatProfile, Side } from '../combat/types';
import { SPECIES } from '../data/blueprints';
import { NEUTRALS } from '../data/neutrals';
import { SHIP_TYPE_NAMES } from '../data/types';
import { groupsOf, sideOf, type BattleState, type GroupRef, type NeutralSide, type PlayerShip, type PlayerSide, type SideId } from './battle';

export interface GroupInfo {
  ref: GroupRef;
  count: number;
  /** Singular display name: "Interceptor", "Ancient (advanced)". */
  name: string;
  /** "8× Interceptors". */
  label: string;
  /** Model to show: a ship type (Terran), "species-type", or a neutral base id. */
  model: string;
  profile: CombatProfile;
  neutral: boolean;
  /** False when its parts use more energy than it makes: it stays on the field but sits out the battle. */
  powered: boolean;
}

/** The model to show for a group: its key is a ship type, or a neutral's id when `species` is null. */
export function modelOf(species: string | null, key: string): string {
  if (species === null) return key.replace(/_adv$/, '');
  return species === 'terran' ? key : `${species}-${key}`;
}

const PLURAL: Record<string, string> = { GCDS: 'GCDS' };
export function plural(name: string, n: number): string {
  if (n === 1) return name;
  const m = /^(\S+)(.*)$/.exec(name)!;
  return (PLURAL[m[1]] ?? m[1] + 's') + m[2];
}

/** Who a fleet belongs to: a species, or "Neutrals". */
export const fleetName = (sd: PlayerSide | NeutralSide) => (sd.kind === 'neutral' ? 'Neutrals' : SPECIES.find((x) => x.id === sd.species)!.name);

export function groupInfos(s: BattleState, side: SideId): GroupInfo[] {
  const sd = sideOf(s, side);
  return groupsOf(s, side).map(({ ref, count }) => {
    if (sd.kind === 'player') {
      const bp = sd.blueprints[ref.key as PlayerShip]!;
      const name = SHIP_TYPE_NAMES[bp.shipType];
      return {
        ref,
        count,
        name,
        label: `${count}× ${plural(name, count)}`,
        model: modelOf(sd.species, bp.shipType),
        profile: toProfile(bp),
        neutral: false,
        powered: !isShortOfEnergy(computeStats(bp)),
      };
    }
    const n = NEUTRALS.find((x) => x.id === ref.key)!;
    return {
      ref,
      count,
      name: n.name,
      label: `${count}× ${plural(n.name, count)}`,
      model: modelOf(null, n.id),
      profile: n.profile,
      neutral: true,
      powered: true,
    };
  });
}

export interface BuiltBattle {
  battle: Battle;
  /** Labels per solver group, same order as the side's groups. */
  attackerLabels: string[];
  defenderLabels: string[];
  /** Models to show, likewise. */
  attackerModels: string[];
  defenderModels: string[];
}

/** The side's ships that can fight. `present`: whether it has any ships at all, powered or not. */
function buildSide(s: BattleState, side: SideId): { side: Side; labels: string[]; models: string[]; present: boolean } {
  const sd = sideOf(s, side);
  const ships = groupInfos(s, side).filter((g) => g.count > 0);
  const groups = ships.filter((g) => g.powered);
  const player = sd.kind === 'player';
  return {
    side: {
      groups: groups.map((g) => ({ profile: g.profile, count: g.count })),
      isNeutral: !player,
      antimatterSplitter: player && sd.antimatterSplitter,
      rerolls: player ? sd.rerolls : 0,
    },
    labels: groups.map((g) => g.name),
    models: groups.map((g) => g.model),
    present: ships.length > 0,
  };
}

/** The solver input, or a message (empty when the battlefield shows why) when there is nothing to solve. A side whose ships all lack power has no groups, and loses. */
export function toBattle(s: BattleState): BuiltBattle | string {
  const a = buildSide(s, 'attacker');
  const d = buildSide(s, 'defender');
  if (!a.present || !d.present) return 'Add ships to both sides';
  if (a.side.groups.length === 0 && d.side.groups.length === 0) return '';
  return { battle: { attacker: a.side, defender: d.side }, attackerLabels: a.labels, defenderLabels: d.labels, attackerModels: a.models, defenderModels: d.models };
}
