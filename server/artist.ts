// Has the pictures drawn: one at a time and at low priority, so that they never slow the site down.
import { execFile } from 'node:child_process';
import { constants, setPriority } from 'node:os';

/** ms: for the odds and the picture, then for the picture alone when the odds took too long. Chat apps give up after a few seconds. */
const TIME = 3000;
/** Battles that may wait their turn. More than that get the general picture. */
const MAX_WAITING = 10;

type Draw = (code: string, plain: boolean) => Promise<Buffer>;

export function drawInProcess(script: string): Draw {
  return (code, plain) =>
    new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [script, code, ...(plain ? ['plain'] : [])], { encoding: 'buffer', maxBuffer: 4e6, timeout: TIME, killSignal: 'SIGKILL' }, (err, out) =>
        // Without the error's own message: it holds the battle's code.
        err ? reject(new Error(err.killed ? 'took too long' : `ended with ${err.code ?? err.signal}`)) : resolve(out),
      );
      try {
        if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // It has already ended, or may not be changed here.
      }
    });
}

/** Gives a battle's picture, or null when there are too many to draw or it can't be drawn. */
export function artist(draw: Draw): (code: string) => Promise<Buffer | null> {
  const asked = new Map<string, Promise<Buffer | null>>();
  let last: Promise<unknown> = Promise.resolve();
  return (code) => {
    const same = asked.get(code);
    if (same) return same;
    if (asked.size > MAX_WAITING) return Promise.resolve(null);
    const picture = last
      .then(() => draw(code, false))
      .catch(() => draw(code, true))
      .catch((err: Error) => {
        console.error(`A share picture failed: ${err.message}`);
        return null;
      })
      .finally(() => asked.delete(code));
    asked.set(code, picture);
    last = picture;
    return picture;
  };
}
