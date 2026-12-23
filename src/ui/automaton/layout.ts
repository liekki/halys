// Where everything goes in the drawing of a state machine: damage situations in columns from left to right,
// the turns of one situation stacked together. Pure geometry, in drawing units.
import type { Automaton, Ending } from '../../combat/automaton';

export interface Node {
  x: number;
  y: number;
  r: number;
  ending?: Ending;
}

export interface Drawing {
  nodes: Node[];
  /** SVG path data, all arrows of a kind in one path. */
  solid: string;
  dashed: string;
  heads: string;
  /** Empty for machines with too many transitions to label. */
  labels: { x: number; y: number; text: string }[];
  box: { x: number; y: number; w: number; h: number };
  states: number;
  transitions: number;
}

const R = 16;
const R_END = 24;
/** Between the centres of two turns of one damage situation. */
const TURN_GAP = 62;
/** Between the circles of two damage situations in a column. */
const CLUSTER_GAP = 26;
const MAX_LABELLED = 80;
/** With more transitions than this, arrows aren't led around the circles in their way. */
const MAX_ROUTED = 400;
const BENDS = [0, 40, -40, 80, -80, 120, -120, 170, -170, 230, -230];
const SWEEPS = 6;
/** Width to height the drawing aims for. */
const ASPECT = 1.5;

interface Cluster {
  members: number[];
  column: number;
  into: Set<number>;
  outOf: Set<number>;
  height: number;
  y: number;
}

type Point = [number, number];
const at = (n: number) => String(Math.round(n * 10) / 10);
const pt = ([x, y]: Point) => at(x) + ' ' + at(y);
/** The point `d` from `a` towards `b`. */
const towards = (a: Point, b: Point, d: number): Point => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len];
};

/** A point of a cubic curve, at `u` from 0 to 1. */
const along = (p: [Point, Point, Point, Point], u: number): Point => {
  const v = 1 - u;
  const w = [v ** 3, 3 * v * v * u, 3 * v * u * u, u ** 3];
  return [w.reduce((sum, k, i) => sum + k * p[i][0], 0), w.reduce((sum, k, i) => sum + k * p[i][1], 0)];
};

/** The smallest bend that leads an arrow past the fewest circles, so that it can be followed by eye. */
function leastHidden(a: Node, b: Node, dx: number, dy: number, nodes: Node[]): number {
  const between = nodes.filter((n) => n !== a && n !== b && n.x >= a.x && n.x <= b.x);
  let best = 0;
  let fewest = Infinity;
  for (const bend of BENDS) {
    const curve: [Point, Point, Point, Point] = [[a.x, a.y], [a.x + dx, a.y + dy + bend], [b.x - dx, b.y - dy + bend], [b.x, b.y]];
    const points = Array.from({ length: 39 }, (_, i) => along(curve, (i + 1) / 40));
    const hidden = between.filter((n) => points.some(([x, y]) => Math.hypot(x - n.x, y - n.y) < n.r + 5)).length;
    if (hidden < fewest) [fewest, best] = [hidden, bend];
    if (hidden === 0) break;
  }
  return best;
}

function placeClusters({ states, transitions }: Automaton): Cluster[] {
  const clusters: Cluster[] = [];
  const byDamage = new Map<string, number>();
  const clusterOf = states.map((s, i) => {
    let c = byDamage.get(s.damage);
    if (c === undefined) {
      c = clusters.length;
      byDamage.set(s.damage, c);
      clusters.push({ members: [], column: 0, into: new Set(), outOf: new Set(), height: 0, y: 0 });
    }
    clusters[c].members.push(i);
    return c;
  });
  for (const t of transitions) {
    const [a, b] = [clusterOf[t.from], clusterOf[t.to]];
    if (a === b) continue;
    clusters[a].outOf.add(b);
    clusters[b].into.add(a);
  }
  for (const c of clusters) {
    c.members.sort((a, b) => states[a].turn - states[b].turn);
    c.height = (c.members.length - 1) * TURN_GAP + 2 * (states[c.members[0]].ending ? R_END : R);
  }

  // Column = longest path from the start. Repairs can lead back to earlier damage: arrows that close such a
  // cycle don't count, and will point left.
  const back = clusters.map(() => new Set<number>());
  const progress = new Uint8Array(clusters.length); // 1: on the path being followed, 2: done
  const follow = (i: number) => {
    progress[i] = 1;
    for (const j of clusters[i].outOf) {
      if (progress[j] === 1) back[i].add(j);
      else if (progress[j] === 0) follow(j);
    }
    progress[i] = 2;
  };
  follow(clusterOf[0]);
  const waiting = clusters.map((c, i) => c.into.size - [...c.into].filter((k) => back[k].has(i)).length);
  const queue = clusters.flatMap((_, i) => (waiting[i] === 0 ? [i] : []));
  for (const i of queue)
    for (const j of clusters[i].outOf) {
      if (back[i].has(j)) continue;
      clusters[j].column = Math.max(clusters[j].column, clusters[i].column + 1);
      if (--waiting[j] === 0) queue.push(j);
    }
  const last = Math.max(...clusters.map((c) => c.column));
  for (const c of clusters) if (states[c.members[0]].ending) c.column = last;

  // Order each column by the average height of its neighbours, sweeping both ways to undo crossings.
  const columns = Array.from({ length: last + 1 }, (_, k) => clusters.filter((c) => c.column === k));
  const stack = (col: Cluster[]) => {
    let y = -(col.reduce((sum, c) => sum + c.height, 0) + (col.length - 1) * CLUSTER_GAP) / 2;
    for (const c of col) {
      c.y = y;
      y += c.height + CLUSTER_GAP;
    }
  };
  columns.forEach(stack);
  const middle = (c: Cluster) => c.y + c.height / 2;
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const forward = sweep % 2 === 0;
    for (const col of forward ? columns : [...columns].reverse()) {
      const score = new Map(
        col.map((c) => {
          const near = [...(forward ? c.into : c.outOf)].map((i) => middle(clusters[i]));
          return [c, near.length ? near.reduce((a, b) => a + b, 0) / near.length : middle(c)];
        }),
      );
      col.sort((a, b) => score.get(a)! - score.get(b)!);
      stack(col);
    }
  }
  return clusters;
}

