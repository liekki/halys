// The battlefield's 3D side: one persistent renderer, scene and post chain. `build` swaps the fleets
// and re-frames; `paint` highlights groups; `pick` maps a point to a group.
import * as THREE from 'three';
import { frame, shipsOf, type Squad } from './camera';
import { layoutFleet } from './formation';
import { addRig, aimRig, fitBackdrop, focus, glowTex, makePost, nebula, plumeGeo, plumeMaterial, rng, SIDES, type Look, type Post, type Rig } from './lighting';
import { loadModel, MODELS } from './models';
import { hull, inside, silhouettePath, type Zone } from './outline';

export interface FleetSpec {
  look: Look;
  groups: { key: string; model: string; count: number; initiative: number }[];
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

interface BuiltSquad extends Squad {
  key: string;
  mat: THREE.MeshStandardMaterial;
  zone: Zone;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
  private rig: Rig;
  private post: Post;
  private fleets: THREE.Group[] = [];
  private squads: BuiltSquad[] = [];
  private meshes: THREE.Mesh[] = [];
  private token = 0;
  private W = 1;
  private H = 1;
  private bgKey = '';
  private look: Look = 'neutral';
  /** Current framing: lens shift (NDC) and focus distances, kept across resizes. */
  private shift = 0;
  private framed: { distance: number; dist: number } | null = null;
  private mask: THREE.WebGLRenderTarget | null = null;
  private white = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, side: THREE.DoubleSide });
  private outlines = new Map<string, string>();
  private caster = new THREE.Raycaster();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.rig = addRig(this.scene);
    this.post = makePost(this.renderer, this.scene, this.camera, 1, 1);
  }

  /** Replaces the fleets and re-frames. Resolves null if a newer build started meanwhile. */
  async build(attacker: FleetSpec, defender: FleetSpec, W: number, H: number, bottom = 0, colW = W, top = 0): Promise<StageLayout | null> {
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

    this.look = defender.look;
    this.setSize(W, H);

    const build = (spec: FleetSpec, seed: number, isAttacker: boolean) => {
      const side = SIDES[spec.look];
      const fleet = new THREE.Group();
      const jit = rng(seed);
      const plumeMat = plumeMaterial(side.glow);
      const groups = spec.groups.filter((g) => g.count > 0);
      const placed = layoutFleet(
        groups.map((g) => ({ key: g.key, count: g.count, initiative: g.initiative, len: MODELS[g.model].len, still: !!MODELS[g.model].still })),
      );
      for (const pg of placed) {
        const g = groups.find((x) => x.key === pg.key)!;
        const proto = protos.get(g.model)!;
        const len = proto.meta.len;
        const squad = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({ color: side.color, roughness: 0.5, metalness: 0.35, side: THREE.DoubleSide });
        mat.emissive = new THREE.Color(side.glow);
        mat.emissiveIntensity = 0;
        for (const s of pg.ships) {
          const ship = proto.holder.clone(true);
          ship.traverse((o) => {
            if (o instanceof THREE.Mesh) o.material = mat;
          });
          ship.quaternion.copy(proto.turn);
          const pos = new THREE.Vector3(s.x, jit() * 0.15, s.z);
          ship.position.copy(pos);
          ship.rotateY(jit() * 0.06);
          squad.add(ship);
          // Exhaust: a small hot core and a tapered plume per nozzle.
          for (const n of proto.nozzles) {
            const at = n.clone().add(pos);
            const core = new THREE.Sprite(
              new THREE.SpriteMaterial({ map: glowTex(), color: side.glow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.9 }),
            );
            core.position.copy(at);
            core.scale.setScalar(len * 0.12);
            core.userData = { glow: true, ship };
            squad.add(core);
            const plume = new THREE.Mesh(plumeGeo, plumeMat);
            plume.position.copy(at);
            plume.scale.set(len * 0.55, len * 0.055, len * 0.055);
            plume.userData = { glow: true, ship };
            squad.add(plume);
          }
        }
        squad.position.set(pg.x, 0, pg.z);
        fleet.add(squad);
        const built: BuiltSquad = { obj: squad, attacker: isAttacker, key: g.key, mat, zone: { c: [0, 0], pts: [] } };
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

    if (this.squads.length) {
      const f = frame(A, D, this.squads, this.scene, this.camera, W, H, bottom, colW, top);
      this.shift = f.shift;
      this.framed = { distance: this.camera.position.distanceTo(f.centre), dist: f.dist };
      aimRig(this.scene, this.rig, this.camera, f.centre, f.dist);
      focus(this.post, this.framed.distance, f.dist, W);
    }
    const layout = this.measure();
    this.post.composer.render();
    performance.measure('stage.build', { start: t0 });
    return layout;
  }

  /**
   * Follows a size change right away, without re-framing: same camera, new aspect and lens shift (so
   * nothing is stretched), backdrop repainted at the new size, zones re-measured. Call `build` again
   * once resizing settles to re-frame.
   */
  resize(W: number, H: number): StageLayout {
    this.setSize(W, H);
    if (this.framed) focus(this.post, this.framed.distance, this.framed.dist, W);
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
    this.camera.aspect = W / H;
    this.camera.setViewOffset(W, H, 0, (this.shift * H) / 2, W, H);
    this.camera.updateProjectionMatrix();
    // The backdrop is painted once per look; a resize only changes which part of it shows.
    const bgKey = `${this.look}@${dpr}`;
    if (this.bgKey !== bgKey) {
      (this.scene.background as THREE.Texture | null)?.dispose();
      this.scene.background = nebula(SIDES[this.look].tint, 47, dpr);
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

  /** Highlights the hovered and selected groups; returns their outline paths. */
  paint(hover: string | null, selected: string | null): { hover: string; selected: string } {
    for (const s of this.squads) s.mat.emissiveIntensity = s.key === selected ? 0.16 : s.key === hover ? 0.08 : 0;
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
    this.mask?.dispose();
    this.post.composer.dispose();
    this.renderer.dispose();
  }
}
