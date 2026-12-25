// A bar at the bottom of the screen saying what became of the battle, with a way back.
import { useEffect, useState } from 'react';
import { Close } from './board/Icons';

interface Props {
  text: string;
  onBack: (() => void) | null;
  onClose: () => void;
  /** Hides by itself after this many ms, but not while pointed at or focused; null to stay. */
  hideAfter: number | null;
  onHide: () => void;
}

export function Notice({ text, onBack, onClose, hideAfter, onHide }: Props) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = pointed || focused;
  useEffect(() => {
    if (hideAfter === null || held) return;
    const t = setTimeout(onHide, hideAfter);
    return () => clearTimeout(t);
  }, [hideAfter, held, onHide]);
  return (
    <div
      className="notice"
      role="status"
      onPointerEnter={(e) => e.pointerType === 'mouse' && setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <p>{text}</p>
      {onBack && <button onClick={onBack}>Go back</button>}
      <button aria-label="Close" onClick={onClose}>
        <Close />
      </button>
    </div>
  );
}
