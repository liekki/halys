// The app as a player meets it, but without WebGL (see playwright.config.ts): the fleets are a list.
import { expect, test, type Page } from '@playwright/test';

const SAVE = 'eclipse-calc/v2';

/** What the security headers stopped, by page. They are the ones nginx sends (see vite.config.ts). */
const blocked = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page, baseURL }) => {
  const found: string[] = [];
  blocked.set(page, found);
  page.on('console', (m) => /Content Security Policy|Permissions policy/i.test(m.text()) && found.push(m.text()));
  // Fonts and analytics come from other hosts, which the tests must neither wait for nor report to.
  await page.route((url) => url.origin !== baseURL, (route) => route.abort());
});

test.afterEach(({ page }) => expect(blocked.get(page)).toEqual([]));

/** The header once it shows odds for the battle as it is now. */
const odds = (page: Page) => page.locator('.odds-bar:not(.solving) .odds-open[aria-label^="Win odds"]');
const slot = (page: Page, name: string) => page.getByRole('button', { name: `Slot: ${name}`, exact: true });

test('editing a part changes the odds, and a reload keeps the battle', async ({ page }) => {
  await page.goto('/');
  await expect(odds(page)).toBeVisible();
  const before = await odds(page).getAttribute('aria-label');
  const empty = await slot(page, 'empty').count();

  await slot(page, 'Ion Cannon').first().click();
  await page.getByRole('button', { name: 'EMPTY SLOT' }).click();
  await expect(slot(page, 'empty')).toHaveCount(empty + 1);
  await expect(odds(page)).not.toHaveAttribute('aria-label', before!);
  const after = await odds(page).getAttribute('aria-label');

  await page.reload();
  await expect(slot(page, 'empty')).toHaveCount(empty + 1);
  await expect(odds(page)).toHaveAttribute('aria-label', after!);
});

test('a battle that cannot be opened leads to a way out, and is kept', async ({ page }) => {
  // Reading the save fails while `broken` is set, so that this doesn't depend on which saves loadBattle can handle.
  await page.addInitScript((key) => {
    const read = Storage.prototype.getItem;
    localStorage.setItem(key, 'bad save');
    Object.assign(window, { broken: true });
    Storage.prototype.getItem = function (k) {
      if (k === key && 'broken' in window && window.broken) throw new Error('This battle cannot be opened');
      return read.call(this, k);
    };
  }, SAVE);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'couldn’t open this battle' })).toBeVisible();

  await page.evaluate(() => Object.assign(window, { broken: false }));
  await page.getByRole('button', { name: 'Start a new battle' }).click();
  await expect(odds(page)).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key + '/set-aside'), SAVE)).toBe('bad save');
});

const LINK = '/#b=tqDFAeWFaR9qqipayDE';
const lowerFleet = (page: Page) => page.locator('.odds-side.a .who');

for (const back of ['Go back', 'Undo the last change'])
  test(`a shared battle opens over one's own, and "${back}" returns it`, async ({ page }) => {
    await page.goto('/');
    await slot(page, 'Ion Cannon').first().click();
    await page.getByRole('button', { name: 'EMPTY SLOT' }).click();
    const empty = await slot(page, 'empty').count();
    // Another page first: a new # alone doesn't load the app again.
    await page.goto('about:blank');
    await page.goto(LINK);
    await expect(lowerFleet(page)).toContainText('Lyra');
    await expect(page.locator('.notice')).toContainText('Yours is saved as “Before shared link”');
    expect(new URL(page.url()).hash).toBe('');

    await page.getByRole('button', { name: back }).click();
    await expect(lowerFleet(page)).toContainText('Orion');
    await expect(slot(page, 'empty')).toHaveCount(empty);
    await expect(page.locator('.notice')).toHaveCount(0);
    await page.getByRole('button', { name: 'Share, save and open battles' }).click();
    await expect(page.getByText('Saved on this device only')).toBeVisible();
  });

