// One go at reading the live picture, from opening the camera until every slot is settled.
import { boardOf, sameBoard, type Board, type Point, type Rgba } from '../../scan/geometry';
import { samePlace, votes } from '../../scan/live';
import type { SlotReading } from '../../scan/recognise';
import { layoutOf } from '../../data/boardLayout';
import type { ShipType } from '../../data/types';
import { speciesVotes } from '../../scan/strip';
import type { Frame, ShipCheck } from '../../scan/worker';
import type { Crew } from './crew';
import type { FrameTiming } from './saveScan';

/** The camera's picture now, with the outline's corners in it. */
export type Grab = () => Promise<{ frame: Frame; corners: Point[] } | null>;

/** What the live picture has given so far. */
export interface Seen {
  settled: SlotReading[];
  /** Read once, not settled yet. */
  maybe: SlotReading[];
  /** The outline lies on another ship's blueprint (this one's, or some bigger one's), on one of a species whose slots lie otherwise, or beside the right one. */
  wrong: { ship: ShipType | 'bigger' } | { species: string } | { beside: true } | null;
}
export interface Finished {
  photo: Rgba;
  corners: Point[];
  placed: Point[];
  settled: SlotReading[];
  /** The species named above the blueprint. */
  named: string | null;
}

const UNKNOWN: ShipCheck = { wrong: false, place: null, strip: { species: null, ship: null, guess: null } };
/** All slots are read every this many frames, in between only those not settled. */
const ALL_EVERY = 3;
/** The strip is looked at every this many frames: for the species, and as slots can stay unread because it's another blueprint. */
const STRIP_EVERY = 2;
/** Parts once seen to be on a bigger ship or beside this one, or whose place can't be told, need this many checks in a row that find nothing wrong: a shaky frame can miss it. */
const CLEAR = 3;
const REST_ALIGN = 300; // ms between two goes at lining up the outline, to spare the battery

