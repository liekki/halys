// One go at reading the live picture, from opening the camera until every slot is settled.
import type { Board, Point, Rgba } from '../../scan/geometry';
import { votes } from '../../scan/live';
import type { SlotReading } from '../../scan/recognise';
import type { Frame } from '../../scan/worker';
import type { Crew } from './crew';
import type { FrameTiming } from './saveScan';

/** The camera's picture now, with the outline's corners in it. */
export type Grab = () => Promise<{ frame: Frame; corners: Point[] } | null>;

/** What the live picture has given so far. */
export interface Seen {
  settled: SlotReading[];
  /** Read once, not settled yet. */
  maybe: SlotReading[];
  /** The outline lies on part of a bigger ship's blueprint. */
  larger: boolean;
}
export interface Finished {
  photo: Rgba;
  flat: Rgba;
  corners: Point[];
  placed: Point[];
  settled: SlotReading[];
}

/** All slots are read every this many frames, in between only those not settled. */
const ALL_EVERY = 3;
/** Parts once seen to be on a bigger ship need this many checks in a row that say otherwise: a shaky frame can miss it. */
const CLEAR = 3;
const REST_ALIGN = 300; // ms between two goes at lining up the outline, to spare the battery

export function liveScan(crew: Crew, board: Board, bigger: Board[], candidates: (string | null)[][], /** The slots that can be believed, or null when these can't finish a scan. */ believe: (r: SlotReading[]) => { sure: SlotReading[]; complete: boolean }) {
  const began = performance.now(), slots = board.slots.map((s) => s.slot), timing: FrameTiming[] = [];
  let all = votes(), n = 0, shift: Point[] | null = null, aligning = false, check: { key: string; larger: Promise<boolean> } | null = null;
  const suspect = new Map<string, number>(); // parts -> clear checks still needed
  const keyOf = (readings: SlotReading[]) => [...readings].sort((a, b) => a.slot - b.slot).map((r) => r.part).join();
  const handOver = (f: Frame) => ('bitmap' in f ? [f.bitmap] : []);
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
  /** Whether this is a bigger ship's blueprint, asked once for the same parts. */
  const largerFor = (readings: SlotReading[], grab: Grab) => {
    const key = keyOf(readings);
    if (check?.key !== key) {
      const larger = !bigger.length ? Promise.resolve(false) : grab().then((g) => !!g && crew.ask('checker', 'larger', { frame: g.frame, board, outlines: shift ? [moved(g.corners), g.corners] : [g.corners], bigger }, handOver(g.frame))).catch(() => false);
      check = { key, larger };
    }
    return check.larger;
  };

  return {
    timing,
    settled: () => all.settled(),
    frames: () => n,
    ms: () => Math.round(performance.now() - began),
    /** Reads one frame. Null when there was no picture. */
    look: async (grab: Grab): Promise<Seen | Finished | null> => {
      const at = performance.now(), g = await grab();
      if (!g) return null;
      const known = new Set(all.settled().map((r) => r.slot)), some = slots.filter((s) => !known.has(s)), wanted = n++ % ALL_EVERY === 0 || !some.length ? slots : some;
      const grabbed = performance.now(), outlines = shift ? [moved(g.corners), g.corners] : [g.corners];
      const { readings, ms } = await crew.ask('reader', 'frame', { frame: g.frame, board, outlines, wanted, candidates }, handOver(g.frame));
      all.add(readings, performance.now());
      if (import.meta.env.DEV) timing.push({ at: Math.round(at - began), grab: Math.round(grabbed - at), ms, read: readings.map((x) => `${x.slot} ${x.part ?? 'empty'} ${x.fit.toFixed(2)}${x.hidden ? ' hidden' : ''}`) });
      if (!aligning && readings.some((r) => !r.sure)) void lineUp(grab);
      const latest = all.latest(), settled = all.settled(), now = believe(settled);
      // Asked as soon as every slot has been seen, so the answer is there by the time they are settled.
      if (believe(latest).complete) void largerFor(latest, grab);
      if (now.complete) {
        if (await largerFor(settled, grab)) {
          suspect.set(keyOf(settled), CLEAR);
          all = votes();
          check = null;
          return { settled: [], maybe: [], larger: true };
        }
        const left = (suspect.get(keyOf(settled)) ?? 1) - 1;
        if (left > 0) {
          suspect.set(keyOf(settled), left);
          check = null; // look again at the next frame
          return { settled: now.sure, maybe: [], larger: true };
        }
        const corners = moved(g.corners), { photo, flat } = await crew.ask('reader', 'keep', { board, corners });
        return { photo, flat, corners, placed: g.corners, settled };
      }
      return { settled: now.sure, maybe: believe(latest).sure.filter((r) => !now.sure.some((s) => s.slot === r.slot)), larger: false };
    },
  };
}
export type LiveScan = ReturnType<typeof liveScan>;
