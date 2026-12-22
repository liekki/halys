# Halys

*Pronounced HAL-iss (rhymes with "Alice"). Named after the Battle of the Halys (585 BC), said to have
been halted by a solar eclipse that Thales of Miletus had predicted.*

Blueprint builder and **exact** combat odds for *Eclipse: Second Dawn for the Galaxy*
(base game + Outcasts + Seekers). No simulation: each battle is solved exactly as a game of
chance with optimal play from both sides. See `docs/specs/` for the design and the maths.

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # into dist/; fails if a models/ folder of old mod files is in it
npm test         # unit tests, including a Monte Carlo cross-check
BENCH=1 npx vitest run tests/bench.test.ts --silent=false   # timings
```

Data lives in `src/data/`. Every part and blueprint records its `source`; entries marked
`unverified` (shown with ⚠ in the app) are not printed in the rulebooks and should be checked
against your physical tiles and species boards. The rulebook PDFs in `resources/` are git-ignored.

## Deployment

Live at https://halys.app (https://saros.example.com redirects there). Every push to `main` is tested and deployed to the Dokku app `saros`
by `.github/workflows/deploy.yml`. To deploy the current commit by hand:

```sh
git push ssh://dokku@example.com:2222/saros HEAD:refs/heads/main
```
