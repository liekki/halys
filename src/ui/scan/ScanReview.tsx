// In place of the ship's totals while a scan is being checked: one quiet line, and whether to take it.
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

const nameOf = (id: string) => (id === 'terran' ? 'Terran' : (SPECIES.find((s) => s.id === id)?.name ?? id).replace(/^The /, ''));
const a = (name: string) => (/^[AEIOU]/.test(name) ? 'An' : 'A');

export function ScanReview({ draft, species, gone, restarted, onSpecies, onAccept, onCancel }: Props) {
  const n = draft.unsure.length;
  const list = (ships: ShipType[]) => ships.map((t) => SHIP_TYPE_NAMES[t]).join(' and ');
  /** Words of the sentence that open the list of species: the real one lies over them, unseen. */
  const choice = (text: string) => (
    <label className="scan-species">
      {text}
      <select value={draft.species ?? ''} onChange={(e) => onSpecies(e.target.value || null)} aria-label="Species of the scanned blueprint">
        <option value="">Keep {nameOf(species)}</option>
        {draft.others.map((id) => (
          <option key={id} value={id}>
            {nameOf(id)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="scan-review">
      <p role="status">
        {draft.species ? (
          <>
            {a(nameOf(draft.species))} {choice(nameOf(draft.species))} blueprint was scanned. Accepting will convert the whole fleet
            {gone.length > 0 && `${restarted.length ? ',' : ' and'} remove the ${list(gone)}`}
            {restarted.length > 0 && ` and reset the ${list(restarted)}`}.
          </>
        ) : draft.others.length ? (
          <>
            This may not be {a(nameOf(species)).toLowerCase()} {nameOf(species)} blueprint. {choice('Choose species')}
          </>
        ) : draft.larger ? (
          'This looks like part of a bigger ship’s blueprint.'
        ) : (
          `${n ? `${n} ${n === 1 ? 'slot' : 'slots'} to check.` : 'Experimental scan.'} Tap a part to change it.`
        )}
      </p>
      <button className="scan-btn" onClick={onCancel}>
        Cancel
      </button>
      <button className="scan-btn main" onClick={onAccept}>
        Accept
      </button>
    </div>
  );
}
