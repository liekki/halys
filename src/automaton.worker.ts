// Builds and lays out a battle's state machine off the main thread, apart from the solver's worker.
import { buildAutomaton } from './combat/automaton';
import type { ActivationOrder, Battle } from './combat/types';
import { layoutAutomaton, type Drawing } from './ui/automaton/layout';

export type AutomatonRequest = { battle: Battle; order?: ActivationOrder };
export type AutomatonResponse = { drawing: Drawing } | { tooLarge: 'states' | 'transitions' } | { error: string };

self.onmessage = (e: MessageEvent<AutomatonRequest>) => {
  let reply: AutomatonResponse;
  try {
    const a = buildAutomaton(e.data.battle, e.data.order);
    reply = 'tooLarge' in a ? a : { drawing: layoutAutomaton(a) };
  } catch (err) {
    reply = { error: err instanceof Error ? err.message : String(err) };
  }
  postMessage(reply);
};
