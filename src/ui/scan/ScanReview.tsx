// Above the board while a scan is being checked: the straightened photo to compare with, and what to do.
import { SPECIES } from '../../data/blueprints';
import type { Draft } from './useScan';
import { Picture } from './CornerEditor';

interface Props {
  draft: Draft;
  /** The species chosen in the app. */
  species: string;
  onSpecies: (species: string | null) => void;
  onAccept: () => void;
  onCancel: () => void;
  onAdjust: () => void;
  onRetake: () => void;
}

export function ScanReview({ draft, species, onSpecies, onAccept, onCancel, onAdjust, onRetake }: Props) {
  const n = draft.unsure.length;
  const nameOf = (id: string) => SPECIES.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="scan-review">
      <Picture image={draft.flat} className="scan-flat" label="The photographed blueprint" />
      <div className="scan-side">
        {draft.others.length ? (
          <label className="scan-species" role="status">
            <b>This doesn’t look like the {nameOf(species)} board</b>
            <select value={draft.species ?? ''} onChange={(e) => onSpecies(e.target.value || null)} aria-label="Species of the photographed board">
              <option value="">{draft.others.length > 1 ? 'Choose its species…' : `Keep ${nameOf(species)}`}</option>
              {draft.others.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p role="status">
            <b>{draft.larger ? 'This looks like part of a bigger ship’s blueprint' : n ? `${n} ${n === 1 ? 'slot' : 'slots'} to check` : 'Compare with the photo'}</b>
            Scanning is experimental. Tap a part to change it.
          </p>
        )}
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
