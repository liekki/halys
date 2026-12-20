// BattleState -> the solver's input, plus what the UI shows for each group.
import { computeStats, toProfile } from '../blueprint/stats';
import type { Battle, CombatProfile, Side } from '../combat/types';
import { NEUTRALS } from '../data/neutrals';
import { SHIP_TYPE_NAMES } from '../data/types';
import { groupsOf, sideOf, type BattleState, type GroupRef, type PlayerShip, type SideId } from './battle';

export interface GroupInfo {
  ref: GroupRef;
  count: number;
  /** Singular display name: "Interceptor", "Ancient (advanced)". */
  name: string;
  /** "8× Interceptors". */
  label: string;
  /** Model to show: a ship type or a neutral base id. */
  model: string;
  initiative: number;
  profile: CombatProfile;
  neutral: boolean;
}

const PLURAL: Record<string, string> = { GCDS: 'GCDS' };
export function plural(name: string, n: number): string {
  if (n === 1) return name;
  const m = /^(\S+)(.*)$/.exec(name)!;
  return (PLURAL[m[1]] ?? m[1] + 's') + m[2];
}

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
        model: bp.shipType,
        initiative: computeStats(bp).initiative,
        profile: toProfile(bp),
        neutral: false,
      };
    }
    const n = NEUTRALS.find((x) => x.id === ref.key)!;
    return {
      ref,
      count,
      name: n.name,
      label: `${count}× ${plural(n.name, count)}`,
      model: n.id.replace(/_adv$/, ''),
      initiative: n.profile.initiative,
      profile: n.profile,
      neutral: true,
    };
  });
}

export interface BuiltBattle {
  battle: Battle;
  /** Labels per solver group, same order as the side's groups. */
  attackerLabels: string[];
  defenderLabels: string[];
}

function buildSide(s: BattleState, side: SideId): { side: Side; labels: string[] } {
  const sd = sideOf(s, side);
  const groups = groupInfos(s, side).filter((g) => g.count > 0);
  const player = sd.kind === 'player';
  return {
    side: {
      groups: groups.map((g) => ({ profile: g.profile, count: g.count })),
      isNeutral: !player,
      antimatterSplitter: player && sd.antimatterSplitter,
      rerolls: player ? sd.rerolls : 0,
    },
    labels: groups.map((g) => g.name),
  };
}

/** The solver input, or a message when there is nothing to solve. */
export function toBattle(s: BattleState): BuiltBattle | string {
  const a = buildSide(s, 'attacker');
  const d = buildSide(s, 'defender');
  if (a.side.groups.length === 0 || d.side.groups.length === 0) return 'Add ships to both sides';
  return { battle: { attacker: a.side, defender: d.side }, attackerLabels: a.labels, defenderLabels: d.labels };
}
