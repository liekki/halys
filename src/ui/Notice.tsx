// A bar at the bottom of the screen saying what became of the battle, with a way back.
import { Close } from './board/Icons';

export function Notice({ text, onBack, onClose }: { text: string; onBack: (() => void) | null; onClose: () => void }) {
  return (
    <div className="notice" role="status">
      <p>{text}</p>
      {onBack && <button onClick={onBack}>Go back</button>}
      <button aria-label="Close" onClick={onClose}>
        <Close />
      </button>
    </div>
  );
}
