// Full-screen camera with the blueprint's outline drawn over it, leaning as the phone does.
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PART_BY_ID } from '../../data/parts';
import { SHIP_TYPE_NAMES } from '../../data/types';
import { aBlueprintOf } from './names';
import { DEFAULT_TILT, FOV, frameFromVideo, openCamera, photoFromFile, photoFromVideo, watchTilt } from '../../scan/camera';
import { boardProjector, cornersOf, focal, squareAt, tiltOf, upFromTilt, type Board, type Point, type Rgba } from '../../scan/geometry';
import type { SlotReading } from '../../scan/recognise';
import type { Grab, Seen } from './liveScan';
import { CAUGHT } from './useScan';

interface Props {
  board: Board;
  name: string;
  /** Named on screen: the slots are read by this species' board, so the wrong one misreads them. */
  species: string;
  /** Whether tilt may be read. */
  motion: Promise<boolean>;
  /** Reads a frame of the live picture and gives what it has shown so far; null = stop. Without it, only photos are read. */
  look: ((grab: Grab) => Promise<Seen | null>) | null;
  /** Every slot, once all are settled: the view shows that it has them, then is closed. */
  caught: SlotReading[] | null;
  onPhoto: (photo: Rgba, corners: Point[] | null) => void;
  onClose: () => void;
}

const LOW = 45; // degrees; beyond this the far tiles are too squashed to rely on
const LOWEST = 75; // the outline stops leaning here
const WARN = 2500; // ms the wrong-ship message stays
const REST = 16; // ms between live readings, so the phone stays responsive

/** A slot's part, written in the middle of its outline: filled green once settled. */
function label(ctx: CanvasRenderingContext2D, text: string, square: Point[], sure: boolean) {
  const [x, y] = [0, 1].map((k) => square.reduce((t, p) => t + p[k], 0) / 4), w = Math.hypot(square[1][0] - square[0][0], square[1][1] - square[0][1]);
  const lines = text.split(' '), size = Math.max(9, Math.min(15, w * 0.17));
  ctx.font = `700 ${size}px Oxanium, system-ui`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const wide = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10, high = lines.length * size * 1.15 + 6;
  ctx.fillStyle = sure ? '#58e08a' : '#05070da0';
  ctx.fillRect(x - wide / 2, y - high / 2, wide, high);
  ctx.fillStyle = sure ? '#05070d' : '#e9f1fac0';
  lines.forEach((l, i) => ctx.fillText(l, x, y + (i - (lines.length - 1) / 2) * size * 1.15));
}

/**
 * All slots are in: green sweeps over them from left to right, and the outline swells and fades.
 * `t` runs from 0 to 1. With reduced motion the slots only turn green.
 */
function flash(ctx: CanvasRenderingContext2D, board: Board, squares: Point[][], t: number) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const trace = (s: Point[]) => {
    s.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
    ctx.closePath();
  };
  squares.forEach((s, i) => {
    const q = board.slots[i], since = t - ((q.x + q.y * 0.3) / (board.w + board.h * 0.3)) * 0.45;
    const lit = still ? 0.3 : since <= 0 ? 0 : since < 0.12 ? (since / 0.12) * 0.7 : Math.max(0.25, 0.7 - (since - 0.12) * 1.6);
    ctx.beginPath();
    trace(s);
    ctx.fillStyle = `rgba(88, 224, 138, ${lit})`;
    ctx.fill();
  });
  const out = (t - 0.4) / 0.6;
  if (still || out <= 0) return;
  const all = squares.flat(), [cx, cy] = [0, 1].map((k) => (Math.min(...all.map((p) => p[k])) + Math.max(...all.map((p) => p[k]))) / 2), by = 1 + 0.12 * (1 - (1 - out) ** 3);
  ctx.beginPath();
  for (const s of squares) trace(s.map(([x, y]): Point => [cx + (x - cx) * by, cy + (y - cy) * by]));
  ctx.lineWidth = 3;
  ctx.strokeStyle = `rgba(200, 255, 220, ${1 - out})`;
  ctx.stroke();
}

