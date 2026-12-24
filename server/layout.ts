// Where each ship goes in a share picture: the formations and framing of the app's battlefield, worked out from
// the shapes in the art instead of the 3D models.
import { fitHex, GAP, HOVER, type Point } from '../src/scene/fit';
import { layoutFleet } from '../src/scene/formation';
import { ELEVATION, sectorTile } from '../src/scene/tile';
import type { SideId } from '../src/state/battle';
import type { GroupInfo } from '../src/state/toBattle';
import type { Adrift, Shape } from './art';
import { MAX_SCALE, VIEW } from './view';

export interface PlacedShip {
  model: string;
  side: SideId;
  adrift: Adrift | null;
  /** The spot on the battle plane under it, in px. */
  x: number;
  y: number;
  /** Its size against the art's. */
  scale: number;
}

/** The ships from the farthest to the nearest, in the order to draw them. */
export function placeShips(fleets: Record<SideId, GroupInfo[]>, shapes: Record<string, Shape>): PlacedShip[] {
  const points: Record<SideId, Point[]> = { attacker: [], defender: [] };
  const ships: { model: string; side: SideId; adrift: Adrift | null; x: number; z: number }[] = [];
  for (const side of ['attacker', 'defender'] as const) {
    const way = side === 'attacker' ? 1 : -1;
    /** From fleet space, headed along +x, to the scene: the attacker heads up the screen (-z), the defender down. */
    const turned = (x: number, z: number) => ({ x: way * z, z: way * (GAP / 2 - x) });
    const groups = fleets[side].filter((g) => g.count > 0);
    const rows = layoutFleet(groups.map((g) => ({ key: g.ref.key, count: g.count, ...shapes[g.model] })));
    for (const row of rows) {
      const { model, powered } = groups.find((g) => g.ref.key === row.key)!, { min, max, plumes } = shapes[model];
      const lift = HOVER - min[1];
      for (const [i, s] of row.ships.entries()) {
        const x = row.x + s.x, z = row.z + s.z;
        ships.push({ model, side, adrift: powered ? null : i % 2 ? 1 : 0, ...turned(x, z) });
        const at = (p: readonly number[]) => points[side].push({ ...turned(x + p[0], z + p[2]), y: p[1] + lift });
        for (const a of [min[0], max[0]]) for (const b of [min[1], max[1]]) for (const c of [min[2], max[2]]) at([a, b, c]);
        if (powered) plumes.forEach(at);
      }
    }
  }
  const { z: centre, radius } = fitHex(points.attacker, points.defender, VIEW, MAX_SCALE);
  const tile = sectorTile(VIEW);
  return ships
    .sort((a, b) => a.z - b.z)
    .map(({ x, z, ...ship }) => {
      const u = x / radius, v = (z - centre) / radius, [px, py] = tile.project(u, v);
      return { ...ship, x: px, y: py, scale: tile.f / (tile.dist - v * Math.cos(ELEVATION)) / radius / MAX_SCALE };
    });
}
