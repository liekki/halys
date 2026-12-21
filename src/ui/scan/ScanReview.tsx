// Above the board while a scan is being checked: the straightened photo to compare with, and what to do.
import type { Draft } from './useScan';
import { Picture } from './CornerEditor';

interface Props {
  draft: Draft;
  onAccept: () => void;
  onCancel: () => void;
  onAdjust: () => void;
  onRetake: () => void;
}

export function ScanReview({ draft, onAccept, onCancel, onAdjust, onRetake }: Props) {
  const n = draft.unsure.length;
  return (
    <div className="scan-review">
      <Picture image={draft.flat} className="scan-flat" label="The photographed blueprint" />
      <div className="scan-side">
        <p role="status">
          <b>{n ? `${n} ${n === 1 ? 'slot' : 'slots'} to check` : 'Compare with the photo'}</b>
          Scanning is experimental. Tap a part to change it.
        </p>
        <div className="scan-links">
          <button className="link" onClick={onAdjust}>
            Adjust corners
          </button>
          <button className="link" onClick={onRetake}>
            Retake
          </button>
        </div>
        <div className="scan-actions">
          <button className="scan-btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="scan-btn main" onClick={onAccept}>
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
