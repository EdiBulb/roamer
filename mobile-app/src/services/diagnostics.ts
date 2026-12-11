import * as Sentry from '@sentry/react-native';

// ── What happened around a run, for error reports ─────────────────────────────
// A crash or freeze report on its own says little about a run that went wrong on someone
// else's phone. These leave a trail of the run's milestones in the report, and send a report
// of their own for the things that go wrong silently (a run cut short because Android closed
// the app). Never a position, a route or a name — only counts and durations.

type Details = Record<string, string | number | boolean | null | undefined>;

// A step worth knowing about if something goes wrong later (run started, finished, restored…).
export function note(message: string, details?: Details): void {
  try {
    Sentry.addBreadcrumb({ category: 'run', message, data: details, level: 'info' });
  } catch {
    // Reporting must never get in the way of the run itself.
  }
}

// Something went wrong without crashing — worth a report of its own.
export function report(message: string, details?: Details): void {
  try {
    Sentry.captureMessage(message, { level: 'warning', extra: details });
  } catch {}
}
