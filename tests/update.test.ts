import { describe, expect, it, vi } from 'vitest';
import { switchVersion, watchForUpdate } from '../src/ui/update';

class Worker extends EventTarget {
  state = 'installing';
  postMessage = vi.fn();
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}
class Registration extends EventTarget {
  installing: Worker | null = null;
  waiting: Worker | null = null;
  active: Worker | null = null;
  /** The browser has found another version and downloads it. */
  find() {
    this.installing = new Worker();
    this.dispatchEvent(new Event('updatefound'));
    return this.installing;
  }
}
const watch = (r: Registration) => {
  const found = vi.fn();
  watchForUpdate(r as unknown as ServiceWorkerRegistration, found);
  return found;
};

describe('noticing an update', () => {
  it('waits until the new version is stored', () => {
    const r = new Registration();
    r.active = new Worker();
    const found = watch(r), next = r.find();
    expect(found).not.toHaveBeenCalled();
    next.become('installed');
    expect(found).toHaveBeenCalledOnce();
  });
  it('says nothing when storing it fails', () => {
    const r = new Registration();
    r.active = new Worker();
    const found = watch(r);
    r.find().become('redundant');
    expect(found).not.toHaveBeenCalled();
  });
  it('does not take the first visit for an update', () => {
    const r = new Registration(), first = r.find();
    const found = watch(r);
    first.become('installed');
    expect(found).not.toHaveBeenCalled();
  });
  it('sees a version that was already waiting, or already downloading', () => {
    const waiting = new Registration(), loading = new Registration();
    waiting.active = loading.active = new Worker();
    waiting.waiting = new Worker();
    expect(watch(waiting)).toHaveBeenCalledOnce();
    const next = loading.find(), found = watch(loading);
    next.become('installed');
    expect(found).toHaveBeenCalledOnce();
  });
});

describe('switching to an update', () => {
  const go = (r: Registration, workers: EventTarget, reload: () => void) => switchVersion(r as unknown as ServiceWorkerRegistration, workers, reload);

  it('reloads only once the new version has taken over', () => {
    const r = new Registration(), workers = new EventTarget(), reload = vi.fn();
    r.waiting = new Worker();
    go(r, workers, reload);
    expect(r.waiting.postMessage).toHaveBeenCalledWith('update');
    expect(reload).not.toHaveBeenCalled();
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledOnce();
  });
  it('just reloads when another tab has already switched', () => {
    const reload = vi.fn();
    go(new Registration(), new EventTarget(), reload);
    expect(reload).toHaveBeenCalledOnce();
  });
});
