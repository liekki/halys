// The battlefield's 3D side: one persistent renderer, scene and post chain. `build` swaps the fleets
// and re-frames; `paint` outlines groups; `pick` maps a point to a group.
import * as THREE from 'three';
import { frame, shipsOf } from './camera';
import { FOV, type View } from './tile';
import { layoutFleet } from './formation';
import { addRig, aimRig, fitBackdrop, glowTex, makePost, nebula, plumeGeo, plumeMaterial, rng, type Post, type Rig } from './lighting';
import type { Look } from './looks';
import { loadModel, PLUME } from './models';
import { Sector } from './sector';
import { covered } from './pause';
import { hull, inside, silhouettePath, type Zone } from './outline';

export interface FleetSpec {
  look: Look;
  /** Unpowered ships are drawn dark and adrift, without exhaust. */
  groups: { key: string; model: string; count: number; powered: boolean }[];
}

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface GroupLayout {
  key: string;
  /** Group bounds in CSS px. */
  box: Box;
}

export interface StageLayout {
  groups: GroupLayout[];
  attacker: Box | null;
  defender: Box | null;
}

interface BuiltSquad {
  /** The squad's group: its children are ships plus their glows (userData.glow, userData.ship). */
  obj: THREE.Group;
  attacker: boolean;
  key: string;
  zone: Zone;
}

/** What an unpowered hull's colour fades towards, and how far: an ash grey, as a dark blue hull would vanish against the sector. */
const COLD = new THREE.Color('#3b3d42'), COLDNESS = 0.8;

