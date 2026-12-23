// A scan from camera to accepted blueprint: which screen is showing, and the draft being reviewed.
// Nothing here touches the battle; the panel applies the draft when the user accepts it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { saveTiming } from './saveScan';
import { askForMotion } from '../../scan/camera';
import { withSettled } from '../../scan/live';
import { cornersOf, type Board, type Point, type Rgba } from '../../scan/geometry';
import { loadModel, loadTiles, type TilesFile } from '../../scan/references';
import type { ShipType } from '../../data/types';
import type { Marks } from '../../scan/marks';
import type { SlotReading } from '../../scan/recognise';
import { covered } from '../../scene/pause';
import { crew, type Crew } from './crew';
import { liveScan, type Grab, type LiveScan, type Seen } from './liveScan';
import type { PhotoReading } from '../../scan/worker';

export interface Draft {
  slots: (string | null)[];
  /** Slots the user should check; a slot leaves the list once tapped. */
  unsure: number[];
  runnerUp: (string | null)[];
  /** Species whose board this could be, when it can't be the chosen one's. */
  others: string[];
  /** The species the user picked from those. */
  species: string | null;
  /** What the scanner read, before the user changed or checked anything. */
  read: { slots: (string | null)[]; unsure: number[]; runnerUp: (string | null)[]; others: string[]; marks: Marks; placed: Point[]; by: 'model' | 'matching'; live: LiveInfo };
  /** The photographed blueprint, straightened. */
  flat: Rgba;
  /** The outline seems to lie on part of a bigger ship's blueprint. */
  larger: boolean;
}

/** What the live picture had come to when the photo was taken; saved with test scans. */
export interface LiveInfo {
  /** Whether it finished by itself, without the shutter. */
  finished: boolean;
  /** Whether the browser took the request to buzz; null = it can't, or wasn't asked. */
  buzzed: boolean | null;
  frames: number;
  ms: number;
  settled: { slot: number; part: string | null }[];
}

export type Stage =
  | { at: 'camera'; motion: Promise<boolean> }
  | { at: 'reading' }
  | { at: 'corners'; photo: Rgba; corners: Point[]; note: string; snap?: boolean }
  | { at: 'review'; photo: Rgba; corners: Point[]; draft: Draft };

/** Where to start the corners on a photo taken without the outline. */
function middleOf(photo: Rgba, b: Board): Point[] {
  const s = Math.min((photo.width * 0.8) / b.w, (photo.height * 0.8) / b.h);
  return cornersOf(b).map(([x, y]) => [(photo.width - b.w * s) / 2 + x * s, (photo.height - b.h * s) / 2 + y * s]);
}

