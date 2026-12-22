import { describe, expect, it } from 'vitest';
import { SPECIES } from '../src/data/blueprints';
import { difference, fleetLooks, NEUTRAL_LOOK, SPECIES_LOOKS, TOO_CLOSE } from '../src/scene/looks';
import { loadModel } from '../src/scene/models';
import { SHIPS } from '../src/scene/ships';
import { NEUTRALS } from '../src/data/neutrals';
import { shipTypesOf } from '../src/state/battle';
import { modelOf } from '../src/state/toBattle';

const ids = SPECIES.map((s) => s.id);

describe('fleet colours', () => {
  it('every species has its own', () => {
    expect(Object.keys(SPECIES_LOOKS).sort()).toEqual([...ids].sort());
  });

  it.each(ids)('%s never looks like its opponent', (a) => {
    for (const d of [...ids, null]) {
      const l = fleetLooks(a, d);
      expect(difference(l.attacker.color, l.defender.color), `${a} vs ${d}`).toBeGreaterThanOrEqual(TOO_CLOSE);
      expect(l.attacker.glow, `${a} vs ${d}`).not.toBe(l.defender.glow);
    }
  });

  it('keeps both colours when they are far apart', () => {
    expect(fleetLooks('planta', 'magellan')).toEqual({ attacker: SPECIES_LOOKS.planta, defender: SPECIES_LOOKS.magellan });
    expect(fleetLooks('terran', null)).toEqual({ attacker: SPECIES_LOOKS.terran, defender: NEUTRAL_LOOK });
  });

  it('Terrans turn red against blue, on either side; otherwise the lower fleet keeps its colour', () => {
    const red = fleetLooks('terran', 'terran').defender;
    expect(fleetLooks('hydran', 'terran')).toEqual({ attacker: SPECIES_LOOKS.hydran, defender: red });
    expect(fleetLooks('terran', 'hydran')).toEqual({ attacker: red, defender: SPECIES_LOOKS.hydran });
    expect(fleetLooks('orion', 'orion').attacker).toEqual(SPECIES_LOOKS.orion);
  });
});

describe('species models', () => {
  it('covers every ship of every species, except Orbitals', () => {
    const want = ids.flatMap((s) => shipTypesOf(s).filter((t) => t !== 'orbital').map((t) => (s === 'terran' ? t : `${s}-${t}`)));
    expect(Object.keys(SHIPS).sort()).toEqual([...want, 'ancient', 'guardian'].sort());
  });

  it('share the Orbital', async () => {
    expect(await loadModel('exiles-orbital')).toBe(await loadModel('orbital'));
  });
});

describe('every ship that can be added has a model', () => {
  it.each(ids)('%s', async (species) => {
    for (const type of shipTypesOf(species)) {
      const name = modelOf(species, type);
      expect((await loadModel(name)).meta, name).toBeDefined();
      // Its own where it has one, not the Terran stand-in.
      if (species !== 'terran' && type !== 'orbital') expect(SHIPS, name).toHaveProperty(name);
    }
  });

  it('neutrals, advanced ones as their basic version', async () => {
    for (const n of NEUTRALS) expect((await loadModel(modelOf(null, n.id))).meta, n.id).toBeDefined();
    expect(modelOf(null, 'ancient_adv')).toBe('ancient');
  });
});
