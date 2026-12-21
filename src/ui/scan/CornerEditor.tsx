// The photo with the blueprint's slots drawn on it and its four corners to drag into place.
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { apply, convex, cornersOf, homography, squareAt, type Board, type Point, type Rgba } from '../../scan/geometry';

interface Props {
  board: Board;
  photo: Rgba;
  start: Point[];
  note: string;
  onDone: (corners: Point[]) => void;
  onRetake: () => void;
  onClose: () => void;
}

/** Draws a picture into a canvas of its own size. */
export function Picture({ image, className, label }: { image: Rgba; className?: string; label: string }) {
  const el = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    el.current!.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  }, [image]);
  return <canvas ref={el} className={className} width={image.width} height={image.height} role="img" aria-label={label} />;
}

export function CornerEditor({ board, photo, start, note, onDone, onRetake, onClose }: Props) {
  const [corners, setCorners] = useState(start);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ i: number; dx: number; dy: number } | null>(null);
  const ok = convex(corners), h = ok ? homography(cornersOf(board), corners) : null;

  const at = (e: PointerEvent): Point => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };
  // The nearest corner follows the finger from wherever it is touched, so the finger needn't hide it.
  const down = (e: PointerEvent) => {
    const [x, y] = at(e), far = corners.map(([a, b]) => Math.hypot(a - x, b - y)), i = far.indexOf(Math.min(...far));
    drag.current = { i, dx: corners[i][0] - x, dy: corners[i][1] - y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = at(e), to: Point = [Math.max(0, Math.min(photo.width, x + d.dx)), Math.max(0, Math.min(photo.height, y + d.dy))];
    setCorners((c) => c.map((p, i) => (i === d.i ? to : p)));
  };
  const up = () => (drag.current = null);

  const path = h ? board.slots.map((s) => 'M' + squareAt(s.x, s.y).map((p) => apply(h, p).join()).join('L') + 'Z').join('') : 'M' + corners.join('L') + 'Z';
  return (
    <div className="scan-full" role="dialog" aria-modal="true" aria-label="Adjust the corners">
      <div className="scan-bar top still">
        <span>{ok ? note : 'The corners are crossed. Drag them apart.'}</span>
        <button className="scan-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="scan-stage">
        <Picture image={photo} label="Your photo" />
        <svg ref={svg} viewBox={`0 0 ${photo.width} ${photo.height}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <path d={path} className={ok ? '' : 'bad'} />
          {corners.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={Math.max(photo.width, photo.height) / 32} />
          ))}
        </svg>
      </div>
      <div className="scan-bar bottom still">
        <button className="scan-btn" onClick={onRetake}>
          Retake
        </button>
        <button className="scan-btn main" disabled={!ok} onClick={() => onDone(corners)}>
          Read parts
        </button>
      </div>
    </div>
  );
}
