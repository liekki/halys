// Orion against the advanced GCDS: scanning an upgraded Lyra Dreadnought turns the fleet into Lyra's.
export default {
  size: [360, 696],
  planet: { u: -0.66, v: -0.42, r: 0.15, colour: '#a06f55', tilt: 0.1, company: 'moon', phase: 5 },
  battle: { attacker: ['orion', { interceptor: 2, dreadnought: 1 }], defender: { gcds_adv: 1 } },
  open: 'dreadnought',
  // What the phone read when the footage was filmed, by slot.
  scan: { species: 'lyra', parts: ['plasma_missile', 'positron_computer', 'sentient_hull', 'improved_hull', 'antimatter_cannon', 'zero_point_source', 'gluon_computer', 'tachyon_drive'] },
  async play({ hold, tap, odds, footage }) {
    await odds('22%');
    await hold(1.4);
    await tap('Scan the Dreadnought', { ripple: false });
    await footage('lyra-dreadnought');
    await hold(1.4);
    await tap('Accept');
    await odds('96%');
    await hold(3);
  },
};
