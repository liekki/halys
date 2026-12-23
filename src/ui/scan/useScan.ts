// A scan from camera to accepted blueprint: which screen is showing, and the draft being reviewed.
// Nothing here touches the battle; the panel applies the draft when the user accepts it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { askForMotion } from '../../scan/camera';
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
  read: { slots: (string | null)[]; unsure: number[]; runnerUp: (string | null)[]; others: string[]; marks: Marks; placed: Point[]; by: 'model' | 'matching'; matching?: (string | null)[]; matchingUnsure?: number[] };
  /** The photographed blueprint, straightened. */
  flat: Rgba;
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

  useEffect(() => {
    let on = true;
    void Promise.all([loadTiles(), loadModel()]).then(([tiles, model]) => on && setData({ tiles, model }));
    return () => {
      on = false;
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);

  const read = (photo: Rgba, placed: Point[], first: boolean, snap: boolean) => {
    const id = ++lastId.current, failed = (why: string) => setStage({ at: 'corners', photo, corners: placed, note: `Couldn’t read the photo: ${why}` });
    setStage({ at: 'reading' });
    const w = (worker.current ??= new Worker(new URL('../../scan/worker.ts', import.meta.url), { type: 'module' }));
    w.onerror = () => {
      w.terminate();
      worker.current = null;
      if (id === lastId.current) failed('something went wrong. Try again.');
    };
    w.onmessage = (e: MessageEvent<ReadResponse>) => {
      const r = e.data;
      if (r.id !== lastId.current) return;
      if ('error' in r) return failed(r.error);
      const { corners, marks } = r, { readings, others } = check(r.readings, marks);
      const unsure = readings.filter((x) => !x.sure).map((x) => x.slot);
      // Mostly guesses usually means the outline was off: fix that before checking parts.
      if (first && unsure.length > readings.length / 2 && !others.length) return setStage({ at: 'corners', photo, corners, note: 'Hard to read. Drag the corners so the lines sit on the slot edges.' });
      const slots: (string | null)[] = [], runnerUp: (string | null)[] = [];
      for (const x of readings) {
        slots[x.slot] = x.part;
        runnerUp[x.slot] = x.runnerUp;
      }
      setStage({ at: 'review', photo, corners, draft: { slots, unsure, runnerUp, others, species: others.length === 1 ? others[0] : null, read: { slots, unsure, runnerUp, others, marks, placed, by: data.model ? 'model' : 'matching', matching: r.compared && slots.map((_, i) => r.compared!.find((x) => x.slot === i)!.part), matchingUnsure: r.compared?.filter((x) => !x.sure).map((x) => x.slot) }, flat: r.flat } });
    };
    w.postMessage({ id, ...data, photo, corners: placed, snap, board, shipType, candidates } satisfies ReadRequest);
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
    start: () => setStage({ at: 'camera', motion: askForMotion() }),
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
