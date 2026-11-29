import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SettingsModal } from '../../src/components/SettingsModal';
import { RunCard } from '../../src/components/RunCard';
import { DEFAULT_SETTINGS, resetSettingsForTests, updateSettings, useSettings } from '../../src/hooks/useSettings';
import { RunRecord } from '../../src/types';
import { run } from '../helpers/geoTestUtils';

describe('SettingsModal', () => {
  const settings = { voiceEnabled: true, units: 'km' as const, autoPause: true };

  it('changes units', async () => {
    const onUpdate = jest.fn();
    await render(<SettingsModal visible settings={settings} onUpdate={onUpdate} onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('segment-miles'));
    expect(onUpdate).toHaveBeenCalledWith({ units: 'miles' });
  });

  it('turns voice alerts on and off', async () => {
    const onUpdate = jest.fn();
    await render(<SettingsModal visible settings={settings} onUpdate={onUpdate} onClose={jest.fn()} />);
    await fireEvent(screen.getByTestId('voice-alerts-switch'), 'valueChange', false);
    expect(onUpdate).toHaveBeenCalledWith({ voiceEnabled: false });
  });

  it('turns auto-pause on and off', async () => {
    const onUpdate = jest.fn();
    await render(<SettingsModal visible settings={settings} onUpdate={onUpdate} onClose={jest.fn()} />);
    await fireEvent(screen.getByTestId('auto-pause-switch'), 'valueChange', false);
    expect(onUpdate).toHaveBeenCalledWith({ autoPause: false });
  });

  it('no longer shows settings left over from the old turn-by-turn navigation', async () => {
    await render(<SettingsModal visible settings={settings} onUpdate={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByText('Announce turns')).toBeNull();
    expect(screen.queryByText('Frequency')).toBeNull();
    expect(screen.queryByText(/waypoint/i)).toBeNull();
  });

  it('shows the app version', async () => {
    await render(<SettingsModal visible settings={settings} onUpdate={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByText(/^Roamer \d+\.\d+\.\d+$/)).toBeTruthy();
  });
});

describe('settings shared between screens', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    resetSettingsForTests();
  });

  it('starts from the defaults', async () => {
    const { result } = await renderHook(() => useSettings());
    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('a change made on one screen reaches every other screen straight away', async () => {
    const trail = await renderHook(() => useSettings());
    const journey = await renderHook(() => useSettings());
    await act(async () => { trail.result.current.update({ units: 'miles' }); });
    expect(journey.result.current.settings.units).toBe('miles');
    expect(trail.result.current.settings.units).toBe('miles');
  });

  it('is still there after the app restarts', async () => {
    await act(async () => { updateSettings({ units: 'miles', voiceEnabled: false, autoPause: false }); });
    resetSettingsForTests();
    const { result } = await renderHook(() => useSettings());
    await act(async () => {});
    expect(result.current.settings).toEqual({ units: 'miles', voiceEnabled: false, autoPause: false });
  });

  it('ignores fields saved by older versions of the app', async () => {
    await AsyncStorage.setItem('app_settings', JSON.stringify({ voiceEnabled: false, voiceFrequency: 'chatty', announceDistanceM: 100, units: 'miles' }));
    const { result } = await renderHook(() => useSettings());
    await act(async () => {});
    // Auto-pause did not exist then: it takes its default (on).
    expect(result.current.settings).toEqual({ voiceEnabled: false, units: 'miles', autoPause: true });
  });

  it('falls back to the defaults when the stored settings are unreadable', async () => {
    await AsyncStorage.setItem('app_settings', '{not json');
    const { result } = await renderHook(() => useSettings());
    await act(async () => {});
    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe('RunCard', () => {
  const record: RunRecord = {
    id: '1',
    name: 'Saturday Morning Run',
    date: '2026-11-28T08:00:00.000Z',
    distanceKm: 1.609344,
    elapsedSeconds: 600,
    routeCoordinates: run([[0, 0], [500, 0]]),
    newStreets: [],
    areaId: 'a',
    coloredSegmentIds: ['s1'],
  };

  it('shows the run in the chosen units', async () => {
    await render(<RunCard record={record} units="miles" />);
    expect(screen.getByText('1.00')).toBeTruthy();
    expect(screen.getByText('mi')).toBeTruthy();
    expect(screen.getByText('min/mi')).toBeTruthy();
  });

  it('shows the area and how much new street the run painted', async () => {
    await render(<RunCard record={{ ...record, paintedM: 420 }} units="km" areaName="City Centre" />);
    expect(screen.getByText(/City Centre/)).toBeTruthy();
    expect(screen.getByText('+420 m new')).toBeTruthy();
  });

  it('falls back to the street count for runs saved by older versions', async () => {
    await render(<RunCard record={record} units="km" />);
    expect(screen.getByText('1 street')).toBeTruthy();
  });

  it('opens the run when tapped', async () => {
    const onPress = jest.fn();
    await render(<RunCard record={record} units="km" onPress={onPress} />);
    await fireEvent.press(screen.getByTestId('run-card'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('still renders a run that painted nothing and has no area', async () => {
    await render(<RunCard record={{ ...record, areaId: undefined, coloredSegmentIds: [], paintedM: 0 }} units="km" />);
    expect(screen.getByText('Saturday Morning Run')).toBeTruthy();
    expect(screen.queryByText(/street/)).toBeNull();
  });
});
