// "See the intro again" lives in Settings, deep inside a tab; the intro itself is shown by
// App.tsx, above the tabs. This is the line between the two: Settings asks, App listens.

type Listener = () => void;

const listeners = new Set<Listener>();

// Asks for the intro to be shown again. Returns false when nothing is listening (so the
// caller can tell the request went nowhere).
export function replayIntro(): boolean {
  listeners.forEach((listener) => listener());
  return listeners.size > 0;
}

// Returns a function that stops listening.
export function onReplayIntro(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