export function layoutAutomaton(automaton: Automaton): Drawing {
  const { states, transitions } = automaton;
  const clusters = placeClusters(automaton);
  const height = Math.max(...clusters.map((c) => -2 * c.y));
  const columns = Math.max(...clusters.map((c) => c.column)) + 1;
  const columnGap = Math.max(150, (height * ASPECT) / columns);

  const nodes: Node[] = new Array(states.length);
  for (const c of clusters)
    c.members.forEach((s, i) => {
      const { ending } = states[s];
      const r = ending ? R_END : R;
      nodes[s] = { x: c.column * columnGap, y: c.y + r + i * TURN_GAP, r, ending };
    });

  const solid: string[] = [];
  const dashed: string[] = [];
  const heads: string[] = [];
  const labels: Drawing['labels'] = [];
  let top = Infinity;
  let bottom = -Infinity;
  const head = (tip: Point, from: Point) => {
    const back = towards(tip, from, 7);
    const [nx, ny] = [(tip[1] - back[1]) * 0.36, (back[0] - tip[0]) * 0.36];
    heads.push(`M${pt(tip)}L${pt([back[0] + nx, back[1] + ny])}L${pt([back[0] - nx, back[1] - ny])}Z`);
  };

  for (const t of transitions) {
    const a = nodes[t.from];
    const b = nodes[t.to];
    const from: Point = [a.x, a.y];
    const to: Point = [b.x, b.y];
    let c1: Point;
    let c2: Point;
    if (t.from === t.to) {
      // A loop on the left, like the return arrow of a longer cycle.
      c1 = [a.x - 46, a.y + 34];
      c2 = [a.x - 46, a.y - 34];
    } else if (a.x === b.x) {
      const dy = b.y - a.y;
      const bulge = dy > 0 ? 0 : 26 - dy * 0.12;
      c1 = [a.x - bulge, a.y + dy * 0.35];
      c2 = [a.x - bulge, b.y - dy * 0.35];
    } else if (b.x < a.x) {
      // Repairs: back to the left in an arc above, clear of the arrows that led here.
      const lift = 50 + (a.x - b.x) * 0.2;
      c1 = [a.x - 20, a.y - lift];
      c2 = [b.x + 20, b.y - lift];
    } else {
      const dx = (b.x - a.x) * 0.4;
      const dy = (b.y - a.y) * 0.2;
      const bend = columns > 2 && transitions.length <= MAX_ROUTED ? leastHidden(a, b, dx, dy, nodes) : 0;
      c1 = [a.x + dx, a.y + dy + bend];
      c2 = [b.x - dx, b.y - dy + bend];
    }
    const s = towards(from, c1, a.r);
    const e = towards(to, c2, b.r);
    (t.choice ? dashed : solid).push(`M${pt(s)}C${pt(c1)} ${pt(c2)} ${pt(e)}`);
    head(e, c2);
    for (let i = 1; i < 8; i++) {
      const y = along([s, c1, c2, e], i / 8)[1];
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (transitions.length <= MAX_LABELLED) {
      // Off-centre, so the labels of arrows that cross midway stay apart.
      const u = a.x === b.x ? 0.5 : 0.36;
      const [x, y] = along([s, c1, c2, e], u);
      labels.push({ x, y, text: String(Number(t.p.toPrecision(2))) });
    }
  }

  // The arrow from nowhere into the start state.
  const tip: Point = [nodes[0].x - R, nodes[0].y];
  const tail: Point = [tip[0] - 34, tip[1]];
  solid.push(`M${pt(tail)}L${pt(tip)}`);
  head(tip, tail);

  const xs = nodes.map((n) => n.x);
  const tops = nodes.map((n) => n.y - n.r);
  const bottoms = nodes.map((n) => n.y + n.r);
  const x = Math.min(...xs) - 70;
  const y = Math.min(top, ...tops) - 30;
  return {
    nodes,
    solid: solid.join(''),
    dashed: dashed.join(''),
    heads: heads.join(''),
    labels,
    box: { x, y, w: Math.max(...xs) + R_END + 24 - x, h: Math.max(bottom, ...bottoms) + 30 - y },
    states: states.length,
    transitions: transitions.length,
  };
}
