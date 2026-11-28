import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { Coordinate } from '../types';

interface UseLocationResult {
  location: Coordinate | null;
  loading: boolean;
  error: string | null;
  // true when the problem is the location permission (as opposed to GPS being unavailable),
  // so the screen can offer a way into the system settings.
  permissionDenied: boolean;
  retry: () => void;
}

export function useLocation(): UseLocationResult {
  const [location, setLocation] = useState<Coordinate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    // cancelled flag prevents setState calls after the component unmounts
    let cancelled = false;

    let sub: Location.LocationSubscription | null = null;

    async function startWatching() {
      setLoading(true);
      setError(null);
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        if (status !== 'granted') {
          setPermissionDenied(true);
          setError('Roamer needs your location to show the map and track your runs.');
          setLoading(false);
          return;
        }
        setPermissionDenied(false);

        // Show the map straight away from the last position the phone already knows,
        // instead of a spinner until the GPS gets its first fresh fix.
        const last = await Location.getLastKnownPositionAsync().catch(() => null);
        if (!cancelled && last) {
          setLocation({ latitude: last.coords.latitude, longitude: last.coords.longitude });
          setLoading(false);
        }

        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 },
          (pos) => {
            if (cancelled) return;
            setLocation({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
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
    if (!error) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') retry();
    });
    return () => sub.remove();
  }, [error, retry]);

  return { location, loading, error, permissionDenied, retry };
}