export function liveScan(crew: Crew, board: Board, bigger: Board[], shipType: ShipType, candidates: (string | null)[][], /** The slots that can be believed, or null when these can't finish a scan. */ believe: (r: SlotReading[]) => { sure: SlotReading[]; complete: boolean }) {
  const began = performance.now(), slots = board.slots.map((s) => s.slot), timing: FrameTiming[] = [];
  let all = votes(), n = 0, shift: Point[] | null = null, aligning = false, check: { key: string; place: Point; answer: Promise<ShipCheck> } | null = null;
  const named = speciesVotes();
  let looking = false, slotPx = 0;
  const suspect = new Map<string, { left: number; wrong: Seen['wrong'] }>(); // parts -> clear checks still needed, and what was wrong
  const keyOf = (readings: SlotReading[]) => [...readings].sort((a, b) => a.slot - b.slot).map((r) => r.part).join();
  const handOver = (f: Frame) => ('bitmap' in f ? [f.bitmap] : [f.data.buffer]);
  const moved = (c: Point[]) => (shift ? c.map(([x, y], i): Point => [x + shift![i][0], y + shift![i][1]]) : c);

  /** Finds how far off the outline is held, for the frames to come. */
  const lineUp = async (grab: Grab) => {
    aligning = true;
    try {
      const g = await grab();
      if (!g) return;
      const to = await crew.ask('aligner', 'align', { frame: g.frame, board, corners: g.corners }, handOver(g.frame));
      shift = to.map(([x, y], i): Point => [x - g.corners[i][0], y - g.corners[i][1]]);
      await new Promise((r) => setTimeout(r, REST_ALIGN));
    } catch {
      // The outline is used as it is held.
    } finally {
      aligning = false;
    }
  };
  /**
   * Which ship's blueprint this is, as far as can be told; asked once for the same parts in the same place.
   * It is told by the frame just read: by the next one the phone can have moved on.
   */
  const shipFor = (readings: SlotReading[], corners: Point[], place: Point) => {
    const key = keyOf(readings);
    if (check?.key !== key || !samePlace(check.place, place)) {
      const outlines = shift ? [moved(corners), corners] : [corners];
      const answer = crew
        .ask('reader', 'keep', null)
        .then((frame) => crew.ask('checker', 'ship', { frame, board, outlines, bigger, shipType }, handOver(frame)))
        .catch(() => UNKNOWN)
        .then((c) => (named.add(c.strip), c));
      check = { key, place, answer };
    }
    return check.answer;
  };

  /** Whether a species' slots lie otherwise than those being read. */
  const laidOtherwise = (species: string | null): species is string => {
    const cols = species ? layoutOf(species, shipType) : [];
    return cols.length > 0 && !sameBoard(boardOf(cols), board);
  };
  let odd: Seen['wrong'] = null;
  /** Looks at the strip: for the species, and whether the slots can't be read because this is another blueprint. */
  const lookAbove = async (grab: Grab) => {
    if (looking) return;
    looking = true;
    const g = await grab().catch(() => null);
    if (!g) return void (looking = false);
    const { strip } = await crew.ask('checker', 'ship', { frame: g.frame, board, outlines: shift ? [moved(g.corners), g.corners] : [g.corners], bigger: [], shipType }, handOver(g.frame)).catch(() => UNKNOWN);
    looking = false;
    named.add(strip);
    const species = named.winner();
    odd = strip.ship && strip.ship !== shipType ? { ship: strip.ship } : laidOtherwise(species) ? { species } : null;
  };

  return {
    timing,
    /** The species named above the blueprint, by all looks at it. */
    named: () => named.winner(),
    settled: () => all.settled(),
    frames: () => n,
    ms: () => Math.round(performance.now() - began),
    /** Reads one frame. Null when there was no picture. */
    look: async (grab: Grab): Promise<Seen | Finished | null> => {
      const at = performance.now(), g = await grab();
      if (!g) return null;
      const known = new Set(all.settled().map((r) => r.slot)), some = slots.filter((s) => !known.has(s)), wanted = n++ % ALL_EVERY === 0 || !some.length ? slots : some;
      const grabbed = performance.now(), outlines = shift ? [moved(g.corners), g.corners] : [g.corners];
      const { readings, at: px, ms } = await crew.ask('reader', 'frame', { frame: g.frame, board, outlines, wanted, candidates }, handOver(g.frame));
      // One size for the whole scan: the outline's own changes a little as the phone leans, which would look like a move.
      slotPx ||= Math.hypot(g.corners[1][0] - g.corners[0][0], g.corners[1][1] - g.corners[0][1]) / board.w;
      const place: Point = [px[0] / slotPx, px[1] / slotPx];
      all.add(readings, performance.now(), place);
      if (import.meta.env.DEV) timing.push({ at: Math.round(at - began), grab: Math.round(grabbed - at), ms, read: readings.map((x) => `${x.slot} ${x.part ?? 'empty'} ${x.fit.toFixed(2)}${x.hidden ? ' hidden' : ''}`) });
      if (!aligning && readings.some((r) => !r.sure)) void lineUp(grab);
      const latest = all.latest(), settled = all.settled(), now = believe(settled);
      // Asked as soon as every slot has been seen, so the answer is there by the time they are settled.
      if (believe(latest).complete) {
        odd = null;
        void shipFor(latest, g.corners, place);
      } else if (n % STRIP_EVERY === 0) void lookAbove(grab);
      if (now.complete) {
        const { wrong, place: lies, strip } = await shipFor(settled, g.corners, place), species = named.winner();
        if (wrong || lies === 'beside') {
          const what: Seen['wrong'] = wrong ? { ship: strip.ship ?? 'bigger' } : { beside: true };
          suspect.set(keyOf(settled), { left: CLEAR, wrong: what });
          all = votes();
          check = null;
          return { settled: [], maybe: [], wrong: what };
        }
        if (laidOtherwise(species)) return { settled: [], maybe: [], wrong: { species } };
        // The strip can say that it is the right ship; the slots only fail to say otherwise.
        const doubt = suspect.get(keyOf(settled)) ?? { left: lies ? 1 : CLEAR, wrong: null }, left = strip.ship ? 0 : doubt.left - 1;
        if (left > 0) {
          suspect.set(keyOf(settled), { ...doubt, left });
          check = null; // look again at the next frame
          return { settled: now.sure, maybe: [], wrong: doubt.wrong };
        }
        const photo = await crew.ask('reader', 'keep', null);
        return { photo, corners: moved(g.corners), placed: g.corners, settled, named: species };
      }
      return { settled: now.sure, maybe: believe(latest).sure.filter((r) => !now.sure.some((s) => s.slot === r.slot)), wrong: odd };
    },
  };
}
export type LiveScan = ReturnType<typeof liveScan>;
