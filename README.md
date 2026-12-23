<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/logo-dark.webp">
    <img src="images/logo-light.webp" width="330" alt="Halys: Eclipse Planner">
  </picture>
</h1>

*Pronounced HAL-iss (rhymes with "Alice"). Named after the Battle of the Halys (585 BC), said to have
been halted by a solar eclipse that Thales of Miletus had predicted.*

Blueprint planner and combat odds for the board game *Eclipse: Second Dawn for the Galaxy*.
Use it at **https://halys.app**, in a browser or installed on a phone or tablet.

<p align="center">
  <img src="images/plasma-turret.gif" width="360" alt="Two Orion Interceptors and a Cruiser against two advanced Ancients: adding a second Cruiser and swapping their Ion Cannons for Plasma Turrets raises the win chance from 36% to 95%">
</p>

- **Plan blueprints:** fit parts to any species' ships and see their energy, initiative, hull and dice.
  Covers the base game and the Outcasts, Seekers and Rift Cannon expansions.
- **Fight a battle:** put two fleets against each other, or attack Ancients, Guardians and the GCDS.
- **See the odds:** each side's chance to win, and which ships are likely to survive. The part picker
  shows how much your odds would change with each part fitted.
- **Scan a blueprint:** point your camera at a real blueprint, and an ML model running locally on your phone
  (or other device) detects it and reads its configuration. **Nothing you scan leaves your device**, so your
  pictures are never used to train the model.

<p align="center">
  <img src="images/blueprint-scan.gif" width="360" alt="Two Terran Interceptors and a Dreadnought against the advanced GCDS: pointing the phone at a Lyra Dreadnought's blueprint reads its eight parts, and accepting the scan turns the fleet into the Enlightened of Lyra and raises the win chance from 6% to 96%">
</p>

## How the odds are worked out

The battle is turned into a Markov decision process. A state is the damage on every ship and whose turn it
is to fire, the dice give the chance of moving to each next state, and the players choose which ships
their hits go to.

It is solved by backward induction: starting from the states where one fleet is destroyed, whose odds are
known, and working back to the start of the battle, with each side always making its best choice. A round
where everyone misses leads back to the same state, and that loop is solved with algebra rather than by
repeating it. The odds are therefore exact, not simulated.

Battles with too many states are estimated with Monte Carlo sampling instead: over 24 million, or 2 million
with Rift Cannons and 4 million with ships that repair themselves (Morph Shield discovery). Those odds are marked
≈, with the margin of error in the details. It all runs in your browser, and the maths is in
[`docs/specs/`](docs/specs/).

## Development

Needs Node 22.12 or newer.

```sh
npm install
npm run tiles    # optional: tile data for the scanner's tests (see below)
npm run dev      # http://localhost:5173
npm run lint
npm test         # unit tests, including a Monte Carlo cross-check
npm run build    # into dist/; fails if a models/ folder of old mod files is in it
BENCH=1 npx vitest run tests/bench.test.ts --silent=false   # timings
```

It's built with React, TypeScript, three.js and Vite.

| Folder | What's in it |
| --- | --- |
| `src/combat/` | the solver |
| `src/blueprint/` | ship stats from the fitted parts |
| `src/data/` | parts, species blueprints, board layouts and neutral ships |
| `src/scene/` | the 3D battlefield and ship models |
| `src/scan/` | reading a photographed blueprint |
| `src/state/` | the battle being planned |
| `src/ui/` | the rest of the interface |
| `ml/` | training the blueprint scanner's model |
| `bench/` | comparison with [Luminary](https://github.com/fivethirty/luminary), another Eclipse combat solver |

Every push to `main` is linted, tested and deployed to https://halys.app by
`.github/workflows/deploy.yml`.

### Blueprint scanner

The scanner opens from the camera button on a blueprint and uses two small models: `parts.model` recognises
the part in each slot, and `species.model` tells the species and ship from the strip printed above the
blueprint. Both are in `public/scan/` and are trained by the scripts in `ml/`.

`npm run tiles` adds tile measurements, which some of the scanner's tests need and which read the parts
if there is no model. It assumes the necessary tile pictures can be found in `resources/reference/`, which
are not included in this repository. In a git worktree, pass the resources folder:
`npm run tiles -- <path>/resources/reference` and `SAROS_RESOURCES=<path>/resources npm test`.

`npm run dev:phone` serves the app on the local network, to try the scanner on a phone. It uses HTTPS, as
phones don't allow the camera without it. Each accepted scan is saved to `resources/scans/` (or
`SCANS_DIR`) with what was read and what was accepted.

## License

The code is under the [MIT License](LICENSE). This is an unofficial fan project, not affiliated with
the makers of Eclipse.
