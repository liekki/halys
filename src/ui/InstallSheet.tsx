// Why and how to install the app: a button where the browser has a dialog, the steps on iPhone and iPad.
import { declineInstall, showInstallDialog, type InstallWay } from './install';
import { Sheet } from './Sheet';

export function InstallSheet({ way, onClose }: { way: Exclude<InstallWay, null>; onClose: () => void }) {
  const no = () => {
    declineInstall();
    onClose();
  };
  return (
    <Sheet title="Install Halys" onClose={no}>
      <p className="install-why">Get the whole screen for the battle, and open Halys from your home screen.</p>
      {way === 'ios' && (
        <ol className="install-steps">
          <li>
            Tap <b>Share</b>
            <svg viewBox="0 0 16 20" aria-hidden>
              <path d="M8 12V1.5M4.5 4.5 8 1l3.5 3.5M5 7.5H2v11h12v-11h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            (it may be under <b>⋯</b>)
          </li>
          <li>
            Choose <b>Add to Home Screen</b>
          </li>
          <li>
            Tap <b>Add</b>
          </li>
        </ol>
      )}
      <div className="install-actions">
        {way === 'dialog' && (
          <button
            className="choice"
            onClick={() => {
              void showInstallDialog();
              onClose();
            }}
          >
            Install
          </button>
        )}
        <button className="install-no" onClick={no}>
          {way === 'ios' ? 'Close' : 'Not now'}
        </button>
      </div>
    </Sheet>
  );
}
