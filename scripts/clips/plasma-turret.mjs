// Two advanced Ancients against Orion: a second Cruiser, then Plasma Turrets for both.
export default {
  size: [393, 852],
  planet: { u: -0.64, v: -0.42, r: 0.168, colour: '#a6b8ca', tilt: 0.1, company: 'moon', phase: 5 },
  battle: { attacker: ['orion', { interceptor: 2, cruiser: 1 }], defender: { ancient_adv: 2 } },
  async play({ hold, tap, group, odds }) {
    await odds('36%');
    await hold(1.4);
    await tap(group('ancient_adv'));
    await hold(1.8);
    await tap(group('cruiser'));
    await hold(0.9);
    await tap('One ship more');
    await odds('73%');
    await hold(1.4);
    await tap('Slot: Ion Cannon');
    await hold(1.8);
    await tap('Plasma Turret');
    await odds('95%');
    await hold(2.8);
  },
};
