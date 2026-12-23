// Full-screen camera with the blueprint's outline drawn over it, leaning as the phone does.
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_TILT, FOV, openCamera, photoFromFile, photoFromVideo, watchTilt } from '../../scan/camera';
import { boardProjector, cornersOf, focal, squareAt, tiltOf, upFromTilt, type Board, type Point, type Rgba } from '../../scan/geometry';

interface Props {
  board: Board;
  name: string;
  /** Named on screen: the slots are read by this species' board, so the wrong one misreads them. */
  species: string;
  /** Whether tilt may be read. */
  motion: Promise<boolean>;
  onPhoto: (photo: Rgba, corners: Point[] | null) => void;
  onClose: () => void;
}

const LOW = 45; // degrees; beyond this the far tiles are too squashed to rely on
const LOWEST = 75; // the outline stops leaning here

export function CameraView({ board, name, species, motion, onPhoto, onClose }: Props) {
  const video = useRef<HTMLVideoElement>(null), canvas = useRef<HTMLCanvasElement>(null), file = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null), bottom = useRef<HTMLDivElement>(null);
  /** The outline's corners in the video, as last drawn. */
  const corners = useRef<Point[] | null>(null);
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
    let up = upFromTilt(DEFAULT_TILT), frame = 0, unwatch = () => {}, on = true;
    void motion.then((ok) => {
      if (ok && on) unwatch = watchTilt((u) => (up = u));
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
    <div className="scan-full" role="dialog" aria-modal="true" aria-label={`Photograph the ${name} blueprint`}>
      <video ref={video} playsInline muted />
      <canvas ref={canvas} hidden={!ready} />
      <div ref={top} className="scan-bar top">
        <span>{error || (low ? 'Raise the phone' : `${species}: fit the ${name} to the outline`)}</span>
        <button className="scan-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div ref={bottom} className="scan-bar bottom">
        <button className="scan-btn" onClick={() => file.current?.click()}>
          Other photo
        </button>
        <button className="shutter" disabled={!ready} onClick={take} aria-label="Take photo" />
        <span />
      </div>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void pickFile(e.target.files?.[0])} />
    </div>
  );
}
