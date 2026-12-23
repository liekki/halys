// Above the board while a scan is being checked: what to look at, and whether to take it.
import { SPECIES } from '../../data/blueprints';
import { SHIP_TYPE_NAMES, type ShipType } from '../../data/types';
import type { Draft } from './useScan';

interface Props {
  draft: Draft;
  /** The species chosen in the app. */
  species: string;
  /** Ships that leave the fleet, and ships whose changed parts are lost, if it becomes the draft's species. */
  gone: ShipType[];
  restarted: ShipType[];
  onSpecies: (species: string | null) => void;
  onAccept: () => void;
  onCancel: () => void;
}

export function ScanReview({ draft, species, gone, restarted, onSpecies, onAccept, onCancel }: Props) {
  const n = draft.unsure.length;
  const nameOf = (id: string) => SPECIES.find((s) => s.id === id)?.name ?? id;
  const names = (ships: ShipType[]) => ships.map((t) => SHIP_TYPE_NAMES[t]).join(', ');
  return (
    <div className="scan-review">
      {draft.others.length ? (
        <div className="scan-note warn" role="status">
          <b>This doesn’t match {nameOf(species)}</b>
          <select value={draft.species ?? ''} onChange={(e) => onSpecies(e.target.value || null)} aria-label="Species of the scanned board">
            <option value="">{draft.others.length > 1 ? 'Choose its species…' : `Keep ${nameOf(species)}`}</option>
            {draft.others.map((id) => (
              <option key={id} value={id}>
                {nameOf(id)}
              </option>
            ))}
          </select>
          {draft.species && <p>Accepting will convert all ships to {nameOf(draft.species)}.</p>}
          {gone.length > 0 && <p className="loss">Removed, not in this species: {names(gone)}</p>}
          {restarted.length > 0 && <p className="loss">Reset, parts wouldn’t work: {names(restarted)}</p>}
        </div>
      ) : (
        <div className="scan-note" role="status">
          <b>{draft.larger ? 'This looks like part of a bigger ship’s blueprint' : n ? `${n} ${n === 1 ? 'slot' : 'slots'} to check` : 'Check the parts'}</b>
          <p>Scanning is experimental. Tap a part to change it.</p>
        </div>
      )}
      <div className="scan-actions">
        <button className="scan-btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="scan-btn main" onClick={onAccept}>
          Accept
        </button>
      </div>
    </div>
  );
}
