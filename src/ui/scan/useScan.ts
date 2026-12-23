// A scan from camera to accepted blueprint: which screen is showing, and the draft being reviewed.
// Nothing here touches the battle; the panel applies the draft when the user accepts it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { askForMotion } from '../../scan/camera';
import { votes, withSettled } from '../../scan/live';
import { cornersOf, type Board, type Point, type Rgba } from '../../scan/geometry';
import { loadModel, loadTiles, type TilesFile } from '../../scan/references';
import type { ShipType } from '../../data/types';
import type { Marks } from '../../scan/marks';
import type { SlotReading } from '../../scan/recognise';
import type { ReadRequest, ReadResponse } from '../../scan/worker';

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
  read: { slots: (string | null)[]; unsure: number[]; runnerUp: (string | null)[]; others: string[]; marks: Marks; placed: Point[]; by: 'model' | 'matching'; matching?: (string | null)[]; matchingUnsure?: number[]; live: LiveInfo };
  /** The photographed blueprint, straightened. */
  flat: Rgba;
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
export function useScan(board: Board, shipType: ShipType, candidates: (string | null)[][], check: (r: SlotReading[], m: Marks) => { readings: SlotReading[]; others: string[] }) {
  const [data, setData] = useState<{ tiles: TilesFile | null; model: ArrayBuffer | null }>({ tiles: null, model: null });
  const [stage, setStage] = useState<Stage | null>(null);
  const worker = useRef<Worker | null>(null);
  const lastId = useRef(0);
  const live = useRef({ votes: votes(), since: 0 });

  useEffect(() => {
    let on = true;
    void Promise.all([loadTiles(), loadModel()]).then(([tiles, model]) => on && setData({ tiles, model }));
    return () => {
      on = false;
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);

  const getWorker = () => (worker.current ??= new Worker(new URL('../../scan/worker.ts', import.meta.url), { type: 'module' }));

  const read = (photo: Rgba, placed: Point[], first: boolean, snap: boolean, finished: { buzzed: boolean | null } | null = null) => {
    // Once the corners are corrected by hand, what was read with other corners no longer counts.
    const settled = first ? live.current.votes.settled() : [];
    const info: LiveInfo = { finished: !!finished, buzzed: finished?.buzzed ?? null, frames: live.current.votes.frames(), ms: Math.round(performance.now() - live.current.since), settled: settled.map(({ slot, part }) => ({ slot, part })) };
    const id = ++lastId.current, failed = (why: string) => setStage({ at: 'corners', photo, corners: placed, note: `Couldn’t read the photo: ${why}` });
    setStage({ at: 'reading' });
    const w = getWorker();
    w.onerror = () => {
      w.terminate();
      worker.current = null;
      if (id === lastId.current) failed('something went wrong. Try again.');
    };
    w.onmessage = (e: MessageEvent<ReadResponse>) => {
      const r = e.data;
      if (r.id !== lastId.current) return;
      if ('error' in r) return failed(r.error);
      if ('live' in r) return;
      const { corners, marks } = r, { readings, others } = check(withSettled(r.readings, settled), marks);
      const unsure = readings.filter((x) => !x.sure).map((x) => x.slot);
      // Mostly guesses usually means the outline was off: fix that before checking parts.
      if (first && unsure.length > readings.length / 2 && !others.length) return setStage({ at: 'corners', photo, corners, note: 'Hard to read. Drag the corners so the lines sit on the slot edges.' });
      const slots: (string | null)[] = [], runnerUp: (string | null)[] = [];
      for (const x of readings) {
        slots[x.slot] = x.part;
        runnerUp[x.slot] = x.runnerUp;
      }
      setStage({ at: 'review', photo, corners, draft: { slots, unsure, runnerUp, others, species: others.length === 1 ? others[0] : null, read: { slots, unsure, runnerUp, others, marks, placed, by: data.model ? 'model' : 'matching', matching: r.compared && slots.map((_, i) => r.compared!.find((x) => x.slot === i)!.part), matchingUnsure: r.compared?.filter((x) => !x.sure).map((x) => x.slot), live: info }, flat: r.flat } });
    };
    w.postMessage({ id, ...data, photo, corners: placed, snap, board, shipType, candidates } satisfies ReadRequest);
  };

  /**
   * Reads one frame of the live picture and gives the slots settled so far, or null when the reading
   * failed for good. Once all are settled it goes on to the review by itself.
   */
  const look = (photo: Rgba, placed: Point[]): Promise<SlotReading[] | null> => {
    const id = ++lastId.current, w = getWorker();
    return new Promise((resolve) => {
      w.onerror = () => {
        w.terminate();
        worker.current = null;
        resolve(null);
      };
      w.onmessage = (e: MessageEvent<ReadResponse>) => {
        const r = e.data;
        if (r.id !== lastId.current) return;
        const all = live.current.votes;
        if ('live' in r) all.add(r.live, performance.now());
        // A slot that can't be empty but looks it isn't settled, unless this is another species' board.
        const { readings, others } = check(all.settled(), { energy: null, initiative: null }), settled = readings.filter((x) => x.sure);
        if (readings.length === board.slots.length && (settled.length === readings.length || others.length)) {
          // Two long pulses: many phones' motors barely start within a short one.
          const buzzed = navigator.vibrate?.([90, 60, 90]) ?? null;
          read(photo, placed, true, true, { buzzed });
        }
        resolve(settled);
      };
      w.postMessage({ id, ...data, photo, corners: placed, snap: true, live: true, board, shipType, candidates } satisfies ReadRequest);
    });
  };

  const close = useCallback(() => {
    lastId.current++; // an answer still on its way is ignored
    setStage(null);
  }, []);

  const inDraft = (f: (d: Draft) => Draft) => setStage((s) => (s?.at === 'review' ? { ...s, draft: f(s.draft) } : s));

  return {
    available: !!(data.tiles || data.model),
    stage,
    /** Call straight from the tap: iPhones only then allow asking for tilt. */
    start: () => {
      live.current = { votes: votes(), since: performance.now() };
      setStage({ at: 'camera', motion: askForMotion() });
    },
    /** Only the model is quick enough to read the live picture. */
    look: data.model ? look : null,
    close,
    /** `corners` is null when the photo was taken without the outline. */
    photo: (photo: Rgba, corners: Point[] | null) =>
      corners ? read(photo, corners, true, true) : setStage({ at: 'corners', photo, corners: middleOf(photo, board), snap: true, note: 'Drag the corners so the lines sit on the slot edges.' }),
    confirmCorners: (photo: Rgba, corners: Point[], snap = false) => read(photo, corners, false, snap),
    adjust: () => setStage((s) => (s?.at === 'review' ? { at: 'corners', photo: s.photo, corners: s.corners, note: 'Drag the corners so the lines sit on the slot edges.' } : s)),
    seen: (slot: number) => inDraft((d) => ({ ...d, unsure: d.unsure.filter((x) => x !== slot) })),
    setSpecies: (species: string | null) => inDraft((d) => ({ ...d, species })),
    setPart: (slot: number, part: string | null) => inDraft((d) => ({ ...d, slots: d.slots.map((p, i) => (i === slot ? part : p)) })),
  };
}
