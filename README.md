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
- **See the odds:** each side's chance to win and which ships are likely to be left. While you choose a
  part, each option shows how it would change the odds.
- **Draw the fight:** small battles can be drawn as a state machine, with every state explained.

## How the odds are worked out

Each battle is solved exactly, as a game of chance in which both sides assign their hits optimally and
fight to the death. The solver runs in your browser, in a web worker. Battles too big to solve
exactly are estimated by sampling instead; those odds are marked ≈, with the margin of error in the
details. The design and the maths are in [`docs/specs/`](docs/specs/).

## Development

Needs Node 22.12 or newer.

```sh
npm install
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
| `src/state/` | the battle being planned |
| `src/ui/` | the rest of the interface |
| `bench/` | comparison with [Luminary](https://github.com/fivethirty/luminary), another Eclipse combat solver |

Every part and blueprint records its `source`. Entries marked `unverified` (shown with ⚠ in the app)
are not printed in the rulebooks and should be checked against your physical tiles and species boards.

Every push to `main` is linted, tested and deployed to https://halys.app by
`.github/workflows/deploy.yml`.

## License

The code is under the [MIT License](LICENSE). This is an unofficial fan project, not affiliated with
the makers of Eclipse.
