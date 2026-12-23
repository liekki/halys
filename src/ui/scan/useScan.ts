// A scan from camera to accepted blueprint: which screen is showing, and the draft being reviewed.
// Nothing here touches the battle; the panel applies the draft when the user accepts it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { saveTiming } from './saveScan';
import { askForMotion } from '../../scan/camera';
import { withSettled } from '../../scan/live';
import { apply, cornersOf, homography, sameBoard, type Board, type Point, type Rgba } from '../../scan/geometry';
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
  /** The slots lie as on `species`' own board, so they can't be taken for another's. */
  fixed: boolean;
  /** The species was looked for in full, so if it isn't known now it won't be. */
  checked: boolean;
  /** The outline seems to lie on another ship's blueprint. */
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

/** ms the camera shows that it has everything, before the review opens. */
export const CAUGHT = 450;

export type Stage =
  /** `caught`: all slots, once settled. */
  | { at: 'camera'; motion: Promise<boolean>; caught?: SlotReading[] }
  | { at: 'reading' }
  | { at: 'corners'; photo: Rgba; corners: Point[]; note: string; snap?: boolean }
  | { at: 'review'; photo: Rgba; corners: Point[]; draft: Draft };

/** Where to start the corners on a photo taken without the outline. */
function middleOf(photo: Rgba, b: Board): Point[] {
  const s = Math.min((photo.width * 0.8) / b.w, (photo.height * 0.8) / b.h);
  return cornersOf(b).map(([x, y]) => [(photo.width - b.w * s) / 2 + x * s, (photo.height - b.h * s) / 2 + y * s]);
}

/** The same place's corners for a blueprint laid out otherwise: both start at the same top left. */
function reframed(corners: Point[], from: Board, to: Board): Point[] {
  const h = homography(cornersOf(from), corners);
  return h ? cornersOf(to).map((p) => apply(h, p)) : corners;
}

/** What a species' blueprint is read by. */
export interface Plan {
  species: string;
  board: Board;
  bigger: Board[];
  candidates: (string | null)[][];
  /** Compares the readings with the species' board (checkSpecies). */
  check: (r: SlotReading[], m: Marks) => { readings: SlotReading[]; others: string[] };
}

