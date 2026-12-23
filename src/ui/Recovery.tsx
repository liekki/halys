// What shows instead of a blank page when Halys can't be drawn, most likely because of the saved battle:
// it is opened again at every start, so without a way past it the app would stay broken.
import { Component, type ReactNode } from 'react';
import { setAside } from '../state/setAside';

export class Recovery extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="recovery" role="alert">
        <h1>Halys couldn’t open this battle</h1>
        <p>Your saved battle hasn’t been changed. Try again, or start a new battle in its place.</p>
        <div>
          <button onClick={() => location.reload()}>Try again</button>
          <button
            onClick={() => {
              setAside(localStorage);
              this.setState({ failed: false });
            }}
          >
            Start a new battle
          </button>
        </div>
      </main>
    );
  }
}
