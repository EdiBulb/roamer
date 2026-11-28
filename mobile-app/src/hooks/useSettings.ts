import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Units } from '../utils/format';

export type { Units } from '../utils/format';

const STORAGE_KEY = 'app_settings';

export interface AppSettings {
  // Spoken announcements during a run: every kilometre/mile, and leaving or re-entering the area.
  voiceEnabled: boolean;
  units: Units;
  // Standing still (traffic lights) does not count towards a run's time.
  autoPause: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  voiceEnabled: true,
  units: 'km',
  autoPause: true,
};

// One copy of the settings shared by every screen. Each screen used to load its own copy,
// so a change made in Settings did not reach the other tabs until the app was restarted.
let current: AppSettings = DEFAULT_SETTINGS;
let loaded: Promise<void> | null = null;
const listeners = new Set<(s: AppSettings) => void>();

function publish(next: AppSettings) {
  current = next;
  listeners.forEach((listener) => listener(next));
}

function load(): Promise<void> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (!raw) return;
        const stored = JSON.parse(raw) as Partial<AppSettings>;
        // Stored settings may carry fields from older versions; only the known ones are kept.
        publish({
          voiceEnabled: typeof stored.voiceEnabled === 'boolean' ? stored.voiceEnabled : DEFAULT_SETTINGS.voiceEnabled,
          units: stored.units === 'miles' ? 'miles' : 'km',
          autoPause: typeof stored.autoPause === 'boolean' ? stored.autoPause : DEFAULT_SETTINGS.autoPause,
        });
      })
      .catch(() => {});
  }
  return loaded;
}

export function updateSettings(patch: Partial<AppSettings>): void {
  const next = { ...current, ...patch };
  publish(next);
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
}

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings>(current);

  useEffect(() => {
    listeners.add(setSettings);
    load().then(() => setSettings(current));
    return () => { listeners.delete(setSettings); };
  }, []);

  const update = useCallback((patch: Partial<AppSettings>) => updateSettings(patch), []);

  return { settings, update };
}

// Test hook: forget the in-memory copy so the next load reads storage again.
export function resetSettingsForTests(): void {
  current = DEFAULT_SETTINGS;
  loaded = null;
  listeners.clear();
}
