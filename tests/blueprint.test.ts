import { describe, expect, it } from 'vitest';
import { computeStats, lacksEnergyFor, newBlueprint, toProfile, validate } from '../src/blueprint/stats';
import { TEMPLATES } from '../src/data/blueprints';
import { NEUTRALS } from '../src/data/neutrals';
import { PART_BY_ID } from '../src/data/parts';

describe('blueprints', () => {
  it('every template references real parts and starts legal', () => {
    for (const t of TEMPLATES) {
      for (const id of [...t.slots, ...t.extras]) if (id) expect(PART_BY_ID[id], id).toBeDefined();
      const bp = newBlueprint(t.species, t.shipType);
      expect(validate(bp), `${t.species} ${t.shipType}`).toEqual([]);
    }
  });

  it('Terran Interceptor: 1 ion cannon, initiative 3, energy 3/2', () => {
    const s = computeStats(newBlueprint('terran', 'interceptor'));
    expect(s.cannons.yellow).toBe(1);
    expect(s.initiative).toBe(3);
    expect(s.energyProduced).toBe(3);
    expect(s.energyUsed).toBe(2);
    expect(s.hull).toBe(0);
  });

  it('flags parts whose energy the ship would lack after the swap', () => {
    const bp = newBlueprint('terran', 'interceptor'); // makes 3, uses 2
    const cannon = bp.slots.indexOf('ion_cannon'), source = bp.slots.indexOf('nuclear_source'), empty = bp.slots.indexOf(null);
    // The replaced part's own energy is freed: 1 (drive) + 2 fits, 1 + 3 doesn't.
    expect(lacksEnergyFor(bp, cannon, 'plasma_cannon')).toBe(false);
    expect(lacksEnergyFor(bp, cannon, 'soliton_cannon')).toBe(true);
    expect(lacksEnergyFor(bp, empty, 'ion_cannon')).toBe(false);
    expect(lacksEnergyFor(bp, empty, 'plasma_cannon')).toBe(true);
    // Replacing the source: only parts that use energy themselves are flagged.
    expect(lacksEnergyFor(bp, source, 'ion_cannon')).toBe(true);
    expect(lacksEnergyFor(bp, source, 'hull')).toBe(false);
  });

  it('rules p. 22 example: Fusion Drive Interceptor has initiative 4', () => {
    const bp = newBlueprint('terran', 'interceptor');
    bp.slots[3] = 'fusion_drive';
    expect(computeStats(bp).initiative).toBe(4);
  });

  it('rules p. 12 example: Plasma Cannon + Gauss Shield + Fusion Drive on 4-energy Interceptor', () => {
    const bp = newBlueprint('eridani', 'interceptor'); // +1 energy outside the grid
    bp.slots = ['plasma_cannon', 'gauss_shield', 'nuclear_source', 'fusion_drive'];
    const s = computeStats(bp);
    expect(s.energyProduced).toBe(4);
    expect(s.energyUsed).toBe(4);
    expect(s.shield).toBe(1);
    expect(s.cannons.orange).toBe(1);
    expect(validate(bp)).toEqual([]);
  });

  it('flags too much energy, missing drive, drives on starbases', () => {
    const i = newBlueprint('terran', 'interceptor');
    i.slots = ['antimatter_cannon', null, 'nuclear_source', null];
    const errs = validate(i);
    expect(errs.some((e) => e.includes('Energy'))).toBe(true);
    expect(errs.some((e) => e.includes('Drive'))).toBe(true);
    const sb = newBlueprint('terran', 'starbase');
    sb.slots[4] = 'nuclear_drive';
    expect(validate(sb).some((e) => e.includes('cannot take Drive'))).toBe(true);
  });

  it('Rho Indi ships carry a built-in Gauss Shield; no Dreadnought', () => {
    expect(computeStats(newBlueprint('rho_indi', 'cruiser')).shield).toBe(1);
    expect(() => newBlueprint('rho_indi', 'dreadnought')).toThrow();
  });

  it('profile carries hull and size', () => {
    const p = toProfile(newBlueprint('terran', 'dreadnought'));
    expect(p.hull).toBe(2);
    expect(p.cannons.yellow).toBe(2);
    expect(p.size).toBeGreaterThan(toProfile(newBlueprint('terran', 'cruiser')).size);
  });

  it('neutral stats match rules p. 19', () => {
    const a = NEUTRALS.find((n) => n.id === 'ancient')!.profile;
    expect([a.cannons.yellow, a.computer, a.hull, a.initiative]).toEqual([2, 1, 1, 2]);
  });
});
