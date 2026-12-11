import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { Coordinate } from '../types';

interface UseLocationResult {
  location: Coordinate | null;
  // The phone's own error estimate for `location`, in metres (null if it gave none).
  accuracy: number | null;
  // How far the phone's clock is ahead of the clock the GPS stamps its fixes with: the
  // smallest "arrived − taken" seen so far (null until there is a live fix). Normally a few
  // hundred milliseconds; minutes on a phone whose clock is set wrong.
  clockLagMs: number | null;
  // false while `location` is only the phone's remembered last position (which can be old
  // and far away); true once the GPS has delivered a position in this session.
  isLive: boolean;
  loading: boolean;
  error: string | null;
  // true when the problem is the location permission (as opposed to GPS being unavailable),
  // so the screen can offer a way into the system settings.
  permissionDenied: boolean;
  // Location is allowed, but only "Approximate" (Android 12+). Positions are then a few hundred
  // metres to kilometres off: enough for a map, useless for telling which street you are on.
  approximateOnly: boolean;
  retry: () => void;
}

export function useLocation(): UseLocationResult {
  const [location, setLocation] = useState<Coordinate | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [clockLagMs, setClockLagMs] = useState<number | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [approximateOnly, setApproximateOnly] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Whether the next attempt may ask Android for the permission. Asking sends the app to the
  // background and back for a moment — even when the answer is already known and no prompt
  // appears — so it is only done when the screen first opens and when the runner taps Retry.
  // When the app merely comes back to the screen the permission is looked up instead; asking
  // then would bring the app "back" again, and so on without end.
  const mayAskRef = useRef(true);
  const retry = useCallback(() => { mayAskRef.current = true; setAttempt((n) => n + 1); }, []);
  const lookAgain = useCallback(() => { mayAskRef.current = false; setAttempt((n) => n + 1); }, []);

  useEffect(() => {
    // cancelled flag prevents setState calls after the component unmounts
    let cancelled = false;

    let sub: Location.LocationSubscription | null = null;

    async function startWatching() {
      setLoading(true);
      setError(null);
      try {
        const permission = mayAskRef.current
          ? await Location.requestForegroundPermissionsAsync()
          : await Location.getForegroundPermissionsAsync();
        const { status } = permission;
        if (cancelled) return;
        setApproximateOnly(status === 'granted' && permission.android?.accuracy === 'coarse');
        if (status !== 'granted') {
          setPermissionDenied(true);
          setError('Roamer needs your location to show the map and track your runs.');
          setLoading(false);
          return;
        }
        setPermissionDenied(false);

        // Show the map straight away from the last position the phone already knows,
        // instead of a spinner until the GPS gets its first fresh fix. It is good enough to
        // centre the map on, but not to start a run from.
        const last = await Location.getLastKnownPositionAsync().catch(() => null);
        if (!cancelled && last) {
          setLocation({ latitude: last.coords.latitude, longitude: last.coords.longitude });
          setAccuracy(last.coords.accuracy ?? null);
          setLoading(false);
        }

        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 },
          (pos) => {
            if (cancelled) return;
            setLocation({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
            setAccuracy(pos.coords.accuracy ?? null);
            if (pos.timestamp) {
              const lag = Date.now() - pos.timestamp;
              setClockLagMs((best) => (best == null || lag < best ? lag : best));
            }
            setIsLive(true);
            setLoading(false);
          },
        );
        // The component may have unmounted (or retried) while the watch was being set up.
        if (cancelled) sub.remove();
      } catch (e) {
        if (cancelled) return;
        setError("Couldn't get your location. Check that Location is turned on, then try again.");
        setLoading(false);
      }
    }

    startWatching();

    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [attempt]);

  // The user may fix the permission (or turn Location on) in system settings and come back.
  useEffect(() => {
    if (!error && !approximateOnly) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') lookAgain();
    });
    return () => sub.remove();
  }, [error, approximateOnly, lookAgain]);

  return { location, accuracy, clockLagMs, isLive, loading, error, permissionDenied, approximateOnly, retry };
}
