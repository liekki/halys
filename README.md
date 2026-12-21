# Saros

*Named after the saros, the eclipse cycle ancient astronomers used to predict eclipses by
calculation rather than observation.*

Blueprint builder and **exact** combat odds for *Eclipse: Second Dawn for the Galaxy*
(base game + Outcasts + Seekers). No simulation: each battle is solved exactly as a game of
chance with optimal play from both sides. See `docs/specs/` for the design and the maths.

```sh
npm install
npm run models   # copy the TTS ship models into public/models/, and download the other species' ships (personal use only, gitignored)
npm run dev      # http://localhost:5173
npm test         # unit tests, including a Monte Carlo cross-check
BENCH=1 npx vitest run tests/bench.test.ts --silent=false   # timings
```

Data lives in `src/data/`. Every part and blueprint records its `source`; entries marked
`unverified` (shown with ⚠ in the app) are not printed in the rulebooks and should be checked
against your physical tiles and species boards. The rulebook PDFs in `resources/` are git-ignored.