/** Milliseconds between frames of the slow background motion. */
const TICK = 80;

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
  private rig: Rig;
  private post: Post;
  private sector = new Sector();
  private fleets: THREE.Group[] = [];
  private squads: BuiltSquad[] = [];
  private meshes: THREE.Mesh[] = [];
  private token = 0;
  private W = 1;
  private H = 1;
  private bgKey = '';
  /** Nebula colours: attacker's, defender's. */
  private tints: [Look['tint'], Look['tint']] | null = null;
  private mask: THREE.WebGLRenderTarget | null = null;
  private white = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, side: THREE.DoubleSide });
  private outlines = new Map<string, string>();
  private caster = new THREE.Raycaster();
  private frame = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.rig = addRig(this.scene);
    this.scene.add(this.sector.mesh, this.sector.shadows, this.sector.planet.group);
    this.renderer.localClippingEnabled = true; // the planet, in two parts at the hex's sides
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false; // only when the fleets are framed, not for every outline
    this.post = makePost(this.renderer, this.scene, this.camera, 1, 1);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) this.drift();
  }

  /** Keeps the planet turning. It moves a few pixels a second, so a few frames a second do; none while the page is hidden or the scanner's camera covers it. */
  private drift() {
    let last = 0;
    const step = (now: number) => {
      this.frame = requestAnimationFrame(step);
      if (now - last < TICK || !this.fleets.length || covered.now) return;
      last = now;
      this.sector.planet.turn(now / 1000);
      this.post.composer.render();
    };
    this.frame = requestAnimationFrame(step);
  }

  /** Replaces the fleets and re-frames. Resolves null if a newer build started meanwhile. */
  async build(attacker: FleetSpec, defender: FleetSpec, view: View): Promise<StageLayout | null> {
    const token = ++this.token;
    const t0 = performance.now();
    const all = [...attacker.groups, ...defender.groups].filter((g) => g.count > 0);
    const protos = new Map(await Promise.all(all.map(async (g) => [g.model, await loadModel(g.model)] as const)));
    if (token !== this.token) return null;

    for (const f of this.fleets) {
      this.scene.remove(f);
      f.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) (o.material as THREE.Material).dispose();
      });
    }
    this.fleets = [];
    this.squads = [];
    this.outlines.clear();

    this.tints = [attacker.look.tint, defender.look.tint];
    this.setSize(view.W, view.H);

    const build = (spec: FleetSpec, seed: number, isAttacker: boolean) => {
      const side = spec.look;
      const fleet = new THREE.Group();
      const jit = rng(seed);
      const plumeMat = plumeMaterial(side.glow);
      const groups = spec.groups.filter((g) => g.count > 0);
      const placed = layoutFleet(
        groups.map((g) => ({ key: g.key, count: g.count, len: protos.get(g.model)!.meta.len, still: !!protos.get(g.model)!.meta.still, reach: protos.get(g.model)!.reach })),
      );
      for (const pg of placed) {
        const g = groups.find((x) => x.key === pg.key)!;
        const proto = protos.get(g.model)!;
        const len = proto.meta.len;
        const squad = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({ color: side.color, roughness: 0.5, metalness: 0.35, side: THREE.DoubleSide });
        if (!g.powered) {
          mat.color.lerp(COLD, COLDNESS);
          mat.roughness = 0.95;
          mat.metalness = 0;
        }
        const drift = rng(seed + 7); // its own sequence, so the other groups' ships stay as they are
        for (const [i, s] of pg.ships.entries()) {
          const ship = proto.holder.clone(true);
          ship.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            o.material = mat;
            o.castShadow = true;
          });
          ship.quaternion.copy(proto.turn);
          const pos = new THREE.Vector3(s.x, jit() * 0.05, s.z);
          ship.position.copy(pos);
          // A slight random heading keeps a fleet from looking stamped; on a still, symmetrical base it looks crooked.
          const heading = jit() * 0.06;
          if (!proto.meta.still) ship.rotateY(heading);
          if (!g.powered) {
            // Adrift: neighbours list to opposite sides, each by its own amount. Bases only lean.
            const way = i % 2 ? -1 : 1, k = proto.meta.still ? 0.35 : 1;
            ship.rotateY(-way * k * (0.2 + Math.abs(drift()) * 0.15));
            ship.rotateX(way * k * (0.4 + Math.abs(drift()) * 0.25));
          }
          squad.add(ship);
          if (!g.powered) continue;
          // Exhaust: a small hot core and a tapered plume per nozzle.
          for (const n of proto.nozzles) {
            const at = n.clone().add(pos);
            const core = new THREE.Sprite(
              new THREE.SpriteMaterial({ map: glowTex(), color: side.glow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.7 }),
            );
            core.position.copy(at);
            core.scale.setScalar(len * 0.09);
            core.userData = { glow: true, ship };
            squad.add(core);
            const plume = new THREE.Mesh(plumeGeo, plumeMat);
            plume.position.copy(at);
            plume.scale.set(len * PLUME, len * 0.045, len * 0.045);
            plume.userData = { glow: true, ship };
            squad.add(plume);
          }
        }
        squad.position.set(pg.x, 0, pg.z);
        fleet.add(squad);
        const built: BuiltSquad = { obj: squad, attacker: isAttacker, key: g.key, zone: { c: [0, 0], pts: [] } };
        squad.userData.sq = built;
        this.squads.push(built);
      }
      return fleet;
    };
    const A = build(attacker, 11, true);
    const D = build(defender, 23, false);
    this.fleets = [A, D];
    this.scene.add(A, D);
    this.meshes = [];
    for (const s of this.squads) for (const ship of shipsOf(s.obj)) ship.traverse((o) => o instanceof THREE.Mesh && this.meshes.push(o));

    const layout = this.reframe(view);
    performance.measure('stage.build', { start: t0 });
    return layout;
  }

  /** Follows a size change: re-fits the same fleets to the new field, in the same frame. */
  resize(view: View): StageLayout {
    this.setSize(view.W, view.H);
    this.outlines.clear();
    return this.reframe(view);
  }

  private reframe(view: View): StageLayout {
    const [A, D] = this.fleets;
    if (A && D) {
      const { centre, radius } = frame(A, D, this.camera, view);
      aimRig(this.rig, centre, radius);
      this.sector.place(centre, radius, this.camera, view);
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.sector.fit(view, this.renderer.getPixelRatio());
    const layout = this.measure();
    this.post.composer.render();
    return layout;
  }

  private setSize(W: number, H: number) {
    const dpr = this.renderer.getPixelRatio();
    if (W !== this.W || H !== this.H || !this.mask) {
      this.W = W;
      this.H = H;
      this.renderer.setSize(W, H, false);
      this.post.composer.setSize(W, H);
      this.mask?.dispose();
      this.mask = new THREE.WebGLRenderTarget(Math.round(W * dpr), Math.round(H * dpr));
      this.outlines.clear();
    }
    // The backdrop is painted once per pair of colours; a resize only changes which part of it shows.
    const bgKey = `${this.tints}@${dpr}`;
    if (this.tints && this.bgKey !== bgKey) {
      (this.scene.background as THREE.Texture | null)?.dispose();
      this.scene.background = nebula(...this.tints, 47, dpr);
      this.bgKey = bgKey;
    }
    fitBackdrop(this.scene.background as THREE.Texture, W, H);
  }

  /** Group zones and bounds (CSS px) from the projected mesh vertices. */
  private measure(): StageLayout {
    const { W, H } = this;
    const layout: StageLayout = { groups: [], attacker: null, defender: null };
    if (this.squads.length) {
      this.scene.updateMatrixWorld(true);
      const v = new THREE.Vector3();
      const grow = (b: Box | null, g: Box): Box => (b ? { x0: Math.min(b.x0, g.x0), x1: Math.max(b.x1, g.x1), y0: Math.min(b.y0, g.y0), y1: Math.max(b.y1, g.y1) } : { ...g });
      for (const s of this.squads) {
        const pts: [number, number][] = [];
        const box: Box = { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 };
        for (const ship of shipsOf(s.obj))
          ship.traverse((m) => {
            if (!(m instanceof THREE.Mesh)) return;
            const a = m.geometry.attributes.position, step = Math.max(1, Math.floor(a.count / 150));
            for (let i = 0; i < a.count; i += step) {
              v.fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld).project(this.camera);
              const x = ((v.x + 1) / 2) * W, y = ((1 - v.y) / 2) * H;
              pts.push([x, y]);
              box.x0 = Math.min(box.x0, x);
              box.x1 = Math.max(box.x1, x);
              box.y0 = Math.min(box.y0, y);
              box.y1 = Math.max(box.y1, y);
            }
          });
        s.zone = hull(pts, 6);
        layout.groups.push({ key: s.key, box });
        if (s.attacker) layout.attacker = grow(layout.attacker, box);
        else layout.defender = grow(layout.defender, box);
      }
    }
    return layout;
  }

  /** The group under a point (CSS px in the canvas): a hit ship first, else the nearest zone containing it. */
  pick(x: number, y: number): string | null {
    const ndc = new THREE.Vector2((x / this.W) * 2 - 1, -(y / this.H) * 2 + 1);
    this.caster.setFromCamera(ndc, this.camera);
    let o: THREE.Object3D | null = this.caster.intersectObjects(this.meshes, false)[0]?.object ?? null;
    while (o && !o.userData.sq) o = o.parent;
    if (o) return (o.userData.sq as BuiltSquad).key;
    const d = (s: BuiltSquad) => Math.hypot(s.zone.c[0] - x, s.zone.c[1] - y);
    return this.squads.filter((s) => inside(s.zone, x, y)).sort((a, b) => d(a) - d(b))[0]?.key ?? null;
  }

  /** Draws the scene and returns the outlines that mark the hovered and selected groups; the ships themselves don't change. */
  paint(hover: string | null, selected: string | null): { hover: string; selected: string } {
    const out = { hover: hover && hover !== selected ? this.outline(hover) : '', selected: selected ? this.outline(selected) : '' };
    this.post.composer.render();
    return out;
  }

  private outline(key: string): string {
    const s = this.squads.find((x) => x.key === key);
    if (!s || !this.mask) return '';
    if (!this.outlines.has(key)) this.outlines.set(key, silhouettePath(this.renderer, this.scene, this.camera, shipsOf(s.obj), this.mask, this.white));
    return this.outlines.get(key)!;
  }

  dispose() {
    this.token++;
    cancelAnimationFrame(this.frame);
    this.mask?.dispose();
    this.sector.dispose();
    this.post.composer.dispose();
    this.renderer.dispose();
  }
}
