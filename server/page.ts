// The page for a shared battle's link: the app's own page, with the battle in its link preview.
import type { BattleState } from '../src/state/battle';
import { fleetName, groupInfos } from '../src/state/toBattle';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ENTITIES[c]);

const ships = (s: BattleState, side: 'attacker' | 'defender') =>
  groupInfos(s, side).filter((g) => g.count > 0).map((g) => g.label).join(', ');

/** `code` must be one that Halys wrote (encodeBattle), as it goes into the page unchecked. */
export function pageFor(app: string, battle: BattleState, code: string): string {
  const url = `https://halys.app/b/${code}`;
  const title = `${fleetName(battle.attacker)} vs ${fleetName(battle.defender)}`;
  const values: Record<string, string> = {
    'og:url': url,
    'og:title': title,
    'og:description': `${ships(battle, 'attacker')} vs ${ships(battle, 'defender')}. See the odds and plan your ships in Halys.`,
    'og:image': `${url}.jpg`,
    'og:image:type': 'image/jpeg',
    'og:image:alt': `The two fleets facing each other, with the odds of ${title}`,
  };
  let page = app.replace(/<title>[^<]*<\/title>/, () => `<title>${escape(title)} | Halys</title>`);
  for (const [name, value] of Object.entries(values)) {
    const tag = new RegExp(`(<meta property="${name}" content=")[^"]*"`);
    if (!tag.test(page)) throw new Error(`No ${name} in the page`);
    page = page.replace(tag, (_, start: string) => `${start}${escape(value)}"`);
  }
  return page;
}