test('Share gives a link that opens the battle, and its address is out of sight at once', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // As on a computer: a phone would open its share menu.
  await page.addInitScript(() => Object.defineProperty(navigator, 'share', { value: undefined }));
  await page.goto(LINK);
  await expect(lowerFleet(page)).toContainText('Lyra');
  await page.getByRole('button', { name: 'Share, save and open battles' }).click();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByText('Link copied.')).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(link).pathname).toBe('/b/' + LINK.slice('/#b='.length));

  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(link);
  await expect(lowerFleet(page)).toContainText('Lyra');
  await expect(page).toHaveURL('/');
});

test('resetting the battle can be undone, and Undo is disabled when there is nothing to undo', async ({ page }) => {
  await page.goto('/');
  const undo = page.getByRole('button', { name: 'Undo the last change' });
  await expect(undo).toBeDisabled();
  const empty = await slot(page, 'empty').count();
  await slot(page, 'Ion Cannon').first().click();
  await page.getByRole('button', { name: 'EMPTY SLOT' }).click();
  await page.getByRole('button', { name: 'Share, save and open battles' }).click();
  await page.getByRole('button', { name: 'Reset battle' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(slot(page, 'empty')).toHaveCount(empty);
  await undo.click();
  await expect(slot(page, 'empty')).toHaveCount(empty + 1);
});

test('a Lyra fleet has its rerolls under its name, and they change the odds', async ({ page }) => {
  await page.goto('/');
  const rerolls = page.getByRole('group', { name: 'Lower fleet: rerolls' });
  await expect(odds(page)).toBeVisible();
  await expect(rerolls).toHaveCount(0);
  await lowerFleet(page).click();
  await page.getByRole('radio', { name: 'Enlightened of Lyra' }).click();
  await page.keyboard.press('Escape');
  await expect(rerolls).toContainText('0');
  await expect(rerolls.getByRole('button', { name: 'One reroll fewer' })).toBeDisabled();
  await expect(odds(page)).toBeVisible();
  const before = await odds(page).getAttribute('aria-label');
  await rerolls.getByRole('button', { name: 'One reroll more' }).click();
  await expect(rerolls).toContainText('1');
  await expect(odds(page)).not.toHaveAttribute('aria-label', before!);
  await page.reload();
  await expect(rerolls).toContainText('1');
});

test('an undone change can be redone, by button or keyboard, until another is made', async ({ page }) => {
  await page.goto('/');
  const undo = page.getByRole('button', { name: 'Undo the last change' }), redo = page.getByRole('button', { name: 'Redo the last undone change' });
  await expect(redo).toBeDisabled();
  const empty = await slot(page, 'empty').count();
  await slot(page, 'Ion Cannon').first().click();
  await page.getByRole('button', { name: 'EMPTY SLOT' }).click();
  await undo.click();
  await expect(slot(page, 'empty')).toHaveCount(empty);
  await redo.click();
  await expect(slot(page, 'empty')).toHaveCount(empty + 1);
  await expect(redo).toBeDisabled();

  for (const keys of ['Control+Shift+Z', 'Control+Y']) {
    await page.keyboard.press('Control+Z');
    await expect(slot(page, 'empty')).toHaveCount(empty);
    await page.keyboard.press(keys);
    await expect(slot(page, 'empty')).toHaveCount(empty + 1);
  }

  await undo.click();
  await page.getByRole('button', { name: 'One ship more' }).click();
  await expect(redo).toBeDisabled();
});

test('redoing a shared battle after going back does not offer to go back again', async ({ page }) => {
  await page.goto(LINK);
  await expect(lowerFleet(page)).toContainText('Lyra');
  await page.getByRole('button', { name: 'Undo the last change' }).click();
  await expect(lowerFleet(page)).toContainText('Orion');
  await page.getByRole('button', { name: 'Redo the last undone change' }).click();
  await expect(lowerFleet(page)).toContainText('Lyra');
  await expect(page.locator('.notice')).toHaveCount(0);
});

test('a sheet holds the focus, and gives it back when closed', async ({ page }) => {
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'Share, save and open battles' }), sheet = page.getByRole('dialog', { name: 'Battles' });
  // The buttons are drawn anew once it's clear that there is no 3D scene.
  await expect(page.locator('.flat-group').first()).toBeVisible();
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(sheet.locator('.sheet')).toBeFocused();
  // Round the whole sheet and more: never on the page behind. (On the body, the focus is in the browser's own bars.)
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('dialog'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();

  // A tap outside closes it too, but one inside doesn't.
  await opener.click();
  await sheet.getByRole('heading', { name: 'Battles', exact: true }).click();
  await expect(sheet).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(sheet).toHaveCount(0);
});

test('a part can be chosen with the keyboard alone', async ({ page }) => {
  await page.goto('/');
  const gun = slot(page, 'Ion Cannon').first(), picker = page.getByRole('dialog', { name: 'Choose a part' });
  for (const key of ['Enter', 'Space']) {
    await gun.focus();
    await page.keyboard.press(key);
    await expect(picker.getByRole('button', { name: 'ion cannon', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(gun).toBeFocused();
  }
  const empty = await slot(page, 'empty').count();
  await page.keyboard.press('Enter');
  await picker.getByRole('button', { name: 'EMPTY SLOT' }).focus();
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(slot(page, 'empty')).toHaveCount(empty + 1);
  await expect(page.locator('.slot:focus')).toHaveAttribute('aria-label', 'Slot: empty');
});

test('the security headers are sent, and stop scripts from elsewhere', async ({ page }) => {
  const res = await page.goto('/');
  expect(res!.headers()['content-security-policy']).toContain("default-src 'self'");
  expect(res!.headers()['x-content-type-options']).toBe('nosniff');
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.src = 'https://example.com/x.js';
    document.head.append(s);
  });
  await expect.poll(() => blocked.get(page)!.length).toBeGreaterThan(0);
  blocked.get(page)!.length = 0;
});

test('a damaged link leaves the battle alone', async ({ page }) => {
  await page.goto(LINK.slice(0, -5));
  await expect(page.locator('.notice')).toContainText('damaged or incomplete');
  await expect(lowerFleet(page)).toContainText('Orion');
});

test('works without the 3D scene', async ({ page }) => {
  await page.route('**/assets/scene-*.js', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('.flat-group')).toHaveCount(3);
  await expect(odds(page)).toBeVisible();
  await page.locator('.flat-group').nth(1).click();
  await expect(page.locator('.bp-name')).toHaveText('CRUISER');
  await page.getByRole('button', { name: 'Add ships' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Add ships' }).locator('.choice').first()).toBeVisible();
});

test('says so when the solver cannot be loaded', async ({ page }) => {
  await page.route('**/assets/worker-*.js', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('.odds-msg')).toContainText('Solver didn’t load');
  // The previews of other parts fail quietly, too.
  await slot(page, 'Ion Cannon').first().click();
  await expect(page.getByRole('dialog', { name: 'Choose a part' })).toBeVisible();
});

test.describe('offline', () => {
  test.use({ serviceWorkers: 'allow' });

  test('opens and solves without a connection, with the 3D scene stored', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

    await context.setOffline(true);
    await page.reload();
    await expect(odds(page)).toBeVisible();
    const before = await odds(page).getAttribute('aria-label');
    await slot(page, 'Ion Cannon').first().click();
    await page.getByRole('button', { name: 'EMPTY SLOT' }).click();
    await expect(odds(page)).not.toHaveAttribute('aria-label', before!);

    const stored = await page.evaluate(async () => {
      const files = await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)));
      return files.flat().filter((f) => /\/assets\/scene-.*\.js$/.test(f)).length;
    });
    expect(stored).toBe(1);
  });
});
