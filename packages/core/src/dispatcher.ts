// Global patches install once per page and fan out to all active recorder instances.
// stop() unregisters the dispatcher — it does NOT remove the global patch.

export interface Dispatcher {
  active: boolean;
}

export const globalDispatchers = new Set<Dispatcher>();

export function createDispatcher(): Dispatcher {
  const dispatcher: Dispatcher = { active: true };
  globalDispatchers.add(dispatcher);
  return dispatcher;
}

export function removeDispatcher(dispatcher: Dispatcher): void {
  dispatcher.active = false;
  globalDispatchers.delete(dispatcher);
}