/** `check` compares the readings with the chosen species' board (checkSpecies). */
export function useScan(board: Board, bigger: Board[], shipType: ShipType, candidates: (string | null)[][], check: (r: SlotReading[], m: Marks) => { readings: SlotReading[]; others: string[] }) {
  const [data, setData] = useState<{ tiles: TilesFile | null; model: ArrayBuffer | null }>({ tiles: null, model: null });
  const [stage, setStage] = useState<Stage | null>(null);
  const crewRef = useRef<Crew | null>(null);
  const live = useRef<LiveScan | null>(null);
  /** Changes when the screen does: answers to an older one are ignored. */
  const turn = useRef(0);

  useEffect(() => {
    let on = true;
    void Promise.all([loadTiles(), loadModel()]).then(([tiles, model]) => on && setData({ tiles, model }));
    return () => {
      on = false;
      crewRef.current?.stop();
      crewRef.current = null;
    };
  }, []);
  // Behind a full-screen view the battlefield needn't move.
  const covers = !!stage && stage.at !== 'review';
  useEffect(() => {
    covered.now = covers;
    return () => void (covered.now = false);
  }, [covers]);

  const getCrew = () => (crewRef.current ??= crew(data));

  /** What the live picture had come to by now. */
  const liveInfo = (settled: SlotReading[], finished: boolean, buzzed: boolean | null = null): LiveInfo => ({ finished, buzzed, frames: live.current?.frames() ?? 0, ms: live.current?.ms() ?? 0, settled: settled.map(({ slot, part }) => ({ slot, part })) });
  const logTiming = (info: LiveInfo, since: number) => import.meta.env.DEV && saveTiming({ shipType, ...info, review: Math.round(performance.now() - since), each: live.current?.timing });

  /** Shows what was read, or asks for better corners. */
  const show = (r: PhotoReading, photo: Rgba, placed: Point[], first: boolean, settled: SlotReading[], info: LiveInfo) => {
    const { corners, marks, larger } = r, { readings, others } = check(withSettled(r.readings, settled), marks);
    const unsure = readings.filter((x) => !x.sure).map((x) => x.slot);
    // Mostly guesses usually means the outline was off: fix that before checking parts.
    if (first && unsure.length > readings.length / 2 && !others.length) return setStage({ at: 'corners', photo, corners, note: 'Hard to read. Drag the corners so the lines sit on the slot edges.' });
    const slots: (string | null)[] = [], runnerUp: (string | null)[] = [];
    for (const x of readings) {
      slots[x.slot] = x.part;
      runnerUp[x.slot] = x.runnerUp;
    }
    setStage({ at: 'review', photo, corners, draft: { slots, unsure, runnerUp, others, larger, species: others.length === 1 ? others[0] : null, read: { slots, unsure, runnerUp, others, marks, placed, by: data.model ? 'model' : 'matching', live: info }, flat: r.flat } });
  };

  const read = async (photo: Rgba, corners: Point[], first: boolean, snap: boolean) => {
    // Once the corners are corrected by hand, what was read with other corners no longer counts.
    const settled = first ? (live.current?.settled() ?? []) : [], info = liveInfo(settled, false), since = performance.now(), mine = ++turn.current;
    setStage({ at: 'reading' });
    try {
      const r = await getCrew().ask('reader', 'photo', { photo, corners, snap, board, bigger, shipType, candidates });
      if (mine !== turn.current) return;
      if (first) logTiming(info, since);
      show(r, photo, corners, first, settled, info);
    } catch (e) {
      if (mine === turn.current) setStage({ at: 'corners', photo, corners, note: `Couldn’t read the photo: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  /**
   * Reads one frame of the live picture and gives what it has shown so far, or null to stop. Once all
   * slots are settled, and not on a bigger ship, it goes to the review by itself.
   */
  const look = async (grab: Grab): Promise<Seen | null> => {
    const mine = turn.current, scan = live.current;
    if (!scan) return null;
    const got = await scan.look(grab).catch(() => null);
    if (mine !== turn.current || !got) return null;
    if (!('photo' in got)) return got;
    const { photo, flat, corners, placed, settled } = got;
    // Two long pulses: many phones' motors barely start within a short one.
    const info = liveInfo(settled, true, navigator.vibrate?.([90, 60, 90]) ?? null), none: Marks = { energy: null, initiative: null }, since = performance.now();
    turn.current++;
    show({ readings: settled, corners, flat, marks: none, larger: false }, photo, placed, true, settled, info);
    logTiming(info, since);
    // What takes longer than anyone should wait for is added to the review when it is there: the marks,
    // which can show it's another species' board, then the outline lined up and a closer look all round.
    const add = (more: Partial<Draft> & { marks: Marks }, to = corners) =>
      setStage((s) => {
        if (s?.at !== 'review' || s.photo !== photo || s.corners !== corners) return s;
        const { marks, ...rest } = more, { others } = check(settled, marks), same = others.join() === s.draft.others.join();
        return { ...s, corners: to, draft: { ...s.draft, ...rest, others, species: same ? s.draft.species : others.length === 1 ? others[0] : null, read: { ...s.draft.read, others, marks } } };
      });
    const c = getCrew();
    void Promise.all([
      c.ask('checker', 'marks', { photo, board, outlines: [corners, placed], shipType }).then((marks) => add({ marks })),
      c.ask('aligner', 'finish', { photo, board, corners, held: placed, bigger, shipType }),
    ])
      .then(([, m]) => add({ marks: m.marks, flat: m.flat, larger: m.larger }, m.corners))
      .catch(() => {});
    return null;
  };

  const close = useCallback(() => {
    turn.current++;
    setStage(null);
  }, []);

  const inDraft = (f: (d: Draft) => Draft) => setStage((s) => (s?.at === 'review' ? { ...s, draft: f(s.draft) } : s));

  return {
    available: !!(data.tiles || data.model),
    stage,
    /** Call straight from the tap: iPhones only then allow asking for tilt. */
    start: () => {
      turn.current++;
      getCrew().ready();
      live.current = liveScan(getCrew(), board, bigger, candidates, (r) => {
        // A slot that can't be empty but looks it isn't believed, unless this is another species' board.
        const { readings, others } = check(r, { energy: null, initiative: null }), sure = readings.filter((x) => x.sure);
        return { sure, complete: r.length === board.slots.length && (sure.length === r.length || others.length > 0) };
      });
      setStage({ at: 'camera', motion: askForMotion() });
    },
    /** Only the model is quick enough to read the live picture. */
    look: data.model ? look : null,
    close,
    /** `corners` is null when the photo was taken without the outline. */
    photo: (photo: Rgba, corners: Point[] | null) =>
      corners ? void read(photo, corners, true, true) : setStage({ at: 'corners', photo, corners: middleOf(photo, board), snap: true, note: 'Drag the corners so the lines sit on the slot edges.' }),
    confirmCorners: (photo: Rgba, corners: Point[], snap = false) => void read(photo, corners, false, snap),
    adjust: () => setStage((s) => (s?.at === 'review' ? { at: 'corners', photo: s.photo, corners: s.corners, note: 'Drag the corners so the lines sit on the slot edges.' } : s)),
    seen: (slot: number) => inDraft((d) => ({ ...d, unsure: d.unsure.filter((x) => x !== slot) })),
    setSpecies: (species: string | null) => inDraft((d) => ({ ...d, species })),
    setPart: (slot: number, part: string | null) => inDraft((d) => ({ ...d, slots: d.slots.map((p, i) => (i === slot ? part : p)) })),
  };
}
