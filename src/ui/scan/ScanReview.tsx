// In place of the ship's totals while a scan is being checked: one quiet line, and whether to take it.
import { SPECIES } from '../../data/blueprints';
import { SHIP_TYPE_NAMES, type ShipType } from '../../data/types';
import { aBlueprintOf, article, capital, shortName } from './names';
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

const nameOf = (id: string) => SPECIES.find((s) => s.id === id)?.name ?? id;

export function ScanReview({ draft, species, gone, restarted, onSpecies, onAccept, onCancel }: Props) {
  const n = draft.unsure.length, named = draft.read.marks.named;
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
            {capital(article(shortName(draft.species)))} {draft.fixed ? shortName(draft.species) : choice(shortName(draft.species))} blueprint was scanned. Accepting will convert the whole fleet
            {gone.length > 0 && `${restarted.length ? ',' : ' and'} remove the ${list(gone)}`}
            {restarted.length > 0 && ` and reset the ${list(restarted)}`}.
          </>
        ) : draft.others.length ? (
          <>
            This may not be {aBlueprintOf(species)}. {choice('Choose species')}
          </>
        ) : named && named !== species ? (
          // Its slots lie otherwise, so they have to be read by its own outline.
          `${capital(aBlueprintOf(named))} was scanned. Choose that species, then scan again.`
        ) : draft.larger ? (
          'This looks like another ship’s blueprint.'
        ) : draft.checked && !named ? (
          `${n ? `${n} ${n === 1 ? 'slot' : 'slots'} to check. ` : ''}Couldn’t tell the species, so it stays ${nameOf(species)}.`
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
