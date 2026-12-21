import { describe, expect, it } from 'vitest';
import { SPECIES } from '../src/data/blueprints';
import { difference, fleetLooks, NEUTRAL_LOOK, SPECIES_LOOKS, TOO_CLOSE } from '../src/scene/looks';
import { loadModel, SPECIES_MODELS } from '../src/scene/models';
import { SHIPS } from '../src/scene/ships';
import { shipTypesOf } from '../src/state/battle';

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
  it('covers every ship of every species but Terrans, except Orbitals', () => {
    const want = ids.filter((s) => s !== 'terran').flatMap((s) => shipTypesOf(s).filter((t) => t !== 'orbital').map((t) => `${s}-${t}`));
    // Each ship is either built in code or loaded from a file, never both.
    expect([...Object.keys(SPECIES_MODELS), ...Object.keys(SHIPS)].sort()).toEqual(want.sort());
  });

  it('falls back to the Terran ship when a file is missing', async () => {
    // No files are served in tests, so every species model is missing.
    expect(await loadModel('eridani-cruiser')).toBe(await loadModel('cruiser'));
    expect(await loadModel('exiles-orbital')).toBe(await loadModel('orbital'));
  });
});
