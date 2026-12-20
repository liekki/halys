import { useEffect, useState } from 'react';
import { newBlueprint } from '../blueprint/stats';
import type { Blueprint, Expansion } from '../data/types';

export type FleetRow =
  | { id: string; kind: 'blueprint'; blueprintId: string; count: number }
  | { id: string; kind: 'neutral'; neutralId: string; count: number };

export interface SideSetup {
  rows: FleetRow[];
  antimatterSplitter: boolean;
  rerolls: number;
}

export interface AppState {
  expansions: Record<Exclude<Expansion, 'base'>, boolean>;
  blueprints: Blueprint[];
  selected: string | null;
  attacker: SideSetup;
  defender: SideSetup;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

function initialState(): AppState {
  const i = newBlueprint('terran', 'interceptor', 'Interceptor');
  const c = newBlueprint('terran', 'cruiser', 'Cruiser');
  const d = newBlueprint('terran', 'dreadnought', 'Dreadnought');
  const s = newBlueprint('terran', 'starbase', 'Starbase');
  return {
    expansions: { outcasts: true, seekers: true },
    blueprints: [i, c, d, s],
    selected: i.id,
    attacker: {
      rows: [{ id: uid(), kind: 'blueprint', blueprintId: i.id, count: 3 }],
      antimatterSplitter: false,
      rerolls: 0,
    },
    defender: {
      rows: [{ id: uid(), kind: 'neutral', neutralId: 'ancient', count: 1 }],
      antimatterSplitter: false,
      rerolls: 0,
    },
  };
}

const KEY = 'eclipse-calc/v1';

export function usePersistentState(): [AppState, (f: (s: AppState) => AppState) => void, () => void] {
  const [state, setState] = useState<AppState>(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return JSON.parse(raw) as AppState;
    } catch {
      /* fall through to defaults */
    }
    return initialState();
  });
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(state));
  }, [state]);
  return [state, (f) => setState((s) => f(s)), () => setState(initialState())];
}
