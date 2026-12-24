<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/logo-dark.webp">
    <img src="images/logo-light.webp" width="330" alt="Halys: Eclipse Planner">
  </picture>
</h1>

*Pronounced HAL-iss (rhymes with "Alice"). Named after the Battle of the Halys (585 BC), said to have
been halted by a solar eclipse that Thales of Miletus had predicted.*

Blueprint planner and combat odds for the board game *Eclipse: Second Dawn for the Galaxy*.
Use it at **https://halys.app**, in a browser or installed on a phone or tablet. Once opened, it also works
offline.

<p align="center">
  <img src="images/plasma-turret.webp" width="360" alt="Two Orion Interceptors and a Cruiser against two advanced Ancients: adding a second Cruiser and swapping their Ion Cannons for Plasma Turrets raises the win chance from 36% to 95%">
</p>

- **Plan blueprints:** fit parts to any species' ships and see their energy, initiative, hull and dice.
  Covers the base game, the Outcasts, Seekers and Rift Cannon expansions, and the two extra discoveries from
  Remnants for Worlds Afar.
- **Fight a battle:** put two fleets against each other, or attack Ancients, Guardians and the GCDS.
- **See the odds:** each side's chance to win, and which ships are likely to survive. The part picker
  shows how much your odds would change with each part fitted.
- **Save and share battles:** keep several on your device, or send someone a link that opens the same battle.
  Shared links show a picture of the fight and its odds in chats. The battle is in the link itself: the server reads
  it from there to draw the picture, and keeps no list of battles.
- **Scan a blueprint:** point your camera at a real blueprint, and an ML model running locally on your phone
  (or other device) detects it and reads its configuration. **Nothing you scan leaves your device**, so your
  pictures are never used to train the model.

<p align="center">
  <img src="images/blueprint-scan.webp" width="360" alt="Two Orion Interceptors and a Dreadnought against the advanced GCDS: pointing the phone at a Lyra Dreadnought's blueprint reads its eight parts, and accepting the scan turns the fleet into the Enlightened of Lyra and raises the win chance from 22% to 96%">
</p>

## How the odds are worked out

The battle is turned into a Markov decision process. A state is the damage on every ship and whose turn it
is to fire, the dice give the chance of moving to each next state, and the players choose which ships
their hits go to.

It is solved by backward induction: starting from the states where one fleet is destroyed, whose odds are
known, and working back to the start of the battle. Players always make their best choice, while Ancients,
Guardians and the GCDS pick targets by the rulebook. A round where everyone misses leads back to the same
state, and that loop is solved with algebra rather than by repeating it. The odds are therefore exact, not
simulated.

Battles with millions of states can be too big for this. They are solved with one rule added: shots leave at
most one or two damaged ships in a group when they can. That is very close to the best play, with far fewer
states. Only battles too big even for that are estimated with Monte Carlo sampling. Odds that aren't exact are
marked ≈, and the details say how close they are. It all runs in your browser.

## Development

Needs Node 24 or newer (`nvm install` picks it up from `.nvmrc`).

```sh
npm install
npm run dev        # http://localhost:5173
npm run dev:phone  # over HTTPS on the local network, to try the scanner on a phone
npm run lint
npm test           # unit tests, including a Monte Carlo cross-check
npm run build      # into dist/
npm run test:browser  # builds, then tests the app in a browser; first `npx playwright install chromium`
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
| `server/` | link previews for shared battles |
| `ml/` | training the blueprint scanner's models |
| `scripts/clips/` | recording the moving pictures above |
| `bench/` | comparison with [Luminary](https://github.com/fivethirty/luminary), another Eclipse combat solver |

Every push to `main` is linted, tested and deployed to https://halys.app (see
[`deploy.yml`](.github/workflows/deploy.yml)).

### Working offline

`npm run build` also writes `dist/sw.js`, a service worker that stores the whole build on the device. To try it,
run `npm run preview` after a build; the development server doesn't have it. A new deploy downloads in the
background, and the "Update" button switches to it.

### Link previews

A shared battle's link is `/b/<code>`. A small Node service beside nginx (`server/`) answers it with the app's page and
the battle's own preview, and draws the picture at `/b/<code>.jpg`. It needs no browser or graphics card: ships and skies are drawn
ahead of time into `server/art/` by `npm run share-art`, and only put together on the server. Run that and commit the
result after changing how ships or the sector look; a test fails until then. The development server shows links
without their previews.

### Blueprint scanner

The scanner opens from the camera button on a blueprint and uses two small models: `parts.model` recognises
the part in each slot, and `species.model` tells the species and ship from the strip printed above the
blueprint. Both are in `public/scan/` and are trained by the scripts in `ml/`.

## License

The code is under the [MIT License](LICENSE).

*Eclipse: Second Dawn for the Galaxy* is a board game designed by Touko Tahkokallio and published by
[Lautapelit.fi](https://www.lautapelit.fi). Halys is an unofficial fan project, with no affiliation to
either.