/** `planFor` gives null for species that aren't in play or lack the ship. */
export function useScan(chosen: string, shipType: ShipType, planFor: (species: string) => Plan | null) {
  /** The species whose outline is used: the chosen one's, until the strip names one whose slots lie otherwise. */
  const [laid, setLaid] = useState(chosen);
  const plan = useRef<Plan | null>(null);
  const layOut = (p: Plan) => {
    plan.current = p;
    setLaid(p.species);
  };
  const judge = (r: SlotReading[], m: Marks) => {
    const p = plan.current!, got = p.check(r, m), fixed = p.species !== chosen;
    return { readings: got.readings, others: fixed ? [p.species] : got.others, fixed };
  };
  const [data, setData] = useState<{ tiles: TilesFile | null; model: ArrayBuffer | null; species: ArrayBuffer | null }>({ tiles: null, model: null, species: null });
  const [stage, setStage] = useState<Stage | null>(null);
  const crewRef = useRef<Crew | null>(null);
  const live = useRef<LiveScan | null>(null);
  /** Changes when the screen does: answers to an older one are ignored. */
  const turn = useRef(0);

  useEffect(() => {
    let on = true;
    void Promise.all([loadTiles(), loadModel('parts'), loadModel('species')]).then(([tiles, model, species]) => on && setData({ tiles, model, species }));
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
  const show = (r: PhotoReading, photo: Rgba, placed: Point[], first: boolean, settled: SlotReading[], info: LiveInfo, checked = true) => {
    const { corners, marks, larger } = r, { readings, others, fixed } = judge(withSettled(r.readings, settled), marks);
    const unsure = readings.filter((x) => !x.sure).map((x) => x.slot);
    // Mostly guesses usually means the outline was off: fix that before checking parts.
    if (first && unsure.length > readings.length / 2 && !others.length) return setStage({ at: 'corners', photo, corners, note: 'Hard to read. Drag the corners so the lines sit on the slot edges.' });
    const slots: (string | null)[] = [], runnerUp: (string | null)[] = [];
    for (const x of readings) {
      slots[x.slot] = x.part;
      runnerUp[x.slot] = x.runnerUp;
    }
    setStage({ at: 'review', photo, corners, draft: { slots, unsure, runnerUp, others, fixed, checked: checked && !!data.species, larger, species: others.length === 1 ? others[0] : null, read: { slots, unsure, runnerUp, others, marks, placed, by: data.model ? 'model' : 'matching', live: info } } });
  };

  const read = async (photo: Rgba, corners: Point[], first: boolean, snap: boolean) => {
    // Once the corners are corrected by hand, what was read with other corners no longer counts.
    let settled = first ? (live.current?.settled() ?? []) : [];
    const info = liveInfo(settled, false), since = performance.now(), mine = ++turn.current;
    setStage({ at: 'reading' });
    try {
      const ask = (at: Point[], snap: boolean) => {
        const { board, bigger, candidates } = plan.current!;
        return getCrew().ask('reader', 'photo', { photo, corners: at, snap, board, bigger, shipType, candidates });
      };
      let r = await ask(corners, snap);
      if (mine !== turn.current) return;
      if (first) r.marks.named ??= live.current?.named() ?? null;
      const was = plan.current!, own = r.marks.named && !r.larger ? planFor(r.marks.named) : null;
      if (own && !sameBoard(own.board, was.board)) {
        layOut(own);
        settled = [];
        corners = reframed(r.corners, was.board, own.board);
        r = await ask(corners, true);
        if (mine !== turn.current) return;
      }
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
    if (!('photo' in got)) {
      const own = got.wrong && 'species' in got.wrong ? planFor(got.wrong.species) : null;
      if (!own) return got;
      // Another outline is needed: go on with that one.
      layOut(own);
      live.current = newLive();
      return { settled: [], maybe: [], wrong: null };
    }
    const { photo, corners, placed, settled, named } = got;
    // Two long pulses: many phones' motors barely start within a short one.
    const info = liveInfo(settled, true, navigator.vibrate?.([90, 60, 90]) ?? null), none: Marks = { named, energy: null, shield: false, initiative: null }, since = performance.now();
    const leaving = ++turn.current;
    setStage((s) => (s?.at === 'camera' ? { ...s, caught: settled } : s));
    logTiming(info, since);
    // The checks below begin meanwhile; what they find waits for the review to be there.
    const shown = new Promise((r) => setTimeout(r, CAUGHT)).then(() => {
      if (leaving === turn.current) show({ readings: settled, corners, marks: none, larger: false }, photo, placed, true, settled, info, false);
    });
    // What takes longer than anyone should wait for is added to the review when it is there: the marks,
    // which can show it's another species' board, then the outline lined up and a closer look all round.
    const add = (more: Partial<Draft> & { marks: Marks }, to = corners) =>
      setStage((s) => {
        if (s?.at !== 'review' || s.photo !== photo || s.corners !== corners) return s;
        const { marks: seen, ...rest } = more, marks = { ...seen, named: s.draft.read.marks.named ?? seen.named }, { others } = judge(settled, marks), same = others.join() === s.draft.others.join();
        return { ...s, corners: to, draft: { ...s.draft, ...rest, others, species: same ? s.draft.species : others.length === 1 ? others[0] : null, read: { ...s.draft.read, others, marks } } };
      });
    const c = getCrew(), { board, bigger } = plan.current!;
    void Promise.all([
      c.ask('checker', 'marks', { photo, board, outlines: [corners, placed], shipType }).then((marks) => shown.then(() => add({ marks }))),
      c.ask('aligner', 'finish', { photo, board, corners, held: placed, bigger, shipType }),
    ])
      .then(([, m]) => shown.then(() => add({ marks: m.marks, larger: m.larger, checked: !!data.species }, m.corners)))
      .catch(() => {});
    return null;
  };

  const newLive = () => {
    const { board, bigger, candidates, check } = plan.current!;
    return liveScan(getCrew(), board, bigger, shipType, candidates, (r) => {
      // A slot that can't be empty but looks it isn't believed, unless this is another species' board.
      const { readings, others } = check(r, { energy: null, shield: false, initiative: null }), sure = readings.filter((x) => x.sure);
      return { sure, complete: r.length === board.slots.length && (sure.length === r.length || others.length > 0) };
    });
  };

  const close = useCallback(() => {
    turn.current++;
    setStage(null);
  }, []);

  const inDraft = (f: (d: Draft) => Draft) => setStage((s) => (s?.at === 'review' ? { ...s, draft: f(s.draft) } : s));

  return {
    available: !!(data.tiles || data.model),
    stage,
    /** The species whose outline is shown. */
    laid,
    /** Call straight from the tap: iPhones only then allow asking for tilt. */
    start: () => {
      turn.current++;
      getCrew().ready();
      layOut(planFor(chosen)!);
      live.current = newLive();
      setStage({ at: 'camera', motion: askForMotion() });
    },
    /** Only the model is quick enough to read the live picture. */
    look: data.model ? look : null,
    close,
    /** `corners` is null when the photo was taken without the outline. */
    photo: (photo: Rgba, corners: Point[] | null) =>
      corners ? void read(photo, corners, true, true) : setStage({ at: 'corners', photo, corners: middleOf(photo, plan.current!.board), snap: true, note: 'Drag the corners so the lines sit on the slot edges.' }),
    confirmCorners: (photo: Rgba, corners: Point[], snap = false) => void read(photo, corners, false, snap),
    seen: (slot: number) => inDraft((d) => ({ ...d, unsure: d.unsure.filter((x) => x !== slot) })),
    setSpecies: (species: string | null) => inDraft((d) => ({ ...d, species })),
    setPart: (slot: number, part: string | null) => inDraft((d) => ({ ...d, slots: d.slots.map((p, i) => (i === slot ? part : p)) })),
  };
}