export function CameraView({ board, name, species, motion, look, caught, onPhoto, onClose }: Props) {
  const video = useRef<HTMLVideoElement>(null), canvas = useRef<HTMLCanvasElement>(null), file = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null), bottom = useRef<HTMLDivElement>(null);
  /** The outline's corners in the video, as last drawn. */
  const corners = useRef<Point[] | null>(null);
  const seen = useRef<Seen>({ settled: [], maybe: [], wrong: null });
  /** When everything was in; the picture and the outline stand still from then on. */
  const caughtAt = useRef(0);
  const [count, setCount] = useState(0);
  const [wrong, setWrong] = useState<Seen['wrong']>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [low, setLow] = useState(false);

  // The camera runs only while the view is showing.
  useEffect(() => {
    let stream: MediaStream | null = null, turn = 0;
    const stop = () => {
      turn++;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      setReady(false);
    };
    const start = async () => {
      const mine = ++turn;
      try {
        const s = await openCamera();
        if (mine !== turn) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        setError('');
        const v = video.current!;
        v.srcObject = s;
        await v.play();
        if (mine === turn) setReady(true);
      } catch (e) {
        if (mine === turn) setError(e instanceof Error ? e.message : String(e));
      }
    };
    const onVisible = () => (document.hidden ? stop() : void start());
    void start();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      stop();
    };
  }, []);

  useEffect(() => {
    if (!caught) return;
    seen.current = { settled: caught, maybe: [], wrong: null };
    caughtAt.current = performance.now();
    video.current?.pause();
  }, [caught]);

  useEffect(() => {
    let up = upFromTilt(DEFAULT_TILT), frame = 0, unwatch = () => {}, on = true;
    void motion.then((ok) => {
      if (ok && on) unwatch = watchTilt((u) => caughtAt.current || (up = u));
    });
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const v = video.current, c = canvas.current;
      if (!v?.videoWidth || !c || !top.current || !bottom.current) return;
      const w = c.clientWidth, h = c.clientHeight, r = devicePixelRatio;
      if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) {
        c.width = Math.round(w * r);
        c.height = Math.round(h * r);
      }
      const tilt = tiltOf(up), isLow = tilt > LOW;
      setLow(isLow);
      // The video fills the screen, cropped: `s` is screen pixels per video pixel.
      const s = Math.max(w / v.videoWidth, h / v.videoHeight), ox = (w - v.videoWidth * s) / 2, oy = (h - v.videoHeight * s) / 2;
      const y0 = top.current.offsetHeight + 12, y1 = h - bottom.current.offsetHeight - 12;
      const p = boardProjector(board, tilt > LOWEST ? upFromTilt(LOWEST) : up, focal(Math.max(v.videoWidth, v.videoHeight) * s, FOV), { w, h }, { x: 16, y: y0, w: w - 32, h: y1 - y0 });
      const ctx = c.getContext('2d')!;
      ctx.setTransform(r, 0, 0, r, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const [width, colour] of [[5, '#000a'], [2, isLow ? '#ffb020' : '#58e08a']] as const) {
        ctx.lineWidth = width;
        ctx.strokeStyle = colour;
        ctx.beginPath();
        for (const q of board.slots) {
          squareAt(q.x, q.y).forEach((pt, i) => (i ? ctx.lineTo(...p(pt)) : ctx.moveTo(...p(pt))));
          ctx.closePath();
        }
        ctx.stroke();
      }
      if (caughtAt.current) flash(ctx, board, board.slots.map((q) => squareAt(q.x, q.y).map(p)), Math.min(1, (performance.now() - caughtAt.current) / CAUGHT));
      for (const [list, sure] of [[seen.current.settled, true], [seen.current.maybe, false]] as const)
        for (const { slot, part } of list) {
          const q = board.slots.find((b) => b.slot === slot);
          if (q) label(ctx, part ? PART_BY_ID[part].name : 'Empty', squareAt(q.x, q.y).map(p), sure);
        }
      corners.current = cornersOf(board).map((pt) => {
        const [x, y] = p(pt);
        return [(x - ox) / s, (y - oy) / s];
      });
    };
    draw();
    return () => {
      on = false;
      cancelAnimationFrame(frame);
      unwatch();
    };
  }, [board, motion]);

  const lookAt = useEffectEvent((grab: Grab) => look?.(grab) ?? Promise.resolve(null));
  const canLook = !!look;
  useEffect(() => {
    if (!ready || !canLook) return;
    let on = true, timer = 0, warned = -Infinity;
    const grab: Grab = async () => {
      const v = video.current, at = corners.current;
      if (!on || !v?.videoWidth || !at) return null;
      const { frame, scale } = await frameFromVideo(v);
      return { frame, corners: at.map(([x, y]) => [x * scale, y * scale]) };
    };
    const next = async () => {
      if (corners.current) {
        const found = await lookAt(grab);
        if (!on || !found) return;
        seen.current = found;
        setCount(found.settled.length);
        // Stays up while the outline is moved.
        if (found.wrong) {
          warned = performance.now();
          setWrong(found.wrong);
        } else if (performance.now() - warned >= WARN) setWrong(null);
      }
      timer = window.setTimeout(() => void next(), REST);
    };
    void next();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [ready, canLook]);

  const take = () => {
    if (!corners.current || !video.current) return;
    const { photo, scale } = photoFromVideo(video.current);
    onPhoto(photo, corners.current.map(([x, y]) => [x * scale, y * scale]));
  };
  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      onPhoto(await photoFromFile(f), null);
    } catch {
      setError('That picture couldn’t be opened.');
    }
  };

  return (
    <div className="scan-full" role="dialog" aria-modal="true" aria-label={`Scan the ${name} blueprint`}>
      <video ref={video} playsInline muted />
      <canvas ref={canvas} hidden={!ready} />
      <div ref={top} className="scan-bar top">
        <span>{error || (caught ? 'All parts read' : low ? 'Raise the phone' : wrong ? (
            'species' in wrong ? `This is ${aBlueprintOf(wrong.species)}. Close, and choose that species first` : `This looks like ${wrong.ship === 'bigger' ? 'a bigger ship' : `the ${SHIP_TYPE_NAMES[wrong.ship]}`}. Point at the ${name}`
          ) : count ? `${species} ${name}: ${count} of ${board.slots.length} read. Tilt a little if there’s glare` : `${species}: fit the ${name} to the outline`)}</span>
        <button className="scan-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div ref={bottom} className="scan-bar bottom">
        <button className="scan-btn" onClick={() => file.current?.click()}>
          Other photo
        </button>
        <button className="shutter" disabled={!ready || !!caught} onClick={take} aria-label="Take photo" />
        <span />
      </div>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void pickFile(e.target.files?.[0])} />
    </div>
  );
}
