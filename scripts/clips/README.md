# README clips

The moving pictures in the project's README are recorded by scripts, so they can be made again whenever the app
changes. Each clip is a short file of steps in this folder.

```sh
npx playwright install chromium            # once
npm run clips                              # all clips, into images/
npm run clips -- blueprint-scan            # only this one
npm run clips -- blueprint-scan --sheet    # and a sheet of its key frames, to look over
npm run clips -- blueprint-scan --gif      # as a GIF, for places that don't take WebP
```

All clips together take about a minute. The command starts its own development server, and needs a graphics card.

## Rendering again after the app changed

1. Run `npm run clips -- --sheet` and look at the sheets, then at the clips themselves in a browser.
2. If a clip stops at an `odds` step, the odds in its story have changed. Check that the new ones are right and still
   make the point, then put them in the clip **and in the picture's `alt` text in the project's README**.
3. Commit `images/` with the change to the app.

A clip that fails leaves its old picture alone. The message names the step, and a screenshot shows the app at that moment.

## A clip

The file's name is the picture's name. This one, `more-ships.mjs`, would make `images/more-ships.webp`:

```js
// A Terran Cruiser against an Ancient: a second one helps.
export default {
  size: [393, 852],
  battle: { attacker: ['terran', { cruiser: 1 }], defender: { ancient: 1 } },
  async play({ hold, tap }) {
    await hold(1.4);
    await tap('One ship more');
    await hold(2.5);
  },
};
```

| Setting | |
| --- | --- |
| `size` | Width and height in CSS pixels, as on a phone. The picture has twice as many. |
| `battle` | The battle at the start. A player's side is `[species, { ship: count }]`, neutrals are `{ id: count }`. Names are those in `src/data/`. The lower fleet is `attacker`. |
| `planet` | Optional: the planet in the background, a `PlanetSpec` from `src/scene/planet.ts`. Without it, it differs each time. |
| `open` | Optional: the lower fleet's ship whose blueprint is open at the start. |
| `scan` | Optional: `{ species, parts }`, what the scanner reads. `parts` go by slot number, as in `src/data/blueprints.ts`. |

| Step | |
| --- | --- |
| `hold(seconds)` | Shows the app as it is. |
| `tap('Accept')` | Moves the fingertip to a button and taps it. The text is part of the button's label (its `aria-label`, or else what it says), and only one button may have it. |
| `tap(group('cruiser'))` | Taps ships on the battlefield. If both fleets have them, say which: `group('cruiser', 'defender')`. |
| `odds('73%')` | Stops the clip unless the lower fleet's odds are these. Put one wherever the README's text gives a number. |
| `footage('name')` | Plays a film from `footage/` in place of the app. Tap with `{ ripple: false }` before it. |
| `page` | [Playwright's page](https://playwright.dev/docs/api/class-page), for anything else. `tap` also takes one of its locators. |

Then show it in the project's README. Describe what happens in `alt`, for those who can't see it:

```html
<p align="center">
  <img src="images/more-ships.webp" width="360" alt="...">
</p>
```

### What makes a good clip

- One point, in 10 to 16 seconds. It loops, so the end should say what was gained: hold it for about 3 seconds.
- Hold for 1 to 2 seconds after each tap, longer where there is something to read.
- Under 5 MB, or it loads slowly; the command warns. Camera footage takes the most: keep it to a few seconds.

## Camera footage

A real phone can't be scripted, so the scan clip shows a screen recording for the part with the camera. The outline and the
labels are in the recording. After it, the app is given what the phone read then (`scan`), and goes on as after
a real scan. **If the camera screen changes, film it again:**

1. On the phone, record the screen while scanning a blueprint. Note the parts it read.
2. Cut out the seconds with the camera, without the phone's own bars, with [ffmpeg](https://ffmpeg.org) (one built with
   libwebp). Here 2.5 seconds from 0.7, and 574×1108 pixels from 91 down (even numbers):

   ```sh
   ffmpeg -ss 0.7 -t 2.5 -i recording.mp4 -vf "crop=574:1108:0:91,fps=12.5" \
     -c:v libwebp_anim -quality 90 -loop 0 -an scripts/clips/footage/name.webp
   ```

3. The clip's `size` must have the same shape as the crop, as the footage is stretched to fit: 360×696 here.
4. Check that nothing private is in the picture. The footage is published with the code.

## How it works

- `recorder.mjs` opens the app in a headless browser and takes one screenshot per frame, 12.5 a second. The app's animation
  clock moves on only between frames, so motion is even however slow the computer is.
- After a tap, the next frame waits until the odds are in, the ships are drawn, animations have ended and the page
  has been still for 0.3 seconds. So everything a tap changes, changes in one frame. **In the app itself the ships follow a moment later.**
- `src/scene/Battlefield.tsx` tells it which fleets are drawn and where, in `window.__field`. That is only there in development.
- The planet and the scan are set by replacing `planet.ts`'s random planet and `liveScan.ts` on their way to the browser.
  If those files change much, `reroute` in `recorder.mjs` has to follow.
- Nothing is sent out or saved, so accepting a scan leaves no test photo.
- `encode.mjs` makes the picture. Its `quality` trades sharpness for size.

## When it doesn't work

| Message | |
| --- | --- |
| `odds 73%: the app shows 71%` | See "Rendering again" above. |
| `tap "...": ... Timeout` | No button has that label now. Look at the screenshot, and for its new label in `src/ui/`. |
| `strict mode violation` | Several buttons have it: write more of the label, or pass a locator. |
| `no such groups` | The message lists the groups there are. |
| `still busy after 15 s` | It says with what. Battles that take long to solve don't suit a clip. |
| `the planet can't be set` | See `reroute` in `recorder.mjs`. |
| Port 5288 is in use | Another `npm run clips` is running. |
